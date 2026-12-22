import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { validatePlugin } from '../scripts/validate-manifest.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('manifest is a valid trusted-worker dashboard probe plugin', () => {
  const { errors, manifest } = validatePlugin(root)
  assert.deepEqual(errors, [])

  assert.equal(manifest.manifestVersion, 2)
  assert.equal(manifest.id, 'software-factory')
  assert.equal(manifest.execution, 'trusted-worker')
  assert.equal(manifest.main, 'worker/main.mjs')
  assert.deepEqual(
    manifest.capabilities.map((capability) => capability.kind),
    ['workspace:read', 'workspace:write', 'storage:own'],
  )

  assert.equal(manifest.contributes.panels.length, 1)
  assert.equal(manifest.contributes.panels[0].id, 'software-factory')
  assert.equal(manifest.contributes.panels[0].entry, 'ui/page.html')
  assert.equal(manifest.contributes.panels[0].ui, 'html')

  assert.equal(manifest.contributes.customEditors.length, 1)
  const editor = manifest.contributes.customEditors[0]
  assert.equal(editor.id, 'dashboard')
  assert.equal(editor.entry, manifest.contributes.panels[0].entry)
  assert.deepEqual(editor.filenames, ['dashboard.sfdemo.json'])
  assert.equal(editor.extensions, undefined)
  assert.equal(editor.contentKind, 'text')
  assert.equal(editor.priority, 'default')
  assert.equal(editor.frame, 'isolated')

  assert.equal(manifest.contributes.statusBarItems.length, 1)
  const item = manifest.contributes.statusBarItems[0]
  assert.equal(item.id, 'probe-count')
  assert.equal(item.icon, 'gauge')
  assert.equal(item.command, 'software-factory.refresh')
  assert.ok(manifest.contributes.commands.some((command) => command.id === item.command))
  assert.equal(manifest.contributes.commands[0].action, undefined)
})

test('shared page is self-contained and uses Orca theme variables only', () => {
  const html = readFileSync(new URL('../ui/page.html', import.meta.url), 'utf8')
  assert.match(html, /Right side panel/)
  assert.match(html, /Wide editor tab/)
  assert.match(html, /orca --version/)
  assert.match(html, /gh --version/)
  assert.match(html, /Open the wide tab/)
  assert.match(html, /probe-status/)
  assert.match(html, /open-wide-tab/)
  assert.match(html, /DEMO-101/)
  assert.doesNotMatch(html, /<script[^>]+\bsrc=/i)
  assert.doesNotMatch(html, /<iframe\b|<img\b|https?:\/\//i)
  assert.doesNotMatch(html, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i)
  assert.match(html, /--orca-background/)
  assert.match(html, /--orca-foreground/)
  assert.match(html, /--orca-card/)
  assert.match(html, /--orca-border/)
  assert.match(html, /--orca-muted-foreground/)
  assert.match(html, /--orca-primary/)
  assert.match(html, /--orca-radius/)
  assert.match(html, /--orca-font-sans/)
})

test('shared page subscribes to worker probe snapshots before its first request', () => {
  const html = readFileSync(new URL('../ui/page.html', import.meta.url), 'utf8')
  assert.match(html, /api\.plugin\.on\(\s*'probe-status'/)
  assert.match(html, /subscribeProbes\(\)\s*\n\s*api\.plugin\s*\n\s*\.request\('probe-status'\)/)
})

test('demo document is invented JSON and does not read factory data', () => {
  const demo = JSON.parse(readFileSync(new URL('../demo/dashboard.sfdemo.json', import.meta.url), 'utf8'))
  assert.equal(demo.demo, true)
  assert.ok(Array.isArray(demo.dashboard.tickets))
  assert.ok(demo.dashboard.tickets.length > 0)
  for (const ticket of demo.dashboard.tickets) {
    assert.match(ticket.id, /^DEMO-/)
  }
})
