'use strict';
/* Z2M Debug Studio – Oberfläche. Alle URLs relativ (Ingress). */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const S = {
  tab: 'overview',
  logs: [],
  devices: {},
  live: {},
  traffic: {},
  diagnostics: {},
  map: null,
  bridge: { state: 'unknown', mqtt: false },
  scan: { running: false },
  filter: { levels: new Set(['error', 'warning', 'info', 'debug']), cat: '', q: '', group: true },
  paused: false,
  dirty: true,
  selected: null,
};

let ws = null;
let reconnectTimer = null;

function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const base = location.pathname.replace(/\/?$/, '');
  const url = `${proto}//${location.host}${base}/ws`;
  ws = new WebSocket(url);
  ws.onopen = () => {
    $('#chipWs').className = 'chip ok';
    $('#chipWs').textContent = 'Oberfläche';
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
  if (msg.t === 'init') {
    S.logs = msg.logs || [];
    S.devices = msg.devices || {};
    S.live = msg.live || {};
    S.map = msg.map;
    S.bridge = msg.bridge || S.bridge;
    S.scan = msg.scan || { running: false };
    S.traffic = msg.traffic || {};
    S.diagnostics = msg.diagnostics || {};
    updateBridgeChip();
    S.dirty = true;
    S.dirty = true;
  } else if (msg.t === 'log') {
    if (!S.paused) {
      S.logs.push(msg.e);
      if (S.logs.length > 20000) S.logs.shift();
      S.dirty = true;
    }
  } else if (msg.t === 'devices') {
    S.devices = msg.d || {};
    S.dirty = true;
  } else if (msg.t === 'live') {
    Object.assign(S.live, msg.d || {});
    S.dirty = true;
  } else if (msg.t === 'bridge') {
    S.bridge = msg.d || S.bridge;
    updateBridgeChip();
    S.dirty = true;
  } else if (msg.t === 'traffic') {
    S.traffic = msg.d || {};
    S.dirty = true;
  } else if (msg.t === 'diagnostics') {
    S.diagnostics = msg.d || {};
    S.dirty = true;
  } else if (msg.t === 'map') {
    S.map = msg.d;
    S.scan = { running: false };
    S.dirty = true;
  } else if (msg.t === 'scan') {
    S.scan = msg.d || S.scan;
    S.dirty = true;
  } else if (msg.t === 'toast') {
    toast(msg.msg, msg.level);
  }
}

function updateBridgeChip() {
  const el = $('#chipBridge');
  const online = S.bridge.mqtt && S.bridge.state === 'online';
  el.textContent = 'Zigbee2MQTT' + (S.bridge.version ? ' ' + S.bridge.version : '');
  el.className = 'chip ' + (online ? 'ok' : S.bridge.mqtt ? 'warn' : 'err');
}

function toast(msg, level) {
  const t = document.createElement('div');
  t.className = 'toast' + (level === 'error' ? ' error' : '');
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), 5000);
}

