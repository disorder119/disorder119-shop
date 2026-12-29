import { TAG_MS, kontingentBelegen, kontingentFreigeben } from "./kontingent.js";
import { ipPepper, privateNetzHash } from "./privacy-security.js";
import { LOKALE_ORIGINS, lokaleEntwicklung } from "./lokale-entwicklung.js";

const ALLOWED_ORIGINS = new Set([
  "https://disorder119.com",
  "https://www.disorder119.com",
  "https://admin.disorder119.com",
]);
// localhost:8765 nur in der lokalen Entwicklung (LOKALE_ENTWICKLUNG="1");
// handleGameRewards setzt den Schalter je Anfrage aus env.
let lokal = false;

export const GAME_VERSION = "archive-raid-v3";
export const GAME_RULES = Object.freeze({
  // Keep the stable "warp" database id because the deployed D1 schema allows
  // warp/signal/memory. The public game itself is now only ARCHIVE RAID 119.
  warp: Object.freeze({ target: 48000, minDurationMs: 35000, maxDurationMs: 70000, maxScore: 150000 }),
});

const RUN_TTL_MS = 12 * 60 * 1000;
const COUPON_RESERVATION_MS = 22 * 60 * 1000;
const DISCOUNT_BPS = 1000;
const MAX_BODY_BYTES = 24 * 1024;

// Spiel-Codes nach denselben Regeln wie beim Newsletter (newsletter.js:
// hoechstens 2 Codes je Internetanschluss in 30 Tagen), dazu eine feste
// Tagesgrenze fuer alle Spiel-Codes zusammen. Ist eine Grenze erreicht, zaehlt
// der Score trotzdem fuer das Ranking - nur ohne Code.
export const SPIEL_CODES_JE_ANSCHLUSS = 2;
export const SPIEL_CODE_FENSTER_TAGE = 30;
export const SPIEL_CODES_JE_TAG = 25;

export class GameRewardError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function normalizeGame(value) {
  const game = String(value || "").trim().toLowerCase();
  if (["warp", "raid", "archive", "archive-raid", "signal", "memory"].includes(game)) return "warp";
  return "";
}

export function normalizeUsername(value) {
  const name = String(value || "").trim().replace(/\s+/g, " ").slice(0, 16);
  if (name.length < 3 || name.length > 16) return "";
  try {
    if (!/^[\p{L}\p{N}._ -]+$/u.test(name)) return "";
  } catch {
    if (!/^[A-Za-z0-9._ -]+$/.test(name)) return "";
  }
  return name;
}

export function normalizeCouponCode(value) {
  const code = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  return /^D119-10-[A-Z0-9]{10}$/.test(code) ? code : "";
}

// Wort-Codes fuer genau ein Stueck mit Festpreis (Migration 0045), z. B.
// CLOSERWITHNYLON: nur Buchstaben und Ziffern, 6-32 Zeichen.
export function normalizeArtikelCode(value) {
  const code = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9]{6,32}$/.test(code) ? code : "";
}

// Aktionscodes (Flyer-QR https://disorder119.com/?code=THANKS19, Inhaber
// 13.12.2026): ein Code fuer alle, mehrfach einloesbar, Prozent auf den
// Warenwert. Nicht in reward_coupons - gepflegt in wrangler.toml:
// AKTIONSCODES = "THANKS19:19:einmal" (mehrere mit Komma), "aus"/leer
// schaltet alle ab. Je Eintrag Code:Prozent, dahinter optional
//   einmal          - jede E-Mail-Adresse nur einmal (bezahlte Bestellungen,
//                     Schreibweisen wie beim Newsletter zusammengefasst)
//   bis=2027-03-31  - gilt bis einschliesslich diesem Tag (deutsche Zeit)
// Liefert eine Zeile im Format von reward_coupons.
export function aktionscode(env, value, jetzt = new Date()) {
  const code = normalizeArtikelCode(value);
  const liste = String(env?.AKTIONSCODES || "").trim();
  if (!code || !liste || liste.toLowerCase() === "aus") return null;
  for (const eintrag of liste.split(",")) {
    const [name, prozent, ...optionen] = eintrag.split(":").map(teil => String(teil || "").trim());
    const bps = Math.round(Number(String(prozent).replace(",", ".")) * 100);
    if (normalizeArtikelCode(name) !== code || !Number.isFinite(bps) || bps <= 0 || bps >= 10000) continue;
    const einmal = optionen.some(o => o.toLowerCase() === "einmal");
    const bis = optionen.map(o => /^bis=(\d{4}-\d{2}-\d{2})$/i.exec(o)?.[1]).find(Boolean) || "";
    if (bis && berlinerDatum(jetzt) > bis) return null;
    return { id: `aktion:${code}`, code, discount_bps: bps, status: "ACTIVE", aktion: true, einmal, bis };
  }
  return null;
}

