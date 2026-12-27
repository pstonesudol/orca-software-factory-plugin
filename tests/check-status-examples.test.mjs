import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { compareStatusExamples } from '../scripts/check-status-examples.mjs'

const copyDir = fileURLToPath(new URL('../tests/fixtures/status-examples', import.meta.url))
const scriptPath = fileURLToPath(new URL('../scripts/check-status-examples.mjs', import.meta.url))
const repoRoot = fileURLToPath(new URL('..', import.meta.url))

function tempFactory(t) {
  const root = mkdtempSync(join(tmpdir(), 'status-examples-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const examplesDir = join(root, 'docs', 'status-examples')
  cpSync(copyDir, examplesDir, { recursive: true })
  return { root, examplesDir }
}

function runCli(args, script = scriptPath) {
  try {
    const stdout = execFileSync(process.execPath, [script, ...args], { encoding: 'utf8' })
    return { status: 0, stdout, stderr: '' }
  } catch (error) {
    return {
      status: error.status,
      stdout: typeof error.stdout === 'string' ? error.stdout : '',
      stderr: typeof error.stderr === 'string' ? error.stderr : '',
    }
  }
}

test('a matching factory folder reports no differences', (t) => {
  const { root } = tempFactory(t)
  assert.deepEqual(compareStatusExamples(root, copyDir), [])
})

test('one changed byte is reported as changed', (t) => {
  const { root, examplesDir } = tempFactory(t)
  const target = join(examplesDir, 'at-risk.json')
  const original = readFileSync(target)
  writeFileSync(target, Buffer.concat([original, Buffer.from('\n')]))
  assert.deepEqual(compareStatusExamples(root, copyDir), [{ kind: 'changed', name: 'at-risk.json' }])
})

test('a file removed from the factory folder is reported as extra', (t) => {
  const { root, examplesDir } = tempFactory(t)
  const names = readdirSync(examplesDir).filter((name) => name.endsWith('.json')).sort()
  unlinkSync(join(examplesDir, names[0]))
  assert.deepEqual(compareStatusExamples(root, copyDir), [{ kind: 'extra', name: names[0] }])
})

test('a file added to the factory folder is reported as missing', (t) => {
  const { root, examplesDir } = tempFactory(t)
  writeFileSync(join(examplesDir, 'zz-new.json'), '{}\n')
  assert.deepEqual(compareStatusExamples(root, copyDir), [{ kind: 'missing', name: 'zz-new.json' }])
})

test('a mix of changed, missing and extra is reported sorted by name', (t) => {
  const { root, examplesDir } = tempFactory(t)
  unlinkSync(join(examplesDir, 'at-risk.json'))
  writeFileSync(join(examplesDir, 'zz-new.json'), '{}\n')
  const target = join(examplesDir, 'working.json')
  const original = readFileSync(target)
  writeFileSync(target, Buffer.concat([original, Buffer.from('\n')]))
  assert.deepEqual(compareStatusExamples(root, copyDir), [
    { kind: 'extra', name: 'at-risk.json' },
    { kind: 'changed', name: 'working.json' },
    { kind: 'missing', name: 'zz-new.json' },
  ])
})

test('the command exits 0 on a matching factory folder', (t) => {
  const { root } = tempFactory(t)
  const result = runCli([root])
  assert.equal(result.status, 0)
  assert.equal(result.stdout.trim(), 'Status examples match.')
})

test('the command exits 1 with one line per difference', (t) => {
  const { root, examplesDir } = tempFactory(t)
  unlinkSync(join(examplesDir, 'at-risk.json'))
  writeFileSync(join(examplesDir, 'zz-new.json'), '{}\n')
  const target = join(examplesDir, 'working.json')
  const original = readFileSync(target)
  writeFileSync(target, Buffer.concat([original, Buffer.from('\n')]))
  const result = runCli([root])
  assert.equal(result.status, 1)
  assert.equal(result.stdout, 'extra at-risk.json\nchanged working.json\nmissing zz-new.json\n')
})

test('the command exits 2 with no argument', () => {
  const result = runCli([])
  assert.equal(result.status, 2)
  assert.ok(result.stderr.length > 0)
})

test('the command exits 2 for a folder that does not exist', (t) => {
  const missing = join(tmpdir(), `missing-status-examples-${process.pid}-${Date.now()}`)
  const result = runCli([missing])
  assert.equal(result.status, 2)
  assert.ok(result.stderr.length > 0)
})

test('the command exits 2 for an existing folder without status examples', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'status-examples-empty-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const result = runCli([root])
  assert.equal(result.status, 2)
  assert.ok(result.stderr.length > 0)
})

test('the command works through a symlinked path to the repository', (t) => {
  const { root, examplesDir } = tempFactory(t)
  const linkParent = mkdtempSync(join(tmpdir(), 'status-examples-link-'))
  t.after(() => rmSync(linkParent, { recursive: true, force: true }))
  const link = join(linkParent, 'repo')
  symlinkSync(repoRoot, link, 'dir')
  const linkedScript = join(link, 'scripts', 'check-status-examples.mjs')

  const noArg = runCli([], linkedScript)
  assert.equal(noArg.status, 2)
  assert.ok(noArg.stderr.length > 0)

  const match = runCli([root], linkedScript)
  assert.equal(match.status, 0)
  assert.equal(match.stdout.trim(), 'Status examples match.')

  unlinkSync(join(examplesDir, 'at-risk.json'))
  const differ = runCli([root], linkedScript)
  assert.equal(differ.status, 1)
  assert.equal(differ.stdout, 'extra at-risk.json\n')
})
