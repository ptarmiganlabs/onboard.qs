/**
 * Tests for importing tours (src/tour/tour-io.js) with the real DOMPurify, in
 * headless Chrome: imported plain-text fields keep their text (#321), step
 * actions are cleaned but kept (#363, #366), and so is what happens to their
 * changes when the tour ends (#364).
 *
 * The import runs through importFromFile() as in the tour editor, with the
 * file picker answered by puppeteer. It uses the puppeteer that md-to-pdf
 * brings in, and the tests are skipped when that or its Chrome isn't there.
 *
 * Run with `npm test`.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

let browser;
let page;
let unavailable;
let tmp;

before(async () => {
    try {
        const { default: puppeteer } = await import('puppeteer');
        browser = await puppeteer.launch({ headless: true });
    } catch (error) {
        unavailable = `headless Chrome isn't available: ${error.message.split('\n')[0]}`;
        return;
    }
    const { outputFiles } = await esbuild.build({
        stdin: {
            contents: [
                `export { exportToursAndTheme, importFromFile, mergeTours } from ${JSON.stringify(path.join(root, 'src', 'tour', 'tour-io.js'))};`,
                `export { ACTION_FIELDS, ACTION_TYPE_OPTIONS, runStepActions } from ${JSON.stringify(path.join(root, 'src', 'tour', 'step-actions.js'))};`,
                `export { overlayExpressions, wrapExpressions } from ${JSON.stringify(path.join(root, 'src', 'util', 'expressions.js'))};`,
                `export { stripHtml, htmlToPlainText } from ${JSON.stringify(path.join(root, 'src', 'util', 'markdown.js'))};`,
            ].join('\n'),
            resolveDir: root,
        },
        bundle: true,
        format: 'iife',
        globalName: 'onboardIo',
        write: false,
        logLevel: 'silent',
        define: {
            __BUILD_TYPE__: '"development"',
            __PACKAGE_VERSION__: '"test"',
            __BUILD_DATE__: '"test"',
        },
    });
    page = await browser.newPage();
    await page.setContent('<!DOCTYPE html><html><body></body></html>');
    await page.addScriptTag({ content: outputFiles[0].text });
    tmp = await mkdtemp(path.join(os.tmpdir(), 'onboard-qs-import-'));
});

after(async () => {
    await browser?.close();
    if (tmp) await rm(tmp, { recursive: true, force: true });
});

/**
 * Import a file through importFromFile(), answering its file picker.
 * `window.imported` is then the promise of what was imported.
 *
 * @param {string} json - What the file holds.
 * @returns {Promise<void>} Resolves once the file is chosen.
 */
async function importJson(json) {
    const file = path.join(tmp, `tours-${Date.now()}.json`);
    await writeFile(file, json);
    const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        page.evaluate(() => {
            window.imported = window.onboardIo.importFromFile();
        }),
    ]);
    await chooser.accept([file]);
}

/**
 * Import tours from a file that holds them.
 *
 * @param {object[]} tours - The tours in the import file.
 * @returns {Promise<object[]>} The tours as imported.
 */
async function importTours(tours) {
    await importJson(JSON.stringify({ tours }));
    return page.evaluate(async () => (await window.imported).tours);
}

/**
 * Export tours with exportToursAndTheme(), and read the file it makes.
 *
 * @param {object[]} tours - The tours to export.
 * @returns {Promise<object[]>} The tours in the file.
 */
const exportTours = (tours) =>
    page.evaluate(async (tours) => {
        const original = URL.createObjectURL;
        let blob;
        URL.createObjectURL = (b) => {
            blob = b;
            return 'about:blank#';
        };
        // The download itself isn't wanted here
        const stop = (e) => e.preventDefault();
        document.addEventListener('click', stop, true);
        window.onboardIo.exportToursAndTheme({ tours });
        document.removeEventListener('click', stop, true);
        URL.createObjectURL = original;
        return JSON.parse(await blob.text()).tours;
    }, tours);

