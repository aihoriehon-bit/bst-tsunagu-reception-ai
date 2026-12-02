import { recordedName, normalizeNameReading } from './name-library.mjs?v=20261021-leda-pitch-b-1';
import { predictReading } from './reading-autofill.mjs?v=20261021-leda-pitch-b-1';

const clean = value => String(value || '').trim().slice(0, 40);
export function registrationName(mode, firstName, firstReading, lastName = '', lastReading = '') {
  if (!['surname', 'given', 'full'].includes(mode)) return { nameMode: 'legacy', name: clean(firstName), reading: clean(firstReading) };
  const nameParts = [{ name: clean(firstName), reading: clean(firstReading) }];
  if (mode === 'full') nameParts.push({ name: clean(lastName), reading: clean(lastReading) });
  return {
    nameMode: mode, nameParts,
    name: nameParts.map(p => p.name).join(' ').trim(),
    reading: nameParts.map(p => recordedName(p)?.reading || normalizeNameReading(p.reading || p.name)).join(''),
  };
}
export function structuredParts(person) {
  const count = person?.nameMode === 'full' ? 2 : ['surname', 'given'].includes(person?.nameMode) ? 1 : 0;
  return count && Array.isArray(person.nameParts) && person.nameParts.length === count && person.nameParts.every(p => p && typeof p.name === 'string' && typeof p.reading === 'string') ? person.nameParts : null;
}
export function validateRegistrationName(person) {
  const parts = structuredParts(person);
  if (!person.name || (parts && parts.some(p => !p.name))) throw new Error(person.nameMode === 'full' ? '名字と名前の両方を入力してください。片方だけの場合は登録方法を変更してください。' : 'お名前を入力してください。');
  if (person.name.length > 40) throw new Error('名字と名前は合わせて40文字以内で入力してください。');
}
// Keep legacy strings intact. Never infer a boundary in an old full name.
export function restoreRegistrationName(person) {
  const parts = structuredParts(person);
  return parts ? registrationName(person.nameMode, parts[0].name, parts[0].reading, parts[1]?.name, parts[1]?.reading)
    : { nameMode: 'legacy', name: clean(person?.name), reading: typeof person?.reading === 'string' ? person.reading.slice(0, 60) : '' };
}

export function katakanaForEditing(value) {
  return String(value || '').normalize('NFKC')
    .replace(/[ぁ-ゖ]/g, letter => String.fromCharCode(letter.charCodeAt(0) + 0x60));
}

export function registrationKatakana(value) {
  const text = katakanaForEditing(value).trim().replace(/\s+/g, ' ');
  return /^[ァ-ヶー]+(?:[ ・][ァ-ヶー]+)*$/.test(text) ? text : '';
}

// Use the kana the visitor typed before selecting kanji, including personal readings.
export function committedNameReading(text, category, preedit = '') {
  const kana = registrationKatakana(text);
  if (kana) return kana;
  if (!/[\p{Script=Han}々]/u.test(text)) return '';
  const typed = registrationKatakana(preedit);
  const choices = predictReading(text, category).choices.map(registrationKatakana);
  if (category !== 'given' && text === '小金井' && !choices.length) choices.push('コガネイ');
  if (typed) {
    if (choices.includes(typed)) return typed;
    // Some IMEs offer the entire name after only its first few kana.
    const completion = choices.find(choice => choice.startsWith(typed));
    if (completion) return completion;
    return typed;
  }
  return choices[0] || '';
}

function savedPartKatakana(part) {
  return registrationKatakana(part?.reading) || registrationKatakana(part?.name)
    || registrationKatakana(recordedName(part)?.reading);
}

export function registrationKanaFields(person) {
  const parts = structuredParts(person) || [person];
  return [savedPartKatakana(parts[0]), parts[1] ? savedPartKatakana(parts[1]) : ''];
}

export function registrationFromKana(mode, first, last, existing = null) {
  const previous = existing?.nameMode === mode ? structuredParts(existing) || [existing] : [];
  const partFor = (value, index) => {
    const name = registrationKatakana(value);
    if (!name) return { name: '', reading: '' };
    if (previous[index] && name === savedPartKatakana(previous[index])) return previous[index];
    const reading = name.replace(/[ァ-ヶ]/g, letter => String.fromCharCode(letter.charCodeAt(0) - 0x60));
    return { name, reading };
  };
  const firstPart = partFor(first, 0);
  const lastPart = mode === 'full' ? partFor(last, 1) : null;
  return registrationName(mode, firstPart.name, firstPart.reading, lastPart?.name, lastPart?.reading);
}

export function validateRegistrationKana(mode, first, last) {
  const fields = mode === 'full' ? [first, last] : [first];
  if (fields.some(value => !String(value || '').trim())) {
    throw new Error(mode === 'full' ? '名字と名前を両方入力してください。' : 'お名前を入力してください。');
  }
  if (fields.some(value => !registrationKatakana(value))) {
    throw new Error('お名前の読みを確定してください。漢字の読みが分からない場合は、ひらがなで入力してください。');
  }
}
