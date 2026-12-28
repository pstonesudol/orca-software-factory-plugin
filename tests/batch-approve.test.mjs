import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createPanelDocument, walk, passEventThroughNodeThenWindow } from './fake-dom.mjs'

const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
const scriptSource = html.match(/<script>([\s\S]*?)<\/script>/)[1]
const styleSource = html.match(/<style>([\s\S]*?)<\/style>/)[1]

function loadApproveAndBatchKit() {
  const approve = scriptSource.match(/\/\/ BEGIN APPROVE([\s\S]*?)\/\/ END APPROVE/)
  const batch = scriptSource.match(/\/\/ BEGIN BATCH APPROVE([\s\S]*?)\/\/ END BATCH APPROVE/)
  assert.ok(approve, 'approve region markers are present')
  assert.ok(batch, 'batch approve region markers are present')
  const factory = new Function(
    `${approve[1]}\n${batch[1]}\nreturn { batchMergeModeFor, batchCandidates, batchRowState, batchSelectionKey, batchResultGroup, batchResultText, batchSummaryText, batchResultCounts, approveAvailabilityFrom, approveConfirmFacts }`,
  )
  return factory()
}

const kit = loadApproveAndBatchKit()

function flush(rounds = 3) {
  let pending = Promise.resolve()
  for (let index = 0; index < rounds; index += 1) {
    pending = pending.then(() => new Promise((resolve) => setImmediate(resolve)))
  }
  return pending
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function elements(root) {
  return walk(root).filter((node) => node.nodeType === 1)
}

function hasClass(node, name) {
  return node.classList.contains(name)
}

function buttonByText(root, text) {
  return elements(root).find((node) => node.tagName === 'BUTTON' && node.textContent === text) || null
}

function focusNodeIn(root, focusId) {
  return elements(root).find((node) => node.getAttribute('data-focus-id') === focusId) || null
}

function headFor(number) {
  const piece = Number(number).toString(16).padStart(6, '0')
  return piece.repeat(7).slice(0, 40)
}

function claim(overrides = {}) {
  const number = overrides.number ?? 1
  return {
    issue: 'AA-' + number,
    title: 'Invented change ' + number,
    issueUrl: 'https://linear.app/example/issue/AA-' + number,
    kind: 'impl',
    repository: number % 2 === 0 ? 'beta' : 'alpha',
    stage: 'awaiting-approval',
    status: 'needs-you-approve-merge',
    statusReason: 'stage is awaiting-approval',
    needsOwner: true,
    ownerAction: 'Approve the merge',
    attempts: 1,
    skipped: [],
    startedAt: null,
    stageStartedAt: null,
    lastProgressAt: null,
    waitingSince: null,
    timeoutAt: null,
    blockedBy: { pr: null, issue: null },
    review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
    pr: {
      number: 40 + number,
      url: 'https://github.com/example-org/alpha/pull/' + (40 + number),
      state: 'open',
      checks: 'passing',
    },
    worker: { role: 'developer', live: false, model: 'example-provider/example-model' },
    workspace: { name: 'aa-' + number, branch: 'factory/AA-' + number },
    ...overrides,
  }
}

function snapshot(options = {}) {
  return {
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? '2026-02-01T12:00:00Z',
    features:
      options.features ?? ['ticket-detail', 'ticket-detail-remote', 'owner-approve'],
    actions: options.actions === undefined ? { approve: true } : options.actions,
    factory: { enabled: true, templateCommit: 'abc123def456' },
    limits: {
      slots: 4,
      slotsUsed: 2,
      held: 0,
      maxHeld: 2,
      stageTimeoutMinutes: 240,
      ciWaitMaxMinutes: 60,
      maxAttempts: 3,
    },
    repositories: options.repositories ?? [
      {
        name: 'Alpha Repo',
        slug: 'alpha',
        forge: 'github',
        url: 'https://github.com/example-org/alpha',
        mergeMode: 'onApproval',
      },
      {
        name: 'Beta Repo',
        slug: 'beta',
        forge: 'github',
        url: 'https://github.com/example-org/beta',
        mergeMode: 'auto',
      },
      {
        name: 'Hand Repo',
        slug: 'hand',
        forge: 'github',
        url: 'https://github.com/example-org/hand',
        mergeMode: 'never',
      },
    ],
    claims: options.claims ?? [claim({ number: 1 }), claim({ number: 2 })],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [
      { name: 'factory-files', state: 'ok', readAt: '2026-02-01T12:00:00Z', message: null },
    ],
  }
}

function okPayload(snap) {
  return {
    state: 'ok',
    reason: null,
    readAt: '2026-02-01T12:00:00Z',
    snapshot: snap,
    lastGood: { snapshot: snap, readAt: '2026-02-01T12:00:00Z' },
  }
}

function localAnswer(issue, overrides = {}) {
  return {
    state: 'ok',
    issue,
    review: {
      pr: 41,
      stopped: false,
      rounds: [],
      roundsOmitted: 0,
      findings: [
        {
          id: 'F1',
          blocking: false,
          status: 'open',
          text: 'Keep the wording short',
          textShortened: false,
          answer: null,
          answerShortened: false,
          note: null,
          noteShortened: false,
          firstRound: 1,
          lastRound: 1,
        },
      ],
      findingsOmitted: 0,
    },
    factoryFilesOk: true,
    prNumber: 41,
    ...overrides,
  }
}

function remoteAnswer(issue, overrides = {}) {
  const number = Number(String(issue).split('-')[1]) || 1
  const head = overrides.head ?? headFor(number)
  const approval = overrides.approval ?? { ready: true, reason: null, headMatches: true }
  const prNumber = overrides.prNumber ?? 40 + number
  const pullRequest = {
    number: prNumber,
    state: 'open',
    headSha: head,
    headShaShort: head.slice(0, 12),
  }
  const remote = {
    pullRequest,
    diff: { files: 3, additions: 42, deletions: 7 },
    checks: [{ name: 'unit', state: 'pass', at: '2026-02-01T11:30:00Z' }],
    checksOmitted: 0,
    checksSummary: 'passing',
    threads: [
      {
        author: 'reviewer',
        authorIsBot: false,
        path: 'src/app.js',
        line: 7,
        body: 'Please keep this readable',
        bodyShortened: false,
        replyCount: 0,
        repliesOk: true,
      },
    ],
    threadsOmitted: 0,
    unresolvedThreads: 1,
    approval,
    ...(overrides.remote || {}),
  }
  return {
    state: 'ok',
    issue,
    remote,
    forgeOk: true,
    approval,
    pullRequest: overrides.pullRequest ?? pullRequest,
    ...(overrides.answer || {}),
  }
}

async function startPanel(options = {}) {
  const dom = createPanelDocument()
  const payloads = Array.isArray(options.payloads) ? options.payloads.slice() : [options.payload]
  const requests = []
  const handlers = {}
  const reviewRequests = []
  const reviewRemoteRequests = []
  const batchRunRequests = []
  const batchReadRequests = []
  const batchDiscoveryRequests = []
  const storageWrites = []
  const cookieWrites = []
  function reply(behavior, args, fallback) {
    if (typeof behavior === 'function') return behavior(args)
    if (Array.isArray(behavior)) {
      const next = behavior.length > 1 ? behavior.shift() : behavior[0]
      if (next === 'PENDING') return new Promise(function () {})
      if (next instanceof Error) return Promise.reject(next)
      return Promise.resolve(next)
    }
    if (behavior === 'PENDING') return new Promise(function () {})
    if (behavior instanceof Error) return Promise.reject(behavior)
    if (behavior === undefined) return Promise.resolve(fallback)
    return Promise.resolve(behavior)
  }
  const orca = options.noOrca
    ? undefined
    : {
        document: {
          get() {
            return Promise.resolve({ kind: 'text', text: 'invented document' })
          },
        },
        plugin: {
          request(method, args, requestOptions) {
            requests.push({ method, args, options: requestOptions })
            if (method === 'surface.read') return Promise.resolve(options.surface ?? 'panel')
            if (method === 'tab.open') return Promise.resolve({ state: 'opened' })
            if (method === 'sessions.read') {
              return Promise.resolve({
                state: 'ok',
                issue: args && args.issue,
                sessions: [],
                sessionsOmitted: 0,
                historyState: 'complete',
                workspaceKnown: false,
              })
            }
            if (method === 'review.read') {
              reviewRequests.push({ method, args, options: requestOptions })
              return reply(options.reviewRead, args, localAnswer(args && args.issue))
            }
            if (method === 'review.remote.read') {
              reviewRemoteRequests.push({ method, args, options: requestOptions })
              return reply(
                options.reviewRemoteRead,
                args,
                remoteAnswer(args && args.issue),
              )
            }
            if (method === 'settings.read') {
              return Promise.resolve(
                options.settingsRead === undefined
                  ? { state: 'ok', settings: [], actionsEnabled: true }
                  : reply(options.settingsRead, args),
              )
            }
            if (method === 'approve.batch.run') {
              batchRunRequests.push({ method, args, options: requestOptions })
              return reply(options.approveBatchRun, args, {
                state: 'started',
                confirmationId: args && args.confirmationId,
                total: args && args.entries ? args.entries.length : 0,
              })
            }
            if (method === 'approve.batch.read') {
              if (
                args &&
                typeof args === 'object' &&
                !Array.isArray(args) &&
                Object.keys(args).length === 0
              ) {
                batchDiscoveryRequests.push({ method, args, options: requestOptions })
                return reply(options.approveBatchDiscovery, args, { state: 'unknown' })
              }
              batchReadRequests.push({ method, args, options: requestOptions })
              return reply(options.approveBatchRead, args, {
                state: 'running',
                confirmationId: args && args.confirmationId,
                running: true,
                total: 1,
                done: 0,
                entries: [],
              })
            }
            if (method === 'status.read') {
              const next = payloads.length > 1 ? payloads.shift() : payloads[0]
              if (next === 'PENDING') return new Promise(function () {})
              if (next instanceof Error) return Promise.reject(next)
              return Promise.resolve(next)
            }
            const next = payloads.length > 1 ? payloads.shift() : payloads[0]
            if (next === 'PENDING') return new Promise(function () {})
            if (next instanceof Error) return Promise.reject(next)
            return Promise.resolve(next)
          },
          on(name, handler) {
            handlers[name] = handler
          },
        },
        host: {
          call() {
            return Promise.resolve()
          },
        },
      }
  const nowValue = Object.prototype.hasOwnProperty.call(options, 'now')
    ? options.now
    : Date.parse('2026-02-01T12:00:00Z')
  const windowObject = {
    location: options.location || { protocol: 'https:', search: '' },
    orca,
    Date: options.Date || {
      now:
        typeof nowValue === 'function'
          ? nowValue
          : function () {
              return nowValue
            },
    },
    localStorage: {
      setItem(key, value) {
        storageWrites.push(['localStorage', key, value])
      },
    },
    sessionStorage: {
      setItem(key, value) {
        storageWrites.push(['sessionStorage', key, value])
      },
    },
  }
  const windowListeners = {}
  windowObject.addEventListener = function (type, listener) {
    const key = String(type)
    if (!windowListeners[key]) windowListeners[key] = []
    windowListeners[key].push(listener)
  }
  Object.defineProperty(dom.document, 'cookie', {
    configurable: true,
    get() {
      return ''
    },
    set(value) {
      cookieWrites.push(String(value))
    },
  })
  const run = new Function('window', 'document', scriptSource)
  run(windowObject, dom.document)
  await flush()
  return {
    dom,
    requests,
    handlers,
    reviewRequests,
    reviewRemoteRequests,
    batchRunRequests,
    batchReadRequests,
    batchDiscoveryRequests,
    storageWrites,
    cookieWrites,
    windowListeners,
    window: windowObject,
  }
}

function batchViewIn(content) {
  return elements(content).find((node) => hasClass(node, 'batch-page')) || null
}

function batchRowsIn(content) {
  return elements(content).filter(
    (node) => hasClass(node, 'batch-row') && node.getAttribute('data-batch-issue') !== null,
  )
}

function rowFor(content, issue) {
  return (
    elements(content).find(
      (node) => hasClass(node, 'batch-row') && node.getAttribute('data-batch-issue') === issue,
    ) || null
  )
}

function checkboxFor(content, issue) {
  const row = rowFor(content, issue)
  if (!row) return null
  return elements(row).find((node) => node.tagName === 'INPUT') || null
}

function continueButtonIn(content) {
  return elements(content).find((node) => hasClass(node, 'batch-continue')) || null
}

function confirmWrapIn(content) {
  return elements(content).find((node) => hasClass(node, 'batch-confirm')) || null
}

function confirmButtonIn(content) {
  const wrap = confirmWrapIn(content)
  if (!wrap) return null
  return elements(wrap).find((node) => hasClass(node, 'batch-confirm-button')) || null
}

function cancelButtonIn(content) {
  const wrap = confirmWrapIn(content)
  if (!wrap) return null
  return elements(wrap).find((node) => hasClass(node, 'batch-cancel')) || null
}

function removeButtonsIn(content) {
  return elements(content).filter((node) => hasClass(node, 'batch-remove'))
}

function confirmEntriesIn(content) {
  return elements(content).filter(
    (node) => hasClass(node, 'batch-confirm-entry') && node.getAttribute('data-batch-entry') !== null,
  )
}

function resultEntriesIn(content) {
  return elements(content).filter(
    (node) => hasClass(node, 'batch-result-entry') && node.getAttribute('data-batch-result-issue') !== null,
  )
}

function toggleRow(content, issue) {
  const box = checkboxFor(content, issue)
  assert.ok(box, `checkbox for ${issue}`)
  box.click()
}

async function openBatch(options = {}) {
  const panel = await startPanel({
    payload: okPayload(options.snapshot || snapshot()),
    surface: options.surface || 'panel',
    ...(options.reviewRead !== undefined ? { reviewRead: options.reviewRead } : {}),
    ...(options.reviewRemoteRead !== undefined ? { reviewRemoteRead: options.reviewRemoteRead } : {}),
    ...(options.approveBatchRun !== undefined ? { approveBatchRun: options.approveBatchRun } : {}),
    ...(options.approveBatchRead !== undefined ? { approveBatchRead: options.approveBatchRead } : {}),
    ...(options.approveBatchDiscovery !== undefined
      ? { approveBatchDiscovery: options.approveBatchDiscovery }
      : {}),
    ...(typeof options.now === 'number' || typeof options.now === 'function'
      ? { now: options.now }
      : {}),
  })
  const entry = elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button'))
  assert.ok(entry, 'Approve several entry button is present')
  entry.click()
  await flush(200)
  return panel
}

test('batch pure helpers block hand-merged and unreadable repositories, map words and build the summary', () => {
  const snap = snapshot()
  assert.equal(kit.batchMergeModeFor(snap, 'alpha'), 'onApproval')
  assert.equal(kit.batchMergeModeFor(snap, 'beta'), 'auto')
  assert.equal(kit.batchMergeModeFor(snap, 'hand'), 'never')
  assert.equal(kit.batchMergeModeFor(snap, 'missing'), null)
  assert.equal(kit.batchMergeModeFor(snap, null), null)
  assert.equal(kit.batchMergeModeFor({ repositories: [{ slug: 'x', mergeMode: 'mystery' }] }, 'x'), null)

  const candidates = kit.batchCandidates({
    claims: [
      { issue: 'AA-1', title: 'One', repository: 'alpha', status: 'needs-you-approve-merge' },
      { issue: 'AA-2', title: 'Two', repository: 'beta', status: 'working' },
      { issue: 'AA-3', title: 'Three', repository: 'beta', status: 'needs-you-approve-merge' },
      { issue: 'bad key', title: 'Four', repository: 'alpha', status: 'needs-you-approve-merge' },
    ],
  })
  assert.deepEqual(candidates.map((item) => item.key), ['AA-1', 'AA-3'])

  const readyRead = {
    status: 'done',
    localStatus: 'ok',
    remoteStatus: 'ok',
    localReadAt: Date.now(),
    remoteReadAt: Date.now(),
    localAnswer: localAnswer('AA-1'),
    remoteAnswer: remoteAnswer('AA-1'),
  }
  const alphaTicket = { key: 'AA-1', title: 'One', repository: 'alpha' }
  assert.equal(kit.batchRowState(alphaTicket, snap, readyRead).selectable, true)
  const checking = kit.batchRowState(alphaTicket, snap, null)
  assert.equal(checking.selectable, false)
  assert.equal(checking.reason, 'Checking...')
  const hand = kit.batchRowState({ key: 'HH-1', title: 'Hand', repository: 'hand' }, snap, null)
  assert.equal(hand.selectable, false)
  assert.equal(hand.reason, 'This repository is merged by hand')
  const unknown = kit.batchRowState({ key: 'MM-1', title: 'Missing', repository: 'missing' }, snap, null)
  assert.equal(unknown.selectable, false)
  assert.equal(unknown.reason, 'Could not read whether the factory may merge here')

  assert.equal(kit.batchSelectionKey('AA-1', headFor(1)), 'AA-1|' + headFor(1))
  assert.equal(kit.batchResultGroup('approved'), 'approved')
  assert.equal(kit.batchResultGroup('already-approved'), 'approved')
  for (const word of [
    'changed',
    'head-mismatch',
    'not-ready',
    'wrong-stage',
    'wrong-pull-request',
    'pull-request-merged',
    'pull-request-closed',
  ]) {
    assert.equal(kit.batchResultGroup(word), 'changed', word)
  }
  for (const word of [
    'busy',
    'claim-busy',
    'stale',
    'switch-off',
    'bot-merge-off',
    'unsupported',
    'no-claim',
    'ambiguous',
    'unavailable',
    'label-left-behind',
    'unclear',
    'anything-else',
    null,
  ]) {
    assert.equal(kit.batchResultGroup(word), 'failed', String(word))
  }
  assert.equal(kit.batchResultText('label-left-behind').includes('not approved'), false)
  assert.equal(kit.batchResultText('unclear').includes('not approved'), false)
  assert.equal(
    kit.batchResultText('unclear'),
    'No clear answer. Check the pull request before you try again',
  )
  const summary = kit.batchSummaryText(kit.batchResultCounts([
    { word: 'approved' },
    { word: 'changed' },
    { word: 'unclear' },
  ]))
  assert.match(summary, /Approved: 1/)
  assert.match(summary, /Changed, look again: 1/)
  assert.match(summary, /Failed: 1/)
  assert.ok(summary.endsWith('The factory merges the approved ones when their checks pass'))
  assert.equal(/\bmerged\b/.test(summary), false)
})

test('the entry button needs two waiting tickets and shows the existing fixed reason instead when blocked', async () => {
  const one = await startPanel({
    payload: okPayload(snapshot({ claims: [claim({ number: 1 })] })),
  })
  assert.equal(elements(one.dom.content).some((node) => hasClass(node, 'batch-entry-button')), false)

  for (const surface of ['panel', 'editor']) {
    const two = await startPanel({
      payload: okPayload(snapshot()),
      surface,
    })
    const button = elements(two.dom.content).find((node) => hasClass(node, 'batch-entry-button'))
    assert.ok(button, surface)
    assert.equal(button.textContent, 'Approve several')
  }
  const off = await startPanel({
    payload: okPayload(snapshot({ actions: { approve: false } })),
  })
  assert.equal(elements(off.dom.content).some((node) => hasClass(node, 'batch-entry-button')), false)
  assert.match(off.dom.content.textContent, /Approving from the dashboard is off/)
  const old = await startPanel({
    payload: okPayload(snapshot({ features: ['ticket-detail', 'ticket-detail-remote'] })),
  })
  assert.equal(elements(old.dom.content).some((node) => hasClass(node, 'batch-entry-button')), false)
  assert.match(old.dom.content.textContent, /Update the factory to use this/)

  const filtered = await openBatch()
  filtered.dom.select.value = 'alpha'
  filtered.dom.select.dispatchEvent('change', {
    type: 'change',
    target: filtered.dom.select,
    currentTarget: filtered.dom.select,
    preventDefault() {},
    stopPropagation() {},
  })
  await flush(3)
  const issues = batchRowsIn(filtered.dom.content).map((row) => row.getAttribute('data-batch-issue'))
  assert.deepEqual(issues, ['AA-1', 'AA-2'])
})

test('batch view starts empty, skips reads for blocked repositories, retries busy once and offers Read again', async () => {
  let busyCount = 0
  const snap = snapshot({
    claims: [
      claim({ number: 1 }),
      claim({ number: 2 }),
      claim({ number: 3, repository: 'hand', title: 'Hand merged change' }),
      claim({ number: 4, repository: 'missing', title: 'Missing repository change' }),
      claim({ number: 5, title: 'Busy then fine' }),
    ],
  })
  const panel = await startPanel({
    payload: okPayload(snap),
    reviewRemoteRead(args) {
      if (args.issue === 'AA-5' && busyCount === 0) {
        busyCount += 1
        return { state: 'busy' }
      }
      return remoteAnswer(args.issue)
    },
  })
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button')).click()
  await flush(400)
  assert.ok(batchViewIn(panel.dom.content))
  for (const box of elements(panel.dom.content).filter((node) => node.tagName === 'INPUT')) {
    assert.equal(box.checked, false, 'nothing is selected in advance')
  }
  assert.equal(
    elements(panel.dom.content).some(
      (node) => node.tagName === 'BUTTON' && /select all/i.test(node.textContent),
    ),
    false,
  )
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 0 selected')
  assert.equal(continueButtonIn(panel.dom.content).disabled, true)

  const handRow = rowFor(panel.dom.content, 'AA-3')
  assert.match(handRow.textContent, /This repository is merged by hand/)
  assert.equal(elements(handRow).some((node) => node.tagName === 'INPUT'), false)
  const missingRow = rowFor(panel.dom.content, 'AA-4')
  assert.match(missingRow.textContent, /Could not read whether the factory may merge here/)
  assert.equal(elements(missingRow).some((node) => node.tagName === 'INPUT'), false)
  assert.equal(
    panel.reviewRequests.some((request) => request.args.issue === 'AA-3' || request.args.issue === 'AA-4'),
    false,
  )
  assert.equal(
    panel.reviewRemoteRequests.some(
      (request) => request.args.issue === 'AA-3' || request.args.issue === 'AA-4',
    ),
    false,
  )
  assert.equal(
    panel.reviewRemoteRequests.filter((request) => request.args.issue === 'AA-5').length,
    2,
    'busy is asked again once'
  )
  assert.ok(checkboxFor(panel.dom.content, 'AA-5'))

  const failed = await startPanel({
    payload: okPayload(snapshot({
      claims: [claim({ number: 1 }), claim({ number: 2 })],
    })),
    reviewRemoteRead(args) {
      if (args.issue === 'AA-2') return { state: 'read-failed' }
      return remoteAnswer(args.issue)
    },
  })
  elements(failed.dom.content).find((node) => hasClass(node, 'batch-entry-button')).click()
  await flush(100)
  const failedRow = rowFor(failed.dom.content, 'AA-2')
  assert.match(failedRow.textContent, /The pull request could not be read/)
  const readAgain = elements(failedRow).find((node) => hasClass(node, 'batch-read-again'))
  assert.ok(readAgain)
  const remoteBefore = failed.reviewRemoteRequests.length
  readAgain.click()
  await flush(100)
  assert.equal(failed.reviewRemoteRequests.length, remoteBefore + 1, 'Read again re-reads that row')
})

test('13 changes are listed in full, removable, in normal page scroll and Confirm waits one second apart from the first button', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const claims = []
  for (let index = 1; index <= 13; index += 1) claims.push(claim({ number: index }))
  const panel = await openBatch({ snapshot: snapshot({ claims }), now: () => nowValue })
  for (let index = 1; index <= 13; index += 1) {
    toggleRow(panel.dom.content, 'AA-' + index)
    await flush(2)
  }
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 13 selected')
  assert.equal(continueButtonIn(panel.dom.content).disabled, false)
  const list = elements(panel.dom.content).find((node) => hasClass(node, 'batch-list'))
  const firstWrap = elements(panel.dom.content).find((node) => hasClass(node, 'batch-first'))
  const allNodes = elements(panel.dom.content)
  assert.ok(allNodes.indexOf(continueButtonIn(panel.dom.content)) < allNodes.indexOf(list))
  assert.ok(firstWrap)

  panel.dom.document.documentElement.scrollTop = 500
  continueButtonIn(panel.dom.content).click()
  await flush(3)
  const confirmWrap = confirmWrapIn(panel.dom.content)
  assert.ok(confirmWrap)
  assert.notEqual(confirmWrap.parentNode, firstWrap)
  assert.equal(elements(confirmWrap).includes(continueButtonIn(panel.dom.content)), false)
  assert.equal(continueButtonIn(panel.dom.content).hidden, true)
  assert.equal(panel.dom.document.documentElement.scrollTop, 0, 'confirmation scrolls to the top')
  const entries = confirmEntriesIn(panel.dom.content)
  assert.equal(entries.length, 13)
  const confirmText = confirmWrap.textContent
  assert.doesNotMatch(panel.dom.content.textContent, /and \d+ more/i)
  for (let index = 1; index <= 13; index += 1) {
    assert.match(confirmText, new RegExp('AA-' + index + ', Invented change ' + index))
    assert.match(confirmText, new RegExp(headFor(index).slice(0, 12)))
  }
  assert.equal((confirmText.match(/Repository:/g) || []).length, 13)
  assert.equal((confirmText.match(/Ticket:/g) || []).length, 13)
  assert.equal((confirmText.match(/Pull request:/g) || []).length, 13)
  assert.equal((confirmText.match(/Commit:/g) || []).length, 13)
  assert.equal((confirmText.match(/Open findings:/g) || []).length, 13)
  assert.equal((confirmText.match(/Open comments:/g) || []).length, 13)
  assert.equal((confirmText.match(/Size:/g) || []).length, 13)
  assert.equal(removeButtonsIn(panel.dom.content).length, 13)

  const heading = elements(confirmWrap).find((node) => hasClass(node, 'batch-confirm-title'))
  assert.equal(heading.textContent, 'Are you sure?')
  assert.equal(heading.getAttribute('tabindex'), '-1')
  assert.equal(panel.dom.document.activeElement, heading)
  const orderNodes = elements(panel.dom.content)
  const order = [
    continueButtonIn(panel.dom.content),
    heading,
    elements(confirmWrap).find((node) => hasClass(node, 'batch-confirm-entries')),
    cancelButtonIn(panel.dom.content),
    confirmButtonIn(panel.dom.content),
  ]
  for (let index = 0; index < order.length - 1; index += 1) {
    assert.ok(order[index], 'ordered node ' + index)
    assert.ok(
      orderNodes.indexOf(order[index]) < orderNodes.indexOf(order[index + 1]),
      'node ' + index + ' comes before ' + (index + 1)
    )
  }
  const styleBlock = styleSource.match(/\.batch-confirm-entries\s*\{([^}]*)\}/s)
  assert.ok(styleBlock, 'the confirmation entries style is present')
  assert.equal(/max-height/.test(styleBlock[1]), false)
  assert.equal(/overflow\s*:/.test(styleBlock[1]), false)

  const confirmButton = confirmButtonIn(panel.dom.content)
  assert.equal(confirmButton.disabled, true)
  confirmButton.click()
  await flush(3)
  assert.equal(panel.batchRunRequests.length, 0, 'a click before one second sends nothing')
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  assert.equal(confirmButtonIn(panel.dom.content).disabled, false)

  removeButtonsIn(panel.dom.content)[0].click()
  await flush(2)
  assert.equal(confirmEntriesIn(panel.dom.content).length, 12)
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 12 selected')
  for (let index = 1; index <= 11; index += 1) {
    removeButtonsIn(panel.dom.content)[0].click()
    await flush(2)
  }
  assert.equal(confirmEntriesIn(panel.dom.content).length, 1)
  removeButtonsIn(panel.dom.content)[0].click()
  await flush(2)
  assert.equal(confirmWrapIn(panel.dom.content), null)
  assert.ok(elements(panel.dom.content).find((node) => hasClass(node, 'batch-list')))
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 0 selected')
  assert.equal(panel.dom.document.activeElement, focusNodeIn(panel.dom.content, 'batch-heading'))
})

