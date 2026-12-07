from types import SimpleNamespace
from fastapi.testclient import TestClient

from app.config import WorkerConfig
from app.ig.scraper import IgScraperService, classify_ig_exception
from app.main import classify_ingest_url, create_app
from app.models import WorkerContentPayload, WorkerPollResponse
from app.tiktok.scraper import TikTokScraperService, extract_new_entry_ids


class ChallengeRequired(Exception):
    pass


class PleaseWaitFewMinutes(Exception):
    pass


def make_test_client(tmp_path):
    cfg = WorkerConfig(
        host="127.0.0.1",
        port=8787,
        shared_secret="test-secret",
        download_tmp_dir=str(tmp_path),
    )
    ig = IgScraperService(str(tmp_path))
    tt = TikTokScraperService(str(tmp_path))
    app = create_app(cfg=cfg, ig_service=ig, tiktok_service=tt)
    return TestClient(app), ig, tt


def test_health_reports_libraries_installed(tmp_path):
    client, _, _ = make_test_client(tmp_path)
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["instagrapi"] is True
    assert body["ytdlp"] is True


def test_worker_secret_auth_guard(tmp_path):
    client, _, _ = make_test_client(tmp_path)
    res_missing = client.post("/tiktok/poll", json={"target_identifier": "kawaragihere"})
    assert res_missing.status_code == 401

    res_wrong = client.post(
        "/tiktok/poll",
        headers={"X-Worker-Secret": "wrong"},
        json={"target_identifier": "kawaragihere"},
    )
    assert res_wrong.status_code == 401


def test_strict_ingest_url_host_validation(tmp_path):
    assert classify_ingest_url("https://www.tiktok.com/@kawaragihere/video/123") == "tiktok"
    assert classify_ingest_url("https://vm.tiktok.com/ZMxyz/") == "tiktok"
    assert classify_ingest_url("https://www.instagram.com/reel/abc/") == "instagram"
    assert classify_ingest_url("https://evil.com/?tiktok.com") is None
    assert classify_ingest_url("file:///etc/passwd?instagram.com") is None
    assert classify_ingest_url("http://127.0.0.1/instagram.com") is None

    client, _, _ = make_test_client(tmp_path)
    res_evil = client.post(
        "/ingest/url",
        headers={"X-Worker-Secret": "test-secret"},
        json={"url": "https://evil.com/?tiktok.com"},
    )
    assert res_evil.status_code == 200
    assert res_evil.json()["status"] == "error"
    assert "ditolak" in res_evil.json()["error_message"]


def test_classify_ig_exception_circuit_breaker():
    status_rl, msg_rl = classify_ig_exception(PleaseWaitFewMinutes("429 Too Many Requests"))
    assert status_rl == "cooldown"
    assert "429" in msg_rl

    status_ch, msg_ch = classify_ig_exception(ChallengeRequired("checkpoint required"))
    assert status_ch == "challenge"
    assert "ChallengeRequired" in msg_ch


def test_ig_poll_cooldown_and_challenge_via_mock_client(tmp_path, monkeypatch):
    client, ig, _ = make_test_client(tmp_path)

    class RateLimitClient:
        def user_info_by_username(self, _u):
            raise PleaseWaitFewMinutes("429 please wait")

    monkeypatch.setattr(ig, "_build_client", lambda *_a, **_kw: RateLimitClient())
    res_cd = client.post(
        "/ig/poll",
        headers={"X-Worker-Secret": "test-secret"},
        json={"target_identifier": "keigo", "session_json": "{}"},
    )
    assert res_cd.status_code == 200
    assert res_cd.json()["status"] == "cooldown"

    class ChallengeClient:
        def user_info_by_username(self, _u):
            raise ChallengeRequired("login_required checkpoint")

    monkeypatch.setattr(ig, "_build_client", lambda *_a, **_kw: ChallengeClient())
    res_ch = client.post(
        "/ig/poll",
        headers={"X-Worker-Secret": "test-secret"},
        json={"target_identifier": "keigo", "session_json": "{}"},
    )
    assert res_ch.status_code == 200
    assert res_ch.json()["status"] == "challenge"


