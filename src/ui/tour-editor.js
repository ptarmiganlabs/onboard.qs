import logger from '../util/logger';
import { generateUUID } from '../util/uuid';
import { destroyTour, highlightStep, openPreview } from '../tour/tour-runner';
import { detectPlatformType, getPlatformAdapter } from '../platform/index';
import { exportToursAndTheme, importFromFile, mergeTours } from '../tour/tour-io';
import { createTabbedMarkdownEditor } from './markdown-toolbar';
import { confirmDiscardChanges } from './confirm-discard';
import { holdKeys } from './keyboard-guard';
import { enableStepDrag } from './step-drag';
import { DIALOG_SIZE_OPTIONS, getDialogSize } from '../util/dialog-size';
import { wrapExpressions, overlayExpressions, readNumberOrFormula } from '../util/expressions';
import { defaultTexts, newTourTexts } from '../util/default-texts';
import { isInvalidSelectorText } from '../util/css-selector';
import {
    ACTION_FIELDS,
    ACTION_TIMEOUT_MS,
    ACTION_TYPE_OPTIONS,
    APPLY_BOOKMARK,
    CLEAR_ALL,
    CLEAR_FIELD,
    SELECT_MATCHING,
    SELECT_VALUES,
    SET_VARIABLE,
    WAIT_FOR_REDRAW_BY_DEFAULT,
    isFormula,
    isSettableValue,
    resolveValue,
    stepActions,
    targetsObject,
} from '../tour/step-actions';
import { prepareStepPreview } from '../tour/step-preview';
import { openTourState, publishesTourState } from '../tour/tour-state';
import { createUndoLog } from '../tour/undo-log';
import { withTimeout } from '../tour/with-timeout';
import { buildTabContainerMap } from '../util/tab-switcher';
import { extensionState } from '../util/extension-state';
import {
    PUT_BACK,
    WHEN_TOUR_ENDS_HELP,
    WHEN_TOUR_ENDS_OPTIONS,
    keepsChanges,
    whenTourEndsApplies,
} from '../tour/when-tour-ends';
import { bookmarkChangesLayout, listBookmarks, listFields, listVariables } from '../tour/app-lists';
import { isNotFound, withRetries } from '../tour/engine-calls';
import {
    SEEN_SCOPE_APP,
    SEEN_SCOPE_HELP,
    SEEN_SCOPE_OPTIONS,
    seenScopeApplies,
} from '../tour/seen-scope';

/**
 * Modal tour editor for edit mode.
 *
 * Provides a rich editing experience for configuring tours and steps
 * inside a full-screen overlay. Tour/step changes are saved back to
 * the extension's properties via the Enigma model.
 */

/**
 * How long the editor waits at most, before it opens, for the sheet's tab
 * containers to be found, in milliseconds.
 *
 * @type {number}
 */
const TAB_MAP_TIMEOUT_MS = 2000;

/**
 * The default and range of each of the editor's number fields: the property
 * panel's defaults, and the limits the tour runner applies.
 *
 * @type {Record<string, {fallback: number, min: number, max?: number}>}
 */
const NUMBER_FIELDS = {
    overlayOpacity: { fallback: 60, min: 0, max: 100 },
    stagePadding: { fallback: 8, min: 0 },
    stageRadius: { fallback: 5, min: 0 },
    customDialogWidth: { fallback: 500, min: 200, max: 1200 },
    customDialogHeight: { fallback: 350, min: 100, max: 900 },
};

/**
 * Keep one of the editor's number fields and the tour or step it edits in
 * step. Each change is read with readNumberOrFormula(). On leaving the field,
 * it shows the number that will be saved, so a number out of range, or text
 * that isn't one, is seen to be replaced.
 *
 * @param {HTMLInputElement|null} input - The field, if it is shown.
 * @param {object} target - The tour or step the field edits.
 * @param {string} key - The property the field edits, a key of NUMBER_FIELDS.
 */
function bindNumberField(input, target, key) {
    if (!input) return;
    const range = NUMBER_FIELDS[key];
    input.addEventListener('input', (e) => {
        target[key] = readNumberOrFormula(e.target.value, range);
    });
    input.addEventListener('change', (e) => {
        const value = readNumberOrFormula(e.target.value, range);
        if (typeof value === 'number') e.target.value = String(value);
    });
}

let currentHighlight = null;
let activePreviewCleanup = null;

/**
 * Open the tour editor for an Onboard.qs object, with the objects on the
 * current sheet to choose step targets from. Used by the object's own Edit
 * Tours button and by the property panel.
 *
 * @param {object} params - Parameters.
 * @param {object} params.app - Enigma app.
 * @param {object} params.model - Enigma model of the Onboard.qs object.
 * @param {object} [params.layout] - The object's current layout. Read from the model when not given.
 * @param {{tourIndex: number, stepIndex: number}|null} [params.actionsOf] - Position of a step whose
 *   actions the editor opens at.
 * @returns {Promise<void>} Resolves once the editor is open.
 */
export async function openTourEditorFor({ app, model, layout, actionsOf }) {
    const adapter = getPlatformAdapter();
    const [sheetObjects, currentLayout] = await Promise.all([
        adapter.getSheetObjects(app),
        layout ?? model.getLayout(),
    ]);
    // That lookup leaves the map without the tab containers that are in
    // another object, such as a layout container. The previews need them too.
    // It didn't ask for the charts in there either, and one of them can take
    // long. The search then goes on behind the open editor
    extensionState.tabContainerMapReady = withTimeout(
        () => buildTabContainerMap(app, adapter),
        TAB_MAP_TIMEOUT_MS
    ).catch(() => logger.warn('The tour editor opens before all tab containers were found'));
    await extensionState.tabContainerMapReady;
    await openTourEditor({
        layout: currentLayout,
        model,
        app,
        sheetObjects,
        actionsOf,
        /**
         * Callback when the tour editor is closed.
         */
        onClose: () => {
            logger.debug('Tour editor closed');
        },
    });
}

/**
 * Open the tour editor modal.
 *
 * @param {object} params - Configuration parameters for the tour editor.
 * @param {object} params.layout - Current extension layout.
 * @param {object} params.model - Enigma model from useModel().
 * @param {object} params.app - Enigma app from useApp().
 * @param {Array<{id: string, title: string, type: string}>} params.sheetObjects - Available objects.
 * @param {{tourIndex: number, stepIndex: number}|null} [params.actionsOf] - Position of a step whose
 *   actions the editor opens at. Without it, or when there is no such step, it opens at the first tour.
 * @param {() => void} [params.onClose] - Called when modal is closed.
 */
export async function openTourEditor(params) {
    // Prevent multiple modals
    if (document.getElementById('onboard-qs-editor-overlay')) {
        return;
    }

    // Create the overlay element and append immediately so the duplicate-open
    // guard works even while the tours are still being read.
    const overlay = document.createElement('div');
    overlay.id = 'onboard-qs-editor-overlay';
    overlay.className = 'onboard-qs-editor-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'onboard-qs-editor-title');
    document.body.appendChild(overlay);

    // From here on, no key reaches Qlik Sense: Delete would remove the object
    // from the sheet (#415). The focus is on the editor itself and not on a
    // control, so a key that was meant for something else does nothing.
    let close = null;
    const releaseKeys = holdKeys(overlay, {
        /** Close the editor, once it is drawn. */
        onEscape: () => {
            close?.();
        },
    });
    overlay.focus({ preventScroll: true });

    try {
        close = await drawTourEditor(overlay, releaseKeys, params);
    } catch (err) {
        // What is left of it would cover the page and keep its keys
        overlay.remove();
        releaseKeys();
        throw err;
    }
}

/**
 * Draw the tour editor in its overlay, and make it work.
 *
 * @param {HTMLElement} overlay - The editor overlay element, on the page and empty.
 * @param {() => void} releaseKeys - Lets go of the keys that the editor holds.
 * @param {object} params - The parameters of openTourEditor().
 * @param {object} params.layout - Current extension layout.
 * @param {object} params.model - Enigma model of the object.
 * @param {object} params.app - Enigma app.
 * @param {Array<{id: string, title: string, type: string}>} params.sheetObjects - Available objects.
 * @param {{tourIndex: number, stepIndex: number}|null} [params.actionsOf] - Position of a step whose
 *   actions the editor opens at.
 * @param {() => void} [params.onClose] - Called when the editor is closed.
 *
 * @returns {Promise<() => void>} Closes the editor, and asks first if there are unsaved changes.
 */
