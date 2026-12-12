/**
 * Tests for the tour editor's "Remember 'seen' for" setting (#374), with the
 * real src/ui/tour-editor.js in headless Chrome and a fake model: when the
 * field is shown, what it starts at, and what Save stores.
 *
 * It uses the puppeteer that md-to-pdf brings in, and the tests are skipped
 * when that or its Chrome isn't there.
 *
 * Run with `npm test`.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const editorPath = path.join(root, 'src', 'ui', 'tour-editor.js');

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
        stdin: {
            contents: `export { openTourEditor } from ${JSON.stringify(editorPath)};`,
            resolveDir: root,
        },
        bundle: true,
        format: 'iife',
        globalName: 'onboardEditor',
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

/**
 * Open the editor on a fresh page with the given tours.
 *
 * @param {object[]} tours - Tour configurations.
 * @returns {Promise<void>} Resolves once the editor is open.
 */
async function openEditor(tours) {
    page = await browser.newPage();
    await page.setContent('<!DOCTYPE html><html><body></body></html>');
    await page.addScriptTag({ content: bundle });
    await page.evaluate(async (tours) => {
        window.saved = [];
        const model = {
            getProperties: async () => ({ tours: JSON.parse(JSON.stringify(tours)) }),
            setProperties: async (props) => window.saved.push(props),
            getLayout: async () => ({ tours }),
        };
        await window.onboardEditor.openTourEditor({
            layout: { tours },
            model,
            app: {},
            sheetObjects: [],
        });
    }, tours);
}

/**
 * Read the field's state in the editor.
 *
 * @returns {Promise<{shown: boolean, value: string}>} Whether the field is shown, and its value.
 */
const seenScopeField = () =>
    page.evaluate(() => {
        const field = document.querySelector('.onboard-qs-editor__tour-seen-scope-field');
        const select = document.querySelector('.onboard-qs-editor__tour-seen-scope');
        return { shown: field.style.display !== 'none', value: select.value };
    });

/**
 * Set a checkbox or select in the editor, as a user does.
 *
 * @param {string} selector - The control.
 * @param {boolean|string} value - The checked state or value.
 * @returns {Promise<void>} Resolves once the change has been handled.
 */
const set = (selector, value) =>
    page.evaluate(
        (selector, value) => {
            const control = document.querySelector(selector);
            if (typeof value === 'boolean') control.checked = value;
            else control.value = value;
            control.dispatchEvent(new Event('change', { bubbles: true }));
        },
        selector,
        value
    );

/**
 * Select a tour in the editor's list.
 *
 * @param {number} index - The tour's index.
 * @returns {Promise<void>} Resolves once its settings are shown.
 */
const pick = (index) =>
    page.click(
        `.onboard-qs-editor__tour-item[data-tour-index="${index}"] .onboard-qs-editor__tour-item-name`
    );

/**
 * A tour with one standalone step.
 *
 * @param {string} tourId - Tour ID.
 * @param {object} [settings] - Settings to add.
 * @returns {object} The tour.
 */
const tour = (tourId, settings = {}) => ({
    tourId,
    tourName: tourId,
    tourVersion: 1,
    steps: [{ selectorType: 'none', popoverTitle: 'Only step' }],
    ...settings,
});

test('Remember "seen" for shows only for an auto-started tour shown once, as in the property panel', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([
        tour('plain', { autoStart: true }),
        tour('app', { autoStart: true, showOnce: true, seenScope: 'app' }),
        tour('everyTime', { autoStart: true, showOnce: false }),
        tour('button', { autoStart: false, showOnce: true }),
    ]);
    try {
        // A tour saved without the setting is remembered per sheet
        assert.deepEqual(await seenScopeField(), { shown: true, value: 'sheet' });
        await set('.onboard-qs-editor__tour-showonce', false);
        assert.equal((await seenScopeField()).shown, false);
        await set('.onboard-qs-editor__tour-showonce', true);
        assert.equal((await seenScopeField()).shown, true);
        await set('.onboard-qs-editor__tour-autostart', false);
        assert.equal((await seenScopeField()).shown, false);
        await set('.onboard-qs-editor__tour-autostart', true);
        assert.equal((await seenScopeField()).shown, true);

        await pick(1);
        assert.deepEqual(await seenScopeField(), { shown: true, value: 'app' });
        await pick(2);
        assert.equal((await seenScopeField()).shown, false);
        await pick(3);
        assert.equal((await seenScopeField()).shown, false);
    } finally {
        await page.close();
    }
});

test('the choice is kept when switching tours, and Save stores it', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([
        tour('news', { autoStart: true, showOnce: true }),
        tour('other', { autoStart: true, showOnce: true, seenScope: 'app' }),
    ]);
    try {
        await set('.onboard-qs-editor__tour-seen-scope', 'app');
        await pick(1);
        await set('.onboard-qs-editor__tour-seen-scope', 'sheet');
        await pick(0);
        assert.equal((await seenScopeField()).value, 'app');

        await page.click('.onboard-qs-editor__save');
        await page.waitForFunction(() => window.saved.length > 0);
        const stored = await page.evaluate(() =>
            window.saved.at(-1).tours.map((t) => [t.tourId, t.seenScope])
        );
        assert.deepEqual(stored, [
            ['news', 'app'],
            ['other', 'sheet'],
        ]);
    } finally {
        await page.close();
    }
});
