import { driver } from 'driver.js';
import logger from '../util/logger';
import { markdownToHtml, stripHtml } from '../util/markdown';
import { getObjectSelectorSync, detectPlatformType, getPlatformAdapter } from '../platform/index';
import { markTourSeen } from './tour-storage';
import { popoverThemeClass } from '../theme/resolve';
import { seenScopeId } from './seen-scope';
import { isVisible } from '../util/visibility';
import { getTabInfo, ensureTabVisibleSync, ensureTabVisible } from '../util/tab-switcher';
import { extensionState } from '../util/extension-state';
import { getDialogSize } from '../util/dialog-size';
import { defaultTexts } from '../util/default-texts';
import { isValidCssSelector } from '../util/css-selector';
import { runStepActions, stepActions, waitsForRedraw } from './step-actions';
import { openTourState } from './tour-state';
import { createUndoLog } from './undo-log';
import { waitForRedraw, waitForTarget } from './wait-for-redraw';
import { keepsChanges } from './when-tour-ends';
import { withTimeout } from './with-timeout';

/**
 * Tour runner — builds driver.js step configurations from the extension
 * layout and manages tour execution.
 */

/**
 * Clamp a custom dialog dimension to a safe integer pixel value.
 *
 * @param {number|string} value - Candidate pixel value.
 * @param {number} fallback - Default if value is invalid.
 * @param {number} min - Minimum allowed value.
 * @param {number} max - Maximum allowed value.
 * @returns {number} Sanitized pixel value.
 */
function clampDialogDimension(value, fallback, min, max) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.min(max, Math.max(min, Math.round(numeric)));
}

/**
 * Build dialog size settings for a step popover.
 *
 * Every popover gets an `onPopoverRender`, because driver.js shows each
 * popover with an inline `display: block`. The flex layout that keeps a
 * tall popover inside the window (see `.driver-popover.onboard-qs-popover`
 * in style.css) can only replace it inline.
 *
 * @param {object} step - Step configuration from tour config.
 * @param {string} [themeClass] - The class of the Onboard.qs object's theme, from popoverThemeClass().
 * @returns {{popoverClass: string, onPopoverRender: (popover: {wrapper?: HTMLElement}) => void}} Popover size settings.
 */
function getStepDialogSettings(step, themeClass = '') {
    const size = getDialogSize(step);
    const custom =
        size === 'custom'
            ? {
                  width: clampDialogDimension(step.customDialogWidth, 500, 200, 1200),
                  height: clampDialogDimension(step.customDialogHeight, 350, 100, 900),
              }
            : null;
    return {
        popoverClass: ['onboard-qs-popover', themeClass, `onboard-qs-dialog-${size}`]
            .filter(Boolean)
            .join(' '),
        /**
         * Lay out the rendered driver.js popover and apply a custom size.
         *
         * @param {{wrapper?: HTMLElement}} popover - The rendered popover object.
         */
        onPopoverRender: (popover) => {
            if (!popover?.wrapper) return;
            popover.wrapper.style.display = 'flex';
            if (custom) {
                // Capped at the window, as the presets are: a minimum height
                // or a width bigger than the window would push the buttons
                // out of view again
                popover.wrapper.style.width = `${custom.width}px`;
                popover.wrapper.style.maxWidth = `min(${custom.width}px, var(--oqs-popover-max-width))`;
                popover.wrapper.style.minHeight = `min(${custom.height}px, var(--oqs-popover-max-height))`;
            }
        },
    };
}

/**
 * Warn that a step's selector can't be parsed. A tour that updates its
 * expressions builds its steps again at every move, so runTour() passes one
 * set for the whole run, and each selector is reported once per run.
 *
 * @param {string} selector - The invalid selector.
 * @param {Set<string>} [reported] - Selectors already reported in this run.
 */
function reportInvalidSelector(selector, reported) {
    if (reported?.has(selector)) return;
    reported?.add(selector);
    logger.warn(
        `"${selector}" is not a valid CSS selector, so its step is shown as a dialog without a target`
    );
}

/**
 * Read a number setting and keep it within a range. A missing or non-numeric
 * value, such as a formula that evaluates to text, gives the fallback.
 *
 * @param {number|string|null|undefined} value - Candidate value.
 * @param {number} fallback - Default if value is missing or not a number.
 * @param {number} min - Smallest value allowed.
 * @param {number} [max] - Largest value allowed.
 * @returns {number} The value as a number, within the range.
 */
function numberInRange(value, fallback, min, max = Infinity) {
    return Math.min(max, Math.max(min, numberOr(value, fallback)));
}

/**
 * Build driver.js steps from a tour configuration.
 *
 * @param {object} tourConfig - A single tour from the layout's tours array.
 * @param {string} platformType - 'client-managed' or 'cloud'
 * @param {string} [codePath] - Code-path name for selector lookup (e.g. 'default').
 * @param {object} [options] - Additional options.
 * @param {string} [options.allowedUriPatterns] - Comma-separated URL prefixes for media sources.
 * @param {string} [options.themeClass] - The class of the Onboard.qs object's theme.
 * @param {Set<string>} [options.reportedSelectors] - Invalid selectors already reported in this
 *   tour run, so each is reported once per run.
 * @returns {Array<object>} Array of driver.js DriveStep objects.
 */
