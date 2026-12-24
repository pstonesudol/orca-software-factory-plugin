# Software Factory plugin for Orca

A read-only, desktop-only Orca plugin that shows Software Factory tickets, the stage each one is in and who is working on it.

The plugin contributes one HTML panel and a small background worker. The worker runs the factory's own read-only status command, `~/.orca/software-factory/bin/status.sh --json`, by full path with fixed arguments, and passes an allow-listed snapshot to the panel. The panel shows a six step factory line at the top and the ticket list below it, grouped as Needs you, Stuck or at risk, Working, Waiting and a collapsed Done group, with a repository filter and the Refresh button. It never approves, merges, retries, labels or releases anything.

## What the worker does

- It runs only `status.sh`, resolved from `os.homedir()` as `<home>/.orca/software-factory/bin/status.sh`, with the fixed argument `--json`, no shell, a 20 second time limit and a 1 MB output limit.
- It builds the child environment from scratch: `HOME`, `TMPDIR` and a `PATH` made from fixed folders that exist, including `/opt/homebrew/bin`, `/usr/local/bin`, `/Applications/Orca.app/Contents/Resources/bin`, `<home>/Applications/Orca.app/Contents/Resources/bin` and the usual system folders. This keeps `jq`, `gh` and `orca` findable even when a plugin worker does not inherit a shell search path.
- It never runs two reads at once. A second read joins the open run instead of starting another child, and a timed-out or oversized read holds that run until the child has closed, with a bounded fallback. The child runs in its own process group so a kill reaches its children too. The last good snapshot stays in memory, and a failed or incomplete read keeps it so the panel can mark it stale or show unreadable sections as unavailable.
- Each failure has its own state: `missing-command`, `bad-output`, `timed-out` and `unsupported-version`.
- The result goes through an allow-list. Prompts, agent messages, tool input, terminal text, worker specs, raw log text, merge logs, tokens and full file paths are never copied to the panel.
- The page renders every string as text, blocks outside content with a Content-Security-Policy meta, and opens only `https` links to Linear and the configured code hosts through Orca's external link host call.
- It uses no third-party package, makes no network call, requests no Orca capability and writes nothing.

A `trusted-worker` runs as a plain Node process with the owner's own account access on the machine, not inside a restricted sandbox. Keep that in mind when reviewing changes to `worker/`.

## Status bar item

The plugin adds one small item to Orca's status bar, named `factory-status`. It starts with the plain text `Factory`, which carries no digits, and the worker updates it after each read and every 60 seconds. A fresh read shows used slots, all slots and how many tickets need the owner, such as `Factory 9/10, 2 need you` (or `1 needs you`), and shows a real zero as `0 need you` only when every unfinished claim's owner flag was read. A read that is out of date shows `Factory stale`, a read with unreadable limits or claims, or an unfinished claim whose owner flag is missing, shows `Factory status incomplete`, and a missing read with no earlier snapshot shows `Factory status unavailable`; the stale, incomplete and unavailable wording never shows a digit, so out of date or missing data never shows a made-up zero. A released or done claim may carry a null owner flag and does not make the status incomplete. Because the worker runs `status.sh --json` without `--remote`, the plugin cannot know whether a released ticket has the needs-human label, so such a ticket is not counted. Pressing the item runs the plugin's declarative `software-factory.showPanel` command, whose `sidebar.right.toggle` action asks Orca to toggle the right sidebar where the plugin's panel lives. Orca's host typings have no action that opens a specific side panel, so a press when the right sidebar is already open closes it and does not select this panel; the real click and that toggle behavior are checked inside Orca in DEV-566. The click never reaches the worker and the plugin still declares no Orca capability.

To look at the item while developing on a machine with Orca, with the plugin loaded as a development folder, run `orca plugin shot <plugin-key> --status-bar`.

## What is here

