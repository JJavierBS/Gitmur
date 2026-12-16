import { errorKind, errorMessage } from "../state/query";
import { Button } from "./Button";

const HINTS: Partial<Record<string, string>> = {
  network: "You look offline. Local git keeps working; remote data is from the last fetch.",
  notARepo: "Pick a folder that contains a .git directory.",
  noAccount: "Add a forge account to load this.",
  staleClearance: "The repository changed. Plan the operation again.",
};

/** What failed, what it means, and how to recover. */
export function ErrorStrip({ error, title = "Could not load", onRetry, children }: { error: unknown; title?: string; onRetry?: () => void; children?: React.ReactNode }) {
  const kind = errorKind(error);
  return (
    <div className="strip surface-fail error-strip" role="alert" style={{ "--h": "var(--alert)" } as React.CSSProperties}>
      <i className="holder" aria-hidden />
      <div>
        <p className="error-title">{title}</p>
        <p className="error-msg">{errorMessage(error)}</p>
        {kind && HINTS[kind] && <p className="error-hint">{HINTS[kind]}</p>}
      </div>
      <div className="error-actions">
        {children}
        {onRetry && (
          <Button variant="ink" size="sm" onClick={onRetry}>
            Try again
          </Button>
        )}
      </div>
    </div>
  );
}
