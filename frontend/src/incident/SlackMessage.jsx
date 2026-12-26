import { dateTime } from "../services/format";

function clean(text = "") {
  return text
    .replace(/:[a-z0-9_+-]+:\s*/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

// The subset of Slack's mrkdwn the backend writes: *bold*, `code` and line breaks
function Mrkdwn({ text }) {
  return clean(text).split("\n").map((line, i) => (
    <div key={i}>
      {line.split(/(\*[^*]+\*|`[^`]+`)/g).map((part, j) => {
        if (/^\*[^*]+\*$/.test(part)) return <strong key={j}>{part.slice(1, -1)}</strong>;
        if (/^`[^`]+`$/.test(part)) return <code key={j}>{part.slice(1, -1)}</code>;
        return part;
      })}
    </div>
  ));
}

function Block({ block }) {
  if (block.type === "header") return <h3>{clean(block.text?.text)}</h3>;
  if (block.type === "divider") return <hr />;
  if (block.type === "context") {
    return (
      <div className="slack-context">
        {(block.elements ?? []).map((element, i) => <Mrkdwn key={i} text={element.text} />)}
      </div>
    );
  }
  if (block.fields) {
    return (
      <div className="slack-fields">
        {block.fields.map((field, i) => <div key={i}><Mrkdwn text={field.text} /></div>)}
      </div>
    );
  }
  return block.type === "section" ? <div><Mrkdwn text={block.text?.text} /></div> : null;
}

export default function SlackMessage({ message }) {
  let delivery = "Sent";
  if (message.transport === "mock") delivery = "Not sent: Slack isn't connected, so this is what it would look like";
  else if (!message.delivered) delivery = "Couldn't be delivered";
  return (
    <article className="slack">
      <p className="muted small">{message.channel}, {dateTime(message.created_at)}. {delivery}.</p>
      <div className="slack-body">
        {(message.blocks ?? []).map((block, i) => <Block key={i} block={block} />)}
      </div>
    </article>
  );
}
