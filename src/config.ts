export interface Config {
  token: string;
  clientId: string;
  clientSecret: string;
  port: number;
  host: string;
  dataDir: string;
  retentionDays: number;
  devGuildId: string | undefined;
  verifyActivityInstance: boolean;
  trustProxy: boolean;
  frameAncestors: string;
  /** Members with any of these roles (or Manage Server) can stop and take over any game. */
  modRoleIds: string[];
  /** Lavalink connection for /music; null when LAVALINK_PASSWORD isn't set (music off). */
  music: MusicConfig | null;
}

export interface MusicConfig {
  host: string;
  port: number;
  password: string;
  /** Leave the voice channel after this long with nothing playing or nobody listening. */
  idleMs: number;
  spotify: boolean;
  appleMusic: boolean;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable ${name}. See .env.example.`);
  return value;
}

function int(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return n;
}

export function loadConfig(): Config {
  const clientId = required('DISCORD_CLIENT_ID');
  if (!/^\d{15,25}$/.test(clientId)) throw new Error('DISCORD_CLIENT_ID must be a numeric application ID');
  return {
    token: required('DISCORD_TOKEN'),
    clientId,
    clientSecret: required('DISCORD_CLIENT_SECRET'),
    port: int('PORT', 3000, 1, 65535),
    host: process.env.HOST?.trim() || '0.0.0.0',
    dataDir: process.env.DATA_DIR?.trim() || './data',
    retentionDays: int('DATA_RETENTION_DAYS', 90, 1, 3650),
    devGuildId: process.env.DEV_GUILD_ID?.trim() || undefined,
    verifyActivityInstance: process.env.VERIFY_ACTIVITY_INSTANCE !== 'false',
    trustProxy: process.env.TRUST_PROXY === 'true',
    frameAncestors:
      process.env.FRAME_ANCESTORS?.trim() ||
      "'self' https://discord.com https://*.discord.com https://*.discordsays.com https://discordapp.com https://*.discordapp.com",
    modRoleIds: (process.env.MOD_ROLE_IDS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => {
        if (!id) return false;
        if (!/^\d{15,25}$/.test(id)) throw new Error(`MOD_ROLE_IDS: "${id}" is not a role ID`);
        return true;
      }),
    music: process.env.LAVALINK_PASSWORD?.trim()
      ? {
          host: process.env.LAVALINK_HOST?.trim() || 'localhost',
          port: int('LAVALINK_PORT', 2333, 1, 65535),
          password: process.env.LAVALINK_PASSWORD.trim(),
          idleMs: int('MUSIC_IDLE_MINUTES', 3, 1, 60) * 60_000,
          // Same flags Lavalink's LavaSrc plugin reads, so links it can't load are refused up front.
          spotify: process.env.LAVASRC_SPOTIFY === 'true',
          appleMusic: process.env.LAVASRC_APPLEMUSIC === 'true',
        }
      : null,
  };
}
