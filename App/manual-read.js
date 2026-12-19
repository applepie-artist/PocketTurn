(() => {
  const send = (action, value) => webkit.messageHandlers.qwen.postMessage({action, value});
  let enabled = false;
  let current, menuTurn;
  window.stopManualRead = () => {
    current?.controller.abort();
    current = null;
  };
  window.setReadOverride = value => {
    enabled = value;
    window.stopManualRead();
  };
  send('override').then(value => { enabled = value; });

  async function play(turn) {
    if (session || VoiceRead.activeOnPage()) return;
    const previous = current;
    window.stopManualRead();
    if (previous && previous.key === turn?.key) return;
    if (!turn || !turn.root.isConnected) {
      await send('manualError', '未找到这条回复的正文。');
      return;
    }

    const text = CustomRead.textOf(turn, null);
    if (!/[\p{L}\p{N}]/u.test(text)) {
      await send('manualError', '这条回复没有可朗读的正文。');
      return;
    }
    const controller = new AbortController();
    const task = {controller, key: turn.key};
    current = task;
    const reader = new CustomRead.Reader(controller.signal);
    try {
      await send('manual');
      controller.signal.throwIfAborted();
      reader.update(text, true);
      await reader.play();
    } catch (error) {
      if (!controller.signal.aborted) await send('manualError', error.message || String(error));
    } finally {
      reader.dispose();
      if (current === task) current = null;
    }
  }

  window.addEventListener('click', event => {
    if (!enabled || !event.isTrusted) return;
    const button = event.target.closest?.('button, [role="button"], [role="menuitem"]');
    if (!button) return;
    const menu = button.closest('[role="menu"]');
    const read = ui.read(button);
    if (!read && !menu) {
      menuTurn = ui.turns().find(t => t.role === 'assistant' && ui.more(t) === button);
    }
    if (!read || button.getAttribute('aria-pressed') === 'true') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const turn = menu ? menuTurn : ui.turns().find(t =>
      t.role === 'assistant' && (t.root === button || t.root.contains(button)));
    if (menu) menu.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
    void play(turn);
  }, true);
  window.addEventListener('pagehide', window.stopManualRead);
})();
