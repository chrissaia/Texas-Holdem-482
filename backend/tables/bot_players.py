"""Provision table-scoped practice bots using inactive, non-login user identities."""

import uuid

from django.contrib.auth import get_user_model
from django.db import transaction

from .models import TableSeat

BOT_NAMES = ("Charlie", "Alex", "River", "Sam", "Blaze", "Lucky", "Ace", "Maverick")


def display_name(user):
    """Return a safe public label without exposing a bot's internal unique username."""
    if user.is_bot and user.first_name:
        return user.first_name
    return user.username


def is_practice_table(table):
    """Treat any table with a persisted bot seat as non-convertible practice play."""
    return table.bot_count > 0 or TableSeat.objects.filter(
        table=table, user__is_bot=True
    ).exists()


@transaction.atomic
def create_bot_seats(table):
    """Create the configured bot seats and count them toward table capacity."""
    existing = TableSeat.objects.filter(table=table, user__is_bot=True).count()
    for index in range(existing, table.bot_count):
        name = BOT_NAMES[index % len(BOT_NAMES)]
        user = get_user_model().objects.create_user(
            username=f"rivr_bot_{uuid.uuid4().hex}",
            password=None,
            first_name=f"Bot {name}",
            is_active=False,
            is_bot=True,
        )
        TableSeat.objects.create(
            user=user,
            table=table,
            buy_in=table.buy_in,
            stack=table.buy_in,
        )
    table.player_count = TableSeat.objects.filter(table=table).count()
    table.save(update_fields=["player_count"])
