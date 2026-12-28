import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const hostPath = resolve(here, '..', 'packs', 'thirdparty-lazy', 'host.mjs')
let importNonce = 0
const loadActivate = async () => {
  const url = pathToFileURL(hostPath).href + '?test=' + (++importNonce)
  return (await import(url)).default
}

const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const RAW_SCHEMA_KEYS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples',
])
const RAW_SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

/** A small rc.5-subset validator: standard raw JSON Schema only, never the old property-map. */
function assertRawSchema(schema, where, { objectRoot = false } = {}) {
  assert.ok(isRecord(schema), `${where} must be an object schema`)
  for (const key of Object.keys(schema)) {
    assert.ok(RAW_SCHEMA_KEYS.has(key), `${where}.${key} is not a supported raw JSON Schema keyword`)
  }
  if (objectRoot) assert.equal(schema.type, 'object', `${where} must be object-rooted`)
  if (schema.type !== undefined) assert.ok(RAW_SCHEMA_TYPES.has(schema.type), `${where}.type is invalid`)
  if (schema.properties !== undefined) {
    assert.ok(isRecord(schema.properties), `${where}.properties must be an object`)
    for (const [name, child] of Object.entries(schema.properties)) {
      assert.ok(!RAW_SCHEMA_KEYS.has(name), `${where} looks like a property-map, not JSON Schema`)
      assertRawSchema(child, `${where}.properties.${name}`)
    }
  }
  if (schema.required !== undefined) {
    assert.ok(Array.isArray(schema.required), `${where}.required must be an array`)
    for (const name of schema.required) {
      assert.equal(typeof name, 'string')
      if (schema.properties !== undefined) assert.ok(Object.hasOwn(schema.properties, name), `${where}.required names ${name}`)
    }
  }
  if (schema.items !== undefined) {
    assert.equal(schema.type, 'array', `${where}.items needs type array`)
    assertRawSchema(schema.items, `${where}.items`)
  }
  if (schema.enum !== undefined) assert.ok(Array.isArray(schema.enum) && schema.enum.length > 0, `${where}.enum must be non-empty`)
  if (schema.oneOf !== undefined) {
    assert.ok(Array.isArray(schema.oneOf) && schema.oneOf.length > 1, `${where}.oneOf must have branches`)
    schema.oneOf.forEach((child, index) => assertRawSchema(child, `${where}.oneOf[${index}]`))
  }
  if (schema.additionalProperties !== undefined) assert.equal(typeof schema.additionalProperties, 'boolean')
}

function assertToolDefinition(tool) {
  assert.ok(isRecord(tool), 'tool definition must be an object')
  assert.equal(typeof tool.name, 'string')
  assert.ok(tool.name.length > 0)
  assert.equal(typeof tool.description, 'string')
  assert.ok(tool.description.length > 0)
  assertRawSchema(tool.parameters, 'parameters', { objectRoot: true })
  assert.ok(isRecord(tool.output), 'output must be declared')
  assert.equal(typeof tool.output.render, 'function')
  assertRawSchema(tool.output.schema, 'output.schema', { objectRoot: true })
  assert.equal(typeof tool.execute, 'function')
}

function dummyTool(name) {
  return {
    name,
    description: `dummy tool ${name}`,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object', properties: {} }, render: () => [{ type: 'text', text: name }] },
    execute: async () => ({}),
  }
}

class FakeRoot {
  constructor() {
    this.listeners = new Map()
    this.emits = []
  }

  on(name, listener) {
    assert.equal(typeof listener, 'function')
    let set = this.listeners.get(name)
    if (!set) {
      set = new Set()
      this.listeners.set(name, set)
    }
    set.add(listener)
    let active = true
    return () => {
      if (!active) return false
      active = false
      set.delete(listener)
      if (set.size === 0) this.listeners.delete(name)
      return true
    }
  }

  emit(name, ...args) {
    this.emits.push(name)
    const errors = []
    for (const listener of [...(this.listeners.get(name) || [])]) {
      try { listener(...args) } catch (error) { errors.push(error) }
    }
    if (errors.length > 0) throw new AggregateError(errors, `listeners of ${name} failed`)
  }

  listenerCount(name) {
    return this.listeners.get(name)?.size ?? 0
  }
}

/**
 * In-memory rc.5 tools service:
 * - register(tool) validates the raw ToolDefinition and returns an idempotent disposer;
 * - restrict({deny}) is agent-scoped, accepts future names, returns a disposer, and emits
 *   tools/change synchronously for both install and undo;
 * - visibility is computed from registered entries minus active restriction layers, so a name
 *   registered after restrict({deny}) is filtered by that existing layer;
 * - getAll is post-restriction and view() is removed.
 */
class FakeTools {
  constructor(root) {
    this.root = root
    this.entries = new Map()
    this.layers = new Map()
    this.allLayers = []
    this.nextLayerId = 1
    this.restrictCalls = []
    this.undoCalls = []
    this.ops = []
    this.registrations = []
    this.failNextRestrict = null
    this.returnNonFunction = 0
    this.viewAccesses = 0
    this.getAllCalls = []
    this.rootFacade = {
      register: tool => this.register(tool),
      getAll: (scope, toolStep) => this.getAll(scope, toolStep),
      include: () => { throw new Error('unexpected include') },
      get: () => { throw new Error('unexpected root get') },
    }
    Object.defineProperty(this.rootFacade, 'view', {
      get: () => {
        this.viewAccesses++
        throw new Error('legacy tools.view() was removed in rc.5')
      },
    })
  }

  seed(names) {
    for (const name of names) {
      if (isRecord(name)) this.entries.set(name.name, name)
      else this.entries.set(name, dummyTool(name))
    }
  }

