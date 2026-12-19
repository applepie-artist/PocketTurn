const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=name=>fs.readFileSync(__dirname+'/../App/'+name+'.js','utf8');
for(const scenario of ['two rounds','qwen emoji','delayed control','empty transcript','foreground empty','foreground timeout','no control','foreground','shortcut','shortcut empty','shortcut delayed','foreground follow-up','foreground follow-up replaces','foreground follow-up no words','foreground window expires']) {
  test(scenario,async()=>{
    const emoji=scenario==='qwen emoji';
    const empty=scenario.includes('empty');
    const follow=scenario.startsWith('foreground follow-up');
    const followWindow=follow||scenario==='foreground window expires';
    let followReported=false;
    let now=0,starts=0,confirmed=0,draft='',ready=Infinity;
    const sent=[],events=[],keys=[],listeners={};let expire, timers=0, cancelled=false;
    const form={isConnected:true,querySelectorAll:()=>[],matches:()=>false};
    const ui={
      visible:()=>true,composer:()=>form,editor:()=>form,hasAttachment:()=>false,stopGenerating:()=>false,
      dictate:()=>({click(){
        starts++;ctx.recorderStarted();
        ready=scenario.startsWith('foreground')?now:scenario==='no control'||scenario.startsWith('shortcut')?Infinity:now+800;
      }}),
      recording:()=>now>=ready?{cancel:{click(){cancelled=true}},finish:{click(){
        confirmed++;ctx.recorderStopped();ready=Infinity;
        if (follow && starts===2) {
          if (scenario.endsWith('replaces')) draft='续说第二句';
          else if (!scenario.endsWith('no words')) draft+=' 续说第二句';
        } else draft=empty&&starts<=5?'':'锁屏第一句';
      }}}:null,
      draft:()=>draft,send:()=>draft?{click(){sent.push(draft);draft=''}}:null,
      delay:async ms=>{now+=ms},baseline:()=>({}),nextReply:async(before,text,opts,{onAccepted})=>{onAccepted();if((emoji || scenario==='two rounds') && starts===1)return {root:{}};ctx.stopVoice();throw Error('end fixture')},
      until:async(check,signal,timeout,msg)=>{
        const end=now+timeout;
        while(now<end){
          if(scenario==='shortcut delayed' && now===1200){ctx.recorderStopped();draft='锁屏第一句'}
          if(follow && !followReported && now>=200 && confirmed===1){followReported=true;ctx.followUpDetected()}
          const value=check(); if(value)return value; now+=100}
        throw Error(msg)
      }
    };
    const ctx={VoicePage:ui,VoiceRead:{activeOnPage:()=>false},AbortController,
      KeyboardEvent:class{constructor(type,opts){this.type=type;Object.assign(this,opts)}},
      document:{body:{dispatchEvent(e){
        keys.push([e.type,e.code,e.ctrlKey,e.shiftKey]);
        if(e.type==='keydown' && ['shortcut','shortcut empty'].includes(scenario)){
          ctx.recorderStopped();
          if(scenario==='shortcut'||starts>5) draft='锁屏第一句';
        }
      }},hidden:!scenario.startsWith('foreground'),addEventListener(name,fn){listeners[name]=fn},removeEventListener(){}},
      setTimeout(fn,ms){expire=fn;timers++;assert.equal(ms,1200000);return timers},clearTimeout(){},
      setInterval:()=>1,clearInterval(){},performance:{now:()=>now},
      webkit:{messageHandlers:{voice:{postMessage(s){
        events.push(s);
        if(s==='聆听中'){
          listeners.pointerdown?.({isTrusted:true,type:'pointerdown',target:form});
          if(scenario==='foreground timeout') expire(); else ctx.finishVoice(followWindow && starts===1)
        }
      }}}}};
    if (scenario==='two rounds') {
      ctx.VoiceRead.Playback=class {
        async activate() {}
        async waitForEnd(signal, started) { started(); return false }
        dispose() {}
      };
    }
    ctx.window=ctx;
    ctx.replaceDraft=text=>{draft=text};
    vm.runInNewContext(source('loop')+';symbolsOnly=()=>false;quietKeyboard=()=>()=>{};writeVoiceDraft=replaceDraft',ctx);
    if (emoji) vm.runInNewContext("readCustom=async (...args)=>{await VoicePage.nextReply(...args);return 'empty'}",ctx);
    await ctx.startVoice(emoji);
    if (emoji || scenario==='two rounds') {
      assert.deepEqual(sent,['锁屏第一句','锁屏第一句']);
      assert.equal(timers,2);
      assert.deepEqual(events.filter(s=>['聆听中','朗读结束'].includes(s)),['聆听中','朗读结束','聆听中']);
      assert.ok(!events.includes('续说已接上'));
      return;
    }
    assert.equal(starts,empty?6:follow?2:1,events.join(','));
    assert.equal(timers,1);
    if(scenario==='foreground timeout'){
      assert.ok(events.includes('聆听超时')&&cancelled);
      assert.deepEqual(sent,[]);
      return;
    }
    if(followWindow) {
      assert.deepEqual(sent, [follow && !scenario.endsWith('no words') ? '锁屏第一句 续说第二句' : '锁屏第一句']);
      assert.equal(events.includes('续说已接上'),follow);
      assert.equal(events.includes('续说窗口关闭'),!follow);
      assert.ok(now>=1300 || follow);
      return;
    }
    if(empty){
      assert.equal(events.filter(e=>e==='没听清').length,5);
      assert.equal(events.filter(e=>e==='等待回答').length,1);
      assert.deepEqual(sent,['锁屏第一句']);
      return;
    }
    assert.equal(confirmed,scenario==='no control'||scenario.startsWith('shortcut')?0:1);
    assert.deepEqual(keys,scenario.startsWith('foreground')?[]:[['keydown','KeyD',true,true],['keyup','KeyD',true,true]]);
    assert.deepEqual(sent,['delayed control','foreground','shortcut','shortcut delayed'].includes(scenario)?['锁屏第一句']:[],events.join(','));
  })
}
test('suspended frame runs once and respects cancellation',async()=>{
 let id=0,calls=0;
 const window={requestAnimationFrame:()=>++id,cancelAnimationFrame(){},addEventListener(){},webkit:{messageHandlers:{capture:{postMessage(){}}}}};
 const devices={getUserMedia:()=>new Promise(()=>{})};
 vm.runInNewContext(source('capture'),{window,navigator:{mediaDevices:devices},location:{origin:'https://chatgpt.com'},document:{hidden:true},performance,setTimeout,clearTimeout,clearInterval});
 const cached=window.requestAnimationFrame;
 window.svCapture.begin();
 cached(()=>calls++);
 window.cancelAnimationFrame(window.requestAnimationFrame(()=>calls+=5));
 await new Promise(r=>setTimeout(r,140));
 window.svCapture.release();
 assert.equal(calls,1);
})
test('resume interrupted background dictation only within its voice session',async()=>{
  const pending=[];
  class AudioContext {
    state='interrupted';
    createMediaStreamSource(stream){return {stream}}
    async resume(){this.state='running'}
  }
  const window={AudioContext,requestAnimationFrame(){},cancelAnimationFrame(){},addEventListener(){},
    webkit:{messageHandlers:{capture:{postMessage(){}}}}};
  const document={hidden:true};
  vm.runInNewContext(source('capture'),{window,document,location:{origin:'https://chatgpt.com'},
    navigator:{mediaDevices:{getUserMedia(){}}},setTimeout:fn=>pending.push(fn)});
  const stream={active:true};
  const current=new AudioContext(), stale=new AudioContext();
  current.createMediaStreamSource(stream);
  assert.equal(pending.length,0);
  window.svCapture.begin();
  assert.equal(current.createMediaStreamSource(stream).stream,stream);
  pending.shift()();
  assert.equal(current.state,'running');
  stale.createMediaStreamSource(stream);
  window.svCapture.release();
  window.svCapture.begin();
  pending.shift()();
  assert.equal(stale.state,'interrupted');
})
test('interruption accepts only the current detector and retains the onset',()=>{
 const events=[];
 const window={requestAnimationFrame(){},cancelAnimationFrame(){},addEventListener(){},
   webkit:{messageHandlers:{capture:{postMessage:s=>events.push(s)}}}};
 vm.runInNewContext(source('capture').replace('arm, acceptInterruption, release',
   'arm, acceptInterruption, release, seed(samples) { blocks.push(samples); }'),{
   window,navigator:{mediaDevices:{getUserMedia(){}}},location:{origin:'https://chatgpt.com'}});
 const api=window.svCapture;
 api.arm(1);
 api.seed([0.2]);
 api.arm(2);
 assert.equal(api.acceptInterruption(1),false);
 assert.equal(api.acceptInterruption(2),false);
 api.seed([0.3]);
 assert.equal(api.acceptInterruption(2),true);
 assert.equal(api.acceptInterruption(2),false);
})
test('background samples on narrowband routes and recovery without replacing the recording',async()=>{
  const events=[], nodes=[];
  let rate=8000;
  class AudioContext {
    sampleRate=rate;
    state='running';
    createMediaStreamSource(){return {connect(){},disconnect(){}}}
    createMediaStreamDestination(){return {stream:{clone:()=>({active:false,getTracks:()=>[]})}}}
    createScriptProcessor(size){
      const node={size,connect(){},disconnect(){}};nodes.push(node);return node
    }
    async resume(){this.state='running'}
    async close(){this.state='closed'}
  }
  const track={readyState:'live',muted:false,stop(){this.readyState='ended'}};
  const stream={active:true,getTracks:()=>[track],getAudioTracks:()=>[track],clone(){return this}};
  const devices={getUserMedia:async()=>stream};
  const window={AudioContext,requestAnimationFrame(){},cancelAnimationFrame(){},addEventListener(){},
    webkit:{messageHandlers:{capture:{postMessage:s=>events.push(s)}}}};
  vm.runInNewContext(source('capture'),{window,AudioContext,btoa,navigator:{mediaDevices:devices},
    document:{hidden:true},location:{origin:'https://chatgpt.com'}});
  window.svCapture.begin();
  await devices.getUserMedia({audio:true});
  for(rate of [8000,16000,24000,48000]){
    window.svCapture.recover();
    const node=nodes.at(-1);
    node.onaudioprocess({inputBuffer:{duration:node.size/rate,getChannelData:()=>new Float32Array(node.size)}});
    const [kind,,encoded]=events.at(-1);
    assert.equal(kind,'listen');
    const dt=Buffer.from(encoded,'base64').length/32000;
    assert.ok(Math.abs(dt-node.size/rate)<0.001);
    assert.ok(dt>0 && dt<=0.2);
    assert.equal(track.readyState,'live');
  }
  window.svCapture.release();
})

