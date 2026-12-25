import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import frontMatter from 'front-matter';
import { BlogConfig } from './config.mjs';

/** Reads, validates, hashes, and orders published Markdown posts. */
export class PostScanner {
	constructor(sourceDirectory, { aliases = {}, includeFixtures = true } = {}) {
		this.sourceDirectory = sourceDirectory;
		this.aliases = aliases;
		this.includeFixtures = includeFixtures;
		this.posts = [];
		this.slugs = new Map();
	}

	async scan() {
		this.posts = [];
		this.slugs = new Map();
		await this.visit(this.sourceDirectory);
		return this.posts.sort((a, b) => b.date.localeCompare(a.date) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
	}

	async visit(directory) {
		const entries = await readdir(directory, { withFileTypes: true });
		entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
		for (const entry of entries) {
			const filename = path.join(directory, entry.name);
			if (!this.includeFixtures && directory === this.sourceDirectory && entry.name === BlogConfig.FIXTURE_DIR) continue;
			if (entry.isSymbolicLink()) throw new Error(`Symbolic link is not allowed: ${filename}`);
			if (entry.isDirectory()) {
				await this.visit(filename);
				continue;
			}
			if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
			const post = await this.parsePost(filename, entry.name);
			if (post) this.posts.push(post);
		}
	}

	async parsePost(filename, entryName) {
		let raw;
		let parsed;
		try {
			raw = await readFile(filename, 'utf8');
			parsed = frontMatter(raw);
		} catch (error) {
			throw new Error(`Invalid frontmatter in ${filename}: ${error.message}`);
		}
		const attributes = parsed.attributes;
		if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) {
			throw new Error(`Invalid frontmatter in ${filename}`);
		}
		if (attributes.draft !== undefined && typeof attributes.draft !== 'boolean') {
			throw new Error(`Invalid draft value in ${filename}: expected true or false`);
		}
		if (attributes.draft === true) return null;

		const sourcePath = path.relative(this.sourceDirectory, filename).split(path.sep).join('/');
		const slug = this.aliases[sourcePath] ?? attributes.slug;
		if (typeof slug !== 'string' || !BlogConfig.SLUG_PATTERN.test(slug) || BlogConfig.RESERVED_SLUGS.has(slug)) {
			throw new Error(`Invalid slug in ${filename}: ${String(slug)}`);
		}
		if (this.slugs.has(slug)) {
			throw new Error(`Duplicate slug ${slug}: ${this.slugs.get(slug)} and ${filename}`);
		}

		const date = new Date(attributes.date);
		const plainDate = raw.match(/^date:\s*(\d{4}-\d{2}-\d{2})\s*(?:#.*)?$/m)?.[1];
		const dateText = plainDate ?? (typeof attributes.date === 'string' ? attributes.date : null);
		if (
			!attributes.date ||
			Number.isNaN(date.valueOf()) ||
			(dateText && /^\d{4}-\d{2}-\d{2}$/.test(dateText) && date.toISOString().slice(0, 10) !== dateText)
		) {
			throw new Error(`Invalid date in ${filename}`);
		}

		this.slugs.set(slug, filename);
		return {
			slug,
			title: typeof attributes.title === 'string' ? attributes.title : entryName.slice(0, -3),
			author: typeof attributes.author === 'string' ? attributes.author : 'Unknown',
			date: date.toISOString(),
			description: typeof attributes.description === 'string' ? attributes.description : '',
			tags: Array.isArray(attributes.tags) ? attributes.tags.filter((tag) => typeof tag === 'string') : [],
			sourcePath,
			contentHash: BlogConfig.sha256(raw),
			body: parsed.body
		};
	}
}
