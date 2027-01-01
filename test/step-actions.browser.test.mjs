/**
 * Tests for step actions (#363) and for putting back what they changed (#364)
 * in headless Chrome, with the real tour editor, tour runner and driver.js and
 * a fake Qlik app: the editor's Step actions section, its step preview, a tour
 * whose popover waits for a chart to redraw, and the ways a tour ends.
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
const DRIVER_CSS = path.join(root, 'node_modules', 'driver.js', 'dist', 'driver.css');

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
            contents: [
                `export { openTourEditor } from ${src('ui', 'tour-editor.js')};`,
                `export { runTour, closeTourForSheet } from ${src('tour', 'tour-runner.js')};`,
                `export { extensionState } from ${src('util', 'extension-state.js')};`,
            ].join('\n'),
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
 * Open a page with the bundle and a fake Qlik app in `window.app`, whose
 * chart `chart1` shows the measure in `vMeasure`. A changed variable makes
 * the chart calculate for 150 ms, and then draw in two goes 100 ms apart.
 *
 * `window.log` holds what happened, oldest first.
 *
 * @returns {Promise<void>} Resolves once the page is ready.
 */
async function openPage() {
    page = await browser.newPage();
    await page.setContent(
        '<!DOCTYPE html><html><body><div class="qv-object-chart1" style="width:200px;height:100px">Sales</div></body></html>'
    );
    await page.addScriptTag({ content: bundle });
    await page.evaluate(() => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        window.log = [];
        window.variables = { vMeasure: 'Sales', vYear: '2025' };
        let calculated = Promise.resolve();
        const change = async (name, value) => {
            window.variables[name] = value;
            window.log.push(`${name}=${value}`);
            calculated = wait(150);
            calculated.then(async () => {
                // A chart in a tab that isn't open is not on the page
                const chart = document.querySelector('.qv-object-chart1');
                if (chart) chart.textContent = 'drawing';
                await wait(100);
                if (chart) chart.textContent = window.variables.vMeasure;
                window.log.push('drawn');
            });
        };
        window.app = {
            checkExpression: async () => ({ qErrorMsg: '' }),
            evaluate: async (formula) => `result of ${formula}`,
            getVariableByName: async (name) => {
                if (!(name in window.variables)) throw new Error('Object not found');
                return {
                    getRawContent: async () => window.variables[name],
                    getLayout: async () => ({
                        qText: window.variables[name],
                        qNum: Number(window.variables[name]),
                    }),
                    setStringValue: (value) => change(name, value),
                    setDualValue: (text) => change(name, text),
                };
            },
            getObject: async () => ({ getLayout: () => calculated }),
            createSessionObject: async () => ({
                id: 'list',
                getLayout: async () => ({
                    qVariableList: { qItems: [{ qName: 'vYear' }, { qName: 'vMeasure' }] },
                }),
            }),
            destroySessionObject: async () => window.log.push('list removed'),
        };
        // Logs when a popover appears, and what the chart shows then
        new MutationObserver(() => {
            const popover = document.querySelector('.driver-popover');
            const title = popover?.querySelector('.driver-popover-title')?.textContent;
            if (!title || title === window.lastTitle) return;
            window.lastTitle = title;
            window.log.push(
                `${title} over ${document.querySelector('.qv-object-chart1').textContent}`
            );
        }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
}

/**
 * Open the tour editor on one tour.
 *
 * @param {object[]} steps - The tour's steps.
 * @param {object} [options] - Options.
 * @param {number|null} [options.pick] - Index of the step to select; null for none.
 * @param {object} [options.params] - openTourEditor() parameters to add.
 * @param {object} [options.layout] - Layout properties to add.
 * @param {object[]} [options.stored] - The steps as stored, when they differ from the layout's.
 * @param {object} [options.tour] - Tour settings to add.
 * @returns {Promise<void>} Resolves once the editor is open.
 */
async function openEditor(
    steps,
    { pick = 0, params = {}, layout = {}, stored = steps, tour = {} } = {}
) {
    await openPage();
    await page.evaluate(
        async (steps, params, layout, stored, tour) => {
            const tours = [{ tourId: 't1', tourName: 'Demo', ...tour, steps }];
            window.saved = [];
            const properties = () => ({
                ...layout,
                tours: [{ ...tours[0], steps: JSON.parse(JSON.stringify(stored)) }],
            });
            await window.onboard.openTourEditor({
                layout: { ...layout, tours },
                model: {
                    getProperties: async () => properties(),
                    getEffectiveProperties: async () => properties(),
                    setProperties: async (props) => window.saved.push(props),
                },
                app: window.app,
                sheetObjects: [{ id: 'chart1', title: 'Chart', type: 'barchart' }],
                ...params,
            });
        },
        steps,
        params,
        layout,
        stored,
        tour
    );
    if (pick !== null) await pickStep(pick);
}

/**
 * Select a step in the editor's list.
 *
 * @param {number} index - The step's index.
 * @returns {Promise<void>} Resolves once its details are shown.
 */
const pickStep = (index) =>
    page.click(
        `.onboard-qs-editor__step-item[data-step-index="${index}"] .onboard-qs-editor__step-name`
    );

/**
 * Selector of a control in one of the action rows.
 *
 * @param {number} row - The action's index.
 * @param {string} control - What follows `onboard-qs-editor__action-` in the control's class.
 * @returns {string} CSS selector.
 */
const inRow = (row, control) =>
    `.onboard-qs-editor__action[data-action-index="${row}"] .onboard-qs-editor__action-${control}`;

const ADD = '.onboard-qs-editor__action-add';
const WAIT = '.onboard-qs-editor__step-wait-redraw';
const NOTE = '.onboard-qs-editor__preview-note';

/**
 * Click Save, and give the steps that were stored.
 *
 * @returns {Promise<object[]>} The tour's steps as saved.
 */
async function save() {
    await page.click('.onboard-qs-editor__save');
    await page.waitForFunction(() => window.saved.length > 0);
    return page.evaluate(() => window.saved.at(-1).tours[0].steps);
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
 * The class of the focused control, after `onboard-qs-editor__action-`, and
 * the row it is in.
 *
 * @returns {Promise<string>} Such as `variable 1`, or `add` outside the rows.
 */
const focused = () =>
    page.evaluate(() => {
        const control = document.activeElement;
        const name = [...control.classList]
            .find((c) => c.startsWith('onboard-qs-editor__action-'))
            ?.replace('onboard-qs-editor__action-', '');
        const row = control.closest('.onboard-qs-editor__action')?.dataset.actionIndex;
        return [name, row].filter((part) => part !== undefined).join(' ');
    });

/** A step with the chart as its target. */
const chartStep = { selectorType: 'object', targetObjectId: 'chart1', popoverTitle: 'Chart' };

/** A step without a target. */
const dialogStep = { selectorType: 'none', popoverTitle: 'Dialog' };

/**
 * An action that sets a variable.
 *
 * @param {string} variable - Variable name.
 * @param {string} value - Value or formula.
 * @returns {object} The action.
 */
const set = (variable, value) => ({ type: 'setVariable', variable, value });

test('actions are added, filled in, moved and deleted, and Save stores them', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([chartStep]);
    assert.equal(await page.$(WAIT), null);
    assert.equal(await page.$eval(NOTE, (note) => note.hidden), true);

    await page.click(ADD);
    assert.equal(await focused(), 'variable 0');
    await page.keyboard.type('vMeasure');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Margin');
    await page.click(ADD);
    assert.equal(await focused(), 'variable 1');
    await page.keyboard.type('vYear');
    await page.type(inRow(1, 'value'), "=Year(Today()) & '<b>'");
    await page.click(ADD);
    assert.equal(await page.$eval(NOTE, (note) => note.hidden), false);
    assert.match(
        await page.$eval(NOTE, (note) => note.textContent),
        /closing the preview puts them back/
    );

    await page.click(inRow(1, 'up'));
    assert.equal(await focused(), 'down 0');
    await page.click(inRow(2, 'delete'));
    assert.equal(await focused(), 'delete 1');

    assert.deepEqual(await save(), [
        {
            ...chartStep,
            // A formula is stored as text, so the engine leaves it alone until the step is shown
            actions: [set('vYear', "=Year(Today()) & '<b>'"), set('vMeasure', 'Margin')],
            // On for the first action of a step with a Sheet Object target
            waitForRedraw: true,
        },
    ]);
});

test('Wait for the target object is offered for a Sheet Object only, and can be turned off', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([chartStep, dialogStep]);
    await page.click(ADD);
    assert.equal(await page.$eval(WAIT, (box) => box.checked), true);
    await page.click(WAIT);
    await pickStep(1);
    await page.click(ADD);
    assert.equal(await page.$(WAIT), null);
    const empty = set('', '');
    assert.deepEqual(await save(), [
        { ...chartStep, actions: [empty] },
        { ...dialogStep, actions: [empty] },
    ]);
});

test('deleting the last action leaves the step as it was, with nothing unsaved', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([chartStep]);
    await page.click(ADD);
    await page.click(inRow(0, 'delete'));
    assert.equal(await focused(), 'add');
    assert.equal(await page.$eval(NOTE, (note) => note.hidden), true);
    assert.equal(await closesWithoutAsking(), true);
});

