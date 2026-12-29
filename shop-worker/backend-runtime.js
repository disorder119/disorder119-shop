import { MAX_RENTAL_DAYS, MAX_REQUEST_BYTES } from "./commerce-core.js";
import { activePasskeyCount, passkeyRpId, resolveAdminSession } from "./admin-passkeys.js";
import { lokalErlaubt } from "./lokale-entwicklung.js";
import { istSandbox } from "./sandbox.js";

export const BACKEND_HARDENING_VERSION = "backend-runtime-v3";
export const ADMIN_ROLE_READER = "READER";
export const ADMIN_ROLE_OWNER = "OWNER";

const PUBLIC_ORIGINS = Object.freeze([
  "https://disorder119.com",
  "https://www.disorder119.com",
  "https://admin.disorder119.com",
]);

const EXACT_METHODS = Object.freeze({
  "/health": "GET",
  "/rental-quote": "POST",
  "/rental-request": "POST",
  "/rental-bundle": "POST",
  "/create-order": "POST",
  "/capture-order": "POST",
  "/paypal-webhook": "POST",
  "/rental-requests": "GET",
  "/versand/optionen": "GET",
  "/adresse/vorschlag": "GET",
  "/newsletter/subscribe": "POST",
  "/newsletter/confirm": "POST",
  "/newsletter/unsubscribe": "POST",
  "/widerruf": "POST",
});

// Konto-Anmeldung und Newsletter-Anmeldung schreiben nicht nur in die
// Datenbank, sie verschicken auch eine Mail - ohne Bot-Schutz waere das
// Tageskontingent des Shops mit einem Skript leer, und Bestellbestaetigungen
// kaemen nicht mehr an.
const HUMAN_LIVE_WRITES = new Set([
  "/rental-request",
  "/rental-bundle",
  "/create-order",
  "/account/login",
  "/newsletter/subscribe",
  // Verschickt die Eingangsbestaetigung - ohne Bot-Schutz eine Mail-Schleuder.
  "/widerruf",
  // Spiel: Punktestand und 10-%-Codes (game-rewards.js turnstilePruefen).
  "/games/start",
  "/games/score",
]);

const COMMERCE_LIVE_WRITES = new Set([
  "/create-order",
  "/capture-order",
  "/paypal-webhook",
]);

const LIVE_DB_WRITES = new Set([
  "/rental-request",
  "/rental-bundle",
  "/create-order",
  "/capture-order",
  "/paypal-webhook",
  "/account/login",
  "/newsletter/subscribe",
  "/newsletter/confirm",
  "/newsletter/unsubscribe",
  "/widerruf",
  "/games/start",
  "/games/score",
]);

const ADMIN_READ_METHODS = new Set(["GET", "HEAD"]);
const ADMIN_WRITE_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
const REQUEST_BODY_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export class RuntimeGuardError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function isLive(env) {
  return String(env?.PAYPAL_ENVIRONMENT || "sandbox").toLowerCase() === "live";
}

// localhost:8765 nur in der lokalen Entwicklung (LOKALE_ENTWICKLUNG="1").
function allowedOrigin(origin, env = null) {
  return Boolean(origin && (PUBLIC_ORIGINS.includes(origin) || lokalErlaubt(origin, env)));
}

