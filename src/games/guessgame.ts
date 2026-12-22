import {
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  escapeMarkdown,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Message,
  type SendableChannels,
} from 'discord.js';
import { cleanText } from '../activity/room.js';
import { bannerScene } from '../render/boards.js';
import type { GameId, ScoreStore } from '../store.js';
import { card, nonce, ROW, sceneImage, type Card, type Image } from '../ui/card.js';
import { shuffle, sleep } from '../util/random.js';
import type { Verdict } from './names.js';
import type { ChannelSessions, GameControl } from './sessions.js';

/**
 * Shared runner for "guess it before the next hint" games in chat (Who am I?, Guess the logo,
 * Emoji quiz, Word scramble): a few rounds, each showing a puzzle that gets easier every few
 * seconds. Players answer through a pop-up; the first right answer wins the round.
 */

export const MEDALS = ['🥇', '🥈', '🥉'];
/** Wrong guesses each player gets per round. Near misses ("check the spelling") are free. */
export const GUESSES_PER_ROUND = 3;
const PLAY_AGAIN_SECONDS = 120;

export interface GuessDeps {
  store: ScoreStore;
  sessions: ChannelSessions;
}

export interface Puzzle {
  /** The answer, shown once the round is over. */
  name: string;
  /** How many steps the puzzle has, from hardest (1) to easiest. */
  steps: number;
  check(guess: string): Verdict;
  /** What's shown at a step. Must not give the answer away. */
  body(step: number): string;
  image?(step: number): Image;
  /** Shown under the answer when the round is over. */
  solution?(): string;
  solutionImage?(): Image;
}

export interface GuessGame {
  id: GameId;
  title: string;
  color: number;
  /** Heading of a round and label of the pop-up, e.g. "Who is it?". */
  question: string;
  placeholder: string;
  champion: string;
  accent: string;
  /** Category line. */
  label: string;
  intro: string;
  /** The answer must be spelled exactly, so the usual "typos are forgiven" note is left out. */
  exact?: boolean;
  /** Seconds between hints. */
  seconds: number;
  points(step: number): number;
  /** A fresh set of puzzles, one per round. */
  pick(): Puzzle[];
}

/** Picks `count` items at random, leaving recently used ones (per channel) for last. */
export function picker<T>(key: (item: T) => string, memory: number) {
  const recent = new Map<string, string[]>();
  return (channelId: string, pool: readonly T[], count: number): T[] => {
    const seen = new Set(recent.get(channelId) ?? []);
    const mixed = shuffle(pool);
    const chosen = [...mixed.filter((x) => !seen.has(key(x))), ...mixed.filter((x) => seen.has(key(x)))].slice(0, count);
    recent.set(channelId, [...(recent.get(channelId) ?? []), ...chosen.map(key)].slice(-memory));
    return chosen;
  };
}

