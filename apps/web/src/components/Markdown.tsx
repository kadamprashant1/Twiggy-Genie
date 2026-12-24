import { Fragment, type ReactNode } from "react";

type Block =
  | { kind: "p"; text: string }
  | { kind: "label"; text: string }
  | { kind: "h"; level: number; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "code"; text: string };

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<Fragment key={`${keyPrefix}-t${index++}`}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={`${keyPrefix}-b${index++}`} className="font-extrabold text-ink">
          {renderInline(token.slice(2, -2), `${keyPrefix}-b${index}`)}
        </strong>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={`${keyPrefix}-c${index++}`}
          className="rounded-md border border-line bg-surface px-1.5 py-0.5 font-mono text-[0.82em] text-ink"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      nodes.push(
        <em key={`${keyPrefix}-i${index++}`} className="italic">
          {renderInline(token.slice(1, -1), `${keyPrefix}-i${index}`)}
        </em>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={`${keyPrefix}-t${index++}`}>{text.slice(lastIndex)}</Fragment>);
  }
  return nodes;
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let codeLines: string[] = [];
  let inCode = false;

  const flushParagraph = () => {
    const text = paragraph.join(" ").trim();
    if (!text) {
      paragraph = [];
      return;
    }
    const label = text.match(/^\*\*([^*]+?)\*\*:?$/);
    if (label) blocks.push({ kind: "label", text: label[1].trim() });
    else blocks.push({ kind: "p", text });
    paragraph = [];
  };

  for (const raw of lines) {
    const trimmed = raw.trim();

    if (trimmed.startsWith("```")) {
      if (inCode) {
        blocks.push({ kind: "code", text: codeLines.join("\n") });
        codeLines = [];
        inCode = false;
      } else {
        flushParagraph();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(raw);
      continue;
    }
    if (!trimmed) {
      flushParagraph();
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph();
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      flushParagraph();
      blocks.push({ kind: "h", level: heading[1].length, text: heading[2] });
      continue;
    }

    const label = trimmed.match(/^\*\*([^*]+?)\*\*:?$/);
    if (label) {
      flushParagraph();
      blocks.push({ kind: "label", text: label[1].trim() });
      continue;
    }

    const bullet = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bullet) {
      flushParagraph();
      const last = blocks[blocks.length - 1];
      if (last?.kind === "ul") last.items.push(bullet[1]);
      else blocks.push({ kind: "ul", items: [bullet[1]] });
      continue;
    }

    const ordered = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (ordered) {
      flushParagraph();
      const last = blocks[blocks.length - 1];
      if (last?.kind === "ol") last.items.push(ordered[1]);
      else blocks.push({ kind: "ol", items: [ordered[1]] });
      continue;
    }

    // Indented text after a list item is a continuation of that item.
    if (/^\s+/.test(raw)) {
      const last = blocks[blocks.length - 1];
      if (last?.kind === "ul" || last?.kind === "ol") {
        last.items[last.items.length - 1] = `${last.items[last.items.length - 1]} ${trimmed}`;
        continue;
      }
    }

    paragraph.push(trimmed);
  }

  if (inCode && codeLines.length > 0) blocks.push({ kind: "code", text: codeLines.join("\n") });
  flushParagraph();
  return blocks;
}

/** Minimal, safe Markdown renderer for assistant replies: paragraphs, headings, bold, italics, inline code, lists. */
export function Markdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);

  return (
    <div className="space-y-2.5">
      {blocks.map((block, index) => {
        if (block.kind === "p") {
          return (
            <p key={index} className="leading-7">
              {renderInline(block.text, `p${index}`)}
            </p>
          );
        }
        if (block.kind === "label") {
          return (
            <p key={index} className="mt-3 text-sm font-extrabold text-tomato first:mt-0">
              {renderInline(block.text, `l${index}`)}
            </p>
          );
        }
        if (block.kind === "h") {
          return block.level <= 2 ? (
            <p key={index} className="mt-3 text-base font-extrabold leading-6 text-ink first:mt-0">
              {renderInline(block.text, `h${index}`)}
            </p>
          ) : (
            <p key={index} className="mt-3 text-sm font-extrabold leading-6 text-ink first:mt-0">
              {renderInline(block.text, `h${index}`)}
            </p>
          );
        }
        if (block.kind === "ul") {
          return (
            <ul key={index} className="list-disc space-y-1.5 pl-5 marker:text-tomato">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex} className="pl-0.5 leading-6">
                  {renderInline(item, `u${index}-${itemIndex}`)}
                </li>
              ))}
            </ul>
          );
        }
        if (block.kind === "ol") {
          return (
            <ol key={index} className="list-decimal space-y-1.5 pl-5 marker:font-bold marker:text-tomato">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex} className="pl-0.5 leading-6">
                  {renderInline(item, `o${index}-${itemIndex}`)}
                </li>
              ))}
            </ol>
          );
        }
        return (
          <pre
            key={index}
            className="overflow-x-auto rounded-xl border border-line bg-surface p-3 font-mono text-xs leading-5 text-ink"
          >
            {block.text}
          </pre>
        );
      })}
    </div>
  );
}