export function buildDriverSteps(tourConfig, platformType, codePath, options) {
    if (!tourConfig.steps || !Array.isArray(tourConfig.steps)) {
        return [];
    }

    return (
        tourConfig.steps
            // Keep each step's position in the tour, which stays the same when
            // steps around it are shown or hidden. Steps have no ID.
            .map((step, configIndex) => ({ step, configIndex }))
            .filter(({ step }) => isVisible(step.showCondition))
            .filter(({ step }) => {
                if (step.selectorType === 'none') return true;
                if (step.selectorType === 'css' && step.customCssSelector) return true;
                if (step.targetObjectId) return true;
                return false;
            })
            /**
             * Transform a step configuration into a driver.js DriveStep object.
             *
             * @param {object} item - A step and its position in the tour.
             * @param {object} item.step - Step configuration from tour config.
             * @param {number} item.configIndex - The step's index in tourConfig.steps.
             * @returns {object} A driver.js DriveStep object.
             */
            .map(({ step, configIndex }) => {
                const { popoverClass, onPopoverRender } = getStepDialogSettings(
                    step,
                    options?.themeClass
                );
                // Standalone dialog — no element, driver.js shows a centered modal
                if (step.selectorType === 'none') {
                    const popoverConfig = {
                        title: stripHtml(step.popoverTitle || ''),
                        description: markdownToHtml(step.popoverDescription || '', options),
                        side: step.popoverSide || 'bottom',
                        align: step.popoverAlign || 'center',
                        popoverClass,
                        onPopoverRender,
                    };
                    return { popover: popoverConfig, _configIndex: configIndex };
                }

                const cssSelector =
                    step.selectorType === 'css' && step.customCssSelector
                        ? step.customCssSelector
                        : getObjectSelectorSync(platformType, step.targetObjectId, codePath);

                // A selector the browser can't parse matches nothing, so the
                // step shows as a dialog without a target, as for a missing
                // element. querySelector() would throw instead, which stops
                // the tour at the step before this one.
                const selectorUsable = isValidCssSelector(cssSelector);
                if (!selectorUsable) reportInvalidSelector(cssSelector, options?.reportedSelectors);

                // For objects inside tab containers, we need to switch to
                // the correct tab before the element can be found in the DOM.
                // The sync variant clicks the tab immediately; if Qlik renders
                // the child synchronously, querySelector will find it.
                const objectId = step.selectorType !== 'css' ? step.targetObjectId : null;

                return {
                    // Use a function for lazy evaluation — the Qlik object DOM
                    // element may not exist yet when steps are configured
                    /**
                     * Lazily resolve the DOM element for this step.
                     * If the object is inside a tab container, switch to the
                     * correct tab first (synchronous click).
                     *
                     * Tab info is checked at call time (not when steps are
                     * built) so that late-arriving tabContainerMap data is
                     * still picked up.
                     *
                     * @returns {Element|null} The matching DOM element, or null.
                     */
                    element: () => {
                        if (!selectorUsable) return null;
                        if (objectId && getTabInfo(objectId)) {
                            ensureTabVisibleSync(objectId, platformType, codePath);
                        }
                        return document.querySelector(cssSelector);
                    },
                    popover: {
                        title: stripHtml(step.popoverTitle || ''),
                        description: markdownToHtml(step.popoverDescription || '', options),
                        side: step.popoverSide || 'bottom',
                        align: step.popoverAlign || 'center',
                        popoverClass,
                        onPopoverRender,
                    },
                    disableActiveInteraction: step.disableInteraction !== false,
                    // Custom metadata — used by onNextClick/onPrevClick to
                    // pre-switch tabs before the step transition, and to find
                    // the step to move to when the steps are built again.
                    _targetObjectId: objectId,
                    _cssSelector: cssSelector,
                    _configIndex: configIndex,
                };
            })
    );
}

/**
 * Validate a CSS color string. Returns the value if it matches a known
 * pattern (hex, rgb/rgba, hsl/hsla, named colors), otherwise returns the
 * default.
 *
 * @param {string} value - Candidate color value.
 * @param {string} fallback - Default color.
 * @returns {string} Safe color string.
 */
function safeCssColor(value, fallback) {
    if (!value || typeof value !== 'string') return fallback;
    // Accept hex, rgb(), rgba(), hsl(), hsla(), and simple named colors
    const cleaned = value.trim();
    if (
        /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(cleaned) ||
        /^(?:rgb|rgba|hsl|hsla)\([^)]+\)$/i.test(cleaned) ||
        /^[a-z]{3,20}$/i.test(cleaned)
    ) {
        return cleaned;
    }
    return fallback;
}

/**
 * Read a numeric setting, keeping 0 and falling back only when the value is
 * missing or not a number.
 *
 * @param {number|string|null|undefined} value - Candidate value.
 * @param {number} fallback - Default if value is missing or not a number.
 * @returns {number} The value as a number, or the fallback.
 */
function numberOr(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
}

/**
 * The buttons driver.js shows on a tour's popovers. A tour with one step to
 * show leaves out Previous: there is no step to go back to, and the disabled
 * button next to Done is clutter. Only the steps the show conditions leave
 * are counted.
 *
 * @param {Array<object>} steps - driver.js steps.
 * @returns {Array<string>} driver.js showButtons setting.
 */
function tourButtons(steps) {
    return steps.length > 1 ? ['next', 'previous', 'close'] : ['next', 'close'];
}

/**
 * Build the driver.js button labels and progress text for a tour.
 *
 * A text the tour has none of comes in the Sense UI language (#382).
 *
 * @param {object} tourConfig - Tour configuration from layout.
 *
 * @returns {{progressText: string, nextBtnText: string, prevBtnText: string, doneBtnText: string}} driver.js text settings.
 */
function getTourTexts(tourConfig) {
    const texts = defaultTexts();
    return {
        progressText: stripHtml(tourConfig.progressText || texts.progress),
        nextBtnText: stripHtml(tourConfig.nextBtnText || texts.next),
        prevBtnText: stripHtml(tourConfig.prevBtnText || texts.previous),
        doneBtnText: stripHtml(tourConfig.doneBtnText || texts.done),
    };
}

/**
 * Everything driver.js shows in a step's popover, to tell whether showing
 * the step again would change anything.
 *
 * @param {Array<object>} steps - driver.js steps.
 * @param {number} index - Index of the step shown.
 * @param {object} config - driver.js configuration.
 * @returns {string} The popover's content, as a comparable string.
 */
function popoverContent(steps, index, config) {
    const popover = steps[index]?.popover || {};
    return JSON.stringify([
        popover.title,
        popover.description,
        index,
        steps.length,
        config.progressText,
        config.nextBtnText,
        config.prevBtnText,
        config.doneBtnText,
    ]);
}

