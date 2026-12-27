import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { shapeRemote, shapeReview, shapeSources } from '../worker/review-shape.mjs'

const sampleRemote = JSON.parse(
  readFileSync(new URL('./fixtures/ticket-detail-remote-sample.json', import.meta.url), 'utf8'),
)
const sampleDetail = JSON.parse(
  readFileSync(new URL('./fixtures/ticket-detail-sample.json', import.meta.url), 'utf8'),
)

function collectKeys(value, keys = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys)
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      keys.add(key)
      collectKeys(child, keys)
    }
  }
  return keys
}

function round(overrides = {}) {
  return {
    round: 1,
    verdict: 'approved',
    head: 'abc1234',
    at: '2026-01-15T09:45:00Z',
    count: 2,
    blocking: 1,
    new: 2,
    repeated: 0,
    ...overrides,
  }
}

function finding(overrides = {}) {
  return {
    id: 'F1',
    blocking: true,
    status: 'open',
    text: 'An invented finding',
    answer: null,
    note: null,
    firstRound: 1,
    lastRound: 1,
    ...overrides,
  }
}

function thread(overrides = {}) {
  return {
    author: 'reviewer',
    authorIsBot: false,
    path: 'bin/example.sh',
    line: 12,
    body: 'An invented comment',
    replyCount: 0,
    repliesOk: true,
    ...overrides,
  }
}

function check(overrides = {}) {
  return { name: 'build', state: 'pass', at: '2026-01-15T09:30:00Z', ...overrides }
}

test('shapeReview and shapeRemote shape the invented remote sample', () => {
  const review = shapeReview(sampleRemote)
  assert.equal(review.pr, 42)
  assert.equal(review.stopped, false)
  assert.equal(review.rounds.length, 2)
  assert.equal(review.rounds[1].verdict, 'approved')
  assert.equal(review.rounds[1].head, '0123456789abcdef0123456789abcdef01234567')
  assert.equal(review.roundsOmitted, 0)
  assert.equal(review.findings.length, 2)
  assert.equal(review.findings[0].status, 'open')
  assert.equal(review.findings[0].id, 'F1')
  assert.equal(review.findings[1].status, 'closed')
  assert.equal(review.findings[1].answer, 'fixed - added an empty cart test')
  assert.equal(review.findingsOmitted, 0)

  const remote = shapeRemote(sampleRemote)
  assert.deepEqual(remote.pullRequest, {
    number: 42,
    state: 'open',
    headSha: '0123456789abcdef0123456789abcdef01234567',
    headShaShort: '0123456789ab',
  })
  assert.deepEqual(remote.diff, { files: 3, additions: 42, deletions: 7 })
  assert.equal(remote.checks.length, 2)
  assert.equal(remote.checksOmitted, 0)
  assert.equal(remote.checksSummary, 'passing')
  assert.equal(remote.threads.length, 1)
  assert.equal(remote.threads[0].author, 'reviewer')
  assert.equal(remote.threads[0].bodyShortened, false)
  assert.equal(remote.threadsOmitted, 0)
  assert.equal(remote.unresolvedThreads, 1)
  assert.deepEqual(remote.approval, {
    ready: false,
    reason: 'review threads are unresolved',
    headMatches: true,
  })

  const keys = collectKeys(remote)
  for (const forbidden of ['url', 'id', 'approvalLabel']) {
    assert.equal(keys.has(forbidden), false, `remote leaked ${forbidden}`)
  }
  const reviewKeys = collectKeys(review)
  assert.equal(reviewKeys.has('url'), false)
  assert.equal(reviewKeys.has('whyMissed'), false)
})

test('review and remote raw objects are accepted directly as well as inside a detail wrapper', () => {
  const directReview = shapeReview({ pr: 7, stopped: true, rounds: [], findings: [] })
  assert.equal(directReview.pr, 7)
  assert.equal(directReview.stopped, true)
  assert.deepEqual(directReview.rounds, [])
  assert.deepEqual(directReview.findings, [])
  const directRemote = shapeRemote({ pullRequest: null, diff: null, checks: null, threads: null })
  assert.equal(directRemote.pullRequest, null)
  assert.equal(directRemote.checks, null)
  assert.equal(directRemote.threads, null)
  assert.equal(directRemote.checksOmitted, null)
  assert.equal(directRemote.threadsOmitted, null)
  assert.equal(shapeReview({ review: null }), null)
  assert.equal(shapeReview(sampleDetail).findings[0].id, 'F2')
})

