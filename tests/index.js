// Entry point so `node --test tests/` runs every test file on Node versions that
// resolve a directory argument as a module rather than expanding it.

const { readdirSync } = require('node:fs')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

;(async () => {
  const dir = __dirname
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
  for (const file of files) {
    await import(pathToFileURL(join(dir, file)).href)
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
