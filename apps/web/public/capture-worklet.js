// The audio thread's half of browser capture (src/lib/capture/browser.ts): each render quantum of
// the input's first channel is posted to the page, which resamples it to 16 kHz and frames it for
// the capture socket. Nothing is kept here.
class CaptureTap extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel?.length) this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor("capture-tap", CaptureTap);
