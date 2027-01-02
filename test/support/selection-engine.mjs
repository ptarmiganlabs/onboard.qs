/**
 * A fake Qlik engine with selections, for the tests of step actions that make
 * them (#366). It holds a small data model and works out which values are
 * selected, possible and excluded, so a test can compare what is selected
 * before and after a tour.
 *
 * It behaves as measured on Qlik engines 12.2759 and 12.2941:
 *
 * - Calls are handled in the order they are made, at once. Only the answers
 *   come later. A call that reads something and is under way when something
 *   changes fails with error 15. One that changes something never does.
 * - Selecting values that are all excluded clears the selections in the way:
 *   in the order the fields were loaded in, until the rest can be seen with
 *   the new values. A locked field, or one with "always one selected value",
 *   is not cleared: if it is in the way, the engine answers false, and nothing
 *   changes.
 * - lowLevelSelect() with one value clears the field and answers true, if that
 *   is the field's only selected value that is still possible. A list object
 *   keeps it, and so does sending the value twice.
 * - Selecting nothing, or with a search that finds nothing, answers true and
 *   clears the field. A search selects possible values if it finds any. In
 *   double quotes it is the same search, in single quotes an exact value. The
 *   search of a set modifier knows no quotes.
 * - Also in single quotes, and in a set modifier, a text in parentheses is a
 *   group of searches, and one that starts with "=" an expression.
 * - When selecting, a bracket at the start is a quote, unless more follows
 *   after the closing one.
 * - A field with "always one selected value" answers false for several values
 *   or none, and for the value it already has, unless that comes from a list
 *   object or is sent twice.
 *   An excluded value clears what is in the way, as in any other field.
 * - Locking answers false for a field that is locked already, and for one in
 *   which nothing is selected.
 * - clearAll() covers every alternate state. It does nothing, without saying
 *   so, if the values it has to leave exclude each other.
 * - A bookmark replaces locked selections too, and brings its own locks. A
 *   field with "always one selected value" keeps its value, unless the bookmark
 *   has one for it, and what can't be seen with it is left out. A bookmark
 *   leaves a variable alone that holds a formula, or held one when it was
 *   saved. After it, getRawContent() still gives what was set before.
 * - While a selection is open in a chart, selecting fails with error 6003.
 * - One answer has at most 10,000 cells.
 *
 * An object has one layout object, which is updated each time anyone asks for
 * it, as in the Sense client.
 *
 * What is not measured but assumed: that a calculated field comes after all
 * others when selections are cleared, and that a field always has one value by
 * state.
 * The search in a list finds what selecting with it does, while the engine's
 * also finds single words.
 * Expressions are read and calculated, but only with the
 * functions listed in FUNCTIONS and AGGREGATIONS.
 */

/** The default state. */
const DEFAULT = '$';

/** The most cells in one answer. */
const MAX_CELLS = 10000;

/** The day number of 1970-01-01, as Qlik counts days. */
const EPOCH = 25569;

/**
 * The day number of a date.
 *
 * @param {string} date - The date, as YYYY-MM-DD.
 * @returns {number} Its number, or NaN for anything else.
 */
const dayNumber = (date) =>
    /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date) / 86400000 + EPOCH : NaN;

/**
 * Make an error as the engine gives it.
 *
 * @param {number} code - Its code.
 * @param {string} message - Its message.
 * @returns {Error} The error.
 */
const engineError = (code, message) => Object.assign(new Error(message), { code });

// ---------------------------------------------------------------------------
// Values and expressions
// ---------------------------------------------------------------------------

/**
 * A value: a text, with the number behind it or NaN. Null for a missing one.
 *
 * @typedef {{text: string, number: number}|null} Dual
 */

/**
 * Take a name out of its brackets.
 *
 * @param {string} name - `[Name]` or `Name`.
 * @returns {string} The name.
 */
const withoutBrackets = (name) =>
    name.startsWith('[') ? name.slice(1, -1).replaceAll(']]', ']') : name;

/**
 * Make a value.
 *
 * @param {string} text - Its text.
 * @param {number} [number] - Its number.
 * @returns {Dual} The value.
 */
const dual = (text, number = NaN) => ({ text, number });

/**
 * Make a value of a text typed in an expression or a variable: `12` is a number too.
 *
 * @param {string} text - The text.
 * @returns {Dual} The value.
 */
const typed = (text) => dual(text, text.trim() === '' ? NaN : Number(text));

/**
 * Make a value of a number.
 *
 * @param {number} number - The number.
 * @returns {Dual} The value, or null for none.
 */
const numeric = (number) => (Number.isNaN(number) ? null : dual(String(number), number));

/**
 * Make a value of a cell in the data model, where a text is never a number.
 *
 * @param {string|number|[string, number]|null|undefined} cell - The cell.
 * @returns {Dual} The value.
 */
function ofCell(cell) {
    if (cell === null || cell === undefined) return null;
    if (Array.isArray(cell)) return dual(...cell);
    return typeof cell === 'number' ? numeric(cell) : dual(cell);
}

/** What can be wrong with an expression. */
class ExpressionError extends Error {}

/** What an expression is made of, by kind. */
const TOKEN =
    /\s*(?:(?<text>'(?:[^']|'')*')|(?<search>"(?:[^"]|"")*")|(?<bracketed>\[(?:[^\]]|\]\])*\])|(?<number>\d+(?:\.\d+)?)|(?<name>[\p{L}_][\p{L}\p{N}_.#]*)|(?<sign><=|>=|<>|[-+*/&=<>(){},$]))/uy;

/**
 * Cut an expression into its parts.
 *
 * @param {string} source - The expression.
 * @returns {Array<{kind: string, value: string, raw: string, start: number}>} The parts, with
 *   where each is.
 */
function tokens(source) {
    const found = [];
    TOKEN.lastIndex = 0;
    const end = source.trimEnd().length;
    while (TOKEN.lastIndex < end) {
        const match = TOKEN.exec(source);
        if (!match) throw new ExpressionError('Error in expression');
        const [[kind, raw]] = Object.entries(match.groups).filter(([, part]) => part !== undefined);
        const quote = { text: "'", search: '"', bracketed: ']' }[kind];
        const start = TOKEN.lastIndex - raw.length;
        found.push({
            kind: kind === 'bracketed' ? 'name' : kind,
            value: quote ? raw.slice(1, -1).replaceAll(quote + quote, quote) : raw,
            bracketed: kind === 'bracketed',
            start,
            raw,
        });
    }
    return found;
}

/** Binary operators, the ones that bind least first. */
const LEVELS = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/']];

/**
 * Read an expression.
 *
 * @param {string} source - The expression, without a leading `=` and with its variables expanded.
 * @returns {object} What it says, as a tree for calculate().
 */
