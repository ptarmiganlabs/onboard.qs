/**
 * Tests for how a tour ends (#408), in headless Chrome with the real tour
 * runner and driver.js: a tour the user has been shown is marked as seen, and
 * its onComplete is called, once each, whichever way it ends and however soon.
 *
 * driver.js calls its own onDestroyed only once the first step's animation is
 * done, 0.4 s after the tour appears, so each way is tried before and after.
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
const src = (...parts) => JSON.stringify(path.join(root, 'src', ...parts));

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
            contents: `export { runTour, closeTourForSheet, highlightStep } from ${src('tour', 'tour-runner.js')};`,
            resolveDir: root,
        },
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
 * Open a page, on the sheet `sheet1`, and start a tour there.
 *
 * `window.ended` lists what the end of the tour did, oldest first: `seen
 * <key>` for each tour stored as seen, and `complete`.
 *
 * @param {object[]} steps - The tour's steps.
 * @param {object} [options] - Options.
 * @param {boolean} [options.animating] - Whether time stands still, so the first step's animation
 *   never gets done.
 * @param {string} [options.breaking] - A selector that throws when driver.js looks for it.
 * @returns {Promise<boolean>} Whether the tour was shown, according to runTour().
 */
async function startTour(steps, { animating = false, breaking = '' } = {}) {
    page = await browser.newPage();
    await page.setContent('<!DOCTYPE html><html><body><p>Sheet</p></body></html>');
    await page.addScriptTag({ content: bundle });
    return page.evaluate(
        async (steps, animating, breaking) => {
            window.ended = [];
            // driver.js reads the clock at each frame of an animation
            const now = Date.now();
            if (animating) Date.now = () => now;
            Object.defineProperty(window, 'localStorage', {
                value: { setItem: (key) => window.ended.push(`seen ${key}`) },
            });
            const find = document.querySelector.bind(document);
            document.querySelector = (selector) => {
                if (selector === breaking) throw new Error('could not look for it');
                return find(selector);
            };
            window.location.hash = '/sheet/sheet1';
            window.tour = await window.onboard.runTour(
                { tourId: 't1', tourName: 'Demo', steps },
                {
                    platformType: 'client-managed',
                    appId: 'app1',
                    sheetId: 'sheet1',
                    onComplete: () => window.ended.push('complete'),
                }
            );
            return Boolean(window.tour);
        },
        steps,
        animating,
        breaking
    );
}

/** What the end of that tour does, once each. */
const ENDED_ONCE = ['seen onboard-qs:app1:sheet1:t1:v1', 'complete'];

/** A step without a target. */
const dialogStep = { selectorType: 'none', popoverTitle: 'Dialog' };

/**
 * The ways a tour with one step ends. Each runs in the page, so that nothing
 * but the test decides how long after the start it happens.
 */
const ENDINGS = {
    Done: () => document.querySelector('.driver-popover-next-btn').click(),
    'the close button': () => document.querySelector('.driver-popover-close-btn').click(),
    Escape: () =>
        document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true })),
    'a click on the dimmed area': () =>
        document
            .querySelector('.driver-overlay path')
            .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
    'leaving the sheet': () => {
        window.location.hash = '/sheet/sheet2';
        window.onboard.closeTourForSheet('sheet1');
    },
    'driver.js failing to show a step': () => {
        window.tour.moveTo = () => {
            throw new Error('no place for it');
        };
        document.querySelector('.driver-popover-next-btn').click();
    },
};

for (const [name, end] of Object.entries(ENDINGS)) {
    for (const early of [true, false]) {
        const when = early ? 'at once' : 'after its first animation';
        test(`a tour ended by ${name} ${when} counts as seen, once (#408)`, async (t) => {
            if (unavailable) return t.skip(unavailable);
            assert.equal(await startTour([dialogStep], { animating: early }), true);
            // The dimmed area is there from the first frame. __activeStep is set once the
            // animation is done
            await page.waitForSelector('.driver-overlay');
            if (!early) await page.waitForFunction(() => window.tour.getState('__activeStep'));
            await page.evaluate(end);
            await page.waitForFunction(() => !document.querySelector('.driver-popover'));
            assert.deepEqual(await page.evaluate(() => window.ended), ENDED_ONCE);

            // Nothing that comes after the end counts again
            await page.evaluate(() => {
                window.tour.destroy();
                window.onboard.closeTourForSheet('sheet1');
            });
            assert.deepEqual(await page.evaluate(() => window.ended), ENDED_ONCE);
        });
    }
}

test("a tour driver.js can't show doesn't count as seen", async (t) => {
    if (unavailable) return t.skip(unavailable);
    const target = { selectorType: 'css', customCssSelector: '#target', popoverTitle: 'Target' };
    assert.equal(await startTour([target], { breaking: '#target' }), false);
    assert.deepEqual(await page.evaluate(() => window.ended), []);
    assert.equal(await page.evaluate(() => document.body.className), '');
});

test('a highlight whose text fails is closed, and the next tour still counts when it ends', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await startTour([dialogStep]);
    const [error, closed] = await page.evaluate(async (step) => {
        window.tour.destroy();
        window.ended.length = 0;
        let error = '';
        let closed = 0;
        const bad = { ...step, popoverDescription: 123 };
        try {
            window.onboard.highlightStep(bad, 'client-managed', undefined, undefined, () => {
                closed += 1;
            });
        } catch (err) {
            error = err.name;
        }
        window.tour = await window.onboard.runTour(
            { tourId: 't1', tourName: 'Demo', steps: [step] },
            { appId: 'app1', sheetId: 'sheet1', onComplete: () => window.ended.push('complete') }
        );
        return [error, closed];
    }, dialogStep);
    assert.equal(error, 'TypeError');
    assert.equal(closed, 1);
    assert.deepEqual(await page.evaluate(() => window.ended), []);
    await page.evaluate(ENDINGS['leaving the sheet']);
    assert.deepEqual(await page.evaluate(() => window.ended), ENDED_ONCE);
    assert.equal(await page.$('.driver-popover'), null);
});

test('starting a tour closes a highlight that is still there, which then leaves the tour alone', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await startTour([dialogStep]);
    const [closed, title] = await page.evaluate(async (step) => {
        window.tour.destroy();
        window.ended.length = 0;
        let closed = 0;
        const highlight = window.onboard.highlightStep(
            { ...step, popoverTitle: 'Highlight' },
            'client-managed',
            undefined,
            undefined,
            () => {
                closed += 1;
            }
        );
        window.tour = await window.onboard.runTour(
            { tourId: 't1', tourName: 'Demo', steps: [step] },
            { appId: 'app1', sheetId: 'sheet1', onComplete: () => window.ended.push('complete') }
        );
        highlight.destroy();
        return [closed, document.querySelector('.driver-popover-title')?.textContent];
    }, dialogStep);
    assert.equal(closed, 1);
    assert.equal(title, 'Dialog');
    assert.deepEqual(await page.evaluate(() => window.ended), []);
    await page.evaluate(ENDINGS['the close button']);
    assert.deepEqual(await page.evaluate(() => window.ended), ENDED_ONCE);
    assert.equal(await page.$('.driver-popover'), null);
});
