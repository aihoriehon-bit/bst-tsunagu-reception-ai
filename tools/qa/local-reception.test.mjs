import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandsfree } from '../../reception-leda/app/guided-handsfree.mjs';
import { choicesFor, initialReceptionState, respond, GUIDED_TEXTS, SHORT_GUIDE_TEXTS } from '../../reception-leda/app/guided-dialogue.mjs';
import { menuTranscript, createCompanyPrefix, restartReply, selectGuideInterruption, selectSpeechAnswer, spokenNumber, guideNumberCandidate, inspectNumber, guideListEcho } from '../../reception-leda/app/guided-speech-input.mjs';
import { conversationCue, retryMessage } from '../../reception-leda/app/conversation-cue.mjs';
import { committedNameReading, registrationFromKana, registrationKanaFields, validateRegistrationKana, validateRegistrationName } from '../../reception-leda/app/registration-name.mjs';
import { hasNameReading } from '../../reception-leda/app/name-confirmation.mjs';
import { configureLedaNameBank } from '../../reception-leda/app/name-library.mjs?v=20261021-leda-pitch-b-1';
import { nameLine, deviceNameVoice, speakDeviceName, previewName, cancelNameVoice } from '../../reception-leda/app/name-voice.js';

const transcripts = (...values) => values.map(transcript => ({ transcript }));
const clearLeader = (...values) => transcripts(...values).map((a,i) => ({...a,confidence:i ? .2 : .96}));

test('face greetings display the pronunciation of existing registrations in katakana', async () => {
  const surname = Object.freeze({ name: '山崎', reading: 'やまざき' });
  assert.deepEqual(await nameLine(surname), { text: 'ヤマザキさん。', spokenText: 'やまざきさん', group: 'named' });
  assert.equal((await nameLine({ name: '福田さん', reading: 'ふくださん' })).text, 'フクダさん。');
  assert.equal((await nameLine({ name: '福田', reading: 'ﾌｸﾀﾞ' })).text, 'フクダさん。');
  const full = { name: '山崎 太郎', nameMode: 'full', nameParts: [surname, { name: '太郎', reading: 'たろう' }] };
  assert.deepEqual(await nameLine(full), { text: 'ヤマザキ タロウさん。', spokenText: 'やまざきたろうさん', group: 'named' });
  assert.equal((await nameLine({ name: '福田' })).text, 'フクダさん。');
  assert.equal((await nameLine({ name: 'ジャン・ピエール' })).text, 'ジャン・ピエールさん。');
  assert.equal((await nameLine({ name: '髙𠮷' })).text, '髙𠮷さん。');
  await assert.rejects(nameLine({ ...surname, nameCallingEnabled: false }), /OFF/);
});

test('the recorded greeting uses the same katakana display as device speech', async t => {
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { hostname: 'localhost' } });
  t.after(() => {
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else delete globalThis.location;
  });
  configureLedaNameBank([{ reading: 'ふくだ', voice: 'Gemini Leda', audio: '../model/leda-names-b/test-name.mp3' }]);
  try {
    const line = await nameLine({ name: '福田', reading: 'ふくだ' });
    assert.equal(line.text, 'フクダさん。');
    assert.match(line.audio, /test-name\.mp3$/);
  } finally {
    configureLedaNameBank([]);
  }
});

test('new face registration uses only kana and supplies separate readings for full names', () => {
  const surname = registrationFromKana('surname', 'やまだ', '');
  assert.equal(surname.name, 'ヤマダ');
  assert.equal(surname.reading, 'やまだ');
  const full = registrationFromKana('full', 'ﾔﾏﾀﾞ', 'タロウ');
  assert.deepEqual(full.nameParts, [{name:'ヤマダ',reading:'やまだ'}, {name:'タロウ',reading:'たろう'}]);
  assert.equal(hasNameReading(full), true);
  assert.doesNotThrow(() => validateRegistrationName(full));
  assert.throws(() => validateRegistrationKana('surname', '山田'), /読み/);
  assert.throws(() => validateRegistrationKana('full', 'ヤマダ', ''), /両方/);
  assert.doesNotThrow(() => validateRegistrationKana('legacy', 'ヤマト ウンユ'));
});

test('confirmed names use the typed pronunciation, or a local dictionary for pasted kanji', () => {
  assert.equal(committedNameReading('福田', 'surname'), 'フクダ');
  assert.equal(committedNameReading('山崎', 'surname', 'やまざき'), 'ヤマザキ');
  assert.equal(committedNameReading('福田', 'surname', 'ふ'), 'フクダ');
  assert.equal(committedNameReading('小金井', 'surname'), 'コガネイ');
  assert.equal(committedNameReading('𠮷𠮷', 'given', 'よしき'), 'ヨシキ');
  assert.equal(committedNameReading('𠮷𠮷', 'given'), '');
  assert.equal(committedNameReading('ﾀﾛｳ', 'given'), 'タロウ');
});

test('editing uses the saved kana and keeps existing display names if the kana is unchanged', () => {
  const existing = {nameMode:'full',name:'山田 太郎',reading:'やまだたろう',
    nameParts:[{name:'山田',reading:'やまだ'}, {name:'太郎',reading:'たろう'}]};
  assert.deepEqual(registrationKanaFields(existing), ['ヤマダ', 'タロウ']);
  assert.deepEqual(registrationFromKana('full', 'ヤマダ', 'タロウ', existing), existing);
  const edited = registrationFromKana('full', 'ヤマダ', 'ジロウ', existing);
  assert.deepEqual(edited.nameParts, [{name:'山田',reading:'やまだ'}, {name:'ジロウ',reading:'じろう'}]);
  const legacy = {nameMode:'legacy',name:'山田太郎',reading:'やまだたろう'};
  assert.deepEqual(registrationKanaFields(legacy), ['ヤマダタロウ','']);
  assert.deepEqual(registrationFromKana('legacy', 'ヤマダタロウ', '', legacy), legacy);
});

test('a guide accepts only the active options and rejects ambiguity and self-reading fragments', () => {
  const route = choicesFor({ step: 'route' });
  assert.equal(selectGuideInterruption(transcripts('2番。'), route), '2');
  assert.equal(selectGuideInterruption(transcripts('2番', '3番'), route), null);
  assert.equal(selectGuideInterruption(transcripts('2番、宅急便や納品など'), route), null);
  assert.equal(selectGuideInterruption(transcripts('二人です', '2番'), route), null);
  assert.equal(selectGuideInterruption(transcripts('7番'), route), null);
  const confirm = choicesFor({ step: 'confirm' });
  assert.equal(selectGuideInterruption(transcripts('はい。'), confirm), '1');
  assert.equal(selectGuideInterruption(transcripts('訂正。'), confirm), 'correction');
  assert.equal(selectGuideInterruption(transcripts('合っています。'), confirm), '1');
  assert.equal(selectGuideInterruption(transcripts('合っています。'), confirm, [GUIDED_TEXTS.guideCompanyCheck]), null);
});

