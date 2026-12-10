import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import piCd, { CD_MESSAGE_TYPE, encodeCwd } from "../src/index.ts";

interface Notify {
  message: string;
  type: string;
}

interface SentMessage {
  message: Record<string, unknown>;
  options?: unknown;
}

interface ConfirmCall {
  message: string;
  options?: unknown;
  title: string;
}

interface HarnessOptions {
  cancelSwitch?: boolean;
  confirm?: boolean;
  failSwitch?: "before-teardown" | "after-teardown";
  noSessionFile?: boolean;
  sourceVersion?: number;
}

function makeHarness(root: string, options: HarnessOptions = {}) {
  const oldCwd = join(root, "old");
  const newCwd = join(root, "new");
  const agentDir = join(root, "agent");
  const oldSessionDir = join(agentDir, "sessions", encodeCwd(oldCwd));
  const sourceFile = join(oldSessionDir, "source.jsonl");

  const oldNotifications: Notify[] = [];
  const newNotifications: Notify[] = [];
  const confirmCalls: ConfirmCall[] = [];
  const oldSent: SentMessage[] = [];
  const sent: SentMessage[] = [];
  const switchCalls: string[] = [];
  const calls: string[] = [];

  let stale = false;
  let switched = false;

  const newCtx = {
    ui: {
      notify: (message: string, type: string) => {
        newNotifications.push({ message, type });
      },
    },
    sendMessage: (message: Record<string, unknown>, sendOptions?: unknown) => {
      sent.push({ message, options: sendOptions });
    },
  };

  const oldTarget = {
    cwd: oldCwd,
    ui: {
      notify: (message: string, type: string) => {
        oldNotifications.push({ message, type });
      },
      confirm: (title: string, message: string, confirmOptions?: unknown) => {
        confirmCalls.push({ title, message, options: confirmOptions });
        return Promise.resolve(options.confirm ?? true);
      },
    },
    waitForIdle: () => {
      calls.push("waitForIdle");
      return Promise.resolve();
    },
    sessionManager: {
      getSessionFile: () => (options.noSessionFile ? undefined : sourceFile),
      getSessionDir: () => oldSessionDir,
      getEntries: () => [
        {
          type: "custom",
          id: "entry-1",
          parentId: null,
          timestamp: "2025-05-27T00:00:01.000Z",
          customType: "test",
          data: {},
        },
      ],
      getHeader: () => ({
        type: "session",
        version: options.sourceVersion ?? 3,
      }),
    },
    switchSession: async (
      sessionPath: string,
      switchOptions: {
        withSession: (ctx: typeof newCtx) => Promise<void>;
      }
    ) => {
      switchCalls.push(sessionPath);
      calls.push("switchSession");
      if (options.failSwitch === "before-teardown") {
        throw new Error("open failed");
      }
      if (options.cancelSwitch) {
        return { cancelled: true };
      }
      stale = true;
      switched = true;
      if (options.failSwitch === "after-teardown") {
        throw new Error("runtime failed");
      }
      await switchOptions.withSession(newCtx);
      return { cancelled: false };
    },
  };

  const ctx = new Proxy(oldTarget, {
    get(target, property, receiver) {
      if (stale) {
        throw new Error(`stale ctx access: ${String(property)}`);
      }
      return Reflect.get(target, property, receiver);
    },
  });

  let handler: ((args: string, ctx: unknown) => Promise<void>) | undefined;
  const pi = {
    registerCommand: (
      _name: string,
      definition: { handler: typeof handler }
    ) => {
      handler = definition.handler;
    },
    sendMessage: (message: Record<string, unknown>, sendOptions?: unknown) => {
      oldSent.push({ message, options: sendOptions });
    },
  } as unknown as ExtensionAPI;

  piCd(pi);

  return {
    oldCwd,
    newCwd,
    sourceFile,
    oldNotifications,
    newNotifications,
    confirmCalls,
    oldSent,
    sent,
    switchCalls,
    calls,
    get switched() {
      return switched;
    },
    run: async (args: string) => {
      if (!handler) {
        throw new Error("command handler was not registered");
      }
      await handler(args, ctx);
    },
  };
}

