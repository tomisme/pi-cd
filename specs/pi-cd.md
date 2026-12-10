# pi-cd — Move a Pi Session to a New Directory

> **Status:** Draft  
> **Author:** Tom  
> **Date:** 2025-05-27

## Problem

Pi sessions are rooted to the directory where they were started (`cwd`). All tools
(bash, read, write, edit) operate relative to that directory. There is no built-in
way to move a live session to a different project folder — you must quit and restart.

This is especially painful when:
- You start a session in the wrong directory
- You reorganize your project layout (rename/move folders)
- You want to continue a conversation's context in a different repo (same patterns, different project)
- You scaffold in a temp directory and want to "move in" to the real project

## Concept

This extension moves your conversation (with full history, compaction state,
extension state) into a new working directory, preserving everything.

The move is implemented as a **fork + switch**: we create a new session file in the
target directory's session storage (copying the full conversation history), then
switch to it. The old session file is preserved (not deleted) as a safety net.

### What changes

| Aspect | Before | After |
|--------|--------|-------|
| `cwd` | `/old/project` | `/new/project` |
| Session file location | `~/.pi/agent/sessions/--old-project--/` | `~/.pi/agent/sessions/--new-project--/` |
| Session header `cwd` | `/old/project` | `/new/project` |
| Tool execution directory | `/old/project` | `/new/project` |
| Parent session reference | — | Points to original session file |

### What is preserved

- Full conversation history (all entries, tree structure)
- Compaction summaries
- Extension custom entries (nudge state, damage-control state, etc.)
- Labels
- Model/thinking-level settings
- Session name

### What is NOT preserved

- Extension in-memory state (extensions receive `session_start` with reason `"resume"`)
- Absolute paths in conversation history (LLM may reference `/old/project/src/foo.ts`)
- Git context (branch, status — will reflect new directory)

## Design

### Pi Extension

Registers a `/cd` command that:

1. Validates the target directory exists and resolves symlinks to the canonical path
2. Asks for confirmation, showing the old and new directory
3. Creates a new session file in the target directory's session storage
4. Copies the live session entries and writes a new header with the target cwd
5. Switches to the new session via `ctx.switchSession()`
6. Records a confirmation custom message in the old and new sessions

The command captures `cwd`, the session file path, and the message text before
the switch. `ctx` and `pi` become stale after the switch starts, so all
post-switch work runs inside `withSession` with the replacement context.

### Implementation Details

Session files are JSONL, stored under:
```
~/.pi/agent/sessions/--<encoded-cwd>--/<timestamp>_<id>.jsonl
```

The encoding replaces `/` and `\` with `-`, strips leading slashes, and wraps with `--`.

`newForkTarget(sessionDir)` builds a UUIDv7 session id and file path.
`forkSessionTo(entries, sourcePath, targetCwd, target)` handles the rest:
- Creates a new session in the target's session directory
- Copies every entry from the live `SessionManager` (header excluded)
- Sets the new header's `cwd` to `targetCwd`
- Keeps the source header's `version`, so pi migrates an older session on load
- Sets `parentSession` to the source session path when that file exists

The extension uses `ctx.switchSession(newSessionPath)` to switch, which triggers
a full session lifecycle (`session_shutdown` → load → `session_start` with reason `"resume"`).

Pi writes a session file only after the first user or assistant message. A fork
of an empty session therefore writes a header-only file. The custom message
that follows makes the new session real.

The move note goes to the old session before the switch and to the new session
after it. Tools read `details.newSessionFile` from the old session's tail to
follow the move.

The fork reuses the current session directory when it is a custom
`--session-dir`. Otherwise it swaps the encoded cwd in the default directory
name.

### Commands

| Command | Description |
|---------|-------------|
| `/cd <path>` | Move session to a new working directory |

### Error Handling

- Target path doesn't exist → error message, no move
- Target path is same as current cwd → info message, no move
- Target path is not a directory → error message, no move
- Session is in-memory (`--no-session`) → error message, no move
- Session file creation fails → error message, no move
- Switch fails before teardown → error message through the old context
- Switch fails after teardown → error to stderr, because the old context is stale

## Open Questions

1. **Should the old session file be deleted after successful move?**
   - Keeping it is safer (rollback, history reference)
   - But it creates orphaned sessions that show up in session selector
   - **Recommendation:** Keep by default, add `/cd --clean <path>` to delete old session

2. **How should we tell the LLM about the directory change?**
   - The LLM may have cached absolute paths from the old directory
   - A custom message reaches the LLM on the next turn without starting one
   - **Recommendation:** Record a custom message with `triggerTurn: false`

3. **Can this be done truly "live" without a session switch?**
   - No. `cwd` is deeply embedded in Pi's tool execution, extension contexts, and session state
   - The session switch is fast (milliseconds) and preserves full history