test('a recognized response interrupts once; silence and unsupported echo cancellation stay guarded', async () => {
  let session, trackOpen, hasVisitorAudio = false;
  const queued = new Set(), answers = [], statuses = [];
  const input = { echoProtected: true, getTrack: async () => ({}), release() {}, setOpen(value) { trackOpen = value; } };
  const route = choicesFor({ step: 'route' });
  class Recognition {
    start() { session = this; this.onstart(); }
    abort() {}
    heard(isFinal, ...texts) {
      this.onresult({ resultIndex: 0, results: [Object.assign(transcripts(...texts), { isFinal })] });
    }
  }
  const listener = createHandsfree({
    Recognition, input, onStatus: status => statuses.push(status),
    selectInterruption: values => hasVisitorAudio ? selectGuideInterruption(values, route) : null,
    onText: (_text, _values, interruption) => answers.push(interruption),
    schedule(fn) { queued.add(fn); return fn; }, unschedule(fn) { queued.delete(fn); },
  });
  async function begin(answerDuringGuide) {
    listener.stop();
    listener.update({ enabled: true, active: true, present: true, speaking: true, answerDuringGuide });
    for (const timer of [...queued]) { queued.delete(timer); timer(); }
    await Promise.resolve();
  }
  await begin(true);
  assert.equal(trackOpen, true);
  assert.equal(statuses.at(-1), 'interruptible');
  session.heard(true, '2番');
  hasVisitorAudio = true;
  session.heard(false, '2番');
  session.heard(true, '2番、宅急便');
  assert.deepEqual(answers, []);
  session.heard(true, '2番');
  assert.equal(trackOpen, false);
  session.heard(true, '2番');
  assert.deepEqual(answers, ['2']);
  await begin(false);
  assert.equal(trackOpen, false);
  session.heard(true, '2番');
  assert.deepEqual(answers, ['2']);
  input.echoProtected = false;
  await begin(true);
  assert.equal(trackOpen, false);
  session.heard(true, '2番');
  assert.deepEqual(answers, ['2']);
  listener.update({ speaking: false });
  assert.equal(trackOpen, true);
  session.heard(true, '2番');
  assert.deepEqual(answers, ['2', null]);
});

test('kana, ambiguous kanji and an unknown reading follow the correct name flow', () => {
  const state = { step: 'visitorName' };
  assert.equal(respond('さとうです。', state).state.visitor, 'サトウ');
  assert.equal(respond('ヤマダ ﾀﾛｳと申します。', state).state.visitor, 'ヤマダ タロウ');
  assert.equal(respond('さ、い、と、う', state).state.visitor, 'サイトウ');
  const ambiguous = respond('佐藤です', state).state;
  assert.equal(ambiguous.step, 'nameReadingChoice');
  const number = choicesFor(ambiguous).options.find(option => option.label === 'サトウ').value;
  assert.equal(respond(number, ambiguous).state.visitor, 'サトウ');
  assert.equal(respond('7番', ambiguous).state.nameReadingNeeded, true);
  assert.equal(respond('未登録難読漢字です', state).state.nameReadingNeeded, true);
  assert.equal(respond('株式会社佐藤です', { step: 'company' }).state.company, '株式会社佐藤');
  assert.equal(initialReceptionState('guest', { source: 'face', name: '佐藤', reading: 'さとう' }).visitor, 'サトウ');
});

test('voice correction changes only the selected field and keeps the display in katakana', () => {
  const state = { step: 'confirm', category: 'appointment', role: 'guest',
    company: '株式会社佐藤', visitor: 'ヤマダ タロウ', purpose: '面会', recipient: '担当者',
    companyConfirmed: true, visitorConfirmed: true };
  assert.equal(respond('はい。', state).state.step, 'done');
  const editing = respond('訂正', state).state;
  assert.equal(choicesFor(editing).options.some(option => option.value === '1'), false);
  assert.equal(respond('はい', editing).state.step, 'confirm');
  const naming = respond('4番', editing).state;
  assert.equal(naming.step, 'visitorName');
  assert.equal(naming.company, state.company);
  assert.equal(respond('さとうです', naming).state.visitor, 'サトウ');
});

test('the microphone cue invites early speech only when the protected input is ready', () => {
  const status = { speaking: true, enabled: true, supported: true, audible: true, active: true, present: true };
  assert.equal(conversationCue({ ...status, micStatus: 'interruptible' }).duringGuide, true);
  assert.equal(conversationCue({ ...status, micStatus: 'preparing' }).mode, 'speaking');
  assert.equal(conversationCue({ ...status, expectingAnswer: true, micStatus: 'preparing' }).label, 'マイク準備中');
  assert.equal(conversationCue({ ...status, expectingAnswer: true, enabled: false }).label, 'マイクOFF');
});

test('an explicit company name during the guide still requires confirmation and can be corrected', () => {
  const company = { step: 'company', category: 'appointment', purpose: '面会', recipient: '担当者' };
  const info = choicesFor(company);
  for (const [speech, name] of [
    ['株式会社 青空です。', '株式会社 青空'],
    ['パソコン太郎', 'パソコン太郎'],
    ['パソコン太郎です。', 'パソコン太郎'],
    ['青空合同会社でございます。', '青空合同会社'],
    ['会社名は、青空商事です。', '青空商事'],
  ]) {
    const earlyAnswer = selectGuideInterruption(transcripts(speech), info);
    assert.equal(earlyAnswer, speech);
    const check = respond(earlyAnswer, company);
    assert.equal(check.state.step, 'companyCheck');
    assert.equal(check.state.company, name);
    assert.equal(check.state.companyConfirmed, false);
    assert.equal(respond('1番', check.state).state.step, 'visitorName');
    assert.equal(respond('2番', check.state).state.step, 'company');
  }
  for (const speech of ['会社名だけをお話しください', '昨日株式会社に電話しました', 'はい', '1番', '株式会社です。']) {
    assert.equal(selectGuideInterruption(transcripts(speech), info), null);
  }
  assert.equal(selectGuideInterruption(transcripts('株式会社青空', '株式会社大空'), info), '株式会社青空');
  assert.equal(selectGuideInterruption(transcripts('株式会社青空です。', '株式会社 青空'), info), '株式会社青空です。');
  assert.equal(selectGuideInterruption(transcripts('株式会社青空です。'), choicesFor({ step: 'visitorName' })), null);
  assert.equal(respond('青空商事', company).state.company, '青空商事');
  assert.equal(respond('個人です', company).state.company, '個人での来訪');
  const cue = conversationCue({ speaking: true, enabled: true, supported: true, audible: true, active: true,
    present: true, micStatus: 'interruptible', voiceLabel: '会社名' });
  assert.match(cue.detail, /会社名をそのまま/);
});

test('the company answer keeps its input through the final playback cue and filters delayed guide echo', async () => {
  const sessions = [], answers = [], timers = new Set();
  const info = choicesFor({ step: 'company' });
  const input = { echoProtected: true, getTrack: async () => ({}), release() {}, setOpen() {} };
  class Recognition {
    start() { sessions.push(this); this.onstart(); }
    abort() { this.aborted = true; }
    heard(text) {
      this.onresult({ resultIndex: 0, results: [Object.assign(transcripts(text), { isFinal: true })] });
    }
  }
  const listener = createHandsfree({
    Recognition, input, onStatus() {},
    selectInterruption: (values, _started, guideTexts) => selectGuideInterruption(values, info, guideTexts),
    onText: (text, _alternatives, interruption) => answers.push([text, interruption]),
    schedule(fn) { timers.add(fn); return fn; }, unschedule(fn) { timers.delete(fn); },
  });
  const during = { speaking: true, answerDuringGuide: true, guideText: GUIDED_TEXTS.guideCompany };
  const after = { speaking: false, answerDuringGuide: false, guideText: '' };
  listener.update({ enabled: true, active: true, present: true, ...during });
  [...timers][0]();
  await Promise.resolve();
  const session = sessions[0];
  session.onspeechstart();
  listener.update(after);
  listener.update({ ...during, guideText: 'どうぞ。', continueQuestion: true });
  assert.equal(session.aborted, undefined);
  assert.equal(sessions.length, 1);
  listener.update(after);
  session.heard('個人です。');
  assert.deepEqual(answers, []);
  listener.update({ ...during, guideText: 'どうぞ。', continueQuestion: true });
  session.onspeechstart();
  listener.update(after);
  session.heard('会社名は青空商事です。');
  assert.deepEqual(answers, [['会社名は青空商事です。', '会社名は青空商事です。']]);
  listener.stop();
});

