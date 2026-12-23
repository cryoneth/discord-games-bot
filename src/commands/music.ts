import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
} from 'discord.js';
import { MAX_QUERY, MAX_VOLUME, MIN_VOLUME, type LoopMode } from '../music/logic.js';
import { MUSIC_BUTTON_PREFIX, OFFLINE, type Caller, type MusicButton, type MusicService, type Reply } from '../music/service.js';
import { isModerator } from '../moderation.js';
import { log } from '../util/log.js';

// One command with subcommands: /play already opens the games Activity.
export const musicCommand = new SlashCommandBuilder()
  .setName('music')
  .setDescription('Play music in your voice channel from YouTube, SoundCloud and more')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('play')
      .setDescription('Play a song or playlist, or add it to the queue')
      .addStringOption((o) => o.setName('query').setDescription('Song name or link').setRequired(true).setMaxLength(MAX_QUERY)),
  )
  .addSubcommand((s) => s.setName('skip').setDescription('Skip to the next song (moderators)'))
  .addSubcommand((s) => s.setName('pause').setDescription('Pause the music (moderators)'))
  .addSubcommand((s) => s.setName('resume').setDescription('Resume the music (moderators)'))
  .addSubcommand((s) => s.setName('stop').setDescription('Stop, clear the queue and leave the voice channel (moderators)'))
  .addSubcommand((s) =>
    s
      .setName('queue')
      .setDescription("See what's playing and what's next")
      .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1)),
  )
  .addSubcommand((s) => s.setName('nowplaying').setDescription("Show what's playing, with controls"))
  .addSubcommand((s) =>
    s
      .setName('volume')
      .setDescription('Set the volume (moderators)')
      .addIntegerOption((o) => o.setName('level').setDescription(`${MIN_VOLUME}–${MAX_VOLUME}%`).setRequired(true).setMinValue(MIN_VOLUME).setMaxValue(MAX_VOLUME)),
  )
  .addSubcommand((s) =>
    s
      .setName('loop')
      .setDescription('Loop this song or the whole queue (moderators)')
      .addStringOption((o) =>
        o
          .setName('mode')
          .setDescription('Leave empty to switch to the next mode')
          .addChoices({ name: 'Off', value: 'off' }, { name: 'This song', value: 'track' }, { name: 'The queue', value: 'queue' }),
      ),
  )
  .addSubcommand((s) => s.setName('shuffle').setDescription('Shuffle the queue (moderators)'));

export const MUSIC_NOT_SET_UP = "🎵 Music isn't set up on this bot. The server admin can turn it on (see the README).";

/** Everyone can add songs and look at the queue; anything that changes playback is for moderators. */
const EVERYONE = new Set(['play', 'queue', 'nowplaying']);
export const MUSIC_MOD_ONLY = '🔒 Only moderators can control the music. You can add songs with `/music play`.';

function caller(i: ChatInputCommandInteraction | ButtonInteraction): Caller | null {
  if (!i.guild || !i.guildId) return null;
  return {
    guildId: i.guildId,
    userId: i.user.id,
    voiceChannelId: i.guild.voiceStates.cache.get(i.user.id)?.channelId ?? null,
    textChannelId: i.channelId,
  };
}

/** Why the bot can't join and play in that voice channel, or null if it can. */
export function joinProblem(guild: Guild, voiceChannelId: string): string | null {
  const channel = guild.channels.cache.get(voiceChannelId);
  const me = guild.members.me;
  if (!channel?.isVoiceBased() || !me) return "I can't see your voice channel.";
  const perms = channel.permissionsFor(me);
  const missing = (
    [
      [PermissionFlagsBits.ViewChannel, 'View Channel'],
      [PermissionFlagsBits.Connect, 'Connect'],
      [PermissionFlagsBits.Speak, 'Speak'],
    ] as const
  )
    .filter(([flag]) => !perms.has(flag))
    .map(([, name]) => name);
  if (missing.length) return `I can't play in <#${voiceChannelId}>. Ask a server manager to give me **${missing.join(', ')}** there.`;
  if (channel.userLimit && channel.members.size >= channel.userLimit && !perms.has(PermissionFlagsBits.MoveMembers)) return `<#${voiceChannelId}> is full.`;
  return null;
}