test('a double press sends one request with the shown commits and polling shows a mixed result with label notice', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const claims = [
    claim({ number: 1 }),
    claim({ number: 2 }),
    claim({ number: 3 }),
    claim({ number: 4 }),
  ]
  let readCount = 0
  const panel = await openBatch({
    snapshot: snapshot({ claims }),
    now: () => nowValue,
    approveBatchRead(args) {
      readCount += 1
      if (readCount === 1) {
        return {
          state: 'running',
          confirmationId: args.confirmationId,
          running: true,
          total: 4,
          done: 1,
          entries: [
            { issue: 'AA-1', word: 'approved' },
            { issue: 'AA-2', word: null },
            { issue: 'AA-3', word: null },
            { issue: 'AA-4', word: null },
          ],
        }
      }
      return {
        state: 'done',
        confirmationId: args.confirmationId,
        running: false,
        total: 4,
        done: 4,
        entries: [
          { issue: 'AA-1', word: 'approved' },
          { issue: 'AA-2', word: 'changed' },
          { issue: 'AA-3', word: 'label-left-behind' },
          { issue: 'AA-4', word: 'unclear' },
        ],
      }
    },
  })
  for (const issue of ['AA-1', 'AA-2', 'AA-3', 'AA-4']) {
    toggleRow(panel.dom.content, issue)
    await flush(2)
  }
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  const confirm = confirmButtonIn(panel.dom.content)
  confirm.click()
  confirm.click()
  await flush(4)
  assert.equal(panel.batchRunRequests.length, 1)
  const request = panel.batchRunRequests[0]
  assert.equal(request.method, 'approve.batch.run')
  assert.deepEqual(Object.keys(request.args).sort(), ['confirmationId', 'entries'])
  assert.match(request.args.confirmationId, /^[A-Za-z0-9_-]{16,64}$/)
  assert.deepEqual(request.args.entries, [
    { issue: 'AA-1', head: headFor(1) },
    { issue: 'AA-2', head: headFor(2) },
    { issue: 'AA-3', head: headFor(3) },
    { issue: 'AA-4', head: headFor(4) },
  ])
  assert.equal(request.options.timeoutMs, 180000)
  assert.equal(confirmButtonIn(panel.dom.content).disabled, true)
  assert.equal(cancelButtonIn(panel.dom.content).disabled, true)
  assert.ok(elements(panel.dom.content).find((node) => hasClass(node, 'batch-sending')))
  assert.equal(panel.batchReadRequests.length, 0)
  t.mock.timers.tick(2000)
  await flush(4)
  assert.equal(panel.batchReadRequests.length, 1)
  assert.equal(panel.batchReadRequests[0].args.confirmationId, request.args.confirmationId)
  assert.equal(panel.batchReadRequests[0].options.timeoutMs, 30000)
  assert.equal(resultEntriesIn(panel.dom.content).length, 0)
  t.mock.timers.tick(2000)
  await flush(4)
  assert.equal(panel.batchReadRequests.length, 2)
  const result = resultEntriesIn(panel.dom.content)
  assert.equal(result.length, 4)
  const byIssue = {}
  for (const entry of result) byIssue[entry.getAttribute('data-batch-result-issue')] = entry
  assert.equal(byIssue['AA-1'].getAttribute('data-batch-result-group'), 'approved')
  assert.match(byIssue['AA-1'].textContent, /Approved\. The factory merges it when its checks pass/)
  assert.equal(byIssue['AA-2'].getAttribute('data-batch-result-group'), 'changed')
  assert.match(byIssue['AA-2'].textContent, /Changed, look again/)
  assert.match(byIssue['AA-2'].textContent, /Look at it again before you approve/)
  assert.equal(byIssue['AA-3'].getAttribute('data-batch-result-group'), 'failed')
  assert.match(byIssue['AA-3'].textContent, /label must be removed on the pull request by hand/)
  assert.equal(byIssue['AA-3'].textContent.includes('not approved'), false)
  assert.equal(byIssue['AA-4'].getAttribute('data-batch-result-group'), 'failed')
  assert.match(byIssue['AA-4'].textContent, /No clear answer\. Check the pull request before you try again/)
  assert.equal(byIssue['AA-4'].textContent.includes('not approved'), false)
  const summary = elements(panel.dom.content).find((node) => hasClass(node, 'batch-summary'))
  assert.ok(summary)
  assert.match(summary.textContent, /Approved: 1/)
  assert.match(summary.textContent, /Changed, look again: 1/)
  assert.match(summary.textContent, /Failed: 2/)
  assert.ok(summary.textContent.includes('The factory merges the approved ones when their checks pass'))
  assert.equal(/\bmerged\b/.test(summary.textContent), false)
  const notice = elements(panel.dom.notices).find((node) => hasClass(node, 'notice-approve-left-behind'))
  assert.ok(notice)
  assert.match(notice.textContent, /AA-3/)
  assert.match(notice.textContent, /label must be removed/)
  t.mock.timers.tick(2000)
  await flush(4)
  assert.equal(panel.batchReadRequests.length, 2, 'polling stops after the result')
})