test('short number answers are accepted as a single choice in kana, and with common ASR spacing', () => {
  const route = choicesFor({ step: 'route' });
  for (const [text, answer] of [['に',2],['いち',1],['サン',3],['はい、２ 番、で お願いします。',2],['二番ですね。',2]]) {
    assert.equal(spokenNumber(text), answer);
    assert.equal(selectGuideInterruption(transcripts(text), route), String(answer));
  }
  const ranked = [{transcript:'2番', confidence:0.96},{transcript:'3番', confidence:0.2}];
  assert.equal(selectGuideInterruption(ranked, route), '2');
  assert.equal(selectSpeechAnswer(ranked, route).text, '2');
  assert.equal(spokenNumber('1、2番'), null);
  assert.equal(selectGuideInterruption(transcripts('3番、お約束なしの来訪'), route), null);
});

test('one quiet number spanning the final cue is processed once even after ASR latency', async () => {
  let session;
  const timers = new Map(), heard = [], ducked = [], interim = [];
  const info = choicesFor({step:'route'});
  class Recognition {
    start() { session = this; this.onstart(); }
    abort() {}
  }
  const input = {echoProtected:true,getTrack:async()=>({}),setOpen() {}, release() {}};
  const listener = createHandsfree({Recognition,input,onStatus() {},onGuideVoice:value=>ducked.push(value),
    selectInterruption:(alternatives, speechDetected)=>speechDetected ? selectGuideInterruption(alternatives,info) : null,
    onInterim:value=>interim.push(value),onText:(_text,_alternatives,value)=>heard.push(value),
    schedule(fn,ms){timers.set(fn,ms);return fn;},unschedule(fn){timers.delete(fn);}});
  const during={speaking:true,answerDuringGuide:true};
  listener.update({enabled:true,active:true,present:true,...during});
  const start=[...timers.keys()][0];timers.delete(start);start();await Promise.resolve();
  assert.equal(timers.size,0);
  session.onspeechstart();
  assert.equal(ducked.at(-1),true);
  const results = [Object.assign(transcripts('に'), {isFinal:false})];
  session.onresult({resultIndex:0,results});
  assert.deepEqual(interim,['に']);
  listener.update({speaking:false,answerDuringGuide:false});
  listener.update({...during,continueQuestion:true});
  listener.update({speaking:false,answerDuringGuide:false});
  session.onspeechend();
  assert.equal(ducked.at(-1),false);
  results[0].isFinal=true;
  session.onresult({resultIndex:0,results});
  session.onresult({resultIndex:0,results});
  assert.deepEqual(heard,['2']);
  listener.stop();
});

test('seven has priority only as an explicit top answer on a screen offering seven', () => {
  const department = choicesFor({step:'department'});
  const route = choicesFor({step:'route'});
  for (const first of ['7番', 'しちばん', '七番でお願いします', 'ナナバン', '七版です', '7番の方で']) {
    const alternatives=clearLeader(first,'一番','七番','7');
    assert.equal(selectGuideInterruption(alternatives,department), '7');
    assert.equal(selectSpeechAnswer(alternatives,department).text, '7');
    assert.equal(selectGuideInterruption(alternatives,route),null);
  }
  assert.notEqual(selectGuideInterruption(transcripts('一番','七番'),department),'7');
  assert.equal(selectGuideInterruption(transcripts('7番、この部署のどなたでも'),department),null);
});

test('names spoken during guidance follow the usual confirmation, ambiguity and retry flow', () => {
  const info=choicesFor({step:'visitorName'});
  for (const name of ['サトウです','佐藤です','ナナです','なな','珍姓難読']) {
    assert.equal(selectGuideInterruption(transcripts(name),info), name);
  }
  for (const echo of [info.guideText,'あなたのお名前だけ','お話しください','どうぞ','7番','株式会社青空です']) {
    assert.equal(selectGuideInterruption(transcripts(echo),info),null);
  }
  assert.equal(respond('ナナです',{step:'visitorName'}).state.visitor,'ナナ');
  let s=respond('佐藤です',{step:'visitorName'}).state;
  assert.equal(s.step,'nameReadingChoice');
  const retry=respond('7',s).state;
  assert.equal(retry.step,'visitorName');
  assert.equal(selectGuideInterruption(transcripts('サトウです'),choicesFor(retry)),'サトウです');
  s=respond('サトウです',retry).state;
  assert.equal(s.visitor,'サトウ');
  assert.equal(s.step,'nameCheck');
  assert.equal(respond('2',s).state.step,'visitorName');
});

test('a number alone can select an offered choice without a suffix or a second utterance', () => {
  const menu=choicesFor({step:'department'});
  const route=choicesFor({step:'route'});
  for (const [word,answer] of [['いち','1'],['位置','1'],['さん','3'],['酸','3'],['三','3'],['ナナ','7'],['しち','7'],['奈々','7']]) {
    const info=answer==='7'?menu:route;
    const speech=clearLeader(word,'二');
    assert.equal(selectSpeechAnswer(speech,info).text,answer);
    assert.equal(selectGuideInterruption(speech,info),answer);
  }
  assert.equal(selectGuideInterruption(transcripts('奈々'),route),null);
  const named=choicesFor({step:'visitorName'});
  assert.equal(selectGuideInterruption(transcripts('奈々'),named),'奈々');
  assert.equal(respond('奈々',{step:'visitorName'}).state.visitor,'ナナ');
});

test('individual visits, all confirmation replies, and navigation work during their shortened prompts', () => {
  const company = choicesFor({ step: 'company' });
  for (const speech of ['個人です。', '個人', '会社名なし', '会社なしです']) {
    assert.equal(selectGuideInterruption(transcripts(speech), company), '個人です');
  }
  assert.equal(selectGuideInterruption(transcripts('個人です'), company, [GUIDED_TEXTS.guideCompany]), null);
  for (const step of ['companyCheck', 'nameCheck', 'confirm']) {
    const info = choicesFor({ step });
    const guide = SHORT_GUIDE_TEXTS[info.key] || GUIDED_TEXTS[info.key];
    for (const reply of ['はい', '合っています', '合ってます']) {
      assert.equal(selectGuideInterruption(transcripts(reply), info, [guide]), '1');
    }
    assert.equal(selectGuideInterruption(transcripts(guide), info, [guide]), null);
    assert.equal(selectGuideInterruption(transcripts('訂正'), info, [guide]), 'correction');
  }
  for (const info of [company, choicesFor({ step: 'visitorName' }), choicesFor({step:'confirm'})]) {
    for (const [utterance, command] of [['0番','0'], ['9番','9'], ['もう一度','0'], ['戻る','9'], ['キャンセル','キャンセル']]) {
      assert.equal(selectGuideInterruption(transcripts(utterance), info, [SHORT_GUIDE_TEXTS.guideRetry]), command);
    }
    assert.equal(selectGuideInterruption(transcripts(GUIDED_TEXTS.guideRetry), info, [GUIDED_TEXTS.guideRetry]), null);
  }
  assert.equal(selectGuideInterruption(transcripts('0番','9番'), choicesFor({step:'route'})), null);
});

test('fast number choices require one valid number and preserve the other recognition paths', () => {
  const route = choicesFor({step:'route'}), department = choicesFor({step:'department'});
  const routeText = GUIDED_TEXTS.guideRoute;
  assert.deepEqual(guideNumberCandidate(transcripts('いち'),route,['いらっしゃいませ。']), {answer:'1',stabilityMs:280});
  assert.deepEqual(guideNumberCandidate(transcripts('さん'),route,[routeText]), {answer:'3',stabilityMs:450});
  assert.deepEqual(guideNumberCandidate(transcripts('なな'),department,[GUIDED_TEXTS.guideDepartment0]), {answer:'7',stabilityMs:450});
  assert.deepEqual(guideNumberCandidate(transcripts('3番です'),route,[routeText]), {answer:'3',stabilityMs:450});
  for (const invalid of [transcripts('1番、弊社スタッフとお約束'),transcripts('いち','さん'),transcripts('一番じゃなくて三番'),transcripts('11'),transcripts('なな')]) {
    assert.equal(guideNumberCandidate(invalid, route, [routeText]), null);
  }
  assert.equal(guideNumberCandidate(transcripts('いち'),route,['１番。']),null);
  assert.equal(guideNumberCandidate(transcripts('ナナ'),choicesFor({step:'visitorName'}),[]),null);
  assert.equal(guideNumberCandidate(transcripts('はい'),choicesFor({step:'confirm'}),[]),null);
  assert.equal(guideNumberCandidate(transcripts('9'),route,[]),null);
  assert.equal(guideNumberCandidate(transcripts('9'),route,[],true)?.answer,'9');
});

