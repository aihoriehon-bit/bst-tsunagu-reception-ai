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
// A repeated いち can become 11, or even 111 with 11 as the runner-up.
// Only collapse a complete, repeated answer on a single-digit choice screen.
// Keep the general number parser, navigation, companies and names untouched.
export function menuTranscript(text, info, allowRepeats = true) {
  const options = info?.options;
  if (info?.voiceField || !options?.length || options.some(o => !/^[0-9]$/.test(o.value))) return text;
  const phrase = String(text).normalize('NFKC').trim()
    .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[。.!！?？]+$/, '').replace(/[、。,\s]+/g, '')
    .replace(/^(?:えっと|えーと|あの|はい)?(?:番号は?|なんばー)?/, '')
    .replace(/(?:でお願いします|を?お願いします|にします|ですね|で)$/, '');
  // A stretched よん, or a mis-transcribed 番, is still a complete
  // number. Never extract よ or 4 from a longer sentence or a name.
  const four = options.some(o => o.value === '4');
  const normalized = four ? phrase
    .replace(/よ(?:ー{1,2}|お|ぉ)ん|よん[ーっ]|[4四]ん/g, 'よん')
    .replace(/(よん|[4四])(?:版|盤)/g, '$1番') : phrase;
  if (normalized !== phrase && /^(?:よん|[4四])(?:番|ばん)?(?:です)?$/.test(normalized)) return '4番';
  if (!allowRepeats) return text;
  const digits = normalized
    .replace(/^十一(?=(?:番|ばん)?(?:です)?$)/, '11')
    .replace(/^([二三四五六七八])十\1(?=(?:番|ばん)?(?:です)?$)/, '$1$1')
    .replace(/([1-8一二三四五六七八]|いち|に|さん|よん|しち|し|ご|ろく|なな|はち)(?:番|ばん)?(?:です)?/g,
      (_, token) => String(spokenNumber(token)));
  const repeated = digits.match(/^([1-8])\1{1,2}$/);
  return repeated && options.some(o => o.value === repeated[1]) ? repeated[1] + '番' : text;
}

// Ignore a low-ranked alternative only when the recognizer gives the leading
// answer both a high score and a clear lead. Missing scores keep all candidates.
function plausibleAlternatives(alternatives) {
  const top = alternatives[0]?.confidence;
  if (!(top >= 0.8)) return alternatives;
  return alternatives.filter(({confidence}) => !Number.isFinite(confidence) || top - confidence < 0.2);
}

// Treat Japanese variants of a standalone 7番 as the same option.
// A plausible competing 一番 still requires an explicit retry.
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

// Use one interpretation for interim results, interruptions and replies after
// playback. A lower alternative can invalidate a decision, never supply it.
function menuAnswer(text, info) {
  text = menuTranscript(text,info);
  const command = navigationAnswer(text);
  if (command) return command;
  const options = info.options || [];
  const offered = value => options.some(o => o.value === value);
  const reply = info.confirmation && confirmationReply(text);
  if (reply === 'correction') return 'correction';
  if (reply === '1') return offered('1') ? '1' : null;
  if (explicitSeven(text, info)) return '7';
  const number = spokenNumber(text) ?? choiceHomophones.get(compactUtterance(text));
  return number !== undefined && offered(String(number)) ? String(number) : null;
}

function menuDecision(alternatives, info) {
  const words = plausibleAlternatives(alternatives).map(a => String(a.transcript || '').trim());
  const first = words[0] || '';
  const answers = words.map(word => menuAnswer(word, info));
  const top = answers[0] || null;
  // Chrome can confidently render しちばん as 一番 even with a low
  // score for the correct 7. Keep the original safety check in both phases.
  if (top === '1' && alternatives.slice(1).some(a => menuAnswer(a.transcript,info) === '7')) {
    return {issue:'one-or-seven'};
  }
  const distinct = new Set(answers.filter(Boolean));
  if (distinct.size > 1) {
    const issue = distinct.size === 2 && distinct.has('1') && distinct.has('7')
      ? 'one-or-seven' : 'ambiguous';
    return {issue};
  }
  if (!top && info.options?.some(o => o.value === '7') && /^(父|父は|吉)$/.test(compactUtterance(first))) {
    return {issue:'seven-hint'};
  }
  if (!top && info.options?.some(o => o.value === '4')
      && /^(?:[よヨ][ーぉおォオっッ]?|読ん|呼ん)$/.test(compactUtterance(first))
      && (!distinct.size || (distinct.size === 1 && distinct.has('4')))) {
    return {issue:'four-hint'};
  }
  if (!top && distinct.size) return {issue:'unclear'};
  return {answer:top};
}

