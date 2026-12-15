// Chrome 135 added SpeechRecognition.start(MediaStreamTrack).
// Other engines can silently ignore that argument, so never enable by duck typing.
export function supportsPreparedInput(navigator = globalThis.navigator) {
  const ua = navigator?.userAgent || '';
  return /Google Inc/.test(navigator?.vendor || '') && Number(ua.match(/Chrome\/(\d+)/)?.[1]) >= 135 && !/Android|CriOS|Edg\/|OPR\//.test(ua);
}

export function createRecognitionInput({ mediaDevices = globalThis.navigator?.mediaDevices,
  permissions = globalThis.navigator?.permissions, AudioContext = globalThis.AudioContext,
  schedule = setTimeout, unschedule = clearTimeout,
} = {}) {
  let digitMode = false, focusEnabled = false, focusTimer = null;
  function setNumbered(value) {
    digitMode = Boolean(value);
    if (!resource?.limiter) return;
    resource.direct.gain.value = digitMode ? 0 : 1;
    if (!digitMode || open) resource.digits.gain.value = digitMode ? 1 : 0;
  }
  // On an idle handover the next recognizer needs a short lead-in. Keep
  // only live digit audio in the delay and discard it on a normal close.
  function resetLead(r) {
    r.delay?.disconnect();
    r.limiter.disconnect();
    r.delay = r.context.createDelay(.20);
    r.delay.delayTime.value = .15;
    r.limiter.connect(r.delay).connect(r.focus);
  }
  // The recognition event and the animated meter can both lag the track.
  // Check a short window on the raw mic immediately before an idle restart.
  function micPower() {
    // The meter is upstream of the recognition gate. During handover we can
    // check for the end of a repeat without passing audio to a new question.
    if (!resource?.meter) return 0;
    const { meter, samples } = resource;
    meter.getFloatTimeDomainData(samples);
    let power = 0;
    for (const sample of samples) power += sample * sample;
    return power / samples.length;
  }
  const hasSound = () => micPower() > .008 ** 2;

  // A short reply (e.g. よん) can be buried in a longer, quieter echo.
  // Use the existing 150 ms lead-in to follow a clear burst of speech. Only
  // attenuate substantially weaker sound around it. Leave quiet replies alone.
  function updateFocus() {
    const r = resource;
    if (!r?.focus) return;
    if (!(focusEnabled && open && digitMode)) {
      if (focusTimer === null) return;
      unschedule(focusTimer); focusTimer = null;
      r.focus.gain.cancelScheduledValues(r.context.currentTime);
      r.focus.gain.value = 1;
      return;
    }
    if (focusTimer !== null) return;
    let peak = 0, first = 0, last = 0, attenuated = false;
    function tick() {
      const now = r.context.currentTime;
      const level = Math.sqrt(micPower());
      // Compare to this reply, never impose an absolute minimum volume.
      if (now - last > 1.25) peak = 0;
      if (!peak && level >= .05) first = now;
      if (level >= .05) peak = Math.max(peak, level);
      if (peak && level >= peak * .34) last = now;
      // The meter is upstream of the delay. Give consonants a lead-in and
      // hold the end of the syllable before suppressing trailing spill.
      const spill = peak > 0 && (now - first < .075 || now - last > .10);
      if (spill !== attenuated) {
        r.focus.gain.setTargetAtTime(spill ? .05 : 1, now, .008);
        attenuated = spill;
      }
      focusTimer = schedule(tick, 20);
    }
    tick();
  }
  function setReplyFocus(enabled) {
    if (focusEnabled === enabled) return;
    focusEnabled = enabled;
    updateFocus();
  }
  let generation = 0, pending = null, resource = null, open = false;
  const dispose = r => {
    r?.raw?.getTracks().forEach(track => track.stop());
    r?.output?.stream.getTracks().forEach(track => track.stop());
    r?.source?.disconnect(); r?.gain?.disconnect();
    r?.direct?.disconnect(); r?.digits?.disconnect(); r?.limiter?.disconnect(); r?.meter?.disconnect(); r?.delay?.disconnect(); r?.focus?.disconnect();
    r?.context?.close().catch(() => {});
  };
  const live = () => resource?.context.state === 'running' && resource.raw.getAudioTracks().some(t => t.readyState === 'live') && resource.output.stream.getAudioTracks()[0]?.readyState === 'live';
  function setOpen(value, idleHandover = false) {
    open = Boolean(value);
    if (!resource) return;
    const active = open && live();
    if (resource.digits) {
      if (!active && !idleHandover && resource.digits.gain.value) resetLead(resource);
      resource.digits.gain.value = digitMode && (active || idleHandover) ? 1 : 0;
    }
    resource.gain.gain.value = active ? 1 : 0;
    updateFocus();
  }
  function release() {
    unschedule(focusTimer); focusTimer = null;
    generation++; pending = null; open = false;
    if (resource) resource.gain.gain.value = 0;
    dispose(resource); resource = null;
  }
  return {
    setOpen, release, setNumbered, hasSound, setReplyFocus,
    get canDetectOnset() { return Boolean(resource?.delay); },
    get stream() { return live() ? resource.raw : null; },
    get echoProtected() {
      const setting = this.stream?.getAudioTracks()[0]?.getSettings().echoCancellation;
      return setting === true || setting === 'all';
    },
    getTrack() {
      if (live()) return Promise.resolve(resource.output.stream.getAudioTracks()[0]);
      if (pending) return pending;
      if (resource) release();
      const own = generation;
      pending = (async () => {
        const r = {}; let timer;
        try {
          // Preparing input must not create an additional permission prompt.
          if ((await permissions.query({ name: 'microphone' })).state !== 'granted') return null;
          if (own !== generation) return null;
          r.raw = await mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
          if (own !== generation) { dispose(r); return null; }
          r.context = new AudioContext();
          r.gain = r.context.createGain(); r.gain.gain.value = 0;
          r.output = r.context.createMediaStreamDestination();
          r.source = r.context.createMediaStreamSource(r.raw);
          // Mild compression lifts quiet digits without turning up the speaker
          // or changing the raw path for company and visitor names.
          if (r.context.createDynamicsCompressor && r.context.createAnalyser && r.context.createDelay) {
            r.meter = r.context.createAnalyser();
            r.meter.fftSize = 4096;
            r.samples = new Float32Array(r.meter.fftSize);
            r.source.connect(r.meter);
            r.limiter = r.context.createDynamicsCompressor();
            r.limiter.threshold.value = -20;
            r.limiter.ratio.value = 3;
            r.limiter.knee.value = 10;
            r.limiter.attack.value = .003;
            r.limiter.release.value = .1;
            r.direct = r.context.createGain();
            r.digits = r.context.createGain();
            r.source.connect(r.direct).connect(r.gain);
            r.digits.gain.value = 0;
            r.source.connect(r.digits).connect(r.limiter);
            r.focus = r.context.createGain();
            r.focus.connect(r.gain);
            resetLead(r);
          } else r.source.connect(r.gain);
          r.gain.connect(r.output);
          // No speaker connection. The only output goes to speech recognition.
          await Promise.race([r.context.resume(), new Promise((_, reject) => { timer = schedule(() => reject(Error('Audio context unavailable')), 1200); })]);
          if (own !== generation || r.context.state !== 'running') { dispose(r); return null; }
          resource = r; setNumbered(digitMode); setOpen(open);
          r.raw.getAudioTracks().forEach(track => track.addEventListener?.('ended', () => {
            if (resource === r) release();
          }, { once: true }));
          return r.output.stream.getAudioTracks()[0];
        } catch { dispose(r); return null; }
        finally { unschedule(timer); }
      })().finally(() => { if (own === generation) pending = null; });
      return pending;
    },
  };
}
