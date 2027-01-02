/**
 * Tests for putting back what a tour changed (#364): when it ends, however it
 * ends, when a start is given up, and when the user goes back a step.
 *
 * They run the real tour-runner.js, step-actions.js and undo-log.js, see
 * test/support/step-actions-harness.mjs. The fake app's variables answer as
 * the Qlik engines the behaviour was measured on.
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

/** What the fake app's variables hold before a tour. */
const UNTOUCHED = { vMeasure: 'Sales', vYear: '2025', vOther: '' };

/**
 * Start a tour with the given steps.
 *
 * @param {object[]} steps - Its steps.
 * @param {object} [settings] - Tour settings to add.
 * @param {object} [options] - runTour() options to add or replace.
 * @returns {Promise<object|null>} The driver instance, or null.
 */
const start = (steps, settings = {}, options = {}) =>
    runner.runTour(
        { tourId: 't1', tourName: 'Demo', steps, ...settings },
        { appId: 'app1', sheetId: 'sheet1', objectId: 'obj1', ...options }
    );

/**
 * Start a tour that updates its expressions at each step. Its steps are
 * worked out from the app's variables each time its layout is read.
 *
 * @param {(variables: object) => object[]} stepsFor - The steps for some variable values.
 * @returns {Promise<object|null>} The driver instance, or null.
 */
function startUpdating(stepsFor) {
    const tour = () => ({
        tourId: 't1',
        tourName: 'Demo',
        reevaluateEachStep: true,
        steps: stepsFor(app.variables),
    });
    return runner.runTour(tour(), {
        appId: 'app1',
        sheetId: 'sheet1',
        objectId: 'obj1',
        getLayout: async () => ({ qInfo: { qId: 'obj1' }, tours: [tour()] }),
    });
}

/**
 * The titles shown so far, oldest first.
 *
 * @returns {string[]} Titles, and 'destroyed' for a tour that ended.
 */
const titles = () => runner.shown.map((entry) => entry.title ?? entry);

/**
 * How many formulas have been evaluated.
 *
 * @returns {number} The number of evaluate() calls.
 */
const evaluated = () => app.calls.filter((call) => call.startsWith('evaluate')).length;

/** Two steps that change three variables between them, one of them twice. */
const twoSteps = () => [
    step('One', [set('vYear', '1'), set('vOther', 'on')]),
    step('Two', [set('vYear', '2'), set('vMeasure', 'Margin')]),
];

/** What the variables hold on the second of those steps. */
const ON_TWO = { vMeasure: 'Margin', vYear: '2', vOther: 'on' };

// ---------------------------------------------------------------------------
// The end of a tour
// ---------------------------------------------------------------------------

/** Every way a tour that is on screen ends, from its second and last step. */
const ENDINGS = {
    Done: () => runner.clickNext(),
    'the close button, Escape or a click outside': () => runner.closeByUser(),
    'closing it while a step is still being animated': () => runner.closeByUser({ early: true }),
    'leaving the sheet': () => {
        runner.sheet.id = 'sheet2';
        runner.closeTourForSheet('sheet1');
    },
    'its driver instance being destroyed': (tour) => tour.destroy(),
};

for (const [name, end] of Object.entries(ENDINGS)) {
    test(`${name} puts back every variable, each once`, async () => {
        const tour = await start(twoSteps());
        await runner.clickNext();
        assert.deepEqual(app.variables, ON_TWO);
        app.sets.length = 0;
        await end(tour);
        await settle();
        assert.deepEqual(app.variables, UNTOUCHED);
        assert.deepEqual(app.sets.toSorted(), ['vMeasure=Sales', 'vOther=', 'vYear=2025']);
        assert.equal(titles().filter((title) => title === 'destroyed').length, 1);
        assert.equal(runner.seen.length, 1);
        assert.deepEqual(runner.logger.warnings, []);
    });

    test(`${name} changes nothing back in a tour that keeps its changes`, async () => {
        const tour = await start(twoSteps(), { whenTourEnds: 'keep' });
        await runner.clickNext();
        app.sets.length = 0;
        await end(tour);
        await settle();
        assert.deepEqual(app.variables, ON_TWO);
        assert.deepEqual(app.sets, []);
        assert.equal(titles().at(-1), 'destroyed');
    });
}

