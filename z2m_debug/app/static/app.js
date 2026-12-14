'use strict';
/* Z2M Debug Studio – Oberfläche. Alle URLs relativ (Ingress). */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const S = {
  tab: 'overview',
  logs: [],
  events: [],
  devices: {},
  live: {},
  traffic: {},
  diagnostics: {},
  map: null,
  mapView: { x: 0, y: 0, k: 1, fitted: false },
  mapPositions: {},
  mapSearch: '',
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
    S.events = msg.events || [];
    S.devices = msg.devices || {};
    S.live = msg.live || {};
    S.map = msg.map;
    S.bridge = msg.bridge || S.bridge;
    S.scan = msg.scan || { running: false };
    S.traffic = msg.traffic || {};
    S.diagnostics = msg.diagnostics || {};
    updateBridgeChip();
    S.dirty = true;
  } else if (msg.t === 'log') {
    if (!S.paused) {
      S.logs.push(msg.e);
      if (S.logs.length > 20000) S.logs.shift();
      S.dirty = true;
    }
  } else if (msg.t === 'event') {
    if (msg.e) {
      S.events.push(msg.e);
      if (S.events.length > 5000) S.events.shift();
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
  { re: /No converter available for ['"]get['"] ['"]state['"] \(undefined\)/i, cat: 'INVALID_COMMAND', label: 'Z2M-Befehl ohne Zielgerät', hint: 'Zigbee2MQTT erhielt einen get-state-Befehl ohne gültiges Ziel oder Gerät. Quelle des Befehls suchen; das ist kein Nachweis für einen defekten Zigbee-Knoten.' },
  { re: /MAC_NO_ACK|no ack|NoACK|NO_ACK|NWK_NO_ROUTE/i, cat: 'MAC_NO_ACK', label: 'Keine Funkbestätigung', hint: 'Keine Bestätigung vom Zielgerät. Reichweite, Störungen, Batterie und Mesh-Router prüfen.' },
  { re: /CHANNEL_ACCESS_FAILURE|channel access failure|MAC channel access|CCA failure/i, cat: 'CHANNEL_ACCESS', label: 'Funkkanal belegt', hint: 'Der Funkkanal ist gestört oder belegt. WLAN-Kanalabstand und Zigbee-Kanal prüfen.' },
  { re: /delivery failed|Failed to deliver|APS.*fail|Transmission failure| transmit.*fail/i, cat: 'DELIVERY', label: 'Zustellung fehlgeschlagen', hint: 'Nachricht konnte nicht zugestellt werden. Zielgerät, Route und Signalqualität prüfen.' },
  { re: /ROUTE_ERROR_ADDRESS_CONFLICT|address.?conflict/i, cat: 'ADDRESS_CONFLICT', label: 'Zigbee-Adresskonflikt', hint: 'Der Coordinator meldet einen Konflikt bei einer Zigbee-Netzwerkadresse. Das ist ein Hinweis auf ein Routing-/Adressproblem, aber kein sicherer Beweis für zwei physisch doppelte Geräte.' },
  { re: /ROUTE_ERROR_[A-Z_]+|routing|route[_ ]error|NWK.*route|No route|route discovery|many-to-one/i, cat: 'ROUTING', label: 'Routing-Fehler', hint: 'Der Mesh-Pfad ist fehlgeschlagen oder nicht verfügbar. Router, Funkqualität und wiederholte Routenfehler prüfen.' },
  { re: /Failed to execute LQI|LQI.*(?:failed|error)|(?:failed|error).*LQI/i, cat: 'MAP_SCAN', label: 'Netzwerkkarte / LQI-Abfrage', hint: 'Eine LQI-/Nachbarabfrage für dieses Gerät ist fehlgeschlagen. Das ist zunächst ein Fehler der Mesh-Erfassung und nicht automatisch ein Ausfall der normalen Gerätesteuerung.' },
  { re: /Device .{0,100} left the network|device_left|left the network/i, cat: 'DEVICE_LEFT', label: 'Gerät hat Netzwerk verlassen', hint: 'Das Gerät hat das Zigbee-Netz verlassen. Mit späteren Join-Ereignissen und dem Zeitpunkt der erneuten Anmeldung vergleichen.' },
  { re: /\btimeout\b|\btimed out\b|request.{0,50}\btimeout\b|watchdog/i, cat: 'TIMEOUT', label: 'Timeout', hint: 'Eine erwartete Antwort blieb aus. Funkverbindung, Router und Auslastung prüfen.' },
  { re: /failed to interview|interview.{0,60}\bfailed\b|\binterview failed\b|\bfailed.{0,30}\binterview\b|configure.{0,60}\bfailed\b|bind.{0,60}\bfailed\b|reporting.{0,60}\bfailed\b/i, cat: 'INTERVIEW', label: 'Interview / Gerätekonfiguration fehlgeschlagen', hint: 'Ein Interview, Bind oder Reporting-Schritt ist fehlgeschlagen. Erfolgreiche Interviews werden nicht als Problem gezählt.' },
  { re: /MQTT.*(error|fail|disconnect|not connected|not authorized)|(?:not connected|connection lost|publish failed).*MQTT/i, cat: 'MQTT', label: 'MQTT-Verbindungsfehler', hint: 'Nur echte Verbindungs-, Berechtigungs- oder Publish-Fehler. Normale MQTT-Nachrichten sind kein Fehler.' },
  { re: /\bunknown (?:device|node|ieee)\b|\bdevice (?:not found|not in database|not registered|is not registered)\b|\bnot found in database\b|\bno device with (?:ieee|address)\b|device.{0,40}not interviewed/i, cat: 'GHOST', label: 'Unbekanntes / nicht registriertes Gerät', hint: 'Zigbee2MQTT meldet ausdrücklich ein unbekanntes oder nicht registriertes Gerät. Eine gültige IEEE-Adresse mit führenden Nullen allein ist kein Geistergerät.' },
  { re: /(?:adapter|coordinator).*(?:error|fail|disconnect|not responding)|(?:failed to start|failed to connect).*adapter|ASH.*(?:error|fail)|NCP.*(?:error|fail)/i, cat: 'ADAPTER', label: 'Adapter / Coordinator', hint: 'Coordinator, Firmware, USB-Verbindung und Stromversorgung prüfen.' },
  { re: /serial port|cannot open.*port|failed to open.*port|permission denied|ENOENT|EACCES/i, cat: 'SERIAL', label: 'Serieller Port / USB', hint: 'Seriellen Port, Gerätepfad und Zugriffsrechte prüfen.' },
  { re: /database.*(locked|malformed|corrupt)|sqlite|database.*error|failed to.*database/i, cat: 'DATABASE', label: 'Datenbankfehler', hint: 'Zigbee2MQTT-Datenbank oder Dateisystem prüfen und vor Änderungen sichern.' },
  { re: /configuration.*(invalid|error)|validation error|invalid.*config|yaml|schema/i, cat: 'CONFIG', label: 'Konfigurationsfehler', hint: 'Zigbee2MQTT-Konfiguration und Schema-Validierung prüfen.' },
  { re: /unsupported|not supported|no converter|no exposes|failed to load.*definition/i, cat: 'UNSUPPORTED', label: 'Nicht unterstütztes Gerät / Feature', hint: 'Gerätedefinition, Converter und Zigbee2MQTT-Unterstützung prüfen.' },
  { re: /(?:OTA|firmware(?: update)?|image block|firmware upgrade).{0,120}(?:failed|failure|error|aborted|timeout|timed out|unsuccessful)|(?:failed|failure|error|aborted|timeout|timed out|unsuccessful).{0,120}(?:OTA|firmware(?: update)?|image block|firmware upgrade)/i, cat: 'OTA', label: 'Firmware / OTA', hint: 'Ein Firmware-/OTA-Vorgang ist fehlgeschlagen oder wurde abgebrochen. Originalmeldung und Gerätezustand prüfen.' },
  { re: /authentication|not authorized|unauthorized|bad username|bad password|access denied/i, cat: 'AUTH', label: 'Authentifizierung / Berechtigung', hint: 'Zugangsdaten und Berechtigungen prüfen.' },
];

function categorize(line) {
  const raw = String(line.msg || line.message || '');
  // State-/Discovery-Payloads sind Telemetrie, keine Logfehler. Feldnamen wie
  // occupancy_timeout oder eine IEEE-Adresse 0x0000... dürfen nicht zählen.
  if (/^z2m:mqtt:\s*MQTT publish:\s*topic\b/i.test(raw.trim())) return null;
  const msg = raw + ' ' + (line.ns || '');
  for (const p of PROBLEM_PATTERNS) if (p.re.test(msg)) return p;
  if (['error', 'fatal', 'critical'].includes(String(line.level || '').toLowerCase())) return { cat: 'ERROR', label: 'Sonstiger Fehler', hint: 'Nicht automatisch zugeordneter Fehler. Originalmeldung öffnen und prüfen.' };
  if (['warning', 'warn'].includes(String(line.level || '').toLowerCase())) return { cat: 'WARNING', label: 'Sonstige Warnung', hint: 'Nicht automatisch zugeordnete Warnung. Originalmeldung öffnen und prüfen.' };
  return null;
}

function deviceName(identifier) {
  const value = String(identifier || '').trim();
  if (!value) return 'Nicht zugeordnet';
  const lower = value.toLowerCase();
  const match = Object.values(S.devices || {}).find(d =>
    String(d.ieee || '').toLowerCase() === lower ||
    String(d.name || '').toLowerCase() === lower
  );
  if (match && match.name) return match.name;
  const liveName = Object.keys(S.live || {}).find(name => name.toLowerCase() === lower);
  if (liveName) return liveName;
  if (/^0x[0-9a-f]{16}$/i.test(value)) return 'Unbekanntes Gerät · ' + value.slice(-6);
  return value;
}

function problemDeviceNames(line) {
  const msg = String(line.msg || line.message || '');
  const refs = (Array.isArray(line.devices) ? line.devices : []).filter(ref =>
    /^0x[0-9a-f]{16}$/i.test(String(ref)) ||
    Object.values(S.devices || {}).some(d => String(d.name || '').toLowerCase() === String(ref).toLowerCase())
  );
  refs.push(...(msg.match(/\b0x[0-9a-fA-F]{16}\b/g) || []));
  const nwkRefs = new Set([...msg.matchAll(/(?:for\s+["']?(\d{1,5})["']?|target["']?\s*[:=]\s*["']?(\d{1,5}))/gi)].map(m => m[1] || m[2]));
  for (const d of Object.values(S.devices || {})) {
    if (d.name && msg.toLowerCase().includes(String(d.name).toLowerCase())) refs.push(d.name);
    if (d.nwk != null && nwkRefs.has(String(d.nwk))) refs.push(d.name);
  }
  return [...new Set(refs.map(deviceName).filter(name =>
    name && !/^0x[0-9a-f]{16}$/i.test(name) && Object.values(S.devices || {}).some(d => d.name === name)
  ))];
}

function extractDevice(line) {
  return problemDeviceNames(line)[0] || null;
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
$('#cats')?.addEventListener('click', event => {
  const button = event.target.closest('[data-log-category]');
  if (!button) return;
  const category = button.dataset.logCategory;
  S.filter.cat = category;
  S.filter.levels = new Set(['error','warning','warn','fatal','critical','info','debug']);
  S.filter.q = '';
  if ($('#fCat')) $('#fCat').value = category;
  if ($('#fQ')) $('#fQ').value = '';
  if ($('#fGroup')) $('#fGroup').checked = false;
  S.filter.group = false;  $$('.tabbtn').forEach(b => b.classList.toggle('on', b.dataset.tab === 'log'));
  $$('.tab').forEach(t => t.classList.toggle('on', t.id === 'tab-log'));
  S.tab = 'log';
  S.dirty = true;
});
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
$('#bExpertMarkdown')?.addEventListener('click',()=>{const r=buildExpertBundle();downloadText('z2m-ki-expertenbericht.md',r.markdown,'text/markdown;charset=utf-8');});
$('#bExpertJson')?.addEventListener('click',()=>{const r=buildExpertBundle();downloadText('z2m-ki-diagnose-daten.json',JSON.stringify(r.bundle,null,2),'application/json;charset=utf-8');});

$('#bExport')?.addEventListener('click', () => {
  const text = S.logs.map(l => `[${new Date(l.ts).toISOString()}] ${l.level}: ${l.ns ? l.ns + ': ' : ''}${l.msg || l.message || ''}`).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = 'z2m-debug-log.txt';
  a.click();
});

$('#bScan')?.addEventListener('click', async () => {
  try {
    const r = await fetch('api/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ routes: $('#mRoutes')?.checked !== false }) });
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
  renderConflictAnalysis();
  renderPathAnalysis();
  renderHealthChecks();
  renderDiagnostics();
  if (S.tab === 'overview') renderOverview();
  if (S.tab === 'log') renderLog();
  if (S.tab === 'devices') renderDevices();
  if (S.tab === 'map') renderMap();
  if (S.tab === 'traffic') renderTraffic();
  renderScan();
}

function renderHealthChecks() {
  const box = $('#healthAnalysis');
  if (!box) return;
  const items = [];
  for (const d of Object.values(S.devices || {})) {
    const live = S.live[d.name] || S.live[d.ieee] || {};
    const battery = live.batt == null ? NaN : Number(live.batt);
    if (Number.isFinite(battery) && battery <= 10) items.push({title:d.name,text:'Batterie kritisch: '+battery+' %',detail:'Batterie prüfen/ersetzen; Messwert stammt aus dem letzten Geräte-Payload.'});
    if (live.online === false) items.push({title:d.name,text:'Gerät als offline gemeldet',detail:'Verfügbarkeit prüfen und letzte Meldung mit Router-/Signalqualität vergleichen.'});
    if (d.supported === false) items.push({title:d.name,text:'Zigbee2MQTT unterstützt dieses Modell nicht',detail:[d.vendor,d.model].filter(Boolean).join(' · ')+' · Gerätespezifische Funktionen können fehlen oder fehlschlagen.'});
    if (d.interview && String(d.interview).toUpperCase() !== 'SUCCESSFUL' && !String(d.type || '').toLowerCase().includes('greenpower')) {
      items.push({title:d.name,text:'Interview nicht erfolgreich: '+d.interview,detail:'Geräteinformationen und Interview-Log prüfen. Nicht sofort löschen oder neu anlernen.'});
    }
  }
  const problemCounts = {};
  for (const line of S.logs) {
    const p = categorize(line); if (!p) continue;
    for (const name of problemDeviceNames(line)) {
      const row = problemCounts[name] || {count:0,cats:{}};
      row.count++; row.cats[p.label] = (row.cats[p.label] || 0) + 1; problemCounts[name] = row;
    }
  }
  for (const [name,row] of Object.entries(problemCounts).sort((a,b)=>b[1].count-a[1].count).slice(0,5)) {
    const kinds = Object.entries(row.cats).sort((a,b)=>b[1]-a[1]).slice(0,3).map(([k,v])=>k+': '+v).join(' · ');
    items.push({title:name,text:row.count+' zugeordnete Problemereignisse',detail:kinds+' · Zuordnung über IEEE, Namen oder NWK; kein Defektnachweis.'});
  }
  box.innerHTML = items.length ? items.slice(0,12).map(x=>'<div class="problem-device"><strong>'+esc(x.title)+'</strong><span>'+esc(x.text)+'</span><small class="muted">'+esc(x.detail)+'</small></div>').join('') : '<p class="empty">Keine kritischen Batterie-/Offline-Hinweise und keine zuordenbaren Fehler im aktuellen Puffer.</p>';
  box.innerHTML += '<p class="muted">Die Hinweise sind Messwerte und Untersuchungsansätze, keine automatische Defektdiagnose.</p>';
}

function buildPathForensics() {
  const nodes=(S.map&&S.map.nodes)||[], links=(S.map&&S.map.links)||[];
  const byId=new Map(nodes.map(n=>[String(n.ieee||'').toLowerCase(),n]));
  const root=nodes.find(n=>String(n.type||'').toLowerCase().includes('coordinator'));
  const rootId=root?String(root.ieee||'').toLowerCase():null;
  const adj=new Map(nodes.map(n=>[String(n.ieee||'').toLowerCase(),[]]));
  for(const l of links){const a=String(l.s||'').toLowerCase(),b=String(l.t||'').toLowerCase();if(!adj.has(a)||!adj.has(b))continue;const edge={lqi:Number(l.lqi??0),routes:Array.isArray(l.routes)?l.routes:[]};adj.get(a).push({id:b,edge});adj.get(b).push({id:a,edge});}
  const problems=S.logs.map(line=>({line,p:categorize(line)})).filter(x=>x.p), map=new Map();let unassigned=0;
  for(const row of problems){const names=problemDeviceNames(row.line);if(!names.length){unassigned++;continue;}for(const name of names){const dev=Object.values(S.devices||{}).find(d=>d.name===name),id=String(dev?.ieee||'').toLowerCase();const e=map.get(name)||{name,dev,id,count:0,cats:{}};e.count++;e.cats[row.p.label]=(e.cats[row.p.label]||0)+1;map.set(name,e);}}
  function path(start){if(!rootId||!adj.has(start)||!adj.has(rootId))return null;const q=[start],prev=new Map([[start,null]]);while(q.length){const id=q.shift();if(id===rootId)break;for(const e of (adj.get(id)||[]).slice().sort((x,y)=>y.edge.lqi-x.edge.lqi)){if(!prev.has(e.id))prev.set(e.id,id),q.push(e.id);}}if(!prev.has(rootId))return null;const ids=[];let cur=rootId;while(cur!=null){ids.push(cur);cur=prev.get(cur);}return ids.reverse();}
  const ranked=[...map.values()].sort((a,b)=>b.count-a.count).slice(0,12);for(const d of ranked)d.path=d.id?path(d.id):null;
  const shared=new Map();for(const d of ranked){if(!d.path)continue;for(const id of d.path.slice(1,-1)){const n=byId.get(id);if(!n||!String(n.type||'').toLowerCase().includes('router'))continue;const e=shared.get(id)||{node:n,devices:[],errors:0};e.devices.push(d.name);e.errors+=d.count;shared.set(id,e);}}
  const sharedRouters=[...shared.values()].filter(x=>x.devices.length>1).sort((a,b)=>b.devices.length-a.devices.length||b.errors-a.errors);
  return {nodes,links,root,ranked,sharedRouters,unassigned,problemCount:problems.length,routeEntries:links.reduce((n,l)=>n+(Array.isArray(l.routes)?l.routes.length:0),0)};
}

function renderPathAnalysis(){
  const box=$('#pathAnalysis');if(!box)return;const a=buildPathForensics();
  if(!a.problemCount){box.innerHTML='<p class="empty">Noch keine erkannten Problemereignisse im Log-Puffer.</p>';return;}
  const pathHtml=d=>!d.path?'<span class="muted">Kein Pfad aus der aktuellen Netzwerkkarte ableitbar – bitte Netzwerk-Scan ausführen.</span>':d.path.map((id,i)=>(i?' <span class="path-arrow">→</span> ':'')+'<b>'+esc(a.nodes.find(n=>String(n.ieee||'').toLowerCase()===id)?.name||deviceName(id))+'</b>').join('');
  box.innerHTML='<div class="path-meta"><span><b>'+a.problemCount+'</b> Problemereignisse</span><span><b>'+a.ranked.length+'</b> zuordenbare Geräte</span><span><b>'+a.routeEntries+'</b> Routingtabellen-Einträge</span><span><b>'+a.unassigned+'</b> nicht zuordenbar</span></div>'+
    '<h3>Top-Geräte nach Problemereignissen</h3>'+(a.ranked.length?a.ranked.slice(0,8).map(d=>'<article class="path-device"><div class="path-device-head"><strong>'+esc(d.name)+'</strong><b>'+d.count+' Probleme</b></div><small>'+esc(Object.entries(d.cats).map(([k,v])=>k+': '+v).join(' · '))+'</small><div class="path-line">'+pathHtml(d)+'</div><small>'+esc(d.dev?.model||'Modell unbekannt')+' · '+esc(d.dev?.ieee||'IEEE unbekannt')+' · NWK '+esc(d.dev?.nwk??'–')+'</small></article>').join(''):'<p class="empty">Keine Geräte zuordenbar.</p>')+
    '<h3>Gemeinsame Router / mögliche Sammelpunkte</h3>'+(a.sharedRouters.length?a.sharedRouters.slice(0,8).map(x=>'<div class="shared-router"><strong>'+esc(x.node.name||deviceName(x.node.ieee))+'</strong><span>'+x.devices.length+' Top-Geräte · '+x.errors+' Probleme</span><small>'+esc(x.devices.join(' · '))+'</small></div>').join(''):'<p class="muted">Kein gemeinsamer Router aus den aktuellen Nachbarpfaden erkennbar.</p>')+
    '<p class="path-caveat"><b>Wichtig:</b> Das sind kürzeste Pfade über Nachbarverbindungen der letzten Netzwerkkarte, keine Garantie für den tatsächlich verwendeten Funkweg. Routingtabellen werden separat exportiert, wenn verfügbar.</p>';
}

function buildExpertBundle(){
  const a=buildPathForensics(),logs=S.logs.slice().sort((x,y)=>(x.ts||0)-(y.ts||0)),cats={},devs={};let unassigned=0;
  for(const l of logs){const p=categorize(l);if(!p)continue;cats[p.label]=(cats[p.label]||0)+1;const names=problemDeviceNames(l);if(!names.length)unassigned++;for(const name of names){devs[name]||={count:0,categories:{}};devs[name].count++;devs[name].categories[p.label]=(devs[name].categories[p.label]||0)+1;}}
  const bundle={schema:'z2m-debug-studio-expert-v1',generated_at:new Date().toISOString(),scope:'Vollständiger aktuell im Add-on gespeicherter Log-Puffer; keine Historie außerhalb des Puffers.',bridge:S.bridge,diagnostics:S.diagnostics,summary:{log_entries:logs.length,problem_entries:logs.filter(l=>categorize(l)).length,unassigned_problem_entries:unassigned,problem_categories:cats,top_devices:Object.entries(devs).sort((x,y)=>y[1].count-x[1].count).slice(0,20).map(([name,v])=>({name,...v})),device_count:Object.keys(S.devices||{}).length,map_timestamp:S.map?.ts||null,map_nodes:(S.map?.nodes||[]).length,map_links:(S.map?.links||[]).length,route_table_entries:a.routeEntries,shared_router_candidates:a.sharedRouters.map(x=>({name:x.node.name,ieee:x.node.ieee,nwk:x.node.nwk,devices:x.devices,error_total:x.errors})),path_method:'Shortest path over undirected networkmap neighbor links; topology estimate, not proof of actual packet routing.'},devices:S.devices,live_state:S.live,traffic:S.traffic,network_map:S.map,logs:logs.map(l=>({timestamp:new Date(l.ts).toISOString(),ts:l.ts,level:l.level,namespace:l.ns,category:(categorize(l)||{}).label||null,devices:l.devices||[],message:l.msg||l.message||''}))};
  const md=['# Zigbee2MQTT – KI-Expertenbericht','', 'Erstellt: '+bundle.generated_at,'Z2M-Version: '+(S.bridge?.version||'unbekannt')+' · Coordinator: '+(S.bridge?.coordinator||'unbekannt')+' · Log-Level: '+(S.bridge?.log_level||'unbekannt'),'','## Analyseauftrag','Trenne Fakten, Hypothesen und Spekulation. Suche zeitliche Korrelationen, wiederkehrende Fehler, NWK-/IEEE-Konflikte, gemeinsame Router und Engpässe. Belege Aussagen mit Zeitstempeln und Originalmeldungen. Behaupte keine tatsächliche Route, wenn nur Nachbarlinks vorliegen. Empfiehl risikoarme nächste Messungen und kein vorschnelles Entfernen/Neu-Anlernen.','','## Übersicht','- Logzeilen: '+logs.length,'- Problemereignisse: '+bundle.summary.problem_entries,'- Nicht zuordenbar: '+unassigned,'- Geräte: '+bundle.summary.device_count,'- Netzwerkkarte: '+bundle.summary.map_nodes+' Knoten / '+bundle.summary.map_links+' Links','- Routingtabellen-Einträge: '+a.routeEntries,'','## Fehlerarten',...Object.entries(cats).sort((x,y)=>y[1]-x[1]).map(([k,v])=>'- '+k+': '+v),'','## Top-Geräte','| Gerät | Probleme | Fehlerarten | IEEE | NWK |','|---|---:|---|---|---|',...Object.entries(devs).sort((x,y)=>y[1].count-x[1].count).slice(0,20).map(([name,v])=>{const d=Object.values(S.devices||{}).find(x=>x.name===name)||{};return '| '+name.replace(/\|/g,'/')+' | '+v.count+' | '+Object.entries(v.categories).map(([k,n])=>k+': '+n).join(', ')+' | '+(d.ieee||'–')+' | '+(d.nwk??'–')+' |';}),'','## Gemeinsame Router',...(a.sharedRouters.length?a.sharedRouters.map(x=>'- '+(x.node.name||x.node.ieee)+' ('+x.devices.length+' Geräte): '+x.devices.join(', ')):['- Keine gemeinsamen Router aus den aktuellen Nachbarpfaden erkennbar.']),'','## Einschränkungen','- Pfade sind kürzeste Wege im ungerichteten Nachbargraphen; keine Garantie für den realen Paketweg.','- LQI allein beweist keine Fehlerursache.','- Nicht zuordenbare Fehler bleiben ausdrücklich unzugeordnet.','','## Vollständiger Log-Puffer','```text',...logs.map(l=>'['+new Date(l.ts).toISOString()+'] '+(l.level||'info').toUpperCase()+' '+(l.ns||'z2m')+': '+(l.msg||l.message||'')),'```',''].join('\n');
  return {bundle,markdown:md};
}

function downloadText(filename,content,type){const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
function renderConflictAnalysis() {
  const box = $('#conflictAnalysis');
  if (!box) return;
  const isConflict = line => /ROUTE_ERROR_ADDRESS_CONFLICT|address.?conflict/i.test(String(line.msg || line.message || ''));
  const events = S.logs.filter(isConflict).sort((a,b) => a.ts - b.ts);
  if (!events.length) {
    box.innerHTML = '<p class="empty">Im aktuellen Log-Puffer wurden keine Zigbee-Adresskonflikte erkannt.</p>';
    return;
  }

  const latest = events[events.length - 1];
  const first = events[0];
  const last24 = events.filter(e => latest.ts - e.ts <= 24 * 60 * 60 * 1000).length;
  const minutes = Math.max(0, Math.round((latest.ts - first.ts) / 60000));

  // Nur konkrete Zigbee-Topologie-/Identitätsereignisse werten. Normale
  // Status-, Sensor-, MQTT- und beliebige Logzeilen sind keine Kandidatenbelege.
  const evidenceRules = [
    { type: 'NWK-/Adressänderung', score: 6, re: /(?:network|nwk)[ _-]?(?:network[ _-]?)?address.{0,50}(?:change|changed|new|update)|(?:change|changed|updated).{0,50}(?:network|nwk)[ _-]?address|networkAddress/i },
    { type: 'Gerät meldet sich an (Announce)', score: 4, re: /device.{0,80}(?:announce|announced|joined|re-?join)|(?:announce|announced).{0,50}device|re-?join|joined.{0,40}(?:network|zigbee)|(?:network|zigbee).{0,40}joined/i },
    { type: 'Gerät verlässt das Netzwerk', score: 2, re: /device.{0,50}(?:left|leave|removed)|(?:left|leave|removed).{0,50}network/i }
  ];
  const candidates = new Map();
  const WINDOW_MS = 20000;

  for (const conflict of events) {
    for (const line of S.logs) {
      if (line === conflict || Math.abs((line.ts || 0) - (conflict.ts || 0)) > WINDOW_MS) continue;
      const msg = String(line.msg || line.message || '');
      const evidence = evidenceRules.find(rule => rule.re.test(msg));
      if (!evidence) continue;

      // Nur explizit referenzierte bekannte Geräte übernehmen, keine
      // Schlussfolgerung aus bloßer zeitlicher Nähe oder MQTT-Aktivität.
      const names = problemDeviceNames(line);
      for (const name of names) {
        const d = Object.values(S.devices || {}).find(x => x.name === name);
        const key = d?.ieee || name;
        const entry = candidates.get(key) || {
          name, device: d, score: 0, hits: 0, conflicts: new Set(),
          types: new Set(), samples: [], last: 0
        };
        entry.score += evidence.score;
        entry.hits++;
        entry.conflicts.add(conflict.ts);
        entry.types.add(evidence.type);
        entry.last = Math.max(entry.last, line.ts || 0);
        const sample = msg.slice(0, 220);
        if (entry.samples.length < 3 && !entry.samples.includes(sample)) entry.samples.push(sample);
        candidates.set(key, entry);
      }
    }
  }

  const ranked = [...candidates.values()]
    .sort((a,b) => b.score - a.score || b.conflicts.size - a.conflicts.size || b.last - a.last)
    .slice(0,5);
  const candidateHtml = ranked.length
    ? '<div class="conflict-candidates"><h3>Geräte mit konkreten Begleitereignissen <small>Hinweise, kein Schuldnachweis</small></h3>' +
      '<p class="muted">Berücksichtigt werden nur explizite Gerätebezüge zu Netzwerkadressänderungen, Announcements oder Netzwerk-Abmeldungen innerhalb von ±20 Sekunden. Allgemeine Logaktivität wird nicht gezählt.</p>' +
      ranked.map(data => {
        const d = data.device;
        return '<div class="conflict-candidate"><strong>' + esc(data.name) + '</strong>' +
          '<span>' + data.conflicts.size + ' Konflikt-Zeitfenster · ' + data.hits + ' konkrete Ereignisse</span>' +
          '<small>' + esc([...data.types].join(' · ')) + '</small>' +
          '<small>' + esc([d?.model, d?.ieee, d?.nwk != null ? 'NWK ' + d.nwk : ''].filter(Boolean).join(' · ') || 'Gerätedaten nicht vollständig') + '</small>' +
          (data.samples.length ? '<details><summary>Log-Belege anzeigen</summary>' + data.samples.map(s => '<p><code>' + esc(s) + '</code></p>').join('') + '</details>' : '') +
          '</div>';
      }).join('') + '</div>'
    : '<div class="conflict-candidates"><h3>Kein Gerät belastbar zuordenbar</h3><p>Im Umfeld der Konfliktmeldungen wurden keine expliziten Geräte-Announcements, Netzwerkadressänderungen oder Abmeldungen mit bekannter Geräteidentität gefunden. Deshalb werden keine Geräte als Kandidaten angezeigt. Das ist zuverlässiger als eine Rangliste aus beliebigen Logzeilen.</p></div>';

  box.innerHTML = `
    <div class="conflict-summary">
      <div class="conflict-stat"><b>${events.length}</b><span>Konfliktmeldungen im Puffer</span></div>
      <div class="conflict-stat"><b>${last24}</b><span>in den letzten 24 h des Puffers</span></div>
      <div class="conflict-stat"><b>${minutes}</b><span>Minuten zwischen erster und letzter Meldung</span></div>
      <div class="conflict-stat"><b>${esc(new Date(latest.ts).toLocaleTimeString())}</b><span>letztes Auftreten</span></div>
    </div>
    <div class="conflict-explain">
      <strong>Was bedeutet „ROUTE_ERROR_ADDRESS_CONFLICT for "0"“?</strong>
      <p>Der Ember-Coordinator meldet einen Zigbee-Adresskonflikt im Routing. „0“ steht hier für die Coordinator-Netzwerkadresse 0x0000. Die Meldung identifiziert kein verursachendes Endgerät und beweist allein keine doppelt vergebene Adresse.</p>
      <p><strong>Bewertung:</strong> ${ranked.length ? 'Es gibt konkrete, zeitnahe Netzwerkereignisse zu den unten genannten Geräten. Sie sind Untersuchungsansätze, keine bestätigten Verursacher.' : 'Die vorhandenen Logs reichen nicht aus, um ein Gerät seriös zuzuordnen.'}</p>
    </div>
    ${candidateHtml}
    <div class="conflict-next">
      <strong>Empfohlene nächste Schritte</strong>
      <ol>
        <li>Prüfe, ob die Konflikte weiter gehäuft auftreten. Einzelne Meldungen ohne weitere Auffälligkeiten sind noch kein Grund, Geräte zurückzusetzen.</li>
        <li>Wenn es erneut auftritt: Zigbee2MQTT vorübergehend auf <b>debug</b> stellen und den Log-Puffer direkt danach exportieren.</li>
        <li>Im Export nach den vollständigen Zeilen zu <code>ADDRESS_CONFLICT</code>, <code>announce</code>, <code>rejoin</code>, <code>network address</code> und <code>device left</code> suchen. Wichtig sind IEEE-Adresse und NWK-Adresse derselben Geräte.</li>
        <li>Erst wenn sich für dasselbe Gerät wiederholt eine widersprüchliche NWK-Zuordnung oder ein zeitgleicher Rejoin nachweisen lässt, gezielt dieses Gerät untersuchen. Nicht vorschnell Geräte löschen oder neu anlernen.</li>
      </ol>
      <button type="button" class="primary" id="conflictShowLogs">Konfliktmeldungen im Log anzeigen</button>
    </div>`;
  $('#conflictShowLogs')?.addEventListener('click', () => {
    S.filter.cat = 'ADDRESS_CONFLICT';
    S.filter.levels = new Set(['error','warning','warn','fatal','critical','info','debug']);
    S.filter.q = '';
    if ($('#fCat')) $('#fCat').value = 'ADDRESS_CONFLICT';
    if ($('#fQ')) $('#fQ').value = '';
    if ($('#fGroup')) $('#fGroup').checked = false;
    S.filter.group = false;
    $$('.tabbtn').forEach(b => b.classList.toggle('on', b.dataset.tab === 'log'));
    $$('.tab').forEach(b => b.classList.toggle('on', b.id === 'tab-log'));
    S.tab = 'log';
    S.dirty = true;
  });
}

function collectDeviceLifecycleEvents() {
  const events = [];
  const addEvent = (name, action, ts, source) => {
    name = String(name || 'Gerät ohne Namen');
    ts = Number(ts) || 0;
    const duplicate = events.some(e => e.name === name && e.action === action && Math.abs(e.ts - ts) < 2500);
    if (!duplicate) events.push({name,action,ts,source});
  };

  // Strukturierte Zigbee2MQTT-Events sind zuverlässiger als Logtext.
  for (const event of S.events || []) {
    if (event.action === 'joined' || event.action === 'left') {
      addEvent(event.name, event.action, event.ts, 'MQTT bridge/event');
    }
  }

  // Rückwärtskompatibilität: ältere Logmeldungen bleiben sichtbar.
  for (const line of S.logs || []) {
    const msg = String(line.msg || line.message || '');
    let action = null;
    if (/left the network|device_left/i.test(msg)) action = 'left';
    else if (/\\bDevice\\s+['"][^'"]+['"]\\s+joined\\b|device_joined/i.test(msg)) action = 'joined';
    if (!action) continue;
    const refs = Array.isArray(line.devices) ? line.devices : [];
    let name = problemDeviceNames(line)[0] || '';
    if (!name) {
      const friendly = msg.match(/Device\\s+['"]([^'"]+)['"]\\s+(?:joined|left the network)\\b/i);
      if (friendly) name = friendly[1];
    }
    if (!name) {
      const friendlyPayload = msg.match(/friendly_name["']?\\s*:\\s*["']([^"']+)["']/i);
      if (friendlyPayload) name = friendlyPayload[1];
    }
    if (!name) {
      const ieee = msg.match(/0x[0-9a-f]{16}/i) || refs.map(x => String(x).match(/^0x[0-9a-f]{16}$/i)).find(Boolean);
      if (ieee) {
        const d = Object.values(S.devices || {}).find(x => String(x.ieee || '').toLowerCase() === String(ieee[0]).toLowerCase());
        name = d?.name || ('Unbenanntes Gerät · ' + String(ieee[0]).slice(-6));
      }
    }
    addEvent(name || 'Gerät ohne Namen', action, Number(line.ts) || Date.parse(line.timestamp || '') || 0, 'Log');
  }
  return events.sort((a,b) => b.ts - a.ts);
}

function renderOverview() {
  const classified = S.logs.map(line => ({line,p:categorize(line)})).filter(x => x.p);
  const problems = classified.map(x => x.line);
  const categoryCounts = {};
  for (const row of classified) categoryCounts[row.p.cat] = (categoryCounts[row.p.cat] || 0) + 1;
  const lifecycle = collectDeviceLifecycleEvents();
  const eventsByDevice = {};
  for (const event of lifecycle) {
    const row = eventsByDevice[event.name] || {joined:0,left:0};
    row[event.action]++;
    eventsByDevice[event.name] = row;
  }

  const d = S.diagnostics || {};
  const onlineCount = Object.values(S.devices || {}).filter(device => {
    const live = S.live[device.name] || S.live[device.ieee] || {};
    return live.online === true;
  }).length;
  const kpis = $('#kpis');
  if (kpis) {
    const errors = S.logs.filter(line => ['error','fatal','critical'].includes(String(line.level || '').toLowerCase())).length;
    const warnings = S.logs.filter(line => ['warning','warn'].includes(String(line.level || '').toLowerCase())).length;
    kpis.innerHTML = `
      <div class="kpi"><div class="n">${problems.length}</div><div class="l">Erkannte Problemereignisse</div></div>
      <div class="kpi"><div class="n">${categoryCounts.ROUTING || 0}</div><div class="l">Routing-Fehler</div></div>
      <div class="kpi"><div class="n">${categoryCounts.TIMEOUT || 0}</div><div class="l">Echte Timeouts</div></div>
      <div class="kpi"><div class="n">${errors} / ${warnings}</div><div class="l">Log-Fehler / Warnungen</div></div>
      <div class="kpi"><div class="n">${Object.keys(S.devices || {}).length}</div><div class="l">Geräte · ${onlineCount} mit Online-Status</div></div>`;
  }

  const status = $('#overviewStatus');
  if (status) {
    status.textContent = d.mqtt_subscribed ? 'MQTT verbunden · Datenempfang aktiv' : d.mqtt_connected ? 'MQTT verbunden · Abo wird geprüft' : 'MQTT nicht verbunden';
    status.className = 'chip ' + (d.mqtt_subscribed ? 'ok' : d.mqtt_connected ? 'warn' : 'err');
  }

  const attention = $('#attentionSummary');
  if (attention) {
    const notes = [];
    const unsupported = Object.values(S.devices || {}).filter(device => device.supported === false);
    const repeatedLeaves = Object.entries(eventsByDevice).filter(([,v]) => v.left >= 2).sort((a,b) => b[1].left-a[1].left);
    if (unsupported.length) {
      const names = unsupported.slice(0,4).map(device => device.name).join(', ');
      notes.push('<div class="attention-item is-warn"><strong>Nicht unterstützte Geräte</strong><span>'+esc(names)+(unsupported.length>4?' und '+(unsupported.length-4)+' weitere':'')+'. Modell-/Funktionsunterstützung in Zigbee2MQTT prüfen.</span></div>');
    }
    if (repeatedLeaves.length) {
      const names = repeatedLeaves.slice(0,3).map(([name,v]) => esc(name)+' ('+v.left+'× verlassen)').join(' · ');
      notes.push('<div class="attention-item is-warn"><strong>Wiederholte Netzwerkaustritte</strong><span>'+names+'. Join-/Leave-Zeitpunkte im Geräteereignis-Protokoll vergleichen.</span></div>');
    }
    if ((categoryCounts.ROUTING || 0) >= 10) {
      notes.push('<div class="attention-item"><strong>Viele Routingfehler</strong><span>'+(categoryCounts.ROUTING || 0)+' Routingfehler im Puffer. Mehrere Geräte betroffen; die Meldungen allein verraten nicht den tatsächlichen Funkweg.</span></div>');
    }
    if ((categoryCounts.TIMEOUT || 0) >= 10) {
      notes.push('<div class="attention-item"><strong>Geräte antworten nicht rechtzeitig</strong><span>'+(categoryCounts.TIMEOUT || 0)+' echte Timeout-Meldungen. ZCL-Antworten und betroffene Geräte im Log vergleichen.</span></div>');
    }
    if (categoryCounts.INVALID_COMMAND) {
      notes.push('<div class="attention-item"><strong>Befehl ohne gültiges Ziel</strong><span>'+(categoryCounts.INVALID_COMMAND)+'× „get state“ ohne zugeordnetes Gerät. Quelle des Befehls suchen; nicht als Funkfehler werten.</span></div>');
    }
    attention.innerHTML = notes.length ? notes.join('') : '<p class="empty">Im aktuellen Puffer gibt es keine priorisierten Hinweise. Die Detailbereiche zeigen die vollständige Auswertung.</p>';
  }

  const eventBox = $('#eventSummary');
  if (eventBox) {
    const joined = lifecycle.filter(event => event.action === 'joined').length;
    const left = lifecycle.filter(event => event.action === 'left').length;
    eventBox.innerHTML = lifecycle.length
      ? '<div class="event-counts"><span><b>'+joined+'</b> Anmeldungen</span><span><b>'+left+'</b> Netzwerkaustritte</span></div><div class="event-list">'+lifecycle.slice(0,7).map(event => '<div class="event-row '+(event.action==='left'?'event-left':'event-joined')+'"><span>'+ (event.action==='left'?'Netzwerk verlassen':'Angemeldet') +'</span><strong>'+esc(event.name)+'</strong><time>'+esc(event.ts ? new Date(event.ts).toLocaleTimeString('de-DE') : '–')+'</time></div>').join('')+'</div><small class="muted">Eine Anmeldung kann auch ein Rejoin eines bereits bekannten Geräts sein.</small>'
      : '<p class="empty">Keine An-/Abmeldeereignisse im aktuellen Log-Puffer.</p>';
  }

  const byMin = {};
  for (const line of problems) {
    if (!line.ts) continue;
    const key = new Date(line.ts).toISOString().slice(0,16);
    byMin[key] = (byMin[key] || 0) + 1;
  }
  const chart = $('#chart');
  if (chart) {
    const keys = Object.keys(byMin).sort().slice(-40);
    const max = Math.max(1,...keys.map(key => byMin[key]));
    chart.innerHTML = keys.length
      ? '<div class="problem-timeline">'+keys.map(key => '<div title="'+esc(key)+': '+byMin[key]+'" style="height:'+Math.max(3,byMin[key]/max*100)+'%"></div>').join('')+'</div>'
      : '<p class="empty">Noch keine echten Probleme im Puffer.</p>';
  }

  const topdev = $('#topdev');
  if (topdev) {
    const counts = {};
    for (const line of problems) for (const name of problemDeviceNames(line)) counts[name] = (counts[name] || 0) + 1;
    const sorted = Object.entries(counts).sort((a,b) => b[1]-a[1]).slice(0,10);
    topdev.innerHTML = sorted.length
      ? '<div class="problem-device-list">'+sorted.map(([name,count]) => '<div class="problem-device"><strong>'+esc(name)+'</strong><span>'+count+' Ereignisse</span></div>').join('')+'</div>'
      : '<p class="empty">Keine gerätebezogenen Probleme</p>';
  }

  const cats = $('#cats');
  if (cats) {
    const entries = Object.entries(categoryCounts).map(([cat,n]) => {
      const pattern = PROBLEM_PATTERNS.find(item => item.cat === cat);
      return {cat,n,label:pattern?.label || (cat==='ERROR'?'Sonstiger Fehler':cat==='WARNING'?'Sonstige Warnung':cat)};
    }).sort((a,b) => b.n-a.n);
    cats.innerHTML = entries.length
      ? entries.map(entry => '<button type="button" class="log-category" data-log-category="'+esc(entry.cat)+'"><span class="log-category-main"><strong>'+esc(entry.label)+'</strong><small>Zum passenden Log filtern</small></span><b>'+entry.n+'</b><span class="log-category-arrow">›</span></button>').join('')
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
  if (stat) stat.textContent = `${display.length} passende Einträge · ${lines.length} Rohmeldungen · Puffer ${S.logs.length}`;
  const sel = $('#fCat');
  if (sel && !sel.dataset.ready) {
    sel.innerHTML = '<option value="">Alle Kategorien</option>' + PROBLEM_PATTERNS.map(p => `<option value="${p.cat}">${p.label}</option>`).join('') + '<option value="ERROR">Sonstige Fehler</option><option value="WARNING">Sonstige Warnungen</option>';
    sel.dataset.ready = '1';
  }
}

function deviceStatus(d, live) {
  if (d.disabled) return {label:'Deaktiviert',cls:''};
  if (live.online === false) return {label:'Offline',cls:'is-offline'};
  if (d.supported === false) return {label:'Nicht unterstützt',cls:'is-warning'};
  if (d.interview && String(d.interview).toUpperCase() !== 'SUCCESSFUL') {
    if (String(d.type || '').toLowerCase().includes('greenpower')) return {label:'Green Power',cls:'is-special'};
    return {label:'Interview fehlgeschlagen',cls:'is-warning'};
  }
  if (live.online === true) return {label:'Online',cls:'is-online'};
  return {label:'Status unbekannt',cls:''};
}

function renderDevices() {
  const q = ($('#dQ')?.value || '').trim().toLowerCase();
  let list = Object.values(S.devices || {});
  if (q) list = list.filter(d => ((d.name || '') + ' ' + (d.ieee || '') + ' ' + (d.model || '') + ' ' + (d.vendor || '')).toLowerCase().includes(q));
  list.sort((a,b) => (a.name || '').localeCompare(b.name || ''));
  const tbody = $('#dtable');
  const cards = $('#deviceCards');
  if (tbody) tbody.innerHTML = '<thead><tr><th>Gerät</th><th>Status</th><th>Typ</th><th>Signal</th><th>Batterie</th><th>Interview</th><th>Modell / Hersteller</th><th>IEEE</th></tr></thead><tbody>' + list.map(d => {
    const live = S.live[d.name] || S.live[d.ieee] || {};
    const status = deviceStatus(d,live);
    return '<tr><td class="dev">'+esc(d.name || 'Unbenannt')+'</td><td><span class="status-pill '+status.cls+'">'+esc(status.label)+'</span></td><td>'+esc(d.type || '–')+'</td><td>'+(live.lqi ?? '–')+'</td><td>'+(live.batt != null ? esc(live.batt)+' %' : '–')+'</td><td>'+esc(d.interview || '–')+'</td><td>'+esc([d.model,d.vendor].filter(Boolean).join(' · ') || '–')+'</td><td><code>'+esc(d.ieee || '')+'</code></td></tr>';
  }).join('') + '</tbody>';
  if (cards) cards.innerHTML = list.map(d => {
    const live = S.live[d.name] || S.live[d.ieee] || {};
    const status = deviceStatus(d,live);
    return '<article class="device-card"><div class="device-card-head"><strong>'+esc(d.name || 'Unbenanntes Gerät')+'</strong><span class="status-pill '+status.cls+'">'+esc(status.label)+'</span></div><div class="device-card-grid"><div><span>Typ</span><b>'+esc(d.type || '–')+'</b></div><div><span>Signal (LQI)</span><b>'+(live.lqi ?? '–')+'</b></div><div><span>Batterie</span><b>'+(live.batt != null ? esc(live.batt)+' %' : '–')+'</b></div><div><span>Interview</span><b>'+esc(d.interview || '–')+'</b></div><div><span>Modell</span><b>'+esc(d.model || '–')+'</b></div><div><span>Hersteller</span><b>'+esc(d.vendor || '–')+'</b></div></div><div class="device-card-ieee"><span>IEEE</span><code>'+esc(d.ieee || '')+'</code></div></article>';
  }).join('') || '<p class="empty">Keine Geräte gefunden.</p>';
  const info = $('#dInfo');
  if (info) info.textContent = list.length + ' Geräte · Status, Unterstützung und Interview getrennt bewertet';
}

function buildMapPositions(nodes, links) {
  const adjacency = new Map(nodes.map(n => [String(n.ieee), []]));
  for (const link of links) {
    const a = String(link.s || ''), b = String(link.t || '');
    if (adjacency.has(a) && adjacency.has(b)) {
      adjacency.get(a).push({ id:b, link });
      adjacency.get(b).push({ id:a, link });
    }
  }
  const root = nodes.find(n => String(n.type || '').toLowerCase().includes('coordinator')) || nodes[0];
  const rootId = String(root.ieee);  const depth = new Map([[rootId,0]]);
  const parent = new Map();
  const parentLink = new Map();
  const queue = [rootId];
  while (queue.length) {
    const id = queue.shift();
    const neighbours = (adjacency.get(id) || []).slice().sort((a,b) => {
      const na = nodes.find(n => String(n.ieee) === a.id), nb = nodes.find(n => String(n.ieee) === b.id);
      const rank = n => String(n?.type || '').toLowerCase().includes('router') ? 0 : 1;
      return rank(na)-rank(nb) || String(na?.name || '').localeCompare(String(nb?.name || ''));
    });
    for (const edge of neighbours) {
      if (depth.has(edge.id)) continue;
      depth.set(edge.id, depth.get(id)+1);
      parent.set(edge.id,id);
      parentLink.set(edge.id,edge.link);
      queue.push(edge.id);
    }
  }
  const maxDepth = Math.max(1,...depth.values());
  const groups = new Map();
  for (const node of nodes) {
    const id = String(node.ieee), d = depth.has(id) ? depth.get(id) : maxDepth+1;
    if (!groups.has(d)) groups.set(d,[]);
    groups.get(d).push(node);
  }
  const positions = {};
  const colGap = 390, rowGap = 105, top = 100;
  let maxRows = 1;
  for (const group of groups.values()) maxRows = Math.max(maxRows,group.length);
  const canvasHeight = Math.max(1200,top*2+(maxRows-1)*rowGap+160);
  for (const [d,group] of [...groups.entries()].sort((a,b)=>a[0]-b[0])) {
    group.sort((a,b) => {
      const rank = n => String(n.type || '').toLowerCase().includes('router') ? 0 : String(n.type || '').toLowerCase().includes('coord') ? -1 : 1;
      return rank(a)-rank(b) || String(a.name || '').localeCompare(String(b.name || ''));
    });
    const offset = (canvasHeight-(group.length-1)*rowGap)/2;
    group.forEach((node,i) => {
      const id=String(node.ieee);
      positions[id]={x:130+d*colGap,y:offset+i*rowGap,node,parent:parent.get(id)||null,link:parentLink.get(id)||null,depth:d};
    });
  }
  return positions;
}

function showMapDevice(id) {
  const point = S.mapPositions && S.mapPositions[id];
  const panel = $('#mapDetail');
  if (!point || !panel) return;
  const n = point.node;
  const dev = Object.values(S.devices || {}).find(d => String(d.ieee).toLowerCase() === String(id).toLowerCase()) || {};
  const live = S.live[n.name] || S.live[id] || {};
  const link = point.link || {};
  panel.innerHTML = '<button class="map-detail-close" type="button" aria-label="Schließen">×</button>' +
    '<strong>' + esc(n.name || deviceName(id)) + '</strong>' +
    '<div class="map-detail-grid"><span>Gerätetyp</span><b>' + esc(n.type || '–') + '</b>' +
    '<span>Modell</span><b>' + esc(dev.model || n.model || '–') + '</b>' +
    '<span>Signal (LQI)</span><b>' + (link.lqi ?? live.lqi ?? '–') + '</b>' +
    '<span>Netzwerkadresse</span><b>' + esc(dev.nwk ?? n.nwk ?? '–') + '</b>' +
    '<span>IEEE</span><code>' + esc(id) + '</code></div>';
  panel.hidden = false;
  panel.querySelector('.map-detail-close')?.addEventListener('click',()=>{panel.hidden=true;});
}
 
function applyMapTransform() {
  const vp = $('#vp');
  if (!vp) return;
  const v = S.mapView;
  vp.setAttribute('transform', 'translate(' + v.x + ' ' + v.y + ') scale(' + v.k + ')');
  const zoom = $('#zoomLevel');
  if (zoom) zoom.textContent = Math.round(v.k * 100) + '%';
}

function svgPoint(clientX, clientY) {
  const svg = $('#mapSvg');
  if (!svg || !svg.createSVGPoint) return { x: 800, y: 600 };
  const p = svg.createSVGPoint();
  p.x = clientX; p.y = clientY;
  const matrix = svg.getScreenCTM();
  return matrix ? p.matrixTransform(matrix.inverse()) : { x: 800, y: 600 };
}

function zoomMapAt(point, factor) {
  const v = S.mapView;
  const next = Math.max(0.18, Math.min(7, v.k * factor));
  const worldX = (point.x - v.x) / v.k;
  const worldY = (point.y - v.y) / v.k;
  v.x = point.x - worldX * next;
  v.y = point.y - worldY * next;
  v.k = next;
  v.fitted = true;
  applyMapTransform();
}

function fitMap() {
  const vp = $('#vp');
  if (!vp || !vp.children.length) return;
  let box;
  try { box = vp.getBBox(); } catch (_) { return; }
  if (!box || !box.width || !box.height) return;
  const width = S.mapCanvas?.width || 1600, height = S.mapCanvas?.height || 1200, padding = 90;
  if (window.matchMedia('(max-width: 700px)').matches) {
    const scale = Math.max(0.48, Math.min(1.15, (height - padding * 2) / box.height));
    S.mapView.k = scale;
    S.mapView.x = 24 - box.x * scale;
    S.mapView.y = (height - box.height * scale) / 2 - box.y * scale;
  } else {
    const scale = Math.max(0.035, Math.min(4, Math.min((width - padding * 2) / box.width, (height - padding * 2) / box.height)));
    S.mapView.k = scale;
    S.mapView.x = (width - box.width * scale) / 2 - box.x * scale;
    S.mapView.y = (height - box.height * scale) / 2 - box.y * scale;
  }
  S.mapView.fitted = true;
  applyMapTransform();
}

function renderMap() {
  const svg=$('#mapSvg'), vp=$('#vp'), msg=$('#mapmsg');
  if (!svg || !vp) return;
  const nodes=(S.map && S.map.nodes)||[], links=(S.map && S.map.links)||[];
  if (!nodes.length) {
    if(msg) msg.innerHTML='<div>Noch keine Karte vorhanden. „Karte scannen“ starten.</div>';
    vp.innerHTML=''; return;
  }
  if(msg) msg.innerHTML='';
  const maxLqi=parseInt($('#mLqi')?.value||'255',10), showLabels=$('#mLabels')?.checked!==false;
  const positions=buildMapPositions(nodes,links); S.mapPositions=positions;
  const visibleLinks=[];
  for(const [id,p] of Object.entries(positions)) {
    if(!p.parent || !p.link || (p.link.lqi ?? 100)>maxLqi) continue;
    const a=positions[p.parent]; if(!a) continue;
    visibleLinks.push('<path class="link tree-link" d="M '+a.x+' '+a.y+' H '+((a.x+p.x)/2)+' V '+p.y+' H '+p.x+'" fill="none" stroke="'+((p.link.lqi??100)>200?'#39c98a':(p.link.lqi??100)>100?'#f0b74c':'#f06b6b')+'" stroke-width="3" opacity=".72"/>');
  }
  let markup=visibleLinks.join('');
  const search=(S.mapSearch||'').toLowerCase();
  for(const [id,p] of Object.entries(positions)) {
    const d=p.node, name=d.name||deviceName(id), type=String(d.type||'').toLowerCase();
    const live=S.live[name]||{}, offline=live.online===false, ghost=id.toLowerCase().startsWith('0x000');
    const match=!search||name.toLowerCase().includes(search)||id.toLowerCase().includes(search);
    const cls='node map-node '+(type.includes('coord')?'coord':type.includes('router')?'router':'end')+(offline?' off':'')+(ghost?' ghost':'')+(match?'':' dim');
    const shape=type.includes('coord')?'<rect class="shape" x="-17" y="-17" width="34" height="34" rx="7"/>':type.includes('router')?'<circle class="shape" r="13"/>':'<circle class="shape" r="10"/>';
    const label=showLabels?'<text class="node-label" x="24" y="5" text-anchor="start">'+esc(name.length>30?name.slice(0,29)+'…':name)+'</text>':'';
    markup+='<g class="'+cls+'" data-id="'+esc(id)+'" tabindex="0" role="button" aria-label="Gerät '+esc(name)+'" transform="translate('+p.x+','+p.y+')">'+shape+label+'<title>'+esc(name)+' · '+esc(id)+' – antippen für Details</title></g>';
  }
  vp.innerHTML=markup;
  const maxDepth=Math.max(1,...Object.values(positions).map(p=>p.depth||0));
  const canvasWidth=Math.max(1600,260+maxDepth*390), canvasHeight=Math.max(1200,Math.max(...Object.values(positions).map(p=>p.y))+140);
  S.mapCanvas={width:canvasWidth,height:canvasHeight};
  svg.setAttribute('viewBox','0 0 '+canvasWidth+' '+canvasHeight);
  if(!S.mapView.fitted) fitMap(); else applyMapTransform();
  if(search) focusMapSearch(search);
}

function focusMapSearch(search) {
  const match = Object.entries(S.mapPositions || {}).find(([id,p]) =>
    String(p.node.name || '').toLowerCase().includes(search) || id.toLowerCase().includes(search)
  );
  if (!match) return;
  const point = match[1];
  const targetZoom = Math.max(1.25, S.mapView.k);
  S.mapView.k = Math.min(5, targetZoom);
  S.mapView.x = 800 - point.x * S.mapView.k;
  S.mapView.y = 600 - point.y * S.mapView.k;
  S.mapView.fitted = true;
  applyMapTransform();
}

function aggregateTraffic() {
  const result = {};
  for (const [identifier, value] of Object.entries(S.traffic || {})) {
    const name = deviceName(identifier);
    if (!result[name]) result[name] = { msgs: 0, bytes: 0, last_ts: 0, keys: {}, problems: {} };
    const item = result[name];
    item.msgs += value.msgs || 0;
    item.bytes += value.bytes || 0;
    item.last_ts = Math.max(item.last_ts, value.last_ts || 0);
    for (const [key, count] of Object.entries(value.keys || {})) item.keys[key] = (item.keys[key] || 0) + count;
    for (const [key, count] of Object.entries(value.problems || {})) item.problems[key] = (item.problems[key] || 0) + count;
  }
  return result;
}

function renderTraffic() {
  const q = ($('#tQ')?.value || '').trim().toLowerCase();
  const entries = Object.entries(aggregateTraffic()).filter(([name]) => !q || name.toLowerCase().includes(q));
  entries.sort((a, b) => (b[1].msgs || 0) - (a[1].msgs || 0));
  const table = $('#ttable');
  const cards = $('#trafficCards');
  const problems = entries.filter(([,v]) => Object.values(v.problems || {}).some(n => n > 0));
  const info = $('#tInfo');
  if (info) info.textContent = entries.length + ' Geräte · ' + ((S.diagnostics || {}).mqtt_received || 0) + ' MQTT-Nachrichten';
  const top = $('#topTalkers');
  if (top) top.innerHTML = entries.length
    ? '<div class="top-senders">' + entries.slice(0,6).map(([name,v]) => '<div class="sender-row"><strong>' + esc(name) + '</strong><span>' + (v.msgs || 0) + ' Nachrichten</span></div>').join('') + '</div>'
    : '<p class="empty">Noch keine Gerätetelegramme empfangen</p>';
  const prob = $('#probDevs');
  if (prob) prob.innerHTML = problems.length
    ? '<div class="problem-device-list">' + problems.slice(0,12).map(([name,v]) => '<div class="problem-device"><strong>' + esc(name) + '</strong><span>' + Object.entries(v.problems || {}).map(([k,n]) => esc(k) + ': ' + n).join(' · ') + '</span></div>').join('') + '</div>'
    : '<p class="empty">Noch keine gerätebezogenen Probleme erkannt</p>';
  if (table) table.innerHTML = '<thead><tr><th>Gerät</th><th>Nachrichten</th><th>Datenmenge</th><th>Zuletzt</th><th>Payload-Felder</th></tr></thead><tbody>' + entries.map(([name,v]) => '<tr><td class="dev">' + esc(name) + '</td><td>' + (v.msgs || 0) + '</td><td>' + formatBytes(v.bytes || 0) + '</td><td>' + (v.last_ts ? new Date(v.last_ts).toLocaleTimeString() : '–') + '</td><td>' + Object.entries(v.keys || {}).slice(0,10).map(([k,n]) => esc(k) + ' (' + n + ')').join(', ') + '</td></tr>').join('') + '</tbody>';
  if (cards) cards.innerHTML = entries.map(([name,v]) => '<article class="traffic-card"><div class="traffic-card-head"><strong>' + esc(name) + '</strong><span>' + (v.msgs || 0) + ' Nachrichten</span></div><div class="traffic-card-grid"><div><span>Datenmenge</span><b>' + formatBytes(v.bytes || 0) + '</b></div><div><span>Zuletzt</span><b>' + (v.last_ts ? new Date(v.last_ts).toLocaleTimeString() : '–') + '</b></div></div><div class="traffic-fields">' + (Object.keys(v.keys || {}).length ? 'Felder: ' + Object.entries(v.keys || {}).slice(0,8).map(([k,n]) => esc(k) + ' (' + n + ')').join(', ') : 'Noch keine Payload-Felder') + '</div></article>').join('') || '<p class="empty">Keine Geräte gefunden.</p>';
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
  if (!d.log_topic_messages) return 'MQTT-Nachrichten kommen an, aber noch keine Meldung auf ' + (d.base_topic || 'zigbee2mqtt') + '/bridge/logging. Prüfe das Basis-Topic in den Add-on-Einstellungen.';
  if (!d.log_events) return 'Das Logging-Topic wurde empfangen, aber es enthält keine auswertbaren JSON-Logeinträge.';
  return 'Keine sichtbaren Zeilen. Filter prüfen oder den Log-Puffer erneut füllen lassen.';
}

function renderDiagnostics() {
  const card = $('#diagCard');  if (!card) return;
  const d = S.diagnostics || {};
  const status = $('#diagConnection'), info = $('#diagInfo'), hint = $('#diagHint');
  if (status) {
    status.textContent = d.mqtt_subscribed ? 'MQTT-Abonnement aktiv' : (d.mqtt_connected ? 'MQTT verbunden · Abonnement offen' : 'MQTT nicht verbunden');
    status.className = 'chip ' + (d.mqtt_subscribed ? 'ok' : d.mqtt_connected ? 'warn' : 'err');
  }
  const stats = [
    ['MQTT empfangen', d.mqtt_received || 0], ['Log-Topic', d.log_topic_messages || 0],
    ['Ausgewertete Logs', d.log_events || 0], ['Fehlerhafte Payloads', d.malformed_log_messages || 0],
    ['Geräte erkannt', d.device_count || Object.keys(S.devices || {}).length],
    ['Mesh-Knoten', d.map_nodes || 0], ['Mesh-Verbindungen', d.map_links || 0],
    ['Traffic-Geräte', d.traffic_devices || 0], ['Z2M Log-Level', d.log_level || 'unbekannt'],
    ['Log-Ausgabe', Array.isArray(d.log_output) ? d.log_output.join(', ') : 'unbekannt']
  ];
  if (info) info.innerHTML = stats.map(([label,value]) => '<div class="diag-stat"><span>' + esc(label) + '</span><b>' + esc(value) + '</b></div>').join('');
  const topics = $('#diagTopics');
  if (topics) {
    const rows = Object.entries(d.topic_counts || {}).sort((a,b)=>b[1]-a[1]).slice(0,8);
    const groups = d.mqtt_topic_groups || {};
    const summary = '<div class="mqtt-groups"><div><b>' + (groups.device_state || 0) + '</b><span>Geräte-Updates</span></div><div><b>' + (groups.bridge || 0) + '</b><span>Bridge / System</span></div><div><b>' + (groups.availability || 0) + '</b><span>Verfügbarkeit</span></div><div><b>' + (groups.commands || 0) + '</b><span>Befehle</span></div></div>';
    topics.innerHTML = summary + (rows.length ? '<details class="topic-details"><summary>Top MQTT-Topics anzeigen</summary><div class="topic-list">' + rows.map(([topic,count]) => '<div><code>' + esc(topic) + '</code><b>' + count + '</b></div>').join('') + '</div></details>' : '<p class="empty">Noch keine MQTT-Topics empfangen.</p>');
  }
  if (hint) {
    let advice = 'MQTT-Zähler erfassen normalen Datenverkehr. Geräte-Updates, Verfügbarkeit und Bridge-Status sind für sich genommen keine Fehler. Nur konkrete Warnungen und Fehler werden als Probleme gezählt. ';
    if (d.mqtt_connected && d.mqtt_subscribed && !d.log_topic_messages) advice += ' Zigbee2MQTT muss „mqtt“ in advanced.log_output ausgeben; aktuell: ' + (Array.isArray(d.log_output) ? d.log_output.join(', ') : 'unbekannt') + '.';
    const last = d.last_mqtt_topic ? 'Letztes MQTT-Topic: ' + d.last_mqtt_topic : 'Noch kein MQTT-Topic empfangen.';
    hint.textContent = advice + ' ' + last;
  }
}

function renderScan() {
  const el = $('#scanInfo');
  if (!el) return;
  el.textContent = S.scan.running ? 'Scan läuft…' : '';
}

function initMapEvents() {
  const svg = $('#mapSvg');
  const pointers = new Map();
  let gesture = null;
  let tapCandidate = null;
  const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
  const midpoint = (a,b) => ({x:(a.x+b.x)/2,y:(a.y+b.y)/2});

  $('#bFit')?.addEventListener('click', fitMap);
  $('#bZoomIn')?.addEventListener('click', () => zoomMapAt({x:800,y:600}, 1.35));
  $('#bZoomOut')?.addEventListener('click', () => zoomMapAt({x:800,y:600}, 1/1.35));
  $('#mLqi')?.addEventListener('input', () => { $('#mLqiV').textContent = $('#mLqi').value; S.dirty = true; });
  $('#mLabels')?.addEventListener('change', () => { S.dirty = true; });
  $('#mFind')?.addEventListener('input', () => {
    S.mapSearch = ($('#mFind').value || '').trim();
    S.dirty = true;
  });

  if (!svg) return;
  svg.addEventListener('wheel', event => {
    event.preventDefault();
    zoomMapAt(svgPoint(event.clientX,event.clientY), event.deltaY < 0 ? 1.15 : 1/1.15);
  }, {passive:false});

  svg.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    svg.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, svgPoint(event.clientX,event.clientY));
    const nodeTarget=event.target?.closest?.('.map-node');
    tapCandidate=nodeTarget ? {id:nodeTarget.getAttribute('data-id'),start:svgPoint(event.clientX,event.clientY),moved:false} : null;
    if (pointers.size >= 2) {
      const pts = [...pointers.values()].slice(0,2);
      const mid = midpoint(pts[0],pts[1]);
      gesture = {
        type:'pinch',
        distance:Math.max(1,distance(pts[0],pts[1])),
        mid,
        worldX:(mid.x-S.mapView.x)/S.mapView.k,
        worldY:(mid.y-S.mapView.y)/S.mapView.k,
        view:{...S.mapView}
      };
    } else {
      const point = pointers.get(event.pointerId);
      gesture = {type:'pan',pointerId:event.pointerId,start:point,view:{...S.mapView}};
    }
    svg.classList.add('panning');
  });

  svg.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId,svgPoint(event.clientX,event.clientY));
    if(tapCandidate && distance(tapCandidate.start,pointers.get(event.pointerId))>8) tapCandidate.moved=true;
    if (pointers.size >= 2) {
      const pts=[...pointers.values()].slice(0,2);
      const mid=midpoint(pts[0],pts[1]);
      if (!gesture || gesture.type !== 'pinch') {
        gesture={type:'pinch',distance:Math.max(1,distance(pts[0],pts[1])),mid,worldX:(mid.x-S.mapView.x)/S.mapView.k,worldY:(mid.y-S.mapView.y)/S.mapView.k,view:{...S.mapView}};
      } else {
        const scale=Math.max(.18,Math.min(7,gesture.view.k*distance(pts[0],pts[1])/gesture.distance));
        S.mapView.k=scale;
        S.mapView.x=mid.x-gesture.worldX*scale;
        S.mapView.y=mid.y-gesture.worldY*scale;
        S.mapView.fitted=true;
        applyMapTransform();
      }
    } else if (gesture && gesture.type==='pan' && gesture.pointerId===event.pointerId) {
      const point=pointers.get(event.pointerId);
      S.mapView.x=gesture.view.x+point.x-gesture.start.x;
      S.mapView.y=gesture.view.y+point.y-gesture.start.y;
      S.mapView.fitted=true;
      applyMapTransform();
    }
  });

  const finishPointer = event => {
    if(tapCandidate && !tapCandidate.moved && pointers.size===1 && event.type==='pointerup') showMapDevice(tapCandidate.id);
    if(event.type==='pointerup' && tapCandidate && tapCandidate.moved) tapCandidate=null;
    pointers.delete(event.pointerId);
    if (pointers.size===1) {
      const [id,point]=[...pointers.entries()][0];
      gesture={type:'pan',pointerId:id,start:point,view:{...S.mapView}};
    } else if (!pointers.size) {
      gesture=null; tapCandidate=null;
      svg.classList.remove('panning');
    } else {
      gesture=null;
    }
  };
  svg.addEventListener('pointerup',finishPointer);
  svg.addEventListener('pointercancel',finishPointer);
  svg.addEventListener('lostpointercapture',finishPointer);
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