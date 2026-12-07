import json
import os
import re
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import urlparse
import httpx

from app.models import (
    IgPollRequest,
    IgVerifyRequest,
    WorkerContentPayload,
    WorkerMediaPayload,
    WorkerPollResponse,
    WorkerVerifyResponse,
)

MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024


def classify_ig_exception(exc: Exception) -> tuple[str, str]:
    name = type(exc).__name__.lower()
    msg = str(exc)
    lower = msg.lower()
    if (
        "challenge" in name
        or "checkpoint" in lower
        or "login_required" in lower
        or "loginrequired" in name
        or "twofactor" in name
    ):
        return "challenge", f"{type(exc).__name__}: {msg}"
    if (
        "429" in lower
        or "pleasewait" in name
        or "ratelimit" in name
        or "feedback_required" in lower
        or "too many" in lower
    ):
        return "cooldown", f"{type(exc).__name__}: {msg}"
    return "error", f"{type(exc).__name__}: {msg}"


def _safe_id(raw: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "", str(raw))
    return cleaned or "media"


class IgScraperService:
    def __init__(self, download_tmp_dir: str):
        self.download_tmp_dir = download_tmp_dir
        os.makedirs(self.download_tmp_dir, exist_ok=True)

    def _build_client(self, session_json: str, proxy_url: Optional[str] = None) -> Any:
        from instagrapi import Client

        cl = Client()
        if proxy_url:
            cl.set_proxy(proxy_url)
        settings = json.loads(session_json)
        cl.set_settings(settings)
        return cl

    def verify_session(self, req: IgVerifyRequest) -> WorkerVerifyResponse:
        try:
            cl = self._build_client(req.session_json, req.proxy_url)
            info = cl.account_info()
            return WorkerVerifyResponse(
                valid=True,
                status="active",
                username=getattr(info, "username", None),
            )
        except Exception as exc:
            status, detail = classify_ig_exception(exc)
            mapped_status = "challenge" if status == "challenge" else ("cooldown" if status == "cooldown" else "error")
            return WorkerVerifyResponse(
                valid=False,
                status=mapped_status,
                error_message=detail,
            )

    def _download_url(self, url: str, dest_path: str) -> Optional[str]:
        try:
            parsed = urlparse(url)
            if parsed.scheme not in ("http", "https"):
                return None
            with httpx.Client(timeout=20.0, follow_redirects=True) as client:
                with client.stream("GET", url) as r:
                    r.raise_for_status()
                    cl = r.headers.get("content-length")
                    if cl and int(cl) > MAX_DOWNLOAD_BYTES:
                        return None
                    total = 0
                    with open(dest_path, "wb") as f:
                        for chunk in r.iter_bytes(chunk_size=65536):
                            total += len(chunk)
                            if total > MAX_DOWNLOAD_BYTES:
                                raise ValueError("Download exceeds 50 MB limit")
                            f.write(chunk)
            return dest_path
        except Exception:
            if os.path.exists(dest_path):
                try:
                    os.remove(dest_path)
                except OSError:
                    pass
            return None

    def _media_to_payload(
        self,
        media: Any,
        author_name: str,
        author_avatar: Optional[str],
        force_story: bool = False,
    ) -> WorkerContentPayload:
        pk = str(getattr(media, "pk", getattr(media, "id", "")))
        safe_pk = _safe_id(pk)
        code = getattr(media, "code", None)
        taken_at = getattr(media, "taken_at", None)
        published_at = (
            taken_at.astimezone(timezone.utc).isoformat()
            if isinstance(taken_at, datetime)
            else datetime.now(timezone.utc).isoformat()
        )
        caption = getattr(media, "caption_text", "") or ""
        media_type = getattr(media, "media_type", 1)
        product_type = getattr(media, "product_type", "") or ""

        if force_story:
            content_type = "ig_story"
            source_url = f"https://www.instagram.com/stories/{author_name}/{pk}/"
        elif media_type == 8:
            content_type = "ig_carousel"
            source_url = f"https://www.instagram.com/p/{code}/" if code else None
        elif media_type == 2 and ("clips" in product_type or "reel" in product_type):
            content_type = "ig_reel"
            source_url = f"https://www.instagram.com/reel/{code}/" if code else None
        else:
            content_type = "ig_feed"
            source_url = f"https://www.instagram.com/p/{code}/" if code else None

        assets: list[WorkerMediaPayload] = []
        resources = getattr(media, "resources", None) or []
        if media_type == 8 and resources:
            for idx, res in enumerate(resources):
                is_vid = getattr(res, "media_type", 1) == 2 and getattr(res, "video_url", None)
                url = str(res.video_url if is_vid else getattr(res, "thumbnail_url", ""))
                ext = "mp4" if is_vid else "jpg"
                mime = "video/mp4" if is_vid else "image/jpeg"
                mtype = "video" if is_vid else "image"
                fname = f"ig_{safe_pk}_{idx}.{ext}"
                local_path = self._download_url(url, os.path.join(self.download_tmp_dir, fname)) if url else None
                assets.append(
                    WorkerMediaPayload(
                        type=mtype,
                        filename=fname,
                        mime_type=mime,
                        local_path=local_path,
                        source_url=url or None,
                    )
                )
        else:
            is_vid = media_type == 2 and getattr(media, "video_url", None)
            url = str(media.video_url if is_vid else getattr(media, "thumbnail_url", ""))
            ext = "mp4" if is_vid else "jpg"
            mime = "video/mp4" if is_vid else "image/jpeg"
            mtype = "video" if is_vid else "image"
            fname = f"ig_{safe_pk}.{ext}"
            local_path = self._download_url(url, os.path.join(self.download_tmp_dir, fname)) if url else None
            thumb_path = None
            if is_vid and getattr(media, "thumbnail_url", None):
                thumb_path = self._download_url(
                    str(media.thumbnail_url),
                    os.path.join(self.download_tmp_dir, f"ig_{safe_pk}_thumb.jpg"),
                )
            assets.append(
                WorkerMediaPayload(
                    type=mtype,
                    filename=fname,
                    mime_type=mime,
                    local_path=local_path,
                    source_url=url or None,
                    thumbnail_path=thumb_path,
                )
            )

        return WorkerContentPayload(
            platform="instagram",
            content_type=content_type,
            native_id=pk,
            author_name=author_name,
            author_avatar_url=author_avatar,
            caption=caption,
            source_url=source_url,
            published_at=published_at,
            media=assets,
        )

    def poll_target(self, req: IgPollRequest) -> WorkerPollResponse:
        try:
            cl = self._build_client(req.session_json, req.proxy_url)
            username = req.target_identifier.lstrip("@")
            user = cl.user_info_by_username(username)
            user_id = str(user.pk)
            avatar = str(user.profile_pic_url) if getattr(user, "profile_pic_url", None) else None

            collected: list[WorkerContentPayload] = []

            want_feed = any(t in req.content_types for t in ("ig_feed", "ig_carousel", "ig_reel"))
            want_stories = "ig_story" in req.content_types

            if want_feed:
                medias = cl.user_medias(user_id, amount=min(req.max_items, 12))
                for m in medias:
                    pk = str(getattr(m, "pk", ""))
                    if req.last_seen_cursor and pk == req.last_seen_cursor:
                        break
                    collected.append(self._media_to_payload(m, username, avatar, force_story=False))

            if want_stories:
                stories = cl.user_stories(user_id, amount=min(req.max_items, 15))
                # Stories are commonly ordered oldest -> newest; filter until story cursor or skip cursor
                for s in reversed(stories):
                    pk = str(getattr(s, "pk", ""))
                    if req.last_story_cursor and pk == req.last_story_cursor:
                        break
                    collected.append(self._media_to_payload(s, username, avatar, force_story=True))

            return WorkerPollResponse(status="ok", items=collected)
        except Exception as exc:
            status, detail = classify_ig_exception(exc)
            return WorkerPollResponse(
                status=status,  # type: ignore[arg-type]
                items=[],
                error_code=type(exc).__name__,
                error_message=detail,
            )

    def ingest_url(self, url: str, session_json: str) -> Optional[WorkerContentPayload]:
        cl = self._build_client(session_json)
        media_pk = cl.media_pk_from_url(url)
        media = cl.media_info(media_pk)
        user = getattr(media, "user", None)
        author = getattr(user, "username", "instagram_user")
        avatar = str(user.profile_pic_url) if user and getattr(user, "profile_pic_url", None) else None
        return self._media_to_payload(media, author, avatar, force_story=False)
