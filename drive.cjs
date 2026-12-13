// 用 CDP 驱动无头 Edge：加载页面 → 注入音频 → 播到指定秒数 → 截图
// 目的：验证播放态（唱片旋转/光晕脉动/歌词滚动/唱臂落下）真的工作
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const ROOT = 'D:\\12AI\\vinyl-player';
const PORT = 9333;
const SHOT_AT = parseFloat(process.argv[2] || '6.5');   // 播到第几秒截图
const OUT = process.argv[3] || 'shot-playing.png';

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function httpJSON(urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: urlPath }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { resolve(d); } });
    }).on('error', reject);
  });
}

(async () => {
  const userDir = path.join(ROOT, '.edge-profile-' + Date.now());
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-component-extensions-with-background-pages', '--mute-audio',
    '--remote-debugging-port=' + PORT,
    '--window-size=1600,1000','--headless-window-size=1600,1000',
    '--user-data-dir=' + userDir,
    'about:blank',
  ], { stdio: 'ignore' });

  // 等 DevTools 起来
  let tabs = null;
  for (let i = 0; i < 60; i++) {
    try { tabs = await httpJSON('/json/list'); if (Array.isArray(tabs)) break; } catch {}
    await sleep(250);
  }
  if (!Array.isArray(tabs)) { console.error('DevTools 未就绪'); proc.kill(); process.exit(1); }

  const page = tabs.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const send = (method, params = {}) => new Promise(res => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  const events = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result || m.error); pending.delete(m.id); }
    else if (m.method === 'Runtime.consoleAPICalled') {
      events.push('[console] ' + m.params.args.map(a => a.value ?? a.description).join(' '));
    } else if (m.method === 'Runtime.exceptionThrown') {
      events.push('[EXCEPTION] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    }
  };
  await new Promise(r => ws.onopen = r);

  await send('Runtime.enable');
  await send('Page.enable');
 await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate', { url: 'file:///D:/12AI/vinyl-player/index.html' });
  await sleep(1200);

  // 用 DataTransfer 构造一次真实拖放 —— 走页面自己的 drop 监听器
  const setup = `
  (async () => {
    const r = await fetch('http://127.0.0.1:${PORT + 1}/');
    return 'no';
  })();`;

  // 改为：直接把音频以 base64 注入，构造 File + DataTransfer，派发 drop 事件
  const script = `
  (async () => {
    const audioB64 = ${JSON.stringify(fs.readFileSync(path.join(ROOT, 'test', 'Nocturne - Midnight Test.wav')).toString('base64'))};
    const lrcText  = ${JSON.stringify(fs.readFileSync(path.join(ROOT, 'test', 'Nocturne - Midnight Test.lrc'), 'utf8'))};
    const bin = Uint8Array.from(atob(audioB64), c => c.charCodeAt(0));
    const audioFile = new File([bin], 'Nocturne - Midnight Test.wav', { type: 'audio/wav' });
    const lrcFile   = new File([lrcText], 'Nocturne - Midnight Test.lrc', { type: 'text/plain' });
    const dt = new DataTransfer();
    dt.items.add(audioFile);
    dt.items.add(lrcFile);
    const ev = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
    window.dispatchEvent(ev);
    return 'dropped';
  })();`;

  const r = await send('Runtime.evaluate', { expression: script, awaitPromise: true, returnByValue: true });
  console.log('drop result:', JSON.stringify(r.result?.value ?? r));

  // 等播放推进到目标时间
  const t0 = Date.now();
  let cur = 0;
  while (Date.now() - t0 < SHOT_AT * 1000 * 4 + 20000) {
    const st = await send('Runtime.evaluate', {
      expression: `(() => {
        const a = document.getElementById('audio');
        return JSON.stringify({
          t: +a.currentTime.toFixed(2), paused: a.paused, dur: +a.duration.toFixed(2),
          err: a.error ? a.error.code + ':' + a.error.message : null,
          lines: document.querySelectorAll('#lyrics .line').length,
          active: document.querySelector('#lyrics .line.active')?.textContent || null,
          bodyPlaying: document.body.classList.contains('playing'),
          arm: document.getElementById('armBar').style.transform,
          rec: document.getElementById('recordWrap').style.transform,
        });
      })()`, returnByValue: true
    });
    const s = st.result?.value;
    if (s) { cur = JSON.parse(s); process.stdout.write('\r t=' + cur.t + ' playing=' + !cur.paused + '   '); }
    if (cur.t >= SHOT_AT) break;
    await sleep(200);
  }
  console.log('\nstate:', JSON.stringify(cur, null, 2));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ROOT, OUT), Buffer.from(shot.data, 'base64'));
  console.log('saved:', OUT);

  if (events.length) console.log('\n--- console ---\n' + events.join('\n'));

  ws.close();
  proc.kill();
  await sleep(400);
  try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });