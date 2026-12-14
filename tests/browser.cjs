// Run after npm ci and npx playwright install chromium. External services are stubbed.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const root = path.resolve(__dirname,'..');
const photo = 'https://example.test/photo/';
const row = (id, price, opts = {}) => ({ id, title:id, country:'Россия', city:'Омск', region:'Омская область', district:'Центральный район', price, currency:'RUB', kind:'apartment', area:40, images:[], source:'Test', sourceUrl:'https://example.test/listing/' + id, ...opts });
const fixture = [row('home-a',7000000,{ images:[photo+'one',photo+'two'], lat:54.99,lon:73.37 }),row('home-b',8000000),row('usd',50000,{country:'Грузия',city:'Батуми',region:'Аджария',currency:'USD'}),row('gel',50000,{country:'Грузия',city:'Тбилиси',region:'Тбилиси',currency:'GEL'}),row('duplicate',7000000,{duplicateOf:'home-a'})];
const server = http.createServer(async (req,res) => {
  const target = new URL(req.url,'http://localhost').pathname;
  if (target === '/favicon.ico') {res.writeHead(204).end(); return;}
  if (!['/', '/index.html','/catalog.js','/app.js','/styles.css','/data/listings.json'].includes(target)) {res.writeHead(404).end(); return;}
  const relative = target === '/' ? 'index.html' : target.slice(1);
  const mime = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json'};
  try {res.writeHead(200,{'Content-Type':mime[path.extname(relative)]}).end(await fs.readFile(path.join(root,relative)));}
  catch {res.end();}
});
(async () => {
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:1440,height:980},reducedMotion:'reduce',acceptDownloads:true});
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => {if (msg.type()==='error') errors.push(msg.text());});
    await page.route('**/*', async route => {
      const url = route.request().url();
      if (url.startsWith(origin)) return route.continue();
      if (url.startsWith(photo)) return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="75"><rect width="100" height="75" fill="#667755"/></svg>'});
      return route.fulfill({status:204,body:''});
    });
    let wire, sent = [];
    await page.routeWebSocket('wss://irc-ws.chat.twitch.tv:443/', ws => { wire = ws; ws.onMessage(message => sent.push(String(message))); });
    async function text(id,value) { await page.waitForFunction(([id,val]) => document.getElementById(id).textContent.trim() === val,[id,value]); }
    async function width(w) {
      await page.setViewportSize({width:w,height:860});
      if (await page.evaluate(()=>document.documentElement.scrollWidth > innerWidth)) console.log(await page.evaluate(()=>[...document.querySelectorAll("body *")].filter(e=>e.getBoundingClientRect().right>innerWidth+1).map(e=>[e.tagName,e.className,e.id,Math.round(e.getBoundingClientRect().right)]).slice(0,30)));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),`Horizontal overflow at ${w}px`);
    }
    await page.goto(origin);
    const real = require('../catalog').normalize(require('../data/listings.json'));
    await text('matchedCount', String(real.length));
    await page.locator('#geo-country').selectOption('россия');
    await text('matchedCount', String(real.filter(x=>x.country==='Россия').length));
    await page.locator('#geo-city').selectOption('москва');
    await text('matchedCount','0');
    assert.ok(await page.locator('#playButton').isDisabled());
    await page.locator('#geo-country').selectOption('грузия');
    assert.equal(await page.locator('#geo-city').inputValue(),'');
    await page.locator('[data-kind=house]').click();
    await text('matchedCount','0');
    await page.locator('[data-kind=all]').click();
    await page.locator('#geo-country').selectOption('');
    for (const w of [320,390,768,1440]) await width(w);
    await page.locator('#importOpenSecondary').click();
    const pending = page.waitForEvent('download');
    await page.locator('#downloadTemplate').click();
    assert.equal((await pending).suggestedFilename(),'guess-the-price-template.json');
    await page.locator('#catalogFile').setInputFiles({ name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture)) });
    await text('matchedCount','4');
    await page.keyboard.press('Escape');
    await page.reload();
    await text('matchedCount','4');
    await text('filteredPhotoCount','1');
    await page.locator('#sourceFilter').selectOption('Test');
    await page.locator('[data-mode=compare]').click();
    await text('playableCount','2');
    await page.locator('#photosOnly').check();
    await text('playableCount','0');
    await page.locator('[data-mode=guess]').click();
    await text('playableCount','1');
    await page.locator('#playButton').click();
    await width(390);
    await text('roundLabel','РАУНД 01 / 01');
    await page.locator('#photoNext').click();
    await text('photoIndex','02 / 02');
    await page.locator('#photoPrev').click();
    await text('photoIndex','01 / 02');
    await page.locator('#thumbRow button').nth(1).click();
    await text('photoIndex','02 / 02');
    await page.locator('#mapOpen').click();
    await page.locator('#mapModal.open').waitFor();
    await page.waitForFunction(()=>document.getElementById('map').textContent.includes('54.9900'));
    await page.keyboard.press('Escape');
    await page.locator('#guessInput').fill('7 млн');
    await page.locator('#guessInput').press('Enter');
    await text('errorPercent','0%');
    await text('roundPoints','+1000');
    await page.locator('#nextRound').click();
    await text('finalRounds','1 / 1');
    await text('finalAccuracy','100%');
    await page.locator('#playAgain').click();
    await page.locator('#backHome').click();
    await page.locator('#photosOnly').uncheck();
    await page.locator('[data-mode=compare]').click();
    await page.locator('#playButton').click();
    await width(320);
    for(let i=0;i<2;i++) {
      const left = page.locator('[data-side-card=left]');
      const right = page.locator('[data-side-card=right]');
      const multi = page.locator('[data-photo-nav][data-direction="1"]').first();
      await multi.click();
      assert.ok((await page.locator('.compare-photo-count').textContent()).includes('2 / 2'));
      assert.equal(await right.locator('a').count(),0);
      const higher = (await left.locator('h3').textContent()) === 'home-a';
      await page.locator(higher ? '#compareHigherButton' : '#compareLowerButton').click();
      assert.equal(await page.locator('#compareDecision').getAttribute('data-result'),'correct');
      assert.equal(await right.locator('a').count(),1);
      await page.locator('#compareNextRound').click();
    }
    await text('finalRounds','2 / 2');
    await page.locator('#finishHome').click();
    await width(1440);
    await page.locator('[data-mode=guess]').click();
    await page.locator('#geo-city').selectOption('батуми');
    await page.locator('label:has(#twitchMode)').click();
    await page.locator('#twitchChannel').fill('testchannel');
    await page.locator('#twitchLogin').fill('testviewer');
    await page.locator('#twitchToken').fill('faketesttoken');
    await page.locator('[data-seconds="30"]').click();
    await page.locator('#connectChat').click();
    for(let i=0;i<30 && sent.length<4;i++) await new Promise(r=>setTimeout(r,60));
    assert.ok(sent.includes('NICK testviewer\r\n') && sent.includes('JOIN #testchannel\r\n'));
    assert.equal(await page.locator('#twitchToken').inputValue(),'');
    wire.send(':tmi.twitch.tv 001 testviewer :Welcome\r\nPING :tmi.twitch.tv\r\n');
    await page.locator('#chatConnection.connected').waitFor({state:'attached'});
    await page.locator('#saveProfile').click();
    await page.clock.install();
    await page.locator('#playButton').click();
    await text('inputCurrency','$');
    wire.send(':viewer!u@h PRIVMSG #testchannel :$40k\r\n:viewer!u@h PRIVMSG #testchannel :$50k\r\n');
    await text('spectatorCount','1');
    await page.clock.fastForward(31000);
    await text('timerValue','0');
    await page.waitForFunction(()=>document.getElementById('spectatorResults').textContent.includes('1000'));
    await page.locator('#nextRound').click();
    await text('finalRounds','1 / 1');
    await page.locator('#finishHome').click();
    await page.locator('#importOpen').click();
    await page.locator('#resetCatalog').click();
    await text('matchedCount',String(real.length));
    assert.deepEqual(errors,[]);
    console.log('PASS — geography, zero counts, import/reset, modes, galleries, map fallback, score, Twitch mock + timeout, responsive widths and console');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>server.close());
