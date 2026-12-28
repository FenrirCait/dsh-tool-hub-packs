# deep-ptc-skill-compat

Read-only bridge from Deep PTC's public `GET /deep-ptc/skills/list` route into Tool Hub's optional
`toolHub.skillVisibility` service. Tool Hub shows a “Deep PTC 隐藏” badge on matching skill rows.
Route data, when available, stays authoritative; the pack maps `name`, `hidden`, `modelInvocable`,
`source` and `provider` into the Tool Hub provider rows.

Requirements: Tool Hub 2.5.0+ and Deep PTC 2.5.6+ in the same profile. The protocol was checked
against Deep PTC through v3.7.0; v2.5.6 is the baseline protocol version.

## DSH rc.5 authentication and the read-only fallback

On DSH 0.3.0-rc.5, WebServer routes default to `auth: 'required'`. Deep PTC's skill route does not
opt out of that admission check, so a request without DSH credentials is answered with HTTP 401
(or 503 when no authentication decision is available). The pack deliberately sends no cookies or
tokens; the route is still tried first and works where the host admits the request.

When the route is denied (including HTTP 401/403), times out, is unreachable, returns a non-2xx
status or returns invalid data, version 1.1.0 falls back to reading the profile's persisted
`$DSH_HOME/storages/deep-ptc-skills/skills.json` (or `~/.dsh/storages/deep-ptc-skills/skills.json`
when `DSH_HOME` is empty). The status operation reports `mode: "storage"`, `degraded: true` and a
`warning` explaining the route failure. A route success reports `mode: "route"`, `degraded: false`;
if both route and storage fail, status reports `ok: false`, `mode: "unavailable"` and joins both
reasons in `error`. The pack does not log on every snapshot.

## Privacy and read-only boundary

- The pack **reads** Deep PTC's private `skills.json` cache only as a fallback. Earlier versions did
  not touch that file; 1.1.0 does, so this is an intentional change in the privacy description.
- It never writes, creates, repairs or migrates `skills.json`, never changes its bytes or mtime,
  and never changes Deep PTC settings. A missing file is a valid empty cache and returns no rows.
- Malformed JSON or unexpected top-level field types are errors, not silently repaired or treated
  as an empty cache. Valid v1 data is normalized like Deep PTC: valid unique names, bounded lists,
  string metadata normalization, and `modelInvocable` is true only when it is exactly `true`.
- Hidden names absent from `known` are returned as hidden, non-model-invocable rows tagged with
  `source: "deep-ptc-cache"`; rows with `modelInvocable: false` remain in the result with that flag.

## Coverage limits

The fallback reflects only persisted per-skill hidden preferences and the last complete cached
skill list. It does **not** compute Deep PTC runtime feature locks: skills hidden because a feature
switch is off are absent from the route fallback unless their names are persisted in `hidden`.
Conversely, the cache cannot describe skills Deep PTC has not yet written to `known`, and it is not
a live view while a Deep PTC conversation is updating. Use the route when DSH admits it for the
authoritative live view. When neither source is usable, the Skills page remains unchanged rather
than reporting a fabricated available state.
