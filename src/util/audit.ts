/**
 * Audit log: one structured record for every action the bot takes with a
 * user, across all servers. Off unless configured. Sinks (any combination):
 *
 * - file:   daily JSON Lines files in DATA_DIR/audit, deleted after AUDIT_RETENTION_DAYS
 * - http:   batched POSTs of a JSON array to AUDIT_WEBHOOK_URL (Axiom, Better Stack,
 *           Logtail, a Loki/Vector/Fluent Bit HTTP input, or your own server)
 * - stdout: one `AUDIT {json}` line per event, for `docker compose logs` or a log shipper
 *
 * Like `log`, it never receives message content, tokens or IP addresses.
 * Usernames are only included with AUDIT_INCLUDE_NAMES=true.
 */
import { createHmac } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './log.js';

export interface AuditFields {
  guildId?: string | null;
  channelId?: string | null;
  userId?: string | null;
  [key: string]: unknown;
}

export interface AuditEvent extends AuditFields {
  /** ISO time. */
  ts: string;
  /** Dotted kind, e.g. `command`, `button`, `chess.tourney.join`, `game.result`. */
  type: string;
  /** Which bot instance sent it (AUDIT_SOURCE, default the host name). */
  source: string;
}

export interface AuditConfig {
  /** Directory for daily JSONL files, or null for none. */
  dir: string | null;
  retentionDays: number;
  url: string | null;
  /** Sent as `Authorization: Bearer <token>`. */
  token: string | null;
  /** Signs each body: `X-Audit-Signature: sha256=<hex hmac>`. */
  secret: string | null;
  stdout: boolean;
  includeNames: boolean;
  source: string;
  /** For tests. */
  fetch?: typeof fetch;
  now?: () => number;
}

const BATCH_MS = 2000;
const BATCH_MAX = 200;
const QUEUE_MAX = 20_000;
const STRING_MAX = 200;

export class AuditLog {
  private queue: AuditEvent[] = [];
  private sending = false;
  private failures = 0;
  private dropped = 0;
  private retryAt = 0;
  private readonly timer: NodeJS.Timeout | null = null;
  private readonly sweeper: NodeJS.Timeout | null = null;
  private readonly now: () => number;

  constructor(readonly cfg: AuditConfig) {
    this.now = cfg.now ?? Date.now;
    if (cfg.dir) {
      mkdirSync(cfg.dir, { recursive: true });
      this.sweep();
      this.sweeper = setInterval(() => this.sweep(), 6 * 3_600_000);
      this.sweeper.unref();
    }
    if (cfg.url) {
      this.timer = setInterval(() => void this.flush(), BATCH_MS);
      this.timer.unref();
    }
  }

  get enabled(): boolean {
    return Boolean(this.cfg.dir || this.cfg.url || this.cfg.stdout);
  }

  get includeNames(): boolean {
    return this.cfg.includeNames;
  }

  record(type: string, fields: AuditFields = {}): void {
    if (!this.enabled) return;
    const ev: AuditEvent = { ts: new Date(this.now()).toISOString(), type, source: this.cfg.source, ...clean(fields) };
    const line = JSON.stringify(ev);
    if (this.cfg.stdout) console.log(`AUDIT ${line}`);
    if (this.cfg.dir) {
      try {
        appendFileSync(join(this.cfg.dir, `audit-${ev.ts.slice(0, 10)}.jsonl`), line + '\n');
      } catch (err) {
        log.warn('Could not write the audit log', err);
      }
    }
    if (this.cfg.url) {
      this.queue.push(ev);
      if (this.queue.length > QUEUE_MAX) {
        // The collector has been down a long time: keep the newest events.
        this.dropped += this.queue.length - QUEUE_MAX;
        this.queue.splice(0, this.queue.length - QUEUE_MAX);
      }
      if (this.queue.length >= BATCH_MAX) void this.flush();
    }
  }