test('a step that cannot be shown ends the tour, and puts back what it changed too', async () => {
    await start(twoSteps());
    runner.failNextMove(new Error('no place for it'));
    await runner.clickNext();
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
    assert.match(runner.logger.errors[0], /could not show step 2/);
});

test('only an explicit "keep" keeps the changes', async () => {
    for (const whenTourEnds of [undefined, '', 'restore', 'Keep', 'something new', true]) {
        await start([step('One', [set('vYear', '1')])], { whenTourEnds });
        runner.closeByUser();
        await settle();
        assert.equal(app.variables.vYear, '2025', `whenTourEnds: ${whenTourEnds}`);
    }
});

test('a tour closed normally counts as seen, as before', async () => {
    await start(twoSteps());
    runner.closeByUser();
    assert.equal(runner.seen.length, 1);
});

test('a tour without actions asks nothing of the app when it ends or goes back', async () => {
    await start([step('One'), step('Two')]);
    await runner.clickNext();
    await runner.clickPrevious();
    runner.closeByUser();
    await settle();
    assert.deepEqual(app.calls, []);
    assert.deepEqual(titles(), ['One', 'Two', 'One', 'destroyed']);
});

// ---------------------------------------------------------------------------
// What a variable had
// ---------------------------------------------------------------------------

test('a computed variable gets its formula back, not the result', async () => {
    app.variables.vYear = '=Max(Year)';
    app.formulas['Max(Year)'] = '2026';
    await start([step('One', [set('vYear', '1')])]);
    runner.closeByUser();
    await settle();
    assert.equal(app.variables.vYear, '=Max(Year)');
});

test('a formula is put back without being calculated, which can take longer than an action may', async () => {
    app.variables.vYear = '=Slow()';
    const { getVariableByName } = app;
    app.getVariableByName = async (name) => {
        const variable = await getVariableByName(name);
        if (app.variables[name].startsWith('=')) variable.getLayout = () => new Promise(() => {});
        return variable;
    };
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const starting = start([step('One', [set('vYear', '1'), set('vMeasure', 'Margin')])]);
        await settle();
        mock.timers.tick(5000);
        await starting;
        assert.deepEqual(app.variables, { ...UNTOUCHED, vYear: '1', vMeasure: 'Margin' });
        runner.closeByUser();
        await settle();
        assert.deepEqual(app.variables, { ...UNTOUCHED, vYear: '=Slow()' });
        assert.deepEqual(runner.logger.warnings, []);
    } finally {
        mock.timers.reset();
    }
});

test('what the user set earlier in the session is put back, not the definition', async () => {
    const variable = await app.getVariableByName('vYear');
    for (const [change, raw, num] of [
        [() => variable.setStringValue('2024'), '2024', 2024],
        [() => variable.setStringValue('=Min(Year)'), '=Min(Year)', undefined],
        [() => variable.setStringValue(''), '', undefined],
        // Only the layout has these numbers
        [() => variable.setNumValue(1.5), '1.5', 1.5],
        [() => variable.setDualValue('Five', 5), 'Five', 5],
    ]) {
        await change();
        await start([step('One', [set('vYear', '1')])]);
        assert.equal(app.variables.vYear, '1');
        runner.closeByUser();
        await settle();
        assert.equal(app.variables.vYear, raw);
        assert.equal(app.duals.vYear?.num, num, `the number of ${raw}`);
        assert.equal((await variable.getProperties()).qDefinition, '2025');
    }
});

