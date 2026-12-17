import { describe, expect, it } from "vitest";
import { agentPrompt } from "./askAgent";

describe("agentPrompt", () => {
  it("says which change it is about and asks not to edit", () => {
    const p = agentPrompt({ path: "src/a.ts", source: "unstaged", lines: [4, 9] }, "Why?");
    expect(p).toContain("src/a.ts that are not committed yet, around lines 4-9: Why?");
    expect(p).toContain("do not change any files");
    expect(agentPrompt({ path: "a", oid: "a41f2c9d8e7b6a5f" }, "Why?")).toContain("a in commit a41f2c9d8e: Why?");
    expect(agentPrompt({ path: "a", source: "staged" }, "Why?")).toContain("a that are staged: Why?");
  });
});
