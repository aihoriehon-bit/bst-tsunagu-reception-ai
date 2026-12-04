export function createHandsfree({ Recognition, onText, onStatus, onInterim = () => {}, onUnheard = () => {}, onVoiceActivity = () => {}, onGuideVoice = () => {}, selectInterruption = () => null, input = null, schedule = setTimeout, unschedule = clearTimeout }) {
  let enabled = false, active = false, present = false, audible = true, visible = true, speaking = false;
  let answerDuringGuide = false, guideText = '';
  let current = null, restart = null, watchdog = null, token = 0, failures = 0, blocked = false;
  let voiceActive = false;
  let warm = Boolean(input), preparing = false, started = false, inputUnsupported = false;
  let preparedSession = false;
  const voiceActivity = value => { if (voiceActive !== value) { voiceActive = value; onVoiceActivity(value); } };
  const baseEligible = () => Recognition && enabled && active && present && audible && visible && !blocked;
  const eligible = () => baseEligible() && (!speaking || warm);
  const interruptsGuide = () => speaking && answerDuringGuide && preparedSession && input.echoProtected;
  const listenStatus = () => interruptsGuide() ? 'interruptible' : speaking ? 'preparing' : 'listening';
  function stop() {
    input?.setOpen(false); preparing = false; started = false; preparedSession = false;
    onGuideVoice(false); voiceActivity(false);
    token++; unschedule(restart); unschedule(watchdog); restart = watchdog = null;
    const old = current; current = null;
    try { old?.abort(); } catch { /* already stopped */ }
  }
  function queue(delay = 650) {
    unschedule(restart); restart = null;
    if (eligible() && !current && !preparing) { onStatus('preparing'); restart = schedule(start, delay); }
  }
  function start() {
    restart = null;
    if (!eligible() || current || preparing) return;
    const own = ++token;
    if (!warm) { run(null, own); return; }
    preparing = true;
    input.getTrack().then(track => {
      if (own !== token || !eligible()) return;
      preparing = false;
      if (!track) { warm = false; input.release(); }
      if (eligible()) run(track, own);
    }).catch(() => {
      if (own !== token) return;
      preparing = false; warm = false; input.release();
      if (eligible()) run(null, own);
    });
  }
  function run(track, own) {
    const r = new Recognition(); current = r;
    preparedSession = Boolean(track);
    let error = '', beganDuringGuide = false, utteranceGuideText = '';
    started = false;
    r.lang = 'ja-JP'; r.continuous = Boolean(track); r.interimResults = true; r.maxAlternatives = 5;
    const valid = () => own === token && current === r && eligible();
    r.onstart = () => { if (valid()) {
      started = true;
      unschedule(watchdog); watchdog = null;
      // The first ordinary session may just have obtained microphone permission.
      // Retry preparing a gated track on the next AI turn, never mid-session.
      if (!track && input && !inputUnsupported) warm = true;
      input?.setOpen(!speaking || interruptsGuide()); onStatus(listenStatus());
    } };
    r.onspeechstart = () => {
      if (!valid()) return;
      beganDuringGuide = interruptsGuide();
      utteranceGuideText = beganDuringGuide ? guideText : '';
      if (beganDuringGuide) onGuideVoice(true);
      if (!speaking) voiceActivity(true);
    };
    r.onspeechend = () => {
      if (!valid()) return;
      onGuideVoice(false);
      if (!speaking) { voiceActivity(false); onStatus('processing'); }
    };
    r.onaudioend = () => { if (valid() && !speaking) onStatus('processing'); };
    r.onresult = event => {
      if (!valid() || (speaking && (!started || !interruptsGuide()))) return;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const alternatives = Array.from(result, item => ({
          transcript: String(item.transcript || '').trim().slice(0, 300), confidence: item.confidence,
        }));
        const text = alternatives[0]?.transcript || '';
        const needsInterruption = speaking || beganDuringGuide;
        const guideSources = [utteranceGuideText, guideText].filter(Boolean);
        const interruption = needsInterruption ? selectInterruption(alternatives, beganDuringGuide, guideSources) : null;
        if (!result.isFinal) {
          if (!needsInterruption || interruption) onInterim(text);
          continue;
        }
        const heardVoice = beganDuringGuide;
        beganDuringGuide = false;
        utteranceGuideText = '';
        onGuideVoice(false);
        if (needsInterruption && !interruption) {
          if (heardVoice && alternatives.every(item => !item.transcript)) onUnheard();
          onStatus(listenStatus());
          continue;
        }
        failures = 0; stop(); onStatus('processing'); onText(text, alternatives, interruption);
        if (eligible() && !current && !preparing && restart === null) queue(0);
        return;
      }
    };
    r.onnomatch = () => {
      if (!valid() || speaking) return;
      stop(); onStatus('processing'); onText('', []);
      if (eligible() && !current && !preparing && restart === null) queue(0);
    };
    r.onerror = event => {
      if (!valid()) return;
      error = event.error;
      onStatus('preparing');
      if (['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(error)) {
        blocked = true; stop(); input?.release(); onStatus(error === 'not-allowed' || error === 'service-not-allowed' ? 'permission' : 'unavailable');
      } else if (error !== 'no-speech' && ++failures >= 3) { blocked = true; stop(); input?.release(); onStatus('network'); }
    };
    r.onend = () => {
      if (own !== token || current !== r) return;
      onGuideVoice(false); voiceActivity(false);
      current = null; unschedule(watchdog); watchdog = null;
      preparedSession = false;
      input?.setOpen(false);
      if (!started && !error && ++failures >= 3) { blocked = true; input?.release(); onStatus('permission'); return; }
      started = false;
      if (eligible()) { onStatus('waiting'); queue(error && error !== 'no-speech' ? 2000 : warm ? 100 : 650); }
    };
    try {
      if (track) r.start(track); else r.start();
      if (!started) watchdog = schedule(() => {
        if (own !== token || current !== r) return;
        const wasStarted = started;
        stop();
        if (!wasStarted && ++failures >= 3) { blocked = true; input?.release(); onStatus('unavailable'); }
        else queue(warm ? 0 : 650);
      }, 25000);
    } catch {
      stop(); input?.release();
      if (track) { warm = false; inputUnsupported = true; if (eligible()) queue(0); }
      else { blocked = true; onStatus('permission'); }
    }
  }
  return {
    update(next = {}) {
      const wasSpeaking = speaking;
      const wasInterruptible = interruptsGuide();
      ({ enabled = enabled, active = active, present = present, audible = audible, visible = visible, speaking = speaking } = next);
      answerDuringGuide = next.answerDuringGuide ?? answerDuringGuide;
      guideText = next.guideText ?? guideText;
      if (!eligible()) { stop(); if (!baseEligible()) input?.release(); return; }
      // Keep the protected input open from the lead-in through the question and final どうぞ.
      const keepAnswer = next.continueQuestion && interruptsGuide();
      if (warm && speaking && ((!wasSpeaking && !keepAnswer) || (wasInterruptible && !answerDuringGuide))) stop();
      const interruptible = interruptsGuide();
      input?.setOpen(started && (!speaking || interruptible));
      if (warm && current && started && (wasSpeaking !== speaking || wasInterruptible !== interruptible)) onStatus(listenStatus());
      else if (!current && !preparing && restart === null) queue(0);
    },
    retry() { failures = 0; blocked = false; inputUnsupported = false; warm = Boolean(input); stop(); input?.release(); queue(0); },
    stop() { stop(); input?.release(); },
    get blocked() { return blocked; },
  };
}
