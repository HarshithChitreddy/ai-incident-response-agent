import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import Filters from "../components/Filters";
import Offline from "../components/Offline";
import PageTitle from "../components/PageTitle";
import { announce } from "../services/announce";
import { api, LIST_LIMIT } from "../services/api";
import { bandClass, capitalize, dateTime, minutesBetween, openFor, shortId, span } from "../services/format";
import { readingIn, sharedCauses } from "../services/openList";
import usePolling from "../services/usePolling";
import useTitle from "../services/useTitle";
import useUrlParam, { useClearUrlParams } from "../services/useUrlParam";

const MAX_CARDS = 3; // also the most a page can hold before filters are worth showing
const GROUP_PREVIEW = 10;
const RECENT = 5;
const MAX_SHARED = 3;
const SEVERITY_ORDER = ["critical", "high", "warning", "medium", "low"];

const rank = (severity) => {
  const index = SEVERITY_ORDER.indexOf(severity);
  return index === -1 ? SEVERITY_ORDER.length : index;
};
const byUrgency = (a, b) =>
  rank(a.severity) - rank(b.severity) || new Date(b.created_at) - new Date(a.created_at);

const count = (list) => (list.length >= LIST_LIMIT ? `${LIST_LIMIT}+` : `${list.length}`);

function groupBy(list, keyOf) {
  const groups = new Map();
  for (const item of list) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups];
}

