import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { reviewText, shapeStatus, text } from '../worker/shape.mjs'
import { shapeReview } from '../worker/review-shape.mjs'

const sample = JSON.parse(
  readFileSync(new URL('./fixtures/status-sample.json', import.meta.url), 'utf8'),
)

const expected = {
  schemaVersion: 1,
  generatedAt: '2026-01-15T10:00:00Z',
  features: ['ticket-detail', 'merge-line', 'questions', 'owner-approve'],
  actions: { approve: true },
  mergeLine: [
    {
      place: 1,
      status: 'merging',
      issue: 'ZZ-102',
      repository: 'example-site',
      pr: 43,
      waitingSince: '2026-01-15T08:00:00Z',
    },
    {
      place: 2,
      status: 'waiting',
      issue: 'ZZ-101',
      repository: 'example-app',
      pr: 42,
      waitingSince: '2026-01-15T09:30:00Z',
    },
  ],
  questions: [
    {
      botId: 'factory-lead',
      number: 201,
      title: null,
      text: 'Should the welcome banner stay?',
      askCount: 2,
      issue: 'ZZ-101',
      since: '2026-01-15T09:50:00Z',
    },
    {
      botId: 'factory-lead',
      number: 202,
      title: 'Open title',
      text: null,
      askCount: 1,
      issue: null,
      since: null,
    },
  ],
  shipped: null,
  factory: {
    enabled: true,
    templateCommit: 'abcdef012345',
    intakePauseSupported: false,
    intakePause: null,
  },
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
      name: 'Example App',
      slug: 'example-app',
      forge: 'github',
      url: 'https://github.com/example-org/example-app',
      mergeMode: 'onApproval',
    },
    {
      name: 'Example Site',
      slug: 'example-site',
      forge: 'gitlab',
      url: 'https://gitlab.com/example-org/example-site',
      mergeMode: 'auto',
    },
    {
      name: 'Example Never',
      slug: 'example-never',
      forge: 'github',
      url: 'https://github.com/example-org/example-never',
      mergeMode: 'never',
    },
    { name: 'Hostile HTTP', slug: 'bad-http', forge: 'github', url: null, mergeMode: 'never' },
    { name: 'Hostile Script', slug: 'bad-script', forge: 'github', url: null, mergeMode: 'never' },
    { name: 'Hostile Host', slug: 'bad-host', forge: 'github', url: null, mergeMode: 'never' },
    { name: 'Hostile Path', slug: 'bad-path', forge: 'github', url: null, mergeMode: 'never' },
  ],
  claims: [
    {
      issue: 'ZZ-101',
      title: 'Add a friendly welcome banner',
      issueUrl: 'https://linear.app/example/issue/ZZ-101',
      kind: 'impl',
      repository: 'example-app',
      stage: 'dev',
      status: 'working',
      statusReason: 'developer is running',
      needsOwner: false,
      ownerAction: null,
      attempts: 1,
      skipped: [
        'review',
        's01',
        's02',
        's03',
        's04',
        's05',
        's06',
        's07',
        's08',
        's09',
        's10',
        's11',
        's12',
        's13',
        's14',
        's15',
        's16',
        's17',
        's18',
      ],
      startedAt: '2026-01-15T09:00:00Z',
      stageStartedAt: '2026-01-15T09:30:00Z',
      lastProgressAt: '2026-01-15T09:55:00Z',
      waitingSince: null,
      timeoutAt: '2026-01-15T13:30:00Z',
      blockedBy: { pr: null, issue: 'ZZ-100' },
      review: { route: 'bot', verdict: 'approved', approved: true, waitUntil: null },
      pr: {
        number: 42,
        url: 'https://github.com/example-org/example-app/pull/42',
        state: 'open',
        checks: 'passing',
        additions: null,
        deletions: null,
      },
      worker: { role: 'developer', live: true, model: 'example-provider/example-model' },
      workspace: { name: 'zz-101-welcome-banner', branch: 'factory/ZZ-101' },
    },
    {
      issue: 'ZZ-102',
      title: null,
      issueUrl: null,
      kind: 'idea',
      repository: 'example-site',
      stage: 'awaiting-approval',
      status: 'needs-you-approve-merge',
      statusReason: 'stage is awaiting-approval',
      needsOwner: true,
      ownerAction: 'review and approve the pull request',
      attempts: 2,
      skipped: [],
      startedAt: '2026-01-14T09:00:00Z',
      stageStartedAt: '2026-01-15T08:00:00Z',
      lastProgressAt: '2026-01-15T08:30:00Z',
      waitingSince: '2026-01-15T08:00:00Z',
      timeoutAt: null,
      blockedBy: { pr: 41, issue: null },
      review: {
        route: 'worker-fallback',
        verdict: 'changes-requested',
        approved: false,
        waitUntil: '2026-01-15T10:05:00Z',
      },
      pr: { number: 43, url: null, state: null, checks: null, additions: null, deletions: null },
      worker: { role: null, live: false, model: null },
      workspace: { name: 'zz-102-footer-link', branch: null },
    },
    {
      issue: 'ZZ-103',
      title: 'Unknown stage claim',
      issueUrl: null,
      kind: 'impl',
      repository: 'example-app',
      stage: null,
      status: null,
      statusReason: null,
      needsOwner: null,
      ownerAction: null,
      attempts: null,
      skipped: [],
      startedAt: null,
      stageStartedAt: null,
      lastProgressAt: null,
      waitingSince: null,
      timeoutAt: null,
      blockedBy: { pr: null, issue: null },
      review: { route: null, verdict: null, approved: null, waitUntil: null },
      pr: { number: null, url: null, state: null, checks: null, additions: null, deletions: null },
      worker: { role: null, live: null, model: null },
      workspace: { name: 'zz-103-unknown', branch: 'factory/ZZ-103' },
    },
  ],
  ownerQueue: [
    {
      type: 'approve-merge',
      issue: 'ZZ-102',
      title: 'Fix the footer link',
      since: '2026-01-15T08:00:00Z',
      url: 'https://linear.app/example/issue/ZZ-102',
    },
    {
      type: 'decision',
      issue: 'ZZ-101',
      title: null,
      since: '2026-01-15T09:45:00Z',
      url: null,
    },
  ],
  sweeps: [
    { name: 'intake-sweep', enabled: true, lastRunAt: '2026-01-15T09:59:00Z', lastStatus: 'ok' },
    { name: 'health-sweep', enabled: true, lastRunAt: '2026-01-15T09:58:00Z', lastStatus: 'failed' },
    { name: 'idea-sweep', enabled: false, lastRunAt: null, lastStatus: null },
    { name: 'approval-sweep', enabled: true, lastRunAt: '2026-01-15T09:57:00Z', lastStatus: 'running' },
    {
      name: 'score-summary-sweep',
      enabled: true,
      lastRunAt: '2026-01-15T09:50:00Z',
      lastStatus: 'skipped',
    },
  ],
  recent: [
    { time: '2026-01-15T09:30:00Z', issue: 'ZZ-101', type: 'worker_start', stage: 'dev' },
    { time: '2026-01-15T08:10:00Z', issue: 'ZZ-102', type: 'merged', stage: 'merging' },
    { time: '2026-01-15T08:05:00Z', issue: 'ZZ-103', type: null, stage: 'dev' },
  ],
  sources: [
    { name: 'factory-files', state: 'ok', readAt: '2026-01-15T10:00:00Z', message: null },
    { name: 'orca', state: 'ok', readAt: '2026-01-15T10:00:00Z', message: null },
    { name: 'linear', state: 'not-requested', readAt: null, message: 'remote not requested' },
    { name: 'forge', state: 'failed', readAt: '2026-01-15T09:59:00Z', message: null },
  ],
}

