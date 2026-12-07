#!/usr/bin/env node
// social-edit build: edit.json (the decisions) -> a HyperFrames project (index.html + assets).
//
//   node build.mjs <project-dir>
//
// Reads  <project>/edit.json, work/info.json, work/words.json
// Writes <project>/index.html, assets/fonts/*, assets/sfx/*, assets/fg_*.webm (person cutouts for
// text-behind-head windows, cached). Then run: npx hyperframes lint / snapshot / render (finish.mjs).
//
// The look is fixed on purpose (the taste lives here, not in each run): captions 2-4 words a page,
// the hook replaces captions, one camera move per cut, emphasis words get colour + a zoom snap,
// every sound effect lands on a visual action. edit.json only says WHAT and WHEN.

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { headFromCutout, headsFromVideo } from "./head.mjs";
import { npxRun } from "./npx.mjs";

const SKILL = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const P = resolve(process.argv[2] || ".");
const rd = (f) => JSON.parse(readFileSync(join(P, f), "utf8"));
const info = rd("work/info.json");
const words0 = rd("work/words.json");
const E = rd("edit.json");
const W = 1080, H = 1920, FPS = info.fps || 30, DUR = info.duration;
const say = (m) => process.stderr.write(m + "\n");
const KNOWN = ["pop", "count", "step", "flash", "shake", "zoom", "logo", "image", "cutaway", "lowerthird"];
E.moments = (E.moments || []).filter((m) => {
  if (!KNOWN.includes(m.type)) { say(`WARNING: unknown moment type "${m.type}" at ${m.at}s, skipped. Known: ${KNOWN.join(", ")}`); return false; }
  if (typeof m.at !== "number") { say(`WARNING: a ${m.type} moment has no "at" time, skipped`); return false; }
  if (m.type === "count" && typeof m.to !== "number") { say(`WARNING: count at ${m.at}s needs a numeric "to", skipped`); return false; }
  return true;
});
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const r3 = (x) => Math.round(x * 1000) / 1000;
const fr = (t) => Math.round(t * FPS) / FPS;
// a timeline position that fires ON the frame t falls in: the frame's time, cut down (not rounded) to 4 decimals.
// r3(6.6667) = 6.667 is later than frame 200 (6.66667 s), so a zoom flip written that way lands one frame after
// the cut it must hide (measured on a real clip)
const onFrame = (t) => Math.floor(fr(t) * 1e4) / 1e4;

// ---------- look ----------
const FONTS = { "Rubik": ["Rubik.ttf", "300 900", 900, 800], "Secular One": ["SecularOne.ttf", "400", 400, 400], "Heebo": ["Heebo.ttf", "100 900", 900, 800] };
const fontName = FONTS[E.font] ? E.font : "Rubik";
const [fontFile, fontRange, HEAVY, CAPW] = FONTS[fontName];
const ACC = E.accent || "#e11d48";
const LOOK = ["clean", "box", "pop"].includes(E.look) ? E.look : "clean";
const LANG = E.lang || info.lang || "he";
const RTL = ["he", "ar", "fa", "ur", "yi"].includes(LANG);
// Safe zone for text that must be read everywhere (Reels tab, 4:5 home feed, 3:4 grid): y 310..1240, x 80..1000.
const CAP_BOTTOM = 1212, CAP_MAXW = 820, TOP_SAFE = 330;
// the head in the middle frame prep cut out (measured again here, so older projects get the better measure)
const faceNow = (() => {
  const f = join(P, "work", "mid_fg.png"); if (!existsSync(f)) return null;
  try { const h = headFromCutout(f, W, H); return h && { x: h.x / W, y: (h.top + h.w * 0.6) / H, top: h.top / H, w: h.w / W }; } catch { return null; }
})();
const face = { x: 0.5, y: 0.3, top: 0.12, w: 0.24, ...(info.face || {}), ...(faceNow || {}) };
const headX = face.x * W, headW = face.w * W;
// things placed on the chest stand on this line, just above the captions
const CHEST_FLOOR = CAP_BOTTOM - 130;
// user media (logos, pictures, clips) is copied into the project so the render never depends on outside paths
function media(src) {
  if (!src) throw new Error("a moment is missing its src (the image, logo or video file)");
  if (src.startsWith("assets/") && existsSync(join(P, src))) return src;
  const abs = resolve(P, src.replace(/^~(?=\/|$)/, homedir()));
  if (!existsSync(abs)) throw new Error(`media not found: ${src}`);
  mkdirSync(join(P, "assets", "media"), { recursive: true });
  const name = basename(abs).replace(/[^\w.-]+/g, "_");
  copyFileSync(abs, join(P, "assets", "media", name));
  return `assets/media/${name}`;
}
const isVideo = (f) => /\.(mp4|mov|webm|m4v)$/i.test(f);

