"""Fund table-scoped bots from a finite reserve and retire their remaining chips."""

import uuid

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .models import BotChipPool, BotTableFunding, PokerTable, TableSeat

BOT_NAMES = ("Charlie", "Alex", "River", "Sam", "Blaze", "Lucky", "Ace", "Maverick")


def display_name(user):
    """Return a safe public label without exposing a bot's internal unique username."""
    if user.is_bot and user.first_name:
        return user.first_name
    return user.username


@transaction.atomic
def create_bot_seats(table):
    """Allocate one buy-in per bot, once per table."""
    if not table.bot_count or table.legacy_practice:
        return
    PokerTable.objects.select_for_update().only("pk").get(pk=table.pk)
    if BotTableFunding.objects.filter(table_id=table.pk).exists():
        return

    chips = table.bot_count * table.buy_in
    pool = BotChipPool.objects.select_for_update().get(pk=1)
    if pool.balance < chips:
        raise ValidationError({"bot_count": [
            "The bot reserve cannot fund this table. Choose fewer bots or lower the buy-in.",
        ]})
    pool.balance -= chips
    pool.save(update_fields=["balance"])
    BotTableFunding.objects.create(table_id=table.pk, chips_funded=chips)
    for index in range(table.bot_count):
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


def return_bot_chips(table):
    """Return the remaining bot stacks and settle funding under the table lock."""
    funding = BotTableFunding.objects.filter(table_id=table.pk, returned_at__isnull=True).first()
    if funding is None:
        return
    seats = TableSeat.objects.filter(table=table, user__is_bot=True)
    chips = seats.aggregate(total=Sum("stack", default=0))["total"]
    pool = BotChipPool.objects.select_for_update().get(pk=1)
    pool.balance += chips
    pool.save(update_fields=["balance"])
    funding.chips_returned = chips
    funding.returned_at = timezone.now()
    funding.save(update_fields=["chips_returned", "returned_at"])
    seats.update(stack=0)
