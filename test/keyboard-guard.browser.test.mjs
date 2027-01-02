/**
 * Tests that keys stay with Onboard.qs while its tour editor or Markdown editor
 * is open, and go back to Qlik Sense when it closes (#415). They run the real
 * src/ui modules in headless Chrome, on a page that listens for keys on the
 * document, as Sense does.
 *
 * It uses the puppeteer that md-to-pdf brings in, and the tests are skipped
 * when that or its Chrome isn't there.
 *
 * Run with `npm test`.
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const source = (...parts) => JSON.stringify(path.join(root, 'src', ...parts));

const STEP = (index) => `.onboard-qs-editor__step-item[data-step-index="${index}"]`;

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
                `export { openTourEditor } from ${source('ui', 'tour-editor.js')};`,
                `export { openMarkdownEditorDialog } from ${source('ui', 'markdown-editor-dialog.js')};`,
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
 * Open a page that stands in for a Sense sheet in edit mode: an object that has
 * the focus, and a listener on the document for each kind of event a key gives.
 *
 * @returns {Promise<void>} Resolves once the page is ready.
 */
async function openSheet() {
    page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 800 });
    await page.setContent(
        '<!DOCTYPE html><html><body><button id="object">Edit Tours</button></body></html>'
    );
    await page.addStyleTag({ path: path.join(root, 'src', 'style.css') });
    await page.addScriptTag({ content: bundle });
    await page.evaluate(() => {
        window.heard = [];
        for (const type of ['keydown', 'keypress', 'keyup', 'cut', 'copy', 'paste']) {
            document.addEventListener(type, (e) =>
                window.heard.push([type, e.key].filter(Boolean).join(' '))
            );
        }
        window.objectClicks = 0;
        const object = document.getElementById('object');
        object.addEventListener('click', () => window.objectClicks++);
        object.focus();
    });
}

/**
 * Open the tour editor over the sheet, with a tour of three steps and another.
 *
 * @param {object} [layout] - Properties to add to the object's.
 * @returns {Promise<void>} Resolves once the editor is open.
 */
async function openEditor(layout = {}) {
    await openSheet();
    await page.evaluate(async (layout) => {
        const steps = ['A', 'B', 'C'].map((popoverTitle) => ({
            selectorType: 'none',
            popoverTitle,
        }));
        const read = async () => ({
            tours: [
                { tourId: 't1', tourName: 'First', steps },
                { tourId: 't2', tourName: 'Second', steps: [] },
            ],
            ...layout,
        });
        await window.onboard.openTourEditor({
            layout: await read(),
            model: {
                getProperties: read,
                getEffectiveProperties: read,
                setProperties: async () => {},
            },
            app: {},
            sheetObjects: [],
        });
    }, layout);
}

/**
 * Press the keys that did harm in Sense: Delete, and Cmd+Z.
 *
 * @returns {Promise<string[]>} What the page heard of them.
 */
async function pressHarmfulKeys() {
    await page.evaluate(() => {
        window.heard.length = 0;
    });
    await page.keyboard.press('Delete');
    await page.keyboard.down('Meta');
    await page.keyboard.press('z');
    await page.keyboard.up('Meta');
    return page.evaluate(() => window.heard);
}

/**
 * Tell what is open on the page.
 *
 * @returns {Promise<'asks'|'open'|'closed'>} Whether the editor asks about unsaved changes, is just
 *   open, or is closed.
 */
const state = () =>
    page.evaluate(() => {
        if (document.querySelector('.oqs-confirm-discard-backdrop')) return 'asks';
        return document.getElementById('onboard-qs-editor-overlay') ? 'open' : 'closed';
    });

