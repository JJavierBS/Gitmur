import { useState } from "react";
import { AGENTS, agentOf } from "../../lib/agents";

/** Chooses which agent Ask opens. Anything that is not a preset is a command of the user's own. */
export function AgentPicker({ value, onChange }: { value: string; onChange: (command: string) => void }) {
  const preset = agentOf(value);
  const [writing, setWriting] = useState(false);
  const custom = writing || !preset;
  return (
    <fieldset className="agent-picker">
      <legend className="set-label">Agent</legend>
      <p className="set-help">Ask opens it in a panel below with your question. It runs as you, with your own sign-in; Gitmur only starts it.</p>
      {AGENTS.map((a) => (
        <label key={a.id} className="agent-option">
          <input
            type="radio"
            name="agent"
            checked={!custom && preset?.id === a.id}
            onChange={() => {
              setWriting(false);
              onChange(a.command);
            }}
          />
          <span>
            <b>{a.name}</b>
            <span className="set-help">{a.note}</span>
          </span>
        </label>
      ))}
      <label className="agent-option">
        <input type="radio" name="agent" checked={custom} onChange={() => setWriting(true)} />
        <span>
          <b>Another command</b>
          <span className="set-help">Put {"{prompt}"} where the question goes.</span>
        </span>
      </label>
      {custom && (
        <div className="field">
          <input aria-label="Agent command" value={value} onChange={(e) => (setWriting(true), onChange(e.target.value))} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
        </div>
      )}
    </fieldset>
  );
}