// Problem patterns – where issues come from
const PROBLEM_PATTERNS = [
  { re: /MAC_NO_ACK|no ack|NoACK|NO_ACK/i, cat: 'MAC_NO_ACK', label: 'Keine Bestätigung (MAC_NO_ACK)', hint: 'Gerät antwortet nicht auf Funk-Frames. Ursache oft Reichweite, Interferenzen oder leere Batterie.' },
  { re: /CHANNEL_ACCESS_FAILURE|channel access failure|MAC channel access/i, cat: 'CHANNEL_ACCESS', label: 'Kanal belegt', hint: 'Funkkanal ist gestört (WLAN, Mikrowelle, Nachbarn). Anderen Zigbee-Kanal prüfen.' },
  { re: /delivery failed|Failed to deliver|APS.*fail|Transmission failure/i, cat: 'DELIVERY', label: 'Zustellung fehlgeschlagen', hint: 'Nachricht kam beim Ziel nicht an. Routing oder Endgerät offline.' },
  { re: /routing|route error|NWK.*route|No route|route discovery/i, cat: 'ROUTING', label: 'Routing-Fehler', hint: 'Mesh-Pfad ist kaputt. Router neu platzieren oder Netz scannen.' },
  { re: /timeout|timed out|Timeout/i, cat: 'TIMEOUT', label: 'Timeout', hint: 'Antwort kam zu spät. Oft schwaches Signal oder überlasteter Router.' },
  { re: /interview|Interview failed|Failed to interview/i, cat: 'INTERVIEW', label: 'Interview-Fehler', hint: 'Gerät konnte nicht vollständig konfiguriert werden. Neu pairen.' },
  { re: /MQTT|mqtt.*error|MQTT publish/i, cat: 'MQTT', label: 'MQTT-Problem', hint: 'Kommunikation mit dem Broker. Zugangsdaten / Broker-Status prüfen.' },
  { re: /0x0000{4,}|unknown device|not found in database/i, cat: 'GHOST', label: 'Geisterknoten', hint: 'IEEE/Adresse ohne Gerät im Netz – oft alte Einträge oder Fehl-Routen.' },
  { re: /adapter|coordinator|zh:ezsp|zh:zstack|zh:deconz/i, cat: 'ADAPTER', label: 'Adapter/Coordinator', hint: 'Stick/Coordinator-Meldung. Firmware, USB-Kabel, Stromversorgung prüfen.' },
];

function categorize(line) {
  const msg = (line.msg || line.message || '') + ' ' + (line.ns || '');
  for (const p of PROBLEM_PATTERNS) if (p.re.test(msg)) return p;
  if (line.level === 'error') return { cat: 'ERROR', label: 'Error', hint: 'Allgemeiner Fehler – Details in der Meldung.' };
  if (line.level === 'warning') return { cat: 'WARNING', label: 'Warning', hint: 'Warnung – beobachten.' };
  return null;
}

function extractDevice(line) {
  const msg = line.msg || line.message || '';
  const m = msg.match(/\b(0x[0-9a-fA-F]{16})\b/) || msg.match(/\b([\w.-]{3,})\b/);
  return m ? m[1] : null;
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

$('#fQ')?.addEventListener('input', () => { S.filter.q = ($('#fQ').value || '').toLowerCase(); S.dirty = true; });
$('#fCat')?.addEventListener('change', () => { S.filter.cat = $('#fCat').value; S.dirty = true; });
$('#fGroup')?.addEventListener('change', () => { S.filter.group = $('#fGroup').checked; S.dirty = true; });
$('#fLevel')?.addEventListener('change', async () => {
  const v = $('#fLevel').value;
  if (!v) return;
  try {
    await fetch('api/loglevel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ level: v }) });
    toast('Log-Level auf ' + v + ' gesetzt');
  } catch (e) { toast('Log-Level setzen fehlgeschlagen', 'error'); }
});
$('#bPause')?.addEventListener('click', () => {
  S.paused = !S.paused;
  $('#bPause').textContent = S.paused ? 'Weiter' : 'Pause';
});
$('#bClear')?.addEventListener('click', () => { S.logs = []; S.dirty = true; });
$('#bExport')?.addEventListener('click', () => {
  const text = S.logs.map(l => `[${new Date(l.ts).toISOString()}] ${l.level}: ${l.ns ? l.ns + ': ' : ''}${l.msg || l.message || ''}`).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = 'z2m-debug-log.txt';
  a.click();
});

$('#bScan')?.addEventListener('click', async () => {
  try {
    const r = await fetch('api/scan', { method: 'POST' });
    const j = await r.json();
    if (!j.ok) toast(j.error || 'Scan fehlgeschlagen', 'error');
    else { S.scan = { running: true }; S.dirty = true; }
  } catch (e) { toast('Scan fehlgeschlagen', 'error'); }
});

$('#dQ')?.addEventListener('input', () => { S.dirty = true; });
$('#tQ')?.addEventListener('input', () => { S.dirty = true; });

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
  S.logs = parseImportedLog(text);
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
    if (m) out.push({ ts: Date.parse(m[1].replace(' ', 'T')) || Date.now(), level: m[2].toLowerCase(), ns: m[3] || '', msg: m[4] || '' });
    else if (line.trim()) out.push({ ts: Date.now(), level: 'info', ns: '', msg: line });
  }
  return out;
}

