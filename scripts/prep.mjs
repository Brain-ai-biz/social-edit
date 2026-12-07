#!/usr/bin/env node
// social-edit prep: raw clip -> clean vertical cut + Hebrew word timings + where the face is.
//
//   node prep.mjs <input-video> [--out <project-dir>] [--keep-pauses] [--lang he]
//
// Writes into <project-dir> (default: ./<clip-name>-edit):
//   assets/video.mp4   1080x1920, 30 fps, silences removed (cuts land only inside real silence)
//   work/words.json    [{w, s, e}] word timings on the CUT timeline (ivrit-ai model, DTW aligned)
//   work/cuts.json     the kept source ranges + every cut point on the output timeline
//   work/info.json     duration, cut points, face position, transcript text
//
// Rules baked in (do not loosen them, they came from real mistakes):
// - Never cut on transcript word times (whisper ends words early and the cut eats the last letter).
//   Cut only inside a real silence: silencedetect -30 dB / 0.25 s, keep 0.12 s after it starts and
//   0.06 s before it ends.
// - Never speed the whole clip up to make it feel faster. Pace comes from cuts and visuals.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { HE_MODEL, whisperBin } from "./doctor.mjs";
import { headFromCutout } from "./head.mjs";
import { npxRun } from "./npx.mjs";

const FPS = 30, W = 1080, H = 1920;
const SIL_DB = -30, SIL_MIN = 0.25, KEEP_AFTER = 0.12, KEEP_BEFORE = 0.06;
const DTW_LAG = 0.13; // ivrit large-v3-turbo DTW times land ~130 ms late, measured against Scribe and silence edges
const UPPER = new Set(["ai", "mcp", "api", "gpt", "ui", "ux", "seo", "crm", "pdf", "ceo", "llm", "sdk", "cli", "url", "ios", "pc"]);

const argv = process.argv.slice(2);
const input = argv.find((a) => !a.startsWith("--"));
if (!input || !existsSync(input)) { console.error("usage: node prep.mjs <input-video> [--out dir] [--keep-pauses]"); process.exit(2); }
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const OUT = resolve(opt("--out", `${basename(input, extname(input))}-edit`));
const KEEP_PAUSES = argv.includes("--keep-pauses");
mkdirSync(join(OUT, "assets"), { recursive: true });
mkdirSync(join(OUT, "work"), { recursive: true });
const work = (f) => join(OUT, "work", f);
const say = (m) => process.stderr.write(m + "\n");

function ff(args) { execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args], { stdio: ["ignore", "inherit", "inherit"] }); }
function ffStderr(args) { return spawnSync("ffmpeg", ["-hide_banner", ...args], { encoding: "utf8", maxBuffer: 64 << 20 }).stderr || ""; }
function probe(file) {
  const j = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file], { encoding: "utf8" }));
  return { dur: Number(j.format.duration), v: j.streams.find((s) => s.codec_type === "video"), a: j.streams.find((s) => s.codec_type === "audio") };
}
const fr = (t) => Math.round(t * FPS) / FPS;

