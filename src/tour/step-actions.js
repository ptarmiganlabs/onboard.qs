/**
 * Step actions — what a tour step does before it is shown (#363, #366).
 *
 * A step holds them as `actions`, a list run in order:
 *
 *     actions: [
 *         { type: 'setVariable', variable: 'vMeasure', value: 'Margin' },
 *         { type: 'selectValues', field: 'Region', value: 'North; South' },
 *     ]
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
import { isNotFound, withRetries } from './engine-calls';
import {
    findValues,
    findsAnything,
    putSelectionsBack,
    readSearch,
    readSelections,
    sameElements,
    selectedFields,
    selectInstead,
} from './selections';
import { putBacksDone } from './undo-log';
import { TimeoutError, withTimeout } from './with-timeout';

/** The type of an action that sets a Qlik variable. */
export const SET_VARIABLE = 'setVariable';

/** The type of an action that selects values in a field, by their text or number. */
export const SELECT_VALUES = 'selectValues';

/** The type of an action that selects the values in a field that a search finds. */
export const SELECT_MATCHING = 'selectMatching';

/** The type of an action that clears the selections in a field. */
export const CLEAR_FIELD = 'clearField';

/** The type of an action that clears all selections. */
export const CLEAR_ALL = 'clearAll';

/** The type of an action that applies a bookmark. */
export const APPLY_BOOKMARK = 'applyBookmark';

/**
 * The types of action a step can have, as the tour editor offers them.
 *
 * @type {Array<{value: string, label: string}>}
 */
export const ACTION_TYPE_OPTIONS = [
    { value: SET_VARIABLE, label: 'Set variable' },
    { value: SELECT_VALUES, label: 'Select values in a field' },
    { value: SELECT_MATCHING, label: 'Select matching values' },
    { value: CLEAR_FIELD, label: 'Clear a field' },
    { value: CLEAR_ALL, label: 'Clear all selections' },
    { value: APPLY_BOOKMARK, label: 'Apply bookmark' },
];

/**
 * What each type of action holds besides its type. A Map, because the type
 * can come from an imported file, and `constructor` is in every plain object.
 *
 * @type {Map<unknown, string[]>}
 */
export const ACTION_FIELDS = new Map([
    [SET_VARIABLE, ['variable', 'value']],
    [SELECT_VALUES, ['field', 'value']],
    [SELECT_MATCHING, ['field', 'value']],
    [CLEAR_FIELD, ['field']],
    [CLEAR_ALL, []],
    [APPLY_BOOKMARK, ['bookmarkId', 'bookmarkName']],
]);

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
    /**
     * One of the action's texts.
     *
     * @param {string} key - Which one.
     * @param {string} missing - What to say if there is none.
     *
     * @returns {string} The text.
     */
    const textOf = (key, missing) =>
        isSettableValue(action[key]) && String(action[key]).trim() !== ''
            ? String(action[key])
            : missing;
    switch (action?.type) {
        case SET_VARIABLE: {
            const { variable, value } = action;
            const name = typeof variable === 'string' ? textOf('variable', '') : '';
            const text = isSettableValue(value) ? value : '(no value)';
            return `Set ${name || '(no name)'} to ${value === '' ? 'an empty text' : text}`;
        }
        case SELECT_VALUES:
            return `Select ${textOf('value', '(no value)')} in ${textOf('field', '(no field)')}`;
        case SELECT_MATCHING:
            return `Select values matching ${textOf('value', '(no search)')} in ${textOf('field', '(no field)')}`;
        case CLEAR_FIELD:
            return `Clear ${textOf('field', '(no field)')}`;
        case CLEAR_ALL:
            return 'Clear all selections';
        case APPLY_BOOKMARK:
            return `Apply bookmark ${textOf('bookmarkName', textOf('bookmarkId', '(none chosen)'))}`;
        default:
            return 'Unsupported action';
    }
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
 * With look-alikes for `<` and `>`, so nothing in an imported tour can be
 * taken for HTML, however Sense puts the text on the page, and a search such
 * as `>=2025` can still be read.
 *
 * @param {object|null|undefined} step - Step configuration from a tour.
 *
 * @returns {string} Plain text.
 */
