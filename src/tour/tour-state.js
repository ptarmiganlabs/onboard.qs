/**
 * Publishes the running tour's state in session variables, so expressions in
 * the app can follow the tour (#365).
 *
 * An Onboard.qs object with the setting on gives the app five variables, such
 * as `vOnboardStepIndex`. They are formulas that read a sixth, `vOnboardState`,
 * which holds everything as one text and is the only one that is ever set.
 * Each set of a variable is a step for Sense's Back button, so one set per
 * tour step is as few as it gets, and all five change at the same moment.
 *
 * How the engine treats session variables was measured on Qlik engines
 * 12.2759 and 12.2941:
 * - Creating one empties the user's Back and Forward history, and makes every
 *   object ask for its layout again. So they are created once per session.
 * - One can't be created over a variable the app has, but it can hide a field.
 * - Back brings the state's earlier value back. The layout shows that, while
 *   getRawContent() and getProperties() don't. setProperties() with the
 *   definition it already has does nothing, so only setStringValue() is used.
 * - A set or a selection makes the engine drop the layouts it is working on,
 *   and often a session variable it is creating. So calls are tried again.
 *
 * @module tour/tour-state
 */

import logger from '../util/logger';
import { extensionState } from '../util/extension-state';
import { withTimeout } from './with-timeout';

/** What the variables' names start with, unless the setting says otherwise. */
export const DEFAULT_PREFIX = 'vOnboard';

/**
 * The longest prefix allowed, in characters.
 *
 * @type {number}
 */
const MAX_PREFIX_LENGTH = 50;

/**
 * Prefixes that give names which work in an expression as they are. A space
 * or a hyphen, for one, would need brackets, or give a wrong answer without
 * any error.
 *
 * @type {RegExp}
 */
const VALID_PREFIX = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;

/**
 * How long a tour waits for the variables before its first step is shown
 * without them. They come late when the sheet has a chart that is slow to
 * calculate: the engine finishes that first.
 *
 * @type {number}
 */
export const READY_TIMEOUT_MS = 5000;

/**
 * How long a step waits for the engine's answer to the set of its state. It
 * normally takes less than 0.1 seconds, also while a chart is being
 * calculated, but longer if the connection is slow, and forever if it is lost.
 *
 * @type {number}
 */
export const ANSWER_TIMEOUT_MS = 5000;

/**
 * How long the setting must have been left alone in edit mode before the
 * variables are created. Otherwise each stage of a prefix being typed could
 * give the app six more, and empty the user's Back history again.
 *
 * @type {number}
 */
export const SETTLE_MS = 2000;

/**
 * How long to wait before each new try of a call that failed, in milliseconds.
 * Two objects that create their variables at the same time can make the engine
 * drop each other's calls more than once.
 *
 * @type {number[]}
 */
export const RETRY_PAUSES_MS = [0, 50, 100, 200];

/**
 * The error codes for a variable that isn't there: the engine's own
 * (LOCERR_GENERIC_NOT_FOUND), and the one enigma.js has for it.
 *
 * @type {number[]}
 */
const NOT_FOUND_CODES = [2, -2];

/**
 * The error codes of an answer that another try won't change: no access
 * (LOCERR_GENERIC_ACCESS_DENIED), and no such variable.
 *
 * @type {number[]}
 */
const FINAL_CODES = [5, ...NOT_FOUND_CODES];

/** Between the parts of the state text: the control character "unit separator". */
const SEPARATOR = '\u001f';

/** The state text while no tour runs: index, count, ID and name. */
const IDLE = ['0', '0', '', ''].join(SEPARATOR);

/**
 * What a tour publishes about the step it shows.
 *
 * @typedef {object} PublishedStep
 * @property {number} index - The step's place in the tour, from 1, as the tour editor shows it.
 * @property {number} count - How many steps the tour has, those its show conditions hide included.
 * @property {string} [id] - The tour's ID.
 * @property {string} [name] - The tour's name.
 */

/**
 * The state text for a step.
 *
 * @param {PublishedStep} step - The step.
 *
 * @returns {string} Index, count, ID and name, with a separator between them.
 */
