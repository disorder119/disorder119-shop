// DHL-Abholorte fuer die Kasse: Packstationen, Postfilialen und Paketshops
// in der Naehe der eingegebenen PLZ.
//
//   GET /versand/abholorte?plz=63739&strasse=Nelseestrasse%2025
//
// Quelle im Normalfall: OpenStreetMap (abholorte-osm.js, ODbL) - eingelesen
// vom Cron, die Suche selbst fragt nur D1 (Mitte der PLZ, naechste Orte; die
// Strasse bleibt dabei unbenutzt). Die Antwort traegt dann quelle: "osm" und
// den Quellenvermerk, den die Kasse unter Liste und Karte zeigt. Den DHL
// Unified Location Finder fragt die Suche nur mit DHL_STANDORTSUCHE = "an"
// (siehe unten); ohne beides: ABHOLORTE_NICHT_EINGERICHTET.
//
// Der Schluessel (DHL_PRIVAT_API_KEY, App "Disorder119 Shop") bleibt auf dem
// Server. An DHL gehen nur PLZ und Strasse, nie Name oder E-Mail der Kundin.
//
// Nutzungsbedingungen (Inhaber 05.11.2026: "nur, was erlaubt ist"): Die
// Location-Finder-Bedingungen verbieten, Standortdaten in irgendeiner Form zu
// speichern, und sehen die Anzeige nur zusammen mit Standorten anderer
// Paketdienste vor (developer.dhl.com/api-reference/location-finder). Deshalb
// gibt es keinen Zwischenspeicher, und die Suche ist aus, solange
// DHL_STANDORTSUCHE nicht "an" ist. Die schriftliche Freigabe kam am
// 03.12.2026 (DHL Developer Portal, Ticket 330984): Da der Shop nur mit DHL
// versendet, duerfen nur DHL-Standorte gezeigt werden. Quellenvermerk in der
// Kasse: "Standortdaten: DHL".
// Ohne Suche gibt die Kundin Nummer, PLZ und Ort selbst ein (Kasse: "Nummer
// selbst eingeben", mit Link zur DHL-Standortsuche) - Packstation und Filiale
// bleiben damit moeglich.
//
// Dazu die Pruefung beim Bestellen: Wer an eine Packstation oder Filiale
// bestellt, schickt Nummer, PLZ und Ort des Abholorts und die DHL-Postnummer.
// Die ist an beiden Pflicht - die DHL-Online-Frankierung (dhl-qr.js) nimmt
// Packstation und Postfiliale nur mit Postnummer an. Daraus wird die
// Lieferadresse: "Packstation 123" bzw. "Postfiliale 456", die Postnummer im
// Adresszusatz.
import { safeText } from "./commerce-core.js";
import { bundeslandZurPlz } from "./adresse.js";
import { landAusSchluessel, luftbildFuer } from "./karte.js";
import { kontingentBelegen } from "./kontingent.js";
import { anschlussVonIp, ipPepper } from "./privacy-security.js";
import { OSM_QUELLENVERMERK, osmAbholorteSuchen } from "./abholorte-osm.js";

const FINDER = "https://api.dhl.com/location-finder/v1/find-by-address";
const MAX_ORTE = 15;

export function standortsucheAktiv(env = {}) {
  return String(env?.DHL_STANDORTSUCHE || "").trim().toLowerCase() === "an";
}
const OEFFENTLICHE_ORIGINS = Object.freeze([
  "https://disorder119.com",
  "https://www.disorder119.com",
  "http://localhost:8765",
]);

export const ZUSTELLARTEN = Object.freeze(["haustuer", "packstation", "filiale"]);

export class AbholortError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function isAbholorteRoute(url) {
  return url.pathname.replace(/\/+$/, "") === "/versand/abholorte";
}

// ------------------------------------------------------------------ DHL-Antwort