function earlyNumberHarness({ protectedTrack = true, step = "route", guideText = "いらっしゃいませ。", recentVoice = () => false, micSignal = () => false, canDetectOnset = false } = {}) {
  let now = 0, session, status;
  const answers = [], guideVolume = [], timers = new Map();
  const info = choicesFor({step});
  const misses = [], drafts = [], track = {}, question = {step};
  class Recognition {
    start(track) { this.track = track; session = this; this.onstart(); }
    abort() {}
  }
  const input = { echoProtected: protectedTrack, hasSound: micSignal, canDetectOnset, getTrack: async () => track, setOpen() {}, release() {} };
  const conversation = createHandsfree({
    Recognition, input, recentVoice, clock: () => now,
    onUnheard: reason => misses.push(reason),
    onInterim: text => drafts.push(text),
    matchesGuide: guideListEcho,
    checkNumber: (values, heardSeven) => inspectNumber(values, info, heardSeven),
    selectInterruption: (values, speechStarted, guideTexts) => speechStarted ? selectGuideInterruption(values, info, guideTexts) : null,
    selectEarlyNumber: (values, guideTexts) => guideNumberCandidate(values, info, guideTexts),
    onStatus: value => {status = value;},
    onGuideVoice: value => guideVolume.push(value),
    onText: (text, _values, command) => answers.push({text, command, at:now}),
    schedule(callback, delay) { timers.set(callback, now + delay); return callback; },
    unschedule: callback => timers.delete(callback),
  });
  function advance(ms) {
    const end = now + ms;
    for (;;) {
      const next = [...timers].filter(([, time]) => time <= end).sort((a, b) => a[1] - b[1])[0];
      if (!next) break;
      const [callback, time] = next;
      now = time;
      timers.delete(callback);
      callback();
    }
    now = end;
  }
  const send = (text, isFinal = false, ...alternatives) => session.onresult({
    resultIndex: 0,
    results: [Object.assign(transcripts(text,...alternatives), {isFinal})],
  });
  return {
    async start() {
      conversation.update({enabled:true,active:true,present:true,speaking:true,answerDuringGuide:true,
        question,guideText,numbered:info.options.length>0,offersSeven:info.options.some(o=>o.value==='7')});
      advance(0); await Promise.resolve();
    },
    conversation, question, advance, send, answers, guideVolume, misses, drafts,
    get session() { return session; },
    get status() { return status; },
  };
}

test('a stable number advances during playback before a final result, once per utterance', async () => {
  const h = earlyNumberHarness();
  await h.start();
  assert.equal(h.status,'interruptible');
  h.session.onspeechstart();
  h.send('いち');
  h.advance(140);
  h.send('1番');
  h.session.onspeechend();
  assert.equal(h.guideVolume.at(-1),true);
  h.advance(139);
  assert.deepEqual(h.answers, []);
  h.advance(1);
  assert.deepEqual(h.answers,[{text:'1番', command:'1', at:280}]);
  h.send('1番',true);
  h.advance(500);
  assert.equal(h.answers.length,1);
  h.conversation.stop();
});

test('rapid revisions and retractions cancel a tentative number', async () => {
  const h = earlyNumberHarness();
  await h.start();
  h.session.onspeechstart();
  h.send('いち');
  h.advance(100);
  h.send('一番の取引先に');
  h.advance(400);
  h.send('さん');
  h.advance(99);
  h.session.onresult({resultIndex:0,results:[]});
  h.advance(400);
  assert.deepEqual(h.answers, []);
  h.send('1');
  h.advance(90);
  h.send('3');
  h.advance(200);
  assert.deepEqual(h.answers, []);
  h.send('3',true);
  assert.equal(h.answers[0].command,'3');
  h.advance(300);
  assert.equal(h.answers.length,1);
  h.conversation.stop();
});

test('no speech, missing echo suppression, or an obsolete question cannot advance early', async () => {
  const h = earlyNumberHarness();
  await h.start();
  h.send('1');
  h.advance(400);
  assert.deepEqual(h.answers,[]);
  h.session.onspeechstart();
  h.send('1');
  h.conversation.update({question:{}});
  h.advance(400);
  assert.deepEqual(h.answers,[]);
  h.session.onspeechstart();
  h.send('1');
  h.conversation.update({present:false});
  h.advance(400);
  assert.deepEqual(h.answers,[]);
  h.conversation.stop();

  const unprotected = earlyNumberHarness({protectedTrack:false});
  await unprotected.start();
  unprotected.session.onspeechstart();
  unprotected.send('3');
  unprotected.advance(800);
  assert.deepEqual(unprotected.answers,[]);
  unprotected.conversation.stop();
});

test('every displayed digit works without 番, including the review and correction screens', () => {
  const kana = ['ぜろ','いち','に','さん','よん','ご','ろく','なな','はち','きゅう'];
  for (const state of [
    {step:'employee'}, {step:'route'}, {step:'deliveryType'}, {step:'purposeChoice'},
    {step:'department'}, {step:'staff',departmentId:'sales'}, {step:'companyCheck'},
    {step:'nameCheck'}, {step:'nameReadingChoice',nameReadingOptions:['あべ','あんべ']},
    {step:'confirm'}, {step:'confirm',correcting:true},
  ]) {
    const info = choicesFor(state);
    for (const {value} of info.options) {
      for (const text of [kana[value],value,'〇一二三四五六七八九'[value]]) {
        assert.equal(selectGuideInterruption(transcripts(text), info), value, state.step+' '+text);
        assert.equal(selectSpeechAnswer(transcripts(text), info).text, value);
      }
    }
    for (const n of [0,9]) assert.equal(selectGuideInterruption(transcripts(kana[n]), info),String(n));
  }
  assert.equal(selectGuideInterruption(transcripts('いち'),choicesFor({step:'confirm',correcting:true})),null);
});

test('only numbered turns use short utterances, then continuous recognition after silence', async () => {
  const h = earlyNumberHarness();
  await h.start();
  const short = h.session;
  assert.equal(short.continuous,false);
  h.advance(1100); await Promise.resolve();
  const waiting = h.session;
  assert.notEqual(waiting,short);
  assert.equal(waiting.track,short.track);
  assert.equal(waiting.continuous,true);
  h.advance(5000); await Promise.resolve();
  assert.equal(h.session,waiting);
  h.session.onspeechstart();
  h.send('に',true);
  assert.equal(h.answers[0].command,'2');
  h.conversation.stop();
  for (const step of ['company','visitorName']) {
    const v = earlyNumberHarness({step});
    await v.start();
    const original = v.session;
    assert.equal(original.continuous,true);
    v.advance(2500); await Promise.resolve();
    assert.equal(v.session,original);
    v.conversation.stop();
  }
});

test('the quiet timer cannot restart the mic during a word or after leaving', async () => {
  for (const mode of ['level','raw','speech','hidden']) {
    const h = earlyNumberHarness({recentVoice:()=>mode==='level',micSignal:()=>mode==='raw'});
    await h.start();
    const original = h.session;
    h.advance(1000);
    if (mode==='speech') original.onspeechstart();
    if (mode==='hidden') h.conversation.update({visible:false});
    h.advance(1100); await Promise.resolve();
    assert.equal(h.session,original);
    original.onspeechstart();
    h.send('いち',true);
    assert.deepEqual(h.answers.map(a=>a.command),mode==='hidden'?[]:['1']);
    h.conversation.stop();
  }
});

