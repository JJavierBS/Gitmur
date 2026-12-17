import { describe, expect, it } from "vitest";
import { languageOf } from "./languages";
import { indentUnit } from "./textEditing";

describe("text editing", () => {
  it("finds the indentation a file uses", () => {
    expect(indentUnit("a {\n    b\n        c\n}")).toBe("    ");
    expect(indentUnit("a\n\tb")).toBe("\t");
    expect(indentUnit("plain")).toBe("  ");
  });
  it("picks a language by extension or by file name", () => {
    expect(languageOf("src/App.tsx")).toBe("tsx");
    expect(languageOf("a/b.test.TS")).toBe("ts");
    expect(languageOf("docker/Dockerfile")).toBe("dockerfile");
    expect(languageOf("Cargo.lock")).toBe("toml");
    expect(languageOf(".bashrc")).toBe("shell");
    expect(languageOf("LICENSE")).toBeNull();
    expect(languageOf("notes.unknown")).toBeNull();
  });
});
