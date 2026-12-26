# AI Incident Response Agent

**[Try the live demo](https://ai-incident-response-agent-la4qvognba-uc.a.run.app)**: no sign-in needed. Fire a sample alert
and watch the AI find the cause. It's online until February 7, 2027, and the first visit can take
a little while to load.

An autonomous incident-response platform. When a production alert fires, a LangGraph
agent investigates like an on-call SRE — pulling recent commits, logs, and metrics,
retrieving the matching runbook via RAG, checking similar past incidents, and running
an ML severity model — then ranks root-cause candidates **with explicit reasoning about
why it might be wrong**, posts a Slack incident brief, and writes the postmortem when
the incident resolves. Every step of the agent's reasoning is persisted as an
inspectable trace.

**Stack:** FastAPI · LangGraph · Anthropic Claude or Google Gemini · ChromaDB + LangChain (RAG) ·
scikit-learn · PostgreSQL · React · Docker

## Evaluation results

| Metric | Result |
|---|---|
| **Agent root-cause accuracy, real LLM** (Gemini 3.5 Flash Lite, 12 incidents × 3 runs) | **94%** (11, 12 and 11 of 12) |
| Commit-ranking heuristic alone, no LLM (same 12 incidents) | 83.3% (10/12) |
| **ML severity model accuracy** (held-out test set, n=375) | **86.9%** |
| **ML severity model macro-F1** | **0.854** |

The eval set (`data/eval_incidents.json`) contains 12 synthetic incidents, each a
self-contained evidence world with one known bad commit, one decoy, and shared benign
commits — including two deliberately adversarial cases (a culprit with an
innocent-looking commit message, and a 30-hour-old slow-burn change) that the ranker
misses by design. By reading the diffs and logs, the LLM solved the first in every run and
the second in one of three. It scores only if it names the culprit as *the* root-cause commit, and commit ids are hashed
so they give nothing away. This is a small synthetic set, so treat the score as a
regression check rather than a production estimate.

```bash
cd backend && python -m app.ml.train && python -m app.ml.eval_agent   # mock LLM, free

# real LLM: about $0.06 per run on Gemini 3.5 Flash Lite
MOCK_LLM=false LLM_PROVIDER=gemini GOOGLE_CLOUD_PROJECT=<project> python -m app.ml.eval_agent
```

## Architecture

```
                 ┌──────────────────────────────────────────────────────────────┐
                 │                        docker compose                        │
                 │                                                              │
 Alertmanager-   │  ┌────────────┐   POST /alerts/webhook   ┌────────────────┐  │
 compatible ────────▶  FastAPI    ├─────────────────────────▶ incident_service│  │
 simulator       │  │  backend   │   dedupe by fingerprint  └───────┬────────┘  │
 (scripts/)      │  └─────┬──────┘                                  │           │
                 │        │ background task                         ▼           │
                 │        ▼                                  ┌─────────────┐    │
                 │  ┌───────────────────────────────┐        │ PostgreSQL  │    │
                 │  │   LangGraph triage agent      │◀──────▶│ incidents   │    │
                 │  │  ┌───────┐      ┌─────────┐   │ traces │ alert_events│    │
                 │  │  │ agent │◀────▶│  tools  │   │        │ agent_runs  │    │
                 │  │  └───┬───┘      └────┬────┘   │        │ trace_steps │    │
                 │  └──────┼───────────────┼────────┘        │ slack_msgs  │    │
                 │         │               │                 └─────────────┘    │
                 │   Claude API      commits/logs/metrics (data/)               │
                 │   (or MOCK_LLM)   ChromaDB runbook RAG (MiniLM, local)       │
                 │                   sklearn severity model · historical PG     │
                 │         │                                                    │
                 │         ▼                                                    │
                 │   Slack brief (Block Kit) ──▶ stored + optional webhook      │
                 │   Postmortem on resolve                                      │
                 │                                                              │
                 │  ┌────────────┐  /api proxy   ┌───────────┐                  │
                 │  │ React      │◀──────────────│  nginx    │  :3000           │
                 │  │ dashboard  │               └───────────┘                  │
                 │  └────────────┘                                              │
                 └──────────────────────────────────────────────────────────────┘
```

**Agent tools** (each call traced to Postgres): `get_recent_commits`, `search_logs`,
`query_metrics`, `retrieve_runbook` (ChromaDB semantic search, keyword fallback),
`find_similar_incidents`, `predict_severity` (trained sklearn model, heuristic
fallback), `rank_likely_commits`. Slack brief and postmortem generation run as
deterministic steps — every incident gets them.

## Quick start

```bash
cp .env.example .env
docker compose up --build -d
docker compose exec backend python -m app.db.seed      # historical incidents -> Postgres
docker compose exec backend python -m app.rag.index    # build runbook vector index
docker compose exec backend python -m app.ml.train     # train the severity model

# fire a synthetic alert (Prometheus Alertmanager-compatible payload)
python -m pip install httpx
python scripts/send_alert.py high_error_rate

open http://localhost:3000        # dashboard
open http://localhost:8000/docs   # API (Swagger)

# resolve -> generates the postmortem + resolved Slack message
python scripts/send_alert.py high_error_rate --resolve
```

Scenarios: `high_error_rate`, `db_connection_pool`, `high_latency`, `memory_leak`.

### Mock mode (default: no API costs)

`MOCK_LLM=true` (the default everywhere) swaps the real LLM client for a deterministic
mock that drives the full tool-calling loop, grounds its verdict in the commit-ranking
tool output, and produces realistic briefs and postmortems — the entire system runs
token-free. For real analysis, set `MOCK_LLM=false` in `.env` and pick a provider:

| Provider | Settings |
|---|---|
| Claude (default) | `ANTHROPIC_API_KEY` |
| Gemini via AI Studio | `LLM_PROVIDER=gemini`, `GEMINI_API_KEY` |
| Gemini via Google Cloud | `LLM_PROVIDER=gemini`, `GOOGLE_CLOUD_PROJECT`, after `gcloud auth login --update-adc` |

`docker compose up --build` picks these up from `.env`. Gemini via Google Cloud also needs your
sign-in shared with the container, so it has its own compose file, which turns on real
analysis and needs only `GOOGLE_CLOUD_PROJECT` in `.env`:

```bash
docker compose -f docker-compose.yml -f docker-compose.gcloud.yml up --build
```

Runbook retrieval is real RAG even in mock mode: ChromaDB persisted locally with ONNX
MiniLM embeddings (no API key), markdown-section chunking, keyword fallback.

### Login and alert secret

The demo starts open, but Docker only listens on your own computer. To require a dashboard
login and a secret on incoming alerts, set these in `.env` and restart:

```bash
DASHBOARD_USERNAME=admin
DASHBOARD_PASSWORD=choose-a-long-password
WEBHOOK_SECRET=paste-the-output-of-openssl-rand-hex-32
```

- The dashboard asks for the username and password and keeps you signed in for 12 hours.
- Alerts need an `Authorization: Bearer <WEBHOOK_SECRET>` header. `send_alert.py` reads it
  from `.env`; in Alertmanager, set it under `http_config.authorization.credentials`.
- Setting only one of the password and the secret stops the backend from starting.

**Google sign-in (optional, free).** Adds a "Sign in with Google" button next to the password.

1. In the [Google Cloud console](https://console.cloud.google.com/auth/clients), set up the
   consent screen (audience: External) and add yourself as a test user.
2. Create a client of type **Web application** with this authorized redirect URI:
   `http://localhost:3000/api/v1/auth/google/callback`
3. Add to `.env`, next to the settings above:

```bash
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_ALLOWED_EMAILS=you@example.com,teammate@example.com
```

Only the listed emails get in. Removing one ends that person's session.

Before putting it online, serve it over HTTPS, set `SESSION_COOKIE_SECURE=true` and set
`PUBLIC_URL` to its address (and add that address's redirect URI in Google). Everyone who gets in
has the same access; there are no roles.

### Public demo

`PUBLIC_DEMO=true` makes a dashboard strangers can use without a login. Visitors fire one of
the four sample alerts and watch the agent investigate it. Because they share one database:

- alerts from outside are refused, and so is free text when resolving
- AI runs are limited to 4 per visitor in 10 minutes, and 20 an hour and 60 a day in total
- `DEMO_ENDS_AT` stops AI runs from a set date
- the list shows the starting incidents and the visitor's own, not other people's
- a visitor's incidents are deleted after an hour, and the starting ones come back

`deploy/cloudrun/deploy.sh` runs it on Cloud Run as one service (nginx, API and Postgres), with
at most one instance and none while nobody is visiting. The first visit after a quiet spell
has to wait for it to start.

## Example API requests

With the login on, add `-H "Authorization: Bearer $WEBHOOK_SECRET"` to the alert request. For
the others, sign in once with `curl -c cookies.txt localhost:8000/api/v1/auth/login -H
'content-type: application/json' -d '{"username": "admin", "password": "..."}'`, then add `-b cookies.txt`.

```bash
# ingest an Alertmanager webhook (multiple alerts per delivery supported)
curl -X POST localhost:8000/api/v1/alerts/webhook -H 'content-type: application/json' -d '{
  "version": "4", "status": "firing",
  "alerts": [{
    "status": "firing",
    "labels": {"alertname": "HighErrorRate", "service": "checkout-service", "severity": "critical"},
    "annotations": {"summary": "error rate 12.4%"},
    "startsAt": "2026-07-07T14:02:00Z", "endsAt": "0001-01-01T00:00:00Z",
    "fingerprint": "a3f8c2e91b4d7f06"
  }]
}'

curl localhost:8000/api/v1/incidents                     # list (filter: ?status=open)
curl localhost:8000/api/v1/incidents/<id>                # detail + alert events
curl localhost:8000/api/v1/incidents/<id>/analysis       # root cause, confidence, candidates
curl localhost:8000/api/v1/incidents/<id>/trace          # step-by-step reasoning trace
curl localhost:8000/api/v1/incidents/<id>/slack          # Block Kit message feed
curl -X POST localhost:8000/api/v1/incidents/<id>/resolve
# or say what fixed it, and the postmortem reports that instead of "Not recorded"
curl -X POST localhost:8000/api/v1/incidents/<id>/resolve -H 'Content-Type: application/json' \
  -d '{"how": "rollback", "commit": "9f2c41ab7e03", "cause_correct": "yes"}'
curl localhost:8000/api/v1/incidents/<id>/postmortem     # markdown postmortem
```

## Dashboard

![Incident list in dark mode, with open and resolved incidents](docs/screenshots/incident-list.png)

![Incident detail in dark mode: likely cause, next steps and the metrics around the change](docs/screenshots/incident-detail.png)

*Sample incidents analyzed by Gemini 3.5 Flash Lite.*

The home page puts the most serious open incidents first, with resolved ones a click away and
repeats of the same alert combined. It points out when several incidents are blamed on the same
change. Longer lists can be filtered by severity and team.

An incident's page follows the questions a responder asks: what broke, what to do next, how we know,
and whether the answer could be wrong. The chart puts the suspect change and the alert on the
same timeline as the metric. Logs, commits, the runbook, similar incidents, the Slack message,
the postmortem and every agent step are in the tabs below it. It works on phones, by keyboard,
and in light and dark mode.

## Tests

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
pytest            # 146 tests: webhook, tools, agent flow, RAG relevance, ML, Slack
```

Tests run on in-memory SQLite with mock LLM forced on — no infra, no tokens. RAG tests
run real MiniLM embeddings and assert retrieval relevance per alert class.

The dashboard has its own tests, for failure states, focus, polling and the chart:

```bash
cd frontend
npm ci
npm test          # 47 tests
```

### End-to-end smoke test

With Docker Compose and Python 3 installed, start the full stack and run the smoke
test from the repository root:

```bash
MOCK_LLM=true SLACK_WEBHOOK_URL= ANTHROPIC_API_KEY= docker compose up --build --detach
python3 scripts/smoke_test.py
docker compose down
```

The smoke test checks that the frontend serves HTML, the backend is healthy, a
firing Alertmanager webhook creates an incident, and mock triage completes with an
analysis. The first run may download the local runbook embedding model. CI runs this
smoke test after the backend tests, frontend tests and frontend build.

## Project structure

```
backend/app/
  api/        login, alerts webhook, public demo + incident/analysis/trace/slack/postmortem endpoints
  agents/     LangGraph triage graph, runner, per-step tracer
  tools/      7 agent tools + registry + Slack/postmortem generation
  rag/        ChromaDB runbook index (persisted, fingerprint-guarded)
  ml/         severity model training/inference + 12-case agent eval harness
  services/   LLM seam (mock/real), Slack service, incident ingestion
  models/     SQLAlchemy: incidents, events, runs, trace steps, slack messages
backend/tests/  146 pytest tests
frontend/tests/ 47 Vitest tests
frontend/       React dashboard (Vite, nginx + /api proxy in docker)
data/           synthetic alerts/logs/metrics/commits, runbooks, eval set
deploy/         Cloud Run setup for the public demo, and its daily usage check
scripts/        send_alert.py — webhook simulator; smoke_test.py — live stack smoke test;
                export_demo.py — saves the demo's starting incidents
```

## Resume bullets

> - Built an autonomous incident-response agent (FastAPI, LangGraph, Claude/Gemini) that
>   triages production alerts by collecting evidence across commits, logs, metrics, and
>   runbooks, identifying the culprit commit in **94% of runs** (34/36 with Gemini, vs. 83%
>   for a heuristic baseline) on a 12-incident synthetic eval set.
> - Implemented RAG runbook retrieval with ChromaDB and locally-run MiniLM embeddings
>   with per-section markdown chunking, plus a trained scikit-learn severity classifier
>   (**86.9% accuracy / 0.85 macro-F1**) served behind a heuristic-fallback interface.
> - Designed a mock-LLM seam replicating Claude's wire format, enabling token-free
>   end-to-end testing of the full agent loop (146 pytest tests), with per-step agent
>   traces persisted to PostgreSQL and rendered in a React ops dashboard.
> - Deployed a public live demo on Google Cloud Run (nginx, API and PostgreSQL in one
>   scale-to-zero service) with per-visitor and daily limits on AI runs, automatic data
>   cleanup, and a usage check that closes the demo when activity looks unusual.
