/**
 * Keeping the keyboard in the tour editor and the dialogs while they are open
 * (#415).
 *
 * Qlik Sense listens for keys on the document. In edit mode, Delete removes the
 * selected object from the sheet, which is the Onboard.qs object itself after a
 * click on Edit Tours. A listener on a dialog only hears the keys pressed while
 * the focus is in it, and the focus is easily somewhere else: a click on empty
 * space or a control that is drawn again is enough. So the keys are caught on
 * the window, before the page gets them, wherever the focus is.
 *
 * @module ui/keyboard-guard
 */

/** The events that a key gives. Sense can copy and paste objects with the last three. */
const KEY_EVENTS = ['keydown', 'keypress', 'keyup', 'cut', 'copy', 'paste'];

/** What Tab can go to, if it is enabled and shown. */
const TABBABLE =
    'a[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], [tabindex]';

/**
 * Something that holds the keys.
 *
 * @typedef {object} Holder
 * @property {() => Element|null} root - Gives the element that the keys are for.
 * @property {() => boolean|void} onEscape - Called when Esc is pressed.
 * @property {() => boolean} isGone - Tells whether it was taken off the page without letting go.
 * @property {AbortController} controller - Aborted when it no longer holds the keys.
 */

/**
 * Those that hold the keys now. The last one gets them.
 *
 * @type {Holder[]}
 */
const holders = [];

/** Removes the listeners on the window. Null when there are none. */
let stopListening = null;
/** The key that is down, by its place on the keyboard: only the last one pressed repeats. */
let heldKey = null;

/**
 * Listen on the window in the capture phase, which comes before everything on
 * the page.
 *
 * @param {{[type: string]: (e: Event) => void}} listeners - The listeners by event type.
 *
 * @returns {() => void} Removes them.
 */
export function listenFirst(listeners) {
    const controller = new AbortController();
    for (const [type, listener] of Object.entries(listeners)) {
        window.addEventListener(type, listener, { capture: true, signal: controller.signal });
    }
    return () => controller.abort();
}

/**
 * Stop an event from reaching anything else, and the browser from acting on it.
 *
 * @param {Event} e - The event.
 */
export function swallow(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
}

/**
 * Stop an event from going further up the page.
 *
 * @param {Event} e - The event.
 */
function stopHere(e) {
    e.stopPropagation();
}

/**
 * Put the focus on an element, without scrolling to it.
 *
 * @param {Element|null|undefined} element - The element.
 *
 * @returns {boolean} Whether it has the focus now. It doesn't get it when it is hidden, disabled or
 *   gone from the page.
 */
function focusOn(element) {
    element?.focus?.({ preventScroll: true });
    return Boolean(element) && document.activeElement === element;
}

/**
 * Find what Tab goes through in an element, in order.
 *
 * @param {Element} root - The element.
 *
 * @returns {HTMLElement[]} The controls.
 */
function findTabStops(root) {
    return [...root.querySelectorAll(TABBABLE)].filter((control) => {
        if (control.matches(':disabled') || control.tabIndex < 0) return false;
        if (control.getClientRects().length === 0) return false;
        // Tab stops once in a group of radio buttons, at the chosen one
        if (control.type !== 'radio' || control.checked || !control.name) return true;
        return !root.querySelector(
            `input[type="radio"][name="${CSS.escape(control.name)}"]:checked`
        );
    });
}

/**
 * Keep Tab inside an element: from the last control it goes to the first, and
 * with Shift the other way. In between, the browser moves the focus.
 *
 * @param {KeyboardEvent} e - The press of Tab.
 * @param {Element} root - The element.
 */
function keepTabInside(e, root) {
    const stops = findTabStops(root);
    const active = document.activeElement;
    const isInControl = active !== root && root.contains(active);
    const edge = e.shiftKey ? stops[0] : stops.at(-1);
    if (isInControl && active !== edge) return;
    // From the element itself, the browser finds the first control, but not the last
    if (active === root && !e.shiftKey && stops.length > 0) return;
    e.preventDefault();
    focusOn(e.shiftKey ? stops.at(-1) : stops[0]);
}

/**
 * Tell whether a key does something in the browser itself, such as reload the
 * page, and not just to what has the focus.
 *
 * @param {KeyboardEvent} e - The event.
 *
 * @returns {boolean} True if it can.
 */
function isBrowserShortcut(e) {
    return e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key);
}

/**
 * Give Esc to the last holder, and on to the one before for as long as they
 * leave it.
 */
function passEscape() {
    for (const holder of [...holders].reverse()) {
        if (holder.onEscape() !== false) return;
    }
}

/**
 * Take a holder out, wherever it is among them, and those that are gone from
 * the page. A dialog can go together with the one it is in, and nobody tells
 * it then. The page must not be left without keys for that.
 *
 * @param {Holder} [holder] - The holder that lets go, if one does.
 */
function dropHolders(holder) {
    if (holders.length === 0) return;
    for (const other of [...holders]) {
        if (other !== holder && !other.isGone()) continue;
        other.controller.abort();
        holders.splice(holders.indexOf(other), 1);
    }
    if (holders.length === 0) giveKeysBack();
}

/**
 * Give an event to the last holder, and keep it from the page.
 *
 * @param {KeyboardEvent|ClipboardEvent} e - The event.
 */
