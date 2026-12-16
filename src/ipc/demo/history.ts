import { ME, TEAM, type DCommit, type Person } from "./model";
import { fakeOid, int, mulberry32, pick } from "./rng";

const VERBS = ["Fix", "Add", "Refactor", "Speed up", "Document", "Test", "Handle", "Remove", "Rename", "Cache", "Validate", "Simplify", "Split", "Guard"];
const OBJECTS = [
  "graph lane allocation", "packed refs reader", "diff word emphasis", "rebase todo parser", "stash file list", "commit detail loader",
  "keychain token lookup", "Bitbucket pipelines status", "GitHub review threads", "palette fuzzy ranking", "clearance read-back",
  "journal snapshots", "reflog-backed undo", "status walker", "watcher debounce", "row virtualization", "branch color hashing",
  "remote URL parser", "merge-tree dry run", "conflict hunk picker", "push force-with-lease check", "fetch prune preview",
  "tag annotation input", "hunk staging", "line staging", "amend message loader", "settings store", "recent repositories list",
  "issue label filters", "PR change marks", "offline cache fallback", "author mailmap", "split diff view", "large diff guard",
  "keyboard map", "focus rings", "scrollbar styling", "window state restore", "AppImage desktop entry", "dmg background",
];
const CONTEXTS = ["", "", "", " on Linux", " on macOS", " for detached HEAD", " in large repos", " when offline", " during rebase", " for octopus merges", " after fetch", " with submodules", " on shallow clones"];
const SLUGS = ["diff-themes", "bb-pipelines", "palette-recency", "remotes-prune", "stash-preview", "tag-editor", "row-height", "mailmap", "watcher", "signing-status", "sparse-status", "conflict-keys", "issue-branches", "review-threads", "clone-progress", "settings-panel"];

const summary = (r: () => number) => `${pick(r, VERBS)} ${pick(r, OBJECTS)}${pick(r, CONTEXTS)}`;

export interface DemoHistory {
  commits: DCommit[];
  refs: Map<string, string>;
  head: { branch: string | null; oid: string | null };
  upstreams: Map<string, string>;
}

interface Opts {
  target: number;
  now: number;
  name: string;
}

/**
 * Deterministic history: a main line with feature branches that fork and merge back as pull
 * requests, tags every few hundred commits, and a scripted tip that matches the approved
 * wireframes (HEAD on feature/graph-virtualization, three commits ahead of origin).
 */
