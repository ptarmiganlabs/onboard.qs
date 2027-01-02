/**
 * Tests for moving a step in the tour editor by dragging it (#414), with the
 * real src/ui/tour-editor.js and its styles in headless Chrome, and real mouse
 * and key input: where a step lands, what it keeps, scrolling, all that cancels
 * a drag, the click that follows one, and what is left when it is over.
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

const ROW = '.onboard-qs-editor__step-item';
const LIST = '.onboard-qs-editor__panel--steps .onboard-qs-editor__panel-content';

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
        entryPoints: [path.join(root, 'src', 'ui', 'tour-editor.js')],
        bundle: true,
        format: 'iife',
        globalName: 'onboardEditor',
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
 * Steps named A, B, C and so on, each with what a saved step can hold that the
 * editor doesn't show in the list.
 *
 * @param {number} count - How many.
 * @returns {object[]} The steps.
 */
const makeSteps = (count) =>
    Array.from({ length: count }, (_, i) => ({
        cId: `c${i}`,
        selectorType: 'none',
        popoverTitle: count > 26 ? `S${i}` : String.fromCharCode(65 + i),
        actions: [{ type: 'setVariable', variable: 'vStep', value: String(i) }],
        waitForRedraw: i % 2 === 0,
        fromLaterVersion: { index: i },
    }));

/**
 * Open the editor in a window of 1200 by 800 pixels.
 *
 * @param {object[]} steps - The steps of its only tour.
 * @param {object} [layout] - What to add to the object's layout.
 * @returns {Promise<void>} Resolves once the editor is open.
 */
async function openEditor(steps, layout = {}) {
    page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 800 });
    await page.setContent('<!DOCTYPE html><html><body></body></html>');
    await page.addStyleTag({ path: path.join(root, 'src', 'style.css') });
    await page.addScriptTag({ content: bundle });
    await page.evaluate(
        async (steps, layout) => {
            window.saved = [];
            window.frames_ = 0;
            const request = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = (callback) => {
                window.frames_ += 1;
                return request(callback);
            };
            const tours = [{ tourId: 't', tourName: 'Tour', tourVersion: 1, steps }];
            const read = async () => ({ tours: JSON.parse(JSON.stringify(tours)) });
            await window.onboardEditor.openTourEditor({
                layout: { tours, ...layout },
                model: {
                    getProperties: read,
                    getEffectiveProperties: read,
                    setProperties: async (props) => window.saved.push(props),
                },
                app: {},
                sheetObjects: [],
            });
        },
        steps,
        layout
    );
}

/**
 * Read the editor.
 *
 * @returns {Promise<{open: boolean, order: string, selected: string|null, line: string|null,
 *   dragging: boolean, asks: boolean, top: number}>} Whether it is open, the steps' names in order,
 *   the selected step, the line that shows where a step lands ("before B", "after D"), whether a
 *   drag shows, whether the editor asks about unsaved changes, and where the list is scrolled to.
 */
const look = () =>
    page.evaluate(
        (ROW, LIST) => {
            const name = (row) =>
                row
                    ? row
                          .querySelector('.onboard-qs-editor__step-title-preview')
                          .textContent.replace(' — ', '')
                    : null;
            const find = (state) => document.querySelector(`${ROW}--${state}`);
            const before = find('drop-before');
            const after = find('drop-after');
            return {
                open: !!document.getElementById('onboard-qs-editor-overlay'),
                order: [...document.querySelectorAll(ROW)].map(name).join(' '),
                selected: name(find('selected')),
                line: before ? `before ${name(before)}` : after ? `after ${name(after)}` : null,
                dragging:
                    !!find('dragged') ||
                    !!document.querySelector('.onboard-qs-editor-overlay--dragging-step'),
                asks: !!document.querySelector('.oqs-confirm-discard-backdrop'),
                top: document.querySelector(LIST)?.scrollTop ?? 0,
            };
        },
        ROW,
        LIST
    );

/**
 * Wait until the browser has drawn two frames, so the line has followed the mouse.
 *
 * @returns {Promise<void>} Resolves then.
 */
const nextFrame = () =>
    page.evaluate(
        () =>
            new Promise((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            })
    );