test('closing and reopening the batch view sends nothing and only reads the last group', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openBatch({
    snapshot: snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] }),
    now: () => nowValue,
    approveBatchRead(args) {
      return {
        state: 'done',
        confirmationId: args.confirmationId,
        running: false,
        total: 2,
        done: 2,
        entries: [
          { issue: 'AA-1', word: 'approved' },
          { issue: 'AA-2', word: 'approved' },
        ],
      }
    },
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  confirmButtonIn(panel.dom.content).click()
  await flush(3)
  assert.equal(panel.batchRunRequests.length, 1)
  t.mock.timers.tick(2000)
  await flush(4)
  assert.equal(resultEntriesIn(panel.dom.content).length, 2)
  const readsBefore = panel.batchReadRequests.length
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-back')).click()
  await flush(3)
  assert.equal(batchViewIn(panel.dom.content), null)
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button')).click()
  await flush(4)
  assert.equal(panel.batchRunRequests.length, 1)
  assert.equal(panel.batchReadRequests.length, readsBefore, 'a finished group is not read again')
  assert.equal(resultEntriesIn(panel.dom.content).length, 2)
  assert.equal(batchViewIn(panel.dom.content) !== null, true)
})

test('Refresh keeps the selection, a changed commit or a ticket that stopped waiting is dropped with a note even while confirming', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let headTwo = headFor(2)
  const renewed = snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] })
  const panel = await startPanel({
    payload: okPayload(snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] })),
    now: () => nowValue,
    reviewRemoteRead(args) {
      if (args.issue === 'AA-2') return remoteAnswer(args.issue, { head: headTwo })
      return remoteAnswer(args.issue)
    },
  })
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button')).click()
  await flush(200)
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  panel.dom.refresh.click()
  await flush(100)
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 2 selected')
  assert.equal(checkboxFor(panel.dom.content, 'AA-1').checked, true)
  assert.equal(checkboxFor(panel.dom.content, 'AA-2').checked, true)

  continueButtonIn(panel.dom.content).click()
  await flush(3)
  assert.equal(confirmEntriesIn(panel.dom.content).length, 2)
  headTwo = 'f'.repeat(40)
  panel.handlers['status.changed'](okPayload(renewed))
  await flush(100)
  assert.equal(confirmEntriesIn(panel.dom.content).length, 1)
  assert.equal(confirmEntriesIn(panel.dom.content)[0].getAttribute('data-batch-entry'), 'AA-1')
  const note = elements(panel.dom.content).find((node) => hasClass(node, 'batch-note'))
  assert.ok(note)
  assert.match(note.textContent, /AA-2 has another commit now/)
  assert.equal(confirmWrapIn(panel.dom.content) !== null, true)

  const stopped = snapshot({
    claims: [claim({ number: 1, status: 'working', stage: 'dev', needsOwner: false })],
  })
  panel.handlers['status.changed'](okPayload(stopped))
  await flush(100)
  assert.equal(confirmWrapIn(panel.dom.content), null)
  assert.ok(elements(panel.dom.content).find((node) => hasClass(node, 'batch-list')))
  const notes = elements(panel.dom.content)
    .filter((node) => hasClass(node, 'batch-note'))
    .map((node) => node.textContent)
  assert.ok(notes.some((text) => /AA-1 is no longer waiting for merge approval/.test(text)))
})

