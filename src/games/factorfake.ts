import { ButtonStyle, InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { STATEMENTS, type Statement } from './data/factorfake.js';
import { picker } from './guessgame.js';
import { runPickGame, type PickDeps, type PickQuestion } from './pickgame.js';
import { stopGame } from './trivia.js';

export const factorfakeCommand = new SlashCommandBuilder()
  .setName('factorfake')
  .setDescription('Fact or Fake: spot which surprising statements are true')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('start')
      .setDescription('Start Fact or Fake in this channel')
      .addIntegerOption((o) => o.setName('rounds').setDescription('Number of statements (3–20, default 8)').setMinValue(3).setMaxValue(20))
      .addIntegerOption((o) => o.setName('seconds').setDescription('Seconds to pick each round (8–40, default 15)').setMinValue(8).setMaxValue(40)),
  )
  .addSubcommand((s) => s.setName('stop').setDescription('Stop the Fact or Fake game in this channel'));

const chooseStatements = picker<Statement>((s) => s.text, 40);

export function toQuestion(s: Statement): PickQuestion {
  return {
    title: s.text,
    body: 'Fact or fake?',
    options: [
      { label: 'Fact', emoji: '✅', style: ButtonStyle.Success },
      { label: 'Fake', emoji: '❌', style: ButtonStyle.Danger },
    ],
    correct: s.fact ? 0 : 1,
    reveal: `${s.fact ? '✅ **Fact!**' : '❌ **Fake!**'} ${s.why}`,
  };
}

export async function handleFactorfake(interaction: ChatInputCommandInteraction, deps: PickDeps): Promise<void> {
  if (interaction.options.getSubcommand() === 'stop') return stopGame(interaction, deps, 'factorfake');
  await runPickGame(
    interaction,
    {
      id: 'factorfake',
      title: '🧐 Fact or Fake',
      color: 0x22c4b2,
      accent: '#22c4b2',
      champion: 'FACT CHECKER',
      label: 'Strange but true?',
      intro: 'Some of these statements are true and some are nonsense. Pick **Fact** or **Fake** in secret. Right answers in a row score a bonus. Jump in any time.',
      footer: 'Picks are secret, and you can change yours until time runs out',
      seconds: interaction.options.getInteger('seconds') ?? 15,
      questions: chooseStatements(interaction.channelId, STATEMENTS, interaction.options.getInteger('rounds') ?? 8).map(toQuestion),
    },
    deps,
  );
}
