import { useEffect } from "react";
import { create } from "zustand";
import type { DownloadEvent, Update } from "@tauri-apps/plugin-updater";
import { isTauri } from "../ipc/api";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "installing"
  | "ready"
  | "error";

export interface AvailableUpdate {
  version: string;
  body?: string;
  date?: string;
}

export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

export interface CheckForUpdatesOptions {
  silent?: boolean;
}

export interface UpdaterState {
  status: UpdateStatus;
  currentVersion: string | null;
  available: AvailableUpdate | null;
  progress: UpdateProgress | null;
  error: string | null;
  dismissed: boolean;
  checkForUpdates: (opts?: CheckForUpdatesOptions) => Promise<void>;
  installUpdate: () => Promise<void>;
  relaunchApp: () => Promise<void>;
  dismissUpdate: () => void;
}

const FALLBACK_VERSION = "0.1.0";
const STARTUP_CHECK_DELAY_MS = 3_500;

let pendingUpdate: Update | null = null;
let versionPromise: Promise<string> | null = null;
let startupChecked = false;

async function releasePendingUpdate(next: Update | null = null): Promise<void> {
  const prev = pendingUpdate;
  pendingUpdate = next;
  if (prev && prev !== next) {
    await prev.close().catch(() => undefined);
  }
}

function rawErrorText(err: unknown): string {
  if (!err) return "Unknown updater error.";
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  const maybe = err as { message?: unknown };
  if (typeof maybe.message === "string") return maybe.message;
  return String(err);
}

function humanizeCheckError(err: unknown): string {
  const raw = rawErrorText(err);
  const lower = raw.toLowerCase();

  if (
    lower.includes("could not fetch a valid release json") ||
    lower.includes("404") ||
    lower.includes("release not found")
  ) {
    return "No published release manifest was found on GitHub yet.";
  }
  if (
    lower.includes("targets") &&
    lower.includes("platforms")
  ) {
    return "The latest release does not include an update package for this platform yet.";
  }
  if (
    lower.includes("dns error") ||
    lower.includes("connection") ||
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("network") ||
    lower.includes("error sending request") ||
    lower.includes("offline")
  ) {
    return "Could not reach GitHub Releases. Check your network connection and try again.";
  }
  return raw;
}

function humanizeInstallError(err: unknown, duringInstallStep: boolean): string {
  const raw = rawErrorText(err);
  const lower = raw.toLowerCase();

  if (
    lower.includes("authentication failed") ||
    lower.includes("cancelled") ||
    lower.includes("canceled") ||
    lower.includes("user canceled") ||
    (duringInstallStep &&
      (lower.includes("failed to install package") ||
        lower.includes("failed to install .deb package") ||
        lower.includes("permission denied") ||
        lower.includes("failed to move the new app into place")))
  ) {
    return "Update installation was cancelled or did not receive administrator permission. You can try again whenever you are ready.";
  }
  if (
    lower.includes("signature") ||
    lower.includes("minisign") ||
    lower.includes("signed for version")
  ) {
    return "Downloaded update failed signature verification and was not installed.";
  }
  if (
    lower.includes("download request failed") ||
    lower.includes("error sending request") ||
    lower.includes("connection") ||
    lower.includes("network")
  ) {
    return "Download was interrupted. Check your connection and try again.";
  }
  return raw;
}

export async function resolveCurrentVersion(): Promise<string> {
  const existing = useUpdater.getState().currentVersion;
  if (existing) return existing;
  if (!isTauri) {
    useUpdater.setState({ currentVersion: FALLBACK_VERSION });
    return FALLBACK_VERSION;
  }
  if (!versionPromise) {
    versionPromise = import("@tauri-apps/api/app")
      .then((m) => m.getVersion())
      .catch(() => FALLBACK_VERSION)
      .then((v) => {
        useUpdater.setState({ currentVersion: v });
        return v;
      })
      .finally(() => {
        versionPromise = null;
      });
  }
  return versionPromise;
}