test('hostile ticket text stays plain text and changes neither the request nor the confirmation structure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const hostile =
    '<b onclick=alert(1)>bold</b> <script>alert(1)</script> [link](https://example.invalid/x)\n--head ffff --repo evil ; rm -rf /'
  const claims = [
    claim({ number: 1, title: hostile }),
    claim({ number: 2, title: 'Plain title' }),
  ]
  const panel = await openBatch({
    snapshot: snapshot({ claims }),
    now: () => nowValue,
  })
  const row = rowFor(panel.dom.content, 'AA-1')
  assert.ok(row.textContent.includes(hostile))
  for (const node of elements(row)) {
    assert.equal(['A', 'IMG', 'SCRIPT', 'IFRAME', 'LINK', 'B', 'I', 'U'].includes(node.tagName), false)
    for (const attr of ['href', 'src', 'onclick', 'onerror', 'onmouseover']) {
      assert.equal(node.hasAttribute(attr), false)
    }
  }
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  const confirm = confirmWrapIn(panel.dom.content)
  const confirmText = confirm.textContent
  assert.ok(confirmText.includes(hostile))
  for (const node of elements(confirm)) {
    assert.equal(['A', 'IMG', 'SCRIPT', 'IFRAME', 'LINK', 'B', 'I', 'U'].includes(node.tagName), false)
    for (const attr of ['href', 'src', 'onclick', 'onerror', 'onmouseover']) {
      assert.equal(node.hasAttribute(attr), false)
    }
  }
  assert.equal(confirmEntriesIn(panel.dom.content).length, 2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  confirmButtonIn(panel.dom.content).click()
  await flush(4)
  assert.equal(panel.batchRunRequests.length, 1)
  const args = panel.batchRunRequests[0].args
  assert.deepEqual(Object.keys(args).sort(), ['confirmationId', 'entries'])
  assert.deepEqual(args.entries, [
    { issue: 'AA-1', head: headFor(1) },
    { issue: 'AA-2', head: headFor(2) },
  ])
  const serialised = JSON.stringify(args)
  assert.equal(serialised.includes('alert(1)'), false)
  assert.equal(serialised.includes('--head ffff'), false)
  assert.equal(serialised.includes('rm -rf'), false)
  assert.equal(serialised.includes('example.invalid'), false)
})

test('Escape and Back clear the selection and nothing is written to storage or a cookie', async () => {
  const panel = await openBatch({
    snapshot: snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] }),
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 1 selected')
  for (const listener of panel.windowListeners.keydown || []) {
    listener({ type: 'keydown', key: 'Escape', preventDefault() {} })
  }
  await flush(3)
  assert.equal(batchViewIn(panel.dom.content), null)
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button')).click()
  await flush(200)
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 0 selected')
  assert.ok(elements(panel.dom.content).find((node) => hasClass(node, 'batch-list')))
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  assert.ok(confirmWrapIn(panel.dom.content))
  for (const listener of panel.windowListeners.keydown || []) {
    listener({ type: 'keydown', key: 'Escape', preventDefault() {} })
  }
  await flush(2)
  assert.equal(confirmWrapIn(panel.dom.content), null)
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 1 selected')
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-back')).click()
  await flush(3)
  assert.equal(batchViewIn(panel.dom.content), null)
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button')).click()
  await flush(200)
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 0 selected')
  assert.deepEqual(panel.storageWrites, [])
  assert.deepEqual(panel.cookieWrites, [])
})

test('pressing a title opens details and Back returns to the batch view with the selection kept', async () => {
  const panel = await openBatch({
    snapshot: snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] }),
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  const titleButton = focusNodeIn(panel.dom.content, 'batch-title|AA-2')
  assert.ok(titleButton)
  titleButton.click()
  await flush(50)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'details-view')))
  const back = elements(panel.dom.content).find((node) => hasClass(node, 'back-button'))
  assert.ok(back)
  assert.equal(back.textContent, 'Back to Approve several')
  back.click()
  await flush(10)
  assert.ok(batchViewIn(panel.dom.content))
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 1 selected')
  assert.equal(checkboxFor(panel.dom.content, 'AA-1').checked, true)
})

test('demo batch states show invented selecting, confirming and mixed result pictures without a worker', async () => {
  async function demo(stateName, extra = '') {
    const panel = await startPanel({
      noOrca: true,
      location: {
        protocol: 'https:',
        search: `?demo=1&width=320&state=${stateName}${extra}`,
      },
    })
    await flush(5)
    return panel
  }
  for (const stateName of [
    'batch-select',
    'batch-confirm',
    'batch-confirm-long',
    'batch-result',
  ]) {
    const panel = await demo(stateName)
    assert.equal(panel.requests.length, 0, stateName + ' makes no worker request')
    assert.ok(batchViewIn(panel.dom.content), stateName + ' opens the batch view')
  }
  const selecting = await demo('batch-select')
  const checked = elements(selecting.dom.content).filter(
    (node) => node.tagName === 'INPUT' && node.checked === true,
  )
  assert.equal(checked.length, 3)
  assert.match(rowFor(selecting.dom.content, 'ZZ-123').textContent, /This repository is merged by hand/)
  assert.match(
    rowFor(selecting.dom.content, 'ZZ-124').textContent,
    /Could not read whether the factory may merge here/,
  )
  assert.match(rowFor(selecting.dom.content, 'ZZ-122').textContent, /Checks are failing/)

  const confirm = await demo('batch-confirm')
  assert.equal(confirmEntriesIn(confirm.dom.content).length, 3)
  const heading = focusNodeIn(confirm.dom.content, 'batch-confirm-heading')
  assert.equal(confirm.dom.document.activeElement, heading)
  assert.equal(heading._focusOptions && heading._focusOptions.preventScroll, true)

  const long = await demo('batch-confirm-long')
  assert.equal(confirmEntriesIn(long.dom.content).length, 13)
  assert.doesNotMatch(long.dom.content.textContent, /and \d+ more/i)

  const result = await demo('batch-result')
  const entries = resultEntriesIn(result.dom.content)
  assert.equal(entries.length, 5)
  assert.ok(entries.some((entry) => entry.getAttribute('data-batch-result-group') === 'approved'))
  assert.ok(entries.some((entry) => entry.getAttribute('data-batch-result-group') === 'changed'))
  assert.ok(entries.some((entry) => entry.getAttribute('data-batch-result-group') === 'failed'))
  assert.ok(
    elements(result.dom.notices).some(
      (node) => hasClass(node, 'notice-approve-left-behind') && node.textContent.includes('ZZ-112'),
    ),
  )
  const summary = elements(result.dom.content).find((node) => hasClass(node, 'batch-summary'))
  assert.ok(summary.textContent.includes('The factory merges the approved ones when their checks pass'))

  const wideSelect = await demo('batch-select', '&surface=editor')
  assert.ok(batchViewIn(wideSelect.dom.content))
  const wideConfirm = await demo('batch-confirm', '&surface=editor')
  assert.equal(confirmEntriesIn(wideConfirm.dom.content).length, 3)
})

