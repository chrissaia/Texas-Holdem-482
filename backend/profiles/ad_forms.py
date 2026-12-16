from pathlib import PurePath

from django import forms
from django.conf import settings
from PIL import Image, UnidentifiedImageError

from .models import RewardedAd
from .video import video_duration_ms


class RewardedAdForm(forms.ModelForm):
    destination_url = forms.URLField(required=False, max_length=200, assume_scheme="https")

    class Meta:
        model = RewardedAd
        fields = "__all__"

    def clean(self):
        data = super().clean()
        upload = self.files.get(self.add_prefix("media"))
        kind = data.get("kind")
        if upload and not settings.MEDIA_UPLOADS_ENABLED:
            self.add_error("media", "Media uploads are unavailable until storage is configured.")
            return data
        if not kind:
            return data
        if not upload and self.instance.pk and kind != self.instance.kind:
            self.add_error("media", "Upload replacement media when changing the format.")
            return data

        if kind == RewardedAd.Kind.VIDEO:
            data["view_seconds"] = None
            if upload or (self.instance.pk and data.get("active") and not self.instance.is_ready):
                try:
                    if upload:
                        self.instance.video_duration_ms = self.clean_video(upload)
                        upload.content_type = {
                            ".mp4": "video/mp4", ".webm": "video/webm",
                        }[PurePath(upload.name).suffix.lower()]
                    else:
                        with self.instance.media.open("rb") as current:
                            self.instance.video_duration_ms = self.clean_video(current)
                except ValueError as error:
                    self.add_error("media", str(error))
                except OSError:
                    self.add_error("media", "Could not read the video. Upload a replacement.")
            return data

        self.instance.video_duration_ms = None
        if data.get("view_seconds") is None and "view_seconds" not in self.errors:
            self.add_error("view_seconds", "Enter the image viewing time.")
        if not upload:
            return data
        extension = PurePath(upload.name).suffix.lower()
        valid = False
        try:
            if upload.size <= 5 * 1024**2:
                formats = {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP"}
                with Image.open(upload) as image:
                    valid = (formats.get(extension) == image.format and max(image.size) <= 4096
                             and not getattr(image, "is_animated", False))
                    if valid:
                        image.verify()
        except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError, SyntaxError):
            valid = False
        finally:
            upload.seek(0)

        if not valid:
            self.add_error("media", "Use a PNG, JPEG or WebP image up to 5 MB and 4096 px.")
        else:
            upload.content_type = {
                ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
            }[extension]
        return data

    def clean_video(self, file):
        try:
            if file.size > 25 * 1024**2:
                raise ValueError("Videos must be 25 MB or smaller.")
            return video_duration_ms(file, PurePath(file.name).suffix.lower())
        finally:
            file.seek(0)
