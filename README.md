# dsh-tool-hub official compat packs

Compatibility packs for **dsh-tool-hub**, distributed independently from the plugin package.

- `packs/<id>/` — one normal dsh-tool-hub extension per folder (manifest, host entry, styles).
- `index.json` — generated catalog: pack id, version, description, per-file URLs and SHA-256.
- `scripts/build-index.mjs` — regenerate the catalog after editing a pack.
- `tests/` — dependency-free `node:test` regressions for the published pack behavior.

The plugin's **Official packs** manager reads the catalog, lets the owner install/update one pack,
and verifies every file hash before writing anything. Nothing here is auto-installed.

## Current packs

| Pack | Version | Scope |
| --- | --- | --- |
| `codex-ui-glass` | 1.2.2 | Glass material alignment for codex-ui; follows floating-mode narrow insets at 820px/560px without changing compat flush layout. Glass contract checked against codex-ui v2.4.28. |
| `deep-ptc-skill-compat` | 1.1.0 | Route-first Deep PTC skill-visibility bridge for Tool Hub 2.5.0+ and Deep PTC 2.5.6+ (protocol checked through v3.7.0). On DSH rc.5, a route rejected by required authentication falls back to **reading** `$DSH_HOME/storages/deep-ptc-skills/skills.json`; it never writes that file. The fallback covers persisted hidden preferences, not runtime feature locks. |
| `thirdparty-lazy` | 0.2.0 | **Breaking experimental rewrite** for DSH 0.3.0-rc.5 and Tool Hub API v2. Explicit opt-in, per-session hiding through `thirdparty_lazy({action:"hide"|"disable", names:[...]})` and `enable`; nothing is hidden by default. The removed rc.5 `tools.view()` path is gone. |

Each pack's README describes requirements, privacy boundary, limitations and migration notes. Release
history is per pack in `packs/<id>/CHANGELOG.md`.

## Test and verify

Requirements: Node.js 22 or newer; no npm dependencies.

```bash
npm test                    # all packs' node:test suites
npm run verify:index        # manifest/index version + canonical byte length/SHA-256 checks
npm run build:index         # regenerate index.json after changing a pack
```

`.gitattributes` pins text files to LF. The installer hashes raw blob bytes, so do not regenerate the
catalog from a CRLF worktree; `verify:index` rejects CRLF text and stale hashes.

## Publish

1. Create/choose the repository, e.g. `FenrirCait/dsh-tool-hub-packs`.
2. Run `node scripts/build-index.mjs <owner/repo> <branch>`.
3. Run `npm test` and `npm run verify:index`.
4. Commit and push `main`; the catalog points at raw files on the branch.
5. For per-pack history use tags such as `codex-ui-glass-v1.2.2`,
   `deep-ptc-skill-compat-v1.1.0`, and `thirdparty-lazy-v0.2.0`.

Default index: `https://raw.githubusercontent.com/FenrirCait/dsh-tool-hub-packs/main/index.json`
Mirror fallback: `https://cdn.jsdelivr.net/gh/FenrirCait/dsh-tool-hub-packs@main/index.json`