test('looking at a step with actions changes nothing', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([
        { ...chartStep, actions: [set('vYear', 2026), { type: 'later', a: 1 }, null] },
        { ...chartStep, actions: 'not a list', waitForRedraw: 'yes' },
    ]);
    assert.equal(await page.$eval(inRow(0, 'value'), (input) => input.value), '2026');
    await pickStep(1);
    assert.equal(await page.$(inRow(0, 'delete')), null);
    assert.equal(await closesWithoutAsking(), true);
});

test('an action of an unknown type is kept, and can be moved and deleted', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const later = { type: 'selectInField', field: 'Year', values: ['2026'] };
    await openEditor([{ ...dialogStep, actions: [later, set('vYear', '1'), { type: 'other' }] }]);
    assert.equal(await page.$(inRow(0, 'variable')), null);
    assert.match(
        await page.$eval(inRow(0, 'unsupported'), (note) => note.textContent),
        /doesn't support this action/
    );
    await page.click(inRow(0, 'down'));
    await page.click(inRow(2, 'delete'));
    assert.deepEqual((await save())[0].actions, [set('vYear', '1'), later]);
});

test('nothing in an action is rendered as HTML', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const html = '"><img src=x onerror="window.hacked = true">';
    await openEditor([
        { ...dialogStep, actions: [set(html, html), { type: html, variable: html }, html] },
    ]);
    assert.equal(await page.$('.onboard-qs-editor__actions img'), null);
    assert.equal(await page.$eval(inRow(0, 'variable'), (input) => input.value), html);
    assert.equal(await page.$eval(inRow(0, 'value'), (input) => input.value), html);
    assert.equal(await page.evaluate(() => window.hacked), undefined);
});

