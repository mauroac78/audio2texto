import { computeFullSha256 } from "./sha256";

let controller: AbortController | null = null;

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as { type: string; file?: Blob };
  if (msg.type === "cancel") {
    controller?.abort();
    return;
  }
  if (msg.type === "start" && msg.file) {
    controller = new AbortController();
    try {
      const sha256 = await computeFullSha256(
        msg.file,
        (pct) => {
          self.postMessage({ type: "progress", pct });
        },
        controller.signal
      );
      self.postMessage({ type: "done", sha256 });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Hash error";
      self.postMessage({ type: "error", message });
    } finally {
      controller = null;
    }
  }
};
