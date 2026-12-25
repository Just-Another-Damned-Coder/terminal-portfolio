# terminal-portfolio

A terminal-inspired portfolio and blog built with SvelteKit 2 and Svelte 5. Combines a retro command-line UI with a scalable, crawlable static blog pipeline, lazy whole-corpus search (Pagefind), content-hash build caching, customizable themes, Shiki syntax highlighting, KaTeX math, and Mermaid diagrams.

Visit the live site at [morisjohnson.in](https://morisjohnson.in/).

![](docs/website.gif)

## Documentation

Full architecture, search, caching, testing, and Hostinger deployment documentation lives in [`docs/`](docs/README.md):

- [Architecture Overview](docs/architecture.md)
- [Search (Pagefind)](docs/search.md)
- [Caching, Releases, and Fixtures](docs/caching-and-releases.md)
- [Testing, Benchmarking, and Deployment](docs/testing-and-deployment.md)

## Features

### Terminal Interface

- Interactive command line at `/` and `/terminal/` with history (`ArrowUp`/`ArrowDown`), typing animation, and Unix-style error codes.
- Lazy, sharded virtual filesystem (`/terminal/<id>/<page>.json`, 100 entries/page) — blog pages never fetch terminal data.
- Hash-bucketed `lookup-*.json` files are generated only for directories with more than 100 entries.

| Command | Description |
| --- | --- |
| `help` | Show available commands |
| `ls [path] [page]` | List directory entries (paginated) |
| `cd <path>` | Change directory (`..`, `~`, nested paths) |
| `whoami` / `username <name>` | Display or update current username |
| `history` | Show command history with timestamps |
| `clear` | Clear terminal output |
| `vim <file>` | Open a Markdown or `.svx` file in a modal |
| `pwd` / `echo <text>` / `date` | Standard utility commands |
| `portfolio` | Navigate to `/portfolio/` |
| `rm` | Easter egg |

### Blog Engine

- **Static, crawlable HTML:** `/blogs/`, `/blogs/page/[page]/` (30 posts/page), and `/blogs/[slug]/` are SSR-prerendered with canonical/OG tags, Shiki code highlighting, KaTeX math, Mermaid diagrams, and UTC dates.
- **Whole-corpus lazy search:** Pagefind index generated at build time (`--max-fragments 500`), loaded only when the user searches, with stale-query cancellation and `Escape` clearing/focus restore.
- **Feeds & sitemaps:** XML-escaped RSS 2.0 (capped at 50 recent items) and sharded sitemaps bounded by both 50,000 URLs and 50 MiB inclusive of XML wrappers, with `<lastmod>`.
- **Build caching:** Two-layer caching (SHA-256 content-hash preparation cache in `BlogCache` + rendered HTML cache in `BlogStore`) avoids redundant work while never serving stale content.
- **Safe releases & rollback:** Locked staging builds, artifact checks, atomic local swaps, and `--rollback` to restore the latest valid previous build.
- **Themes:** 7 built-in color schemes configured in `src/lib/data/color_schemes.json`.

## Project Structure

```text
terminal-portfolio/
├── docs/                        # Architecture, search, caching, and deployment docs
├── scripts/
│   ├── blog/
│   │   ├── config.mjs           # BlogConfig (single source of truth for settings/constants)
│   │   ├── metadata.mjs         # PostScanner (validation, SHA-256 hashing, sorting)
│   │   ├── cache.mjs            # BlogCache (content-hash preparation cache)
│   │   ├── feeds.mjs            # FeedBuilder (sharded sitemaps & RSS 2.0)
│   │   ├── generate.mjs         # BlogGenerator (staged release + Pagefind + terminal shards)
│   │   ├── build.mjs            # BlogBuilder (locked Vite build, atomic swap, --rollback)
│   │   ├── benchmark.mjs        # Disposable 1k/10k/100k scale benchmark runner
│   │   └── aliases.json         # Explicit legacy duplicate-slug overrides
│   └── blog-fixtures.mjs        # FixtureManager (safe synthetic fixture create/remove)
├── src/
│   ├── lib/
│   │   ├── components/          # Terminal, blog, modal, portfolio, and UI components
│   │   ├── data/                # color_schemes.json, commands.json, help.json
│   │   ├── docs/                # Interactive .svx pages (about, contact)
│   │   ├── js/parser/           # Async command parser & lazy directory loader
│   │   └── server/blog.ts       # BlogStore (build/server post loader + HTML render cache)
│   └── routes/
│       ├── +page.svelte         # Terminal root (/)
│       ├── terminal/            # Dedicated terminal route
│       ├── portfolio/           # Visual homepage (/portfolio/)
│       └── blogs/               # Archive, pagination (/page/[page]/), and posts (/[slug]/)
├── static/
│   ├── blogs/                   # Source Markdown posts (never copied raw to build/)
│   └── home.json                # Base ~/home virtual filesystem
├── tests/blog/                  # Node tests (*.test.mjs) & Playwright E2E (*.spec.ts)
└── svelte.config.ts             # Adapter-static config (precompress: false for LiteSpeed)
```

## Development & Commands

```bash
npm install
npm run dev          # Prepares release (including local fixtures) and starts Vite dev server
npm run build        # Clean production build (excludes __scale_fixtures__)
npm run preview      # Preview production build
npm run check        # Run svelte-check
npm run test:blog    # Run Node automated test suite (tests/blog/*.test.mjs)
npm run test:e2e     # Run Playwright browser tests (tests/blog/playwright.config.ts)
npm run create-fs    # Regenerate .blog-generated/current (including fixtures)
```

Useful flags:

```bash
node scripts/blog/build.mjs --include-fixtures   # Include __scale_fixtures__ (never deploy)
node scripts/blog/build.mjs --no-cache           # Force uncached preparation baseline
node scripts/blog/build.mjs --rollback           # Restore latest valid previous build
node scripts/blog/benchmark.mjs --sizes=1000,10000 --full-build-max=1000
node scripts/blog-fixtures.mjs create 1000       # Create isolated synthetic fixtures
node scripts/blog-fixtures.mjs remove            # Safely verify and remove fixtures
```

## Blog Authoring

Create a `.md` file inside `static/blogs/` with frontmatter:

```yaml
---
title: 'Your Post Title'
date: 2025-10-05
author: 'Your Name'
tags: [tag1, tag2]
draft: false
description: 'Brief description'
slug: your-post-slug
---
```

- Drafts (`draft: true`) are excluded from public assets, HTML, feeds, sitemaps, and search.
- Slugs must match `^[a-z0-9]+(?:-[a-z0-9]+)*$`, cannot be `page`, and must be unique (or mapped in `scripts/blog/aliases.json`).
- Relative image and `.md` links are validated and rewritten to `/blog-assets/...` and `/blogs/<slug>/`.
- Legacy `scripts/create-filesystem.ts` and `scripts/update-blogs.ts` have been removed; always publish via `npm run build`.

## Deployment (Hostinger / Static Hosting)

Upload the contents of `build/` (including `.htaccess`). Because Hostinger's LiteSpeed server compresses responses automatically with Gzip/Brotli, `precompress` is disabled in `svelte.config.ts` and Pagefind uses `--max-fragments 500` to keep inode usage low. See [docs/testing-and-deployment.md](docs/testing-and-deployment.md) for inode math, `.htaccess` 404 behavior, and scaling options beyond 50k posts.

## Browser Support

Modern browsers (latest 2 versions of Chrome, Firefox, Safari, Edge).

## License

MIT — see [LICENSE](LICENSE) for details.
