// In-memory state for the Unreleased column: one list read at a time, one
// release at a time, and a gate that uses only the last good list. Nothing is
// written to disk and only fixed handler words are logged.

import { releaseKey } from './release-shape.mjs'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readFailed(shaped) {
  return {
    state: 'read-failed',
    generatedAt: shaped && typeof shaped.generatedAt === 'string' ? shaped.generatedAt : null,
    releaseEnabled: shaped ? shaped.releaseEnabled === true : false,
    blockersComplete: shaped ? shaped.blockersComplete === true : false,
    failedProjects:
      shaped && Array.isArray(shaped.failedProjects) ? shaped.failedProjects.slice() : [],
    tickets: null,
    total: null,
  }
}

function timedOut() {
  return {
    state: 'timed-out',
    generatedAt: null,
    releaseEnabled: false,
    blockersComplete: false,
    failedProjects: [],
    tickets: null,
    total: null,
  }
}

function removeTicket(answer, key) {
  if (!answer || !Array.isArray(answer.tickets)) return answer
  const before = answer.tickets.length
  const tickets = answer.tickets.filter((ticket) => ticket && ticket.key !== key)
  if (tickets.length === before) return answer
  const total =
    typeof answer.total === 'number' && isFinite(answer.total)
      ? Math.max(0, answer.total - (before - tickets.length))
      : tickets.length
  return { ...answer, tickets, total }
}

function successCode(code) {
  return code === 'released' || code === 'already-released'
}

function releaseAnswerFor(result, key) {
  if (!isPlainObject(result)) return { state: 'unclear' }
  const shaped = isPlainObject(result.shaped) ? result.shaped : null
  const details = shaped
    ? {
        ticket: shaped.ticket,
        changed: shaped.changed,
        steps: shaped.steps,
        remainingExcludedLabels: shaped.remainingExcludedLabels,
        remainingExcludedLabelsOmitted: shaped.remainingExcludedLabelsOmitted,
      }
    : {}
  if (result.state === 'ok') {
    if (
      shaped &&
      shaped.ok === true &&
      successCode(shaped.code) &&
      shaped.ticket === key
    ) {
      return { state: shaped.code, ...details }
    }
    return { state: 'unclear' }
  }
  if (result.state === 'command-error') {
    if (!shaped || typeof shaped.code !== 'string') return { state: 'unclear' }
    if (shaped.ok === true || successCode(shaped.code)) return { state: 'unclear' }
    if (shaped.ticket !== null && shaped.ticket !== undefined && shaped.ticket !== key) {
      return { state: 'unclear' }
    }
    return { state: shaped.code, ...details }
  }
  if (result.state === 'timed-out') return { state: 'timed-out' }
  if (result.state === 'missing-command') return { state: 'unsupported' }
  return { state: 'unclear' }
}

