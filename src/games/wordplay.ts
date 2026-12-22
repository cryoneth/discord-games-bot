import { InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { shuffle } from '../util/random.js';
import { EMOJI_CATEGORY_LABELS, EMOJI_PUZZLES, type EmojiCategory, type EmojiPuzzle } from './data/emoji.js';
import { WORDS } from './data/words.js';
import { GUESSES_PER_ROUND, picker, runGuessGame, type GuessDeps, type Puzzle } from './guessgame.js';
import { maskName, matchAnswer, normalizeName } from './names.js';
import { stopGame } from './trivia.js';

/** Emoji Quiz and Word Scramble: two short word puzzles on the shared guessing runner. */

// ── Emoji Quiz ──

export const emojiquizCommand = new SlashCommandBuilder()
  .setName('emojiquiz')
  .setDescription('Guess the film, show, song, game or saying from emoji')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('start')
      .setDescription('Start an Emoji Quiz in this channel')
      .addIntegerOption((o) => o.setName('rounds').setDescription('Puzzles to solve (3–15, default 6)').setMinValue(3).setMaxValue(15))
      .addStringOption((o) =>
        o
          .setName('category')
          .setDescription('What to guess (default: a mix)')
          .addChoices(...Object.entries(EMOJI_CATEGORY_LABELS).map(([value, name]) => ({ name, value }))),
      )
      .addIntegerOption((o) => o.setName('seconds').setDescription('Seconds between hints (6–30, default 12)').setMinValue(6).setMaxValue(30)),
  )
  .addSubcommand((s) => s.setName('stop').setDescription('Stop the Emoji Quiz in this channel'));

export function emojiPuzzle(e: EmojiPuzzle): Puzzle {
  const hints = [`# ${e.emoji}`, `🧭 **Category** · ${EMOJI_CATEGORY_LABELS[e.cat]}`, `💡 **Clue** · ${e.clue}`, `🔤 **Name** · \`${maskName(e.name)}\``];
  const answers = [e.name, ...(e.also ?? [])].map(normalizeName);
  return {
    name: e.name,
    steps: hints.length,
    check: (guess) => matchAnswer(guess, answers),
    body: (step) => hints.slice(0, step).join('\n'),
    solution: () => hints[0]!,
  };
}

/** 100, 75, 50, then 25 points. */
export const emojiPoints = (step: number) => Math.max(25, 125 - 25 * step);

const chooseEmoji = picker<EmojiPuzzle>((e) => e.name, 60);

export async function handleEmojiquiz(interaction: ChatInputCommandInteraction, deps: GuessDeps): Promise<void> {
  if (interaction.options.getSubcommand() === 'stop') return stopGame(interaction, deps, 'emojiquiz');
  const category = interaction.options.getString('category') as EmojiCategory | null;
  const rounds = interaction.options.getInteger('rounds') ?? 6;
  await runGuessGame(
    interaction,
    {
      id: 'emojiquiz',
      title: '🧩 Emoji Quiz',
      color: 0xffcf3f,
      question: 'What do the emoji mean?',
      placeholder: 'A title, saying or name',
      champion: 'EMOJI MASTER',
      accent: '#ffcf3f',
      label: category ? EMOJI_CATEGORY_LABELS[category] : 'Mixed',
      intro: `Each row of emoji stands for a film, show, song, game, book, brand or saying. Click **Guess** when you know it: the fewer hints you need, the more points. You have ${GUESSES_PER_ROUND} guesses per round, and typos are forgiven.`,
      seconds: interaction.options.getInteger('seconds') ?? 12,
      points: emojiPoints,
      pick: () => chooseEmoji(interaction.channelId, category ? EMOJI_PUZZLES.filter((e) => e.cat === category) : EMOJI_PUZZLES, rounds).map(emojiPuzzle),
    },
    deps,
  );
}

// ── Word Scramble ──

