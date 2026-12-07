import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  MediaAssetRecord,
  NormalizedMediaInput,
  ScrapedItemRecord,
  StorageAdapter,
} from '@keigo/contracts';
import type { HubRepository } from '../db/repositories.js';
import type { AppLogger } from '../logger.js';
import { assertSafeOutboundUrl } from '../security/url-guard.js';

const execFileAsync = promisify(execFile);

export interface VaultStats {
  assetCount: number;
  trackedBytes: number;
  diskBytes: number;
}

export interface PruneResult {
  prunedCount: number;
  freedBytes: number;
  remainingBytes: number;
}

export class MediaVaultService {
  private ffmpegChecked: boolean | null = null;

  constructor(
    private readonly deps: {
      storage: StorageAdapter;
      repo: HubRepository;
      logger: AppLogger;
      retentionDays: number;
      maxVaultGb: number;
      discordMaxUploadMb: number;
      maxDownloadMb?: number;
      allowPrivateUrls?: boolean;
      workerTmpDir?: string;
    },
  ) {}

  async isFfmpegAvailable(): Promise<boolean> {
    if (this.ffmpegChecked !== null) return this.ffmpegChecked;
    try {
      await execFileAsync('ffmpeg', ['-version'], { timeout: 3000 });
      this.ffmpegChecked = true;
    } catch {
      this.ffmpegChecked = false;
    }
    return this.ffmpegChecked;
  }

  getRetentionDays(): number {
    return this.deps.repo.getNumberConfig('retention_days', this.deps.retentionDays);
  }

  getMaxVaultGb(): number {
    return this.deps.repo.getNumberConfig('max_vault_gb', this.deps.maxVaultGb);
  }

  getDiscordMaxUploadMb(): number {
    return this.deps.repo.getNumberConfig('discord_max_upload_mb', this.deps.discordMaxUploadMb);
  }

  private getMaxDownloadBytes(): number {
    return Math.floor((this.deps.maxDownloadMb ?? 50) * 1024 * 1024);
  }

  private isInsideWorkerTmp(filePath: string): boolean {
    if (!this.deps.workerTmpDir) return false;
    const tmpRoot = path.resolve(this.deps.workerTmpDir);
    const resolved = path.resolve(filePath);
    const rootWithSep = tmpRoot.endsWith(path.sep) ? tmpRoot : tmpRoot + path.sep;
    return resolved.startsWith(rootWithSep);
  }

  private async cleanupTmpFile(filePath?: string): Promise<void> {
    if (!filePath || !this.isInsideWorkerTmp(filePath)) return;
    await fs.rm(filePath, { force: true }).catch(() => undefined);
  }

