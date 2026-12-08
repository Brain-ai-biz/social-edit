#!/usr/bin/env node
// social-edit doctor: checks every tool the skill needs, and installs what is missing
// only when called with --install (the agent asks the user first).
// Mac: Homebrew. Windows: winget, plus a pinned whisper.cpp build checked against its sha256. Linux: the fix lines.
//
//   node doctor.mjs            -> report, exit 0 when ready, 1 when something is missing
//   node doctor.mjs --install  -> install the missing pieces it can install by itself
//   node doctor.mjs --json     -> machine-readable report
//
// Nothing here needs an API key. The Hebrew model (~1.6 GB) downloads once to ~/.social-edit/models.

import { HOME, WIN, WIN_BIN, viaShell } from "./env.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, createWriteStream, createReadStream, renameSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, platform } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { HF } from "./npx.mjs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

export { HOME };
export const MODEL_DIR = join(HOME, "models");
export const HE_MODEL = join(MODEL_DIR, "ggml-ivrit-large-v3-turbo.bin");
const HE_MODEL_URL = "https://huggingface.co/ivrit-ai/whisper-large-v3-turbo-ggml/resolve/main/ggml-model.bin";
const HE_MODEL_MIN_BYTES = 1_500_000_000;

const args = new Set(process.argv.slice(2));
const OS = platform(); // darwin | win32 | linux

const winget = (id) => ["winget", ["install", "--id", id, "-e", "--accept-source-agreements", "--accept-package-agreements"]];
const WINGET_ALREADY = new Set([0x8a15002b, 0x8a150061]); // already installed / no newer version: not a failure
const hasWinget = () => WIN && has("winget", ["--version"]);

// whisper.cpp for Windows: one pinned build from the official releases, verified byte for byte before it runs.
// The x64 build uses OpenBLAS (faster on CPU). Both need the Microsoft Visual C++ runtime (installed if missing).
const WHISPER_TAG = "b5907";
const WHISPER_WIN = {
  x64: { file: "whisper-blas-bin-x64.zip", sha256: "98a4691eb23a3a2afe91b0773bea5b2b4bcd5e7432a49e588724e84268711f11", vcredist: "Microsoft.VCRedist.2015+.x64" },
  arm64: { file: "whisper-bin-win-cpu-arm64.zip", sha256: "4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd", vcredist: "Microsoft.VCRedist.2015+.arm64" },
};

// Non-interactive: user-level (-g), only for Claude Code, every HyperFrames skill, no prompts (a prompt would hang inside an agent).
const HF_INSTALL = ["npx", ["-y", "skills", "add", "heygen-com/hyperframes", "-g", "-y", "-a", "claude-code", "--skill", "*"]];

// Exit code 0 only: through a shell, a missing command still prints to stderr ("not recognized"), so output is no proof.
function has(cmd, probe = ["--version"]) {
  const [c, a, shell] = viaShell(cmd, probe);
  return spawnSync(c, a, { encoding: "utf8", shell }).status === 0;
}

const whisperRuns = (bin) => {
  const r = spawnSync(bin, ["--help"], { encoding: "utf8" }); // an .exe needs no shell, also on Windows
  return !r.error && /dtw/.test((r.stdout || "") + (r.stderr || ""));
};
const WIN_WHISPER = join(WIN_BIN, "whisper-cli.exe");

export function whisperBin() {
  if (WIN && existsSync(WIN_WHISPER) && whisperRuns(WIN_WHISPER)) return WIN_WHISPER;
  for (const c of ["whisper-cli", "whisper-cpp", "main"]) if (whisperRuns(c)) return c;
  if (!WIN) for (const p of ["/opt/homebrew/bin/whisper-cli", "/usr/local/bin/whisper-cli"]) if (existsSync(p)) return p;
  return null;
}

function nodeOk() {
  const major = Number(process.versions.node.split(".")[0]);
  return { ok: major >= 22, detail: `Node ${process.versions.node}`, fix: "Install Node 22 or newer from https://nodejs.org",
    auto: hasWinget() ? winget("OpenJS.NodeJS.LTS") : null };
}

function ffmpegOk() {
  const ok = has("ffmpeg", ["-version"]) && has("ffprobe", ["-version"]);
  const fix = OS === "darwin" ? "brew install ffmpeg" : WIN ? "winget install Gyan.FFmpeg (no winget: install App Installer from the Microsoft Store)" : "sudo apt install ffmpeg";
  const auto = OS === "darwin" && has("brew") ? ["brew", ["install", "ffmpeg"]] : hasWinget() ? winget("Gyan.FFmpeg") : null;
  return { ok, detail: ok ? "ffmpeg + ffprobe" : "missing", fix, auto };
}

