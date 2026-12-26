import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import selectinload

from app.agents.runner import run_postmortem_for_incident
from app.config import get_settings
from app.db.session import get_db, get_session_factory
from app.models import AgentRun, Incident, Resolution, SlackMessage, utcnow
from app.schemas.agent import AgentRunOut, AnalysisOut, PostmortemOut, TraceStepOut
from app.schemas.incident import IncidentDetailOut, IncidentSummaryOut, ResolutionIn
from app.schemas.slack import SlackMessageOut
from app.services.accuracy import tested_accuracy
from app.services.causes import blamed_commits
from app.services.demo import limit_ai_run, listed_for, replayed_resolution_time
from app.services.incident_service import OPEN_STATUSES

router = APIRouter(prefix="/incidents", tags=["incidents"])


@router.get("", response_model=list[IncidentSummaryOut])
async def list_incidents(
    request: Request,
    status: str | None = Query(default=None, description="Filter: open | acknowledged | resolved"),
    limit: int = Query(default=50, le=200),
    db: AsyncSession = Depends(get_db),
) -> list[IncidentSummaryOut]:
    stmt = select(Incident).order_by(Incident.created_at.desc()).limit(limit)
    if get_settings().public_demo:
        stmt = stmt.where(listed_for(request))
    if status == "open":  # everything still live, acknowledged or not
        stmt = stmt.where(Incident.status.in_(OPEN_STATUSES))
    elif status is not None:
        stmt = stmt.where(Incident.status == status)
    rows = [IncidentSummaryOut.model_validate(i) for i in (await db.scalars(stmt)).all()]

    runs = await db.scalars(
        select(AgentRun)
        .where(AgentRun.kind == "triage", AgentRun.incident_id.in_([row.id for row in rows]))
        .order_by(AgentRun.started_at)
    )
    by_id = {row.id: row for row in rows}
    analyses: dict[uuid.UUID, tuple[uuid.UUID, dict]] = {}  # incident -> its latest completed run
    for run in runs:  # oldest first, so the latest run wins
        by_id[run.incident_id].triage_status = run.status
        if run.status == "completed":
            analyses[run.incident_id] = (run.id, run.result)

    commits = await blamed_commits(db, dict(analyses.values()))
    for incident_id, (run_id, analysis) in analyses.items():
        by_id[incident_id].root_cause = analysis.get("root_cause")
        if commit := commits[run_id]:
            by_id[incident_id].cause_commit_sha = commit["sha"]
            by_id[incident_id].cause_commit_message = commit.get("message")
    return rows


async def _load_incident(db: AsyncSession, incident_id: uuid.UUID) -> Incident:
    incident = await db.scalar(
        select(Incident)
        .options(selectinload(Incident.events), selectinload(Incident.resolution))
        .where(Incident.id == incident_id)
        .execution_options(populate_existing=True)
    )
    if incident is None:
        raise HTTPException(status_code=404, detail="Incident not found")
    return incident


@router.get("/{incident_id}", response_model=IncidentDetailOut)
async def get_incident(incident_id: uuid.UUID, db: AsyncSession = Depends(get_db)) -> Incident:
    return await _load_incident(db, incident_id)


@router.post("/{incident_id}/resolve", response_model=IncidentDetailOut)
async def resolve_incident(
    incident_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    request: Request,
    body: ResolutionIn | None = None,
    db: AsyncSession = Depends(get_db),
    session_factory: async_sessionmaker = Depends(get_session_factory),
) -> Incident:
    """Resolve an incident and write its postmortem. The body, what fixed it, is
    optional and can be sent later for an incident that's already resolved, which
    rewrites the postmortem. Without a body, repeating the call changes nothing."""
    incident = await _load_incident(db, incident_id)
    if body and incident.resolution:
        raise HTTPException(status_code=409, detail="What fixed this incident is already recorded")
    demo = get_settings().public_demo
    if demo:
        if body and (body.note or body.how == "other"):
            raise HTTPException(status_code=403, detail="The public demo doesn't take free text")
        if body or incident.status != "resolved":
            limit_ai_run(request)  # each of these writes a postmortem
    if incident.status != "resolved":
        incident.status = "resolved"
        incident.resolved_at = replayed_resolution_time(incident) if demo else utcnow()
    if body:
        incident.resolution = Resolution(**body.model_dump())
    try:
        await db.commit()
    except IntegrityError:  # someone else recorded it at the same moment
        await db.rollback()
        raise HTTPException(
            status_code=409, detail="What fixed this incident is already recorded"
        ) from None
    background_tasks.add_task(
        run_postmortem_for_incident, incident_id, session_factory, rewrite=body is not None
    )
    return await _load_incident(db, incident_id)


