// social-edit env: where the skill keeps its own files, and a PATH that finds tools installed a moment ago.
//
// On Windows a fresh winget install (ffmpeg, Node) or the whisper.cpp zip lands on the user's PATH only for
// terminals opened afterwards, and Claude's terminal is already open. Every script imports this file first
// (through doctor.mjs or npx.mjs), so the new tools are found right away, without restarting anything.

import { existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join, delimiter } from "node:path";

export const WIN = platform() === "win32";

// Windows runs .cmd tools (npx) and app aliases (winget) through cmd.exe. A shell gets ONE command line with every
// argument that has a space or a special character quoted, never an args array (Node 24 warns and does not escape it).
export const q = (a) => (WIN && /[\s"&^|<>]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a));
export const viaShell = (cmd, args) => (WIN ? [[cmd, ...args].map(q).join(" "), [], true] : [cmd, args, false]);

export const HOME = process.env.SOCIAL_EDIT_HOME || join(homedir(), ".social-edit");
export const WIN_BIN = join(HOME, "bin", "Release"); // whisper-cli.exe from the pinned whisper.cpp zip

if (WIN) {
  const local = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
  const programs = process.env.ProgramFiles || "C:\\Program Files";
  const extra = [
    join(local, "Microsoft", "WinGet", "Links"),   // winget portable packages, user scope (ffmpeg, ffprobe)
    join(programs, "WinGet", "Links"),             // the same, machine scope
    join(programs, "nodejs"),                      // Node LTS (MSI)
    WIN_BIN,
  ];
  const cur = (process.env.PATH || "").split(delimiter).filter(Boolean);
  const low = new Set(cur.map((p) => p.toLowerCase()));
  process.env.PATH = [...cur, ...extra.filter((p) => existsSync(p) && !low.has(p.toLowerCase()))].join(delimiter);
}
