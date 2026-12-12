/**
 * Tests for giving tours added in the property panel a tourId (#385): only
 * the ids are patched in, so formulas on every tour and step stay formulas;
 * each tour gets an id once a session, so Sense's Undo isn't undone again;
 * a linked copy of a master item is left alone (#375); and the object saves
 * them only in edit mode.
 *
 * Run with `npm test`.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const fakeDriverPath = path.join(here, 'support', 'fake-driver.js');
const purifyStubPath = path.join(here, 'support', 'dompurify-stub.js');

let ensureUniqueTourIds;
let idsForCopy;
let supernova;

before(async () => {
    const outfile = path.join(
        await mkdtemp(path.join(os.tmpdir(), 'onboard-qs-test-')),
        'tour-ids.mjs'
    );
    await esbuild.build({
        entryPoints: [path.join(root, 'src', 'util', 'tour-ids.js')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        outfile,
        logLevel: 'silent',
    });
    ({ ensureUniqueTourIds, idsForCopy } = await import(pathToFileURL(outfile).href));

    // The real src/index.js, with nebula's hooks reading what a test puts in
    // globalThis.__hooks
    const indexOut = path.join(path.dirname(outfile), 'index.mjs');
    await esbuild.build({
        entryPoints: [path.join(root, 'src', 'index.js')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        outfile: indexOut,
        logLevel: 'silent',
        loader: { '.css': 'text' },
        define: {
            __BUILD_TYPE__: '"test"',
            __PACKAGE_VERSION__: '"0.0.0"',
            __BUILD_DATE__: '"2026-12-12"',
        },
        plugins: [
            {
                name: 'stubs',
                setup(build) {
                    build.onResolve({ filter: /^@nebula\.js\/stardust$/ }, () => ({
                        path: 'stardust',
                        namespace: 'stub',
                    }));
                    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
                        contents: [
                            'const h = () => globalThis.__hooks;',
                            'export const useLayout = () => h().layout;',
                            'export const useModel = () => h().model;',
                            'export const useOptions = () => h().options;',
                            'export const useElement = () => undefined;',
                            'export const useApp = () => h().app ?? {};',
                            'export const useRef = (value) => ({ current: value });',
                            'export const useState = (value) => [value, () => {}];',
                            'export const useEffect = (fn, deps) => h().effects.push({ fn, deps });',
                        ].join('\n'),
                        loader: 'js',
                    }));
                    build.onResolve({ filter: /^driver\.js$/ }, () => ({ path: fakeDriverPath }));
                    build.onResolve({ filter: /^dompurify$/ }, () => ({ path: purifyStubPath }));
                },
            },
        ],
    });
    ({ default: supernova } = await import(pathToFileURL(indexOut).href));
});

/**
 * A formula, as Sense stores one in the properties.
 *
 * @param {string} expr - The formula, with its '='.
 * @returns {object} The stored value.
 */
const formula = (expr) => ({ qStringExpression: { qExpr: expr } });

/**
 * A fake model that records what it is asked, and applies the patches it is
 * given to the properties it holds.
 *
 * @param {object} props - The properties it holds.
 * @returns {object} The model, with `reads`, `patches` and `stored`.
 */
function fakeModel(props) {
    const model = {
        reads: 0,
        applied: 0,
        patches: [],
        stored: structuredClone(props),
        getProperties: async () => {
            model.reads += 1;
            return structuredClone(model.stored);
        },
        applyPatches: async (patches, soft) => {
            assert.equal(soft, false);
            model.patches.push(...patches);
            for (const { qOp, qPath, qValue } of patches) {
                const parts = qPath.split('/').slice(1);
                const key = parts.pop();
                const target = parts.reduce((node, part) => node[part], model.stored);
                // add for a missing value, replace for one that is there
                assert.equal(qOp, target[key] ? 'replace' : 'add', qPath);
                target[key] = JSON.parse(qValue);
            }
            model.applied += 1;
        },
        setProperties: async () => assert.fail('the whole properties are written back'),
    };
    return model;
}