/**
 * How long a move waits for the layout of the tour's object before going
 * ahead with the steps the tour already has.
 *
 * @type {number}
 */
const LAYOUT_TIMEOUT_MS = 5000;

/**
 * Read a running tour again from the current layout of the object it
 * belongs to. The engine evaluates the layout's expressions with the
 * selections in place now.
 *
 * @param {() => Promise<object>} getLayout - Gets the layout of the tour's object.
 * @param {object} tourConfig - The tour as it was when it started.
 *
 * @returns {Promise<object|null>} The tour as it evaluates now, or null if it can't be read in time.
 */
async function readCurrentTour(getLayout, tourConfig) {
    try {
        const layout = await withTimeout(getLayout, LAYOUT_TIMEOUT_MS);
        const tour = (layout?.tours || []).find((t) => t.tourId === tourConfig.tourId);
        if (tour) return tour;
        logger.debug(`Tour "${tourConfig.tourName}" is no longer in its object's layout`);
    } catch (err) {
        logger.warn(`Could not read the layout of tour "${tourConfig.tourName}":`, err);
    }
    return null;
}

/**
 * The driver.js instance made last, until it ends. driver.js keeps one
 * configuration and state for all its instances, so only one can be in use.
 *
 * @type {object|null}
 */
let currentDriver = null;

/**
 * Create a driver.js instance that tells its caller when it ends, once,
 * whichever way it ends.
 *
 * The instance before it is ended first. Otherwise either could close the
 * other on screen, and only one of them would be told.
 *
 * driver.js's own onDestroyed can't be used for that: it is left out until the
 * first step's animation is done, 0.4 s after its popover appears (#408, #409).
 * onDestroyStarted is called from the start, but only for the user's ways of
 * ending it. So it is sent on to the instance's destroy(), which this replaces.
 *
 * @param {object} config - driver.js configuration, without onDestroyStarted.
 * @param {() => void} onEnd - Called right after driver.js has cleaned up.
 *
 * @returns {object} The driver.js instance.
 */
function createDriver(config, onEnd) {
    if (currentDriver) abandonDriver(currentDriver);
    const driverObj = driver({
        ...config,
        /**
         * End it when the user closes it, or moves past either end. With this
         * callback, driver.js leaves that to it.
         */
        onDestroyStarted: () => {
            driverObj.destroy();
        },
    });
    const { destroy } = driverObj;
    let ended = false;
    /**
     * End it. A second call does nothing: driver.js keeps one state for all
     * its instances, so it would close what has been started since.
     */
    driverObj.destroy = () => {
        if (ended) return;
        ended = true;
        currentDriver = null;
        try {
            destroy();
        } finally {
            onEnd();
        }
    };
    currentDriver = driverObj;
    return driverObj;
}

/**
 * End a driver.js instance, and undo what driver.js did to the page, also
 * when it failed half way through showing a step. driver.js puts
 * `driver-active` on `<body>` before it shows the first step, and its
 * `.driver-active *` rule keeps every click from reaching the sheet for as
 * long as the class is there.
 *
 * @param {object} driverObj - The instance, from createDriver().
 */
function abandonDriver(driverObj) {
    try {
        driverObj.destroy();
    } catch {
        // The classes driver.js added are removed below either way
    }
    if (typeof document !== 'undefined' && document.body) {
        document.body.classList.remove('driver-active', 'driver-fade', 'driver-simple');
    }
}

/**
 * The driver.js instance of the last tour started by runTour().
 * driver.js keeps its configuration and state at module level, so starting
 * a second tour replaces the running one instead of running alongside it.
 *
 * @type {object|null}
 */
let activeTour = null;

/**
 * The sheet that activeTour was started on.
 *
 * @type {string|null}
 */
let activeTourSheetId = null;

/**
 * Passes new layouts of the object activeTour belongs to on to that tour,
 * when it updates its expressions at each step.
 *
 * @type {{objectId: string, refresh: (layout: object) => void}|null}
 */
let activeTourRefresh = null;

/**
 * The step preview that is open in the tour editor, also while its actions
 * run or its tab opens, and the sheet it is on. No tour starts meanwhile.
 *
 * @type {{sheetId: string|null, close: () => void}|null}
 */
let openedPreview = null;

/**
 * Held by a tour while its first step is published or its actions run, before
 * driver.js shows anything. Without it, a second tour could start in the
 * meantime, and the first would go on setting variables for a tour that is
 * never shown.
 *
 * Each start makes an object of its own and gives up once this is no longer
 * that object, so an old start can neither act nor release a newer claim.
 * `putBack` undoes what the start has changed so far.
 *
 * @type {{sheetId: string|null, putBack: () => void}|null}
 */
let startClaim = null;

/**
 * Give up the start under way, if there is one: the actions it has left are
 * not run, the tour is not shown, and what it changed is put back at once,
 * whatever the tour's "When the tour ends" says. Nobody has seen that tour.
 */
function giveUpStart() {
    const claim = startClaim;
    startClaim = null;
    claim?.putBack();
}

/**
 * Whether the sheet a tour belongs to is still the one on screen.
 *
 * @param {string|null|undefined} sheetId - The tour's sheet.
 *
 * @returns {boolean} False only for a tour with a sheet that is no longer open.
 */
function isSheetOpen(sheetId) {
    return !sheetId || getPlatformAdapter().getCurrentSheetId() === sheetId;
}

/**
 * Whether something else is on screen or about to be: a tour started by
 * runTour(), also while it runs its first step's actions, or a step preview.
 * A start or preview whose sheet has been left doesn't count, and is ended
 * here: what it changed has to be put back before another tour notes what
 * the app looks like.
 *
 * @param {object} tourConfig - The tour about to be started, for the log message.
 *
 * @returns {boolean} True, after logging why the tour is not started, if there is something else.
 */
