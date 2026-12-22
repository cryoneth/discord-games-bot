import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, test } from 'node:test';
import type { ChatInputCommandInteraction } from 'discord.js';
import { commands } from '../src/commands/index.js';
import { findGame, LEADERBOARD_GAMES, suggestGames } from '../src/commands/meta.js';
import { formatNumber, handleClosest, parseNumber, rankGuesses } from '../src/games/closest.js';
import { ESTIMATES } from '../src/games/data/closest.js';
import { EMOJI_CATEGORY_LABELS, EMOJI_PUZZLES } from '../src/games/data/emoji.js';
import { STATEMENTS } from '../src/games/data/factorfake.js';
import { CELEBRITIES } from '../src/games/data/followers.js';
import { LOGO_CATEGORY_LABELS, LOGOS } from '../src/games/data/logos.js';
import { WORDS } from '../src/games/data/words.js';
import { toQuestion } from '../src/games/factorfake.js';
import { celebrityChain, followerQuestions, handleFollowers, MIN_GAP } from '../src/games/followers.js';
import { handleHotpotato, holdPoints, maxFuse, nextHolder } from '../src/games/hotpotato.js';
import { checkLogo, handleLogo, logoPoints, logoPuzzle } from '../src/games/logo.js';
import { streakPoints } from '../src/games/pickgame.js';
import { ChannelSessions, GameControl } from '../src/games/sessions.js';
import { emojiPuzzle, revealLetters, scramble, SCRAMBLE_WORDS, scramblePuzzle } from '../src/games/wordplay.js';
import { findDetail, logoImage } from '../src/render/logos.js';
import type { GameResult, ScoreStore } from '../src/store.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── A tiny stand-in for a Discord channel: records messages and lets tests click buttons ──

type Json = Record<string, any>;
const flat = (payload: Json): Json[] => {
  const out: Json[] = [];
  const walk = (c: Json) => (out.push(c), (c.components ?? []).forEach(walk), c.accessory && walk(c.accessory));
  for (const c of payload.components ?? []) walk(c.toJSON ? c.toJSON() : c);
  return out;
};

class FakeMessage {
  collectors: EventEmitter[] = [];
  constructor(public payload: Json) {}
  get text() {
    return `${this.payload.content ?? ''}${flat(this.payload).map((c) => c.content ?? '').join('\n')}`;
  }
  get buttons() {
    return flat(this.payload).filter((c) => c.type === 2 && !c.disabled);
  }
  async edit(p: Json) {
    this.payload = p;
    return this;
  }
  createMessageComponentCollector(o: { time?: number } = {}) {
    const c = new EventEmitter() as EventEmitter & { stop: (r?: string) => void };
    let ended = false;
    c.stop = (reason = 'user') => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      this.collectors = this.collectors.filter((x) => x !== c);
      c.emit('end', [], reason);
    };
    const timer = o.time ? setTimeout(() => c.stop('time'), o.time) : undefined;
    this.collectors.push(c);
    return c;
  }
  awaitMessageComponent() {
    return Promise.reject(new Error('time'));
  }
  /** Clicks a button as someone. Returns what they were told. `typed` fills in the pop-up it opens. */
  async click(userId: string, label: RegExp, typed?: string): Promise<string> {
    const b = this.buttons.find((x) => label.test(x.label ?? ''));
    assert.ok(b, `no button ${label} on: ${this.text}`);
    const told: string[] = [];
    const reply = async (p: Json) => void told.push(p.content ?? '');
    const btn: Json = {
      id: String(Math.random()),
      customId: b.custom_id,
      user: { id: userId },
      reply,
      deferUpdate: async () => {},
      update: async (p: Json) => void (this.payload = p),
      showModal: async (m: any) => void (btn.modal = m.toJSON()),
      awaitModalSubmit: async () => {
        assert.ok(btn.modal.title.length <= 45 && btn.modal.components[0].label.length <= 45, 'pop-up text too long');
        return { user: { id: userId }, fields: { getTextInputValue: () => typed ?? '' }, reply };
      },
    };
    for (const c of [...this.collectors]) c.emit('collect', btn);
    await wait(15);
    return told.join('\n');
  }
}