/**
 * An object with a tour and steps written as formulas, and a tour added in
 * the property panel, without a tourId: as stored, and as Sense lays it out.
 *
 * @returns {{props: object, layout: object}} The properties and the layout.
 */
function objectWithNewTour() {
    const props = {
        qInfo: { qId: 'obj1', qType: 'onboard-qs' },
        tourIdsObjectId: 'obj1',
        widget: { buttonText: formula("='Start ' & 1") },
        tours: [
            {
                tourId: 'kept',
                tourName: formula("='Formula tour ' & (1+1)"),
                nextBtnText: formula("='Next ' & (2+2)"),
                showCondition: formula('=1'),
                steps: [
                    {
                        popoverTitle: formula("='Sales: ' & Sum(Sales)"),
                        popoverDescription: 'Plain text',
                    },
                ],
            },
            { tourName: 'New Tour', nextBtnText: 'Next', steps: [] },
        ],
    };
    const layout = {
        qInfo: { qId: 'obj1', qType: 'onboard-qs' },
        tourIdsObjectId: 'obj1',
        widget: { buttonText: 'Start 1' },
        tours: [
            {
                tourId: 'kept',
                tourName: 'Formula tour 2',
                nextBtnText: 'Next 4',
                showCondition: '1',
                steps: [{ popoverTitle: 'Sales: 1000', popoverDescription: 'Plain text' }],
            },
            { tourName: 'New Tour', nextBtnText: 'Next', steps: [] },
        ],
    };
    return { props, layout };
}

test('a tour without a tourId gets one, and every formula stays a formula (#385)', async () => {
    const { props, layout } = objectWithNewTour();
    const model = fakeModel(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given: new Set() }), 'saved');
    // Only the new tour's id is written
    assert.deepEqual(
        model.patches.map((p) => p.qPath),
        ['/tours/1/tourId']
    );
    const { tourId, ...rest } = model.stored.tours[1];
    assert.match(tourId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(rest, props.tours[1]);
    assert.deepEqual(model.stored.tours[0], props.tours[0]);
    assert.deepEqual(model.stored.widget, props.widget);
});

test('a tour gets an id once a session, so an Undo of it stays undone', async () => {
    const { props, layout } = objectWithNewTour();
    const given = new Set();
    const model = fakeModel(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given }), 'saved');
    // Sense's Undo takes the id back off
    model.stored = structuredClone(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given }), 'none');
    assert.equal(model.patches.length, 1);
    // A tour added later still gets one
    model.stored.tours.push({ tourName: 'Another', steps: [] });
    layout.tours.push({ tourName: 'Another', steps: [] });
    assert.equal(await ensureUniqueTourIds(model, layout, { given }), 'saved');
    assert.deepEqual(
        model.patches.map((p) => p.qPath),
        ['/tours/1/tourId', '/tours/1/tourId', '/tours/2/tourId']
    );
});

test('nothing is read or written when every tour has a tourId', async () => {
    const { props, layout } = objectWithNewTour();
    layout.tours[1].tourId = 'old';
    const model = fakeModel(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given: new Set() }), 'none');
    assert.equal(await ensureUniqueTourIds(model, { tours: [] }, { given: new Set() }), 'none');
    assert.equal(await ensureUniqueTourIds(model, {}, { given: new Set() }), 'none');
    assert.equal(model.reads, 0);
    assert.equal(model.patches.length, 0);
});

test('nothing is written when the stored tours already have their ids', async () => {
    // Another copy of the object on the page may have saved them first
    const { props, layout } = objectWithNewTour();
    props.tours[1].tourId = 'saved-elsewhere';
    const model = fakeModel(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given: new Set() }), 'none');
    assert.equal(model.patches.length, 0);
});