function somethingElseOpen(tourConfig) {
    if (startClaim && !isSheetOpen(startClaim.sheetId)) giveUpStart();
    if (openedPreview && !isSheetOpen(openedPreview.sheetId)) openedPreview.close();
    let reason = '';
    if (openedPreview) reason = 'a step preview is open';
    else if (startClaim || activeTour?.isActive()) reason = 'another tour is running';
    if (!reason) return false;
    logger.info(`Not starting tour "${tourConfig.tourName}": ${reason}`);
    return true;
}

/**
 * Whether a tour can start now. Used before a tour's first actions and again
 * right before it is shown, because the awaits in between can take a while.
 *
 * @param {object} tourConfig - The tour about to be started.
 * @param {string} [sheetId] - Sheet the tour belongs to.
 *
 * @returns {boolean} False, after logging why, if the tour is not to be started.
 */
function canStart(tourConfig, sheetId) {
    if (somethingElseOpen(tourConfig)) return false;
    if (isSheetOpen(sheetId)) return true;
    logger.info(`Not starting tour "${tourConfig.tourName}": its sheet is no longer open`);
    return false;
}

/**
 * Whether a step's target is inside a tab container, whose tab has to be
 * open for the target to exist.
 *
 * @param {object} driverStep - A step from buildDriverSteps().
 *
 * @returns {boolean} True if the step may need a tab switch.
 */
function isInTab(driverStep) {
    return Boolean(driverStep._targetObjectId && getTabInfo(driverStep._targetObjectId));
}

/**
 * Create and run a tour, unless another tour is running.
 *
 * @param {object} tourConfig - Tour configuration from layout.
 * @param {object} [options] - Additional options.
 * @param {string} [options.platformType] - Platform type.
 * @param {string} [options.senseVersion] - Sense version (informational, unused).
 * @param {string} [options.codePath] - Code-path name for selector lookup.
 * @param {string} [options.appId] - App ID for localStorage tracking.
 * @param {string} [options.sheetId] - Sheet the tour belongs to. Also used for localStorage tracking.
 * @param {string} [options.allowedUriPatterns] - Comma-separated URL prefixes for media sources.
 * @param {string} [options.objectId] - ID of the Onboard.qs object the tour belongs to. Without
 *   it the tour's dialogs get no theme, only style.css's fallbacks.
 * @param {() => Promise<object>} [options.getLayout] - Gets the current layout of that object.
 *   Needed, with objectId, for the tour's "Update expressions at each step" setting.
 * @param {(tourConfig: object) => void} [options.onComplete] - Called once when the tour ends,
 *   whichever way. Not called for a tour that is not shown.
 *
 * @returns {Promise<object|null>} Promise resolving to the driver.js instance, or null if no tour is shown.
 */