/**
 * Run a function of the bundle on a value in the page.
 *
 * @param {string} name - htmlToPlainText or stripHtml.
 * @param {string} value - The value.
 * @returns {Promise<string>} The result.
 */
const run = (name, value) =>
    page.evaluate((name, value) => window.onboardIo[name](value), name, value);

/** The tour names from #321, and what a reader should see. */
const NAMES = [
    ['Margin < 30% & falling', 'Margin < 30% & falling'],
    ['<b>Q&A</b> tour', 'Q&A tour'],
    ['Sales <b>up</b> > 5%', 'Sales up > 5%'],
];

test('htmlToPlainText removes tags and keeps <, > and & as text', async (t) => {
    if (unavailable) return t.skip(unavailable);
    for (const [value, text] of NAMES) {
        assert.equal(await run('htmlToPlainText', value), text, value);
    }
    // Script and event handlers go, with their content
    assert.equal(await run('htmlToPlainText', '<script>alert(1)</script>Hi'), 'Hi');
    assert.equal(await run('htmlToPlainText', '<img src=x onerror=alert(1)>Hi'), 'Hi');
    // A < directly followed by a letter starts a tag, as README.md and SECURITY.md say
    assert.equal(await run('htmlToPlainText', 'Actual<Budget'), 'Actual');
    assert.equal(await run('htmlToPlainText', 'Actual < Budget'), 'Actual < Budget');
    assert.equal(await run('htmlToPlainText', 'Margin <30% <b>now</b>'), 'Margin <30% now');
});

test('htmlToPlainText leaves a value without a < as it is, entities included', async (t) => {
    if (unavailable) return t.skip(unavailable);
    for (const value of ['AT&T', 'Tom &amp; Jerry', 'div > .target', '']) {
        assert.equal(await run('htmlToPlainText', value), value, value);
    }
});

test('stripHtml still returns HTML, which shows the same text when set with innerHTML', async (t) => {
    if (unavailable) return t.skip(unavailable);
    assert.equal(await run('stripHtml', 'Margin < 30% & falling'), 'Margin &lt; 30% &amp; falling');
    // A title or button text stored as plain text is shown as written by driver.js
    for (const [, text] of NAMES) {
        const shown = await page.evaluate((text) => {
            const el = document.createElement('div');
            el.innerHTML = window.onboardIo.stripHtml(text);
            return el.textContent;
        }, text);
        assert.equal(shown, text);
    }
});

test('an imported tour keeps the text of its plain-text fields (#321)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const [tour] = await importTours([
        {
            tourId: 't1',
            tourName: 'Margin < 30% & falling',
            nextBtnText: 'Next <b>></b>',
            prevBtnText: '< Back',
            doneBtnText: 'Done & dusted <i>!</i>',
            progressText: '{{current}} < {{total}}',
            steps: [
                {
                    popoverTitle: 'Sales <b>up</b> > 5%',
                    popoverDescription: '**Q&A** <b>bold</b>',
                    customCssSelector: 'div > .target',
                },
                { popoverTitle: "='Margin < ' & Num(0.3, '0%')" },
            ],
        },
    ]);
    assert.deepEqual(
        [tour.tourName, tour.nextBtnText, tour.prevBtnText, tour.doneBtnText, tour.progressText],
        ['Margin < 30% & falling', 'Next >', '< Back', 'Done & dusted !', '{{current}} < {{total}}']
    );
    assert.equal(tour.steps[0].popoverTitle, 'Sales up > 5%');
    assert.equal(tour.steps[0].customCssSelector, 'div > .target');
    // Descriptions are sanitised when they are shown, and expressions are left as they are
    assert.equal(tour.steps[0].popoverDescription, '**Q&A** <b>bold</b>');
    assert.equal(tour.steps[1].popoverTitle, "='Margin < ' & Num(0.3, '0%')");
});

/**
 * Merge tours in the page, and return each resulting tour's ID and name.
 *
 * @param {object[]} existing - The tours already in the object.
 * @param {object[]} imported - The tours imported.
 * @param {string} mode - The import mode.
 * @returns {Promise<string[][]>} `[tourId, tourName]` for each tour, with new IDs as 'new'.
 */
