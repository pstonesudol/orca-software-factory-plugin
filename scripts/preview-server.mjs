// Local development preview server for demo captures.
// Uses Node built-ins only, binds to 127.0.0.1 and serves the worktree read-only.
// The plugin never loads or references this file.

import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const portArg = process.argv[2]
const port = portArg === undefined ? 8765 : Number(portArg)

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Usage: node scripts/preview-server.mjs [port]')
  process.exit(1)
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

function targetFor(urlPath) {
  let decoded
  try {
    decoded = decodeURIComponent(urlPath)
  } catch (error) {
    return null
  }
  if (decoded.includes('\0')) return null
  const relative = decoded === '/' ? '/panel/index.html' : decoded
  const target = resolve(root, '.' + relative)
  if (target !== root && !target.startsWith(root + sep)) return null
  return target
}

function send(res, status, headers, body) {
  res.writeHead(status, headers)
  if (body === undefined) res.end()
  else res.end(body)
}

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }, 'Method not allowed\n')
    return
  }
  let urlPath = '/'
  try {
    urlPath = new URL(req.url || '/', 'http://127.0.0.1').pathname
  } catch (error) {
    send(res, 400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Bad request\n')
    return
  }
  const target = targetFor(urlPath)
  if (!target) {
    send(res, 403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden\n')
    return
  }
  try {
    const info = await stat(target)
    if (!info.isFile()) throw new Error('not a file')
    const body = await readFile(target)
    send(
      res,
      200,
      {
        'Content-Type': TYPES[extname(target).toLowerCase()] || 'application/octet-stream',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
      req.method === 'HEAD' ? undefined : body,
    )
  } catch (error) {
    send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found\n')
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Preview server: http://127.0.0.1:${port}/panel/index.html?demo=1`)
})
