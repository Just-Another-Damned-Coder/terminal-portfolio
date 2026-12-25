import { mkdtemp, mkdir, writeFile, readFile, readdir, stat, rm, utimes } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const sizesArg = args.find((a) => a.startsWith('--sizes='))?.slice(8) || '1000,10000';
const sizes = sizesArg.split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
const runFullBuildMax = Number(args.find((a) => a.startsWith('--full-build-max='))?.slice(17) ?? 1000);
const include100kPrepare = args.includes('--include-100k-prepare');

function postContent(i, bodyExtra = '', dateOverride) {
    const id = String(i).padStart(6, '0');
    const day = (i % 28) + 1;
    const month = (Math.floor(i / 28) % 12) + 1;
    const year = 2020 + (Math.floor(i / 336) % 6);
    const date = dateOverride ?? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const tag = i % 10 === 0 ? 'rare-topic' : 'benchmark';
    return `---
title: "Benchmark Post ${id}"
date: ${date}
author: "Benchmark Runner"
tags: [synthetic, ${tag}]
draft: false
description: "Synthetic benchmark article ${id} measuring static build and cache performance."
slug: bench-${id}
---

# Benchmark Post ${id}

This is synthetic body content for article ${id}. It includes repeatable prose for search indexing and archive pagination checks.${bodyExtra}
`;
}

async function dirStats(dir) {
    let files = 0;
    let bytes = 0;
    async function visit(current) {
        let entries;
        try {
            entries = await readdir(current, { withFileTypes: true });
        } catch (err) {
            if (err.code === 'ENOENT') return;
            throw err;
        }
        for (const entry of entries) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                await visit(full);
            } else if (entry.isFile()) {
                files += 1;
                bytes += (await stat(full)).size;
            }
        }
    }
    await visit(dir);
    return { files, bytes };
}

function runTimed(cmd, cmdArgs, env) {
    const start = process.hrtime.bigint();
    const res = spawnSync(cmd, cmdArgs, {
        cwd: projectRoot,
        env: { ...process.env, ...env },
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024
    });
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    if (res.status !== 0) {
        throw new Error(`Command failed (${res.status}): ${cmd} ${cmdArgs.join(' ')}\n${res.stderr}`);
    }
    return { elapsedMs, stdout: res.stdout, stderr: res.stderr };
}

async function createCorpus(sourceDir, count) {
    await mkdir(sourceDir, { recursive: true });
    for (let i = 0; i < count; i++) {
        const bucket = path.join(sourceDir, String(Math.floor(i / 1000)).padStart(3, '0'));
        if (i % 1000 === 0) await mkdir(bucket, { recursive: true });
        await writeFile(path.join(bucket, `post-${String(i).padStart(6, '0')}.md`), postContent(i));
    }
}

