import assert from "node:assert/strict";
import test from "node:test";

import { abholadresse, abholorteAus, handleAbholorte, oeffnungszeitenAus, ortlistenVereinen, zustellungAus } from "./abholorte.js";
import { adresseCacheLeeren } from "./adresse.js";
import { festeOptionen, oeffentlicheOptionen, versandCacheLeeren, versandkostenfreiAnwenden, versandOptionen, versandQuelle } from "./versand.js";
import { VERSAND, preiseZum, versandKonfigurationPruefen } from "./versand-config.js";
import shopConfig from "../config/shop-config.json" with { type: "json" };

// Fester Zeitpunkt vor dem DHL-Preiswechsel am 01.01.2027, damit die Tests
// nicht mit dem Kalender kippen.
const VOR_2027 = Date.parse("2026-12-01T12:00:00Z");
const fest = paket => festeOptionen(paket, VERSAND, "DE", VOR_2027);

const SHOP = "https://disorder119.com";

// Auszug einer echten Antwort des DHL Unified Location Finders (gekuerzt).
const DHL_ANTWORT = {
  locations: [
    { name: "Packstation 162", distance: 412, location: { ids: [{ locationId: "8003-4155690", provider: "parcel" }], keyword: "Packstation", keywordId: "162", type: "locker" },
      place: { address: { countryCode: "DE", postalCode: "63739", addressLocality: "Aschaffenburg", streetAddress: "Hanauer Str. 2" }, geo: { latitude: 49.9761, longitude: 9.1449 } },
      serviceTypes: ["parcel:pick-up-registered", "parcel:drop-off"] },
    { name: "Postfiliale 503", distance: 150, location: { ids: [{ locationId: "8003-4000503" }], keyword: "Postfiliale", keywordId: "503", type: "postoffice" },
      place: { address: { postalCode: "63739", addressLocality: "Aschaffenburg", streetAddress: "Goldbacher Str. 19" }, geo: { latitude: 49.97, longitude: 9.15 } },
      serviceTypes: ["parcel:pick-up", "letter-service"] },
    { name: "Briefkasten", distance: 20, location: { keywordId: "1", type: "letterbox" }, place: { address: { postalCode: "63739" } } },
    { name: "Paketshop ohne Abholung", distance: 30, location: { keywordId: "777", type: "servicepoint" }, place: { address: { postalCode: "63739" } }, serviceTypes: ["parcel:drop-off"] },
    { name: "Kiosk/Telekommunikation Rana", distance: 554, location: { keywordId: "793", type: "servicepoint" },
      place: { address: { postalCode: "63739", addressLocality: "Aschaffenburg", streetAddress: "Wermbachstr. 22" } }, serviceTypes: ["parcel:pick-up-unregistered"] },
    { name: "Packstation 162 doppelt", distance: 999, location: { keywordId: "162", type: "locker" }, place: { address: { postalCode: "63739", addressLocality: "Aschaffenburg" } } },
  ],
};

test("feste Tarife: nur DHL zu Privatpreisen je Gewichtsklasse, Hoeherversicherung nur an die Haustuer", () => {
  const kurz = paket => fest(paket).map(o => [o.id, o.carrier, o.preisCents, o.abholstation, o.versichertBisCents]);
  assert.deepEqual(kurz("S"), [["fest-dhl-S", "DHL", 619, true, 50000], ["fest-dhl-versichert-S", "DHL", 1318, false, 250000]]);
  assert.deepEqual(fest("M").map(o => o.preisCents), [769, 1468]);
  assert.deepEqual(fest("L").map(o => o.preisCents), [1049, 1748]);
  assert.deepEqual(fest("XL").map(o => o.preisCents), [1899, 2598]);
  assert.deepEqual(fest("XXL").map(o => o.preisCents), [2399, 3098]);
  assert.ok(festeOptionen("M").every(o => o.quelle === "fest" && o.carrier === "DHL" && o.laufzeit === "2 Tage"));
  // Die Hoeherversicherung kostet ueberall genau 6,99 EUR mehr.
  for (const k of ["S", "M", "L", "XL", "XXL"]) { const [a, b] = fest(k); assert.equal(b.preisCents - a.preisCents, 699, k); }
  assert.equal(versandQuelle({}), "fest");
  assert.equal(versandQuelle({ VERSAND_QUELLE: "packlink" }), "packlink");
});

