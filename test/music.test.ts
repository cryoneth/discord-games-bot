import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { Client, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { commands } from '../src/commands/index.js';
import { MUSIC_MOD_ONLY, MUSIC_NOT_SET_UP, handleMusic, handleMusicButton, isMusicButton, musicCommand } from '../src/commands/music.js';
import { loadConfig } from '../src/config.js';
import {
  LeaveTimers,
  MAX_QUERY,
  QUEUE_PAGE,
  clampVolume,
  escapeTitle,
  formatDuration,
  idleReason,
  looksRelevant,
  loopLabel,
  nextLoop,
  parseQuery,
  queuePage,
  type QueueTrack,
} from '../src/music/logic.js';
import { MusicService, OFFLINE } from '../src/music/service.js';
import { setModRoles } from '../src/moderation.js';

const off = { spotify: false, appleMusic: false };

test('music: durations', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(185_000), '3:05');
  assert.equal(formatDuration(3_723_000), '1:02:03');
  assert.equal(formatDuration(5000, true), 'LIVE');
  assert.equal(formatDuration(Number.NaN), '0:00');
});

test('music: song names become YouTube searches, allowed links pass through', () => {
  // YouTube Music first (audio-only song uploads), plain YouTube if it finds nothing.
  assert.deepEqual(parseQuery('  never   gonna give  ', off), { ok: true, query: 'never gonna give', sources: ['ytmsearch', 'ytsearch'], kind: 'search' });
  const yt = parseQuery('https://www.youtube.com/watch?v=dQw4w9WgXcQ', off);
  assert.ok(yt.ok && yt.kind === 'url' && yt.sources.length === 0, 'links load as they are');
  assert.ok(parseQuery('https://youtu.be/dQw4w9WgXcQ', off).ok);
  assert.ok(parseQuery('https://music.youtube.com/watch?v=x', off).ok);
  assert.ok(parseQuery('https://soundcloud.com/a/b', off).ok);
  assert.ok(parseQuery('https://artist.bandcamp.com/track/x', off).ok);
});

test('music: YouTube Music results must match what was typed, or YouTube is used', () => {
  assert.ok(looksRelevant('don toliver vogue', 'VOGUE (feat. Tame Impala & FKA Twigs)', 'Don Toliver'));
  assert.ok(looksRelevant('drake gods plan', "God's Plan", 'Drake'), 'apostrophes ignored');
  assert.ok(looksRelevant('ok computer radiohead', 'Paranoid Android', 'Radiohead'), 'half the words is enough');
  assert.ok(looksRelevant('beyonce halo', 'Halo', 'Beyoncé'), 'accents ignored');
  assert.ok(looksRelevant('ok', 'Anything', 'Anyone'), 'nothing to compare: accept');
  assert.ok(!looksRelevant('mrbeast last to leave', 'Bazooka', 'Miami XO'), 'unrelated song: fall back');
});

test('music: refuses empty, too long, unknown hosts and links whose source is off', () => {
  assert.equal(parseQuery('   ', off).ok, false);
  assert.equal(parseQuery('x'.repeat(MAX_QUERY + 1), off).ok, false);
  assert.equal(parseQuery('https://example.com/song.mp3', off).ok, false, 'no arbitrary URLs');
  assert.equal(parseQuery('http://127.0.0.1:2333/v4/info', off).ok, false, 'no internal addresses');
  assert.equal(parseQuery('https://youtube.com.evil.example/watch', off).ok, false, 'lookalike host');
  assert.equal(parseQuery('https://open.spotify.com/track/abc', off).ok, false);
  assert.equal(parseQuery('https://open.spotify.com/track/abc', { spotify: true, appleMusic: false }).ok, true);
  assert.equal(parseQuery('https://music.apple.com/us/album/x/1', off).ok, false);
  assert.equal(parseQuery('https://music.apple.com/us/album/x/1', { spotify: false, appleMusic: true }).ok, true);
});

test('music: loop cycles, volume is clamped, titles cannot inject markdown or mentions', () => {
  assert.equal(nextLoop('off'), 'track');
  assert.equal(nextLoop('track'), 'queue');
  assert.equal(nextLoop('queue'), 'off');
  assert.match(loopLabel('track'), /song/);
  assert.equal(clampVolume(0), 1);
  assert.equal(clampVolume(999), 150);
  assert.equal(clampVolume(42.6), 43);
  assert.equal(escapeTitle('**bold** [x](https://a) <@123>'), '\\*\\*bold\\*\\* \\[x\\]\\(https://a\\) \\<\\@123\\>');
  assert.equal(escapeTitle('a'.repeat(100), 10), 'a'.repeat(9) + '…');
});

