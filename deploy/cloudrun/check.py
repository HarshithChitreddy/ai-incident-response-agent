#!/usr/bin/env python3
"""Look at the public demo's last 24 hours and close it to visitors if anything is unusual.

    GOOGLE_CLOUD_PROJECT=<project> python3 deploy/cloudrun/check.py [--dry-run] [--stop]

--stop closes it whatever the numbers say. Exit code: 0 normal, 2 closed (or would be),
1 the check itself failed.
"""

import json
import os
import subprocess
import sys
import urllib.parse
from datetime import datetime, timedelta, timezone

PROJECT = os.environ["GOOGLE_CLOUD_PROJECT"]
REGION = os.environ.get("REGION", "us-central1")
SERVICE = "ai-incident-response-agent"
# Far above what a few recruiters a day would cause
LIMITS = {"requests": 10_000, "server errors": 25, "AI runs": 50, "hours running": 12}


def gcloud(*args: str) -> str:
    command = ["gcloud", "--project", PROJECT, "--quiet", *args]
    done = subprocess.run(command, capture_output=True, text=True, timeout=120)
    if done.returncode:
        sys.exit("The check failed: " + done.stderr.strip().replace(PROJECT, "PROJECT")[:500])
    return done.stdout


def metric(token: str, name: str, extra: str = "") -> float:
    now = datetime.now(timezone.utc)
    query = urllib.parse.urlencode({
        "filter": f'metric.type="run.googleapis.com/{name}" AND '
                  f'resource.labels.service_name="{SERVICE}"{extra}',
        "interval.startTime": (now - timedelta(days=1)).isoformat(),
        "interval.endTime": now.isoformat(),
        "aggregation.alignmentPeriod": "86400s",
        "aggregation.perSeriesAligner": "ALIGN_DELTA",
        "aggregation.crossSeriesReducer": "REDUCE_SUM",
    })
    url = f"https://monitoring.googleapis.com/v3/projects/{PROJECT}/timeSeries?{query}"
    # the token goes in through stdin, so it never shows up in the process list
    done = subprocess.run(["curl", "-sS", "--max-time", "60", "-K", "-", url], text=True,
                          input=f'header = "Authorization: Bearer {token}"\n', capture_output=True)
    body = json.loads(done.stdout or "{}")
    if done.returncode or "error" in body:
        sys.exit(f"The check failed: couldn't read {name}")
    points = [p["value"] for series in body.get("timeSeries", []) for p in series["points"]]
    return sum(float(v.get("doubleValue", v.get("int64Value", 0))) for v in points)


def is_public() -> bool:
    policy = json.loads(
        gcloud("run", "services", "get-iam-policy", SERVICE, "--region", REGION, "--format=json")
    )
    return any("allUsers" in b["members"] for b in policy.get("bindings", []))


def close() -> None:
    if is_public():
        gcloud("run", "services", "remove-iam-policy-binding", SERVICE, "--region", REGION,
               "--member=allUsers", "--role=roles/run.invoker")
    if is_public():
        sys.exit("The check failed: the demo is STILL open to visitors")
    print("The demo is closed to visitors.")


def main() -> int:
    if "--stop" in sys.argv:
        close()
        return 2
    token = gcloud("auth", "print-access-token").strip()
    fired = gcloud(
        "logging", "read",
        f'resource.type="cloud_run_revision" AND resource.labels.service_name="{SERVICE}" AND '
        'httpRequest.requestMethod="POST" AND httpRequest.status<300 AND '
        '(httpRequest.requestUrl:"/demo/alerts/" OR httpRequest.requestUrl:"/resolve")',
        "--freshness=1d", "--limit=1000", "--format=value(insertId)",
    )
    seen = {
        "requests": metric(token, "request_count"),
        "server errors": metric(
            token, "request_count", ' AND metric.labels.response_code_class="5xx"'
        ),
        "AI runs": len(fired.split()),
        "hours running": metric(token, "container/billable_instance_time") / 3600,
    }
    print("Open to visitors:", "yes" if is_public() else "no")
    for name, value in seen.items():
        print(f"{name}: {value:.1f} (limit {LIMITS[name]})" if name == "hours running"
              else f"{name}: {value:.0f} (limit {LIMITS[name]})")
    unusual = [name for name, value in seen.items() if value > LIMITS[name]]
    if not unusual:
        print("Nothing unusual.")
        return 0
    print("UNUSUAL:", ", ".join(unusual))
    if "--dry-run" not in sys.argv:
        close()
    return 2


if __name__ == "__main__":
    sys.exit(main())
