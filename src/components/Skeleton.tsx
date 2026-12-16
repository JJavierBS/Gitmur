/** Blank strips while data loads; widths vary so it reads as rows, not a block. */
export function Skeleton({ rows = 8, height = 28, label = "Loading" }: { rows?: number; height?: number; label?: string }) {
  return (
    <div className="skeleton" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-strip" style={{ height }}>
          <span style={{ width: `${38 + ((i * 37) % 45)}%` }} />
        </div>
      ))}
    </div>
  );
}

export function SkeletonLine({ width = "60%" }: { width?: string }) {
  return <span className="skeleton-line" style={{ width }} />;
}
