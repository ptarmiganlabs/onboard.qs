/**
 * A stand-in for Sense's tab container, for tests in a browser page (#365).
 *
 * It does what Sense was seen to do when a variable that a tab's show
 * condition uses is set: the tab bar is redrawn some time later. If the open
 * tab is gone then, none is open for a moment, and then the first one is. A
 * click on a tab is drawn a moment later too, and is lost if the open tab goes
 * before that. The engine gives the conditions' results at once.
 *
 * Runs in the page, so it can't use anything from outside itself.
 *
 * @param {object} options - Options.
 * @param {Array<{tab: string, chart: string, shown?: () => boolean}>} options.tabs - The tabs, with
 *   the ID of the chart in each. One without `shown` has no condition.
 * @param {string} options.open - The tab that is open at first.
 * @param {number} [options.redrawAfter] - Time from a set until the tab bar is redrawn, in milliseconds.
 *   Sense took 68 to 128. A click takes 100 here.
 * @param {boolean} [options.byPlace] - Whether the open tab is remembered by its place in the tab
 *   bar, so another one is open once a tab before it comes or goes.
 * @param {boolean} [options.tabBar] - Whether the tabs have buttons.
 * @param {boolean} [options.saysOpen] - Whether the buttons say which tab is open.
 * @param {number} [options.deafFor] - How long clicks are ignored once the tab bar was redrawn and a
 *   tab is open, in milliseconds. Whether Sense does that isn't known.
 * @param {string[]} options.log - Gets an entry for each click on a tab.
 * @returns {{changed: () => void, layout: () => object, tabContainerMap: object}} To be called after
 *   a set, the container's layout as the engine gives it, and what Onboard.qs knows of the tabs.
 */
export function addTabContainer({
    tabs,
    open,
    redrawAfter = 80,
    byPlace = false,
    tabBar = true,
    saysOpen = true,
    deafFor = 0,
    log,
}) {
    const isShown = ({ shown }) => !shown || shown();
    const box = document.body.appendChild(document.createElement('div'));
    box.className = 'qv-object-box';
    const bar = box.appendChild(document.createElement('div'));
    const panel = box.appendChild(document.createElement('div'));
    let drawn = tabs.filter(isShown);
    let opening;
    let deafUntil = 0;

    const draw = () => {
        bar.replaceChildren(
            ...(tabBar ? drawn : []).map(({ tab }) => {
                const button = document.createElement('button');
                button.textContent = tab;
                button.dataset.testid = `container-tab-${tab}`;
                button.setAttribute('role', 'tab');
                if (saysOpen) button.setAttribute('aria-selected', String(tab === open));
                button.onclick = () => {
                    log.push(`click ${tab}`);
                    if (performance.now() < deafUntil) return;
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

    return {
        changed: () => {
            setTimeout(() => {
                const now = tabs.filter(isShown);
                if (now.length === drawn.length && now.every((tab, i) => tab === drawn[i])) return;
                const place = drawn.findIndex(({ tab }) => tab === open);
                drawn = now;
                if (drawn.some(({ tab }) => tab === open)) {
                    if (byPlace) open = (drawn[place] ?? drawn[0]).tab;
                    deafUntil = performance.now() + deafFor;
                    draw();
                    return;
                }
                clearTimeout(opening);
                open = null;
                draw();
                setTimeout(() => {
                    clearTimeout(opening);
                    open = drawn[0].tab;
                    deafUntil = performance.now() + deafFor;
                    draw();
                }, 40);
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
