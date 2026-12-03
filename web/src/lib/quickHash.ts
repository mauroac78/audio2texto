import { Sha256, readBlobBytes } from "./sha256";

const QUICK_HASH_VERSION = "v1";
const QUICK_HASH_TAG = new TextEncoder().encode("a2t-qh-v1");
const SAMPLE_SIZE = 1_048_576; // 1 MiB
const SAMPLE_COUNT = 5;

export async function computeQuickHashV1(blob: Blob): Promise<string> {
  const totalSize = blob.size;
  const hasher = new Sha256();
  hasher.update(QUICK_HASH_TAG);

  const sizeBuf = new ArrayBuffer(8);
  new DataView(sizeBuf).setBigUint64(0, BigInt(totalSize), false);
  hasher.update(new Uint8Array(sizeBuf));

  if (totalSize <= SAMPLE_COUNT * SAMPLE_SIZE) {
    const chunkSize = 1_048_576;
    for (let offset = 0; offset < totalSize; offset += chunkSize) {
      const bytes = await readBlobBytes(blob.slice(offset, Math.min(totalSize, offset + chunkSize)));
      hasher.update(bytes);
    }
  } else {
    const span = totalSize - SAMPLE_SIZE;
    for (let i = 0; i < SAMPLE_COUNT; i += 1) {
      const offset = Math.floor((i * span) / (SAMPLE_COUNT - 1));
      const bytes = await readBlobBytes(blob.slice(offset, offset + SAMPLE_SIZE));
      hasher.update(bytes);
    }
  }

  return `${QUICK_HASH_VERSION}:${hasher.digestHex()}`;
}
