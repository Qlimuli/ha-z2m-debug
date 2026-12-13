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

logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s: %(message)s")
log = logging.getLogger("z2m_debug")

# --- Config from HA supervisor / options ---
def load_options():
    opts = {}
    for p in ("/data/options.json", "/config/options.json"):
        if Path(p).exists():
            try:
                opts = json.loads(Path(p).read_text())
                break
            except Exception:
                pass
    return opts

OPTS = load_options()
BASE_TOPIC = OPTS.get("base_topic", "zigbee2mqtt")
LOG_BUFFER = int(OPTS.get("log_buffer", 5000))
MAP_INCLUDE_ROUTES = bool(OPTS.get("map_include_routes", False))
MQTT_HOST = OPTS.get("mqtt_host") or os.environ.get("MQTT_HOST") or "core-mosquitto"
MQTT_PORT = int(OPTS.get("mqtt_port") or os.environ.get("MQTT_PORT") or 1883)
MQTT_USER = OPTS.get("mqtt_username") or os.environ.get("MQTT_USER") or ""
MQTT_PASS = OPTS.get("mqtt_password") or os.environ.get("MQTT_PASSWORD") or ""

# State
log_lines = deque(maxlen=LOG_BUFFER)
devices = {}
network_map = {"nodes": [], "links": []}
ws_clients = set()
mqtt_client = None
bridge_state = "unknown"
z2m_log_level = "info"

async def broadcast(msg):
    data = json.dumps(msg)
    dead = []
    for ws in list(ws_clients):
        try:
            await ws.send_str(data)
        except Exception:
            dead.append(ws)
    for ws in dead:
        ws_clients.discard(ws)

def on_mqtt_message(client, userdata, msg):
    try:
        topic = msg.topic
        payload = msg.payload.decode("utf-8", errors="replace")
        if topic == f"{BASE_TOPIC}/bridge/logging":
            handle_log(payload)
        elif topic == f"{BASE_TOPIC}/bridge/state":
            global bridge_state
            bridge_state = payload.strip('"')
            asyncio.get_event_loop().create_task(broadcast({"type": "bridge", "state": bridge_state}))
        elif topic == f"{BASE_TOPIC}/bridge/devices":
            handle_devices(payload)
        elif topic.endswith("/availability"):
            pass
        elif "/" in topic[len(BASE_TOPIC)+1:]:
            # device message for LQI etc
            handle_device_msg(topic, payload)
    except Exception as e:
        log.exception("mqtt msg: %s", e)

def handle_log(payload):
    try:
        obj = json.loads(payload)
    except Exception:
        return
    line = {
        "ts": obj.get("timestamp") or time.strftime("%Y-%m-%d %H:%M:%S"),
        "level": (obj.get("level") or "info").lower(),
        "message": obj.get("message") or "",
        "ns": obj.get("namespace") or "",
    }
    log_lines.append(line)
    asyncio.get_event_loop().create_task(broadcast({"type": "log", "line": line}))

def handle_devices(payload):
    try:
        arr = json.loads(payload)
    except Exception:
        return
    for d in arr:
        ieee = d.get("ieee_address") or d.get("ieee")
        if not ieee:
            continue
        devices[ieee] = {
            "ieee": ieee,
            "friendly_name": d.get("friendly_name") or ieee,
            "type": d.get("type") or "Unknown",
            "network_address": d.get("network_address"),
            "manufacturer": d.get("manufacturer"),
            "model": d.get("model_id") or d.get("model"),
            "power_source": d.get("power_source"),
            "supported": d.get("supported"),
            "definition": d.get("definition"),
            "interviewing": d.get("interviewing"),
            "interview_completed": d.get("interview_completed"),
            "disabled": d.get("disabled"),
            "last_seen": devices.get(ieee, {}).get("last_seen"),
            "linkquality": devices.get(ieee, {}).get("linkquality"),
        }
    asyncio.get_event_loop().create_task(broadcast({"type": "devices", "devices": list(devices.values())}))

def handle_device_msg(topic, payload):
    # topic like zigbee2mqtt/DeviceName
    name = topic[len(BASE_TOPIC)+1:].split("/")[0]
    try:
        obj = json.loads(payload)
    except Exception:
        return
    lqi = obj.get("linkquality")
    if lqi is None:
        return
    for ieee, d in devices.items():
        if d.get("friendly_name") == name or ieee == name:
            d["linkquality"] = lqi
            d["last_seen"] = time.time()
            break

def setup_mqtt():
    global mqtt_client
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    if MQTT_USER:
        client.username_pw_set(MQTT_USER, MQTT_PASS)
    client.on_message = on_mqtt_message
    client.on_connect = lambda c, u, f, rc, p=None: (
        log.info("MQTT connected rc=%s", rc),
        c.subscribe([
            (f"{BASE_TOPIC}/bridge/logging", 0),
            (f"{BASE_TOPIC}/bridge/state", 0),
            (f"{BASE_TOPIC}/bridge/devices", 0),
            (f"{BASE_TOPIC}/#", 0),
        ])
    )
    client.connect(MQTT_HOST, MQTT_PORT, 60)
    client.loop_start()
    mqtt_client = client
    return client

async def ws_handler(request):
    ws = web.WebSocketResponse(heartbeat=30)
    await ws.prepare(request)
    ws_clients.add(ws)
    # initial state
    await ws.send_str(json.dumps({
        "type": "init",
        "logs": list(log_lines),
        "devices": list(devices.values()),
        "map": network_map,
        "bridge": bridge_state,
        "log_level": z2m_log_level,
        "base_topic": BASE_TOPIC,
    }))
    try:
        async for msg in ws:
            if msg.type == web.WSMsgType.TEXT:
                try:
                    data = json.loads(msg.data)
                except Exception:
                    continue
                if data.get("type") == "set_log_level":
                    level = data.get("level")
                    if level in ("error", "warning", "info", "debug") and mqtt_client:
                        mqtt_client.publish(f"{BASE_TOPIC}/bridge/request/options", json.dumps({"options": {"advanced": {"log_level": level}}}))
                elif data.get("type") == "scan_map":
                    if mqtt_client:
                        mqtt_client.publish(f"{BASE_TOPIC}/bridge/request/networkmap", json.dumps({"type": "raw", "routes": MAP_INCLUDE_ROUTES}))
                elif data.get("type") == "clear_logs":
                    log_lines.clear()
                    await broadcast({"type": "logs_cleared"})
    finally:
        ws_clients.discard(ws)
    return ws

async def index(request):
    return web.FileResponse("/app/static/index.html")

async def static_handler(request):
    name = request.match_info["name"]
    path = Path("/app/static") / name
    if path.is_file():
        return web.FileResponse(path)
    raise web.HTTPNotFound()

async def on_startup(app):
    setup_mqtt()
    log.info("Z2M Debug Studio started, MQTT %s:%s topic=%s", MQTT_HOST, MQTT_PORT, BASE_TOPIC)

def main():
    app = web.Application()
    app.router.add_get("/", index)
    app.router.add_get("/static/{name}", static_handler)
    app.router.add_get("/ws", ws_handler)
    app.on_startup.append(on_startup)
    web.run_app(app, host="0.0.0.0", port=8099)

if __name__ == "__main__":
    main()
