import { z } from 'zod';

const boolEnv = (defaultVal: string) =>
  z
    .string()
    .optional()
    .default(defaultVal)
    .transform((v) => v.toLowerCase() !== 'false' && v !== '0');

const envSchema = z.object({
  DISCORD_TOKEN: z.string().optional().default(''),
  DISCORD_CLIENT_ID: z.string().optional().default(''),
  DISCORD_GUILD_ID: z.string().optional().default(''),

  ADMIN_CONTROL_CHANNEL_ID: z.string().optional().default(''),
  ADMIN_QUEUE_CHANNEL_ID: z.string().optional().default(''),
  ADMIN_LOGS_CHANNEL_ID: z.string().optional().default(''),

  SUPER_ADMIN_ROLE_ID: z.string().optional().default(''),
  MODERATOR_ROLE_ID: z.string().optional().default(''),

  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY harus berupa 64 karakter hex (32 byte)')
    .optional()
    .default('1111111111111111111111111111111111111111111111111111111111111111'),

  DATABASE_PATH: z.string().default('./data/bot.db'),
  VAULT_DIR: z.string().default('./data/vault'),
  WA_AUTH_DIR: z.string().default('./data/wa-auth'),
  BACKUP_DIR: z.string().default('./data/backups'),
  WORKER_TMP_DIR: z.string().default('./data/tmp'),

  DEFAULT_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(21),
  DEFAULT_MAX_VAULT_GB: z.coerce.number().min(0.1).max(1000).default(10),
  DISCORD_MAX_UPLOAD_MB: z.coerce.number().min(1).max(500).default(10),
  MAX_MEDIA_DOWNLOAD_MB: z.coerce.number().min(1).max(500).default(50),

  WORKER_BASE_URL: z.string().url().default('http://127.0.0.1:8787'),
  WORKER_SHARED_SECRET: z.string().default('dev-worker-secret'),

  LOCAL_API_HOST: z.string().default('127.0.0.1'),
  LOCAL_API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOCAL_API_KEY: z.string().default('dev-local-api-key'),

  WA_DEBOUNCE_MS: z.coerce.number().int().min(100).max(120000).default(18000),
  WA_DEBOUNCE_MAX_MS: z.coerce.number().int().min(500).max(300000).default(45000),

  CATCHUP_AUTO_LIMIT: z.coerce.number().int().min(1).max(100).default(3),
  CATCHUP_MAX_ITEMS: z.coerce.number().int().min(1).max(200).default(10),

  DISPATCH_THROTTLE_MS: z.coerce.number().int().min(0).max(60000).default(2500),

  WA_ENABLED: boolEnv('true'),
  ALLOW_PRIVATE_WEBHOOKS: boolEnv('false'),
  ALLOW_INSECURE_DEFAULTS: boolEnv('false'),

  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return envSchema.parse(env);
}

const WEAK_HEX_RE = /^([0-9a-f])\1{63}$/i;

function isWeakSecret(val: string): boolean {
  const lower = val.trim().toLowerCase();
  return (
    lower.length < 16 ||
    lower.startsWith('dev-') ||
    lower.startsWith('change_this') ||
    lower === 'changeme'
  );
}

export function assertSecureConfig(config: AppConfig, env: NodeJS.ProcessEnv = process.env): void {
  const isProdLike = Boolean(config.DISCORD_TOKEN.trim()) || env.NODE_ENV === 'production';
  if (!isProdLike || config.ALLOW_INSECURE_DEFAULTS) {
    return;
  }

  const problems: string[] = [];
  if (WEAK_HEX_RE.test(config.ENCRYPTION_KEY)) {
    problems.push('ENCRYPTION_KEY masih memakai nilai default/lemah (buat 32-byte random hex).');
  }
  if (isWeakSecret(config.WORKER_SHARED_SECRET)) {
    problems.push('WORKER_SHARED_SECRET masih default/terlalu pendek (minimal 16 karakter acak).');
  }
  if (isWeakSecret(config.LOCAL_API_KEY)) {
    problems.push('LOCAL_API_KEY masih default/terlalu pendek (minimal 16 karakter acak).');
  }

  if (problems.length > 0) {
    throw new Error(`Konfigurasi keamanan belum siap:\n- ${problems.join('\n- ')}`);
  }
}
