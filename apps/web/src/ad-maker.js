const VIDEO_WIDTH = 1080;
const VIDEO_HEIGHT = 1920;
const FPS = 30;
const DURATION_SECONDS = 10;
const OUTPUT_BASENAME = "tradeflow-ad";

const brand = {
  primary: "#0f766e",
  accent: "#e09b3f",
  dark: "#152019",
  light: "#f6f8f7"
};

const canvas = document.querySelector("#adCanvas");
const context = canvas.getContext("2d");
const appNameInput = document.querySelector("#appNameInput");
const renderButton = document.querySelector("#renderButton");
const statusText = document.querySelector("#statusText");
const downloadLink = document.querySelector("#downloadLink");

let previousBlobUrl = "";

renderButton.addEventListener("click", async () => {
  const appName = (appNameInput.value || "").trim() || "tradeflow";
  renderButton.disabled = true;
  downloadLink.classList.add("hidden");
  statusText.textContent = "Rendering timeline...";

  try {
    const result = await renderAndSaveVideo(appName);
    statusText.textContent = `Saved ${result.filename} (${formatBytes(result.bytes)})`;
    downloadLink.href = result.blobUrl;
    downloadLink.download = result.filename;
    downloadLink.textContent = `Download ${result.filename}`;
    downloadLink.classList.remove("hidden");
  } catch (error) {
    statusText.textContent = `Render failed: ${error.message}`;
  } finally {
    renderButton.disabled = false;
  }
});

drawFrame(0, appNameInput.value.trim() || "tradeflow");

async function renderAndSaveVideo(appName) {
  const mimeType = selectMimeType();
  if (!mimeType) {
    throw new Error(
      "This browser does not support any of the required video codecs (H.264/MP4 or VP8/VP9/WebM)."
    );
  }
  const extension = mimeType.includes("mp4") ? "mp4" : "webm";
  const filename = `${OUTPUT_BASENAME}.${extension}`;

  const canvasStream = canvas.captureStream(FPS);
  const audioContext = new AudioContext();
  const audioDestination = audioContext.createMediaStreamDestination();
  schedulePercussionTrack(audioContext, audioDestination, DURATION_SECONDS);

  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...audioDestination.stream.getAudioTracks()
  ]);

  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: 8_500_000,
    audioBitsPerSecond: 128_000
  });

  const chunks = [];
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data);
    }
  };

  const recordingDone = new Promise((resolve) => {
    recorder.onstop = resolve;
  });

  await audioContext.resume();
  recorder.start(100);
  const startTime = performance.now();
  await drawForDuration(startTime, appName);

  if (recorder.state !== "inactive") {
    recorder.stop();
  }
  await recordingDone;
  combinedStream.getTracks().forEach((track) => track.stop());
  await audioContext.close();

  const outputBlob = new Blob(chunks, { type: mimeType });
  statusText.textContent = "Saving file to output/...";

  const response = await fetch(`/save-video?filename=${encodeURIComponent(OUTPUT_BASENAME)}`, {
    method: "POST",
    headers: { "Content-Type": mimeType },
    body: outputBlob
  });

  if (!response.ok) {
    throw new Error(`Server save failed with status ${response.status}`);
  }

  await response.json();

  if (previousBlobUrl) {
    URL.revokeObjectURL(previousBlobUrl);
  }
  const blobUrl = URL.createObjectURL(outputBlob);
  previousBlobUrl = blobUrl;

  return {
    filename,
    bytes: outputBlob.size,
    blobUrl
  };
}

function selectMimeType() {
  const candidates = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm"
  ];

  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return "";
}

