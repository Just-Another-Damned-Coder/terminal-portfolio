import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PostScanner } from '../../scripts/blog/metadata.mjs';

const readPublishedPosts = (dir, opts) => new PostScanner(dir, opts).scan();

test('indexes published posts and rejects duplicate slugs', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'blog-metadata-'));
    try {
        const post = (slug, draft = false) => `---\nslug: ${slug}\ndate: 2025-01-01\ndraft: ${draft}\n---\ncontent`;
        await writeFile(path.join(directory, 'first.md'), post('first'));
        await writeFile(path.join(directory, 'draft.md'), post('draft', true));
        assert.deepEqual((await readPublishedPosts(directory)).map((item) => item.slug), ['first']);
        await writeFile(path.join(directory, 'duplicate.md'), post('first'));
        await assert.rejects(readPublishedPosts(directory), /Duplicate slug first/);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test('rejects impossible dates and ambiguous draft values', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'blog-metadata-'));
    try {
        const filename = path.join(directory, 'post.md');
        await writeFile(filename, '---\nslug: sample\ndate: 2025-02-30\ndraft: false\n---\ncontent');
        await assert.rejects(readPublishedPosts(directory), /Invalid date/);
        await writeFile(filename, '---\nslug: sample\ndate: 2025-02-28\ndraft: "true"\n---\ncontent');
        await assert.rejects(readPublishedPosts(directory), /Invalid draft/);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test('orders 31 published posts deterministically with tied dates, missing description, and excludes draft', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'blog-metadata-31-'));
    try {
        const expected = [];
        for (let i = 1; i <= 31; i++) {
            const num = String(i).padStart(2, '0');
            // Create deliberate date ties across several groups of posts.
            let date;
            if (i <= 5) date = '2025-05-10';
            else if (i <= 10) date = '2025-04-01';
            else date = `2025-01-${String(Math.min(28, i - 10)).padStart(2, '0')}`;

            const slug = i <= 5
                ? `tied-may-${['zeta', 'alpha', 'gamma', 'beta', 'delta'][i - 1]}`
                : i <= 10
                    ? `tied-apr-${String(10 - i).padStart(2, '0')}`
                    : `post-${num}`;
            const hasDescription = i !== 17;
            const descriptionLine = hasDescription ? `description: "Description for ${slug}"\n` : '';
            const body = i === 17
                ? 'Fallback body sentence with exactly eight simple words.'
                : `Body content for ${slug}.`;
            const frontmatter = `---\ntitle: "Post ${num}"\nslug: ${slug}\ndate: ${date}\n${descriptionLine}draft: false\n---\n${body}\n`;
            await writeFile(path.join(directory, `${slug}.md`), frontmatter);
            expected.push({ slug, date: new Date(date).toISOString() });
        }

        // Add a draft with a unique marker that must never surface.
        await writeFile(
            path.join(directory, 'private-draft.md'),
            '---\ntitle: "Secret Draft"\nslug: private-draft\ndate: 2026-01-01\ndescription: "PRIVATE-DRAFT-MARKER"\ndraft: true\n---\nPRIVATE-DRAFT-MARKER body text.\n'
        );

        const posts = await readPublishedPosts(directory);
        assert.equal(posts.length, 31);

        const slugs = posts.map((post) => post.slug);
        assert.equal(new Set(slugs).size, 31, 'All published slugs must be distinct');

        // Verify deterministic UTC date desc, then slug asc tie-breaking.
        const expectedOrder = [...expected]
            .sort((a, b) => b.date.localeCompare(a.date) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
            .map((item) => item.slug);
        assert.deepEqual(slugs, expectedOrder);

        // Specifically verify the May 10 tie group sorts alphabetically ascending.
        assert.deepEqual(slugs.slice(0, 5), [
            'tied-may-alpha',
            'tied-may-beta',
            'tied-may-delta',
            'tied-may-gamma',
            'tied-may-zeta'
        ]);

        // Draft must be absent from all metadata and body fields.
        assert.ok(!slugs.includes('private-draft'));
        const serialized = JSON.stringify(posts);
        assert.ok(!serialized.includes('PRIVATE-DRAFT-MARKER'));

        // Post without description should still be indexed cleanly.
        const noDescPost = posts.find((post) => post.slug === 'post-17');
        assert.ok(noDescPost);
        assert.equal(typeof noDescPost.description, 'string');
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
