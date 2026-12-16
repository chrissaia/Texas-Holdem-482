"""Url patterns mapped to application views for Django configuration and application entry points."""

from django.contrib import admin
from django.conf import settings
from django.conf.urls.static import static
from django.urls import include, path, re_path

from core.views import frontend, health

from progression.views import collection
from progression.leaderboard import LeaderboardView

urlpatterns = [
    path("api/moderation/", include("core.moderation_urls")),
    path("api/leaderboard/", LeaderboardView.as_view(), name="leaderboard"),
    path("api/achievements/", collection, name="achievements"),
    path("api/profile/", include("profiles.urls")),
    path("api/auth/", include("accounts.urls")),
    path("api/tables/", include("tables.urls")),
    path("api/friends/", include("friends.urls")),
    path("api/messages/", include("messaging.urls")),
    path("admin/", admin.site.urls),
    path("api/health/", health, name="health"),
]

if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)

if settings.PRODUCTION:
    urlpatterns += [re_path(r"^(?!(?:api|admin|ws|static|media)(?:/|$)).*$", frontend)]
