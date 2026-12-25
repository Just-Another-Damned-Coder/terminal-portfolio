import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, rename, stat, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function runGenerate(env, extraArgs = []) {
    return spawnSync(process.execPath, ['scripts/blog/generate.mjs', ...extraArgs], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, ...env }
    });
}

async function readAllTextFiles(dir, acc = []) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            await readAllTextFiles(full, acc);
        } else if (entry.isFile() && /\.(json|md|xml|html|txt|js)$/.test(entry.name)) {
            acc.push({ path: full, text: await readFile(full, 'utf8') });
        }
    }
    return acc;
}

test('preserves previous release on --fail-before-activate and purges stale/draft entries on retry', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'blog-release-test-'));
    try {
        const staticDir = path.join(tempDir, 'static');
        const sourceDir = path.join(staticDir, 'blogs');
        const generatedDir = path.join(tempDir, 'generated');
        const cacheDir = path.join(tempDir, 'cache');
        await mkdir(sourceDir, { recursive: true });
        await writeFile(path.join(staticDir, 'home.json'), JSON.stringify({ '~/home': { blogs: { type: 'directory' } } }));
        await writeFile(
            path.join(sourceDir, 'keep-post.md'),
            '---\nslug: keep-post\ntitle: "Keep Post"\ndate: 2025-04-01\ndraft: false\n---\nPersistent content.\n'
        );
        await writeFile(
            path.join(sourceDir, 'old-name.md'),
            '---\nslug: old-name\ntitle: "Old Name"\ndate: 2025-04-02\ndraft: false\n---\nUniqueOldSearchToken body.\n'
        );
        await writeFile(
            path.join(sourceDir, 'going-draft.md'),
            '---\nslug: going-draft\ntitle: "Going Draft"\ndate: 2025-04-03\ndraft: false\n---\nWill become private soon.\n'
        );

        const env = {
            BLOG_STATIC_DIR: staticDir,
            BLOG_SOURCE_DIR: sourceDir,
            BLOG_GENERATED_DIR: generatedDir,
            BLOG_CACHE_DIR: cacheDir
        };

        // Step 1: initial successful release.
        let result = runGenerate(env);
        assert.equal(result.status, 0, result.stderr);
        const currentLink = path.join(generatedDir, 'current');
        const release1 = await realpath(currentLink);
        const release1Posts = JSON.parse(await readFile(path.join(currentLink, 'private/posts.json'), 'utf8'));
        assert.deepEqual(release1Posts.map((p) => p.slug), ['going-draft', 'old-name', 'keep-post']);

        // Step 2: rename a post and convert another to draft.
        await rename(path.join(sourceDir, 'old-name.md'), path.join(sourceDir, 'new-name.md'));
        await writeFile(
            path.join(sourceDir, 'new-name.md'),
            '---\nslug: new-name\ntitle: "New Name"\ndate: 2025-04-02\ndraft: false\n---\nFreshRenamedToken body.\n'
        );
        await writeFile(
            path.join(sourceDir, 'going-draft.md'),
            '---\nslug: going-draft\ntitle: "Going Draft"\ndate: 2025-04-03\ndraft: true\n---\nPRIVATE-RETRACTED-MARKER\n'
        );

        // Step 3: inject activation failure; previous current release must survive unchanged.
        result = runGenerate(env, ['--fail-before-activate']);
        assert.notEqual(result.status, 0);
        assert.equal(await realpath(currentLink), release1);
        const stillOldPosts = JSON.parse(await readFile(path.join(currentLink, 'private/posts.json'), 'utf8'));
        assert.deepEqual(stillOldPosts.map((p) => p.slug), ['going-draft', 'old-name', 'keep-post']);
        assert.ok((await stat(path.join(currentLink, 'public/blog-content/old-name.md'))).isFile());

        // Step 4: retry without failure flag; stale URLs, drafts, and old search entries must be gone.
        result = runGenerate(env);
        assert.equal(result.status, 0, result.stderr);
        const release2 = await realpath(currentLink);
        assert.notEqual(release2, release1);

        const release2Posts = JSON.parse(await readFile(path.join(currentLink, 'private/posts.json'), 'utf8'));
        assert.deepEqual(release2Posts.map((p) => p.slug), ['new-name', 'keep-post']);

        await assert.rejects(stat(path.join(currentLink, 'public/blog-content/old-name.md')), { code: 'ENOENT' });
        await assert.rejects(stat(path.join(currentLink, 'public/blog-content/going-draft.md')), { code: 'ENOENT' });
        assert.ok((await stat(path.join(currentLink, 'public/blog-content/new-name.md'))).isFile());

        const textFiles = await readAllTextFiles(path.join(currentLink, 'public'));
        for (const file of textFiles) {
            assert.ok(!file.text.includes('PRIVATE-RETRACTED-MARKER'), `Draft marker leaked into ${file.path}`);
            assert.ok(!file.text.includes('old-name'), `Stale slug leaked into ${file.path}`);
            assert.ok(!file.text.includes('going-draft'), `Retracted slug leaked into ${file.path}`);
        }
    } finally {
        await rm(tempDir, { recursive: true, force: true });
    }
});

test('build.mjs --rollback restores previous consistent release and errors when backup is missing', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'blog-rollback-test-'));
    try {
        const generatedDir = path.join(tempDir, 'generated');
        const buildDir = path.join(tempDir, 'build');
        const backupDir = path.join(generatedDir, 'build-2000-123-previous');

        const writeFakeRelease = async (dir, version) => {
            await mkdir(path.join(dir, 'blogs'), { recursive: true });
            await writeFile(path.join(dir, '200.html'), `<html><body>200-${version}</body></html>`);
            await writeFile(path.join(dir, 'blogs', 'index.html'), `<html><body>blogs-${version}</body></html>`);
            await writeFile(path.join(dir, 'rss.xml'), `<rss>${version}</rss>`);
            await writeFile(path.join(dir, 'sitemap.xml'), `<sitemapindex>${version}</sitemapindex>`);
        };

        await writeFakeRelease(buildDir, 'v2-bad');
        await writeFakeRelease(backupDir, 'v1-good');

        const runRollback = () => spawnSync(process.execPath, ['scripts/blog/build.mjs', '--rollback'], {
            cwd: root,
            encoding: 'utf8',
            env: {
                ...process.env,
                BLOG_GENERATED_DIR: generatedDir,
                BLOG_BUILD_DIR: buildDir
            }
        });

        let result = runRollback();
        assert.equal(result.status, 0, `Expected rollback to succeed:\n${result.stderr}\n${result.stdout}`);
        assert.equal(await readFile(path.join(buildDir, 'blogs', 'index.html'), 'utf8'), '<html><body>blogs-v1-good</body></html>');
        assert.equal(await readFile(path.join(buildDir, 'rss.xml'), 'utf8'), '<rss>v1-good</rss>');

        // Now remove all *-previous backups and verify --rollback fails cleanly without destroying build/.
        for (const entry of await readdir(generatedDir)) {
            if (entry.endsWith('-previous')) {
                await rm(path.join(generatedDir, entry), { recursive: true, force: true });
            }
        }
        result = runRollback();
        assert.notEqual(result.status, 0);
        assert.equal(await readFile(path.join(buildDir, 'blogs', 'index.html'), 'utf8'), '<html><body>blogs-v1-good</body></html>');
    } finally {
        await rm(tempDir, { recursive: true, force: true });
    }
});
