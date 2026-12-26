import { capitalize } from "../services/format";

// Each option's count respects the other filter, so it says what choosing it would show
export default function Filters({ severities, severity, onSeverity, teams, team, onTeam }) {
  const total = severities.reduce((sum, option) => sum + option.count, 0);
  const options = [{ value: "", label: "All", count: total }]
    .concat(severities.map((option) => ({ ...option, label: capitalize(option.value) })));
  return (
    <div className="filters">
      <div className="filter-buttons" role="group" aria-label="Filter by severity">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="filter"
            aria-pressed={severity === option.value}
            onClick={() => onSeverity(option.value)}
          >
            {option.label} <span className="count">{option.count}</span>
          </button>
        ))}
      </div>
      {(teams.length > 1 || team) && (
        <div className="team-filter">
          <label htmlFor="team">Team</label>
          <select id="team" className="input" value={team} onChange={(event) => onTeam(event.target.value)}>
            <option value="">All teams</option>
            {teams.map((option) => (
              <option key={option.value} value={option.value}>
                {capitalize(option.value)} ({option.count})
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
