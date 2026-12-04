import test from 'node:test';
import assert from 'node:assert/strict';
import { createArrivalPresence } from '../../reception-leda/app/arrival-presence.mjs';
import { personBoxes, originalPersonBoxes } from '../../reception-leda/app/person-presence.mjs';

const box = (x = 150, y = 40, w = 100, h = 250) => ({ originX: x, originY: y, width: w, height: h });
const plant = box(), distant = box(410, 50, 32, 68);
const face = { boundingBox: box(177, 51, 44, 46), score: .56 };
function scene(rectangles = [], level = 70) {
  const width = 640, height = 360, cols = 96, rows = 54;
  const luma = new Uint8Array(cols * rows).fill(level);
  for (const [b, value] of rectangles) {
    for (let y = Math.floor(b.originY * rows / height); y < Math.ceil((b.originY + b.height) * rows / height); y++) {
      luma.fill(value, y * cols + Math.floor(b.originX * cols / width), y * cols + Math.ceil((b.originX + b.width) * cols / width));
    }
  }
  return { width, height, cols, rows, luma };
}
const planted = scene([[plant, 110]]);
const busy = scene([[plant, 205]]);
function camera() {
  const gate = createArrivalPresence();
  let time = 0;
  return {
    gate,
    get time() { return time + 40; },
    frame(bodies, sample, faces = [], gap = 750) {
      time += gap;
      return gate.update({ faces, bodies, scene: sample, frameId: time, capturedAt: time }, time + 40);
    },
  };
}

test('a stationary plant stays idle with box jitter, intermittent detection, changes in exposure and moving leaves', () => {
  const c = camera();
  for (let i = 0; i < 20; i++) {
    const leaf = box(159, 62, 77, 38);
    const offset = i > 6 ? 42 : 0;
    const sample = scene([[plant, 110 + offset], [leaf, (i % 2 ? 145 : 100) + offset]], 70 + offset);
    assert.equal(c.frame(i % 7 ? [box(150 + i % 3)] : [], sample), 0);
  }
  assert.equal(c.gate.present(c.time), false);
});

test('a person entering in front of the plant with the identical box confirms on three fresh observations and stays while still', () => {
  const c = camera();
  assert.equal(c.frame([plant], planted), 0);
  assert.equal(c.frame([plant], busy), 0);
  assert.equal(c.frame([plant], busy), 0);
  assert.equal(c.frame([plant], busy), 1);
  assert.equal(c.gate.present(c.time + 590), false);
  for (let i = 0; i < 15; i++) assert.equal(c.frame([plant], busy), 1);
  assert.equal(c.gate.present(c.time), true);
  for (let i = 0; i < 12; i++) assert.equal(c.frame([plant], planted), 0);
  assert.equal(c.gate.present(c.time), false);
  assert.deepEqual([0, 1, 2].map(() => c.frame([plant], busy)), [0, 0, 1]);
});

test('a small visitor at a distance is confirmed; only that box is shown alongside a fixed plant', () => {
  const c = camera(), two = scene([[plant, 110], [distant, 175]]);
  c.frame([plant], planted);
  assert.deepEqual([0, 1, 2].map(() => c.frame([plant, distant], two)), [0, 0, 1]);
  assert.deepEqual(c.gate.detections.bodies, [distant]);
  assert.equal(c.frame([plant], planted), 0);
});

test('a transient candidate and body boxes changing without corresponding image changes cannot pool evidence', () => {
  const c = camera();
  c.frame([plant], planted);
  assert.equal(c.frame([plant, distant], scene([[plant, 110], [distant, 175]])), 0);
  for (let i = 0; i < 14; i++) assert.equal(c.frame(i % 3 ? [plant, distant] : [plant], planted), 0);
});

test('a widespread scene change does not count as a visitor', () => {
  const c = camera();
  c.frame([plant], planted);
  const shifted = scene([[box(0, 0, 225, 360), 220], [box(240, 0, 240, 360), 140]]);
  for (let i = 0; i < 7; i++) assert.equal(c.frame([plant], shifted), 0);
});

test('October face behavior is available immediately without a body, movement or established background', () => {
  const c = camera();
  assert.equal(c.frame([], null, [face]), 1);
  assert.equal(c.gate.present(c.time + 590), false);
  assert.equal(c.gate.present(c.time + 610), true);
  assert.deepEqual(c.gate.detections, { faces: [face], bodies: [] });
});

test('a face-backed visitor can turn away while in place, but a different scene does not sustain the visit', () => {
  const c = camera();
  assert.equal(c.frame([plant], busy, [face]), 1);
  assert.equal(c.frame([plant], busy), 1);
  assert.equal(c.frame([plant], planted), 0);
  assert.equal(c.gate.present(c.time), false);
});

test('duplicate frames do not advance confirmation and a frozen or reset camera cannot keep a visitor', () => {
  const c = camera();
  assert.equal(c.frame([plant], planted), 0);
  assert.equal(c.frame([plant], busy), 0);
  assert.equal(c.gate.update({ frameId: 1500, capturedAt: 1500, bodies: [plant], scene: busy }, 1600), null);
  assert.equal(c.frame([plant], busy), 0);
  assert.equal(c.frame([plant], busy), 1);
  assert.equal(c.gate.present(c.time + 8000), false);
  assert.equal(c.frame([plant], busy, [], 8000), 0);
  c.gate.reset();
  assert.equal(c.frame([plant], busy), 0);
  assert.deepEqual(c.gate.detections, { faces: [], bodies: [] });
});

test('a slow camera has time to give the next fresh result', () => {
  const gate = createArrivalPresence();
  const frame = (id, capturedAt) => gate.update({ frameId: id, capturedAt, bodies: [plant], faces: [face], scene: busy }, capturedAt + 2200);
  assert.equal(frame(1, 0), 1);
  assert.equal(frame(2, 2700), 1);
  assert.equal(gate.present(7500), true);
  assert.equal(frame(3, 5400), 1);
  assert.equal(gate.present(12500), false);
});

test('body confidence and coordinates survive the detector crop for camera-space head matching', () => {
  const boundingBox=box(10,15,40,120);
  const candidates = personBoxes({detections:[{boundingBox,categories:[{categoryName:'person',score:.79},{categoryName:'chair',score:.97}]}]},320,180);
  assert.deepEqual(originalPersonBoxes(candidates,{x:100,y:50,width:640,height:360},320,180),
    [{...box(120,80,80,240),score:.79}]);
});
