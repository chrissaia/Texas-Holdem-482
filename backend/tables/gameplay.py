"""Authoritative no-limit Texas Hold'em hand and betting operations."""

from collections import defaultdict
from datetime import timedelta
import random

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Q, Sum
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from profiles.cosmetics import avatar_url
from .access import require_table_access
from .bot_players import display_name
from .bot_strategy import choose_bot_action
from .models import HandParticipant, PokerAction, PokerHand, PokerTable, TableSeat
from .poker import CATEGORY_CODES, best_hand, hand_description, new_deck
from .live_updates import queue_game_update
from .seating import latest_cash_out, pending_cash_outs, settle_pending_cash_outs

TURN_SECONDS = 30
ACTION_FEED_PAGE_SIZE = 200


class GameConflict(Exception):
    """Signal a legal game-state conflict without changing chips or cards."""


def _lock_roster(table):
    user_ids = list(
        TableSeat.objects.filter(table=table).order_by("user_id").values_list("user_id", flat=True)
    )
    locked_users = list(
        get_user_model().objects.select_for_update().filter(pk__in=user_ids).order_by("pk")
    )
    seats = list(
        TableSeat.objects.select_for_update(of=("self",)).filter(table=table).order_by("pk")
    )
    return locked_users, seats


def _lock_table_and_seats(table_id, user_id):
    table = get_object_or_404(PokerTable.objects.select_for_update(), pk=table_id)
    locked_users, locked_seats = _lock_roster(table)
    user = next((candidate for candidate in locked_users if candidate.pk == user_id), None)
    if user is None or not user.is_active or user.is_bot or getattr(user, "is_guest", False):
        raise PermissionDenied("Sign in with an active registered account to play.")
    require_table_access(table, user)
    viewer_seat = next((seat for seat in locked_seats if seat.user_id == user_id), None)
    if viewer_seat is None:
        raise PermissionDenied("Join this table before opening the game.")
    return table, user, locked_seats


def _next_hand_number(table):
    latest = PokerHand.objects.filter(table=table).order_by("-hand_number").first()
    return latest.hand_number + 1 if latest else 1


def _next_dealer(seats, previous):
    if not previous:
        return seats[0]
    previous_seat_id = previous.dealer_seat_key
    if previous_seat_id is None:
        previous_seat_id = (
            TableSeat.objects.filter(table=previous.table, user_id=previous.dealer_user_id)
            .values_list("pk", flat=True)
            .first()
        )
    return next((seat for seat in seats if seat.pk > (previous_seat_id or 0)), seats[0])


def _record_action(hand, participant, kind, amount=0):
    return PokerAction.objects.create(
        hand=hand,
        participant=participant,
        street=hand.street,
        kind=kind,
        amount=amount,
    )


def _contribute(hand, participant, amount, kind):
    if amount <= 0 or participant.seat is None or amount > participant.seat.stack:
        raise GameConflict("That chip amount is not available.")
    participant.seat.stack -= amount
    participant.seat.save(update_fields=["stack"])
    participant.round_contribution += amount
    participant.total_contribution += amount
    participant.save(update_fields=["round_contribution", "total_contribution"])
    hand.pot += amount
    hand.save(update_fields=["pot"])
    _record_action(hand, participant, kind, amount)