test('F2: a fresh page reads and shows a running or finished group without sending', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const claims = [claim({ number: 1 }), claim({ number: 2 })]
  const doneId = 'fresh_page_done_0001'
  const doneRecord = {
    state: 'done',
    confirmationId: doneId,
    running: false,
    total: 2,
    done: 2,
    entries: [
      { issue: 'AA-1', word: 'approved' },
      { issue: 'AA-2', word: 'changed' },
    ],
  }
  const done = await startPanel({
    payload: okPayload(snapshot({ claims })),
    approveBatchDiscovery: doneRecord,
  })
  await flush(10)
  assert.equal(done.batchDiscoveryRequests.length, 1)
  assert.deepEqual(done.batchDiscoveryRequests[0].args, {})
  assert.equal(done.batchRunRequests.length, 0)
  assert.ok(batchViewIn(done.dom.content))
  const doneEntries = resultEntriesIn(done.dom.content)
  assert.equal(doneEntries.length, 2)
  assert.equal(doneEntries[0].getAttribute('data-batch-result-issue'), 'AA-1')
  assert.equal(doneEntries[0].getAttribute('data-batch-result-group'), 'approved')
  assert.equal(doneEntries[1].getAttribute('data-batch-result-issue'), 'AA-2')
  assert.equal(doneEntries[1].getAttribute('data-batch-result-group'), 'changed')
  assert.equal(done.batchRunRequests.length, 0)

  const runningId = 'fresh_page_running_0001'
  let readCalls = 0
  const running = await startPanel({
    payload: okPayload(snapshot({ claims })),
    approveBatchDiscovery: {
      state: 'running',
      confirmationId: runningId,
      running: true,
      total: 2,
      done: 1,
      entries: [
        { issue: 'AA-1', word: 'approved' },
        { issue: 'AA-2', word: null },
      ],
    },
    approveBatchRead(args) {
      readCalls += 1
      if (readCalls === 1) {
        return {
          state: 'running',
          confirmationId: args.confirmationId,
          running: true,
          total: 2,
          done: 1,
          entries: [
            { issue: 'AA-1', word: 'approved' },
            { issue: 'AA-2', word: null },
          ],
        }
      }
      return {
        state: 'done',
        confirmationId: args.confirmationId,
        running: false,
        total: 2,
        done: 2,
        entries: [
          { issue: 'AA-1', word: 'approved' },
          { issue: 'AA-2', word: 'approved' },
        ],
      }
    },
  })
  await flush(10)
  assert.equal(running.batchDiscoveryRequests.length, 1)
  assert.deepEqual(running.batchDiscoveryRequests[0].args, {})
  assert.ok(batchViewIn(running.dom.content))
  assert.ok(elements(running.dom.content).find((node) => hasClass(node, 'batch-sending')))
  assert.equal(running.batchRunRequests.length, 0)
  t.mock.timers.tick(2000)
  await flush(6)
  t.mock.timers.tick(2000)
  await flush(6)
  assert.equal(resultEntriesIn(running.dom.content).length, 2)
  assert.equal(running.batchRunRequests.length, 0)
})

test('F3: the last result stays reachable after Back when fewer than two tickets wait', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const claims = [claim({ number: 1 }), claim({ number: 2 })]
  const panel = await openBatch({
    snapshot: snapshot({ claims }),
    now: () => nowValue,
    approveBatchRead(args) {
      return {
        state: 'done',
        confirmationId: args.confirmationId,
        running: false,
        total: 2,
        done: 2,
        entries: [
          { issue: 'AA-1', word: 'approved' },
          { issue: 'AA-2', word: 'changed' },
        ],
      }
    },
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  confirmButtonIn(panel.dom.content).click()
  await flush(4)
  t.mock.timers.tick(2000)
  await flush(6)
  assert.equal(resultEntriesIn(panel.dom.content).length, 2)
  panel.handlers['status.changed'](
    okPayload(snapshot({ claims: [claim({ number: 2 })] })),
  )
  await flush(10)
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-back')).click()
  await flush(3)
  assert.equal(batchViewIn(panel.dom.content), null)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'batch-entry-button')),
    false,
    'no Approve several button with one waiting ticket',
  )
  const entry = offerButtonIn(panel.dom.content)
  assert.ok(entry, 'the result stays reachable through its offer with one waiting ticket')
  entry.click()
  await flush(6)
  assert.ok(batchViewIn(panel.dom.content))
  assert.equal(resultEntriesIn(panel.dom.content).length, 2)
})

test('F4: a status refresh during sending keeps sent tickets and leaves no false note', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const claims = [claim({ number: 1 }), claim({ number: 2 })]
  const panel = await openBatch({
    snapshot: snapshot({ claims }),
    now: () => nowValue,
    approveBatchRead(args) {
      return {
        state: 'done',
        confirmationId: args.confirmationId,
        running: false,
        total: 2,
        done: 2,
        entries: [
          { issue: 'AA-1', word: 'approved' },
          { issue: 'AA-2', word: 'changed' },
        ],
      }
    },
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  confirmButtonIn(panel.dom.content).click()
  await flush(4)
  assert.ok(elements(panel.dom.content).find((node) => hasClass(node, 'batch-sending')))
  panel.handlers['status.changed'](
    okPayload(snapshot({ claims: [claim({ number: 2 })] })),
  )
  await flush(10)
  const sendingEntries = elements(panel.dom.content).filter((node) =>
    hasClass(node, 'batch-sending-entry'),
  )
  assert.equal(sendingEntries.length, 2, 'both sent tickets stay in the progress list')
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'batch-note')),
    false,
    'no false removal note during sending',
  )
  assert.equal(panel.dom.content.textContent.includes('no longer waiting for merge approval'), false)
  t.mock.timers.tick(2000)
  await flush(6)
  assert.equal(resultEntriesIn(panel.dom.content).length, 2)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'batch-note')),
    false,
    'no false removal note on the result',
  )
})

test('F5: Escape in ticket details opened from the batch view keeps the selection', async () => {
  const panel = await openBatch({
    snapshot: snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] }),
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  focusNodeIn(panel.dom.content, 'batch-title|AA-2').click()
  await flush(80)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'details-view')))
  for (const listener of panel.windowListeners.keydown || []) {
    listener({ type: 'keydown', key: 'Escape', preventDefault() {} })
  }
  await flush(5)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'details-view')))
  const approveButton = focusNodeIn(panel.dom.content, 'approve|AA-2')
  assert.ok(approveButton)
  approveButton.click()
  await flush(5)
  assert.ok(confirmWrapIn(panel.dom.content) === null)
  const approveConfirm = elements(panel.dom.content).find((node) => hasClass(node, 'approve-confirm'))
  assert.ok(approveConfirm)
  for (const listener of panel.windowListeners.keydown || []) {
    listener({ type: 'keydown', key: 'Escape', preventDefault() {} })
  }
  await flush(5)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'details-view')))
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'approve-confirm')),
    false,
  )
  const back = elements(panel.dom.content).find((node) => hasClass(node, 'back-button'))
  assert.ok(back)
  assert.equal(back.textContent, 'Back to Approve several')
  back.click()
  await flush(10)
  assert.ok(batchViewIn(panel.dom.content))
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 1 selected')
  assert.equal(checkboxFor(panel.dom.content, 'AA-1').checked, true)
})

test('F6: a ticket that starts waiting while the batch view is open is read and selectable', async () => {
  const first = snapshot({
    claims: [
      claim({ number: 1 }),
      claim({ number: 2 }),
      claim({ number: 3, status: 'working', stage: 'dev', needsOwner: false }),
    ],
  })
  const panel = await openBatch({ snapshot: first })
  assert.equal(rowFor(panel.dom.content, 'AA-3'), null)
  panel.handlers['status.changed'](
    okPayload(
      snapshot({
        claims: [claim({ number: 1 }), claim({ number: 2 }), claim({ number: 3 })],
      }),
    ),
  )
  await flush(250)
  const row = rowFor(panel.dom.content, 'AA-3')
  assert.ok(row, 'the newly waiting ticket is listed')
  assert.equal(/Checking\.\.\./.test(row.textContent), false)
  assert.ok(checkboxFor(panel.dom.content, 'AA-3'))
  assert.ok(panel.reviewRequests.some((request) => request.args.issue === 'AA-3'))
  assert.ok(panel.reviewRemoteRequests.some((request) => request.args.issue === 'AA-3'))
})

test('F7: removal notes are in a live region and announced', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let headTwo = headFor(2)
  const panel = await openBatch({
    snapshot: snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] }),
    now: () => nowValue,
    reviewRemoteRead(args) {
      if (args.issue === 'AA-2') return remoteAnswer(args.issue, { head: headTwo })
      return remoteAnswer(args.issue)
    },
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  headTwo = 'f'.repeat(40)
  panel.handlers['status.changed'](
    okPayload(snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] })),
  )
  await flush(150)
  const notes = elements(panel.dom.content).find((node) => hasClass(node, 'batch-notes'))
  assert.ok(notes)
  assert.equal(notes.getAttribute('role'), 'status')
  assert.equal(notes.getAttribute('aria-live'), 'polite')
  assert.match(notes.textContent, /AA-2 has another commit now/)
  const live = panel.dom.sessionStatus
  assert.ok(live, 'session live region exists')
  assert.match(live.textContent, /AA-2 has another commit now/)
})

test('F8: dismissed label-left-behind notices stay dismissed when a finished result is reopened', async () => {
  const record = {
    state: 'done',
    confirmationId: 'fresh_page_label_0001',
    running: false,
    total: 2,
    done: 2,
    entries: [
      { issue: 'AA-1', word: 'label-left-behind' },
      { issue: 'AA-2', word: 'approved' },
    ],
  }
  const panel = await startPanel({
    payload: okPayload(snapshot()),
    approveBatchDiscovery: record,
    approveBatchRead() {
      return record
    },
  })
  await flush(10)
  const notice = elements(panel.dom.notices).find((node) =>
    hasClass(node, 'notice-approve-left-behind'),
  )
  assert.ok(notice)
  elements(notice)
    .find((node) => hasClass(node, 'approve-left-behind-dismiss'))
    .click()
  await flush(5)
  assert.equal(
    elements(panel.dom.notices).some((node) => hasClass(node, 'notice-approve-left-behind')),
    false,
  )
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-back')).click()
  await flush(3)
  const entry = elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button'))
  assert.ok(entry)
  entry.click()
  await flush(10)
  assert.ok(batchViewIn(panel.dom.content))
  assert.equal(
    elements(panel.dom.notices).some((node) => hasClass(node, 'notice-approve-left-behind')),
    false,
    'the dismissed notice does not return on reopening the result',
  )
})

