"""Sweep inactive poker tables without requiring browser traffic."""
from time import sleep

from django.core.exceptions import ImproperlyConfigured
from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections

from tables.cleanup import cleanup_minutes, sweep_inactive_tables

SWEEP_INTERVAL_SECONDS = 30


class Command(BaseCommand):
    help = "Automatically retire poker tables after the configured period of inactivity."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true", help="Sweep inactive tables and exit.")

    def handle(self, *args, **options):
        try:
            minutes = cleanup_minutes()
        except ImproperlyConfigured as error:
            raise CommandError(str(error)) from error

        if not options["once"]:
            self.stdout.write(
                f"Watching for poker tables inactive for more than {minutes} minute(s) "
                f"every {SWEEP_INTERVAL_SECONDS} seconds.",
            )
        while True:
            if not options["once"]:
                close_old_connections()
            result = sweep_inactive_tables()
            if options["once"] or result.deleted_ids or result.archived_ids:
                self.stdout.write(
                    f"Deleted {len(result.deleted_ids)} inactive table(s). "
                    f"Archived {len(result.archived_ids)} inactive table(s).",
                )
            if options["once"]:
                return
            sleep(SWEEP_INTERVAL_SECONDS)