test("feste Tarife brauchen kein Packlink; ab 119 EUR kostet der guenstigste Versand nichts", async () => {
  versandCacheLeeren();
  const original = globalThis.fetch;
  globalThis.fetch = async url => { throw new Error(`kein Netz erwartet: ${url}`); };
  try {
    const ergebnis = await versandOptionen({}, "M");
    assert.equal(ergebnis.quelle, "fest");
    // 150 EUR: DHL kostenlos, keine Hoeherversicherung (erst ueber 500 EUR).
    const frei = versandkostenfreiAnwenden(ergebnis, 15000);
    assert.deepEqual(frei.optionen.map(o => [o.id, o.preisCents]), [["fest-dhl-M", 0]]);
    // Grenze seit 13.12.2026: 119 EUR (Inhaber) - 99 und 118,99 EUR zahlen den DHL-Preis.
    for (const wert of [9899, 9900, 11899]) {
      const unter = versandkostenfreiAnwenden(ergebnis, wert);
      assert.deepEqual(unter.optionen.map(o => o.preisCents), [769], `${wert} Cent zahlt Versand`);
    }
    assert.deepEqual(versandkostenfreiAnwenden(ergebnis, 11900).optionen.map(o => o.preisCents), [0], "genau 119 EUR ist kostenlos");
    // 600 EUR: Hoeherversicherung waehlbar, kostet nur den Aufpreis.
    const teuer = versandkostenfreiAnwenden(ergebnis, 60000);
    assert.deepEqual(teuer.optionen.map(o => [o.id, o.preisCents, o.versichertBisCents]), [["fest-dhl-M", 0, 50000], ["fest-dhl-versichert-M", preiseZum(VERSAND.tarife.find(t => t.id === "dhl-versichert")).M - preiseZum(VERSAND.tarife.find(t => t.id === "dhl")).M, 250000]]);
    assert.deepEqual(versandkostenfreiAnwenden(ergebnis, 50000).optionen.length, 1, "genau 500 EUR deckt die normale Haftung");
    // Die Kasse zeigt "versichert bis 500 €", Packstation geht.
    const kasse = oeffentlicheOptionen(versandkostenfreiAnwenden(ergebnis, 9899), new Date("2026-10-08T10:00:00Z"));
    assert.deepEqual(kasse.optionen.map(o => [o.carrier, o.abholstation, o.versichertBisCents, o.tage]),
      [["DHL", true, 50000, 2]]);
    assert.equal(kasse.paketName, "bis 5 kg");
    assert.ok(kasse.optionen.every(o => o.lieferung && o.lieferung.von && o.lieferung.bis));
  } finally {
    globalThis.fetch = original;
  }
});

test("Abholorte aus der DHL-Antwort: Packstation und Filiale, sortiert, ohne Doppelte", () => {
  const orte = abholorteAus(DHL_ANTWORT);
  assert.deepEqual(orte.map(o => [o.typ, o.nummer, o.name, o.geschaeft, o.entfernungM]), [
    ["filiale", "503", "Postfiliale 503", undefined, 150],
    ["packstation", "162", "Packstation 162", undefined, 412],
    // DHL-Paketshop: auf dem Etikett "Postfiliale 793", der Laden als Zusatz.
    ["filiale", "793", "Postfiliale 793", "Kiosk/Telekommunikation Rana", 554],
  ]);
  assert.deepEqual({ ...orte[1] }, { id: "8003-4155690", typ: "packstation", nummer: "162", name: "Packstation 162", strasse: "Hanauer Str. 2", plz: "63739", ort: "Aschaffenburg", lat: 49.9761, lng: 9.1449, entfernungM: 412 });
  assert.deepEqual(abholorteAus(null), []);
});

