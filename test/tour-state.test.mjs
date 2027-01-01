/**
 * Tests for the session variables a tour publishes its state in (#365): how
 * they are created, what a tour sets and when, and what happens when they
 * can't be used.
 *
 * They run the real tour-runner.js and tour-state.js, see
 * test/support/step-actions-harness.mjs. The fake app's session variables
 * answer as the Qlik engines the behaviour was measured on, see
 * test/support/session-variables.mjs.
 *
 * Run with `npm test`.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    fakeApp,
    hold,
    loadTourRunner,
    set,
    settle,
    step,
} from './support/step-actions-harness.mjs';
import { DEFAULT_NAMES, addSessionVariables } from './support/session-variables.mjs';

let runner;

before(async () => {
    runner = await loadTourRunner();
});

/** The fake app of the test that is running. */
let app;

/** What happened in the app, oldest first: creations, sets and layouts read. */
let log;

let apps = 0;

/**
 * Make a fake app with session variables, which writes to `log`. Each has an
 * ID of its own, because the module remembers objects by app ID.
 *
 * @returns {object} The app.
 */
function newApp() {
    const made = fakeApp();
    apps += 1;
    made.id = `app${apps}`;
    made.sets = { push: (entry) => log.push(entry) };
    addSessionVariables(made, (entry) => log.push(entry));
    // Nothing that is asked for right after a set is asked for after its answer
    made.answerState = settle;
    return made;
}

beforeEach(() => {
    runner.reset();
    runner.logger.warnings.length = 0;
    runner.logger.errors.length = 0;
    runner.elements.clear();
    runner.sheet.id = 'sheet1';
    log = [];
    app = newApp();
    runner.extensionState.app = app;
    runner.extensionState.tabContainerMapReady = null;
});

/** The setting, turned on. */
const ON = { publish: true, prefix: 'vOnboard' };

/**
 * Render an Onboard.qs object, as far as the setting goes.
 *
 * @param {object|null} [tourState] - The object's setting. On when left out.
 * @param {object} [options] - followTourState() options, and the object's ID.
 * @returns {() => void} Cleans up, as when the object is rendered again.
 */
const render = (tourState = ON, { objectId = 'obj1', ...options } = {}) =>
    runner.followTourState(app, { qInfo: { qId: objectId }, tourState }, options);

/**
 * Render an Onboard.qs object, and forget what creating the variables logged.
 *
 * @param {object} [tourState] - The object's setting.
 * @returns {Promise<void>} Resolves once the variables are there.
 */
async function renderAndSettle(tourState) {
    render(tourState);
    await settle();
    log.length = 0;
}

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
        { appId: app.id, sheetId: 'sheet1', objectId: 'obj1', ...options }
    );

/**
 * What an expression gets for the five variables.
 *
 * @param {string} [prefix] - What their names start with.
 * @returns {Array<string>} Name, ID, index, count and running.
 */
const published = (prefix = 'vOnboard') =>
    ['TourName', 'TourId', 'StepIndex', 'StepCount', 'TourRunning'].map((name) =>
        app.read(`${prefix}${name}`)
    );

const IDLE = ['', '', '0', '0', '0'];
const IDLE_SET = 'vOnboardState=0|0||';

/**
 * The titles shown so far, oldest first.
 *
 * @returns {string[]} Titles, and 'destroyed' for a tour that ended.
 */
const titles = () => runner.shown.map((entry) => entry.title ?? entry);

// ---------------------------------------------------------------------------
// Creating the variables
// ---------------------------------------------------------------------------

test('the variables are created idle when the object loads, the one they read first', async () => {
    render();
    await settle();
    assert.deepEqual(
        log,
        DEFAULT_NAMES.map((name) => `create ${name}`)
    );
    assert.deepEqual(published(), IDLE);
    for (const name of DEFAULT_NAMES) {
        const { properties } = app.session[name];
        assert.equal(properties.qInfo.qId, `onboard-qs-${name}`);
        assert.equal(properties.qIncludeInBookmark, false);
    }
});

for (const [name, setting] of Object.entries({
    'saved before the setting existed': null,
    'with the setting off': { publish: false, prefix: 'vOnboard' },
    'with something else than true': { publish: 'yes' },
})) {
    test(`an object ${name} asks nothing of the app, and its tour runs as before`, async () => {
        render(setting);
        await start([step('One'), step('Two', [set('vYear', '1')])]);
        await runner.clickNext();
        await runner.clickNext();
        await settle();
        assert.deepEqual(titles(), ['One', 'Two', 'destroyed']);
        assert.deepEqual(log, ['vYear=1', 'vYear=2025']);
        assert.deepEqual(app.calls, ['get vYear']);
    });
}

test('objects with the same prefix share the variables, also when they load at once', async () => {
    render(ON, { objectId: 'obj1' });
    render(ON, { objectId: 'obj2' });
    render(ON, { objectId: 'obj1' });
    await settle();
    assert.equal(log.length, 6);
});