test('empty, unmatched and missing results reopen a fresh recognizer without joining 1 + 1', async () => {
  for (const mode of ['empty','nomatch','end']) {
    const h = earlyNumberHarness();
    await h.start();
    const old = h.session;
    old.onspeechstart();
    h.send('一');
    if (mode==='empty') h.send('',true);
    if (mode==='nomatch') old.onnomatch();
    old.onend();
    h.advance(0); await Promise.resolve();
    assert.notEqual(h.session,old);
    assert.equal(h.session.track,old.track);
    assert.equal(h.status,'interruptible');
    assert.equal(h.misses.length,1);
    assert.deepEqual(h.drafts,['一','']);
    old.onresult({resultIndex:0,results:[Object.assign(transcripts('1'),{isFinal:true})]});
    h.advance(400);
    assert.deepEqual(h.answers,[]);
    h.session.onspeechstart();
    h.send('いち',true);
    assert.deepEqual(h.answers.map(a=>a.command),['1']);
    h.conversation.stop();
  }
});

test('1 / 7 conflicts on department choices prompt a retry without guessing', async () => {
  for (const earlierSeven of [true,false]) {
    const h = earlyNumberHarness({step:'department'});
    await h.start();
    h.session.onspeechstart();
    if (earlierSeven) h.send('七');
    h.advance(120);
    h.send('一番');
    h.advance(800);
    assert.deepEqual(h.answers,[]);
    h.send('一番',true,...(earlierSeven ? [] : ['7番']));
    h.advance(0); await Promise.resolve();
    assert.deepEqual(h.misses,['one-or-seven']);
    assert.deepEqual(h.answers,[]);
    h.session.onspeechstart();
    h.send('なな',true);
    assert.deepEqual(h.answers.map(a=>a.command),['7']);
    h.conversation.stop();
  }
  const h = earlyNumberHarness({step:'department'});
  await h.start();
  h.session.onspeechstart();
  h.send('いち',true);
  assert.equal(h.answers[0].command,'1');
  h.conversation.stop();
});

test('a leaked guide followed by its own isolated 一番 cannot answer the question', async () => {
  const guideText = GUIDED_TEXTS.guideRoute;
  assert.equal(guideListEcho('いち',guideText),false);
  assert.equal(guideListEcho('ご用件を番号でお答えください',guideText),true);
  const h = earlyNumberHarness({guideText});
  await h.start();
  h.session.onspeechstart();
  h.send('ご用件を番号でお答えください',true);
  h.session.onend();
  h.advance(150); await Promise.resolve();
  h.session.onspeechstart();
  h.send('1番');
  h.advance(750);
  h.send('一番',true);
  assert.deepEqual(h.answers,[]);
  h.session.onspeechstart();
  h.send('さん',true);
  assert.equal(h.answers[0].command,'3');
  h.conversation.stop();
});

test('the final cue refreshes a silent wait without cutting a visitor off', async () => {
  for (const mode of ['quiet','speaking','recent']) {
    let level = false;
    const h = earlyNumberHarness({recentVoice:()=>level});
    await h.start();
    h.advance(1100); await Promise.resolve();
    const waiting = h.session;
    if (mode==='speaking') waiting.onspeechstart();
    if (mode==='recent') level = true;
    h.conversation.update({speaking:false,answerDuringGuide:false,guideText:''});
    h.conversation.update({speaking:true,answerDuringGuide:true,guideText:'どうぞ。',continueQuestion:true,finalCue:true});
    h.advance(0); await Promise.resolve();
    assert.equal(h.session===waiting,mode!=='quiet');
    assert.equal(h.session.track,waiting.track);
    if (mode!=='speaking') h.session.onspeechstart();
    h.send('さん',true);
    assert.equal(h.answers[0].command,'3');
    h.conversation.stop();
  }
});

test('tied numbers and conflicting corrections never select a choice in either listening phase', () => {
  for (const [step,top,runner] of [
    ['route','1','2'], ['department','しちばん','一番'], ['department','1','7'],
    ['companyCheck','はい','訂正'], ['nameCheck','2','はい'],
    ['confirm','1','2'], ['confirm','訂正','1'], ['confirm','いち','訂正'],
  ]) {
    const info = choicesFor({step});
    for (const candidates of [transcripts(top,runner), [{transcript:top,confidence:.82},{transcript:runner,confidence:.79}]]) {
      assert.equal(selectGuideInterruption(candidates,info),null,step);
      assert.equal(guideNumberCandidate(candidates,info,[]),null,step);
      assert.equal(selectSpeechAnswer(candidates,info).unclear,true,step);
      assert.ok(inspectNumber(candidates,info,false));
    }
  }
  const info = choicesFor({step:'confirm'});
  assert.equal(selectSpeechAnswer(transcripts('いち','1','一番'),info).text,'1');
  assert.equal(selectGuideInterruption(clearLeader('2','1'),info),'2');
});

test('a provisional one cannot complete the reception before a final decision', async () => {
  const h = earlyNumberHarness({step:'confirm'});
  await h.start();
  h.session.onspeechstart();
  h.send('1');
  h.advance(1250);
  assert.deepEqual(h.answers,[]);
  h.send('1',true,'2');
  h.advance(0); await Promise.resolve();
  assert.deepEqual(h.answers,[]);
  assert.deepEqual(h.misses,['ambiguous']);
  h.session.onspeechstart();
  h.send('いち',true);
  assert.deepEqual(h.answers.map(a=>a.command),['1']);
  h.conversation.stop();
});

test('a weaker seven behind 父 asks for なな, without picking seven or one', async () => {
  const info = choicesFor({step:'department'});
  for (const text of ['父','父は','吉']) {
    const alternatives=transcripts(text,'7');
    assert.equal(selectGuideInterruption(alternatives,info),null);
    assert.equal(selectSpeechAnswer(alternatives,info).reason,'seven-hint');
    assert.match(retryMessage(inspectNumber(alternatives,info),info),/なな/);
  }
  const h = earlyNumberHarness({step:'department'});
  await h.start();
  h.session.onspeechstart();
  h.send('父',true,'七');
  h.advance(0); await Promise.resolve();
  assert.deepEqual(h.answers,[]);
  assert.deepEqual(h.misses,['seven-hint']);
  h.session.onspeechstart();
  h.send('なな',true);
  assert.deepEqual(h.answers.map(a=>a.command),['7']);
  h.conversation.stop();
});

test('company fragments and guide echoes cannot enter the summary before or after playback', () => {
  const company = {step:'company'};
  for (const text of ['株式会社','株式会社です。','有限会社','会社名は、合同会社です','どうぞ。','会社名','会社名だけをお話しください',SHORT_GUIDE_TEXTS.guideCompany]) {
    assert.equal(selectGuideInterruption(transcripts(text),choicesFor(company)),null,text);
    const reply=respond(text,company);
    assert.equal(reply.state.step,'company');
    assert.equal(reply.state.company,undefined);
    assert.equal(reply.unrecognized,true);
  }
  assert.equal(respond('株式会社青空です',company).state.company,'株式会社青空');
  assert.equal(respond('青空株式会社',company).state.company,'青空株式会社');
});

