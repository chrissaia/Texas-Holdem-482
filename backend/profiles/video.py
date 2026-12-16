"""Inspect local video uploads without opening network URLs."""
import json
import subprocess
from decimal import Decimal, InvalidOperation
from pathlib import Path
from tempfile import TemporaryDirectory


MAX_VIDEO_MS = 30_000
VIDEO_SIGNATURES = {".mp4": b"ftyp", ".webm": bytes.fromhex("1a45dfa3")}
DEMUXERS = {".mp4": "mov", ".webm": "webm"}


def video_duration_ms(file, extension):
    """Return the duration rounded up to milliseconds for reward timing."""
    header = file.read(16)
    signature = header[4:8] if extension == ".mp4" else header[:4]
    if extension not in VIDEO_SIGNATURES or signature != VIDEO_SIGNATURES[extension]:
        raise ValueError("Upload a valid MP4 or WebM video.")
    file.seek(0)
    with TemporaryDirectory() as directory:
        source = Path(directory) / f"upload{extension}"
        with source.open("wb") as copy:
            for chunk in file.chunks():
                copy.write(chunk)
        try:
            probe = subprocess.run(
                ["ffprobe", "-v", "error", "-protocol_whitelist", "file",
                 "-f", DEMUXERS[extension], "-select_streams", "V",
                 "-show_entries", "format=duration:stream=duration", "-of", "json", str(source)],
                capture_output=True, check=True, timeout=10,
            )
            result = json.loads(probe.stdout)
            streams = result["streams"]
            durations = [Decimal(result["format"]["duration"])]
            durations.extend(Decimal(stream["duration"]) for stream in streams if "duration" in stream)
            if not streams or any(not value.is_finite() or value <= 0 for value in durations):
                raise ValueError
            duration_ms = max(durations) * 1_000
        except FileNotFoundError as error:
            raise ValueError("Video uploads require FFmpeg on the server.") from error
        except (subprocess.SubprocessError, ValueError, KeyError, InvalidOperation) as error:
            raise ValueError("Could not read this MP4 or WebM video's duration.") from error
    if duration_ms > MAX_VIDEO_MS:
        raise ValueError("Videos must be 30 seconds or shorter.")
    return int(duration_ms.to_integral_value(rounding="ROUND_CEILING"))