test("the variable field suggests the app's variables, and takes any other name", async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([dialogStep], { pick: null });
    // Nothing is asked of the app until a step is shown
    assert.equal(await page.$('datalist'), null);
    await pickStep(0);
    await page.click(ADD);
    await page.waitForFunction(() => window.log.includes('list removed'));
    assert.deepEqual(
        await page.$eval(inRow(0, 'variable'), (input) =>
            [...input.list.options].map((option) => option.value)
        ),
        ['vMeasure', 'vYear']
    );
    await page.type(inRow(0, 'variable'), 'vNotThereYet');
    assert.equal((await save())[0].actions[0].variable, 'vNotThereYet');
});

test('a formula stored through the engine API is shown and saved as =text', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([{ ...dialogStep, actions: [set('vYear', '2026')] }], {
        stored: [
            {
                ...dialogStep,
                actions: [set('vYear', { qStringExpression: { qExpr: 'Year(Today())' } })],
            },
        ],
    });
    assert.equal(await page.$eval(inRow(0, 'value'), (input) => input.value), '=Year(Today())');
    assert.deepEqual((await save())[0].actions, [set('vYear', '=Year(Today())')]);
});

test("a linked copy's actions are shown, but can't be changed", async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([{ ...chartStep, actions: [set('vYear', '1')], waitForRedraw: true }], {
        layout: { qExtendsId: 'master1' },
    });
    const controls = await page.$$eval(
        '.onboard-qs-editor__actions :is(input, select, button)',
        (all) => all.map((control) => control.disabled)
    );
    assert.equal(controls.length, 8);
    assert.equal(controls.every(Boolean), true);
    assert.equal(
        await page.$eval('.onboard-qs-editor__preview-step', (button) => button.disabled),
        false
    );
});

test('the editor opens at the step the property panel asks for', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const steps = [dialogStep, { ...dialogStep, actions: [set('vYear', '1')] }];
    await openEditor(steps, {
        pick: null,
        params: { actionsOf: { tourIndex: 0, stepIndex: 1 } },
    });
    assert.equal(await page.$eval(inRow(0, 'variable'), (input) => input.value), 'vYear');
    await page.close();
    // A step that isn't there opens the editor as before
    await openEditor(steps, { pick: null, params: { actionsOf: { tourIndex: 3, stepIndex: 1 } } });
    assert.notEqual(await page.$('.onboard-qs-editor__tour-name-input'), null);
});

/**
 * Whether the editor is on screen, rather than hidden for a preview.
 *
 * @returns {Promise<boolean>} True if it shows.
 */
const editorShows = () =>
    page.$eval('#onboard-qs-editor-overlay', (overlay) => overlay.style.display !== 'none');

const PREVIEW = '.onboard-qs-editor__preview-step';

/**
 * Dismiss a preview with Escape.
 *
 * @returns {Promise<void>} Resolves once the key was pressed.
 */
const pressEscape = () => page.keyboard.press('Escape');

test('Preview runs the actions, waits for the chart, and shows the step', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([{ ...chartStep, actions: [set('vMeasure', 'Margin')], waitForRedraw: true }]);
    await page.click(PREVIEW);
    assert.equal(await editorShows(), false);
    await page.waitForSelector('.driver-popover');
    assert.deepEqual(
        (await page.evaluate(() => window.log)).filter((entry) => entry !== 'list removed'),
        ['vMeasure=Margin', 'drawn', 'Chart over Margin']
    );
    await pressEscape();
    assert.equal(await editorShows(), true);
    assert.equal(await page.$('.driver-popover'), null);
});