export const useUpdater = create<UpdaterState>((set, get) => ({
  status: "idle",
  currentVersion: isTauri ? null : FALLBACK_VERSION,
  available: null,
  progress: null,
  error: null,
  dismissed: false,

  checkForUpdates: async (opts) => {
    const silent = !!opts?.silent;
    const cur = get().status;
    if (cur === "checking" || cur === "downloading" || cur === "installing") {
      return;
    }

    const version = await resolveCurrentVersion();

    if (!isTauri) {
      set({
        currentVersion: version,
        status: "upToDate",
        available: null,
        progress: null,
        error: null,
      });
      return;
    }

    const previousAvailable = get().available;
    set({
      status: "checking",
      error: null,
    });

    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check();

      if (!update) {
        await releasePendingUpdate(null);
        set({
          status: "upToDate",
          available: null,
          progress: null,
          error: null,
        });
        return;
      }

      const sameDismissedVersion =
        silent && get().dismissed && previousAvailable?.version === update.version;

      await releasePendingUpdate(update);
      set({
        currentVersion: update.currentVersion || version,
        status: "available",
        available: {
          version: update.version,
          ...(update.body ? { body: update.body } : {}),
          ...(update.date ? { date: update.date } : {}),
        },
        progress: null,
        error: null,
        dismissed: sameDismissedVersion,
      });
    } catch (err) {
      if (silent) {
        set({
          status: previousAvailable ? "available" : "idle",
          error: null,
        });
        return;
      }
      set({
        status: "error",
        error: humanizeCheckError(err),
      });
    }
  },

  installUpdate: async () => {
    const { status, available } = get();
    if (status === "downloading" || status === "installing") return;
    if (!isTauri) return;

    if (!pendingUpdate) {
      await get().checkForUpdates({ silent: false });
      if (!pendingUpdate) return;
    }

    const active = pendingUpdate;
    let downloaded = 0;
    let total: number | null = null;
    let reachedInstallStep = false;

    set({
      status: "downloading",
      progress: { downloaded: 0, total: null },
      error: null,
    });

    try {
      await active.downloadAndInstall((event: DownloadEvent) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? null;
          downloaded = 0;
          set({
            status: "downloading",
            progress: { downloaded, total },
          });
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          set({
            status: "downloading",
            progress: { downloaded, total },
          });
        } else if (event.event === "Finished") {
          reachedInstallStep = true;
          set({
            status: "installing",
            progress: { downloaded, total: total ?? downloaded },
          });
        }
      });

      await releasePendingUpdate(null);
      set({
        status: "ready",
        progress: null,
        error: null,
      });

      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (err) {
      set({
        status: "error",
        available: available ?? { version: active.version },
        progress: null,
        error: humanizeInstallError(err, reachedInstallStep),
      });
    }
  },

  relaunchApp: async () => {
    if (!isTauri) return;
    try {
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (err) {
      set({
        status: "error",
        error: rawErrorText(err),
      });
    }
  },

  dismissUpdate: () => set({ dismissed: true }),
}));

export const checkForUpdates = (opts?: CheckForUpdatesOptions) =>
  useUpdater.getState().checkForUpdates(opts);

export const installUpdate = () => useUpdater.getState().installUpdate();

export const relaunchApp = () => useUpdater.getState().relaunchApp();

export const dismissUpdate = () => useUpdater.getState().dismissUpdate();

/** Silently checks for a newer Gitmur release once shortly after boot when running in Tauri. */
export function useStartupUpdateCheck(): void {
  useEffect(() => {
    void resolveCurrentVersion();
    if (!isTauri || startupChecked) return;
    const timer = setTimeout(() => {
      if (startupChecked) return;
      startupChecked = true;
      void useUpdater.getState().checkForUpdates({ silent: true });
    }, STARTUP_CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
}
