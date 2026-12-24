import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { validatePlugin } from '../scripts/validate-manifest.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('manifest is a valid software-factory trusted-worker plugin with one HTML panel', () => {
  const { errors, manifest } = validatePlugin(root)
  assert.deepEqual(errors, [])

  assert.equal(manifest.manifestVersion, 2)
  assert.equal(manifest.id, 'software-factory')
  assert.equal(manifest.version, '0.3.0')
  assert.equal(manifest.execution, 'trusted-worker')
  assert.equal(manifest.main, 'worker/index.mjs')
  assert.equal(manifest.capabilities, undefined)
  assert.equal(manifest.contributes.panels.length, 1)
  assert.equal(manifest.contributes.panels[0].id, 'software-factory')
  assert.equal(manifest.contributes.panels[0].entry, 'panel/index.html')
  assert.equal(manifest.contributes.panels[0].ui, 'html')

  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  assert.match(html, /<meta\s+http-equiv="Content-Security-Policy"/)
  assert.match(html, /default-src 'none'/)
  assert.match(html, /script-src 'unsafe-inline'/)
  assert.match(html, /connect-src 'none'/)
  assert.match(html, /object-src 'none'/)
  assert.match(html, /frame-src 'none'/)
  assert.doesNotMatch(html, /<iframe\b|<img\b|<link\b/i)
  assert.doesNotMatch(html, /\bsrc\s*=/i)
  assert.doesNotMatch(html, /\bhref\s*=/i)
  assert.doesNotMatch(html, /\btarget\s*=\s*["']_blank/i)
  assert.doesNotMatch(html, /\binnerHTML\b|\binsertAdjacentHTML\b|\bdocument\.write\b|\beval\s*\(|\bnew\s+Function\b/)
  assert.doesNotMatch(html, /<input\b|<textarea\b|<form\b/i)
  assert.equal((html.match(/<select\b/gi) || []).length, 1)
  assert.match(html, /<label\s+for="repo-filter">Repository<\/label>/)
  assert.match(html, /<select\s+id="repo-filter">/)
  assert.match(html, /orca\.plugin\.request\(\s*['"]status\.read['"]/)
  assert.match(html, /timeoutMs:\s*30000/)
  assert.match(html, /orca\.plugin\.on\(\s*['"]status\.changed['"]/)
  assert.match(html, /orca\.host\.call\(\s*['"]shell\.openExternal['"]/)
  assert.doesNotMatch(html, /orca\.shell/)
  assert.match(html, /Tickets unavailable/)
  assert.doesNotMatch(html, /Owner queue unavailable|Claims unavailable/)
  assert.match(html, /Factory status is incomplete/)
  assert.match(html, /var\(--foreground,/)
  assert.doesNotMatch(html, /--orca-/)
  assert.doesNotMatch(html, /table-wrap|<table\b/i)
  assert.match(html, /configuredForgeHosts/)

  assert.match(
    html,
    /STEP_NAMES\s*=\s*\[\s*'Architect',\s*'Spec Validator',\s*'Developer',\s*'QA Validator',\s*'Code Reviewer',\s*'You'\s*\]/,
  )
  assert.match(html, /title:\s*'Needs you'/)
  assert.match(html, /title:\s*'Stuck or at risk'/)
  assert.match(html, /title:\s*'Working'/)
  assert.match(html, /title:\s*'Waiting'/)
  assert.match(html, /title:\s*'Done'/)
  assert.match(html, /location\.protocol\s*===\s*['"]file:['"]/)

  const withoutDemo = html.replace(/\/\/ BEGIN DEMO DATA[\s\S]*?\/\/ END DEMO DATA/, '')
  assert.notEqual(withoutDemo, html)
  assert.doesNotMatch(withoutDemo, /https?:\/\//i)
  assert.match(html, /https:\/\/linear\.app\/example\/issue\//)
  assert.match(html, /https:\/\/github\.com\/example-org\//)
  assert.doesNotMatch(html, /\/Users\//)
})

test('worker files import only Node built-ins from the allowed list and their own files', () => {
  const allowed = new Set(['node:child_process', 'node:fs', 'node:os', 'node:path'])
  for (const file of ['worker/index.mjs', 'worker/run-status.mjs', 'worker/shape.mjs']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    const specifiers = [
      ...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]/g),
    ].map((match) => match[1] || match[2])
    for (const specifier of specifiers) {
      assert.ok(
        specifier.startsWith('./') || allowed.has(specifier),
        `${file} imports a disallowed package: ${specifier}`,
      )
    }
    assert.doesNotMatch(source, /\bimport\s*\(/)
    assert.doesNotMatch(source, /\brequire\s*\(/)
  }
})

function writePlugin(dir, manifest, extraFiles = {}) {
  mkdirSync(join(dir, 'panel'), { recursive: true })
  writeFileSync(join(dir, 'panel/index.html'), '<!doctype html><html><body></body></html>')
  for (const [relative, content] of Object.entries(extraFiles)) {
    const full = join(dir, relative)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  writeFileSync(join(dir, 'orca-plugin.json'), JSON.stringify(manifest))
}

test('validator requires main for trusted-worker and checks its extension and location', () => {
  const baseManifest = JSON.parse(
    readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'),
  )

  const missingMain = mkdtempSync(join(tmpdir(), 'factory-manifest-'))
  try {
    const manifest = { ...baseManifest }
    delete manifest.main
    writePlugin(missingMain, manifest)
    const { errors } = validatePlugin(missingMain)
    assert.equal(errors.includes('trusted-worker requires main'), true)
  } finally {
    rmSync(missingMain, { recursive: true, force: true })
  }

  const wrongExtension = mkdtempSync(join(tmpdir(), 'factory-manifest-'))
  try {
    const manifest = { ...baseManifest, main: 'worker/index.txt' }
    writePlugin(wrongExtension, manifest, { 'worker/index.txt': 'export default function activate() {}' })
    const { errors } = validatePlugin(wrongExtension)
    assert.equal(
      errors.some((error) => error.includes('main must end in .mjs, .js, .mts or .ts')),
      true,
    )
  } finally {
    rmSync(wrongExtension, { recursive: true, force: true })
  }

  const outside = mkdtempSync(join(tmpdir(), 'factory-manifest-'))
  try {
    const manifest = { ...baseManifest, main: '../outside.mjs' }
    writePlugin(outside, manifest)
    const { errors } = validatePlugin(outside)
    assert.equal(
      errors.some((error) => error.includes('main must stay inside the plugin folder')),
      true,
    )
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
})
