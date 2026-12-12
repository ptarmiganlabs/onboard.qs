/**
 * Tests for the popover theme of each Onboard.qs object (#319), with the
 * real src/style.css and driver.js's CSS in headless Chrome: a tour's
 * dialogs get the colours of the object the tour belongs to, whichever
 * object rendered last.
 *
 * It uses the puppeteer that md-to-pdf brings in, and the tests are skipped
 * when that or its Chrome isn't there.
 *
 * Run with `npm test`.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

let browser;
let page;
let unavailable;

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
            contents: `export { resolveTheme, injectPopoverTheme } from ${JSON.stringify(path.join(root, 'src', 'theme', 'resolve.js'))};`,
            resolveDir: root,
        },
        bundle: true,
        format: 'iife',
        globalName: 'onboardTheme',
        write: false,
        logLevel: 'silent',
    });
    const driverCss = createRequire(path.join(root, 'package.json')).resolve(
        'driver.js/dist/driver.css'
    );
    page = await browser.newPage();
    await page.setContent('<!DOCTYPE html><html><head></head><body></body></html>');
    // style.css before driver.css, as in Sense
    await page.addStyleTag({
        content: await readFile(path.join(root, 'src', 'style.css'), 'utf8'),
    });
    await page.addStyleTag({ content: await readFile(driverCss, 'utf8') });
    await page.addScriptTag({ content: outputFiles[0].text });
});

after(() => browser?.close());

/** The two objects from #319, each with its own popover colours. */
const OBJECTS = {
    blue: { title: '#0C3256', text: '#1E3A5F', button: '#165A9B' },
    gold: { title: '#8A6D00', text: '#5C4800', button: '#C99A00' },
};

/**
 * Render the objects' themes in the given order, as their render effects do,
 * and read the colours of a dialog of each object.
 *
 * @param {string[]} order - Object IDs, in the order they render.
 * @returns {Promise<object>} For each object, its dialog's title, text and button colours.
 */
const renderAndRead = (order) =>
    page.evaluate(
        (objects, order) => {
            const { resolveTheme, injectPopoverTheme } = window.onboardTheme;
            for (const id of order) {
                const c = objects[id];
                const layout = {
                    qInfo: { qId: id },
                    popoverTitleColor: { color: c.title },
                    popoverTextColor: { color: c.text },
                    popoverButtonBgColor: { color: c.button },
                };
                injectPopoverTheme(id, resolveTheme(layout));
            }
            const read = {};
            for (const id of Object.keys(objects)) {
                // A dialog as driver.js builds it, with the classes the runner gives it
                const dialog = document.createElement('div');
                dialog.className = `driver-popover onboard-qs-popover onboard-qs-popover--${id}`;
                dialog.innerHTML =
                    '<header class="driver-popover-title">Title</header>' +
                    '<div class="driver-popover-description">Text</div>' +
                    '<footer class="driver-popover-footer"><button class="driver-popover-next-btn">Done</button></footer>';
                document.body.appendChild(dialog);
                const color = (selector, prop) =>
                    getComputedStyle(dialog.querySelector(selector))[prop];
                read[id] = {
                    title: color('.driver-popover-title', 'color'),
                    text: color('.driver-popover-description', 'color'),
                    button: color('.driver-popover-next-btn', 'backgroundColor'),
                };
                dialog.remove();
            }
            return read;
        },
        OBJECTS,
        order
    );

/**
 * A hex colour as getComputedStyle() reports it.
 *
 * @param {string} hex - `#RRGGBB`.
 * @returns {string} `rgb(r, g, b)`.
 */
const rgb = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
};

test("each object's dialogs get its own colours, whichever object rendered last (#319)", async (t) => {
    if (unavailable) return t.skip(unavailable);
    for (const order of [
        ['blue', 'gold'],
        ['gold', 'blue'],
    ]) {
        const read = await renderAndRead(order);
        for (const [id, c] of Object.entries(OBJECTS)) {
            assert.deepEqual(
                read[id],
                { title: rgb(c.title), text: rgb(c.text), button: rgb(c.button) },
                `${id}, after rendering ${order.join(' then ')}`
            );
        }
    }
});

test('each object has one style element, updated when it renders again', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await renderAndRead(['blue', 'gold']);
    // Blue renders again, with Gold's colours
    const after = await page.evaluate((gold) => {
        const { resolveTheme, injectPopoverTheme } = window.onboardTheme;
        injectPopoverTheme(
            'blue',
            resolveTheme({ qInfo: { qId: 'blue' }, popoverTitleColor: { color: gold.title } })
        );
        const styles = [...document.querySelectorAll('style[id^="onboard-qs-popover--"]')];
        return {
            ids: styles.map((s) => s.id).sort(),
            blue: document.getElementById('onboard-qs-popover--blue').textContent,
        };
    }, OBJECTS.gold);
    assert.deepEqual(after.ids, ['onboard-qs-popover--blue', 'onboard-qs-popover--gold']);
    assert.match(after.blue, new RegExp(`--oqs-popover-title: ${OBJECTS.gold.title}`));
    assert.doesNotMatch(after.blue, new RegExp(OBJECTS.blue.title));
});
