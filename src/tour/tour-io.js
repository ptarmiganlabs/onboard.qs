/**
 * Tour import/export utilities for Onboard.qs.
 *
 * Supports exporting tours + theme/widget configuration to a JSON file,
 * and importing from a JSON file with validation.
 */

import { generateUUID } from '../util/uuid';
import { htmlToPlainText } from '../util/markdown';
import { extractActionFormula } from '../util/expressions';
import logger from '../util/logger';
import { ACTION_FIELDS, isSettableValue, stepActions } from './step-actions';

/** Current schema version for export files. */
const EXPORT_VERSION = 1;

/** Maximum import file size in bytes (1 MB). */
const MAX_IMPORT_SIZE = 1024 * 1024;

/**
 * Export tours and theme configuration to a downloadable JSON file.
 *
 * When `tourIds` is provided, only tours whose `tourId` is in the array are
 * included. When omitted (or empty), all tours are exported.
 *
 * @param {object} layout - Extension layout (contains tours, theme, widget).
 * @param {object} [options] - Export options.
 * @param {string} [options.filename] - Download filename (defaults to 'onboard-qs-tours.json').
 * @param {string[]} [options.tourIds] - IDs of tours to export. Empty/omitted = all.
 * @param {boolean} [options.includeTheme] - Whether to include theme/widget settings (default true).
 */
export function exportToursAndTheme(layout, options = {}) {
    const { filename = 'onboard-qs-tours.json', tourIds, includeTheme = true } = options;

    const allTours = layout.tours || [];
    const filteredTours =
        Array.isArray(tourIds) && tourIds.length > 0
            ? allTours.filter((t) => tourIds.includes(t.tourId))
            : allTours;

    const payload = {
        version: EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        tours: filteredTours,
        theme: includeTheme ? layout.theme || {} : {},
        widget: includeTheme ? layout.widget || {} : {},
    };

    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();

    // Clean up
    setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }, 100);

    logger.info(`Exported ${payload.tours.length} tour(s) to ${filename}`);
}

/**
 * Open a file picker and read a JSON tour export file.
 *
 * @returns {Promise<object>} Parsed and validated import data.
 * @throws {Error} If file is invalid or user cancels.
 */
export function importFromFile() {
    return new Promise((resolve, reject) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.style.display = 'none';
        document.body.appendChild(input);

        input.addEventListener('change', () => {
            const file = input.files?.[0];
            document.body.removeChild(input);

            if (!file) {
                reject(new Error('No file selected'));
                return;
            }

            if (file.size > MAX_IMPORT_SIZE) {
                reject(
                    new Error(
                        `Import file is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Maximum allowed size is 1 MB.`
                    )
                );
                return;
            }

            const reader = new FileReader();
            /** Handle successful file read and parse the JSON content. */
            reader.onload = () => {
                try {
                    const data = JSON.parse(reader.result);
                    const validated = validateImportData(data);
                    sanitizeImportData(validated);
                    logger.info(`Import file parsed: ${validated.tours.length} tour(s)`);
                    resolve(validated);
                } catch (err) {
                    reject(new Error(`Invalid import file: ${err.message}`));
                }
            };
            /**
             * Handle file read errors.
             *
             * @returns {void}
             */
            reader.onerror = () => reject(new Error('Failed to read file'));
            reader.readAsText(file);
        });

        // Handle cancel (input element is removed when dialog closes without selection)
        input.addEventListener('cancel', () => {
            document.body.removeChild(input);
            reject(new Error('Import cancelled'));
        });

        input.click();
    });
}

/**
 * Validate the structure of imported data.
 *
 * @param {object} data - Parsed JSON data.
 * @returns {object} Validated data with { tours, theme, widget }.
 * @throws {Error} If data is structurally invalid.
 */
function validateImportData(data) {
    if (!data || typeof data !== 'object') {
        throw new Error('Import data must be a JSON object');
    }

    if (!Array.isArray(data.tours)) {
        throw new Error('Import data must contain a "tours" array');
    }

    for (let i = 0; i < data.tours.length; i++) {
        const tour = data.tours[i];
        if (!tour || typeof tour !== 'object') {
            throw new Error(`Tour at index ${i} is not an object`);
        }
        if (!tour.tourName || typeof tour.tourName !== 'string') {
            throw new Error(`Tour at index ${i} is missing a valid "tourName"`);
        }
        if (!tour.tourId || typeof tour.tourId !== 'string') {
            throw new Error(`Tour at index ${i} is missing a valid "tourId"`);
        }
        if (!Array.isArray(tour.steps)) {
            throw new Error(`Tour "${tour.tourName}" is missing a "steps" array`);
        }
    }

    return {
        tours: data.tours,
        theme: data.theme && typeof data.theme === 'object' ? data.theme : null,
        widget: data.widget && typeof data.widget === 'object' ? data.widget : null,
    };
}

/**
 * Check whether an imported value is plain text rather than a Qlik expression.
 *
 * @param {string|number|boolean|object|null|undefined} value - Imported property value.
 * @returns {boolean} True for a string that does not start with '='.
 */
function isPlainText(value) {
    return typeof value === 'string' && !value.startsWith('=');
}

/**
 * Clean one field of an imported action.
 *
 * A field name, variable name, search or value is kept as written, since it
 * has to match what the app has, and is never shown as HTML. A bookmark's
 * name is only there to be read, so it becomes plain text like the other
 * texts in a tour.
 *
 * @param {string} key - Which field, from ACTION_FIELDS.
 * @param {unknown} content - What the file has in it.
 * @returns {string|undefined} What to keep, or undefined if it can't be used.
 */
