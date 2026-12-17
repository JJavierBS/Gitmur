import { describe, expect, it } from "vitest";
import { AGENTS, agentOf } from "./agents";

describe("agents", () => {
  it("gives every preset a place for the question and a command of its own", () => {
    for (const a of AGENTS) expect(a.command.split("{prompt}")).toHaveLength(2);
    expect(new Set(AGENTS.map((a) => a.command)).size).toBe(AGENTS.length);
  });
  it("recognizes a preset from the saved command and leaves the rest as custom", () => {
    expect(agentOf("claude --continue --fork-session {prompt}")?.id).toBe("claude");
    expect(agentOf("codex {prompt}")).toBeUndefined();
  });
});
