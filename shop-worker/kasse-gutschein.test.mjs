// Gutschein im Browser (assets/shop-promos.js + assets/kasse.js): Ein
// eingeloester oder abgelehnter Code darf spaetere Kaeufe nicht blockieren -
// ein Code, den nur eine offene Bestellung haelt, darf dabei nicht verloren gehen.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import worker from "./worker-entry.js";
import { applyCouponToCreatedOrder, assertCouponUsable, CouponCheckoutError } from "./coupon-checkout.js";
import { bestellGutschein, formatOrderConfirmation, loadOrderForConfirmation } from "./customer-mail.js";
import { renderInvoice } from "./tax-invoice.js";
import { claimCouponForOrder, issueRewardCoupon } from "./game-rewards.js";
import { versandCacheLeeren } from "./versand.js";
import { allMigrations, sqliteD1 } from "./test-d1.mjs";

const PROMOS = fs.readFileSync(new URL("../assets/shop-promos.js", import.meta.url), "utf8");
const KASSE = fs.readFileSync(new URL("../assets/kasse.js", import.meta.url), "utf8");
const WORKER = "https://api.disorder119.com";
const CODE_KEY = "d119_coupon_code";
const REWARD_KEY = "d119_reward_coupon";
const STUECK = { id: 9428, article: "9428", brand: "Jean Paul Gaultier", title: "Jean Paul Gaultier T-Shirt mit Print Damen Blau", price: 150, public_status: "AVAILABLE", grid_image: "assets/img/a/thumbs/0.webp" };
const VERSAND = { paket: "S", optionen: [{ id: "fest-dhl-S", art: "standard", titel: "DHL Paket", carrier: "DHL", preisCents: 0, tage: 2 }] };

// Knapper DOM-Nachbau: genug fuer shop-promos.js und kasse.js.
function element(tag = "div") {
  return {
    tagName: String(tag).toUpperCase(), children: [], parentNode: null, attributes: {}, dataset: {},
    style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    textContent: "", hidden: false, value: "", checked: false, disabled: false, readOnly: false, className: "", id: "", name: "", type: "",
    elements: [],
    appendChild(kind) { this.children.push(kind); if (kind && typeof kind === "object") kind.parentNode = this; return kind; },
    append(...kinder) { kinder.forEach(kind => this.appendChild(kind)); },
    insertBefore(kind) { return this.appendChild(kind); },
    insertAdjacentElement(_, kind) { return this.appendChild(kind); },
    removeChild(kind) { this.children = this.children.filter(k => k !== kind); return kind; },
    remove() {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; },
    removeAttribute(k) { delete this.attributes[k]; },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
    focus() {}, blur() {}, click() {}, scrollIntoView() {},
    querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; }, contains() { return false; },
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
  };
}

// Jede Seite bekommt eigene Schluessel - wie D119Schutz nach einem Neuladen.
let schluesselNr = 0;

