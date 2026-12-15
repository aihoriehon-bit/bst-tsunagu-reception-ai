// Only recognition's real start event may invite the visitor to speak.
export function conversationCue({ speaking, enabled, supported, audible, active, present, visible = true, micStatus, expectingAnswer = false, voiceLabel = '', issue = '' }) {
  const cue = (mode, label, title, detail) => ({ mode, label, title, detail });
  if (!visible) return cue('paused', '一時停止', '聞き取りを止めています', '画面に戻ると受付を再開します。');
  if (issue) return cue('error', '確認してください', '音声会話を再開できません', issue);
  if (!audible) return cue('paused', '音声OFF', '音声をONにしてください', '右上の音声ボタンで会話を再開できます。');
  if (!supported) {
    return voiceLabel
      ? cue('error', '音声入力非対応', '音声入力を利用できません', '受付スタッフにお声がけください。')
      : cue('error', '音声入力非対応', '画面の番号を押してください', '音声入力が必要な場合は受付スタッフにお声がけください。');
  }
  if (speaking && micStatus === 'interruptible') {
    return { ...cue('listening', '案内中・マイクON', 'いま、お答えいただけます', voiceLabel
      ? `${voiceLabel}をそのままお話しください。`
      : '番号は数字だけで答えられます。'), duringGuide: true };
  }
  if (micStatus === 'permission' || micStatus === 'unavailable' || micStatus === 'network') {
    const next = voiceLabel ? '受付スタッフにお声がけください。' : '画面の番号でも選べます。';
    if (micStatus === 'network') return cue('error','接続が切れました','「再接続」を押してください',next);
    if (micStatus === 'unavailable') return cue('error','マイクを使えません','マイクの接続を確認してください',next);
    return cue('error','マイクの許可が必要です','ブラウザでマイクを許可してください',next);
  }
  if (speaking && expectingAnswer && supported && !enabled) {
    return cue('paused', 'マイクOFF', '話して答えるにはマイクを許可してください', voiceLabel ? '「マイクを許可」を押してください。' : '画面の番号でも選べます。');
  }
  if (speaking && expectingAnswer && micStatus === 'preparing') {
    return cue('preparing', 'マイク準備中', 'マイクが使えるまでお待ちください', voiceLabel ? '「マイクON」と出たら、お話しください。' : '「案内中・マイクON」と出たら、番号だけでも答えられます。');
  }
  if (speaking) return cue('speaking', 'つなぐの番', 'つなぐが話しています', 'いまは聞き取りを止めています。「どうぞ、お話しください」に変わってからお話しください。');
  if (!enabled) return cue('paused', 'マイクOFF', 'まず、マイクを許可してください', '一度許可すると、つなぐの挨拶後にお話しいただけます。');
  if (!present) return cue('waiting', '受付待機', 'カメラの前でお待ちください', '来訪者を確認してから挨拶します。まだ聞き取りは始まっていません。');
  if (!active) return cue('waiting', '挨拶の準備中', 'つなぐの挨拶をお待ちください', '挨拶が終わると、話すタイミングをここに表示します。');
  if (micStatus === 'listening') return cue('listening', 'あなたの番・マイクON', 'どうぞ、お話しください', 'いま、聞き取っています。ご用件をお話しください。');
  if (micStatus === 'processing') return cue('preparing', 'お待ちください', '返答を準備しています', '聞き取りを止めています。つなぐの返答をお待ちください。');
  return cue('preparing', 'もう少しお待ちください', 'マイクを準備しています', 'まだ聞き取りは始まっていません。緑色の表示に変わったらお話しください。');
}

export function retryMessage(reason, info) {
  if (reason === 'company-prefix') return '「株式会社」などに続けて、会社名までお話しください。';
  if (reason === 'one-or-seven') return '1番なら「いち」、7番なら「なな」とお答えください。';
  if (reason === 'four-hint') return '4番なら「よんばん」とお話しください。画面の番号も押せます。';
  if (reason === 'seven-hint') return '7番なら「なな」とお話しください。ほかの番号も選べます。';
  if (reason === 'ambiguous') return '候補が複数あります。選ぶ番号を一つだけお話しください。';
  if (info.companyName) return '会社名を続けてお話しください。例「株式会社あおぞらです」';
  if (info.voiceField) return 'お名前をもう一度、ゆっくりお話しください。';
  return '聞き取れませんでした。数字をゆっくり話すか、画面の番号を押してください。';
}
