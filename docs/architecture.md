# Architecture Overview

`terminal-portfolio` combines an interactive terminal UI with a scalable, static-first blog pipeline built on SvelteKit 2, Svelte 5, and `@sveltejs/adapter-static`.

## Route Map

| Route | Rendering | Data Source | Purpose |
| --- | --- | --- | --- |
| `/` | Client-side (`200.html` SPA fallback) | Lazy `/terminal/<id>/*.json` | Retro terminal interface (default entry) |
| `/terminal/` | Prerendered shell | Lazy `/terminal/<id>/*.json` | Dedicated terminal route |
| `/portfolio/` | Client-side (`200.html` SPA fallback) | `/latest_posts.json` (max 9 items) | Conventional visual homepage |
| `/blogs/` | SSR + prerendered (`trailingSlash = 'always'`) | `BlogStore.archivePage(1)` | Archive page 1 (30 posts) + lazy search |
| `/blogs/page/[page]/` | SSR + prerendered | `BlogStore.archivePage(n)` | Crawlable pagination (pages 2..N) |
| `/blogs/[slug]/` | SSR + prerendered | `BlogStore.loadPost(slug)` | Full article HTML, Shiki, KaTeX, Mermaid, SEO tags |

Missing `/blogs/*` paths return real HTTP `404` responses via `.htaccess` rather than falling back to `200.html`.

## Core Pipeline Classes

All settings, paths, limits, versions, and CLI flags live in a single class: **`BlogConfig`** ([scripts/blog/config.mjs](../scripts/blog/config.mjs)).

```mermaid
flowchart LR
    Src["static/blogs/ (source Markdown + assets)"] --> Scan["PostScanner (metadata.mjs)"]
    Scan --> Gen["BlogGenerator (generate.mjs)"]
    Cache["BlogCache (cache.mjs)"] <--> Gen
    Feeds["FeedBuilder (feeds.mjs)"] --> Gen
    Gen --> Release[".blog-generated/current/"]
    Release --> Vite["BlogBuilder + Vite/SvelteKit (build.mjs)"]
    Vite --> Store["BlogStore + HTML cache (src/lib/server/blog.ts)"]
    Store --> Out["build/ (atomic swap)"]
```

| Class / File | Responsibility |
| --- | --- |
| `BlogConfig` (`scripts/blog/config.mjs`) | Single entry point for paths, pagination (`30` posts/page, `100` dir entries/page), feed caps (`50,000` URLs / `50 MiB` / `50` RSS items), `PAGEFIND_MAX_FRAGMENTS = 500`, versions, excluded static entries, required artifacts, CLI flags, `sha256()`, `directoryId()`, and `configDigest()`. |
| `PostScanner` (`scripts/blog/metadata.mjs`) | Recursively reads Markdown files once, computes SHA-256 `contentHash`, rejects symlinks, invalid dates (e.g., Feb 30), non-boolean `draft`, reserved (`page`), malformed, or duplicate slugs, skips drafts, and sorts deterministically (UTC date desc, slug asc). |
| `BlogCache` (`scripts/blog/cache.mjs`) | Persists non-public cache manifest and prepared entry payloads with atomic temp-file + `rename` writes. Treats missing/corrupt/mismatched cache entries as misses. |
| `FeedBuilder` (`scripts/blog/feeds.mjs`) | Builds XML-escaped RSS 2.0 feeds and sharded sitemaps respecting both URL and UTF-8 byte limits inclusive of XML wrapper bytes, with `<lastmod>`. |
| `BlogGenerator` (`scripts/blog/generate.mjs`) | Stages an immutable release under `.blog-generated/release-<ts>-<pid>`, copies approved public assets only (excluding raw `blogs/` and legacy generated indexes), rewrites relative links/attachments, emits sharded terminal listings, feeds, `.htaccess`, and Pagefind index, then atomically swaps `.blog-generated/current`. |
| `BlogBuilder` (`scripts/blog/build.mjs`) | Acquires `build.lock`, runs `generate.mjs` + `vite build`, validates required artifacts (`200.html`, `blogs/index.html`, `rss.xml`, `sitemap.xml`), atomically swaps `build/` while retaining the previous build for rollback, and records phase timings in `last-build.json`. |
| `BlogStore` (`src/lib/server/blog.ts`) | Server/build-time post loader used by SvelteKit `+page.server.ts` routes. Renders Markdown with `marked`, `marked-shiki` (`shiki`), `marked-katex-extension`, and Mermaid containers, caching rendered HTML under `<cacheDir>/html/`. |
| `FixtureManager` (`scripts/blog-fixtures.mjs`) | Creates/removes isolated synthetic scale fixtures in `static/blogs/__scale_fixtures__/` with lock serialization, symlink rejection, identity (`dev`/`ino`) + content verification before unlink, and non-recursive `rmdir`. |

## Terminal Filesystem Isolation

Blog pages never download the terminal filesystem or global `filesystem.json`.

- Each directory is hashed to a 16-hex ID (`BlogConfig.directoryId`) and paginated into `/terminal/<id>/1.json`, `2.json`, etc. (100 entries per page).
- Hash-bucketed lookup files (`/terminal/<id>/lookup-<2-hex>.json`) are emitted **only** for large directories (`pages > 1`, i.e., more than 100 entries).
- On the client, `readEntry()` ([src/lib/js/parser/directories.ts](../src/lib/js/parser/directories.ts)) reads `1.json` first: if `pages === 1`, it resolves the entry directly without generating extra files or 404 requests; if `pages > 1`, it fetches the single relevant `lookup-<bucket>.json`.
- Command submission in `src/lib/js/parser/terminal.ts` awaits directory fetches with a `submitting` guard and preserves `pwd` on network/HTTP failure.

## Duplicate Slug Resolution

If legacy published posts share a slug, permanent overrides live in [scripts/blog/aliases.json](../scripts/blog/aliases.json), keyed by source path relative to `static/blogs/`. Both `PostScanner` and `BlogConfig.configDigest()` incorporate `aliases.json` so changing an alias automatically invalidates affected cache entries.

## Environment Overrides

| Variable | Default | Purpose |
| --- | --- | --- |
| `BLOG_STATIC_DIR` | `./static` | Static root containing `home.json` and public assets |
| `BLOG_SOURCE_DIR` | `<static>/blogs` | Markdown blog source directory |
| `BLOG_GENERATED_DIR` | `./.blog-generated` | Staging releases, `current` symlink, lock, `last-build.json` |
| `BLOG_CACHE_DIR` | `<generated>/cache` | Non-public preparation cache (`entries/`) and HTML cache (`html/`) |
| `BLOG_BUILD_DIR` / `BLOG_OUTPUT_DIR` | `./build` | Final published local build directory |
| `BLOG_TEMPLATE_VERSION` | `1` | Bumped to force cache invalidation on template changes |
| `BLOG_SITE_URL` | `https://morisjohnson.in` | Base origin for canonical URLs, sitemap, and RSS |
