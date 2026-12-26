import importlib.util
import sys
from pathlib import Path
from unittest.mock import patch


_script_path = Path(__file__).resolve().parents[2] / "scripts" / "smoke_test.py"
sys.path.insert(0, str(_script_path.parent))  # the script imports its sibling local_env
_spec = importlib.util.spec_from_file_location("smoke_test", _script_path)
assert _spec is not None and _spec.loader is not None
smoke_test = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(smoke_test)


def test_wait_for_service_retries_connection_reset():
    with (
        patch.object(
            smoke_test,
            "request",
            side_effect=[ConnectionResetError("backend is starting"), (200, "", b"")],
        ) as request,
        patch.object(smoke_test.time, "sleep") as sleep,
    ):
        smoke_test.wait_for_service("http://localhost/healthz", smoke_test.time.monotonic() + 10)

    assert request.call_count == 2
    sleep.assert_called_once_with(2)


def test_setting_prefers_environment_then_env_file(tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    env_file.write_text("# note\nPLAIN=abc=1\nQUOTED='a b'\nEMPTY=\n")
    read = smoke_test.setting
    assert read("PLAIN", env_file) == "abc=1"
    assert read("QUOTED", env_file) == "a b"
    assert read("EMPTY", env_file) == read("MISSING", env_file) == ""
    monkeypatch.setenv("PLAIN", "from-shell")
    assert read("PLAIN", env_file) == "from-shell"
