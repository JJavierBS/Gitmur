/**
 * Line colors, indexed by gitmur-git's `branch_color`. Index 0 is the base line
 * (main/master/trunk). Mirrors --lane-N in tokens.css; every color takes dark text on top.
 */
export const LANE_COLORS = [
  "#FFCA23",
  "#14D3F7",
  "#DA8A11",
  "#FD54AD",
  "#599FFD",
  "#CB6CFF",
  "#06B995",
  "#FDA1A0",
  "#B6FB3A",
  "#A1BD10",
  "#C9ADFD",
  "#72FED7",
] as const;

export function laneColor(index: number): string {
  const n = LANE_COLORS.length;
  return LANE_COLORS[((index % n) + n) % n] ?? LANE_COLORS[0];
}

/** CSS custom property name of a lane color token, e.g. `var(--lane-3)`. */
export function laneVar(index: number): string {
  return `var(--lane-${((index % LANE_COLORS.length) + LANE_COLORS.length) % LANE_COLORS.length})`;
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const U64 = (1n << 64n) - 1n;
const utf8 = new TextEncoder();

/** FNV-1a 64-bit over the UTF-8 bytes of `s`, as gitmur-git's `fnv`. */
export function fnv1a64(s: string): bigint {
  let h = FNV_OFFSET;
  for (const b of utf8.encode(s)) h = ((h ^ BigInt(b)) * FNV_PRIME) & U64;
  return h;
}

/**
 * Exact port of gitmur-git's `branch_color(name)`: 0 for main/master/trunk, else
 * 1 + fnv1a64(name) % 11. Pass the branch name without any remote prefix (see `BranchColors.ofRef`).
 */
export function branchColor(name: string): number {
  if (name === "main" || name === "master" || name === "trunk") return 0;
  return 1 + Number(fnv1a64(name) % 11n);
}

/**
 * Exact port of gitmur-git's `BranchColors`: local branches get distinct colors while there are
 * free slots, and every other line avoids the colors locals hold.
 * Once slots run out colors repeat, but never the one of the checked-out branch.
 */
export class BranchColors {
  private readonly locals = new Map<string, number>();
  private readonly free: number[] = [];

  private readonly headSlot: number | null;

  constructor(localNames: Iterable<string>, private readonly head: string | null) {
    const names = [...new Set(localNames)].filter((n) => branchColor(n) !== 0).sort(byBytes);
    const taken = new Set<number>();
    for (const name of names) {
      const wanted = branchColor(name);
      let slot = wanted;
      for (let i = 0; i < 11; i++) {
        const s = 1 + ((wanted - 1 + i) % 11);
        if (!taken.has(s)) {
          slot = s;
          break;
        }
      }
      taken.add(slot);
      this.locals.set(name, slot);
    }
    for (let s = 1; s <= 11; s++) if (!taken.has(s)) this.free.push(s);
    this.headSlot = (head !== null && this.locals.get(head)) || null;
  }

  /** Color of a branch name without its remote prefix. */
  of(name: string): number {
    if (branchColor(name) === 0) return 0;
    const local = this.locals.get(name);
    if (local !== undefined) return name === this.head ? local : this.offHead(local);
    return this.free.length ? this.free[Number(fnv1a64(name) % BigInt(this.free.length))]! : this.offHead(branchColor(name));
  }

  private offHead(slot: number): number {
    return slot === this.headSlot ? 1 + (slot % 11) : slot;
  }

  /** Color of a ref: remote refs drop the remote name, tags and stashes are 0. */
  ofRef(kind: "local" | "remote" | "tag" | "stash", short: string): number {
    if (kind === "local") return this.of(short);
    if (kind === "remote") return this.of(short.slice(short.indexOf("/") + 1));
    return 0;
  }
}

function byBytes(a: string, b: string): number {
  const x = utf8.encode(a);
  const y = utf8.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}