def start_hand_if_ready(table):
    """Start a hand immediately when a waiting table has two funded seats."""
    if table.status == PokerTable.Status.CLOSED or table.legacy_practice:
        return None
    if PokerHand.objects.filter(table=table, status=PokerHand.Status.ACTIVE).exists():
        return None
    available_seats = TableSeat.objects.filter(table=table, is_sitting_out=False).exclude(
        pk__in=pending_cash_outs(table).values("seat_id")
    )
    has_human = available_seats.filter(
        stack__gt=0, user__is_active=True, user__is_bot=False,
    ).exists()
    if not has_human:
        table.status = PokerTable.Status.WAITING
        table.save(update_fields=["status"])
        return None
    eligible = list(
        available_seats.filter(stack__gt=0).filter(Q(user__is_active=True) | Q(user__is_bot=True))
        .select_related("user")
        .order_by("pk")
    )
    if len(eligible) < 2:
        table.status = PokerTable.Status.WAITING
        table.save(update_fields=["status"])
        return None

    previous = PokerHand.objects.filter(table=table).order_by("-hand_number").first()
    dealer = _next_dealer(eligible, previous)
    dealer_index = eligible.index(dealer)
    ordered_seats = eligible[dealer_index:] + eligible[:dealer_index]
    deck = new_deck()
    hand = PokerHand.objects.create(
        table=table,
        hand_number=_next_hand_number(table),
        status=PokerHand.Status.ACTIVE,
        street=PokerHand.Street.PREFLOP,
        deck=deck,
        min_raise=table.big_blind,
        dealer_user=dealer.user,
        dealer_seat_key=dealer.pk,
    )
    participants = []
    for position, seat in enumerate(ordered_seats):
        participant = HandParticipant.objects.create(
            hand=hand,
            seat=seat,
            user=seat.user,
            position=position,
            hole_cards=[deck.pop(), deck.pop()],
            starting_stack=seat.stack,
        )
        participants.append(participant)
    hand.deck = deck
    hand.save(update_fields=["deck"])

    count = len(participants)
    small_blind = participants[0] if count == 2 else participants[1]
    big_blind = participants[1] if count == 2 else participants[2]
    _contribute(
        hand, small_blind, min(table.small_blind, small_blind.seat.stack),
        PokerAction.Kind.SMALL_BLIND,
    )
    _contribute(
        hand, big_blind, min(table.big_blind, big_blind.seat.stack),
        PokerAction.Kind.BIG_BLIND,
    )
    for participant in participants:
        if participant.seat.stack == 0:
            participant.all_in = True
            participant.preflop_all_in = True
            participant.save(update_fields=["all_in", "preflop_all_in"])
    hand.current_bet = max(p.round_contribution for p in participants)
    hand.save(update_fields=["current_bet"])
    table.status = PokerTable.Status.PLAYING
    table.save(update_fields=["status"])
    _progress(hand, table, timezone.now(), after_position=big_blind.position)
    return hand


def _participants(hand, lock=False):
    query = HandParticipant.objects.filter(hand=hand).select_related("seat", "user").order_by("position")
    if lock:
        query = query.select_for_update(of=("self",))
    return list(query)


def _needs_action(player, current_bet):
    return (
        not player.folded
        and not player.all_in
        and player.seat is not None
        and (not player.has_acted or player.round_contribution < current_bet)
    )


def _next_actor(players, current_bet, after_position, street):
    count = len(players)
    if after_position is None:
        start = 0 if count == 2 else 3
    else:
        start = (after_position + 1) % count
    for offset in range(count):
        position = (start + offset) % count
        candidate = players[position]
        if _needs_action(candidate, current_bet):
            return candidate
    return None


def _set_turn(hand, player, now):
    hand.turn_user = player.user if player else None
    hand.turn_started_at = now if player else None
    hand.turn_deadline = None
    if player:
        if player.seat.is_sitting_out:
            hand.turn_deadline = now
        elif player.user.is_bot:
            delay = max(0.1, settings.POKER_BOT_TURN_DELAY_SECONDS) * random.uniform(1, 1.5)
            hand.turn_deadline = now + timedelta(seconds=delay)
        else:
            hand.turn_deadline = now + timedelta(seconds=TURN_SECONDS)
    hand.save(update_fields=["turn_user", "turn_started_at", "turn_deadline"])


