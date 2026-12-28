#!/usr/bin/env node
// Cross-platform runner: Node's --test accepts explicit files on every supported Windows shell.
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tests = readdirSync(join(root, 'tests'))
  .filter(name => name.endsWith('.test.mjs'))
  .sort()
  .map(name => join('tests', name))
if (tests.length === 0) {
  console.error('test-packs: no tests/*.test.mjs found')
  process.exit(1)
}
const result = spawnSync(process.execPath, ['--test', ...tests], { cwd: root, stdio: 'inherit' })
if (result.error) throw result.error
process.exit(result.status ?? 1)