test('music: queue pages', () => {
  const t = (n: number): QueueTrack => ({ title: `Song ${n}`, author: 'A', duration: 60_000, isStream: false, requesterId: '42' });
  const upcoming = Array.from({ length: 23 }, (_, i) => t(i + 1));
  const p1 = queuePage(t(0), upcoming, 1, 'off');
  assert.equal(p1.pages, Math.ceil(23 / QUEUE_PAGE));
  assert.match(p1.text, /`1\.` Song 1 /);
  assert.match(p1.text, /<@42>/);
  assert.match(p1.text, /23 up next · 23:00 · page 1\/3/);
  const last = queuePage(t(0), upcoming, 99, 'queue');
  assert.equal(last.page, 3, 'clamped to the last page');
  assert.match(last.text, /`21\.` Song 21/);
  assert.match(queuePage(null, [], 1, 'off').text, /queue is empty/);
});

test('music: leaves when alone or idle, stays while playing to someone', () => {
  assert.equal(idleReason({ listeners: 0, playing: true, paused: false }), 'alone');
  assert.equal(idleReason({ listeners: 2, playing: false, paused: false }), 'idle');
  assert.equal(idleReason({ listeners: 2, playing: true, paused: true }), 'idle');
  assert.equal(idleReason({ listeners: 1, playing: true, paused: false }), null);
});

test('music: leave timer fires once after the wait, and resets when music plays again', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const fired: string[] = [];
    const timers = new LeaveTimers(1000, (g, why) => fired.push(`${g}:${why}`));
    timers.update('g1', 'idle');
    mock.timers.tick(600);
    timers.update('g1', 'alone'); // keeps the earlier start
    mock.timers.tick(500);
    assert.deepEqual(fired, ['g1:alone']);
    assert.equal(timers.has('g1'), false);

    timers.update('g2', 'idle');
    mock.timers.tick(900);
    timers.update('g2', null); // someone pressed play
    mock.timers.tick(5000);
    assert.deepEqual(fired, ['g1:alone']);

    timers.update('g3', 'alone');
    timers.clearAll();
    mock.timers.tick(5000);
    assert.deepEqual(fired, ['g1:alone']);
  } finally {
    mock.timers.reset();
  }
});

test('music: config is off without LAVALINK_PASSWORD and reads the rest when set', () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { DISCORD_CLIENT_ID: '123456789012345678', DISCORD_TOKEN: 't', DISCORD_CLIENT_SECRET: 's' });
    delete process.env.LAVALINK_PASSWORD;
    assert.equal(loadConfig().music, null);
    Object.assign(process.env, { LAVALINK_PASSWORD: 'pw', LAVALINK_HOST: 'lavalink', MUSIC_IDLE_MINUTES: '5', LAVASRC_SPOTIFY: 'true' });
    assert.deepEqual(loadConfig().music, { host: 'lavalink', port: 2333, password: 'pw', idleMs: 300_000, spotify: true, appleMusic: false });
    process.env.MUSIC_IDLE_MINUTES = '0';
    assert.throws(() => loadConfig(), /MUSIC_IDLE_MINUTES/);
  } finally {
    process.env = saved;
  }
});

test('music: /music is registered with every subcommand', () => {
  assert.ok(commands.includes(musicCommand));
  const json = musicCommand.toJSON();
  const subs = (json.options ?? []).map((o) => o.name).sort();
  assert.deepEqual(subs, ['loop', 'nowplaying', 'pause', 'play', 'queue', 'resume', 'shuffle', 'skip', 'stop', 'volume']);
  for (const o of json.options ?? []) assert.ok(o.description.length <= 100, `${o.name} description too long`);
});