// Ein Eintrag des Location Finders -> was die Kasse braucht. Nur Orte, an
// denen man Pakete abholen kann; Packstation (locker) oder Filiale
// (postoffice, servicepoint = DHL Paketshop - beide werden als "Postfiliale"
// adressiert).
// Oeffnungszeiten aus dem Location Finder (schema.org: opens/closes/dayOfWeek)
// -> sieben Zeilen Mo..So ("08:00–12:00, 14:00–18:00", "" = zu) und rund:
// true, wenn jeden Tag 00:00–23:59 (Packstation). Ohne Angaben: null.
const WOCHENTAGE = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
export function oeffnungszeitenAus(liste) {
  if (!Array.isArray(liste) || !liste.length) return null;
  const tage = WOCHENTAGE.map(() => []);
  for (const z of liste) {
    const tag = WOCHENTAGE.indexOf(String(z?.dayOfWeek || "").split("/").pop().toLowerCase());
    const von = /^(\d{2}):(\d{2})/.exec(String(z?.opens || ""));
    const bis = /^(\d{2}):(\d{2})/.exec(String(z?.closes || ""));
    if (tag < 0 || !von || !bis) continue;
    tage[tag].push([`${von[1]}:${von[2]}`, `${bis[1]}:${bis[2]}`]);
  }
  if (!tage.some(t => t.length)) return null;
  const rund = tage.every(t => t.length === 1 && t[0][0] === "00:00" && /^23:5\d$|^24:00$/.test(t[0][1]));
  const zeiten = tage.map(t => t.sort((a, b) => a[0].localeCompare(b[0])).map(([a, b]) => `${a}–${b}`).join(", "));
  return { zeiten, rund };
}

export function abholortAus(eintrag) {
  const loc = eintrag?.location || {};
  const typRoh = String(loc.type || "");
  const typ = typRoh === "locker" ? "packstation" : ["postoffice", "servicepoint"].includes(typRoh) ? "filiale" : null;
  if (!typ) return null;
  const dienste = Array.isArray(eintrag.serviceTypes) ? eintrag.serviceTypes.map(String) : [];
  if (dienste.length && !dienste.some(d => /^parcel:pick-up/.test(d))) return null;
  const nummer = String(loc.keywordId || "").trim();
  if (!/^\d{1,4}$/.test(nummer)) return null;
  const adresse = eintrag.place?.address || {};
  const geo = eintrag.place?.geo || {};
  const plz = String(adresse.postalCode || "").trim();
  if (!/^\d{5}$/.test(plz)) return null;
  const lat = Number(geo.latitude);
  const lng = Number(geo.longitude);
  // So steht der Ort auf dem Etikett: "Packstation 162" bzw. "Postfiliale 503"
  // (auch DHL-Paketshops). Bei Paketshops liefert DHL als Namen den Laden
  // ("Kiosk Rana") - der kommt als Zusatz dazu.
  const name = `${typ === "packstation" ? "Packstation" : "Postfiliale"} ${nummer}`;
  const geschaeft = safeText(eintrag.name || "", 100).replace(/\s+/g, " ").trim();
  const oeffnung = oeffnungszeitenAus(eintrag.openingHours);
  return {
    id: safeText(loc.ids?.[0]?.locationId || `${typ}-${nummer}-${plz}`, 60),
    typ,
    nummer,
    name,
    ...(geschaeft && geschaeft.toLowerCase() !== name.toLowerCase() ? { geschaeft } : {}),
    strasse: safeText(adresse.streetAddress || "", 100),
    plz,
    ort: safeText(adresse.addressLocality || "", 80),
    lat: Number.isFinite(lat) ? Math.round(lat * 1e6) / 1e6 : null,
    lng: Number.isFinite(lng) ? Math.round(lng * 1e6) / 1e6 : null,
    entfernungM: Number.isFinite(Number(eintrag.distance)) ? Math.round(Number(eintrag.distance)) : null,
    ...(oeffnung ? oeffnung : {}),
  };
}

export function abholorteAus(antwort) {
  const liste = Array.isArray(antwort?.locations) ? antwort.locations : [];
  const gesehen = new Set();
  const out = [];
  for (const eintrag of liste) {
    const ort = abholortAus(eintrag);
    if (!ort) continue;
    const schluessel = `${ort.typ}-${ort.nummer}-${ort.plz}`;
    if (gesehen.has(schluessel)) continue;
    gesehen.add(schluessel);
    out.push(ort);
    if (out.length >= MAX_ORTE) break;
  }
  return out.sort((a, b) => (a.entfernungM ?? 1e9) - (b.entfernungM ?? 1e9));
}

