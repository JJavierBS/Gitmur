import { describe, expect, it } from "vitest";
import { hunkTitle, plainTitle } from "./text";

describe("plain wording", () => {
  it("turns journal titles into sentences without hashes", () => {
    expect(plainTitle("RESET main TO a41f2c9 (HARD)")).toBe("Reset main (hard)");
    expect(plainTitle("CHERRY-PICK a41f2c9 ONTO feature/API")).toBe("Cherry-pick onto feature/API");
    expect(plainTitle("EDIT src/README.md")).toBe("Edit src/README.md");
    expect(plainTitle("commit a41f2c9")).toBe("Commit");
    expect(plainTitle("DROP STASH@{0}")).toBe("Drop stash");
  });
  it("names a hunk by its function or its first line", () => {
    expect(hunkTitle("@@ -18,6 +22,8 @@ function Spacer()", 22)).toBe("function Spacer()");
    expect(hunkTitle("@@ -2,10 +2,14 @@", 2)).toBe("Line 2");
  });
});
