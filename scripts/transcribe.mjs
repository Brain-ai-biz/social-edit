// social-edit transcribe: words with start times from the local Hebrew model (ivrit-ai on whisper.cpp, DTW timing).
// Used by prep.mjs (the whole clip) and trim.mjs (a few seconds around each junction, to check and refresh them).
//
//   transcribeWords(video, { tmpBase, lang, start, dur }) -> [{ w, s }]   (s in seconds on the video's timeline)
// Throws with whisper's own error text when the transcription fails.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { HE_MODEL, whisperBin } from "./doctor.mjs";

export const DTW_LAG = 0.13; // ivrit large-v3-turbo DTW times land ~130 ms late, measured against Scribe and silence edges
const UPPER = new Set(["ai", "mcp", "api", "gpt", "ui", "ux", "seo", "crm", "pdf", "ceo", "llm", "sdk", "cli", "url", "ios", "pc"]);

export function transcribeWords(video, { tmpBase, lang = "he", start = 0, dur = null } = {}) {
  const bin = whisperBin();
  if (!bin) throw new Error("whisper.cpp is not installed. Run: node doctor.mjs");
  const wav = `${tmpBase}.wav`;
  execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...(start ? ["-ss", String(start)] : []), "-i", video,
    ...(dur ? ["-t", String(dur)] : []), "-vn", "-ac", "1", "-ar", "16000", wav], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    execFileSync(bin, ["-m", HE_MODEL, "-f", wav, "-l", lang, "-nfa", "-dtw", "large.v3.turbo", "-ojf", "-of", tmpBase, "-np"], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (e) {
    throw new Error(String(e.stderr || e.message).split("\n").slice(-8).join("\n") +
      "\nIf it mentions an unknown option (-nfa / -dtw), whisper.cpp is too old: update it (brew upgrade whisper-cpp).");
  }
  const tr = JSON.parse(readFileSync(`${tmpBase}.json`, "utf8"));
  if (start) { rmSync(wav, { force: true }); rmSync(`${tmpBase}.json`, { force: true }); }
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
  for (const w of words) {
    w.s = Math.max(0, +(w.s - DTW_LAG + start).toFixed(3));
    const bare = w.w.replace(/[^\p{L}\p{N}]/gu, "");
    if (UPPER.has(bare.toLowerCase()) && /^[a-z]+$/i.test(bare)) w.w = w.w.replace(bare, bare.toUpperCase());
  }
  return words;
}

// Line up the transcript's words and the words heard again (same text = same word), then look at the stretch
// between two lined-up words that holds the junction. If the new listen hears MORE words there, the transcript
// had lost some (a merged repeat): take the new words for that stretch. Otherwise keep the transcript; a short
// window hears less well than the whole clip, and a word heard differently is fixed with fix_index after the
// junction text is read.
export function mergeHeard(all, fresh, j, inA, inB) {
  const bare = (x) => x.w.replace(/[^\p{L}\p{N}]/gu, "");
  const old = all.filter((w) => w.s >= inA && w.s < inB);
  const L = Array.from({ length: old.length + 1 }, () => new Array(fresh.length + 1).fill(0));
  for (let p = old.length - 1; p >= 0; p--) for (let q = fresh.length - 1; q >= 0; q--)
    L[p][q] = bare(old[p]) === bare(fresh[q]) ? L[p + 1][q + 1] + 1 : Math.max(L[p + 1][q], L[p][q + 1]);
  const pairs = []; for (let p = 0, q = 0; p < old.length && q < fresh.length;) {
    if (bare(old[p]) === bare(fresh[q])) { pairs.push([p, q]); p++; q++; } else if (L[p + 1][q] >= L[p][q + 1]) p++; else q++;
  }
  const anchors = [[-1, -1], ...pairs, [old.length, fresh.length]];
  for (let k = 0; k + 1 < anchors.length; k++) {
    const [p0, q0] = anchors[k], [p1, q1] = anchors[k + 1];
    const lo = p0 >= 0 ? old[p0].s : inA, hi = p1 < old.length ? old[p1].s : inB;
    if (!(j > lo && j <= hi)) continue;
    const o = old.slice(p0 + 1, p1), f = fresh.slice(q0 + 1, q1);
    if (f.length > o.length) return [...all.filter((w) => !o.includes(w)), ...f].sort((x, y) => x.s - y.s);
    return all;
  }
  return all;
}

// Whisper works in 30 s windows and sometimes drops a whole phrase at a window seam (measured: 8 spoken words
// missing at 27.7-30.2 s, no error). Find every stretch where there is speech but no word starts for over 1 s,
// listen to it again on its own, and merge what is heard (mergeHeard). Returns { words, filled: [{at, text}] }.
export function fillHoles(video, words, { tmpBase, lang = "he", dur }) {
  const log = spawnSync("ffmpeg", ["-hide_banner", "-i", video, "-vn", "-af", "silencedetect=noise=-30dB:d=0.25", "-f", "null", "-"], { encoding: "utf8", maxBuffer: 64 << 20 }).stderr || "";
  const quiet = []; let q0 = null;
  for (const line of log.split("\n")) {
    const a = line.match(/silence_start: (-?[\d.]+)/); if (a) q0 = Math.max(0, Number(a[1]));
    const b = line.match(/silence_end: ([\d.]+)/); if (b && q0 != null) { quiet.push([q0, Number(b[1])]); q0 = null; }
  }
  if (q0 != null) quiet.push([q0, dur]);
  const loud = (a, b) => (b - a) - quiet.reduce((acc, [x, y]) => acc + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);
  const edges = [0, ...words.map((w) => w.s), dur], filled = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    // a word lasts well under a second, so speech that runs on past 0.8 s after the last word start is unheard
    const a = edges[k] + (k ? 0.8 : 0), b = edges[k + 1] - 0.1;
    if (b - a < 0.4 || loud(a, b) < 0.4) continue;
    const A = Math.max(0, a - 1.5), B = Math.min(dur, b + 1.5), mid = (a + b) / 2;
    try {
      const fresh = transcribeWords(video, { tmpBase, lang, start: A, dur: B - A }).filter((w) => w.s >= A + 0.3 && w.s < B - 0.3);
      const merged = mergeHeard(words, fresh, mid, A + 0.3, B - 0.3);
      if (merged !== words) { words = merged; filled.push({ at: +mid.toFixed(2), text: words.filter((w) => w.s >= A && w.s < B).map((w) => w.w).join(" ") }); }
    } catch { /* keep what we have; the transcript is read before the plan anyway */ }
  }
  return { words, filled };
}
