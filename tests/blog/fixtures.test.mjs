import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, unlink, symlink, lstat, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourceScript = path.join(root, 'scripts/blog-fixtures.mjs');
const realPostContent = '---\ntitle: "Real Post"\nslug: real-post\ndate: 2025-06-01\ndraft: false\n---\nThis real post must stay byte-identical.\n';

async function setupIsolatedFixturesProject() {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'blog-fixtures-test-'));
    const scriptsDir = path.join(tempDir, 'scripts');
    const blogsDir = path.join(tempDir, 'static', 'blogs');
    await mkdir(scriptsDir, { recursive: true });
    await mkdir(blogsDir, { recursive: true });
    const scriptPath = path.join(scriptsDir, 'blog-fixtures.mjs');
    await copyFile(sourceScript, scriptPath);
    const realPostPath = path.join(blogsDir, 'real-post.md');
    await writeFile(realPostPath, realPostContent);

    const run = (...args) => spawnSync(process.execPath, [scriptPath, ...args], {
        cwd: tempDir,
        encoding: 'utf8'
    });

    const fixtureRoot = path.join(blogsDir, '__scale_fixtures__');
    const lockPath = path.join(blogsDir, '.scale-fixtures.lock');
    const assertRealPostIntact = async () => {
        assert.equal(await readFile(realPostPath, 'utf8'), realPostContent);
    };

    return { tempDir, blogsDir, fixtureRoot, lockPath, run, assertRealPostIntact };
}

test('creates and removes fixtures while leaving sibling real post byte-identical', async () => {
    const ctx = await setupIsolatedFixturesProject();
    try {
        const created = ctx.run('create', '5');
        assert.equal(created.status, 0, created.stderr);
        const firstFixture = path.join(ctx.fixtureRoot, '000', 'post-000000.md');
        assert.ok((await lstat(firstFixture)).isFile());
        await ctx.assertRealPostIntact();

        const removed = ctx.run('remove');
        assert.equal(removed.status, 0, removed.stderr);
        await assert.rejects(lstat(ctx.fixtureRoot), { code: 'ENOENT' });
        await ctx.assertRealPostIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});

test('refuses to overwrite an existing fixture directory', async () => {
    const ctx = await setupIsolatedFixturesProject();
    try {
        await mkdir(ctx.fixtureRoot, { recursive: true });
        const sentinel = path.join(ctx.fixtureRoot, 'keep.txt');
        await writeFile(sentinel, 'do not touch');

        const result = ctx.run('create', '3');
        assert.notEqual(result.status, 0);
        assert.equal(await readFile(sentinel, 'utf8'), 'do not touch');
        await ctx.assertRealPostIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});

test('refuses removal when a fixture file has been modified', async () => {
    const ctx = await setupIsolatedFixturesProject();
    try {
        assert.equal(ctx.run('create', '3').status, 0);
        const edited = path.join(ctx.fixtureRoot, '000', 'post-000001.md');
        const customContent = 'user edit must survive\n';
        await writeFile(edited, customContent);

        const result = ctx.run('remove');
        assert.notEqual(result.status, 0);
        assert.equal(await readFile(edited, 'utf8'), customContent);
        // Untouched sibling fixture and real post must also survive.
        assert.ok((await lstat(path.join(ctx.fixtureRoot, '000', 'post-000000.md'))).isFile());
        await ctx.assertRealPostIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});

test('refuses removal when marker is a symbolic link', async () => {
    const ctx = await setupIsolatedFixturesProject();
    try {
        assert.equal(ctx.run('create', '2').status, 0);
        const outsideMarker = path.join(ctx.tempDir, 'fake-marker.json');
        await writeFile(outsideMarker, JSON.stringify({ version: 1, count: 2 }) + '\n');
        const markerPath = path.join(ctx.fixtureRoot, '.scale-fixtures.json');
        await unlink(markerPath);
        await symlink(outsideMarker, markerPath);

        const result = ctx.run('remove');
        assert.notEqual(result.status, 0);
        assert.ok((await lstat(path.join(ctx.fixtureRoot, '000', 'post-000000.md'))).isFile());
        assert.equal(await readFile(outsideMarker, 'utf8'), JSON.stringify({ version: 1, count: 2 }) + '\n');
        await ctx.assertRealPostIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});

test('refuses removal after interrupted creation (missing or truncated file)', async () => {
    const ctx = await setupIsolatedFixturesProject();
    try {
        assert.equal(ctx.run('create', '3').status, 0);
        // Truncate a file to simulate interrupted write.
        const truncated = path.join(ctx.fixtureRoot, '000', 'post-000002.md');
        await writeFile(truncated, '---\ntitle: "partial');

        let result = ctx.run('remove');
        assert.notEqual(result.status, 0);
        assert.ok((await lstat(path.join(ctx.fixtureRoot, '000', 'post-000000.md'))).isFile());
        await ctx.assertRealPostIntact();

        // Missing marker simulates interruption before marker finished writing.
        await unlink(truncated);
        await unlink(path.join(ctx.fixtureRoot, '.scale-fixtures.json'));
        result = ctx.run('remove');
        assert.notEqual(result.status, 0);
        assert.match(`${result.stderr}\n${result.stdout}`, /marker/i);
        assert.ok((await lstat(path.join(ctx.fixtureRoot, '000', 'post-000000.md'))).isFile());
        await ctx.assertRealPostIntact();

        // Restoring the valid marker allows safe cleanup of verified remaining files.
        await writeFile(path.join(ctx.fixtureRoot, '.scale-fixtures.json'), JSON.stringify({ version: 1, count: 3 }) + '\n');
        result = ctx.run('remove');
        assert.equal(result.status, 0, result.stderr);
        await assert.rejects(lstat(ctx.fixtureRoot), { code: 'ENOENT' });
        await ctx.assertRealPostIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});

test('refuses both create and remove when concurrent lock file exists', async () => {
    const ctx = await setupIsolatedFixturesProject();
    try {
        assert.equal(ctx.run('create', '2').status, 0);
        await writeFile(ctx.lockPath, '99999\n');

        const createResult = ctx.run('create', '2');
        assert.notEqual(createResult.status, 0);
        assert.match(`${createResult.stderr}\n${createResult.stdout}`, /lock/i);

        const removeResult = ctx.run('remove');
        assert.notEqual(removeResult.status, 0);
        assert.match(`${removeResult.stderr}\n${removeResult.stdout}`, /lock/i);

        // Lock and fixtures must be untouched.
        assert.ok((await lstat(ctx.lockPath)).isFile());
        assert.ok((await lstat(path.join(ctx.fixtureRoot, '000', 'post-000000.md'))).isFile());
        await ctx.assertRealPostIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});

test('refuses removal and preserves unexpected files in fixture directory', async () => {
    const ctx = await setupIsolatedFixturesProject();
    try {
        assert.equal(ctx.run('create', '2').status, 0);
        const unexpectedRoot = path.join(ctx.fixtureRoot, 'user-notes.txt');
        await writeFile(unexpectedRoot, 'important note');

        const result = ctx.run('remove');
        assert.notEqual(result.status, 0);
        assert.equal(await readFile(unexpectedRoot, 'utf8'), 'important note');
        assert.ok((await lstat(path.join(ctx.fixtureRoot, '000', 'post-000000.md'))).isFile());
        await ctx.assertRealPostIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});
