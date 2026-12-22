import { ButtonStyle, InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { shuffle } from '../util/random.js';
import { CELEBRITIES, FOLLOWERS_AS_OF, type Celebrity } from './data/followers.js';
import { runPickGame, type PickDeps, type PickQuestion } from './pickgame.js';
import { stopGame } from './trivia.js';

export const followersCommand = new SlashCommandBuilder()
  .setName('followers')
  .setDescription('More or less: which celebrity has more Instagram followers in 2026?')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('start')
      .setDescription('Start More or Less in this channel')
      .addIntegerOption((o) => o.setName('rounds').setDescription('Number of rounds (3–20, default 8)').setMinValue(3).setMaxValue(20))
      .addIntegerOption((o) => o.setName('seconds').setDescription('Seconds to pick each round (8–40, default 15)').setMinValue(8).setMaxValue(40)),
  )
  .addSubcommand((s) => s.setName('stop').setDescription('Stop the More or Less game in this channel'));

/** Counts move all the time, so pairs closer than this are never asked. */
export const MIN_GAP = 1.08;

/**
 * A chain of celebrities, each clearly above or below the one before. Nobody comes up twice,
 * and "more" and "less" stay roughly balanced.
 */
export function celebrityChain(rounds: number, pool: readonly Celebrity[] = CELEBRITIES): Celebrity[] {
  const apart = (a: Celebrity, b: Celebrity) => Math.max(a.millions, b.millions) / Math.min(a.millions, b.millions) >= MIN_GAP;
  const deck = shuffle(pool);
  const chain = [deck.shift()!];
  while (chain.length <= rounds) {
    const last = chain[chain.length - 1]!;
    const wantMore = Math.random() < 0.5;
    let i = deck.findIndex((x) => apart(x, last) && x.millions > last.millions === wantMore);
    if (i < 0) i = deck.findIndex((x) => apart(x, last));
    if (i < 0) break;
    chain.push(...deck.splice(i, 1));
  }
  return chain;
}

export function followerQuestions(rounds: number): PickQuestion[] {
  const chain = celebrityChain(rounds);
  return chain.slice(1).map((b, i) => {
    const a = chain[i]!;
    const more = b.millions > a.millions;
    return {
      title: `Does ${b.name} have more or less than ${a.name}?`,
      body: `📸 **${a.name}** (${a.about}) · **${a.millions} million** followers\n❓ **${b.name}** (${b.about}) · **more or less?**`,
      options: [
        { label: 'More', emoji: '⬆️', style: ButtonStyle.Success },
        { label: 'Less', emoji: '⬇️', style: ButtonStyle.Danger },
      ],
      correct: more ? 0 : 1,
      reveal: `${more ? '⬆️ **More!**' : '⬇️ **Less!**'} ${b.name} has about **${b.millions} million** followers.`,
    };
  });
}

export async function handleFollowers(interaction: ChatInputCommandInteraction, deps: PickDeps): Promise<void> {
  if (interaction.options.getSubcommand() === 'stop') return stopGame(interaction, deps, 'followers');
  await runPickGame(
    interaction,
    {
      id: 'followers',
      title: '📸 More or Less',
      color: 0xe1306c,
      accent: '#e1306c',
      champion: 'FOLLOWER GURU',
      label: 'Instagram followers',
      intro: 'You see one celebrity’s Instagram followers. Does the next one have **more** or **less**? Right answers in a row score a bonus. Jump in any time.',
      footer: `Rounded counts from ${FOLLOWERS_AS_OF} · picks are secret`,
      seconds: interaction.options.getInteger('seconds') ?? 15,
      questions: followerQuestions(interaction.options.getInteger('rounds') ?? 8),
    },
    deps,
  );
}