test("a tour sets only its own object's variables", async () => {
    render(ON, { objectId: 'obj1' });
    render({ publish: true, prefix: 'vOther' }, { objectId: 'obj2' });
    render({ publish: false, prefix: 'vOther' }, { objectId: 'obj3' });
    await start([step('One')], {}, { objectId: 'obj2' });
    assert.deepEqual(published('vOther'), ['Demo', 't1', '1', '1', '1']);
    assert.deepEqual(published(), IDLE);

    runner.reset();
    log.length = 0;
    await start([step('One')], {}, { objectId: 'obj3' });
    assert.deepEqual(titles(), ['One']);
    assert.deepEqual(log, []);
});

test('a new connection to the same app gets its variables created again', async () => {
    render();
    await settle();
    const { id } = app;
    log.length = 0;
    app = Object.assign(newApp(), { id });
    render();
    await settle();
    assert.equal(log.length, 6);
});

test('while editing, the variables are created once the setting has been left alone', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let cleanUp = () => {};
    for (const prefix of ['vT', 'vTo', '1', 'vTour']) {
        cleanUp();
        cleanUp = render({ publish: true, prefix }, { editing: true });
        t.mock.timers.tick(runner.SETTLE_MS - 1);
        await settle();
    }
    assert.deepEqual(log, []);
    t.mock.timers.tick(1);
    await settle();
    assert.deepEqual(log[0], 'create vTourState');
    assert.equal(log.length, 6);
    assert.deepEqual(runner.logger.warnings, []);

    // Turned off again before that moment
    cleanUp = render({ publish: true, prefix: 'vNew' }, { editing: true });
    cleanUp();
    render({ publish: false, prefix: 'vNew' }, { editing: true });
    t.mock.timers.tick(runner.SETTLE_MS);
    await settle();
    assert.equal(log.length, 6);
});

/**
 * Hold the check of the names, which comes before anything is created.
 *
 * @returns {() => Promise<void>} Lets it go on, and resolves once what follows has been done.
 */
function holdNameCheck() {
    const { checkExpression } = app;
    let release;
    const held = new Promise((resolve) => (release = resolve));
    app.checkExpression = async (expression) => {
        await held;
        return checkExpression(expression);
    };
    return async () => {
        release();
        await settle();
    };
}

test('turned off while the names are being checked, nothing is created', async () => {
    const goOn = holdNameCheck();
    render();
    await settle();
    render({ publish: false, prefix: 'vOnboard' });
    await goOn();
    assert.deepEqual(log, []);
    assert.deepEqual(runner.logger.warnings, []);

    render();
    await settle();
    assert.equal(log.length, 6);
    await start([step('One')]);
    assert.deepEqual(published(), ['Demo', 't1', '1', '1', '1']);
});

test('turned off and on again while the names are being checked, they are created once', async () => {
    const goOn = holdNameCheck();
    render();
    render({ publish: false, prefix: 'vOnboard' });
    render();
    await goOn();
    assert.equal(log.length, 6);
});

test('an object that goes while the names are being checked gets no variables, until it is back', async () => {
    const goOn = holdNameCheck();
    const leave = render();
    leave();
    await goOn();
    assert.deepEqual(log, []);
    assert.deepEqual(runner.logger.warnings, []);
    render();
    await settle();
    assert.equal(log.length, 6);
});

test('while editing, a deleted object is forgotten too, also once its variables are being made', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const goOn = holdNameCheck();
    const leave = render(ON, { editing: true });
    t.mock.timers.tick(runner.SETTLE_MS);
    leave();
    await goOn();
    assert.deepEqual(log, []);
});

test('a late clean-up of an object does not forget that it was rendered again', async () => {
    const goOn = holdNameCheck();
    const leave = render();
    render();
    leave();
    await goOn();
    assert.equal(log.length, 6);
});

test('an object that goes takes no variables from another one, or from its own tour', async () => {
    const goOn = holdNameCheck();
    const leave = render();
    render(ON, { objectId: 'obj2' });
    leave();
    await goOn();
    assert.equal(log.length, 6);

    runner.reset();
    app = newApp();
    runner.extensionState.app = app;
    log.length = 0;
    const goOnAgain = holdNameCheck();
    const leaveAgain = render();
    const starting = start([step('One')]);
    await settle();
    leaveAgain();
    await goOnAgain();
    await starting;
    assert.deepEqual(published(), ['Demo', 't1', '1', '1', '1']);
});

test('a tour that starts while Sense makes its object anew still publishes', async () => {
    const leave = render();
    await settle();
    let lookedUp;
    runner.extensionState.tabContainerMapReady = new Promise((resolve) => (lookedUp = resolve));
    const starting = start([step('One'), step('Two')]);
    leave();
    lookedUp();
    await starting;
    assert.deepEqual(published(), ['Demo', 't1', '1', '2', '1']);
    render();
    await runner.clickNext();
    assert.deepEqual(published(), ['Demo', 't1', '2', '2', '1']);
});

