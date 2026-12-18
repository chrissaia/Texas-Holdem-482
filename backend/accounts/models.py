"""Persisted records and database constraints for account identity, authentication and guest sessions."""

from django.contrib.auth.models import AbstractUser
from django.db import models
from django.db.models import Q
from django.db.models.functions import Lower


class User(AbstractUser):
    """Shared user extension point. Finn owns account and session behavior."""

    avatar = models.ImageField(upload_to="avatars/", blank=True, max_length=200)
    avatar_style = models.CharField(max_length=24, blank=True, default="", editable=False)
    table_felt = models.CharField(max_length=24, blank=True, default="", editable=False)
    card_color = models.CharField(max_length=24, blank=True, default="", editable=False)
    chip_balance = models.PositiveBigIntegerField(default=0, editable=False)
    starting_chips_granted_at = models.DateTimeField(null=True, blank=True, editable=False)
    daily_chips_claimed_at = models.DateTimeField(null=True, blank=True, editable=False)
    disclaimer_accepted_at = models.DateTimeField(null=True, blank=True, editable=False)
    is_bot = models.BooleanField(default=False, editable=False)

    class Meta(AbstractUser.Meta):
        """Declare Django model or serializer metadata for the enclosing class."""
        constraints = [
            models.CheckConstraint(
                condition=Q(chip_balance__lte=9_007_199_254_740_991),
                name="accounts_balance_js_safe",
            ),
            models.CheckConstraint(
                condition=Q(is_bot=False) | Q(is_active=False),
                name="accounts_bot_user_inactive",
            ),
            
            models.UniqueConstraint(
                Lower("username"),
                name="accounts_user_username_ci_unique",
                violation_error_message="A user with that username already exists.",
            ),
            # Blank emails remain allowed for admin-created and fixture accounts.
            models.UniqueConstraint(
                Lower("email"),
                condition=~Q(email=""),
                name="accounts_user_email_ci_unique",
                violation_error_message="An account with that email already exists.",
            ),
        ]
