export function createHandsfree({ Recognition, onText, onStatus, onInterim = () => {}, onUnheard = () => {}, onVoiceActivity = () => {}, onGuideVoice = () => {}, selectInterruption = () => null, selectEarlyNumber = () => null, checkNumber = () => null, matchesGuide = () => false, companyPrefix = () => false, recentVoice = () => false, input = null, clock = () => performance.now(), schedule = setTimeout, unschedule = clearTimeout }) {
  let enabled = false, active = false, present = false, audible = true, visible = true, speaking = false;
  let answerDuringGuide = false, guideText = '', question = null, earlyAnswer = null;
  let current = null, restart = null, watchdog = null, token = 0, failures = 0, blocked = false;
  let voiceActive = false;
  let warm = Boolean(input), preparing = false, started = false, inputUnsupported = false;
  let preparedSession = false, numbered = false, offersSeven = false, showingDraft = false;
  let echoDetected = false, continuousWait = false, quietTimer = null;
  let detectedSpeech = false, refreshedAtOnset = false;
  let tail = null;
  const stillQuiet = () => !detectedSpeech && !earlyAnswer && !showingDraft && !recentVoice() && !input?.hasSound?.();
  function clearQuietTimer() {
    unschedule(quietTimer); quietTimer = null;
  }
  function clearDraft() {
    if (showingDraft) onInterim('');
    showingDraft = false;
  }
  const voiceActivity = value => { if (voiceActive !== value) { voiceActive = value; onVoiceActivity(value); } };
  const baseEligible = () => Recognition && enabled && active && present && audible && visible && !blocked;
  const eligible = () => baseEligible() && (!speaking || warm);
  const interruptsGuide = () => speaking && answerDuringGuide && preparedSession && input.echoProtected;
  const listenStatus = () => interruptsGuide() ? 'interruptible' : speaking ? 'preparing' : 'listening';
  function clearEarlyAnswer() {
    if (earlyAnswer) unschedule(earlyAnswer.timer);
    earlyAnswer = null;
  }
  function stop(idleHandover = false) {
    clearQuietTimer(); clearEarlyAnswer(); clearDraft();
    input?.setOpen(false, idleHandover); preparing = false; started = false; preparedSession = false;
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
    // If the reply was accepted while the visitor was still speaking, keep
    // its tail out of the next question. The raw meter covers about 85 ms.
    // A noisy room must never leave the next microphone permanently closed.
    if (tail) {
      const now = clock();
      if (input?.hasSound?.()) tail.quietSince = null;
      else tail.quietSince ??= now;
      if (now < tail.until && (tail.quietSince === null || now - tail.quietSince < 60)) {
        restart = schedule(start, 25);
        return;
      }
      tail = null;
    }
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
  // A long silence can make the first short digit disappear in Chrome.
  // Listen straight away. If there is a pause first, use the raw signal to
  // re-arm once, before the first sound reaches the delayed digit track.
  function watchForDigit(valid) {
    const switchOnQuiet = () => {
      quietTimer = null;
      if (!valid() || !interruptsGuide() || !stillQuiet()) return;
      continuousWait = true;
      stop(true);
      queue(0);
    };
    // Keep the original uninterrupted audio path for しち vs いち. A
    // re-arm after the initial unvoiced consonant can make both sound alike.
    if (offersSeven || !input.canDetectOnset) {
      quietTimer = schedule(switchOnQuiet, 1100);
      return;
    }
    const armedAt = clock();
    let checked = armedAt;
    const watch = () => {
      quietTimer = null;
      if (!valid() || !interruptsGuide() || detectedSpeech || earlyAnswer || showingDraft) return;
      const now = clock();
      if (input.hasSound()) {
        // Never cut an immediate reply or risk switching late on a busy tab.
        if (now - armedAt < 190 || now - checked > 55) return;
        refreshedAtOnset = true;
        stop(true);
        queue(0);
        return;
      }
      checked = now;
      quietTimer = schedule(watch, 24);
    };
    quietTimer = schedule(watch, 24);
  }
  function run(track, own) {
    const r = new Recognition(); current = r;
    preparedSession = Boolean(track);
    let error = '', beganDuringGuide = false, utteranceGuideText = '', utteranceActive = false;
    started = false;
    // Chrome's single-utterance mode handles short digits better. Keep the
    // protected microphone track alive between utterances, even on a retry.
    const digitTurn = numbered;
    input?.setNumbered?.(digitTurn && !offersSeven);
    detectedSpeech = false;
    let heardSeven = false, hadResult = false, waitingForMore = false;
    r.lang = 'ja-JP'; r.continuous = Boolean(track) && (!digitTurn || continuousWait || echoDetected);
    r.interimResults = true; r.maxAlternatives = 5;
    const valid = () => own === token && current === r && eligible();
    const deliver = (text, alternatives, interruption) => {
      failures = 0;
      tail = digitTurn && preparedSession && input.hasSound?.()
        ? {until:clock()+850, quietSince:null} : null;
      stop();
      onStatus('processing');
      onText(text, alternatives, interruption);
      if (eligible() && !current && !preparing && restart === null) queue(0);
    };
    function listenAgain(reason) {
      continuousWait = false;
      stop();
      onUnheard(reason);
      queue(0);
    }
    function considerEarlyNumber(candidate, index, text, alternatives) {
      if (candidate && earlyAnswer?.index === index && earlyAnswer.answer === candidate.answer) {
        earlyAnswer.text = text;
        earlyAnswer.alternatives = alternatives;
        return;
      }
      const wasPending = Boolean(earlyAnswer);
      clearEarlyAnswer();
      if (!candidate) {
        if (wasPending && !utteranceActive) onGuideVoice(false);
        return;
      }
      const pending = { ...candidate, index, text, alternatives, question, timer: null };
      earlyAnswer = pending;
      if (speaking) onGuideVoice(true);
      pending.timer = schedule(() => {
        if (earlyAnswer !== pending) return;
        earlyAnswer = null;
        if (valid() && started && pending.question === question && (!speaking || interruptsGuide())) {
          deliver(pending.text, pending.alternatives, pending.answer);
        } else onGuideVoice(false);
      }, candidate.stabilityMs);
    }
    r.onstart = () => { if (valid()) {
      started = true;
      unschedule(watchdog); watchdog = null;
      // The first ordinary session may just have obtained microphone permission.
      // Retry preparing a gated track on the next AI turn, never mid-session.
      if (!track && input && !inputUnsupported) warm = true;
      input?.setOpen(!speaking || interruptsGuide()); onStatus(listenStatus());
      if (digitTurn && track && !r.continuous && interruptsGuide() && !refreshedAtOnset) {
        watchForDigit(valid);
      }
    } };
    r.onspeechstart = () => {
      if (!valid()) return;
      clearEarlyAnswer();
      clearQuietTimer();
      utteranceActive = true; detectedSpeech = true; waitingForMore = false;
      heardSeven = false;
      beganDuringGuide = interruptsGuide();
      utteranceGuideText = beganDuringGuide ? guideText : '';
      if (beganDuringGuide) onGuideVoice(true);
      if (!speaking) voiceActivity(true);
    };
    r.onspeechend = () => {
      if (!valid()) return;
      utteranceActive = false;
      if (!earlyAnswer) onGuideVoice(false);
      // Some engines report speechend after the final result. A retained
      // fragment is still listening for the rest, not processing a reply.
      if (!speaking) { voiceActivity(false); onStatus(waitingForMore ? listenStatus() : 'processing'); }
    };
    r.onaudioend = () => { if (valid() && !speaking) onStatus('processing'); };
    r.onresult = event => {
      if (!valid() || (speaking && (!started || !interruptsGuide()))) return;
      // A recognizer may retract the last interim result without replacing it.
      if (event.resultIndex >= event.results.length) clearDraft();
      if (earlyAnswer && earlyAnswer.index >= event.results.length) considerEarlyNumber(null);
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const alternatives = Array.from(result, item => ({
          transcript: String(item.transcript || '').trim().slice(0, 300), confidence: item.confidence,
        }));
        const text = alternatives[0]?.transcript || '';
        const needsInterruption = speaking || beganDuringGuide;
        const guideSources = [utteranceGuideText, guideText].filter(Boolean);
        const interruption = needsInterruption ? selectInterruption(alternatives, beganDuringGuide, guideSources) : null;
        if (digitTurn && speaking && matchesGuide(text, guideText)) echoDetected = true;
        const numberCheck = digitTurn ? checkNumber(alternatives, heardSeven) : null;
        if (numberCheck === 'seven') heardSeven = true;
        const retryReason = numberCheck && !['one','seven'].includes(numberCheck) ? numberCheck : null;
        if (!result.isFinal) {
          if (!echoDetected && !retryReason && (!needsInterruption || interruption)) {
            onInterim(text); showingDraft = Boolean(text);
          } else clearDraft();
          const oneInterim = i === event.results.length - 1 && (i === 0 || event.results[i - 1].isFinal);
          // Wait for alternatives when a tentative 1 could still be しち.
          const number = !echoDetected && oneInterim && started && numberCheck !== 'one' && !retryReason
            && (interruptsGuide() || earlyAnswer) && interruption
            ? selectEarlyNumber(alternatives, guideSources) : null;
          considerEarlyNumber(number?.answer === interruption ? number : null, i, text, alternatives);
          continue;
        }
        clearEarlyAnswer(); clearDraft();
        hadResult = true;
        // A listed label can be returned on its own after the prompt leaked
        // into the mic. Wait for a separate digit rather than selecting it.
        if (echoDetected && needsInterruption && interruption && /^[1-9]$/.test(interruption)
            && /番|ばん|バン/.test(text) && guideSources.some(line => line.includes(interruption + '番'))) {
          beganDuringGuide = false;
          utteranceGuideText = '';
          onGuideVoice(false);
          onStatus(listenStatus());
          continue;
        }
        if (retryReason && !echoDetected) return listenAgain(retryReason);
        if (digitTurn && i === event.results.length - 1 && alternatives.every(a => !a.transcript)) return listenAgain();
        // Chrome may split a company into two final results. Leave the track
        // and this question open for the actual name, including the same event.
        if (!digitTurn && companyPrefix(text)) {
          waitingForMore = true;
          onUnheard('company-prefix');
          onGuideVoice(false);
          onStatus(listenStatus());
          continue;
        }
        const heardVoice = beganDuringGuide;
        beganDuringGuide = false;
        utteranceGuideText = '';
        onGuideVoice(false);
        if (needsInterruption && !interruption) {
          waitingForMore = true;
          if (heardVoice && alternatives.every(item => !item.transcript)) onUnheard();
          onStatus(listenStatus());
          continue;
        }
        deliver(text, alternatives, interruption);
        return;
      }
    };
    r.onnomatch = () => {
      if (!valid()) return;
      considerEarlyNumber(null); clearDraft();
      if (digitTurn) return listenAgain();
      if (!speaking) deliver('', [], null);
    };
    r.onerror = event => {
      if (!valid()) return;
      considerEarlyNumber(null); clearDraft();
      error = event.error;
      onStatus('preparing');
      if (['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(error)) {
        blocked = true; stop(); input?.release(); onStatus(error === 'not-allowed' || error === 'service-not-allowed' ? 'permission' : 'unavailable');
      } else if (error !== 'no-speech' && ++failures >= 3) { blocked = true; stop(); input?.release(); onStatus('network'); }
    };
    r.onend = () => {
      if (own !== token || current !== r) return;
      clearQuietTimer(); clearEarlyAnswer(); clearDraft();
      onGuideVoice(false); voiceActivity(false);
      current = null; unschedule(watchdog); watchdog = null;
      preparedSession = false;
      input?.setOpen(false);
      if (!started && !error && ++failures >= 3) { blocked = true; input?.release(); onStatus('permission'); return; }
      started = false;
      if (eligible()) {
        // Chrome may report speechstart and then end without result or nomatch.
        const missed = digitTurn && detectedSpeech && !hadResult && !error && !echoDetected;
        if (missed) { continuousWait = false; onUnheard(); }
        onStatus('waiting');
        queue(error && error !== 'no-speech' ? 2000 : warm ? (missed ? 0 : 100) : 650);
      }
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
      const startingNumberList = next.numberList && next.speaking && next.guideText !== guideText
        && question === next.question && !continuousWait;
      const startingFinalCue = next.finalCue && next.speaking && !wasSpeaking;
      ({ enabled = enabled, active = active, present = present, audible = audible, visible = visible, speaking = speaking } = next);
      numbered = next.numbered ?? numbered;
      offersSeven = next.offersSeven ?? offersSeven;
      answerDuringGuide = next.answerDuringGuide ?? answerDuringGuide;
      if (next.guideText !== undefined && next.guideText !== guideText) echoDetected = false;
      guideText = next.guideText ?? guideText;
      if (question !== (next.question ?? question)) {
        question = next.question; refreshedAtOnset = false; echoDetected = false; continuousWait = false;
        clearQuietTimer();
        clearEarlyAnswer(); clearDraft();
        onGuideVoice(false);
      }
      if (!eligible()) { stop(); if (!baseEligible()) { tail = null; input?.release(); } return; }
      // Refresh a silent wait at the start of a list or どうぞ. A fixed timeout
      // here would coincide with answers just after the welcome message.
      if ((startingFinalCue || startingNumberList) && numbered && started && preparedSession
          && (continuousWait || (input.canDetectOnset && !offersSeven && !refreshedAtOnset))
          && stillQuiet()) {
        continuousWait = true;
        stop(true);
        queue(0);
        return;
      }
      const keepAnswer = next.continueQuestion && interruptsGuide();
      if (warm && speaking && ((!wasSpeaking && !keepAnswer) || (wasInterruptible && !answerDuringGuide))) stop();
      const interruptible = interruptsGuide();
      input?.setOpen(started && (!speaking || interruptible));
      if (warm && current && started && (wasSpeaking !== speaking || wasInterruptible !== interruptible)) onStatus(listenStatus());
      else if (!current && !preparing && restart === null) queue(0);
    },
    retry() { tail = null; failures = 0; blocked = false; inputUnsupported = false; warm = Boolean(input); stop(); input?.release(); queue(0); },
    stop() { tail = null; stop(); input?.release(); },
    get blocked() { return blocked; },
  };
}
