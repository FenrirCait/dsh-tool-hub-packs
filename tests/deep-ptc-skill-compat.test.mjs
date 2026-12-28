import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const HOST_URL = new URL('../packs/deep-ptc-skill-compat/host.mjs', import.meta.url)
const MANIFEST_URL = new URL('../packs/deep-ptc-skill-compat/manifest.json', import.meta.url)
const TOOLHUB_REGISTRY_URL = new URL('../../dsh-tool-hub/dist/host/skill-visibility.js', import.meta.url)
const activate = (await import(HOST_URL.href)).default
const ORIGINAL_FETCH = globalThis.fetch
const HAD_DSH_HOME = Object.hasOwn(process.env, 'DSH_HOME')
const ORIGINAL_DSH_HOME = process.env.DSH_HOME
const temporaryHomes = []
const STATUS_OP = 'deep-ptc-skill-compat.status'
const ROUTE = '/deep-ptc/skills/list'

let optionalRegistry
try {
  optionalRegistry = existsSync(TOOLHUB_REGISTRY_URL) ? await import(TOOLHUB_REGISTRY_URL.href) : undefined
} catch {
  optionalRegistry = undefined
}

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH
  if (HAD_DSH_HOME) process.env.DSH_HOME = ORIGINAL_DSH_HOME
  else delete process.env.DSH_HOME
  for (const dir of temporaryHomes.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempHome() {
  const dir = mkdtempSync(join(tmpdir(), 'deep-ptc-skill-compat-'))
  temporaryHomes.push(dir)
  return dir
}

function cachePath(home) {
  return join(home, 'storages', 'deep-ptc-skills', 'skills.json')
}

function writeCache(home, content) {
  const file = cachePath(home)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  return file
}

function snapshot(file) {
  return {
    bytes: Buffer.from(readFileSync(file)),
    mtimeNs: statSync(file, { bigint: true }).mtimeNs,
    size: statSync(file).size,
    entries: readdirSync(dirname(file)).sort(),
  }
}

function assertUntouched(file, before) {
  const after = snapshot(file)
  assert.deepEqual(after.bytes, before.bytes, 'fallback must not modify file bytes')
  assert.equal(after.mtimeNs, before.mtimeNs, 'fallback must not change mtime')
  assert.equal(after.size, before.size, 'fallback must not change size')
  assert.deepEqual(after.entries, before.entries, 'fallback must not create sidecar/temporary files')
}

function mockFetch(handler) {
  const calls = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    calls.push({ url, init })
    return await handler(url, init)
  }
  return calls
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function activatePack(web) {
  const providers = []
  const disposers = []
  const registry = {
    register(provider) {
      providers.push(provider)
      return () => {
        const index = providers.indexOf(provider)
        if (index >= 0) providers.splice(index, 1)
      }
    },
  }
  const api = {
    id: 'deep-ptc-skill-compat',
    services: {
      get(name) {
        if (name === 'toolHub.skillVisibility') return registry
        if (name === 'webServer') return web
        return undefined
      },
    },
    onDispose(dispose) { disposers.push(dispose) },
  }
  const extension = activate(api)
  return { extension, provider: providers[0], providers, disposers }
}

const defaultWeb = () => ({ getOrigin() { return 'http://127.0.0.1:48211' } })

test('manifest is 1.1.0 API v2 and describes the read-only fallback honestly', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_URL, 'utf8'))
  assert.equal(manifest.id, 'deep-ptc-skill-compat')
  assert.equal(manifest.version, '1.1.0')
  assert.equal(manifest.apiVersion, 2)
  assert.equal(manifest.host, 'host.mjs')
  assert.match(manifest.name.zh, /路由优先/)
  assert.match(manifest.name.zh, /只读缓存/)
  assert.match(manifest.description.zh, /公开路由优先/)
  assert.match(manifest.description.zh, /只读/)
  assert.match(manifest.description.zh, /绝不写入/)
  assert.match(manifest.description.en, /never writes/i)
})