function stateText({ index, count, id, name }) {
    // A separator inside a name would cut it off there
    const clean = [id, name].map((text) => String(text ?? '').replaceAll(SEPARATOR, ''));
    return [index, count, ...clean].join(SEPARATOR);
}

/**
 * The variables for a prefix: the state, and the formulas that read it.
 *
 * @param {string} prefix - A valid prefix.
 *
 * @returns {{state: string, formulas: {[name: string]: string}}} The name of the variable that is
 *   set, and the definitions of the others by name, in the order they are listed to the user.
 */
function variablesFor(prefix) {
    const state = `${prefix}State`;
    /**
     * A formula for one part of the state.
     *
     * @param {number} n - The part's place, from 1.
     *
     * @returns {string} The formula, without its '='.
     */
    const part = (n) => `SubField(${state}, Chr(31), ${n})`;
    return {
        state,
        formulas: {
            [`${prefix}TourName`]: `=${part(4)}`,
            [`${prefix}TourId`]: `=${part(3)}`,
            [`${prefix}StepIndex`]: `=Num#(${part(1)})`,
            [`${prefix}StepCount`]: `=Num#(${part(2)})`,
            [`${prefix}TourRunning`]: `=If(Num#(${part(1)}) > 0, 1, 0)`,
        },
    };
}

/**
 * Read the setting of an Onboard.qs object.
 *
 * @param {object|null|undefined} setting - The object's `tourState`. Objects saved before the
 *   setting existed have none.
 *
 * @returns {{publish: boolean, prefix: string, problem: string}} Whether to publish, the prefix,
 *   and what is wrong with it, or an empty text. An empty prefix is the default one.
 */
function readSetting(setting) {
    const typed = typeof setting?.prefix === 'string' ? setting.prefix.trim() : '';
    const prefix = typed || DEFAULT_PREFIX;
    let problem = '';
    if (!VALID_PREFIX.test(prefix)) {
        problem =
            'The prefix has to start with a letter or _, and can only have letters, digits and _.';
    } else if ([...prefix].length > MAX_PREFIX_LENGTH) {
        problem = `The prefix can have ${MAX_PREFIX_LENGTH} characters at most.`;
    }
    return { publish: setting?.publish === true, prefix, problem };
}

/**
 * Say which variables a setting gives, or what is wrong with it, for the
 * property panel. Sense's own list of variables doesn't show them.
 *
 * @param {object|null|undefined} setting - The object's `tourState`.
 *
 * @returns {string} Plain text. Never repeats a prefix that isn't valid.
 */
export function describeTourState(setting) {
    const { prefix, problem } = readSetting(setting);
    if (problem) return `Nothing is published. ${problem}`;
    return `Use these in expressions: ${Object.keys(variablesFor(prefix).formulas).join(', ')}.`;
}

/**
 * The engine's code for an error.
 *
 * @param {object|null|undefined} err - The error. enigma.js gives the code on it, Sense's own wrapper under .error.
 *
 * @returns {number|undefined} The code, if there is one.
 */
const codeOf = (err) => err?.code ?? err?.error?.code;

/**
 * Do something, and try again a few times if it fails. The engine drops a
 * call it is working on when something is set or selected meanwhile.
 *
 * @template T
 * @param {() => Promise<T>} work - Starts the work.
 *
 * @returns {Promise<T>} What the work gives. Rejects if the last try fails, or at once with an
 *   answer that another try won't change.
 */
async function withRetries(work) {
    for (const pause of RETRY_PAUSES_MS) {
        try {
            return await work();
        } catch (err) {
            if (
                err instanceof NameTakenError ||
                err instanceof NotNeededError ||
                FINAL_CODES.includes(codeOf(err))
            ) {
                throw err;
            }
        }
        if (pause > 0) await new Promise((resolve) => setTimeout(resolve, pause));
    }
    return work();
}

/**
 * The error for a name that the app already uses for something of its own.
 */
class NameTakenError extends Error {
    /**
     * Create the error.
     *
     * @param {string} name - The name.
     */
    constructor(name) {
        super(`the app already uses the name "${name}"`);
        this.name = 'NameTakenError';
    }
}

