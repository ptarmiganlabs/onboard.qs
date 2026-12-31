import { DEFAULT_PREFIX, describeTourState } from '../tour/tour-state';

/**
 * Tour state variables property panel section (#365).
 *
 * Holds the object's `tourState`: whether its tours publish what they show in
 * session variables, and what the names of those start with.
 *
 * @returns {object} Property panel section definition.
 */
export function tourStateSection() {
    /**
     * Whether the object's tours publish their state.
     *
     * @param {object} data - The object's properties.
     * @returns {boolean} True if the switch is on.
     */
    const publishes = (data) => data.tourState?.publish === true;
    return {
        type: 'items',
        label: 'Tour state variables',
        items: {
            tourStateHeader: {
                component: 'text',
                label: 'Keeps a few variables up to date while a tour runs, so that expressions in the app can follow it. A chart can switch its measure, or be shown, on one of the steps only.',
            },
            publish: {
                ref: 'tourState.publish',
                type: 'boolean',
                label: 'Publish the running tour in variables',
                defaultValue: false,
                component: 'switch',
                options: [
                    { value: true, label: 'On' },
                    { value: false, label: 'Off' },
                ],
            },
            prefix: {
                ref: 'tourState.prefix',
                type: 'string',
                label: 'Variable prefix',
                defaultValue: DEFAULT_PREFIX,
                show: publishes,
            },
            variables: {
                component: 'text',
                /**
                 * List the variables, or say what is wrong with the prefix.
                 *
                 * @param {object} data - The object's properties.
                 * @returns {string} Plain text.
                 */
                label: (data) => describeTourState(data.tourState),
                show: publishes,
            },
        },
    };
}
