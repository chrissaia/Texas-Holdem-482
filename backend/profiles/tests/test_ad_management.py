from io import BytesIO

from datetime import timedelta
import subprocess

import pytest
from django.contrib.auth.models import Permission
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from PIL import Image
from rest_framework.test import APIClient

from profiles.models import AdView, RewardedAd

pytestmark = pytest.mark.django_db
MANAGE = "/api/profile/ads/manage/"
CATALOG = "/api/profile/ads/"
CONTEXT = "/api/tables/creation-context/"


def picture(name="club.png"):
    buffer = BytesIO()
    Image.new("RGB", (20, 20), "navy").save(buffer, format="PNG")
    return SimpleUploadedFile(name, buffer.getvalue(), content_type="image/png")


def fields(**overrides):
    return {"title": "Poker Club", "kind": "image", "view_seconds": 5, "reward": 75, **overrides}


def test_permissions_and_navigation(registered_client, guest_client, rivr_admin_client, rivr_admin):
    for player in (APIClient(), guest_client, registered_client):
        assert not player.get(CONTEXT).data["can_manage_ads"]
        assert player.get(MANAGE).status_code == 403
        assert player.get(MANAGE + "stats/").status_code == 403
        assert player.post(MANAGE, fields(), format="multipart").status_code == 403
        assert player.post(MANAGE + "policy/", {"daily_limit": 1}, format="json").status_code == 403
    assert rivr_admin_client.get(CONTEXT).data["can_manage_ads"]
    rivr_admin.is_superuser = False
    rivr_admin.save(update_fields=["is_superuser"])
    assert rivr_admin_client.get(MANAGE).status_code == 403
    rivr_admin.user_permissions.set(Permission.objects.filter(content_type__app_label="profiles",
        codename__in=["add_rewardedad", "change_rewardedad", "add_adrewardpolicy", "change_adrewardpolicy"]))
    assert rivr_admin_client.get(MANAGE).status_code == 200


def test_create_publish_replace_and_unpublish(rivr_admin_client, registered_client, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    response = rivr_admin_client.post(MANAGE, fields(media=picture()), format="multipart")
    assert response.status_code == 201, response.data
    ad = response.data
    assert not ad["active"]
    assert registered_client.get(CATALOG).data["ads"] == []
    route = f"{MANAGE}{ad['id']}/"
    response = rivr_admin_client.post(route,
        fields(active="on", revision=ad["revision"], media=picture("replacement.png"), reward=125),
        format="multipart")
    assert response.status_code == 200, response.data
    published = response.data
    assert published["media_url"] != ad["media_url"]
    assert (tmp_path / RewardedAd.objects.get().media.name).read_bytes().startswith(b"\x89PNG")
    row = registered_client.get(CATALOG).data["ads"][0]
    assert row["reward"] == 125 and row["media_url"] == published["media_url"]
    assert rivr_admin_client.post(route, fields(revision=ad["revision"]), format="multipart").status_code == 409
    response = rivr_admin_client.post(route, fields(revision=published["revision"]), format="multipart")
    assert response.status_code == 200
    assert response.data["media_url"] == published["media_url"]
    assert registered_client.get(CATALOG).data["ads"] == []
    result = rivr_admin_client.get(MANAGE)
    assert "no-store" in result["Cache-Control"]
    assert result.data["ads"][0]["id"] == ad["id"]


def test_media_validation_and_csrf(rivr_admin_client):
    assert rivr_admin_client.post(MANAGE, fields(media="https://example.com/x"), format="multipart").status_code == 400
    invalid = rivr_admin_client.post(MANAGE, fields(media=SimpleUploadedFile("bad.png", b"bad")), format="multipart")
    assert invalid.status_code == 400 and "media" in invalid.data
    assert rivr_admin_client.post(MANAGE, fields(title=["one", "two"]), format="multipart").status_code == 400
    assert not RewardedAd.objects.exists()
    rivr_admin_client.credentials()
    assert rivr_admin_client.post(MANAGE, fields(media=picture()), format="multipart").status_code == 403
    assert rivr_admin_client.post(MANAGE + "1/", fields(), format="multipart").status_code == 403


def test_ad_upload_requires_configured_production_storage(rivr_admin_client, settings):
    settings.MEDIA_UPLOADS_ENABLED = False
    response = rivr_admin_client.post(MANAGE, fields(media=picture()), format="multipart")
    assert response.status_code == 400
    assert "storage is configured" in response.data["media"][0]
    assert not RewardedAd.objects.exists()


def test_policy_updates_player_limit(rivr_admin_client, registered_client):
    endpoint = MANAGE + "policy/"
    for payload in ({}, {"daily_limit": True}, {"daily_limit": 31}, {"daily_limit": "5"}):
        assert rivr_admin_client.post(endpoint, payload, format="json").status_code == 400
    assert rivr_admin_client.post(endpoint, {"daily_limit": 2}, format="json").data == {"daily_limit": 2}
    assert registered_client.get(CATALOG).data["daily_limit"] == 2
    rivr_admin_client.credentials()
    assert rivr_admin_client.post(endpoint, {"daily_limit": 4}, format="json").status_code == 403


def test_destination_link_validation_and_player_catalog(rivr_admin_client, registered_client, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    invalid = rivr_admin_client.post(MANAGE, fields(media=picture(), destination_url="ftp://example.com/deal"),
                                    format="multipart")
    assert invalid.status_code == 400 and "destination_url" in invalid.data
    link = "https://example.com/neon-circuit"
    response = rivr_admin_client.post(MANAGE,
        fields(active="on", media=picture(), destination_url=link), format="multipart")
    assert response.status_code == 201, response.data
    assert registered_client.get(CATALOG).data["ads"][0]["destination_url"] == link
    edit = f"{MANAGE}{response.data['id']}/"
    updated = rivr_admin_client.post(edit, fields(revision=response.data["revision"], destination_url=""),
                                    format="multipart")
    assert updated.status_code == 200 and updated.data["destination_url"] == ""


def make_clip(source, encoder, seconds):
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=size=32x32:rate=10",
                    "-t", str(seconds), "-c:v", encoder, str(source)], check=True, timeout=15)
    return SimpleUploadedFile(source.name, source.read_bytes())


