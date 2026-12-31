import assert from 'node:assert/strict'
import test from 'node:test'
import {
  RELEASE_CODES,
  RELEASE_MAX_TICKETS,
  RELEASE_STEP_WORDS,
  releaseKey,
  shapeReleaseAnswer,
  shapeReleaseList,
} from '../worker/release-shape.mjs'

function ticket(overrides = {}) {
  return {
    key: 'ZZ-201',
    title: 'An invented unreleased ticket',
    url: 'https://linear.app/example/issue/ZZ-201',
    project: 'Example App',
    state: 'Todo',
    blockers: [],
    needsHuman: false,
    questions: [],
    questionsNote: null,
    releasable: true,
    ...overrides,
  }
}

function listRaw(overrides = {}) {
  return {
    schemaVersion: 1,
    ok: true,
    code: 'ok',
    message: 'invented factory message',
    generatedAt: '2026-01-15T10:00:00Z',
    releaseEnabled: true,
    blockersComplete: true,
    failedProjects: [],
    tickets: [ticket()],
    unknownField: 'drop me',
    ...overrides,
  }
}

function answerRaw(overrides = {}) {
  return {
    schemaVersion: 1,
    ok: true,
    changed: true,
    code: 'released',
    message: 'invented factory message',
    ticket: 'ZZ-201',
    project: 'Example App',
    steps: { state: 'done', planApproval: 'done', agentReady: 'done' },
    remainingExcludedLabels: [],
    ...overrides,
  }
}

test('release keys use the documented uppercase pattern and length limit', () => {
  assert.equal(releaseKey('DEV-1'), 'DEV-1')
  assert.equal(releaseKey('A1-42'), 'A1-42')
  for (const value of [
    'dev-1',
    'DEV-',
    '-1',
    'D-1 ',
    ' DEV-1',
    'DEV-1\n',
    'DEV-1;rm -rf /',
    'DEV-1 --sf /tmp',
    '$(DEV-1)',
    'A'.repeat(63) + '-1',
    null,
    42,
    '',
  ]) {
    assert.equal(releaseKey(value), null, JSON.stringify(value))
  }
  assert.equal(releaseKey('A'.repeat(62) + '-1'), 'A'.repeat(62) + '-1')
})

test('list shape returns exactly the allow-listed fields and drops message and unknown fields', () => {
  const shaped = shapeReleaseList(listRaw())
  assert.deepEqual(Object.keys(shaped).sort(), [
    'blockersComplete',
    'code',
    'failedProjects',
    'generatedAt',
    'ok',
    'releaseEnabled',
    'tickets',
    'total',
  ])
  assert.equal(shaped.ok, true)
  assert.equal(shaped.code, 'ok')
  assert.equal(shaped.generatedAt, '2026-01-15T10:00:00Z')
  assert.equal(shaped.releaseEnabled, true)
  assert.equal(shaped.blockersComplete, true)
  assert.deepEqual(shaped.failedProjects, [])
  assert.equal(shaped.total, 1)
  assert.deepEqual(shaped.tickets, [
    {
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
    },
  ])
  assert.equal(JSON.stringify(shaped).includes('invented factory message'), false)
  assert.equal(JSON.stringify(shaped).includes('unknownField'), false)
  assert.equal(shapeReleaseList({ ...listRaw(), schemaVersion: 2 }), null)
  assert.equal(shapeReleaseList({ ...listRaw(), schemaVersion: '1' }), null)
  assert.equal(shapeReleaseList({ ...listRaw(), releaseEnabled: 'true' }).releaseEnabled, false)
  assert.equal(shapeReleaseList({ ...listRaw(), blockersComplete: 1 }).blockersComplete, false)
  assert.equal(shapeReleaseList(listRaw({ generatedAt: 'not a time' })).generatedAt, null)
})

test('a list with a bad or repeated key or a failed read is null with no total', () => {
  const cases = [
    { ok: false, tickets: [ticket()] },
    { code: 'linear-unreadable', ok: false },
    { tickets: null },
    { tickets: 'not an array' },
    { tickets: [ticket(), ticket()] },
    { tickets: [ticket(), ticket({ key: 'bad key' })] },
    { tickets: [ticket(), null] },
    { tickets: [ticket({ key: 'zz-201' })] },
  ]
  for (const override of cases) {
    const shaped = shapeReleaseList(listRaw(override))
    assert.equal(shaped.tickets, null, JSON.stringify(override))
    assert.equal(shaped.total, null, JSON.stringify(override))
  }
  const failed = shapeReleaseList(
    listRaw({
      ok: false,
      code: 'linear-unreadable',
      blockersComplete: false,
      failedProjects: ['Example App', 'Example Site'],
      tickets: null,
    }),
  )
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'linear-unreadable')
  assert.equal(failed.blockersComplete, false)
  assert.deepEqual(failed.failedProjects, ['Example App', 'Example Site'])
  assert.equal(failed.tickets, null)
  assert.equal(failed.total, null)
})

