/**
 * Tab-switcher utility for Onboard.qs.
 *
 * When a tour step targets a Qlik object that lives inside a tab container,
 * the object's DOM element only exists when its tab is active (inactive tab
 * panels are lazy-rendered — completely empty).
 *
 * This module provides helpers to:
 *  1. Check whether an object lives inside a tab container.
 *  2. Programmatically switch to the correct tab.
 *  3. Wait for the child element to appear in the DOM.
 *
 * The metadata map (childObjectId → container/tab info) is maintained in
 * `extensionState.tabContainerMap` and populated during object discovery
 * in getSheetObjects() / getObjectList().
 *
 * @module util/tab-switcher
 */

import logger from './logger';
import { extensionState } from './extension-state';
import { getSelectors } from '../platform/selectors';

/**
 * How long to wait, at most, for a tab container to show the tabs it should
 * after something changed, and for a tab that isn't there yet.
 *
 * @type {number}
 */
const TABS_TIMEOUT_MS = 2000;

/**
 * How often to look at the tab bar while waiting for that, in milliseconds.
 *
 * @type {number}
 */
const TABS_INTERVAL_MS = 20;

/**
 * How long to leave a tab container alone once it has redrawn its tabs.
 *
 * @type {number}
 */
const TABS_MARGIN_MS = 100;

/**
 * How long to wait instead when there is no telling whether the tabs have
 * been redrawn. Sense took 68 to 128 ms to do that on a fast network, and 29
 * to 82 ms to change the icons of hidden tabs in edit mode.
 *
 * @type {number}
 */
const TABS_PAUSE_MS = 200;

/**
 * Wait for a while.
 *
 * @param {number} ms - How long, in milliseconds.
 * @returns {Promise<void>} Resolves after that.
 */
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Get an object's layout. The engine drops a call it is working on when a
 * variable is set or a selection made meanwhile, so one more try.
 *
 * @param {object} app - The Enigma app handle.
 * @param {string} id - The object's ID.
 * @returns {Promise<object>} The layout. Rejects if it can't be read.
 */
function readLayout(app, id) {
    /**
     * Ask the engine for it.
     *
     * @returns {Promise<object>} The layout.
     */
    const read = async () => {
        const objHandle = await app.getObject(id);
        return objHandle.getLayout();
    };
    return read().catch(read);
}

/**
 * The objects that each tab container was in when it was last read, such as a
 * layout container, by the tab container's ID.
 *
 * @type {Map<string, string[]>}
 */
const parentsOf = new Map();

/**
 * Scan sheet objects for tab containers and populate
 * `extensionState.tabContainerMap`.
 *
 * This must be called once during analysis-mode initialization so that
 * the metadata is available before any tour runs (auto-start or manual).
 *
 * @param {object} app - The Enigma app handle.
 * @param {{ getCurrentSheetId: () => string|null }} adapter - Platform adapter.
 * @returns {Promise<void>}
 */
