import type { NormalizedContent } from '@keigo/contracts';

interface Bucket {
  items: NormalizedContent[];
  firstAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export class WaDebounceBuffer {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly options: {
      debounceMs: number;
      maxWaitMs: number;
      maxMediaPerBundle?: number;
      onFlush: (merged: NormalizedContent) => Promise<void>;
      onError?: (err: unknown) => void;
    },
  ) {}

  push(content: NormalizedContent): void {
    const key = `${content.platform}:${content.targetId ?? content.authorName}`;
    const maxMedia = this.options.maxMediaPerBundle ?? 10;
    const now = Date.now();
    let bucket = this.buckets.get(key);

    if (!bucket) {
      bucket = { items: [content], firstAt: now, timer: null };
      this.buckets.set(key, bucket);
    } else {
      bucket.items.push(content);
    }

    const totalMedia = bucket.items.reduce((s, i) => s + i.media.length, 0);
    if (totalMedia >= maxMedia) {
      void this.flushKey(key);
      return;
    }

    if (bucket.timer) {
      clearTimeout(bucket.timer);
      bucket.timer = null;
    }

    const elapsed = now - bucket.firstAt;
    const remainingMax = Math.max(0, this.options.maxWaitMs - elapsed);
    const delay = Math.min(this.options.debounceMs, remainingMax);

    bucket.timer = setTimeout(() => {
      void this.flushKey(key);
    }, delay);
  }

  async flushKey(key: string): Promise<void> {
    const bucket = this.buckets.get(key);
    if (!bucket) return;
    if (bucket.timer) clearTimeout(bucket.timer);
    this.buckets.delete(key);

    const merged = this.mergeItems(bucket.items);
    try {
      await this.options.onFlush(merged);
    } catch (err) {
      this.options.onError?.(err);
    }
  }

  async flushAll(): Promise<void> {
    const keys = [...this.buckets.keys()];
    for (const k of keys) {
      await this.flushKey(k);
    }
  }

  private mergeItems(items: NormalizedContent[]): NormalizedContent {
    const first = items[0];
    if (items.length === 1) return first;

    const captions = items
      .map((i) => i.caption.trim())
      .filter((c, idx, arr) => c.length > 0 && arr.indexOf(c) === idx);

    const media = items.flatMap((i) => i.media);
    const last = items[items.length - 1];

    return {
      ...first,
      nativeId: items.map((i) => i.nativeId).join('+'),
      caption: captions.join('\n\n'),
      publishedAt: last.publishedAt,
      media,
      rawMetadata: {
        mergedCount: items.length,
        mergedNativeIds: items.map((i) => i.nativeId),
      },
    };
  }
}
