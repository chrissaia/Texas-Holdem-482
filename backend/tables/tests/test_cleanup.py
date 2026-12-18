"""Tests for public poker-table configuration and browsing: cleanup."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from io import StringIO
from queue import Queue
from time import monotonic, sleep

import pytest
from django.contrib.admin.models import CHANGE, DELETION, LogEntry
from django.contrib.auth import get_user_model
from django.contrib.auth.models import AnonymousUser, Permission
from django.core.exceptions import ImproperlyConfigured, PermissionDenied
from django.core.management import call_command
from django.db import close_old_connections, connection, transaction
from django.test import Client
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from messaging.models import TableMessage
from tables.bot_players import create_bot_seats
from tables.cleanup import cleanup_tables, sweep_inactive_tables
from tables.models import BotTableFunding, PokerHand, PokerTable, SeatCashOut, TableInvitation, TableSeat
from tables.seating import join_table, leave_table

pytestmark = pytest.mark.django_db
ACTION = "cleanup_old_empty_tables"


@pytest.fixture(autouse=True)
def default_cleanup_threshold(settings):
    """Keep acceptance tests independent of a developer's temporary demo setting."""
    settings.TABLE_CLEANUP_INACTIVITY_MINUTES = 30


@pytest.fixture
def table_factory(registered_user):
    """Prepare table factory for the surrounding test scenario."""
    def create(**changes):
        """Persist a new record using validated input and server-owned fields."""
        values = dict(
            name="Cleanup test table", host=registered_user, max_players=6,
            buy_in=1000, minimum_balance=1000, small_blind=25, big_blind=50,
            last_activity_at=timezone.now() - timedelta(hours=2),
        )
        values.update(changes)
        return PokerTable.objects.create(**values)
    return create


def admin_client(user=None, *, csrf=False):
    """Prepare admin client for the surrounding test scenario."""
    client = Client(enforce_csrf_checks=csrf)
    if user is not None:
        client.force_login(user)
    return client


def action_data(*tables, confirm=False):
    """Prepare action data for the surrounding test scenario."""
    data = {"action": ACTION, "_selected_action": [str(table.pk) for table in tables]}
    if confirm:
        data["confirm_cleanup"] = "yes"
    return data


def changelist():
    """Prepare changelist for the surrounding test scenario."""
    return reverse("admin:tables_pokertable_changelist")


def test_deletes_old_empty_public_and_audits_actor_and_identity(table_factory, rivr_admin):
    """Verify that deletes old empty public and audits actor and identity."""
    table = table_factory(name="Old empty public table")
    table_id = table.pk
    result = cleanup_tables(actor=rivr_admin, table_ids=[table_id])
    assert result.deleted_ids == (table_id,)
    assert result.skipped_count == 0
    assert not PokerTable.objects.filter(pk=table_id).exists()
    entry = LogEntry.objects.get(action_flag=DELETION, object_id=str(table_id))
    assert entry.user_id == rivr_admin.pk
    assert entry.object_repr == "Old empty public table"
    assert entry.content_type.model == "pokertable"
    assert "S23 cleanup" in entry.change_message


@pytest.mark.parametrize("changes", [
    {"player_count": 1},
    {"is_public": False},
    {"status": PokerTable.Status.PLAYING},
    {"last_activity_at": "recent"},
])
def test_preserves_ineligible_tables(changes, table_factory, rivr_admin):
    """Verify that preserves ineligible tables."""
    changes = {
        key: timezone.now() if value == "recent" else value
        for key, value in changes.items()
    }
    table = table_factory(**changes)
    result = cleanup_tables(actor=rivr_admin, table_ids=[table.pk])
    assert result.deleted_ids == ()
    assert result.skipped_count == 1
    assert PokerTable.objects.filter(pk=table.pk).exists()
    assert not LogEntry.objects.exists()


