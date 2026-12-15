import { respond, initialReceptionState, recognizeLateGuest, recognizeLateEmployee, choicesFor, GUIDED_TEXTS, SHORT_GUIDE_TEXTS } from './guided-dialogue.mjs?v=20261215-yon-1';
import { menuTranscript, selectSpeechAnswer, selectGuideInterruption, guideNumberCandidate, inspectNumber, guideListEcho, createCompanyPrefix } from './guided-speech-input.mjs?v=20261215-yon-1';
import { createChoicePanel } from './guided-panel.mjs?v=20261215-yon-1';
import { createHandsfree } from './guided-handsfree.mjs?v=20261215-repeat-1';
import { conversationCue } from './conversation-cue.mjs?v=20261215-yon-1';
import { createReceptionCard } from './guided-card.mjs?v=20261215-yon-1';
import { attachPanelLayout } from './panel-layout.mjs?v=20260915-panel-size-1';
import { createTurnIndicator } from './turn-indicator.mjs?v=20261202-reception-1';
import { createMicLevel } from './mic-level.mjs?v=20260915-prepared-input-1';
import { supportsPreparedInput, createRecognitionInput } from './recognition-input.mjs?v=20261215-yon-1';
const texts = await fetch(new URL('./dialogue-lines.json?v=20260915-delivery-addressee-1', import.meta.url)).then(r => {
  if (!r.ok) throw new Error('会話の台本を読み込めません');
  return r.json();
});
Object.assign(texts, GUIDED_TEXTS);
export const DIALOGUE_LINES = Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, {
  text, audio: `../../wide-desk-feedback/${key in GUIDED_TEXTS ? 'guided-audio' : 'audio'}/${key}.wav`, group: 'attend',
}]));

