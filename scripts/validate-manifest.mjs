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
const STATUS_BAR_ITEM_KEYS = new Set(['id', 'text', 'icon', 'tone', 'tooltip', 'alignment', 'command'])
const NEW_FILE_KEYS = new Set(['id', 'title', 'extension', 'template', 'icon'])
const ICON_NAMES = new Set([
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
const STATUS_TONES = new Set(['neutral', 'accent', 'success', 'warning', 'danger'])
const STATUS_ALIGNMENTS = new Set(['left', 'right'])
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
const MAIN_MODULE = /\.(?:js|mjs|ts|mts)$/i
const WINDOWS_RESERVED_FILE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isKebabId(value) {
  return typeof value === 'string' && KEBAB_CASE.test(value) && value !== 'constructor' && value !== 'prototype'
}

function isPortableFileName(name) {
  if (typeof name !== 'string' || name.length === 0 || name === '.' || name === '..') return false
  if (/[\\/]/.test(name)) return false
  if (/[<>:"|?*\u0000-\u001f]/.test(name)) return false
  if (/[. ]$/.test(name)) return false
  if (WINDOWS_RESERVED_FILE.test(name)) return false
  return true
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

function checkUnknownKeys(object, allowed, label, errors) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) errors.push(`${label} has an unknown key: ${key}`)
  }
}

function checkId(value, label, seen, errors) {
  if (!isKebabId(value)) {
    errors.push(`${label}.id must be a valid kebab-case id`)
    return false
  }
  if (seen.has(value)) {
    errors.push(`${label}.id is duplicated: ${value}`)
    return false
  }
  seen.add(value)
  return true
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

  if (!isPlainObject(manifest.engines) || typeof manifest.engines.orca !== 'string') {
    errors.push('engines.orca is required')
  } else {
    const match = ENGINE.exec(manifest.engines.orca)
    if (!match) {
      errors.push('engines.orca must look like >=x.y.z')
    } else if (manifest.manifestVersion === 2 && compareSemver(match[1], '1.4.245') < 0) {
      errors.push('a manifestVersion 2 plugin needs engines.orca >=1.4.245')
    } else if (manifest.publisher === undefined && compareSemver(match[1], '1.4.246') < 0) {
      errors.push('leaving out publisher needs engines.orca >=1.4.246')
    }
  }

  const execution = manifest.execution
  if (!EXECUTION_PROFILES.includes(execution)) {
    errors.push(`execution must be one of: ${EXECUTION_PROFILES.join(', ')}`)
  }
  if (manifest.main !== undefined && execution !== 'trusted-worker') {
    errors.push('main requires the trusted-worker execution profile')
  }
  if (execution === 'trusted-worker' && manifest.main === undefined) {
    errors.push('the trusted-worker execution profile requires main')
  }
  if (manifest.main !== undefined) {
    checkRelativeEntry(root, manifest.main, 'main', errors)
    if (typeof manifest.main === 'string' && !MAIN_MODULE.test(manifest.main)) {
      errors.push(`main must be a Node module (.js, .mjs, .ts or .mts): ${manifest.main}`)
    }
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
          checkUnknownKeys(panel, PANEL_KEYS, label, errors)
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
          checkUnknownKeys(command, COMMAND_KEYS, label, errors)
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
          if (command.when !== undefined && command.when !== 'global' && command.when !== 'workspace') {
            errors.push(`${label}.when must be global or workspace`)
          }
          if (command.action !== undefined) {
            if (!BUILT_IN_ACTIONS.has(command.action)) {
              errors.push(`${label}.action is not a built-in action: ${String(command.action)}`)
            }
          } else if (manifest.main === undefined) {
            errors.push(`${label} has no action, so the plugin needs main`)
          }
          if (command.replaces !== undefined && !BUILT_IN_ACTIONS.has(command.replaces)) {
            errors.push(`${label}.replaces is not a built-in action: ${String(command.replaces)}`)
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
          checkUnknownKeys(editor, CUSTOM_EDITOR_KEYS, label, errors)
          checkId(editor.id, label, seen, errors)
          if (typeof editor.title !== 'string' || editor.title.trim().length === 0) {
            errors.push(`${label}.title is required`)
          }
          if (editor.icon !== undefined && typeof editor.icon !== 'string') {
            errors.push(`${label}.icon must be a string`)
          }

          let hasExtensions = false
          if (editor.extensions !== undefined) {
            if (!Array.isArray(editor.extensions)) {
              errors.push(`${label}.extensions must be an array`)
            } else {
              if (editor.extensions.length > 32) errors.push(`${label}.extensions has more than 32 entries`)
              const seenExtensions = new Set()
              editor.extensions.forEach((extension, extensionIndex) => {
                const entryLabel = `${label}.extensions[${extensionIndex}]`
                if (typeof extension !== 'string' || !extension.startsWith('.') || extension.length < 2) {
                  errors.push(`${entryLabel} must be a suffix with a dot`)
                } else if (seenExtensions.has(extension.toLowerCase())) {
                  errors.push(`${entryLabel} is duplicated: ${extension}`)
                } else {
                  seenExtensions.add(extension.toLowerCase())
                }
              })
              hasExtensions = editor.extensions.length > 0
            }
          }

          let hasFilenames = false
          if (editor.filenames !== undefined) {
            if (!Array.isArray(editor.filenames)) {
              errors.push(`${label}.filenames must be an array`)
            } else {
              if (editor.filenames.length > 32) errors.push(`${label}.filenames has more than 32 entries`)
              const seenFilenames = new Set()
              editor.filenames.forEach((filename, filenameIndex) => {
                const entryLabel = `${label}.filenames[${filenameIndex}]`
                if (!isPortableFileName(filename)) {
                  errors.push(`${entryLabel} must be a portable file name: ${String(filename)}`)
                } else if (seenFilenames.has(filename.toLowerCase())) {
                  errors.push(`${entryLabel} is duplicated: ${filename}`)
                } else {
                  seenFilenames.add(filename.toLowerCase())
                }
              })
              hasFilenames = editor.filenames.length > 0
            }
          }
          if (!hasExtensions && !hasFilenames) {
            errors.push(`${label} must list at least one extension or file name`)
          }

          checkRelativeEntry(root, editor.entry, `${label}.entry`, errors)
          if (editor.priority !== undefined && editor.priority !== 'default' && editor.priority !== 'option') {
            errors.push(`${label}.priority must be default or option`)
          }
          if (editor.contentKind !== undefined && editor.contentKind !== 'text' && editor.contentKind !== 'bytes') {
            errors.push(`${label}.contentKind must be text or bytes`)
          }
          if (editor.frame !== undefined && editor.frame !== 'any' && editor.frame !== 'isolated') {
            errors.push(`${label}.frame must be any or isolated`)
          }
        })
      }
    }

    const statusBarItems = contributes.statusBarItems
    if (statusBarItems !== undefined) {
      if (!Array.isArray(statusBarItems)) {
        errors.push('contributes.statusBarItems must be an array')
      } else {
        const seen = new Set()
        statusBarItems.forEach((item, index) => {
          const label = `contributes.statusBarItems[${index}]`
          if (!isPlainObject(item)) {
            errors.push(`${label} must be an object`)
            return
          }
          checkUnknownKeys(item, STATUS_BAR_ITEM_KEYS, label, errors)
          checkId(item.id, label, seen, errors)
          if (item.text !== undefined) {
            if (typeof item.text !== 'string') errors.push(`${label}.text must be a string`)
            else if (item.text.length > 64) errors.push(`${label}.text must be at most 64 characters`)
          }
          if (item.tooltip !== undefined) {
            if (typeof item.tooltip !== 'string') errors.push(`${label}.tooltip must be a string`)
            else if (item.tooltip.length > 256) errors.push(`${label}.tooltip must be at most 256 characters`)
          }
          if (item.icon !== undefined && !ICON_NAMES.has(item.icon)) {
            errors.push(`${label}.icon is not a known icon: ${String(item.icon)}`)
          }
          if (item.tone !== undefined && !STATUS_TONES.has(item.tone)) {
            errors.push(`${label}.tone is not a valid tone: ${String(item.tone)}`)
          }
          if (item.alignment !== undefined && !STATUS_ALIGNMENTS.has(item.alignment)) {
            errors.push(`${label}.alignment must be left or right`)
          }
          if (item.command !== undefined) {
            if (typeof item.command !== 'string' || !commandIds.has(item.command)) {
              errors.push(`${label}.command must name a contributed command: ${String(item.command)}`)
            }
          }
        })
      }
    }

    const newFiles = contributes.newFiles
    if (newFiles !== undefined) {
      if (!Array.isArray(newFiles)) {
        errors.push('contributes.newFiles must be an array')
      } else {
        const seen = new Set()
        newFiles.forEach((newFile, index) => {
          const label = `contributes.newFiles[${index}]`
          if (!isPlainObject(newFile)) {
            errors.push(`${label} must be an object`)
            return
          }
          checkUnknownKeys(newFile, NEW_FILE_KEYS, label, errors)
          checkId(newFile.id, label, seen, errors)
          if (typeof newFile.title !== 'string' || newFile.title.trim().length === 0) {
            errors.push(`${label}.title is required`)
          }
          if (typeof newFile.extension !== 'string' || !newFile.extension.startsWith('.') || newFile.extension.length < 2) {
            errors.push(`${label}.extension must be a suffix with a dot`)
          }
          if (newFile.template !== undefined) checkRelativeEntry(root, newFile.template, `${label}.template`, errors)
          if (newFile.icon !== undefined && typeof newFile.icon !== 'string') {
            errors.push(`${label}.icon must be a string`)
          }
        })
      }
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