test('a number set by two steps is put back as the number it was, not only as its text', async () => {
    const variable = await app.getVariableByName('vYear');
    for (const [change, text, num] of [
        [() => variable.setStringValue('2025'), '2025', 2025],
        [() => variable.setNumValue(12), '12', 12],
        [() => variable.setDualValue('Five', 5), 'Five', 5],
    ]) {
        await change();
        await start([
            step('One'),
            step('Two', [set('vYear', '20')]),
            step('Three', [set('vYear', '30'), set('vYear', '33')]),
        ]);
        await runner.clickNext();
        await runner.clickNext();
        await runner.clickPrevious();
        assert.equal(app.variables.vYear, '20');
        assert.equal(app.duals.vYear?.num, 20, 'the number on step 2');
        await runner.clickNext();
        runner.closeByUser();
        await settle();
        assert.equal(app.variables.vYear, text);
        assert.equal(app.duals.vYear?.num, num, `the number of ${text}`);
    }
});

test('a variable the user changed during the tour is put back only if the tour set it', async () => {
    await start([step('One', [set('vYear', '1')])]);
    app.variables.vYear = 'by the user';
    app.variables.vMeasure = 'Cost';
    runner.closeByUser();
    await settle();
    assert.deepEqual(app.variables, { ...UNTOUCHED, vMeasure: 'Cost' });
});

test('a value that cannot be read once is asked for again', async () => {
    const { readRaw } = app;
    let failures = 1;
    app.readRaw = async (name) => {
        if (failures-- > 0) throw new Error('Request aborted');
        return readRaw(name);
    };
    await start([step('One', [set('vYear', '1')])]);
    runner.closeByUser();
    await settle();
    assert.equal(app.variables.vYear, '2025');
    assert.deepEqual(runner.logger.warnings, []);
});

test('a variable whose value cannot be read is still set, and the end of the tour says so', async () => {
    app.readRaw = async (name) => {
        if (name === 'vYear') throw new Error('Access denied');
        return UNTOUCHED[name];
    };
    await start([step('One', [set('vYear', '1'), set('vMeasure', 'Margin')])]);
    assert.equal(app.variables.vYear, '1');
    assert.deepEqual(runner.logger.warnings, []);
    runner.closeByUser();
    await settle();
    assert.deepEqual(app.variables, { ...UNTOUCHED, vYear: '1' });
    assert.equal(runner.logger.warnings.length, 1);
    assert.match(
        runner.logger.warnings[0],
        /^Tour "Demo": could not put back variable "vYear":.*what it had before could not be read/
    );
});

// ---------------------------------------------------------------------------
// A start that is given up
// ---------------------------------------------------------------------------

/** A first step whose second action waits, once `hold(app, 'evaluate')` holds it. */
const slowFirstStep = () => [step('One', [set('vYear', '1'), set('vOther', '=slow')])];

/** What gives up a start under way. */
const GIVE_UPS = {
    'leaving the sheet': () => {
        runner.sheet.id = 'sheet2';
        runner.closeTourForSheet('sheet1');
    },
    'going into edit mode': () => runner.endAutoStartVisit('app1', 'sheet1'),
};

for (const [name, giveUp] of Object.entries(GIVE_UPS)) {
    test(`${name} during a start puts back at once what it changed, also with "keep"`, async () => {
        for (const whenTourEnds of ['restore', 'keep']) {
            app = fakeApp();
            runner.extensionState.app = app;
            runner.sheet.id = 'sheet1';
            runner.handleAutoStart([], {}, { appId: 'app1', sheetId: 'sheet1' });
            const held = hold(app, 'evaluate');
            const starting = start(slowFirstStep(), { whenTourEnds });
            await held.called;
            assert.equal(app.variables.vYear, '1');
            giveUp();
            await settle();
            // Not only once the action under way has its answer
            assert.deepEqual(app.variables, UNTOUCHED);
            held.release();
            assert.equal(await starting, null);
            await settle();
            assert.deepEqual(app.variables, UNTOUCHED);
        }
        assert.deepEqual(runner.shown, []);
    });
}

