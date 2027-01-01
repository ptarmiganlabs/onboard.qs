/**
 * Remembers what step actions changed in the app, so it can be put back when
 * a tour ends, when the user goes back a step, or when a preview closes (#364).
 *
 * A tour, and each preview of a step, has a log of its own. An action adds
 * an entry right before it changes something: a key that says what it
 * changes, and a function that puts the old state back. The log knows
 * nothing about variables, so other kinds of action can use it too.
 *
 * @module tour/undo-log
 */

import logger from '../util/logger';
import { withTimeout } from './with-timeout';

/**
 * How long putting one thing back may take before the tour goes on.
 *
 * @type {number}
 */
export const PUT_BACK_TIMEOUT_MS = 5000;

/**
 * Settles when everything being put back now, in any log, has been put back
 * or given up.
 *
 * @type {Promise<unknown>}
 */
let underWay = Promise.resolve();

/**
 * Wait until nothing is being put back. A step's actions wait for this before
 * they note what the app looks like, so a tour started right after another
 * doesn't take the first tour's values for the user's own.
 *
 * @returns {Promise<unknown>} Resolves within PUT_BACK_TIMEOUT_MS. Never rejects.
 */
export function putBacksDone() {
    return underWay;
}

/**
 * What an action is about to change.
 *
 * @typedef {object} Change
 * @property {string} key - What it changes. Two changes of the same thing have the same key.
 * @property {string} name - The same for the log, such as `variable "vYear"`.
 * @property {() => Promise<unknown>} putBack - Puts back what is there now. Rejects if it can't.
 */

/**
 * Create a log of changes.
 *
 * @param {string} label - Names the tour or preview in warnings, such as `Tour "Demo"`.
 *
 * @returns {{note: (step: number, change: Change) => () => void, putBack: (fromStep?: number) => Promise<boolean>}}
 *   `note()` adds a change that a step is about to make, and gives what takes it out again.
 *   `putBack()` undoes the changes of a step and those after it, or all of them.
 */
export function createUndoLog(label) {
    /**
     * Changes in effect, oldest first. `takenFrom` is the `fromStep` of the
     * putBack() that is undoing a change now, or null.
     *
     * @type {Array<Change & {step: number, takenFrom: number|null}>}
     */
    let changes = [];

    /**
     * Put one thing back to what it was before the oldest of some changes.
     *
     * @param {Array<Change & {takenFrom: number|null}>} sameThing - Changes with the same key, oldest
     *   first.
     * @param {number} fromStep - The first step being undone.
     *
     * @returns {Promise<boolean>} False, after logging why, if it could not be put back.
     */
    const undo = async (sameThing, fromStep) => {
        const [oldest] = sameThing;
        try {
            await withTimeout(oldest.putBack, PUT_BACK_TIMEOUT_MS);
            changes = changes.filter((change) => !sameThing.includes(change));
            return true;
        } catch (err) {
            logger.warn(`${label}: could not put back ${oldest.name}:`, err);
            // Still in effect, so the end of the tour tries again
            for (const change of sameThing) {
                if (change.takenFrom === fromStep) change.takenFrom = null;
            }
            return false;
        }
    };

    return {
        /**
         * Add a change, right before it is made.
         *
         * @param {number} step - Position of the step whose action makes it.
         * @param {Change} change - The change.
         *
         * @returns {() => void} Takes it out again, for a change that the engine refused. Without that,
         *   the end of the tour would undo what the user has done since.
         */
        note: (step, change) => {
            const noted = { ...change, step, takenFrom: null };
            changes.push(noted);
            return () => {
                changes = changes.filter((other) => other !== noted);
            };
        },

        /**
         * Undo the changes of a step and those after it.
         *
         * Each thing is put back once, however many times it was changed, and
         * the engine is asked for all of it before this returns. It handles
         * calls in the order they come, so what is put back stays that way,
         * even if a change made just before has not been answered yet.
         *
         * @param {number} [fromStep] - Position of the first step to undo. Without it, all of them.
         *
         * @returns {Promise<boolean>} False if something could not be put back. Never rejects.
         */
        putBack: (fromStep = 0) => {
            const byKey = new Map();
            for (const change of changes) {
                if (change.step < fromStep) continue;
                // Being undone already, by an earlier end. What only a Previous
                // is undoing is sent again: if that fails, the tour is gone by
                // then, and nothing would try once more.
                if (change.takenFrom !== null && change.takenFrom <= fromStep) continue;
                change.takenFrom = fromStep;
                byKey.set(change.key, [...(byKey.get(change.key) ?? []), change]);
            }
            const work = Promise.all(
                [...byKey.values()].map((sameThing) => undo(sameThing, fromStep))
            );
            underWay = Promise.all([underWay, work]);
            return work.then((results) => results.every(Boolean));
        },
    };
}