/**
 * The error for variables that nothing publishes in any more, because the
 * setting was changed before they were created.
 */
class NotNeededError extends Error {}

/**
 * The engine ID given to a variable of ours, which tells it from the app's.
 *
 * @param {string} name - The variable's name.
 *
 * @returns {string} The ID.
 */
const ownId = (name) => `onboard-qs-${name}`;

/**
 * Whether the app has none of some names: no variable, field or master
 * measure. checkExpression() lists the names it doesn't know.
 *
 * @param {object} app - The app.
 * @param {string[]} names - The names.
 *
 * @returns {Promise<boolean>} True if all of them are free.
 */
async function areFree(app, names) {
    const expression = names.map((name) => `[${name}]`).join('&');
    const check = await withRetries(async () => app.checkExpression(expression));
    return check?.qBadFieldNames?.length === names.length;
}

/**
 * Find a variable that Onboard.qs created earlier in this session, as before
 * a page refresh, or that another Onboard.qs object did.
 *
 * @param {object} app - The app.
 * @param {string} name - The variable's name.
 * @param {typeof withRetries} [attempt] - Makes each call. With retries when
 *   left out. A caller that tries again itself makes each call once.
 *
 * @returns {Promise<object|null>} The variable, or null if there is none with that name. Rejects
 *   with a NameTakenError if the app has one of its own, or with the engine's error if it can't be
 *   looked up.
 */
async function findOwn(app, name, attempt = withRetries) {
    let variable;
    try {
        variable = await attempt(async () => app.getVariableByName(name));
    } catch (err) {
        // For a name without a variable, the engine gives an empty answer, and
        // the client makes an error of it, with a code of its own. The
        // engine's own errors have positive codes, and say nothing about the
        // name: a dropped call, or no access
        const code = codeOf(err);
        if (code > 0 && !NOT_FOUND_CODES.includes(code)) throw err;
    }
    if (!variable) return null;
    const properties = await attempt(async () => variable.getProperties());
    if (properties?.qInfo?.qId !== ownId(name)) throw new NameTakenError(name);
    return variable;
}

/**
 * Create a session variable. Two tabs that share a session can do so at the
 * same time, and then the engine refuses the second, which uses the first's.
 * So after each failure the variable is looked up before the next try.
 *
 * @param {object} app - The app.
 * @param {string} name - The variable's name.
 * @param {string} definition - Its value or formula.
 * @param {() => boolean} isNeeded - Whether anything still publishes in it.
 *
 * @returns {Promise<{variable: object, existed: boolean}>} The variable, and whether it was there.
 *   Rejects with a NotNeededError if it isn't needed any more.
 */
const createOrFind = (app, name, definition, isNeeded) =>
    withRetries(async () => {
        // Creating one empties the user's Back and Forward history
        if (!isNeeded()) throw new NotNeededError();
        try {
            const variable = await app.createSessionVariable({
                qInfo: { qId: ownId(name), qType: 'variable' },
                qName: name,
                qDefinition: definition,
                qComment: 'Set by Onboard.qs while a tour runs',
                qIncludeInBookmark: false,
            });
            return { variable, existed: false };
        } catch (err) {
            // Retries here too would multiply the calls to a busy engine
            const variable = await findOwn(app, name, (work) => work());
            if (!variable) throw err;
            return { variable, existed: true };
        }
    });

/**
 * Get the variables for a prefix, and create those that aren't there. If the
 * app uses any of the names, none is created: the five need the sixth.
 *
 * @param {object} app - The app.
 * @param {string} prefix - A valid prefix.
 * @param {() => boolean} isNeeded - Whether anything still publishes in them.
 *
 * @returns {Promise<{variable: object, existed: boolean}>} The variable that holds the state, and
 *   whether it was there. Rejects if the variables can't be used, or aren't needed any more.
 */