async function drawTourEditor(
    overlay,
    releaseKeys,
    { layout, model, app, sheetObjects, actionsOf, onClose }
) {
    // Deep clone tours to work with
    let tours = JSON.parse(JSON.stringify(layout.tours || []));
    let selectedTourIndex = tours.length > 0 ? 0 : -1;
    let selectedStepIndex = -1;
    const openAtActions = Boolean(tours[actionsOf?.tourIndex]?.steps?.[actionsOf.stepIndex]);
    if (openAtActions) {
        selectedTourIndex = actionsOf.tourIndex;
        selectedStepIndex = actionsOf.stepIndex;
    }

    const platformType = detectPlatformType();
    const objectId = layout.qInfo?.qId;
    // Any step's own state can then change the sheet (#365)
    const publishes = publishesTourState(app, objectId, layout.tourState);

    // A linked copy of a master item shows the master's tours. Its own
    // properties have none, and setProperties() on it changes nothing it
    // shows, so its tours are shown read-only and never saved (#375).
    let readOnly = !!layout.qExtendsId;
    // Whether a linked copy's formulas could be read. Without them its fields
    // show evaluated values, which Export must not write to a file.
    let formulasRead = true;

    // Read raw properties before building the UI so that expression fields
    // show '=expr' instead of the evaluated result from the very first render.
    // A linked copy's formulas are in the master's, its effective, properties.
    try {
        let props = await model.getProperties();
        if (props.qExtendsId) readOnly = true;
        if (readOnly) {
            props =
                typeof model.getEffectiveProperties === 'function'
                    ? await model.getEffectiveProperties()
                    : {};
            formulasRead = Array.isArray(props.tours) || tours.length === 0;
        }
        if (props.tours) {
            overlayExpressions(tours, props.tours);
        }
    } catch (err) {
        if (readOnly) formulasRead = false;
        logger.warn('Could not read raw properties for expression display:', err);
    }

    // Capture a serialised baseline so we can detect unsaved changes later.
    const toursBaseline = JSON.stringify(tours);

    overlay.innerHTML = buildEditorHTML(
        tours,
        sheetObjects,
        selectedTourIndex,
        selectedStepIndex,
        readOnly,
        formulasRead,
        publishes
    );

    // Nothing can be chosen in a linked copy, so its app isn't asked for anything
    const appLists = readOnly ? null : createAppLists(app, overlay);

    /**
     * For a linked copy, disable every control that changes the tours. Picking
     * a tour or step, previewing a step, the description's Write and Preview
     * tabs, and exporting still work.
     */
    function lockIfReadOnly() {
        if (!readOnly) return;
        overlay
            .querySelectorAll('.onboard-qs-editor__body :is(input, textarea, select, button)')
            .forEach((control) => {
                if (
                    !control.classList.contains('onboard-qs-editor__preview-step') &&
                    !control.classList.contains('oqs-md-tabbed-tab')
                ) {
                    control.disabled = true;
                }
            });
    }

    // The tour whose steps are listed now
    let listedTour = tours[selectedTourIndex];

    /**
     * Find the part of the step panel that scrolls. Each render makes a new one.
     *
     * @returns {HTMLElement} The element that holds the steps.
     */
    const stepListElement = () =>
        overlay.querySelector('.onboard-qs-editor__panel--steps .onboard-qs-editor__panel-content');

    /**
     * Find the part of the details panel that scrolls. Each render makes a new one.
     *
     * @returns {HTMLElement} The element that holds the details.
     */
    const detailsElement = () =>
        overlay.querySelector(
            '.onboard-qs-editor__panel--detail .onboard-qs-editor__panel-content'
        );

    /**
     * Scroll the step list, and nothing around it, as little as it takes to
     * show the selected step.
     */
    function showSelectedStep() {
        const list = stepListElement();
        const row = list.querySelector('.onboard-qs-editor__step-item--selected');
        if (!row) return;
        const view = list.getBoundingClientRect();
        const { top, bottom } = row.getBoundingClientRect();
        if (top < view.top) list.scrollTop -= view.top - top;
        else if (bottom > view.bottom) list.scrollTop += bottom - view.bottom;
    }

    /**
     * Re-render the editor body panels (preserves header with Save/Cancel).
     * The step list stays where it is scrolled to, unless it is another tour's.
     *
     * The control that had the focus is gone then. Without a control to give
     * it to, or if that is disabled now, it goes to the editor itself.
     *
     * @param {string} [control] - Selector of the control that gets the focus.
     */
    function render(control) {
        const body = overlay.querySelector('.onboard-qs-editor__body');
        if (body) {
            // Not by its index, which changes when a tour above it is deleted
            const tour = tours[selectedTourIndex];
            const scrollTop = tour === listedTour ? stepListElement().scrollTop : 0;
            // A control in the details that has them drawn again stays where it is
            const detailsTop = detailsElement().scrollTop;
            listedTour = tour;
            body.outerHTML = buildEditorInnerHTML(
                tours,
                sheetObjects,
                selectedTourIndex,
                selectedStepIndex,
                publishes
            );
            attachInnerListeners();
            lockIfReadOnly();
            stepListElement().scrollTop = scrollTop;
            const target = control && overlay.querySelector(`${control}:enabled`);
            if (target) {
                target.focus({ preventScroll: true });
                if (detailsElement().contains(target)) detailsElement().scrollTop = detailsTop;
            } else if (!overlay.contains(document.activeElement)) {
                overlay.focus({ preventScroll: true });
            }
        }
    }

    /**
     * Move a step of the selected tour to another place, and select it.
     *
     * @param {number} from - The step's index.
     * @param {number} to - Its index after the move.
     * @param {string} [direction] - The button it was moved with, 'up' or 'down'. It keeps the focus.
     */
    function moveStep(from, to, direction) {
        const { steps } = tours[selectedTourIndex];
        const [step] = steps.splice(from, 1);
        steps.splice(to, 0, step);
        selectedStepIndex = to;
        render(
            direction &&
                `.onboard-qs-editor__move-step[data-step-index="${to}"][data-direction="${direction}"]`
        );
        showSelectedStep();
    }

    /**
     * Attach event listeners to inner elements after render.
     */
    function attachInnerListeners() {
        // Tour list clicks
        overlay.querySelectorAll('.onboard-qs-editor__tour-item').forEach((item) => {
            item.addEventListener('click', () => {
                selectedTourIndex = parseInt(item.dataset.tourIndex, 10);
                selectedStepIndex = -1;
                render();
            });
        });

        // Add tour button
        const addTourBtn = overlay.querySelector('.onboard-qs-editor__add-tour');
        if (addTourBtn) {
            addTourBtn.addEventListener('click', () => {
                tours.push({
                    tourId: generateUUID(),
                    tourName: `Tour ${tours.length + 1}`,
                    showCondition: '',
                    tourVersion: 1,
                    autoStart: false,
                    showOnce: true,
                    seenScope: 'sheet',
                    showProgress: true,
                    allowKeyboard: true,
                    reevaluateEachStep: false,
                    whenTourEnds: PUT_BACK,
                    overlayColor: 'rgba(0, 0, 0, 0.6)',
                    overlayOpacity: 60,
                    stagePadding: 8,
                    stageRadius: 5,
                    // In the Sense UI language (#382)
                    ...newTourTexts(),
                    steps: [],
                });
                selectedTourIndex = tours.length - 1;
                selectedStepIndex = -1;
                render('.onboard-qs-editor__add-tour');
            });
        }

        // Delete tour button
        overlay.querySelectorAll('.onboard-qs-editor__delete-tour').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = parseInt(btn.dataset.tourIndex, 10);
                tours.splice(idx, 1);
                if (selectedTourIndex >= tours.length) {
                    selectedTourIndex = tours.length - 1;
                }
                selectedStepIndex = -1;
                render();
            });
        });

        // Clone tour button
        overlay.querySelectorAll('.onboard-qs-editor__clone-tour').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = parseInt(btn.dataset.tourIndex, 10);
                const original = tours[idx];
                const clone = JSON.parse(JSON.stringify(original));
                clone.tourId = generateUUID();
                clone.tourName = (clone.tourName || '') + ' (Copy)';
                // Strip Qlik-internal cId so the property panel treats this as a new item
                delete clone.cId;
                if (Array.isArray(clone.steps)) {
                    clone.steps.forEach((s) => delete s.cId);
                }
                tours.splice(idx + 1, 0, clone);
                selectedTourIndex = idx + 1;
                selectedStepIndex = -1;
                render(`.onboard-qs-editor__clone-tour[data-tour-index="${idx}"]`);
            });
        });

        // Step list clicks
        overlay.querySelectorAll('.onboard-qs-editor__step-item').forEach((item) => {
            item.addEventListener('click', () => {
                selectedStepIndex = parseInt(item.dataset.stepIndex, 10);
                render();
            });
        });

        // Add step button
        const addStepBtn = overlay.querySelector('.onboard-qs-editor__add-step');
        if (addStepBtn) {
            addStepBtn.addEventListener('click', () => {
                if (selectedTourIndex < 0) return;
                const tour = tours[selectedTourIndex];
                tour.steps.push({
                    showCondition: '',
                    selectorType: 'object',
                    targetObjectId: '',
                    customCssSelector: '',
                    popoverTitle: '',
                    popoverDescription: '',
                    popoverSide: 'bottom',
                    popoverAlign: 'center',
                    dialogSize: 'medium',
                    customDialogWidth: 500,
                    customDialogHeight: 350,
                    disableInteraction: true,
                });
                selectedStepIndex = tour.steps.length - 1;
                render('.onboard-qs-editor__add-step');
                showSelectedStep();
            });
        }

        // Delete step buttons
        overlay.querySelectorAll('.onboard-qs-editor__delete-step').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = parseInt(btn.dataset.stepIndex, 10);
                if (selectedTourIndex >= 0) {
                    tours[selectedTourIndex].steps.splice(idx, 1);
                    if (selectedStepIndex >= tours[selectedTourIndex].steps.length) {
                        selectedStepIndex = tours[selectedTourIndex].steps.length - 1;
                    }
                    render();
                }
            });
        });

        // Clone step button
        overlay.querySelectorAll('.onboard-qs-editor__clone-step').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = parseInt(btn.dataset.stepIndex, 10);
                if (selectedTourIndex < 0) return;
                const steps = tours[selectedTourIndex].steps;
                const clone = JSON.parse(JSON.stringify(steps[idx]));
                // Strip Qlik-internal cId so the property panel treats this as a new item
                delete clone.cId;
                steps.splice(idx + 1, 0, clone);
                selectedStepIndex = idx + 1;
                render(`.onboard-qs-editor__clone-step[data-step-index="${idx}"]`);
                showSelectedStep();
            });
        });

        // Move step up/down
        overlay.querySelectorAll('.onboard-qs-editor__move-step').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = parseInt(btn.dataset.stepIndex, 10);
                const dir = btn.dataset.direction;
                if (selectedTourIndex < 0) return;
                const steps = tours[selectedTourIndex].steps;
                const targetIdx = dir === 'up' ? idx - 1 : idx + 1;
                if (targetIdx < 0 || targetIdx >= steps.length) return;
                moveStep(idx, targetIdx, dir);
            });
        });

        // The same by dragging the row. The number says so, as it has no room
        // for a handle
        if (!readOnly && tours[selectedTourIndex]?.steps?.length > 1) {
            overlay.querySelectorAll('.onboard-qs-editor__step-number').forEach((number) => {
                number.title = 'Drag to move';
            });
        }

        // Step detail form inputs
        attachStepDetailListeners();

        // Tour detail form inputs
        attachTourDetailListeners();

        // Preview step button
        const previewBtn = overlay.querySelector('.onboard-qs-editor__preview-step');
        if (previewBtn) {
            previewBtn.addEventListener('click', () => {
                if (selectedTourIndex < 0 || selectedStepIndex < 0) return;
                const step = tours[selectedTourIndex].steps[selectedStepIndex];

                // Clean up any previous preview before starting a new one
                if (activePreviewCleanup) {
                    activePreviewCleanup();
                }
                if (currentHighlight) {
                    destroyTour(currentHighlight);
                    currentHighlight = null;
                }

                // Hide editor overlay so the preview is visible
                overlay.style.display = 'none';

                let autoTimer = null;
                let dismissed = false;
                const label = `Preview of step ${selectedStepIndex + 1}`;
                const undoLog = createUndoLog(label);
                const tourState = openTourState(app, objectId, layout.tourState);

                /**
                 * Dismiss preview on any mouse click by the user. Opening the
                 * tab that the step's object is in clicks it from code, which
                 * also ends up here.
                 *
                 * @param {MouseEvent} e - The click event.
                 */
                const dismissOnClick = (e) => {
                    if (e.isTrusted) restoreEditor();
                };

                /**
                 * Restore the editor overlay and clean up the preview. What
                 * the step's actions changed is put back, whatever the tour's
                 * "When the tour ends" says: a preview is only a look.
                 *
                 * Closing the highlight calls this too, whoever closes it, so
                 * the second call does nothing.
                 */
                function restoreEditor() {
                    if (dismissed) return;
                    dismissed = true;
                    clearTimeout(autoTimer);
                    window.removeEventListener('click', dismissOnClick, true);
                    activePreviewCleanup = null;
                    const highlight = currentHighlight;
                    currentHighlight = null;
                    try {
                        previewClosed();
                        undoLog.putBack();
                        tourState?.end();
                        if (highlight) destroyTour(highlight);
                    } finally {
                        // There is no second try: without these, the editor would
                        // stay hidden and the page would stay without keys
                        overlay.style.display = '';
                        releasePreviewKeys();
                    }
                }

                activePreviewCleanup = restoreEditor;
                // From here on, no tour starts over it
                const previewClosed = openPreview(restoreEditor);

                // Esc ends the preview, and not the hidden editor. Other keys
                // are the popover's, once there is one
                const releasePreviewKeys = holdKeys(
                    () => document.querySelector('.driver-popover'),
                    { onEscape: restoreEditor }
                );

                // On the window, in the capture phase, before anything can stop
                // them: driver.js does so with clicks on its popover and dimmed
                // area. The click on Preview is past the window already
                window.addEventListener('click', dismissOnClick, true);

                /**
                 * Show the step, unless the preview was dismissed while its
                 * actions ran. The editor is hidden, so it has to come back
                 * if showing the step fails.
                 */
                const show = () => {
                    if (dismissed) return;
                    try {
                        currentHighlight = highlightStep(
                            step,
                            platformType,
                            undefined,
                            objectId,
                            restoreEditor
                        );
                        // Auto-dismiss after 5 seconds
                        autoTimer = setTimeout(restoreEditor, 5000);
                    } catch (err) {
                        logger.error('Could not preview the step:', err);
                        restoreEditor();
                    }
                };

                if (stepActions(step).length === 0 && !tourState) {
                    show();
                    return;
                }
                const tour = tours[selectedTourIndex];
                prepareStepPreview(step, {
                    app,
                    platformType,
                    tourState,
                    /**
                     * Say what to publish for the step.
                     *
                     * @returns {Promise<import('../tour/tour-state').PublishedStep>} The step.
                     */
                    readPosition: async () => ({
                        index: selectedStepIndex + 1,
                        count: tour.steps.length,
                        id: tour.tourId,
                        name: await readTourName(app, tour, layout.tours),
                    }),
                    /**
                     * Whether the user is still waiting for the preview.
                     *
                     * @returns {boolean} False once it was dismissed.
                     */
                    isWanted: () => !dismissed,
                    label,
                    /**
                     * Note a change the step is about to make.
                     *
                     * @param {import('../tour/undo-log').Change} change - The change.
                     *
                     * @returns {() => void} Takes the note back.
                     */
                    note: (change) => undoLog.note(0, change),
                })
                    .catch((err) => logger.warn('Could not prepare the preview:', err))
                    .then(show);
            });
        }
    }

    /**
     * Attach listeners to step detail form fields.
     */
    function attachStepDetailListeners() {
        if (selectedTourIndex < 0 || selectedStepIndex < 0) return;
        const step = tours[selectedTourIndex].steps[selectedStepIndex];
        if (!step) return;

        // Show condition input
        const stepShowCondition = overlay.querySelector('.onboard-qs-editor__step-show-condition');
        if (stepShowCondition) {
            stepShowCondition.addEventListener('input', (e) => {
                step.showCondition = e.target.value;
            });
        }

        // Selector type toggle
        const selectorTypeSelect = overlay.querySelector('.onboard-qs-editor__step-selector-type');
        if (selectorTypeSelect) {
            selectorTypeSelect.addEventListener('change', (e) => {
                step.selectorType = e.target.value;
                render('.onboard-qs-editor__step-selector-type');
            });
        }

        const objectSelect = overlay.querySelector('.onboard-qs-editor__step-object');
        if (objectSelect) {
            objectSelect.addEventListener('change', (e) => {
                step.targetObjectId = e.target.value;
                // Update step list to show new target name
                const stepItem = overlay.querySelector(
                    `.onboard-qs-editor__step-item[data-step-index="${selectedStepIndex}"]`
                );
                if (stepItem) {
                    const obj = sheetObjects.find((o) => o.id === step.targetObjectId);
                    const nameEl = stepItem.querySelector('.onboard-qs-editor__step-name');
                    if (nameEl) nameEl.textContent = obj ? obj.title : step.targetObjectId;
                }
            });
        }

        // Custom CSS selector input
        const cssSelectorInput = overlay.querySelector('.onboard-qs-editor__step-css-selector');
        if (cssSelectorInput) {
            const selectorWarning = overlay.querySelector('.onboard-qs-editor__selector-warning');
            cssSelectorInput.addEventListener('input', (e) => {
                step.customCssSelector = e.target.value;
                if (selectorWarning)
                    selectorWarning.hidden = !isInvalidSelectorText(e.target.value);
            });
        }

        const titleInput = overlay.querySelector('.onboard-qs-editor__step-title');
        if (titleInput) {
            titleInput.addEventListener('input', (e) => {
                step.popoverTitle = e.target.value;
            });
        }

        // Mount the tabbed Markdown editor for step description
        const descContainer = overlay.querySelector('.onboard-qs-editor__step-desc-container');
        if (descContainer) {
            const initialValue = descContainer.dataset.initialValue || '';
            const { container: mdEditor, textarea: mdTextarea } = createTabbedMarkdownEditor({
                value: initialValue,
                rows: 5,
                placeholder: 'Markdown: **bold** *italic* [link](url) ![img](url)',
                className: 'onboard-qs-editor__step-desc',
            });
            descContainer.appendChild(mdEditor);
            mdTextarea.addEventListener('input', () => {
                step.popoverDescription = mdTextarea.value;
            });
        }

        const sideSelect = overlay.querySelector('.onboard-qs-editor__step-side');
        if (sideSelect) {
            sideSelect.addEventListener('change', (e) => {
                step.popoverSide = e.target.value;
            });
        }

        const alignSelect = overlay.querySelector('.onboard-qs-editor__step-align');
        if (alignSelect) {
            alignSelect.addEventListener('change', (e) => {
                step.popoverAlign = e.target.value;
            });
        }

        const dialogSizeSelect = overlay.querySelector('.onboard-qs-editor__step-dialog-size');
        if (dialogSizeSelect) {
            dialogSizeSelect.addEventListener('change', (e) => {
                step.dialogSize = e.target.value;
                // Show or hide the custom dimension fields
                render('.onboard-qs-editor__step-dialog-size');
            });
        }

        bindNumberField(
            overlay.querySelector('.onboard-qs-editor__step-custom-width'),
            step,
            'customDialogWidth'
        );
        bindNumberField(
            overlay.querySelector('.onboard-qs-editor__step-custom-height'),
            step,
            'customDialogHeight'
        );

        const interactionCheck = overlay.querySelector('.onboard-qs-editor__step-interaction');
        if (interactionCheck) {
            interactionCheck.addEventListener('change', (e) => {
                step.disableInteraction = e.target.checked;
            });
        }

        bindStepActions(overlay, step, publishes, appLists);
    }

    /**
     * Attach listeners to tour-level settings fields.
     */
    function attachTourDetailListeners() {
        if (selectedTourIndex < 0) return;
        const tour = tours[selectedTourIndex];
        if (!tour) return;

        const nameInput = overlay.querySelector('.onboard-qs-editor__tour-name-input');
        if (nameInput) {
            nameInput.addEventListener('input', (e) => {
                tour.tourName = e.target.value;
                // Update tour list name
                const tourItem = overlay.querySelector(
                    `.onboard-qs-editor__tour-item[data-tour-index="${selectedTourIndex}"]`
                );
                if (tourItem) {
                    const nameEl = tourItem.querySelector('.onboard-qs-editor__tour-item-name');
                    if (nameEl)
                        nameEl.textContent = e.target.value || `Tour ${selectedTourIndex + 1}`;
                }
            });
        }

        const showConditionInput = overlay.querySelector('.onboard-qs-editor__tour-show-condition');
        if (showConditionInput) {
            showConditionInput.addEventListener('input', (e) => {
                tour.showCondition = e.target.value;
            });
        }

        // Where "seen" is remembered matters only for a tour that starts by
        // itself and is shown once, as in the property panel
        const seenScopeField = overlay.querySelector('.onboard-qs-editor__tour-seen-scope-field');
        /** Show or hide "Remember 'seen' for" to match the tour's settings. */
        const showSeenScope = () => {
            if (seenScopeField) seenScopeField.style.display = seenScopeApplies(tour) ? '' : 'none';
        };

        const autoStartCheck = overlay.querySelector('.onboard-qs-editor__tour-autostart');
        if (autoStartCheck) {
            autoStartCheck.addEventListener('change', (e) => {
                tour.autoStart = e.target.checked;
                showSeenScope();
            });
        }

        const showOnceCheck = overlay.querySelector('.onboard-qs-editor__tour-showonce');
        if (showOnceCheck) {
            showOnceCheck.addEventListener('change', (e) => {
                tour.showOnce = e.target.checked;
                showSeenScope();
            });
        }

        const seenScopeSelect = overlay.querySelector('.onboard-qs-editor__tour-seen-scope');
        if (seenScopeSelect) {
            seenScopeSelect.addEventListener('change', (e) => {
                tour.seenScope = e.target.value;
            });
        }

        const progressCheck = overlay.querySelector('.onboard-qs-editor__tour-progress');
        if (progressCheck) {
            progressCheck.addEventListener('change', (e) => {
                tour.showProgress = e.target.checked;
            });
        }

        const keyboardCheck = overlay.querySelector('.onboard-qs-editor__tour-keyboard');
        if (keyboardCheck) {
            keyboardCheck.addEventListener('change', (e) => {
                tour.allowKeyboard = e.target.checked;
            });
        }

        const reevaluateCheck = overlay.querySelector('.onboard-qs-editor__tour-reevaluate');
        if (reevaluateCheck) {
            reevaluateCheck.addEventListener('change', (e) => {
                tour.reevaluateEachStep = e.target.checked;
            });
        }

        const whenTourEndsSelect = overlay.querySelector('.onboard-qs-editor__tour-when-ends');
        if (whenTourEndsSelect) {
            whenTourEndsSelect.addEventListener('change', (e) => {
                tour.whenTourEnds = e.target.value;
            });
        }

        // Overlay & stage settings
        const overlayColorInput = overlay.querySelector('.onboard-qs-editor__tour-overlay-color');
        if (overlayColorInput) {
            overlayColorInput.addEventListener('input', (e) => {
                tour.overlayColor = e.target.value;
            });
        }

        bindNumberField(
            overlay.querySelector('.onboard-qs-editor__tour-overlay-opacity'),
            tour,
            'overlayOpacity'
        );
        bindNumberField(
            overlay.querySelector('.onboard-qs-editor__tour-stage-padding'),
            tour,
            'stagePadding'
        );
        bindNumberField(
            overlay.querySelector('.onboard-qs-editor__tour-stage-radius'),
            tour,
            'stageRadius'
        );

        // Navigation button text
        const nextBtnInput = overlay.querySelector('.onboard-qs-editor__tour-next-btn');
        if (nextBtnInput) {
            nextBtnInput.addEventListener('input', (e) => {
                tour.nextBtnText = e.target.value;
            });
        }

        const prevBtnInput = overlay.querySelector('.onboard-qs-editor__tour-prev-btn');
        if (prevBtnInput) {
            prevBtnInput.addEventListener('input', (e) => {
                tour.prevBtnText = e.target.value;
            });
        }

        const doneBtnInput = overlay.querySelector('.onboard-qs-editor__tour-done-btn');
        if (doneBtnInput) {
            doneBtnInput.addEventListener('input', (e) => {
                tour.doneBtnText = e.target.value;
            });
        }

        const progressTextInput = overlay.querySelector('.onboard-qs-editor__tour-progress-text');
        if (progressTextInput) {
            progressTextInput.addEventListener('input', (e) => {
                tour.progressText = e.target.value;
            });
        }
    }

    // Attach top-level listeners
    // Save button
    // When the tours weren't saved, the editor stays open, with the edits, and
    // says why. If the object was deleted behind the editor, Save looks it up
    // again by ID so an Undo that brought it back lets Save work (#420).
    let currentModel = model;
    overlay.querySelector('.onboard-qs-editor__save')?.addEventListener('click', async () => {
        const result = await saveToModel(currentModel, layout, tours, readOnly, {
            app,
            objectId,
            /**
             * Remember the fresh handle returned after an Undo.
             *
             * @param {object} nextModel - New Enigma model handle for the object.
             */
            onModel: (nextModel) => {
                currentModel = nextModel;
            },
        });
        if (result === 'saved') {
            closeEditor();
            return;
        }
        let message = overlay.querySelector('.onboard-qs-editor__save-error');
        if (!message) {
            message = document.createElement('div');
            message.className = 'onboard-qs-editor__save-error';
            message.setAttribute('role', 'alert');
            overlay.querySelector('.onboard-qs-editor__header').after(message);
        }
        message.textContent = saveErrorText(result);
    });

    // -- Dirty check helper --
    /**
     * Check whether tours or theme have been modified since the editor opened.
     *
     * @returns {boolean} Whether tours differ from the baseline snapshot or a
     *   theme import is pending.
     */
    const hasPendingChanges = () =>
        JSON.stringify(tours) !== toursBaseline || !!layout._importedTheme;

    /**
     * Attempt to close the editor.
     * If there are unsaved changes, show a confirmation dialog first.
     */
    const guardedClose = async () => {
        if (hasPendingChanges()) {
            const discard = await confirmDiscardChanges();
            if (!discard) return;
        }
        closeEditor();
    };

    // Cancel button
    overlay.querySelector('.onboard-qs-editor__cancel')?.addEventListener('click', () => {
        guardedClose();
    });

    // Export button
    overlay.querySelector('.onboard-qs-editor__export')?.addEventListener('click', () => {
        showExportDialog(overlay, tours, layout);
    });

    // Import button
    overlay.querySelector('.onboard-qs-editor__import')?.addEventListener('click', async () => {
        try {
            const importData = await importFromFile();
            showImportDialog(overlay, importData, tours, layout, (mergedTours, mergedTheme) => {
                tours.length = 0;
                tours.push(...mergedTours);
                if (mergedTheme) {
                    // Store theme to apply on save
                    layout._importedTheme = mergedTheme;
                }
                selectedTourIndex = tours.length > 0 ? 0 : -1;
                selectedStepIndex = -1;
                render();
            });
        } catch (err) {
            if (err.message !== 'Import cancelled') {
                logger.error('Import failed:', err);
                alert(`Import failed: ${err.message}`);
            }
        }
    });

    // Attach initial inner listeners
    attachInnerListeners();
    lockIfReadOnly();
    const stopStepDrag = readOnly ? null : enableStepDrag(overlay, moveStep);
    if (openAtActions) {
        overlay.querySelector('.onboard-qs-editor__actions')?.scrollIntoView({ block: 'center' });
    }

    /**
     * Close the editor modal and clean up resources.
     */
    function closeEditor() {
        if (activePreviewCleanup) {
            activePreviewCleanup();
        }
        if (currentHighlight) {
            destroyTour(currentHighlight);
            currentHighlight = null;
        }
        stopStepDrag?.();
        overlay.remove();
        releaseKeys();
        if (onClose) onClose();
    }

    return guardedClose;
}

