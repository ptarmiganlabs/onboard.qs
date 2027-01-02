/**
 * Tests for the step actions that make selections and apply bookmarks (#366):
 * what each one selects, what it does when it can't, and that a tour puts
 * back what was selected before it.
 *
 * They run the real tour-runner.js, step-actions.js and selections.js, see
 * test/support/step-actions-harness.mjs, on a fake engine with a small data
 * model, see test/support/selection-engine.mjs. It works out what is selected
 * and possible as the Qlik engine the behaviour was measured on.
 *
 * Run with `npm test`.
 */
import { test, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { loadTourRunner, set, settle, step } from './support/step-actions-harness.mjs';
import { SALES, selectionApp } from './support/selection-engine.mjs';

let runner;

before(async () => {
    runner = await loadTourRunner();
});

/** The fake app of the test that is running. */
let app;

/**
 * Use another app than the one each test starts with.
 *
 * @param {object} [model] - What the app has, for selectionApp().
 */
function useApp(model) {
    app = selectionApp(model);
    runner.extensionState.app = app;
}

beforeEach(() => {
    runner.reset();
    runner.logger.warnings.length = 0;
    runner.logger.errors.length = 0;
    runner.seen.length = 0;
    runner.elements.clear();
    runner.sheet.id = 'sheet1';
    runner.extensionState.tabContainerMapReady = null;
    useApp();
});

// The actions, as a tour holds them
const selectValues = (field, value) => ({ type: 'selectValues', field, value });
const selectMatching = (field, value) => ({ type: 'selectMatching', field, value });
const clearField = (field) => ({ type: 'clearField', field });
const clearAll = { type: 'clearAll' };
const applyBookmark = (bookmarkId, bookmarkName) => ({
    type: 'applyBookmark',
    bookmarkId,
    bookmarkName,
});

/**
 * Start a tour with the given steps.
 *
 * @param {object[]} steps - Its steps.
 * @param {object} [settings] - Tour settings to add.
 * @returns {Promise<object|null>} The driver instance, or null.
 */
const start = (steps, settings = {}) =>
    runner.runTour(
        { tourId: 't1', tourName: 'Demo', steps, ...settings },
        { appId: app.id, sheetId: 'sheet1', objectId: 'obj1' }
    );

/**
 * Start a tour with one step.
 *
 * @param {...object} actions - The step's actions.
 * @returns {Promise<object|null>} The driver instance, or null.
 */
const startWith = (...actions) => start([step('One', actions)]);

/**
 * Close the tour, and wait until everything is put back.
 *
 * @returns {Promise<void>} Resolves then.
 */
async function close() {
    runner.closeByUser();
    await runner.putBacksDone();
    await settle();
}

/**
 * The warnings so far, and forget them.
 *
 * @returns {string[]} The warnings.
 */
const takeWarnings = () => runner.logger.warnings.splice(0);

/**
 * Check that there is one warning, and forget it.
 *
 * @param {RegExp} pattern - What it says.
 */
function assertWarned(pattern) {
    const warnings = takeWarnings();
    assert.equal(warnings.length, 1, `one warning, not: ${warnings.join('\n')}`);
    assert.match(warnings[0], pattern);
}

/**
 * The titles shown so far, oldest first.
 *
 * @returns {string[]} Titles, and 'destroyed' for a tour that ended.
 */
const titles = () => runner.shown.map((entry) => entry.title ?? entry);

/**
 * How many session objects there are of each kind.
 *
 * @returns {object} The number by type.
 */
function objectCounts() {
    const counts = {};
    for (const type of app.objects.values()) counts[type] = (counts[type] ?? 0) + 1;
    return counts;
}

/**
 * Count the calls of a kind that something makes.
 *
 * @param {string} name - The call, as in `calls`.
 * @param {() => Promise<unknown>} act - Does it.
 * @returns {Promise<number>} How many.
 */
async function callsDuring(name, act) {
    const countOf = () => app.calls.filter((call) => call === name).length;
    const before = countOf();
    await act();
    return countOf() - before;
}

/** Select what the user has selected before the tour in many of the tests. */
function selectAsUser() {
    app.user.select('Region', ['North', 'South']);
    app.user.select('Region', ['East'], 'Compare');
}

/** What is selected after that. */
const USERS = { Region: 'North, South', 'Compare Region': 'East' };

/**
 * Run a test with a clock that stands still until the test moves it.
 *
 * @param {() => Promise<void>} body - The test.
 * @returns {Promise<void>} Resolves when it is done.
 */
async function withFakeTimers(body) {
    // With the clock at a stop, a test that waits for too much would do so forever
    let limit;
    const tooLong = new Promise((_resolve, reject) => {
        limit = setTimeout(() => reject(new Error('the test is stuck')), 5000);
    });
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        await Promise.race([body(), tooLong]);
    } finally {
        mock.timers.reset();
        clearTimeout(limit);
    }
}

// ---------------------------------------------------------------------------
// Each action, and its undo
// ---------------------------------------------------------------------------

/** What each action makes of the user's selections. */
const ACTIONS = {
    'select values': [selectValues('Region', 'East; West'), { ...USERS, Region: 'East, West' }],
    'select values in another field': [selectValues('Year', 2025), { ...USERS, Year: '2025' }],
    'select a value that the selections exclude': [
        selectValues('Product', 'Scarfs'),
        { Product: 'Scarfs', 'Compare Region': 'East' },
    ],
    'select matching values': [
        selectMatching('Region', '*est'),
        { ...USERS, Region: 'West, Northwest' },
    ],
    'clear a field': [clearField('Region'), { 'Compare Region': 'East' }],
    'clear all selections': [clearAll, {}],
    'apply a bookmark': [
        applyBookmark('b1'),
        { Year: '2024, 2026 (locked)', 'Compare Product': 'Hats' },
    ],
};

for (const [name, [action, after]] of Object.entries(ACTIONS)) {
    test(`${name}: done before the step is shown, and put back in one go at the end`, async () => {
        selectAsUser();
        app.saveBookmark('b1', {
            select: { Year: ['2024', '2026'] },
            compare: { Product: ['Hats'] },
            locked: ['Year'],
        });
        const driver = await startWith(action);
        assert.deepEqual(app.selected(), after);
        assert.deepEqual(titles(), ['One']);
        assert.ok(driver);
        app.calls.length = 0;
        runner.closeByUser();
        // Without waiting for an answer, so nothing can come in between
        assert.deepEqual(app.selected(), USERS);
        await settle();
        assert.deepEqual(app.selected(), USERS);
        assert.deepEqual(takeWarnings(), []);
        assert.deepEqual(objectCounts(), { Reader: 2 }, 'only the kept objects are left');
        assert.ok(!app.calls.includes('applyPatches'), 'nothing has to be read');
    });
}

/** What the user can have selected when a step selects North in Region. */
const STARTS = {
    nothing: {},
    'the same value': { Region: ['North'] },
    'more values': { Region: ['North', 'South'] },
    'more values, the others excluded': { Region: ['North', 'South'], Year: ['2024'] },
    'another value': { Region: ['South'] },
    'another value, which excludes it': { Year: ['2026'] },
    'several fields': { Region: ['South'], Year: ['2025'], Size: ['Small', 'Medium'] },
};

/** What is selected in Region by each action, and whether it leaves the other fields alone. */
const ENDS = {
    'select values': [selectValues('Region', 'North'), 'North', true],
    'select several values': [selectValues('Region', 'North; South'), 'North, South', true],
    'select matching values': [selectMatching('Region', 'North'), 'North', true],
    'clear a field': [clearField('Region'), undefined, true],
    'clear all selections': [clearAll, undefined, false],
    'apply a bookmark': [applyBookmark('b1'), 'North', false],
};

for (const [name, [action, region, keepsOthers]] of Object.entries(ENDS)) {
    test(`${name}: the same is selected, whatever the user had selected`, async () => {
        for (const [start, chosen] of Object.entries(STARTS)) {
            runner.reset();
            useApp();
            app.saveBookmark('b1', { select: { Region: ['North'] } });
            for (const [field, values] of Object.entries(chosen)) app.user.select(field, values);
            const before = app.selected();
            const expected = keepsOthers ? { ...before } : {};
            delete expected.Region;
            if (region) expected.Region = region;
            // No row has both North and 2026. South has it
            if (region === 'North' && before.Year === '2026') delete expected.Year;
            await startWith(action);
            assert.deepEqual(app.selected(), expected, `${start}: during the step`);
            await close();
            assert.deepEqual(app.selected(), before, `${start}: after the tour`);
            assert.deepEqual(takeWarnings(), [], start);
        }
    });
}

test('with nothing selected before, nothing is selected after', async () => {
    await startWith(selectValues('Region', 'North'), selectMatching('Year', '>=2025'));
    assert.deepEqual(app.selected(), { Region: 'North', Year: '2025' });
    await close();
    assert.deepEqual(app.selected(), {});
    assert.deepEqual(takeWarnings(), []);
});

test('selections, locks and values that are excluded come back in every state', async () => {
    app.user.select('Region', ['North', 'South']);
    app.user.select('Product', ['Shoes', 'Hats']);
    // South has no hats, and no year 2024
    app.user.select('Year', ['2024', '2026']);
    app.user.lock('Product');
    app.user.select('Year', ['2025'], 'Compare');
    app.user.lock('Year', 'Compare');
    const before = app.selected();
    assert.deepEqual(before, {
        Region: 'North, South',
        Product: 'Shoes, Hats (locked)',
        Year: '2024, 2026',
        'Compare Year': '2025 (locked)',
    });
    app.saveBookmark('b1', { select: { Region: ['West'] }, locked: ['Region'] });
    await startWith(clearAll, applyBookmark('b1'));
    assert.deepEqual(app.selected(), { Region: 'West (locked)' });
    takeWarnings();
    await close();
    assert.deepEqual(app.selected(), before);
    assert.deepEqual(takeWarnings(), []);
});

test('a later action works on what the earlier ones selected', async () => {
    await startWith(
        selectValues('Region', 'South'),
        selectValues('Year', '=Max(Year)'),
        set('vYear', '=Max(Year)')
    );
    assert.deepEqual(app.selected(), { Region: 'South', Year: '2026' });
    assert.equal(app.valueOf('vYear'), '2026');
    await close();
    assert.deepEqual(app.selected(), {});
    assert.equal(app.valueOf('vYear'), '2025');
});

test('selecting what is selected already counts too, so what the user does next is put back', async () => {
    app.user.select('Region', ['North']);
    await startWith(selectValues('Region', 'North'));
    app.user.select('Region', ['South']);
    await close();
    assert.deepEqual(app.selected(), { Region: 'North' });
});

test('selecting a value that is the only one left selected keeps it, and does not clear the field', async () => {
    for (const chosen of [['North'], ['North', 'South']]) {
        runner.reset();
        useApp();
        app.user.select('Region', chosen);
        // Only North has the year 2024, so South is excluded
        app.user.select('Year', ['2024']);
        app.user.select('Year', ['2024'], 'Compare');
        const before = app.selected();
        await startWith(selectValues('Region', 'North'), selectValues('Year', '=Min(Year)'));
        assert.deepEqual(app.selected(), { ...before, Region: 'North' });
        await close();
        assert.deepEqual(app.selected(), before);
        assert.deepEqual(takeWarnings(), []);
    }
});

test('an app without alternate states works the same', async () => {
    useApp({ states: [] });
    app.getAppLayout = async () => ({});
    app.user.select('Region', ['North']);
    await startWith(clearAll);
    assert.deepEqual(app.selected(), {});
    await close();
    assert.deepEqual(app.selected(), { Region: 'North' });
});

// ---------------------------------------------------------------------------
// Which values are selected
// ---------------------------------------------------------------------------

/** Dates with a time, whose text and number differ, and numbers with many decimals. */
const MOMENTS = {
    Moment: [
        ['2025-02-15 06:00', 45703.25],
        ['tiny', 1.5e-7],
        ['huge', 3e21],
        ['below zero', -2.5],
    ],
};