async function send(i: ChatInputCommandInteraction, r: Reply): Promise<void> {
  const flags = r.ephemeral ? MessageFlags.Ephemeral : undefined;
  if (i.deferred) {
    // A deferred reply's visibility is fixed: show errors to the caller only, as a follow-up.
    if (r.ephemeral) {
      await i.deleteReply().catch(() => {});
      await i.followUp({ content: r.content, flags: MessageFlags.Ephemeral });
    } else await i.editReply({ content: r.content });
  } else await i.reply({ content: r.content, flags });
}

export async function handleMusic(interaction: ChatInputCommandInteraction, music: MusicService | null): Promise<void> {
  if (!music) {
    await interaction.reply({ content: MUSIC_NOT_SET_UP, flags: MessageFlags.Ephemeral });
    return;
  }
  const c = caller(interaction);
  if (!c || !interaction.guild) return;
  const guild = interaction.guild;
  const sub = interaction.options.getSubcommand();
  if (!EVERYONE.has(sub) && !isModerator(interaction)) return send(interaction, { content: MUSIC_MOD_ONLY, ephemeral: true });
  switch (sub) {
    case 'play': {
      if (!music.available) return send(interaction, { content: OFFLINE, ephemeral: true });
      // Searching can take a few seconds.
      await interaction.deferReply();
      return send(interaction, await music.play(c, interaction.options.getString('query', true), (id) => joinProblem(guild, id)));
    }
    case 'skip':
      return send(interaction, await music.skip(c));
    case 'pause':
      return send(interaction, await music.setPaused(c, true));
    case 'resume':
      return send(interaction, await music.setPaused(c, false));
    case 'stop':
      return send(interaction, await music.stop(c));
    case 'queue':
      return send(interaction, music.queue(c.guildId, interaction.options.getInteger('page') ?? 1));
    case 'nowplaying': {
      const card = music.nowPlaying(c.guildId);
      if ('content' in card) return send(interaction, card);
      await interaction.reply(card);
      return;
    }
    case 'volume':
      return send(interaction, await music.setVolume(c, interaction.options.getInteger('level', true)));
    case 'loop':
      return send(interaction, await music.setLoop(c, interaction.options.getString('mode') as LoopMode | null));
    case 'shuffle':
      return send(interaction, await music.shuffle(c));
  }
}

const BUTTONS = new Set<MusicButton>(['toggle', 'skip', 'stop', 'loop']);

export function isMusicButton(customId: string): boolean {
  return customId.startsWith(MUSIC_BUTTON_PREFIX);
}

/** ⏯ ⏭ ⏹ 🔁 on a now-playing card, moderators only. Never throws. */
export async function handleMusicButton(interaction: ButtonInteraction, music: MusicService | null): Promise<void> {
  try {
    const which = interaction.customId.slice(MUSIC_BUTTON_PREFIX.length) as MusicButton;
    const c = caller(interaction);
    if (!music || !c || !BUTTONS.has(which)) {
      await interaction.reply({ content: music ? 'That button is out of date.' : MUSIC_NOT_SET_UP, flags: MessageFlags.Ephemeral });
      return;
    }
    if (!isModerator(interaction)) {
      await interaction.reply({ content: MUSIC_MOD_ONLY, flags: MessageFlags.Ephemeral });
      return;
    }
    const { card, reply } = await music.button(c, which);
    if (reply.ephemeral) await interaction.reply({ content: reply.content, flags: MessageFlags.Ephemeral });
    else if (card) await interaction.update(card);
    // Skip and stop: the card is replaced or closed by the player events; say who did it.
    else await interaction.reply({ content: `${reply.content} (<@${interaction.user.id}>)` });
  } catch (err) {
    log.warn('Music button failed', err);
    if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: 'Something went wrong. Please try again.', flags: MessageFlags.Ephemeral }).catch(() => {});
  }
}
