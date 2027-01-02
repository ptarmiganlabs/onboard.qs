/**
 * The tour setting "When the tour ends": whether the changes a tour's step
 * actions made in the app are put back (#364).
 *
 * They are, unless the tour's `whenTourEnds` is 'keep'. So a tour saved
 * without the setting, or with a value this version doesn't know, puts them
 * back.
 */

import { stepActions } from './step-actions';

/** The value of a tour's `whenTourEnds` that puts everything back. */
export const PUT_BACK = 'restore';

/** The value of a tour's `whenTourEnds` that leaves the app as the tour made it. */
export const KEEP_CHANGES = 'keep';

/**
 * Whether a tour leaves the app as its step actions made it.
 *
 * @param {object} tour - Tour configuration.
 * @returns {boolean} False for a tour that puts everything back when it ends.
 */
export function keepsChanges(tour) {
    return tour?.whenTourEnds === KEEP_CHANGES;
}

/**
 * Whether "When the tour ends" applies to a tour, and so is shown in both
 * editors: only step actions change anything in the app.
 *
 * @param {object} tour - Tour configuration, or a property panel data row.
 * @returns {boolean} True if any of the tour's steps has actions.
 */
export function whenTourEndsApplies(tour) {
    return Array.isArray(tour?.steps) && tour.steps.some((step) => stepActions(step).length > 0);
}

/** The choices for "When the tour ends", in both editors. */
export const WHEN_TOUR_ENDS_OPTIONS = [
    { value: PUT_BACK, label: 'Put back everything the tour changed' },
    { value: KEEP_CHANGES, label: 'Keep the changes' },
];

/** Help text for "When the tour ends", in both editors. */
export const WHEN_TOUR_ENDS_HELP =
    'What happens to the variables and selections that the tour changed in its step actions. ' +
    'Put back everything the tour changed: variables get the value or formula, and all fields the selections, that they had before the tour changed them, however the tour ends, also if the user has changed them during the tour. ' +
    'Keep the changes: they stay as the tour left them, for a tour that ends with "now try it yourself". ' +
    'Previous undoes the step being left either way.';
