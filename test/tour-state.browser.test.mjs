/**
 * Tests in headless Chrome for the session variables a tour publishes its
 * state in (#365), with the real tour editor, tour runner and driver.js and a
 * fake Qlik app: a chart, and a tab, that are on the sheet only on one step
 * of the tour, and what the tour editor offers and previews.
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
import { addSessionVariables } from './support/session-variables.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const src = (...parts) => JSON.stringify(path.join(root, 'src', ...parts));

let browser;
let page;
let unavailable;
let bundle;

/** What the page has written to the console. */
let consoleText = '';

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
                `export { openTourEditor, openTourEditorFor } from ${src('ui', 'tour-editor.js')};`,
                `export { runTour } from ${src('tour', 'tour-runner.js')};`,
                `export { followTourState } from ${src('tour', 'tour-state.js')};`,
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

/** The setting, turned on. */
const ON = { publish: true, prefix: 'vOnboard' };

/**
 * Open a page with a fake app in `window.app` and an Onboard.qs object that
 * has been rendered with a setting. `window.log` holds what happened.
 *
 * The chart `chart1` is on the page only while the published step index is 2,
 * and follows a change 150 ms later. With `inTab`, that goes for the button of
 * the tab it is in, and a click on that shows the chart.
 *
 * @param {object} [options] - Options.
 * @param {object} [options.tourState] - The object's setting.
 * @param {boolean} [options.inTab] - Whether the chart is in a tab.
 * @returns {Promise<void>} Resolves once the page is ready.
 */
async function openPage({ tourState = ON, inTab = false } = {}) {
    // A test can open more than one, one after the other
    await page?.close();
    page = await browser.newPage();
    consoleText = '';
    page.on('console', (message) => (consoleText += `${message.text()}\n`));
    await page.setContent('<!DOCTYPE html><html><body></body></html>');
    await page.addScriptTag({ content: bundle });
    await page.evaluate(`window.addSessionVariables = ${addSessionVariables}`);
    await page.evaluate(
        async (tourState, inTab) => {
            const show = (tag, attributes) =>
                document.body.append(Object.assign(document.createElement(tag), attributes));
            const showChart = () =>
                show('div', { className: 'qv-object-chart1', textContent: 'Chart' });
            const update = () => {
                document
                    .querySelectorAll('.qv-object-chart1, #tab')
                    .forEach((element) => element.remove());
                if (window.app.read('vOnboardStepIndex') !== '2') return;
                if (!inTab) {
                    showChart();
                    return;
                }
                show('button', { id: 'tab', onclick: () => window.log.push('tab') && showChart() });
                document.getElementById('tab').dataset.testid = 'container-tab-t1';
            };
            window.log = [];
            window.app = window.addSessionVariables(
                {
                    id: 'app1',
                    variables: {},
                    checkExpression: async () => ({ qErrorMsg: '' }),
                    getVariableByName: async () => {
                        throw Object.assign(new Error('Object not found'), { code: -2 });
                    },
                    getObject: async (id) => ({
                        getLayout: async () => {
                            window.log.push(id === 'tabs' ? 'tabs read' : 'layout read');
                            const isShown = window.app.read('vOnboardStepIndex') === '2';
                            return id === 'tabs'
                                ? { objects: [{ childRefId: 't1', condition: isShown ? -1 : 0 }] }
                                : {};
                        },
                    }),
                    createSessionObject: async () => ({ id: 'list', getLayout: async () => ({}) }),
                    destroySessionObject: async () => {},
                },
                (entry) => {
                    if (entry.startsWith('create')) return;
                    window.log.push(entry);
                    setTimeout(update, 150);
                }
            );
            window.onboard.extensionState.app = window.app;
            if (inTab) {
                window.onboard.extensionState.tabContainerMap = {
                    chart1: { containerId: 'tabs', tabCId: 't1', tabLabel: 'Chart' },
                };
            }
            window.onboard.followTourState(window.app, { qInfo: { qId: 'obj1' }, tourState });
            await new Promise((resolve) => setTimeout(resolve, 0));
        },
        tourState,
        inTab
    );
}

const dialogStep = { selectorType: 'none', popoverTitle: 'Dialog' };
const chartStep = { selectorType: 'object', targetObjectId: 'chart1', popoverTitle: 'Chart' };
const cssStep = {
    selectorType: 'css',
    customCssSelector: '.qv-object-chart1',
    popoverTitle: 'Chart',
};

/**
 * Start a tour that has the chart as the target of its second step.
 *
 * @param {object} [second] - The second step.
 * @returns {Promise<void>} Resolves once its first step is shown.
 */
async function startTour(second = chartStep) {
    await page.evaluate(
        (steps) =>
            window.onboard.runTour(
                { tourId: 't1', tourName: 'Demo', steps },
                { appId: 'app1', objectId: 'obj1', platformType: 'client-managed' }
            ),
        [dialogStep, second]
    );
    await page.waitForSelector('.driver-popover');
}

