import {
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
  ComponentType,
  escapeMarkdown,
  InteractionContextType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Message,
  type SendableChannels,
} from 'discord.js';
import { cleanText } from '../activity/room.js';
import { bannerScene } from '../render/boards.js';
import type { ScoreStore } from '../store.js';
import { card, nonce, ROW, sceneImage, type Card } from '../ui/card.js';
import { shuffle, sleep } from '../util/random.js';
import { PEOPLE, WHO_CATEGORY_LABELS, type Person, type WhoCategory } from './data/whoami.js';
import type { ChannelSessions } from './sessions.js';
import { stopGame } from './trivia.js';

const COLOR = 0x9b59b6;
const TITLE = '🕵️ Who am I?';
const MEDALS = ['🥇', '🥈', '🥉'];
/** Wrong guesses each player gets per round. Near misses ("check the spelling") are free. */
export const GUESSES_PER_ROUND = 3;
const PLAY_AGAIN_SECONDS = 120;

export const whoamiCommand = new SlashCommandBuilder()
  .setName('whoami')
  .setDescription('Guess the famous person (or character) from hints that get easier')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('start')
      .setDescription('Start a game of Who am I? in this channel')
      .addIntegerOption((o) => o.setName('rounds').setDescription('Mystery people to guess (3–10, default 5)').setMinValue(3).setMaxValue(10))
      .addStringOption((o) =>
        o
          .setName('category')
          .setDescription('Who to pick from (default: everyone)')
          .addChoices(...Object.entries(WHO_CATEGORY_LABELS).map(([value, name]) => ({ name, value }))),
      )
      .addIntegerOption((o) => o.setName('seconds').setDescription('Seconds between hints (6–30, default 10)').setMinValue(6).setMaxValue(30)),
  )
  .addSubcommand((s) => s.setName('stop').setDescription('Stop the Who am I? game in this channel'));

interface Deps {
  store: ScoreStore;
  sessions: ChannelSessions;
}

interface Context {
  channelId: string;
  guildId: string | null;
  hostId: string;
  rounds: number;
  category: WhoCategory | null;
  seconds: number;
}

// ── Pure helpers (exported for tests) ──

/** Lower case, no accents, punctuation or extra spaces: "Pelé" → "pele", "Spider-Man" → "spider man". */
export function normalizeName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(the|dr|sir|saint|st) /, '');
}

/** Edit distance where swapping two neighbouring letters ("Einstien") counts as one typo. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const row = d[i]!;
      row[j] = Math.min(d[i - 1]![j]! + 1, row[j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j]!, d[i - 2]![j - 2]! + 1);
    }
  return d[a.length]![b.length]!;
}

/** Every answer that counts for this person, normalized. */
export function acceptedAnswers(p: Person): string[] {
  return [...new Set([p.name, ...(p.also ?? [])].map(normalizeName))];
}

/** Typos forgiven: none for short names, one from 5 letters, two from 10. */
const tolerance = (len: number) => (len >= 10 ? 2 : len >= 5 ? 1 : 0);

export type Verdict = 'right' | 'close' | 'wrong';

export function checkGuess(guess: string, p: Person): Verdict {
  const g = normalizeName(guess);
  if (g.length < 2) return 'wrong';
  let close = false;
  for (const answer of acceptedAnswers(p)) {
    const d = Math.min(editDistance(g, answer), editDistance(g.replace(/ /g, ''), answer.replace(/ /g, '')));
    if (d <= tolerance(answer.length)) return 'right';
    if (answer.length >= 5 && d <= tolerance(answer.length) + 2) close = true;
  }
  return close ? 'close' : 'wrong';
}

/** The shape of the name: "Albert Einstein" → "A _ _ _ _ _   E _ _ _ _ _ _ _". */
export function maskName(name: string): string {
  return name
    .split(' ')
    .map((word) => {
      const chars = [...word];
      const isLetter = (ch: string | undefined) => ch !== undefined && /\p{L}|\p{N}/u.test(ch);
      // Keep punctuation and the first letter of each part ("Pac-Man" → "P _ _ - M _ _").
      return chars.map((ch, i) => (!isLetter(ch) || !isLetter(chars[i - 1]) ? ch : '_')).join(' ');
    })
    .join('   ');
}

export interface Hint {
  icon: string;
  label: string;
  text: string;
}

