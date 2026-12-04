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

// A person can enter between two inferences and stop before their body box moves.
// Compare a tiny luminance image in memory, compensating for global exposure.
export function createSceneSampler() {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return source => {
    const width = source.videoWidth ?? source.width, height = source.videoHeight ?? source.height;
    if (!ctx || !width || !height) return null;
    const rows = Math.max(1, Math.min(128, Math.round(height / width * 96)));
    if (canvas.width !== 96) canvas.width = 96;
    if (canvas.height !== rows) canvas.height = rows;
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

function compareScene(previous, scene) {
  if (!previous || !scene || previous.width !== scene.width || previous.height !== scene.height) return null;
  const { cols, rows, width, height, luma } = scene;
  const shifts = [];
  for (let i = 0; i < luma.length; i += 37) shifts.push(luma[i] - previous.luma[i]);
  shifts.sort((a, b) => a - b);
  const exposure = shifts[Math.floor(shifts.length / 2)];
  const changed = luma.map((value, i) => Number(Math.abs(value - previous.luma[i] - exposure) > 24));
  const total = changed.reduce((sum, pixel) => sum + pixel, 0);
  return box => {
    const x1 = Math.max(0, Math.floor(box.originX / width * cols));
    const y1 = Math.max(0, Math.floor(box.originY / height * rows));
    const x2 = Math.min(cols, Math.ceil((box.originX + box.width) / width * cols));
    const y2 = Math.min(rows, Math.ceil((box.originY + box.height) / height * rows));
    const middle = Math.floor((y1 + y2) / 2);
    const pixels = (x2 - x1) * (y2 - y1);
    if (pixels < 12 || x2 <= x1 || middle <= y1) return null;
    let upper = 0, lower = 0;
    for (let y = y1; y < y2; y++) {
      for (let x = x1; x < x2; x++) {
        if (y < middle) upper += changed[y * cols + x];
        else lower += changed[y * cols + x];
      }
    }
    const outsidePixels = luma.length - pixels;
    return {
      inside: (upper + lower) / pixels,
      upper: upper / ((x2 - x1) * (middle - y1)),
      lower: lower / ((x2 - x1) * (y2 - middle)),
      outside: outsidePixels ? (total - upper - lower) / outsidePixels : 0,
    };
  };
}

function entered(change) {
  return change && change.inside >= .26 && change.upper >= .14 && change.lower >= .14 && change.outside < .32;
}

function followBodies(previous, bodies, faces, previousScene, scene, time) {
  const compare = compareScene(previousScene, scene);
  const unmatched = new Set(previous);
  const current = [];
  for (const box of bodies) {
    let match, best = .30;
    for (const track of unmatched) {
      const score = overlap(track.box, box);
      if (score > best) { best = score; match = track; }
    }
    unmatched.delete(match);
    const paired = faces.some(face => faceAtHead(face.boundingBox, box));
    const moving = entered(compare?.(box));
    if (!match && !paired && !moving) continue;
    const background = match ? match.background : moving ? previousScene : null;
    const faceScene = paired ? scene : match?.faceScene;
    if (match && !paired) {
      if (background) {
        // If a visitor stood in front of a plant, the detector can return the
        // same box after they leave. Retire the track when that background returns.
        const difference = compareScene(background, scene)?.(box);
        if (difference && difference.inside < .10) continue;
      } else {
        // A face visible at startup has no empty reference. The body may continue
        // the visit while the same scene remains, including when the face turns.
        const difference = compareScene(faceScene, scene)?.(box);
        if (!difference || difference.inside >= .48) continue;
      }
    }
    const hits = (match?.hits ?? 0) + 1;
    const first = match?.first ?? time;
    current.push({
      box, background, faceScene, hits, first,
      confirmed: paired || Boolean(match?.confirmed) || (hits >= 3 && time - first >= 600),
    });
  }
  return current;
}

const ARRIVAL_CONFIRM_MS = 600;

export function createArrivalPresence() {
  let lastFrame, previousScene, bodyTracks, visibleSince, freshUntil, detections;
  function clearVisible() {
    visibleSince = null;
    detections = { faces: [], bodies: [] };
  }
  function reset() {
    lastFrame = previousScene = null;
    bodyTracks = [];
    freshUntil = -Infinity;
    clearVisible();
  }
  reset();
  return {
    reset,
    visible: (now = Date.now()) => visibleSince !== null && now < freshUntil,
    present: (now = Date.now()) => visibleSince !== null && now < freshUntil && now - visibleSince >= ARRIVAL_CONFIRM_MS,
    get detections() { return detections; },
    update({ faces = [], bodies = [], scene = null, frameId, capturedAt }, now = Date.now()) {
      if (frameId == null || !Number.isFinite(capturedAt)) { reset(); return 0; }
      if (frameId === lastFrame) return null;
      if (now >= freshUntil) reset();
      const lifetime = frameLifetime(now - capturedAt);
      if (now >= capturedAt + lifetime) { reset(); return 0; }
      lastFrame = frameId;
      freshUntil = now + Math.min(4500, lifetime);
      if (previousScene && scene && (previousScene.width !== scene.width || previousScene.height !== scene.height)) bodyTracks = [];
      bodyTracks = followBodies(bodyTracks, bodies, faces, previousScene, scene, capturedAt);
      previousScene = scene;
      const confirmedBodies = bodyTracks.filter(track => track.confirmed).map(track => track.box);
      const count = Math.max(faces.length, confirmedBodies.length);
      if (count) {
        visibleSince ??= now;
        detections = { faces, bodies: confirmedBodies };
      } else clearVisible();
      return count;
    },
  };
}
