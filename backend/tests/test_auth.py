from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from pydantic import ValidationError

from app.config import Settings, get_settings
from app.main import app
from app.services import auth, google_auth
from tests.factories import make_webhook

USERNAME = "test-user"
PASSWORD = "test-dashboard-password"
LOGIN = {"username": USERNAME, "password": PASSWORD}
SECRET = "test-webhook-secret"
WEBHOOK_URL = "/api/v1/alerts/webhook"
LOGIN_URL = "/api/v1/auth/login"
MISSING_ID = "00000000-0000-0000-0000-000000000000"


def make_settings(**changes):
    base = {
        "dashboard_username": USERNAME,
        "dashboard_password": PASSWORD,
        "webhook_secret": SECRET,
    }
    return get_settings().model_copy(update=base | changes)


@pytest.fixture
def secured(client):
    settings = make_settings()
    app.dependency_overrides[get_settings] = lambda: settings
    auth.login_throttle.reset()
    yield client
    auth.login_throttle.reset()


async def test_open_mode_needs_no_login(client):
    session = (await client.get("/api/v1/auth/session")).json()
    assert session == {
        "auth_required": False,
        "authenticated": True,
        "user": None,
        "google_enabled": False,
        "demo": False,
    }
    assert (await client.get("/api/v1/incidents")).status_code == 200


async def test_every_api_route_is_protected(secured):
    public = {"/api/v1/auth/session", "/api/v1/auth/login", "/api/v1/auth/logout"}
    public |= {"/api/v1/auth/google/login", "/api/v1/auth/google/callback"}
    checked = 0
    for path, operations in app.openapi()["paths"].items():
        if not path.startswith("/api/") or path in public:
            continue
        for method in operations:
            resp = await secured.request(method, path.replace("{incident_id}", MISSING_ID))
            assert resp.status_code == 401, f"{method} {path}"
            checked += 1
    assert checked >= 9


async def test_login_opens_the_dashboard_and_logout_closes_it(secured):
    resp = await secured.post(LOGIN_URL, json=LOGIN)
    assert resp.status_code == 204
    cookie = resp.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie
    assert (await secured.get("/api/v1/incidents")).status_code == 200
    assert (await secured.get("/api/v1/auth/session")).json()["user"] == USERNAME

    await secured.post("/api/v1/auth/logout")
    assert (await secured.get("/api/v1/incidents")).status_code == 401


@pytest.mark.parametrize("wrong", [{"username": "someone"}, {"password": "wrong"}])
async def test_wrong_username_or_password_is_rejected(secured, wrong):
    resp = await secured.post(LOGIN_URL, json=LOGIN | wrong)
    assert resp.status_code == 401
    assert resp.json()["detail"] == "Wrong username or password"
    assert "set-cookie" not in resp.headers


async def test_repeated_wrong_passwords_are_throttled(secured):
    for _ in range(auth.login_throttle.max_failures):
        assert (await secured.post(LOGIN_URL, json=LOGIN | {"password": "wrong"})).status_code == 401
    assert (await secured.post(LOGIN_URL, json=LOGIN)).status_code == 429


@pytest.mark.parametrize("header", [None, "Bearer wrong", f"Basic {SECRET}", SECRET, "Bearer "])
async def test_webhook_rejects_bad_secret(secured, header):
    headers = {"Authorization": header} if header else {}
    resp = await secured.post(WEBHOOK_URL, json=make_webhook(), headers=headers)
    assert resp.status_code == 401


async def test_webhook_accepts_secret_but_secret_does_not_open_dashboard(secured):
    headers = {"Authorization": f"Bearer {SECRET}"}
    resp = await secured.post(WEBHOOK_URL, json=make_webhook(), headers=headers)
    assert resp.status_code == 202
    assert (await secured.get("/api/v1/incidents", headers=headers)).status_code == 401


async def test_dashboard_session_cannot_fire_alerts(secured):
    await secured.post(LOGIN_URL, json=LOGIN)
    assert (await secured.post(WEBHOOK_URL, json=make_webhook())).status_code == 401


def test_session_expires_and_cannot_be_forged():
    settings = make_settings()
    token = auth.create_session(settings, "password", USERNAME, now=1000)
    end = 1000 + auth.SESSION_TTL_SECONDS
    assert auth.session_user(token, settings, now=end - 1) == USERNAME
    assert auth.session_user(token, settings, now=end) is None

    payload, signature = token.split(".")
    longer = auth.create_session(settings, "password", USERNAME, now=9999).split(".")[0]
    for forged in ("", ".", "abc", f"{longer}.{signature}", f"{payload}.", f"{payload}.é"):
        assert auth.session_user(forged, settings, now=1001) is None


def test_changing_login_settings_ends_sessions():
    token = auth.create_session(make_settings(), "password", USERNAME)
    assert auth.session_user(token, make_settings(dashboard_password="new")) is None
    assert auth.session_user(token, make_settings(dashboard_username="new")) is None

    google = make_settings(google_allowed_emails="a@example.com")
    token = auth.create_session(google, "google", "a@example.com")
    assert auth.session_user(token, google) == "a@example.com"
    assert auth.session_user(token, make_settings(google_allowed_emails="b@example.com")) is None


@pytest.mark.parametrize("only", ["dashboard_password", "webhook_secret"])
def test_setting_only_one_secret_is_refused(only):
    with pytest.raises(ValidationError, match="Set both") as error:
        Settings(_env_file=None, **{only: "do-not-print-me"})
    assert "do-not-print-me" not in str(error.value)