export function summarizeActions(step) {
    const actions = stepActions(step).map((action, i) => {
        const text = describeAction(action).replaceAll('<', '‹').replaceAll('>', '›');
        const cut = text.length > SUMMARY_LENGTH ? `${text.slice(0, SUMMARY_LENGTH)}…` : text;
        return `${i + 1}. ${cut}`;
    });
    if (actions.length === 0) {
        return 'No actions. A step can set variables, make selections or apply a bookmark before it is shown.';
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
 * Check the formula in an action's value.
 *
 * To be done before it is evaluated: the engine gives a message as the result
 * of a formula that can't be parsed, and `-` or 0 for one with a misspelt
 * field, and that would end up in the variable. The engine doesn't report a
 * misspelt field in a formula with a `$(…)`, or in a set modifier.
 *
 * @param {string} value - The value, starting with `=`.
 * @param {(formula: string) => Promise<object>} checkExpression - Asks the engine.
 *
 * @returns {Promise<string>} The formula, without its `=`. Rejects if it can't be used.
 */
async function checkedFormula(value, checkExpression) {
    const formula = value.slice(1);
    if (formula.trim() === '') throw new Error('its formula is empty');
    const check = await checkExpression(formula);
    if (check?.qErrorMsg) throw new Error(`its formula is not valid: ${check.qErrorMsg}`);
    const unknown = unknownNames(formula, check?.qBadFieldNames);
    if (unknown.length > 0) {
        throw new Error(`the app has no field or variable named ${unknown.join(', ')}`);
    }
    return formula;
}

/**
 * The text a variable is to be set to.
 *
 * @param {unknown} value - The action's value.
 * @param {object} app - The app, with checkExpression() and evaluate().
 *
 * @returns {Promise<string>} The value as text. Rejects if there is none to set.
 */
export async function resolveValue(value, app) {
    if (!isSettableValue(value)) throw new Error('it has no value to set');
    if (!isFormula(value)) return String(value);
    const formula = await checkedFormula(value, (text) => app.checkExpression(text));
    return String(await app.evaluate(formula));
}

/**
 * What a variable has now: a formula, or a text with perhaps a number behind it.
 *
 * @typedef {{formula: string}|{text: string, number: number|string}} VariableContent
 */

/**
 * Read what a variable has now, whether that is its own definition or
 * something set earlier in the user's session.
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
 * @returns {Promise<VariableContent>} What it has.
 */
async function readVariable(variable) {
    const raw = await variable.getRawContent();
    if (typeof raw !== 'string') throw new Error('the engine gave no raw content');
    if (isFormula(raw)) return { formula: raw };
    // Taken out of the layout now: the Sense client has one layout object
    // for a variable, and updates it the next time anyone asks for it
    const { qText, qNum } = await variable.getLayout();
    return { text: qText ?? '', number: qNum };
}

/**
 * How to give a variable back what it had.
 *
 * @param {object} variable - The variable.
 * @param {VariableContent} content - What it had, from readVariable().
 *
 * @returns {() => Promise<unknown>} Puts it back.
 */
function variablePutBack(variable, { formula, text, number }) {
    if (formula !== undefined) return () => variable.setStringValue(formula);
    return Number.isFinite(number)
        ? () => variable.setDualValue(text, number)
        : () => variable.setStringValue(text);
}

/**
 * Find out how to give a variable back what it has now.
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
     * @returns {Promise<VariableContent>} What it has.
     */
    const read = () => readVariable(variable);
    try {
        // The engine drops a call it is working on when something is set or
        // selected meanwhile, so one more try
        return variablePutBack(variable, await read().catch(read));
    } catch (err) {
        return () =>
            Promise.reject(new Error('what it had before could not be read', { cause: err }));
    }
}

/**
 * The change of a variable, for the undo log.
 *
 * @param {string} name - The variable's name.
 * @param {() => Promise<unknown>} putBack - Puts it back.
 *
 * @returns {import('./undo-log').Change} The change.
 */
const variableChange = (name, putBack) => ({
    key: `variable ${name}`,
    name: `variable "${name}"`,
    putBack,
});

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
    note(variableChange(name, putBack));
    await handle.setStringValue(text);
}

/**
 * Get the field an action is about.
 *
 * Its name may be in brackets, as in an expression. The lookups of values need
 * it without them, so that is tried first, but a field can also have a name
 * that is written with brackets.
 *
 * @param {object} app - The app.
 * @param {unknown} field - The action's field.
 *
 * @returns {Promise<{name: string, handle: object}>} The field's name, and the engine's object for
 *   it. Rejects if the app doesn't have it.
 */
async function getField(app, field) {
    if (typeof field !== 'string' || field.trim() === '') throw new Error('it has no field name');
    const written = field.trim();
    const [, inside] = written.match(/^\[((?:[^\]]|\]\])+)\]$/) ?? [];
    for (const name of inside ? [inside.replaceAll(']]', ']'), written] : [written]) {
        try {
            const handle = await withRetries(async () => app.getField(name));
            if (handle) return { name, handle };
        } catch (err) {
            if (!isNotFound(err)) throw err;
        }
    }
    throw new Error('the app has no field with that name');
}

