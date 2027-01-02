/**
 * Tests for the tour editor's rows for selections and bookmarks (#366), in
 * headless Chrome, with the real tour editor and driver.js and a fake Qlik
 * app: the inputs of each type of action, what they suggest, the list of
 * bookmarks, and the preview of a step that selects something.
 *
 * It uses the puppeteer that md-to-pdf brings in, and the tests are skipped
 * when that or its Chrome isn't there.
 *
 * Run with `npm test`.
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

let browser;
let page;
let unavailable;
let bundle;

before(async () => {
    try {
        const { default: puppeteer } = await import('puppeteer');
        browser = await puppeteer.launch({ headless: true });
    } catch (error) {
        unavailable = `headless Chrome isn't available: ${error.message.split('\n')[0]}`;
        return;
    }
    const { outputFiles } = await esbuild.build({
        entryPoints: [path.join(root, 'src', 'ui', 'tour-editor.js')],
        bundle: true,
        format: 'iife',
        globalName: 'onboard',
        write: false,
        logLevel: 'silent',
        define: {
            __BUILD_TYPE__: '"development"',
            __PACKAGE_VERSION__: '"test"',
            __BUILD_DATE__: '"test"',
        },
    });
    bundle = outputFiles[0].text;
});

after(() => browser?.close());

afterEach(async () => {
    await page?.close();
    page = null;
});

/**
 * Put a fake Qlik app in `window.app`. Its field Region has the values North,
 * South and West, of which `window.selected` are selected, and it answers
 * what the lists ask for from `window.contents`. Runs in the page.
 *
 * `window.asked` holds what was asked for, oldest first.
 *
 * @param {object} contents - What the app has.
 * @param {string[]} [contents.variables] - Its variables.
 * @param {object[]} [contents.fields] - Its fields, as the engine lists them.
 * @param {object[]|null} [contents.bookmarks] - Its bookmarks: id, title, published, and what its
 *   layout has. Null if the list can't be read.
 * @param {boolean} [contents.published] - Whether the app is published.
 * @param {boolean} [contents.slow] - Whether the bookmarks come only once `window.answer()` is called.
 */
function installApp(contents) {
    const { variables = [], fields = [], bookmarks = [], published = false, slow } = contents;
    const region = ['North', 'South', 'West'];
    window.selected = ['West'];
    window.asked = [];
    window.changes = [];
    const answered = slow
        ? new Promise((resolve) => {
              window.answer = resolve;
          })
        : null;
    const select = async (elements) => {
        window.selected = elements.map((element) => region[element]);
        window.changes.push(window.selected.join('+'));
        return true;
    };
    const cells = (texts) =>
        texts.map((text) => [
            {
                qText: text,
                qNum: 'NaN',
                qElemNumber: region.indexOf(text),
                qState: window.selected.includes(text) ? 'S' : 'X',
            },
        ]);
    const layouts = {
        VariableList: async () => ({
            qVariableList: { qItems: variables.map((qName) => ({ qName })) },
        }),
        FieldList: async () => ({ qFieldList: { qItems: fields } }),
        BookmarkList: async () => {
            await answered;
            if (!bookmarks) throw new Error('no access');
            return {
                qBookmarkList: {
                    qItems: bookmarks.map((one) => ({
                        qInfo: { qId: one.id },
                        qMeta: { title: one.title, published: one.published === true },
                    })),
                },
            };
        },
        CurrentSelections: async () => ({
            bars: [
                {
                    qSelectionObject: {
                        qSelections:
                            window.selected.length === 0
                                ? []
                                : [
                                      {
                                          qField: 'Region',
                                          qStateCounts: {
                                              qSelected: window.selected.length,
                                              qSelectedExcluded: 0,
                                              qLocked: 0,
                                              qLockedExcluded: 0,
                                          },
                                      },
                                  ],
                    },
                },
            ],
        }),
        FieldValues: async ({ qHyperCubeDef }) => {
            if (!qHyperCubeDef) return { qListObject: { qSize: { qcy: region.length } } };
            const expression = qHyperCubeDef.qMeasures[0].qDef.qDef;
            const found = region.filter((text) => expression.includes(`'${text}'`));
            return {
                qHyperCube: {
                    qSize: { qcy: found.length },
                    qDataPages: [{ qMatrix: cells(found) }],
                },
            };
        },
    };
    /**
     * What a session object is for.
     *
     * @param {object} definition - Its definition.
     * @returns {string} A name in `layouts`.
     */
    const typeOf = (definition) =>
        ({
            bars: 'CurrentSelections',
            qVariableListDef: 'VariableList',
            qFieldListDef: 'FieldList',
            qBookmarkListDef: 'BookmarkList',
        })[Object.keys(definition)[0]] ?? 'FieldValues';
    window.app = {
        createSessionObject: async () => {
            let definition = {};
            return {
                id: 'reader',
                applyPatches: async (patches) => {
                    for (const { qPath, qValue } of patches) {
                        definition[qPath.slice(1)] = JSON.parse(qValue);
                    }
                    window.asked.push(typeOf(definition));
                },
                clearSoftPatches: async () => {
                    definition = {};
                },
                getLayout: () => layouts[typeOf(definition)](definition),
                getListObjectData: async () => [{ qMatrix: cells(region) }],
            };
        },
        destroySessionObject: async () => true,
        getAppLayout: async () => {
            window.asked.push('AppLayout');
            return { published, qStateNames: [] };
        },
        getBookmark: async (id) => {
            window.asked.push(`bookmark ${id}`);
            const { layout = {} } = bookmarks.find((one) => one.id === id);
            return { getLayout: async () => ({ qBookmark: layout }) };
        },
        abortModal: async () => true,
        clearAll: async () => select([]),
        getField: async () => ({
            lowLevelSelect: (elements) => select([...new Set(elements)]),
            clear: () => select([]),
        }),
    };
}

