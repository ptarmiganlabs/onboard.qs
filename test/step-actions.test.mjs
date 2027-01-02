/**
 * Tests for step actions (#363): that src/tour/tour-runner.js runs a step's
 * actions before the step is shown, and what happens when an action fails,
 * takes too long, or is still running when the tour is closed, its sheet is
 * left, or another tour is started.
 *
 * What a tour puts back is tested in test/step-undo.test.mjs. Both use
 * test/support/step-actions-harness.mjs.
 *
 * Run with `npm test`.
 */
import { test, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
    fakeApp,
    hold,
    loadTourRunner,
    set,
    settle,
    step,
} from './support/step-actions-harness.mjs';

let runner;

before(async () => {
    runner = await loadTourRunner();
});

/** The fake app of the test that is running. */
let app;

beforeEach(() => {
    runner.reset();
    runner.logger.warnings.length = 0;
    runner.logger.errors.length = 0;
    runner.seen.length = 0;
    runner.elements.clear();
    runner.sheet.id = 'sheet1';
    app = fakeApp();
    runner.extensionState.app = app;
});

/**
 * Start a tour with the given steps.
 *
 * @param {object[]} steps - Its steps.
 * @param {object} [options] - runTour() options to add or replace.
 * @param {object} [settings] - Tour settings to add.
 * @returns {Promise<object|null>} The driver instance, or null.
 */
const start = (steps, options = {}, settings = {}) =>
    runner.runTour(
        { tourId: 't1', tourName: 'Demo', steps, ...settings },
        { appId: 'app1', sheetId: 'sheet1', objectId: 'obj1', ...options }
    );

/**
 * What the tour showed last.
 *
 * @returns {object|string|undefined} A popover, 'destroyed', or nothing yet.
 */
const last = () => runner.shown.at(-1);

/**
 * The titles shown so far, oldest first.
 *
 * @returns {string[]} Titles, and 'destroyed' for a tour that ended.
 */
const titles = () => runner.shown.map((entry) => entry.title ?? entry);

// ---------------------------------------------------------------------------
// Running the actions
// ---------------------------------------------------------------------------

test('a step sets its variables in order, before it is shown', async () => {
    await start([
        step('One'),
        step('Two', [set('vMeasure', 'Margin'), set('vYear', '2026'), set('vMeasure', 'Cost')]),
    ]);
    assert.deepEqual(app.sets, []);
    const held = hold(app, 'getVariableByName');
    const move = runner.clickNext();
    await held.called;
    assert.equal(last().title, 'One');
    held.release();
    await settle();
    held.release();
    await settle();
    assert.deepEqual(app.sets, ['vMeasure=Margin', 'vYear=2026']);
    assert.equal(last().title, 'One');
    held.release();
    await move;
    assert.deepEqual(app.sets, ['vMeasure=Margin', 'vYear=2026', 'vMeasure=Cost']);
    assert.equal(last().title, 'Two');
    assert.deepEqual(runner.logger.warnings, []);
});

test("the first step's actions run before the tour is on screen", async () => {
    const held = hold(app, 'getVariableByName');
    const starting = start([step('One', [set('vMeasure', 'Margin')]), step('Two')]);
    await held.called;
    assert.deepEqual(runner.shown, []);
    held.release();
    const tour = await starting;
    assert.equal(tour.isActive(), true);
    assert.deepEqual(app.sets, ['vMeasure=Margin']);
    assert.equal(last().title, 'One');
});

test('a value starting with = is evaluated when the step is shown, any other is set as written', async () => {
    await start([
        step('One'),
        step('Two', [
            set('vMeasure', '=Only(Measure)'),
            set('vYear', ' =not a formula'),
            set('vOther', ''),
        ]),
        step('Three', [set('vYear', 2026)]),
    ]);
    app.formulas['Only(Measure)'] = 'Picked later';
    await runner.clickNext();
    assert.deepEqual(app.sets, ['vMeasure=Picked later', 'vYear= =not a formula', 'vOther=']);
    await runner.clickNext();
    assert.equal(app.variables.vYear, '2026');
});

