import { useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import Offline from "../components/Offline";
import PageTitle from "../components/PageTitle";
import { announce } from "../services/announce";
import { api } from "../services/api";
import { bandClass, capitalize, dateTime, minutesBetween, shortId, span } from "../services/format";
import usePolling from "../services/usePolling";
import useTitle from "../services/useTitle";
import useUrlParam from "../services/useUrlParam";

const MAX_CARDS = 3;
const SEVERITY_ORDER = ["critical", "high", "warning", "medium", "low"];

const rank = (incident) => {
  const index = SEVERITY_ORDER.indexOf(incident.severity);
  return index === -1 ? SEVERITY_ORDER.length : index;
};
const byUrgency = (a, b) => rank(a) - rank(b) || new Date(b.started_at) - new Date(a.started_at);

function causeOf(incident) {
  if (incident.root_cause) return incident.root_cause;
  if (incident.triage_status === "failed") return "The agent couldn't analyze this one. Investigate it by hand.";
  if (incident.status === "resolved") return "Resolved without an analysis.";
  return "The agent is investigating. No likely cause yet.";
}

function matches(incident, query) {
  const text = [
    incident.id, incident.title, incident.service, incident.alertname, incident.severity, incident.root_cause,
  ].join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

function IncidentLink({ incident, ...props }) {
  const { search } = useLocation();
  return <Link to={`/incidents/${incident.id}`} state={{ listSearch: search }} {...props} />;
}

function LiveCard({ incident }) {
  return (
    <IncidentLink incident={incident} className={`live-card ${bandClass(incident.severity)}`}>
      <span>{capitalize(incident.severity)}, since {dateTime(incident.started_at)}</span>
      <h2>{incident.title}</h2>
      <p className="live-cause">{causeOf(incident)}</p>
    </IncidentLink>
  );
}

function IncidentTable({ incidents, resolved = false, labelledBy }) {
  return (
    <table className="incident-table" aria-labelledby={labelledBy}>
      <thead>
        <tr>
          <th scope="col">Incident and likely cause</th>
          <th scope="col">Service</th>
          <th scope="col">Severity</th>
          <th scope="col">Started</th>
          {resolved && <th scope="col" className="num">Resolved in</th>}
        </tr>
      </thead>
      <tbody>
        {incidents.map((i) => (
          <tr key={i.id}>
            <td>
              <IncidentLink incident={i}>{i.title}</IncidentLink>
              <p className="row-cause">{causeOf(i)}</p>
            </td>
            <td className="muted nowrap">{i.service}<code className="row-id">{shortId(i.id)}</code></td>
            <td className={`sev-${i.severity}`}>{capitalize(i.severity)}</td>
            <td className="muted nowrap">{dateTime(i.started_at)}</td>
            {resolved && (
              <td className="num">{i.resolved_at ? span(minutesBetween(i.started_at, i.resolved_at)) : "–"}</td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function useAnnounceNew(open) {
  const seen = useRef(null);
  useEffect(() => {
    if (!open) return;
    const fresh = seen.current ? open.filter((i) => !seen.current.has(i.id)) : [];
    seen.current = new Set([...(seen.current ?? []), ...open.map((i) => i.id)]);
    if (fresh.length === 1) announce(`New ${fresh[0].severity} incident: ${fresh[0].title}`);
    if (fresh.length > 1) announce(`${fresh.length} new incidents`);
  }, [open]);
}

export default function IncidentList() {
  const { data: incidents, error } = usePolling(() => api.incidents(), []);
  const [query, setQuery] = useUrlParam("q");
  const allOpen = incidents?.filter((i) => i.status !== "resolved").sort(byUrgency);
  useAnnounceNew(allOpen);
  useTitle(allOpen?.length ? `${allOpen.length} open` : "Incidents");

  if (!incidents) {
    return (
      <>
        <Offline error={error} />
        <div className="wrap"><p className="notice muted">Loading incidents…</p></div>
      </>
    );
  }

  const search = query.trim();
  const found = (list) => (search ? list.filter((i) => matches(i, search)) : list);
  const open = found(allOpen);
  const resolved = found(incidents.filter((i) => i.status === "resolved"));
  const cards = open.slice(0, MAX_CARDS);
  const rest = open.slice(MAX_CARDS);

  let heading = "No open incidents";
  if (allOpen.length) heading = `${allOpen.length} open ${allOpen.length === 1 ? "incident" : "incidents"}`;

  return (
    <>
      <Offline error={error} />
      <div className="wrap">
        <div className="list-head">
          <div>
            <PageTitle>{heading}</PageTitle>
            {!allOpen.length && <p>New alerts show up here on their own.</p>}
            {!incidents.length && (
              <p>To try it, run <code>python scripts/send_alert.py high_error_rate</code></p>
            )}
          </div>
          {incidents.length > 0 && (
            <div className="field">
              <label htmlFor="search" className="small">Search incidents and causes</label>
              <input
                id="search"
                type="search"
                className="input"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          )}
        </div>
        <p className={search ? "found muted" : "sr-only"} role="status">
          {search && (open.length + resolved.length
            ? `Found ${open.length} open and ${resolved.length} resolved`
            : `No incidents match “${search}”`)}
        </p>
        {cards.length > 0 && (
          <div className="live-grid">
            {cards.map((incident) => <LiveCard key={incident.id} incident={incident} />)}
          </div>
        )}
        {rest.length > 0 && (
          <section className="more-open" aria-labelledby="more-title">
            <h2 id="more-title">{rest.length} more open</h2>
            <IncidentTable incidents={rest} labelledBy="more-title" />
          </section>
        )}
        {resolved.length > 0 && (
          <section className="history" aria-labelledby="history-title">
            <h2 id="history-title">Resolved</h2>
            <IncidentTable incidents={resolved} resolved labelledBy="history-title" />
          </section>
        )}
      </div>
    </>
  );
}
