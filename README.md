# Software Factory plugin for Orca

A throwaway, desktop-only Orca plugin used to check whether the planned dashboard can work in the Orca desktop app. Every ticket, stage, owner and count shown by the plugin is invented. The plugin reads no factory files, Linear data or GitHub data, and the pull request that adds it is not meant to be merged.

## What is here

| Path | Purpose |
| --- | --- |
| `orca-plugin.json` | Plugin manifest: id `software-factory`, execution profile `trusted-worker`, one HTML panel, one custom editor, one status bar item and one command. |
| `ui/page.html` | Shared page used by both the right side panel and the wide editor tab. Static HTML and inline CSS and JavaScript with no external resources. |
| `worker/main.mjs` | Worker that runs the two probes, keeps the invented count in plugin storage, handles the panel requests and updates the status bar item. |
| `worker/probe.mjs` | Frozen allow-list of `orca --version` and `gh --version`, with a 5 second timeout, no shell and worded results for not found, timed out and failed. |
| `demo/dashboard.sfdemo.json` | Invented demo document that the custom editor is bound to by exact file name. |
| `scripts/validate-manifest.mjs` | Dependency-free manifest checker used by CI. |
| `tests/manifest.test.mjs` | Node test that checks the manifest, shared page and demo document. |
| `tests/probe.test.mjs` | Node test that checks the fixed probe allow-list and result mapping with an injected runner. |
| `tests/worker.test.ts` | Orca test-kit test for the worker requests, commands and status bar updates, with an injected runner. |
| `.github/workflows/ci.yml` | Runs the `validate` and `test` checks on pull requests and pushes to `main`. |
| `SECURITY.md` | Security notes and how to report a problem. |
| `LICENSE` | MIT license. |

## What the plugin asks for

The manifest declares three capabilities:

- `workspace:read` and `workspace:write`, so the panel button can ask the worker to open `demo/dashboard.sfdemo.json` in the wide editor tab through `workspace.readContext` and `editor.open`.
- `storage:own`, so the invented probe count can live in the plugin's own storage and survive a worker restart. Orca refuses `orca.storage` without this capability.

## Run the checks locally

With Orca installed, run the official validator, test runner and static check from the repository root:

```sh
orca plugin validate .
orca plugin test .
orca plugin check .
```

The same checks can run without the Orca app, which is what CI does on a clean GitHub runner:

```sh
node scripts/validate-manifest.mjs
node --test tests/manifest.test.mjs tests/probe.test.mjs
```

The `validate` job uses `scripts/validate-manifest.mjs` instead of the official `orca plugin validate` because GitHub runners do not have the Orca app installed. The script checks the manifest shape and limits, the plugin id and execution profile, and the contributed panels, commands, custom editors, status bar items and new files. It is a useful check but not the official validator, so run `orca plugin validate .` on a machine with Orca before pushing. There is no lint or typecheck step in this repository; the only TypeScript file is `tests/worker.test.ts`, loaded by Orca's own test runner.

## Owner check steps

Load the branch:

```sh
git fetch && git switch factory/DEV-555
orca plugin dev load .
```

Approve the access Orca lists: `workspace:read`, `workspace:write`, `storage:own` and running the worker. `orca plugin dev watch .` streams its logs.

Look at:

1. The Software Factory panel in the right sidebar (`orca plugin open software-factory --panel software-factory`). It should say "Right side panel".
2. The two probe lines for `orca --version` and `gh --version`. Each should show found with a version, not found, or timed out.
3. The status bar count (`SF n`) and that pressing it changes the count.
4. The "Open the wide tab" button. If Orca allows it, the same page opens as a wide tab for `demo/dashboard.sfdemo.json` and says "Wide editor tab". If Orca refuses, the page prints the refusal.
5. Open `demo/dashboard.sfdemo.json` by hand if the button refuses.
6. Switch Orca between a light and a dark theme with both surfaces open.

Remove the plugin:

```sh
orca plugin dev unload .
orca plugin list
```

Then close the pull request and delete the branch.

## Known plugin API limits

- A panel cannot open an editor tab itself. Only the worker can, through `editor.open`, which needs `workspace:write` and a path inside a workspace Orca has focused. The button works when Orca's focused workspace is this checkout, and reports a worded refusal otherwise.
- `editor.open` is desktop only, and so is `statusBar.update`; neither does anything in a browser client.
- A status bar item cannot show a live number on its own. The count moves only while the worker runs, and Orca resets contributed items when it restarts.
- The page gets the document, not a file path or file system, in the editor frame, so the wide tab shows the same invented data rather than anything derived from the file beyond what Orca hands it.

## License

MIT. See `LICENSE`.
