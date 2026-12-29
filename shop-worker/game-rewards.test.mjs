import test from "node:test";
import assert from "node:assert/strict";
import {
  GAME_RULES,
  GAME_VERSION,
  discountForSubtotal,
  normalizeCouponCode,
  normalizeGame,
  normalizeUsername,
  qualifiedScore,
  scoreIsPlausible,
} from "./game-rewards.js";

test("Archive Raid is the single public reward game with a hard target", () => {
  assert.equal(GAME_VERSION, "archive-raid-v3");
  assert.equal(normalizeGame("WARP"), "warp");
  assert.equal(normalizeGame("raid"), "warp");
  assert.equal(normalizeGame("signal"), "warp");
  assert.equal(normalizeGame("memory"), "warp");
  assert.equal(normalizeGame("unknown"), "");
  assert.deepEqual(Object.keys(GAME_RULES), ["warp"]);
  assert.equal(GAME_RULES.warp.target, 48000);
  assert.equal(GAME_RULES.warp.maxScore, 150000);
});

test("public usernames are bounded and reject markup", () => {
  assert.equal(normalizeUsername("  archive_119  "), "archive_119");
  assert.equal(normalizeUsername("ab"), "");
  assert.equal(normalizeUsername("<script>alert(1)</script>"), "");
  assert.equal(normalizeUsername("Jean Paul"), "Jean Paul");
});

test("Archive Raid scores need full-run timing and bounded values", () => {
  assert.equal(scoreIsPlausible("warp", 52000, 42000), true);
  assert.equal(scoreIsPlausible("raid", 48000, 35000), true);
  assert.equal(scoreIsPlausible("warp", 52000, 1000), false);
  assert.equal(scoreIsPlausible("warp", 999999, 42000), false);
  assert.equal(qualifiedScore("warp", 47999), false);
  assert.equal(qualifiedScore("warp", 48000), true);
});

test("10 percent coupon calculation never trusts floating browser prices", () => {
  assert.deepEqual(discountForSubtotal(28000, 1000), {
    subtotalCents: 28000,
    discountBps: 1000,
    discountCents: 2800,
    totalCents: 25200,
  });
  assert.equal(discountForSubtotal(1, 1000).totalCents, 1);
});

test("only server reward code format is accepted", () => {
  assert.equal(normalizeCouponCode(" d119-10-abc234def5 "), "D119-10-ABC234DEF5");
  assert.equal(normalizeCouponCode("D11910-WAR-LOCAL1"), "");
  assert.equal(normalizeCouponCode("SAVE10"), "");
});

// ------------------------------------------------------------------ HTTP gegen echte Migrationen

import { createHash } from "node:crypto";
import workerEntry from "./worker-entry.js";
import { detailBereinigen, handleGameRewards, SPIEL_CODES_JE_ANSCHLUSS } from "./game-rewards.js";
import { allMigrations, sqliteD1 } from "./test-d1.mjs";

const SHOP = "https://disorder119.com";

// Ein Lauf, der vor 45 Sekunden gestartet wurde - wie nach einer echten Runde.
function laufAnlegen(DB) {
  const id = crypto.randomUUID();
  const token = crypto.randomUUID().replace(/-/g, "");
  DB.raw.prepare("INSERT INTO game_runs (id,run_token_hash,game_id,started_at,expires_at) VALUES (?,?,?,?,?)")
    .run(id, createHash("sha256").update(token).digest("hex"), "warp",
      new Date(Date.now() - 45000).toISOString(), new Date(Date.now() + 600000).toISOString());
  return { id, token };
}

async function punkte(env, { ip = "192.0.2.10", origin = SHOP, score = 52000, name = "Spieler119" } = {}) {
  const lauf = laufAnlegen(env.DB);
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": ip };
  if (origin) headers.Origin = origin;
  const request = new Request("https://api.disorder119.com/games/score", {
    method: "POST",
    headers,
    body: JSON.stringify({ game: "warp", username: name, runId: lauf.id, runToken: lauf.token, score, durationMs: 40000, detail: { version: GAME_VERSION } }),
  });
  const response = await handleGameRewards(request, env, new URL(request.url), "req-spiel", origin);
  return { status: response.status, data: await response.json() };
}