/** What the user has just done in the editor, and what Esc does then. */
const SITUATIONS = [
    ['the editor has just opened', async () => {}, 'closed'],
    ['a click on a step', () => page.click(STEP(1)), 'closed'],
    [
        'a click on a tour',
        () => page.click('.onboard-qs-editor__tour-item[data-tour-index="1"]'),
        'closed',
    ],
    ['Add Step', () => page.click('.onboard-qs-editor__add-step'), 'asks'],
    ['Move up', () => page.click(`${STEP(1)} [data-direction="up"]`), 'asks'],
    ['deleting a step', () => page.click(`${STEP(1)} .onboard-qs-editor__delete-step`), 'asks'],
    [
        'choosing a target type',
        async () => {
            await page.click(STEP(1));
            await page.focus('.onboard-qs-editor__step-selector-type');
            await page.select('.onboard-qs-editor__step-selector-type', 'css');
        },
        'asks',
    ],
    [
        'a click on an empty part of the editor',
        () => page.click('.onboard-qs-editor__panel--detail .onboard-qs-editor__panel-header'),
        'closed',
    ],
    [
        'a click in a text field',
        async () => {
            await page.click(STEP(1));
            await page.click('.onboard-qs-editor__step-title');
        },
        'closed',
    ],
];

for (const [name, act, afterEsc] of SITUATIONS) {
    test(`no key reaches the page, and Esc closes the editor or asks: ${name}`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openEditor();
        await act();
        assert.deepEqual(await pressHarmfulKeys(), []);
        await page.keyboard.press('Escape');
        assert.equal(await state(), afterEsc);
    });
}

const OVERLAY = '#onboard-qs-editor-overlay';
const EXPORT = '.onboard-qs-editor__export';
const ROW_BUTTON = (index, name) => `${STEP(index)} .onboard-qs-editor__${name}`;
const PREVIEW = '.onboard-qs-editor__preview-step';

/**
 * Open the Markdown editor dialog over the sheet.
 *
 * @returns {Promise<void>} Resolves once it is open.
 */
async function openMarkdownDialog() {
    await openSheet();
    await page.evaluate(() =>
        window.onboard.openMarkdownEditorDialog({ title: 'Text', value: 'abc', onSave: () => {} })
    );
}

/**
 * Tell whether an element has the focus.
 *
 * @param {string} selector - The element.
 * @returns {Promise<boolean>} True if it does.
 */
const hasFocus = (selector) =>
    page.evaluate((selector) => document.activeElement.matches(selector), selector);

/**
 * List the listeners on the window and the document.
 *
 * @returns {Promise<string[]>} Their event types, without the test page's own.
 */
async function listeners() {
    const client = await page.createCDPSession();
    const types = [];
    for (const expression of ['window', 'document']) {
        const { result } = await client.send('Runtime.evaluate', { expression });
        const found = await client.send('DOMDebugger.getEventListeners', {
            objectId: result.objectId,
        });
        types.push(...found.listeners.map(({ type }) => `${expression} ${type}`));
    }
    await client.detach();
    const own = ['keydown', 'keypress', 'keyup', 'cut', 'copy', 'paste'];
    for (const type of own) types.splice(types.indexOf(`document ${type}`), 1);
    return types;
}

/** The dialogs, how each is opened, what Esc leaves open, and where the focus is then. */
const DIALOGS = {
    'the discard dialog': {
        open: async () => {
            await openEditor();
            await page.click('.onboard-qs-editor__add-step');
            await page.click('.onboard-qs-editor__cancel');
        },
        dialog: '.oqs-confirm-discard-backdrop',
        emptyPart: '.oqs-confirm-discard-msg',
        below: OVERLAY,
        focusAfter: '.onboard-qs-editor__cancel',
    },
    'the export dialog': {
        open: async () => {
            await openEditor();
            await page.click(EXPORT);
        },
        dialog: '.onboard-qs-export-dialog-overlay',
        emptyPart: '.onboard-qs-export-dialog__title',
        below: OVERLAY,
        focusAfter: EXPORT,
    },
    'the import dialog': {
        open: async () => {
            await openEditor();
            await importFile();
        },
        dialog: '.onboard-qs-import-dialog-overlay',
        emptyPart: '.onboard-qs-import-dialog__title',
        below: OVERLAY,
        focusAfter: '.onboard-qs-editor__import',
    },
    'the Markdown editor': {
        open: openMarkdownDialog,
        dialog: '.oqs-md-editor-backdrop',
        emptyPart: '.oqs-md-editor-title',
        focusAfter: '#object',
    },
    'the discard dialog over the Markdown editor': {
        open: async () => {
            await openMarkdownDialog();
            await page.keyboard.type('x');
            await page.keyboard.press('Escape');
        },
        dialog: '.oqs-confirm-discard-backdrop',
        emptyPart: '.oqs-confirm-discard-msg',
        below: '.oqs-md-editor-backdrop',
        focusAfter: '.oqs-md-tabbed-textarea',
    },
};