test('non-object review and remote become null and unreadable remote parts stay null', () => {
  for (const value of [null, undefined, [], 'text', 42, true]) {
    assert.equal(shapeReview(value), null)
    assert.equal(shapeRemote(value), null)
  }
  const remote = shapeRemote({
    pullRequest: 'bad',
    diff: [],
    checks: 'bad',
    checksOmitted: 4,
    checksSummary: 'bad',
    threads: 'bad',
    threadsOmitted: 4,
    unresolvedThreads: 'many',
  })
  assert.equal(remote.pullRequest, null)
  assert.equal(remote.diff, null)
  assert.equal(remote.checks, null)
  assert.equal(remote.checksOmitted, null)
  assert.equal(remote.checksSummary, null)
  assert.equal(remote.threads, null)
  assert.equal(remote.threadsOmitted, null)
  assert.equal(remote.unresolvedThreads, null)
})

test('review limits cut lists and text, count what was left out and mark shortened text', () => {
  const rounds = Array.from({ length: 55 }, (_, index) => round({ round: index + 1 }))
  const findings = []
  for (let index = 0; index < 45; index += 1) {
    findings.push(finding({ id: `C${index}`, status: 'closed', text: `closed ${index}` }))
  }
  for (let index = 0; index < 75; index += 1) {
    findings.push(finding({ id: `O${index}`, status: 'open', text: `open ${index}` }))
  }
  const shaped = shapeReview({
    pr: 9,
    stopped: true,
    rounds,
    roundsOmitted: 3,
    findings,
    findingsOmitted: 4,
  })
  assert.equal(shaped.rounds.length, 50)
  assert.equal(shaped.roundsOmitted, 8)
  assert.equal(shaped.findings.length, 100)
  assert.equal(shaped.findingsOmitted, 24)
  assert.equal(shaped.findings[0].id, 'O0')
  assert.equal(shaped.findings[74].id, 'O74')
  assert.equal(shaped.findings[75].id, 'C0')
  assert.equal(shaped.findings[99].id, 'C24')
  assert.equal(shaped.stopped, true)

  const longText = 'a'.repeat(2001)
  const exactText = 'b'.repeat(2000)
  const textFinding = shapeReview({
    findings: [
      finding({
        text: longText,
        answer: longText,
        note: longText,
      }),
      finding({
        id: 'F2',
        status: 'closed',
        text: exactText,
        answer: exactText,
        note: exactText,
      }),
    ],
  })
  assert.equal(textFinding.findings[0].text.length, 2000)
  assert.equal(textFinding.findings[0].textShortened, true)
  assert.equal(textFinding.findings[0].answer.length, 2000)
  assert.equal(textFinding.findings[0].answerShortened, true)
  assert.equal(textFinding.findings[0].note.length, 2000)
  assert.equal(textFinding.findings[0].noteShortened, true)
  assert.equal(textFinding.findings[1].text.length, 2000)
  assert.equal(textFinding.findings[1].textShortened, false)
  assert.equal(textFinding.findings[1].answerShortened, false)
  assert.equal(textFinding.findings[1].noteShortened, false)
})

test('more than 50 rounds keeps the newest 50 in stored order and counts the dropped oldest', () => {
  const rounds = Array.from({ length: 51 }, (_, index) =>
    round({
      round: index + 1,
      verdict: index === 50 ? 'changes-requested' : 'approved',
      head: (index === 50 ? 'b' : 'a').repeat(40),
    }),
  )
  const shaped = shapeReview({ rounds, roundsOmitted: 2 })
  assert.equal(shaped.rounds.length, 50)
  assert.equal(shaped.rounds[0].round, 2)
  assert.equal(shaped.rounds[49].round, 51)
  assert.equal(shaped.rounds[49].verdict, 'changes-requested')
  assert.equal(shaped.rounds[49].head, 'b'.repeat(40))
  assert.equal(shaped.roundsOmitted, 3)
})