  register(tool) {
    assertToolDefinition(tool)
    if (this.entries.has(tool.name)) throw new Error(`tool "${tool.name}" is already registered`)
    this.entries.set(tool.name, tool)
    this.registrations.push(tool.name)
    this.ops.push({ type: 'register', name: tool.name })
    this.root.emit('tools/change')
    let active = true
    return () => {
      if (!active) return false
      active = false
      if (this.entries.get(tool.name) === tool) this.entries.delete(tool.name)
      this.ops.push({ type: 'unregister', name: tool.name })
      this.root.emit('tools/change')
      return true
    }
  }

  scopeFor(agentId) {
    const tools = this
    const scope = {
      restrict(filter) { return tools.restrict(agentId, filter) },
      getAll(viewer) { return tools.getAll(viewer ?? { id: agentId }) },
    }
    Object.defineProperty(scope, 'view', {
      get: () => {
        tools.viewAccesses++
        throw new Error('legacy tools.view() was removed in rc.5')
      },
    })
    return scope
  }

  activeLayers(agentId) {
    return (this.layers.get(agentId) || []).filter(layer => layer.active)
  }

  restrict(agentId, filter) {
    const call = {
      number: this.restrictCalls.length + 1,
      agentId,
      deny: isRecord(filter) && Array.isArray(filter.deny) ? [...filter.deny] : null,
      outcome: 'pending',
    }
    this.restrictCalls.push(call)
    if (typeof agentId !== 'string' || agentId === '') throw new Error('tools.restrict() requires a scoped context')
    assert.ok(isRecord(filter), 'restrict() needs a filter')
    if (filter.allow === undefined && filter.deny === undefined) throw new Error('tools.restrict({}) is a no-op')
    if (filter.allow !== undefined) {
      if (!Array.isArray(filter.allow)) throw new TypeError('allow must be an array')
      assert.ok(!filter.allow.includes('run_code'), 'restrict cannot name run_code')
    }
    if (filter.deny !== undefined) {
      if (!Array.isArray(filter.deny)) throw new TypeError('deny must be an array')
      assert.ok(!filter.deny.includes('run_code'), 'restrict cannot name run_code')
    }
    if (this.failNextRestrict) {
      const error = this.failNextRestrict
      this.failNextRestrict = null
      call.outcome = 'threw'
      this.ops.push({ type: 'restrict-failed', agentId, deny: call.deny })
      throw error
    }
    if (this.returnNonFunction > 0) {
      this.returnNonFunction--
      call.outcome = 'non-function'
      this.ops.push({ type: 'restrict-no-disposer', agentId, deny: call.deny })
      return undefined
    }
    const layer = {
      id: this.nextLayerId++,
      agentId,
      deny: new Set(filter.deny ?? []),
      denyNames: [...(filter.deny ?? [])].sort(),
      active: true,
    }
    const list = this.layers.get(agentId) ?? []
    list.push(layer)
    this.layers.set(agentId, list)
    this.allLayers.push(layer)
    call.outcome = 'installed'
    call.layerId = layer.id
    this.ops.push({ type: 'restrict', agentId, layerId: layer.id, deny: layer.denyNames, activeAfter: this.activeLayers(agentId).length })
    this.root.emit('tools/change')
    let active = true
    return () => {
      if (!active) return false
      active = false
      const before = this.activeLayers(agentId).length
      layer.active = false
      this.layers.set(agentId, this.activeLayers(agentId))
      this.undoCalls.push({ agentId, layerId: layer.id })
      this.ops.push({ type: 'undo', agentId, layerId: layer.id, activeBefore: before })
      this.root.emit('tools/change')
      return true
    }
  }

  visible(agentId) {
    const layers = this.activeLayers(agentId)
    return [...this.entries.keys()].filter(name => layers.every(layer => !layer.deny || !layer.deny.has(name))).sort()
  }

  getAll(scope) {
    this.getAllCalls.push(scope && scope.id)
    const visible = scope && scope.id ? new Set(this.visible(scope.id)) : null
    return [...this.entries.values()].filter(tool => visible === null || visible.has(tool.name))
  }
}

class Harness {
  constructor({ seed = ['alpha', 'beta', 'gamma'] } = {}) {
    const h = this
    this.root = new FakeRoot()
    this.tools = new FakeTools(this.root)
    this.tools.seed(seed)
    this.agentsMap = new Map()
    this.agentsService = {}
    this.agentsService.list = function list() {
      if (this !== h.agentsService) throw new TypeError('agents.list lost its receiver')
      return [...h.agentsMap.values()]
    }
    this.root.get = name => {
      if (name === 'tools') return h.tools.rootFacade
      if (name === 'agents') return h.agentsService
      return undefined
    }
    this.pluginCalls = 0
    this.scopeOnCalls = 0
    this.scopeEffectCalls = 0
    this.fibers = []
    this.logs = []
    this.currentDisposers = []
    this.lastDisposers = []
    this.registration = null
  }

  launch(activate) {
    const api = {
      version: 2,
      id: 'thirdparty-lazy',
      dir: 'fake-pack-dir',
      log: (level, message) => this.logs.push({ level, message }),
      services: { get: name => this.root.get(name) },
      ctx: this.root,
      onDispose: fn => {
        assert.equal(typeof fn, 'function')
        this.currentDisposers.push(fn)
      },
    }
    this.registration = activate(api)
    return this.registration
  }

  disposeApi() {
    const callbacks = this.currentDisposers
    this.currentDisposers = []
    this.lastDisposers = [...callbacks]
    for (const fn of callbacks.reverse()) fn()
  }

  makeAgent(id, { sessionId = id } = {}) {
    const h = this
    const agent = {
      id,
      session: { id: sessionId },
      ctx: {
        plugin(plugin) { return h.mountPlugin(agent, plugin) },
      },
    }
    this.agentsMap.set(id, agent)
    return agent
  }

  addAgent(id, options) {
    const agent = this.makeAgent(id, options)
    this.root.emit('agent/created', { agent, source: 'startup' })
    return agent
  }

