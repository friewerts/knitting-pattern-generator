# Maschenwerk – Strickmuster-Generator

Eine Progressive Web App, mit der sich Strickmuster (Strickschriften) einfach erstellen lassen –
im Stil gängiger Chart-Editoren: Kästchenraster mit Reihen- und Maschennummern, Farben, Strickschrift-Symbolen,
Legende und schriftlicher Anleitung. Bilder lassen sich automatisch auf ein konfigurierbares Maschenraster übertragen.

**Live:** https://maschenwerk.fredie.io

Die App läuft **im Browser** und funktioniert nach dem ersten Aufruf auch **offline**. Muster werden lokal im Browser
(IndexedDB) gespeichert und können als Datei gesichert und weitergegeben werden. **Optional** kann man sich über
[Logto](https://logto.io) anmelden – dann werden Muster und Strickfortschritt über alle Geräte synchronisiert.
Ohne Anmeldung funktioniert alles wie bisher.

![Bild umwandeln mit Gestrickt-Vorschau](docs/screenshot-import.jpg)

## Funktionen

**Bild umwandeln**
- Foto oder Grafik auswählen, per Drag & Drop ablegen oder mit Strg+V einfügen
- Ausschnitt mit Rahmen wählen, Breite in Maschen festlegen – die Höhe in Reihen ergibt sich automatisch
  (oder frei wählbar, der Ausschnitt passt sich an)
- **Maschenprobe** berücksichtigen (quadratisch, glatt rechts oder eigene Werte), damit das Motiv nicht verzerrt wird
- Anzahl Farben wählen (2–12); Farbreduktion im wahrnehmungsgerechten OKLab-Farbraum mit Mehrheitsentscheid je Masche
  → klare Kanten ohne Mischfarben, kleine markante Details bleiben erhalten
- Farben per Tipp durch die eigenen Garnfarben ersetzen
- Feinschliff: Einzelmaschen entfernen, Dithering, Helligkeit/Kontrast/Sättigung
- Live-Vorschau als Raster, als **gestricktes Bild** oder im Vergleich zum Original
- Fertige Größe in cm wird angezeigt

**Editor**
- Raster mit Reihennummern (Hinreihen rechts, Rückreihen links, in Runden immer rechts) und Maschennummern von rechts nach links,
  dicke Hilfslinien alle 5 oder 10 Maschen
- Werkzeuge: Stift, Radierer, Füllen, Linie, Rechteck, Auswahl, Pipette, Verschieben – optional **symmetrisch** (links/rechts, oben/unten)
- Auswahl kopieren, ausschneiden, einfügen (auch zwischen Mustern), spiegeln, füllen, **über die ganze Breite/Höhe wiederholen** (Rapport), zuschneiden
- Farbpalette mit Namen (z. B. Garn + Farbnummer), Farben ersetzen/entfernen, Hauptfarbe festlegen
- Strickschrift-Symbole: rechte/linke Masche, Umschlag, Ab- und Zunahmen, verschränkte Maschen, Noppe, Abketten, keine Masche, Zöpfe 1/1, 2/2 und 3/3
- Rückgängig/Wiederholen, Zoom (Mausrad, Trackpad, Pinch-Geste), Tastenkürzel
- Ansichtsoptionen: Gestrickt-Vorschau, Rapport-Vorschau, lange Spannfäden markieren (Fair-Isle)
- Größe ändern mit Ausrichtung, ganzes Muster spiegeln, Strickart (Reihen/Runden), Maschenprobe, Notizen

**Legende & Anleitung**
- Legende mit Farben, Symbolen (Bedeutung auf Hin- und Rückreihe) und Maschenanzahl je Farbe
- Schriftliche Anleitung Reihe für Reihe – inklusive Farbwechseln, erkannten Rapporten (`[2 re, 2 li] 15×`) und Maschenzahl

**Strickmodus**
- Aktuelle Reihe hervorgehoben, noch nicht gestrickte Reihen abgedeckt, Anleitung der Reihe groß angezeigt
- Weiter/zurück per Tipp, Pfeiltasten oder Leertaste; Fortschritt wird gespeichert; Bildschirm bleibt an

**Speichern & Export**
- Automatisches Speichern im Browser, Übersicht mit Vorschaubildern, Duplizieren, Umbenennen, Löschen (mit Rückgängig)
- Musterdatei (`.json`) zum Sichern oder Weitergeben, Sicherung aller Muster in einer Datei
- Export als PNG mit Nummern und Legende (auf dem Handy auch direkt teilen)
- Drucken / PDF: Raster wird mit wählbarer Kästchengröße auf A4-Seiten verteilt, mit Legende und Anleitung
- Anleitung als Textdatei

**Konto & Synchronisierung (optional)**
- Anmelden über die eigene Logto-Instanz; ohne Anmeldung bleibt alles lokal
- Muster, Änderungen, Löschungen und der Strickfortschritt erscheinen auf allen angemeldeten Geräten –
  auch in einem gerade geöffneten Muster (z. B. am Handy stricken, am Rechner mitlesen)
- Offline weiterarbeiten: Änderungen werden hochgeladen, sobald wieder Netz da ist
- Strickfortschritt wird getrennt vom Inhalt abgeglichen (der neuere Stand gewinnt), daher keine Konflikte beim Stricken
- Wurde dasselbe Muster auf zwei Geräten gleichzeitig bearbeitet, bleibt die neuere Fassung und die andere wird als
  Kopie „(Konflikt)“ gesichert – es geht nichts verloren
- Beim Abmelden wahlweise auch die Muster vom Gerät entfernen (z. B. auf fremden Geräten)

**PWA**
- Installierbar auf Handy, Tablet und Desktop, offline nutzbar, Hinweis bei neuer Version
- Hell-/Dunkelmodus, Deutsch und Englisch, Bedienung per Maus, Touch und Stift

| Editor mit Legende | Strickmodus | Handy |
| --- | --- | --- |
| ![Editor](docs/screenshot-editor.png) | ![Strickmodus](docs/screenshot-knitting.png) | ![Handy](docs/screenshot-mobile.png) |

## Entwicklung

Voraussetzung: Node.js 22 oder neuer.

```bash
npm install
npm run dev          # Entwicklungsserver auf http://localhost:5173 (ohne Login)
npm test             # Unit-Tests (Vitest), inkl. Sync-Server und Abgleich zwischen zwei Geräten
npm run test:e2e     # End-to-End-Tests (Playwright) gegen den echten Server und einen Test-Login-Dienst
npm run typecheck    # TypeScript-Prüfung (App und Server)
npm run build        # Produktions-Build nach dist/
npm start            # Server: liefert dist/ aus und stellt die Sync-API bereit (Port 8080)
npm run icons        # App-Icons neu erzeugen (scripts/generate-icons.mjs)
```

Login und Synchronisierung lokal ausprobieren (Test-Login-Dienst statt Logto, beliebiger Benutzername):

```bash
node e2e/mock-oidc.ts &   # Test-Login auf http://localhost:4180
npm run build
PORT=8080 LOGTO_ENDPOINT=http://localhost:4180 LOGTO_APP_ID=dev LOGTO_API_RESOURCE=http://localhost:8080/api npm start
```

Der Server braucht Node.js 22.18 oder neuer (TypeScript wird direkt ausgeführt, Datenbank über das eingebaute `node:sqlite`).
Für `npm run dev` mit Login den Server wie oben starten und `API_PROXY=http://localhost:8080 npm run dev` verwenden.

### Projektstruktur

```
src/
  model/        Datenmodell: Raster, Symbole, Farben, Anleitung, Serialisierung (ohne DOM, getestet)
  image/        Bild → Raster: Farbreduktion (k-means++ in OKLab), Dithering, Glätten, Web Worker
  render/       Canvas-Zeichnen: Raster, Symbole, Nummern, Gestrickt-Vorschau, Vorschaubilder
  editor/       Editor: Zustand mit Rückgängig, Canvas-Steuerung (Werkzeuge, Gesten), Panels, Dialoge
  import/       Dialog „Bild umwandeln“ mit Zuschneiden und Vorschau
  export/       PNG, Druckansicht, Downloads
  storage/      IndexedDB-Speicher mit Fallback, Synchronisierungsstand je Muster
  sync/         Login (Logto, wird erst bei Bedarf geladen), Abgleich mit dem Server, Konto-Zustand
  pages/        Startseite, „Neues Muster“, Konto-Menü
  i18n/         Texte (Deutsch/Englisch)
server/         Node-Server: liefert die App aus, Sync-API mit Logto-Token-Prüfung, SQLite-Speicher
deploy/         Docker-Swarm-Stack
tests/          Unit-Tests
e2e/            Playwright-Tests und Test-Login-Dienst (mock-oidc.ts)
```

### Wie die Synchronisierung funktioniert

- Die App bleibt „offline zuerst“: Alles wird zuerst lokal gespeichert, der Abgleich läuft im Hintergrund
  (beim Start, kurz nach Änderungen, alle 30 Sekunden bei geöffneter App, beim Wiederherstellen der Verbindung).
- Der Server vergibt je Änderung eine fortlaufende Nummer; Geräte holen nur ab, was seit ihrem letzten Abruf neu ist,
  und eigene Uploads nicht noch einmal.
- Inhalt und Strickfortschritt haben getrennte Zeitstempel. Inhalt wird mit Versionsprüfung hochgeladen
  (bei gleichzeitiger Änderung: neuere Fassung behalten, andere als Kopie), der Fortschritt nach „neuester gewinnt“.
- Die API prüft das Logto-Zugriffstoken (JWT, Signatur über die JWKS von Logto, Aussteller und API-Ressource) und
  trennt die Daten strikt nach Benutzer-ID (`sub`).

## Veröffentlichen (Docker Swarm, maschenwerk.fredie.io)

App und Sync-Server laufen zusammen in **einem** Container (`Dockerfile`). Der Workflow `.github/workflows/deploy.yml`
prüft bei jedem Push Typen und Tests und baut das Image; auf `main` (und bei Tags `v*`) wird es als
`ghcr.io/friewerts/knitting-pattern-generator` veröffentlicht (`latest`, `sha-…`, ggf. Versionsnummer).
Bei Pull Requests wird das Image nur gebaut.

### 1. Logto einrichten (einmalig, in der Logto-Konsole)

1. **Anwendung** anlegen, Typ **Single Page App** (z. B. „Maschenwerk“):
   - *Redirect URI*: `https://maschenwerk.fredie.io/callback`
   - *Post sign-out redirect URI*: `https://maschenwerk.fredie.io/`
   - Die **App-ID** notieren → `LOGTO_APP_ID`
2. **API-Ressource** anlegen (z. B. „Maschenwerk Sync“):
   - *API identifier*: `https://maschenwerk.fredie.io/api` → `LOGTO_API_RESOURCE` (muss exakt übereinstimmen)
   - Berechtigungen (Scopes) sind nicht nötig.
3. Die Adresse der Logto-Instanz (z. B. `https://auth.fredie.io`, ohne `/oidc`) → `LOGTO_ENDPOINT`.

### 2. Stack starten

```bash
export LOGTO_ENDPOINT=https://<logto-adresse>
export LOGTO_APP_ID=<app-id>
# optional: LOGTO_API_RESOURCE, MASCHENWERK_TAG, PROXY_NETWORK (Standard traefik-public), CERT_RESOLVER
docker stack deploy -c deploy/stack.yml maschenwerk
```

`deploy/stack.yml` enthält Traefik-Labels für `maschenwerk.fredie.io` als Beispiel – an den eigenen Reverse-Proxy
anpassen. Der Container lauscht auf Port 8080 und speichert die Datenbank (SQLite) im Volume `/data`; deshalb läuft
genau eine Instanz. Bei mehreren Swarm-Knoten den Dienst per `placement` an den Knoten mit dem Volume binden.
Ein Update: neues Image bauen lassen (Push auf `main`), dann `docker service update --image
ghcr.io/friewerts/knitting-pattern-generator:latest maschenwerk_app` oder den Stack erneut deployen. Ist das Paket in
GHCR privat, braucht der Swarm Zugangsdaten (`docker login ghcr.io`, Deploy mit `--with-registry-auth`) – oder das
Paket in den Paket-Einstellungen auf GitHub öffentlich schalten.

DNS: `maschenwerk.fredie.io` muss auf den Swarm (bzw. den Reverse-Proxy) zeigen, nicht mehr auf GitHub Pages.

| Variable | Bedeutung |
| --- | --- |
| `LOGTO_ENDPOINT` | Adresse der Logto-Instanz. Ohne die drei `LOGTO_*`-Variablen läuft die App ohne Login. |
| `LOGTO_APP_ID` | App-ID der Single Page App |
| `LOGTO_API_RESOURCE` | API-Ressource (Indicator), Standard im Stack `https://maschenwerk.fredie.io/api` |
| `LOGTO_JWKS_URL` | optional: interne Adresse der Logto-Schlüssel, z. B. `http://logto:3001/oidc/jwks` |
| `MAX_CHARTS_PER_USER`, `MAX_STORAGE_MB_PER_USER`, `MAX_CHART_MB` | Grenzen je Konto (Standard 2000 Muster, 500 MB, 4 MB je Muster) |
| `BASE_PATH` | Unterpfad, falls die App nicht im Wurzelpfad liegt (beim Bauen als Build-Argument und im Container gleich setzen) |

Die Datenbank lässt sich im laufenden Betrieb sichern, z. B. mit
`docker exec <container> node -e "new (require('node:sqlite').DatabaseSync)('/data/maschenwerk.db').exec(\"VACUUM INTO '/data/backup.db'\")"`.

Ohne Server (z. B. reines statisches Hosting von `dist/`) funktioniert die App weiterhin – nur ohne Login.

## Datenschutz

Ohne Anmeldung bleiben alle Bilder und Muster auf dem eigenen Gerät; außer dem Laden der App gibt es keine
Server-Kommunikation. Mit Anmeldung werden Muster (Raster, Farben, Name, Notizen) und Strickfortschritt auf dem
eigenen Server gespeichert – getrennt je Konto. Die Bilder, aus denen Muster umgewandelt werden, verlassen das Gerät nie.
Da Browser lokale Daten unter Umständen löschen (z. B. beim Aufräumen von Website-Daten), bittet die App um dauerhafte
Speicherung – ohne Konto sollten wichtige Muster trotzdem regelmäßig mit „Alle sichern“ als Datei gesichert werden.