/**
 * Open the tour editor on a tour of one step, which is then selected.
 *
 * @param {unknown[]} actions - The step's actions.
 * @param {object} [contents] - What the app has, for installApp().
 * @param {object} [layout] - Layout properties to add.
 * @returns {Promise<void>} Resolves once the step is shown.
 */
async function openEditor(actions, contents = {}, layout = {}) {
    page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 800 });
    await page.setContent('<!DOCTYPE html><html><body></body></html>');
    await page.addStyleTag({ path: path.join(root, 'src', 'style.css') });
    await page.addScriptTag({ content: bundle });
    await page.evaluate(installApp, contents);
    await page.evaluate(
        async (actions, layout) => {
            const step = { selectorType: 'none', popoverTitle: 'Dialog', actions };
            const tours = [{ tourId: 't1', tourName: 'Demo', steps: [step] }];
            const properties = async () => JSON.parse(JSON.stringify({ ...layout, tours }));
            window.saved = [];
            await window.onboard.openTourEditor({
                layout: { ...layout, tours },
                model: {
                    getProperties: properties,
                    getEffectiveProperties: properties,
                    setProperties: async (props) => window.saved.push(props),
                },
                app: window.app,
                sheetObjects: [],
                actionsOf: { tourIndex: 0, stepIndex: 0 },
            });
        },
        actions,
        layout
    );
}

/**
 * Selector of a control in one of the action rows.
 *
 * @param {number} row - The action's index.
 * @param {string} control - What follows `onboard-qs-editor__action-` in the control's class.
 * @returns {string} CSS selector.
 */
const inRow = (row, control) =>
    `.onboard-qs-editor__action[data-action-index="${row}"] .onboard-qs-editor__action-${control}`;

/**
 * Click Save, and give the actions that were stored.
 *
 * @returns {Promise<object[]>} The step's actions.
 */
async function save() {
    await page.click('.onboard-qs-editor__save');
    await page.waitForFunction(() => window.saved.length > 0);
    return page.evaluate(() => window.saved.at(-1).tours[0].steps[0].actions);
}

/**
 * Click Cancel, and tell whether the editor closed without asking about
 * unsaved changes.
 *
 * @returns {Promise<boolean>} True if it just closed.
 */
async function closesWithoutAsking() {
    await page.click('.onboard-qs-editor__cancel');
    return page.evaluate(() => !document.getElementById('onboard-qs-editor-overlay'));
}

/**
 * The value of an input in the first row.
 *
 * @param {string} control - Which one.
 * @returns {Promise<string>} Its value.
 */
const valueOf = (control) => page.$eval(inRow(0, control), (input) => input.value);

/**
 * The text of something in the first row. Empty if it is hidden.
 *
 * @param {string} part - Which part.
 * @returns {Promise<string>} Its text.
 */
const textOf = (part) => page.$eval(inRow(0, part), (one) => (one.hidden ? '' : one.textContent));

/**
 * Wait until the first row's bookmarks have been read.
 *
 * @returns {Promise<unknown>} Resolves once they have.
 */
