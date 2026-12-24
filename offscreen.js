const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_Q_VALUES = [0.8, 1, 1, 1, 1, 1.1, 1.1, 1.2, 1, 0.8];
const sessions = new Map();
const meterChannel = new BroadcastChannel("tvm-eq-meter");
const METER_FLOOR_DB = -72;
const METER_CEILING_DB = 0;
const BASS_EFFECT_MULTIPLIER = 1.5;
let powerEnabled = false;
let powerRevision = 0;
const powerReady = chrome.runtime.sendMessage({ type: "TVM_GET_POWER" }).then((stored) => {
  if (powerRevision === 0) powerEnabled = stored.enabled !== false;
});
function routePower(session) {
  if (session.routedPower === powerEnabled) return;
  session.analyser.disconnect();
  session.analyser.connect(powerEnabled ? session.effectBass : session.context.destination);
  session.routedPower = powerEnabled;
}


function createFilter(context, index) {
  const filter = context.createBiquadFilter();
  filter.type = index === 0
    ? "lowshelf"
    : index === EQ_FREQUENCIES.length - 1
      ? "highshelf"
      : "peaking";
  filter.frequency.value = EQ_FREQUENCIES[index];
  filter.Q.value = EQ_Q_VALUES[index];
  return filter;
}

function effectCurve(mode, amount) {
  if (mode === "bass") {
    const boostedAmount = amount * BASS_EFFECT_MULTIPLIER;
    return [
      boostedAmount,
      boostedAmount * 0.72,
      boostedAmount * 0.4,
      boostedAmount * 0.2,
      boostedAmount * 0.08,
      0,
      -boostedAmount * 0.05,
      -boostedAmount * 0.12,
      -boostedAmount * 0.1,
      -boostedAmount * 0.08,
    ];
  }
  if (mode === "voice") {
    return [-amount * 0.15, -amount * 0.12, -amount * 0.05, amount * 0.1, amount * 0.25, amount * 0.55, amount * 0.75, amount * 0.85, amount * 0.3, amount * 0.1];
  }
  return EQ_FREQUENCIES.map(() => 0);
}

function readProTool(settings, name) {
  const tool = settings?.pro?.[name];
  return {
    enabled: Boolean(tool?.enabled),
    strength: Math.max(0, Math.min(100, Number(tool?.strength) || 0)),
  };
}