/** Vague to obvious: what they do, when and where (in either order), facts, emoji, the giveaway, the name's shape. */
export function buildHints(p: Person, whereFirst = false): Hint[] {
  const when: Hint = { icon: '📅', label: p.cat === 'fiction' ? 'Debut' : 'When', text: p.when };
  const where: Hint = { icon: '🌍', label: 'From', text: p.from };
  return [
    { icon: '🧭', label: 'Who', text: p.role },
    ...(whereFirst ? [where, when] : [when, where]),
    { icon: '💡', label: 'Clue', text: p.clues[0] },
    { icon: '💡', label: 'Clue', text: p.clues[1] },
    { icon: '🎭', label: 'In emoji', text: p.emoji },
    { icon: '🔥', label: 'Big clue', text: p.clues[2] },
    { icon: '🔤', label: 'Name', text: `\`${maskName(p.name)}\`` },
  ];
}

/** 100 points on the first hint, 12 fewer for each hint after it, never under 20. */
export function roundPoints(hintsShown: number): number {
  return Math.max(20, 100 - 12 * (hintsShown - 1));
}

/** Recently used names per channel, so Play again doesn't repeat people. */
const recent = new Map<string, string[]>();
const RECENT_LIMIT = 60;

export function pickPeople(channelId: string, category: WhoCategory | null, count: number): Person[] {
  const seen = new Set(recent.get(channelId) ?? []);
  const pool = shuffle(category ? PEOPLE.filter((p) => p.cat === category) : PEOPLE);
  const chosen = [...pool.filter((p) => !seen.has(p.name)), ...pool.filter((p) => seen.has(p.name))].slice(0, count);
  recent.set(channelId, [...(recent.get(channelId) ?? []), ...chosen.map((p) => p.name)].slice(-RECENT_LIMIT));
  return chosen;
}

// ── The game ──

export async function handleWhoami(interaction: ChatInputCommandInteraction, deps: Deps): Promise<void> {
  if (interaction.options.getSubcommand() === 'stop') return stopGame(interaction, deps, 'whoami');
  const ctx: Context = {
    channelId: interaction.channelId,
    guildId: interaction.guildId,
    hostId: interaction.user.id,
    rounds: interaction.options.getInteger('rounds') ?? 5,
    category: interaction.options.getString('category') as WhoCategory | null,
    seconds: interaction.options.getInteger('seconds') ?? 10,
  };
  await runWhoAmI(interaction, ctx, deps);
}

