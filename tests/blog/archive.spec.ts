import { test, expect } from '@playwright/test';

const SITE_ORIGIN = 'https://morisjohnson.in';

test.use({ javaScriptEnabled: false });

test('serves paginated blog archive and article HTML with JavaScript disabled', async ({ page, request }) => {
    const firstPageResponse = await page.goto('/blogs/', { waitUntil: 'domcontentloaded' });
    expect(firstPageResponse?.status()).toBe(200);

    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${SITE_ORIGIN}/blogs/`);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', `${SITE_ORIGIN}/blogs/`);
    await expect(page.locator('body')).not.toContainText('PRIVATE-DRAFT-MARKER');

    const firstPageLinks = page.locator('article.post h2 a');
    const firstPageCount = await firstPageLinks.count();
    expect(firstPageCount).toBeGreaterThan(0);
    expect(firstPageCount).toBeLessThanOrEqual(30);

    const nextLink = page.locator('nav.pagination a', { hasText: /Next/i });
    let lastPageCount = firstPageCount;
    if ((await nextLink.count()) > 0) {
        expect(firstPageCount).toBe(30);
        await expect(nextLink).toHaveAttribute('href', '/blogs/page/2/');

        const page2Response = await page.goto('/blogs/page/2/', { waitUntil: 'domcontentloaded' });
        expect(page2Response?.status()).toBe(200);
        await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${SITE_ORIGIN}/blogs/page/2/`);
        await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', `${SITE_ORIGIN}/blogs/page/2/`);

        const prevLink = page.locator('nav.pagination a', { hasText: /Previous/i });
        await expect(prevLink).toHaveAttribute('href', '/blogs/');

        // Walk forward if there are more than 2 pages so we reach the oldest post.
        let currentPage = 2;
        while ((await page.locator('nav.pagination a', { hasText: /Next/i }).count()) > 0) {
            currentPage += 1;
            const nextHref = await page.locator('nav.pagination a', { hasText: /Next/i }).getAttribute('href');
            expect(nextHref).toBeTruthy();
            const res = await page.goto(nextHref!, { waitUntil: 'domcontentloaded' });
            expect(res?.status()).toBe(200);
            await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${SITE_ORIGIN}/blogs/page/${currentPage}/`);
        }

        lastPageCount = await page.locator('article.post h2 a').count();
        expect(lastPageCount).toBeGreaterThan(0);
        expect(lastPageCount).toBeLessThanOrEqual(30);
    }

    // Navigate directly into the oldest post listed on the last page.
    const oldestLink = page.locator('article.post h2 a').last();
    const oldestHref = await oldestLink.getAttribute('href');
    const oldestTitle = (await oldestLink.innerText()).trim();
    expect(oldestHref).toBeTruthy();
    const normalizedSlug = oldestHref!.split('/').filter(Boolean).at(-1);
    expect(normalizedSlug).toBeTruthy();

    const articleResponse = await page.goto(`/blogs/${normalizedSlug}/`, { waitUntil: 'domcontentloaded' });
    expect(articleResponse?.status()).toBe(200);

    await expect(page.locator('article header h1')).toContainText(oldestTitle);
    const bodyText = await page.locator('.markdown-body').innerText();
    expect(bodyText.trim().length).toBeGreaterThan(0);
    await expect(page.locator('.metadata')).toContainText(/\d+\s+words/);

    const expectedCanonical = `${SITE_ORIGIN}/blogs/${normalizedSlug}/`;
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', expectedCanonical);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', expectedCanonical);
    await expect(page.locator('body')).not.toContainText('PRIVATE-DRAFT-MARKER');

    // Missing slugs, out-of-range archive pages, and private drafts must return HTTP 404.
    for (const missingPath of ['/blogs/does-not-exist-xyz/', '/blogs/page/999/', '/blogs/private-draft/']) {
        const res = await request.get(missingPath);
        expect(res.status(), `Expected HTTP 404 for ${missingPath}`).toBe(404);
    }
});

test('renders rich article features (code, math, image, mermaid) without JavaScript', async ({ page }) => {
    let richSlug = process.env.TEST_RICH_SLUG;

    if (!richSlug) {
        // Auto-detect a rich post in the served build if one exists.
        await page.goto('/blogs/', { waitUntil: 'domcontentloaded' });
        const hrefs = await page.locator('article.post h2 a').evaluateAll((els) =>
            els.map((el) => el.getAttribute('href') || '')
        );
        for (const href of hrefs) {
            const slug = href.split('/').filter(Boolean).at(-1);
            if (!slug) continue;
            if (/rich|mermaid|katex|math/i.test(slug)) {
                richSlug = slug;
                break;
            }
        }
    }

    test.skip(!richSlug, 'No rich test post specified via TEST_RICH_SLUG or detected in build');

    const response = await page.goto(`/blogs/${richSlug}/`, { waitUntil: 'domcontentloaded' });
    expect(response?.status()).toBe(200);

    // Syntax-highlighted code block (Shiki outputs pre.shiki or pre > code with span styles).
    const codeBlock = page.locator('.markdown-body pre code');
    await expect(codeBlock.first()).toBeVisible();
    const highlightedSpans = await page.locator('.markdown-body pre code span').count();
    expect(highlightedSpans).toBeGreaterThan(0);

    // KaTeX math markup rendered at build time.
    await expect(page.locator('.markdown-body .katex').first()).toBeVisible();

    // Local attachment rewritten to /blog-assets/...
    const assetImg = page.locator('.markdown-body img[src^="/blog-assets/"]').first();
    await expect(assetImg).toBeVisible();

    // Mermaid container present in initial HTML without JS execution.
    const mermaidNode = page.locator('.markdown-body .mermaid-diagram, .markdown-body .mermaid, .markdown-body pre code.language-mermaid, .markdown-body [data-mermaid]');
    expect(await mermaidNode.count()).toBeGreaterThan(0);
});
