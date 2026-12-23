# agents

`clarifydoc install` / `--remove`: the files that tell an AI client about the map (MCP entries, hooks, skills, guidance, git hooks).

| File | Purpose |
|------|---------|
| [install.ts](install.ts) | Plans each file (`Planned`) and writes them with `applyPlans` |
| [remove.ts](remove.ts) | Takes back only what install wrote (marked blocks, our entries) |
| [hooks.ts](hooks.ts) | The `hook` command's events and dialects |
| [jsonc.ts](jsonc.ts) | JSON-with-comments edits that keep the user's text |

- `applyPlans` writes every plan through the output writer's temp-and-rename (`atomicWriteSync`): an existing file keeps its mode (a plan's own `mode` wins; a new file gets the default mode, 0755 for a hook), and the rename replaces the inode, so hard links to it are broken and the file's owner becomes the writer's.
- **No path of this machine in a file the project shares.** A launcher with an absolute command or argument (an editor's shim, `node /…/cli.js`, `--command /…`) is `isMachineLauncher`: project MCP files and `--plugin` get `projectLauncher`'s `npx -y clarifydoc` instead, and Claude Code's hooks go to `.claude/settings.local.json` (an `info/exclude` line when git does not ignore it yet) while ours leave `.claude/settings.json`; `--remove` cleans both. User-level files (`~/.codex`, Claude Desktop, Copilot) and `.git/hooks` are this machine's own and keep absolute paths.
- A git hook whose shebang names no shell (Python, Node, Perl) is left untouched and reported; our block is never added to it. The block's refresh unsets `LOCAL_GIT_VARIABLES` ([git-safe.ts](../core/git-safe.ts)), but its rebase test needs them, and it runs in the checkout that made the commit when that one has an analysis (`inOwnCheckout`), else in the project the hooks were installed for.
