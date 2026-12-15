import fs from 'node:fs';
import {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  makeWASocket,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import type {
  IngestorPlugin,
  NormalizedContent,
  NormalizedMediaInput,
  PluginHealth,
} from '@keigo/contracts';
import type { WaDebounceBuffer } from '../../core/debounce.js';
import type { HubRepository } from '../../db/repositories.js';
import type { AppLogger } from '../../logger.js';

export type WaAlertHandler = (input: {
  title: string;
  message: string;
  qrPngBuffer?: Buffer;
  pairingCode?: string;
}) => Promise<void>;

export function unwrapWaMessageContent(raw: WAMessage['message'] | undefined): WAMessage['message'] | undefined {
  let current: any = raw;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
    } else if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
    } else if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
    } else if (current.viewOnceMessageV2Extension?.message) {
      current = current.viewOnceMessageV2Extension.message;
    } else if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
    } else if (current.editedMessage?.message?.protocolMessage?.editedMessage) {
      current = current.editedMessage.message.protocolMessage.editedMessage;
    } else if (current.editedMessage?.message) {
      current = current.editedMessage.message;
    } else {
      break;
    }
  }
  return current;
}

export class WaBaileysIngestor implements IngestorPlugin {
  public readonly id = 'wa-baileys';
  public readonly name = 'WhatsApp Channel (Baileys)';

  private socket: WASocket | null = null;
  private contentHandler?: (content: NormalizedContent) => Promise<void>;
  private alertHandler?: WaAlertHandler;
  private status: 'disconnected' | 'connecting' | 'open' | 'logged_out' = 'disconnected';
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private latestQr: string | null = null;

  constructor(
    private readonly deps: {
      authDir: string;
      repo: HubRepository;
      debounceBuffer: WaDebounceBuffer;
      logger: AppLogger;
    },
  ) {}

  onContent(handler: (content: NormalizedContent) => Promise<void>): void {
    this.contentHandler = handler;
  }

  onAlert(handler: WaAlertHandler): void {
    this.alertHandler = handler;
  }

  getConnectionStatus(): string {
    return this.status;
  }

  async start(): Promise<void> {
    this.stopped = false;
    fs.mkdirSync(this.deps.authDir, { recursive: true });
    await this.connectSocket();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    await this.deps.debounceBuffer.flushAll();
    if (this.socket) {
      try {
        await this.socket.end(undefined);
      } catch {
        // ignore close error
      }
      this.socket = null;
    }
    this.status = 'disconnected';
  }

  async healthCheck(): Promise<PluginHealth> {
    return {
      ok: this.status === 'open',
      name: this.name,
      detail: `status=${this.status}, user=${this.socket?.user?.id ?? 'none'}`,
      checkedAt: new Date().toISOString(),
    };
  }

  async requestPairingCode(phoneNumberDigits: string): Promise<string> {
    if (!this.socket) {
      await this.start();
    }
    if (!this.socket) {
      throw new Error('Socket WA belum siap');
    }
    const cleanPhone = phoneNumberDigits.replace(/\D/g, '');
    if (cleanPhone.length < 8) {
      throw new Error('Nomor HP tidak valid (contoh format: 6281234567890)');
    }
    const code = await this.socket.requestPairingCode(cleanPhone);
    return code;
  }

  async getLatestQrPng(): Promise<Buffer | null> {
    if (!this.latestQr) return null;
    return QRCode.toBuffer(this.latestQr, { width: 320 });
  }