/**
 * Message shown in the tour editor when Save didn't save.
 *
 * @param {'linked'|'missing'|'failed'} result - Why saveToModel() didn't save.
 *
 * @returns {string} Plain text message for the user.
 */
function saveErrorText(result) {
    if (result === 'linked') {
        return 'Not saved: this object is linked to a master item. Edit its tours on the master item, in Master items.';
    }
    if (result === 'missing') {
        return 'Not saved: this object is no longer in the app (it may have been deleted). Your changes are still here. Use Export to save them to a file. If you undo the deletion, try Save again — or export the tours, open the editor on the object again, and import them.';
    }
    return "Not saved: the tours couldn't be written to the object. Your changes are still here; try Save again.";
}

/**
 * Look up the object again when the handle the editor opened with fails
 * as gone (#420). Sense's Undo puts the object back under the same ID
 * with a new handle, so this only returns one when the object exists again.
 *
 * @param {object} [app] - Enigma app with getObject().
 * @param {string} [objectId] - ID of the object being edited.
 * @param {object} previousModel - The handle that just failed.
 *
 * @returns {Promise<object|null>} The current handle if it is a different one, or null.
 */
async function reopenObject(app, objectId, previousModel) {
    if (!objectId || typeof app?.getObject !== 'function') return null;
    try {
        const nextModel = await app.getObject(objectId);
        if (!nextModel || nextModel === previousModel) return null;
        return nextModel;
    } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
    }
}

