#!/usr/bin/env python3
"""Z2M Debug Studio – Backend.

Hängt sich per MQTT an Zigbee2MQTT, puffert die Logs (bridge/logging),
merkt sich Geräte, Live-LQI und die letzte Netzwerkkarte und schickt alles
per WebSocket an die Oberfläche (Ingress).
"""
import asyncio
import json
import logging
import os
import time
from collections import deque
from pathlib import Path

import paho.mqtt.client as mqtt
from aiohttp import ClientSession, web

logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s: %(message)s", datefmt="%H:%M:%S")
log = logging.getLogger("z2m-debug")

OPT_FILE = Path(os.environ.get("OPTIONS_FILE", "/data/options.json"))
OPT = json.loads(OPT_FILE.read_text()) if OPT_FILE.exists() else {}
BASE = (OPT.get("base_topic") or "zigbee2mqtt").strip("/")
LOG_BUFFER = int(OPT.get("log_buffer") or 5000)
MAP_ROUTES = bool(OPT.get("map_include_routes", False))
PORT = int(os.environ.get("PORT", "8099"))
STATIC = Path(__file__).parent / "static"
MAP_FILE = Path(os.environ.get("MAP_FILE", "/data/lastmap.json"))
SCAN_TIMEOUT = 20 * 60
INGRESS_IPS = {"172.30.32.2", "127.0.0.1", "::1"}

MQTT = None
OUT: "asyncio.Queue" = None  # wird in on_startup angelegt


class State:
    def __init__(self):
        self.logs = deque(maxlen=LOG_BUFFER)
        self.devices = {}  # ieee -> Info
        self.live = {}  # friendly_name -> {lqi, seen, batt, online}
        self.dirty = set()
        self.map = None
        self.bridge = {"state": "unknown", "version": None, "coordinator": None, "log_level": None, "mqtt": False}
        self.scan = {"running": False, "since": None}
        self.clients = set()


S = State()


def now_ms():
    return int(time.time() * 1000)


def jload(raw):
    try:
        return json.loads(raw)
    except Exception:
        return None


def push_bridge():
    OUT.put_nowait({"t": "bridge", "d": S.bridge})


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
            "routes": len(l.get("routes") or []),
        })
    return {"ts": now_ms(), "nodes": nodes, "links": links}


def handle(topic, raw):
    """Läuft im asyncio-Loop (per call_soon_threadsafe aus dem MQTT-Thread)."""
    if not topic.startswith(BASE + "/"):
        return
    rel = topic[len(BASE) + 1:]

    if rel == "bridge/logging":
        d = jload(raw)
        if isinstance(d, dict):
            e = {
                "ts": now_ms(),
                "level": str(d.get("level", "info")).lower(),
                "ns": d.get("namespace") or "z2m",
                "msg": str(d.get("message", "")),
            }
            S.logs.append(e)
            OUT.put_nowait({"t": "log", "e": e})

    elif rel == "bridge/state":
        d = jload(raw)
        S.bridge["state"] = d.get("state") if isinstance(d, dict) else (raw.decode(errors="ignore").strip() or "unknown")
        push_bridge()

    elif rel == "bridge/info":
        d = jload(raw)
        if isinstance(d, dict):
            S.bridge["version"] = d.get("version")
            S.bridge["coordinator"] = (d.get("coordinator") or {}).get("type")
            S.bridge["log_level"] = ((d.get("config") or {}).get("advanced") or {}).get("log_level")
            push_bridge()

    elif rel == "bridge/devices":
        d = jload(raw)
        if isinstance(d, list):
            devs = {}
            for x in d:
                ieee = x.get("ieee_address")
                if not ieee:
                    continue
                df = x.get("definition") or {}
                devs[ieee] = {
                    "ieee": ieee,
                    "name": x.get("friendly_name"),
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
            S.devices = devs
            OUT.put_nowait({"t": "devices", "d": devs})

    elif rel == "bridge/response/networkmap":
        d = jload(raw)
        S.scan = {"running": False, "since": None}
        if isinstance(d, dict) and d.get("status") == "ok":
            S.map = slim_map((d.get("data") or {}).get("value") or {})
            try:
                MAP_FILE.write_text(json.dumps(S.map))
            except Exception as err:  # nicht kritisch
                log.warning("Karte konnte nicht gespeichert werden: %s", err)
            OUT.put_nowait({"t": "map", "d": S.map})
        else:
            err = d.get("error") if isinstance(d, dict) else raw[:200]
            OUT.put_nowait({"t": "toast", "level": "error", "msg": f"Netzwerkkarte fehlgeschlagen: {err}"})
        OUT.put_nowait({"t": "scan", "d": S.scan})

    elif rel.startswith("bridge/"):
        return

    elif rel.endswith("/availability"):
        name = rel[: -len("/availability")]
        d = jload(raw)
        st = d.get("state") if isinstance(d, dict) else raw.decode(errors="ignore").strip()
        S.live.setdefault(name, {})["online"] = st == "online"
        S.dirty.add(name)

    elif rel.endswith(("/set", "/get")) or "/set/" in rel or "/get/" in rel:
        return

    else:
        d = jload(raw)
        if isinstance(d, dict):
            L = S.live.setdefault(rel, {})
            L["seen"] = now_ms()
            if isinstance(d.get("linkquality"), (int, float)):
                L["lqi"] = d["linkquality"]
            if isinstance(d.get("battery"), (int, float)):
                L["batt"] = d["battery"]
            S.dirty.add(rel)


def set_mqtt(ok):
    S.bridge["mqtt"] = ok
    push_bridge()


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
    return {"host": d["host"], "port": int(d["port"]), "username": d.get("username"),
            "password": d.get("password"), "ssl": bool(d.get("ssl"))}


def start_mqtt(loop, c):
    try:
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="z2m-debug-studio")
    except AttributeError:  # paho 1.x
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
        log.info("MQTT verbunden, abonniere %s/#", BASE)
        cl.subscribe(f"{BASE}/#")
        loop.call_soon_threadsafe(set_mqtt, True)

    def on_disconnect(cl, userdata, *a):
        log.warning("MQTT getrennt")
        loop.call_soon_threadsafe(set_mqtt, False)

    def on_message(cl, userdata, msg):
        loop.call_soon_threadsafe(handle, msg.topic, msg.payload)

    client.on_connect = on_connect
    client.on_disconnect = on_disconnect
    client.on_message = on_message
    client.reconnect_delay_set(1, 30)
    client.connect_async(c["host"], c["port"], keepalive=60)
    client.loop_start()
    return client


