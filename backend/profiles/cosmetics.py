"""Catalog and presentation of RIVR's account cosmetics."""

from dataclasses import dataclass

from django.conf import settings
from django.templatetags.static import static


@dataclass(frozen=True)
class Cosmetic:
    id: str
    category: str
    name: str
    price: int

    @property
    def image_url(self):
        if self.category != "avatar":
            return None
        path = f"cosmetics/{self.id}.webp"
        return static(f"rivr/{path}") if settings.PRODUCTION else f"/{path}"


CATALOG = {
    item.id: item for item in (
        Cosmetic("fox", "avatar", "Red Fox", 250),
        Cosmetic("owl", "avatar", "Barn Owl", 400),
        Cosmetic("ocean", "felt", "Ocean Blue", 350),
        Cosmetic("plum", "felt", "Royal Plum", 450),
        Cosmetic("ice", "cards", "Ice Blue", 200),
        Cosmetic("rose", "cards", "Rose Quartz", 250),
    )
}
PREFERENCE_FIELDS = {"avatar": "avatar_style", "felt": "table_felt", "cards": "card_color"}


def equipped_cosmetics(user):
    return {category: getattr(user, field) or None for category, field in PREFERENCE_FIELDS.items()}


def avatar_url(user):
    """Resolve the equipped avatar, with the existing upload as the default."""
    item = CATALOG.get(user.avatar_style)
    if item and item.category == "avatar":
        return item.image_url
    return user.avatar.url if user.avatar else None