export async function runTour(tourConfig, options = {}) {
    const {
        platformType = detectPlatformType(),
        senseVersion: _senseVersion,
        codePath = 'default',
        appId,
        sheetId,
        allowedUriPatterns,
        objectId,
        getLayout,
        onComplete,
    } = options;

    if (somethingElseOpen(tourConfig)) return null;

    // The app the tour's actions change. Read once, now: extensionState holds
    // that of the object rendered last, which in a mashup can become another
    // app's while the tour runs
    const { app } = extensionState;

    // Ensure tab-container metadata is fully built before we create
    // driver.js steps — auto-start tours may fire before the async
    // Engine calls in buildTabContainerMap() have finished.
    if (extensionState.tabContainerMapReady) {
        await extensionState.tabContainerMapReady;
    }

    // The object's theme, which its own style element scopes to this class (#319)
    const themeClass = objectId ? popoverThemeClass(objectId) : '';
    if (!objectId) {
        logger.debug(
            `Tour "${tourConfig.tourName}" started without an object ID: its dialogs get no theme, only style.css's fallbacks`
        );
    }

    // Invalid selectors reported in this run, which builds its steps again at
    // each move when its expressions are evaluated again
    const reportedSelectors = new Set();

    // What the tour's actions change in the app, and the positions of the
    // steps whose changes are in effect: their actions have run, and Previous
    // has not undone them
    const undoLog = createUndoLog(`Tour "${tourConfig.tourName}"`);
    const inEffect = new Set();

    /**
     * Build driver.js steps from this tour, as it evaluates now or did before.
     *
     * A step whose changes are in effect stays in the tour, whatever its show
     * condition says now. Its own actions can have hidden it, and Previous
     * must not go past it: it would leave those changes behind.
     *
     * @param {object} tour - The tour.
     * @param {number} [alsoVisible] - Position of another step to keep in it.
     *
     * @returns {Array<object>} driver.js steps.
     */
    const buildSteps = (tour, alsoVisible = -1) => {
        /**
         * Whether a step is in the tour without its show condition being asked.
         *
         * @param {number} i - The step's position in the tour.
         *
         * @returns {boolean} True if it is.
         */
        const stays = (i) => i === alsoVisible || inEffect.has(i);
        const steps = Array.isArray(tour.steps)
            ? tour.steps.map((step, i) => (stays(i) ? { ...step, showCondition: undefined } : step))
            : [];
        return buildDriverSteps({ ...tour, steps }, platformType, codePath, {
            allowedUriPatterns,
            reportedSelectors,
            themeClass,
        });
    };

    // Both are replaced at each move when the tour's expressions are
    // evaluated again, and always together
    let shownTour = tourConfig;
    let steps = buildSteps(tourConfig);

    if (steps.length === 0) {
        logger.warn('Tour has no valid steps, nothing to show');
        return null;
    }

    const reevaluateEachStep =
        tourConfig.reevaluateEachStep === true &&
        typeof getLayout === 'function' &&
        Boolean(tourConfig.tourId);

    /**
     * Whether this run's tour is still the one driver.js is showing.
     * driver.js keeps one state for all its instances, so after an await
     * isActive() alone can't tell this tour from one started after it
     * was closed.
     *
     * @returns {boolean} True while this tour runs.
     */
    const isRunning = () => activeTour === driverObj && driverObj.isActive();

    /**
     * Give driver.js steps built from the tour as it evaluates now, with its
     * button and progress texts. driver.js reads its steps array each time
     * it shows a step, so the step count, the Done label and the disabled
     * Previous button follow. So does whether Previous shows at all, which
     * depends on the step count. setSteps() would clear the running tour.
     *
     * @param {object} currentTour - The tour as it evaluates now.
     * @param {Array<object>} currentSteps - driver.js steps built from it.
     */
    const useSteps = (currentTour, currentSteps) => {
        shownTour = currentTour;
        steps = currentSteps;
        driverObj.setConfig({
            ...driverObj.getConfig(),
            ...getTourTexts(currentTour),
            showButtons: tourButtons(steps),
            steps,
        });
    };

    // Without the tour's own app, its actions are left out, and that is
    // reported once
    const appUsable = Boolean(app) && (!appId || appId === 'unknown' || app.id === appId);
    let appReported = false;

    // Publishes the step shown in session variables, if the tour's object is
    // set to do that (#365)
    const tourState = appUsable ? openTourState(app, objectId) : null;

    /**
     * Undo what the tour did to the app: put back what its actions changed,
     * and then stop publishing it. An expression that sees no tour running
     * then sees the old values too.
     *
     * @param {boolean} [keepChanges] - Whether what the actions changed stays.
     */
    const leaveApp = (keepChanges = false) => {
        if (!keepChanges) undoLog.putBack();
        tourState?.end();
    };

    /**
     * Publish the step about to be shown.
     *
     * Its place in the tour and the number of steps are those the tour editor
     * shows, whatever the show conditions hide. So they can't be changed by an
     * expression that uses them, and publishing can never set off itself.
     *
     * @param {object} tour - The tour.
     * @param {number} configIndex - The step's index in the tour.
     * @param {() => boolean} isWanted - Whether the step is still to be shown.
     *
     * @returns {Promise<boolean>} True if the sheet can have changed.
     */
    const publishStep = async (tour, configIndex, isWanted) => {
        await tourState.ready();
        if (!isWanted()) return false;
        return tourState.publish({
            index: configIndex + 1,
            count: tour.steps.length,
            id: tour.tourId,
            name: tour.tourName,
        });
    };

    /**
     * Run the actions of a step about to be shown, and note what they change.
     *
     * @param {object} step - Step configuration from the tour.
     * @param {number} configIndex - The step's index in the tour.
     * @param {() => boolean} isWanted - Whether the step is still to be shown.
     *
     * @returns {Promise<boolean>} True if any was carried out, so the sheet can have changed.
     */
    const runActions = async (step, configIndex, isWanted) => {
        if (!appUsable) {
            if (!appReported) {
                logger.warn(
                    `Tour "${tourConfig.tourName}" runs without its step actions: its app is not available`
                );
            }
            appReported = true;
            return false;
        }
        inEffect.add(configIndex);
        return runStepActions(step, {
            app,
            isWanted,
            label: `Tour "${tourConfig.tourName}", step ${configIndex + 1}`,
            /**
             * Note a change the step is about to make.
             *
             * @param {import('./undo-log').Change} change - The change.
             *
             * @returns {() => void} Takes the note back.
             */
            note: (change) => undoLog.note(configIndex, change),
            tourState,
        });
    };

    /**
     * Read the tour again after a step's actions, so the step shows what they
     * changed. The step itself is kept, with its new text, even if its show
     * condition hides it now: the sheet is ready for it, so it is shown.
     *
     * @param {{tour: object, steps: Array<object>, index: number}} plan - The step to show.
     * @param {number} configIndex - The step's index in the tour.
     *
     * @returns {Promise<{tour: object, steps: Array<object>, index: number}>} The same step in the
     *   tour as it evaluates now, or the plan as it was if the tour can't be read.
     */
    const readAfterActions = async (plan, configIndex) => {
        const currentTour = await readCurrentTour(getLayout, tourConfig);
        if (!currentTour) return plan;
        const currentSteps = buildSteps(currentTour, configIndex);
        const index = currentSteps.findIndex((step) => step._configIndex === configIndex);
        return index === -1 ? plan : { tour: currentTour, steps: currentSteps, index };
    };

    /**
     * Get the sheet ready for a step: publish it, run its actions, unless
     * what they did is still in effect, wait until the engine has answered,
     * read the tour again if it updates its expressions at each step, switch
     * to the step's tab, and wait for its object to redraw if the step asks
     * for that, or to appear if it has been published. The tour is then read
     * once more, because either wait can take seconds.
     *
     * @param {{tour: object, steps: Array<object>, index: number}} plan - The step to show, and the
     *   tour and steps it is in.
     * @param {() => boolean} isWanted - Whether the step is still to be shown.
     * @param {object|null} [undone] - The step that Previous leaves, if its changes were put back.
     *   That changes the sheet too, so the wait is also made if this step asks for it.
     *
     * @returns {Promise<{tour: object, steps: Array<object>, index: number}>} The step to show,
     *   with its new text and position.
     */
    const prepareStep = async (plan, isWanted, undone = null) => {
        const configIndex = plan.steps[plan.index]._configIndex;
        const step = plan.tour.steps[configIndex];
        let next = plan;
        const published = tourState ? await publishStep(plan.tour, configIndex, isWanted) : false;
        if (tourState && !isWanted()) return next;
        let ran = false;
        if (stepActions(step).length > 0 && !inEffect.has(configIndex)) {
            ran = await runActions(step, configIndex, isWanted);
            if (!isWanted()) return next;
        }
        if (published) {
            // Everything below reads layouts, which are the old ones until then
            await tourState.answered();
            if (!isWanted()) return next;
        }
        if ((ran || published) && reevaluateEachStep) {
            next = await readAfterActions(plan, configIndex);
            if (!isWanted()) return next;
        }
        const changed = ran || published || undone !== null;

        const target = next.steps[next.index];
        const inTab = isInTab(target);
        if (inTab) {
            await ensureTabVisible(target._targetObjectId, platformType, codePath, {
                changedApp: changed ? app : null,
                isWanted,
            });
        }
        const waits = waitsForRedraw(step, published) || waitsForRedraw(undone);
        if (changed && target._targetObjectId && waits && isWanted()) {
            await waitForRedraw(app, target._targetObjectId, target._cssSelector);
            // A selection can have been made in the meantime, and
            // refreshShownStep() leaves a move under way alone
            if (reevaluateEachStep && isWanted()) next = await readAfterActions(next, configIndex);
        } else if (published && isWanted()) {
            // The switch to a tab has waited for the target already. Either
            // wait can miss a selection too
            if (!inTab) await waitForTarget(target._cssSelector);
            if (reevaluateEachStep && isWanted()) next = await readAfterActions(next, configIndex);
        }
        return next;
    };

    /**
     * Find the step to move to. When the tour's "Update expressions at each
     * step" setting is on, read the tour again first and use the steps built
     * from it, so that the step moved to has text, and is shown or skipped,
     * according to the selections made since the tour started.
     *
     * @param {number} activeIdx - Index of the step being left.
     * @param {number} direction - 1 to move forward, -1 to move back.
     * @param {boolean} undone - Whether the changes of the step being left were put back.
     *
     * @returns {Promise<{tour: object, steps: Array<object>, index: number}|null>} The step to move
     *   to (its index is out of range when the tour ends), and the tour and steps it is in. Null to
     *   stay on the step shown.
     */
    const findTarget = async (activeIdx, direction, undone) => {
        const plan = { tour: shownTour, steps, index: activeIdx + direction };
        // Moving past either end does what the popover offered: "Done" ends
        // the tour, as Previous does on the first step
        if (!reevaluateEachStep || !steps[plan.index]) return plan;

        const currentTour = await readCurrentTour(getLayout, tourConfig);
        // A tour closed meanwhile, or followed by another one, is left alone
        if (!currentTour || !isRunning()) return plan;

        let currentSteps = buildSteps(currentTour);
        const leaving = steps[activeIdx]._configIndex;
        // Steps are in tour order, so the last step before the one being
        // left is at the number of steps before it, minus one
        let currentIdx =
            direction > 0
                ? currentSteps.findIndex((step) => step._configIndex > leaving)
                : currentSteps.filter((step) => step._configIndex < leaving).length - 1;

        if (currentIdx === -1) {
            // No later step is visible now, so Next ends the tour
            if (direction > 0) return { ...plan, index: steps.length };
            // No earlier step is: show the step being left again, with its
            // new text and Previous disabled, unless it's hidden now too.
            // One whose changes were put back has to make them again, so it
            // is shown again either way.
            if (undone) currentSteps = buildSteps(currentTour, leaving);
            currentIdx = currentSteps.findIndex((step) => step._configIndex === leaving);
            if (currentIdx === -1) return null;
        }

        return { tour: currentTour, steps: currentSteps, index: currentIdx };
    };

    /**
     * Show a step, or close the tour if driver.js fails to show it. A throw
     * from moveTo() would leave the tour stuck on the step it was leaving,
     * with Next doing nothing and only an error in the console.
     *
     * @param {number} index - Index of the step to show.
     */
    const showStep = (index) => {
        try {
            driverObj.moveTo(index);
        } catch (err) {
            logger.error(
                `Tour "${tourConfig.tourName}" could not show step ${index + 1}, so it was closed:`,
                err
            );
            abandonDriver(driverObj);
        }
    };

    // Next and Previous wait for the engine, and a second click meanwhile
    // must not move a second time
    let moving = false;

    /**
     * Move to the next or previous step, after getting the sheet ready for
     * it. Replaces driver.js's own moves.
     *
     * Previous first puts back what the step being left changed, so the
     * earlier step is shown with the app as it was. The earlier step's own
     * changes are still in effect, so its actions are not run again. On the
     * first step Previous ends the tour, and nothing is put back here: that
     * is up to the tour's "When the tour ends".
     *
     * @param {number} direction - 1 for Next, -1 for Previous.
     *
     * @returns {Promise<void>} Resolves once the move is made, or given up.
     */
    const move = async (direction) => {
        if (moving) return;
        moving = true;
        const activeIdx = driverObj.getActiveIndex();
        const leaving = steps[activeIdx]?._configIndex;
        let plan = { tour: shownTour, steps, index: activeIdx + direction };
        try {
            let undone = null;
            let allPutBack = true;
            if (direction < 0 && steps[plan.index] && inEffect.delete(leaving)) {
                undone = shownTour.steps[leaving];
                allPutBack = await undoLog.putBack(leaving);
            }
            plan = await findTarget(activeIdx, direction, undone !== null);
            const target = plan?.steps[plan.index];
            if (target && isRunning()) {
                // If something could not be put back, running the step's own
                // actions again gets closest to what the user saw on it
                if (!allPutBack) inEffect.delete(target._configIndex);
                plan = await prepareStep(plan, isRunning, undone);
            }
        } catch (err) {
            // Move with the steps there are, rather than stay stuck on this one
            logger.warn(`Tour "${tourConfig.tourName}": could not prepare the step:`, err);
        } finally {
            moving = false;
        }
        // The user can close the tour, and start another, while the awaits above run
        if (!plan || !isRunning()) return;
        // Past either end, driver.js ends the tour
        if (plan.steps !== steps) useSteps(plan.tour, plan.steps);
        showStep(plan.index);
    };

    /**
     * Take the tour from a new layout of its object while a step is shown,
     * so the open popover follows a selection made during it: its text, the
     * step count and the Next or Done label.
     *
     * @param {object} layout - The object's new layout.
     */
    const refreshShownStep = (layout) => {
        // A move under way reads the layout itself
        if (moving || !isRunning()) return;
        const currentTour = (layout?.tours || []).find((t) => t.tourId === tourConfig.tourId);
        const shownIdx = driverObj.getActiveIndex();
        const shown = steps[shownIdx];
        if (!currentTour || !shown) return;

        const currentSteps = buildSteps(currentTour);
        const currentIdx = currentSteps.findIndex(
            (step) => step._configIndex === shown._configIndex
        );
        // A step the selection has hidden stays on screen until the user moves on
        if (currentIdx === -1) return;

        const before = popoverContent(steps, shownIdx, driverObj.getConfig());
        useSteps(currentTour, currentSteps);
        if (popoverContent(steps, currentIdx, driverObj.getConfig()) !== before) {
            showStep(currentIdx);
        }
    };

    // Get the sheet ready for the first step, before the tour is on screen.
    // Only a step that is published or has actions needs a claim: that changes
    // the app, so no other tour may start meanwhile.
    let first = { tour: tourConfig, steps, index: 0 };
    if (tourState || stepActions(tourConfig.steps[steps[0]._configIndex]).length > 0) {
        if (!canStart(tourConfig, sheetId)) return null;
        const claim = {
            sheetId: sheetId || null,
            /**
             * Undo what the start has done so far.
             */
            putBack: () => {
                leaveApp();
            },
        };
        startClaim = claim;
        /**
         * Whether this start has not been given up, by giveUpStart() or by
         * the user leaving the sheet.
         *
         * @returns {boolean} True while the tour is to be shown.
         */
        const isStarting = () => startClaim === claim && isSheetOpen(sheetId);
        let cancelled;
        try {
            first = await prepareStep(first, isStarting);
        } catch (err) {
            logger.warn(`Tour "${tourConfig.tourName}": could not prepare the step:`, err);
        } finally {
            cancelled = startClaim !== claim;
            if (!cancelled) startClaim = null;
        }
        if (cancelled) {
            logger.info(`Not starting tour "${tourConfig.tourName}": its start was cancelled`);
            return null;
        }
    } else if (isInTab(steps[0])) {
        // The element has to exist when driver.js looks for it
        await ensureTabVisible(steps[0]._targetObjectId, platformType, codePath);
    }
    shownTour = first.tour;
    steps = first.steps;

    // Set when driver.js fails to show the tour, which then doesn't count as seen
    let startFailed = false;

    const driverConfig = {
        steps,
        animate: true,
        smoothScroll: true,
        allowClose: true,
        allowKeyboardControl: tourConfig.allowKeyboard !== false,
        showProgress: tourConfig.showProgress !== false,
        showButtons: tourButtons(steps),
        overlayColor: safeCssColor(tourConfig.overlayColor, 'rgba(0, 0, 0, 0.6)'),
        // A formula can give anything, so these are checked here rather than
        // trusted to the property panel's min and max
        overlayOpacity: numberInRange(tourConfig.overlayOpacity, 60, 0, 100) / 100,
        stagePadding: numberInRange(tourConfig.stagePadding, 8, 0),
        stageRadius: numberInRange(tourConfig.stageRadius, 5, 0),
        popoverClass: ['onboard-qs-popover', themeClass].filter(Boolean).join(' '),
        ...getTourTexts(shownTour),
        /**
         * Move forward. This fires INSTEAD of the default next behavior,
         * so the move to the next step is made by move().
         *
         * @returns {Promise<void>} Resolves once the move is made, or given up.
         */
        onNextClick: () => move(1),
        /**
         * Move back, as onNextClick moves forward.
         *
         * @returns {Promise<void>} Resolves once the move is made, or given up.
         */
        onPrevClick: () => move(-1),
    };

    /**
     * Finish the tour, whichever way it ended: put back what it changed, and
     * remember that the user has seen it. One that driver.js failed to show
     * always puts back, and doesn't count as seen.
     */
    const onEnd = () => {
        // isActive() is true for any driver.js instance, so a step preview
        // started later would pass for this tour
        if (activeTour === driverObj) {
            activeTour = null;
            activeTourSheetId = null;
            activeTourRefresh = null;
        }
        leaveApp(!startFailed && keepsChanges(tourConfig));
        if (startFailed) return;
        logger.info(`Tour "${tourConfig.tourName}" completed/closed`);
        // Mark as seen in localStorage, for this sheet or the whole app
        if (appId && sheetId && tourConfig.tourId) {
            markTourSeen(
                appId,
                seenScopeId(tourConfig, sheetId),
                tourConfig.tourId,
                tourConfig.tourVersion || 1
            );
        }
        if (onComplete) {
            onComplete(tourConfig);
        }
    };

    // The awaits above can take a while on a large sheet. Check again with
    // no await between here and drive(), so two tours started at the same
    // moment can't both run, and a tour isn't shown on a sheet the user
    // moved to in the meantime.
    if (!canStart(tourConfig, sheetId)) {
        leaveApp();
        return null;
    }

    logger.info(`Starting tour "${tourConfig.tourName}" with ${steps.length} steps`);

    const driverObj = createDriver(driverConfig, onEnd);
    activeTour = driverObj;
    activeTourSheetId = sheetId || null;
    activeTourRefresh =
        reevaluateEachStep && objectId ? { objectId, refresh: refreshShownStep } : null;
    try {
        driverObj.drive(first.index);
    } catch (err) {
        startFailed = true;
        logger.error(`Tour "${tourConfig.tourName}" could not be shown:`, err);
        abandonDriver(driverObj);
        return null;
    }
    return driverObj;
}

