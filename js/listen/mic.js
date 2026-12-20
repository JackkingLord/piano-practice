// Opens the microphone with the phone-call processing turned off (it would
// squash a piano) and delivers samples in blocks of 1024.

export async function startMic(ctx) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  const source = ctx.createMediaStreamSource(stream);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  mute.connect(ctx.destination);
  const listeners = [];
  const send = (x) => {
    for (const cb of listeners) cb(x);
  };
  let node;
  try {
    await ctx.audioWorklet.addModule(new URL("./capture-worklet.js", import.meta.url));
    node = new AudioWorkletNode(ctx, "capture", { numberOfInputs: 1, numberOfOutputs: 1 });
    node.port.onmessage = (e) => send(e.data);
  } catch {
    node = ctx.createScriptProcessor(1024, 1, 1);
    node.onaudioprocess = (e) => send(e.inputBuffer.getChannelData(0).slice());
  }
  source.connect(node);
  node.connect(mute);
  const track = stream.getAudioTracks()[0];
  return {
    track,
    onSamples(cb) {
      listeners.push(cb);
    },
    stop() {
      for (const t of stream.getTracks()) t.stop();
      try {
        source.disconnect();
        node.disconnect();
        mute.disconnect();
      } catch {
        // already disconnected
      }
    },
  };
}