/** A field, a value, what is then selected in the field, and the values that are missing. */
const VALUES = [
    ['Region', 'North', 'North'],
    ['Region', ' North ;; South; ', 'North, South'],
    ['Region', 'North; Nowhere; Atlantis', 'North', 'Nowhere, Atlantis'],
    ['Region', 'north', undefined, 'north'],
    ['Year', 2025, '2025'],
    ['Year', '2025.0', '2025'],
    ['Year', '2024;2026;2031', '2024, 2026', '2031'],
    ['Amount', '2 000.00', '2 000.00'],
    ['Amount', '2000; 1000.50; +4000', '1 000.50, 2 000.00, 4 000.00'],
    ['Day', '2025-02-15', '2025-02-15'],
    ['Day', 45703, '2025-02-15'],
    ['Day', '45703; 2024-01-15', '2024-01-15, 2025-02-15'],
    ['Size', 'Small; 3', 'Small, Large'],
    ['Note', "it's; x*y", "x*y, it's"],
    // Not expanded as variables
    ['Note', 'a$(b)c; $(vYear)', 'a$(b)c, $(vYear)'],
    ['Note', 'x*y; a$(b)c', 'x*y, a$(b)c'],
    ['Note', '"quoted"; a]b', '"quoted", a]b'],
    ['Year', true, undefined, 'true'],
    ['Day.autoCalendar.Year', '2025', '2025', undefined, '=Year(Day)'],
    // Formulas
    ['Year', '=Max(Year)', '2026'],
    ['Day', '=Max({1} Day)', '2026-07-15'],
    ['Day', '=Num(Max({1} Day))', '2026-07-15'],
    ['Region', "=Concat({1} distinct Region, ';')", 'North, South, East, West, Northwest'],
    ['Region', "='North;' & 'Nowhere'", 'North', 'Nowhere'],
    ['Moment', '=Num(Max({1} Moment))', 'huge'],
    ['Moment', '45703.25; -2.5; 0.00000015', '2025-02-15 06:00, tiny, below zero'],
];

for (const [field, value, selected, missing, named = field] of VALUES) {
    test(`selecting ${JSON.stringify(value)} in ${field} selects ${selected ?? 'nothing'}`, async () => {
        useApp({
            tables: [SALES, MOMENTS],
            dates: ['Day', 'Moment'],
        });
        app.user.select('Region', ['East'], 'Compare');
        await startWith(selectValues(field, value));
        const now = app.selected();
        assert.deepEqual(now, {
            'Compare Region': 'East',
            ...(selected === undefined ? {} : { [named]: selected }),
        });
        if (missing === undefined) assert.deepEqual(takeWarnings(), []);
        else {
            const [warning, ...others] = takeWarnings();
            assert.deepEqual(others, []);
            assert.ok(warning.endsWith(`the field has no value ${missing}`), warning);
            assert.equal(warning.includes('was skipped'), selected === undefined);
        }
    });
}

/** Texts that Qlik reads as something else, in quotes too, each with one much like it. */
const ODD_TEXTS = [
    ...['(blank)', '[blank)', '(a|b)', 'a', 'b', '((a))', '(a*b)', 'a-b', "(it's)", '(5)', '5'],
    ...['("q")', '(x^2)', '(x-2)', '($(v))', '=1+1', '=x', '[c]', 'c', '[c];d', '(a;b)', '()'],
    ...['[q"r]', '[q""r]'],
    ...[' lead', 'trail ', 'blank', '#'],
];

/** One of them as the result of a formula, so nothing in it is read as an action's own. */
const asFormula = (text) => `='${text.replaceAll("'", "''").replaceAll('$(', () => "$' & '(")}'`;

test('a value with a text that Qlik reads as a group, an expression or a quote is found', async () => {
    const inOneList = ODD_TEXTS.filter((text) => !/;|^[ =]| $/.test(text)).slice(0, 20);
    for (const user of [[], ['#']]) {
        for (const text of [...ODD_TEXTS, '(none)', '(nope|a)', '(BLANK)', '=y', '[zz]']) {
            runner.reset();
            useApp({ tables: [{ Code: ODD_TEXTS }] });
            if (user.length > 0) app.user.select('Code', user);
            const before = app.selected();
            const actions = [selectMatching('Code', asFormula(`'${text.replaceAll("'", "''")}'`))];
            if (!/;|^ | $/.test(text)) actions.push(selectValues('Code', asFormula(text)));
            for (const action of actions) {
                await startWith(action);
                const has = ODD_TEXTS.includes(text);
                assert.deepEqual(app.selected(), has ? { Code: text } : before, text);
                if (has) assert.deepEqual(takeWarnings(), [], text);
                else assertWarned(/the search finds nothing in the field|the field has no value/);
                await close();
                assert.deepEqual(app.selected(), before, text);
            }
        }
    }
    useApp({ tables: [{ Code: ODD_TEXTS }] });
    await startWith(selectValues('Code', inOneList.join(';')));
    assert.deepEqual(app.selected(), { Code: inOneList.join(', ') });
    assert.deepEqual(takeWarnings(), []);
});

test('a search that starts with a bracket, or has a space at an end, finds the text as written', async () => {
    for (const [search, selected] of [
        ['[c]', '[c]'],
        ['[c', undefined],
        ['[zz]', undefined],
        ['[c*', '[c], [c];d'],
        ['[blank)', '[blank)'],
        ['[q"r]', '[q"r]'],
        ['[q""r]', '[q""r]'],
    ]) {
        runner.reset();
        useApp({ tables: [{ Code: ODD_TEXTS }] });
        app.user.select('Code', ['#']);
        await startWith(selectMatching('Code', search));
        assert.deepEqual(app.selected(), { Code: selected ?? '#' }, search);
        if (selected) assert.deepEqual(takeWarnings(), [], search);
        else assertWarned(/the search finds nothing in the field/);
        await close();
        assert.deepEqual(app.selected(), { Code: '#' });
    }
});

test('a value is found by its text before its number', async () => {
    useApp({
        tables: [
            {
                Code: [
                    ['1', 2],
                    ['2', 3],
                    ['three', 1],
                ],
            },
        ],
    });
    await startWith(selectValues('Code', '2'));
    assert.deepEqual(app.selected(), { Code: '2' });
});

test('all values with the same number are selected', async () => {
    useApp({
        tables: [
            {
                Code: [
                    ['one', 1],
                    ['uno', 1],
                    ['two', 2],
                ],
            },
        ],
    });
    await startWith(selectValues('Code', '1'));
    assert.deepEqual(app.selected(), { Code: 'one, uno' });
});

test('a field name with brackets and quotes in it works, and spaces around it do no harm', async () => {
    useApp({ tables: [{ 'a]b "c"': ['x', 'y'] }] });
    app.user.select('a]b "c"', ['y']);
    await startWith(selectValues(' a]b "c" ', 'x'));
    assert.deepEqual(app.selected(), { 'a]b "c"': 'x' });
    await close();
    assert.deepEqual(app.selected(), { 'a]b "c"': 'y' });
});

test('a field name can be in brackets, as in an expression, or have brackets of its own', async () => {
    useApp({ tables: [{ Region: ['North'], 'a]b': ['x'], '[c]': ['y'] }] });
    await startWith(
        selectValues('[Region]', 'North'),
        selectValues('[a]]b]', 'x'),
        selectMatching('[c]', 'y')
    );
    assert.deepEqual(app.selected(), { Region: 'North', 'a]b': 'x', '[c]': 'y' });
    await close();
    app.user.select('Region', ['North']);
    app.user.select('a]b', ['x']);
    app.user.select('[c]', ['y']);
    await startWith(clearField('[a]]b]'), clearField('[c]'), clearField('[d]'));
    assertWarned(/action 3 was skipped .*the app has no field with that name$/);
    assert.deepEqual(app.selected(), { Region: 'North' });
});

/** Values that select nothing, with what the log says. */
const NOT_SELECTED = [
    [selectValues('Region', ''), /it has no value to select/],
    [selectValues('Region', ' ; ;'), /it has no value to select/],
    [selectValues('Region', undefined), /it has no value to select/],
    [selectValues('Region', { text: 'North' }), /it has no value to select/],
    [selectValues('Region', "=''"), /it has no value to select/],
    [selectValues('Region', '='), /its formula is empty/],
    [selectValues('Region', '=Max('), /its formula is not valid: Error in expression/],
    [selectValues('Region', '=Max(Yaer)'), /no field or variable named Yaer/],
    [selectValues('', 'North'), /it has no field name/],
    [selectValues(7, 'North'), /it has no field name/],
    [selectValues('Regoin', 'North'), /the app has no field with that name/],
    [selectValues('Region', 'Nowhere'), /the field has no value Nowhere/],
    [selectMatching('Region', 'zz*'), /the search finds nothing in the field/],
    [selectMatching('Region', "='=Sum(Sales)>99999'"), /the search finds nothing in the field/],
    [selectMatching('Region', "='=Sum('"), /the search finds nothing in the field/],
    [selectMatching('Region', '"No'), /the search finds nothing in the field/],
    [selectMatching('Region', ' '), /it has nothing to search for/],
    [selectMatching('Region', null), /it has nothing to search for/],
    [selectMatching('Region', "=''"), /it has nothing to search for/],
    [selectMatching('', 'A*'), /it has no field name/],
    [selectMatching('Regoin', 'A*'), /the app has no field with that name/],
    [clearField(undefined), /it has no field name/],
    [clearField('Regoin'), /the app has no field with that name/],
    [applyBookmark(undefined), /it has no bookmark/],
    [applyBookmark('b9', 'Gone'), /\(Apply bookmark Gone\).*no bookmark with the ID b9/],
];

test('an action that finds nothing to select leaves the selections alone, and the tour goes on', async () => {
    for (const [action, reason] of NOT_SELECTED) {
        runner.reset();
        useApp();
        selectAsUser();
        await startWith(action, selectValues('Year', '2025'));
        assertWarned(reason);
        assert.deepEqual(app.selected(), { ...USERS, Year: '2025' });
        assert.deepEqual(app.changes, ['lowLevelSelect Year 1'], JSON.stringify(action));
        assert.deepEqual(titles(), ['One']);
    }
});

test('the log names the tour, the step, the action and the reason', async () => {
    await start([step('One'), step('Two', [clearAll, selectValues('Region', 'Nowhere')])]);
    await runner.clickNext();
    assert.deepEqual(takeWarnings(), [
        'Tour "Demo", step 2, action 2 was skipped (Select Nowhere in Region): ' +
            'Error: the field has no value Nowhere',
    ]);
});

test('a long list of missing values is cut in the log', async () => {
    const many = Array.from({ length: 14 }, (_none, i) => `no${i}`);
    await startWith(selectValues('Region', ['North', ...many, 'no0'].join(';')));
    assertWarned(/the field has no value no0, .*, no9 and 4 more$/);
});

/** Searches, with what they select when nothing else is selected. */
const SEARCHES = [
    ['Region', 'N*', 'North, Northwest'],
    ['Region', '(North|East)', 'North, East'],
    ['Region', 'north', 'North'],
    ['Year', '>=2025', '2025, 2026'],
    ['Year', 2025, '2025'],
    ['Year', "='>=' & Max(Year)", '2026'],
    ['Day', '>=2025-01-01<=2025-12-31', '2025-02-15, 2025-03-15'],
    ['Region', "='=Sum(Sales)>500'", 'South, West'],
    // Only here is a variable expanded: 5 times the sales has to be more than 2025
    ['Region', "='=Sum(Sales)*5>$' & '(vYear)'", 'South, East, West'],
    ['Note', '*$(*', 'a$(b)c, $(vYear)'],
    ['Note', 'a$(b)c', 'a$(b)c'],
    ['Note', '"a;b"', 'a;b'],
    // In double quotes it is the same search, in single quotes an exact value
    ['Region', '"n*"', 'North, Northwest'],
    ['Region', '"North', 'North'],
    ['Region', "'North'", 'North'],
    ['Note', "'x*y'", 'x*y'],
    ['Note', "'it''s'", "it's"],
    ['Note', "'a$(b)c'", 'a$(b)c'],
    ['Note', '"$(vYear)"', '$(vYear)'],
    ['Note', '*"quoted"*', '"quoted"'],
];

/** Searches that find nothing, although something much like them is there. */
const FRUITLESS = [
    ['Region', "'north'"],
    ['Region', "'N*'"],
    ['Region', '"Nor"'],
    ['Region', '""'],
    ['Region', "'"],
    // Not x(y), which has another character instead of the $
    ['Note', '$(y)'],
    ['Note', "'$(y)'"],
];

for (const [field, search] of FRUITLESS) {
    test(`searching for ${JSON.stringify(search)} in ${field} finds nothing, and clears nothing`, async () => {
        useApp({ tables: [{ Region: ['North', 'South'], Note: ['x(y)', 'z'] }] });
        app.user.select(field, [field === 'Note' ? 'z' : 'South']);
        const before = app.selected();
        await startWith(selectMatching(field, search));
        assertWarned(/the search finds nothing in the field/);
        assert.deepEqual(app.selected(), before);
        assert.deepEqual(
            app.changes.filter((one) => one.startsWith('select ')),
            []
        );
    });
}