function hyperframesOk() {
  // --no-install: the CHECK never downloads anything; only --install (after the user agrees) does
  const [c, a, shell] = viaShell("npx", ["--no-install", HF, "--version"]);
  const r = spawnSync(c, a, { encoding: "utf8", shell, env: { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1" } });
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
  if (bin) return { ok: true, detail: `whisper.cpp (${bin})` };
  if (WIN) {
    const pick = WHISPER_WIN[process.arch];
    const stuck = existsSync(WIN_WHISPER); // unpacked but does not start: the Visual C++ runtime is missing
    return { ok: false, detail: stuck ? "whisper.cpp is here, but Windows is missing the Visual C++ runtime" : "whisper.cpp not found",
      fix: !pick ? `no prebuilt whisper.cpp for ${process.arch}: see reference/setup.md`
        : stuck ? "node doctor.mjs --install (installs the Microsoft Visual C++ runtime; Windows asks for permission)"
        : `node doctor.mjs --install (downloads whisper.cpp ${WHISPER_TAG}, ~${pick.file.includes("blas") ? 22 : 5} MB, from github.com/ggml-org)`,
      auto: pick ? "whisper-win" : null };
  }
  const fix = OS === "darwin" ? "brew install whisper-cpp" : "install whisper.cpp and put whisper-cli on PATH: see reference/setup.md";
  return { ok: false, detail: "whisper.cpp not found", fix, auto: OS === "darwin" && has("brew") ? ["brew", ["install", "whisper-cpp"]] : null };
}

const sha256 = (file) => new Promise((ok, bad) => {
  const h = createHash("sha256");
  createReadStream(file).on("data", (c) => h.update(c)).on("end", () => ok(h.digest("hex"))).on("error", bad);
});

async function installWhisperWin() {
  const pick = WHISPER_WIN[process.arch];
  if (!existsSync(WIN_WHISPER)) {
    const dir = join(HOME, "bin"), zip = join(dir, pick.file);
    mkdirSync(dir, { recursive: true });
    const url = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_TAG}/${pick.file}`;
    process.stderr.write(`Downloading whisper.cpp ${WHISPER_TAG} (${pick.file}) from github.com/ggml-org ...\n`);
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) throw new Error(`whisper.cpp download failed: HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(zip));
    const got = await sha256(zip);
    if (got !== pick.sha256) { rmSync(zip, { force: true }); throw new Error(`whisper.cpp download does not match its checksum (${got}); nothing was unpacked`); }
    // Windows' own tar.exe reads zip files. Not the tar of Git Bash, which does not.
    const tar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    execFileSync(existsSync(tar) ? tar : "tar", ["-xf", zip, "-C", dir], { stdio: "inherit" });
    rmSync(zip, { force: true });
  }
  if (whisperRuns(WIN_WHISPER)) return;
  if (!hasWinget()) throw new Error("whisper.cpp needs the Microsoft Visual C++ runtime: https://aka.ms/vs/17/release/vc_redist.x64.exe");
  process.stderr.write("Installing the Microsoft Visual C++ runtime (Windows may ask for permission) ...\n");
  const [c, a, shell] = viaShell(...winget(pick.vcredist));
  try { execFileSync(c, a, { stdio: "inherit", shell }); } catch (e) { if (!WINGET_ALREADY.has(e.status >>> 0)) throw e; }
  if (!whisperRuns(WIN_WHISPER)) throw new Error("whisper.cpp still does not start after the Visual C++ runtime install");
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
      if (r.auto === "whisper-win") { await installWhisperWin(); continue; }
      const [cmd, a] = r.auto;
      if (name === "sound_effects" && rep.hyperframes.auto && !rep.hyperframes.ok) continue; // same install as hyperframes
      process.stderr.write(`Installing ${name}: ${cmd} ${a.join(" ")}\n`);
      const [c, ca, shell] = viaShell(cmd, a);
      try { execFileSync(c, ca, { stdio: "inherit", shell }); }
      catch (e) { if (!(WIN && cmd === "winget" && WINGET_ALREADY.has(e.status >>> 0))) throw e; }
    }
    rep = report();
  }
  const ready = Object.values(rep).every((r) => r.ok);
  if (args.has("--json")) {
    console.log(JSON.stringify({ ready, os: OS, arch: process.arch, checks: rep }, null, 2));
  } else {
    for (const [name, r] of Object.entries(rep)) console.log(`${r.ok ? "OK  " : "MISS"} ${name.padEnd(13)} ${r.detail}${r.ok ? "" : `\n      fix: ${r.fix}`}`);
    console.log(ready ? "\nREADY" : "\nNOT READY (run with --install after the user agrees, or follow the fix lines)");
  }
  process.exit(ready ? 0 : 1);
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === resolvePath(process.argv[1])) main().catch((e) => { console.error(e.message); process.exit(2); });