const bookmarksRead = () =>
    page.waitForFunction(
        (note) => !document.querySelector(note).textContent.startsWith('Reading'),
        {},
        inRow(0, 'note')
    );

/**
 * What the first row's list of bookmarks offers.
 *
 * @returns {Promise<{texts: string[], chosen: string}>} Its options, and the text of the chosen one.
 */
const bookmarkList = () =>
    page.$eval(inRow(0, 'bookmark'), (select) => ({
        texts: [...select.options].map((option) => option.textContent),
        chosen: select.selectedOptions[0].textContent,
    }));

/**
 * Wait until the app has been asked for something.
 *
 * @param {string} what - What, as in `window.asked`.
 * @returns {Promise<unknown>} Resolves once it has.
 */
const isAsked = (what) => page.waitForFunction((one) => window.asked.includes(one), {}, what);

/** An action that applies a bookmark. */
const apply = { type: 'applyBookmark', bookmarkId: 'b1', bookmarkName: 'Old name' };

/** Each type of action: its inputs, and something from its hint. */
const ROWS = [
    ['setVariable', ['variable', 'value'], /formula/],
    ['selectValues', ['field', 'value'], /Put ; between values.*by its number.*formula/],
    ['selectMatching', ['field', 'value'], /filter pane.*='=Sum\(Sales\)>1000'/],
    ['clearField', ['field'], /locked/],
    ['clearAll', [], /alternate states.*Locked/],
    ['applyBookmark', ['bookmark'], /locked fields/],
];

for (const [type, controls, hint] of ROWS) {
    test(`the row of ${type} has its own inputs, with labels and a hint`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditor([{ type }]);
        assert.equal(await valueOf('type'), type);
        const row = await page.$eval(inRow(0, 'fields'), (fields) => {
            const inputs = [...fields.querySelectorAll('input, select')];
            return {
                labels: inputs.map((input) => input.ariaLabel),
                described: inputs.every((input) =>
                    input
                        .getAttribute('aria-describedby')
                        .split(' ')
                        .every((id) => fields.querySelector(`[id="${id}"]`))
                ),
            };
        });
        assert.deepEqual(row, {
            labels: controls.map((control) => `Action 1: ${control}`),
            described: true,
        });
        assert.match(await textOf('hint'), hint);
    });
}

test('each type is saved with its own fields only, in a fixed order', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const empty = { type: 'setVariable', variable: '', value: '' };
    await openEditor(
        ROWS.map(() => empty),
        { bookmarks: [{ id: 'b2', title: 'North only' }] }
    );
    for (const [row, [type]] of ROWS.entries()) await page.select(inRow(row, 'type'), type);
    await page.type(inRow(1, 'field'), 'Region');
    await page.type(inRow(1, 'value'), 'North; South');
    await page.type(inRow(2, 'value'), '>=2025');
    await page.waitForSelector(`${inRow(5, 'bookmark')} [value="b2"]`);
    await page.select(inRow(5, 'bookmark'), 'b2');
    assert.equal(
        JSON.stringify(await save()),
        JSON.stringify([
            empty,
            { type: 'selectValues', field: 'Region', value: 'North; South' },
            { type: 'selectMatching', field: '', value: '>=2025' },
            { type: 'clearField', field: '' },
            { type: 'clearAll' },
            { type: 'applyBookmark', bookmarkId: 'b2', bookmarkName: 'North only' },
        ])
    );
});

/** Actions as they can be stored, also in a file that someone wrote by hand. */
const STORED = {
    'with everything': { type: 'selectValues', field: 'Region', value: 'North' },
    'without a value': { type: 'selectValues', field: 'Region' },
    'in another order': { value: 2025, cId: 'x', field: 'Year', type: 'selectValues' },
    'with an object and null': { type: 'selectValues', field: null, value: { a: 1 } },
};

for (const [name, action] of Object.entries(STORED)) {
    test(`changing the type and back leaves nothing unsaved, for an action ${name}`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditor([action]);
        for (const type of ['applyBookmark', 'setVariable', 'clearAll', 'selectValues']) {
            await page.select(inRow(0, 'type'), type);
        }
        assert.equal(await closesWithoutAsking(), true);
    });
}

