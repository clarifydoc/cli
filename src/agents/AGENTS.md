# agents

`clarifydoc install` / `--remove`: the files that tell an AI client about the map (MCP entries, hooks, skills, guidance, git hooks).

| File | Purpose |
|------|---------|
| [install.ts](install.ts) | Plans each file (`Planned`) and writes them with `applyPlans` |
| [remove.ts](remove.ts) | Takes back only what install wrote (marked blocks, our entries) |
| [hooks.ts](hooks.ts) | The `hook` command's events and dialects |
| [jsonc.ts](jsonc.ts) | JSON-with-comments edits that keep the user's text |

- `applyPlans` writes every plan through the output writer's temp-and-rename (`atomicWriteSync`): an existing file keeps its mode (a plan's own `mode` wins; a new file gets the default mode, 0755 for a hook), and the rename replaces the inode, so hard links to it are broken and the file's owner becomes the writer's.
- A git hook whose shebang names no shell (Python, Node, Perl) is left untouched and reported; our block is never added to it.
