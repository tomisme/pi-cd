import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CURRENT_SESSION_VERSION } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildMoveMessage,
  CD_MESSAGE_TYPE,
  encodeCwd,
  expandHome,
  forkSessionTo,
  getTargetSessionDir,
  newForkTarget,
  uuidv7,
  validateTarget,
} from "../src/index.ts";

// ── Constants ──────────────────────────────────────────────────

const UUID_V7_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("CD_MESSAGE_TYPE", () => {
  it("is 'pi-cd'", () => {
    expect(CD_MESSAGE_TYPE).toBe("pi-cd");
  });
});

// ── encodeCwd ──────────────────────────────────────────────────

describe("encodeCwd", () => {
  it("encodes a simple path", () => {
    expect(encodeCwd("/Users/tom/git/nudge")).toBe("--Users-tom-git-nudge--");
  });

  it("encodes root path", () => {
    expect(encodeCwd("/")).toBe("----");
  });

  it("encodes a path with backslashes", () => {
    // Backslashes are replaced with -, but the leading backslash is stripped
    expect(encodeCwd("C:\\Users\\tom")).toBe("--C--Users-tom--");
  });

  it("encodes relative-looking paths (no leading slash)", () => {
    expect(encodeCwd("/project/src")).toBe("--project-src--");
  });
});

// ── uuidv7 ────────────────────────────────────────────────────

describe("uuidv7", () => {
  it("sets the version and variant bits", () => {
    expect(uuidv7()).toMatch(UUID_V7_PATTERN);
  });

  it("starts with the current timestamp", () => {
    const timestamp = Number.parseInt(
      uuidv7().replaceAll("-", "").slice(0, 12),
      16
    );
    expect(Math.abs(timestamp - Date.now())).toBeLessThan(1000);
  });
});

// ── getTargetSessionDir ────────────────────────────────────────

describe("getTargetSessionDir", () => {
  it("swaps the encoded cwd in a default session directory", () => {
    const current = "/agent/sessions/--old-project--";
    expect(getTargetSessionDir(current, "/old/project", "/new/project")).toBe(
      "/agent/sessions/--new-project--"
    );
  });

  it("keeps a custom session directory unchanged", () => {
    const current = "/tmp/custom-sessions";
    expect(getTargetSessionDir(current, "/old/project", "/new/project")).toBe(
      current
    );
  });
});

// ── expandHome ────────────────────────────────────────────────

describe("expandHome", () => {
  it("expands ~/ to HOME directory", () => {
    const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
    expect(expandHome("~/git/pi-cd")).toBe(`${home}/git/pi-cd`);
  });

  it("expands ~ to HOME directory", () => {
    const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
    expect(expandHome("~")).toBe(home);
  });

  it("leaves absolute paths unchanged", () => {
    expect(expandHome("/Users/tom/git/project")).toBe("/Users/tom/git/project");
  });

  it("leaves relative paths without ~ unchanged", () => {
    expect(expandHome("../other")).toBe("../other");
  });

  it("does not expand ~ in the middle of a path", () => {
    expect(expandHome("/path/~mid/file")).toBe("/path/~mid/file");
  });
});

// ── validateTarget ─────────────────────────────────────────────

describe("validateTarget", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pi-cd-target-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("returns undefined for a valid directory", () => {
    expect(validateTarget(root, "/some/other/dir")).toBeUndefined();
  });

  it("returns error when target is same as current cwd", () => {
    expect(validateTarget(root, root)).toContain("Already in");
  });

  it("returns error when target does not exist", () => {
    expect(validateTarget("/does/not/exist/at/all", "/current")).toContain(
      "does not exist"
    );
  });

  it("returns error when target is not a directory", () => {
    const file = join(root, "file.txt");
    writeFileSync(file, "test");
    expect(validateTarget(file, "/current")).toContain("Not a directory");
  });

  it("resolves relative paths against current cwd", () => {
    expect(validateTarget("../nonexistent", root)).toContain("does not exist");
  });

  it("expands ~ before resolving", () => {
    const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
    const tildeDir = join(home, "tmp-pi-cd-tilde-test");
    mkdirSync(tildeDir, { recursive: true });
    try {
      expect(
        validateTarget("~/tmp-pi-cd-tilde-test", "/completely/different/cwd")
      ).toBeUndefined();
    } finally {
      rmSync(tildeDir, { recursive: true, force: true });
    }
  });
});

// ── buildMoveMessage ───────────────────────────────────────────

