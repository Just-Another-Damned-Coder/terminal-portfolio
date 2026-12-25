import { lstat, mkdir, open, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Manages synthetic scale-test fixtures inside static/blogs/__scale_fixtures__ safely. */
export class FixtureManager {
	static FIXTURE_DIR = '__scale_fixtures__';
	static MARKER = '.scale-fixtures.json';
	static LOCK = '.scale-fixtures.lock';
	static MAX_COUNT = 100000;
	static BUCKET_SIZE = 1000;

	constructor(scriptUrl = import.meta.url, args = process.argv.slice(2)) {
		this.projectRoot = resolve(dirname(fileURLToPath(scriptUrl)), '..');
		this.staticDir = join(this.projectRoot, 'static');
		this.blogsDir = join(this.staticDir, 'blogs');
		this.root = resolve(this.blogsDir, FixtureManager.FIXTURE_DIR);
		this.markerPath = join(this.root, FixtureManager.MARKER);
		this.lockPath = join(this.blogsDir, FixtureManager.LOCK);
		this.action = args[0];
		this.countArg = args[1];
		this.count = this.countArg === undefined ? FixtureManager.MAX_COUNT : Number(this.countArg);
	}

	postContent(i) {
		const id = String(i).padStart(6, '0');
		return `---\ntitle: "Synthetic scale test ${id}"\ndate: 2025-01-01\nauthor: "Scale test"\ntags: [synthetic, benchmark]\ndraft: false\ndescription: "Synthetic fixture ${id} for performance testing."\nslug: scale-fixture-${id}\n---\n\n# Synthetic scale test ${id}\n\nTemporary generated content for performance testing.\n`;
	}

	async verifyRegularFile(filePath, expectedContent, expectedStat) {
		const info = await lstat(filePath);
		if (info.isSymbolicLink() || !info.isFile()) throw new Error(`Expected regular file: ${filePath}`);
		if (expectedStat && (info.dev !== expectedStat.dev || info.ino !== expectedStat.ino)) {
			throw new Error(`Fixture identity changed during removal: ${filePath}`);
		}
		if (expectedContent !== undefined && (await readFile(filePath, 'utf8')) !== expectedContent) {
			throw new Error(`Modified fixture: ${filePath}; nothing further removed.`);
		}
		return info;
	}

	async removeDirNonRecursive(dir) {
		try {
			await rmdir(dir);
		} catch (error) {
			if (error.code === 'ENOTEMPTY' || error.code === 'EEXIST') {
				throw new Error(`Refused to remove non-empty directory (unexpected files preserved): ${dir}`);
			}
			throw error;
		}
	}

	async create() {
		if (!Number.isSafeInteger(this.count) || this.count < 1 || this.count > FixtureManager.MAX_COUNT) {
			throw new Error(`Count must be an integer from 1 to ${FixtureManager.MAX_COUNT}.`);
		}
		await mkdir(this.root);
		await writeFile(this.markerPath, JSON.stringify({ version: 1, count: this.count }) + '\n', { flag: 'wx' });
		for (let i = 0; i < this.count; i++) {
			const bucket = join(this.root, String(Math.floor(i / FixtureManager.BUCKET_SIZE)).padStart(3, '0'));
			if (i % FixtureManager.BUCKET_SIZE === 0) await mkdir(bucket);
			await writeFile(join(bucket, `post-${String(i).padStart(6, '0')}.md`), this.postContent(i), { flag: 'wx' });
		}
		console.log(`Created ${this.count} fixtures in ${this.root}. Do not deploy these files.`);
	}

	async remove() {
		let rootStat;
		try {
			rootStat = await lstat(this.root);
		} catch (error) {
			if (error.code === 'ENOENT') throw new Error(`Fixture directory does not exist: ${this.root}`);
			throw error;
		}
		if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
			throw new Error('Fixture directory must be a real directory, not a symbolic link.');
		}

		let markerStat;
		try {
			markerStat = await lstat(this.markerPath);
		} catch (error) {
			if (error.code === 'ENOENT') {
				throw new Error(`Fixture marker is missing (possible interrupted creation); refusing removal: ${this.markerPath}`);
			}
			throw error;
		}
		if (markerStat.isSymbolicLink() || !markerStat.isFile()) {
			throw new Error('Fixture marker must be a regular file.');
		}

		const markerContent = await readFile(this.markerPath, 'utf8');
		let manifest;
		try {
			manifest = JSON.parse(markerContent);
		} catch {
			throw new Error(`Fixture marker is corrupted (possible interrupted creation); refusing removal: ${this.markerPath}`);
		}
		if (manifest.version !== 1 || !Number.isSafeInteger(manifest.count) || manifest.count < 1 || manifest.count > FixtureManager.MAX_COUNT) {
			throw new Error('Invalid fixture marker.');
		}

		const expectedBuckets = Math.ceil(manifest.count / FixtureManager.BUCKET_SIZE);
		const rootEntries = await readdir(this.root);
		const allowed = new Set([FixtureManager.MARKER, ...Array.from({ length: expectedBuckets }, (_, i) => String(i).padStart(3, '0'))]);
		if (rootEntries.some((name) => !allowed.has(name))) {
			throw new Error('Unexpected files found; nothing removed.');
		}

		const verifiedFiles = [];
		const bucketDirs = [];
		for (let b = 0; b < expectedBuckets; b++) {
			const bucketName = String(b).padStart(3, '0');
			if (!rootEntries.includes(bucketName)) continue;
			const dir = join(this.root, bucketName);
			const dirStat = await lstat(dir);
			if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw new Error(`Unexpected bucket directory: ${dir}`);
			bucketDirs.push(dir);

			const start = b * FixtureManager.BUCKET_SIZE;
			const end = Math.min(start + FixtureManager.BUCKET_SIZE, manifest.count);
			const names = await readdir(dir);
			const expected = new Set(Array.from({ length: end - start }, (_, j) => `post-${String(start + j).padStart(6, '0')}.md`));
			if (names.some((name) => !expected.has(name))) throw new Error(`Unexpected files in ${dir}; nothing removed.`);

			for (const name of names) {
				const index = Number(name.slice(5, 11));
				const file = join(dir, name);
				const expectedContent = this.postContent(index);
				const info = await this.verifyRegularFile(file, expectedContent);
				verifiedFiles.push({ file, expectedContent, dev: info.dev, ino: info.ino });
			}
		}

		for (const item of verifiedFiles) {
			await this.verifyRegularFile(item.file, item.expectedContent, item);
			await unlink(item.file);
		}
		for (const dir of bucketDirs) await this.removeDirNonRecursive(dir);
		await this.verifyRegularFile(this.markerPath, markerContent, markerStat);
		await unlink(this.markerPath);
		await this.removeDirNonRecursive(this.root);
		console.log(`Removed ${verifiedFiles.length} verified fixtures. Regenerate indexes and rebuild before publishing.`);
	}

	async run() {
		for (const dir of [this.staticDir, this.blogsDir]) {
			const info = await lstat(dir);
			if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`Expected a real directory: ${dir}`);
		}
		if (this.action !== 'create' && !(this.action === 'remove' && this.countArg === undefined)) {
			throw new Error('Usage: node scripts/blog-fixtures.mjs create [count] | remove');
		}

		let lock;
		try {
			lock = await open(this.lockPath, 'wx');
		} catch (error) {
			if (error.code === 'EEXIST') throw new Error(`Another fixture operation is active, or a stale lock exists: ${this.lockPath}`);
			throw error;
		}
		try {
			await lock.writeFile(`${process.pid}\n`);
			if (this.action === 'create') await this.create();
			else await this.remove();
		} finally {
			await lock.close();
			await unlink(this.lockPath).catch((error) => {
				if (error.code !== 'ENOENT') throw error;
			});
		}
	}
}

new FixtureManager().run().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
