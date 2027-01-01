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
 * Ask the engine something that it only answers through an object. The object
 * is a session object, which is never saved in the app, and is removed again.
 *
 * @template T
 * @param {object} app - The app.
 * @param {object} definition - The object's properties.
 * @param {(object: object) => Promise<T>} ask - Asks the object.
 *
 * @returns {Promise<T>} What it answers.
 */
export async function askSessionObject(app, definition, ask) {
    const object = await app.createSessionObject(definition);
    try {
        return await ask(object);
    } finally {
        // Not awaited: the answer is there, and a failure only leaves an
        // object behind that goes away with the session
        (async () => app.destroySessionObject(object.id))().catch((err) =>
            logger.debug('Could not remove a session object:', err)
        );
    }
}
