#!/usr/bin/env python3
"""Z2M Debug Studio – Backend. MQTT to WebSocket with traffic + problem insights."""
import asyncio
import json
import logging
import os
import re
import time
from collections import deque, defaultdict
from pathlib import Path

import paho.mqtt.client as mqtt
from aiohttp import ClientSession, web

logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s: %(message)s", datefmt="%H:%M:%S")
log = logging.getLogger("z2m-debug")

OPT_FILE = Path(os.environ.get("OPTIONS_FILE", "/data/options.json"))
OPT = json.loads(OPT_FILE.read_text()) if OPT_FILE.exists() else {}
BASE = (OPT.get("base_topic") or "zigbee2mqtt").strip("/")
LOG_BUFFER = max(500, min(50000, int(OPT.get("log_buffer") or 50000)))
MAP_ROUTES = bool(OPT.get("map_include_routes", False))
PORT = int(os.environ.get("PORT", "8099"))
STATIC = Path(__file__).parent / "static"
MAP_FILE = Path(os.environ.get("MAP_FILE", "/data/lastmap.json"))
SCAN_TIMEOUT = 20 * 60
INGRESS_IPS = {"172.30.32.2", "127.0.0.1", "::1"}

MQTT = None
OUT = None

PROBLEM_RES = [
    (re.compile(r"MAC_NO_ACK|no ack|NoACK|NO_ACK", re.I), "MAC_NO_ACK"),
    (re.compile(r"CHANNEL_ACCESS_FAILURE|channel access", re.I), "CHANNEL_ACCESS"),
    (re.compile(r"delivery failed|Failed to deliver|APS.*fail|Transmission failure", re.I), "DELIVERY"),
    (re.compile(r"ROUTE_ERROR_ADDRESS_CONFLICT|address.?conflict", re.I), "ADDRESS_CONFLICT"),
    (re.compile(r"ROUTE_ERROR_[A-Z_]+|routing|route[_ ]error|NWK.*route|No route|route discovery|many-to-one", re.I), "ROUTING"),
    (re.compile(r"timeout|timed out", re.I), "TIMEOUT"),
    (re.compile(r"interview|Interview failed", re.I), "INTERVIEW"),
    (re.compile(r"MQTT.*(error|fail|disconnect|not connected|not authorized)|(?:not connected|connection lost|publish failed).*MQTT", re.I), "MQTT"),
    (re.compile(r"0x0000{4,}|unknown device|not found in database", re.I), "GHOST"),
    (re.compile(r"(?:adapter|coordinator).*(?:error|fail|disconnect|not responding)|(?:failed to start|failed to connect).*adapter|ASH.*(?:error|fail)|NCP.*(?:error|fail)", re.I), "ADAPTER"),
]
IEEE_RE = re.compile(r"\b(0x[0-9a-fA-F]{16})\b")
NWK_REF_RE = re.compile(r"""(?:for\s+["']?(\d{1,5})["']?|target["']?\s*[:=]\s*["']?(\d{1,5}))""", re.I)
NAME_HINT_RE = re.compile(r"'([^']{2,40})'|\"([^\"]{2,40})\"")


class State:
    def __init__(self):
        self.logs = deque(maxlen=LOG_BUFFER)
        self.events = deque(maxlen=5000)
        self.devices = {}
        self.live = {}
        self.traffic = defaultdict(lambda: {"msgs": 0, "bytes": 0, "last_ts": 0, "keys": {}, "problems": defaultdict(int)})
        self.name_to_ieee = {}
        self.ieee_to_name = {}
        self.dirty = set()
        self.map = None
        self.bridge = {"state": "unknown", "version": None, "coordinator": None, "log_level": None, "mqtt": False}
        self.scan = {"running": False, "since": None}
        self.clients = set()
        self.started = time.time()
        self.mqtt_received = 0
        self.last_mqtt_topic = None
        self.last_mqtt_at = None
        self.log_events = 0
        self.last_log_at = None
        self.mqtt_subscribed = False
        self.log_topic_messages = 0
        self.malformed_log_messages = 0
        self.topic_counts = defaultdict(int)
        self.log_output = []


S = State()


def now_ms():
    return int(time.time() * 1000)


