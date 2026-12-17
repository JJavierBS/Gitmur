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
