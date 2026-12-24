# Security

This plugin reads Software Factory status through the factory's own read-only command. Its manifest uses `execution: "trusted-worker"` with `main: "worker/index.mjs"`, so the plugin runs a plain Node process with the user account's access on the machine. It declares no Orca capabilities (`capabilities` is absent): no workspace, terminal, agent, storage, secret or settings access.

## What the plugin does

- It runs only two fixed commands. The status read is `<home>/.orca/software-factory/bin/status.sh`, resolved from `os.homedir()` as an absolute path, with the fixed argument list `["--json"]`, a 20 second time limit and no shell. The wide tab button runs Orca at `/Applications/Orca.app/Contents/Resources/bin/orca` or `<home>/Applications/Orca.app/Contents/Resources/bin/orca` with the frozen arguments `plugin open pstonesudol.software-factory --editor <plugin folder>/view/software-factory.factoryboard --json`, ignored output, a 10 second time limit and no shell. No panel input, setting or environment variable can change either path or either argument list, and two presses at once run one wide tab command.
- The child process has a 20 second time limit (then `SIGTERM`, then `SIGKILL` after 2 seconds) and a 1 MB output limit on stdout and on stderr. Passing the output limit stops reading, kills the child's process group and reports `bad-output` with reason `output-too-large`.
- The child runs in its own process group, so `SIGTERM` and `SIGKILL` reach `status.sh` and any command it started. A timed-out or oversized read keeps the single flight open until the child has closed, signals the process group even after the leader has exited, and sends the group `SIGKILL` before releasing the single flight, with a 2 second fallback if no close event arrives.
- The child environment is built from scratch with only `PATH`, `HOME` and `TMPDIR`. The search path is a fixed list filtered to folders that exist, and includes `/opt/homebrew/bin` and Orca's own command folder so `jq`, `gh` and `orca` are found reliably.
- Only one read runs at a time. A second request joins the open read, including while a terminated child is still closing. The last good snapshot is kept in memory only, never written to disk, and a read with unreadable `null` lists does not replace it.
- A wide tab open has the same clean environment, runs in its own process group, and has a 10 second timeout that sends `SIGTERM` then `SIGKILL` after 2 seconds with a bounded fallback. It returns only `opened`, `refused`, `missing-command` or `timed-out`, never a path or command output. Two concurrent `tab.open` requests share one command.
- It makes no network call, uses no third-party package, stores no secret, requests no capability and writes no files, labels or comments. Linear and GitHub reads happen inside `status.sh` through the signed-in tools.
- The worker result never carries stdout, stderr, the command line or the resolved path. Worker logs contain only the state, the reason and the duration in milliseconds, and for a wide tab open only the fixed state word.

## Output allow-list and the panel

The worker rebuilds the status snapshot from an explicit allow-list. Unknown fields are dropped. Plain text is cleaned first (whitespace collapsed, control characters removed and trimmed), then checked so an absolute path, a home path (`~/`), a `/Users/` path, a backslash path or a `file:` scheme anywhere in the string cannot pass; timestamps, issue keys, slugs, small integers, enumerated values and `https` URLs are validated field by field. URLs are limited to `https` hosts `linear.app`, `github.com`, `gitlab.com` and the configured self-hosted GitLab hosts listed in the payload's `repositories`, with no credentials.

Ticket titles and every other string from the worker are untrusted. The panel renders them as text nodes, never as markup, and uses a strict Content-Security-Policy meta that blocks images, frames, network connections, forms and external resources. Links are re-checked for an `https` scheme and an allowed host, have no `href` navigation, and open through Orca's external link handler.

The status bar text is built only from counts and fixed words, never from a ticket title, reason string or path, and is capped at 64 characters before it is sent, with the tooltip capped at 256. The stale, incomplete and unavailable texts use fixed words with no digits. `statusBar.update` needs no capability, so the plugin still declares none.

The page asks the worker `surface.read` once at start to learn whether Orca placed it in the side panel or the wide tab, using the request context instead of `window.orca.document` or the window width. A missing or failed answer uses the side panel layout. The wide tab button is shown only in the side panel and sends no input to the worker. Its refusal messages are fixed words. In the wide tab the page asks Orca for its document once so `orca plugin shot --editor` can capture it; it ignores the content and never edits the file.

Ticket details are built from the allow-listed snapshot only. The role list comes from the claim's stage, its skipped list and the factory's fixed stage order, and times use `generatedAt` from the snapshot, never the computer clock. Links reuse the same `https` host check and open through Orca's external link handler; every pull request link uses the configured forge hosts, and any other link renders as plain text.

## First-version limits

- There are no approve, merge, retry, label or release buttons or actions in the panel, the wide tab, the status bar item or the worker.
- The only timer is the 60 second read-only refresh for the status bar item. There is no other polling loop. The wide tab opens only through the one fixed Orca command on an explicit button press, and the plugin performs no write action to the factory of any kind.
- The status bar item's command uses Orca's declarative `sidebar.right.toggle` action because Orca's host typings have no action that opens a specific side panel; pressing it when the right sidebar is already open closes the sidebar and does not select the Software Factory panel. The click inside Orca, including this toggle behavior, and the look of the side panel and wide tab are checked in DEV-566.
- Tests, fixtures and screenshots use invented data only.

## Review rule

This repository is public. Today it has no release-tag ruleset and no `CODEOWNERS` file, and the `main` branch ruleset requires zero approvals, so GitHub does not currently enforce the review or tag protection this rule describes. Any change to `worker/`, the manifest's `execution`, `main` or `capabilities`, or to the command, its arguments, its environment, its search path or its limits, is a security decision that needs the owner's review before it is merged or released. Release tags must be protected before tags are published. For GitHub to enforce this rule, the owner needs to add a tag protection ruleset and a review gate such as `CODEOWNERS` or required review on `main`.

## Reporting a problem

If you find a vulnerability or an unsafe default, for example a way to make the plugin run an unrelated command, leak a credential or show ticket text as clickable HTML, report it privately through this repository's Security tab ("Report a vulnerability") if it is enabled. If it is not, open an issue that says only that you have a security report, without technical detail, and wait for a reply.

Never put tokens, keys or other secrets in the repository, the manifest or the panel.
