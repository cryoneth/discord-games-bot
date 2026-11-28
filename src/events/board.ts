import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  type ButtonInteraction,
  type Client,
  type EmbedBuilder,
} from 'discord.js';
import type { PostRepo } from '../store.js';
import { log } from '../util/log.js';

/** Something members can sign up for ahead of time: an event or a chess tournament. */
export interface SignupItem {
  scope: string;
  channelId: string;
  title: string;
  startsAt: number;
  /** Accepting sign-ups: the buttons are shown. */
  open: boolean;
  /** Who signed up, in order. */
  ids: string[];
  /** 0: no limit. */
  max: number;
}

export interface SignupSource {
  /** Short key used in button IDs and storage, e.g. `event` or `chess`. */
  readonly kind: string;
  item(id: string): SignupItem | null;
  /** The announcement embed. */
  render(id: string): EmbedBuilder | null;
  join(scope: string, id: string, userId: string): string | null;
  leave(scope: string, id: string, userId: string): string | null;
  /** Not yet started, on every server (for reminders). */
  upcoming(): { id: string; startsAt: number }[];
}

/** How the board talks to Discord (swapped out in tests). */
export interface Poster {
  /** Returns the new message's ID, or null if it couldn't be posted. */
  send(channelId: string, payload: Payload): Promise<string | null>;
  edit(channelId: string, messageId: string, payload: Payload): Promise<void>;
}

export interface Payload {
  content?: string;
  embeds?: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder>[];
  /** Users this message may ping (nothing else ever pings). */
  pings?: string[];
}

export function discordPoster(discord: Client): Poster {
  const channel = async (id: string) => {
    const ch = await discord.channels.fetch(id).catch(() => null);
    return ch && ch.isSendable() ? ch : null;
  };
  const toDiscord = (p: Payload) => ({
    content: p.content ?? '',
    embeds: p.embeds ?? [],
    components: p.components ?? [],
    allowedMentions: { parse: [], users: p.pings ?? [] },
  });
  return {
    async send(channelId, payload) {
      const ch = await channel(channelId);
      if (!ch) return null;
      const msg = await ch.send(toDiscord(payload));
      return msg.id;
    },
    async edit(channelId, messageId, payload) {
      const ch = await channel(channelId);
      if (!ch) return;
      const { allowedMentions: _a, ...rest } = toDiscord(payload);
      await ch.messages.edit(messageId, rest);
    },
  };
}

/** Reminder this long before the start. */
export const REMIND_MS = 15 * 60_000;
/** Mentions per message: Discord accepts up to 100, and this keeps messages well under 2000 characters. */
const PINGS_PER_MESSAGE = 60;
const REFRESH_MS = 2000;

export const SIGNUP_PREFIX = 'signup:';

/**
 * Announcements with Register / Leave / Who's in buttons for anything members
 * can sign up for ahead of time. Keeps the count on the message current,
 * reminds everyone who signed up shortly before the start, and pings them when
 * it starts. Buttons work across restarts (they're handled globally, not by a
 * collector).
 */
export class SignupBoard {
  private readonly sources = new Map<string, SignupSource>();
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private readonly ticker: NodeJS.Timeout | null = null;
  private readonly now: () => number;

  constructor(
    private readonly poster: Poster,
    private readonly posts: PostRepo,
    opts: { now?: () => number; timers?: boolean } = {},
  ) {
    this.now = opts.now ?? Date.now;
    if (opts.timers !== false) {
      this.ticker = setInterval(() => void this.tick().catch((err) => log.warn('Sign-up reminders failed', err)), 30_000);
      this.ticker.unref();
    }
  }

  register(source: SignupSource): void {
    this.sources.set(source.kind, source);
  }

  /** Posts the announcement with sign-up buttons. Returns whether it was posted. */
  async announce(kind: string, id: string): Promise<boolean> {
    const src = this.sources.get(kind);
    const item = src?.item(id);
    const embed = src?.render(id);
    if (!src || !item || !embed || !item.channelId) return false;
    const messageId = await this.poster.send(item.channelId, { embeds: [embed], components: this.buttons(kind, id, item) }).catch((err) => {
      log.warn('Could not post a sign-up announcement', err);
      return null;
    });
    this.posts.save({ kind, ref_id: id, channel_id: item.channelId, message_id: messageId ?? '', posted_at: this.now(), reminded: 0 });
    return Boolean(messageId);
  }

  /** Updates the announcement (count, details, buttons) shortly, batching quick changes. */
  refresh(kind: string, id: string): void {
    const key = `${kind}:${id}`;
    if (this.pending.has(key)) return;
    const t = setTimeout(() => {
      this.pending.delete(key);
      void this.refreshNow(kind, id);
    }, REFRESH_MS);
    t.unref();
    this.pending.set(key, t);
  }

  async refreshNow(kind: string, id: string): Promise<void> {
    const src = this.sources.get(kind);
    const post = this.posts.get(kind, id);
    const item = src?.item(id);
    const embed = src?.render(id);
    if (!src || !post?.message_id || !item || !embed) return;
    await this.poster
      .edit(post.channel_id, post.message_id, { embeds: [embed], components: item.open ? this.buttons(kind, id, item) : [] })
      .catch((err) => log.warn('Could not update a sign-up announcement', err));
  }

