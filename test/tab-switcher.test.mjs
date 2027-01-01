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

for (const [name, old, kept] of [
    ['a chart that has left a tab container', { containerId: 'tabs', tabCId: 't2' }, false],
    ['a tab container on another sheet', { containerId: 'elsewhere', tabCId: 't2' }, false],
    ["a tab container that can't be read", { containerId: 'chart0', tabCId: 't2' }, true],
]) {
    test(`an object that can't be read ${kept ? 'keeps' : 'does not keep'} ${name}`, async () => {
        tabs.extensionState.tabContainerMap = { old };
        await tabs.buildTabContainerMap(sheetApp(['chart0', 'chart0']), adapter);
        assert.deepEqual(tabs.extensionState.tabContainerMap, kept ? { old, ...FOUND } : FOUND);
    });
}

test('a chart that is on the sheet itself now is not kept in a tab', async () => {
    tabs.extensionState.tabContainerMap = { chart0: { containerId: 'tabs', tabCId: 't2' } };
    await tabs.buildTabContainerMap(sheetApp(['tabs', 'tabs']), adapter);
    assert.deepEqual(tabs.extensionState.tabContainerMap, {});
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
        // It doesn't say whether it is open
        closest: () => null,
        querySelector: () => null,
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

/**
 * Put another tab's button on the page.
 *
 * @param {string} tabCId - The tab.
 * @param {string|null} [selected] - Its aria-selected, or null if it has none.
 */
function showOther(tabCId, selected = 'false') {
    const button = {
        closest: () => button,
        getAttribute: () => selected,
    };
    page[`[data-testid="container-tab-${tabCId}"]`] = button;
}

/**
 * An app in which something has just changed: the tab container's layout says
 * which tabs there are to be.
 *
 * @param {object} results - The results of the tabs' show conditions, by tab.
 * @returns {object} The app.
 */
const changedApp = (results) => ({
    getObject: async (id) => ({
        getLayout: async () => {
            assert.equal(id, 'tabs');
            return {
                objects: Object.entries(results).map(([childRefId, condition]) => ({
                    childRefId,
                    condition,
                })),
            };
        },
    }),
});

/**
 * Let time pass, for the mocked timers and for promises.
 *
 * @param {object} t - The test.
 * @param {number} ms - How long.
 * @returns {Promise<void>} Resolves when that much time has passed.
 */
async function pass(t, ms) {
    for (let i = 0; i <= ms; i += 10) {
        await new Promise((resolve) => setImmediate(resolve));
        if (i < ms) t.mock.timers.tick(10);
    }
}

const TIMERS = { apis: ['setTimeout', 'setInterval', 'Date'] };

test('a tab that shows up within 2 seconds is opened once Sense is done with the tabs', async (t) => {
    t.mock.timers.enable(TIMERS);
    showOther('t0', 'true');
    clicks = 0;
    const opening = open({ changedApp: changedApp({ t0: 'NaN', t1: -1 }) });
    await pass(t, 1800);
    showTab();
    await pass(t, 90);
    assert.equal(clicks, 0);
    await pass(t, 40);
    assert.equal(clicks, 1);
    assert.equal(await opening, page[CHART]);
});

test('a tab that never shows up is given up after 2 seconds', async (t) => {
    t.mock.timers.enable(TIMERS);
    showOther('t0', 'true');
    let found;
    open({ changedApp: changedApp({ t0: 'NaN', t1: -1 }) }).then((element) => (found = element));
    await pass(t, 1950);
    assert.equal(found, undefined);
    await pass(t, 150);
    assert.equal(found, null);
});

test('a tab that shows up once nobody wants it any more is not opened', async (t) => {
    t.mock.timers.enable(TIMERS);
    let wanted = true;
    clicks = 0;
    showOther('t0', 'true');
    const opening = open({
        changedApp: changedApp({ t0: 'NaN', t1: -1 }),
        isWanted: () => wanted,
    });
    await pass(t, 500);
    wanted = false;
    showTab();
    await pass(t, 200);
    assert.equal(await opening, null);
    assert.equal(clicks, 0);
});

test('a target that is still on the page, in a tab about to go, does not count', async (t) => {
    t.mock.timers.enable(TIMERS);
    showOther('t0');
    showOther('t1', 'true');
    page[CHART] = { id: 'chart' };
    let found;
    open({ changedApp: changedApp({ t0: '', t1: 0 }) }).then((element) => (found = element));
    await pass(t, 50);
    assert.equal(found, undefined);
    delete page[TAB];
    delete page[CHART];
    showOther('t0', 'true');
    await pass(t, 2100);
    assert.equal(found, null);
});

for (const [name, options] of [
    ['as the object rendered last says', {}],
    ['as the caller says', { isEditing: true }],
]) {
    test(`while the sheet is edited, ${name}, a hidden tab's button does not hold a click up`, async (t) => {
        t.mock.timers.enable(TIMERS);
        tabs.extensionState.isEditMode = !options.isEditing;
        t.after(() => (tabs.extensionState.isEditMode = false));
        showClosedTab();
        showOther('t0', 'true');
        showOther('t2');
        open({ changedApp: changedApp({ t0: '', t1: '', t2: 0 }), ...options });
        await pass(t, 190);
        assert.equal(clicks, 0);
        await pass(t, 20);
        assert.equal(clicks, 1);
    });
}

/** Put the target's own button on the page, as one that isn't open. */
function showClosedTab() {
    showTab();
    const button = page[TAB];
    Object.assign(button, { closest: () => button, getAttribute: () => 'false' });
}

for (const [result, isThere, waits] of [
    [-1, true, false],
    ['-1', true, false],
    [1, true, false],
    [-1, false, true],
    ['-1', false, true],
    [0, false, false],
    ['0', false, false],
    [0, true, true],
    ['0', true, true],
    // Without a condition, or with one that doesn't give a number
    ['', false, false],
    ['', true, false],
    ['NaN', false, false],
    ['NaN', true, false],
    [undefined, true, false],
]) {
    const name = `${JSON.stringify(result)}, and the tab is ${isThere ? '' : 'not '}on the page`;
    test(`a condition that gave ${name}: ${waits ? 'wait' : 'click at once'}`, async (t) => {
        t.mock.timers.enable(TIMERS);
        showClosedTab();
        showOther('t0', 'true');
        if (isThere) showOther('t2');
        open({ changedApp: changedApp({ t0: '', t1: '', t2: result }) });
        await pass(t, 0);
        assert.equal(clicks, waits ? 0 : 1);
    });
}

for (const [name, isThere, redraw, waits] of [
    ['the tab comes', false, () => showClosedTab(), true],
    ['the tab is drawn anew', true, () => showClosedTab(), true],
    ['nothing changes', true, () => {}, false],
    ['a tab in another container comes', true, () => showOther('t9'), false],
]) {
    test(`${name} while the layout is on its way: ${waits ? 'wait' : 'click at once'}`, async (t) => {
        t.mock.timers.enable(TIMERS);
        tabs.extensionState.tabContainerMap = {
            ...FOUND,
            chart9: { containerId: 'tabs9', tabCId: 't9', tabLabel: 'Nine' },
        };
        showOther('t0', 'true');
        if (isThere) showClosedTab();
        const app = changedApp({ t0: '', t1: -1 });
        const { getObject } = app;
        app.getObject = async (id) => {
            await new Promise((resolve) => setTimeout(resolve, 50));
            return getObject(id);
        };
        clicks = 0;
        open({ changedApp: app });
        await pass(t, 40);
        redraw();
        await pass(t, 20);
        assert.equal(clicks, waits ? 0 : 1);
        await pass(t, 100);
        assert.equal(clicks, 1);
    });
}

test('while no tab is open, Sense is not done yet', async (t) => {
    t.mock.timers.enable(TIMERS);
    showClosedTab();
    showOther('t0');
    open({ changedApp: changedApp({ t0: '', t1: '' }) });
    await pass(t, 300);
    assert.equal(clicks, 0);
    showOther('t0', 'true');
    await pass(t, 130);
    assert.equal(clicks, 1);
});

test('tabs that do not say which one is open are not waited for', async (t) => {
    t.mock.timers.enable(TIMERS);
    showClosedTab();
    page[TAB].getAttribute = () => null;
    showOther('t0', null);
    open({ changedApp: changedApp({ t0: '', t1: '' }) });
    await pass(t, 0);
    assert.equal(clicks, 1);
});

test('the open tab is also recognised by an element inside the one that is clicked', async (t) => {
    t.mock.timers.enable(TIMERS);
    showClosedTab();
    const inner = { getAttribute: () => 'true' };
    page['[data-testid="container-tab-t0"]'] = { closest: () => null, querySelector: () => inner };
    open({ changedApp: changedApp({ t0: '', t1: '' }) });
    await pass(t, 0);
    assert.equal(clicks, 1);
});

test('an object that is in no tab is left alone', async () => {
    const app = { getObject: () => assert.fail('asked for') };
    const options = { changedApp: app };
    assert.equal(
        await tabs.ensureTabVisible('elsewhere', 'client-managed', 'default', options),
        null
    );
});