function seite({ store = {}, antworten = {}, search = "", felder = {} } = {}) {
  const speicher = new Map(Object.entries(store));
  const anfragen = [];
  const ids = new Map();
  const body = element("body");
  const document = {
    documentElement: Object.assign(element("html"), { lang: "de" }), head: element("head"), body,
    activeElement: null, readyState: "complete", cookie: "",
    getElementById(id) {
      if (!ids.has(id)) ids.set(id, Object.assign(element("div"), { id, parentNode: body }));
      return ids.get(id);
    },
    querySelector() { return null; }, querySelectorAll() { return []; },
    createElement: element, createTextNode: text => ({ textContent: String(text) }),
    addEventListener() {}, removeEventListener() {},
  };
  for (const [id, wert] of Object.entries(felder)) document.getElementById(id).value = wert;
  const localStorage = {
    getItem: k => (speicher.has(k) ? speicher.get(k) : null),
    setItem: (k, v) => { speicher.set(k, String(v)); },
    removeItem: k => { speicher.delete(k); },
  };
  // Netz-Nachbau: der Pfad bestimmt die Antwort (Funktion, damit jede
  // Anfrage eine frische Response bekommt).
  async function fetch(url, init = {}) {
    const ziel = String(url);
    anfragen.push({ ziel, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
    const pfad = ziel.startsWith(WORKER) ? new URL(ziel).pathname : ziel;
    const antwort = antworten[pfad];
    if (!antwort) return new Response("{}", { status: 404 });
    return antwort(ziel, init);
  }
  const kontext = {
    document, localStorage, fetch, Response, URL, URLSearchParams, console,
    location: { search, pathname: "/kasse/", href: "https://disorder119.com/kasse/" + search },
    navigator: {}, history: { replaceState() {} }, addEventListener() {}, removeEventListener() {},
    setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: () => 0,
    MutationObserver: class { observe() {} disconnect() {} },
    SHOP_CONFIG: { shopWorkerUrl: WORKER, paypalClientId: "test", features: { paypalCheckout: true }, email: "shop@example.com" },
    KASSE_LANG: "de",
    D119Schutz: { schluessel: zweck => `${zweck}:${++schluesselNr}-0000000000000000`, waechter: () => ({ token: () => Promise.resolve("token") }) },
  };
  kontext.window = kontext;
  kontext.paypal = { Buttons(zahlung) { kontext.zahlung = zahlung; return { render() { return Promise.resolve(); } }; } };
  vm.createContext(kontext);
  return { kontext, speicher, anfragen, document, laden: quelle => vm.runInContext(quelle, kontext) };
}

const ruhe = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const json = (daten, status = 200) => () => Response.json(daten, { status });
const spielcode = code => JSON.stringify({ code, game: "zero-g-runway", issuedAt: 1, server: true });

test("rejected coupon (COUPON_INVALID_OR_USED) is forgotten in both keys, the next order goes without it", async () => {
  const s = seite({
    store: { [CODE_KEY]: "D119-SPIEL", [REWARD_KEY]: spielcode("D119-SPIEL") },
    antworten: { "/create-order": json({ error: "COUPON_INVALID_OR_USED", requestId: "r1" }, 409) },
  });
  s.laden(PROMOS);
  const res = await s.kontext.fetch(`${WORKER}/create-order`, { method: "POST", body: JSON.stringify({ itemIds: [9428] }) });
  assert.equal(res.status, 409, "die Kasse bekommt die Antwort unveraendert");
  assert.equal((await res.json()).error, "COUPON_INVALID_OR_USED");
  assert.equal(s.anfragen[0].body.couponCode, "D119-SPIEL");
  assert.equal(s.speicher.has(CODE_KEY), false);
  assert.equal(s.speicher.has(REWARD_KEY), false, "sonst schreibt der Warenkorb den Spielcode zurueck");
  await s.kontext.fetch(`${WORKER}/create-order`, { method: "POST", body: JSON.stringify({ itemIds: [9428] }) });
  assert.equal(Object.hasOwn(s.anfragen[1].body, "couponCode"), false);
});

// Inhaber-Bag, Durchsicht 25.12.2026: Jedes Neuzeichnen legt das Codefeld neu
// an. Ein vertippter Code darf dabei nur einmal als Fehlversuch zaehlen.
test("redrawing the bag checks a code only once; every check and clearing is announced to app.js", async () => {
  const s = seite({ store: { [CODE_KEY]: "FALSCH123" }, antworten: { "/coupons/validate": json({ valid: false }) } });
  const formulare = [], beobachter = [], gemeldet = [];
  s.document.createElement = tag => {
    const el = element(tag);
    if (tag === "form") {
      const teile = { input: element("input"), button: element("button"), "[data-coupon-status]": element("p") };
      el.querySelector = q => teile[q] || null;
      el.addEventListener = (_, f) => { el.absenden = () => f({ preventDefault() {} }); };
      formulare.push(el);
    }
    return el;
  };
  s.document.dispatchEvent = e => { gemeldet.push(e.type); return true; };
  s.document.getElementById("cartFoot").children.push(element("div"));
  Object.assign(s.kontext, {
    setTimeout: f => { f(); return 0; },
    CustomEvent: class { constructor(type) { this.type = type; } },
    MutationObserver: class { constructor(f) { beobachter.push(f); } observe() {} disconnect() {} },
  });
  const pruefungen = () => s.anfragen.filter(a => a.ziel.endsWith("/coupons/validate")).length;
  s.laden(PROMOS);
  await ruhe();
  assert.equal(pruefungen(), 1);
  beobachter[0](); await ruhe();
  beobachter[0](); await ruhe();
  assert.equal(formulare.length, 3, "das Feld wurde wirklich neu angelegt");
  assert.equal(pruefungen(), 1, "Neuzeichnen fragt nicht erneut");
  formulare[2].absenden(); await ruhe();
  assert.equal(pruefungen(), 2, "PRÜFEN fragt immer frisch");
  const vorher = gemeldet.length;
  formulare[2].querySelector("input").value = "";
  formulare[2].absenden(); await ruhe();
  assert.equal(pruefungen(), 2);
  assert.equal(s.speicher.has(CODE_KEY), false);
  assert.deepEqual(gemeldet.slice(vorher), ["d119:coupon-geprueft"], "geleerter Code: Versand neu rechnen");
});

test("other checkout errors keep the coupon, also COUPON_RESERVED (held by an open order)", async () => {
  let createAntwort = json({ error: "ITEM_UNAVAILABLE" }, 409);
  const s = seite({
    store: { [CODE_KEY]: "D119-SPIEL", [REWARD_KEY]: spielcode("D119-SPIEL") },
    antworten: { "/create-order": () => createAntwort(), "/capture-order": json({ error: "RESERVATION_EXPIRED" }, 409) },
  });
  s.laden(PROMOS);
  await s.kontext.fetch(`${WORKER}/create-order`, { method: "POST", body: "{}" });
  await s.kontext.fetch(`${WORKER}/capture-order`, { method: "POST", body: "{}" });
  createAntwort = json({ error: "COUPON_RESERVED", requestId: "r3" }, 409);
  await s.kontext.fetch(`${WORKER}/create-order`, { method: "POST", body: "{}" });
  assert.equal(s.speicher.get(CODE_KEY), "D119-SPIEL");
  assert.equal(JSON.parse(s.speicher.get(REWARD_KEY)).code, "D119-SPIEL");
});

test("after a successful payment the redeemed code is removed; a different unused game code stays", async () => {
  const s = seite({
    store: { [CODE_KEY]: "D119-NEWS", [REWARD_KEY]: spielcode("D119-SPIEL") },
    antworten: { "/capture-order": json({ ok: true, orderNumber: "D119-1", zahlung: "RESERVIERT" }) },
  });
  s.laden(PROMOS);
  await s.kontext.fetch(`${WORKER}/capture-order`, { method: "POST", body: "{}" });
  assert.equal(s.speicher.has(CODE_KEY), false);
  assert.equal(JSON.parse(s.speicher.get(REWARD_KEY)).code, "D119-SPIEL");

  const spiel = seite({
    store: { [CODE_KEY]: "D119-SPIEL", [REWARD_KEY]: spielcode("d119-spiel") },
    antworten: { "/capture-order": json({ ok: true }) },
  });
  spiel.laden(PROMOS);
  await spiel.kontext.fetch(`${WORKER}/capture-order`, { method: "POST", body: "{}" });
  assert.equal(spiel.speicher.has(CODE_KEY), false);
  assert.equal(spiel.speicher.has(REWARD_KEY), false);
});

test("checkout page: a used coupon shows a clear message, disappears from the summary and the retry pays without it", async () => {
  let createAntwort = json({ error: "COUPON_INVALID_OR_USED", requestId: "r2" }, 409);
  const s = seite({
    search: "?artikel=9428",
    store: { [CODE_KEY]: "D119-SPIEL", [REWARD_KEY]: spielcode("D119-SPIEL") },
    antworten: {
      "/data/catalog.json": json([STUECK]),
      "/versand/optionen": json(VERSAND),
      "/create-order": () => createAntwort(),
      "/capture-order": json({ ok: true, orderNumber: "D119-7", zahlung: "RESERVIERT" }),
    },
  });
  s.laden(PROMOS);
  s.laden(KASSE);
  await ruhe();
  const zahlung = s.kontext.zahlung;
  assert.ok(zahlung, "PayPal-Knopf eingerichtet");
  const gutschein = s.document.getElementById("kasseGutschein");
  assert.equal(gutschein.hidden, false);
  assert.match(gutschein.textContent, /D119-SPIEL/);

  const fehler = await zahlung.createOrder().then(() => null, err => err);
  assert.equal(fehler?.code, "COUPON_INVALID_OR_USED");
  zahlung.onError(fehler);
  assert.equal(s.document.getElementById("kasseStatus").textContent,
    "Dein Gutschein ist ungültig oder schon eingelöst – wir haben ihn entfernt. Klick bitte noch einmal auf PayPal, dann bezahlst du ohne Gutschein.");
  assert.equal(gutschein.hidden, true, "kein 'wird verrechnet' mehr");
  assert.equal(s.speicher.has(CODE_KEY), false);
  assert.equal(s.speicher.has(REWARD_KEY), false);

  createAntwort = json({ id: "PAYPAL-1", orderId: "o1", orderNumber: "D119-7", expiresAt: new Date(Date.now() + 900000).toISOString() });
  assert.equal(await zahlung.createOrder(), "PAYPAL-1");
  const zweite = s.anfragen.filter(a => a.ziel.endsWith("/create-order")).at(-1);
  assert.equal(Object.hasOwn(zweite.body, "couponCode"), false, "zweiter Versuch ohne Gutschein");
});

test("checkout page: paying with a coupon removes it, the next visit starts clean", async () => {
  const s = seite({
    search: "?artikel=9428",
    store: { [CODE_KEY]: "D119-NEWS" },
    antworten: {
      "/data/catalog.json": json([STUECK]),
      "/versand/optionen": json(VERSAND),
      "/create-order": json({ id: "PAYPAL-2", orderId: "o2", orderNumber: "D119-8", expiresAt: new Date(Date.now() + 900000).toISOString(), coupon: { applied: true } }),
      "/capture-order": json({ ok: true, orderNumber: "D119-8", zahlung: "RESERVIERT" }),
    },
  });
  s.laden(PROMOS);
  s.laden(KASSE);
  await ruhe();
  const zahlung = s.kontext.zahlung;
  assert.equal(await zahlung.createOrder(), "PAYPAL-2");
  assert.equal(s.anfragen.find(a => a.ziel.endsWith("/create-order")).body.couponCode, "D119-NEWS");
  assert.equal(s.speicher.get(CODE_KEY), "D119-NEWS", "bis zur Zahlung bleibt der Code");
  await zahlung.onApprove({ orderID: "PAYPAL-2" });
  assert.equal(s.speicher.has(CODE_KEY), false);
});

// Der Server unterscheidet: Haelt eine offene, nicht bezahlte Bestellung den
// Code, ist er nur voruebergehend belegt (COUPON_RESERVED) und wird nach
// Ablauf der Reservierung wieder frei. Nur unbekannt, eingeloest (REDEEMED)
// oder gesperrt (VOID) ist endgueltig (COUPON_INVALID_OR_USED).
test("server tells a coupon held by an open order (COUPON_RESERVED) apart from a finally unusable one", async () => {
  const DB = sqliteD1(allMigrations());
  const env = { DB };
  const [offen, abgelaufen, eingeloest, gesperrt, unbekannt] = [
    await issueRewardCoupon(DB, {}), await issueRewardCoupon(DB, {}), await issueRewardCoupon(DB, {}),
    await issueRewardCoupon(DB, {}), await issueRewardCoupon(DB, {}),
  ];
  const spaeter = new Date(Date.now() + 10 * 60_000).toISOString();
  const vorbei = new Date(Date.now() - 1000).toISOString();
  const setzen = (sql, ...werte) => DB.raw.prepare(sql).run(...werte);
  setzen("UPDATE reward_coupons SET status='RESERVED',reserved_order_id='o-offen',reserved_until=? WHERE id=?", spaeter, offen.id);
  setzen("UPDATE reward_coupons SET status='RESERVED',reserved_order_id='o-alt',reserved_until=? WHERE id=?", vorbei, abgelaufen.id);
  setzen("UPDATE reward_coupons SET status='REDEEMED',redeemed_order_id='o-bezahlt',redeemed_at=? WHERE id=?", vorbei, eingeloest.id);
  setzen("UPDATE reward_coupons SET status='VOID' WHERE id=?", gesperrt.id);
  setzen("DELETE FROM reward_coupons WHERE id=?", unbekannt.id);

  const pruefen = code => assertCouponUsable(env, code).then(() => "OK", fehler => {
    assert.ok(fehler instanceof CouponCheckoutError);
    assert.equal(fehler.status, 409);
    return fehler.code;
  });
  assert.equal(await pruefen(offen.code), "COUPON_RESERVED");
  assert.equal(await pruefen(abgelaufen.code), "OK", "abgelaufene Reservierung: wieder einloesbar");
  assert.equal(await pruefen(eingeloest.code), "COUPON_INVALID_OR_USED");
  assert.equal(await pruefen(gesperrt.code), "COUPON_INVALID_OR_USED");
  assert.equal(await pruefen(unbekannt.code), "COUPON_INVALID_OR_USED");

  // Wettlauf (Vorpruefung bestanden, eine andere Bestellung war schneller):
  // dieselbe Unterscheidung beim Reservieren selbst.
  await assert.rejects(claimCouponForOrder(env, offen.code, "o-zweit", 15000), e => e.code === "COUPON_RESERVED" && e.status === 409);
  await assert.rejects(claimCouponForOrder(env, eingeloest.code, "o-zweit", 15000), e => e.code === "COUPON_INVALID_OR_USED" && e.status === 409);
  const halter = DB.raw.prepare("SELECT status,reserved_order_id FROM reward_coupons WHERE id=?").get(offen.id);
  assert.deepEqual({ ...halter }, { status: "RESERVED", reserved_order_id: "o-offen" });
});

// Nachbau fuer den echten worker-entry: Shop-Katalog (Versand), GitHub
// (data/items.json) und PayPal (anlegen, Betrag korrigieren). Jede
// PayPal-Bestellung bekommt eine neue ID.
const SERVER_STUECK = { ...STUECK, taxonomy_category: "Tops", product_type: "T-Shirt" };
const KUNDIN = { kEmail: "kundin@example.com", kVorname: "Maria", kNachname: "Müller", kStrasse: "Nelseestraße", kNummer: "25a", kPlz: "63739", kOrt: "Aschaffenburg" };

function workerNetz() {
  const original = globalThis.fetch;
  const patches = [];
  let paypalNr = 0;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method || "GET";
    if (u.host === "disorder119.com" && u.pathname === "/data/catalog.json") return Response.json([SERVER_STUECK]);
    if (u.host === "api.github.com") {
      if (u.pathname.endsWith("/contents/data")) return Response.json([{ name: "items.json", type: "file", sha: "a".repeat(40) }]);
      if (u.pathname.endsWith(`/git/blobs/${"a".repeat(40)}`)) return new Response(JSON.stringify([SERVER_STUECK]));
    }
    if (u.host === "api-m.sandbox.paypal.com") {
      if (u.pathname === "/v1/oauth2/token") return Response.json({ access_token: "paypal-test-token" });
      if (u.pathname === "/v2/checkout/orders" && method === "POST") return Response.json({ id: `PAYPAL-${++paypalNr}`, status: "CREATED" }, { status: 201 });
      if (u.pathname.startsWith("/v2/checkout/orders/") && method === "PATCH") {
        patches.push(JSON.parse(init.body)[0].value);
        return new Response(null, { status: 204 });
      }
    }
    return new Response("{}", { status: 404 });
  };
  return { patches, restore() { globalThis.fetch = original; } };
}

test("checkout page reloaded while the own open order holds the coupon: the code stays and the later order is still discounted", async () => {
  versandCacheLeeren();
  const netz = workerNetz();
  const DB = sqliteD1(allMigrations());
  const env = { DB, GITHUB_TOKEN: "gh-test", PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "secret" };
  const { code } = await issueRewardCoupon(DB, {});
  // Die Kasse spricht mit dem echten worker-entry (D1 = sqlite).
  const anWorker = (ziel, init = {}) => worker.fetch(new Request(ziel, {
    method: init.method || "GET", headers: { ...(init.headers || {}), Origin: "https://disorder119.com" }, body: init.body,
  }), env);
  const antworten = { "/data/catalog.json": json([STUECK]), "/versand/optionen": anWorker, "/create-order": anWorker };
  const oeffnen = async store => {
    const s = seite({ search: "?artikel=9428", store, antworten, felder: KUNDIN });
    s.laden(PROMOS);
    s.laden(KASSE);
    await ruhe();
    assert.ok(s.kontext.zahlung, "PayPal-Knopf eingerichtet");
    return s;
  };
  const gutscheinZeile = () => ({ ...DB.raw.prepare("SELECT status,reserved_order_id FROM reward_coupons").get() });
  try {
    // 1. Klick: Bestellung mit Gutschein angelegt, der Code ist fuer sie reserviert.
    const erste = await oeffnen({ [CODE_KEY]: code, [REWARD_KEY]: spielcode(code) });
    assert.equal(await erste.kontext.zahlung.createOrder(), "PAYPAL-1");
    const ersteBestellung = DB.raw.prepare("SELECT id FROM commerce_orders").get().id;
    assert.deepEqual(gutscheinZeile(), { status: "RESERVED", reserved_order_id: ersteBestellung });

    // Seite neu geladen: neuer Schluessel, der Code haengt noch an der eigenen
    // offenen Bestellung. Er darf dabei nicht verloren gehen (Spielcode: einzige Kopie).
    const zweite = await oeffnen(Object.fromEntries(erste.speicher));
    const fehler = await zweite.kontext.zahlung.createOrder().then(() => null, e => e);
    assert.equal(fehler?.code, "COUPON_RESERVED");
    zweite.kontext.zahlung.onError(fehler);
    assert.equal(zweite.speicher.get(CODE_KEY), code, "Code bleibt im Browser");
    assert.equal(JSON.parse(zweite.speicher.get(REWARD_KEY)).code, code, "Spielcode bleibt im Browser");
    assert.equal(zweite.document.getElementById("kasseStatus").textContent,
      "Dein Gutschein ist gerade noch für eine offene, nicht bezahlte Bestellung reserviert – zum Beispiel nach einem geschlossenen PayPal-Fenster. Er bleibt gespeichert und ist nach spätestens 25 Minuten wieder frei. Versuch es dann bitte noch einmal.");
    assert.equal(zweite.document.getElementById("kasseGutschein").hidden, false, "Hinweis 'wird verrechnet' bleibt");
    assert.deepEqual(gutscheinZeile(), { status: "RESERVED", reserved_order_id: ersteBestellung });
    assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM commerce_orders").get().n, 1);

    // Stueck (15 min) und Gutschein (22 min) sind wieder frei: der naechste
    // Klick bestellt mit dem Gutschein - 150 EUR Ware werden zu 135 EUR.
    const vorbei = new Date(Date.now() - 1000).toISOString();
    DB.raw.prepare("UPDATE reservations SET expires_at=?").run(vorbei);
    DB.raw.prepare("UPDATE reward_coupons SET reserved_until=?").run(vorbei);
    assert.equal(await zweite.kontext.zahlung.createOrder(), "PAYPAL-2");
    const letzte = zweite.anfragen.filter(a => a.ziel.endsWith("/create-order")).at(-1);
    assert.equal(letzte.body.couponCode, code);
    assert.equal(netz.patches.length, 2, "beide Bestellungen rabattiert");
    const betrag = netz.patches.at(-1);
    assert.equal(betrag.breakdown ? betrag.breakdown.item_total.value : betrag.value, "135.00");
    const neu = DB.raw.prepare("SELECT id,subtotal_cents FROM commerce_orders WHERE status='PAYMENT_PENDING'").get();
    assert.equal(neu.subtotal_cents, 13500);
    assert.deepEqual(gutscheinZeile(), { status: "RESERVED", reserved_order_id: neu.id });
    assert.equal(DB.raw.prepare("SELECT status FROM commerce_orders WHERE id=?").get(ersteBestellung).status, "CANCELLED");
    assert.equal(zweite.speicher.get(CODE_KEY), code, "bis zur Zahlung bleibt der Code");
  } finally {
    netz.restore();
  }
});

// Artikel-Code (Migration 0045): Wort-Code mit Festpreis fuer genau ein
// Stueck - nur diese Zeile wird guenstiger, einmal einloesbar.
async function artikelCode(DB, code, itemId, festpreisCents, label) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  DB.raw.prepare(`INSERT INTO reward_coupons (id,code_hash,code_hint,discount_bps,username_key,status,created_at,item_id,fixed_price_cents,item_label)
    VALUES (?,?,?,10000,'artikelcode','ACTIVE',?,?,?,?)`).run(`ac-${itemId}`, hash, code.slice(-4), new Date().toISOString(), itemId, festpreisCents, label);
}

