# Notices

ArshiaRouter is original code. It was designed after studying the following MIT-licensed projects.
No source code was copied from them; only architectural ideas and UX patterns were used.

| Project | License | What inspired ArshiaRouter |
|---|---|---|
| [Amyrax Panel](https://github.com/AmyraxVPN-Main/Amyrax-Panel) — © 2026 AmyraxVPN-Main | MIT | Panel layout (sidebar, mobile drawer, bottom nav, hash routing), page header pattern, first-run setup token, session/same-origin protections, backup preview & merge flow, and the in-panel updater pattern (parent supervisor + restart exit code 75 + ready message + automatic rollback, dependency-free ZIP reader with zip-slip checks) — reimplemented, not copied. None of its VPN/protocol/config features are included. |
| [9Router](https://github.com/decolua/9router) — © 2024-2026 decolua and contributors | MIT | Separating the routing engine from the app, a default OpenAI-compatible executor, key → model fallback, OpenAI as the pivot format. |
| [OmniRoute](https://github.com/OmniRoute/OmniRoute) — © 2026 Cheaper Inference | MIT | Error classification before retry, per-key circuit breakers, respecting Retry-After, no failover after the first streamed byte, deterministic route preview. |

Bundled third-party packages (installed via npm) keep their own licenses, e.g. the Vazirmatn font
(`@fontsource/vazirmatn`, SIL Open Font License 1.1), Fastify (MIT), React (MIT), Tailwind CSS (MIT),
sql.js (MIT, SQLite is public domain), undici (MIT), zod (MIT). The release `index.js` bundles these packages; their license notices are kept at the end of the file.
