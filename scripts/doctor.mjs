#!/usr/bin/env node
// social-edit doctor: checks every tool the skill needs, and installs what is missing
// only when called with --install (the agent asks the user first).
//
//   node doctor.mjs            -> report, exit 0 when ready, 1 when something is missing
//   node doctor.mjs --install  -> install the missing pieces it can install by itself
//   node doctor.mjs --json     -> machine-readable report
//
// Nothing here needs an API key. The Hebrew model (~1.6 GB) downloads once to ~/.social-edit/models.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, createWriteStream, renameSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { HF } from "./npx.mjs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

export const HOME = process.env.SOCIAL_EDIT_HOME || join(homedir(), ".social-edit");
export const MODEL_DIR = join(HOME, "models");
export const HE_MODEL = join(MODEL_DIR, "ggml-ivrit-large-v3-turbo.bin");
const HE_MODEL_URL = "https://huggingface.co/ivrit-ai/whisper-large-v3-turbo-ggml/resolve/main/ggml-model.bin";
const HE_MODEL_MIN_BYTES = 1_500_000_000;

const args = new Set(process.argv.slice(2));
const OS = platform(); // darwin | win32 | linux

// Non-interactive: user-level (-g), only for Claude Code, every HyperFrames skill, no prompts (a prompt would hang inside an agent).
const HF_INSTALL = ["npx", ["-y", "skills", "add", "heygen-com/hyperframes", "-g", "-y", "-a", "claude-code", "--skill", "*"]];

function has(cmd, probe = ["--version"]) {
  const r = spawnSync(cmd, probe, { encoding: "utf8", shell: OS === "win32" });
  return r.status === 0 || (r.stdout || r.stderr || "").length > 0 && r.error == null;
}

export function whisperBin() {
  for (const c of ["whisper-cli", "whisper-cpp", "main"]) {
    const r = spawnSync(c, ["--help"], { encoding: "utf8", shell: OS === "win32" });
    if (!r.error && /dtw/.test((r.stdout || "") + (r.stderr || ""))) return c;
  }
  for (const p of ["/opt/homebrew/bin/whisper-cli", "/usr/local/bin/whisper-cli"]) if (existsSync(p)) return p;
  return null;
}

function nodeOk() {
  const major = Number(process.versions.node.split(".")[0]);
  return { ok: major >= 22, detail: `Node ${process.versions.node}`, fix: "Install Node 22 or newer from https://nodejs.org" };
}

function ffmpegOk() {
  const ok = has("ffmpeg", ["-version"]) && has("ffprobe", ["-version"]);
  const fix = OS === "darwin" ? "brew install ffmpeg" : OS === "win32" ? "winget install Gyan.FFmpeg" : "sudo apt install ffmpeg";
  return { ok, detail: ok ? "ffmpeg + ffprobe" : "missing", fix, auto: OS === "darwin" && has("brew") ? ["brew", ["install", "ffmpeg"]] : null };
}

function hyperframesOk() {
  // --no-install: the CHECK never downloads anything; only --install (after the user agrees) does
  const r = spawnSync("npx", ["--no-install", HF, "--version"], { encoding: "utf8", shell: OS === "win32", env: { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1" } });
  const v = (r.stdout || "").trim().split("\n").pop();
  const ok = r.status === 0 && /^\d+\.\d+/.test(v || "");
  return { ok, detail: ok ? `HyperFrames ${v}` : "not reachable through npx", fix: `npx -y ${HF} --version`, auto: ["npx", ["-y", HF, "--version"]] };
}

// The sound-effect library ships inside the official HyperFrames skills (media-use), Pixabay licence.
export function sfxDir() {
  const roots = [join(homedir(), ".claude", "skills"), join(homedir(), ".agents", "skills"), join(process.cwd(), ".claude", "skills"), join(process.cwd(), ".agents", "skills")];
  for (const r of roots) { const d = join(r, "media-use", "audio", "assets", "sfx"); if (existsSync(join(d, "manifest.json"))) return d; }
  return null;
}
function sfxOk() {
  const d = sfxDir();
  return { ok: !!d, detail: d ? "sound effects (HyperFrames library)" : "sound-effect library not found", fix: "npx skills add heygen-com/hyperframes -g -a claude-code", auto: HF_INSTALL };
}

function whisperOk() {
  const bin = whisperBin();
  const fix = OS === "darwin" ? "brew install whisper-cpp" : "install whisper.cpp and put whisper-cli on PATH: see reference/setup.md";
  return { ok: !!bin, detail: bin ? `whisper.cpp (${bin})` : "whisper.cpp not found", fix, auto: OS === "darwin" && has("brew") ? ["brew", ["install", "whisper-cpp"]] : null };
}

function modelOk() {
  const ok = existsSync(HE_MODEL) && statSync(HE_MODEL).size > HE_MODEL_MIN_BYTES;
  return { ok, detail: ok ? `Hebrew model (ivrit-ai, ${(statSync(HE_MODEL).size / 1e9).toFixed(2)} GB)` : "Hebrew model not downloaded (~1.6 GB, once)", fix: `download ${HE_MODEL_URL}`, auto: "model" };
}

async function downloadModel() {
  mkdirSync(MODEL_DIR, { recursive: true });
  const tmp = HE_MODEL + ".part";
  process.stderr.write(`Downloading the Hebrew model (ivrit-ai, Apache-2.0) to ${HE_MODEL} ...\n`);
  const res = await fetch(HE_MODEL_URL, { redirect: "follow" });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length")) || 0;
  let got = 0, last = 0;
  const body = Readable.fromWeb(res.body);
  body.on("data", (c) => {
    got += c.length;
    if (total && got - last > 80e6) { last = got; process.stderr.write(`  ${(100 * got / total).toFixed(0)}%\n`); }
  });
  await pipeline(body, createWriteStream(tmp));
  renameSync(tmp, HE_MODEL);
}

export function report() {
  return {
    node: nodeOk(),
    ffmpeg: ffmpegOk(),
    hyperframes: hyperframesOk(),
    sound_effects: sfxOk(),
    whisper: whisperOk(),
    hebrew_model: modelOk(),
  };
}

async function main() {
  let rep = report();
  if (args.has("--install")) {
    for (const [name, r] of Object.entries(rep)) {
      if (r.ok || !r.auto) continue;
      if (r.auto === "model") { await downloadModel(); continue; }
      const [cmd, a] = r.auto;
      if (name === "sound_effects" && rep.hyperframes.auto && !rep.hyperframes.ok) continue; // same install as hyperframes
      process.stderr.write(`Installing ${name}: ${cmd} ${a.join(" ")}\n`);
      execFileSync(cmd, a, { stdio: "inherit", shell: OS === "win32" });
    }
    rep = report();
  }
  const ready = Object.values(rep).every((r) => r.ok);
  if (args.has("--json")) {
    console.log(JSON.stringify({ ready, os: OS, checks: rep }, null, 2));
  } else {
    for (const [name, r] of Object.entries(rep)) console.log(`${r.ok ? "OK  " : "MISS"} ${name.padEnd(13)} ${r.detail}${r.ok ? "" : `\n      fix: ${r.fix}`}`);
    console.log(ready ? "\nREADY" : "\nNOT READY (run with --install after the user agrees, or follow the fix lines)");
  }
  process.exit(ready ? 0 : 1);
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === resolvePath(process.argv[1])) main().catch((e) => { console.error(e.message); process.exit(2); });