test('what was typed for a type comes back with it, and field and value are shared', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([{ type: 'setVariable', variable: 'vYear', value: '2025' }], {
        bookmarks: [{ id: 'b1', title: 'One' }],
    });
    await page.select(inRow(0, 'type'), 'selectValues');
    assert.equal(await valueOf('value'), '2025');
    await page.type(inRow(0, 'field'), 'Year');
    await page.type(inRow(0, 'value'), '2026; ');
    await page.select(inRow(0, 'type'), 'applyBookmark');
    await page.waitForSelector(`${inRow(0, 'bookmark')} [value="b1"]`);
    await page.select(inRow(0, 'bookmark'), 'b1');
    await page.select(inRow(0, 'type'), 'clearAll');
    await page.select(inRow(0, 'type'), 'selectMatching');
    assert.deepEqual([await valueOf('field'), await valueOf('value')], ['Year', '2026; 2025']);

    // Also after the row was drawn again somewhere else
    await page.click('.onboard-qs-editor__action-add');
    await page.click(inRow(1, 'up'));
    await page.click(inRow(0, 'down'));
    await page.select(inRow(0, 'type'), 'applyBookmark');
    assert.equal(await valueOf('bookmark'), 'b1');
    await page.select(inRow(0, 'type'), 'setVariable');
    assert.deepEqual([await valueOf('variable'), await valueOf('value')], ['vYear', '2026; 2025']);
});

test('changing the type by keyboard keeps the focus and the scroll position', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(Array.from({ length: 8 }, () => ({ type: 'clearAll' })));
    /**
     * Where the panel is scrolled to.
     *
     * @returns {Promise<number>} In pixels.
     */
    const scrolled = () =>
        page.$eval(
            '.onboard-qs-editor__panel--detail .onboard-qs-editor__panel-content',
            (panel) => panel.scrollTop
        );
    await page.focus(inRow(5, 'type'));
    const before = await scrolled();
    assert.ok(before > 0);
    await page.evaluate(
        (selector) => {
            document.querySelector(selector).sameElement = true;
        },
        inRow(5, 'type')
    );
    // Typing picks an option without opening the list
    await page.keyboard.type('Select m');
    assert.deepEqual(
        await page.evaluate(() => [
            document.activeElement.sameElement,
            document.activeElement.value,
        ]),
        [true, 'selectMatching']
    );
    assert.equal(await scrolled(), before);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.ariaLabel), 'Action 6: field');
});

test("field inputs suggest the app's fields, and each list is read once, when needed", async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([{ type: 'clearAll' }], {
        variables: ['vYear'],
        fields: [
            { qName: 'Region' },
            {
                qName: 'Date',
                qDerivedFieldData: {
                    qDerivedFieldLists: [{ qFieldDefs: [{ qName: 'Date.autoCalendar.Year' }] }],
                },
            },
        ],
        bookmarks: [{ id: 'b1', title: 'One' }],
    });
    assert.deepEqual(await page.evaluate(() => window.asked), []);
    await page.select(inRow(0, 'type'), 'clearField');
    await page.waitForSelector('datalist option');
    assert.deepEqual(
        await page.$eval(inRow(0, 'field'), (input) =>
            [...input.list.options].map((option) => option.value)
        ),
        ['Date', 'Date.autoCalendar.Year', 'Region']
    );
    assert.deepEqual(await page.evaluate(() => window.asked), ['FieldList']);

    for (const type of ['setVariable', 'applyBookmark', 'selectValues']) {
        await page.select(inRow(0, 'type'), type);
    }
    await page.click('.onboard-qs-editor__action-add');
    await page.select(inRow(1, 'type'), 'applyBookmark');
    await bookmarksReadIn(1);
    // Another look at the step draws everything again
    await page.click('.onboard-qs-editor__step-item');
    await bookmarksReadIn(1);
    assert.deepEqual((await page.evaluate(() => window.asked)).sort(), [
        'AppLayout',
        'BookmarkList',
        'FieldList',
        'VariableList',
    ]);
});

/**
 * Wait until a row's list of bookmarks is filled.
 *
 * @param {number} row - The action's index.
 * @returns {Promise<unknown>} Resolves once it is.
 */
const bookmarksReadIn = (row) => page.waitForSelector(`${inRow(row, 'bookmark')} [value="b1"]`);