function renderAll() {
  renderDiagnostics();
  if (S.tab === 'overview') renderOverview();
  if (S.tab === 'log') renderLog();
  if (S.tab === 'devices') renderDevices();
  if (S.tab === 'map') renderMap();
  if (S.tab === 'traffic') renderTraffic();
  renderScan();
}

function renderOverview() {
  const problems = S.logs.filter(l => categorize(l));
  const byMin = {};
  for (const l of problems) {
    const key = new Date(l.ts).toISOString().slice(0, 16);
    byMin[key] = (byMin[key] || 0) + 1;
  }
  const kpis = $('#kpis');
  if (kpis) {
    const errs = S.logs.filter(l => l.level === 'error').length;
    const warns = S.logs.filter(l => l.level === 'warning').length;
    const devCount = Object.keys(S.devices).length;
    kpis.innerHTML = `
      <div class="kpi"><div class="n" style="color:var(--err)">${errs}</div><div class="l">Errors</div></div>
      <div class="kpi"><div class="n" style="color:var(--warn)">${warns}</div><div class="l">Warnings</div></div>
      <div class="kpi"><div class="n">${problems.length}</div><div class="l">Erkannte Probleme</div></div>
      <div class="kpi"><div class="n">${devCount}</div><div class="l">Geräte</div></div>
    `;
  }
  const chart = $('#chart');
  if (chart) {
    const keys = Object.keys(byMin).sort().slice(-40);
    const max = Math.max(1, ...keys.map(k => byMin[k]));
    chart.innerHTML = keys.length
      ? `<div style="display:flex;align-items:flex-end;gap:2px;height:90px">${keys.map(k => `<div title="${esc(k)}: ${byMin[k]}" style="flex:1;background:var(--err);opacity:.85;height:${(byMin[k]/max*100)}%;min-width:3px;border-radius:2px 2px 0 0"></div>`).join('')}</div>`
      : '<p class="empty">Noch keine Probleme im Puffer</p>';
  }
  const topdev = $('#topdev');
  if (topdev) {
    const counts = {};
    for (const l of problems) {
      const d = extractDevice(l);
      if (d) counts[d] = (counts[d] || 0) + 1;
    }
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 12);
    topdev.innerHTML = sorted.length
      ? `<table><thead><tr><th>Gerät / IEEE</th><th>Meldungen</th></tr></thead><tbody>${sorted.map(([n, c]) => `<tr><td class="dev">${esc(n)}</td><td><b>${c}</b></td></tr>`).join('')}</tbody></table>`
      : '<p class="empty">Keine gerätebezogenen Probleme</p>';
  }
  const cats = $('#cats');
  if (cats) {
    const byCat = {};
    for (const l of problems) {
      const p = categorize(l);
      if (!p) continue;
      if (!byCat[p.cat]) byCat[p.cat] = { label: p.label, hint: p.hint, n: 0 };
      byCat[p.cat].n++;
    }
    const entries = Object.values(byCat).sort((a, b) => b.n - a.n);
    cats.innerHTML = entries.length
      ? entries.map(e => `<div style="padding:10px 0;border-bottom:1px solid var(--line)"><div style="display:flex;justify-content:space-between;gap:8px"><strong>${esc(e.label)}</strong><b>${e.n}</b></div><div style="color:var(--muted);font-size:12.5px;margin-top:4px">${esc(e.hint)}</div></div>`).join('')
      : '<p class="empty">Keine klassifizierten Probleme</p>';
  }
}

