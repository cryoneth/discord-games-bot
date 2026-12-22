import {
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type SlashCommandStringOption,
} from 'discord.js';
import type { ChessService } from '../activity/chess/service.js';
import { escapeMd, type SignupBoard, type SignupSource } from '../events/board.js';
import { EVENT_LIMITS, type EventChange, type EventInput, type EventService } from '../events/service.js';
import { isModerator } from '../moderation.js';
import type { EventRow } from '../store.js';
import { log } from '../util/log.js';
import { parseOffset, parseStart } from '../util/time.js';
import { GUIDE } from './menu.js';
import { findGame, suggestGames } from './meta.js';

const ephemeral = { flags: MessageFlags.Ephemeral } as const;
const ts = (ms: number, style = 'F') => `<t:${Math.floor(ms / 1000)}:${style}>`;
const COLOR = 0x57f287;

/** Games nobody would plan an event around: a single anonymous vote, or a ten-second duel. */
const NOT_PLANNED = new Set(['wouldyourather', 'reaction']);

/**
 * Every game in `/menu` except one-question votes, plus "anything" for a general game night
 * (first, so it's always among the 25 suggestions Discord shows).
 */
export const EVENT_GAME_CHOICES = [{ name: 'Anything / mixed games', value: 'other' }, ...GUIDE.filter((g) => !NOT_PLANNED.has(g.id)).map((g) => ({ name: g.name, value: g.id }))];

const gameName = (id: string) => GUIDE.find((g) => g.id === id)?.name ?? 'Game night';

/** How to get going once it starts. */
export function howToJoin(row: Pick<EventRow, 'game' | 'channel_id' | 'voice_channel_id'>): string {
  const g = GUIDE.find((e) => e.id === row.game);
  const vc = row.voice_channel_id ? `<#${row.voice_channel_id}>` : 'a voice channel';
  if (!g) return row.voice_channel_id ? `Meet in ${vc}.` : 'Meet in this channel.';
  if (g.kind === 'voice') return `Join ${vc}, open \`/play\` (or the 🚀 Activities button) and pick **${g.name}**.`;
  const command = g.start.split(' · ')[0];
  return `${g.kind === 'duel' ? 'Pair up and challenge each other' : 'Anyone can start it'} in <#${row.channel_id}> with ${command}.${row.voice_channel_id ? ` Hang out in ${vc}.` : ''}`;
}

function eventEmbed(row: EventRow, signups: number): EmbedBuilder {
  const status =
    row.status === 'scheduled' ? `Starts ${ts(row.starts_at)} (${ts(row.starts_at, 'R')})` : row.status === 'started' ? `**Started** ${ts(row.starts_at, 'R')}` : '**Cancelled**';
  const lines = [`🎮 **${gameName(row.game)}**`, status];
  if (row.voice_channel_id) lines.push(`🔊 <#${row.voice_channel_id}>`);
  if (row.note) lines.push('', escapeMd(row.note));
  lines.push('', `**How to join:** ${howToJoin(row)}`);
  return new EmbedBuilder()
    .setColor(row.status === 'cancelled' ? 0x99aab5 : COLOR)
    .setTitle(`📅 ${row.title}`)
    .setDescription(lines.join('\n'))
    .addFields({ name: 'Signed up', value: row.max_players ? `${signups}/${row.max_players}` : String(signups), inline: true })
    .setFooter(row.status === 'scheduled' ? { text: "Register below and I'll ping you when it starts." } : null);
}

/** Lets members sign up for events with the buttons on the announcement. */
export function eventSignupSource(events: EventService): SignupSource {
  const rowOf = (id: string) => events.byId(id);
  return {
    kind: 'event',
    item(id) {
      const row = rowOf(id);
      if (!row || row.status === 'cancelled') return null;
      return { scope: row.scope, channelId: row.channel_id, title: row.title, startsAt: row.starts_at, open: row.status === 'scheduled', ids: events.signups(id), max: row.max_players };
    },
    render(id) {
      const row = rowOf(id);
      return row ? eventEmbed(row, events.signups(id).length) : null;
    },
    join: (scope, id, userId) => events.join(scope, id, userId),
    leave: (scope, id, userId) => events.leave(scope, id, userId),
    upcoming: () => events.scheduled().map((r) => ({ id: r.id, startsAt: r.starts_at })),
  };
}

