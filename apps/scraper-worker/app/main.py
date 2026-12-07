import hmac
from typing import Literal, Optional
from urllib.parse import urlparse

from fastapi import Depends, FastAPI, Header, HTTPException

from app.config import WorkerConfig, load_worker_config
from app.ig.scraper import IgScraperService
from app.models import (
    IgPollRequest,
    IgVerifyRequest,
    TikTokPollRequest,
    UrlIngestRequest,
    WorkerPollResponse,
    WorkerSingleIngestResponse,
    WorkerVerifyResponse,
)
from app.tiktok.scraper import TikTokScraperService

TIKTOK_HOSTS = {"tiktok.com", "www.tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "m.tiktok.com"}
INSTAGRAM_HOSTS = {"instagram.com", "www.instagram.com", "m.instagram.com", "instagr.am"}


def classify_ingest_url(raw_url: str) -> Optional[Literal["tiktok", "instagram"]]:
    try:
        parsed = urlparse(raw_url.strip())
    except Exception:
        return None
    if parsed.scheme not in ("http", "https"):
        return None
    host = (parsed.hostname or "").lower()
    if not host:
        return None
    if host in TIKTOK_HOSTS or host.endswith(".tiktok.com"):
        return "tiktok"
    if host in INSTAGRAM_HOSTS or host.endswith(".instagram.com"):
        return "instagram"
    return None


def create_app(
    cfg: WorkerConfig | None = None,
    ig_service: IgScraperService | None = None,
    tiktok_service: TikTokScraperService | None = None,
) -> FastAPI:
    config = cfg or load_worker_config()
    ig = ig_service or IgScraperService(config.download_tmp_dir)
    tt = tiktok_service or TikTokScraperService(config.download_tmp_dir)

    app = FastAPI(title="Keigo Content Hub Scraper Worker", version="1.0.0")

    def verify_secret(x_worker_secret: str = Header(default="")) -> None:
        if not hmac.compare_digest(x_worker_secret.encode("utf-8"), config.shared_secret.encode("utf-8")):
            raise HTTPException(status_code=401, detail="Invalid worker secret")

    @app.get("/health")
    def health() -> dict[str, object]:
        has_instagrapi = False
        has_ytdlp = False
        try:
            import instagrapi  # noqa: F401
            has_instagrapi = True
        except ImportError:
            pass
        try:
            import yt_dlp  # noqa: F401
            has_ytdlp = True
        except ImportError:
            pass
        return {
            "status": "ok",
            "instagrapi": has_instagrapi,
            "ytdlp": has_ytdlp,
        }

    @app.post("/ig/verify-session", response_model=WorkerVerifyResponse, dependencies=[Depends(verify_secret)])
    def verify_ig(req: IgVerifyRequest) -> WorkerVerifyResponse:
        return ig.verify_session(req)

    @app.post("/ig/poll", response_model=WorkerPollResponse, dependencies=[Depends(verify_secret)])
    def poll_ig(req: IgPollRequest) -> WorkerPollResponse:
        return ig.poll_target(req)

    @app.post("/tiktok/poll", response_model=WorkerPollResponse, dependencies=[Depends(verify_secret)])
    def poll_tiktok(req: TikTokPollRequest) -> WorkerPollResponse:
        return tt.poll_target(req)

    @app.post("/ingest/url", response_model=WorkerSingleIngestResponse, dependencies=[Depends(verify_secret)])
    def ingest_url(req: UrlIngestRequest) -> WorkerSingleIngestResponse:
        url = req.url.strip()
        platform = classify_ingest_url(url)
        try:
            if platform == "tiktok":
                item = tt.ingest_url(url)
                return WorkerSingleIngestResponse(status="ok", item=item)
            if platform == "instagram":
                if not req.session_json:
                    return WorkerSingleIngestResponse(
                        status="error",
                        error_message="Instagram URL memerlukan minimal 1 akun tumbal IG aktif.",
                    )
                item = ig.ingest_url(url, req.session_json)
                return WorkerSingleIngestResponse(status="ok", item=item)
            return WorkerSingleIngestResponse(
                status="error",
                error_message="URL ditolak: hanya URL http/https dari host Instagram atau TikTok yang didukung.",
            )
        except Exception as exc:
            return WorkerSingleIngestResponse(status="error", error_message=str(exc))

    return app


app = create_app()
