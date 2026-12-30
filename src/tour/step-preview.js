/**
 * Gets the sheet ready for the tour editor's "Preview This Step".
 *
 * @module tour/step-preview
 */

import { getObjectSelectorSync } from '../platform/index';
import { ensureTabVisible } from '../util/tab-switcher';
import { runStepActions, targetsObject, waitsForRedraw } from './step-actions';
import { waitForRedraw } from './wait-for-redraw';

/**
 * Do for a preview what a tour does before it shows a step: run the step's
 * actions, and wait for its object to redraw if the step asks for that.
 *
 * @param {object} step - The step as it is in the editor, saved or not.
 * @param {object} context - What the preview runs in.
 * @param {object} context.app - The app the step's actions change.
 * @param {string} context.platformType - 'client-managed' or 'cloud'.
 * @param {() => boolean} context.isWanted - Whether the preview is still to be shown.
 * @param {string} context.label - Names the step in the log.
 * @param {(change: import('./undo-log').Change) => void} context.note - Told about each change
 *   right before it is made, so the caller can put it back when the preview closes.
 *
 * @returns {Promise<void>} Resolves when the step can be shown.
 */
export async function prepareStepPreview(step, { app, platformType, isWanted, label, note }) {
    const changed = await runStepActions(step, { app, isWanted, label, note });
    const objectId = targetsObject(step) ? step.targetObjectId : '';
    if (!changed || !isWanted() || !objectId || !waitsForRedraw(step)) return;
    await ensureTabVisible(objectId, platformType);
    if (!isWanted()) return;
    await waitForRedraw(app, objectId, getObjectSelectorSync(platformType, objectId));
}