test("GET /versand/abholorte: Schluessel bleibt am Server, nur PLZ und Strasse gehen an DHL", async () => {
  adresseCacheLeeren();
  const original = globalThis.fetch;
  const aufrufe = [];
  globalThis.fetch = async (url, init = {}) => {
    aufrufe.push({ url: String(url), key: init.headers?.["DHL-API-Key"] });
    if (String(url).includes("postalCode=99999")) return new Response("{}", { status: 404 });
    return Response.json(DHL_ANTWORT);
  };
  // OpenPLZ nachgebaut: 63739 liegt in Bayern (Landesschluessel 09).
  const OPENPLZ_LADEN = async url => (String(url).includes("postalCode=63739") ? [{ postalCode: "63739", federalState: { key: "09", name: "Bayern" } }] : []);
  const abfrage = async (query, env = { DHL_PRIVAT_API_KEY: "dhl-test", DHL_STANDORTSUCHE: "an", OPENPLZ_LADEN }, origin = SHOP) => {
    const req = new Request(`https://api.disorder119.com/versand/abholorte${query}`, { headers: origin ? { Origin: origin } : {} });
    const res = await handleAbholorte(req, env, new URL(req.url), "req", origin);
    return { status: res.status, cors: res.headers.get("Access-Control-Allow-Origin"), daten: await res.json() };
  };
  try {
    const ok = await abfrage("?plz=63739&strasse=Nelseestra%C3%9Fe%2025");
    assert.equal(ok.status, 200);
    assert.equal(ok.cors, SHOP);
    assert.equal(ok.daten.orte.length, 3);
    // Amtliche Luftbilder des Bundeslands der PLZ, mit Quellenvermerk.
    assert.deepEqual(ok.daten.luftbild, { land: "BY", quelle: "© Bayerische Vermessungsverwaltung, CC BY 4.0" });
    adresseCacheLeeren();
    const ohneLand = await abfrage("?plz=63739", { DHL_PRIVAT_API_KEY: "dhl-test", DHL_STANDORTSUCHE: "an", OPENPLZ_LADEN: async () => { throw new Error("weg"); } });
    assert.equal(ohneLand.daten.luftbild, false, "OpenPLZ weg: nur Strassenkarte, Abholorte trotzdem");
    assert.equal(ohneLand.daten.orte.length, 3);
    assert.equal(aufrufe[0].key, "dhl-test");
    const gesendet = new URL(aufrufe[0].url);
    assert.equal(gesendet.searchParams.get("postalCode"), "63739");
    assert.equal(gesendet.searchParams.get("streetAddress"), "Nelseestraße 25");
    assert.equal(gesendet.searchParams.get("countryCode"), "DE");
    assert.ok(!JSON.stringify(ok.daten).includes("dhl-test"), "Schluessel nie in der Antwort");

    assert.deepEqual((await abfrage("?plz=99999")).daten, { ok: true, orte: [], quelle: "dhl", quellenvermerk: "Standortdaten: DHL", bezug: "plz", luftbild: false });
    // Quelle und Bezug der Entfernung: mit Strasse ab der Adresse.
    assert.equal(ok.daten.quelle, "dhl");
    assert.equal(ok.daten.quellenvermerk, "Standortdaten: DHL");
    assert.equal(ok.daten.bezug, "adresse");
    assert.equal((await abfrage("?plz=123")).status, 400);
    assert.equal((await abfrage("?plz=63739", {})).daten.error, "ABHOLORTE_NICHT_EINGERICHTET");
    assert.equal((await abfrage("?plz=63739", undefined, "https://evil.example")).status, 403);
  } finally {
    globalThis.fetch = original;
  }
});

test("Standortsuche: ohne DHL-Freigabe aus, und keine DHL-Antwort wird zwischengespeichert", async () => {
  adresseCacheLeeren();
  const original = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const dhlAufrufe = [];
  const gespeichert = [];
  globalThis.fetch = async url => {
    if (String(url).includes("location-finder")) dhlAufrufe.push(String(url));
    return Response.json(DHL_ANTWORT);
  };
  // Ein Cloudflare-Cache waere da - er darf trotzdem nicht benutzt werden.
  globalThis.caches = { default: { match: async () => null, put: async key => { gespeichert.push(String(key)); } } };
  const abfrage = async env => {
    const req = new Request("https://api.disorder119.com/versand/abholorte?plz=63739", { headers: { Origin: SHOP } });
    const res = await handleAbholorte(req, { OPENPLZ_LADEN: async () => [], ...env }, new URL(req.url), "req", SHOP);
    return { status: res.status, daten: await res.json() };
  };
  try {
    // Schluessel vorhanden, aber keine Freigabe: kein Aufruf bei DHL, Kasse zeigt die Eingabe von Hand.
    const aus = await abfrage({ DHL_PRIVAT_API_KEY: "dhl-test" });
    assert.equal(aus.status, 503);
    assert.equal(aus.daten.error, "ABHOLORTE_NICHT_EINGERICHTET");
    assert.equal(dhlAufrufe.length, 0, "ohne DHL_STANDORTSUCHE=an keine Anfrage bei DHL");
    // Freigegeben: zwei gleiche Suchen fragen DHL zweimal - nichts wird gespeichert.
    const an = { DHL_PRIVAT_API_KEY: "dhl-test", DHL_STANDORTSUCHE: "an" };
    assert.equal((await abfrage(an)).daten.orte.length, 3);
    assert.equal((await abfrage(an)).daten.orte.length, 3);
    assert.equal(dhlAufrufe.length, 2, "jede Suche fragt DHL neu");
    assert.deepEqual(gespeichert, [], "keine Standortdaten im Cache");
  } finally {
    globalThis.fetch = original;
    globalThis.caches = originalCaches;
  }
});

