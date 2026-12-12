/**
 * Where a tour's "seen" flag applies: to the sheet the tour was seen on,
 * or to the whole app (#374).
 *
 * The flag is stored per sheet unless the tour's `seenScope` is 'app'. A
 * tour saved before the setting existed, or with any other value, is
 * remembered per sheet, as before.
 */

/** The value of a tour's `seenScope` that remembers "seen" for the whole app. */
export const SEEN_SCOPE_APP = 'app';

/**
 * The place a tour's "seen" flag is stored for, which takes the place of the
 * sheet ID in its localStorage key. Sheet IDs are GUIDs, so 'app' can't
 * clash with one.
 *
 * @param {object} tour - Tour configuration.
 * @param {string} sheetId - The sheet the tour runs on.
 * @returns {string} 'app' for a tour remembered for the whole app, otherwise the sheet ID.
 */
export function seenScopeId(tour, sheetId) {
    return tour?.seenScope === SEEN_SCOPE_APP ? SEEN_SCOPE_APP : sheetId;
}

/**
 * Whether "Remember 'seen' for" applies to a tour, and so is shown in both
 * editors: only a tour that starts by itself and is shown once per user
 * checks its "seen" flag. A tour saved without Show only once has it on (#332).
 *
 * @param {object} tour - Tour configuration, or a property panel data row.
 * @returns {boolean} True if the setting applies.
 */
export function seenScopeApplies(tour) {
    return tour?.autoStart === true && tour?.showOnce !== false;
}

/** The choices for "Remember 'seen' for", in both editors. */
export const SEEN_SCOPE_OPTIONS = [
    { value: 'sheet', label: 'This sheet' },
    { value: SEEN_SCOPE_APP, label: 'The whole app' },
];

/** Help text for "Remember 'seen' for", in both editors. */
export const SEEN_SCOPE_HELP =
    'This sheet: a user who has seen the tour on one sheet sees it again on another. ' +
    'The whole app: once a user has seen the tour on any sheet, it stays away on all of them until the tour version changes. ' +
    'The tour must be the same one on every sheet: linked copies of one master visualization, or objects copied from each other. ' +
    'A tour created again on another sheet is a different tour. ' +
    'Changing this setting can show the tour again to users who have already seen it: switching to the whole app shows it once more, and switching back to this sheet shows it once on each sheet.';