/** Keeps announcements current and pings signed-up players when an event starts or is cancelled. */
export function eventAnnouncer(board: () => SignupBoard) {
  return (ev: EventChange) => {
    const { row } = ev;
    void (async () => {
      const b = board();
      if (ev.kind === 'changed') b.refresh('event', row.id);
      else if (ev.kind === 'started') {
        await b.close('event', row.id, eventEmbed(row, ev.ids.length));
        if (!ev.late) await b.ping(row.channel_id, `🎮 **${escapeMd(row.title)}** is starting now! ${howToJoin(row)}`, ev.ids);
      } else if (ev.kind === 'cancelled') {
        await b.close('event', row.id, eventEmbed(row, ev.ids.length));
        if (ev.ids.length) await b.ping(row.channel_id, `📅 **${escapeMd(row.title)}** was cancelled by a moderator.`, ev.ids);
      }
    })().catch((err) => log.warn('Could not update an event announcement', err));
  };
}

const eventOption = (required: boolean) => (o: SlashCommandStringOption) =>
  o.setName('event').setDescription(required ? 'Start typing the event name' : 'Which event (default: the next one)').setRequired(required).setAutocomplete(true);
const startOption = (o: SlashCommandStringOption, required: boolean) =>
  o.setName('start').setDescription('When: "in 2h", "18:30", "2026-12-01 18:30" or "now" (UTC unless you set utc_offset)').setRequired(required);
const offsetOption = (o: SlashCommandStringOption) => o.setName('utc_offset').setDescription('Your time zone for the start time, e.g. +1, -5 or +5:30 (default: UTC)');
const gameOption = (o: SlashCommandStringOption, required: boolean) =>
  o.setName('game').setDescription('What you will play: start typing a game').setRequired(required).setAutocomplete(true);

// No default member permissions: everyone can sign up; organiser subcommands check for moderators when they run.
export const eventCommand = new SlashCommandBuilder()
  .setName('event')
  .setDescription('Planned game nights: sign up ahead of time, or plan one (moderators)')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('list').setDescription('Upcoming events and chess tournaments on this server'))
  .addSubcommand((s) => s.setName('join').setDescription('Sign up for an event').addStringOption(eventOption(false)))
  .addSubcommand((s) => s.setName('leave').setDescription('Take back your sign-up').addStringOption(eventOption(false)))
  .addSubcommand((s) => s.setName('who').setDescription("See who's signed up").addStringOption(eventOption(false)))
  .addSubcommand((s) =>
    s
      .setName('create')
      .setDescription('Plan a game and let people sign up ahead of time (moderators)')
      .addStringOption((o) => gameOption(o, true))
      .addStringOption((o) => startOption(o, true))
      .addStringOption((o) => o.setName('title').setDescription('Event title (default: the game name)').setMaxLength(EVENT_LIMITS.titleLength))
      .addStringOption((o) => o.setName('note').setDescription('Extra details shown on the announcement').setMaxLength(EVENT_LIMITS.noteLength))
      .addIntegerOption((o) => o.setName('max_players').setDescription('Sign-up limit (default: no limit)').setMinValue(2).setMaxValue(EVENT_LIMITS.maxPlayers))
      .addStringOption(offsetOption)
      .addChannelOption((o) =>
        o.setName('channel').setDescription('Where to announce it and ping players (default: here)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice),
      )
      .addChannelOption((o) => o.setName('voice_channel').setDescription('Voice channel to meet in (for voice channel games)').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)),
  )
  .addSubcommand((s) =>
    s
      .setName('edit')
      .setDescription('Change an upcoming event (moderators)')
      .addStringOption(eventOption(true))
      .addStringOption((o) => gameOption(o, false))
      .addStringOption((o) => startOption(o, false))
      .addStringOption((o) => o.setName('title').setDescription('New title').setMaxLength(EVENT_LIMITS.titleLength))
      .addStringOption((o) => o.setName('note').setDescription('New details ("-" to clear)').setMaxLength(EVENT_LIMITS.noteLength))
      .addIntegerOption((o) => o.setName('max_players').setDescription('New sign-up limit (0 for no limit)').setMinValue(0).setMaxValue(EVENT_LIMITS.maxPlayers))
      .addStringOption(offsetOption)
      .addChannelOption((o) => o.setName('voice_channel').setDescription('New voice channel to meet in').addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)),
  )
  .addSubcommand((s) => s.setName('start-now').setDescription('Start an event right away and ping everyone signed up (moderators)').addStringOption(eventOption(true)))
  .addSubcommand((s) => s.setName('cancel').setDescription('Cancel an event and tell everyone signed up (moderators)').addStringOption(eventOption(true)));

