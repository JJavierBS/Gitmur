import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { openRepository } from "../../actions/builtin";
import { Button } from "../../components/Button";
import { Card } from "../../components/Dock";
import { ErrorStrip } from "../../components/ErrorStrip";
import { customizationKey, useCustomization } from "../../hooks/customization";
import { useSettings } from "../../hooks/data";
import { api } from "../../ipc/api";
import type { Customization, GitmurChange, GitmurVersion } from "../../ipc/types";
import { agentOf, freshCommand } from "../../lib/agents";
import { age } from "../../lib/time";
import { useAgentPanel } from "../../state/agentPanel";
import { useApp } from "../../state/app";

/** Asks your agent for a change to Gitmur itself, then checks, builds and starts the result. */
export function CustomizeCard() {
  const state = useCustomization();
  const settings = useSettings().data;
  const client = useQueryClient();
  const repo = useApp((s) => s.repo);
  const asking = useAgentPanel((s) => s.tabs.some((t) => !t.ended));
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const command = settings?.agentCommand ?? "";
  const agent = agentOf(command)?.name ?? "your agent";
  const data = state.data;

  const run = async (name: string, action: () => Promise<Customization | void>) => {
    setBusy(name);
    setError(null);
    try {
      const next = await action();
      if (next) client.setQueryData(customizationKey, next);
      return true;
    } catch (e) {
      setError(e);
      void state.refetch();
      return false;
    } finally {
      setBusy(null);
    }
  };
  const use = (id: string | null) => void run(`use ${id}`, () => api.useGitmurVersion(id, repo));

  if (!data) return null;
  return (
    <Card className="set-card customize">
      <div>
        <h3 className="set-label">Change Gitmur</h3>
        <p className="set-help">
          Describe what you want different. {agent === "your agent" ? "Your agent" : agent} changes a copy of the source in its own terminal, so nothing you are using is touched. You start the result when you want, and can always go back.
        </p>
      </div>
      {error != null && <ErrorStrip error={error} title="That did not work" />}
      {!data.source ? (
        <div className="customize-row">
          <p className="set-help">This needs the source code and the tools to build it. Choose the folder where you cloned Gitmur.</p>
          <Button icon="folder" loading={busy === "source"} onClick={() => void api.pickDirectory().then((dir) => (dir ? run("source", () => api.setGitmurSource(dir)) : false))}>
            Choose folder
          </Button>
        </div>
      ) : data.change ? (
        <ChangeInProgress change={data.change} agent={agent} asking={asking} busy={busy} run={run} use={use} command={freshCommand(command)} />
      ) : (
        <form
          className="customize-ask"
          onSubmit={(e) => {
            e.preventDefault();
            void run("start", () => api.startGitmurChange(request.trim(), freshCommand(command))).then((ok) => ok && setRequest(""));
          }}
        >
          <textarea id="gitmur-request" rows={3} value={request} onChange={(e) => setRequest(e.target.value)} placeholder="Show the branch list on the right, and make the graph lines thinner" aria-label="What to change in Gitmur" />
          <Button type="submit" variant="solid" disabled={!request.trim()} loading={busy === "start"}>
            Open {agent}
          </Button>
        </form>
      )}
      {data.versions.length > 0 && <Versions versions={data.versions} running={data.running} busy={busy} use={use} />}
    </Card>
  );
}

const PHASE: Record<GitmurChange["phase"], string> = {
  editing: "The agent is working in its terminal",
  building: "Building",
  failed: "The build stopped",
  ready: "Ready to start",
};

function ChangeInProgress({ change, agent, asking, busy, run, use, command }: {
  change: GitmurChange;
  agent: string;
  asking: boolean;
  busy: string | null;
  run: (name: string, action: () => Promise<Customization | void>) => Promise<boolean>;
  use: (id: string | null) => void;
  command: string;
}) {
  const [discarding, setDiscarding] = useState(false);
  const log = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [change.log]);
  return (
    <div className="customize-change" aria-live="polite">
      <p>
        <b>{change.title}</b>
        <span className="set-help">
          {PHASE[change.phase]}
          {(change.phase === "building" || change.phase === "failed") && `: ${change.step.toLowerCase()}`}
          {change.phase === "editing" && ". When it finishes, look at the changes and build them."}
          {change.phase === "building" && ". The first build takes several minutes; you can close Gitmur meanwhile."}
          {change.phase === "ready" && `. It passed every check.${asking ? " Starting it ends the agents open in the panel below." : ""}`}
        </span>
      </p>
      {change.log && (
        <details open={change.phase === "failed"}>
          <summary>Build log</summary>
          <pre ref={log}>{change.log}</pre>
        </details>
      )}
      <div className="set-actions">
        {change.phase === "ready" && change.version && (
          <Button variant="solid" loading={busy === `use ${change.version}`} onClick={() => use(change.version)}>
            Restart into it
          </Button>
        )}
        {change.phase === "failed" && (
          <Button variant="solid" loading={busy === "fix"} onClick={() => void run("fix", () => api.fixGitmurChange(command))}>
            Send it to {agent}
          </Button>
        )}
        {(change.phase === "editing" || change.phase === "failed") && (
          <Button variant={change.phase === "editing" ? "solid" : "bay"} loading={busy === "build"} onClick={() => void run("build", api.buildGitmurChange)}>
            {change.phase === "failed" ? "Build again" : "Build"}
          </Button>
        )}
        <Button onClick={() => void openRepository(change.path)}>Look at the changes</Button>
        <Button
          variant="danger"
          loading={busy === "discard"}
          onBlur={() => setDiscarding(false)}
          onClick={() => (discarding ? void run("discard", api.discardGitmurChange) : setDiscarding(true))}
        >
          {discarding ? "Yes, discard it" : "Discard…"}
        </Button>
      </div>
    </div>
  );
}

function Versions({ versions, running, busy, use }: { versions: GitmurVersion[]; running: string | null; busy: string | null; use: (id: string | null) => void }) {
  return (
    <div className="customize-versions">
      <h4 className="set-label">Your versions</h4>
      <ul>
        {[...versions.map((v) => ({ id: v.id as string | null, title: v.title, when: age(v.time) })), { id: null, title: "The original", when: "" }].map((v) => (
          <li key={v.id ?? "original"}>
            <span className="ell" title={v.title}>
              {v.title}
            </span>
            <span className="m">{v.when}</span>
            {v.id === running ? (
              <span className="m">running</span>
            ) : (
              <Button size="sm" loading={busy === `use ${v.id}`} onClick={() => use(v.id)}>
                Restart into it
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
