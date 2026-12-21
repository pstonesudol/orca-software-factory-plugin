import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { validatePlugin } from '../scripts/validate-manifest.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('manifest is a valid empty software-factory HTML panel plugin', () => {
  const { errors, manifest } = validatePlugin(root)
  assert.deepEqual(errors, [])

  assert.equal(manifest.manifestVersion, 2)
  assert.equal(manifest.id, 'software-factory')
  assert.equal(manifest.execution, 'sandboxed-ui')
  assert.equal(manifest.main, undefined)
  assert.equal(manifest.capabilities, undefined)
  assert.equal(manifest.contributes.panels.length, 1)
  assert.equal(manifest.contributes.panels[0].id, 'software-factory')
  assert.equal(manifest.contributes.panels[0].entry, 'panel/index.html')
  assert.equal(manifest.contributes.panels[0].ui, 'html')

  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  assert.match(html, /<h1>Software Factory<\/h1>/)
  assert.doesNotMatch(html, /<script\b|<iframe\b|<img\b|https?:\/\//i)
})