test('sample payload shapes into exactly the allow-listed keys', () => {
  assert.deepEqual(shapeStatus(sample), expected)
})

test('unknown top-level and nested fields are absent', () => {
  const shaped = shapeStatus(sample)
  const keys = new Set()
  const collect = (value) => {
    if (Array.isArray(value)) {
      value.forEach(collect)
    } else if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        keys.add(key)
        collect(child)
      }
    }
  }
  collect(shaped)
  for (const forbidden of [
    'prompt',
    'agentMessage',
    'toolInput',
    'token',
    'rawLog',
    'mergeLog',
    'terminal',
    'unknownTopLevel',
    'unknownLimit',
    'unknownReview',
    'extra',
    'path',
  ]) {
    assert.equal(keys.has(forbidden), false, `leaked key ${forbidden}`)
  }
  const serialized = JSON.stringify(shaped)
  for (const leakedValue of [
    'invented-token-value',
    'invented-repo-token',
    'invented merge log text',
    'invented worker prompt',
    'drop this worker spec',
    'invented terminal text',
    'drop this agent message',
    'drop this tool input',
    'invented raw log line',
    'invented merge line prompt',
    'invented-merge-line-token',
  ]) {
    assert.equal(serialized.includes(leakedValue), false, `leaked ${leakedValue}`)
  }
})

test('hostile strings and URLs become null', () => {
  const shaped = shapeStatus(sample)
  assert.equal(shaped.claims[1].title, null)
  assert.equal(shaped.claims[1].issueUrl, null)
  assert.equal(shaped.claims[1].pr.url, null)
  assert.equal(shaped.sources[3].message, null)
  assert.equal(shaped.repositories[3].url, null)
  assert.equal(shaped.repositories[4].url, null)
  assert.equal(shaped.repositories[5].url, null)
  assert.equal(shaped.repositories[6].url, null)
})

test('title control characters are removed and text is capped at 200 characters', () => {
  assert.equal(shapeStatus(sample).claims[0].title, 'Add a friendly welcome banner')
  const shaped = shapeStatus({
    schemaVersion: 1,
    claims: [{ issue: 'ZZ-1', title: 'a'.repeat(250) }],
  })
  assert.equal(shaped.claims[0].title.length, 200)
  assert.equal(shaped.claims[0].title, 'a'.repeat(200))

  const splitSurrogate = shapeStatus({
    schemaVersion: 1,
    claims: [{ issue: 'ZZ-1', title: 'a'.repeat(199) + '\u{1f600}' }],
  })
  assert.equal(splitSurrogate.claims[0].title, 'a'.repeat(199))
})

