/**
 * Step actions — what a tour step does before it is shown (#363).
 *
 * A step holds them as `actions`, a list run in order:
 *
 *     actions: [{ type: 'setVariable', variable: 'vMeasure', value: 'Margin' }]
 *
 * A value that starts with `=` is a formula. It is stored as plain text, not
 * as a qStringExpression, so the engine leaves it alone in the layout, and it
 * is evaluated when the step is shown, as Qlik's own buttons do it.
 *
 * Tours can come from an imported file, so nothing here trusts the shape of
 * an action: one that can't be run is logged and skipped, and the tour goes on.
 *
 * @module tour/step-actions
 */

import logger from '../util/logger';
import { putBacksDone } from './undo-log';
import { TimeoutError, withTimeout } from './with-timeout';

/** The type of an action that sets a Qlik variable. */
export const SET_VARIABLE = 'setVariable';

/**
 * The types of action a step can have, as the tour editor offers them.
 *
 * @type {Array<{value: string, label: string}>}
 */
export const ACTION_TYPE_OPTIONS = [{ value: SET_VARIABLE, label: 'Set variable' }];

/**
 * Whether the tour editor turns "Wait for the target object to redraw" on
 * when a step with a Sheet Object target gets its first action.
 *
 * @type {boolean}
 */
export const WAIT_FOR_REDRAW_BY_DEFAULT = true;

/**
 * How long one action may take before the tour goes on without it.
 *
 * @type {number}
 */
export const ACTION_TIMEOUT_MS = 5000;

/**
 * Whether a value is a formula, to be evaluated when the step is shown.
 *
 * @param {unknown} value - An action's value.
 *
 * @returns {boolean} True for text that starts with '='.
 */
export function isFormula(value) {
    return typeof value === 'string' && value.startsWith('=');
}

/**
 * The actions of a step.
 *
 * @param {object|null|undefined} step - Step configuration from a tour.
 *
 * @returns {Array<unknown>} The step's actions, or an empty list. An entry can be anything.
 */
export function stepActions(step) {
    return Array.isArray(step?.actions) ? step.actions : [];
}

/**
 * Whether a step's target is a Sheet Object, the only kind of target that
 * can be waited for. A step saved without a target type has that one.
 *
 * @param {object} step - Step configuration from a tour.
 *
 * @returns {boolean} False for a CSS selector or a standalone dialog.
 */
export function targetsObject(step) {
    return (step.selectorType || 'object') === 'object';
}

/**
 * Whether a step's popover waits until its target has redrawn. Only a step
 * that changes something waits: one with actions, or any step of a tour that
 * publishes its state (#365).
 *
 * @param {object|null|undefined} step - Step configuration from a tour.
 * @param {boolean} [publishes] - Whether the tour publishes its state.
 *
 * @returns {boolean} True if the popover is to wait.
 */
export function waitsForRedraw(step, publishes = false) {
    return step?.waitForRedraw === true && (publishes || stepActions(step).length > 0);
}

/**
 * Say what an action does, for the log and the property panel.
 *
 * @param {unknown} action - The action, of any shape.
 *
 * @returns {string} Plain text, such as `Set vMeasure to Margin`.
 */
export function describeAction(action) {
    if (action?.type !== SET_VARIABLE) return 'Unsupported action';
    const { variable, value } = action;
    const name = typeof variable === 'string' && variable.trim() !== '' ? variable : '(no name)';
    if (value === '') return `Set ${name} to an empty text`;
    return `Set ${name} to ${isSettableValue(value) ? value : '(no value)'}`;
}

/**
 * The longest text the property panel shows for one action.
 *
 * @type {number}
 */
const SUMMARY_LENGTH = 100;

/**
 * Say what a step does before it is shown, for the property panel.
 *
 * Without `<` and `>`, so nothing in an imported tour can be taken for HTML,
 * however Sense puts the text on the page.
 *
 * @param {object|null|undefined} step - Step configuration from a tour.
 *
 * @returns {string} Plain text.
 */
