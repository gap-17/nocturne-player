// 诊断：读 #stage 计算样式与子元素宽高，定位 grid 列塌陷根因
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const PORT = 9337;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const httpJSON = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, r => {
    let d = ''; r.on('data', c => d += c);
    r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { res(d); } });
  }).on('error', rej);
});

const EXPR = `(function(){
  var st = document.getElementById('stage');
  var cs = getComputedStyle(st);
  var out = [];
  out.push('stage: w=' + cs.width + ' h=' + cs.height + ' display=' + cs.display + ' pos=' + cs.position);
  out.push('cols: ' + cs.gridTemplateColumns);
  out.push('rows: ' + cs.gridTemplateRows);
  var kids = st.children;
  out.push('children count = ' + kids.length);
  for (var i = 0; i < kids.length; i++) {
    var e = kids[i];
    var b = e.getBoundingClientRect();
    var k = getComputedStyle(e);
    out.push('  [' + i + '] <' + e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + '> x=' + b.x.toFixed(0) +
      ' y=' + b.y.toFixed(0) + ' w=' + b.width.toFixed(0) + ' h=' + b.height.toFixed(0) +
      ' gc="' + k.gridColumn + '" gr="' + k.gridRow + '"');
  }
  out.push('body children: ' + Array.prototype.map.call(document.body.children, function(e){
    return e.tagName.toLowerCase() + (e.id ? '#' + e.id : (e.className ? '.' + e.className : ''));
  }).join(', '));
  return out.join('\\n');
})()`;

(async () => {
  const dir = path.join('D:\\12AI\\vinyl-player', '.diag' + Date.now());
  const proc = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--remote-debugging-port=' + PORT,
    '--user-data-dir=' + dir, 'about:blank',
  ], { stdio: 'ignore' });

  let tabs = null;
  for (let i = 0; i < 60; i++) {
    try { tabs = await httpJSON('/json/list'); if (Array.isArray(tabs)) break; } catch {}
    await sleep(250);
  }
  const page = tabs.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  const send = (m, p = {}) => new Promise(r => {
    const i = ++id; pend.set(i, r);
    ws.send(JSON.stringify({ id: i, method: m, params: p }));
  });
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || m.error); pend.delete(m.id); }
  };
  await new Promise(r => ws.onopen = r);

  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'file:///D:/12AI/vinyl-player/index.html' });
  await sleep(1600);

  const r = await send('Runtime.evaluate', { expression: EXPR, returnByValue: true });
  console.log(r.result ? r.result.value : JSON.stringify(r));

  ws.close(); proc.kill(); await sleep(300);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  process.exit(0);
})();