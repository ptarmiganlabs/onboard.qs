/**
 * Tests in headless Chrome for steps whose target is in a tab container that
 * redraws its tabs when the tour moves (#365): a tab with a show condition on
 * a variable comes or goes, and a click made before Sense has caught up is
 * lost. With the real tour editor, tour runner and driver.js, a fake Qlik app
 * and a stand-in for the container. For the tests in edit mode also with the
 * real src/index.js and toolbar button, and stand-ins for nebula's hooks.
 *
 * It uses the puppeteer that md-to-pdf brings in, and the tests are skipped
 * when that or its Chrome isn't there.
 *
 * Run with `npm test`.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { addSessionVariables } from './support/session-variables.mjs';
import { addTabContainer } from './support/tab-container.mjs';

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
                `export { openTourEditor } from ${src('ui', 'tour-editor.js')};`,
                `export { runTour } from ${src('tour', 'tour-runner.js')};`,
                `export { followTourState } from ${src('tour', 'tour-state.js')};`,
                `export { extensionState } from ${src('util', 'extension-state.js')};`,
                `export { default as supernova } from ${src('index.js')};`,
                `export * as adapter from ${src('platform', 'client-managed.js')};`,
            ].join('\n'),
            resolveDir: root,
        },
        bundle: true,
        format: 'iife',
        globalName: 'onboard',
        write: false,
        logLevel: 'silent',
        loader: { '.css': 'text' },
        plugins: [
            {
                name: 'hooks',
                setup(build) {
                    build.onResolve({ filter: /^@nebula\.js\/stardust$/ }, () => ({
                        path: 'stardust',
                        namespace: 'hooks',
                    }));
                    build.onLoad({ filter: /.*/, namespace: 'hooks' }, () => ({
                        contents: ['Layout', 'Element', 'App', 'Model', 'Options']
                            .map((name) => `export const use${name} = () => window.hooks.${name};`)
                            .concat(
                                'export const useRef = (current) => ({ current });',
                                'export const useState = () => [window.hooks.states.shift(), () => {}];',
                                'export const useEffect = (effect) => window.hooks.effects.push(effect);'
                            )
                            .join('\n'),
                        loader: 'js',
                    }));
                },
            },
        ],
        define: {
            __BUILD_TYPE__: '"development"',
            __PACKAGE_VERSION__: '"test"',
            __BUILD_DATE__: '"test"',
        },
    });
    bundle = outputFiles[0].text;
});

after(() => browser?.close());

/** Tabs by name: `First` holds the chart `first`, and is shown while a variable has a value. */
const FIRST = { tab: 'First' };
const OTHER = { tab: 'Other' };
const TWO = { tab: 'Two', on: ['vOnboardStepIndex', '2'] };
const THREE = { tab: 'Three', on: ['vOnboardStepIndex', '3'] };

/**
 * Open a page with a fake app in `window.app`, a tab container, and an
 * Onboard.qs object. `window.log` holds the clicks on tabs and the layouts
 * asked for, `window.go()` moves the tour, and `window.render()` renders the
 * object as Sense does when the sheet goes into or out of edit mode.
 *
 * @param {import('node:test').TestContext} t - The test, which closes the page when it ends.
 * @param {object} options - Options.
 * @param {Array<{tab: string, on?: string[]}>} options.tabs - The tabs.
 * @param {string} [options.open] - The tab that is open.
 * @param {boolean} [options.publish] - Whether the object publishes the tour's state.
 * @param {number} [options.answerAfter] - How long the engine's answer to a set takes, in
 *   milliseconds. The container is redrawn after that.
 * @param {'fails'|'empty'|'never'} [options.layout] - What is wrong with the container's layout.
 * @param {number} [options.layoutAfter] - How long the engine's answer with it takes, in milliseconds.
 * @param {object} [options.container] - Options for the stand-in container.
 * @returns {Promise<object>} The page, once it is ready.
 */