function bearerToken(request) {
  const auth = String(request.headers.get("Authorization") || "");
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

function legacyAdminOptIn(env) {
  return String(env?.ALLOW_LEGACY_ADMIN_TOKEN || "").trim().toLowerCase() === "true";
}

function isLoopbackRequest(request) {
  try {
    const hostname = new URL(request.url).hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

async function digest(value) {
  const bytes = new TextEncoder().encode(String(value || ""));
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export async function timingSafeEqualText(left, right) {
  if (!left || !right) return false;
  const [a, b] = await Promise.all([digest(left), digest(right)]);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function adminRequiredRoleForMethod(method) {
  const normalized = String(method || "").toUpperCase();
  if (normalized === "OPTIONS") return null;
  if (ADMIN_READ_METHODS.has(normalized)) return ADMIN_ROLE_READER;
  if (ADMIN_WRITE_METHODS.has(normalized)) return ADMIN_ROLE_OWNER;
  throw new RuntimeGuardError("METHOD_NOT_ALLOWED", 405);
}

export function adminAuthReadiness(env = {}) {
  const readToken = Boolean(env.ADMIN_READ_TOKEN);
  const writeToken = Boolean(env.ADMIN_WRITE_TOKEN);
  const legacyToken = Boolean(env.ADMIN_TOKEN);
  const splitConfigured = readToken || writeToken;
  const legacyOptIn = legacyToken && !splitConfigured && legacyAdminOptIn(env);
  return {
    readConfigured: readToken,
    writeConfigured: writeToken,
    legacyConfigured: legacyToken,
    splitConfigured,
    legacyOptIn,
    readReady: readToken || writeToken || legacyOptIn,
    writeReady: writeToken || legacyOptIn,
    productionRbacReady: readToken && writeToken,
  };
}

function bearerAlwaysAllowed(env) {
  return String(env?.ADMIN_BEARER_ENABLED || "").trim().toLowerCase() === "true";
}

export async function authorizeAdminRequest(request, env, requiredRole = adminRequiredRoleForMethod(request.method)) {
  if (!requiredRole) return { role: null, mode: "PREFLIGHT", token: "" };
  const supplied = bearerToken(request);
  if (!supplied) {
    // Admin-App: Sitzung aus der Passkey-Anmeldung (Face ID, Windows Hello).
    const session = await resolveAdminSession(request, env);
    if (!session) throw new RuntimeGuardError("UNAUTHORIZED", 401);
    return { role: ADMIN_ROLE_OWNER, mode: "PASSKEY_SESSION", token: "", passkeyId: session.passkeyId, readiness: adminAuthReadiness(env) };
  }
  // Sobald ein Geraet per Passkey freigeschaltet ist, oeffnet ein Token allein
  // nichts mehr - ein abgeschriebener oder geleakter Token bringt dann keinen
  // Zugang. Fuer Skripte laesst ADMIN_BEARER_ENABLED=true ihn bewusst weiter zu.
  if (!bearerAlwaysAllowed(env) && await activePasskeyCount(env) > 0) {
    throw new RuntimeGuardError("PASSKEY_REQUIRED", 401);
  }

  const readiness = adminAuthReadiness(env);
  if (readiness.splitConfigured && !readiness.productionRbacReady) {
    throw new RuntimeGuardError("ADMIN_RBAC_NOT_READY", 503);
  }

  if (readiness.splitConfigured) {
    if (readiness.writeConfigured && await timingSafeEqualText(supplied, env.ADMIN_WRITE_TOKEN)) {
      return { role: ADMIN_ROLE_OWNER, mode: "SPLIT_WRITE", token: supplied, readiness };
    }
    if (requiredRole === ADMIN_ROLE_READER && readiness.readConfigured && await timingSafeEqualText(supplied, env.ADMIN_READ_TOKEN)) {
      return { role: ADMIN_ROLE_READER, mode: "SPLIT_READ", token: supplied, readiness };
    }
    throw new RuntimeGuardError(requiredRole === ADMIN_ROLE_OWNER ? "FORBIDDEN" : "UNAUTHORIZED", requiredRole === ADMIN_ROLE_OWNER ? 403 : 401);
  }

  if (!readiness.legacyConfigured) throw new RuntimeGuardError("ADMIN_NOT_CONFIGURED", 503);
  if (!readiness.legacyOptIn || !isLoopbackRequest(request)) {
    throw new RuntimeGuardError("ADMIN_RBAC_NOT_READY", 503);
  }
  if (!(await timingSafeEqualText(supplied, env.ADMIN_TOKEN))) throw new RuntimeGuardError("UNAUTHORIZED", 401);
  return { role: ADMIN_ROLE_OWNER, mode: "LEGACY_LOCAL", token: supplied, readiness };
}

export function scopeAdminEnv(env, auth) {
  const scoped = Object.create(env || null);
  Object.defineProperties(scoped, {
    ADMIN_TOKEN: { value: auth?.token || "", enumerable: true },
    ADMIN_AUTH_CONTEXT: {
      value: Object.freeze({
        role: auth?.role || null,
        mode: auth?.mode || null,
        readConfigured: Boolean(auth?.readiness?.readConfigured ?? env?.ADMIN_READ_TOKEN),
        writeConfigured: Boolean(auth?.readiness?.writeConfigured ?? env?.ADMIN_WRITE_TOKEN),
        legacyConfigured: Boolean(auth?.readiness?.legacyConfigured ?? env?.ADMIN_TOKEN),
        legacyOptIn: Boolean(auth?.readiness?.legacyOptIn ?? (env?.ADMIN_TOKEN && legacyAdminOptIn(env))),
        productionRbacReady: Boolean(auth?.readiness?.productionRbacReady ?? (env?.ADMIN_READ_TOKEN && env?.ADMIN_WRITE_TOKEN)),
      }),
      enumerable: true,
    },
  });
  return scoped;
}

export async function requireLegacyAdmin(request, env) {
  return authorizeAdminRequest(request, env, ADMIN_ROLE_READER);
}

function hasPaypalCore(env) {
  return Boolean(env?.PAYPAL_CLIENT_ID && env?.PAYPAL_CLIENT_SECRET);
}

export function productionReadiness(env = {}) {
  const live = isLive(env);
  const database = Boolean(env.DB);
  const rateLimiter = Boolean(env.RATE_LIMITER && typeof env.RATE_LIMITER.limit === "function");
  const turnstile = Boolean(env.TURNSTILE_SECRET);
  const paypal = hasPaypalCore(env);
  const webhook = paypal && Boolean(env.PAYPAL_WEBHOOK_ID);
  // Der Testshop schreibt nie in den echten Katalog (sandbox.js) - er braucht keinen GitHub-Schluessel.
  const catalogWrite = Boolean(env.GITHUB_TOKEN) || istSandbox(env);
  const adminRbac = adminAuthReadiness(env);
  return {
    environment: live ? "live" : "sandbox",
    live,
    productionGuardsReady: !live || (database && rateLimiter && turnstile),
    rentalWritesReady: !live || (database && rateLimiter && turnstile),
    checkoutReady: database && paypal && catalogWrite && (!live || (rateLimiter && turnstile)),
    webhookReady: database && webhook && catalogWrite,
    adminRbacReady: adminRbac.productionRbacReady,
    dhlQrConfigured: Boolean(env.DHL_PRIVAT_API_KEY),
    dhlEnvironment: String(env.DHL_PRIVAT_ENVIRONMENT || 'sandbox').toLowerCase() === 'live' ? 'live' : 'sandbox',
    dhlLiveConfigured: Boolean(env.DHL_PRIVAT_API_KEY) && String(env.DHL_PRIVAT_ENVIRONMENT || 'sandbox').toLowerCase() === 'live',
  };
}

function assertMethod(request, pathname) {
  const expected = EXACT_METHODS[pathname];
  if (expected && request.method !== expected && request.method !== "OPTIONS") {
    throw new RuntimeGuardError("METHOD_NOT_ALLOWED", 405);
  }
  if (pathname.startsWith("/rental-request/") && request.method !== "PATCH" && request.method !== "OPTIONS") {
    throw new RuntimeGuardError("METHOD_NOT_ALLOWED", 405);
  }
}

// Nur hier duerfen Anfragen groesser sein: der Katalog-Editor laedt Fotos hoch.
// Die Route verlangt eine Admin-Anmeldung, bevor der Koerper gelesen wird.
// Der PC Manager schickt Fotos (hoechstens drei je Anfrage) und Entwurfstexte
// nur mit der Freigabe "katalog_entwurf" (manager-katalog.js).
const LARGE_BODY_ROUTES = Object.freeze({
  "/admin/katalog/speichern": 8 * 1024 * 1024,
  "/manager/katalog/bilder": 3 * 1024 * 1024,
  "/manager/katalog/entwurf": 256 * 1024,
});

export async function assertRequestBodySize(request, limit = MAX_REQUEST_BYTES, timeoutMs = 10000) {
  if (!REQUEST_BODY_METHODS.has(request.method) || !request.body) return;

  const header = request.headers.get("Content-Length");
  if (header !== null) {
    const declared = Number(header);
    if (!Number.isFinite(declared) || declared < 0) {
      throw new RuntimeGuardError("INVALID_CONTENT_LENGTH", 400);
    }
    if (declared > limit) {
      throw new RuntimeGuardError("REQUEST_TOO_LARGE", 413);
    }
  }

  const probe = request.clone();
  if (!probe.body) return;
  const reader = probe.body.getReader();
  let total = 0;
  const deadline = Date.now() + timeoutMs;
  try {
    while (true) {
      let timer;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new RuntimeGuardError('REQUEST_BODY_TIMEOUT', 408);
      let chunk;
      try {
        chunk = await Promise.race([reader.read(), new Promise((_,reject) => {
          timer = setTimeout(() => reject(new RuntimeGuardError('REQUEST_BODY_TIMEOUT',408)), remaining);
        })]);
      } finally { clearTimeout(timer); }
      const { done, value } = chunk;
      if (done) break;
      total += value?.byteLength || 0;
      if (total > limit) {
        throw new RuntimeGuardError("REQUEST_TOO_LARGE", 413);
      }
    }
  } catch (error) {
    reader.cancel().catch(() => {});
    request.body.cancel().catch(() => {});
    throw error;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
}

function assertLiveControls(env, rawPathname) {
  // Das Konto-Routing schneidet Schraegstriche am Ende ab: "/account/login/"
  // landet in derselben Anmeldung und darf diese Pruefung nicht umgehen.
  const pathname = String(rawPathname || "").replace(/\/+$/, "") || "/";
  if (!isLive(env) || !LIVE_DB_WRITES.has(pathname)) return;
  if (!env.DB) throw new RuntimeGuardError("LIVE_BACKEND_NOT_READY", 503);

  if (pathname !== "/paypal-webhook") {
    if (!env.RATE_LIMITER || typeof env.RATE_LIMITER.limit !== "function") {
      throw new RuntimeGuardError("LIVE_BACKEND_NOT_READY", 503);
    }
  }

  if (HUMAN_LIVE_WRITES.has(pathname) && !env.TURNSTILE_SECRET) {
    throw new RuntimeGuardError("LIVE_BACKEND_NOT_READY", 503);
  }

  if (COMMERCE_LIVE_WRITES.has(pathname)) {
    if (!hasPaypalCore(env) || !env.GITHUB_TOKEN) {
      throw new RuntimeGuardError("LIVE_BACKEND_NOT_READY", 503);
    }
    if (pathname === "/paypal-webhook" && !env.PAYPAL_WEBHOOK_ID) {
      throw new RuntimeGuardError("LIVE_BACKEND_NOT_READY", 503);
    }
  }
}

export async function guardRuntimeRequest(request, env, url = new URL(request.url)) {
  const pathname = url.pathname;
  assertMethod(request, pathname);
  assertLiveControls(env, pathname);
  // Reject abusive public writes before cloning/reading their body. Provider
  // callbacks retain their own verification and limiter, and authenticated
  // Admin work keeps its route-specific controls.
  // Seitenaufrufe vom Storefront-Worker (Dienstbindung storefront.intern)
  // tragen keine CF-Connecting-IP: sie landeten sonst alle im selben Eimer
  // "body-ingress:unknown" (20/min fuer den ganzen Shop). Sie haben ihren
  // eigenen Zaehler je Anschluss in besucher.js.
  const intern = url.hostname === 'storefront.intern' && pathname.startsWith('/intern/');
  if (REQUEST_BODY_METHODS.has(request.method) && !intern && (!pathname.startsWith('/admin/') || pathname.startsWith('/admin/auth/'))
      && pathname !== '/paypal-webhook' && !/^\/packlink\/webhook\/[^/]{1,200}$/.test(pathname)) {
    // /rental-quote zaehlt sein eigener Begrenzer je Anschluss (QUOTE_LIMITER,
    // worker.js): das Mietfenster fragt je Stueck einmal, ein volles Paket
    // (20 Stuecke) leerte sonst schon diesen allgemeinen Eimer (20/min).
    const eigenerBegrenzer = pathname === '/rental-quote' && typeof env.QUOTE_LIMITER?.limit === 'function';
    if (env.RATE_LIMITER?.limit && !eigenerBegrenzer) {
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const result = await env.RATE_LIMITER.limit({key:'body-ingress:'+ip});
      if (!result?.success) throw new RuntimeGuardError('RATE_LIMITED',429);
    }
  }
  const large = LARGE_BODY_ROUTES[pathname.replace(/\/+$/, '')];
  await assertRequestBodySize(request, large || MAX_REQUEST_BYTES, large ? 30000 : 10000);

  // worker-entry.js hat diese Routen schon angemeldet und reicht einen
  // Einmal-Schluessel weiter (ADMIN_AUTH_CONTEXT, scopeAdminEnv). Eine zweite
  // Pruefung haelt ihn fuer einen blossen Token und lehnt ihn ab, sobald ein
  // Passkey eingerichtet ist (PASSKEY_REQUIRED). Ohne Kontext wird geprueft.
  if (env?.ADMIN_AUTH_CONTEXT?.role) return;
  if (pathname === "/rental-requests" && request.method === "GET") {
    await authorizeAdminRequest(request, env, ADMIN_ROLE_READER);
  }
  if (pathname.startsWith("/rental-request/") && request.method === "PATCH") {
    await authorizeAdminRequest(request, env, ADMIN_ROLE_OWNER);
  }

}

function baseSecurityHeaders(requestId) {
  return {
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "X-Request-Id": requestId,
  };
}

export function runtimeErrorResponse(err, requestId, origin = null, env = null) {
  const status = err instanceof RuntimeGuardError ? err.status : 500;
  const code = err instanceof RuntimeGuardError ? err.code : "INTERNAL_RUNTIME_ERROR";
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Vary": "Origin",
    ...baseSecurityHeaders(requestId),
  });
  if (allowedOrigin(origin, env)) headers.set("Access-Control-Allow-Origin", origin);
  return new Response(JSON.stringify({ error: code, requestId }), { status, headers });
}

async function augmentPrivateDiagnostics(response, env) {
  if (!response.ok || !(response.headers.get("Content-Type") || "").includes("application/json")) return response;
  try {
    const data = await response.clone().json();
    return new Response(JSON.stringify({
      ...data,
      backendHardening: {
        version: BACKEND_HARDENING_VERSION,
        maxRequestBytes: MAX_REQUEST_BYTES,
        maxRentalDays: MAX_RENTAL_DAYS,
        ...productionReadiness(env),
      },
    }), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch {
    return response;
  }
}

export async function finalizeRuntimeResponse(response, request, env, requestId, pathname) {
  let out = response;
  // Detailed configuration belongs behind the existing Admin authorization.
  // A public health request must never disclose secret/binding availability.
  if (pathname === "/admin/system") out = await augmentPrivateDiagnostics(out, env);
  const headers = new Headers(out.headers);
  // Die Admin-App schickt ihr Sitzungs-Cookie mit (credentials: "include").
  // Das erlaubt der Browser nur mit dieser Freigabe - und nur fuer genau die
  // Admin-Adressen, die die Antwort ohnehin schon als Origin zulaesst.
  const origin = request.headers.get("Origin");
  if (pathname.startsWith("/admin") && origin && passkeyRpId(origin, env)
      && headers.get("Access-Control-Allow-Origin") === origin) {
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  headers.set("X-Request-Id", requestId);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  if (!headers.has('Content-Security-Policy')) {
    // HTML (z. B. Rechnung aus buchhaltung.js): nur eigene Inline-Stile und
    // Bilder als data:-Adresse, kein Skript, keine fremden Quellen.
    headers.set('Content-Security-Policy', /text\/html/i.test(headers.get('Content-Type') || '')
      ? "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
      : "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  }
  // Kartenkacheln (karte.js) darf der Browser behalten - alles andere nie.
  if (!(pathname.startsWith("/karte/") && out.ok)) headers.set("Cache-Control", "no-store");
  if (new URL(request.url).protocol === "https:") {
    headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  return new Response(out.body, {
    status: out.status,
    statusText: out.statusText,
    headers,
  });
}
