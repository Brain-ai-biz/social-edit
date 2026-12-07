#!/usr/bin/env node
// social-edit finish: render -> loudness to -14 LUFS -> a QA sheet you actually look at.
//
//   node finish.mjs <project-dir> [--draft]
//
// Writes <project>/final.mp4 and <project>/qa/sheet.jpg + qa/report.json.
// --draft renders at standard quality (faster) for a first look; the default is delivery quality.
//
// The QA sheet holds a frame at the hook, around every behind-text window, every creative moment and a few
// cuts, with the Instagram safe-zone lines drawn on it (y 310 and 1240). Look at it before you hand the
// video over: a word cut by the edge, text on the face or a caption under the line is a failed delivery.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { npxRun, npxSpawn } from "./npx.mjs";

const P = resolve(process.argv[2] || ".");
const DRAFT = process.argv.includes("--draft");
const say = (m) => process.stderr.write(m + "\n");
const env = { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1" };
const rd = (f) => JSON.parse(readFileSync(join(P, f), "utf8"));
const info = rd("work/info.json"), E = rd("edit.json");
const DUR = info.duration;
const r2 = (x) => Math.round(x * 100) / 100;

// 1. lint must have zero errors
const lint = npxSpawn(["hyperframes", "lint"], { cwd: P, encoding: "utf8" });
if (lint.status !== 0 || lint.error || /✗/.test((lint.stdout || "") + (lint.stderr || ""))) { console.error(String(lint.error || "") + ((lint.stdout || "") + (lint.stderr || "")).split("\n").filter((l) => /✗|error/i.test(l)).join("\n")); console.error("Lint errors: fix them before rendering."); process.exit(2); }

// 2. render
mkdirSync(join(P, "work"), { recursive: true });
const raw = join(P, "work", "render.mp4");
const fresh = existsSync(raw) && statSync(raw).mtimeMs > statSync(join(P, "index.html")).mtimeMs && !process.argv.includes("--force");
if (fresh) say("1/3 render is newer than index.html, reusing it (--force renders again)");
else say(`1/3 rendering (${DRAFT ? "draft" : "delivery"} quality, ${DUR.toFixed(1)} s of video)`);
if (!fresh) npxRun(["hyperframes", "render", "-o", raw, "-q", DRAFT ? "draft" : "delivery", "-f", String(info.fps || 30)], { cwd: P, stdio: ["ignore", "ignore", "inherit"] });

// 3. loudness: two-pass loudnorm to -14 LUFS integrated, -1 dBTP (what Instagram/TikTok/YouTube play at)
say("2/3 loudness to -14 LUFS");
const measure = (f, extra = "") => {
  const err = spawnSync("ffmpeg", ["-hide_banner", "-i", f, "-af", `loudnorm=I=-14:TP=-1:LRA=11${extra}:print_format=json`, "-f", "null", "-"], { encoding: "utf8" }).stderr;
  return JSON.parse(err.slice(err.lastIndexOf("{"), err.lastIndexOf("}") + 1));
};
const m1 = measure(raw);
const final = join(P, "final.mp4");
execFileSync("ffmpeg", ["-v", "error", "-y", "-i", raw, "-c:v", "copy", "-af",
  `loudnorm=I=-14:TP=-1:LRA=11:measured_I=${m1.input_i}:measured_TP=${m1.input_tp}:measured_LRA=${m1.input_lra}:measured_thresh=${m1.input_thresh}:offset=${m1.target_offset}:linear=true`,
  "-ar", "48000", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", final]);
const m2 = measure(final);

// 4. QA frames: hook, behind windows, moments, first cuts, end
say("3/3 QA sheet");
// by priority: hook, behind-text, every moment, the end, then cuts while there is room (16 frames at most)
const picked = [];
const add = (t) => { t = r2(t); if (t > 0.05 && t < DUR - 0.05 && !picked.some((x) => Math.abs(x - t) < 0.2) && picked.length < 16) picked.push(t); };
if (E.hook) add((E.hook.start + E.hook.end) / 2);
for (const b of E.behind || []) add(b.start + 0.45);
for (const m of E.moments || []) add(m.at + Math.min(0.5, (m.dur || 1.2) / 2));
add(DUR - 0.4);
for (const c of info.cut_points || []) add(c + 0.25);
const ts = picked.sort((a, b) => a - b);
const qa = join(P, "qa"); rmSync(qa, { recursive: true, force: true }); mkdirSync(qa, { recursive: true });
ts.forEach((t, k) => {
  execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(t), "-i", final, "-frames:v", "1", "-vf",
    // cyan lines = the safe zone (drawtext is left out on purpose: many ffmpeg builds ship without it)
    "drawbox=x=0:y=310:w=iw:h=4:color=0x22d3ee@0.9:t=fill,drawbox=x=0:y=1240:w=iw:h=4:color=0x22d3ee@0.9:t=fill",
    join(qa, `f${String(k).padStart(2, "0")}.png`)]);
});
const cols = Math.min(4, ts.length), rows = Math.ceil(ts.length / cols);
execFileSync("ffmpeg", ["-v", "error", "-y", "-start_number", "0", "-i", join(qa, "f%02d.png"), "-vf", `scale=360:640,tile=${cols}x${rows}:padding=8:color=0x111111`, "-frames:v", "1", join(qa, "sheet.jpg")]);

const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", final], { encoding: "utf8" }));
const v = probe.streams.find((s) => s.codec_type === "video");
const report = {
  file: final, duration: r2(Number(probe.format.duration)), size_mb: r2(Number(probe.format.size) / 1e6),
  video: `${v.width}x${v.height} ${v.r_frame_rate} ${v.codec_name}`,
  loudness: { lufs: Number(m2.input_i), true_peak: Number(m2.input_tp), target: -14 },
  qa_sheet: join(qa, "sheet.jpg"), qa_times: ts, qa_layout: `${cols} per row, left to right = qa_times in order`,
  ok: v.width === 1080 && v.height === 1920 && Math.abs(Number(m2.input_i) + 14) <= 1 && Number(m2.input_tp) <= -0.8,
};
writeFileSync(join(qa, "report.json"), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
if (!report.ok) say("CHECK: size or loudness is off target, see report.json");
