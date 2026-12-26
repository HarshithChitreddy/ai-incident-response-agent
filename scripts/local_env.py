"""Read a setting the way docker compose does: shell environment first, then .env."""

import os
from pathlib import Path

ENV_FILE = Path(__file__).resolve().parents[1] / ".env"


def setting(name: str, env_file: Path = ENV_FILE) -> str:
    if name in os.environ:
        return os.environ[name]
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            key, sep, value = line.partition("=")
            if sep and key.strip() == name:
                value = value.strip()
                if len(value) > 1 and value[0] == value[-1] and value[0] in "\"'":
                    return value[1:-1]
                return value.split(" #")[0].rstrip()
    return ""