/**
 * Click Next, and wait for the chart's popover.
 *
 * @returns {Promise<{onChart: boolean, after: number}>} Whether the popover points at the chart, and
 *   how long it took to appear, in milliseconds.
 */
async function goToChart() {
    const after = await page.evaluate(async () => {
        const clicked = performance.now();
        document.querySelector('.driver-popover-next-btn').click();
        const title = () => document.querySelector('.driver-popover-title')?.textContent;
        while (title() !== 'Chart') {
            if (performance.now() - clicked > 10000) {
                throw new Error(`The chart's step was not shown within 10 s, but "${title()}" was`);
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        return performance.now() - clicked;
    });
    const onChart = await page.evaluate(() =>
        Boolean(document.querySelector('.qv-object-chart1.driver-active-element'))
    );
    return { onChart, after };
}

for (const [name, second, options] of [
    ['a chart', chartStep, {}],
    ['a chart found by a CSS selector', cssStep, {}],
    ['a chart in a tab', chartStep, { inTab: true }],
    [
        'a chart in a tab, with the redraw option',
        { ...chartStep, waitForRedraw: true },
        { inTab: true },
    ],
]) {
    test(`the popover points at ${name} that is shown on its step only`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openPage(options);
        await startTour(second);
        assert.equal(await page.$('.qv-object-chart1'), null);
        const { onChart, after } = await goToChart();
        assert.equal(onChart, true);
        assert.ok(after < 1500, `${after} ms`);
        const log = await page.evaluate(() => window.log);
        assert.equal(log.includes('layout read'), second.waitForRedraw === true);
        assert.equal(log.filter((entry) => entry === 'tab').length, options.inTab ? 1 : 0);
    });
}

for (const inTab of [false, true]) {
    test(`a selection made while the tour waits for a chart${inTab ? ' in a tab' : ''} counts`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openPage({ inTab });
        const title = await page.evaluate(
            async (steps) => {
                let year = '2025';
                const tour = () => ({
                    tourId: 't1',
                    tourName: 'Demo',
                    reevaluateEachStep: true,
                    steps: steps.map((step) => ({
                        ...step,
                        popoverTitle: `${step.popoverTitle} ${year}`,
                    })),
                });
                await window.onboard.runTour(tour(), {
                    appId: 'app1',
                    objectId: 'obj1',
                    platformType: 'client-managed',
                    getLayout: async () => ({ tours: [tour()] }),
                });
                new MutationObserver(() => {
                    if (document.querySelector('.qv-object-chart1')) year = '2026';
                }).observe(document.body, { childList: true });
                const clicked = performance.now();
                document.querySelector('.driver-popover-next-btn').click();
                const shown = () => document.querySelector('.driver-popover-title')?.textContent;
                while (!shown()?.startsWith('Chart')) {
                    if (performance.now() - clicked > 10000) {
                        throw new Error(
                            `The chart's step was not shown within 10 s, but "${shown()}" was`
                        );
                    }
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }
                return shown();
            },
            [dialogStep, chartStep]
        );
        assert.equal(title, 'Chart 2026');
    });
}

test('without publishing, a step whose chart is missing is shown at once', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openPage({ tourState: { publish: false } });
    await startTour({ ...chartStep, waitForRedraw: true });
    const { onChart, after } = await goToChart();
    assert.equal(onChart, false);
    assert.ok(after < 300, `${after} ms`);
    assert.deepEqual(await page.evaluate(() => window.log), []);
});

test('a chart that never comes, or a selector that is not valid, does not stop the tour', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openPage();
    await startTour({ ...chartStep, targetObjectId: 'gone' });
    const { after } = await goToChart();
    assert.ok(after >= 1900 && after < 3000, `${after} ms`);
    await openPage();
    await startTour({ ...cssStep, customCssSelector: '#target >' });
    assert.ok((await goToChart()).after < 300);
    assert.match(consoleText, /is not a valid CSS selector/);
    assert.doesNotMatch(consoleText, /could not prepare the step/);
});

// ---------------------------------------------------------------------------
// The tour editor
// ---------------------------------------------------------------------------

const WAIT = '.onboard-qs-editor__step-wait-redraw';
const PREVIEW = '.onboard-qs-editor__preview-step';
const ADD = '.onboard-qs-editor__action-add';
const DELETE = '.onboard-qs-editor__action-delete';

/**
 * Open the tour editor at the second step of a tour.
 *
 * @param {object} [second] - The second step.
 * @param {object} [options] - openPage() options, and tour settings to add as `tour`.
 * @returns {Promise<void>} Resolves once the step's details are shown.
 */
