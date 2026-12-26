"""Dashboard sessions and webhook authentication.

Sessions are stateless: the cookie holds an expiry signed with a key derived
from the dashboard password, so changing the password signs everyone out.
"""

import hashlib
import hmac
import time
from collections import deque
from functools import lru_cache

from fastapi import Depends, HTTPException, Request

from app.config import Settings, get_settings

SESSION_COOKIE = "ira_session"
SESSION_TTL_SECONDS = 12 * 60 * 60


@lru_cache(maxsize=4)
def _signing_key(password: str) -> bytes:
    # scrypt so a leaked cookie can't be used to guess the password cheaply
    return hashlib.scrypt(password.encode(), salt=b"ira-session-v1", n=2**14, r=8, p=1)


def _sign(expires: str, password: str) -> str:
    return hmac.new(_signing_key(password), expires.encode(), hashlib.sha256).hexdigest()


def create_session(password: str, now: float | None = None) -> str:
    expires = str(int((time.time() if now is None else now) + SESSION_TTL_SECONDS))
    return f"{expires}.{_sign(expires, password)}"


def is_valid_session(token: str, password: str, now: float | None = None) -> bool:
    expires, _, signature = token.partition(".")
    if not hmac.compare_digest(signature.encode(), _sign(expires, password).encode()):
        return False
    return int(expires) > (time.time() if now is None else now)


def secrets_match(given: str, expected: str) -> bool:
    return hmac.compare_digest(given.encode(), expected.encode())


class LoginThrottle:
    """Caps wrong passwords per minute across all clients. The app sits behind a
    proxy, so per-client addresses can't be trusted. Kept in memory, per process."""

    def __init__(self, max_failures: int = 10, window_seconds: float = 60) -> None:
        self.max_failures = max_failures
        self.window_seconds = window_seconds
        self._failures: deque[float] = deque()

    def blocked(self) -> bool:
        cutoff = time.monotonic() - self.window_seconds
        while self._failures and self._failures[0] <= cutoff:
            self._failures.popleft()
        return len(self._failures) >= self.max_failures

    def record_failure(self) -> None:
        self._failures.append(time.monotonic())

    def reset(self) -> None:
        self._failures.clear()


login_throttle = LoginThrottle()


def has_session(request: Request, settings: Settings) -> bool:
    return is_valid_session(request.cookies.get(SESSION_COOKIE, ""), settings.dashboard_password)


def require_session(request: Request, settings: Settings = Depends(get_settings)) -> None:
    if settings.auth_enabled and not has_session(request, settings):
        raise HTTPException(status_code=401, detail="Sign in required")


def require_webhook_secret(request: Request, settings: Settings = Depends(get_settings)) -> None:
    if not settings.auth_enabled:
        return
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not secrets_match(token, settings.webhook_secret):
        raise HTTPException(
            status_code=401,
            detail="Missing or wrong webhook secret",
            headers={"WWW-Authenticate": "Bearer"},
        )