/**
 * Check whether an error means the object handle is gone, either with the
 * engine's not-found code, Sense's wrapper under `.error`, or enigma.js's
 * closed-handle message.
 *
 * @param {unknown} err - Error thrown by model.getProperties() or model.setProperties().
 *
 * @returns {boolean} True when the object handle itself is gone or not found.
 */
function isObjectGone(err) {
    return isNotFound(err) || /Object is invalidated|Invalid handle/i.test(err?.message || '');
}

/**
 * Save tour configuration back to the Qlik model.
 *
 * If saving fails because the object handle is gone and `options.app` and
 * `options.objectId` are provided, tries fetching the object again by ID so
 * that saving still works after Sense's Undo brings it back (#420).
 *
 * @param {object} model - Enigma model.
 * @param {object} layout - Current layout.
 * @param {Array} tours - Modified tours array.
 * @param {boolean} [readOnly] - Whether the editor showed the tours read-only, as a linked copy's.
 * @param {object} [options] - Optional recovery settings.
 * @param {object} [options.app] - Enigma app with getObject(), to look up the object again.
 * @param {string} [options.objectId] - ID of the object being edited.
 * @param {(nextModel: object) => void} [options.onModel] - Called when a new handle is found for the object.
 * @returns {Promise<'saved'|'linked'|'missing'|'failed'>} Whether the tours were saved, or why not.
 */
export async function saveToModel(
    model,
    layout,
    tours,
    readOnly = false,
    { app, objectId, onModel } = {}
) {
    const linkedWarning = 'Tours not saved: the object is linked to a master item (#375)';
    if (readOnly || layout.qExtendsId) {
        logger.warn(linkedWarning);
        return 'linked';
    }

    /**
     * Try writing the tours to a single object handle.
     *
     * @param {object} targetModel - Enigma model handle to read and write.
     *
     * @returns {Promise<'saved'|'linked'>} Result when the call succeeds or finds a linked copy.
     */
    const writeTo = async (targetModel) => {
        const props = await targetModel.getProperties();
        if (props.qExtendsId) {
            logger.warn(linkedWarning);
            return 'linked';
        }

        // Deep-clone to avoid mutating the editor's in-memory data,
        // then wrap any '='-prefixed values so Qlik evaluates them
        // as Dollar Sign Expansion expressions.
        const toursToSave = JSON.parse(JSON.stringify(tours));

        // Strip duplicate Qlik-internal cId values so the property panel
        // can render every item. Qlik auto-assigns fresh cIds on setProperties.
        const seenCids = new Set();
        for (const tour of toursToSave) {
            if (tour.cId) {
                if (seenCids.has(tour.cId)) {
                    delete tour.cId;
                } else {
                    seenCids.add(tour.cId);
                }
            }
            if (Array.isArray(tour.steps)) {
                for (const step of tour.steps) {
                    if (step.cId) {
                        if (seenCids.has(step.cId)) {
                            delete step.cId;
                        } else {
                            seenCids.add(step.cId);
                        }
                    }
                }
            }
        }

        wrapExpressions(toursToSave);
        props.tours = toursToSave;
        // Apply imported theme if present
        let importedTheme = null;
        if (layout._importedTheme) {
            importedTheme = layout._importedTheme;
            props.theme = { ...props.theme, ...importedTheme };
        }
        await targetModel.setProperties(props);
        if (importedTheme) {
            delete layout._importedTheme;
        }
        logger.info('Tours saved to model');
        return 'saved';
    };

    try {
        return await writeTo(model);
    } catch (e) {
        if (!isObjectGone(e)) {
            logger.error('Failed to save tours:', e);
            return 'failed';
        }
        let nextModel;
        try {
            nextModel = await reopenObject(app, objectId, model);
        } catch (lookupErr) {
            logger.error('Failed to look up object while saving tours:', lookupErr);
            return 'failed';
        }
        if (!nextModel) {
            logger.error('Failed to save tours — object no longer exists:', e);
            return 'missing';
        }
        try {
            const result = await writeTo(nextModel);
            onModel?.(nextModel);
            return result;
        } catch (retryErr) {
            if (isObjectGone(retryErr)) {
                logger.error('Failed to save tours — object no longer exists:', retryErr);
                return 'missing';
            }
            logger.error('Failed to save tours:', retryErr);
            return 'failed';
        }
    }
}

/**
 * Build the complete editor HTML.
 *
 * @param {Array} tours - Array of tour configuration objects.
 * @param {Array<{id: string, title: string, type: string}>} sheetObjects - Available sheet objects.
 * @param {number} selectedTourIndex - Index of the currently selected tour.
 * @param {number} selectedStepIndex - Index of the currently selected step.
 * @param {boolean} [readOnly] - Whether the tours are a linked copy's, shown without Save or Import.
 * @param {boolean} [formulasRead] - For a linked copy, whether its formulas could be read. If
 *   not, the notice says so and Export is left out.
 * @param {boolean} [publishes] - Whether the object's tours publish their state (#365).
 * @returns {string} HTML string for the editor.
 */
function buildEditorHTML(
    tours,
    sheetObjects,
    selectedTourIndex,
    selectedStepIndex,
    readOnly,
    formulasRead = true,
    publishes = false
) {
    return `
        <div class="onboard-qs-editor">
            <div class="onboard-qs-editor__header">
                <h2 class="onboard-qs-editor__header-title" id="onboard-qs-editor-title">Onboard.qs — Tour Editor</h2>
                <div class="onboard-qs-editor__header-actions">
                    ${
                        readOnly && !formulasRead
                            ? ''
                            : `<button class="onboard-qs-btn onboard-qs-btn--secondary onboard-qs-btn--small onboard-qs-editor__export" title="Export tours to JSON file">&#128228; Export</button>`
                    }
                    ${
                        readOnly
                            ? `<button class="onboard-qs-btn onboard-qs-btn--secondary onboard-qs-editor__cancel">Close</button>`
                            : `<button class="onboard-qs-btn onboard-qs-btn--secondary onboard-qs-btn--small onboard-qs-editor__import" title="Import tours from JSON file">&#128194; Import</button>
                    <button class="onboard-qs-btn onboard-qs-btn--primary onboard-qs-editor__save">Save</button>
                    <button class="onboard-qs-btn onboard-qs-btn--secondary onboard-qs-editor__cancel">Cancel</button>`
                    }
                </div>
            </div>
            ${
                readOnly
                    ? `<div class="onboard-qs-editor__linked-notice" role="note">This object is linked to a master item, so its tours are shown read-only. To change them, edit the master item: in the assets panel open <strong>Master items</strong>, select it, click <strong>Edit</strong>, then <strong>Edit Tours</strong>. Every linked copy shows the change.${
                          formulasRead
                              ? ''
                              : " The master's formulas couldn't be read, so fields show their current values, and Export is off."
                      }</div>`
                    : ''
            }
            ${buildEditorInnerHTML(tours, sheetObjects, selectedTourIndex, selectedStepIndex, publishes)}
        </div>
    `;
}

/**
 * Build the inner content (panels) — called on re-render.
 *
 * @param {Array} tours - Array of tour configuration objects.
 * @param {Array<{id: string, title: string, type: string}>} sheetObjects - Available sheet objects.
 * @param {number} selectedTourIndex - Index of the currently selected tour.
 * @param {number} selectedStepIndex - Index of the currently selected step.
 * @param {boolean} publishes - Whether the object's tours publish their state.
 * @returns {string} HTML string for the inner panels.
 */
function buildEditorInnerHTML(
    tours,
    sheetObjects,
    selectedTourIndex,
    selectedStepIndex,
    publishes
) {
    const selectedTour = selectedTourIndex >= 0 ? tours[selectedTourIndex] : null;
    const selectedStep =
        selectedTour && selectedStepIndex >= 0 ? selectedTour.steps[selectedStepIndex] : null;

    return `
        <div class="onboard-qs-editor__body">
            ${buildTourListPanel(tours, selectedTourIndex)}
            ${buildStepListPanel(selectedTour, selectedTourIndex, selectedStepIndex, sheetObjects)}
            ${buildDetailPanel(selectedTour, selectedStep, selectedStepIndex, sheetObjects, publishes)}
        </div>
    `;
}

/**
 * Build the tour list panel (left).
 *
 * @param {Array} tours - Array of tour configuration objects.
 * @param {number} selectedTourIndex - Index of the currently selected tour.
 * @returns {string} HTML string for the tour list panel.
 */
function buildTourListPanel(tours, selectedTourIndex) {
    const tourItems = tours
        .map(
            (tour, i) => `
        <div class="onboard-qs-editor__tour-item ${i === selectedTourIndex ? 'onboard-qs-editor__tour-item--selected' : ''}"
             data-tour-index="${i}">
            <span class="onboard-qs-editor__tour-item-name">${escapeHtml(tour.tourName || `Tour ${i + 1}`)}</span>
            <span class="onboard-qs-editor__tour-item-badge">${tour.steps?.length || 0} steps</span>
            <button class="onboard-qs-editor__clone-tour" data-tour-index="${i}" title="Clone tour">&#x2398;</button>
            <button class="onboard-qs-editor__delete-tour" data-tour-index="${i}" title="Delete tour">&times;</button>
        </div>
    `
        )
        .join('');

    return `
        <div class="onboard-qs-editor__panel onboard-qs-editor__panel--tours">
            <div class="onboard-qs-editor__panel-header">
                <h3>Tours</h3>
                <button class="onboard-qs-btn onboard-qs-btn--small onboard-qs-editor__add-tour">+ Add Tour</button>
            </div>
            <div class="onboard-qs-editor__panel-content">
                ${tourItems || '<div class="onboard-qs-editor__empty">No tours yet. Click "+ Add Tour" to begin.</div>'}
            </div>
        </div>
    `;
}

/**
 * Build the step list panel (center).
 *
 * @param {object|null} tour - The selected tour object or null.
 * @param {number} tourIndex - Index of the selected tour.
 * @param {number} selectedStepIndex - Index of the currently selected step.
 * @param {Array<{id: string, title: string, type: string}>} sheetObjects - Available sheet objects.
 * @returns {string} HTML string for the step list panel.
 */
function buildStepListPanel(tour, tourIndex, selectedStepIndex, sheetObjects) {
    if (!tour) {
        return `
            <div class="onboard-qs-editor__panel onboard-qs-editor__panel--steps">
                <div class="onboard-qs-editor__panel-header"><h3>Steps</h3></div>
                <div class="onboard-qs-editor__panel-content">
                    <div class="onboard-qs-editor__empty">Select a tour to see its steps.</div>
                </div>
            </div>
        `;
    }

    const steps = tour.steps || [];
    const stepItems = steps
        .map((step, i) => {
            let name;
            if (step.selectorType === 'none') {
                name = 'Standalone dialog';
            } else if (step.selectorType === 'css') {
                name = step.customCssSelector ? `CSS: ${step.customCssSelector}` : '(no selector)';
            } else {
                const obj = sheetObjects.find((o) => o.id === step.targetObjectId);
                name = obj ? obj.title : step.targetObjectId || '(no target)';
            }
            const title = step.popoverTitle ? ` — ${step.popoverTitle}` : '';

            return `
            <div class="onboard-qs-editor__step-item ${i === selectedStepIndex ? 'onboard-qs-editor__step-item--selected' : ''}"
                 data-step-index="${i}">
                <span class="onboard-qs-editor__step-number">${i + 1}</span>
                <span class="onboard-qs-editor__step-name">${escapeHtml(name)}</span>
                <span class="onboard-qs-editor__step-title-preview">${escapeHtml(title)}</span>
                <div class="onboard-qs-editor__step-actions">
                    <button class="onboard-qs-editor__move-step" data-step-index="${i}" data-direction="up"
                            title="Move up" ${i === 0 ? 'disabled' : ''}>&#9650;</button>
                    <button class="onboard-qs-editor__move-step" data-step-index="${i}" data-direction="down"
                            title="Move down" ${i === steps.length - 1 ? 'disabled' : ''}>&#9660;</button>
                    <button class="onboard-qs-editor__clone-step" data-step-index="${i}" title="Clone step">&#x2398;</button>
                    <button class="onboard-qs-editor__delete-step" data-step-index="${i}" title="Delete step">&times;</button>
                </div>
            </div>
        `;
        })
        .join('');

    return `
        <div class="onboard-qs-editor__panel onboard-qs-editor__panel--steps">
            <div class="onboard-qs-editor__panel-header">
                <h3>Steps</h3>
                <button class="onboard-qs-btn onboard-qs-btn--small onboard-qs-editor__add-step">+ Add Step</button>
            </div>
            <div class="onboard-qs-editor__panel-content">
                ${stepItems || '<div class="onboard-qs-editor__empty">No steps. Click "+ Add Step".</div>'}
            </div>
        </div>
    `;
}

/**
 * Build a small info-icon span with a CSS tooltip.
 *
 * @param {string} text - The tooltip text to display.
 * @returns {string} HTML snippet for the info icon.
 */
function infoIcon(text) {
    return `<span class="onboard-qs-editor__info" data-tooltip="${escapeAttr(text)}">&#9432;</span>`;
}

