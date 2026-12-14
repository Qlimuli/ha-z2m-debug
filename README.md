# Z2M Debug Studio – Home-Assistant-Add-on

Macht das Zigbee2MQTT-Log lesbar und zeigt das Mesh live als Karte. Gedacht für die Fehlersuche bei
Routing-Fehlern, fehlgeschlagenen Zustellungen und Geräten, die kurz auf Empfang 0 fallen.

## Installation

1. Home Assistant → **Einstellungen → Add-ons → Add-on-Store → ⋮ → Repositories**
2. `https://github.com/Qlimuli/ha-z2m-debug` hinzufügen
3. **Z2M Debug Studio** installieren, starten und „In Seitenleiste anzeigen“ aktivieren

Voraussetzung: Zigbee2MQTT und ein MQTT-Broker (Mosquitto-Add-on). Die MQTT-Zugangsdaten holt sich das Add-on
automatisch vom Supervisor.

## Funktionen

| Bereich | Inhalt |
|---|---|
| Übersicht | Aufgeräumtes Dashboard mit priorisierten Hinweisen, Geräte-An-/Abmeldungen, bereinigten Problemzahlen, betroffenen Geräten und einklappbaren Detailanalysen |
| Log | Live-Log mit Level-/Kategorie-/Textfilter, gleiche Meldungen gebündelt, Gerät pro Zeile anklickbar, Export, Umschalten des Z2M-Log-Levels |
| Netzwerkkarte | Mesh als Graph mit LQI, Offline-Geräten, Routingtabellen-Option und Geräte-Details |
| Geräte | Gerätekarte/-tabelle mit Online-Status, LQI, Batterie, Interview-Status und Unterstützung durch Zigbee2MQTT |
| Log importieren | Z2M-Logdatei hineinziehen oder einfügen – gleiche Analyse wie live |

### Adresskonflikt-Analyse

Die Analyse zählt `ROUTE_ERROR_ADDRESS_CONFLICT`-Meldungen und sucht nur im Zeitfenster von ±20 Sekunden nach expliziten Geräteereignissen: Netzwerkadressänderungen, Announcements/Rejoins und Netzwerk-Abmeldungen. Beliebige Logaktivität, MQTT-Telegramme und häufig sendende Geräte werden nicht als Beleg gewertet. Angezeigte Geräte bleiben Hinweise, keine bestätigten Verursacher. Die Meldung `for "0"` benennt kein Gerät: `0x0000` ist die Coordinator-Netzwerkadresse. Wenn kein konkretes Begleitereignis mit Geräteidentität vorliegt, zeigt die Analyse bewusst keine Kandidaten an.

### Fehlerpfade und KI-Expertenexport

Die Pfadanalyse ordnet Problemereignisse anhand expliziter Log-Gerätebezüge bekannten Geräten zu, ermittelt die Top-Geräte und berechnet kürzeste Wege über die Nachbarverbindungen der letzten Netzwerkkarte. Gemeinsame Router dieser geschätzten Pfade werden als mögliche Sammelpunkte angezeigt. Das ist keine Garantie für den tatsächlich verwendeten Paketpfad. Beim Netzwerkscan kann „Routingtabellen abfragen“ aktiviert werden; verfügbare Route-Einträge werden mitgespeichert.

Der KI-Expertenexport erzeugt zwei Dateien:
- Markdown-Bericht mit Fehlerübersicht, Top-Geräten, Pfadmethodik, möglichen gemeinsamen Routern und sämtlichen Logzeilen aus dem aktuellen Puffer.
- JSON-Diagnosepaket mit Logs, Geräteinformationen, Live-Zuständen, Traffic-Zählern, Netzwerkkarte und Routingtabellen.

Der Export umfasst nur Daten, die Z2M Debug Studio aktuell im Speicher hat. Er ist keine vollständige historische Z2M-Logdatei, wenn ältere Logs bereits aus dem Puffer gefallen sind. Vor dem Teilen bitte Gerätenamen, IEEE-Adressen und Log-Inhalte auf sensible Informationen prüfen.

