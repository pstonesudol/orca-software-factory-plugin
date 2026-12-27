// Output allow-list for ticket-detail.sh JSON. It rebuilds the detail payload
// field by field so paths, prompts, terminal handles, log lines and message
// text can never reach the panel.

import { enumOf, isoTimestamp, issueKey, modelId, slug, smallInt } from './shape.mjs'
import { shapeRemote, shapeReview, shapeSources } from './review-shape.mjs'

const DISPATCH_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const CONTROL = /[\u0000-\u001f\u007f]/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function dispatchId(value) {
  if (typeof value !== 'string' || value.length > 64 || CONTROL.test(value)) return null
  return DISPATCH_ID.test(value) ? value : null
}

export function shapeTicketDetail(raw) {
  if (!isPlainObject(raw) || raw.schemaVersion !== 1) return null

  const running = enumOf(['yes', 'no', 'unknown'])
  const historyState = enumOf(['complete', 'incomplete', 'unknown'])
  const errorCode = enumOf(['factory-unreadable', 'not-found', 'ambiguous'])

  const allSessions = Array.isArray(raw.sessions) ? raw.sessions.filter(isPlainObject) : null
  const sessions =
    allSessions === null
      ? null
      : allSessions.slice(0, 20).map((session) => ({
          dispatchId: dispatchId(session.dispatchId),
          role: slug(session.role),
          stage: slug(session.stage),
          model: modelId(session.model),
          startedAt: isoTimestamp(session.startedAt),
          running: running(session.running),
        }))
  const cut = allSessions === null ? 0 : allSessions.length - sessions.length
  const omittedRaw = smallInt(raw.sessionsOmitted)
  const omitted =
    omittedRaw === null ? (cut > 0 ? cut : null) : smallInt(omittedRaw + cut)

  const historyRaw = isPlainObject(raw.sessionHistory) ? raw.sessionHistory : null
  const errorRaw = isPlainObject(raw.error) ? raw.error : null
  const code = errorRaw ? errorCode(errorRaw.code) : null

  return {
    schemaVersion: 1,
    generatedAt: isoTimestamp(raw.generatedAt),
    issue: issueKey(raw.issue),
    repository: slug(raw.repository),
    stage: slug(raw.stage),
    sessions,
    sessionsOmitted: omitted,
    review: shapeReview(raw),
    remote: shapeRemote(raw),
    sources: shapeSources(raw),
    sessionHistory: {
      state: (historyRaw ? historyState(historyRaw.state) : null) ?? 'unknown',
    },
    error: code ? { code } : null,
  }
}