test("item code: lowercase word code sets exactly this piece to the fixed price", async () => {
  versandCacheLeeren();
  const netz = workerNetz();
  const DB = sqliteD1(allMigrations());
  const env = { DB, GITHUB_TOKEN: "gh-test", PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "secret" };
  await artikelCode(DB, "CLOSERWITHNYLON", 9428, 9000, "Jean Paul Gaultier T-Shirt");
  const anWorker = (ziel, init = {}) => worker.fetch(new Request(ziel, {
    method: init.method || "GET", headers: { ...(init.headers || {}), Origin: "https://disorder119.com" }, body: init.body,
  }), env);
  try {
    // Pruefen im Warenkorb: Festpreis und Name kommen vom Server.
    const pruefung = await anWorker("https://api.disorder119.com/coupons/validate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: " closerwithnylon " }),
    });
    assert.deepEqual(await pruefung.json(), { valid: true, oneTime: true, itemId: 9428, fixedPriceCents: 9000, itemLabel: "Jean Paul Gaultier T-Shirt" });

    const s = seite({ search: "?artikel=9428", store: { [CODE_KEY]: "closerwithnylon" }, felder: KUNDIN,
      antworten: { "/data/catalog.json": json([STUECK]), "/versand/optionen": anWorker, "/create-order": anWorker, "/coupons/validate": anWorker } });
    s.laden(PROMOS);
    s.laden(KASSE);
    await ruhe();
    // Die Kasse zeigt den Abzug schon vor PayPal: eigene Zeile, Gesamt gesenkt.
    // Die Vorschau kommt ueber /coupons/validate (Worker + SQLite) - auf langsamen Laeufern etwas spaeter.
    const zeilen = () => s.document.getElementById("kasseSumme").children.map(r => r.children.map(z => z.textContent));
    for (let i = 0; i < 100 && !zeilen().some(r => r[0] === "Gutschein CLOSERWITHNYLON"); i++) await ruhe();
    const summe = zeilen();
    assert.ok(summe.some(r => r.join(" | ") === "Gutschein CLOSERWITHNYLON | − 60,00 €"), JSON.stringify(summe));
    // Mit Code liegt der Warenwert (90 €) unter 119 € - der Versand (6,19 €) kommt dazu (Inhaber 04.11./13.12.2026).
    assert.ok(summe.some(r => r.join(" | ") === "Versand · DHL Paket | 6,19 €"), JSON.stringify(summe));
    assert.ok(summe.some(r => r.join(" | ") === "Gesamt | 96,19 €"), JSON.stringify(summe));
    assert.equal(await s.kontext.zahlung.createOrder(), "PAYPAL-1");
    const betrag = netz.patches.at(-1);
    assert.equal(betrag.breakdown ? betrag.breakdown.item_total.value : betrag.value, "90.00", "150 EUR -> 90 EUR");
    const bestellung = DB.raw.prepare("SELECT id,subtotal_cents FROM commerce_orders").get();
    assert.equal(bestellung.subtotal_cents, 9000);
    assert.equal(DB.raw.prepare("SELECT unit_price_cents FROM order_items WHERE order_id=?").get(bestellung.id).unit_price_cents, 9000);
    assert.deepEqual({ ...DB.raw.prepare("SELECT status,reserved_order_id FROM reward_coupons").get() },
      { status: "RESERVED", reserved_order_id: bestellung.id });
    // Mail und Rechnung nennen den Gutschein: Positionen tragen den bezahlten
    // Preis, der Abzug steht als Info dabei.
    assert.deepEqual(await bestellGutschein(env, bestellung.id), { cents: 6000, code: "CLOSERWITHNYLON", hint: "YLON", itemId: 9428 });
    const order = await loadOrderForConfirmation(env, bestellung.id);
    const profil = { mode: "small_business", confirmed: true, tax_number: "TEST-ONLY-123", seller: { name: "Muster", street: "Musterweg 1", city: "12345 Test", country: "DE" } };
    const mail = formatOrderConfirmation({ ...order, status: "PAID" }, { contactEmail: "bestellung@disorder119.com", taxProfile: profil, zahlung: "EINGEZOGEN", sprache: "de" });
    assert.ok(mail.text.includes("Warenwert vor Gutschein: 150,00 €"), mail.text);
    assert.ok(mail.text.includes("Gutschein CLOSERWITHNYLON: − 60,00 €"), mail.text);
    assert.ok(mail.text.includes("Zwischensumme: 90,00 €"), mail.text);
    assert.match(mail.html, /Gutschein CLOSERWITHNYLON/);
    const rechnung = renderInvoice({ ...order, status: "PAID" }, profil, "2026-11-04T10:00:00Z");
    assert.equal(rechnung.ready, true, JSON.stringify(rechnung.issues));
    assert.match(rechnung.html, /Preis vor Gutschein 150,00/);
    assert.match(rechnung.html, /Gutschein CLOSERWITHNYLON −60,00/);
    assert.match(rechnung.html, /§ 19 UStG/);
    assert.match(rechnung.text, /Gutschein CLOSERWITHNYLON: −60,00/);
    assert.match(rechnung.text, /Gesamt: 96,19/);
  } finally {
    netz.restore();
  }
});

