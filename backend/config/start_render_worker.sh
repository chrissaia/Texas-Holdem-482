#!/bin/sh
set -eu

# The web service applies migrations. On first deploy workers can start sooner.
until python manage.py migrate --check --noinput; do
    echo "Waiting for the web service to finish database migrations."
    sleep 5
done

exec python manage.py "$@"
