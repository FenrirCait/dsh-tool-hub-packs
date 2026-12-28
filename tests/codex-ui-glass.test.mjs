import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packDir = path.join(repoRoot, 'packs', 'codex-ui-glass')
const read = name => readFileSync(path.join(packDir, name), 'utf8')

const css = read('style.css')
const readme = read('README.md')
const changelog = read('CHANGELOG.md')
const manifest = JSON.parse(read('manifest.json'))
const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, '')

const FLOAT_ROOT = ':root[data-dsh-glass][data-dsh-glass-float] .th-root'
const FLOAT_TOP = `${FLOAT_ROOT} .th-top`
const FLOAT_CONTENT = `${FLOAT_ROOT} .th-content`

function parseDeclarations(source) {
  const declarations = {}
  for (const part of source.split(';')) {
    const text = part.trim()
    if (text === '') continue
    const colon = text.indexOf(':')
    assert.ok(colon > 0, `malformed declaration: ${text}`)
    const property = text.slice(0, colon).trim().toLowerCase()
    const value = text.slice(colon + 1).replace(/\s+/g, ' ').trim()
    assert.equal(Object.hasOwn(declarations, property), false, `duplicate declaration: ${property}`)
    declarations[property] = value
  }
  return declarations
}

function parseRules(block) {
  const rules = []
  for (const match of block.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({
      selector: match[1].replace(/\s+/g, ' ').trim(),
      declarations: parseDeclarations(match[2]),
    })
  }
  return rules
}

function mediaBlock(source, maxWidth) {
  const marker = new RegExp(`@media\\s*\\(\\s*max-width\\s*:\\s*${maxWidth}px\\s*\\)\\s*\\{`, 'g')
  const matches = [...source.matchAll(marker)]
  assert.equal(matches.length, 1, `expected exactly one ${maxWidth}px media block`)
  const start = matches[0].index + matches[0][0].length
  let depth = 1
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, index)
    }
  }
  assert.fail(`unterminated ${maxWidth}px media block`)
}

function exactlyOneRule(rules, selector) {
  const matches = rules.filter(rule => rule.selector === selector)
  assert.equal(matches.length, 1, `expected one rule for ${selector}`)
  return matches[0].declarations
}

// Only the simple selectors in this pack are scored: :root, classes, attributes and elements.
function specificity(selector) {
  const ids = (selector.match(/#[\w-]+/g) ?? []).length
  const classes = (selector.match(/\.[A-Za-z_][\w-]*|\[[^\]]+\]|:root\b/g) ?? []).length
  const elements = (selector.replace(/\.[A-Za-z_][\w-]*|\[[^\]]+\]|:root\b/g, ' ').match(/[A-Za-z][\w-]*/g) ?? []).length
  return [ids, classes, elements]
}