test("item code for a piece that is not in the order: order cancelled, code free again, browser forgets it", async () => {
  versandCacheLeeren();
  const netz = workerNetz();
  const DB = sqliteD1(allMigrations());
  const env = { DB, GITHUB_TOKEN: "gh-test", PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "secret" };
  await artikelCode(DB, "CLOSERWITHNYLON", 6216, 7000, "Y-3 Grafik-Beanie");
  const anWorker = (ziel, init = {}) => worker.fetch(new Request(ziel, {
    method: init.method || "GET", headers: { ...(init.headers || {}), Origin: "https://disorder119.com" }, body: init.body,
  }), env);
  try {
    const s = seite({ search: "?artikel=9428", store: { [CODE_KEY]: "CLOSERWITHNYLON" }, felder: KUNDIN,
      antworten: { "/data/catalog.json": json([STUECK]), "/versand/optionen": anWorker, "/create-order": anWorker } });
    s.laden(PROMOS);
    s.laden(KASSE);
    await ruhe();
    const fehler = await s.kontext.zahlung.createOrder().then(() => null, e => e);
    assert.equal(fehler?.code, "COUPON_NOT_FOR_ORDER");
    s.kontext.zahlung.onError(fehler);
    assert.equal(s.speicher.has(CODE_KEY), false, "Code vergessen, der naechste Klick bestellt ohne");
    assert.match(s.document.getElementById("kasseStatus").textContent, /nur für ein bestimmtes Teil/);
    assert.equal(DB.raw.prepare("SELECT status FROM commerce_orders").get().status, "CANCELLED");
    assert.deepEqual({ ...DB.raw.prepare("SELECT status,reserved_order_id FROM reward_coupons").get() },
      { status: "ACTIVE", reserved_order_id: null });
    assert.equal(netz.patches.length, 0, "PayPal-Betrag nie veraendert");
  } finally {
    netz.restore();
  }
});

