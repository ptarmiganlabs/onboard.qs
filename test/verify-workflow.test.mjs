import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Holds the check on pull requests in place: lint, the format check, the tests and the build.
 *
 * Each way it breaks is silent. A step that is gone leaves the check green, a paths filter
 * leaves some pull requests without a check, and a renamed job leaves a ruleset waiting for
 * a name that never reports.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The workflow's lines, without comments and blank lines, each with its indentation. */
const lines = readFileSync(join(REPO_ROOT, '.github/workflows/verify.yaml'), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .map((line) => line.replace(/\s+#\s.*$/, ''));

/**
 * The lines indented under a line of the workflow, read as text so that the test needs no
 * YAML parser.
 *
 * @param {string} header - The line, with its indentation.
 * @returns {string[]} The lines below it that are indented deeper, trimmed.
 */
const under = (header) => {
    const start = lines.indexOf(header);
    assert.notEqual(start, -1, `verify.yaml has no line "${header}"`);
    const indent = header.search(/\S/);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => line.search(/\S/) <= indent);
    return rest.slice(0, end === -1 ? undefined : end).map((line) => line.trim());
};

describe('the verify workflow', () => {
    const job = under('    verify:');

    test('runs on every pull request, with no filter', () => {
        assert.deepEqual(under('    pull_request:'), []);
        // A job that waits for another with needs: is skipped when that one is, and a ruleset
        // counts a skipped job as passed.
        const conditions = job.filter((line) => /^(- )?(if|needs):/.test(line));
        assert.deepEqual(conditions, []);
    });

    test('runs on every push to main', () => {
        assert.deepEqual(under('    push:'), ['branches: [main]']);
    });

    for (const command of ['npm run lint', 'npm run format:check', 'npm run pack:prod']) {
        test(`runs ${command}, and fails when it fails`, () => {
            assert.ok(job.includes(`run: ${command}`), `no step runs exactly "${command}"`);
        });
    }

    test('runs the tests, and fails when one fails or is skipped', () => {
        // The browser tests skip themselves when Chrome does not start, and node:test counts a
        // run with skipped tests as passed.
        const start = job.indexOf('- name: Test');
        assert.notEqual(start, -1, 'no step is named Test');
        assert.deepEqual(job.slice(start + 1, start + 8), [
            'run: |',
            'set -o pipefail',
            'npm test | tee "$RUNNER_TEMP/tests.log"',
            `grep -qE '^(ℹ|#) skipped 0$' "$RUNNER_TEMP/tests.log" || {`,
            'echo "::error::Some tests were skipped, or the summary is missing. Did Chrome start?"',
            'exit 1',
            '}',
        ]);
    });

    test('runs every test file, since npm test lists them by name', () => {
        // A file that is not in the list never runs, and the check stays green.
        const { scripts } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
        const listed = scripts.test.split(/\s+/);
        const missing = readdirSync(join(REPO_ROOT, 'test'), { recursive: true })
            .filter((file) => file.endsWith('.test.mjs'))
            .map((file) => `test/${file.split(sep).join('/')}`)
            .filter((file) => !listed.includes(file));
        assert.deepEqual(missing, [], 'not in the "test" script of package.json');
    });

    test('lets no step fail unnoticed', () => {
        assert.ok(!job.some((line) => /^(- )?continue-on-error:/.test(line)));
    });

    test('runs every command in the default shell, which stops at the first failure', () => {
        assert.deepEqual(
            lines.filter((line) => /^\s*(- )?(shell|defaults):/.test(line)),
            []
        );
    });

    test('keeps the job name that a ruleset can require', () => {
        assert.equal(job[0], 'name: Lint, test and package');
    });

    test("runs on GitHub's own runners, since a pull request can come from any fork", () => {
        assert.ok(job.includes('runs-on: ubuntu-latest'));
    });
});
