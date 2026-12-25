import { mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { BlogConfig } from './config.mjs';

/** Coordinates locked staging builds, atomic local activation, and rollback. */
export class BlogBuilder {
	constructor(config = new BlogConfig()) {
		this.config = config;
		this.stamp = `${Date.now()}-${process.pid}`;
		this.releaseName = `build-${this.stamp}`;
		this.staging = path.join(config.generatedRoot, this.releaseName);
		this.backup = path.join(config.generatedRoot, `${this.releaseName}-previous`);
	}

	async exists(filename) {
		try {
			await stat(filename);
			return true;
		} catch (error) {
			if (error.code === 'ENOENT') return false;
			throw error;
		}
	}

	async findMissingArtifact(dir) {
		for (const required of BlogConfig.REQUIRED_ARTIFACTS) {
			if (!(await this.exists(path.join(dir, required)))) return required;
		}
		return null;
	}

	async findLatestValidBackup() {
		const entries = await readdir(this.config.generatedRoot, { withFileTypes: true });
		const candidates = entries
			.filter((entry) => entry.isDirectory())
			.map((entry) => {
				const match = /^build-(\d+)-(\d+)-previous$/.exec(entry.name);
				return match ? { name: entry.name, ts: BigInt(match[1]), pid: BigInt(match[2]) } : null;
			})
			.filter(Boolean)
			.sort((a, b) => (a.ts !== b.ts ? (a.ts > b.ts ? -1 : 1) : a.pid > b.pid ? -1 : a.pid < b.pid ? 1 : 0));

		for (const candidate of candidates) {
			const candidatePath = path.join(this.config.generatedRoot, candidate.name);
			if ((await this.findMissingArtifact(candidatePath)) === null) return candidatePath;
		}
		return null;
	}

	exec(command, args, env = process.env) {
		const result = spawnSync(command, args, { cwd: this.config.projectRoot, env, stdio: 'inherit' });
		if (result.error) throw result.error;
		if (result.status !== 0) throw new Error(`${command} failed with status ${result.status ?? result.signal}`);
	}

	async rollback() {
		const latestBackup = await this.findLatestValidBackup();
		if (!latestBackup) {
			throw new Error(`No valid backup build found in ${this.config.generatedRoot} containing ${BlogConfig.REQUIRED_ARTIFACTS.join(', ')}.`);
		}
		const rolledBackPath = path.join(this.config.generatedRoot, `build-${this.stamp}-rolled-back`);
		const hadCurrent = await this.exists(this.config.buildDirectory);
		if (hadCurrent) await rename(this.config.buildDirectory, rolledBackPath);
		try {
			await rename(latestBackup, this.config.buildDirectory);
		} catch (error) {
			if (hadCurrent) await rename(rolledBackPath, this.config.buildDirectory);
			throw error;
		}
		console.log(`Rolled back build to ${latestBackup}${hadCurrent ? `; previous current build moved to ${rolledBackPath}` : ''}`);
	}

	async build() {
		const totalStart = performance.now();
		const generateArgs = ['scripts/blog/generate.mjs'];
		if (this.config.includeFixtures) generateArgs.push('--include-fixtures');
		if (this.config.noCache) generateArgs.push('--no-cache');

		const generateStart = performance.now();
		this.exec(process.execPath, generateArgs, {
			...process.env,
			BLOG_GENERATED_DIR: this.config.generatedRoot
		});
		const generateMs = BlogConfig.roundMs(performance.now() - generateStart);

		const releaseDirectory = await realpath(path.join(this.config.generatedRoot, 'current'));
		const releaseInfo = JSON.parse(await readFile(path.join(releaseDirectory, 'private/release.json'), 'utf8'));
		if (releaseInfo.includeFixtures !== this.config.includeFixtures) {
			throw new Error('Generated release changed during build preparation. Retry the build.');
		}

		const viteStart = performance.now();
		this.exec(process.execPath, [this.config.viteBin, 'build'], {
			...process.env,
			BLOG_OUTPUT_DIR: this.staging,
			BLOG_RELEASE_DIR: releaseDirectory,
			BLOG_GENERATED_DIR: this.config.generatedRoot
		});
		const viteBuildMs = BlogConfig.roundMs(performance.now() - viteStart);

		const missing = await this.findMissingArtifact(this.staging);
		if (missing) throw new Error(`Missing built artifact: ${missing}`);

		if (this.config.failBeforeActivate) {
			await rm(this.staging, { recursive: true, force: true });
			throw new Error('Simulated failure before activating build (--fail-before-activate).');
		}

		await mkdir(path.dirname(this.config.buildDirectory), { recursive: true });
		const hadPrevious = await this.exists(this.config.buildDirectory);
		if (hadPrevious) await rename(this.config.buildDirectory, this.backup);
		try {
			await rename(this.staging, this.config.buildDirectory);
		} catch (error) {
			if (hadPrevious) await rename(this.backup, this.config.buildDirectory);
			throw error;
		}

		const totalMs = BlogConfig.roundMs(performance.now() - totalStart);
		await writeFile(
			path.join(this.config.generatedRoot, 'last-build.json'),
			JSON.stringify({
				includeFixtures: this.config.includeFixtures,
				noCache: this.config.noCache,
				releaseDirectory,
				buildDirectory: this.config.buildDirectory,
				backupDirectory: hadPrevious ? this.backup : null,
				timings: { generateMs, viteBuildMs, totalMs },
				publishedAt: new Date().toISOString()
			}, null, 2) + '\n',
			'utf8'
		);
		console.log(
			`Published local build to ${this.config.buildDirectory}${hadPrevious ? `; previous build retained at ${this.backup}` : ''} ` +
			`[generate ${generateMs}ms, vite ${viteBuildMs}ms, total ${totalMs}ms]`
		);
	}

	async run() {
		await mkdir(this.config.generatedRoot, { recursive: true });
		let lock;
		try {
			lock = await open(this.config.lockPath, 'wx');
		} catch (error) {
			if (error.code === 'EEXIST') throw new Error(`Another build is active, or a stale lock exists: ${this.config.lockPath}`);
			throw error;
		}
		try {
			await lock.writeFile(`${process.pid}\n`);
			if (this.config.rollback) await this.rollback();
			else await this.build();
		} finally {
			await lock.close();
			await rm(this.config.lockPath);
		}
	}
}

new BlogBuilder().run().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
