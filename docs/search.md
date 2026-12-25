# Search Architecture

Blog archive search covers the **entire published corpus** — not just the 30 posts on the current archive page — using [Pagefind](https://pagefind.app/) generated at build time.

## How Indexing Works

During `BlogGenerator.preparePosts()` ([scripts/blog/generate.mjs](../scripts/blog/generate.mjs)):

1. For every **published** post (drafts are never included), a minimal HTML document is written into the private staging directory `<release>/search-input/blogs/<slug>/index.html`:
   - `<h1 data-pagefind-meta="title">` with XML-escaped title
   - `<p>` with XML-escaped description
   - `<p>` with XML-escaped space-separated tags
2. `BlogGenerator.buildSearchIndex()` invokes the local Pagefind binary:
   ```sh
   pagefind --site <release>/search-input \
     --output-path <release>/public/pagefind \
     --max-fragments 500 \
     --quiet
   ```
3. `--max-fragments 500` (configured via `BlogConfig.PAGEFIND_MAX_FRAGMENTS`) caps the number of fragment files per language by bundling pages into shared files instead of emitting 1 `.pf_fragment` file per post. This keeps inode usage low on shared hosting (e.g., Hostinger) while remaining lazy-loaded.
4. `search-input/` stays inside the private release directory and is never copied into `build/`.

## Client-Side Search Behavior

Implemented in [src/routes/blogs/+page.svelte](../src/routes/blogs/+page.svelte):

- **Zero upfront cost:** No `/pagefind/*` assets are requested until the user types a non-empty query.
- **Debounced dynamic import:** Imports `/pagefind/pagefind.js` lazily after a 200 ms debounce.
- **Race-condition safety:** Each input increments `queryVersion`; responses from superseded queries are discarded so stale results never overwrite newer input.
- **Result cap:** Displays up to 30 results per query and reports the total match count when truncated.
- **Canonical links:** Extracts slugs cleanly via `extractSlugFromUrl()` and links to `/blogs/<slug>/` with trailing slashes matching SvelteKit's `trailingSlash = 'always'`.
- **Keyboard handling:** Pressing `Escape` cancels any pending search timer, clears query/results/errors, restores the current archive page, and keeps focus in the search input.
- **Graceful failure:** Network/load errors display an accessible `role="alert"` message without breaking pagination or the page.

## Verification Checklist

- From `/blogs/` (page 1), searching a unique word from a post on page 2 returns that post.
- Network tab shows **no** `/pagefind/` requests on initial page load and **no** `/filesystem.json` or `/terminal/` requests before or during search.
- Typing two queries rapidly only renders results for the second query.
- Pressing `Escape` restores the original 30-post archive list and preserves input focus.
- Draft titles/markers never appear in search results.

## Scaling Beyond Static Pagefind

| Scale | Recommended Approach |
| --- | --- |
| Up to ~50k posts | Current Pagefind setup with `--max-fragments 500` (or tune between 200–1,000 based on query payload vs inode budget). |
| 100k+ posts (or strict host inode cap) | Consider Pagefind multisite sharding, or a single SQLite `FTS5` database queried through a lightweight PHP endpoint (on Hostinger) / edge worker (Cloudflare D1 or Turso). |