/** Just enough of an interaction for the fail-soft paths. */
function fakeInteraction(extra: Record<string, unknown> = {}) {
  const replies: { content?: string; flags?: unknown }[] = [];
  return {
    replies,
    guild: { voiceStates: { cache: new Map() } },
    guildId: 'g',
    channelId: 'c',
    user: { id: 'u' },
    inGuild: () => true,
    memberPermissions: new PermissionsBitField(),
    member: { roles: [] as string[] },
    replied: false,
    deferred: false,
    options: { getSubcommand: () => 'play', getString: () => 'a song', getInteger: () => null },
    reply: async (r: { content?: string; flags?: unknown }) => {
      replies.push(r);
    },
    deferReply: async () => {
      throw new Error('should not defer when offline');
    },
    ...extra,
  };
}

test('music: fails soft when music is off or Lavalink is unreachable', async () => {
  const off1 = fakeInteraction();
  await handleMusic(off1 as never, null);
  assert.equal(off1.replies[0]?.content, MUSIC_NOT_SET_UP);

  // A service that never reached Lavalink: every command answers instead of throwing.
  const service = new MusicService(new Client({ intents: [] }), { host: '127.0.0.1', port: 1, password: 'x', idleMs: 60_000, spotify: false, appleMusic: false });
  assert.equal(service.available, false);
  const offline = fakeInteraction();
  await handleMusic(offline as never, service);
  assert.equal(offline.replies[0]?.content, OFFLINE);
  const caller = { guildId: 'g', userId: 'u', voiceChannelId: 'v', textChannelId: 'c' };
  for (const r of [await service.skip(caller), await service.stop(caller), await service.setVolume(caller, 50), service.queue('g', 1)]) {
    assert.deepEqual(r, { content: OFFLINE, ephemeral: true });
  }
  assert.equal((await service.play(caller, 'song', () => null)).content, OFFLINE);
  await service.dispose();

  assert.ok(isMusicButton('music:skip'));
  assert.ok(!isMusicButton('event:join'));
  const button = fakeInteraction({ customId: 'music:skip', memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild) });
  await handleMusicButton(button as never, service);
  assert.equal(button.replies[0]?.content, OFFLINE);
});

test('music: everyone can queue, only moderators can control playback', async () => {
  const calls: string[] = [];
  const done = (name: string) => async () => {
    calls.push(name);
    return { content: name, ephemeral: false };
  };
  const service = {
    available: true,
    play: done('play'),
    skip: done('skip'),
    stop: done('stop'),
    setPaused: done('setPaused'),
    setVolume: done('setVolume'),
    setLoop: done('setLoop'),
    shuffle: done('shuffle'),
    queue: () => ({ content: 'queue', ephemeral: true }),
    nowPlaying: () => ({ content: 'nowplaying', ephemeral: true }),
    button: async (_c: unknown, which: string) => {
      calls.push(`button:${which}`);
      return { card: null, reply: { content: which, ephemeral: false } };
    },
  } as unknown as MusicService;
  const run = async (sub: string, extra: Record<string, unknown> = {}) => {
    const i = fakeInteraction({
      options: { getSubcommand: () => sub, getString: () => 'off', getInteger: () => 50 },
      deferReply: async () => {},
      ...extra,
    });
    await handleMusic(i as never, service);
    return i.replies[0]?.content;
  };
  const press = async (which: string, extra: Record<string, unknown> = {}) => {
    const i = fakeInteraction({ customId: `music:${which}`, ...extra });
    await handleMusicButton(i as never, service);
    return i.replies[0]?.content;
  };
  const controls = ['skip', 'stop', 'pause', 'resume', 'volume', 'loop', 'shuffle'];
  const buttons = ['toggle', 'skip', 'stop', 'loop'];

  for (const sub of controls) assert.equal(await run(sub), MUSIC_MOD_ONLY, sub);
  for (const b of buttons) assert.equal(await press(b), MUSIC_MOD_ONLY, b);
  assert.deepEqual(calls, [], 'nothing reached the player');

  for (const sub of ['play', 'queue', 'nowplaying']) assert.equal(await run(sub), sub);

  const manager = { memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild) };
  for (const sub of controls) assert.notEqual(await run(sub, manager), MUSIC_MOD_ONLY, sub);
  for (const b of buttons) assert.notEqual(await press(b, manager), MUSIC_MOD_ONLY, b);
  assert.equal(calls.length, 1 + controls.length + buttons.length);

  setModRoles(['mod']);
  try {
    assert.equal(await run('skip', { member: { roles: ['mod'] } }), 'skip', 'mod roles count too');
  } finally {
    setModRoles([]);
  }
});
