// Run npx the same way on Mac, Linux and Windows.
// On Windows npx is a .cmd file: it needs a shell, and a shell needs every argument with a space quoted.
import { execFileSync, spawnSync } from "node:child_process";

import { viaShell } from "./env.mjs";

const withEnv = (o = {}) => ({ ...o, env: { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1", ...(o.env || {}) } });

// One tested HyperFrames version for everyone, so a new release never changes how an edit looks overnight.
export const HF = "hyperframes@0.10.20";
const pin = (args) => (args[0] === "hyperframes" ? [HF, ...args.slice(1)] : args);
const go = (fn) => (args, o) => { const [c, a, shell] = viaShell("npx", ["-y", ...pin(args)]); return fn(c, a, { ...withEnv(o), shell }); };
export const npxRun = go(execFileSync);
export const npxSpawn = go(spawnSync);