  disposeAgent(id) {
    const agent = this.agentsMap.get(id)
    assert.ok(agent, `agent ${id} exists`)
    this.agentsMap.delete(id)
    this.root.emit('agent/disposed', { agent })
  }

  mountPlugin(agent, plugin) {
    this.pluginCalls++
    assert.ok(isRecord(plugin) || typeof plugin === 'function', 'plugin has a valid shape')
    assert.equal(typeof plugin.apply, 'function')
    const fiber = { disposed: false, disposeCount: 0, effects: [] }
    const scope = {
      tools: this.tools.scopeFor(agent.id),
      get: name => name === 'tools' ? scope.tools : undefined,
      effect: execute => {
        this.scopeEffectCalls++
        assert.equal(typeof execute, 'function')
        const cleanup = execute()
        assert.equal(typeof cleanup, 'function', 'Cordis effect must return a disposer')
        const record = { cleanup, spent: false }
        fiber.effects.push(record)
        return () => {
          if (record.spent) return
          record.spent = true
          cleanup()
        }
      },
      on: (..._args) => {
        this.scopeOnCalls++
        throw new Error('scope.on must not be used: root tools/change is the single subscription')
      },
    }
    fiber.dispose = () => {
      if (fiber.disposed) return
      fiber.disposed = true
      fiber.disposeCount++
      for (const record of [...fiber.effects].reverse()) {
        if (record.spent) continue
        record.spent = true
        record.cleanup()
      }
    }
    this.fibers.push({ agentId: agent.id, fiber })
    plugin.apply(scope)
    return fiber
  }

  hostTool() {
    const tool = this.tools.entries.get('thirdparty_lazy')
    assert.ok(tool, 'thirdparty_lazy is registered')
    return tool
  }

  call(args, agent) {
    return this.hostTool().execute(args, { agent, signal: new AbortController().signal })
  }

  status() {
    return this.registration.handlers['thirdparty-lazy.status']({})
  }
}

async function launch(options = {}) {
  const activate = await loadActivate()
  const h = new Harness(options)
  for (const id of options.existing ?? []) h.makeAgent(id)
  h.launch(activate)
  h.activate = activate
  return h
}

const callsFor = (h, agentId) => h.tools.restrictCalls.filter(call => call.agentId === agentId)
const undosFor = (h, agentId) => h.tools.undoCalls.filter(call => call.agentId === agentId)

test('registers a standard rc.5 ToolDefinition and a valid API v2 registration', async () => {
  const h = new Harness()
  h.makeAgent('existing')
  const registration = h.launch(await loadActivate())
  const tool = h.hostTool()

  // FakeTools.register already ran the raw-schema guard. Pin the public shape explicitly too.
  assert.equal(tool.name, 'thirdparty_lazy')
  assert.ok(tool.description.length > 0)
  assert.deepEqual(Object.keys(tool.parameters).sort(), ['properties', 'required', 'type'])
  assert.equal(tool.parameters.type, 'object')
  assert.equal(tool.parameters.additionalProperties, undefined)
  assert.deepEqual(tool.parameters.required, ['action'])
  assert.deepEqual(tool.parameters.properties.action, {
    type: 'string',
    enum: ['list', 'hide', 'enable', 'disable'],
    description: tool.parameters.properties.action.description,
  })
  assert.ok(tool.parameters.properties.action.description.length > 0)
  assert.equal(tool.parameters.properties.action.required, undefined)
  assert.deepEqual(tool.parameters.properties.names, {
    type: 'array',
    items: { type: 'string' },
    description: tool.parameters.properties.names.description,
  })
  assert.ok(tool.parameters.properties.names.description.length > 0)
  assert.deepEqual(tool.output.schema, { type: 'object', properties: {} })
  assert.deepEqual(tool.output.render({}, { ok: true }), [{ type: 'text', text: '{"ok":true}' }])
  assert.equal(typeof tool.execute, 'function')

  assert.equal(registration.module.id, 'thirdparty-lazy')
  assert.equal(registration.module.title.zh, '第三方工具显式按会话隐藏（实验）')
  assert.match(registration.module.title.en, /opt-in/i)
  assert.deepEqual(registration.module.ops.map(op => [op.id, op.write, op.audit]), [['thirdparty-lazy.status', false, false]])
  assert.equal(typeof registration.handlers['thirdparty-lazy.status'], 'function')
  assert.equal(h.currentDisposers.length, 1)
  assert.equal(h.pluginCalls, 1, 'agents.list mounted the existing agent')
  assert.equal(h.scopeEffectCalls, 1)
  assert.equal(h.scopeOnCalls, 0, 'no extra per-agent tools/change subscription')
  assert.equal(h.tools.viewAccesses, 0, 'legacy view() is never touched')
  assert.ok(h.logs.some(entry => entry.level === 'info' && /opt-in/i.test(entry.message)))
})

test('default is opt-in: no restriction is installed and list is empty', async () => {
  const h = await launch({ existing: ['agent-a'] })
  const agent = h.agentsMap.get('agent-a')

  assert.equal(h.tools.restrictCalls.length, 0)
  assert.equal(h.tools.undoCalls.length, 0)
  assert.equal(h.tools.activeLayers('agent-a').length, 0)
  assert.deepEqual(h.tools.visible('agent-a'), ['alpha', 'beta', 'gamma', 'thirdparty_lazy'])

  const listed = await h.call({ action: 'list' }, agent)
  assert.equal(listed.total, 0)
  assert.deepEqual(listed.hidden, [])
  assert.deepEqual(listed.enabled, [])
  assert.match(listed.note, /explicit opt-in/i)
  assert.match(listed.note, /nothing is hidden by default/i)
  assert.match(listed.note, /restart/i)
  assert.equal(listed.error, undefined)

  const status = await h.status()
  assert.deepEqual(status.agents, [{
    agentId: 'agent-a', sessionId: 'agent-a', error: null, total: 0, hidden: [], enabled: [],
  }])
  assert.equal(h.scopeOnCalls, 0)
  assert.equal(h.tools.viewAccesses, 0)
})