/** Stops whatever a failed test left running, so the file always finishes. */
let running: { stopAll(): void }[] = [];
afterEach(() => {
  for (const s of running) s.stopAll();
  running = [];
});

function setup(options: Json = {}) {
  const messages: FakeMessage[] = [];
  const channel = {
    isSendable: () => true,
    send: async (p: Json) => {
      const m = new FakeMessage(p);
      messages.push(m);
      return m;
    },
  };
  const recorded: { game: string; results: GameResult[] }[] = [];
  const sessions = new ChannelSessions();
  running.push(sessions);
  const store = { record: (_g: string, game: string, results: GameResult[]) => (recorded.push({ game, results }), true) } as unknown as ScoreStore;
  const interaction = {
    channel,
    channelId: 'c',
    guildId: 'g',
    user: { id: 'HOST' },
    options: { getSubcommand: () => 'start', getInteger: (n: string) => options[n] ?? null, getString: (n: string) => options[n] ?? null },
    reply: async (p: Json) => ({ resource: { message: await channel.send(p) } }),
  } as unknown as ChatInputCommandInteraction;
  const last = () => messages[messages.length - 1]!;
  /** Waits for a new message matching `re`, skipping pauses on the way. */
  const until = async (re: RegExp) => {
    for (let i = 0; i < 200; i++) {
      await wait(10);
      if (messages.length && re.test(last().text)) {
        await wait(10); // let the game start listening
        return last();
      }
    }
    assert.fail(`never saw ${re}; last: ${last()?.text}`);
  };
  return { messages, last, until, recorded, sessions, store, interaction, control: () => sessions.get('c')!.control };
}

// ── Moderator controls ──

test('game control: skip, stop, remove and let back', () => {
  const c = new GameControl();
  c.players.add('A');
  const first = c.step();
  c.skip();
  assert.ok(first.aborted && c.skipped && !c.stopped);
  const second = c.step();
  assert.ok(!second.aborted && !c.skipped, 'a skip only ends the current step');
  const gone: string[] = [];
  c.onRemove = (id) => void gone.push(id);
  assert.equal(c.remove('Z'), false, 'not playing');
  assert.equal(c.remove('A'), true);
  assert.deepEqual(gone, ['A']);
  assert.ok(c.removed.has('A') && !c.players.has('A'));
  assert.ok(c.allow('A') && !c.removed.has('A'));
  c.stop();
  assert.ok(second.aborted && c.stopped && !c.skipped);
});

// ── Commands ──

test('commands: valid, unique, and every scored game is on the leaderboard filter', () => {
  const json = commands.map((c) => c.toJSON());
  assert.equal(new Set(json.map((c) => c.name)).size, json.length);
  assert.ok(json.length <= 100);
  assert.equal(new Set(LEADERBOARD_GAMES.map((g) => g.value)).size, LEADERBOARD_GAMES.length);
  for (const g of ['logo', 'emojiquiz', 'scramble', 'followers', 'factorfake', 'closest', 'hotpotato']) {
    assert.ok(json.some((c) => c.name === g), g);
    assert.equal(findGame(g, LEADERBOARD_GAMES)?.value, g);
  }
  assert.ok(suggestGames('', LEADERBOARD_GAMES).length <= 25);
  assert.equal(findGame('more or less', LEADERBOARD_GAMES)?.value, 'followers');
  assert.equal(findGame('nope', LEADERBOARD_GAMES), null);
});

// ── Logos ──

