"""Shared visibility policy for private table details, seating and spectators."""
from django.db.models import Exists, OuterRef, Q
from django.http import Http404

from .cleanup import inactivity_cutoff
from .models import PokerHand, PokerTable, TableInvitation


def listed_tables(tables):
    """Show active, recent, or invited games while keeping seats and detail access intact."""
    active_hands = PokerHand.objects.filter(table_id=OuterRef("pk"), status=PokerHand.Status.ACTIVE)
    invitations = TableInvitation.objects.filter(table_id=OuterRef("pk"))
    return tables.filter(legacy_practice=False).exclude(status=PokerTable.Status.CLOSED).filter(
        Q(last_activity_at__gte=inactivity_cutoff())
        | Q(status=PokerTable.Status.PLAYING)
        | Exists(active_hands)
        | Exists(invitations)
    )


def visible_tables(user):
    """List public tables plus private tables explicitly accessible to an active account."""
    condition = Q(is_public=True)
    if user.is_authenticated and user.is_active and not getattr(user, "is_guest", False):
        condition |= Q(host=user) | Q(invitations__user=user)
    return PokerTable.objects.filter(condition).distinct()


def require_table_access(table, user):
    """Hide private table existence from accounts without a host-issued invitation."""
    if table.is_public:
        return
    if (user.is_active and user.is_authenticated and not getattr(user, "is_guest", False)
            and (table.host_id == user.pk or TableInvitation.objects.filter(table=table, user=user).exists())):
        return
    raise Http404
