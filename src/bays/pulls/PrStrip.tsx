import { forwardRef } from "react";
import { Strip } from "../../components/Strip";
import type { Account, PullRequest } from "../../ipc/types";
import { useBranchColors } from "../../hooks/data";
import { FORGE_LABEL, FORGE_SHORT, ago, checksText, prKey, reviewText, who } from "./model";

export function ForgeBadge({ forge }: { forge: PullRequest["forge"] }) {
  return (
    <span className="forge-badge mono" title={FORGE_LABEL[forge]} aria-label={FORGE_LABEL[forge]}>
      {FORGE_SHORT[forge]}
    </span>
  );
}

export const PrStrip = forwardRef<
  HTMLDivElement,
  { pr: PullRequest; selected: boolean; accounts: Account[] | undefined; onPick: () => void; onOpen: () => void; onMenu?: (e: React.MouseEvent) => void }
>(function PrStrip({ pr, selected, accounts, onPick, onOpen, onMenu }, ref) {
  const checks = checksText(pr.checks);
  const review = reviewText(pr);
  const key = prKey(pr);
  const colors = useBranchColors();
  return (
    <Strip
      ref={ref}
      id={`pr-${key}`}
      data-flip-key={key}
      role="option"
      aria-selected={selected}
      aria-label={`#${pr.number} ${pr.title}, ${FORGE_LABEL[pr.forge]}, ${checks.text}, ${review.text}${pr.changedSinceSeen ? `, changed: ${pr.changeNote ?? "since you last looked"}` : ""}`}
      surface="pr"
      lane={colors.of(pr.sourceBranch)}
      selected={selected}
      cocked={pr.reviews.requestedFromMe}
      changed={pr.changedSinceSeen}
      className="pr-strip"
      onClick={onPick}
      onDoubleClick={onOpen}
      onContextMenu={onMenu}
    >
      <div className="pr-top">
        <span className="pr-title">
          <b className="pr-num">#{pr.number}</b> {pr.title}
        </span>
        <ForgeBadge forge={pr.forge} />
      </div>
      <div className="pr-branch mono m">
        <span className="ell">
          {pr.sourceBranch} → {pr.targetBranch}
        </span>
        <span className="pr-author">· {who(pr.author, pr.forge, accounts)}</span>
      </div>
      <div className="pr-status mono">
        <span className={`pr-checks tone-${checks.tone}`}>{checks.text}</span>
        <span className={`pr-review tone-${review.tone}`}>{review.text}</span>
      </div>
      {pr.changedSinceSeen && pr.changeNote && (
        <div className="pr-note">
          {pr.changeNote} · {ago(pr.updatedAt)}
        </div>
      )}
    </Strip>
  );
});
