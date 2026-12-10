# 🦀 pi-cd — Move a Pi Session to a New Directory

A [Pi](https://github.com/earendil-works/pi) extension that lets you move a live session from one working directory to another without losing your conversation history.

## Why?

Pi sessions are rooted to the directory where they were started. There's no built-in way to change directories mid-session. pi-cd fixes that:

- Started in the wrong folder? `/cd ~/right-project`
- Reorganized your project layout? `/cd ~/new-layout`
- Continuing a pattern in a different repo? `/cd ~/other-repo`
- Scaffolded in `/tmp` and ready to move in? `/cd ~/real-project`

## How It Works

pi-cd creates a **new session** in the target directory with your full conversation history (fork), then **switches** to it. The old session file is preserved as a safety net.

```
/cd ~/git/new-project
```

Under the hood:

1. Validates the target directory exists and resolves symlinks to the canonical path
2. Asks for confirmation, showing the old and new directory
3. Creates a new session file in the target directory's session folder
4. Copies the live session entries (including unpersisted setup entries)
5. Writes a new header with `cwd` set to the new directory
6. Switches to the new session
7. Records the move in both sessions. The new session tells the LLM the
   directory changed; the old session lets tools such as `bb-pi` follow the
   move.

An empty session also works. If no conversation exists yet, the fork is a
header-only session in the new directory.

## Installation

Add the extension to `~/.pi/agent/settings.json`:

```json
{
  "extensions": ["~/git/tomisme/pi-cd/src/index.ts"]
}
```

Then run `/reload` in Pi, or restart Pi. The path can be absolute or start with `~`.

## Uninstall

Remove the path from the `extensions` array in `~/.pi/agent/settings.json`, then
run `/reload` or restart Pi.

## Commands

| Command | Description |
|---------|-------------|
| `/cd <path>` | Move session to a new working directory |

The path can be absolute (`/Users/tom/git/project`) or relative to the current cwd (`../other-project`).

## What Changes

| Aspect | Before | After |
|--------|--------|-------|
| Working directory | `/old/project` | `/new/project` |
| Session file location | `~/.pi/agent/sessions/--old--/` | `~/.pi/agent/sessions/--new--/` (or the `--session-dir` folder) |
| Tool execution dir | `/old/project` | `/new/project` |
| Git context | Old repo | New repo |

## What's Preserved

- Full conversation history (tree structure, branches)
- Compaction summaries
- Extension state (nudge cooldowns, damage-control policies, etc.)
- Labels and session name
- Model and thinking-level settings

## What's Not

- **Extension in-memory state** — Extensions receive `session_start` (reason: `resume`), same as a normal session resume
- **Absolute paths in history** — The LLM may have referenced `/old/project/src/foo.ts` in previous turns; a custom message warns it about the change on the next turn
- **Old session file** — Preserved as a safety net, not deleted

## Development

```bash
pnpm install
pnpm check    # lint + typecheck + test
pnpm test     # run tests
pnpm fix      # auto-fix lint issues
```

