const ui = VoicePage;
  function readyComposer(carried = '') {
    const form = ui.composer();
    if (!form || !ui.editor()) throw new Error('Open a ChatGPT conversation with a message composer.');
    if (ui.stopGenerating()) throw new Error('Wait for the current response to finish, then choose Start.');
    if (ui.draft() !== carried || ui.hasAttachment(form)) throw new Error('Send or clear the existing draft and attachments, then choose Start.');
    if (!ui.dictate(form)) throw new Error('ChatGPT’s native dictation button is unavailable in this composer.');
    return form;
  }

  async function transcript(turn, signal) {
    let idleSince = null;
    let sawBusy = false;
    let last = '';
    let since = 0;
    return ui.until(() => {
      const form = ui.composer(turn.form);
      const rec = ui.recording(form);
      if (rec) return null;
      if (!ui.editor() || form?.matches('[aria-busy="true"]') ||
          [...(form?.querySelectorAll('[aria-busy="true"], [role="progressbar"]') || [])].some(ui.visible)) {sawBusy = true; idleSince = null; return null;}
      if (ui.hasAttachment(form)) throw new Error('Review the attachment in your draft before sending.');
      const text = ui.draft();
      const unchanged = !text || text === turn.carried;
      if (unchanged && ui.dictate(form) && !ui.stopGenerating()) {
        idleSince ??= performance.now();
        if (performance.now()-idleSince >= (sawBusy ? 700 : 6500))
          return {empty:true};
      } else idleSince = null;
      if (last !== text) { last = text; since = performance.now(); }
      return !unchanged && ui.send(form) && performance.now() - since >= 500 ? text : null;
    }, signal, 25000, '网页仍未完成转写，请检查输入框。');
  }