test("Aktionscode THANKS19 (Flyer): 19 % auf den Warenwert, fuer alle und mehrfach einloesbar", async () => {
  versandCacheLeeren();
  const netz = workerNetz();
  const DB = sqliteD1(allMigrations());
  const env = { DB, GITHUB_TOKEN: "gh-test", PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "secret", AKTIONSCODES: "THANKS19:19" };
  const anWorker = (ziel, init = {}) => worker.fetch(new Request(ziel, {
    method: init.method || "GET", headers: { ...(init.headers || {}), Origin: "https://disorder119.com" }, body: init.body,
  }), env);
  try {
    const pruefung = await anWorker("https://api.disorder119.com/coupons/validate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: " thanks19 " }),
    });
    assert.deepEqual(await pruefung.json(), { valid: true, discountPercent: 19, oneTime: false });
    // Zwei Bestellungen nacheinander: beide bekommen 19 %, der Code bleibt gueltig.
    for (let runde = 1; runde <= 2; runde++) {
      const s = seite({ search: "?artikel=9428", store: { [CODE_KEY]: "THANKS19" }, felder: KUNDIN,
        antworten: { "/data/catalog.json": json([STUECK]), "/versand/optionen": anWorker, "/create-order": anWorker, "/coupons/validate": anWorker } });
      s.laden(PROMOS);
      s.laden(KASSE);
      await ruhe();
      assert.equal(await s.kontext.zahlung.createOrder(), `PAYPAL-${runde}`);
      const betrag = netz.patches.at(-1);
      assert.equal(betrag.breakdown ? betrag.breakdown.item_total.value : betrag.value, "121.50", "150 EUR -> 121,50 EUR");
      // Wiederholter create-order-Aufruf derselben Bestellung: kein zweiter Abzug.
      const offen = DB.raw.prepare("SELECT id FROM commerce_orders WHERE status='PAYMENT_PENDING'").get();
      const nochmal = await applyCouponToCreatedOrder(env, "THANKS19", { orderId: offen.id });
      assert.equal(nochmal.discountPercent, 19);
      assert.equal(DB.raw.prepare("SELECT subtotal_cents FROM commerce_orders WHERE id=?").get(offen.id).subtotal_cents, 12150);
      assert.equal(netz.patches.length, runde, "PayPal nur einmal je Bestellung angepasst");
      // Wie nach abgebrochener Zahlung: Stueck wieder frei fuer die naechste Runde.
      DB.raw.prepare("UPDATE payments SET status='CANCELLED' WHERE status='CREATED'").run();
      DB.raw.prepare("UPDATE commerce_orders SET status='CANCELLED' WHERE status='PAYMENT_PENDING'").run();
      DB.raw.prepare("UPDATE reservations SET status='CANCELLED' WHERE status='RESERVED'").run();
      DB.raw.prepare("UPDATE inventory SET status='CANCELLED',version=version+1 WHERE status IN ('RESERVED','PAYMENT_PENDING')").run();
      DB.raw.prepare("UPDATE inventory SET status='AVAILABLE',version=version+1 WHERE status='CANCELLED'").run();
    }
    const bestellungen = DB.raw.prepare("SELECT id,subtotal_cents FROM commerce_orders ORDER BY created_at").all();
    assert.equal(bestellungen.length, 2);
    assert.ok(bestellungen.every(b => b.subtotal_cents === 12150), JSON.stringify(bestellungen));
    assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM reward_coupons").get().n, 0, "kein Eintrag in reward_coupons");
    assert.deepEqual(await bestellGutschein(env, bestellungen[0].id), { cents: 2850, code: "THANKS19", hint: "KS19", itemId: null });
    // Ohne AKTIONSCODES (oder "aus") gilt der Code nicht.
    const aus = await worker.fetch(new Request("https://api.disorder119.com/coupons/validate", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: "https://disorder119.com" }, body: JSON.stringify({ code: "THANKS19" }),
    }), { ...env, AKTIONSCODES: "aus" });
    assert.deepEqual(await aus.json(), { valid: false });
  } finally {
    netz.restore();
  }
});

