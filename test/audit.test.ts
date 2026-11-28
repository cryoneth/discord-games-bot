import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditLog, auditConfigFromEnv, setAuditLog, type AuditConfig } from '../src/util/audit.js';
import { ScoreStore } from '../src/store.js';

const base: AuditConfig = { dir: null, retentionDays: 30, url: null, token: null, secret: null, stdout: false, includeNames: false, source: 'test' };

test('audit: writes daily JSONL files and deletes old ones', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-'));
  writeFileSync(join(dir, 'audit-2020-01-01.jsonl'), '{}\n');
  writeFileSync(join(dir, 'keep-me.txt'), 'x');
  const t = Date.UTC(2026, 10, 28, 12);
  const a = new AuditLog({ ...base, dir, now: () => t });
  a.record('command', { guildId: 'g', userId: 'u', command: 'trivia', options: { topic: 'x'.repeat(500) }, nothing: undefined });
  a.record('button', { guildId: 'g', userId: 'u', customId: 'join' });
  void a.close();
  assert.deepEqual(readdirSync(dir).sort(), ['audit-2026-11-28.jsonl', 'keep-me.txt'], 'expired day removed, other files kept');
  const lines = readFileSync(join(dir, 'audit-2026-11-28.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].type, 'command');
  assert.equal(lines[0].ts, '2026-11-28T12:00:00.000Z');
  assert.equal(lines[0].source, 'test');
  assert.equal(lines[0].options.topic.length, 201, 'long strings trimmed');
  assert.ok(!('nothing' in lines[0]));
  rmSync(dir, { recursive: true, force: true });
});

test('audit: batches to a webhook with a bearer token and signature, retries on failure', async () => {
  let t = 0;
  const calls: { headers: Record<string, string>; body: string }[] = [];
  let fail = true;
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    calls.push({ headers: init.headers as Record<string, string>, body: init.body as string });
    return new Response(null, { status: fail ? 503 : 204 });
  }) as unknown as typeof fetch;
  const a = new AuditLog({ ...base, url: 'https://logs.example/ingest', token: 'tok', secret: 's3cret', fetch: fakeFetch, now: () => t });
  a.record('guild.join', { guildId: 'g1' });
  a.record('command', { guildId: 'g1', userId: 'u1' });
  await a.flush();
  assert.equal(calls.length, 1);
  await a.flush();
  assert.equal(calls.length, 1, 'backs off after a failure');
  fail = false;
  t += 60_000;
  await a.flush();
  assert.equal(calls.length, 2, 'retried');
  const { headers, body } = calls[1]!;
  const events = JSON.parse(body);
  assert.deepEqual(events.map((e: { type: string }) => e.type), ['guild.join', 'command'], 'nothing lost while the collector was down');
  assert.equal(headers.authorization, 'Bearer tok');
  assert.equal(headers['x-audit-signature'], `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`);
  await a.flush();
  assert.equal(calls.length, 2, 'queue empty');
  await a.close();
});

test('audit: config from env', () => {
  assert.equal(auditConfigFromEnv('/data', {}).dir, null);
  assert.equal(auditConfigFromEnv('/data', { AUDIT_FILE: 'true' }).dir, join('/data', 'audit'));
  assert.throws(() => auditConfigFromEnv('/data', { AUDIT_WEBHOOK_URL: 'http://logs.example' }), /https/);
  assert.equal(auditConfigFromEnv('/data', { AUDIT_WEBHOOK_URL: 'http://localhost:8080/x' }).url, 'http://localhost:8080/x');
  assert.throws(() => auditConfigFromEnv('/data', { AUDIT_RETENTION_DAYS: '0' }), /RETENTION/);
});

test('audit: game results are logged, without opted-out players', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-store-'));
  const logged: { type: string; results?: { userId: string }[] }[] = [];
  const a = new AuditLog({ ...base, stdout: true });
  a.record = (type, fields) => void logged.push({ type, ...(fields as object) });
  setAuditLog(a);
  const store = new ScoreStore(dir);
  store.setOptOut('hidden', true);
  store.record('g', 'trivia', [
    { userId: 'a', points: 10, won: true },
    { userId: 'b', points: 5, won: false },
    { userId: 'hidden', points: 1, won: false },
  ]);
  setAuditLog(new AuditLog(base));
  const ev = logged.find((e) => e.type === 'game.result')!;
  assert.deepEqual(ev.results!.map((r) => r.userId), ['a', 'b']);
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
