#!/usr/bin/env node
// Dependency-free check of orca-plugin.json for CI runners that do not have the Orca app.
// The official check is `orca plugin validate .`, which should be run locally before pushing.

import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const EXECUTION_PROFILES = ['data', 'declarative', 'sandboxed-ui', 'trusted-worker']
const PROFILE_RANK = { data: 0, declarative: 1, 'sandboxed-ui': 2, 'trusted-worker': 3 }
const TOP_LEVEL_KEYS = new Set([
  '$schema',
  'manifestVersion',
  'id',
  'publisher',
  'name',
  'version',
  'description',
  'author',
  'repository',
  'license',
  'homepage',
  'icon',
  'engines',
  'execution',
  'main',
  'capabilities',
  'cover',
  'screenshots',
  'pluginApi',
  'contributes',
])
const CONTRIBUTION_PROFILES = {
  panels: 'sandboxed-ui',
  commands: 'declarative',
  events: 'trusted-worker',
  hooks: 'trusted-worker',
  languagePacks: 'data',
  keybindings: 'declarative',
  vmRecipes: 'declarative',
  themes: 'data',
  terminalThemes: 'data',
  iconThemes: 'data',
  fonts: 'data',
  syntaxes: 'data',
  customEditors: 'sandboxed-ui',
  newFiles: 'sandboxed-ui',
  settings: 'trusted-worker',
  statusBarItems: 'declarative',
  mcpServers: 'trusted-worker',
  agentHarnesses: 'trusted-worker',
  skills: 'trusted-worker',
  taskSources: 'trusted-worker',
  connections: 'trusted-worker',
  sidebarCards: 'sandboxed-ui',
}
const RESERVED_CONTRIBUTIONS = new Set(['agentHarnesses', 'skills', 'taskSources', 'connections', 'sidebarCards'])
const PANEL_KEYS = new Set(['id', 'title', 'icon', 'entry', 'ui', 'whenHidden'])
const COMMAND_KEYS = new Set(['id', 'title', 'when', 'action', 'replaces'])
const CUSTOM_EDITOR_KEYS = new Set(['id', 'title', 'icon', 'extensions', 'filenames', 'entry', 'priority', 'contentKind', 'frame'])
const CUSTOM_EDITOR_PRIORITIES = new Set(['default', 'option'])
const CUSTOM_EDITOR_CONTENT_KINDS = new Set(['text', 'bytes'])
const CUSTOM_EDITOR_FRAMES = new Set(['any', 'isolated'])
const CUSTOM_EDITOR_FRAME_SINCE = '1.4.248'
const EXTENSION = /^\.[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*$/
const STATUS_BAR_ITEM_KEYS = new Set(['id', 'text', 'icon', 'tone', 'tooltip', 'alignment', 'command'])
const COMMAND_WHEN = new Set(['global', 'workspace'])
const BUILT_IN_ACTIONS = new Set([
  'worktree.history.back',
  'worktree.history.forward',
  'sidebar.left.toggle',
  'sidebar.sleepingWorkspaces.toggle',
  'floatingWorkspace.maximize',
  'tab.rename',
  'workspace.rename',
  'workspace.openBoard',
  'view.tasks',
  'sidebar.right.toggle',
  'sidebar.explorer.toggle',
  'sidebar.search.toggle',
  'sidebar.sourceControl.toggle',
  'sidebar.checks.toggle',
  'sidebar.ports.toggle',
])
const PANEL_ICONS = new Set([
  'activity',
  'bar-chart-3',
  'bell',
  'blocks',
  'book',
  'bot',
  'bug',
  'calendar',
  'cloud',
  'code',
  'database',
  'file-text',
  'flag',
  'folder',
  'gauge',
  'globe',
  'hammer',
  'layers',
  'lightbulb',
  'package',
  'plug',
  'puzzle',
  'rocket',
  'star',
  'terminal',
  'wrench',
  'zap',
  'add',
  'remove',
  'delete',
  'edit',
  'refresh',
  'search',
  'settings',
  'check',
  'close',
  'info',
  'warning',
  'error',
  'open-external',
  'copy',
  'download',
  'upload',
  'play',
  'pause',
  'stop',
  'more',
  'expand',
  'collapse',
  'next',
  'filter',
  'branch',
  'file',
  'agent',
  'link',
])
const STATUS_BAR_TONES = new Set(['neutral', 'accent', 'success', 'warning', 'danger'])
const STATUS_BAR_ALIGNMENTS = new Set(['left', 'right'])
const STATUS_BAR_LIMIT = 8
const STATUS_BAR_TEXT_MAX = 64
const STATUS_BAR_TOOLTIP_MAX = 256
const STATUS_BAR_SINCE = '1.4.248'
const CAPABILITY_KINDS = new Set([
  'workspace:read',
  'workspace:write',
  'agent:read',
  'agent:launch',
  'terminal:send',
  'terminal:read',
  'notifications:show',
  'storage:own',
  'secrets:own',
  'settings:own',
  'appearance:write',
  'workspace:create',
  'automation:read',
  'automation:write',
  'history:read',
])

const KEBAB_CASE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const ENGINE = /^>=(\d+\.\d+\.\d+)$/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function checkRelativeEntry(root, entry, label, errors) {
  if (typeof entry !== 'string' || entry.length === 0) {
    errors.push(`${label} must be a non-empty relative path`)
    return null
  }
  if (isAbsolute(entry) || entry.split(/[\\/]/).includes('..')) {
    errors.push(`${label} must stay inside the plugin folder: ${entry}`)
    return null
  }
  const full = resolve(root, entry)
  const rel = relative(root, full)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    errors.push(`${label} must stay inside the plugin folder: ${entry}`)
    return null
  }
  if (!existsSync(full) || !statSync(full).isFile()) {
    errors.push(`${label} does not exist: ${entry}`)
    return null
  }
  return full
}