function renderLog() {
  const box = $('#logbox');
  if (!box) return;
  let lines = S.logs.filter(l => S.filter.levels.has(l.level));
  if (S.filter.q) {
    const q = S.filter.q;
    lines = lines.filter(l => ((l.msg || '') + (l.ns || '') + (l.level || '')).toLowerCase().includes(q));
  }
  if (S.filter.cat) {
    lines = lines.filter(l => {
      const p = categorize(l);
      return p && p.cat === S.filter.cat;
    });
  }
  let display;
  if (S.filter.group) {
    const grouped = [];
    let prev = null;
    for (const l of lines) {
      const key = l.level + '|' + (l.ns || '') + '|' + (l.msg || '');
      if (prev && prev.key === key) { prev.cnt++; prev.line = l; }
      else { prev = { key, line: l, cnt: 1 }; grouped.push(prev); }
    }
    display = grouped;
  } else {
    display = lines.map(l => ({ line: l, cnt: 1 }));
  }
  const html = display.slice(-600).map(({ line: l, cnt }) => {
    const p = categorize(l);
    const cls = 'row lv-' + l.level + (p ? ' problem' : '');
    const ts = l.ts ? new Date(l.ts).toLocaleTimeString() : '';
    const tag = p ? `<span class="tag" title="${esc(p.hint)}">[${esc(p.label)}]</span>` : '';
    return `<div class="${cls}" title="${esc(p ? p.hint : '')}"><time>${esc(ts)}</time><span class="lv">${esc(l.level)}</span><span class="ns">${esc(l.ns || '')}</span><span class="msg">${esc(l.msg || '')}${tag}</span>${cnt > 1 ? `<span class="cnt">×${cnt}</span>` : ''}</div>`;
  }).join('');
  box.innerHTML = html || '<p class="empty">' + esc(logEmptyMessage()) + '</p>';
  box.scrollTop = box.scrollHeight;
  const stat = $('#logstat');
  if (stat) stat.textContent = `${display.length} Einträge · Puffer ${S.logs.length}`;
  const sel = $('#fCat');
  if (sel && !sel.dataset.ready) {
    sel.innerHTML = '<option value="">Alle Kategorien</option>' + PROBLEM_PATTERNS.map(p => `<option value="${p.cat}">${p.label}</option>`).join('');
    sel.dataset.ready = '1';
  }
}

function renderDevices() {
  const q = ($('#dQ')?.value || '').toLowerCase();
  let list = Object.values(S.devices);
  if (q) list = list.filter(d => ((d.name || '') + (d.ieee || '') + (d.model || '')).toLowerCase().includes(q));
  list.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const tbody = $('#dtable');
  if (!tbody) return;
  tbody.innerHTML = `<thead><tr><th>Name</th><th>IEEE</th><th>LQI</th><th>Typ</th><th>Online</th><th>Modell</th></tr></thead><tbody>${list.map(d => {
    const live = S.live[d.name] || {};
    const lqi = live.lqi ?? '–';
    const online = live.online === false ? 'offline' : (live.online ? 'online' : '–');
    return `<tr><td class="dev">${esc(d.name || '')}</td><td>${esc(d.ieee || '')}</td><td>${lqi}</td><td>${esc(d.type || '')}</td><td>${online}</td><td>${esc(d.model || '')}</td></tr>`;
  }).join('')}</tbody>`;
  const info = $('#dInfo');
  if (info) info.textContent = `${list.length} Geräte`;
}