function compareSpecificity(left, right) {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

test('manifest declares version 1.2.2 and ships the glass stylesheet', () => {
  assert.equal(manifest.id, 'codex-ui-glass')
  assert.equal(manifest.version, '1.2.2')
  assert.deepEqual(manifest.styles, ['style.css'])
})

test('README and CHANGELOG document 1.2.2, narrow alignment and codex-ui v2.4.28', () => {
  assert.match(readme, /^## What 1\.2\.2 does$/m)
  assert.doesNotMatch(readme, /^## What 1\.2\.1 does$/m)
  assert.match(readme, /codex-ui v2\.4\.28/)
  assert.match(readme, /data-dsh-glass-float/)
  assert.match(readme, /820px/)
  assert.match(readme, /560px/)
  assert.match(readme, /compat[^\n]*flush/i)

  const current = changelog.match(/^## (\d+\.\d+\.\d+)$/m)
  assert.equal(current?.[1], '1.2.2', 'CHANGELOG top entry must be 1.2.2')
  const start = changelog.indexOf('## 1.2.2')
  const previous = changelog.indexOf('## 1.2.1')
  assert.ok(start >= 0 && previous > start, '1.2.2 must precede 1.2.1')
  const entry = changelog.slice(start, previous)
  assert.match(entry, /data-dsh-glass-float/)
  assert.match(entry, /820px/)
  assert.match(entry, /560px/)
  assert.match(entry, /codex-ui v2\.4\.28/)
  assert.match(entry, /compat/i)
})

test('820px block overrides only floating glass with Tool Hub narrow metrics', () => {
  const rules = parseRules(mediaBlock(cssCode, 820))
  assert.equal(rules.length, 3)
  for (const rule of rules) {
    assert.match(rule.selector, /^:root\[data-dsh-glass\]\[data-dsh-glass-float\] \.th-root/)
    assert.doesNotMatch(rule.selector, /data-dsh-glass-compat/)
  }
  assert.deepEqual(exactlyOneRule(rules, FLOAT_ROOT), {
    padding: '8px !important',
    gap: '8px !important',
  })
  assert.deepEqual(exactlyOneRule(rules, FLOAT_TOP), {
    top: '8px !important',
    left: '8px !important',
    right: '8px !important',
  })
  assert.deepEqual(exactlyOneRule(rules, FLOAT_CONTENT), {
    'padding-top': '72px !important',
  })
})

test('560px block tightens only the floating content inset and keeps the top offsets', () => {
  const rules = parseRules(mediaBlock(cssCode, 560))
  assert.equal(rules.length, 1)
  assert.doesNotMatch(rules[0].selector, /data-dsh-glass-compat/)
  assert.deepEqual(exactlyOneRule(rules, FLOAT_CONTENT), {
    'padding-top': '64px !important',
  })
  assert.equal(rules.some(rule => rule.selector === FLOAT_TOP), false)
})

test('desktop float and compat flush declarations are retained', () => {
  assert.match(cssCode, /:root\[data-dsh-glass\] \.th-root \{\s*padding: 12px;\s*gap: 12px;\s*\}/)
  assert.match(cssCode, /:root\[data-dsh-glass-compat\] \.th-root \{\s*padding: 0;\s*gap: 0;\s*\}/)
  assert.match(cssCode, /:root\[data-dsh-glass\] \.th-root \.th-top \{[^}]*top: 12px;\s*left: 12px;\s*right: 12px;/)
  assert.match(cssCode, /:root\[data-dsh-glass\] \.th-content \{[^}]*padding-top: 76px !important;/)
})

test('new float rules outrank the desktop and base rules in a static cascade check', () => {
  const rules820 = parseRules(mediaBlock(cssCode, 820))
  const root = exactlyOneRule(rules820, FLOAT_ROOT)
  const top = exactlyOneRule(rules820, FLOAT_TOP)
  const content = exactlyOneRule(rules820, FLOAT_CONTENT)

  assert.deepEqual(specificity(FLOAT_ROOT), [0, 4, 0])
  assert.deepEqual(specificity(FLOAT_TOP), [0, 5, 0])
  assert.deepEqual(specificity(FLOAT_CONTENT), [0, 5, 0])
  assert.ok(compareSpecificity(specificity(FLOAT_ROOT), specificity('.th-root')) > 0)
  assert.ok(compareSpecificity(specificity(FLOAT_ROOT), specificity(':root[data-dsh-glass] .th-root')) > 0)
  assert.ok(compareSpecificity(specificity(FLOAT_TOP), specificity(':root[data-dsh-glass] .th-root .th-top')) > 0)
  assert.ok(compareSpecificity(specificity(FLOAT_TOP), specificity('.th-top')) > 0)
  assert.ok(compareSpecificity(specificity(FLOAT_CONTENT), specificity(':root[data-dsh-glass] .th-content')) > 0)
  assert.ok(compareSpecificity(specificity(FLOAT_CONTENT), specificity('.th-content')) > 0)
  assert.match(root.padding, /!important$/)
  assert.match(root.gap, /!important$/)
  for (const value of Object.values(top)) assert.match(value, /!important$/)
  assert.match(content['padding-top'], /!important$/)

  const desktopContent = cssCode.indexOf('padding-top: 76px !important;')
  const firstNarrow = cssCode.indexOf('@media (max-width: 820px)')
  const narrower = cssCode.indexOf('@media (max-width: 560px)')
  assert.ok(desktopContent >= 0 && desktopContent < firstNarrow && firstNarrow < narrower)
})

test('existing glass attributes and material tokens consumed by the pack remain present', () => {
  for (const attribute of ['data-dsh-glass', 'data-dsh-glass-float', 'data-dsh-glass-compat']) {
    assert.ok(cssCode.includes(`[${attribute}]`), `missing ${attribute}`)
  }
  for (const token of ['--dsh-glass-blur', '--dsh-glass-frost', '--dsh-glass-glow', '--dsh-glass-card', '--dsh-glass-card-raised']) {
    assert.ok(cssCode.includes(token), `missing ${token}`)
  }
})