@router.get("/{incident_id}/runs", response_model=list[AgentRunOut])
async def list_agent_runs(
    incident_id: uuid.UUID, db: AsyncSession = Depends(get_db)
) -> list[AgentRunOut]:
    stmt = (
        select(AgentRun)
        .where(AgentRun.incident_id == incident_id)
        .order_by(AgentRun.started_at.desc())
    )
    runs = [AgentRunOut.model_validate(run) for run in await db.scalars(stmt)]
    if get_settings().public_demo:
        for run in runs:  # errors can name internal projects and hosts
            run.error = "The AI service had a problem." if run.error else ""
    return runs


@router.get("/{incident_id}/analysis", response_model=AnalysisOut)
async def get_analysis(incident_id: uuid.UUID, db: AsyncSession = Depends(get_db)) -> AnalysisOut:
    run = await _latest_run(db, incident_id, kind="triage", status="completed")
    if run is None:
        raise HTTPException(status_code=404, detail="No completed analysis for this incident yet")
    return AnalysisOut(
        run_id=run.id,
        model=run.model,
        finished_at=run.finished_at,
        analysis=run.result,
        tested=tested_accuracy(run.model),
    )


@router.get("/{incident_id}/trace", response_model=list[TraceStepOut])
async def get_trace(incident_id: uuid.UUID, db: AsyncSession = Depends(get_db)):
    """Step-by-step reasoning trace of the most recent triage run (any status,
    so a failed run's partial trace is still inspectable)."""
    stmt = (
        select(AgentRun)
        .options(selectinload(AgentRun.steps))
        .where(AgentRun.incident_id == incident_id, AgentRun.kind == "triage")
        .order_by(AgentRun.started_at.desc())
        .limit(1)
    )
    run = await db.scalar(stmt)
    if run is None:
        raise HTTPException(status_code=404, detail="No triage run for this incident yet")
    return run.steps


@router.get("/{incident_id}/postmortem", response_model=PostmortemOut)
async def get_postmortem(
    incident_id: uuid.UUID, db: AsyncSession = Depends(get_db)
) -> PostmortemOut:
    run = await _latest_run(db, incident_id, kind="postmortem", status="completed")
    if run is None:
        raise HTTPException(status_code=404, detail="No postmortem for this incident yet")
    return PostmortemOut(
        run_id=run.id, finished_at=run.finished_at, markdown=run.result.get("markdown", "")
    )


@router.get("/{incident_id}/slack", response_model=list[SlackMessageOut])
async def list_slack_messages(
    incident_id: uuid.UUID, db: AsyncSession = Depends(get_db)
) -> list[SlackMessage]:
    """The incident's Slack feed — every message posted (or stored in mock
    mode), oldest first, exactly as the channel would show them."""
    stmt = (
        select(SlackMessage)
        .where(SlackMessage.incident_id == incident_id)
        .order_by(SlackMessage.created_at)
    )
    return list((await db.scalars(stmt)).all())


async def _latest_run(
    db: AsyncSession, incident_id: uuid.UUID, *, kind: str, status: str
) -> AgentRun | None:
    stmt = (
        select(AgentRun)
        .where(
            AgentRun.incident_id == incident_id,
            AgentRun.kind == kind,
            AgentRun.status == status,
        )
        .order_by(AgentRun.started_at.desc())
        .limit(1)
    )
    return await db.scalar(stmt)