/**
 * Build the "Remember 'seen' for" dropdown options for a tour. A tour saved
 * without the setting, or with an unknown value, is remembered per sheet,
 * so that option is selected for it.
 *
 * @param {object} tour - Tour configuration.
 * @returns {string} HTML option elements.
 */
function buildSeenScopeOptions(tour) {
    const current = tour.seenScope === SEEN_SCOPE_APP ? SEEN_SCOPE_APP : 'sheet';
    return SEEN_SCOPE_OPTIONS.map(
        (o) =>
            `<option value="${escapeAttr(o.value)}"${o.value === current ? ' selected' : ''}>${escapeHtml(o.label)}</option>`
    ).join('');
}

/**
 * Build the "When the tour ends" field for a tour, if any of its steps has
 * actions. A tour saved without the setting, or with an unknown value, puts
 * everything back, so that option is selected for it.
 *
 * @param {object} tour - Tour configuration.
 * @returns {string} HTML, or an empty string if the setting doesn't apply.
 */
function buildWhenTourEndsField(tour) {
    if (!whenTourEndsApplies(tour)) return '';
    const options = WHEN_TOUR_ENDS_OPTIONS.map(
        ({ value, label }) =>
            `<option value="${escapeAttr(value)}"${(value !== PUT_BACK) === keepsChanges(tour) ? ' selected' : ''}>${escapeHtml(label)}</option>`
    ).join('');
    return `
                    <label class="onboard-qs-editor__field">
                        <span>When the tour ends ${infoIcon(WHEN_TOUR_ENDS_HELP)}</span>
                        <select class="onboard-qs-editor__select onboard-qs-editor__tour-when-ends">
                            ${options}
                        </select>
                    </label>`;
}

/**
 * The name of a tour as it would read on the sheet. A name that is a formula
 * is evaluated as it is in the editor now, saved or not.
 *
 * @param {object} app - The app.
 * @param {object} tour - The tour as it is in the editor.
 * @param {Array<object>} [layoutTours] - The tours in the layout the editor was opened with.
 * @returns {Promise<string>} The name. For a formula that can't be evaluated, what the saved name
 *   gave, or an empty string for a new tour. Never rejects.
 */
async function readTourName(app, tour, layoutTours = []) {
    if (!isFormula(tour.tourName)) return tour.tourName;
    try {
        return await withTimeout(() => resolveValue(tour.tourName, app), ACTION_TIMEOUT_MS);
    } catch (err) {
        logger.debug('Could not evaluate the name of the tour for the preview:', err);
        return layoutTours.find((t) => t.tourId === tour.tourId)?.tourName ?? '';
    }
}

/**
 * Build the dialog-size dropdown options for a step.
 *
 * Selects the size the tour runner will render the step with, so a step
 * without a saved size shows its effective default.
 *
 * @param {object} step - The step being edited.
 * @returns {string} HTML option elements.
 */
function buildDialogSizeOptionsHtml(step) {
    const selected = getDialogSize(step);
    return DIALOG_SIZE_OPTIONS.map(
        ({ value, label }) =>
            `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`
    ).join('');
}

/** ID of the list of variable names the variable fields suggest from. */
const VARIABLE_LIST_ID = 'onboard-qs-editor-variables';

/** ID of the list of field names the field inputs suggest from. */
const FIELD_LIST_ID = 'onboard-qs-editor-fields';

/**
 * What the tour editor knows about the app's bookmarks.
 *
 * @typedef {object} KnownBookmarks
 * @property {import('../tour/app-lists').ListedBookmark[]|null} items - The bookmarks, or null if
 *   they couldn't be read.
 * @property {boolean} appPublished - Whether the app is published, so that a private bookmark is
 *   one that other users can't apply.
 */

/**
 * Get what the action rows offer to choose from in the app. Each list is
 * asked for once while the editor is open, the first time a row needs it.
 *
 * @param {object} app - The app.
 * @param {HTMLElement} overlay - The editor overlay element.
 *
 * @returns {{suggestVariables: () => void, suggestFields: () => void,
 *   knownBookmarks: () => KnownBookmarks|undefined, askBookmarks: () => Promise<KnownBookmarks>,
 *   askChangesLayout: (id: string) => Promise<boolean>}} The lists.
 */
function createAppLists(app, overlay) {
    const suggested = new Set();
    const layouts = new Map();
    let asked = null;
    let known;

    /**
     * Fill a list of suggestions. It is outside the editor's body, which is
     * rendered again at times. The inputs take any text, so nothing waits.
     *
     * @param {string} id - ID of the datalist.
     * @param {(app: object) => Promise<string[]>} list - Gives the names.
     */
    const suggest = (id, list) => {
        if (suggested.has(id)) return;
        suggested.add(id);
        const suggestions = document.createElement('datalist');
        suggestions.id = id;
        overlay.appendChild(suggestions);
        list(app).then((names) => {
            suggestions.replaceChildren(
                ...names.map((name) => {
                    const option = document.createElement('option');
                    option.value = name;
                    return option;
                })
            );
        });
    };

    /**
     * Read whether the app is published.
     *
     * @returns {Promise<boolean>} True if it is. False also if that can't be read.
     */
    const readPublished = async () => {
        try {
            const layout = await withTimeout(
                () => withRetries(async () => app.getAppLayout()),
                ACTION_TIMEOUT_MS
            );
            return layout?.published === true;
        } catch (err) {
            logger.debug('Could not read whether the app is published:', err);
            return false;
        }
    };

    return {
        /** Fill the suggestions for the variable inputs. */
        suggestVariables: () => {
            suggest(VARIABLE_LIST_ID, listVariables);
        },
        /** Fill the suggestions for the field inputs. */
        suggestFields: () => {
            suggest(FIELD_LIST_ID, listFields);
        },
        /**
         * The bookmarks, as far as they are known now.
         *
         * @returns {KnownBookmarks|undefined} Nothing while they are being read.
         */
        knownBookmarks: () => known,
        /**
         * Read the bookmarks.
         *
         * @returns {Promise<KnownBookmarks>} What was read.
         */
        askBookmarks: () => {
            asked ??= Promise.all([listBookmarks(app), readPublished()]).then(
                ([items, appPublished]) => {
                    known = { items, appPublished };
                    return known;
                }
            );
            return asked;
        },
        /**
         * Find out whether a bookmark was saved with the layout of the charts.
         *
         * @param {string} id - The bookmark's ID.
         * @returns {Promise<boolean>} True if it was.
         */
        askChangesLayout: (id) => {
            if (!layouts.has(id)) layouts.set(id, bookmarkChangesLayout(app, id));
            return layouts.get(id);
        },
    };
}

/**
 * What an author must know about each type of action, shown in its row.
 *
 * @type {Map<unknown, string>}
 */
const ACTION_HINTS = new Map([
    [SET_VARIABLE, 'A value that starts with = is a formula.'],
    [
        SELECT_VALUES,
        'Put ; between values. Each is matched by its text, as the field shows it, or by its number. A value that starts with = is a formula.',
    ],
    [
        SELECT_MATCHING,
        "Search as in a filter pane, such as A* or >=2025. Text that starts with = is a formula that gives the search. Write a search by expression as ='=Sum(Sales)>1000', after a Clear a field action for the same field.",
    ],
    [CLEAR_FIELD, 'A locked field, or one that always has one selected value, is not cleared.'],
    [
        CLEAR_ALL,
        'Clears alternate states too. Locked fields, and those that always have one selected value, are not cleared.',
    ],
    [
        APPLY_BOOKMARK,
        'Replaces all selections, in locked fields too, and sets the variables saved in the bookmark.',
    ],
]);

/**
 * What the value input suggests to type, by type of action.
 *
 * @type {Map<unknown, string>}
 */
const VALUE_PLACEHOLDERS = new Map([
    [SET_VARIABLE, 'Value or =formula'],
    [SELECT_VALUES, 'Values or =formula'],
    [SELECT_MATCHING, 'Search or =formula'],
]);

/**
 * One of an action's values as text. It can come from an imported file, and
 * be of any type.
 *
 * @param {unknown} value - The value.
 * @returns {string} The text. Empty for a value that an action can't use.
 */
const textOfValue = (value) => (isSettableValue(value) ? String(value) : '');

/**
 * Build the options of an Apply bookmark row's list. The stored choice is
 * always one of them, also when the app's bookmarks aren't known or don't
 * have it.
 *
 * @param {object} action - The action.
 * @param {KnownBookmarks} [known] - The app's bookmarks, once they have been read.
 * @returns {string} HTML string for the options.
 */
function buildBookmarkOptions(action, known) {
    const chosen = textOfValue(action.bookmarkId);
    const items = known?.items ?? [];
    /**
     * One option.
     *
     * @param {string} id - The bookmark's ID.
     * @param {string} name - Its title, to be stored with the ID.
     * @param {string} text - What the option shows.
     * @returns {string} HTML string.
     */
    const option = (id, name, text) =>
        `<option value="${escapeAttr(id)}" data-name="${escapeAttr(name)}"${id === chosen ? ' selected' : ''}>${escapeHtml(text)}</option>`;
    /**
     * A title as the list shows it: the browser takes several spaces for one.
     *
     * @param {string} title - The title.
     * @returns {string} The title, or what to show if there is none.
     */
    const shown = (title) => title.replace(/\s+/g, ' ').trim() || '(no title)';

    const counts = new Map();
    for (const { title } of items) counts.set(shown(title), (counts.get(shown(title)) ?? 0) + 1);

    const options = [option('', '', 'Choose a bookmark')];
    if (chosen !== '' && !items.some(({ id }) => id === chosen)) {
        const name = textOfValue(action.bookmarkName);
        const missing = known?.items ? ' (not in this app, or not visible to you)' : '';
        options.push(option(chosen, name, `${name.trim() || chosen}${missing}`));
    }
    for (const { id, title, published } of items) {
        const marks = [
            ...(known.appPublished && !published ? ['private'] : []),
            ...(counts.get(shown(title)) > 1 ? [`ID ${id}`] : []),
        ];
        options.push(
            option(id, title, `${shown(title)}${marks.length > 0 ? ` (${marks.join(', ')})` : ''}`)
        );
    }
    return options.join('');
}

/**
 * Say what the author must know about the bookmarks, or the chosen one.
 *
 * @param {object} action - The action.
 * @param {KnownBookmarks} [known] - The app's bookmarks, once they have been read.
 * @param {boolean} [changesLayout] - Whether the chosen one was saved with the charts' layout.
 * @returns {string} Plain text. Empty if there is nothing to say.
 */
function bookmarkNote(action, known, changesLayout = false) {
    if (!known) return 'Reading the bookmarks in the app…';
    const notes = [];
    if (!known.items) {
        notes.push('The bookmarks in the app could not be read.');
        if (textOfValue(action.bookmarkId) !== '') notes.push('What was chosen is kept.');
    } else if (known.items.length === 0) {
        notes.push('You can see no bookmarks in this app.');
    }
    const chosen = known.items?.find(({ id }) => id === action.bookmarkId);
    if (chosen && known.appPublished && !chosen.published) {
        notes.push("This bookmark is private. Other users can't apply it, so a tour skips it.");
    }
    if (changesLayout) {
        notes.push(
            'This bookmark also changes the layout of charts, such as their sorting. That is not put back.'
        );
    }
    return notes.join(' ');
}

