/**
 * thirdparty-lazy 0.2.0 — explicit, opt-in, per-session hiding for DSH 0.3.0-rc.5.
 *
 * Nothing is hidden by default. The model (or a user-driven op) names exact tools to hide for one
 * session. Each live agent of that session gets a tiny scoped plugin that installs the current
 * explicit deny list with tools.restrict({ deny }). This is a visibility mask, never an unload.
 *
 * The old view()/restrictableNames inventory no longer exists, and rc.5 exposes no tool-owner
 * metadata. Guessing which tools are "third party" by excluding a static core list would hide new
 * or enabled core tools, so this pack only hides names the caller explicitly asked to hide.
 */
const ACTIONS = new Set(['list', 'hide', 'enable', 'disable'])

// Core DSH rc.5 tools (the shipped tool catalog plus the tool package aliases still seen in the
// wild) and Tool Hub's own doors. Protected names can never enter the explicit hide policy.
const PROTECTED = new Set([
  'run_code', 'tool_switch', 'tool_list', 'hub_tools', 'thirdparty_lazy',
  // Files, shell and editors.
  'bash', 'bash_output', 'pwsh', 'read', 'write', 'edit', 'apply_patch', 'glob', 'grep',
  'read_image', 'str_replace_editor', 'terminal_open', 'terminal_send', 'terminal_read',
  'terminal_signal', 'terminal_close', 'terminal_list', 'user_terminal_list', 'user_terminal_read',
  // Web, planning, goals, jobs and workspace utilities.
  'web_search', 'web_fetch', 'todo_write', 'ask_user', 'ask_user_question', 'present', 'ui_card',
  'skill', 'exit_plan_mode', 'working_directory', 'load_workspace_dependencies', 'workflow',
  'create_goal', 'get_goal', 'update_goal', 'ralph', 'enter_worktree', 'exit_worktree',
  // Agents, teams, scheduling, session queries and host control.
  'subagent', 'subagent_fork', 'subagent_audit', 'subagent_retrieval', 'subagent_strong',
  'subagent_oar', 'list_subagent_models', 'list_agents', 'wait_agent', 'send_message',
  'interrupt_agent', 'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
  'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view',
  'session_search', 'session_trace', 'session_event_search', 'session_event_read', 'session_event_trace',
  'session_send_message', 'list_session', 'list_workspace', 'change_host', 'list_host',
  // Jobs, plugins, prompts, documents, MCP resources and computer control.
  'job_output', 'job_list', 'job_kill', 'plugin_manager', 'plugin_market', 'cordis_inspect',
  'task_brief', 'comfyui_workflow', 'comfyui_run', 'comfyui_object_info',
  'document_render', 'document_convert', 'document_recalculate',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  'cua', 'stagehand_act', 'stagehand_extract', 'stagehand_navigate', 'stagehand_observe',
  'stagehand_screenshot', 'stagehand_tabs', 'lsp',
  'im_history', 'im_members', 'im_read', 'im_read_file', 'im_read_image', 'im_reply',
  'im_send', 'im_send_file',
])
const EXCLUDED_PREFIXES = ['mcp__', 'computer_', 'cua_', 'windows_computer_use_', 'screen_', 'window_']

const LIST_NOTE = 'Explicit opt-in: nothing is hidden by default; only names hidden for this session are masked. State is in memory and resets when the process restarts.'

function isProtected(name) {
  return PROTECTED.has(name) || EXCLUDED_PREFIXES.some(prefix => name.startsWith(prefix))
}

function textOf(error) {
  return String((error && error.message) || error).slice(0, 500)
}

/** Validate and canonicalize a mutation's names before touching any policy. */
function normalizeNames(value) {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: 'names must be a non-empty array of tool names' }
  }
  const unique = new Set()
  for (const entry of value) {
    if (typeof entry !== 'string') return { error: 'every name must be a non-empty string' }
    const name = entry.trim()
    if (name === '') return { error: 'every name must be a non-empty string' }
    unique.add(name)
  }
  const names = [...unique].sort()
  const blocked = names.filter(isProtected)
  if (blocked.length > 0) {
    return { error: 'protected or excluded tools cannot be managed: ' + blocked.join(', ') }
  }
  return { names }
}