def jload(raw):
    try:
        if isinstance(raw, (bytes, bytearray)):
            raw = raw.decode("utf-8", errors="replace")
        return json.loads(raw)
    except Exception:
        return None


def push_bridge():
    if OUT:
        OUT.put_nowait({"t": "bridge", "d": S.bridge})


def tag_problem(msg):
    for rx, cat in PROBLEM_RES:
        if rx.search(msg or ""):
            return cat
    return None


def extract_device_refs(text):
    # Quoted log fragments can be property names, not device names.
    refs = {m.group(1).lower() for m in IEEE_RE.finditer(text or "")}
    lowered = (text or "").lower()
    for device in S.devices.values():
        name = str(device.get("name") or "").strip()
        if name and name.lower() in lowered:
            refs.add(name)
    nwk_refs = {m.group(1) or m.group(2) for m in NWK_REF_RE.finditer(text or "")}
    if nwk_refs:
        for device in S.devices.values():
            nwk = str(device.get("nwk") if device.get("nwk") is not None else "").strip()
            if nwk and nwk in nwk_refs:
                refs.add(str(device.get("name") or device.get("ieee")))
    return refs


def bump_traffic(key, size=0, payload=None, problem=None):
    if not key:
        return
    t = S.traffic[key]
    t["msgs"] += 1
    t["bytes"] += max(0, size)
    t["last_ts"] = now_ms()
    if payload and isinstance(payload, dict):
        for k in payload.keys():
            if str(k).startswith("_"):
                continue
            t["keys"][k] = t["keys"].get(k, 0) + 1
    if problem:
        t["problems"][problem] += 1


def traffic_snapshot():
    out = {}
    for k, v in S.traffic.items():
        out[k] = {
            "msgs": v["msgs"],
            "bytes": v["bytes"],
            "last_ts": v["last_ts"],
            "keys": dict(sorted(v["keys"].items(), key=lambda x: -x[1])[:12]),
            "problems": dict(v["problems"]),
        }
    return out


def slim_map(v):
    nodes = []
    for n in v.get("nodes", []):
        nodes.append({
            "ieee": n.get("ieeeAddr"),
            "name": n.get("friendlyName"),
            "type": n.get("type"),
            "nwk": n.get("networkAddress"),
            "failed": n.get("failed") or [],
            "last": n.get("lastSeen"),
            "model": (n.get("definition") or {}).get("model"),
        })
    links = []
    for l in v.get("links", []):
        links.append({
            "s": l.get("sourceIeeeAddr") or (l.get("source") or {}).get("ieeeAddr"),
            "t": l.get("targetIeeeAddr") or (l.get("target") or {}).get("ieeeAddr"),
            "lqi": l.get("lqi", l.get("linkquality")),
            "depth": l.get("depth"),
            "rel": l.get("relationship"),
            "route_count": len(l.get("routes") or []) if isinstance(l.get("routes"), list) else 0,
            "routes": (l.get("routes") or [])[:100] if isinstance(l.get("routes"), list) else [],
        })
    return {"ts": now_ms(), "nodes": nodes, "links": links}


