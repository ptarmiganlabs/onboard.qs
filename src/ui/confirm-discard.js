/**
 * Unsaved-changes confirmation dialog for Onboard.qs.
 *
 * Shows an inline modal asking the user whether to discard pending edits.
 * Used by the tour editor and the Markdown editor dialog to prevent
 * accidental data loss when closing with unsaved changes.
 *
 * @module ui/confirm-discard
 */

import { holdKeys } from './keyboard-guard';

// ---------------------------------------------------------------------------
// CSS class prefix — keeps selectors consistent and easy to grep
// ---------------------------------------------------------------------------
const CLS = 'oqs-confirm-discard';

/**
 * Show an inline confirmation dialog asking whether to discard unsaved changes.
 *
 * Returns a Promise that resolves to `true` (discard) or `false` (stay).
 *
 * @returns {Promise<boolean>} Whether the user chose to discard changes.
 */
export function confirmDiscardChanges() {
    return new Promise((resolve) => {
        // Prevent stacking – keep focus inside the existing confirmation
        const existing = document.querySelector(`.${CLS}-backdrop`);
        if (existing) {
            const existingKeepBtn = existing.querySelector(`.${CLS}-btn--keep`);
            if (existingKeepBtn) existingKeepBtn.focus();
            resolve(false);
            return;
        }

        const backdrop = document.createElement('div');
        backdrop.className = `${CLS}-backdrop`;

        const box = document.createElement('div');
        box.className = `${CLS}-dialog`;
        box.setAttribute('role', 'alertdialog');
        box.setAttribute('aria-modal', 'true');
        box.addEventListener('click', (e) => e.stopPropagation());

        const title = document.createElement('h2');
        title.className = `${CLS}-title`;
        title.id = `${CLS}-title`;
        title.textContent = 'Unsaved changes';
        box.setAttribute('aria-labelledby', title.id);

        const msg = document.createElement('p');
        msg.className = `${CLS}-msg`;
        msg.id = `${CLS}-msg`;
        msg.textContent = 'You have unsaved changes. Are you sure you want to discard them?';
        box.setAttribute('aria-describedby', msg.id);
        box.appendChild(title);
        box.appendChild(msg);

        const actions = document.createElement('div');
        actions.className = `${CLS}-actions`;

        const keepBtn = document.createElement('button');
        keepBtn.className = `oqs-md-editor-btn oqs-md-editor-btn--cancel ${CLS}-btn--keep`;
        keepBtn.type = 'button';
        keepBtn.textContent = 'Keep editing';

        const discardBtn = document.createElement('button');
        discardBtn.className = `oqs-md-editor-btn oqs-md-editor-btn--discard ${CLS}-btn--discard`;
        discardBtn.type = 'button';
        discardBtn.textContent = 'Discard changes';

        actions.appendChild(keepBtn);
        actions.appendChild(discardBtn);
        box.appendChild(actions);
        backdrop.appendChild(box);
        document.body.appendChild(backdrop);

        /**
         * Remove the dialog and resolve the Promise.
         *
         * @param {boolean} result - Whether to discard (true) or stay (false).
         */
        const cleanup = (result) => {
            backdrop.remove();
            releaseKeys();
            resolve(result);
        };

        keepBtn.addEventListener('click', () => cleanup(false));
        discardBtn.addEventListener('click', () => cleanup(true));
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) cleanup(false);
        });

        const releaseKeys = holdKeys(backdrop, {
            /** Esc keeps the changes. */
            onEscape: () => {
                cleanup(false);
            },
        });

        // Focus the safe option to prevent accidental data loss
        keepBtn.focus();
    });
}