def test_ig_dual_cursors_stop_feed_and_stories_independently(tmp_path, monkeypatch):
    client, ig, _ = make_test_client(tmp_path)

    class DualCursorClient:
        def user_info_by_username(self, _u):
            return SimpleNamespace(pk="1", profile_pic_url=None)

        def user_medias(self, _uid, amount=12):
            return [
                SimpleNamespace(pk="feed_2", code="f2", caption_text="F2", media_type=1, thumbnail_url=""),
                SimpleNamespace(pk="feed_1", code="f1", caption_text="F1", media_type=1, thumbnail_url=""),
            ]

        def user_stories(self, _uid, amount=15):
            return [
                SimpleNamespace(pk="story_1", caption_text="S1", media_type=1, thumbnail_url=""),
                SimpleNamespace(pk="story_2", caption_text="S2", media_type=1, thumbnail_url=""),
            ]

    monkeypatch.setattr(ig, "_build_client", lambda *_a, **_kw: DualCursorClient())
    res = client.post(
        "/ig/poll",
        headers={"X-Worker-Secret": "test-secret"},
        json={
            "target_identifier": "keigo",
            "content_types": ["ig_feed", "ig_story"],
            "last_seen_cursor": "feed_1",
            "last_story_cursor": "story_1",
            "session_json": "{}",
        },
    )
    assert res.status_code == 200
    items = res.json()["items"]
    assert [i["native_id"] for i in items] == ["feed_2", "story_2"]


def test_tiktok_extract_new_entry_ids_and_endpoints(tmp_path, monkeypatch):
    entries = [{"id": "300"}, {"id": "200"}, {"id": "100"}]
    fresh = extract_new_entry_ids(entries, last_seen_cursor="200")
    assert [e["id"] for e in fresh] == ["300"]

    client, _, tt = make_test_client(tmp_path)
    sample = WorkerContentPayload(
        platform="tiktok",
        content_type="tiktok_video",
        native_id="300",
        author_name="kawaragihere",
        caption="Video baru",
        source_url="https://www.tiktok.com/@kawaragihere/video/300",
        published_at="2026-12-06T10:00:00+00:00",
        media=[],
    )
    monkeypatch.setattr(tt, "poll_target", lambda _req: WorkerPollResponse(status="ok", items=[sample]))
    monkeypatch.setattr(tt, "ingest_url", lambda _url: sample)

    res_tt = client.post(
        "/tiktok/poll",
        headers={"X-Worker-Secret": "test-secret"},
        json={"target_identifier": "kawaragihere", "last_seen_cursor": "200"},
    )
    assert res_tt.status_code == 200
    assert res_tt.json()["items"][0]["native_id"] == "300"

    res_ingest = client.post(
        "/ingest/url",
        headers={"X-Worker-Secret": "test-secret"},
        json={"url": "https://www.tiktok.com/@kawaragihere/video/300"},
    )
    assert res_ingest.status_code == 200
    assert res_ingest.json()["status"] == "ok"
    assert res_ingest.json()["item"]["native_id"] == "300"


def test_load_worker_config_reads_dotenv(tmp_path, monkeypatch):
    from pathlib import Path
    from app.config import _get_repo_root, load_worker_config

    monkeypatch.delenv("WORKER_SHARED_SECRET", raising=False)
    monkeypatch.delenv("WORKER_TMP_DIR", raising=False)
    monkeypatch.delenv("DOWNLOAD_TMP_DIR", raising=False)

    (tmp_path / ".env").write_text(
        'WORKER_SHARED_SECRET="dotenv-secret-123456"\nWORKER_TMP_DIR="./data/tmp"\n',
        encoding="utf-8",
    )
    monkeypatch.chdir(tmp_path)
    cfg = load_worker_config()

    assert cfg.shared_secret == "dotenv-secret-123456"
    assert Path(cfg.download_tmp_dir) == (_get_repo_root() / "data" / "tmp").resolve()