test('a valid formula with a dollar-sign expansion is evaluated as it is', async () => {
    app.formulas['$(vBase) * 2'] = '84';
    app.formulas["'Error rate'"] = 'Error rate';
    await start([step('One', [set('vMeasure', '=$(vBase) * 2'), set('vOther', "='Error rate'")])]);
    assert.deepEqual(app.calls.slice(0, 2), ['check $(vBase) * 2', 'evaluate $(vBase) * 2']);
    // A result that looks like an error message is a value like any other
    assert.deepEqual(app.sets, ['vMeasure=84', 'vOther=Error rate']);
    assert.deepEqual(runner.logger.warnings, []);
});

test('a formula that cannot be parsed is skipped, and never evaluated', async () => {
    app.invalid.push('Sum(');
    await start([
        step('One', [
            set('vMeasure', '=Sum('),
            set('vYear', '='),
            set('vYear', '=  '),
            set('vOther', 'on'),
        ]),
    ]);
    assert.deepEqual(app.sets, ['vOther=on']);
    assert.equal(
        app.calls.some((call) => call.startsWith('evaluate')),
        false
    );
    assert.equal(last().title, 'One');
    assert.match(runner.logger.warnings[0], /step 1, action 1.*not valid: Error in expression/);
    assert.match(runner.logger.warnings[1], /formula is empty/);
    assert.equal(runner.logger.warnings.length, 3);
});

test('a formula with a field the app does not have is skipped, and the log names the field', async () => {
    // As a Qlik engine answers: no error message, and positions that count characters
    app.unknown['Max(Yaer)'] = [{ qFrom: 4, qCount: 4 }];
    app.unknown["'😀' & [My feild] & Yaer & Yaer"] = [
        { qFrom: 6, qCount: 10 },
        { qFrom: 19, qCount: 4 },
        { qFrom: 26, qCount: 4 },
    ];
    await start([
        step('One', [
            set('vYear', '=Max(Yaer)'),
            set('vMeasure', "='😀' & [My feild] & Yaer & Yaer"),
            set('vOther', 'on'),
        ]),
    ]);
    assert.deepEqual(app.sets, ['vOther=on']);
    assert.equal(
        app.calls.some((call) => call.startsWith('evaluate')),
        false
    );
    assert.equal(last().title, 'One');
    assert.equal(runner.logger.warnings.length, 2);
    assert.match(
        runner.logger.warnings[0],
        /step 1, action 1.*the app has no field or variable named Yaer$/
    );
    assert.match(runner.logger.warnings[1], /named \[My feild\], Yaer$/);
});

test('a variable the app does not have is logged and skipped, and the tour goes on', async () => {
    await start([
        step('One'),
        step('Two', [set('vNoSuchVariable', 'x'), set('vMeasure', 'Margin')]),
    ]);
    await runner.clickNext();
    assert.deepEqual(app.sets, ['vMeasure=Margin']);
    assert.equal(last().title, 'Two');
    assert.equal(runner.logger.warnings.length, 1);
    assert.match(
        runner.logger.warnings[0],
        /Tour "Demo", step 2, action 1 was skipped \(Set vNoSuchVariable to x\).*Object not found/
    );
});

test('a space typed before or after a variable name does no harm', async () => {
    await start([step('One', [set(' vMeasure ', 'Margin')])]);
    assert.deepEqual(app.sets, ['vMeasure=Margin']);
    assert.deepEqual(runner.logger.warnings, []);
});

test('an engine call that throws skips only its own action', async () => {
    for (const method of ['checkExpression', 'evaluate', 'getVariableByName']) {
        runner.reset();
        app = fakeApp();
        runner.extensionState.app = app;
        const original = app[method];
        app[method] = (...args) => {
            app[method] = original;
            throw new Error(`${method} failed: ${args[0]}`);
        };
        await start([step('One', [set('vMeasure', '=1'), set('vYear', '2026')])]);
        assert.deepEqual(app.sets, ['vYear=2026'], method);
        assert.equal(last().title, 'One', method);
        assert.match(runner.logger.warnings.at(-1), new RegExp(`${method} failed`));
    }
});

