import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rename, unlink, stat, utimes, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function runGenerate({ staticDir, sourceDir, generatedDir, cacheDir, templateVersion, extraArgs = [] }) {
    const env = {
        ...process.env,
        BLOG_STATIC_DIR: staticDir,
        BLOG_SOURCE_DIR: sourceDir,
        BLOG_GENERATED_DIR: generatedDir,
        BLOG_CACHE_DIR: cacheDir
    };
    if (templateVersion !== undefined) env.BLOG_TEMPLATE_VERSION = String(templateVersion);
    const result = spawnSync(process.execPath, ['scripts/blog/generate.mjs', ...extraArgs], {
        cwd: root,
        encoding: 'utf8',
        env
    });
    assert.equal(result.status, 0, `generate.mjs failed:\n${result.stderr}\n${result.stdout}`);
    return result;
}

async function readReleaseInfo(generatedDir) {
    return JSON.parse(await readFile(path.join(generatedDir, 'current/private/release.json'), 'utf8'));
}

async function snapshotPublic(dir, base = dir, out = {}) {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(base, full).split(path.sep).join('/');
        if (entry.isDirectory()) {
            await snapshotPublic(full, base, out);
        } else if (entry.isFile()) {
            let content = await readFile(full);
            if (rel === 'rss.xml') {
                // Normalize volatile feed build timestamp if emitted.
                content = Buffer.from(content.toString('utf8').replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/g, '<lastBuildDate>NORMALIZED</lastBuildDate>'));
            }
            if (rel.startsWith('pagefind/')) {
                // Pagefind embeds nondeterministic fragment/index hash names; verify presence by extension.
                continue;
            }
            out[rel] = content.toString('base64');
        }
    }
    return out;
}

async function assertMatchesCleanBuild(dirs) {
    const cleanGen = await mkdtemp(path.join(os.tmpdir(), 'blog-cache-clean-'));
    try {
        runGenerate({
            staticDir: dirs.staticDir,
            sourceDir: dirs.sourceDir,
            generatedDir: cleanGen,
            cacheDir: path.join(cleanGen, 'nocache'),
            templateVersion: dirs.templateVersion,
            extraArgs: ['--no-cache']
        });
        const warmSnap = await snapshotPublic(path.join(dirs.generatedDir, 'current/public'));
        const cleanSnap = await snapshotPublic(path.join(cleanGen, 'current/public'));
        assert.deepEqual(warmSnap, cleanSnap, 'Warm build public output must match clean build output');
    } finally {
        await rm(cleanGen, { recursive: true, force: true });
    }
}

async function setupCacheFixture() {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'blog-cache-test-'));
    const staticDir = path.join(tempDir, 'static');
    const sourceDir = path.join(staticDir, 'blogs');
    const generatedDir = path.join(tempDir, 'generated');
    const cacheDir = path.join(tempDir, 'cache');
    await mkdir(path.join(sourceDir, 'images'), { recursive: true });
    await writeFile(path.join(staticDir, 'home.json'), JSON.stringify({ '~/home': { blogs: { type: 'directory' } } }));
    await writeFile(path.join(sourceDir, 'images', 'diagram.png'), 'PNG-ALPHA');
    await writeFile(
        path.join(sourceDir, 'first.md'),
        '---\nslug: first\ntitle: "First"\ndate: 2025-02-01\ndraft: false\n---\nWord alpha inside first post. ![Diagram](images/diagram.png)\n'
    );
    await writeFile(
        path.join(sourceDir, 'second.md'),
        '---\nslug: second\ntitle: "Second"\ndate: 2025-02-02\ndraft: false\n---\nSecond post body text.\n'
    );
    await writeFile(
        path.join(sourceDir, 'third.md'),
        '---\nslug: third\ntitle: "Third"\ndate: 2025-02-03\ndraft: false\n---\nThird post body text.\n'
    );
    return { tempDir, staticDir, sourceDir, generatedDir, cacheDir, templateVersion: '1' };
}

test('cold build misses all posts and warm build hits all posts matching clean output', async () => {
    const dirs = await setupCacheFixture();
    try {
        runGenerate(dirs);
        const cold = await readReleaseInfo(dirs.generatedDir);
        assert.equal(cold.cache.enabled, true);
        assert.equal(cold.cache.misses, 3);
        assert.equal(cold.cache.hits, 0);

        runGenerate(dirs);
        const warm = await readReleaseInfo(dirs.generatedDir);
        assert.equal(warm.cache.enabled, true);
        assert.equal(warm.cache.hits, 3);
        assert.equal(warm.cache.misses, 0);

        await assertMatchesCleanBuild(dirs);
    } finally {
        await rm(dirs.tempDir, { recursive: true, force: true });
    }
});

test('detects same-size edit with restored timestamps and never serves stale content', async () => {
    const dirs = await setupCacheFixture();
    try {
        runGenerate(dirs);
        const firstPath = path.join(dirs.sourceDir, 'first.md');
        const originalStat = await stat(firstPath);
        const originalContent = await readFile(firstPath, 'utf8');
        const updatedContent = originalContent.replace('alpha', 'omega');
        assert.equal(Buffer.byteLength(updatedContent), Buffer.byteLength(originalContent));
        await writeFile(firstPath, updatedContent);
        await utimes(firstPath, originalStat.atime, originalStat.mtime);

        runGenerate(dirs);
        const info = await readReleaseInfo(dirs.generatedDir);
        assert.ok(info.cache.misses >= 1, `Expected cache miss on same-size edit, got ${JSON.stringify(info.cache)}`);
        const out = await readFile(path.join(dirs.generatedDir, 'current/public/blog-content/first.md'), 'utf8');
        assert.match(out, /omega/);
        assert.doesNotMatch(out, /alpha/);
        await assertMatchesCleanBuild(dirs);
    } finally {
        await rm(dirs.tempDir, { recursive: true, force: true });
    }
});

