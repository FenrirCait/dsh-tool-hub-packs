# thirdparty-lazy 0.2.0 (experimental)

Explicit, opt-in, per-session tool hiding for DeepSeek Harness. The pack keeps one model-facing
control tool, `thirdparty_lazy`, and hides **only** the exact tool names someone explicitly hides
for a session. It hides nothing by default and does not guess which plugins are "third party".

## Compatibility

- Targets DSH `^0.3.0-rc.5` (`0.3.0-rc.5` verified API shape). It uses scoped
  `tools.restrict({ deny })`, which accepts not-yet-registered names and returns a disposer.
- Requires Tool Hub with Extension API v2 host context. Tool Hub `2.7.0` supplies `api.ctx`,
  `api.onDispose`, and `api.log`; the pack fails activation with a clear error on a host without
  that API. Only the pack's status row is affected.
- Self-contained ESM host: no imports from Tool Hub or DSH packages.

## Why opt-in instead of automatic lazy hiding?

DSH rc.5 removed `tools.view()` and its `restrictableNames` inventory. `tools.getAll(agent)`
returns only currently visible `ToolDefinition`s after restrictions (and under a PTC root only the
program entry), and it carries no tool-owner metadata. A static "protected core" list inevitably
misses new built-in tools, enabled official tools, skills or notification tools and would hide them
by default. Guessing an owner is therefore unsafe. v0.2.0 defaults to no mask; callers name what
they want hidden.

## Tool contract

`thirdparty_lazy` is registered with a standard raw JSON Schema (not a `defineTool`
property-map), so it is published directly through `ctx.tools.register(tool)` on rc.5:

```json
{
  "type": "object",
  "properties": {
    "action": { "type": "string", "enum": ["list", "hide", "enable", "disable"] },
    "names": { "type": "array", "items": { "type": "string" } }
  },
  "required": ["action"]
}
```

The real description strings document each field. `output.schema` is a raw `object` schema and
`output.render` returns one JSON text block.

### Actions

| Action | Names | Effect |
|---|---|---|
| `list` | ignored | Returns `{ total, hidden, enabled, note }` for the calling agent's session. |
| `hide` | required | Adds the exact names to this session's explicit `hidden` set and removes them from `enabled`. |
| `disable` | required | Alias of `hide`: the same explicit opt-in hiding, kept for 0.1 call compatibility. |
| `enable` | required | Removes the names from `hidden` and records them in `enabled` (released). Enabling a name that was never hidden records it as enabled and leaves it visible. |

`total` is the size of the managed union (`hidden` plus active `enabled`). `hidden` is the active
explicit hide set; `enabled` is the released set, excluding anything currently hidden again. All
lists are sorted. `note` states that the policy is explicit opt-in, in memory, and reset by a
process restart.

Mutating actions return the normalized `names` (trimmed, de-duplicated, sorted) and the same
`total/hidden/enabled/note` view. A runtime mask error may add `error` to that response; the
policy change is still recorded and is reported in the read-only op `thirdparty-lazy.status`.

### Names and errors

- `names` must be a non-empty array of non-empty strings. Values are trimmed and de-duplicated.
  Malformed input returns `{ error }` without changing policy or masks.
- If any requested name is protected or excluded, the whole request is rejected with `{ error }`
  and nothing changes. Protected names include the shipped rc.5 core tool catalog (for example
  `run_code`, `apply_patch`, `read`, `write`, `bash`, `pwsh`, terminal/document/team/subagent tools),
  Tool Hub's `hub_tools`, `tool_list`, `tool_switch`, and this pack's own `thirdparty_lazy`.
- Excluded prefixes are `mcp__`, `computer_`, `cua_`, `windows_computer_use_`, `screen_`, and
  `window_`; the bare `cua` computer tool is protected explicitly. MCP's native on-demand
  `mcp__<server>__load_tools` door is therefore never managed by this pack.
- Calling the tool without an executing agent returns `{ error }`; no session state is touched.

## Visibility mask and lifecycle

- **Visibility only, never an unload.** Plugin code remains registered. The host's scoped
  restriction removes hidden names from that agent's visible tool surface (direct tool entries
  under a native root, and program bindings under a PTC root). Other agents and other sessions are
  unaffected.
- **Per session, in memory.** One policy is shared by every live agent whose
  `agent.session.id` matches. A policy change synchronizes all those agents. Disposing one agent
  lifts only its own layers; the remaining session agents stay masked. A later agent for the same
  session in the same process sees the policy again. Disabling/reloading the pack or restarting
  the process clears all policy.
- **Exact names only.** The pack never enumerates visible tools to decide what to hide. A name
  hidden before it is registered is still carried by the deny layer and filtered out when the
  tool later appears. A name that is already hidden by another layer stays hidden there after
  `enable`: restrictions intersect, and enabling lifts only this pack's layer.
- **Safe handoff.** Each agent holds at most one active layer owned by the pack. On a policy
  change the new `restrict({ deny })` layer is installed first, then the previous disposer is
  called; restrictions intersect, so the brief overlap can only over-deny. `restrict` must return
  a function; a throw or a non-function return keeps the previous lock and its applied signature,
  records the error in `st.error`, and a later `tools/change` or policy call retries.
- **Bounded re-entry.** `restrict()` and its undo emit `tools/change` synchronously. The pack
  subscribes once at the root (no per-agent `scope.on`), coalesces root fan-out, and each agent
  controller is single-flight with a queued rerun. Errors stay inside `sync`/`apply`; they never
  escape into Cordis. Agent disposal and `api.onDispose` idempotently lift the owned undo, stop
  further syncs, dispose fibers, remove root listeners, and unregister `thirdparty_lazy`.
- **Status.** `thirdparty-lazy.status` is a read-only host op returning one row per tracked live
  agent: `agentId`, `sessionId`, `error`, `total`, `hidden`, `enabled`. `error` is `null` or the
  last mask/apply failure for that agent.

## Breaking changes from 0.1.0

- 0.1.0 tried to auto-hide every visible non-protected tool through the removed
  `view()/restrictableNames` API. On rc.5 that failed before installing any restriction. Automatic
  hiding is removed: **nothing is hidden until `hide` or `disable` names a tool for the session**.
- The action set is now `list | hide | enable | disable`. `disable` still hides the given names;
  `enable` now explicitly releases names from this pack's `hidden` set and records them in
  `enabled`. There is no allow-by-default third-party catalog.
- Parameters use standard JSON Schema. Status rows now report `error` and explicit policy sets
  instead of the old `candidates/deny/after` view attempts.
- The tool name `thirdparty_lazy` is unchanged, and `enable`/`disable names=[...]` remain valid old
  calling shapes with the explicit opt-in meaning above.

## Limitations

- No persistence: hidden/enabled sets are process-memory only and reset on pack reload or restart.
- No owner registry: this pack cannot tell a core tool from a third-party tool by inspection and
  does not try. Protected names are a safety denylist; everything else is caller-directed.
- A mask is not an uninstall and does not stop plugin code, events, or side effects already
  running. It only narrows the model-facing tool surface through DSH's restriction mechanism.
- `enable` does not override another restriction layer, a tool provider that withholds the tool,
  or a root that does not offer it. It releases only this pack's explicit denial.
- The pack is experimental. Exercise it first in a disposable profile; `node --test
  tests/thirdparty-lazy.test.mjs` runs the rc.5-shaped fake-host regressions.