/** Starts a game by replying to `trigger` (the slash command, or a Play again click). */
export async function runGuessGame(trigger: ChatInputCommandInteraction | ButtonInteraction, game: GuessGame, deps: GuessDeps): Promise<void> {
  const channel = trigger.channel;
  const { channelId, guildId } = trigger;
  if (!channel || !channel.isSendable()) {
    await trigger.reply({ content: "I can't post in this channel.", flags: MessageFlags.Ephemeral });
    return;
  }
  const hostId = trigger.user.id;
  const control = deps.sessions.start(channelId, { game: game.id, guildId, ownerId: hostId });
  if (!control) {
    await trigger.reply({ content: 'A game is already running in this channel.', flags: MessageFlags.Ephemeral });
    return;
  }
  let locked = true;
  const unlock = () => {
    if (locked) deps.sessions.end(channelId);
    locked = false;
  };

  try {
    const puzzles = game.pick();
    const scores = new Map<string, number>();
    const forget = (userId: string) => void scores.delete(userId);
    control.onRemove = forget;

    await trigger.reply(
      card({
        color: game.color,
        title: `${game.title} is starting!`,
        body: `**${puzzles.length} rounds** · ${game.label} · a new hint every ${game.seconds}s\n${game.intro}\nHost: <@${hostId}>`,
        footer: `First round in a few seconds · /${game.id} stop to end early`,
      }),
    );
    await sleep(4000, control.step());

    for (let r = 0; r < puzzles.length && !control.stopped; r++) {
      const result = await playRound(channel, puzzles[r]!, `Round ${r + 1} of ${puzzles.length} · ${game.label}`, game, control, scores);
      if (result.winner && !control.removed.has(result.winner)) scores.set(result.winner, (scores.get(result.winner) ?? 0) + result.points);
      if (r < puzzles.length - 1) await sleep(5000, control.step());
    }

    const ranking = [...scores.entries()].sort((a, b) => b[1] - a[1]);
    const top = ranking[0]?.[1] ?? 0;
    deps.store.record(
      guildId,
      game.id,
      [...control.players].map((userId) => {
        const points = scores.get(userId) ?? 0;
        return { userId, points, won: points === top && top > 0 };
      }),
    );

    const stopped = control.stopped;
    const finalCard: Card = {
      color: 0xfee75c,
      title: stopped ? `🛑 ${game.title} stopped` : `🏁 ${game.title} results`,
      body: ranking.length
        ? ranking
            .slice(0, 10)
            .map(([id, pts], i) => `${MEDALS[i] ?? `**${i + 1}.**`} <@${id}> · **${pts}** pts`)
            .join('\n')
        : 'Nobody got one this time. Rematch?',
      image: ranking.length && !stopped ? sceneImage(bannerScene(game.champion, `${top} points`, game.accent), `${game.id}-champion`, 'Champion banner', true) : undefined,
    };
    const againId = `${game.id}:${nonce()}:again`;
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
    if (again) await runGuessGame(again, game, deps);
  } finally {
    unlock();
  }
}