test('route success is preferred, keeps the original mapping, and never reads storage', async () => {
  const home = tempHome()
  process.env.DSH_HOME = home
  // If the implementation touched storage this corrupt file would make the route succeed? fail.
  const file = writeCache(home, '{"this is": not valid JSON')
  const before = snapshot(file)
  const web = {
    getOrigin() {
      assert.equal(this, web, 'getOrigin must be called with webServer as receiver')
      return 'http://127.0.0.1:48211'
    },
    listenedPort: 1111,
    config: { port: 2222 },
    server: { address() { return { port: 3333 } } },
  }
  const { extension, provider, disposers } = activatePack(web)
  assert.deepEqual(Object.keys(provider).sort(), ['id', 'list'], 'provider exposes only id/list')

  const calls = mockFetch(async () => json({
    skills: [
      { name: 'alpha', hidden: false, modelInvocable: true, source: 'bundled', provider: 'filesystem' },
      { name: 'beta', hidden: true, modelInvocable: false, source: 'runtime', provider: 'runtime' },
      { name: 'gamma', modelInvocable: false, source: 'custom', provider: '' },
      { name: 'delta', source: 'plugin', provider: 'dsh-deep-ptc-mode', feature: 'conversationCards', locked: true },
      { name: '', hidden: true },
      null,
      'not-a-row',
    ],
    hidden: ['alpha'],
    origin: 'live',
  }))
  const expected = [
    { name: 'alpha', hidden: true, modelInvocable: true, source: 'bundled', provider: 'filesystem' },
    { name: 'beta', hidden: true, modelInvocable: false, source: 'runtime', provider: 'runtime' },
    { name: 'gamma', hidden: false, modelInvocable: false, source: 'custom' },
    { name: 'delta', hidden: false, modelInvocable: true, source: 'plugin', provider: 'dsh-deep-ptc-mode' },
  ]
  assert.deepEqual(await provider.list(), expected)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:48211' + ROUTE)
  assert.equal(calls[0].init.method, 'GET')
  assert.ok(calls[0].init.signal instanceof AbortSignal)
  assert.equal(calls[0].init.headers, undefined, 'the pack must not add credentials or headers')

  const status = await extension.handlers[STATUS_OP]()
  assert.deepEqual(status, {
    ok: true,
    provider: 'deep-ptc',
    origin: 'http://127.0.0.1:48211',
    registered: true,
    count: 4,
    hidden: 2,
    mode: 'route',
    degraded: false,
    warning: null,
    error: null,
  })
  assert.equal(calls.length, 2)
  assertUntouched(file, before)
  assert.equal(disposers.length, 1)
})

test('getOrigin wins over every legacy port field and keeps its receiver', async () => {
  const home = tempHome()
  process.env.DSH_HOME = home
  const web = {
    label: 'bound receiver',
    getOrigin() {
      assert.equal(this, web)
      assert.equal(this.label, 'bound receiver')
      return 'https://[::1]:4567/'
    },
    listenedPort: 1111,
    config: { port: 2222 },
    server: { address() { return { port: 3333 } } },
  }
  const { provider } = activatePack(web)
  const calls = mockFetch(async () => json({ skills: [], hidden: [] }))
  assert.deepEqual(await provider.list(), [])
  assert.equal(calls[0].url, 'https://[::1]:4567' + ROUTE)
})

test('legacy port fields are fallbacks when getOrigin is absent, invalid or throws', async (t) => {
  process.env.DSH_HOME = tempHome()
  let web
  const cases = [
    ['listenedPort', () => ({ getOrigin() { throw new Error('not bound yet') }, listenedPort: 4101, config: { port: 4102 }, server: { address() { return { port: 4103 } } } }), 'http://127.0.0.1:4101'],
    ['config.port', () => ({ getOrigin() { return '' }, listenedPort: 'bad', config: { port: 4201 }, server: { address() { return { port: 4202 } } } }), 'http://127.0.0.1:4201'],
    ['server.address', () => {
      const server = { address() { assert.equal(this, server, 'server.address receiver is retained'); return { port: 4301 } } }
      return { getOrigin() { return 'file:///tmp/not-http' }, listenedPort: 0, config: { port: 0 }, server }
    }, 'http://127.0.0.1:4301'],
  ]
  for (const [name, makeWeb, expected] of cases) {
    await t.test(name, async () => {
      web = makeWeb()
      const { provider } = activatePack(web)
      const calls = mockFetch(async () => json({ skills: [], hidden: [] }))
      await provider.list()
      assert.equal(calls[0].url, expected + ROUTE)
    })
  }
})

