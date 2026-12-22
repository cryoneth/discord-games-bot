import { ButtonBuilder, ButtonStyle, ComponentType, InteractionContextType, MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction, type SendableChannels } from 'discord.js';
import { bannerScene } from '../render/boards.js';
import type { ScoreStore } from '../store.js';
import { card, nonce, ROW, sceneImage, type Card } from '../ui/card.js';
import { pick, rand, sleep } from '../util/random.js';
import { mentionList, plural, runLobby } from './elimination.js';
import type { PickDeps } from './pickgame.js';
import type { GameControl } from './sessions.js';
import { stopGame } from './trivia.js';

const COLOR = 0xff8a3d;
const TITLE = '🥔 Hot Potato';
const PAUSE_MS = 5000;

export const hotpotatoCommand = new SlashCommandBuilder()
  .setName('hotpotato')
  .setDescription('Hot Potato: throw it before it blows. Hold on longer for more points')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('start')
      .setDescription('Open a Hot Potato lobby in this channel')
      .addIntegerOption((o) => o.setName('join_seconds').setDescription('How long the lobby stays open (15–300, default 45)').setMinValue(15).setMaxValue(300)),
  )
  .addSubcommand((s) => s.setName('stop').setDescription('Stop the Hot Potato game in this channel'));

// ── Pure helpers (exported for tests) ──

/** Longest a fuse can burn with this many players left. Shorter near the end, so the finale is tense. */
export const maxFuse = (alive: number) => Math.min(26, 12 + alive * 2);

/** One point for every full second held, up to 15, paid only if you get rid of it in time. */
export const holdPoints = (ms: number) => Math.min(15, Math.floor(ms / 1000));

export const WIN_POINTS = 100;

/** A random other player. With two left it always goes back and forth. */
export function nextHolder(alive: readonly string[], from: string): string {
  return pick(alive.filter((id) => id !== from));
}

// ── The game ──

export async function handleHotpotato(interaction: ChatInputCommandInteraction, deps: PickDeps): Promise<void> {
  if (interaction.options.getSubcommand() === 'stop') return stopGame(interaction, deps, 'hotpotato');
  const channel = interaction.channel;
  if (!channel || !channel.isSendable()) {
    await interaction.reply({ content: "I can't post in this channel.", flags: MessageFlags.Ephemeral });
    return;
  }
  const { channelId, guildId } = interaction;
  const control = deps.sessions.start(channelId, { game: 'hotpotato', guildId, ownerId: interaction.user.id });
  if (!control) {
    await interaction.reply({ content: 'A game is already running in this channel.', flags: MessageFlags.Ephemeral });
    return;
  }
  try {
    const players = await runLobby({
      interaction,
      prefix: 'hotpotato',
      color: COLOR,
      title: TITLE,
      rules:
        'Someone gets a potato with a hidden fuse. Hit **Throw** to pass it to a random player before it blows up. ' +
        "**Every second you hold it is a point**, but you only keep them if you throw it in time. Caught holding it? You're out. Last player left wins.",
      joinSeconds: interaction.options.getInteger('join_seconds') ?? 45,
      minPlayers: 2,
      maxPlayers: 25,
      control,
    });
    if (players) await play(channel, players, control, guildId, deps.store);
  } finally {
    deps.sessions.end(channelId);
  }
}

async function play(channel: SendableChannels, players: string[], control: GameControl, guildId: string | null, store: ScoreStore): Promise<void> {
  let alive = [...players];
  const points = new Map<string, number>();
  const dropRemoved = () => (alive = alive.filter((id) => !control.removed.has(id)));

  for (let round = 1; alive.length > 1 && !control.stopped; round++) {
    const lost = await playRound(channel, round, alive, points, control);
    if (lost) alive = alive.filter((id) => id !== lost);
    dropRemoved();
    if (alive.length > 1) await sleep(PAUSE_MS, control.step());
    dropRemoved();
  }
  if (control.stopped) {
    await channel.send({ content: '🛑 Hot Potato was stopped.' });
    return;
  }
  const winner = alive[0];
  if (!winner) {
    await channel.send({ content: '💤 Nobody is left in the game, so it ends without a winner.' });
    return;
  }
  points.set(winner, (points.get(winner) ?? 0) + WIN_POINTS);
  const finishers = players.filter((id) => !control.removed.has(id));
  store.record(
    guildId,
    'hotpotato',
    finishers.map((userId) => ({ userId, points: points.get(userId) ?? 0, won: userId === winner })),
  );
  const brave = finishers.map((id) => [id, points.get(id) ?? 0] as const).sort((a, b) => b[1] - a[1]);
  await channel.send(
    card({
      color: 0xfee75c,
      title: '🏆 Hot Potato',
      body: `**<@${winner}>** never got burned and wins!\n\n${brave
        .slice(0, 5)
        .map(([id, pts], i) => `**${i + 1}.** <@${id}> · ${pts} pts`)
        .join('\n')}`,
      image: sceneImage(bannerScene('COOL HANDS', `${players.length} players`, '#ff8a3d'), 'potato-winner', 'Hot Potato winner', true),
      footer: 'Play again with /hotpotato start',
    }),
  );
}

