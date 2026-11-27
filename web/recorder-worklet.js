// AudioWorklet processor: forwards mono microphone samples to app.js
// in chunks. Runs on the audio rendering thread; no processing or storage
// happens here beyond copying channel 0.
class RecorderProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      // Copy before posting — the underlying buffer gets reused.
      this.port.postMessage(Float32Array.from(input[0]));
    }
    return true;
  }
}

registerProcessor("nemuno-recorder", RecorderProcessor);
