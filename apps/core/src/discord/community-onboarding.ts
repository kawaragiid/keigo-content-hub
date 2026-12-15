import {
  GuildMember,
  MessageFlags,
  type ButtonInteraction,
} from 'discord.js';
import type { AppLogger } from '../logger.js';

const MEMBER_ROLE_ID = '1215549795041681408';

interface RoleOption {
  roleId: string;
  label: string;
}

const EXCLUSIVE_GROUPS: Record<string, Record<string, RoleOption>> = {
  bias: {
    soya: { roleId: '1215567239475109939', label: '⭐ Soya' },
    hinata: { roleId: '1215567313118564362', label: '🐥 Hinata' },
  },
  lang: {
    id: { roleId: '1582069176720302122', label: '🇮🇩 Indo' },
    en: { roleId: '1582069179249459313', label: '🇬🇧 English' },
    jp: { roleId: '1582069181216460942', label: '🇯🇵 日本語' },
  },
};

const TOGGLE_ROLES: Record<string, RoleOption> = {
  dorama: { roleId: '1582069182957228104', label: '🎬 Dorama Ping' },
  event: { roleId: '1582069184957784134', label: '🎉 Event Ping' },
};

/**
 * Handles public onboarding verification (`onboard:*`) and single-choice /
 * toggle self-role buttons (`rolepick:*`) outside admin channels.
 */
export class CommunityOnboardingController {
  constructor(private readonly logger: AppLogger) {}

  async handleButton(i: ButtonInteraction): Promise<boolean> {
    const id = i.customId;
    if (!id.startsWith('onboard:') && !id.startsWith('rolepick:')) {
      return false;
    }

    if (!i.guild) {
      await i.reply({
        content: 'Tombol ini hanya bisa digunakan di dalam server.',
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const member =
      i.member instanceof GuildMember
        ? i.member
        : await i.guild.members.fetch(i.user.id).catch(() => null);

    if (!member) {
      await i.reply({
        content: 'Gagal membaca data member. Coba ulangi sebentar lagi ya.',
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (id === 'onboard:accept_rules') {
      await this.handleAcceptRules(i, member);
      return true;
    }

    if (id.startsWith('rolepick:')) {
      await this.handleRolePick(i, member, id);
      return true;
    }

    return false;
  }

  private async handleAcceptRules(i: ButtonInteraction, member: GuildMember): Promise<void> {
    await i.deferReply({ flags: MessageFlags.Ephemeral });

    const alreadyMember = member.roles.cache.has(MEMBER_ROLE_ID);
    if (!alreadyMember) {
      await member.roles.add(MEMBER_ROLE_ID, 'Accepted KAWARAGI GROUP rules');
      this.logger.info({ userId: member.id, tag: member.user.tag }, 'Member verified via #rules');
    }

    const header = alreadyMember
      ? '✅ **Akunmu sudah terverifikasi (`Member`)!**'
      : '🎉 **Selamat! Akses penuh KAWARAGI GROUP sudah terbuka!**';

    await i.editReply({
      content: [
        header,
        '*Welcome aboard! All community channels are now unlocked for you.*',
        '',
        '**✨ Lanjut ke 2 langkah santai berikutnya:**',
        '2️⃣ Pilih role Bias (1 pilihan), Bahasa (1 pilihan), & Ping di <#1215565884853198848>',
        '3️⃣ Kenalan yuk dengan member lain di <#1215550785400733746> atau langsung nongkrong di <#1215505387587899428>!',
      ].join('\n'),
    });
  }

  private async handleRolePick(
    i: ButtonInteraction,
    member: GuildMember,
    customId: string,
  ): Promise<void> {
    const [, group, choice] = customId.split(':');
    await i.deferReply({ flags: MessageFlags.Ephemeral });

    if (group === 'ping') {
      const opt = TOGGLE_ROLES[choice ?? ''];
      if (!opt) {
        await i.editReply({ content: 'Pilihan role tidak dikenal.' });
        return;
      }
      const hasRole = member.roles.cache.has(opt.roleId);
      if (hasRole) {
        await member.roles.remove(opt.roleId, 'User toggled ping role off');
        await i.editReply({
          content: `🔕 Role **${opt.label}** dilepas! Klik lagi kapan saja kalau mau aktifkan ulang.`,
        });
      } else {
        await member.roles.add(opt.roleId, 'User toggled ping role on');
        await i.editReply({
          content: `🔔 Role **${opt.label}** aktif! Kamu bakal dapat notif saat ada update.`,
        });
      }
      return;
    }

    const groupOptions = EXCLUSIVE_GROUPS[group ?? ''];
    const selected = groupOptions?.[choice ?? ''];
    if (!groupOptions || !selected) {
      await i.editReply({ content: 'Pilihan role tidak dikenal.' });
      return;
    }

    const hasSelected = member.roles.cache.has(selected.roleId);
    if (hasSelected) {
      await member.roles.remove(selected.roleId, `User deselected ${group} role`);
      await i.editReply({
        content: `🔄 Role **${selected.label}** dilepas. Klik tombol pilihanmu kapan saja kalau mau pasang lagi!`,
      });
      return;
    }

    const otherRoleIds = Object.values(groupOptions)
      .map((o) => o.roleId)
      .filter((rid) => rid !== selected.roleId && member.roles.cache.has(rid));

    const removedLabels = Object.values(groupOptions)
      .filter((o) => otherRoleIds.includes(o.roleId))
      .map((o) => o.label);

    if (otherRoleIds.length > 0) {
      await member.roles.remove(otherRoleIds, `Exclusive ${group} role swap`);
    }
    await member.roles.add(selected.roleId, `Selected ${group} role`);

    const swapNote =
      removedLabels.length > 0
        ? ` *(otomatis mengganti ${removedLabels.join(', ')})*`
        : '';

    await i.editReply({
      content: `✅ Role **${selected.label}** dipasang!${swapNote}\n*Mau ganti lagi nanti? Tinggal klik tombol pilihan lain di atas.*`,
    });
  }
}
