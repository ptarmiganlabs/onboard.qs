/**
 * Tests for the tour editor, with the real src/ui/tour-editor.js in headless
 * Chrome and a fake model: the "Remember 'seen' for" setting (#374), when the
 * field is shown, what it starts at and what Save stores; the same for "When
 * the tour ends" (#364); a linked copy of a master item, whose tours are
 * shown read-only (#375); and the buttons that move and clone a step.
 *
 * It uses the puppeteer that md-to-pdf brings in, and the tests are skipped
 * when that or its Chrome isn't there.
 *
 * Run with `npm test`.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const editorPath = path.join(root, 'src', 'ui', 'tour-editor.js');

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
                `export { openTourEditor, saveToModel } from ${JSON.stringify(editorPath)};`,
                `export { wrapExpressions } from ${JSON.stringify(path.join(root, 'src', 'util', 'expressions.js'))};`,
                `export { setTextLanguage } from ${JSON.stringify(path.join(root, 'src', 'util', 'default-texts.js'))};`,
            ].join('\n'),
            resolveDir: root,
        },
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

/**
 * Open the editor on a fresh page with the given tours.
 *
 * @param {object[]} tours - Tour configurations.
 * @returns {Promise<void>} Resolves once the editor is open.
 */
async function openEditor(tours) {
    page = await browser.newPage();
    await page.setContent('<!DOCTYPE html><html><body></body></html>');
    await page.addScriptTag({ content: bundle });
    await page.evaluate(async (tours) => {
        window.saved = [];
        const model = {
            getProperties: async () => ({ tours: JSON.parse(JSON.stringify(tours)) }),
            setProperties: async (props) => window.saved.push(props),
            getLayout: async () => ({ tours }),
        };
        await window.onboardEditor.openTourEditor({
            layout: { tours },
            model,
            app: {},
            sheetObjects: [],
        });
    }, tours);
}

/**
 * Read the field's state in the editor.
 *
 * @returns {Promise<{shown: boolean, value: string}>} Whether the field is shown, and its value.
 */
const seenScopeField = () =>
    page.evaluate(() => {
        const field = document.querySelector('.onboard-qs-editor__tour-seen-scope-field');
        const select = document.querySelector('.onboard-qs-editor__tour-seen-scope');
        return { shown: field.style.display !== 'none', value: select.value };
    });

/**
 * Set a checkbox or select in the editor, as a user does.
 *
 * @param {string} selector - The control.
 * @param {boolean|string} value - The checked state or value.
 * @returns {Promise<void>} Resolves once the change has been handled.
 */
const set = (selector, value) =>
    page.evaluate(
        (selector, value) => {
            const control = document.querySelector(selector);
            if (typeof value === 'boolean') control.checked = value;
            else control.value = value;
            control.dispatchEvent(new Event('change', { bubbles: true }));
        },
        selector,
        value
    );

/**
 * Select a tour in the editor's list.
 *
 * @param {number} index - The tour's index.
 * @returns {Promise<void>} Resolves once its settings are shown.
 */
const pick = (index) =>
    page.click(
        `.onboard-qs-editor__tour-item[data-tour-index="${index}"] .onboard-qs-editor__tour-item-name`
    );

/**
 * A tour with one standalone step.
 *
 * @param {string} tourId - Tour ID.
 * @param {object} [settings] - Settings to add.
 * @returns {object} The tour.
 */
const tour = (tourId, settings = {}) => ({
    tourId,
    tourName: tourId,
    tourVersion: 1,
    steps: [{ selectorType: 'none', popoverTitle: 'Only step' }],
    ...settings,
});