const MOD_ONLY = new Set(['create', 'edit', 'start-now', 'cancel']);

interface Deps {
  events: EventService;
  board: SignupBoard;
  chess: ChessService;
}

function summaryLine(row: EventRow, signups: number): string {
  const when = row.status === 'scheduled' ? `starts ${ts(row.starts_at)} (${ts(row.starts_at, 'R')})` : `**started** ${ts(row.starts_at, 'R')}`;
  return `**${escapeMd(row.title)}** · ${gameName(row.game)} · ${signups}${row.max_players ? `/${row.max_players}` : ''} signed up · ${when}`;
}

/** The event an option names, or the next upcoming one when it's optional and empty. */
function pick(events: EventService, guildId: string, id: string | null): EventRow | null {
  const rows = events.list(guildId);
  if (id) return events.get(guildId, id) ?? rows.find((r) => r.title.toLowerCase() === id.toLowerCase()) ?? null;
  return rows.find((r) => r.status === 'scheduled') ?? null;
}

export async function handleEvent(interaction: ChatInputCommandInteraction, { events, board, chess }: Deps): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) return;
  const sub = interaction.options.getSubcommand();
  if (MOD_ONLY.has(sub) && !isModerator(interaction)) {
    await interaction.reply({ content: 'Only moderators can plan events. You can sign up with `/event join` or the Register button.', ...ephemeral });
    return;
  }
  const reply = (content: string) => interaction.reply({ content, ...ephemeral });

  if (sub === 'list') {
    const rows = events.list(guildId);
    const tourneys = chess.list(guildId).filter((r) => r.status !== 'finished');
    const lines = [
      ...rows.map((r) => `• ${summaryLine(r, events.signups(r.id).length)}`),
      ...tourneys.map(
        (t) =>
          `• ♟️ **${escapeMd(t.name)}** · chess tournament · ${chess.entrants(guildId, t.id).length}/${t.max_players} signed up · ${t.status === 'running' ? '**running**' : `starts ${ts(t.starts_at)} (${ts(t.starts_at, 'R')})`}`,
      ),
    ];
    await reply(
      lines.length
        ? `**Upcoming events**\n${lines.join('\n')}\n\nSign up with \`/event join\` (chess: \`/tournament join\`) or the **Register** button on the announcement.`
        : `No events planned yet.${isModerator(interaction) ? ' Plan one with `/event create`, or a chess tournament with `/tournament create`.' : ''}`,
    );
    return;
  }

  if (sub === 'create' || sub === 'edit') {
    const offset = parseOffset(interaction.options.getString('utc_offset'));
    if (offset === null) return void (await reply("I couldn't read that UTC offset. Use something like `+1`, `-5` or `+5:30`."));
    const startRaw = interaction.options.getString('start');
    const startsAt = startRaw ? parseStart(startRaw, offset) : undefined;
    if (startsAt === null) return void (await reply("I couldn't read that start time. Try `in 2h`, `18:30` or `2026-12-01 18:30`."));
    const patch: Partial<EventInput> = {};
    const typedGame = interaction.options.getString('game');
    const game = typedGame ? (findGame(typedGame, EVENT_GAME_CHOICES)?.value ?? null) : null;
    if (typedGame && !game) return void (await reply("I don't know that game. Pick one from the list as you type."));
    const title = interaction.options.getString('title');
    const note = interaction.options.getString('note');
    const max = interaction.options.getInteger('max_players');
    const vc = interaction.options.getChannel('voice_channel');
    if (game) patch.game = game;
    if (title) patch.title = title;
    if (note !== null) patch.note = note.trim() === '-' ? '' : note;
    if (startsAt !== undefined) patch.startsAt = startsAt;
    if (max !== null) patch.maxPlayers = max;
    if (vc) patch.voiceChannelId = vc.id;

    if (sub === 'create') {
      const channelId = interaction.options.getChannel('channel')?.id ?? interaction.channelId;
      const res = events.create(guildId, interaction.user.id, {
        game: game!,
        title: title ?? gameName(game!),
        note: patch.note ?? '',
        startsAt: startsAt!,
        maxPlayers: max ?? 0,
        channelId,
        voiceChannelId: vc?.id ?? '',
      });
      if ('error' in res) return void (await reply(res.error));
      await interaction.deferReply(ephemeral);
      const posted = await board.announce('event', res.row.id);
      await interaction.editReply(
        `✅ Planned ${summaryLine(res.row, 0)}\n` +
          (posted
            ? `It's announced in <#${channelId}> with a **Register** button. I'll remind everyone signed up 15 minutes before and ping them when it starts. Change it with \`/event edit\`.`
            : `⚠️ I couldn't post the announcement in <#${channelId}>. Check that I can view the channel, send messages and embed links there. People can still sign up with \`/event join\`.`),
      );
      return;
    }
    const row = pick(events, guildId, interaction.options.getString('event'));
    if (!row) return void (await reply("I couldn't find that event. Pick one from the list as you type."));
    if (!Object.keys(patch).length) return void (await reply('Nothing to change. Pick at least one option to edit.'));
    const err = events.edit(guildId, row.id, patch);
    if (err) return void (await reply(err));
    const updated = events.get(guildId, row.id) ?? row;
    await reply(`✅ Updated: ${summaryLine(updated, events.signups(row.id).length)}`);
    return;
  }

  const row = pick(events, guildId, interaction.options.getString('event'));
  if (!row) return void (await reply(interaction.options.getString('event') ? "I couldn't find that event. Pick one from the list as you type." : 'There are no upcoming events right now.'));
  const me = interaction.user.id;

  switch (sub) {
    case 'join': {
      const err = events.join(guildId, row.id, me);
      return void (await reply(err ?? `✅ You're signed up for **${escapeMd(row.title)}**. It starts ${ts(row.starts_at, 'R')}, and I'll ping you in <#${row.channel_id}> when it does.`));
    }
    case 'leave': {
      const err = events.leave(guildId, row.id, me);
      return void (await reply(err ?? `You've left **${escapeMd(row.title)}**.`));
    }
    case 'who': {
      const ids = events.signups(row.id);
      return void (await reply(
        ids.length
          ? `**${ids.length}${row.max_players ? `/${row.max_players}` : ''} signed up for ${escapeMd(row.title)}**\n${ids.slice(0, 80).map((u) => `<@${u}>`).join(' ')}${ids.length > 80 ? ` and ${ids.length - 80} more` : ''}`
          : `Nobody has signed up for **${escapeMd(row.title)}** yet.`,
      ));
    }
    case 'start-now': {
      const err = events.startNow(guildId, row.id);
      return void (await reply(err ?? `▶️ **${escapeMd(row.title)}** has started. Everyone signed up is being pinged in <#${row.channel_id}>.`));
    }
    case 'cancel': {
      const done = events.cancel(guildId, row.id);
      return void (await reply(done ? `🗑️ Cancelled **${escapeMd(row.title)}**.${events.signups(row.id).length ? ' Everyone signed up was told.' : ''}` : 'That event has already started or was cancelled.'));
    }
  }
}

export async function handleEventAutocomplete(interaction: AutocompleteInteraction, { events }: Pick<Deps, 'events'>): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) return void (await interaction.respond([]).catch(() => {}));
  const focused = interaction.options.getFocused(true);
  if (focused.name === 'game') return void (await interaction.respond(suggestGames(focused.value, EVENT_GAME_CHOICES)).catch(() => {}));
  const typed = focused.value.toLowerCase();
  const sub = interaction.options.getSubcommand(false);
  const rows = events
    .list(guildId)
    .filter((r) => (sub === 'who' ? true : r.status === 'scheduled'))
    .filter((r) => r.title.toLowerCase().includes(typed))
    .slice(0, 25)
    .map((r) => ({ name: `${r.title} · ${gameName(r.game)} · ${new Date(r.starts_at).toISOString().slice(0, 16).replace('T', ' ')} UTC`.slice(0, 100), value: r.id }));
  await interaction.respond(rows).catch(() => {});
}