test('F9: a bad-input or already-used answer shows one group error and no per-ticket result', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  for (const refusalState of ['bad-input', 'already-used']) {
    const panel = await openBatch({
      snapshot: snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] }),
      now: () => nowValue,
      approveBatchRun() {
        return { state: refusalState }
      },
    })
    toggleRow(panel.dom.content, 'AA-1')
    await flush(2)
    toggleRow(panel.dom.content, 'AA-2')
    await flush(2)
    continueButtonIn(panel.dom.content).click()
    await flush(2)
    nowValue += 1000
    t.mock.timers.tick(1000)
    await flush(2)
    confirmButtonIn(panel.dom.content).click()
    await flush(5)
    assert.equal(resultEntriesIn(panel.dom.content).length, 0, refusalState)
    assert.equal(panel.dom.content.textContent.includes('No clear answer'), false, refusalState)
    assert.match(panel.dom.content.textContent, /nothing was sent/, refusalState)
    assert.ok(confirmWrapIn(panel.dom.content), refusalState + ' returns to the confirmation')
  }
})

test('F9: repeated approve.batch.read failures show an error instead of Sending forever', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openBatch({
    snapshot: snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] }),
    now: () => nowValue,
    approveBatchRead() {
      return Promise.reject(new Error('read failed'))
    },
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  confirmButtonIn(panel.dom.content).click()
  await flush(4)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    t.mock.timers.tick(2000)
    await flush(8)
  }
  const errorNode = elements(panel.dom.content).find((node) => hasClass(node, 'batch-poll-error'))
  assert.ok(errorNode, 'a read error is shown')
  assert.match(errorNode.textContent, /Could not read the approval progress/)
  const readsBefore = panel.batchReadRequests.length
  t.mock.timers.tick(2000)
  await flush(8)
  assert.equal(panel.batchReadRequests.length, readsBefore, 'polling stops after the error')
})

test('F11: Escape through the confirmation node and then window closes only the confirmation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const panel = await openBatch({
    snapshot: snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] }),
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  for (const focusId of [
    'batch-confirm-heading',
    'batch-cancel',
    'batch-remove|AA-1',
  ]) {
    if (!confirmWrapIn(panel.dom.content)) {
      continueButtonIn(panel.dom.content).click()
      await flush(2)
    }
    const node = focusNodeIn(panel.dom.content, focusId)
    assert.ok(node, focusId + ' is present')
    passEventThroughNodeThenWindow(node, panel.windowListeners, { key: 'Escape' })
    await flush(3)
    assert.equal(confirmWrapIn(panel.dom.content), null, focusId + ' closes the confirmation')
    assert.ok(batchViewIn(panel.dom.content), focusId + ' keeps the batch view')
    assert.equal(
      continueButtonIn(panel.dom.content).textContent,
      'Continue with 2 selected',
      focusId + ' keeps the selection',
    )
    assert.equal(checkboxFor(panel.dom.content, 'AA-1').checked, true)
    assert.equal(checkboxFor(panel.dom.content, 'AA-2').checked, true)
  }
})

test('F11: Escape through the nested approve confirmation keeps details and the batch selection', async () => {
  const panel = await openBatch({
    snapshot: snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] }),
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  focusNodeIn(panel.dom.content, 'batch-title|AA-2').click()
  await flush(80)
  const approveButton = focusNodeIn(panel.dom.content, 'approve|AA-2')
  assert.ok(approveButton)
  approveButton.click()
  await flush(5)
  const heading = focusNodeIn(panel.dom.content, 'approve-confirm-heading|AA-2')
  assert.ok(heading)
  passEventThroughNodeThenWindow(heading, panel.windowListeners, { key: 'Escape' })
  await flush(5)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'approve-confirm')),
    false,
    'the approve confirmation closes',
  )
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'details-view')))
  const back = elements(panel.dom.content).find((node) => hasClass(node, 'back-button'))
  back.click()
  await flush(10)
  assert.ok(batchViewIn(panel.dom.content))
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 1 selected')
})

test('F12: a failed first read shows the error, offers Read again and a later refresh retries without sending', async () => {
  const claims = [claim({ number: 1 }), claim({ number: 2 })]
  const doneRecord = {
    state: 'done',
    confirmationId: 'fresh_page_done_0001',
    running: false,
    total: 2,
    done: 2,
    entries: [
      { issue: 'AA-1', word: 'approved' },
      { issue: 'AA-2', word: 'changed' },
    ],
  }
  const panel = await startPanel({
    payload: okPayload(snapshot({ claims })),
    approveBatchDiscovery: [new Error('read failed'), doneRecord],
  })
  await flush(10)
  assert.equal(panel.batchDiscoveryRequests.length, 1)
  assert.equal(panel.batchRunRequests.length, 0)
  const errorNode = elements(panel.dom.content).find((node) =>
    hasClass(node, 'batch-discovery-error'),
  )
  assert.ok(errorNode, 'the failed last group read is visible')
  assert.match(errorNode.textContent, /Could not read the last approval group/)
  const again = elements(panel.dom.content).find((node) =>
    hasClass(node, 'batch-discovery-again'),
  )
  assert.ok(again)
  assert.equal(again.textContent, 'Read again')
  again.click()
  await flush(10)
  assert.equal(panel.batchDiscoveryRequests.length, 2)
  assert.equal(panel.batchRunRequests.length, 0)
  assert.equal(batchViewIn(panel.dom.content), null, 'Read again on the list only offers')
  offerButtonIn(panel.dom.content).click()
  await flush(10)
  assert.equal(resultEntriesIn(panel.dom.content).length, 2)
  assert.equal(panel.batchRunRequests.length, 0)

  const second = await startPanel({
    payload: okPayload(snapshot({ claims })),
    approveBatchDiscovery: [new Error('read failed'), doneRecord],
  })
  await flush(10)
  assert.equal(second.batchDiscoveryRequests.length, 1)
  assert.ok(
    elements(second.dom.content).some((node) => hasClass(node, 'batch-discovery-error')),
  )
  second.dom.refresh.click()
  await flush(20)
  assert.equal(second.batchDiscoveryRequests.length, 2)
  assert.equal(second.batchRunRequests.length, 0)
  assert.equal(batchViewIn(second.dom.content), null, 'a retry never opens the group by itself')
  assert.ok(offerButtonIn(second.dom.content))
})

test('F13: a page that did not send a running group shows only progress without confirmation facts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const runningRecord = {
    state: 'running',
    confirmationId: 'foreign_running_0001',
    running: true,
    total: 2,
    done: 1,
    entries: [
      { issue: 'AA-1', word: 'approved' },
      { issue: 'AA-2', word: null },
    ],
  }
  const panel = await startPanel({
    payload: okPayload(snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] })),
    approveBatchDiscovery: runningRecord,
    approveBatchRead(args) {
      return { ...runningRecord, confirmationId: args.confirmationId }
    },
  })
  await flush(10)
  assert.ok(batchViewIn(panel.dom.content))
  assert.equal(panel.dom.content.textContent.includes('Are you sure?'), false)
  assert.equal(/could not read/i.test(panel.dom.content.textContent), false)
  assert.equal(confirmEntriesIn(panel.dom.content).length, 0)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'batch-sending')))
  assert.equal(
    elements(panel.dom.content).filter((node) => hasClass(node, 'batch-sending-entry')).length,
    2,
  )
})

test('selection stops at 50 entries and explains the limit before confirmation', async () => {
  const claims = []
  for (let number = 1; number <= 51; number += 1) claims.push(claim({ number }))
  const panel = await openBatch({ snapshot: snapshot({ claims }) })
  await flush(300)
  assert.match(panel.dom.content.textContent, /at most 50 changes at once/)
  for (let number = 1; number <= 51; number += 1) {
    const box = checkboxFor(panel.dom.content, 'AA-' + number)
    assert.ok(box, 'checkbox for AA-' + number)
    box.click()
    await flush(1)
  }
  assert.equal(continueButtonIn(panel.dom.content).textContent, 'Continue with 50 selected')
  assert.equal(checkboxFor(panel.dom.content, 'AA-51').checked, false)
  assert.ok(
    elements(panel.dom.content).some(
      (node) => hasClass(node, 'batch-note') && /at most 50/.test(node.textContent),
    ),
  )
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  assert.equal(confirmEntriesIn(panel.dom.content).length, 50)
  assert.equal(panel.batchRunRequests.length, 0)
})

test('a lost start response keeps polling the same confirmation id and never resends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let readCount = 0
  const panel = await openBatch({
    snapshot: snapshot({ claims: [claim({ number: 1 }), claim({ number: 2 })] }),
    now: () => nowValue,
    approveBatchRun() {
      return Promise.reject(new Error('start response lost'))
    },
    approveBatchRead(args) {
      readCount += 1
      if (readCount === 1) {
        return {
          state: 'running',
          confirmationId: args.confirmationId,
          running: true,
          total: 2,
          done: 1,
          entries: [
            { issue: 'AA-1', word: 'approved' },
            { issue: 'AA-2', word: null },
          ],
        }
      }
      return {
        state: 'done',
        confirmationId: args.confirmationId,
        running: false,
        total: 2,
        done: 2,
        entries: [
          { issue: 'AA-1', word: 'approved' },
          { issue: 'AA-2', word: 'changed' },
        ],
      }
    },
  })
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  confirmButtonIn(panel.dom.content).click()
  await flush(8)
  assert.equal(panel.batchRunRequests.length, 1)
  assert.equal(panel.batchReadRequests.length, 1)
  assert.equal(panel.batchReadRequests[0].args.confirmationId, panel.batchRunRequests[0].args.confirmationId)
  assert.equal(resultEntriesIn(panel.dom.content).length, 0)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'batch-sending')))
  t.mock.timers.tick(2000)
  await flush(8)
  assert.equal(panel.batchReadRequests.length, 2)
  assert.equal(panel.batchRunRequests.length, 1, 'the approval is not sent again')
  const results = resultEntriesIn(panel.dom.content)
  assert.equal(results.length, 2)
  assert.equal(results[0].getAttribute('data-batch-result-group'), 'approved')
  assert.equal(results[1].getAttribute('data-batch-result-group'), 'changed')
})