test('Remember "seen" for shows only for an auto-started tour shown once, as in the property panel', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([
        tour('plain', { autoStart: true }),
        tour('app', { autoStart: true, showOnce: true, seenScope: 'app' }),
        tour('everyTime', { autoStart: true, showOnce: false }),
        tour('button', { autoStart: false, showOnce: true }),
    ]);
    try {
        // A tour saved without the setting is remembered per sheet
        assert.deepEqual(await seenScopeField(), { shown: true, value: 'sheet' });
        await set('.onboard-qs-editor__tour-showonce', false);
        assert.equal((await seenScopeField()).shown, false);
        await set('.onboard-qs-editor__tour-showonce', true);
        assert.equal((await seenScopeField()).shown, true);
        await set('.onboard-qs-editor__tour-autostart', false);
        assert.equal((await seenScopeField()).shown, false);
        await set('.onboard-qs-editor__tour-autostart', true);
        assert.equal((await seenScopeField()).shown, true);

        await pick(1);
        assert.deepEqual(await seenScopeField(), { shown: true, value: 'app' });
        await pick(2);
        assert.equal((await seenScopeField()).shown, false);
        await pick(3);
        assert.equal((await seenScopeField()).shown, false);
    } finally {
        await page.close();
    }
});

test('the choice is kept when switching tours, and Save stores it', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([
        tour('news', { autoStart: true, showOnce: true }),
        tour('other', { autoStart: true, showOnce: true, seenScope: 'app' }),
    ]);
    try {
        await set('.onboard-qs-editor__tour-seen-scope', 'app');
        await pick(1);
        await set('.onboard-qs-editor__tour-seen-scope', 'sheet');
        await pick(0);
        assert.equal((await seenScopeField()).value, 'app');

        await page.click('.onboard-qs-editor__save');
        await page.waitForFunction(() => window.saved.length > 0);
        const stored = await page.evaluate(() =>
            window.saved.at(-1).tours.map((t) => [t.tourId, t.seenScope])
        );
        assert.deepEqual(stored, [
            ['news', 'app'],
            ['other', 'sheet'],
        ]);
    } finally {
        await page.close();
    }
});

/**
 * A tour whose second step sets a variable.
 *
 * @param {string} tourId - Tour ID.
 * @param {object} [settings] - Settings to add.
 * @returns {object} The tour.
 */
const tourWithActions = (tourId, settings = {}) => {
    const plain = tour(tourId, settings);
    const actions = [{ type: 'setVariable', variable: 'vYear', value: '1' }];
    return { ...plain, steps: [...plain.steps, { ...plain.steps[0], actions }] };
};

const WHEN_TOUR_ENDS = '.onboard-qs-editor__tour-when-ends';

/**
 * Read "When the tour ends" in the editor.
 *
 * @returns {Promise<string|null>} Its value, or null if it isn't there.
 */
const whenTourEnds = () =>
    page.evaluate((selector) => document.querySelector(selector)?.value ?? null, WHEN_TOUR_ENDS);

test('When the tour ends shows for a tour with step actions, and puts back unless it says keep (#364)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([
        tour('plain', { whenTourEnds: 'keep' }),
        tourWithActions('before'),
        tourWithActions('restore', { whenTourEnds: 'restore' }),
        tourWithActions('keep', { whenTourEnds: 'keep' }),
        tourWithActions('later', { whenTourEnds: 'askTheUser' }),
    ]);
    try {
        const shown = [];
        for (let i = 0; i < 5; i += 1) {
            await pick(i);
            shown.push(await whenTourEnds());
        }
        assert.deepEqual(shown, [null, 'restore', 'restore', 'keep', 'restore']);

        // It appears with the tour's first action
        await pick(0);
        await page.click('.onboard-qs-editor__step-item[data-step-index="0"]');
        await page.click('.onboard-qs-editor__action-add');
        await pick(0);
        assert.equal(await whenTourEnds(), 'keep');
    } finally {
        await page.close();
    }
});

test('When the tour ends is kept when switching tours, and Save stores what was chosen (#364)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([
        tourWithActions('chosen'),
        tourWithActions('back', { whenTourEnds: 'keep' }),
        tourWithActions('untouched'),
        tourWithActions('later', { whenTourEnds: 'askTheUser' }),
    ]);
    try {
        await set(WHEN_TOUR_ENDS, 'keep');
        await pick(1);
        await set(WHEN_TOUR_ENDS, 'restore');
        await pick(0);
        assert.equal(await whenTourEnds(), 'keep');
        await page.click('.onboard-qs-editor__add-tour');

        await page.click('.onboard-qs-editor__save');
        await page.waitForFunction(() => window.saved.length > 0);
        assert.deepEqual(
            await page.evaluate(() => window.saved.at(-1).tours.map((t) => t.whenTourEnds ?? null)),
            // A value from a later version is left for it, and a new tour puts back
            ['keep', 'restore', null, 'askTheUser', 'restore']
        );
    } finally {
        await page.close();
    }
});

