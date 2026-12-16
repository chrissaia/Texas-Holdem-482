"""Input validation and public response fields for friend requests, relationships and player discovery."""

from django.contrib.auth import get_user_model
from rest_framework import serializers

from accounts.serializers import StrictSerializer
from .services import KINGROCHA_USERNAME


class FriendRequestSerializer(StrictSerializer):
    """Resolve a requested username to an active account and reject unknown fields."""
    username = serializers.CharField(max_length=150)

    def validate_username(self, value):
        """Validate username before accepting the request."""
        players = get_user_model().objects.filter(username__iexact=value)
        target = players.filter(is_active=True).first()
        if target is None and value.casefold() == KINGROCHA_USERNAME:
            target = players.filter(is_bot=True).first()
        if target is None:
            raise serializers.ValidationError("No registered player has that username.")
        return target
