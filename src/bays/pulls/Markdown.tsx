import { useMemo } from "react";
import { api } from "../../ipc/api";
import { parseMarkdown, type Inline } from "./markdownLite";

function Inlines({ items }: { items: Inline[] }) {
  return (
    <>
      {items.map((it, i) => {
        switch (it.kind) {
          case "code":
            return <code key={i}>{it.text}</code>;
          case "strong":
            return <strong key={i}>{it.text}</strong>;
          case "em":
            return <em key={i}>{it.text}</em>;
          case "link":
            return (
              <a
                key={i}
                href={it.href}
                title={it.href}
                onClick={(e) => {
                  e.preventDefault();
                  void api.openExternal(it.href);
                }}
              >
                {it.text}
              </a>
            );
          default:
            return <span key={i}>{it.text}</span>;
        }
      })}
    </>
  );
}

/** PR and issue bodies as formatted plain text. Never renders HTML from the body. */
export function Markdown({ source, empty = "No description." }: { source: string; empty?: string }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  if (!blocks.length) return <p className="md-empty">{empty}</p>;
  return (
    <div className="md">
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "p":
            return (
              <p key={i}>
                <Inlines items={b.inlines} />
              </p>
            );
          case "heading":
            return (
              <p key={i} className={`md-h md-h${Math.min(b.level, 3)}`}>
                <Inlines items={b.inlines} />
              </p>
            );
          case "code":
            return (
              <pre key={i} className="md-code" aria-label={b.lang ? `${b.lang} code` : "code"}>
                {b.text}
              </pre>
            );
          case "list": {
            const L = b.ordered ? "ol" : "ul";
            return (
              <L key={i} className="md-list">
                {b.items.map((it, j) => (
                  <li key={j}>
                    <Inlines items={it} />
                  </li>
                ))}
              </L>
            );
          }
          case "quote":
            return (
              <blockquote key={i} className="md-quote">
                <Inlines items={b.inlines} />
              </blockquote>
            );
          case "rule":
            return <hr key={i} className="md-rule" />;
        }
        return null;
      })}
    </div>
  );
}
