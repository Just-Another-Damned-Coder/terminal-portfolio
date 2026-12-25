import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BlogConfig } from './config.mjs';

/** Content-hash build cache persisted outside public assets. */
export class BlogCache {
	constructor(cacheDir, configDigest) {
		this.cacheDir = cacheDir;
		this.configDigest = configDigest;
		this.version = BlogConfig.CACHE_VERSION;
		this.manifestFile = path.join(cacheDir, 'manifest.json');
		this.entriesDirectory = path.join(cacheDir, 'entries');
		this.prior = null;
	}

	entryFileName(sourcePath) {
		return `${BlogConfig.sha256(sourcePath)}.json`;
	}

	isSafeEntryFile(entryFile) {
		return typeof entryFile === 'string' && entryFile.length > 0 && path.basename(entryFile) === entryFile;
	}

	isObject(value) {
		return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
	}

	async writeJsonAtomic(filePath, value) {
		await mkdir(path.dirname(filePath), { recursive: true });
		const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
		try {
			await writeFile(tempPath, JSON.stringify(value), 'utf8');
			await rename(tempPath, filePath);
		} catch (error) {
			await rm(tempPath, { force: true }).catch(() => {});
			throw error;
		}
	}

	async load() {
		try {
			const parsed = JSON.parse(await readFile(this.manifestFile, 'utf8'));
			if (
				!this.isObject(parsed) ||
				parsed.version !== this.version ||
				parsed.configDigest !== this.configDigest ||
				!this.isObject(parsed.entries)
			) {
				this.prior = null;
				return null;
			}
			this.prior = parsed;
			return parsed;
		} catch {
			this.prior = null;
			return null;
		}
	}

	async readEntry(entryMeta) {
		if (!this.isObject(entryMeta) || !this.isSafeEntryFile(entryMeta.entryFile)) return null;
		try {
			const parsed = JSON.parse(await readFile(path.join(this.entriesDirectory, entryMeta.entryFile), 'utf8'));
			if (
				!this.isObject(parsed) ||
				typeof parsed.body !== 'string' ||
				parsed.contentHash !== entryMeta.contentHash ||
				parsed.slug !== entryMeta.slug
			) {
				return null;
			}
			return parsed;
		} catch {
			return null;
		}
	}

	async writeEntry(entryFile, payload) {
		if (!this.isSafeEntryFile(entryFile)) {
			throw new Error(`Invalid cache entry filename: ${String(entryFile)}`);
		}
		await this.writeJsonAtomic(path.join(this.entriesDirectory, entryFile), payload);
	}

	async save(entries) {
		await mkdir(this.entriesDirectory, { recursive: true });
		const safeEntries = this.isObject(entries) ? entries : {};
		const liveFiles = new Set();
		for (const meta of Object.values(safeEntries)) {
			if (this.isObject(meta) && this.isSafeEntryFile(meta.entryFile)) {
				liveFiles.add(meta.entryFile);
			}
		}

		let existingFiles = [];
		try {
			existingFiles = await readdir(this.entriesDirectory);
		} catch (error) {
			if (error.code !== 'ENOENT') throw error;
		}
		for (const filename of existingFiles) {
			if (!liveFiles.has(filename)) {
				await rm(path.join(this.entriesDirectory, filename), { force: true });
			}
		}

		await this.writeJsonAtomic(this.manifestFile, {
			version: this.version,
			configDigest: this.configDigest,
			entries: safeEntries
		});
	}
}