/**
 * Find a point in a row, on its name.
 *
 * @param {number} index - The row's index.
 * @param {number} [part] - How far down the row, from 0 to 1.
 * @returns {Promise<{x: number, y: number}>} The point.
 */
const pointIn = (index, part = 0.5) =>
    page.evaluate(
        (ROW, index, part) => {
            const { left, top, height } = document
                .querySelectorAll(ROW)
                [index].getBoundingClientRect();
            return { x: left + 30, y: top + height * part };
        },
        ROW,
        index,
        part
    );

/**
 * Press the button on a row and move the mouse, without releasing it.
 *
 * @param {number} from - The row's index.
 * @param {{x: number, y: number}} to - Where to move to.
 * @returns {Promise<void>} Resolves once the line shows.
 */
async function dragTo(from, to) {
    const start = await pointIn(from);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await nextFrame();
}

/**
 * Count what the editor has left running.
 *
 * @returns {Promise<{listeners: string[], frames: number}>} The event types listened for on the
 *   window, and how many animation frames were asked for in 50 ms.
 */
async function leftovers() {
    // The swallowed click is waited for until the next task
    await new Promise((resolve) => setTimeout(resolve, 20));
    const client = await page.createCDPSession();
    const { result } = await client.send('Runtime.evaluate', { expression: 'window' });
    const { listeners } = await client.send('DOMDebugger.getEventListeners', {
        objectId: result.objectId,
    });
    await client.detach();
    const frames = await page.evaluate(async () => {
        const before = window.frames_;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return window.frames_ - before;
    });
    const types = listeners.map(({ type }) => type);
    // Without the ones that keep keys from Sense for as long as the editor is
    // open (#415), one of each. They have to go with it
    if ((await look()).open) {
        for (const type of KEYS_HELD) {
            const index = types.indexOf(type);
            assert.notEqual(index, -1, `the editor listens for ${type}`);
            types.splice(index, 1);
        }
    }
    return { listeners: types, frames };
}

const NOTHING = { listeners: [], frames: 0 };
/** What src/ui/keyboard-guard.js listens for. */
const KEYS_HELD = ['keydown', 'keypress', 'keyup', 'cut', 'copy', 'paste', 'beforeinput', 'blur'];

test('a step can be dragged to every place in the list, and is selected there', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    let names = ['A', 'B', 'C', 'D'];
    let chosen = null;
    for (let from = 0; from < 4; from += 1) {
        for (let gap = 0; gap <= 4; gap += 1) {
            const what = `${names.join(' ')}: ${from} to gap ${gap}`;
            await dragTo(from, gap < 4 ? await pointIn(gap, 0.25) : await pointIn(3, 0.75));
            const during = await look();
            assert.deepEqual(
                [during.line, during.dragging, during.order],
                [gap < 4 ? `before ${names[gap]}` : `after ${names[3]}`, true, names.join(' ')],
                what
            );
            await page.mouse.up();

            const expected = names.filter((_, i) => i !== from);
            expected.splice(gap > from ? gap - 1 : gap, 0, names[from]);
            if (expected.join() !== names.join()) chosen = names[from];
            const now = await look();
            assert.deepEqual(
                [now.order, now.selected, now.line, now.dragging],
                [expected.join(' '), chosen, null, false],
                what
            );
            names = expected;
        }
    }
});

test('the new order is saved, and each step keeps all it holds', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const steps = makeSteps(4);
    await openEditor(steps);
    await dragTo(0, await pointIn(2, 0.75));
    await page.mouse.up();
    await page.click('.onboard-qs-editor__save');
    await page.waitForFunction(() => window.saved.length > 0);
    assert.deepEqual(await page.evaluate(() => window.saved[0].tours[0].steps), [
        steps[1],
        steps[2],
        steps[0],
        steps[3],
    ]);
});

test('a step dropped in its own place changes nothing, so there is nothing to discard', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    await page.click(`${ROW}[data-step-index="3"] .onboard-qs-editor__step-number`);
    for (const [index, part, line] of [
        [1, 0.25, 'before B'],
        [1, 0.9, 'before C'],
        [2, 0.25, 'before C'],
        [0, 0.9, 'before B'],
    ]) {
        await dragTo(1, await pointIn(index, part));
        assert.equal((await look()).line, line);
        await page.mouse.up();
        const { order, selected } = await look();
        assert.deepEqual([order, selected], ['A B C D', 'D']);
    }
    await page.click('.onboard-qs-editor__cancel');
    const { open, asks } = await look();
    assert.deepEqual([open, asks], [false, false]);
});

