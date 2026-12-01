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
from .seating import join_table, leave_table, rebuy_table_seat, _payload


class CanJoinTable(CanHostTable):
    message = "Sign in with a registered account to join a table."


def _seat_id(value):
    if type(value) is not int or not 1 <= value <= 9_007_199_254_740_991:
        raise ValidationError("Supply a valid seat ID.")
    return value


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
        seat_id = _seat_id(data["seat_id"]) if "seat_id" in data else None
        after_hand = data.get("after_hand", False)
        if type(after_hand) is not bool or (after_hand and seat_id is None):
            raise ValidationError("Leaving after the hand requires a seat ID and a boolean choice.")
        payload = {
            **leave_table(pk, request.user.pk, after_hand=after_hand, seat_id=seat_id),
            "other_table_id": None,
        }
    return Response({**payload, "csrf_token": get_token(request)})


@never_cache
@ensure_csrf_cookie
@api_view(["POST"])
@permission_classes([CanJoinTable])
def rebuy_seat(request, pk):
    """Buy back into an empty seat at the server-defined amount."""
    data = request.data
    if not isinstance(data, dict) or set(data) != {"seat_id", "last_hand_number"}:
        raise ValidationError("Supply the seat ID and last completed hand number.")
    seat_id = _seat_id(data["seat_id"])
    hand_number = data["last_hand_number"]
    if hand_number is not None and (type(hand_number) is not int or hand_number < 1):
        raise ValidationError("Supply a valid hand number.")
    payload = rebuy_table_seat(pk, request.user.pk, seat_id=seat_id, last_hand_number=hand_number)
    return Response({**payload, "other_table_id": None, "csrf_token": get_token(request)})
