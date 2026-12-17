import { useEffect } from "react";
import { Button } from "../../components/Button";
import { Card } from "../../components/Dock";
import { ErrorStrip } from "../../components/ErrorStrip";
import { Icon } from "../../components/Icon";
import { resolveCurrentVersion, useUpdater } from "../../hooks/updater";
import { isTauri } from "../../ipc/api";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

function formatReleaseDate(dateStr?: string): string | null {
  if (!dateStr) return null;
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/** Shows the running Gitmur version, checks GitHub Releases, and downloads & installs signed updates. */
export function UpdateCard() {
  const status = useUpdater((s) => s.status);
  const currentVersion = useUpdater((s) => s.currentVersion);
  const available = useUpdater((s) => s.available);
  const progress = useUpdater((s) => s.progress);
  const error = useUpdater((s) => s.error);
  const checkForUpdates = useUpdater((s) => s.checkForUpdates);
  const installUpdate = useUpdater((s) => s.installUpdate);
  const relaunchApp = useUpdater((s) => s.relaunchApp);

  useEffect(() => {
    void resolveCurrentVersion();
  }, []);

  const versionLabel = `v${currentVersion ?? "0.1.0"}`;
  const busyInstalling = status === "downloading" || status === "installing";
  const pct =
    progress && progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;
  const releaseDate = formatReleaseDate(available?.date);

  return (
    <Card className="set-card update-card">
      <div className="update-head">
        <div>
          <div className="update-title-row">
            <h3 className="set-label">Updates</h3>
            <span className="update-version-pill mono">{versionLabel}</span>
            {status === "upToDate" && (
              <span className="update-badge update-badge-good">
                <Icon name="check" size={12} />
                Up to date
              </span>
            )}
            {available && status !== "ready" && (
              <span className="update-badge update-badge-live">
                v{available.version} available
              </span>
            )}
            {status === "ready" && (
              <span className="update-badge update-badge-good">
                <Icon name="check" size={12} />
                Installed
              </span>
            )}
          </div>
          <p className="set-help" aria-live="polite">
            {status === "checking" && "Checking GitHub Releases for a newer signed build…"}
            {status === "upToDate" &&
              (isTauri
                ? `You are running the latest version of Gitmur (${versionLabel}).`
                : `Demo preview (${versionLabel}). Desktop builds check GitHub Releases for signed updates.`)}
            {status === "available" &&
              available &&
              `Gitmur v${available.version}${releaseDate ? ` (${releaseDate})` : ""} is ready to download and install.`}
            {status === "downloading" &&
              available &&
              `Downloading Gitmur v${available.version}…`}
            {status === "installing" &&
              available &&
              `Installing Gitmur v${available.version}… Approve the system prompt if asked.`}
            {status === "ready" &&
              `The update is installed. Restart Gitmur to switch to v${available?.version ?? "the new version"}.`}
            {(status === "idle" || status === "error") &&
              !available &&
              "Gitmur checks GitHub Releases automatically on launch and verifies updates with a minisign key."}
            {status === "error" &&
              available &&
              `Gitmur v${available.version} is available to install.`}
          </p>
        </div>
      </div>

      {busyInstalling && (
        <div className="update-progress" aria-live="polite">
          <div
            className={`update-progress-track ${pct === null || status === "installing" ? "indeterminate" : ""}`}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={status === "installing" ? 100 : (pct ?? undefined)}
            aria-label="Update download progress"
          >
            <div
              className="update-progress-fill"
              style={pct !== null && status !== "installing" ? { width: `${pct}%` } : undefined}
            />
          </div>
          <div className="update-progress-meta mono">
            <span>
              {status === "installing"
                ? "Verifying signature & installing package…"
                : progress
                  ? progress.total
                    ? `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`
                    : formatBytes(progress.downloaded)
                  : "Starting download…"}
            </span>
            {pct !== null && <span>{status === "installing" ? "100%" : `${pct}%`}</span>}
          </div>
        </div>
      )}

      {available?.body && (
        <div className="update-notes">
          <p className="update-notes-title">
            Release notes{releaseDate ? ` · ${releaseDate}` : ""}
          </p>
          <pre className="update-notes-body">{available.body}</pre>
        </div>
      )}

      {error && (
        <ErrorStrip
          error={error}
          title={available ? "Could not finish updating" : "Could not check for updates"}
          onRetry={
            busyInstalling
              ? undefined
              : () => void (available ? installUpdate() : checkForUpdates({ silent: false }))
          }
        />
      )}

      <div className="set-actions update-actions">
        {status === "ready" ? (
          <Button variant="solid" icon="up" onClick={() => void relaunchApp()}>
            Restart now
          </Button>
        ) : (
          available && (
            <Button
              variant="solid"
              icon="down"
              loading={busyInstalling}
              onClick={() => void installUpdate()}
            >
              Update & restart
            </Button>
          )
        )}
        <Button
          variant="bay"
          icon="fetch"
          loading={status === "checking"}
          disabled={busyInstalling}
          onClick={() => void checkForUpdates({ silent: false })}
        >
          Check for updates
        </Button>
      </div>
    </Card>
  );
}