export const scrambleCommand = new SlashCommandBuilder()
  .setName('scramble')
  .setDescription('Unscramble the word before anyone else')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('start')
      .setDescription('Start a Word Scramble in this channel')
      .addIntegerOption((o) => o.setName('rounds').setDescription('Words to unscramble (3–15, default 6)').setMinValue(3).setMaxValue(15))
      .addIntegerOption((o) => o.setName('seconds').setDescription('Seconds between hints (6–30, default 12)').setMinValue(6).setMaxValue(30)),
  )
  .addSubcommand((s) => s.setName('stop').setDescription('Stop the Word Scramble in this channel'));

/** Words whose letters also spell another everyday word ("garden" and "danger"), so there'd be two right answers. */
const AMBIGUOUS = new Set([
  'bowling', 'candle', 'castle', 'desert', 'garden', 'kitchen', 'lantern', 'monster', 'painter', 'parrot', 'planet', 'saddle', 'shower', 'singer', 'spider', 'stapler', 'statue', 'tablet', 'teacher',
  'toaster', 'triangle', 'dessert', 'sandal', 'pirate', 'camper', 'cheetah', 'marble', 'necklace',
]);

export const SCRAMBLE_WORDS: readonly string[] = WORDS.filter((w) => /^[a-z]{6,10}$/.test(w) && !AMBIGUOUS.has(w));

/** Mixes the letters, never leaving the word readable as it is. */
export function scramble(word: string): string {
  for (let i = 0; i < 20; i++) {
    const mixed = shuffle([...word]).join('');
    if (mixed !== word && mixed[0] !== word[0]) return mixed;
  }
  return [...word].reverse().join('');
}

/** Shows `count` letters of the word in place: "p _ _ g u _ _". `order` is which letters come first. */
export function revealLetters(word: string, order: readonly number[], count: number): string {
  const shown = new Set(order.slice(0, count));
  return [...word].map((ch, i) => (shown.has(i) ? ch : '_')).join(' ');
}

export function scramblePuzzle(word: string): Puzzle {
  const mixed = [...scramble(word).toUpperCase()].join(' ');
  // The first letter is the biggest help, so it comes last.
  const order = [...shuffle([...word].map((_, i) => i).slice(1)), 0];
  const steps = 4;
  const lettersAt = (step: number) => Math.round(((step - 1) / (steps - 1)) * Math.floor(word.length * 0.6));
  return {
    name: word.toUpperCase(),
    steps,
    check: (guess) => (normalizeName(guess).replace(/ /g, '') === word ? 'right' : 'wrong'),
    body: (step) => `# \`${mixed}\`\n🔢 **${word.length} letters**${step > 1 ? `\n🔤 \`${revealLetters(word, order, lettersAt(step)).toUpperCase()}\`` : ''}`,
  };
}

const chooseWords = picker<string>((w) => w, 80);

export async function handleScramble(interaction: ChatInputCommandInteraction, deps: GuessDeps): Promise<void> {
  if (interaction.options.getSubcommand() === 'stop') return stopGame(interaction, deps, 'scramble');
  const rounds = interaction.options.getInteger('rounds') ?? 6;
  await runGuessGame(
    interaction,
    {
      id: 'scramble',
      title: '🔀 Word Scramble',
      color: 0xa56bff,
      question: 'What’s the word?',
      placeholder: 'The unscrambled word',
      champion: 'WORD WIZARD',
      accent: '#a56bff',
      label: 'Everyday things',
      intro: `Put the letters back in order and click **Guess**. The first right answer wins the round, and letters are filled in as time runs out. You have ${GUESSES_PER_ROUND} guesses per round.`,
      exact: true,
      seconds: interaction.options.getInteger('seconds') ?? 12,
      points: emojiPoints,
      pick: () => chooseWords(interaction.channelId, SCRAMBLE_WORDS, rounds).map(scramblePuzzle),
    },
    deps,
  );
}
