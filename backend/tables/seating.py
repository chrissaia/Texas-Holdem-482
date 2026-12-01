"""Fund table seats and enforce in-hand cash-out rules under row locks."""
from django.contrib.auth import get_user_model
from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import APIException, PermissionDenied

from profiles.rewards import MAX_BALANCE
from .models import HandParticipant, PokerHand, PokerTable, SeatCashOut, TableSeat
from .access import require_table_access
from .bot_players import is_practice_table
from .live_updates import queue_game_update


class DisclaimerRequired(APIException):
    """S3: a player must accept the play-money disclaimer before taking a seat."""
    status_code = 403
    default_code = "disclaimer_required"

    def __init__(self):
        super().__init__({
            "detail": "Accept the play-money disclaimer before joining a table.",
            "code": self.default_code,
        })


class SeatingConflict(APIException):
    status_code = 409
    default_detail = "The seat could not be changed. Refresh and try again."


def _locked_records(table_id, user_id):
    table = get_object_or_404(PokerTable.objects.select_for_update(), pk=table_id)
    user = get_user_model().objects.select_for_update().get(pk=user_id)
    if not user.is_active or getattr(user, "is_guest", False):
        raise PermissionDenied("Sign in with an active registered account to join.")
    require_table_access(table, user)
    return table, user


def pending_cash_outs(table):
    return SeatCashOut.objects.filter(table=table, chips_returned__isnull=True)


def cash_out_receipt(cash_out):
    return {
        "seat_id": cash_out.seat_id,
        "chips": cash_out.chips_returned,
        "is_practice": cash_out.is_practice,
    }


def latest_cash_out(table, user_id):
    cash_out = SeatCashOut.objects.filter(
        table=table, user_id=user_id, chips_returned__isnull=False,
    ).order_by("-seat_id").first()
    if cash_out is None:
        return None
    return {
        "cash_out": cash_out_receipt(cash_out),
        "chip_balance": get_user_model().objects.values_list("chip_balance", flat=True).get(pk=user_id),
        "viewer_id": user_id,
    }


def _active_participant(table, seat):
    if seat is None or table.status != PokerTable.Status.PLAYING:
        return None
    return HandParticipant.objects.filter(
        hand__table=table, hand__status=PokerHand.Status.ACTIVE, seat=seat,
    ).first()


def _payload(table, user, seat, cash_out=None):
    participant = _active_participant(table, seat)
    return {
        "table_id": table.pk, "player_count": table.player_count,
        "table_status": table.status,
        "chip_balance": user.chip_balance,
        "viewer_id": user.pk,
        "disclaimer_accepted": user.disclaimer_accepted_at is not None,
        "seat": {"id": seat.pk, "buy_in": seat.buy_in, "stack": seat.stack} if seat else None,
        "can_leave": participant is None or participant.folded,
        "leave_after_hand": seat is not None and pending_cash_outs(table).filter(pk=seat.pk).exists(),
        "cash_out": cash_out_receipt(cash_out) if cash_out is not None else None,
    }


def _reserve_buy_in(table, user):
    if user.disclaimer_accepted_at is None:
        raise DisclaimerRequired()
    if is_practice_table(table):
        return
    required = max(table.buy_in, table.minimum_balance)
    if user.chip_balance < required:
        raise SeatingConflict(f"You need at least {required:,} chips to join this table.")
    user.chip_balance -= table.buy_in
    user.save(update_fields=["chip_balance"])


def _start_waiting_hand(table, seat):
    if table.status == PokerTable.Status.WAITING:
        from .gameplay import start_hand_if_ready

        if start_hand_if_ready(table) is not None:
            seat.refresh_from_db(fields=["stack"])


@transaction.atomic
def join_table(table_id, user_id):
    """Recheck affordability and capacity, then reserve chips for the next hand."""
    table, user = _locked_records(table_id, user_id)
    seat = TableSeat.objects.filter(user=user).first()
    if not seat and user.disclaimer_accepted_at is None:
        raise DisclaimerRequired()
    if seat:
        if seat.table_id != table.pk:
            raise SeatingConflict("Leave your current table before joining another.")
        return _payload(table, user, seat)
    if table.status == PokerTable.Status.CLOSED:
        raise SeatingConflict("This table is closed.")
    if table.player_count >= table.max_players:
        raise SeatingConflict("This table is full.")
    _reserve_buy_in(table, user)
    seat = TableSeat.objects.create(user=user, table=table, buy_in=table.buy_in, stack=table.buy_in)
    table.player_count += 1
    table.last_activity_at = timezone.now()
    table.save(update_fields=["player_count", "last_activity_at"])
    _start_waiting_hand(table, seat)
    queue_game_update(table.pk)
    return _payload(table, user, seat)


