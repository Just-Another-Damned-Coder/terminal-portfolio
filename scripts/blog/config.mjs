import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Single source of truth for blog build paths, limits, versions, and CLI flags. */
export class BlogConfig {
	static DEFAULT_SITE_URL = 'https://morisjohnson.in';
	static PAGE_SIZE = 30;
	static DIRECTORY_PAGE_SIZE = 100;
	static LATEST_POSTS_COUNT = 9;
	static MAX_SITEMAP_URLS = 50000;
	static MAX_SITEMAP_BYTES = 52428800;
	static MAX_RSS_ITEMS = 50;
	static PAGEFIND_MAX_FRAGMENTS = 500;
	static CACHE_VERSION = 1;
	static GENERATOR_VERSION = '2';
	static FIXTURE_DIR = '__scale_fixtures__';
	static FIXTURE_MARKER = '.scale-fixtures.json';
	static FIXTURE_LOCK = '.scale-fixtures.lock';
	static FIXTURE_MAX_COUNT = 100000;
	static FIXTURE_BUCKET_SIZE = 1000;
	static EXCLUDED_STATIC_ENTRIES = new Set([
		'blogs',
		'filesystem.json',
		'latest_posts.json',
		'all_posts.json',
		'rss.xml',
		'sitemap.xml',
		'PLAN.md',
		'.htaccess'
	]);
	static REQUIRED_ARTIFACTS = ['200.html', 'blogs/index.html', 'rss.xml', 'sitemap.xml'];
	static SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
	static RESERVED_SLUGS = new Set(['page']);
	static RENDERER_CONFIG = {
		version: 1,
		renderer: 'marked-shiki-katex-mermaid-v1',
		theme: 'github-dark-high-contrast',
		langs: ['json', 'html', 'bash', 'python', 'rust', 'javascript', 'typescript', 'css', 'text']
	};

	constructor(env = process.env, argv = process.argv.slice(2)) {
		this.projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
		this.staticRoot = path.resolve(env.BLOG_STATIC_DIR || path.join(this.projectRoot, 'static'));
		this.sourceRoot = path.resolve(env.BLOG_SOURCE_DIR || path.join(this.staticRoot, 'blogs'));
		this.generatedRoot = path.resolve(env.BLOG_GENERATED_DIR || path.join(this.projectRoot, '.blog-generated'));
		this.cacheDir = path.resolve(env.BLOG_CACHE_DIR || path.join(this.generatedRoot, 'cache'));
		this.buildDirectory = path.resolve(env.BLOG_BUILD_DIR || env.BLOG_OUTPUT_DIR || path.join(this.projectRoot, 'build'));
		this.aliasesPath = path.join(this.projectRoot, 'scripts/blog/aliases.json');
		this.pagefindBin = path.join(this.projectRoot, 'node_modules/.bin/pagefind');
		this.viteBin = path.join(this.projectRoot, 'node_modules/vite/bin/vite.js');
		this.lockPath = path.join(this.generatedRoot, 'build.lock');
		this.templateVersion = env.BLOG_TEMPLATE_VERSION || '1';
		this.siteUrl = (env.BLOG_SITE_URL || BlogConfig.DEFAULT_SITE_URL).replace(/\/+$/, '');
		this.includeFixtures = argv.includes('--include-fixtures');
		this.noCache = argv.includes('--no-cache');
		this.failBeforeActivate = argv.includes('--fail-before-activate');
		this.rollback = argv.includes('--rollback');
	}

	/** @param {string | Buffer} data */
	static sha256(data) {
		return createHash('sha256').update(data).digest('hex');
	}

	/** @param {string} value */
	static directoryId(value) {
		let hash = 14695981039346656037n;
		for (let i = 0; i < value.length; i++) {
			hash = BigInt.asUintN(64, (hash ^ BigInt(value.charCodeAt(i))) * 1099511628211n);
		}
		return hash.toString(16).padStart(16, '0');
	}

	/** @param {number} value */
	static roundMs(value) {
		return Math.round(value * 10) / 10;
	}

	/** @param {Record<string, string>} aliases */
	configDigest(aliases) {
		return BlogConfig.sha256(JSON.stringify({
			cacheVersion: BlogConfig.CACHE_VERSION,
			generatorVersion: BlogConfig.GENERATOR_VERSION,
			templateVersion: this.templateVersion,
			aliases,
			pageSize: BlogConfig.PAGE_SIZE,
			directoryPageSize: BlogConfig.DIRECTORY_PAGE_SIZE,
			siteUrl: this.siteUrl
		}));
	}
}