for (const [field, search, selected] of SEARCHES) {
    test(`searching for ${JSON.stringify(search)} in ${field} selects ${selected}`, async () => {
        await startWith(selectMatching(field, search));
        assert.deepEqual(app.selected(), { [field]: selected });
        assert.deepEqual(takeWarnings(), []);
        await close();
        assert.deepEqual(app.selected(), {});
    });
}

test('a search that finds only excluded values selects those, as in a filter pane', async () => {
    app.user.select('Region', ['North']);
    await startWith(selectMatching('Product', 'Sc*'));
    assert.deepEqual(app.selected(), { Product: 'Scarfs' });
    await close();
    assert.deepEqual(app.selected(), { Region: 'North' });
});

test('a search by expression sees what the field has now, unless it is cleared first', async () => {
    const search = selectMatching('Region', "='=Sum(Sales)>500'");
    app.user.select('Region', ['North']);
    await startWith(search);
    assertWarned(/the search finds nothing in the field/);
    assert.deepEqual(app.selected(), { Region: 'North' });
    runner.reset();
    await startWith(clearField('Region'), search);
    assert.deepEqual(app.selected(), { Region: 'South, West' });
});

test('what was selected by a search comes back as the values it had found', async () => {
    const field = await app.getField('Region');
    await field.select('N*');
    await startWith(clearAll);
    await close();
    assert.deepEqual(app.selected(), { Region: 'North, Northwest' });
});

// ---------------------------------------------------------------------------
// Fields that hold on to their selection
// ---------------------------------------------------------------------------

test('a locked field refuses all but a bookmark, and the log names it', async () => {
    for (const action of [
        selectValues('Region', 'East'),
        selectMatching('Region', 'E*'),
        clearField('Region'),
        // Nothing goes with both
        selectValues('Product', 'Scarfs'),
    ]) {
        runner.reset();
        useApp();
        app.user.select('Region', ['North']);
        app.user.lock('Region');
        app.user.select('Year', ['2024']);
        await startWith(action);
        assertWarned(
            /action 1 was skipped .*Qlik refused it, .* locked or always has one selected value: Region$/
        );
        assert.deepEqual(app.selected(), { Region: 'North (locked)', Year: '2024' });
    }
});

test('clearing all leaves locked fields and those with one value, and the log names them', async () => {
    app.user.alwaysOne('Left', '2');
    app.user.select('Region', ['North']);
    app.user.lock('Region');
    app.user.select('Year', ['2024']);
    app.user.select('Year', ['2025'], 'Compare');
    const before = app.selected();
    await startWith(clearAll);
    assert.deepEqual(app.selected(), { Left: '2', Region: 'North (locked)' });
    assert.deepEqual(takeWarnings(), [
        'Tour "Demo", step 1, action 1 (Clear all selections): a locked field, or one that always ' +
            'has one selected value, kept these from being cleared: Left, Region',
    ]);
    await close();
    assert.deepEqual(app.selected(), before);
    assert.deepEqual(takeWarnings(), []);
});

test('a bookmark replaces a locked selection, the log names the field, and the lock comes back', async () => {
    app.saveBookmark('b1', { select: { Region: ['West'] } });
    app.user.select('Region', ['North']);
    app.user.lock('Region');
    app.user.alwaysOne('Left', '2');
    app.user.select('Year', ['2024']);
    const before = app.selected();
    await startWith(applyBookmark('b1', 'The west'));
    assert.deepEqual(app.selected(), { Region: 'West', Left: '2' });
    assertWarned(
        /^Tour "Demo", step 1, action 1 \(Apply bookmark The west\): it also replaces .* locked fields: Region$/
    );
    await close();
    assert.deepEqual(app.selected(), before);
    assert.deepEqual(takeWarnings(), []);
});

test('if the engine does not say what clearing all has left, the log names the fields it keeps', async () => {
    app.user.alwaysOne('Left', '2');
    app.user.alwaysOne('Right', 'x');
    const clearing = app.clearAll;
    app.clearAll = async (...args) => {
        await clearing(...args);
        app.fail('layout of app', { code: 5 });
    };
    await startWith(clearAll);
    assert.deepEqual(app.unmet(), []);
    assertWarned(/kept these from being cleared: Left, Right$/);
    app.clearAll = clearing;
    await close();
});

test('a field that always has one value gets another one, and its own back', async () => {
    app.user.alwaysOne('Region', 'North');
    app.user.select('Year', ['2024']);
    const before = app.selected();
    await startWith(clearAll, selectValues('Region', 'South'), selectValues('Year', '2026'));
    assert.deepEqual(app.selected(), { Region: 'South', Year: '2026' });
    assertWarned(/kept these from being cleared: Region$/);
    await close();
    assert.deepEqual(app.selected(), before);
    assert.deepEqual(takeWarnings(), []);
});

test('selecting the one value such a field already has is no problem, and changes nothing', async () => {
    app.user.alwaysOne('Region', 'North');
    await startWith(selectValues('Region', 'North'));
    assert.deepEqual(takeWarnings(), []);
    assert.deepEqual(app.changes, []);
    // The tour has nothing to put back, so what the user does stays
    app.user.select('Year', ['2024']);
    await close();
    assert.deepEqual(app.selected(), { Region: 'North', Year: '2024' });
});

test('such a field takes a value that another selection excludes, which clears that one', async () => {
    app.user.alwaysOne('Region', 'North');
    app.user.select('Product', ['Hats']);
    const before = app.selected();
    await startWith(selectValues('Region', 'South'));
    assert.deepEqual(app.selected(), { Region: 'South' });
    await close();
    assert.deepEqual(app.selected(), before);
    assert.deepEqual(takeWarnings(), []);
});

test('the same value in an alternate state does not count as the one a field already has', async () => {
    app.user.alwaysOne('Region', 'South', 'Compare');
    await startWith(selectValues('Region', 'South'));
    assert.deepEqual(app.selected(), { Region: 'South', 'Compare Region': 'South' });
    await close();
    assert.deepEqual(app.selected(), { 'Compare Region': 'South' });
});

test('such a field refuses several values, none, and a search that finds several', async () => {
    for (const action of [
        selectValues('Region', 'North; South'),
        selectMatching('Region', 'N*'),
        clearField('Region'),
    ]) {
        runner.reset();
        useApp();
        app.user.alwaysOne('Region', 'North');
        await startWith(action);
        assertWarned(/Qlik refused it, .* always has one selected value: Region$/);
        assert.deepEqual(app.selected(), { Region: 'North' });
    }
});

test('a put-back that only meets a field with the right value already says nothing', async () => {
    app.user.alwaysOne('Region', 'North');
    await startWith(selectValues('Year', '2024'));
    await close();
    assert.ok(app.changes.includes('lowLevelSelect Region 0'));
    assert.deepEqual(takeWarnings(), []);
});

test('two such fields that exclude each other after a bookmark get their values back', async () => {
    app.user.alwaysOne('Left', '2');
    app.user.alwaysOne('Right', 'x');
    app.user.select('Region', ['North']);
    const before = app.selected();
    // No row has both. So clearing all does nothing, and the first of the two
    // can't be selected until the second is
    app.saveBookmark('b1', {
        select: { Left: ['1'], Right: ['z'], Product: ['Hats'] },
        locked: ['Product'],
    });
    await startWith(applyBookmark('b1'), clearAll);
    assert.deepEqual(app.selected(), { Left: '1', Right: 'z', Product: 'Hats (locked)' });
    assertWarned(/kept these from being cleared: Left, Right, Product$/);
    await close();
    assert.deepEqual(app.selected(), before);
    assert.deepEqual(takeWarnings(), []);
});

test('two such fields that excluded each other before the tour give no warning', async () => {
    app.user.alwaysOne('Left', '2');
    app.user.alwaysOne('Right', 'x');
    app.saveBookmark('own', { select: { Left: ['1'], Right: ['z'] } });
    await app.applyBookmark('own');
    app.user.select('Region', ['North']);
    const before = app.selected();
    await startWith(selectValues('Region', 'South'));
    assert.deepEqual(app.selected(), { ...before, Region: 'South' });
    await close();
    // The engine refuses both, although they have their values
    assert.deepEqual(app.selected(), before);
    assert.deepEqual(takeWarnings(), []);
});

test('if two such fields keep each other from getting their values back, the log names them', async () => {
    app.user.alwaysOne('Left', '1');
    app.user.alwaysOne('Right', 'x');
    app.user.select('Region', ['North']);
    app.saveBookmark('b1', { select: { Left: ['3'], Right: ['y'] } });
    await startWith(applyBookmark('b1'));
    await close();
    assert.deepEqual(app.selected(), { Left: '3', Right: 'y', Region: 'North' });
    assertWarned(
        /^Tour "Demo": could not put back the selections: Error: Qlik refused Left, Right$/
    );
});

test('a locked field that they keep from being cleared gets its values and lock back', async () => {
    app.user.alwaysOne('Left', '2');
    app.user.alwaysOne('Right', 'x');
    app.saveBookmark('own', {
        select: { Left: ['1'], Right: ['z'], Region: ['North'], '=Year*2': ['4048'] },
        locked: ['Region', '=Year*2'],
    });
    await app.applyBookmark('own');
    const before = app.selected();
    app.saveBookmark('b1', {
        select: { Region: ['North'], '=Year*2': ['4050'] },
        locked: ['Region', '=Year*2'],
    });
    app.saveBookmark('b2', {
        select: { Region: ['North', 'South'], '=Year*2': ['4048'] },
        locked: ['Region', '=Year*2'],
    });
    for (const id of ['b1', 'b2']) {
        runner.reset();
        await startWith(applyBookmark(id));
        assert.notDeepEqual(app.selected(), before);
        takeWarnings();
        await close();
        assert.deepEqual(app.selected(), before);
        assert.deepEqual(takeWarnings(), []);
    }
});

test('if such fields keep a lock, or a selection in the default state, the log names the field', async () => {
    const bookmark = { select: { Region: ['North'] }, locked: ['Region'] };
    for (const [region, state, action] of [
        // The tour leaves it locked, or selected where only the other state had something
        ['North', '$', applyBookmark('b1')],
        ['East', 'Compare', selectValues('Region', 'North')],
    ]) {
        runner.reset();
        useApp();
        app.user.alwaysOne('Left', '2');
        app.user.alwaysOne('Right', 'x');
        app.saveBookmark('own', { select: { Left: ['1'], Right: ['z'] } });
        app.saveBookmark('b1', bookmark);
        await app.applyBookmark('own');
        app.user.select('Region', [region], state);
        await startWith(action);
        await close();
        assertWarned(/could not put back the selections: Error: Qlik refused Region$/);
    }
});

test('a locked field that only a bookmark can lock beside such a field is logged when it is lost', async () => {
    app.user.alwaysOne('Left', '1');
    // No row has both
    app.saveBookmark('own', { select: { Right: ['z'] }, locked: ['Right'] });
    await app.applyBookmark('own');
    assert.deepEqual(app.selected(), { Left: '1', Right: 'z (locked)' });
    app.saveBookmark('b1');
    await startWith(applyBookmark('b1'));
    takeWarnings();
    await close();
    assert.deepEqual(app.selected(), { Left: '1' });
    assertWarned(
        /could not put back the selections: Error: Qlik refused Right, the lock of Right$/
    );
});

test('a lock that the engine refuses to put back is logged', async () => {
    app.user.select('Region', ['North']);
    app.user.lock('Region');
    const { getField } = app;
    app.getField = async (...args) => {
        const field = await getField(...args);
        return args[0] === 'Region' ? { ...field, lock: async () => false } : field;
    };
    app.saveBookmark('b1', { select: { Year: ['2025'] } });
    await startWith(applyBookmark('b1'));
    takeWarnings();
    await close();
    assert.deepEqual(app.selected(), { Region: 'North' });
    assertWarned(/could not put back the selections: Error: Qlik refused the lock of Region$/);
});

test('if they keep another field from being cleared, the log names that one', async () => {
    app.user.alwaysOne('Left', '2');
    app.user.alwaysOne('Right', 'x');
    app.saveBookmark('own', { select: { Left: ['1'], Right: ['z'] } });
    await app.applyBookmark('own');
    await startWith(selectValues('Region', 'North'));
    await close();
    assertWarned(/could not put back the selections: Error: Qlik refused Region$/);
});

