import { bayTitle } from "../bays/registry";
import { PaneHeader } from "../components/Pane";
import { Strip } from "../components/Strip";

/** Shown for a bay id that no module has registered yet (Pull requests, Issues, Conflict…). */
export function PlaceholderBay({ id }: { id: string }) {
  const title = bayTitle(id);
  return (
    <section className="pane placeholder-bay" aria-label={title}>
      <PaneHeader title={title} />
      <Strip lane={3} className="placeholder-strip">
        <div>
          <p className="placeholder-title">{title} is coming in this build</p>
          <p className="m">This bay is registered by a separate module that is not loaded yet. Local git keeps working in History, Changes, Stash and Branches.</p>
        </div>
      </Strip>
    </section>
  );
}