async function openPage(
    t,
    {
        tabs,
        open = 'First',
        publish = true,
        answerAfter = 20,
        layout = '',
        layoutAfter = 0,
        container = {},
    }
) {
    // In a window of its own: Chrome stops drawing in a page once another one
    // is opened in front of it, and the popover isn't shown until then
    const context = await browser.createBrowserContext();
    t.after(() => context.close());
    const page = await context.newPage();
    await page.setContent(
        '<!DOCTYPE html><html><body><div id="top-bar-right-side"></div><div id="object"></div></body></html>'
    );
    await page.addScriptTag({ content: bundle });
    await page.evaluate(
        `${addTabContainer}; window.addTabContainer = addTabContainer;
         window.addSessionVariables = ${addSessionVariables}`
    );
    await page.evaluate(
        async (tabs, open, publish, answerAfter, layout, layoutAfter, container) => {
            window.log = [];
            const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
            const value = (name) => (name in window.app.session ? window.app.read(name) : '');
            let box;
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
                            window.log.push(`layout of ${id}`);
                            if (layout === 'fails') throw new Error('Access denied');
                            if (layout === 'never') await new Promise(() => {});
                            const answer = window.app.clientLayout(id, box.layout);
                            await pause(layoutAfter);
                            return layout === 'empty' ? {} : answer;
                        },
                    }),
                    createSessionObject: async () => ({ id: 'list', getLayout: async () => ({}) }),
                    destroySessionObject: async () => {},
                },
                () => {}
            );
            window.app.answerState = async () => {
                await pause(answerAfter);
                box.changed();
            };
            await window.app.createSessionVariable({ qName: 'vTab', qDefinition: '1' });
            box = window.addTabContainer({
                open,
                log: window.log,
                ...container,
                tabs: tabs.map(({ tab, on }) => ({
                    tab,
                    chart: tab.toLowerCase(),
                    ...(on ? { shown: () => value(on[0]) === on[1] } : {}),
                })),
            });
            window.app.clientLayout('box', box.layout);
            const { extensionState, followTourState } = window.onboard;
            extensionState.app = window.app;
            extensionState.tabContainerMap = box.tabContainerMap;
            window.tourState = { publish, prefix: 'vOnboard' };
            followTourState(window.app, { qInfo: { qId: 'obj1' }, tourState: window.tourState });
            await pause(0);

            const supernova = window.onboard.supernova({});
            let cleanUps = [];
            /** Render the Onboard.qs object, with a toolbar button that starts its one tour. */
            window.render = (editing, steps) => {
                box.edit(editing);
                cleanUps.forEach((cleanUp) => cleanUp?.());
                window.hooks = {
                    Layout: {
                        qInfo: { qId: 'obj1' },
                        widget: { showToolbarButton: true },
                        tourState: window.tourState,
                        tours: [{ tourId: 't1', tourName: 'Demo', steps }],
                    },
                    Element: document.getElementById('object'),
                    App: window.app,
                    Model: { id: 'obj1', getLayout: async () => window.hooks.Layout },
                    Options: { readOnly: !editing },
                    states: [
                        { type: 'client-managed', version: null, codePath: 'default' },
                        window.onboard.adapter,
                    ],
                    effects: [],
                };
                supernova.component();
                cleanUps = window.hooks.effects.map((effect) => effect());
            };

            const settle = 200 + answerAfter + (container.redrawAfter ?? 50);
            const title = () => document.querySelector('.driver-popover-title')?.textContent;
            const until = async (ready, what) => {
                const start = performance.now();
                while (!ready()) {
                    if (performance.now() - start > 10000) {
                        throw new Error(`Not within 10 s: ${what}. The popover says "${title()}"`);
                    }
                    await pause(5);
                }
            };
            /** Click a popover button, and say where the popover for a step points. */
            window.go = async (button, wanted) => {
                const logged = window.log.length;
                const start = performance.now();
                let clickedAfter = null;
                const onClick = ({ target }) => {
                    if (target.closest('[role="tab"]')) clickedAfter ??= performance.now() - start;
                };
                document.addEventListener('click', onClick, true);
                document.querySelector(`.driver-popover-${button}-btn`).click();
                await until(() => title() === wanted, `the step "${wanted}"`);
                const after = performance.now() - start;
                document.removeEventListener('click', onClick, true);
                // Longer than the container needs to redraw, so a chart that
                // is about to go counts as gone
                await pause(settle);
                const target = document.querySelector('.driver-active-element')?.className ?? '';
                return {
                    on: target.match(/qv-object-(\w+)/)?.[1] ?? 'nothing',
                    after,
                    clickedAfter,
                    clicks: window.log.slice(logged).filter((entry) => entry.startsWith('click')),
                    layouts: window.log.slice(logged).filter((x) => x.startsWith('layout')).length,
                };
            };
        },
        tabs,
        open,
        publish,
        answerAfter,
        layout,
        layoutAfter,
        container
    );
    return page;
}