def test_strict_cutoff_uses_last_activity_not_creation_time(table_factory, rivr_admin):
    """Verify that strict cutoff uses last activity not creation time."""
    now = timezone.now()
    cutoff = now - timedelta(minutes=30)
    old = table_factory(last_activity_at=cutoff - timedelta(microseconds=1))
    boundary = table_factory(last_activity_at=cutoff)
    recent = table_factory(
        created_at=now - timedelta(days=10),
        last_activity_at=cutoff + timedelta(microseconds=1),
    )
    result = cleanup_tables(actor=rivr_admin, table_ids=[old.pk, boundary.pk, recent.pk], now=now)
    assert result.deleted_ids == (old.pk,)
    assert set(PokerTable.objects.values_list("pk", flat=True)) == {boundary.pk, recent.pk}


def test_closed_empty_public_tables_are_also_eligible(table_factory, rivr_admin):
    """Verify that closed empty public tables are also eligible."""
    table = table_factory(status=PokerTable.Status.CLOSED)
    assert cleanup_tables(actor=rivr_admin, table_ids=[table.pk]).deleted_ids == (table.pk,)


def test_cleanup_deletes_abandoned_bot_only_table(table_factory, registered_user, rivr_admin):
    """Verify that cleanup removes practice bots with an abandoned, unplayed table."""
    table = table_factory(bot_count=1, player_count=1)
    bot = get_user_model().objects.create_user(
        username="rivr_bot_cleanup",
        password=None,
        first_name="Bot Charlie",
        is_active=False,
        is_bot=True,
    )
    TableSeat.objects.create(user=bot, table=table, buy_in=1000, stack=1000)

    result = cleanup_tables(actor=rivr_admin, table_ids=[table.pk])

    assert result.deleted_ids == (table.pk,)
    assert not PokerTable.objects.filter(pk=table.pk).exists()
    assert not get_user_model().objects.filter(pk=bot.pk).exists()


@pytest.mark.parametrize("blocker", ["human", "hand"])
def test_cleanup_preserves_bot_table_with_human_or_hand_history(
    blocker, table_factory, registered_user, rivr_admin
):
    """Verify that cleanup keeps bot tables with human seats or hand history."""
    table = table_factory(bot_count=1, player_count=1)
    bot = get_user_model().objects.create_user(
        username=f"rivr_bot_cleanup_{blocker}",
        password=None,
        first_name="Bot Charlie",
        is_active=False,
        is_bot=True,
    )
    TableSeat.objects.create(user=bot, table=table, buy_in=1000, stack=1000)
    if blocker == "human":
        TableSeat.objects.create(
            user=registered_user, table=table, buy_in=1000, stack=1000
        )
        table.player_count = 2
        table.save(update_fields=["player_count"])
    else:
        PokerHand.objects.create(
            table=table,
            hand_number=1,
            min_raise=50,
            status=PokerHand.Status.COMPLETE,
            street=PokerHand.Street.COMPLETE,
            dealer_user=registered_user,
            completed_at=timezone.now() - timedelta(hours=2),
        )

    result = cleanup_tables(actor=rivr_admin, table_ids=[table.pk])

    assert result.deleted_ids == ()
    assert PokerTable.objects.filter(pk=table.pk).exists()
    assert get_user_model().objects.filter(pk=bot.pk).exists()
    if blocker == "hand":
        table.refresh_from_db()
        assert table.status == PokerTable.Status.CLOSED
        assert result.archived_ids == (table.pk,)
        assert LogEntry.objects.get().action_flag == CHANGE


def test_only_selected_tables_are_deleted_and_retries_are_safe(table_factory, rivr_admin):
    """Verify that only selected tables are deleted and retries are safe."""
    selected = table_factory()
    unselected = table_factory()
    result = cleanup_tables(actor=rivr_admin, table_ids=[selected.pk, selected.pk])
    assert result.deleted_ids == (selected.pk,)
    assert PokerTable.objects.filter(pk=unselected.pk).exists()
    repeat = cleanup_tables(actor=rivr_admin, table_ids=[selected.pk])
    assert repeat.deleted_ids == ()
    assert repeat.skipped_count == 1
    assert LogEntry.objects.count() == 1
    assert cleanup_tables(actor=rivr_admin, table_ids=[]).deleted_ids == ()