def _deal_next_street(hand, players):
    if hand.street == PokerHand.Street.PREFLOP:
        cards_to_deal = 3
        next_street = PokerHand.Street.FLOP
    elif hand.street == PokerHand.Street.FLOP:
        cards_to_deal = 1
        next_street = PokerHand.Street.TURN
    elif hand.street == PokerHand.Street.TURN:
        cards_to_deal = 1
        next_street = PokerHand.Street.RIVER
    else:
        return False
    deck = list(hand.deck)
    hand.burned_cards = [*hand.burned_cards, deck[0]]
    hand.board = [*hand.board, *deck[1:cards_to_deal + 1]]
    hand.deck = deck[cards_to_deal + 1:]
    hand.street = next_street
    hand.current_bet = 0
    hand.min_raise = hand.table.big_blind
    for player in players:
        player.round_contribution = 0
        player.has_acted = False
        player.save(update_fields=["round_contribution", "has_acted"])
    hand.save(update_fields=[
        "board", "deck", "burned_cards", "street", "current_bet", "min_raise",
    ])
    return True


def _clockwise_winners(winners, player_count):
    return sorted(winners, key=lambda player: player.position or player_count)


def _pay_pots(hand, players, ranks):
    levels = sorted({player.total_contribution for player in players if player.total_contribution})
    previous_level = 0
    split_winner_ids = set()
    for level in levels:
        contributors = [player for player in players if player.total_contribution >= level]
        amount = (level - previous_level) * len(contributors)
        eligible = [player for player in contributors if not player.folded]
        if not eligible:
            active = [player for player in players if not player.folded and player.total_contribution < level]
            max_active_contribution = max(player.total_contribution for player in active)
            eligible = [player for player in active if player.total_contribution == max_active_contribution]
        best_rank = max(ranks[player.pk] for player in eligible)
        winners = [player for player in eligible if ranks[player.pk] == best_rank]
        if len(winners) > 1:
            split_winner_ids.update(player.pk for player in winners)
        share, remainder = divmod(amount, len(winners))
        ordered = _clockwise_winners(winners, len(players))
        for index, winner in enumerate(ordered):
            payout = share + (1 if index < remainder else 0)
            winner.won_amount += payout
            winner.is_winner = True
        previous_level = level
    return split_winner_ids


def _finish_hand(hand, table, players, now, showdown):
    from progression.services import record_event

    if showdown:
        ranks = {}
        for player in players:
            if not player.folded:
                ranks[player.pk], name = best_hand([*player.hole_cards, *hand.board])
                player.hand_category = name
        split_winner_ids = _pay_pots(hand, players, ranks)
    else:
        winners = [player for player in players if not player.folded]
        if len(winners) != 1:
            raise GameConflict("The hand cannot be settled without a remaining player.")
        winner = winners[0]
        winner.is_winner = True
        winner.won_amount = hand.pot
        split_winner_ids = set()

    for player in players:
        if player.is_winner:
            player.seat.stack += player.won_amount
            player.seat.save(update_fields=["stack"])
        player.save(update_fields=["is_winner", "won_amount", "hand_category"])

    hand.status = PokerHand.Status.COMPLETE
    hand.street = PokerHand.Street.COMPLETE
    hand.turn_user = None
    hand.turn_started_at = None
    hand.turn_deadline = None
    hand.completed_at = now
    hand.save(update_fields=[
        "status", "street", "turn_user", "turn_started_at", "turn_deadline", "completed_at",
    ])
    table.status = PokerTable.Status.WAITING
    table.save(update_fields=["status"])

    starting_stacks = [player.starting_stack for player in players]
    has_bots = table.bot_count > 0 or any(player.user.is_bot for player in players)
    for player in players:
        facts = {
            "hole_cards": player.hole_cards,
            "preflop_all_in": player.preflop_all_in,
            "starting_stack": player.starting_stack,
            "starting_stacks": starting_stacks,
        }
        player_outcome = (
            "split" if player.pk in split_winner_ids
            else "win" if player.is_winner
            else "loss"
        )
        if showdown and not player.folded:
            facts["showdown"] = True
            facts["category"] = CATEGORY_CODES[player.hand_category]
        if not has_bots:
            record_event(player.user_id, "hand", str(hand.pk), outcome=player_outcome, facts=facts)
    settle_pending_cash_outs(table)


