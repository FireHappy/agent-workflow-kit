'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const GUI_DIR = path.join(ROOT, 'gui')

test('plugin.toml satisfies the OpenCode Desktop GUI contract 1.22 manifest', () => {
  const toml = fs.readFileSync(path.join(GUI_DIR, 'plugin.toml'), 'utf8')
  const read = (key) => {
    const match = new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm').exec(toml)
    return match ? match[1] : null
  }
  const id = read('id')
  const version = read('version')
  const contract = read('contract')
  const entry = read('entry')
  assert.match(id, /^[a-z][a-z0-9-]{0,63}$/)
  assert.match(version, /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/)
  assert.equal(contract, '1.22')
  assert.equal(entry, 'init.js')
  assert.ok(fs.existsSync(path.join(GUI_DIR, entry)))
  assert.equal(read('name'), 'Agent Workflow')

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'opencode-awf-dashboard')
  assert.equal(pkg.version, version)
  assert.equal(pkg.exports['./gui-experimental'], './gui/plugin.toml')
  assert.ok(pkg.files.includes('gui'))
})

test('GUI plugin files stay inside the loader limits and use no Node builtins', () => {
  const allowed = /\.(?:js|jsx|ts|tsx|json|html|css|wgsl|toml)$/
  const files = []
  const visit = (dir, depth) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 3) visit(full, depth + 1)
      } else {
        files.push({ full, rel: path.relative(GUI_DIR, full).replace(/\\/g, '/') })
      }
    }
  }
  visit(GUI_DIR, 0)
  assert.ok(files.some((f) => f.rel === 'init.js'))
  for (const file of files) {
    assert.match(file.rel, allowed, `unexpected GUI file: ${file.rel}`)
    assert.ok(fs.statSync(file.full).size < 2 * 1024 * 1024)
  }

  for (const file of files.filter((f) => f.rel.endsWith('.js'))) {
    const source = fs.readFileSync(file.full, 'utf8')
    // 忽略注释行：注释里可以讨论宿主限制（如“不能 require('node:fs')”）
    const code = source.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
    assert.doesNotMatch(code, /require\(\s*['"](?:node:)?(?:fs|fs\/promises|child_process|path|os|http|https|net|worker_threads)['"]\s*\)/, file.rel)
    assert.doesNotMatch(code, /from\s+['"](?:node:)?(?:fs|child_process|path|os|http|https)['"]/, file.rel)
  }
})

test('module entrypoints export CJS-compatible plugin definitions', () => {
  const init = fs.readFileSync(path.join(GUI_DIR, 'init.js'), 'utf8')
  assert.ok(init.includes("require('@opencode/plugin')"))
  assert.ok(init.includes("require('@opencode/ui')") || init.includes('buildPanelTree'))
  assert.ok(init.includes('module.exports = plugin.defineWindow'))
  assert.ok(init.includes('ctx.AddPanel('))
  assert.ok(init.includes('ctx.AddCommand('))
})
