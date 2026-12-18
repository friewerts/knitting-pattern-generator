/**
 * Datenformat zwischen App und Sync-Server (nur Typen, wird auch vom Server importiert).
 *
 * Jedes Muster hat auf dem Server zwei Versionsnummern aus einem gemeinsamen, stetig steigenden Zähler:
 * - `rev` steigt bei jeder Änderung (Inhalt, Strickfortschritt, Löschen) und dient als Abholmarke.
 * - `contentRev` steigt nur bei Änderungen am Inhalt (und beim Löschen). Wer Inhalt hochlädt, gibt die
 *   `contentRev` an, auf der seine Änderung beruht; passt sie nicht mehr, antwortet der Server mit 409.
 * Der Strickfortschritt wird getrennt davon nach Zeitstempel zusammengeführt (der neuere gewinnt).
 */

/** Musterdatei-Format (wie `SerializedChart` in src/model/doc.ts), für den Server undurchsichtig. */
export interface SyncChartPayload {
  format: 'maschenwerk-chart';
  id: string;
  name: string;
  updatedAt: number;
  width: number;
  height: number;
  [key: string]: unknown;
}

export interface SyncItem {
  id: string;
  rev: number;
  contentRev: number;
  deleted: boolean;
  /** Zeitpunkt der letzten Inhaltsänderung laut Gerät (ms) */
  updatedAt: number;
  progressRow: number;
  /** Zeitpunkt der letzten Fortschrittsänderung laut Gerät (ms, 0 = nie) */
  progressAt: number;
  /** Fehlt bei gelöschten Mustern und wenn der Abrufende den Inhalt bereits kennt */
  chart?: SyncChartPayload;
}

export interface ChangesResponse {
  items: SyncItem[];
  /** Für den nächsten Abruf als `since` mitgeben */
  cursor: number;
  /** true: Es liegen weitere Änderungen vor (direkt erneut abrufen) */
  more: boolean;
}

export interface PutChartRequest {
  /** contentRev, auf der die Änderung beruht (0 = neu) */
  baseContentRev: number;
  chart: SyncChartPayload;
  progressRow: number;
  progressAt: number;
}

export interface PutProgressRequest {
  progressRow: number;
  progressAt: number;
}

/** Antwort auf Schreibzugriffe; bei 409 enthält `item` den aktuellen Stand inklusive Inhalt. */
export interface ItemResponse {
  item: SyncItem;
}

export interface ErrorResponse {
  error: string;
  message?: string;
}

/** Laufzeit-Konfiguration, die der Server unter /api/config ausliefert. */
export interface RuntimeConfig {
  auth: AuthConfig | null;
}

export interface AuthConfig {
  /** Logto-Adresse, z. B. https://auth.example.com */
  endpoint: string;
  /** App-ID der Single-Page-App in Logto */
  appId: string;
  /** API-Ressource (Indicator) des Sync-Servers in Logto */
  resource: string;
}

/** Header, mit dem ein Gerät sich beim Abrufen zu erkennen gibt (eigene Uploads werden nicht erneut geschickt). */
export const DEVICE_HEADER = 'x-maschenwerk-device';
