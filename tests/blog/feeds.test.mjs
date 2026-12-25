import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BlogConfig } from '../../scripts/blog/config.mjs';
import { FeedBuilder } from '../../scripts/blog/feeds.mjs';

const SITE_URL = BlogConfig.DEFAULT_SITE_URL;
const STATIC_URLS = [
    `${SITE_URL}/`,
    `${SITE_URL}/portfolio/`,
    `${SITE_URL}/blogs/`,
    `${SITE_URL}/about/`,
    `${SITE_URL}/contact/`
];

function makePost(index, overrides = {}) {
    return {
        slug: `post-${index}`,
        title: `Post ${index}`,
        description: `Description ${index}`,
        date: '2025-06-15T00:00:00.000Z',
        ...overrides
    };
}

function extractTagValues(xml, tag) {
    const pattern = new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g');
    return [...xml.matchAll(pattern)].map((match) => match[1]);
}

function assertBalancedXml(xml, rootTag) {
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(xml.includes(`<${rootTag} `));
    assert.ok(xml.endsWith(`</${rootTag}>`));
}

test('escapes XML special characters', () => {
    assert.equal(
        FeedBuilder.escapeXml(`a & b < c > d " e ' f`),
        'a &amp; b &lt; c &gt; d &quot; e &apos; f'
    );
});

test('shards sitemaps at exact 49,999 / 50,000 / 50,001 total URL boundaries', () => {
    const pageSize = BlogConfig.PAGE_SIZE;
    const feeds = new FeedBuilder({ siteUrl: SITE_URL, pageSize });
    // Static URLs (5) + archive pages for 48,382..48,384 posts (ceil(n/30)-1 = 1,612) = 1,617 non-post URLs.
    const cases = [
        { postCount: 48382, expectedTotal: 49999, expectedShards: 1, expectedCounts: [49999] },
        { postCount: 48383, expectedTotal: 50000, expectedShards: 1, expectedCounts: [50000] },
        { postCount: 48384, expectedTotal: 50001, expectedShards: 2, expectedCounts: [50000, 1] }
    ];

    for (const c of cases) {
        const posts = Array.from({ length: c.postCount }, (_, i) => makePost(i));
        const { shards, indexXml } = feeds.buildSitemapShards(posts);

        assert.equal(shards.length, c.expectedShards);
        assert.deepEqual(shards.map((s) => s.count), c.expectedCounts);
        assertBalancedXml(indexXml, 'sitemapindex');
        assert.equal(extractTagValues(indexXml, 'loc').length, c.expectedShards);

        const seen = new Set();
        for (let i = 0; i < shards.length; i++) {
            const shard = shards[i];
            assert.equal(shard.filename, `sitemap-${i + 1}.xml`);
            assertBalancedXml(shard.xml, 'urlset');
            assert.equal(shard.bytes, Buffer.byteLength(shard.xml, 'utf8'));
            assert.ok(shard.bytes <= BlogConfig.MAX_SITEMAP_BYTES);
            assert.ok(shard.count <= BlogConfig.MAX_SITEMAP_URLS);

            const locs = extractTagValues(shard.xml, 'loc');
            assert.equal(locs.length, shard.count);
            for (const loc of locs) {
                assert.equal(seen.has(loc), false, `Duplicate URL in sitemap: ${loc}`);
                seen.add(loc);
            }
        }

        assert.equal(seen.size, c.expectedTotal);
        for (const url of STATIC_URLS) assert.ok(seen.has(url));
        assert.ok(seen.has(`${SITE_URL}/blogs/post-0/`));
        assert.ok(seen.has(`${SITE_URL}/blogs/post-${c.postCount - 1}/`));
    }
});

test('enforces byte-size limit including XML wrapper bytes', () => {
    const smallFeeds = new FeedBuilder({ siteUrl: SITE_URL, maxBytes: 600 });
    const small = smallFeeds.buildSitemapShards(Array.from({ length: 10 }, (_, i) => makePost(i)));
    assert.ok(small.shards.length > 1);
    for (const shard of small.shards) {
        assert.equal(shard.bytes, Buffer.byteLength(shard.xml, 'utf8'));
        assert.ok(shard.bytes <= 600);
    }

    // Near 50 MiB limit with large slugs (maxUrls raised so byte cap triggers first).
    const longPad = 'x'.repeat(1800);
    const largeFeeds = new FeedBuilder({ siteUrl: SITE_URL, maxUrls: 100000 });
    const large = largeFeeds.buildSitemapShards(Array.from({ length: 30000 }, (_, i) => makePost(i, { slug: `long-${longPad}-${i}` })));
    assert.ok(large.shards.length >= 2);
    for (const shard of large.shards) {
        assert.equal(shard.bytes, Buffer.byteLength(shard.xml, 'utf8'));
        assert.ok(shard.bytes <= BlogConfig.MAX_SITEMAP_BYTES);
    }
});

test('caps RSS feed at 50 items, handles empty posts, and escapes XML', () => {
    const feeds = new FeedBuilder({ siteUrl: SITE_URL });
    const empty = feeds.buildRssFeed([]);
    assertBalancedXml(empty, 'rss');
    assert.equal(extractTagValues(empty, 'item').length, 0);

    const posts = Array.from({ length: 60 }, (_, i) =>
        makePost(i, {
            title: i === 0 ? 'Cats & Dogs <3 "Quotes"' : `Post ${i}`,
            description: i === 0 ? `Use 'xml' & <tags>` : `Description ${i}`
        })
    );
    const rss = feeds.buildRssFeed(posts);
    assertBalancedXml(rss, 'rss');
    assert.equal((rss.match(/<item>/g) || []).length, BlogConfig.MAX_RSS_ITEMS);
    assert.match(rss, /Cats &amp; Dogs &lt;3 &quot;Quotes&quot;/);
    assert.match(rss, /Use &apos;xml&apos; &amp; &lt;tags&gt;/);
});
