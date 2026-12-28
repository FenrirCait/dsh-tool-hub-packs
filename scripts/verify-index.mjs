#!/usr/bin/env node
/**
 * Verify that the published catalog exactly describes the canonical pack files.
 *
 * The installer hashes the raw bytes fetched from GitHub, so this reads the worktree as UTF-8 LF
 * (enforced by .gitattributes) and rejects stale versions, missing files, extra files, wrong sizes
 * or wrong SHA-256 values. It never edits index.json.
 */
import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packsDir = join(root, 'packs')
const errors = []
const fail = message => errors.push(message)

async function walk(dir) {
  const out = []
  for (const name of (await readdir(dir)).sort()) {
    const full = join(dir, name)
    const info = await stat(full)
    if (info.isDirectory()) out.push(...await walk(full))
    else if (info.isFile()) out.push(full)
  }
  return out
}

let index
try {
  index = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'))
} catch (error) {
  console.error('verify-index: cannot parse index.json: ' + error.message)
  process.exit(1)
}
if (index.schema !== 1) fail('index.schema must be 1')
if (!Array.isArray(index.packs)) fail('index.packs must be an array')

const manifests = new Map()
for (const id of (await readdir(packsDir)).sort()) {
  const dir = join(packsDir, id)
  if (!(await stat(dir)).isDirectory()) continue
  let manifest
  try {
    manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  } catch (error) {
    fail(`${id}: invalid manifest.json: ${error.message}`)
    continue
  }
  if (manifest.id !== id) fail(`${id}: manifest.id is ${JSON.stringify(manifest.id)}`)
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(manifest.version))) fail(`${id}: manifest.version is not semver`)
  if (![1, 2].includes(manifest.apiVersion)) fail(`${id}: unsupported apiVersion ${JSON.stringify(manifest.apiVersion)}`)
  manifests.set(id, { manifest, dir })
}

const indexed = new Map()
for (const entry of Array.isArray(index.packs) ? index.packs : []) {
  if (typeof entry.id !== 'string' || indexed.has(entry.id)) {
    fail(`index has invalid or duplicate pack id ${JSON.stringify(entry.id)}`)
    continue
  }
  indexed.set(entry.id, entry)
  const local = manifests.get(entry.id)
  if (local === undefined) {
    fail(`${entry.id}: indexed pack has no source directory`)
    continue
  }
  const { manifest, dir } = local
  if (entry.version !== manifest.version) fail(`${entry.id}: index version ${entry.version} != manifest ${manifest.version}`)
  if (JSON.stringify(entry.name) !== JSON.stringify(manifest.name)) fail(`${entry.id}: index name differs from manifest`)
  if (JSON.stringify(entry.description) !== JSON.stringify(manifest.description)) fail(`${entry.id}: index description differs from manifest`)
  if (!Array.isArray(entry.files)) {
    fail(`${entry.id}: files must be an array`)
    continue
  }
  const expected = new Map()
  for (const file of await walk(dir)) {
    const rel = relative(dir, file).split(sep).join('/')
    const bytes = await readFile(file)
    if (bytes.includes(13) && /\.(?:css|mjs|js|json|md|ya?ml|svg|txt)$/i.test(rel) && bytes.includes(Buffer.from('\r\n'))) {
      fail(`${entry.id}/${rel}: CRLF bytes would not match the canonical LF blob`)
    }
    expected.set(rel, { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  }
  const listed = new Set()
  for (const file of entry.files) {
    if (typeof file.path !== 'string' || listed.has(file.path)) {
      fail(`${entry.id}: invalid or duplicate indexed file path ${JSON.stringify(file.path)}`)
      continue
    }
    listed.add(file.path)
    const actual = expected.get(file.path)
    if (actual === undefined) {
      fail(`${entry.id}/${file.path}: listed in index but absent on disk`)
      continue
    }
    if (file.bytes !== actual.bytes) fail(`${entry.id}/${file.path}: bytes ${file.bytes} != ${actual.bytes}`)
    if (file.sha256 !== actual.sha256) fail(`${entry.id}/${file.path}: sha256 mismatch`)
    try {
      const url = new URL(file.url)
      if (url.protocol !== 'https:' || !url.pathname.endsWith(`/packs/${entry.id}/${file.path}`)) fail(`${entry.id}/${file.path}: unexpected url ${file.url}`)
    } catch {
      fail(`${entry.id}/${file.path}: invalid url ${JSON.stringify(file.url)}`)
    }
  }
  for (const rel of expected.keys()) if (!listed.has(rel)) fail(`${entry.id}/${rel}: on disk but missing from index`)
}
for (const id of manifests.keys()) if (!indexed.has(id)) fail(`${id}: source pack missing from index`)

if (errors.length > 0) {
  for (const error of errors) console.error('FAIL ' + error)
  console.error(`verify-index: ${errors.length} problem(s)`)
  process.exit(1)
}
const fileCount = [...indexed.values()].reduce((sum, entry) => sum + entry.files.length, 0)
console.log(`index ok: ${indexed.size} packs, ${fileCount} files, ${[...indexed.values()].map(entry => entry.id + '@' + entry.version).join(', ')}`)
