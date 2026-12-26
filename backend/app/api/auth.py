import logging

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel

from app.config import Settings, get_settings
from app.services import google_auth
from app.services.auth import (
    SESSION_COOKIE,
    SESSION_TTL_SECONDS,
    SignInMethod,
    create_session,
    login_throttle,
    secrets_match,
    session_user,
)

logger = logging.getLogger("uvicorn.error")
router = APIRouter(prefix="/auth", tags=["auth"])

GOOGLE_COOKIE = "ira_google"
GOOGLE_COOKIE_PATH = "/api/v1/auth/google"


class LoginRequest(BaseModel):
    username: str
    password: str


class SessionOut(BaseModel):
    auth_required: bool
    authenticated: bool
    user: str | None = None
    google_enabled: bool = False
    demo: bool = False


def _start_session(
    response: Response, settings: Settings, method: SignInMethod, user: str
) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        create_session(settings, method, user),
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="strict",
        secure=settings.session_cookie_secure,
    )


@router.get("/session", response_model=SessionOut)
async def get_session(request: Request, settings: Settings = Depends(get_settings)) -> SessionOut:
    if not settings.auth_enabled:
        return SessionOut(
            auth_required=False, authenticated=True, demo=settings.public_demo
        )
    user = session_user(request.cookies.get(SESSION_COOKIE, ""), settings)
    return SessionOut(
        auth_required=True,
        authenticated=user is not None,
        user=user,
        google_enabled=settings.google_enabled,
    )


@router.post("/login", status_code=204)
async def login(
    body: LoginRequest, response: Response, settings: Settings = Depends(get_settings)
) -> None:
    if not settings.auth_enabled:
        return
    if login_throttle.blocked():
        raise HTTPException(status_code=429, detail="Too many attempts. Try again in a minute.")
    # check both every time, so the reply never hints which one was wrong
    username_ok = secrets_match(body.username, settings.dashboard_username)
    password_ok = secrets_match(body.password, settings.dashboard_password)
    if not (username_ok and password_ok):
        login_throttle.record_failure()
        raise HTTPException(status_code=401, detail="Wrong username or password")
    _start_session(response, settings, "password", settings.dashboard_username)


@router.get("/google/login")
async def google_login(
    next: str = "/", settings: Settings = Depends(get_settings)
) -> RedirectResponse:
    """`next` is the dashboard page to come back to after signing in."""
    if not settings.google_enabled:
        raise HTTPException(status_code=404, detail="Google sign-in is not set up")
    state, verifier = google_auth.new_attempt()
    response = RedirectResponse(google_auth.authorize_url(settings, state, verifier), 303)
    # Lax, not Strict: the browser must send this back when Google redirects here
    response.set_cookie(
        GOOGLE_COOKIE,
        f"{state}.{verifier}.{google_auth.pack_page(next)}",
        max_age=600,
        path=GOOGLE_COOKIE_PATH,
        httponly=True,
        samesite="lax",
        secure=settings.session_cookie_secure,
    )
    return response


@router.get("/google/callback")
async def google_callback(
    request: Request,
    code: str = "",
    state: str = "",
    error: str = "",
    settings: Settings = Depends(get_settings),
    http: httpx.AsyncClient = Depends(google_auth.google_http),
) -> RedirectResponse:
    if not settings.google_enabled:
        raise HTTPException(status_code=404, detail="Google sign-in is not set up")

    expected_state, verifier, packed_page = (
        request.cookies.get(GOOGLE_COOKIE, "").split(".") + ["", "", ""]
    )[:3]
    page = google_auth.unpack_page(packed_page)

    def finish(login_error: str = "") -> RedirectResponse:
        joiner = "&" if "?" in page else "?"
        url = f"{page}{joiner}login_error={login_error}" if login_error else page
        response = RedirectResponse(url, 303)
        response.delete_cookie(GOOGLE_COOKIE, path=GOOGLE_COOKIE_PATH)
        return response

    if not expected_state or not secrets_match(state, expected_state):
        return finish("expired")
    if error or not code:
        return finish("cancelled")
    try:
        email = await google_auth.fetch_verified_email(http, settings, code, verifier)
    except (httpx.HTTPError, KeyError, ValueError) as exc:
        logger.warning("Google sign-in failed: %s", type(exc).__name__)
        return finish("failed")
    if email not in settings.allowed_emails:
        return finish("not_allowed")

    response = finish()
    _start_session(response, settings, "google", email)
    return response


@router.post("/logout", status_code=204)
async def logout(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE)