function drawForDuration(startTime, appName) {
  return new Promise((resolve) => {
    function frame(now) {
      const elapsedSeconds = Math.min((now - startTime) / 1000, DURATION_SECONDS);
      drawFrame(elapsedSeconds, appName);

      if (elapsedSeconds >= DURATION_SECONDS) {
        resolve();
        return;
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
}

function drawFrame(seconds, appName) {
  context.clearRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);
  drawBackgroundBase(seconds);

  if (seconds < 2) {
    drawSceneBusy(seconds);
  } else if (seconds < 4) {
    drawSceneVoiceCommand(seconds - 2, appName);
  } else if (seconds < 7) {
    drawSceneRapidSequence(seconds - 4);
  } else if (seconds < 9) {
    drawSceneCloseJob(seconds - 7);
  } else {
    drawSceneEndCard(seconds - 9, appName);
  }

  drawTransitionFlash(seconds);
}

function drawBackgroundBase(seconds) {
  const topGradient = context.createLinearGradient(0, 0, 0, VIDEO_HEIGHT);
  topGradient.addColorStop(0, "#273e37");
  topGradient.addColorStop(0.5, "#1b2f2a");
  topGradient.addColorStop(1, "#101816");
  context.fillStyle = topGradient;
  context.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);

  const lightX = 760 + Math.sin(seconds * 0.9) * 90;
  const lightY = 340 + Math.cos(seconds * 0.7) * 45;
  const glow = context.createRadialGradient(lightX, lightY, 120, lightX, lightY, 860);
  glow.addColorStop(0, "rgba(255, 244, 214, 0.25)");
  glow.addColorStop(1, "rgba(255, 244, 214, 0)");
  context.fillStyle = glow;
  context.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);
}

function drawSceneBusy(seconds) {
  const wobble = Math.sin(seconds * 5.2) * 8;
  context.save();
  context.translate(wobble, 0);

  drawJobsiteBackdrop();
  drawTechnicianPose({
    x: 560,
    y: 980,
    armTilt: 0.25,
    holdingPhone: true,
    holdingTool: true
  });

  drawLowerCaption("No time to type?", 1450, true);
  context.restore();
}

function drawSceneVoiceCommand(seconds, appName) {
  drawJobsiteBackdrop();
  drawTechnicianPose({
    x: 490,
    y: 980,
    armTilt: -0.18,
    holdingPhone: true,
    holdingTool: false
  });

  const cardY = 930 + easeOutCubic(1 - Math.min(seconds / 0.7, 1)) * 140;
  drawPhoneOverlay(cardY, appName, seconds);
}

function drawSceneRapidSequence(seconds) {
  const phase = Math.floor(seconds * 3);
  const subTime = seconds * 3 - phase;
  drawUiPanelShell();

  if (phase === 0) {
    drawUiCard("Voice log materials", "Copper fittings, valve, labor 2.0h", subTime, "#14b8a6");
  } else if (phase === 1) {
    drawUiCard("Set follow-up reminder", "Tomorrow 8:00 AM - check pressure", subTime, "#f59e0b");
  } else {
    drawUiCard("Send customer ETA", "On my way. Arrival in 25 minutes.", subTime, "#0ea5e9");
  }

  drawLowerCaption("Estimate. Log. Follow up. Hands-free.", 1460, true);
}

function drawSceneCloseJob(seconds) {
  drawJobsiteBackdrop();

  const customerX = 780 + Math.sin(seconds * 5) * 5;
  drawCustomerPose(customerX, 980);
  drawTechnicianPose({
    x: 380,
    y: 1030,
    armTilt: 0.2,
    holdingPhone: true,
    holdingTool: false
  });

  drawNotificationBubble(500 + easeOutCubic(Math.min(seconds / 0.8, 1)) * 150, 520, "Customer confirmed");
  drawLowerCaption("Close jobs faster.", 1460, true);
}

function drawSceneEndCard(seconds, appName) {
  const fade = Math.min(seconds / 0.35, 1);
  context.globalAlpha = fade;

  context.fillStyle = brand.light;
  context.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);

  const cardY = 560;
  roundRect(120, cardY, 840, 760, 30, "#ffffff");
  strokeRect(120, cardY, 840, 760, 2, "#d9e2dd");

  roundRect(175, cardY + 58, 160, 160, 24, brand.primary);
  context.fillStyle = "#ffffff";
  context.font = "700 52px Segoe UI";
  context.fillText("TF", 218, cardY + 158);

  context.fillStyle = brand.dark;
  context.font = "800 66px Segoe UI";
  context.fillText(appName, 370, cardY + 140, 540);
  context.font = "700 50px Segoe UI";
  context.fillText("Work by voice.", 175, cardY + 290);
  context.fillText(`Download ${appName}.`, 175, cardY + 360);

  drawStoreBadge(175, cardY + 460, "App Store");
  drawStoreBadge(520, cardY + 460, "Google Play");

  context.globalAlpha = 1;
}

function drawTransitionFlash(seconds) {
  const cuts = [2, 4, 7, 9];
  for (const cut of cuts) {
    const delta = Math.abs(seconds - cut);
    if (delta < 0.06) {
      context.fillStyle = `rgba(255,255,255,${(0.06 - delta) / 0.06 * 0.22})`;
      context.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);
    }
  }
}

