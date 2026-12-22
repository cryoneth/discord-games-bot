import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChessService, type TourneyEvent } from '../src/activity/chess/service.js';
import { EVENT_GAME_CHOICES, eventAnnouncer, eventSignupSource, howToJoin } from '../src/commands/event.js';
import { suggestGames } from '../src/commands/meta.js';
import { chessSignupSource } from '../src/commands/tournament.js';
import { REMIND_MS, SignupBoard, type Payload, type Poster } from '../src/events/board.js';
import { EVENT_LIMITS, EventService, type EventChange } from '../src/events/service.js';
import { EVENT_KEEP_MS, ScoreStore } from '../src/store.js';

function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), 'events-test-'));
  const store = new ScoreStore(dir);
  return { store, done: () => (store.close(), rmSync(dir, { recursive: true, force: true })) };
}

function fakeClock(start = Date.UTC(2026, 10, 20, 12)) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

function fakePoster() {
  const sent: { channelId: string; payload: Payload; id: string }[] = [];
  const edits: { channelId: string; messageId: string; payload: Payload }[] = [];
  const poster: Poster = {
    send: async (channelId, payload) => {
      const id = `m${sent.length + 1}`;
      sent.push({ channelId, payload, id });
      return id;
    },
    edit: async (channelId, messageId, payload) => void edits.push({ channelId, messageId, payload }),
  };
  return { poster, sent, edits };
}

const base = { game: 'trivia', title: 'Friday Trivia', note: '', maxPlayers: 0, channelId: 'chan', voiceChannelId: '' };

