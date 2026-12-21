# Software Factory plugin for Orca

A read-only, desktop-only Orca plugin that will show Software Factory tickets, the stage each one is in and who is working on it.

This repository is an early start. The plugin currently contributes one placeholder HTML panel and nothing else: there is no worker, it reads no factory files, it has no access to the factory and it requests no Orca capabilities. The repository is private for now.

## What is here

| Path | Purpose |
| --- | --- |
| `orca-plugin.json` | Plugin manifest: id `software-factory`, execution profile `sandboxed-ui`, one HTML panel. |
| `panel/index.html` | Placeholder panel page. Static HTML with no scripts and no external resources. |
| `scripts/validate-manifest.mjs` | Dependency-free manifest checker used by CI. |
| `tests/manifest.test.mjs` | Node test that checks the manifest and placeholder panel. |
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
node --test tests/manifest.test.mjs
```

The `validate` job uses `scripts/validate-manifest.mjs` instead of the official `orca plugin validate` because GitHub runners do not have the Orca app installed. The script checks the manifest shape and limits, the plugin id and execution profile, and that the panel entry exists and is a plain HTML file. It is a useful check but not the official validator, so run `orca plugin validate .` on a machine with Orca before pushing. There is no TypeScript in the plugin yet, so the `validate` job has no type check to run.

To preview the panel in Orca while developing, run `orca plugin dev watch .`. Orca will ask for approval before loading the panel.

## License

MIT. See `LICENSE`.
