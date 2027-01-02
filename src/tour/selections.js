/**
 * Reads the selections in an app, puts them back, and finds the values that a
 * step action is to select (#366).
 *
 * Qlik's temporary bookmarks would put selections back, but client-managed
 * Sense doesn't have them. An ordinary bookmark is saved in the app, and
 * evaluates a search again when it is applied, which can give other values.
 * So the selected values themselves are noted, and selected again.
 *
 * How the engine treats selections was measured on Qlik engines 12.2759 and 12.2941:
 * - It handles calls in the order they come, and never drops one that changes
 *   selections. So a put-back whose calls are all made in one go works also
 *   while an earlier change has not been answered.
 * - Most of these calls answer false when they are refused, as in a locked
 *   field. So does selecting the value that a field with "always one selected
 *   value" already has.
 * - Selecting a value that isn't there, or with a search that finds nothing,
 *   answers true and clears the field.
 * - While a selection is open in a chart, all of them fail with error 6003.
 * - Two fields with "always one selected value" can have values that exclude
 *   each other, after a bookmark. Clearing all then does nothing, without
 *   saying so.
 *
 * @module tour/selections
 */

import logger from '../util/logger';
import { askSessionObject, withRetries } from './engine-calls';

/** The name of the default state, which everything without an alternate state follows. */
const DEFAULT_STATE = '$';

/**
 * The most rows the engine gives in one answer, for a single column.
 *
 * @type {number}
 */
const PAGE_ROWS = 10000;

/**
 * The most selected values a field may have to be noted. Reading them takes
 * about 0.15 s for each 10,000, and the whole action has 5 s.
 *
 * @type {number}
 */
export const MAX_NOTED_VALUES = 100000;

/**
 * How many times the selections are read before giving up. The user can make
 * one while they are being read.
 *
 * @type {number}
 */
const READ_ROUNDS = 3;

/**
 * The states of a value that is selected: also when a later selection excludes it, and when locked.
 *
 * @type {string[]}
 */
const SELECTED_STATES = ['S', 'XS', 'L', 'XL'];

/** Where the definition is in a list object, for the calls that take a path. */
const LIST_PATH = '/qListObjectDef';

/**
 * A field that has a selection.
 *
 * @typedef {object} SelectedField
 * @property {string} state - The alternate state, or `$`.
 * @property {string} name - The field's name, or the formula of a calculated field.
 * @property {string} text - What the selections bar shows: the values if they are few, or how many.
 * @property {boolean} locked - Whether the field is locked.
 * @property {boolean} alwaysOne - Whether it always has one selected value.
 * @property {number} count - How many values are selected.
 * @property {number[]} elements - The selected values, as the engine numbers them.
 * @property {(elements: number[]) => Promise<boolean>} select - Selects values, in a locked field too.
 * @property {() => Promise<boolean>} lock - Locks the field.
 */

/**
 * A field name as it is written in an expression.
 *
 * @param {string} name - The field's name, or a formula.
 *
 * @returns {string} The name in brackets, or the formula as it is.
 */
const inBrackets = (name) => (name.startsWith('=') ? name : `[${name.replaceAll(']', ']]')}]`);

/**
 * Read the selections bar of every state. They are all read through one
 * object, so what is given is from one moment.
 *
 * @param {object} app - The app.
 *
 * @returns {Promise<Array<Omit<SelectedField, 'elements'|'select'|'lock'>>>} The fields of all
 *   states, each state's in the engine's order, which isn't that of selecting.
 */
