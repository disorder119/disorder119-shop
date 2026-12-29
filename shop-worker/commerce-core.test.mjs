import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  CURRENCY,
  INVENTORY_STATUSES,
  MAX_RENTAL_DAYS,
  MAX_REQUEST_BYTES,
  canTransitionInventory,
  canTransitionOrder,
  canTransitionRental,
  catalogDisplayName,
  catalogItemAvailable,
  isValidIdempotencyKey,
  money,
  parsePriceToCents,
  rentalDailyPriceCents,
  rentalDayCount,
  rentalQuoteFromItem,
} from "./commerce-core.js";
import {
  ADMIN_ROLE_OWNER,
  ADMIN_ROLE_READER,
  BACKEND_HARDENING_VERSION,
  RuntimeGuardError,
  adminAuthReadiness,
  adminRequiredRoleForMethod,
  authorizeAdminRequest,
  finalizeRuntimeResponse,
  guardRuntimeRequest,
  productionReadiness,
  requireLegacyAdmin,
  runtimeErrorResponse,
  scopeAdminEnv,
  timingSafeEqualText,
} from "./backend-runtime.js";
import { markCatalogSold } from "./worker.js";

const here = path.dirname(fileURLToPath(import.meta.url));

test("a sale changes only the two status lines and keeps the file ending", async () => {
  // Der Main-Waechter laesst einen "Verkauft: Artikel"-Commit nur stehen,
  // wenn sich genau diese Zeilen aendern. Ein fehlender Zeilenumbruch am
  // Dateiende waere eine dritte Aenderung - der Verkauf wuerde zurueckgedreht.
  const original = JSON.stringify([
    { id: 1, title: "Mantel", price: 90, status: "Verfügbar", public_status: "AVAILABLE" },
    { id: 2, title: "Hose", price: 50, status: "Verfügbar", public_status: "AVAILABLE" },
  ], null, 2) + "\n";
  const MAIN = "a".repeat(40);
  const TREE = "b".repeat(40);
  const aufrufe = [];
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const methode = init.method || "GET";
    const pfad = new URL(String(url)).pathname.replace("/repos/disorder119/disorder119-shop", "");
    const ziel = pfad + new URL(String(url)).search;
    const koerper = init.body ? JSON.parse(init.body) : null;
    aufrufe.push({ methode, ziel, koerper, accept: init.headers?.Accept });
    if (methode === "GET" && pfad === "/git/ref/heads/main") return Response.json({ object: { sha: MAIN } });
    if (methode === "GET" && pfad === `/git/commits/${MAIN}`) return Response.json({ tree: { sha: TREE } });
    // Verzeichnis fuer den SHA, dann der Roh-Blob - nie die Contents-API der
    // Datei selbst, die ab 1 MiB keinen Inhalt mehr liefert.
    if (methode === "GET" && ziel === `/contents/data?ref=${MAIN}`) {
      return Response.json([{ name: "catalog.json", type: "file", sha: "sha-x" }, { name: "items.json", type: "file", sha: "sha-1" }]);
    }
    if (methode === "GET" && pfad === "/git/blobs/sha-1") return new Response(original, { status: 200 });
    if (methode === "POST" && pfad === "/git/blobs") return Response.json({ sha: "c".repeat(40) });
    if (methode === "POST" && pfad === "/git/trees") return Response.json({ sha: "d".repeat(40) });
    if (methode === "POST" && pfad === "/git/commits") return Response.json({ sha: "e".repeat(40) });
    if (methode === "PATCH" && pfad === "/git/refs/heads/main") return Response.json({ object: { sha: "e".repeat(40) } });
    return new Response("nicht erwartet", { status: 404 });
  };
  try {
    await markCatalogSold({ GITHUB_TOKEN: "test" }, 2);
  } finally {
    globalThis.fetch = echtesFetch;
  }
  const blob = aufrufe.find(a => a.methode === "POST" && a.ziel === "/git/blobs");
  const baum = aufrufe.find(a => a.methode === "POST" && a.ziel === "/git/trees");
  const commit = aufrufe.find(a => a.methode === "POST" && a.ziel === "/git/commits");
  const vorspulen = aufrufe.find(a => a.methode === "PATCH");
  assert.equal(aufrufe.find(a => a.ziel === "/git/blobs/sha-1").accept, "application/vnd.github.raw+json");
  assert.equal(blob.koerper.encoding, "utf-8", "ohne Base64 - sonst sprengt es das Rechenzeit-Limit");
  assert.deepEqual(baum.koerper, { base_tree: TREE, tree: [{ path: "data/items.json", mode: "100644", type: "blob", sha: "c".repeat(40) }] });
  assert.deepEqual(commit.koerper, { message: "Verkauft: Artikel 2", tree: "d".repeat(40), parents: [MAIN] });
  assert.deepEqual(vorspulen.koerper, { sha: "e".repeat(40), force: false });
  const geschrieben = blob.koerper.content;
  assert.ok(geschrieben.endsWith("]\n"), "Zeilenumbruch am Dateiende muss bleiben");
  const alt = original.split("\n");
  const neu = geschrieben.split("\n");
  assert.equal(neu.length, alt.length);
  const geaendert = alt.map((zeile, i) => [zeile, neu[i]]).filter(([a, b]) => a !== b);
  assert.deepEqual(geaendert, [
    ['    "status": "Verfügbar",', '    "status": "Verkauft",'],
    ['    "public_status": "AVAILABLE"', '    "public_status": "SOLD"'],
  ]);
});