test('malformed actions are skipped, and none of them stops the tour', async () => {
    const broken = [
        null,
        'setVariable',
        42,
        [],
        {},
        { type: 'constructor' },
        { type: '__proto__', variable: 'vMeasure', value: 'x' },
        { type: ['setVariable'], variable: 'vMeasure', value: 'x' },
        { type: 'setVariable' },
        { type: 'setVariable', variable: 'vMeasure' },
        { type: 'setVariable', variable: 'vMeasure', value: null },
        { type: 'setVariable', variable: 'vMeasure', value: { a: 1 } },
        { type: 'setVariable', variable: '  ', value: 'x' },
        { type: 'setVariable', variable: { a: 1 }, value: 'x' },
        { type: 'setVariable', variable: '<img src=x onerror=alert(1)>', value: 'x' },
    ];
    await start([step('One', [...broken, set('vYear', '2026')])]);
    assert.deepEqual(app.sets, ['vYear=2026']);
    assert.equal(last().title, 'One');
    assert.equal(runner.logger.warnings.length, broken.length);
});

test('actions that are not a list are ignored', async () => {
    for (const actions of ['setVariable', { type: 'setVariable' }, null, 7, []]) {
        runner.reset();
        await start([step('One', actions), step('Two', actions)]);
        await runner.clickNext();
        assert.equal(last().title, 'Two');
    }
    assert.deepEqual(app.calls, []);
    assert.deepEqual(runner.logger.warnings, []);
});

test('a tour without actions asks nothing of the app, and starts even without one', async () => {
    runner.extensionState.app = null;
    await start([step('One'), step('Two')]);
    await runner.clickNext();
    await runner.clickPrevious();
    await runner.clickNext();
    await runner.clickNext();
    assert.deepEqual(titles(), ['One', 'Two', 'One', 'Two', 'destroyed']);
    assert.deepEqual(runner.logger.warnings, []);
});

test('without its own app a tour runs without its actions, and says so once', async () => {
    for (const other of [null, { ...fakeApp(), id: 'app2' }]) {
        runner.reset();
        runner.logger.warnings.length = 0;
        runner.extensionState.app = other;
        await start([step('One', [set('vYear', '1')]), step('Two', [set('vYear', '2')])]);
        await runner.clickNext();
        assert.deepEqual(titles(), ['One', 'Two']);
        assert.deepEqual(other?.sets ?? [], []);
        assert.equal(runner.logger.warnings.length, 1);
        assert.match(runner.logger.warnings[0], /its app is not available/);
        runner.shown.length = 0;
    }
});

test('the app is the one from when the tour started, also without a known app ID', async () => {
    await start([step('One'), step('Two', [set('vYear', '2026')])], { appId: 'unknown' });
    runner.extensionState.app = fakeApp();
    await runner.clickNext();
    assert.deepEqual(app.sets, ['vYear=2026']);
});

// ---------------------------------------------------------------------------
// Which steps run their actions, and when
// ---------------------------------------------------------------------------

test('a step hidden by its show condition runs none of its actions', async () => {
    await start([
        step('Hidden first', [set('vMeasure', 'x')], { showCondition: '0' }),
        step('One'),
        step('Hidden', [set('vMeasure', 'x')], { showCondition: '0' }),
        step('Two', [set('vYear', '2026')]),
    ]);
    await runner.clickNext();
    assert.equal(last().title, 'Two');
    assert.deepEqual(app.sets, ['vYear=2026']);
});

test('two quick clicks on Next run the actions once', async () => {
    const held = hold(app, 'getVariableByName');
    await start([step('One'), step('Two', [set('vYear', '2')]), step('Three')]);
    const first = runner.clickNext();
    await held.called;
    const second = runner.clickNext();
    // Time for the second click to get as far as the first, if it were let through
    await settle();
    held.release();
    await Promise.all([first, second]);
    assert.deepEqual(app.sets, ['vYear=2']);
    assert.equal(last().title, 'Two');
});

test('Done runs no actions', async () => {
    await start([step('One', [set('vYear', '=1+1')])]);
    const evaluated = () => app.calls.filter((call) => call.startsWith('evaluate')).length;
    assert.equal(evaluated(), 1);
    await runner.clickNext();
    assert.equal(last(), 'destroyed');
    assert.equal(evaluated(), 1);
});

// ---------------------------------------------------------------------------
// Tours that update their expressions at each step
// ---------------------------------------------------------------------------

