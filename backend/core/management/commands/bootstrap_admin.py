"""Opt-in promotion of an existing account during a web-service deployment."""
import os

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction


class Command(BaseCommand):
    help = "Grant admin access to the existing BOOTSTRAP_ADMIN_USERNAME account."

    def handle(self, *args, **options):
        username = os.environ.get("BOOTSTRAP_ADMIN_USERNAME", "").strip()
        if not username:
            self.stdout.write("Admin bootstrap skipped: no username configured.")
            return

        User = get_user_model()
        with transaction.atomic():
            try:
                user = User.objects.select_for_update().get(username=username)
            except User.DoesNotExist as exc:
                raise CommandError(
                    "Admin bootstrap account does not exist. Register the account first "
                    "and check BOOTSTRAP_ADMIN_USERNAME, including capitalization."
                ) from exc

            if not user.is_active or user.is_bot or not user.has_usable_password():
                raise CommandError(
                    "Admin bootstrap requires an active human account with a usable password."
                )

            if not (user.is_staff and user.is_superuser):
                user.is_staff = True
                user.is_superuser = True
                user.save(update_fields=["is_staff", "is_superuser"])

        self.stdout.write(self.style.SUCCESS(
            "Admin bootstrap complete. Remove BOOTSTRAP_ADMIN_USERNAME from Render "
            "after verifying access."
        ))
