"""Google sign-in: OpenID Connect authorization-code flow with PKCE."""

import base64
import hashlib
import re
import secrets
from collections.abc import AsyncIterator
from urllib.parse import urlencode

import httpx

from app.config import Settings

AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"


# The dashboard's own pages. Anything else could send someone to another site after sign-in
_PAGE = re.compile(r"/(incidents/[\w-]{1,64})?(\?[\w=&%.+~-]{0,300})?", re.ASCII)


def safe_page(path: str) -> str:
    return path if _PAGE.fullmatch(path) else "/"


def pack_page(path: str) -> str:
    """Cookie-safe form of the page to return to."""
    return base64.urlsafe_b64encode(safe_page(path).encode()).decode().rstrip("=")


def unpack_page(packed: str) -> str:
    try:
        return safe_page(base64.urlsafe_b64decode(packed + "=" * (-len(packed) % 4)).decode())
    except ValueError:
        return "/"


async def google_http() -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(timeout=10) as client:
        yield client


def redirect_uri(settings: Settings) -> str:
    # From config, never from the request's Host header, which a caller controls
    return f"{settings.public_url.rstrip('/')}/api/v1/auth/google/callback"


def new_attempt() -> tuple[str, str]:
    """A (state, PKCE verifier) pair tying the callback to the browser that started it."""
    return secrets.token_urlsafe(32), secrets.token_urlsafe(48)


def authorize_url(settings: Settings, state: str, verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode()).digest()
    params = {
        "client_id": settings.google_client_id,
        "redirect_uri": redirect_uri(settings),
        "response_type": "code",
        "scope": "openid email",
        "state": state,
        "code_challenge": base64.urlsafe_b64encode(digest).rstrip(b"=").decode(),
        "code_challenge_method": "S256",
        "prompt": "select_account",
    }
    return f"{AUTHORIZE_URL}?{urlencode(params)}"


async def fetch_verified_email(
    http: httpx.AsyncClient, settings: Settings, code: str, verifier: str
) -> str | None:
    """Trade the code for the account's email; None if Google hasn't verified it.
    Raises httpx.HTTPError when Google refuses or can't be reached."""
    token = await http.post(
        TOKEN_URL,
        data={
            "grant_type": "authorization_code",
            "code": code,
            "code_verifier": verifier,
            "client_id": settings.google_client_id,
            "client_secret": settings.google_client_secret,
            "redirect_uri": redirect_uri(settings),
        },
    )
    token.raise_for_status()
    profile = await http.get(
        USERINFO_URL, headers={"Authorization": f"Bearer {token.json()['access_token']}"}
    )
    profile.raise_for_status()
    claims = profile.json()
    return claims["email"].lower() if claims.get("email_verified") is True else None