test('hide/disable add explicit names; enable releases them and records enabled', async () => {
  const h = await launch({ existing: ['agent-a'] })
  const agent = h.agentsMap.get('agent-a')

  let result = await h.call({ action: 'hide', names: [' beta ', 'alpha', 'beta'] }, agent)
  assert.equal(result.action, 'hide')
  assert.deepEqual(result.names, ['alpha', 'beta'], 'trimmed, de-duplicated, sorted')
  assert.equal(result.total, 2)
  assert.deepEqual(result.hidden, ['alpha', 'beta'])
  assert.deepEqual(result.enabled, [])
  assert.match(result.note, /explicit opt-in/i)
  assert.equal(result.error, undefined)
  assert.equal(h.tools.restrictCalls.length, 1)
  assert.deepEqual(h.tools.restrictCalls[0].deny, ['alpha', 'beta'])
  let visible = h.tools.visible('agent-a')
  assert.ok(!visible.includes('alpha') && !visible.includes('beta'))
  assert.ok(visible.includes('gamma') && visible.includes('thirdparty_lazy'))
  assert.equal(h.tools.undoCalls.length, 0)

  // disable is the same explicit hide action; an unchanged signature does nothing.
  result = await h.call({ action: 'disable', names: ['alpha', 'beta'] }, agent)
  assert.equal(result.action, 'disable')
  assert.deepEqual(result.hidden, ['alpha', 'beta'])
  assert.deepEqual(result.enabled, [])
  assert.equal(h.tools.restrictCalls.length, 1)
  assert.equal(h.tools.undoCalls.length, 0)

  // enable installs the narrower deny first, then lifts the widened layer.
  result = await h.call({ action: 'enable', names: ['alpha'] }, agent)
  assert.equal(result.action, 'enable')
  assert.deepEqual(result.names, ['alpha'])
  assert.equal(result.total, 2)
  assert.deepEqual(result.hidden, ['beta'])
  assert.deepEqual(result.enabled, ['alpha'])
  assert.equal(h.tools.restrictCalls.length, 2)
  assert.equal(h.tools.undoCalls.length, 1)
  assert.deepEqual(h.tools.restrictCalls[1].deny, ['beta'])
  let layers = h.tools.activeLayers('agent-a')
  assert.equal(layers.length, 1)
  assert.deepEqual(layers[0].denyNames, ['beta'])
  visible = h.tools.visible('agent-a')
  assert.ok(visible.includes('alpha') && !visible.includes('beta'))

  // Re-enabling an already released name is idempotent.
  result = await h.call({ action: 'enable', names: [' alpha ', 'alpha'] }, agent)
  assert.deepEqual(result.names, ['alpha'])
  assert.deepEqual(result.enabled, ['alpha'])
  assert.equal(h.tools.restrictCalls.length, 2)
  assert.equal(h.tools.undoCalls.length, 1)

  // disable moves a released name back into hidden and out of enabled.
  result = await h.call({ action: 'disable', names: ['alpha'] }, agent)
  assert.equal(result.total, 2)
  assert.deepEqual(result.hidden, ['alpha', 'beta'])
  assert.deepEqual(result.enabled, [])
  assert.equal(h.tools.restrictCalls.length, 3)
  assert.equal(h.tools.undoCalls.length, 2)
  visible = h.tools.visible('agent-a')
  assert.ok(!visible.includes('alpha') && !visible.includes('beta'))

  // Releasing every name lifts the last undo and installs no empty restriction.
  result = await h.call({ action: 'enable', names: ['beta', 'alpha'] }, agent)
  assert.deepEqual(result.names, ['alpha', 'beta'])
  assert.equal(result.total, 2)
  assert.deepEqual(result.hidden, [])
  assert.deepEqual(result.enabled, ['alpha', 'beta'])
  assert.equal(h.tools.restrictCalls.length, 3)
  assert.equal(h.tools.undoCalls.length, 3)
  assert.equal(h.tools.activeLayers('agent-a').length, 0)
  assert.deepEqual(h.tools.visible('agent-a'), ['alpha', 'beta', 'gamma', 'thirdparty_lazy'])
  assert.ok(h.tools.allLayers.every(layer => layer.active === false))

  const status = await h.status()
  assert.equal(status.agents[0].error, null)
  assert.equal(status.agents[0].total, 2)
  assert.deepEqual(status.agents[0].hidden, [])
  assert.deepEqual(status.agents[0].enabled, ['alpha', 'beta'])
})

test('session isolation keeps one session hidden and released state out of another', async () => {
  const h = new Harness()
  const a = h.makeAgent('agent-a', { sessionId: 'session-a' })
  const b = h.makeAgent('agent-b', { sessionId: 'session-b' })
  h.launch(await loadActivate())

  let result = await h.call({ action: 'hide', names: ['alpha'] }, a)
  assert.deepEqual(result.hidden, ['alpha'])
  assert.equal(h.tools.restrictCalls.length, 1)
  assert.equal(callsFor(h, 'agent-a').length, 1)
  assert.equal(callsFor(h, 'agent-b').length, 0)
  assert.ok(!h.tools.visible('agent-a').includes('alpha'))
  assert.ok(h.tools.visible('agent-b').includes('alpha'))
  assert.equal((await h.call({ action: 'list' }, b)).total, 0)

  result = await h.call({ action: 'hide', names: ['alpha'] }, b)
  assert.deepEqual(result.hidden, ['alpha'])
  assert.equal(h.tools.restrictCalls.length, 2)
  assert.deepEqual(callsFor(h, 'agent-b')[0].deny, ['alpha'])

  result = await h.call({ action: 'enable', names: ['alpha'] }, b)
  assert.deepEqual(result.hidden, [])
  assert.deepEqual(result.enabled, ['alpha'])
  assert.equal(undosFor(h, 'agent-a').length, 0)
  assert.equal(undosFor(h, 'agent-b').length, 1)
  assert.ok(h.tools.visible('agent-b').includes('alpha'))
  assert.ok(!h.tools.visible('agent-a').includes('alpha'))

  const status = await h.status()
  const rowA = status.agents.find(row => row.agentId === 'agent-a')
  const rowB = status.agents.find(row => row.agentId === 'agent-b')
  assert.deepEqual(rowA.hidden, ['alpha'])
  assert.deepEqual(rowA.enabled, [])
  assert.deepEqual(rowB.hidden, [])
  assert.deepEqual(rowB.enabled, ['alpha'])
})

