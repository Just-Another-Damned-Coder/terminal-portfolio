import { test, expect, type Page } from '@playwright/test';

async function runTerminalCommand(page: Page, command: string) {
    const activePrompt = page.locator('.command[contenteditable="true"]').last();
    await expect(activePrompt).toBeVisible();
    await activePrompt.click();
    await page.keyboard.type(command);
    await page.keyboard.press('Enter');
}

test('blog archive loads no terminal tree and lazy-loads Pagefind only on search', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (req) => requests.push(new URL(req.url()).pathname));

    await page.goto('/blogs/', { waitUntil: 'networkidle' });

    expect(requests.some((p) => p === '/filesystem.json' || p.startsWith('/terminal/'))).toBe(false);
    expect(requests.some((p) => p.startsWith('/pagefind/'))).toBe(false);

    // Determine a search term unique to the oldest post (from env or last page).
    let searchTerm = process.env.TEST_SEARCH_TERM;
    let expectedTitle: string | undefined;

    if (!searchTerm) {
        const nextLink = page.locator('nav.pagination a', { hasText: /Next/i });
        if ((await nextLink.count()) > 0) {
            let nextHref = await nextLink.getAttribute('href');
            while (nextHref) {
                await page.goto(nextHref, { waitUntil: 'networkidle' });
                const further = page.locator('nav.pagination a', { hasText: /Next/i });
                nextHref = (await further.count()) > 0 ? await further.getAttribute('href') : null;
            }
            const oldestLink = page.locator('article.post h2 a').last();
            expectedTitle = (await oldestLink.innerText()).trim();
            searchTerm = expectedTitle.split(/\s+/).find((w) => w.length >= 4) || expectedTitle;
            await page.goto('/blogs/', { waitUntil: 'networkidle' });
            requests.length = 0;
        } else {
            const oldestLink = page.locator('article.post h2 a').last();
            expectedTitle = (await oldestLink.innerText()).trim();
            searchTerm = expectedTitle.split(/\s+/).find((w) => w.length >= 4) || expectedTitle;
        }
    }

    const searchInput = page.locator('input.search-bar');
    await searchInput.fill(searchTerm);

    await expect(page.locator('article.post').first()).toBeVisible();
    if (expectedTitle) {
        await expect(page.locator('.posts-list')).toContainText(expectedTitle);
    }

    // Pagefind assets must have loaded on demand after typing.
    expect(requests.some((p) => p.startsWith('/pagefind/'))).toBe(true);
    expect(requests.some((p) => p === '/filesystem.json' || p.startsWith('/terminal/'))).toBe(false);
});

test('handles rapid search inputs without stale overwrites and clears on Escape', async ({ page }) => {
    await page.goto('/blogs/', { waitUntil: 'networkidle' });
    const initialTitles = await page.locator('article.post h2 a').allInnerTexts();
    expect(initialTitles.length).toBeGreaterThan(0);

    const searchInput = page.locator('input.search-bar');
    const queryA = process.env.TEST_RAPID_QUERY_A || initialTitles[0].split(/\s+/)[0];
    const queryB = 'zzznomatchtoken99999';

    // Rapidly enter query A followed immediately by query B.
    await searchInput.click();
    await searchInput.fill(queryA);
    await searchInput.fill(queryB);

    await expect(page.locator('.empty', { hasText: /No posts found/i })).toBeVisible();
    await expect(page.locator('article.post')).toHaveCount(0);

    // Wait past debounce window to ensure stale query A never overwrites query B.
    await page.waitForTimeout(450);
    await expect(page.locator('.empty', { hasText: /No posts found/i })).toBeVisible();

    // Escape should clear search, restore page 1 archive list, and keep input usable.
    await searchInput.press('Escape');
    await expect(searchInput).toHaveValue('');
    await expect(page.locator('article.post')).toHaveCount(initialTitles.length);
    await expect(searchInput).toBeFocused();
});

test('navigates terminal commands and recovers cleanly after failed directory fetch', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('.prompt-string').first()).toBeVisible();

    await page.goto('/terminal/', { waitUntil: 'networkidle' });
    await expect(page.locator('.prompt-string').first()).toBeVisible();

    await runTerminalCommand(page, 'ls');
    await expect(page.locator('body')).toContainText(/blogs/i);

    // Compare the pwd span (second child) to avoid flakiness from animated ghost text in .command.
    const pwdLocator = page.locator('.prompt-string').last().locator('span').nth(1);
    const initialPwd = (await pwdLocator.innerText()).trim();

    // Simulate a transient 500 error for directory requests.
    let failCount = 0;
    const failRoute = async (route: any) => {
        failCount += 1;
        await route.fulfill({ status: 500, body: 'Simulated directory failure' });
    };
    await page.route('**/terminal/**', failRoute);

    await runTerminalCommand(page, 'cd blogs');
    await expect(page.locator('body')).toContainText(/could not load|failed|error|500/i);
    expect(failCount).toBeGreaterThan(0);

    // Prompt pwd must be preserved after failed cd.
    await expect(pwdLocator).toHaveText(initialPwd);

    // Remove the failure intercept and verify retrying succeeds once.
    await page.unroute('**/terminal/**', failRoute);
    await runTerminalCommand(page, 'cd blogs');
    await expect(page.locator('.prompt-string').last().locator('span').nth(1)).toContainText('~/home/blogs');
});

test('supports navigation across terminal, portfolio, and blogs with browser history', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('.prompt-string').first()).toBeVisible();

    await page.goto('/portfolio/', { waitUntil: 'networkidle' });
    expect(new URL(page.url()).pathname).toMatch(/^\/portfolio\/?$/);

    await page.goto('/blogs/', { waitUntil: 'networkidle' });
    await expect(page.locator('h1.page-title')).toHaveText(/Blog/i);

    await page.goBack({ waitUntil: 'networkidle' });
    expect(new URL(page.url()).pathname).toMatch(/^\/portfolio\/?$/);

    await page.goBack({ waitUntil: 'networkidle' });
    expect(new URL(page.url()).pathname).toBe('/');

    await page.goForward({ waitUntil: 'networkidle' });
    expect(new URL(page.url()).pathname).toMatch(/^\/portfolio\/?$/);

    await page.goForward({ waitUntil: 'networkidle' });
    expect(new URL(page.url()).pathname).toMatch(/^\/blogs\/?$/);
});
