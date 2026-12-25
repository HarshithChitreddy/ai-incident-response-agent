#!/usr/bin/env python3
"""Exercise the running Docker Compose app through its public HTTP endpoints."""

import argparse
import json
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone


def request(url: str, *, method: str = "GET", payload: dict | None = None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={"Content-Type": "application/json"} if data is not None else {},
    )
    with urllib.request.urlopen(req, timeout=10) as response:
        body = response.read()
        return response.status, response.headers.get("Content-Type", ""), body


def wait_for_service(url: str, deadline: float) -> None:
    last_error = "no response"
    while time.monotonic() < deadline:
        try:
            status, _, _ = request(url)
            if status == 200:
                return
            last_error = f"HTTP {status}"
        except (urllib.error.URLError, ConnectionError, TimeoutError) as exc:
            last_error = str(exc)
        time.sleep(2)
    raise RuntimeError(f"Service did not become ready at {url}: {last_error}")


def wait_for_analysis(backend_url: str, incident_id: str, deadline: float) -> dict:
    analysis_url = f"{backend_url}/api/v1/incidents/{incident_id}/analysis"
    runs_url = f"{backend_url}/api/v1/incidents/{incident_id}/runs"
    while time.monotonic() < deadline:
        try:
            _, _, body = request(analysis_url)
            analysis = json.loads(body)["analysis"]
            if analysis:
                return analysis
        except urllib.error.HTTPError as exc:
            if exc.code != 404:
                raise RuntimeError(f"Analysis request failed: HTTP {exc.code}") from exc

        _, _, body = request(runs_url)
        runs = json.loads(body)
        failed = next(
            (run for run in runs if run["kind"] == "triage" and run["status"] == "failed"),
            None,
        )
        if failed:
            raise RuntimeError(f"Agent triage failed: {failed['error']}")
        time.sleep(2)
    raise RuntimeError(f"Agent analysis did not complete for incident {incident_id}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend-url", default="http://localhost:8000")
    parser.add_argument("--frontend-url", default="http://localhost:3000")
    parser.add_argument("--timeout", type=int, default=300, help="Readiness and analysis timeout in seconds")
    args = parser.parse_args()

    backend_url = args.backend_url.rstrip("/")
    frontend_url = args.frontend_url.rstrip("/")
    deadline = time.monotonic() + args.timeout
    wait_for_service(f"{backend_url}/healthz", deadline)
    wait_for_service(frontend_url, deadline)

    status, content_type, _ = request(frontend_url)
    if status != 200 or "text/html" not in content_type:
        raise RuntimeError(f"Frontend did not return HTML: HTTP {status}, {content_type}")

    status, _, body = request(
        f"{backend_url}/api/v1/alerts/webhook",
        method="POST",
        payload={
            "version": "4",
            "status": "firing",
            "alerts": [
                {
                    "status": "firing",
                    "labels": {
                        "alertname": "SmokeTest",
                        "service": "smoke-test",
                        "severity": "warning",
                    },
                    "annotations": {"summary": "CI smoke test alert"},
                    "startsAt": datetime.now(timezone.utc).isoformat(),
                    "endsAt": "0001-01-01T00:00:00Z",
                    "fingerprint": f"smoke-{uuid.uuid4()}",
                }
            ],
        },
    )
    result = json.loads(body)
    if status != 202 or len(result["created"]) != 1:
        raise RuntimeError(f"Expected one newly created incident: HTTP {status}, {result}")

    incident_id = result["created"][0]
    _, _, detail_body = request(f"{backend_url}/api/v1/incidents/{incident_id}")
    incident = json.loads(detail_body)
    if incident["alertname"] != "SmokeTest" or incident["status"] != "open":
        raise RuntimeError(f"Unexpected incident response: {incident}")

    analysis = wait_for_analysis(backend_url, incident_id, deadline)
    print(
        "Smoke test passed: frontend served, alert ingested, "
        f"incident {incident_id} created, and mock analysis completed "
        f"(root cause: {analysis.get('root_cause', 'available')})."
    )


if __name__ == "__main__":
    main()
