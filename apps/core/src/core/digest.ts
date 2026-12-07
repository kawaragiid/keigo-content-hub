import type { Platform, ScrapedItemRecord } from '@keigo/contracts';
import type { HubRepository } from '../db/repositories.js';
import type { TrafficController, IngestResult } from './traffic-controller.js';

export class DigestService {
  constructor(
    private readonly repo: HubRepository,
    private readonly traffic: TrafficController,
  ) {}

  async createManualDigest(input: {
    title: string;
    archiveCodes: string[];
    destinationIds: number[];
    actorId: string;
    sendToModeration?: boolean;
  }): Promise<{ ok: boolean; digestResult?: IngestResult; missingCodes: string[]; error?: string }> {
    const found: ScrapedItemRecord[] = [];
    const missingCodes: string[] = [];

    for (const raw of input.archiveCodes) {
      const code = raw.trim().toUpperCase();
      if (!code) continue;
      const item = this.repo.getItemByArchiveCode(code);
      if (item) found.push(item);
      else missingCodes.push(code);
    }

    if (found.length === 0) {
      return { ok: false, missingCodes, error: 'Tidak ada item arsip yang valid untuk dibuat digest.' };
    }

    const lines = found.map((item, idx) => {
      const snippet = item.caption.replace(/\s+/g, ' ').trim().slice(0, 140) || '(Tanpa caption)';
      const linkPart = item.sourceUrl ? ` ([sumber](${item.sourceUrl}))` : '';
      return `**${idx + 1}. [${item.platform.toUpperCase()}] ${item.authorName}** (\`${item.archiveCode}\`)\n${snippet}${linkPart}`;
    });

    const caption = `**${input.title}**\n\n${lines.join('\n\n')}`;
    const digestResult = await this.traffic.ingestItem(
      {
        platform: 'digest',
        contentType: 'digest',
        nativeId: `digest_${Date.now()}_${found.map((f) => f.archiveCode).join('_')}`,
        authorName: input.title,
        caption,
        publishedAt: new Date().toISOString(),
        media: [],
        rawMetadata: {
          includedCodes: found.map((f) => f.archiveCode),
          createdBy: input.actorId,
        },
      },
      {
        forceModeration: input.sendToModeration ?? false,
        explicitDestinationIds: input.sendToModeration ? undefined : input.destinationIds,
      },
    );

    this.repo.addAuditLog(input.actorId, 'digest.created', {
      digestCode: digestResult.item.archiveCode,
      includedCodes: found.map((f) => f.archiveCode),
      destinationIds: input.destinationIds,
    });

    return { ok: true, digestResult, missingCodes };
  }

  async runDueScheduledDigests(): Promise<number> {
    const due = this.repo.listDueDigestSchedules();
    let count = 0;

    for (const sched of due) {
      const sinceIso = sched.lastRunAt ?? new Date(Date.now() - sched.cronOrIntervalMinutes * 60_000).toISOString();
      const recent = this.repo
        .searchArchivedItems({
          platform: sched.platformFilter === '*' ? undefined : (sched.platformFilter as Platform),
          status: 'published',
          limit: 15,
        })
        .filter((i) => i.platform !== 'digest' && i.createdAt >= sinceIso);

      if (recent.length > 0 && sched.destinationIds.length > 0) {
        await this.createManualDigest({
          title: `Rekap Berkala: ${sched.name}`,
          archiveCodes: recent.map((i) => i.archiveCode),
          destinationIds: sched.destinationIds,
          actorId: 'system:digest-scheduler',
          sendToModeration: false,
        });
        count++;
      }

      this.repo.markDigestScheduleRan(sched.id, sched.cronOrIntervalMinutes);
    }

    return count;
  }
}
