/**
 * The texts a new Onboard.qs object or tour starts with, in the Sense UI
 * language: the start button, the step buttons and the progress text (#382).
 *
 * The language is set once, from nebula's translator, when the extension
 * loads. A text that was never saved falls back to the same language, so the
 * property panel, the tour editor and a running tour show the same text.
 * Languages not listed here get English.
 */

/** @type {Record<string, {startTour: string, next: string, previous: string, done: string, progress: string}>} */
export const DEFAULT_TEXTS = {
    en: {
        startTour: 'Start Tour',
        next: 'Next',
        previous: 'Previous',
        done: 'Done',
        progress: '{{current}} of {{total}}',
    },
    sv: {
        startTour: 'Starta guide',
        next: 'Nästa',
        previous: 'Föregående',
        done: 'Klar',
        progress: '{{current}} av {{total}}',
    },
    de: {
        startTour: 'Tour starten',
        next: 'Weiter',
        previous: 'Zurück',
        done: 'Fertig',
        progress: '{{current}} von {{total}}',
    },
    fr: {
        startTour: 'Démarrer la visite',
        next: 'Suivant',
        previous: 'Précédent',
        done: 'Terminé',
        progress: '{{current}} sur {{total}}',
    },
    es: {
        startTour: 'Iniciar recorrido',
        next: 'Siguiente',
        previous: 'Anterior',
        done: 'Finalizar',
        progress: '{{current}} de {{total}}',
    },
};

let currentLanguage = 'en';

/**
 * The language code the default texts use for a Sense locale, such as `sv`
 * for `sv-SE`, or `en` when there are no texts in that language.
 *
 * @param {string} [locale] - A locale, as nebula's `translator.language()` gives it.
 * @returns {string} A key of DEFAULT_TEXTS.
 */
export function textLanguage(locale) {
    const code = String(locale ?? '')
        .toLowerCase()
        .split(/[-_]/)[0];
    return Object.hasOwn(DEFAULT_TEXTS, code) ? code : 'en';
}

/**
 * Set the language of the default texts, from the Sense UI locale.
 *
 * @param {string} [locale] - A locale, as nebula's `translator.language()` gives it.
 * @returns {string} The language the default texts now use.
 */
export function setTextLanguage(locale) {
    currentLanguage = textLanguage(locale);
    return currentLanguage;
}

/**
 * The default texts, in the language set by setTextLanguage() or in the
 * language of a given locale.
 *
 * @param {string} [locale] - A locale. Leave it out for the language set when the extension loaded.
 * @returns {{startTour: string, next: string, previous: string, done: string, progress: string}} The texts.
 */
export function defaultTexts(locale) {
    return { ...DEFAULT_TEXTS[locale === undefined ? currentLanguage : textLanguage(locale)] };
}

/**
 * The button and progress texts a new tour is saved with.
 *
 * @returns {{nextBtnText: string, prevBtnText: string, doneBtnText: string, progressText: string}} The texts.
 */
export function newTourTexts() {
    const texts = defaultTexts();
    return {
        nextBtnText: texts.next,
        prevBtnText: texts.previous,
        doneBtnText: texts.done,
        progressText: texts.progress,
    };
}
