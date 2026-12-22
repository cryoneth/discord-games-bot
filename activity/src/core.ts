/**
 * Shared client building blocks for every game screen.
 * DOM is only ever built with textContent, never innerHTML with user data.
 */

// ── Contracts between the hub and game screens ─────────────────────────────

export interface Ctx {
  me: () => string;
  /** Sends a message to the current game. */
  send: (m: { t: string } & Record<string, unknown>) => void;
  /** Server time in ms, corrected for clock skew. */
  now: () => number;
  setClock: (serverNow: number) => void;
  /** Show or hide the hub's "All games" back button in the top bar (shown between games by default). */
  showBack: (visible: boolean) => void;
  /** Tell the hub whether a game is in progress (shows the host's "End game" button). */
  setPlaying: (playing: boolean) => void;
}

export interface View {
  mount(root: HTMLElement): void;
  unmount(): void;
  onMessage(m: { t: string } & Record<string, any>): void;
}

import { icon, rich } from './icons';
import { countdownTick, play } from './sfx';

// ── DOM helpers ────────────────────────────────────────────────────────────

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const node: HTMLElementTagNameMap[K] = Object.assign(document.createElement(tag), props);
  node.append(...(children.filter((c) => c !== null && c !== undefined && c !== false) as (Node | string)[]));
  return node;
}

export function button(text: string, onClick: () => void, className = ''): HTMLButtonElement {
  const b = el('button', { type: 'button', className }, ...rich(text));
  b.onclick = onClick;
  return b;
}

export function card(...children: (Node | null | false)[]) {
  return el('div', { className: 'card' }, ...children);
}

export function waiting(text: string) {
  return el('div', { className: 'waiting' }, el('span', { className: 'dots' }, el('i'), el('i'), el('i')), text);
}

/** Initial-letter avatar with a stable per-name colour. */
export function avatar(name: string, size = '') {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) % 360;
  const a = el('span', { className: `avatar ${size}`, textContent: [...name.trim()][0]?.toUpperCase() ?? '?' });
  a.style.setProperty('--hue', String(h));
  return a;
}

/** Segmented control. */
export function chips<T extends number | string>(options: readonly T[], current: T, label: (v: T) => string, enabled: boolean, pick: (v: T) => void) {
  return el(
    'div',
    { className: 'chips' },
    ...options.map((v) => {
      const b = el('button', { type: 'button', className: `chip${v === current ? ' active' : ''}` }, ...rich(label(v)));
      b.disabled = !enabled && v !== current;
      if (enabled) b.onclick = () => pick(v);
      return b;
    }),
  );
}

export function settingRow(label: string, control: Node) {
  return el('div', { className: 'row' }, el('span', { className: 'label', textContent: label }), control);
}

export interface Ranked {
  id: string;
  name: string;
  score: number;
}

export function podium(ranking: Ranked[], me: string, unit = 'pts') {
  const top = ranking.slice(0, 3);
  const order = [1, 0, 2].filter((i) => top[i]);
  const fmt = (n: number) => (unit === '$' ? `$${Math.round(n).toLocaleString('en-US')}` : `${n} ${unit}`);
  const wrap = el(
    'div',
    { className: 'podium-wrap' },
    el(
      'div',
      { className: 'podium' },
      ...order.map((i) => {
        const p = top[i]!;
        return el(
          'div',
          { className: `step place-${i + 1}${p.id === me ? ' me' : ''}` },
          i === 0 && el('span', { className: 'winner-crown' }, icon('crown')),
          avatar(p.name, i === 0 ? 'xl' : 'lg'),
          el('div', { className: 'step-name', textContent: p.name, title: p.name }),
          el('div', { className: 'step-score', textContent: fmt(p.score) }),
          el('div', { className: 'block', textContent: String(i + 1) }),
        );
      }),
    ),
  );
  const rest = ranking.slice(3);
  if (rest.length) {
    wrap.append(
      el(
        'ol',
        { className: 'rest', start: 4 },
        ...rest.map((p) => el('li', { className: p.id === me ? 'me' : '' }, el('span', { textContent: p.name }), el('span', { className: 'score', textContent: fmt(p.score) }))),
      ),
    );
  }
  return wrap;
}

export function secondsLeft(ctx: Ctx, endsAt: number | null): number {
  return endsAt ? Math.max(0, Math.ceil((endsAt - ctx.now()) / 1000)) : 0;
}