  private async connectSocket(): Promise<void> {
    if (this.stopped) return;
    this.status = 'connecting';

    const { state, saveCreds } = await useMultiFileAuthState(this.deps.authDir);
    const silentLogger = this.deps.logger.child({ module: 'baileys' }, { level: 'warn' });

    const sock = makeWASocket({
      auth: state,
      logger: silentLogger as any,
      browser: Browsers.ubuntu('Chrome'),
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    this.socket = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        this.latestQr = qr;
        if (this.alertHandler) {
          const qrPngBuffer = await QRCode.toBuffer(qr, { width: 320 }).catch(() => undefined);
          await this.alertHandler({
            title: 'WA Baileys Membutuhkan Login / Scan QR',
            message: 'Scan QR berikut atau jalankan `/account wa-pair phone:628xxxx` untuk Pairing Code 8 digit.',
            qrPngBuffer,
          });
        }
      }

      if (connection === 'open') {
        this.status = 'open';
        this.reconnectAttempt = 0;
        this.latestQr = null;
        this.deps.logger.info({ waUser: sock.user?.id }, 'WA Baileys connected');
        void this.subscribeAllEnabledChannels();
      } else if (connection === 'close') {
        const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;

        if (isLoggedOut) {
          this.status = 'logged_out';
          this.deps.logger.error('WA Baileys logged out; manual re-pair required');
          if (this.alertHandler) {
            await this.alertHandler({
              title: '⚠️ Sesi WhatsApp Terputus (Logged Out)',
              message:
                'Sesi WA Baileys keluar. Hapus folder `data/wa-auth` atau jalankan `/account wa-pair` untuk login ulang.',
            });
          }
          return;
        }

        this.status = 'disconnected';
        if (!this.stopped) {
          this.reconnectAttempt++;
          const backoffMs = Math.min(300_000, 5_000 * Math.pow(2, Math.min(this.reconnectAttempt - 1, 5)));
          this.deps.logger.warn({ statusCode, backoffMs }, 'WA Baileys disconnected, scheduling reconnect');
          if (this.reconnectAttempt === 3 && this.alertHandler) {
            await this.alertHandler({
              title: '⚠️ Koneksi WA Baileys Tidak Stabil',
              message: `Gagal reconnect 3x (status code: ${statusCode ?? 'unknown'}). Bot tetap mencoba reconnect otomatis.`,
            });
          }
          this.reconnectTimer = setTimeout(() => {
            void this.connectSocket();
          }, backoffMs);
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;
      if (this.deps.repo.isPlatformPaused('wa')) return;

      for (const msg of messages) {
        const jid = msg.key.remoteJid;
        if (!jid || !jid.endsWith('@newsletter')) continue;

        const target = this.deps.repo
          .listTargets('wa')
          .find((t) => t.isEnabled && t.identifier === jid);
        if (!target) continue;

        try {
          const normalized = await this.extractNewsletterMessage(msg, target.id, target.displayName, target.avatarUrl);
          if (normalized) {
            this.deps.debounceBuffer.push(normalized);
          }
        } catch (err) {
          this.deps.logger.error({ err, jid }, 'Failed processing WA Channel message');
        }
      }
    });
  }

  private async subscribeNewsletterJid(jid: string): Promise<void> {
    if (!this.socket || !jid.endsWith('@newsletter')) return;
    const sockAny = this.socket as any;
    if (typeof sockAny.newsletterSubscribeUpdates === 'function') {
      try {
        await sockAny.newsletterSubscribeUpdates(jid);
        this.deps.logger.info({ jid }, 'Subscribed to WA newsletter realtime updates');
      } catch (err) {
        this.deps.logger.debug({ err, jid }, 'newsletterSubscribeUpdates skipped');
      }
    }
  }

  private async subscribeAllEnabledChannels(): Promise<void> {
    const waTargets = this.deps.repo.listTargets('wa').filter((t) => t.isEnabled);
    for (const target of waTargets) {
      if (target.identifier.endsWith('@newsletter')) {
        await this.subscribeNewsletterJid(target.identifier);
      }
    }
  }

  async syncSingleTarget(
    targetId: number,
    handleBatch: (targetId: number, items: NormalizedContent[]) => Promise<void>,
  ): Promise<{ ok: boolean; message: string }> {
    if (!this.socket || this.status !== 'open') {
      return { ok: false, message: `WA Baileys belum terhubung (status: ${this.status}).` };
    }
    if (this.deps.repo.isPlatformPaused('wa')) {
      return { ok: false, message: 'Scraping WA sedang dijeda (paused).' };
    }

    const target = this.deps.repo.getTargetById(targetId);
    if (!target || target.platform !== 'wa') {
      return { ok: false, message: `Target WA #${targetId} tidak ditemukan.` };
    }

    try {
      let jid = target.identifier.trim();
      let displayName = target.displayName;
      if (!jid.includes('@newsletter') && jid.includes('whatsapp.com/channel/')) {
        const inviteCode = jid.split('whatsapp.com/channel/')[1]?.split(/[?/]/)[0];
        if (!inviteCode) {
          return { ok: false, message: 'Link WA Channel tidak valid (kode invite kosong).' };
        }
        const meta = await this.socket.newsletterMetadata('invite', inviteCode);
        if (!meta?.id) {
          return {
            ok: false,
            message: 'Gagal membaca metadata WA Channel dari link tersebut. Pastikan nomor WA sudah follow channel-nya.',
          };
        }
        jid = meta.id;
        displayName = meta.name ?? displayName;
        this.deps.repo.updateTarget(target.id, {
          identifier: meta.id,
          displayName,
        });
      }

      if (!jid.endsWith('@newsletter')) {
        return {
          ok: false,
          message: `Identifier WA harus berupa JID \`xxx@newsletter\` atau link \`https://whatsapp.com/channel/...\`.`,
        };
      }

      if (/^https?:\/\//i.test(displayName)) {
        try {
          const meta = await this.socket.newsletterMetadata('jid', jid);
          if (meta?.name) {
            displayName = meta.name;
            this.deps.repo.updateTarget(target.id, { displayName });
          }
        } catch {
          // ignore metadata refresh failure
        }
      }

      await this.subscribeNewsletterJid(jid);

      const rawMsgs = await this.socket.newsletterFetchMessages(jid, 5, 0, 0);
      const list: WAMessage[] = Array.isArray(rawMsgs) ? rawMsgs : [];
      const normalizedList: NormalizedContent[] = [];

      for (const msg of list) {
        const item = await this.extractNewsletterMessage(msg, target.id, displayName, target.avatarUrl);
        if (item) normalizedList.push(item);
      }

      if (normalizedList.length > 0) {
        await handleBatch(target.id, normalizedList);
      }

      return {
        ok: true,
        message: `WA Channel "${displayName}" (\`${jid}\`) tersinkron (${normalizedList.length} pesan dicek).`,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.deps.logger.warn({ err, target: target.identifier }, 'WA single target sync warning');
      return { ok: false, message: `Gagal sinkron WA Channel: ${errMsg}` };
    }
  }

  async syncSubscribedChannels(handleBatch: (targetId: number, items: NormalizedContent[]) => Promise<void>): Promise<void> {
    if (!this.socket || this.status !== 'open') return;
    if (this.deps.repo.isPlatformPaused('wa')) return;

    const waTargets = this.deps.repo.listTargets('wa').filter((t) => t.isEnabled);
    for (const target of waTargets) {
      await this.syncSingleTarget(target.id, handleBatch);
    }
  }

  async extractNewsletterMessage(
    msg: WAMessage,
    targetId: number,
    displayName: string,
    avatarUrl: string | null,
    maxDownloadBytes = 50 * 1024 * 1024,
    downloadFn: (m: WAMessage) => Promise<Buffer> = async (m) =>
      (await downloadMediaMessage(m, 'buffer', {})) as Buffer,
  ): Promise<NormalizedContent | null> {
    const content = unwrapWaMessageContent(msg.message);
    if (!content) return null;

    const msgId = msg.key.id ?? `${Date.now()}`;
    const tsSec = Number(msg.messageTimestamp ?? Math.floor(Date.now() / 1000));
    const publishedAt = new Date(tsSec * 1000).toISOString();

    let caption = '';
    const media: NormalizedMediaInput[] = [];

    const checkSizeOk = (rawLen: unknown): boolean => {
      const len = Number(rawLen ?? 0);
      return !Number.isFinite(len) || len <= maxDownloadBytes;
    };

    const unwrappedMsg = (content === msg.message ? msg : { ...msg, message: content }) as WAMessage;
    const safeDownload = async (): Promise<Buffer | null> => {
      try {
        return await downloadFn(unwrappedMsg);
      } catch (err) {
        this.deps.logger.warn({ err, msgId }, 'WA media download failed, falling back to caption');
        return null;
      }
    };

    if (content.conversation) {
      caption = content.conversation;
    } else if (content.extendedTextMessage?.text) {
      caption = content.extendedTextMessage.text;
    } else if (content.imageMessage) {
      caption = content.imageMessage.caption ?? '';
      if (checkSizeOk(content.imageMessage.fileLength)) {
        const buf = await safeDownload();
        if (buf) {
          media.push({
            type: 'image',
            filename: `wa_${msgId}.jpg`,
            mimeType: content.imageMessage.mimetype ?? 'image/jpeg',
            buffer: buf,
          });
        } else if (!caption.trim()) {
          caption = '[Foto WA Channel gagal diunduh sementara]';
        }
      }
    } else if (content.videoMessage) {
      caption = content.videoMessage.caption ?? '';
      if (checkSizeOk(content.videoMessage.fileLength)) {
        const buf = await safeDownload();
        if (buf) {
          media.push({
            type: 'video',
            filename: `wa_${msgId}.mp4`,
            mimeType: content.videoMessage.mimetype ?? 'video/mp4',
            buffer: buf,
          });
        } else if (!caption.trim()) {
          caption = '[Video WA Channel gagal diunduh sementara]';
        }
      } else {
        caption = `${caption}\n\n[Media video WA melebihi batas unduhan 50 MB]`.trim();
      }
    } else if (content.documentMessage) {
      caption = content.documentMessage.caption ?? content.documentMessage.title ?? '';
      if (checkSizeOk(content.documentMessage.fileLength)) {
        const buf = await safeDownload();
        if (buf) {
          media.push({
            type: 'document',
            filename: content.documentMessage.fileName ?? `wa_${msgId}.bin`,
            mimeType: content.documentMessage.mimetype ?? 'application/octet-stream',
            buffer: buf,
          });
        } else if (!caption.trim()) {
          caption = '[Dokumen WA Channel gagal diunduh sementara]';
        }
      } else {
        caption = `${caption}\n\n[Dokumen WA melebihi batas unduhan 50 MB]`.trim();
      }
    }

    if (!caption.trim() && media.length === 0) {
      return null;
    }

    return {
      platform: 'wa',
      contentType: 'wa_message',
      targetId,
      nativeId: msgId,
      authorName: displayName,
      authorAvatarUrl: avatarUrl,
      caption,
      sourceUrl: null,
      publishedAt,
      media,
    };
  }
}