test('a tour that could not be shown puts back what it changed, also with "keep"', async () => {
    for (const whenTourEnds of ['restore', 'keep']) {
        runner.failNextDrive(new Error('nothing to show it on'));
        assert.equal(await start(twoSteps(), { whenTourEnds }), null);
        await settle();
        assert.deepEqual(app.variables, UNTOUCHED);
    }
});

test('a start whose sheet was left without a word puts back what it changed', async () => {
    const held = hold(app, 'evaluate');
    const starting = start(slowFirstStep());
    await held.called;
    runner.sheet.id = 'sheet2';
    held.release();
    assert.equal(await starting, null);
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
});

test('a tour that finds such a start puts back what that changed before it changes anything', async () => {
    const held = hold(app, 'evaluate');
    const first = start(slowFirstStep());
    await held.called;
    runner.sheet.id = 'sheet2';
    await start([step('Two', [set('vYear', '2')])], { tourId: 't2' }, { sheetId: 'sheet2' });
    assert.deepEqual(app.sets, ['vYear=1', 'vYear=2025', 'vYear=2']);
    held.release();
    assert.equal(await first, null);
    assert.equal(app.variables.vYear, '2');
    runner.closeByUser();
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
});

// ---------------------------------------------------------------------------
// Previous
// ---------------------------------------------------------------------------

test('Previous puts back what the step being left changed, and evaluates nothing again', async () => {
    app.formulas['Max(Year)'] = '2026';
    await start([
        step('One', [set('vYear', '=Max(Year)')]),
        step('Two', [set('vYear', '2'), set('vMeasure', 'Margin')]),
        step('Three', [set('vYear', '3'), set('vYear', '33')]),
    ]);
    await runner.clickNext();
    await runner.clickNext();
    // A formula would give something else now
    app.formulas['Max(Year)'] = '1999';
    await runner.clickPrevious();
    assert.deepEqual(app.variables, { ...UNTOUCHED, vYear: '2', vMeasure: 'Margin' });
    await runner.clickPrevious();
    assert.deepEqual(app.variables, { ...UNTOUCHED, vYear: '2026' });
    assert.equal(evaluated(), 1);
    assert.deepEqual(titles(), ['One', 'Two', 'Three', 'Two', 'One']);
    runner.closeByUser();
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
});

test('Next after Previous runs the actions again, and the end still puts back the first values', async () => {
    await start(twoSteps());
    await runner.clickNext();
    await runner.clickPrevious();
    await runner.clickNext();
    assert.deepEqual(app.variables, ON_TWO);
    runner.closeByUser();
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
});

test('Previous undoes the step being left also in a tour that keeps its changes', async () => {
    await start(twoSteps(), { whenTourEnds: 'keep' });
    await runner.clickNext();
    await runner.clickPrevious();
    const onOne = { ...UNTOUCHED, vYear: '1', vOther: 'on' };
    assert.deepEqual(app.variables, onOne);
    runner.closeByUser();
    await settle();
    assert.deepEqual(app.variables, onOne);
});

test('Previous on the first step ends the tour, and only the setting decides what is put back', async () => {
    for (const [whenTourEnds, after] of [
        ['keep', '1'],
        ['restore', '2025'],
    ]) {
        app.variables.vYear = '2025';
        await start([step('One', [set('vYear', '1')]), step('Two')], { whenTourEnds });
        await runner.clickPrevious();
        await settle();
        assert.equal(titles().at(-1), 'destroyed');
        assert.equal(app.variables.vYear, after);
    }
});

