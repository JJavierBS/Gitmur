import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { useUpdater } from "../hooks/updater";
import "../bays/settings/settings.css";

/** Non-intrusive floating pill shown when a signed Gitmur update is ready to install. */
export function UpdateBanner() {
  const status = useUpdater((s) => s.status);
  const available = useUpdater((s) => s.available);
  const progress = useUpdater((s) => s.progress);
  const dismissed = useUpdater((s) => s.dismissed);
  const installUpdate = useUpdater((s) => s.installUpdate);
  const relaunchApp = useUpdater((s) => s.relaunchApp);
  const dismissUpdate = useUpdater((s) => s.dismissUpdate);

  const visible =
    !dismissed &&
    available !== null &&
    (status === "available" ||
      status === "downloading" ||
      status === "installing" ||
      status === "ready");

  if (!visible || !available) return null;

  const busy = status === "downloading" || status === "installing";
  const pct =
    progress && progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  const label =
    status === "downloading"
      ? `Downloading Gitmur v${available.version}${pct !== null ? ` (${pct}%)` : "…"}`
      : status === "installing"
        ? `Installing Gitmur v${available.version}…`
        : status === "ready"
          ? `Gitmur v${available.version} is ready`
          : `Gitmur v${available.version} is available`;

  return (
    <div className="update-banner" role="status" aria-live="polite">
      {busy ? (
        <span className="spinner update-banner-spin" aria-hidden />
      ) : (
        <i className="update-banner-dot" aria-hidden />
      )}
      <span className="update-banner-text ell">{label}</span>
      {status === "ready" ? (
        <Button variant="solid" size="sm" onClick={() => void relaunchApp()}>
          Restart
        </Button>
      ) : (
        <Button
          variant="solid"
          size="sm"
          loading={busy}
          onClick={() => void installUpdate()}
        >
          Update
        </Button>
      )}
      <button
        type="button"
        className="update-banner-dismiss"
        aria-label="Dismiss update notification"
        title="Dismiss"
        disabled={busy}
        onClick={dismissUpdate}
      >
        <Icon name="x" size={12} />
      </button>
    </div>
  );
}
