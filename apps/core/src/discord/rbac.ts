import { GuildMember, PermissionsBitField } from 'discord.js';
import type { AppConfig } from '../config.js';

export type AdminLevel = 'moderator' | 'super_admin';

export function isAdminChannel(channelId: string | null | undefined, config: AppConfig): boolean {
  if (!channelId) return false;
  const allowed = [
    config.ADMIN_CONTROL_CHANNEL_ID,
    config.ADMIN_QUEUE_CHANNEL_ID,
    config.ADMIN_LOGS_CHANNEL_ID,
  ].filter(Boolean);
  if (allowed.length === 0) return false; // fail closed if admin channels are unconfigured
  return allowed.includes(channelId);
}

export function getMemberAdminLevel(
  member: GuildMember | { roles?: { cache?: { has: (id: string) => boolean } }; permissions?: Readonly<PermissionsBitField> } | null | undefined,
  config: AppConfig,
): AdminLevel | null {
  if (!member) return null;
  const roles = (member as any).roles;
  const hasRole = (roleId: string): boolean => {
    if (!roleId) return false;
    if (Array.isArray(roles)) return roles.includes(roleId);
    return Boolean(roles?.cache?.has?.(roleId));
  };

  if (config.SUPER_ADMIN_ROLE_ID && hasRole(config.SUPER_ADMIN_ROLE_ID)) {
    return 'super_admin';
  }
  const perms = (member as any).permissions;
  if (perms && typeof perms.has === 'function' && perms.has(PermissionsBitField.Flags.Administrator)) {
    return 'super_admin';
  }
  if (config.MODERATOR_ROLE_ID && hasRole(config.MODERATOR_ROLE_ID)) {
    return 'moderator';
  }
  return null;
}

export function authorizeAdminAction(
  input: {
    channelId?: string | null;
    member?: any;
  },
  config: AppConfig,
  requiredLevel: AdminLevel,
): { ok: true; level: AdminLevel } | { ok: false; reason: string } {
  if (!isAdminChannel(input.channelId, config)) {
    return {
      ok: false,
      reason: 'Perintah dan kontrol admin hanya diizinkan di kategori channel Admin khusus.',
    };
  }
  const level = getMemberAdminLevel(input.member, config);
  if (!level) {
    return {
      ok: false,
      reason: 'Akses ditolak: Anda tidak memiliki role Super Admin atau Moderator.',
    };
  }
  if (requiredLevel === 'super_admin' && level !== 'super_admin') {
    return {
      ok: false,
      reason: 'Akses ditolak: Aksi ini khusus untuk **Super Admin**.',
    };
  }
  return { ok: true, level };
}