function renderMap() {
  const svg = $('#mapSvg');
  const vp = $('#vp');
  const msg = $('#mapmsg');
  if (!svg || !vp) return;
  const nodes = (S.map && S.map.nodes) || [];
  const links = (S.map && S.map.links) || [];
  if (!nodes.length) {
    if (msg) msg.innerHTML = '<div>Noch keine Karte. „Karte scannen“ starten – erzeugt Funkverkehr, in großen Netzen mehrere Minuten.</div>';
    vp.innerHTML = '';
    return;
  }
  if (msg) msg.innerHTML = '';
  const maxLqi = parseInt($('#mLqi')?.value || '255', 10);
  const showLabels = $('#mLabels')?.checked !== false;
  const cx = 400, cy = 300, r = 240;
  const n = nodes.length;
  const positions = {};
  nodes.forEach((node, i) => {
    const a = (i / Math.max(n, 1)) * Math.PI * 2 - Math.PI / 2;
    positions[node.ieee] = { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), node };
  });
  let html = '';
  for (const l of links) {
    const a = positions[l.s];
    const b = positions[l.t];
    if (!a || !b) continue;
    const lqi = l.lqi ?? 100;
    if (lqi > maxLqi) continue;
    const col = lqi > 200 ? 'hsl(140 70% 45%)' : lqi > 100 ? 'hsl(45 80% 50%)' : 'hsl(0 72% 55%)';
    html += `<line class="link" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${col}" stroke-width="${1.2 + lqi / 90}" opacity=".9" />`;
  }
  for (const [id, p] of Object.entries(positions)) {
    const d = p.node;
    const type = (d.type || '').toLowerCase();
    const live = S.live[d.name] || {};
    const offline = live.online === false;
    const ghost = String(id || '').startsWith('0x000');
    const cls = 'node ' + (type.includes('coord') ? 'coord' : type.includes('router') ? 'router' : 'end') + (offline ? ' off' : '') + (ghost ? ' ghost' : '');
    const shape = type.includes('coord')
      ? `<rect class="shape" x="-9" y="-9" width="18" height="18" rx="2" fill="#5cc8ff"/>`
      : type.includes('router')
        ? `<circle class="shape" r="8" fill="#4cd4a0"/>`
        : `<circle class="shape" r="5" fill="#7ea6ff"/>`;
    const label = showLabels ? `<text y="20" text-anchor="middle">${esc((d.name || id || '').slice(0, 18))}</text>` : '';
    html += `<g class="${cls}" transform="translate(${p.x},${p.y})">${shape}${label}</g>`;
  }
  vp.innerHTML = html;
  svg.setAttribute('viewBox', '0 0 800 600');
}