test("daily rent is exactly 10% of authoritative sale price rounded to cents", () => {
  assert.equal(rentalDailyPriceCents(parsePriceToCents(125)), 1250);
  assert.equal(rentalDailyPriceCents(parsePriceToCents(250)), 2500);
  assert.equal(rentalDailyPriceCents(parsePriceToCents(490)), 4900);
  assert.equal(money(rentalDailyPriceCents(parsePriceToCents(99.99))), "10.00");
});

test("rental total uses inclusive rental days and integer cents", () => {
  const quote = rentalQuoteFromItem({ id: 1, price: 125, public_status: "AVAILABLE" }, "2026-09-05", "2026-09-07", "2026-09-01");
  assert.equal(quote.currency, CURRENCY);
  assert.equal(quote.days, 3);
  assert.equal(quote.dailyPriceCents, 1250);
  assert.equal(quote.totalPriceCents, 3750);
});

test("price-on-request remains price-on-request", () => {
  const quote = rentalQuoteFromItem({ id: 1, price: null, public_status: "AVAILABLE" }, "2026-09-05", "2026-09-05", "2026-09-01");
  assert.equal(quote.priceOnRequest, true);
  assert.equal(quote.dailyPriceCents, null);
  assert.equal(quote.totalPriceCents, null);
});

test("sold products cannot be newly rented", () => {
  assert.throws(
    () => rentalQuoteFromItem({ id: 1, price: 125, public_status: "SOLD" }, "2026-09-05", "2026-09-06"),
    /ITEM_UNAVAILABLE/
  );
});

test("date parser rejects impossible and reversed dates", () => {
  assert.equal(rentalDayCount("2026-02-30", "2026-03-01"), null);
  assert.equal(rentalDayCount("2026-09-07", "2026-09-05"), null);
  assert.equal(rentalDayCount("2026-09-05", "2026-09-05"), 1);
});

test("rental quote rejects dates before the booking day", () => {
  assert.throws(
    () => rentalQuoteFromItem({ id: 1, price: 125, public_status: "AVAILABLE" }, "2026-09-05", "2026-09-06", "2026-09-06"),
    /RENTAL_DATE_IN_PAST/
  );
}); // RUNTIME_AUDIT_SERVER_NO_PAST_TEST

test("all rental paths enforce the immutable seven-day maximum centrally", () => {
  assert.equal(MAX_RENTAL_DAYS, 7);
  assert.equal(rentalDayCount("2026-09-05", "2026-09-11"), 7);
  assert.equal(rentalDayCount("2026-09-05", "2026-09-12"), null);
  assert.throws(
    () => rentalQuoteFromItem({ id: 1, price: 125, public_status: "AVAILABLE" }, "2026-09-05", "2026-09-12", "2026-09-01"),
    /INVALID_RENTAL_DATES/
  );
});

