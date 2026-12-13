'use strict';
/* Z2M Debug Studio – Oberfläche. Alle URLs relativ (Ingress). */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const S = {
  tab: 'overview',
  logs: [],
  devices: [],
  map: { nodes: [], links: [] },
  bridge: 'unknown',
  logLevel: 'info',
  baseTopic: 'zigbee2mqtt',
  filter: { levels: new Set(['error', 'warning', 'info', 'debug']), cat: '', q: '', group: true },
  paused: false,
  dirty: false,
  scan: { running: false },
  selected: null,
};

let ws = null;
let reconnectTimer = null;

function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}${location.pathname.replace(/\/$/, '')}/ws`;
  ws = new WebSocket(url);
  ws.onopen = () => {
    $('#chipWs').textContent = 'Oberfläche';
    $('#chipWs').className = 'chip ok';
    $('#sub').textContent = 'verbunden';
  };
  ws.onclose = () => {
    $('#chipWs').className = 'chip err';
    $('#sub').textContent = 'getrennt – reconnect…';
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 2000);
  };
  ws.onerror = () => ws.close();
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      handleMsg(msg);
    } catch (e) { console.error(e); }
  };
}

function handleMsg(msg) {
  if (msg.type === 'init') {
    S.logs = msg.logs || [];
    S.devices = msg.devices || [];
    S.map = msg.map || { nodes: [], links: [] };
    S.bridge = msg.bridge || 'unknown';
    S.logLevel = msg.log_level || 'info';
    S.baseTopic = msg.base_topic || 'zigbee2mqtt';
    updateBridgeChip();
    S.dirty = true;
  } else if (msg.type === 'log') {
    if (!S.paused) {
      S.logs.push(msg.line);
      if (S.logs.length > 20000) S.logs.shift();
      S.dirty = true;
    }
  } else if (msg.type === 'devices') {
    S.devices = msg.devices || [];
    S.dirty = true;
  } else if (msg.type === 'bridge') {
    S.bridge = msg.state;
    updateBridgeChip();
  } else if (msg.type === 'logs_cleared') {
    S.logs = [];
    S.dirty = true;
  } else if (msg.type === 'map') {
    S.map = msg.map || { nodes: [], links: [] };
    S.scan.running = false;
    S.dirty = true;
  }
}

function updateBridgeChip() {
  const el = $('#chipBridge');
  el.textContent = 'Zigbee2MQTT: ' + S.bridge;
  el.className = 'chip ' + (S.bridge === 'online' ? 'ok' : S.bridge === 'offline' ? 'err' : 'warn');
}

function send(obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

// Tabs
$$('.tabbtn').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('.tabbtn').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    $$('.tab').forEach(t => t.classList.remove('on'));
    const tab = btn.dataset.tab;
    S.tab = tab;
    const el = $('#tab-' + tab);
    if (el) el.classList.add('on');
    S.dirty = true;
  });
});

// Level toggles
function buildLevelToggles() {
  const levels = ['error', 'warning', 'info', 'debug'];
  const box = $('#lvls');
  if (!box) return;
  box.innerHTML = levels.map(l => `<button data-l="${l}" class="${S.filter.levels.has(l) ? 'on' : ''}">${l}</button>`).join('');
  box.querySelectorAll('button').forEach(b => {
    b.addEventListener('click', () => {
      const l = b.dataset.l;
      if (S.filter.levels.has(l)) S.filter.levels.delete(l); else S.filter.levels.add(l);
      b.classList.toggle('on');
      S.dirty = true;
    });
  });
}

// Filters
$('#fQ')?.addEventListener('input', () => { S.filter.q = $('#fQ').value.toLowerCase(); S.dirty = true; });
$('#fCat')?.addEventListener('change', () => { S.filter.cat = $('#fCat').value; S.dirty = true; });
$('#fGroup')?.addEventListener('change', () => { S.filter.group = $('#fGroup').checked; S.dirty = true; });
$('#fLevel')?.addEventListener('change', () => {
  const v = $('#fLevel').value;
  if (v) send({ type: 'set_log_level', level: v });
});
$('#bPause')?.addEventListener('click', () => {
  S.paused = !S.paused;
  $('#bPause').textContent = S.paused ? 'Weiter' : 'Pause';
});
$('#bClear')?.addEventListener('click', () => send({ type: 'clear_logs' }));
$('#bExport')?.addEventListener('click', () => {
  const text = S.logs.map(l => `[${l.ts}] ${l.level}: ${l.ns ? l.ns + ': ' : ''}${l.message}`).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = 'z2m-debug-log.txt';
  a.click();
});

// Map scan
$('#bScan')?.addEventListener('click', () => {
  S.scan.running = true;
  $('#scanInfo').textContent = 'Scan läuft…';
  send({ type: 'scan_map' });
  S.dirty = true;
});

// Device search
$('#dQ')?.addEventListener('input', () => { S.dirty = true; });

// Import
const drop = $('#drop');
const fileInput = $('#file');
$('#pick')?.addEventListener('click', e => { e.preventDefault(); fileInput?.click(); });
fileInput?.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  if (f) f.text().then(t => { $('#paste').value = t; });
});
if (drop) {
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = e.dataTransfer.files?.[0];
    if (f) f.text().then(t => { $('#paste').value = t; });
  });
}
$('#bParse')?.addEventListener('click', () => {
  const text = $('#paste')?.value || '';
  const lines = parseImportedLog(text);
  S.logs = lines;
  S.dirty = true;
  $$('.tabbtn').forEach(b => b.classList.toggle('on', b.dataset.tab === 'log'));
  $$('.tab').forEach(t => t.classList.toggle('on', t.id === 'tab-log'));
  S.tab = 'log';
});

function parseImportedLog(text) {
  const re = /^\[?(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?)\]?\s*(\w+):\s*(?:([\w.-]+):\s*)?(.*)$/;
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.match(re);
    if (m) out.push({ ts: m[1], level: m[2].toLowerCase(), ns: m[3] || '', message: m[4] || '' });
    else if (line.trim()) out.push({ ts: '', level: 'info', ns: '', message: line });
  }
  return out;
}

// Problem detection heuristics (simplified)
const PROBLEM_PATTERNS = [
  { re: /MAC_NO_ACK|no ack|NoACK/i, cat: 'MAC_NO_ACK', label: 'Keine Bestätigung' },
  { re: /CHANNEL_ACCESS_FAILURE|channel access/i, cat: 'CHANNEL_ACCESS', label: 'Kanal belegt' },
  { re: /delivery failed|Failed to deliver|APS.*fail/i, cat: 'DELIVERY', label: 'Zustellung fehlgeschlagen' },
  { re: /routing|route error|NWK.*route/i, cat: 'ROUTING', label: 'Routing-Fehler' },
  { re: /timeout|timed out/i, cat: 'TIMEOUT', label: 'Timeout' },
  { re: /interview|Interview/i, cat: 'INTERVIEW', label: 'Interview' },
  { re: /MQTT|mqtt/i, cat: 'MQTT', label: 'MQTT' },
  { re: /0x0000{4,}/i, cat: 'GHOST', label: 'Geisterknoten' },
];

function categorize(line) {
  const msg = (line.message || '') + ' ' + (line.ns || '');
  for (const p of PROBLEM_PATTERNS) if (p.re.test(msg)) return p;
  return null;
}

function renderAll() {
  if (S.tab === 'overview') renderOverview();
  if (S.tab === 'log') renderLog();
  if (S.tab === 'devices') renderDevices();
  if (S.tab === 'map') renderMap();
}

function renderOverview() {
  const problems = S.logs.filter(l => categorize(l) || l.level === 'error' || l.level === 'warning');
  const byMin = {};
  for (const l of problems) {
    const key = (l.ts || '').slice(0, 16);
    byMin[key] = (byMin[key] || 0) + 1;
  }
  const kpis = $('#kpis');
  if (kpis) {
    const errs = S.logs.filter(l => l.level === 'error').length;
    const warns = S.logs.filter(l => l.level === 'warning').length;
    kpis.innerHTML = `
      <div class="kpi"><div class="n">${errs}</div><div class="l">Errors</div></div>
      <div class="kpi"><div class="n">${warns}</div><div class="l">Warnings</div></div>
      <div class="kpi"><div class="n">${S.devices.length}</div><div class="l">Geräte</div></div>
      <div class="kpi"><div class="n">${problems.length}</div><div class="l">Probleme gesamt</div></div>
    `;
  }
  // simple chart as bars
  const chart = $('#chart');
  if (chart) {
    const keys = Object.keys(byMin).sort().slice(-30);
    const max = Math.max(1, ...keys.map(k => byMin[k]));
    chart.innerHTML = `<div style="display:flex;align-items:flex-end;gap:2px;height:80px">${keys.map(k => `<div title="${esc(k)}: ${byMin[k]}" style="flex:1;background:var(--err);height:${(byMin[k]/max*100)}%;min-width:3px;border-radius:2px 2px 0 0"></div>`).join('')}</div>`;
  }
  const topdev = $('#topdev');
  if (topdev) {
    const counts = {};
    for (const l of problems) {
      const m = (l.message || '').match(/(0x[0-9a-fA-F]{16}|[\w-]+)/);
      if (m) counts[m[1]] = (counts[m[1]] || 0) + 1;
    }
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10);
    topdev.innerHTML = sorted.length ? `<table>${sorted.map(([n, c]) => `<tr><td class="dev">${esc(n)}</td><td>${c}</td></tr>`).join('')}</table>` : '<p class="empty">Keine</p>';
  }
  const cats = $('#cats');
  if (cats) {
    const byCat = {};
    for (const l of problems) {
      const p = categorize(l);
      const key = p ? p.label : (l.level === 'error' ? 'Error' : 'Warning');
      byCat[key] = (byCat[key] || 0) + 1;
    }
    cats.innerHTML = Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--line)"><span>${esc(k)}</span><b>${v}</b></div>`).join('') || '<p class="empty">Keine Probleme erkannt</p>';
  }
}

