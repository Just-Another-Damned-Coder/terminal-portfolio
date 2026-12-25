import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { Marked } from 'marked';
import markedShiki from 'marked-shiki';
import markedKatex from 'marked-katex-extension';
import { createHighlighter } from 'shiki';
import { isMermaidLanguage, renderMermaidBlock } from '$lib/js/mermaid';
import { BlogConfig } from '../../../scripts/blog/config.mjs';

export interface PostMetadata {
	slug: string;
	title: string;
	author: string;
	date: string;
	description: string;
	tags: string[];
	doc: string;
}

/** Server/build-time blog reader with persistent HTML render caching. */
export class BlogStore {
	releasePath: string;
	htmlCacheDir: string;
	pageSize: number;
	rendererConfig: typeof BlogConfig.RENDERER_CONFIG;
	cachedPosts: PostMetadata[] | undefined;
	cachedRelease = '';
	renderer: Promise<Marked> | undefined;

	constructor() {
		const generatedRoot = process.env.BLOG_GENERATED_DIR || '.blog-generated';
		this.releasePath = process.env.BLOG_RELEASE_DIR || path.join(generatedRoot, 'current');
		const cacheDir = process.env.BLOG_CACHE_DIR || path.join(generatedRoot, 'cache');
		this.htmlCacheDir = path.join(cacheDir, 'html');
		this.pageSize = BlogConfig.PAGE_SIZE;
		this.rendererConfig = BlogConfig.RENDERER_CONFIG;
	}

	resolveRelease(): string {
		return realpathSync(this.releasePath);
	}

	listPosts(): PostMetadata[] {
		const currentRelease = this.resolveRelease();
		if (!this.cachedPosts || this.cachedRelease !== currentRelease) {
			this.cachedPosts = JSON.parse(readFileSync(path.join(currentRelease, 'private/posts.json'), 'utf8'));
			this.cachedRelease = currentRelease;
		}
		return this.cachedPosts!;
	}

	archivePage(page: number) {
		const posts = this.listPosts();
		const pageCount = Math.max(1, Math.ceil(posts.length / this.pageSize));
		if (!Number.isInteger(page) || page < 1 || page > pageCount) return null;
		return { posts: posts.slice((page - 1) * this.pageSize, page * this.pageSize), page, pageCount };
	}

	getRenderer(): Promise<Marked> {
		return (this.renderer ??= (async () => {
			const highlighter = await createHighlighter({
				themes: [this.rendererConfig.theme],
				langs: this.rendererConfig.langs
			});
			return new Marked(
				markedKatex({ throwOnError: false }),
				markedShiki({
					highlight: (code, lang) => {
						if (isMermaidLanguage(lang)) return renderMermaidBlock(code);
						return highlighter.codeToHtml(code, {
							lang: highlighter.getLoadedLanguages().includes(lang) ? lang : 'text',
							theme: this.rendererConfig.theme
						});
					}
				})
			);
		})());
	}

	htmlCacheKey(markdown: string): string {
		return createHash('sha256')
			.update(JSON.stringify({ ...this.rendererConfig, markdown }))
			.digest('hex');
	}

	async readHtmlCache(key: string): Promise<string | null> {
		try {
			const parsed = JSON.parse(await readFile(path.join(this.htmlCacheDir, `${key}.json`), 'utf8'));
			return parsed && parsed.version === this.rendererConfig.version && typeof parsed.contentHtml === 'string'
				? parsed.contentHtml
				: null;
		} catch {
			return null;
		}
	}

	async writeHtmlCache(key: string, contentHtml: string): Promise<void> {
		const target = path.join(this.htmlCacheDir, `${key}.json`);
		const temp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
		try {
			await mkdir(this.htmlCacheDir, { recursive: true });
			await writeFile(temp, JSON.stringify({ version: this.rendererConfig.version, contentHtml }), 'utf8');
			await rename(temp, target);
		} catch {
			await rm(temp, { force: true }).catch(() => {});
		}
	}

	async loadPost(slug: string) {
		if (!BlogConfig.SLUG_PATTERN.test(slug)) return null;
		const currentRelease = this.resolveRelease();
		try {
			const post = JSON.parse(await readFile(path.join(currentRelease, 'private/posts', `${slug}.json`), 'utf8'));
			const markdown = post.body as string;
			const wordCount = markdown.trim() ? markdown.trim().split(/\s+/).length : 0;
			const description = post.description || markdown.replace(/[#*`>\[\]]/g, '').trim().slice(0, 155);
			const key = this.htmlCacheKey(markdown);
			let contentHtml = await this.readHtmlCache(key);
			if (contentHtml === null) {
				contentHtml = String(await (await this.getRenderer()).parse(markdown));
				await this.writeHtmlCache(key, contentHtml);
			}
			return { ...post, body: undefined, doc: undefined, description, wordCount, contentHtml };
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
			throw err;
		}
	}
}

export const blogStore = new BlogStore();
export const PAGE_SIZE = blogStore.pageSize;
export const listPosts = () => blogStore.listPosts();
export const archivePage = (page: number) => blogStore.archivePage(page);
export const loadPost = (slug: string) => blogStore.loadPost(slug);
