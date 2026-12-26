import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI

from app.agents.runner import fail_interrupted_runs
from app.api import alerts, auth, demo, incidents
from app.config import get_settings
from app.db.session import engine, get_session_factory
from app.models import Base
from app.services.auth import require_session, require_webhook_secret
from app.services.demo import keep_tidy, load_snapshot, refuse_in_demo

logger = logging.getLogger("uvicorn.error")


@asynccontextmanager
async def lifespan(app: FastAPI):
    public_demo = get_settings().public_demo
    if not get_settings().auth_enabled and not public_demo:
        logger.warning(
            "Login is off: anyone who can reach this app can use it. "
            "Set DASHBOARD_PASSWORD and WEBHOOK_SECRET to turn it on."
        )
    # create_all keeps the demo self-bootstrapping; introduce Alembic only if
    # the schema starts churning after Phase 2
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await fail_interrupted_runs(get_session_factory())
    tidying = None
    if public_demo:
        async with get_session_factory()() as db:
            await load_snapshot(db)
        tidying = asyncio.create_task(keep_tidy(get_session_factory()))
    yield
    if tidying:
        tidying.cancel()
    await engine.dispose()


app = FastAPI(title=get_settings().app_name, lifespan=lifespan)

# No CORS: nginx and the Vite dev server both proxy /api, so the dashboard is same-origin
app.include_router(auth.router, prefix="/api/v1")
app.include_router(
    alerts.router,
    prefix="/api/v1",
    dependencies=[Depends(refuse_in_demo), Depends(require_webhook_secret)],
)
app.include_router(demo.router, prefix="/api/v1", dependencies=[Depends(require_session)])
app.include_router(incidents.router, prefix="/api/v1", dependencies=[Depends(require_session)])


@app.get("/healthz", tags=["meta"])
async def healthz() -> dict[str, str]:
    return {"status": "ok"}