async function benchmarkSize(count, { doFullBuild }) {
    const temp = await mkdtemp(path.join(os.tmpdir(), `blog-bench-${count}-`));
    try {
        const staticDir = path.join(temp, 'static');
        const sourceDir = path.join(staticDir, 'blogs');
        const generatedDir = path.join(temp, 'generated');
        const cacheDir = path.join(generatedDir, 'cache');
        const buildDir = path.join(temp, 'build');
        await mkdir(staticDir, { recursive: true });
        await writeFile(path.join(staticDir, 'home.json'), JSON.stringify({ '~/home': { blogs: { type: 'directory' } } }));

        const createStart = performance.now();
        await createCorpus(sourceDir, count);
        const createMs = Math.round(performance.now() - createStart);

        const env = {
            BLOG_STATIC_DIR: staticDir,
            BLOG_SOURCE_DIR: sourceDir,
            BLOG_GENERATED_DIR: generatedDir,
            BLOG_CACHE_DIR: cacheDir,
            BLOG_BUILD_DIR: buildDir
        };

        const readRelease = async () =>
            JSON.parse(await readFile(path.join(generatedDir, 'current/private/release.json'), 'utf8'));

        // 1. Cold generate (uncached)
        const genCold = runTimed(process.execPath, ['scripts/blog/generate.mjs', '--no-cache'], env);
        const coldInfo = await readRelease();

        // 2. Warm generate (no changes)
        const genWarm = runTimed(process.execPath, ['scripts/blog/generate.mjs'], env);
        const warmInfo = await readRelease();

        // 3. One-post same-size edit with restored mtime
        const editTarget = path.join(sourceDir, '000', 'post-000005.md');
        const beforeStat = await stat(editTarget);
        const beforeText = await readFile(editTarget, 'utf8');
        await writeFile(editTarget, beforeText.replace('repeatable prose', 'MODIFIED--PROSE!'));
        await utimes(editTarget, beforeStat.atime, beforeStat.mtime);
        const genEdit = runTimed(process.execPath, ['scripts/blog/generate.mjs'], env);
        const editInfo = await readRelease();

        // 4. One-post insertion (newest date, shifts archive pages)
        const insertTarget = path.join(sourceDir, '000', 'post-999999.md');
        await writeFile(insertTarget, postContent(999999, ' Newly inserted newest post.', '2026-12-01'));
        const genInsert = runTimed(process.execPath, ['scripts/blog/generate.mjs'], env);
        const insertInfo = await readRelease();

        // 5. One-post deletion
        await rm(insertTarget);
        const genDelete = runTimed(process.execPath, ['scripts/blog/generate.mjs'], env);
        const deleteInfo = await readRelease();

        const currentStats = await dirStats(path.join(generatedDir, 'current'));

        const row = {
            corpus: count,
            createMs,
            prepare: {
                coldUncachedMs: Math.round(genCold.elapsedMs),
                coldTimings: coldInfo.timings,
                warmNoChangeMs: Math.round(genWarm.elapsedMs),
                warmCache: warmInfo.cache,
                warmTimings: warmInfo.timings,
                onePostEditMs: Math.round(genEdit.elapsedMs),
                editCache: editInfo.cache,
                editTimings: editInfo.timings,
                onePostInsertMs: Math.round(genInsert.elapsedMs),
                insertCache: insertInfo.cache,
                onePostDeleteMs: Math.round(genDelete.elapsedMs),
                deleteCache: deleteInfo.cache
            },
            generatedOutput: currentStats
        };

        if (doFullBuild) {
            await rm(cacheDir, { recursive: true, force: true });
            const fullCold = runTimed(process.execPath, ['scripts/blog/build.mjs', '--no-cache'], env);
            const fullColdInfo = JSON.parse(await readFile(path.join(generatedDir, 'last-build.json'), 'utf8'));
            const fullWarm = runTimed(process.execPath, ['scripts/blog/build.mjs'], env);
            const fullWarmInfo = JSON.parse(await readFile(path.join(generatedDir, 'last-build.json'), 'utf8'));
            // Measure one-post update end-to-end (preparation + SvelteKit prerender)
            const currentText = await readFile(editTarget, 'utf8');
            await writeFile(editTarget, currentText.replace('MODIFIED--PROSE!', 'UPDATED---PROSE!'));
            const fullEdit = runTimed(process.execPath, ['scripts/blog/build.mjs'], env);
            const fullEditInfo = JSON.parse(await readFile(path.join(generatedDir, 'last-build.json'), 'utf8'));
            const buildStats = await dirStats(buildDir);
            row.fullBuild = {
                coldMs: Math.round(fullCold.elapsedMs),
                coldPhases: fullColdInfo,
                warmMs: Math.round(fullWarm.elapsedMs),
                warmPhases: fullWarmInfo,
                onePostEditMs: Math.round(fullEdit.elapsedMs),
                editPhases: fullEditInfo,
                output: buildStats
            };
        }

        return row;
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
}

async function main() {
    const targetSizes = include100kPrepare && !sizes.includes(100000) ? [...sizes, 100000] : sizes;
    const results = {
        machine: {
            node: process.version,
            platform: process.platform,
            arch: process.arch,
            cpus: os.cpus().length,
            totalMemGiB: Number((os.totalmem() / 1024 ** 3).toFixed(2))
        },
        runs: []
    };
    for (const count of targetSizes) {
        console.error(`Benchmarking corpus size ${count}...`);
        const row = await benchmarkSize(count, { doFullBuild: count <= runFullBuildMax });
        results.runs.push(row);
    }
    console.log(JSON.stringify(results, null, 2));
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