/**
 * Three steps as a saved tour can hold them, one of them with everything the
 * editor must carry along: Qlik's cId, actions, waitForRedraw and a key from
 * a later version.
 *
 * @returns {object[]} The steps.
 */
const threeSteps = () => [
    { cId: 'c1', selectorType: 'none', popoverTitle: 'One' },
    {
        cId: 'c2',
        selectorType: 'object',
        targetObjectId: 'chart1',
        popoverTitle: "='Two ' & Year(Today())",
        actions: [{ type: 'setVariable', variable: 'vYear', value: '1' }],
        waitForRedraw: true,
        fromLaterVersion: { kept: true },
    },
    { cId: 'c3', selectorType: 'css', customCssSelector: '#three', popoverTitle: 'Three' },
];

/**
 * Click a button in a step's row.
 *
 * @param {number} index - The step's index.
 * @param {string} button - Selector of the button.
 * @returns {Promise<void>} Resolves once the click has been handled.
 */
const clickStepButton = (index, button) =>
    page.click(`.onboard-qs-editor__step-item[data-step-index="${index}"] ${button}`);

/**
 * Read the step list.
 *
 * @returns {Promise<{numbers: string[], titles: string[], selected: number, detail: string|null}>}
 *   The numbers and titles shown, the index of the selected row (-1 if there is none), and the
 *   title in the step's details.
 */
const stepList = () =>
    page.evaluate(() => {
        const rows = [...document.querySelectorAll('.onboard-qs-editor__step-item')];
        const text = (row, part) =>
            row.querySelector(`.onboard-qs-editor__step-${part}`).textContent;
        return {
            numbers: rows.map((row) => text(row, 'number')),
            titles: rows.map((row) => text(row, 'title-preview').replace(' — ', '')),
            selected: rows.findIndex((row) =>
                row.classList.contains('onboard-qs-editor__step-item--selected')
            ),
            detail: document.querySelector('.onboard-qs-editor__step-title')?.value ?? null,
        };
    });

/**
 * Save, and read the first tour's steps as they were stored, without the
 * wrapping that formulas get.
 *
 * @returns {Promise<object[]>} The steps.
 */
const saveSteps = async () => {
    await page.click('.onboard-qs-editor__save');
    await page.waitForFunction(() => window.saved.length > 0);
    return page.evaluate(() => window.saved.at(-1).tours[0].steps);
};

test('Move up and Move down move a step one place, select it and keep all it holds', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const [one, two, three] = threeSteps();
    await openEditor([tour('moves', { steps: [one, two, three] })]);
    try {
        await clickStepButton(1, '[data-direction="down"]');
        assert.deepEqual(await stepList(), {
            numbers: ['1', '2', '3'],
            titles: ['One', 'Three', two.popoverTitle],
            selected: 2,
            detail: two.popoverTitle,
        });
        await clickStepButton(2, '[data-direction="up"]');
        await clickStepButton(1, '[data-direction="up"]');
        assert.deepEqual(await stepList(), {
            numbers: ['1', '2', '3'],
            titles: [two.popoverTitle, 'One', 'Three'],
            selected: 0,
            detail: two.popoverTitle,
        });

        const stored = await saveSteps();
        assert.deepEqual(
            stored.map((step) => step.cId),
            ['c2', 'c1', 'c3']
        );
        // The title is a formula, so Save wraps it
        const { popoverTitle, ...rest } = stored[0];
        const { popoverTitle: title, ...expected } = two;
        assert.deepEqual(rest, expected);
        assert.ok(JSON.stringify(popoverTitle).includes(title));
        assert.deepEqual(stored.slice(1), [one, three]);
    } finally {
        await page.close();
    }
});

test('a step can not be moved past either end of the list', async (t) => {
    if (unavailable) return t.skip(unavailable);
    await openEditor([tour('ends', { steps: threeSteps() }), tour('single')]);
    const disabled = () =>
        page.evaluate(() =>
            [...document.querySelectorAll('.onboard-qs-editor__move-step')].map((b) => b.disabled)
        );
    try {
        assert.deepEqual(await disabled(), [true, false, false, false, false, true]);
        await pick(1);
        assert.deepEqual(await disabled(), [true, true]);
    } finally {
        await page.close();
    }
});