export function summarizeActions(step) {
    const actions = stepActions(step).map((action, i) => {
        const text = describeAction(action).replace(/[<>]/g, '');
        const cut = text.length > SUMMARY_LENGTH ? `${text.slice(0, SUMMARY_LENGTH)}…` : text;
        return `${i + 1}. ${cut}`;
    });
    if (actions.length === 0) {
        return 'No actions. A step can set variables before it is shown.';
    }
    const wait = waitsForRedraw(step) && targetsObject(step);
    return `${actions.join(' ')}${wait ? ' Then waits for the target object to redraw.' : ''}`;
}

/**
 * Whether a variable can be set to a value.
 *
 * @param {unknown} value - An action's value.
 *
 * @returns {boolean} True for text, numbers and booleans.
 */
export function isSettableValue(value) {
    return ['string', 'number', 'boolean'].includes(typeof value);
}

/**
 * The names in a formula that the app has no field or variable for.
 *
 * @param {string} formula - The formula, without its '='.
 * @param {Array<{qFrom: number, qCount: number}>} [ranges] - Where they are, as qBadFieldNames
 *   from checkExpression() gives it: counted in whole characters, so an emoji is one.
 *
 * @returns {string[]} Each name once, as it is written in the formula.
 */
function unknownNames(formula, ranges = []) {
    const characters = [...formula];
    return [
        ...new Set(
            ranges.map(({ qFrom, qCount }) => characters.slice(qFrom, qFrom + qCount).join(''))
        ),
    ];
}

/**
 * The text a variable is to be set to.
 *
 * The formula is checked first, because evaluate() gives a message as its
 * result for a formula that can't be parsed, and `-` or 0 for one with a
 * misspelt field, and that would end up in the variable. The engine doesn't
 * report a misspelt field in a formula with a `$(…)`, or in a set modifier.
 *
 * @param {unknown} value - The action's value.
 * @param {object} app - The app, with checkExpression() and evaluate().
 *
 * @returns {Promise<string>} The value as text. Rejects if there is none to set.
 */
export async function resolveValue(value, app) {
    if (!isSettableValue(value)) throw new Error('it has no value to set');
    if (!isFormula(value)) return String(value);

    const formula = value.slice(1);
    if (formula.trim() === '') throw new Error('its formula is empty');
    const check = await app.checkExpression(formula);
    if (check?.qErrorMsg) throw new Error(`its formula is not valid: ${check.qErrorMsg}`);
    const unknown = unknownNames(formula, check?.qBadFieldNames);
    if (unknown.length > 0) {
        throw new Error(`the app has no field or variable named ${unknown.join(', ')}`);
    }
    return String(await app.evaluate(formula));
}

/**
 * Find out how to give a variable back what it has now, whether that is its
 * own definition or something set earlier in the user's session.
 *
 * getProperties() can't tell: it gives the definition also after the variable
 * has been set to something else. getRawContent() gives what is in use, with
 * a formula as a formula, but nothing for a variable that was set to a number.
 * The layout has that one, and the number behind a text. It isn't asked for a
 * formula: the engine would calculate it, which can take longer than the
 * action may.
 *
 * @param {object} variable - The variable, from getVariableByName().
 *
 * @returns {Promise<() => Promise<unknown>>} Puts it back. Rejects if what the variable has now
 *   could not be read.
 */
async function howToPutBack(variable) {
    /**
     * Ask the engine what the variable has now.
     *
     * @returns {Promise<{raw: string, layout?: object}>} Its raw content, and its layout unless
     *   that is a formula.
     */
    const read = async () => {
        const raw = await variable.getRawContent();
        if (typeof raw !== 'string') throw new Error('the engine gave no raw content');
        return isFormula(raw) ? { raw } : { raw, layout: await variable.getLayout() };
    };
    try {
        // The engine drops a call it is working on when something is set or
        // selected meanwhile, so one more try
        const { raw, layout } = await read().catch(read);
        if (isFormula(raw)) return () => variable.setStringValue(raw);
        // Taken out of the layout now: the Sense client has one layout object
        // for a variable, and updates it the next time anyone asks for it
        const text = layout.qText ?? '';
        const number = layout.qNum;
        return Number.isFinite(number)
            ? () => variable.setDualValue(text, number)
            : () => variable.setStringValue(text);
    } catch (err) {
        return () =>
            Promise.reject(new Error('what it had before could not be read', { cause: err }));
    }
}