/**
 * Start a tour that updates its expressions at each step. Its steps are
 * worked out from the app's variables each time its layout is read.
 *
 * @param {(variables: object) => object[]} stepsFor - The steps for some variable values.
 * @param {(variables: object) => object} [settingsFor] - Tour settings for them.
 * @returns {{started: Promise<object|null>, layout: () => object, reads: () => number}} The start,
 *   the object's layout now, and the number of times the tour has read it.
 */
function startUpdating(stepsFor, settingsFor = () => ({})) {
    const tour = () => ({
        tourId: 't1',
        tourName: 'Demo',
        reevaluateEachStep: true,
        steps: stepsFor(app.variables),
        ...settingsFor(app.variables),
    });
    const layout = () => ({ qInfo: { qId: 'obj1' }, tours: [tour()] });
    let reads = 0;
    const started = runner.runTour(tour(), {
        appId: 'app1',
        sheetId: 'sheet1',
        objectId: 'obj1',
        getLayout: async () => {
            reads += 1;
            return layout();
        },
    });
    return { started, layout, reads: () => reads };
}

test('a step shows the text its own actions give it, on the first step too', async () => {
    const { started } = startUpdating((v) => [
        step('One', [set('vYear', '1')], { popoverDescription: `Year ${v.vYear}` }),
        step('Two', [set('vYear', '2')], { popoverDescription: `Year ${v.vYear}` }),
    ]);
    await started;
    assert.equal(last().description, 'Year 1');
    await runner.clickNext();
    assert.equal(last().description, 'Year 2');
});

test('a step that hides itself is still shown, with its new text and its place in the count', async () => {
    const { started } = startUpdating((v) => [
        step('One'),
        step('Two', [set('vMeasure', 'Margin')], {
            showCondition: v.vMeasure === 'Margin' ? '0' : '1',
            popoverDescription: `Now ${v.vMeasure}`,
        }),
        step('Three'),
    ]);
    await started;
    await runner.clickNext();
    assert.equal(last().title, 'Two');
    assert.equal(last().description, 'Now Margin');
    assert.equal(last().progress, '2 of 3');
    await runner.clickNext();
    assert.equal(last().title, 'Three');
});

test('steps shown or hidden by the actions of the first step move it in the count', async () => {
    const { started } = startUpdating(
        (v) => [
            step('Intro', undefined, { showCondition: v.vYear === '1' ? '1' : '0' }),
            step('One', [set('vYear', '1')]),
        ],
        (v) => ({ doneBtnText: v.vYear === '1' ? 'Finish' : 'Done' })
    );
    await started;
    // The tour opens at the step whose actions ran, though a step now comes before it
    assert.equal(last().title, 'One');
    assert.equal(last().progress, '2 of 2');
    assert.equal(last().nextButton, 'Finish');
    assert.equal(last().previousShown, true);
    // With what One changed put back, there is no Intro to go back to
    await runner.clickPrevious();
    assert.equal(last().title, 'One');
    assert.equal(last().progress, '2 of 2');
    assert.equal(app.variables.vYear, '1');
});

test('the steps of the tour on screen are not changed until the step is shown', async () => {
    const { started } = startUpdating((v) => [
        step(`One ${v.vYear}`),
        step(`Two ${v.vYear}`, [set('vYear', '2')]),
    ]);
    await started;
    const shownSteps = runner.currentConfig().steps;
    const held = hold(app, 'getVariableByName');
    const move = runner.clickNext();
    await held.called;
    assert.equal(runner.currentConfig().steps, shownSteps);
    held.release();
    await move;
    assert.notEqual(runner.currentConfig().steps, shownSteps);
    assert.equal(last().title, 'Two 2');
});

test('a step shown again runs its actions only if Previous has undone them', async () => {
    let hideFirst = false;
    const { started, layout } = startUpdating((v) => [
        step('One', undefined, { showCondition: hideFirst ? '0' : '1' }),
        step('Two', [set('vYear', '2')], { popoverDescription: `Measure ${v.vMeasure}` }),
    ]);
    await started;
    await runner.clickNext();
    app.sets.length = 0;
    // A selection made while it is shown gives it new text
    app.variables.vMeasure = 'Cost';
    runner.refreshRunningTour(layout());
    assert.equal(last().description, 'Measure Cost');
    assert.deepEqual(app.sets, []);
    // With no earlier step left, Previous shows the same step again
    hideFirst = true;
    await runner.clickPrevious();
    assert.equal(last().title, 'Two');
    assert.equal(last().progress, '1 of 1');
    assert.deepEqual(app.sets, ['vYear=2025', 'vYear=2']);
});

