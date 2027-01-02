/**
 * Calls to the Qlik engine that can fail for a moment.
 *
 * The engine drops a call it is working on when something is set or selected
 * meanwhile, with error 15. Measured on Qlik engines 12.2759 and 12.2941: it
 * often drops calls that read something, and some that create a session
 * object, but never one that changes the app.
 *
 * @module tour/engine-calls
 */

import logger from '../util/logger';

/**
 * How long to wait before each new try of a call that failed, in milliseconds.
 * Two objects that create their variables at the same time can make the engine
 * drop each other's calls more than once.
 *
 * @type {number[]}
 */
export const RETRY_PAUSES_MS = [0, 50, 100, 200];

/**
 * The error code of a call that the engine dropped (LOCERR_GENERIC_ABORTED).
 *
 * @type {number}
 */
const ABORTED_CODE = 15;

/**
 * The error codes for something that isn't there: the engine's own
 * (LOCERR_GENERIC_NOT_FOUND), and the one enigma.js has for it.
 *
 * @type {number[]}
 */
const NOT_FOUND_CODES = [2, -2];

/**
 * The error codes of an answer that another try won't change: no access
 * (LOCERR_GENERIC_ACCESS_DENIED), and not there.
 *
 * @type {number[]}
 */
const FINAL_CODES = [5, ...NOT_FOUND_CODES];

/**
 * An error of our own that another try won't change.
 */
export class FinalError extends Error {}

/**
 * The engine's code for an error.
 *
 * @param {object|null|undefined} err - The error. enigma.js gives the code on it, Sense's own wrapper under .error.
 *
 * @returns {number|undefined} The code, if there is one.
 */
export const codeOf = (err) => err?.code ?? err?.error?.code;

/**
 * Whether an error says that what was asked for isn't there.
 *
 * @param {object|null|undefined} err - The error.
 *
 * @returns {boolean} True if it does.
 */
export const isNotFound = (err) => NOT_FOUND_CODES.includes(codeOf(err));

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
export async function withRetries(work) {
    for (const pause of RETRY_PAUSES_MS) {
        try {
            return await work();
        } catch (err) {
            if (err instanceof FinalError || FINAL_CODES.includes(codeOf(err))) throw err;
        }
        if (pause > 0) await new Promise((resolve) => setTimeout(resolve, pause));
    }
    return work();
}

/**
 * The most session objects to keep for asking things, for each app.
 *
 * @type {number}
 */
const MAX_READERS = 2;

/**
 * How long a question can keep others waiting for its object, in milliseconds.
 * After that another object is made, in case the answer never comes.
 *
 * @type {number}
 */
export const TURN_MS = 1000;

/**
 * A session object that is kept to ask things through, one at a time.
 *
 * @typedef {object} Reader
 * @property {object} object - The session object.
 * @property {boolean} isUsed - Whether something has been asked through it before.
 */

/**
 * What is kept for an app.
 *
 * @typedef {object} Readers
 * @property {Reader[]} idle - Those that nothing is asked through now.
 * @property {number} turns - How many questions have their turn now.
 * @property {Array<() => void>} waiting - Gives a question that waits its turn, first come first served.
 * @property {boolean} areRefused - Whether the engine doesn't let objects be used this way.
 */

/**
 * The session objects kept, by app. They go away with the session.
 *
 * @type {WeakMap<object, Readers>}
 */
const readersByApp = new WeakMap();

/**
 * Get what is kept for an app.
 *
 * @param {object} app - The app.
 *
 * @returns {Readers} The same one each time.
 */
function readersOf(app) {
    if (!readersByApp.has(app)) {
        readersByApp.set(app, { idle: [], turns: 0, waiting: [], areRefused: false });
    }
    return readersByApp.get(app);
}

/**
 * The turn of a question to use an object.
 *
 * @typedef {object} Turn
 * @property {() => boolean} end - Ends it. Gives false if it was over already.
 * @property {Promise<void>} over - Resolves once it is over, also if that is because it took too long.
 */

/**
 * Wait until an object can be used.
 *
 * @param {Readers} readers - What is kept for the app.
 *
 * @returns {Promise<Turn>} The turn.
 */
async function startTurn(readers) {
    if (readers.turns < MAX_READERS) readers.turns += 1;
    else await new Promise((resolve) => readers.waiting.push(resolve));
    let isOver = false;
    let timer = null;
    let tell = null;
    const over = new Promise((resolve) => (tell = resolve));
    /**
     * End the turn, and give it to the next in line.
     *
     * @returns {boolean} False if it was over already.
     */
    const end = () => {
        if (isOver) return false;
        isOver = true;
        clearTimeout(timer);
        tell();
        const next = readers.waiting.shift();
        if (next) next();
        else readers.turns -= 1;
        return true;
    };
    timer = setTimeout(end, TURN_MS);
    return { end, over };
}

