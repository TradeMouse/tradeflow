export function inferAudioMimeType(uri) {
  const normalized = String(uri || "").toLowerCase();
  if (normalized.endsWith(".m4a")) {
    return "audio/mp4";
  }
  if (normalized.endsWith(".3gp")) {
    return "audio/3gpp";
  }
  if (normalized.endsWith(".amr")) {
    return "audio/amr";
  }
  if (normalized.endsWith(".caf")) {
    return "audio/x-caf";
  }
  if (normalized.endsWith(".wav")) {
    return "audio/wav";
  }
  if (normalized.endsWith(".aac")) {
    return "audio/aac";
  }
  if (normalized.endsWith(".mp3")) {
    return "audio/mpeg";
  }
  if (normalized.endsWith(".ogg")) {
    return "audio/ogg";
  }
  if (normalized.endsWith(".webm")) {
    return "audio/webm";
  }
  return "audio/mp4";
}