test('factory shortened flags are kept when the text is already cut to the limit', () => {
  const findingText = 'f'.repeat(2000)
  const review = shapeReview({
    findings: [
      finding({
        text: findingText,
        textShortened: true,
        answer: findingText,
        answerShortened: true,
        note: findingText,
        noteShortened: true,
      }),
      finding({
        id: 'F2',
        status: 'closed',
        text: findingText,
        textShortened: false,
        answer: findingText,
        answerShortened: false,
        note: findingText,
        noteShortened: false,
      }),
    ],
  })
  const flagged = review.findings[0]
  assert.equal(flagged.text.length, 2000)
  assert.equal(flagged.textShortened, true)
  assert.equal(flagged.answer.length, 2000)
  assert.equal(flagged.answerShortened, true)
  assert.equal(flagged.note.length, 2000)
  assert.equal(flagged.noteShortened, true)
  const unflagged = review.findings[1]
  assert.equal(unflagged.textShortened, false)
  assert.equal(unflagged.answerShortened, false)
  assert.equal(unflagged.noteShortened, false)

  const threadBody = 'b'.repeat(1000)
  const remote = shapeRemote({
    threads: [
      thread({ body: threadBody, bodyShortened: true }),
      thread({ body: threadBody, bodyShortened: false }),
    ],
  })
  assert.equal(remote.threads[0].body.length, 1000)
  assert.equal(remote.threads[0].bodyShortened, true)
  assert.equal(remote.threads[1].bodyShortened, false)

  const locallyCut = shapeReview({
    findings: [finding({ text: 'x'.repeat(2001), textShortened: false })],
  })
  assert.equal(locallyCut.findings[0].textShortened, true)
})

test('a list holding a non-object entry is unreadable for threads, checks, rounds and findings', () => {
  for (const badThreads of [['junk'], [null], [thread(), 'junk'], [thread(), null]]) {
    const remote = shapeRemote({ threads: badThreads, threadsOmitted: 0 })
    assert.equal(remote.threads, null, `threads ${JSON.stringify(badThreads)}`)
    assert.equal(remote.threadsOmitted, null)
  }
  for (const badChecks of [['junk'], [null], [check(), 'junk'], [check(), 3]]) {
    const remote = shapeRemote({ checks: badChecks, checksOmitted: 0 })
    assert.equal(remote.checks, null, `checks ${JSON.stringify(badChecks)}`)
    assert.equal(remote.checksOmitted, null)
  }
  for (const badRounds of [['junk'], [round(), 'junk'], [null]]) {
    const review = shapeReview({ rounds: badRounds, roundsOmitted: 0 })
    assert.equal(review.rounds, null, `rounds ${JSON.stringify(badRounds)}`)
    assert.equal(review.roundsOmitted, null)
  }
  for (const badFindings of [['junk'], [finding(), 'junk'], [null]]) {
    const review = shapeReview({ findings: badFindings, findingsOmitted: 0 })
    assert.equal(review.findings, null, `findings ${JSON.stringify(badFindings)}`)
    assert.equal(review.findingsOmitted, null)
  }
  const emptyReview = shapeReview({ rounds: [], findings: [] })
  assert.deepEqual(emptyReview.rounds, [])
  assert.deepEqual(emptyReview.findings, [])
  const emptyRemote = shapeRemote({ checks: [], threads: [] })
  assert.deepEqual(emptyRemote.checks, [])
  assert.deepEqual(emptyRemote.threads, [])
})

test('findings are stably partitioned with open first and the cut happens after the partition', () => {
  const findings = [
    finding({ id: 'C1', status: 'closed' }),
    finding({ id: 'O1', status: 'open' }),
    finding({ id: 'C2', status: 'closed' }),
    finding({ id: 'X1', status: 'other' }),
    finding({ id: 'O2', status: 'open' }),
  ]
  const shaped = shapeReview({ findings })
  assert.deepEqual(
    shaped.findings.map((item) => item.id),
    ['O1', 'O2', 'C1', 'C2', 'X1'],
  )
  assert.equal(shaped.findings[3].status, 'closed')
  assert.equal(shaped.findings[4].status, null)
})

test('remote limits cut checks and threads and count what was left out', () => {
  const checks = Array.from({ length: 55 }, (_, index) =>
    check({ name: `check-${index}`, state: 'pass' }),
  )
  const threads = Array.from({ length: 55 }, (_, index) =>
    thread({ author: `author-${index}` }),
  )
  const remote = shapeRemote({
    checks,
    checksOmitted: 2,
    threads,
    threadsOmitted: 1,
    unresolvedThreads: 99,
  })
  assert.equal(remote.checks.length, 50)
  assert.equal(remote.checksOmitted, 7)
  assert.equal(remote.checks[49].name, 'check-49')
  assert.equal(remote.threads.length, 50)
  assert.equal(remote.threadsOmitted, 6)
  assert.equal(remote.threads[49].author, 'author-49')
  assert.equal(remote.unresolvedThreads, 99)
})

