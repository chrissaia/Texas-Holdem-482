"""Exercise account cosmetics through the shop and its shared wallet ledger."""

from concurrent.futures import ThreadPoolExecutor

import pytest
from django.db import close_old_connections, connection
from django.urls import reverse
from rest_framework.test import APIClient

from chips.models import ChipResult

pytestmark = pytest.mark.django_db
SHOP = reverse("profiles:shop")


def choose(client, action, category, item_id, **extra):
    return client.post(SHOP, {"action": action, "category": category, "item_id": item_id, **extra}, format="json")


def test_purchase_equips_all_categories_and_can_restore_the_uploaded_avatar(registered_client, registered_user):
    registered_user.avatar.name = "avatars/own-avatar.webp"
    registered_user.chip_balance = 1000
    registered_user.save(update_fields=["avatar", "chip_balance"])
    catalog = registered_client.get(SHOP).data
    assert {item["category"] for item in catalog["items"]} == {"avatar", "felt", "cards"}
    assert catalog["owned"] == []

    for category, item in (("avatar", "fox"), ("felt", "ocean"), ("cards", "ice")):
        purchased = choose(registered_client, "buy", category, item)
        assert purchased.status_code == 200
        assert purchased.data["profile"]["cosmetics"][category] == item

    profile = registered_client.get(reverse("profiles:profile")).data
    assert profile["chip_balance"] == 200
    assert profile["avatar_url"].endswith("/cosmetics/fox.webp")
    context = registered_client.get(reverse("tables:creation-context")).data
    assert context["profile_summary"]["avatar_url"] == profile["avatar_url"]

    reset = choose(registered_client, "equip", "avatar", None)
    assert reset.data["profile"]["avatar_url"] == registered_user.avatar.url
    retry = choose(registered_client, "buy", "avatar", "fox")
    assert retry.data["profile"]["avatar_url"] == registered_user.avatar.url
    equipped = choose(registered_client, "equip", "avatar", "fox")
    assert equipped.data["profile"]["avatar_url"] == profile["avatar_url"]
    assert equipped.data["profile"]["chip_balance"] == 200
    assert set(equipped.data["owned"]) == {"fox", "ocean", "ice"}
    assert ChipResult.objects.filter(user=registered_user).count() == 3


def test_invalid_purchase_equip_and_requests_without_csrf_move_no_chips(registered_client, registered_user):
    assert APIClient().get(SHOP).status_code == 403
    assert choose(registered_client, "equip", "avatar", "fox").status_code == 403
    assert choose(registered_client, "buy", "avatar", "fox").status_code == 409
    assert choose(registered_client, "buy", "avatar", "fox", price=0).status_code == 400
    assert choose(registered_client, "buy", "cards", "fox").status_code == 400
    assert choose(registered_client, "buy", "avatar", None).status_code == 400

    missing_csrf = APIClient(enforce_csrf_checks=True)
    missing_csrf.force_login(registered_user)
    assert choose(missing_csrf, "buy", "avatar", "fox").status_code == 403
    registered_user.refresh_from_db()
    assert registered_user.chip_balance == 0
    assert registered_user.avatar_style == ""
    assert not ChipResult.objects.filter(user=registered_user).exists()


@pytest.mark.django_db(transaction=True)
def test_concurrent_purchase_of_the_same_item_charges_once(registered_user):
    registered_user.chip_balance = 400
    registered_user.save(update_fields=["chip_balance"])

    def buy():
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(registered_user)
            return choose(client, "buy", "avatar", "fox").status_code
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(lambda _: buy(), range(2))) == [200, 200]

    registered_user.refresh_from_db()
    assert registered_user.chip_balance == 150
    assert registered_user.avatar_style == "fox"
    assert ChipResult.objects.filter(user=registered_user, source="cosmetic:fox").count() == 1