test('Clone puts a copy of the step after it and selects the copy, without the cId', async (t) => {
    if (unavailable) return t.skip(unavailable);
    const [one, two, three] = threeSteps();
    await openEditor([tour('clones', { steps: [one, two, three] })]);
    try {
        await clickStepButton(1, '.onboard-qs-editor__clone-step');
        const { titles, selected } = await stepList();
        assert.deepEqual(titles, ['One', two.popoverTitle, two.popoverTitle, 'Three']);
        assert.equal(selected, 2);
        const stored = await saveSteps();
        assert.deepEqual(
            stored.map((step) => step.cId),
            ['c1', 'c2', undefined, 'c3']
        );
        assert.deepEqual(stored[2].actions, two.actions);
    } finally {
        await page.close();
    }
});

/**
 * Open the editor for a linked copy of a master item, as Sense gives it: the
 * layout has the master's tours with their formulas evaluated, the copy's own
 * properties have no tours, and its effective properties have the master's.
 *
 * @param {'layout'|'properties'} linkIn - Where the link to the master shows.
 * @param {'reads'|'fails'|'missing'} [effective] - Whether the effective properties are read,
 *   reading them fails, or the model has no getEffectiveProperties().
 * @returns {Promise<void>} Resolves once the editor is open.
 */
async function openLinkedEditor(linkIn, effective = 'reads') {
    page = await browser.newPage();
    await page.setContent('<!DOCTYPE html><html><body></body></html>');
    await page.addScriptTag({ content: bundle });
    await page.evaluate(
        async (linkIn, effective) => {
            window.saved = [];
            const master = [
                {
                    tourId: 'news',
                    tourName: 'News',
                    showCondition: '=Count({1} Version) > 0',
                    tourVersion: '=Max({1} ReleaseSeq)',
                    steps: [{ selectorType: 'none', popoverTitle: "='Version ' & Max(Version)" }],
                },
            ];
            const stored = JSON.parse(JSON.stringify(master));
            window.onboardEditor.wrapExpressions(stored);
            const evaluated = [
                {
                    tourId: 'news',
                    tourName: 'News',
                    showCondition: '-1',
                    tourVersion: 7,
                    steps: [{ selectorType: 'none', popoverTitle: 'Version 7' }],
                },
            ];
            const link = { qExtendsId: 'master1' };
            const model = {
                getProperties: async () => ({
                    qInfo: { qId: 'copy1', qType: 'onboard-qs' },
                    ...(linkIn === 'properties' ? link : {}),
                }),
                getEffectiveProperties: async () => {
                    if (effective === 'fails') throw new Error('Engine session closed');
                    return { tours: JSON.parse(JSON.stringify(stored)) };
                },
                setProperties: async (props) => window.saved.push(props),
            };
            if (effective === 'missing') delete model.getEffectiveProperties;
            await window.onboardEditor.openTourEditor({
                layout: {
                    qInfo: { qId: 'copy1' },
                    ...(linkIn === 'layout' ? link : {}),
                    tours: evaluated,
                },
                model,
                app: {},
                sheetObjects: [],
            });
        },
        linkIn,
        effective
    );
}

/**
 * Read what a linked copy's editor offers.
 *
 * @returns {Promise<object>} The notice, the header buttons, the formulas shown and the controls.
 */
const linkedEditor = () =>
    page.evaluate(() => {
        const q = (selector) => document.querySelector(selector);
        const body = [
            ...document.querySelectorAll(
                '.onboard-qs-editor__body :is(input, textarea, select, button)'
            ),
        ];
        return {
            notice: q('.onboard-qs-editor__linked-notice')?.textContent.includes('Master items'),
            header: [...document.querySelectorAll('.onboard-qs-editor__header-actions button')].map(
                (b) => b.textContent.trim()
            ),
            showCondition: q('.onboard-qs-editor__tour-show-condition').value,
            enabled: body.filter((c) => !c.disabled).map((c) => c.className),
            controls: body.length,
        };
    });