async function readBars(app) {
    const { qStateNames } = await withRetries(async () => app.getAppLayout());
    const states = [...new Set([DEFAULT_STATE, ...(qStateNames ?? [])])];
    return withRetries(() =>
        askSessionObject(
            app,
            {
                qInfo: { qType: 'CurrentSelections' },
                bars: states.map((state) => ({ qSelectionObjectDef: { qStateName: state } })),
            },
            async (object) => {
                const { bars } = await object.getLayout();
                // There is always a list, empty if nothing is selected. Without one, this
                // fails and is tried again, rather than say that nothing is
                return states.flatMap((state, i) =>
                    bars[i].qSelectionObject.qSelections.map((item) => {
                        const counts = item.qStateCounts;
                        return {
                            state,
                            name: item.qField,
                            text: item.qSelected,
                            locked: item.qLocked === true,
                            alwaysOne: item.qOneAndOnlyOne === true,
                            // qSelectedCount leaves out those that a later selection excludes
                            count:
                                counts.qSelected +
                                counts.qSelectedExcluded +
                                counts.qLocked +
                                counts.qLockedExcluded,
                        };
                    })
                );
            }
        )
    );
}

/**
 * List the fields that have a selection.
 *
 * @param {object} app - The app.
 *
 * @returns {Promise<string[]>} Their names, for each state.
 */
export const selectedFields = async (app) => (await readBars(app)).map((field) => field.name);

/**
 * Read which values of a field are selected.
 *
 * @param {object} app - The app.
 * @param {{state: string, name: string, count: number}} field - The field, and how many there are.
 *
 * @returns {Promise<number[]>} The values, as the engine numbers them.
 */
const readElements = (app, { state, name, count }) =>
    withRetries(() =>
        askSessionObject(
            app,
            {
                qInfo: { qType: 'FieldValues' },
                qListObjectDef: {
                    qStateName: state,
                    qDef: {
                        qFieldDefs: [inBrackets(name)],
                        // Selected values first
                        qSortCriterias: [{ qSortByState: 1 }],
                    },
                    qShowAlternatives: true,
                },
            },
            async (object) => {
                const { qcy: rows } = (await object.getLayout()).qListObject.qSize;
                const elements = [];
                const height = Math.min(PAGE_ROWS, Math.max(count, 100));
                for (let top = 0; top < rows && elements.length < count; top += height) {
                    const [page] = await object.getListObjectData(LIST_PATH, [
                        { qTop: top, qLeft: 0, qWidth: 1, qHeight: height },
                    ]);
                    for (const [cell] of page.qMatrix) {
                        if (SELECTED_STATES.includes(cell.qState)) elements.push(cell.qElemNumber);
                    }
                }
                return elements;
            }
        )
    );

/**
 * The list objects that calculated fields are selected through, by app, and
 * then by state and formula. Kept until the session ends: a put-back can need
 * one again, and must not wait for it to be made.
 *
 * @type {WeakMap<object, Map<string, Promise<object>>>}
 */
const calculatedFields = new WeakMap();

/**
 * Get the list object for a calculated field. The selections bar names a
 * field of a calendar by its formula too.
 *
 * @param {object} app - The app.
 * @param {string} state - The state.
 * @param {string} formula - The field's formula, with its `=`.
 *
 * @returns {Promise<object>} The list object.
 */
function calculatedField(app, state, formula) {
    if (!calculatedFields.has(app)) calculatedFields.set(app, new Map());
    const known = calculatedFields.get(app);
    const key = `${state} ${formula}`;
    if (!known.has(key)) {
        const making = withRetries(async () =>
            app.createSessionObject({
                qInfo: { qType: 'CalculatedField' },
                qListObjectDef: { qStateName: state, qDef: { qFieldDefs: [formula] } },
            })
        );
        known.set(key, making);
        making.catch(() => known.delete(key));
    }
    return known.get(key);
}

/**
 * Select values in a field instead of what is selected in it.
 *
 * A single value is sent twice. Sent once, it clears the field if it is the
 * only one selected there that is still possible, and the engine answers true.
 *
 * @param {object} field - The engine's object for the field.
 * @param {number[]} elements - The values, as the engine numbers them.
 * @param {boolean} [lockedToo] - Whether to do it in a locked field too.
 *
 * @returns {Promise<boolean>} False if the engine refuses.
 */