/**
 * Tell that a step preview opens in the tour editor, before it changes or
 * shows anything. No tour starts until it closes.
 *
 * The preview comes in place of what was there: a tour on screen is closed,
 * and a start under way is given up. Either has to put back what it changed
 * before the preview's actions note what the app looks like.
 *
 * @param {() => void} close - Closes the preview. Called when its sheet has been left.
 *
 * @returns {() => void} To call when the preview closes, whichever way.
 */
export function openPreview(close) {
    if (startClaim) logger.info('Giving up the start of a tour: a step preview opens');
    giveUpStart();
    if (currentDriver) abandonDriver(currentDriver);
    const preview = { sheetId: getPlatformAdapter().getCurrentSheetId(), close };
    openedPreview = preview;
    return () => {
        if (openedPreview === preview) openedPreview = null;
    };
}

/**
 * Highlight a single step for live preview in the editor.
 *
 * If the step can't be shown, the highlight is closed and nothing of it is
 * left on the page. The error is thrown, or logged if the step's tab had to
 * be opened first.
 *
 * @param {object} step - A single step configuration.
 * @param {string} platformType - Platform type.
 * @param {string} [codePath] - Code-path name for selector lookup.
 * @param {string} [ownerId] - ID of the Onboard.qs object, whose theme the preview gets.
 * @param {() => void} [onClosed] - Called once when the highlight is closed, whichever way: by
 *   driver.js, by destroyTour(), or because the step can't be shown. Not called when null is
 *   returned.
 * @returns {object | null} The driver.js instance, or null if element not found.
 */