test('a preview dismissed while its actions run is not shown, and sets nothing more', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([{ ...chartStep, actions: [set('vYear', '1'), set('vMeasure', 'Margin')] }]);
    await page.evaluate(() => {
        const get = window.app.getVariableByName;
        window.app.getVariableByName = (name) =>
            new Promise((resolve) => {
                window.answer = () => resolve(get(name));
            });
    });
    await page.click(PREVIEW);
    await page.waitForFunction(() => window.answer);
    assert.equal(await editorShows(), false);
    await pressEscape();
    assert.equal(await editorShows(), true);
    await page.evaluate(async () => {
        window.answer();
        await new Promise((resolve) => setTimeout(resolve, 100));
    });
    assert.deepEqual(await page.evaluate(() => window.variables), {
        vMeasure: 'Sales',
        vYear: '2025',
    });
    assert.equal(await page.$('.driver-popover'), null);
    assert.equal(await editorShows(), true);
});

test('Preview shows the step also when its actions fail, and stays immediate without any', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([{ ...dialogStep, actions: [set('vYear', '1')] }, chartStep]);
    await page.evaluate(() => {
        window.app.getVariableByName = () => {
            throw new Error('engine gone');
        };
    });
    await page.click(PREVIEW);
    await page.waitForSelector('.driver-popover');
    await pressEscape();
    assert.equal(await editorShows(), true);

    await pickStep(1);
    const shownAtOnce = await page.evaluate((selector) => {
        document.querySelector(selector).click();
        return Boolean(document.querySelector('.driver-popover'));
    }, PREVIEW);
    assert.equal(shownAtOnce, true);
});

for (const waitForRedraw of [true, false]) {
    test(`the preview opens the tab its chart is in, and stays (waitForRedraw ${waitForRedraw})`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditor([{ ...chartStep, actions: [set('vYear', '1')], waitForRedraw }]);
        await page.evaluate(() => {
            // The chart is on the page only once its tab was clicked
            const chart = document.querySelector('.qv-object-chart1');
            const tab = document.createElement('button');
            tab.dataset.testid = 'container-tab-t1';
            tab.addEventListener('click', () => document.body.append(chart));
            chart.replaceWith(tab);
            window.onboard.extensionState.tabContainerMap = {
                chart1: { containerId: 'tabs', tabCId: 't1', tabLabel: 'Chart' },
            };
            // Long enough for the preview to listen for clicks before the tab is opened
            const get = window.app.getVariableByName;
            window.app.getVariableByName = async (name) => {
                await new Promise((resolve) => setTimeout(resolve, 100));
                return get(name);
            };
        });
        await page.click(PREVIEW);
        await page.waitForFunction(() => window.log.includes('drawn'));
        await page.waitForSelector('.driver-popover', { timeout: 3000 });
        assert.equal(await editorShows(), false);

        // The user's own click still ends it. driver.js's CSS puts the popover above the overlay
        await page.addStyleTag({ path: DRIVER_CSS });
        await page.click('.driver-popover-title');
        assert.equal(await editorShows(), true);
        assert.equal(await page.$('.driver-popover'), null);
    });
}

test('the time a preview stays on screen starts once its actions have run', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([{ ...dialogStep, actions: [set('vYear', '1'), set('vYear', '2')] }]);
    await page.evaluate(() => {
        // The preview's 5 seconds pass in 400 ms here, and the two actions take 500 ms together
        const { setTimeout: original } = window;
        const get = window.app.getVariableByName;
        window.setTimeout = (work, ms) => original(work, ms === 5000 ? 400 : ms);
        window.app.getVariableByName = async (name) => {
            await new Promise((resolve) => original(resolve, 250));
            return get(name);
        };
    });
    await page.click(PREVIEW);
    await page.waitForSelector('.driver-popover', { timeout: 3000 });
    assert.equal(await editorShows(), false);
    await page.waitForFunction(() => !document.querySelector('.driver-popover'), { timeout: 3000 });
    assert.equal(await editorShows(), true);
});

/** What the app's variables hold before a tour or preview. */
const BEFORE = { vMeasure: 'Sales', vYear: '2025' };

/**
 * Read the app's variables.
 *
 * @returns {Promise<Record<string, string>>} Their values, by name.
 */
const variables = () => page.evaluate(() => window.variables);

/** The ways a preview closes. */
const CLOSINGS = {
    Escape: pressEscape,
    'a click': async () => {
        // driver.js's CSS puts the popover above the overlay
        await page.addStyleTag({ path: DRIVER_CSS });
        await page.click('.driver-popover-title');
    },
    'its time running out': () =>
        page.waitForFunction(() => !document.querySelector('.driver-popover'), { timeout: 3000 }),
    // Its buttons are hidden during a preview, but closing it cleans up all the same
    'the editor closing': () =>
        page.$eval('.onboard-qs-editor__cancel', (button) => button.click()),
};