test('an explicit hide of a future name is carried by the deny layer when it registers later', async () => {
  const h = new Harness()
  const a = h.makeAgent('agent-a', { sessionId: 'session-a' })
  const b = h.makeAgent('agent-b', { sessionId: 'session-b' })
  h.launch(await loadActivate())

  let result = await h.call({ action: 'hide', names: ['future_tool'] }, a)
  assert.deepEqual(result.hidden, ['future_tool'])
  assert.equal(h.tools.restrictCalls.length, 1)
  assert.deepEqual(h.tools.activeLayers('agent-a')[0].denyNames, ['future_tool'])
  assert.ok(!h.tools.entries.has('future_tool'))

  const removeLate = h.tools.register(dummyTool('future_tool'))
  h.root.emit('tools/change')
  assert.ok(h.tools.entries.has('future_tool'))
  assert.equal(h.tools.restrictCalls.length, 1, 'same policy signature needs no new layer')
  assert.equal(h.tools.undoCalls.length, 0)
  assert.ok(!h.tools.visible('agent-a').includes('future_tool'))
  assert.ok(h.tools.visible('agent-b').includes('future_tool'))
  assert.deepEqual((await h.call({ action: 'list' }, a)).hidden, ['future_tool'])

  result = await h.call({ action: 'enable', names: ['future_tool'] }, a)
  assert.deepEqual(result.hidden, [])
  assert.deepEqual(result.enabled, ['future_tool'])
  assert.ok(h.tools.visible('agent-a').includes('future_tool'))
  assert.equal(h.tools.activeLayers('agent-a').length, 0)
  assert.equal(typeof removeLate, 'function')
})

test('policy changes sync every same-session agent with finite install-before-lift reentry', async () => {
  const h = new Harness()
  const a1 = h.makeAgent('a1', { sessionId: 'shared' })
  const a2 = h.makeAgent('a2', { sessionId: 'shared' })
  h.makeAgent('other', { sessionId: 'other' })
  h.launch(await loadActivate())

  // A model call through either agent updates both agents of the shared session.
  let result = await h.call({ action: 'hide', names: ['alpha'] }, a1)
  assert.deepEqual(result.hidden, ['alpha'])
  for (const id of ['a1', 'a2']) {
    assert.equal(callsFor(h, id).length, 1)
    assert.equal(undosFor(h, id).length, 0)
    assert.deepEqual(h.tools.activeLayers(id).map(layer => layer.denyNames), [['alpha']])
    assert.ok(!h.tools.visible(id).includes('alpha'))
    assert.ok(h.tools.visible(id).includes('beta'))
  }
  assert.equal(callsFor(h, 'other').length, 0)
  assert.ok(h.tools.visible('other').includes('alpha'))

  result = await h.call({ action: 'hide', names: ['beta', 'alpha'] }, a2)
  assert.deepEqual(result.names, ['alpha', 'beta'])
  for (const id of ['a1', 'a2']) {
    assert.equal(callsFor(h, id).length, 2, 'one new restrict(), no storm')
    assert.equal(undosFor(h, id).length, 1, 'exactly the previous undo ran once')
    assert.equal(h.tools.activeLayers(id).length, 1)
    assert.deepEqual(h.tools.activeLayers(id)[0].denyNames, ['alpha', 'beta'])
    const firstLayer = undosFor(h, id)[0].layerId
    const ops = h.tools.ops.filter(op => op.agentId === id)
    const indexOfNew = ops.findIndex(op => op.type === 'restrict' && op.deny.join(',') === 'alpha,beta')
    const indexOfOldUndo = ops.findIndex(op => op.type === 'undo' && op.layerId === firstLayer)
    assert.ok(indexOfNew >= 0 && indexOfOldUndo > indexOfNew, 'new layer installed before old layer lifted')
    assert.equal(ops[indexOfNew].activeAfter, 2, 'both layers overlap during the handoff')
    assert.equal(ops[indexOfOldUndo].activeBefore, 2)
  }
  assert.equal(callsFor(h, 'other').length, 0)

  // enable: install the narrower deny first, then release the previous layer.
  result = await h.call({ action: 'enable', names: ['alpha'] }, a1)
  assert.deepEqual(result.hidden, ['beta'])
  assert.deepEqual(result.enabled, ['alpha'])
  for (const id of ['a1', 'a2']) {
    assert.equal(callsFor(h, id).length, 3)
    assert.equal(undosFor(h, id).length, 2)
    assert.equal(h.tools.activeLayers(id).length, 1)
    assert.deepEqual(h.tools.activeLayers(id)[0].denyNames, ['beta'])
    const visible = h.tools.visible(id)
    assert.ok(visible.includes('alpha') && !visible.includes('beta'))
  }

  // Unrelated tools/change notifications and repeated no-op events stay no-ops.
  const beforeCalls = h.tools.restrictCalls.length
  const beforeUndos = h.tools.undoCalls.length
  for (let i = 0; i < 12; i++) h.root.emit('tools/change')
  result = await h.call({ action: 'disable', names: ['alpha', 'beta'] }, a2)
  assert.deepEqual(result.hidden, ['alpha', 'beta'])
  for (const id of ['a1', 'a2']) {
    assert.equal(callsFor(h, id).length, 4)
    assert.equal(undosFor(h, id).length, 3)
    assert.equal(h.tools.activeLayers(id).length, 1)
    assert.deepEqual(h.tools.activeLayers(id)[0].denyNames, ['alpha', 'beta'])
  }
  assert.equal(h.tools.activeLayers('other').length, 0)

  // Release everything: no new layer, only the final undo for each agent.
  result = await h.call({ action: 'enable', names: ['alpha', 'beta'] }, a1)
  assert.deepEqual(result.hidden, [])
  assert.deepEqual(result.enabled, ['alpha', 'beta'])
  for (const id of ['a1', 'a2']) {
    assert.equal(callsFor(h, id).length, 4)
    assert.equal(undosFor(h, id).length, 4)
    assert.equal(h.tools.activeLayers(id).length, 0)
  }
  assert.ok(h.tools.restrictCalls.length <= beforeCalls + 4)
  assert.ok(h.tools.undoCalls.length >= beforeUndos)
  assert.ok(h.tools.allLayers.every(layer => layer.active === false), 'every superseded undo was released')
  const undoIds = h.tools.undoCalls.map(call => call.layerId)
  assert.equal(new Set(undoIds).size, undoIds.length, 'each layer undo is idempotent and called once')
})