test('a legal form can precede a separate company final only within the same turn', () => {
  let now=0;
  const prefix=createCompanyPrefix(()=>now);
  assert.equal(prefix.remember('株式会社'),true);
  assert.equal(prefix.remember('青空です'),false);
  assert.equal(prefix.join('青空です'),'株式会社青空');
  assert.equal(prefix.join('青空です'),'青空です');
  for (const text of ['株式会社青空','青空株式会社','個人です','最初から','9','キャンセル','やり直し','合同会社ひかり']) {
    prefix.remember('株式会社');
    assert.equal(prefix.join(text),text);
  }
  prefix.remember('株式会社');
  now+=5100;
  assert.equal(prefix.join('ひかり'),'ひかり');
  prefix.remember('株式会社');
  prefix.clear();
  assert.equal(prefix.join('ひかり'),'ひかり');
});

test('explicit restart commands reset the current visit during prompts and after playback', () => {
  for (const step of ['employee','route','purposeChoice','deliveryType','department','staff','company','companyCheck','visitorName','nameReadingChoice','nameCheck','confirm']) {
    const previous={step,company:'株式会社青空',visitor:'ヤマダ',departmentId:'sales',history:[{step:'route'}],nameReadingOptions:['ヤマダ']};
    for (const text of ['最初から','さいしょから。','やり直し','やりなおしてください','最初からもう一度お願いします','リセット']) {
      assert.equal(selectGuideInterruption(transcripts(text),choicesFor(previous)),'最初から',step);
      assert.deepEqual(respond(text,previous).state,{role:'guest',step:'route'});
    }
  }
  for (const text of ['最初から最後まで','やり直しの相談','株式会社リセット','もう一度','9','0']) assert.equal(restartReply(text),false,text);
  assert.equal(respond('もう一度',{step:'company'}).state.step,'company');
});

test('unsupported speech suggests only available actions and each retry has a specific prompt', () => {
  const status={enabled:true,supported:false,active:true,present:true,audible:true};
  for(const speaking of [true,false]){
    const menu=conversationCue({...status,speaking});
    const field=conversationCue({...status,speaking,voiceLabel:'会社名'});
    assert.match(menu.title,/画面の番号/);
    assert.match(field.detail,/受付スタッフ/);
    assert.doesNotMatch(JSON.stringify([menu,field]),/文字入力|マイクON/);
  }
  assert.match(retryMessage('ambiguous',{}),/一つ/);
  assert.match(retryMessage('one-or-seven',{}),/いち.*なな/);
  assert.match(retryMessage('company-prefix',{}),/会社名/);
  assert.match(retryMessage('',{voiceField:true}),/お名前/);
});

test('the buffered mic only refreshes on the first delayed onset and ignores stale events', async () => {
  let sound=false;
  const h = earlyNumberHarness({canDetectOnset:true,micSignal:()=>sound});
  await h.start();
  const old=h.session;
  h.advance(680); sound=true;
  h.advance(24); await Promise.resolve();
  const fresh=h.session;
  assert.notEqual(old,fresh);
  assert.equal(old.track,fresh.track);
  assert.equal(fresh.continuous,false);
  old.onspeechstart();
  old.onresult({resultIndex:0,results:[Object.assign(transcripts('2'),{isFinal:true})]});
  assert.deepEqual(h.answers,[]);
  sound=false; h.advance(550);
  sound=true; h.advance(100); await Promise.resolve();
  assert.equal(h.session,fresh);
  fresh.onspeechstart(); h.send('いち',true);
  assert.deepEqual(h.answers.map(a=>a.command),['1']);
  h.conversation.stop();
});

test('an idle prepared mic only switches on the final cue, never during a short reply', async () => {
  for(const mode of ['quick','spoken','silent']) {
    let sound=false;
    const h=earlyNumberHarness({canDetectOnset:true,micSignal:()=>sound});
    await h.start();
    const first=h.session;
    h.advance(150);
    if(mode==='quick')sound=true;
    if(mode==='spoken')first.onspeechstart();
    h.advance(4800); await Promise.resolve();
    assert.equal(h.session,first);
    h.conversation.update({speaking:false,answerDuringGuide:false,guideText:''});
    h.conversation.update({speaking:true,answerDuringGuide:true,guideText:'どうぞ。',continueQuestion:true,finalCue:true});
    h.advance(0); await Promise.resolve();
    assert.equal(h.session===first,mode!=='silent');
    assert.equal(h.session.continuous,mode==='silent');
    h.conversation.stop();
  }
});

test('menus with seven preserve the start of the consonant and never re-arm on its vowel', async () => {
  let sound=false;
  const h=earlyNumberHarness({step:'department',canDetectOnset:true,micSignal:()=>sound});
  await h.start();
  const first=h.session;
  h.advance(600);
  sound=true;
  h.advance(600); await Promise.resolve();
  assert.equal(h.session,first);
  first.onspeechstart();
  h.send('しちばん',true);
  assert.deepEqual(h.answers.map(a=>a.command),['7']);
  h.conversation.stop();
});

test('a low-scored seven behind a confident one still guards against a misheard しちばん', () => {
  const options=choicesFor({step:'department'});
  const versions=clearLeader('一番','7番','七番');
  assert.equal(selectGuideInterruption(versions,options),null);
  assert.equal(selectSpeechAnswer(versions,options).reason,'one-or-seven');
  assert.equal(inspectNumber(versions,options,false),'one-or-seven');
  assert.equal(guideNumberCandidate(versions,options,[]),null);
  assert.equal(selectGuideInterruption(clearLeader('一番','1番'),options),'1');
  assert.equal(selectGuideInterruption(versions,choicesFor({step:'route'})),'1');
});

test('an isolated legal form keeps the microphone ready for either speechend ordering', async () => {
  for (const order of ['end-first','final-first','same-event']) {
    const prefix=createCompanyPrefix();
    const answers=[], notices=[];
    let mic, status, queued;
    class Recognition {
      start() { mic=this; this.onstart(); }
      abort() {}
    }
    const listener=createHandsfree({
      Recognition,
      input:{getTrack:async()=>({}),setOpen(){},release(){},echoProtected:true},
      companyPrefix:text=>prefix.remember(text),
      onText:text=>answers.push(prefix.join(text)), onUnheard:value=>notices.push(value),
      onStatus:value=>{status=value;},
      schedule(fn) {queued=fn;return fn;},unschedule(){},
    });
    listener.update({active:true,present:true,enabled:true,speaking:false,question:{},numbered:false});
    queued(); await Promise.resolve();
    const first=mic;
    const final=text=>Object.assign(transcripts(text),{isFinal:true});
    first.onspeechstart();
    if(order==='end-first')first.onspeechend();
    const results=[final('株式会社')];
    if(order==='same-event')results.push(final('青空です'));
    first.onresult({resultIndex:0,results});
    if(order==='final-first')first.onspeechend();
    if(order!=='same-event'){
      assert.equal(status,'listening',order);
      assert.equal(mic,first);
      assert.deepEqual(answers,[]);
      mic.onspeechstart();
      mic.onresult({resultIndex:1,results:[...results,final('青空です')]});
    }
    assert.deepEqual(notices,['company-prefix']);
    assert.deepEqual(answers,['株式会社青空']);
    listener.stop();
  }
});

test('the next numbered list refreshes a quiet greeting only, without cutting off an answer', async () => {
  for (const mode of ['quiet','speech','raw','recent']) {
    let sound=false;
    const h=earlyNumberHarness({canDetectOnset:true,micSignal:()=>sound,recentVoice:()=>mode==='recent'});
    await h.start();
    const initial=h.session;
    h.advance(3600);
    if(mode==='speech')initial.onspeechstart();
    if(mode==='raw')sound=true;
    h.conversation.update({speaking:true,answerDuringGuide:true,continueQuestion:true,
      question:h.question,numberList:true,guideText:GUIDED_TEXTS.guideRoute});
    h.advance(0); await Promise.resolve();
    assert.equal(h.session===initial,mode!=='quiet',mode);
    assert.equal(h.session.continuous,mode==='quiet',mode);
    const after=h.session;
    h.conversation.update({speaking:true,answerDuringGuide:true,continueQuestion:true,
      question:h.question,numberList:true,guideText:GUIDED_TEXTS.guideRoute});
    h.advance(0); await Promise.resolve();
    assert.equal(h.session,after);
    h.conversation.stop();
  }
});