  /** Sends what's queued. Failures back off up to a minute and keep the events. */
  async flush(): Promise<void> {
    if (!this.cfg.url || this.sending || !this.queue.length || this.now() < this.retryAt) return;
    this.sending = true;
    const batch = this.queue.slice(0, BATCH_MAX);
    if (this.dropped) {
      batch.push({ ts: new Date(this.now()).toISOString(), type: 'audit.dropped', source: this.cfg.source, count: this.dropped });
    }
    const body = JSON.stringify(batch);
    const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'discord-games-bot-audit' };
    if (this.cfg.token) headers.authorization = `Bearer ${this.cfg.token}`;
    if (this.cfg.secret) headers['x-audit-signature'] = `sha256=${createHmac('sha256', this.cfg.secret).update(body).digest('hex')}`;
    try {
      const res = await (this.cfg.fetch ?? fetch)(this.cfg.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.queue.splice(0, Math.min(BATCH_MAX, this.queue.length));
      this.dropped = 0;
      if (this.failures) log.info(`Audit webhook is back after ${this.failures} failed attempts`);
      this.failures = 0;
      this.retryAt = 0;
    } catch (err) {
      this.failures++;
      this.retryAt = this.now() + Math.min(60_000, 2000 * 2 ** Math.min(5, this.failures));
      if (this.failures === 1 || this.failures % 30 === 0) log.warn(`Audit webhook failed (${this.queue.length} events queued)`, err);
    } finally {
      this.sending = false;
    }
    if (this.queue.length >= BATCH_MAX && this.failures === 0) void this.flush();
  }

  /** Tries to send everything left, for shutdown. */
  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.sweeper) clearInterval(this.sweeper);
    for (let i = 0; i < 5 && this.queue.length && this.cfg.url; i++) {
      this.retryAt = 0;
      await this.flush();
      if (this.failures) break;
    }
  }

  private sweep(): void {
    if (!this.cfg.dir) return;
    const cutoff = new Date(this.now() - this.cfg.retentionDays * 86_400_000).toISOString().slice(0, 10);
    try {
      for (const f of readdirSync(this.cfg.dir)) {
        const day = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f)?.[1];
        if (day && day < cutoff) rmSync(join(this.cfg.dir, f), { force: true });
      }
    } catch (err) {
      log.warn('Audit log cleanup failed', err);
    }
  }
}

/** Drops undefined, trims long strings and keeps nesting shallow, so one event stays small. */
function clean(fields: AuditFields, depth = 0): AuditFields {
  const out: AuditFields = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    out[k] = cleanValue(v, depth);
  }
  return out;
}

function cleanValue(v: unknown, depth: number): unknown {
  if (typeof v === 'string') return v.length > STRING_MAX ? `${v.slice(0, STRING_MAX)}…` : v;
  if (typeof v === 'bigint') return v.toString();
  if (v === null || typeof v !== 'object') return v;
  if (depth >= 3) return '[…]';
  if (Array.isArray(v)) return v.slice(0, 60).map((x) => cleanValue(x, depth + 1));
  return clean(v as AuditFields, depth + 1);
}

export function auditConfigFromEnv(dataDir: string, env = process.env): AuditConfig {
  const url = env.AUDIT_WEBHOOK_URL?.trim() || null;
  if (url) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error('AUDIT_WEBHOOK_URL is not a valid URL');
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('AUDIT_WEBHOOK_URL must use https:// (http:// only for localhost)');
  }
  const days = Number(env.AUDIT_RETENTION_DAYS || 30);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('AUDIT_RETENTION_DAYS must be an integer between 1 and 3650');
  return {
    dir: env.AUDIT_FILE === 'true' ? join(dataDir, 'audit') : null,
    retentionDays: days,
    url,
    token: env.AUDIT_WEBHOOK_TOKEN?.trim() || null,
    secret: env.AUDIT_WEBHOOK_SECRET?.trim() || null,
    stdout: env.AUDIT_STDOUT === 'true',
    includeNames: env.AUDIT_INCLUDE_NAMES === 'true',
    source: env.AUDIT_SOURCE?.trim() || env.HOSTNAME || 'bot',
  };
}

let current = new AuditLog({ dir: null, retentionDays: 30, url: null, token: null, secret: null, stdout: false, includeNames: false, source: 'bot' });

/** Installs the process-wide audit log (index.ts does this at startup). */
export function setAuditLog(a: AuditLog): void {
  current = a;
}

export function auditLog(): AuditLog {
  return current;
}

/** Records one audit event. A no-op until an audit log is configured. */
export function audit(type: string, fields?: AuditFields): void {
  try {
    current.record(type, fields);
  } catch (err) {
    log.warn('Audit record failed', err);
  }
}