export function validatePlugin(root) {
  const errors = []
  const manifestPath = join(root, 'orca-plugin.json')
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    return { errors: [`cannot read orca-plugin.json: ${error.message}`] }
  }
  if (!isPlainObject(manifest)) {
    return { errors: ['orca-plugin.json must contain a JSON object'] }
  }

  for (const key of Object.keys(manifest)) {
    if (!TOP_LEVEL_KEYS.has(key)) errors.push(`unknown top-level key: ${key}`)
  }
  if (manifest.manifestVersion !== 2) errors.push('manifestVersion must be 2')
  if (typeof manifest.id !== 'string' || !KEBAB_CASE.test(manifest.id)) {
    errors.push('id must be kebab-case')
  } else if (manifest.id.startsWith('orca-') || manifest.id === 'constructor' || manifest.id === 'prototype') {
    errors.push(`id is reserved: ${manifest.id}`)
  }
  if (typeof manifest.name !== 'string' || manifest.name.trim().length === 0) errors.push('name is required')
  if (typeof manifest.version !== 'string' || !SEMVER.test(manifest.version)) errors.push('version must be semver')

  let orcaVersion = null
  if (!isPlainObject(manifest.engines) || typeof manifest.engines.orca !== 'string') {
    errors.push('engines.orca is required')
  } else {
    const match = ENGINE.exec(manifest.engines.orca)
    if (!match) {
      errors.push('engines.orca must look like >=x.y.z')
    } else {
      orcaVersion = match[1]
      if (manifest.manifestVersion === 2 && compareSemver(orcaVersion, '1.4.245') < 0) {
        errors.push('a manifestVersion 2 plugin needs engines.orca >=1.4.245')
      } else if (manifest.publisher === undefined && compareSemver(orcaVersion, '1.4.246') < 0) {
        errors.push('leaving out publisher needs engines.orca >=1.4.246')
      }
    }
  }

  const execution = manifest.execution
  if (!EXECUTION_PROFILES.includes(execution)) {
    errors.push(`execution must be one of: ${EXECUTION_PROFILES.join(', ')}`)
  }
  if (manifest.main !== undefined) {
    if (execution !== 'trusted-worker') {
      errors.push('main requires the trusted-worker execution profile')
    } else {
      const mainPath = checkRelativeEntry(root, manifest.main, 'main', errors)
      if (mainPath && !/\.(?:mjs|js|mts|ts)$/i.test(manifest.main)) {
        errors.push(`main must end in .mjs, .js, .mts or .ts: ${manifest.main}`)
      }
    }
  } else if (execution === 'trusted-worker') {
    errors.push('trusted-worker requires main')
  }
  if (manifest.pluginApi !== undefined) {
    if (execution === 'data' || execution === 'declarative') errors.push('pluginApi is not allowed for data or declarative plugins')
    else if (manifest.pluginApi !== 1) errors.push('pluginApi must be 1')
  }
  if (manifest.capabilities !== undefined) {
    if (!Array.isArray(manifest.capabilities)) {
      errors.push('capabilities must be an array')
    } else {
      for (const capability of manifest.capabilities) {
        if (!isPlainObject(capability) || !CAPABILITY_KINDS.has(capability.kind)) {
          errors.push(`unknown capability: ${JSON.stringify(capability)}`)
        }
      }
    }
  }

  const contributes = manifest.contributes
  if (!isPlainObject(contributes)) {
    errors.push('contributes must be an object')
  } else {
    for (const [key, value] of Object.entries(contributes)) {
      if (!(key in CONTRIBUTION_PROFILES)) {
        errors.push(`unknown contribution: ${key}`)
        continue
      }
      if (RESERVED_CONTRIBUTIONS.has(key) && Array.isArray(value) && value.length > 0) {
        errors.push(`contribution is reserved and must stay empty: ${key}`)
      }
      if (PROFILE_RANK[execution] < PROFILE_RANK[CONTRIBUTION_PROFILES[key]]) {
        errors.push(`${key} needs the ${CONTRIBUTION_PROFILES[key]} execution profile or higher`)
      }
    }

    const panels = contributes.panels
    if (panels !== undefined) {
      if (!Array.isArray(panels)) {
        errors.push('contributes.panels must be an array')
      } else {
        const seen = new Set()
        panels.forEach((panel, index) => {
          const label = `contributes.panels[${index}]`
          if (!isPlainObject(panel)) {
            errors.push(`${label} must be an object`)
            return
          }
          for (const key of Object.keys(panel)) {
            if (!PANEL_KEYS.has(key)) errors.push(`${label} has an unknown key: ${key}`)
          }
          if (typeof panel.id !== 'string' || !KEBAB_CASE.test(panel.id) || panel.id === 'constructor' || panel.id === 'prototype') {
            errors.push(`${label}.id must be a valid kebab-case id`)
          } else if (seen.has(panel.id)) {
            errors.push(`${label}.id is duplicated: ${panel.id}`)
          } else {
            seen.add(panel.id)
          }
          if (typeof panel.title !== 'string' || panel.title.trim().length === 0) errors.push(`${label}.title is required`)
          const ui = panel.ui ?? 'html'
          if (ui !== 'html' && ui !== 'components') errors.push(`${label}.ui must be html or components`)
          const entry = checkRelativeEntry(root, panel.entry, `${label}.entry`, errors)
          if (entry && ui === 'html' && !/\.html?$/i.test(panel.entry)) {
            errors.push(`${label}.entry must be an HTML file for ui html: ${panel.entry}`)
          }
        })
      }
    }

    const customEditors = contributes.customEditors
    if (customEditors !== undefined) {
      if (!Array.isArray(customEditors)) {
        errors.push('contributes.customEditors must be an array')
      } else {
        const seen = new Set()
        customEditors.forEach((editor, index) => {
          const label = `contributes.customEditors[${index}]`
          if (!isPlainObject(editor)) {
            errors.push(`${label} must be an object`)
            return
          }
          for (const key of Object.keys(editor)) {
            if (!CUSTOM_EDITOR_KEYS.has(key)) errors.push(`${label} has an unknown key: ${key}`)
          }
          if (
            typeof editor.id !== 'string' ||
            !KEBAB_CASE.test(editor.id) ||
            editor.id === 'constructor' ||
            editor.id === 'prototype'
          ) {
            errors.push(`${label}.id must be a valid kebab-case id`)
          } else if (seen.has(editor.id)) {
            errors.push(`${label}.id is duplicated: ${editor.id}`)
          } else {
            seen.add(editor.id)
          }
          if (typeof editor.title !== 'string' || editor.title.trim().length === 0) {
            errors.push(`${label}.title is required`)
          } else if (editor.title.length > 64) {
            errors.push(`${label}.title must be at most 64 characters`)
          }
          const extensions = editor.extensions === undefined ? [] : editor.extensions
          if (!Array.isArray(extensions)) {
            errors.push(`${label}.extensions must be an array`)
          } else {
            for (const extension of extensions) {
              if (typeof extension !== 'string' || !EXTENSION.test(extension)) {
                errors.push(`${label}.extensions entries must look like .ext`)
              }
            }
          }
          const filenames = editor.filenames === undefined ? [] : editor.filenames
          if (!Array.isArray(filenames)) {
            errors.push(`${label}.filenames must be an array`)
          } else {
            for (const filename of filenames) {
              if (
                typeof filename !== 'string' ||
                filename.length === 0 ||
                filename.length > 128 ||
                filename === '.' ||
                filename === '..' ||
                /[<>:"/\\|?*]/.test(filename)
              ) {
                errors.push(`${label}.filenames entries must be portable file names`)
              }
            }
          }
          if (
            Array.isArray(extensions) &&
            Array.isArray(filenames) &&
            extensions.length === 0 &&
            filenames.length === 0
          ) {
            errors.push(`${label} must list at least one extension or file name`)
          }
          if (editor.entry === undefined) {
            errors.push(`${label}.entry is required`)
          } else {
            const entry = checkRelativeEntry(root, editor.entry, `${label}.entry`, errors)
            if (entry && !/\.html?$/i.test(editor.entry)) {
              errors.push(`${label}.entry must be an HTML file: ${editor.entry}`)
            }
          }
          if (editor.priority !== undefined && !CUSTOM_EDITOR_PRIORITIES.has(editor.priority)) {
            errors.push(`${label}.priority must be default or option`)
          }
          if (editor.contentKind !== undefined && !CUSTOM_EDITOR_CONTENT_KINDS.has(editor.contentKind)) {
            errors.push(`${label}.contentKind must be text or bytes`)
          }
          if (editor.frame !== undefined && !CUSTOM_EDITOR_FRAMES.has(editor.frame)) {
            errors.push(`${label}.frame must be any or isolated`)
          }
          if (
            editor.frame !== undefined &&
            orcaVersion !== null &&
            compareSemver(orcaVersion, CUSTOM_EDITOR_FRAME_SINCE) < 0
          ) {
            errors.push(`${label}.frame needs engines.orca >=${CUSTOM_EDITOR_FRAME_SINCE}`)
          }
        })
      }
    }

    const commandIds = new Set()
    const commands = contributes.commands
    if (commands !== undefined) {
      if (!Array.isArray(commands)) {
        errors.push('contributes.commands must be an array')
      } else {
        commands.forEach((command, index) => {
          const label = `contributes.commands[${index}]`
          if (!isPlainObject(command)) {
            errors.push(`${label} must be an object`)
            return
          }
          for (const key of Object.keys(command)) {
            if (!COMMAND_KEYS.has(key)) errors.push(`${label} has an unknown key: ${key}`)
          }
          if (typeof command.id !== 'string' || command.id.trim().length === 0) {
            errors.push(`${label}.id is required`)
          } else if (commandIds.has(command.id)) {
            errors.push(`${label}.id is duplicated: ${command.id}`)
          } else {
            commandIds.add(command.id)
          }
          if (typeof command.title !== 'string' || command.title.trim().length === 0) {
            errors.push(`${label}.title is required`)
          }
          if (command.when !== undefined && !COMMAND_WHEN.has(command.when)) {
            errors.push(`${label}.when must be global or workspace`)
          }
          if (command.action !== undefined && !BUILT_IN_ACTIONS.has(command.action)) {
            errors.push(`${label}.action must be a built-in Orca action`)
          }
        })
      }
    }

    const statusBarItems = contributes.statusBarItems
    if (statusBarItems !== undefined) {
      if (!Array.isArray(statusBarItems)) {
        errors.push('contributes.statusBarItems must be an array')
      } else {
        if (statusBarItems.length > STATUS_BAR_LIMIT) {
          errors.push(`contributes.statusBarItems allows at most ${STATUS_BAR_LIMIT} items`)
        }
        const seen = new Set()
        statusBarItems.forEach((statusItem, index) => {
          const label = `contributes.statusBarItems[${index}]`
          if (!isPlainObject(statusItem)) {
            errors.push(`${label} must be an object`)
            return
          }
          for (const key of Object.keys(statusItem)) {
            if (!STATUS_BAR_ITEM_KEYS.has(key)) errors.push(`${label} has an unknown key: ${key}`)
          }
          if (
            typeof statusItem.id !== 'string' ||
            !KEBAB_CASE.test(statusItem.id) ||
            statusItem.id === 'constructor' ||
            statusItem.id === 'prototype'
          ) {
            errors.push(`${label}.id must be a valid kebab-case id`)
          } else if (seen.has(statusItem.id)) {
            errors.push(`${label}.id is duplicated: ${statusItem.id}`)
          } else {
            seen.add(statusItem.id)
          }
          if (statusItem.text !== undefined) {
            if (typeof statusItem.text !== 'string') {
              errors.push(`${label}.text must be a string`)
            } else if (statusItem.text.length > STATUS_BAR_TEXT_MAX) {
              errors.push(`${label}.text must be at most ${STATUS_BAR_TEXT_MAX} characters`)
            }
          }
          if (statusItem.tooltip !== undefined) {
            if (typeof statusItem.tooltip !== 'string') {
              errors.push(`${label}.tooltip must be a string`)
            } else if (statusItem.tooltip.length > STATUS_BAR_TOOLTIP_MAX) {
              errors.push(`${label}.tooltip must be at most ${STATUS_BAR_TOOLTIP_MAX} characters`)
            }
          }
          if (statusItem.icon !== undefined && !PANEL_ICONS.has(statusItem.icon)) {
            errors.push(`${label}.icon must be a built-in panel icon`)
          }
          if (statusItem.tone !== undefined && !STATUS_BAR_TONES.has(statusItem.tone)) {
            errors.push(`${label}.tone must be one of: ${[...STATUS_BAR_TONES].join(', ')}`)
          }
          if (statusItem.alignment !== undefined && !STATUS_BAR_ALIGNMENTS.has(statusItem.alignment)) {
            errors.push(`${label}.alignment must be left or right`)
          }
          if (statusItem.command !== undefined) {
            if (typeof statusItem.command !== 'string' || statusItem.command.length === 0) {
              errors.push(`${label}.command must name a contributed command`)
            } else if (!commandIds.has(statusItem.command)) {
              errors.push(`${label}.command names no contributed command: ${statusItem.command}`)
            }
          }
        })
      }
    }
  }

  if (orcaVersion !== null && compareSemver(orcaVersion, STATUS_BAR_SINCE) < 0) {
    const statusBarItems = contributes?.statusBarItems
    const commands = contributes?.commands
    if (Array.isArray(statusBarItems) && statusBarItems.length > 0) {
      errors.push(`statusBarItems needs engines.orca >=${STATUS_BAR_SINCE}`)
    }
    if (Array.isArray(commands) && commands.some((command) => isPlainObject(command) && command.action !== undefined)) {
      errors.push(`commands[].action needs engines.orca >=${STATUS_BAR_SINCE}`)
    }
  }

  return { errors, manifest }
}

function compareSemver(a, b) {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return 0
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const root = resolve(process.argv[2] ?? process.cwd())
  const { errors } = validatePlugin(root)
  if (errors.length > 0) {
    console.error('Manifest validation failed:')
    for (const error of errors) console.error(`- ${error}`)
    process.exit(1)
  }
  console.log('Manifest validation passed.')
}