test('a prefix changed while its names are being checked leaves nothing behind', async () => {
    const goOn = holdNameCheck();
    render({ publish: true, prefix: 'vOld' });
    render({ publish: true, prefix: 'vNew' });
    await goOn();
    assert.equal(log.length, 6);
    assert.ok(log.every((entry) => entry.startsWith('create vNew')));
});

test('turned off for one object, the variables are still created for another', async () => {
    const goOn = holdNameCheck();
    render();
    render(ON, { objectId: 'obj2' });
    render({ publish: false, prefix: 'vOnboard' });
    await goOn();
    assert.equal(log.length, 6);
});

for (const closed of [false, true]) {
    test(`a preview of an object that was never rendered ${closed ? 'creates nothing once it is closed' : 'gets its variables'}`, async () => {
        const goOn = holdNameCheck();
        const preview = runner.openTourState(app, 'tiny', ON);
        preview.ready();
        if (closed) preview.end();
        await goOn();
        assert.equal(log.length, closed ? 0 : 6);
    });
}

// ---------------------------------------------------------------------------
// Names the app uses, and variables that can't be created
// ---------------------------------------------------------------------------

for (const [name, take] of Object.entries({
    variable: (taken) => (app.variables[taken] = 'mine'),
    field: (taken) => app.fields.push(taken),
})) {
    test(`a name that is a ${name} of the app stops the publishing, not the tour`, async () => {
        take('vOnboardStepCount');
        render();
        render(ON, { objectId: 'obj2' });
        await start([step('One'), step('Two')]);
        await runner.clickNext();
        await runner.clickNext();
        await settle();
        assert.deepEqual(titles(), ['One', 'Two', 'destroyed']);
        assert.deepEqual(log, []);
        assert.deepEqual(app.session, {});
        assert.equal(runner.logger.warnings.length, 1);
        assert.match(runner.logger.warnings[0], /already uses the name "vOnboardStepCount"/);
    });
}

test('a user who may not create session variables gets each tour, and one warning', async () => {
    let asked = 0;
    app.createSessionVariable = async () => {
        asked += 1;
        throw Object.assign(new Error('Access denied'), { code: 5 });
    };
    render();
    await settle();
    // No use in trying again at once
    assert.equal(asked, 6);
    for (let i = 0; i < 2; i += 1) {
        await start([step('One', [set('vYear', '1')]), step('Two')]);
        await runner.clickNext();
        await runner.clickNext();
        await settle();
    }
    assert.deepEqual(titles(), ['One', 'Two', 'destroyed', 'One', 'Two', 'destroyed']);
    assert.deepEqual(log, ['vYear=1', 'vYear=2025', 'vYear=1', 'vYear=2025']);
    assert.deepEqual(
        runner.logger.warnings.filter((w) => !w.includes('Access denied')),
        []
    );
    assert.equal(runner.logger.warnings.length, 1);
});

test('variables that another tab creates at the same moment are used', async () => {
    const create = app.createSessionVariable;
    app.createSessionVariable = async (properties) => {
        await create(properties);
        return create(properties);
    };
    render();
    await start([step('One')]);
    assert.deepEqual(published(), ['Demo', 't1', '1', '1', '1']);
    assert.deepEqual(runner.logger.warnings, []);
});

test("a variable of ours that comes while its name is being checked is not taken for the app's", async () => {
    const { checkExpression, createSessionVariable } = app;
    const createInOtherTab = (qName, qDefinition) =>
        createSessionVariable({ qInfo: { qId: `onboard-qs-${qName}` }, qName, qDefinition });
    await createInOtherTab('vOnboardState', ['0', '0', '', ''].join('\u001f'));
    // It has been looked up by then, and wasn't there
    app.checkExpression = async (expression) => {
        const [, name] = expression.match(/^\[([^\]]+)\]$/) ?? [];
        if (name) await createInOtherTab(name, '=SubField(vOnboardState, Chr(31), 1)');
        return checkExpression(expression);
    };
    render();
    await start([step('One')]);
    assert.deepEqual(runner.logger.warnings, []);
    assert.deepEqual(log, [
        ...DEFAULT_NAMES.map((name) => `create ${name}`),
        'vOnboardState=1|1|t1|Demo',
    ]);
});

test('a call the engine drops while something is set is made once more', async () => {
    const { checkExpression } = app;
    let dropped = 0;
    app.checkExpression = async (expression) => {
        dropped += 1;
        if (dropped === 1) throw Object.assign(new Error('Request aborted'), { code: 15 });
        return checkExpression(expression);
    };
    render();
    await settle();
    assert.equal(log.length, 6);
    assert.deepEqual(runner.logger.warnings, []);
});

/**
 * Make the engine drop calls, as it does when something is set or selected
 * while it works on them.
 *
 * @param {string} method - The app's method.
 * @param {number} times - How many calls it drops for each variable.
 * @returns {() => void} Stops dropping them.
 */
function drop(method, times) {
    const original = app[method];
    const dropped = {};
    app[method] = async (asked) => {
        const name = asked.qName ?? asked;
        dropped[name] = (dropped[name] ?? 0) + 1;
        if (dropped[name] <= times) {
            throw Object.assign(new Error('Request aborted'), { code: 15 });
        }
        return original(asked);
    };
    return () => (app[method] = original);
}

