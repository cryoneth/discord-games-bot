import { Path2D } from '@napi-rs/canvas';
import { background, newCanvas, png, roundRect, THEME, type Ctx } from './canvas.js';

/** Pictures for /logo. A logo is one 24×24 SVG path. */

const SIZE = 460;
const UNITS = 24;

export type LogoView = 'tiny' | 'close' | 'shape' | 'colour';

interface Crop {
  x: number;
  y: number;
  /** Width and height in logo units. */
  size: number;
}

/** Relative brightness, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

/**
 * Finds a detail worth zooming in on: a spot with both logo and background in it, so the first
 * picture is never blank or one flat colour. `roll` (0–1) picks among the best spots.
 */
export function findDetail(path: string, size: number, roll: number): Crop {
  const res = 48;
  const { canvas, ctx } = newCanvas(res, res);
  ctx.scale(res / UNITS, res / UNITS);
  ctx.fill(new Path2D(path));
  const { data } = canvas.getContext('2d').getImageData(0, 0, res, res);
  const px = Math.round((size / UNITS) * res);
  const spots: { x: number; y: number; score: number }[] = [];
  for (let y = 0; y + px <= res; y += 4)
    for (let x = 0; x + px <= res; x += 4) {
      let ink = 0;
      for (let j = 0; j < px; j++) for (let i = 0; i < px; i++) ink += data[((y + j) * res + x + i) * 4 + 3]! / 255;
      spots.push({ x, y, score: Math.abs(0.5 - ink / (px * px)) });
    }
  spots.sort((a, b) => a.score - b.score);
  const spot = spots[Math.floor(roll * Math.min(6, spots.length))]!;
  return { x: (spot.x / res) * UNITS, y: (spot.y / res) * UNITS, size };
}

function drawLogo(ctx: Ctx, path: string, color: string, crop: Crop, box: number, inset: number): void {
  ctx.save();
  roundRect(ctx, inset, inset, box, box, 20);
  ctx.clip();
  ctx.translate(inset, inset);
  ctx.scale(box / crop.size, box / crop.size);
  ctx.translate(-crop.x, -crop.y);
  ctx.fillStyle = color;
  ctx.fill(new Path2D(path));
  ctx.restore();
}

/** One picture of a logo: a tiny detail, a bigger detail, the whole shape in ink, or in its brand colour. */
export function logoImage(logo: { path: string; color: string }, view: LogoView, roll: number): Buffer {
  return png((ctx) => {
    background(ctx, SIZE, SIZE);
    if (view === 'tiny' || view === 'close') {
      const inset = 24;
      const detail = findDetail(logo.path, 6, roll);
      // The bigger view is centred on the same detail, so it visibly zooms out.
      const size = view === 'tiny' ? 6 : 12;
      const at = (v: number) => Math.min(UNITS - size, Math.max(0, v + 3 - size / 2));
      drawLogo(ctx, logo.path, THEME.ink, view === 'tiny' ? detail : { x: at(detail.x), y: at(detail.y), size }, SIZE - inset * 2, inset);
      roundRect(ctx, inset, inset, SIZE - inset * 2, SIZE - inset * 2, 20);
      ctx.strokeStyle = THEME.pencil;
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 10]);
      ctx.stroke();
      return;
    }
    if (view === 'shape') return drawLogo(ctx, logo.path, THEME.ink, { x: 0, y: 0, size: UNITS }, SIZE - 140, 70);
    roundRect(ctx, 34, 34, SIZE - 68, SIZE - 68, 40);
    ctx.fillStyle = logo.color;
    ctx.fill();
    ctx.strokeStyle = THEME.ink;
    ctx.lineWidth = 5;
    ctx.stroke();
    drawLogo(ctx, logo.path, luminance(logo.color) > 0.62 ? '#111111' : '#ffffff', { x: 0, y: 0, size: UNITS }, SIZE - 180, 90);
  }, SIZE, SIZE);
}
