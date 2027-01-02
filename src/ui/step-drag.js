/**
 * Moving a step in the tour editor's list by dragging it with the mouse (#414).
 *
 * It uses pointer events, not the browser's own drag and drop: Esc, the
 * scrolling and what cancels a drag are then up to the editor, and Sense, which
 * has drag and drop of its own while a sheet is edited, gets no drop events.
 *
 * The module knows the rows of the list, not the tours. Nothing may draw the
 * list again during a drag; if something does, the drag is cancelled.
 *
 * @module ui/step-drag
 */

const ROW = '.onboard-qs-editor__step-item';
const LIST = '.onboard-qs-editor__panel-content';
const CAN_DRAG = 'onboard-qs-editor-overlay--can-drag-steps';
const DRAGGING = 'onboard-qs-editor-overlay--dragging-step';
const DRAGGED = 'onboard-qs-editor__step-item--dragged';
const DROP_BEFORE = 'onboard-qs-editor__step-item--drop-before';
const DROP_AFTER = 'onboard-qs-editor__step-item--drop-after';

/** How far the mouse moves, in pixels, before a press is a drag and not a click. */
const DRAG_DISTANCE = 5;
/** Height, in pixels, of the zones at the list's top and bottom edge where it scrolls. */
const SCROLL_ZONE = 40;
/** Scroll speed, in pixels per second, where a zone begins and at the edge itself. */
const SCROLL_SPEED = { min: 100, max: 900 };

/**
 * Add listeners on the window that get each event before the page does.
 *
 * @param {{[type: string]: (e: Event) => void}} listeners - The listeners by event type.
 *
 * @returns {() => void} Removes them.
 */
function listenFirst(listeners) {
    const controller = new AbortController();
    for (const [type, listener] of Object.entries(listeners)) {
        window.addEventListener(type, listener, { capture: true, signal: controller.signal });
    }
    return () => controller.abort();
}

/**
 * Stop an event from reaching anything else.
 *
 * @param {Event} e - The event.
 */
function swallow(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
}

/**
 * Tell whether the mouse is in the part of the list that is in view.
 *
 * @param {HTMLElement} list - The element that holds the rows.
 * @param {{x: number, y: number}} pointer - Where the mouse is, in the window.
 *
 * @returns {boolean} True if it is.
 */
function isInside(list, { x, y }) {
    const { left, right, top, bottom } = list.getBoundingClientRect();
    return x >= left && x < right && y >= top && y < bottom;
}

/**
 * Find where in the list a step would land.
 *
 * @param {HTMLElement} list - The element that holds the rows.
 * @param {{x: number, y: number}} pointer - Where the mouse is, in the window.
 *
 * @returns {number|null} Index of the row it would land before, the number of rows for the end of
 *   the list, or null when the mouse is outside the list.
 */
function findGap(list, pointer) {
    if (!isInside(list, pointer)) return null;
    const rows = [...list.querySelectorAll(ROW)];
    const index = rows.findIndex((row) => {
        const { top, bottom } = row.getBoundingClientRect();
        return pointer.y < (top + bottom) / 2;
    });
    return index === -1 ? rows.length : index;
}

/**
 * How fast the list scrolls with the mouse where it is: faster nearer the edge.
 *
 * @param {HTMLElement} list - The element that holds the rows.
 * @param {{x: number, y: number}} pointer - Where the mouse is, in the window.
 *
 * @returns {number} Pixels per second, negative for up. 0 away from the edges and outside the list.
 */
function scrollSpeed(list, pointer) {
    if (!isInside(list, pointer)) return 0;
    const { y } = pointer;
    const { top, bottom } = list.getBoundingClientRect();
    const zone = Math.min(SCROLL_ZONE, (bottom - top) / 4);
    const fromEdge = Math.min(y - top, bottom - y);
    if (fromEdge >= zone) return 0;
    const depth = 1 - fromEdge / zone;
    const speed = SCROLL_SPEED.min + (SCROLL_SPEED.max - SCROLL_SPEED.min) * depth ** 2;
    return y - top < bottom - y ? -speed : speed;
}

/**
 * Let the user move the steps in the tour editor's list by dragging them.
 *
 * It listens on the overlay, so it goes on working when the list is drawn
 * again. Don't call it for a read-only editor.
 *
 * @param {HTMLElement} overlay - The editor overlay element.
 * @param {(from: number, to: number) => void} onMove - Called after a drop that changes the order,
 *   with the step's index before and after the move.
 *
 * @returns {() => void} Ends it, and any drag under way, and removes all listeners.
 */
