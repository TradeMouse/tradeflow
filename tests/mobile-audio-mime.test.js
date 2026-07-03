import assert from "node:assert/strict";
import test from "node:test";

import { inferAudioMimeType } from "../apps/mobile/src/utils/audio-mime.js";

test("inferAudioMimeType maps m4a recordings to audio/mp4", () => {
  assert.equal(inferAudioMimeType("file:///tmp/voice-note.m4a"), "audio/mp4");
});

test("inferAudioMimeType keeps common audio extensions aligned", () => {
  assert.equal(inferAudioMimeType("VOICE.3GP"), "audio/3gpp");
  assert.equal(inferAudioMimeType("voice.amr"), "audio/amr");
  assert.equal(inferAudioMimeType("voice.caf"), "audio/x-caf");
  assert.equal(inferAudioMimeType("voice.wav"), "audio/wav");
  assert.equal(inferAudioMimeType("voice.aac"), "audio/aac");
  assert.equal(inferAudioMimeType("voice.mp3"), "audio/mpeg");
  assert.equal(inferAudioMimeType("voice.ogg"), "audio/ogg");
  assert.equal(inferAudioMimeType("voice.webm"), "audio/webm");
  assert.equal(inferAudioMimeType("voice-without-extension"), "audio/mp4");
  assert.equal(inferAudioMimeType(null), "audio/mp4");
});