// ── Player list ────────────────────────────────────────────────────────────

export interface PlayerRow {
  id: string;
  name: string;
  connected: boolean;
  host: boolean;
  score?: string;
  status?: string;
  /** Extra classes: 'guessed' (green), 'drawing' (amber), 'team-0'/'team-1'. */
  cls?: string;
}

/** Extra control at the end of a player's row (the moderator's Remove button), set by the hub. */
let playerAction: ((row: PlayerRow) => Node | null) | null = null;
export const setPlayerAction = (fn: typeof playerAction) => void (playerAction = fn);

export function renderPlayers(list: HTMLElement, rows: PlayerRow[], me: string, ranked: boolean) {
  list.replaceChildren(
    ...rows.map((p, i) => {
      const cls = [p.cls, !p.connected && 'offline', p.id === me && 'me'].filter(Boolean).join(' ');
      const status = !p.connected ? 'away' : p.status || (p.id === me ? 'you' : '');
      return el(
        'li',
        { className: cls },
        el('span', { className: 'rank', textContent: ranked ? String(i + 1) : '' }),
        avatar(p.name),
        el(
          'span',
          { className: 'who' },
          el('span', { className: 'name', textContent: p.name, title: p.name }, p.host && el('span', { className: 'crown', title: 'Host' }, icon('crown'))),
          status && el('span', { className: 'status' }, ...rich(status)),
        ),
        p.score !== undefined && el('span', { className: 'score', textContent: p.score }),
        playerAction?.(p),
      );
    }),
  );
}

// ── Chat panel ─────────────────────────────────────────────────────────────

export class Chat {
  readonly root: HTMLElement;
  readonly input: HTMLInputElement;
  private readonly log: HTMLUListElement;

  constructor(title: string, onSend: (text: string) => void, maxLength = 120) {
    this.log = el('ul', { className: 'chatlog' });
    this.input = el('input', { className: 'field', maxLength, placeholder: 'Say something…', autocomplete: 'off' });
    this.input.setAttribute('enterkeyhint', 'send');
    const form = el('form', { className: 'chat-form', autocomplete: 'off' }, this.input);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.input.value.trim();
      if (!text) return;
      onSend(text.slice(0, maxLength));
      this.input.value = '';
    });
    this.root = el('aside', { className: 'panel chat' }, el('h2', { textContent: title }), this.log, form);
  }

  add(kind: string, text: string, name?: string) {
    if (kind === 'correct') play('coin');
    const li = el('li', { className: kind });
    if (name) li.append(el('span', { className: 'who', textContent: name + ':' }));
    // Server lines may carry emoji; players' own words are shown as typed.
    li.append(...(name ? [text] : rich(text)));
    this.log.append(li);
    while (this.log.children.length > 150) this.log.firstChild?.remove();
    this.log.scrollTop = this.log.scrollHeight;
  }

  setInput(placeholder: string, enabled = true) {
    this.input.placeholder = placeholder;
    this.input.disabled = !enabled;
  }
}

// ── Standard table layout: top bar, players, stage, optional chat ─────────

export interface Shell {
  status: HTMLElement;
  center: HTMLElement;
  timer: HTMLElement;
  players: HTMLOListElement;
  playersTitle: HTMLElement;
  stage: HTMLElement;
  /** Only games where typing is part of play (guessing) get a chat panel. */
  chat: Chat | null;
}

export function shell(root: HTMLElement, className = '', chatOpts?: { title: string; onSend: (text: string) => void }): Shell {
  const status = el('div', { className: 'pill' });
  const center = el('div', { className: 'hint' });
  const timer = el('div', { className: 'pill timer' });
  const players = el('ol', { className: 'plist' });
  const playersTitle = el('h2', { textContent: 'Players' });
  const stage = el('section', { className: 'stage table-stage' });
  const chat = chatOpts ? new Chat(chatOpts.title, chatOpts.onSend) : null;
  root.replaceChildren(
    el(
      'div',
      { className: `app ${className}` },
      el('header', { className: 'topbar' }, topLeft(status), center, timer),
      el('main', { className: `layout${chat ? '' : ' no-chat'}` }, el('aside', { className: 'panel players' }, playersTitle, players), stage, chat?.root),
    ),
  );
  return { status, center, timer, players, playersTitle, stage, chat };
}

