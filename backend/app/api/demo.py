from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.agents.runner import run_triage_for_incident
from app.config import get_settings
from app.db.session import get_db, get_session_factory
from app.schemas.incident import WebhookIngestResult
from app.services.demo import limit_ai_run, sample_alerts, visitor_alert, visitor_of
from app.services.incident_service import ingest_webhook


async def only_in_demo() -> None:
    if not get_settings().public_demo:
        raise HTTPException(status_code=404, detail="Not found")


router = APIRouter(prefix="/demo", tags=["demo"], dependencies=[Depends(only_in_demo)])


class SampleAlertOut(BaseModel):
    scenario: str
    title: str


@router.get("/alerts", response_model=list[SampleAlertOut])
async def list_sample_alerts() -> list[SampleAlertOut]:
    return [
        SampleAlertOut(scenario=name, title=payload["alerts"][0]["annotations"]["summary"])
        for name, payload in sample_alerts().items()
    ]


@router.post(
    "/alerts/{scenario}",
    status_code=202,
    response_model=WebhookIngestResult,
)
async def fire_sample_alert(
    scenario: str,
    background_tasks: BackgroundTasks,
    request: Request,
    db: AsyncSession = Depends(get_db),
    session_factory: async_sessionmaker = Depends(get_session_factory),
    _: None = Depends(limit_ai_run),
) -> WebhookIngestResult:
    if scenario not in sample_alerts():
        raise HTTPException(status_code=404, detail="No such sample alert")
    result = await ingest_webhook(db, visitor_alert(scenario, visitor_of(request)))
    for incident_id in result.created:
        background_tasks.add_task(run_triage_for_incident, incident_id, session_factory)
    return result
