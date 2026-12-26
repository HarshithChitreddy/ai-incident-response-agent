"""Which commit an analysis blames, and what that commit said."""

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import TraceStep


def _blamed(analysis: dict[str, Any], commits: list[dict[str, Any]]) -> dict[str, Any] | None:
    sha = analysis.get("root_cause_commit")
    if isinstance(sha, str):
        found = [c for c in commits if sha and (c["sha"].startswith(sha) or sha.startswith(c["sha"]))]
    else:  # older analyses only mention the commit in the explanation
        text = analysis.get("root_cause") or ""
        found = sorted((c for c in commits if c["sha"] in text), key=lambda c: text.index(c["sha"]))
    return found[0] if found else None


async def blamed_commits(
    db: AsyncSession, analyses: dict[uuid.UUID, dict[str, Any]]
) -> dict[uuid.UUID, dict[str, Any] | None]:
    """The commit each analysis blames, keyed by run id. None when no commit is
    blamed, or when the blamed one isn't among the commits the agent looked at."""
    if not analyses:
        return {}
    steps = await db.execute(
        select(TraceStep.run_id, TraceStep.output)
        .where(TraceStep.run_id.in_(analyses), TraceStep.name == "get_recent_commits")
        .order_by(TraceStep.seq)
    )
    commits = {run_id: output.get("value") or [] for run_id, output in steps}
    return {
        run_id: _blamed(analysis, commits.get(run_id, []))
        for run_id, analysis in analyses.items()
    }