export function createReleaseStore(deps = {}) {
  const runList = deps.runReleaseList
  const runRelease = deps.runOwnerRelease
  const featureSupported = deps.featureSupported || (() => true)
  const log = deps.log || (() => {})

  let shutDown = false
  let listAnswer = null
  let lastGoodList = null
  let listInFlight = null
  let listPending = false
  let listGeneration = 0
  let scriptMissing = false
  let releaseRunning = false
  let releaseController = null
  let runCounter = 0
  let runRecord = null

  function writeLog(handler, word, startedAt) {
    const durationMs = Math.max(0, Date.now() - startedAt)
    try {
      log(`${handler} ${word} durationMs ${durationMs}`)
    } catch {
      // Logging must never break a handler.
    }
  }

  function hasFeature() {
    try {
      return featureSupported() === true
    } catch {
      return false
    }
  }

  function listIsReading() {
    return listInFlight !== null || listPending
  }

  function applyListResult(result) {
    if (!isPlainObject(result)) return readFailed(null)
    if (result.state === 'missing-command') {
      scriptMissing = true
      return { state: 'unsupported' }
    }
    if (result.state === 'timed-out') {
      scriptMissing = false
      return timedOut()
    }
    if (result.state === 'aborted') return null
    if (result.state === 'ok' || result.state === 'command-error') {
      scriptMissing = false
      const shaped = isPlainObject(result.shaped) ? result.shaped : null
      if (
        result.state === 'ok' &&
        shaped &&
        shaped.ok === true &&
        shaped.code === 'ok' &&
        Array.isArray(shaped.tickets)
      ) {
        lastGoodList = shaped
        return {
          state: 'ok',
          generatedAt: shaped.generatedAt,
          releaseEnabled: shaped.releaseEnabled === true,
          blockersComplete: shaped.blockersComplete === true,
          failedProjects: Array.isArray(shaped.failedProjects) ? shaped.failedProjects.slice() : [],
          tickets: shaped.tickets.slice(),
          total: shaped.total,
        }
      }
      return readFailed(shaped)
    }
    return readFailed(null)
  }

  function launchList() {
    if (shutDown) return
    if (releaseRunning) {
      listPending = true
      return
    }
    if (listInFlight) return
    if (!hasFeature()) {
      listPending = false
      listAnswer = { state: 'unsupported' }
      return
    }
    if (typeof runList !== 'function') {
      listPending = false
      listAnswer = readFailed(null)
      return
    }
    listPending = false
    const generation = ++listGeneration
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const entry = { generation, controller, overlap: false }
    listInFlight = entry
    const callDeps = controller ? { ...deps, signal: controller.signal } : { ...deps }
    Promise.resolve()
      .then(() => runList(callDeps))
      .catch(() => ({
        state: 'bad-output',
        reason: 'spawn-failed',
        shaped: null,
        schemaVersion: null,
      }))
      .then((result) => {
        if (listInFlight === entry) listInFlight = null
        if (shutDown) return
        if (entry.generation === listGeneration && entry.overlap !== true) {
          const answer = applyListResult(result)
          if (answer !== null) listAnswer = answer
        }
        if (listPending && !releaseRunning) {
          launchList()
        }
      })
  }

  function listStart() {
    const startedAt = Date.now()
    if (shutDown) {
      writeLog('release.list.start', 'unsupported', startedAt)
      return { state: 'unsupported' }
    }
    if (!hasFeature()) {
      listAnswer = { state: 'unsupported' }
      scriptMissing = false
      writeLog('release.list.start', 'unsupported', startedAt)
      return { state: 'unsupported' }
    }
    if (releaseRunning) {
      listPending = true
      writeLog('release.list.start', 'started', startedAt)
      return { state: 'started' }
    }
    if (listInFlight) {
      writeLog('release.list.start', 'started', startedAt)
      return { state: 'started' }
    }
    launchList()
    writeLog('release.list.start', 'started', startedAt)
    return { state: 'started' }
  }

  function releaseGate(input) {
    if (!isPlainObject(input)) return { word: 'bad-input' }
    const keys = Object.keys(input)
    if (keys.length !== 1 || keys[0] !== 'issue') return { word: 'bad-input' }
    const key = releaseKey(input.issue)
    if (key === null) return { word: 'bad-input' }
    if (!hasFeature() || scriptMissing) return { word: 'unsupported' }
    if (releaseRunning) return { word: 'busy' }
    if (!lastGoodList || !Array.isArray(lastGoodList.tickets)) return { word: 'not-listed' }
    const ticket = lastGoodList.tickets.find((item) => item && item.key === key)
    if (!ticket) return { word: 'not-listed' }
    if (lastGoodList.releaseEnabled !== true) return { word: 'switch-off' }
    if (ticket.releasable !== true) return { word: 'not-releasable' }
    return { word: null, key }
  }

  function settleRelease(runId, key, result) {
    if (shutDown) return
    releaseRunning = false
    releaseController = null
    const answer = releaseAnswerFor(result, key)
    if (runRecord && runRecord.runId === runId) {
      runRecord = { running: false, runId, issue: key, answer }
    }
    if (successCode(answer.state)) {
      if (lastGoodList) lastGoodList = removeTicket(lastGoodList, key)
      listAnswer = removeTicket(listAnswer, key)
    }
    listPending = true
    if (!listInFlight) launchList()
  }

  function releaseRun(input) {
    const startedAt = Date.now()
    const gate = releaseGate(input)
    if (gate.word !== null) {
      writeLog('release.run', gate.word, startedAt)
      return { state: gate.word }
    }
    releaseRunning = true
    runCounter += 1
    const runId = 'release-' + String(runCounter)
    if (listInFlight) listInFlight.overlap = true
    listPending = true
    runRecord = { running: true, runId, issue: gate.key, answer: null }
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    releaseController = controller
    const callDeps = { ...deps, issue: gate.key }
    if (controller) callDeps.signal = controller.signal
    const key = gate.key
    Promise.resolve()
      .then(() =>
        typeof runRelease === 'function'
          ? runRelease(callDeps)
          : { state: 'bad-output', reason: 'no-runner', shaped: null, schemaVersion: null },
      )
      .catch(() => ({
        state: 'bad-output',
        reason: 'spawn-failed',
        shaped: null,
        schemaVersion: null,
      }))
      .then((result) => settleRelease(runId, key, result))
    writeLog('release.run', 'started', startedAt)
    return { state: 'started', runId }
  }

  function read() {
    return {
      list: { reading: listIsReading(), answer: listAnswer },
      run: runRecord
        ? {
            running: runRecord.running,
            runId: runRecord.runId,
            issue: runRecord.issue,
            answer: runRecord.answer,
          }
        : null,
    }
  }

  function abort() {
    shutDown = true
    listPending = false
    if (releaseController) {
      try {
        releaseController.abort()
      } catch {
        // An abort that already happened is safe.
      }
      releaseController = null
    }
    if (listInFlight && listInFlight.controller) {
      try {
        listInFlight.controller.abort()
      } catch {
        // An abort that already happened is safe.
      }
    }
  }

  return {
    listStart,
    releaseRun,
    read,
    abort,
  }
}
