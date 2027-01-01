/**
 * Waits for a Qlik object to redraw after a step's actions changed something
 * it depends on, so the popover shows next to the new chart, not the old one.
 *
 * @module tour/wait-for-redraw
 */

import logger from '../util/logger';
import { isValidCssSelector } from '../util/css-selector';
import { waitForElement } from '../util/tab-switcher';
import { withTimeout } from './with-timeout';

/**
 * How long to wait in all before the step is shown anyway.
 *
 * @type {number}
 */
export const REDRAW_TIMEOUT_MS = 5000;

/**
 * How long an object's DOM must have been still to count as drawn.
 *
 * @type {number}
 */
const QUIET_MS = 250;

/**
 * Wait until nothing has changed inside an element for a while.
 *
 * @param {Element} element - The element to watch.
 * @param {number} timeout - Longest wait in milliseconds.
 *
 * @returns {Promise<void>} Resolves when the element is still, or the time is up.
 */
function untilStill(element, timeout) {
    return new Promise((resolve) => {
        let quiet;
        let limit;
        /**
         * Start counting the quiet time again.
         */
        const restart = () => {
            clearTimeout(quiet);
            quiet = setTimeout(done, QUIET_MS);
        };
        const observer = new MutationObserver(restart);
        /**
         * Stop watching.
         */
        const done = () => {
            observer.disconnect();
            clearTimeout(quiet);
            clearTimeout(limit);
            resolve();
        };
        observer.observe(element, {
            attributes: true,
            characterData: true,
            childList: true,
            subtree: true,
        });
        limit = setTimeout(done, timeout);
        restart();
    });
}

/**
 * Wait up to 2 seconds for a step's target to be on the page. The state that
 * the tour just published can fulfil the target's own show condition (#365).
 *
 * @param {string|undefined} selector - CSS selector of the target, if the step has one.
 *
 * @returns {Promise<void>} Resolves when it is there, or the time is up. Never rejects.
 */
export async function waitForTarget(selector) {
    if (isValidCssSelector(selector)) await waitForElement(selector);
}

/**
 * Wait for a Qlik object to redraw.
 *
 * The object's layout is read first: the engine answers once it has
 * calculated it with the new variable values, and a chart draws after that.
 * Then its element has to exist, and its DOM to be still for a moment. A
 * chart drawn on a canvas changes nothing in the DOM, so for one the moment
 * after the calculation is all the time it gets.
 *
 * Never rejects, and never closes the object: other parts of the sheet use
 * the same handle.
 *
 * @param {object} app - The app, with getObject().
 * @param {string} objectId - ID of the object.
 * @param {string} selector - CSS selector of its element.
 *
 * @returns {Promise<void>} Resolves when the object is drawn, or the time is up.
 */
export async function waitForRedraw(app, objectId, selector) {
    const deadline = Date.now() + REDRAW_TIMEOUT_MS;
    try {
        await withTimeout(async () => {
            const model = await app.getObject(objectId);
            await model.getLayout();
        }, REDRAW_TIMEOUT_MS);
        const element = await waitForElement(selector, Math.max(0, deadline - Date.now()));
        if (element) await untilStill(element, Math.max(0, deadline - Date.now()));
    } catch (err) {
        logger.warn(`Did not wait for object "${objectId}" to redraw:`, err);
    }
}