// ------------------------------------------------------------------ Abfrage

function anfrageAus(url) {
  const plz = String(url.searchParams.get("plz") || "").trim();
  if (!/^\d{5}$/.test(plz)) throw new AbholortError("PLZ_UNGUELTIG", 400);
  const strasse = safeText(url.searchParams.get("strasse") || "", 100).replace(/\s+/g, " ").trim();
  return { plz, strasse };
}

// DHL erlaubt 500 Abfragen am Tag. Damit niemand das Kontingent leerfragt:
// je Anschluss hoechstens 40 DHL-Abfragen am Tag, insgesamt 300 (Luft fuer
// die Kasse und eigene Tests bis zur DHL-Grenze von 500). Faellt die
// Zaehlung aus, wird gefragt wie bisher.
export const DHL_JE_ANSCHLUSS = 40;
export const DHL_JE_TAG = 300;
export async function dhlKontingent(env, anschluss) {
  if (!env?.DB) return true;
  try {
    const schluessel = await sha256Hex(`dhl-abholorte:${anschluss}:${ipPepper(env)}`);
    const belegt = await kontingentBelegen(env.DB, { art: "dhl-abholorte", schluessel, jeSchluessel: DHL_JE_ANSCHLUSS, gesamt: DHL_JE_TAG });
    return belegt.ok;
  } catch {
    return true;
  }
}

async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

// Jede Suche fragt DHL neu - die Antwort geht direkt an die Kasse und wird
// nirgends gespeichert (Location-Finder-Bedingungen, siehe oben).
export async function abholorteSuchen(env, { plz, strasse }, { kontingent = null } = {}) {
  if (!env?.DHL_PRIVAT_API_KEY || !standortsucheAktiv(env)) throw new AbholortError("ABHOLORTE_NICHT_EINGERICHTET", 503);
  if (typeof kontingent === "function" && !(await kontingent())) throw new AbholortError("DHL_LIMIT", 503);
  const orte = await finderAbfrage(env, plz, strasse, RADIUS_NAH);
  if (orte.length >= MIN_TREFFER) return { orte };
  // Auf dem Land liegen im 5-km-Kreis oft nur 1-2 Orte: einmal im weiteren
  // Umkreis nachfragen. Zaehlt ebenfalls gegen das Kontingent; schlaegt die
  // zweite Abfrage fehl, bleibt es bei den Treffern der ersten.
  try {
    if (typeof kontingent === "function" && !(await kontingent())) return { orte };
    const weit = await finderAbfrage(env, plz, strasse, RADIUS_WEIT);
    // Beide Listen zusammenfuehren: die 15-km-Antwort laesst nahe Orte der
    // 5-km-Antwort teils weg (gesehen bei 79868 Feldberg, Packstation 101).
    const alle = ortlistenVereinen(orte, weit);
    return alle.length > orte.length ? { orte: alle, umkreis: "weit" } : { orte };
  } catch {
    return { orte };
  }
}

export function ortlistenVereinen(nah, weit) {
  const gesehen = new Set();
  const out = [];
  for (const ort of [...nah, ...weit]) {
    const schluessel = `${ort.typ}-${ort.nummer}-${ort.plz}`;
    if (gesehen.has(schluessel)) continue;
    gesehen.add(schluessel);
    out.push(ort);
  }
  return out.sort((a, b) => (a.entfernungM ?? 1e9) - (b.entfernungM ?? 1e9)).slice(0, MAX_ORTE);
}

export const RADIUS_NAH = 5000;
export const RADIUS_WEIT = 15000;
export const MIN_TREFFER = 3;