export function selectSpeechAnswer(alternatives, info) {
  const text = String(alternatives[0]?.transcript || '').trim();
  if (info.voiceField) return {text};
  const {answer,issue} = menuDecision(alternatives,info);
  if (issue) return {text:'', unclear:true, heard:text, reason:issue};
  return {text:answer || text, heard:menuTranscript(text,info)};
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

const legalForm = /^(?:株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|医療法人|学校法人|社会福祉法人|かぶしきがいしゃ|カブシキガイシャ)$/;

function companyText(text) {
  return String(text).normalize('NFKC').trim()
    .replace(/^(?:会社名は|会社は|勤務先は|所属は)[、,\s]*/, '')
    .replace(/[。、,.!！?？\s]+$/, '').replace(/(?:と申します|でございます|です)$/, '').trim();
}

export function companyFragment(text) {
  const part = compactUtterance(companyText(text));
  return legalForm.test(part) ? part : '';
}

export function spokenCompany(text, guides = []) {
  const compact = compactUtterance(text);
  const name = companyText(text);
  if (!name || compact.length > 80 || !/[\p{Letter}\p{Number}]/u.test(name)) return null;
  if (guideContains(compact, guides) || companyFragment(text)) return null;
  if (/^(?:どうぞ|どうぞお話しください|はい|いいえ|会社名|会社名だけ|会社名を|お名前|まず|音声認識に失敗|聞き取れませんでした)$/.test(compactUtterance(name))) return null;
  if (/お話しください|お答えください|お越しの場合|しました$|してください$/.test(compact)) return null;
  if (/^(?:もう一度|もう一回|聞き直し|戻る|もどる|前に戻|最初から|やり直し|リセット|キャンセル|取り消し|ありがとう|わかりません|分かりません)/.test(compact)) return null;
  return spokenNumber(compact) === null ? name : null;
}

// A legal form can arrive in its own final result. Keep only this prefix
// briefly, for the same question. Never join it to a command or a new guest.
export function createCompanyPrefix(now = Date.now) {
  let prefix = '', until = 0;
  function clear() { prefix = ''; until = 0; }
  return {
    clear,
    remember(text) {
      const fragment = companyFragment(text);
      if (!fragment) return false;
      prefix = fragment;
      until = now() + 5000;
      return true;
    },
    join(text) {
      const held = now() < until ? prefix : '';
      clear();
      const name = spokenCompany(text);
      if (!held || !name || navigationAnswer(text)
          || /^(?:個人|こじん|会社名なし|会社なし)$/.test(compactUtterance(name))
          || /(?:会社|法人|かぶしきがいしゃ|カブシキガイシャ)/.test(name)) return text;
      return held + name;
    },
  };
}

export function restartReply(text) {
  const command = compactUtterance(text).replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const fromStart = /^(?:最初から|さいしょから|初めから|はじめから)(?:もう一度|もう一回)?/;
  const rest = command.replace(fromStart, '');
  const polite = /^(?:お願いします|おねがいします|でお願いします)$/;
  if (rest !== command && (!rest || polite.test(rest))) return true;
  return /^(?:やり(?:直|なお)(?:し(?:ます|て(?:ください|下さい)?)?|す|したいです)|りせっと(?:します|して(?:ください|下さい)?)?)(?:お願いします|おねがいします)?$/.test(rest);
}

function navigationAnswer(text) {
  const command = compactUtterance(text);
  if (restartReply(command)) return '最初から';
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
      return spokenCompany(leadingText, guides) ? leadingText : null;
    }
    if (guideContains(leadingText, guides)) return null;
    return spokenVisitorName(leadingText) ? leadingText : null;
  }
  const {answer} = menuDecision(alternatives,info);
  if (!answer) return null;
  if ((navigationAnswer(leadingText) || confirmationReply(leadingText)) && guideQuotes(leadingText, guides)) return null;
  return answer;
}

// A recognizer can return the lead-in, "1番" and the label as separate
// utterances. Only flag an echo after a substantial fragment of this guide.
export function guideListEcho(transcript, guide) {
  const phrase = compactUtterance(transcript);
  if (phrase.length < 4 || !/[1-9]番/.test(guide)) return false;
  return guide.split(/[。、]/).some(part => {
    const label = compactUtterance(part);
    if (label.length < 4) return false;
    return label.includes(phrase) || phrase.includes(label)
      || (label.endsWith('番号でお答えください') && phrase.includes('番号でお答えください'));
  });
}

// A revision from seven to one is unsafe even if seven disappears from the
// last result. The other ambiguous choices use the same rule on all menus.
export function inspectNumber(alternatives, info, heardSeven) {
  const {answer,issue} = menuDecision(alternatives,info);
  if (issue) return issue;
  if (!info.options?.some(o => o.value === '7') || !info.options.some(o => o.value === '1')) return null;
  if (answer === '7') return 'seven';
  if (answer === '1') return heardSeven ? 'one-or-seven' : 'one';
  return null;
}

// Interim hypotheses may change. Only accelerate a single unambiguous number
// on a numbered screen. Names, yes/no answers and spoken commands use finals.
export function guideNumberCandidate(alternatives, info, guides, canGoBack = false) {
  if (info.voiceField || !info.options.length) return null;
  const parse = text => explicitSeven(text, info) ? 7 : spokenNumber(text);
  const first = alternatives[0];
  // A bare 11 may still grow into 112. Only speed up a repeated interim
  // when a completed 番 was heard. Accept bare repeats on the final result.
  const word = first?.transcript || '';
  const number = parse(menuTranscript(word, info, /番|ばん|バン|版|盤/.test(word)));
  if (number === null) return null;
  const answer = String(number);
  if (menuDecision(alternatives,info).answer !== answer) return null;
  // Only the last, irreversible completion waits for the final transcript.
  if (info.key === 'guideConfirm' && answer === '1') return null;

  if (!(number === 0 || (number === 9 && canGoBack) || info.options.some(option => option.value === answer))) return null;

  // An isolated number spoken by the guide is indistinguishable in the text.
  // When it reads a numbered list, allow extra time for an echo hypothesis to
  // grow into the full option label and invalidate the short candidate.
  const lines = guides.flatMap(guide => guide.split(/[。！？!?]/));
  if (lines.some(line => parse(line) === number)) return null;
  const listed = lines.some(line => parse(line.split(/[、,，]/, 1)[0]) === number);
  return { answer, stabilityMs: listed ? 450 : 280 };
}
