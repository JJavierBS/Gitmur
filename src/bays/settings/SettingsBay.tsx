import { useEffect, useState } from "react";
import { CustomizeCard } from "./CustomizeCard";
import { UpdateCard } from "./UpdateCard";
import { AgentPicker } from "./AgentPicker";
import { Button } from "../../components/Button";
import { Card } from "../../components/Dock";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Icon } from "../../components/Icon";
import { PaneHeader } from "../../components/Pane";
import { Skeleton } from "../../components/Skeleton";
import { Strip } from "../../components/Strip";
import { useAccounts, useSettings } from "../../hooks/data";
import { api } from "../../ipc/api";
import type { Account, ForgeKind, Settings } from "../../ipc/types";
import { useApp } from "../../state/app";
import { errorMessage, queryClient } from "../../state/query";
import { toast } from "../../state/toast";
import { FORGE_LABEL } from "../pulls/model";
import { accountsChanged } from "../pulls/queries";
import type { BayProps } from "../registry";
import "./settings.css";

const SOURCE: Record<string, string> = { keychain: "token in the OS keychain", env: "token from the environment", gh: "imported from the gh CLI" };

function AccountRow({ a }: { a: Account }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await api.removeAccount(a.kind);
      toast(`Removed the ${FORGE_LABEL[a.kind]} account; its token is gone from the keychain.`, "good");
      accountsChanged();
    } catch (e) {
      toast(errorMessage(e), "danger");
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };
  return (
    <Strip className="acct-strip" holder="var(--good)">
      <span className="acct-kind">{FORGE_LABEL[a.kind]}</span>
      <span className="mono ell">{a.username}</span>
      <span className="m ell">{SOURCE[a.source] ?? a.source}</span>
      <span className="acct-actions">
        {confirm ? (
          <>
            <Button variant="ink" size="sm" onClick={() => setConfirm(false)} disabled={busy}>
              Keep
            </Button>
            <Button variant="inkSolid" size="sm" onClick={() => void remove()} loading={busy} autoFocus>
              Remove token
            </Button>
          </>
        ) : (
          <Button variant="ink" size="sm" onClick={() => setConfirm(true)} disabled={a.source === "env"} title={a.source === "env" ? "Unset the environment variable to remove this account" : undefined}>
            Remove…
          </Button>
        )}
      </span>
    </Strip>
  );
}

function AddAccount({ kind, existing }: { kind: ForgeKind; existing: boolean }) {
  const [user, setUser] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const bb = kind === "bitbucket";
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim() || (bb && !user.trim())) return;
    setBusy(true);
    setError(null);
    try {
      const a = await api.setToken(kind, bb ? user.trim() : "", token.trim());
      setToken("");
      setUser("");
      toast(`${FORGE_LABEL[kind]} connected as ${a.username}. The token is in your OS keychain.`, "good");
      accountsChanged();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const importGh = async () => {
    setBusy(true);
    setError(null);
    try {
      const a = await api.importGhCli();
      if (a) {
        toast(`Imported ${a.username} from the gh CLI.`, "good");
        accountsChanged();
      } else setError({ kind: "noAccount", message: "The gh CLI is not signed in. Run gh auth login first, or paste a token." });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="add-card">
      <form onSubmit={(e) => void submit(e)} className="add-form" aria-label={`${existing ? "Replace" : "Add"} ${FORGE_LABEL[kind]} account`}>
        <p className="add-title">
          {existing ? "Replace" : "Add"} {FORGE_LABEL[kind]} {bb ? "API token" : "token"}
        </p>
        <p className="add-help">
          {bb
            ? "Create an API token in your Atlassian account under Security, API tokens, with read and write scopes for repositories and pull requests. Bitbucket signs in with your Atlassian email plus that token."
            : "Create a fine-grained or classic personal access token on GitHub under Settings, Developer settings, with access to repository contents, pull requests and issues. Add access to projects to move issues on a GitHub project board."}
        </p>
        {bb && (
          <label className="field">
            <span>Atlassian email</span>
            <input type="email" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="email" placeholder="you@example.com" required />
          </label>
        )}
        <label className="field">
          <span>{bb ? "API token" : "Token"}</span>
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} placeholder={bb ? "ATATT…" : "github_pat_… or ghp_…"} required />
        </label>
        {!!error && <ErrorStrip error={error} title={`${FORGE_LABEL[kind]} did not accept it`} />}
        <div className="add-actions">
          <Button type="submit" variant="inkSolid" icon="key" loading={busy} disabled={!token.trim() || (bb && !user.trim())}>
            Check and save
          </Button>
          {!bb && (
            <Button variant="ink" onClick={() => void importGh()} disabled={busy}>
              Import from gh CLI
            </Button>
          )}
          <span className="add-note">Checked against {FORGE_LABEL[kind]} once, then stored only in the OS keychain.</span>
        </div>
      </form>
    </Card>
  );
}

