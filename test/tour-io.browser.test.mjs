/**
 * Tests for importing tours (src/tour/tour-io.js) with the real DOMPurify, in
 * headless Chrome: imported plain-text fields keep their text (#321), step
 * actions are cleaned but kept (#363), and so is what happens to their changes
 * when the tour ends (#364).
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
 * Import tours through importFromFile(), answering its file picker with a
 * file that holds them.
 *
 * @param {object[]} tours - The tours in the import file.
 * @returns {Promise<object[]>} The tours as imported.
 */
async function importTours(tours) {
    const file = path.join(tmp, `tours-${Date.now()}.json`);
    await writeFile(file, JSON.stringify({ tours }));
    const [chooser] = await Promise.all([
        page.waitForFileChooser(),
        page.evaluate(() => {
            window.imported = window.onboardIo.importFromFile();
        }),
    ]);
    await chooser.accept([file]);
    return page.evaluate(async () => (await window.imported).tours);
}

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
                set({ variable: 'v<img src=x onerror=alert(1)>Year', value: 2026 }),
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
    const exported = await page.evaluate(async (tour) => {
        const original = URL.createObjectURL;
        let blob;
        URL.createObjectURL = (b) => {
            blob = b;
            return 'about:blank#';
        };
        // The download itself isn't wanted here
        const stop = (e) => e.preventDefault();
        document.addEventListener('click', stop, true);
        window.onboardIo.exportToursAndTheme({ tours: [tour] });
        document.removeEventListener('click', stop, true);
        URL.createObjectURL = original;
        return JSON.parse(await blob.text());
    }, tour);
    assert.deepEqual(await importTours(exported.tours), [tour]);
});
