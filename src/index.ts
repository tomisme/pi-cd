/**
 * pi-cd — move a pi session to a new working directory
 *
 * Registers a `/cd` command. The command forks the current session into the
 * target directory and switches to the fork. The old session file stays on disk
 * as a safety net.
 *
 * The fork copies the live session entries, so unpersisted setup entries (model,
 * thinking level, system prompt) also survive.
 */

import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { CURRENT_SESSION_VERSION } from "@earendil-works/pi-coding-agent";

// ── Constants ─────────────────────────────────────────────────────

export const CD_MESSAGE_TYPE = "pi-cd";

const LEADING_SEPARATOR = /^[/\\]/;
const PATH_SEPARATOR = /[/\\:]/g;

// ── Helpers (exported for testing) ──────────────────────────────

/**
 * Expand a leading ~ to the user's HOME directory.
 * Only expands when ~ is at the start of the path (followed by / or end-of-string).
 * Leaves ~ in the middle of paths untouched.
 */
export function expandHome(path: string): string {
  if (path === "~" || path.startsWith("~/")) {
    const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
    return path.replace("~", home);
  }
  return path;
}

/**
 * Encode a cwd path into a pi session directory name.
 * Mirrors pi-coding-agent's `getDefaultSessionDir`:
 * - Strip leading / or \
 * - Replace / and \ and : with -
 * - Wrap with --
 *
 * Pi does not export `getDefaultSessionDir`; its exports map only exposes `.`
 * and `./rpc-entry`, so this stays a local copy.
 */
export function encodeCwd(cwd: string): string {
  return `--${cwd.replace(LEADING_SEPARATOR, "").replace(PATH_SEPARATOR, "-")}--`;
}

/**
 * Pick the session directory for the forked session.
 *
 * A custom session directory (`--session-dir`) holds every cwd, so reuse it.
 * The default directory is named after the cwd, so swap in the new name.
 */
export function getTargetSessionDir(
  currentSessionDir: string,
  oldCwd: string,
  newCwd: string
): string {
  if (basename(currentSessionDir) !== encodeCwd(oldCwd)) {
    return currentSessionDir;
  }
  return join(dirname(currentSessionDir), encodeCwd(newCwd));
}

export type TargetResult = { path: string } | { error: string };

/**
 * Resolve a move target to its canonical path.
 *
 * Both paths must exist. `realpathSync` makes a symlinked target match pi's
 * canonical cwd, so the fork lands in the session directory pi will search.
 */
export function resolveTarget(
  targetPath: string,
  currentCwd: string
): TargetResult {
  const absTarget = resolve(currentCwd, expandHome(targetPath));

  const stat = statSync(absTarget, { throwIfNoEntry: false });
  if (!stat) {
    return { error: `Directory does not exist: ${absTarget}` };
  }

  if (!stat.isDirectory()) {
    return { error: `Not a directory: ${absTarget}` };
  }

  const realTarget = realpathSync(absTarget);
  if (realTarget === realpathSync(currentCwd)) {
    return { error: `Already in ${absTarget}` };
  }

  return { path: realTarget };
}

/**
 * Build the confirmation message recorded in a session.
 *
 * `pending` is true for the old session, which records the move before the
 * switch. A cancelled switch leaves that note in place.
 */
export function buildMoveMessage(
  oldCwd: string,
  newCwd: string,
  sessionFile: string | undefined,
  pending = false
): string {
  const fileMsg = sessionFile ? ` (session: ${sessionFile})` : "";
  const lead = pending
    ? "Moving working directory"
    : "Working directory changed";
  return `🦀 ${lead}: ${oldCwd} → ${newCwd}${fileMsg}`;
}

// ── Extension ─────────────────────────────────────────────────────

export default function piCd(pi: ExtensionAPI): void {
  pi.registerCommand("cd", {
    description: "Move session to a new working directory",
    handler: async (args, ctx: ExtensionCommandContext) => {
      const targetPath = args.trim();

      if (!targetPath) {
        ctx.ui.notify("Usage: /cd <directory>", "warning");
        return;
      }

      // The fork reads live session state, so let the agent settle first.
      await ctx.waitForIdle();

      const oldCwd = ctx.cwd;
      const target = resolveTarget(targetPath, oldCwd);
      if ("error" in target) {
        ctx.ui.notify(target.error, "error");
        return;
      }

      const newCwd = target.path;
      const sourceSessionFile = ctx.sessionManager.getSessionFile();
      if (!sourceSessionFile) {
        ctx.ui.notify(
          "No active session file — cannot move an in-memory session",
          "error"
        );
        return;
      }

      const confirmed = await ctx.ui.confirm(
        "Move session?",
        `Move from ${oldCwd} to ${newCwd}?`,
        { blockedKind: "question" }
      );
      if (!confirmed) {
        ctx.ui.notify("Move cancelled", "info");
        return;
      }

      const targetSessionDir = getTargetSessionDir(
        ctx.sessionManager.getSessionDir(),
        oldCwd,
        newCwd
      );

      const forkTarget = newForkTarget(targetSessionDir);
      let newSessionFile: string;
      try {
        newSessionFile = forkSessionTo(
          ctx.sessionManager.getEntries(),
          sourceSessionFile,
          newCwd,
          forkTarget,
          ctx.sessionManager.getHeader()?.version
        );
      } catch (err) {
        ctx.ui.notify(`Failed to move session: ${errorMessage(err)}`, "error");
        return;
      }

      const oldMessage = buildMoveMessage(oldCwd, newCwd, newSessionFile, true);
      const newMessage = buildMoveMessage(oldCwd, newCwd, newSessionFile);
      const details: MoveDetails = {
        command: "cd",
        oldCwd,
        newCwd,
        oldSessionFile: sourceSessionFile,
        newSessionFile,
      };

      // Record the move in the old session too. bb-pi reads this tail to
      // report the session as superseded.
      try {
        pi.sendMessage(
          {
            customType: CD_MESSAGE_TYPE,
            content: oldMessage,
            display: true,
            details,
          },
          { triggerTurn: false }
        );
      } catch (err) {
        removeFile(newSessionFile);
        ctx.ui.notify(
          `Failed to record the move: ${errorMessage(err)}`,
          "error"
        );
        return;
      }

      await switchToFork(ctx, newSessionFile, newCwd, newMessage, details);
    },
  });
}

