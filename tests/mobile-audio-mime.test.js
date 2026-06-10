import assert from "node:assert/strict";
import test from "node:test";

import { inferAudioMimeType } from "../apps/mobile/src/utils/audio-mime.js";

test("inferAudioMimeType maps m4a recordings to audio/mp4", () => {
  assert.equal(inferAudioMimeType("file:///tmp/voice-note.m4a"), "audio/mp4");
});

test("inferAudioMimeType keeps common audio extensions aligned", () => {
  assert.equal(inferAudioMimeType("voice.wav"), "audio/wav");
  assert.equal(inferAudioMimeType("voice.mp3"), "audio/mpeg");
  assert.equal(inferAudioMimeType("voice.webm"), "audio/webm");
});
