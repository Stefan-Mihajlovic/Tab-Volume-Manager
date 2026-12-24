// Run from the repository root. Optional TVM_PLAYWRIGHT_PATH and TVM_BROWSER_PATH select local tooling.
const {chromium}=require(process.env.TVM_PLAYWRIGHT_PATH || 'playwright');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
(async()=>{
 const root=process.cwd();const profile=fs.mkdtempSync(path.join(os.tmpdir(),'tvm-power-'));
 let ctx;
 try {
  ctx=await chromium.launchPersistentContext(profile,{headless:true,...(process.env.TVM_BROWSER_PATH ? {executablePath:process.env.TVM_BROWSER_PATH} : {}),args:[`--disable-extensions-except=${root}`,`--load-extension=${root}`],viewport:{width:400,height:760}});
  let worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:15000});
  const id=worker.url().split('/')[2]; console.log('Extension worker loaded');
  const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`chrome-extension://${id}/popup.html`);
  await page.locator('#powerToggle:not([disabled])').waitFor();
  await page.waitForTimeout(1000);
  await page.screenshot({path:path.join(os.tmpdir(),'tvm-power-on.png')});
  const layout=await page.evaluate(()=>{ const b=s=>document.querySelector(s).getBoundingClientRect();return {header:b('header').right,theme:b('.headerActions .switch').right,power:b('#powerToggle').left,title:b('header h3').right,actions:b('.headerActions').left,overflow:document.documentElement.scrollWidth};});
  if(layout.title>layout.actions||layout.overflow>400||layout.theme>=layout.power)throw Error('Header collision '+JSON.stringify(layout));
  await page.evaluate(async () => {
    const range = document.querySelector('#volumeSlider');
    const field = document.querySelector('#volumePC input');
    const button = document.querySelector('#muteVolume');
    const title = document.querySelector('#siteName');
    const originalTitle = title.textContent;
    const initial = {max: range.max, value: range.value};
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const left = box('#volumePC').left;
    title.textContent = 'Long tab title '.repeat(10);
    range.max = '1500';
    range.value = 1500;
    updateVolumeProc();
    await new Promise(resolve => setTimeout(resolve, 300));
    if (box('#volumePC').left !== left || box('#siteName').right > box('#volumeDangerWarning').left ||
        box('#volumePC').bottom >= box('#volumeSlider').top ||
        Math.abs(box('#volumeSlider').right - box('#volumePC').right) > 1 ||
        field.scrollWidth > field.clientWidth + 1) throw Error('Volume heading layout failed');
    if (getComputedStyle(document.querySelector('#volumeDangerWarning')).color !== 'rgb(240, 40, 67)')
      throw Error('Warning color mismatch');
    title.textContent = originalTitle;
    Object.assign(range, initial);
    updateVolumeProc();
    button.click();
    if (range.value !== '0' || field.value !== initial.value || button.getAttribute('aria-pressed') !== 'true')
      throw Error('Mute transition failed');
    await new Promise(resolve => setTimeout(resolve, 80));
    button.click();
    await new Promise(resolve => setTimeout(resolve, 350));
    if (range.value !== initial.value || field.value !== initial.value || button.getAttribute('aria-pressed') !== 'false')
      throw Error('Unmute failed to restore volume');
  });
  const volume = page.locator('#volumeSlider');
  const track = await volume.boundingBox();
  const max = Number(await volume.getAttribute('max'));
  if (max !== 500) throw Error('Incorrect free limit');
  const x = value => track.x + 9 + (track.width - 18) *
    (value <= 100 ? 0.4 * value / 100 : 0.4 + 0.6 * (value - 100) / (max - 100));
  const y = track.y + track.height / 2;
  for (const limit of [1500, 500]) {
    await page.evaluate(limit => {
      isProActive = limit === 1500;
      syncVolumeTierUi();
    }, limit);
    if (Number(await volume.getAttribute('max')) !== limit) throw Error('Incorrect volume limit');
    for (const level of [25, 50, 75, 100]) {
      await page.mouse.click(x(level) + 1, y);
      if (Number(await volume.inputValue()) !== level) throw Error('Missing snap at ' + level);
    }
    await volume.press('ArrowLeft');
    if (await volume.inputValue() !== '99') throw Error('Keyboard snapped below 100');
    await page.mouse.click(track.x + track.width - 2, y);
    if (Number(await volume.inputValue()) !== limit) throw Error('Maximum unreachable');
  }
  const outline = () => volume.evaluate(el => getComputedStyle(el).outlineStyle);
  if (await outline() !== 'none') throw Error('Volume outline after click');
  await page.mouse.move(x(100), y);
  await page.mouse.down();
  await page.mouse.move(x(200) + 1, y);
  if (await outline() !== 'none') throw Error('Volume outline during drag');
  await page.mouse.up();
  if (await volume.inputValue() !== '200') throw Error('Missing volume snap');
  await volume.press('ArrowRight');
  if (await outline() === 'none') throw Error('Missing keyboard focus');
  if (await volume.inputValue() !== '201') throw Error('Keyboard fine adjustment failed');
  await page.locator('#volumePC input').fill('199');
  if (await volume.inputValue() !== '199') throw Error('Manual volume was snapped');
  await page.locator('#resetVolume').click();
  const volumeSize = await page.locator('#volumePC').boundingBox();
  await page.locator('#effectsTab').click();
  const effectSize = await page.locator('#effectIntensityPC').boundingBox();
  if (effectSize.width !== volumeSize.width || effectSize.height !== volumeSize.height)
    throw Error('Percentage controls differ in size');
  const intensity = page.locator('#effectIntensityPC input');
  await intensity.fill('');
  await intensity.pressSequentially('73');
  await intensity.press('Tab');
  if (await page.locator('#effectSlider').inputValue() !== '14.6' || await intensity.inputValue() !== '73')
    throw Error('Effect percentage mismatch');
  const effect = page.locator('#effectSlider');
  const rail = await effect.boundingBox();
  await page.mouse.click(rail.x + 9 + (rail.width - 18) * 0.59, rail.y + rail.height / 2);
  if (await intensity.inputValue() !== '60') throw Error('Effect snap failed');
  await effect.press('ArrowRight');
  if (await intensity.inputValue() !== '61') throw Error('Effect fine adjustment failed');
  await page.locator('#volumeTab').click();
  await page.locator('#powerToggle').click();await page.waitForFunction(()=>document.body.classList.contains('powerOff'));
  if(!await page.locator('#volumePanel').evaluate(n=>n.inert))throw Error('Panel not inert');
  await page.screenshot({path:path.join(os.tmpdir(),'tvm-power-off.png')});
  await page.reload();await page.waitForFunction(()=>document.body.classList.contains('powerOff'));
  await page.locator('#themeToggle').evaluate(n=>n.click());
  await page.screenshot({path:path.join(os.tmpdir(),'tvm-power-off-light.png')});
  await page.locator('#powerToggle').click();await page.waitForFunction(()=>!document.body.classList.contains('powerOff'));
  if(!await worker.evaluate(async()=> (await chrome.storage.local.get('tvmEnabled')).tvmEnabled))throw Error('Power not persisted');
  await page.locator('#effectsTab').click();
  await page.locator('#compactToggle').click();
  await page.reload();
  await page.waitForSelector('body.compact #volumeSlider');
  await page.setViewportSize({width:320,height:210});
  if(await page.locator('.tabNavigation').isVisible() || await page.evaluate(()=>document.documentElement.scrollWidth>320))throw Error('Compact layout overflow');
  await page.waitForTimeout(350);
  await page.screenshot({path:path.join(os.tmpdir(),'tvm-compact.png')});
  await worker.evaluate(()=>chrome.storage.local.set({tvmReleaseNotes:chrome.runtime.getManifest().version}));
  await page.setViewportSize({width:400,height:400});
  await page.reload();
  await page.waitForSelector('#releaseNotes[open]');
  await page.screenshot({path:path.join(os.tmpdir(),'tvm-news.png')});
  await page.locator('#releaseNotes').evaluate(dialog => {
    const list = dialog.querySelector('dl');
    const positions = () => [...dialog.querySelectorAll('h2, button')].map(el => el.getBoundingClientRect().top).join();
    const initial = positions();
    list.scrollTo({top: list.scrollHeight, behavior: 'instant'});
    if (!list.scrollTop || positions() !== initial || dialog.scrollHeight > dialog.clientHeight ||
        !list.textContent.includes('Visual refresh')) throw Error('Release notes scroll layout failed');
  });
  await page.locator('#closeNews').click();
  await page.reload();
  await page.waitForSelector('body.compact');
  if(await page.locator('#releaseNotes').isVisible())throw Error('Repeated release notes');
  await page.locator('#compactToggle').click();
  await page.waitForSelector('#effectsPanel');
  await page.locator('#volumeTab').click();
  await page.locator('#openNews').click();
  await page.keyboard.press('Escape');
  await page.waitForSelector('#releaseNotes',{state:'hidden'});
  await page.locator('#themeToggle').evaluate(n=>n.click());
  await page.locator('#compactToggle').click();
  await page.setViewportSize({width:320,height:210});
  await page.waitForTimeout(350);
  await page.screenshot({path:path.join(os.tmpdir(),'tvm-compact-dark.png')});
  console.log('Compact layout, saved panel and release notes passed');
  for (const mode of ['off', 'on', 'off-again']) {
    const audioPage = await ctx.newPage();
    await audioPage.goto('data:text/html,<body>Audio bypass test</body>');
    await audioPage.evaluate(() => { window.AudioContext = function() { return new OfflineAudioContext(2, 4800, 48000); }; });
    await audioPage.addScriptTag({ content: fs.readFileSync(path.join(root,'stereo.js'),'utf8') });
    await audioPage.addScriptTag({ content: fs.readFileSync(path.join(root,'content.js'),'utf8') });
    const error = await audioPage.evaluate(async mode => {
      const send = async data => { window.postMessage(data,'*'); await new Promise(resolve=>setTimeout(resolve,10)); };
      await send({type:'ZAZ_VOLUME_UPDATE',volume:0,effectMode:'bass',effectAmount:20,eqBands:Array(10).fill(12)});
      const audio = new window.AudioContext();
      if (mode !== 'off') await send({type:'TVM_POWER',enabled:true});
      if (mode === 'off-again') await send({type:'TVM_POWER',enabled:false});
      const buffer=audio.createBuffer(2,4800,48000);
      buffer.getChannelData(0).fill(.2); buffer.getChannelData(1).fill(-.1);
      const source=audio.createBufferSource();source.buffer=buffer;source.connect(audio.destination);source.start();
      const output=await audio.startRendering();
      let error=0;
      for(let c=0;c<2;c++)for(let i=0;i<4800;i++)error=Math.max(error,Math.abs(output.getChannelData(c)[i]-(mode==='on'?0:buffer.getChannelData(c)[i])));
      return error;
    },mode);
    if(error>1e-6)throw Error('Audio render failed '+mode+' '+error);
    console.log('Native Web Audio '+mode+': maximum sample error '+error);
    await audioPage.close();
  }
  console.log(JSON.stringify({layout,errors,popup:'power toggle, reload persistence, theme while off, re-enable passed'}));
  if(errors.length)throw Error(errors.join('\n'));
 } finally {if(ctx)await ctx.close();fs.rmSync(profile,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