function matches(incident, query) {
  const text = [
    incident.id, incident.title, incident.service, incident.labels?.team, incident.alertname,
    incident.severity, incident.root_cause, incident.cause_commit_message,
    incident.cause_commit_sha,
  ].join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

const teamOf = (incident) => incident.labels?.team ?? "";

// Every value in `all`, with how many incidents in `shown` have it
function tally(all, shown, valueOf) {
  return [...new Set(all.map(valueOf))].filter(Boolean)
    .map((value) => ({ value, count: shown.filter((i) => valueOf(i) === value).length }));
}

function IncidentLink({ incident, ...props }) {
  const { search } = useLocation();
  return <Link to={`/incidents/${incident.id}`} state={{ listSearch: search }} {...props} />;
}

function Cause({ incident }) {
  if (incident.cause_commit_message) return incident.cause_commit_message;
  if (incident.root_cause) return incident.root_cause;
  if (incident.triage_status === "failed") {
    return <><strong className="cause-failed">Analysis failed.</strong> Investigate this one by hand.</>;
  }
  if (incident.status === "resolved") return "Resolved without an analysis.";
  return <><strong>Investigating.</strong> No likely cause yet.</>;
}

function LiveCard({ incident }) {
  return (
    <IncidentLink incident={incident} className={`live-card ${bandClass(incident.severity)}`}>
      <span>{capitalize(incident.severity)}, open for {openFor(incident)}</span>
      <h2>{incident.title}</h2>
      <div className="live-cause">
        {incident.cause_commit_message && <strong>{incident.cause_commit_message}</strong>}
        <p>{incident.root_cause ?? <Cause incident={incident} />}</p>
      </div>
    </IncidentLink>
  );
}

const OPEN_COLUMNS = ["Reading", "Incident", "Likely cause", "Team", "Open for"];

function SharedCauses({ causes }) {
  return (
    <section className="shared" aria-label="Incidents with the same suspected change">
      {causes.map(({ sha, message, count: total }) => (
        <p key={sha}>
          <strong>{total} incidents, same suspected change:</strong> {message}{" "}
          <Link to={`/?q=${sha}`}>Show these {total}</Link>
        </p>
      ))}
    </section>
  );
}

function SeverityGroup({ severity, incidents, showAll }) {
  const [expanded, setExpanded] = useState(false);
  // critical ones are never hidden behind a button
  const short = !expanded && !showAll && severity !== "critical" && incidents.length > GROUP_PREVIEW;
  const shown = short ? incidents.slice(0, GROUP_PREVIEW) : incidents;
  const titleId = `severity-${severity}`;
  return (
    <section className="severity-group" aria-labelledby={titleId}>
      <h2 id={titleId} className={`severity-title severity-title-${severity}`}>
        {capitalize(severity)} <span className="count">{incidents.length}</span>
      </h2>
      <table className="open-table">
        <thead className="sr-only">
          <tr>{OPEN_COLUMNS.map((name) => <th key={name} scope="col">{name}</th>)}</tr>
        </thead>
        <tbody>
          {shown.map((i) => (
            <tr key={i.id} title={`Started ${dateTime(i.started_at)}`}>
              <td className="reading">{readingIn(i.title)}</td>
              <td>
                <IncidentLink incident={i}>{i.title}</IncidentLink>
                {i.labels?.severity && i.labels.severity !== i.severity && (
                  <p className="row-note">The AI set this to {i.severity}. The alert said {i.labels.severity}.</p>
                )}
              </td>
              <td className="open-cause"><p className={`row-cause ${i.root_cause ? "suspected" : ""}`}><Cause incident={i} /></p></td>
              <td className="muted">{i.labels?.team ?? i.service}</td>
              <td className="muted open-for">{openFor(i)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {short && (
        <button type="button" className="button show-all" onClick={() => setExpanded(true)}>
          Show all {incidents.length} {severity}
        </button>
      )}
    </section>
  );
}

const timeToResolve = (i) => (i.resolved_at ? minutesBetween(i.started_at, i.resolved_at) : null);

function resolveTimes(incidents) {
  const minutes = incidents.map(timeToResolve).filter((m) => m !== null);
  if (!minutes.length) return "–";
  const [fastest, slowest] = [span(Math.min(...minutes)), span(Math.max(...minutes))];
  return fastest === slowest ? fastest : `${fastest} to ${slowest}`;
}

function ResolvedRow({ incident: i, nested = false }) {
  return (
    <tr className={nested ? "nested" : undefined}>
      <td>
        <IncidentLink incident={i}>{i.title}</IncidentLink>
        <p className="row-cause"><Cause incident={i} /></p>
      </td>
      <td className="muted nowrap">{i.service}<code className="row-id">{shortId(i.id)}</code></td>
      <td className={`sev-${i.severity}`}>{capitalize(i.severity)}</td>
      <td className="muted nowrap">{dateTime(i.started_at)}</td>
      <td className="num">{resolveTimes([i])}</td>
    </tr>
  );
}

// The same alert firing again gets the same fingerprint, so repeats fold into one row
function ResolvedTable({ groups, label }) {
  const [openRepeat, setOpenRepeat] = useUrlParam("repeat");
  return (
    <table className="incident-table" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">Incident and likely cause</th>
          <th scope="col">Service</th>
          <th scope="col">Severity</th>
          <th scope="col">Started</th>
          <th scope="col" className="num">Resolved in</th>
        </tr>
      </thead>
      <tbody>
        {groups.map(([fingerprint, repeats]) => {
          if (repeats.length === 1) return <ResolvedRow key={fingerprint} incident={repeats[0]} />;
          const [last] = repeats;
          const expanded = openRepeat === fingerprint;
          return (
            <Fragment key={fingerprint}>
              <tr>
                <td>
                  <button
                    type="button"
                    className="repeat"
                    aria-expanded={expanded}
                    onClick={() => setOpenRepeat(expanded ? "" : fingerprint)}
                  >
                    {last.title}
                  </button>
                  <p className="row-cause"><strong>{repeats.length} times.</strong> Latest cause: <Cause incident={last} /></p>
                </td>
                <td className="muted nowrap">{last.service}</td>
                <td className={`sev-${last.severity}`}>{capitalize(last.severity)}</td>
                <td className="muted nowrap">{dateTime(last.started_at)}</td>
                <td className="num">{resolveTimes(repeats)}</td>
              </tr>
              {expanded && repeats.map((i) => <ResolvedRow key={i.id} incident={i} nested />)}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

function ViewSwitch({ view, open, resolved }) {
  const { search } = useLocation();
  const to = (target) => {
    const params = new URLSearchParams(search);
    params.delete("repeat");
    if (target) params.set("view", target);
    else params.delete("view");
    return `/?${params}`.replace(/\?$/, "");
  };
  return (
    <nav className="view-switch" aria-label="Incidents to show">
      <Link to={to("")} aria-current={view === "open" ? "page" : undefined}>
        Open <span className="count">{count(open)}</span>
      </Link>
      <Link to={to("resolved")} aria-current={view === "resolved" ? "page" : undefined}>
        Resolved <span className="count">{count(resolved)}</span>
      </Link>
    </nav>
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
  const { data, error } = usePolling(() => api.incidents(), []);
  const [query, setQuery] = useUrlParam("q");
  const [severity, setSeverity] = useUrlParam("severity");
  const [team, setTeam] = useUrlParam("team");
  const clearAll = useClearUrlParams("q", "severity", "team");
  const [viewParam] = useUrlParam("view");
  const view = viewParam === "resolved" ? "resolved" : "open";
  useAnnounceNew(data?.open);
  useTitle(data?.open.length ? `${count(data.open)} open` : "Incidents");

  if (!data) {
    return (
      <>
        <Offline error={error} />
        <div className="wrap"><p className="notice muted">Loading incidents…</p></div>
      </>
    );
  }

  const search = query.trim();
  const narrowed = Boolean(search || severity || team);
  const found = (list, { bySeverity = true, byTeam = true } = {}) => list.filter((i) =>
    (!search || matches(i, search))
    && (!bySeverity || !severity || i.severity === severity)
    && (!byTeam || !team || teamOf(i) === team));
  const open = [...found(data.open)].sort(byUrgency);
  const shared = sharedCauses(open).slice(0, MAX_SHARED);
  const resolved = found(data.resolved);
  const repeats = groupBy(resolved, (i) => i.fingerprint);
  const inView = data[view];
  const severities = tally(inView, found(inView, { bySeverity: false }), (i) => i.severity)
    .sort((a, b) => rank(a.value) - rank(b.value));
  const teams = tally(inView, found(inView, { byTeam: false }), teamOf)
    .sort((a, b) => a.value.localeCompare(b.value));
  const isEmpty = !data.open.length && !data.resolved.length;
  // decided before searching or filtering, so the layout doesn't change shape along the way
  const asCards = data.open.length <= MAX_CARDS;

  let heading = "No open incidents";
  if (data.open.length) heading = `${count(data.open)} open ${data.open.length === 1 ? "incident" : "incidents"}`;

  return (
    <>
      <Offline error={error} />
      <div className="wrap list">
        <div className="list-head">
          <div>
            <PageTitle>{heading}</PageTitle>
            {!data.open.length && <p>New alerts show up here on their own.</p>}
            {isEmpty && <p>To try it, run <code>python scripts/send_alert.py high_error_rate</code></p>}
          </div>
          {!isEmpty && (
            <div className="field">
              <label htmlFor="search" className="small">Search open and resolved</label>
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
        {!isEmpty && <ViewSwitch view={view} open={open} resolved={resolved} />}
        {(inView.length > MAX_CARDS || severity || team) && (
          <Filters
            severities={severities} severity={severity} onSeverity={setSeverity}
            teams={teams} team={team} onTeam={setTeam}
          />
        )}
        <p className="sr-only" role="status">
          {narrowed && `Found ${open.length} open and ${resolved.length} resolved`}
        </p>

        {narrowed && (view === "open" ? open : resolved).length === 0 && (
          <div className="no-match">
            <p className="muted">
              No {view} incidents match {[search && `“${search}”`, (severity || team) && "these filters"].filter(Boolean).join(" and ")}.
            </p>
            <button type="button" className="button" onClick={clearAll}>Clear search and filters</button>
          </div>
        )}

        {view === "open" && !narrowed && shared.length > 0 && <SharedCauses causes={shared} />}

        {view === "open" && open.length > 0 && (asCards ? (
          <div className="live-grid">
            {open.map((incident) => <LiveCard key={incident.id} incident={incident} />)}
          </div>
        ) : (
          <>
            {/* one visible set of headings; each table has its own for screen readers */}
            <div className="open-heads" aria-hidden="true">
              {OPEN_COLUMNS.map((name) => <span key={name}>{name}</span>)}
            </div>
            {groupBy(open, (i) => i.severity).map(([severity, incidents]) => (
              <SeverityGroup key={severity} severity={severity} incidents={incidents} showAll={narrowed} />
            ))}
          </>
        ))}

        {view === "open" && asCards && !narrowed && repeats.length > 0 && (
          <section className="recent" aria-labelledby="recent-title">
            <h2 id="recent-title">Recently resolved</h2>
            <ResolvedTable groups={repeats.slice(0, RECENT)} label="Recently resolved" />
          </section>
        )}

        {view === "resolved" && resolved.length > 0 && (
          <ResolvedTable groups={repeats} label="Resolved incidents" />
        )}
        {view === "resolved" && !narrowed && !resolved.length && (
          <p className="muted">Nothing has been resolved yet.</p>
        )}
      </div>
    </>
  );
}
