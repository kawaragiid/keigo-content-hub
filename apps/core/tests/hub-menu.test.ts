import { describe, expect, it, vi } from 'vitest';
import { ChannelType, PermissionsBitField } from 'discord.js';
import { loadConfig } from '../src/config.js';
import { hasJapaneseText, appendJapaneseTranslationIfNeeded } from '../src/core/jp-translator.js';
import { TrafficController } from '../src/core/traffic-controller.js';
import { openDatabase } from '../src/db/database.js';
import { HubRepository } from '../src/db/repositories.js';
import { buildQueueCardPayload } from '../src/discord/cards.js';
import { HubMenuController } from '../src/discord/hub-menu.js';
import { DiscordInteractionHandler } from '../src/discord/interactions.js';
import { createLogger } from '../src/logger.js';
import { composeMinimalDiscordContent } from '../src/plugins/publishers/discord-webhook.js';

function makeEnv() {
  const db = openDatabase(':memory:');
  const config = loadConfig({
    DISCORD_TOKEN: '',
    ADMIN_CONTROL_CHANNEL_ID: '100',
    ADMIN_QUEUE_CHANNEL_ID: '200',
    ADMIN_LOGS_CHANNEL_ID: '300',
    SUPER_ADMIN_ROLE_ID: '400',
    MODERATOR_ROLE_ID: '500',
    ENCRYPTION_KEY: 'a'.repeat(64),
    ALLOW_INSECURE_DEFAULTS: 'true',
  });
  const repo = new HubRepository(db, config.ENCRYPTION_KEY);
  const logger = createLogger('silent');

  const deps: any = {
    config,
    repo,
    logger,
    vault: {
      getRetentionDays: () => repo.getNumberConfig('retention_days', 21),
      getMaxVaultGb: () => repo.getNumberConfig('max_vault_gb', 10),
      getDiscordMaxUploadMb: () => repo.getNumberConfig('discord_max_upload_mb', 10),
    },
    dispatcher: {
      getPublisher: () => ({ healthCheck: async () => ({ ok: true, name: 'discord', detail: 'OK', checkedAt: new Date().toISOString() }) }),
      editPublishedPost: async () => ({ updatedCount: 1, errors: [] }),
      recallPublishedPost: async () => ({ recalledCount: 1, errors: [] }),
      reshareItem: async () => ({ ok: true, succeeded: 1, failed: 0 }),
      retryDeadLetterJob: async () => ({ ok: true }),
    },
    traffic: {
      ingestItem: async () => ({ duplicate: false, item: { archiveCode: 'ARC-0001' } }),
    },
    digest: {
      createManualDigest: async () => ({ ok: true, digestResult: { item: { archiveCode: 'ARC-0002' } }, missingCodes: [] }),
    },
    scheduler: {
      pollTargetNow: async () => ({ ok: true, message: 'WA Channel OK' }),
    },
    worker: {
      ingestUrl: async () => ({ status: 'ok', item: { platform: 'tiktok', content_type: 'tiktok_video', native_id: '1', author_name: 'test', caption: 'hi', media: [] } }),
    },
    waIngestor: {
      getConnectionStatus: () => 'open',
      requestPairingCode: async () => '1234-5678',
    },
    dashboard: {
      buildStatusEmbed: async () => ({ setDescription: vi.fn() }),
      refreshPinnedDashboard: vi.fn(async () => undefined),
    },
    postLogMessage: vi.fn(async () => undefined),
  };

  return { db, repo, controller: new HubMenuController(deps) };
}

function makeInteraction(overrides: Record<string, unknown> = {}): any {
  const calls: string[] = [];
  const shownModals: any[] = [];
  const interaction = {
    channelId: '100',
    user: { id: '999', username: 'admin' },
    member: {
      roles: ['400'],
      permissions: new PermissionsBitField(PermissionsBitField.Flags.Administrator),
    },
    reply: vi.fn(async (p) => { calls.push('reply'); return p; }),
    update: vi.fn(async (p) => { calls.push('update'); return p; }),
    deferUpdate: vi.fn(async () => { calls.push('deferUpdate'); }),
    deferReply: vi.fn(async () => { calls.push('deferReply'); }),
    editReply: vi.fn(async (p) => { calls.push('editReply'); return p; }),
    showModal: vi.fn(async (m) => {
      calls.push('showModal');
      // Enforce Discord.js shapeshift validation (label <= 45, title <= 45)
      const json = m.toJSON();
      shownModals.push(json);
    }),
    _calls: calls,
    _modals: shownModals,
    ...overrides,
  };
  return interaction;
}