def handle(topic, raw):
    S.mqtt_received += 1
    S.last_mqtt_topic = topic
    S.last_mqtt_at = now_ms()
    S.topic_counts[topic] += 1
    if not topic.startswith(BASE + "/"):
        return
    rel = topic[len(BASE) + 1:]
    size = len(raw) if raw is not None else 0

    if rel == "bridge/event":
        d = jload(raw)
        if isinstance(d, dict):
            event_type = str(d.get("type") or "").lower()
            data = d.get("data") if isinstance(d.get("data"), dict) else {}
            action = {
                "device_joined": "joined",
                "device_leave": "left",
                "device_left": "left",
            }.get(event_type)
            if action:
                ieee = str(data.get("ieee_address") or data.get("ieeeAddr") or "")
                name = str(data.get("friendly_name") or data.get("name") or S.ieee_to_name.get(ieee.lower()) or ieee or "Gerät ohne Namen")
                event = {
                    "ts": now_ms(),
                    "source": "bridge/event",
                    "type": event_type,
                    "action": action,
                    "name": name,
                    "ieee": ieee,
                    "nwk": data.get("network_address") or data.get("networkAddress"),
                    "data": data,
                }
                S.events.append(event)
                if OUT:
                    OUT.put_nowait({"t": "event", "e": event})

    elif rel == "bridge/logging":
        S.log_topic_messages += 1
        d = jload(raw)
        if not isinstance(d, dict):
            S.malformed_log_messages += 1
            log.warning("Ungültige Payload auf %s/bridge/logging (Nachricht %d)", BASE, S.log_topic_messages)
        else:
            msg = str(d.get("message", ""))
            level = str(d.get("level", "info")).lower()
            problem = tag_problem(msg)
            e = {
                "ts": now_ms(),
                "level": level,
                "ns": d.get("namespace") or "z2m",
                "msg": msg,
                "problem": problem,
                "devices": list(extract_device_refs(msg)),
            }
            S.logs.append(e)
            S.log_events += 1
            S.last_log_at = e["ts"]
            if problem:
                for ref in e["devices"]:
                    bump_traffic(ref, problem=problem)
            if OUT:
                OUT.put_nowait({"t": "log", "e": e})

    elif rel == "bridge/state":
        d = jload(raw)
        if isinstance(d, dict):
            S.bridge["state"] = d.get("state")
        elif isinstance(raw, (bytes, bytearray)):
            S.bridge["state"] = raw.decode(errors="ignore").strip() or "unknown"
        else:
            S.bridge["state"] = str(raw or "unknown")
        push_bridge()

    elif rel == "bridge/info":
        d = jload(raw)
        if isinstance(d, dict):
            S.bridge["version"] = d.get("version")
            S.bridge["coordinator"] = (d.get("coordinator") or {}).get("type")
            advanced = (d.get("config") or {}).get("advanced") or {}
            S.bridge["log_level"] = advanced.get("log_level")
            S.log_output = advanced.get("log_output") or []
            push_bridge()

    elif rel == "bridge/devices":
        d = jload(raw)
        if isinstance(d, list):
            devs = {}
            S.name_to_ieee.clear()
            S.ieee_to_name.clear()
            for x in d:
                ieee = x.get("ieee_address")
                if not ieee:
                    continue
                df = x.get("definition") or {}
                name = x.get("friendly_name") or ieee
                devs[ieee] = {
                    "ieee": ieee,
                    "name": name,
                    "type": x.get("type"),
                    "nwk": x.get("network_address"),
                    "model": df.get("model"),
                    "vendor": df.get("vendor"),
                    "desc": df.get("description"),
                    "power": x.get("power_source"),
                    "supported": x.get("supported"),
                    "disabled": x.get("disabled"),
                    "interview": x.get("interview_state") or ("SUCCESSFUL" if x.get("interview_completed") else "PENDING"),
                }
                S.name_to_ieee[name] = ieee
                S.ieee_to_name[ieee.lower()] = name
            S.devices = devs
            if OUT:
                OUT.put_nowait({"t": "devices", "d": devs})

    elif rel == "bridge/response/networkmap":
        d = jload(raw)
        S.scan = {"running": False, "since": None}
        if isinstance(d, dict) and d.get("status") == "ok":
            S.map = slim_map((d.get("data") or {}).get("value") or {})
            try:
                MAP_FILE.write_text(json.dumps(S.map))
            except Exception as err:
                log.warning("Karte konnte nicht gespeichert werden: %s", err)
            if OUT:
                OUT.put_nowait({"t": "map", "d": S.map})
        else:
            err = d.get("error") if isinstance(d, dict) else str(raw)[:200]
            if OUT:
                OUT.put_nowait({"t": "toast", "level": "error", "msg": f"Netzwerkkarte fehlgeschlagen: {err}"})
        if OUT:
            OUT.put_nowait({"t": "scan", "d": S.scan})

    elif rel.startswith("bridge/"):
        return

    elif rel.endswith("/availability"):
        name = rel[: -len("/availability")]
        d = jload(raw)
        if isinstance(d, dict):
            st = d.get("state")
        elif isinstance(raw, (bytes, bytearray)):
            st = raw.decode(errors="ignore").strip()
        else:
            st = str(raw)
        L = S.live.setdefault(name, {})
        L["online"] = st == "online"
        S.dirty.add(name)
        bump_traffic(name, size=size)

    elif rel.endswith(("/set", "/get")) or "/set/" in rel or "/get/" in rel:
        return

    else:
        name = rel.split("/")[0]
        d = jload(raw)
        L = S.live.setdefault(name, {})
        L["seen"] = now_ms()
        L["msg_count"] = L.get("msg_count", 0) + 1
        if isinstance(d, dict):
            if isinstance(d.get("linkquality"), (int, float)):
                L["lqi"] = d["linkquality"]
            if isinstance(d.get("battery"), (int, float)):
                L["batt"] = d["battery"]
            sample = {k: v for k, v in d.items() if not str(k).startswith("_")}
            L["last_keys"] = list(sample.keys())[:20]
            try:
                encoded = json.dumps(sample, default=str)
                L["last_payload"] = json.loads(encoded[:1500]) if len(encoded) > 1500 else sample
            except Exception:
                L["last_payload"] = None
            bump_traffic(name, size=size, payload=sample)
        else:
            bump_traffic(name, size=size)
        S.dirty.add(name)


