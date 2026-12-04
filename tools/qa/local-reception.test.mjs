import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandsfree } from '../../reception-leda/app/guided-handsfree.mjs';
import { choicesFor, initialReceptionState, respond, GUIDED_TEXTS, SHORT_GUIDE_TEXTS } from '../../reception-leda/app/guided-dialogue.mjs';
import { selectGuideInterruption, selectSpeechAnswer, spokenNumber } from '../../reception-leda/app/guided-speech-input.mjs';
import { conversationCue } from '../../reception-leda/app/conversation-cue.mjs';
import { committedNameReading, registrationFromKana, registrationKanaFields, validateRegistrationKana, validateRegistrationName } from '../../reception-leda/app/registration-name.mjs';
import { hasNameReading } from '../../reception-leda/app/name-confirmation.mjs';
import { configureLedaNameBank } from '../../reception-leda/app/name-library.mjs?v=20261021-leda-pitch-b-1';
import { nameLine } from '../../reception-leda/app/name-voice.js';

const transcripts = (...values) => values.map(transcript => ({ transcript }));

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
    const alternatives=transcripts(first,'一番','七番','7');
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
    const speech=transcripts(word,'二');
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