test('500 rows are kept, 501 keep the first 500 and the total stays real', () => {
  const rows = []
  for (let index = 1; index <= RELEASE_MAX_TICKETS; index += 1) {
    rows.push(ticket({ key: 'ZZ-' + index }))
  }
  const exact = shapeReleaseList(listRaw({ tickets: rows }))
  assert.equal(exact.tickets.length, 500)
  assert.equal(exact.total, 500)
  const extra = shapeReleaseList(listRaw({ tickets: rows.concat([ticket({ key: 'ZZ-501' })]) }))
  assert.equal(extra.tickets.length, 500)
  assert.equal(extra.total, 501)
  assert.equal(extra.tickets[499].key, 'ZZ-500')
})

test('text limits apply to titles, projects, states, URLs, questions and failed projects', () => {
  const longTitle = 'T'.repeat(250)
  const longProject = 'P'.repeat(150)
  const longState = 'S'.repeat(150)
  const longQuestion = 'Q'.repeat(600)
  const shaped = shapeReleaseList(
    listRaw({
      failedProjects: Array.from({ length: 60 }, (_, index) => 'Project ' + index + ' ' + 'X'.repeat(120)),
      tickets: [
        ticket({
          title: longTitle,
          project: longProject,
          state: longState,
          url: 'https://evil.example/issue/ZZ-201',
          questions: [longQuestion],
        }),
      ],
    }),
  )
  assert.equal(shaped.tickets[0].title.length, 200)
  assert.equal(shaped.tickets[0].project.length, 100)
  assert.equal(shaped.tickets[0].state.length, 100)
  assert.equal(shaped.tickets[0].url, null)
  assert.equal(shaped.tickets[0].questions[0].length, 500)
  assert.equal(shaped.failedProjects.length, 50)
  assert.equal(shaped.failedProjects.every((name) => name.length <= 100), true)
  assert.equal(shaped.failedProjects.every((name) => name.startsWith('Project ')), true)

  const hostile = shapeReleaseList(
    listRaw({
      failedProjects: ['/Users/private/project', 'Example App'],
      tickets: [
        ticket({
          title: '/Users/private/title',
          project: 'C:\\Users\\private',
          state: 'file:///private/state',
          questions: ['<img onerror=alert(1)>', null, 'ok'],
          questionsNote: 'Read the ticket in Linear.',
        }),
      ],
    }),
  )
  assert.equal(hostile.tickets[0].title, null)
  assert.equal(hostile.tickets[0].project, null)
  assert.equal(hostile.tickets[0].state, null)
  assert.deepEqual(hostile.tickets[0].questions, ['<img onerror=alert(1)>', null, 'ok'])
  assert.equal(hostile.tickets[0].questionsNote, true)
  assert.deepEqual(hostile.failedProjects, ['Example App'])
})

test('questions keep the first 20 and set the omitted count, hostile entries stay null in place', () => {
  const twenty = Array.from({ length: 20 }, (_, index) => 'Question ' + index)
  const exact = shapeReleaseList(listRaw({ tickets: [ticket({ questions: twenty })] }))
  assert.equal(exact.tickets[0].questions.length, 20)
  assert.equal(exact.tickets[0].questionsOmitted, 0)
  const more = shapeReleaseList(
    listRaw({ tickets: [ticket({ questions: twenty.concat(['Question 20']) })] }),
  )
  assert.equal(more.tickets[0].questions.length, 20)
  assert.equal(more.tickets[0].questionsOmitted, 1)
  const hostilePlace = shapeReleaseList(
    listRaw({ tickets: [ticket({ questions: ['first', '/Users/private', 'third'] })] }),
  )
  assert.deepEqual(hostilePlace.tickets[0].questions, ['first', null, 'third'])
})

test('blockers keep checked rows, [] for none and null for unknown or a bad key', () => {
  const shaped = shapeReleaseList(
    listRaw({
      tickets: [
        ticket({ key: 'ZZ-201', blockers: [] }),
        ticket({
          key: 'ZZ-202',
          blockers: [
            { key: 'ZZ-210', state: 'In Progress' },
            { key: 'ZZ-211', state: 'X'.repeat(130) },
          ],
        }),
        ticket({ key: 'ZZ-203', blockers: null }),
        ticket({ key: 'ZZ-204', blockers: 'unknown' }),
        ticket({ key: 'ZZ-205', blockers: [{ key: 'zz-210', state: 'Todo' }] }),
        ticket({ key: 'ZZ-206', blockers: [{ key: 'ZZ-210' }, { key: 'bad', state: 'Todo' }] }),
        ticket({ key: 'ZZ-207', blockers: [null] }),
      ],
    }),
  )
  assert.deepEqual(shaped.tickets[0].blockers, [])
  assert.deepEqual(shaped.tickets[1].blockers, [
    { key: 'ZZ-210', state: 'In Progress' },
    { key: 'ZZ-211', state: 'X'.repeat(100) },
  ])
  for (const row of shaped.tickets.slice(2)) {
    assert.equal(row.blockers, null, row.key)
  }
})