  /** It's over or gone: shows a final version of the announcement without buttons. */
  async close(kind: string, id: string, embed: EmbedBuilder): Promise<void> {
    const key = `${kind}:${id}`;
    clearTimeout(this.pending.get(key));
    this.pending.delete(key);
    const post = this.posts.get(kind, id);
    this.posts.remove(kind, id);
    if (!post?.message_id) return;
    await this.poster.edit(post.channel_id, post.message_id, { embeds: [embed], components: [] }).catch((err) => log.warn('Could not close a sign-up announcement', err));
  }

  /** Posts a message that pings everyone in `ids` (split over several messages if needed). */
  async ping(channelId: string, text: string, ids: readonly string[]): Promise<void> {
    if (!channelId) return;
    const unique = [...new Set(ids)];
    const chunks: string[][] = [];
    for (let i = 0; i < unique.length; i += PINGS_PER_MESSAGE) chunks.push(unique.slice(i, i + PINGS_PER_MESSAGE));
    if (!chunks.length) chunks.push([]);
    for (const [i, chunk] of chunks.entries()) {
      const mentions = chunk.map((u) => `<@${u}>`).join(' ');
      const content = i === 0 ? (mentions ? `${text}\n${mentions}` : text) : mentions;
      await this.poster.send(channelId, { content, pings: chunk }).catch((err) => log.warn('Could not ping signed-up players', err));
    }
  }

  /** Reminds signed-up players shortly before the start (once, and only if it was announced well before). */
  async tick(): Promise<void> {
    const now = this.now();
    for (const src of this.sources.values()) {
      for (const { id, startsAt } of src.upcoming()) {
        if (startsAt - now > REMIND_MS || startsAt - now < 60_000) continue;
        const post = this.posts.get(src.kind, id);
        if (!post || post.reminded) continue;
        this.posts.markReminded(src.kind, id);
        if (startsAt - post.posted_at < REMIND_MS + 5 * 60_000) continue; // just announced; no need
        const item = src.item(id);
        if (!item?.ids.length) continue;
        const link = post.message_id ? ` ([details](https://discord.com/channels/${item.scope}/${post.channel_id}/${post.message_id}))` : '';
        await this.ping(item.channelId, `⏰ **${escapeMd(item.title)}** starts <t:${Math.floor(startsAt / 1000)}:R>. You signed up for it${link}.`, item.ids);
      }
    }
  }

  /** Handles a Register / Leave / Who's in button. Returns false if the button isn't ours. */
  async handleButton(interaction: ButtonInteraction): Promise<boolean> {
    if (!interaction.customId.startsWith(SIGNUP_PREFIX)) return false;
    const [, kind, id, action] = interaction.customId.split(':');
    const src = this.sources.get(kind ?? '');
    const item = src && id ? src.item(id) : null;
    const reply = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    if (!src || !id || !item || item.scope !== interaction.guildId) {
      await reply('This is no longer open for sign-ups.');
      return true;
    }
    const me = interaction.user.id;
    if (action === 'who') {
      const ids = item.ids;
      const shown = ids.slice(0, 80).map((u) => `<@${u}>`).join(' ');
      await reply(
        ids.length
          ? `**${ids.length}${item.max ? `/${item.max}` : ''} signed up for ${escapeMd(item.title)}**\n${shown}${ids.length > 80 ? ` and ${ids.length - 80} more` : ''}`
          : `Nobody has signed up for **${escapeMd(item.title)}** yet.`,
      );
      return true;
    }
    const err = action === 'in' ? src.join(item.scope, id, me) : action === 'out' ? src.leave(item.scope, id, me) : 'Unknown button.';
    if (err) {
      await reply(err);
      return true;
    }
    this.refresh(kind!, id);
    const when = item.startsAt > this.now() ? ` It starts <t:${Math.floor(item.startsAt / 1000)}:R>, and I'll ping you here when it does.` : '';
    await reply(action === 'in' ? `✅ You're signed up for **${escapeMd(item.title)}**.${when}` : `You've left **${escapeMd(item.title)}**.`);
    return true;
  }

  dispose(): void {
    if (this.ticker) clearInterval(this.ticker);
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
  }

  private buttons(kind: string, id: string, item: SignupItem): ActionRowBuilder<ButtonBuilder>[] {
    const count = `${item.ids.length}${item.max ? `/${item.max}` : ''}`;
    return [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`${SIGNUP_PREFIX}${kind}:${id}:in`).setLabel('Register').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`${SIGNUP_PREFIX}${kind}:${id}:out`).setLabel('Leave').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`${SIGNUP_PREFIX}${kind}:${id}:who`).setLabel(`Who's in (${count})`).setStyle(ButtonStyle.Secondary),
      ),
    ];
  }
}

export const escapeMd = (s: string) => s.replace(/([\\*_`~|>#[\]()-])/g, '\\$1');