test('bookmarks are listed by title, and choosing one stores its ID and title', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([{ type: 'applyBookmark', bookmarkId: '', bookmarkName: '' }], {
        bookmarks: [
            { id: 'b2', title: 'South' },
            { id: 'b1', title: 'North' },
            { id: 'b3', title: '' },
        ],
    });
    await bookmarksRead();
    assert.deepEqual(await bookmarkList(), {
        // None is private in an app that isn't published
        texts: ['Choose a bookmark', '(no title)', 'North', 'South'],
        chosen: 'Choose a bookmark',
    });
    assert.equal(await textOf('note'), '');
    await page.select(inRow(0, 'bookmark'), 'b2');
    await page.select(inRow(0, 'bookmark'), 'b1');
    assert.deepEqual(await save(), [
        { type: 'applyBookmark', bookmarkId: 'b1', bookmarkName: 'North' },
    ]);
});

for (const [bookmarkName, shown] of [
    ['Old name', 'Old name'],
    ['', 'b1'],
]) {
    test(`a stored bookmark that the app doesn't have stays chosen, as ${shown}`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditor([{ ...apply, bookmarkName }], { bookmarks: [{ id: 'b2', title: 'Two' }] });
        await bookmarksRead();
        const missing = `${shown} (not in this app, or not visible to you)`;
        assert.deepEqual(await bookmarkList(), {
            texts: ['Choose a bookmark', missing, 'Two'],
            chosen: missing,
        });
        // It can be chosen again, and is then as it was
        await page.select(inRow(0, 'bookmark'), 'b2');
        await page.select(inRow(0, 'bookmark'), 'b1');
        assert.equal(await closesWithoutAsking(), true);
    });
}

test('bookmarks with the same title can be told apart', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([apply], {
        bookmarks: [
            { id: 'b1', title: 'Sales' },
            // The browser shows several spaces as one
            { id: 'b2', title: 'Sales ' },
            { id: 'b3', title: 'Costs' },
        ],
    });
    await bookmarksRead();
    assert.deepEqual(await bookmarkList(), {
        texts: ['Choose a bookmark', 'Costs', 'Sales (ID b1)', 'Sales (ID b2)'],
        chosen: 'Sales (ID b1)',
    });
});

test('in a published app a private bookmark is marked, and choosing it shows a hint', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([apply], {
        published: true,
        bookmarks: [
            { id: 'b1', title: 'Mine' },
            { id: 'b2', title: 'Ours', published: true },
        ],
    });
    await bookmarksRead();
    assert.deepEqual((await bookmarkList()).texts, ['Choose a bookmark', 'Mine (private)', 'Ours']);
    assert.match(await textOf('note'), /Other users can't apply it/);
    await page.select(inRow(0, 'bookmark'), 'b2');
    assert.equal(await textOf('note'), '');
    await page.select(inRow(0, 'bookmark'), 'b1');
    // The mark is not a part of the stored title
    assert.equal((await save())[0].bookmarkName, 'Mine');
});

test('a bookmark that changes the layout of charts shows that this is not put back', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([apply], {
        bookmarks: [
            { id: 'b1', title: 'Sorted', layout: { qPatches: [{}] } },
            { id: 'b2', title: 'Plain', layout: { qPatches: [] } },
        ],
    });
    await page.waitForFunction(
        (note) => /not put back/.test(document.querySelector(note).textContent),
        {},
        inRow(0, 'note')
    );
    await page.select(inRow(0, 'bookmark'), 'b2');
    await isAsked('bookmark b2');
    assert.equal(await textOf('note'), '');
});

test('when the bookmarks cannot be read, the row says so and keeps the choice', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([apply], { bookmarks: null });
    await bookmarksRead();
    assert.match(await textOf('note'), /could not be read\. What was chosen is kept/);
    assert.deepEqual(await bookmarkList(), {
        texts: ['Choose a bookmark', 'Old name'],
        chosen: 'Old name',
    });
    assert.equal(await closesWithoutAsking(), true);
});

test('while the bookmarks are being read the stored choice is shown, and kept', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([apply], { bookmarks: [{ id: 'b1', title: 'New name' }], slow: true });
    await isAsked('BookmarkList');
    assert.match(await textOf('note'), /^Reading/);
    assert.equal((await bookmarkList()).chosen, 'Old name');
    // The row is drawn again before the answer comes
    await page.select(inRow(0, 'type'), 'clearAll');
    await page.select(inRow(0, 'type'), 'applyBookmark');
    await page.focus(inRow(0, 'bookmark'));
    await page.evaluate(() => window.answer());
    await bookmarksRead();
    assert.deepEqual(await bookmarkList(), {
        texts: ['Choose a bookmark', 'New name'],
        chosen: 'New name',
    });
    assert.deepEqual(
        await page.evaluate(() => window.asked.filter((what) => what === 'BookmarkList')),
        ['BookmarkList']
    );
    assert.equal(await page.evaluate(() => document.activeElement.ariaLabel), 'Action 1: bookmark');
    assert.equal(await closesWithoutAsking(), true);
});