/**
 * The text to select by, and the number behind it if it comes from a formula.
 *
 * @param {unknown} value - The action's value.
 * @param {object} app - The app.
 *
 * @returns {Promise<{text: string, number?: number}>} The two. Rejects if the formula can't be used.
 */
async function resolveDual(value, app) {
    if (!isSettableValue(value)) return { text: '' };
    if (!isFormula(value)) return { text: String(value) };
    const formula = await checkedFormula(value, (text) =>
        withRetries(async () => app.checkExpression(text))
    );
    const { qText, qIsNumeric, qNumber } = await withRetries(async () => app.evaluateEx(formula));
    return { text: qText ?? '', ...(qIsNumeric ? { number: qNumber } : {}) };
}

/** What separates the values of an action that selects several, as in Qlik's own buttons. */
const VALUE_SEPARATOR = ';';

/**
 * A number typed as plain digits, with a point for decimals.
 *
 * @type {RegExp}
 */
const PLAIN_NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)$/;

/**
 * The values an action is to select.
 *
 * @param {unknown} value - The action's value: a list separated by `;`, or a formula that gives one.
 * @param {object} app - The app.
 *
 * @returns {Promise<Array<import('./selections').WantedValue>>} The values. Rejects if there are none.
 */
async function wantedValues(value, app) {
    const { text: list, number } = await resolveDual(value, app);
    const texts = list
        .split(VALUE_SEPARATOR)
        .map((text) => text.trim())
        .filter((text) => text !== '');
    if (texts.length === 0) throw new Error('it has no value to select');
    if (texts.length === 1 && number !== undefined) return [{ text: texts[0], number }];
    return texts.map((text) =>
        PLAIN_NUMBER.test(text) ? { text, number: Number(text) } : { text }
    );
}

/**
 * The longest list of names or values to put in the log.
 *
 * @type {number}
 */
const LISTED = 10;

/**
 * List names or values for the log.
 *
 * @param {string[]} texts - The texts. Each is listed once.
 *
 * @returns {string} The first few, with commas.
 */
function listed(texts) {
    const unique = [...new Set(texts)];
    const more = unique.length > LISTED ? ` and ${unique.length - LISTED} more` : '';
    return `${unique.slice(0, LISTED).join(', ')}${more}`;
}

/**
 * List the fields whose selections Qlik holds on to, for the log.
 *
 * @param {Array<import('./selections').SelectedField>} fields - What is selected.
 *
 * @returns {string} The names of the locked ones and those that always have one selected value.
 */
const heldFields = (fields) =>
    listed(fields.filter((field) => field.locked || field.alwaysOne).map((field) => field.name));

/**
 * Change the selections, after noting them so they can be put back.
 *
 * All of them are noted, in every field and state: selecting in one field can
 * remove what is selected in another.
 *
 * @param {ActionContext} context - What the action runs in.
 * @param {() => Promise<unknown>} change - Makes the change. Gives false if the engine refuses it.
 * @param {object} [options] - Options.
 * @param {(fields: Array<import('./selections').SelectedField>) => boolean} [options.isDone] - Whether
 *   nothing needs to be changed, given what is selected.
 * @param {Array<import('./undo-log').Change>} [options.alsoChanges] - What else it changes.
 *
 * @returns {Promise<Array<import('./selections').SelectedField>>} What was selected before, or
 *   nothing if the change is no longer wanted. Rejects if the engine refused it.
 */
async function changeSelections(
    { app, isWanted, note },
    change,
    { isDone = () => false, alsoChanges = [] } = {}
) {
    // Reading them confirms a selection that is open in a chart
    if (!isWanted()) return [];
    const fields = await readSelections(app);
    if (!isWanted()) return [];
    if (isDone(fields)) return fields;
    // No await from here to the change, as in setVariable()
    const changes = [
        {
            key: 'selections',
            name: 'the selections',
            /**
             * Put back what was selected.
             *
             * @returns {Promise<void>} Rejects if something could not be put back.
             */
            putBack: () => putSelectionsBack(app, fields),
        },
        ...alsoChanges,
    ];
    const takeBack = changes.map((one) => note(one));
    if ((await change()) === false) {
        // Nothing has changed, so what the user selects later must stay
        takeBack.forEach((take) => take());
        const inTheWay = heldFields(fields);
        throw new Error(
            inTheWay === ''
                ? 'Qlik refused it'
                : `Qlik refused it, as it does for some values when a field is locked or always has one selected value: ${inTheWay}`
        );
    }
    return fields;
}

