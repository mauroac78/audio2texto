const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export class Sha256 {
  private readonly state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private readonly block = new Uint8Array(64);
  private readonly w = new Uint32Array(64);
  private blockLen = 0;
  private totalBytes = 0;

  update(data: Uint8Array): this {
    let offset = 0;
    this.totalBytes += data.length;

    if (this.blockLen > 0) {
      const take = Math.min(64 - this.blockLen, data.length);
      this.block.set(data.subarray(0, take), this.blockLen);
      this.blockLen += take;
      offset += take;
      if (this.blockLen === 64) {
        this.compress(this.block, 0);
        this.blockLen = 0;
      }
    }

    while (offset + 64 <= data.length) {
      this.compress(data, offset);
      offset += 64;
    }

    if (offset < data.length) {
      const rem = data.subarray(offset);
      this.block.set(rem, 0);
      this.blockLen = rem.length;
    }
    return this;
  }

  private compress(buf: Uint8Array, off: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i += 1) {
      const idx = off + i * 4;
      w[i] =
        ((buf[idx] << 24) |
          (buf[idx + 1] << 16) |
          (buf[idx + 2] << 8) |
          buf[idx + 3]) >>>
        0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.state[0];
    let b = this.state[1];
    let c = this.state[2];
    let d = this.state[3];
    let e = this.state[4];
    let f = this.state[5];
    let g = this.state[6];
    let h = this.state[7];

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.state[0] = (this.state[0] + a) >>> 0;
    this.state[1] = (this.state[1] + b) >>> 0;
    this.state[2] = (this.state[2] + c) >>> 0;
    this.state[3] = (this.state[3] + d) >>> 0;
    this.state[4] = (this.state[4] + e) >>> 0;
    this.state[5] = (this.state[5] + f) >>> 0;
    this.state[6] = (this.state[6] + g) >>> 0;
    this.state[7] = (this.state[7] + h) >>> 0;
  }

  digestHex(): string {
    const bitLen = BigInt(this.totalBytes) * 8n;
    const padLen = ((56 - ((this.blockLen + 1) % 64)) + 64) % 64;
    const tail = new Uint8Array(1 + padLen + 8);
    tail[0] = 0x80;
    const dv = new DataView(tail.buffer);
    dv.setBigUint64(1 + padLen, bitLen, false);
    this.update(tail);

    let out = "";
    for (let i = 0; i < 8; i += 1) {
      out += this.state[i].toString(16).padStart(8, "0");
    }
    return out;
  }
}

export async function readBlobBytes(slice: Blob): Promise<Uint8Array> {
  if (typeof slice.arrayBuffer === "function") {
    return new Uint8Array(await slice.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error || new Error("Failed reading blob slice"));
    reader.readAsArrayBuffer(slice);
  });
}

export async function computeFullSha256(
  blob: Blob,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
  chunkSize = 2 * 1024 * 1024
): Promise<string> {
  const hasher = new Sha256();
  const total = blob.size;
  if (total === 0) {
    onProgress?.(100);
    return hasher.digestHex();
  }
  let offset = 0;
  while (offset < total) {
    if (signal?.aborted) {
      throw new Error("Hash computation cancelled");
    }
    const next = Math.min(total, offset + chunkSize);
    const chunk = await readBlobBytes(blob.slice(offset, next));
    hasher.update(chunk);
    offset = next;
    onProgress?.(Math.round((offset / total) * 100));
  }
  return hasher.digestHex();
}

export async function computeFileSha256WithWorker(
  file: Blob,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal
): Promise<string> {
  if (typeof Worker === "undefined") {
    return computeFullSha256(file, onProgress, signal);
  }
  return new Promise<string>((resolve, reject) => {
    const worker = new Worker(new URL("./sha256.worker.ts", import.meta.url), { type: "module" });
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      worker.terminate();
    };
    const onAbort = () => {
      worker.postMessage({ type: "cancel" });
      cleanup();
      reject(new Error("Hash computation cancelled"));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { type: string; pct?: number; sha256?: string; message?: string };
      if (msg.type === "progress" && typeof msg.pct === "number") {
        onProgress?.(msg.pct);
      } else if (msg.type === "done" && msg.sha256) {
        cleanup();
        resolve(msg.sha256);
      } else if (msg.type === "error") {
        cleanup();
        reject(new Error(msg.message || "Worker hash failed"));
      }
    };
    worker.onerror = (err) => {
      cleanup();
      reject(new Error(err.message || "Worker crashed"));
    };
    worker.postMessage({ type: "start", file });
  });
}