test('text limits apply to checks, authors, paths and thread bodies with shortened flags', () => {
  const remote = shapeRemote({
    checks: [check({ name: 'n'.repeat(201) })],
    threads: [
      thread({
        author: 'a'.repeat(65),
        path: 'p'.repeat(301),
        body: 'b'.repeat(1001),
      }),
    ],
  })
  assert.equal(remote.checks[0].name.length, 200)
  assert.equal(remote.threads[0].author.length, 64)
  assert.equal(remote.threads[0].path.length, 300)
  assert.equal(remote.threads[0].body.length, 1000)
  assert.equal(remote.threads[0].bodyShortened, true)

  const exact = shapeRemote({
    checks: [check({ name: 'n'.repeat(200) })],
    threads: [thread({ author: 'a'.repeat(64), path: 'p'.repeat(300), body: 'b'.repeat(1000) })],
  })
  assert.equal(exact.checks[0].name.length, 200)
  assert.equal(exact.threads[0].author.length, 64)
  assert.equal(exact.threads[0].path.length, 300)
  assert.equal(exact.threads[0].body.length, 1000)
  assert.equal(exact.threads[0].bodyShortened, false)
})

test('head values must be 7 to 64 hex characters, are lowercased and headShaShort is recomputed', () => {
  for (const [input, expected] of [
    ['ABC1234', 'abc1234'],
    ['ABCDEF0123456789ABCDEF0123456789ABCDEF01', 'abcdef0123456789abcdef0123456789abcdef01'],
  ]) {
    const review = shapeReview({ rounds: [round({ head: input })] })
    assert.equal(review.rounds[0].head, expected)
    const remote = shapeRemote({
      pullRequest: { number: 1, state: 'open', headSha: input, headShaShort: 'deadbeefdead' },
    })
    assert.equal(remote.pullRequest.headSha, expected)
    assert.equal(remote.pullRequest.headShaShort, expected.slice(0, 12))
  }
  for (const bad of [
    'abc123',
    'g123456',
    'a'.repeat(65),
    'abc 1234',
    '/Users/example/secret',
    'ABC1234\n',
    42,
    null,
  ]) {
    const review = shapeReview({ rounds: [round({ head: bad })] })
    assert.equal(review.rounds[0].head, null, `bad head ${String(bad)}`)
    const remote = shapeRemote({
      pullRequest: { number: 1, state: 'open', headSha: bad, headShaShort: 'abc1234' },
    })
    assert.equal(remote.pullRequest.headSha, null)
    assert.equal(remote.pullRequest.headShaShort, null)
  }
})