test('root tools/change fan-out stays flat and linear across many same-session agents', async () => {
  const h = new Harness()
  const count = 32
  const agents = Array.from({ length: count }, (_, index) => h.makeAgent(`agent-${index}`, { sessionId: 'shared' }))
  h.launch(await loadActivate())

  let result = await h.call({ action: 'hide', names: ['alpha'] }, agents[0])
  assert.deepEqual(result.hidden, ['alpha'])
  assert.equal(h.tools.restrictCalls.length, count, 'one layer per agent, nothing recursive')
  for (const agent of agents) {
    assert.equal(callsFor(h, agent.id).length, 1)
    assert.equal(h.tools.activeLayers(agent.id).length, 1)
    assert.deepEqual(h.tools.activeLayers(agent.id)[0].denyNames, ['alpha'])
  }

  result = await h.call({ action: 'hide', names: ['alpha', 'beta'] }, agents[17])
  assert.deepEqual(result.hidden, ['alpha', 'beta'])
  assert.equal(h.tools.restrictCalls.length, count * 2)
  assert.equal(h.tools.undoCalls.length, count)
  for (const agent of agents) {
    assert.equal(callsFor(h, agent.id).length, 2)
    assert.equal(undosFor(h, agent.id).length, 1)
    assert.equal(h.tools.activeLayers(agent.id).length, 1)
    assert.deepEqual(h.tools.activeLayers(agent.id)[0].denyNames, ['alpha', 'beta'])
  }

  result = await h.call({ action: 'enable', names: ['alpha', 'beta'] }, agents.at(-1))
  assert.deepEqual(result.hidden, [])
  assert.deepEqual(result.enabled, ['alpha', 'beta'])
  assert.equal(h.tools.restrictCalls.length, count * 2, 'releasing all names installs nothing')
  assert.equal(h.tools.undoCalls.length, count * 2)
  for (const agent of agents) {
    assert.equal(h.tools.activeLayers(agent.id).length, 0)
    assert.ok(h.tools.visible(agent.id).includes('alpha'))
    assert.ok(h.tools.visible(agent.id).includes('beta'))
  }
  assert.ok(h.tools.allLayers.every(layer => layer.active === false))
})

test('restrict() errors keep the previous lock/applied, record st.error, and retry later', async () => {
  const h = await launch({ existing: ['agent-a'] })
  const agent = h.agentsMap.get('agent-a')

  await h.call({ action: 'hide', names: ['alpha'] }, agent)
  const firstLayer = h.tools.activeLayers('agent-a')[0].id
  assert.deepEqual(h.tools.activeLayers('agent-a')[0].denyNames, ['alpha'])

  h.tools.failNextRestrict = new Error('injected restrict failure')
  let result = await h.call({ action: 'hide', names: ['alpha', 'beta'] }, agent)
  assert.equal(result.hidden.includes('alpha') && result.hidden.includes('beta'), true, 'policy records the explicit request')
  assert.match(result.error, /injected restrict failure/)
  assert.equal(h.tools.restrictCalls.length, 2)
  assert.equal(h.tools.restrictCalls[1].outcome, 'threw')
  assert.equal(h.tools.undoCalls.length, 0, 'old lock was neither lifted nor replaced')
  assert.deepEqual(h.tools.activeLayers('agent-a').map(layer => layer.id), [firstLayer])
  assert.ok(!h.tools.visible('agent-a').includes('alpha'))
  assert.ok(h.tools.visible('agent-a').includes('beta'))
  let status = await h.status()
  assert.match(status.agents[0].error, /injected restrict failure/)
  assert.deepEqual(status.agents[0].hidden, ['alpha', 'beta'])
  assert.equal(status.agents[0].total, 2)

  // A later tools/change retries the desired signature; success replaces the old layer.
  h.root.emit('tools/change')
  assert.equal(h.tools.restrictCalls.length, 3)
  assert.equal(h.tools.restrictCalls[2].outcome, 'installed')
  assert.equal(h.tools.undoCalls.length, 1)
  assert.equal(h.tools.undoCalls[0].layerId, firstLayer)
  assert.equal(h.tools.activeLayers('agent-a').length, 1)
  assert.deepEqual(h.tools.activeLayers('agent-a')[0].denyNames, ['alpha', 'beta'])
  assert.ok(!h.tools.visible('agent-a').includes('alpha'))
  assert.ok(!h.tools.visible('agent-a').includes('beta'))
  status = await h.status()
  assert.equal(status.agents[0].error, null)

  // A non-function return is also a failure: no adoption, no lift, visible error, retried later.
  h.tools.returnNonFunction = 1
  result = await h.call({ action: 'hide', names: ['alpha', 'beta', 'gamma'] }, agent)
  assert.match(result.error, /disposer|function/i)
  assert.equal(h.tools.restrictCalls.length, 4)
  assert.equal(h.tools.restrictCalls[3].outcome, 'non-function')
  assert.equal(h.tools.undoCalls.length, 1)
  assert.deepEqual(h.tools.activeLayers('agent-a').map(layer => layer.denyNames), [['alpha', 'beta']])
  assert.ok(h.tools.visible('agent-a').includes('gamma'))
  status = await h.status()
  assert.match(status.agents[0].error, /disposer|function/i)

  h.root.emit('tools/change')
  assert.equal(h.tools.restrictCalls.length, 5)
  assert.equal(h.tools.restrictCalls[4].outcome, 'installed')
  assert.equal(h.tools.undoCalls.length, 2)
  assert.deepEqual(h.tools.activeLayers('agent-a').map(layer => layer.denyNames), [['alpha', 'beta', 'gamma']])
  assert.ok(!h.tools.visible('agent-a').includes('gamma'))
  status = await h.status()
  assert.equal(status.agents[0].error, null)
})

