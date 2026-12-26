from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from app.config import Settings, get_settings
from app.services.auth import (
    SESSION_COOKIE,
    SESSION_TTL_SECONDS,
    create_session,
    has_session,
    login_throttle,
    secrets_match,
)

router = APIRouter(prefix="/auth", tags=["auth"])


class LoginRequest(BaseModel):
    password: str


class SessionOut(BaseModel):
    auth_required: bool
    authenticated: bool


@router.get("/session", response_model=SessionOut)
async def get_session(request: Request, settings: Settings = Depends(get_settings)) -> SessionOut:
    if not settings.auth_enabled:
        return SessionOut(auth_required=False, authenticated=True)
    return SessionOut(auth_required=True, authenticated=has_session(request, settings))


@router.post("/login", status_code=204)
async def login(
    body: LoginRequest, response: Response, settings: Settings = Depends(get_settings)
) -> None:
    if not settings.auth_enabled:
        return
    if login_throttle.blocked():
        raise HTTPException(status_code=429, detail="Too many attempts. Try again in a minute.")
    if not secrets_match(body.password, settings.dashboard_password):
        login_throttle.record_failure()
        raise HTTPException(status_code=401, detail="Wrong password")
    response.set_cookie(
        SESSION_COOKIE,
        create_session(settings.dashboard_password),
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="strict",
        secure=settings.session_cookie_secure,
    )


@router.post("/logout", status_code=204)
async def logout(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE)
