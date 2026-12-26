// Local development preview server for demo captures.
// Uses Node built-ins only, binds to 127.0.0.1 and serves only panel/ read-only.
// The plugin never loads or references this file.

import { createServer } from 'node:http'
import { readFile, realpath, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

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

const DENIED_SEGMENTS = new Set(['.git', '.orca', '..'])

export function isAllowedHost(hostHeader) {
  if (typeof hostHeader !== 'string') return false
  const match = hostHeader.match(/^(localhost|127\.0\.0\.1)(?::([0-9]{1,5}))?$/i)
  if (!match) return false
  if (match[2] !== undefined) {
    const port = Number(match[2])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  return true
}

function send(res, status, headers, body) {
  res.writeHead(status, headers)
  if (body === undefined) res.end()
  else res.end(body)
}

function isInside(parent, child) {
  return child === parent || child.startsWith(parent + sep)
}

async function resolveTarget(root, panelRoot, urlPath) {
  let decoded
  try {
    decoded = decodeURIComponent(urlPath)
  } catch (error) {
    return { status: 403 }
  }
  if (decoded.includes('\0') || !decoded.startsWith('/')) return { status: 403 }
  const segments = decoded.split(/[\\/]+/)
  if (segments.some((segment) => DENIED_SEGMENTS.has(segment))) return { status: 403 }
  const relative = decoded === '/' ? 'panel/index.html' : decoded.replace(/^\/+/, '')
  const target = resolve(root, relative)
  if (!isInside(panelRoot, target)) return { status: 403 }
  try {
    const realPanelRoot = await realpath(panelRoot)
    const realTarget = await realpath(target)
    if (!isInside(realPanelRoot, realTarget)) return { status: 403 }
    const info = await stat(realTarget)
    if (!info.isFile()) return { status: 404 }
    return { status: 200, path: realTarget }
  } catch (error) {
    return { status: 404 }
  }
}

export function createPreviewServer(options = {}) {
  const root = resolve(options.root || defaultRoot)
  const panelRoot = resolve(root, 'panel')
  return createServer(async (req, res) => {
    if (!isAllowedHost(req.headers.host)) {
      send(res, 403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden\n')
      return
    }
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
    const target = await resolveTarget(root, panelRoot, urlPath)
    if (target.status === 403 || target.status === 404) {
      send(res, target.status, { 'Content-Type': 'text/plain; charset=utf-8' }, target.status === 403 ? 'Forbidden\n' : 'Not found\n')
      return
    }
    try {
      const body = await readFile(target.path)
      send(
        res,
        200,
        {
          'Content-Type': TYPES[extname(target.path).toLowerCase()] || 'application/octet-stream',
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
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const portArg = process.argv[2]
  const port = portArg === undefined ? 8765 : Number(portArg)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Usage: node scripts/preview-server.mjs [port]')
    process.exit(1)
  }
  const server = createPreviewServer()
  server.listen(port, '127.0.0.1', () => {
    console.log(`Preview server: http://127.0.0.1:${port}/panel/index.html?demo=1`)
  })
}