test('Previous goes back to a step that its own actions have hidden', async () => {
    await startUpdating((v) => [
        step('One'),
        step('Two', [set('vMeasure', 'Margin')], {
            showCondition: v.vMeasure === 'Sales' ? '1' : '0',
            popoverDescription: `Shows ${v.vMeasure}`,
        }),
        step('Three', [set('vMeasure', 'Cost')]),
    ]);
    await runner.clickNext();
    await runner.clickNext();
    // It has been shown, so it counts
    assert.equal(runner.shown.at(-1).progress, '3 of 3');
    await runner.clickPrevious();
    assert.equal(app.variables.vMeasure, 'Margin');
    assert.equal(runner.shown.at(-1).description, 'Shows Margin');
    assert.equal(runner.shown.at(-1).progress, '2 of 3');
    await runner.clickPrevious();
    assert.deepEqual(titles(), ['One', 'Two', 'Three', 'Two', 'One']);
    assert.deepEqual(app.variables, UNTOUCHED);
});

test('Previous goes back to a first step that its own actions have hidden', async () => {
    await startUpdating((v) => [
        step('One', [set('vYear', '1')], { showCondition: v.vYear === '2025' ? '1' : '0' }),
        step('Two'),
    ]);
    await runner.clickNext();
    assert.equal(runner.shown.at(-1).previousDisabled, false);
    await runner.clickPrevious();
    assert.deepEqual(titles(), ['One', 'Two', 'One']);
    assert.equal(app.variables.vYear, '1');
});

test('show conditions are asked once the step being left is undone', async () => {
    await startUpdating((v) => [
        step('One'),
        step('Two', undefined, { showCondition: v.vMeasure === 'Sales' ? '1' : '0' }),
        step('Three', [set('vMeasure', 'Margin')]),
    ]);
    await runner.clickNext();
    await runner.clickNext();
    await runner.clickPrevious();
    assert.deepEqual(titles(), ['One', 'Two', 'Three', 'Two']);
});

test('going back to a step the tour went past runs its actions', async () => {
    let showTwo = false;
    await startUpdating(() => [
        step('One', [set('vYear', '1')]),
        step('Two', [set('vYear', '2')], { showCondition: showTwo ? '1' : '0' }),
        step('Three', [set('vMeasure', 'Margin')]),
    ]);
    await runner.clickNext();
    assert.deepEqual(app.variables, { ...UNTOUCHED, vYear: '1', vMeasure: 'Margin' });
    showTwo = true;
    await runner.clickPrevious();
    assert.deepEqual(app.variables, { ...UNTOUCHED, vYear: '2' });
    await runner.clickPrevious();
    assert.deepEqual(app.variables, { ...UNTOUCHED, vYear: '1' });
    assert.deepEqual(titles(), ['One', 'Three', 'Two', 'One']);
});

test('with no earlier step left, the step shown stays, with its changes', async () => {
    let hidden = false;
    await startUpdating(() => [
        step('One', undefined, { showCondition: hidden ? '0' : '1' }),
        step('Two', [set('vYear', '2')], { showCondition: hidden ? '0' : '1' }),
    ]);
    await runner.clickNext();
    // A selection hides both
    hidden = true;
    await runner.clickPrevious();
    assert.deepEqual(titles(), ['One', 'Two', 'Two']);
    assert.equal(app.variables.vYear, '2');
    runner.closeByUser();
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
});

test("if a change can't be put back, Previous runs the earlier step's actions again", async () => {
    app.readRaw = async (name) => {
        // Only the value the first step gave it can't be read
        if (name === 'vYear' && app.variables.vYear === '1') throw new Error('Access denied');
        return app.variables[name];
    };
    await start(twoSteps());
    await runner.clickNext();
    await runner.clickPrevious();
    assert.deepEqual(app.variables, { ...UNTOUCHED, vYear: '1', vOther: 'on' });
    assert.equal(runner.logger.warnings.length, 1);
    assert.match(runner.logger.warnings[0], /could not put back variable "vYear"/);
    runner.closeByUser();
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
});