/**
 * Set a variable to a text, or to what a formula gives now.
 *
 * @param {object} action - The action.
 * @param {string} action.variable - Name of the variable.
 * @param {string|number|boolean} action.value - Text to set, or a formula starting with '='.
 * @param {ActionContext} context - What the action runs in.
 *
 * @returns {Promise<void>} Resolves once the variable is set. Rejects if it can't be.
 */
async function setVariable({ variable, value }, { app, isWanted, note }) {
    if (typeof variable !== 'string' || variable.trim() === '') {
        throw new Error('it has no variable name');
    }
    const text = await resolveValue(value, app);
    if (!isWanted()) return;
    // enigma.js rejects with "Object not found" for a variable the app doesn't have
    const name = variable.trim();
    const handle = await app.getVariableByName(name);
    if (!handle) throw new Error('the app has no variable with that name');
    const putBack = await howToPutBack(handle);
    if (!isWanted()) return;
    // Noted before the call, with no await in between: once the engine has
    // been asked to set the variable, it may do so whatever happens here
    note({ key: `variable ${name}`, name: `variable "${name}"`, putBack });
    await handle.setStringValue(text);
}

/**
 * What an action runs in.
 *
 * @typedef {object} ActionContext
 * @property {object} app - The app.
 * @property {() => boolean} isWanted - Whether the action is still to have an effect.
 * @property {(change: import('./undo-log').Change) => void} note - To be called right before the
 *   action changes something in the app, with how to put that back.
 */

/**
 * What runs each type of action. A Map, because the type can come from an
 * imported file, and `constructor` is in every plain object.
 *
 * @type {Map<unknown, (action: object, context: ActionContext) => Promise<void>>}
 */
const runners = new Map([[SET_VARIABLE, setVariable]]);

/**
 * Run a step's actions, one at a time and in order.
 *
 * An action that fails is logged and skipped. One that takes too long ends
 * the list, because the engine is then unlikely to answer the next one
 * either. Nothing is set once isWanted() says no, or by an answer that comes
 * after an action was given up. The caller checks isWanted() afterwards.
 *
 * @param {object} step - Step configuration from a tour.
 * @param {object} context - What the actions run in.
 * @param {object} context.app - The app.
 * @param {() => boolean} context.isWanted - Whether the step is still to be shown.
 * @param {string} context.label - Names the step in the log, such as `Tour "Demo", step 2`.
 * @param {(change: import('./undo-log').Change) => void} context.note - Told about each change
 *   right before it is made.
 *
 * @returns {Promise<boolean>} True if any action was carried out, so the sheet can have changed.
 */
export async function runStepActions(step, { app, isWanted, label, note }) {
    let changed = false;
    const actions = stepActions(step);
    if (actions.length > 0) await putBacksDone();
    for (const [index, action] of actions.entries()) {
        if (!isWanted()) break;
        const name = `${label}, action ${index + 1}`;
        const run = runners.get(action?.type);
        if (!run) {
            logger.warn(`${name} was skipped: this version has no action of its type`);
            continue;
        }

        let givenUp = false;
        const context = {
            app,
            note,
            /**
             * Whether this action may still change something in the app.
             *
             * @returns {boolean} False once it was given up, or the step is no longer wanted.
             */
            isWanted: () => !givenUp && isWanted(),
        };
        try {
            await withTimeout(() => run(action, context), ACTION_TIMEOUT_MS);
            changed = true;
        } catch (err) {
            givenUp = true;
            logger.warn(`${name} was skipped (${describeAction(action)}):`, err);
            // What the actions before it did still counts
            if (err instanceof TimeoutError) break;
        }
    }
    return changed;
}
