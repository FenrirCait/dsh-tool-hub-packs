# thirdparty-lazy

## 0.2.0

Breaking rewrite for DSH `0.3.0-rc.5` and Tool Hub `2.7.0`'s Extension API v2 host context.

- Replace the removed `tools.view(agent)` / `view.restrictableNames` inventory path with explicit,
  opt-in, per-session hiding through scoped `tools.restrict({ deny })`. Nothing is hidden by
  default; only exact names added with `hide` or `disable` are masked. This avoids mis-hiding new
  or enabled core tools when guessing third-party ownership from incomplete static allowlists.
- Add `hide` and keep `disable` as its alias: both add trimmed, unique, validated names to the
  session's in-memory hidden set. `enable` removes names from hidden and records them in the
  released/enabled set. `list` reports `total` (managed union), active `hidden`, and `enabled`.
- Publish `thirdparty_lazy` with standard raw JSON Schema parameters and a raw object output
  schema instead of the legacy author-side property-map; keep the root `tools.register(tool)`
  single-argument contract and its returned disposer.
- Validate all names atomically: malformed input, missing agent sessions, protected rc.5 built-ins
  (including `apply_patch`, document/terminal/team tools), Tool Hub control tools, this pack, MCP,
  and computer-use namespaces are rejected without policy or mask changes.
- Rework the lifecycle for rc.5: one scoped mask controller per live agent, install-before-lift
  handoff (remove the old lift-before-read path), single-flight sync with coalesced queued reruns
  and root `tools/change` fan-out, error capture in `st.error`, previous-lock retention on
  `restrict` failure or a non-function return, idempotent teardown, and complete `api.onDispose`
  cleanup of listeners, fibers, restrictions, session state, and the root registration.
- Support hiding names before they are registered: the rc.5 deny layer carries future names and
  filters them when later tools appear. Same-session live agents synchronize together; sessions
  remain isolated and memory state resets on reload/restart.
- Rewrite README for the explicit opt-in contract, rc.5/Tool Hub compatibility, limitations, and
  the breaking difference from 0.1.0. Add a native ESM `node:test` regression suite with an
  rc.5-shaped fake host.
