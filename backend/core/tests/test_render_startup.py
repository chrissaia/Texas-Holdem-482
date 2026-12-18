"""Free web startup completes admin setup before launching serving processes."""
import subprocess
from unittest.mock import Mock, call

import pytest

from config import start_render_free_web as startup


def test_migrations_and_admin_setup_run_before_serving(monkeypatch):
    processes = Mock()
    processes.Popen.return_value.poll.return_value = 7
    monkeypatch.setattr(startup, "subprocess", processes)
    monkeypatch.setattr(startup.signal, "signal", Mock())

    assert startup.main() == 7
    assert processes.mock_calls[:2] == [
        call.run([startup.sys.executable, "manage.py", "migrate", "--noinput"], check=True),
        call.run([startup.sys.executable, "manage.py", "bootstrap_admin"], check=True),
    ]
    assert processes.Popen.call_count == 2


def test_bootstrap_failure_does_not_start_serving(monkeypatch):
    processes = Mock()
    processes.run.side_effect = [None, subprocess.CalledProcessError(1, "bootstrap_admin")]
    monkeypatch.setattr(startup, "subprocess", processes)
    monkeypatch.setattr(startup.signal, "signal", Mock())

    with pytest.raises(subprocess.CalledProcessError):
        startup.main()
    processes.Popen.assert_not_called()
