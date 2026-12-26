import { useEffect, useId, useRef, useState } from "react";
import { clock, minutesBetween, span } from "../services/format";
import useUrlParam from "../services/useUrlParam";
import { alertLimit, metricsIn, relevantMetric } from "./evidence";

const MARGIN = { top: 60, right: 20, bottom: 32, left: 60 };

export function niceTicks(max) {
  const rough = (max || 1) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * power >= rough) * power;
  const count = Math.ceil((max || 1) / step);
  return Array.from({ length: count + 1 }, (_, i) => +(i * step).toPrecision(6));
}

function timeTicks(from, to, room) {
  const step = [5, 10, 15, 20, 30, 60, 120].find((m) => (to - from) / (m * 60000) <= room) ?? 240;
  const ticks = [];
  for (let t = Math.ceil(from / (step * 60000)) * step * 60000; t <= to; t += step * 60000) ticks.push(t);
  return ticks;
}

function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

function Plot({ metric, rows, deployAt, alertAt, limit }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState(null);
  const height = width < 560 ? 280 : 340;

  const times = rows.map((row) => +new Date(row.timestamp));
  const first = times[0];
  const alert = +new Date(alertAt);
  const deploy = deployAt ? +new Date(deployAt) : null;
  // Stretch back to the deploy only if that doesn't squash the readings
  const deployInView = deploy !== null && deploy >= first - (times.at(-1) - first) * 0.75;
  const from = deployInView ? Math.min(first, deploy) - 3 * 60000 : first;
  const to = Math.max(times.at(-1), alert);

  const ticks = niceTicks(Math.max(limit ?? 0, ...rows.map((row) => row[metric.key])));
  const innerWidth = width - MARGIN.left - MARGIN.right;
  const bottom = height - MARGIN.bottom;
  const x = (t) => MARGIN.left + ((t - from) / (to - from)) * innerWidth;
  const y = (v) => bottom - (v / ticks.at(-1)) * (bottom - MARGIN.top);
  const line = rows.map((row, i) => `${i ? "L" : "M"}${x(times[i])} ${y(row[metric.key])}`).join("");

  const pick = (event) => {
    const px = event.clientX - event.currentTarget.getBoundingClientRect().left;
    let nearest = 0;
    times.forEach((t, i) => {
      if (Math.abs(x(t) - px) < Math.abs(x(times[nearest]) - px)) nearest = i;
    });
    setActive(nearest);
  };
  const onKeyDown = (event) => {
    const moves = { ArrowLeft: -1, ArrowRight: 1 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    setActive((i) => Math.min(rows.length - 1, Math.max(0, (i ?? rows.length) + moves[event.key])));
  };
  const point = active !== null && rows[active];
  const tipLeft = point && Math.min(Math.max(x(times[active]), 80), width - 80);

  return (
    <div className="plot" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          tabIndex={0}
          role="group"
          aria-label={`${metric.name} chart${limit === null ? "" : `, alert limit ${metric.format(limit)}`}. Use the left and right arrow keys to read each value.`}
          onPointerMove={pick}
          onPointerDown={pick}
          onPointerLeave={() => setActive(null)}
          onBlur={() => setActive(null)}
          onKeyDown={onKeyDown}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line className={tick ? "grid" : "axis"} x1={MARGIN.left} x2={width - MARGIN.right} y1={y(tick)} y2={y(tick)} />
              <text className="tick" x={MARGIN.left - 10} y={y(tick) + 4} textAnchor="end">{metric.format(tick)}</text>
            </g>
          ))}
          {timeTicks(from, to, width < 560 ? 4 : 8).map((t) => (
            <text key={t} className="tick" x={x(t)} y={height - 8} textAnchor="middle">{clock(t)}</text>
          ))}

          {limit !== null && (
            <g className="mark-limit">
              <line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(limit)} y2={y(limit)} />
              <text x={MARGIN.left + 6} y={y(limit) - 7}>Alert limit {metric.format(limit)}</text>
            </g>
          )}
          {deployInView && (
            <g className="mark-change">
              <line x1={x(deploy)} x2={x(deploy)} y1={MARGIN.top - 44} y2={bottom} />
              <text x={x(deploy) + 8} y={MARGIN.top - 34}>Change shipped {clock(deploy)}</text>
            </g>
          )}
          {deploy !== null && !deployInView && (
            <g className="mark-change">
              <text x={MARGIN.left} y={MARGIN.top - 34}>
                {width < 560
                  ? `← Shipped ${span(minutesBetween(deploy, alert))} earlier`
                  : `← Change shipped ${clock(deploy)}, ${span(minutesBetween(deploy, alert))} before the alert`}
              </text>
            </g>
          )}
          <g className="mark-alert">
            <line x1={x(alert)} x2={x(alert)} y1={MARGIN.top - 20} y2={bottom} />
            <text x={x(alert) - 8} y={MARGIN.top - 10} textAnchor="end">Alert fired {clock(alert)}</text>
          </g>

          <path className="series" d={line} />
          {point && (
            <>
              <line className="crosshair" x1={x(times[active])} x2={x(times[active])} y1={MARGIN.top} y2={bottom} />
              <circle className="dot" cx={x(times[active])} cy={y(point[metric.key])} r="5" />
            </>
          )}
        </svg>
      )}
      <div className="tip-live" role="status">
        {point && (
          <div className="tip" style={{ left: tipLeft, top: y(point[metric.key]) > MARGIN.top + 74 ? y(point[metric.key]) - 68 : y(point[metric.key]) + 14 }}>
            <strong>{metric.format(point[metric.key])}</strong> at {clock(times[active])}
          </div>
        )}
      </div>
    </div>
  );
}

export default function MetricsChart({ incident, series, deployAt }) {
  const metrics = metricsIn(series);
  const [chosen, setChosen] = useUrlParam("metric");
  const groupName = useId();
  const metric = metrics.find((m) => m.key === chosen) ?? relevantMetric(incident, metrics);
  if (!metric) return null;

  return (
    <section className="section" aria-labelledby="chart-title">
      <h2 id="chart-title">What happened to {incident.service}</h2>
      <div className="chart-layout">
        <fieldset className="metric-picker">
          <legend className="sr-only">Metric to chart</legend>
          {metrics.map((m) => (
            <label key={m.key}>
              <input
                type="radio"
                name={groupName}
                checked={m === metric}
                onChange={() => setChosen(m.key)}
              />
              <span>{m.name}</span>
              <strong>{m.format(series[0][m.key])} → {m.format(series.at(-1)[m.key])}</strong>
            </label>
          ))}
        </fieldset>
        <figure>
          <Plot key={metric.key} metric={metric} rows={series} deployAt={deployAt} alertAt={incident.started_at} limit={alertLimit(incident, metric)} />
          <details className="chart-table">
            <summary>Show as a table</summary>
            <div className="scroll">
              <table className="data-table">
                <thead>
                  <tr><th scope="col">Time (UTC)</th>{metrics.map((m) => <th scope="col" key={m.key}>{m.name}</th>)}</tr>
                </thead>
                <tbody>
                  {series.map((row) => (
                    <tr key={row.timestamp}>
                      <td>{clock(row.timestamp)}</td>
                      {metrics.map((m) => <td key={m.key}>{m.format(row[m.key])}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </figure>
      </div>
    </section>
  );
}
