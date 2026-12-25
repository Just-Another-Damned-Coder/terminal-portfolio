import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, realpath, symlink, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function setupProject() {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'blog-validation-'));
    const staticDir = path.join(tempDir, 'static');
    const sourceDir = path.join(staticDir, 'blogs');
    const generatedDir = path.join(tempDir, 'generated');
    const cacheDir = path.join(tempDir, 'cache');
    await mkdir(sourceDir, { recursive: true });
    await writeFile(
        path.join(staticDir, 'home.json'),
        JSON.stringify({ '~/home': { blogs: { type: 'directory' } } })
    );
    await writeFile(
        path.join(sourceDir, 'baseline-post.md'),
        '---\nslug: baseline-post\ntitle: "Baseline Post"\ndate: 2025-03-01\ndraft: false\n---\nBaseline article content.\n'
    );

    const run = (extraArgs = []) => spawnSync(
        process.execPath,
        ['scripts/blog/generate.mjs', ...extraArgs],
        {
            cwd: root,
            encoding: 'utf8',
            env: {
                ...process.env,
                BLOG_STATIC_DIR: staticDir,
                BLOG_SOURCE_DIR: sourceDir,
                BLOG_GENERATED_DIR: generatedDir,
                BLOG_CACHE_DIR: cacheDir
            }
        }
    );

    const initial = run();
    assert.equal(initial.status, 0, `Initial valid build failed: ${initial.stderr}`);
    const currentLink = path.join(generatedDir, 'current');
    const previousRelease = await realpath(currentLink);
    const previousPostsJson = await readFile(path.join(currentLink, 'private/posts.json'), 'utf8');
    const previousLatest = await readFile(path.join(currentLink, 'public/latest_posts.json'), 'utf8');

    const assertPreviousIntact = async () => {
        assert.equal(await realpath(currentLink), previousRelease);
        assert.equal(await readFile(path.join(currentLink, 'private/posts.json'), 'utf8'), previousPostsJson);
        assert.equal(await readFile(path.join(currentLink, 'public/latest_posts.json'), 'utf8'), previousLatest);
    };

    return { tempDir, sourceDir, run, assertPreviousIntact };
}

test('rejects duplicate English slug and preserves active release', async () => {
    const ctx = await setupProject();
    try {
        const firstPath = path.join(ctx.sourceDir, 'how-i-built-a-compiler.md');
        const secondPath = path.join(ctx.sourceDir, 'compiler-notes-copy.md');
        await writeFile(firstPath, '---\nslug: how-i-built-a-compiler\ntitle: "Compiler 1"\ndate: 2025-03-02\ndraft: false\n---\nFirst.\n');
        await writeFile(secondPath, '---\nslug: how-i-built-a-compiler\ntitle: "Compiler 2"\ndate: 2025-03-03\ndraft: false\n---\nSecond.\n');

        const result = ctx.run();
        assert.notEqual(result.status, 0);
        const output = `${result.stderr}\n${result.stdout}`;
        assert.match(output, /how-i-built-a-compiler/);
        assert.match(output, /compiler-notes-copy\.md/);
        await ctx.assertPreviousIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});

test('rejects malformed and impossible dates and preserves active release', async () => {
    const ctx = await setupProject();
    try {
        const badDateFile = path.join(ctx.sourceDir, 'impossible-date.md');
        await writeFile(badDateFile, '---\nslug: impossible-date\ntitle: "Bad Date"\ndate: 2025-02-30\ndraft: false\n---\nBad.\n');
        let result = ctx.run();
        assert.notEqual(result.status, 0);
        assert.match(`${result.stderr}\n${result.stdout}`, /impossible-date\.md/);
        await ctx.assertPreviousIntact();

        await writeFile(badDateFile, '---\nslug: impossible-date\ntitle: "Bad Date"\ndate: not-a-real-date\ndraft: false\n---\nBad.\n');
        result = ctx.run();
        assert.notEqual(result.status, 0);
        assert.match(`${result.stderr}\n${result.stdout}`, /impossible-date\.md/);
        await ctx.assertPreviousIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});

test('rejects reserved slug "page" and preserves active release', async () => {
    const ctx = await setupProject();
    try {
        const reservedFile = path.join(ctx.sourceDir, 'reserved-page.md');
        await writeFile(reservedFile, '---\nslug: page\ntitle: "Reserved"\ndate: 2025-03-05\ndraft: false\n---\nReserved.\n');
        const result = ctx.run();
        assert.notEqual(result.status, 0);
        const output = `${result.stderr}\n${result.stdout}`;
        assert.match(output, /reserved-page\.md/);
        assert.match(output, /\bpage\b/);
        await ctx.assertPreviousIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});

test('rejects symlink inside source directory and preserves active release', async () => {
    const ctx = await setupProject();
    try {
        const outsideFile = path.join(ctx.tempDir, 'outside.md');
        await writeFile(outsideFile, '---\nslug: escaped\ntitle: "Escaped"\ndate: 2025-03-06\ndraft: false\n---\nEscaped.\n');
        const linkPath = path.join(ctx.sourceDir, 'linked-post.md');
        await symlink(outsideFile, linkPath);

        const result = ctx.run();
        assert.notEqual(result.status, 0);
        const output = `${result.stderr}\n${result.stdout}`;
        assert.match(output, /linked-post\.md/);
        assert.match(output, /symlink|symbolic link/i);
        await ctx.assertPreviousIntact();
    } finally {
        await rm(ctx.tempDir, { recursive: true, force: true });
    }
});