function applySettings(session, settings = {}) {
  const proIsCurrent = Number(settings.proValidUntil) > Date.now() / 1000;
  const effectiveSettings = proIsCurrent ? settings : { ...settings, pro: null };
  const maxVolume = proIsCurrent ? 1500 : 500;
  const volume = Math.max(0, Math.min(maxVolume, Number(settings.volume) || 0));
  const amount = Math.max(0, Math.min(20, Number(settings.effectAmount) || 0));
  const mode = ["bass", "voice"].includes(settings.effectMode)
    ? settings.effectMode
    : "none";
  const bands = (Array.isArray(settings.eqBands) ? settings.eqBands : []).map((band, index) =>
    proIsCurrent || [0, 1, 3, 5, 7, 8].includes(index) ? band : 0);
  const curve = effectCurve(mode, amount);
  const now = session.context.currentTime;
  const limiter = readProTool(effectiveSettings, "smartLimiter");
  const adaptive = readProTool(effectiveSettings, "adaptiveVolume");
  const dialogue = readProTool(effectiveSettings, "movieDialogue");
  session.lastSettings = effectiveSettings;
  TvmStereo.apply(session.stereo, effectiveSettings.pro?.stereo, now);

  session.gain.gain.setTargetAtTime(volume / 100, now, 0.015);
  session.effectBass.gain.setTargetAtTime(
    mode === "bass" ? amount * BASS_EFFECT_MULTIPLIER : 0,
    now,
    0.015
  );
  session.effectVoice.gain.setTargetAtTime(mode === "voice" ? amount : 0, now, 0.015);
  session.filters.forEach((filter, index) => {
    const manual = Math.max(-15, Math.min(15, Number(bands[index]) || 0));
    const totalGainDb = manual + curve[index];
    filter.gain.setTargetAtTime(totalGainDb, now, 0.015);
  });

  const dialogueAmount = dialogue.enabled ? dialogue.strength / 100 : 0;
  session.dialogueHighpass.frequency.setTargetAtTime(20 + dialogueAmount * 75, now, 0.03);
  session.dialogueWarmth.gain.setTargetAtTime(-3.5 * dialogueAmount, now, 0.03);
  session.dialoguePresence.gain.setTargetAtTime(6 * dialogueAmount, now, 0.03);
  session.dialogueCompressor.threshold.setTargetAtTime(dialogue.enabled ? -25 : 0, now, 0.03);
  session.dialogueCompressor.knee.setTargetAtTime(dialogue.enabled ? 16 : 0, now, 0.03);
  session.dialogueCompressor.ratio.setTargetAtTime(dialogue.enabled ? 1.5 + dialogueAmount * 2.5 : 1, now, 0.03);
  session.dialogueCompressor.attack.setTargetAtTime(0.008, now, 0.03);
  session.dialogueCompressor.release.setTargetAtTime(0.22, now, 0.03);

  const adaptiveAmount = adaptive.enabled ? adaptive.strength / 100 : 0;
  session.adaptiveCompressor.threshold.setTargetAtTime(adaptive.enabled ? -18 - adaptiveAmount * 20 : 0, now, 0.04);
  session.adaptiveCompressor.knee.setTargetAtTime(adaptive.enabled ? 12 + adaptiveAmount * 16 : 0, now, 0.04);
  session.adaptiveCompressor.ratio.setTargetAtTime(adaptive.enabled ? 1.5 + adaptiveAmount * 4.5 : 1, now, 0.04);
  session.adaptiveCompressor.attack.setTargetAtTime(0.012, now, 0.04);
  session.adaptiveCompressor.release.setTargetAtTime(0.35, now, 0.04);
  session.adaptiveGain.gain.setTargetAtTime(
    adaptive.enabled ? Math.pow(10, (adaptiveAmount * 5) / 20) : 1,
    now,
    0.04
  );

  const limiterAmount = limiter.enabled ? limiter.strength / 100 : 0;
  session.limiter.threshold.setTargetAtTime(limiter.enabled ? -1 - limiterAmount * 3.5 : 0, now, 0.015);
  session.limiter.knee.setTargetAtTime(limiter.enabled ? 1.5 : 0, now, 0.015);
  session.limiter.ratio.setTargetAtTime(limiter.enabled ? 8 + limiterAmount * 12 : 1, now, 0.015);
  session.limiter.attack.setTargetAtTime(0.002, now, 0.015);
  session.limiter.release.setTargetAtTime(0.12, now, 0.015);
}

