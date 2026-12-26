import { useState } from "react";
import { Link } from "react-router-dom";
import Offline from "../components/Offline";
import { api } from "../services/api";
import { bandClass, capitalize, dateTime, minutesBetween, span } from "../services/format";
import usePolling from "../services/usePolling";
import useTitle from "../services/useTitle";

function LiveCard({ incident }) {
  const { data } = usePolling(() => api.analysis(incident.id), [incident.id], 4000, Boolean);
  return (
    <Link to={`/incidents/${incident.id}`} className={`live-card ${bandClass(incident.severity)}`}>
      <span>{capitalize(incident.severity)}, since {dateTime(incident.started_at)}</span>
      <h2>{incident.title}</h2>
      <p className="live-cause">
        {data ? data.analysis.root_cause : "No likely cause yet."}
      </p>
    </Link>
  );
}

function History({ incidents }) {
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = incidents.filter((i) => {
    const text = `${i.title} ${i.service} ${i.alertname} ${i.severity}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });

  return (
    <section className="history" aria-labelledby="history-title">
      <div className="history-head">
        <h2 id="history-title">Resolved</h2>
        <div className="field">
          <label htmlFor="search" className="small">Search resolved incidents</label>
          <input
            id="search"
            type="search"
            className="input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>
      <p className="sr-only" role="status">{query && `${shown.length} found`}</p>
      {shown.length === 0 ? (
        <p className="muted">No resolved incidents match “{query}”.</p>
      ) : (
        <table className="incident-table">
          <thead>
            <tr>
              <th scope="col">Incident</th>
              <th scope="col">Service</th>
              <th scope="col">Severity</th>
              <th scope="col">Alert received</th>
              <th scope="col" className="num">Resolved in</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((i) => (
              <tr key={i.id}>
                <td><Link to={`/incidents/${i.id}`}>{i.title}</Link></td>
                <td className="muted nowrap">{i.service}</td>
                <td className={`sev-${i.severity}`}>{capitalize(i.severity)}</td>
                <td className="muted nowrap">{dateTime(i.created_at)}</td>
                <td className="num">
                  {i.resolved_at ? span(minutesBetween(i.started_at, i.resolved_at)) : "–"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export default function IncidentList() {
  const { data: incidents, error } = usePolling(() => api.incidents(), []);
  const open = (incidents ?? []).filter((i) => i.status !== "resolved");
  const resolved = (incidents ?? []).filter((i) => i.status === "resolved");
  useTitle(open.length ? `${open.length} open` : "Incidents");

  let heading = "No open incidents";
  if (open.length) heading = `${open.length} open ${open.length === 1 ? "incident" : "incidents"}`;

  return (
    <>
      <Offline error={error} />
      <div className="wrap">
        {incidents === undefined ? (
          <p className="notice muted" role="status">Loading incidents…</p>
        ) : (
          <>
            <div className="list-head">
              <h1>{heading}</h1>
              {!open.length && <p>New alerts show up here on their own.</p>}
              {!incidents.length && (
                <p>To try it, run <code>python scripts/send_alert.py high_error_rate</code></p>
              )}
            </div>
            {open.length > 0 && (
              <div className="live-grid">
                {open.map((incident) => <LiveCard key={incident.id} incident={incident} />)}
              </div>
            )}
            {resolved.length > 0 && <History incidents={resolved} />}
          </>
        )}
      </div>
    </>
  );
}
