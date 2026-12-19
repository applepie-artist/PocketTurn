const CustomRead = (() => {
  const bridge = (action, value) => webkit.messageHandlers.qwen.postMessage({action, value});

  // The mobile action bar lives outside the message list. A speaker button
  // identifies the latest reply's controls, but has no message text of its own.
  function mobileReply(reply, expected) {
    const bar = reply?.root.closest('.turn-action-controls') ||
      reply?.root.closest('[role="toolbar"], [aria-label="Response actions" i]') ||
      reply?.root.closest('button');
    if (!bar || expected === undefined) return null;
    const userSelector = '[class~="group/user-message"], [data-message-author-role="user"], [data-turn="user"]';
    const proseSelector = '[class*="--entity-prose-inset:"], .markdown, [data-message-content]';
    // Work can group the response and its actions under different wrappers.
    const main = bar.closest?.('main, [role="main"]');
    if (main) {
      const beforeBar = el => el.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING;
      const user = [...main.querySelectorAll(userSelector)].filter(beforeBar).at(-1);
      if (!user) return null;
      const bubble = user.querySelector('.whitespace-pre-wrap') || user;
      if (expected !== null && VoicePage.normalize(bubble.textContent) !== expected) return null;
      const bodies = [...main.querySelectorAll(proseSelector)].filter(body =>
        beforeBar(body) && (user.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !body.closest(userSelector + ', aside, nav, form, [hidden], [aria-hidden="true"]') &&
        !body.parentElement?.closest(proseSelector));
      return {bodies};
    }
    for (let list = bar.previousElementSibling; list; list = list.previousElementSibling) {
      const user = [...list.querySelectorAll(userSelector)].at(-1);
      if (!user) continue;
      const bubble = user.querySelector('.whitespace-pre-wrap') || user;
      if (expected !== null && VoicePage.normalize(bubble.textContent) !== expected) return null;
      const bodies = [...list.querySelectorAll(proseSelector)].filter(body =>
        (user.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !body.closest(userSelector) && !list.contains(body.parentElement?.closest(proseSelector))
      );
      return {bodies};
    }
    return null;
  }

  function textOf(reply, expected) {
    const author = '[data-message-author-role="assistant"], [data-message-role="assistant"], [data-turn="assistant"]';
    const root = reply.root;
    const mobile = mobileReply(reply, expected);
    const message = root.matches(author) ? root : root.querySelector(author) || root;
    const content = '.markdown, [data-message-content]';
    const bodies = mobile ? mobile.bodies : (message.matches(content) ? [message] : [...message.querySelectorAll(content)]
      .filter(el => !message.contains(el.parentElement?.closest(content))));
    if (mobile && !bodies.length) return '';
    if (!bodies.length && message.matches('button, [role="button"], [role="toolbar"]')) return '';
    return (bodies.length ? bodies : [message]).map(body => {
      const copy = body.cloneNode(true);
      const furniture = 'pre, button, [role="button"], [role="toolbar"], script, style, [hidden], .sr-only, ' +
        '[aria-hidden="true"], [data-message-attribution], time, [data-message-author-role="user"], ' +
        '[data-message-role="user"], [data-turn="user"], form, nav';
      copy.querySelectorAll(furniture).forEach(el => el.remove());
      copy.querySelectorAll('br').forEach(el => el.replaceWith('\n'));
      copy.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,tr,blockquote').forEach(el => el.append('\n'));
      return copy.textContent.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
    }).filter(Boolean).join('\n');
  }

  function boundary(text, finished) {
    if (finished && text.length <= 260) return text.length;
    const softMin = 140, target = 200, max = 260;
    const paragraph = text.lastIndexOf('\n', target);
    if (paragraph >= softMin) return paragraph + 1;
    const next = text.indexOf('\n', target);
    if (next >= 0 && next < max) return next + 1;
    if (text.length < max && !finished) return 0;
    const punctuation = /[。！？!?；;](?:[”’"）】])?|\.(?=\s)/gu;
    const ends = [...text.slice(0, max).matchAll(punctuation)].map(m => m.index + m[0].length);
    const sentence = ends.findLast(n => n >= softMin && n <= target) ?? ends.find(n => n > target);
    if (sentence) return sentence;
    const space = text.lastIndexOf(' ', max);
    if (space >= softMin) return space + 1;
    return /[\uD800-\uDBFF]/.test(text[max - 1] ?? '') ? max - 1 : Math.min(max, text.length);
  }

  class Reader {
    constructor(signal) {
      this.controller = new AbortController();
      this.signal = this.controller.signal;
      this.parent = signal;
      this.abort = () => this.dispose();
      signal.addEventListener('abort', this.abort, {once:true});
      this.consumed = '';
      this.snapshot = '';
      this.queue = [];
      this.ended = false;
    }

    update(text, finished) {
      if (this.signal.aborted) return;
      // Only a stable prefix can be read. The renderer may revise the trailing
      // paragraph or replace the whole turn while formatting the answer.
      const previous = this.snapshot;
      this.snapshot = text;
      if (!text.startsWith(this.consumed)) {
        if (finished) {
          this.ended = true;
          this.wake?.();
        }
        return;
      }
      const stable = finished ? text : text.slice(0, commonPrefix(previous, text));
      let rest = stable.slice(this.consumed.length);
      while (rest) {
        const cut = boundary(rest, finished);
        if (!cut) break;
        const part = rest.slice(0, cut);
        this.consumed += part;
        rest = rest.slice(cut);
        if (/[\p{L}\p{N}]/u.test(part)) this.queue.push(part.trim());
      }
      this.ended = finished;
      this.wake?.();
    }

    async next() {
      while (!this.queue.length && !this.ended) {
        await VoicePage.abortable(new Promise(resolve => { this.wake = resolve; }), this.signal);
      }
      this.signal.throwIfAborted();
      const text = this.queue.shift();
      return text && bridge('synthesize', text);
    }

    async play() {
      let id = await this.next();
      const started = Boolean(id);
      while (id) {
        this.signal.throwIfAborted();
        const playing = bridge('play', id);
        // Prefetch at most one more segment while this one plays. Install a
        // rejection handler immediately even if the current audio runs long.
        const next = this.next();
        next.catch(() => {});
        await playing;
        id = await next;
      }
      return started;
    }

    set interruptRequested(value) {
      if (!value || this.interrupted) return;
      this.interrupted = true;
      this.dispose();
    }

    dispose() {
      this.parent.removeEventListener('abort', this.abort);
      this.controller.abort();
      if (!this.cancelled) {
        this.cancelled = true;
        bridge('cancel').catch(() => {});
      }
    }
  }

  function commonPrefix(a, b) {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i;
  }

  return {Reader, textOf, mobileReply, boundary};
})();