function parse(source) {
    const parts = tokens(source);
    let at = 0;
    const isSign = (sign) => parts[at]?.kind === 'sign' && parts[at].value === sign;
    const skip = (sign) => {
        if (!isSign(sign)) return false;
        at += 1;
        return true;
    };
    const expect = (sign) => {
        if (!skip(sign)) throw new ExpressionError(`Error in expression: '${sign}' expected`);
    };
    const take = (...kinds) => {
        const part = parts[at];
        if (!part || !kinds.includes(part.kind)) throw new ExpressionError('Error in expression');
        at += 1;
        return part;
    };

    /**
     * Read a set expression, such as `{1<[Region]={'North',"S*"}>}`.
     *
     * @returns {{all: boolean, modifiers: Array<{field: string, items: object[]}>}} The set.
     */
    const readSet = () => {
        expect('{');
        const set = { all: false, modifiers: [] };
        if (parts[at]?.value === '1') {
            set.all = true;
            at += 1;
        } else {
            skip('$');
        }
        if (skip('<')) {
            do {
                const field = take('name').value;
                expect('=');
                const items = [];
                if (skip('{')) {
                    do items.push(take('text', 'search', 'number', 'name'));
                    while (skip(','));
                    expect('}');
                }
                set.modifiers.push({ field, items });
            } while (skip(','));
            expect('>');
        }
        expect('}');
        return set;
    };

    const readOne = () => {
        if (skip('(')) {
            const inner = read(0);
            expect(')');
            return inner;
        }
        if (skip('-')) return { kind: 'negative', of: readOne() };
        const part = take('number', 'text', 'name', 'search');
        if (part.kind === 'number' || part.kind === 'text') {
            return { kind: 'value', value: typed(part.value) };
        }
        if (part.bracketed || !isSign('(')) return { ...part, kind: 'name', name: part.value };
        at += 1;
        const call = { kind: 'call', name: part.value.toLowerCase(), args: [] };
        if (!FUNCTIONS[call.name] && !AGGREGATIONS[call.name]) {
            throw new ExpressionError(`${part.value.toUpperCase()} is not a valid function`);
        }
        if (isSign('{')) call.set = readSet();
        if (parts[at]?.value.toLowerCase() === 'distinct') {
            call.distinct = true;
            at += 1;
        }
        if (!isSign(')')) {
            do call.args.push(read(0));
            while (skip(','));
        }
        expect(')');
        return call;
    };

    const read = (level) => {
        if (level === LEVELS.length) return readOne();
        let left = read(level + 1);
        while (parts[at]?.kind === 'sign' && LEVELS[level].includes(parts[at].value)) {
            const sign = parts[at].value;
            at += 1;
            left = { kind: 'operator', sign, left, right: read(level + 1) };
        }
        return left;
    };

    const tree = read(0);
    if (at < parts.length) throw new ExpressionError('Garbage after expression');
    return tree;
}

/**
 * List the names in an expression, except those in a set.
 *
 * @param {object} tree - The expression, from parse().
 * @returns {Array<{name: string, raw: string, start: number}>} The names, with where they are.
 */
const namesIn = (tree) =>
    tree.kind === 'name'
        ? [tree]
        : [tree.of, tree.left, tree.right, ...(tree.args ?? [])].filter(Boolean).flatMap(namesIn);

/**
 * Whether two values are equal: by number if both have one.
 *
 * @param {Dual} a - One.
 * @param {Dual} b - The other.
 * @returns {boolean} True if they are.
 */
const same = (a, b) =>
    Boolean(a && b) &&
    (Number.isNaN(a.number) || Number.isNaN(b.number) ? a.text === b.text : a.number === b.number);

/** The functions of a row or of plain values. */
const FUNCTIONS = {
    chr: (code) => dual(String.fromCharCode(code.number)),
    dual: (text, number) => dual(text.text, number.number),
    if: (test, yes, no = null) => (test?.number ? yes : no),
    match: (value, ...list) => numeric(list.findIndex((one) => same(value, one)) + 1),
    null: () => null,
    num: (value) => value && numeric(value.number),
    'num#': (value) => value && typed(value.text),
    subfield: (value, sign, place) =>
        ofCell(value?.text.split(sign.text)[place.number - 1] ?? null),
    text: (value) => value && dual(value.text),
    year: (value) => value && numeric(new Date((value.number - EPOCH) * 86400000).getUTCFullYear()),
};

/** The functions of many rows, given the values of the rows that aren't missing. */
const AGGREGATIONS = {
    concat: (values, sign) =>
        dual(
            values
                .map(({ text }) => text)
                .sort()
                .join(sign?.text ?? '')
        ),
    count: (values) => numeric(values.length),
    max: (values) => values.reduce((a, b) => (a && a.number >= b.number ? a : b), null),
    min: (values) => values.reduce((a, b) => (a && a.number <= b.number ? a : b), null),
    only: (values) => (new Set(values.map(({ text }) => text)).size === 1 ? values[0] : null),
    sum: (values) => numeric(values.reduce((sum, { number }) => sum + (number || 0), 0)),
};

/**
 * Calculate with an operator.
 *
 * @param {string} sign - The operator.
 * @param {Dual} a - What is on its left.
 * @param {Dual} b - What is on its right.
 * @returns {Dual} The result. True is -1, as in Qlik.
 */
function operate(sign, a, b) {
    if (sign === '&') return dual(`${a?.text ?? ''}${b?.text ?? ''}`);
    const [x, y] = [a?.number ?? NaN, b?.number ?? NaN];
    const results = {
        '+': () => x + y,
        '-': () => x - y,
        '*': () => x * y,
        '/': () => (y === 0 ? NaN : x / y),
        '=': () => -same(a, b),
        '<>': () => -!same(a, b),
        '<': () => -(x < y),
        '>': () => -(x > y),
        '<=': () => -(x <= y),
        '>=': () => -(x >= y),
    };
    return numeric(results[sign]());
}

// ---------------------------------------------------------------------------
// The data
// ---------------------------------------------------------------------------

/** Dates for the data below. */
const DAYS = [
    '2024-01-15',
    '2025-02-15',
    '2025-03-15',
    '2026-04-15',
    '2024-05-15',
    '2026-06-15',
    '2026-07-15',
];

/**
 * The data that tests use unless they bring their own: tables by column. A
 * cell is a text, a number, or a text with the number behind it.
 */
export const SALES = {
    Region: ['North', 'North', 'South', 'South', 'East', 'West', 'Northwest'],
    Product: ['Shoes', 'Hats', 'Shoes', 'Coats', 'Hats', 'Coats', 'Scarfs'],
    Year: [2024, 2025, 2025, 2026, 2024, 2026, 2026],
    Day: DAYS.map((day) => [day, dayNumber(day)]),
    Amount: [1000.5, 2000, 3000.25, 4000, 5000, 6000, 7000].map((n) => [
        n.toFixed(2).replace(/^(\d)/, '$1 '),
        n,
    ]),
    Sales: [100, 200, 300, 400, 500, 600, 50],
    Size: [
        ['Small', 1],
        ['Medium', 2],
        ['Large', 3],
        ['Small', 1],
        ['Medium', 2],
        ['Large', 3],
        ['Small', 1],
    ],
    Note: ['x*y', "it's", 'a$(b)c', '$(vYear)', 'a;b', '"quoted"', 'a]b'],
    _Team: ['Red', 'Blue', 'Red', 'Blue', 'Red', 'Blue', 'Red'],
};

/** Two fields where each value goes with one or two of the other. */
const PAIRS = { Left: [1, 2, 2, 3, 3], Right: ['x', 'x', 'y', 'y', 'z'] };

/**
 * A field, or a formula that is selected in as if it were one.
 *
 * @typedef {object} Field
 * @property {string} name - Its name in the selections bar: a formula starts with `=`.
 * @property {number} table - Which table it is in.
 * @property {Dual[]} values - Its values. A value's place is its element number.
 * @property {Map<string, number>} elementWith - The element number of each text.
 * @property {number[]} elementOf - The element number in each row, or -1.
 * @property {number[][]} rowsOf - The rows of each value.
 */

/**
 * Collect the values of a column.
 *
 * @param {string} name - The field's name.
 * @param {number} table - Which table it is in.
 * @param {Dual[]} column - The value in each row.
 * @returns {Field} The field.
 */
function makeField(name, table, column) {
    const elementWith = new Map();
    const field = { name, table, values: [], elementWith, elementOf: [], rowsOf: [] };
    column.forEach((value, row) => {
        if (value && !elementWith.has(value.text)) {
            elementWith.set(value.text, field.values.length);
            field.values.push(value);
            field.rowsOf.push([]);
        }
        const element = value ? elementWith.get(value.text) : -1;
        field.elementOf.push(element);
        if (value) field.rowsOf[element].push(row);
    });
    return field;
}