test("Aktionscode mit einmal: jede E-Mail-Adresse nur in einer bezahlten Bestellung, andere Adressen weiter", async () => {
  versandCacheLeeren();
  const netz = workerNetz();
  const DB = sqliteD1(allMigrations());
  const env = { DB, GITHUB_TOKEN: "gh-test", PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "secret", AKTIONSCODES: "THANKS19:19:einmal" };
  const anWorker = (ziel, init = {}) => worker.fetch(new Request(ziel, {
    method: init.method || "GET", headers: { ...(init.headers || {}), Origin: "https://disorder119.com" }, body: init.body,
  }), env);
  const freigeben = () => {
    DB.raw.prepare("UPDATE payments SET status='CANCELLED' WHERE status='CREATED'").run();
    DB.raw.prepare("UPDATE commerce_orders SET status='CANCELLED' WHERE status='PAYMENT_PENDING'").run();
    DB.raw.prepare("UPDATE reservations SET status='CANCELLED' WHERE status='RESERVED'").run();
    DB.raw.prepare("UPDATE inventory SET status='CANCELLED',version=version+1 WHERE status IN ('RESERVED','PAYMENT_PENDING')").run();
    DB.raw.prepare("UPDATE inventory SET status='AVAILABLE',version=version+1 WHERE status='CANCELLED'").run();
  };
  const bestellen = async (email) => {
    const s = seite({ search: "?artikel=9428", store: { [CODE_KEY]: "THANKS19" }, felder: { ...KUNDIN, kEmail: email },
      antworten: { "/data/catalog.json": json([STUECK]), "/versand/optionen": anWorker, "/create-order": anWorker, "/coupons/validate": anWorker } });
    s.laden(PROMOS);
    s.laden(KASSE);
    await ruhe();
    return s.kontext.zahlung.createOrder().then(id => ({ id }), fehler => ({ fehler }));
  };
  try {
    // Erste Bestellung: 19 %. Abgebrochen zaehlt sie nicht - der Code geht noch einmal.
    assert.ok((await bestellen("maria.mueller@gmail.com")).id);
    freigeben();
    assert.ok((await bestellen("maria.mueller@gmail.com")).id, "abgebrochene Bestellung sperrt nicht");
    const bezahlt = DB.raw.prepare("SELECT id FROM commerce_orders WHERE status='PAYMENT_PENDING'").get();
    DB.raw.prepare("UPDATE commerce_orders SET status='PAID' WHERE id=?").run(bezahlt.id);
    freigeben(); // nur fuer den Test: dasselbe Stueck wieder frei
    // Dieselbe Adresse (auch anders geschrieben): abgelehnt, Bestellung storniert, PayPal-Betrag unveraendert.
    const patches = netz.patches.length;
    const zweite = await bestellen("Maria.Mueller+flyer@googlemail.com");
    assert.equal(zweite.fehler?.code, "COUPON_INVALID_OR_USED");
    assert.equal(netz.patches.length, patches);
    freigeben();
    // Eine andere Adresse bekommt die 19 % weiter.
    assert.ok((await bestellen("jemand.anderes@example.com")).id);
    assert.equal(netz.patches.at(-1).breakdown ? netz.patches.at(-1).breakdown.item_total.value : netz.patches.at(-1).value, "121.50");
    // Pruefen im Bag (ohne Adresse) bleibt gueltig.
    const pruefung = await anWorker("https://api.disorder119.com/coupons/validate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "THANKS19" }),
    });
    assert.deepEqual(await pruefung.json(), { valid: true, discountPercent: 19, oneTime: false });
  } finally {
    netz.restore();
  }
});

