// Minimal renderer for agent-written postmortems and runbooks: headings, lists,
// bold and inline code. Deliberately dependency-free.

function inline(text) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (/^`[^`]+`$/.test(part)) return <code key={i}>{part.slice(1, -1)}</code>;
    return part;
  });
}

function parse(text) {
  const blocks = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const item = line.match(/^(?:([-*•])|\d+\.)\s+(.*)/);
    const heading = line.match(/^(#{1,4})\s+(.*)/);
    if (item) {
      const Tag = item[1] ? "ul" : "ol";
      if (blocks.at(-1)?.Tag !== Tag) blocks.push({ Tag, items: [] });
      blocks.at(-1).items.push(item[2]);
    } else if (heading) {
      blocks.push({ Tag: heading[1].length === 1 ? "h2" : "h3", text: heading[2] });
    } else if (line) {
      blocks.push({ Tag: "p", text: line });
    }
  }
  return blocks;
}

export default function Markdown({ text }) {
  return (
    <div className="prose">
      {parse(text).map(({ Tag, items, text: body }, i) => (
        <Tag key={i}>{items ? items.map((item, j) => <li key={j}>{inline(item)}</li>) : inline(body)}</Tag>
      ))}
    </div>
  );
}