def _runout_and_showdown(hand, table, players, now):
    while len(hand.board) < 5:
        if not _deal_next_street(hand, players):
            break
    _finish_hand(hand, table, players, now, showdown=True)


def _progress(hand, table, now, after_position=None):
    players = _participants(hand, lock=True)
    remaining = [player for player in players if not player.folded]
    if len(remaining) == 1:
        _finish_hand(hand, table, players, now, showdown=False)
        return
    can_act = [player for player in remaining if not player.all_in]
    if not can_act or (
        len(can_act) == 1 and can_act[0].round_contribution >= hand.current_bet
    ):
        _runout_and_showdown(hand, table, players, now)
        return

    while hand.status == PokerHand.Status.ACTIVE:
        actor = _next_actor(players, hand.current_bet, after_position, hand.street)
        if actor is not None:
            _set_turn(hand, actor, now)
            return
        if hand.street == PokerHand.Street.RIVER:
            _finish_hand(hand, table, players, now, showdown=True)
            return
        if not _deal_next_street(hand, players):
            raise GameConflict("The betting round could not advance.")
        if not any(not player.folded and not player.all_in for player in players):
            _runout_and_showdown(hand, table, players, now)
            return
        after_position = 0


def _apply_action(hand, table, actor, kind, now, raise_to=None, timed_out=False):
    to_call = max(0, hand.current_bet - actor.round_contribution)
    if kind == "fold":
        actor.folded = True
        actor.has_acted = True
        actor.save(update_fields=["folded", "has_acted"])
        _record_action(hand, actor, PokerAction.Kind.TIMEOUT_FOLD if timed_out else PokerAction.Kind.FOLD)
    elif kind == "check":
        if to_call:
            raise GameConflict("You cannot check while facing a bet.")
        actor.has_acted = True
        actor.save(update_fields=["has_acted"])
        _record_action(hand, actor, PokerAction.Kind.TIMEOUT_CHECK if timed_out else PokerAction.Kind.CHECK)
    elif kind == "call":
        if not to_call:
            raise GameConflict("There is no bet to call.")
        paid = min(to_call, actor.seat.stack)
        _contribute(hand, actor, paid, PokerAction.Kind.CALL)
        actor.refresh_from_db()
        actor.has_acted = True
        actor.all_in = actor.seat.stack == 0
        if actor.all_in and hand.street == PokerHand.Street.PREFLOP:
            actor.preflop_all_in = True
        actor.save(update_fields=["has_acted", "all_in", "preflop_all_in"])
    elif kind == "raise":
        if type(raise_to) is not int:
            raise GameConflict("Choose a whole-chip raise amount.")
        if actor.has_acted:
            raise GameConflict("Betting was not reopened for you; call or fold.")
        max_raise_to = actor.round_contribution + actor.seat.stack
        min_raise_to = hand.current_bet + hand.min_raise
        if raise_to <= hand.current_bet or raise_to > max_raise_to:
            raise GameConflict("The raise must be above the current bet and within your stack.")
        if raise_to < min_raise_to:
            raise GameConflict("A raise must meet the minimum raise or use All In.")
        increment = raise_to - hand.current_bet
        paid = raise_to - actor.round_contribution
        _contribute(
            hand,
            actor,
            paid,
            PokerAction.Kind.BET if hand.current_bet == 0 else PokerAction.Kind.RAISE,
        )
        for player in _participants(hand, lock=True):
            if not player.folded and not player.all_in:
                player.has_acted = False
                player.save(update_fields=["has_acted"])
        actor.refresh_from_db()
        actor.has_acted = True
        actor.all_in = actor.seat.stack == 0
        if actor.all_in and hand.street == PokerHand.Street.PREFLOP:
            actor.preflop_all_in = True
        actor.save(update_fields=["has_acted", "all_in", "preflop_all_in"])
        hand.current_bet = raise_to
        hand.min_raise = increment
        hand.save(update_fields=["current_bet", "min_raise"])
    elif kind == "all_in":
        amount = actor.seat.stack
        if amount <= 0:
            raise GameConflict("You have no chips left to bet.")
        target = actor.round_contribution + amount
        raises = target > hand.current_bet
        if raises and actor.has_acted:
            raise GameConflict("Betting was not reopened for you; call or fold.")
        full_raise = raises and target - hand.current_bet >= hand.min_raise
        _contribute(hand, actor, amount, PokerAction.Kind.ALL_IN)
        actor.refresh_from_db()
        actor.all_in = True
        actor.has_acted = True
        actor.preflop_all_in = actor.preflop_all_in or hand.street == PokerHand.Street.PREFLOP
        actor.save(update_fields=["all_in", "has_acted", "preflop_all_in"])
        if full_raise:
            hand.min_raise = target - hand.current_bet
            for player in _participants(hand, lock=True):
                if not player.folded and not player.all_in and player.pk != actor.pk:
                    player.has_acted = False
                    player.save(update_fields=["has_acted"])
        hand.current_bet = max(hand.current_bet, target)
        hand.save(update_fields=["current_bet", "min_raise"])
    else:
        raise GameConflict("Choose fold, check, call, raise, or all-in.")

    _progress(hand, table, now, after_position=actor.position)
    if hand.status == PokerHand.Status.COMPLETE:
        start_hand_if_ready(table)