def test_configured_threshold_is_used(settings, table_factory, rivr_admin):
    """Verify that configured threshold is used."""
    settings.TABLE_CLEANUP_INACTIVITY_MINUTES = 60
    table = table_factory(last_activity_at=timezone.now() - timedelta(minutes=45))
    assert cleanup_tables(actor=rivr_admin, table_ids=[table.pk]).deleted_ids == ()
    settings.TABLE_CLEANUP_INACTIVITY_MINUTES = 30
    assert cleanup_tables(actor=rivr_admin, table_ids=[table.pk]).deleted_ids == (table.pk,)


@pytest.mark.parametrize("value", [0, -1, True, "30", 1.5, None])
def test_invalid_threshold_never_deletes(value, settings, table_factory, rivr_admin):
    """Verify that invalid threshold never deletes."""
    settings.TABLE_CLEANUP_INACTIVITY_MINUTES = value
    table = table_factory()
    with pytest.raises(ImproperlyConfigured):
        cleanup_tables(actor=rivr_admin, table_ids=[table.pk])
    assert PokerTable.objects.filter(pk=table.pk).exists()
    assert not LogEntry.objects.exists()


@pytest.mark.parametrize("actor_kind", ["anonymous", "ordinary", "inactive", "staff_without_permission"])
def test_service_denies_unauthorized_actors(actor_kind, registered_user, rivr_admin, table_factory):
    """Verify that service denies unauthorized actors."""
    table = table_factory()
    if actor_kind == "anonymous":
        actor = AnonymousUser()
    elif actor_kind == "inactive":
        actor = rivr_admin
        actor.is_active = False
    else:
        actor = registered_user
        actor.is_staff = actor_kind == "staff_without_permission"
    with pytest.raises(PermissionDenied):
        cleanup_tables(actor=actor, table_ids=[table.pk])
    assert PokerTable.objects.filter(pk=table.pk).exists()
    assert not LogEntry.objects.exists()


def test_non_staff_with_delete_permission_is_still_denied(registered_user, table_factory):
    """Verify that non staff with delete permission is still denied."""
    table = table_factory()
    registered_user.user_permissions.add(
        Permission.objects.get(codename="delete_pokertable", content_type__app_label="tables")
    )
    with pytest.raises(PermissionDenied):
        cleanup_tables(actor=registered_user, table_ids=[table.pk])


def test_staff_with_table_permissions_can_confirm_cleanup(registered_user, table_factory):
    """Verify that staff with table permissions can confirm cleanup."""
    table = table_factory()
    registered_user.is_staff = True
    registered_user.save(update_fields=["is_staff"])
    registered_user.user_permissions.add(*Permission.objects.filter(
        content_type__app_label="tables",
        codename__in=["view_pokertable", "delete_pokertable"],
    ))
    client = admin_client(registered_user)
    response = client.post(changelist(), action_data(table, confirm=True), follow=True)
    assert response.status_code == 200
    assert not PokerTable.objects.filter(pk=table.pk).exists()
    assert LogEntry.objects.get().user_id == registered_user.pk


def test_admin_preview_does_not_delete_and_confirmation_reports_skips(table_factory, rivr_admin):
    """Verify that admin preview does not delete and confirmation reports skips."""
    old = table_factory(name="<script>untrusted name</script>")
    occupied = table_factory(player_count=2)
    client = admin_client(rivr_admin)
    preview = client.post(changelist(), action_data(old, occupied))
    assert preview.status_code == 200
    assert "Confirm cleanup" in preview.content.decode()
    assert "&lt;script&gt;" in preview.content.decode()
    assert PokerTable.objects.count() == 2
    assert not LogEntry.objects.exists()
    confirmed = client.post(changelist(), action_data(old, occupied, confirm=True), follow=True)
    assert confirmed.status_code == 200
    assert "Deleted 1 old empty public table(s). Skipped 1 selected table(s)." in confirmed.content.decode()
    assert PokerTable.objects.filter(pk=occupied.pk).exists()