test('a linked copy of a master item is left alone, wherever the link shows (#375)', async () => {
    const inLayout = objectWithNewTour();
    inLayout.layout.qExtendsId = 'master1';
    const modelA = fakeModel(inLayout.props);
    assert.equal(
        await ensureUniqueTourIds(modelA, inLayout.layout, { given: new Set() }),
        'linked'
    );
    assert.equal(modelA.reads, 0);
    assert.equal(modelA.patches.length, 0);

    const inProps = objectWithNewTour();
    inProps.props.qExtendsId = 'master1';
    const modelB = fakeModel(inProps.props);
    assert.equal(await ensureUniqueTourIds(modelB, inProps.layout, { given: new Set() }), 'linked');
    assert.equal(modelB.patches.length, 0);
});

/**
 * An object whose third tour is a copy, made with the property panel's
 * Duplicate, of its second, so it has the second's tourId (#387).
 *
 * @returns {{ props: object, layout: object }} Stored properties and the layout Sense evaluated.
 */
function objectWithDuplicatedTour() {
    const tour = (tourId, name, cId) => ({
        tourId,
        cId,
        tourName: name,
        tourVersion: 1,
        steps: [{ popoverTitle: { qStringExpression: { qExpr: "='Step ' & 1" } } }],
    });
    const props = {
        qInfo: { qId: 'obj2', qType: 'onboard-qs' },
        tourIdsObjectId: 'obj2',
        tours: [
            tour('first', 'Welcome', 'c1'),
            tour('second', 'Sales', 'c2'),
            tour('second', 'Sales', 'c3'),
        ],
    };
    const layout = {
        qInfo: { qId: 'obj2', qType: 'onboard-qs' },
        tourIdsObjectId: 'obj2',
        tours: props.tours.map((t) => ({ ...t, steps: [{ popoverTitle: 'Step 1' }] })),
    };
    return { props, layout };
}

test('a tour copied with Duplicate gets an id of its own, and the original keeps its id (#387)', async () => {
    const { props, layout } = objectWithDuplicatedTour();
    const model = fakeModel(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given: new Set() }), 'saved');
    // Only the copy's id is written
    assert.deepEqual(
        model.patches.map((p) => [p.qOp, p.qPath]),
        [['replace', '/tours/2/tourId']]
    );
    const ids = model.stored.tours.map((t) => t.tourId);
    assert.equal(ids[0], 'first');
    assert.equal(ids[1], 'second');
    assert.match(ids[2], /^[0-9a-f-]{36}$/);
    // The rest of the copy, its formula included, is as it was
    const { tourId, ...rest } = model.stored.tours[2];
    const { tourId: _old, ...before } = props.tours[2];
    assert.deepEqual(rest, before);
});

test('several tours with one id each get their own, and so does one without an id', async () => {
    const { props, layout } = objectWithDuplicatedTour();
    props.tours.push(
        { ...structuredClone(props.tours[1]), cId: 'c4' },
        { tourName: 'New Tour', steps: [] }
    );
    layout.tours.push(
        { ...structuredClone(layout.tours[1]), cId: 'c4' },
        { tourName: 'New Tour', steps: [] }
    );
    const model = fakeModel(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given: new Set() }), 'saved');
    assert.deepEqual(
        model.patches.map((p) => [p.qOp, p.qPath]),
        [
            ['replace', '/tours/2/tourId'],
            ['replace', '/tours/3/tourId'],
            ['add', '/tours/4/tourId'],
        ]
    );
    const ids = model.stored.tours.map((t) => t.tourId);
    assert.equal(new Set(ids).size, 5);
});

test('a copy is given a new id once a session, so an Undo of it stays undone', async () => {
    const { props, layout } = objectWithDuplicatedTour();
    const given = new Set();
    const model = fakeModel(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given }), 'saved');
    // Sense's Undo puts the copied id back
    model.stored = structuredClone(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given }), 'none');
    assert.equal(model.patches.length, 1);
});