test('HTTP 401 falls back to normalized read-only storage, reports degraded, and preserves bytes/mtime', async () => {
  const home = tempHome()
  process.env.DSH_HOME = home
  const file = writeCache(home, {
    v: 1,
    hidden: ['alpha', 'ghost', 'ghost', 'bad name', 42, null, 'alpha'],
    known: [
      { name: 'alpha', description: 'first wins', source: ' user-dsh ', provider: ' filesystem ', modelInvocable: true },
      { name: 'alpha', description: 'duplicate ignored', source: 'other', provider: 'other', modelInvocable: false },
      { name: 'beta', source: 'project', provider: '', modelInvocable: false },
      { name: 'gamma', source: '   ', provider: ' runtime ', modelInvocable: 'true' },
      { name: 'zeta', source: '\tuser\u0000', provider: 'p', modelInvocable: true },
      { name: 'bad name', source: 'x', modelInvocable: true },
      null,
      'not-a-row',
      { name: 7, source: 'x', modelInvocable: true },
    ],
    updatedAt: 12345,
  })
  const before = snapshot(file)
  const { extension, provider } = activatePack(defaultWeb())
  const calls = mockFetch(async () => new Response('unauthorized', { status: 401 }))

  const expected = [
    { name: 'alpha', hidden: true, modelInvocable: true, source: 'user-dsh', provider: 'filesystem' },
    { name: 'beta', hidden: false, modelInvocable: false, source: 'project' },
    { name: 'gamma', hidden: false, modelInvocable: false, source: 'unknown', provider: 'runtime' },
    { name: 'zeta', hidden: false, modelInvocable: true, source: 'user', provider: 'p' },
    { name: 'ghost', hidden: true, modelInvocable: false, source: 'deep-ptc-cache' },
  ]
  assert.deepEqual(await provider.list(), expected)
  assert.equal(calls.length, 1)

  const status = await extension.handlers[STATUS_OP]()
  assert.equal(status.ok, true)
  assert.equal(status.provider, 'deep-ptc')
  assert.equal(status.origin, 'http://127.0.0.1:48211')
  assert.equal(status.registered, true)
  assert.equal(status.count, 5)
  assert.equal(status.hidden, 2)
  assert.equal(status.mode, 'storage')
  assert.equal(status.degraded, true)
  assert.equal(status.error, null)
  assert.match(status.warning, /HTTP 401/)
  assert.match(status.warning, /read-only local skills\.json storage cache/)
  assert.equal(calls.length, 2)
  assertUntouched(file, before)
})

test('missing skills.json is a valid empty fallback and creates nothing', async () => {
  const home = tempHome()
  process.env.DSH_HOME = home
  const file = cachePath(home)
  const { extension, provider } = activatePack(defaultWeb())
  mockFetch(async () => new Response('denied', { status: 401 }))
  assert.deepEqual(await provider.list(), [])
  assert.equal(existsSync(file), false, 'fallback must not create skills.json')
  assert.deepEqual(readdirSync(home), [], 'fallback must not create storage directories')
  const status = await extension.handlers[STATUS_OP]()
  assert.equal(status.ok, true)
  assert.equal(status.mode, 'storage')
  assert.equal(status.degraded, true)
  assert.equal(status.count, 0)
  assert.equal(status.hidden, 0)
  assert.equal(status.error, null)
  assert.match(status.warning, /HTTP 401/)
  assert.equal(existsSync(file), false)
  assert.deepEqual(readdirSync(home), [])
})