async def broadcast(msg):
    data = json.dumps(msg, separators=(",", ":"))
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
    while True:
        await asyncio.sleep(1)
        if S.dirty:
            d = {n: S.live[n] for n in S.dirty if n in S.live}
            S.dirty.clear()
            OUT.put_nowait({"t": "live", "d": d})
        if S.scan["running"] and time.time() - S.scan["since"] > SCAN_TIMEOUT:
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
        "t": "init", "logs": list(S.logs), "devices": S.devices, "live": S.live,
        "map": S.map, "bridge": S.bridge, "scan": S.scan, "buffer": LOG_BUFFER,
    }, separators=(",", ":")))
    S.clients.add(ws)
    try:
        async for msg in ws:
            if msg.type == web.WSMsgType.TEXT:
                try:
                    data = json.loads(msg.data)
                except Exception:
                    continue
                # Frontend commands can be extended here
                pass
    finally:
        S.clients.discard(ws)
    return ws


async def api_scan(request):
    if not S.bridge["mqtt"] or MQTT is None:
        return web.json_response({"ok": False, "error": "MQTT nicht verbunden"}, status=503)
    if S.scan["running"]:
        return web.json_response({"ok": False, "error": "Ein Scan läuft bereits"}, status=409)
    S.scan = {"running": True, "since": time.time()}
    MQTT.publish(f"{BASE}/bridge/request/networkmap", json.dumps({"type": "raw", "routes": MAP_ROUTES}))
    OUT.put_nowait({"t": "scan", "d": S.scan})
    return web.json_response({"ok": True})


async def api_loglevel(request):
    body = await request.json()
    lvl = body.get("level")
    if lvl not in ("debug", "info", "warning", "error"):
        return web.json_response({"ok": False, "error": "Ungültiges Log-Level"}, status=400)
    if not S.bridge["mqtt"] or MQTT is None:
        return web.json_response({"ok": False, "error": "MQTT nicht verbunden"}, status=503)
    MQTT.publish(f"{BASE}/bridge/request/options", json.dumps({"options": {"advanced": {"log_level": lvl}}}))
    return web.json_response({"ok": True})


async def on_startup(app):
    global OUT
    OUT = asyncio.Queue()
    if MAP_FILE.exists():
        try:
            S.map = json.loads(MAP_FILE.read_text())
        except Exception:
            pass
    app["tasks"] = [asyncio.create_task(pump()), asyncio.create_task(flusher()), asyncio.create_task(mqtt_task())]


async def on_cleanup(app):
    for t in app["tasks"]:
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
    app.router.add_static("/static", STATIC, show_index=False)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


if __name__ == "__main__":
    log.info("Basis-Topic: %s, Log-Puffer: %d", BASE, LOG_BUFFER)
    web.run_app(make_app(), host="0.0.0.0", port=PORT, print=None, access_log=None)