export function highlightStep(step, platformType, codePath, ownerId, onClosed) {
    const { popoverClass, onPopoverRender } = getStepDialogSettings(
        step,
        ownerId ? popoverThemeClass(ownerId) : ''
    );
    let closed = false;
    /**
     * Create the driver.js instance, and tell the caller when it is closed.
     *
     * @param {object} [config] - driver.js configuration to add to the dialog's.
     *
     * @returns {object} The driver.js instance.
     */
    const createHighlight = (config) =>
        createDriver({ popoverClass, onPopoverRender, ...config }, () => {
            closed = true;
            onClosed?.();
        });
    /**
     * Show the step, or close the highlight if that fails.
     *
     * @param {object} driverObj - The driver.js instance.
     * @param {Element} [element] - The step's target, if it has one.
     */
    const show = (driverObj, element) => {
        try {
            const popover = {
                title: stripHtml(step.popoverTitle || '(No title)'),
                description: markdownToHtml(step.popoverDescription || '(No description)'),
            };
            if (element) {
                popover.side = step.popoverSide || 'bottom';
                popover.align = step.popoverAlign || 'center';
            }
            driverObj.highlight({ element, popover });
        } catch (err) {
            abandonDriver(driverObj);
            throw err;
        }
    };
    // Standalone dialog — no element to highlight
    if (step.selectorType === 'none') {
        const driverObj = createHighlight();
        show(driverObj);
        return driverObj;
    }

    if (!step.targetObjectId && !(step.selectorType === 'css' && step.customCssSelector))
        return null;

    const cssSelector =
        step.selectorType === 'css' && step.customCssSelector
            ? step.customCssSelector
            : getObjectSelectorSync(platformType, step.targetObjectId, codePath);

    // querySelector() would throw on it, and the editor, hidden for the
    // preview, would not come back
    if (!isValidCssSelector(cssSelector)) {
        reportInvalidSelector(cssSelector);
        return null;
    }

    // For objects inside tab containers, switch to the correct tab first
    const objectId = step.selectorType !== 'css' ? step.targetObjectId : null;
    if (objectId && getTabInfo(objectId)) {
        ensureTabVisibleSync(objectId, platformType, codePath);
    }

    const element = document.querySelector(cssSelector);

    if (!element) {
        // If the element is still not found (async tab rendering), try
        // again after a short delay. This handles the case where Qlik
        // renders tab content asynchronously.
        if (objectId && getTabInfo(objectId)) {
            logger.debug(
                `highlightStep: element not found after sync tab switch, ` +
                    `retrying with async wait for ${cssSelector}`
            );
            const driverObj = createHighlight({ stagePadding: 8, stageRadius: 5 });

            // Fire-and-forget: wait for element, then highlight
            ensureTabVisible(objectId, platformType, codePath)
                .then((el) => {
                    // Closed while the tab was opening
                    if (closed) return;
                    if (el) {
                        show(driverObj, el);
                    } else {
                        logger.warn(
                            `highlightStep: element still not found after async tab switch: ${cssSelector}`
                        );
                    }
                })
                .catch((err) => logger.error('Could not preview the step:', err));
            return driverObj;
        }

        logger.warn(`Cannot highlight: element not found for selector ${cssSelector}`);
        return null;
    }

    const driverObj = createHighlight({ stagePadding: 8, stageRadius: 5 });
    show(driverObj, element);
    return driverObj;
}