test('a running group stays reachable after Back with fewer than two waiting tickets', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const runningRecord = {
    state: 'running',
    confirmationId: 'fresh_page_running_0001',
    running: true,
    total: 2,
    done: 1,
    entries: [
      { issue: 'AA-1', word: 'approved' },
      { issue: 'AA-2', word: null },
    ],
  }
  const panel = await startPanel({
    payload: okPayload(snapshot({ claims: [claim({ number: 1 })] })),
    approveBatchDiscovery: runningRecord,
    approveBatchRead(args) {
      return { ...runningRecord, confirmationId: args.confirmationId }
    },
  })
  await flush(10)
  assert.ok(batchViewIn(panel.dom.content))
  const back = elements(panel.dom.content).find((node) => hasClass(node, 'batch-back'))
  assert.ok(back)
  back.click()
  await flush(3)
  const entry = offerButtonIn(panel.dom.content)
  assert.ok(entry, 'the running group stays reachable through its offer')
  entry.click()
  await flush(6)
  assert.ok(batchViewIn(panel.dom.content))
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'batch-sending')))
})

const DISCOVERY_MATRIX_STATES = [
  'closed',
  'selectingEmpty',
  'selectingSelected',
  'confirming',
  'detailsMain',
  'detailsBatch',
  'settings',
]

function offerButtonIn(content) {
  return elements(content).find((node) => hasClass(node, 'batch-offer-open')) || null
}

function discoveryAgainButtonIn(content) {
  return elements(content).find((node) => hasClass(node, 'batch-discovery-again')) || null
}

function leftBehindNoticeFor(panel, issue) {
  return (
    elements(panel.dom.notices).find(
      (node) =>
        hasClass(node, 'notice-approve-left-behind') &&
        node.getAttribute('data-approve-left-behind') === issue,
    ) || null
  )
}

async function setupDiscoveryMatrixState(panel, stateName) {
  const content = panel.dom.content
  if (stateName === 'closed') return
  if (stateName === 'settings') {
    panel.dom.document.getElementById('open-settings').click()
    await flush(30)
    assert.ok(elements(content).find((node) => hasClass(node, 'settings-page')))
    return
  }
  if (stateName === 'detailsMain') {
    const title =
      focusNodeIn(content, 'title|AA-1') ||
      elements(content).find(
        (node) =>
          node.tagName === 'BUTTON' &&
          /^(merge-)?title\|AA-1/.test(node.getAttribute('data-focus-id') || ''),
      )
    assert.ok(title, 'main list title for AA-1 is present')
    title.click()
    await flush(100)
    assert.ok(elements(content).find((node) => hasClass(node, 'details-view')))
    return
  }
  const entry = elements(content).find((node) => hasClass(node, 'batch-entry-button'))
  assert.ok(entry, 'batch entry button is present')
  entry.click()
  await flush(100)
  assert.ok(batchViewIn(content))
  if (stateName === 'selectingEmpty') return
  toggleRow(content, 'AA-1')
  await flush(2)
  if (stateName === 'selectingSelected') return
  if (stateName === 'confirming') {
    continueButtonIn(content).click()
    await flush(2)
    assert.ok(confirmWrapIn(content))
    return
  }
  if (stateName === 'detailsBatch') {
    const title = focusNodeIn(content, 'batch-title|AA-2')
    assert.ok(title)
    title.click()
    await flush(100)
    assert.ok(elements(content).find((node) => hasClass(node, 'details-view')))
    return
  }
  throw new Error('unknown matrix state ' + stateName)
}

async function triggerDiscoveryMatrixPath(panel, pathName, stateName, resolvePending, answer) {
  const content = panel.dom.content
  if (pathName === 'pageLoad') {
    assert.equal(typeof resolvePending, 'function', 'page load read is still pending')
    resolvePending(answer)
    await flush(14)
    return
  }
  if (pathName === 'statusUpdate') {
    panel.handlers['status.changed'](okPayload(snapshot()))
    await flush(14)
    return
  }
  if (pathName === 'refresh') {
    panel.dom.refresh.click()
    await flush(24)
    return
  }
  if (pathName === 'readAgain') {
    const again = discoveryAgainButtonIn(content)
    assert.ok(again, 'Read again for the last group is present in ' + stateName)
    again.click()
    await flush(14)
    return
  }
  if (pathName === 'back') {
    let back = null
    if (stateName === 'settings') {
      back = elements(content).find((node) => hasClass(node, 'settings-back'))
    } else if (stateName === 'detailsMain' || stateName === 'detailsBatch') {
      back = elements(content).find((node) => hasClass(node, 'back-button'))
    } else {
      back = elements(content).find((node) => hasClass(node, 'batch-back'))
    }
    assert.ok(back, 'Back is present in ' + stateName)
    back.click()
    await flush(14)
    return
  }
  throw new Error('unknown discovery path ' + pathName)
}

function assertDiscoveryShowing(panel, outcome, message) {
  const content = panel.dom.content
  assert.ok(batchViewIn(content), message + ': batch view is shown')
  if (outcome === 'done') {
    assert.equal(resultEntriesIn(content).length, 2, message + ': result entries are shown')
  } else {
    assert.ok(
      elements(content).find((node) => hasClass(node, 'batch-sending')),
      message + ': running progress is shown',
    )
    assert.equal(
      elements(content).filter((node) => hasClass(node, 'batch-sending-entry')).length,
      2,
      message + ': every running ticket is shown',
    )
  }
  assert.equal(offerButtonIn(content), null, message + ': no extra offer is needed')
}

async function runDiscoveryMatrix(paths, outcome, t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const doneRecord = {
    state: 'done',
    confirmationId: 'matrix_done_000001',
    running: false,
    total: 2,
    done: 2,
    entries: [
      { issue: 'AA-1', word: 'approved' },
      { issue: 'AA-2', word: 'label-left-behind' },
    ],
  }
  const runningRecord = {
    state: 'running',
    confirmationId: 'matrix_running_0001',
    running: true,
    total: 2,
    done: 1,
    entries: [
      { issue: 'AA-1', word: 'approved' },
      { issue: 'AA-2', word: 'label-left-behind' },
    ],
  }
  const record = outcome === 'done' ? doneRecord : runningRecord
  const answer = outcome === 'unknown' ? { state: 'unknown' } : record
  for (const pathName of paths) {
    for (const stateName of DISCOVERY_MATRIX_STATES) {
      if (pathName === 'back' && stateName === 'closed') continue
      const label = `${pathName}/${outcome}/${stateName}`
      let discoveryCalls = 0
      let resolvePending = null
      const options = {
        payload: okPayload(snapshot()),
        surface: 'panel',
        approveBatchDiscovery:
          pathName === 'pageLoad'
            ? function () {
                discoveryCalls += 1
                return new Promise(function (resolve) {
                  resolvePending = resolve
                })
              }
            : function () {
                discoveryCalls += 1
                if (discoveryCalls === 1) return Promise.reject(new Error('first read failed'))
                return Promise.resolve(answer)
              },
      }
      if (outcome === 'running') {
        options.approveBatchRead = function (args) {
          return { ...runningRecord, confirmationId: args && args.confirmationId }
        }
      }
      const panel = await startPanel(options)
      await flush(10)
      await setupDiscoveryMatrixState(panel, stateName)
      await triggerDiscoveryMatrixPath(
        panel,
        pathName,
        stateName,
        resolvePending,
        answer,
      )
      assert.equal(panel.batchRunRequests.length, 0, label + ': reading never sends')
      assert.equal(
        panel.batchDiscoveryRequests.length,
        pathName === 'pageLoad' ? 1 : 2,
        label + ': read count',
      )
      if (outcome === 'unknown') {
        assert.equal(leftBehindNoticeFor(panel, 'AA-2'), null, label + ': no label notice')
        assert.equal(offerButtonIn(panel.dom.content), null, label + ': no offer')
        assert.equal(
          elements(panel.dom.content).some((node) => hasClass(node, 'batch-discovery-error')),
          false,
          label + ': discovery error is cleared',
        )
        if (pathName === 'back') {
          if (stateName === 'detailsBatch') {
            assert.ok(batchViewIn(panel.dom.content), label + ': returns to batch view')
            assert.ok(checkboxFor(panel.dom.content, 'AA-1').checked, label + ': selection kept')
          } else {
            assert.equal(batchViewIn(panel.dom.content), null, label + ': stays in the list')
          }
        } else if (stateName === 'closed') {
          assert.equal(batchViewIn(panel.dom.content), null, label + ': no group opens')
        } else if (stateName === 'selectingEmpty' || stateName === 'selectingSelected') {
          assert.ok(batchViewIn(panel.dom.content), label + ': selecting view stays')
          assert.equal(
            checkboxFor(panel.dom.content, 'AA-1').checked,
            stateName === 'selectingSelected',
            label + ': selection state stays',
          )
        } else if (stateName === 'confirming') {
          assert.ok(confirmWrapIn(panel.dom.content), label + ': confirmation stays open')
          assert.equal(confirmEntriesIn(panel.dom.content).length, 1, label + ': entry stays')
        } else if (stateName === 'detailsMain' || stateName === 'detailsBatch') {
          assert.ok(
            elements(panel.dom.content).some((node) => hasClass(node, 'details-view')),
            label + ': details stay open',
          )
        } else if (stateName === 'settings') {
          assert.ok(
            elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')),
            label + ': settings stay open',
          )
        }
        continue
      }
      assert.ok(leftBehindNoticeFor(panel, 'AA-2'), label + ': label notice is raised')
      if (stateName === 'closed' && pathName === 'pageLoad') {
        assertDiscoveryShowing(panel, outcome, label)
        continue
      }
      if (stateName === 'closed') {
        assert.equal(batchViewIn(panel.dom.content), null, label + ': only the first read opens')
      }
      if (pathName === 'back') {
        if (stateName === 'detailsBatch') {
          assert.ok(batchViewIn(panel.dom.content), label + ': returns to selecting view')
          assert.ok(checkboxFor(panel.dom.content, 'AA-1').checked, label + ': selection kept')
        } else {
          assert.equal(batchViewIn(panel.dom.content), null, label + ': Back closes the batch view')
          assert.equal(
            elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')),
            false,
            label + ': Back closes settings',
          )
          assert.equal(
            elements(panel.dom.content).some((node) => hasClass(node, 'details-view')),
            false,
            label + ': Back closes details',
          )
        }
        const offer = offerButtonIn(panel.dom.content)
        assert.ok(offer, label + ': Back keeps and offers the group instead of reopening it')
        offer.click()
        await flush(12)
        assertDiscoveryShowing(panel, outcome, label + ' after opening offer')
        assert.equal(panel.batchRunRequests.length, 0, label + ': opening offer sends nothing')
        continue
      }
      if (pathName === 'readAgain' && stateName === 'selectingEmpty') {
        assertDiscoveryShowing(
          panel,
          outcome,
          label + ': Read again shows the group in place when nothing is selected',
        )
        continue
      }
      const offer = offerButtonIn(panel.dom.content)
      assert.ok(offer, label + ': group is offered while the view stays open')
      if (stateName === 'selectingEmpty' || stateName === 'selectingSelected') {
        assert.ok(batchViewIn(panel.dom.content), label + ': selecting view stays')
        assert.equal(
          checkboxFor(panel.dom.content, 'AA-1').checked,
          stateName === 'selectingSelected',
          label + ': selection is not thrown away',
        )
        assert.equal(
          continueButtonIn(panel.dom.content).textContent,
          'Continue with ' + (stateName === 'selectingSelected' ? '1' : '0') + ' selected',
          label + ': selected count stays',
        )
      } else if (stateName === 'confirming') {
        assert.ok(confirmWrapIn(panel.dom.content), label + ': confirmation stays open')
        assert.equal(confirmEntriesIn(panel.dom.content).length, 1, label + ': entry stays')
      } else if (stateName === 'detailsMain' || stateName === 'detailsBatch') {
        assert.ok(
          elements(panel.dom.content).some((node) => hasClass(node, 'details-view')),
          label + ': details stay open',
        )
      } else if (stateName === 'settings') {
        assert.ok(
          elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')),
          label + ': settings stay open',
        )
      }
      offer.click()
      await flush(12)
      assertDiscoveryShowing(panel, outcome, label + ' after opening offer')
      assert.equal(panel.batchRunRequests.length, 0, label + ': opening offer sends nothing')
    }
  }
}

