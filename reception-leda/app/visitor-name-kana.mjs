import { predictReading } from './reading-autofill.mjs?v=20261021-leda-pitch-b-1';

function katakana(value) {
  const text = String(value || '').normalize('NFKC').trim().replace(/[、,]/g, ' ');
  if (!/^[ぁ-ゖァ-ヺーゝゞヽヾ]+(?:[\s・]+[ぁ-ゖァ-ヺーゝゞヽヾ]+)*$/.test(text)) return '';
  return text.replace(/[ぁ-ゖゝゞ]/g, character => String.fromCharCode(character.charCodeAt(0) + 0x60))
    .replace(/\s+/g, ' ');
}

export function spokenNameReadings(value) {
  const text = String(value || '').normalize('NFKC').trim();
  const kana = katakana(text);
  if (kana) return [/[、,]/.test(text) ? kana.replaceAll(' ', '') : kana];

  const exact = predictReading(text).choices;
  if (exact.length) return exact.map(katakana).filter(Boolean);

  const explicitParts = text.split(/[\s・]+/);
  const readings = new Set();
  const lookupPair = ([surname, given]) => {
    const first = predictReading(surname, 'surname').choices;
    const last = predictReading(given, 'given').choices;
    for (const a of first) for (const b of last) readings.add(katakana(`${a} ${b}`));
  };
  if (explicitParts.length === 2) lookupPair(explicitParts);
  if (explicitParts.length === 1 && /^[\p{Script=Han}々]{2,12}$/u.test(text)) {
    const boundaries = Array.from({ length: text.length - 1 }, (_, index) => index + 1);
    boundaries.sort((a, b) => Math.abs(a - 2) - Math.abs(b - 2));
    for (const i of boundaries) lookupPair([text.slice(0, i), text.slice(i)]);
  }
  return [...readings].filter(Boolean);
}

export function registeredNameForReception(identity) {
  const parts = identity.nameParts?.map(part => katakana(part.reading || part.name));
  if (parts?.length && parts.every(Boolean)) return parts.join(' ');
  const readings = spokenNameReadings(identity.name);
  return katakana(identity.reading) || (readings.length === 1 ? readings[0] : identity.name);
}