def set_mqtt(ok):
    S.bridge["mqtt"] = ok
    if not ok:
        S.mqtt_subscribed = False
    push_bridge()


def set_mqtt_subscribed(ok):
    S.mqtt_subscribed = bool(ok)


def diagnostics_snapshot():
    return {
        "base_topic": BASE,
        "mqtt_connected": bool(S.bridge.get("mqtt")),
        "mqtt_subscribed": S.mqtt_subscribed,
        "mqtt_received": S.mqtt_received,
        "last_mqtt_topic": S.last_mqtt_topic,
        "last_mqtt_at": S.last_mqtt_at,
        "log_topic_messages": S.log_topic_messages,
        "log_events": S.log_events,
        "malformed_log_messages": S.malformed_log_messages,
        "last_log_at": S.last_log_at,
        "log_level": S.bridge.get("log_level"),
        "log_output": S.log_output,
        "topic_counts": dict(sorted(S.topic_counts.items(), key=lambda item: -item[1])[:12]),
        "mqtt_topic_groups": {"bridge": sum(v for k, v in S.topic_counts.items() if k.startswith(BASE + "/bridge/")), "device_state": sum(v for k, v in S.topic_counts.items() if not k.startswith(BASE + "/bridge/") and not k.endswith(("/availability", "/set", "/get")) and "/set/" not in k and "/get/" not in k), "availability": sum(v for k, v in S.topic_counts.items() if k.endswith("/availability")), "commands": sum(v for k, v in S.topic_counts.items() if k.endswith(("/set", "/get")) or "/set/" in k or "/get/" in k)},
        "device_count": len(S.devices),
        "map_nodes": len((S.map or {}).get("nodes") or []),
        "map_links": len((S.map or {}).get("links") or []),
        "traffic_devices": len(S.traffic),
        "uptime": int(time.time() - S.started),
    }


def dispatch_mqtt_message(topic, payload):
    try:
        handle(topic, payload)
    except Exception:
        log.exception("Fehler beim Verarbeiten der MQTT-Nachricht auf Topic %s", topic)


async def mqtt_credentials():
    if OPT.get("mqtt_host"):
        return {
            "host": OPT["mqtt_host"],
            "port": int(OPT.get("mqtt_port") or 1883),
            "username": OPT.get("mqtt_username") or None,
            "password": OPT.get("mqtt_password") or None,
            "ssl": False,
        }
    token = os.environ.get("SUPERVISOR_TOKEN")
    if not token:
        raise RuntimeError("Kein SUPERVISOR_TOKEN und kein MQTT-Host konfiguriert")
    async with ClientSession() as s:
        async with s.get("http://supervisor/services/mqtt", headers={"Authorization": f"Bearer {token}"}) as r:
            r.raise_for_status()
            d = (await r.json())["data"]
    return {
        "host": d["host"],
        "port": int(d["port"]),
        "username": d.get("username"),
        "password": d.get("password"),
        "ssl": bool(d.get("ssl")),
    }


