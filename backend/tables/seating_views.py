"""Private seat status and CSRF-protected buy-in actions."""
from django.middleware.csrf import get_token
from django.shortcuts import get_object_or_404
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from .models import PokerTable, TableSeat
from .access import visible_tables
from .permissions import CanHostTable
from .seating import join_table, leave_table, _payload


class CanJoinTable(CanHostTable):
    message = "Sign in with a registered account to join a table."


@never_cache
@api_view(["GET"])
@permission_classes([CanJoinTable])
def current_seat(request):
    """Find the viewer's own visible seat without requiring a table ID."""
    table_id = (
        TableSeat.objects.filter(user=request.user, table__in=visible_tables(request.user))
        .values_list("table_id", flat=True)
        .first()
    )
    return Response({"table_id": table_id})


@never_cache
@ensure_csrf_cookie
@api_view(["GET", "POST", "DELETE"])
@permission_classes([CanJoinTable])
def seat(request, pk):
    """Read, reserve, or release only the authenticated player's seat."""
    if request.method == "GET":
        table = get_object_or_404(visible_tables(request.user), pk=pk)
        current = TableSeat.objects.filter(user=request.user, table=table).first()
        payload = _payload(table, request.user, current)
        other = TableSeat.objects.filter(user=request.user).exclude(table=table).first()
        payload["other_table_id"] = other.table_id if other else None
    elif request.method == "POST":
        if not isinstance(request.data, dict) or request.data:
            raise ValidationError("Supply an empty JSON object; the server determines the buy-in.")
        payload = {**join_table(pk, request.user.pk), "other_table_id": None}
    else:
        data = request.data
        if not isinstance(data, dict) or data.keys() - {"seat_id", "after_hand"}:
            raise ValidationError("Supply only a seat ID and whether to leave after the hand.")
        seat_id = data.get("seat_id")
        after_hand = data.get("after_hand", False)
        if "seat_id" in data and (type(seat_id) is not int or not 1 <= seat_id <= 9_007_199_254_740_991):
            raise ValidationError("Supply a valid seat ID.")
        if type(after_hand) is not bool or (after_hand and seat_id is None):
            raise ValidationError("Leaving after the hand requires a seat ID and a boolean choice.")
        payload = {
            **leave_table(pk, request.user.pk, after_hand=after_hand, seat_id=seat_id),
            "other_table_id": None,
        }
    return Response({**payload, "csrf_token": get_token(request)})
