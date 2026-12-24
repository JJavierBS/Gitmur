import { useEffect, useState } from "react";
import { Button } from "../../components/Button";
import { Chip, ChipGroup } from "../../components/Chip";
import { EmptyState } from "../../components/EmptyState";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { openContextMenu, type MenuItem } from "../../components/Menu";
import { Strip } from "../../components/Strip";
import { useApp } from "../../state/app";
import { ago } from "../pulls/model";
import { useIssues } from "./store";

export function menuBelow(e: React.MouseEvent, items: MenuItem[], label: string) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  openContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, items, label);
}

export function ViewSwitch() {
  const view = useIssues((s) => s.view);
  return (
    <ChipGroup
      label="View"
      value={view}
      onChange={useIssues.getState().setView}
      options={[
        { value: "board", label: "Board", title: "Issues by status (v)" },
        { value: "list", label: "List", title: "Issues as a list (v)" },
      ]}
    />
  );
}

/** Assigned to me, label and search; both views share the values. */
export function IssueFilters({ labels, searchRef, onLeave }: { labels: string[]; searchRef: React.RefObject<HTMLInputElement | null>; onLeave: () => void }) {
  const filter = useIssues((s) => s.filter);
  const { toggleMine, setLabel, setSearch } = useIssues.getState();
  const [q, setQ] = useState(filter.search ?? "");

  useEffect(() => {
    const t = setTimeout(() => setSearch(q), 250);
    return () => clearTimeout(t);
  }, [q, setSearch]);

  const labelMenu = (e: React.MouseEvent) =>
    menuBelow(e, [{ label: "Any label", run: () => setLabel(null), disabled: !filter.label }, ...labels.map((l, i) => ({ label: l, run: () => setLabel(l), separated: i === 0 }))], "Filter by label");

  return (
    <>
      <Chip on={filter.assignedToMe} onClick={toggleMine}>
        Assigned to me
      </Chip>
      <Chip on={!!filter.label} onClick={labelMenu} aria-haspopup="menu" title="Filter by label">
        {filter.label ? `Label: ${filter.label}` : "Label…"}
      </Chip>
      <label className="issue-search">
        <Icon name="search" size={13} />
        <input
          ref={searchRef}
          value={q}
          placeholder="Search"
          aria-label="Search issues"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (q) setQ("");
              else onLeave();
            } else if (e.key === "Enter" || e.key === "ArrowDown") {
              e.preventDefault();
              setSearch(q);
              onLeave();
            }
          }}
        />
        <Kbd>/</Kbd>
      </label>
    </>
  );
}

export function ConnectForge() {
  return (
    <EmptyState
      title="Connect a forge to see issues"
      actions={
        <Button variant="solid" icon="key" onClick={() => useApp.getState().setBay("settings")}>
          Add a token in Settings
        </Button>
      }
    >
      <p>Issues come from GitHub and Bitbucket with a token kept in your OS keychain. Picking one up creates a branch named after it, read back before it runs.</p>
    </EmptyState>
  );
}

export function ListNotes({ data, onRetry }: { data: { stale: boolean; fetchedAt: number; error: string | null }; onRetry: () => void }) {
  if (data.stale)
    return (
      <Strip className="pr-banner" holder="var(--ink)" role="status">
        <Icon name="offline" size={14} />
        <span className="pr-banner-text">
          <b>Offline: showing issues fetched {ago(data.fetchedAt)}.</b> Comments and state changes need the network.
        </span>
        <Button variant="ink" size="sm" onClick={onRetry}>
          Retry
        </Button>
      </Strip>
    );
  return data.error ? <ErrorStrip error={{ kind: "forge", message: data.error }} title="A forge could not refresh" onRetry={onRetry} /> : null;
}
