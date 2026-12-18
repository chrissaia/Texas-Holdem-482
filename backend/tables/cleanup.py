"""Retire inactive tables under the same row lock as seating and gameplay."""
from dataclasses import dataclass
from datetime import timedelta
from enum import Enum, auto

from django.conf import settings
from django.contrib.admin.models import CHANGE, DELETION, LogEntry
from django.core.exceptions import ImproperlyConfigured, PermissionDenied
from django.db import transaction
from django.db.models import Exists, OuterRef
from django.db.models.deletion import ProtectedError, RestrictedError
from django.utils import timezone

from .bot_players import return_bot_chips
from .models import PokerHand, PokerTable, SeatCashOut, TableInvitation, TableSeat


def can_cleanup(user):
    """Check the actor's staff status and table-deletion permission."""
    return bool(
        user.is_authenticated
        and user.is_active
        and user.is_staff
        and user.has_perm("tables.delete_pokertable")
    )


def cleanup_minutes():
    """Read and validate the configured inactivity threshold for table cleanup."""
    minutes = settings.TABLE_CLEANUP_INACTIVITY_MINUTES
    if type(minutes) is not int or minutes <= 0:
        raise ImproperlyConfigured(
            "TABLE_CLEANUP_INACTIVITY_MINUTES must be a positive whole number."
        )
    return minutes


def inactivity_cutoff(now=None):
    return (now if now is not None else timezone.now()) - timedelta(minutes=cleanup_minutes())


class Outcome(Enum):
    DELETED = auto()
    ARCHIVED = auto()
    SKIPPED = auto()


@dataclass(frozen=True)
class CleanupResult:
    deleted_ids: tuple[int, ...]
    skipped_count: int
    archived_ids: tuple[int, ...]


def _retire_inactive_table(table, cutoff, actor=None):
    """Recheck the authoritative roster and related records with the table locked."""
    if (
        table.status not in (PokerTable.Status.WAITING, PokerTable.Status.CLOSED)
        or table.last_activity_at >= cutoff
    ):
        return Outcome.SKIPPED

    seats = list(table.seats.select_related("user").order_by("user_id"))
    if any(not seat.user.is_bot for seat in seats) or table.player_count != len(seats):
        return Outcome.SKIPPED
    if seats and len(seats) != table.bot_count:
        return Outcome.SKIPPED

    cash_outs = SeatCashOut.objects.filter(table=table)
    if (
        table.invitations.exists()
        or table.hands.exclude(status=PokerHand.Status.COMPLETE).exists()
        or cash_outs.filter(chips_returned__isnull=True).exists()
    ):
        return Outcome.SKIPPED

    if not (table.hands.exists() or cash_outs.exists() or table.chat_messages.exists()):
        try:
            # Roll back any bot removals and the audit if another protected
            # relationship prevents deletion.
            with transaction.atomic():
                if actor is not None:
                    _audit(actor, table, DELETION, cutoff)
                return_bot_chips(table)
                for seat in seats:
                    bot = seat.user
                    seat.delete()
                    bot.delete()
                table.delete()
            return Outcome.DELETED
        except (ProtectedError, RestrictedError):
            pass

    if table.status == PokerTable.Status.CLOSED:
        return Outcome.SKIPPED
    return_bot_chips(table)
    table.status = PokerTable.Status.CLOSED
    table.save(update_fields=["status"])
    if actor is not None:
        _audit(actor, table, CHANGE, cutoff)
    return Outcome.ARCHIVED


def _audit(actor, table, action, cutoff):
    verb = "deleted" if action == DELETION else "archived"
    LogEntry.objects.log_actions(
        user_id=actor.pk, queryset=[table], action_flag=action,
        change_message=f"S23 cleanup: {verb} inactive table. Last activity before {cutoff.isoformat()}.",
    )


def _summarize(outcomes, selected_count=None):
    affected = {outcome: [] for outcome in Outcome}
    for table_id, outcome in outcomes:
        affected[outcome].append(table_id)
    deleted = tuple(affected[Outcome.DELETED])
    archived = tuple(affected[Outcome.ARCHIVED])
    skipped = (len(affected[Outcome.SKIPPED]) if selected_count is None
               else selected_count - len(deleted) - len(archived))
    return CleanupResult(deleted, skipped, archived)


@transaction.atomic
def cleanup_tables(*, actor, table_ids, now=None):
    """Retire selected public tables and audit them in one admin transaction."""
    if not can_cleanup(actor):
        raise PermissionDenied("Administrator table-delete permission is required.")
    cutoff = inactivity_cutoff(now)
    selected_ids = set(table_ids)
    tables = PokerTable.objects.filter(pk__in=selected_ids, is_public=True).order_by("pk").select_for_update()
    return _summarize(
        ((table.pk, _retire_inactive_table(table, cutoff, actor)) for table in tables),
        selected_count=len(selected_ids),
    )


@transaction.atomic
def _sweep_table(table_id, cutoff):
    table = PokerTable.objects.select_for_update(skip_locked=True).filter(
        pk=table_id, status=PokerTable.Status.WAITING,
    ).first()
    return _retire_inactive_table(table, cutoff) if table is not None else Outcome.SKIPPED


def sweep_inactive_tables(*, now=None):
    """Retire stale public or private tables without blocking active writers."""
    cutoff = inactivity_cutoff(now)
    human_seats = TableSeat.objects.filter(table_id=OuterRef("pk"), user__is_bot=False)
    invitations = TableInvitation.objects.filter(table_id=OuterRef("pk"))
    candidates = PokerTable.objects.filter(
        ~Exists(human_seats), ~Exists(invitations),
        status=PokerTable.Status.WAITING, last_activity_at__lt=cutoff,
    ).order_by("pk").values_list("pk", flat=True)
    return _summarize(
        (table_id, _sweep_table(table_id, cutoff)) for table_id in candidates.iterator(chunk_size=100)
    )
