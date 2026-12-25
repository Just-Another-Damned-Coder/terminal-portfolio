import { BlogConfig } from './config.mjs';

/** Sharded sitemap and RSS feed generator using centralized BlogConfig defaults. */
export class FeedBuilder {
	static SITEMAP_HEADER = '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
	static SITEMAP_FOOTER = '</urlset>';
	static SITEMAP_WRAPPER_BYTES = Buffer.byteLength(FeedBuilder.SITEMAP_HEADER + FeedBuilder.SITEMAP_FOOTER, 'utf8');

	constructor({
		siteUrl = BlogConfig.DEFAULT_SITE_URL,
		pageSize = BlogConfig.PAGE_SIZE,
		maxUrls = BlogConfig.MAX_SITEMAP_URLS,
		maxBytes = BlogConfig.MAX_SITEMAP_BYTES,
		maxRssItems = BlogConfig.MAX_RSS_ITEMS
	} = {}) {
		this.siteUrl = String(siteUrl).replace(/\/+$/, '');
		this.pageSize = pageSize;
		this.maxUrls = maxUrls;
		this.maxBytes = maxBytes;
		this.maxRssItems = maxRssItems;
	}

	static escapeXml(value) {
		return String(value)
			.replaceAll('&', '&amp;')
			.replaceAll('<', '&lt;')
			.replaceAll('>', '&gt;')
			.replaceAll('"', '&quot;')
			.replaceAll("'", '&apos;');
	}

	isValidDate(dateValue) {
		return typeof dateValue === 'string' && dateValue.length > 0 && !Number.isNaN(new Date(dateValue).valueOf());
	}

	buildSitemapShards(posts = []) {
		const archivePageCount = Math.max(0, Math.ceil(posts.length / this.pageSize) - 1);
		const entries = [
			{ loc: `${this.siteUrl}/` },
			{ loc: `${this.siteUrl}/portfolio/` },
			{ loc: `${this.siteUrl}/blogs/` },
			{ loc: `${this.siteUrl}/about/` },
			{ loc: `${this.siteUrl}/contact/` },
			...Array.from({ length: archivePageCount }, (_, index) => ({
				loc: `${this.siteUrl}/blogs/page/${index + 2}/`
			})),
			...posts.map((post) => ({
				loc: `${this.siteUrl}/blogs/${post.slug}/`,
				lastmod: this.isValidDate(post.date) ? post.date.slice(0, 10) : undefined
			}))
		];

		const shards = [];
		let items = [];
		let bodyBytes = 0;

		const flush = () => {
			const filename = `sitemap-${shards.length + 1}.xml`;
			const xml = `${FeedBuilder.SITEMAP_HEADER}${items.join('')}${FeedBuilder.SITEMAP_FOOTER}`;
			shards.push({ filename, xml, count: items.length, bytes: Buffer.byteLength(xml, 'utf8') });
			items = [];
			bodyBytes = 0;
		};

		for (const entry of entries) {
			const loc = FeedBuilder.escapeXml(entry.loc);
			const item = entry.lastmod
				? `<url><loc>${loc}</loc><lastmod>${FeedBuilder.escapeXml(entry.lastmod)}</lastmod></url>`
				: `<url><loc>${loc}</loc></url>`;
			const itemBytes = Buffer.byteLength(item, 'utf8');
			if (FeedBuilder.SITEMAP_WRAPPER_BYTES + itemBytes > this.maxBytes) {
				throw new Error(`Sitemap entry exceeds maxBytes (${this.maxBytes}): ${entry.loc}`);
			}
			if (items.length > 0 && (items.length >= this.maxUrls || FeedBuilder.SITEMAP_WRAPPER_BYTES + bodyBytes + itemBytes > this.maxBytes)) {
				flush();
			}
			items.push(item);
			bodyBytes += itemBytes;
		}
		if (items.length > 0) flush();

		const indexXml = `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${shards
			.map(({ filename }) => `<sitemap><loc>${FeedBuilder.escapeXml(this.siteUrl)}/${filename}</loc></sitemap>`)
			.join('')}</sitemapindex>`;
		return { shards, indexXml };
	}

	buildRssFeed(posts = []) {
		const items = posts
			.slice(0, this.maxRssItems)
			.map((post) => {
				const link = FeedBuilder.escapeXml(`${this.siteUrl}/blogs/${post.slug}/`);
				const pubDate = this.isValidDate(post.date)
					? `<pubDate>${FeedBuilder.escapeXml(new Date(post.date).toUTCString())}</pubDate>`
					: '';
				return `<item><title>${FeedBuilder.escapeXml(post.title ?? '')}</title><link>${link}</link><guid>${link}</guid><description>${FeedBuilder.escapeXml(post.description ?? '')}</description>${pubDate}</item>`;
			})
			.join('');

		return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Moris Johnson</title><link>${FeedBuilder.escapeXml(this.siteUrl)}/</link><description>A terminal-inspired portfolio and blog.</description>${items}</channel></rss>`;
	}
}