test('full paths are rejected anywhere after cleaning', () => {
  const hostile = [
    '/Us\u0001ers/alice/secret',
    'at /Us\u0001ers/alice/secret',
    ' /var/folders/x/secret',
    'failed at /home/alice/.ssh/id',
    'see /Volumes/work/x',
    'open ~/orca/x',
    'path=/etc/passwd',
    '"C:\\Users\\alice"',
    'read file:/tmp/x',
  ]
  for (const value of hostile) {
    assert.equal(text(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
  }
  const shaped = shapeStatus({
    schemaVersion: 1,
    claims: [
      {
        issue: 'ZZ-1',
        title: 'failed at /home/alice/.ssh/id',
        statusReason: ' /var/folders/x/secret',
        ownerAction: 'open ~/orca/x',
      },
    ],
    sources: [{ name: 'linear', message: 'see /Volumes/work/x' }],
  })
  assert.equal(shaped.claims[0].title, null)
  assert.equal(shaped.claims[0].statusReason, null)
  assert.equal(shaped.claims[0].ownerAction, null)
  assert.equal(shaped.sources[0].message, null)
  assert.equal(text('ratio 1/2 and/or w/o', 200), 'ratio 1/2 and/or w/o')
})

test('text turns newlines and tabs into spaces instead of joining words', () => {
  assert.equal(text('line one\nline two', 200), 'line one line two')
  assert.equal(text('line one\tline two', 200), 'line one line two')
  assert.equal(text('  spaced\r\n  words  ', 200), 'spaced words')
})

test('arrays are capped', () => {
  const shaped = shapeStatus({
    schemaVersion: 1,
    repositories: Array.from({ length: 60 }, (_, index) => ({ slug: `repo-${index}` })),
    claims: Array.from({ length: 250 }, (_, index) => ({
      issue: `ZZ-${index + 1}`,
      skipped: Array.from({ length: 25 }, (__, skipIndex) => `skip-${skipIndex}`),
    })),
    recent: Array.from({ length: 25 }, () => ({
      time: '2026-01-15T09:30:00Z',
      issue: 'ZZ-1',
      type: 'action',
      stage: 'dev',
    })),
  })
  assert.equal(shaped.repositories.length, 50)
  assert.equal(shaped.claims.length, 200)
  assert.equal(shaped.claims[0].skipped.length, 20)
  assert.equal(shaped.recent.length, 20)
})

test('unreadable status lists stay null instead of becoming empty arrays', () => {
  const shaped = shapeStatus({
    schemaVersion: 1,
    repositories: null,
    claims: null,
    ownerQueue: null,
    sweeps: null,
    recent: null,
    sources: null,
  })
  for (const key of ['repositories', 'claims', 'ownerQueue', 'sweeps', 'recent', 'sources']) {
    assert.equal(shaped[key], null, `${key} must stay null`)
  }
  const empty = shapeStatus({
    schemaVersion: 1,
    repositories: [],
    claims: [],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [],
  })
  for (const key of ['repositories', 'claims', 'ownerQueue', 'sweeps', 'recent', 'sources']) {
    assert.deepEqual(empty[key], [], `${key} stays an empty array when status.sh sent one`)
  }
})

test('configured self-hosted GitLab URLs stay and other hosts are dropped', () => {
  const shaped = shapeStatus({
    schemaVersion: 1,
    repositories: [
      {
        name: 'Self Hosted',
        slug: 'self-hosted',
        forge: 'gitlab',
        url: 'https://gitlab.example.com/team/app',
        mergeMode: 'auto',
      },
      {
        name: 'Spoofed',
        slug: 'spoofed',
        forge: 'github',
        url: 'https://evil.example/evil',
        mergeMode: 'never',
      },
    ],
    claims: [
      {
        issue: 'ZZ-1',
        pr: { number: 5, url: 'https://gitlab.example.com/team/app/-/merge_requests/5' },
      },
    ],
  })
  assert.equal(shaped.repositories[0].url, 'https://gitlab.example.com/team/app')
  assert.equal(shaped.repositories[1].url, null)
  assert.equal(shaped.claims[0].pr.url, 'https://gitlab.example.com/team/app/-/merge_requests/5')
})

test('a payload with schemaVersion 2 and non-object payloads return null', () => {
  assert.equal(shapeStatus({ ...sample, schemaVersion: 2 }), null)
  for (const payload of [null, undefined, [], 'text', 42, true]) {
    assert.equal(shapeStatus(payload), null)
  }
})

test('features keeps only known slugs and missing or unreadable features becomes null', () => {
  assert.deepEqual(shapeStatus(sample).features, ['ticket-detail', 'merge-line', 'questions', 'owner-approve'])
  assert.deepEqual(
    shapeStatus({ schemaVersion: 1, features: ['owner-release', 'unknown'] }).features,
    ['owner-release'],
  )
  assert.deepEqual(
    shapeStatus({
      schemaVersion: 1,
      features: ['ticket-detail', 'unknown-feature', 'ticket-detail', 42, '/Users/example'],
    }).features,
    ['ticket-detail', 'ticket-detail'],
  )
  assert.equal(shapeStatus({ schemaVersion: 1 }).features, null)
  assert.equal(shapeStatus({ schemaVersion: 1, features: null }).features, null)
  assert.equal(shapeStatus({ schemaVersion: 1, features: 'ticket-detail' }).features, null)
  assert.equal(shapeStatus({ schemaVersion: 1, features: {} }).features, null)
  const many = shapeStatus({
    schemaVersion: 1,
    features: Array.from({ length: 30 }, () => 'ticket-detail'),
  })
  assert.equal(many.features.length, 20)
})

test('intakePause keeps absent and null apart and shapes hostile fields', () => {
  const absent = shapeStatus({ schemaVersion: 1 })
  assert.equal(absent.factory.intakePauseSupported, false)
  assert.equal(absent.factory.intakePause, null)

  const empty = shapeStatus({ schemaVersion: 1, factory: { enabled: true } })
  assert.equal(empty.factory.intakePauseSupported, false)
  assert.equal(empty.factory.intakePause, null)

  const nullPause = shapeStatus({ schemaVersion: 1, factory: { intakePause: null } })
  assert.equal(nullPause.factory.intakePauseSupported, true)
  assert.equal(nullPause.factory.intakePause, null)

  const present = shapeStatus({
    schemaVersion: 1,
    factory: {
      intakePause: {
        owner: 'owner',
        reason: 'owner paused new work',
        setAt: '2026-01-15T09:00:00Z',
        expiresAt: '2026-01-15T13:00:00Z',
        extra: 'drop me',
      },
    },
  })
  assert.equal(present.factory.intakePauseSupported, true)
  assert.deepEqual(present.factory.intakePause, {
    owner: 'owner',
    reason: 'owner paused new work',
    setAt: '2026-01-15T09:00:00Z',
    expiresAt: '2026-01-15T13:00:00Z',
  })

  const hostile = shapeStatus({
    schemaVersion: 1,
    factory: {
      intakePause: {
        owner: 'orca-factory-update:' + 'x'.repeat(400),
        reason: '<b>bad</b> /Users/example/secret ' + 'r'.repeat(400),
        setAt: 'not-a-time',
        expiresAt: '2026-01-15T13:00:00Z',
      },
    },
  })
  assert.equal(hostile.factory.intakePauseSupported, true)
  assert.equal(hostile.factory.intakePause.owner.length, 200)
  assert.equal(hostile.factory.intakePause.reason, null)
  assert.equal(hostile.factory.intakePause.setAt, null)
  assert.equal(hostile.factory.intakePause.expiresAt, '2026-01-15T13:00:00Z')

  const broken = shapeStatus({ schemaVersion: 1, factory: { intakePause: 'hostile' } })
  assert.equal(broken.factory.intakePauseSupported, true)
  assert.deepEqual(broken.factory.intakePause, {
    owner: null,
    reason: null,
    setAt: null,
    expiresAt: null,
  })
})

test('actions.approve is true only for the JSON boolean and false otherwise', () => {
  assert.deepEqual(shapeStatus(sample).actions, { approve: true })
  for (const actions of [
    { approve: false },
    { approve: 'true' },
    { approve: 1 },
    {},
    { approve: null },
    null,
    undefined,
    'yes',
    [],
  ]) {
    const shaped = shapeStatus({ schemaVersion: 1, actions })
    assert.deepEqual(shaped.actions, { approve: false }, JSON.stringify(actions))
  }
  assert.deepEqual(shapeStatus({ schemaVersion: 1 }).actions, { approve: false })
})

test('branch survives only when it equals factory/<issue>', () => {
  const shaped = shapeStatus({
    schemaVersion: 1,
    claims: [
      { issue: 'ZZ-7', workspace: { name: 'zz-7', branch: 'factory/ZZ-7' } },
      { issue: 'ZZ-8', workspace: { name: 'zz-8', branch: 'factory/ZZ-9' } },
      { issue: 'ZZ-9', workspace: { name: 'zz-9', branch: '/Users/example/factory/ZZ-9' } },
    ],
  })
  assert.equal(shaped.claims[0].workspace.branch, 'factory/ZZ-7')
  assert.equal(shaped.claims[1].workspace.branch, null)
  assert.equal(shaped.claims[2].workspace.branch, null)
})

test('the working sample keeps both real mergeLine rows field for field and the merge-line feature', () => {
  const working = JSON.parse(
    readFileSync(new URL('./fixtures/status-working-sample.json', import.meta.url), 'utf8'),
  )
  const shaped = shapeStatus(working)
  assert.ok(shaped)
  assert.deepEqual(shaped.features, ['ticket-detail', 'merge-line'])
  assert.deepEqual(shaped.mergeLine, [
    {
      place: 1,
      status: 'merging',
      issue: 'ENG-105',
      repository: 'storefront',
      pr: 204,
      waitingSince: '2026-12-21T09:54:00Z',
    },
    {
      place: 2,
      status: 'waiting',
      issue: 'ENG-104',
      repository: 'storefront',
      pr: 203,
      waitingSince: '2026-12-21T09:52:00Z',
    },
  ])
  for (const entry of shaped.mergeLine) {
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'readySince'), false)
  }
})