test('a copy gets an id where a tour given one this session was deleted', async () => {
    // Add Tour gives the new third tour an id...
    const { props, layout } = objectWithDuplicatedTour();
    const added = { tourName: 'New Tour', cId: 'new', steps: [] };
    const start = {
        props: { ...props, tours: [props.tours[0], props.tours[1], added] },
        layout: { ...layout, tours: [layout.tours[0], layout.tours[1], added] },
    };
    const given = new Set();
    assert.equal(await ensureUniqueTourIds(fakeModel(start.props), start.layout, given), 'saved');
    // ...it is deleted, and a copy of the second tour takes its place
    const model = fakeModel(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given }), 'saved');
    assert.deepEqual(
        model.patches.map((p) => [p.qOp, p.qPath]),
        [['replace', '/tours/2/tourId']]
    );
});

test('nothing is written when the stored tours are already unique', async () => {
    // Another copy of the object on the page may have replaced the copied id first
    const { props, layout } = objectWithDuplicatedTour();
    props.tours[2].tourId = 'replaced-elsewhere';
    const model = fakeModel(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { given: new Set() }), 'none');
    assert.equal(model.reads, 1);
    assert.equal(model.patches.length, 0);
});

/**
 * A fake app holding the given objects' properties. getObject() fails as the
 * engine does for an object that isn't there, or as given.
 *
 * @param {Record<string, object>} objects - Properties by object id.
 * @param {object} [failure] - What getObject() throws for an object it doesn't hold.
 * @returns {object} The app, with `asked`: the ids asked for.
 */
function fakeApp(objects, failure = Object.assign(new Error('Object not found'), { code: 2 })) {
    const app = {
        asked: [],
        getObject: async (id) => {
            app.asked.push(id);
            if (!objects[id]) throw failure;
            return { getProperties: async () => structuredClone(objects[id]) };
        },
    };
    return app;
}

/**
 * The object of objectWithNewTour(), every tour with an id, pasted with
 * Sense's Copy and Paste: a new object id, and the record and tour ids of
 * the object it was copied from.
 *
 * @returns {{props: object, layout: object}} The properties and the layout.
 */
function pastedObject() {
    const { props, layout } = objectWithNewTour();
    props.tours[1].tourId = layout.tours[1].tourId = 'second';
    props.qInfo.qId = layout.qInfo.qId = 'pasted';
    return { props, layout };
}

test('a pasted copy gives all its tours new ids, keeping their formulas (#389)', async () => {
    const { props, layout } = pastedObject();
    const model = fakeModel(props);
    const app = fakeApp({ obj1: { qInfo: { qId: 'obj1' } } });
    assert.equal(await ensureUniqueTourIds(model, layout, { app, given: new Set() }), 'saved');
    assert.deepEqual(app.asked, ['obj1']);
    // One change, so one Undo takes it back
    assert.equal(model.applied, 1);
    assert.deepEqual(
        model.patches.map((p) => [p.qOp, p.qPath]),
        [
            ['replace', '/tourIdsObjectId'],
            ['replace', '/tours/0/tourId'],
            ['replace', '/tours/1/tourId'],
        ]
    );
    assert.equal(model.stored.tourIdsObjectId, 'pasted');
    const ids = model.stored.tours.map((t) => t.tourId);
    assert.ok(ids.every((id) => /^[0-9a-f-]{36}$/.test(id)));
    assert.equal(new Set(ids).size, 2);
    // Everything else is as it was
    model.stored.tours.forEach((tour, i) => {
        const { tourId: _new, ...rest } = tour;
        const { tourId: _old, ...before } = props.tours[i];
        assert.deepEqual(rest, before);
    });
    assert.deepEqual(model.stored.widget, props.widget);
});

test('a copy is given a table of its old tour ids and the new ones, for links between its tours', () => {
    const tours = [{ tourId: 'a' }, { tourId: 'b' }, { tourName: 'No id yet' }, { tourId: 'a' }];
    const { ids, newIdFor } = idsForCopy(tours);
    assert.equal(ids.length, 4);
    assert.equal(new Set(ids).size, 4);
    // A link to a tour id two tours shared led to the first of them
    assert.deepEqual(
        [...newIdFor],
        [
            ['a', ids[0]],
            ['b', ids[1]],
        ]
    );
});

