import { DEFAULT_PREFIX } from './tour/tour-state';

/**
 * Default properties for a new Onboard.qs object. The start buttons and the
 * demo tour's buttons take the given texts, which supernova() reads in the
 * Sense UI language (#382).
 *
 * @param {{startTour: string, next: string, previous: string, done: string, progress: string}} texts - The texts, as defaultTexts() gives them.
 * @returns {object} The properties a new object starts with.
 */
export default function initialProperties(texts) {
    return {
        showTitles: false,
        title: 'Onboard.qs',
        subtitle: '',
        footnote: '',
        widget: {
            showButton: true,
            buttonText: texts.startTour,
            buttonIcon: '',
            buttonIconPosition: 'left',
            buttonStyle: 'primary',
            horizontalAlign: 'center',
            verticalAlign: 'center',
            buttonWidth: '',
            buttonHeight: '',
            fillWidget: false,
            hideHoverMenu: false,
            hideContextMenu: false,
            showToolbarButton: false,
            toolbarButtonText: texts.startTour,
            hideWidget: false,
        },
        theme: {
            preset: 'leanGreen',
            buttonFontSize: null,
            buttonBorderRadius: null,
            buttonFontWeight: null,
            popoverFontSize: null,
            popoverBorderRadius: null,
            fontFamily: null,
        },
        // Color overrides — flat refs for color-picker component compatibility.
        // Populated from default preset (leanGreen).
        buttonBgColor: { color: '#009845', index: '-1' },
        buttonTextColor: { color: '#ffffff', index: '-1' },
        buttonHoverBgColor: { color: '#007a38', index: '-1' },
        buttonBorderColor: { color: '#009845', index: '-1' },
        menuBgColor: { color: '#ffffff', index: '-1' },
        menuTextColor: { color: '#333333', index: '-1' },
        menuHoverBgColor: { color: '#e8f5ee', index: '-1' },
        popoverBgColor: { color: '#ffffff', index: '-1' },
        popoverTextColor: { color: '#555555', index: '-1' },
        popoverTitleColor: { color: '#006b30', index: '-1' },
        popoverButtonBgColor: { color: '#009845', index: '-1' },
        popoverButtonTextColor: { color: '#ffffff', index: '-1' },
        popoverButtonHoverBgColor: { color: '#007a38', index: '-1' },
        progressBarColor: { color: '#00b856', index: '-1' },
        security: {
            allowedUriPatterns: '',
        },
        tourState: {
            publish: false,
            prefix: DEFAULT_PREFIX,
        },
        tours: [
            {
                tourName: 'Demo tour 1',
                autoStart: true,
                showOnce: true,
                tourVersion: 4,
                showProgress: true,
                nextBtnText: texts.next,
                prevBtnText: texts.previous,
                doneBtnText: texts.done,
                progressText: texts.progress,
                allowKeyboard: true,
                steps: [
                    {
                        selectorType: 'none',
                        targetObjectId: '',
                        customCssSelector: '',
                        popoverTitle: '\ud83d\udc4b Welcome to onboard.qs!',
                        popoverDescription:
                            '\n### Introduction\n\nYou are currently watching the intro ***tour***, which consists of several ***steps***.\nEach step has a ***title*** and ***description*** (this text).\n\nThe description suppors HTML and Markdown, allowing both basic formatting and advanced layout, when that\'s needed.\n\n### Rich feature set\n\n- Each sheet can have zero, one of more tours associated with it, You can have one "what\'s new" tour, and a general introduction-to-sense tour. And a separate tour for the current app.\n- The extension includes a visual tour editor, inside Qlik Sense itself!\n- Several step types: A generic dialog (like this one), one that target Sense objects and one that targets any CSS selector (i.e almost any visual object in the Sense app sheet).\n- Tours can be of on-demand type, auto-start on sheet load or auto-show-to-everyone-once.\n- Tours can be saved to and imported from disk files, making it easy to share a consistent onboarding pattern across multiple apps.',
                        popoverSide: 'bottom',
                        popoverAlign: 'center',
                        disableInteraction: true,
                        dialogSize: 'large',
                        customDialogWidth: 1280,
                        customDialogHeight: 1024,
                    },
                    {
                        selectorType: 'css',
                        targetObjectId: '',
                        customCssSelector: '[data-testid="top-bar-app-center-name"]',
                        popoverTitle: 'CSS selectors supported',
                        popoverDescription:
                            'Any CSS selector can be used to define which UI element should be targeted in a step.',
                        popoverSide: 'bottom',
                        popoverAlign: 'center',
                        disableInteraction: true,
                    },
                    {
                        selectorType: 'css',
                        targetObjectId: '',
                        customCssSelector: '[data-testid="back-to-hub-button"]',
                        popoverTitle: 'Open hub',
                        popoverDescription: 'Clicking here will open the **Qlik Sense Hub**',
                        popoverSide: 'bottom',
                        popoverAlign: 'center',
                        dialogSize: 'medium',
                        customDialogWidth: 500,
                        customDialogHeight: 350,
                        disableInteraction: true,
                    },
                ],
                overlayOpacity: 90,
            },
        ],
    };
}
