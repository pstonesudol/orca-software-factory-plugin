// Worker for the throwaway Software Factory dashboard probe.
// It runs only the two fixed version probes from probe.mjs, keeps an invented count in
// orca.storage, and updates one status bar item. It reads no factory, Linear or GitHub data.

import { PROBES, runProbe } from './probe.mjs'

export const COUNT_KEY = 'probe-count'
export const STATUS_BAR_ID = 'probe-count'
export const REFRESH_INTERVAL_MS = 15000
export const DEMO_PATH = 'demo/dashboard.sfdemo.json'

let execFileImpl
let active = null

// Test seam. Tests pass a fake runner so no test path spawns a real process.
export function setProbeRunner(runner) {
  execFileImpl = runner
}

function messageOf(error) {
  return error && typeof error.message === 'string' ? error.message : String(error)
}

function normaliseCount(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0
}

export default async function activate(orca) {
  if (active) active.stop()

  let stopped = false
  let timer = null
  let inFlight = null
  const disposables = []
  const state = {
    count: 0,
    results: { orca: { status: 'pending' }, gh: { status: 'pending' } },
    refreshedAt: 0,
  }

  const controller = {
    stop() {
      stopped = true
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
      for (const disposable of disposables) {
        try {
          disposable.dispose()
        } catch {
          // Orca already dropped the registrations.
        }
      }
      disposables.length = 0
      if (active === controller) active = null
    },
  }
  active = controller

  try {
    state.count = normaliseCount(await orca.storage.get(COUNT_KEY))
  } catch (error) {
    orca.log(`could not read the stored count: ${messageOf(error)}`)
    state.count = 0
  }

  function toneFor() {
    const results = Object.values(state.results)
    if (results.some((result) => !result || result.status !== 'found')) return 'warning'
    return 'success'
  }

  function snapshot() {
    return {
      count: state.count,
      refreshedAt: state.refreshedAt,
      probes: Object.keys(PROBES).map((id) => ({
        id,
        command: `${PROBES[id].file} ${PROBES[id].args.join(' ')}`,
        result: state.results[id] ?? { status: 'pending' },
      })),
    }
  }

  async function persistCount() {
    try {
      await orca.storage.set(COUNT_KEY, state.count)
    } catch (error) {
      orca.log(`could not store the count: ${messageOf(error)}`)
    }
  }

  async function updateStatusBar() {
    try {
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ID,
        text: `SF ${state.count}`,
        tone: toneFor(),
      })
    } catch (error) {
      orca.log(`could not update the status bar: ${messageOf(error)}`)
    }
  }

  function runRound() {
    if (inFlight) return inFlight
    const runner = execFileImpl
    inFlight = (async () => {
      const ids = Object.keys(PROBES)
      const results = await Promise.all(
        ids.map(async (id) => {
          try {
            return await runProbe(id, { execFileImpl: runner })
          } catch (error) {
            return { status: 'failed', detail: messageOf(error) }
          }
        }),
      )
      if (stopped) return snapshot()
      const next = {}
      ids.forEach((id, index) => {
        next[id] = results[index]
      })
      state.results = next
      state.refreshedAt = Date.now()
      state.count += 1
      await persistCount()
      if (stopped) return snapshot()
      await updateStatusBar()
      if (stopped) return snapshot()
      try {
        orca.panels.post('probe-status', snapshot())
      } catch (error) {
        orca.log(`could not post the probe snapshot: ${messageOf(error)}`)
      }
      return snapshot()
    })().finally(() => {
      inFlight = null
    })
    return inFlight
  }

  disposables.push(orca.panels.handle('probe-status', () => snapshot()))

  disposables.push(
    orca.panels.handle('open-wide-tab', async () => {
      let context
      try {
        context = await orca.host.call('workspace.readContext')
      } catch (error) {
        const code = error && error.code ? String(error.code) : 'action_failed'
        return {
          status: 'refused',
          code,
          path: DEMO_PATH,
          message: `Orca refused to read the focused workspace (${code}). Open ${DEMO_PATH} by hand in this workspace.`,
        }
      }
      if (!context || typeof context.workspaceId !== 'string' || context.workspaceId.length === 0) {
        return {
          status: 'no-workspace',
          path: DEMO_PATH,
          message: `No focused workspace. Open this checkout in Orca, then press the button again, or open ${DEMO_PATH} by hand.`,
        }
      }
      try {
        await orca.host.call('editor.open', { workspaceId: context.workspaceId, path: DEMO_PATH })
        return {
          status: 'opened',
          path: DEMO_PATH,
          message: `Opened ${DEMO_PATH} in the wide editor tab.`,
        }
      } catch (error) {
        const code = error && error.code ? String(error.code) : 'action_failed'
        return {
          status: 'refused',
          code,
          path: DEMO_PATH,
          message: `Orca refused to open the wide tab (${code}). Open ${DEMO_PATH} by hand in this workspace.`,
        }
      }
    }),
  )

  disposables.push(
    orca.commands.register('software-factory.refresh', async () => {
      await runRound()
      return `Software Factory probe count: ${state.count}`
    }),
  )

  await runRound()
  if (!stopped) {
    timer = setInterval(() => {
      runRound().catch((error) => {
        orca.log(`probe round failed: ${messageOf(error)}`)
      })
    }, REFRESH_INTERVAL_MS)
  }
}

export function deactivate() {
  if (active) active.stop()
  active = null
  execFileImpl = undefined
}
