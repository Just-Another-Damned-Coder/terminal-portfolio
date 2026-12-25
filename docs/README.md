# Documentation

Architecture and operational documentation for the `terminal-portfolio` static blog pipeline and terminal UI.

## Guides

- [Architecture Overview](architecture.md) — Route structure, module classes, centralized `BlogConfig`, build pipeline, and lazy terminal filesystem sharding.
- [Search](search.md) — Pagefind indexing, `--max-fragments` bundling, lazy client loading, keyboard/race-condition handling, and scaling options.
- [Caching and Releases](caching-and-releases.md) — Content-hash preparation cache, HTML render cache, atomic local releases, rollback, and fixture safety.
- [Testing and Deployment](testing-and-deployment.md) — Automated Node and Playwright tests, benchmarking, Hostinger/LiteSpeed inode optimization, and `.htaccess` routing.
