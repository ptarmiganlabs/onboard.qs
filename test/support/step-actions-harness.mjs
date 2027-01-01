/**
 * What the tests of step actions share (#363, #364, #366): the real tour runner,
 * bundled with esbuild and the stand-ins test/tour-runner.test.mjs uses, and
 * a fake Qlik app that records what is done to its variables.
 */
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const tourDir = path.join(root, 'src', 'tour');
const stubsPath = path.join(here, 'stubs.js');
const fakeDriverPath = path.join(here, 'fake-driver.js');
const stubbedImports = [
    '../util/logger',
    '../util/markdown',
    '../platform/index',
    './tour-storage',
    '../util/tab-switcher',
];

/**
 * Bundle the tour runner and what goes with it.
 *
 * @returns {Promise<object>} Its exports, and those of the stand-ins.
 */
export async function loadTourRunner() {
    const outfile = path.join(
        await mkdtemp(path.join(os.tmpdir(), 'onboard-qs-test-')),
        'step-actions.mjs'
    );
    await esbuild.build({
        stdin: {
            contents: [
                `export { runTour, refreshRunningTour, closeTourForSheet } from ${JSON.stringify(path.join(tourDir, 'tour-runner.js'))};`,
                `export { handleAutoStart, endAutoStartVisit } from ${JSON.stringify(path.join(tourDir, 'tour-helpers.js'))};`,
                `export * from ${JSON.stringify(path.join(tourDir, 'step-actions.js'))};`,
                `export { waitForRedraw } from ${JSON.stringify(path.join(tourDir, 'wait-for-redraw.js'))};`,
                `export * from ${JSON.stringify(path.join(tourDir, 'app-lists.js'))};`,
                `export * from ${JSON.stringify(path.join(tourDir, 'engine-calls.js'))};`,
                `export * from ${JSON.stringify(path.join(tourDir, 'selections.js'))};`,
                `export { extensionState } from ${JSON.stringify(path.join(root, 'src', 'util', 'extension-state.js'))};`,
                `export * from ${JSON.stringify(fakeDriverPath)};`,
                `export { createUndoLog, putBacksDone } from ${JSON.stringify(path.join(tourDir, 'undo-log.js'))};`,
                `export * from ${JSON.stringify(path.join(tourDir, 'when-tour-ends.js'))};`,
                `export * from ${JSON.stringify(path.join(tourDir, 'tour-state.js'))};`,
                `export { openPreview } from ${JSON.stringify(path.join(tourDir, 'tour-runner.js'))};`,
                `export { prepareStepPreview } from ${JSON.stringify(path.join(tourDir, 'step-preview.js'))};`,
                `export { tourStateSection } from ${JSON.stringify(path.join(root, 'src', 'ext', 'tour-state-section.js'))};`,
                `export { default as initialProperties } from ${JSON.stringify(path.join(root, 'src', 'object-properties.js'))};`,
                `export { default as logger, seen, sheet, elements } from ${JSON.stringify(stubsPath)};`,
            ].join('\n'),
            resolveDir: root,
        },
        bundle: true,
        format: 'esm',
        platform: 'node',
        outfile,
        logLevel: 'silent',
        plugins: [
            {
                name: 'stubs',
                setup(build) {
                    build.onResolve({ filter: /^driver\.js$/ }, () => ({ path: fakeDriverPath }));
                    build.onResolve({ filter: /^\.\.?\// }, (args) =>
                        path.dirname(args.importer) === tourDir &&
                        stubbedImports.includes(args.path)
                            ? { path: stubsPath }
                            : undefined
                    );
                },
            },
        ],
    });
    return import(pathToFileURL(outfile).href);
}

/**
 * A Qlik app with a few variables, which logs every change to them.
 *
 * `calls` holds what was asked of it and `sets` what was set, as `vName=text`.
 * `formulas` gives what evaluate() returns, and `invalid` the formulas that
 * can't be parsed. `unknown` gives, by formula, where it names a field the app
 * doesn't have. A test replaces a method to make it fail or never answer.
 *
 * Variables behave as measured on Qlik engines 12.2759 and 12.2941 (#364):
 * getProperties() keeps the definition whatever is set, getRawContent() gives
 * what is in use, but nothing after setNumValue(), and only the layout has
 * the number of a value set as a text and a number.
 *
 * As in the Sense client, a variable has one layout object. Asking for the
 * layout again updates that object, also for whoever still holds it.
 *
 * @returns {object} The app.
 */
export function fakeApp() {
    const layouts = {};
    const fake = {
        id: 'app1',
        calls: [],
        sets: [],
        variables: { vMeasure: 'Sales', vYear: '2025', vOther: '' },
        duals: {},
        readRaw: async (name) => fake.duals[name]?.raw ?? fake.variables[name],
        answerSet: async () => {},
        formulas: {},
        invalid: [],
        unknown: {},
        checkExpression: async (formula) => {
            fake.calls.push(`check ${formula}`);
            return {
                qErrorMsg: fake.invalid.includes(formula) ? 'Error in expression' : '',
                qBadFieldNames: fake.unknown[formula] ?? [],
                qDangerousFieldNames: [],
            };
        },
        evaluate: async (formula) => {
            fake.calls.push(`evaluate ${formula}`);
            return fake.formulas[formula] ?? '-';
        },
        getVariableByName: async (name) => {
            fake.calls.push(`get ${name}`);
            if (!Object.hasOwn(fake.variables, name)) {
                // enigma.js's own code for an object that isn't there
                throw Object.assign(new Error('Object not found'), { code: -2 });
            }
            const definition = fake.variables[name];
            const setTo = (text, dual) => {
                fake.variables[name] = text;
                if (dual) fake.duals[name] = dual;
                else delete fake.duals[name];
                fake.sets.push(`${name}=${text}`);
                // The engine has done it; its answer can still take a while
                return fake.answerSet(name, text);
            };
            return {
                getProperties: async () => ({ qName: name, qDefinition: definition }),
                getRawContent: () => fake.readRaw(name),
                getLayout: async () => {
                    const raw = fake.variables[name];
                    const text = raw.startsWith('=') ? (fake.formulas[raw.slice(1)] ?? '-') : raw;
                    const number = text === '' ? NaN : Number(text);
                    const layout = (layouts[name] ??= {});
                    delete layout.qText;
                    return Object.assign(layout, {
                        ...(text === '' ? {} : { qText: text }),
                        qNum: Number.isNaN(number) ? 'NaN' : number,
                        ...(fake.duals[name] ? { qNum: fake.duals[name].num } : {}),
                    });
                },
                setStringValue: (text) => setTo(text),
                setNumValue: (num) => setTo(String(num), { raw: '', num }),
                setDualValue: (text, num) => setTo(text, { raw: text, num }),
            };
        },
    };
    return fake;
}

/**
 * An action that sets a variable.
 *
 * @param {string} variable - Variable name.
 * @param {string|number} value - Value or formula.
 * @returns {object} The action.
 */
export const set = (variable, value) => ({ type: 'setVariable', variable, value });

/**
 * A standalone step.
 *
 * @param {string} popoverTitle - Its title.
 * @param {unknown} [actions] - Its actions; left out when undefined.
 * @param {object} [settings] - More settings.
 * @returns {object} The step.
 */
export const step = (popoverTitle, actions, settings = {}) => ({
    selectorType: 'none',
    popoverTitle,
    ...(actions === undefined ? {} : { actions }),
    ...settings,
});

/**
 * Make one method of an object wait until it is released.
 *
 * @param {object} target - The object.
 * @param {string} method - Name of the method.
 * @returns {{release: () => void, called: Promise<void>}} Lets the waiting calls go on, and
 *   resolves once there is one.
 */
export function hold(target, method) {
    const original = target[method];
    const waiting = [];
    let reached;
    const called = new Promise((resolve) => {
        reached = resolve;
    });
    target[method] = async (...args) => {
        const turn = new Promise((resolve) => waiting.push(resolve));
        reached();
        await turn;
        return original(...args);
    };
    return { release: () => waiting.splice(0).forEach((resolve) => resolve()), called };
}

/**
 * Let everything that can go on without a timer do so.
 *
 * @returns {Promise<void>} Resolves in a later turn of the event loop.
 */
export const settle = () => new Promise((resolve) => setImmediate(resolve));