/**
 * Build the inputs of an action, for its type, with a hint.
 *
 * @param {object} action - The action, of a type that this version knows.
 * @param {number} index - The action's position in the step.
 * @returns {string} HTML string for the inputs.
 */
function buildActionFields(action, index) {
    const label = `Action ${index + 1}`;
    const hintId = `onboard-qs-editor-action-hint-${index}`;
    const noteId = `onboard-qs-editor-action-note-${index}`;
    /**
     * A text input for one of the action's texts.
     *
     * @param {string} key - Which one. Also in the input's class and label.
     * @param {string} text - What it has.
     * @param {string} placeholder - What it shows when empty.
     * @param {string} [list] - ID of the list it suggests from.
     * @returns {string} HTML string.
     */
    const input = (key, text, placeholder, list) =>
        `<input type="text" class="onboard-qs-editor__input onboard-qs-editor__action-${key}"
                ${list ? `list="${list}"` : ''} aria-label="${label}: ${key}" aria-describedby="${hintId}"
                value="${escapeAttr(text)}" placeholder="${placeholder}" />`;
    /**
     * A name as text. The tour skips an action whose name isn't a text.
     *
     * @param {unknown} name - The name.
     * @returns {string} The text.
     */
    const textOfName = (name) => (typeof name === 'string' ? name : '');

    const controls = {
        /**
         * The name of a variable.
         *
         * @returns {string} HTML string.
         */
        variable: () =>
            input('variable', textOfName(action.variable), 'Variable', VARIABLE_LIST_ID),
        /**
         * The name of a field.
         *
         * @returns {string} HTML string.
         */
        field: () => input('field', textOfName(action.field), 'Field', FIELD_LIST_ID),
        /**
         * A value, several values or a search.
         *
         * @returns {string} HTML string.
         */
        value: () => input('value', textOfValue(action.value), VALUE_PLACEHOLDERS.get(action.type)),
        /**
         * The bookmark, with its name.
         *
         * @returns {string} HTML string.
         */
        bookmarkId: () =>
            `<select class="onboard-qs-editor__select onboard-qs-editor__action-bookmark"
                     aria-label="${label}: bookmark" aria-describedby="${hintId} ${noteId}">${buildBookmarkOptions(action)}</select>`,
    };
    return `${ACTION_FIELDS.get(action.type)
        .map((key) => controls[key]?.() ?? '')
        .join('')}
        <small class="onboard-qs-editor__hint onboard-qs-editor__action-hint" id="${hintId}">${escapeHtml(ACTION_HINTS.get(action.type))}</small>
        ${action.type === APPLY_BOOKMARK ? `<small class="onboard-qs-editor__hint onboard-qs-editor__action-note" id="${noteId}" role="status" hidden></small>` : ''}`;
}

/**
 * Build one row of the Step actions section. An action of a type this
 * version doesn't know can be moved and deleted, but not edited.
 *
 * @param {object} action - The action, of any shape.
 * @param {number} index - The action's position in the step.
 * @param {number} count - Number of actions in the step.
 * @returns {string} HTML string for the row.
 */
function buildActionRow(action, index, count) {
    const label = `Action ${index + 1}`;
    const types = ACTION_TYPE_OPTIONS.map(
        (o) =>
            `<option value="${escapeAttr(o.value)}"${o.value === action?.type ? ' selected' : ''}>${escapeHtml(o.label)}</option>`
    ).join('');
    const fields = ACTION_FIELDS.has(action?.type)
        ? `<select class="onboard-qs-editor__select onboard-qs-editor__action-type" aria-label="${label}: type">${types}</select>
            <span class="onboard-qs-editor__action-fields">${buildActionFields(action, index)}</span>`
        : `<span class="onboard-qs-editor__action-unsupported">This version of Onboard.qs doesn't support this action, so a tour skips it.</span>`;
    return `
        <div class="onboard-qs-editor__action" data-action-index="${index}">
            <span class="onboard-qs-editor__action-number">${index + 1}</span>
            ${fields}
            <button class="onboard-qs-editor__action-up" title="Move up" aria-label="${label}: move up" ${index === 0 ? 'disabled' : ''}>&#9650;</button>
            <button class="onboard-qs-editor__action-down" title="Move down" aria-label="${label}: move down" ${index === count - 1 ? 'disabled' : ''}>&#9660;</button>
            <button class="onboard-qs-editor__action-delete" title="Delete action" aria-label="${label}: delete">&times;</button>
        </div>
    `;
}

/**
 * What an action had before its type was changed, while the editor is open:
 * the texts of all types, and the action as it was with each type.
 *
 * @type {WeakMap<object, {texts: Record<string, unknown>, asLeft: Map<string, object>}>}
 */
const keptOfActions = new WeakMap();

/**
 * Change an action's type, in place. It then holds only what its new type
 * has, in a fixed order, so that it is saved without leftovers. What it had
 * for other types is kept aside, and comes back with them.
 *
 * @param {object} action - The action, of a type that this version knows.
 * @param {string} type - The new type.
 */
function changeActionType(action, type) {
    const kept = keptOfActions.get(action) ?? { texts: {}, asLeft: new Map() };
    keptOfActions.set(action, kept);
    for (const key of ACTION_FIELDS.get(action.type)) {
        if (Object.hasOwn(action, key)) kept.texts[key] = action[key];
    }
    kept.asLeft.set(action.type, { ...action });

    const texts = Object.fromEntries(
        ACTION_FIELDS.get(type).map((key) => [key, kept.texts[key] ?? ''])
    );
    // An action from a file can lack something, or have it in another order.
    // If nothing was typed meanwhile it gets that back, or it would look changed
    const before = kept.asLeft.get(type);
    const isSame =
        before && Object.entries(texts).every(([key, text]) => (before[key] ?? '') === text);
    for (const key of Object.keys(action)) delete action[key];
    Object.assign(action, isSame ? before : { type, ...texts });
}

/**
 * Build the content of the Step actions section.
 *
 * @param {object} step - The step being edited.
 * @param {boolean} publishes - Whether the object's tours publish their state.
 * @returns {string} HTML string for the section's content.
 */
function buildStepActionsHtml(step, publishes) {
    const actions = stepActions(step);
    const rows = actions.map((action, i) => buildActionRow(action, i, actions.length)).join('');
    return `
        <h4>Step actions ${infoIcon('What the tour does before it shows this step, in this order. It happens each time the user moves forward to the step. Previous undoes it. A selection replaces what the field had. A value starting with = is a formula, evaluated at that moment.')}</h4>
        ${rows || '<div class="onboard-qs-editor__hint onboard-qs-editor__actions-empty">No actions. A step can set variables, make selections or apply a bookmark before it is shown, for example to switch the measure in a chart or show one region.</div>'}
        <button class="onboard-qs-btn onboard-qs-btn--small onboard-qs-editor__action-add">+ Add action</button>
        ${
            (actions.length > 0 || publishes) && targetsObject(step)
                ? `<label class="onboard-qs-editor__field onboard-qs-editor__field--inline onboard-qs-editor__actions-wait">
                    <input type="checkbox" class="onboard-qs-editor__step-wait-redraw" ${step.waitForRedraw === true ? 'checked' : ''} />
                    <span>Wait for the target object to redraw before showing the popover ${infoIcon('Shows the popover once the target object has been calculated and drawn with the new values. After 5 seconds it is shown anyway.')}</span>
                </label>`
                : ''
        }
    `;
}

/**
 * The steps for which adding an action turned "Wait for the target object" on,
 * rather than the author. Kept by step, because the section is bound again
 * each time another step has been open.
 *
 * @type {WeakSet<object>}
 */
const waitTurnedOn = new WeakSet();

/**
 * Keep the Step actions section and the step it edits in step. Adding,
 * moving and deleting an action renders only this section again, so the panel
 * keeps its scroll position.
 *
 * @param {HTMLElement} overlay - The editor overlay element.
 * @param {object} step - The step being edited.
 * @param {boolean} publishes - Whether the object's tours publish their state.
 * @param {ReturnType<typeof createAppLists>|null} appLists - What the rows offer to choose from. Null
 *   if they are only shown.
 */
function bindStepActions(overlay, step, publishes, appLists) {
    const section = overlay.querySelector('.onboard-qs-editor__actions');
    if (!section) return;

    /**
     * Find the row a control belongs to.
     *
     * @param {Element} control - A control in the section.
     * @returns {number} The action's index, or -1 for a control outside the rows.
     */
    const rowOf = (control) => {
        const row = control.closest('.onboard-qs-editor__action');
        return row ? Number(row.dataset.actionIndex) : -1;
    };

    /**
     * Show what the author must know about the bookmark chosen in a row.
     *
     * @param {HTMLSelectElement} select - The row's list of bookmarks.
     */
    const showBookmarkNote = (select) => {
        const note = select.parentElement.querySelector('.onboard-qs-editor__action-note');
        const action = stepActions(step)[rowOf(select)];
        const known = appLists.knownBookmarks();
        const id = action.bookmarkId;
        /**
         * Show the text.
         *
         * @param {boolean} [changesLayout] - Whether the bookmark was saved with the charts' layout.
         */
        const show = (changesLayout) => {
            note.textContent = bookmarkNote(action, known, changesLayout);
            note.hidden = note.textContent === '';
        };
        show();
        // One that isn't in the app has nothing to read
        const isThere = known && (!known.items || known.items.some((item) => item.id === id));
        if (!isThere || typeof id !== 'string' || id === '') return;
        appLists.askChangesLayout(id).then((changesLayout) => {
            // Another one can have been chosen meanwhile
            if (changesLayout && select.isConnected && action.bookmarkId === id) show(true);
        });
    };

    /**
     * Fill a row's list of bookmarks with what is known about them.
     *
     * @param {HTMLSelectElement} select - The list.
     */
    const showBookmarks = (select) => {
        const action = stepActions(step)[rowOf(select)];
        select.innerHTML = buildBookmarkOptions(action, appLists.knownBookmarks());
        showBookmarkNote(select);
    };

    /**
     * Give new rows, or the new inputs of one, what they offer to choose from.
     *
     * @param {Element} part - The part of the section that is new.
     */
    const fillLists = (part) => {
        if (!appLists) return;
        if (part.querySelector('.onboard-qs-editor__action-variable')) appLists.suggestVariables();
        if (part.querySelector('.onboard-qs-editor__action-field')) appLists.suggestFields();
        for (const select of part.querySelectorAll('.onboard-qs-editor__action-bookmark')) {
            showBookmarks(select);
            if (appLists.knownBookmarks()) continue;
            appLists.askBookmarks().then(() => {
                if (select.isConnected) showBookmarks(select);
            });
        }
    };

    /**
     * Render the section again, and put the focus back where the user was.
     *
     * @param {number} index - Index of the action to focus.
     * @param {string[]} controls - Selectors of the controls to focus. The first enabled one gets it.
     */
    const refresh = (index, controls) => {
        section.innerHTML = buildStepActionsHtml(step, publishes);
        fillLists(section);
        const note = overlay.querySelector('.onboard-qs-editor__preview-note');
        if (note) note.hidden = stepActions(step).length === 0;
        const row = section.querySelector(`[data-action-index="${index}"]`);
        const target = controls.map((c) => row?.querySelector(`${c}:enabled`)).find(Boolean);
        (target || section.querySelector('.onboard-qs-editor__action-add')).focus();
    };

    section.addEventListener('input', (e) => {
        const action = stepActions(step)[rowOf(e.target)];
        if (!action) return;
        const key = ['variable', 'field', 'value'].find((name) =>
            e.target.matches(`.onboard-qs-editor__action-${name}`)
        );
        if (key) action[key] = e.target.value;
    });

    section.addEventListener('change', (e) => {
        if (e.target.matches('.onboard-qs-editor__step-wait-redraw')) {
            waitTurnedOn.delete(step);
            if (e.target.checked) step.waitForRedraw = true;
            else delete step.waitForRedraw;
        } else if (e.target.matches('.onboard-qs-editor__action-type')) {
            // Only the inputs are drawn again, so the focus stays on the type
            const index = rowOf(e.target);
            const action = stepActions(step)[index];
            changeActionType(action, e.target.value);
            const fields = e.target.parentElement.querySelector(
                '.onboard-qs-editor__action-fields'
            );
            fields.innerHTML = buildActionFields(action, index);
            fillLists(fields);
        } else if (e.target.matches('.onboard-qs-editor__action-bookmark')) {
            const action = stepActions(step)[rowOf(e.target)];
            action.bookmarkId = e.target.value;
            action.bookmarkName = e.target.selectedOptions[0].dataset.name;
            showBookmarkNote(e.target);
        }
    });

    fillLists(section);

    section.addEventListener('click', (e) => {
        const button = e.target.closest('button');
        if (!button) return;
        const actions = stepActions(step);
        const index = rowOf(button);

        if (button.matches('.onboard-qs-editor__action-add')) {
            step.actions = [...actions, { type: SET_VARIABLE, variable: '', value: '' }];
            if (actions.length === 0 && targetsObject(step) && WAIT_FOR_REDRAW_BY_DEFAULT) {
                if (step.waitForRedraw !== true) waitTurnedOn.add(step);
                step.waitForRedraw = true;
            }
            refresh(actions.length, ['.onboard-qs-editor__action-variable']);
        } else if (button.matches('.onboard-qs-editor__action-delete')) {
            actions.splice(index, 1);
            if (actions.length === 0) {
                // As the step was before it had any
                delete step.actions;
                if (waitTurnedOn.has(step) || !publishes) delete step.waitForRedraw;
                waitTurnedOn.delete(step);
            }
            refresh(Math.min(index, actions.length - 1), ['.onboard-qs-editor__action-delete']);
        } else if (
            button.matches('.onboard-qs-editor__action-up, .onboard-qs-editor__action-down')
        ) {
            const up = '.onboard-qs-editor__action-up';
            const down = '.onboard-qs-editor__action-down';
            const [to, order] = button.matches(up)
                ? [index - 1, [up, down]]
                : [index + 1, [down, up]];
            [actions[index], actions[to]] = [actions[to], actions[index]];
            refresh(to, order);
        }
    });
}

