// Run npx the same way on Mac, Linux and Windows.
// On Windows npx is a .cmd file: it needs a shell, and a shell needs every argument with a space quoted.
import { execFileSync, spawnSync } from "node:child_process";

const WIN = process.platform === "win32";
const q = (a) => (WIN && /[\s"&^|<>]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a));
const withEnv = (o = {}) => ({ ...o, shell: WIN, env: { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1", ...(o.env || {}) } });

// One tested HyperFrames version for everyone, so a new release never changes how an edit looks overnight.
export const HF = "hyperframes@0.10.20";
const pin = (args) => (args[0] === "hyperframes" ? [HF, ...args.slice(1)] : args);
export const npxRun = (args, o) => execFileSync("npx", ["-y", ...pin(args)].map(q), withEnv(o));
export const npxSpawn = (args, o) => spawnSync("npx", ["-y", ...pin(args)].map(q), withEnv(o));