test('two quick clicks on Previous go back one step', async () => {
    await start([...twoSteps(), step('Three', [set('vYear', '3')])]);
    await runner.clickNext();
    await runner.clickNext();
    await Promise.all([runner.clickPrevious(), runner.clickPrevious()]);
    assert.deepEqual(titles(), ['One', 'Two', 'Three', 'Two']);
    assert.deepEqual(app.variables, ON_TWO);
});

// ---------------------------------------------------------------------------
// An engine that answers late, or not at all
// ---------------------------------------------------------------------------

test('closing the tour while a change has no answer yet still puts it back', async () => {
    const tour = await start([step('One'), step('Two', [set('vYear', '2'), set('vOther', 'x')])]);
    const held = hold(app, 'answerSet');
    const move = runner.clickNext();
    await held.called;
    assert.equal(app.variables.vYear, '2');
    tour.destroy();
    assert.equal(app.variables.vYear, '2025');
    held.release();
    await move;
    held.release();
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
    assert.deepEqual(app.sets, ['vYear=2', 'vYear=2025']);
});

test('closing the tour while Previous puts something back ends with the first values', async () => {
    const tour = await start(twoSteps());
    await runner.clickNext();
    const held = hold(app, 'answerSet');
    const move = runner.clickPrevious();
    await held.called;
    tour.destroy();
    held.release();
    await move;
    held.release();
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
    assert.deepEqual(titles(), ['One', 'Two', 'destroyed']);
});

test('closing the tour while Previous fails to put something back tries again', async () => {
    const tour = await start([
        step('One', [set('vMeasure', 'Margin')]),
        step('Two', [set('vYear', '2'), set('vMeasure', 'Cost')]),
    ]);
    await runner.clickNext();
    // The engine drops what Previous asks for, and says so only later
    const failures = [];
    app.answerSet = (name) => {
        app.variables[name] = name === 'vYear' ? '2' : 'Cost';
        return new Promise((_resolve, reject) => {
            failures.push(() => reject(new Error('Request aborted')));
        });
    };
    const move = runner.clickPrevious();
    await settle();
    app.answerSet = async () => {};
    tour.destroy();
    assert.equal(failures.length, 2);
    for (const fail of failures) fail();
    await move;
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
    assert.deepEqual(titles(), ['One', 'Two', 'destroyed']);
});

test('a tour started right after another one waits, and notes the values from before both', async () => {
    await start([step('First', [set('vYear', '1')])]);
    const held = hold(app, 'answerSet');
    runner.closeByUser();
    const second = start([step('Second', [set('vYear', '2')])], { tourId: 't2' });
    await settle();
    assert.deepEqual(titles(), ['First', 'destroyed']);
    app.answerSet = async () => {};
    held.release();
    await second;
    assert.equal(app.variables.vYear, '2');
    runner.closeByUser();
    await settle();
    assert.deepEqual(app.variables, UNTOUCHED);
});

test('a put-back with no answer is given up after 5 s, and holds up only a tour with actions', async () => {
    await start([step('First', [set('vYear', '1')])]);
    app.answerSet = () => new Promise(() => {});
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        runner.closeByUser();
        await start([step('No actions')], { tourId: 't2' });
        assert.equal(titles().at(-1), 'No actions');
        runner.closeByUser();

        app.answerSet = async () => {};
        const third = start([step('Third', [set('vYear', '3')])], { tourId: 't3' });
        await settle();
        assert.equal(titles().at(-1), 'destroyed');
        mock.timers.tick(5000);
        await third;
        assert.equal(titles().at(-1), 'Third');
        assert.match(runner.logger.warnings[0], /could not put back variable "vYear":.*5000 ms/);
    } finally {
        mock.timers.reset();
    }
});