test('needsHuman is true unless raw is exactly false and releasable needs both flags', () => {
  const shaped = shapeReleaseList(
    listRaw({
      tickets: [
        ticket({ key: 'ZZ-201', needsHuman: false, releasable: true }),
        ticket({ key: 'ZZ-202', needsHuman: true, releasable: true }),
        ticket({ key: 'ZZ-203', needsHuman: null, releasable: true }),
        ticket({ key: 'ZZ-204', needsHuman: false, releasable: false }),
        ticket({ key: 'ZZ-205', needsHuman: false, releasable: 'yes' }),
      ],
    }),
  )
  assert.deepEqual(
    shaped.tickets.map((row) => [row.key, row.needsHuman, row.releasable]),
    [
      ['ZZ-201', false, true],
      ['ZZ-202', true, false],
      ['ZZ-203', true, false],
      ['ZZ-204', false, false],
      ['ZZ-205', false, false],
    ],
  )
})

test('release answers keep only known fields and every contract code is accepted', () => {
  for (const code of RELEASE_CODES) {
    const shaped = shapeReleaseAnswer(answerRaw({ code }))
    assert.ok(shaped, code)
    assert.equal(shaped.code, code)
  }
  assert.equal(shapeReleaseAnswer(answerRaw({ code: 'made-up' })), null)
  assert.equal(shapeReleaseAnswer(answerRaw({ code: null })), null)
  assert.equal(shapeReleaseAnswer(answerRaw({ schemaVersion: 2 })), null)
  assert.equal(shapeReleaseAnswer({ ...answerRaw(), remainingExcludedLabels: null }), null)
  assert.equal(shapeReleaseAnswer({ ...answerRaw(), remainingExcludedLabels: ['ok', 4] }), null)
  const shaped = shapeReleaseAnswer(answerRaw())
  assert.deepEqual(Object.keys(shaped).sort(), [
    'changed',
    'code',
    'ok',
    'remainingExcludedLabels',
    'remainingExcludedLabelsOmitted',
    'steps',
    'ticket',
  ])
  assert.equal(JSON.stringify(shaped).includes('invented factory message'), false)
  assert.equal(JSON.stringify(shaped).includes('Example App'), false)
  assert.equal(shaped.ticket, 'ZZ-201')
  assert.equal(shapeReleaseAnswer(answerRaw({ changed: null })).changed, null)
  assert.equal(shapeReleaseAnswer(answerRaw({ changed: false })).changed, false)
  assert.equal(shapeReleaseAnswer(answerRaw({ changed: 'yes' })).changed, null)
})

test('release steps accept only the five fixed words and malformed steps become null', () => {
  const shaped = shapeReleaseAnswer(answerRaw())
  for (const word of RELEASE_STEP_WORDS) {
    const answer = shapeReleaseAnswer(
      answerRaw({ steps: { state: word, planApproval: word, agentReady: word } }),
    )
    assert.deepEqual(answer.steps, { state: word, planApproval: word, agentReady: word })
  }
  assert.deepEqual(shaped.steps, { state: 'done', planApproval: 'done', agentReady: 'done' })
  const bad = shapeReleaseAnswer(
    answerRaw({ steps: { state: 'finished', planApproval: '/Users/private', agentReady: 4 } }),
  )
  assert.deepEqual(bad.steps, { state: null, planApproval: null, agentReady: null })
  const missing = shapeReleaseAnswer(answerRaw({ steps: null }))
  assert.deepEqual(missing.steps, { state: null, planApproval: null, agentReady: null })
})

test('remaining excluded labels cap at 20, shorten text, and never include a bad value', () => {
  const labels = Array.from({ length: 22 }, (_, index) => 'label-' + index)
  const shaped = shapeReleaseAnswer(answerRaw({ remainingExcludedLabels: labels }))
  assert.equal(shaped.remainingExcludedLabels.length, 20)
  assert.equal(shaped.remainingExcludedLabelsOmitted, 2)
  assert.equal(shaped.remainingExcludedLabels[0], 'label-0')
  const shortened = shapeReleaseAnswer(
    answerRaw({ remainingExcludedLabels: ['L'.repeat(150)] }),
  )
  assert.equal(shortened.remainingExcludedLabels[0].length, 100)
  assert.equal(shortened.remainingExcludedLabelsOmitted, 0)
  assert.equal(
    shapeReleaseAnswer(answerRaw({ remainingExcludedLabels: ['/Users/private'] })),
    null,
  )
})