test('403, transport errors and malformed route payloads also fall back', async (t) => {
  const cases = [
    ['HTTP 403', async () => new Response('forbidden', { status: 403 }), /HTTP 403/],
    ['fetch rejection', async () => { throw new TypeError('connect ECONNREFUSED') }, /request failed.*ECONNREFUSED/],
    ['invalid route JSON', async () => new Response('{oops', { status: 200 }), /invalid JSON/],
    ['missing skills array', async () => json({ hidden: [] }), /no skills array/],
  ]
  for (const [name, response, pattern] of cases) {
    await t.test(name, async () => {
      const home = tempHome()
      process.env.DSH_HOME = home
      writeCache(home, {
        v: 1,
        hidden: ['saved'],
        known: [{ name: 'saved', source: 'user', provider: 'filesystem', modelInvocable: true }],
      })
      const { extension } = activatePack(defaultWeb())
      mockFetch(response)
      const status = await extension.handlers[STATUS_OP]()
      assert.equal(status.ok, true)
      assert.equal(status.mode, 'storage')
      assert.equal(status.degraded, true)
      assert.equal(status.error, null)
      assert.match(status.warning, pattern)
      assert.equal(status.count, 1)
      assert.equal(status.hidden, 1)
    })
  }
})

test('an unresolvable origin does not fetch and still uses the read-only cache', async () => {
  const home = tempHome()
  process.env.DSH_HOME = home
  writeCache(home, { v: 1, hidden: ['only-hidden'], known: [] })
  const { extension, provider } = activatePack({})
  const calls = mockFetch(async () => { throw new Error('must not fetch without an origin') })
  assert.deepEqual(await provider.list(), [
    { name: 'only-hidden', hidden: true, modelInvocable: false, source: 'deep-ptc-cache' },
  ])
  const status = await extension.handlers[STATUS_OP]()
  assert.equal(calls.length, 0)
  assert.equal(status.ok, true)
  assert.equal(status.mode, 'storage')
  assert.equal(status.degraded, true)
  assert.equal(status.origin, '')
  assert.equal(status.error, null)
  assert.match(status.warning, /origin is unavailable/)
  assert.match(status.warning, /read-only local skills\.json storage cache/)
})

test('corrupt JSON and unexpected shapes fail closed with both route and storage errors', async (t) => {
  const cases = [
    ['corrupt JSON', '{"hidden": [', /invalid JSON/i],
    ['root array', '[]', /unexpected skills\.json shape/i],
    ['root string', '"not-an-object"', /unexpected skills\.json shape/i],
    ['hidden wrong type', JSON.stringify({ v: 1, hidden: 'alpha', known: [] }), /unexpected skills\.json shape/i],
    ['known wrong type', JSON.stringify({ v: 1, hidden: [], known: {} }), /unexpected skills\.json shape/i],
  ]
  for (const [name, content, storagePattern] of cases) {
    await t.test(name, async () => {
      const home = tempHome()
      process.env.DSH_HOME = home
      const file = writeCache(home, content)
      const before = snapshot(file)
      const { extension, provider } = activatePack(defaultWeb())
      mockFetch(async () => new Response('unauthorized', { status: 401 }))

      await assert.rejects(provider.list(), (error) => {
        assert.match(error.message, /Deep PTC skill visibility unavailable/)
        assert.match(error.message, /HTTP 401/)
        assert.match(error.message, storagePattern)
        return true
      })
      const status = await extension.handlers[STATUS_OP]()
      assert.equal(status.ok, false, 'must not claim availability')
      assert.equal(status.mode, 'unavailable')
      assert.equal(status.degraded, true)
      assert.equal(status.count, 0)
      assert.equal(status.hidden, 0)
      assert.match(status.warning, /HTTP 401/)
      assert.match(status.warning, /storage fallback failed/)
      assert.match(status.warning, storagePattern)
      assert.match(status.error, /^Deep PTC skill visibility unavailable: /)
      assert.ok(status.error.endsWith(status.warning), 'combined error includes the route and storage warning in full')
      assert.match(status.error, /HTTP 401/)
      assert.match(status.error, /storage fallback failed/)
      assert.match(status.error, storagePattern)
      assertUntouched(file, before)
    })
  }
})

