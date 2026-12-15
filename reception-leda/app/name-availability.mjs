import { recordedName, normalizeNameReading } from './name-library.mjs?v=20261021-leda-pitch-b-1';
import { structuredParts } from './registration-name.mjs?v=20261021-leda-pitch-b-1';
import { canJoinNames } from './full-name-audio.mjs?v=20261021-leda-pitch-b-1';

import { deviceNameVoice, missingFemaleVoice } from './name-voice.js?v=20261215-name-voice-1';

function deviceAvailability(label, full = false) {
  const voice = deviceNameVoice();
  if (!voice) return { state: 'missing', title: 'Leda未収録（名前を省いて挨拶します）', detail: missingFemaleVoice };
  const detail = full
    ? label + '。フルネームを「' + voice.name + '」で一度に読み上げます。'
    : '「' + label + 'さん」を「' + voice.name + '」で読み上げます。';
  return { state: 'missing', title: 'Leda未収録（端末の女性音声）', detail };
}

export function nameAvailability(person) {
  const parts = structuredParts(person);
  if (parts?.length === 2) {
    const status = parts.map(nameAvailability);
    const labels = status.map((s, i) => `${i === 0 ? '名字' : '名前'}：${s.state === 'empty' ? '未入力' : s.state === 'recorded' ? '収録済み' : s.state === 'missing' ? '未収録' : '読みがなを確認'}${s.state === 'recorded' ? `（${recordedName(parts[i]).reading}）` : ''}`).join(' ／ ');
    if (status.some(s => s.state === 'empty' || s.state === 'reading-needed')) return { state: 'reading-needed', title: '名字と名前をそれぞれ確認してください', detail: labels + '。名字と名前は別々の欄に入力してください。' };
    if (canJoinNames(...parts.map(part => recordedName(part)))) return {
      state: 'recorded', title: 'フルネームをLeda音声で読み上げます',
      detail: labels + '。名字と名前をつなぎ、「さん」は最後に一度だけ付けて呼びかけます。試聴して発音をご確認ください。',
    };
    return deviceAvailability(labels, true);
  }
  if (parts?.length === 1) return nameAvailability(parts[0]);
  const name = String(person?.name || '').trim();
  const reading = String(person?.reading || '').trim();
  if (!name && !reading) return { state: 'empty', title: '名字・名前の収録チェック', detail: '名前の読みが確定すると、録音の有無を確認できます。' };
  const found = recordedName({ name, reading });
  if (found?.voice === 'Gemini Leda') return { state: 'recorded', title: '収録済み（Leda音声）', detail: `「${found.reading}さん」はGeminiのLeda音声で試聴・呼びかけます。${found.listeningApproved ? '試聴確認済みです。' : '名前を試聴して発音をご確認ください。'}` };
  if (found) return deviceAvailability(found.reading);
  const normalized = normalizeNameReading(reading || name);
  if (!normalized || !/^[ぁ-ゖー]+$/.test(normalized)) return {
    state: 'reading-needed', title: reading ? '読みがなを確認してください' : '読みがなを入力してください',
    detail: reading ? 'ひらがな・カタカナで、呼んでほしい読み方を入力してください。'
      : '漢字だけでは読みを確定できません。読みがなを入れると、収録済みか確認できます。',
  };
  return deviceAvailability(normalized);
}

// Local dictionary lookup only: no registration, microphone, or network request.
export function bindNameAvailability({ nameInput, readingInput, panel, additionalInputs = [], getPerson }) {
  const composing = new Set();
  const refresh = () => {
    if (composing.size) return;
    const result = nameAvailability(getPerson ? getPerson() : { name: nameInput.value, reading: readingInput?.value });
    panel.dataset.state = result.state;
    panel.querySelector('[data-availability-title]').textContent = result.title;
    panel.querySelector('[data-availability-detail]').textContent = result.detail;
  };
  for (const field of [nameInput, readingInput, ...additionalInputs].filter(Boolean)) {
    field.addEventListener('compositionstart', () => composing.add(field));
    field.addEventListener('compositionend', () => { composing.delete(field); refresh(); });
    field.addEventListener('input', event => { if (!event.isComposing) refresh(); });
  }
  // Prime the local voice list before the first preview.
  const synth = globalThis.speechSynthesis;
  synth?.addEventListener?.('voiceschanged',refresh);
  synth?.getVoices();
  refresh();
  return refresh;
}