def _latest_completed(table, exclude=None):
    query = PokerHand.objects.filter(table=table, status=PokerHand.Status.COMPLETE)
    if exclude is not None:
        query = query.exclude(pk=exclude.pk)
    return query.order_by("-hand_number").first()


def _summary(hand):
    if hand is None:
        return None
    players = hand.participants.select_related("user").order_by("position")
    return {
        "number": hand.hand_number,
        "pot": hand.pot,
        "winners": [
            {
                "user_id": player.user_id,
                "username": display_name(player.user),
                "amount": player.won_amount,
                "hand": player.hand_category or None,
            }
            for player in players if player.is_winner
        ],
        # A category is recorded only for live players ranked at showdown.
        "showdown": [
            {
                "user_id": player.user_id,
                "username": display_name(player.user),
                "hole_cards": player.hole_cards,
            }
            for player in players if not player.folded and player.hand_category
        ],
        "board": hand.board,
    }


def _action_feed(table, current, last, after_action_id):
    """Project committed actions in table order, including across redeals."""
    actions = PokerAction.objects.filter(hand__table=table)
    ordered = actions.select_related("hand", "participant__user").order_by("pk")
    totals = defaultdict(int)
    has_more = False
    if after_action_id is None:
        rows = list(ordered.filter(hand_id__in=[hand.pk for hand in (last, current) if hand]))
    else:
        rows = list(ordered.filter(pk__gt=after_action_id)[:ACTION_FEED_PAGE_SIZE + 1])
        has_more = len(rows) > ACTION_FEED_PAGE_SIZE
        rows = rows[:ACTION_FEED_PAGE_SIZE]
        # Seed each street's total when a catch-up page starts part way through it.
        prior = actions.filter(
            hand_id__in={action.hand_id for action in rows}, pk__lte=after_action_id,
        ).values("participant_id", "street").annotate(chips=Sum("amount")).order_by()
        for row in prior:
            totals[row["participant_id"], row["street"]] = row["chips"]

    events = []
    for action in rows:
        key = (action.participant_id, action.street)
        totals[key] += action.amount
        user = action.participant.user
        events.append({
            "id": action.pk,
            "hand_number": action.hand.hand_number,
            "user_id": user.pk,
            "username": display_name(user),
            "is_bot": user.is_bot,
            "kind": action.kind,
            "amount": action.amount,
            "street": action.street,
            "bet_to": totals[key] if action.kind in (PokerAction.Kind.BET, PokerAction.Kind.RAISE) else None,
        })
    return {
        "events": events,
        "cursor": rows[-1].pk if rows else (after_action_id or 0),
        "has_more": has_more,
    }