async function playRound(
  channel: SendableChannels,
  puzzle: Puzzle,
  heading: string,
  game: GuessGame,
  control: GameControl,
  scores: Map<string, number>,
): Promise<{ winner: string | null; points: number }> {
  const id = `${game.id}:${nonce()}`;
  const solved = new AbortController();
  const done = AbortSignal.any([control.step(), solved.signal]);

  let shown = 1;
  let nextAt = 0;
  let over = false;
  let winner: string | null = null;
  let points = 0;
  let wrong = 0;
  const tries = new Map<string, number>();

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
    const header = `-# ${heading}`;
    if (!over) {
      const left = puzzle.steps - shown;
      const at = Math.floor(nextAt / 1000);
      const status = left
        ? `🔒 ${left} more hint${left === 1 ? '' : 's'} to come · next <t:${at}:R>`
        : `⏳ That's every hint! Round ends <t:${at}:R>`;
      return {
        color: game.color,
        title: `${game.title} · ${game.question}`,
        body: `${header}\n${puzzle.body(shown)}\n\n${status}\n💯 A right answer now scores **${game.points(shown)}**${wrong ? ` · ❌ ${wrong} wrong guess${wrong === 1 ? '' : 'es'} so far` : ''}`,
        image: puzzle.image?.(shown),
        footer: `${GUESSES_PER_ROUND} guesses each per round · ${game.exact ? 'spelling counts' : 'typos are forgiven'}`,
        rows: [ROW().addComponents(new ButtonBuilder().setCustomId(`${id}:guess`).setLabel('Guess').setEmoji('✏️').setStyle(ButtonStyle.Primary))],
      };
    }
    const verdict = winner
      ? `🎉 <@${winner}> got it at hint ${shown} of ${puzzle.steps}: **${puzzle.name}** (+${points})`
      : control.stopped
        ? `🛑 Game stopped. It was **${puzzle.name}**.`
        : control.skipped
          ? `⏭️ Skipped by a moderator. It was **${puzzle.name}**.`
          : `😶 Nobody got it. It was **${puzzle.name}**!`;
    const board = standings();
    const solution = puzzle.solution?.();
    return {
      color: winner ? 0x57f287 : 0xed4245,
      title: `${game.title} · ${puzzle.name}`,
      body: `${header}\n${solution ? `${solution}\n\n` : ''}${verdict}${board ? `\n\n**Standings** ${board}` : ''}`,
      image: puzzle.solutionImage?.(),
    };
  };

  const waitFor = () => (shown < puzzle.steps ? game.seconds * 1000 : Math.max(15_000, game.seconds * 1500));
  nextAt = Date.now() + waitFor();
  const msg: Message = await channel.send(card(view()));

  const collector = msg.createMessageComponentCollector({ componentType: ComponentType.Button });
  collector.on('collect', async (btn) => {
    if (btn.customId !== `${id}:guess` || control.blocks(btn)) return;
    const ephemeral = (content: string) => ({ content, flags: MessageFlags.Ephemeral as const });
    if (done.aborted || over) return void btn.reply(ephemeral('This round is over.')).catch(() => {});
    if ((tries.get(btn.user.id) ?? 0) >= GUESSES_PER_ROUND)
      return void btn.reply(ephemeral(`You've used your ${GUESSES_PER_ROUND} guesses this round. Wait for the next one!`)).catch(() => {});

    const modalId = `${id}:modal:${btn.id}`;
    await btn
      .showModal(
        new ModalBuilder()
          .setCustomId(modalId)
          .setTitle(game.title.replace(/^\P{L}+/u, '').slice(0, 45))
          .addLabelComponents(
            new LabelBuilder()
              .setLabel(game.question)
              .setTextInputComponent(new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(60).setPlaceholder(game.placeholder).setRequired(true)),
          ),
      )
      .catch(() => {});
    const submit = await btn.awaitModalSubmit({ time: 90_000, filter: (m) => m.customId === modalId }).catch(() => null);
    if (!submit) return;
    const reply = (content: string) => submit.reply(ephemeral(content)).catch(() => {});

    const guess = cleanText(submit.fields.getTextInputValue('name'), 60);
    if (control.removed.has(submit.user.id)) return void reply('A moderator removed you from this game.');
    if (done.aborted || over) return void reply(winner && winner !== submit.user.id ? `Too late! <@${winner}> got it first: **${puzzle.name}**.` : 'This round is over.');
    const used = tries.get(submit.user.id) ?? 0;
    if (used >= GUESSES_PER_ROUND) return void reply(`You've used your ${GUESSES_PER_ROUND} guesses this round.`);
    control.players.add(submit.user.id);

    const verdict = puzzle.check(guess);
    if (verdict === 'right') {
      winner = submit.user.id;
      points = game.points(shown);
      solved.abort();
      return void reply(`✅ Yes! It's **${puzzle.name}**. +${points} points`);
    }
    if (verdict === 'close') return void reply(`🔥 So close! Check the spelling of **${escapeMarkdown(guess)}** (that didn't use up a guess).`);
    tries.set(submit.user.id, used + 1);
    wrong++;
    const left = GUESSES_PER_ROUND - used - 1;
    return void reply(`❌ It's not **${escapeMarkdown(guess)}**. ${left ? `${left} guess${left === 1 ? '' : 'es'} left this round.` : 'That was your last guess this round.'}`);
  });

  // Reveal a hint every few seconds until someone gets it, the hints run out, or a moderator steps in.
  for (;;) {
    await sleep(Math.max(0, nextAt - Date.now()), done);
    if (done.aborted || shown >= puzzle.steps) break;
    shown++;
    nextAt = Date.now() + waitFor();
    await msg.edit(card(view())).catch(() => {});
  }
  over = true;
  collector.stop();
  await msg.edit(card(view())).catch(() => {});
  return { winner, points };
}
