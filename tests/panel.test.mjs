import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { shapeStatus } from '../worker/shape.mjs'
import { createPanelDocument, walk } from './fake-dom.mjs'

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
    `${region[1]}\nreturn { STEP_NAMES, STAGE_TO_STEP, GROUP_DEFS, STATUS_WORDS, stepForStage, groupForClaim, statusWord, roleLine, buildViewModel }`,
  )
  return factory()
}

const viewModel = loadViewModel()

function flush() {
  return new Promise((resolve) => setImmediate(resolve))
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
  const payloads = Array.isArray(options.payloads) ? options.payloads.slice() : [options.payload]
  const requests = []
  const handlers = {}
  const hostCalls = []
  const orca = options.noOrca
    ? undefined
    : {
        plugin: {
          request: function (method, args, requestOptions) {
            requests.push({ method, args, options: requestOptions })
            const next = payloads.length > 1 ? payloads.shift() : payloads[0]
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
  const windowObject = {
    location: options.location || { protocol: 'https:', search: '' },
    orca,
  }
  const run = new Function('window', 'document', scriptSource)
  run(windowObject, dom.document)
  await flush()
  return { dom, requests, handlers, hostCalls, window: windowObject }
}

function elements(root) {
  return walk(root).filter((node) => node.nodeType === 1)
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
    return top && top.firstChild && top.firstChild.textContent === key
  })
}

function navSteps(content) {
  const nav = elements(content).find((node) => node.tagName === 'NAV')
  assert.ok(nav, 'factory line nav is present')
  assert.equal(nav.getAttribute('aria-label'), 'Factory line')
  return elements(nav)
    .filter((node) => node.tagName === 'LI')
    .map((item) => {
      const nameNode = elements(item).find((node) => hasClass(node, 'step-name'))
      const countNode = elements(item).find((node) => hasClass(node, 'step-count'))
      const keysNode = elements(item).find((node) => hasClass(node, 'step-keys'))
      return {
        name: nameNode ? nameNode.textContent : '',
        count: countNode ? Number(countNode.textContent) : NaN,
        keys: keysNode ? keysNode.textContent : '',
      }
    })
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

test('every shaper stage maps to one of the six factory line steps or to none', () => {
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
    'awaiting-approval': 'You',
    'merge-queue': 'You',
    merging: 'You',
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
    'You',
  ])
  for (const stage of stages) {
    const step = viewModel.stepForStage(stage)
    assert.equal(step, expected[stage], `stage ${stage}`)
    assert.ok(step === null || viewModel.STEP_NAMES.includes(step))
  }
  assert.equal(viewModel.stepForStage('fix'), 'Developer')
  assert.equal(viewModel.stepForStage('merging'), 'You')
  assert.equal(viewModel.stepForStage('ci-wait'), 'Code Reviewer')
  assert.equal(viewModel.stepForStage('triage'), 'Architect')
  assert.equal(viewModel.stepForStage('mystery'), null)
  assert.equal(viewModel.stepForStage(undefined), null)
  assert.equal(viewModel.stepForStage(null), null)
})

test('groups render in the fixed order, hide empty groups, and collapse Done', async () => {
  const snapshot = baseSnapshot({
    claims: [
      claim({ issue: 'N-1', status: 'needs-you-decision', stage: 'awaiting-approval' }),
      claim({ issue: 'S-1', status: 'at-risk', stage: 'review' }),
      claim({ issue: 'W-1', status: 'working', stage: 'dev' }),
      claim({ issue: 'T-1', status: 'waiting-reviews', stage: 'review' }),
      claim({ issue: 'D-1', status: 'done', stage: 'done', worker: { role: null, live: false, model: null } }),
    ],
  })
  const first = await startPanel({ payload: okPayload(snapshot) })
  const groupNodes = first.dom.content.children.filter(
    (node) => node.tagName === 'SECTION' || node.tagName === 'DETAILS',
  )
  const labels = groupNodes.map((node) => {
    if (node.tagName === 'DETAILS') {
      const summary = elements(node).find((child) => child.tagName === 'SUMMARY')
      return summary.textContent.replace(/ \(\d+\)$/, '')
    }
    const heading = elements(node).find((child) => child.tagName === 'H2')
    return heading.textContent
  })
  assert.deepEqual(labels, ['Needs you', 'Stuck or at risk', 'Working', 'Waiting', 'Done'])
  const headings = elements(first.dom.content)
    .filter((node) => node.tagName === 'H2')
    .map((node) => node.textContent)
  assert.deepEqual(headings, ['Needs you', 'Stuck or at risk', 'Working', 'Waiting'])
  const details = elements(first.dom.content).filter((node) => node.tagName === 'DETAILS')
  assert.equal(details.length, 1)
  const summary = elements(details[0]).find((node) => node.tagName === 'SUMMARY')
  assert.equal(summary.textContent, 'Done (1)')
  assert.equal(details[0].open, false)
  assert.equal(details[0].hasAttribute('open'), false)

  const onlyWorking = await startPanel({
    payload: okPayload(baseSnapshot({ claims: [claim({ issue: 'W-1' })] })),
  })
  const sections = elements(onlyWorking.dom.content).filter((node) => node.tagName === 'SECTION')
  assert.equal(sections.length, 1)
  assert.equal(elements(sections[0]).find((node) => node.tagName === 'H2').textContent, 'Working')
  assert.equal(elements(onlyWorking.dom.content).filter((node) => node.tagName === 'DETAILS').length, 0)
  for (const hiddenKey of ['needs-you', 'stuck', 'waiting', 'done']) {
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
    elements(panel.dom.content).find((node) => node.tagName === 'DETAILS')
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
    ['All repositories', 'Alpha Repo', 'Beta Repo'],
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
    /1 owner queue item is hidden by the repository filter\./,
  )
  assert.equal(navSteps(panel.dom.content).find((step) => step.name === 'QA Validator').keys, 'BB-1')
  assert.equal(navSteps(panel.dom.content).find((step) => step.name === 'Developer').keys, '')

  select.value = ''
  select.dispatchEvent('change')
  assert.match(panel.dom.content.textContent, /AA-1/)
  assert.match(panel.dom.content.textContent, /BB-1/)
  assert.match(panel.dom.content.textContent, /QQ-1/)
  assert.doesNotMatch(panel.dom.content.textContent, /hidden by the repository filter/)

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
    /1 owner queue item is hidden by the repository filter\./,
  )

  select.value = 'beta'
  select.dispatchEvent('change')
  assert.match(panel.dom.content.textContent, /BB-1/)
  assert.doesNotMatch(panel.dom.content.textContent, /hidden by the repository filter/)
})

