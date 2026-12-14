import { describe, expect, it, vi } from 'vitest';
import { PermissionsBitField } from 'discord.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { HubRepository } from '../src/db/repositories.js';
import { GameArcadeController, QUIZ_BANK, SHIRITORI_ROUNDS } from '../src/discord/game-arcade.js';
import { DiscordInteractionHandler } from '../src/discord/interactions.js';
import { createLogger } from '../src/logger.js';

function makeGameEnv(randSeq: number[] = [0.2]) {
  const db = openDatabase(':memory:');
  const config = loadConfig({
    DISCORD_TOKEN: '',
    ADMIN_CONTROL_CHANNEL_ID: '100',
    ADMIN_QUEUE_CHANNEL_ID: '200',
    ADMIN_LOGS_CHANNEL_ID: '300',
    SUPER_ADMIN_ROLE_ID: '400',
    MODERATOR_ROLE_ID: '500',
    ENCRYPTION_KEY: 'b'.repeat(64),
    ALLOW_INSECURE_DEFAULTS: 'true',
  });
  const repo = new HubRepository(db, config.ENCRYPTION_KEY);
  let idx = 0;
  const fixedNow = new Date('2026-12-15T10:00:00+07:00');
  const controller = new GameArcadeController({
    config,
    repo,
    now: () => fixedNow,
    random: () => {
      const v = randSeq[idx % randSeq.length] ?? 0.2;
      idx += 1;
      return v;
    },
  });
  return { db, config, repo, controller };
}

function makeMemberInteraction(overrides: Record<string, unknown> = {}): any {
  const replies: any[] = [];
  const updates: any[] = [];
  return {
    channelId: '1582080861400993895', // #kawaragi-arcade (public channel)
    user: { id: '777001', username: 'KawaragiFan' },
    member: {
      roles: [],
      permissions: new PermissionsBitField(0n),
    },
    isChatInputCommand: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isChannelSelectMenu: () => false,
    isRoleSelectMenu: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,
    reply: vi.fn(async (p) => { replies.push(p); return p; }),
    update: vi.fn(async (p) => { updates.push(p); return p; }),
    _replies: replies,
    _updates: updates,
    ...overrides,
  };
}