// 1. normalize: honour phone rotation, fill 9:16, constant 30 fps, clean audio track.
say("1/4 normalizing to 1080x1920 @ 30 fps");
const src = probe(input);
if (!src.a) { console.error("The clip has no audio track. This skill edits talking videos."); process.exit(3); }
const norm = work("norm.mp4");
ff(["-i", input, "-vf", `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS}`,
  "-c:v", "libx264", "-preset", "medium", "-crf", "15", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2", norm]);
const n = probe(norm);
const wasLandscape = (() => { const w = Number(src.v.width), h = Number(src.v.height); const rot = Math.abs(Number(src.v.side_data_list?.find((d) => d.rotation != null)?.rotation || 0)); return Math.abs(rot) % 180 === 90 ? h > w : w > h; })();

// 2. silences -> keep ranges (cuts only inside silence)
say("2/4 finding real silences");
let keep = [[0, n.dur]];
const silences = [];
if (!KEEP_PAUSES) {
  const log = ffStderr(["-i", norm, "-af", `silencedetect=noise=${SIL_DB}dB:d=${SIL_MIN}`, "-f", "null", "-"]);
  let s = null;
  for (const line of log.split("\n")) {
    const a = line.match(/silence_start: (-?[\d.]+)/); if (a) s = Math.max(0, Number(a[1]));
    const b = line.match(/silence_end: ([\d.]+)/); if (b && s != null) { silences.push([s, Number(b[1])]); s = null; }
  }
  if (s != null) silences.push([s, n.dur]);
  const remove = [];
  for (const [a, b] of silences) {
    const lead = a <= 0.05, tail = b >= n.dur - 0.05;
    let r0 = lead ? 0 : a + KEEP_AFTER, r1 = tail ? n.dur : b - (lead ? 0.1 : KEEP_BEFORE);
    r0 = Math.ceil(r0 * FPS) / FPS; r1 = Math.floor(r1 * FPS) / FPS; // quantize inward, into the silence
    if (tail) r0 = Math.ceil((a + 0.15) * FPS) / FPS;
    if (r1 - r0 >= 2 / FPS) remove.push([r0, r1]);
  }
  keep = []; let t = 0;
  for (const [a, b] of remove) { if (a - t > 1 / FPS) keep.push([t, a]); t = b; }
  if (n.dur - t > 1 / FPS) keep.push([t, n.dur]);
}

// 3. render the cut (5 ms audio fades at every edge so no click)
say(`3/4 cutting: ${keep.length} kept pieces, ${(n.dur - keep.reduce((x, [a, b]) => x + b - a, 0)).toFixed(1)} s of silence removed`);
const video = join(OUT, "assets", "video.mp4");
if (keep.length === 1 && keep[0][0] === 0 && Math.abs(keep[0][1] - n.dur) < 1e-3) {
  ff(["-i", norm, "-c", "copy", video]);
} else {
  const parts = keep.map(([a, b], i) => {
    const d = (b - a).toFixed(4), fo = Math.max(0, b - a - 0.005).toFixed(4);
    return `[0:v]trim=${a.toFixed(4)}:${b.toFixed(4)},setpts=PTS-STARTPTS[v${i}];` +
      `[0:a]atrim=${a.toFixed(4)}:${b.toFixed(4)},asetpts=PTS-STARTPTS,afade=t=in:d=0.005,afade=t=out:st=${fo}:d=0.005[a${i}]`;
  }).join(";");
  const cat = keep.map((_, i) => `[v${i}][a${i}]`).join("") + `concat=n=${keep.length}:v=1:a=1[v][a]`;
  ff(["-i", norm, "-filter_complex", `${parts};${cat}`, "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-preset", "medium", "-crf", "15", "-pix_fmt", "yuv420p", "-r", String(FPS),
    "-c:a", "aac", "-b:a", "256k", "-ar", "48000", video]);
}
const cutDur = probe(video).dur;
const cutPoints = []; let acc = 0;
keep.forEach(([a, b], i) => { acc += b - a; if (i < keep.length - 1) cutPoints.push(fr(acc)); });
writeFileSync(work("cuts.json"), JSON.stringify({ fps: FPS, keep, cut_points: cutPoints, silences }, null, 1));

// 4. transcribe the CUT audio with the Hebrew model, word timing from DTW
say("4/4 transcribing (ivrit-ai Hebrew model, local)");
const bin = whisperBin();
if (!bin || !existsSync(HE_MODEL)) { console.error("Hebrew transcription is not set up. Run: node doctor.mjs (and --install after the user agrees)."); process.exit(4); }
const wav = work("audio16.wav");
ff(["-i", video, "-vn", "-ac", "1", "-ar", "16000", wav]);
const lang = opt("--lang", "he");
try {
  execFileSync(bin, ["-m", HE_MODEL, "-f", wav, "-l", lang, "-nfa", "-dtw", "large.v3.turbo", "-ojf", "-of", work("whisper"), "-np"], { stdio: ["ignore", "ignore", "pipe"] });
} catch (e) {
  console.error(String(e.stderr || e.message).split("\n").slice(-8).join("\n"));
  console.error("Transcription failed. If it mentions an unknown option (-nfa / -dtw), whisper.cpp is too old: update it (brew upgrade whisper-cpp).");
  process.exit(5);
}
const tr = JSON.parse(readFileSync(work("whisper.json"), "utf8"));
const words = [];
for (const seg of tr.transcription || []) {
  let first = true;
  for (const t of seg.tokens || []) {
    const tx = t.text || "";
    if (/^\[_|^<\|/.test(tx.trim()) || !tx.trim()) continue;
    const st = (t.t_dtw != null && t.t_dtw >= 0 ? t.t_dtw : t.offsets?.from / 10) / 100;
    const punct = /^[.,!?;:…"'״׳)\]]+$/.test(tx.trim());
    if (punct && !words.length) continue; // a transcript that starts with punctuation
    if (!punct && (tx.startsWith(" ") || first || !words.length)) words.push({ w: tx.trim(), s: st });
    else words[words.length - 1].w += tx.trim();
    first = false;
  }
}
for (let i = 0; i < words.length; i++) {
  const w = words[i];
  w.s = Math.max(0, +(w.s - DTW_LAG).toFixed(3));
  const bare = w.w.replace(/[^\p{L}\p{N}]/gu, "");
  if (UPPER.has(bare.toLowerCase()) && /^[a-z]+$/i.test(bare)) w.w = w.w.replace(bare, bare.toUpperCase());
}
for (let i = 0; i < words.length; i++) words[i].e = +(i + 1 < words.length ? Math.min(words[i + 1].s, words[i].s + 1.2) : Math.min(cutDur, words[i].s + 0.8)).toFixed(3);
writeFileSync(work("words.json"), JSON.stringify(words, null, 0));
// the same words, one per line with their index and start time: what edit.json points at (emphasis, fix_index, drop_words)
writeFileSync(work("transcript.txt"), words.map((w, i) => `${i}\t${w.s.toFixed(2)}\t${w.w}`).join("\n") + "\n");

// face position: one cutout of a middle frame -> alpha bbox -> head estimate
let face = { x: 0.5, y: 0.33, top: 0.12, w: 0.24 };
try {
  const png = work("mid.png"), cut = work("mid_fg.png");
  ff(["-ss", String(cutDur / 2), "-i", video, "-frames:v", "1", png]);
  npxRun(["hyperframes", "remove-background", png, "-o", cut], { stdio: ["ignore", "ignore", "pipe"] });
  // follow the body up to the head, so a hand raised next to the head is not counted as head (head.mjs)
  const h = headFromCutout(cut, W, H);
  if (h) face = { x: +(h.x / W).toFixed(3), y: +((h.top + h.w * 0.6) / H).toFixed(3), top: +(h.top / H).toFixed(3), w: +(h.w / W).toFixed(3) };
  rmSync(png);
} catch { say("   (face position: using the default, the cutout step failed)"); }

const info = {
  lang, source: resolve(input), duration: +cutDur.toFixed(3), source_duration: +n.dur.toFixed(3), fps: FPS, width: W, height: H,
  was_landscape: wasLandscape, cut_points: cutPoints, face, words: words.length,
  text: words.map((w) => w.w).join(" "),
};
writeFileSync(work("info.json"), JSON.stringify(info, null, 1));
rmSync(norm); rmSync(wav);
console.log(JSON.stringify({ project: OUT, duration: info.duration, removed_s: +(n.dur - cutDur).toFixed(2), cuts: cutPoints.length, words: words.length, face, was_landscape: wasLandscape }, null, 1));
if (wasLandscape) say("NOTE: the clip was horizontal and got center-cropped to 9:16. Check the framing in the first snapshot.");
