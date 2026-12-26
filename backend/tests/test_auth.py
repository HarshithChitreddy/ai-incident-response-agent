import pytest
from pydantic import ValidationError

from app.config import Settings, get_settings
from app.main import app
from app.services import auth
from tests.factories import make_webhook

PASSWORD = "test-dashboard-password"
SECRET = "test-webhook-secret"
WEBHOOK_URL = "/api/v1/alerts/webhook"
LOGIN_URL = "/api/v1/auth/login"
MISSING_ID = "00000000-0000-0000-0000-000000000000"


@pytest.fixture
def secured(client):
    settings = get_settings().model_copy(
        update={"dashboard_password": PASSWORD, "webhook_secret": SECRET}
    )
    app.dependency_overrides[get_settings] = lambda: settings
    auth.login_throttle.reset()
    yield client
    auth.login_throttle.reset()


async def test_open_mode_needs_no_login(client):
    session = (await client.get("/api/v1/auth/session")).json()
    assert session == {"auth_required": False, "authenticated": True}
    assert (await client.get("/api/v1/incidents")).status_code == 200


async def test_every_api_route_is_protected(secured):
    public = {"/api/v1/auth/session", "/api/v1/auth/login", "/api/v1/auth/logout"}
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
    resp = await secured.post(LOGIN_URL, json={"password": PASSWORD})
    assert resp.status_code == 204
    cookie = resp.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie
    assert (await secured.get("/api/v1/incidents")).status_code == 200

    await secured.post("/api/v1/auth/logout")
    assert (await secured.get("/api/v1/incidents")).status_code == 401


async def test_wrong_password_is_rejected(secured):
    resp = await secured.post(LOGIN_URL, json={"password": "wrong"})
    assert resp.status_code == 401
    assert "set-cookie" not in resp.headers


async def test_repeated_wrong_passwords_are_throttled(secured):
    for _ in range(auth.login_throttle.max_failures):
        assert (await secured.post(LOGIN_URL, json={"password": "wrong"})).status_code == 401
    assert (await secured.post(LOGIN_URL, json={"password": PASSWORD})).status_code == 429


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
    await secured.post(LOGIN_URL, json={"password": PASSWORD})
    assert (await secured.post(WEBHOOK_URL, json=make_webhook())).status_code == 401


def test_session_expires_and_cannot_be_forged():
    token = auth.create_session(PASSWORD, now=1000)
    end = 1000 + auth.SESSION_TTL_SECONDS
    assert auth.is_valid_session(token, PASSWORD, now=end - 1)
    assert not auth.is_valid_session(token, PASSWORD, now=end)
    assert not auth.is_valid_session(token, "changed-password", now=1001)
    signature = token.split(".")[1]
    for forged in ("", ".", "abc", f"{end + 999}.{signature}", f"{end}.", f"{end}.é"):
        assert not auth.is_valid_session(forged, PASSWORD, now=1001)


@pytest.mark.parametrize("only", ["dashboard_password", "webhook_secret"])
def test_setting_only_one_secret_is_refused(only):
    with pytest.raises(ValidationError, match="Set both") as error:
        Settings(_env_file=None, **{only: "do-not-print-me"})
    assert "do-not-print-me" not in str(error.value)