test("Zustellung an Packstation oder Filiale: Pruefung und Lieferadresse wie DHL sie verlangt", () => {
  const ort = { nummer: "162", name: "Packstation 162", strasse: "Hanauer Str. 2", plz: "63739", ort: "Aschaffenburg" };
  const fehler = roh => { try { zustellungAus(roh); return null; } catch (err) { return err.code; } };
  assert.deepEqual(zustellungAus(undefined), { art: "haustuer" });
  assert.deepEqual(zustellungAus({ art: "haustuer" }), { art: "haustuer" });
  assert.equal(fehler({ art: "packstation", abholort: ort }), "POSTNUMMER_FEHLT");
  assert.equal(fehler({ art: "packstation", abholort: ort, postnummer: "12a" }), "POSTNUMMER_UNGUELTIG");
  assert.equal(fehler({ art: "packstation", abholort: { ...ort, nummer: "x" }, postnummer: "12345678" }), "ABHOLORT_UNVOLLSTAENDIG");
  assert.equal(fehler({ art: "briefkasten" }), "ZUSTELLUNG_UNGUELTIG");
  assert.equal(fehler("Packstation"), "ZUSTELLUNG_UNGUELTIG");

  const packstation = zustellungAus({ art: "packstation", abholort: ort, postnummer: " 1234 5678 " });
  assert.deepEqual(abholadresse("Maria Müller", packstation), {
    name: "Maria Müller", strasse: "Packstation", hausnummer: "162", zusatz: "Postnummer 12345678", plz: "63739", ort: "Aschaffenburg", land: "DE",
  });
  // Auch an der Filiale Pflicht: ohne Postnummer nimmt DHL die Marke nicht an.
  assert.equal(fehler({ art: "filiale", abholort: { ...ort, nummer: "503", name: "Postfiliale 503" } }), "POSTNUMMER_FEHLT");
  const filiale = zustellungAus({ art: "filiale", abholort: { ...ort, nummer: "503", name: "Postfiliale 503" }, postnummer: "87654321" });
  assert.deepEqual(abholadresse("Maria Müller", filiale), {
    name: "Maria Müller", strasse: "Postfiliale", hausnummer: "503", zusatz: "Postnummer 87654321", plz: "63739", ort: "Aschaffenburg", land: "DE",
  });
  assert.throws(() => abholadresse("Maria", filiale), err => err.code === "ADRESSE_UNVOLLSTAENDIG");
});

test("DHL-Preise 2027: Wechsel um Mitternacht deutscher Zeit, 2 und 5 kg gleich, Versicherung 7,99", () => {
  const silvester = Date.parse("2026-12-31T23:59:59+01:00");
  const neujahr = Date.parse("2027-01-01T00:00:00+01:00");
  const preise = jetzt => Object.fromEntries(["S", "M", "L", "XL", "XXL"].map(k => [k, festeOptionen(k, VERSAND, "DE", jetzt).map(o => o.preisCents)]));
  assert.deepEqual(preise(silvester), { S: [619, 1318], M: [769, 1468], L: [1049, 1748], XL: [1899, 2598], XXL: [2399, 3098] });
  assert.deepEqual(preise(neujahr), { S: [619, 1418], M: [769, 1568], L: [1149, 1948], XL: [1999, 2798], XXL: [2499, 3298] });
  for (const k of ["S", "M", "L", "XL", "XXL"]) { const [a, b] = festeOptionen(k, VERSAND, "DE", neujahr); assert.equal(b.preisCents - a.preisCents, 799, k); }
  // EU bleibt 2027 gleich.
  assert.deepEqual(["S", "M", "L", "XL", "XXL"].map(k => festeOptionen(k, VERSAND, "FR", neujahr)[0].preisCents), [1449, 1749, 2249, 2849, 4549]);
  // Die Grundpreise bleiben stehen (Rueckblick auf alte Bestellungen).
  assert.equal(VERSAND.tarife.find(t => t.id === "dhl").preise.L, 1049);
});

