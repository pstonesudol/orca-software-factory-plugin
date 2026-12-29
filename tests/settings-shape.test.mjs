import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  SETTINGS_CODES,
  SETTINGS_KEYS,
  shapeSettingsAnswer,
  shapeSettingsShow,
} from '../worker/settings-shape.mjs'

const sample = JSON.parse(
  readFileSync(new URL('./fixtures/settings-sample.json', import.meta.url), 'utf8'),
)

test('shapeSettingsShow rebuilds rows and drops command text, unknown fields and unreadable rows', () => {
  const shaped = shapeSettingsShow(sample)
  assert.ok(shaped)
  assert.deepEqual(Object.keys(shaped).sort(), ['actionsEnabled', 'code', 'ok', 'schemaVersion', 'settings'])
  assert.equal(shaped.ok, true)
  assert.equal(shaped.actionsEnabled, true)
  assert.equal(shaped.code, null)
  assert.equal(shaped.settings.length, 4)

  const serialized = JSON.stringify(shaped)
  assert.equal(serialized.includes('invented command message'), false)
  assert.equal(serialized.includes('invented row message'), false)
  assert.equal(serialized.includes('unknownTopLevel'), false)
  assert.equal(serialized.includes('unknownRowField'), false)
  assert.equal(serialized.includes('/Users/example'), false)
  assert.equal(serialized.includes('unknown.setting'), false)

  const limit = shaped.settings[0]
  assert.deepEqual(limit, {
    key: 'limits.maxConcurrentImplementations',
    repository: null,
    type: 'integer',
    min: 1,
    max: 20,
    options: null,
    value: 5,
    effective: 5,
    source: 'policy',
    locked: false,
    editable: true,
    notEditableReason: null,
  })

  const merge = shaped.settings[1]
  assert.deepEqual(merge.options, [true, false])
  assert.equal(merge.value, null)
  assert.equal(merge.effective, false)
  assert.equal(merge.repository.slug, 'example-app')

  const shots = shaped.settings[2]
  assert.equal(shots.repository.name.length, 120)
  assert.equal(shots.repository.name.startsWith('Example Site with'), true)
  assert.deepEqual(shots.options.slice(0, 3), ['off', 'ui-only', 'always'])
  assert.equal(shots.options.length, 5)
  assert.equal(shots.value, null)
  assert.equal(shots.effective, 'ui-only')
  assert.equal(shots.locked, false)
  assert.equal(shots.editable, false)
  assert.equal(shots.notEditableReason, null)
  assert.equal(shots.source, 'repository')

  const zeroStored = shaped.settings[3]
  assert.equal(zeroStored.value, 0)
  assert.equal(zeroStored.effective, 3)
  assert.equal(zeroStored.source, 'default')
})

test('shapeSettingsShow keeps only allow-listed codes and drops unknown codes and command text', () => {
  for (const code of SETTINGS_CODES) {
    const shaped = shapeSettingsShow({
      schemaVersion: 1,
      ok: false,
      changed: false,
      code,
      message: 'invented command message',
    })
    assert.ok(shaped)
    assert.equal(shaped.ok, false)
    assert.equal(shaped.code, code)
    assert.deepEqual(shaped.settings, [])
    assert.equal(JSON.stringify(shaped).includes('invented command message'), false)
  }
  assert.equal(shapeSettingsShow({ ...sample, code: 'mystery-code' }).code, null)
  assert.equal(
    shapeSettingsShow({ schemaVersion: 1, ok: false, changed: false, code: 'mystery-code' }),
    null,
  )
  assert.equal(shapeSettingsShow({ ...sample, code: 7 }).code, null)
  assert.equal(shapeSettingsShow({ ...sample, code: undefined }).code, null)
  const withoutCode = { ...sample }
  delete withoutCode.code
  assert.equal(shapeSettingsShow(withoutCode).code, null)
})