test('hidden, calculated and calendar fields come back too, with their locks', async () => {
    app.user.select('_Team', ['Red']);
    app.user.select('=Year*2', ['4050', '4052']);
    app.user.lock('=Year*2');
    app.user.select('Day.autoCalendar.Year', ['2025'], 'Compare');
    const before = app.selected();
    assert.deepEqual(before, {
        _Team: 'Red',
        '=Year*2': '4050, 4052 (locked)',
        'Compare =Year(Day)': '2025',
    });
    for (let round = 0; round < 2; round++) {
        runner.reset();
        app.saveBookmark('b1');
        await startWith(applyBookmark('b1'));
        assertWarned(/locked fields: =Year\*2$/);
        assert.deepEqual(app.selected(), {});
        await close();
        assert.deepEqual(app.selected(), before);
        assert.deepEqual(takeWarnings(), []);
        // One for each calculated field stays, for the next put-back
        assert.deepEqual(objectCounts(), { CalculatedField: 2, Reader: 2 });
    }
});

test('a calculated field that could not be prepared once is tried again by the next action', async () => {
    app.user.select('=Year*2', ['4050']);
    const { createSessionObject } = app;
    app.createSessionObject = async (definition) => {
        if (definition.qInfo.qType !== 'CalculatedField') return createSessionObject(definition);
        app.createSessionObject = createSessionObject;
        throw Object.assign(new Error('not now'), { code: 5 });
    };
    await startWith(clearAll, selectValues('Region', 'East'));
    assertWarned(/action 1 was skipped .*not now/);
    await close();
    assert.deepEqual(app.selected(), { '=Year*2': '4050' });
});

test('a calculated field is asked for again if the engine drops the call', async () => {
    app.user.select('=Year*2', ['4050']);
    const { createSessionObject } = app;
    app.createSessionObject = async (definition) => {
        if (definition.qInfo.qType !== 'CalculatedField') return createSessionObject(definition);
        app.createSessionObject = createSessionObject;
        throw Object.assign(new Error('dropped'), { code: 15 });
    };
    await startWith(clearAll);
    assert.deepEqual(app.selected(), {});
    assert.deepEqual(takeWarnings(), []);
    await close();
    assert.deepEqual(app.selected(), { '=Year*2': '4050' });
});

// ---------------------------------------------------------------------------
// Many values
// ---------------------------------------------------------------------------

/**
 * A field with many values.
 *
 * @param {number} length - How many.
 * @returns {{tables: object[]}} The model of an app that has it, and `Region`.
 */
const manyKeys = (length) => ({
    tables: [
        { Key: Array.from({ length }, (_none, i) => `K${i}`) },
        { Region: ['North', 'South'] },
    ],
});

test('more values than fit in one answer are found, and put back', async () => {
    useApp(manyKeys(25000));
    const keys = Array.from({ length: 21000 }, (_none, i) => `K${i + 3000}`);
    app.user.select('Key', keys);
    app.during('getHyperCubeData', () => app.user.set('vYear', '1999'));
    await startWith(selectValues('Key', keys.slice(0, 12000).join(';')));
    assert.deepEqual(app.selected(), { Key: '12000 values' });
    assert.deepEqual(app.unmet(), []);
    await close();
    assert.deepEqual(app.selected(), { Key: '21000 values' });
    const [{ elements }] = await runner.readSelections(app);
    assert.ok(
        runner.sameElements(
            elements,
            keys.map((_key, i) => i + 3000)
        )
    );
    assert.deepEqual(takeWarnings(), []);
});

test('only the values that are looked for are read, not the whole field', async () => {
    useApp(manyKeys(25000));
    await startWith(selectValues('Key', 'K24000'));
    assert.deepEqual(app.selected(), { Key: 'K24000' });
    assert.ok(!app.calls.includes('getHyperCubeData'));
});

test('100,000 selected values in a field are noted and put back', async () => {
    useApp(manyKeys(runner.MAX_NOTED_VALUES));
    app.user.select('Key');
    await startWith(clearAll);
    assert.deepEqual(app.selected(), {});
    await close();
    assert.deepEqual(app.selected(), { Key: '100000 values' });
    assert.deepEqual(takeWarnings(), []);
});

test('an action is skipped if more than 100,000 values are selected in a field', async () => {
    useApp(manyKeys(runner.MAX_NOTED_VALUES + 1));
    app.user.select('Key');
    await startWith(selectValues('Region', 'North'));
    assertWarned(/was skipped .*more than 100000 values are selected in Key, too many to put back/);
    assert.deepEqual(app.selected(), { Key: '100001 values' });
    assert.ok(!app.calls.includes('getListObjectData'), 'they are not even read');
});

test('so it is if the user selects that many while the selections are read', async () => {
    useApp(manyKeys(runner.MAX_NOTED_VALUES + 1));
    app.user.select('Region', ['North']);
    app.during('getListObjectData', () => app.user.select('Key'));
    await startWith(clearAll);
    assert.deepEqual(app.unmet(), []);
    assertWarned(/was skipped .*more than 100000 values are selected in Key, too many to put back/);
    assert.equal(app.selected().Key, '100001 values');
});

// ---------------------------------------------------------------------------
// What the user does meanwhile
// ---------------------------------------------------------------------------

test('closing the tour at any moment leaves what the user had', async () => {
    let turns = 0;
    let busy = true;
    while (busy) {
        runner.reset();
        useApp();
        app.user.select('Region', ['North']);
        await start([step('One'), step('Two', [selectValues('Year', '2025')])]);
        const moving = runner.clickNext().then(() => (busy = false));
        // Each turn of the microtask queue is a moment between two things the tour does
        for (let i = 0; i < turns; i++) await null;
        const wasBusy = busy;
        runner.closeByUser();
        await moving;
        await settle();
        await runner.putBacksDone();
        assert.deepEqual(app.selected(), { Region: 'North' }, `after ${turns} turns`);
        busy = wasBusy;
        turns++;
    }
    assert.ok(turns > 20, `${turns} moments tried`);
});

test('a selection that is open in a chart is confirmed, and counts as the user’s', async () => {
    app.user.openSelection('Region', ['North']);
    await startWith(selectValues('Year', '2024'));
    assert.deepEqual(app.selected(), { Region: 'North', Year: '2024' });
    assert.equal(app.user.hasOpenSelection(), false);
    await close();
    assert.deepEqual(app.selected(), { Region: 'North' });
    assert.deepEqual(takeWarnings(), []);
});

test('an action that finds nothing leaves a selection in a chart open', async () => {
    app.user.openSelection('Region', ['North']);
    await startWith(selectValues('Year', '1999'), selectMatching('Year', '9*'));
    assert.equal(app.user.hasOpenSelection(), true);
});

test('a selection that is open in a chart when the tour ends is dropped', async () => {
    app.user.select('Region', ['North']);
    await startWith(selectValues('Year', '2024'));
    app.user.openSelection('Product', ['Hats']);
    await close();
    assert.deepEqual(app.selected(), { Region: 'North' });
    assert.equal(app.user.hasOpenSelection(), false);
    assert.deepEqual(takeWarnings(), []);
});

test('if an open selection cannot be confirmed, the log has the reason', async () => {
    app.user.openSelection('Region', ['North']);
    app.fail('abortModal', { code: 5 });
    await startWith(selectValues('Year', '2024'));
    assertWarned(/was skipped .*Function not allowed/);
    // Nor does it matter when nothing is open
    await app.abortModal(true);
    app.fail('abortModal', { code: 5 });
    runner.reset();
    await startWith(selectValues('Year', '2024'));
    assert.deepEqual(app.selected(), { Region: 'North', Year: '2024' });
    app.fail('abortModal', { code: 5 });
    await close();
    assert.deepEqual(app.selected(), { Region: 'North' });
    assert.deepEqual(takeWarnings(), []);
});

test('closing the tour while a value is looked up leaves a selection in a chart open', async () => {
    await start([step('One'), step('Two', [selectValues('Year', '2024')])]);
    const answers = app.holdAnswers('layout of FieldValues');
    const moving = runner.clickNext();
    await answers.called();
    app.user.openSelection('Region', ['North']);
    runner.closeByUser();
    answers.release();
    await moving;
    await settle();
    assert.equal(app.user.hasOpenSelection(), true);
    assert.deepEqual(app.selected(), { Region: 'North' });
});

/** The calls that read what is selected. */
const SELECTION_READS = [
    'layout of app',
    'createSessionObject',
    'applyPatches',
    'layout of CurrentSelections',
    'layout of FieldValues',
    'getListObjectData',
    'getField',
];

for (const name of SELECTION_READS) {
    test(`what the user selects during ${name} stays after the tour`, async () => {
        app.user.select('Region', ['North', 'South']);
        // clearAll itself reads nothing else than the selections
        app.during(name, () => app.user.select('Year', ['2025']));
        await startWith(clearAll);
        assert.deepEqual(app.unmet(), []);
        assert.deepEqual(app.selected(), {});
        await close();
        assert.deepEqual(app.selected(), { Region: 'North, South', Year: '2025' });
        assert.deepEqual(takeWarnings(), []);
    });
}

test('another value instead of one selected, with the count the same, is noticed by its field', async () => {
    app.user.select('Region', ['North']);
    app.during('getListObjectData', () => {
        app.user.clear('Region');
        app.user.select('Product', ['Hats']);
    });
    await startWith(clearAll);
    await close();
    assert.deepEqual(app.selected(), { Product: 'Hats' });
});

test('what the user selects while the selections are read is theirs, in an app with many states too', async () => {
    const model = { states: ['Compare', 'B', 'C', 'D', 'E'] };
    let tried = 0;
    for (const name of ['applyPatches', 'layout of CurrentSelections', 'getListObjectData']) {
        // Another value of a field that always has one doesn't change how many there are
        for (const [field, value] of [
            ['Region', 'South'],
            ['Year', '2024'],
        ]) {
            for (let nth = 1; nth <= 12; nth++) {
                runner.reset();
                useApp(model);
                app.user.alwaysOne('Region', 'North');
                app.user.select('Product', ['Hats'], 'E');
                let count = 0;
                let isBefore = false;
                app.during(
                    name,
                    () => {
                        count += 1;
                        if (count !== nth || app.calls.includes('clearAll')) return;
                        isBefore = true;
                        app.user.select(field, [value]);
                    },
                    Infinity
                );
                await startWith(clearAll);
                await close();
                if (!isBefore) continue;
                tried += 1;
                assert.equal(app.selected()[field], value, `${name} ${nth}`);
                assert.equal(app.selected()['E Product'], 'Hats', `${name} ${nth}`);
            }
        }
    }
    assert.ok(tried > 10, `${tried} moments`);
});

test('selected values that are missing from an answer are asked for again', async () => {
    app.user.select('Region', ['North', 'South']);
    const { createSessionObject } = app;
    let isMissing = true;
    app.createSessionObject = async (definition) => {
        const object = await createSessionObject(definition);
        return {
            ...object,
            getListObjectData: async (...args) => {
                if (!isMissing) return object.getListObjectData(...args);
                isMissing = false;
                return [{ qMatrix: [] }];
            },
        };
    };
    await startWith(clearAll);
    assert.equal(isMissing, false);
    await close();
    assert.deepEqual(app.selected(), { Region: 'North, South' });
});

test('if the selections change each time they are read, the action is skipped', async () => {
    app.user.select('Region', ['North']);
    let calls = 0;
    app.during(
        'getListObjectData',
        () => {
            // The next try of the same call gets its answer
            calls += 1;
            if (calls % 2 === 1) app.user.select('Year', [calls % 4 === 1 ? '2024' : '2025']);
            if (calls % 4 === 1) app.user.select('Product', ['Shoes']);
            else if (calls % 2 === 1) app.user.clear('Product');
        },
        Infinity
    );
    await startWith(clearAll);
    assertWarned(/was skipped \(Clear all selections\): Error: the selections could not be read/);
    assert.ok(!app.changes.includes('clearAll'));
});

test('what the user selects after the change goes at the end, and in a tour that keeps it stays', async () => {
    for (const [whenTourEnds, after] of [
        ['restore', USERS],
        ['keep', { Product: 'Hats', Year: '2024' }],
    ]) {
        runner.reset();
        useApp();
        selectAsUser();
        await start([step('One', [clearAll, selectValues('Year', '2024')])], { whenTourEnds });
        app.user.select('Product', ['Hats']);
        await close();
        assert.deepEqual(app.selected(), after);
    }
});

test('a tour that only sets variables never touches the selections', async () => {
    selectAsUser();
    await startWith(set('vYear', '1'));
    app.user.select('Year', ['2025']);
    await close();
    assert.deepEqual(app.selected(), { ...USERS, Year: '2025' });
    assert.deepEqual(app.changes, ['set vYear=1', 'set vYear=2025']);
});

// ---------------------------------------------------------------------------
// Refused, rejected, and given up
// ---------------------------------------------------------------------------

