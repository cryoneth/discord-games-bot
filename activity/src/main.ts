import { DiscordSDK } from '@discord/embedded-app-sdk';
import { gameInfo, GAMES, JUST_FOR_FUN, type ClientMessage, type GameId, type HubPlayer, type ServerMessage } from '../../src/shared/protocol';
import { button, card, el, renderPlayers, setPlayerAction, swapKeepScroll, toast, waiting, type Ctx, type View } from './core';
import { icon, type IconName } from './icons';
import { isMuted, onMuteChange, play, setMuted } from './sfx';
import { createChess } from './games/chess';
import { createForbidden } from './games/forbidden';
import { createLandGrab } from './games/landgrab';
import { createMarket } from './games/market';
import { createMassReaction } from './games/massreaction';
import { createOddOneOut } from './games/oddoneout';
import { createQuiz } from './games/quiz';
import { createSketch } from './games/sketch';
import './games.css';
import './sketch.css';
import './chess.css';

const FACTORIES: Record<GameId, (ctx: Ctx) => View> = {
  drawing: createSketch,
  oddoneout: createOddOneOut,
  forbidden: createForbidden,
  quiz: createQuiz,
  market: createMarket,
  massreaction: createMassReaction,
  chess: createChess,
  landgrab: createLandGrab,
};

const app = document.getElementById('app')!;

let me = '';
/** Server moderator: can stop the game or take over as host. */
let amMod = false;
let ws: WebSocket | null = null;
let accessToken = '';
let instanceId = '';
let fatal = false;
let clockOffset = 0;
let players: HubPlayer[] = [];
let game: GameId | null = null;
let view: View | null = null;
/** Game messages that arrived before their screen was mounted. */
let pending: ({ t: string } & Record<string, unknown>)[] = [];
let playing = false;

/** Host-only control that floats over every game while one is running. */
const endLabel = el('span', { className: 'lbl', textContent: ' End game' });
const endButton = el('button', { type: 'button', className: 'end-game', title: 'End game' }, icon('square'), endLabel);
endButton.onclick = () => {
  if (endButton.dataset.armed) send({ t: 'g', m: { t: 'end' } });
  else {
    endButton.dataset.armed = '1';
    endLabel.textContent = ' Tap again to end';
    setTimeout(() => {
      delete endButton.dataset.armed;
      endLabel.textContent = ' End game';
    }, 3000);
  }
};
/** Moderator controls over a game someone else is hosting: take over as host, or stop it. */
const takeoverButton = el('button', { type: 'button', className: 'end-game mod-btn', title: 'Take control (moderator)' }, icon('crown'), el('span', { className: 'lbl', textContent: ' Take control' }));
takeoverButton.onclick = () => send({ t: 'takeover' });
const stopLabel = el('span', { className: 'lbl', textContent: ' Stop game' });
const stopButton = el('button', { type: 'button', className: 'end-game mod-btn', title: 'Stop game (moderator)' }, icon('stop'), stopLabel);
stopButton.onclick = () => {
  if (stopButton.dataset.armed) send({ t: 'menu' });
  else {
    stopButton.dataset.armed = '1';
    stopLabel.textContent = ' Tap again to stop';
    setTimeout(() => {
      delete stopButton.dataset.armed;
      stopLabel.textContent = ' Stop game';
    }, 3000);
  }
};

/** Host and moderators: move on when someone isn't drawing, answering or giving a clue. */
const skipButton = el('button', { type: 'button', className: 'end-game', title: 'Skip this turn' }, icon('skip'), el('span', { className: 'lbl', textContent: ' Skip' }));
skipButton.onclick = () => {
  send({ t: 'skip' });
  // Guards against a double tap skipping two turns.
  skipButton.disabled = true;
  setTimeout(() => (skipButton.disabled = false), 1200);
};

/** Moderators: a Remove button on every other player's row. Lists redraw often, so "tap again" lives out here. */
let armedKick = '';
setPlayerAction((row) => {
  if (!amMod || row.id === me || !players.some((p) => p.id === row.id)) return null;
  const b = el('button', { type: 'button', className: 'kick-btn' });
  const draw = () => {
    const armed = armedKick === row.id;
    b.textContent = armed ? 'Remove?' : '✕';
    b.title = armed ? `Tap again to remove ${row.name}` : `Remove ${row.name} (moderator)`;
    b.setAttribute('aria-label', b.title);
    b.classList.toggle('armed', armed);
  };
  draw();
  b.onclick = () => {
    if (armedKick === row.id) {
      armedKick = '';
      send({ t: 'kick', id: row.id });
    } else {
      armedKick = row.id;
      setTimeout(() => {
        if (armedKick !== row.id) return;
        armedKick = '';
        // The list may have been redrawn since, so reset whichever button is on screen now.
        for (const x of document.querySelectorAll<HTMLButtonElement>('.kick-btn.armed')) {
          x.textContent = '✕';
          x.classList.remove('armed');
        }
      }, 3000);
    }
    draw();
  };
  return b;
});

