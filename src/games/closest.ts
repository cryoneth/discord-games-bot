import {
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  InteractionContextType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type Message,
  type SendableChannels,
} from 'discord.js';
import { card, nonce, ROW, type Card } from '../ui/card.js';
import { sleep } from '../util/random.js';
import { ESTIMATES, type Estimate } from './data/closest.js';
import { MEDALS, picker } from './guessgame.js';
import { finish, MAX_IDLE_ROUNDS, standings, type PickDeps } from './pickgame.js';
import type { GameControl } from './sessions.js';
import { stopGame } from './trivia.js';

const COLOR = 0xffb238;
const TITLE = '🎯 Closest Wins';
const PAUSE_MS = 6000;

export const closestCommand = new SlashCommandBuilder()
  .setName('closest')
  .setDescription('Closest Wins: estimate a number, and the nearest guesses score')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('start')
      .setDescription('Start Closest Wins in this channel')
      .addIntegerOption((o) => o.setName('rounds').setDescription('Number of questions (3–15, default 6)').setMinValue(3).setMaxValue(15))
      .addIntegerOption((o) => o.setName('seconds').setDescription('Seconds to guess each round (15–60, default 30)').setMinValue(15).setMaxValue(60)),
  )
  .addSubcommand((s) => s.setName('stop').setDescription('Stop the Closest Wins game in this channel'));

// ── Pure helpers (exported for tests) ──

const UNITS: Record<string, number> = { '': 1, k: 1e3, thousand: 1e3, m: 1e6, mil: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };

