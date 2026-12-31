/**
 * Gives a fake Qlik app session variables, for the tests of the variables a
 * tour publishes its state in (#365). They behave as measured on Qlik engines
 * 12.2759 and 12.2941:
 *
 * - Creating one is refused for the name of any variable there is, but not for
 *   the name of a field.
 * - checkExpression() lists the names that are no variable or field.
 * - A formula reads the variable that is set each time it is asked for.
 * - The layout shows the value in use. getProperties() keeps the definition,
 *   and getRawContent() the last text set, also after Sense's Back button.
 *
 * Self-contained, because the browser tests send it to a page as text.
 *
 * @param {object} app - The fake app. Its `variables` are the app's own.
 * @param {(entry: string) => void} log - Told about each creation, as `create vName`, and about
 *   each set, as `vName=text` with `|` for the separator.
 *
 * @returns {object} The same app, with `session` (the session variables by name), `fields`,
 *   `read(name)` and `back()`.
 */
export function addSessionVariables(app, log) {
    const { checkExpression, getVariableByName } = app;
    app.session = {};
    app.fields = [];
    app.history = [];

    /**
     * What a session variable gives, for the kinds of formula Onboard.qs uses.
     *
     * @param {string} name - The variable's name.
     * @returns {string} Its value as text.
     */
    app.read = (name) => {
        const { value } = app.session[name];
        if (!value.startsWith('=')) return value;
        const [, source, place] = value.match(/SubField\((.+?), Chr\(31\), (\d)\)/);
        const part = app.read(source).split('\u001f')[Number(place) - 1] ?? '';
        if (value.startsWith('=If(')) return Number(part) > 0 ? '1' : '0';
        return part;
    };

    /** Undo the last set, as Sense's Back button does. */
    app.back = () => {
        const { name, before } = app.history.pop();
        app.session[name].value = before;
    };

    const handleOf = (name) => ({
        getProperties: async () => app.session[name].properties,
        getRawContent: async () => app.session[name].raw,
        getLayout: async () => ({ qText: app.read(name) }),
        setStringValue: async (text) => {
            app.history.push({ name, before: app.session[name].value });
            Object.assign(app.session[name], { value: text, raw: text });
            log(`${name}=${text.replaceAll('\u001f', '|')}`);
        },
    });

    app.createSessionVariable = async (properties) => {
        const { qName, qDefinition } = properties;
        if (qName in app.session || qName in app.variables) {
            throw Object.assign(new Error('Variable already exists'), { code: 18001 });
        }
        app.session[qName] = { properties, value: qDefinition, raw: qDefinition };
        log(`create ${qName}`);
        return handleOf(qName);
    };
    app.getVariableByName = async (name) =>
        name in app.session ? handleOf(name) : getVariableByName(name);
    app.checkExpression = async (expression) => {
        if (!/^\[[^\]]+\](&\[[^\]]+\])*$/.test(expression)) return checkExpression(expression);
        const names = expression.split('&').map((name) => name.slice(1, -1));
        const known = [...Object.keys(app.session), ...Object.keys(app.variables), ...app.fields];
        return {
            qErrorMsg: '',
            qBadFieldNames: names
                .filter((name) => !known.includes(name))
                .map((name) => ({ qFrom: 0, qCount: name.length })),
        };
    };
    return app;
}

/** The six variables of the default prefix, in the order they are created. */
export const DEFAULT_NAMES = [
    'vOnboardState',
    'vOnboardTourName',
    'vOnboardTourId',
    'vOnboardStepIndex',
    'vOnboardStepCount',
    'vOnboardTourRunning',
];
