import json
from functools import lru_cache

from app.config import get_settings


@lru_cache
def _results() -> dict[str, dict[str, int]]:
    path = get_settings().data_dir / "agent_accuracy.json"
    return json.loads(path.read_text()) if path.exists() else {}


def tested_accuracy(model: str) -> dict[str, int] | None:
    """Eval result for exactly this model. An untested model gets None rather
    than another model's score."""
    return _results().get(model)