async function getVariables(app, prefix, isNeeded) {
    const { state, formulas } = variablesFor(prefix);
    // The state first: the others read it, and the engine keeps the order
    const definitions = Object.entries({ [state]: IDLE, ...formulas });
    const names = definitions.map(([name]) => name);

    const existing = new Map();
    if (!(await areFree(app, names))) {
        for (const name of names) {
            let own = await findOwn(app, name);
            if (!own && !(await areFree(app, [name]))) {
                // Another tab can have created it between these two calls
                own = await findOwn(app, name);
                if (!own) throw new NameTakenError(name);
            }
            if (own) existing.set(name, own);
        }
    }
    const [stateVariable] = await Promise.all(
        definitions.map(([name, definition]) =>
            existing.has(name)
                ? { variable: existing.get(name), existed: true }
                : createOrFind(app, name, definition, isNeeded)
        )
    );
    return stateVariable;
}

/**
 * Who publishes now, by app and prefix: a tour or a step preview. Only that
 * one may go back to idle, so the late end of an old tour can't clear what a
 * newer one has published.
 *
 * @type {Map<string, object>}
 */
const owners = new Map();

/**
 * Create a publisher.
 *
 * @param {object} app - The app.
 * @param {string} prefix - A valid prefix.
 *
 * @returns {{key: string, users: Set<object>, prepare: () => Promise<void>, isUsable: () => boolean, set: (text: string) => void, clear: () => void, answered: () => Promise<void>}}
 *   The publisher. It does nothing in the app until prepare() is called.
 */
function createPublisher(app, prefix) {
    const key = `${app.id} ${prefix}`;
    const users = new Set();
    let variable = null;
    let failed = false;
    // A text to set once the variables are there
    let waiting = null;
    // The attempt to get them that is under way, or the last one there will be
    let preparing = null;
    let reported = false;
    // The last set, resolved once the engine has answered it. Never rejects
    let sending = Promise.resolve();

    /**
     * Whether anything publishes here: an object by its setting, or a tour or
     * step preview under way.
     *
     * @returns {boolean} False if the setting was turned off or got another prefix, or the object
     *   has gone.
     */
    const isNeeded = () =>
        users.size > 0 ||
        [...objects.values()].some(
            (object) => !object.gone && object.app === app && object.prefix === prefix
        );

    /**
     * Ask the engine to set the state, without waiting for its answer. It
     * handles calls in the order they come, so what it calculates after this
     * uses the new state. The Sense client gives an object's layout from a
     * copy of its own, though, and that is the old one until the engine has
     * answered: see answered().
     *
     * @param {string} text - The state text.
     */
    const send = (text) => {
        sending = Promise.resolve(variable.setStringValue(text)).then(
            () => {},
            (err) => logger.warn(`Could not set the tour state variable "${prefix}State":`, err)
        );
    };

    /**
     * Go back to idle after a page refresh in the middle of a tour, or a tab
     * closed then. The session, and so the state, can have outlived the page.
     *
     * Waits until the sheet's tab containers have been looked up, because the
     * set would make the engine drop those calls.
     *
     * @returns {Promise<void>} Resolves when that is done, or was not needed.
     */
    const clearLeftover = async () => {
        await extensionState.tabContainerMapReady;
        const layout = await withRetries(async () => variable.getLayout());
        if (!owners.has(key) && (layout?.qText ?? '') !== IDLE) send(IDLE);
    };

    /**
     * Get the variables, and set what was published while they were missing.
     *
     * @returns {Promise<void>} Resolves when they are there, or can't be. Never rejects.
     */
    const start = async () => {
        let existed;
        try {
            ({ variable, existed } = await getVariables(app, prefix, isNeeded));
        } catch (err) {
            failed = true;
            // Out of date by the time a later attempt succeeds
            waiting = null;
            const reason = 'The state of tours is not published in variables:';
            if (err instanceof NameTakenError) {
                logger.warn(`${reason} ${err.message}. Choose another prefix.`);
                return;
            }
            preparing = null;
            if (err instanceof NotNeededError) return;
            // Each tour tries again, and a user without access would get a
            // warning for every one
            if (!reported) logger.warn(reason, err);
            reported = true;
            return;
        }
        if (waiting !== null) {
            send(waiting);
            waiting = null;
        } else if (existed) {
            clearLeftover().catch((err) =>
                logger.warn(`Could not check the tour state variable "${prefix}State":`, err)
            );
        }
    };

    return {
        /** Names the app and the prefix. */
        key,

        /** The tours and step previews under way that publish here. */
        users,

        /**
         * Get the variables, unless they are there, or their names are taken.
         * If an earlier attempt failed for another reason, try again. Creates
         * nothing if the setting is turned off before it gets that far.
         *
         * @returns {Promise<void>} Resolves when they are there, or can't be. Never rejects.
         */
        prepare: () => {
            if (!preparing) {
                failed = false;
                preparing = start();
            }
            return preparing;
        },

        /**
         * Whether there are variables to publish in, as far as is known.
         *
         * @returns {boolean} False if the last attempt to get them failed.
         */
        isUsable: () => !failed,

        /**
         * Set the state, or keep it until the variables are there.
         *
         * @param {string} text - The state text.
         */
        set: (text) => {
            if (variable) send(text);
            else waiting = text;
        },

        /**
         * Go back to idle.
         */
        clear: () => {
            if (variable) send(IDLE);
            // They are created with idle values
            else waiting = null;
        },

        /**
         * Wait for the engine's answer to the last set. If there are no
         * variables yet, nothing has been set.
         *
         * @returns {Promise<void>} Resolves then, also if it refused. Never rejects.
         */
        answered: () => sending,
    };
}

