import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { BlogConfig } from './config.mjs';
import { PostScanner } from './metadata.mjs';
import { FeedBuilder } from './feeds.mjs';
import { BlogCache } from './cache.mjs';

/** Builds a staged, immutable blog release using content-hash caching. */
export class BlogGenerator {
	constructor(config = new BlogConfig()) {
		this.config = config;
		this.releaseName = `release-${Date.now()}-${process.pid}`;
		this.releaseDir = path.join(config.generatedRoot, this.releaseName);
		this.publicDir = path.join(this.releaseDir, 'public');
		this.privateDir = path.join(this.releaseDir, 'private');
		this.searchDir = path.join(this.releaseDir, 'search-input');
		this.cache = null;
		this.posts = [];
		this.postsBySource = new Map();
		this.resolvedSourceRoot = '';
		this.copiedAssets = new Set();
		this.assetHashes = new Map();
		this.directories = {};
		this.publicPosts = [];
		this.stats = { hits: 0, misses: 0, invalidated: 0, removed: 0 };
	}

	async writeJson(filename, value) {
		await mkdir(path.dirname(filename), { recursive: true });
		await writeFile(filename, JSON.stringify(value));
	}

	async hashVerifiedAsset(relative) {
		if (this.assetHashes.has(relative)) return this.assetHashes.get(relative);
		const source = path.join(this.config.sourceRoot, ...relative.split('/'));
		try {
			const resolved = await realpath(source);
			if (!resolved.startsWith(`${this.resolvedSourceRoot}${path.sep}`) || !(await lstat(source)).isFile()) {
				this.assetHashes.set(relative, null);
				return null;
			}
			const hash = BlogConfig.sha256(await readFile(source));
			this.assetHashes.set(relative, hash);
			return hash;
		} catch {
			this.assetHashes.set(relative, null);
			return null;
		}
	}

	async copyAssetOnce(relative) {
		if (this.copiedAssets.has(relative)) return;
		const source = path.join(this.config.sourceRoot, ...relative.split('/'));
		const target = path.join(this.publicDir, 'blog-assets', ...relative.split('/'));
		await mkdir(path.dirname(target), { recursive: true });
		await cp(source, target, { errorOnExist: true, force: false });
		this.copiedAssets.add(relative);
	}