for (const [name, close] of Object.entries(CLOSINGS)) {
    test(`a preview closed by ${name} puts back what it changed (#364)`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditor([
            {
                ...dialogStep,
                actions: [set('vYear', '1'), set('vMeasure', 'A'), set('vYear', '2')],
            },
        ]);
        await page.evaluate(() => {
            // The preview's 5 seconds pass in 500 ms here
            const { setTimeout: original } = window;
            window.setTimeout = (work, ms) => original(work, ms === 5000 ? 500 : ms);
        });
        await page.click(PREVIEW);
        await page.waitForSelector('.driver-popover');
        assert.deepEqual(await variables(), { vMeasure: 'A', vYear: '2' });
        await close();
        assert.deepEqual(await variables(), BEFORE);
        assert.equal(await page.$('.driver-popover'), null);
    });
}

/**
 * Click the dimmed area, below everything the tests put on the page.
 *
 * @returns {Promise<void>} Resolves once it was clicked.
 */
async function clickDimmedArea() {
    // The dimmed area is there one frame after the popover
    await page.waitForSelector('.driver-overlay');
    await page.mouse.click(20, 580);
}

/** What the user can do to a preview. Each closes it. */
const DISMISSALS = {
    'a click on the dimmed area': clickDimmedArea,
    "a click on the popover's edge": async () => {
        const box = await (await page.$('.driver-popover')).boundingBox();
        await page.mouse.click(box.x + 3, box.y + 3);
    },
    'a click on its text': () => page.click('.driver-popover-title'),
    Escape: pressEscape,
    // A click made by a script, which the editor itself doesn't count
    'driver.js closing it by itself': async () => {
        await page.waitForSelector('.driver-overlay');
        await page.evaluate(() =>
            document
                .querySelector('.driver-overlay path')
                .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        );
    },
};

for (const [name, dismiss] of Object.entries(DISMISSALS)) {
    for (const [when, animating] of [
        ['at once', true],
        ['after its first animation', false],
    ]) {
        test(`a preview closed by ${name} ${when} brings the editor back (#409)`, async (t) => {
            if (unavailable) return t.skip(unavailable);
            for (const step of [chartStep, dialogStep]) {
                await openEditor([{ ...step, actions: [set('vYear', '1')] }]);
                await page.addStyleTag({ path: DRIVER_CSS });
                if (animating) {
                    // driver.js reads the clock at each frame of an animation
                    await page.evaluate(() => {
                        const now = Date.now();
                        Date.now = () => now;
                    });
                }
                await page.click(PREVIEW);
                await page.waitForSelector('.driver-popover');
                assert.equal(await editorShows(), false);
                if (!animating) await new Promise((resolve) => setTimeout(resolve, 600));
                await dismiss();
                assert.equal(await editorShows(), true);
                assert.equal(await page.$('.driver-popover'), null);
                assert.equal(await page.$('.driver-overlay'), null);
                assert.deepEqual(await variables(), BEFORE);
                await page.close();
            }
            page = null;
        });
    }
}

test('Escape right after the click on Preview closes the preview, not the editor (#409)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([chartStep]);
    await page.evaluate((selector) => {
        const button = document.querySelector(selector);
        button.focus();
        button.click();
        // The browser takes the focus from the hidden button at its next frame
        document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        );
    }, PREVIEW);
    assert.equal(await editorShows(), true);
    assert.equal(await page.$('.driver-popover'), null);
});

/**
 * Open the editor on a step whose chart is in a tab that is not open, and
 * click Preview. The chart is on the page 300 ms after its tab was clicked,
 * and `window.tabOpened` is set then.
 *
 * @returns {Promise<void>} Resolves once Preview was clicked.
 */
async function previewInClosedTab() {
    await openEditor([chartStep]);
    await page.addStyleTag({ path: DRIVER_CSS });
    await page.evaluate(() => {
        const chart = document.querySelector('.qv-object-chart1');
        const tab = document.createElement('button');
        tab.dataset.testid = 'container-tab-t1';
        tab.addEventListener('click', () =>
            setTimeout(() => {
                document.body.append(chart);
                window.tabOpened = true;
            }, 300)
        );
        chart.replaceWith(tab);
        window.onboard.extensionState.tabContainerMap = {
            chart1: { containerId: 'tabs', tabCId: 't1', tabLabel: 'Chart' },
        };
    });
    await page.click(PREVIEW);
}

test('a preview that waited for its tab brings the editor back at once too (#409)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await previewInClosedTab();
    assert.equal(await page.$('.driver-popover'), null);
    await page.waitForSelector('.driver-popover');
    assert.equal(await editorShows(), false);
    await clickDimmedArea();
    assert.equal(await editorShows(), true);
    assert.equal(await page.$('.driver-popover'), null);
});

test('a preview dismissed while its tab opens is not shown over the editor (#409)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await previewInClosedTab();
    await pressEscape();
    assert.equal(await editorShows(), true);
    await page.waitForFunction(() => window.tabOpened);
    // The wait for the chart looks for it every 50 ms
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(await page.$('.driver-popover'), null);
    assert.equal(await page.evaluate(() => document.body.className), '');
    assert.equal(await editorShows(), true);
});