/**
 * A step that points at a chart in a tab, or a dialog.
 *
 * @param {string} [chart] - The chart.
 * @param {object} [more] - More of the step.
 * @returns {object} The step, titled with its chart and place by startTour().
 */
const step = (chart, more = {}) => ({
    selectorType: chart ? 'object' : 'none',
    ...(chart ? { targetObjectId: chart } : {}),
    popoverTitle: chart ?? 'dialog',
    ...more,
});

/**
 * Give each step its place in the tour in its title.
 *
 * @param {object[]} steps - The steps.
 * @returns {object[]} The steps with those titles.
 */
const numbered = (steps) =>
    steps.map((s, i) => ({ ...s, popoverTitle: `${i + 1} ${s.popoverTitle}` }));

/**
 * Start a tour, and wait for its first step.
 *
 * @param {object} page - The page.
 * @param {object[]} steps - The steps.
 * @returns {Promise<void>} Resolves once the step is shown.
 */
async function startTour(page, steps) {
    await page.evaluate(
        (steps) =>
            window.onboard.runTour(
                { tourId: 't1', tourName: 'Demo', steps },
                { appId: 'app1', objectId: 'obj1', platformType: 'client-managed' }
            ),
        numbered(steps)
    );
    await page.waitForSelector('.driver-popover');
}

/**
 * Render the object in edit mode or not, close a tour that is open, and start
 * the object's tour with its toolbar button.
 *
 * @param {object} page - The page.
 * @param {object[]} steps - The steps.
 * @param {boolean} editing - Whether the sheet is being edited.
 * @returns {Promise<void>} Resolves once the step is shown.
 */
async function startFromToolbar(page, steps, editing) {
    await page.evaluate(
        async (steps, editing) => {
            document.querySelector('.driver-popover-close-btn')?.click();
            await new Promise((resolve) => setTimeout(resolve, 300));
            window.render(editing, steps);
            document.querySelector('.oqs-toolbar-btn').click();
        },
        numbered(steps),
        editing
    );
    await page.waitForSelector('.driver-popover');
}

/**
 * Go through a tour to its end, back to its start and to its end again.
 *
 * @param {object} page - The page.
 * @param {object[]} steps - Its steps.
 * @param {(page: object, steps: object[]) => Promise<void>} [start] - Starts it.
 * @returns {Promise<Array<{step: string, wanted: string, on: string, after: number, clickedAfter: number|null, clicks: string[], layouts: number}>>}
 *   For each move, the chart its popover should be on, the one it is on, and how it got there.
 */
async function walk(page, steps, start = startTour) {
    await start(page, steps);
    const places = steps.map((s, i) => i);
    const moves = [
        ...places.slice(1).map((i) => ['next', i]),
        ...places
            .slice(0, -1)
            .reverse()
            .map((i) => ['prev', i]),
        ...places.slice(1).map((i) => ['next', i]),
    ];
    const results = [];
    for (const [button, i] of moves) {
        const title = `${i + 1} ${steps[i].popoverTitle}`;
        const result = await page.evaluate((b, t) => window.go(b, t), button, title);
        results.push({
            step: `${button} to ${title}`,
            wanted: steps[i].targetObjectId ?? 'nothing',
            ...result,
        });
    }
    return results;
}

/**
 * Check that each popover was on its chart, without a wait that timed out.
 *
 * @param {Awaited<ReturnType<typeof walk>>} moves - The moves.
 */
function assertOnTarget(moves) {
    for (const { step, wanted, on, after, clicks } of moves) {
        if (wanted !== 'nothing') assert.equal(on, wanted, step);
        assert.ok(after < 1500, `${step}: ${after} ms`);
        assert.ok(clicks.length <= 1, `${step}: ${clicks}`);
    }
}

const TWO_THEN_OTHERS = [step(), step('two'), step('other'), step('first')];