test('an object moved with Cut and Paste, or pasted from another app, keeps its tour ids', async () => {
    for (const failure of [
        Object.assign(new Error('Object not found'), { code: 2 }),
        // Sense's own wrapper around enigma.js
        { error: { code: 2 } },
    ]) {
        const { props, layout } = pastedObject();
        const model = fakeModel(props);
        const app = fakeApp({}, failure);
        assert.equal(await ensureUniqueTourIds(model, layout, { app, given: new Set() }), 'saved');
        assert.deepEqual(
            model.patches.map((p) => [p.qOp, p.qPath]),
            [['replace', '/tourIdsObjectId']]
        );
        assert.deepEqual(
            model.stored.tours.map((t) => t.tourId),
            ['kept', 'second']
        );
    }
});

test('a master item made from an object keeps the tour ids, as the object now links to it', async () => {
    const { props, layout } = pastedObject();
    const model = fakeModel(props);
    const app = fakeApp({ obj1: { qInfo: { qId: 'obj1' }, qExtendsId: 'pasted' } });
    assert.equal(await ensureUniqueTourIds(model, layout, { app, given: new Set() }), 'saved');
    assert.deepEqual(
        model.patches.map((p) => p.qPath),
        ['/tourIdsObjectId']
    );
    assert.deepEqual(
        model.stored.tours.map((t) => t.tourId),
        ['kept', 'second']
    );
});

test('nothing about the copy is changed when the object copied from can not be read', async () => {
    for (const app of [fakeApp({}, new Error('Socket closed')), undefined, {}]) {
        const { props, layout } = pastedObject();
        const model = fakeModel(props);
        assert.equal(await ensureUniqueTourIds(model, layout, { app, given: new Set() }), 'none');
        assert.equal(model.patches.length, 0);
    }
});

test('an object copied from that can not be read is asked about once a session', async () => {
    const { props, layout } = pastedObject();
    const given = new Set();
    const model = fakeModel(props);
    const app = fakeApp({}, Object.assign(new Error('Access denied'), { code: 5 }));
    assert.equal(await ensureUniqueTourIds(model, layout, { app, given }), 'none');
    assert.equal(await ensureUniqueTourIds(model, layout, { app, given }), 'none');
    assert.deepEqual(app.asked, ['obj1']);
    assert.equal(model.patches.length, 0);
});

test('an object saved before the record existed is given it, keeping its tour ids', async () => {
    const { props, layout } = objectWithNewTour();
    delete props.tourIdsObjectId;
    delete layout.tourIdsObjectId;
    const model = fakeModel(props);
    const app = fakeApp({});
    assert.equal(await ensureUniqueTourIds(model, layout, { app, given: new Set() }), 'saved');
    // No other object to ask about, and the new tour still gets its id
    assert.deepEqual(app.asked, []);
    assert.equal(model.applied, 1);
    assert.deepEqual(
        model.patches.map((p) => [p.qOp, p.qPath]),
        [
            ['add', '/tourIdsObjectId'],
            ['add', '/tours/1/tourId'],
        ]
    );
    assert.equal(model.stored.tours[0].tourId, 'kept');
});

test('a copy is given new ids once a session, so an Undo of them stays undone', async () => {
    const { props, layout } = pastedObject();
    const given = new Set();
    const model = fakeModel(props);
    const app = fakeApp({ obj1: { qInfo: { qId: 'obj1' } } });
    assert.equal(await ensureUniqueTourIds(model, layout, { app, given }), 'saved');
    // Sense's Undo puts back the record and ids it was pasted with
    model.stored = structuredClone(props);
    assert.equal(await ensureUniqueTourIds(model, layout, { app, given }), 'none');
    assert.equal(model.applied, 1);
});