test("idempotency keys are bounded and explicit", () => {
  assert.equal(isValidIdempotencyKey("order:550e8400-e29b-41d4-a716-446655440000"), true);
  assert.equal(isValidIdempotencyKey("short"), false);
  assert.equal(isValidIdempotencyKey("x".repeat(129)), false);
});

test("inventory state machine blocks arbitrary jumps", () => {
  assert.ok(INVENTORY_STATUSES.includes("PAYMENT_PENDING"));
  assert.equal(canTransitionInventory("AVAILABLE", "RESERVED"), true);
  assert.equal(canTransitionInventory("AVAILABLE", "PAID"), false);
  assert.equal(canTransitionInventory("PAID", "SHIPPED"), false);
  assert.equal(canTransitionInventory("PREPARING", "SHIPPED"), true);
});

test("order state machine blocks skipped fulfilment and payment states", () => {
  assert.equal(canTransitionOrder("PAYMENT_PENDING", "PAID"), true);
  assert.equal(canTransitionOrder("PAYMENT_PENDING", "SHIPPED"), false);
  assert.equal(canTransitionOrder("PAID", "PREPARING"), true);
  assert.equal(canTransitionOrder("PAID", "DELIVERED"), false);
  assert.equal(canTransitionOrder("REFUNDED", "PAID"), false);
});

test("rental state machine blocks arbitrary admin jumps", () => {
  assert.equal(canTransitionRental("RESERVED", "CONFIRMED"), true);
  assert.equal(canTransitionRental("RESERVED", "RETURNED"), false);
  assert.equal(canTransitionRental("CONFIRMED", "ACTIVE"), true);
  assert.equal(canTransitionRental("ACTIVE", "RETURNED"), true);
  assert.equal(canTransitionRental("RETURNED", "ACTIVE"), false);
});

test("worker no longer contains public GitHub JSON rental storage", () => {
  const worker = fs.readFileSync(path.join(here, "worker.js"), "utf8");
  assert.equal(worker.includes("rental-requests.json"), false);
  assert.equal(worker.includes("appendRentalRequest(env"), false);
  assert.equal(worker.includes("loadRentalRequests(env"), false);
});

test("worker binds idempotency to request payload and keeps provider IDs private", () => {
  const worker = fs.readFileSync(path.join(here, "worker.js"), "utf8");
  assert.match(worker, /request_hash/);
  assert.match(worker, /IDEMPOTENCY_KEY_REUSED/);
  assert.match(worker, /requestHash\("create-order", body\)/);
  assert.match(worker, /requestHash\("rental-request", body\)/);
  assert.match(worker, /requestHash\("capture-order", body\)/);
  assert.equal(worker.includes("item.paypal_order_id = providerOrderId"), false);
  assert.match(worker, /delete item\.paypal_order_id/);
  assert.match(worker, /canTransitionRental\(row\.status, status\)/);
  assert.match(worker, /payload_hash/);
});

