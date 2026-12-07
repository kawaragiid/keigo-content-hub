import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class WorkerConfig:
    host: str
    port: int
    shared_secret: str
    download_tmp_dir: str


def _get_repo_root() -> Path:
    return Path(__file__).resolve().parents[3]


def _load_dotenv_files() -> None:
    candidates: list[Path] = []
    seen: set[Path] = set()
    for path in (Path.cwd() / ".env", _get_repo_root() / ".env"):
        resolved = path.resolve()
        if resolved not in seen and resolved.is_file():
            seen.add(resolved)
            candidates.append(resolved)

    for env_path in candidates:
        try:
            content = env_path.read_text(encoding="utf-8")
        except OSError:
            continue
        for raw_line in content.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[len("export "):].strip()
            if "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()
            if not key:
                continue
            if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
                val = val[1:-1]
            os.environ.setdefault(key, val)


def load_worker_config() -> WorkerConfig:
    _load_dotenv_files()
    repo_root = _get_repo_root()
    raw_tmp = os.getenv("DOWNLOAD_TMP_DIR") or os.getenv("WORKER_TMP_DIR") or "/tmp/keigo-worker-tmp"
    tmp_path = Path(raw_tmp)
    if not tmp_path.is_absolute():
        tmp_path = (repo_root / tmp_path).resolve()

    return WorkerConfig(
        host=os.getenv("WORKER_HOST", "127.0.0.1"),
        port=int(os.getenv("WORKER_PORT", "8787")),
        shared_secret=os.getenv("WORKER_SHARED_SECRET", "dev-worker-secret"),
        download_tmp_dir=str(tmp_path),
    )