export function generateHistory({ target, now, name }: Opts): DemoHistory {
  const r = mulberry32(0x5eed + target);
  const commits: DCommit[] = [];
  const refs = new Map<string, string>();
  const scriptedCount = 16;
  const span = Math.max(1, target - scriptedCount);
  const start = now - 3.4 * 365 * 86400;
  const stepFor = (i: number) => start + (i / span) * (now - 3 * 86400 - start);
  let seq = 0;
  const mk = (parents: string[], author: Person, time: number, s: string, branch: string, prefix = ""): DCommit => {
    const c: DCommit = { oid: fakeOid(`${name}:${seq}`, prefix), parents, author, time: Math.floor(time), summary: s, body: "", branch, seq: seq++ };
    commits.push(c);
    return c;
  };

  let main = mk([], TEAM[1]!, start, "Initial commit", "main");
  const active: { name: string; tip: string; count: number; author: Person }[] = [];
  let pr = 40;
  let tagMinor = 1;
  const used = new Map<string, number>();
  while (seq < span) {
    const t = stepFor(seq);
    const x = r();
    if (active.length < 3 && x < 0.07) {
      const slug = pick(r, SLUGS);
      const n = (used.get(slug) ?? 0) + 1;
      used.set(slug, n);
      active.push({ name: `${pick(r, ["feat", "fix", "feature"])}/${slug}${n > 1 ? `-${n}` : ""}`, tip: main.oid, count: 0, author: pick(r, TEAM) });
    } else if (active.length && x < 0.42) {
      const i = int(r, 0, active.length - 1);
      const b = active[i]!;
      if (b.count >= 2 && r() < 0.3) {
        const m = mk([main.oid, b.tip], pick(r, TEAM), t, `Merge pull request #${pr++} from gitmur-dev/${b.name}`, "main");
        m.body = `${summary(r)}.`;
        main = m;
        active.splice(i, 1);
      } else {
        const c = mk([b.tip], b.author, t, summary(r), b.name);
        b.tip = c.oid;
        b.count++;
      }
    } else {
      main = mk([main.oid], pick(r, TEAM), t, summary(r), "main");
      if (seq % 700 === 0 && tagMinor < 4) refs.set(`refs/tags/v0.${tagMinor++}.0`, main.oid);
    }
  }
  for (const b of active) {
    if (b.count === 0) continue;
    main = mk([main.oid, b.tip], pick(r, TEAM), stepFor(seq), `Merge pull request #${pr++} from gitmur-dev/${b.name}`, "main");
  }

  const [you, ana, marc, lucia, jordi] = TEAM as [Person, Person, Person, Person, Person];
  const ago = (s: number) => now - s;
  const H = 3600;
  const D = 86400;
  const fork = main.oid;
  // feat/palette-recency: open, not merged
  const p1 = mk([fork], lucia, ago(2.2 * D), "Rank palette items by recency", "feat/palette-recency");
  const p2 = mk([p1.oid], lucia, ago(1.6 * D), "Break ties by last use", "feat/palette-recency");
  const fuzzy = mk([fork], lucia, ago(1.1 * D), "Add command palette fuzzy ranking", "main", "08ac7e4");
  const rel1 = mk([fork], ana, ago(1.05 * D), "Fix rebase preview on detached HEAD", "release/0.4", "c6b3f12");
  const rel2 = mk([rel1.oid], ana, ago(7 * H), "Changelog for 0.4.0", "release/0.4", "f5e2d91");
  const bump = mk([fuzzy.oid], lucia, ago(6 * H), "Bump tauri to 2.1", "main", "1b8c3a0");
  const merge = mk([bump.oid, rel2.oid], ana, ago(5 * H), "Merge pull request #212 from gitmur-dev/release/0.4", "main", "d2f9e66");
  merge.body = "Release 0.4: rebase preview fix and changelog.";
  const hooks = mk([merge.oid], jordi, ago(2.5 * H), "Respect core.hooksPath when committing", "main", "52fa0c3");
  const g1 = mk([merge.oid], you, ago(3 * H), "Split lane layout from row rendering", "feature/graph-virtualization", "77a1c05");
  const k1 = mk([merge.oid], marc, ago(2 * H), "Read GitHub token from Secret Service on Linux", "fix/keychain-tokens", "e0d4b17");
  const g2 = mk([g1.oid], you, ago(1 * H), "Measure row height once per font change", "feature/graph-virtualization", "3c51e8a");
  const k2 = mk([k1.oid], marc, ago(38 * 60), "Store Bitbucket app passwords in keychain", "fix/keychain-tokens", "9be07d1");
  const g3 = mk([g2.oid], you, ago(4 * 60), "Virtualize graph rows past 10k commits", "feature/graph-virtualization", "a41f2c9");
  g3.body =
    "Render only the rows inside the viewport plus a 200-row overscan. Lane geometry is computed in the core and streamed in windows of 2,000 commits.";
  void ME;

  refs.set("refs/heads/main", hooks.oid);
  refs.set("refs/remotes/origin/main", hooks.oid);
  refs.set("refs/heads/feature/graph-virtualization", g3.oid);
  refs.set("refs/remotes/origin/feature/graph-virtualization", merge.oid);
  refs.set("refs/heads/fix/keychain-tokens", k2.oid);
  refs.set("refs/remotes/origin/fix/keychain-tokens", k2.oid);
  refs.set("refs/heads/release/0.4", rel2.oid);
  refs.set("refs/remotes/origin/release/0.4", rel2.oid);
  refs.set("refs/heads/feat/palette-recency", p2.oid);
  refs.set("refs/remotes/origin/feat/palette-recency", p2.oid);
  refs.set("refs/tags/v0.4.0", rel2.oid);
  const upstreams = new Map([
    ["main", "origin/main"],
    ["feature/graph-virtualization", "origin/feature/graph-virtualization"],
    ["fix/keychain-tokens", "origin/fix/keychain-tokens"],
    ["release/0.4", "origin/release/0.4"],
    ["feat/palette-recency", "origin/feat/palette-recency"],
  ]);
  return { commits, refs, head: { branch: "feature/graph-virtualization", oid: g3.oid }, upstreams };
}

/** Small linear history for secondary demo repositories. */
export function generateSmall(name: string, count: number, now: number): DemoHistory {
  const r = mulberry32(count * 7919);
  const commits: DCommit[] = [];
  let parent: string[] = [];
  for (let i = 0; i < count; i++) {
    const c: DCommit = {
      oid: fakeOid(`${name}:${i}`),
      parents: parent,
      author: pick(r, TEAM),
      time: Math.floor(now - (count - i) * 5 * 3600),
      summary: i === 0 ? "Initial commit" : summary(r),
      body: "",
      branch: "main",
      seq: i,
    };
    commits.push(c);
    parent = [c.oid];
  }
  const tip = commits[commits.length - 1]?.oid ?? null;
  const refs = new Map<string, string>();
  if (tip) {
    refs.set("refs/heads/main", tip);
    refs.set("refs/remotes/origin/main", tip);
  }
  return { commits, refs, head: { branch: "main", oid: tip }, upstreams: new Map(tip ? [["main", "origin/main"]] : []) };
}