test('after a refusal there is nothing to put back, so what the user selects later stays', async () => {
    app.user.select('Region', ['North']);
    app.user.lock('Region');
    app.saveBookmark('b1', { select: { Region: ['West'] }, variables: { vMeasure: 'Margin' } });
    // Deleted right before it is applied
    app.during('getVariableByName', () => app.user.deleteBookmark('b1'));
    await startWith(
        selectValues('Region', 'South'),
        selectMatching('Region', 'S*'),
        clearField('Region'),
        applyBookmark('b1')
    );
    assert.equal(takeWarnings().filter((text) => text.includes('Qlik refused it')).length, 4);
    app.changes.length = 0;
    app.user.select('Year', ['2025']);
    app.user.set('vMeasure', 'Cost');
    await close();
    assert.deepEqual(app.changes, []);
    assert.deepEqual(app.selected(), { Region: 'North (locked)', Year: '2025' });
    assert.equal(app.valueOf('vMeasure'), 'Cost');
});

test('a refusal takes back only its own note, not that of an earlier action', async () => {
    app.user.select('Region', ['North']);
    app.user.lock('Region');
    await startWith(selectValues('Year', '2025'), selectValues('Region', 'South'));
    assertWarned(/action 2 was skipped .*Qlik refused it/);
    await close();
    assert.deepEqual(app.selected(), { Region: 'North (locked)' });
});

test('after an error there may be something to put back, so the selections are', async () => {
    app.user.select('Region', ['North']);
    app.fail('lowLevelSelect', { code: 5 });
    await startWith(selectValues('Year', '2025'));
    assertWarned(/was skipped .*Error 5/);
    app.user.select('Year', ['2024']);
    await close();
    assert.deepEqual(app.selected(), { Region: 'North' });
});

test('a change with no answer is given up after 5 s, and is still put back', async () => {
    await withFakeTimers(async () => {
        selectAsUser();
        const answers = app.holdAnswers('lowLevelSelect');
        const starting = startWith(selectValues('Region', 'West'), selectValues('Year', '2026'));
        await answers.called();
        mock.timers.tick(runner.ACTION_TIMEOUT_MS);
        await starting;
        assertWarned(/action 1 was skipped \(Select West in Region\):.*no answer within 5000 ms/);
        // The engine has done it all the same, and isn't asked for the next one
        assert.deepEqual(app.selected(), { ...USERS, Region: 'West' });
        assert.deepEqual(titles(), ['One']);
        answers.release();
        await settle();
        assert.deepEqual(app.changes, ['lowLevelSelect Region 3']);
        assert.deepEqual(takeWarnings(), []);
        await close();
        assert.deepEqual(app.selected(), USERS);
        assert.deepEqual(takeWarnings(), []);
    });
});

test('a refusal that comes after the 5 s still takes the note back', async () => {
    await withFakeTimers(async () => {
        app.user.select('Region', ['North']);
        app.user.lock('Region');
        const answers = app.holdAnswers('lowLevelSelect');
        const starting = startWith(selectValues('Region', 'West'));
        await answers.called();
        mock.timers.tick(runner.ACTION_TIMEOUT_MS);
        await starting;
        answers.release();
        await settle();
        app.user.select('Year', ['2025']);
        await close();
        assert.deepEqual(app.selected(), { Region: 'North (locked)', Year: '2025' });
    });
});

test('what is only to be told about an action is not, once it was given up', async () => {
    await withFakeTimers(async () => {
        app.user.select('Region', ['North']);
        app.user.lock('Region');
        const answers = app.holdAnswers('clearAll');
        const starting = startWith(clearAll);
        await answers.called();
        mock.timers.tick(runner.ACTION_TIMEOUT_MS);
        await starting;
        assertWarned(/no answer within 5000 ms/);
        answers.release();
        await settle();
        assert.deepEqual(takeWarnings(), []);
    });
});

/** Each call that reads something before the selections change, by the action that makes it. */
const READS = {
    'select values by a formula': [
        selectValues('Day', '=Num(Max({1} Day))'),
        ['checkExpression', 'evaluateEx', ...SELECTION_READS],
    ],
    'select matching values': [selectMatching('Year', '>=2025'), ['getField', 'evaluateEx']],
    'select matching values that look like a variable': [
        selectMatching('Note', '*$(*'),
        ['searchListObjectFor', 'layout of FieldValues'],
    ],
    'clear a field': [clearField('Region'), ['getField']],
    'apply a bookmark': [
        applyBookmark('b1'),
        [
            'getBookmark',
            'layout of bookmark',
            'getVariableByName',
            'raw content',
            'layout of variable',
        ],
    ],
};

/** The user's selections and a bookmark with a variable, for those actions. */
function prepareReads() {
    selectAsUser();
    app.saveBookmark('b1', { select: { Year: ['2024'] }, variables: { vMeasure: 'Margin' } });
}

for (const [what, [action, reads]] of Object.entries(READS)) {
    test(`${what}: a call dropped because a variable is set meanwhile is made again`, async () => {
        for (const name of reads) {
            runner.reset();
            useApp();
            prepareReads();
            app.during(name, () => app.user.set('vYear', '1999'));
            await startWith(action);
            assert.deepEqual(app.unmet(), [], `${name} is called`);
            assert.notDeepEqual(app.selected(), USERS, name);
            await close();
            assert.deepEqual(app.selected(), USERS, name);
            assert.equal(app.valueOf('vMeasure'), 'Sales');
            assert.deepEqual(takeWarnings(), [], name);
        }
    });

    test(`${what}: if a call is dropped each time, the action is skipped and nothing changes`, async () => {
        await withFakeTimers(async () => {
            for (const name of reads) {
                runner.reset();
                useApp();
                prepareReads();
                app.fail(name, { times: Infinity });
                const starting = startWith(action);
                for (const pause of runner.RETRY_PAUSES_MS) {
                    await settle();
                    mock.timers.tick(pause);
                }
                await starting;
                assertWarned(/action 1 was skipped .*Error 15/);
                assert.deepEqual(app.selected(), USERS, name);
                assert.deepEqual(app.changes, [], name);
                assert.deepEqual(titles(), ['One']);
            }
        });
    });

    test(`${what}: a late answer to any call changes nothing once the 5 s are over`, async () => {
        await withFakeTimers(async () => {
            for (const name of reads) {
                runner.reset();
                useApp();
                prepareReads();
                await start([step('One'), step('Two', [action, set('vYear', '1')])]);
                const answers = app.holdAnswers(name);
                const moving = runner.clickNext();
                await answers.called();
                mock.timers.tick(runner.ACTION_TIMEOUT_MS);
                await moving;
                assertWarned(/action 1 was skipped .*no answer within 5000 ms/);
                answers.release();
                await settle();
                assert.deepEqual(app.changes, [], name);
                assert.deepEqual(app.selected(), USERS, name);
                assert.deepEqual(titles(), ['One', 'Two']);
                await close();
                assert.deepEqual(app.changes, [], name);
                assert.deepEqual(takeWarnings(), [], name);
            }
        });
    });

    test(`${what}: closing the tour during any call before the change leaves all as it was`, async () => {
        for (const name of reads) {
            runner.reset();
            useApp();
            prepareReads();
            await start([step('One'), step('Two', [action, set('vYear', '1')])]);
            const answers = app.holdAnswers(name);
            const moving = runner.clickNext();
            await answers.called();
            runner.closeByUser();
            answers.release();
            await moving;
            await settle();
            assert.deepEqual(app.changes, [], name);
            assert.deepEqual(app.selected(), USERS, name);
            assert.deepEqual(titles(), ['One', 'destroyed']);
            assert.deepEqual(takeWarnings(), [], name);
        }
    });
}

test('only an action that was carried out counts as a change that a target has to show', async () => {
    const run = (...actions) =>
        runner.runStepActions(step('One', actions), {
            app,
            isWanted: () => true,
            label: 'Step',
            note: () => () => {},
        });
    assert.equal(await run(selectValues('Region', 'Nowhere')), false);
    assert.equal(await run(selectValues('Region', 'Nowhere'), clearField('Region')), true);
});

test('a user without access is told so at once, without more tries', async () => {
    app.fail('getField', { code: 5, times: Infinity });
    await startWith(selectValues('Region', 'North'));
    assertWarned(/was skipped .*Error 5/);
    assert.equal(app.calls.filter((name) => name === 'getField').length, 1);
});

test('what is not there is recognized in each way the engine and its clients say so', async () => {
    const actions = [selectValues('Regoin', 'North'), clearField('Regoin'), applyBookmark('b9')];
    const ways = {
        'a code of enigma.js': {},
        'the code of the engine': { missingCode: 2 },
        "Sense's own wrapper": { wrapsErrors: true },
        'an empty answer': { getField: async () => null, getBookmark: async () => undefined },
    };
    for (const [name, way] of Object.entries(ways)) {
        runner.reset();
        useApp();
        Object.assign(app, way);
        await startWith(...actions);
        const warnings = takeWarnings();
        assert.equal(warnings.length, 3, name);
        assert.match(warnings[0], /the app has no field with that name$/, name);
        assert.match(warnings[1], /the app has no field with that name$/, name);
        assert.match(warnings[2], /no bookmark with the ID b9 that this user can see$/, name);
    }
});

// ---------------------------------------------------------------------------
// Moving through a tour, and its end
// ---------------------------------------------------------------------------

/** What the user has on each of the steps below. */
const ON_STEPS = [
    { ...USERS, Year: '2025' },
    { 'Compare Region': 'East', Year: '2025' },
    { 'Compare Region': 'East', Year: '2025' },
    { Product: 'Hats' },
];

/** Four steps: the third changes nothing, the last does twice. */
const fourSteps = () => [
    step('One', [selectValues('Year', '2025')]),
    step('Two', [clearField('Region'), set('vYear', '2')]),
    step('Three'),
    step('Four', [clearAll, selectValues('Product', 'Hats'), set('vYear', '4')]),
];

test('Previous puts back what each step had, step by step, and Next selects again', async () => {
    selectAsUser();
    await start(fourSteps());
    for (const on of ON_STEPS.slice(1)) {
        await runner.clickNext();
        assert.deepEqual(app.selected(), on);
    }
    assert.equal(app.valueOf('vYear'), '4');
    for (const on of ON_STEPS.slice(0, -1).toReversed()) {
        await runner.clickPrevious();
        assert.deepEqual(app.selected(), on);
    }
    assert.equal(app.valueOf('vYear'), '2025');
    await runner.clickNext();
    assert.deepEqual(app.selected(), ON_STEPS[1]);
    assert.deepEqual(titles(), ['One', 'Two', 'Three', 'Four', 'Three', 'Two', 'One', 'Two']);
    await close();
    assert.deepEqual(app.selected(), USERS);
    assert.deepEqual(takeWarnings(), []);
});

test('Previous puts back the selections from right before the step, the user’s own included', async () => {
    await start(fourSteps());
    app.user.select('Region', ['South']);
    await runner.clickNext();
    await runner.clickPrevious();
    assert.deepEqual(app.selected(), { Region: 'South', Year: '2025' });
    await close();
    assert.deepEqual(app.selected(), {});
});

/** How a tour ends from its last step. */
const ENDINGS = {
    Done: () => runner.clickNext(),
    'the close button': () => runner.closeByUser(),
    'leaving the sheet': () => {
        runner.sheet.id = 'sheet2';
        runner.closeTourForSheet('sheet1');
    },
};

for (const [name, end] of Object.entries(ENDINGS)) {
    for (const whenTourEnds of ['restore', 'keep']) {
        const keeps = whenTourEnds === 'keep';
        test(`${name} ${keeps ? 'keeps' : 'puts back'} the selections in a tour set to ${whenTourEnds}`, async () => {
            selectAsUser();
            await start(fourSteps(), { whenTourEnds });
            for (let i = 0; i < 3; i++) await runner.clickNext();
            app.changes.length = 0;
            await end();
            await settle();
            assert.equal(titles().at(-1), 'destroyed');
            assert.deepEqual(app.selected(), keeps ? ON_STEPS.at(-1) : USERS);
            assert.equal(app.valueOf('vYear'), keeps ? '4' : '2025');
            if (keeps) assert.deepEqual(app.changes, []);
            // However many times the tour changed them
            else assert.equal(app.changes.filter((one) => one.startsWith('clearAll')).length, 1);
            assert.deepEqual(takeWarnings(), []);
        });
    }
}

