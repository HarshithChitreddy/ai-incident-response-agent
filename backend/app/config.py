from functools import lru_cache
from pathlib import Path
from typing import Literal, Self

from pydantic import AwareDatetime, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_REPO_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    """All runtime configuration. Values come from the environment (or .env);
    defaults are tuned for local development against docker-compose."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,  # keeps secrets out of startup errors
    )

    app_name: str = "AI Incident Response Agent"
    debug: bool = False

    database_url: str = "postgresql+asyncpg://incident:incident@localhost:5432/incident_response"

    # LLM (used from Phase 2 onward)
    llm_provider: Literal["anthropic", "gemini"] = "anthropic"
    anthropic_api_key: str = ""
    anthropic_model: str = "claude-opus-4-8"
    # Gemini: a project selects Google Cloud (application-default credentials);
    # otherwise the API key selects AI Studio.
    gemini_model: str = "gemini-3.5-flash-lite"
    gemini_api_key: str = ""
    google_cloud_project: str = ""
    google_cloud_location: str = "global"
    # Safe-by-default: real API calls happen only with an explicit MOCK_LLM=false
    mock_llm: bool = True

    # Static sample data acting as the "external systems" (git host, log store, metrics store)
    data_dir: Path = _REPO_ROOT / "data"

    # RAG persistence (Phase 3)
    chroma_persist_dir: Path = _REPO_ROOT / "chroma_data"

    # Trained ML artifacts (Phase 4); env var MODEL_DIR
    model_dir: Path = _REPO_ROOT / "backend" / "app" / "ml" / "artifacts"

    # Slack-style notifications (Phase 5). Empty means "mock mode".
    slack_webhook_url: str = ""

    # Access control. Set both to require a dashboard login and an alert secret;
    # leave both empty for an open local demo.
    dashboard_username: str = "admin"
    dashboard_password: str = ""
    webhook_secret: str = ""
    # Turn on when the dashboard is served over HTTPS
    session_cookie_secure: bool = False

    # Optional Google sign-in, alongside the password. Needs all three.
    google_client_id: str = ""
    google_client_secret: str = ""
    google_allowed_emails: str = ""  # comma-separated
    # A dashboard strangers can use without a login: sample alerts only, limited AI
    # runs, and it cleans up after itself. Can't be combined with the login.
    public_demo: bool = False
    demo_runs_per_hour: int = 20
    demo_runs_per_day: int = 60
    demo_runs_per_visitor: int = 4  # in any 10 minutes
    demo_ends_at: AwareDatetime | None = None  # no AI runs from then on

    # Where people open the dashboard; Google sends them back here
    public_url: str = "http://localhost:3000"

    @property
    def auth_enabled(self) -> bool:
        return bool(self.dashboard_password)

    @property
    def google_enabled(self) -> bool:
        return self.auth_enabled and bool(self.google_client_id)

    @property
    def allowed_emails(self) -> set[str]:
        emails = (email.strip().lower() for email in self.google_allowed_emails.split(","))
        return {email for email in emails if email}

    @model_validator(mode="after")
    def _check_login_settings(self) -> Self:
        if bool(self.dashboard_password) != bool(self.webhook_secret):
            raise ValueError("Set both DASHBOARD_PASSWORD and WEBHOOK_SECRET, or neither")
        if self.public_demo and self.auth_enabled:
            raise ValueError("PUBLIC_DEMO has no login, so leave DASHBOARD_PASSWORD empty")
        google = [self.google_client_id, self.google_client_secret, self.allowed_emails]
        if any(google) and not (all(google) and self.auth_enabled):
            raise ValueError(
                "Google sign-in needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and "
                "GOOGLE_ALLOWED_EMAILS, plus DASHBOARD_PASSWORD and WEBHOOK_SECRET"
            )
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