/**
 * The publishers in use. Kept by app object rather than by app ID, so a new
 * connection to the same app gets variables of its own.
 *
 * @type {WeakMap<object, Map<string, ReturnType<typeof createPublisher>>>}
 */
const publishers = new WeakMap();

/**
 * Get the publisher for a prefix in an app. Onboard.qs objects with the same
 * prefix share one.
 *
 * @param {object} app - The app.
 * @param {string} prefix - A valid prefix.
 *
 * @returns {ReturnType<typeof createPublisher>} The publisher.
 */
function getPublisher(app, prefix) {
    if (!publishers.has(app)) publishers.set(app, new Map());
    const byPrefix = publishers.get(app);
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, createPublisher(app, prefix));
    return byPrefix.get(prefix);
}

/**
 * Where the Onboard.qs objects seen so far publish, by app ID and object ID.
 * An object that doesn't publish isn't in it. One that has gone stays, marked:
 * Sense also destroys an object to make it anew, and a tour of its that is
 * starting then still has to find out where to publish.
 *
 * @type {Map<string, {app: object, prefix: string, gone: boolean}>}
 */
const objects = new Map();

/**
 * The key of an object in `objects`.
 *
 * @param {object} app - The app.
 * @param {string} objectId - The object's ID.
 *
 * @returns {string} The key.
 */
const objectKey = (app, objectId) => `${app.id} ${objectId}`;

/**
 * Invalid prefixes already reported in the console.
 *
 * @type {Set<string>}
 */
const reportedPrefixes = new Set();

/**
 * Follow the setting of an Onboard.qs object: remember where its tours
 * publish, and create the variables if it publishes. They get idle values,
 * so expressions that use them work before any tour has run.
 *
 * To be called when the object loads and each time the setting changes. What
 * it returns is to be called before the next time, and when the object goes:
 * it is deleted, or its sheet is left. Variables that are being made only for
 * an object that has gone are not created.
 *
 * @param {object} app - The app.
 * @param {object} layout - The object's layout.
 * @param {object} [options] - Options.
 * @param {boolean} [options.editing] - Whether the sheet is being edited. The setting then has to
 *   be left alone for a moment before anything is created.
 *
 * @returns {() => void} Notes that the object has gone, and stops waiting for that moment.
 */
