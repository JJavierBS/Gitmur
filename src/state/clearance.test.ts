import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Clearance, Operation, RepoInfo } from "../ipc/types";

const plan = vi.fn();
const execute = vi.fn();
vi.mock("../ipc/api", () => ({
  api: { plan: (...a: unknown[]) => plan(...a), execute: (...a: unknown[]) => execute(...a) },
  onEvent: async () => () => {},
}));
vi.mock("./query", () => ({ refreshRepo: () => {}, errorMessage: (e: unknown) => (e as { message?: string })?.message ?? String(e) }));

const { confirmLabel, needsConfirmation, recoveryKinds, requestClearance, shouldRunDirectly, stashAndRetry, useClearanceStore } = await import("./clearance");
const { useApp } = await import("./app");

const clearance = (operation: Operation, over: Partial<Clearance> = {}): Clearance => ({
  id: `c-${Math.random()}`,
  operation,
  title: "TITLE",
  readback: [],
  undo: "",
  blocked: null,
  destructive: false,
  needsNetwork: false,
  ...over,
});

const outcome = { journalId: "j1", message: "Done", stopped: false, repo: {} as RepoInfo };
const settings = (confirmBeforeRun: boolean) => ({ confirmBeforeRun, journalRetentionDays: 30, fetchIntervalMinutes: 5, diffContextLines: 3, agentCommand: "x" });

beforeEach(() => {
  plan.mockReset();
  execute.mockReset();
  execute.mockResolvedValue(outcome);
  useApp.setState({ repo: "/r", settings: settings(false), info: { head: { branch: "main" }, remotes: [{ name: "origin" }] } as unknown as RepoInfo });
  useClearanceStore.setState({ phase: "idle", clearance: null, progress: [], outcome: null, error: null });
});

describe("needsConfirmation", () => {
  it("asks for destructive operations only", () => {
    const ask = (op: Operation, destructive = false) => needsConfirmation({ operation: op, destructive });
    expect(ask({ kind: "discard", paths: ["a"] })).toBe(true);
    expect(ask({ kind: "stashDrop", index: 0 })).toBe(true);
    expect(ask({ kind: "reset", target: "x", mode: "hard" })).toBe(true);
    expect(ask({ kind: "push", remote: "o", branch: "b", force: "withLease", setUpstream: false })).toBe(true);
    expect(ask({ kind: "deleteBranch", name: "b", force: true })).toBe(true);
    expect(ask({ kind: "rebase", onto: "main" }, true)).toBe(true);
    expect(ask({ kind: "fetch", remote: null, prune: false })).toBe(false);
    expect(ask({ kind: "pull", rebase: true })).toBe(false);
    expect(ask({ kind: "push", remote: "o", branch: "b", force: "none", setUpstream: false })).toBe(false);
    expect(ask({ kind: "stashPush", message: null, includeUntracked: true })).toBe(false);
    expect(ask({ kind: "reset", target: "x", mode: "mixed" })).toBe(false);
    expect(ask({ kind: "undo", journalId: "j" })).toBe(false);
  });
});

describe("shouldRunDirectly", () => {
  const fetch = clearance({ kind: "fetch", remote: null, prune: false });
  it("runs safe operations unless previews are turned on", () => {
    expect(shouldRunDirectly(fetch)).toBe(true);
    useApp.setState({ settings: settings(true) });
    expect(shouldRunDirectly(fetch)).toBe(false);
    expect(shouldRunDirectly(fetch, true)).toBe(true);
  });
  it("never runs blocked or destructive operations directly", () => {
    expect(shouldRunDirectly(clearance(fetch.operation, { blocked: "no" }), true)).toBe(false);
    expect(shouldRunDirectly(clearance({ kind: "stashDrop", index: 0 }, { destructive: true }), true)).toBe(false);
  });
});