test('hostile strings, bad enums and non integers become null, false, zero or cleaned text', () => {
  const hostile = shapeReview({
    pr: -1,
    stopped: 'yes',
    rounds: [
      round({
        round: -2,
        verdict: 'maybe',
        at: 'not a time',
        count: 1.5,
        blocking: 'one',
        new: null,
        repeated: -1,
      }),
    ],
    findings: [
      finding({
        blocking: 'yes',
        status: 'maybe',
        text: 'Path at /Users/example/secret',
        answer: 'https://example.invalid/fix',
        note: '~/secret/file',
        firstRound: 'one',
        lastRound: 1.5,
        whyMissed: 'invented why missed',
        url: 'https://example.invalid/finding',
      }),
      finding({
        id: '<b onclick=alert(1)>bold',
        status: 'closed',
        text: 'Tab\tand\nnewline\u0000removed',
      }),
    ],
  })
  assert.equal(hostile.pr, null)
  assert.equal(hostile.stopped, false)
  assert.equal(hostile.rounds[0].round, null)
  assert.equal(hostile.rounds[0].verdict, null)
  assert.equal(hostile.rounds[0].at, null)
  assert.equal(hostile.rounds[0].count, null)
  assert.equal(hostile.rounds[0].blocking, null)
  assert.equal(hostile.rounds[0].new, null)
  assert.equal(hostile.rounds[0].repeated, null)
  assert.equal(hostile.findings[0].blocking, null)
  assert.equal(hostile.findings[0].status, null)
  assert.equal(hostile.findings[0].text, null)
  assert.equal(hostile.findings[0].textShortened, false)
  assert.equal(hostile.findings[0].answer, null)
  assert.equal(hostile.findings[0].note, null)
  assert.equal(hostile.findings[0].firstRound, null)
  assert.equal(hostile.findings[0].lastRound, null)
  assert.equal(hostile.findings[1].text, 'Tab and newlineremoved')
  assert.equal(hostile.findings[1].textShortened, false)
  assert.equal(JSON.stringify(hostile).includes('/Users/'), false)
  assert.equal(JSON.stringify(hostile).includes('https://'), false)
  assert.equal(JSON.stringify(hostile).includes('whyMissed'), false)

  const hostileRemote = shapeRemote({
    pullRequest: { number: '42', state: 'maybe', headSha: 'abc1234' },
    diff: { files: '3', additions: -1, deletions: 1.5 },
    checks: [
      check({ name: '<b>bold</b>', state: 'maybe', at: 'bad time' }),
      check({ name: 'ok-name', state: 'other' }),
    ],
    checksSummary: 'almost',
    threads: [
      thread({
        author: '~/author',
        authorIsBot: 'yes',
        path: '/Users/example/secret',
        line: 'twelve',
        body: '<script>alert(1)</script>',
        replyCount: 'two',
        repliesOk: 'yes',
        id: 'PRRT_secret',
        url: 'https://example.invalid/comment',
      }),
      thread({
        author: 'bot',
        authorIsBot: true,
        path: 'bin/example.sh',
        body: 'ok body',
        replyCount: 2,
        repliesOk: false,
      }),
    ],
    unresolvedThreads: 'two',
    approvalLabel: true,
    approval: { ready: true, reason: 'invented approval reason' },
  })
  assert.deepEqual(hostileRemote.pullRequest, {
    number: null,
    state: null,
    headSha: 'abc1234',
    headShaShort: 'abc1234',
  })
  assert.deepEqual(hostileRemote.diff, { files: null, additions: null, deletions: null })
  assert.equal(hostileRemote.checks[0].name, '<b>bold</b>')
  assert.equal(hostileRemote.checks[0].state, null)
  assert.equal(hostileRemote.checks[0].at, null)
  assert.equal(hostileRemote.checks[1].state, 'other')
  assert.equal(hostileRemote.checksSummary, null)
  assert.equal(hostileRemote.threads[0].author, null)
  assert.equal(hostileRemote.threads[0].authorIsBot, false)
  assert.equal(hostileRemote.threads[0].path, null)
  assert.equal(hostileRemote.threads[0].line, null)
  assert.equal(hostileRemote.threads[0].body, '<script>alert(1)</script>')
  assert.equal(hostileRemote.threads[0].bodyShortened, false)
  assert.equal(hostileRemote.threads[0].replyCount, 0)
  assert.equal(hostileRemote.threads[0].repliesOk, false)
  assert.equal(hostileRemote.threads[1].authorIsBot, true)
  assert.equal(hostileRemote.threads[1].path, 'bin/example.sh')
  assert.equal(hostileRemote.threads[1].replyCount, 2)
  assert.equal(hostileRemote.threads[1].repliesOk, false)
  assert.equal(hostileRemote.unresolvedThreads, null)
  assert.deepEqual(hostileRemote.approval, {
    ready: true,
    reason: null,
    headMatches: null,
  })
  const keys = collectKeys(hostileRemote)
  for (const forbidden of ['url', 'id', 'approvalLabel', 'stage']) {
    assert.equal(keys.has(forbidden), false, `leaked ${forbidden}`)
  }
  const serialized = JSON.stringify(hostileRemote)
  assert.equal(serialized.includes('https://'), false)
  assert.equal(serialized.includes('PRRT_secret'), false)
  assert.equal(serialized.includes('invented approval reason'), false)
})

