/**
 * Tests for importing tours (src/tour/tour-io.js) with the real DOMPurify, in
 * headless Chrome: imported plain-text fields keep their text (#321).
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
                `export { importFromFile } from ${JSON.stringify(path.join(root, 'src', 'tour', 'tour-io.js'))};`,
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