const post = s => webkit.messageHandlers.voice.postMessage(s);
let session, finish, recorderRunning = false, pendingPause = false;
let followUp, writingDraft = false;
window.followUpDetected = () => {
  if (followUp) followUp.detected = true;
};
window.recorderStarted = () => { recorderRunning = true };
let reader;
window.interruptVoice = () => {
  if (!reader) return;
  reader.interruptRequested = true;
  document.dispatchEvent(new Event('sv-interruption'));
};
window.recorderStopped = () => {
  recorderRunning = false;
  if (finish) finish('lost');
};
window.stopVoice = () => { if (finish) finish('draft'); else session?.abort(); };
window.finishVoice = (allowFollowUp = false) => {
  if (allowFollowUp) followUp = {until: performance.now() + 1300, detected: false};
  if (finish) finish();
  else if (recorderRunning) pendingPause = true;
};
window.startVoice = async (customRead = false) => {
  if (session) return;
  session = new AbortController();
  const {signal} = session;
  const restoreKeyboard = quietKeyboard(signal);
  // Empty attempts share one listening budget. Waiting for a reply and
  // playback do not consume the next turn's time.
  const limit = 20 * 60 * 1000;
  let deadline = 0, timeout;
  const expire = () => {
    post('聆听超时');
    session?.abort();
  };
  function disarm() {
    clearTimeout(timeout);
    deadline = 0;
  }
  let form, playback, capturing = false;
  let carried = '';
  const recording = () => {
    const regular = ui.recording(ui.composer(form));
    if (regular || !document.hidden) return regular;
    // Layout-dependent visibility checks can fail while WebKit is offscreen.
    const roots = form?.isConnected ? [form] : [...document.querySelectorAll('main form')];
    const buttons = roots.flatMap(root=>[...root.querySelectorAll('button:not(:disabled)')]);
    const stop = buttons.filter(b=>['stop dictation','finish dictation','submit dictation'].includes(ui.name(b)));
    if (stop.length!==1) return null;
    return {finish:stop[0],cancel:buttons.find(b=>['cancel','cancel dictation'].includes(ui.name(b)))};
  };
  const edit = e => {
    if (!writingDraft && e.isTrusted && ui.editor()?.contains(e.target)) session?.abort();
  };
  const confirm = e => {
    if (!e.isTrusted || !capturing) return;
    const rec = recording();
    if (rec?.finish.contains(e.target)) finish?.(true);
    else if (rec?.cancel?.contains(e.target)) {
      capturing = false;
      session?.abort();
    }
  };
  document.addEventListener('click',confirm,true);
  document.addEventListener('beforeinput',edit,true);
  try {
    for (;;) {
      signal.throwIfAborted();
      if(VoiceRead.activeOnPage()) throw Error('请先停止播放');
      form = readyComposer(carried);
      followUp = null;
      recorderRunning = pendingPause = false;
      if (!deadline) {
        deadline = performance.now() + limit;
        timeout = setTimeout(expire, limit);
      }
      if (performance.now() >= deadline) return expire();
      post('准备听写');
      capturing = true;
      ui.dictate(form).click();
      let visibleSince = null;
      let checked = false;
      await ui.until(()=>{
        if (recording() || (document.hidden && recorderRunning)) return true;
        if (document.hidden) {
          visibleSince = null;
          if (!checked) {
            checked=true;
            post(ui.dictate(ui.composer(form)) ? '等待听写启动' : '等待录音控件');
          }
        }
        else visibleSince ??= performance.now();
        if (visibleSince !== null && performance.now()-visibleSince>15000)
          throw Error('未找到听写结束按钮');
        return false;
      },signal,120000,'锁屏后未能恢复听写，请解锁后重新开始。');
      let missingSince = null;
      const controlCheck = setInterval(()=>{
        if (document.hidden || recording()) {missingSince=null; return}
        missingSince ??= performance.now();
        if (performance.now()-missingSince>1600) finish?.('lost');
      }, 250);
      const manual = await new Promise((resolve,reject)=>{
        const abort = () => reject(signal.reason);
        finish = (manual = false) => {
          signal.removeEventListener('abort',abort);
          resolve(manual);
        };
        signal.addEventListener('abort',abort,{once:true});
        post('聆听中');
        if (pendingPause) finish();
      }).finally(() => clearInterval(controlCheck));
      finish = null;
      signal.throwIfAborted();
      if (performance.now() >= deadline) return expire();
      if (manual === 'lost') {
        capturing = false;
        throw Error('网页听写已结束，请检查输入框后重新开始。');
      }

      if (manual !== true) {
        const rec = recording();
        if (rec) rec.finish.click();
        else if (document.hidden && recorderRunning) {
          // Toggle once. A repeat after a delayed stop would start another take.
          post('快捷键确认听写');
          const target = document.activeElement || document.body;
          for (const type of ['keydown','keyup']) {
            target.dispatchEvent(new KeyboardEvent(type,{
              key:'D',code:'KeyD',keyCode:68,which:68,ctrlKey:true,shiftKey:true,
              bubbles:true,cancelable:true,composed:true
            }));
          }
          const sentAt = performance.now();
          const result = await ui.until(()=>{
            if (!recorderRunning) return 'stopped';
            if (performance.now()-sentAt < 1500) return null;
            return recording()?.finish;
          },signal,60000,'未找到网页听写确认按钮，请解锁检查输入框。');
          if (result !== 'stopped' && recorderRunning) {
            post('按钮确认听写');
            result.click();
          }
        } else throw Error('听写已中断，请检查输入框');
      }
      capturing = false;
      post('转写中');
      if (manual === 'draft') return;
      const segment = await transcript({form, carried},signal);
      signal.throwIfAborted();
      let expected = segment.empty ? carried : segment;
      if (!segment.empty && carried && !segment.startsWith(carried)) {
        expected = carried + ' ' + segment;
      }
      if (expected && ui.draft() !== expected) {
        writeVoiceDraft(expected);
        await ui.until(() => ui.draft() === expected && ui.send(ui.composer()),
          signal, 2500, '前后两段文字未能合并，请检查输入框。');
      }
      const continuation = followUp;
      if (continuation && !continuation.detected && performance.now() < continuation.until) {
        await ui.until(() => continuation.detected || performance.now() >= continuation.until, signal,
          4000, '续说等待超时。', 50);
      }
      followUp = null;
      if (continuation?.detected) {
        carried = expected;
        post('续说已接上');
        continue;
      }
      if (continuation) post('续说窗口关闭');
      if (!expected) {
        if (recorderRunning) throw Error('听写还在录音，请检查输入框。');
        post('没听清');
        if (performance.now() >= deadline) return expire();
        await ui.delay(500,signal);
        continue;
      }
      carried = '';
      if (performance.now() >= deadline) return expire();
      disarm();
      post('已取得文字');
      readyToSend(expected);
      const before = ui.baseline();
      ui.send(ui.composer()).click();
      const options = {wasSent:()=>true,onAccepted:()=>post('等待回答')};
      if (customRead) {
        const result = await readCustom(before, expected, signal, options);
        if (result === 'interrupted') {
          post('已打断');
          continue;
        }
        post('朗读结束');
        await ui.delay(350,signal);
        continue;
      }
      const reply = await ui.nextReply(before,expected,signal,options);
      post('收到回复');
      if (symbolsOnly(reply.root, expected)) {
        post('朗读结束');
        await ui.delay(350,signal);
        continue;
      }
      playback = new VoiceRead.Playback(reply);
      post('准备朗读');
      await playback.activate(signal);
      reader = playback;
      const interrupted = await playback.waitForEnd(signal,()=>post('朗读中'),()=>ui.playingMedia());
      reader = null;
      playback.dispose();
      playback = null;
      if (interrupted) {post('已打断');continue}
      post('朗读结束');
      await ui.delay(350,signal);
    }
  } catch(e) {
    if(!signal.aborted) post('!'+e.message);
  } finally {
    disarm();
    reader = null;
    finish = null;
    followUp = null;
    document.removeEventListener('click',confirm,true);
    document.removeEventListener('beforeinput',edit,true);
    if(capturing) recording()?.cancel?.click();
    if(playback?.sent) await playback.stop(AbortSignal.timeout(3500)).catch(()=>{});
    playback?.dispose();
    restoreKeyboard();
    session = null;
    post('停止');
  }
};
async function readCustom(before, expected, signal, options) {
  // Keep the response poll separate so an interruption drops the speech queue
  // and can stop only the reply we already verified as ours.
  const readerForTurn = new CustomRead.Reader(signal);
  reader = readerForTurn;
  let linked;
  const generation = ui.nextReply(before, expected, readerForTurn.signal, {
    ...options,
    onProgress(reply) {
      linked = reply.key;
      readerForTurn.update(CustomRead.textOf(reply, expected), false);
    }
  }).then(async reply => {
    if (!CustomRead.mobileReply(reply, expected)) {
      readerForTurn.update(CustomRead.textOf(reply, expected), true);
      return;
    }

    // On mobile the action bar can mount several seconds before answer text.
    // Follow the same submitted user message through toolbar rerenders.
    let text = '', changedAt = performance.now();
    const waitingSince = changedAt;
    await ui.until(() => {
      const current = ui.locate(reply.key) || ui.turns().at(-1);
      if (current?.role !== 'assistant' || !CustomRead.mobileReply(current, expected)) {
        if (performance.now() - changedAt > 4500) throw Error('回复页面已改变，已暂停朗读。');
        return false;
      }
      linked = current.key;
      const latest = CustomRead.textOf(current, expected);
      if (text !== latest) {
        text = latest;
        changedAt = performance.now();
      }
      readerForTurn.update(text, false);
      return text ? !ui.stopGenerating() && performance.now() - changedAt >= 1500
        : performance.now() - waitingSince >= 18000;
    }, readerForTurn.signal, 600000, '等待网页回复正文超时。', 200);
    readerForTurn.update(text, true);
  });
  try {
    const [, played] = await Promise.all([generation, readerForTurn.play()]);
    return played ? 'played' : 'empty';
  } catch (error) {
    if (!readerForTurn.interrupted || signal.aborted) throw error;
    if (linked && ui.locate(linked)) {
      ui.stopGenerating()?.click();
      await ui.until(() => !ui.stopGenerating(), signal, 4000, '未能确认回复已停止。');
    }
    return 'interrupted';
  } finally {
    reader = null;
    readerForTurn.dispose();
  }
}
function readyToSend(expected){
  const f = ui.composer();
  if(!ui.send(f)||ui.draft()!==expected||ui.hasAttachment(f)||ui.stopGenerating())
    throw Error('输入内容有变，已暂停发送');
}

