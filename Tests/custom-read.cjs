const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

function customRead(send) {
  const helpers = {
    normalize: value => value.replace(/\s+/g, ' ').trim(),
    abortable(promise, signal) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        signal.addEventListener('abort', () => reject(signal.reason), {once:true});
        promise.then(resolve,reject);
      });
    }
  };
  return vm.runInNewContext(fs.readFileSync('App/custom-read.js','utf8') + '\nCustomRead', {
    AbortController, Node: {DOCUMENT_POSITION_FOLLOWING: 4}, VoicePage: helpers, webkit:{messageHandlers:{qwen:{postMessage:send}}}
  });
}

test('prefer a natural paragraph around 200 characters', () => {
  const {boundary} = customRead();
  const first = '这是一句。'.repeat(36);
  assert.equal(boundary(first, false), 0);
  assert.equal(boundary(first + '\n下一段还在写。', false), first.length + 1);
  assert.equal(boundary('短回复。', true), 4);
  const long = '这是需要先写一段再接着说的长段落。'.repeat(11) + '。' + '然后再写下一部分。'.repeat(20);
  assert.equal(long[boundary(long, false) - 1], '。');
});

test('read stable paragraphs once, with one staged segment while playing', async () => {
  const calls = [];
  const played = [];
  let release;
  const {Reader} = customRead(async ({action,value}) => {
    calls.push(action);
    if (action === 'synthesize') return value;
    if (action === 'play') {
      played.push(value);
      if (played.length === 1) await new Promise(resolve => {release = resolve});
    }
    return true;
  });
  const first = '前一段应该按同一种语气自然地读完。'.repeat(11);
  const reader = new Reader(new AbortController().signal);
  const playing = reader.play();
  reader.update(first + '\n第二段。', false);
  assert.deepEqual(calls, []);
  reader.update(first + '\n第二段。', false);
  reader.update(first + '\n第二段读完。', true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['synthesize','play','synthesize']);
  release();
  await playing;
  assert.deepEqual(played, [first,'第二段读完。']);
  reader.dispose();
});

test('an interruption cancels pending playback without synthesizing an unspoken paragraph', async () => {
  const calls = [];
  let stop;
  const {Reader} = customRead(async ({action,value}) => {
    calls.push(action);
    if (action === 'synthesize') return value;
    if (action === 'play') await new Promise(resolve => {stop = resolve});
    if (action === 'cancel') stop?.();
    return true;
  });
  const reader = new Reader(new AbortController().signal);
  const playing = reader.play();
  const text = '这一段会读出来。'.repeat(24) + '\n这段还在写';
  reader.update(text, false);
  reader.update(text, false);
  await new Promise(resolve => setImmediate(resolve));
  reader.interruptRequested = true;
  await assert.rejects(playing, {name:'AbortError'});
  reader.update(text + '。', true);
  assert.deepEqual(calls, ['synthesize','play','cancel']);
});

test('the detached mobile toolbar reads only prose after the latest matching user bubble', () => {
  const {mobileReply} = customRead();
  const olderUser = {};
  const oldProse = {closest: () => null, parentElement: {closest: () => null}};
  const latestProse = {closest: () => null, parentElement: {closest: () => null}};
  const nestedProse = {closest: () => null, parentElement: {closest: () => latestProse}};
  const latestUser = {
    querySelector: () => ({textContent:' 当前问句。 '}),
    compareDocumentPosition: element => element === oldProse ? 2 : 4
  };
  const list = {
    querySelectorAll(selector) {
      return selector.includes('user-message') ? [olderUser, latestUser] : [oldProse, latestProse, nestedProse];
    },
    contains: element => element === latestProse
  };
  const spacer = {previousElementSibling:list, querySelectorAll:()=>[]};
  const toolbar = {previousElementSibling:spacer};
  const reply = {root:{closest:()=>toolbar}};
  const result = mobileReply(reply, '当前问句。');
  assert.equal(result.bodies.length,1);
  assert.equal(result.bodies[0],latestProse);
  assert.equal(mobileReply(reply, '前一条问句。'),null);
});

test('separate Work toolbar only selects prose between this question and its controls', () => {
  const {mobileReply} = customRead();
  const element = position => ({
    position, closest: () => null,
    compareDocumentPosition: other => position < other.position ? 4 : 2
  });
  const user = {...element(2), textContent: '这一轮', querySelector: () => null};
  const answer = element(3);
  const main = {
    querySelectorAll: selector => selector.includes('user-message')
      ? [user] : [element(1), answer, element(5)]
  };
  const bar = {...element(4), closest: () => main};
  const reply = {root: {closest: selector => selector.includes('toolbar') ? bar : null}};
  assert.deepEqual([...mobileReply(reply, '这一轮').bodies], [answer]);
  assert.equal(mobileReply(reply, '其他问题'), null);
});

test('manual override intercepts only real clicks and reads the selected older reply', async () => {
  const actions = [];
  let click;
  const window = {addEventListener(name, fn) { if (name === 'click') click = fn; }};
  const button = {closest: selector => selector.startsWith('button') ? button : null, getAttribute:()=>null};
  const turns = ['old','new'].map(key => ({
    key, role:'assistant', root:{isConnected:true, contains:()=>key==='old'}
  }));
  const send = async ({action,value}) => {
    actions.push([action,value]);
    if (action === 'override') return false;
    if (action === 'synthesize') return 'clip';
  };
  const ui = {read:()=>button, turns:()=>turns};
  const CustomRead = {...customRead(send), textOf:turn=>turn.key};
  vm.runInNewContext(fs.readFileSync('App/manual-read.js','utf8'), {
    window, ui, CustomRead, AbortController, session:null, VoiceRead:{activeOnPage:()=>false},
    webkit:{messageHandlers:{qwen:{postMessage:send}}}
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  let intercepted = 0;
  const event = {target:button,isTrusted:true,preventDefault(){intercepted++},stopImmediatePropagation(){}};
  click(event);
  window.setReadOverride(true);
  click({...event,isTrusted:false});
  assert.equal(intercepted,0);
  click(event);
  await flush();
  assert.equal(intercepted,1);
  assert.deepEqual(actions.map(([action])=>action),['override','manual','synthesize','play','cancel']);
  assert.equal(actions[2][1],'old');
});
