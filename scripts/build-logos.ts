/**
 * Dev helper: regenerates src/games/data/logos.ts for /logo from the simple-icons package (CC0).
 *
 *   npm pack simple-icons && tar xzf simple-icons-*.tgz
 *   npx tsx scripts/build-logos.ts ./package
 *
 * Only logos that don't spell out the brand's name belong here.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LOGOS: Record<string, string> = {
  tech: `apple:Apple googlechrome:Chrome|google chrome google:Google gmail:Gmail|google mail googlemaps:Google Maps|maps googledrive:Google Drive|drive
    googleplay:Google Play|play store,google play store android:Android firefoxbrowser:Firefox|mozilla firefox,mozilla safari:Safari opera:Opera brave:Brave|brave browser
    notion:Notion dropbox:Dropbox github:GitHub gitlab:GitLab trello:Trello linux:Linux|tux ubuntu:Ubuntu python:Python react:React|reactjs docker:Docker figma:Figma
    huawei:Huawei xiaomi:Xiaomi|mi oneplus:OnePlus|one plus motorola:Motorola nvidia:Nvidia claude:Claude|anthropic,claude ai huggingface:Hugging Face perplexity:Perplexity
    googlegemini:Gemini|google gemini wordpress:WordPress stackoverflow:Stack Overflow vlcmediaplayer:VLC|vlc media player,vlc player bluetooth:Bluetooth evernote:Evernote
    duckduckgo:DuckDuckGo wikipedia:Wikipedia waze:Waze`,
  social: `instagram:Instagram|insta facebook:Facebook|fb,meta x:X|twitter,x twitter tiktok:TikTok snapchat:Snapchat|snap whatsapp:WhatsApp telegram:Telegram discord:Discord
    reddit:Reddit pinterest:Pinterest twitch:Twitch threads:Threads messenger:Messenger|facebook messenger wechat:WeChat signal:Signal tinder:Tinder tumblr:Tumblr
    mastodon:Mastodon bluesky:Bluesky quora:Quora patreon:Patreon substack:Substack kickstarter:Kickstarter`,
  cars: `ferrari:Ferrari lamborghini:Lamborghini|lambo audi:Audi volkswagen:Volkswagen|vw toyota:Toyota honda:Honda tesla:Tesla chevrolet:Chevrolet|chevy hyundai:Hyundai
    mazda:Mazda subaru:Subaru renault:Renault citroen:Citroën skoda:Škoda mitsubishi:Mitsubishi suzuki:Suzuki bentley:Bentley bugatti:Bugatti maserati:Maserati
    cadillac:Cadillac acura:Acura infiniti:Infiniti opel:Opel|vauxhall rollsroyce:Rolls-Royce|rolls royce`,
  food: `mcdonalds:McDonald's|mc donalds,mcd,maccas starbucks:Starbucks tacobell:Taco Bell redbull:Red Bull monster:Monster|monster energy deliveroo:Deliveroo doordash:DoorDash`,
  fashion: `nike:Nike adidas:Adidas puma:Puma underarmour:Under Armour|under armor newbalance:New Balance reebok:Reebok jordan:Jordan|air jordan,jumpman,michael jordan burton:Burton beats:Beats|beats by dre peloton:Peloton strava:Strava`,
  media: `netflix:Netflix spotify:Spotify youtube:YouTube shazam:Shazam soundcloud:SoundCloud applemusic:Apple Music deezer:Deezer tidal:Tidal crunchyroll:Crunchyroll
    rottentomatoes:Rotten Tomatoes letterboxd:Letterboxd audible:Audible startrek:Star Trek nba:NBA|national basketball association mlb:MLB|major league baseball wwe:WWE`,
  games: `playstation:PlayStation|ps,sony playstation steam:Steam ubisoft:Ubisoft rockstargames:Rockstar Games|rockstar roblox:Roblox fortnite:Fortnite leagueoflegends:League of Legends|lol,league
    valorant:Valorant counterstrike:Counter-Strike|counter strike,cs,csgo,cs go,cs2,counterstrike unity:Unity unrealengine:Unreal Engine|unreal atari:Atari razer:Razer corsair:Corsair
    chessdotcom:Chess.com|chess com lichess:Lichess`,
  crypto: `bitcoin:Bitcoin|btc ethereum:Ethereum|eth dogecoin:Dogecoin|doge solana:Solana|sol cardano:Cardano|ada litecoin:Litecoin|ltc xrp:XRP|ripple binance:Binance|bnb,bnb chain
    chainlink:Chainlink|link polkadot:Polkadot|dot tether:Tether|usdt opensea:OpenSea polygon:Polygon|matic,pol near:NEAR|near protocol monero:Monero|xmr zcash:Zcash|zec
    kucoin:KuCoin coinmarketcap:CoinMarketCap|cmc tradingview:TradingView|trading view`,
  brands: `paypal:PayPal mastercard:Mastercard|master card cashapp:Cash App airbnb:Airbnb|air bnb tripadvisor:Tripadvisor|trip advisor duolingo:Duolingo shell:Shell
    carrefour:Carrefour target:Target shopify:Shopify lufthansa:Lufthansa ryanair:Ryanair turkishairlines:Turkish Airlines johndeere:John Deere
    unitednations:United Nations|un worldhealthorganization:World Health Organization|who`,
};

const dir = process.argv[2];
if (!dir) throw new Error('Usage: tsx scripts/build-logos.ts <unpacked simple-icons package>');
const meta = JSON.parse(readFileSync(join(dir, 'data/simple-icons.json'), 'utf8')) as { title: string; slug?: string; hex: string }[] | { icons: { title: string; slug?: string; hex: string }[] };
const icons = Array.isArray(meta) ? meta : meta.icons;
const hexOf = (svgTitle: string) => icons.find((i) => i.title === svgTitle)?.hex ?? '000000';
const unescape = (s: string) => s.replace(/&amp;/g, '&').replace(/&#x27;|&apos;|&#39;/g, "'");

const lines: string[] = [];
for (const [cat, list] of Object.entries(LOGOS)) {
  // "slug:Name with spaces|alias,alias slug:…": a new entry starts at every "slug:".
  for (const [, slug, name, also] of list.replace(/\s+/g, ' ').matchAll(/([a-z0-9]+):(.+?)(?:\|(.+?))?(?= [a-z0-9]+:|$)/g)) {
    const svg = readFileSync(join(dir, 'icons', `${slug}.svg`), 'utf8');
    const path = / d="([^"]+)"/.exec(svg)![1]!;
    const hex = hexOf(unescape(/<title>([^<]+)</.exec(svg)![1]!));
    lines.push(`  { name: ${JSON.stringify(name)}, ${also ? `also: ${JSON.stringify(also.split(','))}, ` : ''}cat: '${cat}', color: '#${hex.toLowerCase()}', path: '${path}' },`);
  }
}

writeFileSync(
  new URL('../src/games/data/logos.ts', import.meta.url),
  `/**
 * Logos for /logo: one 24×24 SVG path each, from Simple Icons (CC0, https://simpleicons.org).
 * Generated by scripts/build-logos.ts; edit the list there. The brands own their trademarks;
 * they're only shown so players can name them.
 */
export type LogoCategory = 'tech' | 'social' | 'cars' | 'food' | 'fashion' | 'media' | 'games' | 'crypto' | 'brands';

export const LOGO_CATEGORY_LABELS: Record<LogoCategory, string> = {
  tech: 'Tech and apps',
  social: 'Social media',
  cars: 'Cars',
  food: 'Food and drink',
  fashion: 'Sport and fashion',
  media: 'Music, film and TV',
  games: 'Gaming',
  crypto: 'Crypto',
  brands: 'Travel, shops and more',
};

export interface Logo {
  name: string;
  also?: readonly string[];
  cat: LogoCategory;
  color: string;
  path: string;
}

export const LOGOS: readonly Logo[] = [
${lines.join('\n')}
];
`,
);
console.log(`${lines.length} logos`);
