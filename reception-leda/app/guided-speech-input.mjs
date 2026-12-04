// Explicit number phrases only: do not extract a digit from arbitrary sentences.
export function spokenNumber(input) {
  const text = String(input).normalize('NFKC').trim()
    .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[。、，,.!?！？\s]+/g, '')
    .replace(/^(?:えっと|えーと|あの|はい)/, '');
  const m = text.match(/^(?:番号は|番号|なんばー)?([0-9〇零一二三四五六七八九]|ぜろ|いち|に|さん|よん|し|ご|ろく|なな|しち|はち|きゅう)(?:番(?:目)?|ばん(?:め)?)?(?:を?選びます|を?選択します|がいいです|でいいです|にします|を?お願いします|でお願いします|ですね|です|で)?$/);
  const map={〇:0,零:0,一:1,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,ぜろ:0,ゼロ:0,いち:1,イチ:1,に:2,ニ:2,さん:3,サン:3,よん:4,ヨン:4,し:4,シ:4,ご:5,ゴ:5,ろく:6,ロク:6,なな:7,ナナ:7,しち:7,シチ:7,はち:8,ハチ:8,きゅう:9,キュウ:9};
  return m?(map[m[1]]??Number(m[1])):null;
}
// Ignore a low-ranked alternative only when the recognizer gives the leading
// answer both a high score and a clear lead. Missing scores keep all candidates.
function plausibleAlternatives(alternatives) {
  const top = alternatives[0]?.confidence;
  if (!(top >= 0.8)) return alternatives;
  return alternatives.filter(({confidence}) => !Number.isFinite(confidence) || top - confidence < 0.2);
}

// On a seven-option turn Chrome can transcribe しちばん as “7番” first
// and “一番” second. Only prefer seven for an explicit, standalone answer.
function explicitSeven(text, info) {
  if (!info.options?.some(option => option.value === '7')) return false;
  const phrase = compactUtterance(text).replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
  return /^(?:はい|えっと|えーと)?(?:番号は?)?(?:[7七]|なな|しち|奈々|菜々|質)(?:番|ばん|版|盤)(?:目|め)?(?:のほう|の方)?(?:です|ですね|で|でお願いします|を?お願いします|を?選びます|にします|で大丈夫です)?$/.test(phrase);
}

// Speech recognition sometimes writes a short number as a homophone.
// Use these spellings only for a displayed choice, never for a name field.
const choiceHomophones = new Map(Object.entries({
  位置:1, 壱:1, 弐:2, 参:3, 産:3, 酸:3, 奈々:7, 菜々:7, 質:7, 蜂:8, 球:9,
}));

function preferredSpokenChoice(text, info) {
  if (explicitSeven(text, info)) return '7';
  const word = compactUtterance(text);
  if (!word || /番|ばん|バン/.test(word)) return null;
  const number = spokenNumber(word) ?? choiceHomophones.get(word);
  const choice = String(number);
  return info.options?.some(option => option.value === choice) ? choice : null;
}

export function selectSpeechAnswer(alternatives,info) {
  const candidates=plausibleAlternatives(alternatives).map(a=>String(a.transcript||'').trim()).filter(Boolean),text=candidates[0]||'';
  if(info.voiceField)return {text}; // Always confirm spoken names/companies.
  const preferred = preferredSpokenChoice(text, info);
  if (preferred !== null) return {text:preferred,heard:text};
  const allowed=new Set((info.options||[]).map(o=>o.value));
  const numbers=candidates.map(spokenNumber).filter(n=>n!==null&&(allowed.has(String(n))||n===0||n===9));
  const unique=[...new Set(numbers)],primary=spokenNumber(text);
  if(unique.length>1)return {text:'',unclear:true,heard:text};
  if(primary!==null&&!allowed.has(String(primary))&&![0,9].includes(primary))return {text,heard:text};
  return {text:unique.length===1?String(unique[0]):text,heard:text};
}

export function confirmationReply(input) {
  const text = String(input).normalize('NFKC').trim().replace(/[。、,.!?！？\s]+$/, '');
  if (/^(?:はい|合っています|あっています|合ってます|あってます)$/.test(text)) return '1';
  if (/^(?:いいえ|訂正|ていせい)(?:します|してください|お願いします)?$/.test(text)) return 'correction';
  return null;
}

function compactUtterance(text) {
  return String(text).normalize('NFKC').replace(/[\s。、,.!?！？]/g, '');
}

function guideContains(text, guides) {
  const phrase = compactUtterance(text);
  return guides.some(guide => compactUtterance(guide).includes(phrase));
}