test('mergeLine drops unknown fields, keeps a bad waitingSince as null and keeps a null repository', () => {
  const shaped = shapeStatus({
    schemaVersion: 1,
    mergeLine: [
      {
        place: 1,
        status: 'merging',
        issue: 'AA-1',
        repository: null,
        pr: 12,
        waitingSince: 'not-a-time',
        title: 'drop this entry title',
        command: 'drop this command',
        path: '/Users/example/secret',
      },
      {
        place: 2,
        status: 'waiting',
        issue: 'AA-2',
        pr: 13,
        waitingSince: '2026-02-01T11:00:00Z',
        extra: 'drop',
      },
    ],
  })
  assert.deepEqual(shaped.mergeLine, [
    {
      place: 1,
      status: 'merging',
      issue: 'AA-1',
      repository: null,
      pr: 12,
      waitingSince: null,
    },
    {
      place: 2,
      status: 'waiting',
      issue: 'AA-2',
      repository: null,
      pr: 13,
      waitingSince: '2026-02-01T11:00:00Z',
    },
  ])
  const serialized = JSON.stringify(shaped.mergeLine)
  assert.equal(serialized.includes('drop this entry title'), false)
  assert.equal(serialized.includes('drop this command'), false)
  assert.equal(serialized.includes('/Users/example/secret'), false)
})

test('one invalid mergeLine entry makes the whole line null instead of shortening it', () => {
  const base = {
    place: 1,
    status: 'merging',
    issue: 'AA-1',
    repository: 'alpha',
    pr: 12,
    waitingSince: '2026-02-01T11:00:00Z',
  }
  const invalidEntries = [
    { ...base, status: 'finished' },
    { ...base, status: null },
    { ...base, issue: undefined },
    { ...base, issue: '/Users/example/AA-1' },
    { ...base, place: 0 },
    { ...base, place: 1.5 },
    { ...base, place: '1' },
    { ...base, pr: 0 },
    { ...base, pr: 12.5 },
    { ...base, pr: '12' },
    { ...base, repository: 'alpha/../../secret' },
    { ...base, repository: '/Users/example/alpha' },
    null,
    'not-an-entry',
  ]
  for (const invalid of invalidEntries) {
    const shaped = shapeStatus({ schemaVersion: 1, mergeLine: [base, invalid] })
    assert.equal(shaped.mergeLine, null, `invalid entry ${JSON.stringify(invalid)} gives null`)
  }
})

test('mergeLine keeps exactly 200 entries, rejects 201 and missing or non-array values are null', () => {
  const make = (count) =>
    Array.from({ length: count }, (_, index) => ({
      place: index + 1,
      status: index === 0 ? 'merging' : 'waiting',
      issue: `AA-${index + 1}`,
      repository: 'alpha',
      pr: index + 1,
      waitingSince: '2026-02-01T11:00:00Z',
    }))
  const max = shapeStatus({ schemaVersion: 1, mergeLine: make(200) })
  assert.equal(max.mergeLine.length, 200)
  assert.equal(max.mergeLine[199].place, 200)
  assert.equal(shapeStatus({ schemaVersion: 1, mergeLine: make(201) }).mergeLine, null)
  assert.equal(shapeStatus({ schemaVersion: 1 }).mergeLine, null)
  for (const value of [null, undefined, {}, 'line', 42, true]) {
    assert.equal(shapeStatus({ schemaVersion: 1, mergeLine: value }).mergeLine, null)
  }
  assert.deepEqual(shapeStatus({ schemaVersion: 1, mergeLine: [] }).mergeLine, [])
})


const reviewExamples = [
  'test / unit (pull_request)',
  'Dockerfile: pin the base image',
  'Regex \\d+ misses negative numbers',
  '/api/users returns 500 on an empty id',
  'The save / delete paths are not tested',
]

test('reviewText keeps ordinary review prose that looks like a path in full', () => {
  for (const example of reviewExamples) {
    assert.equal(reviewText(example, 200), example)
  }
})

test('reviewText and shapeReview handle long adversarial runs in under 500 ms', () => {
  const runs = ['-', '-a.', '/', '//a', '\\', '\\a', 'a.', 'a:', '[', '~/', '/home', 'file:', ' ', '\u001b[', '\u001b[0;', '\u001b[0m/home/']
  for (const run of runs) {
    for (const suffix of ['', 'x']) {
      const input = run.repeat(Math.ceil(200000 / run.length)) + suffix
      assert.ok(input.length >= 200000, `expected at least 200000 characters for ${JSON.stringify(run)}${suffix}`)
      for (const [name, call] of [
        ['reviewText', () => reviewText(input, 2000)],
        ['shapeReview', () => shapeReview({ findings: [{ text: input }] })],
      ]) {
        const start = performance.now()
        call()
        const elapsed = performance.now() - start
        assert.ok(
          elapsed <= 500,
          `expected ${name} under 500 ms for ${JSON.stringify(run)}${suffix}, took ${elapsed.toFixed(1)} ms`,
        )
      }
    }
  }
  const pathRuns = [')', ':1', '\u001b[0m)', '\u001b[0m:1']
  for (const run of pathRuns) {
    // The leading code makes hasCodeInLocalPath reach pathEnd for every run.
    const input = 'src/home/x\u001b[0m' + run.repeat(Math.ceil(200000 / run.length))
    assert.ok(input.length >= 200000, `expected at least 200000 characters for ${JSON.stringify(run)}`)
    for (const [name, call] of [
      ['reviewText', () => reviewText(input, 2000)],
      ['shapeReview', () => shapeReview({ findings: [{ text: input }] })],
    ]) {
      const start = performance.now()
      call()
      const elapsed = performance.now() - start
      assert.ok(
        elapsed <= 500,
        `expected ${name} under 500 ms for src/home/x + ${JSON.stringify(run)}, took ${elapsed.toFixed(1)} ms`,
      )
    }
  }
})