test("leaderboard without a valid game answers 400 INVALID_GAME instead of 500", async () => {
  const DB = sqliteD1(allMigrations());
  for (const query of ["", "?game=", "?game=tetris"]) {
    const response = await workerEntry.fetch(new Request(`https://api.disorder119.com/games/leaderboard${query}`, { headers: { Origin: SHOP } }), { DB }, { waitUntil() {} });
    assert.equal(response.status, 400, query);
    assert.equal((await response.json()).error, "INVALID_GAME");
  }
  const ok = await workerEntry.fetch(new Request("https://api.disorder119.com/games/leaderboard?game=warp", { headers: { Origin: SHOP } }), { DB }, { waitUntil() {} });
  assert.equal(ok.status, 200);
  // Auch die anderen Fehler der Spiel-Routen kommen als sauberer Code an.
  const limiter = { limit: async () => ({ success: false }) };
  const gebremst = await workerEntry.fetch(new Request("https://api.disorder119.com/games/leaderboard?game=warp", { headers: { Origin: SHOP } }), { DB, RATE_LIMITER: limiter }, { waitUntil() {} });
  assert.equal(gebremst.status, 429);
  assert.equal((await gebremst.json()).error, "RATE_LIMITED");
});

test("score without Origin is refused: no entry, no code", async () => {
  const DB = sqliteD1(allMigrations());
  const res = await punkte({ DB }, { origin: null });
  assert.equal(res.status, 403);
  assert.equal(res.data.error, "ORIGIN_REQUIRED");
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM game_scores").get().n, 0);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM reward_coupons").get().n, 0);
});

test("game codes: at most two per connection (IPv6 per /64) in 30 days, score still counts", async () => {
  const DB = sqliteD1(allMigrations());
  const env = { DB };
  const codes = [];
  for (let i = 0; i < SPIEL_CODES_JE_ANSCHLUSS; i++) {
    const res = await punkte(env, { ip: `2001:db8:1:2::${i + 1}`, name: `Spieler${i + 1}` });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.match(res.data.couponCode, /^D119-10-[A-Z0-9]{10}$/);
    assert.equal(res.data.couponLimited, undefined);
    codes.push(res.data.couponCode);
  }
  // Andere Adresse im selben /64-Netz: derselbe Anschluss, kein Code mehr.
  const dritte = await punkte(env, { ip: "2001:db8:1:2:ffff:eeee:dddd:cccc", name: "Spieler3" });
  assert.equal(dritte.status, 201);
  assert.equal(dritte.data.qualified, true);
  assert.equal(dritte.data.couponCode, "");
  assert.equal(dritte.data.discountPercent, 0);
  assert.equal(dritte.data.couponLimited, true);
  assert.ok(dritte.data.leaderboard.some(row => row.username === "Spieler3"), "Score steht trotzdem im Ranking");
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM reward_coupons").get().n, 2);
  // Ein anderer Anschluss bekommt seinen Code.
  const anders = await punkte(env, { ip: "2001:db8:1:3::1", name: "Spieler4" });
  assert.match(anders.data.couponCode, /^D119-10-/);
  // Unter dem Ziel: weder Code noch Hinweis.
  const knapp = await punkte(env, { ip: "198.51.100.7", score: 1000, name: "Spieler5" });
  assert.equal(knapp.data.qualified, false);
  assert.equal(knapp.data.couponLimited, undefined);
  // Nach 30 Tagen ist der Anschluss wieder frei.
  DB.raw.prepare("UPDATE audit_events SET created_at=? WHERE entity_type='kontingent:spiel-code'")
    .run(new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString());
  const spaeter = await punkte(env, { ip: "2001:db8:1:2::9", name: "Spieler6" });
  assert.match(spaeter.data.couponCode, /^D119-10-/);
});

test("game codes: fixed daily cap across all connections", async () => {
  const DB = sqliteD1(allMigrations());
  const env = { DB, GAME_CODES_DAILY_CAP: "3" };
  const ergebnisse = [];
  for (let i = 0; i < 5; i++) ergebnisse.push(await punkte(env, { ip: `203.0.113.${i + 1}`, name: `Tag${i + 1}` }));
  assert.deepEqual(ergebnisse.map(r => Boolean(r.data.couponCode)), [true, true, true, false, false]);
  assert.deepEqual(ergebnisse.map(r => r.data.couponLimited === true), [false, false, false, true, true]);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM reward_coupons").get().n, 3);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM game_scores").get().n, 5);
});