async function openEditor(second = chartStep, { tour = {}, tourState = ON, ...options } = {}) {
    await openPage({ tourState, ...options });
    await page.evaluate(
        async (steps, tour, tourState) => {
            const layout = {
                qInfo: { qId: 'obj1' },
                tourState,
                tours: [{ tourId: 't1', tourName: 'Demo', steps, ...tour }],
            };
            window.saved = [];
            const stored = structuredClone(layout);
            if (tour.tourName) stored.tours[0].tourName = { qStringExpression: { qExpr: "'x'" } };
            await window.onboard.openTourEditor({
                layout,
                model: {
                    getProperties: async () => structuredClone(stored),
                    setProperties: async (properties) => window.saved.push(properties),
                },
                app: window.app,
                sheetObjects: [{ id: 'chart1', title: 'Chart', type: 'barchart' }],
            });
        },
        [dialogStep, second],
        tour,
        tourState
    );
    await page.click(
        '.onboard-qs-editor__step-item[data-step-index="1"] .onboard-qs-editor__step-name'
    );
}

/**
 * Click Save, and give the second step as stored.
 *
 * @returns {Promise<object>} The step.
 */
async function savedStep() {
    await page.click('.onboard-qs-editor__save');
    await page.waitForFunction(() => window.saved.length > 0);
    return page.evaluate(() => window.saved.at(-1).tours[0].steps[1]);
}

test('waiting for the chart to redraw is offered for a step without actions, off', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor();
    assert.equal(await page.$eval(WAIT, (box) => box.checked), false);
    await page.click(WAIT);
    assert.equal((await savedStep()).waitForRedraw, true);
});

test('it is offered neither without publishing nor for a step without a chart', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(chartStep, { tourState: { publish: false } });
    assert.equal(await page.$(WAIT), null);
    await openEditor(dialogStep);
    assert.equal(await page.$(WAIT), null);
});

test('adding and deleting an action leaves the redraw option as the author set it', async (t) => {
    if (unavailable) return t.skip(unavailable);
    for (const waitForRedraw of [undefined, true]) {
        const step = waitForRedraw ? { ...chartStep, waitForRedraw } : chartStep;
        await openEditor(step);
        await page.click(ADD);
        assert.equal(await page.$eval(WAIT, (box) => box.checked), true);
        await page.click(DELETE);
        assert.equal(await page.$eval(WAIT, (box) => box.checked), waitForRedraw === true);
        assert.equal((await savedStep()).waitForRedraw, waitForRedraw);
    }
});

/**
 * Open another step in the editor, and then the second one again.
 *
 * @returns {Promise<void>} Resolves once its details are shown.
 */
async function leaveStepAndReturn() {
    for (const index of [0, 1]) {
        await page.click(
            `.onboard-qs-editor__step-item[data-step-index="${index}"] .onboard-qs-editor__step-name`
        );
    }
}

test('so it does when another step was opened in between', async (t) => {
    if (unavailable) return t.skip(unavailable);
    for (const authorWantsIt of [false, true]) {
        await openEditor();
        await page.click(ADD);
        if (authorWantsIt) {
            await page.click(WAIT);
            await page.click(WAIT);
        }
        await leaveStepAndReturn();
        assert.equal(await page.$eval(WAIT, (box) => box.checked), true);
        await page.click(DELETE);
        assert.equal(await page.$eval(WAIT, (box) => box.checked), authorWantsIt);
        assert.equal((await savedStep()).waitForRedraw, authorWantsIt || undefined);
    }
});

for (const inTab of [false, true]) {
    test(`a preview shows a chart${inTab ? ' in a tab' : ''} that is on its step only`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditor(chartStep, { inTab });
        await page.click(PREVIEW);
        await page.waitForSelector('.qv-object-chart1.driver-active-element', { timeout: 3000 });
        await page.keyboard.press('Escape');
        assert.deepEqual(await page.evaluate(() => window.log), [
            'vOnboardState=2|2|t1|Demo',
            ...(inTab ? ['tabs read', 'tab'] : []),
            'vOnboardState=0|0||',
        ]);
        assert.notEqual(
            await page.$eval('#onboard-qs-editor-overlay', (editor) => editor.style.display),
            'none'
        );
    });
}

test('a preview does not wait for a hidden tab to go, also if no object was rendered', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(chartStep, { inTab: true });
    // While editing, Sense shows the button of a tab that its condition hides
    await page.evaluate(() => {
        const { getObject } = window.app;
        window.app.getObject = async (id) => ({
            getLayout: async () => {
                const layout = await (await getObject(id)).getLayout();
                layout.objects?.push({ childRefId: 't2', condition: 0 });
                return layout;
            },
        });
        const hidden = document.createElement('button');
        hidden.dataset.testid = 'container-tab-t2';
        document.body.append(hidden);
    });
    assert.equal(await page.evaluate(() => window.onboard.extensionState.isEditMode), false);
    await page.click(PREVIEW);
    await page.waitForSelector('.qv-object-chart1.driver-active-element', { timeout: 1500 });
});