test('one step and two steps', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(1));
    assert.equal(await page.$('.onboard-qs-editor__step-number[title]'), null);
    const { x, y } = await pointIn(0);
    await dragTo(0, { x, y: y + 200 });
    const { line, dragging } = await look();
    assert.deepEqual([line, dragging], [null, false]);
    await page.mouse.up();
    assert.equal((await look()).order, 'A');
    await page.close();

    await openEditor(makeSteps(2));
    assert.ok(await page.$('.onboard-qs-editor__step-number[title="Drag to move"]'));
    await dragTo(0, await pointIn(1, 0.75));
    await page.mouse.up();
    assert.equal((await look()).order, 'B A');
    await dragTo(1, await pointIn(0, 0.25));
    await page.mouse.up();
    assert.equal((await look()).order, 'A B');
});

test('a click still selects, and so does a press that hardly moves', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    const { x, y } = await pointIn(2);
    await page.mouse.click(x, y);
    assert.equal((await look()).selected, 'C');
    const b = await pointIn(1);
    await page.mouse.move(b.x, b.y);
    await page.mouse.down();
    await page.mouse.move(b.x + 2, b.y + 3);
    assert.equal((await look()).dragging, false);
    await page.mouse.up();
    const { selected, order } = await look();
    assert.deepEqual([selected, order], ['B', 'A B C D']);
    assert.deepEqual(await leftovers(), NOTHING);
});

test('the next click counts, right after a drop, a drop outside and Esc', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    // The page itself clicks, in the next task after the release, which is
    // sooner than any user can
    const clickAtOnce = (index) =>
        page.evaluate(
            (ROW, index) => {
                window.addEventListener(
                    'mouseup',
                    () =>
                        setTimeout(() => {
                            document.querySelectorAll(ROW)[index].click();
                        }),
                    { once: true }
                );
            },
            ROW,
            index
        );
    await dragTo(0, await pointIn(2, 0.75));
    await clickAtOnce(3);
    await page.mouse.up();
    await page.waitForFunction(
        (ROW) => document.querySelector(`${ROW}--selected`)?.dataset.stepIndex === '3',
        { timeout: 2000 },
        ROW
    );
    assert.equal((await look()).order, 'B C A D');

    await dragTo(0, { x: 700, y: 400 });
    await clickAtOnce(1);
    await page.mouse.up();
    await page.waitForFunction(
        (ROW) => document.querySelector(`${ROW}--selected`)?.dataset.stepIndex === '1',
        { timeout: 2000 },
        ROW
    );

    await dragTo(0, await pointIn(2, 0.75));
    await page.keyboard.press('Escape');
    await page.mouse.up();
    const d = await pointIn(3);
    await page.mouse.click(d.x, d.y);
    const { selected, order } = await look();
    assert.deepEqual([selected, order], ['D', 'B C A D']);
});

test('the click that the browser sends after a drag goes nowhere, also on the step itself', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    await page.evaluate(() => {
        window.clicks = 0;
        document.addEventListener('click', () => (window.clicks += 1), true);
    });
    const own = await pointIn(1);
    for (const esc of [false, true]) {
        await dragTo(1, await pointIn(3, 0.75));
        if (esc) await page.keyboard.press('Escape');
        await page.mouse.move(own.x, own.y, { steps: 3 });
        await page.mouse.up();
        const { order, selected } = await look();
        assert.deepEqual([order, selected], ['A B C D', null], `Esc: ${esc}`);
        assert.equal(await page.evaluate(() => window.clicks), 0, `Esc: ${esc}`);
    }
    await page.mouse.click(own.x, own.y);
    assert.equal((await look()).selected, 'B');
});