@pytest.mark.parametrize("user_kind", ["anonymous", "ordinary", "staff_without_delete"])
def test_admin_http_denies_cleanup(user_kind, table_factory, registered_user):
    """Verify that admin http denies cleanup."""
    table = table_factory()
    user = None if user_kind == "anonymous" else registered_user
    if user_kind == "staff_without_delete":
        user.is_staff = True
        user.save(update_fields=["is_staff"])
        user.user_permissions.add(Permission.objects.get(
            codename="view_pokertable", content_type__app_label="tables",
        ))
    client = admin_client(user)
    response = client.post(changelist(), action_data(table, confirm=True))
    if user_kind == "staff_without_delete":
        assert response.status_code == 200
        assert ACTION not in response.content.decode()
    else:
        assert response.status_code == 302
        assert reverse("admin:login") in response.url
    assert PokerTable.objects.filter(pk=table.pk).exists()
    assert not LogEntry.objects.exists()


def test_confirm_requires_csrf_even_for_admin(table_factory, rivr_admin):
    """Verify that confirm requires csrf even for admin."""
    table = table_factory()
    client = admin_client(rivr_admin, csrf=True)
    assert client.post(changelist(), action_data(table, confirm=True)).status_code == 403
    assert PokerTable.objects.filter(pk=table.pk).exists()
    client.get(changelist())
    token = client.cookies["csrftoken"].value
    response = client.post(
        changelist(), {**action_data(table, confirm=True), "csrfmiddlewaretoken": token},
    )
    assert response.status_code == 302
    assert not PokerTable.objects.filter(pk=table.pk).exists()


def test_admin_get_never_deletes(table_factory, rivr_admin):
    """Verify that admin get never deletes."""
    table = table_factory()
    response = admin_client(rivr_admin).get(changelist(), action_data(table, confirm=True))
    assert response.status_code in (200, 302)
    assert PokerTable.objects.filter(pk=table.pk).exists()


@pytest.mark.parametrize("confirm", [False, True])
def test_admin_configuration_error_is_reported_without_deleting(
    confirm, settings, table_factory, rivr_admin,
):
    """Verify that admin configuration error is reported without deleting."""
    settings.TABLE_CLEANUP_INACTIVITY_MINUTES = 0
    table = table_factory()
    response = admin_client(rivr_admin).post(
        changelist(), action_data(table, confirm=confirm), follow=True,
    )
    assert "must be a positive whole number" in response.content.decode()
    assert PokerTable.objects.filter(pk=table.pk).exists()


def test_failed_batch_rolls_back_deletions_and_audit_entries(table_factory, rivr_admin, monkeypatch):
    """Verify that failed batch rolls back deletions and audit entries."""
    first, second = table_factory(), table_factory()
    original_delete = PokerTable.delete

    def fail_second(self, *args, **kwargs):
        """Prepare fail second for the surrounding test scenario."""
        if self.pk == second.pk:
            raise RuntimeError("simulated delete failure")
        return original_delete(self, *args, **kwargs)

    monkeypatch.setattr(PokerTable, "delete", fail_second)
    with pytest.raises(RuntimeError):
        cleanup_tables(actor=rivr_admin, table_ids=[first.pk, second.pk])
    assert PokerTable.objects.count() == 2
    assert not LogEntry.objects.exists()