/**
 * Select values that were found in a field, instead of what is selected in it.
 *
 * @param {{name: string, handle: object}} field - The field, from getField().
 * @param {number[]} elements - The values, as the engine numbers them.
 * @param {ActionContext} context - What the action runs in.
 *
 * @returns {Promise<void>} Resolves once they are selected. Rejects if the engine refuses.
 */
async function selectElements({ name, handle }, elements, context) {
    await changeSelections(context, () => selectInstead(handle, elements), {
        /**
         * Whether the field always has one selected value, and has the right
         * one. Then there is nothing to change, also if it is locked.
         *
         * @param {Array<import('./selections').SelectedField>} fields - What is selected.
         *
         * @returns {boolean} True if so.
         */
        isDone: (fields) =>
            fields.some(
                (one) =>
                    one.alwaysOne &&
                    one.state === '$' &&
                    one.name === name &&
                    sameElements(one.elements, elements)
            ),
    });
}

/**
 * Select values in a field, instead of what is selected in it.
 *
 * @param {object} action - The action.
 * @param {string} action.field - Name of the field.
 * @param {string|number|boolean} action.value - The values, separated by `;`, or a formula.
 * @param {ActionContext} context - What the action runs in.
 *
 * @returns {Promise<void>} Resolves once they are selected. Rejects if none can be.
 */
async function selectValues({ field, value }, context) {
    const { app, warn } = context;
    const wanted = await wantedValues(value, app);
    const { name, handle } = await getField(app, field);
    const { elements, missing } = await findValues(app, name, wanted);
    if (elements.length === 0) {
        throw new Error(`the field has no value ${listed(missing)}`);
    }
    await selectElements({ name, handle }, elements, context);
    if (missing.length > 0) warn(`the field has no value ${listed(missing)}`);
}

/**
 * Select the values in a field that a search finds.
 *
 * @param {object} action - The action.
 * @param {string} action.field - Name of the field.
 * @param {string|number|boolean} action.value - The search, as in a filter pane, or a formula that
 *   gives one.
 * @param {ActionContext} context - What the action runs in.
 *
 * @returns {Promise<void>} Resolves once they are selected. Rejects if there are none.
 */
async function selectMatching({ field, value }, context) {
    const { app } = context;
    const { text: written } = await resolveDual(value, app);
    if (written.trim() === '') throw new Error('it has nothing to search for');
    const search = readSearch(written);
    const { name, handle } = await getField(app, field);
    const nothing = 'the search finds nothing in the field';
    if (search.isExact) {
        // Not by select(): with `'(a|b)'` or `'=1'` that finds other values
        const { elements } = await findValues(app, name, [{ text: search.text }]);
        if (elements.length === 0) throw new Error(nothing);
        await selectElements({ name, handle }, elements, context);
        return;
    }
    if (!(await findsAnything(app, name, search))) throw new Error(nothing);
    await changeSelections(context, () => handle.select(search.query));
}

/**
 * Clear the selections in a field.
 *
 * @param {object} action - The action.
 * @param {string} action.field - Name of the field.
 * @param {ActionContext} context - What the action runs in.
 *
 * @returns {Promise<void>} Resolves once it is cleared. Rejects if it can't be.
 */
async function clearField({ field }, context) {
    const { handle } = await getField(context.app, field);
    await changeSelections(context, () => handle.clear());
}

/**
 * Clear the selections in all fields and states, except locked fields and
 * those that always have one selected value.
 *
 * @param {object} _action - The action.
 * @param {ActionContext} context - What the action runs in.
 *
 * @returns {Promise<void>} Resolves once they are cleared.
 */
async function clearAll(_action, context) {
    const { app } = context;
    const fields = await changeSelections(context, () => app.clearAll());
    let kept = heldFields(fields);
    if (fields.filter((field) => field.alwaysOne).length > 1) {
        // Two that exclude each other's values keep all others from being cleared
        kept = await selectedFields(app).then(listed, () => kept);
    }
    if (kept !== '') {
        context.warn(
            `a locked field, or one that always has one selected value, kept these from being cleared: ${kept}`
        );
    }
}

/**
 * Find out which variables a bookmark changes, and how to put them back.
 *
 * It holds the values of text and number variables if it was saved with
 * them. The engine leaves a variable alone that has a formula now, or had one
 * when the bookmark was saved: then it has neither its text nor its number.
 *
 * @param {object} app - The app.
 * @param {Array<{qName: string, qValue: {qText?: string, qNumber?: number|string,
 *   qIsNumeric?: boolean}}>} items - What the bookmark holds.
 *
 * @returns {Promise<Array<import('./undo-log').Change>>} A change for each. Rejects if one of them
 *   can't be read.
 */
