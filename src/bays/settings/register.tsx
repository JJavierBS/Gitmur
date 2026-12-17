import { registerAction } from "../../actions/registry";
import { useApp } from "../../state/app";
import { registerBay } from "../registry";
import { SettingsBay } from "./SettingsBay";

registerBay({ id: "settings", title: "Settings", component: SettingsBay });

registerAction([
  {
    id: "settings.customize",
    title: "Change Gitmur with your agent",
    group: "Settings",
    keywords: "customize modify itself version",
    run: () => (useApp.getState().setBay("settings"), setTimeout(() => document.getElementById("gitmur-request")?.focus(), 60)),
  },
  { id: "settings.accounts", title: "Forge accounts and tokens", group: "Settings", keywords: "github bitbucket token login keychain", run: () => useApp.getState().setBay("settings") },
  {
    id: "settings.close",
    title: "Close settings",
    group: "Settings",
    bay: "settings",
    shortcut: "escape",
    hidden: true,
    run: () => {
      const prev = useApp.getState().previousBay;
      useApp.getState().setBay(prev === "settings" ? "history" : prev);
    },
  },
]);
