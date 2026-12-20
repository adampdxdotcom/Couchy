import React from 'react';

/**
 * Safely converts simple inline markdown (**bold**, *italic*, `code`) into React nodes.
 */
function renderInlineMarkdown(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-zinc-100">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key++} className="italic text-zinc-200">
          {token.slice(1, -1)}
        </em>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="px-1 py-0.5 rounded bg-zinc-950 border border-zinc-800 font-mono text-[11px] text-indigo-200"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/**
 * Renders multi-paragraph and bulleted assistant replies cleanly without raw HTML injection.
 */
export const CivitaiChatReplyText: React.FC<{ text: string }> = ({ text }) => {
  const blocks = text
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean);

  return (
    <div className="space-y-2">
      {blocks.map((block, bIdx) => {
        const lines = block.split('\n').map((l) => l.trimEnd());
        const isBulletBlock = lines.every((l) => /^[-*•]\s+/.test(l.trim()));

        if (isBulletBlock) {
          return (
            <ul key={bIdx} className="list-disc pl-4 space-y-1">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{renderInlineMarkdown(line.trim().replace(/^[-*•]\s+/, ''))}</li>
              ))}
            </ul>
          );
        }

        return (
          <p key={bIdx} className="whitespace-pre-wrap">
            {lines.map((line, lIdx) => (
              <React.Fragment key={lIdx}>
                {lIdx > 0 && <br />}
                {renderInlineMarkdown(line)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
};