test('closing the tour while a selection has no answer yet puts it back at once', async () => {
    selectAsUser();
    await start([step('One'), step('Two', [clearAll, selectValues('Year', '2024')])]);
    const answers = app.holdAnswers('clearAll');
    const moving = runner.clickNext();
    await answers.called();
    assert.deepEqual(app.selected(), {});
    runner.closeByUser();
    assert.deepEqual(app.selected(), USERS);
    answers.release();
    await moving;
    await settle();
    assert.deepEqual(app.selected(), USERS);
    assert.deepEqual(titles(), ['One', 'destroyed']);
});

test('closing the tour while Previous is putting selections back ends with the first ones', async () => {
    for (const ones of [['Left'], ['Left', 'Right']]) {
        runner.reset();
        useApp();
        app.user.alwaysOne('Left', '2');
        app.user.select('Right', ['x']);
        if (ones.includes('Right')) app.user.alwaysOne('Right', 'x');
        app.user.select('Region', ['North']);
        const before = app.selected();
        await start([
            step('One', [selectValues('Left', '1'), selectValues('Region', 'South; East')]),
            step('Two', [selectValues('Region', 'West')]),
        ]);
        await runner.clickNext();
        const answers = app.holdAnswers('clearAll');
        const moving = runner.clickPrevious();
        await answers.called();
        runner.closeByUser();
        assert.deepEqual(app.selected(), before);
        answers.release();
        await moving;
        await settle();
        assert.deepEqual(app.selected(), before);
        // The first put-back finds other values than its own by now, which is right
        assert.deepEqual(takeWarnings(), []);
    }
});

test('nor does one that is replaced log two such fields that excluded each other before the tour', async () => {
    app.user.alwaysOne('Left', '2');
    app.user.alwaysOne('Right', 'x');
    app.saveBookmark('own', { select: { Left: ['1'], Right: ['z'] } });
    await app.applyBookmark('own');
    app.user.select('Region', ['North']);
    const before = app.selected();
    await start([
        step('One', [selectValues('Region', 'South')]),
        step('Two', [selectValues('Region', 'West')]),
    ]);
    await runner.clickNext();
    const answers = app.holdAnswers('clearAll');
    const moving = runner.clickPrevious();
    await answers.called();
    runner.closeByUser();
    answers.release();
    await moving;
    await settle();
    assert.deepEqual(app.selected(), before);
    assert.deepEqual(takeWarnings(), []);
});

test('a put-back whose clearing alone fails is logged too', async () => {
    app.user.select('Region', ['North']);
    await startWith(selectValues('Year', '2025'));
    app.fail('clearAll', { code: 1 });
    await close();
    assertWarned(/^Tour "Demo": could not put back the selections: Error: Error 1$/);
    assert.deepEqual(app.selected(), { Region: 'North', Year: '2025' });
});

test('a put-back that fails is logged, and made again when the tour ends', async () => {
    selectAsUser();
    await start([step('One'), step('Two', [selectValues('Region', 'West')])]);
    await runner.clickNext();
    app.fail('clearAll', { code: 1 });
    app.fail('lowLevelSelect', { code: 1, times: 2 });
    await runner.clickPrevious();
    assertWarned(/^Tour "Demo": could not put back the selections: Error: Error 1$/);
    assert.deepEqual(app.selected(), { ...USERS, Region: 'West' });
    await close();
    assert.deepEqual(app.selected(), USERS);
    assert.deepEqual(takeWarnings(), []);
});

test('a tour started right after another one waits, and notes what was there before both', async () => {
    selectAsUser();
    await startWith(clearAll);
    const answers = app.holdAnswers('clearAll');
    runner.closeByUser();
    const second = start([step('Second', [selectValues('Region', 'West')])], { tourId: 't2' });
    await settle();
    assert.deepEqual(titles(), ['One', 'destroyed']);
    assert.deepEqual(app.selected(), USERS);
    answers.release();
    await second;
    assert.deepEqual(app.selected(), { ...USERS, Region: 'West' });
    await close();
    assert.deepEqual(app.selected(), USERS);
    assert.deepEqual(takeWarnings(), []);
});

/**
 * Take tours with random steps, and check that they give back what each step
 * had, and what the user had.
 *
 * @param {number} seed - For the random numbers. The same one gives the same tours.
 * @param {(app: object) => void} [prepare] - Does something with the app of each tour first.
 * @returns {Promise<string[]>} What each tour changed, and logged.
 */
async function takeRandomTours(seed, prepare = () => {}) {
    const random = (n) => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return Math.floor((seed / 4294967296) * n);
    };
    const pick = (list) => list[random(list.length)];
    const regions = ['North', 'South', 'East', 'West', 'Northwest'];
    const makers = [
        () => selectValues('Region', [pick(regions), pick(regions)].join(';')),
        () => selectValues('Product', pick(['Shoes', 'Hats;Coats', 'Scarfs', 'Ties'])),
        () => selectValues('Day.autoCalendar.Year', pick(['2024', '2025; 2026'])),
        () => selectMatching('Region', pick(['*o*', '*est', 'zz*', "='=Sum({1} Sales)>300'"])),
        () => selectMatching('Year', '>=2025'),
        () => clearField(pick(['Region', 'Year', 'Product', '_Team'])),
        () => clearAll,
        () => applyBookmark(pick(['b1', 'b2', 'b3'])),
        () => set(pick(['vMeasure', 'vYear', 'vTotal']), pick(['x', 7, '=Sum(Sales)'])),
    ];
    const look = () => ({
        ...app.selected(),
        ...Object.fromEntries(
            ['vMeasure', 'vYear', 'vTotal'].map((name) => [name, app.contentOf(name)])
        ),
    });
    const traces = [];
    let changed = 0;
    for (let round = 0; round < 150; round++) {
        runner.reset();
        useApp();
        prepare(app);
        app.saveBookmark('b1', { select: { Year: ['2026'] }, variables: { vMeasure: 'Margin' } });
        app.saveBookmark('b2', {
            select: { Region: ['South', 'East'], _Team: ['Red'] },
            compare: { Product: ['Hats'] },
            locked: ['Region'],
            variables: { vYear: 1, vTotal: 2 },
        });
        app.saveBookmark('b3');
        for (let i = random(4); i > 0; i--) {
            const [field, values] = pick([
                ['Region', regions],
                ['Year', ['2024', '2025', '2026']],
                ['=Year*2', ['4048', '4050']],
                ['_Team', ['Red', 'Blue']],
            ]);
            const state = pick(['$', '$', 'Compare']);
            if (`${app.selected()[field]}`.includes('locked')) continue;
            if (Object.values(app.selected()).some((text) => text.includes('locked'))) continue;
            app.user.select(field, [pick(values)], state);
            if (random(3) === 0) app.user.lock(field, state);
        }
        const before = look();
        const steps = Array.from({ length: 4 }, (_none, i) =>
            step(
                `${i}`,
                Array.from({ length: 1 + random(3) }, () => pick(makers)())
            )
        );
        await start(steps);
        const had = [look()];
        for (let move = 0; move < 8; move++) {
            // The engine often drops a call that reads
            if (random(3) === 0) {
                app.fail(pick(['layout of CurrentSelections', 'getListObjectData', 'getField']));
            }
            const at = had.length - 1;
            if (at > 0 && random(3) === 0) {
                await runner.clickPrevious();
                had.pop();
                assert.deepEqual(look(), had.at(-1), `round ${round}, back to step ${at}`);
            } else if (at < 3) {
                await runner.clickNext();
                had.push(look());
            }
        }
        if (JSON.stringify(look()) !== JSON.stringify(before)) changed += 1;
        await close();
        assert.deepEqual(look(), before, `round ${round}, ${JSON.stringify(steps)}`);
        const warnings = takeWarnings();
        assert.ok(!warnings.some((text) => text.includes('could not put back')));
        traces.push(JSON.stringify([titles(), app.changes, warnings]));
    }
    assert.ok(changed > 100, `${changed} tours changed something`);
    return traces;
}

test('tours with random steps give back what each step had, and what the user had', async () => {
    const traces = await takeRandomTours(366);
    // They do the same if the engine lets no session object be used more than once
    const without = await takeRandomTours(366, (one) =>
        one.fail('applyPatches', { code: 5, times: Infinity })
    );
    assert.deepEqual(traces, without);
});

// ---------------------------------------------------------------------------
// Bookmarks with variables
// ---------------------------------------------------------------------------

test('a bookmark sets its variables, and each gets back what it had, a formula included', async () => {
    useApp({
        variables: {
            vText: 'mine',
            vNumber: '',
            vEmpty: '',
            vFormula: '=Sum(Sales)',
            vSame: 'same',
            vSameNumber: '12',
            vOther: 'other',
        },
    });
    app.user.set('vNumber', 7);
    const names = ['vText', 'vNumber', 'vEmpty', 'vFormula', 'vSame', 'vSameNumber', 'vOther'];
    const look = () => names.map(app.contentOf);
    const before = look();
    app.saveBookmark('b1', {
        select: { Region: ['South'] },
        variables: {
            vText: 'kept',
            vNumber: 8,
            vEmpty: 'full',
            vFormula: 5,
            vSame: 'same',
            vSameNumber: 12,
            vGone: 'x',
        },
    });
    await startWith(applyBookmark('b1'));
    assert.deepEqual(look(), ['kept', '8|8', 'full', '=Sum(Sales)', 'same', '12|12', 'other']);
    assert.deepEqual(app.selected(), { Region: 'South' });
    app.changes.length = 0;
    await close();
    assert.deepEqual(look(), before);
    assert.deepEqual(app.selected(), {});
    // Those that the bookmark left as they were are not set
    assert.deepEqual(app.changes.filter((one) => one.startsWith('set ')).toSorted(), [
        'set vEmpty=',
        'set vNumber=7',
        'set vText=mine',
    ]);
    assert.deepEqual(takeWarnings(), []);
});

test('a variable that a bookmark holds as a formula stays as the user sets it', async () => {
    useApp({ variables: { vFormula: 'text', vEmpty: 'full' } });
    app.saveBookmark('b1', { variables: { vFormula: null, vEmpty: '' } });
    await startWith(applyBookmark('b1'));
    assert.equal(app.contentOf('vFormula'), 'text');
    assert.equal(app.contentOf('vEmpty'), '');
    // The tour has not changed the first one, so it has nothing to put back
    app.user.set('vFormula', 'new');
    await close();
    assert.equal(app.contentOf('vFormula'), 'new');
    assert.equal(app.contentOf('vEmpty'), 'full');
    assert.deepEqual(takeWarnings(), []);
});

test('a number with the same text as the one in the bookmark, or the other way round, counts as changed', async () => {
    (await app.getVariableByName('vYear')).setDualValue('12', 99);
    app.saveBookmark('b1', { variables: { vYear: 12 } });
    await startWith(applyBookmark('b1'));
    assert.equal(app.contentOf('vYear'), '12|12');
    await close();
    assert.equal(app.contentOf('vYear'), '12|99');
});

test('a variable changed by several steps and bookmarks goes back step by step', async () => {
    app.saveBookmark('b1', { variables: { vMeasure: 'Margin' } });
    app.saveBookmark('b2', { variables: { vMeasure: 'Cost' } });
    await start([
        step('One', [set('vMeasure', 'Tour')]),
        step('Two', [applyBookmark('b1')]),
        step('Three', [applyBookmark('b2')]),
        step('Four', [set('vMeasure', "='=Sum(Sales)'")]),
    ]);
    for (let i = 0; i < 3; i++) await runner.clickNext();
    assert.equal(app.contentOf('vMeasure'), '=Sum(Sales)');
    for (const had of ['Cost', 'Margin', 'Tour']) {
        await runner.clickPrevious();
        assert.equal(app.contentOf('vMeasure'), had);
    }
    await close();
    assert.equal(app.contentOf('vMeasure'), 'Sales');
});

test('a bookmark whose variables cannot be read is not applied', async () => {
    await withFakeTimers(async () => {
        app.saveBookmark('b1', { select: { Year: ['2024'] }, variables: { vMeasure: 'x' } });
        app.fail('getVariableByName', { code: 5 });
        await startWith(applyBookmark('b1'));
        assertWarned(/was skipped .*Error 5/);
        assert.deepEqual(app.changes, []);
    });
});

test('a bookmark without variables, or with a layout that lacks the list, is applied too', async () => {
    app.saveBookmark('b1', { select: { Year: ['2024'] } });
    const { getBookmark } = app;
    app.getBookmark = async (id) => ({ ...(await getBookmark(id)), getLayout: async () => ({}) });
    await startWith(applyBookmark('b1'));
    assert.deepEqual(app.selected(), { Year: '2024' });
    await close();
    assert.deepEqual(app.selected(), {});
});