def test_cleanup_updates_real_lobby_and_detail_api(table_factory, rivr_admin):
    """Verify that cleanup updates real lobby and detail api."""
    removed = table_factory()
    kept = table_factory(player_count=1, last_activity_at=timezone.now())
    api = APIClient()
    before = api.get(reverse("tables:create"))
    assert [row["id"] for row in before.data["results"]] == [kept.pk]
    assert api.get(reverse("tables:detail", args=[removed.pk])).status_code == 200
    result = admin_client(rivr_admin).post(changelist(), action_data(removed, kept, confirm=True))
    assert result.status_code == 302
    after = api.get(reverse("tables:create"))
    assert after.data["count"] == after.data["total_tables"] == 1
    assert after.data["total_players"] == 1
    assert [row["id"] for row in after.data["results"]] == [kept.pk]
    assert api.get(reverse("tables:detail", args=[removed.pk])).status_code == 404


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("change", [
    {"player_count": 1},
    {"last_activity_at": "now"},
    {"is_public": False},
    {"status": PokerTable.Status.PLAYING},
])
def test_cleanup_waits_for_writer_and_rechecks_committed_row(
    change, table_factory, rivr_admin,
):
    """Verify that cleanup waits for writer and rechecks committed row."""
    assert connection.vendor == "postgresql"
    table = table_factory()
    worker_pid = Queue()

    def cleanup_worker():
        """Prepare cleanup worker for the surrounding test scenario."""
        close_old_connections()
        try:
            connection.ensure_connection()
            worker_pid.put(connection.connection.info.backend_pid)
            return cleanup_tables(actor=rivr_admin, table_ids=[table.pk])
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=1) as pool:
        with transaction.atomic():
            locked = PokerTable.objects.select_for_update().get(pk=table.pk)
            future = pool.submit(cleanup_worker)
            pid = worker_pid.get(timeout=5)
            # Prove the cleanup query is actually waiting on our PostgreSQL lock.
            deadline = monotonic() + 5
            while True:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT pg_blocking_pids(%s)", [pid])
                    blocked = bool(cursor.fetchone()[0])
                if blocked:
                    break
                if monotonic() >= deadline:
                    pytest.fail("Cleanup did not wait for the table writer's row lock")
                sleep(0.01)
            changes = {
                key: timezone.now() if value == "now" else value
                for key, value in change.items()
            }
            for key, value in changes.items():
                setattr(locked, key, value)
            locked.save(update_fields=list(changes))
        result = future.result(timeout=5)
    assert result.deleted_ids == ()
    assert PokerTable.objects.filter(pk=table.pk).exists()
    assert not LogEntry.objects.exists()


def test_direct_admin_action_also_checks_permission(registered_user, table_factory):
    """Verify that direct admin action also checks permission."""
    from django.contrib import admin
    from django.test import RequestFactory

    table = table_factory()
    request = RequestFactory().post(changelist(), action_data(table, confirm=True))
    request.user = registered_user
    model_admin = admin.site._registry[PokerTable]
    with pytest.raises(PermissionDenied):
        model_admin.cleanup_old_empty_tables(request, PokerTable.objects.all())
    assert PokerTable.objects.filter(pk=table.pk).exists()


@pytest.mark.django_db(transaction=True)
def test_competing_cleanups_delete_and_audit_once(table_factory, rivr_admin):
    """Verify that competing cleanups delete and audit once."""
    from threading import Barrier

    table = table_factory()
    barrier = Barrier(2)

    def cleanup_worker():
        """Prepare cleanup worker for the surrounding test scenario."""
        close_old_connections()
        try:
            barrier.wait(timeout=5)
            return cleanup_tables(actor=rivr_admin, table_ids=[table.pk])
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(cleanup_worker) for _ in range(2)]
        results = [future.result(timeout=10) for future in futures]
    assert sorted(len(result.deleted_ids) for result in results) == [0, 1]
    assert sorted(result.skipped_count for result in results) == [0, 1]
    assert not PokerTable.objects.filter(pk=table.pk).exists()
    assert LogEntry.objects.filter(object_id=str(table.pk), action_flag=DELETION).count() == 1


def test_real_guest_session_cannot_cleanup(guest_client, table_factory):
    """Verify that real guest session cannot cleanup."""
    table = table_factory()
    response = guest_client.post(changelist(), action_data(table, confirm=True))
    assert response.status_code == 302
    assert reverse("admin:login") in response.url
    assert PokerTable.objects.filter(pk=table.pk).exists()
    assert not LogEntry.objects.exists()


@pytest.mark.parametrize("change", [
    {"player_count": 1},
    {"last_activity_at": "now"},
    {"is_public": False},
    {"status": PokerTable.Status.PLAYING},
])
def test_admin_rechecks_changes_between_preview_and_confirmation(
    change, table_factory, rivr_admin,
):
    """Verify that admin rechecks changes between preview and confirmation."""
    table = table_factory()
    client = admin_client(rivr_admin)
    preview = client.post(changelist(), action_data(table))
    assert preview.status_code == 200
    updates = {
        key: timezone.now() if value == "now" else value
        for key, value in change.items()
    }
    PokerTable.objects.filter(pk=table.pk).update(**updates)
    response = client.post(changelist(), action_data(table, confirm=True), follow=True)
    assert response.status_code == 200
    assert "Deleted 0 old empty public table(s). Skipped 1 selected table(s)." in response.content.decode()
    assert PokerTable.objects.filter(pk=table.pk).exists()
    assert not LogEntry.objects.exists()