function berlinerDatum(datum) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(datum);
}

// Ein Postfach, eine Schreibweise (wie canonicalEmail in newsletter.js):
// Plus-Anhang weg, bei Gmail zaehlen Punkte nicht, googlemail.com = gmail.com.
function postfach(email) {
  const [local = "", domain = ""] = String(email || "").trim().toLowerCase().split("@");
  if (!local || !domain) return "";
  const host = domain === "googlemail.com" ? "gmail.com" : domain;
  let name = local.split("+")[0];
  if (host === "gmail.com") name = name.replace(/\./g, "");
  return `${name}@${host}`;
}

// Adresse der Bestellung in der einen Schreibweise ('' ohne Adresse).
async function bestellPostfach(db, orderId) {
  const eigene = await db.prepare(`SELECT COALESCE(NULLIF(s.email,''),NULLIF(o.guest_email,''),NULLIF(c.email_normalized,'')) AS email
      FROM commerce_orders o
      LEFT JOIN order_contact_snapshots s ON s.order_id=o.id
      LEFT JOIN customers c ON c.id=o.customer_id
      WHERE o.id=? LIMIT 1`).bind(String(orderId)).first();
  return postfach(eigene?.email);
}

// "einmal": Hat dieselbe Adresse den Code schon in einer anderen, bezahlten
// (auch spaeter erstatteten) Bestellung benutzt? Offene Bestellungen regelt
// aktionscodeBelegen().
async function aktionscodeSchonBenutzt(db, aktion, orderId, adresse) {
  const frueher = (await db.prepare(`SELECT COALESCE(NULLIF(s.email,''),NULLIF(o.guest_email,''),NULLIF(c.email_normalized,'')) AS email
      FROM audit_events a
      JOIN commerce_orders o ON o.id=a.entity_id
      LEFT JOIN order_contact_snapshots s ON s.order_id=o.id
      LEFT JOIN customers c ON c.id=o.customer_id
      WHERE a.entity_type='order' AND a.event_type='COUPON_RESERVED' AND a.entity_id<>?
        AND json_extract(a.metadata_json,'$.code')=?
        AND o.status NOT IN ('RESERVED','PAYMENT_PENDING','CANCELLED')`).bind(String(orderId), aktion.code).all()).results || [];
  return frueher.some(zeile => postfach(zeile.email) === adresse);
}

// Zwei gleichzeitig offene Bestellungen derselben Adresse bekaemen sonst beide
// den Rabatt. Ein einziges UPSERT je Code und Adresse (Migration 0061): dieselbe
// Bestellung darf wiederholen, eine stornierte oder abgelaufene gibt den Platz
// frei (expirePurchaseReservations, nach 15 Minuten). Gespeichert wird nur ein
// Hash der Adresse mit dem Pepper der IP-Hashes.
// Ergebnis: "" = belegt, sonst der Ablehnungsgrund. Haelt eine noch offene
// Bestellung den Code, ist er wie bei den Einmal-Codes nur voruebergehend weg:
// COUPON_RESERVED laesst die Kasse den Code behalten.
async function aktionscodeBelegen(env, db, aktion, orderId, adresse) {
  const schluessel = await sha256Hex(`aktionscode:${adresse}:${ipPepper(env)}`);
  const id = String(orderId);
  const ergebnis = await db.prepare(`INSERT INTO aktionscode_belegt (code,adresse_hash,order_id,created_at)
    VALUES (?,?,?,?)
    ON CONFLICT(code,adresse_hash) DO UPDATE SET order_id=excluded.order_id,created_at=excluded.created_at
    WHERE aktionscode_belegt.order_id=excluded.order_id
      OR NOT EXISTS (SELECT 1 FROM commerce_orders o WHERE o.id=aktionscode_belegt.order_id AND o.status<>'CANCELLED')`)
    .bind(aktion.code, schluessel, id, new Date().toISOString()).run();
  if (Number(ergebnis?.meta?.changes || 0) === 1) return "";
  const halter = await db.prepare(`SELECT o.status FROM aktionscode_belegt b JOIN commerce_orders o ON o.id=b.order_id
    WHERE b.code=? AND b.adresse_hash=?`).bind(aktion.code, schluessel).first();
  return ["RESERVED", "PAYMENT_PENDING"].includes(halter?.status) ? "COUPON_RESERVED" : "COUPON_INVALID_OR_USED";
}