def _legal_actions(current, participant, seat):
    if participant is None:
        return {
            "fold": False, "check": False, "call": False, "raise": False,
            "all_in": False, "amount_to_call": 0, "min_raise_to": current.current_bet + current.min_raise,
            "max_raise_to": 0,
        }
    amount_to_call = max(0, current.current_bet - participant.round_contribution)
    can_act = (
        current.turn_user_id == participant.user_id
        and not participant.folded
        and not participant.all_in
        and not seat.is_sitting_out
    )
    max_raise_to = participant.round_contribution + seat.stack
    min_raise_to = current.current_bet + current.min_raise
    return {
        "fold": can_act,
        "check": can_act and amount_to_call == 0,
        "call": can_act and amount_to_call > 0,
        "raise": can_act and not participant.has_acted and max_raise_to >= min_raise_to,
        "all_in": can_act and seat.stack > 0 and (
            max_raise_to <= current.current_bet or not participant.has_acted
        ),
        "amount_to_call": amount_to_call,
        "min_raise_to": min_raise_to,
        "max_raise_to": max_raise_to,
    }


def _game_payload(table, viewer_id, *, include_cash_out=False,
                  include_action_feed=False, after_action_id=None):
    current = PokerHand.objects.filter(table=table, status=PokerHand.Status.ACTIVE).first()
    last = _latest_completed(table, exclude=current)
    seats = list(TableSeat.objects.filter(table=table).select_related("user").order_by("pk"))
    seated_by_id = {seat.pk: seat for seat in seats}
    viewer = next((seat for seat in seats if seat.user_id == viewer_id), None)
    if viewer is None:
        if include_cash_out:
            completed = latest_cash_out(table, viewer_id)
            if completed is not None:
                completed["last_hand"] = _summary(last)
                return completed
        raise PermissionDenied("Join this table before opening the game.")

    game = None
    me = None
    if current:
        participants = list(current.participants.select_related("user", "seat").order_by("position"))
        me = next((player for player in participants if player.user_id == viewer_id), None)
        legal = _legal_actions(current, me, viewer)
        players = []
        for player in participants:
            seat = seated_by_id.get(player.seat_id)
            cards = player.hole_cards if player.user_id == viewer_id else None
            players.append({
                "user_id": player.user_id,
                "username": display_name(player.user),
                "avatar_url": avatar_url(player.user),
                "is_bot": player.user.is_bot,
                "stack": seat.stack if seat else 0,
                "round_bet": player.round_contribution,
                "folded": player.folded,
                "all_in": player.all_in,
                "is_dealer": player.position == 0,
                "is_turn": current.turn_user_id == player.user_id,
                "hole_cards": cards,
                "hand": None,
                "waiting": False,
            })
        participating_seats = {player.seat_id for player in participants if player.seat_id}
        waiting_players = [
            {
                "user_id": seat.user_id,
                "username": display_name(seat.user),
                "is_bot": seat.user.is_bot,
                "stack": seat.stack,
                "waiting": True,
            }
            for seat in seats
            if seat.pk not in participating_seats
        ]
        game = {
            "id": current.pk,
            "number": current.hand_number,
            "street": current.street,
            "board": current.board,
            "pot": current.pot,
            "current_bet": current.current_bet,
            "min_raise": current.min_raise,
            "dealer_user_id": current.dealer_user_id,
            "turn_user_id": current.turn_user_id,
            "turn_started_at": current.turn_started_at,
            "turn_deadline": current.turn_deadline,
            "players": players,
            "waiting_players": waiting_players,
            "viewer": {
                "user_id": viewer_id,
                "hole_cards": me.hole_cards if me else None,
                "hand": hand_description([*me.hole_cards, *current.board]) if me and len(current.board) >= 3 else None,
                "legal_actions": legal,
            },
            "actions": [
                {
                    "username": display_name(action.participant.user),
                    "kind": action.get_kind_display(),
                    "amount": action.amount,
                    "street": action.street,
                }
                for action in current.actions.select_related("participant__user").order_by("pk")
            ],
        }
    leaving = pending_cash_outs(table).filter(pk=viewer.pk).exists()
    rebuy = None
    if (
        viewer.stack == 0 and me is None and not leaving
        and table.status != PokerTable.Status.CLOSED and not table.legacy_practice
    ):
        rebuy = {
            "buy_in": table.buy_in,
            "last_hand_number": last.hand_number if last else None,
        }
    state = {
        "viewer_id": viewer_id,
        "viewer_seat": {
            "id": viewer.pk,
            "stack": viewer.stack,
            "can_leave": me is None or me.folded,
            "leave_after_hand": leaving,
            "rebuy": rebuy,
        },
        "table": {
            "id": table.pk,
            "name": table.name,
            "is_public": table.is_public,
            "status": table.status,
            "bot_count": table.bot_count,
            "buy_in": table.buy_in,
            "legacy_practice": table.legacy_practice,
            "bot_difficulty": table.bot_difficulty,
            "max_players": table.max_players,
            "player_count": table.player_count,
            "small_blind": table.small_blind,
            "big_blind": table.big_blind,
        },
        "game": game,
        "last_hand": _summary(last),
        "seated_players": [
            {"user_id": seat.user_id, "username": display_name(seat.user),
             "avatar_url": avatar_url(seat.user),
             "is_bot": seat.user.is_bot, "stack": seat.stack,
             "is_sitting_out": seat.is_sitting_out}
            for seat in seats
        ],
        "csrf_token": "",
    }
    if include_action_feed:
        state["action_feed"] = _action_feed(table, current, last, after_action_id)
    return state