/** Render an Onboard.qs object that publishes the state of its tours. */
async function renderWithState() {
    runner.followTourState(app, {
        qInfo: { qId: 'obj1' },
        tourState: { publish: true, prefix: 'vOnboard' },
    });
    await settle();
    app.changes.length = 0;
}

test('a bookmark that overwrites the state of the tour has it published again, in the same go', async () => {
    await renderWithState();
    app.saveBookmark('b1', {
        select: { Region: ['North'] },
        variables: { vOnboardState: 'old', vOnboardStepIndex: 9, vMeasure: 'Margin' },
    });
    await start([step('One'), step('Two', [applyBookmark('b1')])]);
    const answers = app.holdAnswers('applyBookmark');
    const moving = runner.clickNext();
    await answers.called();
    // Before the bookmark has its answer, so nothing is calculated with the old state
    assert.deepEqual(app.changes, [
        'set vOnboardState=1|2|t1|Demo',
        'set vOnboardState=2|2|t1|Demo',
        'applyBookmark b1',
        'set vOnboardState=2|2|t1|Demo',
    ]);
    assert.equal(app.valueOf('vOnboardStepIndex'), '2');
    answers.release();
    await moving;
    app.changes.length = 0;
    await close();
    // Idle last, and the state is never put back to that of a step
    assert.deepEqual(
        app.changes.filter((one) => one.startsWith('set ')),
        ['set vMeasure=Sales', 'set vOnboardState=0|0||']
    );
    assert.equal(app.valueOf('vOnboardTourRunning'), '0');
    assert.deepEqual(takeWarnings(), []);
});

test('a bookmark without the state does not publish it again', async () => {
    await renderWithState();
    app.saveBookmark('b1', { select: { Region: ['North'] }, variables: { vMeasure: 'Margin' } });
    await startWith(applyBookmark('b1'));
    assert.deepEqual(app.changes, ['set vOnboardState=1|1|t1|Demo', 'applyBookmark b1']);
});

test('a tour that does not publish treats a variable with that name as any other', async () => {
    useApp({ variables: { vOnboardState: 'mine' } });
    app.saveBookmark('b1', { variables: { vOnboardState: 'old' } });
    await startWith(applyBookmark('b1'));
    assert.equal(app.valueOf('vOnboardState'), 'old');
    await close();
    assert.equal(app.valueOf('vOnboardState'), 'mine');
});

test('a preview of a step selects, publishes again after a bookmark, and is put back', async () => {
    await renderWithState();
    selectAsUser();
    app.saveBookmark('b1', { select: { Year: ['2024'] }, variables: { vOnboardState: 'old' } });
    const undoLog = runner.createUndoLog('Preview');
    const tourState = runner.openTourState(app, 'obj1');
    await runner.prepareStepPreview(
        step('One', [applyBookmark('b1'), selectValues('Region', 'North')]),
        {
            app,
            platformType: 'client-managed',
            isWanted: () => true,
            label: 'Preview',
            note: (change) => undoLog.note(0, change),
            tourState,
            readPosition: async () => ({ index: 3, count: 5, id: 't1', name: 'Demo' }),
        }
    );
    assert.deepEqual(app.selected(), { Year: '2024', Region: 'North' });
    assert.equal(app.valueOf('vOnboardStepIndex'), '3');
    assert.equal(await undoLog.putBack(), true);
    tourState.end();
    assert.deepEqual(app.selected(), USERS);
    assert.equal(app.valueOf('vOnboardStepIndex'), '0');
    assert.deepEqual(takeWarnings(), []);
});

// ---------------------------------------------------------------------------
// What is said about an action
// ---------------------------------------------------------------------------

test('each action is described in plain text, also one that is not complete', () => {
    const describe = runner.describeAction;
    assert.equal(describe(selectValues('Region', 'A; B')), 'Select A; B in Region');
    assert.equal(describe(selectValues('Year', 2025)), 'Select 2025 in Year');
    assert.equal(describe({ type: 'selectValues' }), 'Select (no value) in (no field)');
    assert.equal(
        describe(selectMatching('Year', '>=2025')),
        'Select values matching >=2025 in Year'
    );
    assert.equal(
        describe({ type: 'selectMatching', field: ' ', value: {} }),
        'Select values matching (no search) in (no field)'
    );
    assert.equal(describe(clearField('Region')), 'Clear Region');
    assert.equal(describe({ type: 'clearField' }), 'Clear (no field)');
    assert.equal(describe(clearAll), 'Clear all selections');
    assert.equal(describe(applyBookmark('b1', 'My view')), 'Apply bookmark My view');
    assert.equal(describe(applyBookmark('b1')), 'Apply bookmark b1');
    assert.equal(describe({ type: 'applyBookmark' }), 'Apply bookmark (none chosen)');
    assert.equal(describe({ type: 'constructor' }), 'Unsupported action');
});

test('every type of action has a label, the fields it holds, and something that runs it', async () => {
    const types = runner.ACTION_TYPE_OPTIONS.map(({ value }) => value);
    assert.deepEqual(types, [...runner.ACTION_FIELDS.keys()]);
    await startWith(...types.map((type) => ({ type })));
    assert.ok(takeWarnings().every((text) => !text.includes('no action of its type')));
});

// ---------------------------------------------------------------------------
// What the tour editor asks the app for
// ---------------------------------------------------------------------------

test('fields are listed with those of a calendar, without hidden ones, in order', async () => {
    useApp({ tables: [{ b: ['x'], _Hidden: ['x'], a: ['x'], Day: ['x'] }] });
    assert.deepEqual(await runner.listFields(app), ['a', 'b', 'Day', 'Day.autoCalendar.Year']);
});

test('bookmarks are listed by title, with whether they are published', async () => {
    app.saveBookmark('b1', { title: 'West', published: false });
    app.saveBookmark('b2', { title: 'East', published: true });
    app.saveBookmark('b3', { title: '' });
    assert.deepEqual(await runner.listBookmarks(app), [
        { id: 'b3', title: '', published: false },
        { id: 'b2', title: 'East', published: true },
        { id: 'b1', title: 'West', published: false },
    ]);
    assert.deepEqual(await runner.listBookmarks(selectionApp()), []);
});

test('a list is asked for again if the engine drops its session object or its layout', async () => {
    app.saveBookmark('b1', { title: 'West' });
    for (const [layout, list] of [
        ['layout of FieldList', runner.listFields],
        ['layout of BookmarkList', runner.listBookmarks],
        ['layout of VariableList', runner.listVariables],
    ]) {
        const names = await list(app);
        assert.ok(names.length > 0, layout);
        for (const dropped of ['createSessionObject', 'applyPatches', layout]) {
            // Another app has no object yet
            if (dropped === 'createSessionObject') {
                useApp();
                app.saveBookmark('b1', { title: 'West' });
            }
            app.fail(dropped, { times: 2 });
            assert.deepEqual(await list(app), names, `${layout}: ${dropped}`);
            assert.deepEqual(app.unmet(), [], `${layout}: ${dropped} is called`);
        }
    }
    await settle();
    assert.deepEqual(objectCounts(), { Reader: 1 });
    assert.deepEqual(takeWarnings(), []);
});

test('lists of an app that gives odd answers, or none, do not stop the editor', async () => {
    app.createSessionObject = async () => ({
        id: 'x',
        getLayout: async () => ({
            qFieldList: {
                qItems: [
                    null,
                    { qName: '' },
                    { qName: 'A', qDerivedFieldData: { qDerivedFieldLists: [null, {}] } },
                    { qName: 'A' },
                ],
            },
            qBookmarkList: { qItems: [null, {}, { qInfo: { qId: 'b1' }, qData: { title: 'T' } }] },
        }),
    });
    assert.deepEqual(await runner.listFields(app), ['A']);
    assert.deepEqual(await runner.listBookmarks(app), [{ id: 'b1', title: 'T', published: false }]);
    assert.deepEqual(takeWarnings(), []);

    for (const create of [
        async () => ({ id: 'x', getLayout: async () => undefined }),
        async () => ({ id: 'x', getLayout: async () => ({}) }),
        async () => {
            throw new Error('no connection');
        },
    ]) {
        app.createSessionObject = create;
        assert.deepEqual(await runner.listFields(app), []);
        // Not an empty list: then a bookmark that a step has would seem to be gone
        assert.equal(await runner.listBookmarks(app), null);
        assert.equal(takeWarnings().length, 2);
    }
});

test('a bookmark with saved chart layout is told from one without', async () => {
    app.saveBookmark('b1');
    app.saveBookmark('b2', { patches: [{ qInfo: { qId: 'chart1' } }] });
    assert.equal(await runner.bookmarkChangesLayout(app, 'b1'), false);
    assert.equal(await runner.bookmarkChangesLayout(app, 'b2'), true);
    assert.equal(await runner.bookmarkChangesLayout(app, 'gone'), false);
    for (const key of ['qGroupStates', 'qCyclicGroupStates']) {
        const layout = { qBookmark: { [key]: [{}] } };
        app.getBookmark = async () => ({ getLayout: async () => layout });
        assert.equal(await runner.bookmarkChangesLayout(app, 'b3'), true, key);
    }
    app.getBookmark = async () => ({ getLayout: async () => ({}) });
    assert.equal(await runner.bookmarkChangesLayout(app, 'b4'), false);
});

// ---------------------------------------------------------------------------
// Calls that can fail for a moment
// ---------------------------------------------------------------------------

test('a call that fails is made again after each pause, and then given up', async () => {
    await withFakeTimers(async () => {
        let calls = 0;
        const trying = runner.withRetries(async () => {
            calls += 1;
            throw Object.assign(new Error(`try ${calls}`), { code: 15 });
        });
        const failed = assert.rejects(trying, /try 5/);
        await settle();
        // The first new try is made at once
        assert.equal(calls, 2);
        for (const pause of [50, 100, 200]) {
            const before = calls;
            mock.timers.tick(pause - 1);
            await settle();
            assert.equal(calls, before);
            mock.timers.tick(1);
            await settle();
            assert.equal(calls, before + 1);
        }
        await failed;
        assert.equal(calls, 5);
    });
});

test('a call that works, at first or later, gives its answer', async () => {
    let failures = 1;
    const work = async () => {
        if (failures-- > 0) throw new Error('dropped');
        return 'answer';
    };
    assert.equal(await runner.withRetries(work), 'answer');
    assert.equal(await runner.withRetries(work), 'answer');
});

test('an answer that another try would not change is taken at once', async () => {
    for (const error of [
        { code: 2 },
        { code: -2 },
        { code: 5 },
        { error: { code: 2 } },
        new runner.FinalError('ours'),
    ]) {
        let calls = 0;
        await assert.rejects(
            runner.withRetries(async () => {
                calls += 1;
                throw error;
            }),
            (err) => err === error
        );
        assert.equal(calls, 1);
    }
});

test('the code of an error is found in each form', () => {
    assert.equal(runner.codeOf({ code: 15 }), 15);
    assert.equal(runner.codeOf({ error: { code: 2 } }), 2);
    for (const none of [undefined, null, {}, new Error('x')]) {
        assert.equal(runner.codeOf(none), undefined);
        assert.equal(runner.isNotFound(none), false);
    }
    assert.equal(runner.isNotFound({ code: 15 }), false);
    assert.equal(runner.isNotFound({ error: { code: -2 } }), true);
});

// ---------------------------------------------------------------------------
// The session objects that are kept to ask things through
// ---------------------------------------------------------------------------

/** The definition of an object that gives the selections bar. */
const BAR = { qInfo: { qType: 'CurrentSelections' }, qSelectionObjectDef: { qStateName: '$' } };

/**
 * The definition of an object that lists a field's values.
 *
 * @param {string} field - The field.
 * @returns {object} The definition.
 */
const listOf = (field) => ({
    qInfo: { qType: 'FieldValues' },
    qListObjectDef: { qDef: { qFieldDefs: [`[${field}]`] } },
});

/**
 * Ask something through a session object.
 *
 * @param {object} definition - Its definition.
 * @param {(object: object) => Promise<unknown>} [question] - What is asked. What is in the layout,
 *   when left out.
 * @returns {Promise<unknown>} The answer.
 */
const ask = (
    definition,
    question = async (object) => Object.keys(await object.getLayout()).join()
) => runner.askSessionObject(app, definition, question);

/** A question that never gets an answer. */
const unansweredQuestion = () => new Promise(() => {});

