import { lazy, Suspense } from "react";
import { Icon } from "../components/Icon";
import { formatShortcut } from "../lib/platform";
import { useAgentPanel } from "../state/agentPanel";

const AgentTerminal = lazy(() => import("../components/AgentTerminal"));

/** Answers from your agent, under the view you asked from. Folding it leaves the agents running. */
export function AgentPanel({ repo }: { repo: string }) {
  const { tabs, active, open, height, select, close, end, toggle, resize } = useAgentPanel();
  const here = tabs.filter((t) => t.repo === repo);
  const shown = open && here.length > 0;
  const current = here.some((t) => t.id === active) ? active : (here[here.length - 1]?.id ?? null);
  if (!tabs.length) return null;

  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const from = e.clientY;
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => resize(height + from - m.clientY);
    el.addEventListener("pointermove", move);
    el.addEventListener("lostpointercapture", () => el.removeEventListener("pointermove", move), { once: true });
  };

  return (
    <section className={`agent-panel ${shown ? "" : "folded"}`} aria-label="Agent" hidden={!here.length} style={shown ? { height } : undefined}>
      <div
        className="agent-grip"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the agent panel"
        aria-valuenow={height}
        tabIndex={0}
        onPointerDown={drag}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          e.stopPropagation();
          resize(height + (e.key === "ArrowUp" ? 24 : -24));
        }}
      />
      <div className="agent-bar" role="tablist" aria-label="Questions">
        {here.map((t) => (
          <span key={t.id} className={`agent-tab ${t.id === current ? "on" : ""}`}>
            <button role="tab" aria-selected={t.id === current} onClick={() => select(t.id)}>
              {!t.ended && <i className="agent-live" title="Running" />}
              {t.title}
            </button>
            <button aria-label={`Close the question about ${t.title}`} title="Close and end the agent" onClick={() => close(t.id)}>
              <Icon name="x" size={12} />
            </button>
          </span>
        ))}
        <span className="sp" />
        <button className="agent-hide" onClick={toggle} title={`${shown ? "Fold; the agent keeps running" : "Show"} (${formatShortcut("mod+shift+j")})`} aria-label={shown ? "Fold the agent panel" : "Show the agent panel"}>
          <Icon name="chev" size={16} />
        </button>
      </div>
      <div className="agent-body">
        <Suspense fallback={null}>
          {tabs.map((t) => (
            <AgentTerminal key={t.id} repo={t.repo} prompt={t.prompt} visible={shown && t.id === current} onEnd={() => end(t.id)} />
          ))}
        </Suspense>
      </div>
    </section>
  );
}
