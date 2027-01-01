/**
 * A stand-in for Sense's tab container, for tests in a browser page (#365).
 *
 * It does what Sense was seen to do when a variable that a tab's show
 * condition uses is set: some time after the engine has answered, the tab bar
 * is redrawn. If the open tab is gone then, none is open for a moment, and
 * then the first one is. Otherwise the open tab stays open. A click on a tab
 * is drawn a moment later too, and is lost if the open tab goes before that.
 *
 * While the sheet is edited, as Sense was seen to do then: every tab has its
 * button, one that its condition hides with an eye icon, and can be opened. A
 * click made before the icons have caught up with a change is lost.
 *
 * Runs in the page, so it can't use anything from outside itself.
 *
 * @param {object} options - Options.
 * @param {Array<{tab: string, chart: string, shown?: () => boolean}>} options.tabs - The tabs, with
 *   the ID of the chart in each. One without `shown` has no condition.
 * @param {string} options.open - The tab that is open at first.
 * @param {number} [options.redrawAfter] - Time from the answer until the tab bar is redrawn, in
 *   milliseconds. In Sense that was 54 to 97 after the set, and the first tab was open 40 to 56
 *   later. A click takes 100 here and about 50 there, where one made before the redraw is lost too.
 * @param {number} [options.iconsAfter] - The same for the icons in edit mode. In Sense that was 29
 *   to 82 after the set.
 * @param {boolean} [options.tabBar] - Whether the tabs have buttons.
 * @param {boolean} [options.saysOpen] - Whether the buttons say which tab is open.
 * @param {string[]} options.log - Gets an entry for each click on a tab.
 * @returns {{changed: () => void, edit: (on: boolean) => void, layout: () => object, tabContainerMap: object}}
 *   To be called when a set was answered, and when the sheet goes into or out of edit mode, the
 *   container's layout as the engine gives it, and what Onboard.qs knows of the tabs.
 */
export function addTabContainer({
    tabs,
    open,
    redrawAfter = 50,
    iconsAfter = 50,
    tabBar = true,
    saysOpen = true,
    log,
}) {
    const isShown = ({ shown }) => !shown || shown();
    const box = document.body.appendChild(document.createElement('div'));
    box.className = 'qv-object-box';
    const bar = box.appendChild(document.createElement('div'));
    const panel = box.appendChild(document.createElement('div'));
    let drawn = tabs.filter(isShown);
    let opening;
    let editing = false;
    let hidden = [];

    const draw = () => {
        bar.replaceChildren(
            ...(tabBar ? drawn : []).map(({ tab }) => {
                const button = document.createElement('button');
                button.textContent = tab;
                if (editing && hidden.includes(tab)) button.prepend('(hidden) ');
                button.dataset.testid = `container-tab-${tab}`;
                button.setAttribute('role', 'tab');
                if (saysOpen) button.setAttribute('aria-selected', String(tab === open));
                button.onclick = () => {
                    log.push(`click ${tab}`);
                    clearTimeout(opening);
                    opening = setTimeout(() => {
                        open = tab;
                        draw();
                    }, 100);
                };
                return button;
            })
        );
        const chart = drawn.find(({ tab }) => tab === open)?.chart;
        if (panel.firstChild?.textContent === chart) return;
        panel.replaceChildren();
        if (!chart) return;
        const element = panel.appendChild(document.createElement('div'));
        element.className = `qv-object-${chart}`;
        element.textContent = chart;
    };
    draw();

    const findHidden = () => tabs.filter((tab) => !isShown(tab)).map(({ tab }) => tab);
    const drawIcons = () => {
        const now = findHidden();
        if (String(now) === String(hidden)) return;
        clearTimeout(opening);
        hidden = now;
        draw();
    };

    return {
        edit: (on) => {
            clearTimeout(opening);
            editing = on;
            hidden = findHidden();
            drawn = on ? tabs : tabs.filter(isShown);
            if (!drawn.some(({ tab }) => tab === open)) open = drawn[0]?.tab;
            draw();
        },
        changed: () => {
            if (editing) {
                setTimeout(drawIcons, iconsAfter);
                return;
            }
            setTimeout(() => {
                const now = tabs.filter(isShown);
                if (now.length === drawn.length && now.every((tab, i) => tab === drawn[i])) return;
                drawn = now;
                if (drawn.some(({ tab }) => tab === open)) {
                    draw();
                    return;
                }
                clearTimeout(opening);
                open = null;
                draw();
                setTimeout(() => {
                    clearTimeout(opening);
                    open = drawn[0]?.tab;
                    draw();
                }, 50);
            }, redrawAfter);
        },
        layout: () => ({
            qInfo: { qId: 'box', qType: 'sn-tabbed-container' },
            objects: tabs.map((tab) => ({
                childRefId: tab.tab,
                condition: tab.shown ? (tab.shown() ? -1 : 0) : 'NaN',
            })),
        }),
        tabContainerMap: Object.fromEntries(
            tabs.map(({ tab, chart }) => [
                chart,
                { containerId: 'box', tabCId: tab, tabLabel: tab },
            ])
        ),
    };
}
