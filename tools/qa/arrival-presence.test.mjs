import test from 'node:test';
import assert from 'node:assert/strict';
import { createArrivalPresence } from '../../reception-leda/app/arrival-presence.mjs';
import { personBoxes, originalPersonBoxes } from '../../reception-leda/app/person-presence.mjs';

const box = (x = 150, y = 40, w = 100, h = 250) => ({ originX: x, originY: y, width: w, height: h });
const body = (x, score = .89) => ({ ...box(x), score });
const face = (x = 177, score = .91) => ({ boundingBox: box(x, 51, 44, 46), score });
function camera() {
  const gate = createArrivalPresence();
  let time = 0;
  return {
    gate,
    frame(faces = [], bodies = [], scene = null, delay = 600) {
      time += delay;
      return gate.update({ faces, bodies, scene, frameId: time, capturedAt: time }, time + 40);
    },
  };
}

test('a plant repeatedly labelled as a person does not qualify, even over several visits or with small box jitter', () => {
  const c = camera();
  for (let n = 0; n < 90; n++) {
    const b = body(150 + (n % 3) * 3);
    assert.equal(c.frame([], n % 21 < 10 ? [b] : []), 0);
  }
});
test('a single face, a fixed isolated face or weak face and unrelated stationary body cannot greet', () => {
  const c = camera();
  assert.equal(c.frame([face()]), 0);
  assert.equal(c.frame(), 0);
  for (let i = 0; i < 15; i++) assert.equal(c.frame([face(400, i % 2 ? .97 : .61)], [body()]), 0);
  for (let i = 0; i < 12; i++) assert.equal(c.frame([face(177, .52)], [body()]), 0);
});
test('two fresh observations of an aligned face and body confirm an unregistered still or distant visitor', () => {
  for (const size of [1, .23]) {
    const c = camera();
    const resize = b => ({ originX: b.originX * size, originY: b.originY * size, width: b.width * size, height: b.height * size });
    const f = { score: .65, boundingBox: resize(face().boundingBox) }, b = { ...resize(body()), score: .65 };
    assert.equal(c.frame([f], [b]), 0);
    assert.equal(c.frame([f], [b]), 1);
  }
});
test('a body alone never starts a greeting, even when walking or approaching; greeting begins once the face is confirmed', () => {
  for (const candidate of [i => body(150 + 22 * i), i => ({ ...body(), height: 180 + i * 25 })]) {
    const c = camera();
    for (const i of [0, 1, 2, 2, 2, 2]) assert.equal(c.frame([], [candidate(i)]), 0);
    assert.deepEqual(c.gate.detections, { faces: [], bodies: [] });
    const visitor = candidate(2);
    const head = face(visitor.originX + 27);
    assert.equal(c.frame([head], [visitor]), 0);
    assert.equal(c.frame([head], [visitor]), 1);
  }
});
test('a short missed face keeps the visit active but a body alone cannot start or sustain another visit', () => {
  const gate = createArrivalPresence();
  const frame = (id, capturedAt, faces) => gate.update({ frameId: id, capturedAt, faces, bodies: [body()] }, capturedAt + 40);
  assert.equal(frame(1, 600, [face()]), 0);
  assert.equal(frame(2, 1200, [face()]), 1);
  assert.equal(frame(3, 1800, []), 0);
  assert.equal(gate.present(1840), true);
  for (let id = 4; id <= 12; id++) assert.equal(frame(id, id * 600, []), 0);
  assert.equal(gate.present(7240), false);
  assert.equal(frame(13, 7800, [face()]), 0);
  assert.equal(frame(14, 8400, [face()]), 1);
});
test('a moving face works without a body detector, without requiring registered features', () => {
  const c = camera();
  assert.deepEqual([171,177,183].map(x=>c.frame([face(x)])), [0,0,1]);
});
test('a face which arrives between frames may stand still; a uniform exposure change is not an arrival', () => {
  const scene = (level, detail) => {
    const cols=96, rows=54, width=640, height=360, luma=new Uint8Array(cols*rows).fill(level);
    if(detail) for(let y=7;y<16;y++) for(let x=26;x<34;x++) luma[y*cols+x]=level+100;
    return {cols, rows, width, height, luma};
  };
  for(const detail of [false,true]){
    const c=camera(); c.frame([],[],scene(30,false));
    assert.deepEqual([0,1,2].map(()=>c.frame([face()],[],scene(75,detail))),[0,0,detail?1:0]);
  }
});
test('duplicate, stale, paused and reset inputs cannot start or sustain an arrival', () => {
  const gate = createArrivalPresence();
  const update = (frameId,capturedAt,now) => gate.update({frameId,capturedAt,faces:[face()],bodies:[body()]},now);
  assert.equal(update(5,100,120),0);
  assert.equal(update(5,900,920),0);
  assert.equal(update(6,900,920),1);
  assert.equal(gate.present(1020),true);
  assert.equal(gate.present(5000),false);
  assert.equal(update(7,5100,5110),0);
  assert.equal(update(8,5600,12500),0);
  assert.equal(update(9,12600,12610),0);
  gate.reset(); assert.equal(update(10,13300,13310),0);
});
test('leaving long enough clears a visit; unrelated candidates cannot pool evidence', () => {
  const c=camera();
  assert.equal(c.frame([face()],[body()]),0); assert.equal(c.frame([face()],[body()]),1);
  for(let n=0;n<11;n++) c.frame();
  assert.equal(c.gate.present(8000),false);
  for(const x of [20,400,20,400]) assert.equal(c.frame([face(x+27)],[body(x)]),0);
  assert.equal(c.frame([face(427)],[body(400)]),1);
});
test('body confidence and coordinates survive the detector crop for camera-space head matching', () => {
  const boundingBox=box(10,15,40,120);
  const candidates = personBoxes({detections:[{boundingBox,categories:[{categoryName:'person',score:.79},{categoryName:'chair',score:.97}]}]},320,180);
  assert.deepEqual(originalPersonBoxes(candidates,{x:100,y:50,width:640,height:360},320,180),
    [{...box(120,80,80,240),score:.79}]);
});

