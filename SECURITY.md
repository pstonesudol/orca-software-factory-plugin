# Security

This plugin is at an early stage. It currently adds one static HTML panel and asks for no access to Orca or the factory:

- It does not run a worker or any command.
- It requests no Orca capabilities.
- Its page has no scripts and loads no external resources.
- It does not read factory files or contact Linear or GitHub.

Later versions are planned to read Software Factory status through its own command, which will run in a plugin worker with broader access on your machine. Treat any change to the worker, its commands, its permissions or the manifest capabilities as a security decision, and review it before updating.

## Reporting a problem

If you find a vulnerability or an unsafe default, for example a way to make the plugin run an unrelated command, leak a credential or show ticket text as clickable HTML, report it privately through this repository's Security tab ("Report a vulnerability") if it is enabled. If it is not, open an issue that says only that you have a security report, without technical detail, and wait for a reply.

Never put tokens, keys or other secrets in the repository, the manifest or the panel.
