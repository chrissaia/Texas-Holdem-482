"""Deployment admin setup changes only an explicitly selected existing account."""
from io import StringIO

import pytest
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError

from conftest import TEST_PASSWORD, csrf_client


@pytest.fixture(autouse=True)
def clear_bootstrap_environment(monkeypatch):
    monkeypatch.delenv("BOOTSTRAP_ADMIN_USERNAME", raising=False)


@pytest.mark.parametrize("value", [None, "", "   "])
def test_unconfigured_bootstrap_needs_no_database(monkeypatch, value):
    if value is not None:
        monkeypatch.setenv("BOOTSTRAP_ADMIN_USERNAME", value)
    out = StringIO()
    call_command("bootstrap_admin", stdout=out)
    assert "skipped" in out.getvalue()


@pytest.mark.django_db
def test_bootstrap_promotes_only_selected_account_and_preserves_login(
    monkeypatch, registered_user,
):
    User = get_user_model()
    other = User.objects.create_user(username="another-player", password=TEST_PASSWORD)
    count_before = User.objects.count()
    before = (registered_user.password, registered_user.email, registered_user.chip_balance)
    monkeypatch.setenv("BOOTSTRAP_ADMIN_USERNAME", registered_user.username)

    call_command("bootstrap_admin")
    call_command("bootstrap_admin")  # Deployment retries must be safe.

    registered_user.refresh_from_db()
    other.refresh_from_db()
    assert registered_user.is_staff and registered_user.is_superuser
    assert not other.is_staff and not other.is_superuser
    assert (registered_user.password, registered_user.email, registered_user.chip_balance) == before
    assert User.objects.count() == count_before

    client = csrf_client()
    response = client.post("/api/auth/login/", {
        "username": registered_user.username, "password": TEST_PASSWORD,
    }, format="json")
    assert response.status_code == 200
    assert response.data["user"]["is_admin"] is True
    for path in ("", "users/", "tables/", "audit/"):
        assert client.get("/api/moderation/" + path).status_code == 200

    monkeypatch.delenv("BOOTSTRAP_ADMIN_USERNAME")
    call_command("bootstrap_admin")
    registered_user.refresh_from_db()
    assert registered_user.is_staff and registered_user.is_superuser


@pytest.mark.django_db
def test_missing_account_fails_without_creating_one(monkeypatch):
    count_before = get_user_model().objects.count()
    monkeypatch.setenv("BOOTSTRAP_ADMIN_USERNAME", "missing-admin")
    with pytest.raises(CommandError, match="does not exist"):
        call_command("bootstrap_admin")
    assert get_user_model().objects.count() == count_before


@pytest.mark.django_db
@pytest.mark.parametrize("state", ["inactive", "bot", "unusable_password"])
def test_ineligible_account_is_not_promoted(monkeypatch, registered_user, state):
    if state == "inactive":
        registered_user.is_active = False
    elif state == "bot":
        registered_user.is_bot = True
        registered_user.is_active = False
    else:
        registered_user.set_unusable_password()
    registered_user.save()
    monkeypatch.setenv("BOOTSTRAP_ADMIN_USERNAME", registered_user.username)

    with pytest.raises(CommandError, match="active human account"):
        call_command("bootstrap_admin")
    registered_user.refresh_from_db()
    assert not registered_user.is_staff and not registered_user.is_superuser