test('factory line has six steps with keys and counts, and finished or unknown stages sit nowhere', async () => {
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
  const panel = await startPanel({ payload: okPayload(snapshot) })
  const steps = navSteps(panel.dom.content)
  assert.deepEqual(
    steps.map((step) => step.name),
    ['Architect', 'Spec Validator', 'Developer', 'QA Validator', 'Code Reviewer', 'You'],
  )
  assert.deepEqual(
    steps.map((step) => step.count),
    [0, 0, 2, 0, 1, 1],
  )
  assert.deepEqual(
    steps.map((step) => step.keys),
    ['', '', 'AA-1, AA-2', '', 'AA-4', 'AA-3'],
  )
  const nav = elements(panel.dom.content).find((node) => node.tagName === 'NAV')
  assert.doesNotMatch(nav.textContent, /AA-5/)
  assert.doesNotMatch(nav.textContent, /AA-6/)
  assert.doesNotMatch(nav.textContent, /QQ-9/)
  assert.ok(cardByKey(panel.dom.content, 'QQ-9'))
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
  for (const key of ['WRK-1', 'MRG-1', 'WAI-1', 'DON-1']) {
    assert.equal(toneFor(key).owner, false)
    assert.equal(toneFor(key).alert, false)
    assert.ok(toneFor(key).text.length > 0)
  }
  const headings = elements(panel.dom.content).filter((node) => node.tagName === 'H2')
  for (const heading of headings) {
    const owner = hasClass(heading, 'tone-owner')
    const alert = hasClass(heading, 'tone-alert')
    if (heading.textContent === 'Needs you') {
      assert.equal(owner, true)
      assert.equal(alert, false)
    } else if (heading.textContent === 'Stuck or at risk') {
      assert.equal(alert, true)
      assert.equal(owner, false)
    } else {
      assert.equal(owner, false)
      assert.equal(alert, false)
    }
  }

  const blocks = Array.from(styleSource.matchAll(/([^{}]+)\{([^{}]*)\}/g)).map((match) => ({
    selector: match[1].trim(),
    body: match[2],
  }))
  const mintSelectors = blocks
    .filter((block) => block.body.includes('var(--sf-mint)'))
    .map((block) => block.selector)
    .sort()
  assert.deepEqual(mintSelectors, ['.tone-owner', 'h1'].sort())
  const alertSelectors = blocks.filter((block) => block.body.includes('var(--sf-alert)'))
  assert.ok(alertSelectors.length > 0)
  for (const block of alertSelectors) {
    assert.ok(
      block.selector.includes('.tone-alert') ||
        block.selector.includes(".status[data-state='error']"),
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
  const doneDetails = elements(panel.dom.content).find((node) => node.tagName === 'DETAILS')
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
  assert.deepEqual(headings, ['Waiting'])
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
      ['BUTTON', 'SELECT', 'INPUT', 'TEXTAREA', 'FORM', 'A'].includes(node.tagName) ||
      node.getAttribute('tabindex') !== null ||
      node.getAttribute('role') === 'button',
  )
  assert.ok(controlLike.length > 0)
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
    assert.doesNotMatch(label, /\b(approve|merge|retry|label)\b/i)
  }
})