function drawJobsiteBackdrop() {
  roundRect(40, 560, 1000, 1100, 24, "rgba(0,0,0,0.32)");
  roundRect(80, 620, 920, 980, 18, "rgba(219, 230, 225, 0.12)");

  context.fillStyle = "rgba(255, 190, 80, 0.2)";
  for (let i = 0; i < 7; i += 1) {
    roundRect(120 + i * 130, 750 + (i % 2) * 28, 88, 160, 12, "rgba(255, 190, 80, 0.2)");
  }
}

function drawTechnicianPose({ x, y, armTilt, holdingPhone, holdingTool }) {
  roundRect(x - 95, y - 260, 190, 240, 28, "#d89654");
  roundRect(x - 110, y - 10, 220, 390, 24, "#376f7f");
  roundRect(x - 180, y + 330, 120, 170, 18, "#2b3f48");
  roundRect(x + 60, y + 330, 120, 170, 18, "#2b3f48");
  roundRect(x - 206, y + 476, 140, 60, 15, "#1f2d34");
  roundRect(x + 66, y + 476, 140, 60, 15, "#1f2d34");

  context.save();
  context.translate(x - 165, y + 70);
  context.rotate(armTilt);
  roundRect(0, 0, 220, 52, 20, "#d89654");
  if (holdingPhone) {
    roundRect(186, -26, 88, 128, 18, "#0f172a");
    roundRect(198, -8, 64, 96, 12, "#94a3b8");
  }
  context.restore();

  if (holdingTool) {
    context.save();
    context.translate(x + 34, y + 58);
    context.rotate(-0.8);
    roundRect(0, 0, 180, 40, 18, "#c9d5d1");
    roundRect(144, 6, 70, 28, 14, "#e09b3f");
    context.restore();
  }
}

function drawCustomerPose(x, y) {
  roundRect(x - 85, y - 250, 170, 230, 28, "#f0b07c");
  roundRect(x - 120, y - 10, 240, 330, 26, "#9f6f43");
  roundRect(x - 120, y + 300, 110, 180, 16, "#6b7280");
  roundRect(x + 10, y + 300, 110, 180, 16, "#6b7280");
  roundRect(x - 140, y + 476, 130, 52, 16, "#1f2937");
  roundRect(x + 10, y + 476, 130, 52, 16, "#1f2937");
  context.fillStyle = "rgba(255,255,255,0.55)";
  context.beginPath();
  context.arc(x + 20, y - 164, 52, 0.2, 2.8);
  context.lineWidth = 10;
  context.strokeStyle = "rgba(53, 79, 55, 0.65)";
  context.stroke();
}

function drawPhoneOverlay(cardY, appName, seconds) {
  roundRect(220, cardY, 640, 420, 22, "rgba(255,255,255,0.95)");
  strokeRect(220, cardY, 640, 420, 2, "#d1dbd7");
  context.fillStyle = brand.dark;
  context.font = "700 46px Segoe UI";
  context.fillText(`Hey ${appName},`, 260, cardY + 95);
  context.fillText("create an estimate", 260, cardY + 150);
  context.fillText("for this repair.", 260, cardY + 205);

  const waveProgress = Math.min(seconds / 1.7, 1);
  const waveWidth = 520 * waveProgress;
  roundRect(260, cardY + 248, waveWidth, 22, 11, brand.primary);
  roundRect(260, cardY + 287, Math.min(seconds / 1.9, 1) * 470, 16, 8, "#7dd3fc");
  roundRect(260, cardY + 322, Math.min(seconds / 1.95, 1) * 390, 16, 8, "#a7f3d0");
}

function drawUiPanelShell() {
  roundRect(96, 480, 888, 990, 24, "rgba(255,255,255,0.92)");
  strokeRect(96, 480, 888, 990, 2, "#cfd9d5");
  roundRect(132, 530, 816, 90, 14, "#eef3f2");
  context.fillStyle = brand.dark;
  context.font = "700 42px Segoe UI";
  context.fillText("Live Voice Workflow", 170, 590);
}

function drawUiCard(title, detail, subTime, accentColor) {
  const enter = easeOutCubic(Math.min(subTime / 0.2, 1));
  const alpha = Math.min(1, enter + 0.15);
  const y = 690 + (1 - enter) * 80;

  context.globalAlpha = alpha;
  roundRect(145, y, 790, 430, 20, "#ffffff");
  strokeRect(145, y, 790, 430, 2, "#d7e0dc");
  roundRect(185, y + 50, 720, 18, 9, "#edf2ef");
  roundRect(185, y + 95, 440, 14, 7, "#edf2ef");

  context.fillStyle = brand.dark;
  context.font = "800 50px Segoe UI";
  context.fillText(title, 185, y + 195);
  context.font = "600 40px Segoe UI";
  context.fillText(detail, 185, y + 260, 690);

  roundRect(185, y + 320, 420, 62, 16, accentColor);
  context.fillStyle = "#ffffff";
  context.font = "700 34px Segoe UI";
  context.fillText("Completed by voice", 215, y + 362);
  context.globalAlpha = 1;
}

