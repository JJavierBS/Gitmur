import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { api, openAgentTerminal } from "../ipc/api";
import { comboFromEvent, isMac } from "../lib/platform";
import { errorMessage } from "../state/query";

/** Combos the app keeps for itself while the terminal has the keyboard. */
export const PANEL_TOGGLE = "mod+shift+j";

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function theme() {
  const ansi = { black: "--raised", red: "--alert", green: "--good", yellow: "--warn", blue: "--syn-call", magenta: "--syn-keyword", cyan: "--syn-type", white: "--soft" };
  const colors: Record<string, string> = { background: token("--well"), foreground: token("--text"), cursor: token("--text"), cursorAccent: token("--well"), selectionBackground: `${token("--edge-strong")}cc` };
  for (const [name, value] of Object.entries(ansi)) {
    colors[name] = token(value);
    colors[`bright${name[0]!.toUpperCase()}${name.slice(1)}`] = token(name === "black" ? "--faint" : name === "white" ? "--text" : value);
  }
  return colors;
}

/** One agent running on a terminal of its own. Unmounting it ends the agent. */
export default function AgentTerminal({ repo, prompt, visible, onEnd }: { repo: string; prompt: string; visible: boolean; onEnd: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const ended = useRef(onEnd);
  ended.current = onEnd;

  useEffect(() => {
    const t = new Terminal({ fontFamily: token("--mono"), fontSize: 14, lineHeight: 1.2, cursorBlink: true, scrollback: 5000, theme: theme(), macOptionIsMeta: true });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current!);
    f.fit();
    term.current = t;
    fit.current = f;

    let id: number | null = null;
    let gone = false;
    // Keys are sent one after another so fast typing cannot arrive out of order.
    let sending = Promise.resolve();
    const send = (data: string) => {
      sending = sending.then(() => (id === null ? undefined : api.terminalWrite(id, data))).catch(() => undefined);
    };
    t.onData(send);
    t.onResize(({ cols, rows }) => id !== null && void api.terminalResize(id, cols, rows).catch(() => undefined));
    t.attachCustomKeyEventHandler((e) => {
      const combo = comboFromEvent(e);
      if (combo === PANEL_TOGGLE) return false;
      if (!isMac && combo === "mod+shift+c") {
        if (e.type === "keydown" && t.hasSelection()) void navigator.clipboard.writeText(t.getSelection());
        e.preventDefault();
        return false;
      }
      if (!isMac && combo === "mod+shift+v") {
        if (e.type === "keydown") void navigator.clipboard.readText().then((text) => t.paste(text), () => undefined);
        e.preventDefault();
        return false;
      }
      return true;
    });

    openAgentTerminal(repo, prompt, t.cols, t.rows, (o) => {
      if (gone) return;
      if (o instanceof Uint8Array) return t.write(o);
      t.write(`\r\n\x1b[2m${o.ended ? `Ended with status ${o.ended}.` : "Ended."}\x1b[0m\x1b[?25l`);
      t.options.disableStdin = true;
      ended.current();
    }).then(
      (opened) => {
        if (gone) return void api.terminalClose(opened);
        id = opened;
        void api.terminalResize(opened, t.cols, t.rows).catch(() => undefined);
      },
      (e) => {
        if (gone) return;
        t.write(`Could not open the agent: ${errorMessage(e)}`);
        ended.current();
      },
    );
    t.focus();
    const watch = new ResizeObserver(() => host.current?.offsetParent && f.fit());
    watch.observe(host.current!);
    return () => {
      gone = true;
      watch.disconnect();
      if (id !== null) void api.terminalClose(id).catch(() => undefined);
      t.dispose();
    };
    // A tab is one question: its props never change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!visible) return;
    fit.current?.fit();
    term.current?.focus();
  }, [visible]);

  return <div className="agent-term" ref={host} hidden={!visible} />;
}