test("preiswechsel: kaputte Angaben brechen beim Laden ab", () => {
  const mit = aendern => { const c = structuredClone(shopConfig); aendern(c.versand.tarife.liste.find(t => t.id === "dhl")); return () => versandKonfigurationPruefen(c); };
  assert.throws(mit(t => { t.preiswechsel[0].ab = "2027-01-01"; }), /VERSAND_TARIF_PREISWECHSEL_dhl/, "Stichtag ohne Uhrzeit und Zone");
  assert.throws(mit(t => { delete t.preiswechsel[0].preise.XL; }), /VERSAND_TARIF_PREISWECHSEL_dhl/);
  assert.throws(mit(t => { t.preiswechsel[0].preise.L = 0; }), /VERSAND_TARIF_PREISWECHSEL_dhl/);
  assert.throws(mit(t => { t.preiswechsel.push({ ...t.preiswechsel[0] }); }), /VERSAND_TARIF_PREISWECHSEL_dhl/, "Stichtage aufsteigend");
  assert.throws(mit(t => { t.preiswechsel = {}; }), /VERSAND_TARIF_PREISWECHSEL_dhl/);
  assert.doesNotThrow(mit(t => { delete t.preiswechsel; }));
});

test("Oeffnungszeiten aus dem Location Finder: Wochentage, Pausen, Packstation rund um die Uhr", () => {
  const tag = (d, opens, closes) => ({ dayOfWeek: `http://schema.org/${d}`, opens, closes });
  const werktags = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
  const filiale = oeffnungszeitenAus([
    ...werktags.flatMap(d => [tag(d, "14:00:00", "18:00:00"), tag(d, "08:30:00", "12:30:00")]),
    tag("Saturday", "09:00:00", "12:00:00"),
  ]);
  assert.deepEqual(filiale, { zeiten: [...werktags.map(() => "08:30–12:30, 14:00–18:00"), "09:00–12:00", ""], rund: false });
  const alle = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  assert.equal(oeffnungszeitenAus(alle.map(d => tag(d, "00:00:00", "23:59:00"))).rund, true);
  assert.equal(oeffnungszeitenAus([]), null);
  assert.equal(oeffnungszeitenAus(undefined), null);
  assert.equal(oeffnungszeitenAus([{ dayOfWeek: "Quatsch", opens: "x" }]), null);
  // In der Liste: nur wenn DHL Zeiten liefert.
  const antwort = { locations: [{ ...DHL_ANTWORT.locations[0], openingHours: alle.map(d => tag(d, "00:00:00", "23:59:00")) }] };
  const [ort] = abholorteAus(antwort);
  assert.equal(ort.rund, true);
  assert.equal(ort.zeiten.length, 7);
  assert.equal(abholorteAus(DHL_ANTWORT)[0].zeiten, undefined);
});

