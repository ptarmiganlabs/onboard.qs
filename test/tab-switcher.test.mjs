/**
 * Tests for src/util/tab-switcher.js: looking up which tab each object on a
 * sheet is in, and opening the tab of a step's target, also when the tab
 * itself shows up only now (#365).
 *
 * Run with `npm test`.
 */
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const src = (...parts) => JSON.stringify(path.join(root, 'src', ...parts));
const stubsPath = path.join(here, 'support', 'stubs.js');

let tabs;

before(async () => {
    const outfile = path.join(
        await mkdtemp(path.join(os.tmpdir(), 'onboard-qs-test-')),
        'tab-switcher.mjs'
    );
    await esbuild.build({
        stdin: {
            contents: [
                `export * from ${src('util', 'tab-switcher.js')};`,
                `export { extensionState } from ${src('util', 'extension-state.js')};`,
                `export { default as logger } from ${JSON.stringify(stubsPath)};`,
            ].join('\n'),
            resolveDir: root,
        },
        bundle: true,
        format: 'esm',
        platform: 'node',
        outfile,
        logLevel: 'silent',
        plugins: [
            {
                name: 'stubs',
                setup(build) {
                    build.onResolve({ filter: /^\.\/logger$/ }, () => ({ path: stubsPath }));
                },
            },
        ],
    });
    tabs = await import(pathToFileURL(outfile).href);
});

/** What is on the page, by the selector that finds it. */
let page;

beforeEach(() => {
    page = {};
    globalThis.document = { querySelector: (selector) => page[selector] ?? null };
    tabs.logger.warnings.length = 0;
    tabs.extensionState.tabContainerMap = {
        chart1: { containerId: 'tabs', tabCId: 't1', tabLabel: 'Chart' },
    };
});

afterEach(() => {
    delete globalThis.document;
});

// ---------------------------------------------------------------------------
// Looking up the tabs
// ---------------------------------------------------------------------------

/**
 * A fake app with a sheet that has a chart, and a layout container with a tab
 * container in it.
 *
 * @param {string[]} drops - IDs whose layout call the engine drops, once for each time in the list.
 * @returns {object} The app.
 */
function sheetApp(drops) {
    const layouts = {
        sheet1: { cells: [{ name: 'chart0' }, { name: 'box' }] },
        chart0: { qInfo: { qType: 'barchart' } },
        box: {
            qInfo: { qType: 'sn-layout-container' },
            qChildList: { qItems: [{ qInfo: { qId: 'tabs' } }] },
        },
        tabs: {
            qInfo: { qType: 'sn-tabbed-container' },
            qChildList: {
                qItems: [{ qInfo: { qId: 'chart1' }, qData: { childRefId: 't1', title: 'One' } }],
            },
        },
    };
    return {
        getObject: async (id) => ({
            getLayout: async () => {
                const i = drops.indexOf(id);
                if (i === -1) return layouts[id];
                drops.splice(i, 1);
                throw Object.assign(new Error('Request aborted'), { code: 15 });
            },
        }),
    };
}

const adapter = { getCurrentSheetId: () => 'sheet1' };
const FOUND = { chart1: { containerId: 'tabs', tabCId: 't1', tabLabel: 'One' } };

for (const id of ['sheet1', 'box', 'tabs']) {
    test(`a tab container is found although the engine drops the call for ${id}`, async () => {
        await tabs.buildTabContainerMap(sheetApp([id]), adapter);
        assert.deepEqual(tabs.extensionState.tabContainerMap, FOUND);
        assert.deepEqual(tabs.logger.warnings, []);
    });
}

test("an object that can't be read is skipped, and the others are found", async () => {
    await tabs.buildTabContainerMap(sheetApp(['chart0', 'chart0', 'chart0']), adapter);
    assert.deepEqual(tabs.extensionState.tabContainerMap, FOUND);
});

test('a tab container that is dropped twice keeps what an earlier look found', async () => {
    await tabs.buildTabContainerMap(sheetApp([]), adapter);
    for (const id of ['box', 'tabs']) {
        await tabs.buildTabContainerMap(sheetApp([id, id]), adapter);
        assert.deepEqual(tabs.extensionState.tabContainerMap, FOUND);
    }
});

test('a tab that is gone from the sheet is forgotten', async () => {
    tabs.extensionState.tabContainerMap = { old: { containerId: 'x', tabCId: 'y', tabLabel: '' } };
    await tabs.buildTabContainerMap(sheetApp([]), adapter);
    assert.deepEqual(tabs.extensionState.tabContainerMap, FOUND);
});

// ---------------------------------------------------------------------------
// Opening a tab
// ---------------------------------------------------------------------------

const CHART = '.qv-object-chart1';
const TAB = '[data-testid="container-tab-t1"]';

let clicks;

/** Put the tab's button on the page. A click on it shows the chart. */
function showTab() {
    clicks = 0;
    page[TAB] = {
        click: () => {
            clicks += 1;
            page[CHART] = { id: 'chart' };
        },
    };
}

const open = (options) => tabs.ensureTabVisible('chart1', 'client-managed', 'default', options);

test('a tab that is on the page is opened at once', async () => {
    showTab();
    const opening = open();
    assert.equal(clicks, 1);
    assert.equal(await opening, page[CHART]);
});

test('a missing tab is given up at once, unless it is to be waited for', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
    assert.equal(await open(), null);
    assert.equal(tabs.logger.warnings.length, 1);
});

test('a tab that shows up within 2 seconds is opened', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
    const opening = open({ waitForTab: true });
    t.mock.timers.tick(1900);
    showTab();
    t.mock.timers.tick(50);
    assert.equal(await opening, page[CHART]);
    assert.equal(clicks, 1);
});

test('a tab that never shows up is given up after 2 seconds', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
    const opening = open({ waitForTab: true });
    t.mock.timers.tick(2000);
    assert.equal(await opening, null);
});

test('a tab that shows up once nobody wants it any more is not opened', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
    let wanted = true;
    const opening = open({ waitForTab: true, isWanted: () => wanted });
    t.mock.timers.tick(500);
    wanted = false;
    showTab();
    t.mock.timers.tick(50);
    assert.equal(await opening, null);
    assert.equal(clicks, 0);
});
