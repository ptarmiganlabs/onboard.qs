import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Holds the secret scan in place: gitleaks over what is staged at every commit, and over
 * every pull request's commits again as a required check.
 *
 * Each piece is a small file that looks optional, and each way it breaks is silent. A hook
 * on a deprecated command still runs until the day it is removed, a hook that fetches a
 * package still commits, and a renamed job leaves the required check waiting for a name
 * that never reports. House rule: plabs-house-rules, rules/git/hooks.md, "Guard tests".
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/**
 * A file of the repository, as text.
 *
 * @param {string} relative - Its path from the repository root.
 * @returns {string} Its contents.
 */
const read = (relative) => readFileSync(join(REPO_ROOT, relative), 'utf8');

/**
 * The commands of a shell script: its lines, trimmed, without blank lines and comments.
 *
 * @param {string} text - The script.
 * @returns {string[]} One entry per command line.
 */
const commands = (text) =>
    text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('#'));

/**
 * The lines indented under a top-level key of a YAML file, read as text so that the test
 * needs no YAML parser.
 *
 * @param {string} text - The YAML file.
 * @param {string} key - The top-level key, such as `on` or `jobs`.
 * @returns {string[]} The lines from the key to the next top-level line.
 */
const topLevelBlock = (text, key) => {
    const lines = text.split('\n');
    const start = lines.indexOf(`${key}:`);
    if (start === -1) return [];
    const end = lines.findIndex((line, index) => index > start && /^\S/.test(line));
    return lines.slice(start + 1, end === -1 ? undefined : end);
};

describe('the pre-commit hook', () => {
    const hook = commands(read('.husky/pre-commit')).join('\n');

    test('scans what is staged with gitleaks git --pre-commit --staged', () => {
        assert.match(hook, /\bgitleaks git --pre-commit --staged\b/);
    });

    test('runs no deprecated gitleaks command', () => {
        // gitleaks 8.19.0 deprecated `detect` and `protect`. They still run, hidden from --help.
        assert.doesNotMatch(hook, /\bgitleaks (protect|detect)\b/);
    });

    test('warns, rather than failing, where gitleaks is not installed', () => {
        assert.match(hook, /command -v gitleaks\b/);
        assert.match(hook, /WARNING: gitleaks is not installed/);
    });

    test('keeps lint-staged off the stash, which all worktrees share', () => {
        // lint-staged removes its backup by position. A session in another worktree that stashes
        // in that moment would lose its entry instead.
        assert.match(hook, /\blint-staged --no-stash\b/);
    });
});

describe('no hook fetches a package', () => {
    const huskyDir = join(REPO_ROOT, '.husky');
    const hooks = readdirSync(huskyDir).filter((name) => statSync(join(huskyDir, name)).isFile());

    for (const name of hooks) {
        test(`every npx in .husky/${name} is npx --no-install`, () => {
            // npx takes a hook's input, which is no terminal, as a yes: without --no-install a
            // commit from a worktree without node_modules downloads whatever the registry serves.
            // `command -v npx` only asks whether npx is there.
            for (const line of commands(read(join('.husky', name)))) {
                assert.doesNotMatch(line, /(?<!command -v )\bnpx\b(?!\s+--no-install\b)/, line);
            }
        });
    }
});

describe('the gitleaks workflow', () => {
    const workflow = read('.github/workflows/gitleaks.yaml');

    test('runs on every pull request', () => {
        const on = topLevelBlock(workflow, 'on').map((line) => line.trim());
        assert.ok(on.includes('pull_request:'), 'on: has no pull_request trigger');
    });

    test('pins gitleaks by its version and by the checksum of its archive', () => {
        assert.match(workflow, /^ {4}GITLEAKS_VERSION: \d+\.\d+\.\d+$/m);
        assert.match(workflow, /^ {4}GITLEAKS_SHA256: [0-9a-f]{64}$/m);
    });

    test('checks the checksum before it extracts the archive', () => {
        const check = workflow.indexOf('sha256sum --check');
        const extract = workflow.indexOf('tar -xzf');
        assert.ok(check !== -1, 'no checksum check');
        assert.ok(extract !== -1, 'no extraction');
        assert.ok(check < extract, 'the archive is extracted before its checksum is checked');
    });

    test("scans the pull request's commits with gitleaks git", () => {
        assert.match(workflow, /\/gitleaks" git --no-banner --redact\b/);
        assert.match(
            workflow,
            /--log-opts="--diff-merges=first-parent \$\{BASE\}\.\.\$\{HEAD_SHA\}"/
        );
    });

    test('keeps the job name the ruleset requires', () => {
        // Renaming the job detaches the required check, which then never reports and blocks
        // every pull request.
        const jobs = topLevelBlock(workflow, 'jobs');
        assert.ok(jobs.includes('    gitleaks:'), 'no job with the id gitleaks');
        assert.ok(jobs.includes('        name: gitleaks'), 'the job is not named gitleaks');
    });
});