test('Previous with no answer goes back after 5 s, and the end of the tour tries again', async () => {
    await start([step('One'), step('Two', [set('vYear', '2')])]);
    await runner.clickNext();
    // The engine never gets this one
    app.answerSet = () => {
        app.variables.vYear = '2';
        return new Promise(() => {});
    };
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const move = runner.clickPrevious();
        await settle();
        assert.equal(titles().at(-1), 'Two');
        mock.timers.tick(5000);
        await move;
        assert.equal(titles().at(-1), 'One');
        assert.equal(app.variables.vYear, '2');
        app.answerSet = async () => {};
        runner.closeByUser();
        await settle();
        assert.deepEqual(app.variables, UNTOUCHED);
    } finally {
        mock.timers.reset();
    }
});

// ---------------------------------------------------------------------------
// The log itself, which knows nothing about variables
// ---------------------------------------------------------------------------

test('the log puts back the oldest state of each thing, from a step on', async () => {
    const log = runner.createUndoLog('Test');
    const done = [];
    const change = (key, state) => ({ key, name: key, putBack: async () => done.push(state) });
    log.note(0, change('a', 'a before step 0'));
    log.note(2, change('a', 'a before step 2'));
    log.note(2, change('a', 'a during step 2'));
    log.note(2, change('b', 'b before step 2'));
    assert.equal(await log.putBack(1), true);
    assert.deepEqual(done.splice(0), ['a before step 2', 'b before step 2']);
    const first = log.putBack();
    const second = log.putBack();
    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    assert.deepEqual(done.splice(0), ['a before step 0']);
    await log.putBack();
    assert.deepEqual(done, []);
});

test('what the log could not put back is tried again, with the oldest state', async () => {
    const log = runner.createUndoLog('Test');
    const done = [];
    let broken = true;
    const change = (state) => ({
        key: 'a',
        name: 'thing a',
        putBack: () => {
            if (broken) throw new Error('not now');
            done.push(state);
        },
    });
    log.note(1, change('before step 1'));
    log.note(2, change('before step 2'));
    assert.equal(await log.putBack(2), false);
    assert.match(runner.logger.warnings[0], /^Test: could not put back thing a:.*not now/);
    broken = false;
    log.note(2, change('before step 2, again'));
    assert.equal(await log.putBack(2), true);
    assert.equal(await log.putBack(), true);
    assert.deepEqual(done, ['before step 2', 'before step 1']);
});

test('a change that is taken back is not undone, and the others of the same thing are', async () => {
    const log = runner.createUndoLog('Test');
    const done = [];
    const change = (key, state) => ({ key, name: key, putBack: async () => done.push(state) });
    const takeFirst = log.note(0, change('a', 'a before step 0'));
    const takeSecond = log.note(1, change('a', 'a before step 1'));
    log.note(1, change('a', 'a during step 1'));
    const takeOther = log.note(1, change('b', 'b before step 1'));
    takeOther();
    takeSecond();
    // Once more does no harm
    takeSecond();
    assert.equal(await log.putBack(1), true);
    assert.deepEqual(done.splice(0), ['a during step 1']);
    takeFirst();
    assert.equal(await log.putBack(), true);
    assert.deepEqual(done, []);
});

test('two changes that look the same are taken back one at a time', async () => {
    const log = runner.createUndoLog('Test');
    let undone = 0;
    const change = { key: 'a', name: 'a', putBack: async () => (undone += 1) };
    const takeFirst = log.note(0, change);
    const takeSecond = log.note(0, change);
    takeFirst();
    await log.putBack();
    assert.equal(undone, 1);
    log.note(0, change);
    takeSecond();
    await log.putBack();
    assert.equal(undone, 2);
});

test('a change can be taken back while it is being undone', async () => {
    const log = runner.createUndoLog('Test');
    let fail;
    const putBack = () => new Promise((_resolve, reject) => (fail = reject));
    const take = log.note(1, { key: 'a', name: 'thing a', putBack });
    const undoing = log.putBack(1);
    take();
    fail(new Error('not now'));
    assert.equal(await undoing, false);
    // Nothing is left for the end of the tour to try again
    fail = null;
    assert.equal(await log.putBack(), true);
    assert.equal(fail, null);
});