test('approval keeps only ready, reason and headMatches from the fixed reason list', () => {
  const reasons = [
    'no pull request on the claim',
    'the claim is not waiting for approval',
    'the code review is not recorded as approved',
    'the approval baseline is missing',
    'the pull request is merged',
    'the pull request is closed',
    'the pull request is a draft',
    'the head moved after the approval baseline',
    'the pull request has merge conflicts',
    'changes were requested on the pull request',
    'the repository check configuration is missing or invalid',
    'checks are failing',
    'checks have not finished',
    'no checks have reported',
    'review threads are unresolved',
    'already approved',
    'the forge read could not be completed',
    'the pull request merge state is unknown',
  ]
  for (const reason of reasons) {
    const shaped = shapeRemote({
      approval: { ready: false, reason, headMatches: true, stage: 'awaiting-approval' },
    })
    assert.deepEqual(shaped.approval, { ready: false, reason, headMatches: true })
  }
  assert.deepEqual(shapeRemote({ approval: null }).approval, {
    ready: null,
    reason: null,
    headMatches: null,
  })
  assert.deepEqual(shapeRemote({}).approval, {
    ready: null,
    reason: null,
    headMatches: null,
  })
  assert.deepEqual(
    shapeRemote({
      approval: {
        ready: 'true',
        reason: 'the head moved after the approval baseline and ignored this',
        headMatches: 1,
      },
    }).approval,
    { ready: null, reason: null, headMatches: null },
  )
})

test('sources keep at most four allow-listed rows and drop readAt and message', () => {
  const shaped = shapeSources(sampleDetail)
  assert.deepEqual(shaped, [
    { name: 'factory-files', state: 'ok' },
    { name: 'factory-log', state: 'failed' },
    { name: 'orca', state: 'not-requested' },
    { name: 'forge', state: 'failed' },
  ])
  const direct = shapeSources([
    { name: 'factory-files', state: 'ok', readAt: '2026-01-15T10:00:00Z', message: '/Users/x' },
    { name: 'bad-name', state: 'ok' },
    { name: 'orca', state: 'maybe' },
    { name: 'forge', state: 'failed' },
    { name: 'factory-log', state: 'ok' },
  ])
  assert.equal(direct.length, 3)
  assert.deepEqual(direct[0], { name: 'factory-files', state: 'ok' })
  assert.deepEqual(direct[1], { name: 'orca', state: null })
  assert.equal(Object.keys(direct[0]).sort().join(','), 'name,state')
  assert.equal(shapeSources(null), null)
  assert.equal(shapeSources({ sources: 'bad' }), null)
  const keys = collectKeys(shaped)
  assert.equal(keys.has('readAt'), false)
  assert.equal(keys.has('message'), false)
})


const reviewProseExamples = [
  'test / unit (pull_request)',
  'Dockerfile: pin the base image',
  'Regex \\d+ misses negative numbers',
  '/api/users returns 500 on an empty id',
  'The save / delete paths are not tested',
]

test('review prose that looks like a path survives as finding text, answer, note, thread body and check name', () => {
  for (const example of reviewProseExamples) {
    const review = shapeReview({
      findings: [finding({ text: example, answer: example, note: example })],
    })
    const keptFinding = review.findings[0]
    assert.equal(keptFinding.text, example)
    assert.equal(keptFinding.textShortened, false)
    assert.equal(keptFinding.answer, example)
    assert.equal(keptFinding.answerShortened, false)
    assert.equal(keptFinding.note, example)
    assert.equal(keptFinding.noteShortened, false)

    const remote = shapeRemote({
      checks: [check({ name: example })],
      threads: [thread({ body: example })],
    })
    assert.equal(remote.checks[0].name, example)
    assert.equal(remote.threads[0].body, example)
    assert.equal(remote.threads[0].bodyShortened, false)
  }
})

test('real local paths, URLs with a scheme and Windows paths stay null in every review prose field', () => {
  const review = shapeReview({
    findings: [
      finding({
        text: 'Path at /Users/example/secret',
        answer: 'https://example.invalid/fix',
        note: '~/secret/file',
      }),
      finding({
        id: 'F2',
        status: 'closed',
        text: '/home/dev/x',
        answer: 'file:/etc/passwd',
        note: '/private/tmp/x',
      }),
      finding({
        id: 'F3',
        status: 'closed',
        text: '/var/folders/x',
        answer: '/tmp/out.log',
        note: 'C:\\Users\\x',
      }),
      finding({
        id: 'F4',
        status: 'closed',
        text: '\\\\server\\share\\x',
        answer: 'file:///etc/passwd',
        note: 'see http://example.invalid/x',
      }),
    ],
  })
  for (const dropped of review.findings) {
    assert.equal(dropped.text, null)
    assert.equal(dropped.textShortened, false)
    assert.equal(dropped.answer, null)
    assert.equal(dropped.answerShortened, false)
    assert.equal(dropped.note, null)
    assert.equal(dropped.noteShortened, false)
  }

  const remote = shapeRemote({
    checks: [
      check({ name: '/Users/runner/work/x' }),
      check({ name: 'C:\\Users\\x' }),
      check({ name: 'https://example.invalid/check' }),
    ],
    threads: [
      thread({ body: 'file:///etc/passwd' }),
      thread({ body: '~/secret/file' }),
      thread({ body: '\\\\server\\share\\x' }),
    ],
  })
  for (const badCheck of remote.checks) {
    assert.equal(badCheck.name, null)
  }
  for (const badThread of remote.threads) {
    assert.equal(badThread.body, null)
    assert.equal(badThread.bodyShortened, false)
  }
})