/** Plays one potato. Returns who it blew up on, or null if a moderator skipped it or stopped the game. */
async function playRound(channel: SendableChannels, round: number, players: readonly string[], points: Map<string, number>, control: GameControl): Promise<string | null> {
  const id = `hotpotato:${nonce()}`;
  const alive = [...players];
  const title = `${TITLE} · Round ${round}`;
  let holder = pick(alive);
  let since = Date.now();
  let throws = 0;
  let last = '';
  let over = false;

  const button = (disabled: boolean) =>
    ROW().addComponents(new ButtonBuilder().setCustomId(`${id}:throw`).setLabel('Throw!').setEmoji('🥔').setStyle(ButtonStyle.Danger).setDisabled(disabled));
  const view = (): Card => ({
    color: COLOR,
    title,
    body: `${last ? `${last}\n` : ''}🔥 **<@${holder}>** has the potato!\n\n**Still in (${alive.length}):** ${mentionList(alive)}`,
    footer: `${plural(throws, 'throw')} so far · only the holder can throw · every second held is a point`,
    rows: [button(false)],
  });

  // A removal can leave one player, which ends the potato early.
  const ended = new AbortController();
  const step = control.step();
  const msg = await channel.send(card(view()));
  since = Date.now();
  control.onRemove = (userId) => {
    const at = alive.indexOf(userId);
    if (at < 0 || over) return;
    if (holder === userId && alive.length > 1) {
      holder = nextHolder(alive, userId);
      since = Date.now();
      last = '🧑‍⚖️ A moderator removed the last holder.';
    }
    alive.splice(at, 1);
    if (alive.length < 2) ended.abort();
    else void msg.edit(card(view())).catch(() => {});
  };

  const collector = msg.createMessageComponentCollector({ componentType: ComponentType.Button });
  collector.on('collect', async (btn) => {
    if (btn.customId !== `${id}:throw` || control.blocks(btn)) return;
    const say = (content: string) => btn.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    if (over) return void say('💥 Too late!');
    if (!alive.includes(btn.user.id)) return void say("You're not in this round. Join the next game!");
    if (btn.user.id !== holder) return void say(`You don't have the potato. <@${holder}> does!`);
    const earned = holdPoints(Date.now() - since);
    points.set(holder, (points.get(holder) ?? 0) + earned);
    last = `<@${holder}> threw it${earned ? ` (+${earned})` : ''}`;
    holder = nextHolder(alive, holder);
    since = Date.now();
    throws++;
    await btn.update(card(view())).catch(() => {});
  });

  await sleep(rand(8000, maxFuse(alive.length) * 1000), AbortSignal.any([step, ended.signal]));
  over = true;
  const blown = !step.aborted && !ended.signal.aborted;
  const skipped = control.skipped;
  collector.stop();
  control.onRemove = null;
  const body = control.stopped
    ? '🛑 Game stopped.'
    : skipped
      ? '⏭️ A moderator put this potato out. Nobody is out.'
      : !blown
        ? 'A moderator removed players, so this potato fizzled out.'
        : `💥 **BOOM!** The potato blew up on **<@${holder}>** after ${plural(throws, 'throw')}.\n\n${alive.length > 2 ? `**Still in (${alive.length - 1}):** ${mentionList(alive.filter((x) => x !== holder))}` : ''}`;
  await msg.edit(card({ color: blown ? 0xed4245 : 0x4e5058, title, body, footer: blown && alive.length > 2 ? 'Next potato in a moment' : undefined, rows: [button(true)] })).catch(() => {});
  return blown ? holder : null;
}