/**
 * Create an app in the fake engine.
 *
 * @param {object} [model] - What the app has.
 * @param {Array<{[field: string]: Array<string|number|[string, number]|null>}>} [model.tables] - Its
 *   data. Tables are not associated with each other.
 * @param {string[]} [model.dates] - Fields whose numbers are searched as dates.
 * @param {{[name: string]: string}} [model.derived] - Fields of a calendar, with their formulas.
 * @param {string[]} [model.states] - Alternate states.
 * @param {{[name: string]: string}} [model.variables] - Variables with their definitions.
 * @returns {object} The app. Besides what an app in the Sense client has, it has `user`, what the
 *   user does, and `selected()`, and the ways to disturb a call described where they are made.
 */
export function selectionApp({
    tables = [SALES, PAIRS],
    dates = ['Day'],
    derived = { 'Day.autoCalendar.Year': '=Year(Day)' },
    states = ['Compare'],
    variables = { vMeasure: 'Sales', vYear: '2025', vTotal: '=Sum(Sales)' },
} = {}) {
    const fields = new Map();
    const sizes = tables.map((table) => Object.values(table)[0].length);
    tables.forEach((table, index) => {
        for (const [name, cells] of Object.entries(table)) {
            fields.set(name, makeField(name, index, cells.map(ofCell)));
        }
    });

    /**
     * What is selected, by state and field name, oldest first.
     *
     * @type {Map<string, Map<string, {field: Field, elements: Set<number>, locked: boolean}>>}
     */
    let selections = new Map([DEFAULT, ...states].map((state) => [state, new Map()]));
    /** Fields with "always one selected value", each with its state. */
    const alwaysOne = new Set();
    /** What was selected before the selection that is open in a chart, if one is. */
    let beforeOpen = null;
    const held = new Map();
    const bookmarks = new Map();
    for (const [name, definition] of Object.entries(variables)) addVariable(name, definition);

    // -- Expressions --------------------------------------------------------

    /**
     * Add a variable.
     *
     * @param {string} name - Its name.
     * @param {string} definition - Its value or formula.
     * @param {object} [properties] - Its properties.
     */
    function addVariable(name, definition, properties = { qName: name, qDefinition: definition }) {
        held.set(name, { properties, content: definition, raw: definition, layout: {} });
    }

    /**
     * Whether a variable holds a formula.
     *
     * @param {{content: string|Dual}} variable - The variable.
     * @returns {boolean} True if it does.
     */
    const holdsFormula = ({ content }) => typeof content === 'string' && content.startsWith('=');

    /**
     * What a variable gives.
     *
     * @param {string} name - Its name.
     * @returns {Dual} The value.
     */
    function valueOf(name) {
        const variable = held.get(name);
        if (holdsFormula(variable)) return evaluate(variable.content);
        return typeof variable.content === 'string' ? typed(variable.content) : variable.content;
    }

    /**
     * Put the variables in an expression in the place of each `$(name)`, as the engine does before
     * it reads it. One that the app doesn't have gives nothing.
     *
     * @param {string} source - The expression.
     * @returns {string} The expression to read.
     */
    function expand(source) {
        const text = source.replaceAll(/\$\(([^()]*)\)/g, (_all, name) =>
            held.has(name) ? (valueOf(name)?.text ?? '') : ''
        );
        if (text.includes('$(')) throw new ExpressionError("Error in expression: ')' expected");
        return text;
    }

    /**
     * Find the field that an object or an expression names.
     *
     * @param {string} name - Its name, without brackets, or a formula.
     * @returns {Field|undefined} The field.
     */
    function fieldNamed(name) {
        if (fields.has(name)) return fields.get(name);
        if (Object.hasOwn(derived, name)) return fieldNamed(derived[name]);
        if (!name.startsWith('=')) return undefined;
        const tree = parse(expand(name.slice(1)));
        const used = namesIn(tree).find((one) => fields.has(one.name));
        if (!used) return undefined;
        const { table } = fields.get(used.name);
        const column = Array.from({ length: sizes[table] }, (_none, row) =>
            calculate(tree, { row })
        );
        fields.set(name, makeField(name, table, column));
        return fields.get(name);
    }

    /**
     * Find the field of a dimension.
     *
     * @param {string} definition - `[Name]`, `Name` or a formula.
     * @returns {Field|undefined} The field.
     */
    const fieldOf = (definition) => fieldNamed(withoutBrackets(definition));

    /**
     * The values of a field that a set modifier or a search asks for.
     *
     * @param {Field} field - The field.
     * @param {string} search - The search, as in a filter pane.
     * @returns {Set<number>} Their element numbers. Empty for a search that can't be read.
     */
    function find(field, search) {
        const among = (test) =>
            new Set(field.values.keys().filter((element) => test(field.values[element], element)));
        if (search.startsWith('=')) {
            try {
                const tree = parse(expand(search.slice(1)));
                const memo = new Map();
                return among((_value, element) =>
                    Boolean(calculate(tree, { within: { field, element }, memo })?.number)
                );
            } catch (err) {
                if (err instanceof ExpressionError) return new Set();
                throw err;
            }
        }
        const text = search.trim();
        if (/^\(.+\)$/s.test(text)) {
            const parts = text.slice(1, -1).split('|');
            return new Set(parts.flatMap((part) => [...find(field, part)]));
        }
        if (/^[<>]/.test(text)) {
            const limits = [...text.matchAll(/([<>]=?)([^<>=]+)/g)].map(([, sign, limit]) => ({
                sign,
                // In a date field the limits are dates, and a plain number finds nothing
                limit: numeric(dates.includes(field.name) ? dayNumber(limit) : Number(limit)),
            }));
            return among((value) =>
                limits.every(({ sign, limit }) => operate(sign, value, limit).number !== 0)
            );
        }
        const pattern = text
            .replaceAll(/[\\^$.+()[\]{}|]/g, '\\$&')
            .replaceAll('*', '.*')
            .replaceAll('?', '.');
        // What it stands for isn't known, but not for itself
        if (text.includes('^') && text !== '^') return new Set();
        const regex = new RegExp(`^${pattern}$`, 'isu');
        return among((value) => regex.test(value.text));
    }

    /**
     * The values of a field that selecting with a search asks for.
     *
     * @param {Field} field - The field.
     * @param {string} search - The search, which can be in quotes.
     * @returns {Set<number>} Their element numbers.
     */
    function findAsTyped(field, search) {
        const [, quote, inside] = /^(["'])(.*?)\1?$/s.exec(search) ?? [];
        if (!quote) return find(field, search.trim().replace(/^\[([^\]]*)\]?$/s, '$1'));
        const text = inside.replaceAll(quote + quote, quote);
        return quote === '"' ? find(field, text) : findText(field, text);
    }

    /**
     * The values of a field that a text in single quotes asks for.
     *
     * @param {Field} field - The field.
     * @param {string} text - The text, without the quotes.
     * @returns {Set<number>} Their element numbers.
     */
    function findText(field, text) {
        // Still a group, or an expression
        if (/^(=|\(.+\)$)/s.test(text)) return find(field, text);
        const element = field.elementWith.get(text);
        return new Set(element === undefined ? [] : [element]);
    }

    /**
     * The selections that an aggregation's set gives, in the default state.
     *
     * @param {object} [set] - The set, from parse().
     * @returns {Map<string, {field: Field, elements: Set<number>}>} The selections.
     */
    function selectionsOf(set) {
        const result = new Map(set?.all ? [] : selections.get(DEFAULT));
        for (const { field: name, items } of set?.modifiers ?? []) {
            const field = fieldNamed(name);
            if (!field) throw new ExpressionError('Error in set modifier');
            result.delete(field.name);
            if (items.length === 0) continue;
            const elements = new Set(
                items.flatMap(({ kind, value }) => {
                    if (kind === 'search') return [...find(field, value)];
                    if (kind !== 'number') return [...findText(field, value)];
                    return [...field.values.keys()].filter(
                        (element) => field.values[element].number === Number(value)
                    );
                })
            );
            result.set(field.name, { field, elements });
        }
        return result;
    }

    /**
     * Calculate an expression.
     *
     * @param {object} tree - The expression, from parse().
     * @param {object} [where] - Where it is calculated.
     * @param {number} [where.row] - In a row of the data.
     * @param {{field: Field, element: number}} [where.within] - For one value of a dimension.
     * @param {Map<object, Map>} [where.memo] - Keeps the sets, if it is calculated for many values.
     * @returns {Dual} The result.
     */
    function calculate(tree, where = {}) {
        const { row, within, memo = new Map() } = where;
        switch (tree.kind) {
            case 'value':
                return tree.value;
            case 'negative':
                return numeric(-(calculate(tree.of, where)?.number ?? NaN));
            case 'operator':
                return operate(
                    tree.sign,
                    calculate(tree.left, where),
                    calculate(tree.right, where)
                );
            case 'name': {
                const field = fieldNamed(tree.name);
                if (!field) return held.has(tree.name) ? valueOf(tree.name) : null;
                if (row !== undefined) return field.values[field.elementOf[row]] ?? null;
                return calculate({ kind: 'call', name: 'only', args: [tree] }, where);
            }
        }
        if (FUNCTIONS[tree.name]) {
            return FUNCTIONS[tree.name](...tree.args.map((arg) => calculate(arg, where)));
        }
        const [what, ...settings] = tree.args;
        const field = namesIn(what)
            .map(({ name }) => fieldNamed(name))
            .find(Boolean);
        if (!field) return calculate(what, where);
        if (!memo.has(tree)) memo.set(tree, selectionsOf(tree.set));
        const chosen = [...memo.get(tree).values()].filter(
            (one) => one.field.table === field.table
        );
        const inTable = within && within.field.table === field.table;
        const rows = inTable
            ? within.field.rowsOf[within.element]
            : Array.from({ length: sizes[field.table] }, (_none, i) => i);
        const values = rows
            .filter((i) => chosen.every((one) => one.elements.has(one.field.elementOf[i])))
            .map((i) => calculate(what, { row: i }))
            .filter((value) => value !== null);
        const unique = new Map(values.map((value) => [value.text, value]));
        return AGGREGATIONS[tree.name](
            tree.distinct ? [...unique.values()] : values,
            ...settings.map((arg) => calculate(arg, where))
        );
    }

    /**
     * Calculate an expression given as text.
     *
     * @param {string} source - The expression, with or without a leading `=`.
     * @returns {Dual} The result, or a message if it can't be read.
     */
    function evaluate(source) {
        try {
            return calculate(parse(expand(source.replace(/^=/, ''))));
        } catch (err) {
            if (err instanceof ExpressionError) return dual(`Error: ${err.message}`);
            throw err;
        }
    }

    // -- Selections ---------------------------------------------------------

    /**
     * Whether some values of a field go with some selections.
     *
     * @param {Field} field - The field.
     * @param {Iterable<number>} elements - The values.
     * @param {Array<{field: Field, elements: Set<number>}>} others - The selections.
     * @returns {boolean} True if a row has all of it.
     */
    function goTogether(field, elements, others) {
        const inTable = others.filter((one) => one.field.table === field.table);
        for (const element of elements) {
            const fits = (row) =>
                inTable.every((one) => one.elements.has(one.field.elementOf[row]));
            if (field.rowsOf[element].some(fits)) return true;
        }
        return false;
    }

    /**
     * The selections in other fields than one.
     *
     * @param {string} state - The state.
     * @param {Field} field - The field.
     * @returns {Array<object>} The selections, oldest first.
     */
    const othersThan = (state, field) =>
        [...selections.get(state).values()].filter((one) => one.field !== field);

    /**
     * Compare two selections by the order in which the script loads their fields.
     *
     * @param {{field: Field}} a - The one.
     * @param {{field: Field}} b - The other.
     * @returns {number} Below zero if a comes first. A calculated field comes last.
     */
    const byLoadOrder = (a, b) => {
        const names = [...fields.keys()];
        const placeOf = ({ field }) =>
            fields.has(field.name) ? names.indexOf(field.name) : Infinity;
        return placeOf(a) === placeOf(b) ? 0 : placeOf(a) - placeOf(b);
    };

    /**
     * Whether a field always has one selected value.
     *
     * @param {string} state - The state.
     * @param {Field} field - The field.
     * @returns {boolean} True if it does.
     */
    const hasAlwaysOne = (state, field) => alwaysOne.has(`${state} ${field.name}`);

    /**
     * Select values in a field, instead of what is selected.
     *
     * @param {string} state - The state.
     * @param {Field} field - The field.
     * @param {number[]} elements - The values.
     * @param {boolean} [evenLocked] - Whether to do it in a locked field too.
     * @returns {boolean} False if it is refused.
     */
    function select(state, field, elements, evenLocked = false) {
        const chosen = selections.get(state);
        const now = chosen.get(field.name);
        if (now?.locked && !evenLocked) return false;
        const others = othersThan(state, field);
        const fits = (among) => goTogether(field, elements, among);
        if (hasAlwaysOne(state, field)) {
            if (new Set(elements).size !== 1 || now?.elements.has(elements[0])) return false;
        }
        if (elements.length === 0) {
            chosen.delete(field.name);
            return true;
        }
        if (!fits(others)) {
            const isHeld = (one) => one.locked || hasAlwaysOne(state, one.field);
            const staying = others.filter(isHeld);
            if (!fits(staying)) return false;
            const free = others.filter((one) => !isHeld(one)).sort(byLoadOrder);
            while (!fits([...staying, ...free])) chosen.delete(free.shift().field.name);
        }
        chosen.set(field.name, {
            field,
            elements: new Set(elements),
            locked: now?.locked ?? false,
        });
        return true;
    }

    /**
     * Select what a search finds in a field.
     *
     * @param {string} state - The state.
     * @param {Field} field - The field.
     * @param {string} search - The search.
     * @returns {boolean} False if it is refused.
     */
    function selectBySearch(state, field, search) {
        const found = [...findAsTyped(field, search)];
        const others = othersThan(state, field);
        const possible = found.filter((element) => goTogether(field, [element], others));
        const elements = possible.length > 0 ? possible : found;
        const now = selections.get(state).get(field.name);
        // Unlike by number, this is not refused for the value it has
        if (hasAlwaysOne(state, field) && elements.length === 1 && !now?.locked) {
            if (now?.elements.has(elements[0])) return true;
        }
        return select(state, field, elements);
    }

    /**
     * Clear a field.
     *
     * @param {string} state - The state.
     * @param {Field} field - The field.
     * @returns {boolean} False if it is refused.
     */
    const clear = (state, field) => select(state, field, []);

    /**
     * Lock a field.
     *
     * @param {string} state - The state.
     * @param {Field} field - The field.
     * @returns {boolean} False if nothing is selected in it, or if it is locked already.
     */
    function lock(state, field) {
        const now = selections.get(state).get(field.name);
        if (!now || now.locked) return false;
        now.locked = true;
        return true;
    }

    /**
     * Clear all fields in all states.
     *
     * @param {boolean} [lockedToo] - Whether to clear locked fields too.
     */
    function clearAll(lockedToo = false) {
        for (const [state, chosen] of selections) {
            const staying = [...chosen.values()].filter(
                (one) => hasAlwaysOne(state, one.field) || (one.locked && !lockedToo)
            );
            // Without a word, if what stays can't be seen together
            if (staying.some((one) => !goTogether(one.field, one.elements, staying))) {
                continue;
            }
            for (const one of chosen.values()) {
                if (!staying.includes(one)) chosen.delete(one.field.name);
                else if (lockedToo) one.locked = false;
            }
        }
    }

    /**
     * Copy what is selected.
     *
     * @returns {typeof selections} The copy.
     */
    const copyOfSelections = () =>
        new Map(
            [...selections].map(([state, chosen]) => [
                state,
                new Map([...chosen].map(([name, one]) => [name, { ...one }])),
            ])
        );

    /**
     * How the engine marks each value of a field.
     *
     * @param {string} state - The state.
     * @param {Field} field - The field.
     * @returns {string[]} The mark by element number.
     */
    function marksOf(state, field) {
        const now = selections.get(state).get(field.name);
        const others = othersThan(state, field);
        return field.values.map((_value, element) => {
            const possible = goTogether(field, [element], others);
            if (now?.elements.has(element)) {
                return `${possible ? '' : 'X'}${now.locked ? 'L' : 'S'}`;
            }
            if (!possible) return 'X';
            return now ? 'A' : 'O';
        });
    }

    // -- Calls --------------------------------------------------------------

    const running = new Set();
    const failures = [];
    const meanwhile = [];
    const unanswered = new Map();

    /** Tell the calls under way that read something that the engine has dropped them. */
    const dropReads = () => {
        version += 1;
        running.forEach((call) => (call.dropped = true));
    };

    /**
     * Take the first of some plans for a call.
     *
     * @param {Array<{name: string, times: number}>} plans - The plans.
     * @param {string} name - The call's name.
     * @returns {object|undefined} The plan, if there is one.
     */
    function planFor(plans, name) {
        const plan = plans.find((one) => one.name === name && one.times > 0);
        if (plan) plan.times -= 1;
        return plan;
    }

    /**
     * Give an answer a little later, or when the test lets it.
     *
     * @param {string} name - The call's name.
     * @returns {Promise<void>} Resolves then.
     */
    async function answer(name) {
        for (let turn = 0; turn < 3; turn++) await null;
        const wait = unanswered.get(name);
        if (!wait) return;
        wait.isReached = true;
        await wait.released;
    }

    /**
     * Handle a call that reads something.
     *
     * @template T
     * @param {string} name - Its name.
     * @param {() => T} work - Reads it.
     * @returns {Promise<T>} The answer.
     */
    async function read(name, work) {
        app.calls.push(name);
        const failure = planFor(failures, name);
        if (failure) {
            await null;
            throw failure.error;
        }
        const call = { dropped: false };
        running.add(call);
        try {
            const result = work();
            planFor(meanwhile, name)?.act();
            await null;
            if (call.dropped) throw engineError(15, 'Request aborted');
            await answer(name);
            return result;
        } finally {
            running.delete(call);
        }
    }

    /**
     * Handle a call that changes something: at once, whatever is under way.
     *
     * @template T
     * @param {string} name - Its name.
     * @param {string} detail - What it is about, for the list of changes.
     * @param {() => T} work - Makes the change. Gives false if it is refused.
     * @param {boolean} [selects] - Whether it can't be done while a selection is open in a chart.
     * @returns {Promise<T>} The answer.
     */
    async function change(name, detail, work, selects = true) {
        app.calls.push(name);
        const failure = planFor(failures, name);
        if (failure) {
            await null;
            throw failure.error;
        }
        if (selects && beforeOpen) {
            await null;
            throw engineError(6003, 'Function not allowed on this object in app modal mode');
        }
        const result = work();
        app.changes.push(
            `${name}${detail === '' ? '' : ` ${detail}`}${result === false ? ' refused' : ''}`
        );
        if (result !== false) dropReads();
        await answer(name);
        return result;
    }

    /**
     * The error for something that isn't there.
     *
     * @returns {Error|object} The error, as the test wants it.
     */
    const missing = () => {
        const error = engineError(app.missingCode, 'Object not found');
        // Sense has a wrapper of its own around some errors
        return app.wrapsErrors ? { error } : error;
    };

    /**
     * Create what has a layout: one object, updated by each answer.
     *
     * @param {string} name - Names the calls for it: `layout of <name>`.
     * @param {() => object} give - Gives the layout as it is now.
     * @param {object} [layout] - The object to update.
     * @returns {() => Promise<object>} The getLayout() for it.
     */
    const layoutOf =
        (name, give, layout = {}) =>
        async () => {
            const now = await read(`layout of ${name}`, give);
            for (const key of Object.keys(layout)) delete layout[key];
            return Object.assign(layout, now);
        };

    /**
     * Cut a page out of some rows.
     *
     * @param {Array<object>} cells - The one cell of each row.
     * @param {Array<{qTop: number, qWidth: number, qHeight: number}>} pages - The pages.
     * @returns {Array<{qMatrix: object[][]}>} The pages.
     */
    function cutPages(cells, pages) {
        const size = pages.reduce((sum, page) => sum + page.qWidth * page.qHeight, 0);
        if (size > MAX_CELLS) throw engineError(6001, 'Result too large');
        return pages.map(({ qTop, qHeight }) => ({
            qMatrix: cells.slice(qTop, qTop + qHeight).map((cell) => [cell]),
        }));
    }

    /**
     * A cell for a value.
     *
     * @param {Field} field - The field.
     * @param {number} element - The value's element number.
     * @param {string} [mark] - How the engine marks it.
     * @returns {object} The cell.
     */
    const cellOf = (field, element, mark) => {
        const { text, number } = field.values[element];
        return {
            qText: text,
            qNum: Number.isNaN(number) ? 'NaN' : number,
            qElemNumber: element,
            ...(mark ? { qState: mark } : {}),
        };
    };

    /**
     * The one cell of each row in a list object.
     *
     * @param {object} definition - Its qListObjectDef.
     * @returns {object[]} The cells.
     */
    function listCells({ qStateName = DEFAULT, qDef, qShowAlternatives = false }) {
        const field = fieldOf(qDef.qFieldDefs[0]);
        if (!field) return [];
        const marks = marksOf(qStateName, field);
        const elements = [...field.values.keys()];
        if (qDef.qSortCriterias?.[0]?.qSortByState === 1) {
            // Those excluded by a later selection come after the possible ones
            const order = ['S', 'L', 'O', 'A', 'XS', 'XL', 'X'];
            const rank = marks.map((mark) => order.indexOf(mark));
            elements.sort((a, b) => rank[a] - rank[b] || a - b);
        }
        return elements.map((element) => {
            const mark = marks[element];
            return cellOf(field, element, mark === 'A' && !qShowAlternatives ? 'X' : mark);
        });
    }

    /**
     * The first cell of each row in a hypercube with one dimension and one measure.
     *
     * @param {object} definition - Its qHyperCubeDef.
     * @returns {object[]} The cells.
     */
    function cubeCells({ qDimensions, qMeasures, qSuppressZero }) {
        const field = fieldOf(qDimensions[0].qDef.qFieldDefs[0]);
        if (!field) return [];
        const memo = new Map();
        let tree;
        try {
            tree = parse(expand(qMeasures[0].qDef.qDef.replace(/^=/, '')));
        } catch (err) {
            if (!(err instanceof ExpressionError)) throw err;
        }
        return [...field.values.keys()]
            .filter((element) => {
                const value = tree && calculate(tree, { within: { field, element }, memo });
                return !qSuppressZero || Boolean(value?.number);
            })
            .map((element) => cellOf(field, element));
    }

    /**
     * The selections bar of a state.
     *
     * @param {string} state - The state.
     * @returns {object[]} Its fields.
     */
    const barOf = (state) =>
        [...selections.get(state).values()].map(({ field, elements, locked }) => {
            const marks = marksOf(state, field);
            const count = (mark) => marks.filter((one) => one === mark).length;
            const selected = count('S') + count('L');
            return {
                qField: field.name,
                qLocked: locked,
                qOneAndOnlyOne: hasAlwaysOne(state, field),
                qTotal: field.values.length,
                // Without those that a later selection excludes
                qSelectedCount: selected,
                qSelected:
                    elements.size > 6
                        ? `${elements.size} of ${field.values.length}`
                        : [...elements].map((element) => field.values[element].text).join(', '),
                qStateCounts: {
                    qLocked: count('L'),
                    qSelected: count('S'),
                    qOption: 0,
                    qDeselected: 0,
                    qAlternative: count('A'),
                    qExcluded: count('X'),
                    qSelectedExcluded: count('XS'),
                    qLockedExcluded: count('XL'),
                },
            };
        });

    /**
     * What a session object has in its layout.
     *
     * @param {object} definition - Its properties.
     * @returns {object} The layout.
     */
    function layoutFor(definition) {
        const { qListObjectDef: list, qHyperCubeDef: cube } = definition;
        if (list) return { qListObject: { qSize: { qcx: 1, qcy: listCells(list).length } } };
        if (cube) {
            const cells = cubeCells(cube);
            return {
                qHyperCube: {
                    qSize: { qcx: 2, qcy: cells.length },
                    qDataPages: cutPages(cells, cube.qInitialDataFetch ?? []),
                },
            };
        }
        if (definition.bars) return { bars: definition.bars.map(layoutFor) };
        if (definition.qSelectionObjectDef) {
            const { qStateName = DEFAULT } = definition.qSelectionObjectDef;
            return { qSelectionObject: { qSelections: barOf(qStateName) } };
        }
        if (definition.qVariableListDef) {
            return { qVariableList: { qItems: [...held.keys()].map((qName) => ({ qName })) } };
        }
        if (definition.qFieldListDef) {
            const { qShowHidden, qShowDerivedFields } = definition.qFieldListDef;
            const shown = Object.keys(Object.assign({}, ...tables)).filter(
                (name) => qShowHidden || !name.startsWith('_')
            );
            return {
                qFieldList: {
                    qItems: shown.map((qName) => {
                        const calendar = Object.keys(derived)
                            .filter((name) => name.startsWith(`${qName}.`))
                            .map((name) => ({ qName: name }));
                        return {
                            qName,
                            ...(qShowDerivedFields && calendar.length > 0
                                ? {
                                      qDerivedFieldData: {
                                          qDerivedFieldLists: [{ qFieldDefs: calendar }],
                                      },
                                  }
                                : {}),
                        };
                    }),
                },
            };
        }
        if (definition.qBookmarkListDef) {
            return {
                qBookmarkList: {
                    qItems: [...bookmarks].map(([qId, { title, published }]) => ({
                        qInfo: { qId, qType: 'bookmark' },
                        qMeta: { title, ...(published === undefined ? {} : { published }) },
                        qData: { title },
                    })),
                },
            };
        }
        return {};
    }

    /**
     * The calls that select in a field, the same for a field and a list object.
     *
     * @param {string} state - The state.
     * @param {Field} field - The field.
     * @param {string} name - The name of the call that selects by element number.
     * @returns {{pick: Function, lock: Function, clear: Function}} The calls.
     */
    function controls(state, field, name) {
        const label = `${state === DEFAULT ? '' : `${state} `}${field.name}`;
        return {
            pick: (elements, toggle, evenLocked) =>
                change(
                    name,
                    `${label} ${elements.length > 20 ? elements.length : [...new Set(elements)]}`,
                    () => {
                        if (elements.some((element) => !field.values[element])) {
                            throw engineError(8, 'Invalid parameters');
                        }
                        const had = selections.get(state).get(field.name)?.elements ?? new Set();
                        const wanted = toggle
                            ? [
                                  ...[...had].filter((element) => !elements.includes(element)),
                                  ...elements.filter((element) => !had.has(element)),
                              ]
                            : elements;
                        const isOne = new Set(elements).size === 1;
                        if (toggle || !isOne || !had.has(elements[0])) {
                            return select(state, field, wanted, evenLocked);
                        }
                        // One value that is selected already
                        const isKept = name !== 'lowLevelSelect' || elements.length > 1;
                        const { locked } = selections.get(state).get(field.name);
                        const others = othersThan(state, field);
                        if (hasAlwaysOne(state, field)) {
                            // Refused if another such field excludes the value, though it is there
                            const fixed = others.filter((one) => hasAlwaysOne(state, one.field));
                            const isFree = goTogether(field, [elements[0]], fixed);
                            return isKept && isFree && (!locked || evenLocked);
                        }
                        const shown = [...had].filter((one) => goTogether(field, [one], others));
                        const isOnlyOne = shown.length === 1 && shown[0] === elements[0];
                        return select(state, field, isOnlyOne && !isKept ? [] : wanted, evenLocked);
                    }
                ),
            lock: () => change('lock', label, () => lock(state, field)),
            clear: () => change('clear', label, () => clear(state, field)),
            search: (text) =>
                change('select', `${label} ${text}`, () => selectBySearch(state, field, text)),
        };
    }

    /**
     * The client's object for a variable.
     *
     * @param {string} name - The variable's name.
     * @returns {object} The object.
     */
    function variableHandle(name) {
        const variable = held.get(name);
        const setTo = (content, raw) => {
            const { text } = typeof content === 'string' ? typed(content) : content;
            return change(
                'set',
                `${name}=${text}`.replaceAll('\u001f', '|'),
                () => {
                    Object.assign(variable, { content, raw });
                },
                false
            );
        };
        return {
            getProperties: () => read('properties of variable', () => variable.properties),
            getRawContent: () => read('raw content', () => variable.raw),
            getLayout: layoutOf(
                'variable',
                () => {
                    const value = valueOf(name) ?? dual('-');
                    return {
                        ...(value.text === '' ? {} : { qText: value.text }),
                        qNum: Number.isNaN(value.number) ? 'NaN' : value.number,
                    };
                },
                variable.layout
            ),
            setStringValue: (text) => setTo(text, text),
            setNumValue: (number) => setTo(numeric(number), ''),
            setDualValue: (text, number) => setTo(dual(text, number), text),
        };
    }

    /** Counts the changes of the app, for the objects that keep their layout. */
    let version = 0;

    /**
     * What a session object is for, by its definition.
     *
     * @param {object} definition - The definition.
     * @returns {string} The type that the extension gives such an object.
     */
    const purposeOf = (definition) =>
        ({
            bars: 'CurrentSelections',
            qSelectionObjectDef: 'CurrentSelections',
            qListObjectDef: 'FieldValues',
            qHyperCubeDef: 'FieldValues',
            qVariableListDef: 'VariableList',
            qFieldListDef: 'FieldList',
            qBookmarkListDef: 'BookmarkList',
        })[Object.keys(definition).find((name) => name !== 'qInfo')] ?? definition.qInfo.qType;

    /**
     * The client's object for a session object.
     *
     * Its layout is one object, updated by each answer, and given again without
     * asking the engine until the client has heard of a change. Soft patches
     * are on top of its properties. Calls that are sent together with them, the
     * engine can do in another order. Here it always does: what is read gives
     * the definition from before the patches, and clearing them is done last.
     *
     * @param {string} id - Its ID.
     * @param {object} properties - Its properties.
     * @returns {object} The object.
     */
    function sessionObject(id, properties) {
        let patched = {};
        let found = null;
        let heard = null;
        let defined = 0;
        const current = () => `${version} ${defined}`;
        const layout = {};
        // Also the parts of it, for whoever has kept one
        const empty = (part) => {
            for (const value of Object.values(part)) {
                if (value && typeof value === 'object') empty(value);
            }
            if (Array.isArray(part)) part.length = 0;
            else for (const key of Object.keys(part)) delete part[key];
        };
        const definition = () => ({ ...properties, ...patched });
        const inObject = (call) =>
            app.objects.has(id) ? call() : Promise.reject(engineError(-32602, 'Invalid handle'));
        const calls = () => {
            const { qStateName = DEFAULT, qDef } = definition().qListObjectDef;
            return controls(qStateName, fieldOf(qDef.qFieldDefs[0]), 'selectListObjectValues');
        };
        const partOf = (name) => {
            const part = definition()[name];
            if (!part) throw engineError(-32602, 'Sub object path not found');
            return part;
        };
        const getLayout = async () => {
            if (heard === current()) return layout;
            const now = current();
            const given = await read(`layout of ${purposeOf(definition())}`, () => {
                const result = layoutFor(definition());
                if (found) result.qListObject.qSize.qcy = found.size;
                return result;
            });
            empty(layout);
            heard = now;
            return Object.assign(layout, given);
        };
        return {
            id,
            getLayout: () => inObject(getLayout),
            applyPatches: (patches, isSoft) =>
                inObject(async () => {
                    const added = await read('applyPatches', () => {
                        // That would be a change that the user can undo in edit mode
                        if (!isSoft) throw engineError(5, 'Access denied');
                        return patches.map(({ qOp, qPath, qValue }) => {
                            if (qOp !== 'add') throw engineError(8, 'Invalid parameters');
                            return [qPath.slice(1), JSON.parse(qValue)];
                        });
                    });
                    Object.assign(patched, Object.fromEntries(added));
                    defined += 1;
                }),
            clearSoftPatches: () =>
                inObject(async () => {
                    await read('clearSoftPatches', () => {});
                    await null;
                    patched = {};
                    found = null;
                    defined += 1;
                }),
            getListObjectData: (_path, pages) =>
                inObject(() =>
                    read('getListObjectData', () =>
                        cutPages(listCells(partOf('qListObjectDef')), pages)
                    )
                ),
            getHyperCubeData: (_path, pages) =>
                inObject(() =>
                    read('getHyperCubeData', () =>
                        cutPages(cubeCells(partOf('qHyperCubeDef')), pages)
                    )
                ),
            searchListObjectFor: (_path, search) =>
                inObject(async () => {
                    await read('searchListObjectFor', () => {
                        found = findAsTyped(
                            fieldOf(partOf('qListObjectDef').qDef.qFieldDefs[0]),
                            search
                        );
                    });
                    defined += 1;
                    return true;
                }),
            selectListObjectValues: (_path, ...args) => inObject(() => calls().pick(...args)),
            lock: () => inObject(() => calls().lock()),
        };
    }

    let created = 0;
    const appLayout = {};

    const app = {
        id: `app-${Math.random().toString(36).slice(2)}`,

        /** The names of all calls made, oldest first. */
        calls: [],

        /** The calls that change something, with what they are about, oldest first. */
        changes: [],

        /** The session objects there are: what each is for, by ID. */
        objects: new Map(),

        /** The code of the error for something that isn't there: -2 from enigma.js, 2 from the engine. */
        missingCode: -2,

        /** Whether that error is inside another object, as Sense gives some. */
        wrapsErrors: false,

        // What the extension calls

        getAppLayout: layoutOf('app', () => ({ qStateNames: [...states] }), appLayout),
        createSessionObject: (properties) =>
            read('createSessionObject', () => {
                created += 1;
                const id = `object${created}`;
                app.objects.set(id, properties.qInfo.qType);
                return sessionObject(id, properties);
            }),
        destroySessionObject: async (id) => {
            app.calls.push('destroySessionObject');
            return app.objects.delete(id);
        },
        getField: (name, state = DEFAULT) =>
            read('getField', () => {
                // A name in brackets works too, except for a field of a calendar
                const field = name.startsWith('=')
                    ? undefined
                    : (fieldNamed(name) ?? fields.get(withoutBrackets(name)));
                if (!field) throw missing();
                const { pick, search, ...others } = controls(state, field, 'lowLevelSelect');
                return { ...others, lowLevelSelect: pick, select: search };
            }),
        clearAll: (lockedToo = false) =>
            change('clearAll', lockedToo ? 'locked too' : '', () => clearAll(lockedToo)),
        abortModal: async (accept) => {
            app.calls.push('abortModal');
            const failure = planFor(failures, 'abortModal');
            if (failure) throw failure.error;
            if (!beforeOpen) return;
            if (!accept) selections = beforeOpen;
            beforeOpen = null;
            app.changes.push(`abortModal ${accept}`);
            dropReads();
            await answer('abortModal');
        },
        checkExpression: (source) =>
            read('checkExpression', () => {
                try {
                    const bad = namesIn(parse(expand(source))).filter(
                        ({ name }) => !fieldNamed(name) && !held.has(name)
                    );
                    return {
                        qErrorMsg: '',
                        qBadFieldNames: source.includes('$(')
                            ? []
                            : bad.map(({ start, raw }) => ({
                                  // Counted in whole characters
                                  qFrom: [...source.slice(0, start)].length,
                                  qCount: [...raw].length,
                              })),
                    };
                } catch (err) {
                    if (!(err instanceof ExpressionError)) throw err;
                    return { qErrorMsg: err.message, qBadFieldNames: [] };
                }
            }),
        evaluate: (source) => read('evaluate', () => evaluate(source)?.text ?? '-'),
        evaluateEx: (source) =>
            read('evaluateEx', () => {
                const { text, number } = evaluate(source) ?? dual('-');
                const qIsNumeric = !Number.isNaN(number);
                return { qText: text, qIsNumeric, qNumber: qIsNumeric ? number : 'NaN' };
            }),
        getVariableByName: (name) =>
            read('getVariableByName', () => {
                if (!held.has(name)) throw missing();
                return variableHandle(name);
            }),
        createSessionVariable: (properties) =>
            change(
                'createSessionVariable',
                properties.qName,
                () => {
                    const { qName, qDefinition } = properties;
                    if (held.has(qName)) throw engineError(18001, 'Variable already exists');
                    addVariable(qName, qDefinition, properties);
                    return variableHandle(qName);
                },
                false
            ),
        getBookmark: (id) =>
            read('getBookmark', () => {
                if (!bookmarks.has(id)) throw missing();
                const { items, patches } = bookmarks.get(id);
                const layout = {
                    qBookmark: {
                        qVariableItems: items,
                        qPatches: patches,
                        qGroupStates: [],
                        qCyclicGroupStates: [],
                    },
                };
                return { id, getLayout: layoutOf('bookmark', () => layout) };
            }),
        applyBookmark: (id) =>
            change('applyBookmark', id, () => {
                if (!bookmarks.has(id)) return false;
                const { chosen, items } = bookmarks.get(id);
                for (const [state, now] of selections) {
                    const isHeld = (one) => one.locked || hasAlwaysOne(state, one.field);
                    const next = new Map(
                        [...(chosen.get(state) ?? [])].map(([name, one]) => [name, { ...one }])
                    );
                    for (const [name, one] of now) {
                        if (!hasAlwaysOne(state, one.field)) continue;
                        const other = next.get(name);
                        if (other?.elements.size !== 1) next.set(name, { ...one, locked: false });
                    }
                    // What can't be seen with the rest is left out, as when selecting
                    const free = [...next.values()].filter((one) => !isHeld(one)).sort(byLoadOrder);
                    const fits = () => {
                        const all = [...next.values()];
                        return all.every((one) => goTogether(one.field, one.elements, all));
                    };
                    while (free.length > 0 && !fits()) next.delete(free.shift().field.name);
                    selections.set(state, next);
                }
                for (const { qName, qValue } of items) {
                    const variable = held.get(qName);
                    const wasFormula = qValue.qIsNumeric && qValue.qNumber === 'NaN';
                    if (!variable || holdsFormula(variable) || wasFormula) continue;
                    variable.content = dual(qValue.qText ?? '', Number(qValue.qNumber));
                }
                return true;
            }),

        // What a test does

        /**
         * What is selected: the values by field, with the state's name before those of an
         * alternate state.
         *
         * @returns {{[field: string]: string}} Such as `{ Region: 'North, South (locked)' }`.
         */
        selected: () =>
            Object.fromEntries(
                [...selections].flatMap(([state, chosen]) =>
                    [...chosen.values()].map(({ field, elements, locked }) => [
                        `${state === DEFAULT ? '' : `${state} `}${field.name}`,
                        `${
                            elements.size > 20
                                ? `${elements.size} values`
                                : [...elements]
                                      .sort((a, b) => a - b)
                                      .map((element) => field.values[element].text)
                                      .join(', ')
                        }${locked ? ' (locked)' : ''}`,
                    ])
                )
            ),

        /**
         * What a variable gives now.
         *
         * @param {string} name - Its name.
         * @returns {string|undefined} Its text.
         */
        valueOf: (name) => valueOf(name)?.text,

        /**
         * What a variable holds: a formula, or what it gives.
         *
         * @param {string} name - Its name.
         * @returns {string} The formula, or the text and the number.
         */
        contentOf: (name) => {
            const variable = held.get(name);
            if (holdsFormula(variable)) return variable.content;
            const { text, number } = valueOf(name);
            return Number.isNaN(number) ? text : `${text}|${number}`;
        },

        /**
         * Make the next calls of a kind fail. Nothing is done for them then.
         *
         * @param {string} name - The call, as in `calls`.
         * @param {{code?: number, times?: number}} [how] - The code, 15 when left out, and how often.
         */
        fail: (name, { code = 15, times = 1 } = {}) => {
            failures.push({ name, times, error: engineError(code, `Error ${code}`) });
        },

        /**
         * Do something while the next calls of a kind are being worked on.
         *
         * @param {string} name - The call that reads something, as in `calls`.
         * @param {() => void} act - Does it.
         * @param {number} [times] - For how many calls.
         */
        during: (name, act, times = 1) => {
            meanwhile.push({ name, act, times });
        },

        /**
         * What fail() and during() planned and no call has met yet.
         *
         * @returns {string[]} The names of the calls.
         */
        unmet: () =>
            [...failures, ...meanwhile]
                .filter(({ times }) => times > 0 && times !== Infinity)
                .map(({ name }) => name),

        /**
         * Keep the answers to a kind of call back. The engine has done what was asked.
         *
         * @param {string} name - The call, as in `calls`.
         * @returns {{called: () => Promise<void>, release: () => void, stop: () => void}} Waits until
         *   an answer is kept back, lets the answers come, and keeps back no more than it has.
         */
        holdAnswers: (name) => {
            const wait = { isReached: false };
            wait.released = new Promise((resolve) => (wait.release = resolve));
            unanswered.set(name, wait);
            return {
                called: async () => {
                    for (let turn = 0; turn < 100 && !wait.isReached; turn++) {
                        await new Promise((resolve) => setImmediate(resolve));
                    }
                    // Rather than wait forever
                    if (!wait.isReached) throw new Error(`there was no call of ${name}`);
                },
                release: () => {
                    unanswered.delete(name);
                    wait.release();
                },
                stop: () => unanswered.delete(name),
            };
        },

        /**
         * Save a bookmark.
         *
         * @param {string} id - Its ID.
         * @param {object} [content] - What it holds.
         * @param {{[field: string]: string[]}} [content.select] - The selected values by field.
         * @param {{[field: string]: string[]}} [content.compare] - Those in the state "Compare".
         * @param {string[]} [content.locked] - Fields that are locked in the default state.
         * @param {{[name: string]: string|number|null}} [content.variables] - Variable values. Null
         *   for a formula that had not been calculated when the bookmark was saved.
         * @param {string} [content.title] - Its title.
         * @param {boolean} [content.published] - Whether it is published.
         * @param {object[]} [content.patches] - The chart layout saved with it.
         */
        saveBookmark: (
            id,
            {
                select: inDefault = {},
                compare = {},
                locked = [],
                variables: kept = {},
                title = id,
                published,
                patches = [],
            } = {}
        ) => {
            const chosenIn = (values, locks) =>
                new Map(
                    Object.entries(values).map(([name, texts]) => {
                        const field = fieldNamed(name);
                        const elements = new Set(elementsOf(field, texts));
                        return [field.name, { field, elements, locked: locks.includes(name) }];
                    })
                );
            const items = Object.entries(kept).map(([qName, value]) => {
                if (value === null) return { qName, qValue: { qIsNumeric: true, qNumber: 'NaN' } };
                const { text, number } = typed(String(value));
                return {
                    qName,
                    qValue: Number.isNaN(number)
                        ? { ...(text === '' ? {} : { qText: text }), qNumber: 'NaN' }
                        : { qText: text, qIsNumeric: true, qNumber: number },
                };
            });
            const chosen = new Map([
                [DEFAULT, chosenIn(inDefault, locked)],
                ['Compare', chosenIn(compare, [])],
            ]);
            bookmarks.set(id, { chosen, items, title, published, patches });
        },

        /** What the user does in Sense. It is done at once, and drops calls that read something. */
        user: {
            select: (name, texts, state = DEFAULT) => {
                const field = fieldNamed(name);
                mustWork(select(state, field, elementsOf(field, texts)));
            },
            clear: (name, state = DEFAULT) => mustWork(clear(state, fieldNamed(name))),
            lock: (name, state = DEFAULT) => mustWork(lock(state, fieldNamed(name))),
            /** Choose "always one selected value" for a field, which has to have one. */
            alwaysOne: (name, text, state = DEFAULT) => {
                app.user.select(name, [text], state);
                alwaysOne.add(`${state} ${fieldNamed(name).name}`);
            },
            /** Select in a chart, without confirming it. */
            openSelection: (name, texts) => {
                const before = copyOfSelections();
                app.user.select(name, texts);
                beforeOpen = before;
            },
            /** Whether a selection is open in a chart. */
            hasOpenSelection: () => beforeOpen !== null,
            set: (name, content) => {
                const variable = held.get(name);
                const text = typeof content === 'number' ? '' : content;
                variable.content = typeof content === 'number' ? numeric(content) : content;
                variable.raw = text;
                dropReads();
            },
            deleteBookmark: (id) => bookmarks.delete(id),
            deleteVariable: (name) => {
                held.delete(name);
                dropReads();
            },
        },
    };

    /**
     * The element numbers of some values.
     *
     * @param {Field} field - The field.
     * @param {string[]} texts - The values. All of the field's when left out.
     * @returns {number[]} The numbers. Throws for a value that isn't there.
     */
    function elementsOf(field, texts) {
        if (!texts) return [...field.values.keys()];
        return texts.map((text) => {
            const element = field.elementWith.get(text);
            if (element === undefined)
                throw new Error(`the test's field ${field.name} has no ${text}`);
            return element;
        });
    }

    /**
     * Note a change that the user makes.
     *
     * @param {boolean} worked - Whether the engine did it. Throws if not: then the test is wrong.
     */
    function mustWork(worked) {
        if (!worked) throw new Error('the engine refuses what the test does as the user');
        dropReads();
    }

    return app;
}