	async rewriteLocalLinks(post) {
		const pattern = /(!?\[[^\]]*\]\()(<[^>]+>|[^\s)]+)([^)]*\))/g;
		const matches = [...post.body.matchAll(pattern)];
		let body = post.body;
		const referencedAssets = {};
		const referencedLinks = {};

		for (const match of matches.reverse()) {
			const raw = match[2].replace(/^<|>$/g, '');
			if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\/|#)/i.test(raw)) continue;
			const [urlPath, suffix = ''] = raw.split(/(?=[?#])/, 2);
			let decoded;
			try { decoded = decodeURIComponent(urlPath); } catch { throw new Error(`Invalid link in ${post.sourcePath}: ${raw}`); }
			const relative = path.posix.normalize(path.posix.join(path.posix.dirname(post.sourcePath), decoded));
			if (relative === '..' || relative.startsWith('../') || path.posix.isAbsolute(relative)) {
				throw new Error(`Link escapes blog source in ${post.sourcePath}: ${raw}`);
			}

			let destination;
			if (relative.toLowerCase().endsWith('.md')) {
				const linkedPost = this.postsBySource.get(relative);
				if (!linkedPost) throw new Error(`Link points to an unpublished or missing post in ${post.sourcePath}: ${raw}`);
				referencedLinks[relative] = linkedPost.slug;
				destination = `/blogs/${linkedPost.slug}/${suffix}`;
			} else {
				const assetHash = await this.hashVerifiedAsset(relative);
				if (!assetHash) throw new Error(`Invalid attachment in ${post.sourcePath}: ${raw}`);
				await this.copyAssetOnce(relative);
				referencedAssets[relative] = assetHash;
				destination = `/blog-assets/${relative.split('/').map(encodeURIComponent).join('/')}${suffix}`;
			}
			body = body.slice(0, match.index) + match[1] + destination + match[3] + body.slice(match.index + match[0].length);
		}
		return { body, referencedAssets, referencedLinks };
	}

	async resolveCachedPost(entryMeta, post) {
		if (!this.cache.isObject(entryMeta)) return null;
		if (entryMeta.contentHash !== post.contentHash || entryMeta.slug !== post.slug) return null;
		if (!this.cache.isObject(entryMeta.referencedLinks) || !this.cache.isObject(entryMeta.referencedAssets)) return null;

		for (const [relativeMdPath, targetSlug] of Object.entries(entryMeta.referencedLinks)) {
			if (this.postsBySource.get(relativeMdPath)?.slug !== targetSlug) return null;
		}
		for (const [relativePath, expectedHash] of Object.entries(entryMeta.referencedAssets)) {
			const currentHash = await this.hashVerifiedAsset(relativePath);
			if (!currentHash || currentHash !== expectedHash) return null;
		}

		const payload = await this.cache.readEntry(entryMeta);
		if (!payload) return null;
		return { body: payload.body, referencedAssets: entryMeta.referencedAssets, referencedLinks: entryMeta.referencedLinks };
	}

	async copyStaticBase() {
		for (const entry of await readdir(this.config.staticRoot, { withFileTypes: true })) {
			if (BlogConfig.EXCLUDED_STATIC_ENTRIES.has(entry.name)) continue;
			await cp(path.join(this.config.staticRoot, entry.name), path.join(this.publicDir, entry.name), {
				recursive: true,
				errorOnExist: true,
				force: false
			});
		}
	}

	initDirectories(home) {
		this.directories = structuredClone(home);
		for (const [parent, entries] of Object.entries(this.directories)) {
			for (const [name, entry] of Object.entries(entries)) {
				if (entry.type === 'directory') {
					const child = `${parent}/${name.replace(/\/$/, '')}`;
					this.directories[child] ??= {};
					this.directories[child]['..'] = { type: 'directory', target: parent };
				}
			}
		}
	}

	registerDirectoryEntry(post, doc) {
		const parts = post.sourcePath.split('/');
		let parent = '~/home/blogs';
		this.directories[parent] ??= { '..': { type: 'directory', target: '~/home' } };
		for (const name of parts.slice(0, -1)) {
			const child = `${parent}/${name}`;
			this.directories[parent][name] = { type: 'directory' };
			this.directories[child] ??= { '..': { type: 'directory', target: parent } };
			parent = child;
		}
		this.directories[parent][parts.at(-1)] = { type: 'modal', doc };
	}

	async preparePosts(cacheEnabled) {
		const priorCache = cacheEnabled ? await this.cache.load() : null;
		const nextEntries = {};
		this.stats.removed = priorCache
			? Object.keys(priorCache.entries).filter((sourcePath) => !this.postsBySource.has(sourcePath)).length
			: 0;

		await mkdir(path.join(this.publicDir, 'blog-content'), { recursive: true });
		for (const post of this.posts) {
			const priorEntry = priorCache?.entries?.[post.sourcePath];
			let prepared = cacheEnabled ? await this.resolveCachedPost(priorEntry, post) : null;

			if (prepared) {
				this.stats.hits++;
				for (const relative of Object.keys(prepared.referencedAssets)) {
					await this.copyAssetOnce(relative);
				}
				nextEntries[post.sourcePath] = priorEntry;
			} else {
				if (priorEntry) this.stats.invalidated++;
				this.stats.misses++;
				prepared = await this.rewriteLocalLinks(post);
				if (cacheEnabled) {
					const entryFile = this.cache.entryFileName(post.sourcePath);
					await this.cache.writeEntry(entryFile, {
						contentHash: post.contentHash,
						slug: post.slug,
						body: prepared.body,
						referencedAssets: prepared.referencedAssets,
						referencedLinks: prepared.referencedLinks
					});
					nextEntries[post.sourcePath] = {
						contentHash: post.contentHash,
						slug: post.slug,
						entryFile,
						referencedAssets: prepared.referencedAssets,
						referencedLinks: prepared.referencedLinks
					};
				}
			}

			const doc = `blog-content/${post.slug}.md`;
			this.registerDirectoryEntry(post, doc);
			const metadata = {
				slug: post.slug,
				title: post.title,
				author: post.author,
				date: post.date,
				tags: post.tags,
				description: post.description,
				doc
			};
			this.publicPosts.push(metadata);
			await this.writeJson(path.join(this.privateDir, 'posts', `${post.slug}.json`), { ...metadata, body: prepared.body });
			await writeFile(
				path.join(this.publicDir, doc),
				`---\ntitle: ${JSON.stringify(post.title)}\nauthor: ${JSON.stringify(post.author)}\ndate: ${JSON.stringify(post.date)}\n---\n${prepared.body}`
			);
			const searchPage = path.join(this.searchDir, 'blogs', post.slug, 'index.html');
			await mkdir(path.dirname(searchPage), { recursive: true });
			await writeFile(
				searchPage,
				`<!doctype html><html lang="en"><head><title>${FeedBuilder.escapeXml(post.title)}</title></head><body><main data-pagefind-body><h1 data-pagefind-meta="title">${FeedBuilder.escapeXml(post.title)}</h1><p>${FeedBuilder.escapeXml(post.description)}</p><p>${post.tags.map(FeedBuilder.escapeXml).join(' ')}</p></main></body></html>`
			);
		}

		if (cacheEnabled) await this.cache.save(nextEntries);
	}

	async writeIndexesAndFeeds() {
		await this.writeJson(path.join(this.privateDir, 'posts.json'), this.publicPosts);
		await this.writeJson(path.join(this.publicDir, 'latest_posts.json'), this.publicPosts.slice(0, BlogConfig.LATEST_POSTS_COUNT));

		const ids = new Map();
		for (const [directory, entries] of Object.entries(this.directories)) {
			const id = BlogConfig.directoryId(directory);
			if (ids.has(id)) throw new Error(`Directory hash collision: ${directory} and ${ids.get(id)}`);
			ids.set(id, directory);
			const items = Object.entries(entries).sort(([a], [b]) => a.localeCompare(b, 'en'));
			const pages = Math.max(1, Math.ceil(items.length / BlogConfig.DIRECTORY_PAGE_SIZE));
			for (let page = 0; page < pages; page++) {
				await this.writeJson(path.join(this.publicDir, 'terminal', id, `${page + 1}.json`), {
					path: directory,
					entries: Object.fromEntries(items.slice(page * BlogConfig.DIRECTORY_PAGE_SIZE, (page + 1) * BlogConfig.DIRECTORY_PAGE_SIZE)),
					page: page + 1,
					pages
				});
			}
			if (pages > 1) {
				const buckets = new Map();
				for (const [name, entry] of items) {
					const bucket = BlogConfig.directoryId(name).slice(0, 2);
					if (!buckets.has(bucket)) buckets.set(bucket, {});
					buckets.get(bucket)[name] = entry;
				}
				for (const [bucket, data] of buckets) {
					await this.writeJson(path.join(this.publicDir, 'terminal', id, `lookup-${bucket}.json`), data);
				}
			}
		}

		const feeds = new FeedBuilder({ siteUrl: this.config.siteUrl });
		const { shards, indexXml } = feeds.buildSitemapShards(this.publicPosts);
		for (const shard of shards) {
			await writeFile(path.join(this.publicDir, shard.filename), shard.xml);
		}
		await writeFile(path.join(this.publicDir, 'sitemap.xml'), indexXml);
		await writeFile(path.join(this.publicDir, 'rss.xml'), feeds.buildRssFeed(this.publicPosts));
		await writeFile(
			path.join(this.publicDir, '.htaccess'),
			`<IfModule mod_rewrite.c>\nRewriteEngine On\nRewriteCond %{REQUEST_FILENAME} !-f\nRewriteCond %{REQUEST_FILENAME} !-d\nRewriteRule ^blogs(?:/|$) - [R=404,L]\nRewriteCond %{REQUEST_FILENAME} !-f\nRewriteCond %{REQUEST_FILENAME} !-d\nRewriteRule . /200.html [L]\n</IfModule>\nAddType application/javascript .js .mjs\n`
		);
	}

	buildSearchIndex() {
		if (!this.publicPosts.length) return;
		const result = spawnSync(this.config.pagefindBin, [
			'--site', this.searchDir,
			'--output-path', path.join(this.publicDir, 'pagefind'),
			'--max-fragments', String(BlogConfig.PAGEFIND_MAX_FRAGMENTS),
			'--quiet'
		], { stdio: 'inherit' });
		if (result.status !== 0) throw new Error(`Pagefind failed: ${result.error ?? result.status}`);
	}

	async run() {
		const totalStart = performance.now();
		const aliases = JSON.parse(await readFile(this.config.aliasesPath, 'utf8'));
		const configDigest = this.config.configDigest(aliases);
		this.cache = new BlogCache(this.config.cacheDir, configDigest);

		const scanStart = performance.now();
		this.posts = await new PostScanner(this.config.sourceRoot, {
			aliases,
			includeFixtures: this.config.includeFixtures
		}).scan();
		this.postsBySource = new Map(this.posts.map((post) => [post.sourcePath, post]));
		this.resolvedSourceRoot = await realpath(this.config.sourceRoot);
		const scanMs = BlogConfig.roundMs(performance.now() - scanStart);

		const home = JSON.parse(await readFile(path.join(this.config.staticRoot, 'home.json'), 'utf8'));
		await mkdir(this.publicDir, { recursive: true });
		await mkdir(this.privateDir, { recursive: true });
		await this.copyStaticBase();
		this.initDirectories(home);

		const cacheEnabled = !this.config.noCache;
		const prepareStart = performance.now();
		await this.preparePosts(cacheEnabled);
		const prepareMs = BlogConfig.roundMs(performance.now() - prepareStart);

		const indexStart = performance.now();
		await this.writeIndexesAndFeeds();
		const indexMs = BlogConfig.roundMs(performance.now() - indexStart);

		const pagefindStart = performance.now();
		this.buildSearchIndex();
		const pagefindMs = BlogConfig.roundMs(performance.now() - pagefindStart);
		const totalMs = BlogConfig.roundMs(performance.now() - totalStart);

		await this.writeJson(path.join(this.privateDir, 'release.json'), {
			includeFixtures: this.config.includeFixtures,
			posts: this.publicPosts.length,
			timings: { scanMs, prepareMs, indexMs, pagefindMs, totalMs },
			cache: { enabled: cacheEnabled, ...this.stats, version: BlogConfig.CACHE_VERSION, configDigest }
		});

		if (this.config.failBeforeActivate) {
			await rm(this.releaseDir, { recursive: true, force: true });
			throw new Error('Simulated failure before activating release (--fail-before-activate).');
		}

		const nextLink = path.join(this.config.generatedRoot, `next-${process.pid}-${Date.now()}`);
		await symlink(this.releaseName, nextLink, 'dir');
		await rename(nextLink, path.join(this.config.generatedRoot, 'current'));

		console.log(
			`Prepared ${this.publicPosts.length} published posts in ${this.releaseName}${this.config.includeFixtures ? ' (including test fixtures)' : ''} ` +
			`[cache: ${cacheEnabled ? `${this.stats.hits} hits, ${this.stats.misses} misses, ${this.stats.invalidated} invalidated, ${this.stats.removed} removed` : 'disabled'}] ` +
			`[scan ${scanMs}ms, prepare ${prepareMs}ms, index ${indexMs}ms, pagefind ${pagefindMs}ms, total ${totalMs}ms].`
		);
	}
}

new BlogGenerator().run().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
