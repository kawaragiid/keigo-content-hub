import type { ContentType, NormalizedContent, NormalizedMediaInput } from '@keigo/contracts';

export interface WorkerMediaPayload {
  type: 'image' | 'video' | 'document';
  filename: string;
  mime_type: string;
  local_path?: string | null;
  source_url?: string | null;
  thumbnail_path?: string | null;
}

export interface WorkerContentPayload {
  platform: 'instagram' | 'tiktok';
  content_type: ContentType;
  native_id: string;
  author_name: string;
  author_avatar_url?: string | null;
  caption: string;
  source_url?: string | null;
  published_at: string;
  media: WorkerMediaPayload[];
  raw_metadata?: Record<string, unknown>;
}

export interface WorkerPollResponse {
  status: 'ok' | 'cooldown' | 'challenge' | 'error';
  items: WorkerContentPayload[];
  error_code?: string | null;
  error_message?: string | null;
}

export interface WorkerVerifyResponse {
  valid: boolean;
  status: 'active' | 'cooldown' | 'challenge' | 'error';
  username?: string | null;
  error_message?: string | null;
}

export interface WorkerSingleIngestResponse {
  status: 'ok' | 'error';
  item?: WorkerContentPayload | null;
  error_message?: string | null;
}

export function mapWorkerPayloadToNormalized(
  item: WorkerContentPayload,
  targetId?: number | null,
): NormalizedContent {
  const media: NormalizedMediaInput[] = item.media.map((m) => ({
    type: m.type,
    filename: m.filename,
    mimeType: m.mime_type,
    localPath: m.local_path ?? undefined,
    sourceUrl: m.source_url ?? undefined,
    thumbnailPath: m.thumbnail_path ?? undefined,
  }));

  return {
    platform: item.platform,
    contentType: item.content_type,
    targetId: targetId ?? null,
    nativeId: item.native_id,
    authorName: item.author_name,
    authorAvatarUrl: item.author_avatar_url ?? null,
    caption: item.caption,
    sourceUrl: item.source_url ?? null,
    publishedAt: item.published_at,
    media,
    rawMetadata: item.raw_metadata,
  };
}

export class PythonWorkerClient {
  constructor(
    private readonly baseUrl: string,
    private readonly sharedSecret: string,
  ) {}

  private async postJson<T>(endpoint: string, body: Record<string, unknown>, timeoutMs = 45_000): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Worker-Secret': this.sharedSecret,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Worker HTTP ${res.status}: ${text.slice(0, 250)}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      const res = await fetch(`${this.baseUrl}/health`, {
        headers: { 'X-Worker-Secret': this.sharedSecret },
      });
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      const data = (await res.json()) as { status?: string; ytdlp?: boolean; instagrapi?: boolean };
      return {
        ok: data.status === 'ok',
        detail: `instagrapi=${Boolean(data.instagrapi)}, yt-dlp=${Boolean(data.ytdlp)}`,
      };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async pollInstagram(input: {
    targetIdentifier: string;
    contentTypes: ContentType[];
    lastSeenCursor: string | null;
    lastStoryCursor?: string | null;
    sessionJson: string;
    proxyUrl?: string | null;
    maxItems?: number;
  }): Promise<WorkerPollResponse> {
    return this.postJson<WorkerPollResponse>('/ig/poll', {
      target_identifier: input.targetIdentifier,
      content_types: input.contentTypes,
      last_seen_cursor: input.lastSeenCursor,
      last_story_cursor: input.lastStoryCursor ?? null,
      session_json: input.sessionJson,
      proxy_url: input.proxyUrl ?? null,
      max_items: input.maxItems ?? 12,
    });
  }

  async verifyInstagramSession(sessionJson: string, proxyUrl?: string | null): Promise<WorkerVerifyResponse> {
    return this.postJson<WorkerVerifyResponse>('/ig/verify-session', {
      session_json: sessionJson,
      proxy_url: proxyUrl ?? null,
    });
  }

  async pollTikTok(input: {
    targetIdentifier: string;
    lastSeenCursor: string | null;
    maxItems?: number;
  }): Promise<WorkerPollResponse> {
    return this.postJson<WorkerPollResponse>('/tiktok/poll', {
      target_identifier: input.targetIdentifier,
      last_seen_cursor: input.lastSeenCursor,
      max_items: input.maxItems ?? 8,
    }, 60_000);
  }

  async ingestUrl(url: string, sessionJson?: string | null): Promise<WorkerSingleIngestResponse> {
    return this.postJson<WorkerSingleIngestResponse>('/ingest/url', {
      url,
      session_json: sessionJson ?? null,
    }, 60_000);
  }
}