function onKeyEvent(e) {
    dropHolders();
    if (holders.length === 0) return;

    if (e.type === 'keydown') heldKey = e.code;
    // On a Mac, no key pressed together with Cmd tells of its release
    else if (e.type === 'keyup' && (e.code === heldKey || e.key === 'Meta')) heldKey = null;

    const { root: getRoot, controller } = holders.at(-1);
    const root = getRoot();
    // Code can send a key to the window itself
    const target = e.target instanceof Element ? e.target : document.body;
    const isInside = Boolean(root?.contains(target));
    // A tour can run on top of the editor. It has its own keys
    if (!isInside && target.closest('.driver-popover')) return;

    // While an input method is open, Esc is for that
    if (e.key === 'Escape' && !e.isComposing) {
        swallow(e);
        if (e.type === 'keydown' && !e.repeat) passEscape();
        return;
    }
    if (isInside) {
        // On to the field that has the focus, and no further than the root
        root.addEventListener(e.type, stopHere, { signal: controller.signal });
        // A held Enter clicks a button once, not for each repeat
        if (e.repeat && e.key === 'Enter' && target.closest('button')) e.preventDefault();
        if (e.type === 'keydown' && e.key === 'Tab' && !isBrowserShortcut(e)) {
            keepTabInside(e, root);
        }
        return;
    }
    // The focus is on the page. Enter would click what has it there
    e.stopImmediatePropagation();
    if (e.type.startsWith('key') && !isBrowserShortcut(e)) e.preventDefault();
    if (e.type === 'keydown' && root) {
        if (e.key === 'Tab' && !isBrowserShortcut(e)) keepTabInside(e, root);
        else focusOn(root);
    }
}

/**
 * Keep undo and redo from fields that are behind the last holder. The browser
 * has one list of them for the whole page, so without this, Cmd+Z in a dialog
 * takes back what was typed in the editor behind it, or in Sense's own panel.
 * Sense stops that itself when it gets the key, which it doesn't here. The
 * event also comes when undo is chosen in the browser's menu.
 *
 * @param {InputEvent} e - The event, sent to the field that is about to change.
 */
function onBeforeInput(e) {
    dropHolders();
    if (holders.length === 0 || !e.inputType?.startsWith('history')) return;
    if (!holders.at(-1).root()?.contains(e.target)) swallow(e);
}

/**
 * Give the keys back to the page. A key that is still down stays away from it
 * until it is released: it repeats, and a held Enter on Cancel would otherwise
 * open the editor again, as the focus is then back on Edit Tours.
 */
function giveKeysBack() {
    stopListening();
    stopListening = null;
    const code = heldKey;
    heldKey = null;
    if (!code) return;
    /** Stop waiting for the release. */
    const stop = () => {
        stopListening?.();
        stopListening = null;
    };
    stopListening = listenFirst({
        /**
         * Take the repeats. A new press is the page's.
         *
         * @param {KeyboardEvent} e - The event.
         */
        keydown: (e) => {
            if (e.repeat && e.code === code) swallow(e);
            else stop();
        },
        /**
         * Take the press that the browser adds to each repeat.
         *
         * @param {KeyboardEvent} e - The event.
         */
        keypress: swallow,
        /**
         * Take the release, which ends it.
         *
         * @param {KeyboardEvent} e - The event.
         */
        keyup: (e) => {
            if (e.code !== code) return;
            stop();
            swallow(e);
        },
        /**
         * The release goes to another window.
         *
         * @param {FocusEvent} e - The event.
         */
        blur: (e) => {
            if (e.target === window) stop();
        },
    });
}

/**
 * Hold the keyboard for a dialog, until it lets go: no key reaches the page,
 * Tab stays inside the dialog, and Esc is the dialog's wherever the focus is.
 * The browser's own shortcuts still work, and so do all keys in the dialog's
 * fields. Undo and redo change nothing outside the dialog.
 *
 * Dialogs can open on top of each other. The last one has the keys.
 *
 * It doesn't put the focus in the dialog. When the dialog closes, take it off
 * the page before letting go: the focus then goes back to where it was. A
 * dialog that goes without letting go loses the keys at the next event.
 *
 * @param {HTMLElement|(() => Element|null)} root - The dialog, which has to be on the page already,
 *   or a function that finds it, for one that comes later.
 * @param {object} options - Options.
 * @param {() => boolean|void} options.onEscape - Called when Esc is pressed. Not for the repeats of a
 *   held key. Returns false to leave it to the dialog below.
 *
 * @returns {() => void} Lets go of the keys. Does nothing the second time.
 */
export function holdKeys(root, { onEscape }) {
    const focusedBefore = document.activeElement;
    const isElement = typeof root !== 'function';
    /** @type {Holder} */
    const holder = {
        root: isElement ? () => root : root,
        onEscape,
        controller: new AbortController(),
        /**
         * Tell whether the dialog was taken off the page.
         *
         * @returns {boolean} True if it was.
         */
        isGone: () => isElement && !root.isConnected,
    };
    // A click on its empty space then puts the focus on the dialog, not on the page
    if (isElement && !root.hasAttribute('tabindex')) root.tabIndex = -1;

    if (holders.length === 0) {
        stopListening?.();
        stopListening = listenFirst({
            ...Object.fromEntries(KEY_EVENTS.map((type) => [type, onKeyEvent])),
            beforeinput: onBeforeInput,
            /**
             * The release goes to another window.
             *
             * @param {FocusEvent} e - The event.
             */
            blur: (e) => {
                if (e.target === window) heldKey = null;
            },
        });
    }
    holders.push(holder);
    // The editor can be closed while it waits for the file to import
    dropHolders();

    return () => {
        if (holder.controller.signal.aborted) return;
        dropHolders(holder);

        const below = holders.at(-1)?.root();
        if (!below) {
            // Unless the page has put it somewhere since
            if (document.activeElement === document.body) focusOn(focusedBefore);
            return;
        }
        // Leave the focus alone if it is in the dialog below
        if (below.contains(document.activeElement)) return;
        if (!below.contains(focusedBefore) || !focusOn(focusedBefore)) focusOn(below);
    };
}