// Alles, was die Kasse einloesen kann: Spiel-/Newsletter-Code oder Artikel-Code.
export function normalizeEinloesbarerCode(value) {
  return normalizeCouponCode(value) || normalizeArtikelCode(value);
}

export function discountForSubtotal(subtotalCents, discountBps = DISCOUNT_BPS) {
  const subtotal = Math.max(0, Math.round(Number(subtotalCents) || 0));
  const bps = Math.max(0, Math.min(10000, Math.round(Number(discountBps) || 0)));
  const discountCents = Math.min(subtotal, Math.round(subtotal * bps / 10000));
  return {
    subtotalCents: subtotal,
    discountBps: bps,
    discountCents,
    totalCents: Math.max(1, subtotal - discountCents),
  };
}

// Warenwert nach Abzug eines Codes - ohne Datenbank, fuer die Versandregel
// "versandkostenfrei ab" (versand.js, worker.js create-order). stuecke:
// [{ id, cents }]. Artikel-Code: nur das eine Stueck auf den Festpreis (wie
// artikelCodeAnwenden), Prozent-Code: wie discountForSubtotal. Ohne gueltigen
// Code (row null) bleibt es die Summe.
export function rabattierterWarenwert(row, stuecke = []) {
  const summe = stuecke.reduce((s, it) => s + Math.max(0, Math.round(Number(it.cents) || 0)), 0);
  if (!row) return summe;
  if (row.item_id) {
    const stueck = stuecke.find(it => Number(it.id) === Number(row.item_id));
    const festpreis = Math.round(Number(row.fixed_price_cents) || 0);
    const rabatt = stueck ? Math.round(Number(stueck.cents) || 0) - festpreis : 0;
    return stueck && festpreis > 0 && rabatt > 0 && rabatt < summe ? summe - rabatt : summe;
  }
  return discountForSubtotal(summe, row.discount_bps).totalCents;
}

export function scoreIsPlausible(game, score, durationMs) {
  const rule = GAME_RULES[normalizeGame(game)];
  const value = Math.round(Number(score));
  const duration = Math.round(Number(durationMs));
  return Boolean(
    rule &&
    Number.isFinite(value) &&
    Number.isFinite(duration) &&
    value >= 0 &&
    value <= rule.maxScore &&
    duration >= rule.minDurationMs &&
    duration <= rule.maxDurationMs
  );
}

export function qualifiedScore(game, score) {
  const rule = GAME_RULES[normalizeGame(game)];
  return Boolean(rule && Number(score) >= rule.target);
}

function requireDb(env) {
  if (!env?.DB) throw new GameRewardError("GAME_DATABASE_NOT_CONFIGURED", 503);
  return env.DB;
}

function allowedOrigin(origin) {
  return Boolean(origin && (ALLOWED_ORIGINS.has(origin) || (lokal && LOKALE_ORIGINS.includes(origin))));
}

function headers(origin) {
  const out = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  };
  if (allowedOrigin(origin)) out["Access-Control-Allow-Origin"] = origin;
  return out;
}

function json(data, status = 200, origin = null) {
  return new Response(JSON.stringify(data), { status, headers: headers(origin) });
}

async function readJson(request) {
  const type = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (!type.includes("application/json")) throw new GameRewardError("CONTENT_TYPE_REQUIRED", 415);
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > MAX_BODY_BYTES) throw new GameRewardError("REQUEST_TOO_LARGE", 413);
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) throw new GameRewardError("REQUEST_TOO_LARGE", 413);
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new GameRewardError("INVALID_JSON", 400);
  }
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value || "")));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken(bytes = 24) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return Array.from(data, byte => byte.toString(16).padStart(2, "0")).join("");
}

function makeCouponCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const data = new Uint8Array(10);
  crypto.getRandomValues(data);
  let suffix = "";
  for (const byte of data) suffix += alphabet[byte % alphabet.length];
  return `D119-10-${suffix}`;
}

