import type { DiffSource, Oid } from "../ipc/types";
import { useAgentPanel } from "../state/agentPanel";
import { agentOf } from "../lib/agents";
import { promptText, useApp } from "../state/app";

export interface AskAbout {
  path: string;
  /** The commit whose change is being read; omit it for uncommitted work. */
  oid?: Oid;
  source?: DiffSource;
  /** Lines in view, counted from 1 in the new version of the file. */
  lines?: [number, number];
}

export function agentPrompt(about: AskAbout, question: string): string {
  const where = about.oid ? `in commit ${about.oid.slice(0, 10)}` : about.source === "staged" ? "that are staged" : "that are not committed yet";
  const lines = about.lines ? `, around lines ${about.lines[0]}-${about.lines[1]}` : "";
  return `About the changes to ${about.path} ${where}${lines}: ${question}\n\nAnswer from what you remember of making them and from the diff. Only explain; do not change any files.`;
}

/** Asks for the question, then opens the agent from Settings in the panel under the view. */
export async function askAgent(about: AskAbout): Promise<void> {
  const { repo, settings } = useApp.getState();
  const agent = agentOf(settings?.agentCommand ?? "")?.name ?? "your agent";
  if (!repo) return;
  const name = about.path.slice(about.path.lastIndexOf("/") + 1);
  const question = await promptText({ title: `Ask ${agent} about ${name}`, initial: "Why did you change this?" });
  if (question?.trim()) useAgentPanel.getState().ask(repo, name, agentPrompt(about, question.trim()));
}