for (const linkIn of ['layout', 'properties']) {
    test(`a linked copy's tours show the master's formulas, read-only, with no Save (link in ${linkIn}, #375)`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openLinkedEditor(linkIn);
        try {
            const shown = await linkedEditor();
            assert.equal(shown.notice, true);
            assert.deepEqual(
                shown.header.map((label) => label.replace(/^\W+/, '')),
                ['Export', 'Close']
            );
            assert.equal(shown.showCondition, '=Count({1} Version) > 0');
            assert.ok(shown.controls > 5, `only ${shown.controls} controls`);
            assert.deepEqual(shown.enabled, []);

            // Picking a step still works, with its formula shown and locked
            await page.click('.onboard-qs-editor__step-item[data-step-index="0"]');
            const step = await page.evaluate(() => {
                const title = document.querySelector('.onboard-qs-editor__step-title');
                const enabled = [
                    ...document.querySelectorAll(
                        '.onboard-qs-editor__body :is(input, textarea, select, button)'
                    ),
                ]
                    .filter((c) => !c.disabled)
                    .map((c) => c.className);
                return { title: title.value, locked: title.disabled, enabled };
            });
            assert.equal(step.title, "='Version ' & Max(Version)");
            assert.equal(step.locked, true);
            // Only Preview step and the description's Write and Preview tabs
            assert.ok(
                step.enabled.some((c) => c.includes('onboard-qs-editor__preview-step')),
                step.enabled.join(' | ')
            );
            assert.ok(
                step.enabled.every(
                    (c) =>
                        c.includes('onboard-qs-editor__preview-step') ||
                        c.includes('oqs-md-tabbed-tab')
                ),
                step.enabled.join(' | ')
            );

            // The description's Preview tab switches to the rendered view
            const previewTab = await page.evaluate(() => {
                const tab = [...document.querySelectorAll('.oqs-md-tabbed-tab')].find(
                    (b) => b.textContent === 'Preview'
                );
                if (!tab) return 'no tab';
                tab.click();
                return tab.classList.contains('oqs-md-tabbed-tab--active');
            });
            assert.equal(previewTab, true);

            // Close, with nothing to discard and nothing saved
            await page.click('.onboard-qs-editor__cancel');
            const after = await page.evaluate(() => ({
                open: !!document.getElementById('onboard-qs-editor-overlay'),
                saved: window.saved.length,
            }));
            assert.deepEqual(after, { open: false, saved: 0 });
        } finally {
            await page.close();
        }
    });
}

for (const effective of ['fails', 'missing']) {
    test(`a linked copy whose formulas can't be read says so, and offers no Export (getEffectiveProperties ${effective}, #375)`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        await openLinkedEditor('layout', effective);
        try {
            const shown = await page.evaluate(() => ({
                notice: document.querySelector('.onboard-qs-editor__linked-notice').textContent,
                header: [
                    ...document.querySelectorAll('.onboard-qs-editor__header-actions button'),
                ].map((b) => b.textContent.trim()),
            }));
            assert.match(shown.notice, /couldn't be read/);
            assert.deepEqual(shown.header, ['Close']);
        } finally {
            await page.close();
        }
    });
}

test('Save refuses a linked copy, whether the link is in its layout, its properties or the editor (#375)', async (t) => {
    if (unavailable) return t.skip(unavailable);
    page = await browser.newPage();
    await page.setContent('<!DOCTYPE html><html><body></body></html>');
    await page.addScriptTag({ content: bundle });
    try {
        const saved = await page.evaluate(async () => {
            const tours = [{ tourId: 'news', tourName: 'News', steps: [] }];
            const run = async ({ layout = {}, props = {}, readOnly = false }) => {
                const writes = [];
                const model = {
                    getProperties: async () => ({ ...props }),
                    setProperties: async (p) => writes.push(p),
                };
                const result = await window.onboardEditor.saveToModel(
                    model,
                    layout,
                    tours,
                    readOnly
                );
                return `${result}:${writes.length}`;
            };
            return {
                layout: await run({ layout: { qExtendsId: 'm1' } }),
                properties: await run({ props: { qExtendsId: 'm1' } }),
                editor: await run({ readOnly: true }),
                plain: await run({}),
            };
        });
        assert.deepEqual(saved, {
            layout: 'linked:0',
            properties: 'linked:0',
            editor: 'linked:0',
            plain: 'saved:1',
        });
    } finally {
        await page.close();
    }
});