function renderTraffic() {
  const q = ($('#tQ')?.value || '').trim().toLowerCase();
  const entries = Object.entries(S.traffic || {}).filter(([name]) => !q || name.toLowerCase().includes(q));
  entries.sort((a, b) => (b[1].msgs || 0) - (a[1].msgs || 0));
  const top = $('#topTalkers');
  const table = $('#ttable');
  const problems = entries.filter(([, v]) => Object.values(v.problems || {}).some(n => n > 0));
  const info = $('#tInfo');
  if (info) info.textContent = entries.length + ' Geräte · ' + ((S.diagnostics || {}).mqtt_received || 0) + ' MQTT-Nachrichten empfangen';
  if (top) top.innerHTML = entries.length ? '<table><thead><tr><th>Gerät</th><th>Nachrichten</th><th>Daten</th></tr></thead><tbody>' + entries.slice(0,12).map(([name,v]) => '<tr><td class="dev">' + esc(name) + '</td><td><b>' + (v.msgs || 0) + '</b></td><td>' + formatBytes(v.bytes || 0) + '</td></tr>').join('') + '</tbody></table>' : '<p class="empty">Noch keine Gerätetelegramme empfangen</p>';
  const prob = $('#probDevs');
  if (prob) prob.innerHTML = problems.length ? '<table><thead><tr><th>Gerät</th><th>Probleme</th></tr></thead><tbody>' + problems.slice(0,12).map(([name,v]) => '<tr><td class="dev">' + esc(name) + '</td><td>' + Object.entries(v.problems || {}).map(([k,n]) => esc(k) + ': ' + n).join('<br>') + '</td></tr>').join('') + '</tbody></table>' : '<p class="empty">Noch keine gerätebezogenen Probleme erkannt</p>';
  if (table) table.innerHTML = '<thead><tr><th>Gerät</th><th>Nachrichten</th><th>Datenmenge</th><th>Zuletzt</th><th>Payload-Felder</th></tr></thead><tbody>' + entries.map(([name,v]) => '<tr><td class="dev">' + esc(name) + '</td><td>' + (v.msgs || 0) + '</td><td>' + formatBytes(v.bytes || 0) + '</td><td>' + (v.last_ts ? new Date(v.last_ts).toLocaleTimeString() : '–') + '</td><td>' + Object.entries(v.keys || {}).map(([k,n]) => esc(k) + ' (' + n + ')').join(', ') + '</td></tr>').join('') + '</tbody>';
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function logEmptyMessage() {
  const d = S.diagnostics || {};
  if (!d.mqtt_connected || !d.mqtt_subscribed) return 'Warte auf MQTT-Verbindung bzw. bestätigtes Topic-Abonnement …';
  if (!d.mqtt_received) return 'MQTT ist verbunden, aber es kommen noch keine Nachrichten an. MQTT-Broker und Zigbee2MQTT-Basis-Topic prüfen.';
  if (!d.log_topic_messages) return 'MQTT-Nachrichten kommen an, aber noch keine Meldung auf ' + 'zigbee2mqtt/bridge/logging' + '. Prüfe das Basis-Topic in den Add-on-Einstellungen.';
  if (!d.log_events) return 'Das Logging-Topic wurde empfangen, aber es enthält keine auswertbaren JSON-Logeinträge.';
  return 'Keine sichtbaren Zeilen. Filter prüfen oder den Log-Puffer erneut füllen lassen.';
}

function renderDiagnostics() {
  const card = $('#diagCard');
  if (!card) return;
  const d = S.diagnostics || {};
  const status = $('#diagConnection');
  const info = $('#diagInfo');
  const hint = $('#diagHint');
  if (status) {
    status.textContent = d.mqtt_subscribed ? 'MQTT-Abonnement aktiv' : (d.mqtt_connected ? 'MQTT verbunden · Abonnement offen' : 'MQTT nicht verbunden');
    status.className = 'chip ' + (d.mqtt_subscribed ? 'ok' : d.mqtt_connected ? 'warn' : 'err');
  }
  const stats = [
    ['MQTT-Nachrichten', d.mqtt_received || 0],
    ['bridge/logging', d.log_topic_messages || 0],
    ['Log-Einträge', d.log_events || 0],
    ['Ungültige Payloads', d.malformed_log_messages || 0]
  ];
  if (info) info.innerHTML = stats.map(([label, value]) => '<div class="diag-stat"><span>' + esc(label) + '</span><b>' + value + '</b></div>').join('');
  if (hint) {
    const last = d.last_mqtt_topic ? 'Letztes MQTT-Topic: ' + d.last_mqtt_topic : 'Noch kein MQTT-Topic empfangen.';
    hint.textContent = logEmptyMessage() + ' ' + last;
  }
}

function renderScan() {
  const el = $('#scanInfo');
  if (!el) return;
  el.textContent = S.scan.running ? 'Scan läuft…' : '';
}

function initMapEvents() {
  $('#bFit')?.addEventListener('click', () => { S.dirty = true; });
  $('#mLqi')?.addEventListener('input', () => { $('#mLqiV').textContent = $('#mLqi').value; S.dirty = true; });
  $('#mLabels')?.addEventListener('change', () => { S.dirty = true; });
}

function init() {
  buildLevelToggles();
  initMapEvents();
  setInterval(() => {
    if (S.dirty) { S.dirty = false; renderAll(); }
    else if (S.tab === 'map' || S.scan.running) renderScan();
  }, 400);
  connect();
}
init();