export async function buildTabContainerMap(app, adapter) {
    if (!app || !adapter) return;

    const sheetId = adapter.getCurrentSheetId();
    if (!sheetId) return;

    try {
        const sheetLayout = await readLayout(app, sheetId);
        const sheetObjectIds = (sheetLayout.cells || []).map((c) => c.name);

        // Also include direct children from qChildList (e.g. objects
        // that are not in cells but appear in the sheet child list).
        if (sheetLayout.qChildList?.qItems) {
            for (const item of sheetLayout.qChildList.qItems) {
                if (item.qInfo?.qId && !sheetObjectIds.includes(item.qInfo.qId)) {
                    sheetObjectIds.push(item.qInfo.qId);
                }
            }
        }

        const tabMap = {};
        const read = new Set();
        const unreadable = new Set();

        /**
         * Recursively inspect an object and its children for tab containers.
         *
         * @param {string} id - Qlik object ID to inspect.
         * @param {string[]} [parents] - The objects it is in.
         */
        async function inspectObject(id, parents = []) {
            try {
                const layout = await readLayout(app, id);
                read.add(id);
                if (layout.qInfo?.qType === 'sn-tabbed-container' && layout.qChildList?.qItems) {
                    parentsOf.set(id, parents);
                    layout.qChildList.qItems.forEach((item) => {
                        if (item.qData?.childRefId) {
                            tabMap[item.qInfo.qId] = {
                                containerId: id,
                                tabCId: item.qData.childRefId,
                                tabLabel:
                                    item.qData.title || item.qData.visualization || item.qInfo.qId,
                            };
                        }
                    });
                } else if (layout.qChildList?.qItems) {
                    // Not a tab container but has children (e.g. layout
                    // container) — walk children to find nested tab
                    // containers.
                    for (const child of layout.qChildList.qItems) {
                        if (child.qInfo?.qId) {
                            await inspectObject(child.qInfo.qId, [...parents, id]);
                        }
                    }
                }
            } catch (_) {
                // Skip objects we can't inspect (e.g. missing permissions)
                unreadable.add(id);
            }
        }

        for (const id of sheetObjectIds) {
            await inspectObject(id);
        }

        // This runs again whenever the object's layout changes, also during a
        // tour. A tab container that couldn't be read this time, or that is in
        // an object that couldn't, keeps what an earlier look found
        const kept = Object.entries(extensionState.tabContainerMap).filter(
            ([childId, { containerId }]) =>
                !read.has(childId) &&
                !read.has(containerId) &&
                [containerId, ...(parentsOf.get(containerId) ?? [])].some((id) =>
                    unreadable.has(id)
                )
        );
        extensionState.tabContainerMap = { ...Object.fromEntries(kept), ...tabMap };
        if (Object.keys(tabMap).length > 0) {
            logger.debug(
                'Tab container metadata built for',
                Object.keys(tabMap).length,
                'children'
            );
        }
    } catch (e) {
        logger.warn('buildTabContainerMap: could not scan sheet objects:', e);
    }
}

/**
 * Look up whether an object is inside a tab container.
 *
 * @param {string} objectId - The Qlik object ID.
 * @returns {{ containerId: string, tabCId: string, tabLabel: string } | null}
 *     Tab metadata, or null if the object is not inside a tab container.
 */
export function getTabInfo(objectId) {
    return extensionState.tabContainerMap[objectId] || null;
}

/**
 * Wait for a DOM element matching a CSS selector to appear.
 *
 * @param {string} selector - CSS selector to wait for.
 * @param {number} [timeout] - Maximum wait time in ms (default: 2000).
 * @param {number} [interval] - Polling interval in ms (default: 50).
 * @returns {Promise<Element|null>} The element, or null on timeout.
 */
export function waitForElement(selector, timeout = 2000, interval = 50) {
    return new Promise((resolve) => {
        const el = document.querySelector(selector);
        if (el) {
            resolve(el);
            return;
        }

        const start = Date.now();
        const timer = setInterval(() => {
            const found = document.querySelector(selector);
            if (found) {
                clearInterval(timer);
                resolve(found);
            } else if (Date.now() - start >= timeout) {
                clearInterval(timer);
                logger.warn(`waitForElement: timeout waiting for "${selector}"`);
                resolve(null);
            }
        }, interval);
    });
}

/**
 * Whether a tab is to be shown, by the result of its show condition.
 *
 * @param {number|string|undefined} result - The result, from the container's layout. A condition
 *   gives a number, sometimes as text. Without one it is an empty text, "NaN" or nothing.
 * @returns {boolean|null} Null if there is no condition, or none that gives a number.
 */
function isTabShown(result) {
    // Number('') is 0
    const number = String(result ?? '').trim() === '' ? NaN : Number(result);
    return Number.isNaN(number) ? null : number !== 0;
}

/**
 * Whether a tab container shows the tabs it should, and one of them is open.
 *
 * @param {Array<{selector: string, shown: boolean|null}>} tabs - The container's tabs: the selector
 *   of each one's button, and whether it is to be on the page, or null if that isn't known.
 * @returns {boolean} True if it does.
 */
function areTabsDrawn(tabs) {
    const buttons = tabs.map(({ selector }) => document.querySelector(selector));
    if (tabs.some(({ shown }, i) => shown !== null && shown !== Boolean(buttons[i]))) return false;
    const states = buttons.filter(Boolean).map((button) => {
        const tab = button.closest('[role="tab"]') ?? button.querySelector('[role="tab"]');
        return tab?.getAttribute('aria-selected') ?? null;
    });
    // For a moment after the open tab went, none is open
    return states.includes('true') || (states.length > 0 && states.every((s) => s === null));
}