def get_game_state(table_id, viewer_id, *, include_cash_out=False,
                   include_action_feed=False, after_action_id=None):
    """Return only the requesting seated player's private game view."""
    table = get_object_or_404(PokerTable.objects.select_related("host"), pk=table_id)
    user = get_user_model().objects.filter(pk=viewer_id, is_active=True).first()
    if user is None or user.is_bot or getattr(user, "is_guest", False):
        raise PermissionDenied("Sign in with an active registered account to play.")
    try:
        require_table_access(table, user)
    except Http404:
        # A revoked private invitation must not expose the game. A former player
        # can still recover their own receipt after the seat has been released.
        if include_cash_out and not TableSeat.objects.filter(table=table, user=user).exists():
            completed = latest_cash_out(table, viewer_id)
            if completed is not None:
                return completed
        raise
    return _game_payload(
        table, viewer_id, include_cash_out=include_cash_out,
        include_action_feed=include_action_feed, after_action_id=after_action_id,
    )


@transaction.atomic
def apply_game_action(table_id, user_id, action, raise_to=None, expected_turn=None):
    """Validate and apply one action for the server-designated player."""
    table, user, _ = _lock_table_and_seats(table_id, user_id)
    hand = PokerHand.objects.select_for_update().filter(
        table=table, status=PokerHand.Status.ACTIVE
    ).first()
    if hand is None:
        raise GameConflict("There is no active hand. Wait for another player to join.")
    if expected_turn is not None and (hand.pk, hand.turn_started_at) != expected_turn:
        raise GameConflict("That turn has changed. Refresh the table before acting.")
    players = _participants(hand, lock=True)
    actor = next((player for player in players if player.user_id == user_id), None)
    if actor is None or hand.turn_user_id != user_id:
        raise GameConflict("It is not your turn. Refresh the table to see the latest game state.")
    now = timezone.now()
    if hand.turn_deadline and now >= hand.turn_deadline:
        _apply_expired_turn(hand, table, actor, now)
        return _game_payload(table, user_id, include_cash_out=True), "Your turn expired; the automatic action was applied."
    if actor.seat.is_sitting_out:
        raise GameConflict("Resume play before taking an action.")
    # Invalid actions roll back this update with the rest of the transaction.
    table.last_activity_at = now
    table.save(update_fields=["last_activity_at"])
    _apply_action(hand, table, actor, action, now, raise_to=raise_to)
    queue_game_update(table.pk)
    return _game_payload(table, user_id, include_cash_out=True), None


