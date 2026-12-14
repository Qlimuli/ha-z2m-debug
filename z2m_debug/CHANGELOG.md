# Changelog

## 0.6.1
- Strukturierte Zigbee2MQTT-Geräteereignisse auf `bridge/event` werden jetzt separat empfangen statt wie zuvor verworfen.
- Geräte-Anmeldungen (`device_joined`) und Netzwerkaustritte (`device_leave`) erscheinen live in der Übersicht.
- Ereignisse bleiben im Speicherpuffer erhalten und werden beim Öffnen/Neuladen der GUI initial übertragen.
- Die bisherige Erkennung aus Logmeldungen bleibt als Rückwärtskompatibilität erhalten.

## 0.2.0
- MQTT-Normalverkehr wird nicht mehr pauschal als Fehler klassifiziert.
- MQTT-Verbindungsprobleme werden nur bei konkreten Fehler-/Abbruchsignalen als Problem gezählt.
- Adapter-/Coordinator-Kategorien reagieren nicht mehr auf bloße Namespace-Nennungen.
- MQTT-Diagnose zeigt Geräte-Updates, Bridge-/Systemmeldungen, Verfügbarkeit und Befehle getrennt; die Top-Topics sind einklappbar.
- Übersicht zählt erkannte Probleme getrennt von normalen Ereignissen; Fehlerklicks filtern weiterhin auf die ausgewählte Fehlerkategorie.


## 0.1.9
- Zigbee Ember Route-Fehler mit Unterstrich werden zuverlässig erkannt und als Routing-Probleme klassifiziert.
- `ROUTE_ERROR_ADDRESS_CONFLICT` erhält eine eigene Kategorie mit erklärendem Hinweis.
- Ember/EZSP-Namespace allein löst keine falsche Adapter-Fehlerklassifizierung mehr aus.

## 0.1.8
- Fehler beim Öffnen der Log-Kategorien behoben: Die Tab-Umschaltung verwendete einen Einzel-Element-Selektor statt einer Elementliste und brach deshalb beim Antippen ab.


## 0.1.7
- Log-Puffer standardmäßig auf bis zu 50.000 Live-Meldungen erweitert.
- Problemklassifizierung um Funk-, Routing-, Adapter-, USB-, Datenbank-, Konfigurations-, Pairing-, OTA-, Authentifizierungs- und Verfügbarkeitsfehler erweitert.
- Jede Warnung und jeder Fehler bleibt durch Fallback-Kategorien sichtbar, auch wenn kein spezifisches Muster passt.
- Kategorien unter „Was das Log sagt“ sind anklickbar und öffnen die unveränderten Originalmeldungen im Log-Tab, ungefiltert nach Gruppierung.


## 0.1.6
- SVG-Knoten wieder sichtbar mit Farben je Gerätetyp.
- Mobile Netzwerkkarte skaliert auf lesbare Höhe und lässt horizontale Ebenen verschieben.
- Geräteprobleme ordnen nur bekannte Gerätenamen oder IEEE-Adressen zu; Feldnamen wie elapsed/last_seen werden nicht mehr als Geräte angezeigt.
- Live-Diagnose erweitert um MQTT-Topic-Verteilung, Z2M-Log-Level/-Ausgabe sowie Geräte-, Mesh- und Traffic-Zähler.
- Diagnosehinweis erkennt fehlende MQTT-Logausgabe in Zigbee2MQTT.


## 0.1.5
- Netzwerkkarte horizontal von links nach rechts: Coordinator links, dahinter Router- und Endgeräte-Ebenen.
- Nur noch ein übersichtlicher Verbindungsbaum statt aller redundanten Mesh-Verbindungen.
- Geräte auf der Karte sind antippbar und öffnen ein Detailfeld mit Name, Typ, Modell, LQI, Netzwerkadresse und IEEE.
- Zoom/Einpassen berücksichtigt die dynamische Größe des horizontalen Layouts.


## 0.1.4
- Traffic zählt Gerätemeldungen nur einmal; IEEE-Aliase werden nicht mehr als zweite Kopie des gleichen Pakets gespeichert.
- Diagnosehinweis verwendet das tatsächlich konfigurierte MQTT-Basis-Topic.
- „Einpassen“ skaliert auch sehr große Zigbee-Netze vollständig; Browser-Zoom bleibt für Barrierefreiheit verfügbar.

## 0.1.3
- Gerätelisten und Problemübersichten zeigen lesbare Zigbee2MQTT-Namen statt IEEE-Adressen, soweit das Gerät bekannt ist.
- Netzwerkkarte mit Zoom, Verschieben per Maus/Touch, Zwei-Finger-Zoom, Einpassen und Gerätesuche.
- Netzwerkknoten werden nach Netzwerkabstand gruppiert und Verbindungen dezenter dargestellt.
- Mobile Geräte- und Traffic-Ansichten verwenden responsive Karten statt überbreiter Tabellen; Layout, Typografie, Legende und Bedienelemente überarbeitet.

## 0.1.2
- MQTT-Diagnose trennt empfangene Nachrichten, bridge/logging-Topics, gültige Log-Einträge und fehlerhafte Payloads.
- MQTT-Callback verarbeitet Nachrichten ausschließlich sicher im asyncio-Hauptloop; Subscription-Auswertung kompatibel mit Paho 1.x/2.x.
- Leere Log-Ansichten erklären anhand der Verbindungsmesswerte, wo der Datenfluss stoppt.
- Mobile Darstellung für schmale Displays überarbeitet: lesbare Log-Zeilen, zweispaltige Kennzahlen, passende Tabellen- und Kartenhöhen sowie Touch-freundliche Bedienelemente.

## 0.1.1
- MQTT-Empfang und Subscription werden robuster überwacht; Diagnosewerte zeigen zuletzt empfangene Topics und Log-Events.
- Traffic-WebSocket-Ereignisse werden jetzt in der Oberfläche verarbeitet und dargestellt.
- MQTT-Abonnement mit QoS 1 und bestätigter Subscription.

## 0.1.0
- Erste Version: Live-Log mit Problem-Erkennung, Übersicht, Geräteliste, Log-Import, Live-Netzwerkkarte