/**
 * Wait until a tab container has caught up with a change in the app.
 *
 * A variable that was set just now can show or hide a tab that has a show
 * condition. Sense redraws the tab bar some time later, and opens the first
 * tab if the open one is gone. A click on a tab before that is lost, and can
 * leave the container in a state where its tabs don't react to clicks at all.
 *
 * To be called when the engine has answered the change. Until then the Sense
 * client can give the container's layout from a copy of its own, with the
 * conditions' old results, and the tab bar matches those.
 *
 * If the tab bar matches the layout already, and is the same as before the
 * layout was asked for, there is nothing to wait for. If it changed meanwhile,
 * Sense was the faster one, and has only just redrawn it. If the layout can't
 * be read, or the container is set to show its tabs in another way than as
 * buttons, a short pause has to do.
 *
 * So it does while the sheet is edited. Sense then also shows the tabs that
 * their condition hides, with an eye icon, so the buttons on the page say
 * nothing about the conditions. A click is still lost until Sense has changed
 * the icons, for which it needs the layout as well. So the pause comes after
 * that.
 *
 * @param {object} app - The Enigma app handle.
 * @param {string} containerId - The tab container's object ID.
 * @param {{tabButton: (tabCId: string) => string, objectById: (objectId: string) => string}} selectors -
 *   The platform's selectors.
 * @param {() => boolean} isWanted - Whether anyone is still waiting for this.
 * @param {boolean} isEditing - Whether the sheet is being edited.
 * @returns {Promise<void>} Resolves when the container is ready for a click, or the time is up.
 *   Never rejects.
 */
async function waitForTabs(app, containerId, selectors, isWanted, isEditing) {
    const deadline = Date.now() + TABS_TIMEOUT_MS;
    const children = Object.entries(extensionState.tabContainerMap).filter(
        ([, tab]) => tab.containerId === containerId
    );
    /**
     * Find the buttons of the container's tabs.
     *
     * @returns {Array<Element|null>} One for each tab, null for a tab that isn't on the page.
     */
    const findButtons = () =>
        children.map(([, { tabCId }]) => document.querySelector(selectors.tabButton(tabCId)));
    /**
     * Whether the chart of an open tab is on the page. If no tab has a button
     * then, the container shows its tabs without them. If there is no chart
     * either, the tabs can all have been hidden, and the buttons are yet to come.
     *
     * @returns {boolean} True if one is.
     */
    const isAnyOpen = () =>
        children.some(([childId]) => document.querySelector(selectors.objectById(childId)));
    const before = findButtons();
    const layout = await Promise.race([
        readLayout(app, containerId).catch(() => null),
        pause(TABS_TIMEOUT_MS),
    ]);
    /**
     * Wait for a fixed time, or until the time is up.
     *
     * @returns {Promise<void>} Resolves after that.
     */
    const shortPause = () => pause(Math.min(TABS_PAUSE_MS, Math.max(0, deadline - Date.now())));
    if (isEditing) {
        await shortPause();
        return;
    }
    const objects = Array.isArray(layout?.objects) ? layout.objects : [];
    const tabs = objects.map(({ childRefId, condition }) => ({
        selector: selectors.tabButton(childRefId),
        shown: isTabShown(condition),
    }));
    if (areTabsDrawn(tabs)) {
        const isRedrawn = findButtons().some((button, i) => button !== before[i]);
        if (isRedrawn) await pause(TABS_MARGIN_MS);
        return;
    }
    if (tabs.length === 0) {
        await shortPause();
        return;
    }
    while (isWanted() && Date.now() < deadline) {
        const hasButtons = tabs.some(({ selector }) => document.querySelector(selector));
        if (!hasButtons && isAnyOpen()) {
            await shortPause();
            return;
        }
        await pause(TABS_INTERVAL_MS);
        if (areTabsDrawn(tabs)) {
            await pause(TABS_MARGIN_MS);
            return;
        }
    }
}