test('bookmarks that come after the row is gone do no harm', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([apply], { slow: true });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.click(inRow(0, 'delete'));
    await page.evaluate(async () => {
        window.answer();
        await new Promise((resolve) => setTimeout(resolve, 50));
    });
    assert.deepEqual(errors, []);
    assert.equal(await save(), undefined);
});

test('HTML in names and values is shown as text, also from the app', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const html = '"><img src=x onerror="window.hacked = true">';
    await openEditor(
        [
            { type: 'applyBookmark', bookmarkId: html, bookmarkName: html },
            { type: 'selectValues', field: html, value: html },
        ],
        { bookmarks: [{ id: `${html}2`, title: html }], fields: [{ qName: html }] }
    );
    await bookmarksRead();
    await page.waitForSelector('datalist option');
    assert.equal(await page.$('#onboard-qs-editor-overlay img'), null);
    assert.deepEqual(await bookmarkList(), {
        texts: ['Choose a bookmark', `${html} (not in this app, or not visible to you)`, html],
        chosen: `${html} (not in this app, or not visible to you)`,
    });
    for (const control of ['field', 'value']) {
        assert.equal(await page.$eval(inRow(1, control), (input) => input.value), html);
    }
    assert.equal(await page.evaluate(() => window.hacked), undefined);
});

test('values of any type open the editor, and looking at them changes nothing', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const odd = [null, 0, 2025, true, ['a'], { a: 1 }];
    await openEditor(
        odd.flatMap((value) => [
            { type: 'selectValues', field: value, value },
            { type: 'applyBookmark', bookmarkId: value, bookmarkName: value },
        ])
    );
    await page.waitForFunction(
        (note) => /You can see no bookmarks/.test(document.querySelector(note).textContent),
        {},
        inRow(11, 'note')
    );
    assert.equal(await page.$eval(inRow(4, 'value'), (input) => input.value), '2025');
    assert.equal(await closesWithoutAsking(), true);
});

test('a read-only editor shows the actions, and asks the app for nothing', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(
        [apply, { type: 'selectValues', field: 'Region', value: 'North' }],
        { bookmarks: [] },
        { qExtendsId: 'master1' }
    );
    assert.equal((await bookmarkList()).chosen, 'Old name');
    assert.equal(await textOf('note'), '');
    assert.equal(
        await page.$$eval('.onboard-qs-editor__actions :is(input, select, button)', (all) =>
            all.every((control) => control.disabled)
        ),
        true
    );
    assert.deepEqual(await page.evaluate(() => window.asked), []);
});

for (const width of [768, 1024, 1400]) {
    test(`the rows fit in a window ${width} pixels wide`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditor([...ROWS.map(([type]) => ({ type })), { type: 'later' }], {
            bookmarks: [{ id: 'b1', title: 'A long title '.repeat(20) }],
        });
        await page.setViewport({ width, height: 800 });
        const outside = await page.$eval('.onboard-qs-editor__actions', (section) => {
            const { left, right } = section.getBoundingClientRect();
            return [...section.querySelectorAll('.onboard-qs-editor__action *')]
                .filter((one) => !one.closest('select') || one.matches('select'))
                .filter((one) => !one.hidden)
                .map((one) => ({ name: one.className, box: one.getBoundingClientRect() }))
                .filter(({ box }) => box.left < left || box.right > right + 0.5 || box.width < 5)
                .map(({ name }) => name);
        });
        assert.deepEqual(outside, []);
    });
}

test('the preview of a step makes its selections, and closing it puts them back', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([
        { type: 'clearAll' },
        { type: 'selectValues', field: 'Region', value: 'North; South' },
    ]);
    assert.match(
        await page.$eval('.onboard-qs-editor__preview-note', (note) => note.textContent),
        /change selections and variables/
    );
    await page.click('.onboard-qs-editor__preview-step');
    await page.waitForSelector('.driver-popover');
    assert.deepEqual(await page.evaluate(() => window.changes), ['', 'North+South']);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.selected.join() === 'West');
    assert.equal(
        await page.$eval('#onboard-qs-editor-overlay', (overlay) => overlay.style.display),
        ''
    );
});