| Path | Purpose |
| --- | --- |
| `orca-plugin.json` | Plugin manifest: id `software-factory`, execution profile `trusted-worker`, worker entry `worker/index.mjs`, one HTML panel, one declarative command, one status bar item, no capabilities. |
| `worker/index.mjs` | Small worker entry: single-flight reads, in-memory last good snapshot, panel request handlers, one `status.changed` post, the timer and status bar updates. |
| `worker/status-bar.mjs` | Pure status bar wording from the payload and a passed-in clock, with no I/O. |
| `worker/run-status.mjs` | Resolves the status command, builds the clean environment, runs `status.sh --json` with limits and classifies the outcome. |
| `worker/shape.mjs` | Output allow-list that rebuilds the status snapshot field by field. |
| `panel/index.html` | Read-only panel with a strict Content-Security-Policy and text-only rendering: factory line, grouped ticket list, repository filter, Refresh, and demo snapshot. |
| `scripts/validate-manifest.mjs` | Dependency-free manifest checker used by CI. |
| `tests/fake-dom.mjs` | Small dependency-free DOM stub so the panel script runs under `node --test`. |
| `tests/manifest.test.mjs` | Node test that checks the manifest, worker imports and panel constraints. |
| `tests/panel.test.mjs` | Node tests for the panel view model and rendered states on invented status data. |
| `tests/run-status.test.mjs` | Node tests with a fake child process, file stat and clock. |
| `tests/shape.test.mjs` | Node tests for the output allow-list, using invented fixture data. |
| `tests/status-bar.test.mjs` | Node tests for the status bar wording, tone, clamping and stale or missing states. |
| `tests/status-bar-worker.test.mjs` | Node tests for the worker timer refresh and `deactivate` cleanup. |
| `tests/status-bar-kit.test.mjs` | Plugin test kit tests for the status bar host call, skipped when `orca/testing` cannot resolve. |
| `tests/fixtures/status-sample.json` | Invented version 1 payload with hostile values the shaper must drop. |
| `.github/workflows/ci.yml` | Runs the `validate` and `test` checks on pull requests and pushes to `main`. |
| `SECURITY.md` | Security notes and how to report a problem. |
| `LICENSE` | MIT license. |

## Run the checks locally

With Orca installed, run the official validator and the plugin test runner from the repository root:

```sh
orca plugin validate .
orca plugin test .
```

The same two checks can run without the Orca app, which is what CI does on a clean GitHub runner:

```sh
node scripts/validate-manifest.mjs
node --test tests/
```

The `validate` job uses `scripts/validate-manifest.mjs` instead of the official `orca plugin validate` because GitHub runners do not have the Orca app installed. The script checks the manifest shape and limits, the plugin id and execution profile, the worker `main` entry and that each panel entry exists and is a plain HTML file. It is a useful check but not the official validator, so run `orca plugin validate .` on a machine with Orca before pushing.

There is no linter and no type check in this repository: there is no TypeScript, no `package.json` and no dependency to run them with, and this plugin keeps it that way.

## Smoke test in Orca

Load the plugin folder as a development plugin and call the worker the way a panel does:

```sh
orca plugin dev load .
orca plugin dev request . status.read
orca plugin logs local.software-factory
```

The request answers with a state such as `ok`, `missing-command`, `timed-out`, `bad-output` or `unsupported-version`, and leaks no path or command output. The log shows only the state, the reason and the duration in milliseconds. Re-run `orca plugin dev load .` with `--approve <fingerprint>` when Orca asks for approval.

To preview the panel while developing, run `orca plugin dev watch .`. Orca will ask for approval before loading the panel. The demo view at `panel/index.html?demo=1` uses one frozen, invented snapshot for screenshots and works without Orca; opening `panel/index.html` directly over `file://` also enters demo mode because a local file cannot reach a worker. The demo snapshot covers all five groups and every step of the factory line, and the repository filter works in demo mode while Refresh stays disabled. The panel tests in `tests/panel.test.mjs` run against invented status data with the small DOM stub in `tests/fake-dom.mjs`, with no dependency or `package.json`.

## License

MIT. See `LICENSE`.
