# Testing, Benchmarking, and Deployment

## Automated Verification

### Node Test Suite

```sh
npm run test:blog
```

Runs `node --test tests/blog/*.test.mjs` against isolated temp directories (never modifying `static/blogs/`):

- `metadata.test.mjs` — Deterministic ordering (UTC date desc, slug asc), draft exclusion, invalid dates, duplicate slugs, missing descriptions.
- `validation.test.mjs` — Duplicate English slug, malformed/impossible dates, reserved slug `page`, and symlink rejection preserving the active release.
- `generate.test.mjs` — Public allow-listing, relative asset rewriting with spaces/encoding, draft exclusion, and failure isolation.
- `cache.test.mjs` — Cold vs warm equivalence, same-size edit with restored timestamps, `BLOG_TEMPLATE_VERSION` invalidation, missing entry recovery, corrupt manifest recovery, rename/deletion cleanup, and attachment change invalidation.
- `feeds.test.mjs` — Sitemap sharding at `49,999` / `50,000` / `50,001` total URLs, byte cap including XML wrapper bytes, XML escaping, and RSS 50-item cap / empty feed.
- `fixtures.test.mjs` — Create/remove cycle leaving real posts byte-identical, existing dir refusal, modified file refusal, symlink marker refusal, interrupted creation (truncated file & missing marker), lock refusal, and unexpected file survival.
- `release.test.mjs` — `--fail-before-activate` preservation, stale/draft purge on retry, and `build.mjs --rollback`.

### Playwright E2E Suite

```sh
npm run test:e2e
```

Configured in [tests/blog/playwright.config.ts](../tests/blog/playwright.config.ts) with a local static server ([tests/blog/server.mjs](../tests/blog/server.mjs)) that mirrors `.htaccess`:

- Serves directory `index.html` with trailing slashes (301 redirect from bare directory paths).
- Returns real HTTP `404` for missing `/blogs/*` paths and missing asset files.
- Falls back non-`/blogs` SPA routes (e.g., `/`, `/portfolio/`) to `200.html`.

Tests cover:

- `archive.spec.ts` (JavaScript disabled): archive pagination, canonical/OG URLs, oldest article HTML & word count, HTTP 404s for missing slug/page/draft, and rich article rendering (Shiki, KaTeX, `/blog-assets/` image, Mermaid container).
- `interactions.spec.ts` (JavaScript enabled): no terminal/filesystem requests on `/blogs/`, lazy Pagefind loading reaching page 2 posts, rapid search race protection, `Escape` clearing + focus restore, terminal `ls`/`cd` + HTTP 500 error recovery keeping `pwd`, and back/forward navigation across `/`, `/portfolio/`, and `/blogs/`.

Override the served directory with `TEST_BUILD_DIR=/path/to/build`.

### Type Check

```sh
npm run check
```

## Benchmarking

Run isolated, disposable scale benchmarks without touching `static/blogs/`:

```sh
node scripts/blog/benchmark.mjs --sizes=1000,10000 --full-build-max=1000
```

Flags:

- `--sizes=1000,10000` — Comma-separated synthetic corpus sizes.
- `--full-build-max=1000` — Largest corpus for which to run full `vite build` + prerender in addition to `generate.mjs`.
- `--include-100k-prepare` — Appends a 100k preparation-only run.

Recorded baseline (Node `v26.15.0`, Linux x64, 16 CPUs, 15 GiB RAM):

| Corpus | Operation | Time | Cache | Output |
| --- | --- | ---: | --- | --- |
| 12 real posts | Full clean build (after opt) | 33.4s (`generate` 0.18s, `vite` 33.2s) | 12 hits / 0 misses | **563 files / 38 dirs (601 inodes, 16.6 MB)** |
| 1,000 | Prepare cold `--no-cache` (after opt) | 492 ms | disabled | **3,785 files (2.32 MB)** |
| 1,000 | Prepare 1-post edit (after opt) | 511 ms | 999 / 1 | **3,785 files (2.32 MB)** |
| 1,000 | Full build cold / warm / 1-post edit (after opt) | **31.1s / 32.3s / 35.1s** | disabled / warm / 999-1 | **4,329 files (24.4 MB)** |
| 1,000 | Full build cold / warm / 1-post edit (before opt) | 63.6s / 59.8s / 53.6s | disabled / warm / 999-1 | 12,358 files (34.8 MB) |
| 10,000 | Prepare cold `--no-cache` (before opt) | 3.18s | disabled | 42,652 files (18.0 MB) |
| 10,000 | Prepare 1-post edit (before opt) | 3.63s | 9,999 / 1 | 42,652 files |

## Hostinger Deployment & Inode Optimization

Hostinger runs **LiteSpeed Web Server**, which compresses HTML/CSS/JS/JSON/XML automatically with Gzip and Brotli, and enforces **inode limits** (every file **and** folder counts as 1 inode).

Optimizations applied in this repository:

1. **`precompress: false`** in [svelte.config.ts](../svelte.config.ts) — Removes duplicate `.gz` and `.br` files (~66% fewer files) and cuts 1k-post build time in half.
2. **Pagefind `--max-fragments 500`** in `BlogConfig.PAGEFIND_MAX_FRAGMENTS` — Bundles per-page search fragments into at most 500 shared files per language (saves ~99,500 files at 100k posts).
3. **Conditional terminal lookup buckets** — `lookup-*.json` files are only generated when a directory exceeds 100 entries (`pages > 1`); smaller directories resolve directly from `1.json`.

Measured impact:

| Corpus / Metric | Before | After | Change |
| --- | ---: | ---: | ---: |
| 12-post `build/` files | 1,651 | **563** | **-65.9%** |
| 12-post `build/` size | 22.3 MB | **16.6 MB** | **-25.5%** |
| 12-post `terminal/*` files | 162 | **14** | **-91.4%** |
| 12-post `_app/*` files | 1,304 | **476** | **-63.5%** |
| 1,000-post `build/` files | 12,358 | **4,329** | **-65.0%** |
| 1,000-post `build/` size | 34.8 MB | **24.4 MB** | **-30.1%** |
| 1,000-post cold full build | 63.6s | **31.1s** | **-51.1%** |

### Scaling Further on Hostinger (50k–100k+ Posts)

Check your exact inode limit in **Hostinger Dashboard → Manage site → Hosting plan → Resources Usage → Inodes usage** and leave 2× headroom if staging a backup alongside the live site.

If you ever grow past ~20k–50k posts on a shared Hostinger plan:

- Replace SvelteKit's `load()`-generated `__data.json` and duplicate `blog-content/<slug>.md` with a standalone static HTML emitter writing flat `blogs/<slug>.html` (eliminating per-post directories → ~101k total inodes at 100k posts), **or**
- Serve `/blogs/<slug>/` from a single `posts.sqlite` database (with `FTS5` search) through a lightweight PHP router on Hostinger (~500 total inodes, instant single-file updates, full SEO HTML, real HTTP 404s).