test('store normalization follows Deep PTC bounds and deduplication', async () => {
  const home = tempHome()
  process.env.DSH_HOME = home
  const hidden = ['same', 'same', ...Array.from({ length: 2100 }, (_, index) => 'extra-' + String(index))]
  const known = [
    { name: 'same', source: 's', provider: 'p', modelInvocable: true },
    ...Array.from({ length: 510 }, (_, index) => ({ name: 'known-' + String(index), modelInvocable: index === 0 })),
  ]
  writeCache(home, { v: 1, hidden, known })
  const { provider } = activatePack(defaultWeb())
  mockFetch(async () => new Response('unauthorized', { status: 401 }))
  const rows = await provider.list()
  // hidden keeps 'same' + extra-0..extra-1998 (2000); known keeps 'same' + known-0..known-498 (500).
  // 'same' overlaps, so the 500 known rows plus 1999 cached-only hidden rows total 2499.
  assert.equal(rows.length, 2499)
  assert.equal(rows[0].name, 'same')
  assert.equal(rows[0].hidden, true)
  assert.equal(rows[0].modelInvocable, true)
  assert.equal(rows[0].source, 's')
  assert.equal(rows[0].provider, 'p')
  assert.equal(rows[1].name, 'known-0')
  assert.equal(rows[1].modelInvocable, true)
  assert.equal(rows[2].name, 'known-1')
  assert.equal(rows[2].modelInvocable, false)
  assert.equal(rows[499].name, 'known-498')
  assert.equal(rows[500].name, 'extra-0')
  assert.equal(rows[500].hidden, true)
  assert.equal(rows[500].source, 'deep-ptc-cache')
  assert.equal(rows.some(row => row.name === 'known-499'), false, 'known is capped at 500 including same')
  assert.equal(rows.some(row => row.name === 'extra-1999'), false, 'hidden is capped at 2000 including same')
  assert.equal(new Set(rows.map(row => row.name)).size, rows.length)
})

test('optional integration: Tool Hub SkillVisibilityRegistry accepts route and storage rows', {
  skip: optionalRegistry === undefined ? 'dsh-tool-hub dist is not present beside this clone' : false,
}, async () => {
  const home = tempHome()
  process.env.DSH_HOME = home
  writeCache(home, {
    v: 1,
    hidden: ['alpha', 'ghost'],
    known: [
      { name: 'alpha', source: 'user', provider: 'filesystem', modelInvocable: true },
      { name: 'beta', source: 'bundled', provider: 'runtime', modelInvocable: false },
    ],
  })
  const registry = new optionalRegistry.SkillVisibilityRegistry()
  let disposeRegistered = false
  const extension = activate({
    id: 'deep-ptc-skill-compat',
    services: {
      get(name) {
        if (name === 'toolHub.skillVisibility') return registry
        if (name === 'webServer') return defaultWeb()
        return undefined
      },
    },
    onDispose(dispose) { disposeRegistered = typeof dispose === 'function' },
  })
  mockFetch(async () => new Response('unauthorized', { status: 401 }))

  const fallback = await registry.snapshot()
  assert.equal(fallback.provider, 'deep-ptc')
  assert.equal(fallback.available, true)
  assert.equal(fallback.canSet, false)
  assert.equal(fallback.error, null)
  assert.deepEqual(fallback.rows, [
    { name: 'alpha', hidden: true, modelInvocable: true, source: 'user', provider: 'filesystem' },
    { name: 'beta', hidden: false, modelInvocable: false, source: 'bundled', provider: 'runtime' },
    { name: 'ghost', hidden: true, modelInvocable: false, source: 'deep-ptc-cache' },
  ])

  mockFetch(async () => json({
    skills: [{ name: 'live', hidden: false, modelInvocable: true, source: 'bundled', provider: 'filesystem' }],
    hidden: [],
  }))
  const live = await registry.snapshot()
  assert.equal(live.available, true)
  assert.deepEqual(live.rows, [{ name: 'live', hidden: false, modelInvocable: true, source: 'bundled', provider: 'filesystem' }])
  assert.equal((await extension.handlers[STATUS_OP]()).mode, 'route')

  assert.equal(disposeRegistered, true, 'the registry disposer is handed to Tool Hub onDispose')
})