export async function selectInstead(field, elements, lockedToo = false) {
    const sent = elements.length === 1 ? [elements[0], elements[0]] : elements;
    return field.lowLevelSelect(sent, false, lockedToo);
}

/**
 * Get what selects values in a field, and locks it.
 *
 * @param {object} app - The app.
 * @param {string} state - The state.
 * @param {string} name - The field's name, or a formula.
 *
 * @returns {Promise<Pick<SelectedField, 'select'|'lock'>>} The two calls.
 */
async function controlsOf(app, state, name) {
    const calculated = name.startsWith('=');
    const field = calculated
        ? await calculatedField(app, state, name)
        : await withRetries(async () => app.getField(name, state));
    return {
        /**
         * Select values instead of what is selected, in a locked field too.
         *
         * @param {number[]} elements - The values, as the engine numbers them.
         *
         * @returns {Promise<boolean>} False if the engine refuses.
         */
        select: async (elements) =>
            calculated
                ? field.selectListObjectValues(LIST_PATH, elements, false, true)
                : selectInstead(field, elements, true),
        /**
         * Lock the field.
         *
         * @returns {Promise<boolean>} False if the engine refuses.
         */
        lock: async () => (calculated ? field.lock(LIST_PATH) : field.lock()),
    };
}

/**
 * Read what is selected, in all states. A selection that is open in a chart
 * is confirmed first, as Sense does when the user clicks somewhere else: the
 * user made it, and nothing else can be selected while it is open.
 *
 * @param {object} app - The app.
 *
 * @returns {Promise<SelectedField[]>} The fields with selections. Rejects if they can't be read.
 */
export async function readSelections(app) {
    await withRetries(async () => app.abortModal(true)).catch((err) =>
        logger.debug('Could not confirm an open selection:', err)
    );
    let bar = await readBars(app);
    for (let round = 0; round < READ_ROUNDS; round++) {
        const big = bar.find((field) => field.count > MAX_NOTED_VALUES);
        if (big) {
            throw new Error(
                `more than ${MAX_NOTED_VALUES} values are selected in ${big.name}, too many to put back`
            );
        }
        const fields = await Promise.all(
            bar.map(async (field) => {
                const [elements, controls] = await Promise.all([
                    readElements(app, field),
                    controlsOf(app, field.state, field.name),
                ]);
                return { ...field, elements, ...controls };
            })
        );
        // The same before and after, or something was selected meanwhile
        const after = await readBars(app);
        const complete = fields.every(({ elements, count }) => elements.length === count);
        if (complete && JSON.stringify(after) === JSON.stringify(bar)) return fields;
        bar = after;
    }
    throw new Error('the selections could not be read');
}

/**
 * Whether two lists have the same numbers, in any order.
 *
 * @param {number[]} a - One list, without duplicates.
 * @param {number[]} b - The other.
 *
 * @returns {boolean} True if they do.
 */
export function sameElements(a, b) {
    const inB = new Set(b);
    return a.length === inB.size && a.every((element) => inB.has(element));
}

/**
 * How many put-backs have been sent, by app.
 *
 * @type {WeakMap<object, number>}
 */
const putBacksSent = new WeakMap();

/**
 * Find out which fields don't have the selections they had.
 *
 * @param {object} app - The app.
 * @param {SelectedField[]} fields - What was selected.
 *
 * @returns {Promise<string[]>} The names of those that differ, by number of values or lock.
 */
async function differingFields(app, fields) {
    /**
     * What tells whether a field is as it was.
     *
     * @param {object} field - The field.
     *
     * @returns {string} A text to compare.
     */
    const textOf = (field) => JSON.stringify([field.state, field.name, field.locked, field.count]);
    const now = await readBars(app);
    const before = new Set(fields.map(textOf));
    const after = new Set(now.map(textOf));
    return [
        ...fields.filter((field) => !after.has(textOf(field))),
        ...now.filter((field) => !before.has(textOf(field))),
    ].map((field) => field.name);
}