/**
 * Ensure that the tab containing a child object is active so the
 * object's DOM element exists and is visible.
 *
 * If the object is not inside a tab container, this is a no-op.
 * If the correct tab is already active, this is a no-op.
 *
 * @param {string} objectId - The Qlik child object ID.
 * @param {string} platformType - 'client-managed' or 'cloud'.
 * @param {string} [codePath] - Code-path name for selector lookup (default: 'default').
 * @param {object} [options] - Options.
 * @param {object|null} [options.changedApp] - The Enigma app handle, if something in the app was
 *     changed just now, and the engine has answered that. It can show or hide tabs with a show
 *     condition, so the container is first given time to redraw them, and a tab whose button isn't
 *     on the page yet is waited for.
 * @param {() => boolean} [options.isWanted] - Whether the tab is still to be opened after that wait.
 * @param {boolean} [options.isEditing] - Whether the sheet is being edited. When left out, as the
 *     Onboard.qs object that was rendered last says.
 * @returns {Promise<Element|null>} The child object's DOM element after
 *     the tab switch (or null if not found / not in a tab container).
 */
export async function ensureTabVisible(
    objectId,
    platformType,
    codePath = 'default',
    { changedApp = null, isWanted = () => true, isEditing = extensionState.isEditMode } = {}
) {
    const tabInfo = getTabInfo(objectId);
    if (!tabInfo) {
        // Not inside a tab container — nothing to do
        return null;
    }

    const selectors = getSelectors(platformType, codePath);

    const deadline = Date.now() + TABS_TIMEOUT_MS;
    if (changedApp) {
        await waitForTabs(changedApp, tabInfo.containerId, selectors, isWanted, isEditing);
        if (!isWanted()) return null;
    }

    // Check whether the child element already exists in the DOM
    // (its tab may already be active)
    const objectSelector = selectors.objectById(objectId);
    const existing = document.querySelector(objectSelector);
    if (existing) {
        return existing;
    }

    // Find and click the tab button
    // TODO: Cloud — if Cloud uses a different tab switching mechanism, add platform branch here
    const tabButtonSelector = selectors.tabButton(tabInfo.tabCId);
    let tabButton = document.querySelector(tabButtonSelector);
    if (!tabButton && changedApp) {
        tabButton = await waitForElement(tabButtonSelector, Math.max(0, deadline - Date.now()));
        if (!isWanted()) return null;
    }

    if (!tabButton) {
        logger.warn(
            `ensureTabVisible: tab button not found for "${tabInfo.tabCId}" ` +
                `(container ${tabInfo.containerId}). Selector: ${tabButtonSelector}`
        );
        return null;
    }

    logger.debug(
        `ensureTabVisible: switching to tab "${tabInfo.tabLabel}" ` +
            `(cId=${tabInfo.tabCId}) for object ${objectId}`
    );

    tabButton.click();

    // Wait for the child element to appear after the tab switch.
    // Qlik's Angular digest cycle typically renders synchronously, but
    // the nebula/supernova rendering inside the tab panel may be async.
    const element = await waitForElement(objectSelector);

    if (!element) {
        logger.warn(
            `ensureTabVisible: object ${objectId} not found in DOM after ` +
                `switching to tab "${tabInfo.tabLabel}"`
        );
    }

    return element;
}

/**
 * Synchronous variant — clicks the tab and returns immediately.
 * Useful when a synchronous return is required (e.g. inside a
 * driver.js element() function that doesn't support async).
 *
 * @param {string} objectId - The Qlik child object ID.
 * @param {string} platformType - 'client-managed' or 'cloud'.
 * @param {string} [codePath] - Code-path name for selector lookup (default: 'default').
 * @returns {Element|null} The child object's DOM element if already
 *     present, or null (caller should re-query after a short delay).
 */
export function ensureTabVisibleSync(objectId, platformType, codePath = 'default') {
    const tabInfo = getTabInfo(objectId);
    if (!tabInfo) return null;

    const selectors = getSelectors(platformType, codePath);
    const objectSelector = selectors.objectById(objectId);

    // Already visible?
    const existing = document.querySelector(objectSelector);
    if (existing) return existing;

    // Click the tab
    const tabButtonSelector = selectors.tabButton(tabInfo.tabCId);
    const tabButton = document.querySelector(tabButtonSelector);
    if (tabButton) {
        tabButton.click();
    }

    // Re-query — may or may not be there yet (sync render)
    return document.querySelector(objectSelector);
}