test('a preview publishes what a name formula gave, and a dialog step is shown at once', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(dialogStep, { tour: { tourName: 'Sales tour' } });
    assert.match(
        await page.$eval('.onboard-qs-editor__body', (body) => body.innerHTML),
        /='x'|=&#39;x/
    );
    await page.click(PREVIEW);
    await page.waitForSelector('.driver-popover', { timeout: 1000 });
    assert.equal(await page.evaluate(() => window.log[0]), 'vOnboardState=2|2|t1|Sales tour');
});

for (const [name, formula, expected] of [
    ['a name formula as it is edited', "='New'", 'New'],
    ['what the saved name gave if the edited formula is not valid', "='New", 'Sales tour'],
    ['a name that is plain text now', 'Plain', 'Plain'],
]) {
    test(`a preview publishes ${name}, without Save`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditor(dialogStep, { tour: { tourName: 'Sales tour' } });
        await page.click('.onboard-qs-editor__tour-item[data-tour-index="0"]');
        await page.evaluate((formula) => {
            const { checkExpression } = window.app;
            window.app.checkExpression = async (asked) =>
                asked === "'New" ? { qErrorMsg: 'Error in expression' } : checkExpression(asked);
            window.app.evaluate = async (asked) => asked.replaceAll("'", '');
            const field = document.querySelector('.onboard-qs-editor__tour-name-input');
            field.value = formula;
            field.dispatchEvent(new Event('input', { bubbles: true }));
        }, formula);
        await page.click(
            '.onboard-qs-editor__step-item[data-step-index="1"] .onboard-qs-editor__step-name'
        );
        await page.click(PREVIEW);
        await page.waitForSelector('.driver-popover', { timeout: 1000 });
        assert.equal(await page.evaluate(() => window.log[0]), `vOnboardState=2|2|t1|${expected}`);
    });
}

/**
 * Open the tour editor as the property panel does, on a sheet with a tab
 * container in a layout container, next to a chart.
 *
 * @param {boolean} [answers] - Whether the engine ever gives the layout of that chart.
 * @returns {Promise<{opened: boolean, map: object}>} Whether the editor and what waits for the tab
 *   containers went on within 4 seconds, and what is known about the tabs.
 */
function openEditorFromPanel(answers = true) {
    return page.evaluate(async (answers) => {
        window.qlik = { navigation: { getCurrentSheetId: () => 'sheet1' } };
        const children = (...items) => ({
            qItems: items.map(([qId, childRefId]) => ({ qInfo: { qId }, qData: { childRefId } })),
        });
        const layouts = {
            sheet1: { cells: [{ name: 'box' }] },
            box: {
                qInfo: { qId: 'box', qType: 'sn-layout-container' },
                qChildList: children(['tabs', 'b1'], ['slow', 'b2']),
            },
            tabs: {
                qInfo: { qId: 'tabs', qType: 'sn-tabbed-container' },
                qChildList: children(['chart1', 't1']),
            },
            chart1: { qInfo: { qId: 'chart1', qType: 'barchart' } },
            slow: { qInfo: { qId: 'slow', qType: 'barchart' } },
        };
        const layout = { qInfo: { qId: 'obj1' }, tours: [] };
        const { extensionState, openTourEditorFor } = window.onboard;
        const opening = openTourEditorFor({
            app: {
                ...window.app,
                getAllInfos: async () => [{ qId: 'chart1', qType: 'barchart' }],
                getObject: async (id) => ({
                    getLayout: () =>
                        id === 'slow' && !answers
                            ? new Promise(() => {})
                            : Promise.resolve(layouts[id]),
                }),
            },
            model: { getProperties: async () => structuredClone(layout) },
            layout,
        }).then(() => extensionState.tabContainerMapReady);
        const opened = await Promise.race([
            opening.then(() => Boolean(document.querySelector('#onboard-qs-editor-overlay'))),
            new Promise((resolve) => setTimeout(() => resolve(false), 4000)),
        ]);
        return { opened, map: extensionState.tabContainerMap };
    }, answers);
}

test('the editor knows the tabs of a container that is in a layout container', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openPage();
    const { opened, map } = await openEditorFromPanel();
    assert.equal(opened, true);
    assert.equal(map.chart1?.containerId, 'tabs');
});

test('the editor opens although a chart in a layout container never answers', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openPage();
    assert.equal((await openEditorFromPanel(false)).opened, true);
});

test('a preview without publishing sets nothing', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(dialogStep, { tourState: { publish: false } });
    await page.click(PREVIEW);
    await page.waitForSelector('.driver-popover');
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => window.log), []);
});