/**
 * Close a tour or a highlight. One that has already ended is left alone, and
 * a highlight still waiting for its tab to open is never shown.
 *
 * @param {object} driverObj - The driver.js instance from runTour() or highlightStep().
 */
export function destroyTour(driverObj) {
    driverObj?.destroy();
}

/**
 * Give up a start under way on the given sheet: the actions its first step
 * has left are not run, the tour is not shown, and what it changed is put
 * back.
 *
 * @param {string} sheetId - The sheet.
 */
export function cancelStart(sheetId) {
    if (sheetId && startClaim?.sheetId === sheetId) giveUpStart();
}

/**
 * Close the running tour if it was started on the given sheet, and give up a
 * start under way there, so the actions it has left are not run. Either way,
 * what the tour changed is put back, unless it keeps its changes. A step
 * preview on that sheet is closed too.
 *
 * Called once the user has left that sheet. The tour overlay blocks most
 * clicks, but a step can leave a button or link that goes to another sheet
 * clickable, so a tour can still be running when its sheet goes away.
 * Closing it this way counts as closing the tour, for "Show only once" too.
 *
 * @param {string} sheetId - The sheet the user has left.
 */
export function closeTourForSheet(sheetId) {
    cancelStart(sheetId);
    if (sheetId && openedPreview?.sheetId === sheetId) openedPreview.close();
    if (!sheetId || activeTourSheetId !== sheetId || !activeTour?.isActive()) return;
    logger.info(`Closing the running tour: its sheet ${sheetId} is no longer open`);
    destroyTour(activeTour);
}

/**
 * Pass a new layout of an Onboard.qs object to the running tour, if the tour
 * belongs to that object and updates its expressions at each step, so the
 * step on screen follows a selection made while it is shown.
 *
 * @param {object} layout - The object's new layout.
 */
export function refreshRunningTour(layout) {
    if (!activeTourRefresh || activeTourRefresh.objectId !== layout?.qInfo?.qId) return;
    try {
        activeTourRefresh.refresh(layout);
    } catch (err) {
        logger.warn('Could not update the running tour from a new layout:', err);
    }
}