// ---------- words: spelling fixes from edit.json ----------
const words = words0.map((w) => ({ ...w }));
for (const [i, fix] of Object.entries(E.fix_index || {})) if (words[+i]) words[+i].w = fix;
const bare = (x) => x.replace(/^["'(]+|[.,!?:;"')…]+$/g, "");
const drop = new Set(E.drop_words || []);
for (const [from, to] of Object.entries(E.fixes || {})) {
  const parts = from.trim().split(/\s+/);
  for (let i = 0; i + parts.length <= words.length; i++) {
    if (!parts.every((p, k) => bare(words[i + k].w) === p)) continue;
    // a phrase becomes one word: the first keeps the timing, the rest are dropped; the punctuation of the last stays
    const tail = (words[i + parts.length - 1].w.match(/[.,!?:;"')…]+$/) || [""])[0];
    words[i].w = to + tail;
    for (let k = 1; k < parts.length; k++) drop.add(i + k);
    if (parts.length > 1) words[i].e = words[i + parts.length - 1].e;
  }
}
const emph = new Set(E.emphasis || []);

// ---------- captions: pages of 2-4 words ----------
const hook = E.hook || null;
const hookEnd = hook ? hook.end : 0;
const pages = [];
{
  let cur = [];
  const flush = () => { if (cur.length) pages.push(cur); cur = []; };
  words.forEach((w, i) => {
    if (drop.has(i) || w.s < hookEnd - 0.05) return;
    const chars = cur.reduce((n, x) => n + x.w.length + 1, 0) + w.w.length;
    const gap = cur.length ? w.s - cur[cur.length - 1].e : 0;
    if (cur.length && (cur.length >= 4 || chars > 20 || gap > 0.45)) flush();
    cur.push({ ...w, i });
    if (/[.,!?:;…]$/.test(w.w) && cur.length >= 2) flush();
    if (/[.!?…]$/.test(w.w)) flush();
  });
  flush();
}
const LEAD = 0.09;
const capClips = pages.map((pg, k) => {
  const start = Math.max(hookEnd, pg[0].s - LEAD);
  const next = pages[k + 1] ? pages[k + 1][0].s - LEAD : DUR;
  const lastEnd = pg[pg.length - 1].e;
  const end = Math.min(next, Math.max(lastEnd + 0.25, start + 0.5), DUR);
  return { k, start: fr(start), end: fr(Math.min(Math.max(end, start + 0.2), next > start + 0.1 ? next : DUR, DUR)), words: pg };
});

// ---------- camera: dolly in on the hook, flip zoom at every cut, snap on emphasis ----------
const cuts = (info.cut_points || []).filter((t) => t > 0.3 && t < DUR - 0.2);
const cam = []; // [time, scale, dur, ease]
let base = 1.0;
if (hook) cam.push([0, 1.0, 0], [0.001, 1.06, Math.max(0.5, hook.end - 0.05), "none"]);
let flip = hook ? 1 : 0, lastFlip = -1;
// a shot shorter than MIN_SHOT gets no zoom flip of its own: flipping in and straight back out reads as a flicker
const MIN_SHOT = 0.5;
for (const t of cuts) {
  if (hook && t < hook.end) continue;
  if (lastFlip >= 0 && t - lastFlip < MIN_SHOT) continue;
  flip ^= 1; base = flip ? 1.09 : 1.0; lastFlip = t;
  cam.push([t, base, 0]);
}
const camAt = (t) => { let s = 1; for (const [ct, sc] of cam) if (ct <= t) s = sc; return s; };
for (const i of emph) {
  const w = words[i]; if (!w || (hook && w.s < hook.end)) continue;
  const b = camAt(w.s);
  cam.push([fr(w.s), Math.min(1.2, b + 0.08), 0.16, "power2.out", "emph"]);
  const nextCut = cuts.find((t) => t > w.s);
  const back = Math.min(nextCut ?? DUR, w.s + 1.6);
  if (!nextCut || back < nextCut - 0.05) cam.push([fr(back), b, 0.5, "power2.inOut"]);
}
for (const m of (E.moments || []).filter((m) => m.type === "zoom")) {
  const b = camAt(m.at), nextCut = cuts.find((t) => t > m.at), back = m.at + (m.hold ?? 1.2);
  cam.push([fr(m.at), m.scale || 1.15, m.dur ?? 0.2, "power2.out", "zoom"]);
  if (!nextCut || back < nextCut - 0.05) cam.push([fr(back), b, 0.45, "power2.inOut", "back"]);
}
cam.sort((a, b) => a[0] - b[0]);
// one camera move at a time: a move that would still be running when the next one starts gets cut short,
// and an emphasis snap that lands within 0.3 s of a cut is dropped (the cut already is the accent)
for (let k = cam.length - 1; k > 0; k--) if (cam[k][4] === "emph" && cuts.some((t) => Math.abs(t - cam[k][0]) < 0.3)) cam.splice(k, 1);
for (let k = 0; k < cam.length - 1; k++) {
  const room = r3(cam[k + 1][0] - cam[k][0]);
  if (cam[k][2] > room) cam[k][2] = room >= 0.05 ? room : 0;
}

// ---------- text behind the head: person cutouts for each window ----------
// cached cutouts are tied to this exact video (a trim changes it)
const VIDEO_STAMP = (() => { const st = statSync(join(P, "assets", "video.mp4")); return `${st.size}-${Math.round(st.mtimeMs)}`; })();
const behind = (E.behind || []).map((b, j) => ({ ...b, j, a: fr(Math.max(0, b.start - 0.1)), z: fr(Math.min(DUR, b.end + 0.1)) }));
mkdirSync(join(P, "assets", "fonts"), { recursive: true });
for (const b of behind) {
  const out = join(P, "assets", `fg_${b.j}.webm`), seg = join(P, "work", `fg_src_${b.j}.mp4`);
  const stamp = join(P, "work", `fg_${b.j}.json`), key = JSON.stringify([b.a, b.z, VIDEO_STAMP]);
  if (existsSync(out) && existsSync(stamp) && readFileSync(stamp, "utf8") === key) continue;
  say(`cutting out the person for "${b.text}" (${b.a}-${b.z}s)`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(P, "assets", "video.mp4"), "-ss", String(b.a), "-t", String(r3(b.z - b.a)), "-an", "-c:v", "libx264", "-crf", "12", "-r", String(FPS), seg]);
  try { npxRun(["hyperframes", "remove-background", seg, "-o", out, "--quality", "best"], { stdio: ["ignore", "ignore", "pipe"] }); }
  catch (e) { console.error(String(e.stderr || e.message).split("\n").slice(-6).join("\n")); console.error(`Cutting out the person failed for "${b.text}". Remove it from "behind" or try again.`); process.exit(4); }
  writeFileSync(stamp, key);
}
// Where is the head DURING each window? (the window may be a different shot than the frame prep measured)
// Read the cutout's alpha at start, middle and end; the head band is the top 12% of the person.
function headSpan(b) {
  const cache = join(P, "work", `fg_${b.j}_head.json`), key = JSON.stringify([b.a, b.z, VIDEO_STAMP, "body-v4"]);
  if (existsSync(cache)) { const c = JSON.parse(readFileSync(cache, "utf8")); if (c.key === key) return c.span; }
  let x0 = 1e9, x1 = -1, top = 1e9;
  for (const f of [0.15, 0.5, 0.85]) {
    try {
      const h = headFromCutout(join(P, "assets", `fg_${b.j}.webm`), W, H, ["-c:v", "libvpx-vp9", "-ss", String(r3((b.z - b.a) * f))]);
      if (h) { x0 = Math.min(x0, h.x - h.w / 2); x1 = Math.max(x1, h.x + h.w / 2); top = Math.min(top, h.top); }
    } catch {}
  }
  const span = x1 > 0 ? { x: (x0 + x1) / 2, w: Math.min(x1 - x0, W * 0.45), top } : null;
  writeFileSync(cache, JSON.stringify({ key, span }));
  return span;
}

// Where is the head at each placed moment? One cutout call for all of them: a short clip made of one frame
// per moment, back to back. Logos, pictures and text then go where the head is not, at that very moment.
const PLACED = ["logo", "image", "pop", "count", "step", "lowerthird"];
const momentHead = new Map();
{
  const ms = E.moments.filter((m) => PLACED.includes(m.type));
  const frameOf = (m) => Math.min(Math.round((DUR - 0.05) * FPS), Math.round((m.at + Math.min(0.35, (m.dur || 1.2) / 2)) * FPS));
  const frames = [...new Set(ms.map(frameOf))].sort((a, b) => a - b);
  if (frames.length) {
    const cache = join(P, "work", "moment_heads.json"), key = JSON.stringify([frames, VIDEO_STAMP, "v3"]);
    let heads = null;
    if (existsSync(cache)) { const c = JSON.parse(readFileSync(cache, "utf8")); if (c.key === key) heads = c.heads; }
    if (!heads) {
      say(`finding the head at ${frames.length} moments`);
      const src = join(P, "work", "moments_src.mp4"), out = join(P, "work", "moments_fg.webm");
      try {
        execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(P, "assets", "video.mp4"), "-an", "-vf",
          `select='${frames.map((n) => `eq(n\\,${n})`).join("+")}',setpts=N/(${FPS}*TB)`, "-r", String(FPS), "-c:v", "libx264", "-crf", "14", src]);
        npxRun(["hyperframes", "remove-background", src, "-o", out], { stdio: ["ignore", "ignore", "pipe"] });
        const got = headsFromVideo(out, W, H);
        heads = frames.map((_, k) => got[k] || null);
      } catch (e) { say("WARNING: could not find the head at each moment, using the middle frame for all of them"); heads = frames.map(() => null); }
      writeFileSync(cache, JSON.stringify({ key, heads }));
    }
    for (const m of ms) { const h = heads[frames.indexOf(frameOf(m))]; if (h) momentHead.set(m, h); }
  }
}
const headAt = (m) => momentHead.get(m) || { x: headX, w: headW, top: face.top * H };
// the free places around a head: beside it (left/right), on the chest, above it
function zones(h) {
  const chin = h.top + h.w * 1.35;
  return { chin, above: Math.max(0, h.top - 24 - TOP_SAFE), aboveBottom: h.top - 24, chest: Math.max(0, CHEST_FLOOR - (chin + 40)),
    roomR: 1000 - (h.x + h.w * 0.62), roomL: h.x - h.w * 0.62 - 80, sideTop: Math.max(TOP_SAFE + 10, Math.round(h.top + h.w * 0.15)) };
}
// a box of width w and height hgt: the asked side, else the other side, else the chest, else above the head.
// Returns { side, x, top, w, k } (k = scale when it had to shrink a little to fit above the head)
function placeBox(m, w, hgt, minW) {
  const h = headAt(m), z = zones(h);
  const side = (s) => {
    const room = s === "right" ? z.roomR : z.roomL; if (room < minW) return null;
    const ww = Math.min(w, room), k = ww / w;
    return { side: s, w: ww, k, x: Math.round(s === "right" ? 1000 - ww - Math.max(0, (room - ww) / 2) : 80 + Math.max(0, (room - ww) / 2)), top: Math.max(TOP_SAFE + 10, Math.min(z.sideTop, CHEST_FLOOR - hgt * k)) };
  };
  const want = m.pos === "left" || m.pos === "right" ? m.pos : null;
  if (want) { const s = side(want) || side(want === "left" ? "right" : "left"); if (s) return s; }
  if (z.chest >= hgt) return { side: "chest", w, k: 1, x: Math.round(W / 2 - w / 2), top: CHEST_FLOOR - hgt };
  if (z.above >= hgt * 0.7) {
    const k = Math.min(1, z.above / hgt), ww = w * k;
    return { side: "above", w: ww, k, x: Math.round(Math.min(1000 - ww, Math.max(80, h.x - ww / 2))), top: Math.round(z.aboveBottom - hgt * k) };
  }
  const s = !want && side(z.roomR >= z.roomL ? "right" : "left"); if (s) return s;
  return { side: "chest", w, k: 1, x: Math.round(W / 2 - w / 2), top: CHEST_FLOOR - hgt };
}
// the top of a text moment of height hgt: on the chest under the chin, or above the head when the chest is full
function textTop(m, hgt) {
  if (m.top != null) return m.top;
  const h = headAt(m), z = zones(h), chestTop = Math.max(TOP_SAFE + 20, Math.round(z.chin + 60));
  if (chestTop + hgt <= CHEST_FLOOR) return Math.min(930, chestTop);
  if (z.above >= hgt) return Math.round(z.aboveBottom - hgt);
  return Math.min(930, chestTop);
}

// ---------- sound effects (bundled HyperFrames library, Pixabay licence) ----------
function sfxDir() {
  const roots = [join(homedir(), ".claude", "skills"), join(homedir(), ".agents", "skills"), join(process.cwd(), ".claude", "skills"), join(process.cwd(), ".agents", "skills"), join(SKILL, "..")];
  for (const r of roots) { const d = join(r, "media-use", "audio", "assets", "sfx"); if (existsSync(join(d, "manifest.json"))) return d; }
  return null;
}
const SFXD = sfxDir();
const sfx = [];
const addSfx = (name, at, vol = 0.32) => sfx.push({ name, at: r3(Math.max(0, at)), vol });
if (E.sfx === "auto" || E.sfx === undefined) {
  if (hook) addSfx("whoosh-short", hook.start - 0.05, 0.3);
  for (const b of behind) addSfx("whoosh", b.start - 0.06, 0.3);
  for (const m of E.moments || []) {
    const at = m.at;
    if (m.type === "pop") addSfx("pop", at - 0.02, 0.38);
    if (m.type === "count") addSfx("click-soft", at, 0.3), addSfx("ping", at + (m.dur || 1.2) - 0.1, 0.25);
    if (m.type === "step") addSfx("whoosh-short", at - 0.04, 0.3);
    if (m.type === "flash") addSfx("whoosh", at - 0.08, 0.3);
    if (m.type === "shake") addSfx("impact-bass-1", at, 0.22);
    if (m.type === "zoom") addSfx("whoosh-short", at - 0.05, 0.22);
    if (m.type === "logo") addSfx("pop", at - 0.02, 0.34);
    if (m.type === "image") addSfx("whoosh-short", at - 0.05, 0.28);
    if (m.type === "cutaway") addSfx("whoosh", at - 0.08, 0.26);
    if (m.type === "lowerthird") addSfx("whoosh-short", at - 0.05, 0.24);
  }
} else for (const s of E.sfx || []) addSfx(s.name, s.at, s.vol ?? 0.32);
sfx.sort((a, b) => a.at - b.at);
for (let k = 1; k < sfx.length; k++) if (sfx[k].at - sfx[k - 1].at < 0.6) sfx[k].skip = true; // never two hits on top of each other
const sfxUsed = sfx.filter((s) => !s.skip);
if (sfxUsed.length) {
  if (!SFXD) say("WARNING: the HyperFrames sound library (media-use skill) was not found; rendering without sound effects.");
  else { mkdirSync(join(P, "assets", "sfx"), { recursive: true }); for (const s of new Set(sfxUsed.map((x) => x.name))) if (existsSync(join(SFXD, `${s}.mp3`))) copyFileSync(join(SFXD, `${s}.mp3`), join(P, "assets", "sfx", `${s}.mp3`)); }
}
copyFileSync(join(SKILL, "assets", "fonts", fontFile), join(P, "assets", "fonts", fontFile));

// ---------- HTML ----------
const html = [];
const clip = (id, cls, a, z, inner, extra = "") => `<div id="${id}" class="clip ${cls}" data-start="${r3(a)}" data-duration="${r3(Math.max(0.05, z - a))}"${extra}>${inner}</div>`;
const wordSpan = (w) => `<span class="w${emph.has(w.i) ? " em" : ""}" data-t="${r3(w.s)}">${esc(w.w)}</span>`;
// Each word is its own inline-block (for the per-word animation), so a run of Latin words inside a Hebrew line
// must sit in its own left-to-right box, or "Claude Code" reads "Code Claude".
const isLatin = (w) => /^[\p{Script=Latin}\d$%@#&+]/u.test(w.w.replace(/^["'(]+/, ""));
const capHtml = (ws) => {
  if (!RTL) return ws.map(wordSpan).join(" ");
  const out = [];
  for (let k = 0; k < ws.length; k++) {
    if (!isLatin(ws[k])) { out.push(wordSpan(ws[k])); continue; }
    const run = []; while (k < ws.length && isLatin(ws[k])) run.push(ws[k++]); k--;
    if (run.length < 2) { out.push(wordSpan(run[0])); continue; }
    // the sentence's own punctuation stays outside the box, so it lands on the left like in any Hebrew line
    const last = run[run.length - 1], p = last.w.match(/^(.*?)([.,!?;:…]+)$/);
    const inner = p ? [...run.slice(0, -1), { ...last, w: p[1] }] : run;
    out.push(`<span class="ltr" dir="ltr">${inner.map(wordSpan).join(" ")}</span>` + (p ? `<span class="w" data-t="${r3(last.s)}">${esc(p[2])}</span>` : ""));
  }
  return out.join(" ");
};

// layer order inside the camera: footage, behind-text, cutout of the person
html.push(`<div id="cam">`);
html.push(`<video id="aroll" src="assets/video.mp4" playsinline data-has-audio="true" data-start="0" data-duration="${DUR}" data-track-index="0"></video>`);
for (const b of behind) {
  // Big words behind the head. Two words or more split AROUND the head (the gap sits on the head, the inner
  // letters tuck behind it), so the text stays readable and still has depth. One word sits centred.
  const hs = headSpan(b) || { x: headX, w: headW, top: face.top * H };
  const hX = hs.x, hW = hs.w;
  const top = b.top ?? Math.max(TOP_SAFE, Math.round(hs.top + hW * 0.12));
  const ws = String(b.text).trim().split(/\s+/);
  const gap = hW * 0.96, rightRoom = 1000 - (hX + gap / 2), leftRoom = hX - gap / 2 - 80;
  let inner;
  if (ws.length >= 2 && rightRoom > 160 && leftRoom > 160) {
    // RTL: the first words go to the right of the head. Pick the split whose sizes best match the two sides.
    let best = 1, bestErr = 1e9;
    for (let k = 1; k < ws.length; k++) {
      const r = ws.slice(0, k).join(" ").length, l = ws.slice(k).join(" ").length;
      const err = Math.abs(r / (r + l) - rightRoom / (rightRoom + leftRoom));
      if (err < bestErr) { bestErr = err; best = k; }
    }
    inner = `<div class="behind-in side fit" data-g="bh${b.j}" data-maxw="${Math.round(rightRoom)}" style="top:${top}px;left:${Math.round(hX + gap / 2)}px">${esc(ws.slice(0, best).join(" "))}</div>` +
      `<div class="behind-in side fit" data-g="bh${b.j}" data-maxw="${Math.round(leftRoom)}" style="top:${top}px;right:${Math.round(W - hX + gap / 2)}px">${esc(ws.slice(best).join(" "))}</div>`;
  } else inner = `<div class="behind-in mid fit" data-g="bh${b.j}" data-maxw="960" style="top:${top}px">${esc(b.text)}</div>`;
  html.push(clip(`bh${b.j}`, "behind", b.start, b.end, inner));
  html.push(`<video id="fg${b.j}" class="fg" src="assets/fg_${b.j}.webm" playsinline muted data-start="${b.a}" data-duration="${r3(b.z - b.a)}" data-track-index="2"></video>`);
}
html.push(`</div>`);

// hook title: compact white plate, rounded, 1-3 accent words
if (hook) {
  const lines = (hook.lines || [[{ t: hook.text || "" }]]).map((ln) => `<div class="hl">${ln.map((p) => `<span class="${p.acc ? "acc" : ""}">${esc(p.t)}</span>`).join(" ")}</div>`).join("");
  const top = hook.pos === "top" ? TOP_SAFE : (hook.top ?? 1010);
  html.push(clip("hook", "hookc", hook.start, hook.end, `<div class="plate fit" data-maxw="900" style="top:${top}px">${lines}</div>`));
}

// captions
for (const c of capClips) html.push(clip(`cap${c.k}`, `cap look-${LOOK}`, c.start, c.end, `<div class="cap-in">${capHtml(c.words)}</div>`));

// creative moments
let mk = 0;
// moments never cover the face: each one goes where the head is not, at its own moment (placeBox / textTop)
for (const m of E.moments || []) {
  const id = `m${mk++}`, d = m.dur || 1.2;
  if (m.type === "pop") html.push(clip(id, "mom pop", m.at, m.at + d, `<div class="pop-in fit" data-maxw="900" style="top:${textTop(m, 160)}px">${esc(m.text)}<i class="bar"></i></div>`));
  if (m.type === "count") html.push(clip(id, "mom count", m.at, m.at + d + 0.6, `<div class="count-in" style="top:${textTop(m, m.label ? 280 : 200)}px"><b data-from="${m.from || 0}" data-to="${m.to}" data-dec="${m.decimals || 0}">${m.from || 0}</b>${m.suffix ? `<span>${esc(m.suffix)}</span>` : ""}${m.label ? `<em>${esc(m.label)}</em>` : ""}</div>`));
  if (m.type === "step") html.push(clip(id, "mom step", m.at, m.at + d, `<div class="step-in" style="top:${textTop(m, 160)}px"><b>${esc(m.n)}</b><span>${esc(m.label || "")}</span></div>`));
  if (m.type === "flash") html.push(clip(id, "mom flash", m.at - 0.04, m.at + 0.2, `<div class="flash-in"></div>`));
  if (m.type === "logo") {
    const src = media(m.src), boxH = 230 + (m.label ? 72 : 0), s = placeBox(m, 230, boxH, 170), b = Math.round(230 * s.k);
    m._side = s.side;
    html.push(clip(id, "mom logo", m.at, m.at + d, `<div class="logo-in" style="top:${Math.round(s.top)}px;left:${Math.round(s.x + (s.w - b) / 2)}px;width:${b}px"><div class="badge" style="width:${b}px;height:${b}px;border-radius:${Math.round(b * 0.235)}px"><img src="${src}" alt=""></div>${m.label ? `<span>${esc(m.label)}</span>` : ""}</div>`));
  }
  if (m.type === "image") {
    const src = media(m.src), s = placeBox(m, 420, 340, 200), h = headAt(m), z = zones(h);
    const maxH = s.side === "left" || s.side === "right" ? Math.min(520, CHEST_FLOOR - s.top - 40) : s.side === "above" ? Math.max(200, z.above - 50) : Math.max(260, z.chest - 40);
    const place = s.side === "chest" ? `bottom:${H - CHEST_FLOOR}px;left:${W / 2 - 230}px;width:460px`
      : s.side === "above" ? `bottom:${H - z.aboveBottom}px;left:${s.x}px;width:${Math.round(s.w)}px` : `top:${Math.round(s.top)}px;left:${s.x}px;width:${Math.round(s.w)}px`;
    m._side = s.side;
    html.push(clip(id, "mom image", m.at, m.at + d, `<div class="img-in" style="${place}"><img src="${src}" alt="" style="max-height:${Math.round(maxH)}px">${m.caption ? `<span>${esc(m.caption)}</span>` : ""}</div>`));
  }
  if (m.type === "cutaway") {
    const src = media(m.src);
    if (isVideo(src)) html.push(`<video id="${id}" class="cutv" src="${src}" playsinline muted data-start="${r3(m.at)}" data-duration="${r3(d)}" data-track-index="3"></video>`);
    else html.push(clip(id, "mom cut", m.at, m.at + d, `<div class="cut-in"><img src="${src}" alt=""></div>`));
  }
  if (m.type === "lowerthird") html.push(clip(id, "mom lt", m.at, m.at + d, `<div class="lt-in" style="bottom:${(() => { const z = zones(headAt(m)); return z.chest >= 150 || z.above < 150 ? H - CHEST_FLOOR : Math.round(H - z.aboveBottom); })()}px"><i></i><div><b>${esc(m.title || "")}</b>${m.sub ? `<span>${esc(m.sub)}</span>` : ""}</div></div>`));
  m._id = id;
}
// every sound gets the first free audio track (two sounds never share a track while one is still playing)
const sfxLen = (n) => { try { return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(SFXD, `${n}.mp3`)], { encoding: "utf8" })) || 1; } catch { return 1; } };
const trackFree = [];
for (const s of sfxUsed) if (SFXD) {
  const len = sfxLen(s.name); let tr = trackFree.findIndex((end) => end <= s.at);
  if (tr < 0) { tr = trackFree.length; trackFree.push(0); }
  trackFree[tr] = s.at + len + 0.02;
  html.push(`<audio id="sfx${s.name.replace(/\W/g, "")}${Math.round(s.at * 1000)}" src="assets/sfx/${s.name}.mp3" data-start="${s.at}" data-duration="${r3(len)}" data-volume="${s.vol}" data-track-index="${10 + tr}"></audio>`);
}
if (E.music?.file) {
  copyFileSync(resolve(P, E.music.file), join(P, "assets", "music" + E.music.file.slice(E.music.file.lastIndexOf("."))));
  html.push(`<audio id="music" src="assets/music${E.music.file.slice(E.music.file.lastIndexOf("."))}" data-start="0" data-duration="${DUR}" data-volume="${E.music.vol ?? 0.1}" data-track-index="8"></audio>`);
}

