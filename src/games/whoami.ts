import { InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { PEOPLE, WHO_CATEGORY_LABELS, type Person, type WhoCategory } from './data/whoami.js';
import { GUESSES_PER_ROUND, picker, runGuessGame, type GuessDeps, type Puzzle } from './guessgame.js';
import { maskName, matchAnswer, normalizeName, type Verdict } from './names.js';
import { stopGame } from './trivia.js';

export { editDistance, maskName, normalizeName } from './names.js';
export { GUESSES_PER_ROUND } from './guessgame.js';

const COLOR = 0x9b59b6;
const TITLE = '🕵️ Who am I?';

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

// ── Pure helpers (exported for tests) ──

/** Every answer that counts for this person, normalized. */
export function acceptedAnswers(p: Person): string[] {
  return [...new Set([p.name, ...(p.also ?? [])].map(normalizeName))];
}

export function checkGuess(guess: string, p: Person): Verdict {
  return matchAnswer(guess, acceptedAnswers(p));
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

const choosePeople = picker<Person>((p) => p.name, 60);

export function pickPeople(channelId: string, category: WhoCategory | null, count: number): Person[] {
  return choosePeople(channelId, category ? PEOPLE.filter((p) => p.cat === category) : PEOPLE, count);
}

// ── The game ──

function toPuzzle(p: Person): Puzzle {
  const hints = buildHints(p, Math.random() < 0.5);
  const lines = (n: number) => hints.slice(0, n).map((h) => `${h.icon} **${h.label}** · ${h.text}`).join('\n');
  return {
    name: p.name,
    steps: hints.length,
    check: (guess) => checkGuess(guess, p),
    body: lines,
    solution: () => lines(hints.length),
  };
}

export async function handleWhoami(interaction: ChatInputCommandInteraction, deps: GuessDeps): Promise<void> {
  if (interaction.options.getSubcommand() === 'stop') return stopGame(interaction, deps, 'whoami');
  const category = interaction.options.getString('category') as WhoCategory | null;
  await runGuessGame(
    interaction,
    {
      id: 'whoami',
      title: TITLE,
      color: COLOR,
      question: 'Who is it?',
      placeholder: 'A name',
      champion: 'WHO AM I? CHAMPION',
      accent: '#c39bd3',
      label: category ? WHO_CATEGORY_LABELS[category] : 'Everyone',
      intro:
        "I'm thinking of someone famous. The hints start vague and get easier: click **Guess** as soon as you know who it is. " +
        `The fewer hints you need, the more points you get. You have ${GUESSES_PER_ROUND} guesses per round, and typos are forgiven.`,
      seconds: interaction.options.getInteger('seconds') ?? 10,
      points: roundPoints,
      pick: () => pickPeople(interaction.channelId, category, interaction.options.getInteger('rounds') ?? 5).map(toPuzzle),
    },
    deps,
  );
}
