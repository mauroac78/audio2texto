import { describe, expect, it } from "vitest";
import { resolveMediaKind } from "../mediaKind";

describe("resolveMediaKind", () => {
  it("trusts the server-probed media_type", () => {
    expect(resolveMediaKind("video", "clip.wav")).toBe("video");
    expect(resolveMediaKind("audio", "clip.mp4")).toBe("audio");
  });

  it("falls back to the file extension while the job is not probed yet", () => {
    expect(resolveMediaKind(null, "Entrevista.MP4")).toBe("video");
    expect(resolveMediaKind(undefined, "reunion.mkv")).toBe("video");
    expect(resolveMediaKind(null, "podcast.mp3")).toBe("audio");
    expect(resolveMediaKind(null, "sin_extension")).toBe("audio");
  });
});
