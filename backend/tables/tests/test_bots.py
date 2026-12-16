"""Integration tests for wallet-funded bot tables, worker turns, and chip conservation."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from importlib import import_module
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from django.apps import apps
from django.contrib.auth import get_user_model
from django.db import close_old_connections, connection, transaction
from django.db.models import Sum
from django.urls import reverse
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied
from rest_framework.test import APIClient

from conftest import csrf_client
from progression.models import Event
from tables.bot_players import create_bot_seats
from tables.cleanup import sweep_inactive_tables
from tables.gameplay import (
    GameConflict, _set_turn, apply_game_action, get_game_state, process_expired_table,
    start_hand_if_ready,
)
from tables.models import BotChipPool, BotTableFunding, HandParticipant, PokerAction, PokerHand, PokerTable, TableSeat
from tables.seating import SeatingConflict, join_table, leave_table, rebuy_table_seat

pytestmark = [pytest.mark.django_db, pytest.mark.usefixtures("bot_chip_pool")]


@pytest.fixture
def registered_user(registered_user):
    registered_user.chip_balance = 1000
    registered_user.save(update_fields=["chip_balance"])
    return registered_user


def create_table(host, *, capacity=2, bots=1, difficulty="easy", buy_in=100):
    table = PokerTable.objects.create(
        name="Bot table",
        host=host,
        max_players=capacity,
        buy_in=buy_in,
        minimum_balance=buy_in,
        small_blind=5,
        big_blind=10,
        bot_count=bots,
        bot_difficulty=difficulty,
    )
    create_bot_seats(table)
    return table


@pytest.mark.parametrize(("capacity", "bot_count"), [(2, 0), (2, 1), (6, 3)])
def test_creation_accepts_valid_bot_counts_and_seats_bots(
    registered_user, capacity, bot_count
):
    client = APIClient()
    client.force_authenticate(registered_user)
    response = client.post(
        reverse("tables:create"),
        {
            "name": "Friday practice",
            "max_players": capacity,
            "buy_in": 100,
            "minimum_balance": 100,
            "small_blind": 5,
            "big_blind": 10,
            "bot_count": bot_count,
            "bot_difficulty": "medium",
        },
        format="json",
    )
    assert response.status_code == 201, response.data
    table = PokerTable.objects.get(pk=response.data["id"])
    bots = list(TableSeat.objects.filter(table=table, user__is_bot=True).select_related("user"))
    assert len(bots) == bot_count
    assert table.player_count == bot_count
    assert response.data["bot_count"] == bot_count
    assert all(not seat.user.is_active and not seat.user.has_usable_password() for seat in bots)
    assert all(seat.user.first_name.startswith("Bot ") for seat in bots)
    assert Event.objects.filter(
        user=registered_user, kind="game", source=str(table.pk)
    ).exists() is (bot_count == 0)


def test_private_creation_accepts_bot_settings(registered_user):
    client = APIClient()
    client.force_authenticate(registered_user)
    response = client.post(
        reverse("tables:private"),
        {
            "name": "Private practice",
            "max_players": 6,
            "buy_in": 100,
            "minimum_balance": 100,
            "small_blind": 5,
            "big_blind": 10,
            "bot_count": 4,
            "bot_difficulty": "hard",
        },
        format="json",
    )

    assert response.status_code == 201, response.data
    table = PokerTable.objects.get(pk=response.data["id"])
    assert table.is_public is False
    assert table.bot_count == 4
    assert table.bot_difficulty == "hard"
    assert TableSeat.objects.filter(table=table, user__is_bot=True).count() == 4
    assert not Event.objects.filter(
        user=registered_user, kind="game", source=str(table.pk)
    ).exists()


@pytest.mark.parametrize("bot_count", [2, 3])
def test_creation_rejects_bot_counts_that_leave_no_human_seat(registered_user, bot_count):
    client = APIClient()
    client.force_authenticate(registered_user)
    response = client.post(
        reverse("tables:create"),
        {
            "name": "No human seats",
            "max_players": 2,
            "buy_in": 100,
            "minimum_balance": 100,
            "small_blind": 5,
            "big_blind": 10,
            "bot_count": bot_count,
        },
        format="json",
    )
    assert response.status_code == 400
    assert "bot_count" in response.data
    assert not PokerTable.objects.exists()


def test_bot_identity_cannot_log_in_or_submit_game_actions(registered_user):
    table = create_table(registered_user)
    bot = TableSeat.objects.get(table=table, user__is_bot=True).user
    response = csrf_client().post(
        reverse("accounts:login"),
        {"username": bot.username, "password": "not-a-bot-password"},
        format="json",
    )
    assert response.status_code == 400
    assert response.data == {"non_field_errors": ["Invalid username or password."]}
    with pytest.raises(PermissionDenied):
        apply_game_action(table.pk, bot.pk, "fold")


def test_human_cannot_act_for_a_bot_or_submit_on_its_turn(registered_user):
    table = create_table(registered_user)
    join_table(table.pk, registered_user.pk)
    bot = TableSeat.objects.get(table=table, user__is_bot=True).user
    client = APIClient()
    client.force_authenticate(registered_user)
    url = reverse("tables:game-action", args=[table.pk])

    forged = client.post(url, {"action": "fold", "user_id": bot.pk}, format="json")
    out_of_turn = client.post(url, {"action": "fold"}, format="json")

    assert forged.status_code == 400
    assert out_of_turn.status_code == 409
    assert not PokerAction.objects.filter(
        hand__table=table, participant__user=bot, kind=PokerAction.Kind.FOLD
    ).exists()


def test_bot_only_table_waits_for_a_human(registered_user):
    table = create_table(registered_user, capacity=4, bots=2)
    assert not PokerHand.objects.filter(table=table, status=PokerHand.Status.ACTIVE).exists()
    assert not process_expired_table(table.pk)
    assert PokerAction.objects.filter(hand__table=table).count() == 0


def total_chips():
    wallet_chips = get_user_model().objects.filter(is_bot=False).aggregate(
        total=Sum("chip_balance", default=0),
    )["total"]
    table_chips = TableSeat.objects.aggregate(total=Sum("stack", default=0))["total"]
    pending_pots = PokerHand.objects.filter(status=PokerHand.Status.ACTIVE).aggregate(
        total=Sum("pot", default=0),
    )["total"]
    return BotChipPool.objects.get(pk=1).balance + wallet_chips + table_chips + pending_pots


def test_human_joining_bot_table_debits_wallet_once(registered_user):
    before = total_chips()
    table = create_table(registered_user, buy_in=500)
    for _ in range(2):
        joined = join_table(table.pk, registered_user.pk)
        assert joined["chip_balance"] == 500
        assert joined["seat"]["stack"] == 490
    assert total_chips() == before
    assert BotTableFunding.objects.get(table_id=table.pk).chips_funded == 500
    assert PokerHand.objects.filter(table=table, status=PokerHand.Status.ACTIVE).count() == 1


def test_bot_table_join_rejects_wallet_below_minimum(registered_user):
    table = create_table(registered_user, buy_in=500)
    table.minimum_balance = 750
    table.save(update_fields=["minimum_balance"])
    registered_user.chip_balance = 749
    registered_user.save(update_fields=["chip_balance"])
    before = total_chips()
    with pytest.raises(SeatingConflict, match="at least 750"):
        join_table(table.pk, registered_user.pk)
    assert not table.seats.filter(user=registered_user).exists()
    assert total_chips() == before


def test_mixed_table_reserves_each_human_buy_in(registered_user):
    other = get_user_model().objects.create_user(
        username="mixed-table-player", chip_balance=1000, disclaimer_accepted_at=timezone.now(),
    )
    before = total_chips()
    table = create_table(registered_user, buy_in=500, capacity=4)
    for user in (registered_user, other):
        assert join_table(table.pk, user.pk)["chip_balance"] == 500
    assert table.seats.filter(user__is_bot=False).count() == 2
    assert total_chips() == before


def expire_bot_turn(hand):
    PokerHand.objects.filter(pk=hand.pk).update(turn_deadline=timezone.now() - timedelta(seconds=1))


@pytest.mark.parametrize(("human_wins", "wager", "expected_stack"), [
    (True, 200, 700), (False, 200, 300), (False, 500, 0), (True, 500, 1000),
])
def test_bot_showdown_cash_out_and_chip_conservation(
    registered_user, monkeypatch, human_wins, wager, expected_stack,
):
    before = total_chips()
    table = create_table(registered_user, buy_in=500)
    seat_id = join_table(table.pk, registered_user.pk)["seat"]["id"]
    assert total_chips() == before
    hand = PokerHand.objects.get(table=table)
    bot = table.seats.get(user__is_bot=True)
    for participant in hand.participants.all():
        has_aces = (participant.user_id == registered_user.pk) == human_wins
        participant.hole_cards = ["As", "Ad"] if has_aces else ["Ks", "Kd"]
        participant.save(update_fields=["hole_cards"])
    hand.deck = ["2s", "2h", "3d", "7c", "8h", "4s", "6h", "9c"]
    hand.save(update_fields=["deck"])

    # For a partial win/loss, leave after showdown before the next blinds.
    if wager < table.buy_in:
        queued = leave_table(table.pk, registered_user.pk, after_hand=True, seat_id=seat_id)
        assert queued["leave_after_hand"]
        assert queued["chip_balance"] == 500

    plan = iter([("all_in", None) if wager == table.buy_in else ("raise", wager)] + [("check", None)] * 3)
    monkeypatch.setattr("tables.gameplay.choose_bot_action", lambda **_: next(plan))
    expire_bot_turn(hand)
    assert process_expired_table(table.pk)
    assert total_chips() == before
    apply_game_action(table.pk, registered_user.pk, "call")
    assert total_chips() == before

    if wager < table.buy_in:
        for _ in range(3):
            apply_game_action(table.pk, registered_user.pk, "check")
            expire_bot_turn(hand)
            assert process_expired_table(table.pk)
            assert total_chips() == before
        assert not table.seats.filter(user=registered_user).exists()
    else:
        assert not PokerHand.objects.filter(table=table, status=PokerHand.Status.ACTIVE).exists()
        assert table.seats.get(user=registered_user).stack == expected_stack
        create_bot_seats(table)
        bot.refresh_from_db()
        assert bot.stack == 2 * table.buy_in - expected_stack
        assert table.seats.get(user=registered_user).stack == expected_stack

    hand.refresh_from_db()
    assert hand.status == PokerHand.Status.COMPLETE
    for _ in range(2):
        receipt = leave_table(table.pk, registered_user.pk, seat_id=seat_id)
        assert receipt["cash_out"] == {"seat_id": seat_id, "chips": expected_stack, "is_practice": False}
        assert receipt["chip_balance"] == 500 + expected_stack
        assert total_chips() == before
    assert not Event.objects.filter(kind="hand", source=str(hand.pk)).exists()
    retired = sweep_inactive_tables(now=timezone.now() + timedelta(hours=1))
    assert retired.archived_ids == (table.pk,)
    funding = BotTableFunding.objects.get(table_id=table.pk)
    assert funding.chips_returned == 2 * table.buy_in - expected_stack
    assert total_chips() == before


def test_bot_cannot_bet_more_than_its_stack(registered_user, monkeypatch):
    table = create_table(registered_user)
    join_table(table.pk, registered_user.pk)
    hand = PokerHand.objects.get(table=table)
    bot = table.seats.get(user__is_bot=True)
    before = total_chips()
    monkeypatch.setattr("tables.gameplay.choose_bot_action", lambda **_: ("raise", 101))
    expire_bot_turn(hand)

    with pytest.raises(GameConflict):
        process_expired_table(table.pk)

    bot.refresh_from_db()
    assert bot.stack == 95
    assert not hand.actions.filter(kind=PokerAction.Kind.RAISE).exists()
    assert total_chips() == before


@pytest.mark.parametrize("endpoint", ["create", "private"])
def test_bot_reserve_limits_funding_and_failed_creation_rolls_back(registered_user, bot_chip_pool, endpoint):
    bot_chip_pool.balance = 499
    bot_chip_pool.save(update_fields=["balance"])
    client = APIClient()
    client.force_authenticate(registered_user)
    result = client.post(reverse(f"tables:{endpoint}"), {
        "max_players": 2, "buy_in": 500, "minimum_balance": 500,
        "small_blind": 5, "big_blind": 10, "bot_count": 1,
    }, format="json")
    assert result.status_code == 400
    assert "bot_count" in result.data
    assert not PokerTable.objects.exists()
    assert not BotTableFunding.objects.exists()
    assert not get_user_model().objects.filter(is_bot=True).exclude(username="kingrocha").exists()
    assert BotChipPool.objects.get(pk=1).balance == 499


def test_migration_preserves_an_inflight_legacy_hand_without_converting_its_chips(
    registered_user, monkeypatch, bot_chip_pool,
):
    bot_chip_pool.delete()
    table = create_table(registered_user, bots=0)
    idle = create_table(registered_user, bots=0)
    idle.bot_count = 1
    idle.save(update_fields=["bot_count"])
    bot = get_user_model().objects.create_user(username="old-practice-bot", is_bot=True, is_active=False)
    TableSeat.objects.create(table=table, user=bot, buy_in=100, stack=100)
    human = TableSeat.objects.create(table=table, user=registered_user, buy_in=100, stack=100)
    table.player_count = 2
    table.save(update_fields=["player_count"])
    with transaction.atomic():
        hand = start_hand_if_ready(table)

    migration = import_module("tables.migrations.0009_wallet_funded_bot_tables")
    migration.seed_reserve_and_mark_legacy_tables(apps, SimpleNamespace(connection=connection))
    table.refresh_from_db()
    idle.refresh_from_db()
    assert table.legacy_practice and table.status == PokerTable.Status.PLAYING
    assert idle.legacy_practice and idle.status == PokerTable.Status.CLOSED
    assert BotChipPool.objects.get(pk=1).balance == 1_000_000
    assert APIClient().get(reverse("tables:create")).data["count"] == 0
    monkeypatch.setattr("tables.gameplay.choose_bot_action", lambda **_: ("fold", None))
    expire_bot_turn(hand)
    assert process_expired_table(table.pk)
    assert not PokerHand.objects.filter(table=table, status=PokerHand.Status.ACTIVE).exists()
    cash_out = leave_table(table.pk, registered_user.pk, seat_id=human.pk)
    assert cash_out["cash_out"] == {"seat_id": human.pk, "chips": 0, "is_practice": True}
    assert cash_out["chip_balance"] == 1000
    with pytest.raises(SeatingConflict, match="closed"):
        join_table(table.pk, registered_user.pk)


def test_bot_deadline_varies_per_turn_and_is_persisted(settings, registered_user):
    settings.POKER_BOT_TURN_DELAY_SECONDS = 1.8
    table = create_table(registered_user)
    join_table(table.pk, registered_user.pk)
    hand = PokerHand.objects.get(table=table)
    bot = hand.participants.get(user__is_bot=True)
    now = timezone.now()
    with patch("tables.gameplay.random.uniform", side_effect=[1.0, 1.5]) as sample:
        for delay in (1.8, 2.7):
            _set_turn(hand, bot, now)
            hand.refresh_from_db()
            assert hand.turn_deadline == now + timedelta(seconds=delay)
    assert all(call.args == (1, 1.5) for call in sample.call_args_list)


def test_rebuy_at_bot_table_restarts_play_and_debits_wallet_once(registered_user):
    table = create_table(registered_user)
    seat = TableSeat.objects.create(user=registered_user, table=table, buy_in=100, stack=0)
    table.player_count += 1
    table.save(update_fields=["player_count"])
    assert get_game_state(table.pk, registered_user.pk)["viewer_seat"]["rebuy"] == {
        "buy_in": 100, "last_hand_number": None,
    }

    response = rebuy_table_seat(table.pk, registered_user.pk, seat_id=seat.pk, last_hand_number=None)

    assert response["chip_balance"] == 900
    assert response["seat"]["id"] == seat.pk
    assert 0 < response["seat"]["stack"] < table.buy_in
    assert PokerHand.objects.filter(table=table, status=PokerHand.Status.ACTIVE).exists()
    with pytest.raises(SeatingConflict):
        rebuy_table_seat(table.pk, registered_user.pk, seat_id=seat.pk, last_hand_number=None)
    registered_user.refresh_from_db()
    assert registered_user.chip_balance == 900


def test_worker_applies_a_bot_move_once_and_broadcasts(registered_user):
    table = create_table(registered_user)
    join_table(table.pk, registered_user.pk)
    before = timezone.now() - timedelta(minutes=6)
    PokerTable.objects.filter(pk=table.pk).update(last_activity_at=before)
    state = get_game_state(table.pk, registered_user.pk)
    bot_state = next(player for player in state["game"]["players"] if player["is_bot"])
    assert bot_state["username"].startswith("Bot ")
    assert bot_state["hole_cards"] is None
    assert state["game"]["viewer"]["hole_cards"]
    hand = PokerHand.objects.get(table=table, status=PokerHand.Status.ACTIVE)
    bot = TableSeat.objects.get(table=table, user__is_bot=True).user
    assert hand.turn_user_id == bot.pk
    PokerHand.objects.filter(pk=hand.pk).update(
        turn_deadline=timezone.now() - timedelta(seconds=1)
    )

    with patch("tables.gameplay.queue_game_update") as notify:
        assert process_expired_table(table.pk)
        notify.assert_called_once_with(table.pk)
        assert not process_expired_table(table.pk)

    actions = PokerAction.objects.filter(
        hand=hand,
        participant__user=bot,
        kind__in=(
            PokerAction.Kind.FOLD,
            PokerAction.Kind.CHECK,
            PokerAction.Kind.CALL,
            PokerAction.Kind.BET,
            PokerAction.Kind.RAISE,
            PokerAction.Kind.ALL_IN,
        ),
    )
    assert actions.count() == 1
    assert not TableSeat.objects.get(user=bot).is_sitting_out
    table.refresh_from_db()
    assert table.last_activity_at == before


def test_bot_hands_skip_human_and_bot_progression_rewards(registered_user):
    table = create_table(registered_user)
    join_table(table.pk, registered_user.pk)
    bot = TableSeat.objects.get(table=table, user__is_bot=True).user

    assert not Event.objects.filter(user=registered_user, kind="game").exists()
    assert not Event.objects.filter(user=registered_user, kind="hand").exists()
    assert not Event.objects.filter(user=bot).exists()


def test_a_complete_showdown_starts_the_next_funded_hand(registered_user, monkeypatch):
    table = create_table(registered_user)
    join_table(table.pk, registered_user.pk)
    hand = PokerHand.objects.get(table=table, status=PokerHand.Status.ACTIVE)
    first_hand_id = hand.pk

    def passive_action(**state):
        return ("call", None) if state["legal_actions"]["call"] else ("check", None)

    monkeypatch.setattr("tables.gameplay.choose_bot_action", passive_action)
    for _ in range(40):
        hand.refresh_from_db()
        if hand.status == PokerHand.Status.COMPLETE:
            break
        if get_user_model().objects.get(pk=hand.turn_user_id).is_bot:
            PokerHand.objects.filter(pk=hand.pk).update(
                turn_deadline=timezone.now() - timedelta(seconds=1)
            )
            assert process_expired_table(table.pk)
        else:
            state = get_game_state(table.pk, registered_user.pk)
            legal = state["game"]["viewer"]["legal_actions"]
            action = "call" if legal["call"] else "check"
            apply_game_action(table.pk, registered_user.pk, action)
    hand.refresh_from_db()

    assert hand.status == PokerHand.Status.COMPLETE
    assert hand.street == PokerHand.Street.COMPLETE
    assert len(hand.board) == 5
    assert PokerHand.objects.filter(
        table=table, status=PokerHand.Status.ACTIVE
    ).exclude(pk=first_hand_id).exists()
    assert HandParticipant.objects.filter(hand=hand, user=registered_user).exists()
    assert HandParticipant.objects.filter(hand=hand, user__is_bot=True).exists()
    assert sum(player.won_amount for player in hand.participants.all()) == hand.pot
    assert not Event.objects.filter(kind="hand", source=str(hand.pk)).exists()
    registered_user.refresh_from_db()
    assert registered_user.chip_balance == 900


@pytest.mark.django_db(transaction=True)
def test_simultaneous_workers_cannot_duplicate_a_bot_action(registered_user):
    assert connection.vendor == "postgresql"
    table = create_table(registered_user)
    join_table(table.pk, registered_user.pk)
    hand = PokerHand.objects.get(table=table, status=PokerHand.Status.ACTIVE)
    bot = TableSeat.objects.get(table=table, user__is_bot=True).user
    PokerHand.objects.filter(pk=hand.pk).update(
        turn_deadline=timezone.now() - timedelta(seconds=1)
    )
    barrier = Barrier(2)

    def work():
        close_old_connections()
        try:
            barrier.wait(timeout=10)
            return process_expired_table(table.pk)
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=2) as pool:
        processed = [future.result(timeout=20) for future in [pool.submit(work), pool.submit(work)]]

    assert sum(processed) == 1
    assert PokerAction.objects.filter(
        hand=hand,
        participant__user=bot,
        kind__in=(
            PokerAction.Kind.FOLD,
            PokerAction.Kind.CHECK,
            PokerAction.Kind.CALL,
            PokerAction.Kind.BET,
            PokerAction.Kind.RAISE,
            PokerAction.Kind.ALL_IN,
        ),
    ).count() == 1


def test_bot_expired_turn_is_not_treated_as_human_timeout(registered_user):
    table = create_table(registered_user)
    join_table(table.pk, registered_user.pk)
    hand = PokerHand.objects.get(table=table, status=PokerHand.Status.ACTIVE)
    bot = TableSeat.objects.get(table=table, user__is_bot=True).user
    PokerHand.objects.filter(pk=hand.pk).update(
        turn_deadline=timezone.now() - timedelta(seconds=1)
    )

    assert process_expired_table(table.pk)

    assert not PokerAction.objects.filter(
        hand=hand,
        participant__user=bot,
        kind__in=(PokerAction.Kind.TIMEOUT_CHECK, PokerAction.Kind.TIMEOUT_FOLD),
    ).exists()
