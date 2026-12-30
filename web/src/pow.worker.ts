import { solvePowChunk } from './pow';

self.onmessage = (ev: MessageEvent<{ challenge: string; bits: number }>) => {
  const { challenge, bits } = ev.data;
  const started = performance.now();
  let nonce = 0;
  const chunk = 4000;

  try {
    while (true) {
      const found = solvePowChunk(challenge, bits, nonce, chunk);
      nonce += chunk;
      if (found !== null) {
        self.postMessage({ type: 'done', nonce: found });
        return;
      }
      const elapsedSec = Math.max(0.001, (performance.now() - started) / 1000);
      self.postMessage({
        type: 'progress',
        hashes: nonce,
        rate: Math.round(nonce / elapsedSec),
      });
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : 'PoW failed',
    });
  }
};