async function finderAbfrage(env, plz, strasse, radius) {
  const query = new URLSearchParams({ countryCode: "DE", postalCode: plz, limit: "50", radius: String(radius) });
  if (strasse) query.set("streetAddress", strasse);
  let res;
  try {
    res = await fetch(`${FINDER}?${query}`, { headers: { "DHL-API-Key": String(env.DHL_PRIVAT_API_KEY), Accept: "application/json" } });
  } catch {
    throw new AbholortError("DHL_NICHT_ERREICHBAR", 502);
  }
  if (res.status === 401 || res.status === 403) throw new AbholortError("DHL_ZUGANG_ABGELEHNT", 502);
  if (res.status === 429) throw new AbholortError("DHL_LIMIT", 503);
  // DHL meldet "keine Treffer" als 404.
  if (res.status === 404) return [];
  if (!res.ok) throw new AbholortError("DHL_FEHLER", 502);
  return abholorteAus(await res.json().catch(() => ({})));
}

// Welche Quelle antwortet: DHL nur mit Freigabe (DHL_STANDORTSUCHE = "an";
// schriftlich von DHL am 03.12.2026, Ticket 330984: "if you are only shipping
// with DHL, you can proceed with displaying DHL locations only"), sonst die
// eingelesenen OpenStreetMap-Daten. Faellt DHL aus (nicht erreichbar,
// Tageslimit, Fehler), springt OpenStreetMap ein, damit die Kundin trotzdem
// eine Liste bekommt. Gibt es auch dort nichts, gibt sie die Nummer selbst ein.
export const DHL_QUELLENVERMERK = "Standortdaten: DHL";
const DHL_AUSFALL = new Set(["DHL_NICHT_ERREICHBAR", "DHL_LIMIT", "DHL_FEHLER", "DHL_ZUGANG_ABGELEHNT"]);

async function osmFinden(env, plz) {
  const osm = await osmAbholorteSuchen(env, plz);
  if (!osm) return null;
  // bezug: "plz" - entfernungM zaehlt ab der Mitte des PLZ-Gebiets, nicht ab der Haustuer.
  return { orte: osm.orte, quelle: "osm", quellenvermerk: OSM_QUELLENVERMERK, bezug: "plz" };
}

async function abholorteFinden(env, anfrage, anschluss, reqId = "") {
  if (env?.DHL_PRIVAT_API_KEY && standortsucheAktiv(env)) {
    try {
      const dhl = await abholorteSuchen(env, anfrage, { kontingent: () => dhlKontingent(env, anschluss) });
      // Entfernung ab der eingegebenen Adresse, wenn eine Strasse mitkam.
      return { ...dhl, quelle: "dhl", quellenvermerk: DHL_QUELLENVERMERK, bezug: anfrage.strasse ? "adresse" : "plz" };
    } catch (err) {
      if (!(err instanceof AbholortError) || !DHL_AUSFALL.has(err.code)) throw err;
      console.warn(JSON.stringify({ level: "warn", event: "abholorte_dhl_ausfall", requestId: reqId, code: err.code }));
      const osm = await osmFinden(env, anfrage.plz).catch(() => null);
      if (osm) return osm;
      throw err;
    }
  }
  const osm = await osmFinden(env, anfrage.plz);
  if (!osm) throw new AbholortError("ABHOLORTE_NICHT_EINGERICHTET", 503);
  return osm;
}

// ------------------------------------------------------------------ Bestellung

