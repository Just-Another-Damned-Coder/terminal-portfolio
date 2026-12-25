import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, defineConfig } from '@playwright/test';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(currentDir, '../..');
const port = Number(process.env.TEST_PORT || 4173);
const baseURL = `http://127.0.0.1:${port}`;
const serveDir = path.resolve(process.env.TEST_BUILD_DIR || path.join(projectRoot, 'build'));

function detectChromiumExecutable(): string | undefined {
    try {
        const defaultPath = chromium.executablePath();
        if (defaultPath && existsSync(defaultPath)) return defaultPath;
    } catch {
        // Fall through to cached binary lookup.
    }

    const pinned = '/home/moris/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome';
    if (existsSync(pinned)) return pinned;

    const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
    if (existsSync(cacheDir)) {
        const dirs = readdirSync(cacheDir)
            .filter((name) => name.startsWith('chromium-'))
            .sort()
            .reverse();
        for (const dir of dirs) {
            const chromeDir = path.join(cacheDir, dir);
            for (const sub of readdirSync(chromeDir)) {
                if (!sub.startsWith('chrome-linux')) continue;
                const candidate = path.join(chromeDir, sub, 'chrome');
                if (existsSync(candidate)) return candidate;
            }
        }
    }
    return undefined;
}

const executablePath = detectChromiumExecutable();

export default defineConfig({
    testDir: currentDir,
    testMatch: '*.spec.ts',
    timeout: 30_000,
    expect: {
        timeout: 10_000
    },
    fullyParallel: false,
    workers: 1,
    retries: 0,
    reporter: [['list']],
    use: {
        baseURL,
        headless: true,
        launchOptions: executablePath ? { executablePath } : undefined,
        trace: 'retain-on-failure'
    },
    webServer: {
        command: `${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(currentDir, 'server.mjs'))}`,
        url: `${baseURL}/`,
        reuseExistingServer: !process.env.CI,
        timeout: 30_000,
        env: {
            ...process.env,
            SERVE_DIR: serveDir,
            PORT: String(port)
        }
    }
});
