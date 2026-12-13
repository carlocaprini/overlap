import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { deflateSync } from "node:zlib";
GlobalFonts.registerFromPath(
  "node_modules/@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2",
  "OverlapDisplay",
);
const palette = JSON.parse(readFileSync("src/brand/palette.json", "utf8"));
const mark = await loadImage(readFileSync("public/mark.svg"));
const canvas = createCanvas(1200, 630),
  ctx = canvas.getContext("2d");
ctx.fillStyle = palette.canvas;
ctx.fillRect(0, 0, 1200, 630);
ctx.drawImage(mark, 50, 45, 165, 114);
ctx.font = "bold 86px OverlapDisplay";
ctx.fillStyle = palette.ink;
ctx.fillText("overlap.", 74, 275);
ctx.font = "62px OverlapDisplay";
ctx.fillText("Where our time meets.", 74, 455);
writeFileSync("public/project.png", canvas.toBuffer("image/png"));
const letters =
  Array.from({ length: 224 }, (_, i) => String.fromCodePoint(i + 32)).join("") +
  "…–—’";
const glyphs = {};
const tile = createCanvas(52, 64),
  t = tile.getContext("2d");
for (const c of letters) {
  t.clearRect(0, 0, 52, 64);
  t.font = "bold 44px OverlapDisplay";
  t.fillStyle = "#000";
  t.fillText(c, 0, 48);
  const a = t.getImageData(0, 0, 52, 64).data;
  const alpha = Buffer.alloc(52 * 64);
  for (let i = 0; i < alpha.length; i++)
    alpha[i] = Math.round(a[i * 4 + 3] / 85);
  glyphs[c] = [
    Math.min(52, Math.ceil(t.measureText(c).width)),
    deflateSync(alpha).toString("base64"),
  ];
}
mkdirSync("src/brand/generated", { recursive: true });
writeFileSync("src/brand/generated/glyphs.json", JSON.stringify(glyphs));
ctx.fillStyle = palette.indigo;
ctx.fillRect(0, 0, 1200, 630);
ctx.fillStyle = palette.paper;
ctx.font = "bold 80px OverlapDisplay";
ctx.fillText("overlap. / demo", 74, 250);
ctx.font = "58px OverlapDisplay";
ctx.fillText("Find a time together.", 74, 431);
writeFileSync("public/demo-card.png", canvas.toBuffer("image/png"));
const icon = createCanvas(160, 110);
icon.getContext("2d").drawImage(mark, 0, 0, 160, 110);
writeFileSync("public/mark.png", icon.toBuffer("image/png"));