for (const times of [1, 4]) {
    test(`a creation that the engine drops ${times} times is made after all`, async () => {
        drop('createSessionVariable', times);
        render();
        await start([step('One')]);
        assert.deepEqual(published(), ['Demo', 't1', '1', '1', '1']);
        assert.equal(log.filter((entry) => entry.startsWith('create')).length, 6);
        assert.deepEqual(runner.logger.warnings, []);
    });
}

test('an engine that drops every call is asked five times for each variable, not more', async () => {
    const calls = { createSessionVariable: 0, getVariableByName: 0 };
    for (const method of Object.keys(calls)) {
        app[method] = async () => {
            calls[method] += 1;
            throw Object.assign(new Error('Request aborted'), { code: 15 });
        };
    }
    render();
    await new Promise((resolve) => setTimeout(resolve, 600));
    await settle();
    assert.deepEqual(calls, { createSessionVariable: 30, getVariableByName: 30 });
    assert.equal(runner.logger.warnings.length, 1);
});

test('variables that another tab creates between two tries are used', async () => {
    const create = app.createSessionVariable;
    drop('createSessionVariable', 2);
    render();
    await settle();
    assert.deepEqual(log, []);
    for (const name of DEFAULT_NAMES) {
        const qDefinition = '=SubField(vOnboardState, Chr(31), 1)';
        await create({
            qInfo: { qId: `onboard-qs-${name}` },
            qName: name,
            qDefinition: name === 'vOnboardState' ? 'x' : qDefinition,
        });
    }
    await start([step('One')]);
    assert.equal(log.at(-1), 'vOnboardState=1|1|t1|Demo');
    assert.equal(log.length, 7);
    assert.deepEqual(runner.logger.warnings, []);
});

test('variables that could not be created are there for the next tour', async () => {
    const stopDropping = drop('createSessionVariable', Infinity);
    render();
    await start([step('One'), step('Two')]);
    await runner.clickNext();
    await runner.clickNext();
    assert.deepEqual(titles(), ['One', 'Two', 'destroyed']);
    assert.deepEqual(log, []);
    assert.equal(runner.logger.warnings.length, 1);
    assert.match(runner.logger.warnings[0], /not published in variables.*Request aborted/);

    stopDropping();
    await start([step('One'), step('Two')]);
    assert.deepEqual(published(), ['Demo', 't1', '1', '2', '1']);
    await runner.clickNext();
    await runner.clickNext();
    assert.deepEqual(published(), IDLE);
    assert.equal(runner.logger.warnings.length, 1);
});

test("a variable of ours is not taken for the app's when its lookup is dropped", async () => {
    await renderAndSettle();
    const { id, session } = app;
    app = Object.assign(newApp(), { id });
    Object.assign(app.session, session);
    runner.extensionState.app = app;
    log.length = 0;

    const stopDropping = drop('getVariableByName', Infinity);
    render();
    await start([step('One')]);
    await runner.clickNext();
    assert.deepEqual(log, []);
    assert.equal(runner.logger.warnings.length, 1);
    assert.doesNotMatch(runner.logger.warnings[0], /already uses the name/);

    stopDropping();
    drop('getVariableByName', 4);
    await start([step('One')]);
    assert.deepEqual(published(), ['Demo', 't1', '1', '1', '1']);
});

test("a lookup that fails for another reason does not make a variable of ours the app's", async () => {
    await renderAndSettle();
    const { id, session } = app;
    app = Object.assign(newApp(), { id });
    Object.assign(app.session, session);
    runner.extensionState.app = app;
    log.length = 0;

    const { getVariableByName } = app;
    app.getVariableByName = async () => {
        throw Object.assign(new Error('Access denied'), { code: 5 });
    };
    render();
    await start([step('One')]);
    await runner.clickNext();
    assert.deepEqual(log, []);
    assert.equal(runner.logger.warnings.length, 1);
    assert.doesNotMatch(runner.logger.warnings[0], /already uses the name/);

    app.getVariableByName = getVariableByName;
    await start([step('One')]);
    assert.deepEqual(published(), ['Demo', 't1', '1', '1', '1']);
});

for (const [name, error] of [
    ["the engine's code", { code: 2 }],
    ['a code of its own', { code: -99 }],
    ["Sense's own wrapper", { error: { code: -2 } }],
    ['no code', {}],
]) {
    test(`a client that says with ${name} that a variable is not there gets those that are missing`, async () => {
        await app.createSessionVariable({
            qInfo: { qId: 'onboard-qs-vOnboardState', qType: 'variable' },
            qName: 'vOnboardState',
            qDefinition: ['0', '0', '', ''].join('\u001f'),
        });
        const { getVariableByName } = app;
        app.getVariableByName = async (asked) => {
            if (asked in app.session) return getVariableByName(asked);
            throw Object.assign(new Error('Not there'), error);
        };
        render();
        await start([step('One')]);
        assert.deepEqual(published(), ['Demo', 't1', '1', '1', '1']);
        assert.deepEqual(runner.logger.warnings, []);
    });
}