test('apply absorbs an initial restrict failure and reports it through status', async () => {
  const h = await launch({ existing: ['agent-a'] })
  const first = h.agentsMap.get('agent-a')
  await h.call({ action: 'hide', names: ['alpha'] }, first)
  h.disposeAgent('agent-a') // policy stays per session; fiber and lock are gone
  assert.equal(h.tools.activeLayers('agent-a').length, 0)
  assert.ok(h.tools.visible('agent-a').includes('alpha'))

  h.tools.failNextRestrict = new Error('mount-time restrict failure')
  let readded
  assert.doesNotThrow(() => { readded = h.addAgent('agent-a') }, 'plugin.apply must not throw into Cordis')
  assert.notEqual(readded, first)
  assert.equal(h.tools.restrictCalls.at(-1).outcome, 'threw')
  assert.equal(h.tools.activeLayers('agent-a').length, 0, 'the old lock was already revoked on dispose')
  assert.ok(h.tools.visible('agent-a').includes('alpha'))
  let status = await h.status()
  assert.match(status.agents[0].error, /mount-time restrict failure/)
  assert.deepEqual(status.agents[0].hidden, ['alpha'])

  // The failed startup stays alive for retry; the policy was never lost.
  h.root.emit('tools/change')
  assert.equal(h.tools.restrictCalls.at(-1).outcome, 'installed')
  assert.deepEqual(h.tools.activeLayers('agent-a').map(layer => layer.denyNames), [['alpha']])
  assert.ok(!h.tools.visible('agent-a').includes('alpha'))
  status = await h.status()
  assert.equal(status.agents[0].error, null)
})

test('invalid, protected and excluded names are rejected atomically without touching policy', async () => {
  const h = await launch({ existing: ['agent-a'] })
  const agent = h.agentsMap.get('agent-a')
  await h.call({ action: 'hide', names: ['alpha'] }, agent)
  const snapshot = async () => ({
    policy: await h.call({ action: 'list' }, agent),
    calls: h.tools.restrictCalls.length,
    undos: h.tools.undoCalls.length,
    layers: h.tools.activeLayers('agent-a').map(layer => layer.id),
  })
  const baseline = await snapshot()

  const blocked = [
    'run_code', 'apply_patch', 'hub_tools', 'tool_list', 'tool_switch', 'thirdparty_lazy',
    'bash', 'read', 'write', 'glob', 'grep', 'ask_user_question', 'document_render',
    'document_convert', 'terminal_open', 'interrupt_agent', 'session_send_message',
    'list_workspace', 'load_workspace_dependencies', 'change_host', 'list_host', 'user_terminal_read',
    'ralph', 'plugin_market', 'cordis_inspect', 'im_send', 'lsp', 'stagehand_act', 'exit_worktree',
    'cua', 'mcp__anything__tool', 'mcp__srv__load_tools', 'computer_use', 'computer_screenshot',
    'cua_browser', 'windows_computer_use_click', 'screen_capture', 'window_list',
  ]
  for (const name of blocked) {
    const result = await h.call({ action: 'hide', names: ['unmanaged_probe', name] }, agent)
    assert.match(result.error, /protected or excluded/i, name)
    assert.ok(result.error.includes(name), `error should name ${name}`)
    assert.equal(result.hidden, undefined, 'an error response must not claim a policy mutation')
    assert.deepEqual(await snapshot(), baseline, `${name} must not change policy or masks`)
  }

  // A protected name anywhere rejects the whole enable/disable request too.
  let result = await h.call({ action: 'enable', names: ['alpha', 'run_code'] }, agent)
  assert.match(result.error, /protected or excluded/i)
  assert.deepEqual(await snapshot(), baseline)
  result = await h.call({ action: 'disable', names: ['beta', 'mcp__server__tool'] }, agent)
  assert.match(result.error, /protected or excluded/i)
  assert.deepEqual(await snapshot(), baseline)

  const malformed = [
    { action: 'hide' },
    { action: 'hide', names: [] },
    { action: 'hide', names: 'beta' },
    { action: 'hide', names: ['beta', ''] },
    { action: 'hide', names: ['beta', '   '] },
    { action: 'hide', names: ['beta', 42] },
    { action: 'hide', names: ['beta', null] },
    { action: 'enable', names: ['alpha', 'beta', '   '] },
    { action: 'disable', names: ['beta', {}] },
  ]
  for (const args of malformed) {
    const outcome = await h.call(args, agent)
    assert.equal(typeof outcome.error, 'string', JSON.stringify(args))
    assert.equal(outcome.hidden, undefined)
    assert.deepEqual(await snapshot(), baseline, JSON.stringify(args))
  }

  for (const args of [{}, { action: 'toggle', names: ['beta'] }, { action: 42 }, null, 'list']) {
    const outcome = await h.call(args, agent)
    assert.match(outcome.error, /action must be one of/i)
    assert.deepEqual(await snapshot(), baseline)
  }
})

