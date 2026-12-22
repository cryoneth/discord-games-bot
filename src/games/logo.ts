import { InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { logoImage, type LogoView } from '../render/logos.js';
import { nonce } from '../ui/card.js';
import { LOGO_CATEGORY_LABELS, LOGOS, type Logo, type LogoCategory } from './data/logos.js';
import { GUESSES_PER_ROUND, picker, runGuessGame, type GuessDeps, type Puzzle } from './guessgame.js';
import { maskName, matchAnswer, normalizeName, type Verdict } from './names.js';
import { stopGame } from './trivia.js';

export const logoCommand = new SlashCommandBuilder()
  .setName('logo')
  .setDescription('Guess the logo: a zoomed-in detail that slowly zooms out')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('start')
      .setDescription('Start Guess the Logo in this channel')
      .addIntegerOption((o) => o.setName('rounds').setDescription('Logos to guess (3–15, default 6)').setMinValue(3).setMaxValue(15))
      .addStringOption((o) =>
        o
          .setName('category')
          .setDescription('Which logos (default: all of them)')
          .addChoices(...Object.entries(LOGO_CATEGORY_LABELS).map(([value, name]) => ({ name, value }))),
      )
      .addIntegerOption((o) => o.setName('seconds').setDescription('Seconds between hints (5–30, default 8)').setMinValue(5).setMaxValue(30)),
  )
  .addSubcommand((s) => s.setName('stop').setDescription('Stop the logo game in this channel'));

const VIEWS: readonly LogoView[] = ['tiny', 'close', 'shape', 'colour', 'colour'];
const CAPTIONS = ['🔬 A tiny detail', '🔍 Zooming out…', '⬛ The whole logo', '🎨 Now in its brand colour', '🔤 And the shape of the name'];

/** Every accepted answer, and which logo it belongs to. */
const OWNER = new Map(LOGOS.flatMap((l) => [l.name, ...(l.also ?? [])].map((n) => [normalizeName(n), l.name] as const)));

export function checkLogo(guess: string, logo: Logo): Verdict {
  // Naming another logo outright isn't a typo: "Google Maps" is two letters away from "Google Mail".
  const owner = OWNER.get(normalizeName(guess));
  if (owner && owner !== logo.name) return 'wrong';
  return matchAnswer(guess, [logo.name, ...(logo.also ?? [])].map(normalizeName));
}

/** 100, 80, 60, 40, then 20 points: one step for each hint. */
export const logoPoints = (step: number) => Math.max(20, 120 - 20 * step);

export function logoPuzzle(logo: Logo): Puzzle {
  const roll = Math.random();
  const id = nonce();
  const image = (step: number) => ({ name: `logo-${id}-${step}.png`, data: logoImage(logo, VIEWS[step - 1]!, roll), alt: 'The mystery logo' });
  return {
    name: logo.name,
    steps: VIEWS.length,
    check: (guess) => checkLogo(guess, logo),
    body: (step) =>
      [
        CAPTIONS[step - 1],
        ...(step >= 4 ? [`🧭 **Category** · ${LOGO_CATEGORY_LABELS[logo.cat]}`] : []),
        ...(step >= 5 ? [`🔤 **Name** · \`${logo.name.length === 1 ? '_' : maskName(logo.name)}\``] : []),
      ].join('\n'),
    image,
    solutionImage: () => ({ ...image(4), alt: `The ${logo.name} logo` }),
  };
}

const chooseLogos = picker<Logo>((l) => l.name, 90);

export async function handleLogo(interaction: ChatInputCommandInteraction, deps: GuessDeps): Promise<void> {
  if (interaction.options.getSubcommand() === 'stop') return stopGame(interaction, deps, 'logo');
  const category = interaction.options.getString('category') as LogoCategory | null;
  const rounds = interaction.options.getInteger('rounds') ?? 6;
  await runGuessGame(
    interaction,
    {
      id: 'logo',
      title: '🔎 Guess the Logo',
      color: 0x5a82ff,
      question: 'Whose logo is it?',
      placeholder: 'A brand, app or game',
      champion: 'LOGO EXPERT',
      accent: '#5a82ff',
      label: category ? LOGO_CATEGORY_LABELS[category] : 'All logos',
      intro:
        'You see a tiny detail of a logo, and it zooms out step by step. Click **Guess** as soon as you know it: ' +
        `the earlier you get it, the more points. You have ${GUESSES_PER_ROUND} guesses per round, and typos are forgiven.`,
      seconds: interaction.options.getInteger('seconds') ?? 8,
      points: logoPoints,
      pick: () => chooseLogos(interaction.channelId, category ? LOGOS.filter((l) => l.cat === category) : LOGOS, rounds).map(logoPuzzle),
    },
    deps,
  );
}
