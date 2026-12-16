import { describe, expect, it } from "vitest";
import { changedSpan, indentEdit, indentUnit, newlineEdit, type TextEdit } from "./textEditing";

const apply = (t: string, e: TextEdit) => t.slice(0, e.from) + e.insert + t.slice(e.to);

describe("text editing", () => {
  it("finds the indentation a file uses", () => {
    expect(indentUnit("a {\n    b\n        c\n}")).toBe("    ");
    expect(indentUnit("a\n\tb")).toBe("\t");
    expect(indentUnit("plain")).toBe("  ");
  });
  it("inserts one indent at the caret", () => {
    const e = indentEdit("ab", 1, 1, "  ", false);
    expect(apply("ab", e)).toBe("a  b");
    expect(e.select).toEqual([3, 3]);
  });
  it("indents and outdents every selected line, skipping blank ones", () => {
    const t = "a\n\nb\nc";
    const e = indentEdit(t, 0, 5, "  ", false);
    expect(apply(t, e)).toBe("  a\n\n  b\nc");
    expect(e.select).toEqual([2, 9]);
    const back = indentEdit(apply(t, e), ...e.select, "  ", true);
    expect(apply(apply(t, e), back)).toBe(t);
  });
  it("outdents the caret line without moving past its start", () => {
    const e = indentEdit("x\n y", 2, 2, "  ", true);
    expect(apply("x\n y", e)).toBe("x\ny");
    expect(e.select).toEqual([2, 2]);
  });
  it("carries indentation to the next line", () => {
    const e = newlineEdit("  ab", 4, 4);
    expect(apply("  ab", e)).toBe("  ab\n  ");
    expect(e.select).toEqual([7, 7]);
  });
  it("locates the changed lines", () => {
    expect(changedSpan(["a", "b", "c"], ["a", "x", "y", "c"])).toEqual([1, 3]);
    expect(changedSpan(["a", "a"], ["a"])).toEqual([1, 1]);
    expect(changedSpan(["a"], ["a"])).toEqual([1, 1]);
  });
});
