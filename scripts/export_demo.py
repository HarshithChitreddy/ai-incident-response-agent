"""Save the current incidents, with their real agent runs, as the public demo's
starting point (data/demo_incidents.json).

    docker compose exec -T backend python - < scripts/export_demo.py > data/demo_incidents.json
"""

import asyncio
import json
from datetime import datetime
from uuid import UUID

from sqlalchemy import select

from app.db.session import async_session_factory
from app.services.demo import SNAPSHOT_MODELS


def plain(value):
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, dict):
        # opaque Gemini state, only needed while a run is in progress
        return {k: plain(v) for k, v in value.items() if k != "gemini_part"}
    if isinstance(value, list):
        return [plain(v) for v in value]
    return value


async def main() -> None:
    async with async_session_factory() as db:
        snapshot = {
            model.__tablename__: [
                {key: plain(value) for key, value in row.items()}
                for row in (await db.execute(select(model.__table__))).mappings()
            ]
            for model in SNAPSHOT_MODELS
        }
    print(json.dumps(snapshot, indent=1))


asyncio.run(main())