test("rabattierterWarenwert: Festpreis-Code nur fuer das eine Stueck, Prozent-Code auf die Summe, sonst die Summe", async () => {
  const { rabattierterWarenwert } = await import("./game-rewards.js");
  const stuecke = [{ id: 9402, cents: 12000 }, { id: 9403, cents: 6000 }];
  assert.equal(rabattierterWarenwert(null, stuecke), 18000);
  // Artikel-Code CLOSERWITHNYLON-artig: 120 € -> 70 € fuer Stueck 9402.
  assert.equal(rabattierterWarenwert({ item_id: 9402, fixed_price_cents: 7000 }, stuecke), 13000);
  assert.equal(rabattierterWarenwert({ item_id: 9402, fixed_price_cents: 7000 }, [{ id: 9402, cents: 12000 }]), 7000, "allein: unter der 99-Euro-Grenze");
  // Stueck nicht dabei oder Festpreis nicht guenstiger: keine Aenderung.
  assert.equal(rabattierterWarenwert({ item_id: 9999, fixed_price_cents: 7000 }, stuecke), 18000);
  assert.equal(rabattierterWarenwert({ item_id: 9403, fixed_price_cents: 9000 }, stuecke), 18000);
  // Prozent-Code (Spiel): 10 % auf alles.
  assert.equal(rabattierterWarenwert({ discount_bps: 1000 }, stuecke), 16200);
});

test("Spiel: Start ohne Shop-Herkunft wird abgelehnt, Preflight erlaubt den Turnstile-Kopf", async () => {
  const DB = sqliteD1(allMigrations());
  const url = "https://api.disorder119.com/games/start";
  const ohne = await handleGameRewards(new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"game":"warp"}' }), { DB }, new URL(url), "r", null);
  assert.equal(ohne.status, 403);
  assert.equal((await ohne.json()).error, "ORIGIN_REQUIRED");
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM game_runs").get().n, 0);
  const vorab = await handleGameRewards(new Request(url, { method: "OPTIONS", headers: { Origin: SHOP } }), {}, new URL(url), "r", SHOP);
  assert.equal(vorab.status, 204);
  assert.match(vorab.headers.get("Access-Control-Allow-Headers"), /X-Turnstile-Token/);
});

test("Spiel: mit TURNSTILE_SECRET gibt es Lauf und 10-%-Code nur mit gueltigem Token", async () => {
  const DB = sqliteD1(allMigrations());
  const env = { DB, TURNSTILE_SECRET: "geheim" };
  const ruf = (pfad, inhalt, token) => {
    const url = `https://api.disorder119.com${pfad}`;
    const headers = { "Content-Type": "application/json", Origin: SHOP, "CF-Connecting-IP": "192.0.2.77" };
    if (token) headers["X-Turnstile-Token"] = token;
    return handleGameRewards(new Request(url, { method: "POST", headers, body: JSON.stringify(inhalt) }), env, new URL(url), "r", SHOP);
  };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /challenges\.cloudflare\.com\/turnstile\/v0\/siteverify$/);
    if (init.body.get("response") === "netzfehler") throw new Error("offline");
    return Response.json({ success: init.body.get("response") === "echt" && init.body.get("secret") === "geheim" });
  };
  try {
    for (const [token, code] of [[null, "TURNSTILE_REQUIRED"], ["falsch", "TURNSTILE_FAILED"], ["netzfehler", "TURNSTILE_FAILED"]]) {
      const res = await ruf("/games/start", { game: "warp" }, token);
      assert.equal(res.status, 403);
      assert.equal((await res.json()).error, code);
    }
    assert.equal((await ruf("/games/start", { game: "warp" }, "echt")).status, 201);
    const lauf = laufAnlegen(DB);
    const punktestand = { game: "warp", username: "Probe", runId: lauf.id, runToken: lauf.token, score: 52000, durationMs: 40000,
      detail: { version: GAME_VERSION, mode: "zero-g-runway-v1", looks: 2, schaden: "<script>alert(1)</script>" } };
    assert.equal((await ruf("/games/score", punktestand)).status, 403);
    assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM game_scores").get().n, 0);
    // Der abgelehnte Versuch verbraucht den Lauf nicht.
    const gut = await ruf("/games/score", punktestand, "echt");
    assert.equal(gut.status, 201);
    assert.match((await gut.json()).couponCode, /^D119-10-/);
    assert.deepEqual(JSON.parse(DB.raw.prepare("SELECT detail_json FROM game_scores").get().detail_json), { version: GAME_VERSION, mode: "zero-g-runway-v1", looks: 2 });
  } finally {
    globalThis.fetch = original;
  }
});

test("detailBereinigen: nur bekannte, kleine Felder", () => {
  assert.deepEqual(detailBereinigen({ mode: "a<b>", looks: "3", archive: -5, wrong: 2.6, dodged: "viele", hits: null, finalLook: ["9401", "<img>", 9410, {}], text: "x".repeat(5000) }),
    { version: GAME_VERSION, mode: "ab", looks: 3, archive: 0, wrong: 3, finalLook: ["9401", "img", "9410"] });
  assert.deepEqual(detailBereinigen(null), { version: GAME_VERSION });
  assert.deepEqual(detailBereinigen([1]), { version: GAME_VERSION });
});