function NumberField({ label, help, value, min, max, unit, onChange }: { label: string; help: string; value: number; min: number; max: number; unit: string; onChange: (v: number) => void }) {
  const id = `set-${label.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <div className="set-row">
      <label htmlFor={id} className="set-label">
        {label}
        <span className="set-help">{help}</span>
      </label>
      <span className="num-field">
        <input id={id} type="number" min={min} max={max} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(e.target.valueAsNumber)} />
        <span className="m">{unit}</span>
      </span>
    </div>
  );
}

export function SettingsBay(_props: BayProps) {
  const accounts = useAccounts();
  const settings = useSettings();
  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (settings.data && !form) setForm(settings.data);
  }, [settings.data, form]);

  const dirty = !!form && !!settings.data && JSON.stringify(form) !== JSON.stringify(settings.data);
  const invalid =
    !form ||
    !form.agentCommand.trim() ||
    !(form.journalRetentionDays >= 1 && form.journalRetentionDays <= 365) ||
    !(form.fetchIntervalMinutes >= 0 && form.fetchIntervalMinutes <= 1440) ||
    !(form.diffContextLines >= 0 && form.diffContextLines <= 50) ||
    ![form.journalRetentionDays, form.fetchIntervalMinutes, form.diffContextLines].every(Number.isInteger);

  const save = async () => {
    if (!form || invalid) return;
    setSaving(true);
    try {
      await api.saveSettings(form);
      useApp.getState().setSettings(form);
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      toast("Settings saved.", "good");
    } catch (e) {
      toast(`Settings not saved: ${errorMessage(e)}`, "danger");
    } finally {
      setSaving(false);
    }
  };

  /** This one saves as soon as it is toggled, so the next operation already behaves the new way. */
  const toggleConfirm = async (confirmBeforeRun: boolean) => {
    if (!form || !settings.data) return;
    set({ confirmBeforeRun });
    const next = { ...settings.data, confirmBeforeRun };
    try {
      await api.saveSettings(next);
      useApp.getState().setSettings(next);
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
    } catch (e) {
      set({ confirmBeforeRun: !confirmBeforeRun });
      toast(`Setting not saved: ${errorMessage(e)}`, "danger");
    }
  };

  const has = (k: ForgeKind) => !!accounts.data?.some((a) => a.kind === k);
  const set = (p: Partial<Settings>) => form && setForm({ ...form, ...p });
  const back = () => {
    const prev = useApp.getState().previousBay;
    useApp.getState().setBay(prev === "settings" ? "history" : prev);
  };

  return (
    <div className="bay-grid settings-grid">
      <section className="pane settings-pane" aria-label="Settings">
        <PaneHeader
          title="Settings"
          tools={
            <Button size="sm" keyLabel="Esc" onClick={back}>
              Close
            </Button>
          }
        />
        <div className="settings-scroll">
          <div className="settings-cols">
            <div>
              <h3 className="label set-section">Forge accounts</h3>
              <p className="set-lead">Gitmur has no account of its own. Tokens for GitHub and Bitbucket live in your OS keychain and are only sent to those forges.</p>
              {accounts.isError ? (
                <ErrorStrip error={accounts.error} title="Could not read accounts" onRetry={() => void accounts.refetch()} />
              ) : !accounts.data ? (
                <Skeleton rows={2} height={34} label="Loading accounts" />
              ) : (
                <>
                  {accounts.data.map((a) => (
                    <AccountRow key={a.kind} a={a} />
                  ))}
                  {!accounts.data.length && (
                    <Strip className="acct-strip" holder="var(--edge-strong)">
                      <Icon name="key" size={14} />
                      <span className="ell">No forge connected. Local git works fully without one.</span>
                    </Strip>
                  )}
                </>
              )}
              {accounts.data && (
                <div className="add-list">
                  {!has("github") && <AddAccount kind="github" existing={false} />}
                  {!has("bitbucket") && <AddAccount kind="bitbucket" existing={false} />}
                  {has("github") && has("bitbucket") && <p className="set-lead">Both forges are connected. Remove one to replace its token.</p>}
                </div>
              )}
            </div>

            <div>
              <UpdateCard />
              <CustomizeCard />
              <h3 className="label set-section">Behaviour</h3>
              {!form ? (
                <Skeleton rows={4} height={40} label="Loading settings" />
              ) : (
                <form
                  className="set-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save();
                  }}
                >
                  <Card className="set-card">
                    <label className="set-check">
                      <input type="checkbox" checked={form.confirmBeforeRun} onChange={(e) => void toggleConfirm(e.target.checked)} />
                      <span>
                        <b>Preview safe operations before running</b>
                        <span className="set-help">
                          Off by default: fetch, pull, push, checkout, branching, stash and other safe, reversible operations run immediately, and the result has a one-click Undo. Destructive operations (force push, discard, hard reset, drop, delete, abort) always ask for confirmation. Turn this on to see what every operation will do before it runs.
                        </span>
                      </span>
                    </label>
                  </Card>
                  <Card className="set-card">
                    <NumberField label="Keep undo history" help="Journal entries and worktree backups older than this are pruned." value={form.journalRetentionDays} min={1} max={365} unit="days" onChange={(v) => set({ journalRetentionDays: v })} />
                    <NumberField label="Fetch in the background every" help="0 turns background fetch off; pull requests and issues refresh on the same interval." value={form.fetchIntervalMinutes} min={0} max={1440} unit="minutes" onChange={(v) => set({ fetchIntervalMinutes: v })} />
                    <NumberField label="Diff context" help="Unchanged lines shown around each change." value={form.diffContextLines} min={0} max={50} unit="lines" onChange={(v) => set({ diffContextLines: v })} />
                  </Card>
                  <Card className="set-card">
                    <AgentPicker value={form.agentCommand} onChange={(agentCommand) => set({ agentCommand })} />
                  </Card>
                  <div className="set-actions">
                    <Button type="submit" variant="solid" loading={saving} disabled={!dirty || invalid}>
                      Save settings
                    </Button>
                    <Button onClick={() => settings.data && setForm(settings.data)} disabled={!dirty || saving}>
                      Revert
                    </Button>
                    <span className="set-status" aria-live="polite">
                      {invalid ? "Check the numbers and the agent command." : dirty ? "Unsaved changes." : "Saved."}
                    </span>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
