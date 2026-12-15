import { unzlibSync, zlibSync } from "fflate";
import glyphs from "./generated/glyphs.json";
import palette from "./palette.json";
import { translate, type Link, type Locale } from "../domain/config";
const W = 600,
  H = 315;
const glyphCache = new Map<string, [number, Uint8Array]>();
function glyph(c: string): [number, Uint8Array] {
  if (!Object.hasOwn(glyphs, c)) c = "?";
  let cached = glyphCache.get(c);
  if (!cached) {
    const [w, b] = glyphs[c as keyof typeof glyphs];
    cached = [
      Number(w),
      unzlibSync(Uint8Array.from(atob(String(b)), (x) => x.charCodeAt(0))),
    ];
    glyphCache.set(c, cached);
  }
  return cached;
}
function u32(n: number) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}
function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(data.length + 12);
  out.set(u32(data.length));
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  let crc = -1;
  for (const byte of out.subarray(4, -4)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  out.set(u32(~crc), data.length + 8);
  return out;
}
export function card(
  title: string,
  host: string,
  duration: number,
  preset: Link["theme"]["preset"],
  horizon: boolean,
) {
  const buf = new Uint8Array((W + 1) * H);
  function point(x: number, y: number, color: number) {
    if (x >= 0 && x < W && y >= 0 && y < H) buf[y * (W + 1) + x + 1] = color;
  }
  function line(
    text: string,
    x: number,
    y: number,
    max: number,
    scale: number,
  ) {
    for (const c of text) {
      const [width, alpha] = glyph(c);
      if (x + width * scale > max) break;
      for (let j = 0; j < 64 * scale; j++)
        for (let i = 0; i < 52 * scale; i++) {
          const a = alpha[Math.floor(j / scale) * 52 + Math.floor(i / scale)];
          if (a) point(x + i, y + j, 3 + a);
        }
      x += Math.max(1, Math.round(width * scale));
    }
  }
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const cx = horizon ? 515 : 473,
        cy = horizon ? 286 : 60;
      const a = (cx - x) ** 2 + (cy - y) ** 2 < 53 ** 2,
        b = (cx + 57 - x) ** 2 + (cy - y) ** 2 < 53 ** 2;
      if (a || b) point(x, y, a && b ? 3 : a ? 1 : 2);
    }
  line("overlap.", 30, 18, 390, 0.55);
  const words = title.trim().split(/\s+/);
  let row = "",
    y = 88;
  const width = (s: string) =>
    Array.from(s).reduce((n, c) => n + Math.round(glyph(c)[0] * 0.85), 0);
  for (const w of words) {
    if (row && width(row + " " + w) > 530) {
      line(row, 30, y, 570, 0.85);
      row = "";
      y += 43;
      if (y > 185) break;
    }
    row += (row ? " " : "") + w;
  }
  if (y <= 185) line(row, 30, y, 570, 0.85);
  line(host + "  /  " + duration + " min", 30, 244, 570, 0.48);
  const colors = [
    palette.canvas,
    palette[preset],
    palette.apricot,
    palette.raspberry,
    "#BAADB1",
    "#716570",
    palette.ink,
  ].flatMap((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", new Uint8Array([...u32(W), ...u32(H), 8, 3, 0, 0, 0])),
    chunk("PLTE", new Uint8Array(colors)),
    chunk("IDAT", zlibSync(buf, { level: 1 })),
    chunk("IEND", new Uint8Array()),
  ];
  const result = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function linkCard(link: Link, locale: Locale, host: string) {
  const text = translate(link, locale);
  return card(
    text.socialTitle || text.title,
    host,
    link.duration,
    link.theme.preset,
    text.image === "horizon",
  );
}
