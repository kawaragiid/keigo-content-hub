import glob
import os
from datetime import datetime, timezone
from typing import Any, Optional

from app.models import (
    TikTokPollRequest,
    WorkerContentPayload,
    WorkerMediaPayload,
    WorkerPollResponse,
)


def extract_new_entry_ids(entries: list[dict[str, Any]], last_seen_cursor: Optional[str]) -> list[dict[str, Any]]:
    """Filter flat playlist entries newer than last_seen_cursor."""
    if not entries:
        return []
    new_entries: list[dict[str, Any]] = []
    for entry in entries:
        vid_id = str(entry.get("id") or "")
        if not vid_id:
            continue
        if last_seen_cursor and vid_id == last_seen_cursor:
            break
        new_entries.append(entry)
    return new_entries


class TikTokScraperService:
    def __init__(self, download_tmp_dir: str):
        self.download_tmp_dir = download_tmp_dir
        os.makedirs(self.download_tmp_dir, exist_ok=True)

    def _download_single(self, url: str, author_hint: str = "tiktok") -> WorkerContentPayload:
        import yt_dlp

        out_tmpl = os.path.join(self.download_tmp_dir, "%(id)s_%(autonumber)s.%(ext)s")
        ydl_opts = {
            "quiet": True,
            "no_warnings": True,
            "outtmpl": out_tmpl,
            "format": "mp4/bestvideo+bestaudio/best",
            "merge_output_format": "mp4",
            "writethumbnail": True,
            "max_filesize": 50 * 1024 * 1024,
        }
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)

        vid_id = str(info.get("id") or int(datetime.now(timezone.utc).timestamp()))
        uploader = str(info.get("uploader") or info.get("creator") or author_hint)
        caption = str(info.get("description") or info.get("title") or "")
        ts = info.get("timestamp")
        published_at = (
            datetime.fromtimestamp(int(ts), tz=timezone.utc).isoformat()
            if ts
            else datetime.now(timezone.utc).isoformat()
        )
        webpage_url = str(info.get("webpage_url") or url)

        matched_files = sorted(glob.glob(os.path.join(self.download_tmp_dir, f"{glob.escape(vid_id)}*")))
        media: list[WorkerMediaPayload] = []
        thumb_path: Optional[str] = None

        for path in matched_files:
            lower = path.lower()
            if lower.endswith((".jpg", ".jpeg", ".png", ".webp")):
                if "thumb" in lower or len(matched_files) > 1 and any(m.lower().endswith(".mp4") for m in matched_files):
                    thumb_path = path
                else:
                    media.append(
                        WorkerMediaPayload(
                            type="image",
                            filename=os.path.basename(path),
                            mime_type="image/jpeg",
                            local_path=path,
                        )
                    )
            elif lower.endswith((".mp4", ".mov", ".webm")):
                media.append(
                    WorkerMediaPayload(
                        type="video",
                        filename=os.path.basename(path),
                        mime_type="video/mp4",
                        local_path=path,
                        thumbnail_path=thumb_path,
                    )
                )

        if thumb_path and media and media[0].type == "video" and not media[0].thumbnail_path:
            media[0].thumbnail_path = thumb_path

        is_slideshow = len(media) > 1 or (len(media) == 1 and media[0].type == "image")
        return WorkerContentPayload(
            platform="tiktok",
            content_type="tiktok_slideshow" if is_slideshow else "tiktok_video",
            native_id=vid_id,
            author_name=uploader,
            caption=caption,
            source_url=webpage_url,
            published_at=published_at,
            media=media,
        )

    def poll_target(self, req: TikTokPollRequest) -> WorkerPollResponse:
        import yt_dlp

        username = req.target_identifier.lstrip("@")
        profile_url = (
            req.target_identifier
            if req.target_identifier.startswith("http")
            else f"https://www.tiktok.com/@{username}"
        )

        try:
            flat_opts = {
                "quiet": True,
                "no_warnings": True,
                "extract_flat": True,
                "playlistend": max(1, min(req.max_items, 12)),
            }
            with yt_dlp.YoutubeDL(flat_opts) as ydl:
                info = ydl.extract_info(profile_url, download=False)

            entries = info.get("entries") or []
            new_entries = extract_new_entry_ids(entries, req.last_seen_cursor)

            items: list[WorkerContentPayload] = []
            for entry in new_entries:
                entry_url = entry.get("url") or entry.get("webpage_url")
                if not entry_url and entry.get("id"):
                    entry_url = f"https://www.tiktok.com/@{username}/video/{entry['id']}"
                if entry_url:
                    items.append(self._download_single(str(entry_url), author_hint=username))

            return WorkerPollResponse(status="ok", items=items)
        except Exception as exc:
            return WorkerPollResponse(
                status="error",
                items=[],
                error_code=type(exc).__name__,
                error_message=str(exc),
            )

    def ingest_url(self, url: str) -> WorkerContentPayload:
        return self._download_single(url)
