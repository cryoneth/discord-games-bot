import { dotsCommand, fourInARowCommand, gomokuCommand, higherLowerCommand, mancalaCommand, nimCommand, tictactoeCommand } from '../games/boardgames.js';
import { closestCommand } from '../games/closest.js';
import { factorfakeCommand } from '../games/factorfake.js';
import { followersCommand } from '../games/followers.js';
import { hotpotatoCommand } from '../games/hotpotato.js';
import { logoCommand } from '../games/logo.js';
import { reactionCommand } from '../games/reaction.js';
import { hangmanCommand, numberDuelCommand } from '../games/secretduels.js';
import { lastStandingCommand } from '../games/laststanding.js';
import { minorityCommand } from '../games/minority.js';
import { royaleCommand } from '../games/royale.js';
import { rpsCommand } from '../games/rps.js';
import { triviaCommand } from '../games/trivia.js';
import { whoamiCommand } from '../games/whoami.js';
import { wordguessCommand } from '../games/wordguess.js';
import { emojiquizCommand, scrambleCommand } from '../games/wordplay.js';
import { wyrCommand } from '../games/wyr.js';
import { menuCommand } from './menu.js';
import { modCommand } from './mod.js';
import { musicCommand } from './music.js';
import { tournamentCommand } from './tournament.js';
import { eventCommand } from './event.js';
import { drawCommand, helpCommand, leaderboardCommand, playCommand, privacyCommand, serverDataCommand } from './meta.js';

export const commands = [
  triviaCommand,
  royaleCommand,
  lastStandingCommand,
  minorityCommand,
  wordguessCommand,
  whoamiCommand,
  logoCommand,
  emojiquizCommand,
  scrambleCommand,
  followersCommand,
  factorfakeCommand,
  closestCommand,
  hotpotatoCommand,
  tictactoeCommand,
  fourInARowCommand,
  rpsCommand,
  dotsCommand,
  nimCommand,
  gomokuCommand,
  mancalaCommand,
  higherLowerCommand,
  hangmanCommand,
  numberDuelCommand,
  reactionCommand,
  wyrCommand,
  playCommand,
  drawCommand,
  leaderboardCommand,
  helpCommand,
  menuCommand,
  privacyCommand,
  serverDataCommand,
  modCommand,
  tournamentCommand,
  eventCommand,
  musicCommand,
];