  private async readStreamWithLimit(res: Response, maxBytes: number): Promise<Buffer> {
    const contentLength = Number(res.headers.get('content-length') ?? 0);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new Error(`Media URL melebihi batas ukuran unduhan (${Math.round(maxBytes / 1024 / 1024)} MB)`);
    }
    if (!res.body) {
      const ab = await res.arrayBuffer();
      if (ab.byteLength > maxBytes) {
        throw new Error(`Media URL melebihi batas ukuran unduhan (${Math.round(maxBytes / 1024 / 1024)} MB)`);
      }
      return Buffer.from(ab);
    }

    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error(`Media URL melebihi batas ukuran unduhan (${Math.round(maxBytes / 1024 / 1024)} MB)`);
          }
          chunks.push(Buffer.from(value));
        }
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  }

  private async resolveInputBuffer(input: NormalizedMediaInput): Promise<Buffer> {
    const maxBytes = this.getMaxDownloadBytes();
    if (input.buffer) {
      if (input.buffer.length > maxBytes) {
        throw new Error(`Buffer media melebihi batas ${Math.round(maxBytes / 1024 / 1024)} MB`);
      }
      return input.buffer;
    }
    if (input.localPath) {
      const st = await fs.stat(input.localPath);
      if (st.size > maxBytes) {
        throw new Error(`File lokal melebihi batas ${Math.round(maxBytes / 1024 / 1024)} MB`);
      }
      return fs.readFile(input.localPath);
    }
    if (input.sourceUrl) {
      const safeUrl = assertSafeOutboundUrl(input.sourceUrl, {
        allowPrivate: this.deps.allowPrivateUrls,
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        const res = await fetch(safeUrl.toString(), { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} fetching media URL`);
        }
        return await this.readStreamWithLimit(res, maxBytes);
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(`Media input "${input.filename}" has no buffer, localPath, or sourceUrl`);
  }

  private async tryCompressVideo(
    inputBuf: Buffer,
    maxBytes: number,
  ): Promise<{ buffer: Buffer; thumbBuffer: Buffer | null; compressed: boolean }> {
    const hasFfmpeg = await this.isFfmpegAvailable();
    if (!hasFfmpeg) {
      this.deps.logger.warn(
        { sizeBytes: inputBuf.length, maxBytes },
        'ffmpeg unavailable; skipping video compression and preserving original asset',
      );
      return { buffer: inputBuf, thumbBuffer: null, compressed: false };
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'keigo-ff-'));
    const inFile = path.join(tmpDir, 'input.mp4');
    const outFile = path.join(tmpDir, 'output.mp4');
    const thumbFile = path.join(tmpDir, 'thumb.jpg');

    try {
      await fs.writeFile(inFile, inputBuf);
      let thumbBuffer: Buffer | null = null;
      try {
        await execFileAsync(
          'ffmpeg',
          ['-y', '-ss', '00:00:01', '-i', inFile, '-vframes', '1', '-q:v', '4', thumbFile],
          { timeout: 15_000 },
        );
        thumbBuffer = await fs.readFile(thumbFile);
      } catch {
        thumbBuffer = null;
      }

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          inFile,
          '-threads',
          '1',
          '-vf',
          "scale='min(1280,iw)':-2",
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '28',
          '-maxrate',
          '900k',
          '-bufsize',
          '1800k',
          '-c:a',
          'aac',
          '-b:a',
          '96k',
          '-movflags',
          '+faststart',
          outFile,
        ],
        { timeout: 60_000 },
      );

      const outBuf = await fs.readFile(outFile);
      if (outBuf.length <= maxBytes || outBuf.length < inputBuf.length) {
        return { buffer: outBuf, thumbBuffer, compressed: true };
      }
      return { buffer: inputBuf, thumbBuffer, compressed: false };
    } catch (err) {
      this.deps.logger.warn({ err }, 'ffmpeg compression failed; preserving original video');
      return { buffer: inputBuf, thumbBuffer: null, compressed: false };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  async ingestMediaForItem(
    item: ScrapedItemRecord,
    mediaInputs: NormalizedMediaInput[],
  ): Promise<MediaAssetRecord[]> {
    const retentionDays = this.getRetentionDays();
    const maxBytes = Math.floor(this.getDiscordMaxUploadMb() * 1024 * 1024);
    const expiresAt = new Date(Date.now() + retentionDays * 86400_000).toISOString();
    const ym = item.createdAt.slice(0, 7);
    const saved: MediaAssetRecord[] = [];

    for (let idx = 0; idx < mediaInputs.length; idx++) {
      const input = mediaInputs[idx];
      try {
        let buf = await this.resolveInputBuffer(input);
        let isCompressed = false;
        let thumbBuf: Buffer | null = null;

        if (input.thumbnailPath) {
          try {
            thumbBuf = await fs.readFile(input.thumbnailPath);
          } catch {
            thumbBuf = null;
          }
        }

        if (input.type === 'video' && buf.length > maxBytes) {
          const res = await this.tryCompressVideo(buf, maxBytes);
          buf = res.buffer;
          isCompressed = res.compressed;
          if (res.thumbBuffer) thumbBuf = res.thumbBuffer;
        }

        const safeFilename = path.basename(input.filename).replace(/[^a-zA-Z0-9._-]/g, '_') || `media_${idx}`;
        const relPath = `${item.platform}/${ym}/${item.archiveCode}/${idx}_${safeFilename}`;
        const storedKey = await this.deps.storage.put({ relativePath: relPath, data: buf });

        let storedThumbKey: string | null = null;
        if (thumbBuf) {
          const thumbRel = `${item.platform}/${ym}/${item.archiveCode}/${idx}_thumb.jpg`;
          storedThumbKey = await this.deps.storage.put({ relativePath: thumbRel, data: thumbBuf });
        }

        const asset = this.deps.repo.createMediaAsset({
          itemId: item.id,
          sortOrder: idx,
          mediaType: input.type,
          storageDriver: this.deps.storage.driver,
          filename: safeFilename,
          mimeType: input.mimeType,
          localPath: storedKey,
          thumbPath: storedThumbKey,
          sizeBytes: buf.length,
          isCompressed,
          exceedsLimit: buf.length > maxBytes,
          expiresAt,
        });
        saved.push(asset);
      } finally {
        await this.cleanupTmpFile(input.localPath);
        await this.cleanupTmpFile(input.thumbnailPath);
      }
    }

    return saved;
  }

  async readAssetBuffer(asset: MediaAssetRecord): Promise<Buffer | null> {
    if (asset.isPruned) return null;
    if (!(await this.deps.storage.exists(asset.localPath))) return null;
    return this.deps.storage.get(asset.localPath);
  }

  async readThumbBuffer(asset: MediaAssetRecord): Promise<Buffer | null> {
    if (!asset.thumbPath || asset.isPruned) return null;
    if (!(await this.deps.storage.exists(asset.thumbPath))) return null;
    return this.deps.storage.get(asset.thumbPath);
  }

  async pruneExpiredAndOverQuota(options?: {
    nowMs?: number;
    maxVaultGb?: number;
  }): Promise<PruneResult> {
    const nowMs = options?.nowMs ?? Date.now();
    const maxBytes = Math.floor((options?.maxVaultGb ?? this.getMaxVaultGb()) * 1024 * 1024 * 1024);
    const assets = this.deps.repo.listUnprunedAssetsOldestFirst();

    let prunedCount = 0;
    let freedBytes = 0;
    const remaining: MediaAssetRecord[] = [];

    for (const asset of assets) {
      if (Date.parse(asset.expiresAt) <= nowMs) {
        await this.deps.storage.remove(asset.localPath);
        if (asset.thumbPath) await this.deps.storage.remove(asset.thumbPath);
        this.deps.repo.markMediaAssetPruned(asset.id);
        prunedCount++;
        freedBytes += asset.sizeBytes;
      } else {
        remaining.push(asset);
      }
    }

    let remainingBytes = remaining.reduce((sum, a) => sum + a.sizeBytes, 0);
    for (const asset of remaining) {
      if (remainingBytes <= maxBytes) break;
      await this.deps.storage.remove(asset.localPath);
      if (asset.thumbPath) await this.deps.storage.remove(asset.thumbPath);
      this.deps.repo.markMediaAssetPruned(asset.id);
      prunedCount++;
      freedBytes += asset.sizeBytes;
      remainingBytes -= asset.sizeBytes;
    }

    return { prunedCount, freedBytes, remainingBytes };
  }

  async getVaultStats(): Promise<VaultStats> {
    const assets = this.deps.repo.listUnprunedAssetsOldestFirst();
    const trackedBytes = assets.reduce((s, a) => s + a.sizeBytes, 0);
    const diskBytes = this.deps.storage.getDiskUsageBytes
      ? await this.deps.storage.getDiskUsageBytes()
      : trackedBytes;
    return {
      assetCount: assets.length,
      trackedBytes,
      diskBytes,
    };
  }
}
