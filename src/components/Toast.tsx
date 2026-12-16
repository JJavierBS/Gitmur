import { useToasts } from "../state/toast";
import { Button } from "./Button";
import { Icon } from "./Icon";

/** Transient notes stacked above the clearance bar. Results of git writes go to the bar instead. */
export function Toasts() {
  const items = useToasts((s) => s.items);
  const dismiss = useToasts((s) => s.dismiss);
  if (!items.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          <span>{t.message}</span>
          {t.action && (
            <Button variant="quiet" size="sm" onClick={() => (t.action!.run(), dismiss(t.id))}>
              {t.action.label}
            </Button>
          )}
          <button className="toast-x" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
            <Icon name="x" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