def test_confirmation_form_retains_selection_and_does_not_delete_unselected(
    table_factory, rivr_admin,
):
    """Verify that confirmation form retains selection and does not delete unselected."""
    from html.parser import HTMLParser

    class ConfirmationParser(HTMLParser):
        """Extract confirmation inputs from the rendered Django admin form in tests."""
        def __init__(self):
            """Prepare init for the surrounding test scenario."""
            super().__init__()
            self.inputs = {}

        def handle_starttag(self, tag, attrs):
            """Prepare handle starttag for the surrounding test scenario."""
            fields = dict(attrs)
            if tag == "input" and fields.get("type") == "hidden":
                self.inputs.setdefault(fields["name"], []).append(fields.get("value", ""))

    selected, unselected = table_factory(), table_factory()
    client = admin_client(rivr_admin)
    preview = client.post(changelist(), action_data(selected))
    parser = ConfirmationParser()
    parser.feed(preview.content.decode())
    assert parser.inputs["_selected_action"] == [str(selected.pk)]
    assert parser.inputs["action"] == [ACTION]
    assert parser.inputs["confirm_cleanup"] == ["yes"]
    response = client.post(changelist(), parser.inputs)
    assert response.status_code == 302
    assert not PokerTable.objects.filter(pk=selected.pk).exists()
    assert PokerTable.objects.filter(pk=unselected.pk).exists()


@pytest.mark.django_db(transaction=True)
def test_cleanup_command_removes_stale_tables_without_lobby_traffic(settings, table_factory, bot_chip_pool):
    settings.TABLE_CLEANUP_INACTIVITY_MINUTES = 2
    now = timezone.now()
    just_expired = now - timedelta(minutes=2, seconds=1)
    inactive = table_factory(last_activity_at=just_expired)
    practice = table_factory(bot_count=2, last_activity_at=just_expired)
    create_bot_seats(practice)
    bot_ids = list(practice.seats.values_list("user_id", flat=True))
    private = table_factory(is_public=False)
    fresh = table_factory(last_activity_at=now - timedelta(minutes=1))
    closed = table_factory(status=PokerTable.Status.CLOSED)

    output = StringIO()
    call_command("cleanup_poker_tables", once=True, stdout=output)
    assert "Deleted 3 inactive table(s)." in output.getvalue()
    assert set(PokerTable.objects.values_list("pk", flat=True)) == {fresh.pk, closed.pk}
    assert not get_user_model().objects.filter(pk__in=bot_ids).exists()
    funding = BotTableFunding.objects.get(table_id=practice.pk)
    assert funding.chips_returned == funding.chips_funded == 2000
    initial_balance = bot_chip_pool.balance
    bot_chip_pool.refresh_from_db()
    assert bot_chip_pool.balance == initial_balance
    assert not LogEntry.objects.exists()
    assert not sweep_inactive_tables().deleted_ids

    api = APIClient()
    lobby = api.get(reverse("tables:create"))
    assert [row["id"] for row in lobby.data["results"]] == [fresh.pk]
    assert api.get(reverse("tables:detail", args=[inactive.pk])).status_code == 404


@pytest.mark.django_db(transaction=True)
def test_cleanup_worker_repeats_the_sweep_without_requests(table_factory, monkeypatch):
    from tables.management.commands import cleanup_poker_tables

    class StopWorker(Exception):
        pass

    swept_ids = [table_factory().pk]

    def after_sweep(seconds):
        assert seconds == 30
        assert not PokerTable.objects.filter(pk=swept_ids[-1]).exists()
        if len(swept_ids) == 2:
            raise StopWorker
        swept_ids.append(table_factory().pk)

    monkeypatch.setattr(cleanup_poker_tables, "sleep", after_sweep)
    output = StringIO()
    with pytest.raises(StopWorker):
        call_command("cleanup_poker_tables", stdout=output)
    assert output.getvalue().count("Deleted 1 inactive table(s).") == 2


