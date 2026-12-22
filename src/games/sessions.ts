import { MessageFlags, type ButtonInteraction } from 'discord.js';

/**
 * Lets a running chat game be stopped, skipped ahead or cleared of a player from outside
 * (`/<game> stop`, `/mod skip`, `/mod remove`). One per game, gone when the game ends.
 */
export class GameControl {
  private readonly game = new AbortController();
  private current = new AbortController();
  /** Everyone taking part: joined the lobby, or answered at least once in open games. */
  readonly players = new Set<string>();
  /** Taken out by a moderator: can't play or score until the game is over. */
  readonly removed = new Set<string>();
  /** Called when a moderator removes someone, so an open round or lobby can react. */
  onRemove: ((userId: string) => void) | null = null;

  /** Fires when the whole game is stopped. */
  get signal(): AbortSignal {
    return this.game.signal;
  }

  get stopped(): boolean {
    return this.game.signal.aborted;
  }

  stop(): void {
    this.game.abort();
  }

  /** Starts the next thing worth skipping (a question, a pause). Its signal fires on skip and on stop. */
  step(): AbortSignal {
    this.current = new AbortController();
    return AbortSignal.any([this.game.signal, this.current.signal]);
  }

  /** Whether the current step was skipped by a moderator (rather than the game being stopped). */
  get skipped(): boolean {
    return this.current.signal.aborted && !this.stopped;
  }

  skip(): void {
    this.current.abort();
  }

  /** Returns false if they weren't playing. */
  remove(userId: string): boolean {
    if (!this.players.delete(userId)) return false;
    this.removed.add(userId);
    this.onRemove?.(userId);
    return true;
  }

  /** Lets a removed player take part again (from the next round or game). */
  allow(userId: string): boolean {
    return this.removed.delete(userId);
  }

  /** Tells a removed player they're out. Returns true if the click must be ignored. */
  blocks(btn: ButtonInteraction): boolean {
    if (!this.removed.has(btn.user.id)) return false;
    void btn.reply({ content: 'A moderator removed you from this game. You can join the next one.', flags: MessageFlags.Ephemeral }).catch(() => {});
    return true;
  }
}

export interface ActiveGame {
  game: string;
  guildId: string | null;
  ownerId: string;
  control: GameControl;
}

/** Ensures at most one chat game runs per channel, and lets moderators control it. */
export class ChannelSessions {
  private readonly active = new Map<string, ActiveGame>();

  /** Returns the new game's control, or null if a game is already running in the channel. */
  start(channelId: string, game: Omit<ActiveGame, 'control'>): GameControl | null {
    if (this.active.has(channelId)) return null;
    const control = new GameControl();
    this.active.set(channelId, { ...game, control });
    return control;
  }

  get(channelId: string): ActiveGame | undefined {
    return this.active.get(channelId);
  }

  end(channelId: string): void {
    this.active.delete(channelId);
  }

  /** Every running chat game in a server, by channel. */
  inGuild(guildId: string): [channelId: string, game: ActiveGame][] {
    return [...this.active].filter(([, g]) => g.guildId === guildId);
  }

  stopAll(): void {
    for (const g of this.active.values()) g.control.stop();
  }
}
