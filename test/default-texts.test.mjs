/**
 * Tests for the texts a new Onboard.qs object or tour starts with (#382):
 * the start buttons, the step buttons and the progress text come in the
 * Sense UI language that nebula's translator gives, and in English for a
 * language Onboard.qs has no texts in.
 *
 * It bundles the real src/index.js, with nebula's hooks, driver.js and
 * DOMPurify stubbed, and reads what supernova() returns: the properties a
 * new object gets and the property panel's defaults for a new tour.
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
const indexPath = path.join(root, 'src', 'index.js');
const textsPath = path.join(root, 'src', 'util', 'default-texts.js');
const fakeDriverPath = path.join(here, 'support', 'fake-driver.js');
const purifyStubPath = path.join(here, 'support', 'dompurify-stub.js');

let bundle;

before(async () => {
    const outfile = path.join(
        await mkdtemp(path.join(os.tmpdir(), 'onboard-qs-test-')),
        'index.mjs'
    );
    await esbuild.build({
        stdin: {
            contents: [
                `export { default as supernova } from ${JSON.stringify(indexPath)};`,
                `export * from ${JSON.stringify(textsPath)};`,
            ].join('\n'),
            resolveDir: root,
        },
        bundle: true,
        format: 'esm',
        platform: 'node',
        outfile,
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
                            'useElement',
                            'useLayout',
                            'useEffect',
                            'useApp',
                            'useModel',
                            'useRef',
                            'useState',
                            'useOptions',
                        ]
                            .map((hook) => `export const ${hook} = () => undefined;`)
                            .join('\n'),
                        loader: 'js',
                    }));
                    build.onResolve({ filter: /^driver\.js$/ }, () => ({ path: fakeDriverPath }));
                    build.onResolve({ filter: /^dompurify$/ }, () => ({ path: purifyStubPath }));
                },
            },
        ],
    });
    bundle = await import(pathToFileURL(outfile).href);
});

/**
 * Find an item of the property panel definition by its `ref`.
 *
 * @param {object} node - Part of the definition.
 * @param {string} ref - The item's ref.
 * @returns {object|undefined} The item.
 */
function findItem(node, ref) {
    if (!node || typeof node !== 'object') return undefined;
    if (node.ref === ref && 'defaultValue' in node) return node;
    for (const value of Object.values(node)) {
        const found = findItem(value, ref);
        if (found) return found;
    }
    return undefined;
}

/**
 * What a new object starts with, and the panel's defaults for a new tour,
 * with the Sense UI in a given language.
 *
 * @param {object} [galaxy] - The galaxy nebula passes, with its translator.
 * @returns {object} The texts.
 */
function startTexts(galaxy) {
    const definition = bundle.supernova(galaxy);
    const props = definition.qae.properties;
    const panel = definition.ext.definition;
    const tour = props.tours[0];
    const panelDefault = (ref) => findItem(panel, ref)?.defaultValue;
    return {
        object: [props.widget.buttonText, props.widget.toolbarButtonText],
        demoTour: [tour.nextBtnText, tour.prevBtnText, tour.doneBtnText, tour.progressText],
        panelObject: [panelDefault('widget.buttonText'), panelDefault('widget.toolbarButtonText')],
        panelTour: [
            panelDefault('nextBtnText'),
            panelDefault('prevBtnText'),
            panelDefault('doneBtnText'),
            panelDefault('progressText'),
        ],
    };
}

/**
 * A galaxy whose translator says the Sense UI is in a given language.
 *
 * @param {string} locale - The locale.
 * @returns {object} The galaxy.
 */
const galaxyIn = (locale) => ({ translator: { language: () => locale } });

test('a new object and tour, made in a Swedish Sense UI, start with Swedish texts', () => {
    const texts = startTexts(galaxyIn('sv-SE'));
    assert.deepEqual(texts.object, ['Starta guide', 'Starta guide']);
    assert.deepEqual(texts.demoTour, ['Nästa', 'Föregående', 'Klar', '{{current}} av {{total}}']);
    assert.deepEqual(texts.panelObject, texts.object);
    assert.deepEqual(texts.panelTour, texts.demoTour);
});

test('a language Onboard.qs has no texts in gives English, and no language keeps it', () => {
    const english = {
        object: ['Start Tour', 'Start Tour'],
        demoTour: ['Next', 'Previous', 'Done', '{{current}} of {{total}}'],
        panelObject: ['Start Tour', 'Start Tour'],
        panelTour: ['Next', 'Previous', 'Done', '{{current}} of {{total}}'],
    };
    assert.deepEqual(startTexts(galaxyIn('pt-BR')), english);
    assert.deepEqual(startTexts(galaxyIn('')), english);
    assert.deepEqual(startTexts({}), english);
});

test('a galaxy without a language leaves the language set earlier in place', () => {
    const swedish = startTexts(galaxyIn('sv-SE'));
    assert.deepEqual(swedish.object, ['Starta guide', 'Starta guide']);
    assert.deepEqual(startTexts({}), swedish);
    assert.deepEqual(startTexts(galaxyIn('')), swedish);
    assert.deepEqual(startTexts({ translator: {} }), swedish);
    assert.equal(bundle.defaultTexts().next, 'Nästa');
    bundle.setTextLanguage('en');
});

test('locales map to the language of their texts', () => {
    const cases = {
        'sv-SE': 'sv',
        SV: 'sv',
        de_DE: 'de',
        'fr-CA': 'fr',
        'es-419': 'es',
        'en-GB': 'en',
        'pt-BR': 'en',
        constructor: 'en',
        undefined: 'en',
    };
    for (const [locale, language] of Object.entries(cases)) {
        assert.equal(
            bundle.textLanguage(locale === 'undefined' ? undefined : locale),
            language,
            locale
        );
    }
});

test('every language has all five texts, and its progress text both placeholders', () => {
    const keys = Object.keys(bundle.DEFAULT_TEXTS.en).sort();
    assert.equal(keys.length, 5);
    for (const [language, texts] of Object.entries(bundle.DEFAULT_TEXTS)) {
        assert.deepEqual(Object.keys(texts).sort(), keys, language);
        for (const text of Object.values(texts)) assert.ok(text.trim(), language);
        assert.match(texts.progress, /\{\{current\}\}.*\{\{total\}\}/, language);
    }
});
