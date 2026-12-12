/**
 * Tests for giving tours added in the property panel a tourId (#385): the
 * ids go on the tours as stored, so formulas on every tour and step stay
 * formulas, and a linked copy of a master item is left alone (#375).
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

let addMissingTourIds;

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
    ({ addMissingTourIds } = await import(pathToFileURL(outfile).href));
});

/**
 * A formula, as Sense stores one in the properties.
 *
 * @param {string} expr - The formula, with its '='.
 * @returns {object} The stored value.
 */
const formula = (expr) => ({ qStringExpression: { qExpr: expr } });

/**
 * A fake model that records what it is asked.
 *
 * @param {object} props - The properties it holds.
 * @returns {object} The model, with `reads` and `writes`.
 */
function fakeModel(props) {
    const model = {
        reads: 0,
        writes: [],
        getProperties: async () => {
            model.reads += 1;
            return structuredClone(props);
        },
        setProperties: async (p) => {
            model.writes.push(p);
        },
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
    assert.equal(await addMissingTourIds(model, layout), 'saved');
    assert.equal(model.writes.length, 1);
    const [written] = model.writes;
    // Everything but the new tour's id is as stored
    assert.deepEqual(written.tours[0], props.tours[0]);
    assert.deepEqual(written.widget, props.widget);
    assert.match(written.tours[1].tourId, /^[0-9a-f-]{36}$/);
    const { tourId, ...rest } = written.tours[1];
    assert.ok(tourId);
    assert.deepEqual(rest, props.tours[1]);
});

test('nothing is read or written when every tour has a tourId', async () => {
    const { props, layout } = objectWithNewTour();
    layout.tours[1].tourId = 'old';
    const model = fakeModel(props);
    assert.equal(await addMissingTourIds(model, layout), 'none');
    assert.equal(await addMissingTourIds(model, { tours: [] }), 'none');
    assert.equal(await addMissingTourIds(model, {}), 'none');
    assert.equal(model.reads, 0);
    assert.equal(model.writes.length, 0);
});

test('nothing is written when the stored tours already have their ids', async () => {
    // Another copy of the object on the page may have saved them first
    const { props, layout } = objectWithNewTour();
    props.tours[1].tourId = 'saved-elsewhere';
    const model = fakeModel(props);
    assert.equal(await addMissingTourIds(model, layout), 'none');
    assert.equal(model.writes.length, 0);
});

test('a linked copy of a master item is left alone, wherever the link shows (#375)', async () => {
    const inLayout = objectWithNewTour();
    inLayout.layout.qExtendsId = 'master1';
    const modelA = fakeModel(inLayout.props);
    assert.equal(await addMissingTourIds(modelA, inLayout.layout), 'linked');
    assert.equal(modelA.reads, 0);
    assert.equal(modelA.writes.length, 0);

    const inProps = objectWithNewTour();
    inProps.props.qExtendsId = 'master1';
    const modelB = fakeModel(inProps.props);
    assert.equal(await addMissingTourIds(modelB, inProps.layout), 'linked');
    assert.equal(modelB.writes.length, 0);
});
