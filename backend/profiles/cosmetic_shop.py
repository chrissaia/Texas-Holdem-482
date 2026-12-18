"""Sell permanent cosmetics for virtual chips and equip owned items."""

from dataclasses import asdict

from django.contrib.auth import get_user_model
from django.db import transaction
from django.middleware.csrf import get_token
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from chips.models import ChipResult
from chips.services import InsufficientChips, save_chip_result

from .cosmetics import CATALOG, PREFERENCE_FIELDS
from .views import RegisteredAccountPermission, profile_payload

PURCHASE_PREFIX = "cosmetic:"


def _shop_state(user, request):
    sources = ChipResult.objects.filter(user=user, source__startswith=PURCHASE_PREFIX).values_list("source", flat=True)
    return {
        "items": [{**asdict(item), "image_url": item.image_url} for item in CATALOG.values()],
        "owned": [source.removeprefix(PURCHASE_PREFIX) for source in sources],
        "profile": profile_payload(user),
        "csrf_token": get_token(request),
    }


@transaction.atomic
def _change_cosmetic(user_id, action, category, item):
    # Serialize purchases, equips, and wallet mutations on the account row.
    user = get_user_model().objects.select_for_update().get(pk=user_id)
    if not user.is_active:
        raise PermissionDenied()
    if item is not None:
        source = f"{PURCHASE_PREFIX}{item.id}"
        owned = ChipResult.objects.filter(user=user, source=source).exists()
        if action == "buy":
            if owned:
                return user
            result = save_chip_result(user.pk, source=source, delta=-item.price)
            user.chip_balance = result.chip_balance
        elif not owned:
            raise PermissionDenied("Buy this item before equipping it.")

    field = PREFERENCE_FIELDS[category]
    setattr(user, field, item.id if item is not None else "")
    user.save(update_fields=[field])
    return user


@never_cache
@ensure_csrf_cookie
@api_view(["GET", "POST"])
@permission_classes([RegisteredAccountPermission])
def shop(request):
    if request.method == "GET":
        return Response(_shop_state(request.user, request))

    data = request.data
    if not isinstance(data, dict) or set(data) != {"action", "category", "item_id"}:
        raise ValidationError("Supply an action, category, and item ID.")
    action, category, item_id = data["action"], data["category"], data["item_id"]
    if action not in ("buy", "equip") or not isinstance(category, str) or category not in PREFERENCE_FIELDS:
        raise ValidationError("Choose a valid shop action and category.")
    item = CATALOG.get(item_id) if isinstance(item_id, str) else None
    if item is None or item.category != category:
        if item_id is not None or action != "equip":
            raise ValidationError("Choose an item from this category.")
    try:
        user = _change_cosmetic(request.user.pk, action, category, item)
    except InsufficientChips:
        return Response({"detail": "You need more chips to buy this item."}, status=409)
    return Response(_shop_state(user, request))