describe("recoveryKinds", () => {
  const push: Operation = { kind: "push", remote: "origin", branch: "main", force: "none", setUpstream: false };
  it("offers pull and force push when the remote is ahead", () => {
    expect(recoveryKinds({ operation: push, blocked: "origin/main has 2 commits you do not have; pull first or force-push with lease" })).toEqual(["pullMerge", "pullRebase", "forcePush"]);
    expect(recoveryKinds({ operation: push, blocked: "main is behind origin/main; there is nothing to push" })).toEqual(["pullMerge", "pullRebase"]);
  });
  it("offers stash and continue when local changes are in the way", () => {
    const reason = "local changes to a.ts would be overwritten; commit or stash them first";
    for (const operation of [{ kind: "pull", rebase: false }, { kind: "checkout", target: "x" }, { kind: "merge", target: "x", noFf: false }, { kind: "rebase", onto: "x" }] as Operation[]) {
      expect(recoveryKinds({ operation, blocked: reason })).toEqual(["stashContinue"]);
    }
    expect(recoveryKinds({ operation: { kind: "fetch", remote: null, prune: false }, blocked: reason })).toEqual([]);
  });
  it("offers force delete for unmerged branches", () => {
    const reason = "x has 2 commits not merged into main; use force delete to drop them";
    expect(recoveryKinds({ operation: { kind: "deleteBranch", name: "x", force: false }, blocked: reason })).toEqual(["forceDelete"]);
    expect(recoveryKinds({ operation: { kind: "deleteBranch", name: "x", force: true }, blocked: reason })).toEqual([]);
  });
  it("offers push and set upstream for a pull without upstream", () => {
    expect(recoveryKinds({ operation: { kind: "pull", rebase: false }, blocked: "main has no upstream; push with set upstream or configure one first" })).toEqual(["pushUpstream"]);
  });
  it("offers nothing when not blocked", () => {
    expect(recoveryKinds({ operation: push, blocked: null })).toEqual([]);
  });
});

describe("confirmLabel", () => {
  it("names the action instead of a generic run", () => {
    expect(confirmLabel({ kind: "push", remote: "o", branch: "b", force: "withLease", setUpstream: false })).toBe("Force push");
    expect(confirmLabel({ kind: "discard", paths: [] })).toBe("Discard changes");
    expect(confirmLabel({ kind: "reset", target: "x", mode: "hard" })).toBe("Reset hard");
    expect(confirmLabel({ kind: "stashDrop", index: 0 })).toBe("Drop stash");
    expect(confirmLabel({ kind: "merge", target: "x", noFf: false })).toBe("Confirm");
  });
});

describe("requestClearance", () => {
  const fetchOp: Operation = { kind: "fetch", remote: null, prune: false };

  it("runs a safe operation at once and resolves true", async () => {
    plan.mockResolvedValue(clearance(fetchOp));
    expect(await requestClearance(fetchOp)).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(useClearanceStore.getState().phase).toBe("done");
  });

  it("holds a destructive operation for confirmation", async () => {
    plan.mockResolvedValue(clearance({ kind: "stashDrop", index: 0 }, { destructive: true }));
    expect(await requestClearance({ kind: "stashDrop", index: 0 })).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(useClearanceStore.getState().phase).toBe("review");
  });

  it("holds every operation when previews are on, unless run directly", async () => {
    useApp.setState({ settings: settings(true) });
    plan.mockResolvedValue(clearance(fetchOp));
    expect(await requestClearance(fetchOp)).toBe(false);
    expect(useClearanceStore.getState().phase).toBe("review");
    expect(await requestClearance(fetchOp, { direct: true })).toBe(true);
  });

  it("resolves false for a blocked operation", async () => {
    plan.mockResolvedValue(clearance(fetchOp, { blocked: "no remotes" }));
    expect(await requestClearance(fetchOp)).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it("resolves false when execution fails", async () => {
    plan.mockResolvedValue(clearance(fetchOp));
    execute.mockRejectedValue({ kind: "git", message: "boom" });
    expect(await requestClearance(fetchOp)).toBe(false);
    expect(useClearanceStore.getState()).toMatchObject({ phase: "error", error: "boom" });
  });
});

describe("stashAndRetry", () => {
  it("stashes including untracked files, then retries the operation", async () => {
    const op: Operation = { kind: "checkout", target: "dev" };
    plan.mockImplementation(async (_r: string, o: Operation) => clearance(o));
    expect(await stashAndRetry(op)).toBe(true);
    expect(plan.mock.calls.map((c) => c[1])).toEqual([{ kind: "stashPush", message: null, includeUntracked: true }, op]);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("does not retry when the stash fails", async () => {
    plan.mockImplementation(async (_r: string, o: Operation) => clearance(o, { blocked: "There is nothing to stash." }));
    expect(await stashAndRetry({ kind: "pull", rebase: false })).toBe(false);
    expect(plan).toHaveBeenCalledTimes(1);
  });

  it("moves a stash index past the stash it just created", async () => {
    plan.mockImplementation(async (_r: string, o: Operation) => clearance(o));
    await stashAndRetry({ kind: "stashApply", index: 0, pop: true });
    expect(plan.mock.calls[1]![1]).toEqual({ kind: "stashApply", index: 1, pop: true });
  });
});