const merge = (existing, imported, mode) =>
    page.evaluate(
        (existing, imported, mode) =>
            window.onboardIo
                .mergeTours(existing, imported, mode)
                .map((t) => [
                    existing.some((e) => e.tourId === t.tourId) ? t.tourId : 'new',
                    t.tourName,
                ]),
        existing,
        imported,
        mode
    );

/** Tours stored by an import before #321, and one typed in the editor. */
const STORED = [
    { tourId: 'old1', tourName: 'Margin &lt; 30% &amp; falling', steps: [] },
    { tourId: 'old2', tourName: 'Q&amp;A tour', steps: [] },
    { tourId: 'typed', tourName: 'Sales > 5% & rising', steps: [] },
];

/** The same tours imported now, and a new one. */
const IMPORTED = [
    { tourId: 'f1', tourName: 'Margin < 30% & falling', steps: [] },
    { tourId: 'f2', tourName: 'Q&A tour', steps: [] },
    { tourId: 'f3', tourName: 'Sales > 5% & rising', steps: [] },
    { tourId: 'f4', tourName: 'New <tour> & more', steps: [] },
];

test('Replace Matching replaces a tour imported before #321, and repairs its name', async (t) => {
    if (unavailable) return t.skip(unavailable);
    assert.deepEqual(await merge(STORED, IMPORTED, 'replaceMatching'), [
        ['old1', 'Margin < 30% & falling'],
        ['old2', 'Q&A tour'],
        ['typed', 'Sales > 5% & rising'],
        ['new', 'New <tour> & more'],
    ]);
});

test('Replace Matching prefers a tour whose name matches exactly', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const existing = [
        { tourId: 'entities', tourName: 'Tom &amp; Jerry', steps: [] },
        { tourId: 'exact', tourName: 'Tom & Jerry', steps: [] },
    ];
    assert.deepEqual(
        await merge(
            existing,
            [{ tourId: 'f', tourName: 'Tom & Jerry', steps: [] }],
            'replaceMatching'
        ),
        [
            ['entities', 'Tom &amp; Jerry'],
            ['exact', 'Tom & Jerry'],
        ]
    );
    // An entity in a stored name is read once: &amp;lt; is &lt;, not <
    assert.deepEqual(
        await merge(
            [{ tourId: 'once', tourName: 'a &amp;lt; b', steps: [] }],
            [{ tourId: 'f', tourName: 'a < b', steps: [] }],
            'replaceMatching'
        ),
        [
            ['once', 'a &amp;lt; b'],
            ['new', 'a < b'],
        ]
    );
});

test('Add to Existing and Replace All keep imported names as they are', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const names = IMPORTED.map((tour) => ['new', tour.tourName]);
    assert.deepEqual(await merge(STORED, IMPORTED, 'addToExisting'), [
        ...STORED.map((tour) => [tour.tourId, tour.tourName]),
        ...names,
    ]);
    assert.deepEqual(await merge(STORED, IMPORTED, 'replaceAll'), names);
});

/**
 * Import one tour with one step for each set of step properties.
 *
 * @param {object[]} steps - The steps in the import file.
 * @returns {Promise<object[]>} The steps as imported.
 */
const importSteps = async (steps) =>
    (await importTours([{ tourId: 't1', tourName: 'Actions', steps }]))[0].steps;

test('step actions come through an import, with formulas and values as written (#363)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const actions = [
        { type: 'setVariable', variable: 'vMeasure', value: "=If(a<b, 'x', '<b>y</b>')" },
        { type: 'setVariable', variable: 'vHtml', value: '<b>Q&A</b> <i>x</i>' },
        { type: 'setVariable', variable: 'vEmpty', value: '' },
        // From a later version: kept for it, and skipped by this one's tour runner
        { type: 'selectInField', field: 'Year', values: [2026] },
    ];
    const [step] = await importSteps([{ popoverTitle: 'One', actions, waitForRedraw: true }]);
    assert.deepEqual(step, { popoverTitle: 'One', actions, waitForRedraw: true });
});