async function createSession(tabId, streamId, settings) {
  await powerReady;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });

  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  const effectBass = context.createBiquadFilter();
  const effectVoice = context.createBiquadFilter();
  const filters = EQ_FREQUENCIES.map((_, index) => createFilter(context, index));
  const dialogueHighpass = context.createBiquadFilter();
  const dialogueWarmth = context.createBiquadFilter();
  const dialoguePresence = context.createBiquadFilter();
  const dialogueCompressor = context.createDynamicsCompressor();
  const adaptiveCompressor = context.createDynamicsCompressor();
  const adaptiveGain = context.createGain();
  const gain = context.createGain();
  const limiter = context.createDynamicsCompressor();
  const stereo = TvmStereo.create(context);

  effectBass.type = "lowshelf";
  effectBass.frequency.value = 180;
  effectBass.gain.value = 0;
  effectVoice.type = "peaking";
  effectVoice.frequency.value = 2200;
  effectVoice.Q.value = 1.1;
  effectVoice.gain.value = 0;
  dialogueHighpass.type = "highpass";
  dialogueHighpass.frequency.value = 20;
  dialogueWarmth.type = "lowshelf";
  dialogueWarmth.frequency.value = 220;
  dialoguePresence.type = "peaking";
  dialoguePresence.frequency.value = 2600;
  dialoguePresence.Q.value = 1.05;

  source.connect(analyser);

  effectBass.connect(effectVoice);
  let current = effectVoice;
  filters.forEach((filter) => {
    current.connect(filter);
    current = filter;
  });
  current.connect(dialogueHighpass);
  dialogueHighpass.connect(dialogueWarmth);
  dialogueWarmth.connect(dialoguePresence);
  dialoguePresence.connect(dialogueCompressor);
  dialogueCompressor.connect(adaptiveCompressor);
  adaptiveCompressor.connect(adaptiveGain);
  adaptiveGain.connect(gain);
  gain.connect(stereo.input);
  stereo.output.connect(limiter);
  limiter.connect(context.destination);
  await context.resume();

  const session = {
    context,
    stream,
    analyser,
    meter: null,
    effectBass,
    effectVoice,
    filters,
    dialogueHighpass,
    dialogueWarmth,
    dialoguePresence,
    dialogueCompressor,
    adaptiveCompressor,
    adaptiveGain,
    gain,
    limiter,
    stereo,
    maintenanceTimer: null,
    lastSettings: null,
  };
  sessions.set(tabId, session);
  applySettings(session, settings);
  routePower(session);
  session.maintenanceTimer = setInterval(() => {
    if (session.meter && performance.now() - session.meter.lastRead > 1000) {
      session.limiter.disconnect(session.meter.splitter);
      session.meter = null;
    }
    const expiry = Number(session.lastSettings?.proValidUntil);
    if (expiry > 0 && expiry <= Date.now() / 1000) {
      applySettings(session, { ...session.lastSettings, pro: null, proValidUntil: 0 });
    }
  }, 250);

  stream.getAudioTracks()[0]?.addEventListener("ended", () => {
    if (sessions.get(tabId) === session) sessions.delete(tabId);
    clearInterval(session.maintenanceTimer);
    context.close().catch(() => {});
  });
}

// A parallel tap after the limiter measures the real output, including EQ,
// gain and stereo processing. Never mix channels before measuring power.
function createMeter(context, output) {
  const splitter = context.createChannelSplitter(2);
  output.connect(splitter);
  const channels = [0, 1].map(channel => {
    // Longer windows resolve the bass octaves, short ones follow transients.
    return [4096, 1024].map(size => {
      const analyser = context.createAnalyser();
      analyser.fftSize = context.sampleRate > 64000 ? size * 2 : size;
      analyser.smoothingTimeConstant = 0;
      splitter.connect(analyser, channel);
      return { analyser, data: new Float32Array(analyser.frequencyBinCount) };
    });
  });
  const bands = EQ_FREQUENCIES.map((center, i) => {
    const windowIndex = center < 500 ? 0 : 1;
    const { analyser, data } = channels[0][windowIndex];
    const binHz = context.sampleRate / analyser.fftSize;
    const low = Math.sqrt(center * (EQ_FREQUENCIES[i - 1] ?? center / 2));
    const high = Math.sqrt(center * (EQ_FREQUENCIES[i + 1] ?? center * 2));
    return {
      windowIndex,
      start: Math.max(1, Math.ceil(low / binHz)),
      end: Math.min(data.length, Math.ceil(high / binHz)),
    };
  });
  return { splitter, channels, bands };
}