/** Starts a game by replying to `trigger` (the slash command, or a Play again click). */
async function runWhoAmI(trigger: ChatInputCommandInteraction | ButtonInteraction, ctx: Context, deps: Deps): Promise<void> {
  const channel = trigger.channel;
  if (!channel || !channel.isSendable()) {
    await trigger.reply({ content: "I can't post in this channel.", flags: MessageFlags.Ephemeral });
    return;
  }
  const abort = new AbortController();
  if (!deps.sessions.start(ctx.channelId, { game: 'whoami', guildId: ctx.guildId, ownerId: ctx.hostId, stop: () => abort.abort() })) {
    await trigger.reply({ content: 'A game is already running in this channel.', flags: MessageFlags.Ephemeral });
    return;
  }
  let locked = true;
  const unlock = () => {
    if (locked) deps.sessions.end(ctx.channelId);
    locked = false;
  };

  try {
    const people = pickPeople(ctx.channelId, ctx.category, ctx.rounds);
    const scores = new Map<string, number>();
    const played = new Set<string>();
    const categoryLabel = ctx.category ? WHO_CATEGORY_LABELS[ctx.category] : 'Everyone';

    await trigger.reply(
      card({
        color: COLOR,
        title: `${TITLE} is starting!`,
        body:
          `**${people.length} rounds** · ${categoryLabel} · a new hint every ${ctx.seconds}s\n` +
          "I'm thinking of someone famous. The hints start vague and get easier: click **Guess** as soon as you know who it is. " +
          `The fewer hints you need, the more points you get. You have ${GUESSES_PER_ROUND} guesses per round, and typos are forgiven.\n` +
          `Host: <@${ctx.hostId}>`,
        footer: 'First round in a few seconds · /whoami stop to end early',
      }),
    );
    await sleep(4000, abort.signal);

    for (let r = 0; r < people.length && !abort.signal.aborted; r++) {
      const result = await playRound(channel, people[r]!, `Round ${r + 1} of ${people.length}`, ctx, abort.signal, played, scores);
      if (result.winner) scores.set(result.winner, (scores.get(result.winner) ?? 0) + result.points);
      if (r < people.length - 1) await sleep(5000, abort.signal);
    }

    const ranking = [...scores.entries()].sort((a, b) => b[1] - a[1]);
    const top = ranking[0]?.[1] ?? 0;
    deps.store.record(
      ctx.guildId,
      'whoami',
      [...played].map((userId) => {
        const points = scores.get(userId) ?? 0;
        return { userId, points, won: points === top && top > 0 };
      }),
    );

    const stopped = abort.signal.aborted;
    const finalCard: Card = {
      color: 0xfee75c,
      title: stopped ? `🛑 ${TITLE} stopped` : `🏁 ${TITLE} results`,
      body: ranking.length
        ? ranking
            .slice(0, 10)
            .map(([id, pts], i) => `${MEDALS[i] ?? `**${i + 1}.**`} <@${id}> · **${pts}** pts`)
            .join('\n')
        : 'Nobody guessed anyone this time. Rematch?',
      image: ranking.length && !stopped ? sceneImage(bannerScene('WHO AM I? CHAMPION', `${top} points`, '#c39bd3'), 'whoami-champion', 'Who am I? champion', true) : undefined,
    };
    const againId = `whoami:${nonce()}:again`;
    if (!stopped) finalCard.rows = [ROW().addComponents(new ButtonBuilder().setCustomId(againId).setLabel('Play again').setEmoji('🔁').setStyle(ButtonStyle.Success))];
    const finalMsg = await channel.send(card(finalCard));
    unlock();
    if (stopped) return;

    const again = await finalMsg
      .awaitMessageComponent({ componentType: ComponentType.Button, time: PLAY_AGAIN_SECONDS * 1000, filter: (b) => b.customId === againId })
      .catch(() => null);
    finalCard.rows = [];
    finalCard.image = undefined;
    void finalMsg.edit(card(finalCard)).catch(() => {});
    if (again) await runWhoAmI(again, { ...ctx, hostId: again.user.id }, deps);
  } finally {
    unlock();
  }
}

