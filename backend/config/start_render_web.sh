#!/bin/sh
set -eu

# The web service's pre-deploy command applies migrations before this runs.
python manage.py bootstrap_admin
exec python -m daphne -b 0.0.0.0 -p "${PORT:-10000}" config.asgi:application
