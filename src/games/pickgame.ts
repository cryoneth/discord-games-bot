import { ButtonStyle, MessageFlags, type ChatInputCommandInteraction, type SendableChannels } from 'discord.js';
import { bannerScene } from '../render/boards.js';
import type { GameId, ScoreStore } from '../store.js';
import { card, sceneImage } from '../ui/card.js';
import { sleep } from '../util/random.js';
import { mentionList, pickRound, type PickOption } from './elimination.js';
import { MEDALS } from './guessgame.js';
import type { ChannelSessions, GameControl } from './sessions.js';

/**
 * Shared runner for games where everyone secretly picks a button each round and the right pick
 * scores (More or Less, Fact or Fake). Anyone in the channel can join in at any round.
 */

export interface PickQuestion {
  /** Goes after the round number in the title. */
  title: string;
  body: string;
  options: PickOption[];
  correct: number;
  /** Shown once the round closes. */
  reveal: string;
}

export interface PickGame {
  id: GameId;
  title: string;
  color: number;
  accent: string;
  champion: string;
  label: string;
  intro: string;
  footer: string;
  /** Seconds to pick. */
  seconds: number;
  questions: PickQuestion[];
}

export interface PickDeps {
  store: ScoreStore;
  sessions: ChannelSessions;
}

/** Rounds nobody played in a row before the game gives up. */
export const MAX_IDLE_ROUNDS = 2;
const PAUSE_MS = 5000;

/** 100 points, plus 10 for each right answer in a row before this one (up to 50). */
export const streakPoints = (streak: number) => 100 + Math.min(50, 10 * (streak - 1));

export async function runPickGame(interaction: ChatInputCommandInteraction, game: PickGame, deps: PickDeps): Promise<void> {
  const channel = interaction.channel;
  if (!channel || !channel.isSendable()) {
    await interaction.reply({ content: "I can't post in this channel.", flags: MessageFlags.Ephemeral });
    return;
  }
  const { channelId, guildId } = interaction;
  const control = deps.sessions.start(channelId, { game: game.id, guildId, ownerId: interaction.user.id });
  if (!control) {
    await interaction.reply({ content: 'A game is already running in this channel.', flags: MessageFlags.Ephemeral });
    return;
  }
  try {
    await interaction.reply(
      card({
        color: game.color,
        title: `${game.title} is starting!`,
        body: `**${game.questions.length} rounds** · ${game.label} · ${game.seconds}s each\n${game.intro}\nHost: <@${interaction.user.id}>`,
        footer: `First round in a few seconds · /${game.id} stop to end early`,
      }),
    );
    await sleep(4000, control.step());
    const { scores, idle } = await playRounds(channel, game, control);
    await finish(channel, game, control, scores, idle, guildId, deps.store);
  } finally {
    deps.sessions.end(channelId);
  }
}

async function playRounds(channel: SendableChannels, game: PickGame, control: GameControl) {
  const scores = new Map<string, number>();
  const streaks = new Map<string, number>();
  let idle = 0;
  for (let i = 0; i < game.questions.length && !control.stopped; i++) {
    const q = game.questions[i]!;
    const title = `${game.title} · Round ${i + 1} of ${game.questions.length}`;
    const { msg, picks, skipped, closedRow } = await pickRound({
      channel,
      prefix: game.id,
      color: game.color,
      title,
      body: `**${q.title}**\n${q.body}`,
      options: q.options,
      alive: null,
      seconds: game.seconds,
      control,
      footer: game.footer,
    });
    for (const id of control.removed) {
      scores.delete(id);
      streaks.delete(id);
    }

    const right = [...picks].filter(([, choice]) => choice === q.correct).map(([id]) => id);
    const counts = q.options.map((_, k) => [...picks.values()].filter((c) => c === k).length);
    const scored = !skipped && !control.stopped;
    if (scored) {
      for (const id of [...streaks.keys()]) if (!right.includes(id)) streaks.delete(id);
      for (const id of right) {
        const streak = (streaks.get(id) ?? 0) + 1;
        streaks.set(id, streak);
        scores.set(id, (scores.get(id) ?? 0) + streakPoints(streak));
      }
      idle = picks.size ? 0 : idle + 1;
    }
    const verdict = control.stopped
      ? '🛑 Game stopped.'
      : skipped
        ? '⏭️ Skipped by a moderator. No points this round.'
        : !picks.size
          ? '🦗 Nobody picked this round.'
          : right.length
            ? `🎯 **Right (${right.length}/${picks.size}):** ${mentionList(right, 15)}`
            : `😬 All ${picks.size} of you got that one wrong!`;
    const hot = [...streaks].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1])[0];
    const board = standings(scores);
    await msg
      .edit(
        card({
          color: scored && right.length ? 0x57f287 : 0xed4245,
          title,
          body: `**${q.title}**\n${q.body}\n\n${q.reveal}\n\n${verdict}${scored && hot ? `\n🔥 <@${hot[0]}> has ${hot[1]} right in a row!` : ''}${board ? `\n\n**Standings** ${board}` : ''}`,
          rows: [closedRow((k) => `${q.options[k]!.label} (${counts[k]})`, (k) => (k === q.correct ? ButtonStyle.Success : ButtonStyle.Secondary))],
        }),
      )
      .catch(() => {});
    if (idle >= MAX_IDLE_ROUNDS) break;
    if (i < game.questions.length - 1) await sleep(PAUSE_MS, control.step());
  }
  return { scores, idle: idle >= MAX_IDLE_ROUNDS };
}

export function standings(scores: ReadonlyMap<string, number>): string {
  return [...scores]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([id, pts], i) => `${MEDALS[i]} <@${id}> ${pts}`)
    .join('  ');
}

/** Saves the scores and posts the results. Everyone who played counts, even with no points. */
export async function finish(
  channel: SendableChannels,
  game: Pick<PickGame, 'id' | 'title' | 'champion' | 'accent'>,
  control: GameControl,
  scores: Map<string, number>,
  idle: boolean,
  guildId: string | null,
  store: ScoreStore,
): Promise<void> {
  for (const id of control.removed) scores.delete(id);
  const ranking = [...scores].filter(([, pts]) => pts > 0).sort((a, b) => b[1] - a[1]);
  const top = ranking[0]?.[1] ?? 0;
  store.record(
    guildId,
    game.id,
    [...control.players].map((userId) => ({ userId, points: scores.get(userId) ?? 0, won: top > 0 && scores.get(userId) === top })),
  );
  const list = ranking
    .slice(0, 10)
    .map(([id, pts], i) => `${MEDALS[i] ?? `**${i + 1}.**`} <@${id}> · **${pts}** pts`)
    .join('\n');
  const why = idle ? `💤 Nobody played for ${MAX_IDLE_ROUNDS} rounds, so the game is over.` : '';
  await channel.send(
    card({
      color: 0xfee75c,
      title: control.stopped ? `🛑 ${game.title} stopped` : `🏁 ${game.title} results`,
      body: [why, list || 'No points this time.'].filter(Boolean).join('\n\n'),
      image: list && !control.stopped ? sceneImage(bannerScene(game.champion, `${top} points`, game.accent), `${game.id}-champion`, 'Champion banner', true) : undefined,
      footer: `Play again with /${game.id} start`,
    }),
  );
}