function guideQuotes(text, guides) {
  const phrase = compactUtterance(text);
  return guides.some(guide => guide.split(/[。、,.!?！？「」]/).some(part => compactUtterance(part) === phrase));
}

function isCompanyAnswer(text, guides) {
  const compact = compactUtterance(text);
  const name = compact.replace(/^(?:会社名は|会社は|勤務先は|所属は)/, '')
    .replace(/(?:と申します|でございます|です)$/, '');
  if (!name || compact.length > 80 || !/[\p{Letter}\p{Number}]/u.test(name)) return false;
  if (guideContains(compact, guides) || /^(?:どうぞ|はい|いいえ|株式会社|有限会社|合同会社)$/.test(name)) return false;
  if (/お話しください|お答えください|お越しの場合|しました$|してください$/.test(compact)) return false;
  if (/^(?:もう一度|もう一回|戻る|もどる|前に戻|最初から|やり直し|リセット|キャンセル|取り消し|ありがとう|わかりません|分かりません)/.test(compact)) return false;
  return spokenNumber(compact) === null;
}

function navigationAnswer(text) {
  const command = compactUtterance(text);
  const number = spokenNumber(command);
  if (number === 0 || /^(?:もう一度|もう一回|聞き直し)(?:お願いします|してください)?$/.test(command)) return '0';
  if (number === 9 || /^(?:戻る|もどる|前に戻る|一つ前に戻る|一つ前へ戻る)$/.test(command)) return '9';
  if (/^(?:キャンセル|取り消し)(?:します|してください|お願いします)?$/.test(command)) return 'キャンセル';
  return null;
}

export function spokenVisitorName(input) {
  const text = String(input).normalize('NFKC').trim()
    .replace(/^(?:はい|えっと|えーと)[、,\s]+/, '')
    .replace(/[。.!！?？\s]+$/, '');
  const name = text.replace(/(?:と申します|でございます|です)$/, '')
    .replace(/^(?:私の名前は|わたしの名前は|名前は|私は|わたしは)[、,\s]*/, '').trim();
  if (!name || text.length > 80 || !/\p{Letter}/u.test(name)) return null;
  if (/^(?:どうぞ|はい|いいえ|訂正|キャンセル|取り消し|最初から|やり直し|リセット|戻る|前に戻|ありがとう|わかりません|分かりません|音声認識に失敗|聞き取れ)/.test(name)) return null;
  if (/株式会社|有限会社|合同会社|お話しください|お答えください|お名前だけ|もう一度|おねがいします|お願いします/.test(name)) return null;
  // ナナ is a name on this screen. Reject explicit numeric choices, e.g. 7番.
  if (spokenNumber(text) !== null && /[0-9番]|ばん|バン/.test(text)) return null;
  return name;
}

export function selectGuideInterruption(alternatives, info, guideTexts = []) {
  const guides = guideTexts.length ? guideTexts : [info.guideText || ''];
  const leadingText = alternatives[0]?.transcript?.trim();
  if (!leadingText) return null;
  if (info.voiceField) {
    // Spelling alternatives are expected for proper nouns. The next screen
    // explicitly confirms the first transcription before storing it.
    const command = navigationAnswer(leadingText);
    if (command) return guideQuotes(leadingText, guides) ? null : command;
    if (info.companyName) {
      if (/^(?:個人|こじん|会社名なし|会社なし)(?:です)?$/.test(compactUtterance(leadingText))) {
        return guideQuotes(leadingText, guides) ? null : '個人です';
      }
      return isCompanyAnswer(leadingText, guides) ? leadingText : null;
    }
    if (guideContains(leadingText, guides)) return null;
    return spokenVisitorName(leadingText) ? leadingText : null;
  }
  const preferred = preferredSpokenChoice(leadingText, info);
  if (preferred !== null) return preferred;
  const allowed = new Set(info.options.map(option => option.value));
  const parse = ({ transcript }) => {
    const text = String(transcript).normalize('NFKC').trim();
    const command = navigationAnswer(text);
    if (command) return guideQuotes(text, guides) ? null : command;
    const confirmation = info.confirmation && confirmationReply(text);
    if (confirmation && !guideQuotes(text, guides)) {
      if (confirmation === 'correction' || allowed.has('1')) return confirmation;
    }
    const number = String(spokenNumber(text));
    return allowed.has(number) ? number : null;
  };
  const [primary, ...other] = plausibleAlternatives(alternatives).map(parse);
  return primary && !other.some(answer => answer && answer !== primary) ? primary : null;
}