/**
 * Put the selections back to what readSelections() gave.
 *
 * Every call that changes something is made before this returns, so nothing
 * the user or a later tour does can come in between. A locked field is
 * cleared too, and locked again at the end.
 *
 * Fields with "always one selected value" come first: if they came later,
 * getting their value could clear another field. Two of them can be in each
 * other's way, and keep everything from being cleared, so that is done once
 * for each of them.
 *
 * @param {object} app - The app.
 * @param {SelectedField[]} fields - What was selected.
 *
 * @returns {Promise<void>} Resolves once everything is back. Rejects if something is not.
 */
export async function putSelectionsBack(app, fields) {
    const turn = (putBacksSent.get(app) ?? 0) + 1;
    putBacksSent.set(app, turn);

    const alwaysOne = fields.filter((field) => field.alwaysOne);
    const others = fields.filter((field) => !field.alwaysOne);
    const answers = new Map();
    const sent = [];
    /**
     * Select what a field had.
     *
     * @param {SelectedField} field - The field.
     */
    const select = (field) => {
        const answer = field.select(field.elements);
        answers.set(field, answer);
        sent.push(answer);
    };
    // An open selection in a chart would make all the others fail. It was made
    // after the tour changed something, so it isn't confirmed
    const closing = (async () => app.abortModal(false))();
    for (let round = 0; round < Math.max(1, alwaysOne.length); round++) {
        sent.push((async () => app.clearAll(true))());
        alwaysOne.forEach(select);
    }
    others.forEach(select);
    const locks = new Map(
        fields.filter((field) => field.locked).map((field) => [field, field.lock()])
    );

    // All of them have to be waited for, whichever fails. If closing does,
    // the others tell whether that mattered
    const results = await Promise.allSettled([...sent, ...locks.values(), closing]);
    const failed = results.slice(0, -1).find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;

    const refused = [];
    for (const [field, answer] of answers) {
        if ((await answer) === false) refused.push(field);
    }
    let left = refused.map((field) => field.name);
    for (const [field, answer] of locks) {
        // False is also the answer for a field that was never unlocked, because
        // clearing did nothing. Then the comparison below tells
        if ((await answer) === false && alwaysOne.length < 2)
            left.push(`the lock of ${field.name}`);
    }
    if (alwaysOne.length > 1) {
        // Two of them that exclude each other answer false for the values that
        // they have as well. So what is selected tells
        const values = await Promise.all(refused.map((field) => readElements(app, field)));
        const wrong = refused.filter((field, i) => !sameElements(field.elements, values[i]));
        const differing = await differingFields(app, fields);
        // After a later put-back, that one tells whether everything is back
        const isLatest = putBacksSent.get(app) === turn;
        left = isLatest ? [...wrong.map((field) => field.name), ...differing] : [];
    }
    if (left.length > 0) throw new Error(`Qlik refused ${[...new Set(left)].join(', ')}`);
}

/**
 * A value to be selected.
 *
 * @typedef {object} WantedValue
 * @property {string} text - As the field shows it.
 * @property {number} [number] - The number behind it, if there is one.
 */

/**
 * A text as it is written in an expression. `$(` is split, or the engine
 * would expand it as a variable before it reads the expression.
 *
 * @param {string} text - The text.
 *
 * @returns {string} The text in quotes.
 */
const inQuotes = (text) => `'${text.replaceAll("'", "''").replaceAll('$(', () => "$' & '(")}'`;

/**
 * A text as one of the values in a set modifier.
 *
 * In quotes, a text in parentheses is read as a group of searches all the
 * same, and one that starts with `=` as an expression. So any character will do
 * for the first of those, and for a `^`, which has a meaning of its own in a
 * search. That can find other values too.
 *
 * @param {string} text - The text, without `$(`.
 *
 * @returns {string} What finds it.
 */
