/**
 * Tests for the texts of the two start buttons, with the real
 * src/ui/widget-renderer.js and src/ui/toolbar-injector.js in headless
 * Chrome: a button text left empty shows in the Sense UI language (#382).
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
const src = (...parts) => JSON.stringify(path.join(root, 'src', ...parts));

let browser;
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
            contents: [
                `export { renderWidget } from ${src('ui', 'widget-renderer.js')};`,
                `export { registerToolbarTours, unregisterToolbarTours } from ${src('ui', 'toolbar-injector.js')};`,
                `export { setTextLanguage } from ${src('util', 'default-texts.js')};`,
            ].join('\n'),
            resolveDir: root,
        },
        bundle: true,
        format: 'iife',
        globalName: 'onboardButtons',
        write: false,
        logLevel: 'silent',
        loader: { '.css': 'text' },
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
 * The texts the widget's and the toolbar's start buttons show for an object
 * whose widget settings are given, with the Sense UI in a given language.
 *
 * @param {string} locale - The Sense UI locale.
 * @param {object} widget - The object's widget settings.
 * @returns {Promise<{widget: string, toolbar: string}>} The two buttons' texts.
 */
async function buttonTexts(locale, widget) {
    const page = await browser.newPage();
    try {
        await page.setContent(
            '<!DOCTYPE html><html><body><div id="toolbar"></div><div id="object"></div></body></html>'
        );
        await page.addScriptTag({ content: bundle });
        return await page.evaluate(
            (locale, widget) => {
                const api = window.onboardButtons;
                api.setTextLanguage(locale);
                const layout = {
                    qInfo: { qId: 'obj1' },
                    widget,
                    tours: [{ tourId: 't1', tourName: 'Tour', steps: [] }],
                };
                api.renderWidget(document.getElementById('object'), layout, {
                    appId: 'app',
                    sheetId: 'sheet',
                    platformType: 'client-managed',
                });
                const adapter = {
                    getToolbarAnchor: () => document.getElementById('toolbar'),
                    getCurrentSheetId: () => 'sheet',
                };
                api.registerToolbarTours(
                    'obj1',
                    layout,
                    adapter,
                    { type: 'client-managed', codePath: 'test', version: null },
                    'app'
                );
                const texts = {
                    widget: document.querySelector('.onboard-qs-start-btn')?.textContent.trim(),
                    toolbar: document.querySelector('.oqs-toolbar-btn')?.title,
                };
                api.unregisterToolbarTours('obj1', { clearConfig: true });
                return texts;
            },
            locale,
            widget
        );
    } finally {
        await page.close();
    }
}

for (const [locale, expected] of [
    ['sv-SE', 'Starta guide'],
    ['pt-BR', 'Start Tour'],
]) {
    test(`start buttons with no text of their own show it in the Sense UI language (${locale}, #382)`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        assert.deepEqual(await buttonTexts(locale, { buttonText: '', toolbarButtonText: '' }), {
            widget: expected,
            toolbar: expected,
        });
    });
}

test('start buttons keep a text of their own in any Sense UI language (#382)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    assert.deepEqual(
        await buttonTexts('sv-SE', { buttonText: 'Take a tour', toolbarButtonText: 'Help' }),
        { widget: 'Take a tour', toolbar: 'Help' }
    );
});