interface MoveDetails {
  command: "cd";
  newCwd: string;
  newSessionFile: string;
  oldCwd: string;
  oldSessionFile: string;
}

/**
 * Switch to the fork. `ctx` and `pi` become stale once the switch starts, so
 * all post-switch work uses the replacement context inside `withSession`.
 */
async function switchToFork(
  ctx: ExtensionCommandContext,
  newSessionFile: string,
  newCwd: string,
  newMessage: string,
  details: MoveDetails
): Promise<void> {
  let switched = false;
  try {
    const result = await ctx.switchSession(newSessionFile, {
      withSession: async (newCtx) => {
        switched = true;
        try {
          await newCtx.sendMessage(
            {
              customType: CD_MESSAGE_TYPE,
              content: newMessage,
              display: true,
              details,
            },
            { triggerTurn: false }
          );
          newCtx.ui.notify(`Moved to ${newCwd}`, "info");
        } catch (err) {
          console.error("pi-cd: failed to record the move", err);
        }
      },
    });

    if (result.cancelled && !switched) {
      removeFile(newSessionFile);
      ctx.ui.notify("Move cancelled", "info");
    }
  } catch (err) {
    const message = `Failed to move session: ${errorMessage(err)}`;
    if (switched) {
      console.error(`pi-cd: ${message}`);
      return;
    }
    removeFile(newSessionFile);
    try {
      ctx.ui.notify(message, "error");
    } catch {
      // The runtime was replaced before the error surfaced.
      console.error(`pi-cd: ${message}`);
    }
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ── Session Forking ───────────────────────────────────────────────

/**
 * Generate a UUIDv7. The first 48 bits are the Unix timestamp in ms, so ids
 * sort by creation time like pi's own session ids.
 *
 * Hand-rolled because `@earendil-works/pi-ai` exports `uuidv7`, but it is
 * undocumented. Keeping the copy local also keeps the session-id logic tested.
 */
export function uuidv7(): string {
  const bytes = randomBytes(16);
  let timestamp = Date.now();
  for (let index = 5; index >= 0; index--) {
    bytes[index] = timestamp % 256;
    timestamp = Math.floor(timestamp / 256);
  }
  bytes[6] = (bytes[6] % 16) + 0x70;
  bytes[8] = (bytes[8] % 64) + 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface ForkTarget {
  file: string;
  id: string;
  timestamp: string;
}

/**
 * Build the target file for a fork. The caller can record the path before
 * writing, so the old session can point at it.
 */
export function newForkTarget(targetSessionDir: string): ForkTarget {
  const id = uuidv7();
  const timestamp = new Date().toISOString();
  const fileTimestamp = timestamp.replace(/[:.]/g, "-");
  return {
    id,
    timestamp,
    file: join(targetSessionDir, `${fileTimestamp}_${id}.jsonl`),
  };
}

/**
 * Write a forked session file.
 *
 * The new header carries the target cwd. Every entry is copied, so the
 * conversation tree, compaction summaries, and extension state survive.
 * An empty session forks to a header-only file.
 */
export function forkSessionTo<T extends { type: string }>(
  entries: readonly T[],
  sourcePath: string,
  targetCwd: string,
  target: ForkTarget | string,
  version = CURRENT_SESSION_VERSION
): string {
  const fork = typeof target === "string" ? newForkTarget(target) : target;
  mkdirSync(dirname(fork.file), { recursive: true });

  const newHeader = {
    type: "session",
    version,
    id: fork.id,
    timestamp: fork.timestamp,
    cwd: targetCwd,
    // A session file exists only after the first message. No file means no
    // history to point at.
    ...(existsSync(sourcePath) ? { parentSession: sourcePath } : {}),
  };

  const fd = openSync(fork.file, "wx");
  let complete = false;
  try {
    writeFileSync(fd, `${JSON.stringify(newHeader)}\n`);
    for (const entry of entries) {
      if (entry.type !== "session") {
        writeFileSync(fd, `${JSON.stringify(entry)}\n`);
      }
    }
    complete = true;
  } finally {
    try {
      closeSync(fd);
    } finally {
      if (!complete) {
        removeFile(fork.file);
      }
    }
  }
  return fork.file;
}

function removeFile(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // The file may already be gone.
  }
}
