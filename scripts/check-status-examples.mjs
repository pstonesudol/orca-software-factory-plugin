#!/usr/bin/env node
// Dependency-free check that the copied status examples match a local factory checkout.
// Compares docs/status-examples/ in the factory folder with tests/fixtures/status-examples/
// byte for byte. Non-recursive; entries that are not regular files are ignored.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultCopyDir = resolve(fileURLToPath(new URL('../tests/fixtures/status-examples', import.meta.url)))

function regularFiles(dir) {
  const names = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // Symlinks, directories and other non-regular entries are ignored.
    if (entry.isFile()) names.push(entry.name)
  }
  return names
}

export function compareStatusExamples(factoryRoot, copyDir = defaultCopyDir) {
  const sourceDir = join(resolve(factoryRoot), 'docs', 'status-examples')
  const factoryNames = new Set(regularFiles(sourceDir))
  const copyNames = new Set(regularFiles(copyDir))
  const differences = []

  for (const name of factoryNames) {
    if (!copyNames.has(name)) {
      differences.push({ kind: 'missing', name })
      continue
    }
    const source = readFileSync(join(sourceDir, name))
    const copy = readFileSync(join(copyDir, name))
    if (Buffer.compare(source, copy) !== 0) differences.push({ kind: 'changed', name })
  }

  for (const name of copyNames) {
    if (!factoryNames.has(name)) differences.push({ kind: 'extra', name })
  }

  differences.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
  return differences
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function realPathOrNull(path) {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

const invokedPath = process.argv[1] ? realPathOrNull(process.argv[1]) : null
const isMain = invokedPath !== null && invokedPath === realPathOrNull(fileURLToPath(import.meta.url))
if (isMain) {
  const arg = process.argv[2]
  if (arg === undefined || arg.length === 0) {
    console.error('Usage: node scripts/check-status-examples.mjs <factory-folder>')
    process.exit(2)
  }
  const factoryRoot = resolve(arg)
  if (!existsSync(factoryRoot) || !isDirectory(factoryRoot)) {
    console.error(`Factory folder not found: ${arg}`)
    process.exit(2)
  }
  const sourceDir = join(factoryRoot, 'docs', 'status-examples')
  if (!existsSync(sourceDir) || !isDirectory(sourceDir)) {
    console.error(`Status examples folder not found: ${sourceDir}`)
    process.exit(2)
  }
  try {
    const differences = compareStatusExamples(factoryRoot, defaultCopyDir)
    if (differences.length > 0) {
      for (const difference of differences) {
        console.log(`${difference.kind} ${difference.name}`)
      }
      process.exit(1)
    }
    console.log('Status examples match.')
  } catch (error) {
    console.error(`Cannot read status examples: ${error.message}`)
    process.exit(2)
  }
}