/** Back to the game picker, for the host (or a moderator) between games. Text on desktop, just the arrow on phones. */
const backButton = el('button', { type: 'button', className: 'end-game back-btn', title: 'All games' }, icon('back'), el('span', { className: 'lbl', textContent: ' All games' }));
backButton.onclick = () => send({ t: 'menu' });
/** Sound on/off, remembered on this device. Sits in every top bar and on the game picker. */
const soundButton = el('button', { type: 'button', className: 'end-game sound-btn' });
const drawSound = (m: boolean) => {
  soundButton.replaceChildren(icon(m ? 'muted' : 'sound'));
  soundButton.title = m ? 'Sound off (tap to turn on)' : 'Sound on (tap to mute)';
  soundButton.setAttribute('aria-label', soundButton.title);
  soundButton.classList.toggle('off', m);
};
drawSound(isMuted());
onMuteChange(drawSound);
soundButton.onclick = () => {
  setMuted(!isMuted());
  play('click');
};

// A soft blip on every enabled button, so taps feel like a game.
document.addEventListener(
  'pointerdown',
  (e) => {
    const b = (e.target as Element | null)?.closest?.('button, .chip');
    if (b && b !== soundButton && !(b as HTMLButtonElement).disabled) play('click');
  },
  { capture: true },
);

/** A game screen can hide the back button (e.g. chess while a board is open). */
let backAllowed = true;

const syncEndButton = () => {
  const host = isHost();
  const showBack = !!game && !playing && backAllowed && (host || amMod);
  backButton.classList.toggle('hidden', !showBack);
  skipButton.classList.toggle('hidden', !(playing && game && gameInfo(game).skippable && (host || amMod)));
  endButton.classList.toggle('hidden', !(playing && game && host));
  takeoverButton.classList.toggle('hidden', !(game && amMod && !host));
  // Between games the back button already does what Stop would.
  stopButton.classList.toggle('hidden', !(game && amMod && !host) || showBack);
  // Lives in the current screen's top bar so it never covers game content.
  const slot = app.querySelector('.end-slot');
  for (const b of [skipButton, endButton, takeoverButton, stopButton]) if (slot && b.parentElement !== slot) slot.append(b);
  const left = app.querySelector('.top-left');
  if (left && left.firstChild !== backButton) left.prepend(backButton);
  // In a game: at the end of the top bar's left cell. On the picker: top-right corner of the header.
  const soundSlot = app.querySelector('.top-left, .picker-head');
  if (soundSlot && soundButton.parentElement !== soundSlot) soundSlot.append(soundButton);
};

const send = (msg: ClientMessage) => {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
};

const isHost = () => players.some((p) => p.id === me && p.host);

const ctx: Ctx = {
  me: () => me,
  send: (m) => send({ t: 'g', m }),
  now: () => Date.now() + clockOffset,
  setClock: (serverNow) => (clockOffset = serverNow - Date.now()),
  showBack: (visible) => {
    backAllowed = visible;
    syncEndButton();
  },
  setPlaying: (p) => {
    playing = p;
    syncEndButton();
  },
};

/** Full-screen message (connecting, errors). */
function notice(...children: Node[]) {
  view?.unmount();
  view = null;
  app.replaceChildren(el('div', { className: 'app' }, el('div', { className: 'stage-center' }, card(...children))));
}

const GAME_ICONS: Record<GameId, IconName> = { drawing: 'palette', oddoneout: 'magnifier', forbidden: 'ban', quiz: 'bolt', market: 'chart', massreaction: 'target', chess: 'pawn', landgrab: 'flag' };

// ── Game picker ────────────────────────────────────────────────────────────

