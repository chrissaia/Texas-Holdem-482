"""Url patterns mapped to application views for public poker-table configuration and browsing."""

from django.urls import path

from .views import TableListCreateView, TableDetailView, creation_context

from .seating_views import current_seat, rebuy_seat, seat
from .private_views import private_tables, invitations
from .spectating import spectator_state
from .game_views import game_action, game_resume, game_state, game_timeout

app_name = "tables"
urlpatterns = [
    path("private/", private_tables, name="private"),
    path("current-seat/", current_seat, name="current-seat"),
    path("<int:pk>/invitations/", invitations, name="invitations"),
    path("<int:pk>/watch/", spectator_state, name="watch"),
    path("<int:pk>/game/action/", game_action, name="game-action"),
    path("<int:pk>/game/timeout/", game_timeout, name="game-timeout"),
    path("<int:pk>/game/resume/", game_resume, name="game-resume"),
    path("<int:pk>/game/", game_state, name="game"),
    path("<int:pk>/seat/", seat, name="seat"),
    path("<int:pk>/seat/rebuy/", rebuy_seat, name="seat-rebuy"),
    path("", TableListCreateView.as_view(), name="create"),
    path("creation-context/", creation_context, name="creation-context"),
    path("<int:pk>/", TableDetailView.as_view(), name="detail"),
]