/**
 * Open the editor on one step, on the sheet `sheet1`, with what it takes to
 * start a tour there too: `window.startOther(steps)` starts one, and gives
 * whether it was shown. `window.ended` lists what the end of a tour did, as
 * in tour-end.browser.test.mjs.
 *
 * @param {object} step - The step to preview.
 * @returns {Promise<void>} Resolves once the editor is open.
 */
async function openEditorNextToTours(step) {
    await openEditor([step]);
    await page.addStyleTag({ path: DRIVER_CSS });
    await page.evaluate(() => {
        window.location.hash = '/sheet/sheet1';
        window.ended = [];
        Object.defineProperty(window, 'localStorage', {
            value: { setItem: (key) => window.ended.push(`seen ${key}`) },
        });
        window.app.id = 'app1';
        window.onboard.extensionState.app = window.app;
        window.startOther = async (steps, sheetId = 'sheet1') =>
            Boolean(
                await window.onboard.runTour(
                    { tourId: 't2', tourName: 'Other', steps },
                    {
                        platformType: 'client-managed',
                        appId: 'app1',
                        sheetId,
                        onComplete: () => window.ended.push('complete'),
                    }
                )
            );
    });
}

/** What the end of that other tour does, once each. */
const OTHER_ENDED = ['seen onboard-qs:app1:sheet1:t2:v1', 'complete'];

/** Steps of that other tour. They change the variable that the previews change, and one more. */
const otherSteps = [
    {
        ...dialogStep,
        popoverTitle: 'Other',
        actions: [set('vYear', '1'), set('vMeasure', 'Margin')],
    },
];

/** A step to preview that changes a variable. */
const previewed = { ...dialogStep, popoverTitle: 'Previewed', actions: [set('vYear', '2')] };

/** What the variables hold during that preview. */
const PREVIEWED = { ...BEFORE, vYear: '2' };

/**
 * The title of the popover on screen.
 *
 * @returns {Promise<string|undefined>} The title, or undefined when there is no popover.
 */
const titleShown = () =>
    page.evaluate(() => document.querySelector('.driver-popover-title')?.textContent);

/**
 * Start the other tour, check that it runs, and end it by leaving the sheet.
 *
 * @returns {Promise<void>} Resolves once the end did everything it should.
 */
async function otherTourRunsAndEnds() {
    assert.equal(await page.evaluate((steps) => window.startOther(steps), otherSteps), true);
    assert.equal(await titleShown(), 'Other');
    assert.deepEqual(await variables(), { vMeasure: 'Margin', vYear: '1' });
    await page.evaluate(() => {
        window.location.hash = '/sheet/sheet2';
        window.onboard.closeTourForSheet('sheet1');
    });
    assert.deepEqual(await page.evaluate(() => window.ended), OTHER_ENDED);
    assert.deepEqual(await variables(), BEFORE);
    assert.equal(await titleShown(), undefined);
    assert.equal(await page.evaluate(() => document.body.className), '');
}

/**
 * Check that the preview is on screen and closes as it should, and that the
 * other tour did nothing meanwhile.
 *
 * @returns {Promise<void>} Resolves once it was closed.
 */
async function onlyPreviewShows() {
    assert.equal(await titleShown(), 'Previewed');
    assert.equal(await editorShows(), false);
    assert.deepEqual(await variables(), PREVIEWED);
    await pressEscape();
    assert.equal(await editorShows(), true);
    assert.equal(await titleShown(), undefined);
    assert.deepEqual(await variables(), BEFORE);
    assert.deepEqual(await page.evaluate(() => window.ended), []);
}

for (const tourBefore of [true, false]) {
    const where = tourBefore ? 'after a tour ran there' : 'where no tour has run';
    test(`a tour does not start while a preview is open, ${where}, but does later`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditorNextToTours(previewed);
        if (tourBefore) {
            await otherTourRunsAndEnds();
            await page.evaluate(() => {
                window.location.hash = '/sheet/sheet1';
                window.ended.length = 0;
            });
        }
        await page.click(PREVIEW);
        await page.waitForSelector('.driver-popover');
        for (const steps of [otherSteps, [dialogStep]]) {
            assert.equal(await page.evaluate((s) => window.startOther(s), steps), false);
        }
        await onlyPreviewShows();
        await otherTourRunsAndEnds();
    });
}

/** What a tour can be waiting for when a preview opens, before it is on screen. */
const WAITS = {
    'its first step runs its actions': async () => {
        await page.evaluate(
            (steps) => {
                window.other = window.startOther(steps);
            },
            // The chart takes 250 ms to draw
            [{ ...chartStep, actions: otherSteps[0].actions, waitForRedraw: true }]
        );
        await page.waitForFunction(() => window.variables.vMeasure === 'Margin');
    },
    'the tab containers are being read': () =>
        page.evaluate((steps) => {
            window.onboard.extensionState.tabContainerMapReady = new Promise((resolve) => {
                window.tabsRead = resolve;
            });
            window.other = window.startOther(steps);
        }, otherSteps),
};