test('text token fallbacks meet a 4.5 to 1 contrast ratio in light and dark', () => {
  const light = parseTokens(tokenBlock(styleSource, ':root'))
  const dark = parseTokens(tokenBlock(styleSource, 'html.dark'))
  assert.equal(light.mint, '#0a6e5c')
  assert.equal(light.alert, '#b42318')
  assert.equal(dark.mint, '#5eead4')
  assert.equal(dark.alert, '#ff8f73')
  const foregrounds = ['text', 'muted', 'accent', 'ok', 'warn', 'mint', 'alert']
  const backgrounds = ['bg', 'surface']
  for (const [themeName, tokens] of [
    ['light', light],
    ['dark', dark],
  ]) {
    for (const background of backgrounds) {
      assert.ok(tokens[background], `${themeName} has ${background}`)
    }
    for (const foreground of foregrounds) {
      assert.ok(tokens[foreground], `${themeName} has ${foreground}`)
      for (const background of backgrounds) {
        const ratio = contrastRatio(tokens[foreground], tokens[background])
        assert.ok(
          ratio >= 4.5,
          `${themeName} ${foreground} on ${background} is ${ratio.toFixed(2)} to 1`,
        )
      }
    }
  }
})

test('narrow layout rules prevent sideways scrolling at 320 pixels', () => {
  assert.match(styleSource, /html,\s*body\s*\{[^}]*max-width:\s*100%[^}]*overflow-x:\s*hidden/s)
  assert.doesNotMatch(styleSource, /white-space:\s*nowrap/i)
  assert.doesNotMatch(styleSource, /overflow-x:\s*auto/i)
  assert.doesNotMatch(html, /<table\b/i)
  const minWidths = Array.from(styleSource.matchAll(/min-width:\s*(\d+)px/g)).map((match) =>
    Number(match[1]),
  )
  for (const value of minWidths) {
    assert.ok(value <= 280, `min-width ${value}px is at most 280px`)
  }
  assert.match(styleSource, /word-break:\s*break-word/)
  assert.match(styleSource, /\.card\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  assert.match(styleSource, /\.card \.title\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  assert.match(
    styleSource,
    /grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(92px,\s*1fr\)\)/,
  )
})

test('unavailable claims, stale last good snapshots, and failed first reads render their states', async () => {
  const unavailable = await startPanel({
    payload: okPayload(baseSnapshot({ claims: null })),
  })
  assert.match(unavailable.dom.content.textContent, /Tickets unavailable/)
  assert.equal(unavailable.dom.statusLine.textContent, 'Factory status is incomplete.')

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
  assert.equal(stale.dom.statusLine.textContent, 'The factory status read timed out.')
  assert.match(stale.dom.content.textContent, /Last good read at 2026-02-01T12:00:00Z\./)
  assert.match(stale.dom.content.textContent, /AA-1/)
  assert.ok(elements(stale.dom.content).some((node) => node.tagName === 'NAV'))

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
  assert.match(failed.dom.content.textContent, /The factory's status command was not found\./)
  assert.match(failed.dom.content.textContent, /spawn-failed/)
  assert.equal(elements(failed.dom.content).some((node) => node.tagName === 'NAV'), false)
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

test('an owner queue action moves its matching claim into Needs you without losing its step', async () => {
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
  assert.deepEqual(headings, ['Needs you'])
  const card = cardByKey(panel.dom.content, 'AA-55')
  assert.ok(card)
  const word = elements(card).find((node) => hasClass(node, 'status-word'))
  assert.equal(word.textContent, 'Needs a decision')
  assert.equal(hasClass(word, 'tone-owner'), true)
  assert.equal(cardsIn(panel.dom.content).length, 1)
  const developer = navSteps(panel.dom.content).find((step) => step.name === 'Developer')
  assert.equal(developer.keys, 'AA-55')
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
  assert.equal(panel.dom.statusLine.textContent, 'Factory status is incomplete.')
  assert.match(panel.dom.content.textContent, /Tickets unavailable/)
  const card = cardByKey(panel.dom.content, 'Q-88')
  assert.ok(card)
  const word = elements(card).find((node) => hasClass(node, 'status-word'))
  assert.equal(word.textContent, 'Approve the merge')
  assert.equal(hasClass(word, 'tone-owner'), true)
  const headings = elements(panel.dom.content)
    .filter((node) => node.tagName === 'H2')
    .map((node) => node.textContent)
  assert.deepEqual(headings, ['Needs you'])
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
  const heading = elements(panel.dom.content).find((node) => node.tagName === 'H2')
  assert.equal(heading.textContent, 'Needs you')
  assert.equal(
    elements(card).find((node) => hasClass(node, 'status-word')).textContent,
    'Needs a decision',
  )
  assert.equal(
    elements(card).find((node) => hasClass(node, 'role-line')).textContent,
    'No one is working on it',
  )
  assert.deepEqual(
    navSteps(panel.dom.content).map((step) => step.keys),
    ['', '', '', '', '', ''],
  )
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
  assert.equal(panel.dom.statusLine.textContent, 'Sample data')
  assert.equal(panel.dom.filterRow.hidden, false)
  assert.match(panel.dom.content.textContent, /ZZ-101/)
  assert.match(panel.dom.content.textContent, /Stuck or at risk/)
  assert.match(panel.dom.content.textContent, /Done \(/)
})