test('the same choice spoken twice is one answer and one displayed number', () => {
  const route = choicesFor({step:'route'});
  for (const word of ['11','１１番','１番、１番','一番一番','一番。1番。','いち、いち','いちばん いちばん','イチバンイチバン','十一番です','111','1 1番','はい、1番、1番']) {
    const words = transcripts(word);
    assert.equal(menuTranscript(word,route),'1番',word);
    assert.equal(selectGuideInterruption(words,route),'1',word);
    assert.deepEqual(selectSpeechAnswer(words,route),{text:'1',heard:'1番'},word);
    assert.deepEqual(respond(word),respond('1'),word);
  }
  assert.equal(guideNumberCandidate(transcripts('１１番'),route,[])?.answer,'1');
  assert.equal(guideNumberCandidate(transcripts('11'),route,[]),null);
  assert.equal(selectSpeechAnswer(transcripts('111','11','一番'),route).text,'1');
  for (const [word,value] of [['22','2'],['二十二番','2'],['さん さん','3'],['33番','3'],['なな番、七番','7'],['77番','7']]) {
    const info = value === '7' ? choicesFor({step:'department'}) : route;
    assert.equal(selectGuideInterruption(transcripts(word),info),value,word);
    assert.equal(selectSpeechAnswer(transcripts(word),info).heard,value+'番',word);
  }
});

test('a repeat must be an entire offered choice, never a command, field or mixed answer', () => {
  const route = choicesFor({step:'route'});
  for (const word of ['1番、2番','1番11月','1番の人','11月','十一月','11番ではなく2番','12','1か2','00','99','1111','77','500','1.1','1-1']) {
    assert.equal(menuTranscript(word,route),word);
    assert.equal(selectGuideInterruption(transcripts(word),route),null,word);
    assert.ok(respond(word).unrecognized,word);
  }
  assert.equal(spokenNumber('11番'),null);
  assert.equal(menuTranscript('11番',{options:[...route.options,{value:'11'}]}),'11番');
  assert.equal(menuTranscript('11番',choicesFor({step:'confirm',correcting:true})),'11番');
  for (const info of [choicesFor({step:'company'}),choicesFor({step:'visitorName'})]) {
    for (const text of ['株式会社11','11','ナナナナ','イチイチ']) {
      assert.equal(menuTranscript(text,info),text);
      assert.deepEqual(selectSpeechAnswer(transcripts(text),info),{text});
    }
  }
});

test('repeated choices keep ambiguity checks and do not complete reception on interim speech', async () => {
  const dept = choicesFor({step:'department'});
  assert.equal(inspectNumber(clearLeader('11番','7番'),dept,false),'one-or-seven');
  assert.equal(inspectNumber(transcripts('1番','77番'),dept,false),'one-or-seven');
  assert.equal(inspectNumber(transcripts('11'),dept,true),'one-or-seven');
  const h = earlyNumberHarness({step:'confirm'});
  await h.start();
  h.session.onspeechstart();
  h.send('11番');
  h.advance(1300);
  assert.equal(h.answers.length,0);
  h.send('11番',true,'2番');
  h.advance(0); await Promise.resolve();
  assert.deepEqual(h.misses,['ambiguous']);
  assert.equal(h.answers.length,0);
  h.session.onspeechstart();
  h.send('11番',true,'1番');
  assert.deepEqual(h.answers.map(a=>a.command),['1']);
  h.conversation.stop();
});

test('continued speech is kept out of the next question, then a fresh one is accepted', async () => {
  let sound=true;
  const h=earlyNumberHarness({micSignal:()=>sound,canDetectOnset:true});
  await h.start();
  const previous=h.session;
  previous.onspeechstart();
  h.send('1番');
  h.advance(280);
  assert.deepEqual(h.answers.map(a=>a.command),['1']);
  h.conversation.update({question:{step:'purposeChoice'},speaking:true,numbered:true});
  h.advance(200); await Promise.resolve();
  assert.equal(h.session,previous);
  h.send('11番',true);
  sound=false; h.advance(45);
  sound=true; h.advance(100); await Promise.resolve();
  assert.equal(h.session,previous);
  assert.equal(h.answers.length,1);
  sound=false; h.advance(125); await Promise.resolve();
  assert.notEqual(h.session,previous);
  h.session.onspeechstart();
  h.send('いち',true);
  assert.deepEqual(h.answers.map(a=>a.command),['1','1']);
  h.conversation.stop();
});

test('a noisy handover is bounded, and quiet answers do not incur a fixed delay', async () => {
  for (const noisy of [false,true]) {
    const h=earlyNumberHarness({micSignal:()=>noisy});
    await h.start();
    const previous=h.session;
    previous.onspeechstart();
    h.send('11',true);
    h.advance(0); await Promise.resolve();
    assert.equal(h.session===previous,noisy);
    h.advance(850); await Promise.resolve();
    assert.notEqual(h.session,previous);
    assert.equal(h.answers.length,1);
    h.conversation.stop();
  }
});

const japaneseVoice = (name, extra = {}) => ({name, lang:'ja-JP', localService:true, ...extra});

test('the Japanese female name voice wins over the first and default male voices', () => {
  const male = japaneseVoice('Otoya（拡張）',{default:true});
  const basic = japaneseVoice('Kyoko');
  const enhanced = japaneseVoice('Kyoko（拡張）');
  const haruka = japaneseVoice('Microsoft Haruka - Japanese (Japan)');
  const choose = (...voices) => deviceNameVoice({getVoices:()=>voices});
  assert.equal(choose(male,basic,enhanced),enhanced);
  assert.equal(choose(male,basic),basic);
  assert.equal(choose(male,haruka),haruka);
  assert.equal(choose(male,japaneseVoice('Eddy'),japaneseVoice('Unknown'),
    japaneseVoice('Kyoko',{localService:false}),japaneseVoice('Sandy',{lang:'en-US'})),null);
});

