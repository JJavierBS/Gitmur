/** The text a file indents with: a tab, or the smallest run of leading spaces it uses. */
export function indentUnit(text: string): string {
  let spaces = 0;
  for (const line of text.split("\n", 400)) {
    if (line.startsWith("\t")) return "\t";
    const n = /^( +)\S/.exec(line)?.[1]?.length ?? 0;
    if (n >= 2 && (!spaces || n < spaces)) spaces = n;
  }
  return " ".repeat(Math.min(spaces, 8) || 2);
}

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
  /** Selection once `insert` has replaced `from..to`. */
  select: [number, number];
}

/** Tab and Shift+Tab: one indent at the caret, or every line the selection touches. */
export function indentEdit(text: string, start: number, end: number, unit: string, outdent: boolean): TextEdit {
  if (!outdent && !text.slice(start, end).includes("\n")) return { from: start, to: end, insert: unit, select: [start + unit.length, start + unit.length] };
  const from = text.lastIndexOf("\n", start - 1) + 1;
  // A selection that ends at the start of a line does not include that line.
  const last = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const nl = text.indexOf("\n", last);
  const to = nl < 0 ? text.length : nl;
  let first = 0;
  let total = 0;
  const lines = text.slice(from, to).split("\n").map((line, i) => {
    const cut = outdent ? (line.startsWith("\t") ? 1 : Math.min(/^ */.exec(line)![0].length, unit === "\t" ? 4 : unit.length)) : 0;
    const delta = outdent ? -cut : line ? unit.length : 0;
    if (i === 0) first = delta;
    total += delta;
    return outdent ? line.slice(cut) : line ? unit + line : line;
  });
  return { from, to, insert: lines.join("\n"), select: [Math.max(from, start + first), Math.max(from, end + total)] };
}

/** Enter keeps the indentation of the line the caret is on. */
export function newlineEdit(text: string, start: number, end: number): TextEdit {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart, start))![0];
  const at = start + 1 + indent.length;
  return { from: start, to: end, insert: `\n${indent}`, select: [at, at] };
}

/** Lines of `after` between the common start and end it shares with `before`: [first, past last). */
export function changedSpan(before: string[], after: string[]): [number, number] {
  const max = Math.min(before.length, after.length);
  let head = 0;
  while (head < max && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < max - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return [head, after.length - tail];
}