test('variables that come at a later attempt do not get a step the tour has left', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const create = app.createSessionVariable;
    let refuse;
    app.createSessionVariable = () => new Promise((_resolve, reject) => (refuse = reject));
    render();
    const starting = start([step('One'), step('Two'), step('Three')]);
    await settle();
    t.mock.timers.tick(runner.READY_TIMEOUT_MS);
    await starting;
    refuse(Object.assign(new Error('Access denied'), { code: 5 }));
    await settle();
    await runner.clickNext();

    app.createSessionVariable = create;
    render(ON, { objectId: 'obj2' });
    await settle();
    assert.deepEqual(titles(), ['One', 'Two']);
    assert.deepEqual(published(), IDLE);
    await runner.clickNext();
    assert.deepEqual(published(), ['Demo', 't1', '3', '3', '1']);
});

// ---------------------------------------------------------------------------
// A page refresh in the middle of a tour
// ---------------------------------------------------------------------------

/**
 * Leave the app as a page refresh does: the variables are there, but the
 * extension starts again, with a new app object.
 *
 * @param {string} state - What the state variable holds, with `|` for the separator.
 * @returns {Promise<void>} Resolves once that is done.
 */
async function refreshPage(state) {
    await renderAndSettle();
    app.session.vOnboardState.value = state.replaceAll('|', '\u001f');
    const { id, session } = app;
    app = Object.assign(newApp(), { id });
    Object.assign(app.session, session);
    runner.extensionState.app = app;
    log.length = 0;
}

test('a state left by a refresh goes back to idle once the tabs have been looked up', async () => {
    await refreshPage('3|4|t1|Demo');
    let tabsKnown;
    runner.extensionState.tabContainerMapReady = new Promise((resolve) => (tabsKnown = resolve));
    render();
    await settle();
    assert.deepEqual(log, []);
    tabsKnown();
    await settle();
    assert.deepEqual(log, [IDLE_SET]);
    assert.deepEqual(published(), IDLE);

    render();
    render(ON, { objectId: 'obj2' });
    await settle();
    assert.equal(log.length, 1);
});

test('a state that is idle already is not set', async () => {
    await refreshPage('0|0||');
    render();
    await settle();
    assert.deepEqual(log, []);
});

test('a leftover is not cleared once something has published', async () => {
    await refreshPage('3|4|t1|Demo');
    let tabsKnown;
    runner.extensionState.tabContainerMapReady = new Promise((resolve) => (tabsKnown = resolve));
    render();
    await settle();
    runner.openTourState(app, 'obj1').publish({ index: 1, count: 2, id: 't2', name: 'New' });
    tabsKnown();
    await settle();
    assert.deepEqual(log, ['vOnboardState=1|2|t2|New']);
});

test("what Sense's Back button brings back is put right by the next tour", async () => {
    await renderAndSettle();
    await start([step('One'), step('Two')]);
    await runner.clickNext();
    await runner.clickNext();
    assert.deepEqual(published(), IDLE);
    app.back();
    assert.deepEqual(published(), ['Demo', 't1', '2', '2', '1']);
    await start([step('One'), step('Two')]);
    assert.deepEqual(published(), ['Demo', 't1', '1', '2', '1']);
    await runner.closeByUser();
    assert.deepEqual(published(), IDLE);
});

// ---------------------------------------------------------------------------
// What a tour publishes, and when
// ---------------------------------------------------------------------------

test('each step is published with one set, before its actions, and the end after the put-backs', async () => {
    await renderAndSettle();
    await start([step('One', [set('vYear', '1')]), step('Two', [set('vYear', '2')])]);
    await runner.clickNext();
    await runner.clickPrevious();
    await runner.clickNext();
    await runner.clickNext();
    await settle();
    assert.deepEqual(log, [
        'vOnboardState=1|2|t1|Demo',
        'vYear=1',
        'vOnboardState=2|2|t1|Demo',
        'vYear=2',
        // Previous undoes the step being left first
        'vYear=1',
        'vOnboardState=1|2|t1|Demo',
        'vOnboardState=2|2|t1|Demo',
        'vYear=2',
        'vYear=2025',
        IDLE_SET,
    ]);
});

test('the step index and count are those of the tour editor, whatever is hidden', async () => {
    await renderAndSettle();
    const hidden = { showCondition: '0' };
    await start([
        step('One', undefined, hidden),
        step('Two'),
        step('Three', undefined, hidden),
        step('Four'),
    ]);
    assert.deepEqual(published(), ['Demo', 't1', '2', '4', '1']);
    assert.equal(runner.shown[0].progress, '1 of 2');
    await runner.clickNext();
    assert.deepEqual(published(), ['Demo', 't1', '4', '4', '1']);
});

test('the control character between the parts is taken out of names', async () => {
    await renderAndSettle();
    await start([step('One')], { tourName: 'A\u001fB', tourId: 't\u001f1' });
    assert.deepEqual(published(), ['AB', 't1', '1', '1', '1']);
});

