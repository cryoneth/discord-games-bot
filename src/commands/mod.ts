import { ChannelType, InteractionContextType, MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { gameInfo, type GameId } from '../shared/protocol.js';
import { runningDuels } from '../games/duel.js';
import type { ChannelSessions } from '../games/sessions.js';
import { isModerator } from '../moderation.js';
import type { ChessService } from '../activity/chess/service.js';

export interface Activities {
  activities(guildId: string): { channelId: string | null; game: GameId | null; host: string | null; online: number }[];
  stopActivities(guildId: string, channelId: string | null, text: string): number;
  skipActivity(guildId: string, channelId: string, userId: string): 'skipped' | 'nothing' | 'none';
  removeFromActivities(guildId: string, userId: string): string[];
  allowInActivities(guildId: string, userId: string): boolean;
}

interface Deps {
  sessions: ChannelSessions;
  web: Activities;
  chess?: ChessService;
}

const GAME_CHANNELS = [
  ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildStageVoice, ChannelType.GuildAnnouncement, ChannelType.PublicThread, ChannelType.PrivateThread,
] as const;

// No default member permissions: mod roles don't need Manage Server, so the check happens when it runs.
export const modCommand = new SlashCommandBuilder()
  .setName('mod')
  .setDescription('Moderator tools: see, skip and stop any game, or remove a player (moderators only)')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('games').setDescription('List every game running on this server'))
  .addSubcommand((s) =>
    s
      .setName('skip')
      .setDescription('Skip the current round, turn or drawing when people aren’t playing')
      .addChannelOption((o) => o.setName('channel').setDescription('Where the game is running (default: this channel)').addChannelTypes(...GAME_CHANNELS)),
  )
  .addSubcommand((s) =>
    s
      .setName('remove')
      .setDescription('Take a player out of the games they’re in')
      .addUserOption((o) => o.setName('player').setDescription('Who to remove').setRequired(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('let-back')
      .setDescription('Let a removed player join again')
      .addUserOption((o) => o.setName('player').setDescription('Who to let back in').setRequired(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('stop')
      .setDescription('Stop every game in a channel, including a voice channel Activity')
      .addChannelOption((o) =>
        o
          .setName('channel')
          .setDescription('Where to stop games (default: this channel)')
          .addChannelTypes(...GAME_CHANNELS),
      ),
  )
  .addSubcommand((s) => s.setName('stop-all').setDescription('Stop every game on this server'));

const ephemeral = { flags: MessageFlags.Ephemeral } as const;

export async function handleMod(interaction: ChatInputCommandInteraction, deps: Deps): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId || !isModerator(interaction)) {
    await interaction.reply({ content: 'Only moderators can use this.', ...ephemeral });
    return;
  }
  const sub = interaction.options.getSubcommand();

  if (sub === 'games') {
    const lines: string[] = [];
    for (const [channelId, g] of deps.sessions.inGuild(guildId)) lines.push(`• **${g.game}** in <#${channelId}>, started by <@${g.ownerId}>`);
    for (const d of runningDuels) if (d.guildId === guildId) lines.push(`• **${d.title}** in <#${d.channelId}>: <@${d.players[0]}> vs <@${d.players[1]}>`);
    for (const a of deps.web.activities(guildId)) {
      const where = a.channelId ? `<#${a.channelId}>` : 'a voice channel';
      const what = a.game ? gameInfo(a.game).name : 'picking a game';
      lines.push(`• **Activity** in ${where}: ${what}, ${a.online} here${a.host ? `, host <@${a.host}>` : ''}`);
    }
    for (const g of deps.chess?.liveGames(guildId) ?? []) {
      lines.push(`• **Chess**${g.tourneyId ? ' (tournament)' : ''}: <@${g.white.id}> vs <@${g.black.id}>, ${g.tc}, move ${Math.ceil(g.plies / 2) || 1}`);
    }
    for (const t of deps.chess?.list(guildId) ?? []) {
      if (t.status !== 'finished') lines.push(`• **Chess tournament** ${t.name}: ${t.status === 'running' ? 'running' : `starts <t:${Math.floor(t.starts_at / 1000)}:R>`}`);
    }
    await interaction.reply({
      content: lines.length
        ? `**Running now**\n${lines.join('\n')}\n\nPeople not playing? \`/mod skip\` moves on and \`/mod remove\` takes someone out. Stop games with \`/mod stop\` or \`/mod stop-all\`. In an Activity, moderators also get **Skip**, **Take control** and **Stop game** buttons and a ✕ next to each player, and can abort or decide any chess game. Manage tournaments with \`/tournament edit\`, \`kick\` and \`remove\`.`
        : 'No games are running on this server.',
      ...ephemeral,
    });
    return;
  }

  if (sub === 'skip') return void (await skip(interaction, guildId, deps));
  if (sub === 'remove' || sub === 'let-back') return void (await removeOrAllow(interaction, guildId, deps, sub));

  const channelId = sub === 'stop' ? (interaction.options.getChannel('channel')?.id ?? interaction.channelId) : null;
  const inScope = (id: string) => channelId === null || id === channelId;
  let stopped = 0;
  for (const [id, g] of deps.sessions.inGuild(guildId)) {
    if (!inScope(id)) continue;
    g.control.stop();
    stopped++;
  }
  for (const d of [...runningDuels]) {
    if (d.guildId !== guildId || !inScope(d.channelId)) continue;
    d.stop();
    stopped++;
  }
  stopped += deps.web.stopActivities(guildId, channelId, 'A moderator stopped the game.');
  if (channelId === null && deps.chess) {
    // stop-all also aborts chess games of players who aren't on a chess screen right now.
    for (const g of deps.chess.liveGames(guildId)) {
      deps.chess.decide(guildId, g.id, 'abort');
      stopped++;
    }
  }

  const where = channelId ? `in <#${channelId}>` : 'on this server';
  await interaction.reply({
    content: stopped ? `🛑 Stopped ${stopped} game${stopped === 1 ? '' : 's'} ${where}.` : `No games are running ${where}.`,
    ...ephemeral,
  });
}

async function skip(interaction: ChatInputCommandInteraction, guildId: string, deps: Deps): Promise<void> {
  const channelId = interaction.options.getChannel('channel')?.id ?? interaction.channelId;
  const lines: string[] = [];
  const chat = deps.sessions.get(channelId);
  if (chat && chat.guildId === guildId) {
    chat.control.skip();
    lines.push(`⏭️ Skipped ahead in **${chat.game}**.`);
  }
  const activity = deps.web.skipActivity(guildId, channelId, interaction.user.id);
  if (activity === 'skipped') lines.push('⏭️ Skipped the current turn in the Activity.');
  if (activity === 'nothing') lines.push('The Activity has no turn or round to skip right now.');
  if ([...runningDuels].some((d) => d.guildId === guildId && d.channelId === channelId)) {
    lines.push('Duels have no rounds to skip. Use `/mod stop`, or `/mod remove` with the player who left.');
  }
  await interaction.reply({ content: lines.length ? lines.join('\n') : `No game is running in <#${channelId}>.`, ...ephemeral });
}

async function removeOrAllow(interaction: ChatInputCommandInteraction, guildId: string, deps: Deps, sub: 'remove' | 'let-back'): Promise<void> {
  const user = interaction.options.getUser('player', true);
  if (sub === 'let-back') {
    let found = deps.web.allowInActivities(guildId, user.id);
    for (const [, g] of deps.sessions.inGuild(guildId)) if (g.control.allow(user.id)) found = true;
    await interaction.reply({ content: found ? `<@${user.id}> can join again.` : `<@${user.id}> isn't removed from any game.`, ...ephemeral });
    return;
  }
  const from: string[] = [];
  for (const [channelId, g] of deps.sessions.inGuild(guildId)) if (g.control.remove(user.id)) from.push(`**${g.game}** in <#${channelId}>`);
  // A duel can't go on with one player, so it ends unscored.
  for (const d of [...runningDuels]) {
    if (d.guildId !== guildId || !d.players.includes(user.id)) continue;
    d.stop();
    from.push(`**${d.title}** in <#${d.channelId}> (the duel is stopped)`);
  }
  from.push(...deps.web.removeFromActivities(guildId, user.id));
  await interaction.reply({
    content: from.length
      ? `Removed <@${user.id}> from ${from.join(', ')}. They can't rejoin until it's over. Undo with \`/mod let-back\`.`
      : `<@${user.id}> isn't playing anything I can remove them from. (Moderators can't be removed from an Activity.)`,
    ...ephemeral,
  });
}
