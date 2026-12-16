"""In-app ad administration backed by the same upload form as Django admin."""
from django.db import transaction
from django.db.models import Count, Q, Sum
from django.middleware.csrf import get_token
from django.shortcuts import get_object_or_404
from django.views.decorators.cache import never_cache
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response

from .ad_forms import RewardedAdForm
from .ad_permissions import CanManageAds
from .ad_rewards import AdConflict, daily_limit
from .models import AdRewardPolicy, RewardedAd


def ad_data(ad):
    return {"id": ad.pk, "title": ad.title, "kind": ad.kind, "active": ad.active,
            "reward": ad.reward, "view_seconds": ad.view_seconds, "media_url": ad.media.url,
            "video_duration_ms": ad.video_duration_ms, "destination_url": ad.destination_url,
            "ready": ad.is_ready, "revision": ad.updated_at.isoformat()}


def save_ad(request, instance=None):
    fields = {"title", "kind", "active", "reward", "view_seconds", "media", "destination_url"}
    if instance:
        fields.add("revision")
    data = request.data
    if set(data) - fields or any(len(data.getlist(key)) != 1 for key in data):
        raise ValidationError("Unexpected or repeated ad fields.")
    if "media" in data and "media" not in request.FILES:
        raise ValidationError({"media": ["Choose a file to upload."]})
    if instance and data.get("revision") != instance.updated_at.isoformat():
        raise AdConflict("This ad changed since you opened it. Refresh before editing.")
    if instance and "destination_url" not in data:
        data = data.copy()
        data["destination_url"] = instance.destination_url
    form = RewardedAdForm(data, request.FILES, instance=instance)
    if not form.is_valid():
        raise ValidationError({name: list(messages) for name, messages in form.errors.items()})
    return ad_data(form.save())


@never_cache
@api_view(["GET", "POST"])
@permission_classes([CanManageAds])
@parser_classes([MultiPartParser])
def manage_ads(request):
    if request.method == "POST":
        return Response(save_ad(request), status=201)
    return Response({"ads": [ad_data(ad) for ad in RewardedAd.objects.order_by("-id")],
                     "daily_limit": daily_limit(), "csrf_token": get_token(request)})


@never_cache
@api_view(["POST"])
@permission_classes([CanManageAds])
@parser_classes([MultiPartParser])
@transaction.atomic
def edit_ad(request, pk):
    instance = get_object_or_404(RewardedAd.objects.select_for_update(), pk=pk)
    return Response(save_ad(request, instance))


@never_cache
@api_view(["GET"])
@permission_classes([CanManageAds])
def ad_stats(request):
    claimed = Q(adview__completed_at__isnull=False)
    ads = RewardedAd.objects.annotate(
        unique_viewers=Count("adview__user", filter=claimed, distinct=True),
        completed_views=Count("adview", filter=claimed),
        chips_awarded=Sum("adview__awarded_chips", filter=claimed, default=0),
    ).order_by("-completed_views", "pk")
    return Response({"ads": [
        {"id": ad.pk, "title": ad.title, "active": ad.active and ad.is_ready,
         "unique_viewers": ad.unique_viewers, "completed_views": ad.completed_views,
         "chips_awarded": ad.chips_awarded}
        for ad in ads
    ]})


@never_cache
@api_view(["POST"])
@permission_classes([CanManageAds])
def update_policy(request):
    data = request.data
    if not isinstance(data, dict) or set(data) != {"daily_limit"}:
        raise ValidationError("Send only a daily limit.")
    limit = data["daily_limit"]
    if type(limit) is not int or not 1 <= limit <= 30:
        raise ValidationError({"daily_limit": ["Enter a whole number between 1 and 30."]})
    AdRewardPolicy.objects.update_or_create(pk=1, defaults={"daily_limit": limit})
    return Response({"daily_limit": limit})
