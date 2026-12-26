# Software Factory plugin for Orca

A read-only, desktop-only Orca plugin that shows Software Factory tickets, the stage each one is in and who is working on it.

## Getting started

- **What it needs**: Orca 1.4.248 or newer, and an installed Software Factory. The dashed `Factory not installed` box appears only when the status command is missing (`missing-command`) and there is no earlier snapshot; a timeout or unreadable answer shows a different message (see Freshness and dashboard states).
- **Install**: `orca plugin install pstonesudol/orca-software-factory-plugin@v0.1.1`. Orca prints what the plugin may do and the command with `--approve <fingerprint>` to run again.
- **What is new in 0.1.1**:
  - The You box counts only owner tickets.
  - The dashboard says "Handing over" while a ticket changes worker.
  - The dashboard look matches Orca.
- **Open it**: the status bar item and the `Show Software Factory status` command only toggle the right sidebar, where the panel lives (see Status bar item below); they cannot select this panel and close the sidebar if it is already open. To open the panel directly, run `orca plugin open pstonesudol.software-factory`, which shows the panel and opens the right sidebar if it is closed. The wide tab opens from the panel's own button, and the status bar count shows used slots and how many tickets need you.
- **Update**: `orca plugin update pstonesudol.software-factory`.
- **Remove**: `orca plugin uninstall pstonesudol.software-factory`. Opening the wide tab can add a project named `view` (the folder that holds the plugin's view file) to Orca's project list; hide it from the sidebar with `orca repo hide --repo name:view`, which only changes what the sidebar shows, not a file deletion. A development folder loaded with `orca plugin dev load` is removed instead with `orca plugin dev unload <folder>`.

Under a repository filter, the page drops owner queue items it cannot attribute to the chosen repository, counts each dropped issue once, and shows the `N owner queue items are hidden by the repository filter.` note even when the filter leaves nothing active. When the owner queue is not readable while claims are readable, the page says `Owner queue is unavailable` and still shows tickets from the claims; an empty owner queue shows no such message, and when claims are not readable only the `Tickets unavailable` message is shown. A released claim put back in the queue keeps status `requeued` in `worker/shape.mjs`, shows the word `Requeued` and sits in Waiting.

The plugin contributes one HTML panel, one custom editor for the wide tab that reuses the same page file, and a small background worker. The worker runs the factory's own read-only status command, `~/.orca/software-factory/bin/status.sh --json`, by full path with fixed arguments, and passes an allow-listed snapshot to the page. An occasional background `status.sh --json --remote` read fills in ticket titles and ticket links without slowing the first display or the 60 second update. The page shows a seven step factory line at the top and the ticket list below it as compact cards, grouped as Needs you, Stuck or at risk, Working, Waiting and a collapsed Done group, with a repository filter and the Refresh button. Choosing a ticket title shows its details: what the owner needs to do, safe links, the roles in factory order with current and estimated times, workspace and branch. In the side panel the details replace the list and a Back to the list button returns to it; in the wide tab the list and details sit side by side. The side panel also has an Open the wide tab button that asks the worker to run one fixed Orca command. It never approves, merges, retries, labels or releases anything.

## Theme, look and density

Both screens are HTML and use Orca's frame tokens: every `--sf-*` token reads an `--orca-` token with a fallback, so the page follows the owner's active theme, including a theme from a plugin, and changes with it without a reload or a `theme` listener. The page uses the `light`/`dark` class and the `--orca-` values Orca writes into its frame; `orca-plugin.json` gains no capability and keeps the same `engines.orca` bound. The only plugin-owned colours are success (`--sf-ok`, `#166534` light and `#86efac` dark) and warning (`--sf-warn`, `#854d0e` light and `#fbbf24` dark), because Orca passes no success or warning token to a frame; the values copy Orca's own tones and are darkened for light themes so they still reach 4.5 to 1 on a grey Tokyo Night canvas. Errors use `--sf-danger` (from `--orca-destructive`) with a word next to the colour; it reaches 4.5 to 1 in the four recorded themes, and other plugin themes cannot be guaranteed. There is no green title and there are no blue link accents.

Links use the foreground colour with an underline on hover and focus and a small external-link arrow marker, never `--orca-primary`, which is only a solid fill with `--orca-primary-foreground` on it. Muted text sits only on the page background. On ticket cards, meta, quiet and status text use `--sf-card-muted`, which is `--orca-card-foreground` in light themes and `--orca-muted-foreground` in dark themes, and hover or selected cards use `--sf-hover-text`; success, warning and danger words keep their tones and also reach 4.5 to 1 on the card, hover and selected fills. Every coloured meaning keeps its word next to it, the selected ticket title carries `aria-current` and an inset bar with heavier title weight so selection is never shown by colour alone, hover and selected cards change their border to `--sf-hover-text` as well as their fill, focus outlines use `--sf-text` and never `outline: none`, reaching at least 3 to 1 against the page, card, hover and selected fills in all four recorded themes, out of date cards get a dashed `--sf-muted` border as the cue in every theme, and stale hover and selected cards keep their distinct fill, border and inset bar, and every text and background pair the page uses, including hover, selected, disabled and out of date states, reaches 4.5 to 1 in Orca default light and dark and Tokyo Night light and dark. `tests/theme.test.mjs` derives the states from the page styles and computes their contrast from `tests/fixtures/themes.json`; the Tokyo Night values come from the installed `stablyai.orca-tokyo-night-theme` 1.0.0 theme files, while the Orca default values are the fallback palette recorded in that fixture, whose card, accent and destructive values were not checked against the installed Orca app. Other plugin themes cannot be guaranteed, because their colours are not ours.

In the wide tab the list and details columns each keep a fixed `1fr` share, so the DEV-692 column board can replace the `.list-pane` region without touching the header, details or view model. Each ticket is a card with a `--sf-border` outline, `--sf-radius` corners, a `--sf-card` fill, 6px by 8px padding and a 6px gap to the next card, keeping the title on the first line and the key, project, state and worker on the second. With the default demo data at 1280x720 and nothing selected, the density pass mark is at least 8 tickets fully visible without scrolling, a ticket with a one line title and one meta line at most 48 pixels high, the first ticket starting at most 200 pixels down, all text at least 11 pixels, and long titles wrap rather than being cut off. The 48 pixel limit is for a one line title and one meta line: the card-top line can wrap at narrow widths, and a wrapped title or meta line makes a card taller. The card height for a one line title and one meta line, and the 8-ticket fit, are worked out from the styles, not measured in a browser in this change: 6px top and bottom padding, the 1px border, the 13px title line at 1.35 and the 11px meta line at 1.25 with a 1px gap come to about 46 pixels per card, and 8 cards with 7 gaps of 6px come to about 410 pixels, fitting in 720 pixels below a 200 pixel start. Browser checks were not run for the cards in this change: the 48 pixel height, the 8-ticket fit, the 320 pixel width and keyboard behaviour remain not run, and the layout keeps the same wrapping rules at 320 pixels.

## What the worker does

- For status reads it runs only `status.sh`, resolved from `os.homedir()` as `<home>/.orca/software-factory/bin/status.sh`. The fast read uses the fixed argument `--json` with no shell, a 20 second time limit and a 1 MB output limit. It is used for the first display, Refresh and the 60 second timer.
- The background title read uses the same full path, fixed arguments `--json --remote`, clean environment, no shell, a 1 MB output limit and the same process clean-up, with a 60 second time limit. It runs once after the first good fast read, again when a fast read shows a ticket key whose title is unknown and that key was not in an earlier completed attempt, and otherwise at most every 5 minutes, never more than one at a time and at most one attempt per minute. It takes only `title` and `issueUrl` (claims) or `title` and `url` (owner queue) per ticket key into the worker's memory and merges them into later fast reads before posting; stage, counts, needs-you state, limits, sources and freshness always come from the fast read. A failed or timed-out title read keeps titles already known and changes nothing else. There is no new timer; the 5 minute check happens on the 60 second fast read. Titles refresh about every 5 minutes and can take a minute longer.
- For the wide tab button it runs only the Orca command at `/Applications/Orca.app/Contents/Resources/bin/orca` or `<home>/Applications/Orca.app/Contents/Resources/bin/orca`, with the frozen arguments `plugin open pstonesudol.software-factory --editor <plugin folder>/view/software-factory.factoryboard --json`, no shell, no page input, ignored output, a 10 second time limit and the same clean environment as the status read. Two presses at once run one command. It returns only `opened`, `refused`, `missing-command` or `timed-out`, never a path or command output.
- It serves `surface.read` so the page knows from Orca's request context whether it is in the side panel or the wide tab, instead of guessing from `window.orca.document`.
- It builds the child environment from scratch: `HOME`, `TMPDIR` and a `PATH` made from fixed folders that exist, including `/opt/homebrew/bin`, `/usr/local/bin`, `/Applications/Orca.app/Contents/Resources/bin`, `<home>/Applications/Orca.app/Contents/Resources/bin` and the usual system folders. This keeps `jq`, `gh` and `orca` findable even when a plugin worker does not inherit a shell search path.
- It never runs two fast reads at once. A second fast read joins the open run instead of starting another child, and a timed-out or oversized read holds that run until the child has closed, with a bounded fallback. The background title read is single flight in the same way, so a fast read and the background title read can overlap but two title reads never do. Each child runs in its own process group so a kill reaches its children too. The last good snapshot and the remembered titles stay in memory only, and a failed or incomplete fast read keeps the last good snapshot so the panel can mark it stale or show unreadable sections as unavailable. A ticket whose title is still unknown shows its key with no "No title" line, in the side panel and the wide tab.
- Each failure has its own state: `missing-command`, `bad-output`, `timed-out` and `unsupported-version`.
- The result goes through an allow-list. Prompts, agent messages, tool input, terminal text, worker specs, raw log text, merge logs, tokens and full file paths are never copied to the panel.
- The page renders every string as text, blocks outside content with a Content-Security-Policy meta, and opens only `https` links to Linear and the configured code hosts through Orca's external link host call. Any other link shows as plain text. For the wide tab, the side panel button shows fixed refusal messages for a refused or failed open, a missing Orca command, or no answer in time, and in the wide tab the page asks Orca for its document once so `orca plugin shot --editor` can capture it.
- It uses no third-party package, makes no network call itself, requests no Orca capability and writes nothing. Only the background `--remote` title read reaches Linear and GitHub through the signed-in tools on the owner's machine; the fast read uses only local factory files and local Orca.

A `trusted-worker` runs as a plain Node process with the owner's own account access on the machine, not inside a restricted sandbox. Keep that in mind when reviewing changes to `worker/`.

## Status bar item

The plugin adds one small item to Orca's status bar, named `factory-status`. It starts with the plain text `Factory`, which carries no digits, and the worker updates it after each read and every 60 seconds. A fresh read shows used slots, all slots and how many tickets need the owner, such as `Factory 9/10, 2 need you` (or `1 needs you`), and shows a real zero as `0 need you` only when every unfinished claim's owner flag was read. A read that is out of date shows `Factory stale`, a read with unreadable limits or claims, or an unfinished claim whose owner flag is missing, shows `Factory status incomplete`, and a missing read with no earlier snapshot shows `Factory status unavailable`; the stale, incomplete and unavailable wording never shows a digit, so out of date or missing data never shows a made-up zero. A released or done claim may carry a null owner flag and does not make the status incomplete. The status bar is built from fast reads only: the background `--remote` read supplies titles and links and is never used for its counts. Because the fast read runs `status.sh --json` without `--remote`, the plugin cannot know whether a released ticket has the needs-human label, so such a ticket is not counted. Pressing the item runs the plugin's declarative `software-factory.showPanel` command, whose `sidebar.right.toggle` action asks Orca to toggle the right sidebar where the plugin's panel lives. Orca's host typings have no action that opens a specific side panel, so a press when the right sidebar is already open closes it and does not select this panel; the real click and that toggle behavior are checked inside Orca in DEV-566. The click never reaches the worker and the plugin still declares no Orca capability.

To look at the item while developing on a machine with Orca, with the plugin loaded as a development folder, run `orca plugin shot <plugin-key> --status-bar`.

## Freshness and dashboard states

The panel header is sticky and shows the last update time on every screen, in the side panel, in the wide tab and in the details view. Its measured height is written to `scroll-padding-top` on the page root on render, resize and header resize, so a focused link or button scrolled into view by keyboard navigation is never hidden behind the header, including when the status text wraps to two lines at 320 pixels. It uses the shown snapshot's `generatedAt`, falling back to its matching `readAt`, and shows `Last update time unknown` when neither is usable. A failed attempt's own time is never shown as the last update. The time is local time plus age, with the date added when it is not today; demo mode shows the sample time with no age so screenshots stay stable.

Data is marked out of date at once when a failed read shows the last good snapshot, when the snapshot is more than 10 minutes old or its time is unknown, or when the worker cannot be reached while a snapshot is still on screen. The 10 minutes matches `STALE_AFTER_MS` in `worker/status-bar.mjs` and is repeated in `panel/index.html` because the inline page cannot import it; a test checks the two match. Out of date reads `Out of date` in the warning color, adds a banner with the reason and the data time (saying `The last update time is unknown.` when the time is unknown, never claiming an age), mutes the line and mutes ticket card text where `--sf-card-muted` differs from the fresh card text, marks every ticket card with a dashed `--sf-muted` border so out of date cards stay distinct in light themes too, removes the active-step highlight, hides `so far` durations, and keeps links and buttons working. A 30 second timer updates the header, status line, notices and stale styling without rebuilding the list, so focus and open groups stay put, and the `role=status` text is written only when it changed so screen readers do not repeat an unchanged line. Demo mode skips only the age rule.

Sources with state `failed` are named in the footer by label: `Factory files`, `Orca`, `Linear`, `GitHub or GitLab` or `Unknown source`. A `not-requested` source such as `linear` or `forge` without `--remote` is normal and never reported, raw messages are never shown, and a null `sources` list says `Source information is missing.` A failed source in an otherwise good read marks the status line `Factory status is incomplete` in the warning color without making the data old.

The three distinct states are `Factory not installed` (state `missing-command`, a dashed empty box when there is no last good snapshot, otherwise its reason appears in the out-of-date banner above the ticket cards, which carry the dashed out-of-date border), `Factory is off` (`factory.enabled` false, a solid warning banner, with any claims still shown below), and `Nothing active` (the factory is on with readable claims and owner queue and no active work, a neutral box; the repository filter can narrow it to `Nothing active in this repository.`). A null `factory.enabled` says `Cannot tell whether the factory is on.` and is not treated as off. A failed read or an unreachable worker keeps the last snapshot already on screen marked old with the failure as the reason, even when a restarted worker sends no `lastGood`; the bare error only appears when there is no snapshot at all. A first load shows only `Reading factory status...`, and a refresh keeps the last update time and old marking until the answer arrives.

## What is here

| Path | Purpose |
| --- | --- |
| `orca-plugin.json` | Plugin manifest: id `software-factory`, execution profile `trusted-worker`, worker entry `worker/index.mjs`, one HTML panel, one custom editor for the wide tab, one declarative command, one status bar item, no capabilities. |
| `worker/index.mjs` | Small worker entry: single-flight fast reads, single-flight background title refresh and wide tab opens, in-memory last good snapshot and remembered titles, panel request handlers (`status.read`, `status.refresh`, `surface.read`, `tab.open`), `status.changed` posts, the timer and status bar updates. |
| `worker/open-tab.mjs` | Fixed Orca command, arguments, search locations and timeout for opening the wide tab, with an injectable runner and injectable clock. |
| `worker/status-bar.mjs` | Pure status bar wording from the payload and a passed-in clock, with no I/O. |
| `worker/run-status.mjs` | Resolves the status command, builds the clean environment, runs `status.sh --json` (and `status.sh --json --remote` with its 60 second limit) with limits and classifies the outcome. |
| `worker/titles.mjs` | Pure, import-free in-memory title store and timing policy for the background `--remote` read: remember, apply, and when to attempt. |
| `worker/shape.mjs` | Output allow-list that rebuilds the status snapshot field by field. |
| `panel/index.html` | Read-only side panel and wide tab page with a strict Content-Security-Policy and text-only rendering: sticky header with the last update time, out-of-date and state notices, factory line, grouped ticket cards with count badges, ticket details, repository filter, Refresh, wide tab button, and demo snapshot with state variants including `no-title`. Styled from Orca's `--orca-` theme tokens with fallbacks for demo mode and older Orca. |
| `view/software-factory.factoryboard` | Small file opened in the custom editor so the same page renders as the wide tab. |
| `scripts/validate-manifest.mjs` | Dependency-free manifest checker used by CI, including the custom editor contribution. |
| `scripts/preview-server.mjs` | Development-only static preview server using Node built-ins only, bound to `127.0.0.1`; serves only `panel/` read-only for demo captures, refuses `.git`, `.orca`, other worktree paths, symlinks that leave `panel/` and Host headers other than `localhost` or `127.0.0.1`, and is never loaded or referenced by the plugin. |
| `tests/fake-dom.mjs` | Small dependency-free DOM stub so the panel script runs under `node --test`. |
| `tests/preview-server.test.mjs` | Node tests for the preview server's Host header check and its refusals of `.git`, `.orca`, other worktree paths and escaping symlinks. |
| `tests/manifest.test.mjs` | Node test that checks the manifest, custom editor, worker imports, panel constraints and that the preview server stays development-only. |
| `tests/panel.test.mjs` | Node tests for the panel view model, details, roles, times, links, surface layouts, demo parameters and rendered states on invented status data. |
| `tests/open-tab.test.mjs` | Node tests for the fixed wide tab command, its failures, `surface.read` and single-flight `tab.open`. |
| `tests/run-status.test.mjs` | Node tests with a fake child process, file stat and clock, for both the fast and the `--remote` read. |
| `tests/titles.test.mjs` | Node tests for remembering titles and links, merging them into a snapshot and the attempt timing rules. |
| `tests/title-refresh.test.mjs` | Worker tests with a fake status command and clock for the background title refresh, its failures, single-flight rule and attempt spacing. |
| `tests/shape.test.mjs` | Node tests for the output allow-list, using invented fixture data. |
| `tests/status-bar.test.mjs` | Node tests for the status bar wording, tone, clamping and stale or missing states. |
| `tests/status-bar-worker.test.mjs` | Node tests for the worker timer refresh and `deactivate` cleanup. |
| `tests/status-bar-kit.test.mjs` | Plugin test kit tests for the status bar host call, skipped when `orca/testing` cannot resolve. |
| `tests/theme.test.mjs` | Node tests that every `--sf-*` token reads an `--orca-` token with a fallback, that no text uses `--orca-primary`, and that every text and background pair the page uses reaches 4.5 to 1 in Orca default light and dark and Tokyo Night light and dark. |
| `tests/fixtures/themes.json` | Four recorded token sets for those contrast tests (Orca default light and dark, Tokyo Night light and dark), each with a comment naming where its values came from; the comments note that the Orca default card, accent and destructive values were not checked against the installed app. |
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

The `validate` job uses `scripts/validate-manifest.mjs` instead of the official `orca plugin validate` because GitHub runners do not have the Orca app installed. The script checks the manifest shape and limits, the plugin id and execution profile, the worker `main` entry, custom editor fields and file names, and that each panel or editor entry exists. It is a useful check but not the official validator, so run `orca plugin validate .` on a machine with Orca before pushing.

There is no linter and no type check in this repository: there is no TypeScript, no `package.json` and no dependency to run them with, and this plugin keeps it that way.

## Smoke test in Orca

Load the plugin folder as a development plugin and call the worker the way a panel does:

```sh
orca plugin dev load .
orca plugin dev request . status.read
orca plugin logs local.software-factory
```

The request answers with a state such as `ok`, `missing-command`, `timed-out`, `bad-output` or `unsupported-version`, and leaks no path or command output. The log shows only the state, the reason and the duration in milliseconds. Re-run `orca plugin dev load .` with `--approve <fingerprint>` when Orca asks for approval.

To preview the panel while developing, run `orca plugin dev watch .`. Orca will ask for approval before loading the panel. The demo view at `panel/index.html?demo=1` uses one frozen, invented snapshot for screenshots and works without Orca; opening `panel/index.html` directly over `file://` also enters demo mode because a local file cannot reach a worker. Add `&surface=editor` to show the wide tab layout in demo mode; the surface parameter is ignored outside demo mode, where the worker reports the real surface. The demo snapshot covers all five groups and every step of the factory line, and the repository filter works in demo mode while Refresh stays disabled. Add `&state=stale`, `&state=source-failed`, `&state=off`, `&state=not-installed`, `&state=nothing-active` or `&state=no-title` to preview each dashboard state without touching a real factory: `stale` renders a timed-out payload with the sample as `lastGood`, `source-failed` fails `factory-files` and `orca`, `off` disables the factory, `not-installed` uses `missing-command` with no `lastGood`, `nothing-active` keeps only done claims and an empty owner queue, and `no-title` clears the title on one claim and one owner queue entry so the key-only rendering shows. Demo mode shows the sample's time with no age suffix and skips the 10 minute rule. The panel tests in `tests/panel.test.mjs` run against invented status data with the small DOM stub in `tests/fake-dom.mjs`, with no dependency or `package.json`.

Demo mode also accepts three parameters for captures, and only in demo mode: `&theme=orca` or `&theme=tokyo` (default `orca`) sets `data-demo-theme` on `<html>` and picks one of the four demo token blocks (`html[data-demo-theme='orca'|'tokyo'].light|.dark`); in real Orca `data-demo-theme` is never set, so the block is inert. Demo mode also adds `light` to `<html>` when neither `light` nor `dark` is present. `&open=<KEY>` opens that ticket's details on load when the key is in the demo snapshot; a key not in the snapshot opens nothing (the hook the wide tab and later detail tabs use). `&width=320` caps the body width so a desktop capture looks like a 320 pixel side panel.

For demo captures, run the dependency-free preview server from the worktree root. It uses Node built-ins only, binds to `127.0.0.1`, serves only the `panel/` folder read-only, refuses `.git`, `.orca`, other worktree paths, symlinks that leave `panel/` and any Host header other than `localhost` or `127.0.0.1`, makes no network call out and is never loaded or referenced by the plugin:

```sh
node scripts/preview-server.mjs 8765
```

The screenshot targets are served by that preview server. Dark means the class `dark` on `<html>` (swap it in with a DOM only eval, no localStorage or cookie, so the page keeps `"themePersists": false`):

| Name | Target | Variants |
| --- | --- | --- |
| `panel-default` | `http://127.0.0.1:8765/panel/index.html?demo=1&width=320` | light, dark, phone |
| `panel-details` | `http://127.0.0.1:8765/panel/index.html?demo=1&width=320&open=ZZ-101` | light, dark |
| `panel-stale` | `http://127.0.0.1:8765/panel/index.html?demo=1&width=320&state=stale` | light, dark, phone |
| `panel-off` | `http://127.0.0.1:8765/panel/index.html?demo=1&width=320&state=off` | light, dark |
| `panel-not-installed` | `http://127.0.0.1:8765/panel/index.html?demo=1&width=320&state=not-installed` | light, dark |
| `panel-nothing-active` | `http://127.0.0.1:8765/panel/index.html?demo=1&width=320&state=nothing-active` | light, dark, phone |
| `panel-tokyo` | `http://127.0.0.1:8765/panel/index.html?demo=1&width=320&theme=tokyo` | light, dark |
| `board-default` | `http://127.0.0.1:8765/panel/index.html?demo=1&surface=editor` | light, dark |
| `board-details` | `http://127.0.0.1:8765/panel/index.html?demo=1&surface=editor&open=ZZ-101` | light, dark |
| `board-stale` | `http://127.0.0.1:8765/panel/index.html?demo=1&surface=editor&state=stale` | light, dark |
| `board-tokyo` | `http://127.0.0.1:8765/panel/index.html?demo=1&surface=editor&theme=tokyo` | light, dark |
| `reference-orca-light` | `.orca/shots/orca-reference-light.png` | light |
| `reference-orca-dark` | `.orca/shots/orca-reference-dark.png` | light |

Phone variants are the harness's 390x844 mobile viewport; the `width=320` cap stays on, which is the 320 pixel case. The two reference entries are a picture of Orca's own controls drawn by Orca from a throwaway components panel outside this repository with the same invented tickets, captured with `orca plugin shot <dir> --theme light|dark --width 320`; `.orca/` is gitignored. Real `orca plugin shot` captures of this plugin show the owner's private ticket titles, so they are for checking only and never committed, attached or uploaded. No pictures are needed in the pull request: on 26 December 2026 the owner chose to look at the design in real Orca instead, which replaces the earlier picture requirement; the screenshot targets above stay available for development checks. The pull request lists the owner's checks that need real Orca (overall look beside the real sidebar, one theme switch, one press of the wide tab button, one ticket link and one pull request link, a short keyboard pass) as still to do.

## License

MIT. See `LICENSE`.