for (const [name, startWaiting] of Object.entries(WAITS)) {
    test(`a tour is not shown over a preview opened while ${name}`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditorNextToTours(previewed);
        await startWaiting();
        await page.click(PREVIEW);
        await page.waitForSelector('.driver-popover');
        assert.equal(
            await page.evaluate(() => {
                window.tabsRead?.();
                return window.other;
            }),
            false
        );
        await onlyPreviewShows();
        await otherTourRunsAndEnds();
    });
}

test('a preview opened over a running tour ends that tour first', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditorNextToTours(previewed);
    assert.equal(await page.evaluate((steps) => window.startOther(steps), otherSteps), true);
    // The dimmed area is over the editor, but the keyboard can still get there
    await page.$eval(PREVIEW, (button) => button.click());
    await page.waitForFunction(
        () => document.querySelector('.driver-popover-title')?.textContent === 'Previewed'
    );
    assert.deepEqual(await page.evaluate(() => window.ended), OTHER_ENDED);
    assert.deepEqual(await variables(), PREVIEWED);
    await pressEscape();
    assert.equal(await editorShows(), true);
    assert.deepEqual(await variables(), BEFORE);
    assert.deepEqual(await page.evaluate(() => window.ended), OTHER_ENDED);
});

test('a preview that driver.js fails to show leaves nothing behind for the next tour', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditorNextToTours({ ...previewed, ...chartStep });
    // It throws after it has put the popover and its classes on the page
    await page.evaluate(() => {
        document.querySelector('.qv-object-chart1').setAttribute = () => {
            throw new Error('no place for it');
        };
    });
    await page.click(PREVIEW);
    await page.waitForFunction(() => window.log.includes('vYear=2'));
    await page.waitForFunction(
        () => document.getElementById('onboard-qs-editor-overlay').style.display !== 'none'
    );
    assert.deepEqual(await variables(), BEFORE);
    assert.equal(await titleShown(), undefined);
    assert.equal(await page.$('.driver-overlay'), null);
    assert.equal(await page.evaluate(() => document.body.className), '');
    await otherTourRunsAndEnds();
});

for (const tourBefore of [true, false]) {
    const where = tourBefore ? 'after a tour ran there' : 'where no tour has run';
    test(`leaving a sheet ${where} closes the step preview on it (#409)`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditorNextToTours(previewed);
        if (tourBefore) {
            await otherTourRunsAndEnds();
            await page.evaluate(() => {
                window.location.hash = '/sheet/sheet1';
                window.ended.length = 0;
            });
        }
        await page.click(PREVIEW);
        await page.waitForSelector('.driver-popover');
        await page.evaluate(() => window.onboard.closeTourForSheet('sheet9'));
        assert.equal(await titleShown(), 'Previewed');
        await page.evaluate(() => {
            window.location.hash = '/sheet/sheet2';
            window.onboard.closeTourForSheet('sheet1');
            window.onboard.closeTourForSheet('sheet1');
        });
        assert.equal(await editorShows(), true);
        assert.equal(await titleShown(), undefined);
        assert.deepEqual(await variables(), BEFORE);
        assert.deepEqual(await page.evaluate(() => window.ended), []);
        assert.equal(await page.evaluate(() => document.body.className), '');
    });
}

test('leaving the sheet closes a preview that is still running its actions', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditorNextToTours({
        ...chartStep,
        actions: [set('vYear', '2'), set('vMeasure', 'Margin')],
        waitForRedraw: true,
    });
    await page.click(PREVIEW);
    await page.waitForFunction(() => window.variables.vMeasure === 'Margin');
    await page.evaluate(() => {
        window.location.hash = '/sheet/sheet2';
        window.onboard.closeTourForSheet('sheet1');
    });
    assert.equal(await editorShows(), true);
    assert.deepEqual(await variables(), BEFORE);
    // The chart is drawn 250 ms after it changed, and still for 250 ms after that
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(await titleShown(), undefined);
});

test('a preview on a sheet that was left does not stop a tour on the next one', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditorNextToTours(previewed);
    await page.click(PREVIEW);
    await page.waitForSelector('.driver-popover');
    const started = await page.evaluate((steps) => {
        window.location.hash = '/sheet/sheet2';
        return window.startOther(steps, 'sheet2');
    }, otherSteps);
    assert.equal(started, true);
    assert.equal(await editorShows(), true);
    assert.equal(await titleShown(), 'Other');
    assert.deepEqual(await variables(), { vMeasure: 'Margin', vYear: '1' });
    await clickButton('close');
    assert.deepEqual(await variables(), BEFORE);
    assert.deepEqual(await page.evaluate(() => window.ended), [
        'seen onboard-qs:app1:sheet2:t2:v1',
        'complete',
    ]);
});

