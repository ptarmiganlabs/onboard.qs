/**
 * Tests for src/util/tab-switcher.js: looking up which tab each object on a
 * sheet is in.
 *
 * Run with `npm test`.
 */
import { test, before, beforeEach } from 'node:test';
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

beforeEach(() => {
    tabs.logger.warnings.length = 0;
    tabs.extensionState.tabContainerMap = {};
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