// ---------- timeline ----------
const js = [];
js.push(`const tl = gsap.timeline({ paused: true });`);
js.push(`gsap.set("#cam", { scale: 1, transformOrigin: "${(face.x * 100).toFixed(1)}% ${(face.y * 100).toFixed(1)}%" });`);
for (const [t, s, d, ease] of cam) js.push(d ? `tl.to("#cam", { scale: ${s}, duration: ${r3(d)}, ease: "${ease || "power2.out"}" }, ${onFrame(t)});` : `tl.set("#cam", { scale: ${s} }, ${onFrame(t)});`);
if (hook) js.push(`tl.fromTo("#hook .plate", { scale: 0.55, opacity: 0, rotation: -3 }, { scale: 1, opacity: 1, rotation: 0, duration: 0.42, ease: "back.out(2.2)" }, ${r3(hook.start)});`,
  `tl.to("#hook .plate", { scale: 0.92, opacity: 0, duration: 0.14, ease: "power2.in" }, ${r3(hook.end - 0.14)});`);
for (const b of behind) js.push(`tl.fromTo("#bh${b.j} .behind-in", { yPercent: 55, opacity: 0, scale: 0.86 }, { yPercent: 0, opacity: 1, scale: 1, duration: 0.42, ease: "power4.out", stagger: 0.06 }, ${r3(b.start)});`,
  `tl.to("#bh${b.j} .behind-in", { yPercent: -12, opacity: 0, duration: 0.2, ease: "power2.in" }, ${r3(b.end - 0.2)});`);