test('a step without actions reads the layout once, one with actions twice', async () => {
    const tour = startUpdating(() => [
        step('One'),
        step('Two'),
        step('Three', [set('vYear', '3')]),
    ]);
    await tour.started;
    assert.equal(tour.reads(), 0);
    await runner.clickNext();
    assert.equal(tour.reads(), 1);
    await runner.clickNext();
    assert.equal(tour.reads(), 3);
});

// ---------------------------------------------------------------------------
// Closing, leaving and starting while actions run
// ---------------------------------------------------------------------------

test('closing the tour while its actions run drops those not yet run', async () => {
    const tour = await start([step('One'), step('Two', [set('vYear', '2'), set('vOther', 'x')])]);
    const held = hold(app, 'getVariableByName');
    const move = runner.clickNext();
    await held.called;
    tour.destroy();
    held.release();
    await move;
    // Not even the one whose variable had been looked up
    assert.deepEqual(app.sets, []);
    assert.equal(last(), 'destroyed');
});

test('while the first actions run no other tour starts, and once they fail one can', async () => {
    const held = hold(app, 'getVariableByName');
    const first = start([step('One', [set('vNoSuchVariable', '1')])]);
    await held.called;
    const second = await start([step('Second')], {}, { tourId: 't2' });
    assert.equal(second, null);
    assert.deepEqual(runner.shown, []);
    held.release();
    const tour = await first;
    assert.equal(last().title, 'One');
    tour.destroy();
    await start([step('Third')], {}, { tourId: 't3' });
    assert.equal(last().title, 'Third');
});

test('a start that throws leaves nothing behind that blocks the next one', async () => {
    const failing = start(
        [step('One', [set('vYear', '1')])],
        {
            getLayout: () => {
                throw new Error('engine gone');
            },
        },
        { reevaluateEachStep: true }
    );
    const tour = await failing;
    assert.equal(last().title, 'One');
    tour.destroy();

    runner.failNextDrive(new Error('nothing to show it on'));
    assert.equal(await start([step('Two', [set('vYear', '2')])]), null);

    await start([step('Three', [set('vYear', '3')])]);
    assert.equal(last().title, 'Three');
    // Neither of the first two leaves its year behind
    assert.deepEqual(app.sets, ['vYear=1', 'vYear=2025', 'vYear=2', 'vYear=2025', 'vYear=3']);
});

test('leaving the sheet during a start gives it up, and the next sheet starts its own tour', async () => {
    const held = hold(app, 'getVariableByName');
    const first = start([step('A', [set('vYear', 'A'), set('vOther', 'A')])]);
    await held.called;
    runner.sheet.id = 'sheet2';
    runner.closeTourForSheet('sheet1');
    const second = start(
        [step('B', [set('vMeasure', 'B')])],
        { sheetId: 'sheet2' },
        {
            tourId: 't2',
        }
    );
    await settle();
    held.release();
    assert.equal(await first, null);
    await second;
    assert.deepEqual(app.sets, ['vMeasure=B']);
    assert.deepEqual(titles(), ['B']);
    // The tour that was never shown doesn't count as seen
    assert.deepEqual(runner.seen, []);
});

test('a start whose sheet is gone does not block another, even if nothing reported it', async () => {
    app.getVariableByName = () => new Promise(() => {});
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const first = start([step('A', [set('vYear', 'A')])]);
        await settle();
        runner.sheet.id = 'sheet2';
        await start([step('B')], { sheetId: 'sheet2' }, { tourId: 't2' });
        assert.deepEqual(titles(), ['B']);
        mock.timers.tick(5000);
        assert.equal(await first, null);
        // Giving up the old start leaves the running tour alone
        assert.deepEqual(titles(), ['B']);
        await start([step('C')], { sheetId: 'sheet2' }, { tourId: 't3' });
        assert.deepEqual(titles(), ['B']);
    } finally {
        mock.timers.reset();
    }
});

