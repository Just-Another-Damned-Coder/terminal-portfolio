import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('publishes only approved content and preserves the previous release after validation failure', async () => {
    const temporary = await mkdtemp(path.join(os.tmpdir(), 'blog-generation-'));
    try {
        const staticDirectory = path.join(temporary, 'static');
        const source = path.join(staticDirectory, 'blogs');
        const generated = path.join(temporary, 'generated');
        await mkdir(path.join(source, 'images'), { recursive: true });
        await writeFile(path.join(staticDirectory, 'home.json'), JSON.stringify({ '~/home': { blogs: { type: 'directory' } } }));
        await writeFile(path.join(source, 'images', 'test image.png'), 'image bytes');
        await writeFile(path.join(source, 'published.md'), '---\nslug: published\ntitle: Published\ndate: 2025-01-01\ndraft: false\n---\n![Example](images/test%20image.png)');
        await writeFile(path.join(source, 'draft.md'), '---\nslug: private\ntitle: Draft\ndate: 2025-01-02\ndraft: true\n---\nPRIVATE-DRAFT-MARKER');
        const run = () => spawnSync(process.execPath, ['scripts/blog/generate.mjs'], {
            cwd: root, encoding: 'utf8', env: { ...process.env, BLOG_STATIC_DIR: staticDirectory, BLOG_GENERATED_DIR: generated }
        });
        let result = run();
        assert.equal(result.status, 0, result.stderr);
        const current = path.join(generated, 'current');
        const previousRelease = await realpath(current);
        const publicPosts = JSON.parse(await readFile(path.join(current, 'public/latest_posts.json'), 'utf8'));
        assert.deepEqual(publicPosts.map((post) => post.slug), ['published']);
        const body = await readFile(path.join(current, 'public/blog-content/published.md'), 'utf8');
        assert.match(body, /\/blog-assets\/images\/test%20image\.png/);
        assert.doesNotMatch(body, /PRIVATE-DRAFT-MARKER/);
        assert.equal(await readFile(path.join(current, 'public/blog-assets/images/test image.png'), 'utf8'), 'image bytes');
        await assert.rejects(readFile(path.join(current, 'public/blog-content/private.md')));
        await writeFile(path.join(source, 'duplicate.md'), '---\nslug: published\ndate: 2025-01-01\ndraft: false\n---\nDuplicate');
        result = run();
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Duplicate slug published/);
        assert.equal(await realpath(current), previousRelease);
        assert.equal(await readFile(path.join(current, 'public/blog-content/published.md'), 'utf8'), body);
    } finally {
        await rm(temporary, { recursive: true, force: true });
    }
});