test('execute without an agent session returns an error and never changes state', async () => {
  const h = await launch({ existing: ['agent-a'] })
  const tool = h.hostTool()
  for (const exec of [undefined, null, {}, { agent: null }]) {
    const result = await tool.execute({ action: 'list' }, exec)
    assert.match(result.error, /agent session/i)
  }
  const result = await tool.execute({ action: 'hide', names: ['alpha'] }, {})
  assert.match(result.error, /agent session/i)
  assert.equal(h.tools.restrictCalls.length, 0)
  assert.equal((await h.call({ action: 'list' }, h.agentsMap.get('agent-a'))).total, 0)
})

test('agent dispose revokes its lock, same-process resume reuses policy, onDispose cleans all and relaunch resets', async () => {
  const activate = await loadActivate()
  const h = new Harness()
  const a = h.makeAgent('agent-a')
  const b = h.makeAgent('agent-b')
  h.launch(activate)

  await h.call({ action: 'hide', names: ['alpha'] }, a)
  await h.call({ action: 'hide', names: ['beta'] }, b)
  assert.deepEqual(h.tools.activeLayers('agent-a').map(layer => layer.denyNames), [['alpha']])
  assert.deepEqual(h.tools.activeLayers('agent-b').map(layer => layer.denyNames), [['beta']])

  h.disposeAgent('agent-a')
  const oldFiber = h.fibers.find(entry => entry.agentId === 'agent-a').fiber
  assert.equal(oldFiber.disposed, true)
  assert.equal(oldFiber.disposeCount, 1)
  assert.equal(h.tools.activeLayers('agent-a').length, 0)
  assert.equal(undosFor(h, 'agent-a').length, 1)
  assert.ok(h.tools.visible('agent-a').includes('alpha'))
  assert.deepEqual(h.tools.activeLayers('agent-b').map(layer => layer.denyNames), [['beta']], 'other session untouched')
  assert.equal(h.root.listenerCount('agent/created'), 1)
  assert.equal(h.root.listenerCount('agent/disposed'), 1)
  assert.equal(h.root.listenerCount('tools/change'), 1)

  // A fresh agent for the same session in this process sees the in-memory policy again.
  const resumed = h.addAgent('agent-a')
  assert.notEqual(resumed, a)
  assert.deepEqual(h.tools.activeLayers('agent-a').map(layer => layer.denyNames), [['alpha']])
  assert.ok(!h.tools.visible('agent-a').includes('alpha'))
  assert.equal(callsFor(h, 'agent-a').length, 2)
  let status = await h.status()
  assert.equal(status.agents.length, 2)
  assert.ok(status.agents.every(row => row.error === null))
  assert.deepEqual(status.agents.find(row => row.agentId === 'agent-a').hidden, ['alpha'])
  assert.deepEqual(status.agents.find(row => row.agentId === 'agent-b').hidden, ['beta'])

  const callsBeforeDispose = h.tools.restrictCalls.length
  const undoBeforeDispose = h.tools.undoCalls.length
  h.disposeApi()

  assert.equal(h.tools.entries.has('thirdparty_lazy'), false, 'root tool registration was released')
  assert.equal(h.root.listenerCount('agent/created'), 0)
  assert.equal(h.root.listenerCount('agent/disposed'), 0)
  assert.equal(h.root.listenerCount('tools/change'), 0)
  assert.equal(h.tools.activeLayers('agent-a').length, 0)
  assert.equal(h.tools.activeLayers('agent-b').length, 0)
  assert.ok(h.tools.allLayers.every(layer => layer.active === false))
  assert.ok(h.fibers.every(entry => entry.fiber.disposed === true), 'every mounted mask fiber was disposed')
  assert.equal(h.tools.undoCalls.length, undoBeforeDispose + 2)
  assert.equal(h.tools.restrictCalls.length, callsBeforeDispose, 'dispose only lifts, never installs')

  // Disposers are single-shot; calling the recorded callback again changes nothing and does not throw.
  const logsBefore = h.logs.length
  assert.doesNotThrow(() => h.lastDisposers[0]())
  assert.equal(h.tools.undoCalls.length, undoBeforeDispose + 2)
  assert.equal(h.logs.length, logsBefore)

  // Relaunch is a fresh in-memory policy; existing agents are mounted but nothing is restricted.
  h.launch(activate)
  assert.equal(h.tools.entries.has('thirdparty_lazy'), true)
  assert.equal(h.currentDisposers.length, 1)
  assert.equal(h.root.listenerCount('agent/created'), 1)
  assert.equal(h.root.listenerCount('tools/change'), 1)
  assert.equal(h.tools.restrictCalls.length, callsBeforeDispose, 'empty relaunch policy installs no layer')
  assert.equal(h.tools.activeLayers('agent-a').length, 0)
  assert.equal(h.tools.activeLayers('agent-b').length, 0)
  const listed = await h.call({ action: 'list' }, resumed)
  assert.equal(listed.total, 0)
  assert.deepEqual(listed.hidden, [])
  assert.deepEqual(listed.enabled, [])
  assert.deepEqual(h.tools.visible('agent-a'), ['alpha', 'beta', 'gamma', 'thirdparty_lazy'])
  status = await h.status()
  assert.equal(status.agents.length, 2)
  assert.ok(status.agents.every(row => row.error === null && row.total === 0 && row.hidden.length === 0))
})