/**
 * Choose a file with one tour in the editor's Import, up to its dialog.
 *
 * @returns {Promise<void>} Resolves once the dialog shows.
 */
async function importFile() {
    const folder = await mkdtemp(path.join(tmpdir(), 'onboard-qs-'));
    const file = path.join(folder, 'tours.json');
    const tours = [{ tourId: 'x', tourName: 'Imported', steps: [] }];
    await writeFile(file, JSON.stringify({ version: 1, tours }));
    try {
        const [chooser] = await Promise.all([
            page.waitForFileChooser(),
            page.click('.onboard-qs-editor__import'),
        ]);
        await chooser.accept([file]);
        await page.waitForSelector('.onboard-qs-import-dialog-overlay');
    } finally {
        await rm(folder, { recursive: true });
    }
}

for (const [name, { open, dialog, emptyPart, below, focusAfter }] of Object.entries(DIALOGS)) {
    test(`no key gets out of ${name}, and Esc closes only that`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        for (const clickFirst of [false, true]) {
            const when = clickFirst ? 'after a click on an empty part' : 'just opened';
            await open();
            if (clickFirst) await page.click(emptyPart);
            assert.deepEqual(await pressHarmfulKeys(), [], when);
            assert.ok(await page.$(dialog), when);
            await page.keyboard.press('Escape');
            assert.equal(await page.$(dialog), null, when);
            if (below) assert.ok(await page.$(below), when);
            assert.equal(await hasFocus(focusAfter), true, when);
            assert.deepEqual(await page.evaluate(() => window.heard), [], when);
            await page.close();
        }
        page = null;
    });
}

test('an import leaves the focus in the editor', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor();
    await importFile();
    await page.click('.onboard-qs-import-dialog__confirm');
    assert.equal(await hasFocus('.onboard-qs-editor__import'), true);
    assert.deepEqual(await pressHarmfulKeys(), []);
});

test('during a preview no key reaches the page, and Esc ends only the preview', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor();
    await page.click(STEP(1));
    await page.click(PREVIEW);
    await page.waitForSelector('.driver-popover');
    assert.deepEqual(await pressHarmfulKeys(), []);
    for (const key of ['Tab', 'Enter', 'Space', 'ArrowRight']) await page.keyboard.press(key);
    assert.deepEqual(await page.evaluate(() => [window.heard, window.objectClicks]), [[], 0]);
    await page.keyboard.down('Escape');
    await page.keyboard.down('Escape'); // Puppeteer sends the second as a repeat
    await page.keyboard.up('Escape');
    assert.equal(await page.$('.driver-popover'), null);
    assert.equal(await state(), 'open');
    assert.equal(await page.$eval(OVERLAY, (overlay) => overlay.style.display), '');
    assert.equal(await hasFocus(PREVIEW), true);
    await page.keyboard.press('Escape');
    assert.equal(await state(), 'closed');
    assert.deepEqual(await page.evaluate(() => window.heard), []);
});

test("a linked copy's read-only editor holds the keys too", async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor({ qExtendsId: 'master' });
    assert.deepEqual(await pressHarmfulKeys(), []);
    await page.click(STEP(1));
    assert.deepEqual(await pressHarmfulKeys(), []);
    await page.keyboard.press('Escape');
    assert.equal(await state(), 'closed');
});