function writeVoiceDraft(text) {
  const editor = ui.editor();
  if (!editor) throw Error('找不到输入框，无法合并续说文字。');
  writingDraft = true;
  try {
    if (editor.matches('textarea')) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, text);
      editor.dispatchEvent(new Event('input', {bubbles: true}));
    } else {
      editor.focus({preventScroll: true});
      const selection = document.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand('insertText', false, text) && ui.draft() !== text) {
        throw Error('前后两段文字未能合并，请检查输入框。');
      }
    }
  } finally {
    writingDraft = false;
    editor.blur();
  }
}

function quietKeyboard(signal) {
  const saved = new Map();
  function suppress() {
    const editor = ui.editor();
    if (!editor || writingDraft) return;
    if (!saved.has(editor)) saved.set(editor,editor.getAttribute('inputmode'));
    editor.setAttribute('inputmode','none');
    if (editor.contains(document.activeElement)) document.activeElement.blur();
  }
  suppress();
  document.addEventListener('focusin',suppress,{capture:true,signal});
  const observer = new MutationObserver(suppress);
  observer.observe(document.body,{childList:true,subtree:true});
  return () => {
    observer.disconnect();
    document.removeEventListener('focusin',suppress,true);
    for(const [el,value] of saved) {
      if(value===null) el.removeAttribute('inputmode');
      else el.setAttribute('inputmode',value);
    }
  };
}

function symbolsOnly(root, expected) {
  const textFromReply = CustomRead.textOf({root}, expected);
  if (textFromReply) return !/[\p{L}\p{N}]/u.test(textFromReply);
  const body = root.querySelector('.markdown, [data-message-content], [data-message-author-role="assistant"]') || root;
  const copy = body.cloneNode(true);
  copy.querySelectorAll('button, [role="toolbar"], .sr-only, [hidden], [aria-hidden="true"]').forEach(el=>el.remove());
  const text = copy.textContent.trim();
  return text.length > 0 && !/[\p{L}\p{N}]/u.test(text);
}