test('coming back to the sheet does not revive a start that was given up', async () => {
    const held = hold(app, 'getVariableByName');
    const first = start([step('A', [set('vYear', 'A')])]);
    await held.called;
    runner.closeTourForSheet('sheet1');
    held.release();
    assert.equal(await first, null);
    assert.deepEqual(app.sets, []);
    assert.deepEqual(runner.shown, []);
});

test('editing the sheet gives up a start under way, but not one made while editing', async () => {
    runner.handleAutoStart([], {}, { appId: 'app1', sheetId: 'sheet1' });
    let held = hold(app, 'getVariableByName');
    const first = start([step('A', [set('vYear', 'A')])]);
    await held.called;
    // What index.js does each time the object renders in edit mode
    runner.endAutoStartVisit('app1', 'sheet1');
    held.release();
    assert.equal(await first, null);
    assert.deepEqual(app.sets, []);

    // There is no visit left to end, so a tour started from the toolbar goes on
    app = fakeApp();
    runner.extensionState.app = app;
    held = hold(app, 'getVariableByName');
    const fromToolbar = start([step('B', [set('vYear', 'B')])]);
    await held.called;
    runner.endAutoStartVisit('app1', 'sheet1');
    held.release();
    await fromToolbar;
    assert.deepEqual(app.sets, ['vYear=B']);
    assert.deepEqual(titles(), ['B']);
});

// ---------------------------------------------------------------------------
// An engine that doesn't answer
// ---------------------------------------------------------------------------

test('an action with no answer is given up after 5 s, with those after it, and the step is shown', async () => {
    await start([step('One'), step('Two', [set('vYear', '2'), set('vOther', 'x')])]);
    const held = hold(app, 'getVariableByName');
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const move = runner.clickNext();
        await held.called;
        mock.timers.tick(4999);
        await settle();
        assert.equal(last().title, 'One');
        mock.timers.tick(1);
        await move;
    } finally {
        mock.timers.reset();
    }
    assert.equal(last().title, 'Two');
    assert.match(runner.logger.warnings.join('\n'), /action 1.*no answer within 5000 ms/);
    // The answer that comes after all sets nothing
    held.release();
    await settle();
    assert.deepEqual(app.sets, []);
    assert.deepEqual(app.calls, ['get vYear']);
});

test('a first step whose action gets no answer still starts the tour, and frees the start', async () => {
    app.evaluate = () => new Promise(() => {});
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const starting = start([step('One', [set('vYear', '=Year(Today())')])]);
        await settle();
        mock.timers.tick(5000);
        const tour = await starting;
        assert.equal(last().title, 'One');
        tour.destroy();
        await start([step('Next tour')], {}, { tourId: 't2' });
        assert.equal(last().title, 'Next tour');
    } finally {
        mock.timers.reset();
    }
});

// ---------------------------------------------------------------------------
// Waiting for the target to redraw
// ---------------------------------------------------------------------------

/**
 * Put a fake element on the sheet, and replace MutationObserver with one the
 * test drives.
 *
 * @param {string} objectId - ID of the Qlik object the element belongs to.
 * @returns {{change: () => void, watched: () => boolean, uninstall: () => void}} Reports a change
 *   in the element, tells whether it is watched, and puts MutationObserver back.
 */
function fakeChart(objectId) {
    const observers = new Set();
    const original = globalThis.MutationObserver;
    globalThis.MutationObserver = class {
        /**
         * Remember what to call.
         *
         * @param {() => void} callback - Called for a change.
         */
        constructor(callback) {
            this.callback = callback;
        }

        /** Start watching. */
        observe() {
            observers.add(this);
        }

        /** Stop watching. */
        disconnect() {
            observers.delete(this);
        }
    };
    runner.elements.set(`.qv-object-${objectId}`, { id: objectId });
    return {
        change: () => observers.forEach((observer) => observer.callback()),
        watched: () => observers.size > 0,
        uninstall: () => {
            globalThis.MutationObserver = original;
        },
    };
}