// Aus der Kasse: { art, abholort: { typ, nummer, plz, ort, name, strasse }, postnummer }.
// Ohne Angabe: Haustuer.
export function zustellungAus(roh) {
  if (roh === undefined || roh === null) return { art: "haustuer" };
  if (typeof roh !== "object" || Array.isArray(roh)) throw new AbholortError("ZUSTELLUNG_UNGUELTIG", 422);
  const art = String(roh.art || "haustuer");
  if (!ZUSTELLARTEN.includes(art)) throw new AbholortError("ZUSTELLUNG_UNGUELTIG", 422);
  if (art === "haustuer") return { art };
  const o = roh.abholort && typeof roh.abholort === "object" ? roh.abholort : {};
  const zeile = (wert, max) => safeText(wert, max).replace(/\s+/g, " ").trim();
  const abholort = {
    typ: art,
    nummer: zeile(o.nummer, 4),
    name: zeile(o.name, 100),
    strasse: zeile(o.strasse, 100),
    plz: zeile(o.plz, 5),
    ort: zeile(o.ort, 80),
  };
  if (!/^\d{1,4}$/.test(abholort.nummer) || !/^\d{5}$/.test(abholort.plz) || abholort.ort.length < 2) {
    throw new AbholortError("ABHOLORT_UNVOLLSTAENDIG", 422);
  }
  const postnummer = String(roh.postnummer ?? "").replace(/\s+/g, "");
  if (postnummer && !/^\d{6,10}$/.test(postnummer)) throw new AbholortError("POSTNUMMER_UNGUELTIG", 422);
  if (!postnummer) throw new AbholortError("POSTNUMMER_FEHLT", 422);
  return { art, abholort, postnummer };
}

// Lieferadresse fuer PayPal, Bestellung und Etikett, wie DHL sie verlangt.
export function abholadresse(name, zustellung) {
  const n = safeText(name, 120).replace(/\s+/g, " ").trim();
  if (!(n.length >= 3 && /\s/.test(n))) throw new AbholortError("ADRESSE_UNVOLLSTAENDIG", 422);
  const { abholort, postnummer } = zustellung;
  return {
    name: n,
    strasse: zustellung.art === "packstation" ? "Packstation" : "Postfiliale",
    hausnummer: abholort.nummer,
    zusatz: postnummer ? `Postnummer ${postnummer}` : "",
    plz: abholort.plz,
    ort: abholort.ort,
    land: "DE",
  };
}

// ------------------------------------------------------------------ Route

function kopf(origin) {
  const out = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
  if (origin && OEFFENTLICHE_ORIGINS.includes(origin)) out["Access-Control-Allow-Origin"] = origin;
  return out;
}

export async function handleAbholorte(request, env, url, reqId = crypto.randomUUID(), origin = null) {
  try {
    if (request.method === "OPTIONS") {
      if (origin && !OEFFENTLICHE_ORIGINS.includes(origin)) return new Response(null, { status: 403, headers: kopf(null) });
      return new Response(null, { status: 204, headers: kopf(origin) });
    }
    if (request.method !== "GET") throw new AbholortError("METHOD_NOT_ALLOWED", 405);
    if (origin && !OEFFENTLICHE_ORIGINS.includes(origin)) throw new AbholortError("ORIGIN_NOT_ALLOWED", 403);
    // Je Anschluss (IPv6 je /64), sonst helfen neue Adressen im selben Netz.
    const anschluss = anschlussVonIp(request.headers.get("CF-Connecting-IP")) || "unknown";
    if (env.RATE_LIMITER && typeof env.RATE_LIMITER.limit === "function") {
      const r = await env.RATE_LIMITER.limit({ key: `abholorte:${anschluss}` });
      if (r && r.success === false) throw new AbholortError("RATE_LIMITED", 429);
    }
    const anfrage = anfrageAus(url);
    const daten = await abholorteFinden(env, anfrage, anschluss, reqId);
    // luftbild: { land, quelle } fuer die amtlichen Luftbilder des Bundeslands
    // der gesuchten PLZ (karte.js) - oder false, dann nur die Strassenkarte.
    const luftbild = daten.orte.length ? luftbildFuer(landAusSchluessel(await bundeslandZurPlz(env, anfrage.plz))) : false;
    return new Response(JSON.stringify({ ok: true, ...daten, luftbild }), { status: 200, headers: kopf(origin) });
  } catch (err) {
    const bekannt = err instanceof AbholortError;
    if (!bekannt) {
      console.error(JSON.stringify({ level: "error", event: "abholorte_fehler", requestId: reqId, message: safeText(err?.message || "unknown", 160) }));
    }
    return new Response(JSON.stringify({ error: bekannt ? err.code : "ABHOLORTE_FEHLER", requestId: reqId }), {
      status: bekannt ? err.status : 502,
      headers: kopf(origin),
    });
  }
}