const inSet = (text) =>
    text.startsWith('=') || (text.startsWith('(') && text.endsWith(')'))
        ? `"?${text.slice(1).replaceAll('^', '?').replaceAll('"', '""')}"`
        : inQuotes(text);

/**
 * A number as it is written in an expression, without a decimal sign, which
 * depends on the app's settings.
 *
 * @param {number} number - The number.
 *
 * @returns {string} A whole number, or a division of two.
 */
function inExpression(number) {
    const [mantissa, exponent = '0'] = String(number).split('e');
    const [whole, decimals = ''] = mantissa.split('.');
    const zeros = Number(exponent) - decimals.length;
    const digits = `${whole}${decimals}`;
    return zeros < 0 ? `${digits}/1${'0'.repeat(-zeros)}` : `${digits}${'0'.repeat(zeros)}`;
}

/**
 * List the values of a field for which an expression isn't 0. What is
 * selected makes no difference if the expression ignores it.
 *
 * @param {object} app - The app.
 * @param {string} field - The field's name.
 * @param {string} expression - The expression.
 *
 * @returns {Promise<Array<{text: string, number: number|string, element: number}>>} The values.
 */
const listValues = (app, field, expression) =>
    withRetries(() =>
        askSessionObject(
            app,
            {
                qInfo: { qType: 'FieldValues' },
                qHyperCubeDef: {
                    qDimensions: [{ qDef: { qFieldDefs: [inBrackets(field)] } }],
                    qMeasures: [{ qDef: { qDef: expression } }],
                    qSuppressZero: true,
                    qInitialDataFetch: [{ qTop: 0, qLeft: 0, qWidth: 1, qHeight: PAGE_ROWS }],
                },
            },
            async (object) => {
                const cube = (await object.getLayout()).qHyperCube;
                const rows = [...(cube.qDataPages[0]?.qMatrix ?? [])];
                while (rows.length < cube.qSize.qcy) {
                    const [page] = await object.getHyperCubeData('/qHyperCubeDef', [
                        { qTop: rows.length, qLeft: 0, qWidth: 1, qHeight: PAGE_ROWS },
                    ]);
                    if (!page?.qMatrix.length) break;
                    rows.push(...page.qMatrix);
                }
                return rows
                    .filter(([cell]) => cell.qElemNumber >= 0)
                    .map(([cell]) => ({
                        text: cell.qText,
                        number: cell.qNum,
                        element: cell.qElemNumber,
                    }));
            }
        )
    );

/**
 * Find values in a field, whatever is selected. A value matches by its text,
 * exactly as the field shows it, or else by its number.
 *
 * @param {object} app - The app.
 * @param {string} field - The field's name.
 * @param {WantedValue[]} wanted - The values.
 *
 * @returns {Promise<{elements: number[], missing: string[]}>} The values found, as the engine
 *   numbers them, and the texts of those that the field doesn't have.
 */
export async function findValues(app, field, wanted) {
    const name = inBrackets(field);
    const elements = new Set();
    let missing = wanted;
    /**
     * Look for the values still missing among some of the field's values.
     *
     * @param {Array<{text: string, number: number|string, element: number}>} values - The values.
     */
    const match = (values) => {
        // Each text, and each number, with the values that have it
        const known = new Map();
        for (const { text, number, element } of values) {
            // The number of a text is given as the text 'NaN'
            for (const key of typeof number === 'number' ? [text, number] : [text]) {
                if (!known.has(key)) known.set(key, []);
                known.get(key).push(element);
            }
        }
        missing = missing.filter(({ text, number }) => {
            const found = known.get(text) ?? known.get(number);
            found?.forEach((element) => elements.add(element));
            return !found;
        });
    };

    // The fast way: a set of texts, and of ranges for the numbers. What it finds
    // is compared with the texts, so it may find too much
    const set = wanted.flatMap(({ text, number }) => [
        ...(text.includes('$(') ? [] : [inSet(text)]),
        ...(number === undefined ? [] : [`">=${number}<=${number}"`]),
    ]);
    if (set.length > 0) {
        match(await listValues(app, field, `Count({1<${name}={${set.join(',')}}>} ${name})`));
    }

    // That finds neither a date by its number nor a text with "$(", so each of
    // the field's values is compared with those
    const value = `Only({1} ${name})`;
    const numbers = missing.filter(({ number }) => number !== undefined);
    const texts = missing.filter(({ text }) => text.includes('$('));
    const tests = [
        ...(numbers.length > 0
            ? [`Match(Num(${value}), ${numbers.map((v) => inExpression(v.number)).join(', ')})`]
            : []),
        ...(texts.length > 0
            ? [`Match(Text(${value}), ${texts.map((v) => inQuotes(v.text)).join(', ')})`]
            : []),
    ];
    if (tests.length > 0) match(await listValues(app, field, tests.join(' + ')));

    return { elements: [...elements], missing: missing.map(({ text }) => text) };
}