/**
 * Build the detail/editing panel (right).
 *
 * @param {object|null} tour - The selected tour object or null.
 * @param {object|null} step - The selected step object or null.
 * @param {number} stepIndex - Index of the selected step.
 * @param {Array<{id: string, title: string, type: string}>} sheetObjects - Available sheet objects.
 * @param {boolean} publishes - Whether the object's tours publish their state.
 * @returns {string} HTML string for the detail panel.
 */
function buildDetailPanel(tour, step, stepIndex, sheetObjects, publishes) {
    // An empty text shows the one a running tour falls back to (#382)
    const texts = defaultTexts();
    if (!tour) {
        return `
            <div class="onboard-qs-editor__panel onboard-qs-editor__panel--detail">
                <div class="onboard-qs-editor__panel-header"><h3>Details</h3></div>
                <div class="onboard-qs-editor__panel-content">
                    <div class="onboard-qs-editor__empty">Select a tour to edit its settings.</div>
                </div>
            </div>
        `;
    }

    // Show step details when a step is selected; otherwise show tour settings
    let html = `
        <div class="onboard-qs-editor__panel onboard-qs-editor__panel--detail">
            <div class="onboard-qs-editor__panel-header"><h3>Details</h3></div>
            <div class="onboard-qs-editor__panel-content">
    `;

    if (step && stepIndex >= 0) {
        const selectorType = step.selectorType || 'object';
        const objectOptions = sheetObjects
            .map(
                (obj) => `
            <option value="${escapeAttr(obj.id)}" ${obj.id === step.targetObjectId ? 'selected' : ''}>
                ${escapeHtml(obj.title)} (${escapeHtml(obj.type)})
            </option>
        `
            )
            .join('');

        html += `
                <div class="onboard-qs-editor__section">
                    <h4>Step ${stepIndex + 1} Details</h4>
                    <label class="onboard-qs-editor__field">
                        <span>Show condition ${infoIcon('Controls visibility of this step. Use 1 to show, 0 to hide. Supports Qlik expressions when set via the property panel.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__step-show-condition"
                               value="${escapeAttr(step.showCondition != null ? String(step.showCondition) : '')}"
                               placeholder="1" />
                    </label>
                    <label class="onboard-qs-editor__field">
                        <span>Target Type ${infoIcon('How the step finds its target: a Qlik object, a CSS selector, or no target (standalone dialog).')}</span>
                        <select class="onboard-qs-editor__select onboard-qs-editor__step-selector-type">
                            <option value="object" ${selectorType === 'object' ? 'selected' : ''}>Sheet Object</option>
                            <option value="css" ${selectorType === 'css' ? 'selected' : ''}>Custom CSS Selector</option>
                            <option value="none" ${selectorType === 'none' ? 'selected' : ''}>Standalone Dialog (no target)</option>
                        </select>
                    </label>
                    <label class="onboard-qs-editor__field" style="${selectorType !== 'object' ? 'display:none' : ''}">
                        <span>Target Object ${infoIcon('The Qlik Sense sheet object to highlight during this step.')}</span>
                        <select class="onboard-qs-editor__select onboard-qs-editor__step-object">
                            <option value="">-- Select an object --</option>
                            ${objectOptions}
                        </select>
                    </label>
                    <label class="onboard-qs-editor__field" style="${selectorType !== 'css' ? 'display:none' : ''}">
                        <span>CSS Selector ${infoIcon('A CSS selector (e.g. .my-class or #my-id) that identifies the DOM element to highlight.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__step-css-selector"
                               value="${escapeAttr(step.customCssSelector || '')}"
                               placeholder="e.g., .qlik-help-button, #my-element" />
                        <small class="onboard-qs-editor__hint onboard-qs-editor__selector-warning"${isInvalidSelectorText(step.customCssSelector) ? '' : ' hidden'}>This is not a valid CSS selector, so the step will be shown as a dialog without a target.</small>
                    </label>
                    <label class="onboard-qs-editor__field">
                        <span>Popover Title ${infoIcon('Bold heading displayed at the top of the tour step popover.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__step-title"
                               value="${escapeAttr(step.popoverTitle || '')}"
                               placeholder="e.g., Sales Overview" />
                    </label>
                    <label class="onboard-qs-editor__field">
                        <span>Popover Description ${infoIcon('Body text of the popover. Supports Markdown and raw HTML.')}
                            <small class="onboard-qs-editor__hint">
                                (Markdown supported)
                            </small>
                        </span>
                        <div class="onboard-qs-editor__step-desc-container"
                             data-initial-value="${escapeAttr(step.popoverDescription || '')}"></div>
                    </label>
                    <div class="onboard-qs-editor__field-row">
                        <label class="onboard-qs-editor__field">
                            <span>Popover Side ${infoIcon('Which side of the highlighted element the popover appears on.')}</span>
                            <select class="onboard-qs-editor__select onboard-qs-editor__step-side">
                                <option value="top" ${step.popoverSide === 'top' ? 'selected' : ''}>Top</option>
                                <option value="bottom" ${step.popoverSide === 'bottom' || !step.popoverSide ? 'selected' : ''}>Bottom</option>
                                <option value="left" ${step.popoverSide === 'left' ? 'selected' : ''}>Left</option>
                                <option value="right" ${step.popoverSide === 'right' ? 'selected' : ''}>Right</option>
                            </select>
                        </label>
                        <label class="onboard-qs-editor__field">
                            <span>Popover Align ${infoIcon('How the popover is aligned along its chosen side (start, center, or end).')}</span>
                            <select class="onboard-qs-editor__select onboard-qs-editor__step-align">
                                <option value="start" ${step.popoverAlign === 'start' ? 'selected' : ''}>Start</option>
                                <option value="center" ${step.popoverAlign === 'center' || !step.popoverAlign ? 'selected' : ''}>Center</option>
                                <option value="end" ${step.popoverAlign === 'end' ? 'selected' : ''}>End</option>
                            </select>
                        </label>
                    </div>
                    <label class="onboard-qs-editor__field">
                        <span>Dialog Size ${infoIcon('Choose a preset dialog size or keep it dynamic so driver.js decides the best fit.')}</span>
                        <select class="onboard-qs-editor__select onboard-qs-editor__step-dialog-size">
                            ${buildDialogSizeOptionsHtml(step)}
                        </select>
                    </label>
                    <div class="onboard-qs-editor__field-row" style="${step.dialogSize !== 'custom' ? 'display:none' : ''}">
                        <label class="onboard-qs-editor__field">
                            <span>Width (px) ${infoIcon('Width of the dialog in pixels, from 200 to 1200. A formula starting with = works too.')}</span>
                            <input type="text" class="onboard-qs-editor__input onboard-qs-editor__step-custom-width"
                                   value="${escapeAttr(String(step.customDialogWidth || 500))}" />
                        </label>
                        <label class="onboard-qs-editor__field">
                            <span>Height (px) ${infoIcon('Minimum height of the dialog in pixels, from 100 to 900. A formula starting with = works too.')}</span>
                            <input type="text" class="onboard-qs-editor__input onboard-qs-editor__step-custom-height"
                                   value="${escapeAttr(String(step.customDialogHeight || 350))}" />
                        </label>
                    </div>
                    <label class="onboard-qs-editor__field onboard-qs-editor__field--inline">
                        <input type="checkbox" class="onboard-qs-editor__step-interaction"
                               ${step.disableInteraction !== false ? 'checked' : ''} />
                        <span>Disable interaction with target during this step ${infoIcon('When enabled, the user cannot click the highlighted element while this step is active.')}</span>
                    </label>
                    <button class="onboard-qs-btn onboard-qs-btn--secondary onboard-qs-editor__preview-step">
                        &#128065; Preview This Step
                    </button>
                    <small class="onboard-qs-editor__hint onboard-qs-editor__preview-note"${stepActions(step).length > 0 ? '' : ' hidden'}>The preview runs the step's actions too. They change selections and variables in this app, and closing the preview puts them back.</small>
                </div>
                <div class="onboard-qs-editor__section onboard-qs-editor__actions">
                    ${buildStepActionsHtml(step, publishes)}
                </div>
        `;
    } else {
        html += `
                <div class="onboard-qs-editor__section">
                    <h4>Tour Settings</h4>
                    <label class="onboard-qs-editor__field">
                        <span>Tour Name ${infoIcon('A descriptive name for this tour. Shown in the tour launch menu.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__tour-name-input"
                               value="${escapeAttr(tour.tourName || '')}" />
                    </label>
                    <label class="onboard-qs-editor__field">
                        <span>Show condition ${infoIcon('Controls visibility of this tour. Use 1 to show, 0 to hide. Supports Qlik expressions when set via the property panel. When hidden, all steps of this tour are also hidden.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__tour-show-condition"
                               value="${escapeAttr(tour.showCondition != null ? String(tour.showCondition) : '')}"
                               placeholder="1" />
                    </label>
                    <label class="onboard-qs-editor__field onboard-qs-editor__field--inline">
                        <input type="checkbox" class="onboard-qs-editor__tour-autostart" ${tour.autoStart ? 'checked' : ''} />
                        <span>Auto-start on sheet load ${infoIcon('Automatically launch this tour when the sheet is opened, instead of requiring the user to click.')}</span>
                    </label>
                    <label class="onboard-qs-editor__field onboard-qs-editor__field--inline">
                        <input type="checkbox" class="onboard-qs-editor__tour-showonce" ${tour.showOnce !== false ? 'checked' : ''} />
                        <span>Show only once per user ${infoIcon('When enabled, the auto-started tour is only shown once per user (tracked in localStorage). Raise Version (increment to reset) in the property panel to show it again.')}</span>
                    </label>
                    <label class="onboard-qs-editor__field onboard-qs-editor__tour-seen-scope-field" style="${seenScopeApplies(tour) ? '' : 'display:none'}">
                        <span>Remember "seen" for ${infoIcon(SEEN_SCOPE_HELP)}</span>
                        <select class="onboard-qs-editor__select onboard-qs-editor__tour-seen-scope">
                            ${buildSeenScopeOptions(tour)}
                        </select>
                    </label>
                    <label class="onboard-qs-editor__field onboard-qs-editor__field--inline">
                        <input type="checkbox" class="onboard-qs-editor__tour-progress" ${tour.showProgress !== false ? 'checked' : ''} />
                        <span>Show progress indicator ${infoIcon('Display a progress counter, such as "1 of 5", inside each popover. Its wording is set under Progress text.')}</span>
                    </label>
                    <label class="onboard-qs-editor__field onboard-qs-editor__field--inline">
                        <input type="checkbox" class="onboard-qs-editor__tour-keyboard" ${tour.allowKeyboard !== false ? 'checked' : ''} />
                        <span>Allow keyboard navigation ${infoIcon('Let users navigate steps with arrow keys and close the tour with Escape.')}</span>
                    </label>
                    <label class="onboard-qs-editor__field onboard-qs-editor__field--inline">
                        <input type="checkbox" class="onboard-qs-editor__tour-reevaluate" ${tour.reevaluateEachStep === true ? 'checked' : ''} />
                        <span>Update expressions at each step ${infoIcon('Evaluate step titles, descriptions and show conditions, and the button and progress texts, again during the tour: when selections change while a step is shown, and each time the user moves to another step. Steps can then appear or disappear, which changes the step count. When off, they are evaluated once, when the tour starts.')}</span>
                    </label>
                    ${buildWhenTourEndsField(tour)}
                </div>
                <div class="onboard-qs-editor__section">
                    <h4>Overlay &amp; Stage</h4>
                    <label class="onboard-qs-editor__field">
                        <span>Overlay color ${infoIcon('CSS color for the backdrop behind the highlighted element, e.g. rgba(0,0,0,0.6) or #000.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__tour-overlay-color"
                               value="${escapeAttr(tour.overlayColor || 'rgba(0, 0, 0, 0.6)')}" />
                    </label>
                    <label class="onboard-qs-editor__field">
                        <span>Overlay opacity (0\u2013100) ${infoIcon('How opaque the backdrop overlay is. 0 = fully transparent, 100 = fully opaque. A formula starting with = works too.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__tour-overlay-opacity"
                               value="${escapeAttr(String(tour.overlayOpacity != null ? tour.overlayOpacity : 60))}" />
                    </label>
                    <label class="onboard-qs-editor__field">
                        <span>Stage padding (px) ${infoIcon('Extra space (in pixels) between the highlighted element and the cutout edge. A formula starting with = works too.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__tour-stage-padding"
                               value="${escapeAttr(String(tour.stagePadding != null ? tour.stagePadding : 8))}" />
                    </label>
                    <label class="onboard-qs-editor__field">
                        <span>Stage border radius (px) ${infoIcon('Corner rounding (in pixels) of the highlight cutout around the target element. A formula starting with = works too.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__tour-stage-radius"
                               value="${escapeAttr(String(tour.stageRadius != null ? tour.stageRadius : 5))}" />
                    </label>
                </div>
                <div class="onboard-qs-editor__section">
                    <h4>Navigation Buttons</h4>
                    <label class="onboard-qs-editor__field">
                        <span>Next button text ${infoIcon('Label shown on the Next button in the popover.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__tour-next-btn"
                               value="${escapeAttr(tour.nextBtnText || texts.next)}" />
                    </label>
                    <label class="onboard-qs-editor__field">
                        <span>Previous button text ${infoIcon('Label shown on the Previous button in the popover.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__tour-prev-btn"
                               value="${escapeAttr(tour.prevBtnText || texts.previous)}" />
                    </label>
                    <label class="onboard-qs-editor__field">
                        <span>Done button text ${infoIcon('Label shown on the final step button to finish the tour.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__tour-done-btn"
                               value="${escapeAttr(tour.doneBtnText || texts.done)}" />
                    </label>
                    <label class="onboard-qs-editor__field">
                        <span>Progress text ${infoIcon('Progress counter shown in each popover. {{current}} becomes the step number and {{total}} the number of steps; each is filled in once. Supports expressions starting with =.')}</span>
                        <input type="text" class="onboard-qs-editor__input onboard-qs-editor__tour-progress-text"
                               value="${escapeAttr(tour.progressText || texts.progress)}" />
                    </label>
                </div>
        `;
    }

    html += `
            </div>
        </div>
    `;

    return html;
}