test('malformed step actions are cleaned on import (#363)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const set = (rest) => ({ type: 'setVariable', ...rest });
    const imported = await importSteps([
        { actions: 'setVariable', waitForRedraw: true },
        { actions: { type: 'setVariable' } },
        { actions: [null, 'x', 7, []], waitForRedraw: true },
        { waitForRedraw: true },
        {
            waitForRedraw: 'true',
            actions: [
                set({ variable: 'vYear', value: 2026 }),
                set({ variable: { a: 1 }, value: { a: 1 } }),
                set({ variable: 'vFlag', value: true }),
                set({ variable: 'vNull', value: null }),
                set({ variable: 'vApi', value: { qStringExpression: { qExpr: 'Max(Year)' } } }),
                set({ variable: 'vNum', value: { qValueExpression: '=1+1' } }),
                null,
            ],
        },
    ]);
    // The wait works without actions too, in a tour that publishes its state (#365)
    const waits = { waitForRedraw: true };
    assert.deepEqual(imported.slice(0, 4), [waits, {}, waits, waits]);
    assert.deepEqual(imported[4], {
        actions: [
            set({ variable: 'vYear', value: '2026' }),
            set({}),
            set({ variable: 'vFlag', value: 'true' }),
            // Left out rather than made empty, which would clear the variable
            set({ variable: 'vNull' }),
            set({ variable: 'vApi', value: '=Max(Year)' }),
            set({ variable: 'vNum', value: '=1+1' }),
        ],
    });
});

test('exported step actions, and what happens when the tour ends, are the same once imported again (#363, #364)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const tour = {
        tourId: 't1',
        tourName: 'Round trip',
        whenTourEnds: 'keep',
        steps: [
            {
                popoverTitle: 'One',
                actions: [
                    { type: 'setVariable', variable: 'vYear', value: '=Year(Today())' },
                    { type: 'later', anything: { at: ['all'] } },
                ],
                waitForRedraw: true,
            },
            { popoverTitle: 'Two' },
        ],
    };
    assert.deepEqual(await importTours(await exportTours([tour])), [tour]);
});

/** One action of each type, with everything it can hold. */
const ONE_OF_EACH = [
    { type: 'setVariable', variable: 'vMeasure', value: '=Max(Year)' },
    { type: 'selectValues', field: 'Region', value: 'North; <b>South</b> & "West"' },
    { type: 'selectMatching', field: 'Order Date', value: '>=2025<2027' },
    { type: 'selectMatching', field: 'Customer', value: "='=Sum(Sales)<1000'" },
    { type: 'clearField', field: 'Margin <30%' },
    { type: 'clearAll' },
    { type: 'applyBookmark', bookmarkId: 'a1b2-c3', bookmarkName: 'Margin < 30% & falling' },
];

test('an action of each type is the same after an export and an import (#366)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const types = await page.evaluate(() =>
        window.onboardIo.ACTION_TYPE_OPTIONS.map((option) => option.value)
    );
    assert.deepEqual([...new Set(ONE_OF_EACH.map((action) => action.type))], types);
    const tours = [
        {
            tourId: 't1',
            tourName: 'All',
            steps: [{ popoverTitle: 'One', actions: ONE_OF_EACH, waitForRedraw: true }],
        },
    ];
    const exported = await exportTours(tours);
    assert.deepEqual(exported, tours);
    assert.deepEqual(await importTours(exported), tours);
});

test('names of fields and variables, and what to select, are imported as written (#366)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    // They have to match what the app has, and Qlik allows nearly any name
    const odd = ' <b>A</b><img src=x onerror=alert(1)> &amp; B ';
    const actions = [
        { type: 'setVariable', variable: odd, value: odd },
        { type: 'selectValues', field: odd, value: odd },
        { type: 'selectMatching', field: odd, value: odd },
        { type: 'clearField', field: odd },
        { type: 'applyBookmark', bookmarkId: odd },
    ];
    assert.deepEqual(await importSteps([{ actions }]), [{ actions }]);
});