/** The ways a tour that is on screen ends. */
const ENDINGS = {
    Done: () => runner.clickNext(),
    'the close button': () => runner.closeByUser(),
    'closing it while the step is still being animated': () => runner.closeByUser({ early: true }),
    'leaving the sheet': () => {
        runner.sheet.id = 'sheet2';
        runner.closeTourForSheet('sheet1');
    },
    'a step preview that opens': () => runner.openPreview(() => {})(),
};

for (const [name, end] of Object.entries(ENDINGS)) {
    test(`${name} ends the publishing, also for a tour that keeps its changes`, async () => {
        await renderAndSettle();
        await start([step('One', [set('vYear', '1')])], { whenTourEnds: 'keep' });
        await end();
        await settle();
        assert.deepEqual(published(), IDLE);
        assert.equal(app.variables.vYear, '1');
        assert.equal(log.filter((entry) => entry === IDLE_SET).length, 1);
    });
}

test('a tour that driver.js fails to show leaves the state idle', async () => {
    await renderAndSettle();
    runner.failNextDrive(new Error('no'));
    assert.equal(await start([step('One')]), null);
    assert.deepEqual(log, ['vOnboardState=1|1|t1|Demo', IDLE_SET]);
});

test('a start given up while its actions run puts back and goes back to idle', async () => {
    await renderAndSettle();
    const sets = hold(app, 'getVariableByName');
    const starting = start([step('One', [set('vYear', '1'), set('vOther', 'on')])]);
    await sets.called;
    sets.release();
    await settle();
    runner.sheet.id = 'sheet2';
    runner.closeTourForSheet('sheet1');
    sets.release();
    assert.equal(await starting, null);
    await settle();
    assert.deepEqual(log, ['vOnboardState=1|1|t1|Demo', 'vYear=1', 'vYear=2025', IDLE_SET]);
});

test('no second tour starts while a first step without actions is published', async () => {
    const creating = hold(app, 'createSessionVariable');
    render();
    const first = start([step('One')]);
    await creating.called;
    assert.equal(await start([step('Other')], { tourId: 't2' }), null);
    creating.release();
    assert.ok(await first);
    assert.deepEqual(titles(), ['One']);
    assert.deepEqual(published(), ['Demo', 't1', '1', '1', '1']);
});

test('an old end never clears what something newer has published', async () => {
    await renderAndSettle();
    const older = runner.openTourState(app, 'obj1');
    const newer = runner.openTourState(app, 'obj1');
    const neverShown = runner.openTourState(app, 'obj1');
    older.publish({ index: 1, count: 1, id: 'a', name: 'A' });
    newer.publish({ index: 2, count: 3, id: 'b', name: 'B' });
    older.end();
    neverShown.end();
    assert.deepEqual(published(), ['B', 'b', '2', '3', '1']);
    newer.end();
    newer.end();
    assert.deepEqual(published(), IDLE);
    assert.equal(log.filter((entry) => entry === IDLE_SET).length, 1);
});

// ---------------------------------------------------------------------------
// Variables that come late
// ---------------------------------------------------------------------------

test('a tour waits for the variables, so its first step is right from the start', async () => {
    const creating = hold(app, 'createSessionVariable');
    render();
    const starting = start([step('One', [set('vYear', '1')])]);
    await creating.called;
    await settle();
    assert.deepEqual(titles(), []);
    creating.release();
    await starting;
    assert.deepEqual(log.slice(-2), ['vOnboardState=1|1|t1|Demo', 'vYear=1']);
    assert.deepEqual(titles(), ['One']);
});

test('after 5 seconds a tour goes on, and what it shows is published when they come', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const creating = hold(app, 'createSessionVariable');
    render();
    const starting = start([step('One'), step('Two')]);
    await creating.called;
    await settle();
    t.mock.timers.tick(runner.READY_TIMEOUT_MS);
    await starting;
    assert.deepEqual(titles(), ['One']);
    // The next step doesn't wait again
    await runner.clickNext();
    assert.deepEqual(titles(), ['One', 'Two']);
    creating.release();
    await settle();
    assert.deepEqual(log.slice(6), ['vOnboardState=2|2|t1|Demo']);
});

test('variables that come once the tour has ended stay as they were created', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const creating = hold(app, 'createSessionVariable');
    render();
    const starting = start([step('One')]);
    await creating.called;
    await settle();
    t.mock.timers.tick(runner.READY_TIMEOUT_MS);
    await starting;
    await runner.clickNext();
    creating.release();
    await settle();
    assert.equal(log.length, 6);
    assert.deepEqual(published(), IDLE);
});

// ---------------------------------------------------------------------------
// Expressions that use the state
// ---------------------------------------------------------------------------

/**
 * Start a tour that updates its expressions at each step, with a title that
 * is worked out from the state when the layout is read.
 *
 * @returns {Promise<{layout: () => object, tour: object}>} Gives the object's layout, and the tour.
 */