test('logos: unique, drawable, and each category can fill a game', () => {
  assert.equal(new Set(LOGOS.map((l) => l.name)).size, LOGOS.length);
  for (const cat of Object.keys(LOGO_CATEGORY_LABELS)) assert.ok(LOGOS.filter((l) => l.cat === cat).length >= 6, cat);
  for (const l of LOGOS) {
    assert.match(l.color, /^#[0-9a-f]{6}$/);
    assert.equal(checkLogo(l.name.toUpperCase(), l), 'right', l.name);
    for (const roll of [0, 0.99]) {
      const d = findDetail(l.path, 6, roll);
      assert.ok(d.x >= 0 && d.x <= 18.5 && d.y >= 0 && d.y <= 18.5, l.name);
    }
  }
  // Every accepted answer belongs to one logo only.
  for (const l of LOGOS) for (const other of LOGOS) if (l !== other) assert.notEqual(checkLogo(l.name, other), 'right', `${l.name} counts as ${other.name}`);
});

test('logo puzzle: pictures change every step and nothing gives the answer away', () => {
  const nike = LOGOS.find((l) => l.name === 'Nike')!;
  const p = logoPuzzle(nike);
  const names = new Set<string>();
  for (let s = 1; s <= p.steps; s++) {
    const img = p.image!(s);
    names.add(img.name);
    assert.equal(img.data.subarray(1, 4).toString(), 'PNG');
    assert.doesNotMatch(`${img.name} ${img.alt} ${p.body(s)}`, /nike/i);
  }
  assert.equal(names.size, p.steps);
  assert.notDeepEqual(logoImage(nike, 'tiny', 0), logoImage(nike, 'shape', 0));
  assert.deepEqual([1, 2, 3, 4, 5].map(logoPoints), [100, 80, 60, 40, 20]);
  assert.equal(checkLogo('twitter', LOGOS.find((l) => l.name === 'X')!), 'right');
});

test('logo game: a right guess wins, a removed player is shut out, a skip moves on', async () => {
  const s = setup({ rounds: 3 });
  const done = handleLogo(s.interaction, s);
  await s.until(/is starting/);
  s.control().skip();
  const round1 = await s.until(/Round 1 of 3/);
  assert.match(await round1.click('A', /Guess/, 'definitely wrong'), /not \*\*/);
  assert.match(round1.text, /Round 1/);
  assert.equal(s.control().remove('A'), true);
  assert.match(await round1.click('A', /Guess/, 'x'), /removed you/);
  s.control().skip();
  await wait(20);
  assert.match(round1.text, /Skipped by a moderator/);
  assert.equal(round1.buttons.length, 0);
  s.control().skip();
  const round2 = await s.until(/Round 2 of 3/);
  s.control().players.add('B');
  s.control().stop();
  await done;
  assert.match(round2.text, /Game stopped/);
  assert.match(s.last().text, /stopped/);
  assert.deepEqual(s.recorded[0]!.results.map((r) => r.userId), ['B'], 'the removed player is not recorded');
  assert.equal(s.sessions.get('c'), undefined);
});

// ── Emoji and scramble ──

test('emoji puzzles: unique, answerable, and hints never spell the answer', () => {
  assert.equal(new Set(EMOJI_PUZZLES.map((e) => e.name)).size, EMOJI_PUZZLES.length);
  assert.equal(new Set(EMOJI_PUZZLES.map((e) => e.emoji)).size, EMOJI_PUZZLES.length);
  for (const cat of Object.keys(EMOJI_CATEGORY_LABELS)) assert.ok(EMOJI_PUZZLES.filter((e) => e.cat === cat).length >= 8, cat);
  for (const e of EMOJI_PUZZLES) {
    const p = emojiPuzzle(e);
    assert.equal(p.check(e.name), 'right', e.name);
    for (const alt of e.also ?? []) assert.equal(p.check(alt), 'right', alt);
    assert.ok(!p.body(4).toLowerCase().includes(e.name.toLowerCase()), `${e.name} is in its own hints`);
  }
});

test('scramble: mixed up, solvable, spelling counts', () => {
  assert.ok(SCRAMBLE_WORDS.length >= 150, String(SCRAMBLE_WORDS.length));
  const key = (w: string) => [...w].sort().join('');
  assert.equal(new Set(SCRAMBLE_WORDS.map(key)).size, SCRAMBLE_WORDS.length, 'two words with the same letters');
  for (const w of SCRAMBLE_WORDS) {
    const mixed = scramble(w);
    assert.notEqual(mixed, w);
    assert.equal(key(mixed), key(w));
    const p = scramblePuzzle(w);
    assert.equal(p.check(w.toUpperCase()), 'right');
    assert.equal(p.check(`${w}s`), 'wrong');
    assert.ok(!p.body(4).toLowerCase().replace(/ /g, '').includes(w));
  }
  assert.equal(revealLetters('penguin', [2, 0], 1), '_ _ n _ _ _ _');
});

test('drawing words: unique, short and plain', () => {
  assert.equal(new Set(WORDS).size, WORDS.length);
  assert.ok(WORDS.length >= 500);
  for (const w of WORDS) assert.match(w, /^[a-z][a-z ]{1,23}$/);
});

// ── More or Less, Fact or Fake ──

test('followers: chains never repeat or ask about near-ties, and the reveal is right', () => {
  assert.equal(new Set(CELEBRITIES.map((c) => c.name)).size, CELEBRITIES.length);
  for (let n = 0; n < 200; n++) {
    const chain = celebrityChain(20);
    assert.equal(chain.length, 21);
    assert.equal(new Set(chain).size, 21);
    for (let i = 1; i < chain.length; i++) {
      const [a, b] = [chain[i - 1]!.millions, chain[i]!.millions];
      assert.ok(Math.max(a, b) / Math.min(a, b) >= MIN_GAP);
    }
  }
  const qs = Array.from({ length: 50 }, () => followerQuestions(8)).flat();
  assert.equal(qs.length, 400);
  for (const q of qs) assert.match(q.reveal, q.correct === 0 ? /More!/ : /Less!/);
  const more = qs.filter((q) => q.correct === 0).length / qs.length;
  assert.ok(more > 0.35 && more < 0.65, `lopsided: ${more}`);
  assert.deepEqual([1, 2, 6, 9].map(streakPoints), [100, 110, 150, 150]);
});

test('fact or fake: unique, short, and roughly balanced', () => {
  assert.equal(new Set(STATEMENTS.map((s) => s.text)).size, STATEMENTS.length);
  const facts = STATEMENTS.filter((s) => s.fact).length;
  assert.ok(facts / STATEMENTS.length > 0.4 && facts / STATEMENTS.length < 0.6, `${facts}/${STATEMENTS.length}`);
  assert.equal(toQuestion({ text: 't', fact: false, why: 'w' }).correct, 1);
});

test('followers game: right picks score, a skipped round scores nothing, two empty rounds end it', async () => {
  const s = setup({ rounds: 6, seconds: 1 });
  const done = handleFollowers(s.interaction, s);
  await s.until(/is starting/);
  s.control().skip();
  const r1 = await s.until(/Round 1 of 6/);
  assert.match(await r1.click('A', /More/), /picked \*\*More/);
  await r1.click('B', /Less/);
  s.control().skip();
  await wait(20);
  assert.match(r1.text, /Skipped by a moderator/);
  s.control().skip();
  const r2 = await s.until(/Round 2 of 6/);
  await r2.click('A', /More/);
  await r2.click('B', /Less/);
  await wait(1100);
  assert.match(r2.text, /Right \(1\/2\)/);
  for (const n of [3, 4]) {
    s.control().skip();
    const r = await s.until(new RegExp(`Round ${n} of 6`));
    await wait(1100);
    assert.match(r.text, /Nobody picked/);
  }
  await done;
  assert.match(s.last().text, /Nobody played for 2 rounds/);
  const { game, results } = s.recorded[0]!;
  assert.equal(game, 'followers');
  assert.deepEqual(results.map((r) => r.points).sort(), [0, 100]);
  assert.equal(results.filter((r) => r.won).length, 1);
});

// ── Closest ──

test('closest: reads numbers the way people type them', () => {
  const cases: [string, number | null][] = [
    ['1500', 1500], ['1,500', 1500], ['1 500', 1500], ['1.5k', 1500], ['2 million', 2e6], ['2.5M', 2.5e6], ['1,234,567', 1234567], ['1.234.567', 1234567],
    ['-89.2', -89.2], ['−40', -40], ['3,5', 3.5], ['1,234.5', 1234.5], ['9.58', 9.58], ['42.195', 42.195], ['12 apples', null], ['', null], ['abc', null], ['1e999', null],
  ];
  for (const [text, n] of cases) assert.equal(parseNumber(text), n, text);
  assert.equal(formatNumber(1912, { unit: 'year' }), '1912');
  assert.equal(formatNumber(384400, { unit: 'km' }), '384,400 km');
});

test('closest: nearest three score, ties share, exact adds a bonus', () => {
  const r = rankGuesses(new Map([['a', 90], ['b', 110], ['c', 100], ['d', 500], ['e', 700]]), 100);
  assert.deepEqual(r.map((x) => [x.userId, x.place, x.points]), [['c', 0, 150], ['a', 1, 60], ['b', 1, 60], ['d', 3, 0], ['e', 4, 0]]);
  assert.equal(new Set(ESTIMATES.map((e) => e.q)).size, ESTIMATES.length);
  assert.ok(ESTIMATES.length >= 60);
  for (const e of ESTIMATES) assert.equal(parseNumber(String(e.answer)), e.answer, e.q);
});

test('closest game: guesses come in through the pop-up and can be changed', async () => {
  const s = setup({ rounds: 3, seconds: 1 });
  const done = handleClosest(s.interaction, s);
  await s.until(/is starting/);
  s.control().skip();
  const r1 = await s.until(/Round 1 of 3/);
  assert.match(await r1.click('A', /Guess/, 'lots'), /couldn't read/);
  assert.match(await r1.click('A', /Guess/, '5'), /Your guess is \*\*5/);
  await r1.click('A', /Guess/, '6');
  await r1.click('B', /Guess/, '999999999999');
  await wait(1100);
  assert.match(r1.text, /The answer is/);
  assert.match(r1.text, /🥇 <@/);
  s.control().stop();
  await done;
  assert.deepEqual(s.recorded[0]!.results.map((r) => r.points).sort((a, b) => a - b), [60, 100]);
});

// ── Hot Potato ──

test('hot potato: helpers', () => {
  assert.equal(holdPoints(4999), 4);
  assert.equal(holdPoints(60_000), 15);
  assert.ok(maxFuse(2) >= 10 && maxFuse(25) === 26);
  for (let i = 0; i < 50; i++) assert.notEqual(nextHolder(['a', 'b', 'c'], 'a'), 'a');
});

test('hot potato game: only the holder throws, skipping spares everyone, removing the holder moves it on', async () => {
  const s = setup();
  const done = handleHotpotato(s.interaction, s);
  const lobby = await s.until(/Click \*\*Join/);
  await lobby.click('A', /Join/);
  await lobby.click('B', /Join/);
  await lobby.click('HOST', /Start now/);
  const r1 = await s.until(/Round 1/);
  const holder = () => /<@(\w+)>\*\* has the potato/.exec(s.last().text)![1]!;
  const first = holder();
  const other = ['HOST', 'A', 'B'].find((x) => x !== first)!;
  assert.match(await r1.click(other, /Throw/), /don't have the potato/);
  assert.match(await r1.click('Z', /Throw/), /not in this round/);
  await r1.click(first, /Throw/);
  assert.notEqual(holder(), first);
  s.control().skip();
  await wait(20);
  assert.match(r1.text, /Nobody is out/);
  s.control().skip();
  await s.until(/Round 2/);
  const second = holder();
  s.control().remove(second);
  await wait(20);
  assert.notEqual(holder(), second);
  const loser = holder();
  s.control().remove(loser);
  await done;
  const winner = ['HOST', 'A', 'B'].find((x) => x !== second && x !== loser)!;
  assert.match(s.last().text, new RegExp(`<@${winner}>\\*\\* never got burned`));
  assert.deepEqual(s.recorded[0]!.results.map((r) => [r.userId, r.won]), [[winner, true]]);
});

// ── Skipping and removing in the Activity ──

const { Hub } = await import('../src/activity/hub.js');
const { OddOneOutRoom } = await import('../src/activity/games/oddoneout.js');
const { ForbiddenRoom } = await import('../src/activity/games/forbidden.js');
const { Room } = await import('../src/activity/room.js');

function hubWith(factory: (hub: InstanceType<typeof Hub>) => unknown, ids: string[]) {
  const hub = new Hub('i', 'g', null, (_game, h) => factory(h) as never);
  running.push({ stopAll: () => hub.dispose() });
  const people = Object.fromEntries(
    ids.map((id) => {
      const inbox: Json[] = [];
      const p = { inbox, closed: false, conn: { send: (m: unknown) => void inbox.push(m as Json), close: () => void (p.closed = true) } };
      hub.join({ id, name: id, mod: id === 'MOD' }, p.conn as never);
      return [id, p];
    }),
  );
  const state = (id = ids[0]!) => [...people[id]!.inbox].reverse().find((m) => m.t === 'g' && m.m.t === 'state')!.m as Json;
  return { hub, people, state };
}
const ctxOf = { instanceId: 'i', guildId: 'g', channelId: null, onGameEnd: () => {} };

test('activity skip: a drawer who never picks a word loses the turn, and only the host or a mod can skip', () => {
  const { hub, state } = hubWith(() => new Room('i', 'g', null, { onGameEnd: () => {} }), ['A', 'B', 'C', 'MOD']);
  hub.handle('A', { t: 'choose', game: 'drawing' });
  hub.handle('A', { t: 'g', m: { t: 'start' } });
  assert.equal(state().phase, 'choosing');
  const first = state().drawerId;
  hub.handle('B', { t: 'skip' });
  assert.equal(state().drawerId, first, 'other players cannot skip');
  hub.handle('MOD', { t: 'skip' });
  assert.equal(state().phase, 'choosing');
  assert.notEqual(state().drawerId, first);
  // Mid-drawing, a skip shows the answer; one more moves on.
  const second = state().drawerId;
  hub.handle(second, { t: 'g', m: { t: 'pick', index: 0 } });
  assert.equal(state().phase, 'drawing');
  hub.handle('A', { t: 'skip' });
  assert.equal(state().phase, 'reveal');
  hub.handle('A', { t: 'skip' });
  assert.notEqual(state().drawerId, second);
  hub.dispose();
});

test('activity remove: gone from the game, locked out until let back, moderators are safe', () => {
  const { hub, people, state } = hubWith(() => new Room('i', 'g', null, { onGameEnd: () => {} }), ['A', 'B', 'C', 'MOD']);
  hub.handle('A', { t: 'choose', game: 'drawing' });
  hub.handle('A', { t: 'g', m: { t: 'start' } });
  hub.handle('B', { t: 'kick', id: 'C' });
  assert.ok(!people.C!.closed, 'players cannot remove anyone');
  hub.handle('MOD', { t: 'kick', id: 'A' });
  assert.ok(people.A!.closed);
  assert.ok(!state('B').players.some((p: Json) => p.id === 'A'));
  // The removed player was drawing: everyone sees the answer, then the next one is up.
  assert.equal(state('B').phase, 'reveal');
  hub.handle('MOD', { t: 'skip' });
  assert.notEqual(state('B').drawerId, 'A');
  assert.equal(hub.hostId(), 'B', 'the next player becomes host');
  assert.equal(hub.join({ id: 'A', name: 'A' }, people.A!.conn as never), false, 'cannot come straight back');
  assert.equal(hub.allow('A'), true);
  assert.equal(hub.join({ id: 'A', name: 'A' }, people.A!.conn as never), true);
  assert.equal(hub.kick('MOD'), false);
  hub.dispose();
});

test('activity skip: odd one out and forbidden words get past idle players', () => {
  const odd = hubWith(() => new OddOneOutRoom(ctxOf), ['A', 'B', 'C']);
  odd.hub.handle('A', { t: 'choose', game: 'oddoneout' });
  odd.hub.handle('A', { t: 'g', m: { t: 'start' } });
  for (let i = 0; i < 6; i++) { // three players, two clue rounds
    const turn = odd.state().turnId;
    assert.equal(odd.state().phase, 'clues');
    odd.hub.handle('A', { t: 'skip' });
    assert.notEqual(odd.state().turnId, turn);
  }
  assert.equal(odd.state().phase, 'vote');
  odd.hub.handle('A', { t: 'skip' });
  assert.notEqual(odd.state().phase, 'vote');
  odd.hub.dispose();

  const forb = hubWith(() => new ForbiddenRoom(ctxOf), ['A', 'B', 'C', 'D']);
  forb.hub.handle('A', { t: 'choose', game: 'forbidden' });
  forb.hub.handle('A', { t: 'g', m: { t: 'start' } });
  const describer = forb.state().describerId;
  assert.equal(forb.state().phase, 'ready');
  forb.hub.handle('A', { t: 'skip' });
  assert.equal(forb.state().phase, 'ready');
  assert.notEqual(forb.state().describerId, describer);
  forb.hub.dispose();
});
