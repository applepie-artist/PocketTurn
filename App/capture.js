(() => {
  if (location.origin !== 'https://chatgpt.com' || window.svCapture) return;
  const devices = navigator.mediaDevices;
  if (!devices?.getUserMedia) return;
  const original = devices.getUserMedia;
  let held, enabled = false, generation = 0;
  const report = name => window.webkit.messageHandlers.capture.postMessage(name);
  let context, source, processor, output, recordingStream;
  let interruption = 0, blocks = [], pending = false, feeding = false, bufferedRequested = false;
  let scanningFrom = 0, scanningUntil = Infinity, bufferLimit = 5;
  let samplePhase = 0, sampleSum = 0, sampleCount = 0;
  // Delay only the stream sent to dictation. The detector gets live audio.
  let serial = 0, queue = [], passThrough = 0;
  function resetGate() {
    queue = [];
    passThrough = 0;
  }
  function voiced(id) {
    const block = queue.find(item => item.id === id);
    if (!block) return;
    for (const item of queue) {
      if (Math.abs(item.id - id) <= block.margin) item.keep = true;
    }
    passThrough = id + block.margin;
  }
  function arm(id, followUp = false) {
    resetGate();
    interruption = id;
    const now = id && followUp ? performance.now() : 0;
    // Exclude the cue itself, while leaving most of the 1.2 s window open.
    scanningFrom = now ? now + 65 : 0;
    scanningUntil = now ? now + 1200 : Infinity;
    bufferLimit = followUp ? 35 : 5;
    blocks = [];
    pending = feeding = bufferedRequested = false;
    samplePhase = sampleSum = sampleCount = 0;
    if (id && context && ['interrupted', 'suspended'].includes(context.state)) {
      context.resume().then(() => report('meter-resumed'), () => report('meter-failed'));
    }
  }
  function acceptInterruption(id) {
    if (id !== interruption || !interruption || !blocks.length) return false;
    interruption = 0;
    pending = true;
    return true;
  }
  function monitor(data, dt) {
    // Retain the original samples for the next web dictation. Send only a
    // 16 kHz PCM copy through the native speech detector.
    if (interruption) {
      blocks.push(data.slice());
      if (blocks.length > Math.ceil(0.8 / dt)) blocks.shift();
    }
    let bytes = '';
    for (const sample of data) {
      samplePhase += 16000;
      sampleSum += sample;
      sampleCount++;
      if (samplePhase < context.sampleRate) continue;
      const pcm = Math.round(Math.max(-1, Math.min(1, sampleSum / sampleCount)) * 32767);
      // Narrowband Bluetooth can provide fewer samples than Silero needs.
      while (samplePhase >= context.sampleRate) {
        samplePhase -= context.sampleRate;
        bytes += String.fromCharCode(pcm & 255, (pcm >> 8) & 255);
      }
      sampleSum = sampleCount = 0;
    }
    if (bytes) report([interruption ? 'vad' : 'listen', interruption || serial, btoa(bytes)]);
  }
  // WebKit can interrupt a newly created dictation processor while locked.
  // The recorder keeps running, but the page waits for its first audio block.
  const audio = window.AudioContext?.prototype;
  if (audio) {
    const createSource = audio.createMediaStreamSource;
    audio.createMediaStreamSource = function(stream) {
      const node = createSource.apply(this, arguments);
      if (enabled && document.hidden && this !== context) {
        const turn = generation;
        setTimeout(() => {
          if (!enabled || generation !== turn || !document.hidden || !stream.active) return;
          if (this.state !== 'interrupted' && this.state !== 'suspended') return;
          this.resume().then(() => report('processor-resumed'), () => report('processor-failed'));
        }, 300);
      }
      return node;
    };
  }
  function stopMeter() {
    if (processor) {
      processor.onaudioprocess = null;
      processor.disconnect();
      processor = null;
    }
    source?.disconnect();
    source = null;
    context?.close().catch(()=>{});
    context = null;
  }
  function startMeter(stream, reconnect = false) {
    if (reconnect) {
      processor.onaudioprocess = null;
      processor.disconnect();
      source.disconnect();
    } else {
      stopMeter();
      context = new AudioContext();
      output = context.createMediaStreamDestination();
    }
    resetGate();
    source = context.createMediaStreamSource(stream);
    // A locked page can poll only once per second. Count actual audio blocks
    // instead. Output goes only to the next dictation stream, never a speaker.
    // Keep the analysis window near 85 ms even on low-rate Bluetooth routes.
    const size = context.sampleRate <= 12000 ? 1024 : context.sampleRate <= 24000 ? 2048 : 4096;
    processor = context.createScriptProcessor(size, 1, 1);
    source.connect(processor);
    processor.onaudioprocess = ({inputBuffer, outputBuffer}) => {
      if (!stream.active || stream.getAudioTracks()[0].muted) return;
      let data = inputBuffer.getChannelData(0);
      const dt = inputBuffer.duration;
      if (interruption) {
        const now = performance.now();
        if (now >= scanningFrom && now <= scanningUntil) monitor(data, dt);
        return;
      }
      if (pending) {
        if (!feeding && blocks.length * dt >= bufferLimit) {arm(0); return}
        blocks.push(data.slice());
        if (!feeding) return;
        // Replay the onset in order, then continue at a fixed delay. Meter
        // the same delayed samples so the final word is never cut off.
        data = blocks.shift();
        outputBuffer.getChannelData(0).set(data);
      } else {
        // Keep about 200 ms around speech, including soft consonants.
        const margin = Math.ceil(0.18 / dt);
        serial++;
        queue.push({id: serial, margin, keep: serial <= passThrough, samples: data.slice()});
        if (queue.length > margin + 1) {
          const next = queue.shift();
          if (next.keep) outputBuffer.getChannelData(0).set(next.samples);
        }
      }
      monitor(data, dt);
    };
    processor.connect(output);
    context.resume().catch(()=>report('audio-suspended'));
  }
  // A hidden document can stop delivering animation frames. Race each frame
  // against a timer only during background dictation. Respect cancellation.
  const frame = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const frames = new Map();

  function request(callback) {
    if (!enabled || !document.hidden) return frame(callback);
    const once = time => {
      if (!frames.has(id)) return;
      clearTimeout(frames.get(id));
      frames.delete(id);
      cancel(id);
      callback(time);
    };
    const id = frame(once);
    frames.set(id,setTimeout(()=>once(performance.now()),100));
    return id;
  }
  function cancelRequest(id) {
    clearTimeout(frames.get(id));
    frames.delete(id);
    cancel(id);
  }
  function release() {
    arm(0);
    recordingStream?.getTracks().forEach(t=>t.stop());
    recordingStream = null;
    stopMeter();
    output = null;
    generation++;
    enabled = false;
    held?.getTracks().forEach(t=>t.stop());
    held = null;
  }
  function getMedia(constraints) {
    if(!enabled || !constraints?.audio || constraints.video) return original.apply(this,arguments);

    const track = held?.getAudioTracks()[0];
    if(track?.readyState==='live' && !track.muted) {
      report('reuse');
      bufferedRequested = pending;
      resetGate();
      recordingStream = output.stream.clone();
      return Promise.resolve(recordingStream);
    }
    report(track?.muted ? 'muted' : 'request');
    const id = generation;
    const audio = constraints.audio === true ? {} : constraints.audio;
    const promise = original.call(this, {
      ...constraints,
      audio: {echoCancellation: {ideal:true}, ...audio}
    });
    return promise.then(stream=>{
      if (id !== generation) {
        stream.getTracks().forEach(t => t.stop());
        throw new DOMException('Voice session ended', 'AbortError');
      }
      held?.getTracks().forEach(t=>t.stop());
      arm(0);
      held=stream;
      const audio=held.getAudioTracks()[0];
      audio.onmute=()=>report('muted');
      audio.onunmute=()=>report('unmuted');
      audio.onended=()=>report('ended');
      report(`held echo=${audio.getSettings?.().echoCancellation ?? 'unknown'}`);
      startMeter(held);
      recordingStream = output.stream.clone();
      return recordingStream;
    }).catch(error => {
      report('failed');
      throw error;
    });
  }
  // Observe whether the site's recorder actually starts, independently of rendering.
  if(window.MediaRecorder) {
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function(...args) {
      const result = start.apply(this,args);
      if(enabled && this.stream.getAudioTracks().length) {
        // ChatGPT can pass the supplied stream through its own AudioContext,
        // so the MediaRecorder track ID need not match the delivered track.
        const buffered = pending && bufferedRequested;
        if (buffered) {
          feeding = true;
          bufferedRequested = false;
        }
        report('recorder-start');
        this.addEventListener('stop',()=>{if (buffered && feeding) arm(0); report('recorder-stop')},{once:true});
      }
      return result;
    };
  }
  // Install before page code caches a reference; pass through outside voice mode.
  window.requestAnimationFrame = request;
  window.cancelAnimationFrame = cancelRequest;
  devices.getUserMedia = getMedia;
  window.svCapture = {
    begin() {
      enabled = true;

      return devices.getUserMedia === getMedia;
    },
    recover() {
      if (!enabled || !held?.active) return;
      if (context && ['interrupted','suspended'].includes(context.state)) {
        context.resume().then(()=>report('meter-resumed'),()=>report('audio-suspended'));
      } else if (!feeding && !pending && !held.getAudioTracks()[0].muted) {
        try {startMeter(held, recordingStream?.active && !!processor); report('meter-restarted')} catch {report('meter-failed')}
      }
    },
    voiced, arm, acceptInterruption, release
  };
  window.addEventListener('pagehide',release);
})();
