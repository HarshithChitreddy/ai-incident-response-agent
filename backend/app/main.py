import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI

from app.agents.runner import fail_interrupted_runs
from app.api import alerts, auth, incidents
from app.config import get_settings
from app.db.session import engine, get_session_factory
from app.models import Base
from app.services.auth import require_session, require_webhook_secret

logger = logging.getLogger("uvicorn.error")


@asynccontextmanager
async def lifespan(app: FastAPI):
    if not get_settings().auth_enabled:
        logger.warning(
            "Login is off: anyone who can reach this app can use it. "
            "Set DASHBOARD_PASSWORD and WEBHOOK_SECRET to turn it on."
        )
    # create_all keeps the demo self-bootstrapping; introduce Alembic only if
    # the schema starts churning after Phase 2
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await fail_interrupted_runs(get_session_factory())
    yield
    await engine.dispose()


app = FastAPI(title=get_settings().app_name, lifespan=lifespan)

# No CORS: nginx and the Vite dev server both proxy /api, so the dashboard is same-origin
app.include_router(auth.router, prefix="/api/v1")
app.include_router(
    alerts.router, prefix="/api/v1", dependencies=[Depends(require_webhook_secret)]
)
app.include_router(incidents.router, prefix="/api/v1", dependencies=[Depends(require_session)])


@app.get("/healthz", tags=["meta"])
async def healthz() -> dict[str, str]:
    return {"status": "ok"}