test('a step waits until its object is calculated and has been still for a moment', async () => {
    const chart = fakeChart('chart1');
    let layoutReads = 0;
    app.getObject = async (id) => {
        assert.equal(id, 'chart1');
        // Closing the object would break it for the rest of the sheet
        return new Proxy(
            { getLayout: async () => (layoutReads += 1) },
            {
                get: (target, key) => {
                    assert.ok(key === 'getLayout' || key === 'then', `used ${String(key)}`);
                    return target[key];
                },
            }
        );
    };
    await start([
        step('One'),
        step('Two', [set('vYear', '2')], {
            selectorType: 'object',
            targetObjectId: 'chart1',
            waitForRedraw: true,
        }),
    ]);
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const move = runner.clickNext();
        await settle();
        assert.equal(layoutReads, 1);
        assert.deepEqual(app.sets, ['vYear=2']);
        assert.equal(chart.watched(), true);
        mock.timers.tick(200);
        chart.change();
        mock.timers.tick(200);
        await settle();
        assert.equal(last().title, 'One');
        mock.timers.tick(50);
        await move;
        assert.equal(last().title, 'Two');
        assert.equal(chart.watched(), false);
    } finally {
        mock.timers.reset();
        chart.uninstall();
    }
});

test('a selection made while a step waits for its object shows in the step', async () => {
    const chart = fakeChart('chart1');
    app.getObject = async () => ({ getLayout: async () => ({}) });
    const target = { selectorType: 'object', targetObjectId: 'chart1', waitForRedraw: true };
    const stepsFor = (v) => [
        step('One', [set('vYear', '1')], { ...target, popoverDescription: `First ${v.vOther}` }),
        step('Two', [set('vYear', '2')], { ...target, popoverDescription: `Second ${v.vOther}` }),
    ];
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const { started, layout } = startUpdating(stepsFor);
        await settle();
        assert.equal(chart.watched(), true);
        app.variables.vOther = 'North';
        runner.refreshRunningTour(layout());
        mock.timers.tick(250);
        await started;
        assert.equal(last().description, 'First North');

        const move = runner.clickNext();
        await settle();
        assert.equal(chart.watched(), true);
        app.variables.vOther = 'South';
        runner.refreshRunningTour(layout());
        mock.timers.tick(250);
        await move;
        assert.equal(last().description, 'Second South');
    } finally {
        mock.timers.reset();
        chart.uninstall();
    }
});

test('what a step changed before one of its actions timed out still counts', async () => {
    const chart = fakeChart('chart1');
    app.getObject = async () => ({ getLayout: async () => ({}) });
    app.evaluate = () => new Promise(() => {});
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const { started } = startUpdating((v) => [
            step('One', [set('vMeasure', 'Margin'), set('vYear', '=Slow()')], {
                selectorType: 'object',
                targetObjectId: 'chart1',
                waitForRedraw: true,
                popoverDescription: `Now ${v.vMeasure}`,
            }),
        ]);
        await settle();
        mock.timers.tick(5000);
        await settle();
        assert.equal(chart.watched(), true);
        assert.deepEqual(runner.shown, []);
        mock.timers.tick(250);
        await started;
        assert.equal(last().description, 'Now Margin');
    } finally {
        mock.timers.reset();
        chart.uninstall();
    }
});

test('an object that never stops changing is waited for 5 s at most', async () => {
    const chart = fakeChart('chart1');
    app.getObject = async () => ({ getLayout: async () => ({}) });
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    try {
        let done = false;
        const waiting = runner.waitForRedraw(app, 'chart1', '.qv-object-chart1').then(() => {
            done = true;
        });
        await settle();
        for (let i = 0; i < 49; i += 1) {
            mock.timers.tick(100);
            chart.change();
        }
        await settle();
        assert.equal(done, false);
        mock.timers.tick(100);
        await waiting;
        assert.equal(chart.watched(), false);
    } finally {
        mock.timers.reset();
        chart.uninstall();
    }
});

test('a step does not wait without the setting, without actions, or for another kind of target', async () => {
    app.getObject = async () => assert.fail('the object was read');
    const object = { selectorType: 'object', targetObjectId: 'chart1' };
    const action = [set('vYear', '2')];
    await start([
        step('One'),
        step('Off', action, object),
        step('Not on', action, { ...object, waitForRedraw: 'true' }),
        step('No actions', undefined, { ...object, waitForRedraw: true }),
        step('Dialog', action, { targetObjectId: 'chart1', waitForRedraw: true }),
    ]);
    for (let i = 0; i < 4; i += 1) await runner.clickNext();
    assert.deepEqual(titles(), ['One', 'Off', 'Not on', 'No actions', 'Dialog']);
    assert.deepEqual(runner.logger.warnings, []);
});