export function createConversation({ onSpeak, onInterrupt, onGuideVoice, onEnableAudio, onRestart, available, registeredNames = () => [] }) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const PREF = 'tsunagu-feedback-handsfree-enabled';
  let enabled = false, active = false, present = false, speaking = false, audible = true, state = {}, epoch = 0, micStatus = 'waiting';
  let issue = '', microphonePermission = null;
  let speechKey = '', guideText = '';
  let recentInputAt = -Infinity;
  let voiceActivityAt = 0;
  let visitorSpeaking = false;
  let completed = false;
  const companyPrefix = createCompanyPrefix();
  const choicePanel = createChoicePanel({ onAnswer: submit });
  const confirmation = createReceptionCard({ onAnswer: submit, onRestart: restartReception });
  const turnIndicator = createTurnIndicator();
  const recognitionInput = Recognition && supportsPreparedInput() ? createRecognitionInput() : null;
  const micLevel = createMicLevel({ onLevel(value) {
    turnIndicator.setLevel(value);
    if (speaking && micStatus === 'interruptible' && value > .20) recentInputAt = performance.now();
    // Catch the start of a real utterance before the remote speech-start event.
    if (!speaking && micStatus === 'listening' && value > .12) voiceActivityAt = Date.now();
  }, onReady: turnIndicator.setMeterReady, borrowStream: () => recognitionInput?.stream });
  try { enabled = localStorage.getItem(PREF) === 'true'; } catch { /* optional preference */ }
  const panel = document.createElement('section'); panel.className = 'conversation handsfree-conversation';
  panel.setAttribute('aria-label', '音声会話');
  panel.innerHTML = `<div class="turn-cue" role="status" aria-live="polite" aria-atomic="true"><span class="turn-label"></span><strong class="conversation-status"></strong><p class="turn-detail"></p></div>
    <p class="reception-question" data-question hidden></p>
    <div class="reception-summary" data-reception-summary hidden aria-live="polite"></div>
    <p class="conversation-note">確認用デモ：実際の電話・通知は行いません。</p>
    ${recognitionInput ? '<p class="conversation-note">番号・会社名・お名前の案内中も「マイクON」と出たらお答えいただけます。</p>' : ''}
    <div class="handsfree-summary"><button type="button" data-enable>マイクを許可</button><button type="button" data-disable hidden>音声会話を停止</button></div>
    <p class="conversation-note" data-setup>初回にマイクを許可すると、カメラの挨拶後にそのまま話せます。音声入力はブラウザの認識サービスへ送信される場合があります。</p>
    <details><summary>会話内容を確認</summary><div id="conversationBody">
      <p class="conversation-note">用件・配達・会社案内などの会話デモです。実際の呼び出し・予約・伝言送信は行いません。会話内容は保存しません。</p>
      <div class="conversation-log" role="log" aria-label="会話内容" aria-live="polite"></div>
    </div></details>`;
  document.body.append(panel);
  attachPanelLayout(panel);
  // Keep restart outside the collapsible/scrollable content so it remains
  // reachable after the large completion card has faded out.
  const restartButton = document.createElement('button');
  restartButton.type = 'button'; restartButton.className = 'conversation-restart';
  restartButton.textContent = 'もう一度受付を試す'; restartButton.hidden = true;
  panel.insertBefore(restartButton, panel.querySelector('.conversation-panel-content'));
  restartButton.addEventListener('click', restartReception);
  const q = s => panel.querySelector(s), log = q('.conversation-log'), status = q('.conversation-status');
  function renderReception() {
    choicePanel.show(state);
    if (!completed) confirmation.show(state);
    const labels = { employee: '社員の方へのご挨拶が終わりました。お取次ぎが必要なときはお声がけください。', delivery: 'お荷物の宛先をお答えください（例：やまだたろうさん）', recipient: 'お取次ぎ先をお答えください（例：やまだたろうさん／誰でもいい）', visitorName: 'あなたのお名前をお答えください', purpose: 'ご用件をお答えください', confirm: '内容は合っていますか？「はい」または「訂正」', correction: '「自分の名前」「担当者」「用件」とお答えください', done: '受付完了（確認用デモ）', cancelled: '今回の受付を取り消しました', finished: 'ご用件がありましたらお声がけください' };
    const prompt = q('[data-question]'); prompt.textContent = ['done','cancelled','finished'].includes(state.step) ? labels[state.step] : choicesFor(state).title; prompt.hidden = !active;
    renderSummary();
  }
  function renderSummary() {
    const summary = q('[data-reception-summary]'); summary.replaceChildren();
    const recipient = state.recipientReading || state.recipient;
    for (const [label, value] of [['お取次ぎ先', recipient], ['会社名',state.company], ['お名前', state.visitor], ['ご用件', state.purpose]]) {
      if (!value) continue;
      const row = document.createElement('p'); row.textContent = `${label}：${value}`; summary.append(row);
    }
    summary.hidden = !summary.children.length;
    if (state.step === 'done') { const note = document.createElement('p'); note.textContent = '実際の電話・通知は送信していません。受付スタッフへお声がけください。'; summary.append(note); summary.hidden = false; }
  }
  const needsMicrophonePermission = () => microphonePermission === "prompt" || microphonePermission === "denied";
  const voiceEnabled = () => enabled && !needsMicrophonePermission();
  function canAnswerGuide() {
    const info = choicesFor(state);
    return Boolean(info.options.length || info.voiceField)
      && (speechKey === info.key || speechKey === "guideGoAhead" || answerableIntros.has(speechKey));
  }
  function renderCue() {
    if (completed) {
      turnIndicator.hide(); micLevel.setListening(false);
      q('.turn-cue').hidden = false;
      q('.turn-cue').setAttribute('aria-live', 'polite');
      panel.dataset.turn = 'waiting'; q('.turn-label').textContent = 'デモ終了';
      status.textContent = '受付デモが終了しました'; q('.turn-detail').textContent = issue || '「もう一度受付を試す」ボタンで、挨拶から再開できます。'; return;
    }
    const cue = conversationCue({ speaking, enabled: voiceEnabled(), expectingAnswer: active && present && canAnswerGuide(), supported: Boolean(Recognition), audible, active, present, visible: !document.hidden, micStatus, voiceLabel: choicesFor(state).voiceField ? (state.step === 'visitorName' ? 'お名前' : '会社名') : '', issue });
    confirmation.setSpeaking(speaking, cue.duringGuide, cue.mode === 'error');
    const visible = !document.hidden && (active && present || speaking);
    turnIndicator.show(cue, { visible, host: confirmation.cueHost || choicePanel.cueHost });
    choicePanel.setCue(cue);
    micLevel.setListening(visible && cue.mode === 'listening');
    q('.turn-cue').hidden = visible;
    q('.turn-cue').setAttribute('aria-live', visible ? 'off' : 'polite');
    panel.dataset.turn = cue.mode;
    // Avoid repeated live-region announcements when the cue has not changed.
    if (status.textContent === cue.title && q('.turn-detail').textContent === cue.detail) return;
    q('.turn-label').textContent = cue.label; status.textContent = cue.title; q('.turn-detail').textContent = cue.detail;
  }
  function append(who, text) {
    const p = document.createElement('p'); p.className = who === 'あなた' ? 'from-visitor' : 'from-tsunagu';
    const label = document.createElement('strong'); label.textContent = who + '：';
    p.append(label, document.createTextNode(text)); log.append(p);
    while (log.children.length > 30) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
  }
  const answerableIntros = new Set(['welcome', 'chatRecognizedGuest', 'chatRecognizedDelivery',
    'chatRecognizedEmployee', 'guideGeneral', 'guideRetry', 'guideUnclear']);
  const spokenLine = key => SHORT_GUIDE_TEXTS[key] ?? texts[key];
  const listener = createHandsfree({ Recognition, input: recognitionInput, onGuideVoice,
    onInterim(text) {
      if (state.step === 'confirm') {
        // The numbered panel is hidden on review. Show a pending reply here
        // while waiting for the final recognition alternatives.
        const pending = Boolean(text) && !state.correcting
          && selectSpeechAnswer([{transcript:text}],choicesFor(state)).text === '1';
        confirmation.setPendingCompletion(pending);
      } else choicePanel.setHeard(menuTranscript(text,choicesFor(state)),true);
    },
    onUnheard(reason) {
      if (reason !== 'company-prefix') recentInputAt = -Infinity;
      if (state.step === 'confirm') confirmation.showUnheard(reason);
      else choicePanel.showUnheard(reason);
    },
    matchesGuide: guideListEcho,
    companyPrefix: text => state.step === 'company' && companyPrefix.remember(text),
    recentVoice: () => performance.now() - recentInputAt < 2200,
    checkNumber(values, heardSeven) {
      return inspectNumber(values, choicesFor(state), heardSeven);
    },
    selectInterruption(alternatives, recognizedSpeechStart, guideSources) {
      // Require visitor-side mic activity as well as an explicit answer.
      if (!recognizedSpeechStart && performance.now() - recentInputAt > 2200) return null;
      return selectGuideInterruption(alternatives, choicesFor(state), guideSources);
    },
    selectEarlyNumber(alternatives, guideSources) {
      return guideNumberCandidate(alternatives, choicesFor(state), guideSources, Boolean(state.history?.length));
    },
    onText(text,alternatives,interruption) {
      const info = choicesFor(state);
      const selected = interruption ? {text:interruption,heard:menuTranscript(text,info)} : selectSpeechAnswer(alternatives,info);
      const answer = state.step === 'company' ? companyPrefix.join(selected.text) : selected.text;
      submit(answer,answer !== selected.text ? answer : selected.heard || text,true);
    },
    onVoiceActivity(value) { visitorSpeaking = value; voiceActivityAt = Date.now(); turnIndicator.setVoiceActivity(value); }, onStatus(code) {
    // This is a NEW listening turn, not the previous visitor's pending answer.
    // Do not carry its four-second greeting suppression past the AI reply.
    if (code === 'listening') { visitorSpeaking = false; voiceActivityAt = 0; }
    micStatus = code;
    renderCue();
    if (['permission', 'network', 'unavailable'].includes(code)) {
      q('[data-enable]').hidden = false;
      q('[data-enable]').textContent = code === 'network' ? '再接続' : 'マイクを許可';
    }
  } });
  function sync() {
    if (!present || !active || !voiceEnabled() || !audible || state.step !== 'company') companyPrefix.clear();
    const canRestart = completed && active && present && !document.hidden && available() && typeof onRestart === 'function';
    restartButton.hidden = !completed; restartButton.disabled = !canRestart;
    confirmation.setRestartEnabled(canRestart);
    confirmation.setEnabled(active && present && !completed && !document.hidden);
    choicePanel.setEnabled(active && present && !completed && !document.hidden, speaking);
    const answerDuringGuide = canAnswerGuide();
    const {options} = choicesFor(state);
    recognitionInput?.setReplyFocus(speaking && answerDuringGuide && options.some(o => o.value === '4'));
    listener.update({ enabled: voiceEnabled(), active: active && !completed, present, speaking, answerDuringGuide,
      continueQuestion: answerDuringGuide, question: state, guideText,
      finalCue: speechKey === 'guideGoAhead',
      numberList: speechKey === choicesFor(state).key && guideText.includes('1番'),
      numbered: Boolean(state.step && options.length),
      offersSeven: options.some(o => o.value === '7'), audible, visible: !document.hidden });
    q('[data-setup]').hidden = voiceEnabled() || !Recognition;
    q('[data-disable]').hidden = !voiceEnabled() || !Recognition;
    q('[data-enable]').hidden = !Recognition || (voiceEnabled() && !listener.blocked);
    renderCue();
  }
  function submit(text,heard=text,voice=false) {
    text = String(text).trim().slice(0, 300);
    if ((!text && !voice) || !active || !present || completed || !available() || document.hidden) return;
    companyPrefix.clear();
    voiceActivityAt = Date.now();
    issue = ''; speechKey = ''; speaking = true; sync(); onInterrupt();
    const result = respond(text, state);
    const nameAnswer = ['visitorName', 'nameReadingChoice'].includes(state.step);
    const nameDisplay = nameAnswer && result.state.step === 'nameCheck' ? result.state.visitor
      : nameAnswer && result.state.step === 'nameReadingChoice' ? 'お名前の読みを確認中' : '';
    append('あなた', nameDisplay || heard || '聞き取れませんでした');
    if (state.step === 'confirm' && result.key === 'guideComplete') {
      completed = true;
      confirmation.complete();
    }
    state = result.state; renderReception(); sync();
    choicePanel.setHeard(voice?(nameDisplay||heard):'');
    const own = ++epoch; append('つなぐ', [spokenLine(result.prefix),spokenLine(result.key)].filter(Boolean).join(''));
    const playReply = () => speakPrompt(result.key, () => {
      if (own !== epoch || !active) return;
      speaking = false; sync();
    }, () => {
      if (own !== epoch || !active) return;
      speaking = true; sync();
      issue = '返答音声を再生できません。右上の音声ボタンをご確認ください。'; renderCue();
    }, () => own === epoch && active);
    if (result.prefix) onSpeak(result.prefix, () => { if (own === epoch && active) playReply(); }, () => { if (own !== epoch || !active) return; speaking = false; issue = '音声を再生できません。画面の選択肢でも進められます。'; sync(); });
    else playReply();
  }
  function speakPrompt(key, onFinish, onFailure, isCurrent) {
    onSpeak(key, () => {
      if (!isCurrent()) return;
      if (key === 'guideGoAhead' || key !== choicesFor(state).key) { onFinish(); return; }
      append('つなぐ', texts.guideGoAhead);
      onSpeak('guideGoAhead', onFinish, onFailure);
    }, onFailure);
  }
  function close() {
    companyPrefix.clear();
    active = false; epoch++; state = {}; speaking = false; speechKey = ''; completed = false; confirmation.clear(); choicePanel.hide(); issue = ''; listener.update({ active: false });
    log.replaceChildren(); choicePanel.setHeard(''); renderReception(); sync();
  }
  async function restartReception() {
    if (!completed || !active || !present || document.hidden || !available() || typeof onRestart !== 'function') return;
    // Clear completion before invoking external callbacks: double clicks and
    // stale completion audio must not finish the newly started reception.
    close(); onInterrupt();
    try { await onRestart(); }
    catch {
      if (!present || document.hidden || active) return;
      active = true; completed = true;
      issue = '再開できませんでした。もう一度ボタンを押してください。'; sync();
    }
  }
  q('[data-enable]').addEventListener('click', async () => {
    if (!Recognition) return;
    q('[data-enable]').disabled = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
      stream.getTracks().forEach(track => track.stop());
      micLevel.permissionGranted();
      enabled = true; microphonePermission = 'granted'; issue = ''; micStatus = 'preparing';
      try { localStorage.setItem(PREF, 'true'); } catch { /* This session still works. */ }
      listener.retry(); onEnableAudio(); sync();
    } catch { issue = 'マイクを許可できませんでした。ブラウザのマイク設定をご確認ください。'; renderCue(); }
    finally { q('[data-enable]').disabled = false; }
  });
  q('[data-disable]').addEventListener('click', () => {
    enabled = false; issue = '';
    try { localStorage.setItem(PREF, 'false'); } catch { /* Always stop. */ }
    sync();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { close(); onInterrupt(); } else sync(); });
  window.addEventListener('pagehide', close);
  sync();
  // Chrome can forget a site permission while the page preference still says enabled.
  navigator.permissions?.query({ name: 'microphone' }).then(permission => {
    const refreshPermission = () => {
      microphonePermission = permission.state;
      if (microphonePermission === 'granted' && listener.blocked && micStatus === 'permission') listener.retry();
      sync();
    };
    permission.addEventListener?.('change', refreshPermission);
    refreshPermission();
  }).catch(() => {});
  return {
    get active() { return active; },
    get canAnnounceName() { return !completed && !speaking && !visitorSpeaking && micStatus !== 'processing' && Date.now() - voiceActivityAt > 800; },
    close,
    recognizeVisitor(identity) {
      if (!active || !present || completed || document.hidden) return null;
      const result = recognizeLateEmployee(state, identity) || recognizeLateGuest(state, identity);
      if (!result) return null;
      state = result.state; renderReception();
      append('つなぐ', texts[result.key]);
      return result.key;
    },
    beginReception(role, identity) { if (!active) { state = initialReceptionState(role, identity); log.replaceChildren(); renderReception(); } active = true; speaking = false; speechKey = ''; sync(); },
    setPresence(value) { if (present !== value) { present = value; sync(); } },
    setAudible(value) { if (audible !== value) { audible = value; issue = ''; sync(); } },
    speechStarted(key, text = '') {
      speaking = true; speechKey = key; guideText = text; issue = '';
      if (key !== 'guideGoAhead') recentInputAt = -Infinity;
      sync();
    },
    async waitForGuideMicrophone() {
      const deadline = performance.now() + 1000;
      while (recognitionInput && speaking && active && present && audible && !completed
          && voiceEnabled() && !listener.blocked && !document.hidden && canAnswerGuide()
          && micStatus !== 'interruptible' && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 40));
      }
    },
    repeatPrompt() {
      if (!active || completed || !present || document.hidden || !audible) return;
      const own = epoch;
      const key = choicesFor(state).key;
      speaking = true; sync(); append('つなぐ',spokenLine(key));
      speakPrompt(key, () => { if (own === epoch) {speaking=false;sync();} }, () => {if (own === epoch) {speaking=false;sync();}}, () => own === epoch && active);
    },
    speechFinished() { speaking = false; speechKey = ''; guideText = ''; sync(); },
  };
}
