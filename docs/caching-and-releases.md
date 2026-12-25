# Caching, Releases, and Fixtures

## Two-Layer Build Cache

Caching speeds up repeated preparation and avoids re-running expensive Shiki/KaTeX/Marked rendering for unchanged posts, while guaranteeing stale content is never served.

### 1. Preparation Cache (`BlogCache` in `scripts/blog/cache.mjs`)

- Stored outside public output at `<BLOG_CACHE_DIR>/manifest.json` and `<BLOG_CACHE_DIR>/entries/<sha256(sourcePath)>.json`.
- Keyed by:
  - `CACHE_VERSION`
  - `configDigest` (SHA-256 of `cacheVersion`, `generatorVersion`, `templateVersion`, `aliases`, `pageSize`, `directoryPageSize`, `siteUrl`)
  - `contentHash` (SHA-256 of the raw Markdown file — `mtime` and `size` are **not** trusted, so same-size edits with restored timestamps always invalidate)
  - `referencedLinks` (each relative `.md` target must still exist and resolve to the exact same slug)
  - `referencedAssets` (each referenced image/attachment must still exist and match its recorded SHA-256)
- Missing, unreadable, version-mismatched, or corrupt cache manifests/entries are treated as cache misses and rebuilt cleanly.
- Orphaned entry files from deleted or renamed posts are removed during `save()`.
- Pass `--no-cache` to bypass reading the cache for a clean baseline run.

### 2. HTML Render Cache (`BlogStore` in `src/lib/server/blog.ts`)

- Stored at `<BLOG_CACHE_DIR>/html/<sha256>.json`.
- Keyed by SHA-256 of `{ ...BlogConfig.RENDERER_CONFIG, markdown }`.
- Unchanged post bodies reuse pre-rendered HTML (including Shiki highlighting, KaTeX math, and Mermaid blocks) across SvelteKit builds.
- Writes are atomic (temp file + rename) and fail gracefully on read-only cache directories.

> **Important:** SvelteKit's standard `vite build` prerender step still runs across all routes when emitting static HTML. The caches eliminate repeated link rewriting, asset hashing, and Markdown/Shiki/KaTeX rendering for unchanged posts.

## Atomic Staged Releases & Rollback

1. `BlogGenerator` writes every run to a fresh `.blog-generated/release-<ts>-<pid>/` directory and swaps the `.blog-generated/current` symlink atomically via `symlink` + `rename`.
2. `BlogBuilder` acquires `.blog-generated/build.lock` (exclusive `wx`), builds into `.blog-generated/build-<ts>-<pid>/`, checks required artifacts (`200.html`, `blogs/index.html`, `rss.xml`, `sitemap.xml`), moves the previous `build/` to `build-<ts>-<pid>-previous`, and renames staging into `build/`.
3. If activation fails (or `--fail-before-activate` is passed for testing), the staging directory is deleted and the previous `current` release / `build/` directory remains intact.
4. To roll back to the latest valid backup build:
   ```sh
   node scripts/blog/build.mjs --rollback
   ```
5. Build metadata and phase timings are recorded in `.blog-generated/last-build.json`.

### Legacy Scripts Removed

The old `scripts/create-filesystem.ts` and `scripts/update-blogs.ts` scripts (which copied raw `static/blogs/` into `build/blogs/`, risking draft leaks and stale artifacts) have been removed. Always build with `npm run build`.

## Synthetic Fixtures Safety

Use [scripts/blog-fixtures.mjs](../scripts/blog-fixtures.mjs) to create or remove temporary scale fixtures inside `static/blogs/__scale_fixtures__/`:

```sh
node scripts/blog-fixtures.mjs create 1000   # omit count for 100,000
node scripts/blog-fixtures.mjs remove        # verifies identity + contents before unlinking
```

Safety guarantees:

- Serializes `create`/`remove` with `static/blogs/.scale-fixtures.lock` (`wx`).
- Rejects symlinks for the fixture root, marker, buckets, and files.
- Retains verified `{ dev, ino, expectedContent }` records and rechecks each file before unlinking.
- Uses non-recursive `rmdir` so any unexpected file added after validation survives.
- Refuses removal if the marker is missing/corrupt or any fixture file was modified/truncated.
- Production `npm run build` **excludes** `__scale_fixtures__` unless `--include-fixtures` is explicitly passed. Never deploy a build created with `--include-fixtures`.