test('an object that cannot be read is logged, and its step is shown at once', async () => {
    app.getObject = async () => {
        throw new Error('Object not found');
    };
    await start([
        step('One', [set('vYear', '1')], {
            selectorType: 'object',
            targetObjectId: 'gone',
            waitForRedraw: true,
        }),
    ]);
    assert.equal(last().title, 'One');
    assert.match(runner.logger.warnings[0], /Did not wait for object "gone".*Object not found/);
});

// ---------------------------------------------------------------------------
// What the property panel and the tour editor use
// ---------------------------------------------------------------------------

test('the property panel sums up a step in plain text', () => {
    const summary = runner.summarizeActions;
    assert.equal(
        summary({}),
        'No actions. A step can set variables, make selections or apply a bookmark before it is shown.'
    );
    assert.match(summary(undefined), /^No actions\./);
    assert.match(summary({ actions: 'x' }), /^No actions\./);
    assert.equal(
        summary({ actions: [set('vMeasure', 'Margin'), set('vYear', '=Year(Today())')] }),
        '1. Set vMeasure to Margin 2. Set vYear to =Year(Today())'
    );
    assert.equal(
        summary({ actions: [set('vOther', ''), { type: 'new' }, null, { type: 'setVariable' }] }),
        '1. Set vOther to an empty text 2. Unsupported action 3. Unsupported action 4. Set (no name) to (no value)'
    );
    assert.equal(
        summary({ actions: [set('<img src=x onerror=alert(1)>', '<b>x</b>')] }),
        '1. Set ‹img src=x onerror=alert(1)› to ‹b›x‹/b›'
    );
    assert.equal(
        summary({
            actions: [
                { type: 'selectMatching', field: 'Year', value: '>=2024<2026' },
                { type: 'clearAll' },
                { type: 'applyBookmark', bookmarkId: 'b1', bookmarkName: '<i>Mine</i>' },
            ],
        }),
        '1. Select values matching ›=2024‹2026 in Year 2. Clear all selections 3. Apply bookmark ‹i›Mine‹/i›'
    );
    assert.match(
        summary({ actions: [set('vYear', '1')], waitForRedraw: true, targetObjectId: 'chart1' }),
        / Then waits for the target object to redraw\.$/
    );
    assert.doesNotMatch(
        summary({ actions: [set('vYear', '1')], waitForRedraw: true, selectorType: 'none' }),
        /redraw/
    );
    assert.ok(summary({ actions: [set('vYear', 'x'.repeat(5000))] }).length < 120);
});

test("the app's variables are listed in order, without those that have no name", async () => {
    const removed = [];
    app.createSessionObject = async () => ({
        id: 'list1',
        applyPatches: async ([{ qPath, qValue }]) => {
            assert.equal(qPath, '/qVariableListDef');
            assert.deepEqual(JSON.parse(qValue), { qType: 'variable' });
        },
        clearSoftPatches: async () => {},
        getLayout: async () => ({
            qVariableList: {
                qItems: [{ qName: 'vYear' }, { qName: 'vMeasure' }, {}, { qName: 'vYear' }],
            },
        }),
    });
    app.destroySessionObject = async (id) => {
        removed.push(id);
        throw new Error('already gone');
    };
    assert.deepEqual(await runner.listVariables(app), ['vMeasure', 'vYear']);
    assert.deepEqual(await runner.listVariables(undefined), []);
    assert.deepEqual(removed, []);
});

test('if they cannot be read there are none, and each object made for that is removed', async () => {
    const made = [];
    const removed = [];
    app.createSessionObject = async () => {
        made.push(made.length);
        return {
            id: made.at(-1),
            applyPatches: async () => {},
            getLayout: async () => {
                throw new Error('engine gone');
            },
        };
    };
    app.destroySessionObject = async (id) => removed.push(id);
    assert.deepEqual(await runner.listVariables(app), []);
    assert.equal(made.length, 5);
    assert.deepEqual(removed, made);
});