function cleanActionField(key, content) {
    if (key === 'value') {
        const value = extractActionFormula(content) ?? content;
        return isSettableValue(value) ? String(value) : undefined;
    }
    if (typeof content !== 'string') return undefined;
    return key === 'bookmarkName' ? htmlToPlainText(content) : content;
}

/**
 * Clean the actions of an imported step (#363, #366), in place.
 *
 * Only their shape is checked: a field that holds something it can't is
 * removed, rather than made empty, which for a variable means something else.
 * What an action has besides the fields of its type is left as it is, and so
 * is an action of a type this version doesn't know. That way a tour from a
 * newer version survives being imported and exported here: the tour runner
 * skips the action.
 *
 * The wait for the target to redraw is kept without actions too: it works for
 * any step of a tour that publishes its state (#365).
 *
 * @param {object} step - Imported step configuration.
 */
function cleanImportedActions(step) {
    if (step.waitForRedraw !== true) delete step.waitForRedraw;
    const actions = stepActions(step).filter(
        (action) => action && typeof action === 'object' && !Array.isArray(action)
    );
    if (actions.length === 0) {
        delete step.actions;
        return;
    }
    step.actions = actions;
    for (const action of actions) {
        for (const key of ACTION_FIELDS.get(action.type) ?? []) {
            const content = cleanActionField(key, action[key]);
            if (content === undefined) delete action[key];
            else action[key] = content;
        }
    }
}

/**
 * Sanitize imported data by stripping HTML from all plain-text string fields.
 *
 * This mutates the validated data in place. Fields that are rendered through
 * markdownToHtml() (popoverDescription) are left untouched — DOMPurify
 * handles those at render time.
 *
 * The fields keep their text, with `<`, `>` and `&` as written (#321): every
 * place that shows them sets them as text or escapes them first.
 *
 * Values starting with '=' are Qlik expressions and are left untouched too.
 * Stripping tags would cut `a<b` in an expression, and what an expression
 * evaluates to is sanitised wherever it is rendered.
 *
 * @param {object} data - Validated import data (from validateImportData).
 */
function sanitizeImportData(data) {
    /** Tour-level plain-text string fields. */
    const tourFields = [
        'tourName',
        'nextBtnText',
        'prevBtnText',
        'doneBtnText',
        'progressText',
        'overlayColor',
    ];
    /** Step-level plain-text string fields. */
    const stepFields = ['popoverTitle', 'customCssSelector'];

    for (const tour of data.tours) {
        for (const field of tourFields) {
            if (isPlainText(tour[field])) {
                tour[field] = htmlToPlainText(tour[field]);
            }
        }
        if (Array.isArray(tour.steps)) {
            for (const step of tour.steps) {
                for (const field of stepFields) {
                    if (isPlainText(step[field])) {
                        step[field] = htmlToPlainText(step[field]);
                    }
                }
                cleanImportedActions(step);
            }
        }
    }
}

/**
 * A stored tour name as a reader sees it, for matching an imported tour.
 *
 * Imports before #321 stored a name that contained a `<` as serialised HTML,
 * with `&lt;`, `&gt;`, `&nbsp;` and `&amp;` for those characters. Imports now
 * keep the characters, so an existing tour imported earlier only matches the
 * same name from the same file once these are read back.
 *
 * @param {string} name - A stored tour name.
 * @returns {string} The name with those four entities read as characters.
 */
function storedNameAsText(name) {
    if (typeof name !== 'string' || !name.includes('&')) return name;
    return name
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, '\u00a0')
        .replace(/&amp;/g, '&');
}

/**
 * Merge imported tours into an existing tours array based on the chosen mode.
 *
 * @param {Array} existingTours - Current tours array (will be mutated or replaced).
 * @param {Array} importedTours - Tours from the import file.
 * @param {'replaceMatching' | 'replaceAll' | 'addToExisting'} mode - Import merge mode.
 * @returns {Array} The resulting tours array.
 */
export function mergeTours(existingTours, importedTours, mode) {
    switch (mode) {
        case 'replaceAll':
            // Replace everything with imported tours (assign new IDs)
            return importedTours.map((tour) => ({
                ...tour,
                tourId: generateUUID(),
            }));

        case 'replaceMatching': {
            // Replace tours with same tourName, keep the rest. A tour imported
            // before #321 may hold its name with entities, so match that too.
            const result = [...existingTours];
            for (const imported of importedTours) {
                let existingIdx = result.findIndex((t) => t.tourName === imported.tourName);
                if (existingIdx < 0) {
                    existingIdx = result.findIndex(
                        (t) => storedNameAsText(t.tourName) === imported.tourName
                    );
                }
                if (existingIdx >= 0) {
                    result[existingIdx] = {
                        ...imported,
                        tourId: result[existingIdx].tourId, // Keep existing ID
                    };
                } else {
                    result.push({
                        ...imported,
                        tourId: generateUUID(),
                    });
                }
            }
            return result;
        }

        case 'addToExisting':
            // Append all imported tours with new IDs
            return [
                ...existingTours,
                ...importedTours.map((tour) => ({
                    ...tour,
                    tourId: generateUUID(),
                })),
            ];

        default:
            logger.warn(`Unknown import mode "${mode}", defaulting to addToExisting`);
            return [
                ...existingTours,
                ...importedTours.map((tour) => ({
                    ...tour,
                    tourId: generateUUID(),
                })),
            ];
    }
}