test('an object that holds its own record, with unique tour ids, is not read', async () => {
    const { props, layout } = pastedObject();
    props.tourIdsObjectId = layout.tourIdsObjectId = 'pasted';
    const model = fakeModel(props);
    const app = fakeApp({ obj1: {} });
    assert.equal(await ensureUniqueTourIds(model, layout, { app, given: new Set() }), 'none');
    assert.equal(model.reads, 0);
    assert.deepEqual(app.asked, []);
});

/**
 * Render the object once, as nebula does, and run its tour-id effect: the
 * one that re-runs when the layout's tours change.
 *
 * @param {object} model - The object's model.
 * @param {object} layout - The object's layout.
 * @param {boolean} editing - Whether Sense is in edit mode.
 * @param {object} [app] - The app useApp() gives.
 * @returns {Promise<{deps: unknown[], warnings: unknown[][]}>} The effect's dependencies, and what was warned.
 */
async function runTourIdEffect(model, layout, editing, app) {
    globalThis.__hooks = { layout, model, app, options: { readOnly: !editing }, effects: [] };
    supernova({}).component();
    const effect = globalThis.__hooks.effects.find(({ deps }) => deps?.includes(layout.tours));
    assert.ok(effect, 'no effect re-runs when the tours change');
    const warnings = [];
    const warn = console.warn;
    console.warn = (...args) => warnings.push(args);
    try {
        effect.fn();
        await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
        console.warn = warn;
    }
    return { deps: effect.deps, warnings };
}

test('the object saves tour ids in edit mode, keeping formulas, and only warns when that fails', async () => {
    const { props, layout } = objectWithNewTour();
    layout.qInfo.qId = props.qInfo.qId = 'wired-edit';
    layout.tourIdsObjectId = props.tourIdsObjectId = 'wired-edit';
    const model = fakeModel(props);
    const { deps, warnings } = await runTourIdEffect(model, layout, true);
    assert.deepEqual(deps, [layout.tours, true]);
    assert.deepEqual(
        model.patches.map((p) => p.qPath),
        ['/tours/1/tourId']
    );
    assert.deepEqual(model.stored.tours[0], props.tours[0]);
    assert.deepEqual(warnings, []);

    const failing = objectWithNewTour();
    failing.layout.qInfo.qId = 'wired-failing';
    const refused = {
        getProperties: async () => {
            throw new Error('Access denied');
        },
    };
    const failed = await runTourIdEffect(refused, failing.layout, true);
    assert.equal(failed.warnings.length, 1);
    assert.match(String(failed.warnings[0].join(' ')), /Could not save tour ids/);
});

test('the object hands its app to the tour-id save, so a pasted copy is found', async () => {
    const { props, layout } = pastedObject();
    layout.qInfo.qId = props.qInfo.qId = 'wired-paste';
    const model = fakeModel(props);
    const app = fakeApp({ obj1: { qInfo: { qId: 'obj1' } } });
    const { warnings } = await runTourIdEffect(model, layout, true, app);
    assert.deepEqual(app.asked, ['obj1']);
    assert.equal(model.stored.tourIdsObjectId, 'wired-paste');
    assert.notEqual(model.stored.tours[0].tourId, 'kept');
    assert.deepEqual(warnings, []);
});

test('the object saves no tour ids in analysis mode, where a viewer may not be able to', async () => {
    const { props, layout } = objectWithNewTour();
    layout.qInfo.qId = props.qInfo.qId = 'wired-analysis';
    layout.tourIdsObjectId = props.tourIdsObjectId = 'wired-analysis';
    const model = fakeModel(props);
    const { deps, warnings } = await runTourIdEffect(model, layout, false);
    assert.deepEqual(deps, [layout.tours, false]);
    assert.equal(model.reads, 0);
    assert.equal(model.patches.length, 0);
    assert.deepEqual(warnings, []);
});