@transaction.atomic
def advance_game_timeout(table_id, user_id):
    """Apply the server-selected check-or-fold after the turn deadline."""
    table, user, _ = _lock_table_and_seats(table_id, user_id)
    _advance_expired_turn(table)
    return _game_payload(table, user.pk, include_cash_out=True)


def _apply_expired_turn(hand, table, actor, now):
    actor.seat.is_sitting_out = True
    actor.seat.save(update_fields=["is_sitting_out"])
    kind = "check" if actor.round_contribution == hand.current_bet else "fold"
    _apply_action(hand, table, actor, kind, now, timed_out=True)
    queue_game_update(table.pk)


def _advance_expired_turn(table, user_id=None):
    now = timezone.now()
    hand = PokerHand.objects.select_for_update().filter(
        table=table, status=PokerHand.Status.ACTIVE, turn_deadline__lte=now,
        turn_user__isnull=False,
    ).first()
    if not hand or (user_id is not None and hand.turn_user_id != user_id):
        return False
    actor = next(
        (player for player in _participants(hand, lock=True) if player.user_id == hand.turn_user_id),
        None,
    )
    if actor is None or actor.seat_id is None:
        raise GameConflict("The current turn has no funded seat.")
    if actor.user.is_bot:
        legal = _legal_actions(hand, actor, actor.seat)
        try:
            action, raise_to = choose_bot_action(
                hole_cards=actor.hole_cards,
                board=hand.board,
                street=hand.street,
                pot=hand.pot,
                amount_to_call=legal["amount_to_call"],
                stack=actor.seat.stack,
                legal_actions=legal,
                difficulty=table.bot_difficulty,
                rng=random.Random(f"{hand.pk}:{hand.turn_started_at.isoformat()}"),
            )
        except ValueError as error:
            raise GameConflict("The bot could not select a legal action.") from error
        _apply_action(hand, table, actor, action, now, raise_to=raise_to)
        queue_game_update(table.pk)
    else:
        _apply_expired_turn(hand, table, actor, now)
    return True


@transaction.atomic
def process_expired_table(table_id):
    """Process one due turn under the same table lock as player actions."""
    table = PokerTable.objects.select_for_update(skip_locked=True).filter(pk=table_id).first()
    if table is None:
        return False
    _lock_roster(table)
    return _advance_expired_turn(table)


@transaction.atomic
def resume_game_play(table_id, user_id):
    """Clear only the viewer's sit-out flag and start a hand if eligible."""
    table, user, seats = _lock_table_and_seats(table_id, user_id)
    seat = next(seat for seat in seats if seat.user_id == user.pk)
    if seat.is_sitting_out:
        # Resolve an already-expired turn before restoring the seat.
        if _advance_expired_turn(table, user_id=user.pk) and not TableSeat.objects.filter(pk=seat.pk).exists():
            return _game_payload(table, user.pk, include_cash_out=True)
        seat.is_sitting_out = False
        seat.save(update_fields=["is_sitting_out"])
        table.last_activity_at = timezone.now()
        table.save(update_fields=["last_activity_at"])
        start_hand_if_ready(table)
        queue_game_update(table.pk)
    return _game_payload(table, user.pk, include_cash_out=True)