def test_scheduled_cutoff_uses_configured_minutes_and_ignores_reads(settings, table_factory, monkeypatch):
    settings.TABLE_CLEANUP_INACTIVITY_MINUTES = 2
    now = timezone.now()
    monkeypatch.setattr(timezone, "now", lambda: now)
    boundary = table_factory(last_activity_at=now - timedelta(minutes=2))
    unused = table_factory(last_activity_at=now - timedelta(minutes=3))
    api = APIClient()
    assert api.get(reverse("tables:detail", args=[unused.pk])).status_code == 200
    assert [row["id"] for row in api.get(reverse("tables:create")).data["results"]] == [boundary.pk]

    settings.TABLE_CLEANUP_INACTIVITY_MINUTES = 4
    assert sweep_inactive_tables(now=now).deleted_ids == ()
    settings.TABLE_CLEANUP_INACTIVITY_MINUTES = 2
    assert sweep_inactive_tables(now=now).deleted_ids == (unused.pk,)
    assert PokerTable.objects.filter(pk=boundary.pk).exists()


def test_scheduled_cleanup_preserves_disconnected_seats_and_in_progress_chips(
    registered_user, table_factory, bot_chip_pool,
):
    occupied = table_factory(bot_count=1)
    create_bot_seats(occupied)
    seat = TableSeat.objects.create(
        table=occupied, user=registered_user, buy_in=1000, stack=1400, is_sitting_out=True,
    )
    PokerTable.objects.filter(pk=occupied.pk).update(player_count=2)
    # Intentionally stale count and waiting status: actual seats/hands are authoritative.
    active = table_factory()
    hand = PokerHand.objects.create(
        table=active, hand_number=1, min_raise=50, dealer_user=registered_user, pot=500,
    )
    unsettled = table_factory()
    pending = SeatCashOut.objects.create(table=unsettled, user=registered_user, seat_id=seat.pk + 100)

    result = sweep_inactive_tables()

    assert not result.deleted_ids and not result.archived_ids
    assert PokerTable.objects.count() == 3
    seat.refresh_from_db()
    hand.refresh_from_db()
    pending.refresh_from_db()
    assert seat.stack == 1400 and seat.is_sitting_out
    assert hand.pot == 500 and hand.status == PokerHand.Status.ACTIVE
    assert pending.chips_returned is None
    assert occupied.seats.get(user__is_bot=True).stack == 1000

    api = APIClient()
    assert [row["id"] for row in api.get(reverse("tables:create")).data["results"]] == [active.pk]
    api.force_authenticate(registered_user)
    assert api.get(reverse("tables:current-seat")).data["table_id"] == occupied.pk
    game = api.get(reverse("tables:game", args=[occupied.pk]))
    assert game.status_code == 200
    assert game.data["viewer_seat"]["stack"] == 1400


def test_scheduled_cleanup_archives_settled_hands_and_cash_out_receipts(
    table_factory, registered_user, bot_chip_pool,
):
    history = table_factory(bot_count=1)
    create_bot_seats(history)
    bot_seat = history.seats.get(user__is_bot=True)
    hand = PokerHand.objects.create(
        table=history, hand_number=1, min_raise=50, dealer_user=bot_seat.user, pot=200,
        status=PokerHand.Status.COMPLETE, street=PokerHand.Street.COMPLETE,
        completed_at=timezone.now() - timedelta(hours=1),
    )
    cashed_out = table_factory()
    registered_user.chip_balance = 1500
    registered_user.save(update_fields=["chip_balance"])
    join_table(cashed_out.pk, registered_user.pk)
    seat_id = cashed_out.seats.get().pk
    leave_table(cashed_out.pk, registered_user.pk, seat_id=seat_id)
    now = timezone.now() + timedelta(hours=1)

    result = sweep_inactive_tables(now=now)

    assert result.archived_ids == (history.pk, cashed_out.pk)
    assert not result.deleted_ids
    assert PokerHand.objects.filter(pk=hand.pk, dealer_user=bot_seat.user, pot=200).exists()
    assert TableSeat.objects.get(pk=bot_seat.pk).stack == 0
    assert BotTableFunding.objects.get(table_id=history.pk).chips_returned == 1000
    assert SeatCashOut.objects.get(pk=seat_id).chips_returned == 1000
    assert leave_table(cashed_out.pk, registered_user.pk, seat_id=seat_id)["chip_balance"] == 1500
    assert PokerTable.objects.filter(status=PokerTable.Status.CLOSED).count() == 2
    assert APIClient().get(reverse("tables:create")).data["count"] == 0
    assert not sweep_inactive_tables(now=now).archived_ids


