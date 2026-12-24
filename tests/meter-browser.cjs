// Run from the extension root. All signal analysis is offline, without playback.
const { chromium } = require(process.env.TVM_PLAYWRIGHT_PATH || 'playwright');
const assert = require('node:assert/strict');

(async () => {
  const root = process.cwd();
  const ctx = await chromium.launchPersistentContext('', {
    headless: true,
    executablePath: process.env.TVM_BROWSER_PATH,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  try {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    const audio = await ctx.newPage();
    await audio.goto(worker.url().replace('background.js', 'offscreen.html'));
    const results = await audio.evaluate(async () => {
      const results = [];
      for (const rate of [44100, 48000, 96000]) {
        for (const frequency of EQ_FREQUENCIES) {
          const context = new OfflineAudioContext(2, rate / 2, rate);
          const source = context.createBufferSource();
          const buffer = context.createBuffer(2, rate / 2, rate);
          // Opposite polarities would cancel in a mono analyser.
          const left = buffer.getChannelData(0);
          const right = buffer.getChannelData(1);
          for (let i = 0; i < rate * 0.3; i++) {
            left[i] = 0.25 * Math.sin(2 * Math.PI * frequency * i / rate);
            right[i] = -left[i];
          }
          source.buffer = buffer;
          source.connect(context.destination);
          const meter = createMeter(context, source);
          source.start();
          const pause = context.suspend(0.2);
          const rendering = context.startRendering();
          await pause;
          const levels = readBandLevels(meter);
          const peak = Math.max(...levels);
          const detected = EQ_FREQUENCIES[levels.indexOf(peak)];
          const steady = Array.from({length: 8}, () => readBandLevels(meter)[levels.indexOf(peak)]);
          await context.resume();
          const output = await rendering;
          results.push({rate, frequency, detected, peak, held: Math.min(...steady),
            silence: Math.max(...readBandLevels(meter)),
            unchanged: output.getChannelData(0).every((v, i) => v === left[i])});
        }
      }
      return results;
    });
    for (const r of results) {
      assert.equal(r.detected, r.frequency, JSON.stringify(r));
      assert.ok(r.held > 75 && r.peak < 83 && r.silence === 0 && r.unchanged, JSON.stringify(r));
    }
    console.log(results.length, 'EQ band, steady signal, silence and output checks passed');
    // Exercise the extension channel and the actual popup drawing loop.
    const popup = await ctx.newPage();
    await popup.goto(worker.url().replace('background.js', 'popup.html'));
    await popup.waitForFunction(() => Number.isInteger(activeTabId));
    const id = await popup.evaluate(() => activeTabId);
    await audio.evaluate(id => {
      const context = new AudioContext();
      const limiter = context.createGain();
      const meter = createMeter(context, limiter);
      for (const channel of meter.channels) {
        for (const { analyser } of channel) {
          analyser.getFloatFrequencyData = data => {
            data.fill(-Infinity);
            data[Math.round(1000 * analyser.fftSize / context.sampleRate)] = -20;
          };
        }
      }
      sessions.set(id, {context: {state: 'running'}, meter});
      powerEnabled = true;
    }, id);
    await popup.click('#equalizerTab');
    await popup.waitForFunction(() => meterLevels[5] > 60, null, {timeout: 2500});
    const latency = await popup.evaluate(() => performance.now() - lastMeterUpdateAt);
    assert.ok(await popup.evaluate(() => eqSpectrum.style.opacity === '1' && meterLevels[0] === 0));
    await audio.evaluate(() => sessions.clear());
    await popup.waitForFunction(() => eqSpectrum.style.opacity === '0', null, {timeout: 2000});
    console.log('Popup meter and decay passed, sample age (ms):', Math.round(latency));
  } finally {
    await ctx.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