test('the buttons in a row still work, and no drag starts on them', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    const button = await page.$(`${ROW}[data-step-index="1"] .onboard-qs-editor__delete-step`);
    const box = await button.boundingBox();
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.down();
    const end = await pointIn(3, 0.75);
    await page.mouse.move(end.x, end.y, { steps: 4 });
    await nextFrame();
    const { dragging, line } = await look();
    assert.deepEqual([dragging, line], [false, null]);
    await page.mouse.up();
    assert.equal((await look()).order, 'A B C D');
    await page.click(`${ROW}[data-step-index="1"] .onboard-qs-editor__delete-step`);
    assert.equal((await look()).order, 'A C D');
});

test('a long list scrolls at its edges, so a step gets from one end to the other', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(50));
    const edges = await page.$eval(LIST, (list) => {
        const { left, top, bottom } = list.getBoundingClientRect();
        return { x: left + 40, top, bottom, end: list.scrollHeight - list.clientHeight };
    });
    const scrolledTo = (top) =>
        page.waitForFunction(
            (LIST, top) => Math.abs(document.querySelector(LIST).scrollTop - top) < 1,
            { timeout: 15000 },
            LIST,
            top
        );
    await dragTo(0, { x: edges.x, y: edges.bottom - 3 });
    await scrolledTo(edges.end);
    await nextFrame();
    await page.mouse.up();
    let now = await look();
    assert.ok(now.order.endsWith('S49 S0') || now.order.endsWith('S48 S0 S49'), now.order);
    assert.equal(now.selected, 'S0');
    assert.ok(Math.abs(now.top - edges.end) < 2, `${now.top} of ${edges.end}`);

    const from = now.order.split(' ').indexOf('S0');
    await dragTo(from, { x: edges.x, y: edges.top + 3 });
    await scrolledTo(0);
    await nextFrame();
    await page.mouse.up();
    now = await look();
    assert.ok(now.order.startsWith('S0 S1 S2'), now.order);
    assert.equal(now.top, 0);

    // Away from the edges it stands still, and the line follows the wheel
    await dragTo(2, { x: edges.x, y: (edges.top + edges.bottom) / 2 });
    const { top, line } = await look();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await look()).top, top);
    await page.mouse.wheel({ deltaY: 410 });
    await scrolledTo(top + 410);
    await nextFrame();
    assert.notEqual((await look()).line, line);
    // Outside the list it doesn't scroll
    await page.mouse.move(700, edges.bottom - 3);
    await nextFrame();
    const outside = await look();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await look()).top, outside.top);
    assert.equal(outside.line, null);
    await page.mouse.up();
});

test('a drop outside the list or the window changes nothing', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    await page.click(`${ROW}[data-step-index="1"] .onboard-qs-editor__step-number`);
    const inList = await pointIn(0);
    for (const [where, point] of [
        ['the details', { x: 800, y: 300 }],
        ['the tours', { x: 150, y: 200 }],
        ['the header', { x: inList.x, y: 90 }],
        ['below the editor', { x: inList.x, y: 790 }],
        ['outside the window', { x: inList.x, y: 1500 }],
        ['left of the window', { x: -200, y: 300 }],
    ]) {
        await dragTo(0, await pointIn(2, 0.75));
        await page.mouse.move(point.x, point.y, { steps: 3 });
        await nextFrame();
        assert.equal((await look()).line, null, where);
        await page.mouse.up();
        const { order, selected, dragging, open } = await look();
        assert.deepEqual([order, selected, dragging, open], ['A B C D', 'B', false, true], where);
        assert.deepEqual(await leftovers(), NOTHING, where);
    }
});

test('Esc cancels the drag and not the editor, also while the key is held', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    await page.evaluate(() => {
        // Sense listens for keys on the document
        window.heard = [];
        for (const type of ['keydown', 'keyup']) {
            document.addEventListener(type, (e) => window.heard.push(`${type} ${e.key}`), true);
        }
    });
    // With a change, so that closing would ask
    await dragTo(3, await pointIn(0, 0.25));
    await page.mouse.up();
    await dragTo(0, await pointIn(2, 0.75));
    await page.keyboard.down('Escape');
    await page.keyboard.down('Escape'); // Puppeteer sends the second as a repeat
    await page.keyboard.down('Escape');
    let now = await look();
    assert.deepEqual(
        [now.open, now.asks, now.dragging, now.line, now.order],
        [true, false, false, null, 'D A B C']
    );
    await page.keyboard.up('Escape');
    assert.deepEqual(await page.evaluate(() => window.heard), []);

    // The release of the button selects nothing, and moving on moves nothing
    const { x, y } = await pointIn(1, 0.25);
    await page.mouse.move(x, y, { steps: 3 });
    await page.mouse.up();
    now = await look();
    assert.deepEqual([now.order, now.selected], ['D A B C', 'D']);
    assert.deepEqual(await leftovers(), NOTHING);

    // The next Esc closes the editor, as before
    await page.focus('.onboard-qs-editor__step-title');
    await page.keyboard.press('Escape');
    assert.equal((await look()).asks, true);
});