function drawNotificationBubble(x, y, text) {
  roundRect(x, y, 420, 130, 18, "rgba(255,255,255,0.95)");
  strokeRect(x, y, 420, 130, 2, "#d7e1dc");
  roundRect(x + 18, y + 25, 22, 22, 8, "#22c55e");
  context.fillStyle = brand.dark;
  context.font = "700 36px Segoe UI";
  context.fillText(text, x + 56, y + 80, 330);
}

function drawStoreBadge(x, y, label) {
  roundRect(x, y, 285, 106, 18, "#111827");
  context.fillStyle = "#f9fafb";
  context.font = "700 34px Segoe UI";
  context.fillText(label, x + 34, y + 66);
}

function drawLowerCaption(text, y, includePlate) {
  if (includePlate) {
    roundRect(90, y - 70, 900, 132, 20, "rgba(0,0,0,0.44)");
  }
  context.fillStyle = "#ffffff";
  context.font = "800 58px Segoe UI";
  context.textAlign = "center";
  context.fillText(text, VIDEO_WIDTH / 2, y);
  context.textAlign = "left";
}

function roundRect(x, y, width, height, radius, fill) {
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
  context.fillStyle = fill;
  context.fill();
}

function strokeRect(x, y, width, height, lineWidth, stroke) {
  context.beginPath();
  context.roundRect(x, y, width, height, 18);
  context.lineWidth = lineWidth;
  context.strokeStyle = stroke;
  context.stroke();
}

function easeOutCubic(value) {
  return 1 - Math.pow(1 - value, 3);
}

function schedulePercussionTrack(audioContext, destinationNode, secondsTotal) {
  const now = audioContext.currentTime + 0.04;
  const gain = audioContext.createGain();
  gain.gain.value = 0.62;
  gain.connect(destinationNode);

  for (let step = 0; step < secondsTotal * 2; step += 1) {
    const beatTime = now + step * 0.5;
    synthHat(audioContext, gain, beatTime);
    if (step % 2 === 0) synthKick(audioContext, gain, beatTime);
    if (step % 4 === 2) synthSnare(audioContext, gain, beatTime + 0.01);
  }
}

function synthKick(audioContext, output, time) {
  const osc = audioContext.createOscillator();
  const amp = audioContext.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(165, time);
  osc.frequency.exponentialRampToValueAtTime(42, time + 0.22);
  amp.gain.setValueAtTime(0.0001, time);
  amp.gain.exponentialRampToValueAtTime(0.95, time + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, time + 0.24);
  osc.connect(amp).connect(output);
  osc.start(time);
  osc.stop(time + 0.26);
}

function synthHat(audioContext, output, time) {
  const duration = 0.06;
  const buffer = audioContext.createBuffer(1, Math.floor(audioContext.sampleRate * duration), audioContext.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  }

  const source = audioContext.createBufferSource();
  source.buffer = buffer;
  const highpass = audioContext.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = 6000;
  const amp = audioContext.createGain();
  amp.gain.setValueAtTime(0.0001, time);
  amp.gain.exponentialRampToValueAtTime(0.28, time + 0.005);
  amp.gain.exponentialRampToValueAtTime(0.0001, time + duration);
  source.connect(highpass).connect(amp).connect(output);
  source.start(time);
  source.stop(time + duration);
}

function synthSnare(audioContext, output, time) {
  const duration = 0.16;
  const noise = audioContext.createBuffer(1, Math.floor(audioContext.sampleRate * duration), audioContext.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  }

  const noiseSource = audioContext.createBufferSource();
  noiseSource.buffer = noise;
  const bandpass = audioContext.createBiquadFilter();
  bandpass.type = "bandpass";
  bandpass.frequency.value = 2300;
  const amp = audioContext.createGain();
  amp.gain.setValueAtTime(0.0001, time);
  amp.gain.exponentialRampToValueAtTime(0.46, time + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, time + duration);
  noiseSource.connect(bandpass).connect(amp).connect(output);
  noiseSource.start(time);
  noiseSource.stop(time + duration);
}

function formatBytes(size) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
