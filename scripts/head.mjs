// social-edit head: where is the head in a cutout (a PNG or one frame with an alpha channel)?
//
// A bounding box of "the top of the person" is wrong whenever a hand is up next to the head (very common:
// pointing, counting on fingers). So this follows the body instead: find the torso centre low in the frame,
// then walk up that column. The head is the opaque run that contains the column, above the neck.
// Returns { x, w, top } in output pixels (W x H), or null when there is no person.

import { execFileSync } from "node:child_process";

const SW = 270, SH = 480; // measure on a small copy: fast, and precise enough (4 px per sample)

const gray = (file, extraArgs, frames) => execFileSync("ffmpeg", ["-v", "error", ...extraArgs, "-i", file, ...(frames ? ["-frames:v", String(frames)] : []),
  "-vf", `alphaextract,scale=${SW}:${SH}:flags=area`, "-f", "rawvideo", "-pix_fmt", "gray", "-"], { maxBuffer: 1 << 27 });

// one still (PNG with alpha, or one frame of a webm: pass ["-c:v", "libvpx-vp9", "-ss", t] as extraArgs)
export function headFromCutout(file, W, H, extraArgs = []) {
  const buf = gray(file, extraArgs, 1);
  return buf.length < SW * SH ? null : measure(buf, 0, W, H);
}
// every frame of a cutout video (webm with alpha), in order
export function headsFromVideo(file, W, H) {
  const buf = gray(file, ["-c:v", "libvpx-vp9"], 0), n = Math.floor(buf.length / (SW * SH));
  return Array.from({ length: n }, (_, k) => measure(buf, k * SW * SH, W, H));
}

function measure(buf, off, W, H) {
  const on = (x, y) => buf[off + y * SW + x] > 128;
  // the run of opaque pixels on row y that contains column cx (null if cx is transparent there)
  const runAt = (y, cx) => {
    if (cx < 0 || cx >= SW || !on(cx, y)) return null;
    let a = cx, b = cx; while (a > 0 && on(a - 1, y)) a--; while (b < SW - 1 && on(b + 1, y)) b++;
    return [a, b];
  };
  // top of the person and the torso centre (widest run around 70% of the way down the visible body)
  let top = -1; for (let y = 0; y < SH && top < 0; y++) for (let x = 0; x < SW; x++) if (on(x, y)) { top = y; break; }
  if (top < 0) return null;
  const chestY = Math.min(SH - 1, Math.round(top + (SH - top) * 0.45));
  let best = null; for (let x = 0, a = -1; x <= SW; x++) {
    const o = x < SW && on(x, chestY);
    if (o && a < 0) a = x; if (!o && a >= 0) { if (!best || x - a > best[1] - best[0]) best = [a, x - 1]; a = -1; }
  }
  if (!best) return null;
  let cx = Math.round((best[0] + best[1]) / 2);
  // walk up from the chest; follow the run's centre so a leaning head is still tracked
  const rows = []; let y = chestY;
  for (; y >= 0; y--) { const r = runAt(y, cx); if (!r) break; rows.push([y, r[0], r[1]]); cx = Math.round((r[0] + r[1]) / 2); }
  const headTop = y + 1;
  // head rows: a first guess from the crown (median width of the top rows), then every row from the crown down
  // to about the chin (~1.1 head-widths). The 85th percentile of those widths is the full head, ears and jaw
  // included; a hand that touches the face for a moment widens only a few rows.
  const widthOf = ([, a, b]) => b - a + 1, pct = (arr, q) => arr.slice().sort((p, r) => p - r)[Math.floor((arr.length - 1) * q)];
  const crown = rows.filter(([yy]) => yy <= headTop + SH * 0.05);
  if (!crown.length) return null;
  const w0 = pct(crown.map(widthOf), 0.5);
  const headRows = rows.filter(([yy]) => yy <= headTop + w0 * 1.1);
  const w = pct(headRows.map(widthOf), 0.85), c = pct(headRows.map(([, a, b]) => (a + b) / 2), 0.5);
  const kx = W / SW, ky = H / SH;
  return { x: Math.round(c * kx), w: Math.round(Math.min(w * kx, W * 0.45)), top: Math.round(headTop * ky) };
}
