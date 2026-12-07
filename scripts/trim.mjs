#!/usr/bin/env node
// social-edit trim: remove retakes, false starts and anything else, by word numbers. Run it BEFORE writing edit.json.
//
//   node trim.mjs <project-dir> --words 85-92[,110-113]     (numbers from work/transcript.txt, inclusive)
//   node trim.mjs <project-dir> --time 35.6-39.3             (seconds on the current video)
//   node trim.mjs <project-dir> --undo                        (back to the video before the first trim)
//
// Each edge of a removed range snaps to the nearest real gap in the sound (within 0.35 s), so no word is clipped.
// Updates assets/video.mp4, work/words.json, work/transcript.txt and work/info.json (duration, cut points).
// Then listens again around each junction (the local model) and prints what is heard there: read it.

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { transcribeWords, mergeHeard } from "./transcribe.mjs";
import { joinFilter } from "./cut.mjs";

const P = resolve(process.argv[2] || ".");
const argv = process.argv.slice(3);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const work = (f) => join(P, "work", f);
const video = join(P, "assets", "video.mp4"), backup = work("video_before_trim.mp4");
const rd = (f) => JSON.parse(readFileSync(f, "utf8"));
const info = rd(work("info.json")), FPS = info.fps || 30;
const ff = (a) => execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...a], { stdio: ["ignore", "inherit", "inherit"] });
const fr = (t) => Math.round(t * FPS) / FPS;
const writeTranscript = (ws) => writeFileSync(work("transcript.txt"), ws.map((w, i) => `${i}\t${w.s.toFixed(2)}\t${w.w}`).join("\n") + "\n");

if (argv.includes("--undo")) {
  if (!existsSync(backup)) { console.error("Nothing to undo: no trim was made."); process.exit(2); }
  const before = rd(work("trim_before.json"));
  copyFileSync(backup, video);
  writeFileSync(work("words.json"), JSON.stringify(before.words));
  writeFileSync(work("info.json"), JSON.stringify(before.info, null, 1));
  writeTranscript(before.words);
  console.log(JSON.stringify({ undone: true, duration: before.info.duration }));
  process.exit(0);
}

let words = rd(work("words.json"));
const DUR = info.duration;
let ranges = [];
if (opt("--words")) {
  for (const part of opt("--words").split(",")) {
    const [a, b = a] = part.split("-").map(Number);
    if (!(a >= 0 && b >= a && b < words.length)) { console.error(`Bad word range ${part} (the transcript has words 0-${words.length - 1}).`); process.exit(2); }
    ranges.push([Math.max(0, words[a].s - 0.05), b + 1 < words.length ? words[b + 1].s - 0.05 : DUR]);
  }
} else if (opt("--time")) {
  for (const part of opt("--time").split(",")) { const [a, b] = part.split("-").map(Number); ranges.push([a, b]); }
} else { console.error("usage: node trim.mjs <project-dir> --words 85-92 | --time 35.6-39.3 | --undo"); process.exit(2); }

// snap each edge to the middle of the nearest quiet gap
const quiet = [], quietSpans = [];
{
  const log = spawnSync("ffmpeg", ["-hide_banner", "-i", video, "-af", "silencedetect=noise=-32dB:d=0.06", "-f", "null", "-"], { encoding: "utf8" }).stderr || "";
  let s = null;
  for (const line of log.split("\n")) {
    const a = line.match(/silence_start: (-?[\d.]+)/); if (a) s = Math.max(0, Number(a[1]));
    const b = line.match(/silence_end: ([\d.]+)/); if (b && s != null) { quiet.push((s + Number(b[1])) / 2); quietSpans.push([s, Number(b[1])]); s = null; }
  }
}
// an existing cut a few frames away wins: otherwise a sliver of 2-3 frames is left between that cut and the
// new junction, and it plays as a flicker
const oldCuts = info.cut_points || [];
const snap = (t) => {
  // (only when moving the edge there never takes a sound with it: the whole stretch between the two is one
  // silence, or the cut sits in silence and no word starts between them)
  const quietOver = (x, y) => quietSpans.some(([a, b]) => x >= a - 0.01 && y <= b + 0.01);
  for (const c of oldCuts) if (Math.abs(c - t) <= 0.25 && (quietOver(Math.min(c, t), Math.max(c, t)) ||
    (quietOver(c, c) && !words.some((w) => w.s > Math.min(c, t) && w.s < Math.max(c, t))))) return c;
  let best = t, d = 0.35; for (const q of quiet) if (Math.abs(q - t) < d) { d = Math.abs(q - t); best = q; } return best;
};
ranges = ranges.map(([a, b]) => [a <= 0.05 ? 0 : fr(snap(a)), b >= DUR - 0.05 ? DUR : fr(snap(b))]).filter(([a, b]) => b - a >= 2 / FPS).sort((x, y) => x[0] - y[0]);
if (!ranges.length) { console.error("Nothing to remove."); process.exit(2); }

