"""Http endpoints, permission checks and response construction for shared API infrastructure and readiness checks."""

from django.conf import settings
from django.db import DatabaseError, connection
from django.http import Http404, HttpResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_safe
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response


@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def health(request):
    """Readiness check: verify the API can query its configured PostgreSQL database."""
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1")
            cursor.fetchone()
    except DatabaseError:
        return Response({"status": "unavailable", "database": "unavailable"}, status=503)
    return Response({"status": "ok", "database": "ok"})


@require_safe
@never_cache
def frontend(request):
    """Serve the Vite entry point for React Router navigation."""
    try:
        return HttpResponse(settings.FRONTEND_INDEX.read_bytes(), content_type="text/html; charset=utf-8")
    except FileNotFoundError as exc:
        raise Http404("The frontend has not been built.") from exc
