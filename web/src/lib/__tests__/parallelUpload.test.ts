import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, Audio2TextClient } from "../../api/client";
import { BLOCK_BYTES, frameBlock, splitIntoBlocks, uploadInParallel } from "../parallelUpload";
import { getPendingUpload, uploadFileSmart } from "../uploader";

const SIZE = BLOCK_BYTES * 9 + 77;
const bytes = new Uint8Array(SIZE);
for (let i = 0; i < SIZE; i += 1) bytes[i] = (i * 31 + (i >> 8)) % 256;

/** jsdom's Blob has no arrayBuffer(), which every browser has. */
function makeFile(): File {
  const file = new File([bytes], "a.wav", { type: "audio/wav", lastModified: 1 });
  file.slice = ((start = 0, end = SIZE) => ({
    size: end - start,
    arrayBuffer: async () => bytes.slice(start, end).buffer,
  })) as unknown as File["slice"];
  return file;
}

/** The server side of the protocol, with the failures each test asks for. */
class FakeServer {
  stateId = "s1";
  got = new Map<number, Uint8Array>();
  sockets: FakeSocket[] = [];
  opened = 0;
  mostOpen = 0;
  hellos: string[] = [];
  /** Looks at each block before it is stored; returning false drops it without an answer. */
  onBlock: (socket: FakeSocket, offset: number) => boolean = () => true;
  refuse: (nth: number) => boolean = () => false;
  helloError: object | null = null;

  open = (url: string) => {
    const socket = new FakeSocket(this, url);
    this.opened += 1;
    const refused = this.refuse(this.opened);
    queueMicrotask(() => {
      if (refused) return socket.cut();
      this.sockets.push(socket);
      this.mostOpen = Math.max(this.mostOpen, this.sockets.length);
      socket.onopen?.({} as Event);
    });
    return socket as unknown as WebSocket;
  };
  missing(): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    let at = 0;
    for (const [start, data] of [...this.got].sort((a, b) => a[0] - b[0])) {
      if (start > at) out.push([at, start]);
      at = Math.max(at, start + data.length);
    }
    if (at < SIZE) out.push([at, SIZE]);
    return out;
  }
  restart(keep = false) {
    this.stateId += "+";
    if (!keep) this.got.clear();
    for (const s of [...this.sockets]) s.cut();
  }
  file() {
    const out = new Uint8Array(SIZE);
    for (const [start, data] of this.got) out.set(data, start);
    return out;
  }
}

class FakeSocket {
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(
    private server: FakeServer,
    readonly url: string
  ) {}
  send(data: string | ArrayBuffer) {
    if (this.closed) return;
    if (typeof data === "string") {
      this.server.hellos.push(data);
      this.answer(this.server.helloError ?? { state_id: this.server.stateId, missing: this.server.missing() });
      return;
    }
    const view = new DataView(data);
    const offset = view.getUint32(0) * 2 ** 32 + view.getUint32(4);
    if (!this.server.onBlock(this, offset) || this.closed) return;
    this.server.got.set(offset, new Uint8Array(data.slice(8)));
    this.answer({ ack: offset });
  }
  private answer(message: object) {
    setTimeout(() => this.onmessage?.({ data: JSON.stringify(message) }), 0);
  }
  close() {
    this.closed = true;
    this.server.sockets = this.server.sockets.filter((s) => s !== this);
  }
  cut() {
    this.close();
    this.onclose?.();
  }
}

const channelClient = () => new Audio2TextClient("a2t_secreta", "/api/v1", vi.fn() as unknown as typeof fetch);

const upload = (server: FakeServer, extra: Partial<Parameters<typeof uploadInParallel>[0]> = {}) =>
  uploadInParallel({
    client: channelClient(),
    file: makeFile(),
    uploadId: "up-1",
    channels: 4,
    retryDelaysMs: [0, 0, 0],
    openSocket: server.open,
    ...extra,
  });

const same = (server: FakeServer) => Buffer.compare(Buffer.from(server.file()), Buffer.from(bytes)) === 0;