test("a bookmark's name is imported as plain text (#366)", async (t) => {
    if (unavailable) return t.skip(unavailable);
    const names = [
        ['<b>Top</b> 10<img src=x onerror=alert(1)>', 'Top 10'],
        ['<script>alert(1)</script>Q&A', 'Q&A'],
        // Never a formula, so nothing is left alone for starting with =
        ['=<i>Best</i>', '=Best'],
        ['', ''],
    ];
    const [step] = await importSteps([
        {
            actions: names.map(([bookmarkName]) => ({
                type: 'applyBookmark',
                bookmarkId: 'bm1',
                bookmarkName,
            })),
        },
    ]);
    assert.deepEqual(
        step.actions.map((action) => action.bookmarkName),
        names.map(([, text]) => text)
    );
});

test('a field of the wrong type is removed from an imported action, and the action kept (#366)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const fields = await page.evaluate(() => [...window.onboardIo.ACTION_FIELDS]);
    const wrong = [{ a: 1 }, {}, ['x'], [], null];
    for (const [type, keys] of fields) {
        for (const key of keys) {
            const rest = Object.fromEntries(keys.filter((k) => k !== key).map((k) => [k, 'ok']));
            const bad = key === 'value' ? wrong : [...wrong, 7, true];
            const [step] = await importSteps([
                { actions: bad.map((content) => ({ type, ...rest, [key]: content })) },
            ]);
            assert.deepEqual(
                step.actions,
                bad.map(() => ({ type, ...rest })),
                `${key} of ${type}`
            );
        }
        // Nothing is made up for what is missing
        assert.deepEqual(await importSteps([{ actions: [{ type }] }]), [{ actions: [{ type }] }]);
    }
});

test('numbers, booleans and expression objects become text in the value of any action (#366)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const values = [
        [2026, '2026'],
        [0, '0'],
        [false, 'false'],
        ['', ''],
        [{ qStringExpression: '=Max(Year)' }, '=Max(Year)'],
        [{ qStringExpression: { qExpr: 'If(a<b, 1, 2)' } }, '=If(a<b, 1, 2)'],
        [{ qValueExpression: { qExpr: '1+1' } }, '=1+1'],
    ];
    for (const type of ['setVariable', 'selectValues', 'selectMatching']) {
        const [step] = await importSteps([{ actions: values.map(([value]) => ({ type, value })) }]);
        assert.deepEqual(
            step.actions.map((action) => action.value),
            values.map(([, text]) => text),
            type
        );
    }
});

test('what does not belong to the type of an imported action is left as it is (#366)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const other = { later: { at: ['all'] }, note: '<b>x</b>' };
    const actions = [
        { type: 'setVariable', variable: 'v', value: '1', field: 7, ...other },
        { type: 'selectValues', field: 'F', value: '1', bookmarkName: '<b>x</b>', ...other },
        { type: 'clearField', field: 'F', value: 2026, ...other },
        { type: 'clearAll', field: 'F', value: null, ...other },
        { type: 'applyBookmark', bookmarkId: 'bm1', variable: [], ...other },
    ];
    assert.deepEqual(await importSteps([{ actions }]), [{ actions }]);
});

test('an import file cannot reach the prototype of objects through an action (#366)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    // As text, since __proto__ in an object literal sets the prototype
    const hostile = [
        '{"type":"selectValues","__proto__":{"field":"Region","polluted":1},"value":"x"}',
        '{"type":"__proto__","polluted":1}',
        '{"type":"constructor","constructor":{"prototype":{"polluted":1}}}',
        '{"type":["setVariable"],"variable":{"a":1}}',
        '{"type":null}',
        '{"__proto__":{"type":"clearAll"}}',
    ];
    const json = `{"tours":[{"tourId":"t1","tourName":"T","steps":[{"actions":[${hostile}]}]}]}`;
    await importJson(json);
    const seen = await page.evaluate(async () => {
        const [tour] = (await window.imported).tours;
        const { actions } = tour.steps[0];
        return {
            json: JSON.stringify(actions),
            field: typeof actions[0].field,
            lastType: typeof actions.at(-1).type,
            polluted: 'polluted' in {} || 'field' in {},
        };
    });
    assert.deepEqual(seen, {
        json: JSON.stringify(hostile.map((text) => JSON.parse(text))),
        field: 'undefined',
        lastType: 'undefined',
        polluted: false,
    });
});

