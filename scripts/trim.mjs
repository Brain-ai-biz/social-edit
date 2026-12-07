#!/usr/bin/env node
// social-edit trim: remove retakes, false starts and anything else, by word numbers. Run it BEFORE writing edit.json.
//
//   node trim.mjs <project-dir> --words 85-92[,110-113]     (numbers from work/transcript.txt, inclusive)
//   node trim.mjs <project-dir> --time 35.6-39.3             (seconds on the current video)
//   node trim.mjs <project-dir> --undo                        (back to the video before the first trim)
//
// Each edge of a removed range snaps to the nearest real gap in the sound (within 0.35 s), so no word is clipped.
// Updates assets/video.mp4, work/words.json, work/transcript.txt and work/info.json (duration, cut points).

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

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
const quiet = [];
{
  const log = spawnSync("ffmpeg", ["-hide_banner", "-i", video, "-af", "silencedetect=noise=-32dB:d=0.06", "-f", "null", "-"], { encoding: "utf8" }).stderr || "";
  let s = null;
  for (const line of log.split("\n")) {
    const a = line.match(/silence_start: (-?[\d.]+)/); if (a) s = Math.max(0, Number(a[1]));
    const b = line.match(/silence_end: ([\d.]+)/); if (b && s != null) { quiet.push((s + Number(b[1])) / 2); s = null; }
  }
}
const snap = (t) => { let best = t, d = 0.35; for (const q of quiet) if (Math.abs(q - t) < d) { d = Math.abs(q - t); best = q; } return best; };
ranges = ranges.map(([a, b]) => [a <= 0.05 ? 0 : fr(snap(a)), b >= DUR - 0.05 ? DUR : fr(snap(b))]).filter(([a, b]) => b - a >= 2 / FPS).sort((x, y) => x[0] - y[0]);
if (!ranges.length) { console.error("Nothing to remove."); process.exit(2); }

// keep = everything outside the ranges
const keep = []; let t = 0;
for (const [a, b] of ranges) { if (a - t > 1 / FPS) keep.push([t, a]); t = Math.max(t, b); }
if (DUR - t > 1 / FPS) keep.push([t, DUR]);

if (!existsSync(backup)) { copyFileSync(video, backup); writeFileSync(work("trim_before.json"), JSON.stringify({ words, info })); }
const tmp = work("trim_tmp.mp4");
const parts = keep.map(([a, b], i) => `[0:v]trim=${a.toFixed(4)}:${b.toFixed(4)},setpts=PTS-STARTPTS[v${i}];` +
  `[0:a]atrim=${a.toFixed(4)}:${b.toFixed(4)},asetpts=PTS-STARTPTS,afade=t=in:d=0.005,afade=t=out:st=${Math.max(0, b - a - 0.005).toFixed(4)}:d=0.005[a${i}]`).join(";");
const cat = keep.map((_, i) => `[v${i}][a${i}]`).join("") + `concat=n=${keep.length}:v=1:a=1[v][a]`;
ff(["-i", video, "-filter_complex", `${parts};${cat}`, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "medium", "-crf", "15",
  "-pix_fmt", "yuv420p", "-r", String(FPS), "-c:a", "aac", "-b:a", "256k", "-ar", "48000", tmp]);
copyFileSync(tmp, video);

// move every time onto the new timeline
const removedBefore = (x) => ranges.reduce((acc, [a, b]) => acc + (x >= b ? b - a : x > a ? x - a : 0), 0);
const inside = (x) => ranges.some(([a, b]) => x >= a && x < b);
words = words.filter((w) => !inside(w.s)).map((w) => ({ ...w, s: +(w.s - removedBefore(w.s)).toFixed(3), e: +(w.e - removedBefore(w.e)).toFixed(3) }));
const newDur = +keep.reduce((acc, [a, b]) => acc + b - a, 0).toFixed(3);
const cuts = new Set((info.cut_points || []).filter((c) => !inside(c)).map((c) => fr(c - removedBefore(c))));
let acc = 0; keep.forEach(([a, b], i) => { acc += b - a; if (i < keep.length - 1) cuts.add(fr(acc)); });
info.cut_points = [...cuts].filter((c) => c > 0 && c < newDur).sort((a, b) => a - b);
info.duration = newDur; info.words = words.length; info.text = words.map((w) => w.w).join(" ");
writeFileSync(work("words.json"), JSON.stringify(words));
writeFileSync(work("info.json"), JSON.stringify(info, null, 1));
writeTranscript(words);
console.log(JSON.stringify({ removed: ranges.map(([a, b]) => [+a.toFixed(2), +b.toFixed(2)]), removed_s: +(DUR - newDur).toFixed(2), duration: newDur, words: words.length, undo: "node trim.mjs <project-dir> --undo" }));