async function variablesChangedBy(app, items) {
    const changes = await Promise.all(
        items.map(async ({ qName, qValue }) => {
            const { qText, qNumber, qIsNumeric } = qValue ?? {};
            if (qText === undefined && qIsNumeric && qNumber === 'NaN') return [];
            let variable;
            try {
                variable = await withRetries(async () => app.getVariableByName(qName));
            } catch (err) {
                // Deleted since the bookmark was saved
                if (!isNotFound(err)) throw err;
            }
            if (!variable) return [];
            const now = await withRetries(() => readVariable(variable));
            const same = now.text === (qText ?? '') && String(now.number) === String(qNumber);
            if (now.formula !== undefined || same) return [];
            return [variableChange(qName, variablePutBack(variable, now))];
        })
    );
    return changes.flat();
}

/**
 * Apply a bookmark: its selections, and its variable values if it was saved
 * with them.
 *
 * @param {object} action - The action.
 * @param {string} action.bookmarkId - ID of the bookmark.
 * @param {ActionContext} context - What the action runs in.
 *
 * @returns {Promise<void>} Resolves once it is applied. Rejects if it can't be.
 */
async function applyBookmark({ bookmarkId }, context) {
    const { app, tourState, warn } = context;
    if (typeof bookmarkId !== 'string' || bookmarkId === '') {
        throw new Error('it has no bookmark');
    }
    let bookmark;
    try {
        bookmark = await withRetries(async () => app.getBookmark(bookmarkId));
    } catch (err) {
        if (!isNotFound(err)) throw err;
    }
    if (!bookmark) {
        throw new Error(`there is no bookmark with the ID ${bookmarkId} that this user can see`);
    }
    const layout = await withRetries(async () => bookmark.getLayout());
    const items = layout?.qBookmark?.qVariableItems ?? [];
    const others = items.filter(({ qName }) => !tourState?.holdsState(qName));
    const fields = await changeSelections(
        context,
        () => {
            const applying = app.applyBookmark(bookmarkId);
            // Without waiting, so nothing is calculated with an old state
            if (others.length < items.length) tourState.publishAgain();
            return applying;
        },
        { alsoChanges: await variablesChangedBy(app, others) }
    );
    const locked = fields.filter((field) => field.locked);
    if (locked.length > 0) {
        warn(
            `it also replaces the selections in locked fields: ${listed(locked.map((field) => field.name))}`
        );
    }
}

/**
 * What an action runs in.
 *
 * @typedef {object} ActionContext
 * @property {object} app - The app.
 * @property {() => boolean} isWanted - Whether the action is still to have an effect.
 * @property {(change: import('./undo-log').Change) => () => void} note - To be called right before
 *   the action changes something in the app, with how to put that back. What it returns takes the
 *   note back, for a change that the engine refused.
 * @property {(text: string) => void} warn - Logs a problem that doesn't keep the action from being
 *   carried out.
 * @property {ReturnType<typeof import('./tour-state').openTourState>} tourState - Publishes the
 *   state (#365), or null.
 */

/**
 * What runs each type of action. A Map, for the same reason as ACTION_FIELDS.
 *
 * @type {Map<unknown, (action: object, context: ActionContext) => Promise<void>>}
 */
const runners = new Map([
    [SET_VARIABLE, setVariable],
    [SELECT_VALUES, selectValues],
    [SELECT_MATCHING, selectMatching],
    [CLEAR_FIELD, clearField],
    [CLEAR_ALL, clearAll],
    [APPLY_BOOKMARK, applyBookmark],
]);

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
 * @param {(change: import('./undo-log').Change) => () => void} context.note - Told about each change
 *   right before it is made. What it returns takes the note back.
 * @param {ReturnType<typeof import('./tour-state').openTourState>} [context.tourState] - Publishes
 *   the state (#365), if the tour does that. A bookmark can overwrite it.
 *
 * @returns {Promise<boolean>} True if any action was carried out, so the sheet can have changed.
 */
export async function runStepActions(step, { app, isWanted, label, note, tourState = null }) {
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
            tourState,
            /**
             * Log a problem that doesn't keep the action from being carried out.
             *
             * @param {string} text - What it is.
             */
            warn: (text) => {
                if (!givenUp) logger.warn(`${name} (${describeAction(action)}): ${text}`);
            },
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