function readBandLevels(meter) {
  for (const channel of meter.channels) {
    for (const { analyser, data } of channel) analyser.getFloatFrequencyData(data);
  }
  return meter.bands.map(({ windowIndex, start, end }) => {
    let power = 0;
    for (const channel of meter.channels) {
      const data = channel[windowIndex].data;
      for (let bin = start; bin < end; bin++) {
        power += 10 ** (data[bin] / 10);
      }
    }
    // Two-sided FFT power (x2) averaged over two channels (/2), corrected
    // for the mean squared gain of Web Audio's Blackman window.
    const db = 10 * Math.log10(power / 0.3046);
    return Math.max(0, Math.min(100, 100 * (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB)));
  });
}

// Only analyse the tab being viewed, at the popup's display cadence.
meterChannel.onmessage = ({ data }) => {
  if (data?.type !== "sample") return;
  const session = sessions.get(data.tabId);
  if (!session || !powerEnabled || session.context.state !== "running") return;
  session.meter ??= createMeter(session.context, session.limiter);
  session.meter.lastRead = performance.now();
  meterChannel.postMessage({
    type: "levels", tabId: data.tabId, requestedAt: data.requestedAt,
    levels: readBandLevels(session.meter),
  });
};

async function stopSession(tabId) {
  const session = sessions.get(tabId);
  if (!session) return;
  sessions.delete(tabId);
  clearInterval(session.maintenanceTimer);
  session.stream.getTracks().forEach((track) => track.stop());
  await session.context.close().catch(() => {});
}

async function fadeSessions(tabIds, durationMs) {
  const targetIds = new Set(Array.isArray(tabIds) ? tabIds : []);
  const duration = Math.max(250, Math.min(10000, Number(durationMs) || 4000));
  const fadedSessions = [];

  sessions.forEach((session, tabId) => {
    if (!targetIds.has(tabId)) return;
    const now = session.context.currentTime;
    session.gain.gain.cancelScheduledValues(now);
    session.gain.gain.setValueAtTime(session.gain.gain.value, now);
    session.gain.gain.linearRampToValueAtTime(0, now + duration / 1000);
    fadedSessions.push(session);
  });

  await new Promise((resolve) => setTimeout(resolve, duration));
  return fadedSessions.length;
}

function restoreSessions(tabIds) {
  const targetIds = new Set(Array.isArray(tabIds) ? tabIds : []);
  let restoredCount = 0;
  sessions.forEach((session, tabId) => {
    if (!targetIds.has(tabId) || !session.lastSettings) return;
    applySettings(session, session.lastSettings);
    restoredCount += 1;
  });
  return restoredCount;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "ZAZ_OFFSCREEN_STATUS" && message.target === "offscreen") {
    sendResponse({ ok: true, tabIds: Array.from(sessions.keys()) });
    return false;
  }

  if (message?.target !== "offscreen") return false;

  (async () => {
    if (message.type === "TVM_POWER") {
      powerRevision++;
      powerEnabled = message.enabled !== false;
      sessions.forEach(routePower);
      return { ok: true };
    }
    if (message.type === "TVM_REVOKE_PRO") {
      for (const session of sessions.values()) applySettings(session, { ...session.lastSettings, pro: null, proValidUntil: 0 });
      return { ok: true };
    }
    if (message.type === "ZAZ_OFFSCREEN_STOP") {
      await stopSession(message.tabId);
      return { ok: true };
    }

    if (message.type === "ZAZ_OFFSCREEN_FADE") {
      const fadedCount = await fadeSessions(message.tabIds, message.durationMs);
      return { ok: true, fadedCount };
    }

    if (message.type === "ZAZ_OFFSCREEN_RESTORE") {
      return { ok: true, restoredCount: restoreSessions(message.tabIds) };
    }

    if (message.type !== "ZAZ_OFFSCREEN_UPDATE") return { ok: false };

    const existing = sessions.get(message.tabId);
    if (existing) {
      applySettings(existing, message.settings);
    } else if (message.streamId) {
      await createSession(message.tabId, message.streamId, message.settings);
    } else {
      return { ok: false, needsStream: true };
    }
    return { ok: true };
  })()
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error.message }));

  return true;
});