/**
 * Read a search as a filter pane does. There, `"New York"` is the same search
 * without the quotes, and `'x*y'` looks for that very text. The last quote can
 * be left out.
 *
 * @param {string} search - The search, as written in a filter pane.
 *
 * @returns {{text: string, isExact: boolean, query: string}} What is searched for, whether the
 *   value has to be exactly that, and what to select with if it doesn't.
 */
export function readSearch(search) {
    const quote = search[0];
    if (quote !== '"' && quote !== "'") {
        // A bracket at the start would work as a quote, and a space at either
        // end would count here, but not when selecting
        const query =
            !search.startsWith('=') && /^[\s[]|\s$/.test(search)
                ? `"${search.replaceAll('"', '""')}"`
                : search;
        return { text: search, isExact: false, query };
    }
    const text = search.slice(1, search.length > 1 && search.endsWith(quote) ? -1 : undefined);
    return {
        text: text.replaceAll(quote + quote, () => quote),
        isExact: quote === "'",
        query: search,
    };
}

/**
 * Whether the search in a field's list finds anything.
 *
 * @param {object} app - The app.
 * @param {string} field - The field's name.
 * @param {string} search - The search, as written in a filter pane.
 *
 * @returns {Promise<boolean>} True also for some searches that select nothing: it looks for several
 *   words one by one, for example.
 */
const findsInList = (app, field, search) =>
    withRetries(() =>
        askSessionObject(
            app,
            {
                qInfo: { qType: 'FieldValues' },
                qListObjectDef: { qDef: { qFieldDefs: [inBrackets(field)] } },
            },
            async (object) => {
                await object.searchListObjectFor(LIST_PATH, search);
                return (await object.getLayout()).qListObject.qSize.qcy > 0;
            }
        )
    );

/**
 * Whether a search finds anything in a field. If it doesn't, selecting with
 * it would clear the field. Values that the selections exclude count too:
 * they are selected if the search finds no others.
 *
 * @param {object} app - The app.
 * @param {string} field - The field's name.
 * @param {{text: string, query: string}} search - The search, from readSearch(). Not for an exact
 *   text, which findValues() finds.
 *
 * @returns {Promise<boolean>} False also for a search that the engine can't read.
 */
export async function findsAnything(app, field, { text, query }) {
    const name = inBrackets(field);
    // Only in a formula does a search expand variables. Here the engine would
    // do it in any search, so let any character stand for the "$"
    const hidesDollar = !query.startsWith('=') && text.includes('$(');
    const element = `"${(hidesDollar ? text.replaceAll('$(', () => '?(') : text).replaceAll('"', '""')}"`;
    const expression = `Count({1<${name}={${element}}>} distinct ${name})`;
    const result = await withRetries(async () => app.evaluateEx(expression));
    logger.debug(`The search ${query} finds ${result?.qText} values in ${field}`);
    if (!(result?.qNumber > 0)) return false;
    // That can be a value with another character instead of the "$"
    return !hidesDollar || findsInList(app, field, query);
}