test('reviewText drops real local paths, URLs with a scheme and Windows paths', () => {
  const blocked = [
    '/Users/example/secret',
    '/home/dev/x',
    '/private/tmp/x',
    '/var/folders/x',
    '/tmp/out.log',
    '/Volumes/Work/client/key.pem',
    '/root/.ssh/id_rsa',
    '~/secret/file',
    'file:///etc/passwd',
    'file:/etc/passwd',
    'https://example.invalid/x',
    '\\\\server\\share\\x',
    'C:\\Users\\x',
    'D:/work/secret.txt',
    'path C:/work/secret.txt',
    '\\/Users\\/alex',
    'Path at /Users/example/secret',
    'see http://example.invalid/x',
  ]
  for (const value of blocked) {
    assert.equal(reviewText(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
  }
  for (const value of [null, undefined, 42, true, {}, [], '', '   ', '\n\t']) {
    assert.equal(reviewText(value, 200), null, `expected null for ${JSON.stringify(value)}`)
  }
})

test('reviewText drops local paths attached to a flag or a diff marker but keeps routes and prose', () => {
  const blocked = [
    'clang -I/Users/alex/include',
    'cc -L/home/dev/lib',
    '+/Users/alex/secret.txt',
    '-/var/log/app.log',
  ]
  for (const value of blocked) {
    assert.equal(reviewText(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
  }
  const kept = [
    '/api/users returns 500 on an empty id',
    'Regex:\\d+ is wrong',
  ]
  for (const value of kept) {
    assert.equal(reviewText(value, 200), value, `expected keep for ${JSON.stringify(value)}`)
  }
  for (const drive of ['C:\\work', 'path C:\\work\\secret.txt', 'clang -IC:\\work\\private\\include fails']) {
    assert.equal(reviewText(drive, 200), null, `expected drive drop for ${JSON.stringify(drive)}`)
  }
})

test('reviewText hides absolute paths under known roots but keeps relative paths and routes', () => {
  const hide = [
    'clang -I/Users/alex/include',
    'cc -L/home/dev/lib',
    '+/Users/alex/secret.txt',
    '-/var/log/app.log',
    'see /etc/passwd',
    'key in /opt/secrets/k.pem',
    '/Volumes/Work/client/key.pem',
    '/root/.ssh/id_rsa',
    '"/Users/a"',
    '--prefix=/Users/a',
    '(/tmp/x)',
    'at:/private/tmp/x',
    '/var/log/a',
    '//Users/alex/secret.txt',
    '++/Users/alex/secret.txt',
    '--/Users/alex/secret.txt',
    '_/Users/alex/secret.txt_',
    '**/Users/alex/secret.txt**',
    '`/home/dev/x`',
    '/users/alex/secret.txt',
    '/Users//alex/x',
    '--- a/Users/alex/x',
    '+++ b/home/dev/x',
    '>/tmp/out.log',
    '@/Users/alex/x',
  ]
  for (const value of hide) {
    assert.equal(reviewText(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
  }
  const keep = [
    'Rename src/home/page.tsx to index.tsx',
    'src/home/page.tsx is untested',
    'app/private/layout.tsx is not tested',
    'src/var/names.ts shadows',
    'docs/tmp/notes.md is stale',
    'The bug is in /api/users',
    'GET /api/users/{id} returns 500',
    'Add a test for the /home/ route',
    '/api/users returns 500 on an empty id',
    'The save / delete paths are not tested',
    'test / unit (pull_request)',
    'my-lib/home/x.ts',
    './home/x',
    '../private/x',
    'Dockerfile: pin the base image',
    'Regex \\d+ misses negative numbers',
    'Regex:\\d+ is wrong',
    'Do not write "\\\\d+" here',
  ]
  for (const value of keep) {
    assert.equal(reviewText(value, 200), value, `expected keep for ${JSON.stringify(value)}`)
  }
  const uncHide = [
    '\\\\server\\share\\x',
    'see \\\\nas01\\work$',
    'Log saved at \\\\a\\work$\\build.log',
    'read \\\\nas01\\.private\\key.txt',
  ]
  for (const value of uncHide) {
    assert.equal(reviewText(value, 200), null, `expected UNC drop for ${JSON.stringify(value)}`)
  }
})

test('reviewText hides private roots after letters, digits, dots and network paths but keeps relative paths', () => {
  const hide4 = [
    '/System/Volumes/Data/Users/alex/secret.txt',
    '/c/Users/alex/secret.txt',
    'see.../Users/alex/secret.txt',
    'ENOENT:\\n/Users/alex/secret.txt',
    '[0m/Users/alex/secret.txt',
    '//nas01/share/secret.txt',
    '/System/Volumes/Data/home/alex/x',
    '/c/home/alex/x',
    'see.../home/alex/x',
    'ENOENT:\\n/home/alex/x',
    '[0m/home/alex/x',
    'FAIL[0m/home/alex/x',
    '[x]/home/alex/x',
    '/api/../home/alex/x',
    '[1;31m/tmp/x',
    'foo//home/alex/x',
    '_/home/alex/x_',
    'src/home/x:/home/alex/y',
    'a,/home/alex/x',
    'x=/var/log/a',
    '[link](/home/alex/x)',
    '<a href="/home/alex/x">',
    'file at /data/home/alex/x',
    '(//nas01/share/x)',
    '||/home/a/x',
    '$HOME/home/a',
  ]
  for (const value of hide4) {
    assert.equal(reviewText(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
  }
  const keep4 = [
    'app/(auth)/private/layout.tsx is not tested',
    'app/[locale]/home/page.tsx',
    '(src/home/page.tsx)',
    '`src/var/names.ts` shadows',
    '"docs/tmp/notes.md"',
    'packages/@scope/home/x.ts',
    '// comment about slashes',
    'and/or',
    '/api/home/list returns 404',
    'https only',
  ]
  for (const value of keep4) {
    assert.equal(reviewText(value, 200), value, `expected keep for ${JSON.stringify(value)}`)
  }
})

test('reviewText hides local paths after a terminal code anywhere before the path', () => {
  const hidden = [
    'FAIL\u009b0m/home/alex/x',
    '\u009b31mFAIL/home/alex/x',
    'FAIL\u009b0mmore/home/alex/x',
    'FAIL\u009bK/home/alex/x',
    'FAIL\u009b0K/home/alex/x',
    'FAIL\u001b[K/home/alex/x',
    'FAIL\u001b[0K/home/alex/x',
    'FAIL\u001b[2K/home/alex/x',
    'FAIL\u001b[0m/home/alex/x',
    '\u001b[31mFAIL src\u001b[0m/home/alex/x',
    'src/a\u001b[0m/home/alex/x',
    '/api/v1/../home/alex/x',
    '(/api/../home/alex/x)',
  ]
  for (const value of hidden) {
    assert.equal(reviewText(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
  }
  assert.equal(reviewText('\u001b[31mFAIL\u001b[0m src/home/page.tsx', 200), '[31mFAIL[0m src/home/page.tsx')
  assert.equal(reviewText('app/[locale]/home/page.tsx', 200), 'app/[locale]/home/page.tsx')
  assert.equal(reviewText('app/(auth)/private/layout.tsx', 200), 'app/(auth)/private/layout.tsx')
})

test('reviewText keeps safe relative paths and API routes when a terminal code only follows the path', () => {
  const kept = [
    ['\u001b[31mFAIL src/home/page.tsx\u001b[0m', '[31mFAIL src/home/page.tsx[0m'],
    ['/api/home/list\u001b[0m returns 404', '/api/home/list[0m returns 404'],
    ['app/(auth)/private/layout.tsx\u001b[0m', 'app/(auth)/private/layout.tsx[0m'],
    ['src/home/page.tsx\u001b[0m', 'src/home/page.tsx[0m'],
  ]
  for (const [value, expected] of kept) {
    assert.equal(reviewText(value, 200), expected, `expected keep for ${JSON.stringify(value)}`)
  }
  const hidden = [
    '\u001b[31mFAIL src\u001b[0m/home/alex/x',
    'FAIL/\u001b[0mhome/alex/x',
    'FAIL\u001b[0m/home/alex/x',
    '/api/\u001b[31mhome/list',
  ]
  for (const value of hidden) {
    assert.equal(reviewText(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
  }
})

test('reviewText keeps safe paths when a terminal code is followed by a line suffix or punctuation', () => {
  const kept = [
    ['src/home/page.tsx\u001b[2m:12:5\u001b[0m', 'src/home/page.tsx[2m:12:5[0m'],
    ['src/home/page.tsx\u001b[0m:12', 'src/home/page.tsx[0m:12'],
    ['(src/home/page.tsx\u001b[0m)', '(src/home/page.tsx[0m)'],
    ['/api/home/list\u001b[0m.', '/api/home/list[0m.'],
    ['(see src/home/page.tsx\u001b[0m:12:5).', '(see src/home/page.tsx[0m:12:5).'],
    ['src/home/page.tsx\u001b[0m:\u001b[33m12\u001b[0m:\u001b[33m5\u001b[0m', 'src/home/page.tsx[0m:[33m12[0m:[33m5[0m'],
    ['app/home/[id]\u001b[0m:3', 'app/home/[id][0m:3'],
    ['(src/home/page.tsx\u001b[0m):12', '(src/home/page.tsx[0m):12'],
    ['src/home/page.tsx\u001b[0m:12-20', 'src/home/page.tsx[0m:12-20'],
  ]
  for (const [value, expected] of kept) {
    assert.equal(reviewText(value, 200), expected, `expected keep for ${JSON.stringify(value)}`)
  }
  const hidden = [
    '\u001b[0msrc/home/page.tsx:12',
    'src\u001b[0m/home/page.tsx:12',
    'src/home/\u001b[0mpage.tsx:12',
    'src/home/page\u001b[0m.tsx:12',
    'src/home/\u001b[0m12',
    'app/home/[id\u001b[0m]',
    '(src/home\u001b[0m/page.tsx)',
    '/api/home/\u001b[0mlist.',
    'src/home/a\u001b[0m.ts\u001b[0m:12',
    'src/home/page.tsx\u001b[0m/home/alex/x',
    'src/home/page.tsx\u001b[0m:/home/alex/x',
    'src/home/page.tsx\u001b[0m:12/home/alex/x',
    '/home/alex/x\u001b[0m:12',
  ]
  for (const value of hidden) {
    assert.equal(reviewText(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
  }
})

test('reviewText hides local paths when a terminal code appears inside the path', () => {
  const hidden = [
    '\u001b[34m/home\u001b[0m/alex/x',
    'FAIL/\u001b[0mhome/alex/x',
  ]
  for (const value of hidden) {
    assert.equal(reviewText(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
  }
  assert.equal(reviewText('\u001b[31m/api/users\u001b[0m', 200), '[31m/api/users[0m')
})

test('reviewText drops file and URL schemes glued to marker characters but keeps Dockerfile prose', () => {
  const blocked = [
    '-file:/data/x',
    '-file:/data/secrets/key.pem',
    '+file:/data/secrets/key.pem',
    '-file://nas01/share/key.pem',
    'log.file:/data/app.log',
    '+https://internal.example/x',
    '-https://internal.example/x',
    '+http://internal.example/x',
    '-http://internal.example/x',
    '://nas01/share/secret.txt',
  ]
  for (const value of blocked) {
    assert.equal(reviewText(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
  }
  for (const value of ['Dockerfile: pin the base image', 'Dockerfile: copy the app']) {
    assert.equal(reviewText(value, 200), value, `expected keep for ${JSON.stringify(value)}`)
  }
})

test('reviewText hides every hidden kind directly after each marker character', () => {
  const markers = [
    '+',
    '-',
    '++',
    '--',
    '.',
    '_',
    '*',
    '`',
    '(',
    '[',
    '{',
    '<',
    '>',
    '=',
    ',',
    ';',
    ':',
    '|',
    '"',
    "'",
    '@',
    '#',
    '\\',
  ]
  const hidden = [
    '/Users/alex/secret.txt',
    '/home/alex/x',
    '/private/tmp/x',
    '/var/log/x',
    '/tmp/x',
    '/Volumes/Work/key.pem',
    '/root/.ssh/id_rsa',
    '/etc/passwd',
    '/opt/x',
    '/usr/local/x',
    '/mnt/x',
    '/srv/x',
    '~/secret/file',
    'file:/data/secrets/key.pem',
    'http://internal.example/x',
    'https://internal.example/x',
    'C:\\Users\\x',
    '\\\\nas01\\share\\key.pem',
    '//nas01/share/secret.txt',
  ]
  for (const marker of markers) {
    for (const example of hidden) {
      // A dot before a non-Users root makes a relative path like ./home/x, which
      // is kept like the other relative paths, so . + root is not expected null.
      if (marker === '.' && example.startsWith('/') && !example.startsWith('/Users/')) continue
      const value = marker + example
      assert.equal(reviewText(value, 200), null, `expected drop for ${JSON.stringify(value)}`)
    }
  }
})

test('reviewText cleans and limits text like text()', () => {
  assert.equal(reviewText('line one\nline two', 200), 'line one line two')
  assert.equal(reviewText('line one\tline two', 200), 'line one line two')
  assert.equal(reviewText('  spaced\r\n  words  ', 200), 'spaced words')
  assert.equal(reviewText('Tab\tand\nnewline\u0000removed', 200), 'Tab and newlineremoved')
  assert.equal(reviewText('a'.repeat(250), 200), 'a'.repeat(200))
  assert.equal(reviewText('a'.repeat(200), 200), 'a'.repeat(200))
  assert.equal(reviewText('a'.repeat(199) + '\u{1f600}', 200), 'a'.repeat(199))
  assert.equal(reviewText('a'.repeat(4) + '\u{1f600}', 5), 'aaaa')
})

test('text() still drops all five path-looking review examples', () => {
  for (const example of reviewExamples) {
    assert.equal(text(example, 200), null, `expected text() drop for ${example}`)
  }
})

test('questions shape field by field and keep a hostile title or text as null', () => {
  const shaped = shapeStatus({
    schemaVersion: 1,
    features: ['questions'],
    questions: [
      {
        botId: 'Factory.Lead_1:a-b',
        number: 7,
        title: 'Confirm /Users/example/secret',
        text: 'Should the banner stay?',
        askCount: 2,
        issue: 'ZZ-1',
        since: '2026-01-15T09:50:00Z',
        link: 'orca://bot/factory-lead?botItem=7',
        prompt: 'drop this prompt',
      },
      {
        botId: 'factory-lead',
        number: 8,
        title: 'A title',
        text: 'read /Users/example/secret',
        askCount: 1,
        issue: 'not a key',
        since: 'not-a-time',
        unknown: 'drop',
      },
    ],
  })
  assert.deepEqual(shaped.questions, [
    {
      botId: 'Factory.Lead_1:a-b',
      number: 7,
      title: null,
      text: 'Should the banner stay?',
      askCount: 2,
      issue: 'ZZ-1',
      since: '2026-01-15T09:50:00Z',
    },
    {
      botId: 'factory-lead',
      number: 8,
      title: 'A title',
      text: null,
      askCount: 1,
      issue: null,
      since: null,
    },
  ])
  const serialized = JSON.stringify(shaped.questions)
  for (const leaked of ['orca://', 'drop this prompt', 'drop', '/Users/example']) {
    assert.equal(serialized.includes(leaked), false, `question leak ${leaked}`)
  }
  assert.equal(shaped.questions[0].text.length <= 500, true)
})

test('questions stay null for a null or non-array list and for any invalid row or too many rows', () => {
  assert.equal(shapeStatus({ schemaVersion: 1, questions: null }).questions, null)
  assert.equal(shapeStatus({ schemaVersion: 1 }).questions, null)
  assert.equal(shapeStatus({ schemaVersion: 1, questions: {} }).questions, null)
  assert.deepEqual(shapeStatus({ schemaVersion: 1, questions: [] }).questions, [])
  const valid = {
    botId: 'factory-lead',
    number: 1,
    title: 'A title',
    text: 'A question',
    askCount: 1,
    issue: null,
    since: null,
  }
  assert.equal(
    shapeStatus({ schemaVersion: 1, questions: new Array(100).fill(valid) }).questions.length,
    100,
  )
  assert.equal(
    shapeStatus({ schemaVersion: 1, questions: new Array(101).fill(valid) }).questions,
    null,
  )
  const invalidRows = [
    'not an object',
    { ...valid, botId: '../escape' },
    { ...valid, botId: 'bad/id' },
    { ...valid, botId: 'bad id' },
    { ...valid, botId: 'a..b' },
    { ...valid, botId: '' },
    { ...valid, botId: '/Users/example' },
    { ...valid, number: 0 },
    { ...valid, number: -1 },
    { ...valid, number: 1.5 },
    { ...valid, number: '1' },
    { ...valid, askCount: 0 },
    { ...valid, askCount: -2 },
    { ...valid, askCount: 2.5 },
    { ...valid, askCount: null },
  ]
  for (const row of invalidRows) {
    const shaped = shapeStatus({
      schemaVersion: 1,
      questions: [valid, row, { ...valid, number: 9 }],
    })
    assert.equal(shaped.questions, null, `invalid row ${JSON.stringify(row)}`)
  }
})

test('questions feature and the orca-questions source name are allow-listed', () => {
  const shaped = shapeStatus({
    schemaVersion: 1,
    features: ['questions', 'owner-approve', 'unknown'],
    sources: [
      { name: 'orca-questions', state: 'ok', readAt: '2026-01-15T10:00:00Z', message: null },
      { name: 'orca-questions', state: 'failed', readAt: null, message: 'failed' },
    ],
  })
  assert.deepEqual(shaped.features, ['questions', 'owner-approve'])
  assert.equal(shaped.sources.length, 2)
  assert.equal(shaped.sources[0].name, 'orca-questions')
  assert.equal(shaped.sources[1].name, 'orca-questions')
})

test('shipped and line-counts features are kept and unknown features are dropped', () => {
  const shaped = shapeStatus({
    schemaVersion: 1,
    features: ['shipped', 'line-counts', 'unknown', 'shipped'],
  })
  assert.deepEqual(shaped.features, ['shipped', 'line-counts', 'shipped'])
})

test('shipped shapes every field, keeps a real zero and drops hostile or unknown fields', () => {
  const shaped = shapeStatus({
    schemaVersion: 1,
    repositories: [
      {
        name: 'Self Hosted',
        slug: 'self-hosted',
        forge: 'gitlab',
        url: 'https://gitlab.example.com/team/app',
        mergeMode: 'auto',
      },
    ],
    shipped: [
      {
        issue: 'AA-1',
        title: 'A shipped change',
        repository: 'alpha',
        pr: 12,
        url: 'https://gitlab.example.com/team/app/-/merge_requests/12',
        mergedAt: '2026-02-01T11:00:00Z',
        additions: 42,
        deletions: 0,
        extra: 'drop me',
      },
      {
        issue: 'AA-2',
        title: 'See /Users/example/secret and https://evil.example/x',
        repository: 'alpha/../../secret',
        pr: 13,
        url: 'https://evil.example/pull/13',
        mergedAt: 'not-a-time-optional-is-not-enough',
        additions: -1,
        deletions: 2,
        token: 'invented-shipped-token',
      },
    ],
  })
  // A bad mergedAt makes the whole list null, so test optional fields separately.
  assert.equal(shaped.shipped, null)

  const good = shapeStatus({
    schemaVersion: 1,
    repositories: [
      {
        name: 'Self Hosted',
        slug: 'self-hosted',
        forge: 'gitlab',
        url: 'https://gitlab.example.com/team/app',
        mergeMode: 'auto',
      },
    ],
    shipped: [
      {
        issue: 'AA-1',
        title: 'A shipped change',
        repository: 'alpha',
        pr: 12,
        url: 'https://gitlab.example.com/team/app/-/merge_requests/12',
        mergedAt: '2026-02-01T11:00:00Z',
        additions: 42,
        deletions: 0,
        extra: 'drop me',
      },
      {
        issue: 'AA-2',
        title: 'See /Users/example/secret and https://evil.example/x',
        repository: 'alpha/../../secret',
        pr: 13,
        url: 'https://evil.example/pull/13',
        mergedAt: '2026-02-01T10:00:00Z',
        additions: -1,
        deletions: 2,
        token: 'invented-shipped-token',
      },
      {
        issue: 'AA-3',
        title: null,
        repository: null,
        pr: 14,
        url: null,
        mergedAt: '2026-02-01T09:00:00Z',
        additions: '42',
        deletions: null,
      },
    ],
  })
  assert.deepEqual(good.shipped, [
    {
      issue: 'AA-1',
      title: 'A shipped change',
      repository: 'alpha',
      pr: 12,
      url: 'https://gitlab.example.com/team/app/-/merge_requests/12',
      mergedAt: '2026-02-01T11:00:00Z',
      additions: 42,
      deletions: 0,
    },
    {
      issue: 'AA-2',
      title: null,
      repository: null,
      pr: 13,
      url: null,
      mergedAt: '2026-02-01T10:00:00Z',
      additions: null,
      deletions: null,
    },
    {
      issue: 'AA-3',
      title: null,
      repository: null,
      pr: 14,
      url: null,
      mergedAt: '2026-02-01T09:00:00Z',
      additions: null,
      deletions: null,
    },
  ])
  const serialized = JSON.stringify(good.shipped)
  for (const leaked of ['drop me', 'invented-shipped-token', '/Users/example', 'evil.example']) {
    assert.equal(serialized.includes(leaked), false, `shipped leak ${leaked}`)
  }
})

test('shipped keeps and rejects lists by the shared list rules', () => {
  const valid = {
    issue: 'AA-1',
    title: 'A title',
    repository: 'alpha',
    pr: 1,
    url: null,
    mergedAt: '2026-02-01T11:00:00Z',
    additions: 0,
    deletions: 0,
  }
  assert.deepEqual(shapeStatus({ schemaVersion: 1, shipped: [] }).shipped, [])
  assert.equal(shapeStatus({ schemaVersion: 1, shipped: new Array(200).fill(valid) }).shipped.length, 200)
  assert.equal(shapeStatus({ schemaVersion: 1, shipped: new Array(201).fill(valid) }).shipped, null)
  for (const value of [null, undefined, {}, 'list', 42, true]) {
    assert.equal(shapeStatus({ schemaVersion: 1, shipped: value }).shipped, null)
  }
  const invalidRows = [
    null,
    'not a row',
    { ...valid, issue: null },
    { ...valid, issue: 'not a key' },
    { ...valid, issue: '/Users/example/AA-1' },
    { ...valid, pr: 0 },
    { ...valid, pr: -1 },
    { ...valid, pr: 1.5 },
    { ...valid, pr: '1' },
    { ...valid, mergedAt: null },
    { ...valid, mergedAt: 'not-a-time' },
  ]
  for (const invalid of invalidRows) {
    const shaped = shapeStatus({ schemaVersion: 1, shipped: [valid, invalid, { ...valid, issue: 'AA-9' }] })
    assert.equal(shaped.shipped, null, `invalid shipped row ${JSON.stringify(invalid)}`)
  }
})

test('line counts give both null when either half is unknown and keep a real zero', () => {
  const cases = [
    [{ additions: 0, deletions: 0 }, { additions: 0, deletions: 0 }],
    [{ additions: 42, deletions: 7 }, { additions: 42, deletions: 7 }],
    [{ additions: null, deletions: 7 }, { additions: null, deletions: null }],
    [{ additions: 42, deletions: null }, { additions: null, deletions: null }],
    [{ additions: -1, deletions: 0 }, { additions: null, deletions: null }],
    [{ additions: 1.5, deletions: 0 }, { additions: null, deletions: null }],
    [{ additions: '42', deletions: 7 }, { additions: null, deletions: null }],
    [{}, { additions: null, deletions: null }],
  ]
  for (const [input, expected] of cases) {
    const claimShaped = shapeStatus({
      schemaVersion: 1,
      features: ['line-counts'],
      claims: [{ issue: 'AA-1', pr: { number: 5, ...input } }],
    })
    assert.deepEqual(
      {
        additions: claimShaped.claims[0].pr.additions,
        deletions: claimShaped.claims[0].pr.deletions,
      },
      expected,
      `claim ${JSON.stringify(input)}`,
    )
    const shippedShaped = shapeStatus({
      schemaVersion: 1,
      features: ['shipped'],
      shipped: [
        {
          issue: 'AA-1',
          pr: 5,
          mergedAt: '2026-02-01T11:00:00Z',
          ...input,
        },
      ],
    })
    assert.deepEqual(
      {
        additions: shippedShaped.shipped[0].additions,
        deletions: shippedShaped.shipped[0].deletions,
      },
      expected,
      `shipped ${JSON.stringify(input)}`,
    )
  }
})
