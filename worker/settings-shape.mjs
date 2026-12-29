// Output allow-lists for settings.sh JSON. Every field is rebuilt from scratch
// and the command's message and unknown fields are dropped so command text never
// reaches the page.

import { enumOf, isPlainObject, smallInt, text } from './shape.mjs'

export const SETTINGS_KEYS = [
  'limits.maxConcurrentImplementations',
  'limits.maxRemediationAttempts',
  'allowBotMerge',
  'prScreenshots',
]

export const SETTINGS_CODES = [
  'switch-off',
  'locked',
  'approval-not-required',
  'value-changed',
  'busy',
  'unknown-repository',
  'policy-unreadable',
  'policy-check-failed',
  'write-failed',
  'bad-arguments',
  'bad-value',
  'unknown-key',
]

export const SETTINGS_MAX_ROWS = 60
export const SETTINGS_MAX_OPTIONS = 8

const KEY_SET = new Set(SETTINGS_KEYS)
const CODE_SET = new Set(SETTINGS_CODES)
const REPOSITORY_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/
const CONTROL = /[\u0000-\u001f\u007f]/
const TYPES = ['integer', 'boolean', 'string']
const SOURCES = ['policy', 'repository', 'default']
const NOT_EDITABLE_REASONS = ['missing', 'switch-off', 'locked']
const SHOTS = ['off', 'ui-only', 'always']
const typeEnum = enumOf(TYPES)
const sourceEnum = enumOf(SOURCES)
const reasonEnum = enumOf(NOT_EDITABLE_REASONS)
const shotsEnum = enumOf(SHOTS)

export function validSettingsRepository(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 64 &&
    !CONTROL.test(value) &&
    REPOSITORY_PATTERN.test(value)
  )
}

function shapeRepository(value) {
  if (value === null || value === undefined) return null
  if (!isPlainObject(value)) return undefined
  if (!validSettingsRepository(value.slug)) return undefined
  return {
    slug: value.slug,
    name: text(value.name, 120),
  }
}

function expectedType(key) {
  if (key === 'limits.maxConcurrentImplementations' || key === 'limits.maxRemediationAttempts') {
    return 'integer'
  }
  if (key === 'allowBotMerge') return 'boolean'
  if (key === 'prScreenshots') return 'string'
  return null
}

function shapeValue(value, type) {
  if (type === 'integer') return smallInt(value)
  if (type === 'boolean') return typeof value === 'boolean' ? value : null
  if (type === 'string') return shotsEnum(value)
  return null
}

function shapeRow(raw) {
  if (!isPlainObject(raw)) return null
  if (typeof raw.key !== 'string' || !KEY_SET.has(raw.key)) return null
  const type = expectedType(raw.key)
  if (!type) return null
  const repository = shapeRepository(raw.repository)
  if (repository === undefined) return null
  if (type === 'integer' && repository !== null) return null
  if (type !== 'integer' && repository === null) return null
  const rawType = typeEnum(raw.type)
  if (rawType === null || rawType !== type) return null
  const effective = shapeValue(raw.effective, type)
  if (effective === null) return null
  const value = shapeValue(raw.value, type)
  let options = null
  if (Array.isArray(raw.options)) {
    options = []
    for (const item of raw.options.slice(0, SETTINGS_MAX_OPTIONS)) {
      const shaped = shapeValue(item, type)
      if (shaped !== null) options.push(shaped)
    }
  }
  return {
    key: raw.key,
    repository,
    type,
    min: type === 'integer' ? smallInt(raw.min) : null,
    max: type === 'integer' ? smallInt(raw.max) : null,
    options,
    value,
    effective,
    source: sourceEnum(raw.source),
    locked: raw.locked === true,
    editable: raw.editable === true,
    notEditableReason: reasonEnum(raw.notEditableReason),
  }
}

export function shapeSettingsShow(raw) {
  if (!isPlainObject(raw) || raw.schemaVersion !== 1) return null
  const code = typeof raw.code === 'string' && CODE_SET.has(raw.code) ? raw.code : null
  if (!Array.isArray(raw.settings)) {
    if (raw.ok !== false || code === null) return null
    return {
      schemaVersion: 1,
      ok: false,
      actionsEnabled: raw.actionsEnabled === true,
      code,
      settings: [],
    }
  }
  const settings = []
  for (const item of raw.settings.slice(0, SETTINGS_MAX_ROWS)) {
    const row = shapeRow(item)
    if (row !== null) settings.push(row)
  }
  return {
    schemaVersion: 1,
    ok: raw.ok === true,
    actionsEnabled: raw.actionsEnabled === true,
    code,
    settings,
  }
}

export function shapeSettingsAnswer(raw) {
  if (!isPlainObject(raw) || raw.schemaVersion !== 1) return null
  const key = typeof raw.key === 'string' && KEY_SET.has(raw.key) ? raw.key : null
  const type = key === null ? null : expectedType(key)
  let repository = shapeRepository(raw.repository)
  if (repository === undefined) repository = null
  if (type === 'integer') repository = null
  return {
    schemaVersion: 1,
    ok: raw.ok === true,
    changed: raw.changed === true,
    code: typeof raw.code === 'string' && CODE_SET.has(raw.code) ? raw.code : null,
    key,
    repository,
    old: type === null ? null : shapeValue(raw.old, type),
    new: type === null ? null : shapeValue(raw.new, type),
    current: type === null ? null : shapeValue(raw.current, type),
    effective: type === null ? null : shapeValue(raw.effective, type),
  }
}