// Each waits most of the time, so they run side by side
describe('steps in a tab container that redraws its tabs', { concurrency: 8 }, () => {
    for (const [name, options, steps] of [
        ['a tab of its own, then another tab', { tabs: [FIRST, TWO, OTHER] }, TWO_THEN_OTHERS],
        [
            'a tab of its own, then the next step has one too',
            { tabs: [FIRST, TWO, THREE, OTHER] },
            [step('other'), step('two'), step('three'), step('first')],
        ],
        [
            'an engine that takes 150 ms to answer a set',
            { tabs: [FIRST, TWO, OTHER], answerAfter: 150 },
            TWO_THEN_OTHERS,
        ],
        ...[250, 500].map((redrawAfter) => [
            `a redraw after ${redrawAfter} ms`,
            { tabs: [FIRST, TWO, OTHER], container: { redrawAfter } },
            TWO_THEN_OTHERS,
        ]),
        [
            'a tab that comes and goes before the open one, which is the target',
            { tabs: [TWO, FIRST, OTHER], open: 'Other' },
            [step('other'), step('other'), step('other')],
        ],
        [
            'a container whose layout does not say which tabs there are',
            { tabs: [FIRST, TWO, OTHER], layout: 'empty' },
            TWO_THEN_OTHERS,
        ],
        [
            'a container without a tab bar, for the chart in its open tab',
            { tabs: [FIRST, TWO], container: { tabBar: false } },
            [step('first'), step('first'), step('first')],
        ],
        // The tab bar comes after the fixed pause, and a click before its
        // first tab is open is lost
        [
            'tabs that were all hidden, redrawn late',
            {
                tabs: [TWO, { tab: 'Also', on: ['vOnboardStepIndex', '2'] }],
                container: { redrawAfter: 300 },
            },
            [step(), step('also')],
        ],
        [
            'a container without a tab bar, whose only tab was hidden',
            { tabs: [TWO], container: { tabBar: false, redrawAfter: 300 } },
            [step(), step('two')],
        ],
        [
            "a container whose layout can't be read",
            { tabs: [FIRST, TWO, OTHER], layout: 'fails' },
            TWO_THEN_OTHERS,
        ],
    ]) {
        test(`each step is shown on its chart: ${name}`, async (t) => {
            if (unavailable) return t.skip(unavailable);
            const page = await openPage(t, options);
            assertOnTarget(await walk(page, steps));
        });
    }

    // The tab bar is redrawn 50 ms after the answer to the set, and the first
    // tab is open 50 ms later
    for (const [when, layoutAfter] of [
        ['after', 0],
        ['before', 75],
    ]) {
        test(`tabs that do not say which one is open, redrawn ${when} the layout is answered`, async (t) => {
            if (unavailable) return t.skip(unavailable);
            const page = await openPage(t, {
                tabs: [FIRST, TWO, OTHER],
                layoutAfter,
                container: { saysOpen: false },
            });
            assertOnTarget(await walk(page, TWO_THEN_OTHERS));
        });
    }

    test('the same goes for a variable that step actions set, without published state', async (t) => {
        if (unavailable) return t.skip(unavailable);
        const set = (value) => ({ actions: [{ type: 'setVariable', variable: 'vTab', value }] });
        const page = await openPage(t, {
            tabs: [FIRST, { tab: 'Two', on: ['vTab', '2'] }, OTHER],
            publish: false,
        });
        assertOnTarget(
            await walk(page, [
                step(),
                step('two', set('2')),
                step('other', set('3')),
                step('first'),
            ])
        );
    });

    test('a container where no tab comes or goes costs no time', async (t) => {
        if (unavailable) return t.skip(unavailable);
        for (const publish of [true, false]) {
            const page = await openPage(t, { tabs: [FIRST, OTHER], publish, answerAfter: 0 });
            const moves = await walk(page, [step('first'), step('other'), step('first')]);
            assertOnTarget(moves);
            for (const { step, clickedAfter, clicks, layouts } of moves) {
                // Less than the margin that is left after a redraw
                assert.ok(clickedAfter < 80, `${step}: ${clickedAfter} ms`);
                assert.equal(clicks.length, 1, step);
                assert.equal(layouts, publish ? 1 : 0, step);
            }
        }
    });

    test('a container that never answers does not stop the tour', async (t) => {
        if (unavailable) return t.skip(unavailable);
        const page = await openPage(t, { tabs: [FIRST, OTHER], layout: 'never' });
        await startTour(page, [step('first'), step('other')]);
        const { on, after } = await page.evaluate(() => window.go('next', '2 other'));
        assert.equal(on, 'other');
        assert.ok(after >= 1900 && after < 2500, `${after} ms`);
    });

    test('a tour closed while the tabs are redrawn clicks none of them', async (t) => {
        if (unavailable) return t.skip(unavailable);
        const page = await openPage(t, {
            tabs: [FIRST, TWO, OTHER],
            container: { redrawAfter: 200 },
        });
        await startTour(page, TWO_THEN_OTHERS);
        await page.evaluate(() => window.go('next', '2 two'));
        const clicks = await page.evaluate(async () => {
            const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
            await pause(500);
            window.log.length = 0;
            document.querySelector('.driver-popover-next-btn').click();
            await pause(100);
            document.querySelector('.driver-popover-close-btn').click();
            await pause(800);
            return window.log.filter((entry) => entry.startsWith('click'));
        });
        assert.deepEqual(clicks, []);
        assert.equal(await page.$('.driver-popover'), null);
    });

    /** Start the object's tour with its toolbar button, while the sheet is edited. */
    const startEditing = (page, steps) => startFromToolbar(page, steps, true);

    for (const [name, options] of [
        ['', {}],
        // The icons only change once Sense has the layout, and so has the tour
        [
            ', on a slow line',
            { answerAfter: 100, layoutAfter: 180, container: { iconsAfter: 230 } },
        ],
    ]) {
        test(`a tour started from the toolbar while the sheet is edited${name}`, async (t) => {
            if (unavailable) return t.skip(unavailable);
            const page = await openPage(t, { tabs: [FIRST, TWO, OTHER], ...options });
            assertOnTarget(await walk(page, TWO_THEN_OTHERS, startEditing));
        });
    }

    test('tours before, during and after editing the sheet', async (t) => {
        if (unavailable) return t.skip(unavailable);
        // Outside edit mode, a click after the fixed pause that edit mode gets
        // would be lost
        const page = await openPage(t, {
            tabs: [FIRST, TWO, OTHER],
            container: { redrawAfter: 250 },
        });
        for (const editing of [false, true, false]) {
            const moves = await walk(page, TWO_THEN_OTHERS, (p, s) =>
                startFromToolbar(p, s, editing)
            );
            assertOnTarget(moves);
        }
    });

    for (const [publish, editing] of [
        [true, false],
        [false, false],
        [true, true],
        [false, true],
    ]) {
        test(`a preview right after another one is shown on its chart, ${publish ? 'with published state' : 'with step actions'}${editing ? ', while the sheet is edited' : ''}`, async (t) => {
            if (unavailable) return t.skip(unavailable);
            const name = publish ? 'vOnboardStepIndex' : 'vTab';
            const page = await openPage(t, {
                tabs: [FIRST, { tab: 'Two', on: [name, '2'] }, OTHER],
                publish,
            });
            if (editing) await page.evaluate(() => window.render(true, []));
            const set = (value) =>
                publish ? {} : { actions: [{ type: 'setVariable', variable: 'vTab', value }] };
            await page.evaluate(
                (steps) =>
                    window.onboard.openTourEditor({
                        layout: {
                            qInfo: { qId: 'obj1' },
                            tourState: window.tourState,
                            tours: [{ tourId: 't1', tourName: 'Demo', steps }],
                        },
                        model: { getProperties: async () => ({}), setProperties: async () => {} },
                        app: window.app,
                        sheetObjects: [],
                    }),
                [step(), step('two', set('2')), step('other', set('3'))]
            );
            for (const [i, chart] of [
                [1, 'two'],
                [2, 'other'],
                [1, 'two'],
                [2, 'other'],
            ]) {
                // All in one go, so the last preview is still being put back
                await page.evaluate((i) => {
                    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }));
                    document
                        .querySelector(
                            `.onboard-qs-editor__step-item[data-step-index="${i}"] .onboard-qs-editor__step-name`
                        )
                        .click();
                    document.querySelector('.onboard-qs-editor__preview-step').click();
                }, i);
                await page.waitForSelector(`.qv-object-${chart}.driver-active-element`, {
                    timeout: 1500,
                });
            }
        });
    }
});
