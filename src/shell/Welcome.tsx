import { useEffect, useState } from "react";
import { cloneRepository, openRepository } from "../actions/builtin";
import { Button } from "../components/Button";
import { Kbd } from "../components/Kbd";
import { Strip } from "../components/Strip";
import { useRecents } from "../hooks/data";
import { api, isTauri } from "../ipc/api";
import { branchColor } from "../lib/lanes";
import { age } from "../lib/time";
import { toast } from "../state/toast";
import { ErrorStrip } from "../components/ErrorStrip";
import { Skeleton } from "../components/Skeleton";

type Mode = null | "clone" | "init";

export function Welcome() {
  const recents = useRecents();
  const [mode, setMode] = useState<Mode>(null);
  const [url, setUrl] = useState("");
  const [dest, setDest] = useState("");
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(0);
  const list = recents.data ?? [];

  const open = async () => {
    const p = await api.pickDirectory();
    if (p) await openRepository(p);
  };
  const init = async () => {
    if (!dest.trim()) return;
    setBusy(true);
    try {
      const info = await api.initRepo(dest.trim());
      await openRepository(info.path);
    } catch (e) {
      toast(`Could not create the repository: ${(e as { message?: string }).message}`, "danger");
    } finally {
      setBusy(false);
    }
  };
  const clone = async () => {
    if (!url.trim()) return;
    setBusy(true);
    await cloneRepository(url.trim(), dest.trim());
    setBusy(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "INPUT" || e.metaKey || e.ctrlKey) return;
      if (e.key === "o") (e.preventDefault(), void open());
      else if (e.key === "c") (e.preventDefault(), setMode("clone"));
      else if (e.key === "i") (e.preventDefault(), setMode("init"));
      else if (e.key === "j" || e.key === "ArrowDown") setSel((i) => Math.min(list.length - 1, i + 1));
      else if (e.key === "k" || e.key === "ArrowUp") setSel((i) => Math.max(0, i - 1));
      else if (e.key === "Enter" && list[sel] && (e.target as HTMLElement).tagName !== "BUTTON") void openRepository(list[sel]!.path);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <main className="welcome">
      <svg className="welcome-lines" viewBox="0 0 600 900" preserveAspectRatio="xMaxYMid slice" aria-hidden>
        <path pathLength={1} stroke="var(--lane-9)" d="M300 660H380Q420 660 420 620V260Q420 220 460 220H500" />
        <path pathLength={1} stroke="var(--lane-1)" d="M300 520H340Q360 520 360 500V160Q360 120 400 120H440Q480 120 480 80V-20" />
        <path pathLength={1} stroke="var(--lane-4)" d="M300 780H500Q540 780 540 740V-20" />
        <path pathLength={1} stroke="var(--lane-2)" d="M300 360H200Q160 360 160 320V210Q160 170 200 170H300" />
        <path pathLength={1} stroke="var(--lane-0)" d="M300 920V-20" />
        {[[300, 780, 0], [300, 660, 0], [300, 520, 0], [300, 360, 0], [300, 170, 0], [420, 440, 9], [500, 220, 9], [360, 330, 1], [540, 600, 4], [540, 330, 4], [160, 265, 2]].map(([x, y, c]) => (
          <g key={`${x}-${y}`} stroke="none">
            <circle cx={x} cy={y} r={20} fill="var(--ground)" />
            <circle cx={x} cy={y} r={14} fill={`var(--lane-${c})`} />
          </g>
        ))}
      </svg>
      <div className="welcome-inner">
        <h1>Gitmur</h1>
        <p className="welcome-lead">A keyboard-first git client. Every write is read back before it runs, and every run can be undone from the journal.</p>
        {!isTauri && <p className="welcome-demo">Running in a browser: repositories here are synthetic demo data.</p>}
        <div className="welcome-actions">
          <Button variant="solid" icon="folder" onClick={() => void open()} keyLabel="O">
            Open folder
          </Button>
          <Button icon="clone" onClick={() => setMode(mode === "clone" ? null : "clone")} keyLabel="C" aria-expanded={mode === "clone"}>
            Clone URL
          </Button>
          <Button icon="plus" onClick={() => setMode(mode === "init" ? null : "init")} keyLabel="I" aria-expanded={mode === "init"}>
            New repository
          </Button>
        </div>
        {mode && (
          <form
            className="welcome-form expand-y"
            onSubmit={(e) => {
              e.preventDefault();
              void (mode === "clone" ? clone() : init());
            }}
          >
            {mode === "clone" && (
              <label>
                <span>Repository URL</span>
                <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/owner/repo.git" spellCheck={false} />
              </label>
            )}
            <label>
              <span>{mode === "clone" ? "Into folder (optional)" : "Folder for the new repository"}</span>
              <input autoFocus={mode === "init"} value={dest} onChange={(e) => setDest(e.target.value)} placeholder={mode === "clone" ? "~/code/repo" : "~/code/new-project"} spellCheck={false} />
            </label>
            <div className="welcome-form-actions">
              <Button variant="solid" type="submit" loading={busy} keyLabel="Enter">
                {mode === "clone" ? "Clone" : "Create repository"}
              </Button>
              <Button onClick={() => setMode(null)} keyLabel="Esc">
                Cancel
              </Button>
            </div>
          </form>
        )}
        <h2 className="label">Recent repositories</h2>
        {recents.isLoading && <Skeleton rows={3} height={44} />}
        {recents.isError && <ErrorStrip error={recents.error} title="Could not read recent repositories" onRetry={() => void recents.refetch()} />}
        {recents.data && !list.length && <p className="rail-note">Repositories you open are listed here.</p>}
        <div role="listbox" aria-label="Recent repositories" className="recents">
          {list.map((r, i) => (
            <Strip key={r.path} role="option" aria-selected={i === sel} selected={i === sel} lane={branchColor(r.name)} className="recent" onClick={() => void openRepository(r.path)} onPointerEnter={() => setSel(i)}>
              <span className="recent-name">{r.name}</span>
              <span className="mono m ell">{r.path}</span>
              <span className="m">{age(r.openedAt)}</span>
            </Strip>
          ))}
        </div>
        <p className="welcome-keys">
          <Kbd>J</Kbd>/<Kbd>K</Kbd> choose · <Kbd>Enter</Kbd> open
        </p>
      </div>
    </main>
  );
}
