import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { assertSecureConfig, loadConfig } from './config.js';
import { WaDebounceBuffer } from './core/debounce.js';
import { DigestService } from './core/digest.js';
import { DispatcherService } from './core/dispatcher.js';
import { AdaptiveScheduler } from './core/scheduler.js';
import { TrafficController } from './core/traffic-controller.js';
import { openDatabase } from './db/database.js';
import { HubRepository } from './db/repositories.js';
import { DiscordAdminBot } from './discord/bot.js';
import { createLogger } from './logger.js';
import { buildLocalApiServer } from './api-local/server.js';
import { WaBaileysIngestor } from './plugins/ingestors/wa-baileys.js';
import { PythonWorkerClient } from './plugins/ingestors/worker-bridge.js';
import { DiscordWebhookPublisher } from './plugins/publishers/discord-webhook.js';
import { OutboundWebhookPublisher } from './plugins/publishers/outbound-webhook.js';
import { LocalVaultStorage } from './plugins/storage/local-vault.js';
import { MediaVaultService } from './vault/media-vault.js';

function initEnvironment(): void {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  if (
    path.resolve(process.cwd()) === path.join(repoRoot, 'apps', 'core') &&
    fs.existsSync(path.join(repoRoot, 'pnpm-workspace.yaml'))
  ) {
    process.chdir(repoRoot);
  }

  dotenv.config();
  const rootEnvPath = path.join(repoRoot, '.env');
  if (path.resolve(process.cwd()) !== repoRoot && fs.existsSync(rootEnvPath)) {
    dotenv.config({ path: rootEnvPath });
  }
}

async function main() {
  initEnvironment();
  const config = loadConfig();
  assertSecureConfig(config);
  const logger = createLogger(config.LOG_LEVEL);

  process.on('unhandledRejection', (err) => {
    logger.error({ err }, 'Unhandled promise rejection');
  });

  const db = openDatabase(config.DATABASE_PATH);
  const repo = new HubRepository(db, config.ENCRYPTION_KEY);
  const storage = new LocalVaultStorage(config.VAULT_DIR);
  const vault = new MediaVaultService({
    storage,
    repo,
    logger,
    retentionDays: config.DEFAULT_RETENTION_DAYS,
    maxVaultGb: config.DEFAULT_MAX_VAULT_GB,
    discordMaxUploadMb: config.DISCORD_MAX_UPLOAD_MB,
    maxDownloadMb: config.MAX_MEDIA_DOWNLOAD_MB,
    allowPrivateUrls: config.ALLOW_PRIVATE_WEBHOOKS,
    workerTmpDir: config.WORKER_TMP_DIR,
  });

  const dispatcher = new DispatcherService(repo, logger, {
    throttleMs: config.DISPATCH_THROTTLE_MS,
    backgroundRetries: true,
  });

  const traffic = new TrafficController(repo, vault, dispatcher, logger, {
    catchupAutoLimit: config.CATCHUP_AUTO_LIMIT,
    catchupMaxItems: config.CATCHUP_MAX_ITEMS,
  });

  const digest = new DigestService(repo, traffic);
  const worker = new PythonWorkerClient(config.WORKER_BASE_URL, config.WORKER_SHARED_SECRET);

  const waDebounce = new WaDebounceBuffer({
    debounceMs: config.WA_DEBOUNCE_MS,
    maxWaitMs: config.WA_DEBOUNCE_MAX_MS,
    onFlush: async (merged) => {
      const target = merged.targetId ? repo.getTargetById(merged.targetId) : null;
      if (target && !target.isSeeded) {
        await traffic.handlePollBatch(target, [merged]);
      } else {
        await traffic.ingestItem(merged);
      }
    },
    onError: (err) => logger.error({ err }, 'WA debounce flush error'),
  });

  const waIngestor = config.WA_ENABLED
    ? new WaBaileysIngestor({
        authDir: config.WA_AUTH_DIR,
        repo,
        debounceBuffer: waDebounce,
        logger,
      })
    : undefined;

  const scheduler = new AdaptiveScheduler({
    repo,
    worker,
    traffic,
    dispatcher,
    digest,
    vault,
    waIngestor,
    backupDir: config.BACKUP_DIR,
    logger,
  });

  const bot = new DiscordAdminBot({
    config,
    repo,
    vault,
    dispatcher,
    traffic,
    digest,
    scheduler,
    worker,
    waIngestor,
    logger,
  });

  dispatcher.registerPublisher(
    new DiscordWebhookPublisher(repo, vault, (hookInput) => bot.handlePostPublishDiscordHook(hookInput)),
  );
  dispatcher.registerPublisher(
    new OutboundWebhookPublisher(repo, vault, { allowPrivateUrls: config.ALLOW_PRIVATE_WEBHOOKS }),
  );

  dispatcher.onDeadLetter((job, item, dest) => bot.postDlqCard(job, item, dest));
  traffic.onQueueReview((item, assets, rules) => bot.postQueueCard(item, assets, rules));
  traffic.onCatchupAlert((target, total, capped) =>
    bot.postAlertLog(
      `⚠️ Catch-Up Pasca-Offline (${target.displayName})`,
      `Ditemukan ${total} konten baru. Dibatasi menjadi ${capped} konten terbaru dan diarahkan ke \`#admin-queue\` agar tidak spam.`,
    ),
  );
  scheduler.onSystemAlert((title, msg) => bot.postAlertLog(title, msg));
  scheduler.onDashboardRefresh(() => bot.dashboard.refreshPinnedDashboard());

  const localApi = buildLocalApiServer({
    repo,
    vault,
    traffic,
    logger,
    apiKey: config.LOCAL_API_KEY,
    isDiscordReady: () => bot.client.isReady(),
  });
  await localApi.listen({
    host: config.LOCAL_API_HOST,
    port: config.LOCAL_API_PORT,
  });
  logger.info(
    { host: config.LOCAL_API_HOST, port: config.LOCAL_API_PORT },
    'Local-Only Internal API listening',
  );

  await bot.start();
  scheduler.start();

  if (waIngestor) {
    waIngestor.onAlert(async (alert) => {
      await bot.postAlertLog(alert.title, alert.message, alert.qrPngBuffer);
    });
    try {
      await waIngestor.start();
    } catch (err) {
      logger.error({ err }, 'WA Baileys failed to start; Discord Bot & Local API remain active');
    }
  }

  const shutdown = async () => {
    logger.info('Shutting down Keigo Content Hub...');
    scheduler.stop();
    dispatcher.stop();
    if (waIngestor) await waIngestor.stop();
    await bot.stop();
    await localApi.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