export function followTourState(app, layout, { editing = false } = {}) {
    const objectId = layout?.qInfo?.qId;
    if (!app || !objectId) return () => {};
    const { publish, prefix, problem } = readSetting(layout.tourState);
    const key = objectKey(app, objectId);
    const registration = { app, prefix, gone: false };
    if (publish && !problem) objects.set(key, registration);
    else objects.delete(key);
    if (!publish) return () => {};

    /**
     * Note that the object has gone. If it has been rendered again since, it
     * has a new registration, which this leaves alone.
     */
    const leave = () => {
        registration.gone = true;
    };

    /**
     * Create the variables, or say why there are none.
     */
    const act = () => {
        if (!problem) {
            getPublisher(app, prefix).prepare();
        } else if (!reportedPrefixes.has(prefix)) {
            reportedPrefixes.add(prefix);
            logger.warn(`The state of tours is not published in variables: ${problem}`);
        }
    };
    if (!editing) {
        act();
        return leave;
    }
    const timer = setTimeout(act, SETTLE_MS);
    return () => {
        clearTimeout(timer);
        leave();
    };
}

/**
 * Find out where an Onboard.qs object's tours publish.
 *
 * @param {object|null|undefined} app - The app.
 * @param {string|null|undefined} objectId - The object's ID.
 * @param {object} [setting] - The object's `tourState`, used if the object hasn't been rendered, at
 *   least not since the connection to the app was made. The tour editor can be opened for one that
 *   is too small for that.
 *
 * @returns {{app: object, prefix: string}|null} The app and the prefix, or null if they don't.
 */
function whereToPublish(app, objectId, setting) {
    if (!app || !objectId) return null;
    const known = objects.get(objectKey(app, objectId));
    if (known && (known.app === app || !setting)) return known;
    const { publish, prefix, problem } = readSetting(setting);
    return publish && !problem ? { app, prefix } : null;
}

/**
 * Whether the tours of an Onboard.qs object publish their state.
 *
 * @param {object|null|undefined} app - The app.
 * @param {string|null|undefined} objectId - The object's ID.
 * @param {object} [setting] - The object's `tourState`, used if the object hasn't been rendered.
 *
 * @returns {boolean} True if they do.
 */
export function publishesTourState(app, objectId, setting) {
    return whereToPublish(app, objectId, setting) !== null;
}

/**
 * Get ready to publish the state of a tour or a step preview.
 *
 * @param {object|null|undefined} app - The app.
 * @param {string|null|undefined} objectId - ID of the Onboard.qs object it belongs to.
 * @param {object} [setting] - The object's `tourState`, used if the object hasn't been rendered.
 *
 * @returns {{ready: () => Promise<void>, publish: (step: PublishedStep) => boolean, answered: () => Promise<void>, end: () => void}|null}
 *   Null if the object doesn't publish.
 */
export function openTourState(app, objectId, setting) {
    const where = whereToPublish(app, objectId, setting);
    if (!where) return null;
    const publisher = getPublisher(where.app, where.prefix);
    const owner = {};
    let waited = null;
    return {
        /**
         * Wait for the variables: up to READY_TIMEOUT_MS in all, however
         * often it is called.
         *
         * @returns {Promise<void>} Resolves when they are there, can't be, or the time is up.
         */
        ready: () => {
            publisher.users.add(owner);
            waited ??= withTimeout(publisher.prepare, READY_TIMEOUT_MS).catch(() =>
                logger.warn('The tour goes on, and its state is published later: no variables yet')
            );
            return waited;
        },

        /**
         * Publish a step, without waiting for the engine.
         *
         * @param {PublishedStep} step - The step.
         *
         * @returns {boolean} False if there are no variables to publish in.
         */
        publish: (step) => {
            if (!publisher.isUsable()) return false;
            owners.set(publisher.key, owner);
            publisher.set(stateText(step));
            return true;
        },

        /**
         * Wait until the engine has answered what publish() sent, up to
         * ANSWER_TIMEOUT_MS. Before that, the Sense client can still give the
         * layouts from before it.
         *
         * @returns {Promise<void>} Resolves then, or when the time is up. Never rejects.
         */
        answered: () =>
            withTimeout(publisher.answered, ANSWER_TIMEOUT_MS).catch(() =>
                logger.warn('The tour goes on without an answer from Qlik about its state')
            ),

        /**
         * Go back to idle, unless something else has published since, or this
         * one never did.
         */
        end: () => {
            publisher.users.delete(owner);
            if (owners.get(publisher.key) !== owner) return;
            owners.delete(publisher.key);
            publisher.clear();
        },
    };
}
