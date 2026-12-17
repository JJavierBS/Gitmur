import { useEffect, useState } from "react";
import { handleKeyDown } from "./actions/keyboard";
import { configureActions } from "./actions/registry";
import { handleMenu, lastRepo, openRepository } from "./actions/builtin";
import { Shortcuts } from "./shell/Shortcuts";
import { getBay, useBays } from "./bays/registry";
import { ContextMenu } from "./components/Menu";
import { ErrorStrip } from "./components/ErrorStrip";
import { Skeleton } from "./components/Skeleton";
import { Toasts } from "./components/Toast";
import { useRepoInfo, useSettings } from "./hooks/data";
import { useStartupUpdateCheck } from "./hooks/updater";
import { api, isTauri, onEvent } from "./ipc/api";
import type { RepoChanged } from "./ipc/types";
import { AgentPanel } from "./shell/AgentPanel";
import { ClearanceBar } from "./shell/ClearanceBar";
import { Palette } from "./shell/Palette";
import { PlaceholderBay } from "./shell/PlaceholderBay";
import { Rail } from "./shell/Rail";
import { TopBar } from "./shell/TopBar";
import { UpdateBanner } from "./shell/UpdateBanner";
import { Welcome } from "./shell/Welcome";
import { useHistory } from "./bays/history/store";
import { useApp } from "./state/app";
import { requestClearance } from "./state/clearance";
import { refreshRepo } from "./state/query";
import { runDevScenario } from "./dev";

configureActions({
  context: () => {
    const s = useApp.getState();
    return { repo: s.repo, info: s.info, settings: s.settings, bay: s.bay, panel: s.bay === "history" && useHistory.getState().wip ? "changes" : undefined };
  },
  requestClearance: (op, direct) => requestClearance(op, { direct }),
  openArgument: (actionId) => useApp.getState().openPalette({ actionId }),
});

const DEMO_REPO = "/home/demo/code/tauri-git-client";

let booted = false;

function useBoot(): boolean {
  const [booting, setBooting] = useState(!booted);
  useEffect(() => {
    if (booted) return;
    booted = true;
    const params = new URLSearchParams(location.search);
    void (async () => {
      const launched = params.has("welcome") ? null : await api.launchRepo().catch(() => null);
      const wanted = params.has("welcome")
        ? null
        : (launched ?? params.get("repo") ?? lastRepo() ?? (isTauri ? null : DEMO_REPO));
      if (wanted) await openRepository(wanted);
      setBooting(false);
      void api.appReady().catch(() => undefined);
      if (!isTauri) runDevScenario(params);
    })();
  }, []);
  return booting;
}

function Workspace({ repo }: { repo: string }) {
  const info = useRepoInfo(repo);
  const setInfo = useApp((s) => s.setInfo);
  const bay = useApp((s) => s.bay);
  useBays();
  useEffect(() => {
    if (info.data) setInfo(info.data);
  }, [info.data, setInfo]);
  if (info.isError && !info.data)
    return (
      <div className="boot">
        <ErrorStrip error={info.error} title={`Could not read ${repo}`} onRetry={() => void info.refetch()} />
      </div>
    );
  if (!info.data) return <div className="boot"><Skeleton rows={12} /></div>;
  const Bay = getBay(bay)?.component;
  return (
    <>
      <TopBar repo={repo} info={info.data} />
      <div className="mid">
        <Rail repo={repo} />
        <div className="stage">
          <main className="bay-host" id="bay" aria-label="Bay">
            {Bay ? <Bay key={`${repo}:${bay}`} repo={repo} info={info.data} /> : <PlaceholderBay id={bay} />}
          </main>
          <AgentPanel repo={repo} />
        </div>
      </div>
    </>
  );
}

export function App() {
  const repo = useApp((s) => s.repo);
  const palette = useApp((s) => s.palette);
  const prompt = useApp((s) => s.prompt);
  const settings = useSettings();
  const setSettings = useApp((s) => s.setSettings);
  const booting = useBoot();
  useStartupUpdateCheck();

  useEffect(() => {
    if (settings.data) setSettings(settings.data);
  }, [settings.data, setSettings]);

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent<RepoChanged>("repo-changed", (p) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const cur = useApp.getState().repo;
        if (cur && (!p?.path || p.path === cur)) refreshRepo(cur, "external");
      }, 120);
    });
    const offMenu = onEvent<string>("menu", (id) => typeof id === "string" && handleMenu(id));
    return () => {
      clearTimeout(timer);
      void off.then((f) => f());
      void offMenu.then((f) => f());
    };
  }, []);

  return (
    <div className={`win ${repo ? "" : "win-welcome"}`}>
      {booting ? <div className="boot"><Skeleton rows={12} /></div> : repo ? <Workspace repo={repo} /> : <Welcome />}
      <ClearanceBar />
      <UpdateBanner />
      {(palette || prompt) && <Palette key={JSON.stringify(palette) + (prompt?.title ?? "")} />}
      {useApp((s) => s.shortcuts) && <Shortcuts />}
      <ContextMenu />
      <Toasts />
    </div>
  );
}