describe("parallel upload", () => {
  it("splits what is missing and frames a block with its offset, also past 4 GB", () => {
    expect(splitIntoBlocks([[0, 5], [8, 10]], 2)).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
      { start: 4, end: 5 },
      { start: 8, end: 10 },
    ]);
    const offset = 5 * 2 ** 30 - 1;
    const view = new DataView(frameBlock(offset, new Uint8Array([7, 9]).buffer));
    expect(Number(view.getBigUint64(0))).toBe(offset);
    expect([view.getUint8(8), view.getUint8(9), view.byteLength]).toEqual([7, 9, 10]);
  });

  it("sends the whole file over several channels, with the key out of the address", async () => {
    const server = new FakeServer();
    const urls: string[] = [];
    const progress: number[] = [];
    const result = await upload(server, {
      onProgress: (p) => progress.push(p),
      openSocket: (url) => {
        urls.push(url);
        return server.open(url);
      },
    });
    expect(result).toBe("done");
    expect(same(server)).toBe(true);
    expect(server.mostOpen).toBe(4);
    expect(server.sockets).toHaveLength(0);
    expect(progress[progress.length - 1]).toBe(100);
    expect([...progress].sort((a, b) => a - b)).toEqual(progress);
    expect(urls[0]).toMatch(/^ws:\/\/.*\/api\/v1\/uploads\/up-1\/blocks$/);
    expect(server.hellos[0]).toBe('{"api_key":"a2t_secreta"}');
  });

  it("sends only what the server is missing", async () => {
    const server = new FakeServer();
    server.got.set(0, bytes.slice(0, BLOCK_BYTES * 8));
    const seen: number[] = [];
    server.onBlock = (_s, offset) => seen.push(offset) > 0;
    await upload(server);
    expect(seen.sort((a, b) => a - b)).toEqual([BLOCK_BYTES * 8, BLOCK_BYTES * 9]);
    expect(same(server)).toBe(true);
  });

  it("goes on when a channel is cut with blocks on their way", async () => {
    const server = new FakeServer();
    let cuts = 0;
    server.onBlock = (socket) => {
      if (cuts < 3) {
        cuts += 1;
        socket.cut();
        return false;
      }
      return true;
    };
    expect(await upload(server)).toBe("done");
    expect(same(server)).toBe(true);
  });

  it("starts over what was lost when the server restarts", async () => {
    const server = new FakeServer();
    let blocks = 0;
    server.onBlock = () => {
      blocks += 1;
      if (blocks === 6) {
        server.restart();
        return false;
      }
      return true;
    };
    const messages: string[] = [];
    expect(await upload(server, { onMessage: (m) => messages.push(m) })).toBe("done");
    expect(same(server)).toBe(true);
    expect(messages).toEqual(["Se cortó la conexión. Reintentando…", "Subiendo bloques al servidor…"]);
  });

  it("gives up at once on a network that does not allow the channels", async () => {
    const server = new FakeServer();
    server.refuse = () => true;
    expect(await upload(server)).toBe("unavailable");
    expect(server.opened).toBe(4);
  });

  it("uses the channels that do connect", async () => {
    const server = new FakeServer();
    server.refuse = (nth) => nth > 2;
    expect(await upload(server)).toBe("done");
    expect(same(server)).toBe(true);
  });

  it("stops at once on an error that trying again cannot fix", async () => {
    const server = new FakeServer();
    server.helloError = { error: { code: "UPLOAD_EXPIRED", message: "expired" }, status: 409 };
    await expect(upload(server)).rejects.toMatchObject({ code: "UPLOAD_EXPIRED", status: 409 });
    await expect(upload(server)).rejects.toBeInstanceOf(ApiClientError);
    expect(server.sockets).toHaveLength(0);
  });

  it("pauses at once and closes every channel", async () => {
    const server = new FakeServer();
    const ctrl = new AbortController();
    let blocks = 0;
    server.onBlock = () => {
      blocks += 1;
      if (blocks === 3) ctrl.abort();
      return true;
    };
    await expect(upload(server, { signal: ctrl.signal })).rejects.toThrow(/paused/i);
    expect(server.sockets).toHaveLength(0);
    const sent = blocks;
    await new Promise((r) => setTimeout(r, 20));
    expect(blocks).toBe(sent);
    server.onBlock = () => true;
    expect(await upload(server)).toBe("done"); // resumes
    expect(same(server)).toBe(true);
  });

  it("gives a silent channel's blocks to another one", async () => {
    vi.useFakeTimers();
    try {
      const server = new FakeServer();
      let mute: FakeSocket | null = null;
      server.onBlock = (socket) => {
        mute ??= socket;
        return socket !== mute;
      };
      const result = upload(server);
      await vi.advanceTimersByTimeAsync(46_000);
      expect(await result).toBe("done");
      expect(same(server)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("smart uploader with parallel channels", () => {
  beforeEach(() => localStorage.clear());

  const setup = (received: number) => {
    const sent: number[] = [];
    const client = {
      startUpload: vi.fn().mockResolvedValue({ upload_id: "up-1", chunk_size: BLOCK_BYTES * 4, max_chunk_size: 0, expires_at: "" }),
      getUploadStatus: vi.fn().mockResolvedValue({ status: "uploading", received_bytes: received, chunk_size: BLOCK_BYTES * 4 }),
      patchUploadChunk: vi.fn(async (_id: string, offset: number, chunk: Blob) => {
        sent.push(offset);
        return { received_bytes: offset + chunk.size, next_offset: offset + chunk.size };
      }),
      completeUpload: vi.fn().mockResolvedValue({ id: "job-1" }),
      createDirectJob: vi.fn(),
      uploadChannel: () => ({ url: "ws://x/blocks", hello: "{}" }),
    };
    return { client, sent };
  };
  const run = (client: object) =>
    uploadFileSmart({ client: client as Audio2TextClient, file: makeFile(), options: { model_size: "tiny" }, channels: 4 });

  it("completes the upload without ordinary chunks", async () => {
    const server = new FakeServer();
    vi.stubGlobal("WebSocket", function (url: string) {
      return server.open(url);
    });
    const { client, sent } = setup(0);
    try {
      expect((await run(client)).id).toBe("job-1");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(client.createDirectJob).not.toHaveBeenCalled(); // 2 MB already goes in blocks
    expect(sent).toEqual([]);
    expect(same(server)).toBe(true);
    expect(getPendingUpload()).toBeNull();
  });

  it("falls back to one chunk after another, from what the server has", async () => {
    vi.stubGlobal("WebSocket", function () {
      throw new Error("blocked");
    });
    const { client, sent } = setup(BLOCK_BYTES * 2);
    try {
      expect((await run(client)).id).toBe("job-1");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(sent).toEqual([BLOCK_BYTES * 2, BLOCK_BYTES * 6]);
  });
});