test("Aktionscode mit einmal: je Adresse nur eine offene Bestellung, Storno und Freigabe geben den Platz zurueck", async () => {
  const { claimCouponForOrder, releaseCouponClaim } = await import("./game-rewards.js");
  const DB = sqliteD1(allMigrations());
  const env = { DB, AKTIONSCODES: "THANKS19:19:einmal, IMMER10:10" };
  const bestellung = (id, email, status = "PAYMENT_PENDING") => DB.raw.prepare(`INSERT INTO commerce_orders
    (id,order_number,guest_email,status,currency,subtotal_cents,shipping_cents,total_cents,idempotency_key,created_at)
    VALUES (?,?,?,?,'EUR',15000,0,15000,?,?)`).run(id, `D119-${id}`, email, status, `idem-${id}`, new Date().toISOString());
  const status = (id, wert) => DB.raw.prepare("UPDATE commerce_orders SET status=? WHERE id=?").run(wert, id);
  const claim = (id, code = "THANKS19") => claimCouponForOrder(env, code, id, 15000);
  bestellung("a", "Kunde@gmail.com"); bestellung("b", "k.unde+flyer@googlemail.com"); bestellung("c", "andere@example.com"); bestellung("d", "kunde@gmail.com");

  // Gleichzeitig: genau eine bekommt den Rabatt, die andere ist nur voruebergehend belegt.
  const beide = await Promise.allSettled([claim("a"), claim("b")]);
  assert.equal(beide.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(beide.find(x => x.status === "rejected").reason.code, "COUPON_RESERVED");
  const [gewinner, verlierer] = beide[0].status === "fulfilled" ? ["a", "b"] : ["b", "a"];
  assert.equal((await claim(gewinner)).totalCents, 12150, "dieselbe Bestellung darf wiederholen");
  assert.equal((await claim("c")).totalCents, 12150, "andere Adresse unberuehrt");
  // Abgelaufen/storniert: frei. Freigabe nach einem PayPal-Fehler: auch frei.
  status(gewinner, "CANCELLED");
  const zweiter = await claim(verlierer);
  await releaseCouponClaim(env, zweiter.couponId, verlierer);
  assert.equal((await claim("d")).totalCents, 12150);
  // Bezahlt: endgueltig.
  status("d", "PAID");
  await assert.rejects(claim(verlierer), e => e.code === "COUPON_INVALID_OR_USED" && e.status === 409);
  // Code ohne "einmal" bleibt beliebig oft einloesbar, keine Klartext-Adresse gespeichert.
  assert.equal((await claim("a", "IMMER10")).totalCents, 13500);
  assert.equal((await claim("b", "IMMER10")).totalCents, 13500);
  assert.equal(JSON.stringify(DB.raw.prepare("SELECT * FROM aktionscode_belegt").all()).includes("@"), false);
});

test("Aktionscode: Enddatum bis=JJJJ-MM-TT (deutsche Zeit), ohne Enddatum unbegrenzt", async () => {
  const { aktionscode } = await import("./game-rewards.js");
  const env = { AKTIONSCODES: "THANKS19:19:bis=2027-03-31, SOMMER10:10:einmal" };
  assert.equal(aktionscode(env, "thanks19", new Date("2027-03-31T21:59:00Z")).discount_bps, 1900, "31.03. 23:59 deutsche Zeit");
  assert.equal(aktionscode(env, "THANKS19", new Date("2027-03-31T22:01:00Z")), null, "01.04. 00:01 deutsche Zeit");
  assert.deepEqual({ ...aktionscode(env, "SOMMER10", new Date("2099-01-01")) },
    { id: "aktion:SOMMER10", code: "SOMMER10", discount_bps: 1000, status: "ACTIVE", aktion: true, einmal: true, bis: "" });
  assert.equal(aktionscode(env, "ANDERER1"), null);
  assert.equal(aktionscode({ AKTIONSCODES: "aus" }, "THANKS19"), null);
  assert.equal(aktionscode({}, "THANKS19"), null);
});