for (const c of capClips) {
  js.push(`tl.fromTo("#cap${c.k} .cap-in", { y: 26, scale: 0.94, opacity: 0 }, { y: 0, scale: 1, opacity: 1, duration: 0.16, ease: "power3.out" }, ${r3(c.start)});`);
  if (LOOK === "pop") for (const w of c.words) js.push(`tl.set("#cap${c.k} [data-t='${r3(w.s)}']", { attr: { class: "w on${emph.has(w.i) ? " em" : ""}" } }, ${r3(Math.max(c.start, w.s - 0.03))});`);
  for (const w of c.words) if (emph.has(w.i)) js.push(`tl.fromTo("#cap${c.k} [data-t='${r3(w.s)}']", { scale: 1 }, { scale: 1.12, duration: 0.12, yoyo: true, repeat: 1, ease: "power2.out" }, ${r3(Math.max(c.start, w.s))});`);
}
for (const m of E.moments || []) {
  const id = m._id, d = m.dur || 1.2;
  if (m.type === "pop") js.push(`tl.fromTo("#${id} .pop-in", { scale: 0.6, rotation: -5, opacity: 0 }, { scale: 1, rotation: -2, opacity: 1, duration: 0.38, ease: "back.out(2.4)" }, ${r3(m.at)});`,
    `tl.fromTo("#${id} .bar", { scaleX: 0 }, { scaleX: 1, duration: 0.3, ease: "power3.out" }, ${r3(m.at + 0.12)});`,
    `tl.to("#${id} .pop-in", { scale: 0.9, opacity: 0, duration: 0.16, ease: "power2.in" }, ${r3(m.at + d - 0.16)});`);
  if (m.type === "count") js.push(`tl.fromTo("#${id} .count-in", { y: 40, opacity: 0 }, { y: 0, opacity: 1, duration: 0.3, ease: "power3.out" }, ${r3(m.at)});`,
    `(() => { const b = document.querySelector("#${id} b"); const o = { v: ${m.from || 0} }; tl.to(o, { v: ${m.to}, duration: ${r3(d)}, ease: "power2.out", onUpdate: () => { b.textContent = Number(o.v.toFixed(${m.decimals || 0})).toLocaleString("en-US"); } }, ${r3(m.at)}); })();`,
    `tl.to("#${id} .count-in", { opacity: 0, y: -20, duration: 0.18 }, ${r3(m.at + d + 0.42)});`);
  if (m.type === "step") js.push(`tl.fromTo("#${id} .step-in b", { scale: 0, rotation: -40 }, { scale: 1, rotation: 0, duration: 0.4, ease: "back.out(2.6)" }, ${r3(m.at)});`,
    `tl.fromTo("#${id} .step-in span", { x: 60, opacity: 0 }, { x: 0, opacity: 1, duration: 0.32, ease: "power3.out" }, ${r3(m.at + 0.1)});`,
    `tl.to("#${id} .step-in", { opacity: 0, duration: 0.16 }, ${r3(m.at + d - 0.16)});`);
  if (m.type === "flash") js.push(`tl.fromTo("#${id} .flash-in", { opacity: 0 }, { opacity: 0.7, duration: 0.05 }, ${r3(m.at - 0.04)});`, `tl.to("#${id} .flash-in", { opacity: 0, duration: 0.15 }, ${r3(m.at + 0.02)});`);
  if (m.type === "logo") js.push(`tl.fromTo("#${id} .badge", { scale: 0.3, rotation: -14, opacity: 0 }, { scale: 1, rotation: 0, opacity: 1, duration: 0.5, ease: "back.out(2.2)" }, ${r3(m.at)});`,
    `tl.fromTo("#${id} span", { y: 24, opacity: 0 }, { y: 0, opacity: 1, duration: 0.3, ease: "power3.out" }, ${r3(m.at + 0.15)});`,
    `tl.to("#${id} .logo-in", { y: -12, duration: ${r3(Math.max(0.3, d - 0.7))}, ease: "sine.inOut" }, ${r3(m.at + 0.5)});`,
    `tl.to("#${id} .logo-in", { scale: 0.8, opacity: 0, duration: 0.18, ease: "power2.in" }, ${r3(m.at + d - 0.18)});`);
  if (m.type === "image") { const dir = m._side === "left" ? -1 : m._side === "right" ? 1 : 0;
    js.push(`tl.fromTo("#${id} .img-in", { x: ${dir * 160}, y: ${dir ? 0 : 120}, rotation: ${dir ? dir * 10 : -8}, scale: 0.85, opacity: 0 }, { x: 0, y: 0, rotation: ${dir ? dir * 3 : -3}, scale: 1, opacity: 1, duration: 0.5, ease: "power3.out" }, ${r3(m.at)});`,
      `tl.to("#${id} .img-in", { rotation: ${dir ? dir * 1.5 : -1.5}, scale: 1.03, duration: ${r3(Math.max(0.3, d - 0.7))}, ease: "sine.inOut" }, ${r3(m.at + 0.5)});`,
      `tl.to("#${id} .img-in", { scale: 0.9, opacity: 0, duration: 0.18, ease: "power2.in" }, ${r3(m.at + d - 0.18)});`); }
  if (m.type === "cutaway") { const el = `#${id}${isVideo(m.src) ? "" : " .cut-in"}`;
    js.push(`tl.fromTo("${el}", { opacity: 0, scale: 1.0 }, { opacity: 1, duration: 0.1, ease: "none" }, ${r3(m.at)});`,
      `tl.fromTo("${el}", { scale: 1.0 }, { scale: 1.08, duration: ${r3(d)}, ease: "none", immediateRender: false }, ${r3(m.at)});`,
      `tl.to("${el}", { opacity: 0, duration: 0.1, ease: "none" }, ${r3(m.at + d - 0.1)});`); }
  if (m.type === "lowerthird") js.push(`tl.fromTo("#${id} .lt-in", { x: 260, opacity: 0 }, { x: 0, opacity: 1, duration: 0.45, ease: "power4.out" }, ${r3(m.at)});`,
    `tl.fromTo("#${id} .lt-in i", { scaleY: 0 }, { scaleY: 1, duration: 0.35, ease: "power3.out" }, ${r3(m.at + 0.08)});`,
    `tl.to("#${id} .lt-in", { x: 120, opacity: 0, duration: 0.22, ease: "power2.in" }, ${r3(m.at + d - 0.22)});`);
  if (m.type === "shake") { const seq = [[9, -6], [-8, 5], [6, 7], [-5, -4], [3, 2], [0, 0]]; seq.forEach(([x, y], k) => js.push(`tl.to("#shake", { x: ${x}, y: ${y}, duration: 0.05, ease: "none" }, ${r3(m.at + k * 0.05)});`)); }
}
js.push(`window.__timelines["main"] = tl;`);