/**
 * Show an import confirmation dialog as a sub-overlay.
 *
 * @param {HTMLElement} parentOverlay - The editor overlay element.
 * @param {object} importData - Validated import data { tours, theme, widget }.
 * @param {Array} existingTours - Current in-memory tours array.
 * @param {object} layout - Current layout (for theme reference).
 * @param {(mergedTours: Array, mergedTheme: object|null) => void} onConfirm - Callback with merged result.
 */
function showImportDialog(parentOverlay, importData, existingTours, layout, onConfirm) {
    const hasTheme = importData.theme && Object.keys(importData.theme).length > 0;
    const tourCount = importData.tours.length;
    const tourNames = importData.tours.map((t) => t.tourName).join(', ');

    const dialog = document.createElement('div');
    dialog.className = 'onboard-qs-import-dialog-overlay';
    dialog.innerHTML = `
        <div class="onboard-qs-import-dialog" role="dialog" aria-modal="true" aria-labelledby="oqs-import-dialog-title">
            <h3 class="onboard-qs-import-dialog__title" id="oqs-import-dialog-title">Import Tours</h3>
            <div class="onboard-qs-import-dialog__summary">
                <p>Found <strong>${tourCount}</strong> tour${tourCount !== 1 ? 's' : ''}: ${escapeHtml(tourNames)}</p>
                ${hasTheme ? '<p>Theme configuration included.</p>' : ''}
            </div>
            <div class="onboard-qs-import-dialog__options">
                <label class="onboard-qs-import-dialog__option">
                    <input type="radio" name="oqs-import-mode" value="replaceMatching" checked />
                    <span><strong>Replace matching</strong> — Overwrite tours with the same name, keep the rest</span>
                </label>
                <label class="onboard-qs-import-dialog__option">
                    <input type="radio" name="oqs-import-mode" value="replaceAll" />
                    <span><strong>Replace all</strong> — Clear existing tours, load imported ones</span>
                </label>
                <label class="onboard-qs-import-dialog__option">
                    <input type="radio" name="oqs-import-mode" value="addToExisting" />
                    <span><strong>Add to existing</strong> — Append imported tours alongside existing ones</span>
                </label>
            </div>
            ${
                hasTheme
                    ? `<label class="onboard-qs-import-dialog__theme-toggle">
                    <input type="checkbox" class="oqs-import-theme-check" checked />
                    <span>Also import theme settings</span>
                </label>`
                    : ''
            }
            <div class="onboard-qs-import-dialog__actions">
                <button class="onboard-qs-btn onboard-qs-btn--primary onboard-qs-import-dialog__confirm">Import</button>
                <button class="onboard-qs-btn onboard-qs-btn--secondary onboard-qs-import-dialog__cancel">Cancel</button>
            </div>
        </div>
    `;

    parentOverlay.appendChild(dialog);

    /**
     * Removes the dialog. The focus goes back to where it was.
     *
     * @returns {void}
     */
    const closeDialog = () => {
        dialog.remove();
        releaseKeys();
    };

    const releaseKeys = holdKeys(dialog, { onEscape: closeDialog });
    // Focus the first interactive element in the dialog
    dialog.querySelector('input[name="oqs-import-mode"]')?.focus();

    // Prevent clicks from propagating to the editor
    dialog.addEventListener('click', (e) => e.stopPropagation());

    dialog.querySelector('.onboard-qs-import-dialog__confirm')?.addEventListener('click', () => {
        const mode =
            dialog.querySelector('input[name="oqs-import-mode"]:checked')?.value ||
            'replaceMatching';
        const importTheme = dialog.querySelector('.oqs-import-theme-check')?.checked ?? false;

        const mergedTours = mergeTours(existingTours, importData.tours, mode);
        const mergedTheme = importTheme && importData.theme ? importData.theme : null;

        closeDialog();
        onConfirm(mergedTours, mergedTheme);
    });

    dialog.querySelector('.onboard-qs-import-dialog__cancel')?.addEventListener('click', () => {
        closeDialog();
    });
}

/**
 * Show an export dialog that lets the user select which tours to include.
 *
 * @param {HTMLElement} parentOverlay - The editor overlay element.
 * @param {Array} tours - Current in-memory tours array.
 * @param {object} layout - Current layout (for theme/widget).
 */
function showExportDialog(parentOverlay, tours, layout) {
    if (tours.length === 0) {
        alert('No tours to export.');
        return;
    }

    const hasTheme =
        (layout.theme && Object.keys(layout.theme).length > 0) ||
        (layout.widget && Object.keys(layout.widget).length > 0);

    const tourCheckboxes = tours
        .map(
            (tour, i) => `
        <label class="onboard-qs-export-dialog__tour-item">
            <input type="checkbox" class="oqs-export-tour-check" data-tour-id="${escapeAttr(tour.tourId)}" checked />
            <span>${escapeHtml(tour.tourName || `Tour ${i + 1}`)}
                <small>(${tour.steps?.length || 0} steps)</small>
            </span>
        </label>`
        )
        .join('');

    const dialog = document.createElement('div');
    dialog.className = 'onboard-qs-export-dialog-overlay';
    dialog.innerHTML = `
        <div class="onboard-qs-export-dialog" role="dialog" aria-modal="true" aria-labelledby="oqs-export-dialog-title">
            <h3 class="onboard-qs-export-dialog__title" id="oqs-export-dialog-title">Export Tours</h3>
            <div class="onboard-qs-export-dialog__summary">
                <p>Select the tours to include in the export file.</p>
            </div>
            <div class="onboard-qs-export-dialog__select-all">
                <label>
                    <input type="checkbox" class="oqs-export-select-all" checked />
                    <span><strong>Select all</strong></span>
                </label>
            </div>
            <div class="onboard-qs-export-dialog__tour-list">
                ${tourCheckboxes}
            </div>
            ${
                hasTheme
                    ? `<label class="onboard-qs-export-dialog__theme-toggle">
                    <input type="checkbox" class="oqs-export-theme-check" checked />
                    <span>Include theme &amp; widget settings</span>
                </label>`
                    : ''
            }
            <div class="onboard-qs-export-dialog__actions">
                <button class="onboard-qs-btn onboard-qs-btn--primary onboard-qs-export-dialog__confirm">Export</button>
                <button class="onboard-qs-btn onboard-qs-btn--secondary onboard-qs-export-dialog__cancel">Cancel</button>
            </div>
        </div>
    `;

    parentOverlay.appendChild(dialog);

    /**
     * Removes the dialog. The focus goes back to where it was.
     *
     * @returns {void}
     */
    const closeDialog = () => {
        dialog.remove();
        releaseKeys();
    };

    const releaseKeys = holdKeys(dialog, { onEscape: closeDialog });
    // Focus the first interactive element in the dialog
    dialog.querySelector('.oqs-export-select-all')?.focus();

    // Prevent clicks from propagating to the editor
    dialog.addEventListener('click', (e) => e.stopPropagation());

    // Select-all toggle
    const selectAllBox = dialog.querySelector('.oqs-export-select-all');
    const tourBoxes = dialog.querySelectorAll('.oqs-export-tour-check');

    selectAllBox?.addEventListener('change', () => {
        tourBoxes.forEach((cb) => {
            cb.checked = selectAllBox.checked;
        });
    });

    // Keep select-all in sync when individual boxes change
    tourBoxes.forEach((cb) => {
        cb.addEventListener('change', () => {
            const allChecked = [...tourBoxes].every((c) => c.checked);
            if (selectAllBox) selectAllBox.checked = allChecked;
        });
    });

    dialog.querySelector('.onboard-qs-export-dialog__confirm')?.addEventListener('click', () => {
        const selectedIds = [...tourBoxes]
            .filter((cb) => cb.checked)
            .map((cb) => cb.dataset.tourId);
        if (selectedIds.length === 0) {
            alert('Please select at least one tour to export.');
            return;
        }
        const includeTheme = dialog.querySelector('.oqs-export-theme-check')?.checked ?? false;

        const exportLayout = {
            tours,
            theme: layout.theme || {},
            widget: layout.widget || {},
        };
        exportToursAndTheme(exportLayout, { tourIds: selectedIds, includeTheme });
        closeDialog();
    });

    dialog.querySelector('.onboard-qs-export-dialog__cancel')?.addEventListener('click', () => {
        closeDialog();
    });
}

/**
 * Escape HTML entities for safe rendering.
 *
 * @param {string} str - Raw string to escape.
 * @returns {string} HTML-escaped string.
 */
function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

/**
 * Escape string for use in HTML attributes.
 *
 * @param {string} str - Raw string to escape.
 * @returns {string} Attribute-safe escaped string.
 */
function escapeAttr(str) {
    if (!str) return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}