test('shapeSettingsShow caps rows and options and requires a parsed object with schemaVersion 1', () => {
  const manyRows = Array.from({ length: 80 }, () => sample.settings[0])
  const capped = shapeSettingsShow({ schemaVersion: 1, ok: true, actionsEnabled: true, settings: manyRows })
  assert.equal(capped.settings.length, 60)

  const manyOptions = {
    schemaVersion: 1,
    ok: true,
    actionsEnabled: true,
    settings: [
      {
        key: 'prScreenshots',
        repository: { slug: 'a', name: 'A' },
        type: 'string',
        options: Array.from({ length: 20 }, () => 'off'),
        value: null,
        effective: 'off',
        source: 'default',
        locked: false,
        editable: true,
        notEditableReason: null,
      },
    ],
  }
  assert.equal(shapeSettingsShow(manyOptions).settings[0].options.length, 8)

  for (const value of [null, undefined, [], 'text', 42, { schemaVersion: 2, settings: [] }]) {
    assert.equal(shapeSettingsShow(value), null)
  }
  assert.equal(shapeSettingsShow({ schemaVersion: 1 }), null)
  assert.equal(shapeSettingsShow({ schemaVersion: 1, settings: {} }), null)
  assert.equal(shapeSettingsShow({ schemaVersion: 1, ok: true, actionsEnabled: true }), null)
  assert.equal(
    shapeSettingsShow({ schemaVersion: 1, ok: true, code: 'policy-unreadable' }),
    null,
  )

  const actions = shapeSettingsShow({ schemaVersion: 1, ok: true, actionsEnabled: 'true', settings: [] })
  assert.equal(actions.actionsEnabled, false)
  const ok = shapeSettingsShow({ schemaVersion: 1, ok: 'true', actionsEnabled: true, settings: [] })
  assert.equal(ok.ok, false)
})

test('shapeSettingsAnswer keeps only fixed codes, known keys, checked repository and typed values', () => {
  const raw = {
    schemaVersion: 1,
    ok: false,
    changed: false,
    code: 'value-changed',
    message: 'invented command message',
    key: 'allowBotMerge',
    repository: { slug: 'example-app', name: 'Example App', extra: 'drop' },
    old: false,
    new: true,
    current: 'hostile',
    effective: false,
    moreFreedom: true,
    notes: ['drop'],
  }
  const shaped = shapeSettingsAnswer(raw)
  assert.deepEqual(shaped, {
    schemaVersion: 1,
    ok: false,
    changed: false,
    code: 'value-changed',
    key: 'allowBotMerge',
    repository: { slug: 'example-app', name: 'Example App' },
    old: false,
    new: true,
    current: null,
    effective: false,
  })
  assert.equal(JSON.stringify(shaped).includes('invented command message'), false)

  for (const code of SETTINGS_CODES) {
    assert.equal(shapeSettingsAnswer({ ...raw, code }).code, code)
  }
  assert.equal(shapeSettingsAnswer({ ...raw, code: 'mystery-code' }).code, null)
  assert.equal(shapeSettingsAnswer({ ...raw, code: 'switch-off' }).code, 'switch-off')
  assert.equal(shapeSettingsAnswer({ ...raw, key: 'mystery' }).key, null)
  assert.equal(
    shapeSettingsAnswer({ ...raw, key: 'limits.maxConcurrentImplementations' }).repository,
    null,
  )
  assert.equal(shapeSettingsAnswer({ ...raw, key: 'limits.maxConcurrentImplementations' }).old, null)
  assert.equal(shapeSettingsAnswer({ ...raw, repository: { slug: '../bad' } }).repository, null)
  assert.equal(shapeSettingsAnswer({ ...raw, old: 'false' }).old, null)
  assert.equal(shapeSettingsAnswer({ schemaVersion: 2 }), null)
  assert.equal(shapeSettingsAnswer(null), null)
  assert.deepEqual(SETTINGS_KEYS, [
    'limits.maxConcurrentImplementations',
    'limits.maxRemediationAttempts',
    'allowBotMerge',
    'prScreenshots',
  ])
})