describe('HubMenuController — Exhaustive Button, Select, & Modal Audit', () => {
  it('validates every modal button passes Discord.js 45-char label/title validation', async () => {
    const { controller } = makeEnv();
    const modalButtons = [
      'hub:tgt:add_modal:tiktok',
      'hub:tgt:add_modal:instagram',
      'hub:tgt:add_modal:wa',
      'hub:tgt:ingest_modal',
      'hub:dst:webhook_modal',
      'hub:tpl:modal',
      'hub:acc:wa_modal',
      'hub:acc:ig_add',
      'hub:cnt:search_modal',
      'hub:cnt:reshare_modal',
      'hub:cnt:digest_modal',
      'hub:cnt:edit_modal',
      'hub:cnt:recall_modal',
      'hub:sys:cfg_modal',
    ];

    for (const customId of modalButtons) {
      const i = makeInteraction({ customId });
      const handled = await controller.handleButton(i);
      expect(handled, `Button ${customId} should be handled`).toBe(true);
      expect(i._calls, `Button ${customId} must open modal`).toContain('showModal');
      const modal = i._modals[0];
      expect(modal.title.length, `Modal title too long for ${customId}`).toBeLessThanOrEqual(45);
      for (const row of modal.components) {
        for (const comp of row.components) {
          expect(comp.label.length, `Modal label too long for ${customId}: ${comp.label}`).toBeLessThanOrEqual(45);
        }
      }
    }
  });

  it('responds to every navigation, target, destination, route, account, content, and system button', async () => {
    const { controller, repo } = makeEnv();

    // 1. Open via slash /hub & dashboard buttons
    const slash = makeInteraction();
    await controller.handleSlashHub(slash);
    expect(slash._calls).toContain('reply');

    for (const id of [
      'hub:open',
      'hub:dash_refresh',
      'hub:home',
      'hub:sec:dests',
      'hub:sec:targets',
      'hub:sec:routes',
      'hub:sec:accounts',
      'hub:sec:content',
      'hub:sec:system',
      'hub:tgt:add_pick',
      'hub:rt:pick_tgt',
      'hub:sys:refresh',
      'hub:sys:pause_all',
      'hub:sys:resume_all',
      'hub:unknown:fallback',
    ]) {
      const i = makeInteraction({ customId: id });
      const handled = await controller.handleButton(i);
      expect(handled).toBe(true);
      expect(i._calls.length, `Button ${id} must ALWAYS respond`).toBeGreaterThan(0);
    }

    // 2. Add channel via ChannelSelectMenu (even when picked channel is an uncached plain APIChannel)
    const chSelect = makeInteraction({
      customId: 'hub:dst:add_ch',
      channels: { first: () => ({ id: '777', type: ChannelType.GuildText }) },
      client: {
        channels: {
          fetch: vi.fn(async () => ({
            id: '777',
            name: '🧪・test-output',
            type: ChannelType.GuildText,
            createWebhook: vi.fn(async () => ({ id: 'wh1', token: 'tok', url: 'https://discord.com/api/webhooks/wh1/tok' })),
          })),
        },
      },
    });
    expect(await controller.handleChannelSelect(chSelect)).toBe(true);
    expect(chSelect._calls).toEqual(['deferUpdate', 'editReply']);
    expect(repo.listDestinations()).toHaveLength(1);

    // 3. Add WA target via modal -> auto-checks WA
    const fieldsMap = (m: Record<string, string>) => ({ getTextInputValue: (k: string) => m[k] ?? '' });
    const tgtModal = makeInteraction({
      customId: 'hub:m:tgt_add:wa',
      fields: fieldsMap({
        identifier: 'https://whatsapp.com/channel/0029VaTEQUFJkK7HofqDw91M',
        display_name: 'WA Test',
        mode: 'moderation',
        interval_min: '15',
      }),
    });
    expect(await controller.handleModal(tgtModal)).toBe(true);
    expect(tgtModal._calls).toEqual(['deferReply', 'editReply']);
    expect(repo.listTargets()).toHaveLength(1);

    // 4. Target detail buttons (check, mode, toggle, missing-id safety)
    for (const id of ['hub:tgt:check:1', 'hub:tgt:mode:1', 'hub:tgt:toggle:1', 'hub:tgt:mode:999', 'hub:tgt:toggle:999']) {
      const i = makeInteraction({ customId: id });
      expect(await controller.handleButton(i)).toBe(true);
      expect(i._calls.length, `${id} must respond`).toBeGreaterThan(0);
    }

    // 5. 3-step Routing wizard (pick_tgt -> rt:tgt -> rt:dst:1 -> rt:save:1_1_moderation)
    const rtStep1 = makeInteraction({ customId: 'hub:rt:tgt', values: ['1'] });
    expect(await controller.handleStringSelect(rtStep1)).toBe(true);
    expect(rtStep1._calls).toContain('update');

    const rtStep2 = makeInteraction({ customId: 'hub:rt:dst:1', values: ['1'] });
    expect(await controller.handleStringSelect(rtStep2)).toBe(true);
    expect(rtStep2._calls).toContain('update');

    const rtStep3 = makeInteraction({ customId: 'hub:rt:save:1_1_moderation' });
    expect(await controller.handleButton(rtStep3)).toBe(true);
    expect(rtStep3._calls).toContain('update');
    expect(repo.listRoutingRules()).toHaveLength(1);

    // 6. Existing webhook picker + style & profile toggle
    const mockHooks = new Map([
      ['wh-old-1', { id: 'wh-old-1', name: '@kawaragifans', token: 'tok123', url: 'https://discord.com/api/webhooks/wh-old-1/tok123', channelId: '1499163680791859343' }],
    ]);
    const mockGuild = {
      fetchWebhooks: vi.fn(async () => mockHooks),
      channels: { cache: new Map([['1499163680791859343', { name: '📸・instagram-kawaragi' }]]) },
    };
    const pickExisting = makeInteraction({ customId: 'hub:dst:pick_existing', guild: mockGuild });
    expect(await controller.handleButton(pickExisting)).toBe(true);
    expect(pickExisting._calls).toEqual(['deferUpdate', 'editReply']);

    const selectExisting = makeInteraction({ customId: 'hub:dst:add_existing_wh', values: ['wh-old-1'], guild: mockGuild });
    expect(await controller.handleStringSelect(selectExisting)).toBe(true);
    expect(repo.listDestinations()).toHaveLength(2);
    const savedCfg = repo.decryptDestinationConfig<any>(repo.getDestinationById(2)!);
    expect(savedCfg.preserveWebhookProfile).toBe(true);
    expect(savedCfg.displayStyle).toBe('minimal');

    for (const id of ['hub:dst:style:2', 'hub:dst:profile:2', 'hub:dst:translate:2']) {
      const btn = makeInteraction({ customId: id });
      expect(await controller.handleButton(btn)).toBe(true);
      expect(btn._calls).toContain('update');
    }
    const afterTrans = repo.decryptDestinationConfig<any>(repo.getDestinationById(2)!);
    expect(afterTrans.autoTranslateJp).toBe(true);

    // 7. Smart Soya/Hinata routing presets + RoleSelectMenu Auto-Mention
    const rtSoya = makeInteraction({ customId: 'hub:rt:save:1_1_auto_soya' });
    expect(await controller.handleButton(rtSoya)).toBe(true);
    const rules = repo.listRoutingRules(1);
    const soyaRule = rules[rules.length - 1]!;
    expect(soyaRule.includeKeywords).toContain('soya');
    expect(soyaRule.includeKeywords).toContain('黒川想矢');

    const roleSelect = makeInteraction({
      customId: `hub:rt:mention:${soyaRule.id}`,
      roles: { first: () => ({ id: '1215567239475109939', name: '⭐soya' }) },
    });
    expect(await controller.handleRoleSelect(roleSelect)).toBe(true);
    expect(repo.getRoutingRuleById(soyaRule.id)?.mentionRoleId).toBe('1215567239475109939');
  });

  it('supports Fase A JP detection, Quick Soya/Hinata Queue buttons, and WA fallback to moderation queue', async () => {
    // JP detector
    expect(hasJapaneseText('黒川想矢くんの新作映画！')).toBe(true);
    expect(hasJapaneseText('Update baru Soya & Hinata hari ini')).toBe(false);
    expect(await appendJapaneseTranslationIfNeeded('No Japanese here')).toBe('No Japanese here');

    // Quick Soya / Hinata queue buttons
    const { repo } = makeEnv();
    const soyaDest = repo.createDestination({
      type: 'discord_webhook',
      name: 'soya-wa',
      config: { channelId: '10', webhookId: 'w1', webhookToken: 't1', webhookUrl: 'https://discord.com/api/webhooks/w1/t1' },
    });
    const hinataDest = repo.createDestination({
      type: 'discord_webhook',
      name: 'hinata-wa',
      config: { channelId: '11', webhookId: 'w2', webhookToken: 't2', webhookUrl: 'https://discord.com/api/webhooks/w2/t2' },
    });
    const target = repo.createTarget({
      platform: 'wa',
      identifier: '120363000@newsletter',
      displayName: 'Kawaragi WA',
      mode: 'auto',
      contentTypes: ['wa_message'],
    });
    repo.createRoutingRule({
      targetId: target.id,
      destinationId: soyaDest.id,
      modeOverride: 'auto',
      includeKeywords: ['soya', '黒川想矢'],
    });

    const item = repo.createScrapedItem({
      targetId: target.id,
      platform: 'wa',
      contentType: 'wa_message',
      nativeId: 'wa-msg-1',
      contentHash: 'hash-wa-1',
      authorName: 'Kawaragi WA',
      caption: 'Foto saja tanpa nama artis',
      publishedAt: new Date().toISOString(),
      status: 'pending_review',
    });
    const card = await buildQueueCardPayload({
      item,
      assets: [],
      suggestedRules: [],
      allDestinations: [soyaDest, hinataDest],
      vault: { resolvePreviewPaths: async () => [] } as any,
    });
    const allCustomIds = card.components.flatMap((row) =>
      row.toJSON().components.map((c: any) => String(c.custom_id ?? '')),
    );
    expect(allCustomIds.some((id) => id === `q:quick:${item.id}:${soyaDest.id}`)).toBe(true);
    expect(allCustomIds.some((id) => id === `q:quick:${item.id}:${hinataDest.id}`)).toBe(true);
    expect(allCustomIds.some((id) => id === `q:quick:${item.id}:${soyaDest.id}_${hinataDest.id}`)).toBe(true);

    // WA fallback when include_keywords misses
    const postQueueCard = vi.fn(async () => 'q-msg-99');
    const tc = new TrafficController(
      repo,
      { ingestAssets: async () => [] } as any,
      { dispatchItemToDestinations: vi.fn() } as any,
      createLogger('silent'),
      { catchupAutoLimit: 3, catchupMaxItems: 5 },
    );
    tc.onQueueReview(postQueueCard);

    const res = await tc.ingestItem(
      {
        platform: 'wa',
        targetId: target.id,
        contentType: 'wa_message',
        nativeId: 'wa-msg-ambiguous',
        authorName: 'Kawaragi WA',
        caption: 'Foto baru di balik layar!',
        publishedAt: new Date().toISOString(),
        media: [],
      },
      { target },
    );
    expect(res.duplicate).toBe(false);
    expect(res.item.status).toBe('pending_review');
    expect(postQueueCard).toHaveBeenCalledTimes(1);
  });

  it('preserves role mention and source link under 2000 chars and releases atomic lock on dispatch error', async () => {
    const longText = '黒川想矢 '.repeat(600);
    const composed = composeMinimalDiscordContent(
      longText,
      '1215567239475109939',
      'https://instagram.com/p/example123',
      '⚠️ Media besar',
    );
    expect(composed.length).toBeLessThanOrEqual(2000);
    expect(composed.startsWith('<@&1215567239475109939>')).toBe(true);
    expect(composed.endsWith('[↗ Sumber](<https://instagram.com/p/example123>)')).toBe(true);
    expect(composed).toContain('⚠️ Media besar');

    // Verify q:quick releases lock via try/finally even if dispatchToMany throws
    const { repo } = makeEnv();
    const config = loadConfig({
      DISCORD_TOKEN: '',
      ADMIN_CONTROL_CHANNEL_ID: '100',
      ADMIN_QUEUE_CHANNEL_ID: '200',
      ADMIN_LOGS_CHANNEL_ID: '300',
      SUPER_ADMIN_ROLE_ID: '400',
      MODERATOR_ROLE_ID: '500',
      ENCRYPTION_KEY: 'a'.repeat(64),
      ALLOW_INSECURE_DEFAULTS: 'true',
    });
    const dest = repo.createDestination({
      type: 'discord_webhook',
      name: 'soya',
      config: { channelId: '10', webhookId: 'w1', webhookToken: 't1', webhookUrl: 'https://discord.com/api/webhooks/w1/t1' },
    });
    const item = repo.createScrapedItem({
      targetId: null,
      platform: 'wa',
      contentType: 'wa_message',
      nativeId: 'wa-lock-test',
      contentHash: 'hash-lock-test',
      authorName: 'Kawaragi',
      caption: 'Test lock release',
      publishedAt: new Date().toISOString(),
      status: 'pending_review',
    });

    const handler = new DiscordInteractionHandler({
      config,
      repo,
      vault: {} as any,
      dispatcher: {
        dispatchToMany: vi.fn(async () => {
          throw new Error('simulated network crash');
        }),
      } as any,
      traffic: {} as any,
      digest: {} as any,
      scheduler: {} as any,
      worker: {} as any,
      dashboard: {} as any,
      logger: createLogger('silent'),
      postLogMessage: vi.fn(async () => undefined),
    });

    const quickBtn = makeInteraction({
      channelId: '200',
      customId: `q:quick:${item.id}:${dest.id}`,
      isChatInputCommand: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isChannelSelectMenu: () => false,
      isRoleSelectMenu: () => false,
      isModalSubmit: () => false,
      isRepliable: () => true,
      deferred: true,
      replied: false,
      followUp: vi.fn(async () => undefined),
    });

    await handler.handle(quickBtn);
    const after = repo.getItemById(item.id)!;
    expect(after.lockOwnerId).toBeNull();
  });
});