test('review prose drops flag, diff marker, extra root, forward-slash drive and JSON escaped paths', () => {
  const blocked = [
    'clang -I/Users/alex/include',
    'cc -L/home/dev/lib',
    '+/Users/alex/secret.txt',
    '-/var/log/app.log',
    '/Volumes/Work/client/key.pem',
    '/root/.ssh/id_rsa',
    'D:/work/secret.txt',
    'clang -IC:\\work\\private\\include fails',
    '\\/Users\\/alex',
    '//Users/alex/secret.txt',
    '++/Users/alex/secret.txt',
    '--/Users/alex/secret.txt',
    '_/Users/alex/secret.txt_',
    '/users/alex/secret.txt',
    'see \\\\nas01\\work$',
    'read \\\\nas01\\.private\\key.txt',
  ]
  for (const value of blocked) {
    const review = shapeReview({
      findings: [finding({ text: value, answer: value, note: value })],
    })
    assert.equal(review.findings[0].text, null, `expected finding text drop for ${JSON.stringify(value)}`)
    assert.equal(review.findings[0].answer, null, `expected answer drop for ${JSON.stringify(value)}`)
    assert.equal(review.findings[0].note, null, `expected note drop for ${JSON.stringify(value)}`)

    const remote = shapeRemote({
      checks: [check({ name: value })],
      threads: [thread({ body: value })],
    })
    assert.equal(remote.checks[0].name, null, `expected check drop for ${JSON.stringify(value)}`)
    assert.equal(remote.threads[0].body, null, `expected body drop for ${JSON.stringify(value)}`)
  }
})

test('review prose keeps a route and Regex prose while still dropping a real drive path', () => {
  for (const value of [
    '/api/users returns 500 on an empty id',
    'Regex:\\d+ is wrong',
    'Regex \\d+ misses negative numbers',
    'Dockerfile: pin the base image',
    'Do not write "\\\\d+" here',
  ]) {
    const review = shapeReview({
      findings: [finding({ text: value, answer: value, note: value })],
    })
    assert.equal(review.findings[0].text, value)
    assert.equal(review.findings[0].answer, value)
    assert.equal(review.findings[0].note, value)
    const remote = shapeRemote({
      checks: [check({ name: value })],
      threads: [thread({ body: value })],
    })
    assert.equal(remote.checks[0].name, value)
    assert.equal(remote.threads[0].body, value)
  }
  const drive = shapeReview({
    findings: [finding({ text: 'C:\\work', answer: 'D:\\work', note: 'C:\\work\\secret.txt' })],
  })
  assert.equal(drive.findings[0].text, null)
  assert.equal(drive.findings[0].answer, null)
  assert.equal(drive.findings[0].note, null)
})

test('thread author, thread path and finding id keep the stricter text helper rule', () => {
  const review = shapeReview({
    findings: [finding({ id: '~/finding', text: 'ok text' })],
  })
  assert.equal(review.findings[0].id, null)
  assert.equal(review.findings[0].text, 'ok text')

  const remote = shapeRemote({
    threads: [
      thread({ author: '~/author', path: 'bin/example.sh', body: 'ok body' }),
      thread({ author: 'reviewer', path: '/Users/example/secret', body: 'ok body' }),
    ],
  })
  assert.equal(remote.threads[0].author, null)
  assert.equal(remote.threads[0].path, 'bin/example.sh')
  assert.equal(remote.threads[1].author, 'reviewer')
  assert.equal(remote.threads[1].path, null)
})
