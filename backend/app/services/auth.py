"""Dashboard sessions and webhook authentication.

Sessions are stateless: the cookie holds the user and an expiry, signed with a key
derived from the dashboard password, so changing the password signs everyone out.
"""

import base64
import hashlib
import hmac
import json
import time
from collections import deque
from functools import lru_cache
from typing import Literal

from fastapi import Depends, HTTPException, Request

from app.config import Settings, get_settings

SESSION_COOKIE = "ira_session"
SESSION_TTL_SECONDS = 12 * 60 * 60

SignInMethod = Literal["password", "google"]


@lru_cache(maxsize=4)
def _signing_key(password: str) -> bytes:
    # scrypt so a leaked cookie can't be used to guess the password cheaply
    return hashlib.scrypt(password.encode(), salt=b"ira-session-v1", n=2**14, r=8, p=1)


def _sign(payload: str, password: str) -> str:
    return hmac.new(_signing_key(password), payload.encode(), hashlib.sha256).hexdigest()


def create_session(
    settings: Settings, method: SignInMethod, user: str, now: float | None = None
) -> str:
    expires = int((time.time() if now is None else now) + SESSION_TTL_SECONDS)
    claims = json.dumps({"exp": expires, "method": method, "user": user})
    payload = base64.urlsafe_b64encode(claims.encode()).decode()
    return f"{payload}.{_sign(payload, settings.dashboard_password)}"


def session_user(token: str, settings: Settings, now: float | None = None) -> str | None:
    """Who the token belongs to, or None if it is forged, expired, or that person
    no longer has access."""
    payload, _, signature = token.partition(".")
    expected = _sign(payload, settings.dashboard_password)
    if not hmac.compare_digest(signature.encode(), expected.encode()):
        return None
    claims = json.loads(base64.urlsafe_b64decode(payload))
    if claims["exp"] <= (time.time() if now is None else now):
        return None
    user = claims["user"]
    if claims["method"] == "google":
        return user if user in settings.allowed_emails else None
    return user if user == settings.dashboard_username else None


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


def require_session(request: Request, settings: Settings = Depends(get_settings)) -> None:
    if not settings.auth_enabled:
        return
    if session_user(request.cookies.get(SESSION_COOKIE, ""), settings) is None:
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