def test_scheduled_cleanup_archives_table_chat(table_factory, registered_user):
    table = table_factory()
    message = TableMessage.objects.create(table=table, sender=registered_user, body="Good game!")

    assert sweep_inactive_tables().archived_ids == (table.pk,)
    table.refresh_from_db()
    assert table.status == PokerTable.Status.CLOSED
    assert TableMessage.objects.filter(pk=message.pk).exists()
    assert APIClient().get(reverse("tables:create")).data["count"] == 0


def test_scheduled_cleanup_preserves_private_invitations_and_access(table_factory, registered_user):
    table = table_factory(is_public=False)
    invited = get_user_model().objects.create_user(username="cleanup-invited")
    invitation = TableInvitation.objects.create(table=table, user=invited)
    url = reverse("tables:detail", args=[table.pk])

    result = sweep_inactive_tables()

    assert not result.deleted_ids and not result.archived_ids
    assert TableInvitation.objects.filter(pk=invitation.pk).exists()
    guest = APIClient()
    assert guest.get(url).status_code == 404
    assert guest.get(reverse("tables:create")).data["count"] == 0
    guest.force_authenticate(invited)
    assert guest.get(url).status_code == 200
    assert [row["id"] for row in guest.get(reverse("tables:private")).data["results"]] == [table.pk]

    invitation.delete()
    assert sweep_inactive_tables().deleted_ids == (table.pk,)


def test_archive_fallback_preserves_rows_when_a_protected_relationship_blocks_deletion(table_factory, bot_chip_pool):
    table = table_factory(bot_count=2)
    create_bot_seats(table)
    bots = list(table.seats.order_by("user_id").values_list("user_id", flat=True))
    # Simulate a legacy bot with unexpected history outside its practice table.
    related = table_factory(host_id=bots[-1], last_activity_at=timezone.now())

    result = sweep_inactive_tables()

    assert result.archived_ids == (table.pk,)
    assert not result.deleted_ids
    assert PokerTable.objects.filter(pk=related.pk).exists()
    assert list(table.seats.order_by("user_id").values_list("user_id", flat=True)) == bots
    assert get_user_model().objects.filter(pk__in=bots).count() == 2
    assert not table.seats.filter(stack__gt=0).exists()
    assert BotTableFunding.objects.get(table_id=table.pk).chips_returned == 2000
    initial_balance = bot_chip_pool.balance
    bot_chip_pool.refresh_from_db()
    assert bot_chip_pool.balance == initial_balance


@pytest.mark.django_db(transaction=True)
def test_scheduled_cleanup_skips_table_locked_by_a_join(table_factory, registered_user):
    table = table_factory()
    registered_user.chip_balance = 1500
    registered_user.save(update_fields=["chip_balance"])

    def sweep():
        close_old_connections()
        try:
            return sweep_inactive_tables()
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=1) as pool, transaction.atomic():
        PokerTable.objects.select_for_update().get(pk=table.pk)
        # The row is still stale and empty to the other connection while the
        # transaction owns its lock. The worker must move on without blocking.
        assert pool.submit(sweep).result(timeout=5).skipped_count == 1
        join_table(table.pk, registered_user.pk)
    assert not sweep_inactive_tables().deleted_ids
    assert TableSeat.objects.get(table=table, user=registered_user).stack == 1000
    registered_user.refresh_from_db()
    assert registered_user.chip_balance == 500
