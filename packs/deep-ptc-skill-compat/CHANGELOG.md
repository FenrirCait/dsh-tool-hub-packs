# deep-ptc-skill-compat

## 1.1.0

- Prefer `webServer.getOrigin()` (called on its receiver) for the route origin; keep `listenedPort`,
  `config.port` and `server.address()` as legacy fallbacks. Still only `GET /deep-ptc/skills/list`.
- DSH 0.3.0-rc.5 requires authentication on WebServer routes by default, while Deep PTC's skill
  route does not opt out and this pack sends no DSH credentials. When the route is denied (HTTP
  401/403) or fails for any other reason, fall back to a **read-only** view of
  `$DSH_HOME/storages/deep-ptc-skills/skills.json` (or `~/.dsh/...` when `DSH_HOME` is empty).
- Normalize the v1 store like Deep PTC: persisted `hidden` names, cached `known` rows, strict
  `modelInvocable === true`, normalized `source`/`provider`; hidden names missing from `known` are
  returned as hidden non-model-invocable rows tagged `source: "deep-ptc-cache"`. Missing file is an
  empty cache; corrupt JSON or unexpected types fail closed.
- The provider interface remains `id` + `list()`. The status op now reports `mode`
  (`route`/`storage`/`unavailable`), `degraded` and `warning`; both route and storage failures are
  joined in `error`. No per-snapshot logging and no file writes.
- Document that fallback covers persisted hidden preferences only, not Deep PTC runtime feature
  locks; verified protocol through Deep PTC v3.7.0 (baseline v2.5.6), Tool Hub 2.5.0+.