for (const why of ['linked', 'failed']) {
    test(`when Save doesn't save (${why}), the editor stays open with the edits and says why`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        page = await browser.newPage();
        await page.setContent('<!DOCTYPE html><html><body></body></html>');
        await page.addScriptTag({ content: bundle });
        try {
            await page.evaluate(async (why) => {
                // The link shows only in the properties, and reading them
                // fails when the editor opens, so it opens editable
                let reads = 0;
                const model = {
                    getProperties: async () => {
                        reads += 1;
                        if (reads === 1) throw new Error('Engine busy');
                        return why === 'linked' ? { qExtendsId: 'master1' } : {};
                    },
                    setProperties: async () => {
                        throw new Error('Engine session closed');
                    },
                };
                await window.onboardEditor.openTourEditor({
                    layout: {
                        qInfo: { qId: 'obj1' },
                        tours: [{ tourId: 'news', tourName: 'News', steps: [] }],
                    },
                    model,
                    app: {},
                    sheetObjects: [],
                });
            }, why);
            await page.evaluate(() => {
                const name = document.querySelector('.onboard-qs-editor__tour-name-input');
                name.value = 'Renamed';
                name.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await page.click('.onboard-qs-editor__save');
            await page.waitForSelector('.onboard-qs-editor__save-error');
            const after = await page.evaluate(() => ({
                open: !!document.getElementById('onboard-qs-editor-overlay'),
                name: document.querySelector('.onboard-qs-editor__tour-name-input').value,
                message: document.querySelector('.onboard-qs-editor__save-error').textContent,
            }));
            assert.equal(after.open, true);
            assert.equal(after.name, 'Renamed');
            assert.match(
                after.message,
                why === 'linked' ? /linked to a master item/ : /try Save again/
            );
        } finally {
            await page.close();
        }
    });
}

for (const [locale, expected] of [
    ['sv-SE', ['Nästa', 'Föregående', 'Klar', '{{current}} av {{total}}']],
    ['pt-BR', ['Next', 'Previous', 'Done', '{{current}} of {{total}}']],
]) {
    test(`a new tour starts with its texts in the Sense UI language, and an empty text shows it too (${locale}, #382)`, async (t) => {
        if (unavailable) return t.skip(unavailable);
        page = await browser.newPage();
        await page.setContent('<!DOCTYPE html><html><body></body></html>');
        await page.addScriptTag({ content: bundle });
        try {
            await page.evaluate(async (locale) => {
                window.onboardEditor.setTextLanguage(locale);
                window.saved = [];
                const model = {
                    getProperties: async () => ({ qInfo: { qId: 'obj1' } }),
                    setProperties: async (props) => window.saved.push(props),
                };
                await window.onboardEditor.openTourEditor({
                    // A tour saved without its texts, as before they existed
                    layout: {
                        qInfo: { qId: 'obj1' },
                        tours: [{ tourId: 'old', tourName: 'Old', steps: [] }],
                    },
                    model,
                    app: {},
                    sheetObjects: [],
                });
            }, locale);
            const fields = () =>
                page.evaluate(() =>
                    [
                        '.onboard-qs-editor__tour-next-btn',
                        '.onboard-qs-editor__tour-prev-btn',
                        '.onboard-qs-editor__tour-done-btn',
                        '.onboard-qs-editor__tour-progress-text',
                    ].map((selector) => document.querySelector(selector).value)
                );
            assert.deepEqual(await fields(), expected);

            await page.click('.onboard-qs-editor__add-tour');
            assert.deepEqual(await fields(), expected);
            await page.click('.onboard-qs-editor__save');
            const tours = await page.evaluate(() => window.saved[0].tours);
            const added = tours[1];
            assert.deepEqual(
                [added.nextBtnText, added.prevBtnText, added.doneBtnText, added.progressText],
                expected
            );
            // The old tour's empty texts stay empty
            assert.equal(tours[0].nextBtnText, undefined);
        } finally {
            await page.close();
        }
    });
}
