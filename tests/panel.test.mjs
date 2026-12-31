import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DETAIL_TIMEOUT_MS, REMOTE_DETAIL_TIMEOUT_MS } from '../worker/run-detail.mjs'
import { CLOSE_FALLBACK_MS, KILL_GRACE_MS } from '../worker/run-status.mjs'
import { ownerNeedsFor } from '../worker/owner-needs.mjs'
import { shapeStatus } from '../worker/shape.mjs'
import { shapeRemote, shapeReview } from '../worker/review-shape.mjs'
import { STALE_AFTER_MS, statusBarItemFor } from '../worker/status-bar.mjs'
import {
  FakeNode,
  bubbleEventThroughAncestorsThenWindow,
  createPanelDocument,
  passEventThroughNodeThenWindow,
  walk,
} from './fake-dom.mjs'

const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')

function extractScript() {
  const match = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(match, 'panel script is present')
  return match[1]
}

function extractStyle() {
  const match = html.match(/<style>([\s\S]*?)<\/style>/)
  assert.ok(match, 'panel style is present')
  return match[1]
}

const scriptSource = extractScript()
const styleSource = extractStyle()

function loadViewModel() {
  const region = scriptSource.match(/\/\/ BEGIN VIEW MODEL([\s\S]*?)\/\/ END VIEW MODEL/)
  assert.ok(region, 'view model markers are present')
  const factory = new Function(
    `${region[1]}\nreturn { STEP_NAMES, STAGE_TO_STEP, GROUP_DEFS, COLUMN_DEFS, STATUS_WORDS, ROLE_ORDER, TICKET_STEP_DEFS, stepForStage, stepForClaim, claimNeedsOwner, groupForClaim, columnForTicket, statusWord, isHandingOver, wordForClaim, roleLine, mergeLineMessage, mergeCardWords, mergeWaitingText, buildViewModel, buildTicketRoles, vmRolesBefore, ticketSteps }`,
  )
  return factory()
}

const viewModel = loadViewModel()

function loadFreshness() {
  const region = scriptSource.match(/\/\/ BEGIN FRESHNESS([\s\S]*?)\/\/ END FRESHNESS/)
  assert.ok(region, 'freshness markers are present')
  const factory = new Function(
    `${region[1]}\nreturn { STALE_AFTER_MS, AGE_TICK_MS, SOURCE_LABELS, ageText, lastUpdateText, failedSourceLabels, freshnessFor }`,
  )
  return factory()
}

const freshnessKit = loadFreshness()

function loadSessions() {
  const region = scriptSource.match(/\/\/ BEGIN SESSIONS([\s\S]*?)\/\/ END SESSIONS/)
  assert.ok(region, 'sessions markers are present')
  const factory = new Function(
    `${region[1]}\nreturn { SESSION_OPEN_MESSAGES, sessionRoleWord, sessionStageWord, sessionRunningWord, sessionStartedText, sessionFacts, sessionOpenMessage, sessionOpenHidesButton, sessionOpenIsTicketWide, sessionAnswerAccepted, sessionSectionMessage, sessionHistoryNotes }`,
  )
  return factory()
}

const sessionsKit = loadSessions()

function loadReview() {
  const region = scriptSource.match(/\/\/ BEGIN REVIEW([\s\S]*?)\/\/ END REVIEW/)
  assert.ok(region, 'review markers are present')
  const factory = new Function(
    `${region[1]}\nreturn { REVIEW_AMBIGUOUS_MESSAGE, REVIEW_READ_UNKNOWN_MESSAGE, reviewReadNotice, reviewedCommitState, reviewShortHead, reviewVerdictInfo, reviewChecksSummaryInfo, reviewCheckStateWord, reviewCountText, reviewRoundLine, reviewNewestRound, reviewReviewedHead, reviewLocalMessage }`,
  )
  return factory()
}

const reviewKit = loadReview()

function loadApprove() {
  const region = scriptSource.match(/\/\/ BEGIN APPROVE([\s\S]*?)\/\/ END APPROVE/)
  assert.ok(region, 'approve markers are present')
  const factory = new Function(
    `${region[1]}\nreturn { APPROVE_MAX_AGE_MS, APPROVE_REASON_TEXT, APPROVE_RESULT_TEXT, approveReasonText, approveReasonReadAgain, approveAvailability, approveResultMessage, approveConfirmFacts, approvePendingRecord, approvePendingMatches, renderApprove }`,
  )
  return factory()
}

const approveKit = loadApprove()

function loadSettings() {
  const region = scriptSource.match(/\/\/ BEGIN SETTINGS([\s\S]*?)\/\/ END SETTINGS/)
  assert.ok(region, 'settings markers are present')
  const factory = new Function(
    `${region[1]}\nreturn { SETTINGS_REFUSAL_TEXT, SETTINGS_PAUSE_REFUSAL_TEXT, settingsSentence, settingsOptionSentence, settingsRowTitle, settingsRefusalText, settingsPauseRefusalText, settingsRowNotes, settingsCanSave, settingsStepTarget, settingsPauseState, settingsTimeText, settingsValueLabel, settingsPausedNoticeText, settingsTokenForValue }`,
  )
  return factory()
}

const settingsKit = loadSettings()

function loadRelease() {
  const region = scriptSource.match(/\/\/ BEGIN RELEASE([\s\S]*?)\/\/ END RELEASE/)
  assert.ok(region, 'release markers are present')
  const factory = new Function(
    `${region[1]}\nreturn { releaseIsKey, releaseOptionValue, releaseOptionLabel, releaseMatchesFilter, releaseFilterOptions, releaseFilterValueAllowed, releaseFilterTickets, releaseCountText, releaseHiddenText, releaseConfirmationSentence, releaseResultText, releaseTicketSignature, releaseBlockerKeysText }`,
  )
  return factory()
}

const releaseKit = loadRelease()

function flush() {
  return new Promise((resolve) => setImmediate(resolve))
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

function claim(overrides = {}) {
  return {
    issue: 'AA-1',
    title: 'An invented ticket',
    issueUrl: 'https://linear.app/example/issue/AA-1',
    kind: 'impl',
    repository: 'alpha',
    stage: 'dev',
    status: 'working',
    statusReason: null,
    needsOwner: false,
    ownerAction: null,
    attempts: 1,
    skipped: [],
    startedAt: null,
    stageStartedAt: null,
    lastProgressAt: null,
    waitingSince: null,
    timeoutAt: null,
    blockedBy: { pr: null, issue: null },
    review: { route: null, verdict: null, approved: null, waitUntil: null },
    pr: { number: null, url: null, state: null, checks: null },
    worker: { role: 'developer', live: true, model: 'example-provider/example-model' },
    workspace: { name: null, branch: null },
    ...overrides,
  }
}

function baseSnapshot(overrides = {}) {
  return {
    schemaVersion: 1,
    generatedAt: '2026-02-01T12:00:00Z',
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
    repositories: [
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
        forge: 'gitlab',
        url: 'https://gitlab.com/example-org/beta',
        mergeMode: 'auto',
      },
    ],
    claims: [],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [
      { name: 'factory-files', state: 'ok', readAt: '2026-02-01T12:00:00Z', message: null },
    ],
    ...overrides,
  }
}

function okPayload(snapshot) {
  return {
    state: 'ok',
    reason: null,
    readAt: '2026-02-01T12:00:00Z',
    snapshot,
    lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
  }
}

async function startPanel(options = {}) {
  const dom = createPanelDocument()
  if (typeof options.headerHeight === 'number') dom.header.offsetHeight = options.headerHeight
  const payloads = Array.isArray(options.payloads) ? options.payloads.slice() : [options.payload]
  const requests = []
  const handlers = {}
  const hostCalls = []
  const documentGets = []
  const surfaceRequests = []
  const cachedRequests = []
  const tabRequests = []
  const sessionsRequests = []
  const sessionOpenRequests = []
  const reviewRequests = []
  const reviewRemoteRequests = []
  const cardOpenRequests = []
  const approveRequests = []
  const releaseListRequests = []
  const releaseRunRequests = []
  const releaseReadRequests = []
  const settingsRequests = []
  const settingsSetRequests = []
  const pauseRequests = []
  function sessionReply(behavior, args, fallback) {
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
  function withRequestTimeout(result, requestOptions) {
    if (options.enforceRequestTimeout !== true) return result
    const timeoutMs =
      requestOptions && typeof requestOptions.timeoutMs === 'number'
        ? requestOptions.timeoutMs
        : null
    if (timeoutMs === null) return result
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        reject(new Error('request timed out'))
      }, timeoutMs)
      Promise.resolve(result).then(
        function (value) {
          clearTimeout(timer)
          resolve(value)
        },
        function (error) {
          clearTimeout(timer)
          reject(error)
        },
      )
    })
  }
  const orca = options.noOrca
    ? undefined
    : {
        document: {
          get: function () {
            documentGets.push(true)
            return Promise.resolve({ kind: 'text', text: 'invented document' })
          },
        },
        plugin: {
          request: function (method, args, requestOptions) {
            requests.push({ method, args, options: requestOptions })
            if (method === 'surface.read') {
              surfaceRequests.push({ method, args, options: requestOptions })
              if (options.surfaceNever) return new Promise(function () {})
              if (options.surfaceError) return Promise.reject(new Error('no surface'))
              if (Object.prototype.hasOwnProperty.call(options, 'surfaceResult')) {
                return Promise.resolve(options.surfaceResult)
              }
              return Promise.resolve(options.surface ?? 'panel')
            }
            if (method === 'status.cached') {
              cachedRequests.push({ method, args, options: requestOptions })
              if (!Object.prototype.hasOwnProperty.call(options, 'cachedPayload')) {
                return Promise.resolve(null)
              }
              if (options.cachedPayload === 'PENDING') return new Promise(function () {})
              if (options.cachedPayload instanceof Error) {
                return Promise.reject(options.cachedPayload)
              }
              return Promise.resolve(options.cachedPayload)
            }
            if (method === 'tab.open') {
              tabRequests.push({ method, args, options: requestOptions })
              if (options.tabError) return Promise.reject(new Error('tab refused'))
              return Promise.resolve(options.tabResponse ?? { state: 'opened' })
            }
            if (method === 'sessions.read') {
              sessionsRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.sessionsRead, args, {
                  state: 'ok',
                  issue: args && args.issue,
                  sessions: [],
                  sessionsOmitted: 0,
                  historyState: 'complete',
                  workspaceKnown: false,
                }),
                requestOptions,
              )
            }
            if (method === 'session.open') {
              sessionOpenRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.sessionOpen, args, 'opened'),
                requestOptions,
              )
            }
            if (method === 'review.read') {
              reviewRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.reviewRead, args, {
                  state: 'ok',
                  issue: args && args.issue,
                  review: null,
                  factoryFilesOk: true,
                  prNumber: null,
                }),
                requestOptions,
              )
            }
            if (method === 'review.remote.read') {
              reviewRemoteRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.reviewRemoteRead, args, {
                  state: 'no-pull-request',
                  issue: args && args.issue,
                  remote: null,
                  forgeOk: false,
                  approval: null,
                  pullRequest: null,
                }),
                requestOptions,
              )
            }
            if (method === 'approve.run') {
              approveRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.approveRun, args, {
                  state: 'approved',
                  issue: args && args.issue,
                }),
                requestOptions,
              )
            }
            if (method === 'approve.batch.read') {
              return withRequestTimeout(
                sessionReply(options.approveBatchRead, args, { state: 'unknown' }),
                requestOptions,
              )
            }
            if (method === 'release.list.start') {
              releaseListRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.releaseListStart, args, { state: 'started' }),
                requestOptions,
              )
            }
            if (method === 'release.run') {
              releaseRunRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.releaseRun, args, { state: 'started', runId: 'release-1' }),
                requestOptions,
              )
            }
            if (method === 'release.read') {
              releaseReadRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.releaseRead, args, {
                  list: { reading: false, answer: null },
                  run: null,
                }),
                requestOptions,
              )
            }
            if (method === 'settings.read') {
              settingsRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.settingsRead, args, {
                  state: 'ok',
                  actionsEnabled: true,
                  settings: [],
                }),
                requestOptions,
              )
            }
            if (method === 'settings.set') {
              settingsSetRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.settingsSet, args, {
                  state: 'ok',
                  actionsEnabled: true,
                  settings: [],
                }),
                requestOptions,
              )
            }
            if (method === 'pause.run') {
              pauseRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.pauseRun, args, {
                  state: 'done',
                  pauseStateRead: true,
                }),
                requestOptions,
              )
            }
            if (method === 'card.open') {
              cardOpenRequests.push({ method, args, options: requestOptions })
              return withRequestTimeout(
                sessionReply(options.cardOpen, args, { state: 'sent' }),
                requestOptions,
              )
            }
            const next = payloads.length > 1 ? payloads.shift() : payloads[0]
            if (next === 'PENDING') return new Promise(function () {})
            if (next instanceof Error) return Promise.reject(next)
            if (next && typeof next.then === 'function') return next
            return Promise.resolve(next)
          },
          on: function (name, handler) {
            handlers[name] = handler
          },
        },
        host: {
          call: function (name, args) {
            hostCalls.push({ name, args })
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
      now: typeof nowValue === 'function' ? nowValue : function () {
        return nowValue
      },
    },
  }
  if (typeof options.setInterval === 'function') windowObject.setInterval = options.setInterval
  const windowListeners = {}
  windowObject.addEventListener = function (type, listener) {
    const key = String(type)
    if (!windowListeners[key]) windowListeners[key] = []
    windowListeners[key].push(listener)
  }
  const resizeObservers = []
  if (options.noResizeObserver !== true) {
    windowObject.ResizeObserver = function (callback) {
      if (options.resizeObserverConstructorThrows === true) {
        throw new Error('observer constructor failed')
      }
      const observer = {
        callback,
        observed: [],
        observe: function (node) {
          if (options.resizeObserverObserveThrows === true) {
            throw new Error('observer observe failed')
          }
          observer.observed.push(node)
        },
        unobserve: function () {},
        disconnect: function () {},
      }
      resizeObservers.push(observer)
      return observer
    }
  }
  let source = scriptSource
  if (typeof options.appendScript === 'string') {
    const closeIndex = source.lastIndexOf('})()')
    assert.notEqual(closeIndex, -1, 'the panel script closes its scope')
    source = source.slice(0, closeIndex) + options.appendScript + '\n' + source.slice(closeIndex)
  }
  const run = new Function('window', 'document', source)
  run(windowObject, dom.document)
  await flush()
  return {
    dom,
    requests,
    handlers,
    hostCalls,
    documentGets,
    surfaceRequests,
    cachedRequests,
    tabRequests,
    sessionsRequests,
    sessionOpenRequests,
    reviewRequests,
    reviewRemoteRequests,
    cardOpenRequests,
    approveRequests,
    releaseListRequests,
    releaseRunRequests,
    releaseReadRequests,
    settingsRequests,
    settingsSetRequests,
    pauseRequests,
    windowListeners,
    resizeObservers,
    window: windowObject,
  }
}

function elements(root) {
  return walk(root).filter((node) => node.nodeType === 1)
}

function contentWidthObserver(panel) {
  return panel.resizeObservers.find((observer) => observer.observed.includes(panel.dom.content))
}

function resizePanelWidth(panel, width) {
  const observer = contentWidthObserver(panel)
  assert.ok(observer, 'the width observer observes the page main container')
  observer.callback([{ target: panel.dom.content, contentRect: { width } }])
}

function hasClass(node, name) {
  return node.classList.contains(name)
}

function cardsIn(content) {
  return elements(content).filter((node) => hasClass(node, 'card'))
}

function cardByKey(content, key) {
  return cardsIn(content).find((card) => {
    const top = elements(card).find((node) => hasClass(node, 'card-top'))
    if (top && top.firstChild && top.firstChild.textContent === key) return true
    return elements(card).some((node) => hasClass(node, 'title') && node.textContent === key)
  })
}

function isInertNode(node) {
  let current = node
  while (current) {
    if (typeof current.hasAttribute === 'function' && current.hasAttribute('inert')) return true
    current = current.parentNode
  }
  return false
}

function liveText(root) {
  function collect(node) {
    if (!node) return ''
    if (node.nodeType === 3) return node.textContent
    if (typeof node.hasAttribute === 'function' && node.hasAttribute('inert')) return ''
    return node.childNodes.map(collect).join('')
  }
  return collect(root)
}

function accessibleText(node) {
  if (node.nodeType === 3) return node.textContent
  if (node.hidden) return ''
  if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return ''
  return node.childNodes.map(accessibleText).join('')
}

function accessibleName(node) {
  const text = accessibleText(node).replace(/\s+/g, ' ').trim()
  return text || node.getAttribute('title') || ''
}

function zeroBadges(content) {
  return elements(content).filter(
    (node) => hasClass(node, 'count-badge') && node.textContent === '0',
  )
}

function capacityNode(content) {
  return elements(content).find((node) => hasClass(node, 'capacity'))
}

function capacityInfo(content) {
  const node = capacityNode(content)
  assert.ok(node, 'places bar is present')
  const filled = elements(node).filter((child) => hasClass(child, 'capacity-slot-filled'))
  const empty = elements(node).filter((child) => hasClass(child, 'capacity-slot-empty'))
  const used = elements(node).find((child) => hasClass(child, 'capacity-used'))
  const free = elements(node).find((child) => hasClass(child, 'capacity-free'))
  const unknown = elements(node).find((child) => hasClass(child, 'capacity-unknown'))
  return {
    node,
    ariaLabel: node.getAttribute('aria-label'),
    filled: filled.length,
    empty: empty.length,
    used: used ? used.textContent : null,
    free: free ? free.textContent : null,
    unknown: unknown ? unknown.textContent : null,
    proportional: elements(node).filter((child) => hasClass(child, 'capacity-bar-proportional')).length,
    fill: elements(node).find((child) => hasClass(child, 'capacity-fill')) || null,
  }
}

function listSection(content, key) {
  return elements(content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'group') && hasClass(node, 'group-' + key),
  )
}

function listSectionCount(content, key) {
  const section = listSection(content, key)
  assert.ok(section, `list section ${key} is present`)
  const badge = elements(section).find((node) => hasClass(node, 'count-badge'))
  assert.ok(badge, `list section ${key} has a count badge`)
  return Number(badge.textContent)
}

function listSectionKeys(content, key) {
  const section = listSection(content, key)
  if (!section) return []
  return cardsIn(section).map((card) => card.getAttribute('data-ticket-key'))
}

function relativeLuminance(hex) {
  const value = hex.replace('#', '')
  const channels = [0, 2, 4]
    .map((index) => parseInt(value.slice(index, index + 2), 16) / 255)
    .map((channel) =>
      channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4),
    )
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function contrastRatio(a, b) {
  const first = relativeLuminance(a)
  const second = relativeLuminance(b)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

function mixHex(foreground, background, alpha) {
  const fg = foreground.replace('#', '')
  const bg = background.replace('#', '')
  let mixed = '#'
  for (const index of [0, 2, 4]) {
    const fgChannel = parseInt(fg.slice(index, index + 2), 16)
    const bgChannel = parseInt(bg.slice(index, index + 2), 16)
    const channel = Math.round(alpha * fgChannel + (1 - alpha) * bgChannel)
    mixed += channel.toString(16).padStart(2, '0')
  }
  return mixed
}

function tokenBlock(style, startText) {
  const start = style.indexOf(startText)
  assert.notEqual(start, -1, `${startText} block exists`)
  const open = style.indexOf('{', start)
  const close = style.indexOf('}', open)
  assert.notEqual(open, -1)
  assert.notEqual(close, -1)
  return style.slice(open + 1, close)
}

function parseTokens(block) {
  const tokens = {}
  for (const declaration of block.split(';')) {
    const match = declaration.match(/--sf-([a-z-]+)\s*:\s*([^;]+)$/)
    if (!match) continue
    const name = match[1]
    const value = match[2].trim()
    if (/^#[0-9a-fA-F]{6}$/.test(value)) {
      tokens[name] = value
      continue
    }
    const fallback = value.match(/var\([^,]+,\s*(#[0-9a-fA-F]{6})\s*\)/)
    if (fallback) tokens[name] = fallback[1]
  }
  return tokens
}

test('every shaper stage maps to one of the seven factory line steps or to none', () => {
  const stages = [
    'claimed',
    'triage',
    'architect',
    'spec',
    'dev',
    'qa',
    'review',
    'fix',
    'idea-design',
    'idea-criteria',
    'awaiting-approval',
    'ci-wait',
    'merge-queue',
    'merging',
    'pr-maintenance',
    'done',
    'released',
  ]
  const expected = {
    claimed: 'Architect',
    triage: 'Architect',
    architect: 'Architect',
    'idea-design': 'Architect',
    spec: 'Spec Validator',
    'idea-criteria': 'Spec Validator',
    dev: 'Developer',
    fix: 'Developer',
    'pr-maintenance': 'Developer',
    qa: 'QA Validator',
    review: 'Code Reviewer',
    'ci-wait': 'Code Reviewer',
    'awaiting-approval': 'Merging',
    'merge-queue': 'Merging',
    merging: 'Merging',
    done: null,
    released: null,
  }
  assert.deepEqual(Object.keys(expected).sort(), stages.slice().sort())
  assert.deepEqual(viewModel.STEP_NAMES, [
    'Architect',
    'Spec Validator',
    'Developer',
    'QA Validator',
    'Code Reviewer',
    'Merging',
    'You',
  ])
  for (const stage of stages) {
    const step = viewModel.stepForStage(stage)
    assert.equal(step, expected[stage], `stage ${stage}`)
    assert.ok(step === null || viewModel.STEP_NAMES.includes(step))
    const ownerStep = viewModel.stepForClaim(claim({ stage, needsOwner: true }))
    assert.equal(ownerStep, 'You', `owner step for ${stage}`)
  }
  assert.equal(viewModel.stepForStage('fix'), 'Developer')
  assert.equal(viewModel.stepForStage('merging'), 'Merging')
  assert.equal(viewModel.stepForStage('ci-wait'), 'Code Reviewer')
  assert.equal(viewModel.stepForStage('triage'), 'Architect')
  assert.equal(viewModel.stepForStage('mystery'), null)
  assert.equal(viewModel.stepForStage(undefined), null)
  assert.equal(viewModel.stepForStage(null), null)
  assert.equal(viewModel.stepForClaim(claim({ stage: 'dev', needsOwner: false })), 'Developer')
  assert.equal(viewModel.stepForClaim(claim({ stage: 'merging', needsOwner: false })), 'Merging')
  assert.equal(viewModel.stepForClaim(claim({ stage: 'done', needsOwner: true })), 'You')
  assert.equal(viewModel.stepForClaim(claim({ stage: 'released', needsOwner: true })), 'You')
  assert.equal(viewModel.stepForClaim(claim({ stage: 'mystery', needsOwner: true })), 'You')
  assert.equal(viewModel.stepForClaim(claim({ stage: null, needsOwner: true })), 'You')
  assert.equal(viewModel.stepForClaim(claim({ stage: 'released', needsOwner: false })), null)
  assert.equal(viewModel.claimNeedsOwner(claim({ needsOwner: true })), true)
  assert.equal(viewModel.claimNeedsOwner(claim({ needsOwner: false })), false)
  assert.equal(
    viewModel.claimNeedsOwner(
      claim({ needsOwner: null, status: 'needs-you-approve-merge', stage: 'merge-queue' }),
    ),
    true,
  )
  assert.equal(
    viewModel.claimNeedsOwner(claim({ needsOwner: null, status: 'working', stage: 'dev' })),
    false,
  )
})

test('groups render in the fixed order, hide empty groups, and collapse Done', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'N-1',
        status: 'needs-you-decision',
        stage: 'awaiting-approval',
        needsOwner: true,
      }),
      claim({ issue: 'P-1', status: 'working', stage: 'architect' }),
      claim({ issue: 'B-1', status: 'working', stage: 'dev' }),
      claim({ issue: 'C-1', status: 'at-risk', stage: 'review' }),
      claim({ issue: 'M-1', status: 'merging', stage: 'merging' }),
      claim({ issue: 'U-1', status: 'working', stage: 'mystery' }),
      claim({
        issue: 'D-1',
        status: 'done',
        stage: 'done',
        worker: { role: null, live: false, model: null },
      }),
    ],
  })
  const first = await startPanel({ payload: okPayload(snapshot) })
  const firstStage = elements(first.dom.content).find((node) => hasClass(node, 'board-stage'))
  const firstBoard = elements(firstStage).find((node) => hasClass(node, 'board-area'))
  const groupNodes = firstBoard.children.filter(
    (node) =>
      node.tagName === 'DETAILS' || (node.tagName === 'SECTION' && hasClass(node, 'group')),
  )
  const labels = groupNodes.map((node) => {
    if (node.tagName === 'DETAILS') {
      const summary = elements(node).find((child) => child.tagName === 'SUMMARY')
      return summary.textContent.replace(/ \d+$/, '')
    }
    const heading = elements(node).find((child) => child.tagName === 'H2')
    return heading.textContent
  })
  assert.deepEqual(labels, ['Needs you', 'Planning', 'Building', 'Checking', 'Merging', 'Other', 'Unreleased', 'Done'])
  const headings = elements(first.dom.content)
    .filter((node) => node.tagName === 'H2')
    .map((node) => node.textContent)
  assert.deepEqual(headings, ['Needs you', 'Planning', 'Building', 'Checking', 'Merging', 'Other'])
  const details = elements(first.dom.content).filter((node) => node.tagName === 'DETAILS')
  assert.equal(details.length, 2)
  const unreleasedDetails = details.find((node) => node.getAttribute('data-group') === 'unreleased')
  assert.ok(unreleasedDetails)
  assert.equal(unreleasedDetails.open, false)
  const doneDetails = details.find((node) => node.getAttribute('data-group') === 'done')
  assert.ok(doneDetails)
  const summary = elements(doneDetails).find((node) => node.tagName === 'SUMMARY')
  assert.equal(summary.textContent, 'Done 1')
  assert.equal(summary.getAttribute('data-focus-id'), 'summary|done')
  assert.equal(doneDetails.open, false)
  assert.equal(doneDetails.hasAttribute('open'), false)
  assert.ok(cardByKey(doneDetails, 'D-1'))
  assert.equal(cardByKey(first.dom.content, 'D-1'), cardByKey(doneDetails, 'D-1'))

  const onlyWorking = await startPanel({
    payload: okPayload(baseSnapshot({ claims: [claim({ issue: 'W-1' })] })),
  })
  const sections = elements(onlyWorking.dom.content).filter(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'group'),
  )
  assert.deepEqual(
    sections.map((node) => elements(node).find((child) => child.tagName === 'H2').textContent),
    ['Building', 'Merging'],
  )
  const emptyNote = elements(onlyWorking.dom.content).find((node) =>
    hasClass(node, 'empty-columns-note'),
  )
  assert.ok(emptyNote)
  assert.equal(emptyNote.textContent, 'Nothing in Needs you, Planning or Checking')
  const onlyWorkingDetails = elements(onlyWorking.dom.content).filter((node) => node.tagName === 'DETAILS')
  assert.equal(onlyWorkingDetails.length, 1)
  assert.equal(onlyWorkingDetails[0].getAttribute('data-group'), 'unreleased')
  assert.equal(onlyWorkingDetails[0].open, false)
  for (const hiddenKey of ['needs-you', 'planning', 'checking', 'done']) {
    assert.equal(
      elements(onlyWorking.dom.content).some((node) => hasClass(node, 'group-' + hiddenKey)),
      false,
      `${hiddenKey} group is absent`,
    )
  }
})

test('refresh and status.changed keep an open Done group and control focus', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'W-1', title: 'Working item' }),
      claim({
        issue: 'D-1',
        title: 'Finished item',
        status: 'done',
        stage: 'done',
        worker: { role: null, live: false, model: null },
      }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const doneDetails = () =>
    elements(panel.dom.content).find(
      (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
    )
  const doneSummary = () =>
    elements(doneDetails()).find((node) => node.tagName === 'SUMMARY')
  const ticketLink = (key) =>
    elements(panel.dom.content).find(
      (node) => node.tagName === 'BUTTON' && node.textContent === key,
    )
  assert.equal(doneDetails().open, false)
  doneDetails().open = true
  const firstLink = ticketLink('W-1')
  assert.ok(firstLink)
  firstLink.focus()
  assert.equal(panel.dom.document.activeElement, firstLink)

  panel.dom.refresh.click()
  await flush()
  assert.equal(doneDetails().open, true)
  const refreshedLink = ticketLink('W-1')
  assert.ok(refreshedLink)
  assert.notEqual(refreshedLink, firstLink)
  assert.equal(panel.dom.document.activeElement, refreshedLink)

  doneDetails().open = false
  refreshedLink.focus()
  assert.equal(typeof panel.handlers['status.changed'], 'function')
  panel.handlers['status.changed'](okPayload(snapshot))
  assert.equal(doneDetails().open, false)
  const eventLink = ticketLink('W-1')
  assert.ok(eventLink)
  assert.notEqual(eventLink, refreshedLink)
  assert.equal(panel.dom.document.activeElement, eventLink)

  const firstSummary = doneSummary()
  firstSummary.focus()
  assert.equal(panel.dom.document.activeElement, firstSummary)
  panel.dom.refresh.click()
  await flush()
  const summaryAfterRefresh = doneSummary()
  assert.notEqual(summaryAfterRefresh, firstSummary)
  assert.equal(panel.dom.document.activeElement, summaryAfterRefresh)
  assert.equal(doneDetails().open, false)

  summaryAfterRefresh.focus()
  panel.handlers['status.changed'](okPayload(snapshot))
  const summaryAfterEvent = doneSummary()
  assert.notEqual(summaryAfterEvent, summaryAfterRefresh)
  assert.equal(panel.dom.document.activeElement, summaryAfterEvent)
})

test('repository filter narrows the line and the list and falls back to all', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', repository: 'alpha', stage: 'dev', status: 'working' }),
      claim({ issue: 'BB-1', repository: 'beta', stage: 'qa', status: 'working' }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'QQ-1',
        title: 'Queue only ticket',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/QQ-1',
      },
      {
        type: 'decision',
        issue: 'QQ-1',
        title: 'Repeated queue entry',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/QQ-1',
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const select = panel.dom.select
  assert.equal(panel.dom.filterRow.hidden, false)
  assert.deepEqual(
    select.options.map((option) => option.textContent),
    ['All projects', 'Alpha Repo', 'Beta Repo'],
  )
  assert.deepEqual(
    select.options.map((option) => option.value),
    ['', 'alpha', 'beta'],
  )
  assert.equal(select.value, '')
  assert.match(panel.dom.content.textContent, /AA-1/)
  assert.match(panel.dom.content.textContent, /BB-1/)
  assert.match(panel.dom.content.textContent, /QQ-1/)

  select.value = 'beta'
  select.dispatchEvent('change')
  assert.deepEqual(
    cardsIn(panel.dom.content).map((card) => card.textContent.includes('BB-1')),
    [true],
  )
  assert.doesNotMatch(panel.dom.content.textContent, /AA-1/)
  assert.doesNotMatch(panel.dom.content.textContent, /QQ-1/)
  assert.match(
    panel.dom.content.textContent,
    /1 owner queue item is hidden by the project filter\./,
  )
  assert.deepEqual(listSectionKeys(panel.dom.content, 'checking'), ['BB-1'])
  assert.equal(listSection(panel.dom.content, 'building'), undefined)

  select.value = ''
  select.dispatchEvent('change')
  assert.match(panel.dom.content.textContent, /AA-1/)
  assert.match(panel.dom.content.textContent, /BB-1/)
  assert.match(panel.dom.content.textContent, /QQ-1/)
  assert.doesNotMatch(panel.dom.content.textContent, /hidden by the project filter/)

  select.value = 'vanished-repo'
  select.dispatchEvent('change')
  assert.equal(select.value, '')
  assert.match(panel.dom.content.textContent, /AA-1/)
  assert.match(panel.dom.content.textContent, /BB-1/)

  select.value = 'alpha'
  select.dispatchEvent('change')
  panel.dom.refresh.click()
  await flush()
  assert.equal(panel.dom.select.value, 'alpha')
  assert.equal(cardsIn(panel.dom.content).length, 1)
  assert.match(panel.dom.content.textContent, /AA-1/)
  assert.doesNotMatch(panel.dom.content.textContent, /BB-1/)
})

test('a matched claim in another repository counts as hidden under a repository filter', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', repository: 'alpha', stage: 'dev', status: 'working' }),
      claim({ issue: 'BB-1', repository: 'beta', stage: 'qa', status: 'working' }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'BB-1',
        title: 'Beta decision',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/BB-1',
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const select = panel.dom.select

  select.value = 'alpha'
  select.dispatchEvent('change')
  assert.doesNotMatch(panel.dom.content.textContent, /BB-1/)
  assert.match(
    panel.dom.content.textContent,
    /1 owner queue item is hidden by the project filter\./,
  )

  select.value = 'beta'
  select.dispatchEvent('change')
  assert.match(panel.dom.content.textContent, /BB-1/)
  assert.doesNotMatch(panel.dom.content.textContent, /hidden by the project filter/)
})

test('an owner queue item whose only claim is done or released in another repository counts once as hidden', async () => {
  for (const terminalClaim of [
    claim({
      issue: 'BB-1',
      repository: 'beta',
      stage: 'done',
      status: 'done',
      needsOwner: false,
    }),
    claim({
      issue: 'BB-1',
      repository: 'beta',
      stage: 'released',
      status: null,
      needsOwner: false,
    }),
  ]) {
    const snapshot = baseSnapshot({
      claims: [
        claim({ issue: 'AA-1', repository: 'alpha', stage: 'dev', status: 'working' }),
        terminalClaim,
      ],
      ownerQueue: [
        {
          type: 'decision',
          issue: 'BB-1',
          title: 'Beta decision',
          since: '2026-02-01T11:00:00Z',
          url: 'https://linear.app/example/issue/BB-1',
        },
      ],
    })
    const panel = await startPanel({ payload: okPayload(snapshot) })
    const select = panel.dom.select
    select.value = 'alpha'
    select.dispatchEvent('change')
    assert.ok(cardByKey(panel.dom.content, 'AA-1'))
    assert.equal(cardByKey(panel.dom.content, 'BB-1'), undefined)
    assert.doesNotMatch(panel.dom.content.textContent, /Beta decision/)
    assert.match(
      panel.dom.content.textContent,
      /1 owner queue item is hidden by the project filter\./,
    )
    assert.doesNotMatch(panel.dom.content.textContent, /2 owner queue items/)
  }
})

test('two owner queue entries for one issue with a claim in another repository count as one hidden item', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', repository: 'alpha', stage: 'dev', status: 'working' }),
      claim({ issue: 'BB-1', repository: 'beta', stage: 'qa', status: 'working' }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'BB-1',
        title: 'Beta decision',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/BB-1',
      },
      {
        type: 'approve-merge',
        issue: 'BB-1',
        title: 'Beta approval',
        since: '2026-02-01T11:05:00Z',
        url: 'https://linear.app/example/issue/BB-1',
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const select = panel.dom.select
  select.value = 'alpha'
  select.dispatchEvent('change')
  assert.ok(cardByKey(panel.dom.content, 'AA-1'))
  assert.equal(cardByKey(panel.dom.content, 'BB-1'), undefined)
  assert.doesNotMatch(panel.dom.content.textContent, /Beta decision|Beta approval/)
  assert.match(
    panel.dom.content.textContent,
    /1 owner queue item is hidden by the project filter\./,
  )
  assert.doesNotMatch(panel.dom.content.textContent, /2 owner queue items are hidden/)
})

test('an owner queue item without a usable issue is hidden under a filter and shown as a card without one', async () => {
  for (const unusableIssue of [null, '', 73]) {
    const snapshot = baseSnapshot({
      claims: [],
      ownerQueue: [
        {
          type: 'decision',
          issue: unusableIssue,
          title: 'Unkeyed queue item',
          since: '2026-02-01T11:00:00Z',
          url: null,
        },
      ],
    })
    const panel = await startPanel({ payload: okPayload(snapshot) })
    const select = panel.dom.select
    assert.equal(cardsIn(panel.dom.content).length, 1)
    assert.match(panel.dom.content.textContent, /Unkeyed queue item/)
    assert.doesNotMatch(panel.dom.content.textContent, /hidden by the project filter/)

    select.value = 'beta'
    select.dispatchEvent('change')
    assert.equal(cardsIn(panel.dom.content).length, 0)
    assert.doesNotMatch(panel.dom.content.textContent, /Unkeyed queue item/)
    assert.match(
      panel.dom.content.textContent,
      /1 owner queue item is hidden by the project filter\./,
    )
  }
})

test('hidden items note and Nothing active in this project appear together', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', repository: 'alpha', stage: 'dev', status: 'working' }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'AA-1',
        title: 'Alpha decision',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/AA-1',
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const select = panel.dom.select
  select.value = 'beta'
  select.dispatchEvent('change')
  assert.match(panel.dom.notices.textContent, /Nothing active in this project\./)
  assert.match(
    panel.dom.content.textContent,
    /1 owner queue item is hidden by the project filter\./,
  )
  assert.equal(cardsIn(panel.dom.content).length, 0)
  assert.doesNotMatch(panel.dom.content.textContent, /AA-1/)
})

test('an unreadable owner queue says so while readable claims still show tickets', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        repository: 'alpha',
        stage: 'dev',
        status: 'working',
      }),
    ],
    ownerQueue: null,
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  assert.equal(panel.dom.statusLine.textContent, 'Incomplete, updated just now')
  assert.equal(panel.dom.statusLine.getAttribute('data-state'), 'warning')
  assert.match(panel.dom.content.textContent, /Owner queue is unavailable/)
  assert.doesNotMatch(panel.dom.content.textContent, /Tickets unavailable/)
  assert.ok(cardByKey(panel.dom.content, 'AA-1'))
  assert.equal(cardsIn(panel.dom.content).length, 1)

  const empty = await startPanel({
    payload: okPayload(
      baseSnapshot({
        claims: [claim({ issue: 'AA-1', stage: 'dev', status: 'working' })],
        ownerQueue: [],
      }),
    ),
  })
  assert.doesNotMatch(empty.dom.content.textContent, /Owner queue is unavailable/)
  assert.doesNotMatch(empty.dom.content.textContent, /Tickets unavailable/)
  assert.ok(cardByKey(empty.dom.content, 'AA-1'))

  const unreadable = await startPanel({
    payload: okPayload(baseSnapshot({ claims: null, ownerQueue: null })),
  })
  assert.match(unreadable.dom.content.textContent, /Tickets unavailable/)
  assert.match(unreadable.dom.content.textContent, /Owner queue is unavailable/)
  assert.equal(unreadable.dom.statusLine.textContent, 'Incomplete, updated just now')
})

test('the narrow list treats unreadable claims and owner queue as unknown, not empty or zero', async () => {
  const claimsUnreadable = await startPanel({
    payload: okPayload(baseSnapshot({ claims: null, ownerQueue: [] })),
  })
  assert.match(claimsUnreadable.dom.content.textContent, /Tickets unavailable/)
  assert.doesNotMatch(claimsUnreadable.dom.content.textContent, /Owner queue is unavailable/)
  assert.doesNotMatch(claimsUnreadable.dom.content.textContent, /Nothing in /)
  assert.equal(zeroBadges(claimsUnreadable.dom.content).length, 0)

  const claimsUnreadableWithNotes = await startPanel({
    payload: okPayload(
      baseSnapshot({
        claims: null,
        ownerQueue: [],
        ownerNeeds: { state: 'ok', count: 0, countKnown: true, byIssue: {}, unlinked: [] },
      }),
    ),
  })
  assert.doesNotMatch(claimsUnreadableWithNotes.dom.content.textContent, /Nothing in /)
  const needsSection = listSection(claimsUnreadableWithNotes.dom.content, 'needs-you')
  assert.ok(needsSection)
  assert.equal(
    elements(needsSection).some((node) => hasClass(node, 'count-badge')),
    false,
    'the Needs you heading shows no zero badge while claims are unreadable',
  )
  assert.equal(zeroBadges(claimsUnreadableWithNotes.dom.content).length, 0)

  const ownerQueueUnreadable = await startPanel({
    payload: okPayload(baseSnapshot({ claims: [], ownerQueue: null })),
  })
  assert.match(ownerQueueUnreadable.dom.content.textContent, /Owner queue is unavailable/)
  assert.doesNotMatch(ownerQueueUnreadable.dom.content.textContent, /Tickets unavailable/)
  assert.doesNotMatch(ownerQueueUnreadable.dom.content.textContent, /Nothing in Needs you/)
  assert.doesNotMatch(ownerQueueUnreadable.dom.content.textContent, /Nothing in [^.]*\bNeeds you\b/)
  assert.equal(zeroBadges(ownerQueueUnreadable.dom.content).length, 0)

  const bothUnreadable = await startPanel({
    payload: okPayload(baseSnapshot({ claims: null, ownerQueue: null })),
  })
  assert.match(bothUnreadable.dom.content.textContent, /Tickets unavailable/)
  assert.match(bothUnreadable.dom.content.textContent, /Owner queue is unavailable/)
  assert.doesNotMatch(bothUnreadable.dom.content.textContent, /Nothing in /)
  assert.equal(zeroBadges(bothUnreadable.dom.content).length, 0)
})

test('places bar shows used and free places in words and matches the status bar', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', stage: 'dev', status: 'working' }),
      claim({ issue: 'AA-2', stage: 'fix', status: 'working' }),
      claim({ issue: 'AA-3', stage: 'merging', status: 'merging' }),
      claim({ issue: 'AA-4', stage: 'ci-wait', status: 'working' }),
      claim({ issue: 'AA-5', stage: 'done', status: 'done' }),
      claim({ issue: 'AA-6', stage: 'mystery-stage', status: 'working' }),
    ],
    ownerQueue: [
      {
        type: 'approve-merge',
        issue: 'QQ-9',
        title: 'Queue only ticket',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/QQ-9',
      },
    ],
  })
  const snapshotWithLimits = baseSnapshot({
    limits: {
      slots: 7,
      slotsUsed: 3,
      held: 0,
      maxHeld: 2,
      stageTimeoutMinutes: 240,
      ciWaitMaxMinutes: 60,
      maxAttempts: 3,
    },
    claims: [
      claim({ issue: 'AA-1', stage: 'dev', status: 'working' }),
      claim({ issue: 'AA-2', stage: 'qa', status: 'working' }),
      claim({ issue: 'AA-3', stage: 'merging', status: 'merging' }),
      claim({ issue: 'AA-4', stage: 'done', status: 'done' }),
    ],
  })
  const now = Date.parse('2026-02-01T12:00:00Z')
  const panel = await startPanel({ payload: okPayload(snapshotWithLimits), now })
  const capacity = capacityInfo(panel.dom.content)
  assert.equal(capacity.used, '3 of 7 places in use')
  assert.equal(capacity.free, '4 free')
  assert.equal(capacity.ariaLabel, '3 of 7 places in use, 4 free')
  assert.equal(capacity.filled, 3)
  assert.equal(capacity.empty, 4)
  const statusText = statusBarItemFor(okPayload(snapshotWithLimits), now).text
  assert.match(statusText, /3\/7/)
  assert.match(capacity.used, new RegExp(statusText.match(/(\d+)\/(\d+)/)[1] + ' of ' + statusText.match(/(\d+)\/(\d+)/)[2]))
  assert.equal(elements(panel.dom.content).some((node) => node.tagName === 'OL'), false)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'step')), false)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'step-name')), false)

  const unusable = await startPanel({
    payload: okPayload(baseSnapshot({ limits: { slots: 'many', slotsUsed: 1 } })),
    now,
  })
  const unknown = capacityInfo(unusable.dom.content)
  assert.equal(unknown.unknown, 'Places in use are unknown')
  assert.equal(unknown.ariaLabel, 'Places in use are unknown')
  assert.equal(unknown.filled, 0)
  assert.equal(unknown.empty, 0)
  assert.equal(unknown.used, null)
  assert.doesNotMatch(statusBarItemFor(okPayload(baseSnapshot({ limits: { slots: 'many', slotsUsed: 1 } })), now).text, /\d/)

  const many = await startPanel({
    payload: okPayload(
      baseSnapshot({
        limits: { slots: 60, slotsUsed: 30, held: 0, maxHeld: 2, stageTimeoutMinutes: 240, ciWaitMaxMinutes: 60, maxAttempts: 3 },
        claims: [claim({ issue: 'AA-1' })],
      }),
    ),
    now,
  })
  const proportional = capacityInfo(many.dom.content)
  assert.equal(proportional.proportional, 1)
  assert.equal(proportional.filled, 0)
  assert.equal(proportional.fill.getAttribute('style') === null, true)
  assert.equal(proportional.fill.style.getPropertyValue('width'), '50%')

  const overLimits = baseSnapshot({
    limits: {
      slots: 3,
      slotsUsed: 5,
      held: 0,
      maxHeld: 2,
      stageTimeoutMinutes: 240,
      ciWaitMaxMinutes: 60,
      maxAttempts: 3,
    },
    claims: [claim({ issue: 'AA-1', stage: 'dev', status: 'working' })],
  })
  const overPanel = await startPanel({ payload: okPayload(overLimits), now })
  const overCapacity = capacityInfo(overPanel.dom.content)
  assert.equal(overCapacity.used, '5 of 3 places in use')
  assert.equal(overCapacity.free, '0 free')
  assert.equal(overCapacity.ariaLabel, '5 of 3 places in use, 0 free')
  assert.equal(overCapacity.filled, 3)
  assert.equal(overCapacity.empty, 0)
  const overStatusText = statusBarItemFor(okPayload(overLimits), now).text
  assert.match(overStatusText, /5\/3/)
  const overMatch = overStatusText.match(/(\d+)\/(\d+)/)
  assert.equal(overCapacity.used, overMatch[1] + ' of ' + overMatch[2] + ' places in use')
})

test('finished tickets sit in the Done group while unknown stages and queue entries stay in Other', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', stage: 'dev', status: 'working' }),
      claim({ issue: 'AA-5', stage: 'done', status: 'done', worker: { role: null, live: false, model: null } }),
      claim({ issue: 'AA-6', stage: 'mystery-stage', status: 'working' }),
    ],
    ownerQueue: [
      {
        type: 'approve-merge',
        issue: 'QQ-9',
        title: 'Queue only ticket',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/QQ-9',
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const doneDetails = elements(panel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
  )
  assert.ok(doneDetails)
  assert.equal(doneDetails.open, false)
  assert.ok(cardByKey(doneDetails, 'AA-5'))
  assert.equal(cardByKey(panel.dom.content, 'AA-5'), cardByKey(doneDetails, 'AA-5'))
  const activeSections = elements(panel.dom.content).filter(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'group'),
  )
  for (const section of activeSections) {
    assert.equal(cardByKey(section, 'AA-5'), undefined)
  }
  assert.ok(cardByKey(panel.dom.content, 'AA-6'))
  assert.ok(cardByKey(panel.dom.content, 'QQ-9'))
  assert.deepEqual(
    activeSections.map((node) => elements(node).find((child) => child.tagName === 'H2').textContent),
    ['Building', 'Merging', 'Other'],
  )
})

test('the wide tab keeps a finished ticket reachable through its merge line card and out of active columns otherwise', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'DONE-1',
        title: 'Finished merge line ticket',
        repository: 'alpha',
        stage: 'done',
        status: 'done',
        worker: { role: null, live: false, model: null },
        pr: {
          number: 12,
          url: 'https://github.com/example-org/alpha/pull/12',
          state: 'merged',
          checks: 'passing',
        },
      }),
      claim({
        issue: 'DONE-2',
        title: 'Finished plain ticket',
        repository: 'alpha',
        stage: 'done',
        status: 'done',
        worker: { role: null, live: false, model: null },
      }),
    ],
    features: ['ticket-detail', 'merge-line'],
    mergeLine: [
      mergeLineEntry({
        issue: 'DONE-1',
        repository: 'alpha',
        pr: 12,
        place: 1,
        status: 'merging',
      }),
    ],
  })
  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  assert.equal(cardByKey(wide.dom.content, 'DONE-2'), undefined)
  const merging = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  assert.ok(merging)
  const doneCard = cardByKey(merging, 'DONE-1')
  assert.ok(doneCard)
  const title = elements(doneCard).find(
    (node) => node.tagName === 'BUTTON' && hasClass(node, 'title'),
  )
  assert.ok(title)
  title.click()
  const details = detailsIn(wide.dom.content)
  assert.ok(details)
  assert.match(details.textContent, /Finished merge line ticket/)
  assert.match(details.textContent, /Open pull request #12/)
})

test('approved tickets in the merge line count under Merging and never under You', async () => {
  const approved = { route: 'bot', verdict: 'approved', approved: true, waitUntil: null }
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'MQ-1',
        stage: 'merge-queue',
        status: 'merging',
        needsOwner: false,
        review: approved,
      }),
      claim({
        issue: 'MQ-2',
        stage: 'merging',
        status: 'merging',
        needsOwner: false,
        review: approved,
      }),
      claim({
        issue: 'MQ-3',
        stage: 'merge-queue',
        status: 'merging',
        needsOwner: false,
        review: approved,
      }),
    ],
    ownerQueue: [],
  })
  const now = Date.parse('2026-02-01T12:00:00Z')
  const panel = await startPanel({ payload: okPayload(snapshot) })
  assert.equal(listSectionCount(panel.dom.content, 'merging'), 3)
  assert.deepEqual(listSectionKeys(panel.dom.content, 'merging'), ['MQ-1', 'MQ-2', 'MQ-3'])
  assert.equal(listSection(panel.dom.content, 'needs-you'), undefined)
  for (const key of ['MQ-1', 'MQ-2', 'MQ-3']) {
    const card = cardByKey(panel.dom.content, key)
    assert.ok(card, `card for ${key}`)
    const meta = elements(card).find((node) => hasClass(node, 'meta'))
    assert.ok(meta, `project for ${key}`)
    assert.equal(meta.textContent, 'alpha')
  }
  const statusText = statusBarItemFor(okPayload(snapshot), now).text
  const match = statusText.match(/(\d+) needs? you/)
  assert.ok(match, `status bar count in ${statusText}`)
  assert.equal(Number(match[1]), 0)
})

test('owner claims count under You even in the merge queue or after the factory gave up', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const queuedOwner = baseSnapshot({
    claims: [
      claim({
        issue: 'OWN-1',
        stage: 'merge-queue',
        status: 'needs-you-approve-merge',
        needsOwner: true,
      }),
    ],
    ownerQueue: [],
  })
  const queuedPanel = await startPanel({ payload: okPayload(queuedOwner) })
  assert.equal(listSectionCount(queuedPanel.dom.content, 'needs-you'), 1)
  assert.deepEqual(listSectionKeys(queuedPanel.dom.content, 'needs-you'), ['OWN-1'])
  assert.deepEqual(listSectionKeys(queuedPanel.dom.content, 'merging'), [])
  const queuedStatus = statusBarItemFor(okPayload(queuedOwner), now).text
  assert.equal(Number(queuedStatus.match(/(\d+) needs? you/)[1]), 1)

  const gaveUp = baseSnapshot({
    claims: [
      claim({
        issue: 'OWN-2',
        stage: 'dev',
        status: 'needs-you-gave-up',
        needsOwner: true,
      }),
    ],
    ownerQueue: [],
  })
  const gaveUpPanel = await startPanel({ payload: okPayload(gaveUp) })
  assert.equal(listSectionCount(gaveUpPanel.dom.content, 'needs-you'), 1)
  assert.deepEqual(listSectionKeys(gaveUpPanel.dom.content, 'needs-you'), ['OWN-2'])
  assert.equal(listSection(gaveUpPanel.dom.content, 'building'), undefined)
  const gaveUpStatus = statusBarItemFor(okPayload(gaveUp), now).text
  assert.equal(Number(gaveUpStatus.match(/(\d+) needs? you/)[1]), 1)
})

test('a released or stage-less claim that needs the owner counts under You and agrees with the status bar', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const releasedOwner = baseSnapshot({
    claims: [
      claim({
        issue: 'REL-1',
        stage: 'released',
        status: 'needs-you-gave-up',
        needsOwner: true,
      }),
    ],
    ownerQueue: [],
  })
  const releasedPanel = await startPanel({ payload: okPayload(releasedOwner) })
  assert.equal(listSectionCount(releasedPanel.dom.content, 'needs-you'), 1)
  assert.deepEqual(listSectionKeys(releasedPanel.dom.content, 'needs-you'), ['REL-1'])
  const releasedCard = cardByKey(releasedPanel.dom.content, 'REL-1')
  assert.ok(releasedCard)
  assert.match(releasedCard.textContent, /Stopped, needs you/)
  assert.doesNotMatch(releasedCard.textContent, /Needs the owner/)
  const releasedStatus = statusBarItemFor(okPayload(releasedOwner), now).text
  assert.equal(Number(releasedStatus.match(/(\d+) needs? you/)[1]), 1)

  const unknownOwner = baseSnapshot({
    claims: [
      claim({
        issue: 'UNK-OWN-1',
        stage: 'mystery',
        status: 'needs-you-decision',
        needsOwner: true,
      }),
      claim({
        issue: 'NOSTAGE-OWN-1',
        stage: null,
        status: 'working',
        needsOwner: true,
      }),
    ],
    ownerQueue: [],
  })
  const unknownPanel = await startPanel({ payload: okPayload(unknownOwner) })
  assert.equal(listSectionCount(unknownPanel.dom.content, 'needs-you'), 2)
  assert.deepEqual(listSectionKeys(unknownPanel.dom.content, 'needs-you'), [
    'UNK-OWN-1',
    'NOSTAGE-OWN-1',
  ])
  const unknownStatus = statusBarItemFor(okPayload(unknownOwner), now).text
  assert.equal(Number(unknownStatus.match(/(\d+) needs? you/)[1]), 2)
})

test('details end an approved merging claim without a worker at Merging and an owner approval at You', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'MG-1',
        stage: 'merging',
        status: 'merging',
        needsOwner: false,
        review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
        worker: { role: null, live: false, model: null },
      }),
      claim({
        issue: 'AW-1',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
        worker: { role: null, live: false, model: null },
      }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const currentRoleLabel = () => {
    const details = detailsIn(panel.dom.content)
    assert.ok(details)
    const entries = elements(details).filter((node) => hasClass(node, 'role-entry'))
    assert.ok(entries.length > 0)
    const current = entries.filter((node) => hasClass(node, 'role-entry-current'))
    assert.equal(current.length, 1)
    return elements(current[0]).find((node) => hasClass(node, 'role-label')).textContent
  }
  titleButtonIn(panel.dom.content, 'MG-1').click()
  assert.equal(currentRoleLabel(), 'Merging')
  backButtonIn(panel.dom.content).click()
  titleButtonIn(panel.dom.content, 'AW-1').click()
  assert.equal(currentRoleLabel(), 'You')
})

test('an owner queue item that moves an approved claim keeps Merging on its card, line box and details', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'OM-1',
        stage: 'merge-queue',
        status: 'merging',
        needsOwner: false,
        worker: { role: null, live: false, model: null },
      }),
      claim({
        issue: 'OM-2',
        stage: 'merging',
        status: 'merging',
        needsOwner: false,
        worker: { role: null, live: false, model: null },
      }),
    ],
    ownerQueue: [
      {
        type: 'approve-merge',
        issue: 'OM-1',
        title: null,
        since: '2026-02-01T11:00:00Z',
        url: null,
      },
      {
        type: 'approve-merge',
        issue: 'OM-2',
        title: null,
        since: '2026-02-01T11:00:00Z',
        url: null,
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  assert.equal(listSectionCount(panel.dom.content, 'merging'), 2)
  assert.deepEqual(listSectionKeys(panel.dom.content, 'merging'), ['OM-1', 'OM-2'])
  assert.equal(listSection(panel.dom.content, 'needs-you'), undefined)
  const statusText = statusBarItemFor(okPayload(snapshot), now).text
  assert.equal(Number(statusText.match(/(\d+) needs? you/)[1]), 0)
  const currentRoleLabel = () => {
    const details = detailsIn(panel.dom.content)
    assert.ok(details)
    const entries = elements(details).filter((node) => hasClass(node, 'role-entry'))
    assert.ok(entries.length > 0)
    const current = entries.filter((node) => hasClass(node, 'role-entry-current'))
    assert.equal(current.length, 1)
    return elements(current[0]).find((node) => hasClass(node, 'role-label')).textContent
  }
  for (const key of ['OM-1', 'OM-2']) {
    const card = cardByKey(panel.dom.content, key)
    assert.ok(card, `card for ${key}`)
    const meta = elements(card).find((node) => hasClass(node, 'meta'))
    assert.ok(meta)
    assert.equal(meta.textContent, 'alpha')
    titleButtonIn(panel.dom.content, key).click()
    assert.equal(currentRoleLabel(), 'Merging')
    backButtonIn(panel.dom.content).click()
  }
})

test('role line names a live role, says when a role is not running, and says when no one is on it', async () => {
  assert.equal(
    viewModel.roleLine(claim({ worker: { role: 'developer', live: true, model: null } })),
    'Developer is working on it',
  )
  assert.equal(
    viewModel.roleLine(claim({ worker: { role: 'dev', live: true, model: null } })),
    'Developer is working on it',
  )
  assert.equal(
    viewModel.roleLine(claim({ worker: { role: 'spec', live: false, model: null } })),
    'Spec Validator has it, not running',
  )
  assert.equal(
    viewModel.roleLine(claim({ worker: { role: 'spec', live: null, model: null } })),
    'Spec Validator has it, not running',
  )
  assert.equal(
    viewModel.roleLine(claim({ worker: { role: null, live: false, model: null } })),
    'No one is working on it',
  )
  assert.equal(viewModel.roleLine(claim({ worker: null })), 'No one is working on it')
  assert.equal(
    viewModel.roleLine(claim({ worker: { role: 'qa', live: true, model: null } })),
    'QA Validator is working on it',
  )
  assert.equal(
    viewModel.roleLine(claim({ worker: { role: 'review', live: true, model: null } })),
    'Code Reviewer is working on it',
  )
  assert.equal(
    viewModel.roleLine(claim({ worker: { role: 'architect', live: true, model: null } })),
    'Architect is working on it',
  )
  assert.equal(
    viewModel.roleLine(claim({ worker: { role: 'custom-role', live: true, model: null } })),
    'custom-role is working on it',
  )
  const liveSlugs = {
    triage: 'Triage is working on it',
    'spec-validator': 'Spec Validator is working on it',
    'qa-validator': 'QA Validator is working on it',
    'code-reviewer': 'Code Reviewer is working on it',
    'pr-maintenance': 'PR Maintenance is working on it',
  }
  for (const [slug, expected] of Object.entries(liveSlugs)) {
    assert.equal(
      viewModel.roleLine(claim({ worker: { role: slug, live: true, model: null } })),
      expected,
      `live role slug ${slug}`,
    )
    assert.equal(
      viewModel.roleLine(claim({ worker: { role: slug, live: false, model: null } })),
      expected.replace(' is working on it', ' has it, not running'),
      `idle role slug ${slug}`,
    )
  }

  const shaped = shapeStatus(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-10',
          worker: { role: 'developer', live: true, model: 'example-provider/example-model' },
        }),
        claim({
          issue: 'AA-11',
          worker: { role: 'spec', live: false, model: null },
        }),
        claim({
          issue: 'AA-12',
          worker: null,
        }),
      ],
    }),
  )
  assert.ok(shaped)
  const panel = await startPanel({ payload: okPayload(shaped) })
  const lines = (key) =>
    elements(cardByKey(panel.dom.content, key))
      .filter((node) => hasClass(node, 'role-line'))
      .map((node) => node.textContent)
  assert.deepEqual(lines('AA-10'), ['Developer is working on it'])
  assert.deepEqual(lines('AA-11'), ['Spec Validator has it, not running'])
  assert.deepEqual(lines('AA-12'), ['No one is working on it'])
})

test('a handover says Handing over and that the role is starting, and a stuck ticket keeps its word', async () => {
  const handover = claim({
    status: 'working',
    statusReason: 'handing over to the next worker',
    worker: { role: 'developer', live: false, model: null },
  })
  assert.equal(viewModel.isHandingOver(handover), true)
  assert.equal(viewModel.wordForClaim(handover), 'Handing over')
  assert.equal(viewModel.roleLine(handover), 'Developer is starting')
  assert.equal(viewModel.groupForClaim(handover), 'working')

  const liveHandover = claim({
    status: 'working',
    statusReason: 'handing over to the next worker',
    worker: { role: 'developer', live: true, model: null },
  })
  assert.equal(viewModel.isHandingOver(liveHandover), true)
  assert.equal(viewModel.wordForClaim(liveHandover), 'Handing over')
  assert.equal(viewModel.roleLine(liveHandover), 'Developer is starting')
  assert.equal(viewModel.groupForClaim(liveHandover), 'working')

  const stuck = claim({ status: 'stuck', statusReason: 'handing over to the next worker' })
  assert.equal(viewModel.isHandingOver(stuck), false)
  assert.equal(viewModel.wordForClaim(stuck), 'Stuck')
  assert.equal(viewModel.groupForClaim(stuck), 'stuck')
  assert.equal(viewModel.roleLine(stuck), 'Developer is working on it')

  const workingOtherReason = claim({ status: 'working', statusReason: 'developer is running' })
  assert.equal(viewModel.wordForClaim(workingOtherReason), 'Working')
  assert.equal(viewModel.roleLine(workingOtherReason), 'Developer is working on it')

  const workingNoReason = claim({ status: 'working', statusReason: null })
  assert.equal(viewModel.wordForClaim(workingNoReason), 'Working')
  assert.equal(viewModel.roleLine(workingNoReason), 'Developer is working on it')

  const idleWorking = claim({
    status: 'working',
    statusReason: null,
    worker: { role: 'developer', live: false, model: null },
  })
  assert.equal(viewModel.wordForClaim(idleWorking), 'Working')
  assert.equal(viewModel.roleLine(idleWorking), 'Developer has it, not running')

  const noWorker = claim({
    status: 'working',
    statusReason: 'handing over to the next worker',
    worker: null,
  })
  assert.equal(viewModel.wordForClaim(noWorker), 'Handing over')
  assert.equal(viewModel.roleLine(noWorker), 'No one is working on it')

  const shaped = shapeStatus(
    baseSnapshot({
      claims: [
        claim({
          issue: 'HO-1',
          status: 'working',
          statusReason: 'handing over to the next worker',
          worker: { role: 'developer', live: false, model: null },
        }),
        claim({
          issue: 'STK-1',
          status: 'stuck',
          statusReason: 'handing over to the next worker',
        }),
      ],
    }),
  )
  assert.ok(shaped)
  const panel = await startPanel({ payload: okPayload(shaped) })
  const buildingSection = listSection(panel.dom.content, 'building')
  assert.ok(buildingSection, 'Building section is present')
  const handoverCard = cardByKey(buildingSection, 'HO-1')
  assert.ok(handoverCard, 'handover card is in the Building section')
  const handoverWord = elements(handoverCard).find((node) => hasClass(node, 'status-word'))
  assert.equal(handoverWord.textContent, 'Handing over')
  const handoverRoleLines = elements(handoverCard)
    .filter((node) => hasClass(node, 'role-line'))
    .map((node) => node.textContent)
  assert.deepEqual(handoverRoleLines, ['Developer is starting'])

  const stuckCard = cardByKey(buildingSection, 'STK-1')
  assert.ok(stuckCard, 'stuck card is in the Building section')
  const stuckWord = elements(stuckCard).find((node) => hasClass(node, 'status-word'))
  assert.equal(stuckWord.textContent, 'Stuck')
})

test('every status has a word, and mint and alert tones stay on owner and problem tickets', async () => {
  const statuses = [
    'working',
    'at-risk',
    'stuck',
    'merging',
    'waiting-reviews',
    'waiting-other-work',
    'needs-you-approve-merge',
    'needs-you-decision',
    'needs-you-gave-up',
    'requeued',
    'done',
  ]
  const expectedWords = {
    working: 'Working',
    'at-risk': 'At risk',
    stuck: 'Stuck',
    merging: 'Merging',
    'waiting-reviews': 'Waiting for review',
    'waiting-other-work': 'Waiting for other work',
    'needs-you-approve-merge': 'Approve the merge',
    'needs-you-decision': 'Needs a decision',
    'needs-you-gave-up': 'Stopped, needs you',
    requeued: 'Requeued',
    done: 'Done',
  }
  for (const status of statuses) {
    const word = viewModel.statusWord(status)
    assert.ok(typeof word === 'string' && word.trim().length > 0, `word for ${status}`)
    assert.equal(word, expectedWords[status])
  }
  for (const missing of [undefined, null, '', 'mystery-status', '__proto__']) {
    assert.equal(viewModel.statusWord(missing), 'Unknown')
  }

  const expectedGroups = {
    'needs-you-approve-merge': 'needs-you',
    'needs-you-decision': 'needs-you',
    'needs-you-gave-up': 'needs-you',
    stuck: 'stuck',
    'at-risk': 'stuck',
    mystery: 'stuck',
    working: 'working',
    merging: 'working',
    'waiting-reviews': 'waiting',
    'waiting-other-work': 'waiting',
    requeued: 'waiting',
    done: 'done',
  }
  for (const [status, group] of Object.entries(expectedGroups)) {
    assert.equal(viewModel.groupForClaim(claim({ status, needsOwner: false })), group, status)
  }
  assert.equal(viewModel.groupForClaim(claim({ status: 'working', needsOwner: true })), 'needs-you')

  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'OWN-1', status: 'needs-you-decision', stage: 'awaiting-approval', needsOwner: true }),
      claim({ issue: 'OWN-2', status: 'needs-you-gave-up', stage: 'awaiting-approval', needsOwner: false }),
      claim({ issue: 'STK-1', status: 'stuck', stage: 'qa' }),
      claim({ issue: 'RSK-1', status: 'at-risk', stage: 'review' }),
      claim({ issue: 'UNK-1', status: 'mystery', stage: 'dev', needsOwner: false }),
      claim({ issue: 'WRK-1', status: 'working', stage: 'dev' }),
      claim({ issue: 'MRG-1', status: 'merging', stage: 'merging' }),
      claim({ issue: 'WAI-1', status: 'waiting-reviews', stage: 'review' }),
      claim({ issue: 'DON-1', status: 'done', stage: 'done' }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const toneFor = (key) => {
    const card = cardByKey(panel.dom.content, key)
    assert.ok(card, `card for ${key}`)
    const word = elements(card).find((node) => hasClass(node, 'status-word'))
    if (!word) return null
    return {
      owner: hasClass(word, 'tone-owner'),
      alert: hasClass(word, 'tone-alert'),
      text: word.textContent,
    }
  }
  assert.deepEqual(toneFor('OWN-1'), {
    owner: true,
    alert: false,
    text: 'Needs a decision',
  })
  assert.deepEqual(toneFor('OWN-2'), {
    owner: true,
    alert: false,
    text: 'Stopped, needs you',
  })
  for (const key of ['STK-1', 'RSK-1', 'UNK-1']) {
    assert.equal(toneFor(key).owner, false)
    assert.equal(toneFor(key).alert, true)
    assert.equal(toneFor(key).text, key === 'UNK-1' ? 'Unknown' : key === 'STK-1' ? 'Stuck' : 'At risk')
  }
  assert.equal(toneFor('WRK-1'), null, 'Working inside Building is dropped')
  assert.equal(toneFor('MRG-1'), null, 'Merging inside Merging is dropped')
  assert.deepEqual(toneFor('WAI-1'), {
    owner: false,
    alert: false,
    text: 'Waiting for review',
  })
  assert.deepEqual(toneFor('DON-1'), {
    owner: false,
    alert: false,
    text: 'Done',
  })
  const doneDetails = elements(panel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
  )
  assert.ok(doneDetails)
  assert.equal(doneDetails.open, false)
  assert.ok(cardByKey(doneDetails, 'DON-1'))
  const headings = elements(panel.dom.content).filter((node) => node.tagName === 'H2')
  for (const heading of headings) {
    const owner = hasClass(heading, 'tone-owner')
    const alert = hasClass(heading, 'tone-alert')
    if (heading.textContent === 'Needs you') {
      assert.equal(owner, true)
      assert.equal(alert, false)
    } else {
      assert.equal(owner, false)
      assert.equal(alert, false)
    }
  }
  const needsYouCard = cardByKey(panel.dom.content, 'OWN-1')
  assert.equal(hasClass(needsYouCard, 'card-needs-you'), true)
  assert.match(styleSource, /\.card\.card-needs-you\s*\{[^}]*border-color:\s*var\(--sf-warn\)/s)

  const blocks = Array.from(styleSource.matchAll(/([^{}]+)\{([^{}]*)\}/g)).map((match) => ({
    selector: match[1].trim(),
    body: match[2],
  }))
  assert.equal(blocks.some((block) => /--sf-mint|--sf-alert/.test(block.body)), false)
  const ownerBlocks = blocks.filter((block) =>
    block.selector.split(',').some((part) => part.trim() === '.tone-owner'),
  )
  assert.ok(ownerBlocks.some((block) => /color:\s*var\(--sf-warn\)/.test(block.body)))
  const alertSelectors = blocks.filter((block) => block.body.includes('var(--sf-danger)'))
  assert.ok(alertSelectors.length > 0)
  for (const block of alertSelectors) {
    assert.ok(
      block.selector.includes('.tone-alert') ||
        block.selector.includes(".status[data-state='error']") ||
        block.selector.includes(".review-word[data-state='danger']") ||
        block.selector.includes(".approve-message[data-state='danger']") ||
        block.selector.includes(".settings-message[data-state='danger']") ||
        block.selector.includes(".check-state[data-state='danger']") ||
        block.selector.includes(".batch-result-word[data-group='failed']") ||
        block.selector.includes('.batch-error'),
      `alert selector is limited to problems: ${block.selector}`,
    )
  }
})

test('released claims sit in Done and requeued claims carry a word without orange-red', async () => {
  const raw = baseSnapshot({
    claims: [
      claim({
        issue: 'REL-1',
        stage: 'released',
        status: null,
        worker: { role: null, live: false, model: null },
      }),
      claim({
        issue: 'REQ-1',
        stage: 'released',
        status: 'requeued',
        worker: { role: null, live: null, model: null },
      }),
    ],
  })
  const shaped = shapeStatus(raw)
  assert.ok(shaped)
  assert.equal(shaped.claims[0].status, null)
  assert.equal(shaped.claims[1].status, 'requeued')
  const panel = await startPanel({ payload: okPayload(shaped) })
  const doneDetails = elements(panel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
  )
  assert.ok(doneDetails)
  assert.match(doneDetails.textContent, /REL-1/)
  const releasedCard = cardByKey(panel.dom.content, 'REL-1')
  assert.ok(releasedCard)
  const releasedWord = elements(releasedCard).find((node) => hasClass(node, 'status-word'))
  assert.equal(releasedWord.textContent, 'Done')
  assert.equal(hasClass(releasedWord, 'tone-alert'), false)
  const headings = elements(panel.dom.content)
    .filter((node) => node.tagName === 'H2')
    .map((node) => node.textContent)
  assert.deepEqual(headings, ['Merging', 'Other'])
  const requeuedCard = cardByKey(panel.dom.content, 'REQ-1')
  assert.ok(requeuedCard)
  const requeuedWord = elements(requeuedCard).find((node) => hasClass(node, 'status-word'))
  assert.equal(requeuedWord.textContent, 'Requeued')
  assert.equal(hasClass(requeuedWord, 'tone-alert'), false)
  assert.equal(hasClass(requeuedWord, 'tone-owner'), false)
})

test('a ticket title with HTML renders as plain text and a long title stays one text node', async () => {
  const hostile = '<img src=x onerror=alert(1)><b>bold</b>'
  const longTitle = 'A'.repeat(400)
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'HTML-1', title: hostile }),
      claim({ issue: 'LONG-1', title: longTitle, stage: 'qa' }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  for (const [key, raw] of [
    ['HTML-1', hostile],
    ['LONG-1', longTitle],
  ]) {
    const card = cardByKey(panel.dom.content, key)
    assert.ok(card)
    const titleNode = elements(card).find((node) => hasClass(node, 'title'))
    assert.ok(titleNode)
    assert.equal(titleNode.textContent, raw)
    assert.equal(titleNode.childNodes.length, 1)
    assert.equal(titleNode.childNodes[0].nodeType, 3)
    assert.equal(titleNode.childNodes[0].textContent, raw)
    const labels = elements(card).map((node) => node.tagName)
    assert.equal(labels.includes('IMG'), false)
    assert.equal(labels.includes('B'), false)
  }
})

test('an untitled card shows its key once, keeps its link reachable and titled cards stay unchanged', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: null,
        issueUrl: 'https://linear.app/example/issue/AA-1',
      }),
      claim({
        issue: 'AA-2',
        title: 'A titled card',
        issueUrl: 'https://linear.app/example/issue/AA-2',
      }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'QQ-1',
        title: null,
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/QQ-1',
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })

  for (const [key, url] of [
    ['AA-1', 'https://linear.app/example/issue/AA-1'],
    ['QQ-1', 'https://linear.app/example/issue/QQ-1'],
  ]) {
    const card = cardByKey(panel.dom.content, key)
    assert.ok(card, `card for ${key}`)
    assert.equal(card.textContent.split(key).length - 1, 1, `${key} appears once on the card`)
    const top = elements(card).find((node) => hasClass(node, 'card-top'))
    assert.ok(top, `card top for ${key}`)
    assert.equal(
      elements(top).some((node) => node.tagName === 'BUTTON' && node.textContent === key),
      false,
      `${key} is not repeated as a plain key link at the top`,
    )
    const titleNode = titleButtonIn(panel.dom.content, key)
    assert.equal(titleNode.textContent, key)
    titleNode.click()
    const details = detailsIn(panel.dom.content)
    assert.ok(details, `details for ${key}`)
    const openTicket = elements(details).find(
      (node) => node.tagName === 'BUTTON' && node.textContent === 'Open ticket',
    )
    assert.ok(openTicket, `link for ${key} is reachable in the details`)
    const hostCallsBefore = panel.hostCalls.length
    openTicket.click()
    assert.deepEqual(panel.hostCalls.slice(hostCallsBefore).map((call) => [call.name, call.args.url]), [
      ['shell.openExternal', url],
    ])
    backButtonIn(panel.dom.content).click()
  }

  const titledCard = cardByKey(panel.dom.content, 'AA-2')
  assert.ok(titledCard)
  const titledTop = elements(titledCard).find((node) => hasClass(node, 'card-top'))
  assert.ok(titledTop)
  assert.ok(
    elements(titledTop).some((node) => node.tagName === 'BUTTON' && node.textContent === 'AA-2'),
    'a titled card keeps its top key link',
  )
  const titledButton = titleButtonIn(panel.dom.content, 'AA-2')
  assert.equal(titledButton.textContent, 'A titled card')
})

test('a missing ticket title renders its key muted and stays selectable', async () => {
  const buttonTitleBlock = tokenBlock(styleSource, 'button.title {')
  assert.doesNotMatch(buttonTitleBlock, /color:\s*inherit/i)
  assert.match(buttonTitleBlock, /color:\s*var\(--sf-card-text\)/)
  const mutedTitleBlock = styleSource.match(/\.card\s+\.title\.muted\s*\{([^}]*)\}/s)
  assert.ok(mutedTitleBlock, 'the muted title rule is present')
  assert.match(mutedTitleBlock[1], /color:\s*var\(--sf-card-muted\)/)
  assert.match(
    styleSource,
    /\.card:hover\s+\.title\.muted[\s\S]*?color:\s*var\(--sf-hover-text\)/,
  )
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1', title: null })] })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const card = cardByKey(panel.dom.content, 'AA-1')
  assert.ok(card)
  assert.equal(card.textContent.includes('No title'), false)
  const titleNode = elements(card).find((node) => hasClass(node, 'title'))
  assert.ok(titleNode)
  assert.equal(titleNode.tagName, 'BUTTON')
  assert.equal(titleNode.textContent, 'AA-1')
  assert.equal(hasClass(titleNode, 'muted'), true)
  assert.equal(titleNode.getAttribute('data-focus-id'), 'title|AA-1')
  titleNode.click()
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  assert.equal(details.textContent.includes('No title'), false)
})

test('an owner queue entry with no title renders its key muted with no No title text', async () => {
  const snapshot = baseSnapshot({
    claims: [],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'QQ-1',
        title: null,
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/QQ-1',
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const card = cardByKey(panel.dom.content, 'QQ-1')
  assert.ok(card)
  assert.equal(card.textContent.includes('No title'), false)
  const titleNode = elements(card).find((node) => hasClass(node, 'title'))
  assert.ok(titleNode)
  assert.equal(titleNode.tagName, 'BUTTON')
  assert.equal(titleNode.textContent, 'QQ-1')
  assert.equal(hasClass(titleNode, 'muted'), true)
  assert.equal(titleNode.getAttribute('data-focus-id'), 'title|QQ-1')
  titleNode.click()
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  assert.equal(details.textContent.includes('No title'), false)
})

test('details view of a ticket with no title drops the heading and keeps the key in details-meta', async () => {
  const snapshot = baseSnapshot({
    claims: [claim({ issue: 'AA-1', title: null, repository: 'alpha' })],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  assert.equal(
    elements(details).some((node) => hasClass(node, 'details-title')),
    false,
  )
  const meta = elements(details).find((node) => hasClass(node, 'details-meta'))
  assert.ok(meta)
  assert.match(meta.textContent, /AA-1/)
  assert.match(meta.textContent, /alpha/)
  assert.equal(details.textContent.includes('No title'), false)
})

test('a title that arrives later renders as a text node with the hostile-string checks unchanged', async () => {
  const hostile = '<img src=x onerror=alert(1)><b>bold</b>'
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1', title: null })] })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const before = titleButtonIn(panel.dom.content, 'AA-1')
  assert.ok(before)
  assert.equal(before.textContent, 'AA-1')
  assert.equal(hasClass(before, 'muted'), true)

  panel.handlers['status.changed'](
    okPayload(baseSnapshot({ claims: [claim({ issue: 'AA-1', title: hostile })] })),
  )
  const card = cardByKey(panel.dom.content, 'AA-1')
  assert.ok(card)
  const titleNode = elements(card).find((node) => hasClass(node, 'title'))
  assert.ok(titleNode)
  assert.equal(titleNode.textContent, hostile)
  assert.equal(titleNode.childNodes.length, 1)
  assert.equal(titleNode.childNodes[0].nodeType, 3)
  assert.equal(titleNode.childNodes[0].textContent, hostile)
  assert.equal(hasClass(titleNode, 'muted'), false)
  const labels = elements(card).map((node) => node.tagName)
  assert.equal(labels.includes('IMG'), false)
  assert.equal(labels.includes('B'), false)
})

test('every control is a named native button or the one labelled select with no positive tabindex', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        pr: {
          number: 7,
          url: 'https://github.com/example-org/alpha/pull/7',
          state: 'open',
          checks: 'passing',
        },
      }),
      claim({
        issue: 'AA-2',
        status: 'needs-you-approve-merge',
        stage: 'awaiting-approval',
        pr: {
          number: 8,
          url: 'https://gitlab.com/example-org/beta/pull/8',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const all = elements(panel.dom.document.body)
  const controlLike = all.filter(
    (node) =>
      node.getAttribute('data-focus-heading') === null &&
      (['BUTTON', 'SELECT', 'INPUT', 'TEXTAREA', 'FORM', 'A'].includes(node.tagName) ||
        node.getAttribute('tabindex') !== null ||
        node.getAttribute('role') === 'button'),
  )
  assert.ok(controlLike.length > 0)
  for (const heading of all.filter((node) => node.getAttribute('data-focus-heading') !== null)) {
    assert.equal(heading.tagName, 'H2')
    assert.equal(heading.getAttribute('tabindex'), '-1')
    assert.match(heading.getAttribute('data-focus-id') || '', /^(column-heading|group-heading)\|/)
  }
  const labels = []
  for (const node of controlLike) {
    assert.ok(
      node.tagName === 'BUTTON' || node.tagName === 'SELECT',
      `control is native button or select: ${node.tagName}`,
    )
    if (node.tagName === 'BUTTON') {
      assert.equal(node.type, 'button')
      assert.ok(node.textContent.trim().length > 0, 'button has an accessible name')
      labels.push(node.textContent.trim())
    } else {
      const label = elements(panel.dom.document.body).find(
        (candidate) => candidate.tagName === 'LABEL' && candidate.getAttribute('for') === node.id,
      )
      assert.ok(label, 'select has a matching label')
      assert.ok(label.textContent.trim().length > 0)
      labels.push(label.textContent.trim())
    }
  }
  assert.equal(all.filter((node) => node.tagName === 'SELECT').length, 1)
  for (const node of all) {
    const tabindex = node.getAttribute('tabindex')
    if (tabindex !== null) {
      assert.ok(Number(tabindex) <= 0, 'no positive tabindex')
    }
  }
  for (const label of labels) {
    if (label === 'Approve the merge') continue
    assert.doesNotMatch(label, /\b(approve|merge|retry|label)\b/i)
  }
})

test('text token fallbacks meet a 4.5 to 1 contrast ratio in light and dark', () => {
  const light = parseTokens(tokenBlock(styleSource, ':root'))
  const dark = parseTokens(tokenBlock(styleSource, 'html.dark'))
  assert.equal(light.text, '#0a0a0a')
  assert.equal(light.bg, '#ffffff')
  assert.equal(light.danger, '#b42318')
  assert.equal(light.ok, '#166534')
  assert.equal(light.warn, '#854d0e')
  assert.equal(dark.text, '#fafafa')
  assert.equal(dark.bg, '#0a0a0a')
  assert.equal(dark.danger, '#ff8f73')
  assert.equal(dark.ok, '#86efac')
  assert.equal(dark.warn, '#fbbf24')
  for (const [themeName, tokens] of [
    ['light', light],
    ['dark', dark],
  ]) {
    for (const background of ['bg', 'card', 'hover']) {
      assert.ok(tokens[background], `${themeName} has ${background}`)
    }
    for (const foreground of ['text', 'card-text', 'hover-text']) {
      assert.ok(tokens[foreground], `${themeName} has ${foreground}`)
    }
    for (const foreground of ['text', 'danger', 'ok', 'warn']) {
      for (const background of ['bg', 'card', 'hover']) {
        const ratio = contrastRatio(tokens[foreground], tokens[background])
        assert.ok(
          ratio >= 4.5,
          `${themeName} ${foreground} on ${background} is ${ratio.toFixed(2)} to 1`,
        )
      }
    }
    const mutedRatio = contrastRatio(tokens.muted, tokens.bg)
    assert.ok(mutedRatio >= 4.5, `${themeName} muted on bg is ${mutedRatio.toFixed(2)} to 1`)
    const cardTextRatio = contrastRatio(tokens['card-text'], tokens.card)
    assert.ok(
      cardTextRatio >= 4.5,
      `${themeName} card text on card is ${cardTextRatio.toFixed(2)} to 1`,
    )
    const hoverTextRatio = contrastRatio(tokens['hover-text'], tokens.hover)
    assert.ok(
      hoverTextRatio >= 4.5,
      `${themeName} hover text on hover is ${hoverTextRatio.toFixed(2)} to 1`,
    )
    const primaryRatio = contrastRatio(tokens['primary-text'], tokens.primary)
    assert.ok(
      primaryRatio >= 4.5,
      `${themeName} primary text on primary is ${primaryRatio.toFixed(2)} to 1`,
    )
  }
})

test('disabled button text meets 4.5 to 1 contrast after its opacity in light and dark', () => {
  const light = parseTokens(tokenBlock(styleSource, ':root'))
  const dark = parseTokens(tokenBlock(styleSource, 'html.dark'))
  const disabledBlock = tokenBlock(styleSource, 'button:disabled')
  assert.match(disabledBlock, /cursor:\s*default/)
  assert.match(disabledBlock, /color:\s*var\(--sf-muted\)/)
  assert.match(disabledBlock, /background:\s*var\(--sf-bg\)/)
  const opacityMatch = disabledBlock.match(/opacity:\s*([0-9.]+)/)
  const opacity = opacityMatch ? Number(opacityMatch[1]) : 1
  assert.ok(opacity > 0 && opacity <= 1)
  for (const [themeName, tokens] of [
    ['light', light],
    ['dark', dark],
  ]) {
    const effectiveForeground = mixHex(tokens.muted, tokens.bg, opacity)
    const effectiveBackground = mixHex(tokens.bg, tokens.bg, opacity)
    const ratio = contrastRatio(effectiveForeground, effectiveBackground)
    assert.ok(
      ratio >= 4.5,
      `${themeName} disabled muted on bg at opacity ${opacity} is ${ratio.toFixed(2)} to 1`,
    )
  }
})

test('narrow layout rules prevent sideways scrolling at 320 pixels and only the board strip scrolls sideways', () => {
  assert.match(styleSource, /html,\s*body\s*\{[^}]*max-width:\s*100%[^}]*overflow-x:\s*visible/s)
  const withoutHeaderButton = styleSource.replace(/header button\s*\{[^}]*\}/s, '')
  assert.doesNotMatch(withoutHeaderButton, /white-space:\s*nowrap/i)
  const boardBlock = tokenBlock(styleSource, '.board {')
  assert.match(boardBlock, /overflow-x:\s*auto/)
  assert.match(boardBlock, /grid-auto-columns:\s*minmax\(220px,\s*1fr\)/)
  assert.match(boardBlock, /align-items:\s*stretch/)
  assert.doesNotMatch(styleSource, /\.board-column-empty/)
  assert.doesNotMatch(styleSource, /writing-mode:\s*vertical-rl/)
  const withoutBoard = styleSource.replace(/\.board\s*\{[^}]*\}/s, '')
  assert.doesNotMatch(withoutBoard, /overflow-x:\s*auto/i)
  assert.doesNotMatch(styleSource, /overflow-x:\s*hidden/i)
  assert.doesNotMatch(html, /<table\b/i)
  const minWidths = Array.from(styleSource.matchAll(/min-width:\s*(\d+)px/g)).map((match) =>
    Number(match[1]),
  )
  for (const value of minWidths) {
    assert.ok(value <= 280, `min-width ${value}px is at most 280px`)
  }
  const columnBlock = tokenBlock(styleSource, '.board-column {')
  assert.match(columnBlock, /min-width:\s*0/)
  assert.match(styleSource, /word-break:\s*break-word/)
  assert.match(styleSource, /\.card\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  assert.match(styleSource, /\.card \.title\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  assert.match(styleSource, /\.column-heading\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  assert.match(
    styleSource,
    /grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(92px,\s*1fr\)\)/,
  )
})

test('html and body keep visible overflow so the sticky header stays pinned while the page scrolls', () => {
  const rootRule = styleSource.match(/html,\s*body\s*\{([^}]*)\}/s)
  assert.ok(rootRule, 'html and body rule is present')
  assert.match(rootRule[1], /overflow-x:\s*visible/)
  assert.doesNotMatch(rootRule[1], /overflow-x:\s*(?:hidden|auto|scroll)/)
  const headerRule = tokenBlock(styleSource, 'header {')
  assert.match(headerRule, /position:\s*sticky/)
  assert.match(headerRule, /top:\s*0/)
})

test('header keeps the Refresh button at its natural width on one line and lets the status text wrap', () => {
  const headerRule = tokenBlock(styleSource, 'header {')
  assert.match(headerRule, /display:\s*flex/)
  const textColumn = styleSource.match(/header\s*>\s*div\s*\{([^}]*)\}/s)
  assert.ok(textColumn, 'header text column rule is present')
  assert.match(textColumn[1], /min-width:\s*0/)
  const buttonRule = tokenBlock(styleSource, 'header button {')
  assert.match(buttonRule, /flex:\s*0\s+0\s+auto/)
  assert.match(buttonRule, /white-space:\s*nowrap/)
})

test('unavailable claims, stale last good snapshots, and failed first reads render their states', async () => {
  const unavailable = await startPanel({
    payload: okPayload(baseSnapshot({ claims: null })),
  })
  assert.match(unavailable.dom.content.textContent, /Tickets unavailable/)
  assert.equal(unavailable.dom.statusLine.textContent, 'Incomplete, updated just now')

  const good = baseSnapshot({ claims: [claim({ issue: 'AA-1' })] })
  const stale = await startPanel({
    payload: {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-01T12:10:00Z',
      snapshot: null,
      lastGood: { snapshot: good, readAt: '2026-02-01T12:00:00Z' },
    },
  })
  assert.match(stale.dom.statusLine.textContent, /^Out of date, updated /)
  assert.equal(stale.dom.statusLine.getAttribute('data-state'), 'warning')
  assert.doesNotMatch(stale.dom.content.textContent, /Last good read at/)
  assert.match(stale.dom.content.textContent, /AA-1/)
  assert.ok(capacityNode(stale.dom.content))

  const failed = await startPanel({
    payload: {
      state: 'missing-command',
      reason: 'spawn-failed',
      readAt: '2026-02-01T12:10:00Z',
      snapshot: null,
      lastGood: null,
    },
  })
  assert.equal(failed.dom.statusLine.textContent, "The factory's status command was not found.")
  assert.match(failed.dom.notices.textContent, /Factory not installed/)
  assert.match(
    failed.dom.notices.textContent,
    /Its status command was not found\. The factory may be missing or too old for this dashboard\./,
  )
  assert.equal(capacityNode(failed.dom.content), undefined)
  assert.equal(cardsIn(failed.dom.content).length, 0)
})

test('owner queue items with a null issue key are not collapsed into one', async () => {
  const snapshot = baseSnapshot({
    claims: [],
    ownerQueue: [
      {
        type: 'decision',
        issue: null,
        title: 'First invented queue item',
        since: '2026-02-01T11:00:00Z',
        url: null,
      },
      {
        type: 'decision',
        issue: null,
        title: 'Second invented queue item',
        since: '2026-02-01T11:05:00Z',
        url: null,
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  assert.equal(cardsIn(panel.dom.content).length, 2)
  assert.match(panel.dom.content.textContent, /First invented queue item/)
  assert.match(panel.dom.content.textContent, /Second invented queue item/)
})

test('an owner queue action shows its exact reason word without a generic owner kind and keeps its step column', async () => {
  const raw = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-55',
        title: 'Invented ticket waiting on a decision',
        repository: 'alpha',
        stage: 'dev',
        status: 'working',
        needsOwner: false,
      }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'AA-55',
        title: null,
        since: '2026-02-01T11:00:00Z',
        url: null,
      },
    ],
  })
  const shaped = shapeStatus(raw)
  assert.ok(shaped)
  const panel = await startPanel({ payload: okPayload(shaped) })
  const headings = elements(panel.dom.content)
    .filter((node) => node.tagName === 'H2')
    .map((node) => node.textContent)
  assert.deepEqual(headings, ['Building', 'Merging'])
  const card = cardByKey(panel.dom.content, 'AA-55')
  assert.ok(card)
  assert.deepEqual(cardsIn(panel.dom.content).map((item) => item.getAttribute('data-ticket-key')), ['AA-55'])
  const word = elements(card).find((node) => hasClass(node, 'status-word'))
  assert.ok(word)
  assert.equal(word.textContent, 'Needs a decision')
  assert.equal(hasClass(word, 'tone-owner'), true)
  assert.deepEqual(
    elements(card)
      .filter((node) => hasClass(node, 'needs-kind'))
      .map((node) => node.textContent),
    [],
  )
  assert.doesNotMatch(card.textContent, /Needs the owner/)
  assert.deepEqual(listSectionKeys(panel.dom.content, 'building'), ['AA-55'])
})

test('the exact owner queue reason words show on the card in the list and on the board', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'DEC-1',
        title: 'Invented decision ticket',
        repository: 'alpha',
        stage: 'dev',
        status: 'working',
        needsOwner: false,
      }),
      claim({
        issue: 'QDEC-2',
        title: 'Invented owner decision ticket',
        repository: 'alpha',
        stage: 'awaiting-approval',
        status: 'needs-you-decision',
        needsOwner: true,
      }),
      claim({
        issue: 'APR-1',
        title: 'Invented approval ticket',
        repository: 'alpha',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
      }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'DEC-1',
        title: null,
        since: '2026-02-01T11:00:00Z',
        url: null,
      },
    ],
  })
  const expected = [
    ['DEC-1', 'Needs a decision', []],
    ['QDEC-2', 'Needs a decision', []],
    ['APR-1', 'Approve the merge', ['Approval']],
  ]
  for (const surface of ['panel', 'editor']) {
    const page = await startPanel({ payload: okPayload(snapshot), surface })
    for (const [key, wordText, kindTexts] of expected) {
      const card = cardByKey(page.dom.content, key)
      assert.ok(card, `${surface} card ${key}`)
      const words = elements(card)
        .filter((node) => hasClass(node, 'status-word'))
        .map((node) => node.textContent)
      assert.deepEqual(words, [wordText], `${surface} card ${key} shows the exact reason`)
      assert.deepEqual(
        elements(card)
          .filter((node) => hasClass(node, 'needs-kind'))
          .map((node) => node.textContent),
        kindTexts,
        `${surface} card ${key} shows only its exact reason and needed kinds`,
      )
      if (kindTexts.length === 0) {
        assert.doesNotMatch(
          card.textContent,
          /Needs the owner/,
          `${surface} card ${key} does not repeat Needs the owner`,
        )
      }
    }
  }
})

test('an unreadable claims list still renders readable owner queue actions', async () => {
  const snapshot = baseSnapshot({
    claims: null,
    ownerQueue: [
      {
        type: 'approve-merge',
        issue: 'Q-88',
        title: 'Pending owner approval',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/Q-88',
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  assert.equal(panel.dom.statusLine.textContent, 'Incomplete, updated just now')
  assert.match(panel.dom.content.textContent, /Tickets unavailable/)
  const card = cardByKey(panel.dom.content, 'Q-88')
  assert.ok(card)
  const word = elements(card).find((node) => hasClass(node, 'status-word'))
  assert.equal(word.textContent, 'Approve the merge')
  assert.equal(hasClass(word, 'tone-owner'), true)
  const headings = elements(panel.dom.content)
    .filter((node) => node.tagName === 'H2')
    .map((node) => node.textContent)
  assert.deepEqual(headings, ['Merging', 'Other'])
})

test('owner queue entries without a claim appear in Needs you with a word and no step', async () => {
  const snapshot = baseSnapshot({
    claims: [],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'QQ-7',
        title: 'Choose an invented name',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/QQ-7',
      },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const card = cardByKey(panel.dom.content, 'QQ-7')
  assert.ok(card)
  const heading = elements(panel.dom.content).find(
    (node) => node.tagName === 'H2' && node.textContent === 'Other',
  )
  assert.ok(heading)
  assert.equal(
    elements(card).find((node) => hasClass(node, 'status-word')).textContent,
    'Needs a decision',
  )
  assert.equal(
    elements(card).find((node) => hasClass(node, 'role-line')).textContent,
    'No one is working on it',
  )
  assert.equal(capacityNode(panel.dom.content).getAttribute('aria-label'), '2 of 4 places in use, 2 free')
})

test('a shaped needs-human owner queue item shows a true word instead of Unknown', async () => {
  const raw = baseSnapshot({
    claims: [],
    ownerQueue: [
      {
        type: 'needs-human',
        issue: 'NH-1',
        title: 'Sort out the invented hold',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/NH-1',
      },
    ],
  })
  const shaped = shapeStatus(raw)
  assert.ok(shaped)
  assert.equal(shaped.ownerQueue[0].type, null)
  const panel = await startPanel({ payload: okPayload(shaped) })
  const card = cardByKey(panel.dom.content, 'NH-1')
  assert.ok(card)
  const word = elements(card).find((node) => hasClass(node, 'status-word'))
  assert.ok(word)
  assert.equal(word.textContent, 'Needs you')
  assert.equal(hasClass(word, 'tone-owner'), true)
})

test('a file URL falls back to the demo view without a worker', async () => {
  const panel = await startPanel({
    noOrca: true,
    location: { protocol: 'file:', search: '' },
  })
  assert.equal(panel.dom.demoBanner.hidden, false)
  assert.equal(panel.dom.refresh.disabled, true)
  assert.match(panel.dom.statusLine.textContent, /^Live, updated Jan 15, /)
  assert.doesNotMatch(panel.dom.statusLine.textContent, /ago/)
  assert.equal(panel.dom.filterRow.hidden, false)
  assert.match(panel.dom.content.textContent, /ZZ-101/)
  assert.match(panel.dom.content.textContent, /Needs you/)
  assert.match(panel.dom.content.textContent, /Merging/)
})

function titleButtonIn(content, key) {
  const card = cardByKey(content, key)
  assert.ok(card, `card for ${key}`)
  return elements(card).find((node) => node.tagName === 'BUTTON' && hasClass(node, 'title'))
}

function detailsIn(content) {
  return elements(content).find((node) => hasClass(node, 'details'))
}

function backButtonIn(content) {
  return elements(content).find(
    (node) =>
      node.tagName === 'BUTTON' &&
      ((node.getAttribute('data-focus-id') || '').indexOf('back|') === 0 ||
        node.getAttribute('aria-label') === 'Close the ticket'),
  )
}

function buttonByText(content, text) {
  return elements(content).find((node) => node.tagName === 'BUTTON' && node.textContent === text)
}

function plainTextIn(content, text) {
  return elements(content).find((node) => node.tagName === 'SPAN' && node.textContent === text)
}

function ticketFromModel(model, key) {
  for (const group of model.groups) {
    for (const ticket of group.tickets) {
      if (ticket.key === key) return ticket
    }
  }
  return null
}

function rolesForClaim(overrides = {}, snapshotOverrides = {}) {
  const snapshot = baseSnapshot({
    claims: [claim({ issue: 'AA-1', ...overrides })],
    ...snapshotOverrides,
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const ticket = ticketFromModel(model, 'AA-1')
  assert.ok(ticket)
  return viewModel.buildTicketRoles(snapshot, ticket)
}

test('surface.read selects the layout and a panel with orca.document still uses the side panel', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1' })] })

  const side = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  assert.equal(side.surfaceRequests.length, 1)
  assert.equal(side.surfaceRequests[0].method, 'surface.read')
  assert.equal(side.surfaceRequests[0].options.timeoutMs, 5000)
  assert.equal(side.dom.document.activeElement, null)
  assert.equal(side.documentGets.length, 0)
  assert.ok(side.window.orca.document)
  assert.ok(titleButtonIn(side.dom.content, 'AA-1'))
  assert.ok(buttonByText(side.dom.content, 'Open the wide tab'))
  assert.equal(detailsIn(side.dom.content), undefined)
  assert.doesNotMatch(side.dom.content.textContent, /Choose a ticket to see its details\./)
  assert.equal(elements(side.dom.content).some((node) => hasClass(node, 'wide-layout')), false)

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  assert.equal(wide.documentGets.length, 1)
  assert.ok(elements(wide.dom.content).some((node) => hasClass(node, 'wide-layout')))
  const wideBoard = elements(wide.dom.content).find((node) => hasClass(node, 'board'))
  assert.ok(wideBoard, 'wide tab shows the board')
  assert.ok(cardsIn(wideBoard).length > 0)
  assert.equal(elements(wide.dom.content).some((node) => hasClass(node, 'list-pane')), false)
  assert.equal(elements(wide.dom.content).some((node) => hasClass(node, 'details-pane')), false)
  assert.doesNotMatch(wide.dom.content.textContent, /Choose a ticket to see its details\./)
  assert.equal(buttonByText(wide.dom.content, 'Open the wide tab'), undefined)
  assert.equal(buttonByText(wide.dom.content, 'Close'), undefined)
  assert.equal(elements(side.dom.content).some((node) => hasClass(node, 'board')), false)

  const missing = await startPanel({ payload: okPayload(snapshot), surfaceResult: undefined })
  assert.ok(titleButtonIn(missing.dom.content, 'AA-1'))
  assert.equal(elements(missing.dom.content).some((node) => hasClass(node, 'wide-layout')), false)
  assert.equal(missing.documentGets.length, 0)

  const failed = await startPanel({ payload: okPayload(snapshot), surfaceError: true })
  assert.equal(failed.surfaceRequests.length, 1)
  assert.equal(elements(failed.dom.content).some((node) => hasClass(node, 'wide-layout')), false)
  assert.ok(buttonByText(failed.dom.content, 'Open the wide tab'))

  const urlOnly = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    location: { protocol: 'https:', search: '?surface=editor' },
  })
  assert.equal(elements(urlOnly.dom.content).some((node) => hasClass(node, 'wide-layout')), false)
  assert.ok(buttonByText(urlOnly.dom.content, 'Open the wide tab'))
})

test('a surface.read request that never settles keeps the side panel layout while status loads', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1' })] })
  const panel = await startPanel({ payload: okPayload(snapshot), surfaceNever: true })
  assert.equal(panel.surfaceRequests.length, 1)
  assert.equal(panel.surfaceRequests[0].method, 'surface.read')
  assert.equal(panel.surfaceRequests[0].options.timeoutMs, 5000)
  assert.equal(panel.cachedRequests.length, 1)
  assert.equal(panel.cachedRequests[0].options.timeoutMs, 2000)
  assert.equal(panel.requests.filter((item) => item.method === 'status.read').length, 1)
  assert.ok(titleButtonIn(panel.dom.content, 'AA-1'))
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'wide-layout')), false)
  assert.ok(buttonByText(panel.dom.content, 'Open the wide tab'))
  t.mock.timers.tick(5000)
  await flush()
  assert.ok(titleButtonIn(panel.dom.content, 'AA-1'))
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'wide-layout')), false)
  assert.ok(buttonByText(panel.dom.content, 'Open the wide tab'))
})

test('demo surface parameter chooses the wide layout only in demo mode', async () => {
  const demoWide = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&surface=editor' },
  })
  assert.equal(demoWide.dom.demoBanner.hidden, false)
  assert.ok(elements(demoWide.dom.content).some((node) => hasClass(node, 'wide-layout')))
  assert.ok(elements(demoWide.dom.content).some((node) => hasClass(node, 'board')))
  assert.ok(cardsIn(demoWide.dom.content).length > 0)
  assert.equal(buttonByText(demoWide.dom.content, 'Open the wide tab'), undefined)

  const demoPanel = await startPanel({
    noOrca: true,
    location: { protocol: 'file:', search: '?demo=1' },
  })
  assert.equal(elements(demoPanel.dom.content).some((node) => hasClass(node, 'wide-layout')), false)
  assert.ok(buttonByText(demoPanel.dom.content, 'Open the wide tab'))

  const explicitWideWithOrca = await startPanel({
    payload: okPayload(baseSnapshot({ claims: [claim({ issue: 'AA-1' })] })),
    location: { protocol: 'https:', search: '?demo=1&surface=editor' },
  })
  assert.equal(explicitWideWithOrca.dom.demoBanner.hidden, false)
  assert.ok(elements(explicitWideWithOrca.dom.content).some((node) => hasClass(node, 'wide-layout')))
  assert.equal(explicitWideWithOrca.surfaceRequests.length, 0)
})

test('side panel choosing a ticket replaces the list, Back restores it and focus moves correctly', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'An invented chosen ticket',
        needsOwner: true,
        ownerAction: 'Check the invented change',
        pr: {
          number: 7,
          url: 'https://github.com/example-org/alpha/pull/7',
          state: 'open',
          checks: 'passing',
        },
        workspace: { name: 'aa-1-work', branch: 'factory/AA-1' },
      }),
      claim({ issue: 'AA-2', title: 'A second invented ticket', stage: 'qa' }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  assert.equal(cardsIn(panel.dom.content).length, 2)
  assert.equal(detailsIn(panel.dom.content), undefined)

  const title = titleButtonIn(panel.dom.content, 'AA-1')
  assert.ok(title)
  assert.equal(title.type, 'button')
  title.click()

  assert.equal(cardsIn(panel.dom.content).length, 2)
  const openStage = elements(panel.dom.content).find((node) => hasClass(node, 'board-stage'))
  const openBoard = elements(openStage).find((node) => hasClass(node, 'board-area'))
  assert.equal(openBoard.hasAttribute('inert'), true)
  assert.equal(openBoard.getAttribute('aria-hidden'), 'true')
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  const back = backButtonIn(panel.dom.content)
  assert.ok(back)
  assert.equal(back.type, 'button')
  assert.equal(panel.dom.document.activeElement, back)
  assert.match(details.textContent, /An invented chosen ticket/)
  assert.match(details.textContent, /AA-1, alpha/)
  assert.match(details.textContent, /Check the invented change/)
  assert.match(details.textContent, /Open ticket/)
  assert.match(details.textContent, /Open pull request #7/)
  assert.match(details.textContent, /Workspace aa-1-work/)
  assert.match(details.textContent, /Branch factory\/AA-1/)
  assert.doesNotMatch(panel.dom.content.textContent, /Choose a ticket to see its details\./)

  back.click()
  assert.equal(cardsIn(panel.dom.content).length, 2)
  assert.equal(detailsIn(panel.dom.content), undefined)
  const restored = titleButtonIn(panel.dom.content, 'AA-1')
  assert.ok(restored)
  assert.equal(panel.dom.document.activeElement, restored)
})

test('side panel keeps an expanded Done group open across ticket details and Back', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'DONE-1', title: 'A finished invented ticket', stage: 'done', status: 'done' }),
      claim({ issue: 'WORK-1', title: 'A working invented ticket', stage: 'dev', status: 'working' }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const doneDetails = () =>
    elements(panel.dom.content).find(
      (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
    )
  assert.equal(doneDetails().open, false)
  doneDetails().open = true
  titleButtonIn(panel.dom.content, 'DONE-1').click()
  assert.ok(detailsIn(panel.dom.content))
  assert.ok(doneDetails())
  assert.equal(panel.dom.document.activeElement, backButtonIn(panel.dom.content))

  backButtonIn(panel.dom.content).click()
  assert.ok(doneDetails())
  assert.equal(doneDetails().open, true)
  const restored = titleButtonIn(panel.dom.content, 'DONE-1')
  assert.equal(panel.dom.document.activeElement, restored)

  doneDetails().open = false
  titleButtonIn(panel.dom.content, 'WORK-1').click()
  assert.ok(detailsIn(panel.dom.content))
  backButtonIn(panel.dom.content).click()
  assert.equal(doneDetails().open, false)
})

test('wide tab shows the board and choosing a ticket replaces it with details and Back to the board', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'Wide invented ticket',
        needsOwner: false,
        ownerAction: null,
        workspace: { name: 'wide-work', branch: 'factory/AA-1' },
      }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: null,
        title: 'Queue entry without a key',
        since: '2026-02-01T11:00:00Z',
        url: null,
      },
    ],
  })
  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  assert.equal(wide.documentGets.length, 1)
  assert.match(wide.dom.content.textContent, /Wide invented ticket/)
  const board = elements(wide.dom.content).find((node) => hasClass(node, 'board'))
  assert.ok(board)
  assert.equal(elements(wide.dom.content).some((node) => hasClass(node, 'list-pane')), false)
  assert.equal(elements(wide.dom.content).some((node) => hasClass(node, 'details-pane')), false)
  assert.doesNotMatch(wide.dom.content.textContent, /Choose a ticket to see its details\./)

  const keylessCard = cardsIn(wide.dom.content).find((card) =>
    card.textContent.includes('Queue entry without a key'),
  )
  assert.ok(keylessCard)
  const keylessTitle = elements(keylessCard).find((node) => hasClass(node, 'title'))
  assert.notEqual(keylessTitle.tagName, 'BUTTON')
  assert.equal(keylessTitle.getAttribute('role'), null)
  assert.equal(keylessTitle.getAttribute('tabindex'), null)
  keylessTitle.click()
  assert.equal(detailsIn(wide.dom.content), undefined)
  assert.ok(elements(wide.dom.content).find((node) => hasClass(node, 'board')))

  const cardsBeforeOpen = cardsIn(wide.dom.content).length
  titleButtonIn(wide.dom.content, 'AA-1').click()
  assert.equal(cardsIn(wide.dom.content).length, cardsBeforeOpen)
  assert.ok(elements(wide.dom.content).some((node) => hasClass(node, 'board')))
  const wideStage = elements(wide.dom.content).find((node) => hasClass(node, 'board-stage'))
  const wideBoardWrap = elements(wideStage).find((node) => hasClass(node, 'board-area'))
  assert.equal(wideBoardWrap.hasAttribute('inert'), true)
  assert.equal(wideBoardWrap.getAttribute('aria-hidden'), 'true')
  const details = detailsIn(wide.dom.content)
  assert.ok(details)
  assert.match(details.textContent, /Wide invented ticket/)
  assert.match(details.textContent, /Nothing needs you/)
  const back = buttonByText(wide.dom.content, 'Close')
  assert.ok(back)
  assert.equal(wide.dom.document.activeElement, back)
  assert.equal(buttonByText(wide.dom.content, 'Open the wide tab'), undefined)

  back.click()
  assert.ok(elements(wide.dom.content).find((node) => hasClass(node, 'board')))
  assert.equal(detailsIn(wide.dom.content), undefined)
  assert.equal(wide.dom.document.activeElement, titleButtonIn(wide.dom.content, 'AA-1'))
})

test('chosen ticket stays across refresh and clears when hidden or gone', async () => {
  const firstSnapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', repository: 'alpha', title: 'Alpha ticket' }),
      claim({ issue: 'BB-1', repository: 'beta', stage: 'qa', title: 'Beta ticket' }),
    ],
  })
  const emptySnapshot = baseSnapshot({ claims: [] })
  const panel = await startPanel({
    payloads: [okPayload(firstSnapshot), okPayload(firstSnapshot), okPayload(emptySnapshot)],
    surface: 'panel',
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  assert.ok(detailsIn(panel.dom.content))
  const backAfterSelect = backButtonIn(panel.dom.content)
  assert.equal(panel.dom.document.activeElement, backAfterSelect)

  panel.dom.refresh.click()
  await flush()
  assert.ok(detailsIn(panel.dom.content))
  assert.match(detailsIn(panel.dom.content).textContent, /Alpha ticket/)
  const backAfterRefresh = backButtonIn(panel.dom.content)
  assert.equal(panel.dom.document.activeElement, backAfterRefresh)

  panel.dom.select.value = 'beta'
  panel.dom.select.dispatchEvent('change')
  assert.equal(detailsIn(panel.dom.content), undefined)
  assert.equal(cardsIn(panel.dom.content).length, 1)
  assert.match(panel.dom.content.textContent, /Beta ticket/)
  assert.doesNotMatch(panel.dom.content.textContent, /Alpha ticket/)

  panel.dom.select.value = ''
  panel.dom.select.dispatchEvent('change')
  assert.equal(detailsIn(panel.dom.content), undefined)
  assert.equal(cardsIn(panel.dom.content).length, 2)

  titleButtonIn(panel.dom.content, 'AA-1').click()
  assert.ok(detailsIn(panel.dom.content))
  panel.dom.refresh.click()
  await flush()
  assert.equal(detailsIn(panel.dom.content), undefined)
  assert.doesNotMatch(panel.dom.content.textContent, /Alpha ticket|Beta ticket/)
})

test('roles are listed in factory order for every impl stage and limited for released, unknown and idea', () => {
  const all = ['Architect', 'Spec Validator', 'Developer', 'QA Validator', 'Code Reviewer']
  const cases = [
    { stage: 'claimed', workerRole: 'architect', earlier: [] },
    { stage: 'triage', workerRole: 'architect', earlier: [] },
    { stage: 'architect', workerRole: 'architect', earlier: [] },
    { stage: 'spec', workerRole: 'spec', earlier: ['Architect'] },
    { stage: 'dev', workerRole: 'developer', earlier: ['Architect', 'Spec Validator'] },
    { stage: 'fix', workerRole: 'developer', earlier: ['Architect', 'Spec Validator'] },
    { stage: 'pr-maintenance', workerRole: 'developer', earlier: ['Architect', 'Spec Validator'] },
    { stage: 'qa', workerRole: 'qa', earlier: ['Architect', 'Spec Validator', 'Developer'] },
    { stage: 'review', workerRole: 'reviewer', earlier: ['Architect', 'Spec Validator', 'Developer', 'QA Validator'] },
  ]
  for (const item of cases) {
    const roles = rolesForClaim({
      stage: item.stage,
      kind: 'impl',
      worker: { role: item.workerRole, live: true, model: null },
    })
    assert.deepEqual(
      roles.entries.filter((entry) => !entry.current).map((entry) => entry.role),
      item.earlier,
      `earlier roles for ${item.stage}`,
    )
    assert.equal(roles.entries[roles.entries.length - 1].current, true)
    assert.equal(roles.earlierStepsNote, null)
    assert.equal(roles.note, 'Each role is listed once. Repeated rounds are not shown.')
  }

  const devCurrent = rolesForClaim({
    stage: 'dev',
    worker: { role: 'developer', live: true, model: null },
  })
  assert.equal(devCurrent.entries[devCurrent.entries.length - 1].label, 'Developer is working on it')

  const ciWaitOpen = rolesForClaim({
    stage: 'ci-wait',
    review: { route: 'bot', verdict: null, approved: false, waitUntil: null },
    worker: { role: 'review', live: true, model: null },
  })
  assert.deepEqual(
    ciWaitOpen.entries.filter((entry) => !entry.current).map((entry) => entry.role),
    ['Architect', 'Spec Validator', 'Developer', 'QA Validator'],
  )
  assert.equal(ciWaitOpen.entries[ciWaitOpen.entries.length - 1].role, 'Code Reviewer')

  const ciWaitApproved = rolesForClaim({
    stage: 'ci-wait',
    review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
    worker: { role: 'review', live: false, model: null },
  })
  assert.deepEqual(
    ciWaitApproved.entries.filter((entry) => !entry.current).map((entry) => entry.role),
    ['Architect', 'Spec Validator', 'Developer', 'QA Validator'],
  )
  assert.equal(ciWaitApproved.entries[ciWaitApproved.entries.length - 1].role, 'Code Reviewer')
  assert.equal(ciWaitApproved.entries[ciWaitApproved.entries.length - 1].label, 'Code Reviewer has it, not running')

  const awaiting = rolesForClaim({
    stage: 'awaiting-approval',
    needsOwner: true,
    worker: { role: null, live: false, model: null },
  })
  assert.deepEqual(
    awaiting.entries.filter((entry) => !entry.current).map((entry) => entry.role),
    all,
  )
  assert.equal(awaiting.entries[awaiting.entries.length - 1].label, 'You')
  assert.equal(awaiting.entries[awaiting.entries.length - 1].role, 'You')

  for (const stage of ['merge-queue', 'merging', 'done']) {
    const roles = rolesForClaim({
      stage,
      worker: { role: null, live: false, model: null },
    })
    assert.deepEqual(
      roles.entries.filter((entry) => !entry.current).map((entry) => entry.role),
      all,
      `earlier roles for ${stage}`,
    )
    assert.equal(roles.entries.length, 6)
  }

  const skipSpec = rolesForClaim({
    stage: 'awaiting-approval',
    kind: 'impl',
    skipped: ['spec', 'triage'],
    needsOwner: true,
    worker: { role: null, live: false, model: null },
  })
  assert.deepEqual(
    skipSpec.entries.filter((entry) => !entry.current).map((entry) => entry.role),
    ['Architect', 'Developer', 'QA Validator', 'Code Reviewer'],
  )
  assert.equal(skipSpec.entries[skipSpec.entries.length - 1].label, 'You')

  const releasedWithWorker = rolesForClaim({
    stage: 'released',
    kind: 'impl',
    worker: { role: 'developer', live: false, model: null },
  })
  assert.equal(releasedWithWorker.entries.length, 1)
  assert.equal(releasedWithWorker.entries[0].current, true)
  assert.equal(releasedWithWorker.entries[0].label, 'Developer has it, not running')
  assert.equal(releasedWithWorker.earlierStepsNote, 'Earlier steps are not recorded.')
  assert.equal(releasedWithWorker.note, 'Each role is listed once. Repeated rounds are not shown.')

  const releasedNoWorker = rolesForClaim({
    stage: 'released',
    kind: 'impl',
    worker: { role: null, live: false, model: null },
  })
  assert.deepEqual(releasedNoWorker.entries, [])
  assert.equal(releasedNoWorker.earlierStepsNote, 'Earlier steps are not recorded.')

  const unknown = rolesForClaim({
    stage: 'mystery-stage',
    kind: 'impl',
    worker: { role: 'qa', live: false, model: null },
  })
  assert.equal(unknown.entries.length, 1)
  assert.equal(unknown.entries[0].role, 'QA Validator')
  assert.equal(unknown.earlierStepsNote, 'Earlier steps are not recorded.')

  const idea = rolesForClaim({
    stage: 'spec',
    kind: 'idea',
    worker: { role: 'spec', live: true, model: null },
  })
  assert.equal(idea.entries.length, 1)
  assert.equal(idea.entries[0].current, true)
  assert.equal(idea.entries[0].role, 'Spec Validator')
  assert.equal(idea.earlierStepsNote, 'Earlier steps are not recorded.')
  assert.equal(idea.note, 'Each role is listed once. Repeated rounds are not shown.')

  const ideaNoWorker = rolesForClaim({
    stage: 'spec',
    kind: 'idea',
    worker: { role: null, live: false, model: null },
  })
  assert.deepEqual(ideaNoWorker.entries, [])
  assert.equal(ideaNoWorker.earlierStepsNote, 'Earlier steps are not recorded.')
})

test('details treat a needs-you status without an owner flag as needing you and keep its owner action', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'OWN-2',
        status: 'needs-you-gave-up',
        stage: 'awaiting-approval',
        needsOwner: false,
        ownerAction: 'Check the invented stopped run',
      }),
      claim({
        issue: 'OWN-3',
        status: 'needs-you-decision',
        stage: 'awaiting-approval',
        needsOwner: false,
        ownerAction: null,
      }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  titleButtonIn(panel.dom.content, 'OWN-2').click()
  let details = detailsIn(panel.dom.content)
  assert.ok(details)
  assert.match(details.textContent, /Check the invented stopped run/)
  assert.doesNotMatch(details.textContent, /Nothing needs you/)
  assert.ok(elements(details).some((node) => hasClass(node, 'needs-owner')))

  backButtonIn(panel.dom.content).click()
  titleButtonIn(panel.dom.content, 'OWN-3').click()
  details = detailsIn(panel.dom.content)
  assert.ok(details)
  const action = elements(details).find((node) => hasClass(node, 'owner-action'))
  assert.ok(action)
  assert.equal(action.textContent, 'Needs a decision')
  assert.doesNotMatch(details.textContent, /Nothing needs you/)
})

test('a worker role that is also an earlier role is listed once in factory order', () => {
  const cases = [
    {
      stage: 'ci-wait',
      review: { route: 'bot', verdict: null, approved: false, waitUntil: null },
      workerRole: 'developer',
      live: true,
      roles: ['Architect', 'Spec Validator', 'Developer', 'QA Validator'],
      currentRole: 'Developer',
      currentLabel: 'Developer is working on it',
    },
    {
      stage: 'ci-wait',
      review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
      workerRole: 'review',
      live: false,
      roles: ['Architect', 'Spec Validator', 'Developer', 'QA Validator', 'Code Reviewer'],
      currentRole: 'Code Reviewer',
      currentLabel: 'Code Reviewer has it, not running',
    },
    {
      stage: 'ci-wait',
      review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
      workerRole: 'qa',
      live: false,
      roles: ['Architect', 'Spec Validator', 'Developer', 'QA Validator', 'Code Reviewer'],
      currentRole: 'QA Validator',
      currentLabel: 'QA Validator has it, not running',
    },
    {
      stage: 'merge-queue',
      workerRole: 'developer',
      live: false,
      roles: ['Architect', 'Spec Validator', 'Developer', 'QA Validator', 'Code Reviewer'],
      currentRole: 'Developer',
      currentLabel: 'Developer has it, not running',
    },
    {
      stage: 'merging',
      workerRole: 'qa',
      live: false,
      roles: ['Architect', 'Spec Validator', 'Developer', 'QA Validator', 'Code Reviewer'],
      currentRole: 'QA Validator',
      currentLabel: 'QA Validator has it, not running',
    },
    {
      stage: 'done',
      workerRole: 'review',
      live: false,
      roles: ['Architect', 'Spec Validator', 'Developer', 'QA Validator', 'Code Reviewer'],
      currentRole: 'Code Reviewer',
      currentLabel: 'Code Reviewer has it, not running',
    },
  ]
  for (const item of cases) {
    const roles = rolesForClaim({
      stage: item.stage,
      kind: 'impl',
      review: item.review ?? { route: null, verdict: null, approved: null, waitUntil: null },
      worker: { role: item.workerRole, live: item.live, model: null },
    })
    const roleNames = roles.entries.map((entry) => entry.role)
    assert.deepEqual(roleNames, item.roles, `roles for ${item.stage} with ${item.workerRole}`)
    assert.equal(new Set(roleNames).size, roleNames.length, `no duplicate roles for ${item.stage}`)
    const current = roles.entries.filter((entry) => entry.current)
    assert.equal(current.length, 1, `one current entry for ${item.stage}`)
    assert.equal(current[0].role, item.currentRole)
    assert.equal(current[0].label, item.currentLabel)
    assert.equal(roles.note, 'Each role is listed once. Repeated rounds are not shown.')
  }
})

test('an approved ci-wait ticket with no worker keeps the earlier Code Reviewer role', () => {
  const roles = rolesForClaim({
    stage: 'ci-wait',
    kind: 'impl',
    review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
    worker: { role: null, live: false, model: null },
  })
  assert.deepEqual(
    roles.entries.map((entry) => [entry.role, entry.label, entry.current]),
    [
      ['Architect', 'Architect', false],
      ['Spec Validator', 'Spec Validator', false],
      ['Developer', 'Developer', false],
      ['QA Validator', 'QA Validator', false],
      ['Code Reviewer', 'Code Reviewer', false],
      ['Code Reviewer', 'No one is working on it', true],
    ],
  )
  assert.equal(roles.earlierStepsNote, null)
  assert.equal(roles.note, 'Each role is listed once. Repeated rounds are not shown.')
})

test('times for a current worker role moved in place show so far and keep earlier role times', () => {
  const roles = rolesForClaim(
    {
      stage: 'merge-queue',
      kind: 'impl',
      startedAt: '2026-02-01T10:00:00Z',
      stageStartedAt: '2026-02-01T19:00:00Z',
      waitingSince: null,
      worker: { role: 'developer', live: false, model: null },
    },
    {
      generatedAt: '2026-02-01T20:00:00Z',
      recent: [
        { time: '2026-02-01T11:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'spec' },
        { time: '2026-02-01T12:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'dev' },
        { time: '2026-02-01T13:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'qa' },
        { time: '2026-02-01T14:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'review' },
      ],
    },
  )
  assert.deepEqual(
    roles.entries.map((entry) => [entry.role, entry.current, entry.time]),
    [
      ['Architect', false, null],
      ['Spec Validator', false, 'estimated 1 h'],
      ['Developer', true, '1 h so far'],
      ['QA Validator', false, 'estimated 1 h'],
      ['Code Reviewer', false, null],
    ],
  )
  const current = roles.entries.find((entry) => entry.current)
  assert.equal(current.role, 'Developer')
  assert.equal(current.time.includes('estimated'), false)
  assert.match(current.time, /so far$/)
  assert.equal(roles.earlierTotal, 'Earlier steps: estimated 9 h')
})

test('a middle current worker role uses waitingSince for so far and earlier roles use listed starts', () => {
  const waitingRoles = rolesForClaim(
    {
      stage: 'ci-wait',
      kind: 'impl',
      review: { route: 'bot', verdict: null, approved: false, waitUntil: null },
      startedAt: '2026-02-01T10:00:00Z',
      stageStartedAt: '2026-02-01T19:00:00Z',
      waitingSince: '2026-02-01T19:30:00Z',
      worker: { role: 'developer', live: true, model: null },
    },
    {
      generatedAt: '2026-02-01T20:00:00Z',
      recent: [
        { time: '2026-02-01T11:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'spec' },
        { time: '2026-02-01T12:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'dev' },
        { time: '2026-02-01T13:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'qa' },
      ],
    },
  )
  assert.deepEqual(
    waitingRoles.entries.map((entry) => [entry.role, entry.current, entry.time]),
    [
      ['Architect', false, null],
      ['Spec Validator', false, 'estimated 1 h'],
      ['Developer', true, '30 m so far'],
      ['QA Validator', false, null],
    ],
  )
  assert.equal(waitingRoles.earlierTotal, 'Earlier steps: estimated 9 h')

  const qaRoles = rolesForClaim(
    {
      stage: 'ci-wait',
      kind: 'impl',
      review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
      startedAt: '2026-02-01T10:00:00Z',
      stageStartedAt: '2026-02-01T19:00:00Z',
      waitingSince: null,
      worker: { role: 'qa', live: false, model: null },
    },
    {
      generatedAt: '2026-02-01T20:00:00Z',
      recent: [
        { time: '2026-02-01T11:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'spec' },
        { time: '2026-02-01T12:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'dev' },
        { time: '2026-02-01T13:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'qa' },
        { time: '2026-02-01T14:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'review' },
      ],
    },
  )
  assert.deepEqual(
    qaRoles.entries.map((entry) => [entry.role, entry.current, entry.time]),
    [
      ['Architect', false, null],
      ['Spec Validator', false, 'estimated 1 h'],
      ['Developer', false, 'estimated 1 h'],
      ['QA Validator', true, '1 h so far'],
      ['Code Reviewer', false, null],
    ],
  )
})

test('current duration uses recorded starts and earlier durations are always estimated', () => {
  const snapshot = baseSnapshot({
    generatedAt: '2026-02-01T12:00:00Z',
    claims: [
      claim({
        issue: 'AA-1',
        stage: 'dev',
        kind: 'impl',
        startedAt: '2026-02-01T10:40:00Z',
        stageStartedAt: '2026-02-01T11:24:00Z',
        waitingSince: null,
        worker: { role: 'developer', live: true, model: null },
      }),
    ],
    recent: [
      { time: '2026-02-01T11:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'spec' },
      { time: '2026-02-01T10:40:00Z', issue: 'AA-1', type: 'worker_start', stage: 'architect' },
      { time: '2026-02-01T10:00:00Z', issue: 'GHOST-1', type: 'worker_start', stage: 'architect' },
    ],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const ticket = ticketFromModel(model, 'AA-1')
  const roles = viewModel.buildTicketRoles(snapshot, ticket)
  assert.deepEqual(
    roles.entries.map((entry) => [entry.role, entry.time]),
    [
      ['Architect', 'estimated 20 m'],
      ['Spec Validator', 'estimated 24 m'],
      ['Developer', '36 m so far'],
    ],
  )
  assert.equal(roles.earlierTotal, 'Earlier steps: estimated 44 m')
  assert.equal(roles.earlierStepsNote, null)
  for (const entry of roles.entries) {
    if (entry.current) {
      assert.equal(entry.time.includes('estimated'), false)
      assert.match(entry.time, /so far$/)
    } else {
      assert.match(entry.time, /^estimated /)
    }
  }
  assert.match(roles.earlierTotal, /estimated/)

  const waitingSnapshot = baseSnapshot({
    generatedAt: '2026-02-01T12:00:00Z',
    claims: [
      claim({
        issue: 'AA-2',
        stage: 'awaiting-approval',
        needsOwner: true,
        startedAt: '2026-02-01T08:00:00Z',
        stageStartedAt: '2026-02-01T09:00:00Z',
        waitingSince: '2026-02-01T10:50:00Z',
        worker: { role: null, live: false, model: null },
      }),
    ],
    recent: [],
  })
  const waitingTicket = ticketFromModel(viewModel.buildViewModel(waitingSnapshot, ''), 'AA-2')
  const waitingRoles = viewModel.buildTicketRoles(waitingSnapshot, waitingTicket)
  const currentWaiting = waitingRoles.entries[waitingRoles.entries.length - 1]
  assert.equal(currentWaiting.label, 'You')
  assert.equal(currentWaiting.time, '1 h 10 m so far')
  assert.equal(waitingRoles.earlierTotal, 'Earlier steps: estimated 1 h')
  for (const entry of waitingRoles.entries) {
    if (!entry.current) assert.equal(Boolean(entry.time), false)
  }

  const missingSnapshot = baseSnapshot({
    generatedAt: '2026-02-01T12:00:00Z',
    claims: [
      claim({
        issue: 'AA-3',
        stage: 'dev',
        startedAt: null,
        stageStartedAt: null,
        waitingSince: null,
        worker: { role: 'developer', live: true, model: null },
      }),
    ],
    recent: [{ time: '2026-02-01T11:00:00Z', issue: 'AA-3', type: 'worker_start', stage: 'architect' }],
  })
  const missingTicket = ticketFromModel(viewModel.buildViewModel(missingSnapshot, ''), 'AA-3')
  const missingRoles = viewModel.buildTicketRoles(missingSnapshot, missingTicket)
  assert.equal(missingRoles.earlierTotal, null)
  for (const entry of missingRoles.entries) assert.equal(Boolean(entry.time), false)

  const negativeSnapshot = baseSnapshot({
    generatedAt: '2026-02-01T10:00:00Z',
    claims: [
      claim({
        issue: 'AA-4',
        stage: 'dev',
        startedAt: '2026-02-01T12:00:00Z',
        stageStartedAt: '2026-02-01T09:00:00Z',
        waitingSince: '2026-02-01T11:00:00Z',
        worker: { role: 'developer', live: true, model: null },
      }),
    ],
    recent: [
      { time: '2026-02-01T11:00:00Z', issue: 'AA-4', type: 'worker_start', stage: 'architect' },
      { time: '2026-02-01T10:00:00Z', issue: 'AA-4', type: 'worker_start', stage: 'spec' },
    ],
  })
  const negativeTicket = ticketFromModel(viewModel.buildViewModel(negativeSnapshot, ''), 'AA-4')
  const negativeRoles = viewModel.buildTicketRoles(negativeSnapshot, negativeTicket)
  assert.equal(negativeRoles.earlierTotal, null)
  for (const entry of negativeRoles.entries) assert.equal(Boolean(entry.time), false)
})

test('details show roles, estimated times, notes and escaped titles', async () => {
  const hostile = '<img src=x onerror=alert(1)><b>bold</b>'
  const snapshot = baseSnapshot({
    generatedAt: '2026-02-01T12:00:00Z',
    claims: [
      claim({
        issue: 'AA-1',
        title: hostile,
        stage: 'dev',
        startedAt: '2026-02-01T10:40:00Z',
        stageStartedAt: '2026-02-01T11:24:00Z',
        waitingSince: null,
        workspace: { name: 'aa-work', branch: 'factory/AA-1' },
      }),
    ],
    recent: [
      { time: '2026-02-01T11:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'spec' },
      { time: '2026-02-01T10:40:00Z', issue: 'AA-1', type: 'worker_start', stage: 'architect' },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  const title = elements(details).find((node) => hasClass(node, 'details-title'))
  assert.ok(title)
  assert.equal(title.textContent, hostile)
  assert.equal(title.childNodes.length, 1)
  assert.equal(title.childNodes[0].nodeType, 3)
  assert.equal(elements(details).some((node) => node.tagName === 'IMG' || node.tagName === 'B'), false)
  const roleItems = elements(details)
    .filter((node) => hasClass(node, 'role-entry'))
    .map((item) => ({
      label: elements(item).find((node) => hasClass(node, 'role-label')).textContent,
      time: elements(item).find((node) => hasClass(node, 'role-time'))?.textContent,
      current: hasClass(item, 'role-entry-current'),
    }))
  assert.deepEqual(roleItems, [
    { label: 'Architect', time: 'estimated 20 m', current: false },
    { label: 'Spec Validator', time: 'estimated 24 m', current: false },
    { label: 'Developer is working on it', time: '36 m so far', current: true },
  ])
  assert.match(details.textContent, /Earlier steps: estimated 44 m/)
  assert.match(details.textContent, /Each role is listed once\. Repeated rounds are not shown\./)
  assert.match(details.textContent, /Workspace aa-work/)
  assert.match(details.textContent, /Branch factory\/AA-1/)
})

test('details links allow https Linear and configured forge hosts and show other links as text', async () => {
  const sshGitlab = baseSnapshot({
    repositories: [
      {
        name: 'Alpha Repo',
        slug: 'alpha',
        forge: 'github',
        url: 'https://github.com/example-org/alpha',
        mergeMode: 'onApproval',
      },
      {
        name: 'Self Hosted',
        slug: 'beta',
        forge: 'gitlab',
        url: 'https://gitlab.example.com/example-org/beta',
        mergeMode: 'auto',
      },
    ],
    claims: [
      claim({
        issue: 'AA-1',
        repository: 'beta',
        needsOwner: true,
        ownerAction: 'Merge the invented change',
        pr: {
          number: 7,
          url: 'https://gitlab.example.com/example-org/beta/-/merge_requests/7',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
  })
  const allowed = await startPanel({ payload: okPayload(sshGitlab), surface: 'panel' })
  titleButtonIn(allowed.dom.content, 'AA-1').click()
  const details = detailsIn(allowed.dom.content)
  const openTicket = elements(details).find(
    (node) => node.tagName === 'BUTTON' && node.textContent === 'Open ticket',
  )
  assert.ok(openTicket)
  const openPr = elements(details).find(
    (node) => node.tagName === 'BUTTON' && node.textContent === 'Open pull request #7',
  )
  assert.ok(openPr)
  openTicket.click()
  openPr.click()
  assert.deepEqual(
    allowed.hostCalls.map((call) => [call.name, call.args.url]),
    [
      ['shell.openExternal', 'https://linear.app/example/issue/AA-1'],
      [
        'shell.openExternal',
        'https://gitlab.example.com/example-org/beta/-/merge_requests/7',
      ],
    ],
  )

  const unsafeCases = [
    {
      issueUrl: 'http://linear.app/example/issue/AA-1',
      prUrl: 'javascript:alert(1)',
    },
    {
      issueUrl: 'https://unknown.example/issue/AA-1',
      prUrl: 'https://unknown.example/pull/2',
    },
    {
      issueUrl: 'https://user:pass@linear.app/example/issue/AA-1',
      prUrl: 'https://user:pass@github.com/example-org/alpha/pull/3',
    },
    {
      issueUrl: 'https://linear.app:8443/example/issue/AA-1',
      prUrl: 'https://gitlab.example.com.example-org.example/pull/4',
    },
  ]
  for (const [index, unsafe] of unsafeCases.entries()) {
    const snapshot = baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          issueUrl: unsafe.issueUrl,
          pr: { number: index + 1, url: unsafe.prUrl, state: 'open', checks: 'passing' },
        }),
      ],
    })
    const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    const detail = detailsIn(panel.dom.content)
    const linkRow = elements(detail).find((node) => hasClass(node, 'detail-links'))
    assert.ok(linkRow)
    assert.equal(elements(linkRow).some((node) => node.tagName === 'BUTTON'), false)
    assert.ok(plainTextIn(linkRow, 'Open ticket'))
    assert.ok(plainTextIn(linkRow, 'Open pull request #' + (index + 1)))
    assert.equal(panel.hostCalls.length, 0)
  }

  const pullFallback = await startPanel({
    payload: okPayload(sshGitlab),
    surface: 'panel',
  })
  cardByKey(pullFallback.dom.content, 'AA-1')
  const listPr = elements(cardByKey(pullFallback.dom.content, 'AA-1')).find(
    (node) => node.tagName === 'BUTTON' && node.textContent === 'PR #7',
  )
  assert.ok(listPr)
  const noNumberSnapshot = baseSnapshot({
    repositories: sshGitlab.repositories,
    claims: [
      claim({
        issue: 'AA-2',
        repository: 'beta',
        pr: {
          number: null,
          url: 'https://gitlab.example.com/example-org/beta/-/merge_requests/9',
          state: 'open',
          checks: 'pending',
        },
      }),
    ],
  })
  const noNumber = await startPanel({ payload: okPayload(noNumberSnapshot), surface: 'panel' })
  const fallbackButton = buttonByText(cardByKey(noNumber.dom.content, 'AA-2'), 'Pull request')
  assert.ok(fallbackButton)
  const unknownHost = await startPanel({
    payload: okPayload(
      baseSnapshot({
        claims: [
          claim({
            issue: 'AA-3',
            pr: {
              number: null,
              url: 'https://unknown.example/pull/10',
              state: 'open',
              checks: 'pending',
            },
          }),
        ],
      }),
    ),
    surface: 'panel',
  })
  const card = cardByKey(unknownHost.dom.content, 'AA-3')
  assert.equal(buttonByText(card, 'Pull request'), undefined)
  assert.ok(plainTextIn(card, 'Pull request'))
})

test('side panel wide tab button is hidden in the wide tab and shows each refusal message', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1' })] })
  const messages = {
    refused: 'Orca did not open the wide tab. Show a workspace in Orca, then try again.',
    'missing-command': "The wide tab could not open because Orca's command was not found.",
    'timed-out': 'Orca did not answer in time. Try again.',
  }
  for (const [state, expected] of Object.entries(messages)) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      surface: 'panel',
      tabResponse: { state },
    })
    const button = buttonByText(panel.dom.content, 'Open the wide tab')
    assert.ok(button)
    button.click()
    await flush()
    assert.equal(panel.tabRequests.length, 1)
    assert.equal(panel.tabRequests[0].method, 'tab.open')
    assert.equal(panel.tabRequests[0].args, null)
    const status = elements(panel.dom.content).find(
      (node) => node.getAttribute('role') === 'status' && hasClass(node, 'wide-tab-message'),
    )
    assert.ok(status)
    assert.equal(status.textContent, expected)
    assert.equal(status.getAttribute('data-state'), 'error')
    assert.equal(buttonByText(panel.dom.content, 'Open the wide tab').disabled, false)
  }

  const rejected = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    tabError: true,
  })
  buttonByText(rejected.dom.content, 'Open the wide tab').click()
  await flush()
  const rejectedStatus = elements(rejected.dom.content).find(
    (node) => node.getAttribute('role') === 'status' && hasClass(node, 'wide-tab-message'),
  )
  assert.equal(rejectedStatus.textContent, messages.refused)

  const opened = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    tabResponse: { state: 'opened' },
  })
  buttonByText(opened.dom.content, 'Open the wide tab').click()
  await flush()
  const openedStatus = elements(opened.dom.content).find(
    (node) => node.getAttribute('role') === 'status' && hasClass(node, 'wide-tab-message'),
  )
  assert.equal(openedStatus.textContent, 'Opened the wide tab.')
})

test('details keep native controls without approve, merge, retry or label buttons', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'An invented detail ticket',
        needsOwner: true,
        ownerAction: 'Look at the invented pull request',
        pr: {
          number: 7,
          url: 'https://github.com/example-org/alpha/pull/7',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  const controls = elements(panel.dom.document.body).filter((node) =>
    ['BUTTON', 'SELECT', 'INPUT', 'TEXTAREA', 'FORM', 'A'].includes(node.tagName),
  )
  assert.ok(controls.length > 0)
  for (const node of controls) {
    assert.ok(node.tagName === 'BUTTON' || node.tagName === 'SELECT')
    if (node.tagName === 'BUTTON') {
      assert.equal(node.type, 'button')
      assert.doesNotMatch(node.textContent, /\b(approve|merge|retry|label)\b/i)
    }
  }
})

test('freshnessFor picks the last update time from generatedAt, readAt or unknown and never a failed attempt time', () => {
  const now = Date.parse('2026-02-05T12:05:00Z')
  const snapshot = baseSnapshot({ generatedAt: '2026-02-05T12:00:00Z' })
  const fresh = freshnessKit.freshnessFor(okPayload(snapshot), now)
  assert.equal(fresh.lastUpdateIso, '2026-02-05T12:00:00Z')
  assert.equal(fresh.lastUpdateText, freshnessKit.lastUpdateText('2026-02-05T12:00:00Z', now))

  const readAtOnly = baseSnapshot({ generatedAt: null })
  const fallback = freshnessKit.freshnessFor(
    {
      state: 'ok',
      reason: null,
      readAt: '2026-02-05T12:04:00Z',
      snapshot: readAtOnly,
      lastGood: { snapshot: readAtOnly, readAt: '2026-02-05T12:04:00Z' },
    },
    now,
  )
  assert.equal(fallback.lastUpdateIso, '2026-02-05T12:04:00Z')
  assert.equal(fallback.lastUpdateText, freshnessKit.lastUpdateText('2026-02-05T12:04:00Z', now))

  const unknown = freshnessKit.freshnessFor(
    {
      state: 'ok',
      reason: null,
      readAt: null,
      snapshot: baseSnapshot({ generatedAt: null }),
      lastGood: null,
    },
    now,
  )
  assert.equal(unknown.lastUpdateIso, null)
  assert.equal(unknown.lastUpdateText, 'Last update time unknown')

  const failedWithSnapshot = freshnessKit.freshnessFor(
    {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-05T12:10:00Z',
      snapshot: null,
      lastGood: {
        snapshot: baseSnapshot({ generatedAt: '2026-02-05T11:58:00Z' }),
        readAt: '2026-02-05T12:11:00Z',
      },
    },
    now,
  )
  assert.equal(failedWithSnapshot.lastUpdateIso, '2026-02-05T11:58:00Z')
  assert.equal(
    failedWithSnapshot.lastUpdateText,
    freshnessKit.lastUpdateText('2026-02-05T11:58:00Z', now),
  )

  const failedReadAtFallback = freshnessKit.freshnessFor(
    {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-05T12:10:00Z',
      snapshot: null,
      lastGood: {
        snapshot: baseSnapshot({ generatedAt: null }),
        readAt: '2026-02-05T11:59:00Z',
      },
    },
    now,
  )
  assert.equal(failedReadAtFallback.lastUpdateIso, '2026-02-05T11:59:00Z')

  const failedUnknown = freshnessKit.freshnessFor(
    {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-05T12:10:00Z',
      snapshot: null,
      lastGood: {
        snapshot: baseSnapshot({ generatedAt: null }),
        readAt: null,
      },
    },
    now,
  )
  assert.equal(failedUnknown.lastUpdateIso, null)
  assert.equal(failedUnknown.lastUpdateText, 'Last update time unknown')
})

test('lastUpdateText and ageText show local time with age, a date when not today, just now for the future and no demo age', () => {
  const age = freshnessKit.ageText
  assert.equal(age(0), 'just now')
  assert.equal(age(30000), 'just now')
  assert.equal(age(-5000), 'just now')
  assert.equal(age(60000), '1 min ago')
  assert.equal(age(2 * 60000), '2 min ago')
  assert.equal(age(60 * 60000), '1 h ago')
  assert.equal(age(90 * 60000), '1 h 30 min ago')
  assert.equal(age(24 * 60 * 60000), '1 day ago')
  assert.equal(age(3 * 24 * 60 * 60000), '3 days ago')

  const sameIso = new Date(2026, 1, 1, 20, 35, 0).toISOString()
  const sameNow = new Date(2026, 1, 1, 20, 37, 0).getTime()
  assert.equal(freshnessKit.lastUpdateText(sameIso, sameNow), 'Last updated 8:35 PM (2 min ago)')

  const earlierIso = new Date(2026, 0, 15, 10, 0, 0).toISOString()
  const laterNow = new Date(2026, 1, 1, 12, 0, 0).getTime()
  assert.equal(
    freshnessKit.lastUpdateText(earlierIso, laterNow),
    'Last updated Jan 15, 10:00 AM (17 days ago)',
  )
  assert.equal(
    freshnessKit.lastUpdateText(earlierIso, laterNow, { demo: true }),
    'Last updated Jan 15, 10:00 AM',
  )

  const futureIso = new Date(sameNow + 5 * 60000).toISOString()
  assert.equal(freshnessKit.lastUpdateText(futureIso, sameNow), 'Last updated 8:42 PM (just now)')
  assert.equal(freshnessKit.lastUpdateText(null, sameNow), 'Last update time unknown')
  assert.equal(freshnessKit.lastUpdateText('not-a-date', sameNow), 'Last update time unknown')
})

test('freshness marks stale for failed reads, old or unknown times and an unreachable worker; demo mode skips only age', () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const freshSnapshot = baseSnapshot({ generatedAt: '2026-02-01T12:00:00Z' })
  const fresh = freshnessKit.freshnessFor(okPayload(freshSnapshot), now)
  assert.deepEqual(
    {
      stale: fresh.stale,
      reason: fresh.staleReason,
      text: fresh.statusText,
      tone: fresh.statusTone,
    },
    { stale: false, reason: null, text: 'Factory status is current.', tone: 'ok' },
  )

  const boundary = freshnessKit.freshnessFor(
    okPayload(baseSnapshot({ generatedAt: '2026-02-01T11:50:00Z' })),
    now,
  )
  assert.equal(boundary.stale, false)
  const age = freshnessKit.freshnessFor(
    okPayload(baseSnapshot({ generatedAt: '2026-02-01T11:49:59Z' })),
    now,
  )
  assert.equal(age.stale, true)
  assert.equal(age.staleReason, 'This data is more than 10 minutes old.')
  assert.equal(age.statusText, 'Out of date')
  assert.equal(age.statusTone, 'warning')

  const unknown = freshnessKit.freshnessFor(
    {
      state: 'ok',
      reason: null,
      readAt: null,
      snapshot: baseSnapshot({ generatedAt: null }),
      lastGood: null,
    },
    now,
  )
  assert.equal(unknown.stale, true)
  assert.equal(unknown.staleReason, 'The last update time is unknown.')

  const failed = freshnessKit.freshnessFor(
    {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: { snapshot: freshSnapshot, readAt: '2026-02-01T12:00:00Z' },
    },
    now,
  )
  assert.equal(failed.stale, true)
  assert.equal(failed.staleReason, 'The factory status read timed out.')
  assert.equal(failed.statusText, 'Out of date')
  assert.equal(failed.statusTone, 'warning')

  const unreachable = freshnessKit.freshnessFor(
    {
      state: 'unreachable',
      lastGood: { snapshot: freshSnapshot, readAt: '2026-02-01T12:00:00Z' },
    },
    now,
    { unreachable: true },
  )
  assert.equal(unreachable.stale, true)
  assert.equal(unreachable.staleReason, 'Cannot reach the plugin worker.')
  assert.equal(unreachable.statusText, 'Out of date')
  assert.equal(unreachable.statusTone, 'warning')

  const demoOld = freshnessKit.freshnessFor(
    okPayload(baseSnapshot({ generatedAt: '2026-01-15T10:00:00Z' })),
    now,
    { demo: true },
  )
  assert.equal(demoOld.stale, false)
  const demoFailed = freshnessKit.freshnessFor(
    {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: { snapshot: freshSnapshot, readAt: '2026-02-01T12:00:00Z' },
    },
    now,
    { demo: true },
  )
  assert.equal(demoFailed.stale, true)
})

test('an unknown last update time is stale with truthful wording and never claims the data is over 10 minutes old', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = baseSnapshot({
    generatedAt: null,
    claims: [claim({ issue: 'AA-1', title: 'Undated ticket' })],
  })
  const payload = {
    state: 'ok',
    reason: null,
    readAt: null,
    snapshot,
    lastGood: null,
  }
  const freshness = freshnessKit.freshnessFor(payload, now)
  assert.equal(freshness.stale, true)
  assert.equal(freshness.lastUpdateText, 'Last update time unknown')
  assert.equal(freshness.staleReason, 'The last update time is unknown.')
  assert.doesNotMatch(freshness.staleReason, /more than 10 minutes/)
  assert.equal(freshness.signWord, 'Out of date')
  assert.equal(freshness.signText, 'Out of date, last update time unknown')
  const panel = await startPanel({ payload, now })
  assert.equal(panel.dom.statusLine.textContent, 'Out of date, last update time unknown')
  assert.match(
    panel.dom.notices.textContent,
    /Out of date\. The last update time is unknown\./,
  )
  assert.doesNotMatch(panel.dom.notices.textContent, /more than 10 minutes/)
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
})

test('the panel stale window matches STALE_AFTER_MS in the worker status bar and ticks every 30 seconds', () => {
  assert.equal(freshnessKit.STALE_AFTER_MS, STALE_AFTER_MS)
  assert.equal(freshnessKit.STALE_AFTER_MS, 600000)
  assert.equal(freshnessKit.AGE_TICK_MS, 30000)
})

test('failed sources are named by label, not-requested sources are never reported, and raw messages never reach the page', async () => {
  assert.deepEqual(Object.keys(freshnessKit.SOURCE_LABELS).sort(), [
    'factory-files',
    'forge',
    'linear',
    'orca',
    'orca-questions',
  ])
  assert.equal(freshnessKit.SOURCE_LABELS['factory-files'], 'Factory files')
  assert.equal(freshnessKit.SOURCE_LABELS.orca, 'Orca')
  assert.equal(freshnessKit.SOURCE_LABELS['orca-questions'], 'Orca questions')
  assert.equal(freshnessKit.SOURCE_LABELS.linear, 'Linear')
  assert.equal(freshnessKit.SOURCE_LABELS.forge, 'GitHub or GitLab')

  const all = freshnessKit.failedSourceLabels([
    { name: 'factory-files', state: 'failed', message: 'RAW_FACTORY' },
    { name: 'orca', state: 'failed', message: 'RAW_ORCA' },
    { name: 'linear', state: 'not-requested', message: 'RAW_LINEAR' },
    { name: 'forge', state: 'not-requested', message: 'RAW_FORGE' },
    { name: 'mystery', state: 'failed', message: 'RAW_MYSTERY' },
  ])
  assert.deepEqual(all, { labels: ['Factory files', 'Orca', 'Unknown source'], missing: false })
  assert.deepEqual(
    freshnessKit.failedSourceLabels([
      { name: 'linear', state: 'failed' },
      { name: 'forge', state: 'failed' },
    ]).labels,
    ['Linear', 'GitHub or GitLab'],
  )
  assert.deepEqual(
    freshnessKit.failedSourceLabels([
      { name: 'linear', state: 'not-requested' },
      { name: 'forge', state: 'not-requested' },
    ]),
    { labels: [], missing: false },
  )
  assert.deepEqual(freshnessKit.failedSourceLabels(null), { labels: [], missing: true })

  const now = Date.parse('2026-02-01T12:00:00Z')
  const failedSnapshot = baseSnapshot({
    sources: [
      {
        name: 'factory-files',
        state: 'failed',
        readAt: '2026-02-01T12:00:00Z',
        message: 'RAW_FACTORY_MESSAGE',
      },
      { name: 'orca', state: 'failed', readAt: '2026-02-01T12:00:00Z', message: 'RAW_ORCA_MESSAGE' },
      { name: 'linear', state: 'not-requested', readAt: null, message: 'remote not requested' },
      { name: 'forge', state: 'not-requested', readAt: null, message: 'remote not requested' },
    ],
  })
  const failedFreshness = freshnessKit.freshnessFor(okPayload(failedSnapshot), now)
  assert.deepEqual(failedFreshness.failedSources, ['Factory files', 'Orca'])
  assert.equal(failedFreshness.sourcesMissing, false)
  assert.equal(failedFreshness.stale, false)
  assert.equal(failedFreshness.statusText, 'Factory status is incomplete.')
  assert.equal(failedFreshness.statusTone, 'warning')
  assert.equal(failedFreshness.signWord, 'Incomplete')
  assert.equal(failedFreshness.signText, 'Incomplete, updated just now')

  const missingFreshness = freshnessKit.freshnessFor(
    okPayload(baseSnapshot({ sources: null })),
    now,
  )
  assert.equal(missingFreshness.sourcesMissing, true)
  assert.deepEqual(missingFreshness.failedSources, [])
  assert.equal(missingFreshness.statusText, 'Factory status is incomplete.')
  assert.equal(missingFreshness.signWord, 'Incomplete')

  const panel = await startPanel({ payload: okPayload(failedSnapshot), now })
  assert.equal(panel.dom.statusLine.textContent, 'Incomplete, updated just now')
  assert.equal(panel.dom.statusLine.getAttribute('data-state'), 'warning')
  assert.notEqual(panel.dom.statusLine.getAttribute('data-state'), 'ok')
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), false)
  assert.match(panel.dom.content.textContent, /Could not read: Factory files, Orca\./)
  assert.doesNotMatch(panel.dom.document.body.textContent, /RAW_|remote not requested/)
  assert.doesNotMatch(panel.dom.document.body.textContent, /Some data is unavailable\./)

  const missingPanel = await startPanel({
    payload: okPayload(baseSnapshot({ sources: null })),
    now,
  })
  assert.equal(missingPanel.dom.statusLine.textContent, 'Incomplete, updated just now')
  assert.match(missingPanel.dom.content.textContent, /Source information is missing\./)

  const notRequested = baseSnapshot({
    sources: [
      { name: 'factory-files', state: 'ok', readAt: '2026-02-01T12:00:00Z', message: null },
      { name: 'orca', state: 'ok', readAt: '2026-02-01T12:00:00Z', message: null },
      { name: 'linear', state: 'not-requested', readAt: null, message: 'remote not requested' },
      { name: 'forge', state: 'not-requested', readAt: null, message: 'remote not requested' },
    ],
  })
  const cleanPanel = await startPanel({ payload: okPayload(notRequested), now })
  assert.equal(cleanPanel.dom.statusLine.textContent, 'Live, updated just now')
  assert.equal(cleanPanel.dom.statusLine.getAttribute('data-state'), 'ok')
  assert.doesNotMatch(cleanPanel.dom.document.body.textContent, /Could not read:|Some data is unavailable\./)
  assert.equal(elements(cleanPanel.dom.content).some((node) => hasClass(node, 'footer')), false)
})

test('stale data is marked at once, mutes the line and list, drops the active step, hides so far times and keeps links working', async () => {
  const now = Date.parse('2026-02-01T12:05:00Z')
  const snapshot = baseSnapshot({
    generatedAt: '2026-02-01T12:00:00Z',
    claims: [
      claim({
        issue: 'AA-1',
        title: 'Stale working ticket',
        startedAt: '2026-02-01T10:00:00Z',
        stageStartedAt: '2026-02-01T11:00:00Z',
        waitingSince: null,
        worker: { role: 'developer', live: true, model: null },
      }),
    ],
  })
  const panel = await startPanel({
    payload: {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
    },
    now,
  })
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
  assert.equal(panel.dom.statusLine.textContent, 'Out of date, updated 5 minutes ago')
  assert.equal(panel.dom.statusLine.getAttribute('data-state'), 'warning')
  assert.notEqual(panel.dom.statusLine.getAttribute('data-state'), 'ok')
  const staleNotice = elements(panel.dom.notices).find((node) => hasClass(node, 'notice-stale'))
  assert.ok(staleNotice)
  assert.match(
    staleNotice.textContent,
    /Out of date\. The factory status read timed out\. Showing data from /,
  )
  const capacity = capacityNode(panel.dom.content)
  assert.ok(capacity)
  assert.equal(hasClass(capacity, 'muted'), true)
  const list = elements(panel.dom.content).find(
    (node) => node.tagName === 'UL' && hasClass(node, 'tickets'),
  )
  assert.ok(list)
  assert.equal(hasClass(list, 'muted'), true)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'step-active')), false)
  assert.doesNotMatch(panel.dom.content.textContent, /Last good read at|Generated at/)

  const link = elements(panel.dom.content).find(
    (node) => node.tagName === 'BUTTON' && node.textContent === 'AA-1',
  )
  assert.ok(link)
  link.click()
  assert.deepEqual(
    panel.hostCalls.map((call) => [call.name, call.args.url]),
    [['shell.openExternal', 'https://linear.app/example/issue/AA-1']],
  )

  const title = titleButtonIn(panel.dom.content, 'AA-1')
  assert.ok(title)
  title.click()
  const soFar = elements(panel.dom.content).find(
    (node) => node.getAttribute('data-kind') === 'so-far',
  )
  assert.ok(soFar)
  assert.match(soFar.textContent, /so far$/)
  assert.ok(backButtonIn(panel.dom.content))
  assert.equal(panel.dom.statusLine.textContent, 'Out of date, updated 5 minutes ago')
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
})

test('sticky header, warning status, stale data styles and no opacity dimming are present', () => {
  const headerBlock = tokenBlock(styleSource, 'header {')
  assert.match(headerBlock, /position:\s*sticky/)
  assert.match(headerBlock, /top:\s*0/)
  assert.match(headerBlock, /background:\s*var\(--sf-bg\)/)
  assert.match(headerBlock, /border-bottom:\s*1px solid var\(--sf-border\)/)
  assert.match(styleSource, /\.status\[data-state='warning'\]\s*\{[^}]*color:\s*var\(--sf-warn\)/s)
  assert.match(styleSource, /body\.stale-data\s+\.step-active\s*\{[^}]*border-color:\s*var\(--sf-border\)/s)
  assert.match(
    styleSource,
    /body\.stale-data\s+\[data-kind='so-far'\]\s*\{[^}]*display:\s*none/s,
  )
  assert.match(styleSource, /body\.stale-data\s+\.line/s)
  assert.match(styleSource, /body\.stale-data\s+\.tickets/s)
  assert.match(
    styleSource,
    /body\.stale-data\s+\.tickets\s+\.card\s*\{[^}]*border-style:\s*dashed[^}]*border-color:\s*var\(--sf-muted\)/s,
  )
  assert.match(
    styleSource,
    /body\.stale-data\s+\.tickets\s+\.card:hover,\s*body\.stale-data\s+\.tickets\s+\.card\.selected\s*\{[^}]*border-color:\s*var\(--sf-hover-text\)/s,
  )
  assert.match(
    styleSource,
    /body\.stale-data\s+\.line\s+\.step:hover\s+\.step-name[\s\S]*?color:\s*var\(--sf-hover-text\)/,
  )
  assert.match(styleSource, /\.owner-box\s+\.muted\s*\{[^}]*color:\s*var\(--sf-card-text\)/s)
  assert.match(styleSource, /\.card:hover\s+\.muted[\s\S]*?color:\s*var\(--sf-hover-text\)/)
  assert.doesNotMatch(styleSource, /opacity\s*:/)
})

test('the sticky header scroll offset tracks the measured header height, including a wrapped status line', async () => {
  assert.match(styleSource, /html\s*\{[^}]*scroll-padding-top:\s*var\(--sf-header-height/s)
  const panel = await startPanel({
    payload: okPayload(baseSnapshot({ claims: [claim({ issue: 'AA-1' })] })),
    headerHeight: 56,
  })
  const documentElement = panel.dom.document.documentElement
  assert.equal(documentElement.style.getPropertyValue('--sf-header-height'), '64px')
  assert.equal(panel.resizeObservers.length, 2)
  const headerObserver = panel.resizeObservers.find(
    (observer) => observer.observed[0] === panel.dom.header,
  )
  assert.ok(headerObserver)
  assert.equal(panel.resizeObservers[1].observed[0], panel.dom.content)
  panel.dom.header.offsetHeight = 92
  headerObserver.callback([])
  assert.equal(documentElement.style.getPropertyValue('--sf-header-height'), '100px')
  panel.dom.header.offsetHeight = 71.4
  panel.windowListeners.resize.forEach((listener) => listener({ type: 'resize' }))
  assert.equal(documentElement.style.getPropertyValue('--sf-header-height'), '80px')
})

test('notices respect the fixed order and the exclusions for not installed, old data, factory off and nothing active', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const offSnapshot = baseSnapshot({
    factory: { enabled: false, templateCommit: 'abc123def456' },
    claims: [claim({ issue: 'AA-1' })],
  })
  const offPanel = await startPanel({ payload: okPayload(offSnapshot), now })
  const offNotices = offPanel.dom.notices.children
  assert.equal(offNotices.length, 1)
  assert.equal(hasClass(offNotices[0], 'notice-off'), true)
  assert.match(offNotices[0].textContent, /Factory is off/)
  assert.match(offNotices[0].textContent, /It will not start new work\./)
  assert.match(offPanel.dom.content.textContent, /AA-1/)

  const offEmpty = await startPanel({
    payload: okPayload(
      baseSnapshot({
        factory: { enabled: false, templateCommit: 'abc123def456' },
        claims: [],
        ownerQueue: [],
      }),
    ),
    now,
  })
  const offEmptyNotices = offEmpty.dom.notices.children
  assert.equal(offEmptyNotices.length, 1)
  assert.equal(offEmptyNotices[0].textContent, 'Factory is off')

  const unknownPanel = await startPanel({
    payload: okPayload(
      baseSnapshot({
        factory: { enabled: null, templateCommit: 'abc123def456' },
        claims: [],
      }),
    ),
    now,
  })
  assert.match(unknownPanel.dom.notices.textContent, /Cannot tell whether the factory is on\./)
  assert.doesNotMatch(unknownPanel.dom.notices.textContent, /Factory is off|Nothing active/)

  const staleOff = await startPanel({
    payload: {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: {
        snapshot: baseSnapshot({
          factory: { enabled: false, templateCommit: 'abc123def456' },
          claims: [],
        }),
        readAt: '2026-02-01T12:00:00Z',
      },
    },
    now,
  })
  const staleOffNotices = staleOff.dom.notices.children
  assert.equal(staleOffNotices.length, 2)
  assert.equal(hasClass(staleOffNotices[0], 'notice-stale'), true)
  assert.equal(hasClass(staleOffNotices[1], 'notice-off'), true)
  assert.match(staleOffNotices[1].textContent, /The factory was off at the last update\./)
  assert.doesNotMatch(staleOff.dom.notices.textContent, /Nothing active/)

  const notInstalledWithGood = await startPanel({
    payload: {
      state: 'missing-command',
      reason: 'spawn-failed',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: {
        snapshot: baseSnapshot({ claims: [claim({ issue: 'AA-1' })] }),
        readAt: '2026-02-01T12:00:00Z',
      },
    },
    now,
  })
  const notInstalledNotices = notInstalledWithGood.dom.notices.children
  assert.equal(notInstalledNotices.length, 1)
  assert.equal(hasClass(notInstalledNotices[0], 'notice-stale'), true)
  assert.match(
    notInstalledNotices[0].textContent,
    /Out of date\. The factory's status command was not found\. Showing data from /,
  )
  assert.equal(
    elements(notInstalledWithGood.dom.content).some(
      (node) => hasClass(node, 'capacity') && hasClass(node, 'muted'),
    ),
    true,
  )
  assert.match(notInstalledWithGood.dom.content.textContent, /AA-1/)

  const staleIdle = await startPanel({
    payload: {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: {
        snapshot: baseSnapshot({ claims: [] }),
        readAt: '2026-02-01T12:00:00Z',
      },
    },
    now,
  })
  assert.doesNotMatch(staleIdle.dom.notices.textContent, /Nothing active/)
})

test('not installed with no snapshot shows a dashed empty box with two lines and no factory line', async () => {
  const now = Date.parse('2026-02-01T12:10:00Z')
  const panel = await startPanel({
    payload: {
      state: 'missing-command',
      reason: 'spawn-failed',
      readAt: '2026-02-01T12:10:00Z',
      snapshot: null,
      lastGood: null,
    },
    now,
  })
  assert.equal(panel.dom.statusLine.textContent, "The factory's status command was not found.")
  const boxes = elements(panel.dom.notices).filter((node) =>
    hasClass(node, 'notice-not-installed'),
  )
  assert.equal(boxes.length, 1)
  const lines = boxes[0].children.map((node) => node.textContent)
  assert.deepEqual(lines, [
    'Factory not installed',
    'Its status command was not found. The factory may be missing or too old for this dashboard.',
  ])
  assert.equal(capacityNode(panel.dom.content), undefined)
  assert.equal(cardsIn(panel.dom.content).length, 0)
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), false)
  assert.match(styleSource, /\.notice-not-installed\s*\{[^}]*border:\s*1px dashed var\(--sf-border\)/s)
})

test('nothing active is neutral, needs readable lists, ignores done work, counts the owner queue and respects the filter', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const idle = await startPanel({
    payload: okPayload(baseSnapshot({ claims: [], ownerQueue: [] })),
    now,
  })
  const idleNotices = idle.dom.notices.children
  assert.equal(idleNotices.length, 1)
  assert.equal(hasClass(idleNotices[0], 'notice-neutral'), true)
  assert.match(idleNotices[0].textContent, /Nothing active/)
  assert.match(idleNotices[0].textContent, /The factory is on and has no work in progress\./)
  assert.equal(hasClass(idle.dom.document.body, 'stale-data'), false)
  assert.equal(idle.dom.statusLine.textContent, 'Live, updated just now')

  const doneOnly = baseSnapshot({
    claims: [
      claim({
        issue: 'D-1',
        status: 'done',
        stage: 'done',
        worker: { role: null, live: false, model: null },
      }),
      claim({
        issue: 'R-1',
        stage: 'released',
        status: null,
        worker: { role: null, live: false, model: null },
      }),
    ],
    ownerQueue: [],
  })
  const donePanel = await startPanel({ payload: okPayload(doneOnly), now })
  assert.match(donePanel.dom.notices.textContent, /Nothing active/)
  assert.doesNotMatch(donePanel.dom.notices.textContent, /Nothing active in this project/)

  const nullClaims = await startPanel({
    payload: okPayload(baseSnapshot({ claims: null, ownerQueue: [] })),
    now,
  })
  assert.match(nullClaims.dom.content.textContent, /Tickets unavailable/)
  assert.doesNotMatch(nullClaims.dom.notices.textContent, /Nothing active/)
  assert.equal(nullClaims.dom.statusLine.textContent, 'Incomplete, updated just now')

  const queueOnly = await startPanel({
    payload: okPayload(
      baseSnapshot({
        claims: [],
        ownerQueue: [
          {
            type: 'decision',
            issue: 'QQ-1',
            title: 'Queue item',
            since: '2026-02-01T11:00:00Z',
            url: 'https://linear.app/example/issue/QQ-1',
          },
        ],
      }),
    ),
    now,
  })
  assert.doesNotMatch(queueOnly.dom.notices.textContent, /Nothing active/)
  assert.ok(cardByKey(queueOnly.dom.content, 'QQ-1'))

  const active = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', repository: 'alpha', status: 'working', stage: 'dev' }),
      claim({ issue: 'BB-1', repository: 'beta', status: 'working', stage: 'dev' }),
    ],
    ownerQueue: [],
  })
  const model = viewModel.buildViewModel(active, 'alpha')
  assert.equal(model.activeBeforeFilter, 2)
  assert.equal(model.activeAfterFilter, 1)
  for (const activeClaim of [
    claim({ status: 'waiting-reviews', stage: 'review' }),
    claim({ status: 'stuck', stage: 'qa' }),
    claim({ status: 'needs-you-decision', stage: 'awaiting-approval', needsOwner: true }),
  ]) {
    const single = viewModel.buildViewModel(
      baseSnapshot({ claims: [activeClaim], ownerQueue: [] }),
      '',
    )
    assert.equal(single.activeBeforeFilter, 1)
    assert.equal(single.activeAfterFilter, 1)
  }

  const onlyAlphaActive = baseSnapshot({
    claims: [claim({ issue: 'AA-1', repository: 'alpha', status: 'working', stage: 'dev' })],
    ownerQueue: [],
  })
  const hidden = await startPanel({ payload: okPayload(onlyAlphaActive), now })
  hidden.dom.select.value = 'beta'
  hidden.dom.select.dispatchEvent('change')
  assert.match(hidden.dom.notices.textContent, /Nothing active in this project\./)
  assert.doesNotMatch(
    hidden.dom.notices.textContent,
    /The factory is on and has no work in progress\./,
  )
  hidden.dom.select.value = ''
  hidden.dom.select.dispatchEvent('change')
  assert.doesNotMatch(hidden.dom.notices.textContent, /Nothing active/)
})

test('a failed request to the worker keeps the last snapshot marked old and bare errors show only without a snapshot', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = baseSnapshot({
    claims: [claim({ issue: 'AA-1', title: 'Kept ticket' })],
  })
  const panel = await startPanel({
    payloads: [okPayload(snapshot), new Error('worker down')],
    now,
  })
  assert.match(panel.dom.content.textContent, /AA-1/)
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), false)
  assert.equal(panel.dom.statusLine.textContent, 'Live, updated just now')
  panel.dom.refresh.click()
  await flush()
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
  assert.equal(panel.dom.statusLine.textContent, 'Out of date, updated just now')
  assert.equal(panel.dom.statusLine.getAttribute('data-state'), 'warning')
  assert.match(
    panel.dom.notices.textContent,
    /Out of date\. Cannot reach the plugin worker\. Showing data from /,
  )
  assert.match(panel.dom.content.textContent, /AA-1/)
  assert.equal(
    elements(panel.dom.content).some(
      (node) => hasClass(node, 'capacity') && hasClass(node, 'muted'),
    ),
    true,
  )

  const bare = await startPanel({ payload: new Error('worker down'), now })
  assert.equal(bare.dom.statusLine.textContent, 'Cannot reach the plugin worker.')
  assert.match(bare.dom.content.textContent, /Cannot reach the plugin worker\./)
  assert.equal(capacityNode(bare.dom.content), undefined)
  assert.equal(hasClass(bare.dom.document.body, 'stale-data'), false)
})

test('a failed read with no lastGood keeps the snapshot already on screen marked old with the reason', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = baseSnapshot({
    generatedAt: '2026-02-01T11:58:00Z',
    claims: [claim({ issue: 'AA-1', title: 'Kept on screen' })],
  })
  const panel = await startPanel({
    payloads: [
      okPayload(snapshot),
      {
        state: 'timed-out',
        reason: 'timeout',
        readAt: '2026-02-01T12:05:00Z',
        snapshot: null,
        lastGood: null,
      },
    ],
    now,
  })
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), false)
  assert.match(panel.dom.content.textContent, /AA-1/)
  panel.dom.refresh.click()
  await flush()
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
  assert.equal(panel.dom.statusLine.textContent, 'Out of date, updated 2 minutes ago')
  assert.match(panel.dom.content.textContent, /Kept on screen/)
  assert.notEqual(panel.dom.content.textContent.trim(), 'The factory status read timed out.')
  assert.match(
    panel.dom.notices.textContent,
    /Out of date\. The factory status read timed out\. Showing data from /,
  )

  const notInstalled = await startPanel({
    payloads: [
      okPayload(snapshot),
      {
        state: 'missing-command',
        reason: 'missing',
        readAt: '2026-02-01T12:05:00Z',
        snapshot: null,
        lastGood: null,
      },
    ],
    now,
  })
  notInstalled.dom.refresh.click()
  await flush()
  assert.match(notInstalled.dom.content.textContent, /Kept on screen/)
  assert.equal(hasClass(notInstalled.dom.document.body, 'stale-data'), true)
  assert.match(
    notInstalled.dom.notices.textContent,
    /Out of date\. The factory's status command was not found\./,
  )
  assert.equal(
    elements(notInstalled.dom.notices).some((node) => hasClass(node, 'notice-not-installed')),
    false,
  )
})

test('first load shows only Reading factory status and a refresh keeps the old marking until the answer arrives', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const first = await startPanel({ payload: 'PENDING', now })
  assert.equal(first.dom.content.textContent, 'Reading factory status...')
  assert.equal(first.dom.content.children.length, 1)
  assert.equal(first.dom.statusLine.textContent, 'Reading factory status...')
  assert.equal(first.dom.notices.textContent, '')

  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1' })] })
  const panel = await startPanel({
    payloads: [
      {
        state: 'timed-out',
        reason: 'timeout',
        readAt: '2026-02-01T12:05:00Z',
        snapshot: null,
        lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
      },
      'PENDING',
    ],
    now,
  })
  assert.match(panel.dom.statusLine.textContent, /^Out of date, updated /)
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
  const headerBefore = panel.dom.statusLine.textContent
  const noticeBefore = panel.dom.notices.textContent
  panel.dom.refresh.click()
  await flush()
  assert.equal(panel.dom.refresh.disabled, true)
  assert.equal(panel.dom.statusLine.textContent, headerBefore)
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
  assert.equal(panel.dom.notices.textContent, noticeBefore)
  assert.doesNotMatch(panel.dom.content.textContent, /Reading factory status\.\.\./)
  assert.match(panel.dom.content.textContent, /AA-1/)
})

test('the age timer updates only the header, status, notices and stale marking while keeping content nodes and focus', async () => {
  let now = Date.parse('2026-02-01T12:00:00Z')
  const intervals = []
  const snapshot = baseSnapshot({
    generatedAt: '2026-02-01T12:00:00Z',
    claims: [
      claim({ issue: 'AA-1', title: 'Working ticket', status: 'working', stage: 'dev' }),
      claim({
        issue: 'D-1',
        title: 'Done ticket',
        status: 'done',
        stage: 'done',
        worker: { role: null, live: false, model: null },
      }),
    ],
  })
  const panel = await startPanel({
    payload: okPayload(snapshot),
    now: function () {
      return now
    },
    setInterval: function (fn, ms) {
      intervals.push({ fn, ms })
      return 1
    },
  })
  assert.equal(intervals.length, 1)
  assert.equal(intervals[0].ms, 30000)
  const doneDetails = elements(panel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
  )
  assert.ok(doneDetails)
  doneDetails.open = true
  const workingTitle = titleButtonIn(panel.dom.content, 'AA-1')
  assert.ok(workingTitle)
  workingTitle.focus()
  assert.equal(panel.dom.document.activeElement, workingTitle)
  const contentChildrenBefore = panel.dom.content.children.slice()
  assert.equal(panel.dom.statusLine.textContent, 'Live, updated just now')

  now += 11 * 60 * 1000
  intervals[0].fn()
  assert.equal(panel.dom.statusLine.textContent, 'Out of date, updated 11 minutes ago')
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
  assert.equal(panel.dom.statusLine.getAttribute('data-state'), 'warning')
  assert.match(
    panel.dom.notices.textContent,
    /Out of date\. This data is more than 10 minutes old\./,
  )
  const contentChildrenAfter = panel.dom.content.children
  assert.equal(contentChildrenAfter.length, contentChildrenBefore.length)
  contentChildrenBefore.forEach((node, index) => {
    assert.equal(contentChildrenAfter[index], node)
  })
  assert.equal(doneDetails.open, true)
  assert.equal(panel.dom.document.activeElement, workingTitle)
  assert.match(panel.dom.content.textContent, /AA-1/)
})

test('the role=status line is written only when its text or state changes across a timer tick', async () => {
  let now = Date.parse('2026-02-01T12:00:00Z')
  const intervals = []
  const panel = await startPanel({
    payload: okPayload(baseSnapshot({ claims: [claim({ issue: 'AA-1' })] })),
    now: function () {
      return now
    },
    setInterval: function (fn, ms) {
      intervals.push({ fn, ms })
      return 1
    },
  })
  assert.equal(panel.dom.statusLine.textContent, 'Live, updated just now')
  assert.equal(panel.dom.statusLine.getAttribute('data-state'), 'ok')
  const liveRegion = elements(panel.dom.statusLine).find(
    (node) => node.getAttribute('role') === 'status',
  )
  assert.ok(liveRegion)
  assert.equal(liveRegion.textContent, 'Live')
  assert.equal(panel.dom.statusAge.textContent, ', updated just now')
  assert.equal(panel.dom.statusAge.parentNode, panel.dom.statusLine)
  assert.doesNotMatch(liveRegion.textContent, /updated|minute|ago/)
  const descriptor = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(liveRegion),
    'textContent',
  )
  let writes = 0
  Object.defineProperty(liveRegion, 'textContent', {
    configurable: true,
    get: function () {
      return descriptor.get.call(this)
    },
    set: function (value) {
      writes += 1
      descriptor.set.call(this, value)
    },
  })
  now += 60 * 1000
  intervals[0].fn()
  assert.equal(writes, 0)
  assert.equal(liveRegion.textContent, 'Live')
  assert.equal(panel.dom.statusAge.textContent, ', updated 1 minute ago')
  assert.equal(panel.dom.statusLine.textContent, 'Live, updated 1 minute ago')
  now = Date.parse('2026-02-01T12:11:10Z')
  intervals[0].fn()
  assert.equal(writes, 1)
  assert.equal(liveRegion.textContent, 'Out of date')
  assert.equal(panel.dom.statusAge.textContent, ', updated 11 minutes ago')
  assert.equal(panel.dom.statusLine.textContent, 'Out of date, updated 11 minutes ago')
  assert.equal(panel.dom.statusLine.getAttribute('data-state'), 'warning')
  now = Date.parse('2026-02-01T12:11:40Z')
  intervals[0].fn()
  assert.equal(writes, 1)
  assert.equal(liveRegion.textContent, 'Out of date')
})

test('both side panel and wide tab show the same header, notices and stale marking', async () => {
  const now = Date.parse('2026-02-01T12:05:00Z')
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1' })] })
  const payload = {
    state: 'timed-out',
    reason: 'timeout',
    readAt: '2026-02-01T12:05:00Z',
    snapshot: null,
    lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
  }
  for (const surface of ['panel', 'editor']) {
    const panel = await startPanel({ payload, surface, now })
    assert.equal(panel.dom.statusLine.textContent, 'Out of date, updated 5 minutes ago')
    assert.equal(panel.dom.statusLine.getAttribute('data-state'), 'warning')
    assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
    assert.match(
      panel.dom.notices.textContent,
      /Out of date\. The factory status read timed out\. Showing data from /,
    )
    assert.match(panel.dom.content.textContent, /AA-1/)
    const capacity = capacityNode(panel.dom.content)
    assert.ok(capacity)
    assert.equal(hasClass(capacity, 'muted'), true)
    assert.equal(
      elements(panel.dom.content).some((node) => hasClass(node, 'wide-layout')),
      surface === 'editor',
    )
  }
})

test('demo variants show stale, source failed, off, not installed, nothing active and the default sample without the age rule', async () => {
  const stale = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=stale' },
  })
  assert.equal(stale.dom.demoBanner.hidden, false)
  assert.equal(stale.dom.refresh.disabled, true)
  assert.match(stale.dom.statusLine.textContent, /^Out of date, updated Jan 15, /)
  assert.equal(stale.dom.statusLine.getAttribute('data-state'), 'warning')
  assert.equal(hasClass(stale.dom.document.body, 'stale-data'), true)
  assert.match(stale.dom.notices.textContent, /The factory status read timed out\./)
  assert.match(stale.dom.notices.textContent, /Showing data from Jan 15, /)
  assert.doesNotMatch(stale.dom.statusLine.textContent, /ago/)
  assert.match(stale.dom.content.textContent, /ZZ-101/)

  const sourceFailed = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=source-failed' },
  })
  assert.match(sourceFailed.dom.statusLine.textContent, /^Incomplete, updated Jan 15, /)
  assert.equal(sourceFailed.dom.statusLine.getAttribute('data-state'), 'warning')
  assert.equal(hasClass(sourceFailed.dom.document.body, 'stale-data'), false)
  assert.match(sourceFailed.dom.content.textContent, /Could not read: Factory files, Orca\./)
  assert.doesNotMatch(sourceFailed.dom.document.body.textContent, /sample source failure/)
  assert.match(sourceFailed.dom.content.textContent, /ZZ-101/)

  const off = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=off' },
  })
  assert.match(off.dom.statusLine.textContent, /^Live, updated Jan 15, /)
  assert.equal(elements(off.dom.notices).some((node) => hasClass(node, 'notice-off')), true)
  assert.match(off.dom.notices.textContent, /Factory is off/)
  assert.match(off.dom.notices.textContent, /It will not start new work\./)
  assert.match(off.dom.content.textContent, /ZZ-101/)
  assert.equal(hasClass(off.dom.document.body, 'stale-data'), false)

  const notInstalled = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=not-installed' },
  })
  assert.equal(notInstalled.dom.statusLine.textContent, "The factory's status command was not found.")
  assert.equal(
    elements(notInstalled.dom.notices).some((node) =>
      hasClass(node, 'notice-not-installed'),
    ),
    true,
  )
  assert.match(notInstalled.dom.notices.textContent, /Factory not installed/)
  assert.match(
    notInstalled.dom.notices.textContent,
    /Its status command was not found\. The factory may be missing or too old for this dashboard\./,
  )
  assert.equal(capacityNode(notInstalled.dom.content), undefined)
  assert.equal(cardsIn(notInstalled.dom.content).length, 0)
  assert.equal(hasClass(notInstalled.dom.document.body, 'stale-data'), false)

  const nothingActive = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=nothing-active' },
  })
  assert.equal(
    elements(nothingActive.dom.notices).some((node) => hasClass(node, 'notice-neutral')),
    true,
  )
  assert.match(nothingActive.dom.notices.textContent, /Nothing active/)
  assert.match(
    nothingActive.dom.notices.textContent,
    /The factory is on and has no work in progress\./,
  )
  assert.doesNotMatch(nothingActive.dom.content.textContent, /ZZ-101/)
  assert.equal(hasClass(nothingActive.dom.document.body, 'stale-data'), false)

  const demo = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1' },
  })
  assert.match(demo.dom.statusLine.textContent, /^Live, updated Jan 15, /)
  assert.doesNotMatch(demo.dom.statusLine.textContent, /ago/)
  assert.equal(hasClass(demo.dom.document.body, 'stale-data'), false)
  assert.match(demo.dom.content.textContent, /ZZ-101/)

  const noTitle = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=no-title' },
  })
  assert.equal(noTitle.dom.demoBanner.hidden, false)
  assert.equal(noTitle.dom.content.textContent.includes('No title'), false)
  const noTitleClaimCard = cardByKey(noTitle.dom.content, 'ZZ-101')
  assert.ok(noTitleClaimCard)
  const noTitleClaim = elements(noTitleClaimCard).find((node) => hasClass(node, 'title'))
  assert.ok(noTitleClaim)
  assert.equal(noTitleClaim.textContent, 'ZZ-101')
  assert.equal(hasClass(noTitleClaim, 'muted'), true)
  const noTitleQueueCard = cardByKey(noTitle.dom.content, 'ZZ-111')
  assert.ok(noTitleQueueCard)
  const noTitleQueue = elements(noTitleQueueCard).find((node) => hasClass(node, 'title'))
  assert.ok(noTitleQueue)
  assert.equal(noTitleQueue.textContent, 'ZZ-111')
  assert.equal(hasClass(noTitleQueue, 'muted'), true)

  const wideStale = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&surface=editor&state=stale' },
  })
  assert.equal(
    elements(wideStale.dom.content).some((node) => hasClass(node, 'wide-layout')),
    true,
  )
  assert.equal(hasClass(wideStale.dom.document.body, 'stale-data'), true)
  assert.match(wideStale.dom.statusLine.textContent, /^Out of date, updated Jan 15, /)
})

test('demo parameters pick a theme, open a ticket and cap the panel width', async () => {
  const tokyo = await startPanel({
    noOrca: true,
    location: {
      protocol: 'https:',
      search: '?demo=1&theme=tokyo&open=ZZ-101&width=320',
    },
  })
  const tokyoHtml = tokyo.dom.document.documentElement
  assert.equal(tokyoHtml.getAttribute('data-demo-theme'), 'tokyo')
  assert.equal(hasClass(tokyoHtml, 'light'), true)
  assert.equal(hasClass(tokyoHtml, 'dark'), false)
  assert.equal(tokyo.dom.document.body.style.getPropertyValue('max-width'), '320px')
  assert.equal(tokyo.dom.document.body.style.getPropertyValue('width'), '320px')
  const details = detailsIn(tokyo.dom.content)
  assert.ok(details, 'open opens the named ticket details')
  assert.equal(details.getAttribute('data-ticket'), 'ZZ-101')
  assert.match(details.textContent, /Add a friendly welcome banner/)
  assert.ok(backButtonIn(tokyo.dom.content))

  const defaults = await startPanel({
    noOrca: true,
    location: { protocol: 'file:', search: '' },
  })
  const defaultsHtml = defaults.dom.document.documentElement
  assert.equal(defaultsHtml.getAttribute('data-demo-theme'), 'orca')
  assert.equal(hasClass(defaultsHtml, 'light'), true)
  assert.equal(defaults.dom.document.body.style.getPropertyValue('max-width'), '')
  assert.equal(defaults.dom.document.body.style.getPropertyValue('width'), '')

  const wide = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&surface=editor&width=1280' },
  })
  assert.equal(
    elements(wide.dom.content).some((node) => hasClass(node, 'wide-layout')),
    true,
  )
  assert.equal(wide.dom.document.body.style.getPropertyValue('max-width'), '1280px')
  assert.equal(wide.dom.document.body.style.getPropertyValue('width'), '1280px')

  const unknown = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&theme=unknown&open=ZZ-999&width=wide' },
  })
  assert.equal(unknown.dom.document.documentElement.getAttribute('data-demo-theme'), 'orca')
  assert.equal(unknown.dom.document.body.style.getPropertyValue('max-width'), '')
  assert.equal(unknown.dom.document.body.style.getPropertyValue('width'), '')
  assert.equal(detailsIn(unknown.dom.content), undefined, 'an unknown demo open key opens no ticket')
  assert.match(unknown.dom.content.textContent, /ZZ-101/)
})

test('demo theme tokens stay scoped under data-demo-theme for Orca and Tokyo Night', () => {
  const match = html.match(/<style id="demo-theme-tokens">([\s\S]*?)<\/style>/)
  assert.ok(match, 'demo theme token style block is present')
  const demoStyle = match[1]
  for (const selector of [
    "html[data-demo-theme='orca'].light",
    "html[data-demo-theme='orca'].dark",
    "html[data-demo-theme='tokyo'].light",
    "html[data-demo-theme='tokyo'].dark",
  ]) {
    assert.ok(demoStyle.includes(selector + ' {'), `${selector} token block exists`)
  }
  for (const token of [
    '--orca-background',
    '--orca-foreground',
    '--orca-card',
    '--orca-card-foreground',
    '--orca-muted-foreground',
    '--orca-accent',
    '--orca-accent-foreground',
    '--orca-primary',
    '--orca-primary-foreground',
    '--orca-destructive',
    '--orca-border',
    '--orca-ring',
    '--orca-radius',
    '--orca-font-sans',
    '--orca-font-mono',
  ]) {
    assert.ok(demoStyle.includes(token + ':'), `${token} is defined in the demo block`)
  }
  assert.doesNotMatch(extractStyle(), /--orca-[a-z-]+\s*:/)
  assert.doesNotMatch(demoStyle, /:root\s*\{/)
})

test('group headings have count badges and ticket rows carry the compact Orca structure', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        pr: {
          number: 7,
          url: 'https://github.com/example-org/alpha/pull/7',
          state: 'open',
          checks: 'passing',
        },
      }),
      claim({
        issue: 'AA-2',
        stage: 'done',
        status: 'done',
        worker: { role: null, live: false, model: null },
      }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const section = elements(panel.dom.content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'group'),
  )
  assert.ok(section)
  const headingRow = elements(section).find((node) => hasClass(node, 'group-heading-row'))
  assert.ok(headingRow)
  const heading = elements(headingRow).find((node) => node.tagName === 'H2')
  assert.equal(heading.textContent, 'Building')
  const badge = elements(headingRow).find((node) => hasClass(node, 'count-badge'))
  assert.ok(badge)
  assert.equal(badge.textContent, '1')

  const details = elements(panel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
  )
  assert.ok(details)
  const summary = elements(details).find((node) => node.tagName === 'SUMMARY')
  assert.equal(summary.textContent, 'Done 1')
  const summaryBadge = elements(summary).find((node) => hasClass(node, 'count-badge'))
  assert.ok(summaryBadge)
  assert.equal(summaryBadge.textContent, '1')
  const doneCard = cardByKey(details, 'AA-2')
  assert.ok(doneCard)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'board')), false)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'list-pane')), false)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'details-pane')), false)
  const card = cardByKey(panel.dom.content, 'AA-1')
  assert.ok(card)
  assert.equal(hasClass(card.children[0], 'title'), true)
  const metaRow = elements(card).find((node) => hasClass(node, 'card-meta-row'))
  assert.ok(metaRow)
  assert.equal(elements(metaRow).find((node) => hasClass(node, 'meta')).textContent, 'alpha')
  const roleLine = elements(metaRow).find((node) => hasClass(node, 'role-line'))
  assert.match(roleLine.textContent, /Developer/)
  const roleDot = elements(roleLine).find((node) => hasClass(node, 'role-dot'))
  assert.ok(roleDot)
  assert.equal(roleDot.getAttribute('aria-hidden'), 'true')
  assert.equal(elements(card).some((node) => hasClass(node, 'status-word')), false)
  const top = elements(card).find((node) => hasClass(node, 'card-top'))
  assert.ok(top)
  assert.equal(elements(top).some((node) => hasClass(node, 'title')), false)
  const keyLink = elements(top).find((node) => node.tagName === 'BUTTON' && node.textContent === 'AA-1')
  assert.ok(keyLink)
  assert.equal(keyLink.getAttribute('aria-label'), 'AA-1')
  assert.match(
    styleSource,
    /button\.link::after\s*\{[^}]*content:\s*"\\2197"/s,
  )
  assert.ok(
    elements(top).some((node) => node.tagName === 'BUTTON' && node.textContent === 'PR #7'),
  )
  assert.doesNotMatch(card.textContent, /Developer is working on it.*Developer is working on it/)

  const restingTitle = titleButtonIn(panel.dom.content, 'AA-1')
  assert.equal(restingTitle.getAttribute('aria-current'), null)
  restingTitle.click()
  const panelDetails = detailsIn(panel.dom.content)
  assert.ok(panelDetails)
  assert.match(panelDetails.textContent, /An invented ticket/)
  backButtonIn(panel.dom.content).click()
  assert.ok(cardByKey(panel.dom.content, 'AA-1'))

  const cardBlock = tokenBlock(styleSource, '.card {')
  assert.match(cardBlock, /padding:\s*6px\s+8px/)
  assert.match(cardBlock, /border:\s*1px solid var\(--sf-border\)/)
  assert.match(cardBlock, /border-radius:\s*var\(--sf-radius\)/)
  assert.match(cardBlock, /background:\s*var\(--sf-card\)/)
  assert.match(cardBlock, /color:\s*var\(--sf-card-text\)/)
  const hoverSelectedBlock = styleSource.match(
    /\.card:hover,\s*\.card\.selected\s*\{([^}]*)\}/s,
  )
  assert.ok(hoverSelectedBlock, 'hover and selected card rule is present')
  assert.match(hoverSelectedBlock[1], /background:\s*var\(--sf-hover\)/)
  assert.match(hoverSelectedBlock[1], /color:\s*var\(--sf-hover-text\)/)
  assert.match(hoverSelectedBlock[1], /border-color:\s*var\(--sf-hover-text\)/)
  const selectedMatch = styleSource
    .slice(hoverSelectedBlock.index + hoverSelectedBlock[0].length)
    .match(/\.card\.selected\s*\{([^}]*)\}/s)
  assert.ok(selectedMatch, 'selected card rule is present')
  assert.match(selectedMatch[1], /border-color:\s*var\(--sf-hover-text\)/)
  assert.match(selectedMatch[1], /box-shadow:\s*inset\s+\d+px\s+0\s+0\s+0\s+var\(--sf-hover-text\)/)
  const needsYouHover = styleSource.match(
    /\.card\.card-needs-you:hover,\s*\.card\.card-needs-you\.selected\s*\{([^}]*)\}/s,
  )
  assert.ok(needsYouHover, 'needs you cards restore the hover and selected border')
  assert.match(needsYouHover[1], /border-color:\s*var\(--sf-hover-text\)/)
  assert.ok(
    needsYouHover.index > styleSource.indexOf('.card.card-needs-you {'),
    'the needs you hover rule follows the needs you border rule',
  )
  assert.match(styleSource, /\.card\.selected\s+\.title\s*\{[^}]*font-weight:\s*600/s)
  const ticketsBlock = tokenBlock(styleSource, '.tickets {')
  assert.match(ticketsBlock, /gap:\s*6px/)
  const badgeBlock = tokenBlock(styleSource, '.count-badge {')
  assert.match(badgeBlock, /border-radius:\s*var\(--sf-radius\)/)
  assert.match(badgeBlock, /background:\s*var\(--sf-hover\)/)
  assert.doesNotMatch(badgeBlock, /border:/)
  const wideBlock = tokenBlock(styleSource, '.wide-layout {')
  assert.match(wideBlock, /grid-template-columns:\s*minmax\(0,\s*1fr\)/)
  assert.doesNotMatch(wideBlock, /minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/)
  assert.match(wideBlock, /width:\s*100%/)
  assert.doesNotMatch(styleSource, /\.list-pane\b|\.details-pane\b|\.details-placeholder\b/)
  const headingBlock = tokenBlock(styleSource, 'h1 {')
  assert.match(headingBlock, /color:\s*var\(--sf-text\)/)
  for (const match of styleSource.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
    assert.ok(Number(match[1]) >= 11, `font size ${match[1]}px is at least 11px`)
  }
})

test('calm card rows use theme tokens, wrap long text and keep a compact gap', () => {
  const metaBlock = tokenBlock(styleSource, '.card-meta-row {')
  assert.match(metaBlock, /color:\s*var\(--sf-card-muted\)/)
  assert.match(metaBlock, /font-size:\s*11px/)
  const statusBlock = tokenBlock(styleSource, '.card-status-row {')
  assert.match(statusBlock, /color:\s*var\(--sf-card-muted\)/)
  const roleDotBlock = tokenBlock(styleSource, '.role-dot {')
  assert.match(roleDotBlock, /background:\s*currentColor/)
  assert.match(roleDotBlock, /border-radius:\s*var\(--sf-radius\)/)
  const titleBlock = tokenBlock(styleSource, '.card .title {')
  assert.match(titleBlock, /overflow-wrap:\s*anywhere/)
  assert.match(titleBlock, /color:\s*var\(--sf-card-text\)/)
  const ticketsBlock = tokenBlock(styleSource, '.tickets {')
  assert.match(ticketsBlock, /gap:\s*6px/)
  for (const block of [metaBlock, statusBlock, roleDotBlock, titleBlock]) {
    assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}|font-family|border-radius:\s*[0-9]/)
  }
})

function sessionsSectionText(content) {
  const section = elements(content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'sessions'),
  )
  return section ? section.textContent : ''
}

function sessionButtonsIn(content) {
  return elements(content).filter(
    (node) => node.tagName === 'BUTTON' && node.textContent === 'Open workspace',
  )
}

function sampleSessionsAnswer(issue, overrides = {}) {
  return {
    state: 'ok',
    issue,
    sessionsOmitted: 0,
    historyState: 'complete',
    workspaceKnown: true,
    sessions: [
      {
        dispatchId: 'ctx_sample_run',
        role: 'developer',
        stage: 'dev',
        model: 'example-provider/example-model',
        startedAt: '2026-02-01T11:30:00Z',
        running: 'yes',
      },
      {
        dispatchId: 'ctx_sample_done',
        role: 'architect',
        stage: 'architect',
        model: 'example-provider/example-model',
        startedAt: '2026-01-31T09:00:00Z',
        running: 'no',
      },
    ],
    ...overrides,
  }
}

function workspaceSnapshot() {
  return baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'An invented sessions ticket',
        workspace: { name: 'aa-1-work', branch: 'factory/AA-1' },
      }),
      claim({
        issue: 'AA-2',
        title: 'Another invented sessions ticket',
        workspace: { name: 'aa-2-work', branch: 'factory/AA-2' },
      }),
    ],
  })
}

test('sessions pure helpers word facts and fixed answer messages', () => {
  assert.equal(sessionsKit.sessionRunningWord('yes'), 'Running')
  assert.equal(sessionsKit.sessionRunningWord('no'), 'Finished')
  assert.equal(sessionsKit.sessionRunningWord('unknown'), 'Running state unknown')
  assert.equal(sessionsKit.sessionRunningWord(null), 'Running state unknown')
  assert.equal(sessionsKit.sessionRoleWord('developer'), 'Developer')
  assert.equal(sessionsKit.sessionStageWord('dev'), 'Developer')
  assert.equal(sessionsKit.sessionStageWord('fix'), 'Fix')
  assert.equal(sessionsKit.sessionRoleWord('custom-role'), 'custom-role')
  assert.equal(sessionsKit.sessionRoleWord(null), null)
  assert.match(sessionsKit.sessionStartedText('2026-02-01T11:30:00Z', '2026-02-01T12:00:00Z'), /^started /)
  assert.equal(sessionsKit.sessionStartedText('not a time', '2026-02-01T12:00:00Z'), null)

  const sameWord = sessionsKit.sessionFacts(
    {
      role: 'developer',
      stage: 'dev',
      running: 'yes',
      startedAt: '2026-02-01T11:30:00Z',
      model: 'example-provider/example-model',
    },
    '2026-02-01T12:00:00Z',
  )
  assert.equal(sameWord[0], 'Developer')
  assert.equal(sameWord[1], 'Running')
  assert.equal(sameWord.includes('Developer') && sameWord.filter((part) => part === 'Developer').length, 1)
  assert.match(sameWord[2], /^started /)
  assert.equal(sameWord[3], 'example-provider/example-model')

  const different = sessionsKit.sessionFacts(
    { role: 'architect', stage: 'dev', running: 'no' },
    '2026-02-01T12:00:00Z',
  )
  assert.deepEqual(different, ['Architect', 'Finished', 'Developer'])

  assert.equal(sessionsKit.sessionOpenMessage('opened'), 'Opened the workspace')
  assert.equal(
    sessionsKit.sessionOpenMessage('opened-session-ended'),
    'This session has ended. Opened its workspace.',
  )
  assert.equal(sessionsKit.sessionOpenMessage('workspace-missing'), 'This workspace no longer exists')
  assert.equal(
    sessionsKit.sessionOpenMessage('workspace-unchecked'),
    'The workspace could not be checked',
  )
  assert.equal(sessionsKit.sessionOpenMessage('unsupported'), 'Update the factory to use this')
  assert.equal(
    sessionsKit.sessionOpenMessage('unavailable'),
    'Orca refused to open the workspace',
  )
  assert.equal(
    sessionsKit.sessionOpenMessage('session-not-listed'),
    'This session is no longer listed. Close and reopen the details to update the list.',
  )
  assert.equal(
    sessionsKit.sessionOpenMessage('workspace-ambiguous'),
    'More than one workspace matches this ticket',
  )
  assert.equal(sessionsKit.sessionOpenMessage('read-failed'), 'Sessions could not be read')
  assert.equal(
    sessionsKit.sessionOpenMessage('ambiguous'),
    'Sessions could not be read because the ticket was found in more than one repository.',
  )
  assert.equal(sessionsKit.sessionOpenMessage('timed-out'), 'Opening the workspace timed out')
  assert.equal(sessionsKit.sessionOpenMessage('not-found'), 'Sessions could not be read')
  assert.equal(sessionsKit.sessionOpenMessage('busy'), 'Sessions could not be read')
  assert.equal(sessionsKit.sessionOpenHidesButton('workspace-missing'), true)
  assert.equal(sessionsKit.sessionOpenHidesButton('workspace-unchecked'), false)
  assert.equal(sessionsKit.sessionOpenHidesButton('workspace-ambiguous'), false)
  assert.equal(sessionsKit.sessionOpenHidesButton('unavailable'), false)
  assert.equal(sessionsKit.sessionOpenHidesButton('opened'), false)
  assert.equal(sessionsKit.sessionOpenIsTicketWide('workspace-missing'), true)
  assert.equal(sessionsKit.sessionOpenIsTicketWide('workspace-unchecked'), true)
  assert.equal(sessionsKit.sessionOpenIsTicketWide('workspace-ambiguous'), true)
  assert.equal(sessionsKit.sessionOpenIsTicketWide('unavailable'), true)
  assert.equal(sessionsKit.sessionOpenIsTicketWide('session-not-listed'), false)
  assert.equal(sessionsKit.sessionOpenIsTicketWide('opened-session-ended'), false)
  assert.equal(sessionsKit.sessionOpenIsTicketWide('opened'), false)
  assert.equal(sessionsKit.sessionAnswerAccepted({ state: 'ok', issue: 'AA-1' }, 'AA-1'), true)
  assert.equal(sessionsKit.sessionAnswerAccepted({ state: 'ok', issue: 'AA-2' }, 'AA-1'), false)
  assert.equal(sessionsKit.sessionAnswerAccepted('AA-1', 'AA-1'), false)
  assert.equal(sessionsKit.sessionSectionMessage('unsupported'), 'Update the factory to use this')
  assert.equal(sessionsKit.sessionSectionMessage('no-claim'), 'No sessions recorded')
  assert.equal(
    sessionsKit.sessionSectionMessage('ambiguous'),
    'Sessions could not be read because the ticket was found in more than one repository.',
  )
  assert.equal(sessionsKit.sessionSectionMessage('read-failed'), 'Sessions could not be read')
  assert.equal(sessionsKit.sessionSectionMessage('unavailable'), 'Sessions could not be read')
  assert.equal(sessionsKit.sessionSectionMessage('timed-out'), 'Sessions could not be read')
  assert.equal(sessionsKit.sessionSectionMessage('busy'), 'Sessions could not be read')
  assert.equal(sessionsKit.sessionSectionMessage('ok'), null)
  assert.deepEqual(sessionsKit.sessionHistoryNotes({ sessionsOmitted: 1, historyState: 'complete' }), [
    '1 older session is not shown',
  ])
  assert.deepEqual(sessionsKit.sessionHistoryNotes({ sessionsOmitted: 2, historyState: 'complete' }), [
    '2 older sessions are not shown',
  ])
  assert.deepEqual(sessionsKit.sessionHistoryNotes({ sessionsOmitted: 4, historyState: 'incomplete' }), [
    '4 older sessions are not shown',
    'Older sessions were not recorded',
  ])
  assert.deepEqual(sessionsKit.sessionHistoryNotes({ sessionsOmitted: 0, historyState: 'complete' }), [])
  assert.deepEqual(
    sessionsKit.sessionHistoryNotes({ sessions: [], sessionsOmitted: 0, historyState: 'unknown' }),
    [],
  )
  assert.deepEqual(
    sessionsKit.sessionHistoryNotes({
      sessions: [{ dispatchId: 'ctx_one' }],
      sessionsOmitted: 0,
      historyState: 'unknown',
    }),
    ['Sessions could not all be read'],
  )
})

test('sessions are read only when details open, with the exact issue payload and not on Refresh', async () => {
  const snapshot = workspaceSnapshot()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: 'PENDING',
  })
  assert.equal(panel.sessionsRequests.length, 0)
  assert.equal(sessionsSectionText(panel.dom.content), '')

  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush()
  assert.equal(panel.sessionsRequests.length, 1)
  assert.deepEqual(panel.sessionsRequests[0].args, { issue: 'AA-1' })
  assert.deepEqual(Object.keys(panel.sessionsRequests[0].args), ['issue'])
  assert.equal(panel.sessionsRequests[0].options.timeoutMs, 60000)
  assert.match(sessionsSectionText(panel.dom.content), /Sessions/)
  assert.match(sessionsSectionText(panel.dom.content), /Reading sessions\.\.\./)

  panel.dom.refresh.click()
  await flush()
  assert.equal(panel.sessionsRequests.length, 1)

  backButtonIn(panel.dom.content).click()
  await flush()
  assert.equal(sessionsSectionText(panel.dom.content), '')
  titleButtonIn(panel.dom.content, 'AA-2').click()
  await flush()
  assert.equal(panel.sessionsRequests.length, 2)
  assert.deepEqual(panel.sessionsRequests[1].args, { issue: 'AA-2' })
})

test('sessions.read and session.open deadlines cover waiting behind a detail read and then running one', async (t) => {
  const longestDetailRead = DETAIL_TIMEOUT_MS + KILL_GRACE_MS + CLOSE_FALLBACK_MS
  const longestQueuedRequest = longestDetailRead * 2
  const snapshot = workspaceSnapshot()
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const readPanel = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: 'PENDING',
    enforceRequestTimeout: true,
  })
  titleButtonIn(readPanel.dom.content, 'AA-1').click()
  await flush(3)
  const readTimeout = readPanel.sessionsRequests[0].options.timeoutMs
  assert.ok(
    readTimeout > longestQueuedRequest,
    `sessions.read deadline ${readTimeout} covers ${longestQueuedRequest}`,
  )
  t.mock.timers.tick(longestQueuedRequest)
  await flush(3)
  assert.match(sessionsSectionText(readPanel.dom.content), /Reading sessions\.\.\./)
  t.mock.timers.tick(readTimeout - longestQueuedRequest)
  await flush(3)
  assert.match(sessionsSectionText(readPanel.dom.content), /Sessions could not be read/)

  const openPanel = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: sampleSessionsAnswer('AA-1'),
    sessionOpen: 'PENDING',
    enforceRequestTimeout: true,
  })
  titleButtonIn(openPanel.dom.content, 'AA-1').click()
  await flush(3)
  sessionButtonsIn(openPanel.dom.content)[0].click()
  await flush(3)
  const openTimeout = openPanel.sessionOpenRequests[0].options.timeoutMs
  assert.ok(
    openTimeout > longestQueuedRequest,
    `session.open deadline ${openTimeout} covers ${longestQueuedRequest}`,
  )
  t.mock.timers.tick(longestQueuedRequest)
  await flush(3)
  assert.equal(openPanel.sessionOpenRequests.length, 1)
  const busyButton = sessionButtonsIn(openPanel.dom.content).find((node) =>
    node.getAttribute('data-focus-id').endsWith('ctx_sample_run'),
  )
  assert.equal(busyButton.getAttribute('aria-disabled'), 'true')
  assert.doesNotMatch(sessionsSectionText(openPanel.dom.content), /Sessions could not be read/)
  t.mock.timers.tick(openTimeout - longestQueuedRequest)
  await flush(3)
  assert.match(sessionsSectionText(openPanel.dom.content), /Sessions could not be read/)
})

test('a sessions request that fails at once or has no bridge renders one details view and one Sessions section', async () => {
  const snapshot = workspaceSnapshot()
  const cases = [
    {
      name: 'throws synchronously',
      options: {
        sessionsRead() {
          throw new Error('sync read failure')
        },
      },
      breakBridge: false,
    },
    {
      name: 'missing bridge',
      options: { sessionsRead: sampleSessionsAnswer('AA-1') },
      breakBridge: true,
    },
  ]
  for (const item of cases) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      ...item.options,
    })
    if (item.breakBridge) panel.window.orca.plugin = undefined
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    const detailsViews = elements(panel.dom.content).filter((node) => hasClass(node, 'details-view'))
    const sessionSections = elements(panel.dom.content).filter(
      (node) => node.tagName === 'SECTION' && hasClass(node, 'sessions'),
    )
    assert.equal(detailsViews.length, 1, `${item.name} renders one details view`)
    assert.equal(sessionSections.length, 1, `${item.name} renders one Sessions section`)
    assert.equal(
      (sessionsSectionText(panel.dom.content).match(/Sessions could not be read/g) || []).length,
      1,
      `${item.name} renders the failure message once`,
    )
  }
})

test('an Open workspace press that fails at once or has no bridge renders one details view and one Sessions section', async () => {
  const snapshot = workspaceSnapshot()
  for (const mode of ['throws', 'missing']) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      sessionsRead: sampleSessionsAnswer('AA-1'),
      sessionOpen() {
        throw new Error('sync open failure')
      },
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    if (mode === 'missing') panel.window.orca.plugin = undefined
    const button = sessionButtonsIn(panel.dom.content).find((node) =>
      node.getAttribute('data-focus-id').endsWith('ctx_sample_run'),
    )
    assert.ok(button)
    button.click()
    await flush(3)
    const detailsViews = elements(panel.dom.content).filter((node) => hasClass(node, 'details-view'))
    const sessionSections = elements(panel.dom.content).filter(
      (node) => node.tagName === 'SECTION' && hasClass(node, 'sessions'),
    )
    assert.equal(detailsViews.length, 1, `${mode} renders one details view`)
    assert.equal(sessionSections.length, 1, `${mode} renders one Sessions section`)
    assert.equal(
      (sessionsSectionText(panel.dom.content).match(/Sessions could not be read/g) || []).length,
      1,
      `${mode} renders the failure message once`,
    )
    assert.equal(panel.sessionOpenRequests.length, mode === 'throws' ? 1 : 0)
  }
})

test('a sessions answer renders plain session facts, notes and Open workspace without any resume', async () => {
  const snapshot = workspaceSnapshot()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: sampleSessionsAnswer('AA-1', {
      sessionsOmitted: 3,
      historyState: 'incomplete',
    }),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  const text = sessionsSectionText(panel.dom.content)
  assert.match(text, /Sessions/)
  assert.match(text, /Developer/)
  assert.match(text, /Running/)
  assert.match(text, /Finished/)
  assert.match(text, /started /)
  assert.match(text, /example-provider\/example-model/)
  assert.match(
    text,
    /Orca cannot open this session directly\. Look for its chat in the workspace\./,
  )
  assert.match(text, /3 older sessions are not shown/)
  assert.match(text, /Older sessions were not recorded/)
  assert.equal(sessionButtonsIn(panel.dom.content).length, 2)
  for (const button of sessionButtonsIn(panel.dom.content)) {
    assert.equal(button.textContent, 'Open workspace')
    assert.equal(button.disabled, false)
  }
  assert.doesNotMatch(panel.dom.content.textContent, /resume|retry|stop session/i)
  assert.equal(
    elements(panel.dom.content).some((node) => node.tagName === 'BUTTON' && /resume/i.test(node.textContent)),
    false,
  )
  assert.equal(
    elements(panel.dom.content).some(
      (node) => hasClass(node, 'session-note') && node.textContent.includes('Orca cannot open'),
    ),
    true,
  )
})

test('sessions show empty, unsupported and failed fixed messages', async () => {
  const snapshot = workspaceSnapshot()

  const empty = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: sampleSessionsAnswer('AA-1', { sessions: [] }),
  })
  titleButtonIn(empty.dom.content, 'AA-1').click()
  await flush(3)
  assert.match(sessionsSectionText(empty.dom.content), /No sessions recorded/)
  assert.equal(sessionButtonsIn(empty.dom.content).length, 0)

  const unsupported = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: { state: 'unsupported' },
  })
  titleButtonIn(unsupported.dom.content, 'AA-1').click()
  await flush(3)
  assert.match(sessionsSectionText(unsupported.dom.content), /Update the factory to use this/)
  assert.equal(sessionButtonsIn(unsupported.dom.content).length, 0)

  const noClaim = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: { state: 'no-claim', issue: 'AA-1' },
  })
  titleButtonIn(noClaim.dom.content, 'AA-1').click()
  await flush(3)
  assert.match(sessionsSectionText(noClaim.dom.content), /No sessions recorded/)
  assert.doesNotMatch(sessionsSectionText(noClaim.dom.content), /could not be read/)
  assert.equal(sessionButtonsIn(noClaim.dom.content).length, 0)

  const ambiguous = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: { state: 'ambiguous', issue: 'AA-1' },
  })
  titleButtonIn(ambiguous.dom.content, 'AA-1').click()
  await flush(3)
  assert.match(
    sessionsSectionText(ambiguous.dom.content),
    /Sessions could not be read because the ticket was found in more than one repository\./,
  )
  assert.equal(sessionButtonsIn(ambiguous.dom.content).length, 0)

  const unreadableEmpty = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: sampleSessionsAnswer('AA-1', {
      sessions: [],
      historyState: 'unknown',
    }),
  })
  titleButtonIn(unreadableEmpty.dom.content, 'AA-1').click()
  await flush(3)
  assert.match(sessionsSectionText(unreadableEmpty.dom.content), /Sessions could not be read/)
  assert.doesNotMatch(sessionsSectionText(unreadableEmpty.dom.content), /No sessions recorded/)

  const unreadableNull = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: sampleSessionsAnswer('AA-1', {
      sessions: null,
      historyState: 'unknown',
    }),
  })
  titleButtonIn(unreadableNull.dom.content, 'AA-1').click()
  await flush(3)
  assert.match(sessionsSectionText(unreadableNull.dom.content), /Sessions could not be read/)
  assert.doesNotMatch(sessionsSectionText(unreadableNull.dom.content), /No sessions recorded/)
  assert.equal(sessionButtonsIn(unreadableNull.dom.content).length, 0)

  const unreadableSome = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: sampleSessionsAnswer('AA-1', { historyState: 'unknown' }),
  })
  titleButtonIn(unreadableSome.dom.content, 'AA-1').click()
  await flush(3)
  assert.match(sessionsSectionText(unreadableSome.dom.content), /Developer/)
  assert.match(sessionsSectionText(unreadableSome.dom.content), /Sessions could not all be read/)
  assert.doesNotMatch(sessionsSectionText(unreadableSome.dom.content), /No sessions recorded/)

  for (const state of ['unavailable', 'read-failed', 'timed-out', 'busy', 'not-found']) {
    const failed = await startPanel({
      payload: okPayload(snapshot),
      sessionsRead: { state, issue: 'AA-1', sessions: [], sessionsOmitted: 0, historyState: 'unknown', workspaceKnown: true },
    })
    titleButtonIn(failed.dom.content, 'AA-1').click()
    await flush(3)
    assert.match(sessionsSectionText(failed.dom.content), /Sessions could not be read/)
    assert.equal(sessionButtonsIn(failed.dom.content).length, 0)
  }
})

test('a late sessions answer for another ticket is discarded and changing ticket starts a fresh read', async () => {
  const snapshot = workspaceSnapshot()
  const pending = {}
  const panel = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead(args) {
      const entry = deferred()
      pending[args.issue] = entry
      return entry.promise
    },
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush()
  const firstRead = pending['AA-1']

  backButtonIn(panel.dom.content).click()
  titleButtonIn(panel.dom.content, 'AA-2').click()
  await flush()
  assert.equal(panel.sessionsRequests.length, 2)
  assert.equal(panel.sessionsRequests[1].args.issue, 'AA-2')

  firstRead.resolve(sampleSessionsAnswer('AA-1'))
  await flush(3)
  assert.equal(sessionsSectionText(panel.dom.content).includes('ctx_sample_run'), false)
  assert.match(sessionsSectionText(panel.dom.content), /Reading sessions\.\.\./)
  assert.equal(sessionButtonsIn(panel.dom.content).length, 0)

  pending['AA-2'].resolve({ state: 'ok', issue: 'AA-1', workspaceKnown: true, sessions: sampleSessionsAnswer('AA-1').sessions })
  await flush(3)
  assert.equal(sessionsSectionText(panel.dom.content).includes('Developer'), false)
  assert.match(sessionsSectionText(panel.dom.content), /Reading sessions\.\.\./)

  const wrong = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: sampleSessionsAnswer('AA-2'),
  })
  titleButtonIn(wrong.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(sessionsSectionText(wrong.dom.content).includes('Developer'), false)
  assert.match(sessionsSectionText(wrong.dom.content), /Reading sessions\.\.\./)
})

test('Open workspace sends exactly issue and dispatch id, disables one press at a time and shows a fixed message per answer', async () => {
  const snapshot = workspaceSnapshot()
  const entries = {
    opened: 'Opened the workspace',
    'opened-session-ended': 'This session has ended. Opened its workspace.',
    'session-not-listed':
      'This session is no longer listed. Close and reopen the details to update the list.',
    'workspace-missing': 'This workspace no longer exists',
    'workspace-ambiguous': 'More than one workspace matches this ticket',
    'workspace-unchecked': 'The workspace could not be checked',
    unsupported: 'Update the factory to use this',
    'read-failed': 'Sessions could not be read',
    ambiguous:
      'Sessions could not be read because the ticket was found in more than one repository.',
    unavailable: 'Orca refused to open the workspace',
    'timed-out': 'Opening the workspace timed out',
    'not-found': 'Sessions could not be read',
    busy: 'Sessions could not be read',
  }
  for (const [word, message] of Object.entries(entries)) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      sessionsRead: sampleSessionsAnswer('AA-1'),
      sessionOpen: word,
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    const button = sessionButtonsIn(panel.dom.content)[0]
    button.click()
    await flush(3)
    assert.equal(panel.sessionOpenRequests.length, 1)
    assert.deepEqual(panel.sessionOpenRequests[0].args, {
      issue: 'AA-1',
      dispatchId: 'ctx_sample_run',
    })
    assert.deepEqual(Object.keys(panel.sessionOpenRequests[0].args), ['issue', 'dispatchId'])
    assert.equal(panel.sessionOpenRequests[0].options.timeoutMs, 60000)
    const text = sessionsSectionText(panel.dom.content)
    assert.ok(text.includes(message), `${word} shows ${message}, got ${text}`)
    const live = panel.dom.document.getElementById('session-status')
    assert.ok(live, `${word} has the persistent live region`)
    assert.equal(live.getAttribute('role'), 'status')
    assert.equal(live.getAttribute('aria-live'), 'polite')
    assert.equal(live.textContent, message, `${word} is announced through the persistent live region`)
    assert.equal(
      elements(panel.dom.content).some(
        (node) => hasClass(node, 'session-message') && node.getAttribute('role') === 'status',
      ),
      false,
    )
    if (word === 'workspace-missing') {
      assert.equal(sessionButtonsIn(panel.dom.content).length, 0)
    } else {
      assert.equal(sessionButtonsIn(panel.dom.content).length, 2)
    }
  }

  const pendingOpen = deferred()
  const busyPanel = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: sampleSessionsAnswer('AA-1'),
    sessionOpen() {
      return pendingOpen.promise
    },
  })
  titleButtonIn(busyPanel.dom.content, 'AA-1').click()
  await flush(3)
  const firstButton = sessionButtonsIn(busyPanel.dom.content).find((node) =>
    node.getAttribute('data-focus-id').endsWith('ctx_sample_run'),
  )
  firstButton.click()
  await flush(3)
  assert.equal(busyPanel.sessionOpenRequests.length, 1)
  const busyButtons = sessionButtonsIn(busyPanel.dom.content)
  assert.equal(busyButtons.length, 2)
  for (const node of busyButtons) {
    assert.equal(node.disabled, false)
    assert.equal(node.getAttribute('aria-disabled'), 'true')
  }
  // A second press on another button while the first runs does not send another request.
  busyButtons[1].click()
  await flush(3)
  assert.equal(busyPanel.sessionOpenRequests.length, 1)
  pendingOpen.resolve('opened')
  await flush(3)
  assert.match(sessionsSectionText(busyPanel.dom.content), /Opened the workspace/)
  for (const node of sessionButtonsIn(busyPanel.dom.content)) {
    assert.equal(node.disabled, false)
    assert.equal(node.getAttribute('aria-disabled'), null)
  }
})

test('Open workspace keeps keyboard focus through the busy render and after the answer, and announces through one persistent live region twice', async () => {
  const snapshot = workspaceSnapshot()
  const pendingOpens = [deferred(), deferred()]
  let openIndex = 0
  const panel = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: sampleSessionsAnswer('AA-1'),
    sessionOpen() {
      const entry = pendingOpens[openIndex]
      openIndex += 1
      return entry.promise
    },
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  const focusId = 'session-open|AA-1|ctx_sample_run'
  const firstButton = sessionButtonsIn(panel.dom.content).find(
    (node) => node.getAttribute('data-focus-id') === focusId,
  )
  assert.ok(firstButton)
  firstButton.focus()
  assert.equal(panel.dom.document.activeElement, firstButton)

  const liveBefore = panel.dom.document.getElementById('session-status')
  assert.ok(liveBefore, 'the live region exists before the first press')
  assert.equal(elements(panel.dom.content).includes(liveBefore), false, 'the live region is outside #content')
  assert.equal(liveBefore.getAttribute('role'), 'status')
  assert.equal(liveBefore.getAttribute('aria-live'), 'polite')
  assert.equal(liveBefore.textContent, '')

  firstButton.click()
  await flush(3)
  const busyButton = sessionButtonsIn(panel.dom.content).find(
    (node) => node.getAttribute('data-focus-id') === focusId,
  )
  assert.ok(busyButton)
  assert.equal(busyButton.disabled, false)
  assert.equal(busyButton.getAttribute('aria-disabled'), 'true')
  assert.equal(panel.dom.document.activeElement, busyButton, 'focus stays on the pressed button while busy')
  assert.equal(panel.dom.document.getElementById('session-status'), liveBefore, 'the same live region stays while busy')
  assert.equal(liveBefore.textContent, '')

  pendingOpens[0].resolve('opened')
  await flush(3)
  const finalButton = sessionButtonsIn(panel.dom.content).find(
    (node) => node.getAttribute('data-focus-id') === focusId,
  )
  assert.ok(finalButton)
  assert.equal(panel.dom.document.activeElement, finalButton, 'focus returns to the button after the answer')
  assert.equal(panel.dom.document.getElementById('session-status'), liveBefore, 'the same live region stays after the answer')
  assert.equal(liveBefore.textContent, 'Opened the workspace')

  const secondFocusId = 'session-open|AA-1|ctx_sample_done'
  const secondButton = sessionButtonsIn(panel.dom.content).find(
    (node) => node.getAttribute('data-focus-id') === secondFocusId,
  )
  assert.ok(secondButton)
  secondButton.focus()
  secondButton.click()
  await flush(3)
  assert.equal(panel.sessionOpenRequests.length, 2)
  assert.equal(panel.dom.document.getElementById('session-status'), liveBefore, 'the same live region is reused for the next press')
  assert.equal(liveBefore.textContent, '', 'the live region clears while the next open is busy')
  pendingOpens[1].resolve('opened')
  await flush(3)
  assert.equal(panel.dom.document.getElementById('session-status'), liveBefore, 'the same live region stays after the second answer')
  assert.equal(liveBefore.textContent, 'Opened the workspace', 'the same message is announced again')
})

function threeSessionAnswer(issue, overrides = {}) {
  return sampleSessionsAnswer(issue, {
    sessions: [
      {
        dispatchId: 'ctx_three_one',
        role: 'developer',
        stage: 'dev',
        model: 'example-provider/example-model',
        startedAt: '2026-02-01T11:30:00Z',
        running: 'yes',
      },
      {
        dispatchId: 'ctx_three_two',
        role: 'qa',
        stage: 'qa',
        model: 'example-provider/example-model',
        startedAt: '2026-02-01T11:10:00Z',
        running: 'no',
      },
      {
        dispatchId: 'ctx_three_three',
        role: 'architect',
        stage: 'architect',
        model: 'example-provider/example-model',
        startedAt: '2026-02-01T10:00:00Z',
        running: 'no',
      },
    ],
    ...overrides,
  })
}

test('a vanished workspace removes every Open workspace button, shows one message, survives Refresh and resets when details reopen', async () => {
  const snapshot = workspaceSnapshot()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    sessionsRead: threeSessionAnswer('AA-1'),
    sessionOpen: 'workspace-missing',
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(sessionButtonsIn(panel.dom.content).length, 3)
  const button = sessionButtonsIn(panel.dom.content).find(
    (node) => node.getAttribute('data-focus-id') === 'session-open|AA-1|ctx_three_two',
  )
  assert.ok(button)
  button.focus()
  button.click()
  await flush(3)
  assert.equal(sessionButtonsIn(panel.dom.content).length, 0)
  assert.equal(
    sessionsSectionText(panel.dom.content).split('This workspace no longer exists').length - 1,
    1,
  )
  assert.equal(
    elements(panel.dom.content).filter((node) => hasClass(node, 'session-message')).length,
    1,
  )
  const result = elements(panel.dom.content).find(
    (node) => node.getAttribute('data-focus-id') === 'session-result|AA-1',
  )
  assert.ok(result)
  assert.equal(result.textContent, 'This workspace no longer exists')
  assert.equal(result.getAttribute('tabindex'), '-1')
  assert.equal(result.getAttribute('role'), null)
  assert.equal(panel.dom.document.activeElement, result)
  const live = panel.dom.document.getElementById('session-status')
  assert.ok(live)
  assert.equal(live.textContent, 'This workspace no longer exists')

  panel.dom.refresh.click()
  await flush(3)
  assert.equal(sessionButtonsIn(panel.dom.content).length, 0)
  assert.equal(
    sessionsSectionText(panel.dom.content).split('This workspace no longer exists').length - 1,
    1,
  )

  backButtonIn(panel.dom.content).click()
  await flush(3)
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(panel.sessionsRequests.length, 2)
  assert.equal(sessionButtonsIn(panel.dom.content).length, 3)
  assert.equal(
    sessionsSectionText(panel.dom.content).includes('This workspace no longer exists'),
    false,
  )
})

test('ticket wide workspace errors keep every button, show one section message and keep focus on the pressed button', async () => {
  const snapshot = workspaceSnapshot()
  const cases = {
    'workspace-unchecked': 'The workspace could not be checked',
    'workspace-ambiguous': 'More than one workspace matches this ticket',
    unavailable: 'Orca refused to open the workspace',
  }
  for (const [word, message] of Object.entries(cases)) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      sessionsRead: threeSessionAnswer('AA-1'),
      sessionOpen: word,
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    assert.equal(sessionButtonsIn(panel.dom.content).length, 3)
    const button = sessionButtonsIn(panel.dom.content).find(
      (node) => node.getAttribute('data-focus-id') === 'session-open|AA-1|ctx_three_one',
    )
    assert.ok(button)
    button.focus()
    button.click()
    await flush(3)
    assert.equal(sessionButtonsIn(panel.dom.content).length, 3, `${word} keeps every button`)
    const text = sessionsSectionText(panel.dom.content)
    assert.equal(text.split(message).length - 1, 1, `${word} shows one message`)
    assert.equal(
      elements(panel.dom.content).filter((node) => hasClass(node, 'session-message')).length,
      1,
    )
    const result = elements(panel.dom.content).find(
      (node) => node.getAttribute('data-focus-id') === 'session-result|AA-1',
    )
    assert.ok(result)
    assert.equal(result.textContent, message)
    assert.equal(hasClass(result, 'session-message'), true)
    assert.equal(result.getAttribute('data-state'), 'error')
    assert.equal(
      elements(panel.dom.content).some(
        (node) =>
          hasClass(node, 'session-entry') &&
          elements(node).some((child) => child.textContent === message),
      ),
      false,
      `${word} is not repeated on a session card`,
    )
    const live = panel.dom.document.getElementById('session-status')
    assert.equal(live.textContent, message)
    const refocused = sessionButtonsIn(panel.dom.content).find(
      (node) => node.getAttribute('data-focus-id') === 'session-open|AA-1|ctx_three_one',
    )
    assert.equal(panel.dom.document.activeElement, refocused)

    const second = sessionButtonsIn(panel.dom.content).find(
      (node) => node.getAttribute('data-focus-id') === 'session-open|AA-1|ctx_three_two',
    )
    second.click()
    await flush(3)
    assert.equal(panel.sessionOpenRequests.length, 2)
    assert.equal(
      sessionsSectionText(panel.dom.content).split(message).length - 1,
      1,
      `${word} still appears once after a second press`,
    )
    assert.equal(sessionButtonsIn(panel.dom.content).length, 3)
  }
})

test('session only answers stay on the pressed session card and keep every button', async () => {
  const snapshot = workspaceSnapshot()
  const cases = {
    'session-not-listed':
      'This session is no longer listed. Close and reopen the details to update the list.',
    'opened-session-ended': 'This session has ended. Opened its workspace.',
  }
  for (const [word, message] of Object.entries(cases)) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      sessionsRead: threeSessionAnswer('AA-1'),
      sessionOpen: word,
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    const button = sessionButtonsIn(panel.dom.content).find(
      (node) => node.getAttribute('data-focus-id') === 'session-open|AA-1|ctx_three_one',
    )
    assert.ok(button)
    button.focus()
    button.click()
    await flush(3)
    assert.equal(sessionButtonsIn(panel.dom.content).length, 3)
    const result = elements(panel.dom.content).find(
      (node) => node.getAttribute('data-focus-id') === 'session-result|AA-1|ctx_three_one',
    )
    assert.ok(result)
    assert.equal(result.textContent, message)
    assert.equal(
      elements(panel.dom.content).some(
        (node) => node.getAttribute('data-focus-id') === 'session-result|AA-1',
      ),
      false,
      `${word} is not shown as a ticket wide message`,
    )
    const entries = elements(panel.dom.content).filter((node) => hasClass(node, 'session-entry'))
    assert.equal(entries.length, 3)
    assert.ok(elements(entries[0]).includes(result), `${word} is on its own session card`)
    assert.equal(entries[1].textContent.includes(message), false)
    const live = panel.dom.document.getElementById('session-status')
    assert.equal(live.textContent, message)
    const refocused = sessionButtonsIn(panel.dom.content).find(
      (node) => node.getAttribute('data-focus-id') === 'session-open|AA-1|ctx_three_one',
    )
    assert.equal(panel.dom.document.activeElement, refocused)
  }
})

test('a session that left the list says to close and reopen the details, and reopening drops its card', async () => {
  const snapshot = workspaceSnapshot()
  const both = sampleSessionsAnswer('AA-1')
  let listed = true
  const panel = await startPanel({
    payload: okPayload(snapshot),
    sessionOpen: 'session-not-listed',
    sessionsRead() {
      if (listed) return both
      return {
        ...both,
        sessions: both.sessions.filter((session) => session.dispatchId === 'ctx_sample_done'),
      }
    },
  })
  const message =
    'This session is no longer listed. Close and reopen the details to update the list.'
  const focusIdOf = (id) => (node) => node.getAttribute('data-focus-id') === id
  const entries = () =>
    elements(panel.dom.content).filter((node) => hasClass(node, 'session-entry'))

  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(entries().length, 2)
  const button = elements(panel.dom.content).find(
    focusIdOf('session-open|AA-1|ctx_sample_run'),
  )
  assert.ok(button)

  listed = false
  button.click()
  await flush(3)
  const result = elements(panel.dom.content).find(
    focusIdOf('session-result|AA-1|ctx_sample_run'),
  )
  assert.ok(result)
  assert.equal(result.textContent, message)
  assert.doesNotMatch(result.textContent, /refresh/i)
  const live = panel.dom.document.getElementById('session-status')
  assert.equal(live.textContent, message)
  assert.doesNotMatch(live.textContent, /refresh/i)

  panel.dom.refresh.click()
  await flush(3)
  assert.equal(panel.sessionsRequests.length, 1)
  assert.ok(elements(panel.dom.content).some(focusIdOf('session-open|AA-1|ctx_sample_run')))
  assert.ok(elements(panel.dom.content).some(focusIdOf('session-result|AA-1|ctx_sample_run')))

  backButtonIn(panel.dom.content).click()
  await flush(3)
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(panel.sessionsRequests.length, 2)
  assert.equal(entries().length, 1)
  assert.equal(
    elements(panel.dom.content).some(focusIdOf('session-open|AA-1|ctx_sample_run')),
    false,
  )
  assert.equal(
    elements(panel.dom.content).some(focusIdOf('session-result|AA-1|ctx_sample_run')),
    false,
  )
  assert.ok(elements(panel.dom.content).some(focusIdOf('session-open|AA-1|ctx_sample_done')))
  assert.equal(sessionsSectionText(panel.dom.content).includes(message), false)
  assert.equal(panel.dom.document.getElementById('session-status').textContent.includes(message), false)
})

test('out of date data mutes the sessions section and keeps Open workspace working', async () => {
  const snapshot = workspaceSnapshot()
  const panel = await startPanel({
    payloads: [
      {
        state: 'timed-out',
        reason: 'sample-timeout',
        readAt: '2026-02-01T12:05:00Z',
        snapshot: null,
        lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
      },
    ],
    sessionsRead: sampleSessionsAnswer('AA-1'),
    sessionOpen: 'opened',
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
  const facts = elements(panel.dom.content).find((node) => hasClass(node, 'session-facts'))
  assert.ok(facts)
  assert.equal(hasClass(facts, 'muted'), true)
  const button = sessionButtonsIn(panel.dom.content)[0]
  assert.equal(button.disabled, false)
  button.click()
  await flush(3)
  assert.match(sessionsSectionText(panel.dom.content), /Opened the workspace/)
})

test('demo mode shows invented sessions in both surfaces, opens with the demo line and renders both new states', async () => {
  const side = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&width=320&open=ZZ-101' },
  })
  assert.match(sessionsSectionText(side.dom.content), /Sessions/)
  assert.match(sessionsSectionText(side.dom.content), /Running/)
  assert.match(sessionsSectionText(side.dom.content), /Finished/)
  assert.match(sessionsSectionText(side.dom.content), /ctx_demo|Developer/)
  assert.equal(sessionButtonsIn(side.dom.content).length, 3)
  assert.equal(
    sessionsSectionText(side.dom.content).includes('Orca cannot open this session directly.'),
    true,
  )
  sessionButtonsIn(side.dom.content)[0].click()
  await flush(2)
  assert.match(sessionsSectionText(side.dom.content), /Sample data \(demo mode\)/)
  assert.equal(side.requests.some((item) => item.method === 'sessions.read' || item.method === 'session.open'), false)

  const wide = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&surface=editor&open=ZZ-101' },
  })
  assert.equal(hasClass(wide.dom.content, 'wide-layout'), false)
  assert.ok(elements(wide.dom.content).some((node) => hasClass(node, 'wide-layout')))
  assert.equal(sessionButtonsIn(wide.dom.content).length, 3)
  assert.match(sessionsSectionText(wide.dom.content), /Developer/)

  const none = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&open=ZZ-103' },
  })
  assert.match(sessionsSectionText(none.dom.content), /No sessions recorded/)
  assert.equal(sessionButtonsIn(none.dom.content).length, 0)

  const unsupported = await startPanel({
    noOrca: true,
    location: {
      protocol: 'https:',
      search: '?demo=1&width=320&open=ZZ-101&state=sessions-unsupported',
    },
  })
  assert.match(sessionsSectionText(unsupported.dom.content), /Update the factory to use this/)
  assert.equal(sessionButtonsIn(unsupported.dom.content).length, 0)

  const failed = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&open=ZZ-101&state=sessions-failed' },
  })
  assert.match(sessionsSectionText(failed.dom.content), /Sessions could not be read/)
  assert.equal(sessionButtonsIn(failed.dom.content).length, 0)
})

function boardIn(content) {
  return elements(content).find((node) => hasClass(node, 'board'))
}

function boardColumns(content) {
  const board = boardIn(content)
  if (!board) return []
  return board.children.filter((node) => node.tagName === 'SECTION' && hasClass(node, 'board-column'))
}

function boardKeys(content) {
  return cardsIn(content)
    .map((card) => {
      const top = elements(card).find((node) => hasClass(node, 'card-top'))
      if (top && top.firstChild && top.firstChild.textContent) return top.firstChild.textContent
      const title = elements(card).find((node) => hasClass(node, 'title'))
      return title ? title.textContent : ''
    })
    .sort()
}

function hasDragListener(node) {
  if (!node || !node._listeners) return false
  for (const type of node._listeners.keys()) {
    if (/^drag|^drop$/.test(type)) return true
  }
  return false
}

test('board columns follow factory order and put every active ticket in exactly one column', () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'P-1', stage: 'architect', status: 'working', needsOwner: false }),
      claim({ issue: 'P-2', stage: 'spec', status: 'working', needsOwner: false }),
      claim({ issue: 'B-1', stage: 'dev', status: 'working', needsOwner: false }),
      claim({ issue: 'B-2', stage: 'fix', status: 'working', needsOwner: false }),
      claim({ issue: 'C-1', stage: 'qa', status: 'working', needsOwner: false }),
      claim({ issue: 'C-2', stage: 'review', status: 'working', needsOwner: false }),
      claim({ issue: 'C-3', stage: 'ci-wait', status: 'working', needsOwner: false }),
      claim({ issue: 'M-1', stage: 'merging', status: 'merging', needsOwner: false }),
      claim({ issue: 'N-1', stage: 'dev', status: 'working', needsOwner: true }),
      claim({ issue: 'D-1', stage: 'done', status: 'done', needsOwner: false }),
      claim({ issue: 'R-1', stage: 'released', status: 'done', needsOwner: false }),
    ],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  assert.deepEqual(
    model.columns.map((column) => [column.key, column.title]),
    [
      ['needs-you', 'Needs you'],
      ['planning', 'Planning'],
      ['building', 'Building'],
      ['checking', 'Checking'],
      ['merging', 'Merging'],
      ['other', 'Other'],
    ],
  )
  const keys = model.columns.flatMap((column) => column.tickets.map((ticket) => ticket.key))
  assert.equal(new Set(keys).size, keys.length, 'every ticket appears in one column')
  assert.equal(keys.length, model.activeAfterFilter)
  assert.equal(model.activeAfterFilter, 9)
  for (const column of model.columns) {
    assert.equal(column.count, column.tickets.length, `${column.key} count matches its tickets`)
  }
  const columnKeys = Object.fromEntries(
    model.columns.map((column) => [column.key, column.tickets.map((ticket) => ticket.key)]),
  )
  assert.deepEqual(columnKeys.planning, ['P-1', 'P-2'])
  assert.deepEqual(columnKeys.building, ['B-1', 'B-2'])
  assert.deepEqual(columnKeys.checking, ['C-1', 'C-2', 'C-3'])
  assert.deepEqual(columnKeys['needs-you'], ['N-1'])
  assert.deepEqual(columnKeys.merging, ['M-1'])
  assert.deepEqual(columnKeys.other, [])
  assert.equal(keys.includes('D-1'), false, 'done tickets are not on the board')
  assert.equal(keys.includes('R-1'), false, 'released tickets are not on the board')
})

test('an owner-queue entry for a done claim appears in Needs you only when the status bar counts it', () => {
  const countedDone = baseSnapshot({
    claims: [
      claim({
        issue: 'DONE-1',
        stage: 'done',
        status: 'done',
        needsOwner: true,
      }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'DONE-1',
        title: 'Finished but still needs the owner',
        since: '2026-02-01T11:00:00Z',
        url: null,
      },
    ],
  })
  const countedModel = viewModel.buildViewModel(countedDone, '')
  const countedColumn = countedModel.columns.find((column) => column.key === 'needs-you')
  assert.deepEqual(countedColumn.tickets.map((ticket) => ticket.key), ['DONE-1'])
  assert.equal(countedColumn.count, 1)

  const uncountedDone = baseSnapshot({
    claims: [
      claim({
        issue: 'DONE-2',
        stage: 'done',
        status: 'done',
        needsOwner: false,
      }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'DONE-2',
        title: 'Finished and queued',
        since: '2026-02-01T11:00:00Z',
        url: null,
      },
    ],
  })
  const uncountedModel = viewModel.buildViewModel(uncountedDone, '')
  const uncountedNeedsYou = uncountedModel.columns.find((column) => column.key === 'needs-you')
  assert.equal(uncountedNeedsYou.count, 0)
  const uncountedOther = uncountedModel.columns.find((column) => column.key === 'other')
  assert.deepEqual(uncountedOther.tickets.map((ticket) => ticket.key), ['DONE-2'])
})

test('unknown stages and unknown statuses land in Other and are never dropped', () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'KNOWN-1', stage: 'dev', status: 'working', needsOwner: false }),
      claim({ issue: 'UNK-STAGE', stage: 'mystery-stage', status: 'working', needsOwner: false }),
      claim({ issue: 'UNK-STATUS', stage: 'dev', status: 'mystery-status', needsOwner: false }),
      claim({ issue: 'UNK-BOTH', stage: null, status: null, needsOwner: false }),
    ],
    ownerQueue: [],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const byKey = {}
  for (const column of model.columns) {
    for (const ticket of column.tickets) byKey[ticket.key] = column.key
  }
  assert.equal(byKey['KNOWN-1'], 'building')
  assert.equal(byKey['UNK-STAGE'], 'other')
  assert.equal(byKey['UNK-STATUS'], 'other')
  assert.equal(byKey['UNK-BOTH'], 'other')
  const total = model.columns.reduce((sum, column) => sum + column.count, 0)
  assert.equal(total, model.activeAfterFilter)
  assert.equal(total, 4)
  const other = model.columns.find((column) => column.key === 'other')
  assert.deepEqual(
    other.tickets.map((ticket) => ticket.key).sort(),
    ['UNK-BOTH', 'UNK-STAGE', 'UNK-STATUS'],
  )
})

test('waiting, stuck and at-risk tickets stay in their step column and keep their words', () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'W-1', stage: 'review', status: 'waiting-reviews', needsOwner: false }),
      claim({ issue: 'W-2', stage: 'spec', status: 'waiting-other-work', needsOwner: false }),
      claim({ issue: 'W-3', stage: 'dev', status: 'requeued', needsOwner: false }),
      claim({ issue: 'S-1', stage: 'qa', status: 'stuck', needsOwner: false }),
      claim({ issue: 'S-2', stage: 'review', status: 'at-risk', needsOwner: false }),
    ],
    ownerQueue: [],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const placement = {}
  const words = {}
  for (const column of model.columns) {
    for (const ticket of column.tickets) {
      placement[ticket.key] = column.key
      words[ticket.key] = ticket.word
    }
  }
  assert.deepEqual(placement, {
    'W-1': 'checking',
    'W-2': 'planning',
    'W-3': 'building',
    'S-1': 'checking',
    'S-2': 'checking',
  })
  assert.equal(words['W-1'], 'Waiting for review')
  assert.equal(words['W-2'], 'Waiting for other work')
  assert.equal(words['W-3'], 'Requeued')
  assert.equal(words['S-1'], 'Stuck')
  assert.equal(words['S-2'], 'At risk')
  assert.equal(model.columns.find((column) => column.key === 'needs-you').count, 0)
})

test('Needs you column count equals the status bar and the panel group count for the same snapshot', () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'N-1', stage: 'dev', status: 'working', needsOwner: true }),
      claim({
        issue: 'N-2',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
      }),
      claim({ issue: 'B-1', stage: 'dev', status: 'working', needsOwner: false }),
    ],
    ownerQueue: [],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const statusText = statusBarItemFor(okPayload(snapshot), now).text
  const match = statusText.match(/(\d+) needs? you/)
  assert.ok(match, `status bar count in ${statusText}`)
  const needsYouColumn = model.columns.find((column) => column.key === 'needs-you')
  const panelNeedsYou = model.groups.find((group) => group.key === 'needs-you')
  assert.equal(needsYouColumn.count, Number(match[1]))
  assert.equal(needsYouColumn.count, panelNeedsYou.tickets.length)
  assert.equal(needsYouColumn.count, 2)
})

test('Needs you column follows the status bar when the panel infers owner need from status or queue', () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'N-COUNTED', stage: 'dev', status: 'working', needsOwner: true }),
      claim({
        issue: 'N-INFERRED',
        stage: 'awaiting-approval',
        status: 'needs-you-decision',
        needsOwner: false,
      }),
      claim({ issue: 'N-PROMOTED', stage: 'done', status: 'done', needsOwner: false }),
    ],
    ownerQueue: [
      { type: 'decision', issue: 'N-PROMOTED', title: 'Promoted done ticket', since: null, url: null },
      { type: 'decision', issue: 'Q-ONLY', title: 'Queue only ticket', since: null, url: null },
    ],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const statusText = statusBarItemFor(okPayload(snapshot), now).text
  const match = statusText.match(/(\d+) needs? you/)
  assert.ok(match, `status bar count in ${statusText}`)
  const statusBarCount = Number(match[1])
  assert.equal(statusBarCount, 1)
  const needsYouColumn = model.columns.find((column) => column.key === 'needs-you')
  assert.equal(needsYouColumn.count, statusBarCount)
  assert.deepEqual(needsYouColumn.tickets.map((ticket) => ticket.key), ['N-COUNTED'])
  const panelNeedsYou = model.groups.find((group) => group.key === 'needs-you')
  assert.equal(panelNeedsYou.tickets.length, 4, 'the panel group still shows its inferred owner tickets')
  const placement = {}
  for (const column of model.columns) {
    for (const ticket of column.tickets) placement[ticket.key] = column.key
  }
  assert.equal(placement['N-INFERRED'], 'merging')
  assert.equal(placement['N-PROMOTED'], 'other')
  assert.equal(placement['Q-ONLY'], 'other')
})

test('a queue entry without a claim that the status bar does not count stays in Other and shows its exact reason', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = baseSnapshot({
    claims: [claim({ issue: 'B-1', stage: 'dev', status: 'working', needsOwner: false })],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'Q-1',
        title: 'Choose an invented option',
        since: null,
        url: null,
      },
      {
        type: 'approve-merge',
        issue: 'Q-2',
        title: 'Approve an invented merge',
        since: null,
        url: null,
      },
    ],
  })
  const statusText = statusBarItemFor(okPayload(snapshot), now).text
  const match = statusText.match(/(\d+) needs? you/)
  assert.ok(match, `status bar count in ${statusText}`)
  assert.equal(Number(match[1]), 0)
  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor', now })
  const columns = boardColumns(wide.dom.content)
  const needsYou = columns.find((column) => column.getAttribute('data-column') === 'needs-you')
  assert.ok(needsYou)
  assert.equal(
    elements(needsYou).find((node) => hasClass(node, 'count-badge')).textContent,
    '0',
  )
  assert.equal(hasClass(needsYou, 'board-column-empty'), false)
  assert.equal(elements(needsYou).some((node) => node.textContent === 'No tickets'), false)
  assert.equal(elements(needsYou).some((node) => node.textContent === 'Needs you'), true)
  assert.equal(
    elements(needsYou).some((node) => hasClass(node, 'column-empty') && node.textContent === 'Nothing here right now'),
    true,
  )
  const other = columns.find((column) => column.getAttribute('data-column') === 'other')
  assert.ok(other)
  assert.match(other.textContent, /Choose an invented option/)
  assert.match(other.textContent, /Approve an invented merge/)
  for (const [key, reason] of [
    ['Q-1', 'Needs a decision'],
    ['Q-2', 'Approve the merge'],
  ]) {
    const card = cardByKey(other, key)
    assert.ok(card, `queue card ${key} is in Other`)
    assert.equal(
      elements(card).find((node) => hasClass(node, 'status-word')).textContent,
      reason,
      `queue card ${key} shows its exact reason in words`,
    )
    assert.equal(
      elements(card).some((node) => node.textContent === 'Needs the owner'),
      false,
      `queue card ${key} does not repeat Needs the owner`,
    )
  }
  const genericQueue = baseSnapshot({
    claims: [],
    ownerQueue: [
      { type: 'needs-human', issue: 'Q-HUMAN', title: 'Generic queue ticket', since: null, url: null },
      { type: null, issue: 'Q-NONE', title: 'Unnamed queue ticket', since: null, url: null },
    ],
  })
  const genericWide = await startPanel({ payload: okPayload(genericQueue), surface: 'editor' })
  const genericOther = boardColumns(genericWide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'other',
  )
  for (const key of ['Q-HUMAN', 'Q-NONE']) {
    const card = cardByKey(genericOther, key)
    assert.ok(card, `generic queue card ${key} is in Other`)
    assert.equal(
      elements(card).find((node) => hasClass(node, 'status-word')).textContent,
      'Needs you',
    )
    assert.equal(
      elements(card).some(
        (node) => hasClass(node, 'needs-kind') && node.textContent === 'Needs the owner',
      ),
      true,
      `generic queue card ${key} still says Needs the owner`,
    )
  }
})

test('every claim status and owner queue combination keeps its board column, status word and note', async () => {
  const statusRows = [
    { status: 'working', stage: 'dev', column: 'building', word: 'Working', dropped: true },
    { status: 'at-risk', stage: 'qa', column: 'checking', word: 'At risk' },
    { status: 'stuck', stage: 'dev', column: 'building', word: 'Stuck' },
    { status: 'merging', stage: 'merging', column: 'merging', word: 'Merging', dropped: true },
    { status: 'waiting-reviews', stage: 'review', column: 'checking', word: 'Waiting for review' },
    {
      status: 'waiting-other-work',
      stage: 'spec',
      column: 'planning',
      word: 'Waiting for other work',
    },
    {
      status: 'needs-you-approve-merge',
      stage: 'awaiting-approval',
      column: 'merging',
      word: 'Approve the merge',
      inferredOwner: true,
    },
    {
      status: 'needs-you-decision',
      stage: 'awaiting-approval',
      column: 'merging',
      word: 'Needs a decision',
      inferredOwner: true,
    },
    {
      status: 'needs-you-gave-up',
      stage: 'dev',
      column: 'building',
      word: 'Stopped, needs you',
      inferredOwner: true,
    },
    { status: 'requeued', stage: 'fix', column: 'building', word: 'Requeued' },
    { status: 'done', stage: 'done', column: 'other', word: 'Done' },
    { status: 'mystery-status', stage: 'dev', column: 'other', word: 'Unknown' },
    { status: null, stage: 'dev', column: 'other', word: 'Unknown' },
  ]
  const queueVariants = [null, 'decision', 'approve-merge']
  const cases = []
  let index = 0
  for (const row of statusRows) {
    for (const needsOwner of [false, null, true]) {
      for (const queueType of queueVariants) {
        index += 1
        const key = 'C-' + String(index).padStart(2, '0')
        const counted = needsOwner === true
        const expectedColumn = counted
          ? 'needs-you'
          : row.status === 'done' && queueType === null
            ? null
            : row.column
        const ownerStatus =
          row.status === 'needs-you-approve-merge' ||
          row.status === 'needs-you-decision' ||
          row.status === 'needs-you-gave-up'
        const queueWord =
          queueType === 'decision'
            ? 'Needs a decision'
            : queueType === 'approve-merge'
              ? 'Approve the merge'
              : 'Needs you'
        const repeatsColumn = (word) =>
          (expectedColumn === 'building' && word === 'Working') ||
          (expectedColumn === 'merging' && word === 'Merging')
        const queueReason =
          queueType === 'decision'
            ? 'Needs a decision'
            : queueType === 'approve-merge'
              ? 'Approve the merge'
              : null
        let expectedWords
        if (counted || ownerStatus) {
          const words = [row.word]
          if (queueReason !== null && words.indexOf(queueReason) === -1) words.push(queueReason)
          expectedWords = expectedColumn === null ? [] : words
        } else if (queueType === null) {
          expectedWords =
            expectedColumn === null || (row.dropped === true && expectedColumn === row.column)
              ? []
              : [row.word]
        } else {
          const words = [row.word, queueWord]
          expectedWords = words.filter(
            (word, index) => words.indexOf(word) === index && !repeatsColumn(word),
          )
        }
        const hasExactReason = expectedWords.some(
          (word) =>
            word === 'Needs a decision' ||
            word === 'Approve the merge' ||
            word === 'Stopped, needs you',
        )
        cases.push({
          key,
          claim: claim({
            issue: key,
            title: 'Invented ticket ' + key,
            stage: row.stage,
            status: row.status,
            needsOwner,
          }),
          queue:
            queueType === null
              ? null
              : { type: queueType, issue: key, title: null, since: null, url: null },
          expectedColumn,
          expectedWords,
          hasExactReason,
          expectedNote:
            !hasExactReason && !counted && (row.inferredOwner === true || queueType !== null),
        })
      }
    }
  }
  const queueOnly = [
    { key: 'Q-DEC', type: 'decision', word: 'Needs a decision' },
    { key: 'Q-APR', type: 'approve-merge', word: 'Approve the merge' },
    { key: 'Q-HUM', type: 'needs-human', word: 'Needs you' },
    { key: 'Q-NIL', type: null, word: 'Needs you' },
  ]
  for (const item of queueOnly) {
    cases.push({
      key: item.key,
      claim: null,
      queue: { type: item.type, issue: item.key, title: 'Invented queue ' + item.key, since: null, url: null },
      expectedColumn: 'other',
      expectedWords: [item.word],
      hasExactReason: item.word === 'Needs a decision' || item.word === 'Approve the merge',
      expectedNote:
        item.word !== 'Needs a decision' && item.word !== 'Approve the merge',
    })
  }

  const snapshot = baseSnapshot({
    claims: cases.filter((item) => item.claim).map((item) => item.claim),
    ownerQueue: cases.filter((item) => item.queue).map((item) => item.queue),
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const columnKeys = model.columns.flatMap((column) => column.tickets.map((ticket) => ticket.key))
  assert.equal(columnKeys.length, model.activeAfterFilter)
  assert.equal(new Set(columnKeys).size, columnKeys.length)
  const modelTickets = new Map()
  for (const column of model.columns) {
    for (const ticket of column.tickets) modelTickets.set(ticket.key, { column: column.key, ticket })
  }

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const rendered = new Map()
  for (const column of boardColumns(wide.dom.content)) {
    const columnKey = column.getAttribute('data-column')
    for (const card of cardsIn(column)) {
      const top = elements(card).find((node) => hasClass(node, 'card-top'))
      const key = top && top.firstChild ? top.firstChild.textContent : null
      assert.ok(key, 'card shows its key')
      assert.equal(rendered.has(key), false, `card ${key} appears once`)
      rendered.set(key, { column: columnKey, card })
    }
  }
  for (const item of cases) {
    if (item.expectedColumn === null) {
      assert.equal(rendered.has(item.key), false, `${item.key} is not active`)
      assert.equal(modelTickets.has(item.key), false, `${item.key} is not in the model columns`)
      continue
    }
    const modelEntry = modelTickets.get(item.key)
    assert.ok(modelEntry, `${item.key} is in the model columns`)
    assert.equal(modelEntry.column, item.expectedColumn, `${item.key} model column`)
    const found = rendered.get(item.key)
    assert.ok(found, `${item.key} appears on the board`)
    assert.equal(found.column, item.expectedColumn, `${item.key} column`)
    const words = elements(found.card).filter((node) => hasClass(node, 'status-word'))
    const mainWords = words.filter((node) => !hasClass(node, 'owner-note'))
    assert.deepEqual(
      mainWords.map((node) => node.textContent),
      item.expectedWords,
      `${item.key} status words`,
    )
    const ownerTexts = elements(found.card).filter(
      (node) =>
        (hasClass(node, 'owner-note') || hasClass(node, 'needs-kind')) &&
        node.textContent === 'Needs the owner',
    )
    if (item.expectedNote) {
      assert.equal(ownerTexts.length, 1, `${item.key} says Needs the owner once`)
    } else if (item.hasExactReason) {
      assert.equal(ownerTexts.length, 0, `${item.key} shows its exact owner reason without Needs the owner`)
    }
  }
  assert.equal(rendered.size, cases.filter((item) => item.expectedColumn !== null).length)
})

test('a claim with a missing needsOwner value sits in the column of its stage and keeps its owner word', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'NO-OWNER',
        title: 'Invented missing owner ticket',
        stage: 'dev',
        status: 'needs-you-gave-up',
        needsOwner: null,
      }),
    ],
    ownerQueue: [],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const building = model.columns.find((column) => column.key === 'building')
  assert.deepEqual(building.tickets.map((ticket) => ticket.key), ['NO-OWNER'])
  assert.equal(building.tickets[0].word, 'Stopped, needs you')
  const needsYou = model.columns.find((column) => column.key === 'needs-you')
  assert.equal(needsYou.count, 0)
  assert.equal(model.ownerNeedsKnown, false)
  const panelNeedsYou = model.groups.find((group) => group.key === 'needs-you')
  assert.equal(panelNeedsYou.tickets.some((ticket) => ticket.key === 'NO-OWNER'), true)
  assert.equal(viewModel.stepForClaim(snapshot.claims[0]), 'You')

  const statusText = statusBarItemFor(okPayload(snapshot), now).text
  assert.equal(statusText, 'Factory status incomplete')

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const columns = boardColumns(wide.dom.content)
  const renderedBuilding = columns.find(
    (column) => column.getAttribute('data-column') === 'building',
  )
  assert.ok(renderedBuilding)
  assert.equal(
    elements(renderedBuilding).find((node) => hasClass(node, 'count-badge')).textContent,
    '1',
  )
  const card = cardByKey(renderedBuilding, 'NO-OWNER')
  assert.ok(card)
  const words = elements(card).filter((node) => hasClass(node, 'status-word'))
  const mainWords = words.filter((node) => !hasClass(node, 'owner-note'))
  assert.equal(mainWords.length, 1)
  assert.equal(mainWords[0].textContent, 'Stopped, needs you')
  assert.equal(
    elements(card).filter(
      (node) =>
        (hasClass(node, 'owner-note') || hasClass(node, 'needs-kind')) &&
        node.textContent === 'Needs the owner',
    ).length,
    0,
    'Stopped, needs you is the exact owner reason so Needs the owner is not repeated',
  )
  const renderedNeedsYou = columns.find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.ok(renderedNeedsYou)
  assert.equal(
    elements(renderedNeedsYou).find((node) => hasClass(node, 'count-badge')).textContent,
    '0',
  )
  assert.equal(hasClass(renderedNeedsYou, 'board-column-empty'), false)
  assert.equal(
    elements(renderedNeedsYou).some((node) => node.textContent === 'No tickets'),
    false,
  )
  assert.equal(
    elements(renderedNeedsYou).some((node) => hasClass(node, 'column-empty')),
    false,
  )
  assert.equal(
    elements(renderedNeedsYou).some(
      (node) =>
        hasClass(node, 'owner-needs-unknown') &&
        node.textContent === 'The Needs you count is not known',
    ),
    true,
  )
  assert.equal(
    columns.some((column) => column.getAttribute('data-column') === 'other'),
    false,
  )
  assert.equal(elements(wide.dom.content).some((node) => hasClass(node, 'step')), false)

  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  assert.equal(boardIn(panel.dom.content), undefined)
  assert.equal(listSection(panel.dom.content, 'needs-you'), undefined)
  const listBuilding = listSection(panel.dom.content, 'building')
  assert.ok(listBuilding)
  const listCard = cardByKey(listBuilding, 'NO-OWNER')
  assert.ok(listCard)
  const listWords = elements(listCard).filter((node) => hasClass(node, 'status-word'))
  assert.equal(listWords.length, 1)
  assert.equal(listWords[0].textContent, 'Stopped, needs you')
  assert.equal(elements(listCard).some((node) => node.textContent === 'Needs the owner'), false)

  resizePanelWidth(panel, 700)
  const panelBuilding = boardColumns(panel.dom.content).find(
    (column) => column.getAttribute('data-column') === 'building',
  )
  assert.ok(panelBuilding)
  const panelCard = cardByKey(panelBuilding, 'NO-OWNER')
  assert.ok(panelCard)
  assert.equal(elements(panelCard).some((node) => node.textContent === 'Needs the owner'), false)

  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  assert.match(
    readme,
    /a ticket whose status or an owner queue entry says it needs the owner, but whose `needsOwner` value is missing, also stays in the column of its step with its status word and, when that word is not already an exact owner reason, the `Needs the owner` note, like a ticket with `needsOwner` false, while the status bar and the Needs you count are unchanged/,
  )
})

test('Needs you says the count is not known for a readable report with one claim missing needsOwner', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'NO-OWNER',
          title: 'Invented missing owner ticket',
          stage: 'awaiting-approval',
          status: 'needs-you-approve-merge',
          needsOwner: null,
        }),
      ],
      ownerQueue: [],
      mergeLine: [],
    }),
    [],
  )
  assert.equal(snapshot.ownerNeeds.state, 'ok')
  assert.equal(snapshot.ownerNeeds.countKnown, false)
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsKnown, false)
  assert.equal(model.columns.find((column) => column.key === 'needs-you').count, 0)
  assert.equal(statusBarItemFor(okPayload(snapshot), now).text, 'Factory status incomplete')

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const columns = boardColumns(wide.dom.content)
  const needsYou = columns.find((column) => column.getAttribute('data-column') === 'needs-you')
  assert.ok(needsYou)
  assert.equal(
    elements(needsYou).find((node) => hasClass(node, 'count-badge')).textContent,
    '0',
  )
  assert.equal(elements(needsYou).some((node) => hasClass(node, 'column-empty')), false)
  assert.equal(
    elements(needsYou).some(
      (node) =>
        hasClass(node, 'owner-needs-unknown') &&
        node.textContent === 'The Needs you count is not known',
    ),
    true,
  )
  const planning = columns.find((column) => column.getAttribute('data-column') === 'planning')
  assert.equal(
    elements(planning).some(
      (node) => hasClass(node, 'column-empty') && node.textContent === 'Nothing here right now',
    ),
    true,
    'a known empty column keeps the plain line',
  )
  const merging = columns.find((column) => column.getAttribute('data-column') === 'merging')
  assert.ok(cardByKey(merging, 'NO-OWNER'))

  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'owner-needs-unknown')),
    false,
    'the narrow list is unchanged',
  )
  resizePanelWidth(panel, 700)
  const panelNeedsYou = boardColumns(panel.dom.content).find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.ok(panelNeedsYou)
  assert.equal(
    elements(panelNeedsYou).some(
      (node) =>
        hasClass(node, 'owner-needs-unknown') &&
        node.textContent === 'The Needs you count is not known',
    ),
    true,
  )
})

test('boards with unreadable claims still render question notes and readable question cards', async () => {
  const withQuestion = withOwnerQuestions(
    baseSnapshot({
      claims: null,
      ownerQueue: [],
      mergeLine: [],
    }),
    [
      questionRow({ number: 1, issue: null, title: 'Waiting question', text: 'Still waiting?' }),
    ],
  )
  for (const surface of ['panel', 'editor']) {
    const page = await startPanel({ payload: okPayload(withQuestion), surface })
    assert.match(page.dom.content.textContent, /Tickets unavailable/)
    assert.match(page.dom.content.textContent, /Still waiting\?/)
    assert.match(page.dom.content.textContent, /Waiting question/)
    if (surface === 'panel') resizePanelWidth(page, 700)
    const card = cardsIn(page.dom.content).find(
      (node) => node.getAttribute('data-ticket-key') === 'Unknown',
    )
    assert.ok(card)
    assert.ok(elements(card).some((node) => hasClass(node, 'question-open')))
    const section = elements(page.dom.content).find((node) =>
      hasClass(node, 'question-section'),
    )
    assert.ok(section)
    assert.doesNotMatch(page.dom.content.textContent, /\bNo questions\b/i)
    const columns = boardColumns(page.dom.content)
    assert.deepEqual(
      columns.map((column) => column.getAttribute('data-column')),
      ['merging'],
    )
  }

  for (const mergeLine of [null, []]) {
    const unreadableQuestions = withOwnerQuestions(
      baseSnapshot({
        claims: null,
        ownerQueue: [],
        ...(mergeLine === null ? { mergeLine: null } : { mergeLine }),
      }),
      null,
    )
    for (const surface of ['panel', 'editor']) {
      const page = await startPanel({ payload: okPayload(unreadableQuestions), surface })
      if (surface === 'panel') resizePanelWidth(page, 700)
      assert.match(page.dom.content.textContent, /Tickets unavailable/)
      assert.match(page.dom.content.textContent, /Questions could not be read/)
      assert.doesNotMatch(page.dom.content.textContent, /\bNo questions\b/i)
      assert.doesNotMatch(page.dom.content.textContent, /\bNo tickets\b/)
      const section = elements(page.dom.content).find((node) =>
        hasClass(node, 'question-section'),
      )
      assert.ok(section)
      if (surface === 'editor') {
        assert.match(page.dom.content.textContent, /Tickets unavailable/)
        if (mergeLine === null) assert.equal(boardIn(page.dom.content), undefined)
      }
    }
  }
})

test('the side panel keeps its list words and shows no Needs the owner note', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'SP-STUCK',
        title: 'Invented stuck ticket',
        stage: 'dev',
        status: 'stuck',
        needsOwner: false,
      }),
      claim({
        issue: 'SP-INFERRED',
        title: 'Invented inferred ticket',
        stage: 'awaiting-approval',
        status: 'needs-you-decision',
        needsOwner: false,
      }),
    ],
    ownerQueue: [
      { type: 'needs-human', issue: 'SP-STUCK', title: null, since: null, url: null },
      { type: 'decision', issue: 'Q-ONLY', title: 'Invented queue only ticket', since: null, url: null },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  assert.equal(boardIn(panel.dom.content), undefined)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'owner-note')), false)
  const words = {}
  const expectedWords = {
    'SP-STUCK': ['Stuck', 'Needs you'],
    'SP-INFERRED': ['Needs a decision'],
    'Q-ONLY': ['Needs a decision'],
  }
  const expectedKinds = {
    'SP-STUCK': ['Needs the owner'],
    'SP-INFERRED': [],
    'Q-ONLY': [],
  }
  for (const key of ['SP-STUCK', 'SP-INFERRED', 'Q-ONLY']) {
    const card = cardByKey(panel.dom.content, key)
    assert.ok(card, `panel card for ${key}`)
    const statusWords = elements(card).filter((node) => hasClass(node, 'status-word'))
    assert.deepEqual(
      statusWords.map((node) => node.textContent),
      expectedWords[key],
      `panel card ${key} keeps its state word and owner word`,
    )
    words[key] = statusWords.map((node) => node.textContent)
    assert.deepEqual(
      elements(card)
        .filter((node) => hasClass(node, 'needs-kind'))
        .map((node) => node.textContent),
      expectedKinds[key],
      `panel card ${key} keeps Needs the owner only without an exact reason`,
    )
  }
  assert.deepEqual(words, expectedWords)
  assert.deepEqual(
    elements(panel.dom.content)
      .filter((node) => node.tagName === 'H2')
      .map((node) => node.textContent),
    ['Building', 'Merging', 'Other'],
  )

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const building = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'building',
  )
  assert.ok(building)
  const stuckCard = cardByKey(building, 'SP-STUCK')
  assert.ok(stuckCard)
  assert.deepEqual(
    elements(stuckCard)
      .filter((node) => hasClass(node, 'status-word'))
      .map((node) => node.textContent),
    ['Stuck', 'Needs you'],
  )
  assert.equal(
    elements(stuckCard).some((node) => hasClass(node, 'needs-kind') && node.textContent === 'Needs the owner'),
    true,
  )
})

test('wide tab renders board columns in order with equal empty columns and no drag attributes', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'A building invented ticket',
        repository: 'alpha',
        stage: 'dev',
        status: 'working',
      }),
    ],
  })
  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const board = boardIn(wide.dom.content)
  assert.ok(board)
  assert.equal(board.getAttribute('role'), 'region')
  assert.equal(board.getAttribute('aria-label'), 'Factory board')
  assert.equal(board.style.getPropertyValue('grid-template-columns'), '')
  const columns = boardColumns(wide.dom.content)
  assert.deepEqual(
    columns.map((column) => column.getAttribute('data-column')),
    ['needs-you', 'unreleased', 'planning', 'building', 'checking', 'merging'],
  )
  for (const column of columns) {
    const heading = elements(column).find((node) => node.tagName === 'H2' && hasClass(node, 'column-heading'))
    assert.ok(heading, 'column has an h2 heading')
    const badge = elements(column).find((node) => hasClass(node, 'count-badge'))
    if (column.getAttribute('data-column') === 'unreleased') {
      assert.equal(badge, undefined, 'a factory without the release feature shows no count badge')
      assert.match(column.textContent, /Update the factory to use this/)
    } else {
      assert.ok(badge, 'column has a count badge')
      assert.equal(badge.textContent, heading.textContent === 'Building' ? '1' : '0')
    }
    assert.equal(hasClass(column, 'board-column-empty'), false)
    assert.equal(heading.getAttribute('tabindex'), '-1')
    assert.equal(heading.getAttribute('data-focus-id'), 'column-heading|' + column.getAttribute('data-column'))
  }
  const building = columns.find((column) => column.getAttribute('data-column') === 'building')
  const planning = columns.find((column) => column.getAttribute('data-column') === 'planning')
  const checking = columns.find((column) => column.getAttribute('data-column') === 'checking')
  const merging = columns.find((column) => column.getAttribute('data-column') === 'merging')
  assert.match(building.textContent, /A building invented ticket/)
  assert.equal(elements(planning).some((node) => node.textContent === 'No tickets'), false)
  assert.equal(elements(planning).some((node) => node.textContent === 'Planning'), true)
  assert.equal(
    elements(planning).some(
      (node) => hasClass(node, 'column-empty') && node.textContent === 'Nothing here right now',
    ),
    true,
  )
  assert.equal(
    elements(checking).some(
      (node) => hasClass(node, 'column-empty') && node.textContent === 'Nothing here right now',
    ),
    true,
  )
  assert.equal(
    elements(building).some((node) => hasClass(node, 'column-empty')),
    false,
  )
  assert.equal(
    elements(merging).some((node) => hasClass(node, 'column-empty')),
    false,
  )
  const boardBlock = tokenBlock(styleSource, '.board {')
  assert.match(boardBlock, /grid-auto-columns:\s*minmax\(220px,\s*1fr\)/)
  assert.match(boardBlock, /align-items:\s*stretch/)
  assert.match(boardBlock, /overflow-x:\s*auto/)
  assert.doesNotMatch(styleSource, /\.board-column-empty/)
  assert.doesNotMatch(styleSource, /writing-mode/)

  assert.equal(
    elements(wide.dom.content).some((node) => node.getAttribute('data-column') === 'other'),
    false,
    'Other column is absent when empty',
  )
  for (const node of elements(wide.dom.content)) {
    assert.equal(node.hasAttribute('draggable'), false, 'no board node is draggable')
    assert.equal(node.getAttribute('draggable'), null)
    assert.equal(hasDragListener(node), false, 'no board node listens for drag events')
  }

  const unknownSnapshot = baseSnapshot({
    claims: [
      claim({ issue: 'UNK-1', title: 'Unknown stage ticket', stage: 'mystery', status: 'working' }),
      claim({ issue: 'AA-2', title: 'Known ticket', stage: 'dev', status: 'working' }),
    ],
  })
  const unknownWide = await startPanel({ payload: okPayload(unknownSnapshot), surface: 'editor' })
  const unknownColumns = boardColumns(unknownWide.dom.content)
  assert.equal(unknownColumns[unknownColumns.length - 1].getAttribute('data-column'), 'other')
  assert.match(unknownColumns[unknownColumns.length - 1].textContent, /Unknown stage ticket/)
  assert.match(unknownColumns[unknownColumns.length - 1].textContent, /Unknown/)
  assert.equal(unknownColumns.length, 7)
})

test('empty board columns show Nothing here right now only when readable and nothing else to say', async () => {
  const buildingClaim = claim({
    issue: 'AA-1',
    title: 'A building invented ticket',
    stage: 'dev',
    status: 'working',
  })
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [buildingClaim],
      ownerQueue: [],
      mergeLine: [],
    }),
    [],
  )
  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const columns = boardColumns(wide.dom.content)
  const byKey = Object.fromEntries(
    columns.map((column) => [column.getAttribute('data-column'), column]),
  )
  for (const key of ['needs-you', 'planning', 'checking']) {
    const lines = elements(byKey[key]).filter((node) => hasClass(node, 'column-empty'))
    assert.equal(lines.length, 1, `${key} has one empty line`)
    assert.equal(lines[0].textContent, 'Nothing here right now', `${key} exact empty line`)
  }
  assert.equal(elements(byKey.building).some((node) => hasClass(node, 'column-empty')), false)
  assert.equal(elements(byKey.merging).some((node) => hasClass(node, 'column-empty')), false)
  const mergingMessage = elements(byKey.merging).find(
    (node) => hasClass(node, 'column-note') && !hasClass(node, 'merge-line-note'),
  )
  assert.equal(mergingMessage.textContent, 'Nothing is merging')
  assert.equal(
    elements(byKey.merging).some((node) => hasClass(node, 'merge-line-note')),
    false,
    'the waiting time note is hidden while Merging has no cards',
  )

  const mergingWithCard = await startPanel({
    payload: okPayload(
      mergeLineSnapshot({
        claims: [buildingClaim],
        ownerQueue: [],
      }),
    ),
    surface: 'editor',
  })
  const withCardMerging = boardColumns(mergingWithCard.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  assert.ok(elements(withCardMerging).some((node) => hasClass(node, 'merge-line-note')))
  assert.equal(elements(withCardMerging).some((node) => hasClass(node, 'column-empty')), false)
  const withCardPlanning = boardColumns(mergingWithCard.dom.content).find(
    (column) => column.getAttribute('data-column') === 'planning',
  )
  assert.equal(
    elements(withCardPlanning).some(
      (node) => hasClass(node, 'column-empty') && node.textContent === 'Nothing here right now',
    ),
    true,
  )

  for (const mergeLine of [null, []]) {
    const page = await startPanel({
      payload: okPayload(
        baseSnapshot({
          features: ['ticket-detail', 'merge-line'],
          claims: [buildingClaim],
          ownerQueue: [],
          mergeLine,
        }),
      ),
      surface: 'editor',
    })
    const merging = boardColumns(page.dom.content).find(
      (column) => column.getAttribute('data-column') === 'merging',
    )
    assert.ok(merging)
    assert.equal(elements(merging).some((node) => hasClass(node, 'column-empty')), false)
    assert.equal(
      elements(merging).some((node) => hasClass(node, 'merge-line-note')),
      false,
    )
    assert.match(
      merging.textContent,
      mergeLine === null ? /The merge line could not be read/ : /Nothing is merging/,
    )
  }
  const unsupported = await startPanel({
    payload: okPayload(
      baseSnapshot({
        features: [],
        claims: [buildingClaim],
        ownerQueue: [],
      }),
    ),
    surface: 'editor',
  })
  const unsupportedMerging = boardColumns(unsupported.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  assert.match(unsupportedMerging.textContent, /Update the factory to use this/)
  assert.equal(
    elements(unsupportedMerging).some((node) => hasClass(node, 'column-empty')),
    false,
  )
  assert.equal(
    elements(unsupportedMerging).some((node) => hasClass(node, 'merge-line-note')),
    false,
  )

  const withNotes = withOwnerQuestions(
    baseSnapshot({
      claims: [buildingClaim],
      ownerQueue: [],
      mergeLine: [],
    }),
    [questionRow({ number: 1, issue: null, text: 'With no ticket?' })],
  )
  const notesPage = await startPanel({ payload: okPayload(withNotes), surface: 'editor' })
  const needsYou = boardColumns(notesPage.dom.content).find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.ok(needsYou)
  assert.equal(elements(needsYou).some((node) => hasClass(node, 'question-notes')), true)
  assert.equal(
    elements(needsYou).some(
      (node) => hasClass(node, 'owner-needs-count') && node.textContent === '1 ticket or question needs you',
    ),
    true,
  )
  assert.equal(elements(needsYou).some((node) => hasClass(node, 'column-empty')), false)
  assert.equal(
    elements(notesPage.dom.content).some((node) => hasClass(node, 'board-notes')),
    false,
    'question notes no longer sit below the board',
  )

  const ownerQueueUnreadable = withOwnerQuestions(
    baseSnapshot({
      claims: [buildingClaim],
      ownerQueue: null,
      mergeLine: [],
    }),
    [],
  )
  const ownerPage = await startPanel({
    payload: okPayload(ownerQueueUnreadable),
    surface: 'editor',
  })
  assert.match(ownerPage.dom.content.textContent, /Owner queue is unavailable/)
  const ownerColumns = boardColumns(ownerPage.dom.content)
  const ownerNeedsYou = ownerColumns.find((column) => column.getAttribute('data-column') === 'needs-you')
  assert.ok(ownerNeedsYou)
  assert.equal(elements(ownerNeedsYou).some((node) => hasClass(node, 'column-empty')), false)
  const ownerPlanning = ownerColumns.find((column) => column.getAttribute('data-column') === 'planning')
  assert.equal(
    elements(ownerPlanning).some(
      (node) => hasClass(node, 'column-empty') && node.textContent === 'Nothing here right now',
    ),
    true,
  )

  const claimsUnreadable = withOwnerQuestions(
    baseSnapshot({
      claims: null,
      ownerQueue: [],
      mergeLine: [],
    }),
    [],
  )
  const claimsPage = await startPanel({
    payload: okPayload(claimsUnreadable),
    surface: 'editor',
  })
  assert.match(claimsPage.dom.content.textContent, /Tickets unavailable/)
  assert.deepEqual(
    boardColumns(claimsPage.dom.content).map((column) => column.getAttribute('data-column')),
    ['merging'],
  )
  assert.equal(
    elements(claimsPage.dom.content).some((node) => hasClass(node, 'column-empty')),
    false,
  )
  assert.doesNotMatch(claimsPage.dom.content.textContent, /Nothing here right now/)
})

test('a board column keeps its rule and order and the board keeps its scroll when the last card leaves and the first card arrives', async () => {
  const withCard = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Stable invented ticket',
          stage: 'dev',
          status: 'working',
        }),
      ],
      ownerQueue: [],
      mergeLine: [],
    }),
    [],
  )
  const withoutCard = withOwnerQuestions(
    baseSnapshot({
      claims: [],
      ownerQueue: [],
      mergeLine: [],
    }),
    [],
  )
  const page = await startPanel({
    payloads: [okPayload(withCard), okPayload(withoutCard), okPayload(withCard)],
    surface: 'editor',
  })
  const beforeBoard = boardIn(page.dom.content)
  assert.ok(beforeBoard)
  beforeBoard.scrollLeft = 150
  const beforeOrder = boardColumns(page.dom.content).map((column) =>
    column.getAttribute('data-column'),
  )
  const beforeRule = tokenBlock(styleSource, '.board {')
  assert.match(beforeRule, /grid-auto-columns:\s*minmax\(220px,\s*1fr\)/)

  page.dom.refresh.click()
  await flush()
  const removedBoard = boardIn(page.dom.content)
  assert.ok(removedBoard)
  assert.equal(removedBoard.scrollLeft, 150)
  assert.deepEqual(
    boardColumns(page.dom.content).map((column) => column.getAttribute('data-column')),
    beforeOrder,
  )
  assert.equal(removedBoard.style.getPropertyValue('grid-template-columns'), '')
  const removedBuilding = boardColumns(page.dom.content).find(
    (column) => column.getAttribute('data-column') === 'building',
  )
  assert.equal(
    elements(removedBuilding).some(
      (node) => hasClass(node, 'column-empty') && node.textContent === 'Nothing here right now',
    ),
    true,
  )
  for (const column of boardColumns(page.dom.content)) {
    assert.equal(hasClass(column, 'board-column-empty'), false)
    assert.equal(hasClass(column, 'board-column'), true)
  }

  page.dom.refresh.click()
  await flush()
  const addedBoard = boardIn(page.dom.content)
  assert.ok(addedBoard)
  assert.equal(addedBoard.scrollLeft, 150)
  assert.deepEqual(
    boardColumns(page.dom.content).map((column) => column.getAttribute('data-column')),
    beforeOrder,
  )
  assert.equal(addedBoard.style.getPropertyValue('grid-template-columns'), '')
  const addedBuilding = boardColumns(page.dom.content).find(
    (column) => column.getAttribute('data-column') === 'building',
  )
  assert.ok(cardByKey(addedBuilding, 'AA-1'))
  assert.equal(elements(addedBuilding).some((node) => hasClass(node, 'column-empty')), false)
})

test('the board is a named keyboard focus region with a visible outline, keeps focus on refresh and stays inert under an open ticket', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Focus invented ticket',
          stage: 'dev',
          status: 'working',
        }),
      ],
      ownerQueue: [],
      mergeLine: [],
    }),
    [],
  )
  const page = await startPanel({
    payloads: [okPayload(snapshot), okPayload(snapshot)],
    surface: 'editor',
  })
  const board = boardIn(page.dom.content)
  assert.ok(board)
  assert.equal(board.getAttribute('role'), 'region')
  assert.equal(board.getAttribute('aria-label'), 'Factory board')
  assert.equal(board.getAttribute('tabindex'), '0')
  assert.equal(board.getAttribute('data-focus-id'), 'board|factory')
  const focusBlock = styleSource.match(
    /button:focus-visible,\s*select:focus-visible,\s*summary:focus-visible,\s*\.board:focus-visible\s*\{([^}]*)\}/s,
  )
  assert.ok(focusBlock, 'focus-visible rule includes .board:focus-visible')
  assert.match(focusBlock[1], /outline:\s*2px\s+solid\s+var\(--sf-text\)/)
  assert.match(focusBlock[1], /outline-offset:\s*2px/)

  board.focus()
  assert.equal(page.dom.document.activeElement, board)
  page.dom.refresh.click()
  await flush()
  const refreshedBoard = boardIn(page.dom.content)
  assert.ok(refreshedBoard)
  assert.equal(page.dom.document.activeElement, refreshedBoard)
  assert.equal(refreshedBoard.getAttribute('data-focus-id'), 'board|factory')
  assert.equal(
    refreshedBoard._focusOptions && refreshedBoard._focusOptions.preventScroll,
    true,
  )

  titleButtonIn(page.dom.content, 'AA-1').click()
  await flush(3)
  const openBoard = boardIn(page.dom.content)
  assert.ok(openBoard)
  assert.equal(isInertNode(openBoard), true)
  openBoard.focus()
  page.handlers['status.changed'](okPayload(snapshot))
  await flush(3)
  const boardAfterOpenRefresh = boardIn(page.dom.content)
  assert.ok(boardAfterOpenRefresh)
  assert.equal(isInertNode(boardAfterOpenRefresh), true)
  assert.notEqual(page.dom.document.activeElement, boardAfterOpenRefresh)
  assert.equal(isInertNode(page.dom.document.activeElement), false)
})

test('demo board-some-empty shows an empty first column among filled columns', async () => {
  const demo = await startPanel({
    noOrca: true,
    location: {
      protocol: 'https:',
      search: '?demo=1&surface=editor&state=board-some-empty',
    },
  })
  const columns = boardColumns(demo.dom.content)
  assert.deepEqual(
    columns.map((column) => column.getAttribute('data-column')),
    ['needs-you', 'unreleased', 'planning', 'building', 'checking', 'merging'],
  )
  const filled = columns.filter((column) => cardsIn(column).length > 0)
  const empty = columns.filter((column) =>
    elements(column).some(
      (node) => hasClass(node, 'column-empty') && node.textContent === 'Nothing here right now',
    ),
  )
  assert.ok(filled.length >= 2, 'at least two columns hold invented cards')
  assert.ok(empty.length >= 2, 'at least two columns are empty')
  assert.equal(columns[0].getAttribute('data-column'), 'needs-you')
  assert.equal(empty[0].getAttribute('data-column'), 'needs-you')
  assert.equal(empty.some((column) => column.getAttribute('data-column') === 'checking'), true)
  assert.ok(filled.some((column) => column.getAttribute('data-column') === 'planning'))
  assert.ok(filled.some((column) => column.getAttribute('data-column') === 'building'))
  const merging = columns.find((column) => column.getAttribute('data-column') === 'merging')
  assert.equal(cardsIn(merging).length, 1)
  assert.equal(elements(merging).some((node) => hasClass(node, 'column-empty')), false)
  assert.equal(
    columns.some((column) => column.getAttribute('data-column') === 'other'),
    false,
  )
})

test('board cards show title, key, project and state word, open details by keyboard-ready button and return with focus', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'An invented board card',
        repository: 'alpha',
        stage: 'dev',
        status: 'working',
        needsOwner: true,
        ownerAction: 'Check the invented board card',
        pr: {
          number: 7,
          url: 'https://github.com/example-org/alpha/pull/7',
          state: 'open',
          checks: 'passing',
        },
        workspace: { name: 'aa-1-work', branch: 'factory/AA-1' },
      }),
    ],
  })
  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const card = cardByKey(wide.dom.content, 'AA-1')
  assert.ok(card)
  const cardWord = elements(card).find((node) => hasClass(node, 'status-word'))
  assert.ok(cardWord)
  assert.equal(cardWord.textContent, 'Working')
  assert.match(elements(card).find((node) => hasClass(node, 'meta')).textContent, /alpha/)
  const title = titleButtonIn(wide.dom.content, 'AA-1')
  assert.ok(title)
  assert.equal(title.tagName, 'BUTTON')
  assert.equal(title.type, 'button')
  assert.equal(title.getAttribute('data-focus-id'), 'title|AA-1')
  assert.equal(title.getAttribute('aria-current'), null)
  assert.ok(title._listeners.get('click').length > 0, 'title button has a click handler')
  assert.equal(elements(card).some((node) => node.getAttribute('draggable') !== null), false)

  title.focus()
  title.click()
  const details = detailsIn(wide.dom.content)
  assert.ok(details)
  assert.match(details.textContent, /An invented board card/)
  assert.match(details.textContent, /Check the invented board card/)
  assert.match(details.textContent, /Open pull request #7/)
  const back = buttonByText(wide.dom.content, 'Close')
  assert.ok(back)
  assert.equal(back.type, 'button')
  assert.equal(back.getAttribute('data-focus-id'), 'back|AA-1')
  assert.equal(wide.dom.document.activeElement, back)

  back.click()
  assert.ok(boardIn(wide.dom.content))
  assert.equal(detailsIn(wide.dom.content), undefined)
  assert.equal(wide.dom.document.activeElement, titleButtonIn(wide.dom.content, 'AA-1'))

  const focusBlock = styleSource.match(
    /button:focus-visible,\s*select:focus-visible,\s*summary:focus-visible,\s*\.board:focus-visible\s*\{([^}]*)\}/s,
  )
  assert.ok(focusBlock, 'focus-visible rule is present')
  assert.match(focusBlock[1], /outline:\s*2px\s+solid\s+var\(--sf-text\)/)
  assert.match(focusBlock[1], /outline-offset:\s*2px/)
  assert.doesNotMatch(styleSource, /outline:\s*none/)
})

test('wide tab shows sessions in details that replace the board and Back to the board restores the board', async () => {
  const snapshot = workspaceSnapshot()
  const wide = await startPanel({
    payload: okPayload(snapshot),
    surface: 'editor',
    sessionsRead: sampleSessionsAnswer('AA-1'),
    sessionOpen: 'opened',
  })
  const board = boardIn(wide.dom.content)
  assert.ok(board)
  board.scrollLeft = 180
  wide.dom.document.documentElement.scrollTop = 120
  const title = titleButtonIn(wide.dom.content, 'AA-1')
  title.focus()
  title.click()
  await flush(3)
  assert.ok(boardIn(wide.dom.content))
  assert.ok(detailsIn(wide.dom.content))
  assert.match(sessionsSectionText(wide.dom.content), /Sessions/)
  assert.match(sessionsSectionText(wide.dom.content), /Developer/)
  assert.equal(sessionButtonsIn(wide.dom.content).length, 2)
  assert.equal(wide.sessionsRequests.length, 1)
  assert.deepEqual(wide.sessionsRequests[0].args, { issue: 'AA-1' })
  sessionButtonsIn(wide.dom.content)[0].click()
  await flush(3)
  assert.deepEqual(wide.sessionOpenRequests[0].args, {
    issue: 'AA-1',
    dispatchId: 'ctx_sample_run',
  })
  assert.match(sessionsSectionText(wide.dom.content), /Opened the workspace/)
  const back = buttonByText(wide.dom.content, 'Close')
  assert.ok(back)
  back.click()
  await flush(3)
  const restoredBoard = boardIn(wide.dom.content)
  assert.ok(restoredBoard)
  assert.equal(detailsIn(wide.dom.content), undefined)
  assert.equal(sessionsSectionText(wide.dom.content), '')
  assert.equal(restoredBoard.scrollLeft, 180)
  assert.equal(wide.dom.document.documentElement.scrollTop, 120)
  assert.equal(wide.dom.document.activeElement, titleButtonIn(wide.dom.content, 'AA-1'))
})

test('board restores sideways and vertical scroll, repository filter and focus across details and refresh', async () => {
  const first = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', title: 'Alpha invented ticket', repository: 'alpha', stage: 'dev' }),
      claim({ issue: 'BB-1', title: 'Beta invented ticket', repository: 'beta', stage: 'qa' }),
    ],
  })
  const wide = await startPanel({
    payloads: [okPayload(first), okPayload(first)],
    surface: 'editor',
  })
  wide.dom.select.value = 'alpha'
  wide.dom.select.dispatchEvent('change')
  assert.equal(wide.dom.select.value, 'alpha')
  assert.deepEqual(boardKeys(wide.dom.content), ['AA-1'])
  const board = boardIn(wide.dom.content)
  board.scrollLeft = 240
  wide.dom.document.documentElement.scrollTop = 180

  const title = titleButtonIn(wide.dom.content, 'AA-1')
  title.focus()
  title.click()
  assert.ok(detailsIn(wide.dom.content))
  assert.ok(boardIn(wide.dom.content))

  buttonByText(wide.dom.content, 'Close').click()
  const restoredBoard = boardIn(wide.dom.content)
  assert.ok(restoredBoard)
  assert.equal(restoredBoard.scrollLeft, 240)
  assert.equal(wide.dom.document.documentElement.scrollTop, 180)
  const restoredTitle = titleButtonIn(wide.dom.content, 'AA-1')
  assert.equal(wide.dom.document.activeElement, restoredTitle)
  assert.equal(
    restoredTitle._focusOptions && restoredTitle._focusOptions.preventScroll,
    true,
    'focus restored after Back keeps the board scroll position',
  )
  assert.equal(wide.dom.select.value, 'alpha')
  assert.deepEqual(boardKeys(wide.dom.content), ['AA-1'])

  restoredBoard.scrollLeft = 120
  wide.dom.document.documentElement.scrollTop = 90
  wide.dom.refresh.click()
  await flush()
  const refreshedBoard = boardIn(wide.dom.content)
  assert.ok(refreshedBoard)
  assert.equal(refreshedBoard.scrollLeft, 120)
  assert.equal(wide.dom.document.documentElement.scrollTop, 90)
  const refreshedTitle = titleButtonIn(wide.dom.content, 'AA-1')
  assert.equal(wide.dom.document.activeElement, refreshedTitle)
  assert.equal(
    refreshedTitle._focusOptions && refreshedTitle._focusOptions.preventScroll,
    true,
    'focus restored after a refresh passes preventScroll',
  )
})

test('board shows repository filter, hidden owner queue note, out of date, off, not installed, nothing active and unavailable states', async () => {
  const filteredSnapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', title: 'Alpha invented ticket', repository: 'alpha', stage: 'dev' }),
      claim({ issue: 'BB-1', title: 'Beta invented ticket', repository: 'beta', stage: 'qa' }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'Q-1',
        title: 'Unattributed queue item',
        since: '2026-02-01T11:00:00Z',
        url: null,
      },
    ],
  })
  const filtered = await startPanel({ payload: okPayload(filteredSnapshot), surface: 'editor' })
  filtered.dom.select.value = 'alpha'
  filtered.dom.select.dispatchEvent('change')
  assert.deepEqual(boardKeys(filtered.dom.content), ['AA-1'])
  assert.match(
    filtered.dom.content.textContent,
    /1 owner queue item is hidden by the project filter\./,
  )

  const staleSnapshot = baseSnapshot({
    claims: [claim({ issue: 'ST-1', title: 'Stale invented ticket', stage: 'dev' })],
  })
  const stale = await startPanel({
    payload: {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: { snapshot: staleSnapshot, readAt: '2026-02-01T12:00:00Z' },
    },
    surface: 'editor',
    now: Date.parse('2026-02-01T12:05:00Z'),
  })
  assert.equal(hasClass(stale.dom.document.body, 'stale-data'), true)
  assert.ok(boardIn(stale.dom.content))
  assert.ok(cardByKey(stale.dom.content, 'ST-1'))
  assert.ok(
    elements(stale.dom.content).some((node) => hasClass(node, 'tickets') && hasClass(node, 'muted')),
  )
  const staleCardRule = styleSource.match(/body\.stale-data \.tickets \.card\s*\{([^}]*)\}/s)
  assert.ok(staleCardRule, 'stale board card rule is present')
  assert.match(staleCardRule[1], /border-style:\s*dashed/)
  assert.match(staleCardRule[1], /border-color:\s*var\(--sf-muted\)/)

  const unavailable = await startPanel({
    payload: okPayload(baseSnapshot({ claims: null })),
    surface: 'editor',
  })
  assert.match(unavailable.dom.content.textContent, /Tickets unavailable/)
  assert.equal(boardIn(unavailable.dom.content), undefined)
  assert.doesNotMatch(unavailable.dom.content.textContent, /No tickets/)
  assert.equal(
    elements(unavailable.dom.content).some((node) => hasClass(node, 'count-badge')),
    false,
    'unavailable tickets do not render column counts',
  )
  assert.equal(cardsIn(unavailable.dom.content).length, 0)

  const ownerUnavailable = await startPanel({
    payload: okPayload(
      baseSnapshot({
        claims: [claim({ issue: 'OC-1', title: 'Claim without owner queue', stage: 'dev' })],
        ownerQueue: null,
      }),
    ),
    surface: 'editor',
  })
  assert.match(ownerUnavailable.dom.content.textContent, /Owner queue is unavailable/)
  assert.ok(boardIn(ownerUnavailable.dom.content))
  assert.ok(cardByKey(ownerUnavailable.dom.content, 'OC-1'))

  const off = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&surface=editor&state=off' },
  })
  assert.ok(boardIn(off.dom.content))
  assert.ok(cardsIn(off.dom.content).length > 0)
  assert.equal(elements(off.dom.notices).some((node) => hasClass(node, 'notice-off')), true)

  const notInstalled = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&surface=editor&state=not-installed' },
  })
  assert.equal(elements(notInstalled.dom.notices).some((node) => hasClass(node, 'notice-not-installed')), true)
  assert.equal(boardIn(notInstalled.dom.content), undefined)
  assert.equal(cardsIn(notInstalled.dom.content).length, 0)

  const nothingActive = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&surface=editor&state=nothing-active' },
  })
  assert.match(nothingActive.dom.notices.textContent, /Nothing active/)
  const idleBoard = boardIn(nothingActive.dom.content)
  assert.ok(idleBoard)
  assert.equal(cardsIn(nothingActive.dom.content).length, 0)
  const idleColumns = boardColumns(nothingActive.dom.content)
  assert.deepEqual(
    idleColumns.map((column) => column.getAttribute('data-column')),
    ['needs-you', 'unreleased', 'planning', 'building', 'checking', 'merging'],
  )
  assert.equal(
    idleColumns.filter((column) =>
      elements(column).some(
        (node) => hasClass(node, 'column-empty') && node.textContent === 'Nothing here right now',
      ),
    ).length,
    5,
    'the five truly empty columns show the plain empty line',
  )
  assert.match(idleColumns[5].textContent, /Nothing is merging/)
  assert.equal(
    elements(idleColumns[5]).some((node) => hasClass(node, 'column-empty')),
    false,
  )
  assert.equal(
    elements(idleColumns[5]).some((node) => hasClass(node, 'merge-line-note')),
    false,
    'the waiting time note is hidden while Merging has no cards',
  )
  assert.doesNotMatch(nothingActive.dom.content.textContent, /No tickets/)
})

test('demo unknown-stage state puts an invented claim in the Other column', async () => {
  const demo = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&surface=editor&state=unknown-stage' },
  })
  const columns = boardColumns(demo.dom.content)
  assert.equal(columns[columns.length - 1].getAttribute('data-column'), 'other')
  assert.match(columns[columns.length - 1].textContent, /Add a friendly welcome banner/)
  assert.match(columns[columns.length - 1].textContent, /Unknown/)
  assert.equal(cardsIn(columns[columns.length - 1]).length >= 1, true)
})

function mergeLineSection(content) {
  return elements(content).find(
    (node) =>
      node.tagName === 'SECTION' &&
      (hasClass(node, 'merge-line') || hasClass(node, 'group-merging')),
  )
}

function mergeLineCards(section) {
  return elements(section).filter(
    (node) => node.tagName === 'LI' && hasClass(node, 'card') && hasClass(node, 'card-merge-line'),
  )
}

function mergeLineEntry(overrides = {}) {
  return {
    place: 1,
    status: 'merging',
    issue: 'AA-1',
    repository: 'alpha',
    pr: 10,
    waitingSince: '2026-02-01T11:00:00Z',
    ...overrides,
  }
}

function mergeLineSnapshot(overrides = {}) {
  return baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    mergeLine: [
      mergeLineEntry({
        issue: 'AA-1',
        repository: 'alpha',
        pr: 10,
        place: 1,
        status: 'merging',
        waitingSince: '2026-02-01T10:00:00Z',
      }),
      mergeLineEntry({
        issue: 'AA-2',
        repository: 'alpha',
        pr: 11,
        place: 2,
        status: 'waiting',
        waitingSince: '2026-02-01T11:00:00Z',
      }),
      mergeLineEntry({
        issue: 'BB-1',
        repository: 'beta',
        pr: 20,
        place: 1,
        status: 'merging',
        waitingSince: null,
      }),
    ],
    ...overrides,
  })
}

test('mergeLine on the working sample keeps payload order, own places and totals per repository', () => {
  const working = JSON.parse(
    readFileSync(new URL('./fixtures/status-working-sample.json', import.meta.url), 'utf8'),
  )
  const shaped = shapeStatus(working)
  assert.ok(shaped)
  const model = viewModel.buildViewModel(shaped, '')
  const line = model.mergeLine
  assert.equal(line.supported, true)
  assert.equal(line.readable, true)
  assert.deepEqual(
    line.entries.map((entry) => [entry.place, entry.status, entry.key, entry.repository]),
    [
      [1, 'merging', 'ENG-105', 'storefront'],
      [2, 'waiting', 'ENG-104', 'storefront'],
    ],
  )
  assert.equal(line.entries[0].repositoryTotal, 2)
  assert.equal(line.entries[1].repositoryTotal, 2)
  assert.equal(line.entries[0].merging, true)
  assert.equal(line.entries[1].merging, false)
  assert.equal(line.entries[0].titleLabel, 'Prevent duplicate order confirmation emails')
  assert.equal(line.entries[0].titleMuted, false)
  assert.equal(line.entries[0].selectable, true)
  assert.equal(line.entries[0].prNumber, 204)
  assert.equal(line.entries[0].prUrl, 'https://github.com/acme/storefront/pull/204')
  assert.equal(line.entries[0].waitingSince, '2026-12-21T09:54:00Z')
  assert.equal(line.entries[1].titleLabel, 'Add saved address selector to checkout')
  assert.equal(line.entries[1].prNumber, 203)
  assert.equal(line.repositoryGroups.length, 1)
  assert.equal(line.repositoryGroups[0].repository, 'storefront')
  assert.deepEqual(
    line.repositoryGroups[0].entries.map((entry) => entry.key),
    ['ENG-105', 'ENG-104'],
  )
  assert.equal(line.mergingCount, 1)
  assert.equal(line.hiddenByFilter, 0)
})

test('mergeLine groups two repositories, restarts places, merges by status and labels unknown groups', () => {
  const snapshot = mergeLineSnapshot({
    claims: [
      claim({ issue: 'AA-1', repository: 'alpha', stage: 'merging', status: 'merging' }),
      claim({ issue: 'AA-2', repository: 'alpha', stage: 'ci-wait', status: 'waiting-reviews' }),
      claim({ issue: 'BB-1', repository: 'beta', stage: 'merging', status: 'merging' }),
      claim({ issue: 'XX-1', repository: 'alpha', stage: 'merge-queue', status: 'merging' }),
    ],
    mergeLine: [
      mergeLineEntry({ issue: 'AA-1', repository: 'alpha', pr: 10, place: 1, status: 'merging' }),
      mergeLineEntry({ issue: 'AA-2', repository: 'alpha', pr: 11, place: 2, status: 'waiting' }),
      mergeLineEntry({ issue: 'BB-1', repository: 'beta', pr: 20, place: 1, status: 'merging' }),
      mergeLineEntry({ issue: 'XX-1', repository: null, pr: 30, place: 1, status: 'waiting' }),
    ],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const line = model.mergeLine
  assert.deepEqual(
    line.repositoryGroups.map((group) => [
      group.repository,
      group.entries.map((entry) => [entry.place, entry.repositoryTotal, entry.key]),
    ]),
    [
      ['alpha', [[1, 2, 'AA-1'], [2, 2, 'AA-2']]],
      ['beta', [[1, 1, 'BB-1']]],
      [null, [[1, 1, 'XX-1']]],
    ],
  )
  assert.equal(line.mergingCount, 2)
  assert.equal(line.entries.find((entry) => entry.key === 'XX-1').selectable, false)
  assert.equal(line.entries.find((entry) => entry.key === 'XX-1').titleLabel, 'XX-1')
  assert.equal(line.entries.find((entry) => entry.key === 'XX-1').titleMuted, true)

  const waitingFirst = viewModel.buildViewModel(
    baseSnapshot({
      features: ['merge-line'],
      mergeLine: [mergeLineEntry({ issue: 'AA-1', status: 'waiting', place: 1 })],
    }),
    '',
  )
  assert.equal(waitingFirst.mergeLine.entries[0].merging, false)
  assert.equal(waitingFirst.mergeLine.mergingCount, 0)

  const mergingSecond = viewModel.buildViewModel(
    baseSnapshot({
      features: ['merge-line'],
      mergeLine: [
        mergeLineEntry({ issue: 'AA-1', status: 'waiting', place: 1 }),
        mergeLineEntry({ issue: 'AA-2', status: 'merging', place: 2 }),
      ],
    }),
    '',
  )
  assert.equal(mergingSecond.mergeLine.entries[1].merging, true)
  assert.equal(mergingSecond.mergeLine.mergingCount, 1)

  const filteredAlpha = viewModel.buildViewModel(snapshot, 'alpha')
  assert.deepEqual(
    filteredAlpha.mergeLine.entries.map((entry) => [entry.key, entry.place, entry.repositoryTotal]),
    [
      ['AA-1', 1, 2],
      ['AA-2', 2, 2],
    ],
  )
  assert.equal(filteredAlpha.mergeLine.hiddenByFilter, 2)
  assert.equal(filteredAlpha.mergeLine.repositoryGroups.length, 1)

  const filteredBeta = viewModel.buildViewModel(snapshot, 'beta')
  assert.deepEqual(filteredBeta.mergeLine.entries.map((entry) => entry.key), ['BB-1'])
  assert.equal(filteredBeta.mergeLine.entries[0].place, 1)
  assert.equal(filteredBeta.mergeLine.entries[0].repositoryTotal, 1)
  assert.equal(filteredBeta.mergeLine.hiddenByFilter, 3)

  const singularHidden = viewModel.buildViewModel(
    baseSnapshot({
      features: ['merge-line'],
      mergeLine: [
        mergeLineEntry({ issue: 'AA-1', repository: 'alpha', pr: 10 }),
        mergeLineEntry({ issue: 'BB-1', repository: 'beta', pr: 20 }),
      ],
    }),
    'alpha',
  )
  assert.equal(singularHidden.mergeLine.hiddenByFilter, 1)
})

test('mergeLineMessage keeps the update hint, unreadable line and idle line distinct', () => {
  assert.deepEqual(viewModel.mergeLineMessage({ supported: false, readable: false, entries: [], mergingCount: 0 }), {
    text: 'Update the factory to use this',
    tone: 'muted',
  })
  assert.deepEqual(viewModel.mergeLineMessage({ supported: true, readable: false, entries: [], mergingCount: 0 }), {
    text: 'The merge line could not be read',
    tone: 'unknown',
  })
  assert.deepEqual(viewModel.mergeLineMessage({ supported: true, readable: true, entries: [], mergingCount: 0 }), {
    text: 'Nothing is merging',
    tone: 'muted',
  })
  assert.deepEqual(
    viewModel.mergeLineMessage({
      supported: true,
      readable: true,
      entries: [{ status: 'waiting' }],
      mergingCount: 0,
    }),
    { text: 'Nothing is merging', tone: 'muted' },
  )
  assert.deepEqual(
    viewModel.mergeLineMessage({
      supported: true,
      readable: true,
      entries: [{ status: 'merging' }],
      mergingCount: 1,
    }),
    { text: null, tone: null },
  )
})

test('mergeWaitingText counts from waitingSince to generatedAt and never invents a zero', () => {
  assert.equal(
    viewModel.mergeWaitingText('2026-02-01T10:00:00Z', '2026-02-01T12:10:00Z'),
    'waiting 2 h 10 m',
  )
  assert.equal(viewModel.mergeWaitingText(null, '2026-02-01T12:10:00Z'), 'Waiting time unknown')
  assert.equal(viewModel.mergeWaitingText('not-a-time', '2026-02-01T12:10:00Z'), 'Waiting time unknown')
  assert.equal(viewModel.mergeWaitingText('2026-02-01T10:00:00Z', null), 'Waiting time unknown')
  assert.equal(viewModel.mergeWaitingText('2026-02-01T10:00:00Z', 'bad'), 'Waiting time unknown')
  assert.equal(
    viewModel.mergeWaitingText('2026-02-01T13:00:00Z', '2026-02-01T12:10:00Z'),
    'Waiting time unknown',
  )
})

test('side panel draws the merge line as cards in the Merging section with places, words, links and waiting times', async () => {
  const snapshot = mergeLineSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'Merging alpha ticket',
        repository: 'alpha',
        stage: 'merging',
        status: 'merging',
        pr: {
          number: 10,
          url: 'https://github.com/example-org/alpha/pull/10',
          state: 'open',
          checks: 'passing',
        },
      }),
      claim({
        issue: 'AA-2',
        title: 'Waiting alpha ticket',
        repository: 'alpha',
        stage: 'ci-wait',
        status: 'waiting-reviews',
        pr: {
          number: 11,
          url: 'https://evil.example/alpha/pull/11',
          state: 'open',
          checks: 'pending',
        },
      }),
      claim({
        issue: 'BB-1',
        title: 'Merging beta ticket',
        repository: 'beta',
        stage: 'merging',
        status: 'merging',
        pr: {
          number: 20,
          url: 'https://gitlab.com/example-org/beta/-/merge_requests/20',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const section = listSection(panel.dom.content, 'merging')
  assert.ok(section)
  assert.equal(elements(section).find((node) => node.tagName === 'H2').textContent, 'Merging')
  assert.equal(elements(section).find((node) => hasClass(node, 'count-badge')).textContent, '3')
  assert.equal(elements(section).some((node) => hasClass(node, 'merge-line-message')), false)
  assert.equal(elements(section).some((node) => node.tagName === 'H3'), false)
  const cards = mergeLineCards(section)
  assert.equal(cards.length, 3)
  assert.deepEqual(
    cards.map((card) => [
      elements(card).find((node) => hasClass(node, 'place')).textContent,
      elements(card).find((node) => hasClass(node, 'status-word')).textContent,
      elements(card).find((node) => hasClass(node, 'waiting')).textContent,
      elements(card).find((node) => hasClass(node, 'meta')).textContent,
    ]),
    [
      ['Place 1 of 2', 'Merging now', 'waiting 2 h', 'alpha'],
      ['Place 2 of 2', 'Waiting for review', 'waiting 1 h', 'alpha'],
      ['Place 1 of 1', 'Merging now', 'Waiting time unknown', 'beta'],
    ],
  )
  const firstWaiting = elements(cards[0]).find((node) => hasClass(node, 'waiting'))
  assert.equal(firstWaiting.getAttribute('data-kind'), 'so-far')
  const firstTitle = elements(cards[0]).find((node) => node.tagName === 'BUTTON' && hasClass(node, 'title'))
  assert.equal(firstTitle.textContent, 'Merging alpha ticket')
  assert.equal(firstTitle.getAttribute('data-focus-id'), 'merge-title|AA-1|alpha|10')
  const firstPrLink = elements(cards[0]).find(
    (node) => node.tagName === 'BUTTON' && hasClass(node, 'link') && node.textContent === 'PR #10',
  )
  assert.ok(firstPrLink)
  assert.equal(firstPrLink.getAttribute('data-focus-id'), 'merge-pr|AA-1|alpha|10')
  assert.equal(
    elements(cards[1]).some((node) => node.tagName === 'BUTTON' && node.textContent === 'PR #11'),
    false,
  )
  assert.ok(
    elements(cards[1]).some(
      (node) => node.tagName === 'SPAN' && hasClass(node, 'muted') && node.textContent === 'PR #11',
    ),
  )
  firstTitle.click()
  assert.ok(detailsIn(panel.dom.content))
  assert.match(detailsIn(panel.dom.content).textContent, /Merging alpha ticket/)

  const empty = await startPanel({
    payload: okPayload(baseSnapshot({ features: ['merge-line'], mergeLine: [] })),
  })
  const emptySection = listSection(empty.dom.content, 'merging')
  assert.equal(elements(emptySection).find((node) => hasClass(node, 'count-badge')).textContent, '0')
  const emptyMessage = elements(emptySection).find((node) => hasClass(node, 'merge-line-message'))
  assert.ok(emptyMessage)
  assert.equal(emptyMessage.textContent, 'Nothing is merging')
  assert.equal(hasClass(emptyMessage, 'muted'), true)
  assert.equal(hasClass(emptyMessage, 'merge-line-unknown'), false)
  assert.equal(mergeLineCards(emptySection).length, 0)

  const idle = await startPanel({
    payload: okPayload(
      baseSnapshot({
        features: ['merge-line'],
        mergeLine: [mergeLineEntry({ status: 'waiting', place: 1 })],
      }),
    ),
  })
  const idleSection = listSection(idle.dom.content, 'merging')
  const idleMessage = elements(idleSection).find((node) => hasClass(node, 'merge-line-message'))
  assert.equal(idleMessage.textContent, 'Nothing is merging')
  assert.equal(hasClass(idleMessage, 'muted'), true)
  assert.equal(hasClass(idleMessage, 'merge-line-unknown'), false)

  const unknown = await startPanel({
    payload: okPayload(baseSnapshot({ features: ['merge-line'], mergeLine: null })),
  })
  const unknownSection = listSection(unknown.dom.content, 'merging')
  assert.equal(elements(unknownSection).some((node) => hasClass(node, 'count-badge')), false)
  const unknownMessage = elements(unknownSection).find((node) => hasClass(node, 'merge-line-message'))
  assert.equal(unknownMessage.textContent, 'The merge line could not be read')
  assert.equal(hasClass(unknownMessage, 'merge-line-unknown'), true)
  assert.equal(hasClass(unknownMessage, 'muted'), false)
  assert.notEqual(emptyMessage.textContent, unknownMessage.textContent)
  assert.notEqual(emptyMessage.className, unknownMessage.className)

  const unsupported = await startPanel({
    payload: okPayload(baseSnapshot({ features: [], mergeLine: null })),
  })
  const unsupportedSection = listSection(unsupported.dom.content, 'merging')
  const unsupportedMessage = elements(unsupportedSection).find((node) =>
    hasClass(node, 'merge-line-message'),
  )
  assert.equal(unsupportedMessage.textContent, 'Update the factory to use this')
  assert.equal(hasClass(unsupportedMessage, 'muted'), true)

  const legacy = await startPanel({ payload: okPayload(baseSnapshot()) })
  const legacySection = listSection(legacy.dom.content, 'merging')
  const legacyMessage = elements(legacySection).find((node) => hasClass(node, 'merge-line-message'))
  assert.equal(legacyMessage.textContent, 'Update the factory to use this')
})

test('side panel merge line cards name Repository unknown and filter without renumbering', async () => {
  const snapshot = mergeLineSnapshot({
    claims: [
      claim({ issue: 'AA-1', repository: 'alpha', title: 'Alpha one' }),
      claim({ issue: 'AA-2', repository: 'alpha', title: 'Alpha two' }),
      claim({ issue: 'XX-1', repository: 'alpha', title: 'Unknown repo ticket', pr: { number: 30, url: null, state: null, checks: null } }),
    ],
    mergeLine: [
      mergeLineEntry({ issue: 'AA-1', repository: 'alpha', pr: 10, place: 1, status: 'waiting' }),
      mergeLineEntry({ issue: 'AA-2', repository: 'alpha', pr: 11, place: 2, status: 'waiting' }),
      mergeLineEntry({ issue: 'XX-1', repository: null, pr: 30, place: 1, status: 'merging' }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const section = listSection(panel.dom.content, 'merging')
  assert.deepEqual(
    elements(section)
      .filter((node) => hasClass(node, 'meta'))
      .map((node) => node.textContent),
    ['alpha', 'alpha', 'alpha'],
  )
  const unknownCard = mergeLineCards(section)[2]
  assert.equal(elements(unknownCard).find((node) => hasClass(node, 'place')).textContent, 'Place 1 of 1')
  assert.equal(elements(unknownCard).find((node) => hasClass(node, 'title')).textContent, 'Unknown repo ticket')

  panel.dom.select.value = 'alpha'
  panel.dom.select.dispatchEvent('change')
  const filteredSection = listSection(panel.dom.content, 'merging')
  assert.equal(elements(filteredSection).some((node) => node.tagName === 'H3'), false)
  const filteredCards = mergeLineCards(filteredSection)
  assert.equal(filteredCards.length, 2)
  assert.deepEqual(
    filteredCards.map((card) => elements(card).find((node) => hasClass(node, 'place')).textContent),
    ['Place 1 of 2', 'Place 2 of 2'],
  )
  assert.match(
    panel.dom.content.textContent,
    /1 merge line entry is hidden by the project filter\./,
  )
})

test('side panel merge line on stale data keeps places, words and hides waiting times', async () => {
  const snapshot = mergeLineSnapshot({
    claims: [claim({ issue: 'AA-1', repository: 'alpha', title: 'Stale merging ticket' })],
  })
  const stale = await startPanel({
    payload: {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
    },
    now: Date.parse('2026-02-01T12:05:00Z'),
  })
  const section = listSection(stale.dom.content, 'merging')
  assert.ok(section)
  const cards = mergeLineCards(section)
  assert.equal(cards.length, 3)
  assert.equal(elements(cards[0]).find((node) => hasClass(node, 'place')).textContent, 'Place 1 of 2')
  assert.equal(elements(cards[0]).find((node) => hasClass(node, 'status-word')).textContent, 'Merging now')
  assert.equal(
    elements(cards[0]).find((node) => hasClass(node, 'waiting')).getAttribute('data-kind'),
    'so-far',
  )
  assert.equal(elements(section).some((node) => hasClass(node, 'merge-line-message')), false)
  assert.match(styleSource, /body\.stale-data \[data-kind='so-far'\]\s*\{[^}]*display:\s*none/s)
})

test('board Merging column is the merge line in payload order with unmatched and leftover cards', async () => {
  const snapshot = baseSnapshot({
    features: ['merge-line'],
    claims: [
      claim({
        issue: 'REPO-1',
        repository: 'alpha',
        stage: 'merge-queue',
        status: 'merging',
        pr: { number: 10, url: 'https://github.com/example-org/alpha/pull/10', state: 'open', checks: 'passing' },
      }),
      claim({
        issue: 'REPO-1',
        repository: 'beta',
        stage: 'merge-queue',
        status: 'merging',
        pr: { number: 20, url: 'https://github.com/example-org/beta/pull/20', state: 'open', checks: 'passing' },
      }),
      claim({
        issue: 'PR-1',
        repository: 'alpha',
        stage: 'merge-queue',
        status: 'merging',
        pr: { number: 50, url: null, state: 'open', checks: 'passing' },
      }),
      claim({
        issue: 'PR-2',
        repository: 'alpha',
        stage: 'merge-queue',
        status: 'merging',
        pr: { number: 60, url: null, state: 'open', checks: 'passing' },
      }),
      claim({
        issue: 'STAGE-1',
        repository: 'alpha',
        stage: 'merging',
        status: 'merging',
        pr: { number: 70, url: null, state: 'open', checks: 'passing' },
      }),
    ],
    mergeLine: [
      mergeLineEntry({ issue: 'REPO-1', repository: 'beta', pr: 20, place: 1, status: 'merging' }),
      mergeLineEntry({ issue: 'REPO-1', repository: 'alpha', pr: 10, place: 1, status: 'merging' }),
      mergeLineEntry({ issue: 'PR-1', repository: null, pr: 999, place: 1, status: 'merging' }),
      mergeLineEntry({ issue: 'PR-2', repository: null, pr: 60, place: 1, status: 'merging' }),
    ],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const merging = model.columns.find((column) => column.key === 'merging')
  assert.ok(merging)
  assert.equal(merging.count, 6)
  assert.equal(model.mergeLine.entries.length, 4)
  assert.deepEqual(
    merging.tickets.map((ticket) => [
      ticket.key,
      ticket.repository,
      ticket.inMergeLine === true,
      ticket.inMergeLine === true ? ticket.place : null,
      ticket.inMergeLine === true ? ticket.placeTotal : null,
      ticket.prNumber,
    ]),
    [
      ['REPO-1', 'beta', true, 1, 1, 20],
      ['REPO-1', 'alpha', true, 1, 1, 10],
      ['PR-1', null, true, 1, 2, 999],
      ['PR-2', 'alpha', true, 1, 2, 60],
      ['PR-1', 'alpha', false, null, null, 50],
      ['STAGE-1', 'alpha', false, null, null, 70],
    ],
  )
  for (const column of model.columns) {
    if (column.key === 'merging') continue
    assert.deepEqual(column.tickets, [], `nothing moves into ${column.key}`)
  }
  assert.equal(merging.tickets[0].mergeStatus, 'merging')
  assert.equal(merging.tickets[0].mergeRepository, 'beta')
  assert.equal(merging.tickets[2].selectable, false)
  assert.equal(merging.tickets[2].titleMuted, true)
  assert.equal(merging.tickets[2].prNumber, 999)
  assert.equal(merging.tickets[3].mergeRepository, null)

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const columns = boardColumns(wide.dom.content)
  const mergingColumn = columns.find((column) => column.getAttribute('data-column') === 'merging')
  assert.ok(mergingColumn)
  assert.equal(
    elements(mergingColumn).find((node) => hasClass(node, 'count-badge')).textContent,
    '6',
  )
  const cards = elements(mergingColumn).filter(
    (node) => node.tagName === 'LI' && hasClass(node, 'card'),
  )
  assert.equal(cards.length, 6)
  assert.deepEqual(
    cards.map((card) => {
      const meta = elements(card).find((node) => hasClass(node, 'meta'))
      const place = elements(card).find((node) => hasClass(node, 'place'))
      return [meta.textContent.split(' ')[0], place ? place.textContent : null]
    }),
    [
      ['beta', 'Place 1 of 1'],
      ['alpha', 'Place 1 of 1'],
      ['Repository', 'Place 1 of 2'],
      ['alpha', 'Place 1 of 2'],
      ['alpha', null],
      ['alpha', null],
    ],
  )
  const mergingWords = elements(cards[0])
    .filter((node) => hasClass(node, 'status-word'))
    .map((node) => node.textContent)
  assert.ok(mergingWords.includes('Merging now'))
  assert.equal(
    elements(cards[0]).find((node) => node.tagName === 'BUTTON' && hasClass(node, 'title')).getAttribute('data-focus-id'),
    'merge-title|REPO-1|beta|20',
  )
  assert.equal(
    elements(cards[1]).find((node) => node.tagName === 'BUTTON' && hasClass(node, 'title')).getAttribute('data-focus-id'),
    'merge-title|REPO-1|alpha|10',
  )
  const unmatched = cards[2]
  const unmatchedTitle = elements(unmatched).find((node) => hasClass(node, 'title'))
  assert.equal(unmatchedTitle.tagName, 'P')
  assert.equal(unmatchedTitle.textContent, 'PR-1')
  assert.equal(elements(unmatched).some((node) => node.tagName === 'BUTTON' && hasClass(node, 'title')), false)
  assert.equal(elements(unmatched).some((node) => node.tagName === 'BUTTON' && node.textContent === 'PR #999'), false)
  assert.ok(
    elements(unmatched).some(
      (node) => node.tagName === 'SPAN' && hasClass(node, 'muted') && node.textContent === 'PR #999',
    ),
  )
  assert.equal(
    elements(unmatched).find((node) => hasClass(node, 'status-word')).textContent,
    'Merging now',
  )
  const stageCard = cards[5]
  assert.equal(elements(stageCard).some((node) => hasClass(node, 'place')), false)
  assert.equal(
    elements(stageCard).find((node) => node.tagName === 'BUTTON' && hasClass(node, 'title')).getAttribute('data-focus-id'),
    'title|STAGE-1',
  )
})

test('board on the working sample shows ENG-105 then ENG-104 only in the Merging column', async () => {
  const working = JSON.parse(
    readFileSync(new URL('./fixtures/status-working-sample.json', import.meta.url), 'utf8'),
  )
  const snapshot = shapeStatus(working)
  const model = viewModel.buildViewModel(snapshot, '')
  const byKey = {}
  model.columns.forEach((column) => {
    byKey[column.key] = column
  })
  assert.deepEqual(byKey.merging.tickets.map((ticket) => ticket.key), ['ENG-105', 'ENG-104'])
  assert.equal(byKey.merging.count, 2)
  assert.deepEqual(byKey.building.tickets.map((ticket) => ticket.key), ['ENG-101'])
  assert.deepEqual(byKey.checking.tickets, [])
  assert.deepEqual(byKey['needs-you'].tickets, [])
  for (const column of model.columns) {
    if (column.key === 'merging') continue
    assert.equal(
      column.tickets.some((ticket) => ticket.key === 'ENG-105' || ticket.key === 'ENG-104'),
      false,
      `${column.key} does not hold a merge line ticket`,
    )
  }

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const columns = boardColumns(wide.dom.content)
  const mergingColumn = columns.find((column) => column.getAttribute('data-column') === 'merging')
  assert.ok(mergingColumn)
  assert.equal(
    elements(mergingColumn).find((node) => hasClass(node, 'count-badge')).textContent,
    '2',
  )
  const cards = elements(mergingColumn).filter(
    (node) => node.tagName === 'LI' && hasClass(node, 'card'),
  )
  assert.equal(cards.length, 2)
  assert.deepEqual(
    cards.map((card) => {
      const title = elements(card).find((node) => hasClass(node, 'title'))
      const statusWords = elements(card)
        .filter((node) => hasClass(node, 'status-word'))
        .map((node) => node.textContent)
      return [
        title.textContent,
        title.getAttribute('data-focus-id'),
        elements(card).find((node) => hasClass(node, 'place')).textContent,
        statusWords,
      ]
    }),
    [
      [
        'Prevent duplicate order confirmation emails',
        'merge-title|ENG-105|storefront|204',
        'Place 1 of 2',
        ['Merging now', 'Waiting for review'],
      ],
      [
        'Add saved address selector to checkout',
        'merge-title|ENG-104|storefront|203',
        'Place 2 of 2',
        ['Waiting for review'],
      ],
    ],
  )
  const checkingColumn = columns.find((column) => column.getAttribute('data-column') === 'checking')
  assert.equal(
    elements(checkingColumn).find((node) => hasClass(node, 'count-badge')).textContent,
    '0',
  )
  assert.equal(hasClass(checkingColumn, 'board-column-empty'), false)
  assert.equal(
    elements(checkingColumn).some((node) => node.textContent === 'No tickets'),
    false,
  )
  assert.equal(
    elements(checkingColumn).some(
      (node) => hasClass(node, 'column-empty') && node.textContent === 'Nothing here right now',
    ),
    true,
  )
  for (const column of columns) {
    if (column.getAttribute('data-column') === 'merging') continue
    assert.doesNotMatch(column.textContent, /ENG-105|ENG-104/)
  }
})

test('board Merging column shows the merge line message and hides entries under the repository filter', async () => {
  const unsupported = await startPanel({
    payload: okPayload(baseSnapshot({ features: [] })),
    surface: 'editor',
  })
  let merging = boardColumns(unsupported.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  let note = elements(merging).find((node) => hasClass(node, 'column-note') && !hasClass(node, 'merge-line-note'))
  assert.ok(note)
  assert.equal(note.textContent, 'Update the factory to use this')
  assert.equal(hasClass(note, 'muted'), true)
  assert.equal(hasClass(note, 'merge-line-unknown'), false)

  const unreadable = await startPanel({
    payload: okPayload(baseSnapshot({ features: ['merge-line'], mergeLine: null })),
    surface: 'editor',
  })
  merging = boardColumns(unreadable.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  note = elements(merging).find((node) => hasClass(node, 'column-note') && !hasClass(node, 'merge-line-note'))
  assert.equal(note.textContent, 'The merge line could not be read')
  assert.equal(hasClass(note, 'merge-line-unknown'), true)
  assert.equal(hasClass(note, 'muted'), false)

  const empty = await startPanel({
    payload: okPayload(baseSnapshot({ features: ['merge-line'], mergeLine: [] })),
    surface: 'editor',
  })
  merging = boardColumns(empty.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  note = elements(merging).find((node) => hasClass(node, 'column-note') && !hasClass(node, 'merge-line-note'))
  assert.equal(note.textContent, 'Nothing is merging')
  assert.equal(hasClass(note, 'muted'), true)

  const filteredSnapshot = mergeLineSnapshot({
    claims: [
      claim({ issue: 'AA-1', repository: 'alpha', stage: 'merging', status: 'merging' }),
      claim({ issue: 'BB-1', repository: 'beta', stage: 'merging', status: 'merging' }),
    ],
  })
  const filtered = await startPanel({ payload: okPayload(filteredSnapshot), surface: 'editor' })
  filtered.dom.select.value = 'alpha'
  filtered.dom.select.dispatchEvent('change')
  merging = boardColumns(filtered.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  assert.equal(elements(merging).some((node) => hasClass(node, 'column-note') && !hasClass(node, 'merge-line-note')), false)
  assert.equal(
    elements(merging).find((node) => hasClass(node, 'count-badge')).textContent,
    '2',
  )
  const cards = elements(merging).filter((node) => node.tagName === 'LI' && hasClass(node, 'card'))
  assert.equal(cards.length, 2)
  assert.deepEqual(
    cards.map((card) => {
      const place = elements(card).find((node) => hasClass(node, 'place'))
      const title = elements(card).find((node) => hasClass(node, 'title'))
      return [title.textContent, place ? place.textContent : null]
    }),
    [
      ['An invented ticket', 'Place 1 of 2'],
      ['AA-2', 'Place 2 of 2'],
    ],
  )
  assert.match(
    filtered.dom.content.textContent,
    /1 merge line entry is hidden by the project filter\./,
  )
})

test('board keeps old column placement and its message when mergeLine is null or missing', async () => {
  const claims = [
    claim({
      issue: 'WAIT-1',
      repository: 'alpha',
      stage: 'ci-wait',
      status: 'waiting-reviews',
      title: 'Waiting claim',
    }),
    claim({
      issue: 'MERGE-1',
      repository: 'alpha',
      stage: 'merge-queue',
      status: 'merging',
      title: 'Merging claim',
    }),
    claim({
      issue: 'OWN-1',
      repository: 'alpha',
      stage: 'awaiting-approval',
      status: 'needs-you-approve-merge',
      needsOwner: true,
      ownerAction: 'Approve the merge',
      title: 'Owner claim',
    }),
  ]
  const unreadableSnapshot = baseSnapshot({
    features: ['merge-line'],
    claims,
    mergeLine: null,
  })
  const unreadableModel = viewModel.buildViewModel(unreadableSnapshot, '')
  const unreadableColumns = {}
  unreadableModel.columns.forEach((column) => {
    unreadableColumns[column.key] = column
  })
  assert.deepEqual(unreadableColumns.checking.tickets.map((ticket) => ticket.key), ['WAIT-1'])
  assert.deepEqual(unreadableColumns.merging.tickets.map((ticket) => ticket.key), ['MERGE-1'])
  assert.deepEqual(unreadableColumns['needs-you'].tickets.map((ticket) => ticket.key), ['OWN-1'])
  for (const column of unreadableModel.columns) {
    for (const ticket of column.tickets) {
      assert.notEqual(ticket.inMergeLine, true)
      assert.equal(ticket.place, undefined)
    }
  }
  const unreadable = await startPanel({
    payload: okPayload(unreadableSnapshot),
    surface: 'editor',
  })
  const unreadableColumnsDom = boardColumns(unreadable.dom.content)
  const unreadableChecking = unreadableColumnsDom.find(
    (column) => column.getAttribute('data-column') === 'checking',
  )
  assert.match(unreadableChecking.textContent, /Waiting claim/)
  const unreadableMerging = unreadableColumnsDom.find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  assert.match(unreadableMerging.textContent, /Merging claim/)
  assert.equal(
    elements(unreadableMerging).find((node) => hasClass(node, 'column-note') && !hasClass(node, 'merge-line-note')).textContent,
    'The merge line could not be read',
  )

  const missingSnapshot = baseSnapshot({ features: [], claims })
  const missing = await startPanel({ payload: okPayload(missingSnapshot), surface: 'editor' })
  const missingColumns = boardColumns(missing.dom.content)
  const missingChecking = missingColumns.find(
    (column) => column.getAttribute('data-column') === 'checking',
  )
  assert.match(missingChecking.textContent, /Waiting claim/)
  const missingMerging = missingColumns.find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  assert.match(missingMerging.textContent, /Merging claim/)
  assert.equal(
    elements(missingMerging).find((node) => hasClass(node, 'column-note') && !hasClass(node, 'merge-line-note')).textContent,
    'Update the factory to use this',
  )
  const missingNeedsYou = missingColumns.find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.match(missingNeedsYou.textContent, /Owner claim/)
})

test('board merge line card takes the entry PR number when the matched claim has none and keeps only a link for that number', async () => {
  const snapshot = mergeLineSnapshot({
    claims: [
      claim({
        issue: 'N-1',
        repository: 'alpha',
        title: 'Number from entry',
        stage: 'merging',
        status: 'merging',
        pr: {
          number: null,
          url: 'https://github.com/example-org/alpha/pull/10',
          state: 'open',
          checks: 'passing',
        },
      }),
      claim({
        issue: 'N-2',
        repository: 'alpha',
        title: 'Link for another number',
        stage: 'merging',
        status: 'merging',
        pr: {
          number: null,
          url: 'https://github.com/example-org/alpha/pull/99',
          state: 'open',
          checks: 'passing',
        },
      }),
      claim({
        issue: 'N-3',
        repository: 'alpha',
        title: 'Link on an unknown host',
        stage: 'merging',
        status: 'merging',
        pr: {
          number: null,
          url: 'https://unknown.example/alpha/pull/12',
          state: 'open',
          checks: 'passing',
        },
      }),
      claim({
        issue: 'K-1',
        repository: 'alpha',
        title: 'Known number and link',
        stage: 'merging',
        status: 'merging',
        pr: {
          number: 13,
          url: 'https://github.com/example-org/alpha/pull/13',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
    mergeLine: [
      mergeLineEntry({ issue: 'N-1', repository: 'alpha', pr: 10, place: 1, status: 'merging' }),
      mergeLineEntry({ issue: 'N-2', repository: 'alpha', pr: 11, place: 2, status: 'waiting' }),
      mergeLineEntry({ issue: 'N-3', repository: 'alpha', pr: 12, place: 3, status: 'waiting' }),
      mergeLineEntry({ issue: 'K-1', repository: 'alpha', pr: 13, place: 4, status: 'waiting' }),
    ],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const merging = model.columns.find((column) => column.key === 'merging')
  const tickets = new Map(merging.tickets.map((ticket) => [ticket.key, ticket]))
  assert.equal(tickets.get('N-1').prNumber, 10)
  assert.equal(tickets.get('N-1').prUrl, 'https://github.com/example-org/alpha/pull/10')
  assert.equal(tickets.get('N-2').prNumber, 11)
  assert.equal(tickets.get('N-2').prUrl, null)
  assert.equal(tickets.get('N-3').prNumber, 12)
  assert.equal(tickets.get('N-3').prUrl, 'https://unknown.example/alpha/pull/12')
  assert.equal(tickets.get('K-1').prNumber, 13)
  assert.equal(tickets.get('K-1').prUrl, 'https://github.com/example-org/alpha/pull/13')
  const sideModel = model.mergeLine.entries
  assert.deepEqual(
    sideModel.map((entry) => [entry.key, entry.prNumber, entry.prUrl]),
    [
      ['N-1', 10, 'https://github.com/example-org/alpha/pull/10'],
      ['N-2', 11, null],
      ['N-3', 12, 'https://unknown.example/alpha/pull/12'],
      ['K-1', 13, 'https://github.com/example-org/alpha/pull/13'],
    ],
  )

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const mergingColumn = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  const card = (key) => cardByKey(mergingColumn, key)
  const numberFromEntry = card('N-1')
  const numberLink = elements(numberFromEntry).find(
    (node) => node.tagName === 'BUTTON' && node.textContent === 'PR #10',
  )
  assert.ok(numberLink, 'board shows PR #10 as a link from the claim link for PR 10')
  assert.equal(numberLink.getAttribute('data-focus-id'), 'merge-pr|N-1|alpha|10')
  numberLink.click()
  assert.deepEqual(
    wide.hostCalls.map((call) => [call.name, call.args.url]),
    [['shell.openExternal', 'https://github.com/example-org/alpha/pull/10']],
  )

  const otherNumber = card('N-2')
  assert.equal(
    elements(otherNumber).some((node) => node.tagName === 'BUTTON' && node.textContent === 'PR #11'),
    false,
  )
  assert.equal(
    elements(otherNumber).some((node) => node.tagName === 'BUTTON' && node.textContent === 'Pull request'),
    false,
  )
  assert.ok(
    elements(otherNumber).some(
      (node) => node.tagName === 'SPAN' && hasClass(node, 'muted') && node.textContent === 'PR #11',
    ),
  )

  const unknownHost = card('N-3')
  assert.equal(
    elements(unknownHost).some((node) => node.tagName === 'BUTTON' && node.textContent === 'PR #12'),
    false,
  )
  assert.ok(
    elements(unknownHost).some(
      (node) => node.tagName === 'SPAN' && hasClass(node, 'muted') && node.textContent === 'PR #12',
    ),
  )

  const knownNumber = card('K-1')
  assert.ok(
    elements(knownNumber).some(
      (node) => node.tagName === 'BUTTON' && node.textContent === 'PR #13',
    ),
  )

  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const section = mergeLineSection(panel.dom.content)
  const sideCards = mergeLineCards(section)
  assert.ok(
    elements(sideCards[0]).some(
      (node) => node.tagName === 'BUTTON' && node.textContent === 'PR #10',
    ),
  )
  assert.equal(
    elements(sideCards[1]).some(
      (node) => node.tagName === 'BUTTON' && node.textContent === 'PR #11',
    ),
    false,
  )
  assert.ok(
    elements(sideCards[1]).some(
      (node) => node.tagName === 'SPAN' && node.textContent === 'PR #11',
    ),
  )

  const out = mergeLineSnapshot({
    claims: snapshot.claims,
    mergeLine: [],
  })
  const entering = await startPanel({
    payloads: [okPayload(out), okPayload(snapshot), okPayload(out)],
    surface: 'editor',
  })
  focusById(entering.dom.content, 'title|N-1').focus()
  entering.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(entering), 'merge-title|N-1|alpha|10')
  assert.ok(focusById(entering.dom.content, 'merge-pr|N-1|alpha|10'))
  entering.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(entering), 'title|N-1')

  const linkEntering = await startPanel({
    payloads: [okPayload(out), okPayload(snapshot)],
    surface: 'editor',
  })
  const listPrFocus = 'Pull request|https://github.com/example-org/alpha/pull/10'
  focusById(linkEntering.dom.content, listPrFocus).focus()
  linkEntering.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(linkEntering), 'merge-pr|N-1|alpha|10')
})

test('merge line entries without claims count as active work without double counting matched claims or queue entries', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const lineOnly = mergeLineSnapshot({
    claims: [],
    ownerQueue: [],
    mergeLine: [
      mergeLineEntry({ issue: 'L-1', repository: 'alpha', pr: 10, place: 1, status: 'merging' }),
      mergeLineEntry({ issue: 'L-2', repository: 'beta', pr: 20, place: 1, status: 'waiting' }),
    ],
  })
  const model = viewModel.buildViewModel(lineOnly, '')
  assert.equal(model.activeBeforeFilter, 2)
  assert.equal(model.activeAfterFilter, 2)
  assert.equal(statusBarItemFor(okPayload(lineOnly), now).text, 'Factory 2/4, 0 need you')
  const page = await startPanel({ payload: okPayload(lineOnly), now })
  assert.doesNotMatch(page.dom.notices.textContent, /Nothing active/)
  assert.doesNotMatch(page.dom.notices.textContent, /no work in progress/)
  assert.match(mergeLineSection(page.dom.content).textContent, /L-1/)

  const alphaModel = viewModel.buildViewModel(lineOnly, 'alpha')
  assert.equal(alphaModel.activeBeforeFilter, 2)
  assert.equal(alphaModel.activeAfterFilter, 1)
  page.dom.select.value = 'alpha'
  page.dom.select.dispatchEvent('change')
  assert.doesNotMatch(page.dom.notices.textContent, /Nothing active/)
  assert.doesNotMatch(page.dom.notices.textContent, /no work in progress/)
  assert.match(mergeLineSection(page.dom.content).textContent, /L-1/)
  assert.doesNotMatch(mergeLineSection(page.dom.content).textContent, /L-2/)

  const betaOnly = mergeLineSnapshot({
    claims: [],
    ownerQueue: [],
    mergeLine: [
      mergeLineEntry({ issue: 'L-2', repository: 'beta', pr: 20, place: 1, status: 'waiting' }),
    ],
  })
  const hiddenModel = viewModel.buildViewModel(betaOnly, 'alpha')
  assert.equal(hiddenModel.activeBeforeFilter, 1)
  assert.equal(hiddenModel.activeAfterFilter, 0)
  const hidden = await startPanel({ payload: okPayload(betaOnly), now })
  hidden.dom.select.value = 'alpha'
  hidden.dom.select.dispatchEvent('change')
  assert.match(hidden.dom.notices.textContent, /Nothing active in this project\./)
  assert.match(
    hidden.dom.content.textContent,
    /1 merge line entry is hidden by the project filter\./,
  )

  const matched = mergeLineSnapshot({
    claims: [
      claim({ issue: 'M-1', repository: 'alpha', stage: 'merging', status: 'merging' }),
    ],
    ownerQueue: [],
    mergeLine: [
      mergeLineEntry({ issue: 'M-1', repository: 'alpha', pr: 10, place: 1, status: 'merging' }),
    ],
  })
  const matchedModel = viewModel.buildViewModel(matched, '')
  assert.equal(matchedModel.activeBeforeFilter, 1)
  assert.equal(matchedModel.activeAfterFilter, 1)

  const mixed = mergeLineSnapshot({
    claims: [
      claim({ issue: 'M-1', repository: 'alpha', stage: 'merging', status: 'merging' }),
    ],
    ownerQueue: [],
    mergeLine: [
      mergeLineEntry({ issue: 'M-1', repository: 'alpha', pr: 10, place: 1, status: 'merging' }),
      mergeLineEntry({ issue: 'U-1', repository: 'alpha', pr: 11, place: 2, status: 'waiting' }),
    ],
  })
  assert.equal(viewModel.buildViewModel(mixed, '').activeBeforeFilter, 2)
  assert.equal(viewModel.buildViewModel(mixed, '').activeAfterFilter, 2)
  assert.equal(viewModel.buildViewModel(mixed, 'beta').activeBeforeFilter, 2)
  assert.equal(viewModel.buildViewModel(mixed, 'beta').activeAfterFilter, 0)

  const queueOnly = mergeLineSnapshot({
    claims: [],
    ownerQueue: [
      {
        type: 'approve-merge',
        issue: 'Q-1',
        title: 'Queue line ticket',
        since: null,
        url: null,
      },
    ],
    mergeLine: [
      mergeLineEntry({ issue: 'Q-1', repository: 'alpha', pr: 42, place: 1, status: 'merging' }),
    ],
  })
  const queueModel = viewModel.buildViewModel(queueOnly, '')
  assert.equal(queueModel.activeBeforeFilter, 1)
  assert.equal(queueModel.activeAfterFilter, 1)
  assert.equal(viewModel.buildViewModel(queueOnly, 'alpha').activeAfterFilter, 1)

  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  assert.match(
    readme,
    /merge line entries without a claim count as active work/i,
  )
})

test('an owner queue entry for a finished ticket counts once as active work', () => {
  const finished = claim({ issue: 'D-1', stage: 'done', status: 'done', repository: 'alpha' })
  const queueEntry = (issue) => ({
    type: 'needs-owner',
    issue,
    title: 'Queue ticket',
    since: null,
    url: null,
  })
  const cases = [
    [
      'finished claim only, empty owner queue',
      baseSnapshot({ claims: [finished], ownerQueue: [] }),
      0,
    ],
    [
      'finished claim and two owner queue entries for D-1',
      baseSnapshot({ claims: [finished], ownerQueue: [queueEntry('D-1'), queueEntry('D-1')] }),
      1,
    ],
    [
      'finished claim, owner queue entries for D-1 and unclaimed Q-9',
      baseSnapshot({ claims: [finished], ownerQueue: [queueEntry('D-1'), queueEntry('Q-9')] }),
      2,
    ],
    [
      'finished claim, one owner queue entry and one merge line entry for D-1',
      mergeLineSnapshot({
        claims: [finished],
        ownerQueue: [queueEntry('D-1')],
        mergeLine: [
          mergeLineEntry({ issue: 'D-1', repository: 'alpha', pr: 10, place: 1, status: 'merging' }),
        ],
      }),
      1,
    ],
  ]
  for (const [label, snapshot, expected] of cases) {
    const model = viewModel.buildViewModel(snapshot, '')
    assert.equal(model.activeBeforeFilter, expected, `${label}: activeBeforeFilter`)
    assert.equal(model.activeAfterFilter, expected, `${label}: activeAfterFilter`)
  }
})

test('a missing status command with older data names the command in the banner and never says Factory not installed', async () => {
  const now = Date.parse('2026-02-01T12:10:00Z')
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1', title: 'Older ticket' })] })

  const withLastGood = await startPanel({
    payload: {
      state: 'missing-command',
      reason: 'spawn-failed',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
    },
    now,
  })
  const refreshed = await startPanel({
    payloads: [
      okPayload(snapshot),
      {
        state: 'missing-command',
        reason: 'missing',
        readAt: '2026-02-01T12:05:00Z',
        snapshot: null,
        lastGood: null,
      },
    ],
    now,
  })
  refreshed.dom.refresh.click()
  await flush()

  for (const [label, panel] of [
    ['missing-command with lastGood', withLastGood],
    ['missing-command after a good first read', refreshed],
  ]) {
    const staleBoxes = elements(panel.dom.notices).filter((node) => hasClass(node, 'notice-stale'))
    assert.equal(staleBoxes.length, 1, `${label}: one notice-stale box`)
    assert.match(
      staleBoxes[0].textContent,
      /^Out of date\. The factory's status command was not found\. Showing data from .+\.$/,
      `${label}: banner wording`,
    )
    assert.doesNotMatch(panel.dom.notices.textContent, /Factory not installed/, `${label}: notices`)
    assert.equal(
      elements(panel.dom.notices).some((node) => hasClass(node, 'notice-not-installed')),
      false,
      `${label}: no notice-not-installed box`,
    )
    assert.ok(cardByKey(panel.dom.content, 'AA-1'), `${label}: older ticket card still shown`)
  }

  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  assert.match(readme, /deliberately does not say/)
})

test('merge line and list cards keep separate focus ids without place and refresh and Back return to the card opened or focused', async () => {
  const claims = [
    claim({
      issue: 'AA-1',
      repository: 'alpha',
      title: 'Both cards ticket',
      stage: 'dev',
      status: 'working',
      pr: {
        number: 10,
        url: 'https://github.com/example-org/alpha/pull/10',
        state: 'open',
        checks: 'passing',
      },
    }),
  ]
  const placeOne = mergeLineSnapshot({
    claims,
    mergeLine: [
      mergeLineEntry({
        issue: 'AA-1',
        repository: 'alpha',
        pr: 10,
        place: 1,
        status: 'merging',
      }),
      mergeLineEntry({
        issue: 'ZZ-1',
        repository: 'alpha',
        pr: 9,
        place: 2,
        status: 'waiting',
      }),
    ],
  })
  const placeTwo = mergeLineSnapshot({
    claims,
    mergeLine: [
      mergeLineEntry({
        issue: 'ZZ-1',
        repository: 'alpha',
        pr: 9,
        place: 1,
        status: 'merging',
      }),
      mergeLineEntry({
        issue: 'AA-1',
        repository: 'alpha',
        pr: 10,
        place: 2,
        status: 'waiting',
      }),
    ],
  })
  const mergeTitleId = 'merge-title|AA-1|alpha|10'
  const mergePrId = 'merge-pr|AA-1|alpha|10'
  const byFocusId = (content, id) =>
    elements(content).find((node) => node.getAttribute('data-focus-id') === id)

  const side = await startPanel({
    payloads: [
      okPayload(placeOne),
      okPayload(placeTwo),
      okPayload(placeOne),
      okPayload(placeTwo),
      okPayload(placeOne),
      okPayload(placeTwo),
    ],
    surface: 'panel',
  })
  const mergeButton = byFocusId(side.dom.content, mergeTitleId)
  assert.ok(mergeButton)
  assert.equal(mergeButton.textContent, 'Both cards ticket')
  assert.equal(byFocusId(side.dom.content, 'title|AA-1'), undefined)
  assert.equal(
    elements(side.dom.content).filter((node) => node.getAttribute('data-ticket-key') === 'AA-1').length,
    1,
    'the side panel draws the merge line ticket once',
  )
  assert.equal(byFocusId(side.dom.content, mergePrId).textContent, 'PR #10')
  assert.equal(
    byFocusId(side.dom.content, 'PR #10|https://github.com/example-org/alpha/pull/10'),
    undefined,
  )

  byFocusId(side.dom.content, mergeTitleId).focus()
  side.dom.refresh.click()
  await flush()
  assert.equal(side.dom.document.activeElement, byFocusId(side.dom.content, mergeTitleId))

  byFocusId(side.dom.content, mergeTitleId).click()
  assert.ok(detailsIn(side.dom.content))
  side.dom.refresh.click()
  await flush()
  assert.ok(detailsIn(side.dom.content))
  backButtonIn(side.dom.content).click()
  assert.equal(side.dom.document.activeElement, byFocusId(side.dom.content, mergeTitleId))

  byFocusId(side.dom.content, mergePrId).focus()
  side.dom.refresh.click()
  await flush()
  assert.equal(side.dom.document.activeElement, byFocusId(side.dom.content, mergePrId))

  const wide = await startPanel({
    payloads: [
      okPayload(placeOne),
      okPayload(placeTwo),
      okPayload(placeOne),
      okPayload(placeTwo),
      okPayload(placeOne),
      okPayload(placeTwo),
    ],
    surface: 'editor',
  })
  const boardCard = byFocusId(wide.dom.content, mergeTitleId)
  assert.ok(boardCard)
  boardCard.focus()
  wide.dom.refresh.click()
  await flush()
  const refreshedBoardCard = byFocusId(wide.dom.content, mergeTitleId)
  assert.equal(wide.dom.document.activeElement, refreshedBoardCard)
  assert.equal(refreshedBoardCard._focusOptions && refreshedBoardCard._focusOptions.preventScroll, true)
  const mergeCardAfter = elements(wide.dom.content).find(
    (node) =>
      node.tagName === 'LI' &&
      elements(node).some((child) => child.getAttribute('data-focus-id') === mergeTitleId),
  )
  assert.match(mergeCardAfter.textContent, /Place 2 of 2/)

  refreshedBoardCard.click()
  assert.ok(detailsIn(wide.dom.content))
  wide.dom.refresh.click()
  await flush()
  assert.ok(detailsIn(wide.dom.content))
  buttonByText(wide.dom.content, 'Close').click()
  const returnedBoardCard = byFocusId(wide.dom.content, mergeTitleId)
  assert.equal(wide.dom.document.activeElement, returnedBoardCard)
  assert.equal(returnedBoardCard._focusOptions && returnedBoardCard._focusOptions.preventScroll, true)
  const returnedCard = elements(wide.dom.content).find(
    (node) =>
      node.tagName === 'LI' &&
      elements(node).some((child) => child.getAttribute('data-focus-id') === mergeTitleId),
  )
  assert.match(returnedCard.textContent, /Place 1 of 2/)

  byFocusId(wide.dom.content, mergePrId).focus()
  wide.dom.refresh.click()
  await flush()
  assert.equal(wide.dom.document.activeElement, byFocusId(wide.dom.content, mergePrId))
  byFocusId(wide.dom.content, 'merge-ticket|AA-1|alpha|10').focus()
  wide.dom.refresh.click()
  await flush()
  assert.equal(
    wide.dom.document.activeElement,
    byFocusId(wide.dom.content, 'merge-ticket|AA-1|alpha|10'),
  )
})

test('every data-focus-id on the page with a ticket in the line and in a list group is unique and keeps focus through refresh', async () => {
  const snapshot = mergeLineSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        repository: 'alpha',
        title: 'Both cards ticket',
        stage: 'dev',
        status: 'working',
        pr: {
          number: 10,
          url: 'https://github.com/example-org/alpha/pull/10',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
    mergeLine: [
      mergeLineEntry({
        issue: 'AA-1',
        repository: 'alpha',
        pr: 10,
        place: 1,
        status: 'merging',
      }),
    ],
  })
  for (const surface of ['panel', 'editor']) {
    const page = await startPanel({ payloads: [okPayload(snapshot)], surface })
    if (surface === 'panel') {
      assert.ok(mergeLineSection(page.dom.content), 'the side panel shows the Merging section')
      assert.equal(
        elements(page.dom.content).filter((node) => node.getAttribute('data-ticket-key') === 'AA-1').length,
        1,
        'the side panel shows the merge line ticket once',
      )
    } else {
      const merging = boardColumns(page.dom.content).find(
        (column) => column.getAttribute('data-column') === 'merging',
      )
      assert.ok(cardByKey(merging, 'AA-1'))
    }
    const focusNodes = elements(page.dom.document.body).filter(
      (node) => node.getAttribute('data-focus-id') !== null,
    )
    assert.ok(focusNodes.length > 0, `${surface} has focusable controls`)
    const ids = focusNodes.map((node) => node.getAttribute('data-focus-id'))
    assert.equal(
      new Set(ids).size,
      ids.length,
      `${surface} focus ids are unique: ${ids.join(', ')}`,
    )
    for (const id of ids) {
      const node = elements(page.dom.document.body).find(
        (candidate) => candidate.getAttribute('data-focus-id') === id,
      )
      assert.ok(node, `${surface} ${id} is on the page`)
      node.focus()
      page.dom.refresh.click()
      await flush()
      const refreshed = elements(page.dom.document.body).find(
        (candidate) => candidate.getAttribute('data-focus-id') === id,
      )
      assert.ok(refreshed, `${surface} ${id} is still on the page after refresh`)
      assert.equal(
        page.dom.document.activeElement,
        refreshed,
        `${surface} focus survives refresh on ${id}`,
      )
    }
  }
})

function focusById(content, focusId) {
  return elements(content).find((node) => node.getAttribute('data-focus-id') === focusId)
}

function activeFocusId(panel) {
  const active = panel.dom.document.activeElement
  return active ? active.getAttribute('data-focus-id') : null
}

test('side panel merge line focus falls back to the same control on the list card and keeps exact matches', async () => {
  const baseClaim = {
    issue: 'AA-1',
    repository: 'alpha',
    title: 'Line ticket',
    stage: 'dev',
    status: 'working',
    pr: {
      number: 10,
      url: 'https://github.com/example-org/alpha/pull/10',
      state: 'open',
      checks: 'passing',
    },
  }
  const snapshot = (mergeLine, claimOverrides = {}) =>
    baseSnapshot({
      features: ['ticket-detail', 'merge-line'],
      claims: [claim({ ...baseClaim, ...claimOverrides })],
      mergeLine,
    })
  const out = snapshot([])
  const inLine = snapshot([
    mergeLineEntry({
      issue: 'AA-1',
      repository: 'alpha',
      pr: 10,
      place: 1,
      status: 'merging',
    }),
  ])
  const inLinePlaceTwo = snapshot([
    mergeLineEntry({
      issue: 'ZZ-1',
      repository: 'alpha',
      pr: 9,
      place: 1,
      status: 'merging',
      waitingSince: null,
    }),
    mergeLineEntry({
      issue: 'AA-1',
      repository: 'alpha',
      pr: 10,
      place: 2,
      status: 'waiting',
    }),
  ])
  const outWithoutPr = snapshot([], {
    pr: { number: null, url: null, state: null, checks: null },
  })
  const mergeTitleId = 'merge-title|AA-1|alpha|10'
  const mergePrId = 'merge-pr|AA-1|alpha|10'
  const listTitleId = 'title|AA-1'
  const listTicketId = 'AA-1|https://linear.app/example/issue/AA-1'
  const listPrId = 'PR #10|https://github.com/example-org/alpha/pull/10'

  const leaveTitle = await startPanel({
    payloads: [okPayload(inLine), okPayload(out)],
    surface: 'panel',
  })
  focusById(leaveTitle.dom.content, mergeTitleId).focus()
  leaveTitle.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(leaveTitle), listTitleId)

  const leavePr = await startPanel({
    payloads: [okPayload(inLine), okPayload(out)],
    surface: 'panel',
  })
  focusById(leavePr.dom.content, mergePrId).focus()
  leavePr.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(leavePr), listPrId)

  const leavePrWithoutListLink = await startPanel({
    payloads: [okPayload(inLine), okPayload(outWithoutPr)],
    surface: 'panel',
  })
  focusById(leavePrWithoutListLink.dom.content, mergePrId).focus()
  leavePrWithoutListLink.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(leavePrWithoutListLink), listTitleId)

  const placeChangeTitle = await startPanel({
    payloads: [okPayload(inLine), okPayload(inLinePlaceTwo)],
    surface: 'panel',
  })
  focusById(placeChangeTitle.dom.content, mergeTitleId).focus()
  placeChangeTitle.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(placeChangeTitle), mergeTitleId)
  assert.match(focusById(placeChangeTitle.dom.content, mergeTitleId).parentNode.parentNode.textContent, /Place 2 of 2/)

  const placeChangePr = await startPanel({
    payloads: [okPayload(inLine), okPayload(inLinePlaceTwo)],
    surface: 'panel',
  })
  focusById(placeChangePr.dom.content, mergePrId).focus()
  placeChangePr.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(placeChangePr), mergePrId)

  const enterExact = await startPanel({
    payloads: [okPayload(out), okPayload(inLine), okPayload(inLine), okPayload(inLine)],
    surface: 'panel',
  })
  focusById(enterExact.dom.content, listTitleId).focus()
  enterExact.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(enterExact), mergeTitleId)
  focusById(enterExact.dom.content, 'merge-ticket|AA-1|alpha|10').focus()
  enterExact.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(enterExact), 'merge-ticket|AA-1|alpha|10')
  focusById(enterExact.dom.content, mergePrId).focus()
  enterExact.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(enterExact), mergePrId)

  const backAfterLeave = await startPanel({
    payloads: [okPayload(inLine), okPayload(out)],
    surface: 'panel',
  })
  focusById(backAfterLeave.dom.content, mergeTitleId).click()
  assert.ok(detailsIn(backAfterLeave.dom.content))
  backAfterLeave.dom.refresh.click()
  await flush()
  assert.ok(detailsIn(backAfterLeave.dom.content))
  buttonByText(backAfterLeave.dom.content, 'Close').click()
  assert.equal(activeFocusId(backAfterLeave), listTitleId)
})

test('board merge line focus moves between the list card and merge card for title, ticket link and PR link', async () => {
  const baseClaim = {
    issue: 'AA-1',
    repository: 'alpha',
    title: 'Line ticket',
    stage: 'dev',
    status: 'working',
    issueUrl: 'https://linear.app/example/issue/AA-1',
    pr: {
      number: 10,
      url: 'https://github.com/example-org/alpha/pull/10',
      state: 'open',
      checks: 'passing',
    },
  }
  const snapshot = (mergeLine) =>
    baseSnapshot({
      features: ['ticket-detail', 'merge-line'],
      claims: [claim(baseClaim)],
      mergeLine,
    })
  const out = snapshot([])
  const inLine = snapshot([
    mergeLineEntry({
      issue: 'AA-1',
      repository: 'alpha',
      pr: 10,
      place: 1,
      status: 'merging',
    }),
  ])
  const inLinePlaceTwo = snapshot([
    mergeLineEntry({
      issue: 'ZZ-1',
      repository: 'alpha',
      pr: 9,
      place: 1,
      status: 'merging',
      waitingSince: null,
    }),
    mergeLineEntry({
      issue: 'AA-1',
      repository: 'alpha',
      pr: 10,
      place: 2,
      status: 'waiting',
    }),
  ])
  const listTitleId = 'title|AA-1'
  const listTicketId = 'AA-1|https://linear.app/example/issue/AA-1'
  const listPrId = 'PR #10|https://github.com/example-org/alpha/pull/10'
  const mergeTitleId = 'merge-title|AA-1|alpha|10'
  const mergeTicketId = 'merge-ticket|AA-1|alpha|10'
  const mergePrId = 'merge-pr|AA-1|alpha|10'
  const controls = [
    [listTitleId, mergeTitleId],
    [listTicketId, mergeTicketId],
    [listPrId, mergePrId],
  ]

  for (const [listId, mergeId] of controls) {
    const entering = await startPanel({
      payloads: [okPayload(out), okPayload(inLine)],
      surface: 'editor',
    })
    focusById(entering.dom.content, listId).focus()
    entering.dom.refresh.click()
    await flush()
    assert.equal(activeFocusId(entering), mergeId, `entering the line from ${listId}`)

    const leaving = await startPanel({
      payloads: [okPayload(inLine), okPayload(out)],
      surface: 'editor',
    })
    focusById(leaving.dom.content, mergeId).focus()
    leaving.dom.refresh.click()
    await flush()
    assert.equal(activeFocusId(leaving), listId, `leaving the line from ${mergeId}`)
  }

  const placeTitle = await startPanel({
    payloads: [okPayload(inLine), okPayload(inLinePlaceTwo)],
    surface: 'editor',
  })
  focusById(placeTitle.dom.content, mergeTitleId).focus()
  placeTitle.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(placeTitle), mergeTitleId)

  const placeTicket = await startPanel({
    payloads: [okPayload(inLine), okPayload(inLinePlaceTwo)],
    surface: 'editor',
  })
  focusById(placeTicket.dom.content, mergeTicketId).focus()
  placeTicket.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(placeTicket), mergeTicketId)

  const placePr = await startPanel({
    payloads: [okPayload(inLine), okPayload(inLinePlaceTwo)],
    surface: 'editor',
  })
  focusById(placePr.dom.content, mergePrId).focus()
  placePr.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(placePr), mergePrId)

  const enterThenBack = await startPanel({
    payloads: [okPayload(out), okPayload(inLine)],
    surface: 'editor',
  })
  focusById(enterThenBack.dom.content, listTitleId).click()
  assert.ok(detailsIn(enterThenBack.dom.content))
  enterThenBack.dom.refresh.click()
  await flush()
  assert.ok(detailsIn(enterThenBack.dom.content))
  buttonByText(enterThenBack.dom.content, 'Close').click()
  assert.equal(activeFocusId(enterThenBack), mergeTitleId)

  const leaveThenBack = await startPanel({
    payloads: [okPayload(inLine), okPayload(out)],
    surface: 'editor',
  })
  focusById(leaveThenBack.dom.content, mergeTitleId).click()
  assert.ok(detailsIn(leaveThenBack.dom.content))
  leaveThenBack.dom.refresh.click()
  await flush()
  assert.ok(detailsIn(leaveThenBack.dom.content))
  buttonByText(leaveThenBack.dom.content, 'Close').click()
  assert.equal(activeFocusId(leaveThenBack), listTitleId)

  const placeThenBack = await startPanel({
    payloads: [okPayload(inLine), okPayload(inLinePlaceTwo)],
    surface: 'editor',
  })
  focusById(placeThenBack.dom.content, mergeTitleId).click()
  assert.ok(detailsIn(placeThenBack.dom.content))
  placeThenBack.dom.refresh.click()
  await flush()
  assert.ok(detailsIn(placeThenBack.dom.content))
  buttonByText(placeThenBack.dom.content, 'Close').click()
  assert.equal(activeFocusId(placeThenBack), mergeTitleId)

  const sameKeyLine = snapshot([
    mergeLineEntry({
      issue: 'AA-1',
      repository: 'beta',
      pr: 20,
      place: 1,
      status: 'merging',
      waitingSince: null,
    }),
    mergeLineEntry({
      issue: 'AA-1',
      repository: 'alpha',
      pr: 10,
      place: 1,
      status: 'merging',
    }),
  ])
  const sameKeyEnter = await startPanel({
    payloads: [okPayload(out), okPayload(sameKeyLine)],
    surface: 'editor',
  })
  focusById(sameKeyEnter.dom.content, listTitleId).focus()
  sameKeyEnter.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(sameKeyEnter), mergeTitleId)

  const sameKeyBack = await startPanel({
    payloads: [okPayload(out), okPayload(sameKeyLine)],
    surface: 'editor',
  })
  focusById(sameKeyBack.dom.content, listTitleId).click()
  sameKeyBack.dom.refresh.click()
  await flush()
  buttonByText(sameKeyBack.dom.content, 'Close').click()
  assert.equal(activeFocusId(sameKeyBack), mergeTitleId)

  const sameKeyLeave = await startPanel({
    payloads: [okPayload(sameKeyLine), okPayload(out)],
    surface: 'editor',
  })
  focusById(sameKeyLeave.dom.content, mergeTitleId).focus()
  sameKeyLeave.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(sameKeyLeave), listTitleId)
})

test('a ticket that needs approval and is approved into the merge line returns focus on Back', async () => {
  const baseClaim = {
    issue: 'AP-1',
    repository: 'alpha',
    title: 'Approval ticket',
    stage: 'awaiting-approval',
    status: 'needs-you-approve-merge',
    needsOwner: true,
    ownerAction: 'Approve the merge',
    review: { route: 'bot', verdict: null, approved: false, waitUntil: null },
    issueUrl: 'https://linear.app/example/issue/AP-1',
    pr: {
      number: 30,
      url: 'https://github.com/example-org/alpha/pull/30',
      state: 'open',
      checks: 'passing',
    },
  }
  const waiting = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: [claim(baseClaim)],
    mergeLine: [],
  })
  const joining = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: [
      claim({
        ...baseClaim,
        status: 'merging',
        needsOwner: false,
        ownerAction: null,
        review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
      }),
    ],
    mergeLine: [
      mergeLineEntry({
        issue: 'AP-1',
        repository: 'alpha',
        pr: 30,
        place: 1,
        status: 'merging',
      }),
    ],
  })
  const mergeTitleId = 'merge-title|AP-1|alpha|30'

  const side = await startPanel({
    payloads: [okPayload(waiting), okPayload(joining)],
    surface: 'panel',
  })
  focusById(side.dom.content, 'title|AP-1').click()
  assert.ok(detailsIn(side.dom.content))
  side.dom.refresh.click()
  await flush()
  assert.ok(detailsIn(side.dom.content))
  buttonByText(side.dom.content, 'Close').click()
  assert.equal(activeFocusId(side), mergeTitleId)

  const wide = await startPanel({
    payloads: [okPayload(waiting), okPayload(joining)],
    surface: 'editor',
  })
  focusById(wide.dom.content, 'title|AP-1').click()
  assert.ok(detailsIn(wide.dom.content))
  wide.dom.refresh.click()
  await flush()
  assert.ok(detailsIn(wide.dom.content))
  buttonByText(wide.dom.content, 'Close').click()
  assert.equal(activeFocusId(wide), mergeTitleId)
})

test('merge line focus covers an entry without a claim and an entry with an unknown repository', async () => {
  const baseClaim = {
    issue: 'AA-1',
    repository: 'alpha',
    title: 'Unknown repo ticket',
    stage: 'dev',
    status: 'working',
    pr: {
      number: 10,
      url: 'https://github.com/example-org/alpha/pull/10',
      state: 'open',
      checks: 'passing',
    },
  }
  const snapshot = (mergeLine, extra = {}) =>
    baseSnapshot({
      features: ['ticket-detail', 'merge-line'],
      claims: [claim(baseClaim)],
      mergeLine,
      ...extra,
    })
  const out = snapshot([])
  const unknownRepository = snapshot([
    mergeLineEntry({
      issue: 'AA-1',
      repository: null,
      pr: 10,
      place: 1,
      status: 'merging',
      waitingSince: null,
    }),
  ])
  const unknownTitleId = 'merge-title|AA-1|unknown|10'
  const unknownPrId = 'merge-pr|AA-1|unknown|10'
  const listTitleId = 'title|AA-1'
  const listPrId = 'PR #10|https://github.com/example-org/alpha/pull/10'

  for (const surface of ['panel', 'editor']) {
    const enterTitle = await startPanel({
      payloads: [okPayload(out), okPayload(unknownRepository)],
      surface,
    })
    focusById(enterTitle.dom.content, listTitleId).focus()
    enterTitle.dom.refresh.click()
    await flush()
    assert.equal(
      activeFocusId(enterTitle),
      unknownTitleId,
      `${surface} entering with unknown repository`,
    )

    const leaveTitle = await startPanel({
      payloads: [okPayload(unknownRepository), okPayload(out)],
      surface,
    })
    focusById(leaveTitle.dom.content, unknownTitleId).focus()
    leaveTitle.dom.refresh.click()
    await flush()
    assert.equal(activeFocusId(leaveTitle), listTitleId, `${surface} leaving unknown repository`)

    const leavePr = await startPanel({
      payloads: [okPayload(unknownRepository), okPayload(out)],
      surface,
    })
    focusById(leavePr.dom.content, unknownPrId).focus()
    leavePr.dom.refresh.click()
    await flush()
    assert.equal(activeFocusId(leavePr), listPrId, `${surface} leaving unknown repository PR link`)
  }

  const queueItem = {
    type: 'approve-merge',
    issue: 'QQ-1',
    title: 'Queue ticket',
    since: null,
    url: 'https://linear.app/example/issue/QQ-1',
  }
  const queueOut = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: [],
    ownerQueue: [queueItem],
    mergeLine: [],
  })
  const queueInLine = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: [],
    ownerQueue: [queueItem],
    mergeLine: [
      mergeLineEntry({
        issue: 'QQ-1',
        repository: 'alpha',
        pr: 20,
        place: 1,
        status: 'merging',
        waitingSince: null,
      }),
    ],
  })
  const queueMergeTitleId = 'merge-title|QQ-1|alpha|20'
  for (const surface of ['panel', 'editor']) {
    const enter = await startPanel({
      payloads: [okPayload(queueOut), okPayload(queueInLine)],
      surface,
    })
    focusById(enter.dom.content, 'title|QQ-1').focus()
    enter.dom.refresh.click()
    await flush()
    assert.equal(
      activeFocusId(enter),
      queueMergeTitleId,
      `${surface} queue entry without claim entering the line`,
    )

    if (surface === 'editor') {
      const leave = await startPanel({
        payloads: [okPayload(queueInLine), okPayload(queueOut)],
        surface,
      })
      focusById(leave.dom.content, queueMergeTitleId).focus()
      leave.dom.refresh.click()
      await flush()
      assert.equal(activeFocusId(leave), 'title|QQ-1', `${surface} queue entry without claim leaving`)
    }
  }

  const unmatched = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: [],
    mergeLine: [
      mergeLineEntry({
        issue: 'ZZ-9',
        repository: 'alpha',
        pr: 99,
        place: 1,
        status: 'waiting',
        waitingSince: null,
      }),
    ],
  })
  for (const surface of ['panel', 'editor']) {
    const page = await startPanel({ payload: okPayload(unmatched), surface })
    const card = elements(page.dom.content).find(
      (node) => node.tagName === 'LI' && hasClass(node, 'card') && elements(node).some((child) => hasClass(child, 'title') && child.textContent === 'ZZ-9'),
    )
    assert.ok(card, `${surface} shows the unmatched line entry`)
    assert.equal(
      elements(card).some((node) => node.tagName === 'BUTTON' && hasClass(node, 'title')),
      false,
      `${surface} unmatched line entry has no title button`,
    )
    assert.equal(
      elements(card).some((node) => node.getAttribute('data-focus-id') !== null),
      false,
      `${surface} unmatched line entry has no focus id`,
    )
  }
})

test('merge card words do not repeat the line word and keep words with their own meaning', async () => {
  assert.deepEqual(viewModel.mergeCardWords('merging', 'Merging'), [
    { text: 'Merging now', fromTicket: false },
  ])
  assert.deepEqual(viewModel.mergeCardWords('waiting', 'Waiting for review'), [
    { text: 'Waiting for review', fromTicket: true },
  ])
  assert.deepEqual(viewModel.mergeCardWords('waiting', 'At risk'), [
    { text: 'Waiting', fromTicket: false },
    { text: 'At risk', fromTicket: true },
  ])
  assert.deepEqual(viewModel.mergeCardWords('merging', 'Approve the merge'), [
    { text: 'Merging now', fromTicket: false },
    { text: 'Approve the merge', fromTicket: true },
  ])

  const snapshot = mergeLineSnapshot({
    claims: [
      claim({
        issue: 'MERG-1',
        repository: 'alpha',
        title: 'Merging claim',
        stage: 'merging',
        status: 'merging',
      }),
      claim({
        issue: 'WAIT-1',
        repository: 'alpha',
        title: 'Waiting for review claim',
        stage: 'ci-wait',
        status: 'waiting-reviews',
      }),
      claim({
        issue: 'RISK-1',
        repository: 'alpha',
        title: 'At risk claim',
        stage: 'qa',
        status: 'at-risk',
      }),
      claim({
        issue: 'APPROVE-1',
        repository: 'alpha',
        title: 'Approve merge claim',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
      }),
    ],
    mergeLine: [
      mergeLineEntry({ issue: 'MERG-1', repository: 'alpha', pr: 10, place: 1, status: 'merging' }),
      mergeLineEntry({ issue: 'WAIT-1', repository: 'alpha', pr: 11, place: 2, status: 'waiting' }),
      mergeLineEntry({ issue: 'RISK-1', repository: 'alpha', pr: 12, place: 3, status: 'waiting' }),
      mergeLineEntry({
        issue: 'APPROVE-1',
        repository: 'alpha',
        pr: 13,
        place: 4,
        status: 'merging',
      }),
    ],
  })
  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const mergingColumn = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  const wordsFor = (key) => {
    const card = cardByKey(mergingColumn, key)
    assert.ok(card, `${key} has a Merging card`)
    return elements(card)
      .filter((node) => hasClass(node, 'status-word'))
      .map((node) => [
        node.textContent,
        hasClass(node, 'tone-owner'),
        hasClass(node, 'tone-alert'),
      ])
  }
  assert.deepEqual(wordsFor('MERG-1'), [['Merging now', false, false]])
  assert.deepEqual(wordsFor('WAIT-1'), [['Waiting for review', false, false]])
  assert.deepEqual(wordsFor('RISK-1'), [
    ['Waiting', false, false],
    ['At risk', false, true],
  ])
  assert.deepEqual(wordsFor('APPROVE-1'), [
    ['Merging now', false, false],
    ['Approve the merge', true, false],
  ])
})

test('board merge line cards keep the neutral line word and show the ticket own word in its own colour', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const scenarios = [
    {
      key: 'OWN-1',
      claim: claim({
        issue: 'OWN-1',
        repository: 'alpha',
        title: 'Owner line ticket',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
      }),
      ownWord: 'Approve the merge',
      ownTone: 'tone-owner',
      ownerNote: false,
    },
    {
      key: 'INF-1',
      claim: claim({
        issue: 'INF-1',
        repository: 'alpha',
        title: 'Inferred owner line ticket',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: false,
      }),
      ownWord: 'Approve the merge',
      ownTone: 'tone-owner',
      ownerNote: false,
    },
    {
      key: 'STUCK-1',
      claim: claim({
        issue: 'STUCK-1',
        repository: 'alpha',
        title: 'Stuck line ticket',
        stage: 'dev',
        status: 'stuck',
        needsOwner: false,
      }),
      ownWord: 'Stuck',
      ownTone: 'tone-alert',
      ownerNote: false,
    },
    {
      key: 'RISK-1',
      claim: claim({
        issue: 'RISK-1',
        repository: 'alpha',
        title: 'At risk line ticket',
        stage: 'qa',
        status: 'at-risk',
        needsOwner: false,
      }),
      ownWord: 'At risk',
      ownTone: 'tone-alert',
      ownerNote: false,
    },
  ]
  for (const item of scenarios) {
    const snapshot = mergeLineSnapshot({
      claims: [item.claim],
      mergeLine: [
        mergeLineEntry({
          issue: item.key,
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
      ],
    })
    const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor', now })
    const columns = boardColumns(wide.dom.content)
    const merging = columns.find((column) => column.getAttribute('data-column') === 'merging')
    const card = cardByKey(merging, item.key)
    assert.ok(card, `${item.key} is in Merging`)
    for (const column of columns) {
      if (column === merging) continue
      assert.equal(cardByKey(column, item.key), undefined, `${item.key} is only in Merging`)
    }
    const words = elements(card)
      .filter((node) => hasClass(node, 'status-word'))
      .map((node) => [
        node.textContent,
        hasClass(node, 'tone-owner'),
        hasClass(node, 'tone-alert'),
        hasClass(node, 'owner-note'),
      ])
    const expected = [
      ['Merging now', false, false, false],
      [item.ownWord, item.ownTone === 'tone-owner', item.ownTone === 'tone-alert', false],
    ]
    if (item.ownerNote) expected.push(['Needs the owner', true, false, true])
    assert.deepEqual(words, expected, `${item.key} words and colours`)
  }

  const ownerSnapshot = mergeLineSnapshot({
    claims: [scenarios[0].claim],
    mergeLine: [
      mergeLineEntry({
        issue: 'OWN-1',
        repository: 'alpha',
        pr: 10,
        place: 1,
        status: 'merging',
      }),
    ],
  })
  const ownerModel = viewModel.buildViewModel(ownerSnapshot, '')
  const statusText = statusBarItemFor(okPayload(ownerSnapshot), now).text
  const match = statusText.match(/(\d+) needs? you/)
  assert.ok(match, `status bar count in ${statusText}`)
  assert.equal(Number(match[1]), 1)
  assert.equal(
    ownerModel.columns.find((column) => column.key === 'needs-you').count,
    0,
    'the owner ticket counted by the status bar sits only in Merging on the board',
  )
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  assert.match(
    readme,
    /a needs-owner ticket in the merge line sits only in Merging, so the status bar counts it while Needs you does not/,
  )
})

test('an owner queue entry without a claim that is in the merge line appears once in Merging with its owner wording', async () => {
  const queueItem = {
    type: 'approve-merge',
    issue: 'Q-LINE',
    title: 'Owner queue line ticket',
    since: null,
    url: null,
  }
  const snapshot = mergeLineSnapshot({
    claims: [],
    ownerQueue: [queueItem],
    mergeLine: [
      mergeLineEntry({
        issue: 'Q-LINE',
        repository: 'alpha',
        pr: 42,
        place: 1,
        status: 'merging',
      }),
    ],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const placements = []
  const queueCard = []
  model.columns.forEach((column) => {
    column.tickets.forEach((ticket) => {
      if (ticket.key !== 'Q-LINE') return
      placements.push(column.key)
      queueCard.push(ticket)
    })
  })
  assert.deepEqual(placements, ['merging'])
  assert.equal(queueCard[0].fromOwnerQueue, true)
  assert.equal(queueCard[0].word, 'Approve the merge')
  assert.equal(queueCard[0].needsOwner, true)
  assert.equal(queueCard[0].ownerCounted, false)
  assert.equal(queueCard[0].inMergeLine, true)
  assert.equal(queueCard[0].place, 1)
  assert.equal(queueCard[0].repository, 'alpha')
  assert.equal(queueCard[0].prNumber, 42)
  const queueGroup = model.groups.find((group) => group.key === 'needs-you')
  assert.deepEqual(queueGroup.tickets.map((ticket) => ticket.key), ['Q-LINE'])

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const columns = boardColumns(wide.dom.content)
  let appearances = 0
  for (const column of columns) {
    if (cardByKey(column, 'Q-LINE')) appearances += 1
  }
  assert.equal(appearances, 1)
  assert.equal(
    columns.find((column) => column.getAttribute('data-column') === 'other'),
    undefined,
    'the queue entry does not also appear in Other',
  )
  const merging = columns.find((column) => column.getAttribute('data-column') === 'merging')
  const card = cardByKey(merging, 'Q-LINE')
  assert.ok(card)
  assert.match(card.textContent, /Place 1 of 1/)
  assert.match(card.textContent, /Owner queue line ticket/)
  const words = elements(card)
    .filter((node) => hasClass(node, 'status-word'))
    .map((node) => [
      node.textContent,
      hasClass(node, 'tone-owner'),
      hasClass(node, 'tone-alert'),
      hasClass(node, 'owner-note'),
    ])
  assert.deepEqual(words, [
    ['Merging now', false, false, false],
    ['Approve the merge', true, false, false],
  ])

  const ambiguous = mergeLineSnapshot({
    claims: [],
    ownerQueue: [queueItem],
    mergeLine: [
      mergeLineEntry({
        issue: 'Q-LINE',
        repository: 'alpha',
        pr: 42,
        place: 1,
        status: 'merging',
      }),
      mergeLineEntry({
        issue: 'Q-LINE',
        repository: 'beta',
        pr: 43,
        place: 1,
        status: 'merging',
      }),
    ],
  })
  const ambiguousModel = viewModel.buildViewModel(ambiguous, '')
  const ambiguousPlacements = []
  ambiguousModel.columns.forEach((column) => {
    column.tickets.forEach((ticket) => {
      if (ticket.key === 'Q-LINE') ambiguousPlacements.push([column.key, ticket.fromOwnerQueue])
    })
  })
  assert.deepEqual(ambiguousPlacements, [
    ['merging', false],
    ['merging', false],
    ['other', true],
  ])
})

test('a claimless owner queue entry matching a unique line entry keeps its owner wording under the matching repository filter', async () => {
  const queueItem = {
    type: 'approve-merge',
    issue: 'Q-FILTER',
    title: 'Filtered owner queue ticket',
    since: null,
    url: 'https://linear.app/example/issue/Q-FILTER',
  }
  const snapshot = mergeLineSnapshot({
    claims: [],
    ownerQueue: [queueItem],
    mergeLine: [
      mergeLineEntry({
        issue: 'Q-FILTER',
        repository: 'alpha',
        pr: 42,
        place: 1,
        status: 'merging',
      }),
    ],
  })
  const alphaModel = viewModel.buildViewModel(snapshot, 'alpha')
  assert.equal(alphaModel.ownerQueueHidden, 0)
  assert.equal(alphaModel.mergeLine.hiddenByFilter, 0)
  assert.equal(alphaModel.activeBeforeFilter, 1)
  assert.equal(alphaModel.activeAfterFilter, 1)
  const queueGroup = alphaModel.groups.find((group) => group.key === 'needs-you')
  assert.deepEqual(queueGroup.tickets.map((ticket) => ticket.key), ['Q-FILTER'])
  const merging = alphaModel.columns.find((column) => column.key === 'merging')
  assert.equal(merging.tickets.length, 1)
  assert.equal(merging.tickets[0].fromOwnerQueue, true)
  assert.equal(merging.tickets[0].word, 'Approve the merge')
  assert.equal(merging.tickets[0].needsOwner, true)
  assert.equal(merging.tickets[0].ownerCounted, false)
  assert.equal(merging.tickets[0].inMergeLine, true)
  assert.equal(merging.tickets[0].place, 1)
  assert.equal(merging.tickets[0].repository, 'alpha')
  assert.equal(merging.tickets[0].prNumber, 42)

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  wide.dom.select.value = 'alpha'
  wide.dom.select.dispatchEvent('change')
  const mergingColumn = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  const card = cardByKey(mergingColumn, 'Q-FILTER')
  assert.ok(card)
  assert.match(card.textContent, /Filtered owner queue ticket/)
  assert.match(card.textContent, /Place 1 of 1/)
  const words = elements(card)
    .filter((node) => hasClass(node, 'status-word'))
    .map((node) => [
      node.textContent,
      hasClass(node, 'tone-owner'),
      hasClass(node, 'owner-note'),
    ])
  assert.deepEqual(words, [
    ['Merging now', false, false],
    ['Approve the merge', true, false],
  ])
  assert.doesNotMatch(wide.dom.content.textContent, /owner queue item is hidden by the project filter/)

  const betaModel = viewModel.buildViewModel(snapshot, 'beta')
  assert.equal(betaModel.ownerQueueHidden, 1)
  assert.equal(betaModel.mergeLine.hiddenByFilter, 1)
  assert.equal(betaModel.activeBeforeFilter, 1)
  assert.equal(betaModel.activeAfterFilter, 0)
  const betaMerging = betaModel.columns.find((column) => column.key === 'merging')
  assert.equal(betaMerging.tickets.length, 0)
})

test('a claimless owner queue question keeps its owner wording under a filter when only one line entry for its key remains visible', async () => {
  const queueItem = {
    type: 'decision',
    issue: 'Q-1',
    title: 'Question for the owner',
    since: null,
    url: 'https://linear.app/example/issue/Q-1',
  }
  const snapshot = mergeLineSnapshot({
    claims: [],
    ownerQueue: [queueItem],
    mergeLine: [
      mergeLineEntry({
        issue: 'Q-1',
        repository: 'alpha',
        pr: 42,
        place: 1,
        status: 'merging',
      }),
      mergeLineEntry({
        issue: 'Q-1',
        repository: 'beta',
        pr: 43,
        place: 1,
        status: 'waiting',
      }),
    ],
  })
  const alphaModel = viewModel.buildViewModel(snapshot, 'alpha')
  assert.equal(alphaModel.ownerQueueHidden, 0)
  assert.equal(alphaModel.mergeLine.hiddenByFilter, 1)
  assert.equal(alphaModel.activeBeforeFilter, 3)
  assert.equal(alphaModel.activeAfterFilter, 1)
  const merging = alphaModel.columns.find((column) => column.key === 'merging')
  assert.equal(merging.tickets.length, 1)
  const card = merging.tickets[0]
  assert.equal(card.key, 'Q-1')
  assert.equal(card.fromOwnerQueue, true)
  assert.equal(card.word, 'Needs a decision')
  assert.equal(card.needsOwner, true)
  assert.equal(card.ownerCounted, false)
  assert.equal(card.selectable, true)
  assert.equal(card.titleLabel, 'Question for the owner')
  assert.equal(card.repository, 'alpha')
  assert.equal(card.prNumber, 42)
  assert.equal(card.inMergeLine, true)
  assert.equal(card.place, 1)
  const other = alphaModel.columns.find((column) => column.key === 'other')
  assert.deepEqual(other.tickets, [])

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  wide.dom.select.value = 'alpha'
  wide.dom.select.dispatchEvent('change')
  const mergingColumn = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  const wideCard = cardByKey(mergingColumn, 'Q-1')
  assert.ok(wideCard)
  assert.match(wideCard.textContent, /Question for the owner/)
  assert.match(wideCard.textContent, /Place 1 of 1/)
  const titleButton = elements(wideCard).find(
    (node) => node.tagName === 'BUTTON' && hasClass(node, 'title'),
  )
  assert.ok(titleButton)
  assert.equal(titleButton.getAttribute('data-focus-id'), 'merge-title|Q-1|alpha|42')
  const words = elements(wideCard)
    .filter((node) => hasClass(node, 'status-word'))
    .map((node) => [
      node.textContent,
      hasClass(node, 'tone-owner'),
      hasClass(node, 'owner-note'),
    ])
  assert.deepEqual(words, [
    ['Merging now', false, false],
    ['Needs a decision', true, false],
  ])
  assert.equal(
    elements(wideCard).some(
      (node) => hasClass(node, 'needs-kind') && node.textContent === 'Needs the owner',
    ),
    false,
    'Needs a decision is the exact owner reason so Needs the owner is not repeated',
  )
  assert.doesNotMatch(
    wide.dom.content.textContent,
    /owner queue item is hidden by the project filter/,
  )
  assert.match(
    wide.dom.content.textContent,
    /1 merge line entry is hidden by the project filter\./,
  )
  assert.doesNotMatch(wide.dom.notices.textContent, /Nothing active/)

  const unfilteredModel = viewModel.buildViewModel(snapshot, '')
  const unfilteredPlacements = []
  unfilteredModel.columns.forEach((column) => {
    column.tickets.forEach((ticket) => {
      if (ticket.key === 'Q-1') unfilteredPlacements.push([column.key, ticket.fromOwnerQueue])
    })
  })
  assert.deepEqual(unfilteredPlacements, [
    ['merging', false],
    ['merging', false],
    ['other', true],
  ])
  const unfilteredMerging = unfilteredModel.columns.find(
    (column) => column.key === 'merging',
  )
  assert.equal(unfilteredMerging.tickets.length, 2)
})

test('board renders readable merge line cards when claims are unavailable and keeps the warning', async () => {
  const snapshot = mergeLineSnapshot({ claims: null, ownerQueue: [] })
  const page = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  assert.match(page.dom.content.textContent, /Tickets unavailable/)
  assert.doesNotMatch(page.dom.content.textContent, /Owner queue is unavailable/)
  const board = boardIn(page.dom.content)
  assert.ok(board)
  const columns = boardColumns(page.dom.content)
  assert.deepEqual(
    columns.map((column) => column.getAttribute('data-column')),
    ['merging'],
    'unreadable tickets draw only the readable Merging column',
  )
  assert.equal(
    elements(page.dom.content).some(
      (node) => hasClass(node, 'column-empty') && node.textContent === 'No tickets',
    ),
    false,
  )
  assert.equal(
    elements(page.dom.content).some(
      (node) => hasClass(node, 'count-badge') && node.textContent === '0',
    ),
    false,
    'no zero badge for anything that depends on claims',
  )
  for (const node of elements(page.dom.content)) {
    if (hasClass(node, 'step-count')) assert.equal(node.textContent, '?')
  }
  assert.doesNotMatch(page.dom.notices.textContent, /Nothing active/)
  const merging = columns[0]
  const card = cardByKey(merging, 'AA-1')
  assert.ok(card)
  assert.match(card.textContent, /Place 1 of 2/)
  assert.match(card.textContent, /Merging now/)
  assert.match(card.textContent, /PR #10/)
  assert.equal(
    elements(merging).find((node) => hasClass(node, 'count-badge')).textContent,
    '3',
  )

  const emptySnapshot = mergeLineSnapshot({ claims: null, ownerQueue: [], mergeLine: [] })
  const emptyPage = await startPanel({ payload: okPayload(emptySnapshot), surface: 'editor' })
  assert.match(emptyPage.dom.content.textContent, /Tickets unavailable/)
  const emptyColumns = boardColumns(emptyPage.dom.content)
  assert.deepEqual(
    emptyColumns.map((column) => column.getAttribute('data-column')),
    ['merging'],
  )
  const emptyMerging = emptyColumns[0]
  const emptyNote = elements(emptyMerging).find((node) => hasClass(node, 'column-note') && !hasClass(node, 'merge-line-note'))
  assert.equal(emptyNote.textContent, 'Nothing is merging')
  assert.equal(
    elements(emptyPage.dom.content).some(
      (node) => hasClass(node, 'column-empty') && node.textContent === 'No tickets',
    ),
    false,
    'a readable empty merge line says Nothing is merging and not No tickets',
  )
  assert.equal(
    elements(emptyMerging).find((node) => hasClass(node, 'count-badge')).textContent,
    '0',
  )
  assert.equal(
    elements(emptyPage.dom.content).some(
      (node) => hasClass(node, 'count-badge') && node.textContent === '0' && elements(emptyMerging).indexOf(node) === -1,
    ),
    false,
    'the empty merge line count is the only zero badge on the board',
  )

  const unreadable = mergeLineSnapshot({ claims: null, ownerQueue: [], mergeLine: null })
  const unreadablePage = await startPanel({
    payload: okPayload(unreadable),
    surface: 'editor',
  })
  assert.match(unreadablePage.dom.content.textContent, /Tickets unavailable/)
  assert.equal(boardIn(unreadablePage.dom.content), undefined)
  assert.doesNotMatch(unreadablePage.dom.content.textContent, /No tickets/)
  assert.doesNotMatch(unreadablePage.dom.notices.textContent, /Nothing active/)
})

test('claims unavailable keeps the side panel to readable data without zero counts on either surface', async () => {
  for (const surface of ['panel', 'editor']) {
    const lineSnapshot = mergeLineSnapshot({ claims: null, ownerQueue: [] })
    const linePage = await startPanel({ payload: okPayload(lineSnapshot), surface })
    assert.match(linePage.dom.content.textContent, /Tickets unavailable/)
    assert.doesNotMatch(linePage.dom.content.textContent, /Owner queue is unavailable/)
    assert.doesNotMatch(linePage.dom.content.textContent, /No tickets/)
    assert.doesNotMatch(linePage.dom.notices.textContent, /Nothing active/)
    assert.equal(
      elements(linePage.dom.content).some(
        (node) => hasClass(node, 'count-badge') && node.textContent === '0',
      ),
      false,
    )
    assert.equal(capacityNode(linePage.dom.content).getAttribute('aria-label'), 'Places in use are unknown')
    assert.equal(elements(linePage.dom.content).some((node) => hasClass(node, 'step')), false)
    if (surface === 'panel') {
      assert.ok(mergeLineSection(linePage.dom.content))
      assert.equal(mergeLineCards(mergeLineSection(linePage.dom.content)).length, 3)
      assert.equal(boardIn(linePage.dom.content), undefined)
    } else {
      assert.deepEqual(
        boardColumns(linePage.dom.content).map((column) => column.getAttribute('data-column')),
        ['merging'],
      )
    }

    const emptySnapshot = mergeLineSnapshot({ claims: null, ownerQueue: [], mergeLine: [] })
    const emptyPage = await startPanel({ payload: okPayload(emptySnapshot), surface })
    assert.match(emptyPage.dom.content.textContent, /Tickets unavailable/)
    assert.doesNotMatch(emptyPage.dom.content.textContent, /No tickets/)
    assert.equal(
      elements(emptyPage.dom.content).some(
        (node) => hasClass(node, 'column-empty') && node.textContent === 'No tickets',
      ),
      false,
    )
    if (surface === 'panel') {
      const section = mergeLineSection(emptyPage.dom.content)
      assert.equal(
        elements(section).find((node) => hasClass(node, 'merge-line-message')).textContent,
        'Nothing is merging',
      )
      assert.equal(mergeLineCards(section).length, 0)
      assert.equal(
        elements(emptyPage.dom.content).some(
          (node) => hasClass(node, 'count-badge') && node.textContent === '0' && elements(section).indexOf(node) === -1,
        ),
        false,
      )
    } else {
      const columns = boardColumns(emptyPage.dom.content)
      assert.deepEqual(
        columns.map((column) => column.getAttribute('data-column')),
        ['merging'],
      )
      assert.equal(
        elements(columns[0]).find((node) => hasClass(node, 'column-note') && !hasClass(node, 'merge-line-note')).textContent,
        'Nothing is merging',
      )
    }

    const unreadableSnapshot = mergeLineSnapshot({ claims: null, ownerQueue: [], mergeLine: null })
    const unreadablePage = await startPanel({ payload: okPayload(unreadableSnapshot), surface })
    assert.match(unreadablePage.dom.content.textContent, /Tickets unavailable/)
    assert.doesNotMatch(unreadablePage.dom.content.textContent, /No tickets/)
    assert.doesNotMatch(unreadablePage.dom.notices.textContent, /Nothing active/)
    if (surface === 'panel') {
      assert.match(unreadablePage.dom.content.textContent, /The merge line could not be read/)
    } else {
      assert.equal(boardIn(unreadablePage.dom.content), undefined)
    }

    for (const filter of ['', 'alpha']) {
      const filtered = mergeLineSnapshot({ claims: null, ownerQueue: [] })
      const filteredPage = await startPanel({ payload: okPayload(filtered), surface })
      if (filter) {
        filteredPage.dom.select.value = filter
        filteredPage.dom.select.dispatchEvent('change')
      }
      assert.match(filteredPage.dom.content.textContent, /Tickets unavailable/)
      assert.doesNotMatch(filteredPage.dom.content.textContent, /No tickets/)
      assert.equal(
        elements(filteredPage.dom.content).some(
          (node) => hasClass(node, 'count-badge') && node.textContent === '0',
        ),
        false,
      )
      for (const node of elements(filteredPage.dom.content)) {
        if (hasClass(node, 'step-count')) assert.equal(node.textContent, '?')
      }
      if (surface === 'editor') {
        assert.deepEqual(
          boardColumns(filteredPage.dom.content).map((column) =>
            column.getAttribute('data-column'),
          ),
          ['merging'],
        )
      }
    }
  }
})

test('readable owner queue entries keep wording on board merge cards and explain entries the board hides', async () => {
  const snapshot = mergeLineSnapshot({
    claims: null,
    ownerQueue: [
      {
        type: 'approve-merge',
        issue: 'AA-1',
        title: 'Queue merge ticket',
        since: null,
        url: null,
      },
      {
        type: 'decision',
        issue: 'Q-EXTRA',
        title: 'Other queue ticket',
        since: null,
        url: null,
      },
    ],
  })

  for (const surface of ['panel', 'editor']) {
    const page = await startPanel({ payload: okPayload(snapshot), surface })
    assert.match(page.dom.content.textContent, /Tickets unavailable/)
    assert.doesNotMatch(page.dom.content.textContent, /Owner queue is unavailable/)
    assert.doesNotMatch(page.dom.content.textContent, /No tickets/)
    assert.equal(
      elements(page.dom.content).some(
        (node) => hasClass(node, 'count-badge') && node.textContent === '0',
      ),
      false,
    )
    assert.doesNotMatch(page.dom.notices.textContent, /Nothing active/)
    if (surface === 'panel') {
      const section = mergeLineSection(page.dom.content)
      assert.equal(mergeLineCards(section).length, 3)
      const extraCard = cardByKey(page.dom.content, 'Q-EXTRA')
      assert.ok(extraCard)
      assert.match(extraCard.textContent, /Other queue ticket/)
      assert.doesNotMatch(page.dom.content.textContent, /not shown while tickets are unavailable/)
    } else {
      const columns = boardColumns(page.dom.content)
      assert.deepEqual(
        columns.map((column) => column.getAttribute('data-column')),
        ['merging'],
      )
      const merging = columns[0]
      const card = cardByKey(merging, 'AA-1')
      assert.ok(card)
      assert.match(card.textContent, /Queue merge ticket/)
      assert.match(card.textContent, /Place 1 of 2/)
      const words = elements(card)
        .filter((node) => hasClass(node, 'status-word'))
        .map((node) => [
          node.textContent,
          hasClass(node, 'tone-owner'),
          hasClass(node, 'owner-note'),
        ])
      assert.deepEqual(words, [
        ['Merging now', false, false],
        ['Approve the merge', true, false],
      ])
      assert.match(
        page.dom.content.textContent,
        /1 owner queue item is not shown while tickets are unavailable\./,
      )
      assert.equal(cardByKey(page.dom.content, 'Q-EXTRA'), undefined)
    }
  }

  const filtered = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  filtered.dom.select.value = 'alpha'
  filtered.dom.select.dispatchEvent('change')
  assert.deepEqual(
    boardColumns(filtered.dom.content).map((column) => column.getAttribute('data-column')),
    ['merging'],
  )
  const merged = boardColumns(filtered.dom.content)[0]
  assert.ok(cardByKey(merged, 'AA-1'))
  assert.ok(cardByKey(merged, 'AA-2'))
  assert.equal(cardByKey(merged, 'BB-1'), undefined)
  assert.equal(
    elements(merged).find((node) => hasClass(node, 'count-badge')).textContent,
    '2',
  )
  assert.match(
    filtered.dom.content.textContent,
    /1 owner queue item is hidden by the project filter\./,
  )
  assert.match(
    filtered.dom.content.textContent,
    /1 merge line entry is hidden by the project filter\./,
  )
  assert.doesNotMatch(filtered.dom.content.textContent, /not shown while tickets are unavailable/)
  assert.doesNotMatch(filtered.dom.content.textContent, /No tickets/)
  assert.equal(
    elements(filtered.dom.content).some(
      (node) => hasClass(node, 'count-badge') && node.textContent === '0',
    ),
    false,
  )

  const filteredPanel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  filteredPanel.dom.select.value = 'alpha'
  filteredPanel.dom.select.dispatchEvent('change')
  assert.match(filteredPanel.dom.content.textContent, /Tickets unavailable/)
  assert.equal(mergeLineCards(mergeLineSection(filteredPanel.dom.content)).length, 2)
  assert.ok(cardByKey(filteredPanel.dom.content, 'AA-1'))
  assert.equal(cardByKey(filteredPanel.dom.content, 'Q-EXTRA'), undefined)
  assert.match(
    filteredPanel.dom.content.textContent,
    /1 owner queue item is hidden by the project filter\./,
  )
  assert.doesNotMatch(filteredPanel.dom.content.textContent, /No tickets/)
})

test('unreadable claims and owner queue show both warnings on both surfaces without zero counts', async () => {
  for (const surface of ['panel', 'editor']) {
    for (const mergeLine of [mergeLineSnapshot({ claims: null, ownerQueue: null }).mergeLine, [], null]) {
      const snapshot = mergeLineSnapshot({
        claims: null,
        ownerQueue: null,
        mergeLine,
      })
      const page = await startPanel({ payload: okPayload(snapshot), surface })
      assert.match(page.dom.content.textContent, /Tickets unavailable/)
      assert.match(page.dom.content.textContent, /Owner queue is unavailable/)
      assert.doesNotMatch(page.dom.content.textContent, /No tickets/)
      assert.doesNotMatch(page.dom.notices.textContent, /Nothing active/)
      const zeroBadges = elements(page.dom.content).filter(
        (node) => hasClass(node, 'count-badge') && node.textContent === '0',
      )
      if (mergeLine !== null && mergeLine.length === 0) {
        if (surface === 'panel') {
          const section = mergeLineSection(page.dom.content)
          assert.equal(
            zeroBadges.every((node) => elements(section).indexOf(node) !== -1),
            true,
          )
        } else {
          const columns = boardColumns(page.dom.content)
          assert.equal(
            zeroBadges.every((node) => elements(columns[0]).indexOf(node) !== -1),
            true,
          )
        }
      } else {
        assert.equal(zeroBadges.length, 0)
      }
      for (const node of elements(page.dom.content)) {
        if (hasClass(node, 'step-count')) assert.equal(node.textContent, '?')
      }
      if (surface === 'editor') {
        if (mergeLine === null) {
          assert.equal(boardIn(page.dom.content), undefined)
        } else {
          const columns = boardColumns(page.dom.content)
          assert.deepEqual(
            columns.map((column) => column.getAttribute('data-column')),
            ['merging'],
          )
          if (mergeLine.length === 0) {
            assert.equal(
              elements(columns[0]).find((node) => hasClass(node, 'column-note') && !hasClass(node, 'merge-line-note')).textContent,
              'Nothing is merging',
            )
          }
        }
      }
    }
  }

  const unreadableLine = mergeLineSnapshot({
    claims: null,
    ownerQueue: [
      {
        type: 'decision',
        issue: 'Q-ONLY',
        title: 'Readable queue item',
        since: null,
        url: null,
      },
    ],
    mergeLine: null,
  })
  for (const surface of ['panel', 'editor']) {
    const page = await startPanel({ payload: okPayload(unreadableLine), surface })
    assert.match(page.dom.content.textContent, /Tickets unavailable/)
    assert.doesNotMatch(page.dom.content.textContent, /Owner queue is unavailable/)
    assert.doesNotMatch(page.dom.content.textContent, /No tickets/)
    if (surface === 'panel') {
      assert.match(page.dom.content.textContent, /The merge line could not be read/)
      assert.ok(cardByKey(page.dom.content, 'Q-ONLY'))
    } else {
      assert.equal(boardIn(page.dom.content), undefined)
      assert.match(
        page.dom.content.textContent,
        /1 owner queue item is not shown while tickets are unavailable\./,
      )
    }
  }
})

test('board merge line card uses the entry PR number when the matched claim names another and focus moves between them', async () => {
  const baseClaim = {
    issue: 'ENG-105',
    repository: 'alpha',
    title: 'Different PR numbers',
    issueUrl: 'https://linear.app/example/issue/ENG-105',
    stage: 'dev',
    status: 'working',
    pr: {
      number: 10,
      url: 'https://github.com/example-org/alpha/pull/10',
      state: 'open',
      checks: 'passing',
    },
  }
  const out = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: [claim(baseClaim)],
    mergeLine: [],
  })
  const inLine = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: [claim(baseClaim)],
    mergeLine: [
      mergeLineEntry({
        issue: 'ENG-105',
        repository: 'alpha',
        pr: 11,
        place: 1,
        status: 'merging',
      }),
    ],
  })
  const model = viewModel.buildViewModel(inLine, '')
  const merging = model.columns.find((column) => column.key === 'merging')
  assert.equal(merging.tickets.length, 1)
  assert.equal(merging.tickets[0].prNumber, 11)
  assert.equal(merging.tickets[0].prUrl, null)
  assert.equal(merging.tickets[0].mergePr, 11)
  assert.equal(model.mergeLine.entries[0].prNumber, 11)
  assert.equal(model.mergeLine.entries[0].prUrl, null)

  const wide = await startPanel({ payload: okPayload(inLine), surface: 'editor' })
  const mergingColumn = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  const card = cardByKey(mergingColumn, 'ENG-105')
  assert.ok(card)
  assert.match(card.textContent, /PR #11/)
  assert.doesNotMatch(card.textContent, /PR #10/)
  assert.equal(
    elements(card).some(
      (node) => node.tagName === 'BUTTON' && node.textContent === 'PR #11',
    ),
    false,
  )
  assert.ok(
    elements(card).some(
      (node) => node.tagName === 'SPAN' && hasClass(node, 'muted') && node.textContent === 'PR #11',
    ),
  )

  const listPrFocus = 'PR #10|https://github.com/example-org/alpha/pull/10'
  const mergeTitleFocus = 'merge-title|ENG-105|alpha|11'

  const enteringTitle = await startPanel({
    payloads: [okPayload(out), okPayload(inLine)],
    surface: 'editor',
  })
  focusById(enteringTitle.dom.content, 'title|ENG-105').focus()
  enteringTitle.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(enteringTitle), mergeTitleFocus)

  const leavingTitle = await startPanel({
    payloads: [okPayload(inLine), okPayload(out)],
    surface: 'editor',
  })
  focusById(leavingTitle.dom.content, mergeTitleFocus).focus()
  leavingTitle.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(leavingTitle), 'title|ENG-105')

  const enteringPr = await startPanel({
    payloads: [okPayload(out), okPayload(inLine)],
    surface: 'editor',
  })
  focusById(enteringPr.dom.content, listPrFocus).focus()
  enteringPr.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(enteringPr), mergeTitleFocus)
  assert.equal(focusById(enteringPr.dom.content, 'merge-pr|ENG-105|alpha|11'), undefined)
})

test('board and side panel show the line PR number when a claim names another and focus moves between the cards', async () => {
  const baseClaim = {
    issue: 'AA-1',
    repository: 'alpha',
    title: 'Different PR numbers',
    issueUrl: 'https://linear.app/example/issue/AA-1',
    stage: 'dev',
    status: 'working',
    pr: {
      number: 99,
      url: 'https://github.com/example-org/alpha/pull/99',
      state: 'open',
      checks: 'passing',
    },
  }
  const out = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: [claim(baseClaim)],
    mergeLine: [],
  })
  const inLine = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: [claim(baseClaim)],
    mergeLine: [
      mergeLineEntry({
        issue: 'AA-1',
        repository: 'alpha',
        pr: 42,
        place: 1,
        status: 'merging',
      }),
    ],
  })
  const model = viewModel.buildViewModel(inLine, '')
  const merging = model.columns.find((column) => column.key === 'merging')
  assert.equal(merging.tickets.length, 1)
  assert.equal(merging.tickets[0].prNumber, 42)
  assert.equal(merging.tickets[0].prUrl, null)
  assert.equal(merging.tickets[0].mergePr, 42)
  assert.equal(model.mergeLine.entries[0].prNumber, 42)
  assert.equal(model.mergeLine.entries[0].prUrl, null)

  const wide = await startPanel({ payload: okPayload(inLine), surface: 'editor' })
  const mergingColumn = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  const card = cardByKey(mergingColumn, 'AA-1')
  assert.ok(card)
  assert.match(card.textContent, /PR #42/)
  assert.doesNotMatch(card.textContent, /PR #99/)
  assert.equal(card.getAttribute('data-ticket-pr'), '42')
  assert.equal(
    elements(card).some(
      (node) => node.tagName === 'BUTTON' && /PR #|Pull request/.test(node.textContent),
    ),
    false,
  )
  assert.ok(
    elements(card).some(
      (node) => node.tagName === 'SPAN' && hasClass(node, 'muted') && node.textContent === 'PR #42',
    ),
  )

  const panel = await startPanel({ payload: okPayload(inLine), surface: 'panel' })
  const section = mergeLineSection(panel.dom.content)
  const sideRow = mergeLineCards(section)[0]
  assert.ok(sideRow)
  assert.match(sideRow.textContent, /PR #42/)
  assert.doesNotMatch(sideRow.textContent, /PR #99/)
  assert.equal(
    elements(sideRow).some(
      (node) => node.tagName === 'BUTTON' && /PR #|Pull request/.test(node.textContent),
    ),
    false,
  )
  assert.ok(
    elements(sideRow).some(
      (node) => node.tagName === 'SPAN' && node.textContent === 'PR #42',
    ),
  )
  assert.equal(
    elements(panel.dom.content).filter((node) => node.getAttribute('data-ticket-key') === 'AA-1').length,
    1,
    'the side panel shows the line card once',
  )
  assert.doesNotMatch(panel.dom.content.textContent, /PR #99/)
  const listPrLink = elements(panel.dom.content).find(
    (node) => node.tagName === 'BUTTON' && node.textContent === 'Pull request',
  )
  assert.equal(listPrLink, undefined)

  const listPrFocus = 'PR #99|https://github.com/example-org/alpha/pull/99'
  const mergeTitleFocus = 'merge-title|AA-1|alpha|42'

  const enteringTitle = await startPanel({
    payloads: [okPayload(out), okPayload(inLine)],
    surface: 'editor',
  })
  focusById(enteringTitle.dom.content, 'title|AA-1').focus()
  enteringTitle.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(enteringTitle), mergeTitleFocus)

  const leavingTitle = await startPanel({
    payloads: [okPayload(inLine), okPayload(out)],
    surface: 'editor',
  })
  focusById(leavingTitle.dom.content, mergeTitleFocus).focus()
  leavingTitle.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(leavingTitle), 'title|AA-1')

  const enteringPr = await startPanel({
    payloads: [okPayload(out), okPayload(inLine)],
    surface: 'editor',
  })
  focusById(enteringPr.dom.content, listPrFocus).focus()
  enteringPr.dom.refresh.click()
  await flush()
  assert.equal(activeFocusId(enteringPr), mergeTitleFocus)
  assert.equal(focusById(enteringPr.dom.content, 'merge-pr|AA-1|alpha|42'), undefined)
  assert.equal(focusById(enteringPr.dom.content, 'merge-pr|AA-1|alpha|99'), undefined)
})

test('demo merge-line states show the update hint, unreadable and empty messages and two repository groups by default', async () => {
  const unsupported = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=merge-line-unsupported' },
  })
  let section = mergeLineSection(unsupported.dom.content)
  assert.equal(
    elements(section).find((node) => hasClass(node, 'merge-line-message')).textContent,
    'Update the factory to use this',
  )
  assert.equal(elements(section).find((node) => hasClass(node, 'count-badge')).textContent, '1')
  assert.equal(mergeLineCards(section).length, 0)
  assert.ok(cardByKey(section, 'ZZ-109'))

  const unknown = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=merge-line-unknown' },
  })
  section = mergeLineSection(unknown.dom.content)
  const unknownMessage = elements(section).find((node) => hasClass(node, 'merge-line-message'))
  assert.equal(unknownMessage.textContent, 'The merge line could not be read')
  assert.equal(hasClass(unknownMessage, 'merge-line-unknown'), true)
  assert.equal(elements(section).find((node) => hasClass(node, 'count-badge')).textContent, '1')

  const empty = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=merge-line-empty' },
  })
  section = mergeLineSection(empty.dom.content)
  assert.equal(
    elements(section).find((node) => hasClass(node, 'merge-line-message')).textContent,
    'Nothing is merging',
  )
  assert.ok(cardByKey(section, 'ZZ-109'))
  assert.equal(elements(section).find((node) => hasClass(node, 'count-badge')).textContent, '1')

  const demo = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1' },
  })
  section = mergeLineSection(demo.dom.content)
  assert.equal(elements(section).find((node) => hasClass(node, 'count-badge')).textContent, '4')
  assert.equal(elements(section).some((node) => node.tagName === 'H3'), false)
  const cards = mergeLineCards(section)
  assert.equal(cards.length, 4)
  assert.equal(
    cards.filter((card) =>
      elements(card).some(
        (node) => hasClass(node, 'status-word') && node.textContent === 'Merging now',
      ),
    ).length,
    2,
  )
  assert.equal(
    cards.some((card) =>
      elements(card).some(
        (node) => hasClass(node, 'waiting') && node.textContent === 'Waiting time unknown',
      ),
    ),
    true,
  )
})

function reviewSectionText(content) {
  const section = elements(content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'review'),
  )
  return section ? section.textContent : ''
}

function checksSectionText(content) {
  const section = elements(content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'ticket-checks'),
  )
  return section ? section.textContent : ''
}

function changesSectionText(content) {
  const section = elements(content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'ticket-changes'),
  )
  return section ? section.textContent : ''
}

function detailsText(content) {
  const details = detailsIn(content)
  return details ? details.textContent : ''
}

function sampleReviewData(overrides = {}) {
  return {
    pr: 42,
    stopped: false,
    rounds: [
      {
        round: 1,
        verdict: 'changes-requested',
        head: 'abc1234def56',
        at: '2026-02-01T11:20:00Z',
        count: 2,
        blocking: 1,
        new: 2,
        repeated: 0,
      },
      {
        round: 2,
        verdict: 'approved',
        head: '0123456789abcdef0123456789abcdef01234567',
        at: '2026-02-01T11:50:00Z',
        count: 2,
        blocking: 0,
        new: 0,
        repeated: 2,
      },
    ],
    roundsOmitted: 0,
    findings: [
      {
        id: 'F2',
        blocking: false,
        status: 'open',
        text: 'Rename the helper to match the ticket',
        textShortened: false,
        answer: null,
        answerShortened: false,
        note: null,
        noteShortened: false,
        firstRound: 2,
        lastRound: 2,
      },
      {
        id: 'F1',
        blocking: true,
        status: 'closed',
        text: 'Add a test for an empty cart',
        textShortened: false,
        answer: 'fixed - added an empty cart test',
        answerShortened: false,
        note: 'Verified in round 2',
        noteShortened: false,
        firstRound: 1,
        lastRound: 1,
      },
    ],
    findingsOmitted: 0,
    ...overrides,
  }
}

function sampleRemoteData(overrides = {}) {
  return {
    pullRequest: {
      number: 42,
      state: 'open',
      headSha: '0123456789abcdef0123456789abcdef01234567',
      headShaShort: '0123456789ab',
    },
    diff: { files: 3, additions: 42, deletions: 7 },
    checks: [
      { name: 'build', state: 'pass', at: '2026-02-01T11:30:00Z' },
      { name: 'unit', state: 'fail', at: '2026-02-01T11:32:00Z' },
    ],
    checksOmitted: 0,
    checksSummary: 'failing',
    threads: [
      {
        author: 'reviewer',
        authorIsBot: false,
        path: 'bin/example.sh',
        line: 12,
        body: 'Please add a test for this branch',
        bodyShortened: false,
        replyCount: 1,
        repliesOk: true,
      },
    ],
    threadsOmitted: 0,
    unresolvedThreads: 1,
    ...overrides,
  }
}

function sampleReviewAnswer(issue, overrides = {}) {
  return {
    state: 'ok',
    issue,
    review: Object.prototype.hasOwnProperty.call(overrides, 'review')
      ? overrides.review
      : sampleReviewData(),
    factoryFilesOk: overrides.factoryFilesOk ?? true,
    prNumber: overrides.prNumber ?? 42,
    ...(overrides.state ? { state: overrides.state } : {}),
  }
}

function sampleRemoteAnswer(issue, overrides = {}) {
  return {
    state: 'ok',
    issue,
    remote: Object.prototype.hasOwnProperty.call(overrides, 'remote')
      ? overrides.remote
      : sampleRemoteData(),
    forgeOk: overrides.forgeOk ?? true,
    ...(overrides.state ? { state: overrides.state } : {}),
  }
}

test('review pure helpers word the verdict, checks summary, rounds and commit state', () => {
  assert.equal(reviewKit.reviewedCommitState('abc1234', 'ABC1234'), 'same')
  assert.equal(
    reviewKit.reviewedCommitState('abc1234', 'abc1234def56abcdef0123456789abcdef01234567'),
    'same',
  )
  assert.equal(
    reviewKit.reviewedCommitState('ABCDEF012345', 'abcdef0123456789abcdef'),
    'same',
  )
  assert.equal(reviewKit.reviewedCommitState('abc1234', 'def5678'), 'moved')
  assert.equal(reviewKit.reviewedCommitState(null, 'abc1234'), 'unknown')
  assert.equal(reviewKit.reviewedCommitState('abc1234', null), 'unknown')
  assert.equal(reviewKit.reviewedCommitState('', 'abc1234'), 'unknown')
  assert.equal(reviewKit.reviewedCommitState(42, 'abc1234'), 'unknown')
  assert.equal(reviewKit.reviewShortHead('0123456789abcdef'), '0123456789ab')
  assert.equal(reviewKit.reviewShortHead(null), null)
  assert.deepEqual(reviewKit.reviewVerdictInfo('approved'), { word: 'Approved', state: 'ok' })
  assert.deepEqual(reviewKit.reviewVerdictInfo('changes-requested'), {
    word: 'Changes requested',
    state: 'danger',
  })
  assert.deepEqual(reviewKit.reviewVerdictInfo('other'), { word: 'Verdict unknown', state: 'warn' })
  assert.deepEqual(reviewKit.reviewChecksSummaryInfo('passing'), { word: 'Passing', state: 'ok' })
  assert.deepEqual(reviewKit.reviewChecksSummaryInfo('failing'), { word: 'Failing', state: 'danger' })
  assert.deepEqual(reviewKit.reviewChecksSummaryInfo('pending'), { word: 'Pending', state: 'warn' })
  assert.deepEqual(reviewKit.reviewChecksSummaryInfo('none'), { word: 'No checks', state: null })
  assert.equal(reviewKit.reviewChecksSummaryInfo('other'), null)
  assert.equal(reviewKit.reviewCheckStateWord('pass'), 'Pass')
  assert.equal(reviewKit.reviewCheckStateWord('fail'), 'Fail')
  assert.equal(reviewKit.reviewCheckStateWord('pending'), 'Pending')
  assert.equal(reviewKit.reviewCheckStateWord('other'), 'Other')
  assert.equal(reviewKit.reviewCheckStateWord(null), 'State unknown')
  assert.match(reviewKit.reviewRoundLine(sampleReviewData().rounds[1]), /Round 2: Approved/)
  assert.match(reviewKit.reviewRoundLine(sampleReviewData().rounds[1]), /commit 0123456789ab/)
  assert.equal(reviewKit.reviewLocalMessage({ state: 'reading' }), 'Reading the review...')
  assert.equal(reviewKit.reviewLocalMessage({ state: 'unsupported' }), 'Update the factory to use this')
  assert.equal(reviewKit.reviewLocalMessage({ state: 'no-claim' }), 'No review recorded')
  assert.equal(
    reviewKit.reviewLocalMessage({ state: 'ambiguous' }),
    'Sessions could not be read because the ticket was found in more than one repository.',
  )
  for (const state of ['read-failed', 'timed-out', 'busy', 'unavailable', 'failed']) {
    assert.equal(reviewKit.reviewLocalMessage({ state }), 'The review could not be read')
  }
  assert.equal(
    reviewKit.reviewLocalMessage({ state: 'ok', review: null, factoryFilesOk: true }),
    'No review yet',
  )
  assert.equal(
    reviewKit.reviewLocalMessage({ state: 'ok', review: null, factoryFilesOk: false }),
    'The review could not be read',
  )
  assert.equal(
    reviewKit.reviewLocalMessage({ state: 'ok', review: sampleReviewData(), factoryFilesOk: true }),
    null,
  )
})

test('reviews are read on details open in two separate requests with the page timeouts', async () => {
  const snapshot = workspaceSnapshot()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    reviewRead: 'PENDING',
    reviewRemoteRead: 'PENDING',
  })
  assert.equal(panel.reviewRequests.length, 0)
  assert.equal(panel.reviewRemoteRequests.length, 0)
  assert.equal(reviewSectionText(panel.dom.content), '')

  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(panel.reviewRequests.length, 1)
  assert.equal(panel.reviewRemoteRequests.length, 1)
  assert.deepEqual(panel.reviewRequests[0].args, { issue: 'AA-1' })
  assert.deepEqual(panel.reviewRemoteRequests[0].args, { issue: 'AA-1' })
  assert.deepEqual(Object.keys(panel.reviewRequests[0].args), ['issue'])
  assert.deepEqual(Object.keys(panel.reviewRemoteRequests[0].args), ['issue'])
  assert.equal(panel.reviewRequests[0].options.timeoutMs, 60000)
  const longestQueuedRemote = (REMOTE_DETAIL_TIMEOUT_MS + KILL_GRACE_MS + CLOSE_FALLBACK_MS) * 2
  assert.ok(
    panel.reviewRemoteRequests[0].options.timeoutMs > longestQueuedRemote,
    `review.remote.read deadline ${panel.reviewRemoteRequests[0].options.timeoutMs} covers ${longestQueuedRemote}`,
  )
  const text = reviewSectionText(panel.dom.content)
  assert.match(text, /Code review/)
  assert.match(text, /Reading the review\.\.\./)
  assert.match(text, /Reading from GitHub/)

  panel.dom.refresh.click()
  await flush(3)
  assert.equal(panel.reviewRequests.length, 1)
  assert.equal(panel.reviewRemoteRequests.length, 1)

  backButtonIn(panel.dom.content).click()
  await flush(3)
  assert.equal(reviewSectionText(panel.dom.content), '')
  titleButtonIn(panel.dom.content, 'AA-2').click()
  await flush(3)
  assert.equal(panel.reviewRequests.length, 2)
  assert.equal(panel.reviewRemoteRequests.length, 2)
  assert.deepEqual(panel.reviewRequests[1].args, { issue: 'AA-2' })
  assert.deepEqual(panel.reviewRemoteRequests[1].args, { issue: 'AA-2' })
})

test('the local review renders at once without waiting for GitHub and GitHub never delays it', async () => {
  const snapshot = workspaceSnapshot()
  const pendingRemote = deferred()
  const localFirst = await startPanel({
    payload: okPayload(snapshot),
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead() {
      return pendingRemote.promise
    },
  })
  titleButtonIn(localFirst.dom.content, 'AA-1').click()
  await flush(3)
  let text = reviewSectionText(localFirst.dom.content)
  assert.match(text, /Verdict: Approved/)
  assert.match(text, /Changes requested/)
  assert.match(text, /Rename the helper to match the ticket/)
  assert.match(text, /Reading from GitHub/)
  pendingRemote.resolve(sampleRemoteAnswer('AA-1'))
  await flush(3)
  text = reviewSectionText(localFirst.dom.content)
  assert.match(text, /Open comments: 1/)
  assert.match(detailsText(localFirst.dom.content), /Size of the change: 3 files, 42 additions, 7 deletions/)
  assert.match(checksSectionText(localFirst.dom.content), /Failing/)

  const pendingLocal = deferred()
  const remoteFirst = await startPanel({
    payload: okPayload(snapshot),
    reviewRead() {
      return pendingLocal.promise
    },
    reviewRemoteRead: sampleRemoteAnswer('AA-1'),
  })
  titleButtonIn(remoteFirst.dom.content, 'AA-1').click()
  await flush(3)
  text = reviewSectionText(remoteFirst.dom.content)
  assert.match(text, /Reading the review\.\.\./)
  assert.match(text, /Open comments: 1/)
  assert.match(checksSectionText(remoteFirst.dom.content), /Checks: Failing/)
  pendingLocal.resolve(sampleReviewAnswer('AA-1'))
  await flush(3)
  text = reviewSectionText(remoteFirst.dom.content)
  assert.match(text, /Verdict: Approved/)
  assert.match(text, /Open comments: 1/)
})

test('the Review section renders in the side panel and wide tab above Sessions with local parts before GitHub parts', async () => {
  for (const surface of ['panel', 'editor']) {
    const panel = await startPanel({
      payload: okPayload(workspaceSnapshot()),
      surface,
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: sampleRemoteAnswer('AA-1'),
      sessionsRead: sampleSessionsAnswer('AA-1'),
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    const details = detailsIn(panel.dom.content)
    const reviewSection = elements(details).find(
      (node) => node.tagName === 'SECTION' && hasClass(node, 'review'),
    )
    const sessionsSection = elements(details).find(
      (node) => node.tagName === 'SECTION' && hasClass(node, 'sessions'),
    )
    assert.ok(reviewSection, `${surface} shows the Review section`)
    assert.ok(sessionsSection, `${surface} shows the Sessions section`)
    const indexReview = details.childNodes.indexOf(reviewSection)
    const indexSessions = details.childNodes.indexOf(sessionsSection)
    assert.ok(indexReview !== -1 && indexSessions !== -1 && indexReview < indexSessions, `${surface} places Review above Sessions`)
    const text = reviewSection.textContent
    const localIndex = text.indexOf('Verdict: Approved')
    const findingsIndex = text.indexOf('Rename the helper')
    const remoteIndex = text.indexOf('Open comments')
    assert.ok(localIndex !== -1 && findingsIndex !== -1 && remoteIndex !== -1)
    assert.ok(localIndex < remoteIndex && findingsIndex < remoteIndex, `${surface} shows local parts before GitHub parts`)
    assert.ok(text.indexOf('Rounds') < remoteIndex)
    assert.ok(text.indexOf('Findings') < remoteIndex)
  }
})

test('the Review section shows every local state word, omitted counts, shortened markers and the stopped line', async () => {
  const snapshot = workspaceSnapshot()

  async function renderWith(options) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      ...options,
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    return panel
  }

  const noReview = await renderWith({
    reviewRead: sampleReviewAnswer('AA-1', { review: null, factoryFilesOk: true }),
  })
  assert.match(reviewSectionText(noReview.dom.content), /No review yet/)

  const failedFiles = await renderWith({
    reviewRead: sampleReviewAnswer('AA-1', { review: null, factoryFilesOk: false }),
  })
  assert.match(reviewSectionText(failedFiles.dom.content), /The review could not be read/)
  assert.doesNotMatch(reviewSectionText(failedFiles.dom.content), /No review yet/)

  const noFindings = await renderWith({
    reviewRead: sampleReviewAnswer('AA-1', {
      review: sampleReviewData({ findings: [], findingsOmitted: 0 }),
    }),
  })
  assert.match(reviewSectionText(noFindings.dom.content), /No findings/)

  const longText = 'a'.repeat(2000)
  const shortened = await renderWith({
    reviewRead: sampleReviewAnswer('AA-1', {
      review: sampleReviewData({
        stopped: true,
        roundsOmitted: 2,
        findingsOmitted: 3,
        findings: [
          {
            id: 'F9',
            blocking: true,
            status: 'open',
            text: null,
            textShortened: false,
            answer: null,
            answerShortened: false,
            note: null,
            noteShortened: false,
            firstRound: 1,
            lastRound: 1,
          },
          {
            id: 'F10',
            blocking: false,
            status: 'open',
            text: longText,
            textShortened: true,
            answer: longText,
            answerShortened: true,
            note: longText,
            noteShortened: true,
            firstRound: 1,
            lastRound: 1,
          },
        ],
      }),
    }),
  })
  const shortenedText = reviewSectionText(shortened.dom.content)
  assert.match(shortenedText, /This finding text could not be shown/)
  assert.match(shortenedText, /The review stopped at the round limit/)
  assert.match(shortenedText, /2 older rounds are not shown/)
  assert.match(shortenedText, /3 findings are not shown/)
  assert.ok((shortenedText.match(/Shortened/g) || []).length >= 3)

  const unsupported = await renderWith({
    reviewRead: { state: 'unsupported' },
    reviewRemoteRead: 'PENDING',
  })
  const unsupportedText = reviewSectionText(unsupported.dom.content)
  assert.match(unsupportedText, /Update the factory to use this/)
  assert.doesNotMatch(unsupportedText, /Reading from GitHub|Verdict|Open comments/)
  assert.doesNotMatch(unsupportedText, /could not be read/)

  const noClaim = await renderWith({ reviewRead: { state: 'no-claim', issue: 'AA-1' } })
  assert.match(reviewSectionText(noClaim.dom.content), /No review recorded/)

  const ambiguous = await renderWith({ reviewRead: { state: 'ambiguous', issue: 'AA-1' } })
  assert.match(
    reviewSectionText(ambiguous.dom.content),
    /Sessions could not be read because the ticket was found in more than one repository\./,
  )

  for (const state of ['read-failed', 'timed-out', 'busy', 'unavailable']) {
    const failed = await renderWith({ reviewRead: { state, issue: 'AA-1' } })
    assert.match(reviewSectionText(failed.dom.content), /The review could not be read/)
    assert.doesNotMatch(reviewSectionText(failed.dom.content), /No review yet/)
  }
})

test('the Review section shows every GitHub state word and never claims no comments for an unreadable part', async () => {
  const snapshot = workspaceSnapshot()

  async function renderWith(options) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      reviewRead: sampleReviewAnswer('AA-1'),
      ...options,
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    return panel
  }

  const pending = await renderWith({ reviewRemoteRead: 'PENDING' })
  assert.match(reviewSectionText(pending.dom.content), /Reading from GitHub/)
  assert.match(reviewSectionText(pending.dom.content), /Verdict: Approved/)
  assert.match(checksSectionText(pending.dom.content), /Reading from GitHub/)
  assert.match(changesSectionText(pending.dom.content), /Reading from GitHub/)
  assert.doesNotMatch(
    changesSectionText(pending.dom.content),
    /could not read|No pull request yet|Update the factory to use this/,
  )

  const unsupported = await renderWith({ reviewRemoteRead: { state: 'unsupported' } })
  const unsupportedText = reviewSectionText(unsupported.dom.content)
  assert.match(unsupportedText, /Verdict: Approved/)
  assert.match(unsupportedText, /Update the factory to use this/)
  assert.match(unsupportedText, /Findings/)
  assert.doesNotMatch(unsupportedText, /Open comments|Checks:/)
  assert.match(checksSectionText(unsupported.dom.content), /Update the factory to use this/)
  assert.match(changesSectionText(unsupported.dom.content), /Update the factory to use this/)
  assert.doesNotMatch(
    changesSectionText(unsupported.dom.content),
    /could not read|Reading from GitHub|No pull request yet/,
  )

  const noPr = await renderWith({
    reviewRemoteRead: { state: 'no-pull-request', issue: 'AA-1', remote: null, forgeOk: false },
  })
  const noPrText = reviewSectionText(noPr.dom.content)
  assert.match(noPrText, /No pull request yet/)
  assert.doesNotMatch(noPrText, /Open comments|Checks:/)
  const noPrChanges = changesSectionText(noPr.dom.content)
  assert.match(noPrChanges, /No pull request yet/)
  assert.equal(noPrChanges.split('No pull request yet').length - 1, 1)
  assert.doesNotMatch(
    noPrChanges,
    /could not read|Reading from GitHub|Update the factory to use this/,
  )
  assert.match(checksSectionText(noPr.dom.content), /No pull request yet/)

  for (const state of ['read-failed', 'timed-out', 'busy', 'unavailable']) {
    const failed = await renderWith({
      reviewRemoteRead: { state, issue: 'AA-1', remote: null, forgeOk: false },
    })
    const text = reviewSectionText(failed.dom.content)
    assert.match(text, /Verdict: Approved/)
    assert.match(text, /Open comments: could not read/)
    assert.match(checksSectionText(failed.dom.content), /Checks: could not read/)
    assert.match(checksSectionText(failed.dom.content), /Overall checks result: could not read/)
    assert.match(changesSectionText(failed.dom.content), /Size of the change: could not read/)
    assert.doesNotMatch(
      changesSectionText(failed.dom.content),
      /Reading from GitHub|Update the factory to use this/,
    )
    assert.doesNotMatch(text + checksSectionText(failed.dom.content), /No open comments|No checks/)
    assert.doesNotMatch(text, /no comments/i)
  }

  const nullParts = await renderWith({
    reviewRemoteRead: sampleRemoteAnswer('AA-1', {
      remote: {
        pullRequest: null,
        diff: null,
        checks: null,
        checksOmitted: null,
        checksSummary: null,
        threads: null,
        threadsOmitted: null,
        unresolvedThreads: null,
      },
    }),
  })
  const nullText = reviewSectionText(nullParts.dom.content)
  assert.match(nullText, /Open comments: could not read/)
  assert.match(checksSectionText(nullParts.dom.content), /Checks: could not read/)
  assert.match(changesSectionText(nullParts.dom.content), /Size of the change: could not read/)
  assert.doesNotMatch(nullText + checksSectionText(nullParts.dom.content), /No open comments|No checks/)
  assert.doesNotMatch(nullText, /no comments/i)

  const empty = await renderWith({
    reviewRemoteRead: sampleRemoteAnswer('AA-1', {
      remote: sampleRemoteData({
        threads: [],
        unresolvedThreads: 0,
        checks: [],
        checksSummary: 'none',
        threadsOmitted: 0,
        checksOmitted: 0,
      }),
    }),
  })
  const emptyText = reviewSectionText(empty.dom.content)
  assert.match(emptyText, /No open comments/)
  assert.match(checksSectionText(empty.dom.content), /No checks/)
  assert.match(changesSectionText(empty.dom.content), /Size of the change: 3 files, 42 additions, 7 deletions/)

  const pendingChecks = await renderWith({
    reviewRemoteRead: sampleRemoteAnswer('AA-1', {
      remote: sampleRemoteData({ checksSummary: 'pending' }),
    }),
  })
  assert.match(checksSectionText(pendingChecks.dom.content), /Checks: Pending/)
  const passingChecks = await renderWith({
    reviewRemoteRead: sampleRemoteAnswer('AA-1', {
      remote: sampleRemoteData({ checksSummary: 'passing' }),
    }),
  })
  const passingText = checksSectionText(passingChecks.dom.content)
  assert.match(passingText, /Checks: Passing/)
  assert.match(passingText, /build, .*Pass/)
  assert.match(passingText, /unit, .*Fail/)

  const listed = await renderWith({
    reviewRemoteRead: sampleRemoteAnswer('AA-1', {
      remote: sampleRemoteData({
        unresolvedThreads: 5,
        threadsOmitted: 4,
        checksOmitted: 2,
        threads: [
          {
            author: 'reviewer-bot',
            authorIsBot: true,
            path: 'src/app.js',
            line: 7,
            body: 'Please cover this branch',
            bodyShortened: true,
            replyCount: 2,
            repliesOk: false,
          },
        ],
      }),
    }),
  })
  const listedText = reviewSectionText(listed.dom.content)
  assert.match(listedText, /Open comments: 5/)
  assert.match(listedText, /reviewer-bot, bot, src\/app\.js:7, 2 replies/)
  assert.match(listedText, /Please cover this branch/)
  assert.match(listedText, /Shortened/)
  assert.match(listedText, /4 open comments are not shown/)
  assert.match(checksSectionText(listed.dom.content), /2 checks are not shown/)
  assert.match(listedText, /Some replies could not be read/)
})

test('What it changes follows every GitHub read state and never reports a false failure', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'State ticket',
        pr: {
          number: 42,
          url: 'https://github.com/example-org/alpha/pull/42',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
  })
  async function renderWith(options) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      reviewRead: sampleReviewAnswer('AA-1'),
      ...options,
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    return panel
  }

  const pending = await renderWith({ reviewRemoteRead: 'PENDING' })
  const pendingChanges = changesSectionText(pending.dom.content)
  assert.match(pendingChanges, /Reading from GitHub/)
  assert.doesNotMatch(
    pendingChanges,
    /could not read|Update the factory to use this|No pull request yet/,
  )
  assert.match(checksSectionText(pending.dom.content), /Reading from GitHub/)

  const unsupported = await renderWith({ reviewRemoteRead: { state: 'unsupported' } })
  const unsupportedChanges = changesSectionText(unsupported.dom.content)
  assert.match(unsupportedChanges, /Update the factory to use this/)
  assert.doesNotMatch(
    unsupportedChanges,
    /could not read|Reading from GitHub|No pull request yet/,
  )
  assert.match(checksSectionText(unsupported.dom.content), /Update the factory to use this/)

  const noPr = await renderWith({
    reviewRemoteRead: { state: 'no-pull-request', issue: 'AA-1', remote: null, forgeOk: false },
  })
  const noPrChanges = changesSectionText(noPr.dom.content)
  assert.match(noPrChanges, /No pull request yet/)
  assert.equal(noPrChanges.split('No pull request yet').length - 1, 1)
  assert.doesNotMatch(
    noPrChanges,
    /could not read|Reading from GitHub|Update the factory to use this/,
  )
  assert.match(checksSectionText(noPr.dom.content), /No pull request yet/)

  const failed = await renderWith({
    reviewRemoteRead: { state: 'read-failed', issue: 'AA-1', remote: null, forgeOk: false },
  })
  const failedChanges = changesSectionText(failed.dom.content)
  assert.match(failedChanges, /Size of the change: could not read/)
  assert.doesNotMatch(
    failedChanges,
    /Reading from GitHub|Update the factory to use this|No pull request yet/,
  )
  assert.match(checksSectionText(failed.dom.content), /Checks: could not read/)
})

test('Checks, What it changes and Code review agree on every review read state', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'State table ticket',
        pr: {
          number: 42,
          url: 'https://github.com/example-org/alpha/pull/42',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
  })
  const failureStates = ['read-failed', 'failed', 'timed-out', 'busy', 'unavailable']
  const rows = [
    {
      state: 'reading',
      checks: ['Reading from GitHub'],
      changes: ['Reading from GitHub'],
      review: ['Reading the review...', 'Reading from GitHub'],
      forbidden: ['could not read', 'No review recorded'],
    },
    {
      state: 'ok',
      checks: ['Checks: Failing'],
      changes: ['Size of the change: 3 files, 42 additions, 7 deletions'],
      review: ['Verdict: Approved', 'Open comments: 1'],
      forbidden: ['could not read'],
    },
    {
      state: 'unsupported',
      checks: ['Update the factory to use this'],
      changes: ['Update the factory to use this'],
      review: ['Update the factory to use this'],
      forbidden: ['could not read'],
    },
    {
      state: 'no-claim',
      checks: ['No review recorded'],
      changes: ['No review recorded'],
      review: ['No review recorded'],
      forbidden: ['could not read'],
    },
    {
      state: 'ambiguous',
      checks: [reviewKit.REVIEW_AMBIGUOUS_MESSAGE],
      changes: [reviewKit.REVIEW_AMBIGUOUS_MESSAGE],
      review: [reviewKit.REVIEW_AMBIGUOUS_MESSAGE],
      forbidden: ['could not read'],
    },
    {
      state: 'no-pull-request',
      checks: ['No pull request yet'],
      changes: ['No pull request yet'],
      review: ['No pull request yet'],
      forbidden: ['could not read'],
    },
    ...failureStates.map((state) => ({
      state,
      checks: ['Checks: could not read', 'Overall checks result: could not read'],
      changes: ['Size of the change: could not read'],
      review: ['The review could not be read', 'Open comments: could not read'],
      forbidden: ['Reading from GitHub', 'No review yet', 'Checks: Passing'],
    })),
    {
      state: 'mystery-state',
      checks: ['The read result is unknown'],
      changes: ['The read result is unknown'],
      review: ['The read result is unknown'],
      forbidden: ['could not read', 'Checks: Passing', 'Pass', 'No review yet'],
    },
  ]

  function answersFor(state) {
    if (state === 'reading') {
      return { reviewRead: 'PENDING', reviewRemoteRead: 'PENDING' }
    }
    if (state === 'ok') {
      return {
        reviewRead: sampleReviewAnswer('AA-1'),
        reviewRemoteRead: sampleRemoteAnswer('AA-1'),
      }
    }
    if (state === 'no-pull-request') {
      return {
        reviewRead: sampleReviewAnswer('AA-1'),
        reviewRemoteRead: {
          state,
          issue: 'AA-1',
          remote: null,
          forgeOk: false,
          approval: null,
          pullRequest: null,
        },
      }
    }
    return {
      reviewRead: {
        state,
        issue: 'AA-1',
        review: null,
        factoryFilesOk: false,
        prNumber: 42,
      },
      reviewRemoteRead: {
        state,
        issue: 'AA-1',
        remote: null,
        forgeOk: false,
        approval: null,
        pullRequest: null,
      },
    }
  }

  for (const row of rows) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      ...answersFor(row.state),
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    const sections = {
      Checks: checksSectionText(panel.dom.content),
      'What it changes': changesSectionText(panel.dom.content),
      'Code review': reviewSectionText(panel.dom.content),
    }
    for (const name of ['Checks', 'What it changes', 'Code review']) {
      const text = sections[name]
      for (const expected of row[name === 'What it changes' ? 'changes' : name === 'Code review' ? 'review' : 'checks']) {
        assert.ok(
          text.includes(expected),
          `${row.state} ${name} should show ${JSON.stringify(expected)}, got ${JSON.stringify(text)}`,
        )
      }
      for (const forbidden of row.forbidden) {
        assert.equal(
          text.includes(forbidden),
          false,
          `${row.state} ${name} should not show ${JSON.stringify(forbidden)}, got ${JSON.stringify(text)}`,
        )
      }
    }
  }
})

test('the Review section shows review text that looks like a file path in full as text nodes', async () => {
  const snapshot = workspaceSnapshot()
  const rawReview = sampleReviewData({
    findings: [
      {
        id: 'F1',
        blocking: true,
        status: 'open',
        text: 'test / unit (pull_request)',
        answer: null,
        note: null,
        firstRound: 1,
        lastRound: 1,
      },
    ],
  })
  const rawRemote = sampleRemoteData({
    checks: [
      {
        name: 'The save / delete paths are not tested',
        state: 'pass',
        at: null,
      },
    ],
  })
  const shapedReview = shapeReview(rawReview)
  const shapedRemote = shapeRemote(rawRemote)
  assert.equal(shapedReview.findings[0].text, 'test / unit (pull_request)')
  assert.equal(shapedRemote.checks[0].name, 'The save / delete paths are not tested')
  const panel = await startPanel({
    payload: okPayload(snapshot),
    reviewRead: sampleReviewAnswer('AA-1', { review: shapedReview }),
    reviewRemoteRead: sampleRemoteAnswer('AA-1', { remote: shapedRemote }),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  const section = detailsIn(panel.dom.content)
  assert.ok(section)
  const text = section.textContent
  assert.ok(text.includes('test / unit (pull_request)'))
  assert.ok(text.includes('The save / delete paths are not tested'))
  const textNodes = walk(section).filter((node) => node.nodeType === 3)
  assert.ok(
    textNodes.some((node) => node.textContent === 'test / unit (pull_request)'),
    'finding text is a text node',
  )
  assert.ok(
    textNodes.some((node) => node.textContent.includes('The save / delete paths are not tested')),
    'check name is a text node',
  )
})

test('the Review section shows the reviewed commit and the moved or unknown commit words', async () => {
  const snapshot = workspaceSnapshot()

  async function reviewTextFor(review, remote) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      reviewRead: sampleReviewAnswer('AA-1', { review }),
      reviewRemoteRead: sampleRemoteAnswer('AA-1', { remote }),
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    return reviewSectionText(panel.dom.content)
  }

  const sameText = await reviewTextFor(sampleReviewData(), sampleRemoteData())
  assert.match(sameText, /Reviewed commit: 0123456789ab/)
  assert.doesNotMatch(sameText, /The pull request has changed since this review/)
  assert.doesNotMatch(sameText, /Could not check whether/)

  const movedText = await reviewTextFor(
    sampleReviewData(),
    sampleRemoteData({
      pullRequest: {
        number: 42,
        state: 'open',
        headSha: 'ffffffffffffffffffffffffffffffffffffffff',
        headShaShort: 'ffffffffffff',
      },
    }),
  )
  assert.match(movedText, /The pull request has changed since this review/)

  const shortHeadText = await reviewTextFor(
    sampleReviewData({
      rounds: [
        {
          round: 1,
          verdict: 'approved',
          head: 'ABC1234',
          at: '2026-02-01T11:20:00Z',
          count: 0,
          blocking: 0,
          new: 0,
          repeated: 0,
        },
      ],
    }),
    sampleRemoteData({
      pullRequest: {
        number: 42,
        state: 'open',
        headSha: 'abc1234def56',
        headShaShort: 'abc1234def56',
      },
    }),
  )
  assert.match(shortHeadText, /Reviewed commit: ABC1234/)
  assert.doesNotMatch(shortHeadText, /The pull request has changed since this review/)
  assert.doesNotMatch(shortHeadText, /Could not check whether/)

  const unknownText = await reviewTextFor(
    sampleReviewData({
      rounds: [
        {
          round: 1,
          verdict: 'approved',
          head: null,
          at: '2026-02-01T11:20:00Z',
          count: 0,
          blocking: 0,
          new: 0,
          repeated: 0,
        },
      ],
    }),
    sampleRemoteData(),
  )
  assert.match(unknownText, /Reviewed commit: unknown/)
  assert.match(unknownText, /Could not check whether the pull request has changed since this review/)
  assert.doesNotMatch(unknownText, /The pull request has changed since this review/)

  const remoteUnknown = await reviewTextFor(sampleReviewData(), sampleRemoteData({ pullRequest: null }))
  assert.match(remoteUnknown, /Could not check whether the pull request has changed since this review/)
  assert.doesNotMatch(remoteUnknown, /The pull request has changed since this review/)
})

test('the Review section shows the reviewed commit in every GitHub state and says it could not check only after the read is no longer running', async () => {
  const snapshot = workspaceSnapshot()
  async function textFor(options) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      reviewRead: sampleReviewAnswer('AA-1'),
      ...options,
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    return reviewSectionText(panel.dom.content)
  }
  const sentence = 'Could not check whether the pull request has changed since this review'
  const countSentence = (text) => text.split(sentence).length - 1

  const pending = await textFor({ reviewRemoteRead: 'PENDING' })
  assert.match(pending, /Reviewed commit: 0123456789ab/)
  assert.equal(countSentence(pending), 0)
  assert.ok(pending.indexOf('Verdict: Approved') < pending.indexOf('Reviewed commit:'))
  assert.ok(pending.indexOf('Findings') < pending.indexOf('Reviewed commit:'))
  assert.ok(pending.indexOf('Reviewed commit:') < pending.indexOf('Reading from GitHub'))

  const unsupported = await textFor({ reviewRemoteRead: { state: 'unsupported' } })
  assert.match(unsupported, /Reviewed commit: 0123456789ab/)
  assert.equal(countSentence(unsupported), 1)
  assert.match(unsupported, /Update the factory to use this/)
  assert.ok(
    unsupported.indexOf('Reviewed commit:') <
      unsupported.indexOf('Update the factory to use this'),
  )

  const noPr = await textFor({
    reviewRemoteRead: { state: 'no-pull-request', issue: 'AA-1', remote: null, forgeOk: false },
  })
  assert.match(noPr, /Reviewed commit: 0123456789ab/)
  assert.match(noPr, /No pull request yet/)
  assert.equal(countSentence(noPr), 1)
  assert.ok(noPr.indexOf('Reviewed commit:') < noPr.indexOf('No pull request yet'))

  for (const state of ['read-failed', 'timed-out', 'busy', 'unavailable']) {
    const failed = await textFor({
      reviewRemoteRead: { state, issue: 'AA-1', remote: null, forgeOk: false },
    })
    assert.match(failed, /Reviewed commit: 0123456789ab/)
    assert.equal(countSentence(failed), 1)
    assert.ok(failed.indexOf('Reviewed commit:') < failed.indexOf('Open comments: could not read'))
  }

  const unknownRemote = await textFor({
    reviewRemoteRead: sampleRemoteAnswer('AA-1', {
      remote: sampleRemoteData({ pullRequest: null }),
    }),
  })
  assert.match(unknownRemote, /Reviewed commit: 0123456789ab/)
  assert.equal(countSentence(unknownRemote), 1)
  assert.ok(unknownRemote.indexOf('Reviewed commit:') < unknownRemote.indexOf('Open comments'))

  const same = await textFor({ reviewRemoteRead: sampleRemoteAnswer('AA-1') })
  assert.equal(countSentence(same), 0)
  assert.doesNotMatch(same, /The pull request has changed since this review/)
})

test('the Review section says malformed local lists could not be read and keeps the checks when the summary is unreadable', async () => {
  const snapshot = workspaceSnapshot()
  async function textFor(options) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: sampleRemoteAnswer('AA-1'),
      ...options,
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    return reviewSectionText(panel.dom.content)
  }

  const malformedLocal = await textFor({
    reviewRead: sampleReviewAnswer('AA-1', {
      review: sampleReviewData({ rounds: null, findings: null }),
    }),
  })
  assert.match(malformedLocal, /Rounds: could not read/)
  assert.match(malformedLocal, /Findings: could not read/)
  assert.doesNotMatch(malformedLocal, /No rounds recorded|No findings/)

  const nullSummaryPanel = await (async () => {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: sampleRemoteAnswer('AA-1', {
        remote: sampleRemoteData({ checksSummary: null }),
      }),
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    return checksSectionText(panel.dom.content)
  })()
  assert.match(nullSummaryPanel, /Overall checks result: could not read/)
  assert.match(nullSummaryPanel, /build, .*Pass|build, Pass/)
  assert.match(nullSummaryPanel, /unit, .*Fail|unit, Fail/)
  assert.doesNotMatch(nullSummaryPanel, /Checks: could not read/)
  assert.doesNotMatch(nullSummaryPanel, /No checks/)

  const badSummary = await (async () => {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: sampleRemoteAnswer('AA-1', {
        remote: sampleRemoteData({ checksSummary: 'other' }),
      }),
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    return checksSectionText(panel.dom.content)
  })()
  assert.match(badSummary, /Overall checks result: could not read/)
  assert.match(badSummary, /build, .*Pass|build, Pass/)
})

test('the review.remote.read deadline covers a queued remote read and a waiting read is not shown as failed', async (t) => {
  const longestRemoteRead = REMOTE_DETAIL_TIMEOUT_MS + KILL_GRACE_MS + CLOSE_FALLBACK_MS
  const longestQueuedRemote = longestRemoteRead * 2
  const snapshot = workspaceSnapshot()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = deferred()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead() {
      return pending.promise
    },
    enforceRequestTimeout: true,
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  const timeoutMs = panel.reviewRemoteRequests[0].options.timeoutMs
  assert.ok(
    timeoutMs > longestQueuedRemote,
    `review.remote.read deadline ${timeoutMs} covers ${longestQueuedRemote}`,
  )
  t.mock.timers.tick(longestQueuedRemote)
  await flush(3)
  const waitingText = reviewSectionText(panel.dom.content)
  assert.match(waitingText, /Reading from GitHub/)
  assert.doesNotMatch(
    waitingText,
    /Open comments: could not read|Checks: could not read|Size of the change: could not read/,
  )
  assert.match(waitingText, /Reviewed commit: 0123456789ab/)
  assert.doesNotMatch(waitingText, /Could not check whether/)

  pending.resolve(sampleRemoteAnswer('AA-1'))
  await flush(3)
  const resolvedText = reviewSectionText(panel.dom.content)
  assert.match(resolvedText, /Open comments: 1/)
  assert.match(checksSectionText(panel.dom.content), /Checks: Failing/)
  assert.match(changesSectionText(panel.dom.content), /Size of the change: 3 files, 42 additions, 7 deletions/)
  assert.doesNotMatch(resolvedText, /Reading from GitHub/)
})

test('hostile review text and GitHub text render as inert text nodes only', async () => {
  const hostile = '<b onclick=alert(1)>bold</b> <script>alert(1)</script> [link](https://example.invalid/x)'
  const snapshot = workspaceSnapshot()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    reviewRead: sampleReviewAnswer('AA-1', {
      review: sampleReviewData({
        findings: [
          {
            id: 'F1',
            blocking: true,
            status: 'open',
            text: hostile,
            textShortened: false,
            answer: 'not fixed - <i>waiting</i>',
            answerShortened: false,
            note: '[note](https://example.invalid/note)',
            noteShortened: false,
            firstRound: 1,
            lastRound: 1,
          },
        ],
      }),
    }),
    reviewRemoteRead: sampleRemoteAnswer('AA-1', {
      remote: sampleRemoteData({
        threads: [
          {
            author: '<u onclick=alert(1)>author</u>',
            authorIsBot: false,
            path: 'src/<i>app</i>.js',
            line: 7,
            body: hostile,
            bodyShortened: false,
            replyCount: 0,
            repliesOk: true,
          },
        ],
        checks: [{ name: '<b onclick=alert(1)>check</b>', state: 'pass', at: null }],
      }),
    }),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  const section = detailsIn(panel.dom.content)
  assert.ok(section)
  const text = section.textContent
  assert.ok(text.includes(hostile))
  assert.ok(text.includes('not fixed - <i>waiting</i>'))
  assert.ok(text.includes('[note](https://example.invalid/note)'))
  assert.ok(text.includes('<u onclick=alert(1)>author</u>'))
  assert.ok(text.includes('src/<i>app</i>.js'))
  assert.ok(text.includes('<b onclick=alert(1)>check</b>'))
  const nodes = elements(section)
  for (const node of nodes) {
    assert.equal(['A', 'IMG', 'SCRIPT', 'IFRAME', 'LINK', 'B', 'I', 'U'].includes(node.tagName), false, `unexpected element ${node.tagName}`)
    for (const attr of ['href', 'src', 'onclick', 'onerror', 'onmouseover']) {
      assert.equal(node.hasAttribute(attr), false, `unexpected attribute ${attr}`)
    }
  }
  const scriptNodes = walk(section).filter((node) => node.nodeType === 3 && /<script>/.test(node.textContent))
  assert.ok(scriptNodes.length >= 1, 'script text stays a text node')
  assert.equal(panel.reviewRequests.length, 1)
  assert.equal(panel.reviewRemoteRequests.length, 1)
})

test('the review section mutes with stale data like Sessions', async () => {
  const snapshot = workspaceSnapshot()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: sampleRemoteAnswer('AA-1'),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.match(reviewSectionText(panel.dom.content), /Verdict: Approved/)
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), false)
  panel.handlers['status.changed']({
    state: 'timed-out',
    reason: 'sample-timeout',
    readAt: '2026-02-01T12:05:00Z',
    snapshot: null,
    lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
  })
  await flush(3)
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
  const section = elements(panel.dom.content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'review'),
  )
  assert.ok(section)
  assert.equal(elements(section).some((node) => hasClass(node, 'review-facts') && hasClass(node, 'muted')), true)
  assert.equal(elements(section).some((node) => hasClass(node, 'review-finding') && hasClass(node, 'muted')), true)
  assert.match(section.textContent, /Verdict: Approved/)
})

test('a late review answer for another ticket is discarded and changing ticket starts fresh reads', async () => {
  const snapshot = workspaceSnapshot()
  const pendingLocal = {}
  const pendingRemote = {}
  const panel = await startPanel({
    payload: okPayload(snapshot),
    reviewRead(args) {
      const entry = deferred()
      pendingLocal[args.issue] = entry
      return entry.promise
    },
    reviewRemoteRead(args) {
      const entry = deferred()
      pendingRemote[args.issue] = entry
      return entry.promise
    },
    sessionsRead: sampleSessionsAnswer('AA-1'),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  backButtonIn(panel.dom.content).click()
  titleButtonIn(panel.dom.content, 'AA-2').click()
  await flush(3)
  assert.equal(panel.reviewRequests.length, 2)
  assert.equal(panel.reviewRemoteRequests.length, 2)
  pendingLocal['AA-1'].resolve(sampleReviewAnswer('AA-1'))
  pendingRemote['AA-1'].resolve(sampleRemoteAnswer('AA-1'))
  await flush(3)
  let text = reviewSectionText(panel.dom.content)
  assert.doesNotMatch(text, /Verdict: Approved|Open comments: 1/)
  assert.match(text, /Reading the review\.\.\./)
  assert.match(text, /Reading from GitHub/)
  pendingLocal['AA-2'].resolve(sampleReviewAnswer('AA-1'))
  pendingRemote['AA-2'].resolve(sampleRemoteAnswer('AA-1'))
  await flush(3)
  text = reviewSectionText(panel.dom.content)
  assert.doesNotMatch(text, /Verdict: Approved|Open comments: 1/)
  assert.match(text, /Reading the review\.\.\./)

  backButtonIn(panel.dom.content).click()
  await flush(3)
  assert.equal(reviewSectionText(panel.dom.content), '')
})

test('the new demo review states render with inert text and the update messages', async () => {
  const base = '?demo=1&open=ZZ-101'
  async function demoFor(extra) {
    const panel = await startPanel({
      noOrca: true,
      location: { protocol: 'https:', search: `${base}${extra ? `&state=${extra}` : ''}` },
    })
    await flush(3)
    return panel
  }

  const standard = await demoFor('')
  const standardText = reviewSectionText(standard.dom.content)
  assert.match(standardText, /Verdict: Approved/)
  assert.match(standardText, /Open comments: 1/)
  assert.match(checksSectionText(standard.dom.content), /Checks: Passing/)
  assert.match(changesSectionText(standard.dom.content), /Size of the change: 3 files, 42 additions, 7 deletions/)
  assert.match(standardText, /Reviewed commit: 0123456789ab/)

  const none = await demoFor('review-none')
  assert.match(reviewSectionText(none.dom.content), /No review yet/)

  const failed = await demoFor('review-failed')
  assert.match(reviewSectionText(failed.dom.content), /The review could not be read/)

  const unsupported = await demoFor('review-unsupported')
  const unsupportedText = reviewSectionText(unsupported.dom.content)
  assert.match(unsupportedText, /Update the factory to use this/)
  assert.doesNotMatch(unsupportedText, /Verdict: Approved|Open comments/)

  const remoteFailed = await demoFor('review-remote-failed')
  const remoteFailedText = reviewSectionText(remoteFailed.dom.content)
  assert.match(remoteFailedText, /Verdict: Approved/)
  assert.match(remoteFailedText, /Open comments: could not read/)
  assert.match(checksSectionText(remoteFailed.dom.content), /Checks: could not read/)
  assert.match(changesSectionText(remoteFailed.dom.content), /Size of the change: could not read/)
  assert.doesNotMatch(remoteFailedText, /No open comments|no comments/i)

  const moved = await demoFor('review-moved')
  assert.match(reviewSectionText(moved.dom.content), /The pull request has changed since this review/)

  const hostile = await demoFor('review-hostile')
  const hostileSection = elements(hostile.dom.content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'review'),
  )
  assert.ok(hostileSection)
  const hostileText = hostileSection.textContent
  assert.ok(hostileText.includes('<b onclick=alert(1)>bold</b>'))
  assert.ok(hostileText.includes('<script>alert(1)</script>'))
  assert.ok(hostileText.includes('[link](https://example.invalid/x)'))
  assert.ok(hostileText.includes('Shortened'))
  assert.match(hostileText, /The review stopped at the round limit/)
  assert.match(hostileText, /2 older rounds are not shown/)
  assert.match(hostileText, /3 findings are not shown/)
  for (const node of elements(hostileSection)) {
    assert.equal(['A', 'IMG', 'SCRIPT', 'IFRAME', 'LINK', 'B', 'I', 'U'].includes(node.tagName), false, `unexpected element ${node.tagName}`)
    for (const attr of ['href', 'src', 'onclick', 'onerror', 'onmouseover']) {
      assert.equal(node.hasAttribute(attr), false, `unexpected attribute ${attr}`)
    }
  }
})

test('the review section renders in details opened from the side panel board and late reads keep focus and scroll', async () => {
  const snapshot = workspaceSnapshot()
  const local = deferred()
  const remote = deferred()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead() {
      return local.promise
    },
    reviewRemoteRead() {
      return remote.promise
    },
    sessionsRead: sampleSessionsAnswer('AA-1'),
  })
  resizePanelWidth(panel, 700)
  assert.ok(boardIn(panel.dom.content))
  focusById(panel.dom.content, 'title|AA-1').click()
  await flush(3)
  assert.ok(detailsIn(panel.dom.content))
  assert.ok(buttonByText(panel.dom.content, 'Close'))
  assert.match(reviewSectionText(panel.dom.content), /Reading the review\.\.\./)
  assert.match(reviewSectionText(panel.dom.content), /Reading from GitHub/)
  assert.equal(panel.reviewRequests.length, 1)
  assert.equal(panel.reviewRemoteRequests.length, 1)
  assert.deepEqual(panel.reviewRequests[0].args, { issue: 'AA-1' })
  assert.deepEqual(panel.reviewRemoteRequests[0].args, { issue: 'AA-1' })

  const back = buttonByText(panel.dom.content, 'Close')
  back.focus()
  const content = panel.dom.content
  const docRoot = panel.dom.document.documentElement
  const originalRemoveChild = content.removeChild.bind(content)
  let clamped = 0
  content.removeChild = function (node) {
    const result = originalRemoveChild(node)
    if (content.childNodes.length === 0) {
      docRoot.scrollTop = 0
      clamped += 1
    }
    return result
  }
  try {
    docRoot.scrollTop = 180
    local.resolve(sampleReviewAnswer('AA-1'))
    await flush(3)
    let text = reviewSectionText(panel.dom.content)
    assert.match(text, /Verdict: Approved/)
    assert.match(text, /Reading from GitHub/)
    assert.equal(docRoot.scrollTop, 180, 'a late local review read keeps the page scroll')
    assert.ok(clamped >= 1)
    assert.equal(
      panel.dom.document.activeElement,
      buttonByText(panel.dom.content, 'Close'),
      'a late local review read keeps focus in the details',
    )

    docRoot.scrollTop = 180
    remote.resolve(sampleRemoteAnswer('AA-1'))
    await flush(3)
    text = reviewSectionText(panel.dom.content)
    assert.match(text, /Open comments: 1/)
    assert.match(checksSectionText(panel.dom.content), /Checks: Failing/)
    assert.match(changesSectionText(panel.dom.content), /Size of the change: 3 files, 42 additions, 7 deletions/)
    assert.equal(docRoot.scrollTop, 180, 'a late GitHub review read keeps the page scroll')
    assert.equal(
      panel.dom.document.activeElement,
      buttonByText(panel.dom.content, 'Close'),
      'a late GitHub review read keeps focus in the details',
    )
    assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'panel-board')))

    resizePanelWidth(panel, 679)
    assert.ok(detailsIn(panel.dom.content))
    assert.ok(buttonByText(panel.dom.content, 'Close'))
    assert.match(reviewSectionText(panel.dom.content), /Open comments: 1/)
    assert.equal(panel.reviewRequests.length, 1)
    assert.equal(panel.reviewRemoteRequests.length, 1)
    assert.equal(docRoot.scrollTop, 180, 'a view switch while details are open keeps the page scroll')
  } finally {
    delete content.removeChild
  }
})

test('a late review answer from the side panel board is discarded after back and never drawn into another ticket', async () => {
  const snapshot = workspaceSnapshot()
  const pendingLocal = {}
  const pendingRemote = {}
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead(args) {
      const entry = deferred()
      pendingLocal[args.issue] = entry
      return entry.promise
    },
    reviewRemoteRead(args) {
      const entry = deferred()
      pendingRemote[args.issue] = entry
      return entry.promise
    },
    sessionsRead: sampleSessionsAnswer('AA-2'),
  })
  resizePanelWidth(panel, 700)
  assert.ok(boardIn(panel.dom.content))
  focusById(panel.dom.content, 'title|AA-1').click()
  await flush(3)
  assert.equal(detailsIn(panel.dom.content).getAttribute('data-ticket'), 'AA-1')
  assert.equal(panel.reviewRequests.length, 1)
  buttonByText(panel.dom.content, 'Close').click()
  await flush(3)
  assert.ok(boardIn(panel.dom.content))
  focusById(panel.dom.content, 'title|AA-2').click()
  await flush(3)
  assert.equal(detailsIn(panel.dom.content).getAttribute('data-ticket'), 'AA-2')
  assert.equal(panel.reviewRequests.length, 2)
  pendingLocal['AA-1'].resolve(sampleReviewAnswer('AA-1'))
  pendingRemote['AA-1'].resolve(sampleRemoteAnswer('AA-1'))
  await flush(3)
  let text = reviewSectionText(panel.dom.content)
  assert.doesNotMatch(text, /Verdict: Approved|Open comments: 1|Rename the helper/)
  assert.match(text, /Reading the review\.\.\./)
  assert.match(text, /Reading from GitHub/)

  pendingLocal['AA-2'].resolve(
    sampleReviewAnswer('AA-2', {
      review: sampleReviewData({
        rounds: [
          {
            round: 1,
            verdict: 'changes-requested',
            head: 'bbbbbbb',
            at: '2026-02-01T11:00:00Z',
            count: 1,
            blocking: 1,
            new: 1,
            repeated: 0,
          },
        ],
        findings: [],
      }),
    }),
  )
  pendingRemote['AA-2'].resolve(
    sampleRemoteAnswer('AA-2', {
      remote: sampleRemoteData({
        threads: [],
        checks: [],
        checksSummary: 'none',
        unresolvedThreads: 0,
      }),
    }),
  )
  await flush(3)
  text = reviewSectionText(panel.dom.content)
  assert.match(text, /Verdict: Changes requested/)
  assert.match(text, /No findings/)
  assert.match(text, /No open comments/)
  assert.match(checksSectionText(panel.dom.content), /No checks/)
  assert.doesNotMatch(text, /Verdict: Approved|Open comments: 1|Rename the helper/)
  assert.equal(detailsIn(panel.dom.content).getAttribute('data-ticket'), 'AA-2')
})

function boardShape(content) {
  return boardColumns(content).map((column) => {
    const badge = elements(column).find((node) => hasClass(node, 'count-badge'))
    return {
      key: column.getAttribute('data-column'),
      heading: elements(column).find((node) => hasClass(node, 'column-heading')).textContent,
      count: badge ? badge.textContent : null,
      cards: cardsIn(column).map((card) => card.textContent),
    }
  })
}

function groupHeadings(content) {
  return elements(content)
    .filter((node) => node.getAttribute('data-focus-heading') !== null && hasClass(node, 'group-heading'))
    .map((node) => node.textContent)
}

test('the panel shows the list at 699 pixels and the same board as the wide tab at 700 pixels', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'P-1', title: 'Planning ticket', stage: 'architect', status: 'working' }),
      claim({ issue: 'B-1', title: 'Building ticket', stage: 'dev', status: 'working' }),
      claim({ issue: 'C-1', title: 'Checking ticket', stage: 'qa', status: 'working' }),
      claim({
        issue: 'N-1',
        title: 'Owner ticket',
        stage: 'dev',
        status: 'needs-you-decision',
        needsOwner: true,
      }),
    ],
  })
  const side = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  assert.equal(contentWidthObserver(side).observed[0], side.dom.content)
  assert.ok(listSection(side.dom.content, 'building'))
  assert.equal(boardIn(side.dom.content), undefined)
  assert.equal(elements(side.dom.content).some((node) => hasClass(node, 'panel-board')), false)

  resizePanelWidth(side, 699)
  assert.equal(boardIn(side.dom.content), undefined)
  assert.ok(listSection(side.dom.content, 'building'))

  resizePanelWidth(side, 700)
  assert.ok(boardIn(side.dom.content))
  assert.ok(elements(side.dom.content).some((node) => hasClass(node, 'panel-board')))
  assert.equal(elements(side.dom.content).some((node) => hasClass(node, 'wide-layout')), false)
  assert.equal(listSection(side.dom.content, 'building'), undefined)
  assert.deepEqual(boardColumns(side.dom.content).map((node) => node.getAttribute('data-column')), [
    'needs-you',
    'unreleased',
    'planning',
    'building',
    'checking',
    'merging',
  ])

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  assert.ok(elements(wide.dom.content).some((node) => hasClass(node, 'wide-layout')))
  assert.deepEqual(boardShape(side.dom.content), boardShape(wide.dom.content))
  assert.deepEqual(groupHeadings(side.dom.content), [])
})

test('a showing panel board stays until the width drops below 680 pixels', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1', stage: 'dev', status: 'working' })] })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  resizePanelWidth(panel, 700)
  assert.ok(boardIn(panel.dom.content))
  resizePanelWidth(panel, 690)
  assert.ok(boardIn(panel.dom.content))
  resizePanelWidth(panel, 680)
  assert.ok(boardIn(panel.dom.content))
  resizePanelWidth(panel, 679)
  assert.equal(boardIn(panel.dom.content), undefined)
  assert.deepEqual(groupHeadings(panel.dom.content), ['Building', 'Merging'])
  resizePanelWidth(panel, 699)
  assert.equal(boardIn(panel.dom.content), undefined)
  resizePanelWidth(panel, 700)
  assert.ok(boardIn(panel.dom.content))
})

test('width changes leave the wide tab board, wrapper and controls unchanged', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', stage: 'dev', status: 'working' }),
      claim({ issue: 'AA-2', stage: 'qa', status: 'working' }),
    ],
  })
  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const before = boardShape(wide.dom.content)
  for (const width of [320, 700, 1200]) {
    resizePanelWidth(wide, width)
    assert.ok(boardIn(wide.dom.content), `board stays at ${width} pixels`)
    assert.ok(elements(wide.dom.content).some((node) => hasClass(node, 'wide-layout')))
    assert.equal(elements(wide.dom.content).some((node) => hasClass(node, 'panel-board')), false)
    assert.equal(elements(wide.dom.content).some((node) => hasClass(node, 'group')), false)
    assert.equal(buttonByText(wide.dom.content, 'Open the wide tab'), undefined)
    assert.deepEqual(boardShape(wide.dom.content), before)
  }
  const heading = elements(wide.dom.content).find((node) => hasClass(node, 'column-heading'))
  assert.equal(heading.getAttribute('tabindex'), '-1')
  assert.equal(heading.getAttribute('data-focus-heading'), '')
})

test('open details keep their session list and answer across a width switch without another read', async () => {
  const snapshot = baseSnapshot({
    claims: [claim({ issue: 'AA-1', title: 'Session ticket', stage: 'dev', status: 'working' })],
  })
  const sessionsAnswer = {
    state: 'ok',
    issue: 'AA-1',
    workspaceKnown: true,
    sessionsOmitted: 0,
    historyState: 'complete',
    sessions: [
      {
        dispatchId: 'ctx_1',
        role: 'developer',
        stage: 'dev',
        running: 'no',
        startedAt: '2026-02-01T11:30:00Z',
        model: 'example-provider/example-model',
      },
    ],
  }
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    sessionsRead: sessionsAnswer,
    sessionOpen: 'opened-session-ended',
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush()
  assert.ok(detailsIn(panel.dom.content))
  assert.equal(panel.sessionsRequests.length, 1)
  const openButton = buttonByText(panel.dom.content, 'Open workspace')
  assert.ok(openButton)
  openButton.click()
  await flush()
  await flush()
  const sessionMessageBefore = elements(panel.dom.content).find((node) => hasClass(node, 'session-message'))
  assert.ok(sessionMessageBefore)
  assert.equal(
    sessionMessageBefore.textContent,
    'This session has ended. Opened its workspace.',
  )
  const detailsTextBefore = detailsIn(panel.dom.content).textContent
  const sessionListBefore = elements(panel.dom.content).find((node) => hasClass(node, 'sessions-list'))
  assert.ok(sessionListBefore)

  resizePanelWidth(panel, 700)
  assert.ok(detailsIn(panel.dom.content))
  assert.equal(panel.sessionsRequests.length, 1)
  assert.equal(buttonByText(panel.dom.content, 'Close') !== undefined, true)
  assert.equal(detailsIn(panel.dom.content).textContent, detailsTextBefore)
  const sessionMessageAfter = elements(panel.dom.content).find((node) => hasClass(node, 'session-message'))
  assert.equal(sessionMessageAfter.textContent, sessionMessageBefore.textContent)
  assert.equal(
    elements(panel.dom.content).find((node) => hasClass(node, 'sessions-list')).textContent,
    sessionListBefore.textContent,
  )

  resizePanelWidth(panel, 690)
  assert.equal(buttonByText(panel.dom.content, 'Close') !== undefined, true)
  resizePanelWidth(panel, 679)
  assert.ok(detailsIn(panel.dom.content))
  assert.equal(buttonByText(panel.dom.content, 'Close') !== undefined, true)
  assert.equal(panel.sessionsRequests.length, 1)
  assert.equal(elements(panel.dom.content).find((node) => hasClass(node, 'session-message')).textContent, 'This session has ended. Opened its workspace.')
})

test('Back returns to the opened card from the other view and opens the Done group for a done ticket', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', title: 'Working ticket', stage: 'dev', status: 'working' }),
      claim({
        issue: 'DONE-1',
        title: 'Finished ticket',
        repository: 'alpha',
        stage: 'done',
        status: 'done',
        worker: { role: null, live: false, model: null },
        pr: {
          number: 12,
          url: 'https://github.com/example-org/alpha/pull/12',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
    features: ['ticket-detail', 'merge-line'],
    mergeLine: [
      mergeLineEntry({
        issue: 'DONE-1',
        repository: 'alpha',
        pr: 12,
        place: 1,
        status: 'merging',
      }),
    ],
  })

  const fromList = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  titleButtonIn(fromList.dom.content, 'AA-1').click()
  assert.ok(detailsIn(fromList.dom.content))
  resizePanelWidth(fromList, 700)
  buttonByText(fromList.dom.content, 'Close').click()
  const boardTitle = focusById(fromList.dom.content, 'title|AA-1')
  assert.equal(fromList.dom.document.activeElement, boardTitle)
  assert.ok(elements(boardIn(fromList.dom.content)).includes(boardTitle))

  const fromBoard = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  resizePanelWidth(fromBoard, 700)
  focusById(fromBoard.dom.content, 'title|AA-1').click()
  assert.ok(detailsIn(fromBoard.dom.content))
  resizePanelWidth(fromBoard, 679)
  buttonByText(fromBoard.dom.content, 'Close').click()
  const listTitle = focusById(fromBoard.dom.content, 'title|AA-1')
  assert.equal(fromBoard.dom.document.activeElement, listTitle)
  assert.equal(elements(boardIn(fromBoard.dom.content) || fromBoard.dom.content).includes(listTitle), true)
  assert.equal(elements(fromBoard.dom.content).some((node) => hasClass(node, 'panel-board')), false)

  const donePanel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  resizePanelWidth(donePanel, 700)
  const doneBoardTitle = focusById(donePanel.dom.content, 'merge-title|DONE-1|alpha|12')
  assert.ok(doneBoardTitle)
  doneBoardTitle.click()
  assert.ok(detailsIn(donePanel.dom.content))
  resizePanelWidth(donePanel, 679)
  buttonByText(donePanel.dom.content, 'Close').click()
  const doneDetails = elements(donePanel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
  )
  assert.ok(doneDetails)
  assert.equal(doneDetails.open, true)
  const active = donePanel.dom.document.activeElement
  assert.ok(active)
  assert.ok(
    active.getAttribute('data-focus-id') === 'merge-title|DONE-1|alpha|12' ||
      active.getAttribute('data-focus-id') === 'title|DONE-1',
    'focus is on the done ticket card',
  )
})

test('the repository filter survives switches in both directions', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'ALPHA-1', title: 'Alpha ticket', repository: 'alpha', stage: 'dev', status: 'working' }),
      claim({ issue: 'BETA-1', title: 'Beta ticket', repository: 'beta', stage: 'qa', status: 'working' }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  panel.dom.select.value = 'alpha'
  panel.dom.select.dispatchEvent('change')
  assert.ok(cardByKey(panel.dom.content, 'ALPHA-1'))
  assert.equal(cardByKey(panel.dom.content, 'BETA-1'), undefined)

  resizePanelWidth(panel, 700)
  assert.equal(panel.dom.select.value, 'alpha')
  assert.ok(cardByKey(panel.dom.content, 'ALPHA-1'))
  assert.equal(cardByKey(panel.dom.content, 'BETA-1'), undefined)
  assert.ok(boardIn(panel.dom.content))

  resizePanelWidth(panel, 679)
  assert.equal(panel.dom.select.value, 'alpha')
  assert.ok(cardByKey(panel.dom.content, 'ALPHA-1'))
  assert.equal(cardByKey(panel.dom.content, 'BETA-1'), undefined)
  assert.equal(boardIn(panel.dom.content), undefined)
})

test('focus follows a ticket across a switch and falls back to the first heading when it cannot', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', title: 'Working ticket', stage: 'dev', status: 'working' }),
      claim({
        issue: 'DONE-1',
        title: 'Finished ticket',
        repository: 'alpha',
        stage: 'done',
        status: 'done',
        worker: { role: null, live: false, model: null },
        pr: {
          number: 12,
          url: 'https://github.com/example-org/alpha/pull/12',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
    features: ['ticket-detail', 'merge-line'],
    mergeLine: [
      mergeLineEntry({
        issue: 'DONE-1',
        repository: 'alpha',
        pr: 12,
        place: 1,
        status: 'merging',
      }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const listTitle = focusById(panel.dom.content, 'title|AA-1')
  listTitle.focus()
  resizePanelWidth(panel, 700)
  const boardTitle = focusById(panel.dom.content, 'title|AA-1')
  assert.equal(panel.dom.document.activeElement, boardTitle)
  assert.ok(elements(boardIn(panel.dom.content)).includes(boardTitle))

  resizePanelWidth(panel, 679)
  const listTitleAgain = focusById(panel.dom.content, 'title|AA-1')
  assert.equal(panel.dom.document.activeElement, listTitleAgain)
  assert.equal(elements(boardIn(panel.dom.content) || panel.dom.content).includes(listTitleAgain), true)

  const doneOnly = baseSnapshot({
    claims: [
      claim({
        issue: 'DONE-1',
        title: 'Finished ticket',
        repository: 'alpha',
        stage: 'done',
        status: 'done',
        worker: { role: null, live: false, model: null },
      }),
    ],
  })
  const donePanel = await startPanel({ payload: okPayload(doneOnly), surface: 'panel' })
  const doneTitle = focusById(donePanel.dom.content, 'title|DONE-1')
  assert.ok(doneTitle)
  doneTitle.focus()
  resizePanelWidth(donePanel, 700)
  const heading = donePanel.dom.document.activeElement
  assert.ok(heading)
  assert.equal(heading.tagName, 'H2')
  assert.ok(hasClass(heading, 'column-heading'))
  assert.equal(heading.getAttribute('data-focus-id'), 'column-heading|needs-you')
  assert.equal(heading, elements(boardIn(donePanel.dom.content)).find((node) => hasClass(node, 'column-heading')))

  resizePanelWidth(panel, 700)
  const doneMergeTitle = focusById(panel.dom.content, 'merge-title|DONE-1|alpha|12')
  assert.ok(doneMergeTitle)
  doneMergeTitle.focus()
  resizePanelWidth(panel, 679)
  const doneDetails = elements(panel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
  )
  assert.ok(doneDetails)
  assert.equal(doneDetails.open, true)
  const active = panel.dom.document.activeElement
  assert.ok(active)
  assert.equal(active.getAttribute('data-focus-id'), 'merge-title|DONE-1|alpha|12')
})

test('a heading focus moves to the first heading of the other view, and Refresh keeps the same heading', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'N-1',
        title: 'Owner ticket',
        stage: 'dev',
        status: 'needs-you-decision',
        needsOwner: true,
      }),
      claim({ issue: 'AA-1', title: 'Working ticket', stage: 'dev', status: 'working' }),
      claim({
        issue: 'DONE-1',
        title: 'Finished ticket',
        repository: 'alpha',
        stage: 'done',
        status: 'done',
        worker: { role: null, live: false, model: null },
      }),
    ],
  })
  const firstHeading = (content) =>
    elements(content).find((node) => node.getAttribute('data-focus-heading') !== null)
  const doneGroup = (content) =>
    elements(content).find(
      (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
    )

  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const doneDetails = doneGroup(panel.dom.content)
  assert.ok(doneDetails)
  doneDetails.open = true
  const doneTitle = focusById(panel.dom.content, 'title|DONE-1')
  assert.ok(doneTitle)
  doneTitle.focus()
  assert.equal(panel.dom.document.activeElement, doneTitle)

  resizePanelWidth(panel, 800)
  const boardFirst = firstHeading(panel.dom.content)
  assert.ok(boardFirst)
  assert.equal(boardFirst.getAttribute('data-focus-id'), 'column-heading|needs-you')
  assert.equal(panel.dom.document.activeElement, boardFirst)

  resizePanelWidth(panel, 600)
  const listFirst = firstHeading(panel.dom.content)
  assert.ok(listFirst)
  assert.equal(listFirst.getAttribute('data-focus-id'), 'group-heading|needs-you')
  assert.equal(panel.dom.document.activeElement, listFirst)
  const doneAfterNarrow = doneGroup(panel.dom.content)
  assert.ok(doneAfterNarrow)
  assert.equal(doneAfterNarrow.open, true)

  const reverse = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const listHeading = focusById(reverse.dom.content, 'group-heading|building')
  assert.ok(listHeading)
  listHeading.focus()
  resizePanelWidth(reverse, 800)
  const boardFirstReverse = firstHeading(reverse.dom.content)
  assert.ok(boardFirstReverse)
  assert.equal(boardFirstReverse.getAttribute('data-focus-id'), 'column-heading|needs-you')
  assert.equal(reverse.dom.document.activeElement, boardFirstReverse)

  const laterBoardHeading = focusById(reverse.dom.content, 'column-heading|merging')
  assert.ok(laterBoardHeading)
  laterBoardHeading.focus()
  resizePanelWidth(reverse, 600)
  const listFirstReverse = firstHeading(reverse.dom.content)
  assert.ok(listFirstReverse)
  assert.equal(listFirstReverse.getAttribute('data-focus-id'), 'group-heading|needs-you')
  assert.equal(reverse.dom.document.activeElement, listFirstReverse)

  const refreshed = await startPanel({
    payloads: [okPayload(snapshot), okPayload(snapshot), okPayload(snapshot)],
    surface: 'panel',
  })
  const workingHeading = focusById(refreshed.dom.content, 'group-heading|building')
  assert.ok(workingHeading)
  workingHeading.focus()
  refreshed.dom.refresh.click()
  await flush()
  const workingAfterRefresh = focusById(refreshed.dom.content, 'group-heading|building')
  assert.ok(workingAfterRefresh)
  assert.notEqual(workingAfterRefresh, workingHeading)
  assert.equal(refreshed.dom.document.activeElement, workingAfterRefresh)

  resizePanelWidth(refreshed, 800)
  const mergingHeading = focusById(refreshed.dom.content, 'column-heading|merging')
  assert.ok(mergingHeading)
  mergingHeading.focus()
  refreshed.dom.refresh.click()
  await flush()
  const mergingAfterRefresh = focusById(refreshed.dom.content, 'column-heading|merging')
  assert.ok(mergingAfterRefresh)
  assert.notEqual(mergingAfterRefresh, mergingHeading)
  assert.equal(refreshed.dom.document.activeElement, mergingAfterRefresh)

  const bodyPanel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  bodyPanel.dom.document.body.focus()
  assert.equal(bodyPanel.dom.document.activeElement, bodyPanel.dom.document.body)
  resizePanelWidth(bodyPanel, 800)
  assert.equal(bodyPanel.dom.document.activeElement, bodyPanel.dom.document.body)
  resizePanelWidth(bodyPanel, 600)
  assert.equal(bodyPanel.dom.document.activeElement, bodyPanel.dom.document.body)

  const wideTabButton = focusById(bodyPanel.dom.content, 'wide-tab-button')
  assert.ok(wideTabButton)
  wideTabButton.focus()
  resizePanelWidth(bodyPanel, 800)
  const wideTabButtonOnBoard = focusById(bodyPanel.dom.content, 'wide-tab-button')
  assert.ok(wideTabButtonOnBoard)
  assert.equal(bodyPanel.dom.document.activeElement, wideTabButtonOnBoard)
})

test('a switch between list and board is silent in both live regions', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1', stage: 'dev', status: 'working' })] })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const sessionBefore = panel.dom.sessionStatus.textContent
  const statusBefore = panel.dom.statusLine.textContent
  const statusStateBefore = panel.dom.statusLine.getAttribute('data-state')
  resizePanelWidth(panel, 700)
  assert.equal(panel.dom.sessionStatus.textContent, sessionBefore)
  assert.equal(panel.dom.statusLine.textContent, statusBefore)
  assert.equal(panel.dom.statusLine.getAttribute('data-state'), statusStateBefore)
  resizePanelWidth(panel, 679)
  assert.equal(panel.dom.sessionStatus.textContent, sessionBefore)
  assert.equal(panel.dom.statusLine.textContent, statusBefore)
  assert.equal(panel.dom.statusLine.getAttribute('data-state'), statusStateBefore)
})

test('without a usable ResizeObserver the panel stays a list', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1', stage: 'dev', status: 'working' })] })
  const missing = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    noResizeObserver: true,
  })
  assert.equal(boardIn(missing.dom.content), undefined)
  assert.ok(listSection(missing.dom.content, 'building'))
  missing.windowListeners.resize.forEach((listener) => listener({ type: 'resize' }))
  missing.dom.refresh.click()
  await flush()
  assert.equal(boardIn(missing.dom.content), undefined)
  assert.ok(listSection(missing.dom.content, 'building'))

  const constructorThrows = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    resizeObserverConstructorThrows: true,
  })
  assert.equal(boardIn(constructorThrows.dom.content), undefined)
  assert.ok(listSection(constructorThrows.dom.content, 'building'))

  const observeThrows = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    resizeObserverObserveThrows: true,
  })
  assert.equal(boardIn(observeThrows.dom.content), undefined)
  assert.ok(listSection(observeThrows.dom.content, 'building'))
})

test('unusable width entries leave the current panel view alone', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1', stage: 'dev', status: 'working' })] })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const observer = contentWidthObserver(panel)
  assert.ok(observer)
  for (const entries of [
    [],
    undefined,
    [{ target: panel.dom.content }],
    [{ target: panel.dom.content, contentRect: { width: 0 } }],
    [{ target: panel.dom.content, contentRect: { width: -5 } }],
    [{ target: panel.dom.content, contentRect: { width: NaN } }],
    [{ target: panel.dom.content, contentRect: { width: Infinity } }],
    [{ target: panel.dom.content, contentRect: { width: 700 } }, { target: panel.dom.content }],
  ]) {
    observer.callback(entries)
    assert.equal(boardIn(panel.dom.content), undefined)
  }
  resizePanelWidth(panel, 700)
  assert.ok(boardIn(panel.dom.content))
  for (const width of [0, -1, NaN, Infinity]) {
    observer.callback([{ target: panel.dom.content, contentRect: { width } }])
    assert.ok(boardIn(panel.dom.content))
  }
  observer.callback([{ target: panel.dom.content, contentRect: { width: 679 } }, { target: panel.dom.content, contentRect: { width: 700 } }])
  assert.ok(boardIn(panel.dom.content))
})

test('every state and Refresh work in the panel board view and Refresh keeps the view', async () => {
  const snapshot = baseSnapshot({
    claims: [claim({ issue: 'AA-1', title: 'Working ticket', stage: 'dev', status: 'working' })],
  })
  const stalePayload = {
    state: 'timed-out',
    reason: 'sample-timeout',
    readAt: '2026-02-01T12:05:00Z',
    snapshot: null,
    lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
  }
  const stale = await startPanel({ payload: stalePayload, surface: 'panel' })
  resizePanelWidth(stale, 700)
  assert.ok(boardIn(stale.dom.content))
  assert.match(stale.dom.notices.textContent, /Out of date/)
  assert.equal(hasClass(stale.dom.document.body, 'stale-data'), true)

  const notInstalled = await startPanel({
    payload: { state: 'missing-command', reason: null, readAt: null, snapshot: null, lastGood: null },
    surface: 'panel',
  })
  resizePanelWidth(notInstalled, 700)
  assert.match(notInstalled.dom.notices.textContent, /Factory not installed/)
  assert.equal(boardIn(notInstalled.dom.content), undefined)
  assert.equal(elements(notInstalled.dom.content).some((node) => hasClass(node, 'panel-board')), false)

  const offSnapshot = baseSnapshot({
    factory: { enabled: false, templateCommit: 'abc123def456' },
    claims: [claim({ issue: 'AA-1', title: 'Working ticket', stage: 'dev', status: 'working' })],
  })
  const off = await startPanel({ payload: okPayload(offSnapshot), surface: 'panel' })
  resizePanelWidth(off, 700)
  assert.ok(boardIn(off.dom.content))
  assert.match(off.dom.notices.textContent, /Factory is off/)

  const idleSnapshot = baseSnapshot({ claims: [], ownerQueue: [] })
  const idle = await startPanel({ payload: okPayload(idleSnapshot), surface: 'panel' })
  resizePanelWidth(idle, 700)
  assert.ok(boardIn(idle.dom.content))
  assert.match(idle.dom.notices.textContent, /Nothing active/)
  assert.equal(cardsIn(idle.dom.content).length, 0)

  const unavailableSnapshot = baseSnapshot({ claims: null })
  const unavailable = await startPanel({ payload: okPayload(unavailableSnapshot), surface: 'panel' })
  resizePanelWidth(unavailable, 700)
  assert.match(unavailable.dom.content.textContent, /Tickets unavailable/)
  assert.ok(elements(unavailable.dom.content).some((node) => hasClass(node, 'panel-board')))
  assert.equal(elements(unavailable.dom.content).some((node) => hasClass(node, 'group-working')), false)

  const refreshed = await startPanel({
    payloads: [okPayload(snapshot), okPayload(snapshot)],
    surface: 'panel',
  })
  resizePanelWidth(refreshed, 700)
  assert.ok(boardIn(refreshed.dom.content))
  refreshed.dom.refresh.click()
  await flush()
  assert.ok(boardIn(refreshed.dom.content))
  assert.ok(elements(refreshed.dom.content).some((node) => hasClass(node, 'panel-board')))
  assert.equal(elements(refreshed.dom.content).some((node) => hasClass(node, 'group-working')), false)
  assert.equal(refreshed.requests.filter((item) => item.method === 'status.refresh').length, 1)
})

test('the Open the wide tab button stays in both panel views and is absent from the wide tab', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1', stage: 'dev', status: 'working' })] })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  assert.ok(buttonByText(panel.dom.content, 'Open the wide tab'))
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'wide-tab-message')))
  resizePanelWidth(panel, 700)
  assert.ok(boardIn(panel.dom.content))
  assert.ok(buttonByText(panel.dom.content, 'Open the wide tab'))
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'wide-tab-message')))

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  assert.equal(buttonByText(wide.dom.content, 'Open the wide tab'), undefined)
  assert.equal(elements(wide.dom.content).some((node) => hasClass(node, 'wide-tab-message')), false)
})

test('panel board wrapper style and width constants are defined', () => {
  const panelBoardRule = tokenBlock(styleSource, '.panel-board {')
  assert.match(panelBoardRule, /min-width:\s*0/)
  assert.match(panelBoardRule, /width:\s*100%/)
  assert.match(scriptSource, /var BOARD_MIN_WIDTH_PX = 700\b/)
  assert.match(scriptSource, /var BOARD_DROP_WIDTH_PX = 680\b/)
  assert.doesNotMatch(styleSource, /@media[^{]*700/)
  assert.doesNotMatch(scriptSource, /clientWidth|window\.innerWidth|matchMedia/)
})

async function withScrollSpy(callback) {
  const calls = []
  const hadOwn = Object.prototype.hasOwnProperty.call(FakeNode.prototype, 'scrollIntoView')
  const original = FakeNode.prototype.scrollIntoView
  FakeNode.prototype.scrollIntoView = function (options) {
    calls.push({ node: this, options })
    this._scrollIntoViewOptions = options
  }
  try {
    await callback(calls)
  } finally {
    if (hadOwn) FakeNode.prototype.scrollIntoView = original
    else delete FakeNode.prototype.scrollIntoView
  }
}

test('a side panel view switch keeps list and board scroll apart and scrolls only the focused card into view', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'N-1',
        title: 'Owner ticket',
        stage: 'dev',
        status: 'needs-you-decision',
        needsOwner: true,
      }),
      claim({ issue: 'AA-1', title: 'Working ticket', stage: 'dev', status: 'working' }),
    ],
  })
  await withScrollSpy(async (calls) => {
    const panel = await startPanel({
      payloads: [
        okPayload(snapshot),
        okPayload(snapshot),
        okPayload(snapshot),
        okPayload(snapshot),
        okPayload(snapshot),
      ],
      surface: 'panel',
      headerHeight: 48,
    })
    panel.dom.document.documentElement.scrollTop = 240
    const listTitle = focusById(panel.dom.content, 'title|AA-1')
    listTitle.focus()
    resizePanelWidth(panel, 700)
    assert.ok(boardIn(panel.dom.content))
    const boardTitle = focusById(panel.dom.content, 'title|AA-1')
    assert.equal(panel.dom.document.activeElement, boardTitle)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].node, boardTitle)
    assert.equal(calls[0].options.block, 'nearest')
    assert.equal(calls[0].options.inline, 'nearest')
    assert.notEqual(calls[0].options.behavior, 'smooth')
    assert.equal(
      panel.dom.document.documentElement.scrollTop,
      0,
      'the list vertical position is not applied to the board',
    )
    assert.equal(
      panel.dom.document.documentElement.style.getPropertyValue('--sf-header-height'),
      '56px',
      'the sticky header offset is active for scrollIntoView',
    )

    const board = boardIn(panel.dom.content)
    board.scrollLeft = 180
    panel.dom.document.documentElement.scrollTop = 90
    resizePanelWidth(panel, 679)
    assert.equal(boardIn(panel.dom.content), undefined)
    const listTitleAgain = focusById(panel.dom.content, 'title|AA-1')
    assert.equal(panel.dom.document.activeElement, listTitleAgain)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].node, listTitleAgain)
    assert.equal(calls[1].options.block, 'nearest')
    assert.equal(calls[1].options.inline, 'nearest')
    assert.equal(
      panel.dom.document.documentElement.scrollTop,
      240,
      'the list returns to its own vertical position',
    )

    panel.dom.document.documentElement.scrollTop = 300
    resizePanelWidth(panel, 700)
    const boardAgain = boardIn(panel.dom.content)
    assert.ok(boardAgain)
    assert.equal(boardAgain.scrollLeft, 180, 'the board keeps its own sideways position')
    assert.equal(
      panel.dom.document.documentElement.scrollTop,
      90,
      'the board keeps its own vertical position',
    )

    const callsBeforeBoardRefresh = calls.length
    boardAgain.scrollLeft = 60
    panel.dom.document.documentElement.scrollTop = 70
    panel.dom.refresh.click()
    await flush()
    const refreshedBoard = boardIn(panel.dom.content)
    assert.ok(refreshedBoard)
    assert.equal(refreshedBoard.scrollLeft, 60)
    assert.equal(panel.dom.document.documentElement.scrollTop, 70)
    assert.equal(calls.length, callsBeforeBoardRefresh, 'Refresh does not scroll a focused card')

    const listPanel = await startPanel({
      payloads: [okPayload(snapshot), okPayload(snapshot)],
      surface: 'panel',
    })
    listPanel.dom.document.documentElement.scrollTop = 150
    const callsBeforeListRefresh = calls.length
    listPanel.dom.refresh.click()
    await flush()
    assert.equal(listPanel.dom.document.documentElement.scrollTop, 150)
    assert.equal(calls.length, callsBeforeListRefresh, 'Refresh keeps the list position as today')

    const bodyPanel = await startPanel({
      payload: okPayload(snapshot),
      surface: 'panel',
    })
    bodyPanel.dom.document.documentElement.scrollTop = 210
    bodyPanel.dom.document.body.focus()
    const callsBeforeBodySwitch = calls.length
    resizePanelWidth(bodyPanel, 700)
    assert.equal(bodyPanel.dom.document.activeElement, bodyPanel.dom.document.body)
    assert.equal(calls.length, callsBeforeBodySwitch, 'nothing focused in the view means no scroll')
  })
})

test('a done summary and a list without headings fall back to a heading, the Done summary or an existing control', async () => {
  const mixed = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', title: 'Working ticket', stage: 'dev', status: 'working' }),
      claim({
        issue: 'DONE-1',
        title: 'Finished ticket',
        repository: 'alpha',
        stage: 'done',
        status: 'done',
        worker: { role: null, live: false, model: null },
      }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(mixed), surface: 'panel' })
  const summary = elements(panel.dom.content).find(
    (node) => node.tagName === 'SUMMARY' && node.getAttribute('data-focus-id') === 'summary|done',
  )
  assert.ok(summary)
  summary.focus()
  resizePanelWidth(panel, 700)
  assert.equal(
    panel.dom.document.activeElement,
    focusById(panel.dom.content, 'column-heading|needs-you'),
    'a focused Done summary moves to the first board column heading',
  )

  const doneOnly = baseSnapshot({
    claims: [
      claim({
        issue: 'DONE-1',
        title: 'Finished ticket',
        repository: 'alpha',
        stage: 'done',
        status: 'done',
        worker: { role: null, live: false, model: null },
      }),
    ],
  })
  const narrow = await startPanel({ payload: okPayload(doneOnly), surface: 'panel' })
  resizePanelWidth(narrow, 700)
  const columnHeading = focusById(narrow.dom.content, 'column-heading|needs-you')
  assert.ok(columnHeading)
  columnHeading.focus()
  resizePanelWidth(narrow, 679)
  const doneSummary = elements(narrow.dom.content).find(
    (node) => node.tagName === 'SUMMARY' && node.getAttribute('data-focus-id') === 'summary|done',
  )
  assert.ok(doneSummary)
  assert.equal(
    narrow.dom.document.activeElement,
    focusById(narrow.dom.content, 'group-heading|merging'),
  )

  const idle = baseSnapshot({ claims: [], ownerQueue: [] })
  const idlePanel = await startPanel({ payload: okPayload(idle), surface: 'panel' })
  resizePanelWidth(idlePanel, 700)
  const idleHeading = focusById(idlePanel.dom.content, 'column-heading|needs-you')
  assert.ok(idleHeading)
  idleHeading.focus()
  resizePanelWidth(idlePanel, 679)
  assert.equal(
    idlePanel.dom.document.activeElement,
    focusById(idlePanel.dom.content, 'group-heading|merging'),
  )
  assert.notEqual(idlePanel.dom.document.activeElement, idlePanel.dom.document.body)

  const noRepositories = baseSnapshot({ claims: [], ownerQueue: [], repositories: [] })
  const noRepositoryPanel = await startPanel({
    payload: okPayload(noRepositories),
    surface: 'panel',
  })
  resizePanelWidth(noRepositoryPanel, 700)
  const noRepositoryHeading = focusById(noRepositoryPanel.dom.content, 'column-heading|needs-you')
  assert.ok(noRepositoryHeading)
  noRepositoryHeading.focus()
  resizePanelWidth(noRepositoryPanel, 679)
  const activeAfterNoGroups = noRepositoryPanel.dom.document.activeElement
  assert.ok(activeAfterNoGroups)
  assert.notEqual(activeAfterNoGroups, noRepositoryPanel.dom.document.body)
  assert.equal(activeAfterNoGroups.getAttribute('data-focus-id'), 'group-heading|merging')
})

test('a wide tab card that leaves the snapshot on refresh does not move focus to a heading', async () => {
  const first = baseSnapshot({
    claims: [claim({ issue: 'AA-1', title: 'Leaving ticket', stage: 'dev', status: 'working' })],
  })
  const second = baseSnapshot({
    claims: [claim({ issue: 'BB-1', title: 'Remaining ticket', stage: 'qa', status: 'working' })],
  })
  const wide = await startPanel({
    payloads: [okPayload(first), okPayload(second)],
    surface: 'editor',
  })
  const card = focusById(wide.dom.content, 'title|AA-1')
  assert.ok(card)
  card.focus()
  wide.dom.refresh.click()
  await flush()
  assert.equal(focusById(wide.dom.content, 'title|AA-1'), undefined)
  const wideHeading = elements(wide.dom.content).find(
    (node) => node.getAttribute('data-focus-heading') !== null,
  )
  assert.ok(wideHeading)
  assert.notEqual(wide.dom.document.activeElement, wideHeading)
  assert.equal(elements(wide.dom.content).includes(wide.dom.document.activeElement), false)

  const panel = await startPanel({
    payloads: [okPayload(first), okPayload(second)],
    surface: 'panel',
  })
  const panelCard = focusById(panel.dom.content, 'title|AA-1')
  assert.ok(panelCard)
  panelCard.focus()
  panel.dom.refresh.click()
  await flush()
  const panelHeading = elements(panel.dom.content).find(
    (node) => node.getAttribute('data-focus-heading') !== null,
  )
  assert.ok(panelHeading)
  assert.equal(panel.dom.document.activeElement, panelHeading)
  assert.equal(panelHeading.getAttribute('data-focus-id'), 'group-heading|checking')
})

test('README describes the shared list and board columns, the header wording and the project filter', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  assert.doesNotMatch(readme, /the side panel still shows the merge line and any readable owner queue entries/)
  assert.doesNotMatch(
    readme,
    /The side panel lists an owner queue entry without a claim under Needs you\./,
  )
  assert.doesNotMatch(readme, /the side panel stays a list/)
  assert.doesNotMatch(readme, /the grouped list in the side panel list view stays as it is/)
  assert.match(readme, /one column list in the narrow side panel/)
  assert.match(
    readme,
    /In the side panel list, the side panel board and the wide tab, an owner queue entry without a claim stays in Other/,
  )
  assert.match(readme, /a slim places bar shows `N of M places in use` and `N free`/)
  assert.match(readme, /status\.cached/)
  assert.match(readme, /folded Done group at the end of the narrow side panel list/)
  assert.match(readme, /a ticket in the Done group opens that group when returning to the list/)
  assert.match(
    readme,
    /A card whose own word is an exact owner reason \(`Needs a decision`, `Approve the merge` or `Stopped, needs you`\) shows that word and drops the generic `Needs the owner` note or kind, so the exact reason is never said twice; when an owner queue entry gives a ticket a different exact owner reason, the card shows its own state word next to that reason/,
  )
  assert.match(
    readme,
    /the question heading is dropped when it equals the card title, the visible fallback line reads `In Orca, open Factory Lead and look under Needs you\.` while the title stays in visually hidden text for screen readers/,
  )
  assert.match(
    readme,
    /`&width=1280` with `&surface=editor` makes the wide board lay out at 1280 pixels wide/,
  )
  assert.match(
    readme,
    /\| `board-new-look` \| `http:\/\/127\.0\.0\.1:8765\/panel\/index\.html\?demo=1&surface=editor&width=1280` \| light, dark \|/,
  )
  assert.doesNotMatch(readme, /slim empty columns/)
  assert.doesNotMatch(readme, /slim empty strips/)
  assert.doesNotMatch(readme, /align-items: start/)
  assert.match(readme, /align-items: stretch/)
  assert.match(readme, /Nothing here right now/)
  assert.match(readme, /`board-some-empty`/)
  assert.match(readme, /`&state=board-some-empty`/)
  assert.match(
    readme,
    /\| `board-some-empty` \| `http:\/\/127\.0\.0\.1:8765\/panel\/index\.html\?demo=1&surface=editor&width=1280&state=board-some-empty` \| light, dark \|/,
  )
  assert.match(
    readme,
    /\| `panel-board-some-empty` \| `http:\/\/127\.0\.0\.1:8765\/panel\/index\.html\?demo=1&width=900&state=board-some-empty` \| light, dark \|/,
  )
  assert.match(readme, /For DEV-806/)
  assert.match(
    readme,
    /only an idea ticket leaves the steps out, and a ticket without a claim shows all six as `Not known`/,
  )
})

function questionRow(overrides = {}) {
  return {
    botId: 'factory-lead',
    number: 50,
    title: 'Confirm the invented wording',
    text: 'Should the invented banner stay?',
    askCount: 1,
    issue: null,
    since: '2026-02-01T11:00:00Z',
    ...overrides,
  }
}

function withOwnerQuestions(snapshot, questions, options = {}) {
  const features = options.features ?? ['ticket-detail', 'merge-line', 'questions']
  const next = { ...snapshot, features, questions }
  next.ownerNeeds = options.ownerNeeds ?? ownerNeedsFor(next)
  return next
}

test('questions on a listed ticket move it to Needs you once and count as one item', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Ticket waiting for approval',
          stage: 'awaiting-approval',
          status: 'needs-you-approve-merge',
          needsOwner: true,
          repository: 'alpha',
        }),
        claim({
          issue: 'AA-2',
          title: 'Ticket waiting on a question only',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [
      questionRow({ number: 1, issue: 'AA-1', text: 'Approve the wording?' }),
      questionRow({ number: 2, issue: 'AA-2', text: 'Older working question?', since: '2026-02-01T09:00:00Z' }),
      questionRow({ number: 3, issue: 'AA-2', text: 'Newer working question?', since: '2026-02-01T10:00:00Z' }),
    ],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 2)
  assert.equal(model.ownerNeedsAtLeast, false)
  assert.equal(model.questionsState, 'ok')
  assert.equal(model.questionsHidden, 0)
  const needsYou = model.groups.find((group) => group.key === 'needs-you')
  assert.deepEqual(needsYou.tickets.map((ticket) => ticket.key), ['AA-1', 'AA-2'])
  const approval = needsYou.tickets.find((ticket) => ticket.key === 'AA-1')
  const asked = needsYou.tickets.find((ticket) => ticket.key === 'AA-2')
  assert.equal(approval.needsOwner, true)
  assert.equal(approval.ownerCounted, true)
  assert.equal(approval.questionCount, 1)
  assert.deepEqual(approval.kinds, ['Approval', 'Question'])
  assert.equal(asked.needsOwner, true)
  assert.equal(asked.ownerCounted, true)
  assert.equal(asked.questionCount, 2)
  assert.deepEqual(asked.questions.map((item) => item.number), [2, 3])
  assert.deepEqual(asked.kinds, ['Question'])
  assert.equal(
    needsYou.tickets.flatMap((ticket) => ticket.questions).length,
    3,
    'every question appears once in the list model',
  )
  const building = model.columns.find((column) => column.key === 'building')
  assert.equal(building.tickets.some((ticket) => ticket.key === 'AA-2'), false)
  const needsYouColumn = model.columns.find((column) => column.key === 'needs-you')
  assert.deepEqual(needsYouColumn.tickets.map((ticket) => ticket.key), ['AA-1', 'AA-2'])
  assert.equal(needsYouColumn.count, 2)
})

test('a question without a listed ticket makes one card per key and one card per unlinked question', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'A listed working ticket',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [
      questionRow({ number: 1, issue: 'ZZ-9', title: 'Unlisted one', text: 'First unlisted?' }),
      questionRow({ number: 2, issue: 'ZZ-9', title: 'Unlisted two', text: 'Second unlisted?' }),
      questionRow({ number: 3, issue: null, title: 'No ticket one', text: 'No ticket?' }),
      questionRow({ number: 4, issue: null, title: 'No ticket two', text: 'Another no ticket?' }),
    ],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 3)
  const needsYou = model.groups.find((group) => group.key === 'needs-you')
  assert.equal(needsYou.tickets.length, 3)
  const unlisted = needsYou.tickets.find((ticket) => ticket.key === 'ZZ-9')
  assert.ok(unlisted)
  assert.equal(unlisted.questions.length, 2)
  assert.equal(unlisted.questionCount, 2)
  assert.equal(unlisted.ownerCounted, true)
  assert.equal(unlisted.selectable, true)
  assert.deepEqual(unlisted.kinds, ['Question'])
  const unlinked = needsYou.tickets.filter((ticket) => ticket.key === 'Unknown')
  assert.equal(unlinked.length, 2)
  assert.equal(unlinked.every((ticket) => ticket.selectable === false), true)
  assert.deepEqual(
    needsYou.tickets.flatMap((ticket) => ticket.questions.map((item) => item.number)).sort(),
    [1, 2, 3, 4],
  )
  const needsYouColumn = model.columns.find((column) => column.key === 'needs-you')
  assert.equal(needsYouColumn.count, 3)

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const column = boardColumns(wide.dom.content).find(
    (node) => node.getAttribute('data-column') === 'needs-you',
  )
  assert.equal(cardsIn(column).length, 3)
  assert.equal(
    elements(column).filter((node) => hasClass(node, 'question-open')).length >= 3,
    true,
  )
})

test('question-only cards and unlinked question cards say Question once in every view', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'A real working ticket',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [
      questionRow({ number: 1, issue: 'ZZ-9', title: 'Unlisted card title', text: 'First unlisted text?' }),
      questionRow({ number: 2, issue: null, title: 'No ticket card title', text: 'Unlinked card text?' }),
    ],
  )
  const surfaces = [
    { name: 'list', options: { surface: 'panel' } },
    { name: 'board', options: { surface: 'panel' }, board: true },
    { name: 'wide', options: { surface: 'editor' } },
  ]
  for (const surface of surfaces) {
    const panel = await startPanel({ payload: okPayload(snapshot), ...surface.options })
    if (surface.board) resizePanelWidth(panel, 700)
    for (const key of ['ZZ-9', 'Unknown']) {
      const cards = cardsIn(panel.dom.content).filter(
        (card) => card.getAttribute('data-ticket-key') === key,
      )
      assert.equal(cards.length, 1, `${surface.name} ${key} has one card`)
      const card = cards[0]
      const label = `${surface.name} ${key}`
      assert.equal(
        (card.textContent.match(/Question/g) || []).length,
        1,
        `${label} whole card text says Question once`,
      )
      assert.deepEqual(
        elements(card)
          .filter((node) => hasClass(node, 'status-word'))
          .map((node) => node.textContent),
        ['Question'],
        `${label} status word`,
      )
      assert.deepEqual(
        elements(card)
          .filter((node) => hasClass(node, 'needs-kind'))
          .map((node) => node.textContent),
        [],
        `${label} kind chip is not repeated`,
      )
    }
  }
})

test('a question with no ticket hides Unknown in its card text while keeping its card key', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'A real ticket',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [questionRow({ number: 3, issue: null, title: 'No ticket title', text: 'No ticket text?' })],
  )
  const surfaces = [
    { name: 'list', options: { surface: 'panel' } },
    { name: 'board', options: { surface: 'panel' }, board: true },
    { name: 'wide', options: { surface: 'editor' } },
  ]
  for (const surface of surfaces) {
    const panel = await startPanel({ payload: okPayload(snapshot), ...surface.options })
    if (surface.board) resizePanelWidth(panel, 700)
    const unlinkedCards = cardsIn(panel.dom.content).filter(
      (card) => card.getAttribute('data-ticket-key') === 'Unknown',
    )
    assert.equal(unlinkedCards.length, 1, `${surface.name} one unlinked question card`)
    const unlinkedCard = unlinkedCards[0]
    assert.equal(
      unlinkedCard.textContent.includes('Unknown'),
      false,
      `${surface.name} unlinked card text has no Unknown`,
    )
    assert.equal(unlinkedCard.getAttribute('data-ticket-key'), 'Unknown')
    const realCard = cardsIn(panel.dom.content).find(
      (card) => card.getAttribute('data-ticket-key') === 'AA-1',
    )
    assert.ok(realCard, `${surface.name} real ticket card`)
    const keyChip = elements(realCard).find(
      (node) => hasClass(node, 'link') && node.textContent === 'AA-1',
    )
    assert.ok(keyChip, `${surface.name} real ticket card shows its key chip`)
  }
})

test('a repository filter keeps the unfiltered count and says how many questions are hidden', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({ issue: 'AA-1', title: 'Alpha ticket', stage: 'dev', status: 'working', repository: 'alpha' }),
        claim({ issue: 'BB-1', title: 'Beta ticket', stage: 'dev', status: 'working', repository: 'beta' }),
      ],
    }),
    [
      questionRow({ number: 1, issue: 'AA-1', text: 'Visible alpha question?' }),
      questionRow({ number: 2, issue: 'BB-1', text: 'Hidden beta question?' }),
      questionRow({ number: 3, issue: 'ZZ-9', text: 'Hidden unlisted question?' }),
      questionRow({ number: 4, issue: null, text: 'Hidden unlinked question?' }),
    ],
  )
  const unfiltered = viewModel.buildViewModel(snapshot, '')
  assert.equal(unfiltered.ownerNeedsCount, 4)
  assert.equal(unfiltered.questionsHidden, 0)
  const filtered = viewModel.buildViewModel(snapshot, 'alpha')
  assert.equal(filtered.ownerNeedsCount, 4, 'the count stays unfiltered')
  assert.equal(filtered.questionsHidden, 3)
  const needsYou = filtered.groups.find((group) => group.key === 'needs-you')
  assert.deepEqual(needsYou.tickets.map((ticket) => ticket.key), ['AA-1'])
  assert.equal(needsYou.tickets[0].questions.length, 1)

  const panel = await startPanel({ payload: okPayload(snapshot) })
  panel.dom.select.value = 'alpha'
  panel.dom.select.dispatchEvent('change')
  await flush()
  assert.match(panel.dom.content.textContent, /4 tickets and questions need you/)
  assert.match(
    panel.dom.content.textContent,
    /3 questions are hidden by the project filter\./,
  )
  assert.doesNotMatch(panel.dom.content.textContent, /Hidden beta question/)
  assert.doesNotMatch(panel.dom.content.textContent, /Hidden unlinked question/)

  const betaSnapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [claim({ issue: 'AA-1', title: 'Alpha ticket', stage: 'dev', status: 'working', repository: 'alpha' })],
    }),
    [questionRow({ number: 5, issue: null, text: 'One hidden question?' })],
  )
  const singular = viewModel.buildViewModel(betaSnapshot, 'alpha')
  assert.equal(singular.questionsHidden, 1)
  const betaPanel = await startPanel({ payload: okPayload(betaSnapshot) })
  betaPanel.dom.select.value = 'alpha'
  betaPanel.dom.select.dispatchEvent('change')
  await flush()
  assert.match(
    betaPanel.dom.content.textContent,
    /1 question is hidden by the project filter\./,
  )
})

test('Needs you cards say Approval only when there is something to approve and use neutral words otherwise', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AP-1',
        title: 'Ready to approve',
        status: 'needs-you-approve-merge',
        stage: 'awaiting-approval',
        needsOwner: true,
        repository: 'alpha',
      }),
      claim({
        issue: 'GAVE-1',
        title: 'Gave up',
        status: 'needs-you-gave-up',
        stage: 'dev',
        needsOwner: true,
        repository: 'alpha',
      }),
      claim({
        issue: 'DEC-1',
        title: 'Decision claim',
        status: 'needs-you-decision',
        stage: 'awaiting-approval',
        needsOwner: true,
        repository: 'alpha',
      }),
    ],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'Q-DEC',
        title: 'Decision queue item',
        since: null,
        url: null,
      },
      {
        type: 'approve-merge',
        issue: 'Q-APR',
        title: 'Approval queue item',
        since: null,
        url: null,
      },
    ],
  })
  const model = viewModel.buildViewModel(snapshot, '')
  const group = model.groups.find((item) => item.key === 'needs-you')
  const byKey = Object.fromEntries(group.tickets.map((ticket) => [ticket.key, ticket]))
  assert.deepEqual(byKey['AP-1'].kinds, ['Approval'])
  assert.deepEqual(byKey['GAVE-1'].kinds, ['Needs the owner'])
  assert.deepEqual(byKey['DEC-1'].kinds, ['Needs the owner'])
  assert.deepEqual(byKey['Q-DEC'].kinds, ['Needs the owner'])
  assert.deepEqual(byKey['Q-APR'].kinds, ['Approval'])

  const panel = await startPanel({ payload: okPayload(snapshot) })
  function kindsFor(key) {
    const card = cardByKey(panel.dom.content, key)
    assert.ok(card, `card ${key}`)
    return elements(card)
      .filter((node) => hasClass(node, 'needs-kind'))
      .map((node) => node.textContent)
  }
  assert.deepEqual(kindsFor('AP-1'), ['Approval'])
  assert.deepEqual(kindsFor('GAVE-1'), [])
  assert.deepEqual(kindsFor('DEC-1'), [])
  assert.deepEqual(kindsFor('Q-DEC'), [])
  assert.deepEqual(kindsFor('Q-APR'), ['Approval'])
  for (const key of ['GAVE-1', 'DEC-1', 'Q-DEC']) {
    assert.doesNotMatch(
      cardByKey(panel.dom.content, key).textContent,
      /Needs the owner/,
      `${key} shows only its exact owner reason`,
    )
  }
  for (const [key, text] of [
    ['AP-1', 'Ready to approve'],
    ['GAVE-1', 'Gave up'],
    ['DEC-1', 'Decision claim'],
    ['Q-DEC', 'Decision queue item'],
    ['Q-APR', 'Approval queue item'],
  ]) {
    const cardText = cardByKey(panel.dom.content, key).textContent
    assert.match(cardText, new RegExp(text), `${key} card text names its title`)
    assert.match(cardText, new RegExp(key), `${key} card text names its key`)
  }
  assert.doesNotMatch(cardByKey(panel.dom.content, 'GAVE-1').textContent, /Approval/)
  assert.doesNotMatch(cardByKey(panel.dom.content, 'Q-DEC').textContent, /Approval/)

  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  assert.match(
    readme,
    /`Approval` only when there is really something to approve \(a claim with status `needs-you-approve-merge` or an owner queue entry of type `approve-merge`\), `Needs the owner` only when there is no exact owner reason such as a generic owner item/,
  )
  assert.match(readme, /`N questions are hidden by the project filter\.`/)
})

test('question rows show each title once and keep the full wording for screen readers', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Ticket title',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
        claim({
          issue: 'AA-2',
          title: 'Same title here',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [
      questionRow({
        number: 1,
        issue: 'AA-1',
        title: 'Question title',
        text: 'Question text?',
      }),
      questionRow({
        number: 2,
        issue: 'AA-2',
        title: 'Same title here',
        text: 'Same title question?',
      }),
      questionRow({
        number: 3,
        issue: null,
        title: 'Pick a launch name',
        text: 'Pick one?',
      }),
    ],
  )
  for (const surface of ['panel', 'editor']) {
    const page = await startPanel({ payload: okPayload(snapshot), surface })
    const content = page.dom.content
    const card = cardByKey(content, 'AA-1')
    assert.ok(card, `${surface} AA-1 card`)
    const heading = elements(card).find((node) => hasClass(node, 'question-title'))
    assert.ok(heading)
    assert.equal(heading.textContent, 'Question title')
    const fallback = elements(card).find((node) => hasClass(node, 'question-fallback'))
    assert.ok(fallback)
    assert.equal(
      visibleText(fallback),
      'In Orca, open Factory Lead and look under Needs you.',
      `${surface} AA-1 visible hint line leaves the title out`,
    )
    assert.equal(
      elements(fallback).find((node) => hasClass(node, 'visually-hidden')).textContent,
      'Question title. ',
      `${surface} AA-1 screen reader hint keeps the title`,
    )
    assert.equal(countText(visibleText(card), 'Question title'), 1, `${surface} AA-1 title once`)

    const sameCard = cardByKey(content, 'AA-2')
    assert.ok(sameCard, `${surface} AA-2 card`)
    assert.equal(
      elements(sameCard).some((node) => hasClass(node, 'question-title')),
      false,
      `${surface} AA-2 drops the question heading when it equals the card title`,
    )
    const sameFallback = elements(sameCard).find((node) => hasClass(node, 'question-fallback'))
    assert.ok(sameFallback)
    assert.equal(
      visibleText(sameFallback),
      'In Orca, open Factory Lead and look under Needs you.',
    )
    assert.equal(
      elements(sameFallback).find((node) => hasClass(node, 'visually-hidden')).textContent,
      'Same title here. ',
    )
    assert.equal(
      countText(visibleText(sameCard), 'Same title here'),
      1,
      `${surface} AA-2 shows its title once`,
    )

    const unlinkedCards = cardsIn(content).filter(
      (item) => item.getAttribute('data-ticket-key') === 'Unknown',
    )
    assert.equal(unlinkedCards.length, 1, `${surface} one unlinked card`)
    const unlinked = unlinkedCards[0]
    assert.equal(
      elements(unlinked).find((node) => hasClass(node, 'title')).textContent,
      'Pick a launch name',
    )
    assert.equal(
      elements(unlinked).some((node) => hasClass(node, 'question-title')),
      false,
      `${surface} unlinked card drops the repeated question heading`,
    )
    const unlinkedFallback = elements(unlinked).find((node) => hasClass(node, 'question-fallback'))
    assert.ok(unlinkedFallback)
    assert.equal(
      visibleText(unlinkedFallback),
      'In Orca, open Factory Lead and look under Needs you.',
    )
    assert.equal(
      elements(unlinkedFallback).find((node) => hasClass(node, 'visually-hidden')).textContent,
      'Pick a launch name. ',
    )
    assert.equal(
      countText(visibleText(unlinked), 'Pick a launch name'),
      1,
      `${surface} unlinked card shows its title once`,
    )
  }

  const panel = await startPanel({ payload: okPayload(snapshot) })
  titleButtonIn(panel.dom.content, 'AA-2').click()
  await flush()
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  const detailRows = questionRowsInCard(details)
  assert.equal(detailRows.length, 1)
  assert.equal(
    elements(detailRows[0]).some((node) => hasClass(node, 'question-title')),
    false,
    'details drop the question heading when it equals the ticket title',
  )
  const detailFallback = elements(detailRows[0]).find((node) => hasClass(node, 'question-fallback'))
  assert.equal(visibleText(detailFallback), 'In Orca, open Factory Lead and look under Needs you.')
  assert.equal(
    elements(detailFallback).find((node) => hasClass(node, 'visually-hidden')).textContent,
    'Same title here. ',
  )

  const multiSnapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [],
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-3',
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
      ],
    }),
    [
      questionRow({
        number: 10,
        issue: 'AA-3',
        title: 'First question title',
        text: 'First question text?',
      }),
      questionRow({
        number: 11,
        issue: 'AA-3',
        title: 'Second question title',
        text: 'Second question text?',
      }),
    ],
  )
  const multi = await startPanel({ payload: okPayload(multiSnapshot), surface: 'editor' })
  const multiCard = cardByKey(multi.dom.content, 'AA-3')
  assert.ok(multiCard)
  const rows = questionRowsInCard(multiCard)
  assert.equal(rows.length, 2)
  assert.deepEqual(
    rows.map((row) => elements(row).find((node) => hasClass(node, 'question-title')).textContent),
    ['First question title', 'Second question title'],
    'several questions keep their own headings so each one is clear',
  )
  rows.forEach((row, index) => {
    const title = index === 0 ? 'First question title' : 'Second question title'
    const hint = elements(row).find((node) => hasClass(node, 'question-fallback'))
    assert.equal(visibleText(hint), 'In Orca, open Factory Lead and look under Needs you.')
    assert.equal(
      elements(hint).find((node) => hasClass(node, 'visually-hidden')).textContent,
      title + '. ',
      `row ${title} keeps its title for screen readers`,
    )
    assert.equal(countText(visibleText(row), title), 1, `row ${title} visible title once`)
  })
})

test('Needs you cards show kind words, the oldest question, its waiting time and and N more', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Ticket waiting for approval and a question',
          stage: 'awaiting-approval',
          status: 'needs-you-approve-merge',
          needsOwner: true,
          repository: 'alpha',
        }),
        claim({
          issue: 'AA-2',
          title: 'Ticket with three questions',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [
      questionRow({ number: 1, issue: 'AA-1', text: 'Approval question?' }),
      questionRow({ number: 2, issue: 'AA-2', text: 'Oldest question?', since: '2026-02-01T09:00:00Z' }),
      questionRow({ number: 3, issue: 'AA-2', text: 'Middle question?', since: '2026-02-01T10:00:00Z' }),
      questionRow({ number: 4, issue: 'AA-2', text: 'Newest question?', since: null }),
    ],
  )
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const countNote = elements(panel.dom.content).find((node) => hasClass(node, 'owner-needs-count'))
  assert.ok(countNote)
  assert.equal(countNote.textContent, '2 tickets and questions need you')

  const approvalCard = cardByKey(panel.dom.content, 'AA-1')
  assert.ok(approvalCard)
  const approvalKinds = elements(approvalCard)
    .filter((node) => hasClass(node, 'needs-kind'))
    .map((node) => node.textContent)
  assert.deepEqual(approvalKinds, ['Approval', 'Question'])
  const approvalText = approvalCard.textContent
  assert.match(approvalText, /Ticket waiting for approval and a question/)
  assert.match(approvalText, /AA-1/)
  assert.match(approvalText, /Approval/)
  assert.match(approvalText, /Question/)
  assert.match(approvalText, /Approval question\?/)

  const askedCard = cardByKey(panel.dom.content, 'AA-2')
  assert.ok(askedCard)
  const askedKinds = elements(askedCard)
    .filter((node) => hasClass(node, 'needs-kind'))
    .map((node) => node.textContent)
  assert.deepEqual(askedKinds, ['Question'])
  const cardText = askedCard.textContent
  assert.match(cardText, /Ticket with three questions/)
  assert.match(cardText, /AA-2/)
  assert.match(cardText, /Question/)
  assert.match(cardText, /Oldest question\?/)
  assert.doesNotMatch(cardText, /Middle question\?/)
  assert.doesNotMatch(cardText, /Newest question\?/)
  assert.match(cardText, /waiting 3 h/)
  assert.match(cardText, /and 2 more/)
  const waitingNode = elements(askedCard).find((node) => hasClass(node, 'question-waiting'))
  assert.ok(waitingNode)
  assert.equal(waitingNode.getAttribute('data-kind'), 'so-far')
  const openButton = elements(askedCard).find((node) => hasClass(node, 'question-open'))
  assert.ok(openButton)
  assert.equal(openButton.textContent, 'Open the card in Orca')
  assert.equal(openButton.getAttribute('data-focus-control'), 'question-open')
  const fallback = elements(askedCard).find((node) => hasClass(node, 'question-fallback'))
  assert.ok(fallback)
  assert.match(fallback.textContent, /Confirm the invented wording/)
  assert.match(fallback.textContent, /In Orca, open Factory Lead and look under Needs you/)
})

test('ticket details list every question oldest first with its waiting time, button and fallback', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-2',
          title: 'Ticket with three questions',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [
      questionRow({
        number: 4,
        issue: 'AA-2',
        title: 'Newest card title',
        text: 'Newest details question?',
        since: null,
      }),
      questionRow({
        number: 2,
        issue: 'AA-2',
        title: 'Oldest card title',
        text: 'Oldest details question?',
        since: '2026-02-01T09:00:00Z',
      }),
      questionRow({
        number: 3,
        issue: 'AA-2',
        title: 'Middle card title',
        text: 'Middle details question?',
        since: '2026-02-01T10:00:00Z',
      }),
    ],
  )
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const titleButton = titleButtonIn(panel.dom.content, 'AA-2')
  assert.ok(titleButton)
  titleButton.click()
  await flush()
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  const section = elements(details).find((node) => hasClass(node, 'details-questions'))
  assert.ok(section)
  const rows = elements(section).filter((node) => hasClass(node, 'question-entry'))
  assert.equal(rows.length, 3)
  assert.deepEqual(
    rows.map((row) => elements(row).find((node) => hasClass(node, 'question-text')).textContent),
    ['Oldest details question?', 'Middle details question?', 'Newest details question?'],
  )
  assert.equal(
    elements(rows[0]).find((node) => hasClass(node, 'question-waiting')).textContent,
    'waiting 3 h',
  )
  assert.equal(
    elements(rows[2]).find((node) => hasClass(node, 'question-waiting')).textContent,
    'Waiting time unknown',
  )
  for (const row of rows) {
    const button = elements(row).find((node) => hasClass(node, 'question-open'))
    assert.ok(button)
    assert.equal(button.textContent, 'Open the card in Orca')
    const fallback = elements(row).find((node) => hasClass(node, 'question-fallback'))
    assert.ok(fallback)
    assert.match(fallback.textContent, /In Orca, open Factory Lead and look under Needs you/)
  }
})

test('Open the card in Orca sends only the card reference and shows fixed answer words', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Ticket with a question',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [questionRow({ number: 7, issue: 'AA-1', text: 'Open this card?' })],
  )
  const panel = await startPanel({
    payload: okPayload(snapshot),
    cardOpen: [
      { state: 'sent' },
      { state: 'refused' },
      { state: 'missing-command' },
      { state: 'timed-out' },
      { state: 'not-listed' },
      { state: 'unsupported' },
      { state: 'unavailable' },
      { state: 'opened' },
    ],
  })
  function press() {
    const button = elements(panel.dom.content).find((node) => hasClass(node, 'question-open'))
    assert.ok(button)
    button.click()
  }
  async function answer() {
    await flush()
    await flush()
    const node = elements(panel.dom.content).find((hasClassNode) => hasClass(hasClassNode, 'question-answer'))
    assert.ok(node)
    return node.textContent
  }
  press()
  assert.equal(await answer(), 'Orca was asked to open the card')
  const request = panel.cardOpenRequests[0]
  assert.equal(request.method, 'card.open')
  assert.deepEqual(request.args, { botId: 'factory-lead', number: 7 })
  assert.equal(request.options.timeoutMs, 15000)

  press()
  assert.equal(await answer(), 'Orca refused to open the card')
  press()
  assert.equal(await answer(), 'Orca was not found')
  press()
  assert.equal(await answer(), 'No answer in time')
  press()
  assert.equal(await answer(), 'The card is no longer in this snapshot')
  press()
  assert.equal(await answer(), 'Opening cards needs a Mac')
  press()
  assert.equal(await answer(), 'Orca could not be asked to open the card')
  press()
  assert.equal(await answer(), 'Orca could not be asked to open the card')
  assert.doesNotMatch(panel.dom.content.textContent, /\bOpened\b/)
  assert.equal(panel.cardOpenRequests.length, 8)
  for (const recorded of panel.cardOpenRequests) {
    assert.deepEqual(Object.keys(recorded.args).sort(), ['botId', 'number'])
  }
})

test('a pending card open disables only that card, another card still opens, and answers announce in the live region', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Ticket with first question',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
        claim({
          issue: 'AA-2',
          title: 'Ticket with second question',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [
      questionRow({ number: 5, issue: 'AA-1', text: 'First pending question?' }),
      questionRow({ number: 6, issue: 'AA-2', text: 'Second pending question?' }),
    ],
  )
  const pending = { 5: [deferred(), deferred()], 6: deferred() }
  const cardOpenCalls = { 5: 0, 6: 0 }
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'editor',
    cardOpen: (args) => {
      const entry = pending[args.number]
      if (Array.isArray(entry)) {
        const next = entry[cardOpenCalls[args.number]]
        cardOpenCalls[args.number] += 1
        return next.promise
      }
      return entry.promise
    },
  })
  function openButtonFor(key) {
    const card = cardByKey(panel.dom.content, key)
    assert.ok(card, `card ${key}`)
    const button = elements(card).find((node) => hasClass(node, 'question-open'))
    assert.ok(button, `button ${key}`)
    return button
  }
  openButtonFor('AA-1').click()
  await flush()
  assert.equal(panel.cardOpenRequests.length, 1)
  assert.equal(openButtonFor('AA-1').disabled, false)
  assert.equal(openButtonFor('AA-1').getAttribute('aria-disabled'), 'true')
  assert.equal(openButtonFor('AA-2').disabled, false)
  assert.equal(openButtonFor('AA-2').getAttribute('aria-disabled'), null)
  openButtonFor('AA-1').click()
  await flush()
  assert.equal(panel.cardOpenRequests.length, 1, 'the same pending card is not asked twice')

  openButtonFor('AA-2').click()
  await flush()
  assert.equal(panel.cardOpenRequests.length, 2)
  assert.equal(panel.cardOpenRequests[1].args.number, 6)
  assert.equal(openButtonFor('AA-1').getAttribute('aria-disabled'), 'true')
  assert.equal(openButtonFor('AA-2').getAttribute('aria-disabled'), 'true')

  pending[5][0].resolve({ state: 'sent' })
  await flush()
  await flush()
  const firstAnswer = elements(cardByKey(panel.dom.content, 'AA-1')).find((node) =>
    hasClass(node, 'question-answer'),
  )
  assert.ok(firstAnswer)
  assert.equal(firstAnswer.textContent, 'Orca was asked to open the card')
  assert.equal(panel.dom.sessionStatus.textContent, 'Orca was asked to open the card')
  assert.equal(openButtonFor('AA-1').disabled, false)
  assert.equal(openButtonFor('AA-1').getAttribute('aria-disabled'), null)
  assert.equal(openButtonFor('AA-2').disabled, false)
  assert.equal(openButtonFor('AA-2').getAttribute('aria-disabled'), 'true')

  openButtonFor('AA-1').click()
  await flush()
  assert.equal(panel.cardOpenRequests.length, 3)
  assert.equal(openButtonFor('AA-1').getAttribute('aria-disabled'), 'true')
  const clearedAnswer = elements(cardByKey(panel.dom.content, 'AA-1')).find((node) =>
    hasClass(node, 'question-answer'),
  )
  assert.equal(clearedAnswer, undefined, 'a second press clears the previous answer while pending')
  pending[5][1].resolve({ state: 'refused' })
  await flush()
  await flush()
  const repeatedAnswer = elements(cardByKey(panel.dom.content, 'AA-1')).find((node) =>
    hasClass(node, 'question-answer'),
  )
  assert.ok(repeatedAnswer)
  assert.equal(repeatedAnswer.textContent, 'Orca refused to open the card')
  assert.equal(panel.dom.sessionStatus.textContent, 'Orca refused to open the card')
  assert.equal(openButtonFor('AA-1').getAttribute('aria-disabled'), null)

  pending[6].resolve({ state: 'refused' })
  await flush()
  await flush()
  const secondAnswer = elements(cardByKey(panel.dom.content, 'AA-2')).find((node) =>
    hasClass(node, 'question-answer'),
  )
  assert.ok(secondAnswer)
  assert.equal(secondAnswer.textContent, 'Orca refused to open the card')
  assert.equal(panel.dom.sessionStatus.textContent, 'Orca refused to open the card')
  assert.equal(openButtonFor('AA-2').disabled, false)
  assert.equal(openButtonFor('AA-2').getAttribute('aria-disabled'), null)
})

test('Open the card in Orca keeps keyboard focus while pending and after the answer in every place it is drawn', async () => {
  const activeSnapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Ticket with a question',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [questionRow({ number: 7, issue: 'AA-1', text: 'Focus this card?' })],
  )
  const unreadableSnapshot = withOwnerQuestions(
    baseSnapshot({ claims: null, ownerQueue: [], mergeLine: [] }),
    [questionRow({ number: 8, issue: null, title: 'Unreadable claim question', text: 'Still focusable?' })],
  )
  const places = [
    { name: 'list card', snapshot: activeSnapshot, options: { surface: 'panel' } },
    { name: 'board card', snapshot: activeSnapshot, options: { surface: 'panel' }, board: true },
    { name: 'wide tab', snapshot: activeSnapshot, options: { surface: 'editor' } },
    { name: 'ticket details', snapshot: activeSnapshot, options: { surface: 'panel' }, details: true },
    {
      name: 'unreadable claims section in the panel board',
      snapshot: unreadableSnapshot,
      options: { surface: 'panel' },
      board: true,
    },
    {
      name: 'unreadable claims section in the wide tab',
      snapshot: unreadableSnapshot,
      options: { surface: 'editor' },
    },
  ]
  for (const place of places) {
    const pending = deferred()
    const panel = await startPanel({
      payload: okPayload(place.snapshot),
      ...place.options,
      cardOpen: () => pending.promise,
    })
    if (place.board) resizePanelWidth(panel, 700)
    if (place.details) {
      titleButtonIn(panel.dom.content, 'AA-1').click()
      await flush()
      const details = detailsIn(panel.dom.content)
      assert.ok(details, place.name)
      assert.ok(elements(details).some((node) => hasClass(node, 'question-open')), place.name)
    }
    const questionRoot = () =>
      place.details ? detailsIn(panel.dom.content) : panel.dom.content
    const firstButton = elements(questionRoot()).find((node) => hasClass(node, 'question-open'))
    assert.ok(firstButton, place.name)
    const focusId = firstButton.getAttribute('data-focus-id')
    assert.ok(focusId, place.name)
    assert.equal(firstButton.disabled, false, place.name)
    assert.equal(firstButton.getAttribute('aria-disabled'), null, place.name)
    firstButton.focus()
    assert.equal(panel.dom.document.activeElement, firstButton, `${place.name} starts focused`)

    firstButton.click()
    await flush()
    assert.equal(panel.cardOpenRequests.length, 1, `${place.name} asks once`)
    const busyButton = elements(questionRoot()).find(
      (node) => node.getAttribute('data-focus-id') === focusId,
    )
    assert.ok(busyButton, `${place.name} busy button`)
    assert.equal(busyButton.disabled, false, `${place.name} uses aria-disabled, not disabled`)
    assert.equal(busyButton.getAttribute('aria-disabled'), 'true', place.name)
    assert.equal(
      panel.dom.document.activeElement,
      busyButton,
      `${place.name} keeps focus while pending`,
    )
    busyButton.click()
    await flush()
    assert.equal(panel.cardOpenRequests.length, 1, `${place.name} ignores a repeat press`)

    pending.resolve({ state: 'sent' })
    await flush()
    await flush()
    const finalButton = elements(questionRoot()).find(
      (node) => node.getAttribute('data-focus-id') === focusId,
    )
    assert.ok(finalButton, `${place.name} final button`)
    assert.equal(finalButton.disabled, false, place.name)
    assert.equal(finalButton.getAttribute('aria-disabled'), null, place.name)
    assert.equal(
      panel.dom.document.activeElement,
      finalButton,
      `${place.name} keeps focus after the answer`,
    )
    assert.equal(panel.dom.sessionStatus.textContent, 'Orca was asked to open the card', place.name)
  }
})

test('questions show update, unreadable and readable-empty messages distinctly in both views', async () => {
  const baseClaims = [
    claim({
      issue: 'AA-1',
      title: 'A working ticket',
      stage: 'dev',
      status: 'working',
      needsOwner: false,
      repository: 'alpha',
    }),
  ]

  const unsupportedSnapshot = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    questions: null,
    claims: baseClaims,
    ownerNeeds: {
      state: 'unsupported',
      count: 0,
      countKnown: true,
      byIssue: {},
      unlinked: [],
      orphanIssues: [],
    },
  })
  for (const surface of ['panel', 'editor']) {
    const panel = await startPanel({ payload: okPayload(unsupportedSnapshot), surface })
    assert.match(panel.dom.content.textContent, /Update the factory to use this/)
    assert.match(panel.dom.content.textContent, /Questions are not counted/)
    assert.doesNotMatch(panel.dom.content.textContent, /Questions could not be read/)
    if (surface === 'panel') {
      const heading = elements(panel.dom.content).find(
        (node) => node.tagName === 'H2' && node.textContent === 'Needs you',
      )
      assert.ok(heading)
    }
  }

  const unreadableSnapshot = baseSnapshot({
    features: ['ticket-detail', 'merge-line', 'questions'],
    questions: null,
    claims: baseClaims,
    ownerNeeds: {
      state: 'unreadable',
      count: 0,
      countKnown: true,
      byIssue: {},
      unlinked: [],
      orphanIssues: [],
    },
  })
  for (const surface of ['panel', 'editor']) {
    const panel = await startPanel({ payload: okPayload(unreadableSnapshot), surface })
    const warning = elements(panel.dom.content).find((node) =>
      hasClass(node, 'questions-unreadable'),
    )
    assert.ok(warning)
    assert.equal(warning.textContent, 'Questions could not be read')
    assert.equal(hasClass(warning, 'questions-unreadable'), true)
    assert.match(panel.dom.content.textContent, /at least 0 tickets and questions need you/)
    assert.doesNotMatch(panel.dom.content.textContent, /Questions are not counted/)
    assert.doesNotMatch(panel.dom.content.textContent, /\bNo questions\b/i)
  }

  const emptySnapshot = withOwnerQuestions(baseSnapshot({ claims: baseClaims }), [])
  const emptyPanel = await startPanel({ payload: okPayload(emptySnapshot) })
  assert.equal(
    elements(emptyPanel.dom.content).some((node) => hasClass(node, 'questions-message')),
    false,
  )
  assert.match(emptyPanel.dom.content.textContent, /0 tickets and questions need you/)
})

test('the Needs you note agrees with the status bar for the same snapshot in both views', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Approval ticket',
          stage: 'awaiting-approval',
          status: 'needs-you-approve-merge',
          needsOwner: true,
          repository: 'alpha',
        }),
        claim({
          issue: 'AA-2',
          title: 'Question ticket',
          stage: 'dev',
          status: 'working',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
    }),
    [
      questionRow({ number: 1, issue: 'AA-1', text: 'On the approval?' }),
      questionRow({ number: 2, issue: 'AA-2', text: 'On the working ticket?' }),
      questionRow({ number: 3, issue: null, text: 'With no ticket?' }),
    ],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 3)
  const statusText = statusBarItemFor(okPayload(snapshot), now).text
  assert.equal(statusText, 'Factory 2/4, 3 need you')
  const match = statusText.match(/(\d+) need you/)
  assert.ok(match)

  const list = await startPanel({ payload: okPayload(snapshot), now })
  const listNote = elements(list.dom.content).find((node) => hasClass(node, 'owner-needs-count'))
  assert.ok(listNote)
  assert.equal(listNote.textContent, '3 tickets and questions need you')
  assert.match(listNote.textContent, new RegExp(`^${Number(match[1])} tickets and questions need you$`))

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor', now })
  const wideNotes = elements(wide.dom.content).filter((node) => hasClass(node, 'owner-needs-count'))
  assert.equal(wideNotes.length, 1)
  assert.equal(wideNotes[0].textContent, '3 tickets and questions need you')
})

test('a failed questions read never makes the status bar claim a smaller number', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = baseSnapshot({
    features: ['ticket-detail', 'merge-line', 'questions'],
    questions: null,
    claims: [
      claim({
        issue: 'AA-1',
        title: 'Approval ticket',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        repository: 'alpha',
      }),
    ],
    ownerNeeds: {
      state: 'unreadable',
      count: 1,
      countKnown: true,
      byIssue: {},
      unlinked: [],
      orphanIssues: [],
    },
  })
  const statusText = statusBarItemFor(okPayload(snapshot), now).text
  assert.equal(statusText, 'Factory 2/4, at least 1 needs you')
  const panel = await startPanel({ payload: okPayload(snapshot), now })
  const note = elements(panel.dom.content).find((node) => hasClass(node, 'owner-needs-count'))
  assert.ok(note)
  assert.equal(note.textContent, 'at least 1 ticket or question needs you')
})

test('demo question states and default questions render from the demo preview', async () => {
  const unreadable = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=questions-unreadable' },
  })
  assert.match(unreadable.dom.content.textContent, /Questions could not be read/)
  assert.match(
    unreadable.dom.content.textContent,
    /at least \d+ (tickets and questions need|ticket or question needs) you/,
  )
  assert.match(unreadable.dom.content.textContent, /Could not read:.*Orca questions/)

  const unsupported = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=questions-unsupported' },
  })
  assert.match(unsupported.dom.content.textContent, /Update the factory to use this/)
  assert.match(unsupported.dom.content.textContent, /Questions are not counted/)

  const none = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=questions-none' },
  })
  assert.equal(
    elements(none.dom.content).some((node) => hasClass(node, 'questions-message')),
    false,
  )

  const demo = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1' },
  })
  assert.match(demo.dom.content.textContent, /tickets and questions need you/)
  assert.match(demo.dom.content.textContent, /Confirm the import outline/)
  assert.match(demo.dom.content.textContent, /Oldest|Should the outline cover the existing export path\?/)
  assert.match(demo.dom.content.textContent, /Pick a launch name/)
  assert.match(demo.dom.content.textContent, /In Orca, open Factory Lead and look under Needs you/)
  const demoButton = elements(demo.dom.content).find((node) => hasClass(node, 'question-open'))
  assert.ok(demoButton)
  demoButton.click()
  await flush()
  await flush()
  assert.match(demo.dom.content.textContent, /Sample data \(demo mode\)/)
})

test('a question on an owner queue entry without a claim attaches to that one card and count', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [],
      ownerQueue: [
        {
          type: 'needs-human',
          issue: 'AA-1',
          title: 'Queue ticket waiting',
          since: '2026-02-01T09:00:00Z',
          url: 'https://linear.app/example/issue/AA-1',
        },
      ],
    }),
    [questionRow({ number: 1, issue: 'AA-1', text: 'Queue question?' })],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 1)
  const needsYou = model.groups.find((group) => group.key === 'needs-you')
  assert.ok(needsYou)
  assert.equal(needsYou.tickets.length, 1)
  const ticket = needsYou.tickets[0]
  assert.equal(ticket.key, 'AA-1')
  assert.equal(ticket.questions.length, 1)
  assert.equal(ticket.questionCount, 1)
  assert.equal(ticket.questionKind, true)
  for (const column of model.columns) {
    const found = column.tickets.filter((item) => item.key === 'AA-1')
    assert.equal(found.length, column.key === 'needs-you' ? 1 : 0, `${column.key} count`)
  }

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const matching = boardColumns(wide.dom.content).flatMap((column) =>
    cardsIn(column).filter((card) => card.getAttribute('data-ticket-key') === 'AA-1'),
  )
  assert.equal(matching.length, 1)
  assert.match(matching[0].textContent, /Queue question\?/)
  const now = Date.parse('2026-02-01T12:00:00Z')
  assert.match(statusBarItemFor(okPayload(snapshot), now).text, /1 needs you/)
  const note = elements(wide.dom.content).find((node) => hasClass(node, 'owner-needs-count'))
  assert.equal(note.textContent, '1 ticket or question needs you')
})

test('a question on a merge line entry without a claim attaches to the merging entry once', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [],
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-1',
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
      ],
    }),
    [questionRow({ number: 2, issue: 'AA-1', text: 'Merging question?' })],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 1)
  assert.equal(
    model.groups.some((group) => group.key === 'needs-you'),
    false,
  )
  const merging = model.columns.find((column) => column.key === 'merging')
  assert.deepEqual(merging.tickets.map((item) => item.key), ['AA-1'])
  assert.equal(merging.tickets[0].questions.length, 1)
  for (const column of model.columns) {
    if (column.key === 'merging') continue
    assert.equal(column.tickets.some((item) => item.key === 'AA-1'), false, column.key)
  }

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const mergingColumn = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  const boardCard = cardByKey(mergingColumn, 'AA-1')
  assert.ok(boardCard)
  assert.match(boardCard.textContent, /Merging question\?/)

  const list = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const lineCard = mergeLineCards(mergeLineSection(list.dom.content)).find(
    (card) => card.getAttribute('data-ticket-key') === 'AA-1',
  )
  assert.ok(lineCard)
  assert.match(lineCard.textContent, /Merging question\?/)
  const now = Date.parse('2026-02-01T12:00:00Z')
  assert.match(statusBarItemFor(okPayload(snapshot), now).text, /1 needs you/)
})

test('a merge line only question shows a Question chip in the list and board with the merge line note', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [],
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-1',
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
      ],
    }),
    [
      questionRow({
        number: 2,
        issue: 'AA-1',
        title: 'Merge line card title',
        text: 'Merge line card text?',
      }),
    ],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 1)
  assert.equal(model.mergeLineNeedsCount, 1)
  const surfaces = [
    { name: 'list', options: { surface: 'panel' } },
    { name: 'board', options: { surface: 'panel' }, board: true },
    { name: 'wide', options: { surface: 'editor' } },
  ]
  for (const surface of surfaces) {
    const panel = await startPanel({ payload: okPayload(snapshot), ...surface.options })
    if (surface.board) resizePanelWidth(panel, 700)
    const content = panel.dom.content
    const label = surface.name
    const cards = cardsIn(content).filter(
      (card) => card.getAttribute('data-ticket-key') === 'AA-1',
    )
    assert.equal(cards.length, 1, `${label} one merge line card`)
    const cardText = cards[0].textContent
    assert.match(cardText, /Merge line card title/, `${label} whole card text names the question title`)
    assert.match(cardText, /Merge line card text\?/, `${label} whole card text shows the question text`)
    assert.match(cardText, /Merging now/, `${label} whole card text shows the merge line word`)
    assert.match(cardText, /Question/, `${label} whole card text shows the Question chip`)
    assert.equal(
      (cardText.match(/Question/g) || []).length,
      1,
      `${label} whole card text says Question once`,
    )
    assert.deepEqual(
      elements(cards[0])
        .filter((node) => hasClass(node, 'needs-kind'))
        .map((node) => node.textContent),
      ['Question'],
      `${label} kind chip`,
    )
    const countNote = elements(content).find((node) => hasClass(node, 'owner-needs-count'))
    assert.ok(countNote, `${label} count note`)
    assert.equal(countNote.textContent, '1 ticket or question needs you', label)
    const mergeNote = elements(content).find((node) =>
      hasClass(node, 'merge-line-question-note'),
    )
    assert.ok(mergeNote, `${label} merge line question note`)
    assert.equal(mergeNote.textContent, '1 of these is shown in the merge line.', label)
    const needsContainer =
      surface.name === 'list'
        ? listSection(content, 'needs-you')
        : boardColumns(content).find(
            (column) => column.getAttribute('data-column') === 'needs-you',
          )
    assert.ok(needsContainer, `${label} Needs you place`)
    const badge = elements(needsContainer).find((node) => hasClass(node, 'count-badge'))
    assert.ok(badge, `${label} Needs you badge`)
    assert.equal(badge.textContent, '0', `${label} badge counts cards`)
  }
})

test('a merge line only entry with two questions counts as one item and keeps the entry wording', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [],
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-1',
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
      ],
    }),
    [
      questionRow({
        number: 3,
        issue: 'AA-1',
        title: 'First merge line title',
        text: 'First merge line question?',
        since: '2026-02-01T10:00:00Z',
      }),
      questionRow({
        number: 4,
        issue: 'AA-1',
        title: 'Second merge line title',
        text: 'Second merge line question?',
        since: '2026-02-01T11:00:00Z',
      }),
    ],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 1)
  assert.equal(model.mergeLineNeedsCount, 1)
  const surfaces = [
    { name: 'list', options: { surface: 'panel' } },
    { name: 'board', options: { surface: 'panel' }, board: true },
    { name: 'wide', options: { surface: 'editor' } },
  ]
  for (const surface of surfaces) {
    const panel = await startPanel({ payload: okPayload(snapshot), ...surface.options })
    if (surface.board) resizePanelWidth(panel, 700)
    const content = panel.dom.content
    const label = surface.name
    const cards = cardsIn(content).filter(
      (card) => card.getAttribute('data-ticket-key') === 'AA-1',
    )
    assert.equal(cards.length, 1, `${label} one merge line card`)
    const cardText = cards[0].textContent
    assert.match(cardText, /First merge line question\?/, `${label} first question on the card`)
    assert.match(cardText, /Second merge line question\?/, `${label} second question on the card`)
    const countNote = elements(content).find((node) => hasClass(node, 'owner-needs-count'))
    assert.ok(countNote, `${label} count note`)
    assert.equal(countNote.textContent, '1 ticket or question needs you', label)
    const mergeNote = elements(content).find((node) =>
      hasClass(node, 'merge-line-question-note'),
    )
    assert.ok(mergeNote, `${label} merge line question note`)
    assert.equal(mergeNote.textContent, '1 of these is shown in the merge line.', label)
  }
})

test('a claimed ticket in the merge line with a question gets the merge line note on the board and wide tab but not the list', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Claimed merging ticket',
          stage: 'checking',
          status: 'needs-you-fix',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-1',
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
      ],
    }),
    [questionRow({ number: 2, issue: 'AA-1', text: 'Claimed merging question?' })],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 1)
  assert.equal(model.mergeLineNeedsCount, 1)
  assert.equal(model.mergeLineListNeedsCount, 0)
  const merging = model.columns.find((column) => column.key === 'merging')
  assert.deepEqual(merging.tickets.map((item) => item.key), ['AA-1'])
  const needsYou = model.columns.find((column) => column.key === 'needs-you')
  assert.equal(needsYou.count, 0)

  const boardPanel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  resizePanelWidth(boardPanel, 700)
  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  for (const [label, content] of [
    ['board', boardPanel.dom.content],
    ['wide', wide.dom.content],
  ]) {
    const columns = boardColumns(content)
    const needsColumn = columns.find((column) => column.getAttribute('data-column') === 'needs-you')
    assert.ok(needsColumn, `${label} Needs you column`)
    assert.equal(cardsIn(needsColumn).length, 0, `${label} claim card is not in Needs you`)
    const badge = elements(needsColumn).find((node) => hasClass(node, 'count-badge'))
    assert.ok(badge, `${label} Needs you badge`)
    assert.equal(badge.textContent, '0', `${label} badge counts cards`)
    const mergingColumn = columns.find((column) => column.getAttribute('data-column') === 'merging')
    const card = cardByKey(mergingColumn, 'AA-1')
    assert.ok(card, `${label} card in Merging`)
    assert.match(card.textContent, /Claimed merging question\?/, `${label} whole card text`)
    const countNote = elements(content).find((node) => hasClass(node, 'owner-needs-count'))
    assert.ok(countNote, `${label} count note`)
    assert.equal(countNote.textContent, '1 ticket or question needs you', label)
    const mergeNote = elements(content).find((node) =>
      hasClass(node, 'merge-line-question-note'),
    )
    assert.ok(mergeNote, `${label} merge line question note`)
    assert.equal(mergeNote.textContent, '1 of these is shown in the merge line.', label)
  }

  const list = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const needsSection = listSection(list.dom.content, 'needs-you')
  assert.ok(needsSection, 'list Needs you section shows its notes')
  assert.equal(cardsIn(needsSection).length, 0, 'list Needs you has no claimed card')
  const listBadge = elements(needsSection).find((node) => hasClass(node, 'count-badge'))
  assert.ok(listBadge, 'list Needs you badge')
  assert.equal(listBadge.textContent, '0', 'list badge counts cards')
  const listMerging = listSection(list.dom.content, 'merging')
  const listCards = cardsIn(listMerging).filter(
    (card) => card.getAttribute('data-ticket-key') === 'AA-1',
  )
  assert.equal(listCards.length, 1, 'list Merging holds the claimed ticket once')
  assert.match(listCards[0].textContent, /Claimed merging question\?/)
  const listCountNote = elements(needsSection).find((node) => hasClass(node, 'owner-needs-count'))
  assert.ok(listCountNote, 'list count note')
  assert.equal(listCountNote.textContent, '1 ticket or question needs you')
  const listMergeNote = elements(needsSection).find((node) =>
    hasClass(node, 'merge-line-question-note'),
  )
  assert.ok(listMergeNote, 'list merge line question note')
  assert.equal(listMergeNote.textContent, '1 of these is shown in the merge line.')
})

test('a mix of a claimed and an unclaimed merge line question is counted once per entry on the board and only uncarded entries in the list', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Claimed merge ticket',
          stage: 'checking',
          status: 'needs-you-fix',
          needsOwner: false,
          repository: 'alpha',
        }),
      ],
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-1',
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
        mergeLineEntry({
          issue: 'BB-1',
          repository: 'alpha',
          pr: 11,
          place: 2,
          status: 'waiting',
        }),
      ],
    }),
    [
      questionRow({ number: 2, issue: 'AA-1', text: 'Claimed question?' }),
      questionRow({ number: 3, issue: 'BB-1', text: 'Unclaimed merge question?' }),
    ],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 2)
  assert.equal(model.mergeLineNeedsCount, 2)
  assert.equal(model.mergeLineListNeedsCount, 1)
  const merging = model.columns.find((column) => column.key === 'merging')
  assert.deepEqual(merging.tickets.map((item) => item.key), ['AA-1', 'BB-1'])
  const needsYou = model.columns.find((column) => column.key === 'needs-you')
  assert.equal(needsYou.count, 0)

  const boardPanel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  resizePanelWidth(boardPanel, 700)
  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  for (const [label, content] of [
    ['board', boardPanel.dom.content],
    ['wide', wide.dom.content],
  ]) {
    const columns = boardColumns(content)
    const needsColumn = columns.find((column) => column.getAttribute('data-column') === 'needs-you')
    assert.ok(needsColumn, `${label} Needs you column`)
    assert.equal(cardsIn(needsColumn).length, 0, `${label} Needs you column is empty`)
    const badge = elements(needsColumn).find((node) => hasClass(node, 'count-badge'))
    assert.ok(badge, `${label} Needs you badge`)
    assert.equal(badge.textContent, '0', `${label} badge counts cards`)
    const mergingColumn = columns.find((column) => column.getAttribute('data-column') === 'merging')
    assert.equal(
      cardsIn(mergingColumn).filter((card) =>
        ['AA-1', 'BB-1'].includes(card.getAttribute('data-ticket-key')),
      ).length,
      2,
      `${label} both merge line cards sit in Merging`,
    )
    const countNote = elements(content).find((node) => hasClass(node, 'owner-needs-count'))
    assert.ok(countNote, `${label} count note`)
    assert.equal(countNote.textContent, '2 tickets and questions need you', label)
    const mergeNote = elements(content).find((node) =>
      hasClass(node, 'merge-line-question-note'),
    )
    assert.ok(mergeNote, `${label} merge line question note`)
    assert.equal(mergeNote.textContent, '2 of these are shown in the merge line.', label)
  }

  const list = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const needsSection = listSection(list.dom.content, 'needs-you')
  assert.ok(needsSection, 'list Needs you section shows its notes')
  assert.equal(cardsIn(needsSection).length, 0, 'list Needs you has no claimed card')
  const listBadge = elements(needsSection).find((node) => hasClass(node, 'count-badge'))
  assert.ok(listBadge, 'list Needs you badge')
  assert.equal(listBadge.textContent, '0', 'list badge counts cards')
  const listMerging = listSection(list.dom.content, 'merging')
  const listCards = cardsIn(listMerging)
  assert.deepEqual(
    listCards
      .map((card) => card.getAttribute('data-ticket-key'))
      .filter((key) => key === 'AA-1' || key === 'BB-1')
      .sort(),
    ['AA-1', 'BB-1'],
    'list Merging holds both merge line cards',
  )
  assert.match(listCards.find((card) => card.getAttribute('data-ticket-key') === 'AA-1').textContent, /Claimed question\?/)
  const listCountNote = elements(needsSection).find((node) => hasClass(node, 'owner-needs-count'))
  assert.ok(listCountNote, 'list count note')
  assert.equal(listCountNote.textContent, '2 tickets and questions need you')
  const listMergeNote = elements(needsSection).find((node) =>
    hasClass(node, 'merge-line-question-note'),
  )
  assert.ok(listMergeNote, 'list merge line question note')
  assert.equal(listMergeNote.textContent, '2 of these are shown in the merge line.')
  const unclaimedLineCard = listCards.find(
    (card) => card.getAttribute('data-ticket-key') === 'BB-1',
  )
  assert.ok(unclaimedLineCard, 'unclaimed merge line entry card')
  assert.match(unclaimedLineCard.textContent, /Unclaimed merge question\?/)
})

test('a claim without a question and an unclaimed question in the merge line count as 2 in the note', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Claimed owner without a question',
          stage: 'checking',
          status: 'needs-you-fix',
          needsOwner: true,
          repository: 'alpha',
        }),
      ],
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-1',
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
        mergeLineEntry({
          issue: 'BB-1',
          repository: 'alpha',
          pr: 11,
          place: 2,
          status: 'waiting',
        }),
      ],
    }),
    [questionRow({ number: 2, issue: 'BB-1', text: 'Unclaimed merge question?' })],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 2)
  assert.equal(model.mergeLineNeedsCount, 2)
  const surfaces = [
    { name: 'list', options: { surface: 'panel' } },
    { name: 'board', options: { surface: 'panel' }, board: true },
    { name: 'wide', options: { surface: 'editor' } },
  ]
  for (const surface of surfaces) {
    const panel = await startPanel({ payload: okPayload(snapshot), ...surface.options })
    if (surface.board) resizePanelWidth(panel, 700)
    const content = panel.dom.content
    const label = surface.name
    const countNote = elements(content).find((node) => hasClass(node, 'owner-needs-count'))
    assert.ok(countNote, `${label} count note`)
    assert.equal(countNote.textContent, '2 tickets and questions need you', label)
    const mergeNote = elements(content).find((node) =>
      hasClass(node, 'merge-line-question-note'),
    )
    assert.ok(mergeNote, `${label} merge line question note`)
    assert.equal(mergeNote.textContent, '2 of these are shown in the merge line.', label)
  }
})

test('an owner queue entry with a question that is in the merge line counts once and keeps one card in Merging', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [],
      ownerQueue: [
        {
          type: 'decision',
          issue: 'CC-1',
          title: 'Queue merge decision',
          since: '2026-02-01T09:00:00Z',
          url: 'https://linear.app/example/issue/CC-1',
        },
      ],
      mergeLine: [
        mergeLineEntry({
          issue: 'CC-1',
          repository: 'alpha',
          pr: 12,
          place: 1,
          status: 'merging',
        }),
      ],
    }),
    [questionRow({ number: 5, issue: 'CC-1', text: 'Queue merge question?' })],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.mergeLineNeedsCount, 1)
  const surfaces = [
    { name: 'list', options: { surface: 'panel' } },
    { name: 'board', options: { surface: 'panel' }, board: true },
    { name: 'wide', options: { surface: 'editor' } },
  ]
  for (const surface of surfaces) {
    const panel = await startPanel({ payload: okPayload(snapshot), ...surface.options })
    if (surface.board) resizePanelWidth(panel, 700)
    const content = panel.dom.content
    const label = surface.name
    const cards = cardsIn(content).filter(
      (card) => card.getAttribute('data-ticket-key') === 'CC-1',
    )
    assert.equal(cards.length, 1, `${label} one card`)
    const mergingContainer =
      surface.name === 'list'
        ? listSection(content, 'merging')
        : boardColumns(content).find(
            (column) => column.getAttribute('data-column') === 'merging',
          )
    assert.ok(mergingContainer, `${label} Merging place`)
    assert.equal(
      cardsIn(mergingContainer).filter((card) => card.getAttribute('data-ticket-key') === 'CC-1')
        .length,
      1,
      `${label} card in Merging`,
    )
    const mergeNote = elements(content).find((node) =>
      hasClass(node, 'merge-line-question-note'),
    )
    assert.ok(mergeNote, `${label} merge line question note`)
    assert.equal(mergeNote.textContent, '1 of these is shown in the merge line.', label)
  }
})

test('an owner queue entry without a question that is in the merge line is not counted in the merge line note', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [],
      ownerQueue: [
        {
          type: 'decision',
          issue: 'CC-1',
          title: 'Queue merge decision',
          since: null,
          url: null,
        },
      ],
      mergeLine: [
        mergeLineEntry({
          issue: 'CC-1',
          repository: 'alpha',
          pr: 12,
          place: 1,
          status: 'merging',
        }),
      ],
    }),
    [],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.mergeLineNeedsCount, 0)
  const surfaces = [
    { name: 'list', options: { surface: 'panel' } },
    { name: 'board', options: { surface: 'panel' }, board: true },
    { name: 'wide', options: { surface: 'editor' } },
  ]
  for (const surface of surfaces) {
    const panel = await startPanel({ payload: okPayload(snapshot), ...surface.options })
    if (surface.board) resizePanelWidth(panel, 700)
    const content = panel.dom.content
    const label = surface.name
    const mergeNote = elements(content).find((node) =>
      hasClass(node, 'merge-line-question-note'),
    )
    assert.equal(mergeNote, undefined, `${label} no merge line question note`)
  }
})

test('when claims could not be read the merge line note uses the full wording without a count line', async () => {
  const cases = [
    {
      name: 'singular',
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-1',
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
      ],
      questions: [
        questionRow({ number: 2, issue: 'AA-1', text: 'Merge line question?' }),
        questionRow({ number: 3, issue: null, text: 'Question without a ticket?' }),
      ],
      expectedCount: 1,
      expectedNote: '1 ticket or question that needs you is shown in the merge line.',
    },
    {
      name: 'plural',
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-1',
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
        mergeLineEntry({
          issue: 'BB-1',
          repository: 'alpha',
          pr: 11,
          place: 2,
          status: 'waiting',
        }),
      ],
      questions: [
        questionRow({ number: 2, issue: 'AA-1', text: 'First merge line question?' }),
        questionRow({ number: 3, issue: 'BB-1', text: 'Second merge line question?' }),
        questionRow({ number: 4, issue: null, text: 'Question without a ticket?' }),
      ],
      expectedCount: 2,
      expectedNote: '2 tickets and questions that need you are shown in the merge line.',
    },
  ]
  const surfaces = [
    { name: 'list', options: { surface: 'panel' } },
    { name: 'board', options: { surface: 'panel' }, board: true },
    { name: 'wide', options: { surface: 'editor' } },
  ]
  for (const item of cases) {
    const snapshot = withOwnerQuestions(
      baseSnapshot({ claims: null, ownerQueue: [], mergeLine: item.mergeLine }),
      item.questions,
    )
    const model = viewModel.buildViewModel(snapshot, '')
    assert.equal(model.ownerNeedsKnown, false, `${item.name} count is not known`)
    assert.equal(model.mergeLineNeedsCount, item.expectedCount, `${item.name} count`)
    for (const surface of surfaces) {
      const panel = await startPanel({ payload: okPayload(snapshot), ...surface.options })
      if (surface.board) resizePanelWidth(panel, 700)
      const content = panel.dom.content
      const label = `${item.name} ${surface.name}`
      const countNote = elements(content).find((node) => hasClass(node, 'owner-needs-count'))
      assert.equal(countNote, undefined, `${label} no count line`)
      const mergeNote = elements(content).find((node) =>
        hasClass(node, 'merge-line-question-note'),
      )
      assert.ok(mergeNote, `${label} merge line question note`)
      assert.equal(mergeNote.textContent, item.expectedNote, label)
    }
  }
})

function finishedQuestionSnapshot(overrides = {}, questions = []) {
  return withOwnerQuestions(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Finished ticket',
          stage: 'done',
          status: 'done',
          needsOwner: false,
          repository: 'alpha',
          issueUrl: 'https://linear.app/example/issue/AA-1',
          pr: {
            number: 42,
            url: 'https://github.com/example-org/alpha/pull/42',
            state: 'merged',
            checks: 'passing',
          },
        }),
      ],
      ...overrides,
    }),
    questions.length > 0
      ? questions
      : [questionRow({ number: 3, issue: 'AA-1', text: 'Still needed?' })],
  )
}

test('a finished ticket with an open question shows one question card in Needs you and keeps its own details', async () => {
  const snapshot = finishedQuestionSnapshot()
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 1)
  const needsYou = model.groups.find((group) => group.key === 'needs-you')
  assert.ok(needsYou)
  assert.equal(needsYou.tickets.length, 1)
  const questionCard = needsYou.tickets[0]
  assert.equal(questionCard.key, 'AA-1')
  assert.equal(questionCard.fromQuestionOnly, true)
  assert.equal(questionCard.selectable, false)
  assert.equal(questionCard.repository, 'alpha')
  assert.equal(questionCard.questionCount, 1)
  assert.deepEqual(questionCard.questions.map((item) => item.number), [3])
  assert.deepEqual(questionCard.kinds, ['Question'])
  const done = model.groups.find((group) => group.key === 'done')
  assert.ok(done)
  const finished = done.tickets.find((ticket) => ticket.key === 'AA-1')
  assert.ok(finished)
  assert.equal(finished.selectable, true)
  assert.equal(finished.questions.length, 0)
  assert.equal(finished.questionCount, 0)
  const groupedQuestions = model.groups.flatMap((group) =>
    group.tickets.flatMap((ticket) => ticket.questions || []),
  )
  assert.deepEqual(groupedQuestions.map((item) => item.number), [3])
  const needsYouColumn = model.columns.find((column) => column.key === 'needs-you')
  assert.deepEqual(needsYouColumn.tickets.map((ticket) => ticket.key), ['AA-1'])
  assert.equal(needsYouColumn.tickets[0].fromQuestionOnly, true)
  const columnQuestions = model.columns.flatMap((column) =>
    column.tickets.flatMap((ticket) => ticket.questions || []),
  )
  assert.deepEqual(columnQuestions.map((item) => item.number), [3])

  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const needsSection = elements(panel.dom.content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'group-needs-you'),
  )
  assert.ok(needsSection)
  const listQuestionCards = cardsIn(needsSection).filter(
    (card) => card.getAttribute('data-ticket-key') === 'AA-1',
  )
  assert.equal(listQuestionCards.length, 1)
  assert.match(listQuestionCards[0].textContent, /Still needed\?/)
  assert.equal(
    elements(listQuestionCards[0]).some(
      (node) => node.tagName === 'BUTTON' && hasClass(node, 'title'),
    ),
    false,
    'the question card is not selectable as the ticket',
  )
  const doneDetails = elements(panel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
  )
  assert.ok(doneDetails)
  const doneCard = cardsIn(doneDetails).find(
    (card) => card.getAttribute('data-ticket-key') === 'AA-1',
  )
  assert.ok(doneCard)
  assert.doesNotMatch(doneCard.textContent, /Still needed\?/)
  assert.equal((panel.dom.content.textContent.match(/Still needed\?/g) || []).length, 1)

  const doneTitle = elements(doneCard).find(
    (node) => node.tagName === 'BUTTON' && hasClass(node, 'title'),
  )
  assert.ok(doneTitle)
  doneTitle.click()
  await flush()
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  assert.match(details.textContent, /Finished ticket/)
  assert.match(details.textContent, /AA-1, alpha/)
  const labels = elements(details)
    .filter((node) => hasClass(node, 'link'))
    .map((node) => node.textContent)
  assert.equal(labels.includes('Open ticket'), true)
  assert.equal(labels.includes('Open pull request #42'), true)
  assert.doesNotMatch(details.textContent, /Still needed\?/)
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  const reopenedDone = elements(panel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
  )
  assert.ok(reopenedDone)
  assert.equal(reopenedDone.open, true)
  assert.equal(activeFocusId(panel), 'title|AA-1')

  const boardPanel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  resizePanelWidth(boardPanel, 700)
  const boardNeeds = boardColumns(boardPanel.dom.content).find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.ok(boardNeeds)
  assert.equal(cardsIn(boardNeeds).length, 1)
  assert.match(boardNeeds.textContent, /Still needed\?/)
  assert.equal((boardPanel.dom.content.textContent.match(/Still needed\?/g) || []).length, 1)

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const wideNeeds = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.ok(wideNeeds)
  assert.equal(cardsIn(wideNeeds).length, 1)
  assert.match(wideNeeds.textContent, /Still needed\?/)
  assert.equal((wide.dom.content.textContent.match(/Still needed\?/g) || []).length, 1)
})

test('a question on a finished ticket in the owner queue attaches to the moved card once and opens its details', async () => {
  const snapshot = finishedQuestionSnapshot(
    {
      ownerQueue: [
        {
          type: 'decision',
          issue: 'AA-1',
          title: 'Finished ticket queued',
          since: '2026-02-01T11:00:00Z',
          url: null,
        },
      ],
    },
    [questionRow({ number: 4, issue: 'AA-1', text: 'Queued finished question?' })],
  )
  for (const filter of ['', 'alpha']) {
    const model = viewModel.buildViewModel(snapshot, filter)
    assert.equal(model.ownerNeedsCount, 1, filter)
    assert.equal(model.questionsHidden, 0, filter)
    const groupQuestions = model.groups.flatMap((group) =>
      group.tickets.flatMap((ticket) => ticket.questions || []),
    )
    assert.deepEqual(groupQuestions.map((item) => item.number), [4], filter)
    const needsYou = model.groups.find((group) => group.key === 'needs-you')
    assert.ok(needsYou, filter)
    assert.equal(needsYou.tickets.length, 1, filter)
    const movedCard = needsYou.tickets[0]
    assert.equal(movedCard.key, 'AA-1', filter)
    assert.equal(movedCard.fromQuestionOnly, false, filter)
    assert.equal(movedCard.selectable, true, filter)
    assert.equal(movedCard.repository, 'alpha', filter)
    assert.equal(movedCard.questionCount, 1, filter)
    assert.deepEqual(movedCard.questions.map((item) => item.number), [4], filter)
    assert.deepEqual(movedCard.kinds, ['Needs the owner', 'Question'], filter)
    assert.equal(model.groups.some((group) => group.key === 'done'), false, filter)
    const columnQuestions = model.columns.flatMap((column) =>
      column.tickets.flatMap((ticket) => ticket.questions || []),
    )
    assert.deepEqual(columnQuestions.map((item) => item.number), [4], filter)
    const needsYouColumn = model.columns.find((column) => column.key === 'needs-you')
    assert.equal(needsYouColumn.count, 1, filter)
    assert.equal(
      needsYouColumn.tickets.some(
        (ticket) => ticket.key === 'AA-1' && ticket.fromQuestionOnly === true,
      ),
      false,
      filter,
    )
  }

  for (const surface of ['panel', 'editor']) {
    for (const filter of ['', 'alpha']) {
      const panel = await startPanel({ payload: okPayload(snapshot), surface })
      if (filter !== '') {
        panel.dom.select.value = filter
        panel.dom.select.dispatchEvent('change')
        await flush()
      }
      if (surface === 'panel') {
        const listNeeds = elements(panel.dom.content).find(
          (node) => node.tagName === 'SECTION' && hasClass(node, 'group-needs-you'),
        )
        assert.ok(listNeeds)
        assert.equal(cardsIn(listNeeds).length, 1)
        assert.match(listNeeds.textContent, /Queued finished question\?/)
        const movedTitle = elements(listNeeds).find(
          (node) => node.tagName === 'BUTTON' && hasClass(node, 'title'),
        )
        assert.ok(movedTitle, 'the moved card opens its details')
        movedTitle.click()
        await flush()
        const details = detailsIn(panel.dom.content)
        assert.ok(details)
        assert.match(details.textContent, /Finished ticket/)
        assert.match(details.textContent, /AA-1, alpha/)
        const labels = elements(details)
          .filter((node) => hasClass(node, 'link'))
          .map((node) => node.textContent)
        assert.equal(labels.includes('Open ticket'), true)
        assert.equal(labels.includes('Open pull request #42'), true)
        const questionRows = elements(details).filter((node) =>
          hasClass(node, 'question-entry'),
        )
        assert.equal(questionRows.length, 1)
        assert.match(questionRows[0].textContent, /Queued finished question\?/)
      } else {
        const wideNeeds = boardColumns(panel.dom.content).find(
          (column) => column.getAttribute('data-column') === 'needs-you',
        )
        assert.ok(wideNeeds)
        assert.equal(cardsIn(wideNeeds).length, 1)
        assert.match(wideNeeds.textContent, /Queued finished question\?/)
      }
      assert.equal(
        (liveText(panel.dom.content).match(/Queued finished question\?/g) || []).length,
        1,
        `${surface} ${filter}`,
      )
    }
  }
  for (const filter of ['', 'alpha']) {
    const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
    if (filter !== '') {
      panel.dom.select.value = filter
      panel.dom.select.dispatchEvent('change')
      await flush()
    }
    resizePanelWidth(panel, 700)
    const boardNeeds = boardColumns(panel.dom.content).find(
      (column) => column.getAttribute('data-column') === 'needs-you',
    )
    assert.ok(boardNeeds)
    assert.equal(cardsIn(boardNeeds).length, 1)
    assert.match(boardNeeds.textContent, /Queued finished question\?/)
    assert.equal(
      (panel.dom.content.textContent.match(/Queued finished question\?/g) || []).length,
      1,
      `board ${filter}`,
    )
  }
})

test('a question on a finished ticket in the merge line appears once and is not only in a collapsed group', async () => {
  const snapshot = finishedQuestionSnapshot(
    {
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-1',
          repository: 'alpha',
          pr: 42,
          place: 1,
          status: 'merging',
        }),
      ],
    },
    [questionRow({ number: 5, issue: 'AA-1', text: 'Merge line finished question?' })],
  )
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 1)
  const groupQuestions = model.groups.flatMap((group) =>
    group.tickets.flatMap((ticket) => ticket.questions || []),
  )
  assert.deepEqual(groupQuestions.map((item) => item.number), [5])
  const needsYou = model.groups.find((group) => group.key === 'needs-you')
  assert.ok(needsYou)
  const questionCard = needsYou.tickets.find(
    (ticket) => ticket.key === 'AA-1' && ticket.fromQuestionOnly === true,
  )
  assert.ok(questionCard)
  assert.equal(questionCard.selectable, false)
  const columnQuestions = model.columns.flatMap((column) =>
    column.tickets.flatMap((ticket) => ticket.questions || []),
  )
  assert.deepEqual(columnQuestions.map((item) => item.number), [5])

  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const listNeeds = listSection(panel.dom.content, 'needs-you')
  assert.ok(listNeeds)
  assert.match(listNeeds.textContent, /Merge line finished question\?/)
  const doneDetails = elements(panel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'done',
  )
  assert.ok(doneDetails)
  assert.doesNotMatch(doneDetails.textContent, /Merge line finished question\?/)
  const lineCard = mergeLineCards(mergeLineSection(panel.dom.content)).find(
    (card) => card.getAttribute('data-ticket-key') === 'AA-1',
  )
  assert.ok(lineCard)
  assert.doesNotMatch(lineCard.textContent, /Merge line finished question\?/)
  assert.equal(
    (panel.dom.content.textContent.match(/Merge line finished question\?/g) || []).length,
    1,
  )

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const wideNeeds = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.ok(wideNeeds)
  assert.match(wideNeeds.textContent, /Merge line finished question\?/)
  const wideMerging = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  assert.ok(wideMerging)
  assert.doesNotMatch(wideMerging.textContent, /Merge line finished question\?/)
  assert.equal(
    (wide.dom.content.textContent.match(/Merge line finished question\?/g) || []).length,
    1,
  )
})

function questionRowsInCard(card) {
  return elements(card).filter((node) => hasClass(node, 'question-entry'))
}

function visibleText(node) {
  if (!node) return ''
  if (node.nodeType === 3) return node.textContent
  if (node.nodeType === 1 && hasClass(node, 'visually-hidden')) return ''
  return (node.childNodes || []).map(visibleText).join('')
}

function countText(text, needle) {
  return text.split(needle).length - 1
}

function assertFullQuestionRows(card, expected) {
  const rows = questionRowsInCard(card)
  assert.equal(rows.length, expected.length)
  assert.deepEqual(
    rows.map((row) => elements(row).find((node) => hasClass(node, 'question-text')).textContent),
    expected.map((item) => item.text),
  )
  rows.forEach((row, index) => {
    const expectedRow = expected[index]
    assert.equal(
      elements(row).find((node) => hasClass(node, 'question-waiting')).textContent,
      expectedRow.waiting,
    )
    const button = elements(row).find((node) => hasClass(node, 'question-open'))
    assert.ok(button)
    assert.equal(button.textContent, 'Open the card in Orca')
    const fallback = elements(row).find((node) => hasClass(node, 'question-fallback'))
    assert.ok(fallback)
    assert.match(fallback.textContent, new RegExp(expectedRow.title))
    assert.match(fallback.textContent, /In Orca, open Factory Lead and look under Needs you/)
  })
}

test('an unselectable merge line entry shows every question row in the list, board and wide tab', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({
      claims: [],
      mergeLine: [
        mergeLineEntry({
          issue: 'AA-1',
          repository: 'alpha',
          pr: 10,
          place: 1,
          status: 'merging',
        }),
      ],
    }),
    [
      questionRow({
        number: 12,
        issue: 'AA-1',
        title: 'Newest line title',
        text: 'Newest line question?',
        since: null,
      }),
      questionRow({
        number: 10,
        issue: 'AA-1',
        title: 'Oldest line title',
        text: 'Oldest line question?',
        since: '2026-02-01T09:00:00Z',
      }),
      questionRow({
        number: 11,
        issue: 'AA-1',
        title: 'Middle line title',
        text: 'Middle line question?',
        since: '2026-02-01T10:00:00Z',
      }),
    ],
  )
  const expected = [
    { title: 'Oldest line title', text: 'Oldest line question?', waiting: 'waiting 3 h' },
    { title: 'Middle line title', text: 'Middle line question?', waiting: 'waiting 2 h' },
    { title: 'Newest line title', text: 'Newest line question?', waiting: 'Waiting time unknown' },
  ]

  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.groups.some((group) => group.key === 'needs-you'), false)
  const merging = model.columns.find((column) => column.key === 'merging')
  assert.equal(merging.tickets.length, 1)
  assert.equal(merging.tickets[0].selectable, false)
  assert.equal(merging.tickets[0].questions.length, 3)

  const list = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const lineCard = mergeLineCards(mergeLineSection(list.dom.content)).find(
    (card) => card.getAttribute('data-ticket-key') === 'AA-1',
  )
  assert.ok(lineCard)
  assertFullQuestionRows(lineCard, expected)
  assert.equal(elements(lineCard).some((node) => hasClass(node, 'question-more')), false)

  const boardPanel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  resizePanelWidth(boardPanel, 700)
  const boardMerging = boardColumns(boardPanel.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  assert.ok(boardMerging)
  const boardCard = cardByKey(boardMerging, 'AA-1')
  assert.ok(boardCard)
  assertFullQuestionRows(boardCard, expected)
  assert.equal(elements(boardCard).some((node) => hasClass(node, 'question-more')), false)

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const wideMerging = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'merging',
  )
  assert.ok(wideMerging)
  const wideCard = cardByKey(wideMerging, 'AA-1')
  assert.ok(wideCard)
  assertFullQuestionRows(wideCard, expected)
  assert.equal(elements(wideCard).some((node) => hasClass(node, 'question-more')), false)
})

test('an unselectable finished ticket question card shows every question row in the list, board and wide tab', async () => {
  const snapshot = finishedQuestionSnapshot({}, [
    questionRow({
      number: 22,
      issue: 'AA-1',
      title: 'Newest finished title',
      text: 'Newest finished question?',
      since: null,
    }),
    questionRow({
      number: 20,
      issue: 'AA-1',
      title: 'Oldest finished title',
      text: 'Oldest finished question?',
      since: '2026-02-01T09:00:00Z',
    }),
    questionRow({
      number: 21,
      issue: 'AA-1',
      title: 'Middle finished title',
      text: 'Middle finished question?',
      since: '2026-02-01T10:00:00Z',
    }),
  ])
  const expected = [
    { title: 'Oldest finished title', text: 'Oldest finished question?', waiting: 'waiting 3 h' },
    { title: 'Middle finished title', text: 'Middle finished question?', waiting: 'waiting 2 h' },
    { title: 'Newest finished title', text: 'Newest finished question?', waiting: 'Waiting time unknown' },
  ]

  const list = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  const needsSection = elements(list.dom.content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'group-needs-you'),
  )
  assert.ok(needsSection)
  const listQuestionCards = cardsIn(needsSection).filter(
    (card) => card.getAttribute('data-ticket-key') === 'AA-1',
  )
  assert.equal(listQuestionCards.length, 1)
  assert.equal(
    elements(listQuestionCards[0]).some(
      (node) => node.tagName === 'BUTTON' && hasClass(node, 'title'),
    ),
    false,
  )
  assertFullQuestionRows(listQuestionCards[0], expected)
  assert.equal(elements(listQuestionCards[0]).some((node) => hasClass(node, 'question-more')), false)

  const boardPanel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  resizePanelWidth(boardPanel, 700)
  const boardNeeds = boardColumns(boardPanel.dom.content).find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.ok(boardNeeds)
  const boardCard = cardByKey(boardNeeds, 'AA-1')
  assert.ok(boardCard)
  assertFullQuestionRows(boardCard, expected)
  assert.equal(elements(boardCard).some((node) => hasClass(node, 'question-more')), false)

  const wide = await startPanel({ payload: okPayload(snapshot), surface: 'editor' })
  const wideNeeds = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.ok(wideNeeds)
  const wideCard = cardByKey(wideNeeds, 'AA-1')
  assert.ok(wideCard)
  assertFullQuestionRows(wideCard, expected)
  assert.equal(elements(wideCard).some((node) => hasClass(node, 'question-more')), false)
})

test('a single question row with askCount above one keeps and N more on an unselectable card', async () => {
  const snapshot = withOwnerQuestions(
    baseSnapshot({ claims: [] }),
    [
      questionRow({
        number: 30,
        issue: null,
        title: 'Several asks on one card',
        text: 'One card with several asks?',
        askCount: 3,
      }),
    ],
  )
  const expected = [
    {
      title: 'Several asks on one card',
      text: 'One card with several asks?',
      waiting: 'waiting 1 h',
    },
  ]
  for (const options of [
    { surface: 'panel' },
    { surface: 'panel', board: true },
    { surface: 'editor' },
  ]) {
    const panel = await startPanel({ payload: okPayload(snapshot), surface: options.surface })
    if (options.board) resizePanelWidth(panel, 700)
    const card = cardsIn(panel.dom.content).find((item) =>
      questionRowsInCard(item).length > 0,
    )
    assert.ok(card, JSON.stringify(options))
    assertFullQuestionRows(card, expected)
    const more = elements(card).find((node) => hasClass(node, 'question-more'))
    assert.ok(more, JSON.stringify(options))
    assert.equal(more.textContent, 'and 2 more')
  }
})

test('the Needs you note, status bar number and visible cards agree for a finished ticket and one question', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = finishedQuestionSnapshot()
  const model = viewModel.buildViewModel(snapshot, '')
  assert.equal(model.ownerNeedsCount, 1)
  const statusText = statusBarItemFor(okPayload(snapshot), now).text
  assert.equal(statusText, 'Factory 2/4, 1 needs you')
  const statusMatch = statusText.match(/(\d+) needs you/)
  assert.ok(statusMatch)

  const list = await startPanel({ payload: okPayload(snapshot), now, surface: 'panel' })
  const listNote = elements(list.dom.content).find((node) => hasClass(node, 'owner-needs-count'))
  assert.ok(listNote)
  assert.equal(listNote.textContent, '1 ticket or question needs you')
  assert.match(listNote.textContent, new RegExp(`^${Number(statusMatch[1])} ticket or question needs you$`))
  const listNeeds = elements(list.dom.content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'group-needs-you'),
  )
  assert.ok(listNeeds)
  assert.equal(cardsIn(listNeeds).length, 1)
  assert.match(listNeeds.textContent, /Still needed\?/)
  const listBadge = elements(listNeeds).find((node) => hasClass(node, 'count-badge'))
  assert.equal(listBadge.textContent, '1')

  const boardPanel = await startPanel({ payload: okPayload(snapshot), now, surface: 'panel' })
  resizePanelWidth(boardPanel, 700)
  const boardNeeds = boardColumns(boardPanel.dom.content).find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.ok(boardNeeds)
  assert.equal(cardsIn(boardNeeds).length, 1)
  assert.match(boardNeeds.textContent, /Still needed\?/)
  const boardNote = elements(boardPanel.dom.content).find((node) =>
    hasClass(node, 'owner-needs-count'),
  )
  assert.ok(boardNote)
  assert.equal(boardNote.textContent, '1 ticket or question needs you')
  assert.equal(Number(statusMatch[1]), cardsIn(boardNeeds).length)

  const wide = await startPanel({ payload: okPayload(snapshot), now, surface: 'editor' })
  const wideNeeds = boardColumns(wide.dom.content).find(
    (column) => column.getAttribute('data-column') === 'needs-you',
  )
  assert.ok(wideNeeds)
  assert.equal(cardsIn(wideNeeds).length, 1)
  assert.match(wideNeeds.textContent, /Still needed\?/)
  const wideNote = elements(wide.dom.content).find((node) => hasClass(node, 'owner-needs-count'))
  assert.equal(wideNote.textContent, '1 ticket or question needs you')
  assert.equal(Number(statusMatch[1]), cardsIn(wideNeeds).length)
})

test('table: every question is shown once and can be opened for every claim, queue, merge line, count and filter combination', async () => {
  for (const claimState of ['active', 'finished', 'missing']) {
    for (const hasQueue of [false, true]) {
      for (const hasMerge of [false, true]) {
        for (const questionCount of [1, 2]) {
          for (const filter of ['', 'alpha']) {
            const label = `claim=${claimState} queue=${hasQueue} merge=${hasMerge} questions=${questionCount} filter=${filter || 'none'}`
            const claims =
              claimState === 'missing'
                ? []
                : [
                    claim({
                      issue: 'AA-1',
                      title: 'Table invented ticket',
                      stage: claimState === 'finished' ? 'done' : 'dev',
                      status: claimState === 'finished' ? 'done' : 'working',
                      needsOwner: false,
                      repository: 'alpha',
                      issueUrl: 'https://linear.app/example/issue/AA-1',
                      pr: {
                        number: 42,
                        url: 'https://github.com/example-org/alpha/pull/42',
                        state: claimState === 'finished' ? 'merged' : 'open',
                        checks: 'passing',
                      },
                    }),
                  ]
            const ownerQueue = hasQueue
              ? [
                  {
                    type: 'decision',
                    issue: 'AA-1',
                    title: 'Table queued ticket',
                    since: '2026-02-01T11:00:00Z',
                    url: null,
                  },
                ]
              : []
            const mergeLine = hasMerge
              ? [
                  mergeLineEntry({
                    issue: 'AA-1',
                    repository: 'alpha',
                    pr: 42,
                    place: 1,
                    status: 'merging',
                  }),
                ]
              : []
            const questions = Array.from({ length: questionCount }, (_, index) =>
              questionRow({
                number: 100 + index,
                issue: 'AA-1',
                title: 'Table question title ' + (index + 1),
                text: 'Table question ' + (index + 1) + '?',
                since:
                  index === 0 ? '2026-02-01T11:00:00Z' : '2026-02-01T11:30:00Z',
              }),
            )
            const snapshot = withOwnerQuestions(
              baseSnapshot({ claims, ownerQueue, mergeLine }),
              questions,
            )
            const model = viewModel.buildViewModel(snapshot, filter)
            const hidden = filter !== '' && claimState === 'missing' && !hasMerge
            const expectedNumbers = questions.map((item) => item.number).sort((a, b) => a - b)
            assert.equal(model.ownerNeedsCount, 1, label)
            assert.equal(model.questionsHidden, hidden ? questionCount : 0, label)
            const groupNumbers = model.groups.flatMap((group) =>
              group.tickets.flatMap((ticket) => (ticket.questions || []).map((item) => item.number)),
            )
            const columnNumbers = model.columns.flatMap((column) =>
              column.tickets.flatMap((ticket) => (ticket.questions || []).map((item) => item.number)),
            )
            const groupQuestionCards = model.groups.flatMap((group) =>
              group.tickets.filter((ticket) => ticket.questionCount > 0),
            )
            const columnQuestionCards = model.columns.flatMap((column) =>
              column.tickets.filter((ticket) => ticket.questionCount > 0),
            )
            if (hidden) {
              assert.deepEqual(groupNumbers, [], label)
              assert.deepEqual(columnNumbers, [], label)
            } else {
              assert.equal(columnQuestionCards.length, 1, label)
              assert.deepEqual(columnNumbers.slice().sort((a, b) => a - b), expectedNumbers, label)
              if (groupQuestionCards.length === 0) {
                assert.equal(
                  claimState === 'missing' && !hasQueue && hasMerge,
                  true,
                  `${label} only a claimless line entry holds the question without a group card`,
                )
              } else {
                assert.equal(groupQuestionCards.length, 1, label)
                assert.deepEqual(groupNumbers.slice().sort((a, b) => a - b), expectedNumbers, label)
              }
            }

            for (const surface of [
              { name: 'list', options: { surface: 'panel' } },
              { name: 'board', options: { surface: 'panel' }, board: true },
              { name: 'wide', options: { surface: 'editor' } },
            ]) {
              const panel = await startPanel({
                payload: okPayload(snapshot),
                ...surface.options,
              })
              if (surface.board) resizePanelWidth(panel, 700)
              if (filter !== '') {
                panel.dom.select.value = filter
                panel.dom.select.dispatchEvent('change')
                await flush()
              }
              const content = panel.dom.content
              const surfaceLabel = `${label} ${surface.name}`
              if (hidden) {
                for (const item of questions) {
                  assert.equal(
                    content.textContent.split(item.text).length - 1,
                    0,
                    `${surfaceLabel} hides ${item.text}`,
                  )
                }
                const hiddenNote = elements(content).find((node) =>
                  hasClass(node, 'questions-hidden-note'),
                )
                assert.ok(hiddenNote, surfaceLabel)
                assert.equal(
                  hiddenNote.textContent,
                  questionCount +
                    (questionCount === 1
                      ? ' question is hidden by the project filter.'
                      : ' questions are hidden by the project filter.'),
                  surfaceLabel,
                )
                const countNote = elements(content).find((node) =>
                  hasClass(node, 'owner-needs-count'),
                )
                assert.ok(countNote, surfaceLabel)
                assert.equal(countNote.textContent, '1 ticket or question needs you', surfaceLabel)
                continue
              }
              const initialCounts = questions.map(
                (item) => content.textContent.split(item.text).length - 1,
              )
              if (!initialCounts.every((value) => value === 1)) {
                assert.equal(initialCounts[0], 1, surfaceLabel)
                for (let index = 1; index < questionCount; index += 1) {
                  assert.equal(initialCounts[index], 0, surfaceLabel)
                }
                const more = elements(content).find((node) => hasClass(node, 'question-more'))
                assert.ok(more, surfaceLabel)
                assert.equal(more.textContent, 'and ' + (questionCount - 1) + ' more', surfaceLabel)
                const card = elements(content)
                  .filter((node) => hasClass(node, 'card'))
                  .find((item) =>
                    elements(item).some((node) => hasClass(node, 'question-open')),
                  )
                assert.ok(card, surfaceLabel)
                const titleButton = elements(card).find(
                  (node) => node.tagName === 'BUTTON' && hasClass(node, 'title'),
                )
                assert.ok(titleButton, surfaceLabel)
                titleButton.click()
                await flush()
                assert.ok(detailsIn(content), surfaceLabel)
              }
              for (const item of questions) {
                assert.equal(
                  liveText(content).split(item.text).length - 1,
                  1,
                  `${surfaceLabel} shows ${item.text} once`,
                )
                const row = elements(content).find(
                  (node) =>
                    hasClass(node, 'question-entry') &&
                    node.textContent.includes(item.text) &&
                    !isInertNode(node),
                )
                assert.ok(row, `${surfaceLabel} row ${item.number}`)
                const button = elements(row).find((node) => hasClass(node, 'question-open'))
                assert.ok(button, `${surfaceLabel} button ${item.number}`)
                assert.equal(button.textContent, 'Open the card in Orca', surfaceLabel)
                const before = panel.cardOpenRequests.length
                button.click()
                await flush()
                await flush()
                assert.equal(panel.cardOpenRequests.length, before + 1, surfaceLabel)
                assert.deepEqual(
                  panel.cardOpenRequests[panel.cardOpenRequests.length - 1].args,
                  { botId: 'factory-lead', number: item.number },
                  surfaceLabel,
                )
                assert.equal(
                  (liveText(content).match(/Orca was asked to open the card/g) || []).length,
                  before + 1,
                  surfaceLabel,
                )
              }
            }
          }
        }
      }
    }
  }
})

function approveSnapshot(overrides = {}) {
  return baseSnapshot({
    features: ['ticket-detail', 'ticket-detail-remote', 'owner-approve'],
    actions: { approve: true },
    claims: [
      claim({
        issue: 'AA-1',
        title: 'An invented ticket',
        repository: 'alpha',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        ownerAction: 'Approve the merge',
        review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
        pr: {
          number: 42,
          url: 'https://github.com/example-org/alpha/pull/42',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
    ...overrides,
  })
}

function approveRemoteAnswer(issue, remoteOverrides = {}, answerOverrides = {}) {
  const approval =
    Object.prototype.hasOwnProperty.call(answerOverrides, 'approval')
      ? answerOverrides.approval
      : Object.prototype.hasOwnProperty.call(remoteOverrides, 'approval')
        ? remoteOverrides.approval
        : { ready: true, reason: null, headMatches: true }
  const remote = sampleRemoteData({ ...remoteOverrides, approval })
  const pullRequest =
    Object.prototype.hasOwnProperty.call(answerOverrides, 'pullRequest')
      ? answerOverrides.pullRequest
      : remote.pullRequest
  return {
    state: 'ok',
    issue,
    remote,
    forgeOk: true,
    ...answerOverrides,
    approval,
    pullRequest,
  }
}

function approveSectionIn(content) {
  return elements(content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'approve'),
  )
}

function approveButtonIn(content) {
  const section = approveSectionIn(content)
  if (!section) return null
  return elements(section).find((node) => hasClass(node, 'approve-button')) || null
}

function approveReasonIn(content) {
  const section = approveSectionIn(content)
  if (!section) return null
  return elements(section).find((node) => hasClass(node, 'approve-reason')) || null
}

function approveMessageIn(content) {
  const section = approveSectionIn(content)
  if (!section) return null
  return elements(section).find((node) => hasClass(node, 'approve-message')) || null
}

function approveConfirmIn(content) {
  const section = approveSectionIn(content)
  if (!section) return null
  return elements(section).find((node) => hasClass(node, 'approve-confirm')) || null
}

function approveConfirmButtonIn(content) {
  const confirm = approveConfirmIn(content)
  if (!confirm) return null
  return elements(confirm).find((node) => hasClass(node, 'approve-confirm-button')) || null
}

function approveCancelButtonIn(content) {
  const confirm = approveConfirmIn(content)
  if (!confirm) return null
  return elements(confirm).find((node) => hasClass(node, 'approve-cancel')) || null
}

function approveReadAgainIn(content) {
  const section = approveSectionIn(content)
  if (!section) return null
  return elements(section).find((node) => hasClass(node, 'approve-read-again')) || null
}

function focusNodeIn(root, focusId) {
  return elements(root).find((node) => node.getAttribute('data-focus-id') === focusId) || null
}

function approveSendingIn(content) {
  const section = approveSectionIn(content)
  if (!section) return null
  return elements(section).find((node) => hasClass(node, 'approve-sending')) || null
}

async function openApproveDetails(options = {}) {
  const snapshot = options.snapshot || approveSnapshot()
  const panelOptions = {
    payload: okPayload(snapshot),
    surface: options.surface || 'panel',
    reviewRead: options.reviewRead || sampleReviewAnswer('AA-1'),
    reviewRemoteRead: options.reviewRemoteRead || approveRemoteAnswer('AA-1'),
    approveRun: options.approveRun,
  }
  if (typeof options.appendScript === 'string') panelOptions.appendScript = options.appendScript
  if (typeof options.now === 'number' || typeof options.now === 'function') {
    panelOptions.now = options.now
  }
  const panel = await startPanel(panelOptions)
  if (options.board) resizePanelWidth(panel, options.width || 700)
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  return panel
}

test('approve pure helpers map every fixed reason and result word without command text', () => {
  assert.equal(approveKit.approveReasonText('checks are failing'), 'Checks are failing')
  assert.equal(
    approveKit.approveReasonText('the head moved after the approval baseline'),
    'This change was updated. Look at it again before you approve.',
  )
  assert.equal(
    approveKit.approveReasonText('the forge read could not be completed'),
    'The pull request could not be read. Read the details again.',
  )
  assert.equal(
    approveKit.approveReasonText('the pull request merge state is unknown'),
    'The pull request state is still being worked out. Read the details again.',
  )
  assert.equal(approveKit.approveReasonText('already approved'), 'Already approved')
  assert.equal(approveKit.approveReasonText('<b>hostile reason</b>'), 'This ticket is not ready to approve')
  assert.equal(approveKit.approveReasonText(null), 'This ticket is not ready to approve')
  assert.equal(
    approveKit.approveResultMessage('approved', null),
    'Approved. The factory merges it when its checks pass',
  )
  assert.equal(approveKit.approveResultMessage('already-approved', null), 'Already approved')
  assert.equal(
    approveKit.approveResultMessage('label-left-behind', null),
    'The approval could not be taken back. The label must be removed on the pull request by hand.',
  )
  assert.equal(
    approveKit.approveResultMessage('unclear', null),
    'No clear answer. Check the pull request before you try again',
  )
  assert.equal(
    approveKit.approveResultMessage('stale', null),
    'The details need to be read again. Look at them before you approve.',
  )
  assert.doesNotMatch(
    approveKit.approveResultMessage('stale', null),
    /more than 10 minutes/,
  )
  assert.equal(
    approveKit.approveResultMessage('unclear', null).includes('<b>command'),
    false,
  )
  assert.equal(approveKit.approveResultMessage('not-ready', { reason: 'Checks are failing' }), 'Checks are failing')
  assert.equal(approveKit.approveResultMessage('no-claim', null), 'No active work found for this ticket')
  const availability = approveKit.approveAvailability({
    featuresOk: true,
    switchOn: true,
    staleSnapshot: false,
    localStatus: 'ok',
    remoteStatus: 'ok',
    localFresh: true,
    remoteFresh: true,
    approval: { ready: true, reason: null, headMatches: true },
    headSha: '0123456789abcdef0123456789abcdef01234567',
    pullRequestNumber: 42,
    repository: 'alpha',
    fromOwnerQueue: false,
  })
  assert.equal(availability.available, true)
  assert.equal(availability.headSha, '0123456789abcdef0123456789abcdef01234567')
  assert.equal(
    approveKit.approveAvailability({
      featuresOk: true,
      switchOn: true,
      localStatus: 'ok',
      remoteStatus: 'ok',
      localFresh: true,
      remoteFresh: true,
      approval: { ready: null, reason: 'the forge read could not be completed', headMatches: null },
      headSha: '0123456789abcdef0123456789abcdef01234567',
      pullRequestNumber: 42,
      repository: 'alpha',
    }).available,
    false,
  )
  assert.equal(
    approveKit.approveAvailability({
      featuresOk: true,
      switchOn: true,
      localStatus: 'ok',
      remoteStatus: 'ok',
      localFresh: true,
      remoteFresh: true,
      approval: { ready: true, reason: null, headMatches: null },
      headSha: '0123456789abcdef0123456789abcdef01234567',
      pullRequestNumber: 42,
      repository: 'alpha',
    }).available,
    false,
  )
  const facts = approveKit.approveConfirmFacts(
    { key: 'AA-1', title: 'An invented ticket', repository: 'alpha' },
    { state: 'ok', review: sampleReviewData() },
    { state: 'ok', remote: sampleRemoteData(), pullRequest: sampleRemoteData().pullRequest },
  )
  const text = facts.map((item) => item.label + ': ' + item.value).join(' | ')
  assert.match(text, /Repository: alpha/)
  assert.match(text, /Ticket: AA-1, An invented ticket/)
  assert.match(text, /Pull request: #42/)
  assert.match(text, /Commit: 0123456789ab/)
  assert.match(text, /Open findings: 1/)
  assert.match(text, /Open comments: 1/)
  assert.match(text, /Size: 3 files changed, 42 lines added, 7 lines removed/)
  const unreadable = approveKit.approveConfirmFacts(
    { key: 'AA-1', title: null, repository: 'alpha' },
    { state: 'ok', review: null },
    { state: 'read-failed', remote: null },
  )
  const unreadableText = unreadable.map((item) => item.value).join(' | ')
  assert.match(unreadableText, /could not read/)
})

test('the Approve button appears only when the ticket is ready, fresh and switched on', async () => {
  const on = await openApproveDetails()
  assert.ok(approveSectionIn(on.dom.content))
  const approveButton = approveButtonIn(on.dom.content)
  assert.ok(approveButton)
  assert.equal(approveButton.textContent, 'Approve')
  assert.equal(approveButton.hidden, false)
  assert.equal(approveReasonIn(on.dom.content), null)
  assert.equal(
    elements(on.dom.content).findIndex((node) => hasClass(node, 'review')) <
      elements(on.dom.content).findIndex((node) => hasClass(node, 'approve')),
    true,
  )

  const cases = [
    [
      { snapshot: approveSnapshot({ features: ['ticket-detail', 'ticket-detail-remote'] }) },
      'Update the factory to use this',
      false,
    ],
    [
      { snapshot: approveSnapshot({ actions: { approve: false } }) },
      'Approving from the dashboard is off',
      false,
    ],
    [
      { snapshot: approveSnapshot({ actions: undefined }) },
      'Approving from the dashboard is off',
      false,
    ],
    [
      {
        snapshot: approveSnapshot({ generatedAt: '2026-02-01T11:40:00Z' }),
        now: Date.parse('2026-02-01T12:00:00Z'),
      },
      'This data is more than 10 minutes old. Read the details again.',
      true,
    ],
    [
      {
        reviewRemoteRead: approveRemoteAnswer('AA-1', {
          approval: { ready: false, reason: 'checks are failing', headMatches: true },
        }),
      },
      'Checks are failing',
      true,
    ],
    [
      {
        reviewRemoteRead: approveRemoteAnswer('AA-1', {
          approval: { ready: false, reason: 'the head moved after the approval baseline', headMatches: true },
        }),
      },
      'This change was updated. Look at it again before you approve.',
      true,
    ],
    [
      {
        reviewRemoteRead: approveRemoteAnswer('AA-1', {
          approval: { ready: false, reason: 'review threads are unresolved', headMatches: true },
        }),
      },
      'There are open comments on the pull request',
      true,
    ],
    [
      {
        reviewRemoteRead: approveRemoteAnswer('AA-1', {
          approval: { ready: null, reason: 'the forge read could not be completed', headMatches: null },
        }),
      },
      'The pull request could not be read. Read the details again.',
      true,
    ],
    [
      {
        reviewRemoteRead: approveRemoteAnswer('AA-1', {
          approval: { ready: null, reason: 'the pull request merge state is unknown', headMatches: null },
        }),
      },
      'The pull request state is still being worked out. Read the details again.',
      true,
    ],
    [
      {
        reviewRemoteRead: approveRemoteAnswer('AA-1', {
          approval: { ready: false, reason: '<b>unknown reason</b>', headMatches: true },
        }),
      },
      'This ticket is not ready to approve',
      false,
    ],
    [
      {
        reviewRemoteRead: approveRemoteAnswer('AA-1', {
          approval: { ready: true, reason: null, headMatches: false },
        }),
      },
      'This ticket is not ready to approve',
      true,
    ],
    [
      { reviewRemoteRead: approveRemoteAnswer('AA-1', { approval: { ready: false, reason: 'already approved', headMatches: true } }) },
      'Already approved',
      false,
    ],
  ]
  for (const [options, expectedReason, hasReadAgain] of cases) {
    const panel = await openApproveDetails({
      snapshot: options.snapshot,
      reviewRemoteRead: options.reviewRemoteRead,
      now: options.now,
    })
    assert.equal(approveButtonIn(panel.dom.content), null, expectedReason)
    const reasonNode = approveReasonIn(panel.dom.content)
    assert.ok(reasonNode, expectedReason)
    assert.equal(reasonNode.textContent, expectedReason)
    const readAgain = approveReadAgainIn(panel.dom.content)
    if (hasReadAgain) assert.ok(readAgain, `${expectedReason} has Read again`)
    else assert.equal(readAgain, null, `${expectedReason} has no Read again`)
    assert.equal(panel.approveRequests.length, 0)
  }
})

test('Read again reloads both detail reads after stale detail data and never starts an approval', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = approveSnapshot()
  const panel = await openApproveDetails({ snapshot, now: () => nowValue })
  assert.ok(approveButtonIn(panel.dom.content))
  nowValue += 11 * 60 * 1000
  const refreshed = approveSnapshot({ generatedAt: '2026-02-01T12:11:00Z' })
  panel.handlers['status.changed'](okPayload(refreshed))
  await flush(3)
  assert.equal(
    approveReasonIn(panel.dom.content).textContent,
    'This data is more than 10 minutes old. Read the details again.',
  )
  assert.ok(approveReadAgainIn(panel.dom.content))
  assert.equal(approveButtonIn(panel.dom.content), null)
  const localBefore = panel.reviewRequests.length
  const remoteBefore = panel.reviewRemoteRequests.length
  approveReadAgainIn(panel.dom.content).click()
  await flush(3)
  assert.equal(panel.reviewRequests.length, localBefore + 1)
  assert.equal(panel.reviewRemoteRequests.length, remoteBefore + 1)
  assert.equal(panel.approveRequests.length, 0)
  assert.ok(approveButtonIn(panel.dom.content))
})

test('the confirmation has the facts, Cancel before Confirm, a separate container, focus on the heading and a one second delay', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const panel = await openApproveDetails({
    now: () => nowValue,
    approveRun: () => pending.promise,
  })
  const approveButton = approveButtonIn(panel.dom.content)
  approveButton.click()
  await flush()
  const section = approveSectionIn(panel.dom.content)
  const actions = elements(section).find((node) => hasClass(node, 'approve-actions'))
  const confirm = approveConfirmIn(panel.dom.content)
  assert.ok(actions)
  assert.ok(confirm)
  assert.notEqual(confirm.parentNode, actions)
  assert.equal(actions.childNodes.includes(confirm), false)
  assert.equal(approveButtonIn(panel.dom.content).hidden, true)
  assert.equal(approveButtonIn(panel.dom.content).getAttribute('data-focus-id'), 'approve|AA-1')

  const heading = elements(confirm).find((node) => hasClass(node, 'approve-confirm-title'))
  assert.ok(heading)
  assert.equal(heading.textContent, 'Are you sure?')
  assert.equal(heading.getAttribute('tabindex'), '-1')
  assert.equal(panel.dom.document.activeElement, heading)
  assert.equal(heading._focusOptions, null)
  const confirmChildren = confirm.children
  assert.equal(confirmChildren[0], heading)
  const factsList = elements(confirm).find((node) => hasClass(node, 'approve-confirm-facts'))
  assert.ok(factsList)
  assert.equal(confirmChildren[1], factsList)
  const cancel = approveCancelButtonIn(panel.dom.content)
  const confirmButton = approveConfirmButtonIn(panel.dom.content)
  assert.equal(cancel.textContent, 'Cancel')
  assert.equal(confirmButton.textContent, 'Confirm')
  assert.equal(confirmChildren.indexOf(cancel) < confirmChildren.indexOf(confirmButton), true)
  const factsText = confirm.textContent
  assert.match(factsText, /Repository: alpha/)
  assert.match(factsText, /Ticket: AA-1, An invented ticket/)
  assert.match(factsText, /Pull request: #42/)
  assert.match(factsText, /Commit: 0123456789ab/)
  assert.match(factsText, /Open findings: 1/)
  assert.match(factsText, /Open comments: 1/)
  assert.match(factsText, /Size: 3 files changed, 42 lines added, 7 lines removed/)
  assert.equal(factsText.includes('checks are failing'), false)

  assert.equal(confirmButton.disabled, true)
  confirmButton.click()
  await flush(3)
  assert.equal(panel.approveRequests.length, 0, 'a forced early click sends nothing')

  confirm.dispatchEvent('keydown', { type: 'keydown', key: 'Escape', preventDefault() {} })
  await flush()
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.equal(panel.dom.document.activeElement, approveButtonIn(panel.dom.content))
  assert.equal(approveButtonIn(panel.dom.content).hidden, false)

  approveButtonIn(panel.dom.content).click()
  await flush()
  assert.equal(approveConfirmButtonIn(panel.dom.content).disabled, true)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  assert.equal(approveConfirmButtonIn(panel.dom.content).disabled, false)

  const repeatEvent = {
    type: 'click',
    repeat: true,
    target: null,
    currentTarget: null,
    preventDefault() {},
    stopPropagation() {},
  }
  const liveConfirm = approveConfirmButtonIn(panel.dom.content)
  repeatEvent.target = liveConfirm
  repeatEvent.currentTarget = liveConfirm
  liveConfirm.dispatchEvent('click', repeatEvent)
  await flush(3)
  assert.equal(panel.approveRequests.length, 0, 'a repeated key event sends nothing')

  liveConfirm.click()
  liveConfirm.click()
  await flush(3)
  assert.equal(panel.approveRequests.length, 1, 'a double click starts one request')
  const request = panel.approveRequests[0]
  assert.equal(request.method, 'approve.run')
  assert.deepEqual(request.args, {
    issue: 'AA-1',
    head: '0123456789abcdef0123456789abcdef01234567',
  })
  assert.equal(request.options.timeoutMs, 180000)
  assert.equal(Object.keys(request.args).sort().join(','), 'head,issue')

  pending.resolve({ state: 'approved', issue: 'AA-1' })
  await flush(3)
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.equal(
    approveMessageIn(panel.dom.content).textContent,
    'Approved. The factory merges it when its checks pass',
  )
})

test('Cancel closes the confirmation, returns focus to Approve, and closing or reopening details sends nothing', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openApproveDetails({ now: () => nowValue })
  assert.ok(approveButtonIn(panel.dom.content))
  approveButtonIn(panel.dom.content).click()
  await flush()
  assert.ok(approveConfirmIn(panel.dom.content))
  approveCancelButtonIn(panel.dom.content).click()
  await flush()
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.equal(panel.dom.document.activeElement, approveButtonIn(panel.dom.content))

  approveButtonIn(panel.dom.content).click()
  await flush()
  assert.ok(approveConfirmIn(panel.dom.content))
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  assert.equal(panel.approveRequests.length, 0)
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.equal(approveButtonIn(panel.dom.content).hidden, false)
  assert.equal(panel.approveRequests.length, 0, 'reopening details sends no approval')
})

test('each approval answer shows its fixed message, re-reads only the named answers and never shows command text', async () => {
  const fixed = [
    ['approved', 'Approved. The factory merges it when its checks pass', true],
    ['already-approved', 'Already approved', true],
    ['claim-busy', 'The factory is working on this ticket. Try again in a moment', false],
    ['changed', 'This change was updated. Look at it again before you approve.', true],
    [
      'label-left-behind',
      'The approval could not be taken back. The label must be removed on the pull request by hand.',
      false,
    ],
    ['switch-off', 'Approving from the dashboard is off', false],
    ['unsupported', 'Update the factory to use this', false],
    ['bot-merge-off', 'This repository is merged by hand, so approving here does nothing', false],
    ['wrong-stage', 'The factory is not waiting for your approval yet', false],
    [
      'wrong-pull-request',
      'The factory has another pull request for this ticket. Read the details again.',
      true,
    ],
    ['pull-request-merged', 'The pull request is already merged', false],
    ['pull-request-closed', 'The pull request is closed', false],
    ['busy', 'An approval is already running. Wait for it to finish', false],
    ['not-ready', 'This ticket is not ready to approve', true],
    ['head-mismatch', 'This change was updated. Look at it again before you approve.', true],
    ['stale', 'The details need to be read again. Look at them before you approve.', true],
    ['no-claim', 'No active work found for this ticket', false],
    ['ambiguous', 'This ticket is not ready to approve', false],
    ['unclear', 'No clear answer. Check the pull request before you try again', true],
    ['anything-else', 'No clear answer. Check the pull request before you try again', true],
  ]
  for (const [word, expected, rereads] of fixed) {
    let nowValue = Date.parse('2026-02-01T12:00:00Z')
    const panel = await openApproveDetails({
      now: () => nowValue,
      approveRun: (args) => ({
        state: word,
        issue: args.issue,
        message: '<b>command message</b>',
      }),
    })
    const localBefore = panel.reviewRequests.length
    const remoteBefore = panel.reviewRemoteRequests.length
    approveButtonIn(panel.dom.content).click()
    await flush()
    nowValue += 1000
    approveConfirmButtonIn(panel.dom.content).click()
    await flush(4)
    assert.equal(panel.approveRequests.length, 1, `${word} one request`)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${word} confirmation closed`)
    const message = approveMessageIn(panel.dom.content)
    assert.ok(message, `${word} message shown`)
    assert.equal(message.textContent, expected, `${word} message`)
    assert.equal(approveSectionIn(panel.dom.content).textContent.includes('command message'), false)
    assert.equal(approveSectionIn(panel.dom.content).textContent.includes('<b>'), false)
    if (rereads) {
      assert.equal(panel.reviewRequests.length, localBefore + 1, `${word} local reread`)
      assert.equal(panel.reviewRemoteRequests.length, remoteBefore + 1, `${word} remote reread`)
    } else {
      assert.equal(panel.reviewRequests.length, localBefore, `${word} no local reread`)
      assert.equal(panel.reviewRemoteRequests.length, remoteBefore, `${word} no remote reread`)
    }
    if (word === 'label-left-behind') {
      const snapshot = approveSnapshot()
      panel.handlers['status.changed'](okPayload(snapshot))
      await flush(3)
      assert.equal(
        approveMessageIn(panel.dom.content).textContent,
        'The approval could not be taken back. The label must be removed on the pull request by hand.',
      )
      const keptButton = approveButtonIn(panel.dom.content)
      assert.ok(keptButton)
      assert.equal(keptButton.hidden, false)
      buttonByText(panel.dom.content, 'Close').click()
      await flush()
      titleButtonIn(panel.dom.content, 'AA-1').click()
      await flush(3)
      assert.equal(
        approveMessageIn(panel.dom.content).textContent,
        'The approval could not be taken back. The label must be removed on the pull request by hand.',
      )
      const reopenedButton = approveButtonIn(panel.dom.content)
      assert.ok(reopenedButton)
      assert.equal(reopenedButton.hidden, false)
      assert.equal(panel.approveRequests.length, 1)
    }
  }
})

test('the confirmation shows unavailable values as could not read and hostile ticket text stays plain text', async () => {
  const hostile =
    '<b onclick=alert(1)>bold</b> <script>alert(1)<\/script> --head ffff --repo evil ; rm -rf /'
  const snapshot = approveSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: hostile,
        repository: 'alpha',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        ownerAction: 'Approve the merge',
        review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
        pr: {
          number: 42,
          url: 'https://github.com/example-org/alpha/pull/42',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
  })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openApproveDetails({
    snapshot,
    now: () => nowValue,
    reviewRead: sampleReviewAnswer('AA-1', {
      review: sampleReviewData({
        findings: [
          {
            id: 'F1',
            blocking: true,
            status: 'open',
            text: hostile,
            textShortened: false,
            answer: null,
            answerShortened: false,
            note: null,
            noteShortened: false,
            firstRound: 1,
            lastRound: 1,
          },
        ],
      }),
    }),
    reviewRemoteRead: approveRemoteAnswer(
      'AA-1',
      {
        threads: [
          {
            author: '<u onclick=alert(1)>author</u>',
            authorIsBot: false,
            path: 'src/<i>app</i>.js',
            line: 7,
            body: hostile,
            bodyShortened: false,
            replyCount: 0,
            repliesOk: true,
          },
        ],
        unresolvedThreads: 1,
        diff: { files: 3, additions: 42, deletions: 7 },
      },
    ),
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  const confirm = approveConfirmIn(panel.dom.content)
  const confirmText = confirm.textContent
  assert.ok(confirmText.includes(hostile))
  assert.match(confirmText, /Repository: alpha/)
  assert.match(confirmText, /Pull request: #42/)
  assert.match(confirmText, /Commit: 0123456789ab/)
  assert.match(confirmText, /Open findings: 1/)
  assert.match(confirmText, /Open comments: 1/)
  assert.match(confirmText, /Size: 3 files changed, 42 lines added, 7 lines removed/)
  for (const node of elements(confirm)) {
    assert.equal(['A', 'IMG', 'SCRIPT', 'IFRAME', 'LINK', 'B', 'I', 'U'].includes(node.tagName), false)
    for (const attr of ['href', 'src', 'onclick', 'onerror', 'onmouseover']) {
      assert.equal(node.hasAttribute(attr), false)
    }
  }
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush(3)
  assert.equal(panel.approveRequests.length, 1)
  assert.deepEqual(panel.approveRequests[0].args, {
    issue: 'AA-1',
    head: '0123456789abcdef0123456789abcdef01234567',
  })

  const unreadablePanel = await openApproveDetails({
    reviewRead: sampleReviewAnswer('AA-1', { review: null }),
    reviewRemoteRead: approveRemoteAnswer('AA-1', {
      threads: null,
      threadsOmitted: null,
      unresolvedThreads: null,
      diff: null,
    }),
  })
  approveButtonIn(unreadablePanel.dom.content).click()
  await flush()
  const unreadableText = approveConfirmIn(unreadablePanel.dom.content).textContent
  assert.match(unreadableText, /Open findings: could not read/)
  assert.match(unreadableText, /Open comments: could not read/)
  assert.match(unreadableText, /Size: could not read files changed, could not read lines added, could not read lines removed/)
})

test('the confirmation shows at least the kept open findings and comments when the shaped lists were cut', async () => {
  const openFindings = []
  for (let index = 0; index < 100; index += 1) {
    openFindings.push({
      id: `F${index}`,
      blocking: true,
      status: 'open',
      text: `Open finding ${index}`,
      textShortened: false,
      answer: null,
      answerShortened: false,
      note: null,
      noteShortened: false,
      firstRound: 1,
      lastRound: 1,
    })
  }
  const thread = sampleRemoteData().threads[0]
  const panel = await openApproveDetails({
    reviewRead: sampleReviewAnswer('AA-1', {
      review: sampleReviewData({ findings: openFindings, findingsOmitted: 1 }),
    }),
    reviewRemoteRead: approveRemoteAnswer('AA-1', {
      threads: [thread, thread],
      threadsOmitted: 1,
      unresolvedThreads: 3,
    }),
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  const confirmText = approveConfirmIn(panel.dom.content).textContent
  assert.match(confirmText, /Open findings: at least 100/)
  assert.doesNotMatch(confirmText, /Open findings: 100\b/)
  assert.match(confirmText, /Open comments: at least 2/)
  assert.doesNotMatch(confirmText, /Open comments: 2\b/)

  const facts = approveKit.approveConfirmFacts(
    { key: 'AA-1', title: 'An invented ticket', repository: 'alpha' },
    { state: 'ok', review: null },
    { state: 'ok', remote: null },
  )
  const factsText = facts.map((item) => item.label + ': ' + item.value).join(' | ')
  assert.match(factsText, /Open findings: could not read/)
  assert.match(factsText, /Open comments: could not read/)
})

test('Approve the merge is a keyboard reachable button on list, board and details that opens Review and approves nothing', async () => {
  const snapshot = approveSnapshot()
  const statusBefore = 'Live, updated just now'

  for (const surface of ['panel-list', 'panel-board', 'editor']) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      surface: surface === 'editor' ? 'editor' : 'panel',
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: approveRemoteAnswer('AA-1'),
    })
    if (surface === 'panel-board') resizePanelWidth(panel, 700)
    const card = cardByKey(panel.dom.content, 'AA-1')
    assert.ok(card)
    const word = elements(card).find(
      (node) => node.tagName === 'BUTTON' && node.textContent === 'Approve the merge',
    )
    assert.ok(word, `${surface} word is a button`)
    assert.equal(word.type, 'button')
    word.click()
    await flush(3)
    assert.ok(detailsIn(panel.dom.content), `${surface} opens details`)
    const heading = elements(panel.dom.content).find(
      (node) => node.getAttribute('data-focus-id') === 'review-heading|AA-1',
    )
    assert.ok(heading)
    assert.equal(heading.getAttribute('tabindex'), '-1')
    assert.equal(panel.dom.document.activeElement, heading)
    assert.equal(panel.approveRequests.length, 0)
    assert.equal(panel.dom.statusLine.textContent, statusBefore)
    assert.equal(panel.hostCalls.some((call) => call.name === 'statusBar.update' && /approve/i.test(JSON.stringify(call.args))), false)
  }

  const detailsPanel = await openApproveDetails()
  const ownerButtons = elements(detailsPanel.dom.content).filter(
    (node) =>
      node.tagName === 'BUTTON' &&
      node.textContent === 'Approve the merge' &&
      !isInertNode(node),
  )
  assert.equal(ownerButtons.length, 1)
  assert.equal(hasClass(ownerButtons[0], 'owner-action'), true)
  ownerButtons[0].click()
  const reviewHeading = elements(detailsPanel.dom.content).find(
    (node) => node.getAttribute('data-focus-id') === 'review-heading|AA-1',
  )
  assert.equal(detailsPanel.dom.document.activeElement, reviewHeading)
  assert.equal(detailsPanel.approveRequests.length, 0)

  const queuePanel = await startPanel({
    payload: okPayload(
      baseSnapshot({
        features: ['ticket-detail', 'ticket-detail-remote', 'owner-approve'],
        actions: { approve: true },
        claims: [],
        ownerQueue: [
          {
            type: 'approve-merge',
            issue: 'QQ-7',
            title: 'An owner queue entry',
            since: '2026-02-01T11:00:00Z',
            url: null,
          },
        ],
      }),
    ),
    surface: 'panel',
  })
  const queueCard = cardByKey(queuePanel.dom.content, 'QQ-7')
  assert.ok(queueCard)
  const queueWord = elements(queueCard).find(
    (node) => node.tagName === 'BUTTON' && node.textContent === 'Approve the merge',
  )
  assert.ok(queueWord)
  queueWord.click()
  await flush(3)
  assert.ok(detailsIn(queuePanel.dom.content))
  assert.equal(
    approveReasonIn(queuePanel.dom.content).textContent,
    'No active work found for this ticket',
  )
  const queueHeading = elements(queuePanel.dom.content).find(
    (node) => node.getAttribute('data-focus-id') === 'review-heading|QQ-7',
  )
  assert.equal(queuePanel.dom.document.activeElement, queueHeading)
  assert.equal(queuePanel.approveRequests.length, 0)
  assert.equal(queuePanel.dom.statusLine.textContent, 'Live, updated just now')
})

test('two pages that share one remembered read recover from stale and head-mismatch with both presses again', async () => {
  const HEAD_A = '0123456789abcdef0123456789abcdef01234567'
  const HEAD_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  const HEAD_C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const heads = { 'AA-1': HEAD_A, 'BB-2': HEAD_B }
  const prFor = { 'AA-1': 42, 'BB-2': 43 }
  let remembered = null
  function sharedLocalRead(args) {
    return sampleReviewAnswer(args.issue, { prNumber: prFor[args.issue] })
  }
  function sharedRemoteRead(args) {
    const issue = args.issue
    const head = heads[issue]
    remembered = { issue, head, ready: true }
    return approveRemoteAnswer(issue, {
      pullRequest: {
        number: prFor[issue],
        state: 'open',
        headSha: head,
        headShaShort: head.slice(0, 12),
      },
      approval: { ready: true, reason: null, headMatches: true },
    })
  }
  function sharedApprove(args) {
    if (!remembered || remembered.issue !== args.issue) {
      return { state: 'stale', issue: args.issue }
    }
    if (remembered.ready !== true) return { state: 'not-ready', issue: args.issue }
    if (remembered.head !== args.head) {
      return { state: 'head-mismatch', issue: args.issue }
    }
    return { state: 'approved', issue: args.issue }
  }
  const snapshot = approveSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'An invented ticket',
        repository: 'alpha',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        ownerAction: 'Approve the merge',
        review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
        pr: {
          number: 42,
          url: 'https://github.com/example-org/alpha/pull/42',
          state: 'open',
          checks: 'passing',
        },
      }),
      claim({
        issue: 'BB-2',
        title: 'Another invented ticket',
        repository: 'alpha',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        ownerAction: 'Approve the merge',
        review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
        pr: {
          number: 43,
          url: 'https://github.com/example-org/alpha/pull/43',
          state: 'open',
          checks: 'passing',
        },
      }),
    ],
  })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const sharedOptions = {
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sharedLocalRead,
    reviewRemoteRead: sharedRemoteRead,
    approveRun: sharedApprove,
    now: () => nowValue,
  }
  const sidePanel = await startPanel(sharedOptions)
  titleButtonIn(sidePanel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(remembered.issue, 'AA-1')
  const wideTab = await startPanel({ ...sharedOptions, surface: 'editor' })
  titleButtonIn(wideTab.dom.content, 'BB-2').click()
  await flush(3)
  assert.equal(remembered.issue, 'BB-2')

  const localBefore = sidePanel.reviewRequests.length
  const remoteBefore = sidePanel.reviewRemoteRequests.length
  approveButtonIn(sidePanel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(sidePanel.dom.content).click()
  await flush(4)
  assert.equal(sidePanel.approveRequests.length, 1)
  assert.equal(sidePanel.approveRequests[0].args.issue, 'AA-1')
  assert.equal(sidePanel.reviewRequests.length, localBefore + 1)
  assert.equal(sidePanel.reviewRemoteRequests.length, remoteBefore + 1)
  assert.equal(approveConfirmIn(sidePanel.dom.content), null)
  assert.equal(
    approveMessageIn(sidePanel.dom.content).textContent,
    'The details need to be read again. Look at them before you approve.',
  )
  assert.equal(
    approveMessageIn(sidePanel.dom.content).textContent.includes('more than 10 minutes'),
    false,
  )
  assert.ok(approveButtonIn(sidePanel.dom.content))
  assert.equal(remembered.issue, 'AA-1')

  approveButtonIn(sidePanel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(sidePanel.dom.content).click()
  await flush(4)
  assert.equal(sidePanel.approveRequests.length, 2)
  assert.deepEqual(sidePanel.approveRequests[1].args, { issue: 'AA-1', head: HEAD_A })
  assert.equal(
    approveMessageIn(sidePanel.dom.content).textContent,
    'Approved. The factory merges it when its checks pass',
  )

  heads['AA-1'] = HEAD_C
  buttonByText(wideTab.dom.content, 'Close').click()
  await flush()
  titleButtonIn(wideTab.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(remembered.issue, 'AA-1')
  assert.equal(remembered.head, HEAD_C)

  const localBeforeMismatch = sidePanel.reviewRequests.length
  const remoteBeforeMismatch = sidePanel.reviewRemoteRequests.length
  approveButtonIn(sidePanel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(sidePanel.dom.content).click()
  await flush(4)
  assert.equal(sidePanel.approveRequests.length, 3)
  assert.deepEqual(sidePanel.approveRequests[2].args, { issue: 'AA-1', head: HEAD_A })
  assert.equal(sidePanel.reviewRequests.length, localBeforeMismatch + 1)
  assert.equal(sidePanel.reviewRemoteRequests.length, remoteBeforeMismatch + 1)
  assert.equal(approveConfirmIn(sidePanel.dom.content), null)
  assert.equal(
    approveMessageIn(sidePanel.dom.content).textContent,
    'This change was updated. Look at it again before you approve.',
  )
  assert.ok(approveButtonIn(sidePanel.dom.content))

  approveButtonIn(sidePanel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(sidePanel.dom.content).click()
  await flush(4)
  assert.equal(sidePanel.approveRequests.length, 4)
  assert.deepEqual(sidePanel.approveRequests[3].args, { issue: 'AA-1', head: HEAD_C })
  assert.equal(
    approveMessageIn(sidePanel.dom.content).textContent,
    'Approved. The factory merges it when its checks pass',
  )
})

test('approve controls keep stable focus ids through status.changed, never jump to Confirm, and keep the delay', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const panel = await openApproveDetails({
    now: () => nowValue,
    approveRun: () => pending.promise,
  })
  const snapshot = approveSnapshot()
  approveButtonIn(panel.dom.content).click()
  await flush()
  const heading = focusNodeIn(panel.dom.content, 'approve-confirm-heading|AA-1')
  assert.ok(heading)
  assert.equal(panel.dom.document.activeElement, heading)
  t.mock.timers.tick(400)
  nowValue += 400
  panel.handlers['status.changed'](okPayload(snapshot))
  await flush()
  assert.equal(
    panel.dom.document.activeElement,
    focusNodeIn(panel.dom.content, 'approve-confirm-heading|AA-1'),
  )
  assert.equal(approveConfirmButtonIn(panel.dom.content).disabled, true)
  t.mock.timers.tick(599)
  nowValue += 599
  assert.equal(approveConfirmButtonIn(panel.dom.content).disabled, true)
  t.mock.timers.tick(1)
  nowValue += 1
  await flush()
  assert.equal(approveConfirmButtonIn(panel.dom.content).disabled, false)

  const cancelId = 'approve-cancel|AA-1'
  const confirmId = 'approve-confirm-button|AA-1'
  const cancelBefore = focusNodeIn(panel.dom.content, cancelId)
  assert.ok(cancelBefore)
  cancelBefore.focus()
  panel.handlers['status.changed'](okPayload(snapshot))
  await flush()
  const cancelAfter = focusNodeIn(panel.dom.content, cancelId)
  assert.ok(cancelAfter)
  assert.notEqual(cancelAfter, cancelBefore)
  assert.equal(panel.dom.document.activeElement, cancelAfter)

  const confirmBefore = focusNodeIn(panel.dom.content, confirmId)
  assert.ok(confirmBefore)
  confirmBefore.focus()
  panel.handlers['status.changed'](okPayload(snapshot))
  await flush()
  const confirmAfter = focusNodeIn(panel.dom.content, confirmId)
  assert.ok(confirmAfter)
  assert.notEqual(confirmAfter, confirmBefore)
  assert.equal(panel.dom.document.activeElement, confirmAfter)

  confirmAfter.click()
  await flush()
  const sending = approveSendingIn(panel.dom.content)
  assert.ok(sending)
  assert.equal(panel.dom.document.activeElement, sending)
  pending.resolve({ state: 'approved', issue: 'AA-1' })
  await flush(4)
  const message = approveMessageIn(panel.dom.content)
  assert.ok(message)
  assert.equal(message.getAttribute('data-focus-id'), 'approve-message|AA-1')
  assert.equal(panel.dom.document.activeElement, message)
})

test('Read again keeps focus through status.changed and moves focus to Approve when it returns', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = approveSnapshot()
  const panel = await openApproveDetails({ snapshot, now: () => nowValue })
  nowValue += 11 * 60 * 1000
  const refreshed = approveSnapshot({ generatedAt: '2026-02-01T12:11:00Z' })
  panel.handlers['status.changed'](okPayload(refreshed))
  await flush(3)
  const readAgainId = 'approve-read-again|AA-1'
  const readAgainBefore = focusNodeIn(panel.dom.content, readAgainId)
  assert.ok(readAgainBefore)
  readAgainBefore.focus()
  panel.handlers['status.changed'](okPayload(refreshed))
  await flush(3)
  const readAgainAfter = focusNodeIn(panel.dom.content, readAgainId)
  assert.ok(readAgainAfter)
  assert.notEqual(readAgainAfter, readAgainBefore)
  assert.equal(panel.dom.document.activeElement, readAgainAfter)
  readAgainAfter.click()
  await flush(4)
  const approveButton = approveButtonIn(panel.dom.content)
  assert.ok(approveButton)
  assert.equal(panel.dom.document.activeElement, approveButton)
  assert.equal(panel.approveRequests.length, 0)
})

test('Approve the merge buttons on cards and in the details keep focus through status.changed', async () => {
  for (const surface of ['panel-list', 'panel-board', 'editor']) {
    const snapshot = approveSnapshot()
    const panel = await startPanel({
      payload: okPayload(snapshot),
      surface: surface === 'editor' ? 'editor' : 'panel',
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: approveRemoteAnswer('AA-1'),
    })
    if (surface === 'panel-board') resizePanelWidth(panel, 700)
    const card = cardByKey(panel.dom.content, 'AA-1')
    const word = elements(card).find(
      (node) => node.tagName === 'BUTTON' && node.textContent === 'Approve the merge',
    )
    assert.ok(word, `${surface} word is a button`)
    const focusId = word.getAttribute('data-focus-id')
    assert.ok(focusId, `${surface} card button has a focus id`)
    word.focus()
    panel.handlers['status.changed'](okPayload(snapshot))
    await flush(3)
    const nextWord = focusNodeIn(panel.dom.content, focusId)
    assert.ok(nextWord, `${surface} button still has its focus id`)
    assert.notEqual(nextWord, word)
    assert.equal(panel.dom.document.activeElement, nextWord)
  }

  const detailsPanel = await openApproveDetails()
  const ownerButton = elements(detailsPanel.dom.content).find(
    (node) =>
      node.tagName === 'BUTTON' &&
      node.textContent === 'Approve the merge' &&
      !isInertNode(node),
  )
  assert.ok(ownerButton)
  const ownerFocusId = ownerButton.getAttribute('data-focus-id')
  assert.ok(ownerFocusId)
  ownerButton.focus()
  detailsPanel.handlers['status.changed'](okPayload(approveSnapshot()))
  await flush(3)
  const nextOwner = focusNodeIn(detailsPanel.dom.content, ownerFocusId)
  assert.ok(nextOwner)
  assert.notEqual(nextOwner, ownerButton)
  assert.equal(detailsPanel.dom.document.activeElement, nextOwner)
})

test('a pending approval says and announces that it is sending until its answer arrives', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const panel = await openApproveDetails({
    now: () => nowValue,
    approveRun: () => pending.promise,
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush()
  const sendingText = 'Sending your approval. This can take a few minutes.'
  assert.equal(approveSendingIn(panel.dom.content).textContent, sendingText)
  assert.equal(panel.dom.sessionStatus.textContent, sendingText)
  assert.equal(approveCancelButtonIn(panel.dom.content).disabled, true)
  assert.equal(approveConfirmButtonIn(panel.dom.content).disabled, true)
  panel.handlers['status.changed'](okPayload(approveSnapshot()))
  await flush()
  assert.equal(approveSendingIn(panel.dom.content).textContent, sendingText)
  assert.equal(panel.approveRequests.length, 1)
  pending.resolve({ state: 'approved', issue: 'AA-1' })
  await flush(4)
  assert.equal(approveSendingIn(panel.dom.content), null)
  assert.equal(
    approveMessageIn(panel.dom.content).textContent,
    'Approved. The factory merges it when its checks pass',
  )
  assert.equal(
    panel.dom.sessionStatus.textContent,
    'Approved. The factory merges it when its checks pass',
  )
})

test('an answer after the details are closed is kept for reopening and starts nothing', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const panel = await openApproveDetails({
    now: () => nowValue,
    approveRun: () => pending.promise,
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush()
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  assert.equal(Boolean(detailsIn(panel.dom.content)), false)
  pending.resolve({ state: 'approved', issue: 'AA-1' })
  await flush(4)
  assert.equal(panel.approveRequests.length, 1)
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(
    approveMessageIn(panel.dom.content).textContent,
    'Approved. The factory merges it when its checks pass',
  )
  assert.equal(panel.approveRequests.length, 1)
})

test('label-left-behind stays in a top notice until dismissed, dismissing clears the kept answer and the button is there', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const panel = await openApproveDetails({
    now: () => nowValue,
    approveRun: () => pending.promise,
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush()
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  pending.resolve({ state: 'label-left-behind', issue: 'AA-1' })
  await flush(4)
  assert.equal(panel.approveRequests.length, 1)
  assert.equal(Boolean(detailsIn(panel.dom.content)), false)
  const message =
    'The approval could not be taken back. The label must be removed on the pull request by hand.'
  assert.match(panel.dom.notices.textContent, /AA-1/)
  assert.ok(panel.dom.notices.textContent.includes(message))
  assert.ok(
    elements(panel.dom.notices).some((node) => hasClass(node, 'notice-approve-left-behind')),
  )
  panel.handlers['status.changed'](okPayload(approveSnapshot()))
  await flush(3)
  assert.ok(panel.dom.notices.textContent.includes(message))
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(approveMessageIn(panel.dom.content).textContent, message)
  const approveButton = approveButtonIn(panel.dom.content)
  assert.ok(approveButton)
  assert.equal(approveButton.hidden, false)
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  const dismiss = elements(panel.dom.notices).find((node) =>
    hasClass(node, 'approve-left-behind-dismiss'),
  )
  assert.ok(dismiss)
  dismiss.click()
  await flush()
  assert.equal(panel.dom.notices.textContent.includes(message), false)
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(approveMessageIn(panel.dom.content), null)
  const reopenedButton = approveButtonIn(panel.dom.content)
  assert.ok(reopenedButton)
  assert.equal(reopenedButton.hidden, false)
  assert.equal(panel.approveRequests.length, 1)
})

test('Dismiss keeps focus through a status redraw and moves focus to an existing control after it is pressed', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const panel = await openApproveDetails({
    now: () => nowValue,
    approveRun: () => pending.promise,
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush()
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  pending.resolve({ state: 'label-left-behind', issue: 'AA-1' })
  await flush(4)
  const dismissBefore = elements(panel.dom.notices).find((node) =>
    hasClass(node, 'approve-left-behind-dismiss'),
  )
  assert.ok(dismissBefore)
  dismissBefore.focus()
  assert.equal(panel.dom.document.activeElement, dismissBefore)
  panel.handlers['status.changed'](okPayload(approveSnapshot()))
  await flush(3)
  const dismissAfter = elements(panel.dom.notices).find((node) =>
    hasClass(node, 'approve-left-behind-dismiss'),
  )
  assert.ok(dismissAfter)
  assert.notEqual(dismissAfter, dismissBefore)
  assert.equal(panel.dom.document.activeElement, dismissAfter)
  dismissAfter.click()
  await flush()
  const active = panel.dom.document.activeElement
  assert.ok(active)
  assert.notEqual(active, dismissAfter)
  assert.equal(walk(panel.dom.document.body).includes(active), true)
  assert.match(active.getAttribute('data-focus-id') || '', /\S/)
})

test('a kept approval answer is tied to its commit and short-lived answers are shown once after reopening', async () => {
  const HEAD_A = '0123456789abcdef0123456789abcdef01234567'
  const HEAD_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let head = HEAD_A
  const panel = await startPanel({
    payload: okPayload(approveSnapshot()),
    surface: 'panel',
    reviewRead: (args) => sampleReviewAnswer(args.issue),
    reviewRemoteRead: (args) =>
      approveRemoteAnswer(args.issue, {
        pullRequest: {
          number: 42,
          state: 'open',
          headSha: head,
          headShaShort: head.slice(0, 12),
        },
        approval: { ready: true, reason: null, headMatches: true },
      }),
    approveRun: (args) => ({ state: 'approved', issue: args.issue }),
    now: () => nowValue,
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  approveButtonIn(panel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush(4)
  assert.equal(panel.approveRequests.length, 1)
  assert.equal(
    approveMessageIn(panel.dom.content).textContent,
    'Approved. The factory merges it when its checks pass',
  )
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(
    approveMessageIn(panel.dom.content).textContent,
    'Approved. The factory merges it when its checks pass',
  )
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  head = HEAD_B
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(approveMessageIn(panel.dom.content), null)
  assert.equal(approveSectionIn(panel.dom.content).textContent.includes('Approved'), false)
  const approveButton = approveButtonIn(panel.dom.content)
  assert.ok(approveButton)
  assert.equal(approveButton.hidden, false)
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.equal(panel.approveRequests.length, 1)

  const shortLived = [
    'busy',
    'claim-busy',
    'stale',
    'head-mismatch',
    'not-ready',
    'unclear',
    'anything-else',
    'switch-off',
    'unsupported',
    'bot-merge-off',
    'wrong-stage',
  ]
  for (const word of shortLived) {
    let wordNow = Date.parse('2026-02-01T12:00:00Z')
    const shortPanel = await openApproveDetails({
      now: () => wordNow,
      approveRun: (args) => ({ state: word, issue: args.issue }),
    })
    approveButtonIn(shortPanel.dom.content).click()
    await flush()
    wordNow += 1000
    approveConfirmButtonIn(shortPanel.dom.content).click()
    await flush(4)
    assert.equal(shortPanel.approveRequests.length, 1, `${word} one request`)
    buttonByText(shortPanel.dom.content, 'Close').click()
    await flush()
    titleButtonIn(shortPanel.dom.content, 'AA-1').click()
    await flush(3)
    assert.ok(approveMessageIn(shortPanel.dom.content), `${word} shown once after reopening`)
    buttonByText(shortPanel.dom.content, 'Close').click()
    await flush()
    titleButtonIn(shortPanel.dom.content, 'AA-1').click()
    await flush(3)
    assert.equal(approveMessageIn(shortPanel.dom.content), null, `${word} dropped after once`)
    assert.ok(approveButtonIn(shortPanel.dom.content), `${word} button remains`)
    assert.equal(shortPanel.approveRequests.length, 1, `${word} never sends again`)
  }
})

test('a switch-off answer is dropped after reopening and turning the switch on shows the Approve button', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openApproveDetails({
    now: () => nowValue,
    approveRun: (args) => ({ state: 'switch-off', issue: args.issue }),
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush(4)
  assert.equal(panel.approveRequests.length, 1)
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  panel.handlers['status.changed'](okPayload(approveSnapshot()))
  await flush(3)
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(
    approveMessageIn(panel.dom.content).textContent,
    'Approving from the dashboard is off',
  )
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(approveMessageIn(panel.dom.content), null)
  assert.equal(
    approveSectionIn(panel.dom.content).textContent.includes('Approving from the dashboard is off'),
    false,
  )
  const approveButton = approveButtonIn(panel.dom.content)
  assert.ok(approveButton)
  assert.equal(approveButton.hidden, false)
  assert.equal(panel.approveRequests.length, 1)
})

test('reopening details during a pending approval shows the sending line and shows the answer when it arrives', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const panel = await openApproveDetails({
    now: () => nowValue,
    approveRun: () => pending.promise,
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  assert.ok(approveConfirmIn(panel.dom.content))
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush(3)
  assert.equal(approveSendingIn(panel.dom.content).textContent, 'Sending your approval. This can take a few minutes.')
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  const sending = approveSendingIn(panel.dom.content)
  assert.ok(sending)
  assert.equal(sending.textContent, 'Sending your approval. This can take a few minutes.')
  const approveButton = approveButtonIn(panel.dom.content)
  assert.equal(approveButton === null || approveButton.hidden === true, true)
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.equal(panel.approveRequests.length, 1)
  pending.resolve({ state: 'approved', issue: 'AA-1' })
  await flush(4)
  assert.equal(approveSendingIn(panel.dom.content), null)
  assert.equal(
    approveMessageIn(panel.dom.content).textContent,
    'Approved. The factory merges it when its checks pass',
  )
  assert.equal(panel.approveRequests.length, 1)
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(approveSendingIn(panel.dom.content), null)
})

test('a rejected pending approval clears the mark and shows the answer in reopened details', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const panel = await openApproveDetails({
    now: () => nowValue,
    approveRun: () => pending.promise,
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush(3)
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(
    approveSendingIn(panel.dom.content).textContent,
    'Sending your approval. This can take a few minutes.',
  )
  assert.equal(panel.approveRequests.length, 1)
  pending.reject(new Error('invented failure'))
  await flush(4)
  assert.equal(approveSendingIn(panel.dom.content), null)
  assert.equal(
    approveMessageIn(panel.dom.content).textContent,
    'No clear answer. Check the pull request before you try again',
  )
  assert.equal(panel.approveRequests.length, 1)
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(approveSendingIn(panel.dom.content), null)
})

test('reopening details during a pending approval keeps sending when the commit moved', async () => {
  const HEAD_A = '0123456789abcdef0123456789abcdef01234567'
  const HEAD_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let head = HEAD_A
  const pending = deferred()
  const panel = await openApproveDetails({
    now: () => nowValue,
    reviewRemoteRead: (args) =>
      approveRemoteAnswer(args.issue, {
        pullRequest: {
          number: 42,
          state: 'open',
          headSha: head,
          headShaShort: head.slice(0, 12),
        },
        approval: { ready: true, reason: null, headMatches: true },
      }),
    approveRun: () => pending.promise,
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush(3)
  assert.equal(panel.approveRequests.length, 1)
  head = HEAD_B
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(4)
  const sending = approveSendingIn(panel.dom.content)
  assert.ok(sending)
  assert.equal(sending.textContent, 'Sending your approval. This can take a few minutes.')
  const approveButton = approveButtonIn(panel.dom.content)
  assert.equal(approveButton === null || approveButton.hidden === true, true)
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.equal(panel.approveRequests.length, 1)
  pending.resolve({ state: 'changed', issue: 'AA-1' })
  await flush(5)
  assert.equal(approveSendingIn(panel.dom.content), null)
  assert.equal(
    approveMessageIn(panel.dom.content).textContent,
    'This change was updated. Look at it again before you approve.',
  )
  assert.equal(panel.approveRequests.length, 1)
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(4)
  assert.equal(approveSendingIn(panel.dom.content), null)
})

test('a busy answer to a second press keeps the pending mark of the running approval', async () => {
  const HEAD_A = '0123456789abcdef0123456789abcdef01234567'
  const HEAD_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let head = HEAD_A
  const first = deferred()
  let calls = 0
  const panel = await openApproveDetails({
    now: () => nowValue,
    appendScript:
      '\nwindow.__approveInternals = { sendApprove: sendApprove, approvePending: approvePending };\n',
    reviewRemoteRead: (args) =>
      approveRemoteAnswer(args.issue, {
        pullRequest: {
          number: 42,
          state: 'open',
          headSha: head,
          headShaShort: head.slice(0, 12),
        },
        approval: { ready: true, reason: null, headMatches: true },
      }),
    approveRun: (args) => {
      calls += 1
      if (calls === 1) return first.promise
      return { state: 'busy', issue: args.issue }
    },
  })
  approveButtonIn(panel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush(3)
  assert.equal(panel.approveRequests.length, 1)
  head = HEAD_B
  panel.window.__approveInternals.sendApprove('AA-1', HEAD_B)
  await flush(5)
  assert.equal(panel.approveRequests.length, 2)
  assert.deepEqual(panel.window.__approveInternals.approvePending['AA-1'], {
    head: HEAD_A,
    seq: 1,
  })
  assert.equal(
    approveSendingIn(panel.dom.content).textContent,
    'Sending your approval. This can take a few minutes.',
  )
  const approveButton = approveButtonIn(panel.dom.content)
  assert.equal(approveButton === null || approveButton.hidden === true, true)
  assert.equal(approveConfirmIn(panel.dom.content), null)
  buttonByText(panel.dom.content, 'Close').click()
  await flush()
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(4)
  assert.equal(
    approveSendingIn(panel.dom.content).textContent,
    'Sending your approval. This can take a few minutes.',
  )
  const reopenedButton = approveButtonIn(panel.dom.content)
  assert.equal(reopenedButton === null || reopenedButton.hidden === true, true)
  assert.equal(panel.approveRequests.length, 2)
  first.resolve({ state: 'changed', issue: 'AA-1' })
  await flush(5)
  assert.equal(approveSendingIn(panel.dom.content), null)
  assert.equal(
    approveMessageIn(panel.dom.content).textContent,
    'This change was updated. Look at it again before you approve.',
  )
  assert.equal(panel.window.__approveInternals.approvePending['AA-1'], undefined)
  assert.equal(panel.approveRequests.length, 2)
})

test('the pressable Approve the merge target is at least 24 pixels and never overlaps the title button', () => {
  const match = styleSource.match(/button\.approve-merge-button\s*\{([^}]*)\}/s)
  assert.ok(match, 'the merge button style is present')
  const body = match[1]
  const minHeight = body.match(/min-height:\s*([0-9]+)px/)
  const minWidth = body.match(/min-width:\s*([0-9]+)px/)
  assert.ok(minHeight, 'the merge button sets min-height')
  assert.ok(minWidth, 'the merge button sets min-width')
  assert.ok(Number(minHeight[1]) >= 24)
  assert.ok(Number(minWidth[1]) >= 24)
  assert.doesNotMatch(body, /padding:\s*0\s*;/)
  assert.doesNotMatch(body, /position:\s*(absolute|fixed)/)
  assert.doesNotMatch(body, /margin[^;]*-\s*[0-9]/)
})

test('demo approve states show the button, the confirmation on load and the switch off reason without a worker', async () => {
  async function demo(extra) {
    const panel = await startPanel({
      noOrca: true,
      location: {
        protocol: 'https:',
        search: `?demo=1&width=320&open=ZZ-102${extra ? `&state=${extra}` : ''}`,
      },
    })
    await flush(3)
    return panel
  }
  const ready = await demo('approve-ready')
  const readyButton = approveButtonIn(ready.dom.content)
  assert.ok(readyButton)
  assert.equal(readyButton.textContent, 'Approve')
  assert.equal(readyButton.hidden, false)
  assert.equal(approveConfirmIn(ready.dom.content), null)

  const confirm = await demo('approve-confirm')
  const confirmNode = approveConfirmIn(confirm.dom.content)
  assert.ok(confirmNode)
  assert.equal(approveButtonIn(confirm.dom.content).hidden, true)
  const confirmHeading = elements(confirmNode).find((node) => hasClass(node, 'approve-confirm-title'))
  assert.ok(confirmHeading)
  assert.equal(confirm.dom.document.activeElement, confirmHeading)
  assert.equal(confirmHeading._focusOptions && confirmHeading._focusOptions.preventScroll, true)
  const confirmText = confirmNode.textContent
  assert.match(confirmText, /Repository: example-site/)
  assert.match(confirmText, /Ticket: ZZ-102, Fix the footer link/)
  assert.match(confirmText, /Pull request: #43/)
  assert.match(confirmText, /Commit: abcdef012345/)
  assert.match(confirmText, /Open findings: 1/)
  assert.match(confirmText, /Open comments: 2/)
  assert.match(confirmText, /Size: 4 files changed, 31 lines added, 9 lines removed/)
  assert.equal(confirm.requests.length, 0)

  const off = await demo('approve-off')
  assert.equal(approveButtonIn(off.dom.content), null)
  assert.equal(
    approveReasonIn(off.dom.content).textContent,
    'Approving from the dashboard is off',
  )
  assert.equal(off.requests.length, 0)
})

function settingsSnapshot(overrides = {}) {
  const factory = {
    enabled: true,
    templateCommit: 'abc123def456',
    intakePauseSupported: true,
    intakePause: null,
    ...(overrides.factory || {}),
  }
  return baseSnapshot({ ...overrides, factory })
}

function settingsRows(overrides = {}) {
  const rows = [
    {
      key: 'limits.maxConcurrentImplementations',
      repository: null,
      type: 'integer',
      min: 1,
      max: 20,
      options: null,
      value: 5,
      effective: 5,
      source: 'policy',
      locked: false,
      editable: true,
      notEditableReason: null,
    },
    {
      key: 'limits.maxRemediationAttempts',
      repository: null,
      type: 'integer',
      min: 1,
      max: 5,
      options: null,
      value: null,
      effective: 3,
      source: 'default',
      locked: false,
      editable: true,
      notEditableReason: null,
    },
    {
      key: 'allowBotMerge',
      repository: { slug: 'alpha', name: 'Alpha Repo' },
      type: 'boolean',
      min: null,
      max: null,
      options: [true, false],
      value: null,
      effective: false,
      source: 'policy',
      locked: false,
      editable: true,
      notEditableReason: null,
    },
    {
      key: 'prScreenshots',
      repository: { slug: 'alpha', name: 'Alpha Repo' },
      type: 'string',
      min: null,
      max: null,
      options: ['off', 'ui-only', 'always'],
      value: 'off',
      effective: 'off',
      source: 'repository',
      locked: false,
      editable: true,
      notEditableReason: null,
    },
  ]
  if (overrides === false) return rows
  if (overrides.rowPatch) {
    return rows.map((row) => {
      const patch = overrides.rowPatch(row)
      return patch ? { ...row, ...patch } : row
    })
  }
  return rows
}

function focusNodeInContent(panel, focusId) {
  return focusNodeIn(panel.dom.content, focusId)
}

function buttonByTextIn(root, text) {
  return elements(root).find((node) => node.tagName === 'BUTTON' && node.textContent === text) || null
}

function settingsSectionByKey(panel, key) {
  return (
    elements(panel.dom.content).find(
      (node) => hasClass(node, 'settings-row') && node.getAttribute('data-setting-key') === key,
    ) || null
  )
}

async function openSettingsPanel(options = {}) {
  const snapshot = options.snapshot || settingsSnapshot()
  const rows = options.rows === undefined ? settingsRows() : options.rows
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: options.surface || 'panel',
    settingsRead: options.settingsRead || {
      state: 'ok',
      actionsEnabled: options.actionsEnabled !== false,
      settings: rows,
    },
    settingsSet: options.settingsSet,
    pauseRun: options.pauseRun,
    ...(options.setInterval ? { setInterval: options.setInterval } : {}),
    ...(typeof options.now === 'number' || typeof options.now === 'function' ? { now: options.now } : {}),
  })
  panel.dom.openSettings.click()
  await flush(3)
  return panel
}

test('settings pure helpers build every confirmation sentence, refusal text and wording rule', () => {
  assert.equal(
    settingsKit.settingsSentence({
      key: 'limits.maxConcurrentImplementations',
      next: '6',
      previous: '5',
    }),
    'The factory may work on up to 6 tickets at once, up from 5. This can cost more.',
  )
  assert.equal(
    settingsKit.settingsSentence({
      key: 'limits.maxConcurrentImplementations',
      next: '1',
      previous: '2',
    }),
    'The factory will work on up to 1 ticket at once, down from 2. Work already running continues.',
  )
  assert.equal(
    settingsKit.settingsSentence({
      key: 'limits.maxConcurrentImplementations',
      next: '5',
      previous: '5',
    }),
    'The factory may work on up to 5 tickets at once.',
  )
  assert.equal(
    settingsKit.settingsSentence({
      key: 'limits.maxRemediationAttempts',
      next: '4',
      previous: '3',
    }),
    'The factory may try to fix a pull request up to 4 times before it asks you, up from 3. This can cost more.',
  )
  assert.equal(
    settingsKit.settingsSentence({
      key: 'limits.maxRemediationAttempts',
      next: '1',
      previous: '3',
    }),
    'The factory will try to fix a pull request up to 1 time before it asks you, down from 3. Work already running continues.',
  )
  assert.equal(
    settingsKit.settingsSentence({
      key: 'limits.maxRemediationAttempts',
      next: '3',
      previous: '3',
    }),
    'The factory may try to fix a pull request up to 3 times before it asks you.',
  )
  assert.equal(
    settingsKit.settingsSentence({ key: 'allowBotMerge', project: 'Alpha Repo', next: 'false' }),
    'The factory may no longer merge in Alpha Repo. You merge by hand.',
  )
  assert.equal(
    settingsKit.settingsSentence({ key: 'allowBotMerge', project: 'Alpha Repo', next: 'true' }),
    'The factory may merge in Alpha Repo after you approve.',
  )
  assert.equal(
    settingsKit.settingsSentence({ key: 'prScreenshots', project: 'Alpha Repo', next: 'off' }),
    'Pull requests in Alpha Repo will no longer include screenshots.',
  )
  assert.equal(
    settingsKit.settingsSentence({ key: 'prScreenshots', project: 'Alpha Repo', next: 'ui-only' }),
    'Pull requests in Alpha Repo will include screenshots when the change is visible.',
  )
  assert.equal(
    settingsKit.settingsSentence({ key: 'prScreenshots', project: 'Alpha Repo', next: 'always' }),
    'Every pull request in Alpha Repo will include screenshots.',
  )
  assert.equal(
    settingsKit.settingsSentence({ key: 'start-pause', hours: 1 }),
    'No new tickets or ideas start for 1 hour. Running work, reviews, fixes and approved merges continue.',
  )
  assert.equal(
    settingsKit.settingsSentence({ key: 'start-pause', hours: 12 }),
    'No new tickets or ideas start for 12 hours. Running work, reviews, fixes and approved merges continue.',
  )
  assert.equal(
    settingsKit.settingsSentence({ key: 'stop-pause' }),
    'New tickets and ideas can start again. This can start paid work.',
  )

  for (const code of [
    'value-changed',
    'switch-off',
    'locked',
    'approval-not-required',
    'busy',
    'unknown-repository',
    'policy-unreadable',
    'policy-check-failed',
    'write-failed',
    'bad-arguments',
    'bad-value',
    'unknown-key',
    'timeout',
    'unclear',
    'invented',
  ]) {
    assert.ok(settingsKit.settingsRefusalText(code).length > 0, code)
  }
  assert.equal(
    settingsKit.settingsRefusalText('timeout'),
    'No clear answer. Check the current value before you try again.',
  )
  assert.equal(
    settingsKit.settingsRefusalText('invented'),
    'No clear answer. Check the current value before you try again.',
  )
  assert.equal(
    settingsKit.settingsPauseRefusalText('other-pause'),
    'Another pause is active, so nothing was changed.',
  )
  assert.equal(
    settingsKit.settingsPauseRefusalText('failed'),
    'No clear answer. Check whether new work is paused before you try again.',
  )

  const rows = settingsRows()
  assert.deepEqual(settingsKit.settingsRowNotes(rows[0]), [
    'Tickets waiting for approval or merging count too.',
  ])
  assert.deepEqual(settingsKit.settingsRowNotes(rows[1]), [
    'Standard value',
    'Saving gives this project its own value',
  ])
  assert.deepEqual(settingsKit.settingsRowNotes(rows[2]), [
    'Same as the whole factory',
    'Saving gives this project its own value',
  ])
  assert.deepEqual(settingsKit.settingsRowNotes(rows[3]), [])
  assert.deepEqual(
    settingsKit.settingsRowNotes({ ...rows[0], value: 0, effective: 5 }),
    [
      'Saved value: 0 tickets. It is not in use.',
      'Tickets waiting for approval or merging count too.',
    ],
  )
  assert.deepEqual(
    settingsKit.settingsRowNotes({ ...rows[2], locked: true, editable: false, effective: false }),
    ['Same as the whole factory', 'Always merged by hand'],
  )
  assert.deepEqual(
    settingsKit.settingsRowNotes({ ...rows[2], locked: true, editable: false, effective: true }),
    ['Same as the whole factory', 'The factory may merge here. This cannot be changed here.'],
  )
  assert.deepEqual(
    settingsKit.settingsRowNotes({ ...rows[0], value: null, editable: false, notEditableReason: 'missing' }),
    [
      'Standard value',
      'Tickets waiting for approval or merging count too.',
      'The saved value is missing or not valid. Correct it in the settings file.',
    ].filter((text) => text !== 'Standard value'),
  )
  assert.equal(settingsKit.settingsCanSave(rows[0], '5'), false)
  assert.equal(settingsKit.settingsCanSave(rows[0], '6'), true)
  assert.equal(settingsKit.settingsCanSave(rows[1], '3'), false)
  assert.equal(settingsKit.settingsCanSave({ ...rows[0], value: 0, effective: 5 }, '5'), true)

  assert.equal(settingsKit.settingsStepTarget(10, 1, 5, 'dec'), 5)
  assert.equal(settingsKit.settingsStepTarget(5, 1, 5, 'dec'), 4)
  assert.equal(settingsKit.settingsStepTarget(1, 1, 5, 'dec'), null)
  assert.equal(settingsKit.settingsStepTarget(0, 1, 5, 'inc'), 1)
  assert.equal(settingsKit.settingsStepTarget(5, 1, 5, 'inc'), null)
  assert.equal(settingsKit.settingsStepTarget(Number.NaN, 1, 5, 'dec'), null)
  assert.equal(settingsKit.settingsStepTarget(Number.POSITIVE_INFINITY, 1, 5, 'dec'), null)
  assert.equal(settingsKit.settingsStepTarget(5, 1, 10, 'sideways'), null)
})

test('settings pause state reader keeps absent, null, present, unknown and expired apart', () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const fresh = { stale: false }
  assert.equal(settingsKit.settingsPauseState(null, fresh, now).kind, 'unknown')
  assert.equal(
    settingsKit.settingsPauseState({ factory: { enabled: true } }, fresh, now).kind,
    'unsupported',
  )
  assert.equal(
    settingsKit.settingsPauseState(
      { factory: { intakePauseSupported: true, intakePause: null } },
      fresh,
      now,
    ).kind,
    'none',
  )
  const owner = settingsKit.settingsPauseState(
    {
      factory: {
        intakePauseSupported: true,
        intakePause: {
          owner: 'owner',
          reason: '<b>hostile</b>',
          expiresAt: '2026-02-01T13:00:00Z',
        },
      },
    },
    fresh,
    now,
  )
  assert.equal(owner.kind, 'owner')
  assert.equal(owner.expiresAt, '2026-02-01T13:00:00Z')
  assert.equal(
    settingsKit.settingsPauseState(
      {
        factory: {
          intakePauseSupported: true,
          intakePause: { owner: 'orca-factory-update:x', expiresAt: '2026-02-01T13:00:00Z' },
        },
      },
      fresh,
      now,
    ).kind,
    'update',
  )
  assert.equal(
    settingsKit.settingsPauseState(
      {
        factory: {
          intakePauseSupported: true,
          intakePause: { owner: 'someone', expiresAt: '2026-02-01T13:00:00Z' },
        },
      },
      fresh,
      now,
    ).kind,
    'other',
  )
  assert.equal(
    settingsKit.settingsPauseState(
      {
        factory: {
          intakePauseSupported: true,
          intakePause: { owner: 'owner', expiresAt: '2026-02-01T11:00:00Z' },
        },
      },
      fresh,
      now,
    ).kind,
    'none',
  )
  assert.equal(
    settingsKit.settingsPauseState(
      {
        factory: {
          intakePauseSupported: true,
          intakePause: { owner: null, expiresAt: null },
        },
      },
      fresh,
      now,
    ).kind,
    'unknown',
  )
  assert.equal(
    settingsKit.settingsPauseState(
      { factory: { intakePauseSupported: true, intakePause: null } },
      { stale: true },
      now,
    ).kind,
    'unknown',
  )
})

test('the Settings page opens from the header in both surfaces with one read and Back returns focus', async () => {
  for (const surface of ['panel', 'editor']) {
    const panel = await startPanel({
      payload: okPayload(settingsSnapshot()),
      surface,
      settingsRead: { state: 'ok', actionsEnabled: true, settings: settingsRows() },
    })
    assert.ok(panel.dom.openSettings)
    panel.dom.openSettings.focus()
    panel.dom.openSettings.click()
    await flush(3)
    assert.equal(panel.settingsRequests.length, 1)
    assert.deepEqual(panel.settingsRequests[0].args, null)
    assert.equal(panel.settingsRequests[0].options.timeoutMs, 30000)
    assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')), true)
    assert.equal(panel.dom.content.textContent.includes('Pause new work'), true)
    const sections = elements(panel.dom.content)
      .filter((node) => hasClass(node, 'settings-section'))
      .map((node) => node.getAttribute('data-settings-section') || node.getAttribute('data-project-slug') || '')
    assert.equal(sections[0], 'pause')
    assert.equal(sections[1], 'whole-factory')
    assert.ok(sections.length >= 3)
    const before = panel.requests.filter((item) => item.method === 'status.refresh').length
    panel.dom.refresh.click()
    await flush(2)
    assert.equal(panel.settingsRequests.length, 1)
    assert.equal(panel.requests.filter((item) => item.method === 'status.refresh').length, before + 1)
    buttonByTextIn(panel.dom.content, 'Back').click()
    await flush(2)
    assert.equal(panel.dom.document.activeElement, panel.dom.openSettings)
    assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')), false)
    const requestsBeforeReopen = panel.requests.length
    panel.dom.openSettings.click()
    await flush(2)
    assert.equal(panel.settingsRequests.length, 2)
    assert.ok(panel.requests.length >= requestsBeforeReopen)
  }
})

test('settings rows show read-only reasons, locked wording, source notes and only offered controls', async () => {
  const rows = settingsRows({
    rowPatch(row) {
      if (row.key === 'limits.maxConcurrentImplementations') return { value: 0, effective: 5 }
      if (row.key === 'limits.maxRemediationAttempts') return { value: null, editable: false, notEditableReason: 'missing' }
      if (row.key === 'allowBotMerge') return { locked: true, editable: false, effective: false, options: [false] }
      return { value: null, effective: 'ui-only', source: 'policy' }
    },
  })
  const panel = await openSettingsPanel({ rows })
  const ticketLimit = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  assert.ok(ticketLimit)
  assert.match(ticketLimit.textContent, /Tickets waiting for approval or merging count too\./)
  assert.match(ticketLimit.textContent, /Saved value: 0 tickets\. It is not in use\./)
  assert.ok(elements(ticketLimit).some((node) => hasClass(node, 'settings-save')))

  const fix = settingsSectionByKey(panel, 'limits.maxRemediationAttempts')
  assert.match(fix.textContent, /Standard value/)
  assert.match(fix.textContent, /The saved value is missing or not valid\. Correct it in the settings file\./)
  assert.equal(elements(fix).some((node) => node.tagName === 'BUTTON'), false)

  const merge = settingsSectionByKey(panel, 'allowBotMerge')
  assert.match(merge.textContent, /Same as the whole factory/)
  assert.match(merge.textContent, /Always merged by hand/)
  assert.equal(elements(merge).some((node) => node.tagName === 'BUTTON'), false)
  assert.equal(merge.textContent.includes('On'), false)

  const shots = settingsSectionByKey(panel, 'prScreenshots')
  assert.match(shots.textContent, /Same as the whole factory/)
  assert.match(shots.textContent, /Saving gives this project its own value/)
  const optionLabels = elements(shots)
    .filter((node) => hasClass(node, 'settings-option'))
    .map((node) => node.textContent)
  assert.deepEqual(optionLabels, ['Off', 'UI only', 'Always'])

  const lockedOn = await openSettingsPanel({
    rows: settingsRows({
      rowPatch(row) {
        if (row.key === 'allowBotMerge') return { locked: true, editable: false, effective: true }
        return null
      },
    }),
  })
  const lockedRow = settingsSectionByKey(lockedOn, 'allowBotMerge')
  assert.match(lockedRow.textContent, /The factory may merge here\. This cannot be changed here\./)
  assert.equal(elements(lockedRow).some((node) => node.tagName === 'BUTTON'), false)
})

test('a limit above the offered maximum steps down to the maximum and offers a save the worker accepts', async () => {
  const panel = await openSettingsPanel({
    rows: settingsRows({
      rowPatch(row) {
        if (row.key === 'limits.maxConcurrentImplementations') {
          return { value: 10, effective: 10, min: 1, max: 5 }
        }
        return null
      },
    }),
  })
  const row = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  const plus = elements(row).find((node) => hasClass(node, 'settings-step-plus'))
  const minus = elements(row).find((node) => hasClass(node, 'settings-step-minus'))
  assert.equal(plus.disabled, true)
  assert.equal(minus.disabled, false)
  minus.click()
  await flush()
  const stepped = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  assert.match(stepped.textContent, /5 tickets/)
  assert.equal(stepped.textContent.includes('9 tickets'), false)
  const save = elements(stepped).find((node) => hasClass(node, 'settings-save'))
  assert.ok(save)
  save.click()
  await flush()
  const confirm = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm'))
  assert.ok(confirm)
  assert.match(confirm.textContent, /up to 5 tickets at once/)
})

test('settings and pause controls are disabled while a change is sending', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openSettingsPanel({
    now: () => nowValue,
    settingsSet: 'PENDING',
  })
  elements(settingsSectionByKey(panel, 'limits.maxConcurrentImplementations'))
    .find((node) => hasClass(node, 'settings-step-plus'))
    .click()
  await flush()
  elements(settingsSectionByKey(panel, 'limits.maxConcurrentImplementations'))
    .find((node) => hasClass(node, 'settings-save'))
    .click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush()
  assert.equal(panel.settingsSetRequests.length, 1)
  const controls = elements(panel.dom.content)
  const stepButtons = controls.filter((node) => hasClass(node, 'settings-step'))
  const optionButtons = controls.filter((node) => hasClass(node, 'settings-option'))
  const saveButtons = controls.filter((node) => hasClass(node, 'settings-save'))
  const pauseButtons = controls.filter((node) => hasClass(node, 'settings-pause-start'))
  assert.ok(stepButtons.length > 0)
  assert.ok(optionButtons.length > 0)
  assert.ok(saveButtons.length > 0)
  assert.deepEqual(pauseButtons.map((node) => node.textContent), ['1 hour', '4 hours', '12 hours'])
  for (const node of [...stepButtons, ...optionButtons, ...saveButtons, ...pauseButtons]) {
    assert.equal(node.disabled, true)
  }
  assert.equal(panel.dom.refresh.disabled, false)

  let pauseNow = Date.parse('2026-02-01T12:00:00Z')
  const ownerPanel = await openSettingsPanel({
    snapshot: pauseSnapshot('owner'),
    now: () => pauseNow,
    pauseRun: 'PENDING',
  })
  const end = elements(ownerPanel.dom.content).find((node) => hasClass(node, 'settings-pause-end'))
  assert.ok(end)
  end.click()
  await flush()
  pauseNow += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(ownerPanel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush()
  assert.equal(ownerPanel.pauseRequests.length, 1)
  const endAfter = elements(ownerPanel.dom.content).find((node) => hasClass(node, 'settings-pause-end'))
  assert.ok(endAfter)
  assert.equal(endAfter.disabled, true)
})

test('an open Settings page redraws when the status turns stale and keeps focus', async () => {
  let now = Date.parse('2026-02-01T12:00:00Z')
  const intervals = []
  const panel = await startPanel({
    payload: okPayload(settingsSnapshot()),
    settingsRead: { state: 'ok', actionsEnabled: true, settings: settingsRows() },
    now: () => now,
    setInterval: function (fn, ms) {
      intervals.push({ fn, ms })
      return 1
    },
  })
  panel.dom.openSettings.click()
  await flush(3)
  assert.equal(intervals.length, 1)
  const pauseSection = () =>
    elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.match(pauseSection().textContent, /New work is not paused/)
  const focusedBefore = focusNodeInContent(panel, 'settings-back')
  assert.ok(focusedBefore)
  focusedBefore.focus()
  assert.equal(panel.dom.document.activeElement, focusedBefore)
  now += 11 * 60 * 1000
  intervals[0].fn()
  await flush()
  assert.match(pauseSection().textContent, /The pause state is unknown\./)
  assert.ok(
    elements(pauseSection()).some(
      (node) => hasClass(node, 'settings-pause-refresh') && node.textContent === 'Refresh',
    ),
  )
  assert.equal(
    elements(pauseSection()).some((node) => hasClass(node, 'settings-pause-start')),
    false,
  )
  const focusedAfter = panel.dom.document.activeElement
  assert.ok(focusedAfter)
  assert.equal(focusedAfter.getAttribute('data-focus-id'), 'settings-back')
  assert.notEqual(focusedAfter, focusedBefore)
})

test('a pause confirmation closed by a stale status moves lost focus to the pause title and says why', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const message = 'The question was closed and nothing was changed. The pause state is unknown.'
  async function run({ surface, owner, opener, focusId }) {
    let now = Date.parse('2026-02-01T12:00:00Z')
    const intervals = []
    const panel = await openSettingsPanel({
      surface,
      ...(owner ? { snapshot: pauseSnapshot('owner') } : {}),
      now: () => now,
      setInterval: function (fn, ms) {
        intervals.push({ fn, ms })
        return 1
      },
    })
    if (opener === 'settings-save') {
      elements(panel.dom.content).find((node) => hasClass(node, 'settings-step-plus')).click()
      await flush()
    }
    elements(panel.dom.content).find((node) => hasClass(node, opener)).click()
    await flush()
    assert.equal(
      panel.dom.document.activeElement.getAttribute('data-focus-id'),
      'settings-confirm-heading',
    )
    focusNodeInContent(panel, focusId).focus()
    now += 11 * 60 * 1000
    intervals[0].fn()
    await flush()
    return {
      panel,
      open: elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')),
      focused: panel.dom.document.activeElement.getAttribute('data-focus-id'),
      said: panel.dom.sessionStatus.textContent,
    }
  }
  for (const surface of ['panel', 'editor']) {
    for (const focusId of ['settings-confirm-heading', 'settings-confirm-cancel']) {
      for (const owner of [false, true]) {
        const opener = owner ? 'settings-pause-end' : 'settings-pause-start'
        const result = await run({ surface, owner, opener, focusId })
        const label = [surface, focusId, opener].join(' ')
        assert.equal(result.open, false, label)
        assert.equal(result.focused, 'settings-pause-title', label)
        assert.equal(result.said, message, label)
        assert.equal(result.panel.pauseRequests.length, 0, label)
      }
    }
    const elsewhere = await run({
      surface,
      opener: 'settings-pause-start',
      focusId: 'settings-back',
    })
    assert.equal(elsewhere.open, false)
    assert.equal(elsewhere.focused, 'settings-back')
    assert.equal(elsewhere.said, message)
    const setting = await run({
      surface,
      opener: 'settings-save',
      focusId: 'settings-confirm-heading',
    })
    assert.equal(setting.open, true)
    assert.equal(setting.focused, 'settings-confirm-heading')
    assert.notEqual(setting.said, message)
  }
})

test('settings off shows one line and plain values, unsupported shows update and hide actions', async () => {
  const off = await openSettingsPanel({
    settingsRead: { state: 'ok', actionsEnabled: false, settings: settingsRows() },
  })
  assert.equal(
    off.dom.content.textContent.includes('Changing settings from the dashboard is off'),
    true,
  )
  assert.equal(off.dom.content.textContent.includes('Update the factory to use this'), false)
  assert.equal(
    elements(off.dom.content).some(
      (node) => hasClass(node, 'settings-option') || hasClass(node, 'settings-step') || hasClass(node, 'settings-save'),
    ),
    false,
  )
  assert.equal(off.dom.content.textContent.includes('5 tickets'), true)

  const unsupported = await openSettingsPanel({
    settingsRead: { state: 'unsupported', actionsEnabled: false, settings: [] },
  })
  assert.equal(unsupported.dom.content.textContent.includes('Update the factory to use this'), true)
  assert.equal(unsupported.dom.content.textContent.includes('Changing settings from the dashboard is off'), false)
  assert.equal(unsupported.settingsRequests.length, 1)
})

test('a setting change takes two presses, keeps focus and delay across redraws and is sent once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let releaseSet
  const pendingSet = new Promise((resolve) => {
    releaseSet = resolve
  })
  const refreshed = settingsRows({
    rowPatch(row) {
      if (row.key === 'limits.maxConcurrentImplementations') return { value: 6, effective: 6 }
      return null
    },
  })
  const panel = await openSettingsPanel({
    now: () => nowValue,
    settingsSet: () => pendingSet,
  })
  const row = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  const plus = elements(row).find((node) => hasClass(node, 'settings-step-plus'))
  assert.ok(plus)
  plus.focus()
  plus.click()
  await flush()
  assert.equal(panel.settingsSetRequests.length, 0)
  const save = elements(settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')).find(
    (node) => hasClass(node, 'settings-save'),
  )
  assert.ok(save)
  save.click()
  await flush()
  assert.equal(panel.settingsSetRequests.length, 0)
  const confirm = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm'))
  assert.ok(confirm)
  assert.match(confirm.textContent, /The factory may work on up to 6 tickets at once, up from 5\. This can cost more\./)
  assert.match(confirm.textContent, /Tickets waiting for approval or merging count too\./)
  const heading = focusNodeInContent(panel, 'settings-confirm-heading')
  assert.equal(panel.dom.document.activeElement, heading)
  const confirmButton = elements(confirm).find((node) => hasClass(node, 'settings-confirm-button'))
  assert.equal(confirmButton.disabled, true)
  confirmButton.click()
  await flush()
  assert.equal(panel.settingsSetRequests.length, 0)

  nowValue += 400
  t.mock.timers.tick(400)
  panel.handlers['status.changed'](okPayload(settingsSnapshot()))
  await flush()
  assert.equal(panel.dom.document.activeElement, focusNodeInContent(panel, 'settings-confirm-heading'))
  const confirmAfterRedraw = elements(panel.dom.content).find((node) =>
    hasClass(node, 'settings-confirm-button'),
  )
  assert.equal(confirmAfterRedraw.disabled, true)
  nowValue += 600
  t.mock.timers.tick(600)
  await flush()
  const readyButton = elements(panel.dom.content).find((node) =>
    hasClass(node, 'settings-confirm-button'),
  )
  assert.equal(readyButton.disabled, false)
  readyButton.click()
  readyButton.click()
  await flush()
  assert.equal(panel.settingsSetRequests.length, 1)
  assert.deepEqual(panel.settingsSetRequests[0].args, {
    key: 'limits.maxConcurrentImplementations',
    repository: null,
    next: '6',
    shown: '5',
  })
  assert.equal(panel.settingsSetRequests[0].options.timeoutMs, 180000)
  const sending = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-cancel'))
  assert.equal(sending.disabled, true)
  panel.handlers['status.changed'](okPayload(settingsSnapshot()))
  await flush()
  releaseSet({ state: 'ok', actionsEnabled: true, settings: refreshed })
  await flush(4)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')),
    false,
  )
  const after = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  assert.match(after.textContent, /6 tickets/)
  assert.equal(elements(after).some((node) => hasClass(node, 'settings-save')), false)
})

test('Cancel, Escape, closing and reopening send nothing and a refusal shows fixed text and current rows', async () => {
  const panel = await openSettingsPanel({
    settingsSet: {
      state: 'value-changed',
      actionsEnabled: true,
      settings: settingsRows(),
    },
    now: () => Date.parse('2026-02-01T12:00:00Z'),
  })
  const row = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  elements(row).find((node) => hasClass(node, 'settings-step-plus')).click()
  await flush()
  elements(settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')).find((node) => hasClass(node, 'settings-save')).click()
  await flush()
  const confirm = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm'))
  confirm.dispatchEvent('keydown', { type: 'keydown', key: 'Escape', preventDefault() {} })
  await flush()
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')), false)
  assert.equal(panel.settingsSetRequests.length, 0)
  assert.equal(panel.dom.document.activeElement, focusNodeInContent(panel, 'settings-save|limits.maxConcurrentImplementations|'))

  buttonByTextIn(panel.dom.content, 'Back').click()
  await flush(2)
  panel.dom.openSettings.click()
  await flush(3)
  assert.equal(panel.settingsSetRequests.length, 0)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')), false)

  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const refused = await openSettingsPanel({
    now: () => nowValue,
    settingsSet: {
      state: 'locked',
      actionsEnabled: true,
      settings: settingsRows(),
    },
  })
  elements(settingsSectionByKey(refused, 'limits.maxConcurrentImplementations')).find((node) => hasClass(node, 'settings-step-plus')).click()
  await flush()
  elements(settingsSectionByKey(refused, 'limits.maxConcurrentImplementations')).find((node) => hasClass(node, 'settings-save')).click()
  await flush()
  nowValue += 1000
  const confirmButton = elements(refused.dom.content).find((node) => hasClass(node, 'settings-confirm-button'))
  confirmButton.click()
  await flush(4)
  const notice = elements(refused.dom.content).find((node) => hasClass(node, 'settings-message'))
  assert.ok(notice)
  assert.equal(notice.textContent, 'Merging in this project cannot be changed here.')
  assert.ok(notice.textContent.includes('invented command') === false)
  const currentRow = settingsSectionByKey(refused, 'limits.maxConcurrentImplementations')
  assert.match(currentRow.textContent, /5 tickets/)

  const failedRead = await openSettingsPanel({
    now: () => nowValue,
    settingsSet: { state: 'value-changed', actionsEnabled: false, settings: null },
  })
  elements(settingsSectionByKey(failedRead, 'limits.maxConcurrentImplementations')).find((node) => hasClass(node, 'settings-step-plus')).click()
  await flush()
  elements(settingsSectionByKey(failedRead, 'limits.maxConcurrentImplementations')).find((node) => hasClass(node, 'settings-save')).click()
  await flush()
  nowValue += 1000
  elements(failedRead.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush(4)
  const failedNotice = elements(failedRead.dom.content).find((node) => hasClass(node, 'settings-message'))
  assert.ok(failedNotice.textContent.includes('This setting was changed somewhere else'))
  assert.ok(failedNotice.textContent.includes('The current value could not be read'))
  assert.equal(failedRead.dom.content.textContent.includes('5 tickets'), false)
})

function pauseSnapshot(owner, expiresAt = '2099-01-15T13:00:00Z', extra = {}) {
  return settingsSnapshot({
    factory: {
      intakePause: {
        owner,
        reason: 'invented pause reason',
        setAt: '2099-01-15T08:00:00Z',
        expiresAt,
      },
      ...extra,
    },
  })
}

test('pause new work offers 1, 4 and 12 hours, needs two presses, sends once and shows the new end time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openSettingsPanel({ now: () => nowValue })
  const pauseSection = () => elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.ok(pauseSection())
  assert.match(pauseSection().textContent, /New work is not paused/)
  const startButtons = elements(pauseSection()).filter((node) => hasClass(node, 'settings-pause-start'))
  assert.deepEqual(startButtons.map((node) => node.textContent), ['1 hour', '4 hours', '12 hours'])
  startButtons[0].click()
  await flush()
  assert.equal(panel.pauseRequests.length, 0)
  const confirm = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm'))
  assert.ok(confirm)
  assert.match(
    confirm.textContent,
    /No new tickets or ideas start for 1 hour\. Running work, reviews, fixes and approved merges continue\./,
  )
  const confirmButton = elements(confirm).find((node) => hasClass(node, 'settings-confirm-button'))
  assert.equal(confirmButton.disabled, true)
  confirmButton.click()
  await flush()
  assert.equal(panel.pauseRequests.length, 0)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  const ready = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-button'))
  assert.equal(ready.disabled, false)
  ready.click()
  ready.click()
  await flush()
  assert.equal(panel.pauseRequests.length, 1)
  assert.deepEqual(panel.pauseRequests[0].args, { action: 'start', hours: 1 })
  assert.equal(panel.pauseRequests[0].options.timeoutMs, 180000)
  panel.handlers['status.changed'](okPayload(pauseSnapshot('owner', '2099-01-15T13:00:00Z')))
  await flush(3)
  const ownerText = pauseSection().textContent
  assert.match(ownerText, /New work is paused until /)
  assert.match(ownerText, /End the pause/)
  const durationButtons = elements(pauseSection()).filter((node) => hasClass(node, 'settings-pause-start'))
  assert.equal(durationButtons.length, 0)
  assert.equal(ownerText.includes('invented pause reason'), false)
})

test('cancel, escape, closing and reopening never send a pause and double press is ignored', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openSettingsPanel({ now: () => nowValue })
  const pauseSection = () => elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')).click()
  await flush()
  const cancel = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-cancel'))
  cancel.click()
  await flush()
  assert.equal(panel.pauseRequests.length, 0)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')), false)

  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')).click()
  await flush()
  const confirmWrap = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm'))
  confirmWrap.dispatchEvent('keydown', { type: 'keydown', key: 'Escape', preventDefault() {} })
  await flush()
  assert.equal(panel.pauseRequests.length, 0)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')), false)

  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')).click()
  await flush()
  buttonByTextIn(panel.dom.content, 'Back').click()
  await flush(2)
  assert.equal(panel.pauseRequests.length, 0)
  panel.dom.openSettings.click()
  await flush(3)
  assert.equal(panel.pauseRequests.length, 0)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')), false)
})

test('the owners own pause offers only End the pause and needs the second press once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openSettingsPanel({
    snapshot: pauseSnapshot('owner'),
    now: () => nowValue,
  })
  const pauseSection = () => elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.match(pauseSection().textContent, /New work is paused until /)
  assert.equal(elements(pauseSection()).some((node) => hasClass(node, 'settings-pause-start')), false)
  const end = elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-end'))
  assert.ok(end)
  end.click()
  await flush()
  assert.equal(panel.pauseRequests.length, 0)
  const confirm = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm'))
  assert.match(confirm.textContent, /New tickets and ideas can start again\. This can start paid work\./)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  const confirmButton = elements(confirm).find((node) => hasClass(node, 'settings-confirm-button'))
  // The old node was replaced by the redraw; find the live button.
  const liveConfirm = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-button'))
  assert.ok(liveConfirm || confirmButton)
  liveConfirm.click()
  await flush()
  assert.equal(panel.pauseRequests.length, 1)
  assert.deepEqual(panel.pauseRequests[0].args, { action: 'stop' })
  panel.handlers['status.changed'](okPayload(settingsSnapshot()))
  await flush(3)
  assert.match(pauseSection().textContent, /New work is not paused/)
})

test('update and other owner pauses show who and until when with no buttons and missing data shows update', async () => {
  const update = await openSettingsPanel({ snapshot: pauseSnapshot('orca-factory-update:abc') })
  const updatePause = elements(update.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.match(
    updatePause.textContent,
    /New work is paused by a factory update until .*\. It ends by itself\./,
  )
  assert.equal(elements(updatePause).some((node) => node.tagName === 'BUTTON'), false)

  const other = await openSettingsPanel({ snapshot: pauseSnapshot('someone-else') })
  const otherPause = elements(other.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.match(
    otherPause.textContent,
    /New work is paused by something else until .*\. It ends by itself\./,
  )
  assert.equal(otherPause.textContent.includes('someone-else'), false)
  assert.equal(elements(otherPause).some((node) => node.tagName === 'BUTTON'), false)

  const unknownShaped = await openSettingsPanel({
    snapshot: pauseSnapshot(null, null),
  })
  const unknownPause = elements(unknownShaped.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.match(unknownPause.textContent, /The pause state is unknown\./)
  assert.ok(elements(unknownPause).some((node) => hasClass(node, 'settings-pause-refresh')))
  assert.equal(elements(unknownPause).some((node) => hasClass(node, 'settings-pause-start')), false)

  const unsupported = await openSettingsPanel({
    snapshot: settingsSnapshot({ factory: { intakePauseSupported: false, intakePause: null } }),
  })
  const unsupportedPause = elements(unsupported.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.equal(unsupportedPause.textContent.includes('Update the factory to use this'), true)
  assert.equal(elements(unsupportedPause).some((node) => node.tagName === 'BUTTON'), false)
})

test('a missing owner-pause command shows update, pause still works when settings are off and pauses show on list and board', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openSettingsPanel({
    now: () => nowValue,
    pauseRun: { state: 'missing-command', pauseStateRead: true },
  })
  const pauseSection = () => elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')).click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush(4)
  assert.equal(pauseSection().textContent.includes('Update the factory to use this'), true)

  const off = await openSettingsPanel({
    settingsRead: { state: 'ok', actionsEnabled: false, settings: settingsRows() },
  })
  const offPause = elements(off.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.equal(elements(offPause).some((node) => hasClass(node, 'settings-pause-start')), true)
  assert.equal(off.dom.content.textContent.includes('Changing settings from the dashboard is off'), true)

  const list = await startPanel({ payload: okPayload(pauseSnapshot('owner')) })
  assert.match(list.dom.content.textContent, /New work is paused until /)
  const board = await startPanel({
    payload: okPayload(pauseSnapshot('owner')),
    surface: 'editor',
  })
  assert.match(board.dom.content.textContent, /New work is paused until /)
})

test('unknown or stale status shows an unknown pause state with Refresh and no pause buttons', async () => {
  const snapshot = settingsSnapshot()
  const stalePayload = {
    state: 'timed-out',
    reason: 'timeout',
    readAt: '2026-02-01T12:10:00Z',
    snapshot: null,
    lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
  }
  const panel = await startPanel({
    payload: stalePayload,
    settingsRead: { state: 'ok', actionsEnabled: true, settings: settingsRows() },
    now: () => Date.parse('2026-02-01T12:20:00Z'),
  })
  panel.dom.openSettings.click()
  await flush(3)
  const pause = elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.match(pause.textContent, /The pause state is unknown\./)
  assert.ok(elements(pause).some((node) => node.textContent === 'Refresh'))
  assert.equal(elements(pause).some((node) => hasClass(node, 'settings-pause-start')), false)
})

test('the expiry timer drops an active pause and reads the status again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const expires = '2026-02-01T12:01:00Z'
  const paused = pauseSnapshot('owner', expires)
  const cleared = settingsSnapshot()
  const panel = await startPanel({
    payloads: [okPayload(paused), okPayload(cleared)],
    settingsRead: { state: 'ok', actionsEnabled: true, settings: settingsRows() },
    now: () => nowValue,
  })
  panel.dom.openSettings.click()
  await flush(3)
  const pauseSection = () => elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.match(pauseSection().textContent, /New work is paused until /)
  const statusBefore = panel.requests.filter((item) => item.method === 'status.read').length
  nowValue += 60 * 1000
  t.mock.timers.tick(60 * 1000)
  await flush(4)
  assert.match(pauseSection().textContent, /New work is not paused/)
  assert.ok(panel.requests.filter((item) => item.method === 'status.read').length > statusBefore)
})

test('demo settings and pause states render without a worker and with hostile text as plain text', async () => {
  async function demo(search) {
    const panel = await startPanel({
      noOrca: true,
      location: { protocol: 'https:', search },
    })
    await flush(3)
    return panel
  }
  const standard = await demo('?demo=1&width=320&page=settings')
  assert.equal(standard.requests.length, 0)
  assert.ok(elements(standard.dom.content).some((node) => hasClass(node, 'settings-page')))
  assert.match(standard.dom.content.textContent, /Pause new work/)
  assert.match(standard.dom.content.textContent, /Whole factory/)
  assert.match(standard.dom.content.textContent, /Example App/)
  assert.equal(standard.dom.content.textContent.includes('New work is not paused'), true)

  const off = await demo('?demo=1&page=settings&state=settings-off')
  assert.equal(off.dom.content.textContent.includes('Changing settings from the dashboard is off'), true)
  assert.equal(off.dom.content.textContent.includes('Update the factory to use this'), false)

  const unsupported = await demo('?demo=1&page=settings&state=settings-unsupported')
  assert.equal(unsupported.dom.content.textContent.includes('Update the factory to use this'), true)

  const confirm = await demo('?demo=1&page=settings&state=settings-confirm')
  const confirmNode = elements(confirm.dom.content).find((node) => hasClass(node, 'settings-confirm'))
  assert.ok(confirmNode)
  assert.match(confirmNode.textContent, /Are you sure\?/)
  assert.match(confirmNode.textContent, /up from 5/)

  const refused = await demo('?demo=1&page=settings&state=settings-refused')
  assert.equal(
    refused.dom.content.textContent.includes(
      'This setting was changed somewhere else. Look at the current value and try again.',
    ),
    true,
  )

  const locked = await demo('?demo=1&page=settings&state=settings-locked')
  assert.equal(locked.dom.content.textContent.includes('Always merged by hand'), true)

  const pauseOwner = await demo('?demo=1&page=settings&state=pause-owner')
  assert.equal(pauseOwner.dom.content.textContent.includes('End the pause'), true)
  const pauseUpdate = await demo('?demo=1&page=settings&state=pause-update')
  assert.match(
    pauseUpdate.dom.content.textContent,
    /New work is paused by a factory update until /,
  )
  const pauseUnsupported = await demo('?demo=1&page=settings&state=pause-unsupported')
  const pauseSection = elements(pauseUnsupported.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.equal(pauseSection.textContent.includes('Update the factory to use this'), true)

  const notice = await demo('?demo=1&width=320&state=pause-owner')
  assert.match(notice.dom.content.textContent, /New work is paused until /)
  for (const panel of [standard, off, unsupported, confirm, refused, locked, pauseOwner, pauseUpdate, notice]) {
    assert.equal(panel.requests.length, 0)
  }
})

test('a pause confirmation is discarded when its branch is not rendered and controls work again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = settingsSnapshot()
  const panel = await openSettingsPanel({ now: () => nowValue })
  const pauseSection = () => elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')).click()
  await flush()
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')))
  nowValue += 20 * 60 * 1000
  panel.handlers['status.changed']({
    state: 'timed-out',
    reason: 'timeout',
    readAt: '2026-02-01T12:10:00Z',
    snapshot: null,
    lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
  })
  await flush(2)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')),
    false,
  )
  assert.match(pauseSection().textContent, /The pause state is unknown\./)
  const row = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  elements(row).find((node) => hasClass(node, 'settings-step-plus')).click()
  await flush()
  const after = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  assert.match(after.textContent, /6 tickets/)
  elements(after).find((node) => hasClass(node, 'settings-save')).click()
  await flush()
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')))
  elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-cancel')).click()
  await flush()
  panel.handlers['status.changed'](okPayload(snapshot))
  await flush(2)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')),
    false,
  )

  nowValue = Date.parse('2026-02-01T12:00:00Z')
  const ownerPanel = await openSettingsPanel({ now: () => nowValue })
  const ownerPause = () => elements(ownerPanel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(ownerPause()).find((node) => hasClass(node, 'settings-pause-start')).click()
  await flush()
  assert.ok(elements(ownerPanel.dom.content).some((node) => hasClass(node, 'settings-confirm')))
  ownerPanel.handlers['status.changed'](okPayload(pauseSnapshot('owner', '2099-01-15T13:00:00Z')))
  await flush(2)
  assert.equal(
    elements(ownerPanel.dom.content).some((node) => hasClass(node, 'settings-confirm')),
    false,
  )
  assert.match(ownerPause().textContent, /End the pause/)
  elements(ownerPause()).find((node) => hasClass(node, 'settings-pause-end')).click()
  await flush()
  const endConfirm = elements(ownerPanel.dom.content).find((node) => hasClass(node, 'settings-confirm'))
  assert.ok(endConfirm)
  assert.match(endConfirm.textContent, /New tickets and ideas can start again/)
})

test('an owner pause that arrives while the 1 hour confirmation is open leaves End the pause enabled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openSettingsPanel({ now: () => nowValue })
  const pauseSection = () => elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')).click()
  await flush()
  const confirm = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm'))
  assert.ok(confirm)
  assert.match(confirm.textContent, /No new tickets or ideas start for 1 hour\./)
  panel.handlers['status.changed'](okPayload(pauseSnapshot('owner', '2099-01-15T13:00:00Z')))
  await flush(2)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')),
    false,
  )
  const end = elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-end'))
  assert.ok(end)
  assert.equal(end.disabled, false)
})

test('the pause ending while the End the pause confirmation is open leaves the duration buttons enabled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openSettingsPanel({
    snapshot: pauseSnapshot('owner'),
    now: () => nowValue,
  })
  const pauseSection = () => elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-end')).click()
  await flush()
  const confirm = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm'))
  assert.ok(confirm)
  assert.match(confirm.textContent, /New tickets and ideas can start again\./)
  panel.handlers['status.changed'](okPayload(settingsSnapshot()))
  await flush(2)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')),
    false,
  )
  const startButtons = elements(pauseSection()).filter((node) =>
    hasClass(node, 'settings-pause-start'),
  )
  assert.deepEqual(
    startButtons.map((node) => node.textContent),
    ['1 hour', '4 hours', '12 hours'],
  )
  for (const button of startButtons) assert.equal(button.disabled, false)
})

test('a pending change keeps its answer across Back and reopen and never closes another confirmation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const panel = await openSettingsPanel({
    now: () => nowValue,
    settingsSet: () => pending.promise,
  })
  elements(settingsSectionByKey(panel, 'limits.maxConcurrentImplementations'))
    .find((node) => hasClass(node, 'settings-step-plus'))
    .click()
  await flush()
  elements(settingsSectionByKey(panel, 'limits.maxConcurrentImplementations'))
    .find((node) => hasClass(node, 'settings-save'))
    .click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush()
  assert.equal(panel.settingsSetRequests.length, 1)
  buttonByTextIn(panel.dom.content, 'Back').click()
  await flush(2)
  panel.dom.openSettings.click()
  await flush(3)
  const pauseStart = elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause-start'))
  assert.ok(pauseStart)
  pauseStart.click()
  await flush()
  assert.equal(panel.pauseRequests.length, 0)
  assert.equal(
    elements(panel.dom.content).some(
      (node) =>
        hasClass(node, 'settings-confirm') &&
        /No new tickets or ideas start/.test(node.textContent),
    ),
    false,
  )
  pending.resolve({ state: 'locked', actionsEnabled: true, settings: settingsRows() })
  await flush(4)
  const notice = elements(panel.dom.content).find((node) => hasClass(node, 'settings-message'))
  assert.ok(notice)
  assert.equal(notice.textContent, 'Merging in this project cannot be changed here.')
  const pausedButton = elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause-start'))
  pausedButton.click()
  await flush()
  const confirms = elements(panel.dom.content).filter((node) => hasClass(node, 'settings-confirm'))
  assert.equal(confirms.length, 1)
  assert.match(confirms[0].textContent, /No new tickets or ideas start for 1 hour\./)

  const closedPending = deferred()
  const closedPanel = await openSettingsPanel({
    now: () => nowValue,
    settingsSet: () => closedPending.promise,
  })
  elements(settingsSectionByKey(closedPanel, 'limits.maxConcurrentImplementations'))
    .find((node) => hasClass(node, 'settings-step-plus'))
    .click()
  await flush()
  elements(settingsSectionByKey(closedPanel, 'limits.maxConcurrentImplementations'))
    .find((node) => hasClass(node, 'settings-save'))
    .click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(closedPanel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush()
  buttonByTextIn(closedPanel.dom.content, 'Back').click()
  await flush(2)
  closedPending.resolve({ state: 'locked', actionsEnabled: true, settings: settingsRows() })
  await flush(4)
  closedPanel.dom.openSettings.click()
  await flush(3)
  const reopenedNotice = elements(closedPanel.dom.content).find((node) => hasClass(node, 'settings-message'))
  assert.ok(reopenedNotice)
  assert.equal(reopenedNotice.textContent, 'Merging in this project cannot be changed here.')
  assert.equal(
    elements(closedPanel.dom.content).some((node) => hasClass(node, 'settings-confirm')),
    false,
  )
})

test('a busy pause refusal shows the busy text and keeps the known state', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openSettingsPanel({
    now: () => nowValue,
    pauseRun: { state: 'busy', pauseStateRead: true },
  })
  const pauseSection = () => elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')).click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush(4)
  assert.equal(panel.pauseRequests.length, 1)
  const notice = elements(panel.dom.content).find((node) => hasClass(node, 'settings-message'))
  assert.ok(notice)
  assert.equal(notice.textContent, 'Another change or a factory update is running. Try again in a moment.')
  assert.equal(panel.dom.content.textContent.includes('The pause state is unknown.'), false)
  assert.match(pauseSection().textContent, /New work is not paused/)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')),
    false,
  )

  const ownerPanel = await openSettingsPanel({
    snapshot: pauseSnapshot('owner'),
    now: () => nowValue,
    pauseRun: { state: 'other-pause', pauseStateRead: true },
  })
  const ownerPause = () => elements(ownerPanel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(ownerPause()).find((node) => hasClass(node, 'settings-pause-end')).click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(ownerPanel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush(4)
  const ownerNotice = elements(ownerPanel.dom.content).find((node) => hasClass(node, 'settings-message'))
  assert.ok(ownerNotice)
  assert.equal(ownerNotice.textContent, 'Another pause is active, so nothing was changed.')
  assert.match(ownerPause().textContent, /New work is paused until /)
  assert.equal(ownerPanel.dom.content.textContent.includes('The pause state is unknown.'), false)
})

test('opening settings while a change is running shows busy text instead of a read failure', async () => {
  const panel = await openSettingsPanel({
    settingsRead: { state: 'busy', actionsEnabled: false, settings: [] },
  })
  const text = panel.dom.content.textContent
  assert.equal(text.includes('The factory settings could not be read.'), false)
  assert.equal(text.includes('Another change or a factory update is running. Try again in a moment.'), true)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'settings-reload')))
})

test('settings danger notices have a visible danger style rule', () => {
  assert.match(
    styleSource,
    /\.settings-message\[data-state='danger'\]\s*\{[^}]*color:\s*var\(--sf-danger\)/s,
  )
})

test('settings controls are labelled per row, mark pressed state, keep focus off disabled steps and announce pause results', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const rows = settingsRows({
    rowPatch(row) {
      if (row.key === 'limits.maxConcurrentImplementations') return { value: 2, effective: 2 }
      if (row.key === 'limits.maxRemediationAttempts') return { value: 4, effective: 4 }
      return null
    },
  })
  const panel = await openSettingsPanel({ rows, now: () => nowValue })
  const plusButtons = elements(panel.dom.content).filter((node) => hasClass(node, 'settings-step-plus'))
  const minusButtons = elements(panel.dom.content).filter((node) => hasClass(node, 'settings-step-minus'))
  assert.equal(plusButtons.length, 2)
  assert.equal(minusButtons.length, 2)
  assert.equal(new Set(plusButtons.map((node) => node.getAttribute('aria-label'))).size, 2)
  assert.equal(new Set(minusButtons.map((node) => node.getAttribute('aria-label'))).size, 2)
  for (const node of plusButtons) assert.match(node.getAttribute('aria-label'), /^Increase /)
  for (const node of minusButtons) assert.match(node.getAttribute('aria-label'), /^Decrease /)
  const options = elements(panel.dom.content).filter((node) => hasClass(node, 'settings-option'))
  assert.ok(options.length > 0)
  for (const option of options) {
    assert.ok(['true', 'false'].includes(option.getAttribute('aria-pressed')))
  }
  assert.ok(options.some((node) => node.getAttribute('aria-pressed') === 'true'))
  assert.ok(options.some((node) => node.getAttribute('aria-pressed') === 'false'))

  const dec = elements(settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')).find((node) =>
    hasClass(node, 'settings-step-minus'),
  )
  dec.focus()
  dec.click()
  await flush()
  const ticketAfter = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  assert.equal(elements(ticketAfter).find((node) => hasClass(node, 'settings-step-minus')).disabled, true)
  const focusedAfterDec = panel.dom.document.activeElement
  assert.ok(focusedAfterDec)
  assert.equal(focusedAfterDec.disabled, false)
  assert.ok(elements(ticketAfter).includes(focusedAfterDec))

  const inc = elements(settingsSectionByKey(panel, 'limits.maxRemediationAttempts')).find((node) =>
    hasClass(node, 'settings-step-plus'),
  )
  inc.focus()
  inc.click()
  await flush()
  const fixAfter = settingsSectionByKey(panel, 'limits.maxRemediationAttempts')
  assert.equal(elements(fixAfter).find((node) => hasClass(node, 'settings-step-plus')).disabled, true)
  const focusedAfterInc = panel.dom.document.activeElement
  assert.ok(focusedAfterInc)
  assert.equal(focusedAfterInc.disabled, false)
  assert.ok(elements(fixAfter).includes(focusedAfterInc))

  const pausePanel = await openSettingsPanel({ now: () => nowValue })
  const pauseStart = () =>
    elements(pausePanel.dom.content).find((node) => hasClass(node, 'settings-pause-start'))
  pauseStart().click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(pausePanel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush(4)
  assert.equal(pausePanel.dom.sessionStatus.textContent, 'New work is paused.')

  const endPanel = await openSettingsPanel({
    snapshot: pauseSnapshot('owner'),
    now: () => nowValue,
  })
  elements(endPanel.dom.content).find((node) => hasClass(node, 'settings-pause-end')).click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(endPanel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush(4)
  assert.equal(endPanel.dom.sessionStatus.textContent, 'The pause has ended.')
})

test('two projects with the same repository slug get separate sections and separate choices', async () => {
  const base = settingsRows()
  const rows = [
    base[0],
    base[1],
    { ...base[2], repository: { slug: 'shared', name: 'Alpha One' }, value: false, effective: false },
    { ...base[3], repository: { slug: 'shared', name: 'Alpha One' }, value: 'off', effective: 'off' },
    { ...base[2], repository: { slug: 'shared', name: 'Beta Two' }, value: false, effective: false },
    { ...base[3], repository: { slug: 'shared', name: 'Beta Two' }, value: 'off', effective: 'off' },
  ]
  const panel = await openSettingsPanel({ rows })
  const sections = elements(panel.dom.content).filter((node) => hasClass(node, 'settings-project'))
  assert.equal(sections.length, 2)
  assert.deepEqual(
    sections.map((node) => node.getAttribute('data-project-name')),
    ['Alpha One', 'Beta Two'],
  )
  const betaOption = elements(sections[1])
    .filter((node) => hasClass(node, 'settings-option'))
    .find((node) => node.getAttribute('data-value') === 'always')
  betaOption.click()
  await flush()
  const alphaAfter = elements(panel.dom.content).filter((node) => hasClass(node, 'settings-project'))[0]
  const alphaAlways = elements(alphaAfter)
    .filter((node) => hasClass(node, 'settings-option'))
    .find((node) => node.getAttribute('data-value') === 'always')
  assert.equal(alphaAlways.getAttribute('aria-pressed'), 'false')
  const betaAfter = elements(panel.dom.content).filter((node) => hasClass(node, 'settings-project'))[1]
  const betaAlways = elements(betaAfter)
    .filter((node) => hasClass(node, 'settings-option'))
    .find((node) => node.getAttribute('data-value') === 'always')
  assert.equal(betaAlways.getAttribute('aria-pressed'), 'true')
})

test('a rejected or missing pause answer shows the pause state unknown without start buttons until a fresh status', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  for (const answer of [new Error('lost answer'), null]) {
    nowValue = Date.parse('2026-02-01T12:00:00Z')
    const panel = await openSettingsPanel({
      now: () => nowValue,
      pauseRun: answer,
    })
    const pauseSection = () =>
      elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
    elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')).click()
    await flush()
    nowValue += 1000
    t.mock.timers.tick(1000)
    await flush()
    elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
    await flush(4)
    assert.equal(panel.pauseRequests.length, 1)
    assert.match(pauseSection().textContent, /The pause state is unknown\./)
    assert.equal(
      elements(pauseSection()).some((node) => hasClass(node, 'settings-pause-start')),
      false,
    )
    assert.ok(
      elements(pauseSection()).some((node) => hasClass(node, 'settings-pause-refresh')),
    )
    const notice = elements(panel.dom.content).find((node) => hasClass(node, 'settings-message'))
    assert.ok(notice)
    assert.equal(
      notice.textContent,
      'No clear answer. Check whether new work is paused before you try again.',
    )
    panel.handlers['status.changed'](okPayload(settingsSnapshot()))
    await flush(2)
    assert.match(pauseSection().textContent, /New work is not paused/)
    assert.equal(
      elements(pauseSection()).filter((node) => hasClass(node, 'settings-pause-start')).length,
      3,
    )
  }
})

test('a missing pause answer that arrives after Back is still unknown after Settings reopens', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const panel = await openSettingsPanel({
    now: () => nowValue,
    pauseRun: () => pending.promise,
  })
  const pauseSection = () =>
    elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')).click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush()
  buttonByTextIn(panel.dom.content, 'Back').click()
  await flush(2)
  pending.reject(new Error('lost answer'))
  await flush(4)
  panel.dom.openSettings.click()
  await flush(3)
  assert.match(pauseSection().textContent, /The pause state is unknown\./)
  assert.equal(
    elements(pauseSection()).some((node) => hasClass(node, 'settings-pause-start')),
    false,
  )
  panel.handlers['status.changed'](okPayload(settingsSnapshot()))
  await flush(2)
  assert.match(pauseSection().textContent, /New work is not paused/)
})

test('an open stop confirmation is discarded when the pause expires and other controls work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openSettingsPanel({
    snapshot: pauseSnapshot('owner', '2099-01-15T13:00:00Z'),
    now: () => nowValue,
  })
  const pauseSection = () =>
    elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-end')).click()
  await flush()
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')))
  panel.handlers['status.changed'](okPayload(settingsSnapshot()))
  await flush(2)
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')),
    false,
  )
  assert.match(pauseSection().textContent, /New work is not paused/)
  const starts = elements(pauseSection()).filter((node) => hasClass(node, 'settings-pause-start'))
  assert.equal(starts.length, 3)
  starts[1].click()
  await flush()
  let confirms = elements(panel.dom.content).filter((node) => hasClass(node, 'settings-confirm'))
  assert.equal(confirms.length, 1)
  assert.match(confirms[0].textContent, /No new tickets or ideas start for 4 hours\./)
  elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-cancel')).click()
  await flush()
  const row = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  elements(row).find((node) => hasClass(node, 'settings-step-plus')).click()
  await flush()
  const after = settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')
  assert.match(after.textContent, /6 tickets/)
  elements(after).find((node) => hasClass(node, 'settings-save')).click()
  await flush()
  confirms = elements(panel.dom.content).filter((node) => hasClass(node, 'settings-confirm'))
  assert.equal(confirms.length, 1)
  assert.equal(panel.pauseRequests.length, 0)
  assert.equal(panel.settingsSetRequests.length, 0)
})

test('reopening Settings resets a missing pause command so the owner can retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await openSettingsPanel({
    now: () => nowValue,
    pauseRun: [
      { state: 'missing-command', pauseStateRead: true },
      { state: 'done', pauseStateRead: true },
    ],
  })
  const pauseSection = () =>
    elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')).click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush(4)
  assert.equal(panel.pauseRequests.length, 1)
  assert.match(pauseSection().textContent, /Update the factory to use this/)
  assert.equal(
    elements(pauseSection()).some((node) => hasClass(node, 'settings-pause-start')),
    false,
  )
  buttonByTextIn(panel.dom.content, 'Back').click()
  await flush(2)
  panel.dom.openSettings.click()
  await flush(3)
  assert.equal(
    pauseSection().textContent.includes('Update the factory to use this'),
    false,
  )
  const starts = elements(pauseSection()).filter((node) => hasClass(node, 'settings-pause-start'))
  assert.equal(starts.length, 3)
  starts[0].click()
  await flush()
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush()
  elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-button')).click()
  await flush(4)
  assert.equal(panel.pauseRequests.length, 2)
  assert.deepEqual(panel.pauseRequests[1].args, { action: 'start', hours: 1 })
})

test('compact header has one status line, project filter, Settings and a keyboard Refresh icon button', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1' })] })
  const panel = await startPanel({
    payloads: [okPayload(snapshot), okPayload(snapshot)],
    surface: 'panel',
  })
  const headerNodes = elements(panel.dom.header)
  assert.ok(headerNodes.some((node) => node.tagName === 'H1' && node.textContent === 'Software Factory'))
  assert.equal(headerNodes.some((node) => node.id === 'last-updated'), false)
  assert.equal(panel.dom.statusLine.parentNode, panel.dom.header)
  assert.equal(panel.dom.statusLine.getAttribute('role'), null)
  assert.equal(panel.dom.statusLive.getAttribute('role'), 'status')
  assert.equal(panel.dom.statusLive.parentNode, panel.dom.statusLine)
  assert.equal(panel.dom.statusAge.parentNode, panel.dom.statusLine)
  assert.equal(panel.dom.statusLive.textContent, 'Live')
  assert.equal(panel.dom.statusAge.textContent, ', updated just now')
  assert.equal(panel.dom.statusLine.textContent, 'Live, updated just now')
  assert.equal(panel.dom.statusLine.getAttribute('data-state'), 'ok')
  const dot = elements(panel.dom.statusLine).find((node) => hasClass(node, 'status-dot'))
  assert.ok(dot)
  assert.equal(dot.getAttribute('aria-hidden'), 'true')
  assert.equal(dot.hidden, false)
  assert.equal(panel.dom.filterRow.parentNode, panel.dom.header)
  assert.equal(panel.dom.label.textContent, 'Project')
  assert.equal(panel.dom.select.options[0].textContent, 'All projects')
  assert.equal(headerNodes.includes(panel.dom.openSettings), true)
  assert.equal(headerNodes.includes(panel.dom.refresh), true)
  assert.equal(panel.dom.refresh.tagName, 'BUTTON')
  assert.equal(panel.dom.refresh.type, 'button')
  assert.equal(panel.dom.refresh.getAttribute('title'), 'Refresh')
  assert.equal(panel.dom.refreshGlyph.getAttribute('aria-hidden'), 'true')
  assert.equal(panel.dom.refreshGlyph.textContent, '\u21bb')
  assert.equal(panel.dom.refreshHidden.textContent, 'Refresh')
  assert.equal(panel.dom.refreshHidden.getAttribute('aria-hidden'), null)
  assert.equal(panel.dom.refreshWord.hidden, true)
  assert.equal(panel.dom.refreshWord.getAttribute('aria-hidden'), 'true')
  assert.equal(accessibleName(panel.dom.refresh), 'Refresh')
  assert.equal(panel.dom.refresh.disabled, false)
  panel.dom.refresh.focus()
  assert.equal(panel.dom.document.activeElement, panel.dom.refresh)
  panel.dom.refresh.click()
  await flush()
  const refreshes = panel.requests.filter((item) => item.method === 'status.refresh')
  assert.equal(refreshes.length, 1)
  assert.equal(refreshes[0].options.timeoutMs, 30000)

  const stale = await startPanel({
    payload: {
      state: 'timed-out',
      reason: 'timeout',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: { snapshot, readAt: '2026-02-01T12:00:00Z' },
    },
    now: Date.parse('2026-02-01T12:05:00Z'),
  })
  assert.equal(stale.dom.refreshWord.hidden, false)
  assert.equal(stale.dom.refreshWord.textContent, 'Refresh')
  assert.equal(stale.dom.refreshWord.getAttribute('aria-hidden'), 'true')
  assert.equal(stale.dom.refreshHidden.getAttribute('aria-hidden'), null)
  assert.equal(accessibleName(stale.dom.refresh), 'Refresh')
  assert.equal(stale.dom.statusLive.getAttribute('role'), 'status')
  assert.equal(stale.dom.statusLive.textContent, 'Out of date')
  assert.equal(stale.dom.statusAge.textContent, ', updated 5 minutes ago')
  assert.equal(stale.dom.statusLine.textContent, 'Out of date, updated 5 minutes ago')
})

test('freshness signs say Live, Out of date, Incomplete and unknown in words', () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const live = freshnessKit.freshnessFor(okPayload(baseSnapshot()), now)
  assert.equal(live.signWord, 'Live')
  assert.equal(live.signText, 'Live, updated just now')
  assert.equal(live.statusText, 'Factory status is current.')

  const old = freshnessKit.freshnessFor(
    okPayload(baseSnapshot({ generatedAt: '2026-02-01T11:37:00Z' })),
    now,
  )
  assert.equal(old.stale, true)
  assert.equal(old.signWord, 'Out of date')
  assert.equal(old.signText, 'Out of date, updated 23 minutes ago')

  const incomplete = freshnessKit.freshnessFor(okPayload(baseSnapshot({ sources: null })), now)
  assert.equal(incomplete.signWord, 'Incomplete')
  assert.equal(incomplete.signText, 'Incomplete, updated just now')

  const unknown = freshnessKit.freshnessFor(
    {
      state: 'ok',
      reason: null,
      readAt: null,
      snapshot: baseSnapshot({ generatedAt: null }),
      lastGood: null,
    },
    now,
  )
  assert.equal(unknown.signWord, 'Out of date')
  assert.equal(unknown.signText, 'Out of date, last update time unknown')

  const timedOut = freshnessKit.freshnessFor(
    { state: 'timed-out', reason: 'timeout', readAt: '2026-02-01T12:05:00Z', snapshot: null, lastGood: null },
    now,
  )
  assert.equal(timedOut.signWord, null)
  assert.equal(timedOut.signText, 'The factory status read timed out.')

  const missing = freshnessKit.freshnessFor(
    { state: 'missing-command', reason: 'spawn-failed', readAt: null, snapshot: null, lastGood: null },
    now,
  )
  assert.equal(missing.signWord, null)
  assert.equal(missing.signText, "The factory's status command was not found.")

  const demo = freshnessKit.freshnessFor(
    okPayload(baseSnapshot({ generatedAt: '2026-01-15T10:00:00Z' })),
    now,
    { demo: true },
  )
  assert.equal(demo.signWord, 'Live')
  assert.match(demo.signText, /^Live, updated Jan 15, /)
  assert.doesNotMatch(demo.signText, /ago/)
})

test('a remembered snapshot is drawn while status.read is still waiting', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'CACHE-1' })] })
  const panel = await startPanel({
    payloads: ['PENDING'],
    cachedPayload: okPayload(snapshot),
  })
  assert.ok(titleButtonIn(panel.dom.content, 'CACHE-1'))
  assert.equal(panel.cachedRequests.length, 1)
  assert.equal(panel.cachedRequests[0].options.timeoutMs, 2000)
  assert.equal(panel.requests.filter((item) => item.method === 'status.read').length, 1)
  assert.equal(panel.dom.refresh.disabled, true)
  assert.equal(panel.dom.statusLine.textContent, 'Live, updated just now')
})

test('with no remembered snapshot the loading message stays until status.read answers', async () => {
  const read = deferred()
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'WAIT-1' })] })
  const panel = await startPanel({ payloads: [read.promise] })
  assert.equal(panel.dom.content.textContent, 'Reading factory status...')
  assert.equal(panel.dom.statusLine.textContent, 'Reading factory status...')
  assert.equal(cardsIn(panel.dom.content).length, 0)
  read.resolve(okPayload(snapshot))
  await flush()
  assert.ok(titleButtonIn(panel.dom.content, 'WAIT-1'))
  assert.equal(panel.dom.statusLine.textContent, 'Live, updated just now')
})

test('an old remembered snapshot is marked out of date and a later read replaces it', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const oldSnapshot = baseSnapshot({
    generatedAt: '2026-02-01T11:49:00Z',
    claims: [claim({ issue: 'OLD-1' })],
  })
  const oldPanel = await startPanel({
    payloads: ['PENDING'],
    cachedPayload: okPayload(oldSnapshot),
    now,
  })
  assert.ok(titleButtonIn(oldPanel.dom.content, 'OLD-1'))
  assert.equal(hasClass(oldPanel.dom.document.body, 'stale-data'), true)
  assert.equal(oldPanel.dom.statusLine.textContent, 'Out of date, updated 11 minutes ago')
  assert.equal(oldPanel.dom.refreshWord.hidden, false)

  const read = deferred()
  const firstSnapshot = baseSnapshot({ claims: [claim({ issue: 'FIRST-1' })] })
  const secondSnapshot = baseSnapshot({
    generatedAt: '2026-02-01T12:05:00Z',
    claims: [claim({ issue: 'SECOND-1' })],
  })
  const replaced = await startPanel({
    payloads: [read.promise],
    cachedPayload: okPayload(firstSnapshot),
    now,
  })
  assert.ok(titleButtonIn(replaced.dom.content, 'FIRST-1'))
  read.resolve({
    state: 'ok',
    reason: null,
    readAt: '2026-02-01T12:05:00Z',
    snapshot: secondSnapshot,
    lastGood: { snapshot: secondSnapshot, readAt: '2026-02-01T12:05:00Z' },
  })
  await flush()
  assert.equal(titleButtonIn(replaced.dom.content, 'SECOND-1') !== undefined, true)
  assert.equal(cardByKey(replaced.dom.content, 'FIRST-1'), undefined)
  assert.equal(replaced.dom.statusLine.textContent, 'Live, updated just now')
})

test('Approve stays unavailable on a stale remembered snapshot', async () => {
  const now = Date.parse('2026-02-01T12:00:00Z')
  const snapshot = approveSnapshot({ generatedAt: '2026-02-01T11:40:00Z' })
  const panel = await startPanel({
    payloads: ['PENDING'],
    cachedPayload: okPayload(snapshot),
    now,
    reviewRead: sampleReviewAnswer('AA-1', { prNumber: 42 }),
    reviewRemoteRead: approveRemoteAnswer('AA-1'),
  })
  assert.equal(hasClass(panel.dom.document.body, 'stale-data'), true)
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(4)
  const approve = elements(panel.dom.content).find(
    (node) => node.tagName === 'SECTION' && hasClass(node, 'approve'),
  )
  assert.ok(approve)
  assert.match(approve.textContent, /This data is more than 10 minutes old\. Read the details again\./)
  assert.equal(
    elements(approve).some((node) => node.tagName === 'BUTTON' && node.textContent === 'Approve'),
    false,
  )
  assert.equal(panel.approveRequests.length, 0)
})

test('demo loading and long text states render without a worker', async () => {
  const loading = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&state=loading' },
  })
  assert.equal(loading.dom.demoBanner.hidden, false)
  assert.equal(loading.dom.refresh.disabled, true)
  assert.equal(loading.dom.statusLine.textContent, 'Reading factory status...')
  assert.equal(loading.dom.content.textContent, 'Reading factory status...')
  assert.equal(cardsIn(loading.dom.content).length, 0)

  const longText = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&surface=editor&state=long-text' },
  })
  const cards = cardsIn(longText.dom.content)
  assert.ok(cards.length > 0)
  const longTitle =
    'A very long invented ticket title that keeps going and includes one unbroken word ' +
    'Supercalifragilisticexpialidocious'.repeat(4)
  const titleNode = elements(longText.dom.content).find(
    (node) => hasClass(node, 'title') && node.textContent === longTitle,
  )
  assert.ok(titleNode, 'the full long title is in the card text node')
  assert.match(longText.dom.content.textContent, /Very long role name that keeps going for a while and does not stop/)
  assert.match(longText.dom.content.textContent, /example-project-with-a-very-long-name-that-keeps-going/)
  assert.match(
    styleSource,
    /\.card-meta-row\s+\.role-line,\s*\.card-meta-row\s+\.meta\s*\{[^}]*min-width:\s*0/s,
  )
  assert.match(styleSource, /\.card\s*\{[^}]*overflow-wrap:\s*anywhere/s)
})


test('every claim status keeps its own word next to a matching owner queue reason on list and board', async () => {
  const rows = [
    { status: 'working', stage: 'dev', column: 'building', stateWord: 'Working' },
    { status: 'at-risk', stage: 'qa', column: 'checking', stateWord: 'At risk' },
    { status: 'stuck', stage: 'dev', column: 'building', stateWord: 'Stuck' },
    { status: 'merging', stage: 'merging', column: 'merging', stateWord: 'Merging' },
    { status: 'waiting-reviews', stage: 'review', column: 'checking', stateWord: 'Waiting for review' },
    {
      status: 'waiting-other-work',
      stage: 'spec',
      column: 'planning',
      stateWord: 'Waiting for other work',
    },
    {
      status: 'needs-you-approve-merge',
      stage: 'awaiting-approval',
      column: 'merging',
      stateWord: 'Approve the merge',
    },
    {
      status: 'needs-you-decision',
      stage: 'awaiting-approval',
      column: 'merging',
      stateWord: 'Needs a decision',
    },
    { status: 'needs-you-gave-up', stage: 'dev', column: 'building', stateWord: 'Stopped, needs you' },
    { status: 'requeued', stage: 'fix', column: 'building', stateWord: 'Requeued' },
    { status: 'done', stage: 'done', column: 'other', stateWord: 'Done' },
    {
      status: 'working',
      statusReason: 'handing over to the next worker',
      stage: 'dev',
      column: 'building',
      stateWord: 'Handing over',
      label: 'handing over',
    },
  ]
  assert.deepEqual(
    rows.filter((row) => row.label === undefined).map((row) => row.status).sort(),
    Object.keys(viewModel.STATUS_WORDS).sort(),
  )
  for (const [index, row] of rows.entries()) {
    const key = 'W-' + (index + 1)
    const snapshot = baseSnapshot({
      claims: [
        claim({
          issue: key,
          title: 'Invented owned status ticket',
          repository: 'alpha',
          stage: row.stage,
          status: row.status,
          statusReason: row.statusReason || null,
          needsOwner: false,
        }),
      ],
      ownerQueue: [
        { type: 'decision', issue: key, title: null, since: null, url: null },
      ],
    })
    const expectedWords = [row.stateWord, 'Needs a decision'].filter((word, position, words) => {
      if (words.indexOf(word) !== position) return false
      if (row.column === 'building' && word === 'Working') return false
      if (row.column === 'merging' && word === 'Merging') return false
      return true
    })
    for (const surface of ['panel', 'editor']) {
      const page = await startPanel({ payload: okPayload(snapshot), surface })
      const columnNode =
        surface === 'panel'
          ? listSection(page.dom.content, row.column)
          : boardColumns(page.dom.content).find(
              (column) => column.getAttribute('data-column') === row.column,
            )
      assert.ok(columnNode, `${row.label || row.status} ${surface} column ${row.column}`)
      const card = cardByKey(columnNode, key)
      assert.ok(card, `${row.label || row.status} ${surface} card is in ${row.column}`)
      const words = elements(card)
        .filter((node) => hasClass(node, 'status-word') && !hasClass(node, 'owner-note'))
        .map((node) => node.textContent)
      assert.deepEqual(
        words,
        expectedWords,
        `${row.label || row.status} ${surface} keeps its state word and exact reason`,
      )
      assert.equal(
        elements(card).some(
          (node) =>
            (hasClass(node, 'owner-note') || hasClass(node, 'needs-kind')) &&
            node.textContent === 'Needs the owner',
        ),
        false,
        `${row.label || row.status} ${surface} does not repeat Needs the owner`,
      )
    }
  }
})

test('merge entries keep the state word and exact owner reason next to the line word on list and board', async () => {
  const rows = [
    {
      key: 'STK-1',
      status: 'stuck',
      stage: 'dev',
      mergeStatus: 'waiting',
      expectedWords: ['Waiting', 'Stuck', 'Needs a decision'],
    },
    {
      key: 'RSK-1',
      status: 'at-risk',
      stage: 'qa',
      mergeStatus: 'merging',
      expectedWords: ['Merging now', 'At risk', 'Needs a decision'],
    },
    {
      key: 'REQ-1',
      status: 'requeued',
      stage: 'fix',
      mergeStatus: 'waiting',
      expectedWords: ['Waiting', 'Requeued', 'Needs a decision'],
    },
    {
      key: 'HND-1',
      status: 'working',
      statusReason: 'handing over to the next worker',
      stage: 'dev',
      mergeStatus: 'waiting',
      expectedWords: ['Waiting', 'Handing over', 'Needs a decision'],
    },
    {
      key: 'DUP-1',
      status: 'needs-you-decision',
      stage: 'awaiting-approval',
      mergeStatus: 'waiting',
      expectedWords: ['Waiting', 'Needs a decision'],
    },
  ]
  const snapshot = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: rows.map((row) =>
      claim({
        issue: row.key,
        title: 'Invented merge status ticket ' + row.key,
        repository: 'alpha',
        stage: row.stage,
        status: row.status,
        statusReason: row.statusReason || null,
        needsOwner: false,
      }),
    ),
    ownerQueue: rows.map((row) => ({
      type: 'decision',
      issue: row.key,
      title: null,
      since: null,
      url: null,
    })),
    mergeLine: rows.map((row, index) =>
      mergeLineEntry({
        issue: row.key,
        repository: 'alpha',
        pr: 50 + index,
        place: index + 1,
        status: row.mergeStatus,
      }),
    ),
  })
  for (const surface of ['panel', 'editor']) {
    const page = await startPanel({
      payload: okPayload(snapshot),
      surface,
      now: Date.parse('2026-02-01T12:00:00Z'),
    })
    const section =
      surface === 'panel'
        ? mergeLineSection(page.dom.content)
        : boardColumns(page.dom.content).find(
            (column) => column.getAttribute('data-column') === 'merging',
          )
    assert.ok(section, `${surface} Merging section`)
    for (const row of rows) {
      const card = cardByKey(section, row.key)
      assert.ok(card, `${surface} merge card ${row.key}`)
      const words = elements(card)
        .filter((node) => hasClass(node, 'status-word') && !hasClass(node, 'owner-note'))
        .map((node) => node.textContent)
      assert.deepEqual(words, row.expectedWords, `${surface} merge card ${row.key} words`)
    }
  }
})

test('project filter wording says project in its notice and hidden notes', async () => {
  const snapshot = baseSnapshot({
    features: ['ticket-detail', 'merge-line'],
    claims: [
      claim({ issue: 'AA-1', repository: 'alpha', stage: 'dev', status: 'working' }),
    ],
    ownerQueue: [
      { type: 'decision', issue: 'QQ-1', title: 'Invented queue item', since: null, url: null },
    ],
    mergeLine: [
      mergeLineEntry({ issue: 'MM-1', repository: 'alpha', pr: 5, place: 1, status: 'waiting' }),
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  assert.equal(panel.dom.select.options[0].textContent, 'All projects')
  panel.dom.select.value = 'beta'
  panel.dom.select.dispatchEvent('change')
  assert.match(panel.dom.notices.textContent, /Nothing active in this project\./)
  assert.doesNotMatch(panel.dom.notices.textContent, /repository/i)
  assert.match(
    panel.dom.content.textContent,
    /1 owner queue item is hidden by the project filter\./,
  )
  assert.match(
    panel.dom.content.textContent,
    /1 merge line entry is hidden by the project filter\./,
  )
  assert.doesNotMatch(panel.dom.notices.textContent, /hidden by the repository filter/)
  assert.doesNotMatch(panel.dom.content.textContent, /hidden by the repository filter/)
})

test('the waiting time sentence appears once under the Merging heading in the side panel and wide tab', async () => {
  const sentence = 'Waiting time is counted from when the change was ready for approval.'
  const snapshot = mergeLineSnapshot({ claims: [], ownerQueue: [] })
  const views = [
    { name: 'side panel list', surface: 'panel', board: false },
    { name: 'side panel board', surface: 'panel', board: true },
    { name: 'wide tab', surface: 'editor', board: false },
  ]
  for (const view of views) {
    const page = await startPanel({ payload: okPayload(snapshot), surface: view.surface })
    if (view.board) resizePanelWidth(page, 700)
    const section =
      view.surface === 'panel' && !view.board
        ? listSection(page.dom.content, 'merging')
        : boardColumns(page.dom.content).find(
            (column) => column.getAttribute('data-column') === 'merging',
          )
    assert.ok(section, `${view.name} Merging section`)
    const headings = elements(section).filter((node) => node.tagName === 'H2')
    assert.deepEqual(headings.map((node) => node.textContent), ['Merging'], `${view.name} heading`)
    const notes = elements(section).filter((node) => hasClass(node, 'merge-line-note'))
    assert.equal(notes.length, 1, `${view.name} has one waiting time sentence`)
    assert.equal(notes[0].textContent, sentence, `${view.name} sentence text`)
    assert.equal(
      page.dom.content.textContent.split(sentence).length - 1,
      1,
      `${view.name} shows the sentence once`,
    )
  }
})

test('README documents the four batch demo states, the twelve screenshot targets and the DEV-706 picture decision', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  for (const state of ['batch-select', 'batch-confirm', 'batch-confirm-long', 'batch-result']) {
    assert.match(readme, new RegExp('`&state=' + state + '`'), state + ' demo state')
    assert.match(readme, new RegExp('`' + state + '`'), state + ' demo description')
  }
  const targets = [
    ['panel-batch-select', 'demo=1&width=320&state=batch-select'],
    ['panel-batch-confirm', 'demo=1&width=320&state=batch-confirm'],
    ['panel-batch-confirm-long', 'demo=1&width=320&state=batch-confirm-long'],
    ['panel-batch-result', 'demo=1&width=320&state=batch-result'],
    ['board-batch-select', 'demo=1&surface=editor&state=batch-select'],
    ['board-batch-confirm', 'demo=1&surface=editor&state=batch-confirm'],
  ]
  for (const [name, query] of targets) {
    const line = readme.split('\n').find((item) => item.startsWith('| `' + name + '` |'))
    assert.ok(line, name + ' target row')
    assert.match(line, new RegExp(query.replace(/&/g, '&')), name + ' target query')
  }
  assert.match(readme, /For DEV-706, the owner's decision replaces the general no-pictures rule for this change/)
  assert.match(readme, /twelve demo pictures/)
  assert.match(readme, /`approve\.batch\.run`/)
  assert.match(readme, /`approve\.batch\.read`/)
})

function stepSummary(snapshot, overrides = {}) {
  const model = viewModel.buildViewModel(snapshot, '')
  const ticket = ticketFromModel(model, overrides.issue || 'AA-1')
  assert.ok(ticket)
  return viewModel.ticketSteps(snapshot, ticket)
}

function stepPairs(steps) {
  return steps.map((step) => [step.label, step.state])
}

function queueOnlySnapshot(overrides = {}) {
  return baseSnapshot({
    claims: [],
    ownerQueue: [
      {
        type: 'decision',
        issue: 'QQ-1',
        title: 'Choose the date',
        since: '2026-02-01T11:00:00Z',
        url: 'https://linear.app/example/issue/QQ-1',
      },
    ],
    ...overrides,
  })
}

test('ticketSteps maps each stage group to Now with Done before and To come after', () => {
  const cases = [
    [['claimed', 'triage', 'architect', 'spec'], 0],
    [['dev', 'fix', 'pr-maintenance'], 1],
    [['qa'], 2],
    [['review', 'ci-wait'], 3],
    [['awaiting-approval'], 4],
    [['merge-queue', 'merging'], 5],
  ]
  const labels = ['Planned', 'Built', 'Checked', 'Reviewed', 'Your OK', 'Merged']
  for (const [stages, nowIndex] of cases) {
    for (const stage of stages) {
      const snapshot = baseSnapshot({
        claims: [claim({ issue: 'AA-1', stage, status: 'working' })],
      })
      const steps = stepSummary(snapshot)
      assert.equal(steps.length, 6, stage)
      assert.deepEqual(
        steps.map((step) => step.label),
        labels,
        stage,
      )
      steps.forEach((step, index) => {
        const expected =
          index < nowIndex ? 'Done' : index === nowIndex ? 'Now' : 'To come'
        assert.equal(step.state, expected, `${stage} ${step.label}`)
        assert.equal(step.word, expected, `${stage} ${step.label} word`)
      })
    }
  }
  const ciWait = stepSummary(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          stage: 'ci-wait',
          status: 'waiting-reviews',
          review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
        }),
      ],
    }),
  )
  assert.equal(ciWait[3].label, 'Reviewed')
  assert.equal(ciWait[3].state, 'Now')
  const repair = stepSummary(
    baseSnapshot({ claims: [claim({ issue: 'AA-1', stage: 'fix', status: 'working' })] }),
  )
  assert.deepEqual(stepPairs(repair), [
    ['Planned', 'Done'],
    ['Built', 'Now'],
    ['Checked', 'To come'],
    ['Reviewed', 'To come'],
    ['Your OK', 'To come'],
    ['Merged', 'To come'],
  ])
})

test('ticketSteps marks Merged Done only with recorded merge data and Not known otherwise', () => {
  const doneWithout = stepSummary(
    baseSnapshot({ claims: [claim({ issue: 'AA-1', stage: 'done', status: 'done' })] }),
  )
  assert.equal(doneWithout[5].label, 'Merged')
  assert.equal(doneWithout[5].state, 'Not known')
  assert.equal(doneWithout[0].state, 'Done')

  const recentMerged = stepSummary(
    baseSnapshot({
      claims: [claim({ issue: 'AA-1', stage: 'done', status: 'done' })],
      recent: [{ time: '2026-02-01T11:00:00Z', issue: 'AA-1', type: 'merged' }],
    }),
  )
  assert.equal(recentMerged[5].state, 'Done')

  const stateMerged = stepSummary(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          stage: 'done',
          status: 'done',
          pr: {
            number: 4,
            url: 'https://github.com/example-org/alpha/pull/4',
            state: 'merged',
            checks: 'passing',
          },
        }),
      ],
    }),
  )
  assert.equal(stateMerged[5].state, 'Done')

  const released = stepSummary(
    baseSnapshot({ claims: [claim({ issue: 'AA-1', stage: 'released', status: null })] }),
  )
  assert.deepEqual(
    released.map((step) => step.state),
    ['Not known', 'Not known', 'Not known', 'Not known', 'Not known', 'Not known'],
  )

  const releasedStoppedEarly = stepSummary(
    baseSnapshot({
      claims: [claim({ issue: 'AA-1', stage: 'released', status: 'requeued' })],
      recent: [
        { time: '2026-02-01T11:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'triage' },
      ],
    }),
  )
  assert.deepEqual(
    releasedStoppedEarly.map((step) => step.state),
    ['Not known', 'Not known', 'Not known', 'Not known', 'Not known', 'Not known'],
  )

  const releasedRecentMerged = stepSummary(
    baseSnapshot({
      claims: [claim({ issue: 'AA-1', stage: 'released', status: null })],
      recent: [{ time: '2026-02-01T11:00:00Z', issue: 'AA-1', type: 'merged' }],
    }),
  )
  assert.deepEqual(
    releasedRecentMerged.map((step) => step.state),
    ['Done', 'Done', 'Done', 'Done', 'Done', 'Done'],
  )

  const releasedStateMerged = stepSummary(
    baseSnapshot({
      claims: [
        claim({
          issue: 'AA-1',
          stage: 'released',
          status: null,
          pr: {
            number: 4,
            url: 'https://github.com/example-org/alpha/pull/4',
            state: 'merged',
            checks: 'passing',
          },
        }),
      ],
    }),
  )
  assert.deepEqual(
    releasedStateMerged.map((step) => step.state),
    ['Done', 'Done', 'Done', 'Done', 'Done', 'Done'],
  )

  const releasedOldMergeEntry = stepSummary(
    baseSnapshot({
      claims: [claim({ issue: 'AA-1', stage: 'released', status: null })],
      recent: [
        { time: '2026-01-20T09:00:00Z', issue: 'OTHER-9', type: 'merged' },
        { time: '2026-02-01T11:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'dev' },
      ],
    }),
  )
  assert.deepEqual(
    releasedOldMergeEntry.map((step) => step.state),
    ['Not known', 'Not known', 'Not known', 'Not known', 'Not known', 'Not known'],
  )

  const releasedMissingRecent = stepSummary(
    baseSnapshot({
      claims: [claim({ issue: 'AA-1', stage: 'released', status: null })],
      recent: undefined,
    }),
  )
  assert.deepEqual(
    releasedMissingRecent.map((step) => step.state),
    ['Not known', 'Not known', 'Not known', 'Not known', 'Not known', 'Not known'],
  )

  const doneOldMergeEntry = stepSummary(
    baseSnapshot({
      claims: [claim({ issue: 'AA-1', stage: 'done', status: 'done' })],
      recent: [{ time: '2026-01-20T09:00:00Z', issue: 'OTHER-9', type: 'merged' }],
    }),
  )
  assert.deepEqual(
    doneOldMergeEntry.map((step) => step.state),
    ['Done', 'Done', 'Done', 'Done', 'Done', 'Not known'],
  )

  const unknown = stepSummary(
    baseSnapshot({ claims: [claim({ issue: 'AA-1', stage: 'mystery-stage', status: 'working' })] }),
  )
  assert.deepEqual(
    unknown.map((step) => step.state),
    ['Not known', 'Not known', 'Not known', 'Not known', 'Not known', 'Not known'],
  )

  const ideaModel = viewModel.buildViewModel(
    baseSnapshot({ claims: [claim({ issue: 'AA-1', kind: 'idea', stage: 'spec' })] }),
    '',
  )
  const ideaTicket = ticketFromModel(ideaModel, 'AA-1')
  assert.equal(viewModel.ticketSteps(ideaModel, ideaTicket), null)

  const missingKindModel = viewModel.buildViewModel(
    baseSnapshot({
      claims: [claim({ issue: 'AA-2', kind: null, stage: 'dev', status: 'working' })],
    }),
    '',
  )
  const missingKindTicket = ticketFromModel(missingKindModel, 'AA-2')
  assert.ok(missingKindTicket)
  assert.equal(missingKindTicket.kind, null)
  const missingKindSteps = viewModel.ticketSteps(missingKindModel, missingKindTicket)
  assert.deepEqual(stepPairs(missingKindSteps), [
    ['Planned', 'Not known'],
    ['Built', 'Not known'],
    ['Checked', 'Not known'],
    ['Reviewed', 'Not known'],
    ['Your OK', 'Not known'],
    ['Merged', 'Not known'],
  ])

  const missingKindReleased = viewModel.buildViewModel(
    baseSnapshot({
      claims: [claim({ issue: 'AA-3', kind: null, stage: 'released', status: 'done' })],
      recent: [{ time: '2026-02-01T11:00:00Z', issue: 'AA-3', type: 'merged' }],
    }),
    '',
  )
  const missingKindReleasedTicket = ticketFromModel(missingKindReleased, 'AA-3')
  assert.ok(missingKindReleasedTicket)
  assert.deepEqual(
    stepPairs(viewModel.ticketSteps(missingKindReleased, missingKindReleasedTicket)),
    [
      ['Planned', 'Not known'],
      ['Built', 'Not known'],
      ['Checked', 'Not known'],
      ['Reviewed', 'Not known'],
      ['Your OK', 'Not known'],
      ['Merged', 'Not known'],
    ],
  )
})

test('ticketSteps shows all six steps as Not known for a ticket without a claim', () => {
  const labels = ['Planned', 'Built', 'Checked', 'Reviewed', 'Your OK', 'Merged']
  const snapshots = [
    queueOnlySnapshot(),
    queueOnlySnapshot({ recent: undefined }),
    queueOnlySnapshot({
      ownerQueue: [
        {
          type: 'approve-merge',
          issue: 'QQ-1',
          title: 'Approve the change',
          since: '2026-02-01T11:00:00Z',
          url: 'https://linear.app/example/issue/QQ-1',
        },
      ],
    }),
  ]
  for (const snapshot of snapshots) {
    const model = viewModel.buildViewModel(snapshot, '')
    const ticket = ticketFromModel(model, 'QQ-1')
    assert.ok(ticket)
    assert.equal(ticket.kind, null)
    assert.equal(ticket.stage, null)
    const steps = viewModel.ticketSteps(snapshot, ticket)
    assert.ok(Array.isArray(steps))
    assert.equal(steps.length, 6)
    assert.deepEqual(
      steps.map((step) => step.label),
      labels,
    )
    steps.forEach((step) => {
      assert.equal(step.state, 'Not known')
      assert.equal(step.word, 'Not known')
    })
  }
})

test('the ticket panel shows steps with words, keeps the role list below them and explains missing history or ideas', async () => {
  const snapshot = baseSnapshot({
    claims: [claim({ issue: 'AA-1', title: 'A building ticket', stage: 'dev', status: 'working' })],
    recent: [
      { time: '2026-02-01T11:00:00Z', issue: 'AA-1', type: 'worker_start', stage: 'architect' },
      { time: '2026-02-01T11:30:00Z', issue: 'AA-1', type: 'worker_start', stage: 'spec' },
    ],
  })
  const panel = await startPanel({ payload: okPayload(snapshot), surface: 'panel' })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  const stepItems = elements(details).filter((node) => hasClass(node, 'ticket-step'))
  assert.equal(stepItems.length, 6)
  assert.deepEqual(
    stepItems.map((item) => [
      item.getAttribute('data-step'),
      item.getAttribute('data-step-state'),
      elements(item).find((node) => hasClass(node, 'step-word')).textContent,
    ]),
    [
      ['Planned', 'Done', 'Done'],
      ['Built', 'Now', 'Now'],
      ['Checked', 'To come', 'To come'],
      ['Reviewed', 'To come', 'To come'],
      ['Your OK', 'To come', 'To come'],
      ['Merged', 'To come', 'To come'],
    ],
  )
  const stepsList = elements(details).find((node) => hasClass(node, 'ticket-steps'))
  const rolesList = elements(details).find((node) => hasClass(node, 'roles'))
  assert.ok(stepsList)
  assert.ok(rolesList)
  const allDetailsNodes = elements(details)
  assert.ok(allDetailsNodes.indexOf(stepsList) < allDetailsNodes.indexOf(rolesList))
  assert.match(rolesList.textContent, /estimated|so far/)

  const unknownPanel = await startPanel({
    payload: okPayload(
      baseSnapshot({
        claims: [claim({ issue: 'UNK-1', title: 'Unknown stage', stage: 'mystery', status: 'working' })],
      }),
    ),
  })
  titleButtonIn(unknownPanel.dom.content, 'UNK-1').click()
  await flush(3)
  const unknownDetails = detailsIn(unknownPanel.dom.content)
  assert.match(unknownDetails.textContent, /Earlier steps are not recorded\./)
  const unknownWords = elements(unknownDetails)
    .filter((node) => hasClass(node, 'step-word'))
    .map((node) => node.textContent)
  assert.deepEqual(unknownWords, ['Not known', 'Not known', 'Not known', 'Not known', 'Not known', 'Not known'])

  const ideaPanel = await startPanel({
    payload: okPayload(
      baseSnapshot({
        claims: [
          claim({
            issue: 'IDEA-1',
            title: 'An idea ticket',
            kind: 'idea',
            stage: 'spec',
            status: 'working',
            worker: { role: 'developer', live: true, model: null },
          }),
        ],
      }),
    ),
  })
  titleButtonIn(ideaPanel.dom.content, 'IDEA-1').click()
  await flush(3)
  const ideaDetails = detailsIn(ideaPanel.dom.content)
  assert.equal(elements(ideaDetails).some((node) => hasClass(node, 'ticket-steps')), false)
  assert.match(ideaDetails.textContent, /Developer is working on it/)
  assert.match(ideaDetails.textContent, /Earlier steps are not recorded\./)
})

test('the ticket panel shows all six Not known steps for a ticket without a claim', async () => {
  const panel = await startPanel({ payload: okPayload(queueOnlySnapshot()), surface: 'panel' })
  titleButtonIn(panel.dom.content, 'QQ-1').click()
  await flush(3)
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  const stepsList = elements(details).find((node) => hasClass(node, 'ticket-steps'))
  assert.ok(stepsList)
  const stepItems = elements(stepsList).filter((node) => hasClass(node, 'ticket-step'))
  assert.deepEqual(
    stepItems.map((item) => item.getAttribute('data-step-state')),
    ['Not known', 'Not known', 'Not known', 'Not known', 'Not known', 'Not known'],
  )
  assert.deepEqual(
    stepItems.map((item) => elements(item).find((node) => hasClass(node, 'step-word')).textContent),
    ['Not known', 'Not known', 'Not known', 'Not known', 'Not known', 'Not known'],
  )
  assert.match(details.textContent, /Earlier steps are not recorded\./)
  assert.equal(elements(details).some((node) => hasClass(node, 'ticket-idea-role')), false)
})

test('a ticket without a worker shows the role line once in the ticket panel', async () => {
  const panel = await startPanel({ payload: okPayload(queueOnlySnapshot()), surface: 'panel' })
  titleButtonIn(panel.dom.content, 'QQ-1').click()
  await flush(3)
  const details = detailsIn(panel.dom.content)
  assert.ok(details)
  const matches = details.textContent.match(/No one is working on it/g) || []
  assert.equal(matches.length, 1)
})

test('the ticket panel sections are in order with the links row last and clear missing information', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({
        issue: 'AA-1',
        title: 'A section ticket',
        stage: 'dev',
        status: 'working',
        workspace: { name: null, branch: null },
        pr: { number: null, url: null, state: null, checks: null },
      }),
    ],
  })
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: sampleRemoteAnswer('AA-1', {
      remote: sampleRemoteData({ diff: { files: 3, additions: 42, deletions: 7 } }),
    }),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  const details = detailsIn(panel.dom.content)
  const headings = elements(details)
    .filter((node) => node.tagName === 'H3')
    .map((node) => node.textContent)
  assert.deepEqual(headings, [
    'Needs you and where it is now',
    'What it changes',
    'Checks',
    'Code review',
    'Sessions',
    'Approve',
  ])
  const changes = changesSectionText(panel.dom.content)
  assert.match(changes, /No summary is available yet\./)
  assert.match(changes, /Size of the change: 3 files, 42 additions, 7 deletions/)
  assert.match(changes, /Workspace Not recorded/)
  assert.match(changes, /Branch Not recorded/)
  assert.match(changes, /No pull request yet/)
  const checks = checksSectionText(panel.dom.content)
  const review = reviewSectionText(panel.dom.content)
  assert.ok(details.textContent.indexOf('What it changes') < details.textContent.indexOf('Checks'))
  assert.ok(details.textContent.indexOf('Checks') < details.textContent.indexOf('Code review'))
  assert.ok(checks.length > 0)
  assert.ok(review.length > 0)
  const last = details.children[details.children.length - 1]
  assert.ok(hasClass(last, 'ticket-links-row') || hasClass(last, 'detail-links'))
  assert.match(last.textContent, /Open ticket/)

  const missingPanel = await startPanel({
    payload: okPayload(
      baseSnapshot({
        claims: [claim({ issue: 'MISS-1', title: 'Missing details', stage: 'dev' })],
      }),
    ),
    reviewRead: sampleReviewAnswer('MISS-1'),
    reviewRemoteRead: { state: 'read-failed', issue: 'MISS-1', remote: null, forgeOk: false },
  })
  titleButtonIn(missingPanel.dom.content, 'MISS-1').click()
  await flush(3)
  assert.match(changesSectionText(missingPanel.dom.content), /Size of the change: could not read/)
  assert.match(checksSectionText(missingPanel.dom.content), /Checks: could not read/)
  assert.match(
    checksSectionText(missingPanel.dom.content),
    /Overall checks result: could not read/,
  )
  assert.match(changesSectionText(missingPanel.dom.content), /No pull request yet/)
})

test('the Checks section keeps every state word and only Pass carries the passed mark or success tone', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1', title: 'Checks ticket', stage: 'dev' })] })
  const panel = await startPanel({
    payload: okPayload(snapshot),
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: sampleRemoteAnswer('AA-1', {
      remote: sampleRemoteData({
        checksSummary: 'failing',
        checks: [
          { name: 'unit', state: 'pass', at: '2026-02-01T11:00:00Z' },
          { name: 'lint', state: 'fail', at: null },
          { name: 'build', state: 'pending', at: null },
          { name: 'other', state: 'other', at: null },
          { name: 'mystery', state: null, at: null },
        ],
      }),
    }),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  const section = elements(panel.dom.content).find((node) => hasClass(node, 'ticket-checks'))
  assert.ok(section)
  const text = section.textContent
  assert.match(text, /Checks: Failing/)
  assert.match(text, /unit, .*Pass/)
  assert.match(text, /lint, .*Fail/)
  assert.match(text, /build, .*Pending/)
  assert.match(text, /other, Other/)
  assert.match(text, /mystery, State unknown/)
  const marks = elements(section).filter((node) => hasClass(node, 'check-mark'))
  assert.equal(marks.length, 1)
  const states = elements(section).filter((node) => hasClass(node, 'check-state'))
  assert.equal(states.length, 5)
  const byWord = new Map(states.map((node) => [node.textContent, node]))
  assert.equal(byWord.get('Pass').getAttribute('data-state'), 'ok')
  assert.equal(byWord.get('Fail').getAttribute('data-state'), 'danger')
  assert.equal(byWord.get('Pending').getAttribute('data-state'), 'warn')
  assert.equal(byWord.get('Other').getAttribute('data-state'), null)
  assert.equal(byWord.get('State unknown').getAttribute('data-state'), null)
})

test('the board stays drawn behind an open ticket but is inert and focus stays in the ticket dialog', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', title: 'Dialog ticket', stage: 'dev', status: 'working' }),
      claim({ issue: 'BB-1', title: 'Other ticket', stage: 'qa', status: 'working' }),
    ],
  })
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: sampleRemoteAnswer('AA-1'),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.equal(cardsIn(panel.dom.content).length, 2)
  const stage = elements(panel.dom.content).find((node) => hasClass(node, 'board-stage'))
  assert.ok(stage)
  const boardWrap = elements(stage).find((node) => hasClass(node, 'board-area'))
  assert.ok(boardWrap)
  assert.equal(boardWrap.hasAttribute('inert'), true)
  assert.equal(boardWrap.getAttribute('aria-hidden'), 'true')
  const dialog = elements(panel.dom.content).find((node) => hasClass(node, 'ticket-panel'))
  assert.ok(dialog)
  assert.equal(dialog.getAttribute('role'), 'dialog')
  assert.equal(dialog.getAttribute('aria-modal'), null)
  assert.equal(isInertNode(panel.dom.openSettings), false)
  assert.equal(isInertNode(panel.dom.refresh), false)
  const labelledBy = dialog.getAttribute('aria-labelledby')
  assert.ok(labelledBy)
  const titleNode = elements(dialog).find((node) => node.id === labelledBy)
  assert.ok(titleNode)
  assert.match(titleNode.textContent, /Dialog ticket/)
  const close = backButtonIn(dialog)
  assert.ok(close)
  assert.equal(close.getAttribute('aria-label'), 'Close the ticket')
  close.focus()
  const boardCardTitle = focusById(panel.dom.content, 'title|AA-1')
  panel.handlers['status.changed'](okPayload(snapshot))
  await flush(3)
  assert.equal(panel.dom.document.activeElement, backButtonIn(panel.dom.content))
  assert.notEqual(panel.dom.document.activeElement, focusById(panel.dom.content, 'title|AA-1'))
  assert.equal(isInertNode(boardCardTitle), true)
})

test('a refresh restores focus outside the ticket panel and never inside the inert board', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', title: 'Open ticket', stage: 'dev', status: 'working' }),
      claim({ issue: 'BB-1', title: 'Board ticket', stage: 'qa', status: 'working' }),
    ],
  })
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: sampleReviewAnswer('AA-1'),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  assert.ok(detailsIn(panel.dom.content))

  const wideTab = buttonByText(panel.dom.content, 'Open the wide tab')
  assert.ok(wideTab)
  wideTab.focus()
  assert.equal(panel.dom.document.activeElement, wideTab)
  panel.handlers['status.changed'](okPayload(snapshot))
  await flush(3)
  const restoredWideTab = buttonByText(panel.dom.content, 'Open the wide tab')
  assert.ok(restoredWideTab)
  assert.notEqual(restoredWideTab, wideTab)
  assert.equal(panel.dom.document.activeElement, restoredWideTab)
  assert.equal(isInertNode(restoredWideTab), false)

  const boardTitle = focusById(panel.dom.content, 'title|BB-1')
  assert.ok(boardTitle)
  assert.equal(isInertNode(boardTitle), true)
  boardTitle.focus()
  panel.handlers['status.changed'](okPayload(snapshot))
  await flush(3)
  const boardTitleAfter = focusById(panel.dom.content, 'title|BB-1')
  assert.ok(boardTitleAfter)
  assert.equal(isInertNode(boardTitleAfter), true)
  assert.notEqual(panel.dom.document.activeElement, boardTitleAfter)
  assert.equal(isInertNode(panel.dom.document.activeElement), false)
})

test('Close and Escape follow the layer order and return to Approve several or settings as expected', async () => {
  const snapshot = approveSnapshot()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: approveRemoteAnswer('AA-1'),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  approveButtonIn(panel.dom.content).click()
  await flush()
  assert.ok(approveConfirmIn(panel.dom.content))
  passEventThroughNodeThenWindow(panel.dom.document.body, panel.windowListeners, { key: 'Escape' })
  await flush(3)
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.ok(detailsIn(panel.dom.content))
  passEventThroughNodeThenWindow(panel.dom.document.body, panel.windowListeners, { key: 'Escape' })
  await flush(3)
  assert.equal(detailsIn(panel.dom.content), undefined)
  assert.equal(cardsIn(panel.dom.content).length > 0, true)
  assert.equal(panel.dom.document.activeElement, titleButtonIn(panel.dom.content, 'AA-1'))

  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const sending = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: approveRemoteAnswer('AA-1'),
    approveRun: () => pending.promise,
    now: () => nowValue,
  })
  titleButtonIn(sending.dom.content, 'AA-1').click()
  await flush(3)
  approveButtonIn(sending.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(sending.dom.content).click()
  await flush(3)
  assert.ok(approveSendingIn(sending.dom.content))
  passEventThroughNodeThenWindow(sending.dom.document.body, sending.windowListeners, { key: 'Escape' })
  await flush(3)
  assert.equal(detailsIn(sending.dom.content), undefined)
  assert.equal(cardsIn(sending.dom.content).length > 0, true)
  pending.resolve({ state: 'approved', issue: 'AA-1' })
  await flush(3)

  const settingsPanel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: approveRemoteAnswer('AA-1'),
    settingsRead: { state: 'ok', actionsEnabled: false, settings: [] },
  })
  titleButtonIn(settingsPanel.dom.content, 'AA-1').click()
  await flush(3)
  settingsPanel.dom.openSettings.click()
  await flush(3)
  assert.ok(elements(settingsPanel.dom.content).some((node) => hasClass(node, 'settings-page')))
  passEventThroughNodeThenWindow(settingsPanel.dom.document.body, settingsPanel.windowListeners, {
    key: 'Escape',
  })
  await flush(3)
  assert.ok(elements(settingsPanel.dom.content).some((node) => hasClass(node, 'settings-page')))
  buttonByText(settingsPanel.dom.content, 'Back').click()
  await flush(3)
  assert.ok(detailsIn(settingsPanel.dom.content))
})

test('Escape after cancelling the approve confirmation closes the ticket and returns focus to the same card', async () => {
  for (const cancelWith of ['escape', 'button']) {
    const snapshot = approveSnapshot()
    const panel = await startPanel({
      payload: okPayload(snapshot),
      surface: 'panel',
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: approveRemoteAnswer('AA-1'),
    })
    resizePanelWidth(panel, 700)
    boardIn(panel.dom.content).scrollLeft = 120
    panel.dom.document.documentElement.scrollTop = 80
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    approveButtonIn(panel.dom.content).click()
    await flush()
    assert.ok(approveConfirmIn(panel.dom.content), cancelWith + ' opens the confirmation')
    if (cancelWith === 'escape') {
      const heading = focusById(panel.dom.content, 'approve-confirm-heading|AA-1')
      assert.ok(heading)
      bubbleEventThroughAncestorsThenWindow(heading, panel.windowListeners, { key: 'Escape' })
      await flush(3)
    } else {
      const cancel = approveCancelButtonIn(panel.dom.content)
      assert.ok(cancel)
      cancel.click()
      await flush(3)
    }
    assert.equal(
      approveConfirmIn(panel.dom.content) === null,
      true,
      cancelWith + ' closes the confirmation',
    )
    assert.ok(detailsIn(panel.dom.content), cancelWith + ' keeps the ticket open')
    const approveButton = approveButtonIn(panel.dom.content)
    assert.equal(panel.dom.document.activeElement === approveButton, true)
    bubbleEventThroughAncestorsThenWindow(approveButton, panel.windowListeners, { key: 'Escape' })
    await flush(3)
    assert.equal(
      detailsIn(panel.dom.content) === undefined,
      true,
      cancelWith + ' then Escape closes the ticket',
    )
    assert.equal(cardsIn(panel.dom.content).length > 0, true)
    assert.equal(
      panel.dom.document.activeElement === titleButtonIn(panel.dom.content, 'AA-1'),
      true,
    )
    assert.equal(boardIn(panel.dom.content).scrollLeft, 120)
    assert.equal(panel.dom.document.documentElement.scrollTop, 80)
  }
})

test('Escape in the approve section while an approval is sending closes the ticket as Back does', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const pending = deferred()
  const snapshot = approveSnapshot()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: approveRemoteAnswer('AA-1'),
    approveRun: () => pending.promise,
    now: () => nowValue,
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  approveButtonIn(panel.dom.content).click()
  await flush()
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush(3)
  assert.ok(approveSendingIn(panel.dom.content))
  const focused = panel.dom.document.activeElement
  assert.ok(focused)
  bubbleEventThroughAncestorsThenWindow(focused, panel.windowListeners, { key: 'Escape' })
  await flush(3)
  assert.equal(detailsIn(panel.dom.content) === undefined, true)
  assert.equal(cardsIn(panel.dom.content).length > 0, true)
  assert.equal(
    panel.dom.document.activeElement === titleButtonIn(panel.dom.content, 'AA-1'),
    true,
  )
  pending.resolve({ state: 'approved', issue: 'AA-1' })
  await flush(3)
})

test('one Escape press with the approve confirmation open closes only the confirmation', async () => {
  const snapshot = approveSnapshot()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: approveRemoteAnswer('AA-1'),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  approveButtonIn(panel.dom.content).click()
  await flush()
  const cancel = approveCancelButtonIn(panel.dom.content)
  assert.ok(cancel)
  bubbleEventThroughAncestorsThenWindow(cancel, panel.windowListeners, { key: 'Escape' })
  await flush(3)
  assert.equal(approveConfirmIn(panel.dom.content) === null, true)
  assert.ok(detailsIn(panel.dom.content))
  assert.equal(panel.dom.document.activeElement === approveButtonIn(panel.dom.content), true)
})

test('Escape with the settings page open never closes the ticket and takes only an open pause confirmation', async () => {
  const snapshot = approveSnapshot({
    factory: {
      enabled: true,
      templateCommit: 'abc123def456',
      intakePauseSupported: true,
      intakePause: null,
    },
  })
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: approveRemoteAnswer('AA-1'),
    settingsRead: { state: 'ok', actionsEnabled: true, settings: settingsRows() },
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  panel.dom.openSettings.click()
  await flush(3)
  const pauseSection = () => elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.ok(pauseSection())
  const start = elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start'))
  assert.ok(start)
  bubbleEventThroughAncestorsThenWindow(start, panel.windowListeners, { key: 'Escape' })
  await flush(3)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')))
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')), false)
  start.click()
  await flush()
  const cancel = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-cancel'))
  assert.ok(cancel)
  bubbleEventThroughAncestorsThenWindow(cancel, panel.windowListeners, { key: 'Escape' })
  await flush(3)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm')), false)
  assert.ok(elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')))
  buttonByText(panel.dom.content, 'Back').click()
  await flush(3)
  assert.ok(detailsIn(panel.dom.content))
})

test('held Escape cancels only the approve confirmation and a new press closes the ticket', async () => {
  const snapshot = approveSnapshot()
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: approveRemoteAnswer('AA-1'),
  })
  resizePanelWidth(panel, 700)
  boardIn(panel.dom.content).scrollLeft = 120
  panel.dom.document.documentElement.scrollTop = 80
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  approveButtonIn(panel.dom.content).click()
  await flush()
  assert.ok(approveConfirmIn(panel.dom.content))
  const heading = focusById(panel.dom.content, 'approve-confirm-heading|AA-1')
  assert.ok(heading)
  bubbleEventThroughAncestorsThenWindow(heading, panel.windowListeners, { key: 'Escape' })
  await flush(3)
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.ok(detailsIn(panel.dom.content))
  for (let index = 0; index < 3; index += 1) {
    bubbleEventThroughAncestorsThenWindow(panel.dom.document.body, panel.windowListeners, {
      key: 'Escape',
      repeat: true,
    })
    await flush(3)
    assert.ok(detailsIn(panel.dom.content), 'held Escape keeps the ticket open')
    assert.equal(approveConfirmIn(panel.dom.content), null)
  }
  assert.equal(panel.dom.document.activeElement, approveButtonIn(panel.dom.content))
  bubbleEventThroughAncestorsThenWindow(approveButtonIn(panel.dom.content), panel.windowListeners, {
    key: 'Escape',
  })
  await flush(3)
  assert.equal(detailsIn(panel.dom.content), undefined)
  assert.equal(cardsIn(panel.dom.content).length > 0, true)
  assert.equal(panel.dom.document.activeElement, titleButtonIn(panel.dom.content, 'AA-1'))
  assert.equal(boardIn(panel.dom.content).scrollLeft, 120)
  assert.equal(panel.dom.document.documentElement.scrollTop, 80)
})

test('held Escape in a settings confirmation cancels only the confirmation and keeps the settings page and ticket open', async () => {
  const snapshot = approveSnapshot({
    factory: {
      enabled: true,
      templateCommit: 'abc123def456',
      intakePauseSupported: true,
      intakePause: null,
    },
  })
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: approveRemoteAnswer('AA-1'),
    settingsRead: { state: 'ok', actionsEnabled: true, settings: settingsRows() },
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(3)
  panel.dom.openSettings.click()
  await flush(3)
  const settingsPage = () =>
    elements(panel.dom.content).some((node) => hasClass(node, 'settings-page'))
  const confirmOpen = () =>
    elements(panel.dom.content).some((node) => hasClass(node, 'settings-confirm'))
  const pauseSection = () =>
    elements(panel.dom.content).find((node) => hasClass(node, 'settings-pause'))
  assert.ok(settingsPage())
  elements(pauseSection())
    .find((node) => hasClass(node, 'settings-pause-start'))
    .click()
  await flush()
  assert.ok(confirmOpen())
  let cancel = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-cancel'))
  assert.ok(cancel)
  bubbleEventThroughAncestorsThenWindow(cancel, panel.windowListeners, { key: 'Escape' })
  await flush(3)
  assert.equal(confirmOpen(), false)
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      elements(pauseSection()).find((node) => hasClass(node, 'settings-pause-start')),
    )
    bubbleEventThroughAncestorsThenWindow(panel.dom.document.body, panel.windowListeners, {
      key: 'Escape',
      repeat: true,
    })
    await flush(3)
    assert.ok(settingsPage(), 'held Escape keeps the settings page open')
    assert.equal(confirmOpen(), false)
  }
  assert.equal(panel.pauseRequests.length, 0)

  elements(settingsSectionByKey(panel, 'limits.maxConcurrentImplementations'))
    .find((node) => hasClass(node, 'settings-step-plus'))
    .click()
  await flush()
  elements(settingsSectionByKey(panel, 'limits.maxConcurrentImplementations'))
    .find((node) => hasClass(node, 'settings-save'))
    .click()
  await flush()
  assert.ok(confirmOpen())
  cancel = elements(panel.dom.content).find((node) => hasClass(node, 'settings-confirm-cancel'))
  assert.ok(cancel)
  bubbleEventThroughAncestorsThenWindow(cancel, panel.windowListeners, { key: 'Escape' })
  await flush(3)
  assert.equal(confirmOpen(), false)
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      elements(settingsSectionByKey(panel, 'limits.maxConcurrentImplementations')).find((node) =>
        hasClass(node, 'settings-save'),
      ),
    )
    bubbleEventThroughAncestorsThenWindow(panel.dom.document.body, panel.windowListeners, {
      key: 'Escape',
      repeat: true,
    })
    await flush(3)
    assert.ok(settingsPage(), 'held Escape keeps the settings page open after a row confirmation')
    assert.equal(confirmOpen(), false)
  }
  assert.equal(panel.settingsSetRequests.length, 0)
  buttonByText(panel.dom.content, 'Back').click()
  await flush(3)
  assert.ok(detailsIn(panel.dom.content))
})

test('closing a ticket restores the board scroll and focus in both surfaces, and a gone card falls back to a heading', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', title: 'Scroll ticket', stage: 'dev', status: 'working' }),
      claim({ issue: 'BB-1', title: 'Second ticket', stage: 'qa', status: 'working' }),
    ],
  })
  for (const surface of ['panel', 'editor']) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      surface,
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: sampleReviewAnswer('AA-1'),
    })
    if (surface === 'panel') resizePanelWidth(panel, 700)
    const board = boardIn(panel.dom.content)
    assert.ok(board)
    board.scrollLeft = 160
    panel.dom.document.documentElement.scrollTop = 95
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    assert.ok(detailsIn(panel.dom.content))
    assert.ok(boardIn(panel.dom.content))
    backButtonIn(panel.dom.content).click()
    await flush(2)
    const restoredBoard = boardIn(panel.dom.content)
    assert.equal(restoredBoard.scrollLeft, 160, surface)
    assert.equal(panel.dom.document.documentElement.scrollTop, 95, surface)
    assert.equal(panel.dom.document.activeElement, titleButtonIn(panel.dom.content, 'AA-1'), surface)
  }

  const panelList = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: sampleReviewAnswer('AA-1'),
  })
  panelList.dom.document.documentElement.scrollTop = 70
  titleButtonIn(panelList.dom.content, 'AA-1').click()
  await flush(3)
  backButtonIn(panelList.dom.content).click()
  await flush(2)
  assert.equal(panelList.dom.document.documentElement.scrollTop, 70)
  assert.equal(panelList.dom.document.activeElement, titleButtonIn(panelList.dom.content, 'AA-1'))

  const gone = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: sampleReviewAnswer('AA-1'),
  })
  titleButtonIn(gone.dom.content, 'AA-1').click()
  await flush(3)
  gone.handlers['status.changed'](
    okPayload(
      baseSnapshot({
        claims: [claim({ issue: 'BB-1', title: 'Second ticket', stage: 'qa', status: 'working' })],
      }),
    ),
  )
  await flush(3)
  assert.equal(detailsIn(gone.dom.content), undefined)
  const active = gone.dom.document.activeElement
  assert.ok(active)
  assert.notEqual(active.getAttribute('data-focus-heading'), null)
})

test('a refresh keeps the panel scroll, focus and open confirmation, and the slide in plays once per opening', async () => {
  const snapshot = approveSnapshot()
  const panel = await startPanel({
    payloads: [okPayload(snapshot), okPayload(snapshot)],
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: approveRemoteAnswer('AA-1'),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  const firstPanel = elements(panel.dom.content).find((node) => hasClass(node, 'ticket-panel'))
  assert.ok(firstPanel)
  assert.equal(hasClass(firstPanel, 'ticket-panel-slide'), true)
  await flush(3)
  const settledPanel = elements(panel.dom.content).find((node) => hasClass(node, 'ticket-panel'))
  assert.equal(hasClass(settledPanel, 'ticket-panel-slide'), false)
  approveButtonIn(panel.dom.content).click()
  await flush()
  const confirmHeading = focusById(panel.dom.content, 'approve-confirm-heading|AA-1')
  assert.ok(confirmHeading)
  assert.equal(panel.dom.document.activeElement, confirmHeading)
  const currentPanel = elements(panel.dom.content).find((node) => hasClass(node, 'ticket-panel'))
  currentPanel.scrollTop = 66
  panel.dom.refresh.click()
  await flush(3)
  const nextPanel = elements(panel.dom.content).find((node) => hasClass(node, 'ticket-panel'))
  assert.equal(nextPanel.scrollTop, 66)
  assert.equal(hasClass(nextPanel, 'ticket-panel-slide'), false)
  assert.equal(
    panel.dom.document.activeElement,
    focusById(panel.dom.content, 'approve-confirm-heading|AA-1'),
  )
  assert.ok(approveConfirmIn(panel.dom.content))

  const demo = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&width=320&open=ZZ-101' },
  })
  await flush(3)
  const demoPanel = elements(demo.dom.content).find((node) => hasClass(node, 'ticket-panel'))
  assert.ok(demoPanel)
  assert.equal(hasClass(demoPanel, 'ticket-panel-slide'), false)

  const mediaStart = styleSource.indexOf('@media (prefers-reduced-motion: no-preference)')
  assert.notEqual(mediaStart, -1, 'the reduced motion media query is present')
  const motionBlock = styleSource.slice(mediaStart)
  assert.match(motionBlock, /@keyframes ticket-panel-slide-in/)
  assert.match(motionBlock, /\.ticket-panel-slide\s*\{[^}]*animation:/s)
  const beforeMotion = styleSource.slice(0, mediaStart)
  assert.doesNotMatch(beforeMotion, /@keyframes ticket-panel-slide-in/)
  assert.doesNotMatch(beforeMotion, /\.ticket-panel-slide\s*\{/)
  assert.doesNotMatch(scriptSource, /clientWidth|window\.innerWidth|matchMedia/)
})

test('the ticket panel takes the wide class from 700 pixels and full width below 680 in both surfaces', async () => {
  const snapshot = baseSnapshot({ claims: [claim({ issue: 'AA-1', title: 'Width ticket', stage: 'dev' })] })
  for (const surface of ['panel', 'editor']) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      surface,
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: sampleReviewAnswer('AA-1'),
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(2)
    const panelClass = () => {
      const node = elements(panel.dom.content).find((item) => hasClass(item, 'ticket-panel'))
      assert.ok(node)
      return node
    }
    resizePanelWidth(panel, 700)
    await flush(2)
    assert.equal(hasClass(panelClass(), 'ticket-panel-wide'), true, `${surface} wide at 700`)
    assert.equal(hasClass(panelClass(), 'ticket-panel-full'), false, `${surface} wide at 700`)
    resizePanelWidth(panel, 900)
    await flush(2)
    assert.equal(hasClass(panelClass(), 'ticket-panel-wide'), true, `${surface} wide at 900`)
    resizePanelWidth(panel, 680)
    await flush(2)
    assert.equal(hasClass(panelClass(), 'ticket-panel-wide'), true, `${surface} keeps hysteresis at 680`)
    resizePanelWidth(panel, 679)
    await flush(2)
    assert.equal(hasClass(panelClass(), 'ticket-panel-full'), true, `${surface} full at 679`)
    assert.equal(hasClass(panelClass(), 'ticket-panel-wide'), false, `${surface} full at 679`)
  }
  assert.doesNotMatch(styleSource, /@media[^{]*700/)
})

test('the settings page groups options under Pause, Whole factory and projects with one sentence each', async () => {
  const panel = await openSettingsPanel()
  const page = elements(panel.dom.content).find((node) => hasClass(node, 'settings-page'))
  assert.ok(page)
  const headings = elements(page)
    .filter((node) => node.tagName === 'H3')
    .map((node) => node.textContent)
  assert.deepEqual(headings, ['Pause', 'Whole factory', 'Alpha Repo'])
  const pauseSection = elements(page).find((node) => hasClass(node, 'settings-pause'))
  assert.match(pauseSection.textContent, /Pause new work/)
  assert.match(pauseSection.textContent, /Running work continues\. No new tickets or ideas start\./)
  assert.match(pauseSection.textContent, /New work is not paused/)
  const expectedRows = {
    'limits.maxConcurrentImplementations': ['Tickets at the same time', 'How many tickets the factory works on at once.', '5 tickets'],
    'limits.maxRemediationAttempts': ['Repair tries', 'How often the factory tries to fix a change before it asks you.', '3 times'],
    allowBotMerge: ['Merging', 'Whether the factory may merge after you approve.', 'Off'],
    prScreenshots: ['Pictures', 'When pull requests include pictures of the screen.', 'Off'],
  }
  for (const [key, [title, sentence, value]] of Object.entries(expectedRows)) {
    const row = settingsSectionByKey(panel, key)
    assert.ok(row, key)
    const rowTitle = elements(row).find((node) => hasClass(node, 'settings-row-title'))
    const rowSentence = elements(row).find((node) => hasClass(node, 'settings-sentence'))
    const rowValue = elements(row).find((node) => hasClass(node, 'settings-value'))
    assert.equal(rowTitle.textContent, title, key)
    assert.equal(rowSentence.textContent, sentence, key)
    assert.equal(rowValue.textContent, value, key)
  }
  const project = elements(page).find((node) => hasClass(node, 'settings-project'))
  assert.ok(project)
  const projectRows = elements(project).filter((node) => hasClass(node, 'settings-row'))
  assert.deepEqual(
    projectRows.map((row) => row.getAttribute('data-setting-key')),
    ['allowBotMerge', 'prScreenshots'],
  )
  assert.equal(
    page.textContent.split('Every change asks "Are you sure?" first.').length - 1,
    1,
  )
  const plusLabels = elements(page)
    .filter((node) => hasClass(node, 'settings-step-plus'))
    .map((node) => node.getAttribute('aria-label'))
  const minusLabels = elements(page)
    .filter((node) => hasClass(node, 'settings-step-minus'))
    .map((node) => node.getAttribute('aria-label'))
  assert.ok(plusLabels.includes('Increase tickets at the same time'))
  assert.ok(plusLabels.includes('Increase repair tries'))
  assert.ok(minusLabels.includes('Decrease tickets at the same time'))
  assert.ok(minusLabels.includes('Decrease repair tries'))
  assert.match(page.textContent, /Standard value/)
  assert.match(page.textContent, /Same as the whole factory/)
  assert.match(page.textContent, /Tickets waiting for approval or merging count too\./)

  const off = await openSettingsPanel({
    settingsRead: { state: 'ok', actionsEnabled: false, settings: settingsRows() },
  })
  assert.match(off.dom.content.textContent, /Changing settings from the dashboard is off/)
  assert.equal(
    off.dom.content.textContent.includes('Every change asks "Are you sure?" first.'),
    false,
  )
  const unsupported = await openSettingsPanel({
    settingsRead: { state: 'unsupported', actionsEnabled: false, settings: [] },
  })
  assert.match(unsupported.dom.content.textContent, /Update the factory to use this/)
})

async function withConfirmOffsetTop(value, callback) {
  const original = Object.getOwnPropertyDescriptor(FakeNode.prototype, 'offsetTop')
  Object.defineProperty(FakeNode.prototype, 'offsetTop', {
    configurable: true,
    get() {
      return this.classList && this.classList.contains('approve-confirm') ? value : 0
    },
  })
  try {
    await callback()
  } finally {
    if (original) Object.defineProperty(FakeNode.prototype, 'offsetTop', original)
    else delete FakeNode.prototype.offsetTop
  }
}

async function withDemoConfirmLayout(layout, callback) {
  const original = Object.getOwnPropertyDescriptor(FakeNode.prototype, 'getBoundingClientRect')
  const baseRect = original.value
  Object.defineProperty(FakeNode.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() {
      const rect = baseRect.call(this)
      if (this.classList && this.classList.contains('ticket-panel')) {
        const height = layout.panelHeight
        return Object.assign({}, rect, { top: 0, bottom: height, height })
      }
      if (this.classList && this.classList.contains('approve-confirm')) {
        let panel = this.parentNode
        while (
          panel &&
          !(panel.classList && panel.classList.contains('ticket-panel'))
        ) {
          panel = panel.parentNode
        }
        const scrollTop =
          panel && typeof panel.scrollTop === 'number' ? panel.scrollTop : 0
        const height = layout.confirmHeight
        const top = layout.confirmTop - scrollTop
        return Object.assign({}, rect, { top, bottom: top + height, height })
      }
      return rect
    },
  })
  try {
    await callback()
  } finally {
    if (original) Object.defineProperty(FakeNode.prototype, 'getBoundingClientRect', original)
    else delete FakeNode.prototype.getBoundingClientRect
  }
}

function ticketPanelIn(root) {
  const node = elements(root).find((item) => hasClass(item, 'ticket-panel'))
  assert.ok(node, 'the ticket panel is present')
  return node
}

function demoConfirmLocation(surface = 'editor') {
  return {
    protocol: 'https:',
    search: `?demo=1&surface=${surface}&width=1280&open=ZZ-102&state=approve-confirm`,
  }
}

test('a demo confirmation follows full and wide layout switches and ticket height changes', async () => {
  const layout = { confirmTop: 420, confirmHeight: 200, panelHeight: 500 }
  await withDemoConfirmLayout(layout, async () => {
    const demo = await startPanel({
      noOrca: true,
      location: demoConfirmLocation(),
    })
    await flush(3)
    let panel = ticketPanelIn(demo.dom.content)
    assert.equal(hasClass(panel, 'ticket-panel-full'), true)
    assert.equal(panel.scrollTop, 128)

    panel.dispatchEvent('scroll', { type: 'scroll', target: panel })
    layout.confirmHeight = 240
    layout.panelHeight = 400
    resizePanelWidth(demo, 700)
    await flush(2)
    panel = ticketPanelIn(demo.dom.content)
    assert.equal(hasClass(panel, 'ticket-panel-wide'), true)
    assert.equal(panel.scrollTop, 268)

    layout.panelHeight = 440
    resizePanelWidth(demo, 900)
    await flush(2)
    panel = ticketPanelIn(demo.dom.content)
    assert.equal(panel.scrollTop, 228, 'a ticket height change aims at the confirmation again')

    layout.confirmHeight = 200
    layout.panelHeight = 500
    resizePanelWidth(demo, 500)
    await flush(2)
    panel = ticketPanelIn(demo.dom.content)
    assert.equal(hasClass(panel, 'ticket-panel-full'), true)
    assert.equal(panel.scrollTop, 128, 'returning to the first size restores the aim')
  })
})

test('a demo confirmation stops following after the first scroll, key or pointer action', async () => {
  for (const action of ['scroll', 'key', 'pointer']) {
    const layout = { confirmTop: 420, confirmHeight: 200, panelHeight: 500 }
    await withDemoConfirmLayout(layout, async () => {
      const demo = await startPanel({
        noOrca: true,
        location: demoConfirmLocation(),
      })
      await flush(3)
      let panel = ticketPanelIn(demo.dom.content)
      assert.equal(panel.scrollTop, 128, action)
      if (action === 'scroll') {
        panel.scrollTop = 40
        panel.dispatchEvent('scroll', { type: 'scroll', target: panel })
      } else if (action === 'key') {
        for (const listener of demo.windowListeners.keydown || []) {
          listener.call(demo.window, {
            type: 'keydown',
            key: 'ArrowDown',
            repeat: false,
            preventDefault() {},
            stopPropagation() {},
          })
        }
      } else {
        for (const listener of demo.windowListeners.pointerdown || []) {
          listener.call(demo.window, {
            type: 'pointerdown',
            target: demo.dom.content,
            preventDefault() {},
            stopPropagation() {},
          })
        }
      }
      layout.confirmHeight = 260
      layout.panelHeight = 400
      resizePanelWidth(demo, 700)
      await flush(2)
      panel = ticketPanelIn(demo.dom.content)
      assert.equal(hasClass(panel, 'ticket-panel-wide'), true, action)
      assert.equal(panel.scrollTop, action === 'scroll' ? 40 : 128, action)
    })
  }
})

test('the real page keeps its own confirmation scroll across layout and height changes', async () => {
  const layout = { confirmTop: 420, confirmHeight: 200, panelHeight: 500 }
  await withDemoConfirmLayout(layout, async () => {
    const snapshot = approveSnapshot()
    const panel = await startPanel({
      payload: okPayload(snapshot),
      surface: 'panel',
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: approveRemoteAnswer('AA-1'),
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    ticketPanelIn(panel.dom.content).scrollTop = 20
    approveButtonIn(panel.dom.content).click()
    await flush()
    assert.ok(approveConfirmIn(panel.dom.content))
    assert.equal(ticketPanelIn(panel.dom.content).scrollTop, 20)

    layout.confirmHeight = 240
    layout.panelHeight = 400
    resizePanelWidth(panel, 700)
    await flush(2)
    assert.equal(hasClass(ticketPanelIn(panel.dom.content), 'ticket-panel-wide'), true)
    assert.equal(ticketPanelIn(panel.dom.content).scrollTop, 20)

    layout.panelHeight = 440
    resizePanelWidth(panel, 900)
    await flush(2)
    assert.equal(ticketPanelIn(panel.dom.content).scrollTop, 20)

    layout.confirmHeight = 200
    layout.panelHeight = 500
    resizePanelWidth(panel, 400)
    await flush(2)
    assert.equal(hasClass(ticketPanelIn(panel.dom.content), 'ticket-panel-full'), true)
    assert.equal(ticketPanelIn(panel.dom.content).scrollTop, 20)
  })
})

test('a demo ticket opened with the approval confirmation shows that confirmation without movement', async () => {
  await withConfirmOffsetTop(420, async () => {
    const demo = await startPanel({
      noOrca: true,
      location: {
        protocol: 'https:',
        search: '?demo=1&surface=editor&width=1280&open=ZZ-102&state=approve-confirm',
      },
    })
    await flush(3)
    const demoPanel = elements(demo.dom.content).find((node) => hasClass(node, 'ticket-panel'))
    assert.ok(demoPanel)
    const confirm = approveConfirmIn(demo.dom.content)
    assert.ok(confirm)
    assert.ok(approveCancelButtonIn(demo.dom.content))
    assert.ok(approveConfirmButtonIn(demo.dom.content))
    assert.equal(demoPanel.scrollTop, 412)
    assert.equal(hasClass(demoPanel, 'ticket-panel-slide'), false)
    const heading = elements(confirm).find((node) => hasClass(node, 'approve-confirm-title'))
    assert.ok(heading)
    assert.equal(demo.dom.document.activeElement, heading)
    assert.equal(heading._focusOptions && heading._focusOptions.preventScroll, true)

    const snapshot = approveSnapshot()
    const real = await startPanel({
      payload: okPayload(snapshot),
      surface: 'panel',
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: approveRemoteAnswer('AA-1'),
    })
    titleButtonIn(real.dom.content, 'AA-1').click()
    await flush(3)
    const panelBefore = elements(real.dom.content).find((node) => hasClass(node, 'ticket-panel'))
    assert.ok(panelBefore)
    panelBefore.scrollTop = 20
    approveButtonIn(real.dom.content).click()
    await flush()
    assert.ok(approveConfirmIn(real.dom.content))
    const panelAfter = elements(real.dom.content).find((node) => hasClass(node, 'ticket-panel'))
    assert.ok(panelAfter)
    assert.equal(panelAfter.scrollTop, 20)
  })
})

test('an open ticket clips the board stage behind it in both surfaces and keeps the settings group gap', async () => {
  const snapshot = baseSnapshot({
    claims: [claim({ issue: 'AA-1', title: 'Clipped ticket', stage: 'dev', status: 'working' })],
  })
  const clipRule = styleSource.match(/\.board-stage-ticket-open\s*>\s*\.board-area\s*\{([^}]*)\}/s)
  assert.ok(clipRule, 'the open ticket clip rule is present')
  assert.match(clipRule[1], /position:\s*absolute/)
  assert.match(clipRule[1], /inset:\s*0/)
  assert.match(clipRule[1], /overflow:\s*hidden/)
  const settingsPartRule = styleSource.match(/\.settings-part\s*\{([^}]*)\}/s)
  assert.ok(settingsPartRule, 'the settings part rule is present')
  assert.match(settingsPartRule[1], /display:\s*grid/)
  assert.match(settingsPartRule[1], /gap:\s*10px/)

  for (const mode of ['panel-list', 'panel-board', 'editor']) {
    const surface = mode === 'editor' ? 'editor' : 'panel'
    const panel = await startPanel({
      payload: okPayload(snapshot),
      surface,
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: sampleReviewAnswer('AA-1'),
    })
    if (mode === 'panel-board') resizePanelWidth(panel, 700)
    if (mode === 'panel-list') resizePanelWidth(panel, 320)
    const closedStage = elements(panel.dom.content).find((node) => hasClass(node, 'board-stage'))
    assert.ok(closedStage)
    assert.equal(hasClass(closedStage, 'board-stage-ticket-open'), false, mode)
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    const openStage = elements(panel.dom.content).find((node) => hasClass(node, 'board-stage'))
    assert.ok(openStage)
    assert.equal(hasClass(openStage, 'board-stage-ticket-open'), true, mode)
    const boardWrap = elements(openStage).find((node) => hasClass(node, 'board-area'))
    assert.ok(boardWrap)
    assert.equal(boardWrap.hasAttribute('inert'), true, mode)
    assert.equal(boardWrap.getAttribute('aria-hidden'), 'true', mode)
    assert.equal(hasClass(boardWrap, 'board-inert'), true, mode)
    assert.ok(elements(openStage).find((node) => hasClass(node, 'ticket-panel')), mode)
    backButtonIn(panel.dom.content).click()
    await flush(2)
    const restoredStage = elements(panel.dom.content).find((node) => hasClass(node, 'board-stage'))
    assert.equal(hasClass(restoredStage, 'board-stage-ticket-open'), false, mode)
  }
})

test('closing a ticket restores the saved board scroll even when the page was clipped while open', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'AA-1', title: 'Scroll ticket', stage: 'dev', status: 'working' }),
      claim({ issue: 'BB-1', title: 'Second ticket', stage: 'qa', status: 'working' }),
    ],
  })
  for (const surface of ['panel', 'editor']) {
    const panel = await startPanel({
      payload: okPayload(snapshot),
      surface,
      reviewRead: sampleReviewAnswer('AA-1'),
      reviewRemoteRead: sampleReviewAnswer('AA-1'),
    })
    if (surface === 'panel') resizePanelWidth(panel, 700)
    const board = boardIn(panel.dom.content)
    assert.ok(board)
    board.scrollLeft = 140
    panel.dom.document.documentElement.scrollTop = 250
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    panel.dom.document.documentElement.scrollTop = 58
    backButtonIn(panel.dom.content).click()
    await flush(2)
    assert.equal(boardIn(panel.dom.content).scrollLeft, 140, surface)
    assert.equal(panel.dom.document.documentElement.scrollTop, 250, surface)
    assert.equal(panel.dom.document.activeElement, titleButtonIn(panel.dom.content, 'AA-1'), surface)
  }

  const listPanel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    reviewRead: sampleReviewAnswer('AA-1'),
    reviewRemoteRead: sampleReviewAnswer('AA-1'),
  })
  resizePanelWidth(listPanel, 320)
  listPanel.dom.document.documentElement.scrollTop = 300
  titleButtonIn(listPanel.dom.content, 'AA-1').click()
  await flush(3)
  listPanel.dom.document.documentElement.scrollTop = 58
  backButtonIn(listPanel.dom.content).click()
  await flush(2)
  assert.equal(listPanel.dom.document.documentElement.scrollTop, 300)
  assert.equal(listPanel.dom.document.activeElement, titleButtonIn(listPanel.dom.content, 'AA-1'))
})

async function withStageTopOffset(getStageTop, callback) {
  const original = Object.getOwnPropertyDescriptor(FakeNode.prototype, 'getBoundingClientRect')
  const baseRect = original.value
  Object.defineProperty(FakeNode.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() {
      const rect = baseRect.call(this)
      if (this.classList && this.classList.contains('board-stage')) {
        return Object.assign({}, rect, { top: getStageTop(this.ownerDocument) })
      }
      return rect
    },
  })
  try {
    await callback()
  } finally {
    Object.defineProperty(FakeNode.prototype, 'getBoundingClientRect', original)
  }
}

test('the ticket height uses the real stage position below notices and does not depend on page scroll', async () => {
  const panelRule = styleSource.match(/\.ticket-panel\s*\{([^}]*)\}/s)
  assert.ok(panelRule, 'the ticket panel rule is present')
  assert.match(panelRule[1], /top:\s*var\(--sf-header-height,\s*72px\)/)
  assert.match(
    panelRule[1],
    /max-height:\s*calc\(100dvh - var\(--sf-ticket-top,\s*var\(--sf-header-height,\s*72px\)\) - 24px\)/,
  )
  assert.match(panelRule[1], /min-height:\s*200px/)

  const snapshot = baseSnapshot({
    factory: { enabled: false, templateCommit: 'abc123def456' },
    claims: [claim({ issue: 'AA-1', title: 'Notice ticket', stage: 'dev', status: 'working' })],
  })
  let stageDocumentTop = 186
  await withStageTopOffset(
    (doc) => stageDocumentTop - (doc.documentElement.scrollTop || 0),
    async () => {
      const panel = await startPanel({
        payload: okPayload(snapshot),
        surface: 'panel',
        headerHeight: 56,
      })
      resizePanelWidth(panel, 700)
      assert.match(panel.dom.notices.textContent, /Factory is off/)
      titleButtonIn(panel.dom.content, 'AA-1').click()
      await flush(3)
      const root = panel.dom.document.documentElement
      assert.equal(root.style.getPropertyValue('--sf-header-height'), '64px')
      assert.equal(root.style.getPropertyValue('--sf-ticket-top'), '186px')

      root.scrollTop = 80
      contentWidthObserver(panel).callback([
        { target: panel.dom.content, contentRect: { width: 700 } },
      ])
      assert.equal(
        root.style.getPropertyValue('--sf-ticket-top'),
        '186px',
        'outer scroll does not change the measured stage top',
      )

      stageDocumentTop = 244
      panel.windowListeners.resize.forEach((listener) => listener({ type: 'resize' }))
      assert.equal(root.style.getPropertyValue('--sf-ticket-top'), '244px')

      panel.dom.openSettings.click()
      await flush(3)
      assert.equal(root.style.getPropertyValue('--sf-ticket-top'), '')
    },
  )
})

function boardColumnByKey(content, key) {
  return boardColumns(content).find((column) => column.getAttribute('data-column') === key) || null
}

function moveHandleFor(content, key) {
  const card = cardByKey(content, key)
  if (!card) return null
  return elements(card).find((node) => hasClass(node, 'card-move-handle')) || null
}

function foldButtonFor(content, key) {
  const column = boardColumnByKey(content, key)
  if (!column) return null
  return elements(column).find((node) => hasClass(node, 'column-fold')) || null
}

function pointerEvent(type, props = {}) {
  return {
    type,
    pointerId: 1,
    button: 0,
    clientX: 0,
    clientY: 0,
    preventDefault() {},
    stopPropagation() {},
    ...props,
  }
}

const BOARD_TEST_SCRIPT = [
  'window.__boardTest = {',
  '  setDrop: function (name) { boardDropColumnAt = function () { return name; }; },',
  '  getDrag: function () { return boardDrag; },',
  '  getIntent: function () { return boardMoveIntent; },',
  '  getMessage: function (key) { return boardMoveMessages[key] || null; },',
  '  getMoves: function (ticket, columnKey) { return boardMovesFor(ticket, columnKey); },',
  '  getBoardMoves: function () { return BOARD_MOVES.slice(); },',
  '  pushMove: function (move) { BOARD_MOVES.push(move); },',
  '  startMove: function (move, ticket) { boardMoveStart(move, ticket); },',
  '};',
].join('\n')

async function startBoardPanel(options = {}) {
  const snapshot = options.snapshot || approveSnapshot()
  const panel = await startPanel({
    payload: options.payload || okPayload(snapshot),
    surface: options.surface || 'editor',
    reviewRead: options.reviewRead || ((args) => sampleReviewAnswer(args.issue, { prNumber: 42 })),
    reviewRemoteRead: options.reviewRemoteRead || ((args) => approveRemoteAnswer(args.issue)),
    approveRun: options.approveRun,
    appendScript: options.appendScript === undefined ? BOARD_TEST_SCRIPT : options.appendScript,
    ...(typeof options.now === 'function' ? { now: options.now } : {}),
  })
  await flush(4)
  return panel
}

function dragPointerTo(handle, start, move, end) {
  handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', start))
  handle.dispatchEvent('pointermove', pointerEvent('pointermove', move))
  if (end) handle.dispatchEvent('pointerup', pointerEvent('pointerup', end))
}

const BOARD_MOVE_ACTIONS = ['button', 'enter', 'space', 'drop']

async function startBoardMoveBy(panel, action, key = 'AA-1') {
  const handle = moveHandleFor(panel.dom.content, key)
  assert.ok(handle, `${action}: move handle for ${key}`)
  if (action === 'button') {
    handle.click()
  } else if (action === 'enter') {
    passEventThroughNodeThenWindow(handle, panel.windowListeners, {
      type: 'keydown',
      key: 'Enter',
    })
  } else if (action === 'space') {
    passEventThroughNodeThenWindow(handle, panel.windowListeners, {
      type: 'keydown',
      key: ' ',
    })
  } else if (action === 'drop') {
    panel.window.__boardTest.setDrop('merging')
    dragPointerTo(
      handle,
      { clientX: 10, clientY: 10 },
      { clientX: 24, clientY: 14 },
      { clientX: 24, clientY: 14 },
    )
  } else {
    throw new Error('unknown board move action ' + action)
  }
}

function approveConfirmCount(content) {
  const section = approveSectionIn(content)
  if (!section) return 0
  return elements(section).filter((node) => hasClass(node, 'approve-confirm')).length
}

test('a board drop on Merging opens the existing confirmation and sends one approve.run after confirm', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await startBoardPanel({ now: () => nowValue })
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  assert.ok(handle, 'ready card has a move handle')
  assert.equal(handle.textContent, 'Move to Merging')
  assert.equal(handle.getAttribute('aria-label'), 'Move AA-1 to Merging')
  assert.equal(handle.getAttribute('data-focus-id'), 'card-move|AA-1|approve')

  panel.window.__boardTest.setDrop('merging')
  dragPointerTo(handle, { clientX: 10, clientY: 10 }, { clientX: 24, clientY: 14 })
  assert.ok(panel.window.__boardTest.getDrag(), 'pointer movement past four pixels starts a drag')
  const draggedCard = cardByKey(panel.dom.content, 'AA-1')
  assert.equal(hasClass(draggedCard, 'card-dragging'), true)
  assert.match(draggedCard.textContent, /Picked up/)
  const marked = boardColumns(panel.dom.content).filter((column) =>
    hasClass(column, 'board-column-drop-ready'),
  )
  assert.equal(marked.length, 1)
  assert.equal(marked[0].getAttribute('data-column'), 'merging')
  assert.match(marked[0].textContent, /Drop here to approve/)
  const dropRule = styleSource.match(/\.board-column-drop-ready\s*\{([^}]*)\}/s)
  assert.ok(dropRule)
  assert.match(dropRule[1], /border:\s*2px dashed var\(--sf-warn\)/)

  handle.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 24, clientY: 14 }))
  await flush(4)
  assert.equal(panel.window.__boardTest.getDrag(), null)
  assert.ok(detailsIn(panel.dom.content), 'the ticket panel opened')
  assert.ok(approveConfirmIn(panel.dom.content), 'the existing confirmation opened')
  assert.equal(panel.approveRequests.length, 0, 'the drop alone sends nothing')
  assert.ok(boardColumnByKey(panel.dom.content, 'needs-you'))
  assert.ok(cardByKey(panel.dom.content, 'AA-1'), 'the card stays until a factory snapshot moves it')

  handle.click()
  await flush(2)
  assert.equal(
    elements(approveSectionIn(panel.dom.content)).filter((node) =>
      hasClass(node, 'approve-confirm'),
    ).length,
    1,
    'a second drop keeps the one confirmation',
  )

  nowValue += 1000
  const confirmButton = approveConfirmButtonIn(panel.dom.content)
  assert.ok(confirmButton)
  confirmButton.click()
  confirmButton.click()
  await flush(4)
  assert.equal(panel.approveRequests.length, 1, 'a double confirm sends one approve request')
  assert.deepEqual(panel.approveRequests[0].args, {
    issue: 'AA-1',
    head: '0123456789abcdef0123456789abcdef01234567',
  })
})

test('cancel, Escape, a lost pointer and a drop elsewhere send nothing', async () => {
  async function boardWithHandle() {
    const panel = await startBoardPanel()
    const handle = moveHandleFor(panel.dom.content, 'AA-1')
    assert.ok(handle)
    return { panel, handle }
  }

  const elsewhere = await boardWithHandle()
  elsewhere.panel.window.__boardTest.setDrop('building')
  dragPointerTo(
    elsewhere.handle,
    { clientX: 10, clientY: 10 },
    { clientX: 24, clientY: 14 },
    { clientX: 24, clientY: 14 },
  )
  await flush(3)
  assert.equal(elsewhere.panel.approveRequests.length, 0)
  assert.equal(detailsIn(elsewhere.panel.dom.content), undefined)
  assert.equal(approveConfirmIn(elsewhere.panel.dom.content), null)
  assert.equal(elsewhere.panel.window.__boardTest.getDrag(), null)

  for (const mode of ['cancel', 'escape']) {
    const item = await boardWithHandle()
    item.panel.window.__boardTest.setDrop('merging')
    dragPointerTo(
      item.handle,
      { clientX: 10, clientY: 10 },
      { clientX: 24, clientY: 14 },
      { clientX: 24, clientY: 14 },
    )
    await flush(4)
    assert.ok(approveConfirmIn(item.panel.dom.content), `${mode} starts from the confirmation`)
    if (mode === 'cancel') {
      approveCancelButtonIn(item.panel.dom.content).click()
    } else {
      passEventThroughNodeThenWindow(
        focusNodeIn(item.panel.dom.content, 'approve-confirm-heading|AA-1'),
        item.panel.windowListeners,
        { type: 'keydown', key: 'Escape' },
      )
    }
    await flush(3)
    assert.equal(approveConfirmIn(item.panel.dom.content), null, `${mode} closes the confirmation`)
    assert.equal(item.panel.approveRequests.length, 0, `${mode} sends nothing`)
  }

  const lost = await boardWithHandle()
  lost.panel.window.__boardTest.setDrop('merging')
  lost.handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
  lost.handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 24, clientY: 14 }))
  assert.ok(lost.panel.window.__boardTest.getDrag())
  lost.handle.dispatchEvent('pointercancel', pointerEvent('pointercancel', { pointerId: 1 }))
  assert.equal(lost.panel.window.__boardTest.getDrag(), null)
  lost.handle.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 24, clientY: 14 }))
  await flush(3)
  assert.equal(lost.panel.approveRequests.length, 0)
  assert.equal(detailsIn(lost.panel.dom.content), undefined)

  const escapeDrag = await boardWithHandle()
  escapeDrag.panel.window.__boardTest.setDrop('merging')
  escapeDrag.handle.dispatchEvent(
    'pointerdown',
    pointerEvent('pointerdown', { clientX: 10, clientY: 10 }),
  )
  escapeDrag.handle.dispatchEvent(
    'pointermove',
    pointerEvent('pointermove', { clientX: 24, clientY: 14 }),
  )
  passEventThroughNodeThenWindow(escapeDrag.handle, escapeDrag.panel.windowListeners, {
    type: 'keydown',
    key: 'Escape',
  })
  assert.equal(escapeDrag.panel.window.__boardTest.getDrag(), null)
  escapeDrag.handle.dispatchEvent(
    'pointerup',
    pointerEvent('pointerup', { clientX: 24, clientY: 14 }),
  )
  await flush(3)
  assert.equal(escapeDrag.panel.approveRequests.length, 0)
  assert.equal(detailsIn(escapeDrag.panel.dom.content), undefined)
})

test('only a card whose fresh board read says available has a move handle', async () => {
  const ready = await startBoardPanel()
  assert.ok(moveHandleFor(ready.dom.content, 'AA-1'))
  assert.equal(ready.window.__boardTest.getMoves({ key: 'AA-1', repository: 'alpha' }, 'needs-you').length, 1)

  const notReady = await startBoardPanel({
    reviewRemoteRead: (args) =>
      approveRemoteAnswer(args.issue, {
        approval: { ready: false, reason: 'checks are failing', headMatches: true },
      }),
  })
  assert.equal(moveHandleFor(notReady.dom.content, 'AA-1'), null)
  assert.ok(cardByKey(notReady.dom.content, 'AA-1'))

  const reading = await startBoardPanel({ reviewRead: 'PENDING', reviewRemoteRead: 'PENDING' })
  assert.equal(moveHandleFor(reading.dom.content, 'AA-1'), null)

  const stale = await startBoardPanel({
    payload: {
      state: 'timed-out',
      reason: 'sample-timeout',
      readAt: '2026-02-01T12:05:00Z',
      snapshot: null,
      lastGood: { snapshot: approveSnapshot(), readAt: '2026-02-01T12:00:00Z' },
    },
  })
  assert.equal(moveHandleFor(stale.dom.content, 'AA-1'), null)

  const off = await startBoardPanel({
    snapshot: approveSnapshot({ actions: { approve: false } }),
  })
  assert.equal(moveHandleFor(off.dom.content, 'AA-1'), null)

  const questionOnlySnapshot = baseSnapshot({
    features: ['questions', 'ticket-detail', 'ticket-detail-remote', 'owner-approve'],
    actions: { approve: true },
    claims: [],
    questions: [
      {
        botId: 'factory-lead',
        number: 7,
        title: 'An invented question',
        text: 'Should this be plain text?',
        askCount: 1,
        issue: null,
        since: null,
      },
    ],
  })
  questionOnlySnapshot.ownerNeeds = ownerNeedsFor(questionOnlySnapshot)
  const questionOnly = await startBoardPanel({ snapshot: questionOnlySnapshot })
  const questionOnlyCard = cardsIn(questionOnly.dom.content).find((card) =>
    card.textContent.includes('An invented question'),
  )
  assert.ok(questionOnlyCard, 'the question only card is drawn')
  assert.equal(
    elements(questionOnlyCard).some((node) => hasClass(node, 'card-move-handle')),
    false,
  )
  assert.equal(
    elements(questionOnlyCard).some((node) => hasClass(node, 'question-open-panel')),
    false,
    'a question only card keeps its old controls',
  )

  const mergeLine = await startBoardPanel({
    snapshot: baseSnapshot({
      features: ['merge-line', 'ticket-detail', 'ticket-detail-remote', 'owner-approve'],
      actions: { approve: true },
      claims: [],
      mergeLine: [
        {
          place: 1,
          status: 'merging',
          issue: 'M-9',
          repository: 'alpha',
          pr: 9,
          waitingSince: null,
        },
      ],
    }),
  })
  assert.equal(moveHandleFor(mergeLine.dom.content, 'M-9'), null)
})

test('a refresh during a drag ends it with a plain message and sends nothing', async () => {
  const panel = await startBoardPanel()
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  panel.window.__boardTest.setDrop('merging')
  handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
  handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 24, clientY: 14 }))
  assert.ok(panel.window.__boardTest.getDrag())
  const changedClaim = claim({
    issue: 'AA-1',
    title: 'An invented ticket',
    repository: 'beta',
    stage: 'awaiting-approval',
    status: 'needs-you-approve-merge',
    needsOwner: true,
    ownerAction: 'Approve the merge',
    review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
    pr: {
      number: 42,
      url: 'https://github.com/example-org/beta/pull/42',
      state: 'open',
      checks: 'passing',
    },
  })
  panel.handlers['status.changed'](okPayload(approveSnapshot({ claims: [changedClaim] })))
  await flush(4)
  assert.equal(panel.window.__boardTest.getDrag(), null)
  assert.equal(detailsIn(panel.dom.content), undefined)
  assert.equal(panel.approveRequests.length, 0)
  const message = elements(cardByKey(panel.dom.content, 'AA-1')).find((node) =>
    hasClass(node, 'board-move-message'),
  )
  assert.ok(message)
  assert.equal(message.getAttribute('role'), 'status')
  assert.equal(message.textContent, 'This change was updated. Look at it again before you approve.')
  handle.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 24, clientY: 14 }))
  await flush(3)
  assert.equal(panel.approveRequests.length, 0)
})

test('a changed commit between the board read and panel reads drops the move intent', async () => {
  const HEAD_B = 'b'.repeat(40)
  let remoteCalls = 0
  const panel = await startBoardPanel({
    reviewRemoteRead: (args) => {
      remoteCalls += 1
      if (remoteCalls === 1) return approveRemoteAnswer(args.issue)
      return approveRemoteAnswer(args.issue, {
        pullRequest: {
          number: 42,
          state: 'open',
          headSha: HEAD_B,
          headShaShort: HEAD_B.slice(0, 12),
        },
      })
    },
  })
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  panel.window.__boardTest.setDrop('merging')
  dragPointerTo(
    handle,
    { clientX: 10, clientY: 10 },
    { clientX: 24, clientY: 14 },
    { clientX: 100, clientY: 100 },
  )
  await flush(5)
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.equal(panel.approveRequests.length, 0)
  const message = approveMessageIn(panel.dom.content)
  assert.ok(message)
  assert.equal(message.textContent, 'This change was updated. Look at it again before you approve.')
})

test('a board move on the open ticket re-reads the details after a new commit by button and drop', async () => {
  const HEAD_A = '0123456789abcdef0123456789abcdef01234567'
  const HEAD_B = 'b'.repeat(40)
  for (const action of ['button', 'drop']) {
    let nowValue = Date.parse('2026-02-01T12:00:00Z')
    let head = HEAD_A
    const panel = await startBoardPanel({
      now: () => nowValue,
      reviewRemoteRead: (args) =>
        approveRemoteAnswer(args.issue, {
          pullRequest: {
            number: 42,
            state: 'open',
            headSha: head,
            headShaShort: head.slice(0, 12),
          },
        }),
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    assert.ok(detailsIn(panel.dom.content), `${action}: the ticket panel is open`)
    assert.ok(approveButtonIn(panel.dom.content), `${action}: the old commit was ready`)

    head = HEAD_B
    panel.handlers['status.changed'](okPayload(approveSnapshot()))
    await flush(8)
    const handle = moveHandleFor(panel.dom.content, 'AA-1')
    assert.ok(handle, `${action}: the refreshed board keeps the move handle`)
    if (action === 'button') {
      handle.click()
    } else {
      panel.window.__boardTest.setDrop('merging')
      dragPointerTo(
        handle,
        { clientX: 10, clientY: 10 },
        { clientX: 24, clientY: 14 },
        { clientX: 24, clientY: 14 },
      )
    }
    await flush(8)
    const confirm = approveConfirmIn(panel.dom.content)
    assert.ok(confirm, `${action}: Are you sure? opens for the new commit`)
    assert.equal(
      elements(approveSectionIn(panel.dom.content)).filter((node) =>
        hasClass(node, 'approve-confirm'),
      ).length,
      1,
      `${action}: Are you sure? opens once`,
    )
    const facts = elements(confirm).find((node) => hasClass(node, 'approve-confirm-facts'))
    assert.ok(facts, `${action}: the facts are shown`)
    assert.match(facts.textContent, new RegExp(HEAD_B.slice(0, 12)), `${action}: the new commit is shown`)
    assert.doesNotMatch(
      facts.textContent,
      new RegExp(HEAD_A.slice(0, 12)),
      `${action}: the old commit is not shown`,
    )
    assert.equal(approveMessageIn(panel.dom.content), null, `${action}: no stale update message`)
    assert.equal(panel.approveRequests.length, 0, `${action}: opening the confirmation sends nothing`)
    nowValue += 1000
    approveConfirmButtonIn(panel.dom.content).click()
    await flush(5)
    assert.equal(panel.approveRequests.length, 1, `${action}: one confirm sends one request`)
    assert.deepEqual(
      panel.approveRequests[0].args,
      { issue: 'AA-1', head: HEAD_B },
      `${action}: the new commit is sent`,
    )
  }
})

test('a board move on the open ticket re-reads the details when the ticket becomes ready by button and drop', async () => {
  const HEAD_A = '0123456789abcdef0123456789abcdef01234567'
  for (const action of ['button', 'drop']) {
    let ready = false
    const panel = await startBoardPanel({
      reviewRemoteRead: (args) =>
        approveRemoteAnswer(args.issue, {
          approval: ready
            ? { ready: true, reason: null, headMatches: true }
            : { ready: true, reason: null, headMatches: false },
        }),
    })
    assert.equal(moveHandleFor(panel.dom.content, 'AA-1'), null, `${action}: not ready first`)
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(3)
    assert.ok(detailsIn(panel.dom.content), `${action}: the ticket panel is open`)
    assert.equal(
      approveReasonIn(panel.dom.content).textContent,
      'This ticket is not ready to approve',
      `${action}: the panel shows the not ready reason`,
    )

    ready = true
    panel.handlers['status.changed'](okPayload(approveSnapshot()))
    await flush(8)
    const handle = moveHandleFor(panel.dom.content, 'AA-1')
    assert.ok(handle, `${action}: the refreshed board adds the move handle`)
    if (action === 'button') {
      handle.click()
    } else {
      panel.window.__boardTest.setDrop('merging')
      dragPointerTo(
        handle,
        { clientX: 10, clientY: 10 },
        { clientX: 24, clientY: 14 },
        { clientX: 24, clientY: 14 },
      )
    }
    await flush(8)
    const confirm = approveConfirmIn(panel.dom.content)
    assert.ok(confirm, `${action}: Are you sure? opens when the fresh reads agree`)
    assert.equal(
      elements(approveSectionIn(panel.dom.content)).filter((node) =>
        hasClass(node, 'approve-confirm'),
      ).length,
      1,
      `${action}: Are you sure? opens once`,
    )
    const facts = elements(confirm).find((node) => hasClass(node, 'approve-confirm-facts'))
    assert.ok(facts, `${action}: the facts are shown`)
    assert.match(facts.textContent, new RegExp(HEAD_A.slice(0, 12)), `${action}: the commit is shown`)
    assert.equal(
      liveText(panel.dom.content).split('This ticket is not ready to approve').length - 1,
      0,
      `${action}: the old not ready reason is gone`,
    )
    assert.equal(panel.approveRequests.length, 0, `${action}: opening the confirmation sends nothing`)
  }
})

test('a failed approval leaves the card in Needs you with the fixed reason and clears on a ticket change', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await startBoardPanel({
    now: () => nowValue,
    approveRun: { state: 'claim-busy', issue: 'AA-1' },
  })
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  panel.window.__boardTest.setDrop('merging')
  dragPointerTo(
    handle,
    { clientX: 10, clientY: 10 },
    { clientX: 24, clientY: 14 },
    { clientX: 100, clientY: 100 },
  )
  await flush(4)
  assert.ok(approveConfirmIn(panel.dom.content))
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush(5)
  assert.equal(panel.approveRequests.length, 1)
  assert.match(
    approveMessageIn(panel.dom.content).textContent,
    /The factory is working on this ticket/,
  )
  assert.ok(
    elements(boardColumnByKey(panel.dom.content, 'needs-you')).some((node) =>
      hasClass(node, 'card') && node.getAttribute('data-ticket-key') === 'AA-1',
    ),
    'the card stays in Needs you',
  )
  const cardMessage = () =>
    elements(cardByKey(panel.dom.content, 'AA-1')).find((node) =>
      hasClass(node, 'board-move-message'),
    )
  assert.ok(cardMessage())
  assert.equal(cardMessage().getAttribute('role'), 'status')
  assert.equal(cardMessage().textContent, 'The factory is working on this ticket. Try again in a moment')

  panel.handlers['status.changed'](okPayload(approveSnapshot()))
  await flush(3)
  assert.ok(cardMessage(), 'the same ticket keeps the message after a refresh')
  const changed = approveSnapshot()
  changed.claims[0].title = 'An invented ticket with a changed title'
  panel.handlers['status.changed'](okPayload(changed))
  await flush(3)
  assert.equal(cardMessage(), undefined, 'a changed ticket clears the message')
})

test('a failed move message stays while the question list is unreadable and when the same questions return', async () => {
  const question = {
    botId: 'factory-lead',
    number: 51,
    title: 'An invented question',
    text: 'Should this wait?',
    askCount: 1,
    issue: 'AA-1',
    since: null,
  }
  function questionApprovalSnapshot(questions) {
    const snapshot = approveSnapshot({
      features: ['ticket-detail', 'ticket-detail-remote', 'owner-approve', 'questions'],
      questions,
    })
    snapshot.ownerNeeds = ownerNeedsFor(snapshot)
    return snapshot
  }
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await startBoardPanel({
    snapshot: questionApprovalSnapshot([question]),
    now: () => nowValue,
    approveRun: { state: 'claim-busy', issue: 'AA-1' },
  })
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  assert.ok(handle)
  panel.window.__boardTest.setDrop('merging')
  dragPointerTo(
    handle,
    { clientX: 10, clientY: 10 },
    { clientX: 24, clientY: 14 },
    { clientX: 24, clientY: 14 },
  )
  await flush(5)
  nowValue += 1000
  approveConfirmButtonIn(panel.dom.content).click()
  await flush(6)
  buttonByText(panel.dom.content, 'Close').click()
  await flush(3)
  const cardMessage = () =>
    elements(cardByKey(panel.dom.content, 'AA-1')).find((node) =>
      hasClass(node, 'board-move-message'),
    )
  assert.ok(cardMessage())
  assert.equal(cardMessage().textContent, 'The factory is working on this ticket. Try again in a moment')

  panel.handlers['status.changed'](okPayload(questionApprovalSnapshot(null)))
  await flush(4)
  assert.ok(cardMessage(), 'the unreadable question update keeps the failed move message')

  panel.handlers['status.changed'](okPayload(questionApprovalSnapshot([question])))
  await flush(4)
  assert.ok(cardMessage(), 'the same question returning keeps the failed move message')
})

test('a new move after a failed approval opens the confirmation again for each failed word by button and drop', async () => {
  const HEAD = '0123456789abcdef0123456789abcdef01234567'
  for (const word of ['claim-busy', 'unclear', 'changed']) {
    for (const action of ['button', 'drop']) {
      let nowValue = Date.parse('2026-02-01T12:00:00Z')
      const panel = await startBoardPanel({
        now: () => nowValue,
        approveRun: (args) => ({ state: word, issue: args.issue }),
      })
      async function startMove() {
        const handle = moveHandleFor(panel.dom.content, 'AA-1')
        assert.ok(handle, `${word} ${action}: move handle is present`)
        if (action === 'button') {
          handle.click()
        } else {
          panel.window.__boardTest.setDrop('merging')
          dragPointerTo(
            handle,
            { clientX: 10, clientY: 10 },
            { clientX: 24, clientY: 14 },
            { clientX: 24, clientY: 14 },
          )
        }
        await flush(7)
      }

      await startMove()
      assert.ok(approveConfirmIn(panel.dom.content), `${word} ${action}: first move opens the confirmation`)
      nowValue += 1000
      approveConfirmButtonIn(panel.dom.content).click()
      await flush(6)
      assert.equal(panel.approveRequests.length, 1, `${word} ${action}: first approval sends once`)
      assert.equal(approveConfirmIn(panel.dom.content), null, `${word} ${action}: confirmation closes after failure`)
      assert.ok(approveMessageIn(panel.dom.content), `${word} ${action}: failure message is shown`)

      buttonByText(panel.dom.content, 'Close').click()
      await flush(3)
      assert.equal(detailsIn(panel.dom.content), undefined, `${word} ${action}: the ticket closed`)

      await startMove()
      assert.ok(
        approveConfirmIn(panel.dom.content),
        `${word} ${action}: a new move after failure opens Are you sure?`,
      )
      assert.equal(panel.approveRequests.length, 1, `${word} ${action}: opening the confirmation sends nothing`)
      nowValue += 1000
      approveConfirmButtonIn(panel.dom.content).click()
      await flush(6)
      assert.equal(panel.approveRequests.length, 2, `${word} ${action}: confirming the retry sends a second request`)
      assert.deepEqual(panel.approveRequests[1].args, { issue: 'AA-1', head: HEAD })
    }
  }
})

test('a new move while an earlier approval is still running keeps the sending line and sends nothing more', async () => {
  for (const action of ['button', 'drop']) {
    let nowValue = Date.parse('2026-02-01T12:00:00Z')
    const pending = deferred()
    const panel = await startBoardPanel({
      now: () => nowValue,
      approveRun: () => pending.promise,
    })
    async function startMove() {
      const handle = moveHandleFor(panel.dom.content, 'AA-1')
      assert.ok(handle)
      if (action === 'button') {
        handle.click()
      } else {
        panel.window.__boardTest.setDrop('merging')
        dragPointerTo(
          handle,
          { clientX: 10, clientY: 10 },
          { clientX: 24, clientY: 14 },
          { clientX: 24, clientY: 14 },
        )
      }
      await flush(7)
    }

    await startMove()
    assert.ok(approveConfirmIn(panel.dom.content))
    nowValue += 1000
    approveConfirmButtonIn(panel.dom.content).click()
    await flush(4)
    assert.equal(panel.approveRequests.length, 1)
    buttonByText(panel.dom.content, 'Close').click()
    await flush(3)

    await startMove()
    assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: no second confirmation while sending`)
    assert.ok(approveSendingIn(panel.dom.content), `${action}: the sending line stays visible`)
    assert.equal(panel.approveRequests.length, 1, `${action}: no second approval request was sent`)
  }
})

function foldingSnapshot(overrides = {}) {
  const snapshot = baseSnapshot({
    features: ['questions'],
    claims: [
      claim({
        issue: 'N-1',
        title: 'A needs you ticket',
        stage: 'dev',
        status: 'working',
        needsOwner: true,
        ownerAction: 'Needs a decision',
      }),
      claim({ issue: 'B-1', title: 'A building ticket', stage: 'dev', status: 'working' }),
    ],
    questions: overrides.questions || [],
    ...overrides,
  })
  snapshot.ownerNeeds = ownerNeedsFor(snapshot)
  return snapshot
}

test('columns fold by click, Enter and Space and keep name, count and focus', async () => {
  const panel = await startBoardPanel({ snapshot: foldingSnapshot() })
  for (const key of ['needs-you', 'planning', 'building', 'checking', 'merging']) {
    const button = foldButtonFor(panel.dom.content, key)
    assert.ok(button, `${key} has a fold button`)
    assert.equal(button.getAttribute('aria-expanded'), 'true')
    assert.equal(button.getAttribute('aria-controls'), 'board-column-list-' + key)
    assert.ok(
      elements(panel.dom.content).some(
        (node) => node.id === 'board-column-list-' + key,
      ),
    )
  }
  const planning = boardColumnByKey(panel.dom.content, 'planning')
  assert.ok(planning)
  assert.equal(
    elements(planning).some((node) => hasClass(node, 'column-empty')),
    true,
    'the empty column stays open on its own',
  )

  const heading = elements(boardColumnByKey(panel.dom.content, 'building')).find(
    (node) => node.tagName === 'H2',
  )
  assert.equal(heading.textContent, 'Building')
  assert.equal(foldButtonFor(panel.dom.content, 'building').tagName, 'BUTTON')
  foldButtonFor(panel.dom.content, 'building').click()
  await flush()
  const closedButton = foldButtonFor(panel.dom.content, 'building')
  assert.equal(closedButton.getAttribute('aria-expanded'), 'false')
  assert.equal(panel.dom.sessionStatus.textContent, 'Building is closed')
  assert.equal(panel.dom.document.activeElement, closedButton)
  const closedColumn = boardColumnByKey(panel.dom.content, 'building')
  assert.match(closedColumn.textContent, /Building/)
  assert.equal(
    elements(closedColumn).find((node) => hasClass(node, 'count-badge')).textContent,
    '1',
  )
  assert.equal(cardByKey(closedColumn, 'B-1'), undefined, 'the folded card list is left out')
  assert.equal(elements(closedColumn).some((node) => hasClass(node, 'column-empty')), false)
  assert.equal(styleSource.includes('writing-mode'), false)

  passEventThroughNodeThenWindow(closedButton, panel.windowListeners, {
    type: 'keydown',
    key: 'Enter',
  })
  await flush()
  assert.equal(foldButtonFor(panel.dom.content, 'building').getAttribute('aria-expanded'), 'true')
  assert.equal(panel.dom.sessionStatus.textContent, 'Building is open')
  assert.ok(cardByKey(panel.dom.content, 'B-1'))

  passEventThroughNodeThenWindow(foldButtonFor(panel.dom.content, 'building'), panel.windowListeners, {
    type: 'keydown',
    key: ' ',
  })
  await flush()
  assert.equal(foldButtonFor(panel.dom.content, 'building').getAttribute('aria-expanded'), 'false')
  assert.equal(panel.dom.sessionStatus.textContent, 'Building is closed')
  assert.equal(foldButtonFor(panel.dom.content, 'planning').getAttribute('aria-expanded'), 'true')
})

test('Needs you reopens for a new ticket or question but not for the same ones after refresh', async () => {
  const first = foldingSnapshot()
  const panel = await startBoardPanel({ snapshot: first })
  foldButtonFor(panel.dom.content, 'needs-you').click()
  await flush()
  assert.equal(foldButtonFor(panel.dom.content, 'needs-you').getAttribute('aria-expanded'), 'false')
  panel.handlers['status.changed'](okPayload(foldingSnapshot()))
  await flush(4)
  assert.equal(
    foldButtonFor(panel.dom.content, 'needs-you').getAttribute('aria-expanded'),
    'false',
    'the same cards keep the column folded',
  )
  const withNewTicket = foldingSnapshot({
    claims: [
      ...foldingSnapshot().claims,
      claim({
        issue: 'N-2',
        title: 'Another needs you ticket',
        stage: 'dev',
        status: 'working',
        needsOwner: true,
        ownerAction: 'Needs a decision',
      }),
    ],
  })
  panel.handlers['status.changed'](okPayload(withNewTicket))
  await flush(4)
  assert.equal(foldButtonFor(panel.dom.content, 'needs-you').getAttribute('aria-expanded'), 'true')
  assert.equal(panel.dom.sessionStatus.textContent, 'Needs you is open')
  assert.ok(cardByKey(panel.dom.content, 'N-2'))

  const questionOne = {
    botId: 'factory-lead',
    number: 1,
    title: 'An invented question',
    text: 'Should this wait?',
    askCount: 1,
    issue: 'N-1',
    since: null,
  }
  const questionTwo = {
    botId: 'factory-lead',
    number: 2,
    title: 'A second invented question',
    text: 'Should this wait too?',
    askCount: 1,
    issue: 'N-1',
    since: null,
  }
  const withQuestion = await startBoardPanel({
    snapshot: foldingSnapshot({ questions: [questionOne] }),
  })
  foldButtonFor(withQuestion.dom.content, 'needs-you').click()
  await flush()
  withQuestion.handlers['status.changed'](
    okPayload(foldingSnapshot({ questions: [questionOne] })),
  )
  await flush(4)
  assert.equal(
    foldButtonFor(withQuestion.dom.content, 'needs-you').getAttribute('aria-expanded'),
    'false',
  )
  withQuestion.handlers['status.changed'](
    okPayload(foldingSnapshot({ questions: [questionOne, questionTwo] })),
  )
  await flush(4)
  assert.equal(
    foldButtonFor(withQuestion.dom.content, 'needs-you').getAttribute('aria-expanded'),
    'true',
  )
  assert.equal(withQuestion.dom.sessionStatus.textContent, 'Needs you is open')
})

test('a folded Needs you keeps its seen set across an unreadable question or owner queue read', async () => {
  const questionOne = {
    botId: 'factory-lead',
    number: 11,
    title: 'An invented question',
    text: 'Should this stay folded?',
    askCount: 1,
    issue: 'N-1',
    since: null,
  }
  const questionsPanel = await startBoardPanel({
    snapshot: questionSnapshot([questionOne]),
  })
  foldButtonFor(questionsPanel.dom.content, 'needs-you').click()
  await flush()
  assert.equal(
    foldButtonFor(questionsPanel.dom.content, 'needs-you').getAttribute('aria-expanded'),
    'false',
  )
  const questionsUnreadable = questionSnapshot([questionOne])
  questionsUnreadable.questions = null
  questionsUnreadable.ownerNeeds = ownerNeedsFor(questionsUnreadable)
  questionsPanel.handlers['status.changed'](okPayload(questionsUnreadable))
  await flush(4)
  assert.equal(
    foldButtonFor(questionsPanel.dom.content, 'needs-you').getAttribute('aria-expanded'),
    'false',
    'the unreadable question update keeps the column folded',
  )
  questionsPanel.handlers['status.changed'](okPayload(questionSnapshot([questionOne])))
  await flush(4)
  assert.equal(
    foldButtonFor(questionsPanel.dom.content, 'needs-you').getAttribute('aria-expanded'),
    'false',
    'the same question does not count as new when it returns',
  )
  assert.equal(questionsPanel.dom.sessionStatus.textContent, 'Needs you is closed')

  const queueItem = {
    type: 'decision',
    issue: 'O-1',
    title: 'An invented owner queue item',
    since: '2026-02-01T11:00:00Z',
    url: null,
  }
  const queuePanel = await startBoardPanel({
    snapshot: foldingSnapshot({ ownerQueue: [queueItem] }),
  })
  foldButtonFor(queuePanel.dom.content, 'needs-you').click()
  await flush()
  assert.equal(
    foldButtonFor(queuePanel.dom.content, 'needs-you').getAttribute('aria-expanded'),
    'false',
  )
  queuePanel.handlers['status.changed'](okPayload(foldingSnapshot({ ownerQueue: null })))
  await flush(4)
  assert.equal(
    foldButtonFor(queuePanel.dom.content, 'needs-you').getAttribute('aria-expanded'),
    'false',
    'the unreadable owner queue update keeps the column folded',
  )
  queuePanel.handlers['status.changed'](
    okPayload(foldingSnapshot({ ownerQueue: [queueItem] })),
  )
  await flush(4)
  assert.equal(
    foldButtonFor(queuePanel.dom.content, 'needs-you').getAttribute('aria-expanded'),
    'false',
    'the same owner queue item does not count as new when it returns',
  )
  assert.equal(queuePanel.dom.sessionStatus.textContent, 'Needs you is closed')
})

test('every card names its progress step and unknown or non implementation tickets invent none', async () => {
  const snapshot = baseSnapshot({
    features: ['merge-line'],
    claims: [
      claim({
        issue: 'P-1',
        title: 'A built ticket',
        kind: 'impl',
        stage: 'dev',
        status: 'working',
      }),
      claim({
        issue: 'U-1',
        title: 'An unknown stage ticket',
        kind: 'impl',
        stage: 'mystery',
        status: 'working',
      }),
      claim({
        issue: 'I-1',
        title: 'An idea ticket',
        kind: 'idea',
        stage: 'spec',
        status: 'working',
      }),
    ],
    mergeLine: [
      {
        place: 1,
        status: 'merging',
        issue: 'M-9',
        repository: 'alpha',
        pr: 9,
        waitingSince: null,
      },
    ],
  })
  const panel = await startBoardPanel({ snapshot })
  const built = elements(cardByKey(panel.dom.content, 'P-1')).find((node) =>
    hasClass(node, 'card-progress'),
  )
  assert.ok(built)
  assert.equal(built.getAttribute('role'), 'img')
  assert.equal(built.getAttribute('aria-label'), 'Built, step 2 of 6')
  assert.match(built.textContent, /Built, step 2 of 6/)
  const segments = elements(built).filter((node) => hasClass(node, 'card-progress-segment'))
  assert.equal(segments.length, 6)
  assert.equal(
    segments.filter((node) => hasClass(node, 'card-progress-segment-done')).length,
    1,
  )

  for (const key of ['U-1', 'I-1']) {
    const progress = elements(cardByKey(panel.dom.content, key)).find((node) =>
      hasClass(node, 'card-progress'),
    )
    assert.ok(progress)
    assert.equal(progress.getAttribute('aria-label'), 'Progress not known')
    assert.match(progress.textContent, /Progress not known/)
    assert.equal(
      elements(progress).some((node) => hasClass(node, 'card-progress-segment')),
      false,
      `${key} shows no invented segments`,
    )
  }
  const mergeCard = cardByKey(panel.dom.content, 'M-9')
  assert.ok(mergeCard)
  assert.equal(
    elements(mergeCard).some((node) => hasClass(node, 'card-progress')),
    false,
    'a merge line card without a claim has no progress line',
  )
})

test('a claimless or kindless ticket card shows no progress line and no invented step', async () => {
  const panel = await startBoardPanel({
    snapshot: baseSnapshot({
      claims: [
        claim({
          issue: 'NK-1',
          title: 'Missing kind',
          kind: null,
          stage: 'dev',
          status: 'working',
        }),
      ],
      ownerQueue: [
        {
          type: 'decision',
          issue: 'QQ-1',
          title: 'Choose the date',
          since: '2026-02-01T11:00:00Z',
          url: 'https://linear.app/example/issue/QQ-1',
        },
      ],
    }),
  })
  for (const key of ['QQ-1', 'NK-1']) {
    const card = cardByKey(panel.dom.content, key)
    assert.ok(card)
    assert.equal(elements(card).some((node) => hasClass(node, 'card-progress-track')), false)
    const progress = elements(card).find((node) => hasClass(node, 'card-progress'))
    assert.ok(progress)
    assert.equal(progress.getAttribute('aria-label'), 'Progress not known')
    assert.match(progress.textContent, /Progress not known/)
  }
})

test('the card progress segments use theme tokens and no invented progress', () => {
  const segment = tokenBlock(styleSource, '.card-progress-segment {')
  assert.match(segment, /background:\s*var\(--sf-border\)/)
  const done = tokenBlock(styleSource, '.card-progress-segment-done {')
  assert.match(done, /background:\s*var\(--sf-text\)/)
  const words = styleSource.match(/(?:^|\n)\s*\.card-progress-words\s*\{([^}]*)\}/s)
  assert.ok(words)
  assert.match(words[1], /color:\s*var\(--sf-card-muted\)/)
})

function questionSnapshot(questions) {
  const snapshot = foldingSnapshot({ questions })
  snapshot.ownerNeeds = ownerNeedsFor(snapshot)
  return snapshot
}

const THREE_QUESTIONS = [
  {
    botId: 'factory-lead',
    number: 101,
    title: 'First invented question',
    text: 'What should the first answer be?',
    askCount: 1,
    issue: 'N-1',
    since: '2026-01-15T08:50:00Z',
  },
  {
    botId: 'factory-lead',
    number: 102,
    title: 'Second invented question',
    text: 'What should come next?',
    askCount: 1,
    issue: 'N-1',
    since: '2026-01-15T09:10:00Z',
  },
  {
    botId: 'factory-lead',
    number: 103,
    title: 'Third invented question',
    text: 'What about the last one?',
    askCount: 1,
    issue: 'N-1',
    since: null,
  },
]

test('a waiting question opens read only in the panel and stays tied to its card number', async () => {
  const panel = await startBoardPanel({
    snapshot: questionSnapshot(THREE_QUESTIONS),
  })
  const card = cardByKey(panel.dom.content, 'N-1')
  assert.ok(card)
  const cardButtons = elements(card).filter((node) => node.tagName === 'BUTTON')
  assert.ok(cardButtons.some((node) => node.textContent === 'Open the card in Orca'))
  const openQuestionButton = elements(card).find((node) =>
    hasClass(node, 'question-open-panel'),
  )
  assert.ok(openQuestionButton)
  assert.equal(openQuestionButton.textContent, 'Open the question')
  openQuestionButton.click()
  await flush(4)
  assert.equal(panel.dom.document.activeElement, focusNodeIn(panel.dom.content, 'questions-heading|N-1'))
  const questionSection = elements(panel.dom.content).find((node) =>
    hasClass(node, 'details-questions'),
  )
  assert.ok(questionSection)
  assert.match(questionSection.textContent, /First invented question/)
  assert.match(questionSection.textContent, /What should the first answer be\?/)
  assert.match(questionSection.textContent, /and 2 more/)
  assert.match(questionSection.textContent, /Answering happens in Orca\./)
  assert.match(detailsText(panel.dom.content), /N-1/)
  assert.deepEqual(
    elements(questionSection)
      .filter((node) => node.tagName === 'BUTTON')
      .map((node) => node.textContent),
    ['Open the card in Orca'],
    'there are no answer controls',
  )
  assert.equal(
    elements(questionSection).some(
      (node) => node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT',
    ),
    false,
  )
  assert.equal(
    panel.requests.some((item) => item.method === 'card.open' || item.method === 'approve.run'),
    false,
  )

  panel.handlers['status.changed'](okPayload(questionSnapshot(THREE_QUESTIONS.slice(1))))
  await flush(4)
  const afterQuestionSection = elements(panel.dom.content).find((node) =>
    hasClass(node, 'details-questions'),
  )
  assert.ok(afterQuestionSection)
  assert.match(afterQuestionSection.textContent, /This question is no longer waiting\./)
  assert.doesNotMatch(afterQuestionSection.textContent, /What should come next\?/)
})

test('an open question says it could not be read when the question list is unreadable or unsupported', async () => {
  const panel = await startBoardPanel({
    snapshot: questionSnapshot(THREE_QUESTIONS),
  })
  const openQuestionButton = elements(cardByKey(panel.dom.content, 'N-1')).find((node) =>
    hasClass(node, 'question-open-panel'),
  )
  assert.ok(openQuestionButton)
  openQuestionButton.click()
  await flush(4)

  const unreadable = questionSnapshot(THREE_QUESTIONS)
  unreadable.questions = null
  unreadable.ownerNeeds = ownerNeedsFor(unreadable)
  panel.handlers['status.changed'](okPayload(unreadable))
  await flush(4)
  let questionSection = elements(panel.dom.content).find((node) =>
    hasClass(node, 'details-questions'),
  )
  assert.ok(questionSection)
  assert.match(questionSection.textContent, /could not be read/)
  assert.doesNotMatch(questionSection.textContent, /no longer waiting/)
  assert.doesNotMatch(questionSection.textContent, /What should the first answer be\?/)

  panel.handlers['status.changed'](okPayload(questionSnapshot(THREE_QUESTIONS)))
  await flush(4)
  questionSection = elements(panel.dom.content).find((node) => hasClass(node, 'details-questions'))
  assert.ok(questionSection)
  assert.match(questionSection.textContent, /What should the first answer be\?/)

  const unsupported = questionSnapshot(THREE_QUESTIONS)
  unsupported.features = []
  unsupported.ownerNeeds = ownerNeedsFor(unsupported)
  panel.handlers['status.changed'](okPayload(unsupported))
  await flush(4)
  questionSection = elements(panel.dom.content).find((node) => hasClass(node, 'details-questions'))
  assert.ok(questionSection)
  assert.match(questionSection.textContent, /could not be read/)
  assert.doesNotMatch(questionSection.textContent, /no longer waiting/)
})

test('the five new demo states draw their finished picture on load without a worker', async () => {
  async function demo(state, extra = '') {
    const panel = await startPanel({
      noOrca: true,
      location: {
        protocol: 'https:',
        search: `?demo=1&surface=editor&width=1280&state=${state}${extra}`,
      },
    })
    await flush(4)
    return panel
  }

  const folded = await demo('board-folded')
  const foldedColumn = boardColumnByKey(folded.dom.content, 'building')
  assert.ok(foldedColumn)
  assert.equal(foldButtonFor(folded.dom.content, 'building').getAttribute('aria-expanded'), 'false')
  assert.match(foldedColumn.textContent, /Building/)
  assert.ok(Number(elements(foldedColumn).find((node) => hasClass(node, 'count-badge')).textContent) > 0)
  assert.equal(elements(foldedColumn).some((node) => hasClass(node, 'card')), false)

  const drag = await demo('board-drag')
  const draggedCard = cardByKey(drag.dom.content, 'ZZ-102')
  assert.ok(draggedCard)
  assert.equal(hasClass(draggedCard, 'card-dragging'), true)
  assert.match(draggedCard.textContent, /Picked up/)
  const marked = boardColumns(drag.dom.content).filter((column) =>
    hasClass(column, 'board-column-drop-ready'),
  )
  assert.equal(marked.length, 1)
  assert.equal(marked[0].getAttribute('data-column'), 'merging')
  assert.match(marked[0].textContent, /Drop here to approve/)

  const move = await demo('board-move')
  const moveButton = elements(move.dom.content).find((node) =>
    hasClass(node, 'demo-board-move-button'),
  )
  assert.ok(moveButton)
  assert.equal(moveButton.getAttribute('data-demo-only'), 'true')
  assert.ok(cardByKey(boardColumnByKey(move.dom.content, 'needs-you'), 'ZZ-102'))
  moveButton.click()
  await flush(4)
  assert.equal(
    elements(move.dom.content).some((node) => hasClass(node, 'demo-board-move-button')),
    false,
  )
  assert.ok(cardByKey(boardColumnByKey(move.dom.content, 'merging'), 'ZZ-102'))
  const movedCard = cardByKey(move.dom.content, 'ZZ-102')
  assert.equal(hasClass(movedCard, 'card-moved'), true)
  assert.notEqual(movedCard.style.getPropertyValue('--sf-move-from-x'), '')
  assert.notEqual(movedCard.style.getPropertyValue('--sf-move-from-y'), '')

  const failed = await demo('approve-failed')
  assert.ok(cardByKey(boardColumnByKey(failed.dom.content, 'needs-you'), 'ZZ-102'))
  const failedMessage = elements(cardByKey(failed.dom.content, 'ZZ-102')).find((node) =>
    hasClass(node, 'board-move-message'),
  )
  assert.ok(failedMessage)
  assert.equal(failedMessage.getAttribute('role'), 'status')
  assert.match(failedMessage.textContent, /No clear answer\. Check the pull request/)

  const question = await demo('question-open')
  const questionSection = elements(question.dom.content).find((node) =>
    hasClass(node, 'details-questions'),
  )
  assert.ok(questionSection)
  assert.match(questionSection.textContent, /Should the total include tax\?/)
  assert.match(questionSection.textContent, /and 2 more/)
  assert.match(questionSection.textContent, /Answering happens in Orca\./)
  assert.deepEqual(
    elements(questionSection)
      .filter((node) => node.tagName === 'BUTTON')
      .map((node) => node.textContent),
    ['Open the card in Orca'],
  )
  assert.equal(question.dom.document.activeElement, focusNodeIn(question.dom.content, 'questions-heading|ZZ-106'))
})

test('the board move list is one small entry that a second move can extend without changing drag code', async () => {
  const panel = await startBoardPanel()
  const moves = panel.window.__boardTest.getBoardMoves()
  assert.equal(moves.length, 2)
  assert.equal(moves[0].id, 'approve')
  assert.equal(moves[0].from, 'needs-you')
  assert.equal(moves[0].to, 'merging')
  assert.equal(moves[0].label, 'Move to Merging')
  assert.equal(moves[0].dropWords, 'Drop here to approve')
  assert.equal(moves[1].id, 'release')
  assert.equal(moves[1].from, 'unreleased')
  assert.equal(moves[1].to, 'planning')
  assert.equal(moves[1].label, 'Release')
  assert.equal(moves[1].dropWords, 'Drop here to release')
  const calls = []
  panel.window.__boardTest.pushMove({
    id: 'start',
    from: 'planning',
    to: 'building',
    label: 'Move to Building',
    dropWords: 'Drop here to start',
    can: () => true,
    start: (key) => calls.push(key),
  })
  const custom = panel.window.__boardTest.getMoves({ key: 'P-1' }, 'planning')
  assert.equal(custom.length, 1)
  assert.equal(custom[0].id, 'start')
  assert.equal(
    panel.window.__boardTest.getMoves({ key: 'AA-1', repository: 'alpha' }, 'needs-you').length,
    1,
  )
  panel.window.__boardTest.startMove(custom[0], { key: 'P-1' })
  assert.deepEqual(calls, ['P-1'])
})

test('the move button works by keyboard and in the narrow side panel list where dragging is off', async () => {
  const keyboard = await startBoardPanel()
  const handle = moveHandleFor(keyboard.dom.content, 'AA-1')
  passEventThroughNodeThenWindow(handle, keyboard.windowListeners, {
    type: 'keydown',
    key: 'Enter',
  })
  await flush(5)
  assert.ok(approveConfirmIn(keyboard.dom.content))
  assert.equal(keyboard.approveRequests.length, 0)

  const narrow = await startBoardPanel({ surface: 'panel' })
  resizePanelWidth(narrow, 700)
  await flush(4)
  assert.ok(boardIn(narrow.dom.content))
  resizePanelWidth(narrow, 400)
  await flush(3)
  assert.equal(elements(narrow.dom.content).some((node) => hasClass(node, 'board')), false)
  const listHandle = moveHandleFor(narrow.dom.content, 'AA-1')
  assert.ok(listHandle, 'the narrow list has the move button')
  listHandle.dispatchEvent(
    'pointerdown',
    pointerEvent('pointerdown', { clientX: 10, clientY: 10 }),
  )
  listHandle.dispatchEvent(
    'pointermove',
    pointerEvent('pointermove', { clientX: 24, clientY: 14 }),
  )
  assert.equal(narrow.window.__boardTest.getDrag(), null, 'the list does not start a drag')
  listHandle.click()
  await flush(5)
  assert.ok(approveConfirmIn(narrow.dom.content))
})

test('the board changes write no browser storage and keep the width and motion guards', async () => {
  assert.doesNotMatch(scriptSource, /localStorage|sessionStorage|document\.cookie/)
  assert.doesNotMatch(scriptSource, /clientWidth|window\.innerWidth|matchMedia/)
  const panel = await startBoardPanel()
  moveHandleFor(panel.dom.content, 'AA-1').click()
  await flush(4)
  assert.equal(panel.approveRequests.length, 0)
})

function twoApproveSnapshot() {
  const snapshot = approveSnapshot()
  snapshot.claims.push(
    claim({
      issue: 'BB-2',
      title: 'A second invented ticket',
      repository: 'alpha',
      stage: 'awaiting-approval',
      status: 'needs-you-approve-merge',
      needsOwner: true,
      ownerAction: 'Approve the merge',
      review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
      pr: {
        number: 43,
        url: 'https://github.com/example-org/alpha/pull/43',
        state: 'open',
        checks: 'passing',
      },
    }),
  )
  return snapshot
}

test('an unchanged status update keeps the ready board read, focus and later tickets while refreshing', async () => {
  const pendingLocal = deferred()
  const pendingRemote = deferred()
  let localCalls = 0
  let remoteCalls = 0
  const panel = await startBoardPanel({
    snapshot: twoApproveSnapshot(),
    reviewRead: (args) => {
      localCalls += 1
      if (localCalls <= 2) return sampleReviewAnswer(args.issue, { prNumber: 42 })
      if (args.issue === 'AA-1') return pendingLocal.promise
      return sampleReviewAnswer(args.issue, { prNumber: 43 })
    },
    reviewRemoteRead: (args) => {
      remoteCalls += 1
      if (remoteCalls <= 2) return approveRemoteAnswer(args.issue)
      if (args.issue === 'AA-1') return pendingRemote.promise
      return approveRemoteAnswer(args.issue)
    },
  })
  const first = moveHandleFor(panel.dom.content, 'AA-1')
  const second = moveHandleFor(panel.dom.content, 'BB-2')
  assert.ok(first)
  assert.ok(second)
  first.focus()
  assert.equal(panel.dom.document.activeElement, first)

  panel.handlers['status.changed'](okPayload(twoApproveSnapshot()))
  await flush(3)
  const firstDuring = moveHandleFor(panel.dom.content, 'AA-1')
  const secondDuring = moveHandleFor(panel.dom.content, 'BB-2')
  assert.ok(firstDuring, 'the ready handle stays while its refresh read is pending')
  assert.ok(secondDuring, 'a later ticket is not reset while it waits in the queue')
  assert.equal(panel.dom.document.activeElement, firstDuring, 'focus stays on Move to Merging')
  assert.equal(localCalls, 3, 'only the first refresh read started')

  pendingLocal.resolve(sampleReviewAnswer('AA-1', { prNumber: 42 }))
  pendingRemote.resolve(approveRemoteAnswer('AA-1'))
  await flush(8)
  assert.ok(moveHandleFor(panel.dom.content, 'AA-1'))
  assert.ok(moveHandleFor(panel.dom.content, 'BB-2'))
  assert.equal(localCalls, 4, 'the second refresh read then runs once')
  assert.equal(remoteCalls, 4)
})

test('a drag released during an unchanged refresh opens the confirmation without a stale message', async () => {
  const pendingLocal = deferred()
  const pendingRemote = deferred()
  let localCalls = 0
  let remoteCalls = 0
  const panel = await startBoardPanel({
    reviewRead: (args) => {
      localCalls += 1
      if (localCalls === 1) return sampleReviewAnswer(args.issue, { prNumber: 42 })
      return pendingLocal.promise
    },
    reviewRemoteRead: (args) => {
      remoteCalls += 1
      if (remoteCalls === 1) return approveRemoteAnswer(args.issue)
      return pendingRemote.promise
    },
  })
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  assert.ok(handle)
  panel.window.__boardTest.setDrop('merging')
  handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
  handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 24, clientY: 14 }))
  assert.ok(panel.window.__boardTest.getDrag())

  panel.handlers['status.changed'](okPayload(approveSnapshot()))
  await flush(3)
  assert.ok(panel.window.__boardTest.getDrag(), 'the drag stays active while refreshing')
  const current = moveHandleFor(panel.dom.content, 'AA-1')
  assert.ok(current)
  current.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 24, clientY: 14 }))
  pendingLocal.resolve(sampleReviewAnswer('AA-1', { prNumber: 42 }))
  pendingRemote.resolve(approveRemoteAnswer('AA-1'))
  await flush(8)
  assert.ok(approveConfirmIn(panel.dom.content), 'the confirmation opens after the drop')
  assert.equal(
    elements(panel.dom.content).some((node) => hasClass(node, 'board-move-message')),
    false,
    'no stale details message is left on the card',
  )
  assert.equal(panel.approveRequests.length, 0)
})

test('leaving Approve several queues board reads again and brings the move handles back', async () => {
  const panel = await startBoardPanel({ snapshot: twoApproveSnapshot() })
  assert.ok(moveHandleFor(panel.dom.content, 'AA-1'))
  const entry = elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button'))
  assert.ok(entry)
  entry.click()
  await flush(6)
  const back = elements(panel.dom.content).find((node) => hasClass(node, 'batch-back'))
  assert.ok(back)
  back.click()
  await flush(8)
  assert.ok(moveHandleFor(panel.dom.content, 'AA-1'), 'the handle returns after leaving Approve several')
  assert.ok(moveHandleFor(panel.dom.content, 'BB-2'))
})

test('opening the last approval result from a ticket clears a pending move intent', async () => {
  const pending = deferred()
  let localCalls = 0
  const appendScript =
    BOARD_TEST_SCRIPT +
    '\nwindow.__batchOfferTest = {' +
    '  show: function () {' +
    '    batchLastConfirmationId = \'conf-offer-1\';' +
    '    batchShownId = \'conf-offer-1\';' +
    '    batchLastRecord = { state: \'done\', confirmationId: \'conf-offer-1\', running: false, total: 0, done: 0, entries: [] };' +
    '    batchFlow = \'result\';' +
    '    batchOpen = false;' +
    '    batchLastLost = false;' +
    '    renderCurrentSnapshot();' +
    '  },' +
    '  getOpenQuestion: function () { return openQuestion; },' +
    '};\n'
  const panel = await startBoardPanel({
    reviewRead: (args) => {
      localCalls += 1
      if (localCalls === 1) return sampleReviewAnswer(args.issue, { prNumber: 42 })
      return pending.promise
    },
    appendScript,
  })
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  assert.ok(handle)
  handle.click()
  await flush(5)
  assert.ok(panel.window.__boardTest.getIntent(), 'the move intent waits for the fresh detail reads')
  panel.window.__batchOfferTest.show()
  const open = elements(panel.dom.content).find((node) => hasClass(node, 'batch-offer-open'))
  assert.ok(open)
  open.click()
  await flush(5)
  assert.equal(
    panel.window.__boardTest.getIntent(),
    null,
    'the pending move intent does not survive opening the last approval result',
  )
  assert.equal(panel.window.__batchOfferTest.getOpenQuestion(), null)
})

test('an old board read finishing does not clear the active Approve several read', async () => {
  function reader() {
    const calls = {}
    function next(issue) {
      if (!calls[issue]) calls[issue] = []
      const entry = deferred()
      calls[issue].push(entry)
      return entry.promise
    }
    return { calls, next }
  }
  const readerState = reader()
  const appendScript =
    BOARD_TEST_SCRIPT +
    '\nwindow.__batchTest = { pump: batchPumpReads, active: function () { return batchReadActive; } };\n'
  const panel = await startBoardPanel({
    snapshot: twoApproveSnapshot(),
    reviewRead: (args) => readerState.next(args.issue),
    appendScript,
  })
  assert.equal(panel.reviewRequests.filter((request) => request.args.issue === 'AA-1').length, 1)
  assert.equal(panel.reviewRequests.filter((request) => request.args.issue === 'BB-2').length, 0)

  const entry = elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button'))
  assert.ok(entry)
  entry.click()
  await flush(5)
  assert.equal(panel.reviewRequests.filter((request) => request.args.issue === 'AA-1').length, 2)
  assert.equal(panel.reviewRequests.filter((request) => request.args.issue === 'BB-2').length, 0)
  assert.equal(panel.window.__batchTest.active(), 'AA-1')

  readerState.calls['AA-1'][0].resolve(sampleReviewAnswer('AA-1', { prNumber: 42 }))
  await flush(5)
  assert.equal(
    panel.window.__batchTest.active(),
    'AA-1',
    'the replaced board read does not clear the new active read',
  )
  panel.window.__batchTest.pump()
  await flush(3)
  assert.equal(
    panel.reviewRequests.filter((request) => request.args.issue === 'BB-2').length,
    0,
    'the next read waits for the active read',
  )

  readerState.calls['AA-1'][1].resolve(sampleReviewAnswer('AA-1', { prNumber: 42 }))
  await flush(6)
  assert.equal(panel.reviewRequests.filter((request) => request.args.issue === 'BB-2').length, 1)
  readerState.calls['BB-2'][0].resolve(sampleReviewAnswer('BB-2', { prNumber: 43 }))
  await flush(6)
})

test('Escape cancels a drag and suppresses the click the browser sends on release', async () => {
  const panel = await startBoardPanel()
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  panel.window.__boardTest.setDrop('merging')
  handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
  handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 24, clientY: 14 }))
  assert.ok(panel.window.__boardTest.getDrag())
  passEventThroughNodeThenWindow(handle, panel.windowListeners, { type: 'keydown', key: 'Escape' })
  assert.equal(panel.window.__boardTest.getDrag(), null)
  handle.click()
  await flush(4)
  assert.equal(detailsIn(panel.dom.content), undefined, 'the release click opens nothing')
  assert.equal(approveConfirmIn(panel.dom.content), null)
  assert.equal(panel.approveRequests.length, 0)
  handle.click()
  await flush(4)
  assert.ok(approveConfirmIn(panel.dom.content), 'only the next click is suppressed')
})

test('the real board drop ignores the dragged card and its handle returned by elementFromPoint', async () => {
  function placeColumnRect(column, rect) {
    column.getBoundingClientRect = () => ({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    })
  }

  for (const source of ['card', 'handle']) {
    const panel = await startBoardPanel()
    const card = cardByKey(panel.dom.content, 'AA-1')
    const handle = moveHandleFor(panel.dom.content, 'AA-1')
    assert.ok(card)
    assert.ok(handle)
    placeColumnRect(boardColumnByKey(panel.dom.content, 'needs-you'), {
      left: 0,
      right: 100,
      top: 0,
      bottom: 200,
    })
    placeColumnRect(boardColumnByKey(panel.dom.content, 'merging'), {
      left: 200,
      right: 300,
      top: 0,
      bottom: 200,
    })
    panel.dom.document.elementFromPoint = () => (source === 'card' ? card : handle)

    handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 210, clientY: 50 }))
    handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 250, clientY: 100 }))
    const marked = boardColumns(panel.dom.content).filter((column) =>
      hasClass(column, 'board-column-drop-ready'),
    )
    assert.equal(marked.length, 1, `${source}: one column is marked`)
    assert.equal(marked[0].getAttribute('data-column'), 'merging', `${source}: Merging is marked`)
    handle.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 250, clientY: 100 }))
    await flush(4)
    assert.ok(
      approveConfirmIn(panel.dom.content),
      `${source}: releasing over Merging opens the confirmation`,
    )
    assert.equal(panel.approveRequests.length, 0)
  }

  for (const source of ['card', 'handle']) {
    const panel = await startBoardPanel()
    const card = cardByKey(panel.dom.content, 'AA-1')
    const handle = moveHandleFor(panel.dom.content, 'AA-1')
    assert.ok(card)
    assert.ok(handle)
    placeColumnRect(boardColumnByKey(panel.dom.content, 'merging'), {
      left: 200,
      right: 300,
      top: 0,
      bottom: 200,
    })
    panel.dom.document.elementFromPoint = () => (source === 'card' ? card : handle)
    handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
    handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 500, clientY: 500 }))
    const marked = boardColumns(panel.dom.content).filter((column) =>
      hasClass(column, 'board-column-drop-ready'),
    )
    assert.equal(marked.length, 0, `${source}: no column is marked over no column`)
    handle.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 500, clientY: 500 }))
    await flush(4)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${source}: nothing opens over no column`)
    assert.equal(detailsIn(panel.dom.content), undefined)
    assert.equal(panel.approveRequests.length, 0)
  }

  const draggingRule = styleSource.match(/\.card\.card-dragging\s*\{([^}]*)\}/s)
  assert.ok(draggingRule)
  assert.match(draggingRule[1], /pointer-events:\s*none/)
})

test('a drop over the header or outside the board does not fall back to column rectangles', async () => {
  function placeColumnRect(column, rect) {
    column.getBoundingClientRect = () => ({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    })
  }

  for (const scenario of ['header', 'outside']) {
    const panel = await startBoardPanel()
    const handle = moveHandleFor(panel.dom.content, 'AA-1')
    assert.ok(handle)
    placeColumnRect(boardColumnByKey(panel.dom.content, 'merging'), {
      left: 200,
      right: 300,
      top: 0,
      bottom: 200,
    })
    panel.dom.document.elementFromPoint = () => (scenario === 'header' ? panel.dom.header : null)
    handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 210, clientY: 50 }))
    handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 250, clientY: 100 }))
    const marked = boardColumns(panel.dom.content).filter((column) =>
      hasClass(column, 'board-column-drop-ready'),
    )
    assert.equal(marked.length, 0, `${scenario}: no column is marked`)
    handle.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 250, clientY: 100 }))
    await flush(4)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${scenario}: nothing opens`)
    assert.equal(detailsIn(panel.dom.content), undefined, `${scenario}: the ticket does not open`)
    assert.equal(panel.approveRequests.length, 0, `${scenario}: nothing is sent`)
  }

  const fallback = await startBoardPanel()
  const handle = moveHandleFor(fallback.dom.content, 'AA-1')
  assert.ok(handle)
  assert.equal(typeof fallback.dom.document.elementFromPoint, 'undefined')
  placeColumnRect(boardColumnByKey(fallback.dom.content, 'merging'), {
    left: 200,
    right: 300,
    top: 0,
    bottom: 200,
  })
  handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 210, clientY: 50 }))
  handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 250, clientY: 100 }))
  handle.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 250, clientY: 100 }))
  await flush(4)
  assert.ok(approveConfirmIn(fallback.dom.content), 'the rectangle fallback still works when elementFromPoint is unavailable')
  assert.equal(fallback.approveRequests.length, 0)
})

test('after Escape with no release click the next mouse, Enter and Space presses work first time', async () => {
  async function cancelledDrag() {
    const panel = await startBoardPanel()
    const handle = moveHandleFor(panel.dom.content, 'AA-1')
    panel.window.__boardTest.setDrop('merging')
    handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
    handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 24, clientY: 14 }))
    assert.ok(panel.window.__boardTest.getDrag())
    passEventThroughNodeThenWindow(handle, panel.windowListeners, { type: 'keydown', key: 'Escape' })
    assert.equal(panel.window.__boardTest.getDrag(), null)
    return { panel, handle }
  }

  const mouse = await cancelledDrag()
  mouse.handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
  mouse.handle.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 10, clientY: 10 }))
  mouse.handle.click()
  await flush(4)
  assert.ok(approveConfirmIn(mouse.panel.dom.content), 'a mouse press works the first time')
  assert.equal(mouse.panel.approveRequests.length, 0)

  const enter = await cancelledDrag()
  passEventThroughNodeThenWindow(enter.handle, enter.panel.windowListeners, {
    type: 'keydown',
    key: 'Enter',
  })
  await flush(4)
  assert.ok(approveConfirmIn(enter.panel.dom.content), 'Enter works the first time')
  assert.equal(enter.panel.approveRequests.length, 0)

  const space = await cancelledDrag()
  passEventThroughNodeThenWindow(space.handle, space.panel.windowListeners, {
    type: 'keydown',
    key: ' ',
  })
  await flush(4)
  assert.ok(approveConfirmIn(space.panel.dom.content), 'Space works the first time')
  assert.equal(space.panel.approveRequests.length, 0)

  const keyboardClick = await cancelledDrag()
  keyboardClick.handle.dispatchEvent('click', {
    type: 'click',
    detail: 0,
    preventDefault() {},
    stopPropagation() {},
  })
  await flush(4)
  assert.ok(
    approveConfirmIn(keyboardClick.panel.dom.content),
    'a keyboard generated click works the first time',
  )
  assert.equal(keyboardClick.panel.approveRequests.length, 0)
})

test('a narrow side panel opened at 320 pixels shows the move button and refreshes it before ten minutes', async () => {
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await startBoardPanel({ surface: 'panel', now: () => nowValue })
  resizePanelWidth(panel, 320)
  await flush(5)
  assert.equal(elements(panel.dom.content).some((node) => hasClass(node, 'board')), false)
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  assert.ok(handle, 'the narrow list has the move button without ever being wide')
  assert.ok(panel.reviewRequests.length >= 1)
  assert.ok(panel.reviewRemoteRequests.length >= 1)

  nowValue += 11 * 60 * 1000
  const refreshed = okPayload(approveSnapshot())
  refreshed.readAt = new Date(nowValue).toISOString()
  refreshed.snapshot.generatedAt = refreshed.readAt
  refreshed.lastGood = { snapshot: refreshed.snapshot, readAt: refreshed.readAt }
  panel.handlers['status.changed'](refreshed)
  await flush(8)
  assert.ok(moveHandleFor(panel.dom.content, 'AA-1'), 'the list refresh keeps the handle fresh')
})

test('the board makes no detail or GitHub reads while approving is switched off or unsupported', async () => {
  const off = await startBoardPanel({ snapshot: approveSnapshot({ actions: { approve: false } }) })
  await flush(4)
  assert.equal(off.reviewRequests.length, 0)
  assert.equal(off.reviewRemoteRequests.length, 0)
  assert.equal(moveHandleFor(off.dom.content, 'AA-1'), null)

  const featureSets = [
    ['ticket-detail', 'ticket-detail-remote'],
    ['ticket-detail', 'owner-approve'],
    ['ticket-detail-remote', 'owner-approve'],
  ]
  for (const features of featureSets) {
    const unsupported = await startBoardPanel({
      snapshot: approveSnapshot({ features }),
    })
    await flush(4)
    assert.equal(unsupported.reviewRequests.length, 0, features.join('+'))
    assert.equal(unsupported.reviewRemoteRequests.length, 0, features.join('+'))
    assert.equal(moveHandleFor(unsupported.dom.content, 'AA-1'), null)
  }

  const on = await startBoardPanel()
  assert.equal(on.reviewRequests.length, 1, 'one local read for one waiting ticket')
  assert.equal(on.reviewRemoteRequests.length, 1, 'one remote read for one waiting ticket')
})

test('a folded Needs you stays folded when the repository filter changes and changes back', async () => {
  const snapshot = foldingSnapshot({
    claims: [
      claim({
        issue: 'N-1',
        title: 'An alpha needs you ticket',
        repository: 'alpha',
        stage: 'dev',
        status: 'working',
        needsOwner: true,
        ownerAction: 'Needs a decision',
      }),
      claim({
        issue: 'N-2',
        title: 'A beta needs you ticket',
        repository: 'beta',
        stage: 'dev',
        status: 'working',
        needsOwner: true,
        ownerAction: 'Needs a decision',
      }),
      claim({ issue: 'B-1', title: 'A building ticket', repository: 'alpha', stage: 'dev', status: 'working' }),
    ],
  })
  const panel = await startBoardPanel({ snapshot })
  foldButtonFor(panel.dom.content, 'needs-you').click()
  await flush()
  assert.equal(foldButtonFor(panel.dom.content, 'needs-you').getAttribute('aria-expanded'), 'false')

  panel.dom.select.value = 'beta'
  panel.dom.select.dispatchEvent('change')
  await flush(3)
  assert.equal(foldButtonFor(panel.dom.content, 'needs-you').getAttribute('aria-expanded'), 'false')
  panel.dom.select.value = ''
  panel.dom.select.dispatchEvent('change')
  await flush(3)
  assert.equal(
    foldButtonFor(panel.dom.content, 'needs-you').getAttribute('aria-expanded'),
    'false',
    'the same tickets do not reopen the column',
  )

  const withNew = foldingSnapshot({
    claims: [
      ...snapshot.claims,
      claim({
        issue: 'N-3',
        title: 'A new needs you ticket',
        repository: 'alpha',
        stage: 'dev',
        status: 'working',
        needsOwner: true,
        ownerAction: 'Needs a decision',
      }),
    ],
  })
  panel.handlers['status.changed'](okPayload(withNew))
  await flush(4)
  assert.equal(foldButtonFor(panel.dom.content, 'needs-you').getAttribute('aria-expanded'), 'true')
})

test('a kept ready read is dropped for a changed ticket, a changed read answer or an old read', async () => {
  let localCalls = 0
  let remoteCalls = 0
  const pendingLocal = deferred()
  const pendingRemote = deferred()
  const panel = await startBoardPanel({
    reviewRead: (args) => {
      localCalls += 1
      if (localCalls === 1) return sampleReviewAnswer(args.issue, { prNumber: 42 })
      return pendingLocal.promise
    },
    reviewRemoteRead: (args) => {
      remoteCalls += 1
      if (remoteCalls === 1) return approveRemoteAnswer(args.issue)
      return pendingRemote.promise
    },
  })
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  assert.ok(handle)
  const changed = approveSnapshot()
  changed.claims[0].title = 'The ticket changed its title'
  panel.handlers['status.changed'](okPayload(changed))
  await flush(3)
  assert.equal(moveHandleFor(panel.dom.content, 'AA-1'), null, 'the old ready read is not used for a changed ticket')
  pendingLocal.resolve(sampleReviewAnswer('AA-1', { prNumber: 42 }))
  pendingRemote.resolve(approveRemoteAnswer('AA-1'))
  await flush(5)

  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let ageLocal = 0
  let ageRemote = 0
  const ageLocalPending = deferred()
  const ageRemotePending = deferred()
  const agePanel = await startBoardPanel({
    now: () => nowValue,
    reviewRead: (args) => {
      ageLocal += 1
      if (ageLocal === 1) return sampleReviewAnswer(args.issue, { prNumber: 42 })
      return ageLocalPending.promise
    },
    reviewRemoteRead: (args) => {
      ageRemote += 1
      if (ageRemote === 1) return approveRemoteAnswer(args.issue)
      return ageRemotePending.promise
    },
  })
  assert.ok(moveHandleFor(agePanel.dom.content, 'AA-1'))
  nowValue += 11 * 60 * 1000
  agePanel.handlers['status.changed'](okPayload(approveSnapshot()))
  await flush(3)
  assert.equal(
    moveHandleFor(agePanel.dom.content, 'AA-1'),
    null,
    'the kept read is too old to keep the button during a refresh',
  )
  ageLocalPending.resolve(sampleReviewAnswer('AA-1', { prNumber: 42 }))
  ageRemotePending.resolve(approveRemoteAnswer('AA-1'))
  await flush(5)

  let noLocal = 0
  let noRemote = 0
  const noLocalPending = deferred()
  const noRemotePending = deferred()
  const noPanel = await startBoardPanel({
    reviewRead: (args) => {
      noLocal += 1
      if (noLocal === 1) return sampleReviewAnswer(args.issue, { prNumber: 42 })
      return noLocalPending.promise
    },
    reviewRemoteRead: (args) => {
      noRemote += 1
      if (noRemote === 1) return approveRemoteAnswer(args.issue)
      return noRemotePending.promise
    },
  })
  assert.ok(moveHandleFor(noPanel.dom.content, 'AA-1'))
  noPanel.handlers['status.changed'](okPayload(approveSnapshot()))
  await flush(3)
  assert.ok(moveHandleFor(noPanel.dom.content, 'AA-1'), 'the ready handle stays while the refresh read is pending')
  noLocalPending.resolve(sampleReviewAnswer('AA-1', { prNumber: 42 }))
  noRemotePending.resolve(
    approveRemoteAnswer('AA-1', {
      approval: { ready: false, reason: 'checks are failing', headMatches: true },
    }),
  )
  await flush(6)
  assert.equal(
    moveHandleFor(noPanel.dom.content, 'AA-1'),
    null,
    'a refresh read that now says no removes the button',
  )
})

test('a board read replaced by an opened ticket waits for it and never replaces it', async () => {
  const snapshot = twoApproveSnapshot()
  snapshot.claims.push(
    claim({
      issue: 'X-1',
      title: 'A third read still running',
      repository: 'alpha',
      stage: 'dev',
      status: 'working',
    }),
    claim({
      issue: 'T-1',
      title: 'A ticket opened while waiting',
      repository: 'alpha',
      stage: 'dev',
      status: 'working',
    }),
  )
  function createLane() {
    let active = null
    let waiting = null
    const calls = []
    function makeEntry(key) {
      let resolve
      const promise = new Promise((done) => {
        resolve = done
      })
      return { key, resolve, promise }
    }
    function schedule(key) {
      calls.push(key)
      if (active && active.key === key) return active.promise
      if (active) {
        if (waiting && waiting.key === key) return waiting.promise
        if (waiting) {
          const superseded = waiting
          waiting = null
          superseded.resolve({ state: 'busy', issue: superseded.key })
        }
        waiting = makeEntry(key)
        return waiting.promise
      }
      active = makeEntry(key)
      return active.promise
    }
    function finish(key, answer) {
      assert.ok(active && active.key === key, `the lane is running ${key}, not ${active && active.key}`)
      const done = active
      active = waiting
      waiting = null
      done.resolve(answer)
    }
    return {
      schedule,
      finish,
      calls,
      activeKey: () => (active ? active.key : null),
      waitingKey: () => (waiting ? waiting.key : null),
    }
  }

  const lane = createLane()
  const panel = await startBoardPanel({
    snapshot,
    reviewRead: (args) => lane.schedule(args.issue),
    reviewRemoteRead: (args) => approveRemoteAnswer(args.issue),
  })
  assert.equal(lane.activeKey(), 'AA-1', 'the first board read is running')

  titleButtonIn(panel.dom.content, 'X-1').click()
  await flush(3)
  assert.equal(lane.activeKey(), 'AA-1')
  assert.equal(lane.waitingKey(), 'X-1', 'the opened ticket waits behind the running read')

  lane.finish('AA-1', sampleReviewAnswer('AA-1', { prNumber: 42 }))
  await flush(6)
  assert.equal(lane.activeKey(), 'X-1', 'the opened ticket read starts next')
  assert.equal(
    lane.waitingKey(),
    null,
    'the next board read waits in the panel while the opened ticket is reading',
  )

  buttonByText(panel.dom.content, 'Close').click()
  await flush(5)
  assert.equal(lane.activeKey(), 'X-1', 'the third read is still running')
  assert.equal(lane.waitingKey(), 'BB-2', 'the next board read waits behind it')

  titleButtonIn(panel.dom.content, 'T-1').click()
  await flush(4)
  assert.equal(lane.activeKey(), 'X-1')
  assert.equal(
    lane.waitingKey(),
    'T-1',
    'the opened ticket keeps its place instead of being replaced by the board retry',
  )
  assert.equal(
    lane.calls.filter((issue) => issue === 'BB-2').length,
    1,
    'the board read does not retry while the opened ticket is waiting',
  )

  lane.finish('X-1', sampleReviewAnswer('X-1'))
  await flush(4)
  assert.equal(lane.activeKey(), 'T-1')
  lane.finish('T-1', sampleReviewAnswer('T-1'))
  await flush(8)
  assert.doesNotMatch(
    reviewSectionText(panel.dom.content),
    /could not be read/,
    'the opened ticket review is not shown as failed',
  )
  assert.equal(lane.activeKey(), 'BB-2', 'the board read retries after the opened ticket finishes')
  assert.equal(lane.calls.filter((issue) => issue === 'BB-2').length, 2)
  lane.finish('BB-2', sampleReviewAnswer('BB-2', { prNumber: 43 }))
  await flush(6)
})

test('a changed ticket title ends an active drag with a plain message and sends nothing', async () => {
  const panel = await startBoardPanel()
  const handle = moveHandleFor(panel.dom.content, 'AA-1')
  panel.window.__boardTest.setDrop('merging')
  handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
  handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 24, clientY: 14 }))
  assert.ok(panel.window.__boardTest.getDrag())
  const changed = approveSnapshot()
  changed.claims[0].title = 'A changed invented ticket'
  panel.handlers['status.changed'](okPayload(changed))
  await flush(4)
  assert.equal(panel.window.__boardTest.getDrag(), null)
  const message = elements(cardByKey(panel.dom.content, 'AA-1')).find((node) =>
    hasClass(node, 'board-move-message'),
  )
  assert.ok(message)
  assert.equal(message.textContent, 'This change was updated. Look at it again before you approve.')
  assert.equal(panel.approveRequests.length, 0)
})

test('table: a board move from the closed panel opens the ticket, reads once and opens one confirmation', async () => {
  const HEAD = '0123456789abcdef0123456789abcdef01234567'
  for (const action of BOARD_MOVE_ACTIONS) {
    const panel = await startBoardPanel()
    assert.equal(detailsIn(panel.dom.content), undefined, `${action}: the panel starts closed`)
    const localBefore = panel.reviewRequests.length
    const remoteBefore = panel.reviewRemoteRequests.length
    await startBoardMoveBy(panel, action)
    await flush(8)
    assert.ok(detailsIn(panel.dom.content), `${action}: the ticket panel opens`)
    assert.equal(panel.reviewRequests.length, localBefore + 1, `${action}: one fresh local read`)
    assert.equal(panel.reviewRemoteRequests.length, remoteBefore + 1, `${action}: one fresh remote read`)
    assert.equal(approveConfirmCount(panel.dom.content), 1, `${action}: one confirmation opens`)
    const facts = elements(approveConfirmIn(panel.dom.content)).find((node) =>
      hasClass(node, 'approve-confirm-facts'),
    )
    assert.match(facts.textContent, new RegExp(HEAD.slice(0, 12)), `${action}: the commit is shown`)
    assert.equal(panel.approveRequests.length, 0, `${action}: opening sends nothing`)
  }
})

test('table: a board move on the open ticket reads again and opens one confirmation for the same commit', async () => {
  const HEAD = '0123456789abcdef0123456789abcdef01234567'
  for (const action of BOARD_MOVE_ACTIONS) {
    const panel = await startBoardPanel()
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(4)
    assert.ok(detailsIn(panel.dom.content), `${action}: the ticket is open`)
    const localBefore = panel.reviewRequests.length
    const remoteBefore = panel.reviewRemoteRequests.length
    await startBoardMoveBy(panel, action)
    await flush(8)
    assert.equal(panel.reviewRequests.length, localBefore + 1, `${action}: local details read again`)
    assert.equal(
      panel.reviewRemoteRequests.length,
      remoteBefore + 1,
      `${action}: remote details read again`,
    )
    assert.equal(approveConfirmCount(panel.dom.content), 1, `${action}: one confirmation opens`)
    const facts = elements(approveConfirmIn(panel.dom.content)).find((node) =>
      hasClass(node, 'approve-confirm-facts'),
    )
    assert.match(facts.textContent, new RegExp(HEAD.slice(0, 12)), `${action}: the commit is shown`)
    assert.equal(panel.approveRequests.length, 0, `${action}: opening sends nothing`)
  }
})

test('table: a board move while another ticket is open selects this ticket, reads it and opens one confirmation', async () => {
  const HEAD = '0123456789abcdef0123456789abcdef01234567'
  for (const action of BOARD_MOVE_ACTIONS) {
    const panel = await startBoardPanel({ snapshot: twoApproveSnapshot() })
    await flush(10)
    titleButtonIn(panel.dom.content, 'BB-2').click()
    await flush(4)
    assert.equal(detailsIn(panel.dom.content).getAttribute('data-ticket'), 'BB-2')
    const localBefore = panel.reviewRequests.length
    const remoteBefore = panel.reviewRemoteRequests.length
    await startBoardMoveBy(panel, action, 'AA-1')
    await flush(8)
    assert.equal(
      detailsIn(panel.dom.content).getAttribute('data-ticket'),
      'AA-1',
      `${action}: the moved ticket is selected`,
    )
    assert.equal(panel.reviewRequests.length, localBefore + 1, `${action}: local details read once`)
    assert.equal(panel.reviewRemoteRequests.length, remoteBefore + 1, `${action}: remote details read once`)
    assert.equal(approveConfirmCount(panel.dom.content), 1, `${action}: one confirmation opens`)
    const facts = elements(approveConfirmIn(panel.dom.content)).find((node) =>
      hasClass(node, 'approve-confirm-facts'),
    )
    assert.match(facts.textContent, new RegExp(HEAD.slice(0, 12)), `${action}: the commit is shown`)
    assert.match(facts.textContent, /AA-1/, `${action}: the moved ticket is shown`)
    assert.equal(panel.approveRequests.length, 0, `${action}: opening sends nothing`)
  }
})

test('table: a board move while the open ticket is still reading reads again and ignores the old answer', async () => {
  for (const action of BOARD_MOVE_ACTIONS) {
    const localAnswers = []
    const remoteAnswers = []
    let localCalls = 0
    let remoteCalls = 0
    const panel = await startBoardPanel({
      reviewRead: (args) => {
        localCalls += 1
        if (localCalls === 1) return sampleReviewAnswer(args.issue, { prNumber: 42 })
        const pending = deferred()
        localAnswers.push(pending)
        return pending.promise
      },
      reviewRemoteRead: (args) => {
        remoteCalls += 1
        if (remoteCalls === 1) return approveRemoteAnswer(args.issue)
        const pending = deferred()
        remoteAnswers.push(pending)
        return pending.promise
      },
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(4)
    assert.equal(localAnswers.length, 1, `${action}: the open ticket is reading locally`)
    assert.equal(remoteAnswers.length, 1, `${action}: the open ticket is reading remotely`)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: not opened while reading`)
    await startBoardMoveBy(panel, action)
    await flush(4)
    assert.equal(localAnswers.length, 2, `${action}: starting the move reads locally again`)
    assert.equal(remoteAnswers.length, 2, `${action}: starting the move reads remotely again`)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: still waiting for fresh reads`)

    localAnswers[0].resolve(sampleReviewAnswer('AA-1', { prNumber: 42 }))
    remoteAnswers[0].resolve(approveRemoteAnswer('AA-1'))
    await flush(5)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: the old local answer opens nothing`)
    assert.equal(panel.approveRequests.length, 0, `${action}: the old answer sends nothing`)

    localAnswers[1].resolve(sampleReviewAnswer('AA-1', { prNumber: 42 }))
    remoteAnswers[1].resolve(approveRemoteAnswer('AA-1'))
    await flush(6)
    assert.equal(approveConfirmCount(panel.dom.content), 1, `${action}: the fresh reads open one confirmation`)
    assert.equal(panel.approveRequests.length, 0, `${action}: opening sends nothing`)
  }
})

test('table: a board move after a failed read reads again and either opens once or shows one reason with Read again', async () => {
  const FAIL_REASON = 'The pull request could not be read. Read the details again.'
  for (const action of BOARD_MOVE_ACTIONS) {
    for (const freshOk of [true, false]) {
      let remoteMode = 'board'
      const panel = await startBoardPanel({
        reviewRead: (args) => sampleReviewAnswer(args.issue, { prNumber: 42 }),
        reviewRemoteRead: (args) => {
          if (remoteMode === 'ok') return approveRemoteAnswer(args.issue)
          if (remoteMode === 'failed') return { state: 'failed', issue: args.issue }
          return approveRemoteAnswer(args.issue)
        },
      })
      remoteMode = 'failed'
      titleButtonIn(panel.dom.content, 'AA-1').click()
      await flush(4)
      assert.equal(
        approveReasonIn(panel.dom.content).textContent,
        FAIL_REASON,
        `${action} ${freshOk}: the failed read is shown`,
      )
      assert.ok(approveReadAgainIn(panel.dom.content), `${action} ${freshOk}: Read again is offered`)

      remoteMode = freshOk ? 'ok' : 'failed'
      const localBefore = panel.reviewRequests.length
      const remoteBefore = panel.reviewRemoteRequests.length
      await startBoardMoveBy(panel, action)
      await flush(8)
      assert.equal(panel.reviewRequests.length, localBefore + 1, `${action} ${freshOk}: local read again`)
      assert.equal(
        panel.reviewRemoteRequests.length,
        remoteBefore + 1,
        `${action} ${freshOk}: remote read again`,
      )
      assert.equal(panel.approveRequests.length, 0, `${action} ${freshOk}: nothing is sent`)
      if (freshOk) {
        assert.equal(approveConfirmCount(panel.dom.content), 1, `${action}: fresh reads open one confirmation`)
        assert.equal(approveMessageIn(panel.dom.content), null, `${action}: no error message is left`)
      } else {
        assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: failed fresh reads open nothing`)
        const section = approveSectionIn(panel.dom.content)
        assert.equal(
          liveText(section).split(FAIL_REASON).length - 1,
          1,
          `${action}: the reason is shown once`,
        )
        assert.ok(approveReadAgainIn(panel.dom.content), `${action}: Read again is offered`)
        assert.equal(approveMessageIn(panel.dom.content).textContent, FAIL_REASON)
        assert.equal(approveReasonIn(panel.dom.content), null, `${action}: no second reason node`)
        remoteMode = 'ok'
        approveReadAgainIn(panel.dom.content).click()
        await flush(6)
        assert.ok(approveButtonIn(panel.dom.content), `${action}: Read again brings the button back`)
        assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: Read again opens nothing by itself`)
        assert.equal(approveMessageIn(panel.dom.content), null, `${action}: the old reason clears`)
      }
    }
  }
})

test('table: a board move while the confirmation is already open keeps one confirmation and re-reads once', async () => {
  const HEAD = '0123456789abcdef0123456789abcdef01234567'
  for (const action of BOARD_MOVE_ACTIONS) {
    let nowValue = Date.parse('2026-02-01T12:00:00Z')
    const panel = await startBoardPanel({ now: () => nowValue })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(4)
    approveButtonIn(panel.dom.content).click()
    await flush(2)
    assert.equal(approveConfirmCount(panel.dom.content), 1, `${action}: the confirmation starts open`)
    const localBefore = panel.reviewRequests.length
    const remoteBefore = panel.reviewRemoteRequests.length
    await startBoardMoveBy(panel, action)
    await flush(8)
    assert.equal(panel.reviewRequests.length, localBefore + 1, `${action}: local details read again`)
    assert.equal(panel.reviewRemoteRequests.length, remoteBefore + 1, `${action}: remote details read again`)
    assert.equal(approveConfirmCount(panel.dom.content), 1, `${action}: still one confirmation`)
    assert.equal(approveMessageIn(panel.dom.content), null, `${action}: no error message is shown`)
    assert.equal(panel.approveRequests.length, 0, `${action}: nothing is sent`)
    nowValue += 1000
    approveConfirmButtonIn(panel.dom.content).click()
    await flush(5)
    assert.equal(panel.approveRequests.length, 1, `${action}: one confirm sends once`)
    assert.deepEqual(panel.approveRequests[0].args, { issue: 'AA-1', head: HEAD }, `${action}: same commit`)
  }
})

test('table: a board move while an approval is pending reads nothing again and sends nothing more', async () => {
  for (const action of BOARD_MOVE_ACTIONS) {
    let nowValue = Date.parse('2026-02-01T12:00:00Z')
    const pending = deferred()
    const panel = await startBoardPanel({
      now: () => nowValue,
      approveRun: () => pending.promise,
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(4)
    approveButtonIn(panel.dom.content).click()
    await flush(2)
    nowValue += 1000
    approveConfirmButtonIn(panel.dom.content).click()
    await flush(4)
    assert.equal(panel.approveRequests.length, 1, `${action}: the first confirm starts one approval`)
    assert.ok(approveSendingIn(panel.dom.content), `${action}: the sending line is shown`)
    assert.equal(approveConfirmCount(panel.dom.content), 1, `${action}: the one confirmation stays in sending`)
    const localBefore = panel.reviewRequests.length
    const remoteBefore = panel.reviewRemoteRequests.length
    await startBoardMoveBy(panel, action)
    await flush(6)
    assert.equal(panel.reviewRequests.length, localBefore, `${action}: no local read while pending`)
    assert.equal(panel.reviewRemoteRequests.length, remoteBefore, `${action}: no remote read while pending`)
    assert.equal(panel.approveRequests.length, 1, `${action}: no second approval request`)
    assert.equal(approveConfirmCount(panel.dom.content), 1, `${action}: no second confirmation`)
    assert.ok(approveSendingIn(panel.dom.content), `${action}: the sending line stays`)
    assert.equal(approveConfirmButtonIn(panel.dom.content).disabled, true, `${action}: Confirm stays disabled`)
    assert.equal(panel.window.__boardTest.getIntent(), null, `${action}: no new intent waits`)
    assert.equal(approveMessageIn(panel.dom.content), null, `${action}: no drop reason replaces sending`)
  }
})

test('table: a board move while an answer is shown clears it, reads again and opens one new confirmation', async () => {
  const HEAD = '0123456789abcdef0123456789abcdef01234567'
  for (const action of BOARD_MOVE_ACTIONS) {
    let nowValue = Date.parse('2026-02-01T12:00:00Z')
    const panel = await startBoardPanel({
      now: () => nowValue,
      approveRun: { state: 'claim-busy', issue: 'AA-1' },
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(4)
    approveButtonIn(panel.dom.content).click()
    await flush(2)
    nowValue += 1000
    approveConfirmButtonIn(panel.dom.content).click()
    await flush(6)
    assert.equal(panel.approveRequests.length, 1, `${action}: the first approval was sent`)
    assert.match(
      approveMessageIn(panel.dom.content).textContent,
      /The factory is working on this ticket/,
      `${action}: the answer is shown`,
    )
    const localBefore = panel.reviewRequests.length
    const remoteBefore = panel.reviewRemoteRequests.length
    await startBoardMoveBy(panel, action)
    await flush(8)
    assert.equal(panel.reviewRequests.length, localBefore + 1, `${action}: local details read again`)
    assert.equal(panel.reviewRemoteRequests.length, remoteBefore + 1, `${action}: remote details read again`)
    assert.equal(approveMessageIn(panel.dom.content), null, `${action}: the old answer is cleared`)
    assert.equal(approveConfirmCount(panel.dom.content), 1, `${action}: one confirmation opens`)
    assert.equal(panel.approveRequests.length, 1, `${action}: opening sends nothing`)
    nowValue += 1000
    approveConfirmButtonIn(panel.dom.content).click()
    await flush(6)
    assert.equal(panel.approveRequests.length, 2, `${action}: the new confirmation sends once`)
    assert.deepEqual(panel.approveRequests[1].args, { issue: 'AA-1', head: HEAD }, `${action}: same commit`)
  }
})

test('table: a board move while settings or Approve several is open does nothing', async () => {
  const cases = ['settings', 'batch-page', 'batch-details']
  for (const mode of cases) {
    for (const action of BOARD_MOVE_ACTIONS) {
      const panel = await startBoardPanel({
        snapshot: twoApproveSnapshot(),
        settingsRead: { state: 'ok', actionsEnabled: false, settings: [] },
      })
      await flush(10)
      let handle
      if (mode === 'settings') {
        titleButtonIn(panel.dom.content, 'AA-1').click()
        await flush(4)
        handle = moveHandleFor(panel.dom.content, 'AA-1')
        panel.dom.openSettings.click()
        await flush(4)
        assert.ok(
          elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')),
          `${mode} ${action}: settings page is shown`,
        )
      } else if (mode === 'batch-page') {
        handle = moveHandleFor(panel.dom.content, 'AA-1')
        const entry = elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button'))
        assert.ok(entry, `${mode} ${action}: Approve several entry is present`)
        entry.click()
        await flush(10)
        assert.ok(
          elements(panel.dom.content).some((node) => hasClass(node, 'batch-page')),
          `${mode} ${action}: Approve several is open`,
        )
      } else {
        const entry = elements(panel.dom.content).find((node) => hasClass(node, 'batch-entry-button'))
        assert.ok(entry, `${mode} ${action}: Approve several entry is present`)
        entry.click()
        await flush(10)
        const batchTitle = elements(panel.dom.content).find((node) =>
          hasClass(node, 'batch-title-button'),
        )
        assert.ok(batchTitle, `${mode} ${action}: a batch ticket title is present`)
        batchTitle.click()
        await flush(8)
        handle = moveHandleFor(panel.dom.content, 'AA-1')
        assert.ok(detailsIn(panel.dom.content), `${mode} ${action}: ticket details are open from the batch view`)
      }
      assert.ok(handle, `${mode} ${action}: the old move handle is available`)
      const localBefore = panel.reviewRequests.length
      const remoteBefore = panel.reviewRemoteRequests.length
      const requestsBefore = panel.approveRequests.length
      if (action === 'button') {
        handle.click()
      } else if (action === 'enter') {
        passEventThroughNodeThenWindow(handle, panel.windowListeners, {
          type: 'keydown',
          key: 'Enter',
        })
      } else if (action === 'space') {
        passEventThroughNodeThenWindow(handle, panel.windowListeners, {
          type: 'keydown',
          key: ' ',
        })
      } else {
        panel.window.__boardTest.setDrop('merging')
        dragPointerTo(
          handle,
          { clientX: 10, clientY: 10 },
          { clientX: 24, clientY: 14 },
          { clientX: 24, clientY: 14 },
        )
      }
      await flush(6)
      assert.equal(panel.reviewRequests.length, localBefore, `${mode} ${action}: no local read starts`)
      assert.equal(panel.reviewRemoteRequests.length, remoteBefore, `${mode} ${action}: no remote read starts`)
      assert.equal(panel.approveRequests.length, requestsBefore, `${mode} ${action}: nothing is sent`)
      assert.equal(approveConfirmIn(panel.dom.content), null, `${mode} ${action}: no confirmation opens`)
      assert.equal(panel.window.__boardTest.getIntent(), null, `${mode} ${action}: no intent waits`)
      if (mode === 'settings') {
        assert.ok(
          elements(panel.dom.content).some((node) => hasClass(node, 'settings-page')),
          `${mode} ${action}: settings stays open`,
        )
      } else if (mode === 'batch-page') {
        assert.ok(
          elements(panel.dom.content).some((node) => hasClass(node, 'batch-page')),
          `${mode} ${action}: Approve several stays open`,
        )
      } else {
        assert.ok(detailsIn(panel.dom.content), `${mode} ${action}: the ticket details stay open`)
      }
    }
  }
})

test('a board move drops the intent once with Read again when the fresh reads disagree', async () => {
  const HEAD_B = 'b'.repeat(40)
  const HEAD_C = 'c'.repeat(40)
  const UPDATED = 'This change was updated. Look at it again before you approve.'
  for (const action of BOARD_MOVE_ACTIONS) {
    let remoteHead = '0123456789abcdef0123456789abcdef01234567'
    const panel = await startBoardPanel({
      reviewRemoteRead: (args) =>
        approveRemoteAnswer(args.issue, {
          pullRequest: {
            number: 42,
            state: 'open',
            headSha: remoteHead,
            headShaShort: remoteHead.slice(0, 12),
          },
        }),
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(4)
    remoteHead = HEAD_B
    panel.handlers['status.changed'](okPayload(approveSnapshot()))
    await flush(8)
    remoteHead = HEAD_C
    await startBoardMoveBy(panel, action)
    await flush(8)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: nothing opens`)
    assert.equal(panel.approveRequests.length, 0, `${action}: nothing is sent`)
    const section = approveSectionIn(panel.dom.content)
    assert.equal(liveText(section).split(UPDATED).length - 1, 1, `${action}: the reason is shown once`)
    assert.equal(approveMessageIn(panel.dom.content).textContent, UPDATED, `${action}: the drop reason is shown`)
    assert.equal(approveReasonIn(panel.dom.content), null, `${action}: no second reason node`)
    assert.ok(approveReadAgainIn(panel.dom.content), `${action}: Read again is offered`)
    const localBefore = panel.reviewRequests.length
    approveReadAgainIn(panel.dom.content).click()
    await flush(8)
    assert.equal(panel.reviewRequests.length, localBefore + 1, `${action}: Read again reads the details`)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: Read again opens nothing by itself`)
    assert.equal(approveMessageIn(panel.dom.content), null, `${action}: the old reason clears`)
    assert.ok(approveButtonIn(panel.dom.content), `${action}: the Approve button is there after reading again`)
  }
})

test('a board move drops the intent once with Read again when the fresh reads are too old', async () => {
  const STALE = 'This data is more than 10 minutes old. Read the details again.'
  for (const action of BOARD_MOVE_ACTIONS) {
    let nowValue = Date.parse('2026-02-01T12:00:00Z')
    let byHand = false
    let localPending = null
    let remotePending = null
    let localCalls = 0
    let remoteCalls = 0
    const panel = await startBoardPanel({
      now: () => nowValue,
      reviewRead: (args) => {
        localCalls += 1
        if (byHand || localCalls <= 2) return sampleReviewAnswer(args.issue, { prNumber: 42 })
        localPending = deferred()
        return localPending.promise
      },
      reviewRemoteRead: (args) => {
        remoteCalls += 1
        if (byHand || remoteCalls <= 2) return approveRemoteAnswer(args.issue)
        remotePending = deferred()
        return remotePending.promise
      },
    })
    titleButtonIn(panel.dom.content, 'AA-1').click()
    await flush(4)
    assert.ok(approveButtonIn(panel.dom.content), `${action}: the open ticket starts ready`)
    await startBoardMoveBy(panel, action)
    await flush(4)
    assert.ok(localPending, `${action}: the move starts a fresh local read`)
    assert.ok(remotePending, `${action}: the move starts a fresh remote read`)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: nothing opens while reading`)
    const firstLocal = localPending
    const firstRemote = remotePending
    nowValue += 11 * 60 * 1000
    byHand = true
    const refreshed = okPayload(
      approveSnapshot({ generatedAt: new Date(nowValue).toISOString() }),
    )
    refreshed.readAt = new Date(nowValue).toISOString()
    refreshed.lastGood = { snapshot: refreshed.snapshot, readAt: refreshed.readAt }
    panel.handlers['status.changed'](refreshed)
    await flush(4)
    firstLocal.resolve(sampleReviewAnswer('AA-1', { prNumber: 42 }))
    firstRemote.resolve(approveRemoteAnswer('AA-1'))
    await flush(8)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: nothing opens for a too old intent`)
    assert.equal(panel.approveRequests.length, 0, `${action}: nothing is sent`)
    const section = approveSectionIn(panel.dom.content)
    assert.equal(liveText(section).split(STALE).length - 1, 1, `${action}: the reason is shown once`)
    assert.equal(approveMessageIn(panel.dom.content).textContent, STALE, `${action}: the stale reason is shown`)
    assert.equal(approveReasonIn(panel.dom.content), null, `${action}: no second reason node`)
    assert.ok(approveReadAgainIn(panel.dom.content), `${action}: Read again is offered`)
    byHand = true
    approveReadAgainIn(panel.dom.content).click()
    await flush(8)
    assert.equal(approveConfirmIn(panel.dom.content), null, `${action}: Read again opens nothing by itself`)
    assert.equal(approveMessageIn(panel.dom.content), null, `${action}: the old reason clears`)
    assert.ok(approveButtonIn(panel.dom.content), `${action}: the Approve button is there after reading again`)
  }
})

test('a board move closes an already open confirmation once with Read again when fresh reads now disagree', async () => {
  const HEAD_B = 'b'.repeat(40)
  const UPDATED = 'This change was updated. Look at it again before you approve.'
  let remoteHead = '0123456789abcdef0123456789abcdef01234567'
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await startBoardPanel({
    now: () => nowValue,
    reviewRemoteRead: (args) =>
      approveRemoteAnswer(args.issue, {
        pullRequest: {
          number: 42,
          state: 'open',
          headSha: remoteHead,
          headShaShort: remoteHead.slice(0, 12),
        },
      }),
  })
  titleButtonIn(panel.dom.content, 'AA-1').click()
  await flush(4)
  approveButtonIn(panel.dom.content).click()
  await flush(2)
  assert.equal(approveConfirmCount(panel.dom.content), 1)
  remoteHead = HEAD_B
  await startBoardMoveBy(panel, 'button')
  await flush(10)
  assert.equal(approveConfirmIn(panel.dom.content), null, 'the stale confirmation closes')
  assert.equal(panel.approveRequests.length, 0, 'nothing is sent')
  const section = approveSectionIn(panel.dom.content)
  assert.equal(liveText(section).split(UPDATED).length - 1, 1, 'the reason is shown once')
  assert.ok(approveReadAgainIn(panel.dom.content), 'Read again is offered')
  nowValue += 1000
  assert.equal(approveConfirmButtonIn(panel.dom.content), null, 'there is no Confirm to press')
})

function releaseTicket(overrides = {}) {
  return {
    key: 'ZZ-201',
    title: 'An invented unreleased ticket',
    url: 'https://linear.app/example/issue/ZZ-201',
    project: 'Example App',
    state: 'Todo',
    blockers: [],
    needsHuman: false,
    questions: [],
    questionsOmitted: 0,
    questionsNote: false,
    releasable: true,
    ...overrides,
  }
}

function releaseListAnswer(overrides = {}) {
  const tickets = overrides.tickets ?? [releaseTicket()]
  return {
    state: 'ok',
    generatedAt: '2026-02-01T11:55:00Z',
    releaseEnabled: true,
    blockersComplete: true,
    failedProjects: [],
    tickets,
    total: overrides.total === undefined ? tickets.length : overrides.total,
    ...overrides,
  }
}

function releaseSnapshot(overrides = {}) {
  return baseSnapshot({
    features: ['ticket-detail', 'ticket-detail-remote', 'owner-release'],
    ...overrides,
  })
}

function releaseCardIn(content, key) {
  return (
    elements(content).find(
      (node) =>
        node.tagName === 'LI' &&
        hasClass(node, 'release-card') &&
        node.getAttribute('data-ticket-key') === key,
    ) || null
  )
}

function releaseConfirmIn(content) {
  return elements(content).find((node) => hasClass(node, 'release-confirm')) || null
}

function releaseSelectIn(content, id) {
  return (
    elements(content).find((node) => node.tagName === 'SELECT' && node.id === id) || null
  )
}

function releaseColumnIn(content) {
  return boardColumns(content).find((column) => column.getAttribute('data-column') === 'unreleased')
}

function releaseInputAnswer(answer) {
  return { list: { reading: false, answer }, run: null }
}

test('release helpers keep exact sentences, counts and result wording', () => {
  assert.equal(releaseKit.releaseConfirmationSentence([]), 'Paid work on this ticket will start as soon as the factory has a free place.')
  assert.equal(releaseKit.releaseConfirmationSentence([{ key: 'DEV-123', state: 'Todo' }]), 'Paid work on this ticket will start once DEV-123 is done.')
  assert.equal(releaseKit.releaseConfirmationSentence([{ key: 'DEV-123', state: 'Todo' }, { key: 'DEV-124', state: 'Todo' }]), 'Paid work on this ticket will start once DEV-123 and DEV-124 are done.')
  assert.equal(releaseKit.releaseConfirmationSentence([{ key: 'DEV-123', state: 'Todo' }, { key: 'DEV-124', state: 'Todo' }, { key: 'DEV-125', state: 'Todo' }]), 'Paid work on this ticket will start once DEV-123, DEV-124 and DEV-125 are done.')
  assert.equal(releaseKit.releaseConfirmationSentence([{ key: 'DEV-123' }, { key: 'DEV-124' }, { key: 'DEV-125' }, { key: 'DEV-126' }, { key: 'DEV-127' }]), 'Paid work on this ticket will start once DEV-123, DEV-124, DEV-125 and 2 more are done.')
  assert.equal(releaseKit.releaseConfirmationSentence(null), 'The blockers of this ticket could not be read. Paid work will start as soon as nothing blocks it.')
  assert.equal(releaseKit.releaseConfirmationSentence([{ key: 'bad key' }]), 'The blockers of this ticket could not be read. Paid work will start as soon as nothing blocks it.')
  assert.equal(releaseKit.releaseConfirmationSentence([{ key: 'DEV-1' }, { key: 'lower-2' }]), 'The blockers of this ticket could not be read. Paid work will start as soon as nothing blocks it.')
  assert.equal(releaseKit.releaseCountText(1), '1 unreleased ticket')
  assert.equal(releaseKit.releaseCountText(4), '4 unreleased tickets')
  assert.equal(releaseKit.releaseHiddenText(0), null)
  assert.equal(releaseKit.releaseHiddenText(2), '2 hidden by filters')
  assert.equal(releaseKit.releaseResultText({ state: 'released', ticket: 'DEV-1' }), 'DEV-1 was released. It appears in Planning once the factory takes it.')
  assert.equal(releaseKit.releaseResultText({ state: 'released', ticket: 'DEV-1', remainingExcludedLabels: ['security', 'legal'] }), 'DEV-1 was released. It appears in Planning once the factory takes it. The factory will not take it while it has these labels: security, legal.')
  assert.equal(releaseKit.releaseResultText({ state: 'partly-released', ticket: 'DEV-1' }), 'Only some steps worked. Releasing it again is safe.')
  for (const word of ['unconfirmed', 'timed-out', 'timeout', 'unclear']) {
    assert.equal(releaseKit.releaseResultText({ state: word, ticket: 'DEV-1' }), 'The result is not known. Refresh to check. Releasing it again is safe.')
  }
  assert.equal(releaseKit.releaseResultText({ state: 'release-failed', ticket: 'DEV-1' }), 'The ticket was not released. Nothing changed.')
  assert.equal(releaseKit.releaseResultText({ state: 'busy' }), 'Another release is running. This one was not started.')
  assert.equal(releaseKit.releaseResultText({ state: 'switch-off' }), 'Releasing from the dashboard is off')
  assert.equal(releaseKit.releaseResultText({ state: 'needs-human' }), 'This ticket needs an answer first. Read the ticket in Linear.')
  assert.equal(releaseKit.releaseResultText({ state: 'not-releasable' }), 'This ticket needs an answer first. Read the ticket in Linear.')
  assert.equal(releaseKit.releaseResultText({ state: 'idea' }), 'Ideas cannot be released from here.')
  assert.equal(releaseKit.releaseResultText({ state: 'already-started' }), 'The factory already started this ticket.')
  assert.equal(releaseKit.releaseResultText({ state: 'finished' }), 'This ticket is already finished.')
  for (const word of ['not-listed', 'not-owner-ticket', 'unknown-project']) {
    assert.equal(releaseKit.releaseResultText({ state: word }), 'This ticket is not in the list of tickets you can release. Refresh to check.')
  }
  assert.equal(releaseKit.releaseResultText({ state: 'update-running' }), 'The factory is being updated. Try again in a few minutes.')
  assert.equal(releaseKit.releaseResultText({ state: 'unsupported' }), 'Update the factory to use this')
  assert.equal(releaseKit.releaseResultText({ state: 'claim-unreadable' }), 'The factory could not release this ticket. Nothing changed.')
})

test('the Unreleased column sits between Needs you and Planning and the narrow list has a folded section before Done', async () => {
  const snapshot = releaseSnapshot({
    claims: [
      claim({ issue: 'AA-1', title: 'A building ticket', stage: 'dev', status: 'working' }),
      claim({ issue: 'DD-1', title: 'A finished ticket', stage: 'done', status: 'done' }),
    ],
  })
  const wide = await startPanel({
    payload: okPayload(snapshot),
    surface: 'editor',
    releaseRead: releaseInputAnswer(releaseListAnswer()),
  })
  assert.deepEqual(
    boardColumns(wide.dom.content).map((column) => column.getAttribute('data-column')),
    ['needs-you', 'unreleased', 'planning', 'building', 'checking', 'merging'],
  )
  const narrow = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    releaseRead: releaseInputAnswer(releaseListAnswer()),
  })
  const details = elements(narrow.dom.content).filter((node) => node.tagName === 'DETAILS')
  const releaseDetails = details.find((node) => node.getAttribute('data-group') === 'unreleased')
  const doneDetails = details.find((node) => node.getAttribute('data-group') === 'done')
  assert.ok(releaseDetails)
  assert.ok(doneDetails)
  assert.ok(elements(narrow.dom.content).indexOf(releaseDetails) < elements(narrow.dom.content).indexOf(doneDetails))
  assert.equal(releaseDetails.open, false)
  assert.equal(elements(releaseDetails).find((node) => node.tagName === 'SUMMARY').textContent, 'Unreleased')
})

test('a factory without owner-release shows only the update line and sends no release request', async () => {
  const panel = await startPanel({
    payload: okPayload(baseSnapshot({ features: ['ticket-detail'], claims: [] })),
    surface: 'editor',
  })
  await flush()
  assert.equal(panel.releaseListRequests.length, 0)
  const column = releaseColumnIn(panel.dom.content)
  assert.ok(column)
  assert.match(column.textContent, /Update the factory to use this/)
  assert.equal(elements(column).some((node) => hasClass(node, 'count-badge')), false)
  assert.equal(elements(column).some((node) => node.tagName === 'SELECT'), false)
  assert.equal(releaseCardIn(column, 'ZZ-201'), null)
})

test('the first draw reads the list once, Refresh reads it again, and a status update does not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const snapshot = releaseSnapshot({ claims: [] })
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'editor',
    releaseRead: releaseInputAnswer(releaseListAnswer()),
  })
  await flush()
  assert.equal(panel.releaseListRequests.length, 1)
  assert.equal(panel.releaseListRequests[0].args, null)
  assert.equal(panel.releaseListRequests[0].options.timeoutMs, 15000)
  t.mock.timers.tick(2000)
  await flush(4)
  assert.equal(panel.releaseReadRequests.length, 1)
  assert.equal(panel.releaseReadRequests[0].args, null)
  assert.equal(panel.releaseReadRequests[0].options.timeoutMs, 15000)
  assert.ok(releaseCardIn(panel.dom.content, 'ZZ-201'))
  assert.match(releaseColumnIn(panel.dom.content).textContent, /1 unreleased ticket/)

  panel.handlers['status.changed'](okPayload(snapshot))
  await flush()
  assert.equal(panel.releaseListRequests.length, 1, 'a status update reads no release list')
  panel.dom.refresh.click()
  await flush()
  assert.equal(panel.releaseListRequests.length, 2, 'Refresh reads the release list alongside status')
  assert.equal(
    panel.requests.some((request) => request.method === 'status.refresh'),
    true,
  )
})

test('the project and state filters count hidden tickets and are separate from the page project filter', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tickets = [
    releaseTicket({ key: 'ZZ-201', project: 'Example App', state: 'Todo' }),
    releaseTicket({ key: 'ZZ-202', project: 'Example App', state: 'Backlog' }),
    releaseTicket({ key: 'ZZ-203', project: 'Example Site', state: 'Todo' }),
    releaseTicket({ key: 'ZZ-204', project: null, state: 'Backlog' }),
  ]
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: releaseInputAnswer(releaseListAnswer({ tickets })),
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const column = releaseColumnIn(panel.dom.content)
  assert.match(column.textContent, /4 unreleased tickets/)
  assert.doesNotMatch(column.textContent, /hidden by filters/)
  const projectSelect = releaseSelectIn(column, 'release-project-filter')
  const stateSelect = releaseSelectIn(column, 'release-state-filter')
  assert.ok(projectSelect)
  assert.ok(stateSelect)
  assert.deepEqual(
    projectSelect.options.map((option) => option.textContent),
    ['All projects', 'Example App', 'Example Site', 'Unknown project'],
  )
  assert.deepEqual(
    stateSelect.options.map((option) => option.textContent),
    ['All states', 'Backlog', 'Todo'],
  )
  projectSelect.value = releaseKit.releaseOptionValue('Example App')
  projectSelect.dispatchEvent('change')
  await flush(2)
  assert.deepEqual(
    ['ZZ-201', 'ZZ-202', 'ZZ-203', 'ZZ-204'].filter((key) => releaseCardIn(panel.dom.content, key)),
    ['ZZ-201', 'ZZ-202'],
  )
  assert.match(releaseColumnIn(panel.dom.content).textContent, /2 hidden by filters/)
  assert.match(releaseColumnIn(panel.dom.content).textContent, /4 unreleased tickets/)
  const stateAfter = releaseSelectIn(panel.dom.content, 'release-state-filter')
  stateAfter.value = releaseKit.releaseOptionValue('Todo')
  stateAfter.dispatchEvent('change')
  await flush(2)
  assert.ok(releaseCardIn(panel.dom.content, 'ZZ-201'))
  assert.equal(releaseCardIn(panel.dom.content, 'ZZ-202'), null)
  assert.match(releaseColumnIn(panel.dom.content).textContent, /3 hidden by filters/)
  const projectAfter = releaseSelectIn(panel.dom.content, 'release-project-filter')
  projectAfter.value = releaseKit.releaseOptionValue(null)
  projectAfter.dispatchEvent('change')
  await flush(2)
  assert.equal(releaseCardIn(panel.dom.content, 'ZZ-204'), null)

  const clearProject = releaseSelectIn(panel.dom.content, 'release-project-filter')
  clearProject.value = ''
  clearProject.dispatchEvent('change')
  await flush(2)
  const clearState = releaseSelectIn(panel.dom.content, 'release-state-filter')
  clearState.value = ''
  clearState.dispatchEvent('change')
  await flush(2)
  assert.ok(releaseCardIn(panel.dom.content, 'ZZ-201'))
  panel.dom.select.value = 'alpha'
  panel.dom.select.dispatchEvent('change')
  await flush(2)
  assert.ok(releaseCardIn(panel.dom.content, 'ZZ-201'), 'the page project filter does not change the release column')
  assert.ok(releaseCardIn(panel.dom.content, 'ZZ-203'))
})

test('a failed read shows the failed text and failed projects with no total or count badge', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: releaseInputAnswer({
      state: 'read-failed',
      generatedAt: null,
      releaseEnabled: false,
      blockersComplete: false,
      failedProjects: ['Example App', 'Example Site'],
      tickets: null,
      total: null,
    }),
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const column = releaseColumnIn(panel.dom.content)
  assert.match(column.textContent, /The unreleased tickets could not be read/)
  assert.match(column.textContent, /Example App, Example Site/)
  assert.doesNotMatch(column.textContent, /0 unreleased/)
  assert.equal(elements(column).some((node) => hasClass(node, 'count-badge')), false)
  assert.equal(elements(column).some((node) => hasClass(node, 'release-count')), false)
  assert.equal(elements(column).some((node) => hasClass(node, 'release-card')), false)
})

test('switch off lists tickets without buttons or drag handles and says the switch is off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: releaseInputAnswer(releaseListAnswer({ releaseEnabled: false })),
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const column = releaseColumnIn(panel.dom.content)
  assert.match(column.textContent, /Releasing from the dashboard is off/)
  const card = releaseCardIn(column, 'ZZ-201')
  assert.ok(card)
  assert.equal(elements(card).some((node) => hasClass(node, 'card-move-handle')), false)
  assert.equal(
    elements(card).some((node) => node._listeners && node._listeners.has('pointerdown')),
    false,
  )
})

test('needs-human cards show questions or the Linear note with no button or handle, and hostile text stays plain', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hostile = '<img src=x onerror=alert(1)> <script>alert(1)</script>'
  const tickets = [
    releaseTicket({
      key: 'ZZ-201',
      title: hostile,
      needsHuman: true,
      releasable: false,
      questions: ['Should this start now?', hostile],
      questionsOmitted: 2,
    }),
    releaseTicket({
      key: 'ZZ-202',
      title: 'A'.repeat(200),
      needsHuman: true,
      releasable: false,
      questions: [],
      questionsNote: true,
    }),
  ]
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: releaseInputAnswer(releaseListAnswer({ tickets })),
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const first = releaseCardIn(panel.dom.content, 'ZZ-201')
  assert.ok(first)
  assert.match(first.textContent, /Should this start now\?/)
  assert.match(first.textContent, /and 2 more/)
  assert.match(first.textContent, /<img src=x onerror=alert\(1\)>/)
  assert.equal(elements(first).some((node) => node.tagName === 'IMG' || node.tagName === 'SCRIPT'), false)
  assert.equal(elements(first).some((node) => hasClass(node, 'card-move-handle')), false)
  const second = releaseCardIn(panel.dom.content, 'ZZ-202')
  assert.ok(second)
  assert.match(second.textContent, /Read the ticket in Linear\./)
  assert.equal(elements(second).some((node) => hasClass(node, 'card-move-handle')), false)
  assert.match(second.textContent, new RegExp('A'.repeat(200)))
  assert.doesNotMatch(second.textContent, new RegExp('A'.repeat(201)))
  assert.equal(elements(second).find((node) => hasClass(node, 'title')).textContent, 'A'.repeat(200))
})

test('Release opens Are you sure, waits one second, sends one run on a double press and removes the card with the result', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const listAnswer = releaseListAnswer({
    tickets: [releaseTicket()],
  })
  let readCalls = 0
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    now: () => nowValue,
    releaseRead: () => {
      readCalls += 1
      if (readCalls === 1) return releaseInputAnswer(listAnswer)
      return {
        list: { reading: true, answer: listAnswer },
        run: {
          running: false,
          runId: 'release-1',
          issue: 'ZZ-201',
          answer: {
            state: 'released',
            ticket: 'ZZ-201',
            remainingExcludedLabels: ['security'],
          },
        },
      }
    },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const card = releaseCardIn(panel.dom.content, 'ZZ-201')
  assert.ok(card)
  const handle = elements(card).find((node) => hasClass(node, 'card-move-handle'))
  assert.ok(handle)
  assert.equal(handle.textContent, 'Release')
  assert.equal(handle.getAttribute('aria-label'), 'Release ZZ-201')
  assert.equal(handle.getAttribute('data-focus-id'), 'card-move|ZZ-201|release')

  handle.click()
  await flush(2)
  let confirm = releaseConfirmIn(panel.dom.content)
  assert.ok(confirm)
  assert.match(confirm.textContent, /Are you sure\?/)
  assert.match(confirm.textContent, /ZZ-201, An invented unreleased ticket/)
  assert.match(confirm.textContent, /Paid work on this ticket will start as soon as the factory has a free place\./)
  const heading = focusNodeIn(panel.dom.content, 'release-confirm-heading|ZZ-201')
  assert.ok(heading)
  assert.equal(panel.dom.document.activeElement, heading)
  let confirmButton = focusNodeIn(panel.dom.content, 'release-confirm-button|ZZ-201')
  assert.ok(confirmButton)
  assert.equal(confirmButton.disabled, true)
  confirmButton.click()
  await flush(2)
  assert.equal(panel.releaseRunRequests.length, 0, 'a click before one second sends nothing')

  const cancelButton = focusNodeIn(panel.dom.content, 'release-confirm-cancel|ZZ-201')
  cancelButton.click()
  await flush(3)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0, 'Cancel sends nothing')
  assert.equal(
    panel.dom.document.activeElement.getAttribute('data-focus-id'),
    'card-move|ZZ-201|release',
  )

  const reopened = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  reopened.click()
  await flush(2)
  const escapeHeading = focusNodeIn(panel.dom.content, 'release-confirm-heading|ZZ-201')
  passEventThroughNodeThenWindow(escapeHeading, panel.windowListeners, {
    type: 'keydown',
    key: 'Escape',
  })
  await flush(3)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0, 'Escape sends nothing')
  assert.equal(
    panel.dom.document.activeElement.getAttribute('data-focus-id'),
    'card-move|ZZ-201|release',
  )

  const third = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  third.click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  confirmButton = focusNodeIn(panel.dom.content, 'release-confirm-button|ZZ-201')
  assert.equal(confirmButton.disabled, false)
  confirmButton.click()
  confirmButton.click()
  await flush(5)
  assert.equal(panel.releaseRunRequests.length, 1, 'a double press sends one request')
  assert.deepEqual(panel.releaseRunRequests[0].args, { issue: 'ZZ-201' })
  assert.equal(panel.releaseRunRequests[0].options.timeoutMs, 15000)
  t.mock.timers.tick(2000)
  await flush(6)
  assert.equal(panel.releaseReadRequests.length, 2)
  const resultNode = elements(panel.dom.content).find((node) => hasClass(node, 'release-result'))
  assert.ok(resultNode)
  assert.equal(
    resultNode.textContent,
    'ZZ-201 was released. It appears in Planning once the factory takes it. The factory will not take it while it has these labels: security.',
  )
  assert.equal(resultNode.getAttribute('role'), 'status')
  assert.equal(panel.dom.document.activeElement, resultNode)
  assert.equal(releaseCardIn(panel.dom.content, 'ZZ-201'), null, 'the card leaves at once')
  assert.equal(
    panel.releaseListRequests.length,
    1,
    'the worker reads the list once after the release answer and the page does not start a second read',
  )
})

test('a refused run shows its fixed result wording and keeps the card', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    now: () => nowValue,
    releaseRead: releaseInputAnswer(releaseListAnswer()),
    releaseRun: { state: 'busy' },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const handle = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  handle.click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  const confirmButton = focusNodeIn(panel.dom.content, 'release-confirm-button|ZZ-201')
  confirmButton.click()
  await flush(5)
  assert.equal(panel.releaseRunRequests.length, 1)
  const resultNode = elements(panel.dom.content).find((node) => hasClass(node, 'release-result'))
  assert.ok(resultNode)
  assert.equal(resultNode.textContent, 'Another release is running. This one was not started.')
  assert.ok(releaseCardIn(panel.dom.content, 'ZZ-201'))
})

test('a ticket changed while confirming closes the confirmation with a fixed message and sends nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let readCalls = 0
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: () => {
      readCalls += 1
      if (readCalls === 1) return releaseInputAnswer(releaseListAnswer())
      return releaseInputAnswer(
        releaseListAnswer({
          tickets: [releaseTicket({ state: 'In Progress' })],
        }),
      )
    },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const handle = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  handle.click()
  await flush(2)
  assert.ok(releaseConfirmIn(panel.dom.content))
  panel.dom.refresh.click()
  await flush(3)
  t.mock.timers.tick(2000)
  await flush(5)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0)
  const resultNode = elements(panel.dom.content).find((node) => hasClass(node, 'release-result'))
  assert.ok(resultNode)
  assert.equal(
    resultNode.textContent,
    'This ticket changed. Look at it again before you release it.',
  )
  assert.equal(panel.dom.document.activeElement, resultNode)
})

test('changing a filter, folding the column, opening Settings or Approve several closes the confirmation without sending', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tickets = [
    releaseTicket({ key: 'ZZ-201' }),
    releaseTicket({ key: 'ZZ-202', title: 'Another invented ticket' }),
  ]
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: releaseInputAnswer(releaseListAnswer({ tickets })),
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  function open(key) {
    const card = releaseCardIn(panel.dom.content, key)
    elements(card).find((node) => hasClass(node, 'card-move-handle')).click()
  }
  open('ZZ-201')
  await flush(2)
  assert.ok(releaseConfirmIn(panel.dom.content))
  const projectSelect = releaseSelectIn(panel.dom.content, 'release-project-filter')
  projectSelect.value = releaseKit.releaseOptionValue('Example App')
  projectSelect.dispatchEvent('change')
  await flush(2)
  assert.equal(releaseConfirmIn(panel.dom.content), null)

  open('ZZ-201')
  await flush(2)
  const fold = elements(releaseColumnIn(panel.dom.content)).find((node) =>
    hasClass(node, 'column-fold'),
  )
  fold.click()
  await flush(2)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0)
  const column = releaseColumnIn(panel.dom.content)
  assert.equal(elements(column).find((node) => hasClass(node, 'column-fold')).getAttribute('aria-expanded'), 'false')
  elements(column).find((node) => hasClass(node, 'column-fold')).click()
  await flush(2)

  open('ZZ-201')
  await flush(2)
  panel.dom.openSettings.click()
  await flush(3)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0)
})

test('two filters can empty the visible rows while the total stays real and chosen values reset when they leave', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let readCalls = 0
  const tickets = [
    releaseTicket({ key: 'ZZ-201', project: 'Example App', state: 'Todo' }),
    releaseTicket({ key: 'ZZ-202', project: 'Example Site', state: 'Backlog' }),
  ]
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: () => {
      readCalls += 1
      if (readCalls === 1) return releaseInputAnswer(releaseListAnswer({ tickets }))
      return releaseInputAnswer(
        releaseListAnswer({
          tickets: [releaseTicket({ key: 'ZZ-201', project: 'Example App', state: 'Todo' })],
        }),
      )
    },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const stateSelect = releaseSelectIn(panel.dom.content, 'release-state-filter')
  stateSelect.value = releaseKit.releaseOptionValue('Backlog')
  stateSelect.dispatchEvent('change')
  await flush(2)
  assert.ok(releaseCardIn(panel.dom.content, 'ZZ-202'))
  panel.dom.refresh.click()
  await flush(3)
  t.mock.timers.tick(2000)
  await flush(5)
  const resetState = releaseSelectIn(panel.dom.content, 'release-state-filter')
  assert.equal(resetState.value, '', 'a filter value that leaves the list resets to all')
  assert.ok(releaseCardIn(panel.dom.content, 'ZZ-201'))
  assert.match(releaseColumnIn(panel.dom.content).textContent, /1 unreleased ticket/)
})

test('the narrow list section keeps its button and never adds drag listeners', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const snapshot = releaseSnapshot({ claims: [] })
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'panel',
    releaseRead: releaseInputAnswer(releaseListAnswer()),
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const details = elements(panel.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'unreleased',
  )
  assert.ok(details)
  assert.equal(details.open, false)
  const card = releaseCardIn(details, 'ZZ-201')
  assert.ok(card)
  const handle = elements(card).find((node) => hasClass(node, 'card-move-handle'))
  assert.ok(handle)
  assert.equal(handle._listeners.has('pointerdown'), false)
  assert.equal(handle._listeners.has('click'), true)
})

test('three failed release polls stop polling and show the failed list aloud', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: [new Error('no one'), new Error('no one'), new Error('no one')],
  })
  await flush()
  for (let index = 0; index < 3; index += 1) {
    t.mock.timers.tick(2000)
    await flush(4)
  }
  assert.equal(panel.releaseReadRequests.length, 3)
  const column = releaseColumnIn(panel.dom.content)
  assert.match(column.textContent, /The unreleased tickets could not be read/)
  assert.equal(elements(column).some((node) => hasClass(node, 'release-card')), false)
  t.mock.timers.tick(2000)
  await flush(4)
  assert.equal(panel.releaseReadRequests.length, 3, 'polling stops after three failures')
})

test('a running release whose polls fail three times shows the unknown result and does not retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let readCalls = 0
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    now: () => nowValue,
    releaseRead: () => {
      readCalls += 1
      if (readCalls === 1) return releaseInputAnswer(releaseListAnswer())
      return Promise.reject(new Error('unreachable'))
    },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const handle = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  handle.click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  focusNodeIn(panel.dom.content, 'release-confirm-button|ZZ-201').click()
  await flush(4)
  assert.equal(panel.releaseRunRequests.length, 1)
  for (let index = 0; index < 3; index += 1) {
    t.mock.timers.tick(2000)
    await flush(4)
  }
  const resultNode = elements(panel.dom.content).find((node) => hasClass(node, 'release-result'))
  assert.ok(resultNode)
  assert.equal(
    resultNode.textContent,
    'The result is not known. Refresh to check. Releasing it again is safe.',
  )
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 1, 'nothing is retried')
  const readsAfter = panel.releaseReadRequests.length
  t.mock.timers.tick(4000)
  await flush(4)
  assert.equal(panel.releaseReadRequests.length, readsAfter)
})

test('a release whose tracked run is gone from the worker shows the unknown result, closes the confirmation and stops polling', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let readCalls = 0
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    now: () => nowValue,
    releaseRead: () => {
      readCalls += 1
      if (readCalls === 1) return releaseInputAnswer(releaseListAnswer())
      return { list: { reading: false, answer: releaseListAnswer() }, run: null }
    },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const handle = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  handle.click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  focusNodeIn(panel.dom.content, 'release-confirm-button|ZZ-201').click()
  await flush(4)
  assert.equal(panel.releaseRunRequests.length, 1)
  assert.ok(releaseConfirmIn(panel.dom.content))
  t.mock.timers.tick(2000)
  await flush(6)
  const resultNode = elements(panel.dom.content).find((node) => hasClass(node, 'release-result'))
  assert.ok(resultNode)
  assert.equal(
    resultNode.textContent,
    'The result is not known. Refresh to check. Releasing it again is safe.',
  )
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.doesNotMatch(releaseColumnIn(panel.dom.content).textContent, /Releasing ZZ-201/)
  const readsAfter = panel.releaseReadRequests.length
  t.mock.timers.tick(60000)
  await flush(4)
  assert.equal(panel.releaseReadRequests.length, readsAfter, 'polling stops once the run is lost')
  assert.equal(panel.releaseRunRequests.length, 1, 'nothing is retried')
})

test('a release whose read returns another run id shows the unknown result, closes the confirmation and stops polling', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let readCalls = 0
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    now: () => nowValue,
    releaseRead: () => {
      readCalls += 1
      if (readCalls === 1) return releaseInputAnswer(releaseListAnswer())
      return {
        list: { reading: false, answer: releaseListAnswer() },
        run: { running: true, runId: 'release-other', issue: 'ZZ-999', answer: null },
      }
    },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const handle = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  handle.click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  focusNodeIn(panel.dom.content, 'release-confirm-button|ZZ-201').click()
  await flush(4)
  assert.equal(panel.releaseRunRequests.length, 1)
  t.mock.timers.tick(2000)
  await flush(6)
  const resultNode = elements(panel.dom.content).find((node) => hasClass(node, 'release-result'))
  assert.ok(resultNode)
  assert.equal(
    resultNode.textContent,
    'The result is not known. Refresh to check. Releasing it again is safe.',
  )
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  const readsAfter = panel.releaseReadRequests.length
  t.mock.timers.tick(60000)
  await flush(4)
  assert.equal(panel.releaseReadRequests.length, readsAfter, 'polling stops once the run id differs')
  assert.equal(panel.releaseRunRequests.length, 1, 'nothing is retried')
})

test('a lost run with an empty list answer starts one fresh list read, keeps reading and shows the list', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  let readCalls = 0
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    now: () => nowValue,
    releaseRead: () => {
      readCalls += 1
      if (readCalls === 1) return releaseInputAnswer(releaseListAnswer())
      if (readCalls === 2) return { list: { reading: false, answer: null }, run: null }
      if (readCalls === 3) return { list: { reading: true, answer: null }, run: null }
      return releaseInputAnswer(releaseListAnswer())
    },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const handle = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  handle.click()
  await flush(2)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  focusNodeIn(panel.dom.content, 'release-confirm-button|ZZ-201').click()
  await flush(4)
  assert.equal(panel.releaseRunRequests.length, 1)
  assert.equal(panel.releaseListRequests.length, 1)
  t.mock.timers.tick(2000)
  await flush(6)
  assert.equal(panel.releaseListRequests.length, 2, 'exactly one fresh list read starts')
  const resultNode = elements(panel.dom.content).find((node) => hasClass(node, 'release-result'))
  assert.ok(resultNode)
  assert.equal(
    resultNode.textContent,
    'The result is not known. Refresh to check. Releasing it again is safe.',
  )
  assert.match(releaseColumnIn(panel.dom.content).textContent, /Reading the unreleased tickets/)
  t.mock.timers.tick(2000)
  await flush(6)
  assert.match(releaseColumnIn(panel.dom.content).textContent, /Reading the unreleased tickets/)
  assert.equal(panel.releaseListRequests.length, 2, 'no second automatic start')
  t.mock.timers.tick(2000)
  await flush(6)
  assert.ok(releaseCardIn(panel.dom.content, 'ZZ-201'), 'the fresh list appears')
  assert.equal(panel.releaseRunRequests.length, 1, 'the release is still sent only once')
  assert.equal(
    elements(panel.dom.content).find((node) => hasClass(node, 'release-result')).textContent,
    'The result is not known. Refresh to check. Releasing it again is safe.',
  )
})

test('a plain list read lost to a restart starts one fresh list read and shows the list', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let readCalls = 0
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: () => {
      readCalls += 1
      if (readCalls === 1) return { list: { reading: false, answer: null }, run: null }
      return releaseInputAnswer(releaseListAnswer())
    },
  })
  await flush()
  assert.equal(panel.releaseListRequests.length, 1)
  t.mock.timers.tick(2000)
  await flush(6)
  assert.equal(panel.releaseListRequests.length, 2, 'exactly one fresh list read starts')
  assert.match(releaseColumnIn(panel.dom.content).textContent, /Reading the unreleased tickets/)
  t.mock.timers.tick(2000)
  await flush(6)
  assert.ok(releaseCardIn(panel.dom.content, 'ZZ-201'), 'the fresh list appears')
  assert.equal(panel.releaseListRequests.length, 2, 'no extra list start')
})

test('a repeated empty list answer shows the failed message, stops polling and makes no second automatic start', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: { list: { reading: false, answer: null }, run: null },
  })
  await flush()
  assert.equal(panel.releaseListRequests.length, 1)
  t.mock.timers.tick(2000)
  await flush(6)
  assert.equal(panel.releaseListRequests.length, 2, 'one automatic start on top of the first draw')
  t.mock.timers.tick(2000)
  await flush(6)
  assert.equal(panel.releaseListRequests.length, 2, 'no second automatic start')
  assert.match(
    releaseColumnIn(panel.dom.content).textContent,
    /The unreleased tickets could not be read/,
  )
  const readsAfter = panel.releaseReadRequests.length
  t.mock.timers.tick(10000)
  await flush(6)
  assert.equal(panel.releaseReadRequests.length, readsAfter, 'polling stops')
  panel.dom.refresh.click()
  await flush(6)
  assert.equal(panel.releaseListRequests.length, 3, 'Refresh starts a fresh read')
})

test('dropping a release card on Planning opens the confirmation; Cancel, Escape and a wrong target send nothing and the card returns', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    appendScript: BOARD_TEST_SCRIPT,
    releaseRead: releaseInputAnswer(releaseListAnswer()),
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  function handle() {
    return elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
      hasClass(node, 'card-move-handle'),
    )
  }
  const first = handle()
  assert.equal(first.getAttribute('aria-label'), 'Release ZZ-201')
  panel.window.__boardTest.setDrop('planning')
  dragPointerTo(first, { clientX: 10, clientY: 10 }, { clientX: 24, clientY: 14 }, { clientX: 24, clientY: 14 })
  await flush(4)
  assert.equal(panel.window.__boardTest.getDrag(), null)
  assert.equal(panel.releaseRunRequests.length, 0, 'the drop alone sends nothing')
  const confirm = releaseConfirmIn(panel.dom.content)
  assert.ok(confirm)
  assert.match(confirm.textContent, /Are you sure\?/)
  assert.equal(panel.dom.document.activeElement, focusNodeIn(panel.dom.content, 'release-confirm-heading|ZZ-201'))
  const cancel = focusNodeIn(panel.dom.content, 'release-confirm-cancel|ZZ-201')
  cancel.click()
  await flush(3)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0)
  assert.ok(releaseCardIn(releaseColumnIn(panel.dom.content), 'ZZ-201'), 'the card is back in place')

  panel.window.__boardTest.setDrop('building')
  dragPointerTo(handle(), { clientX: 10, clientY: 10 }, { clientX: 24, clientY: 14 }, { clientX: 24, clientY: 14 })
  await flush(3)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0)
  assert.ok(releaseCardIn(releaseColumnIn(panel.dom.content), 'ZZ-201'))

  panel.window.__boardTest.setDrop('planning')
  const escaping = handle()
  escaping.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
  escaping.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 24, clientY: 14 }))
  assert.ok(panel.window.__boardTest.getDrag())
  passEventThroughNodeThenWindow(escaping, panel.windowListeners, { type: 'keydown', key: 'Escape' })
  assert.equal(panel.window.__boardTest.getDrag(), null)
  escaping.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 24, clientY: 14 }))
  await flush(3)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0)

  dragPointerTo(handle(), { clientX: 10, clientY: 10 }, { clientX: 24, clientY: 14 }, { clientX: 24, clientY: 14 })
  await flush(4)
  assert.ok(releaseConfirmIn(panel.dom.content))
  const heading = focusNodeIn(panel.dom.content, 'release-confirm-heading|ZZ-201')
  passEventThroughNodeThenWindow(heading, panel.windowListeners, { type: 'keydown', key: 'Escape' })
  await flush(3)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0)
  assert.ok(releaseCardIn(releaseColumnIn(panel.dom.content), 'ZZ-201'))
})

test('a release card that changes during a drag is refused and nothing is sent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let readCalls = 0
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    appendScript: BOARD_TEST_SCRIPT,
    releaseRead: () => {
      readCalls += 1
      if (readCalls === 1) return releaseInputAnswer(releaseListAnswer())
      return releaseInputAnswer(
        releaseListAnswer({ tickets: [releaseTicket({ title: 'A changed title' })] }),
      )
    },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  panel.dom.refresh.click()
  await flush(4)
  const handle = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  panel.window.__boardTest.setDrop('planning')
  handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
  handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 24, clientY: 14 }))
  assert.ok(panel.window.__boardTest.getDrag())
  t.mock.timers.tick(2000)
  await flush(5)
  assert.equal(panel.window.__boardTest.getDrag(), null)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0)
  const resultNode = elements(panel.dom.content).find((node) => hasClass(node, 'release-result'))
  assert.ok(resultNode)
  assert.equal(resultNode.textContent, 'This ticket changed. Look at it again before you release it.')
  handle.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 24, clientY: 14 }))
  await flush(3)
  assert.equal(releaseConfirmIn(panel.dom.content), null)
  assert.equal(panel.releaseRunRequests.length, 0)
})

test('a key present in Unreleased and Needs you lifts the card from the drag source column', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const snapshot = releaseSnapshot({
    claims: [
      claim({
        issue: 'ZZ-201',
        title: 'Same key claim',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        ownerAction: 'Approve the merge',
      }),
    ],
  })
  const panel = await startPanel({
    payload: okPayload(snapshot),
    surface: 'editor',
    appendScript: BOARD_TEST_SCRIPT,
    releaseRead: releaseInputAnswer(releaseListAnswer()),
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  const unreleasedCard = releaseCardIn(panel.dom.content, 'ZZ-201')
  const needsCard = cardByKey(boardColumnByKey(panel.dom.content, 'needs-you'), 'ZZ-201')
  assert.ok(unreleasedCard)
  assert.ok(needsCard)
  const handle = elements(unreleasedCard).find((node) => hasClass(node, 'card-move-handle'))
  panel.window.__boardTest.setDrop('planning')
  handle.dispatchEvent('pointerdown', pointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
  handle.dispatchEvent('pointermove', pointerEvent('pointermove', { clientX: 24, clientY: 14 }))
  await flush(2)
  assert.equal(hasClass(releaseCardIn(panel.dom.content, 'ZZ-201'), 'card-dragging'), true)
  assert.equal(hasClass(cardByKey(boardColumnByKey(panel.dom.content, 'needs-you'), 'ZZ-201'), 'card-dragging'), false)
  const planning = boardColumnByKey(panel.dom.content, 'planning')
  assert.equal(hasClass(planning, 'board-column-drop-ready'), true)
  assert.match(planning.textContent, /Drop here to release/)
  handle.dispatchEvent('pointerup', pointerEvent('pointerup', { clientX: 24, clientY: 14 }))
  await flush(3)
  assert.ok(releaseConfirmIn(panel.dom.content))
  assert.equal(panel.releaseRunRequests.length, 0)
})

test('demo release states show invented tickets, confirmations, drag, the narrow open section and the unsupported line', async () => {
  const board = async (state) =>
    startPanel({
      noOrca: true,
      location: { protocol: 'https:', search: '?demo=1&surface=editor&state=' + state },
    })
  const unreleased = await board('unreleased')
  const column = releaseColumnIn(unreleased.dom.content)
  assert.ok(column)
  assert.deepEqual(
    ['ZZ-201', 'ZZ-202', 'ZZ-203', 'ZZ-204'].filter((key) => releaseCardIn(column, key)),
    ['ZZ-201', 'ZZ-202', 'ZZ-203'],
  )
  assert.match(column.textContent, /4 unreleased tickets/)
  assert.match(column.textContent, /1 hidden by filters/)
  assert.equal(releaseSelectIn(column, 'release-project-filter').value, releaseKit.releaseOptionValue('Example App'))
  const humanCard = releaseCardIn(column, 'ZZ-203')
  assert.match(humanCard.textContent, /Should the sample name stay Example App\?/)
  assert.equal(elements(humanCard).some((node) => hasClass(node, 'card-move-handle')), false)
  assert.equal(elements(releaseCardIn(column, 'ZZ-202')).some((node) => hasClass(node, 'card-move-handle')), true)

  const confirmPanel = await board('release-confirm')
  const confirm = releaseConfirmIn(confirmPanel.dom.content)
  assert.ok(confirm)
  assert.match(confirm.textContent, /ZZ-201, Prepare the launch notes/)
  assert.match(confirm.textContent, /Paid work on this ticket will start as soon as the factory has a free place\./)

  const blocked = await board('release-confirm-blocked')
  const blockedConfirm = releaseConfirmIn(blocked.dom.content)
  assert.ok(blockedConfirm)
  assert.match(blockedConfirm.textContent, /ZZ-202, Update the welcome card/)
  assert.match(blockedConfirm.textContent, /Paid work on this ticket will start once ZZ-210 is done\./)

  const drag = await board('release-drag')
  const planning = boardColumnByKey(drag.dom.content, 'planning')
  assert.equal(hasClass(planning, 'board-column-drop-ready'), true)
  assert.match(planning.textContent, /Drop here to release/)
  assert.equal(hasClass(releaseCardIn(drag.dom.content, 'ZZ-201'), 'card-dragging'), true)

  const unsupported = await board('release-unsupported')
  const unsupportedColumn = releaseColumnIn(unsupported.dom.content)
  assert.match(unsupportedColumn.textContent, /Update the factory to use this/)
  assert.equal(elements(unsupportedColumn).some((node) => hasClass(node, 'release-card')), false)
  assert.equal(elements(unsupportedColumn).some((node) => hasClass(node, 'count-badge')), false)

  const narrow = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&width=320&state=unreleased' },
  })
  const details = elements(narrow.dom.content).find(
    (node) => node.tagName === 'DETAILS' && node.getAttribute('data-group') === 'unreleased',
  )
  assert.ok(details)
  assert.equal(details.open, true)
  const narrowCard = releaseCardIn(details, 'ZZ-201')
  assert.ok(narrowCard)
  const narrowHandle = elements(narrowCard).find((node) => hasClass(node, 'card-move-handle'))
  assert.equal(narrowHandle._listeners.has('pointerdown'), false)
  assert.equal(narrowHandle._listeners.has('click'), true)
})

test('demo mode Confirm shows Sample data and sends no worker request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowValue = Date.parse('2026-02-01T12:00:00Z')
  const panel = await startPanel({
    noOrca: true,
    location: { protocol: 'https:', search: '?demo=1&surface=editor&state=release-confirm' },
    now: () => nowValue,
  })
  await flush(3)
  nowValue += 1000
  t.mock.timers.tick(1000)
  await flush(2)
  const confirmButton = focusNodeIn(panel.dom.content, 'release-confirm-button|ZZ-201')
  assert.ok(confirmButton)
  assert.equal(confirmButton.disabled, false)
  confirmButton.click()
  await flush(3)
  const resultNode = elements(panel.dom.content).find((node) => hasClass(node, 'release-result'))
  assert.ok(resultNode)
  assert.equal(resultNode.textContent, 'Sample data (demo mode)')
  assert.equal(panel.releaseRunRequests.length, 0)
})

test('a page opened during a release shows it running and then its result, and a finished release from before the page opened is not shown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  const running = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: () => {
      calls += 1
      if (calls === 1) {
        return {
          list: { reading: true, answer: releaseListAnswer() },
          run: { running: true, runId: 'release-old', issue: 'ZZ-201', answer: null },
        }
      }
      return {
        list: { reading: true, answer: releaseListAnswer() },
        run: {
          running: false,
          runId: 'release-old',
          issue: 'ZZ-201',
          answer: { state: 'partly-released', ticket: 'ZZ-201' },
        },
      }
    },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  assert.match(releaseColumnIn(running.dom.content).textContent, /Releasing ZZ-201\.\.\./)
  assert.equal(running.releaseRunRequests.length, 0, 'opening the page sends no release')
  assert.equal(elements(running.dom.content).some((node) => hasClass(node, 'release-result')), false)
  t.mock.timers.tick(2000)
  await flush(5)
  const resultNode = elements(running.dom.content).find((node) => hasClass(node, 'release-result'))
  assert.ok(resultNode)
  assert.equal(resultNode.textContent, 'Only some steps worked. Releasing it again is safe.')
  assert.ok(releaseCardIn(running.dom.content, 'ZZ-201'))

  const finished = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: {
      list: { reading: false, answer: releaseListAnswer() },
      run: {
        running: false,
        runId: 'release-old',
        issue: 'ZZ-201',
        answer: { state: 'released', ticket: 'ZZ-201' },
      },
    },
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  assert.equal(elements(finished.dom.content).some((node) => hasClass(node, 'release-result')), false)
  assert.ok(releaseCardIn(finished.dom.content, 'ZZ-201'))
  assert.equal(finished.releaseRunRequests.length, 0)
})

test('the Release button opens the confirmation with Enter and Space without dragging', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const panel = await startPanel({
    payload: okPayload(releaseSnapshot({ claims: [] })),
    surface: 'editor',
    releaseRead: releaseInputAnswer(releaseListAnswer()),
  })
  await flush()
  t.mock.timers.tick(2000)
  await flush(4)
  let handle = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  passEventThroughNodeThenWindow(handle, panel.windowListeners, { type: 'keydown', key: 'Enter' })
  await flush(3)
  assert.ok(releaseConfirmIn(panel.dom.content))
  assert.equal(panel.releaseRunRequests.length, 0)
  focusNodeIn(panel.dom.content, 'release-confirm-cancel|ZZ-201').click()
  await flush(3)
  handle = elements(releaseCardIn(panel.dom.content, 'ZZ-201')).find((node) =>
    hasClass(node, 'card-move-handle'),
  )
  passEventThroughNodeThenWindow(handle, panel.windowListeners, { type: 'keydown', key: ' ' })
  await flush(3)
  assert.ok(releaseConfirmIn(panel.dom.content))
  assert.equal(panel.releaseRunRequests.length, 0)
})
