/**
 * A time limit for calls to the Qlik engine, which can stay unanswered when
 * the connection is lost or a calculation is slow.
 *
 * @module tour/with-timeout
 */

/**
 * The error withTimeout() rejects with when the work takes too long.
 */
export class TimeoutError extends Error {
    /**
     * Create the error.
     *
     * @param {number} ms - The time limit that passed, in milliseconds.
     */
    constructor(ms) {
        super(`no answer within ${ms} ms`);
        this.name = 'TimeoutError';
    }
}

/**
 * Wait for some work, but no longer than a time limit. The work itself can't
 * be stopped: what it still does after the limit is up to the caller.
 *
 * @template T
 * @param {() => Promise<T>|T} work - Starts the work.
 * @param {number} ms - Time limit in milliseconds.
 *
 * @returns {Promise<T>} What the work gives. Rejects with its error, or with a TimeoutError.
 */
export async function withTimeout(work, ms) {
    let timer;
    try {
        return await Promise.race([
            work(),
            new Promise((_resolve, reject) => {
                timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}
