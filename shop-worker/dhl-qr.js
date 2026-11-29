// DHL-Versandmarke als QR-Code - fuer Versender unter 200 Paketen im Jahr.
//
// Nutzt die DHL-Online-Frankierung per Schnittstelle ("Parcel DE Private
// Shipping"). Dafuer braucht es keinen Geschaeftskundenvertrag, nur einen
// kostenlosen Zugang im DHL-Entwicklerportal (Secret DHL_PRIVAT_API_KEY).
// Seit 28.10.2026 auch in die EU: dieselben Produkte (PAK02 ... PAK315) mit
// dem Empfaengerland als ISO-3-Code - DHL rechnet dann den EU-Preis ("Paket
// EU"), Zollpapiere braucht es innerhalb der EU nicht.
//
//   1. Admin-App, Bestellung: "QR-Versandmarke" -> der Server legt bei DHL
//      einen Warenkorb mit fertig ausgefuellter Adresse an.
//   2. Bezahlt wird auf der DHL-Seite (PayPal, Karte ...). Per Schnittstelle
//      geht das bewusst nicht: DHL verlangt die Zahlung im eigenen Frontend.
//   3. Zurueck in der App: bezahlt? -> Sendungsnummer und QR-Code.
//   4. QR an Packstation oder Filiale zeigen, dort wird das Etikett gedruckt.
//
// Die Sendungsnummer landet sofort am Auftrag (Status "Label erstellt").
// "Versendet" setzt du erst nach der Abgabe - dann geht die Versandmail raus.
import { safeText } from "./commerce-core.js";
import { versandSperre } from "./erstattung-auftrag.js";
import { ZahlungFehler, zahlungSicherstellen } from "./zahlung.js";
import { iso3, plzNormalisieren, plzSondergebiet } from "./laender.js";
import { GROESSEN, VERSAND, hoeherversicherungCents, preiseZum, zoneFuerLand } from "./versand-config.js";

const ADMIN_ORIGINS = Object.freeze([
  "https://admin.disorder119.com",
  "http://localhost:8765",
  "http://127.0.0.1:8765",
]);

const API = Object.freeze({
  live: "https://api-eu.dhl.com/parcel/de/shipping/of/v1/public",
  sandbox: "https://api-sandbox.dhl.com/parcel/de/shipping/of/v1/public",
});

const PRODUCT_CACHE_MS = 12 * 3_600_000;
let productCache = null;