test('Esc on a press that is no drag yet closes the editor as before', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    const { x, y } = await pointIn(0);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.keyboard.press('Escape');
    assert.equal((await look()).open, false);
    await page.mouse.move(x, y + 100, { steps: 3 });
    await page.mouse.up();
    assert.deepEqual(await leftovers(), NOTHING);
});

test('a lost release, a lost pointer, a window without focus and a context menu cancel the drag', async (t) => {
    if (unavailable) return t.skip(unavailable);
    for (const [what, lose] of [
        [
            'a move with no button down',
            () => window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1 })),
        ],
        [
            'pointercancel',
            () => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 })),
        ],
        ['blur', () => window.dispatchEvent(new FocusEvent('blur'))],
        ['contextmenu', () => document.body.dispatchEvent(new MouseEvent('contextmenu'))],
        [
            'a finger',
            () =>
                document.body.dispatchEvent(
                    new PointerEvent('pointerdown', { pointerId: 9, bubbles: true })
                ),
        ],
    ]) {
        await openEditor(makeSteps(4));
        // The mouse's own pointer ID, as the editor sees it
        await page.evaluate(() => {
            window.addEventListener('pointerdown', (e) => (window.mouseId = e.pointerId), {
                once: true,
                capture: true,
            });
        });
        await dragTo(0, await pointIn(2, 0.75));
        assert.equal(await page.evaluate(() => window.mouseId), 1);
        assert.equal((await look()).dragging, true, what);
        await page.evaluate(lose);
        assert.equal((await look()).dragging, false, what);
        await page.mouse.up();
        const { order, selected, open } = await look();
        assert.deepEqual([order, selected, open], ['A B C D', null, true], what);
        assert.deepEqual(await leftovers(), NOTHING, what);
        await page.close();
    }
    page = null;
});

test('the right button, Ctrl and a click, and a finger start no drag', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    const { x, y } = await pointIn(0);
    const to = await pointIn(2, 0.75);
    for (const [button, key] of [['right'], ['middle'], ['left', 'Control']]) {
        if (key) await page.keyboard.down(key);
        await page.mouse.move(x, y);
        await page.mouse.down({ button });
        await page.mouse.move(to.x, to.y, { steps: 4 });
        await nextFrame();
        assert.equal((await look()).dragging, false, button);
        await page.mouse.up({ button });
        if (key) await page.keyboard.up(key);
    }
    await page.touchscreen.touchStart(x, y);
    await page.touchscreen.touchMove(to.x, to.y);
    await nextFrame();
    assert.equal((await look()).dragging, false, 'touch');
    await page.touchscreen.touchEnd();
    assert.equal((await look()).order, 'A B C D');
});

test('a linked copy is read-only: its steps cannot be dragged, and look as if', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4), { qExtendsId: 'master1' });
    assert.equal(await page.$('.onboard-qs-editor__step-number[title]'), null);
    assert.equal(
        await page.$eval('.onboard-qs-editor__step-number', (n) => getComputedStyle(n).cursor),
        'pointer'
    );
    await dragTo(0, await pointIn(2, 0.75));
    const { dragging, line } = await look();
    assert.deepEqual([dragging, line], [false, null]);
    await page.mouse.up();
    assert.equal((await look()).order, 'A B C D');
    const { x, y } = await pointIn(1);
    await page.mouse.click(x, y);
    assert.equal((await look()).selected, 'B');
});

