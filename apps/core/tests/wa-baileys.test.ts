import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger.js';
import { unwrapWaMessageContent, WaBaileysIngestor } from '../src/plugins/ingestors/wa-baileys.js';

describe('WaBaileysIngestor — WA Channel Resilience & Wrapper Unwrapping', () => {
  it('unwraps nested ephemeral, viewOnceV2, edited, and documentWithCaption messages', () => {
    const wrapped: any = {
      ephemeralMessage: {
        message: {
          viewOnceMessageV2: {
            message: {
              imageMessage: { caption: 'Foto Soya dari WA Channel', mimetype: 'image/jpeg' },
            },
          },
        },
      },
    };
    const unwrapped = unwrapWaMessageContent(wrapped);
    expect(unwrapped?.imageMessage?.caption).toBe('Foto Soya dari WA Channel');

    const edited: any = {
      editedMessage: {
        message: {
          protocolMessage: {
            editedMessage: {
              conversation: 'Teks WA yang diedit',
            },
          },
        },
      },
    };
    expect(unwrapWaMessageContent(edited)?.conversation).toBe('Teks WA yang diedit');
  });

  it('preserves caption instead of dropping the post when WA media CDN download fails', async () => {
    const ingestor = new WaBaileysIngestor({
      authDir: 'data/wa-auth',
      repo: {} as any,
      debounceBuffer: {} as any,
      logger: createLogger('silent'),
    });

    const msg: any = {
      key: { id: 'WA_IMG_FAIL_1', remoteJid: '120363405461540509@newsletter' },
      messageTimestamp: Math.floor(Date.now() / 1000),
      message: {
        imageMessage: {
          caption: 'Update Hinata hari ini!',
          mimetype: 'image/jpeg',
          fileLength: 102400,
        },
      },
    };

    const result = await ingestor.extractNewsletterMessage(
      msg,
      2,
      'Kawaragi WA',
      null,
      50 * 1024 * 1024,
      async () => {
        throw new Error('CDN 410 Gone');
      },
    );

    expect(result).not.toBeNull();
    expect(result?.caption).toBe('Update Hinata hari ini!');
    expect(result?.media).toHaveLength(0);
    expect(result?.nativeId).toBe('WA_IMG_FAIL_1');
  });
});