test('fields work as before: typing, copy, paste, undo and the Markdown shortcuts', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor();
    await page.click(STEP(1));
    const title = '.onboard-qs-editor__step-title';
    /**
     * Press a shortcut of the browser's, as the platform's own keys do.
     *
     * @param {string} key - The key.
     * @param {string} command - What the browser does for it.
     */
    const press = (key, command) => page.keyboard.press(key, { commands: [command] });
    const text = (selector) => page.$eval(selector, (field) => field.value);

    await page.click(title);
    await press('KeyA', 'selectAll');
    await page.keyboard.type('one two');
    assert.equal(await text(title), 'one two');
    await page.keyboard.press('Backspace');
    assert.equal(await text(title), 'one tw');
    await press('KeyA', 'selectAll');
    await press('KeyC', 'copy');
    await page.keyboard.press('End');
    await press('KeyV', 'paste');
    assert.equal(await text(title), 'one twone tw');
    await press('KeyZ', 'undo');
    assert.equal(await text(title), 'one tw');
    assert.deepEqual(await page.evaluate(() => window.heard), []);

    const description = '.oqs-md-tabbed-textarea';
    await page.click(description);
    await page.keyboard.type('bold');
    await press('KeyA', 'selectAll');
    await page.keyboard.down('Control');
    await page.keyboard.press('b');
    await page.keyboard.up('Control');
    assert.equal(await text(description), '**bold**');
    await page.keyboard.press('Enter');
    assert.match(await text(description), /\n/);
    assert.deepEqual(await page.evaluate(() => window.heard), []);
});

test('Tab goes round in the editor and in its dialogs', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor();
    /** Press Shift and Tab. */
    const shiftTab = async () => {
        await page.keyboard.down('Shift');
        await page.keyboard.press('Tab');
        await page.keyboard.up('Shift');
    };
    await page.keyboard.press('Tab');
    assert.equal(await hasFocus(EXPORT), true);
    await shiftTab();
    const last = await page.evaluate(() => document.activeElement.className);
    assert.match(last, /tour-progress-text/);
    await page.keyboard.press('Tab');
    assert.equal(await hasFocus(EXPORT), true);
    // In between, the browser moves it
    await page.keyboard.press('Tab');
    assert.equal(await hasFocus('.onboard-qs-editor__import'), true);
    await shiftTab();

    // From the editor itself, backwards
    await page.$eval(OVERLAY, (overlay) => overlay.focus());
    await shiftTab();
    assert.equal(await page.evaluate(() => document.activeElement.className), last);

    // A group of radio buttons is one stop, whichever is chosen
    await importFile();
    await page.click('input[value="addToExisting"]');
    await shiftTab();
    assert.equal(await hasFocus('.onboard-qs-import-dialog__cancel'), true);
    await page.keyboard.press('Tab');
    assert.equal(await hasFocus('input[value="addToExisting"]'), true);
    assert.deepEqual(await page.evaluate(() => window.heard), []);
});

