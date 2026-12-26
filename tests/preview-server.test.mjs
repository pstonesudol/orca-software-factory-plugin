import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPreviewServer, isAllowedHost } from '../scripts/preview-server.mjs'

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

function close(server) {
  return new Promise((resolve) => server.close(resolve))
}

function request(port, path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: options.method || 'GET',
        headers: { Host: options.host || `127.0.0.1:${port}` },
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}

test('preview server accepts only localhost or 127.0.0.1 Host headers', () => {
  for (const host of [
    'localhost',
    'localhost:8765',
    '127.0.0.1',
    '127.0.0.1:8765',
    'LOCALHOST:1',
  ]) {
    assert.equal(isAllowedHost(host), true, `${host} is allowed`)
  }
  for (const host of [
    '',
    undefined,
    'evil.example',
    'localhost.evil.example:8765',
    '127.0.0.1.evil.example',
    '127.0.0.2:8765',
    '[::1]:8765',
    'localhost:notaport',
    'localhost:70000',
  ]) {
    assert.equal(isAllowedHost(host), false, `${String(host)} is refused`)
  }
})

test('preview server serves only panel files and refuses .git, .orca, outside paths and escaping symlinks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'preview-server-'))
  mkdirSync(join(root, 'panel'), { recursive: true })
  mkdirSync(join(root, '.git'), { recursive: true })
  mkdirSync(join(root, '.orca', 'shots'), { recursive: true })
  writeFileSync(join(root, 'panel', 'index.html'), '<!doctype html><html><body>Preview page</body></html>')
  writeFileSync(join(root, 'secret.txt'), 'private outside panel')
  writeFileSync(join(root, '.git', 'config'), 'private git config')
  writeFileSync(join(root, '.orca', 'shots', 'private.png'), 'private shot')
  symlinkSync(join(root, 'secret.txt'), join(root, 'panel', 'escape.txt'))

  const server = createPreviewServer({ root })
  const port = await listen(server)
  try {
    const ok = await request(port, '/panel/index.html')
    assert.equal(ok.status, 200)
    assert.match(ok.headers['content-type'], /^text\/html/)
    assert.match(ok.body, /Preview page/)

    const localhost = await request(port, '/panel/index.html', { host: `localhost:${port}` })
    assert.equal(localhost.status, 200)

    const rootPath = await request(port, '/')
    assert.equal(rootPath.status, 200)
    assert.match(rootPath.body, /Preview page/)

    for (const host of ['evil.example', `localhost.evil.example:${port}`, `127.0.0.1.evil.example:${port}`]) {
      const refused = await request(port, '/panel/index.html', { host })
      assert.equal(refused.status, 403, `Host ${host} is refused`)
      assert.doesNotMatch(refused.body, /Preview page/)
    }

    for (const path of [
      '/.git/config',
      '/.orca/shots/private.png',
      '/secret.txt',
      '/README.md',
      '/scripts/preview-server.mjs',
      '/panel/../.git/config',
      '/panel/%2e%2e/secret.txt',
      '/panel/escape.txt',
    ]) {
      const refused = await request(port, path)
      assert.equal(refused.status, 403, `${path} is refused`)
      assert.doesNotMatch(refused.body, /private/)
    }

    const post = await request(port, '/panel/index.html', { method: 'POST' })
    assert.equal(post.status, 405)

    const head = await request(port, '/panel/index.html', { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.body, '')
  } finally {
    await close(server)
    rmSync(root, { recursive: true, force: true })
  }
})

test('preview server default root serves the plugin panel and refuses worktree metadata and scripts', async () => {
  const server = createPreviewServer()
  const port = await listen(server)
  try {
    const panel = await request(port, '/panel/index.html', { host: `localhost:${port}` })
    assert.equal(panel.status, 200)
    assert.match(panel.body, /Software Factory/)

    for (const path of [
      '/.git/config',
      '/.orca/shots/private.png',
      '/orca-plugin.json',
      '/scripts/preview-server.mjs',
      '/worker/index.mjs',
    ]) {
      const refused = await request(port, path)
      assert.equal(refused.status, 403, `${path} is refused`)
    }
  } finally {
    await close(server)
  }
})