def start_mqtt(loop, c):
    try:
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="z2m-debug-studio")
    except AttributeError:
        client = mqtt.Client(client_id="z2m-debug-studio")
    if c["username"]:
        client.username_pw_set(c["username"], c["password"])
    if c["ssl"]:
        client.tls_set()
        client.tls_insecure_set(True)

    def on_connect(cl, userdata, flags, rc, *a):
        failed = rc.is_failure if hasattr(rc, "is_failure") else rc != 0
        if failed:
            log.error("MQTT-Verbindung abgelehnt: %s", rc)
            return
        topic_filter = f"{BASE}/#"
        result, mid = cl.subscribe(topic_filter, qos=1)
        if result != mqtt.MQTT_ERR_SUCCESS:
            log.error("MQTT-Abonnement für %s fehlgeschlagen: %s", topic_filter, result)
            loop.call_soon_threadsafe(set_mqtt, False)
            return
        log.info("MQTT verbunden; Abonnement angefordert: %s (mid=%s)", topic_filter, mid)
        loop.call_soon_threadsafe(set_mqtt, True)

    def on_subscribe(cl, userdata, mid, reason_code_list, *a):
        def is_failure(code):
            if hasattr(code, "is_failure"):
                return bool(code.is_failure)
            return isinstance(code, int) and code >= 128

        failed = any(is_failure(code) for code in (reason_code_list or []))
        if failed:
            log.error("MQTT-Abonnement abgelehnt (mid=%s): %s", mid, reason_code_list)
            loop.call_soon_threadsafe(set_mqtt_subscribed, False)
            loop.call_soon_threadsafe(set_mqtt, False)
        else:
            loop.call_soon_threadsafe(set_mqtt_subscribed, True)
            log.info("MQTT-Abonnement bestätigt (mid=%s)", mid)

    def on_disconnect(cl, userdata, *a):
        log.warning("MQTT getrennt")
        loop.call_soon_threadsafe(set_mqtt, False)

    def on_message(cl, userdata, msg):
        try:
            loop.call_soon_threadsafe(dispatch_mqtt_message, msg.topic, msg.payload)
        except RuntimeError as err:
            log.warning("MQTT-Nachricht konnte nicht an den Event-Loop übergeben werden: %s", err)

    client.on_connect = on_connect
    client.on_disconnect = on_disconnect
    client.on_subscribe = on_subscribe
    client.on_message = on_message
    client.reconnect_delay_set(1, 30)
    client.connect_async(c["host"], c["port"], keepalive=60)
    client.loop_start()
    return client


async def broadcast(msg):
    data = json.dumps(msg, separators=(",", ":"), default=str)
    for ws in list(S.clients):
        try:
            await ws.send_str(data)
        except Exception:
            S.clients.discard(ws)


async def pump():
    while True:
        msg = await OUT.get()
        if S.clients:
            await broadcast(msg)


async def flusher():
    tick = 0
    while True:
        await asyncio.sleep(1)
        tick += 1
        if S.dirty:
            d = {n: S.live[n] for n in S.dirty if n in S.live}
            S.dirty.clear()
            OUT.put_nowait({"t": "live", "d": d})
        if tick % 5 == 0:
            OUT.put_nowait({"t": "traffic", "d": traffic_snapshot(), "uptime": int(time.time() - S.started)})
            OUT.put_nowait({"t": "diagnostics", "d": {
                "mqtt_received": S.mqtt_received,
                "last_mqtt_topic": S.last_mqtt_topic,
                "last_mqtt_at": S.last_mqtt_at,
                "log_events": S.log_events,
                "last_log_at": S.last_log_at,
                **diagnostics_snapshot(),
            }})
        if S.scan["running"] and time.time() - (S.scan["since"] or 0) > SCAN_TIMEOUT:
            S.scan = {"running": False, "since": None}
            OUT.put_nowait({"t": "scan", "d": S.scan})
            OUT.put_nowait({"t": "toast", "level": "error", "msg": "Netzwerkkarte: keine Antwort nach 20 Minuten"})