test('events: plan, sign up, limit, start and ping', () => {
  const { store, done } = tempStore();
  const clock = fakeClock();
  const changes: EventChange[] = [];
  const svc = new EventService({ repo: store.events(), changed: (e) => changes.push(e), now: clock.now, timers: false });
  const res = svc.create('guild', 'MOD', { ...base, startsAt: clock.now() + 3_600_000, maxPlayers: 2 });
  assert.ok('row' in res);
  const { row } = res;
  assert.equal(changes.at(-1)!.kind, 'created');

  assert.equal(svc.join('guild', row.id, 'A'), null);
  assert.match(svc.join('guild', row.id, 'A')!, /already/);
  assert.equal(svc.join('guild', row.id, 'B'), null);
  assert.match(svc.join('guild', row.id, 'C')!, /full/);
  assert.match(svc.join('other', row.id, 'C')!, /no longer exists/, 'events belong to one server');
  assert.equal(svc.leave('guild', row.id, 'B'), null);
  assert.match(svc.leave('guild', row.id, 'B')!, /haven't/);
  assert.equal(svc.join('guild', row.id, 'C'), null);
  assert.match(svc.edit('guild', row.id, { maxPlayers: 0 }) ?? 'ok', /ok/);
  assert.deepEqual(svc.signups(row.id), ['A', 'C']);

  svc.tick();
  assert.equal(svc.get('guild', row.id)!.status, 'scheduled', 'not before its time');
  clock.advance(3_600_000);
  svc.tick();
  const started = changes.at(-1)!;
  assert.equal(started.kind, 'started');
  assert.deepEqual(started.kind === 'started' && started.ids, ['A', 'C']);
  assert.equal(started.kind === 'started' && started.late, false);
  assert.match(svc.join('guild', row.id, 'D')!, /already started/);
  assert.equal(svc.cancel('guild', row.id), null, "a started event can't be cancelled");
  done();
});

test('events: validation, cancel, late starts after downtime and per-server cap', () => {
  const { store, done } = tempStore();
  const clock = fakeClock();
  const changes: EventChange[] = [];
  const svc = new EventService({ repo: store.events(), changed: (e) => changes.push(e), now: clock.now, timers: false });
  const later = clock.now() + 3_600_000;
  assert.match((svc.create('g', 'M', { ...base, startsAt: clock.now() - 3_600_000 }) as { error: string }).error, /past/);
  assert.match((svc.create('g', 'M', { ...base, title: '  ', startsAt: later }) as { error: string }).error, /title/);
  assert.match((svc.create('g', 'M', { ...base, startsAt: later, maxPlayers: 1 }) as { error: string }).error, /at least 2/);
  assert.match((svc.create('g', 'M', { ...base, startsAt: clock.now() + 61 * 86_400_000 }) as { error: string }).error, /60 days/);

  const a = (svc.create('g', 'M', { ...base, startsAt: later }) as { row: { id: string } }).row;
  svc.join('g', a.id, 'P');
  assert.equal(svc.cancel('g', a.id)!.status, 'cancelled');
  const cancelled = changes.at(-1)!;
  assert.deepEqual(cancelled.kind === 'cancelled' && cancelled.ids, ['P']);
  assert.match(svc.join('g', a.id, 'Q')!, /no longer exists/);

  // The bot was down over the start time: it still starts, but silently if it's long past.
  const b = (svc.create('g', 'M', { ...base, startsAt: later }) as { row: { id: string } }).row;
  clock.advance(3_600_000 + EVENT_LIMITS.lateStartMs + 60_000);
  const restarted = new EventService({ repo: store.events(), changed: (e) => changes.push(e), now: clock.now, timers: false });
  restarted.tick();
  const late = changes.at(-1)!;
  assert.equal(late.kind === 'started' && late.row.id, b.id);
  assert.equal(late.kind === 'started' && late.late, true);

  for (let i = 0; i < EVENT_LIMITS.perScope; i++) assert.ok('row' in restarted.create('g', 'M', { ...base, startsAt: clock.now() + 3_600_000 }));
  assert.match((restarted.create('g', 'M', { ...base, startsAt: clock.now() + 3_600_000 }) as { error: string }).error, /upcoming events/);
  done();
});

test('sign-up board: announcement, live count, reminder, start ping and close', async () => {
  const { store, done } = tempStore();
  const clock = fakeClock();
  const { poster, sent, edits } = fakePoster();
  const board = new SignupBoard(poster, store.posts(), { now: clock.now, timers: false });
  const svc = new EventService({ repo: store.events(), changed: eventAnnouncer(() => board), now: clock.now, timers: false });
  board.register(eventSignupSource(svc));

  const row = (svc.create('g', 'MOD', { ...base, game: 'quiz', voiceChannelId: 'vc', startsAt: clock.now() + 2 * 3_600_000 }) as { row: { id: string } }).row;
  assert.equal(await board.announce('event', row.id), true);
  assert.equal(sent.length, 1);
  const ids = sent[0]!.payload.components![0]!.toJSON().components.map((c) => (c as { custom_id: string }).custom_id);
  assert.deepEqual(ids, [`signup:event:${row.id}:in`, `signup:event:${row.id}:out`, `signup:event:${row.id}:who`]);
  assert.equal(sent[0]!.payload.pings, undefined, 'the announcement pings nobody');

  svc.join('g', row.id, 'A');
  svc.join('g', row.id, 'B');
  await board.refreshNow('event', row.id);
  const shown = edits.at(-1)!.payload.embeds![0]!.toJSON();
  assert.equal(shown.fields![0]!.value, '2');
  assert.match(shown.description!, /<#vc>.*`\/play`.*Quiz Arena/s);

  // Not yet within the reminder window.
  await board.tick();
  assert.equal(sent.length, 1);
  clock.advance(2 * 3_600_000 - REMIND_MS + 60_000);
  await board.tick();
  assert.equal(sent.length, 2);
  assert.match(sent[1]!.payload.content!, /⏰ \*\*Friday Trivia\*\* starts/);
  assert.deepEqual(sent[1]!.payload.pings, ['A', 'B']);
  await board.tick();
  assert.equal(sent.length, 2, 'reminds once');

  clock.advance(REMIND_MS);
  svc.tick();
  await new Promise((r) => setTimeout(r, 10));
  const start = sent.at(-1)!;
  assert.match(start.payload.content!, /is starting now!/);
  assert.match(start.payload.content!, /<@A> <@B>/);
  assert.deepEqual(start.payload.pings, ['A', 'B']);
  assert.deepEqual(edits.at(-1)!.payload.components, [], 'buttons are removed once it starts');
  assert.equal(store.posts().get('event', row.id), null);
  board.dispose();
  done();
});

test('sign-up board: no reminder for something announced just before, and big pings are split', async () => {
  const { store, done } = tempStore();
  const clock = fakeClock();
  const { poster, sent } = fakePoster();
  const board = new SignupBoard(poster, store.posts(), { now: clock.now, timers: false });
  const svc = new EventService({ repo: store.events(), now: clock.now, timers: false });
  board.register(eventSignupSource(svc));
  const row = (svc.create('g', 'MOD', { ...base, startsAt: clock.now() + 10 * 60_000 }) as { row: { id: string } }).row;
  await board.announce('event', row.id);
  svc.join('g', row.id, 'A');
  await board.tick();
  assert.equal(sent.length, 1, 'starts in 10 minutes: the announcement is reminder enough');

  const many = Array.from({ length: 130 }, (_, i) => `U${i}`);
  await board.ping('chan', 'Go!', many);
  const pings = sent.slice(1);
  assert.equal(pings.length, 3);
  assert.deepEqual(pings.flatMap((p) => p.payload.pings), many);
  assert.ok(pings.every((p) => p.payload.content!.length < 2000));
  board.dispose();
  done();
});

test('chess tournaments use the same sign-up board', async () => {
  const { store, done } = tempStore();
  const clock = fakeClock();
  const { poster, sent } = fakePoster();
  const board = new SignupBoard(poster, store.posts(), { now: clock.now, timers: false });
  const events: TourneyEvent[] = [];
  const chess = new ChessService({ repo: store.chess(), record: () => true, announce: (e) => events.push(e), now: clock.now, timers: false });
  const src = chessSignupSource(chess);
  board.register(src);
  const res = chess.create('guild', 'chan', 'MOD', { name: 'Blitz', startsAt: clock.now() + 3_600_000, durationMin: 30, tc: '3+2', maxPlayers: 10 });
  assert.ok('row' in res);
  const id = res.row.id;
  assert.equal(await board.announce('chess', id), true);
  assert.equal(sent[0]!.payload.embeds![0]!.toJSON().fields![0]!.value, '0/10');

  // Registering with the button joins the tournament itself.
  assert.equal(src.join('guild', id, 'A'), null);
  assert.equal(src.join('guild', id, 'B'), null);
  assert.deepEqual(chess.entrants('guild', id), ['A', 'B']);
  assert.equal(events.at(-1)!.kind, 'changed', 'joins update the announcement');
  assert.deepEqual(src.upcoming(), [{ id, startsAt: res.row.starts_at }]);
  assert.equal(src.item(id)!.open, true);

  clock.advance(3_600_000);
  chess.tick();
  const started = events.find((e) => e.kind === 'started')!;
  assert.deepEqual(started.kind === 'started' && started.ids, ['A', 'B'], 'everyone signed up gets pinged at the start');
  assert.equal(src.item(id)!.open, true, 'late joiners can still register while it runs');
  assert.deepEqual(src.upcoming(), []);
  chess.dispose();
  board.dispose();
  done();
});

test('event data: forget-me, server wipe and cleanup after the event', () => {
  const { store, done } = tempStore();
  const clock = fakeClock(Date.now());
  const svc = new EventService({ repo: store.events(), now: clock.now, timers: false });
  const row = (svc.create('g', 'MOD', { ...base, startsAt: clock.now() + 60_000 }) as { row: { id: string } }).row;
  svc.join('g', row.id, 'A');
  store.posts().save({ kind: 'event', ref_id: row.id, channel_id: 'chan', message_id: 'm1', posted_at: clock.now(), reminded: 0 });
  assert.equal(store.userData('A').eventSignups.length, 1);
  assert.equal(store.userData('MOD').eventsCreated.length, 1);
  store.forgetUser('A');
  store.forgetUser('MOD');
  assert.equal(store.userData('A').eventSignups.length, 0);
  assert.equal(store.events().get(row.id)!.created_by, '');

  const second = (svc.create('g', 'MOD', { ...base, startsAt: clock.now() + 60_000 }) as { row: { id: string } }).row;
  store.wipeGuild('g');
  assert.equal(store.events().get(second.id), null);
  assert.equal(store.posts().get('event', row.id), null);

  // Started events are cleared a couple of days later; scheduled ones stay.
  const third = (svc.create('h', 'MOD', { ...base, startsAt: clock.now() + 60_000 }) as { row: { id: string } }).row;
  const fourth = (svc.create('h', 'MOD', { ...base, startsAt: clock.now() + 86_400_000 }) as { row: { id: string } }).row;
  svc.join('h', third.id, 'B');
  svc.startNow('h', third.id);
  store.events().update(third.id, { updated_at: Date.now() - EVENT_KEEP_MS - 1000 });
  store.purgeOlderThan(90);
  assert.equal(store.events().get(third.id), null);
  assert.equal(store.userData('B').eventSignups.length, 0);
  assert.ok(store.events().get(fourth.id));
  done();
});

test('event games: every /menu game can be planned, with sensible join instructions', () => {
  assert.ok(suggestGames('', EVENT_GAME_CHOICES).length <= 25);
  assert.equal(suggestGames('', EVENT_GAME_CHOICES)[0]!.value, 'other');
  assert.deepEqual(suggestGames('logo', EVENT_GAME_CHOICES).map((c) => c.value), ['logo']);
  assert.equal(new Set(EVENT_GAME_CHOICES.map((c) => c.value)).size, EVENT_GAME_CHOICES.length);
  assert.match(howToJoin({ game: 'trivia', channel_id: 'c', voice_channel_id: '' }), /<#c> with `\/trivia start`/);
  assert.match(howToJoin({ game: 'chess', channel_id: 'c', voice_channel_id: 'v' }), /Join <#v>.*Chess/);
  assert.match(howToJoin({ game: 'other', channel_id: 'c', voice_channel_id: 'v' }), /Meet in <#v>/);
});
