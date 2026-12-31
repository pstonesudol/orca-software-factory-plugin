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
  assert.equal(manifest.version, '0.6.0')
  assert.equal(manifest.engines.orca, '>=1.4.248')
  assert.equal(manifest.execution, 'trusted-worker')
  assert.equal(manifest.main, 'worker/index.mjs')
  assert.equal(
    manifest.description,
    'Software Factory dashboard. It reads by default and can start only the named factory commands in SECURITY.md, each after a press.',
  )
  assert.doesNotMatch(manifest.description, /read-only/i)
  assert.deepEqual(manifest.capabilities, [
    { kind: 'workspace:read' },
    { kind: 'workspace:write' },
  ])
  for (const capability of manifest.capabilities) {
    assert.equal(capability !== null && typeof capability === 'object' && !Array.isArray(capability), true)
    assert.deepEqual(Object.keys(capability), ['kind'])
  }
  assert.equal(manifest.contributes.panels.length, 1)
  assert.equal(manifest.contributes.panels[0].id, 'software-factory')
  assert.equal(manifest.contributes.panels[0].entry, 'panel/index.html')
  assert.equal(manifest.contributes.panels[0].ui, 'html')

  assert.equal(manifest.contributes.customEditors.length, 1)
  const editor = manifest.contributes.customEditors[0]
  assert.equal(editor.id, 'factory-board')
  assert.equal(editor.title, 'Software Factory board')
  assert.deepEqual(editor.filenames, ['software-factory.factoryboard'])
  assert.deepEqual(editor.extensions, [])
  assert.equal(editor.priority, 'default')
  assert.equal(editor.contentKind, 'text')
  assert.equal(editor.frame, 'isolated')
  assert.equal(editor.entry, manifest.contributes.panels[0].entry)
  assert.equal(
    readFileSync(new URL('../view/software-factory.factoryboard', import.meta.url), 'utf8'),
    '{}\n',
  )

  assert.equal(manifest.contributes.statusBarItems.length, 1)
  const statusBarItem = manifest.contributes.statusBarItems[0]
  assert.equal(statusBarItem.id, 'factory-status')
  assert.ok(statusBarItem.text.length <= 64)
  assert.ok(statusBarItem.tooltip.length <= 256)
  const command = manifest.contributes.commands.find((item) => item.id === statusBarItem.command)
  assert.ok(command)
  assert.equal(command.action, 'sidebar.right.toggle')
  assert.equal(manifest.contributes.commands.length, 1)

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
  assert.match(html, /<label\s+for="repo-filter">Project<\/label>/)
  assert.match(html, /<select\s+id="repo-filter">/)
  assert.match(html, /orca\.plugin\.request\(\s*['"]status\.read['"]/)
  assert.match(html, /timeoutMs:\s*30000/)
  assert.match(html, /<button\s+id="open-settings"[^>]*>Settings<\/button>/)
  assert.match(html, /orca\.plugin\.request\(\s*['"]settings\.read['"]\s*,\s*null\s*,\s*\{\s*timeoutMs:\s*30000\s*\}\)/)
  assert.match(html, /orca\.plugin\.request\(\s*['"]settings\.set['"]\s*,/)
  assert.match(html, /orca\.plugin\.request\(\s*['"]pause\.run['"]\s*,/)
  assert.match(html, /orca\.plugin\.request\(\s*['"]surface\.read['"]\s*,\s*null\s*,\s*\{\s*timeoutMs:\s*5000\s*\}/)
  assert.match(html, /orca\.plugin\.on\(\s*['"]status\.changed['"]/)
  assert.match(html, /orca\.host\.call\(\s*['"]shell\.openExternal['"]/)
  assert.doesNotMatch(html, /orca\.shell/)
  assert.match(html, /Tickets unavailable/)
  assert.doesNotMatch(html, /Owner queue unavailable|Claims unavailable/)
  assert.match(html, /Factory status is incomplete/)
  assert.match(html, /Out of date/)
  assert.match(html, /Factory not installed/)
  assert.match(html, /Factory is off/)
  assert.match(html, /Nothing active/)
  assert.match(html, /Could not read:/)
  assert.match(
    html,
    /<p id="status-line" class="status"><span id="status-dot" class="status-dot" aria-hidden="true" hidden><\/span><span id="status-live" class="status-words" role="status">Reading factory status\.\.\.<\/span><span id="status-age" class="status-age"><\/span><\/p>/,
  )
  assert.doesNotMatch(html, /id="last-updated"/)
  assert.match(html, /<div id="notices"><\/div>/)
  assert.match(html, /var\(--orca-foreground,/)
  assert.doesNotMatch(
    html,
    /var\(--(?:foreground|background|primary|primary-foreground|card|card-foreground|popover|popover-foreground|muted|muted-foreground|accent|accent-foreground|destructive|destructive-foreground|border|input|ring|radius|font-sans|font-mono)\b/,
  )
  assert.doesNotMatch(html, /table-wrap|<table\b/i)
  assert.match(html, /configuredForgeHosts/)

  assert.match(
    html,
    /STEP_NAMES\s*=\s*\[\s*'Architect',\s*'Spec Validator',\s*'Developer',\s*'QA Validator',\s*'Code Reviewer',\s*'Merging',\s*'You'\s*\]/,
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
  const allowed = new Set(['node:child_process', 'node:fs', 'node:os', 'node:path', 'node:url'])
  for (const file of [
    'worker/index.mjs',
    'worker/approve-shape.mjs',
    'worker/detail-shape.mjs',
    'worker/open-tab.mjs',
    'worker/open-workspace.mjs',
    'worker/release-shape.mjs',
    'worker/release-store.mjs',
    'worker/review-shape.mjs',
    'worker/run-approve.mjs',
    'worker/run-detail.mjs',
    'worker/run-pause.mjs',
    'worker/run-release.mjs',
    'worker/run-settings.mjs',
    'worker/run-status.mjs',
    'worker/settings-shape.mjs',
    'worker/shape.mjs',
    'worker/status-bar.mjs',
    'worker/titles.mjs',
  ]) {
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
    if (file === 'worker/titles.mjs') {
      assert.deepEqual(specifiers, [], 'worker/titles.mjs imports no Node built-in at all')
    }
    assert.doesNotMatch(source, /\bimport\s*\(/)
    assert.doesNotMatch(source, /\brequire\s*\(/)
  }
})

test('preview server is development only, uses Node built-ins and is not referenced by the plugin', () => {
  const source = readFileSync(new URL('../scripts/preview-server.mjs', import.meta.url), 'utf8')
  const specifiers = [
    ...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]/g),
  ].map((match) => match[1] || match[2])
  assert.ok(specifiers.length > 0, 'preview server has imports')
  for (const specifier of specifiers) {
    assert.ok(specifier.startsWith('node:'), `preview server imports a Node built-in: ${specifier}`)
  }
  assert.doesNotMatch(source, /\bimport\s*\(/)
  assert.doesNotMatch(source, /\brequire\s*\(/)

  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  const manifest = readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')
  assert.doesNotMatch(html, /preview-server/)
  assert.doesNotMatch(manifest, /preview-server/)
  for (const file of [
    'worker/index.mjs',
    'worker/approve-shape.mjs',
    'worker/detail-shape.mjs',
    'worker/open-tab.mjs',
    'worker/open-workspace.mjs',
    'worker/release-shape.mjs',
    'worker/release-store.mjs',
    'worker/review-shape.mjs',
    'worker/run-approve.mjs',
    'worker/run-detail.mjs',
    'worker/run-pause.mjs',
    'worker/run-release.mjs',
    'worker/run-settings.mjs',
    'worker/run-status.mjs',
    'worker/settings-shape.mjs',
    'worker/shape.mjs',
    'worker/status-bar.mjs',
    'worker/titles.mjs',
  ]) {
    const worker = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    assert.doesNotMatch(worker, /preview-server/, `${file} does not reference the preview server`)
  }
})

function writePlugin(dir, manifest, extraFiles = {}) {
  mkdirSync(join(dir, 'panel'), { recursive: true })
  mkdirSync(join(dir, 'view'), { recursive: true })
  mkdirSync(join(dir, 'worker'), { recursive: true })
  writeFileSync(join(dir, 'panel/index.html'), '<!doctype html><html><body></body></html>')
  writeFileSync(join(dir, 'view/software-factory.factoryboard'), '{}')
  writeFileSync(join(dir, 'worker/index.mjs'), 'export default function activate() {}')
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

test('validator enforces status bar items and command contributions', () => {
  const baseManifest = JSON.parse(
    readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'),
  )
  const workerFiles = { 'worker/index.mjs': 'export default function activate() {}' }

  function errorsFor(change) {
    const dir = mkdtempSync(join(tmpdir(), 'factory-manifest-'))
    try {
      const manifest = JSON.parse(JSON.stringify(baseManifest))
      change(manifest)
      writePlugin(dir, manifest, workerFiles)
      return validatePlugin(dir).errors
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const unknownCommand = errorsFor((manifest) => {
    manifest.contributes.statusBarItems[0].command = 'missing.command'
  })
  assert.equal(
    unknownCommand.includes(
      'contributes.statusBarItems[0].command names no contributed command: missing.command',
    ),
    true,
  )

  const longText = errorsFor((manifest) => {
    manifest.contributes.statusBarItems[0].text = 'x'.repeat(65)
  })
  assert.equal(
    longText.includes('contributes.statusBarItems[0].text must be at most 64 characters'),
    true,
  )

  const tooMany = errorsFor((manifest) => {
    const baseItem = manifest.contributes.statusBarItems[0]
    manifest.contributes.statusBarItems = Array.from({ length: 9 }, (_, index) => ({
      ...baseItem,
      id: `factory-status-${index}`,
    }))
  })
  assert.equal(tooMany.includes('contributes.statusBarItems allows at most 8 items'), true)

  const engineFloor = errorsFor((manifest) => {
    manifest.engines.orca = '>=1.4.247'
  })
  assert.equal(engineFloor.includes('statusBarItems needs engines.orca >=1.4.248'), true)
})


test('validator checks custom editor id, title, file names and entry', () => {
  const baseManifest = JSON.parse(
    readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'),
  )

  function errorsFor(change) {
    const dir = mkdtempSync(join(tmpdir(), 'factory-manifest-'))
    try {
      const manifest = JSON.parse(JSON.stringify(baseManifest))
      change(manifest)
      writePlugin(dir, manifest)
      return validatePlugin(dir).errors
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  assert.equal(errorsFor(() => {}).length, 0)
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].id = 'Bad Id'
    }).some((error) => error.includes('customEditors[0].id must be a valid kebab-case id')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].title = ''
    }).some((error) => error.includes('customEditors[0].title is required')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].filenames = []
      manifest.contributes.customEditors[0].extensions = []
    }).some((error) => error.includes('must list at least one extension or file name')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].filenames = ['bad/name']
    }).some((error) => error.includes('filenames entries must be portable file names')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].entry = 'panel/missing.html'
    }).some((error) => error.includes('customEditors[0].entry does not exist')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].contentKind = 'markdown'
    }).some((error) => error.includes('contentKind must be text or bytes')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].frame = 'browser'
    }).some((error) => error.includes('frame must be any or isolated')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].priority = 'high'
    }).some((error) => error.includes('priority must be default or option')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].extensions = ['txt']
    }).some((error) => error.includes('extensions entries must look like .ext')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].unknownKey = true
    }).some((error) => error.includes('customEditors[0] has an unknown key: unknownKey')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.contributes.customEditors[0].entry = 'worker/index.mjs'
    }).some((error) => error.includes('customEditors[0].entry must be an HTML file')),
  )
  assert.ok(
    errorsFor((manifest) => {
      manifest.engines.orca = '>=1.4.247'
    }).some((error) => error.includes('customEditors[0].frame needs engines.orca >=1.4.248')),
  )
})