async def mqtt_task():
    global MQTT
    while True:
        try:
            c = await mqtt_credentials()
            log.info("MQTT-Ziel: %s:%s", c["host"], c["port"])
            loop = asyncio.get_running_loop()
            MQTT = start_mqtt(loop, c)
            return
        except Exception as e:
            log.error("MQTT-Setup fehlgeschlagen: %s – Retry in 10s", e)
            await asyncio.sleep(10)


@web.middleware
async def ingress_only(request, handler):
    peer = request.remote
    if peer not in INGRESS_IPS and not str(peer or "").startswith("172.30."):
        return web.Response(status=403, text="Nur über Home Assistant Ingress erreichbar")
    return await handler(request)


async def index(request):
    return web.FileResponse(STATIC / "index.html")


async def ws_handler(request):
    ws = web.WebSocketResponse(heartbeat=30)
    await ws.prepare(request)
    await ws.send_str(json.dumps({
        "t": "init",
        "logs": list(S.logs),
        "events": list(S.events),
        "devices": S.devices,
        "live": S.live,
        "map": S.map,
        "bridge": S.bridge,
        "scan": S.scan,
        "buffer": LOG_BUFFER,
        "traffic": traffic_snapshot(),
        "uptime": int(time.time() - S.started),
        "diagnostics": diagnostics_snapshot(),
    }, separators=(",", ":"), default=str))
    S.clients.add(ws)
    try:
        async for msg in ws:
            if msg.type != web.WSMsgType.TEXT:
                continue
            try:
                json.loads(msg.data)
            except Exception:
                pass
    finally:
        S.clients.discard(ws)
    return ws


async def api_scan(request):
    if not S.bridge["mqtt"] or MQTT is None:
        return web.json_response({"ok": False, "error": "MQTT nicht verbunden"}, status=503)
    if S.scan["running"]:
        return web.json_response({"ok": False, "error": "Ein Scan läuft bereits"}, status=409)
    try:
        body = await request.json()
    except Exception:
        body = {}
    include_routes = bool(body.get("routes", MAP_ROUTES)) if isinstance(body, dict) else MAP_ROUTES
    S.scan = {"running": True, "since": time.time()}
    MQTT.publish(f"{BASE}/bridge/request/networkmap", json.dumps({"type": "raw", "routes": include_routes}))
    OUT.put_nowait({"t": "scan", "d": S.scan})
    return web.json_response({"ok": True})


async def api_loglevel(request):
    body = await request.json()
    lvl = body.get("level")
    if lvl not in ("debug", "info", "warning", "error"):
        return web.json_response({"ok": False, "error": "Ungültiges Log-Level"}, status=400)
    if not S.bridge["mqtt"] or MQTT is None:
        return web.json_response({"ok": False, "error": "MQTT nicht verbunden"}, status=503)
    MQTT.publish(
        f"{BASE}/bridge/request/options",
        json.dumps({"options": {"advanced": {"log_level": lvl}}}),
    )
    return web.json_response({"ok": True})


async def api_traffic(request):
    return web.json_response({"ok": True, "traffic": traffic_snapshot(), "uptime": int(time.time() - S.started)})


async def on_startup(app):
    global OUT
    OUT = asyncio.Queue()
    if MAP_FILE.exists():
        try:
            S.map = json.loads(MAP_FILE.read_text())
        except Exception:
            pass
    app["tasks"] = [
        asyncio.create_task(pump()),
        asyncio.create_task(flusher()),
        asyncio.create_task(mqtt_task()),
    ]


async def on_cleanup(app):
    for t in app.get("tasks", []):
        t.cancel()
    if MQTT:
        MQTT.loop_stop()
        MQTT.disconnect()


def make_app():
    app = web.Application(middlewares=[ingress_only])
    app.router.add_get("/", index)
    app.router.add_get("/ws", ws_handler)
    app.router.add_post("/api/scan", api_scan)
    app.router.add_post("/api/loglevel", api_loglevel)
    app.router.add_get("/api/traffic", api_traffic)
    app.router.add_static("/static", STATIC, show_index=False)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


if __name__ == "__main__":
    log.info("Basis-Topic: %s, Log-Puffer: %d", BASE, LOG_BUFFER)
    web.run_app(make_app(), host="0.0.0.0", port=PORT, print=None, access_log=None)
