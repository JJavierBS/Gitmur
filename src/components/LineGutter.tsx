import { laneVar } from "../lib/lanes";

const TRUNK_X = 14;
const NODE_X = 40;

/** "tail" runs on a little past the row, so the last fork still leaves from the trunk. */
export type GutterPart = "through" | "start" | "end" | "tail" | "none";

/**
 * A row's piece of the line drawing to its left. The trunk runs vertically; a branch leaves it
 * through one elbow and ends in its node. Pieces overlap the row gap so lines never break.
 */
export function LineGutter({ height, lane, trunkLane, trunk, fork, hollow, here }: {
  height: number;
  lane: number;
  trunkLane: number;
  /** How the trunk crosses this row. */
  trunk: GutterPart;
  /** Draw the elbow from the trunk to a node at the right; otherwise the node sits on the trunk. */
  fork: boolean;
  hollow?: boolean;
  here?: boolean;
}) {
  const mid = height / 2;
  const x = fork ? NODE_X : TRUNK_X;
  const top = trunk === "start" || trunk === "none" ? mid : 0;
  const bottom = trunk === "tail" ? height + 10 : trunk === "through" || trunk === "start" ? height : mid;
  return (
    <svg className="gutter" width={56} height={height} aria-hidden>
      {trunk !== "none" && <path d={`M${TRUNK_X} ${top}V${bottom}`} stroke={laneVar(trunkLane)} />}
      {fork && <path d={`M${TRUNK_X} ${height}Q${TRUNK_X} ${mid} ${TRUNK_X + 14} ${mid}H${NODE_X}`} stroke={laneVar(lane)} />}
      <path className="gutter-join" d={`M${x} ${mid}H56`} stroke={laneVar(lane)} />
      <circle cx={x} cy={mid} r={here ? 10.5 : 8.5} fill="var(--ground)" />
      <circle cx={x} cy={mid} r={here ? 8 : 6} fill={laneVar(lane)} />
      {here ? <circle cx={x} cy={mid} r={3.5} fill="var(--lit)" /> : hollow && <circle cx={x} cy={mid} r={2.8} fill="var(--ground)" />}
    </svg>
  );
}