// keep = everything outside the ranges
const keep = []; let t = 0;
for (const [a, b] of ranges) { if (a - t > 1 / FPS) keep.push([t, a]); t = Math.max(t, b); }
if (DUR - t > 1 / FPS) keep.push([t, DUR]);

if (!existsSync(backup)) { copyFileSync(video, backup); writeFileSync(work("trim_before.json"), JSON.stringify({ words, info })); }
const tmp = work("trim_tmp.mp4");
const { filter } = joinFilter(keep, FPS);
ff(["-i", video, "-filter_complex", filter, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "medium", "-crf", "15",
  "-pix_fmt", "yuv420p", "-r", String(FPS), "-c:a", "aac", "-b:a", "256k", "-ar", "48000", tmp]);
copyFileSync(tmp, video);

// move every time onto the new timeline
const removedBefore = (x) => ranges.reduce((acc, [a, b]) => acc + (x >= b ? b - a : x > a ? x - a : 0), 0);
const inside = (x) => ranges.some(([a, b]) => x >= a && x < b);
words = words.filter((w) => !inside(w.s)).map((w) => ({ ...w, s: +(w.s - removedBefore(w.s)).toFixed(3), e: +(w.e - removedBefore(w.e)).toFixed(3) }));
const newDur = +keep.reduce((acc, [a, b]) => acc + b - a, 0).toFixed(3);

// Listen again around every junction. The transcript can merge a repeated phrase into one ("go here, go here"
// becomes one "go here"), so a cut through it can leave sound with no words. Words heard there now fill that
// hole, and the junction text is printed for a check by ear.
const junctions = joinFilter(keep, FPS).cuts;
const heard = [];
for (const j of junctions) {
  const A = Math.max(0, j - 2.6), B = Math.min(newDur, j + 2.6), inA = A + (A > 0 ? 0.6 : 0), inB = B - (B < newDur ? 0.6 : 0);
  try {
    const fresh = transcribeWords(video, { tmpBase: work("junction"), lang: info.lang || "he", start: A, dur: B - A }).filter((w) => w.s >= inA && w.s < inB);
    words = mergeHeard(words, fresh, j, inA, inB);
    heard.push({ at: j, text: words.filter((w) => w.s >= j - 2.2 && w.s < j + 2.2).map((w) => w.w).join(" ") });
  } catch (e) { heard.push({ at: j, text: null, note: "could not listen again: " + String(e.message).split("\n")[0] }); }
}
// a junction sits in silence, so no word starts in the last moment before it: a start there is a timing error of
// the short listen (measured ~0.1 s early). Put it on the junction, so its caption changes with the picture.
for (const j of junctions) for (const w of words) if (w.s >= j - 0.15 && w.s < j) w.s = +(j + 0.03).toFixed(3);
for (let i = 0; i < words.length; i++) words[i].e = +(i + 1 < words.length ? Math.min(words[i + 1].s, words[i].s + 1.2) : Math.min(newDur, words[i].s + 0.8)).toFixed(3);
const cuts = new Set((info.cut_points || []).filter((c) => !inside(c)).map((c) => fr(c - removedBefore(c))));
let acc = 0; keep.forEach(([a, b], i) => { acc += b - a; if (i < keep.length - 1) cuts.add(fr(acc)); });
info.cut_points = [...cuts].filter((c) => c > 0 && c < newDur).sort((a, b) => a - b);
info.duration = newDur; info.words = words.length; info.text = words.map((w) => w.w).join(" ");
writeFileSync(work("words.json"), JSON.stringify(words));
writeFileSync(work("info.json"), JSON.stringify(info, null, 1));
writeTranscript(words);
console.log(JSON.stringify({ removed: ranges.map(([a, b]) => [+a.toFixed(2), +b.toFixed(2)]), removed_s: +(DUR - newDur).toFixed(2), duration: newDur, words: words.length,
  junctions: heard, check: "read every junction text: it must be whole words and one take only", undo: "node trim.mjs <project-dir> --undo" }, null, 1));
