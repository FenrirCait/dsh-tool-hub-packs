// Read-only bridge from Deep PTC's public skill route into Tool Hub's SkillVisibilityProvider.
// The route is tried first. If DSH admission (for example rc.5's required auth) or any other
// route failure blocks it, fall back to READING Deep PTC's persisted skills.json cache.
// This module never writes files, never supplies credentials and never logs on every snapshot.

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const SERVICE = 'toolHub.skillVisibility'
const PATH = '/deep-ptc/skills/list'
const FETCH_TIMEOUT_MS = 2500
const MAX_HIDDEN = 2000
const MAX_KNOWN = 500
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function text(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/gu, ' ').trim().slice(0, max) : ''
}

function skillName(value) {
  const name = text(value, 128)
  return SKILL_NAME.test(name) ? name : ''
}

function originOf(value) {
  if (typeof value !== 'string' || value.trim() === '') return ''
  let url
  try { url = new URL(value.trim()) } catch { return '' }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return ''
  if (url.pathname !== '/' && url.pathname !== '') return ''
  return url.origin
}

function baseUrl(api) {
  let web
  try { web = api.services?.get?.('webServer') } catch { web = undefined }
  if (web === null || typeof web !== 'object') return ''
  try {
    // Call as a method: rc.5 getOrigin() reads private state through its receiver.
    if (typeof web.getOrigin === 'function') {
      const preferred = originOf(web.getOrigin())
      if (preferred !== '') return preferred
    }
  } catch { /* fall through to the legacy port fields */ }
  const direct = Number(web.listenedPort)
  if (Number.isInteger(direct) && direct > 0 && direct < 65536) return 'http://127.0.0.1:' + direct
  const fromConfig = Number(web.config?.port)
  if (Number.isInteger(fromConfig) && fromConfig > 0 && fromConfig < 65536) return 'http://127.0.0.1:' + fromConfig
  try {
    const address = web.server?.address?.()
    const port = Number(address?.port)
    if (Number.isInteger(port) && port > 0 && port < 65536) return 'http://127.0.0.1:' + port
  } catch { /* fall through */ }
  return ''
}

async function readRoute(base) {
  if (base === '') throw new Error('Deep PTC web server origin is unavailable')
  let response
  try {
    response = await fetch(base + PATH, { method: 'GET', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  } catch (error) {
    throw new Error('Deep PTC skill route request failed: ' + errorText(error))
  }
  if (!response.ok) throw new Error('Deep PTC skill route answered HTTP ' + response.status)
  let data
  try { data = await response.json() } catch (error) {
    throw new Error('Deep PTC skill route returned invalid JSON: ' + errorText(error))
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.skills)) {
    throw new Error('Deep PTC skill route returned no skills array')
  }
  const hiddenNames = new Set(Array.isArray(data.hidden) ? data.hidden.filter(name => typeof name === 'string') : [])
  return data.skills
    .filter(skill => skill !== null && typeof skill === 'object' && typeof skill.name === 'string' && skill.name !== '')
    .map(skill => ({
      name: skill.name,
      hidden: hiddenNames.has(skill.name) || skill.hidden === true,
      modelInvocable: skill.modelInvocable !== false,
      ...(typeof skill.source === 'string' && skill.source !== '' ? { source: skill.source } : {}),
      ...(typeof skill.provider === 'string' && skill.provider !== '' ? { provider: skill.provider } : {}),
    }))
}

function storageFile() {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, 'storages', 'deep-ptc-skills', 'skills.json')
}

// Mirrors Deep PTC's normalizeKnown: valid unique names only, bounded, strict boolean policy.
function normalizeKnown(rows) {
  const known = []
  const seen = new Set()
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = skillName(row?.name)
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    known.push({
      name,
      description: text(row?.description, 500),
      source: text(row?.source, 40) || 'unknown',
      provider: text(row?.provider, 120),
      modelInvocable: row?.modelInvocable === true,
    })
    if (known.length >= MAX_KNOWN) break
  }
  return known
}

