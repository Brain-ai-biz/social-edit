// social-edit cut: the one ffmpeg filter that joins kept pieces of a clip (used by prep.mjs and trim.mjs).
//
// Pieces are cut by FRAME NUMBER, not by time. Cutting video by time (trim=a:b) lets ffmpeg round each piece
// edge to a neighbouring frame, a different way for every piece, so the real cuts drift away from the computed
// ones (measured: up to 5 frames late after a dozen pieces). Every zoom flip, sound and caption that sits on a
// cut would then land a few frames before the picture jumps. Audio is cut to the exact same frame edges.
//
//   joinFilter(keep, fps) -> { filter, cuts, dur }
//     keep: [[startSec, endSec], ...] on the input's timeline (any times; they are snapped to frames here)
//     filter: for -filter_complex, outputs [v] and [a]
//     cuts:  every join on the output timeline, in seconds, exact to the frame
//     dur:   output duration in seconds

export function joinFilter(keep, fps) {
  const pieces = keep.map(([a, b]) => [Math.round(a * fps), Math.round(b * fps)]).filter(([a, b]) => b > a);
  const parts = pieces.map(([a, b], i) => {
    const s = (a / fps).toFixed(6), e = (b / fps).toFixed(6), fo = Math.max(0, (b - a) / fps - 0.005).toFixed(6);
    return `[0:v]trim=start_frame=${a}:end_frame=${b},setpts=PTS-STARTPTS[v${i}];` +
      `[0:a]atrim=start=${s}:end=${e},asetpts=PTS-STARTPTS,afade=t=in:d=0.005,afade=t=out:st=${fo}:d=0.005[a${i}]`;
  }).join(";");
  const filter = `${parts};` + pieces.map((_, i) => `[v${i}][a${i}]`).join("") + `concat=n=${pieces.length}:v=1:a=1[v][a]`;
  const cuts = []; let n = 0;
  pieces.forEach(([a, b], i) => { n += b - a; if (i < pieces.length - 1) cuts.push(+(n / fps).toFixed(4)); });
  return { filter, cuts, dur: n / fps };
}