describe('GameArcadeController — /game Japanese Arcade & JP-RPG', () => {
  it('blocks /game inside BOT ADMIN channels but allows any regular member in public/game channels', async () => {
    const { controller } = makeGameEnv();

    const inAdmin = makeMemberInteraction({ channelId: '100' });
    await controller.handleSlashGame(inAdmin);
    expect(inAdmin.reply).toHaveBeenCalledTimes(1);
    expect(String(inAdmin._replies[0].content)).toContain('hanya bisa dimainkan');

    const inArcade = makeMemberInteraction({ channelId: '1582080861400993895' });
    await controller.handleSlashGame(inArcade);
    expect(inArcade.reply).toHaveBeenCalledTimes(1);
    expect(inArcade._replies[0].embeds).toHaveLength(1);
    expect(inArcade._replies[0].components).toHaveLength(2);
  });

  it('prevents another user from clicking someone else game buttons', async () => {
    const { controller } = makeGameEnv();
    const intruder = makeMemberInteraction({
      user: { id: '888999', username: 'Intruder' },
      customId: 'game:777001:daily',
    });
    const handled = await controller.handleButton(intruder);
    expect(handled).toBe(true);
    expect(intruder.reply).toHaveBeenCalledTimes(1);
    expect(String(intruder._replies[0].content)).toContain('milik member lain');
  });

  it('awards Omikuji & Daily Gacha once per WIB day and enforces cooldown', async () => {
    const { controller, repo } = makeGameEnv([0.0, 0.0]); // Daikichi + SSR pull
    const first = makeMemberInteraction({ customId: 'game:777001:daily' });
    await controller.handleButton(first);
    const p1 = repo.getOrCreateGamePlayer('777001', 'KawaragiFan');
    expect(p1.streak).toBe(1);
    expect(p1.yen).toBeGreaterThan(150);
    expect(p1.gachaItems).toHaveLength(1);

    const yenAfterFirst = p1.yen;
    const second = makeMemberInteraction({ customId: 'game:777001:daily' });
    await controller.handleButton(second);
    const p2 = repo.getOrCreateGamePlayer('777001', 'KawaragiFan');
    expect(p2.yen).toBe(yenAfterFirst);
    expect(second._updates[0].embeds[0].toJSON().title).toContain('Sudah Ditarik');
  });

  it('handles Quiz JP and Shiritori scoring & rewards cleanly', async () => {
    const { controller, repo } = makeGameEnv([0.1]);

    // Quiz correct answer
    const q = QUIZ_BANK[0]!;
    const quizBtn = makeMemberInteraction({ customId: `game:777001:quiz_ans:0:${q.answerIdx}` });
    await controller.handleButton(quizBtn);
    expect(repo.getOrCreateGamePlayer('777001', 'KawaragiFan').quizScore).toBe(1);

    // Shiritori correct then wrong (resets streak)
    const r = SHIRITORI_ROUNDS[0]!;
    const shiriOk = makeMemberInteraction({ customId: `game:777001:shiri_ans:0:${r.correctIdx}` });
    await controller.handleButton(shiriOk);
    expect(repo.getOrCreateGamePlayer('777001', 'KawaragiFan').shiritoriStreak).toBe(1);

    const wrongIdx = (r.correctIdx + 1) % 4;
    const shiriWrong = makeMemberInteraction({ customId: `game:777001:shiri_ans:0:${wrongIdx}` });
    await controller.handleButton(shiriWrong);
    expect(repo.getOrCreateGamePlayer('777001', 'KawaragiFan').shiritoriStreak).toBe(0);
  });

  it('runs persistent JP-RPG exploration, turn-based combat, victory, shop purchase, and leaderboard', async () => {
    const { controller, repo } = makeGameEnv([0.5, 0.0, 0.1, 0.5]); // 0.5 skips treasure -> Tanuki battle

    // Start explore -> spawns battle
    const explore = makeMemberInteraction({ customId: 'game:777001:rpg_explore' });
    await controller.handleButton(explore);
    let p = repo.getOrCreateGamePlayer('777001', 'KawaragiFan');
    expect(p.activeBattle).not.toBeNull();

    // Attack with Spirit Skill & normal attacks until victory
    for (let turn = 0; turn < 10; turn += 1) {
      p = repo.getOrCreateGamePlayer('777001', 'KawaragiFan');
      if (!p.activeBattle) break;
      const act = p.activeBattle.skillCd === 0 ? 'skill' : 'attack';
      await controller.handleButton(makeMemberInteraction({ customId: `game:777001:rpg_act:${act}` }));
    }

    p = repo.getOrCreateGamePlayer('777001', 'KawaragiFan');
    expect(p.activeBattle).toBeNull();
    expect(p.monstersDefeated).toBeGreaterThanOrEqual(1);

    // Shop purchase (buy Wakizashi after giving Yen)
    p.yen = 500;
    repo.saveGamePlayer(p);
    const buy = makeMemberInteraction({ customId: 'game:777001:rpg_buy:wakizashi' });
    await controller.handleButton(buy);
    p = repo.getOrCreateGamePlayer('777001', 'KawaragiFan');
    expect(p.weapon).toContain('Wakizashi');
    expect(p.yen).toBe(250);

    // Leaderboard
    const lb = makeMemberInteraction({ customId: 'game:777001:lb:yen' });
    await controller.handleButton(lb);
    expect(lb._updates[0].embeds[0].toJSON().description).toContain('KawaragiFan');
  });

  it('isolates RBAC: regular member can run /game via DiscordInteractionHandler while still blocked from /hub', async () => {
    const { config, repo } = makeGameEnv();
    const handler = new DiscordInteractionHandler({
      config,
      repo,
      vault: {} as any,
      dispatcher: {} as any,
      traffic: {} as any,
      digest: {} as any,
      scheduler: {} as any,
      worker: {} as any,
      dashboard: {} as any,
      logger: createLogger('silent'),
      postLogMessage: vi.fn(async () => undefined),
    });

    const gameCmd = makeMemberInteraction({
      commandName: 'game',
      isChatInputCommand: () => true,
      options: { getSubcommand: () => null },
    });
    await handler.handle(gameCmd);
    expect(gameCmd.reply).toHaveBeenCalledTimes(1);
    expect(gameCmd._replies[0].embeds[0].toJSON().title).toContain('Kawaragi Arcade');

    const hubCmd = makeMemberInteraction({
      commandName: 'hub',
      isChatInputCommand: () => true,
      options: { getSubcommand: () => null },
    });
    await handler.handle(hubCmd);
    expect(hubCmd.reply).toHaveBeenCalledTimes(1);
    expect(hubCmd._replies[0].embeds).toBeUndefined();
    expect(String(hubCmd._replies[0].content)).toMatch(/ditolak|izin|channel/i);
  });
});