async function playRound(
  channel: SendableChannels,
  person: Person,
  heading: string,
  ctx: Context,
  gameOver: AbortSignal,
  played: Set<string>,
  scores: Map<string, number>,
): Promise<{ winner: string | null; points: number }> {
  const hints = buildHints(person, Math.random() < 0.5);
  const id = `whoami:${nonce()}`;
  const done = new AbortController();
  const onStop = () => done.abort();
  gameOver.addEventListener('abort', onStop, { once: true });

  let shown = 1;
  let nextAt = 0;
  let winner: string | null = null;
  let points = 0;
  let wrong = 0;
  const tries = new Map<string, number>();

  const hintLines = (n: number) => hints.slice(0, n).map((h) => `${h.icon} **${h.label}** · ${h.text}`).join('\n');
  const standings = () => {
    const merged = new Map(scores);
    if (winner) merged.set(winner, (merged.get(winner) ?? 0) + points);
    return [...merged.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([uid, pts], i) => `${MEDALS[i]} <@${uid}> ${pts}`)
      .join('  ');
  };

  const view = (): Card => {
    const over = done.signal.aborted;
    const header = `-# ${heading}${ctx.category ? ` · ${WHO_CATEGORY_LABELS[ctx.category]}` : ''}`;
    if (!over) {
      const left = hints.length - shown;
      const at = Math.floor(nextAt / 1000);
      const status = left
        ? `🔒 ${left} more hint${left === 1 ? '' : 's'} to come · next <t:${at}:R>`
        : `⏳ That's every hint! Round ends <t:${at}:R>`;
      return {
        color: COLOR,
        title: `${TITLE} · Who is it?`,
        body: `${header}\n${hintLines(shown)}\n\n${status}\n💯 A right answer now scores **${roundPoints(shown)}**${wrong ? ` · ❌ ${wrong} wrong guess${wrong === 1 ? '' : 'es'} so far` : ''}`,
        footer: `${GUESSES_PER_ROUND} guesses each per round · typos are forgiven`,
        rows: [ROW().addComponents(new ButtonBuilder().setCustomId(`${id}:guess`).setLabel('Guess').setEmoji('✏️').setStyle(ButtonStyle.Primary))],
      };
    }
    const verdict = winner
      ? `🎉 <@${winner}> got it with ${shown} hint${shown === 1 ? '' : 's'}: **${person.name}** (+${points})`
      : gameOver.aborted
        ? `🛑 Game stopped. It was **${person.name}**.`
        : `😶 Nobody got it. It was **${person.name}**!`;
    const board = standings();
    return {
      color: winner ? 0x57f287 : 0xed4245,
      title: `${TITLE} · ${person.name}`,
      body: `${header}\n${hintLines(hints.length)}\n\n${verdict}${board ? `\n\n**Standings** ${board}` : ''}`,
    };
  };

  const waitFor = () => (shown < hints.length ? ctx.seconds * 1000 : Math.max(15_000, ctx.seconds * 1500));
  nextAt = Date.now() + waitFor();
  let msg: Message;
  try {
    msg = await channel.send(card(view()));
  } catch (err) {
    gameOver.removeEventListener('abort', onStop);
    throw err;
  }

  const collector = msg.createMessageComponentCollector({ componentType: ComponentType.Button });
  collector.on('collect', async (btn) => {
    if (btn.customId !== `${id}:guess`) return;
    const ephemeral = (content: string) => ({ content, flags: MessageFlags.Ephemeral as const });
    if (done.signal.aborted) return void btn.reply(ephemeral('This round is over.')).catch(() => {});
    if ((tries.get(btn.user.id) ?? 0) >= GUESSES_PER_ROUND)
      return void btn.reply(ephemeral(`You've used your ${GUESSES_PER_ROUND} guesses this round. Wait for the next one!`)).catch(() => {});

    const modalId = `${id}:modal:${btn.id}`;
    await btn
      .showModal(
        new ModalBuilder()
          .setCustomId(modalId)
          .setTitle('Who am I?')
          .addLabelComponents(
            new LabelBuilder()
              .setLabel('Who is it?')
              .setTextInputComponent(new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setMinLength(2).setMaxLength(60).setPlaceholder('A name').setRequired(true)),
          ),
      )
      .catch(() => {});
    const submit = await btn.awaitModalSubmit({ time: 90_000, filter: (m) => m.customId === modalId }).catch(() => null);
    if (!submit) return;
    const reply = (content: string) => submit.reply(ephemeral(content)).catch(() => {});

    const guess = cleanText(submit.fields.getTextInputValue('name'), 60);
    if (done.signal.aborted) return void reply(winner && winner !== submit.user.id ? `Too late! <@${winner}> got it first: **${person.name}**.` : 'This round is over.');
    const used = tries.get(submit.user.id) ?? 0;
    if (used >= GUESSES_PER_ROUND) return void reply(`You've used your ${GUESSES_PER_ROUND} guesses this round.`);
    played.add(submit.user.id);

    const verdict = checkGuess(guess, person);
    if (verdict === 'right') {
      winner = submit.user.id;
      points = roundPoints(shown);
      done.abort();
      return void reply(`✅ Yes! It's **${person.name}**. +${points} points`);
    }
    if (verdict === 'close') return void reply(`🔥 So close! Check the spelling of **${escapeMarkdown(guess)}** (that didn't use up a guess).`);
    tries.set(submit.user.id, used + 1);
    wrong++;
    const left = GUESSES_PER_ROUND - used - 1;
    return void reply(`❌ It's not **${escapeMarkdown(guess)}**. ${left ? `${left} guess${left === 1 ? '' : 'es'} left this round.` : 'That was your last guess this round.'}`);
  });

  // Reveal a hint every few seconds until someone gets it, the hints run out, or the game stops.
  for (;;) {
    await sleep(Math.max(0, nextAt - Date.now()), done.signal);
    if (done.signal.aborted || shown >= hints.length) break;
    shown++;
    nextAt = Date.now() + waitFor();
    await msg.edit(card(view())).catch(() => {});
  }
  done.abort();
  collector.stop();
  gameOver.removeEventListener('abort', onStop);
  await msg.edit(card(view())).catch(() => {});
  return { winner, points };
}