/** The public list view of one session's explicit policy. */
function sessionView(policy) {
  const hidden = [...policy.hidden].filter(name => !isProtected(name)).sort()
  const hiddenSet = new Set(hidden)
  const enabled = [...policy.released].filter(name => !hiddenSet.has(name) && !isProtected(name)).sort()
  return { total: new Set([...hidden, ...enabled]).size, hidden, enabled, note: LIST_NOTE }
}

const EMPTY_POLICY = Object.freeze({ hidden: new Set(), released: new Set() })

export default function activate(api) {
  const ctx = api && api.ctx
  if (!ctx || typeof ctx.on !== 'function' || typeof ctx.get !== 'function') {
    throw new Error('thirdparty-lazy requires the Tool Hub extension API v2 (host context)')
  }
  if (typeof api.onDispose !== 'function') {
    throw new Error('thirdparty-lazy requires Tool Hub API v2 api.onDispose')
  }
  const rootTools = ctx.get('tools')
  const agents = ctx.get('agents')
  if (!rootTools || typeof rootTools.register !== 'function') throw new Error('thirdparty-lazy needs the tools service')

  /** In-memory only. One policy per session, shared by every live agent of that session. */
  const policies = new Map()
  /** Live agent id -> { agent, fiber, holder, error }. */
  const states = new Map()
  const offs = []
  let unregister = null
  let stopped = false
  /** One root tools/change fan-out at a time; nested emissions request a coalesced rerun. */
  let fanning = false
  let fanoutQueued = false

  const log = (level, message) => {
    try {
      if (typeof api.log === 'function') api.log(level, message)
    } catch {}
  }

  const sessionOf = agent => {
    const id = agent && agent.session && agent.session.id
    return typeof id === 'string' && id !== '' ? id : (agent && typeof agent.id === 'string' ? agent.id : '')
  }
  const policyFor = key => {
    let policy = policies.get(key)
    if (!policy) {
      policy = { hidden: new Set(), released: new Set() }
      policies.set(key, policy)
    }
    return policy
  }
  const viewFor = agent => {
    const key = sessionOf(agent)
    return sessionView((key && policies.get(key)) || EMPTY_POLICY)
  }
  const stateFor = agent => {
    const id = agent && agent.id
    if (typeof id !== 'string' || id === '') return null
    let st = states.get(id)
    if (!st) {
      st = { agent, fiber: null, holder: null, error: null }
      states.set(id, st)
    } else {
      st.agent = agent
    }
    return st
  }

  /**
   * One per-agent mask controller. It owns exactly one live restriction layer at a time.
   * sync() is single-flight: tools.restrict() and its undo emit tools/change synchronously, so a
   * reentrant call only marks queued for the active loop. No error leaves this controller.
   */
  const createController = (scope, st, holder) => {
    let undo = null
    let applied = ''
    let live = true
    let syncing = false
    let queued = false

    const fail = error => { st.error = textOf(error) }
    const targetNames = () => {
      const key = sessionOf(st.agent)
      const policy = key && policies.get(key)
      if (!policy) return []
      return [...policy.hidden].filter(name => typeof name === 'string' && !isProtected(name)).sort()
    }

    const reconcile = () => {
      const names = targetNames()
      const signature = names.length === 0 ? '' : JSON.stringify(names)
      if (signature === applied && (names.length === 0 ? undo === null : typeof undo === 'function')) return true

      if (names.length === 0) {
        if (undo === null) {
          applied = ''
          return true
        }
        const previous = undo
        try {
          previous()
        } catch (error) {
          fail(error)
          return false
        }
        undo = null
        applied = ''
        st.error = null
        return true
      }

      const tools = scope && scope.tools
      if (!tools || typeof tools.restrict !== 'function') {
        fail('scope.tools.restrict is not available')
        return false
      }
      let next
      try {
        next = tools.restrict({ deny: names.slice() })
      } catch (error) {
        // The previous layer (if any) stays owned, active, and marked applied for a later retry.
        fail(error)
        return false
      }
      if (typeof next !== 'function') {
        fail('scope.tools.restrict() did not return a disposer; the previous restriction is kept')
        return false
      }
      if (!live) {
        // Teardown ran reentrantly during restrict(); release the just-installed layer at once.
        try { next() } catch (error) { fail(error) }
        return false
      }

      // Restrictions intersect. Install the new layer first, then lift the old one: the brief
      // overlap over-denies only, so enabling a name never exposes it before the new mask exists.
      const previous = undo
      undo = next
      applied = signature
      st.error = null
      if (typeof previous === 'function') {
        try {
          previous()
        } catch (error) {
          fail(error)
          return false
        }
      }
      return true
    }

    const sync = () => {
      if (!live) return
      if (syncing) {
        queued = true
        return
      }
      syncing = true
      try {
        while (live) {
          queued = false
          const ok = reconcile()
          // A failed attempt is not retried in a hot loop. Another tools/change, a policy call,
          // or a fresh agent will retry; the last good lock and its applied signature survive.
          if (!ok) {
            queued = false
            break
          }
          if (!queued) break
        }
      } catch (error) {
        fail(error)
        queued = false
      } finally {
        syncing = false
      }
    }

    const teardown = () => {
      if (!live) return
      live = false
      queued = false
      holder.sync = () => {}
      holder.teardown = () => {}
      const previous = undo
      undo = null
      applied = ''
      if (typeof previous === 'function') {
        try { previous() } catch (error) { fail(error) }
      }
    }

    return { sync, teardown }
  }

  const mount = agent => {
    const st = stateFor(agent)
    if (!st || stopped || st.fiber) return
    if (!agent.ctx || typeof agent.ctx.plugin !== 'function') {
      st.error = 'agent.ctx.plugin is not available'
      return
    }
    const holder = { sync: () => {}, teardown: () => {} }
    st.holder = holder
    st.error = null
    const plugin = {
      name: 'thirdparty-lazy:explicit-hide',
      inject: ['tools'],
      apply(scope) {
        try {
          const controller = createController(scope, st, holder)
          holder.sync = controller.sync
          holder.teardown = controller.teardown
          if (typeof scope.effect === 'function') {
            try {
              scope.effect(() => controller.teardown)
            } catch (error) {
              st.error = textOf(error)
            }
          } else {
            st.error = 'scope.effect is not available'
          }
          controller.sync()
        } catch (error) {
          // Cordis must never receive an apply() exception from this pack.
          st.error = textOf(error)
          holder.sync = () => {}
          holder.teardown = () => {}
        }
      },
    }
    try {
      const fiber = agent.ctx.plugin(plugin)
      st.fiber = fiber || null
      if (!st.fiber) {
        st.holder = null
        st.error = 'agent.ctx.plugin() did not return a fiber'
      }
    } catch (error) {
      st.fiber = null
      st.holder = null
      st.error = textOf(error)
    }
  }

  const cleanupState = st => {
    const holder = st.holder
    const fiber = st.fiber
    st.holder = null
    st.fiber = null
    try { holder?.teardown?.() } catch (error) { st.error = textOf(error) }
    try {
      const pending = fiber?.dispose?.()
      if (pending && typeof pending.then === 'function') pending.catch(error => { st.error = textOf(error) })
    } catch (error) {
      st.error = textOf(error)
    }
    if (st.error) log('warn', '[thirdparty-lazy] cleanup ' + st.agent?.id + ': ' + st.error)
  }

  const onCreated = payload => {
    if (stopped) return
    const agent = payload && payload.agent
    if (agent) mount(agent)
  }
  const onDisposed = payload => {
    const agent = payload && payload.agent
    const id = agent && agent.id
    if (typeof id !== 'string') return
    const st = states.get(id)
    if (!st || st.agent !== agent) return
    states.delete(id)
    cleanupState(st)
  }
  const onToolsChange = () => {
    if (stopped) return
    // A restrict/undo emits synchronously from inside a holder's sync. Flattening the fan-out
    // here avoids one nested pass per agent; each holder's single-flight guard coalesces its own.
    if (fanning) {
      fanoutQueued = true
      return
    }
    fanning = true
    try {
      do {
        fanoutQueued = false
        for (const st of [...states.values()]) {
          if (stopped) break
          try { st.holder?.sync?.() } catch (error) { st.error = textOf(error) }
        }
      } while (fanoutQueued && !stopped)
    } finally {
      fanning = false
      fanoutQueued = false
    }
  }
  const syncSession = key => {
    for (const st of [...states.values()]) {
      if (sessionOf(st.agent) !== key) continue
      try { st.holder?.sync?.() } catch (error) { st.error = textOf(error) }
    }
  }

  const tool = {
    name: 'thirdparty_lazy',
    description: 'Explicit opt-in per-session tool visibility for DSH. Nothing is hidden by default; list, hide/disable exact tool names for this session, or enable (release) them again. Only names explicitly hidden for this session are masked, and the policy is held in memory.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'hide', 'enable', 'disable'],
          description: 'list: show this session policy; hide or disable: add exact names to this session\'s hidden set; enable: release names from hiding and record them as enabled.',
        },
        names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Exact tool names for hide/enable/disable. Required for mutations; trimmed, de-duplicated, and never applied to protected or excluded tools.',
        },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', properties: {} },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: async (args, exec) => {
      const agent = exec && exec.agent
      if (!agent) return { error: 'this tool needs an agent session' }
      if (stopped) return { error: 'thirdparty-lazy is stopped' }
      const st = stateFor(agent)
      if (!st) return { error: 'agent is not tracked yet' }
      if (!st.holder) mount(agent)

      const action = args && typeof args === 'object' ? args.action : undefined
      if (typeof action !== 'string' || !ACTIONS.has(action)) {
        return { error: 'action must be one of list, hide, enable, disable' }
      }
      if (action === 'list') return { ...viewFor(agent) }

      const normalized = normalizeNames(args.names)
      if (normalized.error) return { error: normalized.error }
      const { names } = normalized
      const policy = policyFor(sessionOf(agent))
      if (action === 'hide' || action === 'disable') {
        for (const name of names) {
          policy.released.delete(name)
          policy.hidden.add(name)
        }
      } else {
        for (const name of names) {
          policy.hidden.delete(name)
          policy.released.add(name)
        }
      }
      syncSession(sessionOf(agent))
      const result = { action, names, ...viewFor(agent) }
      if (st.error) result.error = st.error
      return result
    },
  }

  const dispose = () => {
    if (stopped) return
    stopped = true
    for (const off of offs.splice(0).reverse()) {
      try { off?.() } catch (error) { log('warn', '[thirdparty-lazy] listener cleanup failed: ' + textOf(error)) }
    }
    for (const [id, st] of [...states]) {
      states.delete(id)
      cleanupState(st)
    }
    policies.clear()
    const remove = unregister
    unregister = null
    if (remove) {
      try { remove() } catch (error) { log('warn', '[thirdparty-lazy] root tool cleanup failed: ' + textOf(error)) }
    }
  }

  try {
    const registered = rootTools.register(tool)
    if (typeof registered !== 'function') throw new Error('tools.register() did not return a disposer')
    unregister = registered
  } catch (error) {
    throw new Error('cannot register thirdparty_lazy: ' + textOf(error))
  }
  try {
    offs.push(ctx.on('agent/created', onCreated))
    offs.push(ctx.on('agent/disposed', onDisposed))
    offs.push(ctx.on('tools/change', onToolsChange))
    api.onDispose(dispose)
  } catch (error) {
    // Activation failed before the loader could register onDispose: undo everything installed.
    for (const off of offs.splice(0).reverse()) {
      try { off?.() } catch {}
    }
    try { unregister?.() } catch {}
    unregister = null
    stopped = true
    throw new Error('cannot install thirdparty-lazy lifecycle hooks: ' + textOf(error))
  }

  try {
    const list = agents && typeof agents.list === 'function' ? agents.list() : []
    if (Array.isArray(list)) for (const agent of list) mount(agent)
  } catch (error) {
    log('warn', '[thirdparty-lazy] cannot list existing agents: ' + textOf(error))
  }

  log('info', '[thirdparty-lazy] explicit opt-in per-session hide active')

  return {
    module: {
      id: 'thirdparty-lazy',
      title: { zh: '第三方工具显式按会话隐藏（实验）', en: 'Third-party tool opt-in hide (experimental)' },
      ops: [{ id: 'thirdparty-lazy.status', write: false, audit: false, note: 'Reports explicit hide policy and errors for live agents.' }],
    },
    handlers: {
      'thirdparty-lazy.status': async () => ({
        agents: [...states.values()].map(st => {
          const sessionId = sessionOf(st.agent)
          const view = sessionView((sessionId && policies.get(sessionId)) || EMPTY_POLICY)
          return {
            agentId: st.agent && st.agent.id,
            sessionId,
            error: st.error ?? null,
            total: view.total,
            hidden: view.hidden,
            enabled: view.enabled,
          }
        }),
      }),
    },
  }
}