const fitJs = `
function fitAll() {
  document.querySelectorAll(".fit").forEach((el) => {
    const max = Number(el.dataset.maxw) || 900; let fs = parseFloat(getComputedStyle(el).fontSize);
    while (el.scrollWidth > max && fs > 40) { fs -= 2; el.style.fontSize = fs + "px"; }
  });
  // the two halves of a split behind-text share one size (the smaller)
  const groups = {};
  document.querySelectorAll("[data-g]").forEach((el) => { const g = el.dataset.g; const fs = parseFloat(el.style.fontSize || getComputedStyle(el).fontSize); groups[g] = Math.min(groups[g] ?? 1e9, fs); });
  document.querySelectorAll("[data-g]").forEach((el) => { el.style.fontSize = groups[el.dataset.g] + "px"; });
  document.querySelectorAll(".cap-in").forEach((el) => {
    let fs = parseFloat(getComputedStyle(el).fontSize);
    while (el.getBoundingClientRect().height > fs * 2.5 && fs > 48) { fs -= 2; el.style.fontSize = fs + "px"; }
  });
}`;

const css = `
@font-face { font-family: "${fontName}"; src: url("assets/fonts/${fontFile}") format("truetype"); font-weight: ${fontRange}; }
html, body { margin: 0; background: #000; }
#root { position: relative; width: 100%; height: 100%; overflow: hidden; font-family: "${fontName}", sans-serif; direction: ${RTL ? "rtl" : "ltr"}; }
.cap .ltr { display: inline-block; direction: ltr; unicode-bidi: isolate; }
#shake { position: absolute; inset: 0; }
#cam { position: absolute; inset: 0; }
#cam video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.behind, .hookc, .cap, .mom { position: absolute; inset: 0; pointer-events: none; }
.behind-in { position: absolute; width: max-content; text-align: center;
  font-weight: ${HEAVY}; font-size: 230px; line-height: .95; color: #fff; letter-spacing: -2px; white-space: nowrap;
  text-shadow: 0 12px 44px rgba(0,0,0,.32); }
.behind-in.mid { left: 0; right: 0; margin: 0 auto; max-width: 960px; }
.plate { position: absolute; left: 0; right: 0; margin: 0 auto; width: max-content; max-width: 900px; background: #fff; color: #111;
  border-radius: 26px; padding: 16px 32px 20px; text-align: center; font-weight: ${HEAVY}; font-size: 86px; line-height: 1.06;
  box-shadow: 0 16px 44px rgba(0,0,0,.28); white-space: nowrap; }
.plate .acc { color: ${ACC}; }
.cap-in { position: absolute; left: 0; right: 0; bottom: ${H - CAP_BOTTOM}px; margin: 0 auto; width: max-content; max-width: ${CAP_MAXW}px;
  text-align: center; unicode-bidi: isolate; font-weight: ${CAPW}; font-size: ${Math.round(76 * Math.min(1.25, Math.max(0.8, E.caption_scale || 1)))}px; line-height: 1.12; color: #fff; }
.cap .w { display: inline-block; }
.look-clean .cap-in { -webkit-text-stroke: 7px rgba(10,10,14,.92); paint-order: stroke fill; text-shadow: 0 5px 0 rgba(0,0,0,.28), 0 12px 30px rgba(0,0,0,.35); }
.look-clean .em { color: ${ACC}; }
.look-box .cap-in { background: #fff; color: #111; border-radius: 22px; padding: 10px 26px 14px; box-shadow: 0 12px 34px rgba(0,0,0,.25); }
.look-box .em { color: ${ACC}; }
.look-pop .cap-in { -webkit-text-stroke: 7px rgba(10,10,14,.92); paint-order: stroke fill; text-shadow: 0 10px 28px rgba(0,0,0,.35); }
.look-pop .w { color: rgba(255,255,255,.55); }
.look-pop .w.on { color: #fff; }
.look-pop .w.on.em, .look-pop .w.em.on { color: ${ACC}; }
.pop-in { position: absolute; left: 0; right: 0; margin: 0 auto; width: max-content; max-width: 900px; text-align: center; white-space: nowrap;
  font-weight: ${HEAVY}; font-size: 128px; line-height: 1; color: #fff; -webkit-text-stroke: 8px rgba(10,10,14,.9); paint-order: stroke fill;
  text-shadow: 0 14px 40px rgba(0,0,0,.35); padding-bottom: 26px; }
.pop-in .bar { position: absolute; left: 6%; right: 6%; bottom: 0; height: 16px; border-radius: 8px; background: ${ACC}; transform-origin: 100% 50%; }
.count-in { position: absolute; left: 0; right: 0; margin: 0 auto; width: max-content; text-align: center; direction: ltr; color: #fff;
  font-weight: ${HEAVY}; line-height: 1; -webkit-text-stroke: 8px rgba(10,10,14,.9); paint-order: stroke fill; text-shadow: 0 14px 40px rgba(0,0,0,.35); }
.count-in b { font-size: 190px; font-weight: ${HEAVY}; }
.count-in span { font-size: 150px; color: ${ACC}; }
.count-in em { display: block; direction: rtl; font-style: normal; font-size: 64px; margin-top: 8px; }
.step-in { position: absolute; right: 110px; display: flex; align-items: center; gap: 26px; direction: rtl; }
.step-in b { width: 150px; height: 150px; border-radius: 50%; background: ${ACC}; color: #fff; display: grid; place-items: center;
  font-size: 96px; font-weight: ${HEAVY}; box-shadow: 0 14px 36px rgba(0,0,0,.3); }
.step-in span { font-size: 84px; font-weight: ${HEAVY}; color: #fff; white-space: nowrap; -webkit-text-stroke: 7px rgba(10,10,14,.9); paint-order: stroke fill; text-shadow: 0 12px 32px rgba(0,0,0,.35); }
.flash-in { position: absolute; inset: 0; background: #fff; opacity: 0; }
.mom.cut, .cutv { z-index: 1; } .cap, .hookc, .mom:not(.cut) { z-index: 2; }
.cut-in { position: absolute; inset: 0; overflow: hidden; }
.cut-in img, .cutv { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.cut-in::after { content: ""; position: absolute; inset: 0; background: linear-gradient(to top, rgba(0,0,0,.45), rgba(0,0,0,0) 38%); }
.logo-in { position: absolute; width: 230px; display: flex; flex-direction: column; align-items: center; gap: 14px; }
.logo-in .badge { width: 230px; height: 230px; border-radius: 54px; background: rgba(255,255,255,.97); display: grid; place-items: center;
  box-shadow: 0 26px 60px rgba(0,0,0,.35), inset 0 0 0 1px rgba(0,0,0,.06); }
.logo-in .badge img { width: 64%; height: 64%; object-fit: contain; }
.logo-in span { white-space: nowrap; font-weight: ${HEAVY}; font-size: 48px; color: #fff; -webkit-text-stroke: 6px rgba(10,10,14,.9); paint-order: stroke fill; text-shadow: 0 8px 24px rgba(0,0,0,.35); }
.img-in { position: absolute; display: flex; flex-direction: column; align-items: center; }
.img-in img { display: block; width: 100%; object-fit: cover; border-radius: 28px; border: 8px solid #fff; box-sizing: border-box;
  box-shadow: 0 28px 70px rgba(0,0,0,.4); background: #fff; }
.img-in span { margin-top: -26px; background: ${ACC}; color: #fff; border-radius: 16px; padding: 8px 22px 12px; font-weight: ${HEAVY}; font-size: 46px; white-space: nowrap;
  box-shadow: 0 12px 30px rgba(0,0,0,.3); }
.lt-in { position: absolute; right: 90px; display: flex; align-items: stretch; gap: 0; direction: rtl; }
.lt-in i { width: 14px; border-radius: 7px; background: ${ACC}; transform-origin: 50% 100%; margin-left: 16px; }
.lt-in div { background: #fff; border-radius: 22px; padding: 16px 30px 20px; box-shadow: 0 18px 44px rgba(0,0,0,.3); }
.lt-in b { display: block; font-size: 60px; font-weight: ${HEAVY}; color: #111; line-height: 1.1; white-space: nowrap; }
.lt-in span { display: block; font-size: 40px; font-weight: 500; color: #555; white-space: nowrap; }
`;

const doc = `<!doctype html>
<html lang="${LANG}" dir="${RTL ? "rtl" : "ltr"}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=${W}, height=${H}" />
<script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
<style>${css}</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-width="${W}" data-height="${H}" data-duration="${DUR}">
<div id="shake">
${html.join("\n")}
</div>
</div>
<script>
${fitJs}
document.fonts.ready.then(() => {
fitAll();
${js.join("\n")}
});
</script>
</body>
</html>
`;
writeFileSync(join(P, "index.html"), doc);
const summary = { pages: capClips.length, cuts: cuts.length, camera_moves: cam.length, behind: behind.length, moments: (E.moments || []).length, sfx: SFXD ? sfxUsed.length : 0, look: LOOK, font: fontName };
writeFileSync(join(P, "work", "build.json"), JSON.stringify({ ...summary, captions: capClips.map((c) => ({ t: c.start, text: c.words.map((w) => w.w).join(" ") })), sfx: sfxUsed }, null, 1));
console.log(JSON.stringify(summary));