async function startFollowing() {
    const tour = () => ({
        tourId: 't1',
        tourName: 'Demo',
        reevaluateEachStep: true,
        steps: ['One', 'Two', 'Three'].map((name) =>
            step(`${name} of ${app.read('vOnboardStepIndex')}`)
        ),
    });
    const layout = () => ({ qInfo: { qId: 'obj1' }, tours: [tour()] });
    const getLayout = async () => app.clientLayout('obj1', layout);
    await getLayout();
    await runner.runTour(tour(), {
        appId: app.id,
        sheetId: 'sheet1',
        objectId: 'obj1',
        getLayout,
    });
    return { layout };
}

test('a step whose text uses the state is right at once, with one set per step', async () => {
    await renderAndSettle();
    await startFollowing();
    await runner.clickNext();
    await runner.clickPrevious();
    assert.deepEqual(titles(), ['One of 1', 'Two of 2', 'One of 1']);
    assert.equal(log.length, 3);
});

test('a new layout changes the text, but never publishes anything', async () => {
    await renderAndSettle();
    const { layout } = await startFollowing();
    app.session.vOnboardState.value = ['7', '3', 't1', 'Demo'].join('\u001f');
    runner.refreshRunningTour(layout());
    await settle();
    assert.deepEqual(titles(), ['One of 1', 'One of 7']);
    assert.equal(log.length, 1);
});

/** A step whose target is a chart. */
const chartStep = {
    selectorType: 'object',
    targetObjectId: 'chart1',
    popoverTitle: 'Chart',
    waitForRedraw: true,
};

for (const [name, setting, asked] of [
    ['published', ON, 1],
    ['not published', null, 0],
]) {
    test(`a step without actions waits for its chart to redraw if the tour is ${name}`, async () => {
        let layouts = 0;
        app.getObject = async () => ({ getLayout: async () => (layouts += 1) });
        await renderAndSettle(setting);
        await start([step('One'), chartStep]);
        await runner.clickNext();
        assert.deepEqual(titles(), ['One', 'Chart']);
        assert.equal(layouts, asked);
    });
}

/**
 * Put a chart in the app whose layout says which step it was calculated for.
 *
 * @returns {string[]} Gets the step index of each layout that is asked for.
 */
function addChart() {
    const read = () => app.read('vOnboardStepIndex');
    app.clientLayout('chart1', read);
    const calculated = [];
    app.getObject = async (id) => ({
        getLayout: async () => calculated.push(app.clientLayout(id, read)),
    });
    return calculated;
}

test('a chart that is waited for has been calculated for the step, in a tour and in a preview', async () => {
    await renderAndSettle();
    const calculated = addChart();
    await start([step('One'), chartStep]);
    await runner.clickNext();
    assert.deepEqual(calculated, ['2']);
    await runner.clickNext();
    await settle();

    calculated.length = 0;
    const tourState = runner.openTourState(app, 'obj1');
    await runner.prepareStepPreview(chartStep, {
        app,
        platformType: 'client-managed',
        isWanted: () => true,
        label: 'Preview',
        note: () => {},
        tourState,
        readPosition: async () => ({ index: 5, count: 9, id: 't1', name: 'Demo' }),
    });
    assert.deepEqual(calculated, ['5']);
});

test('a preview that is closed while the name is evaluated publishes nothing', async () => {
    await renderAndSettle();
    const tourState = runner.openTourState(app, 'obj1');
    let wanted = true;
    await runner.prepareStepPreview(step('One', [set('vYear', '1')]), {
        app,
        platformType: 'client-managed',
        isWanted: () => wanted,
        label: 'Preview',
        note: () => {},
        tourState,
        readPosition: async () => {
            wanted = false;
            tourState.end();
            return { index: 1, count: 1, id: 't1', name: 'Demo' };
        },
    });
    await settle();
    assert.deepEqual(published(), IDLE);
    assert.equal(app.variables.vYear, '2025');
});

test('the actions of a step do not wait for the answer to its state', async () => {
    await renderAndSettle();
    await start([step('One'), step('Two', [set('vYear', '1')])]);
    const answering = hold(app, 'answerState');
    log.length = 0;
    const moving = runner.clickNext();
    await answering.called;
    await settle();
    assert.deepEqual(log, ['vOnboardState=2|2|t1|Demo', 'vYear=1']);
    assert.deepEqual(titles(), ['One']);
    answering.release();
    await moving;
    assert.deepEqual(titles(), ['One', 'Two']);
});

test('a state that the engine refuses to set does not stop the tour', async () => {
    await renderAndSettle();
    app.answerState = async () => {
        throw new Error('Access denied');
    };
    await start([step('One'), step('Two')]);
    await runner.clickNext();
    await runner.clickNext();
    await settle();
    assert.deepEqual(titles(), ['One', 'Two', 'destroyed']);
    assert.deepEqual(
        runner.logger.warnings.map((warning) => warning.split(':')[0]),
        Array(3).fill('Could not set the tour state variable "vOnboardState"')
    );
});

