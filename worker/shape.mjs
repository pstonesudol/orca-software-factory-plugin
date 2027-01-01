// Output allow-list for status.sh JSON. Every field is rebuilt from scratch and nothing
// outside the list is copied, so prompts, logs, paths and tokens cannot reach the panel.

const STAGES = [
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

const STATUSES = [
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

const FORGE_HOSTS = ['github.com', 'gitlab.com']
const ISSUE_HOSTS = ['linear.app']
const OWNER_QUEUE_HOSTS = ['linear.app', 'github.com', 'gitlab.com']

const SLUG = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/
const ISSUE_KEY = /^[A-Za-z0-9]+-[0-9]+$/
const ISO_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/
const HOST = /^[a-z0-9.-]+$/
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g

const SWEEP_NAMES = [
  'intake-sweep',
  'health-sweep',
  'idea-sweep',
  'approval-sweep',
  'score-summary-sweep',
]

const FEATURE_NAMES = [
  'ticket-detail',
  'ticket-detail-remote',
  'merge-line',
  'questions',
  'owner-approve',
  'owner-release',
  'shipped',
  'line-counts',
]
const MERGE_LINE_STATUSES = ['waiting', 'merging']
const MERGE_LINE_MAX = 200
const QUESTIONS_MAX = 100
const SHIPPED_MAX = 200
const BOT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cleanString(value) {
  return value.replace(/\s+/g, ' ').replace(CONTROL, '').trim()
}

function hasUnsafePath(value) {
  if (value.includes('/Users/')) return true
  if (value.includes('\\')) return true
  if (value.toLowerCase().includes('file:')) return true
  if (/(^|[\s"'`=:,;([{<])(?:\/|~\/)/.test(value)) return true
  return false
}

const REVIEW_FILE_SCHEME = /(^|[^A-Za-z0-9])file:\//i
const REVIEW_ROOT = /(?<!\/)\/+(?:Users|home|private|var|tmp|Volumes|root|etc|opt|usr|mnt|srv)(?=\/+[^\s/])/gi
const REVIEW_NETWORK_PATH = /(?:^|[^A-Za-z0-9])\/\/[A-Za-z0-9._$-]+\/[^\s/]/
const REVIEW_WINDOWS_UNC = /(?<!\\)\\{2,}[A-Za-z0-9._$-]+\\+[A-Za-z0-9._$-]/
// Matches CSI terminal codes such as colors and line clears.
const TERMINAL_CODE = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g
const OPENING = /^["'`(<{*]+/
const API_ROUTE = /^\/api(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9_.{}-]+)*$/
const RELATIVE_SEGMENT = /^(?:\.{1,2}|[A-Za-z0-9_.@()[\]-]*[A-Za-z0-9)\]])$/

// Anything that is not clearly a relative path or an /api route counts as a local path.
function continuesSafePath(prefix) {
  const start = prefix.replace(OPENING, '')
  if (API_ROUTE.test(start)) return true
  if (start === '' || /^[ab]$/.test(start)) return false
  if (/\[[0-9;]*m/.test(start) || start.startsWith('[')) return false
  return start.split('/').every((part) => !part.startsWith('-') && RELATIVE_SEGMENT.test(part))
}

export function hasLocalRoot(value) {
  if (value.includes('/Users/')) return true
  if (REVIEW_NETWORK_PATH.test(value) || REVIEW_WINDOWS_UNC.test(value)) return true
  for (const token of value.split(/\s+/)) {
    const matches = [...token.matchAll(REVIEW_ROOT)]
    if (matches.length === 0) continue
    if (matches.some((match) => match[0].startsWith('//'))) return true
    // The longest prefix contains every shorter one, so the first and the last decide.
    if (!continuesSafePath(token.slice(0, matches[0].index))) return true
    if (!continuesSafePath(token.slice(0, matches[matches.length - 1].index))) return true
  }
  return false
}

function isSchemeChar(char) {
  return (
    (char >= 'A' && char <= 'Z') ||
    (char >= 'a' && char <= 'z') ||
    (char >= '0' && char <= '9') ||
    char === '+' ||
    char === '.' ||
    char === '-'
  )
}

function isLetter(char) {
  return (char >= 'A' && char <= 'Z') || (char >= 'a' && char <= 'z')
}

function isDigit(char) {
  return char >= '0' && char <= '9'
}

function codeIsLetter(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function codeIsAlnum(code) {
  return codeIsLetter(code) || (code >= 48 && code <= 57)
}

function codeIsDriveName(code) {
  return codeIsAlnum(code) || code === 46 || code === 95 || code === 45
}

function codeIsSlash(code) {
  return code === 47 || code === 92
}

// Matches the old
// /(^|[^A-Za-z])[A-Za-z]:[\\/]|(?:^|[^A-Za-z0-9])-+[A-Za-z][A-Za-z0-9._-]*:[\\/]/
// rule without backtracking over long hyphen runs or long name runs.
function hasWindowsDrive(value) {
  for (let colon = value.indexOf(':'); colon !== -1; colon = value.indexOf(':', colon + 1)) {
    if (!codeIsSlash(value.charCodeAt(colon + 1))) continue
    if (colon >= 1 && codeIsLetter(value.charCodeAt(colon - 1))) {
      if (colon === 1 || !codeIsLetter(value.charCodeAt(colon - 2))) return true
    }
    let start = colon
    while (start > 0 && codeIsDriveName(value.charCodeAt(start - 1))) start--
    for (let i = start; i < colon; ) {
      if (value.charCodeAt(i) !== 45) {
        i++
        continue
      }
      let end = i + 1
      while (end < colon && value.charCodeAt(end) === 45) end++
      if (end < colon && codeIsLetter(value.charCodeAt(end))) {
        const before = i === 0 ? -1 : value.charCodeAt(i - 1)
        if (before === -1 || !codeIsAlnum(before) || end - i >= 2) return true
      }
      i = end
    }
  }
  return false
}

// Matches the old /(^|[^A-Za-z0-9])[A-Za-z][A-Za-z0-9+.-]*:\/\// rule in
// one pass over the string so repeated scheme fragments stay linear.
function hasUrlScheme(value) {
  let from = 0
  for (;;) {
    const at = value.indexOf('://', from)
    if (at === -1) return false
    let start = at
    while (start > 0 && isSchemeChar(value[start - 1])) start--
    for (let i = start; i < at; i++) {
      if (!isLetter(value[i])) continue
      if (i === 0 || (!isLetter(value[i - 1]) && !isDigit(value[i - 1]))) return true
    }
    from = at + 3
  }
}

function hasLocalPath(value) {
  const normalized = value.replace(/\\\//g, '/')
  if (hasUrlScheme(normalized)) return true
  if (REVIEW_FILE_SCHEME.test(normalized)) return true
  if (hasLocalRoot(normalized)) return true
  if (normalized.includes('~/')) return true
  if (REVIEW_WINDOWS_UNC.test(value)) return true
  if (hasWindowsDrive(normalized)) return true
  return false
}

const CLOSERS = { ')': '(', ']': '[', '}': '{', '>': '<' }

// Finds where the path ends in a token, before closing punctuation and a :line:column suffix.
function pathEnd(bare) {
  const start = bare.length - bare.replace(OPENING, '').length
  const surplus = {}
  for (const [closer, opener] of Object.entries(CLOSERS)) {
    surplus[closer] = 0
    for (let i = start; i < bare.length; i++) {
      if (bare[i] === closer) surplus[closer]++
      else if (bare[i] === opener) surplus[closer]--
    }
  }
  let end = bare.length
  const stripTail = () => {
    while (end > start) {
      const char = bare[end - 1]
      // A closer that matches an opener in the path, as in [id], belongs to the path.
      if (surplus[char] > 0) surplus[char]--
      else if (!'.,;:!?"\'`'.includes(char)) break
      end--
    }
  }
  stripTail()
  for (let part = 0; part < 2; part++) {
    let digits = end
    while (digits > start && isDigit(bare[digits - 1])) digits--
    if (digits === end) break
    let begin = digits
    // A line range such as :12-20 is one suffix part.
    if (begin > start && bare[begin - 1] === '-') {
      let first = begin - 1
      while (first > start && isDigit(bare[first - 1])) first--
      if (first === begin - 1) break
      begin = first
    }
    if (begin === 0 || bare[begin - 1] !== ':') break
    end = begin - 1
  }
  stripTail()
  return end
}

function hasCodeInLocalPath(value) {
  for (const token of value.split(/\s+/)) {
    if (!token.includes('\u001b') && !token.includes('\u009b')) continue
    const bare = token.replace(TERMINAL_CODE, '')
    if (hasLocalPath(bare)) return true
    if (bare.match(REVIEW_ROOT) === null) continue
    // A code only after the path leaves safe relative paths and /api routes visible.
    const end = pathEnd(bare)
    let removed = 0
    TERMINAL_CODE.lastIndex = 0
    for (const match of token.matchAll(TERMINAL_CODE)) {
      const bareIndex = match.index - removed
      removed += match[0].length
      if (bareIndex < end) return true
    }
  }
  return false
}

function unsafeString(value) {
  if (typeof value !== 'string') return true
  if (value.includes('/Users/')) return true
  if (value.includes('\\')) return true
  if (value.toLowerCase().includes('file:')) return true
  if (value.startsWith('/')) return true
  return false
}

export function isoTimestamp(value) {
  if (unsafeString(value)) return null
  return ISO_TIME.test(value) ? value : null
}

export function issueKey(value) {
  if (unsafeString(value)) return null
  return ISSUE_KEY.test(value) ? value : null
}

export function slug(value) {
  if (unsafeString(value)) return null
  return value.length <= 64 && SLUG.test(value) ? value : null
}

export function modelId(value) {
  if (unsafeString(value)) return null
  if (value.length > 128 || value.includes('..')) return null
  return MODEL.test(value) ? value : null
}

export function smallInt(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function botId(value) {
  if (unsafeString(value)) return null
  if (value.includes('..')) return null
  return BOT_ID.test(value) ? value : null
}

// A known count is a non-negative safe integer. When either half of a change
// count is unknown both are null, while a real zero stays zero.
export function lineCounts(raw) {
  const source = isPlainObject(raw) ? raw : {}
  const additions = smallInt(source.additions)
  const deletions = smallInt(source.deletions)
  if (additions === null || deletions === null) {
    return { additions: null, deletions: null }
  }
  return { additions, deletions }
}

export function enumOf(list) {
  const allowed = new Set(list)
  return (value) => {
    if (unsafeString(value)) return null
    return allowed.has(value) ? value : null
  }
}

export function text(value, max) {
  if (typeof value !== 'string') return null
  const cleaned = cleanString(value)
  if (hasUnsafePath(cleaned)) return null
  if (cleaned.length === 0) return null
  if (cleaned.length <= max) return cleaned
  let cut = cleaned.slice(0, max)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return cut.length === 0 ? null : cut
}

export function reviewText(value, max) {
  if (typeof value !== 'string') return null
  const cleaned = cleanString(value)
  if (hasLocalPath(cleaned)) return null
  if (hasCodeInLocalPath(value)) return null
  const split = value.replace(TERMINAL_CODE, ' ')
  if (split !== value && hasLocalPath(cleanString(split))) return null
  // A one byte CSI loses its leading bracket when controls are cleaned, so expand it.
  const csi = value.replace(/\u009b/g, '\u001b[')
  if (csi !== value && hasLocalPath(cleanString(csi))) return null
  if (cleaned.length === 0) return null
  if (cleaned.length <= max) return cleaned
  let cut = cleaned.slice(0, max)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return cut.length === 0 ? null : cut
}

function httpsHost(value) {
  if (unsafeString(value)) return null
  if (value.trim() !== value) return null
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username !== '' || parsed.password !== '') return null
  if (parsed.port !== '') return null
  const host = parsed.hostname.toLowerCase()
  return HOST.test(host) ? host : null
}

export function httpsUrl(value, hosts) {
  const host = httpsHost(value)
  if (host === null || !hosts.includes(host)) return null
  return new URL(value).href
}

function forgeHostsFor(raw) {
  const hosts = new Set(FORGE_HOSTS)
  if (Array.isArray(raw.repositories)) {
    for (const repo of raw.repositories) {
      if (!isPlainObject(repo) || repo.forge !== 'gitlab') continue
      const host = httpsHost(repo.url)
      if (host !== null) hosts.add(host)
    }
  }
  return [...hosts]
}

function boolOrNull(value) {
  return typeof value === 'boolean' ? value : null
}

function arrayOf(value, max) {
  return Array.isArray(value) ? value.slice(0, max) : null
}

function plainObjects(value, max) {
  const list = arrayOf(value, max)
  return list === null ? null : list.filter(isPlainObject)
}

function mapList(value, mapItem) {
  return value === null ? null : value.map(mapItem)
}

function shapeMergeLine(raw) {
  if (!Array.isArray(raw.mergeLine)) return null
  if (raw.mergeLine.length > MERGE_LINE_MAX) return null
  const status = enumOf(MERGE_LINE_STATUSES)
  const line = []
  for (const item of raw.mergeLine) {
    if (!isPlainObject(item)) return null
    const issue = issueKey(item.issue)
    if (issue === null) return null
    if (!Number.isSafeInteger(item.place) || item.place < 1) return null
    const mergeStatus = status(item.status)
    if (mergeStatus === null) return null
    if (!Number.isSafeInteger(item.pr) || item.pr < 1) return null
    let repository = null
    if (item.repository !== null && item.repository !== undefined) {
      repository = slug(item.repository)
      if (repository === null) return null
    }
    line.push({
      place: item.place,
      status: mergeStatus,
      issue,
      repository,
      pr: item.pr,
      waitingSince: isoTimestamp(item.waitingSince),
    })
  }
  return line
}

function shapeShipped(raw, forgeHosts) {
  if (!Array.isArray(raw.shipped)) return null
  if (raw.shipped.length > SHIPPED_MAX) return null
  const shipped = []
  for (const item of raw.shipped) {
    if (!isPlainObject(item)) return null
    const issue = issueKey(item.issue)
    if (issue === null) return null
    if (!Number.isSafeInteger(item.pr) || item.pr < 1) return null
    const mergedAt = isoTimestamp(item.mergedAt)
    if (mergedAt === null) return null
    const counts = lineCounts(item)
    shipped.push({
      issue,
      title: text(item.title, 200),
      repository: slug(item.repository),
      pr: item.pr,
      url: httpsUrl(item.url, forgeHosts),
      mergedAt,
      additions: counts.additions,
      deletions: counts.deletions,
    })
  }
  return shipped
}

function shapeQuestions(raw) {
  if (!Array.isArray(raw.questions)) return null
  if (raw.questions.length > QUESTIONS_MAX) return null
  const questions = []
  for (const item of raw.questions) {
    if (!isPlainObject(item)) return null
    const id = botId(item.botId)
    if (id === null) return null
    if (!Number.isSafeInteger(item.number) || item.number < 1) return null
    if (!Number.isSafeInteger(item.askCount) || item.askCount < 1) return null
    questions.push({
      botId: id,
      number: item.number,
      title: text(item.title, 200),
      text: text(item.text, 500),
      askCount: item.askCount,
      issue: issueKey(item.issue),
      since: isoTimestamp(item.since),
    })
  }
  return questions
}

export function shapeStatus(raw) {
  if (!isPlainObject(raw) || raw.schemaVersion !== 1) return null

  const feature = enumOf(FEATURE_NAMES)
  const features = Array.isArray(raw.features)
    ? raw.features
        .slice(0, 20)
        .map(feature)
        .filter((item) => item !== null)
    : null
  const stage = enumOf(STAGES)
  const status = enumOf(STATUSES)
  const forge = enumOf(['github', 'gitlab'])
  const mergeMode = enumOf(['auto', 'onApproval', 'never'])
  const kind = enumOf(['impl', 'idea'])
  const queueType = enumOf(['approve-merge', 'decision'])
  const reviewRoute = enumOf(['bot', 'worker-fallback'])
  const reviewVerdict = enumOf(['approved', 'changes-requested'])
  const sweepName = enumOf(SWEEP_NAMES)
  const sweepStatus = enumOf(['ok', 'failed', 'running', 'skipped'])
  const recentType = enumOf(['worker_start', 'merged', 'action'])
  const sourceName = enumOf(['factory-files', 'orca', 'orca-questions', 'linear', 'forge'])
  const sourceState = enumOf(['ok', 'failed', 'not-requested'])

  const factoryRaw = isPlainObject(raw.factory) ? raw.factory : {}
  const limitsRaw = isPlainObject(raw.limits) ? raw.limits : {}
  const forgeHosts = forgeHostsFor(raw)
  const ownerQueueHosts = [...new Set([...OWNER_QUEUE_HOSTS, ...forgeHosts])]

  const intakePauseSupported =
    isPlainObject(raw.factory) && Object.prototype.hasOwnProperty.call(raw.factory, 'intakePause')
  let intakePause = null
  if (intakePauseSupported && factoryRaw.intakePause !== null) {
    const pauseRaw = isPlainObject(factoryRaw.intakePause) ? factoryRaw.intakePause : {}
    intakePause = {
      owner: text(pauseRaw.owner, 200),
      reason: text(pauseRaw.reason, 200),
      setAt: isoTimestamp(pauseRaw.setAt),
      expiresAt: isoTimestamp(pauseRaw.expiresAt),
    }
  }

  const factory = {
    enabled: boolOrNull(factoryRaw.enabled),
    templateCommit: slug(factoryRaw.templateCommit)?.slice(0, 12) ?? null,
    intakePauseSupported,
    intakePause,
  }

  const limits = {
    slots: smallInt(limitsRaw.slots),
    slotsUsed: smallInt(limitsRaw.slotsUsed),
    held: smallInt(limitsRaw.held),
    maxHeld: smallInt(limitsRaw.maxHeld),
    stageTimeoutMinutes: smallInt(limitsRaw.stageTimeoutMinutes),
    ciWaitMaxMinutes: smallInt(limitsRaw.ciWaitMaxMinutes),
    maxAttempts: smallInt(limitsRaw.maxAttempts),
  }

  const repositories = mapList(plainObjects(raw.repositories, 50), (repo) => ({
    name: text(repo.name, 120),
    slug: slug(repo.slug),
    forge: forge(repo.forge),
    url: httpsUrl(repo.url, forgeHosts),
    mergeMode: mergeMode(repo.mergeMode),
  }))

  const claims = mapList(plainObjects(raw.claims, 200), (claim) => {
    const issue = issueKey(claim.issue)
    const blockedRaw = isPlainObject(claim.blockedBy) ? claim.blockedBy : {}
    const reviewRaw = isPlainObject(claim.review) ? claim.review : {}
    const prRaw = isPlainObject(claim.pr) ? claim.pr : {}
    const workerRaw = isPlainObject(claim.worker) ? claim.worker : {}
    const workspaceRaw = isPlainObject(claim.workspace) ? claim.workspace : {}
    const expectedBranch = issue ? `factory/${issue}` : null
    const branch =
      expectedBranch !== null && typeof workspaceRaw.branch === 'string' && workspaceRaw.branch === expectedBranch
        ? expectedBranch
        : null
    const skipped = Array.isArray(claim.skipped)
      ? claim.skipped
          .slice(0, 20)
          .map(slug)
          .filter((item) => item !== null)
      : []

    return {
      issue,
      title: text(claim.title, 200),
      issueUrl: httpsUrl(claim.issueUrl, ISSUE_HOSTS),
      kind: kind(claim.kind),
      repository: slug(claim.repository),
      stage: stage(claim.stage),
      status: status(claim.status),
      statusReason: text(claim.statusReason, 120),
      needsOwner: boolOrNull(claim.needsOwner),
      ownerAction: text(claim.ownerAction, 120),
      attempts: smallInt(claim.attempts),
      skipped,
      startedAt: isoTimestamp(claim.startedAt),
      stageStartedAt: isoTimestamp(claim.stageStartedAt),
      lastProgressAt: isoTimestamp(claim.lastProgressAt),
      waitingSince: isoTimestamp(claim.waitingSince),
      timeoutAt: isoTimestamp(claim.timeoutAt),
      blockedBy: {
        pr: smallInt(blockedRaw.pr),
        issue: issueKey(blockedRaw.issue),
      },
      review: {
        route: reviewRoute(reviewRaw.route),
        verdict: reviewVerdict(reviewRaw.verdict),
        approved: boolOrNull(reviewRaw.approved),
        waitUntil: isoTimestamp(reviewRaw.waitUntil),
      },
      pr: {
        number: smallInt(prRaw.number),
        url: httpsUrl(prRaw.url, forgeHosts),
        state: text(prRaw.state, 40),
        checks: text(prRaw.checks, 40),
        ...lineCounts(prRaw),
      },
      worker: {
        role: slug(workerRaw.role),
        live: boolOrNull(workerRaw.live),
        model: modelId(workerRaw.model),
      },
      workspace: {
        name: slug(workspaceRaw.name),
        branch,
      },
    }
  })

  const ownerQueue = mapList(plainObjects(raw.ownerQueue, 50), (item) => ({
    type: queueType(item.type),
    issue: issueKey(item.issue),
    title: text(item.title, 200),
    since: isoTimestamp(item.since),
    url: httpsUrl(item.url, ownerQueueHosts),
  }))

  const sweeps = mapList(plainObjects(raw.sweeps, 10), (sweep) => ({
    name: sweepName(sweep.name),
    enabled: boolOrNull(sweep.enabled),
    lastRunAt: isoTimestamp(sweep.lastRunAt),
    lastStatus: sweepStatus(sweep.lastStatus),
  }))

  const recent = mapList(plainObjects(raw.recent, 20), (item) => ({
    time: isoTimestamp(item.time),
    issue: issueKey(item.issue),
    type: recentType(item.type),
    stage: stage(item.stage),
  }))

  const sources = mapList(plainObjects(raw.sources, 10), (source) => ({
    name: sourceName(source.name),
    state: sourceState(source.state),
    readAt: isoTimestamp(source.readAt),
    message: text(source.message, 120),
  }))

  const actionsRaw = isPlainObject(raw.actions) ? raw.actions : {}

  return {
    schemaVersion: 1,
    generatedAt: isoTimestamp(raw.generatedAt),
    features,
    actions: {
      approve: actionsRaw.approve === true,
    },
    mergeLine: shapeMergeLine(raw),
    questions: shapeQuestions(raw),
    shipped: shapeShipped(raw, forgeHosts),
    factory,
    limits,
    repositories,
    claims,
    ownerQueue,
    sweeps,
    recent,
    sources,
  }
}