### Erkannte Problemarten

Routing-Fehler, fehlende Bestätigung (`MAC_NO_ACK`), Funkkanal belegt (`CHANNEL_ACCESS_FAILURE`), Zustellung fehlgeschlagen,
Timeouts, Adapter-/Coordinator-Meldungen, Interview-/Konfigurationsfehler, MQTT-Probleme und Geisterknoten.
Meldungen unterhalb von „Warnung“ (Debug-Log) werden nur bei eindeutigen Mustern markiert.

## Hinweise

* **Karte scannen** fragt jedes Gerät nach seinen Nachbarn. Das erzeugt viel Funkverkehr – in großen Netzen dauert es
  mehrere Minuten. Nicht während laufender Probleme „zur Probe“ mehrfach starten.
* Die Live-LQI-Farben kommen ohne Scan aus den normalen Gerätemeldungen; der Scan liefert nur die Verbindungen.
* Für Details braucht Z2M das Log-Level `debug`. Das Add-on kann es umschalten, Z2M speichert es dauerhaft –
  danach wieder auf `info` stellen.
* Das Add-on ist nur über die Home-Assistant-Seitenleiste (Ingress) erreichbar und schreibt nichts in die Z2M-Konfiguration,
  außer dem Log-Level auf ausdrücklichen Klick.

## Optionen

| Option | Standard | Bedeutung |
|---|---|---|
| `base_topic` | `zigbee2mqtt` | MQTT-Basis-Topic von Z2M |
| `log_buffer` | `50000` | Anzahl Log-Zeilen im Speicher |
| `map_include_routes` | `false` | Routing-Tabellen beim Scan mit abfragen (langsamer) |
| `mqtt_host`, `mqtt_port`, `mqtt_username`, `mqtt_password` | leer | Nur nötig, wenn der Broker nicht automatisch erkannt wird |


### Diagnose-Verbesserungen in 0.5.0

- Ember-Routingfehler mit dezimaler NWK-Adresse werden über die Geräteliste bekannten Geräten zugeordnet (z. B. `for "39379"`). Die Coordinator-Adresse `0` bleibt bewusst unzuordnet.
- Die Übersicht zeigt Hinweise zu kritisch niedrigen Batteriewerten, Offline-Geräten und den am stärksten betroffenen Geräten.
- Geräteansicht zeigt den zuletzt empfangenen Batteriewert, sofern das Gerät ihn meldet.
- Gerätehinweise sind Untersuchungsansätze, keine automatische Defektdiagnose.


### Verbesserungen in 0.6.0

- Dashboard neu gegliedert: zuerst priorisierte Gerätehinweise, danach betroffene Geräte und Fehlerarten; Netzwerkanalyse und technische Diagnose sind einklappbar.
- Normale MQTT-Payloads werden nicht mehr als Fehler analysiert. Dadurch zählen Felder wie `occupancy_timeout` oder gültige IEEE-Adressen mit führenden Nullen nicht mehr fälschlich als Timeout-/Geistergerätefehler.
- Erfolgreiche Interviews werden nicht mehr als Konfigurationsfehler gezählt; nur fehlgeschlagene Interview-/Bind-/Reporting-Schritte.
- `No converter available for 'get' 'state' (undefined)` wird als Befehl ohne gültiges Ziel eingeordnet und nicht einem Funkgerät zugeschrieben.
- Fehlgeschlagene LQI-Abfragen sind von echten Zustellungs-/Funkfehlern getrennt.
- Join-/Leave-Ereignisse werden sichtbar gemacht. Geräte mit nicht unterstütztem Modell und Interviewstatus werden in der Geräteliste deutlicher gekennzeichnet.
- Green-Power-Geräte werden beim fehlgeschlagenen Interview gesondert behandelt, damit sie nicht automatisch wie normale Zigbee-Endgeräte bewertet werden.