test("Standortsuche: faellt DHL aus, springt OpenStreetMap ein; ohne OSM bleibt der DHL-Fehler", async () => {
  adresseCacheLeeren();
  const original = globalThis.fetch;
  let dhlStatus = 500;
  globalThis.fetch = async url => (String(url).includes("location-finder") ? new Response("{}", { status: dhlStatus }) : Response.json([]));
  // Minimaler D1-Ersatz fuer die OSM-Suche (abholorte-osm.js): Mitte der PLZ und ein Ort.
  const osmOrt = { id: "osm-1", typ: "packstation", nummer: "162", name: "Packstation 162", geschaeft: null, strasse: "Hanauer Str. 2", plz: "63739", ort: "Aschaffenburg", lat: 49.971, lng: 9.141, osmId: "node/1" };
  const DB = { prepare: () => { const stmt = { bind: () => stmt, first: async () => ({ plz: "63739", lat: 49.97, lng: 9.14, ort: "Aschaffenburg" }), all: async () => ({ results: [osmOrt] }), run: async () => ({}) }; return stmt; } };
  const abfrage = async env => {
    const req = new Request("https://api.disorder119.com/versand/abholorte?plz=63739", { headers: { Origin: SHOP } });
    const res = await handleAbholorte(req, { OPENPLZ_LADEN: async () => [], DHL_PRIVAT_API_KEY: "dhl-test", DHL_STANDORTSUCHE: "an", ...env }, new URL(req.url), "req", SHOP);
    return { status: res.status, daten: await res.json() };
  };
  try {
    const ohneOsm = await abfrage({});
    assert.equal(ohneOsm.status, 502);
    assert.equal(ohneOsm.daten.error, "DHL_FEHLER");
    dhlStatus = 429;
    assert.equal((await abfrage({})).daten.error, "DHL_LIMIT");
    const mitOsm = await abfrage({ DB });
    assert.equal(mitOsm.status, 200);
    assert.equal(mitOsm.daten.quelle, "osm");
    assert.deepEqual(mitOsm.daten.orte.map(o => o.name), ["Packstation 162"]);
    dhlStatus = 403;
    assert.equal((await abfrage({ DB })).daten.quelle, "osm", "auch bei abgelehntem Zugang");
  } finally {
    globalThis.fetch = original;
  }
});

test("Standortsuche: unter 3 Treffern einmal im 15-km-Umkreis nachfragen", async () => {
  adresseCacheLeeren();
  const original = globalThis.fetch;
  const radien = [];
  let weitStatus = 200;
  const eins = { locations: [DHL_ANTWORT.locations[0]] };
  globalThis.fetch = async url => {
    if (!String(url).includes("location-finder")) return Response.json([]);
    const radius = new URL(String(url)).searchParams.get("radius");
    radien.push(radius);
    if (radius === "5000") return String(url).includes("postalCode=10115") ? Response.json(DHL_ANTWORT) : Response.json(eins);
    return weitStatus === 200 ? Response.json(DHL_ANTWORT) : new Response("{}", { status: weitStatus });
  };
  const abfrage = async (plz, env = {}) => {
    const req = new Request(`https://api.disorder119.com/versand/abholorte?plz=${plz}`, { headers: { Origin: SHOP } });
    const res = await handleAbholorte(req, { OPENPLZ_LADEN: async () => [], DHL_PRIVAT_API_KEY: "dhl-test", DHL_STANDORTSUCHE: "an", ...env }, new URL(req.url), "req", SHOP);
    return { status: res.status, daten: await res.json() };
  };
  try {
    // Stadt: genug Treffer im 5-km-Kreis, nur eine Abfrage.
    assert.equal((await abfrage("10115")).daten.orte.length, 3);
    assert.deepEqual(radien, ["5000"]);
    // Land: 1 Treffer -> zweite Abfrage mit 15 km.
    radien.length = 0;
    const land = await abfrage("79868");
    assert.equal(land.status, 200);
    assert.equal(land.daten.orte.length, 3);
    assert.equal(land.daten.quelle, "dhl");
    // Fehlt ein naher Ort in der 15-km-Antwort, bleibt er trotzdem drin.
    assert.deepEqual(ortlistenVereinen([{ typ: "packstation", nummer: "101", plz: "79868", entfernungM: 2000 }], [{ typ: "filiale", nummer: "636", plz: "79856", entfernungM: 5400 }, { typ: "packstation", nummer: "101", plz: "79868", entfernungM: 2100 }]).map(o => [o.nummer, o.entfernungM]), [["101", 2000], ["636", 5400]]);
    assert.deepEqual(radien, ["5000", "15000"]);
    // Faellt die zweite Abfrage aus, bleibt der eine Treffer - kein Fehler, kein OSM.
    radien.length = 0;
    weitStatus = 429;
    const halb = await abfrage("79868");
    assert.equal(halb.status, 200);
    assert.equal(halb.daten.quelle, "dhl");
    assert.equal(halb.daten.orte.length, 1);
  } finally {
    globalThis.fetch = original;
  }
});