export function enableStepDrag(overlay, onMove) {
    // The drag, from the press of the button. `list` is null until the mouse
    // has moved far enough for it to be a drag
    let drag = null;
    // Each removes a group of listeners on the window
    let stopDragListeners = null;
    let stopAwaitingRelease = null;
    let stopSwallowingClick = null;
    let stopSwallowingEsc = null;

    /**
     * Show where the step lands: a line above a row, or below the last one.
     *
     * @param {number|null} gap - Where, as findGap() gives it. Null for no line.
     */
    function showLine(gap) {
        if (gap === drag.gap) return;
        drag.gap = gap;
        overlay.querySelectorAll(`.${DROP_BEFORE}, .${DROP_AFTER}`).forEach((row) => {
            row.classList.remove(DROP_BEFORE, DROP_AFTER);
        });
        if (gap === null) return;
        const rows = drag.list.querySelectorAll(ROW);
        if (gap < rows.length) rows[gap].classList.add(DROP_BEFORE);
        else rows[rows.length - 1].classList.add(DROP_AFTER);
    }

    /**
     * Scroll the list if the mouse is near its edge, and move the line along.
     * Runs for each frame of a drag, so the line also follows the mouse wheel.
     *
     * @param {number} now - Time of the frame, in milliseconds.
     */
    function onFrame(now) {
        if (!drag.list.isConnected) {
            cancel();
            return;
        }
        const seconds = Math.min(now - (drag.frameTime ?? now), 50) / 1000;
        drag.frameTime = now;
        // The list scrolls by whole pixels. What is left waits for the next frame
        const distance = scrollSpeed(drag.list, drag) * seconds + drag.scrollRest;
        const pixels = Math.trunc(distance);
        drag.scrollRest = distance - pixels;
        if (pixels !== 0) drag.list.scrollTop += pixels;
        showLine(findGap(drag.list, drag));
        drag.frame = requestAnimationFrame(onFrame);
    }

    /**
     * Turn the press into a drag.
     *
     * @param {HTMLElement} row - The row to drag.
     */
    function begin(row) {
        drag.list = row.closest(LIST);
        // The mouse is then the list's, also outside the window
        drag.list.setPointerCapture(drag.pointerId);
        row.classList.add(DRAGGED);
        overlay.classList.add(DRAGGING);
        drag.frame = requestAnimationFrame(onFrame);
    }

    /**
     * Forget the press or drag, and take away all that showed it.
     */
    function end() {
        stopDragListeners?.();
        if (drag?.list) {
            cancelAnimationFrame(drag.frame);
            showLine(null);
            overlay.classList.remove(DRAGGING);
            overlay.querySelector(`.${DRAGGED}`)?.classList.remove(DRAGGED);
            if (drag.list.hasPointerCapture(drag.pointerId)) {
                drag.list.releasePointerCapture(drag.pointerId);
            }
        }
        drag = null;
    }

    /**
     * Keep the click that the browser sends after the release of the button
     * from selecting a step. It comes at once or, when the list was drawn again
     * by then, not at all, so the next click of the user's is never taken.
     */
    function swallowClick() {
        stopSwallowingClick?.();
        const stopListening = listenFirst({
            /**
             * Take the click.
             *
             * @param {MouseEvent} e - The event.
             */
            click: (e) => {
                stopSwallowingClick?.();
                swallow(e);
            },
            /** Leave the click that a new press gives. */
            pointerdown: () => {
                stopSwallowingClick();
            },
        });
        const timer = setTimeout(stopListening);
        /** Stop waiting for it. */
        stopSwallowingClick = () => {
            clearTimeout(timer);
            stopListening();
        };
    }

    /**
     * End a drag without moving the step. The button can still be down, and its
     * release then gives a click.
     */
    function cancel() {
        const wasDrag = Boolean(drag?.list);
        end();
        if (!wasDrag || !overlay.isConnected) return;
        stopAwaitingRelease = listenFirst({
            /** The button is released: a click can follow. */
            pointerup: () => {
                stopAwaitingRelease?.();
                swallowClick();
            },
            /**
             * Notice that the button was released where no event told of it.
             *
             * @param {PointerEvent} e - The event.
             */
            pointermove: (e) => {
                if (!(e.buttons & 1)) stopAwaitingRelease?.();
            },
            /** A new press: the release was missed. */
            pointerdown: () => {
                stopAwaitingRelease();
            },
        });
    }

    /**
     * Cancel the drag with Esc, without closing the editor. While the key is
     * held it repeats, and that must not close the editor either.
     *
     * @param {KeyboardEvent} e - The key press.
     */
    function cancelWithEsc(e) {
        swallow(e);
        cancel();
        stopSwallowingEsc?.();
        stopSwallowingEsc = listenFirst({
            /**
             * Take the repeats. A new press of the key is the user's.
             *
             * @param {KeyboardEvent} e - The event.
             */
            keydown: (e) => {
                if (e.key !== 'Escape') return;
                if (e.repeat) swallow(e);
                else stopSwallowingEsc?.();
            },
            /**
             * Take the release, which ends it.
             *
             * @param {KeyboardEvent} e - The event.
             */
            keyup: (e) => {
                if (e.key !== 'Escape') return;
                stopSwallowingEsc?.();
                swallow(e);
            },
            /**
             * The release goes to another window.
             *
             * @param {FocusEvent} e - The event.
             */
            blur: (e) => {
                if (e.target === window) stopSwallowingEsc?.();
            },
        });
    }

    /**
     * Follow the mouse.
     *
     * @param {PointerEvent} e - The event.
     */
    function onPointerMove(e) {
        if (e.pointerId !== drag.pointerId) return;
        // Released where no event told of it, or the editor is gone
        if (!(e.buttons & 1) || !overlay.isConnected) {
            cancel();
            return;
        }
        if (!drag.list) {
            if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_DISTANCE) return;
            // The list can have been drawn again since the press
            const row = overlay.querySelectorAll(ROW)[drag.from];
            if (!row) {
                end();
                return;
            }
            begin(row);
        }
        drag.x = e.clientX;
        drag.y = e.clientY;
    }

    /**
     * Drop the step, or let a press that was no drag be a click.
     *
     * @param {PointerEvent} e - The event.
     */
    function onPointerUp(e) {
        if (e.pointerId !== drag.pointerId) return;
        const { from, list } = drag;
        const gap = list?.isConnected ? findGap(list, { x: e.clientX, y: e.clientY }) : null;
        end();
        if (!list) return;
        swallowClick();
        if (gap === null) return;
        // With the step taken out, those below it are one place up
        const to = gap > from ? gap - 1 : gap;
        if (to !== from) onMove(from, to);
    }

    /**
     * Note a press on a step, which becomes a drag if the mouse moves. The
     * press itself is left alone: a field being edited loses the focus, and
     * stores its value, as with a click.
     *
     * @param {PointerEvent} e - The event.
     */
    function onPointerDown(e) {
        // Ctrl and a click is a right click on a Mac. A finger scrolls the list
        if (e.pointerType !== 'mouse' || e.button !== 0 || e.ctrlKey) return;
        const row = e.target.closest(ROW);
        if (!row || e.target.closest('button')) return;
        const rows = [...overlay.querySelectorAll(ROW)];
        // The only step has nowhere to go
        if (rows.length < 2) return;
        drag = {
            pointerId: e.pointerId,
            from: rows.indexOf(row),
            x: e.clientX,
            y: e.clientY,
            list: null,
            gap: null,
            scrollRest: 0,
        };
        stopDragListeners = listenFirst({
            pointermove: onPointerMove,
            pointerup: onPointerUp,
            pointercancel: cancel,
            lostpointercapture: cancel,
            contextmenu: cancel,
            /**
             * Another finger or pen cancels. The mouse itself can only be
             * pressed again if its release was missed, and that press is new.
             *
             * @param {PointerEvent} e - The event.
             */
            pointerdown: (e) => {
                if (e.pointerId === drag.pointerId) end();
                else cancel();
            },
            /**
             * Cancel when the window loses the focus, not when a field does.
             *
             * @param {FocusEvent} e - The event.
             */
            blur: (e) => {
                if (e.target === window) cancel();
            },
            /**
             * Esc cancels a drag. Before it has begun, Esc closes the editor.
             *
             * @param {KeyboardEvent} e - The event.
             */
            keydown: (e) => {
                if (e.key !== 'Escape') return;
                if (drag.list) cancelWithEsc(e);
                else end();
            },
        });
    }

    /**
     * Keep the browser from dragging a row that is part of selected text.
     *
     * @param {DragEvent} e - The event.
     */
    function onDragStart(e) {
        const element = e.target.nodeType === Node.TEXT_NODE ? e.target.parentElement : e.target;
        if (element?.closest(ROW)) e.preventDefault();
    }

    overlay.classList.add(CAN_DRAG);
    overlay.addEventListener('pointerdown', onPointerDown);
    overlay.addEventListener('dragstart', onDragStart);

    return () => {
        end();
        stopAwaitingRelease?.();
        stopSwallowingClick?.();
        stopSwallowingEsc?.();
        overlay.classList.remove(CAN_DRAG);
        overlay.removeEventListener('pointerdown', onPointerDown);
        overlay.removeEventListener('dragstart', onDragStart);
    };
}