test('the focus stays on a control that is drawn again', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor();
    assert.equal(await hasFocus(OVERLAY), true);
    /**
     * Press Enter on a control.
     *
     * @param {string} selector - The control.
     */
    const enterOn = async (selector) => {
        await page.focus(selector);
        await page.keyboard.press('Enter');
    };
    const up = '[data-direction="up"]';
    // The button goes along with the step it moves
    await enterOn(`${STEP(2)} ${up}`);
    assert.equal(await hasFocus(`${STEP(1)} ${up}`), true);
    // At the top it is disabled
    await page.keyboard.press('Enter');
    assert.equal(await hasFocus(OVERLAY), true);
    const names = () =>
        page.$$eval('.onboard-qs-editor__step-title-preview', (all) =>
            all.map((name) => name.textContent.slice(-1)).join('')
        );
    assert.equal(await names(), 'CAB');

    await enterOn(ROW_BUTTON(0, 'clone-step'));
    assert.equal(await hasFocus(ROW_BUTTON(0, 'clone-step')), true);
    await enterOn('.onboard-qs-editor__add-step');
    assert.equal(await hasFocus('.onboard-qs-editor__add-step'), true);

    // Not on the next step's Delete
    await enterOn(ROW_BUTTON(0, 'delete-step'));
    assert.equal(await hasFocus(OVERLAY), true);

    await page.click(STEP(1));
    assert.equal(await hasFocus(OVERLAY), true);
    await page.focus('.onboard-qs-editor__step-selector-type');
    await page.select('.onboard-qs-editor__step-selector-type', 'css');
    assert.equal(await hasFocus('.onboard-qs-editor__step-selector-type'), true);

    await enterOn('.onboard-qs-editor__clone-tour[data-tour-index="0"]');
    assert.equal(await hasFocus('.onboard-qs-editor__clone-tour[data-tour-index="0"]'), true);
    await enterOn('.onboard-qs-editor__add-tour');
    assert.equal(await hasFocus('.onboard-qs-editor__add-tour'), true);
    await enterOn('.onboard-qs-editor__delete-tour[data-tour-index="0"]');
    assert.equal(await hasFocus(OVERLAY), true);
    assert.deepEqual(await page.evaluate(() => window.heard), []);
});

test('a held Enter clicks a button in the editor once', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor();
    await page.focus('.onboard-qs-editor__add-step');
    for (let i = 0; i < 4; i += 1) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.equal(await page.$$eval('.onboard-qs-editor__step-item', (all) => all.length), 4);
    // In a field, a key repeats
    await page.click(STEP(3));
    await page.click('.oqs-md-tabbed-textarea');
    for (let i = 0; i < 3; i += 1) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.equal(await page.$eval('.oqs-md-tabbed-textarea', (field) => field.value), '\n\n\n');
});

test('when the page takes the focus, keys do nothing there, and bring it back', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor();
    const steal = () => page.focus('#object');
    for (const key of ['Enter', 'Space', 'Delete', 'a', 'Tab']) {
        await steal();
        await page.keyboard.press(key);
        assert.equal(
            await page.$eval(OVERLAY, (overlay) => overlay.contains(document.activeElement)),
            true,
            key
        );
    }
    await steal();
    await page.keyboard.press('Escape');
    assert.equal(await state(), 'closed');
    assert.deepEqual(await page.evaluate(() => [window.heard, window.objectClicks]), [[], 0]);
});

test("the browser's own shortcuts are left to it", async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openSheet();
    await page.evaluate(() => {
        // Before the editor's own listener, and read after it
        window.prevented = [];
        window.addEventListener(
            'keydown',
            (e) => setTimeout(() => window.prevented.push(`${e.key} ${e.defaultPrevented}`)),
            true
        );
        const read = async () => ({ tours: [] });
        return window.onboard.openTourEditor({
            layout: { tours: [] },
            model: { getProperties: read },
            app: {},
            sheetObjects: [],
        });
    });
    for (const focus of [OVERLAY, '#object']) {
        const prevented = await page.evaluate(async (focus) => {
            window.prevented.length = 0;
            for (const init of [
                { key: 'r', metaKey: true },
                { key: 'r', ctrlKey: true },
                { key: 'F5' },
                { key: 'F12' },
                { key: 'ArrowLeft', altKey: true },
            ]) {
                const target = document.querySelector(focus);
                target.focus();
                target.dispatchEvent(
                    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
                );
            }
            await new Promise((resolve) => setTimeout(resolve, 20));
            return window.prevented;
        }, focus);
        assert.deepEqual(
            prevented,
            ['r false', 'r false', 'F5 false', 'F12 false', 'ArrowLeft false'],
            focus
        );
    }
    assert.deepEqual(await page.evaluate(() => window.heard), []);
});

/** The ways to close the editor with a key that is then held down. */
const HELD = {
    Escape: async () => {},
    Enter: () => page.focus('.onboard-qs-editor__cancel'),
};