@pytest.mark.parametrize("missing", ["google_client_id", "google_client_secret", "google_allowed_emails", "dashboard_password"])
def test_partial_google_setup_is_refused(missing):
    values = {
        "dashboard_password": PASSWORD,
        "webhook_secret": SECRET,
        "google_client_id": "id",
        "google_client_secret": "secret",
        "google_allowed_emails": "a@example.com",
    }
    Settings(_env_file=None, **values)
    values[missing] = ""
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **values)


# --- Google sign-in, with Google's servers faked at the HTTP layer ---

GOOGLE_LOGIN = "/api/v1/auth/google/login"
GOOGLE_CALLBACK = "/api/v1/auth/google/callback"


@pytest.fixture
def google(secured):
    """A client with Google sign-in on, and the fake account that signs in."""
    settings = make_settings(
        google_client_id="client-id",
        google_client_secret="client-secret",
        google_allowed_emails="Owner@example.com, second@example.com",
        public_url="https://dash.example.com/",
    )
    account = {"email": "owner@example.com", "email_verified": True}
    sent = {}

    def fake_google(request: httpx.Request) -> httpx.Response:
        if str(request.url) == google_auth.TOKEN_URL:
            sent.update(parse_qs(request.content.decode()))
            if sent["code"] != ["good-code"]:
                return httpx.Response(400, json={"error": "invalid_grant"})
            return httpx.Response(200, json={"access_token": "access"})
        assert request.headers["Authorization"] == "Bearer access"
        return httpx.Response(200, json=account)

    async def fake_http():
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake_google)) as http:
            yield http

    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[google_auth.google_http] = fake_http
    return secured, account, sent


async def start(client) -> dict[str, str]:
    resp = await client.get(GOOGLE_LOGIN)
    assert resp.status_code == 303
    assert resp.headers["location"].startswith(google_auth.AUTHORIZE_URL)
    return {k: v[0] for k, v in parse_qs(urlparse(resp.headers["location"]).query).items()}


async def test_google_login_lets_listed_email_in(google):
    client, _, sent = google
    query = await start(client)
    assert query["redirect_uri"] == f"https://dash.example.com{GOOGLE_CALLBACK}"
    assert query["code_challenge_method"] == "S256"

    resp = await client.get(GOOGLE_CALLBACK, params={"code": "good-code", "state": query["state"]})
    assert (resp.status_code, resp.headers["location"]) == (303, "/")
    assert sent["redirect_uri"] == [query["redirect_uri"]] and sent["code_verifier"]
    session = (await client.get("/api/v1/auth/session")).json()
    assert session["authenticated"] and session["user"] == "owner@example.com"
    assert (await client.get("/api/v1/incidents")).status_code == 200


@pytest.mark.parametrize(
    "change",
    [{"email": "stranger@example.com"}, {"email_verified": False}, {"email_verified": "false"}],
)
async def test_google_login_refuses_unlisted_or_unverified_email(google, change):
    client, account, _ = google
    account.update(change)
    state = (await start(client))["state"]
    resp = await client.get(GOOGLE_CALLBACK, params={"code": "good-code", "state": state})
    assert resp.headers["location"] == "/?login_error=not_allowed"
    assert (await client.get("/api/v1/incidents")).status_code == 401


@pytest.mark.parametrize(
    ("params", "error"),
    [
        ({"code": "good-code", "state": "forged"}, "expired"),
        ({"code": "good-code"}, "expired"),
        ({"code": "bad-code", "state": None}, "failed"),
        ({"error": "access_denied", "state": None}, "cancelled"),
    ],
)
async def test_google_callback_failures(google, params, error):
    client, _, _ = google
    state = (await start(client))["state"]
    if "state" in params and params["state"] is None:
        params = params | {"state": state}
    resp = await client.get(GOOGLE_CALLBACK, params=params)
    assert resp.headers["location"] == f"/?login_error={error}"
    assert (await client.get("/api/v1/incidents")).status_code == 401


async def test_google_callback_needs_the_browser_that_started(google):
    client, _, _ = google
    state = (await start(client))["state"]
    client.cookies.clear()
    resp = await client.get(GOOGLE_CALLBACK, params={"code": "good-code", "state": state})
    assert resp.headers["location"] == "/?login_error=expired"


async def test_google_routes_are_off_until_configured(secured):
    assert (await secured.get(GOOGLE_LOGIN)).status_code == 404
    assert (await secured.get(GOOGLE_CALLBACK)).status_code == 404


@pytest.mark.parametrize(
    ("page", "lands_on"),
    [
        (f"/incidents/{MISSING_ID}?tab=logs", f"/incidents/{MISSING_ID}?tab=logs"),
        ("/?severity=high", "/?severity=high"),
        ("https://evil.example", "/"),
        ("//evil.example", "/"),
        ("/\\evil.example", "/"),
        ("/incidents/../../evil", "/"),
        ("/incidents/1\r\nSet-Cookie: a=b", "/"),
    ],
)
async def test_google_login_returns_to_the_page_it_started_from(google, page, lands_on):
    client, _, _ = google
    resp = await client.get(GOOGLE_LOGIN, params={"next": page})
    state = parse_qs(urlparse(resp.headers["location"]).query)["state"][0]
    resp = await client.get(GOOGLE_CALLBACK, params={"code": "good-code", "state": state})
    assert resp.headers["location"] == lands_on


async def test_google_error_keeps_the_page(google):
    client, _, _ = google
    await client.get(GOOGLE_LOGIN, params={"next": "/incidents/1?tab=logs"})
    resp = await client.get(GOOGLE_CALLBACK, params={"state": "forged"})
    assert resp.headers["location"] == "/incidents/1?tab=logs&login_error=expired"


@pytest.mark.parametrize("packed", ["", "!!!", "a", "_w", "Ly9ldmlsLmV4YW1wbGU"])
def test_a_tampered_return_page_falls_back_to_home(packed):
    assert google_auth.unpack_page(packed) == "/"