/**
 * Remove a session object. Nothing waits for it: a failure only leaves an
 * object behind that goes away with the session.
 *
 * @param {object} app - The app.
 * @param {object} object - The object.
 */
function removeObject(app, object) {
    (async () => app.destroySessionObject(object.id))().catch((err) =>
        logger.debug('Could not remove a session object:', err)
    );
}

/**
 * Ask something through an object that is made for it, and removed again.
 *
 * @template T
 * @param {object} app - The app.
 * @param {object} definition - The object's properties.
 * @param {(object: object) => Promise<T>} ask - Asks the object.
 *
 * @returns {Promise<T>} What it answers.
 */
async function askNewObject(app, definition, ask) {
    const object = await app.createSessionObject(definition);
    try {
        return await ask(object);
    } finally {
        removeObject(app, object);
    }
}

/**
 * Give an object its definition. Done with soft patches, because
 * setProperties() would light up Undo in the Sense client when the sheet is
 * being edited, and a user who may not edit the app can't always do it.
 *
 * @param {Reader} reader - The object.
 * @param {object} definition - The properties it is to have.
 *
 * @returns {Promise<boolean>} False if that can't be done with any object. Rejects if it only
 *   failed with this one, or for the moment.
 */
async function define(reader, definition) {
    const patches = Object.entries(definition)
        .filter(([name]) => name !== 'qInfo')
        .map(([name, value]) => ({
            qOp: 'add',
            qPath: `/${name}`,
            qValue: JSON.stringify(value),
        }));
    try {
        await reader.object.applyPatches(patches, true);
        return true;
    } catch (err) {
        // Without the code of the error, which could say that another try is
        // useless: that one gets another object
        if (reader.isUsed) throw new Error('a kept object could not be used', { cause: err });
        if (codeOf(err) === ABORTED_CODE) throw err;
        logger.debug('Session objects cannot be used more than once:', err);
        return false;
    }
}

/**
 * Empty an object, and only then let the next question use it. Measured on
 * Qlik Sense 2026-05: of two such calls sent together, the engine sometimes
 * does the last one first, and would empty the object after it was defined.
 * An object that isn't empty before its turn is over is removed.
 *
 * @param {object} app - The app.
 * @param {Reader|null} reader - The object, if there is one.
 * @param {boolean} isGood - Whether it can be used again: not after a failure.
 * @param {Turn} turn - The question's turn.
 *
 * @returns {Promise<void>} Resolves once the next question has its turn.
 */
async function release(app, reader, isGood, turn) {
    let isEmpty = false;
    try {
        if (isGood) {
            await Promise.race([reader.object.clearSoftPatches(), turn.over]);
            isEmpty = true;
        }
    } catch (err) {
        logger.debug('Could not empty a session object:', err);
    }
    // After a turn that took too long, others are kept instead of this one
    if (turn.end() && isEmpty) readersOf(app).idle.push(Object.assign(reader, { isUsed: true }));
    else if (reader) removeObject(app, reader.object);
}

/**
 * Ask the engine something that it only answers through an object. The object
 * is a session object, which is never saved in the app.
 *
 * To make one takes longer than all the rest: about 0.1 s in the Sense client
 * on Qlik Sense 2026-11. So they are kept, and given a new definition each time.
 *
 * @template T
 * @param {object} app - The app.
 * @param {object} definition - The object's properties.
 * @param {(object: object) => Promise<T>} ask - Asks the object. It has to fail if the layout
 *   doesn't have the part that belongs to the definition: the engine answers a patch that it can't
 *   read as if it had been done. It must not return the layout or parts of it: the Sense client
 *   changes those when the object is used again.
 *
 * @returns {Promise<T>} What it answers.
 */
export async function askSessionObject(app, definition, ask) {
    const readers = readersOf(app);
    if (readers.areRefused) return askNewObject(app, definition, ask);
    const turn = await startTurn(readers);
    let reader = null;
    let isGood = false;
    try {
        // That can have been found out while this waited for its turn
        if (readers.areRefused) return await askNewObject(app, definition, ask);
        reader = readers.idle.pop() ?? {
            object: await app.createSessionObject({ qInfo: { qType: 'Reader' } }),
            isUsed: false,
        };
        if (await define(reader, definition)) {
            const answer = await ask(reader.object);
            isGood = true;
            return answer;
        }
        const answer = await askNewObject(app, definition, ask);
        // Only now: if this had failed too, as without a connection, it would
        // not be because of the patches
        readers.areRefused = true;
        return answer;
    } finally {
        // Not awaited: the answer is there
        release(app, reader, isGood, turn);
    }
}