test('F12 matrix: every path can land on a done group in every open state without losing it or sending', async (t) => {
  await runDiscoveryMatrix(['pageLoad', 'statusUpdate', 'refresh', 'readAgain', 'back'], 'done', t)
})

test('F12 matrix: every path can land on a running group in every open state without losing it or sending', async (t) => {
  await runDiscoveryMatrix(['pageLoad', 'statusUpdate', 'refresh', 'readAgain', 'back'], 'running', t)
})

test('F12 matrix: every path can land on no group in every open state without disturbing it or sending', async (t) => {
  await runDiscoveryMatrix(['pageLoad', 'statusUpdate', 'refresh', 'readAgain', 'back'], 'unknown', t)
})

test('F12: Read again inside an open selecting view keeps the selection and the group after Back with fewer than two waiting tickets', async () => {
  const claims = [claim({ number: 1 }), claim({ number: 2 })]
  const doneRecord = {
    state: 'done',
    confirmationId: 'reviewer_done_0001',
    running: false,
    total: 2,
    done: 2,
    entries: [
      { issue: 'AA-1', word: 'approved' },
      { issue: 'AA-2', word: 'label-left-behind' },
    ],
  }
  let discoveryCalls = 0
  const panel = await startPanel({
    payload: okPayload(snapshot({ claims })),
    approveBatchDiscovery() {
      discoveryCalls += 1
      if (discoveryCalls === 1) return Promise.reject(new Error('first read failed'))
      return Promise.resolve(doneRecord)
    },
  })
  await flush(10)
  assert.ok(
    elements(panel.dom.content).some((node) => hasClass(node, 'batch-discovery-error')),
  )
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button')).click()
  await flush(100)
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  assert.ok(batchViewIn(panel.dom.content))
  const again = discoveryAgainButtonIn(panel.dom.content)
  assert.ok(again)
  again.click()
  await flush(14)
  assert.equal(panel.batchRunRequests.length, 0)
  assert.ok(batchViewIn(panel.dom.content), 'the selecting view stays open')
  assert.equal(checkboxFor(panel.dom.content, 'AA-1').checked, true, 'selection kept')
  assert.equal(
    continueButtonIn(panel.dom.content).textContent,
    'Continue with 1 selected',
  )
  assert.ok(leftBehindNoticeFor(panel, 'AA-2'), 'label notice raised')
  assert.ok(offerButtonIn(panel.dom.content), 'the group is offered')
  panel.handlers['status.changed'](
    okPayload(snapshot({ claims: [claim({ number: 2 })] })),
  )
  await flush(20)
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-back')).click()
  await flush(14)
  assert.equal(batchViewIn(panel.dom.content), null)
  const entry = offerButtonIn(panel.dom.content)
  assert.ok(entry, 'the group stays reachable with fewer than two waiting tickets')
  entry.click()
  await flush(14)
  assert.ok(batchViewIn(panel.dom.content))
  assert.equal(resultEntriesIn(panel.dom.content).length, 2)
  assert.ok(leftBehindNoticeFor(panel, 'AA-2'))
  assert.equal(panel.batchRunRequests.length, 0)
})

test('F15(a): Back from the batch view keeps and offers a late result instead of reopening it', async () => {
  const claims = [claim({ number: 1 }), claim({ number: 2 })]
  const doneRecord = {
    state: 'done',
    confirmationId: 'review_f15a_0001',
    running: false,
    total: 2,
    done: 2,
    entries: [
      { issue: 'AA-1', word: 'approved' },
      { issue: 'AA-2', word: 'changed' },
    ],
  }
  const panel = await startPanel({
    payload: okPayload(snapshot({ claims })),
    approveBatchDiscovery: [new Error('first read failed'), doneRecord],
  })
  await flush(10)
  assert.ok(
    elements(panel.dom.content).some((node) => hasClass(node, 'batch-discovery-error')),
    'the failed first read is visible',
  )
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button')).click()
  await flush(10)
  assert.ok(batchViewIn(panel.dom.content), 'Approve several opened')
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-back')).click()
  await flush(14)
  assert.equal(
    batchViewIn(panel.dom.content),
    null,
    'Back closes the batch view and does not reopen it on the late result',
  )
  assert.equal(panel.batchDiscoveryRequests.length, 2, 'Back retried the failed read')
  assert.equal(resultEntriesIn(panel.dom.content).length, 0, 'the result is not shown without opening it')
  const offer = offerButtonIn(panel.dom.content)
  assert.ok(offer, 'the late result is kept and offered on the main list')
  offer.click()
  await flush(10)
  assert.ok(batchViewIn(panel.dom.content))
  assert.equal(resultEntriesIn(panel.dom.content).length, 2)
  assert.equal(panel.batchRunRequests.length, 0)
})

test('F15(b): Back while a confirmed group is sending keeps it running and offers it instead of reopening the progress', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const claims = [claim({ number: 1 }), claim({ number: 2 })]
  const panel = await startPanel({
    payload: okPayload(snapshot({ claims })),
    approveBatchDiscovery: new Error('first read failed'),
    now: () => nowValue,
    approveBatchRead(args) {
      return {
        state: 'running',
        confirmationId: args.confirmationId,
        running: true,
        total: 2,
        done: 0,
        entries: [
          { issue: 'AA-1', word: null },
          { issue: 'AA-2', word: null },
        ],
      }
    },
  })
  await flush(10)
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button')).click()
  await flush(10)
  toggleRow(panel.dom.content, 'AA-1')
  await flush(2)
  toggleRow(panel.dom.content, 'AA-2')
  await flush(2)
  continueButtonIn(panel.dom.content).click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  confirmButtonIn(panel.dom.content).click()
  await flush(4)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'batch-sending')))
  t.mock.timers.tick(2000)
  await flush(8)
  elements(panel.dom.content).find((node) => hasClass(node, 'batch-back')).click()
  await flush(14)
  assert.equal(
    batchViewIn(panel.dom.content),
    null,
    'Back closes the view instead of reopening the progress',
  )
  const offer = offerButtonIn(panel.dom.content)
  assert.ok(offer, 'the running group is kept and offered, not reopened')
  assert.equal(panel.batchRunRequests.length, 1, 'nothing is sent again')
  offer.click()
  await flush(10)
  assert.ok(batchViewIn(panel.dom.content))
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'batch-sending')))
})

test('F15(c): Back from Settings keeps and offers a late result instead of jumping into it', async () => {
  const claims = [claim({ number: 1 }), claim({ number: 2 })]
  const doneRecord = {
    state: 'done',
    confirmationId: 'review_f15c_0001',
    running: false,
    total: 2,
    done: 2,
    entries: [
      { issue: 'AA-1', word: 'approved' },
      { issue: 'AA-2', word: 'changed' },
    ],
  }
  const panel = await startPanel({
    payload: okPayload(snapshot({ claims })),
    approveBatchDiscovery: [new Error('first read failed'), doneRecord],
  })
  await flush(10)
  panel.dom.document.getElementById('open-settings').click()
  await flush(30)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')))
  const back = elements(panel.dom.content).find((node) => hasClass(node, 'settings-back'))
  assert.ok(back)
  back.click()
  await flush(14)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')),
    false,
    'Settings closes',
  )
  assert.equal(
    batchViewIn(panel.dom.content),
    null,
    'Back lands on the main list, not the batch result',
  )
  assert.equal(panel.batchDiscoveryRequests.length, 2, 'Back retried the failed read')
  const offer = offerButtonIn(panel.dom.content)
  assert.ok(offer, 'the result is kept and offered instead')
  offer.click()
  await flush(10)
  assert.ok(batchViewIn(panel.dom.content))
  assert.equal(resultEntriesIn(panel.dom.content).length, 2)
})

test('F16: an offered running group is polled by id until it finishes and raises its notice', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const claims = [claim({ number: 1 }), claim({ number: 2 })]
  const runningRecord = {
    state: 'running',
    confirmationId: 'review_f16_0001',
    running: true,
    total: 1,
    done: 0,
    entries: [{ issue: 'ZZ-1', word: null }],
  }
  const doneRecord = {
    state: 'done',
    confirmationId: 'review_f16_0001',
    running: false,
    total: 1,
    done: 1,
    entries: [{ issue: 'ZZ-1', word: 'label-left-behind' }],
  }
  const panel = await startPanel({
    payload: okPayload(snapshot({ claims })),
    approveBatchDiscovery: [new Error('first read failed'), runningRecord],
    approveBatchRead(args) {
      return { ...doneRecord, confirmationId: args.confirmationId }
    },
  })
  await flush(10)
  const title = elements(panel.dom.content).find(
    (node) =>
      node.tagName === 'BUTTON' &&
      /^(merge-)?title\|AA-1/.test(node.getAttribute('data-focus-id') || ''),
  )
  assert.ok(title, 'a ticket title is present')
  title.click()
  await flush(100)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'details-view')))
  panel.handlers['status.changed'](okPayload(snapshot({ claims })))
  await flush(14)
  const offer = offerButtonIn(panel.dom.content)
  assert.ok(offer, 'the running group is offered, not opened over the open details')
  assert.equal(leftBehindNoticeFor(panel, 'ZZ-1'), null, 'no notice before it finishes')
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'details-view')),
    true,
    'the open details view is not disturbed',
  )
  assert.equal(panel.batchReadRequests.length, 0, 'the offer alone sends nothing yet')
  t.mock.timers.tick(2000)
  await flush(10)
  assert.ok(panel.batchReadRequests.length >= 1, 'the offered group is polled by id')
  assert.ok(leftBehindNoticeFor(panel, 'ZZ-1'), 'the label notice is raised once it finishes')
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'details-view')),
    true,
    'the open view stays on details',
  )
  assert.equal(batchViewIn(panel.dom.content), null, 'the batch view never opens by itself')
  assert.equal(panel.batchRunRequests.length, 0, 'reading never sends')
})