test('the first action of a session makes two session objects, and no later one makes any', async () => {
    selectAsUser();
    app.saveBookmark('b1', { select: { Year: ['2024'] } });
    const actions = Object.values(ACTIONS).map(([action]) => action);
    for (const [index, action] of [...actions, ...actions].entries()) {
        runner.reset();
        const made = await callsDuring('createSessionObject', async () => {
            await startWith(action);
            await close();
        });
        assert.equal(made, index === 0 ? 2 : 0, `${index} ${action.type}`);
        assert.deepEqual(app.selected(), USERS);
    }
    assert.deepEqual(objectCounts(), { Reader: 2 });
    assert.deepEqual(takeWarnings(), []);
});

test('one that is used again has nothing left of what it was', async () => {
    for (let round = 0; round < 3; round++) {
        assert.equal(await ask(BAR), 'qSelectionObject');
        assert.equal(await ask(listOf('Product')), 'qListObject');
        await ask(listOf('Product'), (object) =>
            object.searchListObjectFor('/qListObjectDef', 'H*')
        );
        const size = await ask(
            listOf('Product'),
            async (object) => (await object.getLayout()).qListObject.qSize.qcy
        );
        assert.equal(size, 4, 'the search is gone');
    }
    assert.deepEqual(objectCounts(), { Reader: 2 });
});

test('one is not used again before the engine has emptied it, and the answer does not wait for that', async () => {
    await ask(BAR);
    await settle();
    const emptying = app.holdAnswers('clearSoftPatches');
    assert.equal(await ask(BAR), 'qSelectionObject');
    await emptying.called();
    // The engine can do two calls that are sent together in the wrong order
    const made = await callsDuring('createSessionObject', () => ask(listOf('Product')));
    assert.equal(made, 1);
    emptying.release();
    await settle();
    assert.equal(await ask(listOf('Region')), 'qListObject');
    await settle();
    assert.deepEqual(objectCounts(), { Reader: 2 });
});

test('the engine answers a read that is sent together with a definition from before it', async () => {
    // So a question may only be asked once the definition has been answered
    const object = await app.createSessionObject({ qInfo: { qType: 'Reader' } });
    const define = (name, value) =>
        object.applyPatches(
            [{ qOp: 'add', qPath: `/${name}`, qValue: JSON.stringify(value) }],
            true
        );
    const keys = async () => Object.keys(await object.getLayout()).join();
    const page = () =>
        object.getListObjectData('/qListObjectDef', [{ qTop: 0, qWidth: 1, qHeight: 9 }]);
    const [, early, refused] = await Promise.allSettled([
        define('qListObjectDef', listOf('Product').qListObjectDef),
        keys(),
        page(),
    ]);
    assert.equal(early.value, '');
    assert.match(refused.reason.message, /Sub object path not found/);
    assert.equal(await keys(), 'qListObject');
    await Promise.all([
        object.clearSoftPatches(),
        define('qSelectionObjectDef', BAR.qSelectionObjectDef),
    ]);
    assert.equal(await keys(), '', 'emptied last');
});

/**
 * Let the engine ignore some definitions of session objects, but answer as if
 * it hadn't. It does that with a patch that it can't read.
 *
 * @param {(count: number) => boolean} isIgnored - Whether to, for a definition, by its number.
 * @returns {() => number} Gives how many have been ignored.
 */
function ignoreDefinitions(isIgnored) {
    const { createSessionObject } = app;
    let count = 0;
    let ignored = 0;
    app.createSessionObject = async (properties) => {
        const object = await createSessionObject(properties);
        return {
            ...object,
            applyPatches: async (...args) => {
                count += 1;
                if (!isIgnored(count)) return object.applyPatches(...args);
                ignored += 1;
                return undefined;
            },
        };
    };
    return () => ignored;
}

test('a list that is missing from an answer does not count as an empty one', async () => {
    for (const list of [runner.listVariables, runner.listFields, runner.listBookmarks]) {
        useApp();
        app.saveBookmark('b1', { title: 'West' });
        const names = await list(app);
        assert.ok(names.length > 0);
        useApp();
        app.saveBookmark('b1', { title: 'West' });
        const ignored = ignoreDefinitions((count) => count <= 2);
        assert.deepEqual(await list(app), names);
        assert.equal(ignored(), 2);
        await settle();
        assert.deepEqual(objectCounts(), { Reader: 1 }, 'the objects that failed are removed');
        assert.deepEqual(takeWarnings(), []);
    }
});

test('actions do the same if the engine ignores a definition now and then', async () => {
    for (const [name, [action, after]] of Object.entries(ACTIONS)) {
        runner.reset();
        useApp();
        selectAsUser();
        app.saveBookmark('b1', {
            select: { Year: ['2024', '2026'] },
            compare: { Product: ['Hats'] },
            locked: ['Year'],
        });
        const ignored = ignoreDefinitions((count) => count % 3 === 1);
        await startWith(action);
        assert.deepEqual(app.selected(), after, name);
        await close();
        assert.deepEqual(app.selected(), USERS, name);
        assert.ok(ignored() > 1, name);
        assert.deepEqual(takeWarnings(), []);
    }
});

test('an object that is not emptied in time is removed', async () => {
    await withFakeTimers(async () => {
        const never = app.holdAnswers('clearSoftPatches');
        await ask(BAR);
        await settle();
        never.stop();
        mock.timers.tick(runner.TURN_MS - 1);
        await settle();
        assert.equal(app.objects.size, 1);
        mock.timers.tick(1);
        await settle();
        assert.equal(app.objects.size, 0);
        assert.equal(await ask(BAR), 'qSelectionObject');
    });
});

test('questions asked at the same time get an object each, two at a time and in order', async () => {
    const users = new Map();
    const order = [];
    await Promise.all(
        ['a', 'b', 'c', 'd', 'e'].map((name) =>
            ask(BAR, async (object) => {
                order.push(name);
                users.set(object.id, (users.get(object.id) ?? 0) + 1);
                assert.equal(users.get(object.id), 1, `${object.id} is used by one at a time`);
                assert.ok([...users.values()].filter((count) => count > 0).length <= 2);
                await settle();
                users.set(object.id, 0);
            })
        )
    );
    assert.deepEqual(order, ['a', 'b', 'c', 'd', 'e']);
    await settle();
    assert.deepEqual(objectCounts(), { Reader: 2 });
});

test('a question that is never answered keeps others waiting for a second at most', async () => {
    await withFakeTimers(async () => {
        ask(BAR, unansweredQuestion);
        ask(BAR, unansweredQuestion);
        let answer = null;
        const asking = ask(BAR).then((text) => (answer = text));
        mock.timers.tick(runner.TURN_MS - 1);
        await settle();
        assert.equal(answer, null);
        mock.timers.tick(1);
        await asking;
        assert.equal(answer, 'qSelectionObject');
        // Nor do those after it have to wait
        assert.equal(await ask(listOf('Region')), 'qListObject');
    });
});

test('so does an object that is never made, defined or emptied', async () => {
    for (const name of ['createSessionObject', 'applyPatches', 'clearSoftPatches']) {
        useApp();
        await withFakeTimers(async () => {
            const never = app.holdAnswers(name);
            const first = [ask(BAR), ask(BAR)];
            await settle();
            never.stop();
            const asking = ask(listOf('Region'));
            await settle();
            mock.timers.tick(runner.TURN_MS);
            assert.equal(await asking, 'qListObject', name);
            if (name === 'clearSoftPatches') await Promise.all(first);
        });
    }
});

test('an answer that takes longer is still given, and its object is then removed', async () => {
    await withFakeTimers(async () => {
        let give;
        const slow = ask(BAR, () => new Promise((resolve) => (give = resolve)));
        await settle();
        mock.timers.tick(runner.TURN_MS);
        await ask(BAR);
        await ask(BAR);
        await settle();
        const before = app.objects.size;
        give('late');
        assert.equal(await slow, 'late');
        await settle();
        assert.equal(app.objects.size, before - 1);
        assert.ok(app.objects.size <= 2);
    });
});

test('an object is not used again after a failure, whichever call failed', async () => {
    const failing = async () => {
        throw new Error('no answer');
    };
    await ask(BAR);
    await settle();
    const [kept] = app.objects.keys();
    await assert.rejects(ask(BAR, failing), /no answer/);
    await settle();
    assert.equal(app.objects.size, 0);

    await ask(BAR);
    await settle();
    const [next] = app.objects.keys();
    assert.notEqual(next, kept);
    app.fail('clearSoftPatches');
    assert.equal(await ask(BAR), 'qSelectionObject');
    await settle();
    assert.equal(app.objects.size, 0, 'it could not be emptied');

    // Of an object that is gone, such as after a new session, the engine can
    // say what means for a field or a bookmark that another try is useless
    for (const code of [2, 5, 15, -32602]) {
        await ask(BAR);
        await settle();
        app.fail('applyPatches', { code });
        assert.equal(await runner.withRetries(() => ask(BAR)), 'qSelectionObject', `${code}`);
        await settle();
        assert.deepEqual(objectCounts(), { Reader: 1 });
    }
});

test('if the engine refuses to define one, each question gets an object of its own', async () => {
    selectAsUser();
    app.fail('applyPatches', { code: 5, times: Infinity });
    const tries = await callsDuring('applyPatches', async () => {
        await startWith(selectValues('Region', 'West'), clearAll);
        assert.deepEqual(app.selected(), {});
        await close();
    });
    assert.equal(tries, 1, 'it is not tried again after the first refusal');
    assert.deepEqual(app.selected(), USERS);
    assert.deepEqual(objectCounts(), {}, 'and they are all removed');
    assert.deepEqual(takeWarnings(), []);
});

test('after a refusal, questions do not wait for each other', async () => {
    app.fail('applyPatches', { code: 5, times: Infinity });
    // Those that waited for their turn find out from the first ones
    const tries = await callsDuring('applyPatches', () =>
        Promise.all([1, 2, 3, 4, 5].map(() => ask(BAR)))
    );
    assert.equal(tries, 2);
    await withFakeTimers(async () => {
        ask(BAR, unansweredQuestion);
        ask(BAR, unansweredQuestion);
        assert.equal(await ask(BAR), 'qSelectionObject');
    });
});

test('a selections bar that is missing from an answer does not count as an empty one', async () => {
    for (const times of [1, 2, 4]) {
        runner.reset();
        useApp();
        selectAsUser();
        const { createSessionObject } = app;
        let missing = times;
        app.createSessionObject = async (definition) => {
            const object = await createSessionObject(definition);
            return { ...object, getLayout: async () => (missing-- > 0 ? {} : object.getLayout()) };
        };
        await startWith(clearAll);
        assert.ok(missing < 0);
        assert.deepEqual(app.selected(), {});
        await close();
        assert.deepEqual(app.selected(), USERS, `${times} missing`);
    }
});

test('a lost connection is no refusal', async () => {
    const { createSessionObject } = app;
    let isLost = true;
    app.fail('applyPatches', { code: -1 });
    app.createSessionObject = async (definition) => {
        if (isLost && definition.qInfo.qType !== 'Reader') throw new Error('no connection');
        return createSessionObject(definition);
    };
    await assert.rejects(ask(BAR), /no connection/);
    isLost = false;
    await ask(BAR);
    await settle();
    assert.equal(await callsDuring('createSessionObject', () => ask(BAR)), 0);
});

test('a dropped definition is no refusal', async () => {
    app.fail('applyPatches');
    assert.equal(await runner.withRetries(() => ask(BAR)), 'qSelectionObject');
    await settle();
    assert.equal(await callsDuring('createSessionObject', () => ask(BAR)), 0);
});

test('objects are kept for each app on its own', async () => {
    await ask(BAR);
    const first = app;
    useApp();
    await ask(BAR);
    await settle();
    assert.equal(first.objects.size, 1);
    assert.equal(app.objects.size, 1);
});

test('nothing waits for an object to be removed, and a failure to do so stops nothing', async () => {
    const failing = async () => {
        throw new Error('no answer');
    };
    for (const destroy of [
        async () => {
            throw new Error('gone');
        },
        () => {
            throw new Error('gone');
        },
        () => new Promise(() => {}),
    ]) {
        app.destroySessionObject = destroy;
        await assert.rejects(ask(BAR, failing), /no answer/);
        assert.equal(await ask(BAR), 'qSelectionObject');
    }
    await settle();
});

test('the lists for the editor are not changed by the next use of their object', async () => {
    app.saveBookmark('b1', { title: 'West' });
    const bookmarks = await runner.listBookmarks(app);
    const fields = await runner.listFields(app);
    const copy = JSON.stringify([bookmarks, fields]);
    for (let round = 0; round < 3; round++) {
        await runner.listVariables(app);
        await runner.selectedFields(app);
    }
    assert.equal(JSON.stringify([bookmarks, fields]), copy);
});