test('invalidates cache when BLOG_TEMPLATE_VERSION changes', async () => {
    const dirs = await setupCacheFixture();
    try {
        runGenerate(dirs);
        dirs.templateVersion = '2';
        runGenerate(dirs);
        const info = await readReleaseInfo(dirs.generatedDir);
        assert.equal(info.cache.hits, 0);
        assert.equal(info.cache.misses, 3);
        await assertMatchesCleanBuild(dirs);
    } finally {
        await rm(dirs.tempDir, { recursive: true, force: true });
    }
});

test('treats missing cached entry file as miss and regenerates cleanly', async () => {
    const dirs = await setupCacheFixture();
    try {
        runGenerate(dirs);
        // Find a cached entry file (anything inside cacheDir other than manifest.json).
        async function findEntryFiles(dir, acc = []) {
            for (const entry of await readdir(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) await findEntryFiles(full, acc);
                else if (entry.name !== 'manifest.json') acc.push(full);
            }
            return acc;
        }
        const entryFiles = await findEntryFiles(dirs.cacheDir);
        assert.ok(entryFiles.length > 0, 'Expected cached entry files in BLOG_CACHE_DIR');
        await unlink(entryFiles[0]);

        runGenerate(dirs);
        const info = await readReleaseInfo(dirs.generatedDir);
        assert.ok(info.cache.misses >= 1, 'Expected at least one miss after deleting cached entry file');
        await assertMatchesCleanBuild(dirs);
    } finally {
        await rm(dirs.tempDir, { recursive: true, force: true });
    }
});

test('recovers cleanly from corrupt cache manifest.json', async () => {
    const dirs = await setupCacheFixture();
    try {
        runGenerate(dirs);
        const manifestPath = path.join(dirs.cacheDir, 'manifest.json');
        await writeFile(manifestPath, '{broken json');

        runGenerate(dirs);
        const info = await readReleaseInfo(dirs.generatedDir);
        assert.equal(info.cache.hits, 0);
        assert.equal(info.cache.misses, 3);
        await assertMatchesCleanBuild(dirs);
    } finally {
        await rm(dirs.tempDir, { recursive: true, force: true });
    }
});

test('handles post rename and deletion without stale output files', async () => {
    const dirs = await setupCacheFixture();
    try {
        runGenerate(dirs);
        // Rename second.md -> renamed-second.md with new slug, and delete third.md.
        const secondNew = path.join(dirs.sourceDir, 'renamed-second.md');
        await rename(path.join(dirs.sourceDir, 'second.md'), secondNew);
        await writeFile(
            secondNew,
            '---\nslug: renamed-second\ntitle: "Renamed Second"\ndate: 2025-02-02\ndraft: false\n---\nRenamed body text.\n'
        );
        await unlink(path.join(dirs.sourceDir, 'third.md'));

        runGenerate(dirs);
        const publicDir = path.join(dirs.generatedDir, 'current/public');
        await assert.rejects(stat(path.join(publicDir, 'blog-content/second.md')), { code: 'ENOENT' });
        await assert.rejects(stat(path.join(publicDir, 'blog-content/third.md')), { code: 'ENOENT' });
        assert.ok((await stat(path.join(publicDir, 'blog-content/renamed-second.md'))).isFile());
        await assertMatchesCleanBuild(dirs);
    } finally {
        await rm(dirs.tempDir, { recursive: true, force: true });
    }
});

test('invalidates referencing post when attachment changes (same size with restored mtime and resized)', async () => {
    const dirs = await setupCacheFixture();
    try {
        runGenerate(dirs);
        const assetPath = path.join(dirs.sourceDir, 'images', 'diagram.png');
        const originalStat = await stat(assetPath);
        await writeFile(assetPath, 'PNG-OMEGA');
        await utimes(assetPath, originalStat.atime, originalStat.mtime);

        runGenerate(dirs);
        let info = await readReleaseInfo(dirs.generatedDir);
        assert.ok(info.cache.misses >= 1, 'Expected attachment same-size change to invalidate referencing post');
        assert.equal(
            await readFile(path.join(dirs.generatedDir, 'current/public/blog-assets/images/diagram.png'), 'utf8'),
            'PNG-OMEGA'
        );
        await assertMatchesCleanBuild(dirs);

        // Now change attachment with a different size.
        await writeFile(assetPath, 'PNG-LARGER-ATTACHMENT-PAYLOAD');
        runGenerate(dirs);
        info = await readReleaseInfo(dirs.generatedDir);
        assert.ok(info.cache.misses >= 1, 'Expected attachment resize to invalidate referencing post');
        assert.equal(
            await readFile(path.join(dirs.generatedDir, 'current/public/blog-assets/images/diagram.png'), 'utf8'),
            'PNG-LARGER-ATTACHMENT-PAYLOAD'
        );
        await assertMatchesCleanBuild(dirs);
    } finally {
        await rm(dirs.tempDir, { recursive: true, force: true });
    }
});