export class DhlQrError extends Error {
  constructor(code, status = 400, detail = "") {
    super(code);
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

function apiBase(env) {
  return String(env.DHL_PRIVAT_ENVIRONMENT || "sandbox").toLowerCase() === "live" ? API.live : API.sandbox;
}

export function dhlQrReady(env = {}) {
  return Boolean(env.DHL_PRIVAT_API_KEY);
}

// ------------------------------------------------------------------- Adressen

// DHL Online Frankierung nimmt nur Latin-1 und lehnt diese Zeichen ab:
// ? * ^ ! # % $ : { } [ ]. Umlaute sind Latin-1 und bleiben; "č", "ő" & Co.
// verlieren ihren Akzent. Buchstaben ohne Zerlegung (polnisch "ł", kroatisch
// "đ", maltesisch "ħ") werden umgeschrieben; Emojis verlieren wir lieber, als
// die ganze Marke an der Validierung scheitern zu lassen.
const UMSCHRIFT = Object.freeze({ "Ł": "L", "ł": "l", "Đ": "D", "đ": "d", "Ħ": "H", "ħ": "h", "ı": "i", "Œ": "OE", "œ": "oe",
  "Ŀ": "L", "ŀ": "l", "Ŋ": "N", "ŋ": "n", "ĸ": "k", "Ŧ": "T", "ŧ": "t", "Ș": "S", "ș": "s", "Ț": "T", "ț": "t" });
export function dhlText(value, max) {
  let out = "";
  for (const zeichen of String(value || "").normalize("NFC")) {
    if (/[?*^!#%$:{}[\]]/.test(zeichen)) { out += " "; continue; }
    if (zeichen.codePointAt(0) <= 0xff) { out += zeichen; continue; }
    if (UMSCHRIFT[zeichen]) { out += UMSCHRIFT[zeichen]; continue; }
    const basis = zeichen.normalize("NFKD").replace(/[̀-ͯ]/g, "");
    if (basis && [...basis].every(c => c.codePointAt(0) <= 0xff)) out += basis;
  }
  return out.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

// "Musterstraße 12a" -> ["Musterstraße", "12a"], auch "Rue de la Paix 12bis"
// oder "Calle Mayor s/n". Steht die Nummer vorn ("12 rue de la Paix"), wird
// sie ebenfalls erkannt. Scheitert die Trennung, bleibt die Hausnummer leer -
// die Admin-App zeigt beide Felder zum Pruefen.
const NUMMER = String.raw`(?:\d+\s*[a-zA-Z]{0,3}(?:\s*[-/]\s*\d+\s*[a-zA-Z]{0,3})?|[sS]\s*/\s*[nN])`;
export function splitStreet(line) {
  const text = dhlText(line, 60);
  const hinten = new RegExp(String.raw`^(.*?\D)[\s,]*(` + NUMMER + String.raw`)$`).exec(text);
  if (hinten && /[A-Za-zÀ-ÿ]{2}/.test(hinten[1])) {
    return { street: hinten[1].replace(/[\s,]+$/, ""), streetNumber: hinten[2].replace(/\s+/g, "") };
  }
  const vorn = /^(\d+[a-zA-Z]{0,3}(?:[-/]\d+[a-zA-Z]{0,3})?)[\s,]+(\D.*)$/.exec(text);
  if (vorn && /[A-Za-zÀ-ÿ]{2}/.test(vorn[2])) return { street: vorn[2].trim(), streetNumber: vorn[1].replace(/\s+/g, "") };
  return { street: text, streetNumber: "" };
}

export function senderAddress(env) {
  const { street, streetNumber } = splitStreet(env.DHL_SHIPPER_STREET || "Nelseestraße 25");
  return {
    name2: dhlText(env.DHL_SHIPPER_NAME || "Joel Bittner - Disorder119", 50),
    street,
    streetNumber,
    plz: dhlText(env.DHL_SHIPPER_POSTAL || "63739", 5),
    city: dhlText(env.DHL_SHIPPER_CITY || "Aschaffenburg", 40),
    country: "DEU",
    email: dhlText(env.DHL_SHIPPER_EMAIL || env.MAIL_FROM || "bestellung@disorder119.com", 80),
  };
}

// Packstation und Postfiliale adressiert DHL anders als die Haustuer (Doku
// "Parcel DE Private Shipping"): Name in name1, Postnummer in name2, als Strasse
// fest "Packstation" bzw. "Postfiliale", die Nummer des Abholorts als Hausnummer.
const ABHOLORT_STRASSE = /^(packstation|postfiliale)$/i;

export function istAbholort(receiver = {}) {
  return ABHOLORT_STRASSE.test(String(receiver.street || ""));
}

// Vorschlag aus der Bestellung; die Admin-App darf jedes Feld ueberschreiben.
// Die Kasse speichert eine Abholort-Bestellung als "Packstation 162" mit dem
// Zusatz "Postnummer 12345678" - daraus wird hier das DHL-Format.
// Lieferland der Bestellung (zweistellig, aus der Kasse). Alte Bestellungen
// ohne Land waren immer Deutschland.
export function empfaengerLand(contact = {}) {
  const land = String(contact.country_code || contact.countryCode || "DE").trim().toUpperCase();
  return land || "DE";
}

export function receiverAddress(contact = {}, override = {}) {
  const name = override.name ?? (contact.recipient_name
    || [contact.given_name, contact.surname].filter(Boolean).join(" "));
  const land = empfaengerLand(contact);
  const split = splitStreet(contact.address_line1 || "");
  const street = dhlText(override.street ?? split.street, 50);
  const streetNumber = dhlText(override.streetNumber ?? split.streetNumber, 10);
  const plzRoh = dhlText(override.plz ?? contact.postal_code, 12);
  const city = dhlText(override.city ?? contact.city, 40);
  const zusatz = dhlText(override.addressAddition ?? contact.address_line2, 50);
  if (land !== "DE") {
    // EU-Ausland: DHL "Province-Based Address" (Doku Parcel DE Private
    // Shipping) - Name in name2, Land als ISO-3-Code, PLZ in der Schreibweise
    // des Landes. Einen Adresszusatz kennt das Format nicht, er geht in name3.
    const receiver = {
      name2: dhlText(name, 50), street, streetNumber,
      plz: plzNormalisieren(land, plzRoh) || plzRoh,
      city, country: iso3(land) || land,
    };
    if (zusatz) receiver.name3 = zusatz;
    return receiver;
  }
  const plz = dhlText(plzRoh, 5);
  if (ABHOLORT_STRASSE.test(street)) {
    const postnummer = String(override.postnummer ?? (/\b(\d{6,10})\b/.exec(zusatz.replace(/(\d)\s+(?=\d)/g, "$1")) || [])[1] ?? "").replace(/\s+/g, "");
    return {
      name1: dhlText(name, 50),
      name2: /^\d{6,10}$/.test(postnummer) ? postnummer : "",
      street: /^packstation$/i.test(street) ? "Packstation" : "Postfiliale",
      streetNumber,
      plz,
      city,
      country: "DEU",
    };
  }
  const receiver = { name2: dhlText(name, 50), street, streetNumber, plz, city, country: "DEU" };
  if (zusatz) receiver.addressAddition1 = zusatz;
  return receiver;
}

// Etiketten gibt es fuer alle Laender der Kasse (versand.zonen): Deutschland
// und die EU - dorthin ohne Zollinhaltserklaerung. Alles andere (Schweiz,
// Grossbritannien, USA ...) braucht Zollpapiere und laeuft "auf Anfrage"
// ausserhalb dieser Anbindung.
export function assertReceiver(receiver, countryCode = "DE") {
  const land = String(countryCode || "DE").toUpperCase();
  if (!zoneFuerLand(land)) {
    throw new DhlQrError("LAND_NICHT_ANGEBUNDEN", 409, `${land}: nur Deutschland und EU-Länder ohne Zoll.`);
  }
  const fehlend = [];
  if (land !== "DE") {
    if (istAbholort(receiver)) throw new DhlQrError("ABHOLORT_NUR_DE", 409, "Packstation und Filiale gibt es nur in Deutschland.");
    if (!receiver.name2) fehlend.push("Name");
    if (!receiver.street) fehlend.push("Straße");
    if (!receiver.streetNumber) fehlend.push("Hausnummer");
    if (!plzNormalisieren(land, receiver.plz)) fehlend.push("PLZ");
    if (!receiver.city) fehlend.push("Ort");
    if (receiver.country !== iso3(land)) fehlend.push("Land");
    if (fehlend.length) throw new DhlQrError("ADRESSE_UNVOLLSTAENDIG", 409, fehlend.join(", "));
    if (plzSondergebiet(land, plzNormalisieren(land, receiver.plz))) {
      throw new DhlQrError("SONDERGEBIET_MIT_ZOLL", 409, "Dieses Gebiet liegt außerhalb des EU-Zollgebiets.");
    }
    return;
  }
  if (istAbholort(receiver)) {
    if (!receiver.name1) fehlend.push("Name");
    if (!/^\d{6,10}$/.test(receiver.name2 || "")) fehlend.push("Postnummer");
    if (!/^\d{1,4}$/.test(receiver.streetNumber || "")) fehlend.push(receiver.street + "-Nummer");
  } else {
    if (!receiver.name2) fehlend.push("Name");
    if (!receiver.street) fehlend.push("Straße");
    if (!receiver.streetNumber) fehlend.push("Hausnummer");
  }
  if (!/^\d{5}$/.test(receiver.plz)) fehlend.push("PLZ");
  if (!receiver.city) fehlend.push("Ort");
  if (fehlend.length) throw new DhlQrError("ADRESSE_UNVOLLSTAENDIG", 409, fehlend.join(", "));
}

// ------------------------------------------------------------------- DHL-API

// Auch fuer Ruecksendeetiketten (ruecksendung.js): derselbe Zugang, dieselbe Fehlerbehandlung.
export function dhlAnfrage(env, path, optionen = {}) { return dhl(env, path, optionen); }

async function dhl(env, path, { method = "GET", body, accept = "application/json" } = {}) {
  if (!dhlQrReady(env)) throw new DhlQrError("DHL_QR_NICHT_EINGERICHTET", 503);
  const res = await fetch(`${apiBase(env)}${path}`, {
    method,
    // Cloudflare Workers kennen nur "follow" und "manual" - "error" warf seit
    // #280 bei JEDEM DHL-Aufruf "Invalid redirect value" (QR-Marke und
    // Produktliste gingen live nie). "manual": eine Weiterleitung wird nicht
    // verfolgt (der API-Schluessel geht nirgends sonst hin), sondern landet
    // unten als Fehler (HTTP 3xx).
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
    headers: {
      "dhl-api-key": env.DHL_PRIVAT_API_KEY,
      Accept: accept,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let detail = "";
    try {
      const problem = await res.json();
      detail = safeText(problem?.detail || problem?.code || "", 200);
    } catch { /* keine lesbare Fehlerantwort */ }
    if (res.status === 401 || res.status === 403) throw new DhlQrError("DHL_ZUGANG_ABGELEHNT", 502, detail);
    if (res.status === 402) throw new DhlQrError("DHL_NICHT_BEZAHLT", 409, detail);
    throw new DhlQrError("DHL_FEHLER", 502, detail || `HTTP ${res.status}`);
  }
  return res;
}

export function safeDhlCheckoutUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /^(?:[a-z0-9-]+\.)*dhl\.(?:de|com)$/.test(url.hostname);
  } catch { return false; }
}

// Produktkatalog der Online-Frankierung, einmal geladen und 12 h gemerkt
// (DHL empfiehlt das ausdruecklich). Jedes Produkt (PAK02, PAK05 ...) hat
// Regionen mit Laenderlisten (ISO-3) und Preis - dasselbe Produkt kostet nach
// Oesterreich mehr als im Inland.
async function katalogLaden(env) {
  if (productCache && productCache.until > Date.now() && productCache.base === apiBase(env)) return productCache.catalog;
  const catalog = await (await dhl(env, "/catalog/current/products")).json();
  productCache = { until: Date.now() + PRODUCT_CACHE_MS, base: apiBase(env), catalog: catalog || {} };
  return productCache.catalog;
}

// Region eines Produkts fuer ein Land (ISO-3) - oder null.
function regionFuer(product, land3) {
  return (product?.regions || []).find(r => (r.countries || []).includes(land3) && !r.unavailable) || null;
}

// Verfolgbare Produkte fuer ein Lieferland (zweistellig, Standard DE), billigste zuerst.
export async function listProducts(env, land = "DE") {
  const land3 = iso3(String(land || "DE").toUpperCase());
  if (!land3) return [];
  const catalog = await katalogLaden(env);
  return Object.entries(catalog?.products || {}).map(([id, product]) => {
    const region = regionFuer(product, land3);
    if (!region) return null;
    const attrs = product.attributes || {};
    return {
      id: safeText(id, 40),
      name: safeText(attrs.displayName?.text || id, 80),
      maxWeightG: Number(attrs.maxWeight || 0) || null,
      tracking: attrs.tracking !== false,
      priceCents: Math.round(Number(region.price?.amount || 0) * 100) || null,
    };
  }).filter(Boolean).filter(p => p.tracking).sort((a, b) => (a.priceCents || 0) - (b.priceCents || 0) || a.id.localeCompare(b.id));
}

// ----------------------------------------------------- Abgleich mit der Kasse

// Welches DHL-Produkt zu welcher Paketklasse der Kasse gehoert. International
// heisst die oberste Stufe "30 kg", das Produkt bleibt PAK315 (dhl.de-Links
// "Preise international"); PAK30 als Rueckfall.
const KLASSEN_PRODUKTE = Object.freeze({ S: ["PAK02"], M: ["PAK05"], L: ["PAK10"], XL: ["PAK20"], XXL: ["PAK315", "PAK30", "PAK31"] });

// Produkte, die DHL fuer ein Land (ISO-3) fuehrt: { id, name, kg, cents, tracking }.
export function katalogProdukte(catalog, land3) {
  return Object.entries(catalog?.products || {}).map(([id, product]) => {
    const region = regionFuer(product, land3);
    if (!region) return null;
    const attrs = product.attributes || {};
    return {
      id: safeText(id, 40),
      name: safeText(attrs.displayName?.text || "", 60),
      kg: Number(attrs.maxWeight || 0) / 1000 || null,
      cents: Math.round(Number(region.price?.amount || 0) * 100) || null,
      tracking: attrs.tracking !== false,
    };
  }).filter(Boolean).sort((a, b) => (a.cents || 0) - (b.cents || 0) || a.id.localeCompare(b.id));
}

// Preis je Paketklasse fuer ein Land: zuerst die bekannten Inlands-IDs
// (PAK02 ... PAK315), sonst das verfolgbare Paket mit passendem Hoechstgewicht
// (keine Paeckchen, kein Express, keine Varianten mit Zusatzleistung wie ".HVERSI").
// Stand 28.10.2026 (live): Die Schnittstelle fuehrt fuer EU-Laender nur PAK30
// (45,49 EUR), fuer IT/ES/CZ/IE zusaetzlich EXPRESS* - Paket 2-20 kg in die EU
// gibt es nur auf dhl.de (die Admin-App verlinkt dorthin).
const KLASSEN_KG = Object.freeze({ S: 2, M: 5, L: 10, XL: 20, XXL: 30 });
export function katalogPreise(catalog, land3) {
  const preise = {};
  const ids = {};
  const pakete = katalogProdukte(catalog, land3)
    .filter(p => p.tracking && p.cents && !p.id.includes(".") && !/^(PAECK|EXPRESS)/i.test(p.id) && !/p(ä|ae)ckchen|express/i.test(p.name));
  for (const klasse of GROESSEN) {
    let treffer = null;
    for (const id of KLASSEN_PRODUKTE[klasse]) {
      const region = regionFuer(catalog?.products?.[id], land3);
      const cents = region ? Math.round(Number(region.price?.amount || 0) * 100) : 0;
      if (cents > 0) { treffer = { id, cents }; break; }
    }
    if (!treffer) {
      const kg = KLASSEN_KG[klasse];
      treffer = pakete.find(p => klasse === "XXL" ? p.kg >= 30 : p.kg === kg) || null;
    }
    if (treffer) { preise[klasse] = treffer.cents; ids[klasse] = treffer.id; }
  }
  Object.defineProperty(preise, "ids", { value: ids, enumerable: false });
  return preise;
}

// Die festen Kassenpreise (config/shop-config.json) gegen den DHL-Katalog:
// je Zone der Standardtarif ohne Warenwert-Grenze, je Land und Paketklasse.
// Ergebnis fuer Protokoll und Admin-App - die Kasse rechnet weiter mit ihren
// Preisen, damit ein kurzer DHL-Ausfall nie den Checkout stoppt.
// Fuer drei Beispiellaender steht die ganze Produktliste mit im Protokoll -
// so laesst sich nachsehen, wie DHL die Auslandsprodukte nennt.
export const ABGLEICH_VERSION = 2;
const MUSTER_LAENDER = Object.freeze(["AT", "FR", "SE"]);
export function katalogAbgleichen(catalog, konfig = VERSAND, jetzt = Date.now()) {
  const abweichungen = [];
  const fehlend = [];
  const klassenFehlend = {};
  const zonen = {};
  for (const zone of Object.values(konfig.zonen || {})) {
    const tarif = konfig.tarife.find(t => t.zone === zone.key && t.art === "standard" && !t.abWarenwertCents && !t.bisWarenwertCents);
    if (!tarif) continue;
    // Verglichen wird mit den Preisen, die heute in der Kasse gelten (preiswechsel).
    const preise = preiseZum(tarif, jetzt);
    const gruppen = new Map();
    for (const land of zone.laender) {
      const dhlPreise = katalogPreise(catalog, iso3(land));
      if (!Object.keys(dhlPreise).length) { fehlend.push(land); continue; }
      const ohne = GROESSEN.filter(k => !dhlPreise[k]);
      if (ohne.length) klassenFehlend[land] = ohne;
      for (const klasse of GROESSEN) {
        if (dhlPreise[klasse] && dhlPreise[klasse] !== preise[klasse]) {
          abweichungen.push({ zone: zone.key, land, paket: klasse, kasseCents: preise[klasse], dhlCents: dhlPreise[klasse], produkt: dhlPreise.ids[klasse] });
        }
      }
      const schluessel = JSON.stringify({ preise: dhlPreise, ids: dhlPreise.ids });
      gruppen.set(schluessel, [...(gruppen.get(schluessel) || []), land]);
    }
    zonen[zone.key] = { tarif: tarif.id, kasse: { ...preise }, dhl: [...gruppen].map(([g, laender]) => ({ ...JSON.parse(g), laender })) };
  }
  // Hoeherversicherung international: Produkte mit "HVERSI" im Namen (z. B. PAK05.HVERSI1000.EU).
  const versicherung = Object.keys(catalog?.products || {}).filter(id => /HVERSI/i.test(id)).slice(0, 40);
  const muster = Object.fromEntries(MUSTER_LAENDER.map(land => [land, katalogProdukte(catalog, iso3(land)).slice(0, 30)]));
  return { version: ABGLEICH_VERSION, zonen, abweichungen: abweichungen.slice(0, 60), anzahlAbweichungen: abweichungen.length,
    fehlend, klassenFehlend, versicherung, produkteGesamt: Object.keys(catalog?.products || {}).length, muster };
}

const ABGLEICH_ENTITY = Object.freeze({ type: "versand", id: "dhl-katalog" });
const STUNDE_MS = 3_600_000;
const TAG_MS = 24 * STUNDE_MS;

// Cron: hoechstens einmal am Tag. Nichts wird gekauft - nur der Katalog gelesen.
export async function katalogAbgleich(env, now = Date.now()) {
  if (!env?.DB || !dhlQrReady(env)) return { uebersprungen: "NICHT_EINGERICHTET" };
  const letzte = await env.DB.prepare(`SELECT event_type,created_at,metadata_json FROM audit_events WHERE entity_type=? AND entity_id=?
    ORDER BY created_at DESC LIMIT 1`).bind(ABGLEICH_ENTITY.type, ABGLEICH_ENTITY.id).first();
  // Nach einem Fehler (DHL nicht erreichbar ...) schon nach einer Stunde erneut,
  // sonst einmal am Tag - und sofort, wenn der letzte Eintrag von einer
  // aelteren Fassung des Abgleichs stammt (neuer Code ausgerollt).
  let version = null;
  try { version = JSON.parse(letzte?.metadata_json || "{}").version ?? null; } catch { version = null; }
  const pause = letzte?.event_type === "DHL_KATALOG_FEHLER" ? STUNDE_MS : TAG_MS;
  const veraltet = letzte && letzte.event_type !== "DHL_KATALOG_FEHLER" && version !== ABGLEICH_VERSION;
  if (letzte && !veraltet && Number(now) - Date.parse(letzte.created_at) < pause) return { uebersprungen: "HEUTE_SCHON" };
  let ergebnis;
  let ereignis = "DHL_KATALOG_GEPRUEFT";
  try {
    ergebnis = { environment: apiBase(env) === API.live ? "live" : "sandbox", ...katalogAbgleichen(await katalogLaden(env)) };
    if (ergebnis.anzahlAbweichungen || ergebnis.fehlend.length || Object.keys(ergebnis.klassenFehlend).length) ereignis = "DHL_KATALOG_ABWEICHUNG";
  } catch (err) {
    ereignis = "DHL_KATALOG_FEHLER";
    ergebnis = { code: safeText(err?.code || err?.message || "unbekannt", 60), detail: safeText(err?.detail || "", 120) };
  }
  if (ereignis !== "DHL_KATALOG_GEPRUEFT") {
    console.warn(JSON.stringify({ level: "warn", event: "dhl_katalog_abgleich", ergebnis: ereignis, abweichungen: ergebnis.anzahlAbweichungen || 0 }));
  }
  await env.DB.prepare(`INSERT INTO audit_events (id,actor_type,entity_type,entity_id,event_type,request_id,metadata_json,created_at)
    VALUES (?,'SYSTEM',?,?,?,NULL,?,?)`).bind(crypto.randomUUID(), ABGLEICH_ENTITY.type, ABGLEICH_ENTITY.id, ereignis,
    JSON.stringify(ergebnis).slice(0, 30000), new Date(Number(now)).toISOString()).run();
  return { ereignis, ...ergebnis };
}

// Letzter Abgleich fuer die Admin-App (Hinweis, falls die Preise abweichen).
async function letzterAbgleich(env) {
  try {
    const row = await env.DB?.prepare(`SELECT event_type,metadata_json,created_at FROM audit_events WHERE entity_type=? AND entity_id=?
      ORDER BY created_at DESC LIMIT 1`).bind(ABGLEICH_ENTITY.type, ABGLEICH_ENTITY.id).first();
    if (!row) return null;
    const daten = JSON.parse(row.metadata_json || "{}");
    return { ereignis: row.event_type, am: row.created_at, abweichungen: daten.abweichungen || [], fehlend: daten.fehlend || [] };
  } catch { return null; }
}

// --------------------------------------------------------------- Ablauf je Auftrag

function requireDb(env) {
  if (!env.DB) throw new DhlQrError("DATENBANK_FEHLT", 503);
  return env.DB;
}

async function loadOrder(env, orderId) {
  const order = await requireDb(env).prepare(`SELECT o.id,o.order_number,o.status,
      c.recipient_name,c.given_name,c.surname,c.address_line1,c.address_line2,c.postal_code,c.city,c.country_code
    FROM commerce_orders o LEFT JOIN order_contact_snapshots c ON c.order_id=o.id
    WHERE o.id=? LIMIT 1`).bind(safeText(orderId, 80)).first();
  if (!order) throw new DhlQrError("BESTELLUNG_NICHT_GEFUNDEN", 404);
  if (!["PAID", "PREPARING", "SHIPPED"].includes(String(order.status))) {
    throw new DhlQrError("BESTELLUNG_NICHT_VERSANDBEREIT", 409, String(order.status));
  }
  return order;
}

async function latestMark(env, orderId) {
  return requireDb(env).prepare(`SELECT * FROM dhl_qr_marken WHERE order_id=?
    ORDER BY created_at DESC LIMIT 1`).bind(orderId).first();
}

function view(mark) {
  if (!mark) return { state: "KEINE" };
  return {
    state: String(mark.state),
    produkt: mark.product_id,
    preisCents: mark.price_cents == null ? null : Number(mark.price_cents),
    bezahlLink: mark.state === "PAYED" ? null : mark.entry_url,
    sendungsnummer: mark.shipment_number || null,
    qrPng: mark.qr_png_b64 ? `data:image/png;base64,${mark.qr_png_b64}` : null,
    // Marke als PDF (falls DHL sie liefert) - die Admin-App oeffnet sie als Datei.
    labelPdf: mark.label_pdf_b64 ? `data:application/pdf;base64,${mark.label_pdf_b64}` : null,
    // true: DHL meldet den Bezahlstatus nicht zurueck (keine Warenkorb-Kennung) - Sendungsnummer von Hand eintragen.
    ohneAbgleich: String(mark.cart_id).startsWith("ohne-"),
    erstelltAm: mark.created_at,
    bezahltAm: mark.paid_at || null,
  };
}

// Versicherungshoehe eines Produkts der Online-Frankierung in Cent:
// "PAK05.HVERSI2000.EU" -> 200000, ohne ".HVERSI" -> 0.
export function produktVersichertCents(produktId) {
  const m = /\.HVERSI(\d{3,5})(?:\.|$)/i.exec(String(produktId || ""));
  return m ? Number(m[1]) * 100 : 0;
}

export async function versicherungPruefen(db, orderId, produkt) {
  const versand = await db.prepare("SELECT option_id FROM order_versand WHERE order_id=? LIMIT 1").bind(orderId).first().catch(() => null);
  const noetig = hoeherversicherungCents(versand?.option_id);
  if (!noetig) return 0;
  if (produktVersichertCents(produkt) >= noetig) return noetig;
  throw new DhlQrError("VERSICHERUNG_FEHLT", 409,
    `Die Kundin hat die Höherversicherung bis ${Math.round(noetig / 100).toLocaleString("de-DE")} € bezahlt – diese Marke wäre nicht versichert.`);
}

export async function createMark(env, orderId, body = {}) {
  const db = requireDb(env);
  const order = await loadOrder(env, orderId);
  const existing = await latestMark(env, order.id);
  if (existing?.state === "PAYED") throw new DhlQrError("MARKE_SCHON_BEZAHLT", 409);
  // Kein Etikett, solange ein Storno oder Widerruf vor dem Versand laeuft -
  // und erst, wenn das Geld eingezogen ist (zahlung.js).
  const sperre = await versandSperre(db, order.id);
  if (sperre) throw new DhlQrError(sperre.code, 409, sperre.text);
  // A missing product/address/provider setup is not an instruction to charge
  // the buyer. Validate local prerequisites before any capture attempt.
  const produkt = safeText(body.produkt, 40);
  if (!/^[A-Z0-9.]{3,40}$/.test(produkt)) throw new DhlQrError("PRODUKT_FEHLT", 400);
  const land = empfaengerLand(order);
  const receiver = receiverAddress(order, body.empfaenger || {});
  assertReceiver(receiver, land);
  if (!dhlQrReady(env)) throw new DhlQrError('DHL_QR_NICHT_EINGERICHTET',503);
  // Das Produkt muss DHL fuer dieses Land anbieten (PAK05 nach Oesterreich
  // ist "Paket EU" mit EU-Preis) - vor dem Einziehen, damit nichts umsonst
  // eingezogen wird.
  if (!(await listProducts(env, land)).some(p => p.id === produkt)) {
    throw new DhlQrError("PRODUKT_NICHT_FUER_LAND", 409, `${produkt} → ${land}`);
  }
  // Bezahlte Hoeherversicherung: Die Schnittstelle bucht keine
  // Transportversicherung dazu (DHL-Doku nennt keine) - nur ein Produkt mit
  // eingebauter Hoeherversicherung (".HVERSI<Euro>") in passender Hoehe ist
  // erlaubt. Sonst Marke auf dhl.de mit Versicherung kaufen (Admin-App).
  await versicherungPruefen(db, order.id, produkt);
  try {
    await zahlungSicherstellen(env, order.id, crypto.randomUUID(), { anlass: "VERSAND" });
  } catch (err) {
    if (err instanceof ZahlungFehler) throw new DhlQrError(err.code, err.status, err.text);
    throw err;
  }

  const response = await dhl(env, "/shopping-carts/pre-paid", {
    method: "POST",
    body: {
      shoppingcart: {
        confirmation: { email: senderAddress(env).email },
        items: [{
          type: "ShipmentItem",
          product: { id: produkt },
          address: { sender: senderAddress(env), receiver },
        }],
      },
    },
  });
  const antwortJson = await response.json().catch(() => null);
  const cart = antwortJson?.shoppingcart || {};
  const entryUrl = String(cart.download?.entryUrl || "");
  if (!safeDhlCheckoutUrl(entryUrl)) {
    throw new DhlQrError("DHL_ANTWORT_UNGUELTIG", 502, "kein Bezahl-Link von DHL");
  }
  // Seit 11/2026 liefert DHL die Warenkorb-Kennung nicht mehr in der Antwort,
  // sondern nur per registrierter Rueckruf-Adresse (notifyUrl, DHL-Serviceticket).
  // Ohne Kennung: Marke trotzdem anlegen (Bezahl-Link geht), Kennung als
  // "ohne-<hash>" merken - dann kann refreshMark nicht bei DHL nachfragen, und
  // die Sendungsnummer wird nach dem Bezahlen von Hand eingetragen.
  let cartId = safeText(cart.shoppingCartId, 12);
  if (!/^[A-Za-z0-9]{12}$/.test(cartId)) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(entryUrl));
    cartId = "ohne-" + Array.from(new Uint8Array(hash)).slice(0, 10).map(b => b.toString(16).padStart(2, "0")).join("");
  }
  const price = (cart.items?.[0]?.prices || []).reduce((sum, p) => sum + Math.round(Number(p.amount || 0) * 100), 0);
  const now = new Date().toISOString();
  // Ein offener, unbezahlter Warenkorb wird ersetzt - bezahlt ist nur einer.
  await db.batch([
    db.prepare("UPDATE dhl_qr_marken SET state='ERSETZT',updated_at=? WHERE order_id=? AND state<>'PAYED'").bind(now, order.id),
    db.prepare(`INSERT INTO dhl_qr_marken (id,order_id,cart_id,product_id,entry_url,state,price_cents,created_at,updated_at)
      VALUES (?,?,?,?,?,'PREPAID',?,?,?)`).bind(crypto.randomUUID(), order.id, cartId, produkt, entryUrl, price || null, now, now),
  ]);
  return view(await latestMark(env, order.id));
}

function toBase64(buffer) {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export async function refreshMark(env, orderId) {
  const db = requireDb(env);
  const mark = await latestMark(env, safeText(orderId, 80));
  if (!mark || mark.state === "ERSETZT") return view(null);
  if (mark.state === "PAYED" && mark.qr_png_b64) return view(mark);
  if (String(mark.cart_id).startsWith("ohne-") && mark.state !== "PAYED") return view(mark);

  const now = new Date().toISOString();
  if (mark.state !== "PAYED") {
    const cart = (await (await dhl(env, `/shopping-carts/${encodeURIComponent(mark.cart_id)}`)).json())?.shoppingcart || {};
    const state = safeText(cart.state, 20);
    if (state !== "PAYED") {
      if (state && state !== mark.state) {
        await db.prepare("UPDATE dhl_qr_marken SET state=?,updated_at=? WHERE id=?").bind(state, now, mark.id).run();
      }
      return view({ ...mark, state: state || mark.state });
    }
    const item = (cart.items || []).find(x => x?.shipmentNumber) || {};
    const shipmentNumber = safeText(item.shipmentNumber, 40);
    if (!/^[A-Za-z0-9]{8,40}$/.test(shipmentNumber)) throw new DhlQrError("DHL_ANTWORT_UNGUELTIG", 502);
    await db.prepare(`UPDATE dhl_qr_marken SET state='PAYED',shipment_number=?,pak_id=?,paid_at=?,updated_at=? WHERE id=?`)
      .bind(shipmentNumber, safeText(item.pakId, 9) || null, now, now, mark.id).run();
    await attachTracking(env, mark.order_id, shipmentNumber, now);
    mark.state = "PAYED";
    mark.shipment_number = shipmentNumber;
    mark.pak_id = safeText(item.pakId, 9) || null;
    mark.paid_at = now;
  }

  return markeHolen(env, mark, now);
}

// QR einmal holen und aufheben - er aendert sich nicht mehr. Laut DHL-Doku
// laufen QR-Code und Marke ueber die PAKID aus dem bezahlten Warenkorb; mit
// der Sendungsnummer antwortet DHL seit dem 04.11.2026 mit WRONG_FORMAT.
// Reihenfolge: PAKID, dann Sendungsnummer. Zusaetzlich die Marke als PDF.
// Gebremst: hoechstens alle 10 Minuten, insgesamt QR_MAX_VERSUCHE Mal.
export const QR_MAX_VERSUCHE = 30;
const QR_PAUSE_MS = 10 * 60_000;

function markenKennungen(mark) {
  return [...new Set([mark.pak_id, mark.shipment_number]
    .map(v => safeText(v, 40)).filter(v => /^[A-Za-z0-9]{6,40}$/.test(v)))];
}

function istPdf(buffer) {
  const kopf = new Uint8Array(buffer.slice(0, 5));
  return String.fromCharCode(...kopf) === "%PDF-";
}

async function markeHolen(env, mark, now) {
  if (mark.qr_png_b64) return view(mark);
  const db = requireDb(env);
  const versuche = Number(mark.qr_versuche || 0);
  const zuletzt = Date.parse(mark.qr_versucht_am || "") || 0;
  if (versuche >= QR_MAX_VERSUCHE || (zuletzt && Date.parse(now) - zuletzt < QR_PAUSE_MS)) return view(mark);
  await db.prepare("UPDATE dhl_qr_marken SET qr_versuche=COALESCE(qr_versuche,0)+1,qr_versucht_am=?,updated_at=? WHERE id=?")
    .bind(now, now, mark.id).run();
  let qr = null;
  let pdf = mark.label_pdf_b64 || null;
  const fehler = [];
  for (const kennung of markenKennungen(mark)) {
    if (!qr) {
      try {
        const png = await (await dhl(env, `/labels/${encodeURIComponent(kennung)}/qr-code`, { accept: "image/png" })).arrayBuffer();
        if (png.byteLength >= 100 && png.byteLength <= 200_000) qr = toBase64(png);
      } catch (err) {
        fehler.push(`qr(${kennung.length}): ${safeText(err?.detail || err?.code || err?.message || "", 60)}`);
      }
    }
    if (!pdf) {
      try {
        const buf = await (await dhl(env, `/labels/${encodeURIComponent(kennung)}`, { accept: "application/pdf" })).arrayBuffer();
        if (buf.byteLength > 200 && buf.byteLength <= 1_400_000 && istPdf(buf)) pdf = toBase64(buf);
      } catch (err) {
        fehler.push(`pdf(${kennung.length}): ${safeText(err?.detail || err?.code || err?.message || "", 60)}`);
      }
    }
    if (qr) break;
  }
  if (qr || (pdf && pdf !== mark.label_pdf_b64)) {
    await db.prepare("UPDATE dhl_qr_marken SET qr_png_b64=COALESCE(?,qr_png_b64),label_pdf_b64=COALESCE(?,label_pdf_b64),updated_at=? WHERE id=?")
      .bind(qr, pdf, now, mark.id).run();
  }
  if (!qr) {
    console.error(JSON.stringify({ level: "warn", event: "dhl_qr_png_unavailable", orderId: String(mark.order_id),
      pdf: Boolean(pdf), detail: safeText(fehler.join(" | "), 300) }));
  }
  return view({ ...mark, qr_png_b64: qr || mark.qr_png_b64, label_pdf_b64: pdf });
}

// --------------------------------------------- Warenkorb-Nummer aus der DHL-Mail
//
// Seit DHL keine Warenkorb-Kennung mehr zurueckgibt (Marken "ohne-..."), kommt
// sie ueber die Auftragsbestaetigung der Online-Frankierung an kontakt@
// ("Auftragsbestaetigung Ihrer Online Frankierung QM73WSTKZNES", im Text
// "Warenkorb-Nr.: QM73WSTKZNES"). Mit dieser Nummer antwortet
// /shopping-carts/{id} wieder: Bezahlstatus und Sendungsnummer (live geprueft
// 04.11.2026). Zuordnung: die offene Marke ohne Kennung, bei mehreren die mit
// passendem Preis, sonst die aelteste (Marken werden der Reihe nach gekauft).
export function warenkorbAusMail(mail = {}) {
  const betreff = String(mail.betreff || mail.subject || "");
  const text = String(mail.text || mail.body_text || "");
  const von = String(mail.vonEmail || mail.from_email || "").toLowerCase();
  if (!/@(?:[a-z0-9-]+\.)*(dhl\.(?:com|de)|deutschepost\.de)$/.test(von)) return null;
  const m = /Warenkorb-Nr\.?:?\s*([A-Z0-9]{12})\b/i.exec(text) || /Online[ -]Frankierung\s+([A-Z0-9]{12})\b/i.exec(betreff);
  if (!m) return null;
  const preis = /\/\s*(\d{1,3}),(\d{2})\s*€/.exec(text);
  return { cartId: m[1].toUpperCase(), preisCents: preis ? Number(preis[1]) * 100 + Number(preis[2]) : null };
}

// Abfrage, die vor der Migration der Ruecksende-Tabelle scheitern darf.
async function ohneFehler(abfrage, ersatz) {
  try { return await abfrage(); } catch { return ersatz; }
}

export async function warenkorbZuordnen(env, mail = {}, now = new Date().toISOString()) {
  if (!env?.DB) return { zugeordnet: false, grund: "DATENBANK_FEHLT" };
  const kennung = warenkorbAusMail(mail);
  if (!kennung) return { zugeordnet: false, grund: "KEINE_DHL_MAIL" };
  const db = env.DB;
  const bekannt = await db.prepare("SELECT id,order_id,state FROM dhl_qr_marken WHERE cart_id=?").bind(kennung.cartId).first()
    || await ohneFehler(() => db.prepare("SELECT id,order_id,state FROM ruecksende_marken WHERE cart_id=?").bind(kennung.cartId).first(), null);
  if (bekannt) return { zugeordnet: false, grund: "SCHON_ZUGEORDNET", orderId: bekannt.order_id, cartId: kennung.cartId };
  const seit = new Date(Date.parse(now) - 14 * 86_400_000).toISOString();
  // Versandmarken und Ruecksendeetiketten (ruecksendung.js) kommen ueber dieselbe
  // DHL-Mail - beide sind Kandidaten. Fehlt die Ruecksende-Tabelle noch, nur Versand.
  const offene = await ohneFehler(async () => (await db.prepare(`SELECT 'versand' AS art,id,order_id,price_cents,created_at FROM dhl_qr_marken
      WHERE cart_id LIKE 'ohne-%' AND state IN ('PREPAID','INPAYMENT') AND created_at>=?
    UNION ALL
    SELECT 'ruecksendung' AS art,id,order_id,price_cents,created_at FROM ruecksende_marken
      WHERE cart_id LIKE 'ohne-%' AND state IN ('PREPAID','INPAYMENT') AND created_at>=?
    ORDER BY created_at ASC`).bind(seit, seit).all()).results || [], null)
    || (await db.prepare(`SELECT 'versand' AS art,id,order_id,price_cents,created_at FROM dhl_qr_marken
      WHERE cart_id LIKE 'ohne-%' AND state IN ('PREPAID','INPAYMENT') AND created_at>=?
      ORDER BY created_at ASC`).bind(seit).all()).results || [];
  if (!offene.length) return { zugeordnet: false, grund: "KEINE_OFFENE_MARKE", cartId: kennung.cartId };
  let wahl = offene;
  if (offene.length > 1 && kennung.preisCents) {
    const passend = offene.filter(m => Number(m.price_cents) === kennung.preisCents);
    if (passend.length) wahl = passend;
  }
  const marke = wahl[0];
  const tabelle = marke.art === "ruecksendung" ? "ruecksende_marken" : "dhl_qr_marken";
  const r = await db.prepare(`UPDATE ${tabelle} SET cart_id=?,updated_at=? WHERE id=? AND cart_id LIKE 'ohne-%'`).bind(kennung.cartId, now, marke.id).run();
  if (!r?.meta?.changes) return { zugeordnet: false, grund: "MARKE_GEAENDERT", cartId: kennung.cartId };
  await db.prepare(`INSERT INTO audit_events (id,actor_type,entity_type,entity_id,event_type,request_id,metadata_json,created_at)
    VALUES (?,'SYSTEM','order',?,'DHL_WARENKORB_AUS_MAIL',NULL,?,?)`)
    .bind(crypto.randomUUID(), String(marke.order_id), JSON.stringify({ cartId: kennung.cartId, kandidaten: offene.length, art: marke.art }), now).run().catch(() => {});
  if (marke.art === "ruecksendung") {
    // Ruecksendung: bezahlt? QR holen, Mail an die Kundin (ruecksendung.js).
    let stand = null;
    try {
      const { ruecksendungAktualisieren } = await import("./ruecksendung.js");
      stand = await ruecksendungAktualisieren(env, marke.id, now);
    } catch (err) {
      console.error(JSON.stringify({ level: "warn", event: "ruecksendung_refresh_after_mail_failed", orderId: String(marke.order_id), code: safeText(err?.code || err?.message || "", 80) }));
    }
    return { zugeordnet: true, art: "ruecksendung", orderId: marke.order_id, cartId: kennung.cartId, state: stand?.state || null };
  }
  // Direkt nachsehen: meist ist die Marke in dem Moment schon bezahlt.
  let marke2 = null;
  try { marke2 = await refreshMark(env, marke.order_id); } catch (err) {
    console.error(JSON.stringify({ level: "warn", event: "dhl_cart_refresh_after_mail_failed", orderId: String(marke.order_id), code: safeText(err?.code || err?.message || "", 80) }));
  }
  return { zugeordnet: true, orderId: marke.order_id, cartId: kennung.cartId, state: marke2?.state || null, sendungsnummer: marke2?.sendungsnummer || null };
}

// Cron: Marken mit Warenkorb-Kennung, die noch nicht bezahlt gemeldet sind,
// bei DHL nachsehen (hoechstens 14 Tage, hoechstens 10 je Lauf).
export async function dhlMarkenAbgleichen(env, now = Date.now()) {
  if (!env?.DB || !dhlQrReady(env)) return { uebersprungen: true };
  const seit = new Date(now - 14 * 86_400_000).toISOString();
  // Offene Warenkoerbe, dazu bezahlte Marken ohne QR-Code (Abruf erneut versuchen).
  const offene = (await env.DB.prepare(`SELECT order_id,state FROM dhl_qr_marken
    WHERE cart_id NOT LIKE 'ohne-%' AND created_at>=?
      AND (state IN ('PREPAID','INPAYMENT') OR (state='PAYED' AND qr_png_b64 IS NULL AND COALESCE(qr_versuche,0)<?))
    ORDER BY created_at ASC LIMIT 10`).bind(seit, QR_MAX_VERSUCHE).all()).results || [];
  const ergebnis = { geprueft: 0, bezahlt: [], fehler: [] };
  for (const row of offene) {
    try {
      const m = await refreshMark(env, row.order_id);
      ergebnis.geprueft += 1;
      if (m?.state === "PAYED" && row.state !== "PAYED") ergebnis.bezahlt.push(String(row.order_id));
    } catch (err) {
      ergebnis.fehler.push({ orderId: String(row.order_id), code: safeText(err?.code || err?.message || "", 80) });
    }
  }
  return ergebnis;
}

// Sendungsnummer an den Auftrag haengen, noch ohne "Versendet": abgegeben ist
// das Paket erst an der Packstation. Die Versandmail kommt mit dem Statuswechsel.
async function attachTracking(env, orderId, trackingNumber, now) {
  const db = requireDb(env);
  const shipment = await db.prepare("SELECT id,status FROM shipments WHERE order_id=? ORDER BY created_at DESC LIMIT 1").bind(orderId).first();
  if (shipment) {
    await db.prepare(`UPDATE shipments SET carrier='DHL',service='Online-Frankierung',tracking_number=?,
        status=CASE WHEN status='PENDING' THEN 'LABEL_CREATED' ELSE status END,updated_at=? WHERE id=?`)
      .bind(trackingNumber, now, shipment.id).run();
  } else {
    await db.prepare(`INSERT INTO shipments (id,order_id,carrier,service,tracking_number,status,created_at,updated_at)
      VALUES (?,?,'DHL','Online-Frankierung',?,'LABEL_CREATED',?,?)`)
      .bind(crypto.randomUUID(), orderId, trackingNumber, now, now).run();
  }
  // Bezahlt -> "Wird gepackt": Bestellung und Lagerstueck wechseln gemeinsam,
  // sonst lehnt die Statuspruefung spaeter "Versendet" ab (PAID -> SHIPPED
  // ist kein erlaubter Schritt).
  await db.batch([
    db.prepare("UPDATE commerce_orders SET status='PREPARING',updated_at=? WHERE id=? AND status='PAID'").bind(now, orderId),
    db.prepare(`UPDATE inventory SET status='PREPARING',updated_at=?,version=version+1
      WHERE id IN (SELECT inventory_id FROM order_items WHERE order_id=?) AND status='PAID'`).bind(now, orderId),
    db.prepare(`INSERT INTO audit_events (id,actor_type,entity_type,entity_id,event_type,request_id,metadata_json,created_at)
      VALUES (?,'ADMIN','order',?,'DHL_QR_MARKE_BEZAHLT',NULL,?,?)`)
      .bind(crypto.randomUUID(), orderId, JSON.stringify({ tracking: true }), now),
  ]);
}

// ------------------------------------------------------------------- Routen

function headers(origin) {
  const out = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
  if (origin && ADMIN_ORIGINS.includes(origin)) out["Access-Control-Allow-Origin"] = origin;
  return out;
}

export function adminKopf(origin) { return headers(origin); }
export function adminHerkunftErlaubt(origin) { return !origin || ADMIN_ORIGINS.includes(origin); }
export async function adminTokenGleich(left, right) { return tokenEquals(left, right); }

async function tokenEquals(left, right) {
  if (!left || !right) return false;
  const digest = async v => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(v))));
  const [a, b] = await Promise.all([digest(left), digest(right)]);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function isDhlQrRoute(url) {
  const path = url.pathname.replace(/\/+$/, "");
  return path === "/admin/versand/dhl-produkte" || /^\/admin\/versand\/[^/]+\/qr$/.test(path);
}

export async function handleDhlQr(request, env, url, reqId = crypto.randomUUID(), origin = null) {
  try {
    if (request.method === "OPTIONS") {
      if (origin && !ADMIN_ORIGINS.includes(origin)) return new Response(null, { status: 403, headers: headers(null) });
      return new Response(null, { status: 204, headers: headers(origin) });
    }
    if (origin && !ADMIN_ORIGINS.includes(origin)) throw new DhlQrError("ORIGIN_NOT_ALLOWED", 403);
    // Wie alle Admin-Module: worker-entry.js hat die Berechtigung schon
    // geprueft und den Schluessel dieser Anfrage in env.ADMIN_TOKEN gelegt.
    const supplied = String(request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!env.ADMIN_TOKEN || !(await tokenEquals(supplied, env.ADMIN_TOKEN))) throw new DhlQrError("UNAUTHORIZED", 401);

    const path = url.pathname.replace(/\/+$/, "");
    if (path === "/admin/versand/dhl-produkte" && request.method === "GET") {
      // ?land=FR: Produkte und Preise fuer dieses Lieferland (Standard DE).
      const land = String(url.searchParams.get("land") || "DE").trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(land)) throw new DhlQrError("LAND_UNGUELTIG", 400);
      if (!zoneFuerLand(land)) throw new DhlQrError("LAND_NICHT_ANGEBUNDEN", 409, `${land}: nur Deutschland und EU-Länder ohne Zoll.`);
      return new Response(JSON.stringify({ ok: true, environment: apiBase(env) === API.live ? 'live' : 'sandbox', land,
        produkte: await listProducts(env, land), abgleich: await letzterAbgleich(env) }), { status: 200, headers: headers(origin) });
    }
    const match = /^\/admin\/versand\/([^/]+)\/qr$/.exec(path);
    const orderId = decodeURIComponent(match[1]);
    if (request.method === "GET") {
      return new Response(JSON.stringify({ ok: true, marke: await refreshMark(env, orderId) }), { status: 200, headers: headers(origin) });
    }
    if (request.method === "POST") {
      let body = {};
      try { body = (await request.json()) || {}; } catch { body = {}; }
      return new Response(JSON.stringify({ ok: true, marke: await createMark(env, orderId, body) }), { status: 200, headers: headers(origin) });
    }
    throw new DhlQrError("METHOD_NOT_ALLOWED", 405);
  } catch (err) {
    if (err instanceof DhlQrError) {
      return new Response(JSON.stringify({ error: err.code, detail: err.detail || undefined, requestId: reqId }), { status: err.status, headers: headers(origin) });
    }
    console.error(JSON.stringify({ level: "error", event: "dhl_qr_error", requestId: reqId, message: safeText(err?.message || "unknown", 180) }));
    return new Response(JSON.stringify({ error: "INTERNAL_DHL_QR_ERROR", requestId: reqId }), { status: 500, headers: headers(origin) });
  }
}