function renderLog() {
  const box = $('#logbox');
  if (!box) return;
  let lines = S.logs.filter(l => S.filter.levels.has(l.level));
  if (S.filter.q) {
    const q = S.filter.q;
    lines = lines.filter(l => (l.message + l.ns + l.ts).toLowerCase().includes(q));
  }
  if (S.filter.cat) {
    lines = lines.filter(l => {
      const p = categorize(l);
      return p && p.cat === S.filter.cat;
    });
  }
  // group identical
  let display = lines;
  if (S.filter.group) {
    const grouped = [];
    let prev = null;
    for (const l of lines) {
      const key = l.level + '|' + l.ns + '|' + l.message;
      if (prev && prev.key === key) { prev.cnt++; prev.line = l; }
      else { prev = { key, line: l, cnt: 1 }; grouped.push(prev); }
    }
    display = grouped;
  } else {
    display = lines.map(l => ({ line: l, cnt: 1 }));
  }
  const html = display.slice(-500).map(({ line: l, cnt }) => {
    const p = categorize(l);
    const cls = 'row lv-' + l.level + (p ? ' problem' : '');
    return `<div class="${cls}"><time>${esc(l.ts)}</time><span class="lv">${esc(l.level)}</span><span class="ns">${esc(l.ns)}</span><span class="msg">${esc(l.message)}</span>${cnt > 1 ? `<span class="cnt">×${cnt}</span>` : ''}</div>`;
  }).join('');
  box.innerHTML = html || '<p class="empty">Keine Log-Zeilen</p>';
  box.scrollTop = box.scrollHeight;
  const stat = $('#logstat');
  if (stat) stat.textContent = `${display.length} Einträge (Filter aktiv)`;
  // populate cat select
  const sel = $('#fCat');
  if (sel && !sel.dataset.ready) {
    sel.innerHTML = '<option value="">Alle Kategorien</option>' + PROBLEM_PATTERNS.map(p => `<option value="${p.cat}">${p.label}</option>`).join('');
    sel.dataset.ready = '1';
  }
}