test("commerce migrations have required tables, overlap lock and state guards", () => {
  const foundation = fs.readFileSync(path.join(here, "migrations", "0002_commerce_foundation.sql"), "utf8");
  for (const table of [
    "customers", "customer_addresses", "inventory", "reservations", "commerce_orders", "order_items",
    "payments", "payment_events", "shipments", "rental_reservations", "rentals", "returns", "refunds", "audit_events",
  ]) {
    assert.match(foundation, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
  }
  assert.match(foundation, /PRIMARY KEY\(inventory_id, rental_date\)/);

  const integrity = fs.readFileSync(path.join(here, "migrations", "0003_state_integrity.sql"), "utf8");
  assert.match(integrity, /trg_inventory_status_transition/);
  assert.match(integrity, /trg_order_status_transition/);
  assert.match(integrity, /trg_rental_status_transition/);
  assert.match(integrity, /trg_rental_price_integrity_insert/);
  assert.match(integrity, /invalid_rental_price/);
});

test("backend hardening migration executes on the complete D1 chain", () => {
  const script = path.join(here, "..", "scripts", "test_backend_hardening_migration.py");
  const output = execFileSync("python3", [script], { encoding: "utf8" });
  assert.match(output, /D1 erzwingt maximal 7 Miettage/);
});

test("legacy admin token is timing-safe, bearer-only and local opt-in only", async () => {
  assert.equal(await timingSafeEqualText("same-secret", "same-secret"), true);
  assert.equal(await timingSafeEqualText("same-secret", "wrong-secret"), false);

  const local = new Request("http://127.0.0.1:8765/rental-requests", {
    headers: { Authorization: "Bearer owner-secret" },
  });
  await assert.doesNotReject(() => requireLegacyAdmin(local, {
    ADMIN_TOKEN: "owner-secret",
    ALLOW_LEGACY_ADMIN_TOKEN: "true",
  }));

  await assert.rejects(
    () => requireLegacyAdmin(local, { ADMIN_TOKEN: "owner-secret" }),
    err => err instanceof RuntimeGuardError && err.code === "ADMIN_RBAC_NOT_READY" && err.status === 503
  );

  const remote = new Request("https://worker.example/rental-requests", {
    headers: { Authorization: "Bearer owner-secret" },
  });
  await assert.rejects(
    () => requireLegacyAdmin(remote, { ADMIN_TOKEN: "owner-secret", ALLOW_LEGACY_ADMIN_TOKEN: "true" }),
    err => err instanceof RuntimeGuardError && err.code === "ADMIN_RBAC_NOT_READY" && err.status === 503
  );

  const wrong = new Request("http://localhost:8765/rental-requests", {
    headers: { Authorization: "Basic owner-secret" },
  });
  await assert.rejects(
    () => requireLegacyAdmin(wrong, { ADMIN_TOKEN: "owner-secret", ALLOW_LEGACY_ADMIN_TOKEN: "true" }),
    err => err instanceof RuntimeGuardError && err.code === "UNAUTHORIZED" && err.status === 401
  );
});

test("admin RBAC maps safe methods to reader and mutations to owner", () => {
  assert.equal(adminRequiredRoleForMethod("GET"), ADMIN_ROLE_READER);
  assert.equal(adminRequiredRoleForMethod("HEAD"), ADMIN_ROLE_READER);
  assert.equal(adminRequiredRoleForMethod("POST"), ADMIN_ROLE_OWNER);
  assert.equal(adminRequiredRoleForMethod("PATCH"), ADMIN_ROLE_OWNER);
  assert.equal(adminRequiredRoleForMethod("DELETE"), ADMIN_ROLE_OWNER);
  assert.equal(adminRequiredRoleForMethod("OPTIONS"), null);
  assert.throws(
    () => adminRequiredRoleForMethod("TRACE"),
    err => err instanceof RuntimeGuardError && err.code === "METHOD_NOT_ALLOWED" && err.status === 405
  );
});

test("split admin tokens enforce read/write least privilege independent of PayPal mode", async () => {
  const env = {
    PAYPAL_ENVIRONMENT: "sandbox",
    ADMIN_READ_TOKEN: "reader-secret",
    ADMIN_WRITE_TOKEN: "writer-secret",
    DB: { marker: true },
  };
  const readiness = adminAuthReadiness(env);
  assert.equal(readiness.productionRbacReady, true);
  assert.equal(readiness.readReady, true);
  assert.equal(readiness.writeReady, true);

  const readerGet = new Request("https://worker.example/admin/system", {
    headers: { Authorization: "Bearer reader-secret" },
  });
  const readerAuth = await authorizeAdminRequest(readerGet, env, ADMIN_ROLE_READER);
  assert.equal(readerAuth.role, ADMIN_ROLE_READER);
  assert.equal(readerAuth.mode, "SPLIT_READ");

  const writerGet = new Request("https://worker.example/admin/system", {
    headers: { Authorization: "Bearer writer-secret" },
  });
  const writerAuth = await authorizeAdminRequest(writerGet, env, ADMIN_ROLE_READER);
  assert.equal(writerAuth.role, ADMIN_ROLE_OWNER);
  assert.equal(writerAuth.mode, "SPLIT_WRITE");

  const readerWrite = new Request("https://worker.example/admin/tasks/1", {
    method: "PATCH",
    headers: { Authorization: "Bearer reader-secret" },
  });
  await assert.rejects(
    () => authorizeAdminRequest(readerWrite, env, ADMIN_ROLE_OWNER),
    err => err instanceof RuntimeGuardError && err.code === "FORBIDDEN" && err.status === 403
  );

  const writerWrite = new Request("https://worker.example/admin/tasks/1", {
    method: "PATCH",
    headers: { Authorization: "Bearer writer-secret" },
  });
  const writeAuth = await authorizeAdminRequest(writerWrite, env, ADMIN_ROLE_OWNER);
  assert.equal(writeAuth.role, ADMIN_ROLE_OWNER);

  const scoped = scopeAdminEnv(env, readerAuth);
  assert.equal(scoped.ADMIN_TOKEN, "reader-secret");
  assert.equal(scoped.ADMIN_AUTH_CONTEXT.role, ADMIN_ROLE_READER);
  assert.equal(scoped.ADMIN_AUTH_CONTEXT.readConfigured, true);
  assert.equal(scoped.ADMIN_AUTH_CONTEXT.writeConfigured, true);
  assert.equal(scoped.ADMIN_AUTH_CONTEXT.productionRbacReady, true);
  assert.equal(scoped.DB, env.DB);
});

test("remote admin access fails closed on legacy or partial RBAC regardless of PayPal mode", async () => {
  const legacyRead = new Request("https://worker.example/admin/system", {
    headers: { Authorization: "Bearer legacy-secret" },
  });
  for (const paypalMode of ["sandbox", "live"]) {
    await assert.rejects(
      () => authorizeAdminRequest(legacyRead, {
        PAYPAL_ENVIRONMENT: paypalMode,
        ADMIN_TOKEN: "legacy-secret",
        ALLOW_LEGACY_ADMIN_TOKEN: "true",
      }, ADMIN_ROLE_READER),
      err => err instanceof RuntimeGuardError && err.code === "ADMIN_RBAC_NOT_READY" && err.status === 503
    );
  }

  const partialRead = new Request("https://worker.example/admin/system", {
    headers: { Authorization: "Bearer reader-secret" },
  });
  await assert.rejects(
    () => authorizeAdminRequest(partialRead, {
      PAYPAL_ENVIRONMENT: "sandbox",
      ADMIN_READ_TOKEN: "reader-secret",
    }, ADMIN_ROLE_READER),
    err => err instanceof RuntimeGuardError && err.code === "ADMIN_RBAC_NOT_READY" && err.status === 503
  );

  const partialWrite = new Request("https://worker.example/admin/tasks/1", {
    method: "PATCH",
    headers: { Authorization: "Bearer writer-secret" },
  });
  await assert.rejects(
    () => authorizeAdminRequest(partialWrite, {
      PAYPAL_ENVIRONMENT: "sandbox",
      ADMIN_WRITE_TOKEN: "writer-secret",
    }, ADMIN_ROLE_OWNER),
    err => err instanceof RuntimeGuardError && err.code === "ADMIN_RBAC_NOT_READY" && err.status === 503
  );
});

test("legacy rental admin endpoints inherit the split RBAC boundary", async () => {
  const env = {
    PAYPAL_ENVIRONMENT: "sandbox",
    ADMIN_READ_TOKEN: "reader-secret",
    ADMIN_WRITE_TOKEN: "writer-secret",
  };
  const read = new Request("https://worker.example/rental-requests", {
    headers: { Authorization: "Bearer reader-secret" },
  });
  await assert.doesNotReject(() => guardRuntimeRequest(read, env));

  const deniedPatch = new Request("https://worker.example/rental-request/123", {
    method: "PATCH",
    headers: { Authorization: "Bearer reader-secret", "Content-Type": "application/json" },
    body: "{}",
  });
  await assert.rejects(
    () => guardRuntimeRequest(deniedPatch, env),
    err => err instanceof RuntimeGuardError && err.code === "FORBIDDEN" && err.status === 403
  );

  const allowedPatch = new Request("https://worker.example/rental-request/123", {
    method: "PATCH",
    headers: { Authorization: "Bearer writer-secret", "Content-Type": "application/json" },
    body: "{}",
  });
  await assert.doesNotReject(() => guardRuntimeRequest(allowedPatch, env));
});

test("live human writes fail closed without abuse controls", async () => {
  const request = new Request("https://worker.example/rental-request", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  await assert.rejects(
    () => guardRuntimeRequest(request, { PAYPAL_ENVIRONMENT: "live", DB: {} }),
    err => err instanceof RuntimeGuardError && err.code === "LIVE_BACKEND_NOT_READY" && err.status === 503
  );
  await assert.doesNotReject(() => guardRuntimeRequest(request, {
    PAYPAL_ENVIRONMENT: "live",
    DB: {},
    RATE_LIMITER: { limit() { return { success: true }; } },
    TURNSTILE_SECRET: "configured",
  }));
});

test("live game start and score fail closed without bot protection", async () => {
  for (const pfad of ["/games/start", "/games/score"]) {
    const ruf = extra => guardRuntimeRequest(new Request(`https://worker.example${pfad}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
      { PAYPAL_ENVIRONMENT: "live", DB: {}, RATE_LIMITER: { limit() { return { success: true }; } }, TURNSTILE_SECRET: "configured", ...extra });
    await assert.doesNotReject(() => ruf({}));
    await assert.rejects(() => ruf({ TURNSTILE_SECRET: "" }), err => err.code === "LIVE_BACKEND_NOT_READY");
    await assert.rejects(() => ruf({ RATE_LIMITER: null }), err => err.code === "LIVE_BACKEND_NOT_READY");
  }
});

test("live account login fails closed without bot protection, also with a trailing slash", async () => {
  // Jede Anmeldung verschickt eine Mail aus dem Tageskontingent des Shops.
  // Ohne Turnstile und Ratenbegrenzer liesse sich das Kontingent leeren.
  for (const pfad of ["/account/login", "/account/login/"]) {
    const request = () => new Request(`https://worker.example${pfad}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    await assert.rejects(
      () => guardRuntimeRequest(request(), { PAYPAL_ENVIRONMENT: "live", DB: {}, RATE_LIMITER: { limit() { return { success: true }; } } }),
      err => err instanceof RuntimeGuardError && err.code === "LIVE_BACKEND_NOT_READY",
      `${pfad} ohne Turnstile-Secret muss gesperrt sein`,
    );
    await assert.rejects(
      () => guardRuntimeRequest(request(), { PAYPAL_ENVIRONMENT: "live", DB: {}, TURNSTILE_SECRET: "configured" }),
      err => err instanceof RuntimeGuardError && err.code === "LIVE_BACKEND_NOT_READY",
      `${pfad} ohne Ratenbegrenzer muss gesperrt sein`,
    );
    await assert.doesNotReject(() => guardRuntimeRequest(request(), {
      PAYPAL_ENVIRONMENT: "live",
      DB: {},
      RATE_LIMITER: { limit() { return { success: true }; } },
      TURNSTILE_SECRET: "configured",
    }));
  }
});

test("live checkout refuses partial provider or catalog configuration", async () => {
  const request = new Request("https://worker.example/create-order", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const base = {
    PAYPAL_ENVIRONMENT: "live",
    DB: {},
    RATE_LIMITER: { limit() { return { success: true }; } },
    TURNSTILE_SECRET: "configured",
  };
  await assert.rejects(() => guardRuntimeRequest(request, base), /LIVE_BACKEND_NOT_READY/);
  await assert.doesNotReject(() => guardRuntimeRequest(request, {
    ...base,
    PAYPAL_CLIENT_ID: "configured",
    PAYPAL_CLIENT_SECRET: "configured",
    GITHUB_TOKEN: "configured",
  }));
});

test("runtime guard enforces route methods and actual request size", async () => {
  const wrongMethod = new Request("https://worker.example/create-order", { method: "GET" });
  await assert.rejects(
    () => guardRuntimeRequest(wrongMethod, {}),
    err => err instanceof RuntimeGuardError && err.code === "METHOD_NOT_ALLOWED" && err.status === 405
  );

  const oversizedDeclared = new Request("https://worker.example/rental-request", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": String(MAX_REQUEST_BYTES + 1) },
    body: "{}",
  });
  await assert.rejects(
    () => guardRuntimeRequest(oversizedDeclared, {}),
    err => err instanceof RuntimeGuardError && err.code === "REQUEST_TOO_LARGE" && err.status === 413
  );

  const oversizedStream = new Request("https://worker.example/rental-request", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: "x".repeat(MAX_REQUEST_BYTES + 1),
  });
  assert.equal(oversizedStream.headers.has("Content-Length"), false);
  await assert.rejects(
    () => guardRuntimeRequest(oversizedStream, {}),
    err => err instanceof RuntimeGuardError && err.code === "REQUEST_TOO_LARGE" && err.status === 413
  );

  const boundedStream = new Request("https://worker.example/rental-request", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: "x".repeat(MAX_REQUEST_BYTES),
  });
  await assert.doesNotReject(() => guardRuntimeRequest(boundedStream, {}));
});

test("public readiness exposes booleans, not secrets", () => {
  const notReady = productionReadiness({ PAYPAL_ENVIRONMENT: "live" });
  assert.equal(notReady.productionGuardsReady, false);
  assert.equal(notReady.checkoutReady, false);
  assert.equal(notReady.adminRbacReady, false);

  const sandboxWithoutSplit = productionReadiness({
    PAYPAL_ENVIRONMENT: "sandbox",
    ADMIN_TOKEN: "legacy-secret",
    ALLOW_LEGACY_ADMIN_TOKEN: "true",
  });
  assert.equal(sandboxWithoutSplit.adminRbacReady, false);

  const ready = productionReadiness({
    PAYPAL_ENVIRONMENT: "live",
    DB: {},
    RATE_LIMITER: { limit() { return { success: true }; } },
    TURNSTILE_SECRET: "turnstile-secret",
    PAYPAL_CLIENT_ID: "paypal-id",
    PAYPAL_CLIENT_SECRET: "paypal-secret",
    PAYPAL_WEBHOOK_ID: "webhook-id",
    GITHUB_TOKEN: "github-secret",
    ADMIN_READ_TOKEN: "reader-secret",
    ADMIN_WRITE_TOKEN: "writer-secret",
  });
  assert.equal(ready.productionGuardsReady, true);
  assert.equal(ready.checkoutReady, true);
  assert.equal(ready.webhookReady, true);
  assert.equal(ready.adminRbacReady, true);
  assert.equal(JSON.stringify(ready).includes("paypal-secret"), false);
  assert.equal(JSON.stringify(ready).includes("github-secret"), false);
  assert.equal(JSON.stringify(ready).includes("reader-secret"), false);
  assert.equal(JSON.stringify(ready).includes("writer-secret"), false);
});

test("runtime responses carry request correlation and protected diagnostic metadata", async () => {
  const req = new Request("https://worker.example/health");
  const source = new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
  const out = await finalizeRuntimeResponse(source, req, {}, "req-test-1", "/admin/system");
  assert.equal(out.headers.get("X-Request-Id"), "req-test-1");
  assert.match(out.headers.get("Strict-Transport-Security") || "", /max-age=31536000/);
  const data = await out.json();
  assert.equal(data.backendHardening.version, BACKEND_HARDENING_VERSION);
  assert.equal(data.backendHardening.maxRentalDays, 7);
  assert.equal(data.backendHardening.maxRequestBytes, MAX_REQUEST_BYTES);
});

test("runtime errors never expose configuration values", async () => {
  const response = runtimeErrorResponse(new RuntimeGuardError("LIVE_BACKEND_NOT_READY", 503), "req-safe", "https://disorder119.com");
  const body = await response.json();
  assert.deepEqual(body, { error: "LIVE_BACKEND_NOT_READY", requestId: "req-safe" });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://disorder119.com");
});

test("worker entrypoint cannot bypass runtime or admin RBAC guards", () => {
  const entry = fs.readFileSync(path.join(here, "worker-entry.js"), "utf8");
  assert.match(entry, /authorizeRouteEnv\(request, env, url, reqId\)/);
  assert.match(entry, /authorizeAdminRequest\(request, env, requiredRole\)/);
  assert.match(entry, /scopeAdminEnv\(env, auth\)/);
  assert.match(entry, /guardRuntimeRequest\(request, runtimeEnv, url\)/);
  assert.match(entry, /finalizeRuntimeResponse/);
  assert.match(entry, /runtimeErrorResponse/);
});

test("only AVAILABLE pieces can be bought or rented - drafts and unknown states are refused", () => {
  // Positivliste: DRAFT (nie freigegeben, etwa die Doppelung 9427), SOLD und
  // jeder andere oder fehlende Status gelten als nicht verfuegbar.
  for (const public_status of ["DRAFT", "SOLD", "RESERVED", "available", "", undefined]) {
    const item = { id: 9427, price: 75, public_status };
    assert.equal(catalogItemAvailable(item), false, String(public_status));
    assert.throws(() => rentalQuoteFromItem(item, "2026-09-05", "2026-09-06", "2026-09-01"), /ITEM_UNAVAILABLE/);
  }
  assert.equal(catalogItemAvailable(null), false);
  assert.equal(catalogItemAvailable({ id: 9431, price: 90, public_status: "AVAILABLE" }), true);
});

test("order names carry the brand once - same rule as display_name in build_site.py", () => {
  // Seit dem Titelschema "Marke Produktart Damen Farbe" beginnt der Titel mit
  // der Marke; Rechnung, PayPal und Mails duerfen sie nicht verdoppeln.
  assert.equal(catalogDisplayName({ brand: "Jean Paul Gaultier", title: "Jean Paul Gaultier Rock Damen Schwarz" }), "Jean Paul Gaultier Rock Damen Schwarz");
  assert.equal(catalogDisplayName({ brand: "Balmain", title: "Pierre Balmain Sweatshirt Herren Grau" }), "Pierre Balmain Sweatshirt Herren Grau");
  assert.equal(catalogDisplayName({ brand: "Luna Rossa", title: "Prada Luna Rossa Sweatjacke Herren Schwarz" }), "Prada Luna Rossa Sweatjacke Herren Schwarz");
  assert.equal(catalogDisplayName({ brand: "A.F. Vandevorst", title: "a.f. vandevorst Top Damen Grau" }), "a.f. vandevorst Top Damen Grau");
  assert.equal(catalogDisplayName({ brand: "Prada", title: "Reversible Jacket" }), "Prada Reversible Jacket");
  assert.equal(catalogDisplayName({ brand: "Prada", title: "Pradamus Jacke" }), "Prada Pradamus Jacke", "nur ganze Woerter zaehlen");
  assert.equal(catalogDisplayName({ brand: "", title: " Jacke " }), "Jacke");
  assert.equal(catalogDisplayName({ brand: "Prada" }), "Prada");

  // Jeder echte Titel aus data/items.json ergibt genau den Namen, den
  // display_name() in build_site.py fuer die Shopseite baut.
  const itemsPath = path.join(here, "..", "data", "items.json");
  const items = JSON.parse(fs.readFileSync(itemsPath, "utf8"));
  const python = [
    "import ast, json, re, sys",
    "src = open(sys.argv[1], encoding='utf-8').read()",
    "fn = next(n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef) and n.name == 'display_name')",
    "ns = {'re': re}",
    "exec(compile(ast.Module(body=[fn], type_ignores=[]), 'build_site.py', 'exec'), ns)",
    "items = json.load(open(sys.argv[2], encoding='utf-8'))",
    "print(json.dumps([ns['display_name'](it) for it in items]))",
  ].join("\n");
  const erwartet = JSON.parse(execFileSync("python3", ["-c", python, path.join(here, "..", "build_site.py"), itemsPath], { encoding: "utf8" }));
  assert.ok(items.length > 100);
  assert.deepEqual(items.map(catalogDisplayName), erwartet);
  const doppelt = items.filter(it => it.brand && catalogDisplayName(it).toLowerCase().startsWith(`${it.brand} ${it.brand}`.toLowerCase()));
  assert.deepEqual(doppelt.map(it => it.id), []);
});