describe("/cd command", () => {
  let root: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "pi-cd-command-")));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  function makeHarnessWithDirs(options: HarnessOptions = {}) {
    const harness = makeHarness(root, options);
    mkdirSync(harness.oldCwd, { recursive: true });
    mkdirSync(harness.newCwd, { recursive: true });
    return harness;
  }

  it("switches to a fork and records the move in the new session", async () => {
    const harness = makeHarnessWithDirs();
    mkdirSync(join(root, "agent", "sessions", encodeCwd(harness.oldCwd)), {
      recursive: true,
    });
    writeFileSync(harness.sourceFile, "{}\n");

    await harness.run(harness.newCwd);

    expect(harness.switchCalls).toHaveLength(1);
    expect(harness.switched).toBe(true);
    expect(harness.oldNotifications).toEqual([]);
    expect(harness.confirmCalls).toEqual([
      {
        title: "Move session?",
        message: `Move from ${harness.oldCwd} to ${harness.newCwd}?`,
        options: { blockedKind: "question" },
      },
    ]);
    expect(harness.newNotifications).toEqual([
      { message: `Moved to ${harness.newCwd}`, type: "info" },
    ]);
    expect(harness.calls.indexOf("waitForIdle")).toBeLessThan(
      harness.calls.indexOf("switchSession")
    );

    expect(harness.oldSent).toHaveLength(1);
    expect(harness.oldSent[0]?.message.customType).toBe(CD_MESSAGE_TYPE);
    expect(harness.oldSent[0]?.options).toEqual({ triggerTurn: false });
    expect(harness.oldSent[0]?.message.details).toMatchObject({
      newSessionFile: harness.switchCalls[0],
    });
    expect(harness.oldSent[0]?.message.content).toContain(
      "Moving working directory"
    );

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]?.message.customType).toBe(CD_MESSAGE_TYPE);
    expect(harness.sent[0]?.message.display).toBe(true);
    expect(harness.sent[0]?.options).toEqual({ triggerTurn: false });
    expect(harness.sent[0]?.message.content).toContain(harness.newCwd);
    expect(harness.sent[0]?.message.content).toContain(
      "Working directory changed"
    );
  });

  it("keeps a v1 source header's version", async () => {
    const harness = makeHarnessWithDirs({ sourceVersion: 1 });
    mkdirSync(join(root, "agent", "sessions", encodeCwd(harness.oldCwd)), {
      recursive: true,
    });
    writeFileSync(harness.sourceFile, "{}\n");

    await harness.run(harness.newCwd);

    const newSessionFile = harness.switchCalls[0];
    if (!newSessionFile) {
      throw new Error("no switch call");
    }
    const headerLine = readFileSync(newSessionFile, "utf8").split("\n")[0];
    expect(JSON.parse(headerLine ?? "").version).toBe(1);
  });

  it("does not move when the confirmation is declined", async () => {
    const harness = makeHarnessWithDirs({ confirm: false });
    mkdirSync(join(root, "agent", "sessions", encodeCwd(harness.oldCwd)), {
      recursive: true,
    });
    writeFileSync(harness.sourceFile, "{}\n");

    await harness.run(harness.newCwd);

    expect(harness.confirmCalls).toHaveLength(1);
    expect(harness.switchCalls).toEqual([]);
    expect(harness.oldSent).toEqual([]);
    expect(harness.sent).toEqual([]);
    expect(harness.oldNotifications).toEqual([
      { message: "Move cancelled", type: "info" },
    ]);
  });

  it("waits for the agent to settle before switching", async () => {
    const harness = makeHarnessWithDirs();

    await harness.run(harness.newCwd);

    expect(harness.calls).toEqual(["waitForIdle", "switchSession"]);
  });

  it("forks an empty session without a session file", async () => {
    const harness = makeHarnessWithDirs();

    await harness.run(harness.newCwd);

    expect(harness.switchCalls).toHaveLength(1);
    expect(harness.newNotifications).toHaveLength(1);
  });

  it("asks for a directory when no argument is given", async () => {
    const harness = makeHarnessWithDirs();

    await harness.run("   ");

    expect(harness.switchCalls).toEqual([]);
    expect(harness.confirmCalls).toEqual([]);
    expect(harness.oldNotifications).toEqual([
      { message: "Usage: /cd <directory>", type: "warning" },
    ]);
  });

  it("rejects a missing directory", async () => {
    const harness = makeHarnessWithDirs();

    await harness.run(join(root, "missing"));

    expect(harness.switchCalls).toEqual([]);
    expect(harness.confirmCalls).toEqual([]);
    expect(harness.oldNotifications[0]?.type).toBe("error");
    expect(harness.oldNotifications[0]?.message).toContain("does not exist");
  });

  it("rejects the current directory", async () => {
    const harness = makeHarnessWithDirs();

    await harness.run(harness.oldCwd);

    expect(harness.switchCalls).toEqual([]);
    expect(harness.confirmCalls).toEqual([]);
    expect(harness.oldNotifications[0]?.message).toContain("Already in");
  });

  it("forks into the canonical target when the target is a symlink", async () => {
    const harness = makeHarnessWithDirs();
    mkdirSync(join(root, "agent", "sessions", encodeCwd(harness.oldCwd)), {
      recursive: true,
    });
    writeFileSync(harness.sourceFile, "{}\n");
    const realTarget = join(root, "real-target");
    const linkTarget = join(root, "link-target");
    mkdirSync(realTarget);
    symlinkSync(realTarget, linkTarget);

    await harness.run(linkTarget);

    expect(harness.switchCalls).toHaveLength(1);
    const newSessionFile = harness.switchCalls[0] ?? "";
    expect(dirname(newSessionFile)).toBe(
      join(root, "agent", "sessions", encodeCwd(realTarget))
    );
    const headerLine = readFileSync(newSessionFile, "utf8").split("\n")[0];
    expect(JSON.parse(headerLine ?? "").cwd).toBe(realTarget);
  });

  it("rejects a symlink that points at the current directory", async () => {
    const harness = makeHarnessWithDirs();
    const link = join(root, "link-to-old");
    symlinkSync(harness.oldCwd, link);

    await harness.run(link);

    expect(harness.switchCalls).toEqual([]);
    expect(harness.confirmCalls).toEqual([]);
    expect(harness.oldNotifications).toEqual([
      { message: `Already in ${link}`, type: "error" },
    ]);
  });

  it("rejects an in-memory session", async () => {
    const harness = makeHarnessWithDirs({ noSessionFile: true });

    await harness.run(harness.newCwd);

    expect(harness.switchCalls).toEqual([]);
    expect(harness.confirmCalls).toEqual([]);
    expect(harness.oldNotifications[0]?.message).toContain("in-memory");
  });

  it("reports a switch failure while the old context is still valid", async () => {
    const harness = makeHarnessWithDirs({ failSwitch: "before-teardown" });

    await harness.run(harness.newCwd);

    expect(harness.oldNotifications).toHaveLength(1);
    expect(harness.oldNotifications[0]?.type).toBe("error");
    expect(harness.oldNotifications[0]?.message).toContain("open failed");
    expect(existsSync(harness.switchCalls[0] ?? "")).toBe(false);
  });

  it("does not touch the old context after teardown", async () => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const harness = makeHarnessWithDirs({ failSwitch: "after-teardown" });

    await expect(harness.run(harness.newCwd)).resolves.toBeUndefined();

    expect(harness.oldNotifications).toEqual([]);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("runtime failed")
    );
  });

  it("reports a cancelled switch", async () => {
    const harness = makeHarnessWithDirs({ cancelSwitch: true });

    await harness.run(harness.newCwd);

    expect(harness.oldNotifications).toEqual([
      { message: "Move cancelled", type: "info" },
    ]);
    expect(existsSync(harness.switchCalls[0] ?? "")).toBe(false);
  });
});
