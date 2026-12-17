/** A path with the file name first and its folder behind it, so the name is what you read. */
export function FilePath({ path, from }: { path: string; from?: string | null }) {
  const at = path.lastIndexOf("/") + 1;
  return (
    <span className="file-path" title={from ? `${from} → ${path}` : path}>
      <b>{path.slice(at)}</b>
      {at > 0 && <span className="file-dir">{path.slice(0, at - 1)}</span>}
    </span>
  );
}