function renderPicker() {
  const host = players.find((p) => p.host);
  const online = players.filter((p) => p.connected).length;
  const list = el('ol', { className: 'plist' });
  renderPlayers(list, players, me, false);
  const amHost = isHost();
  const canPick = amHost || amMod;
  const grid = el(
    'div',
    { className: 'game-grid' },
    ...GAMES.map((g) => {
      const tooFew = online < g.minPlayers;
      const b = el(
        'button',
        { type: 'button', className: 'game-tile', disabled: !canPick },
        el('span', { className: 'tile-emoji' }, icon(GAME_ICONS[g.id])),
        el('span', { className: 'tile-name', textContent: g.name }),
        el('span', { className: 'tile-blurb', textContent: g.blurb }),
        el('span', { className: `tile-players${tooFew ? ' short' : ''}`, textContent: g.playersLabel ?? (g.minPlayers === 1 ? `1–${g.maxPlayers} players` : `${g.minPlayers}–${g.maxPlayers} players`) }),
      );
      if (canPick) b.onclick = () => send({ t: 'choose', game: g.id });
      return b;
    }),
  );
  swapKeepScroll(
    app,
    el(
      'div',
      { className: 'app picker' },
      el(
        'header',
        { className: 'picker-head' },
        el('h1', {}, icon('party'), ' Game Night'),
        el('p', { className: 'sub', textContent: amHost ? 'You’re the host. Pick a game for everyone.' : '' }, !amHost ? waiting(`${host?.name ?? 'The host'} is picking a game…`) : ''),
        amMod && !amHost ? el('p', { className: 'sub' }, button('Take control (moderator)', () => send({ t: 'takeover' }), 'link')) : '',
      ),
      el('main', { className: 'picker-body' }, grid, el('aside', { className: 'panel players' }, el('h2', { textContent: `Here now · ${online}` }), list)),
      el('footer', { className: 'fun-note', textContent: JUST_FOR_FUN }),
    ),
  );
}

function onHub(next: GameId | null, nextPlayers: HubPlayer[]) {
  players = nextPlayers;
  if (next !== game || (next && !view)) {
    view?.unmount();
    view = null;
    playing = false;
    backAllowed = true;
    game = next;
    if (game) {
      play('select');
      view = FACTORIES[game](ctx);
      view.mount(app);
      const queued = pending;
      pending = [];
      for (const m of queued) view.onMessage(m);
    }
  }
  if (!game) renderPicker();
  syncEndButton();
}

// ── Networking ─────────────────────────────────────────────────────────────

function onMessage(msg: ServerMessage) {
  switch (msg.t) {
    case 'welcome':
      me = msg.you;
      amMod = msg.mod ?? false;
      break;
    case 'notice':
      toast(msg.text);
      break;
    case 'hub':
      clockOffset = msg.now - Date.now();
      onHub(msg.game, msg.players);
      break;
    case 'g':
      if (view) view.onMessage(msg.m);
      else pending.push(msg.m);
      break;
    case 'error':
      if (msg.fatal) fatal = true;
      notice(el('div', { className: 'logo' }, icon('warning')), el('p', { textContent: msg.text }));
      break;
  }
}

let retry = 0;
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/.proxy/ws`);
  ws.onopen = () => {
    retry = 0;
    send({ t: 'hello', accessToken, instanceId });
  };
  ws.onmessage = (e) => {
    try {
      onMessage(JSON.parse(e.data as string) as ServerMessage);
    } catch (err) {
      console.error(err);
    }
  };
  ws.onclose = () => {
    if (fatal) return;
    game = null;
    pending = [];
    notice(el('h1', { textContent: 'Reconnecting…' }));
    retry = Math.min(retry + 1, 6);
    setTimeout(connect, 500 * 2 ** retry);
  };
}

async function boot() {
  notice(el('h1', { textContent: 'Connecting…' }));
  // Local playground (scripts/dev-activity.ts). Compiled out of production builds.
  if (import.meta.env.DEV) {
    const params = new URLSearchParams(location.search);
    // Discord always adds frame_id; without it we're in a plain browser tab, so use mock sign-in.
    if (params.has('mock') || !params.has('frame_id')) {
      instanceId = params.get('room') || 'dev';
      accessToken = `mock:${params.get('name') || `Player${Math.floor(Math.random() * 900 + 100)}`}`;
      return connect();
    }
  }
  try {
    const cfg = (await (await fetch('/.proxy/api/config')).json()) as { clientId: string };
    const sdk = new DiscordSDK(cfg.clientId);
    await sdk.ready();
    // Discord's mobile app draws its own header over the top of the Activity.
    if (sdk.platform === 'mobile') document.documentElement.classList.add('discord-mobile');
    instanceId = sdk.instanceId;
    // Only the `identify` scope: username and avatar. No email, no server list.
    const { code } = await sdk.commands.authorize({
      client_id: cfg.clientId,
      response_type: 'code',
      state: '',
      prompt: 'none',
      scope: ['identify'],
    });
    const res = await fetch('/.proxy/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) throw new Error('token exchange failed');
    accessToken = ((await res.json()) as { access_token: string }).access_token;
    connect();
  } catch {
    notice(el('div', { className: 'logo' }, icon('warning')), el('p', { textContent: 'Could not sign in with Discord. Close the activity and try again.' }));
  }
}

void boot();
