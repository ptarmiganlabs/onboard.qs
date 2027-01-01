/**
 * Gets the sheet ready for the tour editor's "Preview This Step".
 *
 * @module tour/step-preview
 */

import { getObjectSelectorSync } from '../platform/index';
import { ensureTabVisible, getTabInfo } from '../util/tab-switcher';
import { runStepActions, targetsObject, waitsForRedraw } from './step-actions';
import { waitForRedraw, waitForTarget } from './wait-for-redraw';

/**
 * Do for a preview what a tour does before it shows a step: publish the
 * step's state, run its actions, wait until the engine has answered, and
 * then for the step's target, or for that to redraw if the step asks for it.
 *
 * @param {object} step - The step as it is in the editor, saved or not.
 * @param {object} context - What the preview runs in.
 * @param {object} context.app - The app the step's actions change.
 * @param {string} context.platformType - 'client-managed' or 'cloud'.
 * @param {() => boolean} context.isWanted - Whether the preview is still to be shown.
 * @param {string} context.label - Names the step in the log.
 * @param {(change: import('./undo-log').Change) => () => void} context.note - Told about each change
 *   right before it is made, so the caller can put it back when the preview closes. What it returns
 *   takes the note back.
 * @param {ReturnType<typeof import('./tour-state').openTourState>} [context.tourState] - Publishes
 *   the state (#365). The caller ends it when the preview closes. Null if nothing is published.
 * @param {() => Promise<import('./tour-state').PublishedStep>} [context.readPosition] - Gives what to
 *   publish. Asked once the variables are there: creating them makes the engine drop other calls.
 *
 * @returns {Promise<void>} Resolves when the step can be shown.
 */
export async function prepareStepPreview(
    step,
    { app, platformType, isWanted, label, note, tourState = null, readPosition }
) {
    let published = false;
    if (tourState) {
        await tourState.ready();
        if (!isWanted()) return;
        const position = await readPosition();
        if (!isWanted()) return;
        published = tourState.publish(position);
    }
    const ran = await runStepActions(step, { app, isWanted, label, note, tourState });
    // Everything below reads layouts, which are the old ones until then
    if (published) await tourState.answered();
    if ((!ran && !published) || !isWanted()) return;

    const objectId = targetsObject(step) ? step.targetObjectId : '';
    const waits = Boolean(objectId) && waitsForRedraw(step, published);
    if (objectId) {
        // highlightStep() would click the tab at once, also when the actions
        // have just made Sense redraw the container's tabs
        await ensureTabVisible(objectId, platformType, undefined, {
            changedApp: app,
            isWanted,
            // The tour editor is there only then, also for an Onboard.qs
            // object that is too small to have been rendered
            isEditing: true,
        });
        if (!isWanted()) return;
    }
    if (waits) {
        await waitForRedraw(app, objectId, getObjectSelectorSync(platformType, objectId));
    } else if (published && objectId) {
        // A target in a tab has been waited for above
        if (!getTabInfo(objectId)) {
            await waitForTarget(getObjectSelectorSync(platformType, objectId));
        }
    } else if (published && step.selectorType === 'css') {
        await waitForTarget(step.customCssSelector);
    }
}
