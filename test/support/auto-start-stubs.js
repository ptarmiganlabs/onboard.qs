/**
 * Stand-ins for the modules tour-helpers.js imports, for the auto-start
 * tests: tour/tour-runner, tour/tour-storage and util/logger. Tours are
 * recorded instead of run, and which tours count as seen is set by the test.
 */

/** @type {string[]} The tour IDs runTour() was called with, oldest first. */
export const started = [];

/**
 * Tours that count as seen, as `<sheetId>/<tourId>:v<tourVersion>`. For a tour
 * remembered for the whole app, the sheet ID is 'app'.
 *
 * @type {Set<string>}
 */
export const seenTours = new Set();

/**
 * Record that a tour was started, instead of running it.
 *
 * @param {object} tour - Tour configuration.
 * @returns {Promise<object>} A stand-in for the driver.
 */
export const runTour = async (tour) => {
    started.push(tour.tourId);
    return {};
};

/** Do nothing: a recorded tour has no start under way. */
export const cancelStart = () => {};

/**
 * Report whether a tour version counts as seen.
 *
 * @param {string} _appId - App ID.
 * @param {string} sheetId - Sheet ID, or 'app' for a tour remembered for the whole app.
 * @param {string} tourId - Tour ID.
 * @param {number} tourVersion - Tour version.
 * @returns {boolean} True if the test marked it as seen.
 */
export const hasSeenTour = (_appId, sheetId, tourId, tourVersion) =>
    seenTours.has(`${sheetId}/${tourId}:v${tourVersion}`);

/** A logger that says nothing. */
export default { debug() {}, info() {}, warn() {}, error() {} };
