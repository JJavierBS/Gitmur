export interface AgentPreset {
  id: string;
  name: string;
  command: string;
  /** The same agent in a conversation of its own, open for more questions. */
  fresh: string;
  /** What Ask does with the conversation you already have open. */
  note: string;
}

export const AGENTS: readonly AgentPreset[] = [
  {
    id: "claude",
    name: "Claude Code",
    command: "claude --continue --fork-session {prompt}",
    fresh: "claude {prompt}",
    note: "Asks in a copy of the latest conversation in the repository.",
  },
  {
    id: "codex",
    name: "Codex",
    command: "codex fork --last {prompt}",
    fresh: "codex {prompt}",
    note: "Asks in a copy of the latest conversation in the repository.",
  },
  {
    // Its full-screen mode drops the question when it continues a session, so this uses `run`.
    id: "opencode",
    name: "OpenCode",
    command: "opencode run --continue --fork {prompt}",
    fresh: "opencode --prompt {prompt}",
    note: "Asks in a copy of the latest conversation and prints the answer. To go on, run opencode --continue.",
  },
  {
    id: "antigravity",
    name: "Antigravity",
    command: "agy --continue --prompt-interactive {prompt}",
    fresh: "agy --prompt-interactive {prompt}",
    note: "Asks in the latest conversation itself: it cannot open a copy, so close it elsewhere first.",
  },
];

export const agentOf = (command: string): AgentPreset | undefined => AGENTS.find((a) => a.command === command.trim());

/** The command for work that should not continue an earlier conversation. */
export const freshCommand = (command: string): string => agentOf(command)?.fresh ?? command;
