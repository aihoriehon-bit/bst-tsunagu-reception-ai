import { frameLifetime } from './camera-region.mjs?v=20260915-auto-region-1';

const centerX = b => b.originX + b.width / 2;
const centerY = b => b.originY + b.height / 2;

function overlap(a, b) {
  const w = Math.max(0, Math.min(a.originX + a.width, b.originX + b.width) - Math.max(a.originX, b.originX));
  const h = Math.max(0, Math.min(a.originY + a.height, b.originY + b.height) - Math.max(a.originY, b.originY));
  return w * h / (a.width * a.height + b.width * b.height - w * h);
}

function faceAtHead(face, body) {
  const x = (centerX(face) - body.originX) / body.width;
  const y = (centerY(face) - body.originY) / body.height;
  return x >= .1 && x <= .9 && y >= -.04 && y <= .57
    && face.width <= body.width * 1.05 && face.height <= body.height * .8 && face.height >= body.height * .065;
}

// Ignore a jump or back-and-forth box jitter. Look for progress
// in the same direction on both sides of an intermediate observation.
function faceMoved(samples) {
  const first = samples[0].box, last = samples.at(-1).box;
  const measures = [
    [centerX, first.width * .14], [centerY, first.height * .14 * .65],
    [b => b.height, first.height * .12],
  ];
  return measures.some(([value, threshold]) => {
    const start = value(first), delta = value(last) - start;
    if (Math.abs(delta) < threshold) return false;
    return samples.slice(1, -1).some(({ box }) => {
      const progress = (value(box) - start) / delta;
      return progress >= .2 && progress <= .8;
    });
  });
}

// A person can enter between two inferences and stop before their face box moves.
// Compare a tiny luminance image in memory, compensating for global exposure.
export function createSceneSampler() {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return source => {
    const width = source.videoWidth ?? source.width, height = source.videoHeight ?? source.height;
    if (!ctx || !width || !height) return null;
    canvas.width = 96;
    canvas.height = Math.max(1, Math.min(128, Math.round(height / width * canvas.width)));
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const luma = new Uint8Array(canvas.width * canvas.height);
    for (let i = 0; i < luma.length; i++) {
      const j = i * 4;
      luma[i] = (pixels[j] + 2 * pixels[j + 1] + pixels[j + 2]) / 4;
    }
    return { width, height, cols: canvas.width, rows: canvas.height, luma };
  };
}

function localChange(previous, scene) {
  if (!previous || !scene || previous.width !== scene.width || previous.height !== scene.height) return () => false;
  const { cols, rows, width, height, luma } = scene;
  const shifts = [];
  for (let i = 0; i < luma.length; i += 37) shifts.push(luma[i] - previous.luma[i]);
  shifts.sort((a, b) => a - b);
  const exposure = shifts[Math.floor(shifts.length / 2)];
  return box => {
    const x1 = Math.max(0, Math.floor(box.originX / width * cols));
    const y1 = Math.max(0, Math.floor(box.originY / height * rows));
    const x2 = Math.min(cols, Math.ceil((box.originX + box.width) / width * cols));
    const y2 = Math.min(rows, Math.ceil((box.originY + box.height) / height * rows));
    const count = (x2 - x1) * (y2 - y1);
    if (count < 12) return false;
    let changed = 0;
    for (let y = y1; y < y2; y++) {
      for (let x = x1; x < x2; x++) {
        const i = y * cols + x;
        if (Math.abs(luma[i] - previous.luma[i] - exposure) > 28) changed++;
      }
    }
    return changed >= count * .42;
  };
}

function followFaces(previous, candidates, time) {
  const unmatched = new Set(previous);
  const current = candidates.map(candidate => {
    let match, best = .18;
    for (const track of unmatched) {
      const score = overlap(track.samples.at(-1).box, candidate.box);
      if (score > best && (!track.missing || score >= .5)) { best = score; match = track; }
    }
    unmatched.delete(match);
    const samples = [...(match?.samples ?? []), { ...candidate, appeared: !match && candidate.appeared, time }]
      .filter(s => time - s.time <= 6500).slice(-6);
    const lastTwo = samples.slice(-2);
    const paired = lastTwo.length === 2 && lastTwo.every(s => s.paired) && time - lastTwo[0].time >= 400;
    // A face with no matching body needs three confident frames and evidence of arrival.
    const strong = samples.slice(samples.map(s => s.strong).lastIndexOf(false) + 1);
    const arrival = strong.length >= 3 && time - strong[0].time >= 900
      && (faceMoved(strong) || strong.some(s => s.appeared));
    return { samples, confirmed: Boolean(match?.confirmed || paired || arrival), missing: false };
  });
  // Don't lose a stationary visitor on a single missed frame. Missing tracks can
  // match a later observation, but never count as a positive detection themselves.
  for (const t of unmatched) {
    if (t.confirmed && time - t.samples.at(-1).time <= 2400) current.push({ ...t, missing: true });
  }
  return current;
}

export function createArrivalPresence() {
  let faceTracks, previousScene, previousFrame, freshUntil, presentUntil, detections;
  function reset() {
    faceTracks = []; previousScene = null; previousFrame = null;
    freshUntil = presentUntil = -Infinity;
    detections = { faces: [], bodies: [] };
  }
  reset();
  return {
    reset,
    present: (now = Date.now()) => now < presentUntil,
    get detections() { return detections; },
    update({ faces = [], bodies = [], scene = null, frameId, capturedAt }, now = Date.now()) {
      if (frameId == null || !Number.isFinite(capturedAt)) { reset(); return 0; }
      if (previousFrame === frameId) { detections = { faces: [], bodies: [] }; return 0; }
      if (capturedAt > freshUntil) reset();
      previousFrame = frameId;
      const lifetime = frameLifetime(now - capturedAt);
      freshUntil = capturedAt + lifetime;
      if (now >= freshUntil) { reset(); return 0; }
      const changed = localChange(previousScene, scene);
      previousScene = scene;
      const usableFaces = faces.filter(f => f.score >= .58);
      const faceCandidates = usableFaces.map(({ boundingBox: box, score }) => ({
        box, paired: bodies.some(b => faceAtHead(box, b)), strong: score >= .82, appeared: changed(box),
      }));
      faceTracks = followFaces(faceTracks, faceCandidates, capturedAt);
      const visibleBoxes = new Set(faceTracks.filter(t => t.confirmed && !t.missing).map(t => t.samples.at(-1).box));
      const confirmedFaces = usableFaces.filter(f => visibleBoxes.has(f.boundingBox));
      // A body can support a face detection, but cannot trigger a greeting.
      detections = {
        faces: confirmedFaces,
        bodies: bodies.filter(b => confirmedFaces.some(f => faceAtHead(f.boundingBox, b))),
      };
      const count = confirmedFaces.length;
      // Allow time for the next inference on slower PCs, but a frozen video
      // cannot keep an active visit alive past the departure timeout.
      if (count) presentUntil = now + Math.min(4500, lifetime);
      return count;
    },
  };
}