test('a preview puts back what it changed also for a tour that keeps its changes (#364)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([{ ...dialogStep, actions: [set('vYear', '1')] }], {
        tour: { whenTourEnds: 'keep' },
    });
    // Twice, so the second preview starts from what the first one put back
    for (let i = 0; i < 2; i += 1) {
        await page.click(PREVIEW);
        await page.waitForSelector('.driver-popover');
        assert.deepEqual(await variables(), { ...BEFORE, vYear: '1' });
        await pressEscape();
        assert.deepEqual(await variables(), BEFORE);
    }
});

/**
 * Start a tour on a fresh page, without waiting for its popover.
 *
 * @param {object[]} steps - The tour's steps.
 * @param {object} [settings] - Tour settings to add.
 * @returns {Promise<void>} Resolves once the tour runs.
 */
async function startTour(steps, settings = {}) {
    await openPage();
    await page.evaluate(
        async (tour) => {
            window.onboard.extensionState.app = window.app;
            await window.onboard.runTour(tour, { platformType: 'client-managed' });
        },
        { tourId: 't1', tourName: 'Demo', steps, ...settings }
    );
}

/**
 * Click one of the popover's buttons. Not page.click(): without driver.js's
 * CSS the overlay can lie over the button.
 *
 * @param {'next'|'prev'|'close'} name - The button.
 * @returns {Promise<void>} Resolves once it was clicked.
 */
const clickButton = (name) => page.$eval(`.driver-popover-${name}-btn`, (button) => button.click());

/** The ways the user ends a tour with one step. */
const ENDINGS = {
    'Escape at once': () => page.keyboard.press('Escape'),
    'the close button at once': () => clickButton('close'),
    'Done at once': () => clickButton('next'),
    // driver.js tells of the end in another way once the first animation is done
    'Escape later': async () => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        await page.keyboard.press('Escape');
    },
};

for (const [name, end] of Object.entries(ENDINGS)) {
    test(`a tour ended by ${name} puts back or keeps what it changed (#364)`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        const steps = [{ ...dialogStep, actions: [set('vYear', '1')] }];
        for (const [whenTourEnds, after] of [
            [undefined, BEFORE],
            ['keep', { ...BEFORE, vYear: '1' }],
        ]) {
            await startTour(steps, { whenTourEnds });
            await page.waitForSelector('.driver-popover-close-btn');
            assert.equal((await variables()).vYear, '1');
            await end();
            await page.waitForFunction(() => !document.querySelector('.driver-popover'));
            assert.deepEqual(await variables(), after);
            await page.close();
        }
        page = null;
    });
}

test('Previous shows the earlier step once the chart is back as it was (#364)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await startTour([
        { ...chartStep, popoverTitle: 'First' },
        { ...chartStep, actions: [set('vMeasure', 'Margin')], waitForRedraw: true },
    ]);
    const shows = (title) =>
        page.waitForFunction(
            (title) => window.log.at(-1).startsWith(`${title} over`),
            { timeout: 6000 },
            title
        );
    await shows('First');
    await clickButton('next');
    await shows('Chart');
    await clickButton('prev');
    await shows('First');
    assert.deepEqual(await page.evaluate(() => window.log), [
        'First over Sales',
        'vMeasure=Margin',
        'drawn',
        'Chart over Margin',
        'vMeasure=Sales',
        'drawn',
        'First over Sales',
    ]);
});

/**
 * Run a tour with a dialog and then the chart, whose step sets the measure,
 * and click Next.
 *
 * @param {boolean} waitForRedraw - The chart step's setting.
 * @returns {Promise<string[]>} What happened, oldest first, until the chart was drawn and its step
 *   shown.
 */
async function runChartTour(waitForRedraw) {
    await startTour([
        dialogStep,
        { ...chartStep, actions: [set('vMeasure', 'Margin')], waitForRedraw },
    ]);
    await page.waitForSelector('.driver-popover-next-btn');
    await clickButton('next');
    await page.waitForFunction(
        () => window.log.includes('drawn') && window.log.some((e) => e.startsWith('Chart over')),
        { timeout: 6000 }
    );
    return page.evaluate(() => window.log);
}

test('a chart shows its new values before the popover appears', async (t) => {
    if (unavailable) return t.skip(unavailable);
    assert.deepEqual(await runChartTour(true), [
        'Dialog over Sales',
        'vMeasure=Margin',
        'drawn',
        'Chart over Margin',
    ]);
});

test('without the setting the popover does not wait for the chart', async (t) => {
    if (unavailable) return t.skip(unavailable);
    assert.deepEqual(await runChartTour(false), [
        'Dialog over Sales',
        'vMeasure=Margin',
        'Chart over Sales',
        'drawn',
    ]);
});
