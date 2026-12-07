from typing import Any, Literal, Optional
from pydantic import BaseModel, Field


class WorkerMediaPayload(BaseModel):
    type: Literal["image", "video", "document"]
    filename: str
    mime_type: str
    local_path: Optional[str] = None
    source_url: Optional[str] = None
    thumbnail_path: Optional[str] = None


class WorkerContentPayload(BaseModel):
    platform: Literal["instagram", "tiktok"]
    content_type: str
    native_id: str
    author_name: str
    author_avatar_url: Optional[str] = None
    caption: str = ""
    source_url: Optional[str] = None
    published_at: str
    media: list[WorkerMediaPayload] = Field(default_factory=list)
    raw_metadata: Optional[dict[str, Any]] = None


class IgPollRequest(BaseModel):
    target_identifier: str
    content_types: list[str] = Field(default_factory=lambda: ["ig_feed", "ig_carousel", "ig_reel", "ig_story"])
    last_seen_cursor: Optional[str] = None
    last_story_cursor: Optional[str] = None
    session_json: str
    proxy_url: Optional[str] = None
    max_items: int = 12


class IgVerifyRequest(BaseModel):
    session_json: str
    proxy_url: Optional[str] = None


class TikTokPollRequest(BaseModel):
    target_identifier: str
    last_seen_cursor: Optional[str] = None
    max_items: int = 8


class UrlIngestRequest(BaseModel):
    url: str
    session_json: Optional[str] = None


class WorkerPollResponse(BaseModel):
    status: Literal["ok", "cooldown", "challenge", "error"]
    items: list[WorkerContentPayload] = Field(default_factory=list)
    error_code: Optional[str] = None
    error_message: Optional[str] = None


class WorkerVerifyResponse(BaseModel):
    valid: bool
    status: Literal["active", "cooldown", "challenge", "error"]
    username: Optional[str] = None
    error_message: Optional[str] = None


class WorkerSingleIngestResponse(BaseModel):
    status: Literal["ok", "error"]
    item: Optional[WorkerContentPayload] = None
    error_message: Optional[str] = None