for (const [key, prepare] of Object.entries(HELD)) {
    test(`when the editor closes the page gets the keys and the focus back: a held ${key}`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openSheet();
        const before = await listeners();
        await page.close();
        await openEditor();
        await prepare();
        await page.keyboard.down(key);
        assert.equal(await state(), 'closed');
        assert.equal(await hasFocus('#object'), true);
        // The object has the focus, and Enter would click it
        await page.keyboard.down(key);
        await page.keyboard.down(key);
        await page.keyboard.up(key);
        assert.deepEqual(await page.evaluate(() => [window.heard, window.objectClicks]), [[], 0]);
        assert.deepEqual(await listeners(), before);

        await page.keyboard.press('Delete');
        await page.keyboard.press('Enter');
        assert.deepEqual(await page.evaluate(() => [window.heard.join(), window.objectClicks]), [
            'keydown Delete,keyup Delete,keydown Enter,keypress Enter,keyup Enter',
            1,
        ]);
    });
}

test('a new key press after closing is the page’s, though the last key never told of its release', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openSheet();
    const before = await listeners();
    await page.close();
    await openEditor();
    await page.keyboard.down('Escape');
    assert.equal(await state(), 'closed');
    await page.keyboard.press('Delete');
    assert.deepEqual(await page.evaluate(() => window.heard), ['keydown Delete', 'keyup Delete']);
    assert.deepEqual(await listeners(), before);
});

test('the keys are held while the editor is still reading the tours', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openSheet();
    await page.evaluate(() => {
        const layout = { tours: [{ tourId: 't', tourName: 'T', steps: [] }] };
        window.onboard.openTourEditor({
            layout,
            model: {
                getProperties: () =>
                    new Promise((resolve) => {
                        window.answer = () => resolve(layout);
                    }),
            },
            app: {},
            sheetObjects: [],
        });
    });
    assert.deepEqual(await pressHarmfulKeys(), []);
    await page.keyboard.press('Escape');
    assert.equal(await state(), 'open');
    await page.evaluate(() => window.answer());
    await page.waitForSelector('.onboard-qs-editor__tour-item');
    await page.keyboard.press('Escape');
    assert.equal(await state(), 'closed');
});

test('an editor taken off the page by something else gives the keys back', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openSheet();
    const before = await listeners();
    await page.close();
    await openEditor();
    await page.$eval(OVERLAY, (overlay) => overlay.remove());
    await page.keyboard.press('Delete');
    assert.deepEqual(await page.evaluate(() => window.heard), ['keydown Delete', 'keyup Delete']);
    assert.deepEqual(await listeners(), before);
});

test('an editor that cannot be drawn gives the page back', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openSheet();
    const before = await listeners();
    const failed = await page.evaluate(async () => {
        const layout = { tours: [{ tourId: 't', tourName: 'T', steps: [null] }] };
        try {
            await window.onboard.openTourEditor({
                layout,
                model: { getProperties: async () => ({}) },
                app: {},
                sheetObjects: [],
            });
            return false;
        } catch {
            return true;
        }
    });
    assert.equal(failed, true);
    assert.equal(await state(), 'closed');
    assert.equal(await hasFocus('#object'), true);
    assert.deepEqual(await listeners(), before);
});

test('Esc that ends an input method’s text closes nothing', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor();
    await page.click(STEP(1));
    await page.focus('.onboard-qs-editor__step-title');
    await page.evaluate(() => {
        document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })
        );
    });
    assert.equal(await state(), 'open');
    assert.deepEqual(await page.evaluate(() => window.heard), []);
});

test('a tour that runs on top of the editor keeps its keys', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor();
    await page.evaluate(() => {
        const popover = document.createElement('div');
        popover.className = 'driver-popover';
        popover.innerHTML = '<button>Next</button>';
        document.body.append(popover);
        popover.firstChild.focus();
        window.heard.length = 0;
    });
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => window.heard), ['keydown Escape', 'keyup Escape']);
    assert.equal(await state(), 'open');
});