test('a slow camera holds a confirmed visitor until the following result, but not indefinitely', () => {
  const gate = createArrivalPresence();
  const frame = (id, start) => gate.update({ frameId: id, capturedAt: start, faces: [face()], bodies: [body()] }, start + 2200);
  assert.equal(frame(1, 0), 0);
  assert.equal(frame(2, 2700), 1);
  assert.equal(gate.present(7500), true);
  assert.equal(frame(3, 5400), 1);
  assert.equal(gate.present(12500), false);
});

test('the reception preview shows only the confirmed visitor even when a plant is another raw candidate', () => {
  const c = camera(), plant = body(20), visitor = body(330), head = face(357);
  for (let i = 0; i < 6; i++) c.frame([], [plant]);
  assert.deepEqual(c.gate.detections, { faces: [], bodies: [] });
  assert.equal(c.frame([head], [plant, visitor]), 0);
  assert.equal(c.frame([head], [plant, visitor]), 1);
  assert.deepEqual(c.gate.detections, { faces: [head], bodies: [visitor] });
  assert.equal(c.frame([], [plant]), 0);
  assert.deepEqual(c.gate.detections, { faces: [], bodies: [] });
});

test('a reset, duplicate frame or stopped camera clears the preview boxes as well as the count', () => {
  const gate = createArrivalPresence();
  const input = (id, at) => ({frameId: id, capturedAt: at, faces: [face()], bodies: [body()]});
  function confirm() {
    gate.reset();
    assert.equal(gate.update(input(31,1000),1020),0);
    assert.equal(gate.update(input(32,1600),1620),1);
  }
  for (const clear of [() => gate.reset(), () => gate.update(input(32,2200),2220), () => gate.update({},2220), () => gate.update(input(33,2200),9000)]) {
    confirm(); clear();
    assert.deepEqual(gate.detections,{ faces: [], bodies: [] });
  }
});