/** Reads "1,500", "1 500", "1.5k", "2 million" or "-40". Null if it isn't a number. */
export function parseNumber(text: string): number | null {
  const m = /^([-−]?)\s*(\d[\d\s,.']*)\s*([a-z]*)\.?$/i.exec(text.trim());
  if (!m) return null;
  const unit = UNITS[m[3]!.toLowerCase()];
  if (unit === undefined) return null;
  const digits = m[2]!.replace(/[\s']/g, '');
  // Dots and commas split thousands when every group after them has three digits; otherwise it's a decimal.
  const grouped = /^\d{1,3}(,\d{3})+$/.test(digits) || /^\d{1,3}(\.\d{3}){2,}$/.test(digits);
  const plain = grouped ? digits.replace(/[.,]/g, '') : /^\d{1,3}(,\d{3})+\.\d+$/.test(digits) ? digits.replace(/,/g, '') : digits.replace(',', '.');
  const n = Number(plain) * unit * (m[1] ? -1 : 1);
  return Number.isFinite(n) && Math.abs(n) < 1e15 ? n : null;
}

/** Years read as plain digits, everything else with thousands separators. */
export const formatNumber = (n: number, e: Pick<Estimate, 'unit'>) => {
  const text = e.unit === 'year' ? String(n) : n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return e.unit && e.unit !== 'year' ? `${text}${e.unit === '%' ? '' : ' '}${e.unit}` : text;
};

const PLACE_POINTS = [100, 60, 30];
export const EXACT_BONUS = 50;

export interface Placing {
  userId: string;
  guess: number;
  /** 0 for the closest; players just as close share a place. */
  place: number;
  points: number;
}

/** Nearest first. The top three places score, and hitting the number exactly adds a bonus. */
export function rankGuesses(guesses: ReadonlyMap<string, number>, answer: number): Placing[] {
  const off = (n: number) => Math.abs(n - answer);
  const sorted = [...guesses].sort((a, b) => off(a[1]) - off(b[1]));
  return sorted.map(([userId, guess]) => {
    const place = sorted.findIndex(([, g]) => off(g) === off(guess));
    return { userId, guess, place, points: (PLACE_POINTS[place] ?? 0) + (guess === answer ? EXACT_BONUS : 0) };
  });
}

// ── The game ──

const chooseEstimates = picker<Estimate>((e) => e.q, 40);

export async function handleClosest(interaction: ChatInputCommandInteraction, deps: PickDeps): Promise<void> {
  if (interaction.options.getSubcommand() === 'stop') return stopGame(interaction, deps, 'closest');
  const channel = interaction.channel;
  if (!channel || !channel.isSendable()) {
    await interaction.reply({ content: "I can't post in this channel.", flags: MessageFlags.Ephemeral });
    return;
  }
  const { channelId, guildId } = interaction;
  const control = deps.sessions.start(channelId, { game: 'closest', guildId, ownerId: interaction.user.id });
  if (!control) {
    await interaction.reply({ content: 'A game is already running in this channel.', flags: MessageFlags.Ephemeral });
    return;
  }
  try {
    const seconds = interaction.options.getInteger('seconds') ?? 30;
    const questions = chooseEstimates(channelId, ESTIMATES, interaction.options.getInteger('rounds') ?? 6);
    await interaction.reply(
      card({
        color: COLOR,
        title: `${TITLE} is starting!`,
        body:
          `**${questions.length} rounds** · ${seconds}s each\nEvery answer is a number that hardly anyone knows. Make your best guess: the three closest score **100**, **60** and **30**, ` +
          `and hitting it exactly adds **${EXACT_BONUS}**. Jump in any time.\nHost: <@${interaction.user.id}>`,
        footer: 'First round in a few seconds · /closest stop to end early',
      }),
    );
    await sleep(4000, control.step());

    const scores = new Map<string, number>();
    let idle = 0;
    for (let i = 0; i < questions.length && !control.stopped && idle < MAX_IDLE_ROUNDS; i++) {
      const played = await playRound(channel, questions[i]!, `${TITLE} · Round ${i + 1} of ${questions.length}`, seconds, control, scores);
      if (played !== null) idle = played ? 0 : idle + 1;
      if (i < questions.length - 1 && idle < MAX_IDLE_ROUNDS) await sleep(PAUSE_MS, control.step());
    }
    await finish(channel, { id: 'closest', title: TITLE, champion: 'HUMAN CALCULATOR', accent: '#ffb238' }, control, scores, idle >= MAX_IDLE_ROUNDS, guildId, deps.store);
  } finally {
    deps.sessions.end(channelId);
  }
}

/** Returns how many players guessed, or null if the round was skipped or stopped. */
async function playRound(channel: SendableChannels, e: Estimate, title: string, seconds: number, control: GameControl, scores: Map<string, number>): Promise<number | null> {
  const id = `closest:${nonce()}`;
  const guesses = new Map<string, number>();
  const closesAt = Math.floor(Date.now() / 1000) + seconds;
  const done = control.step();
  let over = false;

  const openCard = (): Card => ({
    color: COLOR,
    title,
    body: `**${e.q}**${e.unit && e.unit !== 'year' ? `\n-# Answer in ${e.unit}` : ''}\n\n⏱️ Closes <t:${closesAt}:R> · 🔒 **${guesses.size}** guessed`,
    footer: 'Guesses are secret, and you can change yours until time runs out',
    rows: [ROW().addComponents(new ButtonBuilder().setCustomId(`${id}:guess`).setLabel('Guess a number').setEmoji('🎯').setStyle(ButtonStyle.Primary))],
  });
  const msg: Message = await channel.send(card(openCard()));

  let refresh: NodeJS.Timeout | null = null;
  const scheduleRefresh = () => {
    if (refresh || over) return;
    refresh = setTimeout(() => {
      refresh = null;
      if (!over) msg.edit(card(openCard())).catch(() => {});
    }, 2500);
  };
  control.onRemove = (userId) => {
    if (guesses.delete(userId)) scheduleRefresh();
  };

  const collector = msg.createMessageComponentCollector({ componentType: ComponentType.Button });
  collector.on('collect', async (btn) => {
    if (btn.customId !== `${id}:guess` || control.blocks(btn)) return;
    const modalId = `${id}:modal:${btn.id}`;
    await btn
      .showModal(
        new ModalBuilder()
          .setCustomId(modalId)
          .setTitle('Closest Wins')
          .addLabelComponents(
            new LabelBuilder()
              .setLabel(e.unit === 'year' ? 'Which year?' : e.unit ? `Your guess, in ${e.unit}`.slice(0, 45) : 'Your guess')
              .setTextInputComponent(new TextInputBuilder().setCustomId('n').setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(25).setPlaceholder('A number, like 1500 or 2.5 million').setRequired(true)),
          ),
      )
      .catch(() => {});
    const submit = await btn.awaitModalSubmit({ time: 90_000, filter: (m) => m.customId === modalId }).catch(() => null);
    if (!submit) return;
    const reply = (content: string) => submit.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    if (control.removed.has(submit.user.id)) return void reply('A moderator removed you from this game.');
    if (over || done.aborted) return void reply('Too late, this round is over.');
    const n = parseNumber(submit.fields.getTextInputValue('n'));
    if (n === null) return void reply("I couldn't read that as a number. Try something like `1500`, `2.5 million` or `40k`.");
    guesses.set(submit.user.id, n);
    control.players.add(submit.user.id);
    scheduleRefresh();
    return void reply(`🔒 Your guess is **${formatNumber(n, e)}**. You can change it until the round closes.`);
  });

  await sleep(seconds * 1000, done);
  over = true;
  const skipped = control.skipped;
  collector.stop();
  control.onRemove = null;
  if (refresh) clearTimeout(refresh);
  for (const userId of control.removed) scores.delete(userId);

  const answer = `📏 The answer is **${formatNumber(e.answer, e)}**.${e.note ? ` ${e.note}` : ''}`;
  if (control.stopped || skipped) {
    await msg.edit(card({ color: 0x4e5058, title, body: `**${e.q}**\n\n${answer}\n${skipped ? '⏭️ Skipped by a moderator. No points this round.' : '🛑 Game stopped.'}` })).catch(() => {});
    return null;
  }
  const ranked = rankGuesses(guesses, e.answer);
  for (const r of ranked) if (r.points) scores.set(r.userId, (scores.get(r.userId) ?? 0) + r.points);
  const lines = ranked.slice(0, 8).map((r) => `${MEDALS[r.place] ?? '▫️'} <@${r.userId}> · ${formatNumber(r.guess, e)}${r.points ? ` (+${r.points})` : ''}${r.guess === e.answer ? ' 🎯 Exactly right!' : ''}`);
  if (ranked.length > 8) lines.push(`…and ${ranked.length - 8} more`);
  const board = standings(scores);
  await msg
    .edit(card({ color: ranked.length ? 0x57f287 : 0xed4245, title, body: `**${e.q}**\n\n${answer}\n\n${lines.join('\n') || '🦗 Nobody guessed this round.'}${board ? `\n\n**Standings** ${board}` : ''}` }))
    .catch(() => {});
  return ranked.length;
}
