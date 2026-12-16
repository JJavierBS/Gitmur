const encoder = new TextEncoder();

/**
 * Converts byte ranges (as the backend reports them, over UTF-8) into UTF-16 index ranges for
 * slicing a JS string. ASCII text maps one to one, so that path is a fast exit.
 */
export function byteRangesToIndices(text: string, ranges: readonly [number, number][]): [number, number][] {
  if (!ranges.length) return [];
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(text)) return ranges.map(([a, b]) => [a, b]);
  const byteAt: number[] = [];
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    byteAt[i] = bytes;
    const code = text.codePointAt(i)!;
    const len = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    bytes += len;
    if (code >= 0x10000) {
      i++;
      byteAt[i] = bytes;
    }
  }
  byteAt[text.length] = bytes;
  const toIndex = (b: number) => {
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (byteAt[mid]! < b) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return ranges.map(([a, b]) => [toIndex(a), toIndex(b)]);
}

export function utf8Length(s: string): number {
  return encoder.encode(s).length;
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Shortens a full commit hash to 7 characters; branch and tag names pass through. */
export function shortRef(name: string): string {
  return /^[0-9a-f]{40}$/.test(name) ? name.slice(0, 7) : name;
}