function renderDevices() {
  const q = ($('#dQ')?.value || '').toLowerCase();
  let list = S.devices;
  if (q) list = list.filter(d => (d.friendly_name + d.ieee + (d.model || '')).toLowerCase().includes(q));
  const tbody = $('#dtable');
  if (!tbody) return;
  tbody.innerHTML = `<thead><tr><th>Name</th><th>IEEE</th><th>LQI</th><th>Typ</th><th>Zuletzt</th></tr></thead><tbody>${list.map(d => `<tr><td class="dev">${esc(d.friendly_name)}</td><td>${esc(d.ieee)}</td><td>${d.linkquality ?? '–'}</td><td>${esc(d.type)}</td><td>${d.last_seen ? new Date(d.last_seen * 1000).toLocaleString() : '–'}</td></tr>`).join('')}</tbody>`;
  const info = $('#dInfo');
  if (info) info.textContent = `${list.length} Geräte`;
}

// Minimal map rendering
function renderMap() {
  const svg = $('#mapSvg');
  const vp = $('#vp');
  const msg = $('#mapmsg');
  if (!svg || !vp) return;
  const nodes = S.map.nodes || [];
  const links = S.map.links || [];
  if (!nodes.length) {
    if (msg) msg.innerHTML = '<div>Noch keine Karte. „Karte scannen“ starten (erzeugt Funkverkehr).</div>';
    vp.innerHTML = '';
    return;
  }
  if (msg) msg.innerHTML = '';
  // simple force-ish layout placeholder: circle
  const cx = 400, cy = 300, r = 220;
  const n = nodes.length;
  const positions = {};
  nodes.forEach((node, i) => {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    positions[node.ieee || node.id] = { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), node };
  });
  let html = '';
  for (const l of links) {
    const a = positions[l.source];
    const b = positions[l.target];
    if (!a || !b) continue;
    const lqi = l.lqi ?? l.linkquality ?? 100;
    const col = lqi > 200 ? '#4cd4a0' : lqi > 100 ? '#ffb454' : '#ff6b6b';
    html += `<line class="link" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${col}" stroke-width="${1 + lqi / 80}" />`;
  }
  for (const [id, p] of Object.entries(positions)) {
    const d = p.node;
    const type = (d.type || '').toLowerCase();
    const cls = 'node ' + (type.includes('coord') ? 'coord' : type.includes('router') ? 'router' : 'end') + (d.offline ? ' off' : '') + (String(id).startsWith('0x000') ? ' ghost' : '');
    const shape = type.includes('coord') ? `<rect class="shape" x="-8" y="-8" width="16" height="16" rx="2"/>` : type.includes('router') ? `<circle class="shape" r="8"/>` : `<circle class="shape" r="5"/>`;
    html += `<g class="${cls}" transform="translate(${p.x},${p.y})">${shape}<text y="18" text-anchor="middle">${esc((d.friendly_name || id).slice(0, 16))}</text></g>`;
  }
  vp.innerHTML = html;
  svg.setAttribute('viewBox', '0 0 800 600');
}

function renderScan() {
  if (S.scan.running) $('#scanInfo').textContent = 'Scan läuft…';
  else $('#scanInfo').textContent = '';
}

function initMapEvents() {
  // basic pan/zoom could be added later
  $('#bFit')?.addEventListener('click', () => { S.dirty = true; });
  $('#mLqi')?.addEventListener('input', () => { $('#mLqiV').textContent = $('#mLqi').value; S.dirty = true; });
}

function init() {
  buildLevelToggles();
  initMapEvents();
  setInterval(() => { if (S.dirty) { S.dirty = false; renderAll(); } else if (S.tab === 'map' || S.scan.running) renderScan(); }, 500);
  connect();
}
init();