function simulatedSpeech(t,voices=[]) {
  const played = [];
  const synth = Object.assign(new EventTarget(),{
    getVoices:()=>voices, speak:u=>played.push(u), cancel(){},
    change(...next){voices=next;this.dispatchEvent(new Event('voiceschanged'));},
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis,'window');
  const w = {speechSynthesis:synth, SpeechSynthesisUtterance:class { constructor(text){this.text=text;} }};
  Object.defineProperty(globalThis,'window',{value:w,configurable:true});
  t.after(()=>{
    cancelNameVoice();
    if (previous) Object.defineProperty(globalThis,'window',previous);
    else delete globalThis.window;
  });
  return {played,synth};
}

test('late voice discovery waits for a suitable voice and speaks once', t => {
  const {played,synth} = simulatedSpeech(t);
  let finished=0;
  speakDeviceName('てすとさん',{onend:()=>finished++});
  synth.change(japaneseVoice('Otoya'));
  assert.equal(played.length,0);
  synth.change(japaneseVoice('Otoya'),japaneseVoice('Kyoko'));
  synth.change(japaneseVoice('Kyoko (Enhanced)'));
  assert.equal(played.length,1);
  assert.equal(played[0].text,'てすとさん');
  assert.equal(played[0].lang,'ja-JP');
  assert.equal(played[0].voice.name,'Kyoko');
  played[0].onend();
  assert.equal(finished,1);
});

test('a cancelled name cannot be read when the voice list arrives later', t => {
  const {played,synth} = simulatedSpeech(t);
  speakDeviceName('てすとさん',{onend:assert.fail,onerror:assert.fail});
  cancelNameVoice();
  synth.change(japaneseVoice('Kyoko'));
  assert.equal(played.length,0);
});

test('the preview uses the same local voice for a complete unrecorded name', async t => {
  const {played}=simulatedSpeech(t,[japaneseVoice('Otoya'),japaneseVoice('Kyoko')]);
  const person=registrationFromKana('full','ヤマダ','テスト');
  const done=previewName(person);
  // nameLine checks full-name audio asynchronously before falling back.
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(played.length,1);
  assert.equal(played[0].text,'やまだてすとさん');
  assert.equal(played[0].voice.name,'Kyoko');
  played[0].onend();
  assert.equal(await done,true);
});

test('no female voice gives setup guidance instead of using a male or remote default', async t => {
  const {played}=simulatedSpeech(t,[japaneseVoice('Otoya'),japaneseVoice('Kyoko',{localService:false})]);
  await assert.rejects(previewName({name:'テスト',reading:'てすと'}),/日本語の女性音声/);
  assert.deepEqual(played,[]);
});

test('short and stretched yon work during a prompt and after it, only for an offered four', () => {
  for (const state of [{step:'purposeChoice'}, {step:'confirm'}, {step:'confirm',correcting:true},
    {step:'nameReadingChoice',nameReadingOptions:['あ','い','う','え']}]) {
    const info=choicesFor(state);
    for (const word of ['よん','ヨン','４','四','よんばん','よーん','よおん','ヨォン','よんっ','よんー','4ん','ヨーン番です','4版','四盤']) {
      const values=transcripts(word);
      assert.equal(selectGuideInterruption(values,info), '4',word);
      assert.equal(selectSpeechAnswer(values,info).text,'4',word);
      assert.equal(guideNumberCandidate(values,info,[GUIDED_TEXTS[info.key]||''])?.answer,'4',word);
      assert.deepEqual(respond(word,state),respond('4',state),word);
    }
  }
  const options=choicesFor({step:'purposeChoice'});
  assert.equal(guideNumberCandidate(transcripts('44'),options,[]),null);
  assert.equal(selectGuideInterruption(transcripts('よーん、よん'),options),'4');
  assert.equal(respond('よん',{step:'purposeChoice'}).state.purpose,'その他のご用件');
  assert.equal(respond('よーん',{step:'confirm'}).state.step,'visitorName');
});

test('a partial yo is not a choice, nor is a sentence, prompt, company or personal name', () => {
  const info=choicesFor({step:'purposeChoice'});
  for (const text of ['よ','ヨ','よー','読ん','呼ん','読んでください','4番、その他。','4月','4人','4番と3番','よんですか','よーんばんではない','ヨン商事','山田四郎','1番、4番']) {
    assert.equal(selectGuideInterruption(transcripts(text),info),null,text);
    assert.equal(guideNumberCandidate(transcripts(text),info,[GUIDED_TEXTS.guidePurpose]),null,text);
    assert.ok(respond(text,{step:'purposeChoice'}).unrecognized,text);
  }
  for (const step of ['route','department','employee','deliveryType','companyCheck','nameCheck']) {
    const screen=choicesFor({step});
    for (const text of ['よん','4番','ヨーン','四版']) {
      assert.equal(selectGuideInterruption(transcripts(text),screen),null,text);
      assert.equal(guideNumberCandidate(transcripts(text),screen,[]),null,text);
    }
    assert.notEqual(inspectNumber(transcripts('よ'),screen,false),'four-hint');
  }
  for (const step of ['company','visitorName']) {
    const field=choicesFor({step});
    for (const text of ['ヨーン','よんっ','株式会社四番','ヨン商事']) {
      assert.equal(menuTranscript(text,field),text);
      assert.deepEqual(selectSpeechAnswer(transcripts(text),field),{text});
    }
  }
});

test('an isolated yo can develop into four, while a final fragment prompts a retry', async () => {
  const h=earlyNumberHarness({step:'purposeChoice',guideText:GUIDED_TEXTS.guidePurpose});
  await h.start();
  h.session.onspeechstart();
  h.send('よ');
  h.advance(700);
  assert.deepEqual(h.answers,[]);
  assert.deepEqual(h.misses,[]);
  h.send('よ',true,'4');
  h.advance(0); await Promise.resolve();
  assert.deepEqual(h.misses,['four-hint']);
  assert.match(retryMessage(h.misses[0],choicesFor(h.question)),/よんばん/);
  assert.equal(h.answers.length,0);
  h.session.onspeechstart();
  h.send('よ');
  h.send('ヨーン');
  h.advance(449);
  assert.equal(h.answers.length,0);
  h.advance(1); h.send('4',true);
  assert.deepEqual(h.answers.map(a=>a.command),['4']);
  h.conversation.stop();
});

test('competing choices and guide echoes do not become four', async () => {
  const info=choicesFor({step:'confirm'});
  assert.equal(selectSpeechAnswer(transcripts('4版','3番'),info).reason,'ambiguous');
  assert.equal(selectSpeechAnswer(transcripts('１','ヨーン'),info).reason,'ambiguous');
  assert.equal(guideNumberCandidate(transcripts('4','3'),info,[]),null);
  const h=earlyNumberHarness({step:'purposeChoice',guideText:GUIDED_TEXTS.guidePurpose});
  await h.start();
  h.session.onspeechstart();
  h.send('4');
  h.advance(300);
  h.send('4番、その他');
  h.advance(500);
  h.send('4番、その他',true);
  assert.equal(h.answers.length,0);
  h.conversation.stop();
});

test('digital gain suppresses softer spill, then recovers, and never gates a quiet reply by itself', async () => {
  const {createRecognitionInput}=await import('../../reception-leda/app/recognition-input.mjs');
  const timers=new Map(), gainEvents=[];
  let now=0,level=0;
  const track={readyState:'live',getSettings:()=>({echoCancellation:true}),addEventListener(){},stop(){}};
  const stream={getAudioTracks:()=>[track],getTracks:()=>[track]};
  function node(props={}){return {connect(other){return other;},disconnect(){},...props};}
  class FakeContext {
    get currentTime(){return now/1000;}
    state='running';
    async resume(){}
    async close(){}
    createMediaStreamSource(){return node();}
    createMediaStreamDestination(){return node({stream});}
    createAnalyser(){return node({getFloatTimeDomainData:s=>s.fill(level)});}
    createDelay(){return node({delayTime:{}});}
    createGain(){return node({gain:{value:1,setTargetAtTime(value){gainEvents.push(value);},cancelScheduledValues(){}}});}
    createDynamicsCompressor(){return node({threshold:{},knee:{},ratio:{},attack:{},release:{}});}
  }
  const input=createRecognitionInput({AudioContext:FakeContext,
    permissions:{query:async()=>({state:'granted'})},mediaDevices:{getUserMedia:async()=>stream},
    schedule(cb,ms){timers.set(cb,now+ms);return cb;},unschedule(cb){timers.delete(cb);}});
  function feed(power,ms) {
    level=power;
    for (const end=now+ms;now<end;){
      now+=20;
      for (const [cb,time] of [...timers]) if(time<=now){timers.delete(cb);cb();}
    }
  }
  input.setReplyFocus(true);
  input.setNumbered(true);
  assert.equal(await input.getTrack(),track);
  input.setOpen(true);
  feed(.014,400);
  assert.deepEqual(gainEvents,[]);
  feed(.18,240);
  assert.equal(gainEvents.at(-1),1);
  feed(.015,200);
  assert.ok(gainEvents.at(-1)<.1);
  feed(.015,1200);
  assert.equal(gainEvents.at(-1),1);
  input.setReplyFocus(false);
  assert.equal(timers.size,0);
  input.setNumbered(false);
  input.setReplyFocus(true);
  assert.equal(timers.size,0);
  input.setNumbered(true);
  input.setOpen(true);
  assert.equal(timers.size,1);
  input.release();
  assert.equal(timers.size,0);
});