test('a state that is never answered holds a step up for 5 seconds', async (t) => {
    await renderAndSettle();
    await start([step('One'), step('Two')]);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    app.answerState = () => new Promise(() => {});
    const moving = runner.clickNext();
    await settle();
    t.mock.timers.tick(4999);
    await settle();
    assert.deepEqual(titles(), ['One']);
    t.mock.timers.tick(1);
    await moving;
    assert.deepEqual(titles(), ['One', 'Two']);
    assert.equal(runner.logger.warnings.length, 1);
    assert.match(runner.logger.warnings[0], /goes on/);
});

for (const [name, steps] of [
    ['at its first step', [chartStep]],
    ['on the way to the next step', [step('One'), chartStep]],
]) {
    test(`a tour closed while its state is being set asks for no layout, ${name}`, async () => {
        await renderAndSettle();
        const asked = addChart();
        const tour = { tourId: 't1', tourName: 'Demo', steps, reevaluateEachStep: true };
        const getLayout = async () => {
            asked.push('tour');
            return { tours: [tour] };
        };
        const begin = () => start(steps, { reevaluateEachStep: true }, { getLayout });
        if (steps.length > 1) await begin();
        const answering = hold(app, 'answerState');
        const moving = steps.length > 1 ? runner.clickNext() : begin();
        await answering.called;
        await settle();
        asked.length = 0;
        runner.closeTourForSheet('sheet1');
        answering.release();
        await moving;
        await settle();
        // The set that goes back to idle
        answering.release();
        await settle();
        assert.deepEqual(asked, []);
        assert.deepEqual(titles(), steps.length > 1 ? ['One', 'destroyed'] : []);
        assert.deepEqual(published(), IDLE);
    });
}

// ---------------------------------------------------------------------------
// The setting
// ---------------------------------------------------------------------------

test('a prefix that is not valid publishes nothing, says why, and is reported once', async () => {
    for (const prefix of ['v Tour', 'v-', '2x', "v'", '=vX', 'v.x', 'x'.repeat(51)]) {
        runner.logger.warnings.length = 0;
        render({ publish: true, prefix });
        render({ publish: true, prefix });
        await settle();
        assert.equal(runner.logger.warnings.length, 1, prefix);
        assert.equal(runner.publishesTourState(app, 'obj1', { publish: true, prefix }), false);
        assert.match(runner.describeTourState({ prefix }), /^Nothing is published\. The prefix /);
        assert.ok(!runner.describeTourState({ prefix }).includes(prefix));
    }
    await start([step('One')]);
    assert.deepEqual(titles(), ['One']);
    assert.deepEqual(log, []);
});

test('an empty prefix is the default one, and letters of any language are allowed', () => {
    const names = (prefix) => runner.describeTourState({ prefix }).match(/: (\S+),/)[1];
    for (const empty of ['', '  ', undefined, null]) assert.equal(names(empty), 'vOnboardTourName');
    for (const prefix of ['vRundtur', 'vÅäö', '_v1', 'яТур', '中文', 'v'.repeat(50)]) {
        assert.equal(names(prefix), `${prefix}TourName`);
    }
    assert.equal(
        runner.describeTourState({ prefix: ' vX ' }),
        'Use these in expressions: vXTourName, vXTourId, vXStepIndex, vXStepCount, vXTourRunning.'
    );
});

test('the property panel shows the prefix and the names once the switch is on', () => {
    const { items } = runner.tourStateSection();
    assert.equal(items.publish.ref, 'tourState.publish');
    assert.equal(items.publish.defaultValue, false);
    assert.equal(items.prefix.ref, 'tourState.prefix');
    assert.equal(items.prefix.expression, undefined);
    for (const item of [items.prefix, items.variables]) {
        assert.equal(item.show({}), false);
        assert.equal(item.show({ tourState: { publish: false } }), false);
        assert.equal(item.show({ tourState: ON }), true);
    }
    assert.match(items.variables.label({ tourState: ON }), /vOnboardStepIndex/);
});

test('a new object has the setting off, with the default prefix', () => {
    assert.deepEqual(runner.initialProperties({}).tourState, {
        publish: false,
        prefix: 'vOnboard',
    });
});

test('an object that was never rendered goes by its own setting', () => {
    assert.equal(runner.publishesTourState(app, 'tiny', ON), true);
    assert.equal(runner.publishesTourState(app, 'tiny', undefined), false);
    assert.equal(runner.publishesTourState(app, undefined, ON), false);
    assert.equal(runner.openTourState(null, 'tiny', ON), null);
});

test('after a new connection, an object not yet rendered again goes by its own setting', async () => {
    await renderAndSettle();
    const old = app;
    app = Object.assign(newApp(), { id: old.id });
    assert.equal(runner.publishesTourState(app, 'obj1', { publish: false }), false);

    const preview = runner.openTourState(app, 'obj1', ON);
    await preview.ready();
    preview.publish({ index: 1, count: 1, id: 't1', name: 'Demo' });
    await preview.answered();
    assert.deepEqual(published(), ['Demo', 't1', '1', '1', '1']);
    assert.equal(old.read('vOnboardTourRunning'), '0');
});
