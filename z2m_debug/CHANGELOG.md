# Changelog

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