// ── Toasts ─────────────────────────────────────────────────────────────────

let toastStack: HTMLElement | null = null;

/** Brief message over everything; several stack instead of overlapping. */
export function toast(text: string, ms = 4000) {
  if (!toastStack?.isConnected) {
    toastStack = el('div', { className: 'toasts' });
    document.body.append(toastStack);
  }
  const t = el('div', { className: 'toast', role: 'status' }, ...rich(text));
  toastStack.append(t);
  while (toastStack.children.length > 3) toastStack.firstChild?.remove();
  setTimeout(() => t.remove(), ms);
}

/**
 * Server chat lines for games without a chat panel: announcements and private
 * notes (errors, "slow down") show as toasts; join/leave noise and other
 * players' messages are dropped.
 */
export function chatToast(m: Record<string, any>) {
  if (typeof m.text !== 'string' || m.name || (m.kind !== 'private' && m.kind !== 'system' && m.kind !== 'correct')) return;
  if (m.kind !== 'private' && / (joined|left)\.$/.test(m.text)) return;
  if (m.kind === 'correct') play('coin');
  toast(m.text, m.kind === 'private' ? 4000 : 3000);
}

// ── Re-rendering without jumping ───────────────────────────────────────────

/**
 * Replace a container's children while keeping the scroll position of the
 * container and of any scroll areas inside it. Every settings tap re-renders
 * the lobby; without this, phones jump back to the top each time.
 * Positions are only restored onto the same screen (same class and heading),
 * so moving to a different screen still starts at the top.
 */
export function swapKeepScroll(parent: HTMLElement, ...children: (Node | string)[]) {
  const key = (n: Element) => `${n.className}|${n.querySelector('h1, h2')?.textContent ?? ''}`;
  const saved = new Map<string, number>();
  if (parent.scrollTop) saved.set('', parent.scrollTop);
  for (const n of parent.querySelectorAll<HTMLElement>('*')) if (n.scrollTop) saved.set(key(n), n.scrollTop);
  const sameScreen = parent.firstElementChild ? key(parent.firstElementChild) : null;
  parent.replaceChildren(...children);
  const first = parent.firstElementChild as HTMLElement | null;
  if (!first || key(first) !== sameScreen) return;
  // Same screen redrawn (e.g. a setting changed): don't replay the cards' pop-in animation.
  for (const n of [first, ...first.querySelectorAll<HTMLElement>('.card')]) n.style.animation = 'none';
  if (!saved.size) return;
  if (saved.has('')) parent.scrollTop = saved.get('')!;
  for (const n of parent.querySelectorAll<HTMLElement>('*')) {
    const top = saved.get(key(n));
    if (top) n.scrollTop = top;
  }
}

/** Left cell of a top bar: the status pill plus a slot the hub fills with the host's End game button. */
export function topLeft(status: HTMLElement) {
  return el('div', { className: 'top-left' }, status, el('span', { className: 'end-slot' }));
}

export function setTimer(t: HTMLElement, seconds: number | null, lowAt = 5) {
  countdownTick(t, seconds, Math.min(lowAt, 5));
  if (seconds === null) {
    t.textContent = '';
    t.classList.remove('low');
    return;
  }
  t.replaceChildren(icon('clock', 'inline'), ` ${seconds}s`);
  t.classList.toggle('low', seconds <= lowAt);
}

/** Start button for the host, or a waiting line for everyone else. */
export function startFooter(opts: { isHost: boolean; connected: number; min: number; hostName?: string; label: string; onStart: () => void; ready?: string | null }) {
  if (opts.connected < opts.min) {
    const missing = opts.min - opts.connected;
    return waiting(`Waiting for ${missing} more player${missing === 1 ? '' : 's'}…`);
  }
  if (opts.ready) return waiting(opts.ready);
  if (!opts.isHost) return waiting(`Waiting for ${opts.hostName ?? 'the host'} to start…`);
  const b = button(opts.label, opts.onStart, 'primary');
  return b;
}

/** A centered card inside the stage. */
export function stageCard(stage: HTMLElement, ...children: (Node | null | false)[]) {
  const c = card(...children);
  swapKeepScroll(stage, el('div', { className: 'stage-center' }, c));
  return c;
}

export function money(n: number, decimals = 0): string {
  const sign = n < 0 ? '−' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}