test('a very long text in an imported action is kept whole (#366)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const long = 'x'.repeat(100_000);
    const actions = [
        { type: 'selectValues', field: long, value: long },
        { type: 'applyBookmark', bookmarkId: long, bookmarkName: `${long} < 1` },
    ];
    assert.deepEqual(await importSteps([{ actions }]), [{ actions }]);
});

test('a file from an older version is imported without anything added (#366)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const steps = [
        // Before step actions
        { selectorType: 'object', targetObjectId: 'chart1', popoverTitle: 'One' },
        // With the only action type there was at first
        {
            popoverTitle: 'Two',
            actions: [{ type: 'setVariable', variable: 'vYear', value: '2026' }],
            waitForRedraw: true,
        },
    ];
    assert.deepEqual(await importSteps(steps), steps);
});

test('an action type from a later version is kept on import, and skipped with a warning by a tour (#366)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    // What a version without an action type does with it, as 1.11 does with the types of #366
    const later = { type: 'selectSomehow', field: { name: '<b>F</b>' }, value: [1, null] };
    await importJson(
        JSON.stringify({
            tours: [{ tourId: 't1', tourName: 'T', steps: [{ actions: [later, later] }] }],
        })
    );
    const { actions, changed, warnings } = await page.evaluate(async () => {
        const [step] = (await window.imported).tours[0].steps;
        const warnings = [];
        const original = console.warn;
        console.warn = (...args) => warnings.push(args.join(' '));
        try {
            const changed = await window.onboardIo.runStepActions(step, {
                app: {},
                isWanted: () => true,
                label: 'Tour "T", step 1',
                note: () => () => {},
            });
            return { actions: step.actions, changed, warnings };
        } finally {
            console.warn = original;
        }
    });
    assert.deepEqual(actions, [later, later]);
    assert.equal(changed, false);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /step 1, action 1 was skipped: this version has no action of its/);
    assert.match(warnings[1], /step 1, action 2 was skipped/);
});

test('a formula in the value of any action type is edited, saved, exported and imported as =expr (#366)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    /**
     * One action of each type that has a value.
     *
     * @param {unknown} value - The value.
     * @returns {object[]} The actions.
     */
    const actionsWith = (value) => [
        { type: 'setVariable', variable: 'v', value },
        { type: 'selectValues', field: 'F', value },
        { type: 'selectMatching', field: 'F', value },
    ];
    /**
     * A tour with those actions.
     *
     * @param {unknown} value - The value.
     * @returns {object[]} A list with the tour.
     */
    const toursWith = (value) => [
        { tourId: 't1', tourName: 'T', steps: [{ actions: actionsWith(value) }] },
    ];
    // Stored as an expression object, the layout has what it evaluated to
    const edited = await page.evaluate(
        (layoutTours, storedTours) => {
            window.onboardIo.overlayExpressions(layoutTours, storedTours);
            window.onboardIo.wrapExpressions(layoutTours);
            return layoutTours;
        },
        toursWith('2026'),
        toursWith({ qStringExpression: { qExpr: 'Max(Year)' } })
    );
    assert.deepEqual(edited[0].steps[0].actions, actionsWith('=Max(Year)'));
    const exported = await exportTours(edited);
    assert.deepEqual(exported[0].steps[0].actions, actionsWith('=Max(Year)'));
    const [tour] = await importTours(exported);
    assert.deepEqual(tour.steps[0].actions, actionsWith('=Max(Year)'));
});