test('dictation gates noise with pre-roll and follow-up keeps the onset during transcription and replays it through a processed recorder', async () => {
  const packets = [];
  let now = 1000, processor;
  class AudioContext {
    state = 'running';
    sampleRate = 8000;
    createMediaStreamSource() { return {connect(){},disconnect(){}}; }
    createMediaStreamDestination() { return {stream: makeStream('buffered')}; }
    createScriptProcessor() { return processor = {connect(){},disconnect(){}}; }
    async resume() {}
    async close() {}
  }
  class MediaRecorder {
    stream = makeStream('processed');
    start() {}
    addEventListener() {}
  }
  function makeStream(id) {
    const track = {id, readyState:'live', muted:false, stop(){}};
    return {active:true, getAudioTracks:()=>[track], getTracks:()=>[track], clone:()=>makeStream(id)};
  }
  const devices = {getUserMedia:async()=>makeStream('microphone')};
  const window = {AudioContext, MediaRecorder, requestAnimationFrame(){}, cancelAnimationFrame(){}, addEventListener(){},
    webkit:{messageHandlers:{capture:{postMessage:value=>packets.push(value)}}}};
  vm.runInNewContext(source('capture'), {window, AudioContext, MediaRecorder, navigator:{mediaDevices:devices}, btoa,
    location:{origin:'https://chatgpt.com'}, document:{hidden:true}, performance:{now:()=>now}});
  window.svCapture.begin();
  const initial = await devices.getUserMedia({audio:true});
  assert.equal(initial.getAudioTracks()[0].id, 'buffered');
  const deliver = value => {
    const output = new Float32Array(800);
    processor.onaudioprocess({
      inputBuffer:{duration:0.1, getChannelData:()=>new Float32Array(800).fill(value)},
      outputBuffer:{getChannelData:()=>output}
    });
    return output[0];
  };
  for (let i=0; i<12; i++) assert.equal(deliver(0.9),0);
  deliver(0.125);
  deliver(0.5);
  window.svCapture.voiced(packets.at(-1)[1]);
  deliver(0);
  assert.equal(deliver(0),0.125);
  assert.equal(deliver(0),0.5);
  for (let i=0; i<8; i++) deliver(0.9);
  assert.equal(deliver(0.9),0);
  window.svCapture.arm(4,true);
  deliver(0.75); // Cue itself must not enter the captured phrase.
  assert.equal(packets.filter(p=>p[0]==='vad').length,0);
  now += 100;
  deliver(0.25);
  assert.equal(packets.at(-1)[0],'vad');
  assert.equal(window.svCapture.acceptInterruption(4),true);
  for (let i=0; i<90; i++) {
    now += 100;
    deliver(0);
  }
  const supplied = await devices.getUserMedia({audio:true});
  assert.equal(supplied.getAudioTracks()[0].id,'buffered');
  new window.MediaRecorder().start(); // the page processed the stream before creating its recorder
  assert.equal(deliver(0),0.25);
});

test('skip an emoji in a detached mobile reply', () => {
  const ctx = {VoicePage:{}, window:{}, CustomRead:{textOf:()=> '🤐'}};
  vm.runInNewContext(source('loop'),ctx);
  assert.equal(ctx.symbolsOnly({},'question'), true);
  ctx.CustomRead.textOf = () => '好 🤐';
  assert.equal(ctx.symbolsOnly({},'question'), false);
});

test('a new read aloud error ends silent playback normally', async () => {
  const banner = {textContent:'Unable to read aloud'};
  const {Playback} = vm.runInNewContext(source('read-aloud')+';VoiceRead',{
    VoicePage:{}, document:{querySelectorAll:()=>[banner]}, AbortController, performance
  });
  const player = new Playback({key:1});
  player.previousErrors = new Set();
  player.sample = () => ({stop:null});
  const result = await player.waitForEnd(new AbortController().signal,assert.fail,()=>false);
  assert.equal(result,undefined);
});
