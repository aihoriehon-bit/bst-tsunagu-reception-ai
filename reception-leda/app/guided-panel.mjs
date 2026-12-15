import { retryMessage } from './conversation-cue.mjs?v=20261215-yon-1';
import { choicesFor } from './guided-dialogue.mjs?v=20261215-yon-1';

export function createChoicePanel({ onAnswer }) {
  const panel=document.createElement('section');
  panel.className='guided-choices';panel.hidden=true;
  panel.setAttribute('aria-label','番号で進める受付');
  panel.innerHTML='<div class="guided-cue"></div><p class="guided-kicker">番号で進める受付・確認用デモ</p><h2></h2><p class="guided-hint"></p><p class="guided-sample" hidden>部署・担当者は動作確認用の仮の名簿です。</p><p class="guided-field-value" hidden></p><div class="guided-options"></div><p class="guided-heard" role="status"></p><div class="guided-navigation"></div>';
  document.body.append(panel);
  const q=s=>panel.querySelector(s);
  let state={}, enabled=false, signature='';
  function send(value) {if(enabled) onAnswer(value);}
  function button(label,value,host,number=null) {
    const el=document.createElement('button');el.type='button';
    if(number!==null){const badge=document.createElement('span');badge.className='guided-number';badge.textContent=String(number);el.append(badge);}
    const text=document.createElement('span');text.textContent=label;el.append(text);
    el.addEventListener('click',()=>send(value));host.append(el);
  }
  return {
    get cueHost(){return panel.hidden?null:q('.guided-cue');},
    get hasText(){return false;},
    setHeard(text,interim=false){q('.guided-heard').textContent=text?`${interim?'聞き取り中':'直前の聞き取り'}：${String(text).slice(0,100)}`:'';},
    showUnheard(reason){
      q('.guided-heard').textContent = retryMessage(reason, choicesFor(state));
    },
    show(value) {
      state=value;
      const info=choicesFor(state), nextSignature=JSON.stringify([state.step,state.role,state.departmentId,state.page,info.title,info.value,Boolean(state.history?.length)]);
      if(signature!==nextSignature){
        signature=nextSignature;q('h2').textContent=info.title;
        q('.guided-options').replaceChildren();q('.guided-navigation').replaceChildren();
        info.options.forEach(item=>button(item.label,item.value,q('.guided-options'),item.value));
        q('.guided-sample').hidden=!info.sample;
        q('.guided-field-value').hidden=!info.value;q('.guided-field-value').textContent=info.value||'';
        if(state.history?.length)button('9 戻る','9',q('.guided-navigation'));
        button('0 もう一度聞く','0',q('.guided-navigation'));
      }
    },
    setEnabled(value,speaking) {
      enabled=value;
      panel.hidden=!enabled || ['confirm','done','cancelled','finished'].includes(state.step) || !state.step;
      panel.querySelectorAll('button').forEach(el=>{el.disabled=!enabled;});
      q('.guided-hint').textContent=speaking?'案内中です。音声は緑のマイクのあとにお願いします。':choicesFor(state).voiceField?'緑のマイクが出たら、ゆっくりお話しください。':'数字だけ話すか、番号のボタンを押してください。';
    },
    setCue(cue){
      panel.dataset.turn=cue.mode;
      const info=choicesFor(state);
      if (cue.mode === 'error') {
        q('.guided-hint').textContent = info.voiceField ? '受付スタッフにお声がけください。' : '画面の番号を押して選べます。';
        return;
      }
      const companyHelp = '「株式会社あおぞらです」のように社名まで、または「個人です」とお話しください。';
      const numberHelp = info.options.some(item => item.value === '7')
        ? '数字だけで答えられます。7番は「なな」とお話しください。'
        : '「いち」「に」のように、数字だけでも答えられます。';
      q('.guided-hint').textContent=info.companyName && cue.mode==='listening'?companyHelp:state.nameReadingNeeded&&state.step==='visitorName'?'緑のマイクが出たら、お名前を一音ずつ区切ってお話しください。'
        :cue.duringGuide?(info.voiceField?'案内の途中からお話しいただけます。':info.confirmation?'案内中でも、番号・「はい」・「合っています」・「訂正」で答えられます。':numberHelp)
        :cue.mode==='speaking'?'案内中です。音声は緑のマイクが出てからお答えください。'
        :cue.mode==='listening'?(choicesFor(state).voiceField?'会社名・お名前は声でお伝えください。':numberHelp)
        :info.voiceField?(cue.mode==='preparing'?'「マイクON」の表示をお待ちください。':'会社名・お名前はマイクが必要です。マイクを許可してください。'):'マイクの準備前でもボタンで選べます。';
    },
    hide(){panel.hidden=true;enabled=false;signature='';},
  };
}