async function timingSafeHashMatch(plain, expectedHash) {
  const actual = await sha256Hex(plain);
  const a = new TextEncoder().encode(actual);
  const b = new TextEncoder().encode(String(expectedHash || ""));
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function spielCodesJeTag(env) {
  const configured = Number(env?.GAME_CODES_DAILY_CAP);
  return Number.isInteger(configured) && configured > 0 ? configured : SPIEL_CODES_JE_TAG;
}

async function rateLimit(request, env, scope) {
  if (!env?.RATE_LIMITER || typeof env.RATE_LIMITER.limit !== "function") return;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const result = await env.RATE_LIMITER.limit({ key: `games:${scope}:${ip}` });
  if (result && result.success === false) throw new GameRewardError("RATE_LIMITED", 429);
}

async function leaderboard(env, game, limit = 10) {
  const db = requireDb(env);
  const safeLimit = Math.max(1, Math.min(20, Math.round(Number(limit) || 10)));
  // v3 starts a clean leaderboard even though D1 keeps historical warp scores.
  const result = await db.prepare(`SELECT username, score, created_at AS createdAt
    FROM game_scores
    WHERE game_id=? AND detail_json LIKE ?
    ORDER BY score DESC, duration_ms ASC, created_at ASC LIMIT ?`)
    .bind(game, `%"version":"${GAME_VERSION}"%`, safeLimit).all();
  return result.results || [];
}

// Bot-Schutz wie bei Kasse, Konto und Newsletter: ohne ihn liessen sich die
// 10-%-Codes per Skript holen (der Origin-Kopf ist dort frei waehlbar). Ohne
// Secret (Tests, lokale Entwicklung) entfaellt die Pruefung; im Livebetrieb
// verlangt backend-runtime.js das Secret (HUMAN_LIVE_WRITES).
async function turnstilePruefen(request, env, fetcher = fetch) {
  if (!env?.TURNSTILE_SECRET) return;
  const token = request.headers.get("X-Turnstile-Token");
  if (!token) throw new GameRewardError("TURNSTILE_REQUIRED", 403);
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", String(token).slice(0, 2048));
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) form.append("remoteip", ip);
  let ergebnis = null;
  try {
    ergebnis = await (await fetcher("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form })).json();
  } catch { /* nicht pruefbar = nicht bestanden */ }
  if (!ergebnis?.success) throw new GameRewardError("TURNSTILE_FAILED", 403);
}

// Nur bekannte, kleine Felder speichern - frueher landete ein roher, bei 1200
// Zeichen abgeschnittener JSON-Ausschnitt des Browsers in detail_json.
const DETAIL_ZAHLEN = ["looks", "archive", "wrong", "dodged", "hits", "tries", "combo"];
export function detailBereinigen(detail) {
  const quelle = detail && typeof detail === "object" && !Array.isArray(detail) ? detail : {};
  const sauber = { version: GAME_VERSION };
  const mode = String(typeof quelle.mode === "string" ? quelle.mode : "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 40);
  if (mode) sauber.mode = mode;
  for (const feld of DETAIL_ZAHLEN) {
    if (quelle[feld] == null || typeof quelle[feld] === "object") continue;
    const n = Number(quelle[feld]);
    if (Number.isFinite(n)) sauber[feld] = Math.max(0, Math.min(1_000_000, Math.round(n)));
  }
  if (Array.isArray(quelle.finalLook)) {
    sauber.finalLook = quelle.finalLook.slice(0, 8)
      .map(id => (typeof id === "string" || typeof id === "number" ? String(id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) : ""))
      .filter(Boolean);
  }
  return sauber;
}

async function startRun(request, env, origin) {
  if (!allowedOrigin(origin)) throw new GameRewardError("ORIGIN_REQUIRED", 403);
  await rateLimit(request, env, "start");
  const body = await readJson(request);
  const game = normalizeGame(body.game);
  if (!game) throw new GameRewardError("INVALID_GAME", 400);
  await turnstilePruefen(request, env);

  const db = requireDb(env);
  const runId = crypto.randomUUID();
  const token = randomToken(24);
  const nowMs = Date.now();
  const startedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + RUN_TTL_MS).toISOString();

  await db.prepare(`INSERT INTO game_runs (id,run_token_hash,game_id,started_at,expires_at)
    VALUES (?,?,?,?,?)`)
    .bind(runId, await sha256Hex(token), game, startedAt, expiresAt).run();

  return json({ runId, runToken: token, game, startedAt: nowMs, expiresAt }, 201, origin);
}

// Einmaliger 10-%-Code. Auch der Newsletter vergibt seine Codes hierueber
// (ohne Spiel und Punktestand), damit Warenkorb und Checkout nur eine Sorte
// Gutschein kennen.
export async function issueRewardCoupon(db, { game = null, scoreId = null, usernameKey = null } = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = makeCouponCode();
    const hash = await sha256Hex(code);
    const id = crypto.randomUUID();
    try {
      await db.prepare(`INSERT INTO reward_coupons
        (id,code_hash,code_hint,discount_bps,source_game,source_score_id,username_key,status,created_at)
        VALUES (?,?,?,?,?,?,?,'ACTIVE',?)`)
        .bind(
          id,
          hash,
          code.slice(-4),
          DISCOUNT_BPS,
          game,
          scoreId,
          usernameKey,
          new Date().toISOString(),
        ).run();
      return { id, code, hint: code.slice(-4) };
    } catch (error) {
      if (!String(error?.message || error).toLowerCase().includes("unique")) throw error;
    }
  }
  throw new GameRewardError("COUPON_ISSUE_FAILED", 503);
}

async function issueCoupon(db, game, scoreId, usernameKey) {
  return (await issueRewardCoupon(db, { game, scoreId, usernameKey })).code;
}

// Code nur, solange Anschluss und Tag noch Codes frei haben. Ist keiner frei
// (leerer Code), bleibt der Score trotzdem gueltig.
async function issueLimitedCoupon(request, env, db, { game, scoreId, usernameKey, requestId }) {
  let netz;
  try {
    netz = await privateNetzHash(request, env, "spiel-code");
  } catch (error) {
    // Ohne IP-Schutz (LOGIN_IP_PEPPER fehlt im Livebetrieb) keine Codes.
    console.warn(JSON.stringify({ level: "warn", event: "game_coupon_ip_privacy_missing", requestId, code: String(error?.code || "").slice(0, 60) }));
    return { code: "", limited: true };
  }
  const platz = await kontingentBelegen(db, {
    art: "spiel-code",
    schluessel: netz,
    jeSchluessel: SPIEL_CODES_JE_ANSCHLUSS,
    fensterMs: SPIEL_CODE_FENSTER_TAGE * TAG_MS,
    gesamt: spielCodesJeTag(env),
    gesamtFensterMs: TAG_MS,
    bezug: scoreId,
    reqId: requestId,
  });
  if (!platz.ok) {
    console.warn(JSON.stringify({ level: "warn", event: "game_coupon_limited", requestId, grund: platz.grund }));
    return { code: "", limited: true };
  }
  try {
    return { code: await issueCoupon(db, game, scoreId, usernameKey), limited: false };
  } catch (error) {
    await kontingentFreigeben(db, platz.id);
    throw error;
  }
}

async function submitScore(request, env, origin, requestId = "") {
  // Codes gibt es nur fuer Anfragen aus dem Browser des Shops: ohne Origin
  // (Skript, curl) wird nichts eingetragen und nichts vergeben.
  if (!allowedOrigin(origin)) throw new GameRewardError("ORIGIN_REQUIRED", 403);
  await rateLimit(request, env, "score");
  const body = await readJson(request);
  const game = normalizeGame(body.game);
  const username = normalizeUsername(body.username);
  const runId = String(body.runId || "").trim();
  const runToken = String(body.runToken || "").trim();
  const score = Math.round(Number(body.score));
  const durationMs = Math.round(Number(body.durationMs));
  const detail = body.detail && typeof body.detail === "object" && !Array.isArray(body.detail) ? body.detail : {};

  if (!game) throw new GameRewardError("INVALID_GAME", 400);
  if (!username) throw new GameRewardError("INVALID_USERNAME", 400);
  if (!runId || !runToken) throw new GameRewardError("RUN_REQUIRED", 400);
  if (String(detail.version || "") !== GAME_VERSION) throw new GameRewardError("GAME_VERSION_REQUIRED", 409);
  if (!scoreIsPlausible(game, score, durationMs)) throw new GameRewardError("IMPLAUSIBLE_SCORE", 400);
  await turnstilePruefen(request, env);

  const db = requireDb(env);
  const run = await db.prepare("SELECT * FROM game_runs WHERE id=?").bind(runId).first();
  if (!run || run.game_id !== game) throw new GameRewardError("RUN_NOT_FOUND", 404);
  if (run.submitted_at) throw new GameRewardError("RUN_ALREADY_SUBMITTED", 409);
  if (run.expires_at <= new Date().toISOString()) throw new GameRewardError("RUN_EXPIRED", 409);
  if (!(await timingSafeHashMatch(runToken, run.run_token_hash))) throw new GameRewardError("RUN_TOKEN_INVALID", 403);

  const serverElapsed = Date.now() - Date.parse(run.started_at);
  if (
    !Number.isFinite(serverElapsed) ||
    serverElapsed < Math.max(GAME_RULES[game].minDurationMs, durationMs * 0.7) ||
    serverElapsed > RUN_TTL_MS
  ) {
    throw new GameRewardError("RUN_TIMING_INVALID", 409);
  }

  const detailJson = JSON.stringify(detailBereinigen(detail));
  const scoreId = crypto.randomUUID();
  const usernameKey = username.toLocaleLowerCase("de-DE");
  const submittedAt = new Date().toISOString();

  try {
    await db.batch([
      db.prepare(`INSERT INTO game_scores
        (id,run_id,game_id,username,username_key,score,duration_ms,detail_json,created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`)
        .bind(scoreId, runId, game, username, usernameKey, score, durationMs, detailJson, submittedAt),
      db.prepare("UPDATE game_runs SET submitted_at=? WHERE id=? AND submitted_at IS NULL")
        .bind(submittedAt, runId),
    ]);
  } catch (error) {
    if (String(error?.message || error).toLowerCase().includes("unique")) {
      throw new GameRewardError("RUN_ALREADY_SUBMITTED", 409);
    }
    throw error;
  }

  const qualified = qualifiedScore(game, score);
  const coupon = qualified
    ? await issueLimitedCoupon(request, env, db, { game, scoreId, usernameKey, requestId })
    : { code: "", limited: false };
  const couponCode = coupon.code;
  return json({
    ok: true,
    gameTitle: "ARCHIVE RAID 119",
    version: GAME_VERSION,
    qualified,
    target: GAME_RULES[game].target,
    couponCode,
    discountPercent: couponCode ? 10 : 0,
    ...(coupon.limited ? { couponLimited: true } : {}),
    leaderboard: await leaderboard(env, game, 10),
  }, 201, origin);
}

async function getLeaderboard(request, env, url, origin) {
  await rateLimit(request, env, "leaderboard");
  const game = normalizeGame(url.searchParams.get("game"));
  if (!game) throw new GameRewardError("INVALID_GAME", 400);
  return json({
    game,
    gameTitle: "ARCHIVE RAID 119",
    version: GAME_VERSION,
    target: GAME_RULES[game].target,
    scores: await leaderboard(env, game, url.searchParams.get("limit")),
  }, 200, origin);
}

export async function findValidCoupon(env, value) {
  const aktion = aktionscode(env, value);
  if (aktion) return aktion;
  const code = normalizeEinloesbarerCode(value);
  if (!code) return null;
  const db = requireDb(env);
  const hash = await sha256Hex(code);
  const row = await db.prepare("SELECT * FROM reward_coupons WHERE code_hash=? LIMIT 1").bind(hash).first();
  if (!row || row.status === "REDEEMED" || row.status === "VOID") return null;
  const nowIso = new Date().toISOString();
  if (row.status === "RESERVED" && row.reserved_until && row.reserved_until > nowIso) return null;
  return row;
}

// Ein Code, der schon fuer genau diese Bestellung reserviert oder dort
// eingeloest ist - fuer eine andere Bestellung bleibt er ungueltig.
export async function findCouponHeldByOrder(env, value, orderId) {
  const code = normalizeEinloesbarerCode(value);
  if (!code || !orderId) return null;
  const db = requireDb(env);
  const row = await db.prepare(`SELECT * FROM reward_coupons WHERE code_hash=?
      AND ((status='RESERVED' AND reserved_order_id=?) OR (status='REDEEMED' AND redeemed_order_id=?)) LIMIT 1`)
    .bind(await sha256Hex(code), String(orderId), String(orderId)).first();
  return row || null;
}

// Warum ein Code gerade nicht einloesbar ist. Haelt ihn eine offene, nicht
// bezahlte Bestellung, ist er nur voruebergehend belegt: COUPON_RESERVED,
// nach Ablauf der Reservierung wieder einloesbar - die Kasse behaelt ihn.
// Unbekannt, eingeloest (REDEEMED) oder gesperrt (VOID) ist endgueltig.
async function couponRejectionForHash(db, hash) {
  const row = await db.prepare("SELECT status,reserved_until FROM reward_coupons WHERE code_hash=? LIMIT 1").bind(hash).first();
  const nowIso = new Date().toISOString();
  return row?.status === "RESERVED" && row.reserved_until && row.reserved_until > nowIso
    ? "COUPON_RESERVED"
    : "COUPON_INVALID_OR_USED";
}

export async function couponRejectionCode(env, value) {
  const code = normalizeEinloesbarerCode(value);
  if (!code) return "COUPON_INVALID_OR_USED";
  return couponRejectionForHash(requireDb(env), await sha256Hex(code));
}

async function validateCoupon(request, env, origin) {
  await rateLimit(request, env, "coupon");
  const body = await readJson(request);
  const row = await findValidCoupon(env, body.code);
  if (!row) return json({ valid: false }, 200, origin);
  if (row.item_id && row.fixed_price_cents) {
    return json({
      valid: true, oneTime: true, itemId: Number(row.item_id),
      fixedPriceCents: Number(row.fixed_price_cents), itemLabel: String(row.item_label || ""),
    }, 200, origin);
  }
  return json({ valid: true, discountPercent: row.discount_bps / 100, oneTime: !row.aktion }, 200, origin);
}

export async function claimCouponForOrder(env, value, orderId, subtotalCents) {
  // Aktionscode: bleibt fuer alle einloesbar. Mit "einmal" haelt ihn je
  // Adresse nur eine Bestellung.
  const aktion = aktionscode(env, value);
  if (aktion) {
    if (aktion.einmal) {
      const db = requireDb(env);
      const adresse = await bestellPostfach(db, orderId);
      // Ohne Adresse keine Pruefung moeglich: dann nicht einloesen.
      if (!adresse || await aktionscodeSchonBenutzt(db, aktion, orderId, adresse)) {
        throw new GameRewardError("COUPON_INVALID_OR_USED", 409);
      }
      const grund = await aktionscodeBelegen(env, db, aktion, orderId, adresse);
      if (grund) throw new GameRewardError(grund, 409);
    }
    return { couponId: aktion.id, orderId: String(orderId), aktion: true, ...discountForSubtotal(subtotalCents, aktion.discount_bps) };
  }
  const code = normalizeEinloesbarerCode(value);
  if (!code) return null;
  const db = requireDb(env);
  const hash = await sha256Hex(code);
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const reservedUntil = new Date(nowDate.getTime() + COUPON_RESERVATION_MS).toISOString();

  await db.prepare(`UPDATE reward_coupons
    SET status='ACTIVE',reserved_order_id=NULL,reserved_until=NULL
    WHERE status='RESERVED' AND reserved_until<=?`).bind(nowIso).run();

  const result = await db.prepare(`UPDATE reward_coupons
    SET status='RESERVED',reserved_order_id=?,reserved_until=?
    WHERE code_hash=? AND status='ACTIVE'`)
    .bind(String(orderId), reservedUntil, hash).run();

  if (!result.meta?.changes) throw new GameRewardError(await couponRejectionForHash(db, hash), 409);

  const row = await db.prepare("SELECT * FROM reward_coupons WHERE code_hash=?").bind(hash).first();
  if (row.item_id) return artikelCodeAnwenden(db, row, String(orderId), subtotalCents);
  const money = discountForSubtotal(subtotalCents, row.discount_bps);
  return { couponId: row.id, orderId: String(orderId), ...money };
}

// Artikel-Code: nur die Zeile des Stuecks wird auf den Festpreis gesetzt, alle
// anderen Stuecke der Bestellung bleiben unveraendert. Fehlt das Stueck (oder
// waere der Festpreis nicht guenstiger), wird die Reservierung zurueckgegeben.
async function artikelCodeAnwenden(db, row, orderId, subtotalCents) {
  const zeile = await db.prepare("SELECT id,unit_price_cents FROM order_items WHERE order_id=? AND item_id=? LIMIT 1")
    .bind(orderId, Number(row.item_id)).first();
  const festpreis = Math.round(Number(row.fixed_price_cents) || 0);
  const rabatt = zeile ? Math.round(Number(zeile.unit_price_cents) || 0) - festpreis : 0;
  const subtotal = Math.max(0, Math.round(Number(subtotalCents) || 0));
  if (!zeile || festpreis <= 0 || rabatt <= 0 || rabatt >= subtotal) {
    await db.prepare(`UPDATE reward_coupons
      SET status='ACTIVE',reserved_order_id=NULL,reserved_until=NULL
      WHERE id=? AND status='RESERVED' AND reserved_order_id=?`).bind(row.id, orderId).run();
    throw new GameRewardError("COUPON_NOT_FOR_ORDER", 409);
  }
  return {
    couponId: row.id, orderId, subtotalCents: subtotal,
    discountBps: Math.round(rabatt * 10000 / subtotal), discountCents: rabatt, totalCents: subtotal - rabatt,
    zeileId: zeile.id, zeilenPreisCents: festpreis, itemId: Number(row.item_id),
  };
}

export async function releaseCouponClaim(env, couponId, orderId) {
  if (!env?.DB || !couponId || !orderId) return;
  if (String(couponId).startsWith("aktion:")) {
    await env.DB.prepare("DELETE FROM aktionscode_belegt WHERE code=? AND order_id=?")
      .bind(String(couponId).slice("aktion:".length), String(orderId)).run();
    return;
  }
  await env.DB.prepare(`UPDATE reward_coupons
    SET status='ACTIVE',reserved_order_id=NULL,reserved_until=NULL
    WHERE id=? AND status='RESERVED' AND reserved_order_id=?`)
    .bind(String(couponId), String(orderId)).run();
}

export async function redeemCouponForOrder(env, orderId) {
  if (!env?.DB || !orderId) return;
  const nowIso = new Date().toISOString();
  await env.DB.prepare(`UPDATE reward_coupons
    SET status='REDEEMED',redeemed_order_id=?,redeemed_at=?,reserved_until=NULL
    WHERE status='RESERVED' AND reserved_order_id=?`)
    .bind(String(orderId), nowIso, String(orderId)).run();
}

export function isGameRewardsRoute(pathname) {
  return pathname === "/games/start" ||
    pathname === "/games/score" ||
    pathname === "/games/leaderboard" ||
    pathname === "/coupons/validate";
}

export async function handleGameRewards(
  request,
  env,
  url = new URL(request.url),
  requestId = "",
  origin = request.headers.get("Origin"),
) {
  lokal = lokaleEntwicklung(env);
  if (request.method === "OPTIONS") {
    if (origin && !allowedOrigin(origin)) return new Response(null, { status: 403 });
    const preflight = new Headers(headers(origin));
    preflight.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    preflight.set("Access-Control-Allow-Headers", "Content-Type, X-Turnstile-Token");
    preflight.set("Access-Control-Max-Age", "600");
    preflight.delete("Content-Type");
    return new Response(null, { status: 204, headers: preflight });
  }

  if (origin && !allowedOrigin(origin)) {
    return json({ error: "ORIGIN_NOT_ALLOWED", requestId }, 403, origin);
  }

  try {
    // "return await": nur so landen Fehler der Routen (INVALID_GAME,
    // RATE_LIMITED ...) hier im catch und nicht als 500 beim Aufrufer.
    if (url.pathname === "/games/start" && request.method === "POST") return await startRun(request, env, origin);
    if (url.pathname === "/games/score" && request.method === "POST") return await submitScore(request, env, origin, requestId);
    if (url.pathname === "/games/leaderboard" && request.method === "GET") return await getLeaderboard(request, env, url, origin);
    if (url.pathname === "/coupons/validate" && request.method === "POST") return await validateCoupon(request, env, origin);
    return json({ error: "METHOD_NOT_ALLOWED", requestId }, 405, origin);
  } catch (error) {
    if (error instanceof GameRewardError) {
      return json({ error: error.code, requestId }, error.status, origin);
    }
    console.error(JSON.stringify({
      level: "error",
      event: "game_reward_error",
      requestId,
      message: String(error?.message || error).slice(0, 160),
    }));
    return json({ error: "GAME_REWARD_ERROR", requestId }, 500, origin);
  }
}
