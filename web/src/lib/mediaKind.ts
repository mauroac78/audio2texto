export type MediaKind = "audio" | "video";

const VIDEO_EXTENSIONS = new Set([
  "mp4", "m4v", "mov", "mkv", "webm", "avi", "wmv", "flv", "mpg", "mpeg", "3gp", "ts", "mts",
]);

/** The server's probed media_type wins; before probing, guess from the file extension. */
export function resolveMediaKind(mediaType: string | null | undefined, filename: string): MediaKind {
  if (mediaType === "video" || mediaType === "audio") return mediaType;
  const dot = filename.lastIndexOf(".");
  const ext = dot >= 0 ? filename.slice(dot + 1).toLowerCase() : "";
  return VIDEO_EXTENSIONS.has(ext) ? "video" : "audio";
}