// Mirrors Deep PTC v1 store normalization. This reads only persisted preferences, not runtime locks.
function normalizeStore(value) {
  const hidden = []
  const seen = new Set()
  for (const row of Array.isArray(value?.hidden) ? value.hidden : []) {
    const name = skillName(row)
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    hidden.push(name)
    if (hidden.length >= MAX_HIDDEN) break
  }
  return { hidden, known: normalizeKnown(value?.known) }
}

function readStorageRows() {
  let raw
  try {
    raw = readFileSync(storageFile(), 'utf8')
  } catch (error) {
    // No saved preferences yet is a valid empty cache. Other I/O failures are real failures.
    if (error?.code === 'ENOENT') return []
    throw new Error('Deep PTC skill storage could not be read: ' + errorText(error))
  }
  let value
  try { value = JSON.parse(raw) } catch (error) {
    throw new Error('Deep PTC skill storage contains invalid JSON: ' + errorText(error))
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || ('hidden' in value && !Array.isArray(value.hidden))
    || ('known' in value && !Array.isArray(value.known))) {
    throw new Error('Deep PTC skill storage has an unexpected skills.json shape (expected v1 object with hidden and known arrays)')
  }
  const normalized = normalizeStore(value)
  const hidden = new Set(normalized.hidden)
  const knownNames = new Set()
  const rows = normalized.known.map(row => {
    knownNames.add(row.name)
    return {
      name: row.name,
      hidden: hidden.has(row.name),
      modelInvocable: row.modelInvocable === true,
      ...(typeof row.source === 'string' && row.source !== '' ? { source: row.source } : {}),
      ...(typeof row.provider === 'string' && row.provider !== '' ? { provider: row.provider } : {}),
    }
  })
  for (const name of normalized.hidden) {
    if (!knownNames.has(name)) rows.push({ name, hidden: true, modelInvocable: false, source: 'deep-ptc-cache' })
  }
  return rows
}

export default function activate(api) {
  let origin = ''
  let mode = 'unavailable'
  let warning = null
  let registered = false

  const provider = {
    id: 'deep-ptc',
    async list() {
      const base = baseUrl(api)
      origin = base
      let routeError
      try {
        const rows = await readRoute(base)
        mode = 'route'
        warning = null
        return rows
      } catch (failure) {
        routeError = errorText(failure)
      }
      try {
        const rows = readStorageRows()
        mode = 'storage'
        warning = routeError + '; using read-only local skills.json storage cache'
        return rows
      } catch (failure) {
        const storageError = errorText(failure)
        mode = 'unavailable'
        warning = routeError + '; storage fallback failed: ' + storageError
        throw new Error('Deep PTC skill visibility unavailable: ' + warning)
      }
    },
  }

  try {
    const registry = api.services?.get?.(SERVICE)
    if (registry !== null && typeof registry === 'object' && typeof registry.register === 'function') {
      const dispose = registry.register(provider)
      registered = true
      if (typeof api.onDispose === 'function' && typeof dispose === 'function') api.onDispose(dispose)
    }
  } catch { /* optional capability: the status op still reports registered:false */ }

  return {
    module: {
      id: api.id,
      title: { zh: 'Deep PTC 技能可见性', en: 'Deep PTC skill visibility' },
      ops: [{
        id: 'deep-ptc-skill-compat.status',
        write: false,
        note: 'Read-only Deep PTC route/cache bridge status',
      }],
    },
    handlers: {
      'deep-ptc-skill-compat.status': async () => {
        try {
          const rows = await provider.list()
          return {
            ok: true,
            provider: provider.id,
            origin,
            registered,
            count: rows.length,
            hidden: rows.filter(row => row.hidden).length,
            mode,
            degraded: mode !== 'route',
            warning,
            error: null,
          }
        } catch (failure) {
          const error = errorText(failure)
          return {
            ok: false,
            provider: provider.id,
            origin,
            registered,
            count: 0,
            hidden: 0,
            mode: 'unavailable',
            degraded: true,
            warning: warning ?? error,
            error,
          }
        }
      },
    },
  }
}