@pytest.mark.parametrize("suffix, encoder, seconds, expected", [
    ("mp4", "libx264", 30, 201),
    ("mp4", "libx264", 30.1, 400),
    ("webm", "libvpx-vp9", 0.5, 201),
])
def test_video_upload_duration(rivr_admin_client, registered_client, settings, tmp_path, suffix, encoder, seconds, expected):
    settings.MEDIA_ROOT = tmp_path / "media"
    clip = make_clip(tmp_path / f"clip.{suffix}", encoder, seconds)
    response = rivr_admin_client.post(MANAGE,
        {"title": "Video", "kind": "video", "reward": 75, "media": clip, "active": "on"}, format="multipart")
    assert response.status_code == expected, response.data
    if expected == 201:
        assert response.data["view_seconds"] is None
        assert response.data["video_duration_ms"] == seconds * 1000
        assert registered_client.get(CATALOG).data["ads"][0]["id"] == response.data["id"]
    else:
        assert "30 seconds or shorter" in str(response.data["media"])
        assert not RewardedAd.objects.exists()


def test_existing_video_is_validated_on_save(rivr_admin_client, registered_client, settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path / "media"
    ad = RewardedAd.objects.create(title="Old video", kind="video", reward=75, active=True, view_seconds=5,
                                   media=make_clip(tmp_path / "old.mp4", "libx264", 1))
    assert registered_client.get(CATALOG).data["ads"] == []
    response = rivr_admin_client.post(
        f"{MANAGE}{ad.pk}/", {"title": ad.title, "kind": ad.kind, "reward": ad.reward, "active": "on",
                             "revision": ad.updated_at.isoformat()}, format="multipart",
    )
    assert response.status_code == 200, response.data
    ad.refresh_from_db()
    assert ad.is_ready and ad.view_seconds is None and ad.video_duration_ms == 1000
    assert registered_client.get(CATALOG).data["ads"][0]["id"] == ad.pk


def test_ad_stats_counts_distinct_players_and_claims(rivr_admin_client, registered_user, rivr_admin):
    ad = RewardedAd.objects.create(title="Featured", kind="image", media="ad.png", view_seconds=5, reward=75)
    empty = RewardedAd.objects.create(title="New", kind="image", media="new.png", view_seconds=5, reward=45)
    now = timezone.now()
    for user, day in ((registered_user, now.date()), (registered_user, now.date() - timedelta(days=1)),
                      (rivr_admin, now.date())):
        AdView.objects.create(user=user, ad=ad, day=day, ad_revision=ad.updated_at,
                              started_at=now, completed_at=now, awarded_chips=75)
    AdView.objects.create(user=registered_user, ad=empty, day=now.date(),
                          ad_revision=empty.updated_at, started_at=now)
    response = rivr_admin_client.get(MANAGE + "stats/")
    assert response.status_code == 200
    assert response.data["ads"] == [
        {"id": ad.pk, "title": "Featured", "active": False, "unique_viewers": 2,
         "completed_views": 3, "chips_awarded": 225},
        {"id": empty.pk, "title": "New", "active": False, "unique_viewers": 0,
         "completed_views": 0, "chips_awarded": 0},
    ]
