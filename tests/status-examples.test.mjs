import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { shapeStatus } from '../worker/shape.mjs'
import { createPanelDocument, walk } from './fake-dom.mjs'

const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
const match = html.match(/<script>([\s\S]*?)<\/script>/)
assert.ok(match, 'panel script is present')
const scriptSource = match[1]

const copyDir = new URL('../tests/fixtures/status-examples/', import.meta.url)
const recordUrl = new URL('../tests/fixtures/status-examples.source.json', import.meta.url)

function flush() {
  return new Promise((resolve) => setImmediate(resolve))
}

function elements(root) {
  return walk(root).filter((node) => node.nodeType === 1)
}

function hasClass(node, name) {
  return node.classList.contains(name)
}

function cardByKey(content, key) {
  return elements(content)
    .filter((node) => hasClass(node, 'card'))
    .find((card) => {
      const top = elements(card).find((node) => hasClass(node, 'card-top'))
      if (top && top.firstChild && top.firstChild.textContent === key) return true
      return elements(card).some((node) => hasClass(node, 'title') && node.textContent === key)
    })
}

async function renderSample(snapshot) {
  const dom = createPanelDocument()
  const readAt = snapshot.generatedAt
  const payload = {
    state: 'ok',
    reason: null,
    readAt,
    snapshot,
    lastGood: { snapshot, readAt },
  }
  const handlers = {}
  const orca = {
    plugin: {
      request: function (method) {
        if (method === 'status.read') return Promise.resolve(payload)
        if (method === 'surface.read') return Promise.resolve('panel')
        if (method === 'sessions.read') {
          return Promise.resolve({
            state: 'ok',
            issue: null,
            sessions: [],
            sessionsOmitted: 0,
            historyState: 'complete',
            workspaceKnown: false,
          })
        }
        if (method === 'review.read') {
          return Promise.resolve({
            state: 'ok',
            issue: null,
            review: null,
            factoryFilesOk: true,
            prNumber: null,
          })
        }
        if (method === 'review.remote.read') {
          return Promise.resolve({
            state: 'no-pull-request',
            issue: null,
            remote: null,
            forgeOk: false,
          })
        }
        return Promise.resolve(null)
      },
      on: function (name, handler) {
        handlers[name] = handler
      },
    },
    host: {
      call: function () {
        return Promise.resolve()
      },
    },
  }
  const now = Date.parse(snapshot.generatedAt)
  const windowObject = {
    location: { protocol: 'https:', search: '' },
    orca,
    Date: {
      now: function () {
        return now
      },
    },
    addEventListener: function () {},
    ResizeObserver: function () {
      return { observe: function () {}, unobserve: function () {}, disconnect: function () {} }
    },
  }
  const run = new Function('window', 'document', scriptSource)
  run(windowObject, dom.document)
  await flush()
  await flush()
  return { dom, handlers }
}

test('the source record names the factory version and commit', () => {
  const record = JSON.parse(readFileSync(recordUrl, 'utf8'))
  assert.equal(record !== null && typeof record === 'object' && !Array.isArray(record), true)
  assert.deepEqual(Object.keys(record).sort(), ['commit', 'factoryVersion'])
  assert.equal(typeof record.factoryVersion, 'string')
  assert.equal(typeof record.commit, 'string')
  assert.ok(record.factoryVersion.length > 0)
  assert.ok(record.commit.length > 0)
  assert.match(record.commit, /^[0-9a-f]{40}$/)
  assert.match(record.factoryVersion, /^\d+\.\d+\.\d+$/)
})

const sampleNames = readdirSync(copyDir)
  .filter((name) => name.endsWith('.json'))
  .sort()

test('the copied status examples folder is not empty', () => {
  assert.ok(sampleNames.length > 0, 'expected at least one sample')
})

test('every copied status example shapes and renders in the panel', async (t) => {
  for (const name of sampleNames) {
    await t.test(name, async () => {
      const raw = JSON.parse(readFileSync(new URL(name, copyDir), 'utf8'))
      assert.ok(Array.isArray(raw.claims), `${name} has a claims array`)
      const shaped = shapeStatus(raw)
      assert.ok(shaped !== null, `${name} shapes into a snapshot`)
      assert.equal(shaped.claims.length, raw.claims.length, `${name} keeps every raw claim`)
      assert.equal(typeof shaped.generatedAt, 'string')
      const { dom } = await renderSample(shaped)

      const state = dom.statusLine.getAttribute('data-state')
      assert.notEqual(state, 'error', `${name} renders without an error state`)
      assert.notEqual(state, 'unreachable', `${name} renders without an unreachable state`)
      const stateMessages = elements(dom.content).filter((node) => hasClass(node, 'state-message'))
      assert.equal(stateMessages.length, 0, `${name} renders no state message box`)

      const capacity = elements(dom.content).find((node) => hasClass(node, 'capacity'))
      assert.ok(capacity, `${name} renders the places bar`)
      assert.equal(capacity.getAttribute('role'), 'img')
      assert.equal(
        elements(dom.content).some((node) => node.tagName === 'OL' && hasClass(node, 'steps')),
        false,
        `${name} renders no old step boxes`,
      )

      for (const claim of shaped.claims) {
        assert.ok(claim.issue, `${name} shaped claim has an issue key`)
        const finished =
          claim.needsOwner !== true &&
          (claim.status === 'done' || claim.stage === 'done' || claim.stage === 'released')
        if (finished) {
          assert.equal(
            cardByKey(dom.content, claim.issue),
            undefined,
            `${name} keeps finished claim ${claim.issue} out of the active columns`,
          )
          continue
        }
        assert.ok(cardByKey(dom.content, claim.issue), `${name} shows a card for ${claim.issue}`)
      }
    })
  }
})

test('working.json shows its two shipped tickets and no counts on the row whose counts are null', async () => {
  const raw = JSON.parse(readFileSync(new URL('working.json', copyDir), 'utf8'))
  const shaped = shapeStatus(raw)
  const { dom } = await renderSample(shaped)
  const shippedCards = elements(dom.content).filter(
    (node) => node.tagName === 'LI' && hasClass(node, 'shipped-card'),
  )
  assert.deepEqual(
    shippedCards.map((card) => card.getAttribute('data-shipped-key')),
    ['ENG-102', 'ENG-103'],
  )
  const firstCounts = elements(shippedCards[0]).find((node) => hasClass(node, 'line-counts'))
  assert.ok(firstCounts)
  assert.match(firstCounts.textContent, /\+42/)
  assert.match(firstCounts.textContent, /\u22127/)
  assert.equal(
    elements(shippedCards[1]).some((node) => hasClass(node, 'line-counts')),
    false,
  )
  assert.match(elements(shippedCards[1]).find((node) => hasClass(node, 'title')).textContent, /ENG-103/)
})