describe("buildMoveMessage", () => {
  it("builds move message with session file", () => {
    const msg = buildMoveMessage(
      "/old/project",
      "/new/project",
      "/home/.pi/sessions/new/session.jsonl"
    );
    expect(msg).toBe(
      "🦀 Working directory changed: /old/project → /new/project (session: /home/.pi/sessions/new/session.jsonl)"
    );
  });

  it("builds move message without session file", () => {
    expect(buildMoveMessage("/old", "/new", undefined)).toBe(
      "🦀 Working directory changed: /old → /new"
    );
  });

  it("builds the pending move message with session file", () => {
    const msg = buildMoveMessage(
      "/old/project",
      "/new/project",
      "/home/.pi/sessions/new/session.jsonl",
      true
    );
    expect(msg).toBe(
      "🦀 Moving working directory: /old/project → /new/project (session: /home/.pi/sessions/new/session.jsonl)"
    );
  });

  it("builds the pending move message without session file", () => {
    expect(buildMoveMessage("/old", "/new", undefined, true)).toBe(
      "🦀 Moving working directory: /old → /new"
    );
  });
});

// ── forkSessionTo ──────────────────────────────────────────────

describe("forkSessionTo", () => {
  let root: string;
  let targetSessionDir: string;
  let sourceFile: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pi-cd-fork-"));
    targetSessionDir = join(root, "target-sessions");
    sourceFile = join(root, "source.jsonl");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function readSession(file: string) {
    return readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  }

  it("creates a new session file in the target directory", () => {
    writeFileSync(sourceFile, "{}\n");
    const entry = {
      type: "custom",
      id: "entry-1",
      parentId: null,
      timestamp: "2025-05-27T00:00:01.000Z",
      customType: "test-entry",
      data: { foo: "bar" },
    };

    const result = forkSessionTo(
      [entry],
      sourceFile,
      "/new/project",
      targetSessionDir
    );

    expect(existsSync(result)).toBe(true);
    expect(result).toContain("target-sessions");

    const lines = readSession(result);
    expect(lines).toHaveLength(2);

    const header = lines[0];
    expect(header.type).toBe("session");
    expect(header.version).toBe(CURRENT_SESSION_VERSION);
    expect(header.cwd).toBe("/new/project");
    expect(header.parentSession).toBe(sourceFile);
    expect(header.id).not.toBe("source-id");

    expect(lines[1]).toEqual(entry);
  });

  it("forks an unpersisted session to a header-only file", () => {
    const result = forkSessionTo([], sourceFile, "/new", targetSessionDir);

    const lines = readSession(result);
    expect(lines).toHaveLength(1);
    expect(lines[0].type).toBe("session");
    expect(lines[0].cwd).toBe("/new");
    expect(lines[0]).not.toHaveProperty("parentSession");
  });

  it("keeps the requested session version", () => {
    const result = forkSessionTo([], sourceFile, "/new", targetSessionDir, 2);
    expect(readSession(result)[0].version).toBe(2);
  });

  it("uses a precomputed fork target", () => {
    const target = newForkTarget(targetSessionDir);
    const result = forkSessionTo([], sourceFile, "/new", target);

    expect(result).toBe(target.file);
    expect(readSession(result)[0].id).toBe(target.id);
  });

  it("creates the target session directory if it does not exist", () => {
    const nested = join(root, "brand-new-dir", "sessions");
    const result = forkSessionTo([], sourceFile, "/new", nested);

    expect(existsSync(nested)).toBe(true);
    expect(existsSync(result)).toBe(true);
  });

  it("preserves all entry types (compaction, model_change, etc.)", () => {
    writeFileSync(sourceFile, "{}\n");
    const entries = [
      {
        type: "model_change",
        id: "mc-1",
        parentId: null,
        timestamp: "2025-05-27T00:00:01.000Z",
        provider: "openrouter",
        modelId: "test-model",
      },
      {
        type: "compaction",
        id: "comp-1",
        parentId: "mc-1",
        timestamp: "2025-05-27T00:00:02.000Z",
        summary: "compacted",
        firstKeptEntryId: "mc-1",
        tokensBefore: 1000,
      },
      {
        type: "custom",
        id: "cust-1",
        parentId: "comp-1",
        timestamp: "2025-05-27T00:00:03.000Z",
        customType: "nudge-state",
        data: { disabled: true },
      },
      {
        type: "custom_message",
        id: "cm-1",
        parentId: "cust-1",
        timestamp: "2025-05-27T00:00:04.000Z",
        customType: "pi-cd",
        content: "moved",
        display: true,
      },
    ];

    const result = forkSessionTo(entries, sourceFile, "/new", targetSessionDir);

    const lines = readSession(result);
    expect(lines).toHaveLength(5);
    expect(lines[0].cwd).toBe("/new");
    expect(lines.slice(1)).toEqual(entries);
  });

  it("skips a header entry if one is passed in", () => {
    const result = forkSessionTo(
      [
        { type: "session", id: "old", cwd: "/old" },
        { type: "custom", id: "c1", parentId: null, customType: "x", data: {} },
      ],
      sourceFile,
      "/new",
      targetSessionDir
    );

    const lines = readSession(result);
    expect(lines).toHaveLength(2);
    expect(lines[1].id).toBe("c1");
  });
});