@transaction.atomic
def rebuy_table_seat(table_id, user_id, *, seat_id, last_hand_number):
    """Fund the viewer's empty seat for a new hand without changing occupancy."""
    table, user = _locked_records(table_id, user_id)
    seat = TableSeat.objects.filter(pk=seat_id, table=table, user=user).first()
    if seat is None:
        raise SeatingConflict("Your seat has changed. Refresh the table before buying back in.")
    if table.status == PokerTable.Status.CLOSED:
        raise SeatingConflict("This table is closed.")
    if seat.stack:
        raise SeatingConflict("Your seat already has chips.")
    if seat.hand_participations.filter(hand__status=PokerHand.Status.ACTIVE).exists():
        raise SeatingConflict("Wait for your hand to finish before buying back in.")
    if pending_cash_outs(table).filter(pk=seat.pk).exists():
        raise SeatingConflict("Your seat is waiting to cash out.")
    completed = table.hands.filter(status=PokerHand.Status.COMPLETE).order_by("-hand_number")
    if completed.values_list("hand_number", flat=True).first() != last_hand_number:
        raise SeatingConflict("The hand has changed. Try buying back in again.")

    _reserve_buy_in(table, user)
    seat.stack = seat.buy_in = table.buy_in
    seat.is_sitting_out = False
    seat.save(update_fields=["stack", "buy_in", "is_sitting_out"])
    table.last_activity_at = timezone.now()
    table.save(update_fields=["last_activity_at"])
    _start_waiting_hand(table, seat)
    queue_game_update(table.pk)
    return _payload(table, user, seat)


@transaction.atomic
def leave_table(table_id, user_id, *, after_hand=False, seat_id=None):
    """Release the funded seat now, or schedule it without changing the hand."""
    table, user = _locked_records(table_id, user_id)
    seat = TableSeat.objects.filter(user=user, table=table).first()
    if seat_id is not None and (seat is None or seat.pk != seat_id):
        completed = SeatCashOut.objects.filter(
            pk=seat_id, table=table, user=user, chips_returned__isnull=False,
        ).first()
        if completed is None:
            raise SeatingConflict("Your seat has changed. Refresh the table before leaving.")
        return _payload(table, user, None, completed)
    if not seat:
        return _payload(table, user, None)
    participant = _active_participant(table, seat)
    if participant is not None and not participant.folded:
        if not after_hand:
            raise SeatingConflict("Finish or fold your hand before leaving this table.")
        _, created = SeatCashOut.objects.get_or_create(
            seat_id=seat.pk, defaults={"table": table, "user": user},
        )
        if created:
            table.last_activity_at = timezone.now()
            table.save(update_fields=["last_activity_at"])
            queue_game_update(table.pk)
        return _payload(table, user, seat)
    cash_out = _release_seat(table, user, seat)
    queue_game_update(table.pk)
    return _payload(table, user, None, cash_out)


def _release_seat(table, user, seat):
    """Release an eligible seat under the table and account locks."""
    practice = is_practice_table(table)
    if not practice and user.chip_balance + seat.stack > MAX_BALANCE:
        raise SeatingConflict("Your wallet is at its limit. Your table chips remain reserved.")
    if table.player_count < 1:
        raise SeatingConflict("Table occupancy needs an administrator's attention.")
    chips_returned = 0 if practice else seat.stack
    if chips_returned:
        user.chip_balance += chips_returned
        user.save(update_fields=["chip_balance"])
    cash_out, _ = SeatCashOut.objects.update_or_create(
        seat_id=seat.pk,
        defaults={
            "table": table, "user": user, "chips_returned": chips_returned,
            "is_practice": practice,
        },
    )
    seat.delete()
    table.player_count -= 1
    table.last_activity_at = timezone.now()
    table.save(update_fields=["player_count", "last_activity_at"])
    return cash_out


def settle_pending_cash_outs(table):
    """Pay queued seats after settlement and before dealing again."""
    seats = TableSeat.objects.filter(
        table=table, pk__in=pending_cash_outs(table).values("seat_id"),
    ).order_by("user_id")
    for seat in seats:
        user = get_user_model().objects.select_for_update().get(pk=seat.user_id)
        try:
            _release_seat(table, user, seat)
        except SeatingConflict:
            # The wallet or occupancy guard refused the transfer. Keep the stack
            # and leave request intact so the player can retry without being dealt in.
            continue