test('a number typed in the details is stored before the step moves', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const steps = makeSteps(4);
    Object.assign(steps[0], { dialogSize: 'custom', customDialogWidth: 500 });
    await openEditor(steps);
    await page.click(`${ROW}[data-step-index="0"] .onboard-qs-editor__step-number`);
    await page.$eval('.onboard-qs-editor__step-custom-width', (input) => {
        input.addEventListener('change', () => (window.changed = true));
        input.focus();
        input.select();
    });
    await page.keyboard.type('640');
    await dragTo(0, await pointIn(2, 0.75));
    assert.equal(await page.evaluate(() => window.changed), true);
    await page.mouse.up();
    assert.equal((await look()).order, 'B C A D');
    assert.equal(
        await page.$eval('.onboard-qs-editor__step-custom-width', (input) => input.value),
        '640'
    );
});

test('no text is selected by a drag, and selected text is not dragged along', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    await dragTo(0, { x: 800, y: 500 });
    assert.equal(await page.evaluate(() => getSelection().toString()), '');
    await page.mouse.up();
    await page.evaluate(() => getSelection().selectAllChildren(document.body));
    await dragTo(0, await pointIn(2, 0.75));
    assert.equal((await look()).line, 'before D');
    await page.mouse.up();
    assert.equal((await look()).order, 'B C A D');
});

test('fast drags, one after another', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    const first = await pointIn(0);
    const last = await pointIn(3, 0.75);
    for (let i = 0; i < 12; i += 1) {
        await page.mouse.move(first.x, first.y);
        await page.mouse.down();
        await page.mouse.move(last.x, last.y);
        await page.mouse.up();
    }
    const { order, selected } = await look();
    assert.deepEqual([order, selected], ['A B C D', 'D']);
    assert.deepEqual(await leftovers(), NOTHING);
});

test('if the list is drawn again or the editor goes away during a drag, the drag is over', async (t) => {
    if (unavailable) return t.skip(unavailable);
    for (const [what, happen, open] of [
        ['drawn again', () => document.querySelector('.onboard-qs-editor__add-step').click(), true],
        ['closed', () => document.querySelector('.onboard-qs-editor__cancel').click(), false],
        ['removed', () => document.getElementById('onboard-qs-editor-overlay').remove(), false],
    ]) {
        for (const isDrag of [true, false]) {
            await openEditor(makeSteps(4));
            const to = await pointIn(2, 0.75);
            if (isDrag) {
                await dragTo(0, to);
            } else {
                const { x, y } = await pointIn(0);
                await page.mouse.move(x, y);
                await page.mouse.down();
            }
            await page.evaluate(happen);
            await nextFrame();
            // The keys go back to the page at the next one pressed
            if (what === 'removed') await page.keyboard.press('Shift');
            if (isDrag) assert.equal((await look()).dragging, false, what);
            if (!open && isDrag)
                assert.deepEqual(await leftovers(), NOTHING, `${what}, button down`);
            if (isDrag) await page.mouse.move(to.x, to.y + 5);
            await page.mouse.up();
            const now = await look();
            assert.equal(now.open, open, what);
            if (open) assert.ok(now.order.startsWith('A B C D'), now.order);
            assert.deepEqual(await leftovers(), NOTHING, what);
            await page.close();
        }
    }
    page = null;
});

test('nothing is left on the window after a drop', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor(makeSteps(4));
    assert.deepEqual(await leftovers(), NOTHING);
    await dragTo(0, await pointIn(2, 0.75));
    const during = await leftovers();
    assert.ok(during.listeners.length > 0 && during.frames > 0);
    await page.mouse.up();
    assert.equal((await look()).order, 'B C A D');
    assert.deepEqual(await leftovers(), NOTHING);
});

test('long names stay on one line, and the rows stay in place while a line shows', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const steps = makeSteps(4).map((step) => ({
        ...step,
        popoverTitle: `${step.popoverTitle}${'-long'.repeat(60)}`,
    }));
    await openEditor(steps);
    const heights = () =>
        page.$$eval(ROW, (rows) => rows.map((row) => row.getBoundingClientRect().top));
    const before = await heights();
    await dragTo(0, await pointIn(2, 0.75));
    assert.match((await look()).line, /^before D/);
    assert.deepEqual(await heights(), before);
    await page.mouse.up();
    assert.match((await look()).selected, /^A/);
});
