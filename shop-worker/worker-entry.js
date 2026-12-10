import { handleAdminPrivacy } from "./admin-privacy.js";
import { handleEbayGateway, isEbayRoute } from "./ebay-gateway.js";
import shopWorker, { reconcilePurchasePayments } from "./worker.js";
import {
  handleAdminRequest,
  enrichRentalReservation,
  snapshotPaypalOrder,
  erstattungAusPaypal,
  paypalErstattungenAbgleichen,
  ruecklaufPflegen,
  widerrufAusKonto,
  widerrufVonWebsite,
  zahlungenPflegen,
} from "./admin-api.js";
import { isWiderrufRoute } from "./widerruf.js";
import { handleAdminInsights } from "./admin-insights.js";
import { handleAdminCommerceMetrics } from "./admin-commerce-metrics.js";
import { handleAdminRentalGroups } from "./admin-rental-groups.js";
import { handleAdminCases } from "./admin-cases.js";
import { handleAdminSystem } from "./admin-system.js";
import { handleAdminAlerts } from "./admin-alerts.js";
import { handleAdminNotifications } from "./admin-notifications.js";
import { syncOperationsAlerts } from "./operations-monitor.js";
import { handleRentalBundle } from "./rental-bundle.js";
import { notifyPaidOrder, notifyPaidOrderByProviderOrder } from "./notifications.js";
import { ensureTelegramPickupWebhook, handleTelegramPickupWebhook, handleTelegramPickupPreview, isTelegramPickupPreview, isTelegramPickupWebhook } from "./telegram-pickup.js";
import { sendQueuedPickupSamples } from "./telegram-pickup-samples.js";
import { sendQueuedStatusTests } from "./telegram-pickup.js";
import { sendInvoiceAfterCaptureByProviderOrder, sendOrderConfirmation, sendOrderConfirmationByProviderOrder } from "./customer-mail.js";
import { handleAccountRequest, isAccountRoute, sendRequestedAccountLink, sendRequestedAccountLinkByProviderOrder } from "./customer-account.js";
import { handleBuchhaltung, istBuchhaltungsRoute } from "./buchhaltung.js";
import { dhlAutoMarken, handleVersand, istVersandRoute } from "./dhl.js";
import { dhlMarkenAbgleichen, handleDhlQr, isDhlQrRoute, katalogAbgleich } from "./dhl-qr.js";
import { sendungenVerfolgen } from "./dhl-tracking.js";
import { sendungsVerdrahtung } from "./sendungs-freigabe.js";
import { handleRuecksendungAdmin, handleRuecksendungOeffentlich, isRuecksendungAdmin, isRuecksendungOeffentlich, ruecksendungenAbgleichen } from "./ruecksendung.js";
import { handlePacklink, handlePacklinkWebhook, isPacklinkRoute, isPacklinkWebhookRoute } from "./packlink.js";
import { handleVersandOptionen, isVersandOptionenRoute } from "./versand.js";
import { handleAbholorte, isAbholorteRoute } from "./abholorte.js";
import { abholorteOsmPflegen, handleAbholorteOsmAdmin, isAbholorteOsmAdminRoute, istAbholorteOsmCron } from "./abholorte-osm.js";
import { handleKarte, isKarteRoute } from "./karte.js";
import { handleAdresse, isAdresseRoute } from "./adresse.js";
import { handleKatalog, isKatalogRoute } from "./admin-katalog.js";
import { handleSiteLock, isSiteLockRoute } from "./site-lock.js";
import { handleIncomingEmail, handlePostfach, isPostfachRoute, postfachMeldungNachholen } from "./postfach.js";
import { handleLager, isLagerRoute } from "./lager.js";
import { postausgangNachholen } from "./postausgang-nachholen.js";
import { zahlungsMeldungenNachholen } from "./zahlung.js";
import { SEITENAUFRUF_PFAD, besucherAufraeumen, entsperrtMelden, handleBesucher, istBesucherRoute } from "./besucher.js";
import { sitzungenMelden } from "./besucher-zusammenfassung.js";
import { wochenberichtSenden } from "./wochenbericht.js";
import { tagesberichtSenden } from "./sicherheit-tagesbericht.js";
import { geoGesperrt, geoSperrAntwort } from "./geo-sperre.js";
import {
  handleWaechterAdmin,
  istWaechterAdmin,
  istWaechterIntern,
  waechterIntern,
  waechterFehlversuch,
  waechterNachher,
  waechterPflegen,
  waechterVorab,
} from "./waechter.js";
// Durable Object fuer die puenktliche Besuchs-Zusammenfassung (wrangler.toml).
export { BesucherWecker } from "./besucher-wecker.js";
import { istSandbox, testshopFetch } from "./sandbox.js";
import { httpsErzwingen, mitHsts } from "./https-pflicht.js";
import { kontingentAufraeumen } from "./kontingent.js";
import { datenPflegen } from "./datenpflege.js";
import { lokalErlaubt } from "./lokale-entwicklung.js";
import { halteAufraeumen } from "./offene-halte.js";
import { applePayDomainSicherstellen } from "./paypal-einrichtung.js";
import { handleNewsletter, isNewsletterRoute } from "./newsletter.js";
import { handleGameRewards, isGameRewardsRoute } from "./game-rewards.js";
import { handleAdminAuth, isAdminAuthRoute } from "./admin-passkeys.js";
import { handleManagerConnection, isManagerRoute } from "./manager-connection.js";
import {
  CouponCheckoutError,
  applyCouponToCreatedOrder,
  assertCouponUsable,
  couponCodeFromCreateRequest,
  idempotencyKeyFromCreateRequest,
  redeemCouponAfterPayment,
} from "./coupon-checkout.js";
import {
  ADMIN_ROLE_OWNER,
  ADMIN_ROLE_READER,
  RuntimeGuardError,
  adminRequiredRoleForMethod,
  authorizeAdminRequest,
  finalizeRuntimeResponse,
  guardRuntimeRequest,
  runtimeErrorResponse,
  scopeAdminEnv,
} from "./backend-runtime.js";

// localhost:8765 nur in der lokalen Entwicklung (LOKALE_ENTWICKLUNG="1",
// lokale-entwicklung.js) - im Livebetrieb nie.
const ADMIN_REQUEST_ORIGINS = new Set([
  "https://admin.disorder119.com",
]);

function requestId(request) {
  const existing = request.headers.get("cf-ray");
  return existing ? `cf-${existing}` : crypto.randomUUID();
}

function logBackgroundFailure(event, reqId, err) {
  // detail der eigenen Fehlerklassen (Status, Debug-ID, Grund des Anbieters) -
  // nie Zugangsdaten, nie Kundendaten.
  let detail;
  try { detail = err?.detail ? JSON.stringify(err.detail).slice(0, 300) : undefined; } catch { detail = undefined; }
  console.error(JSON.stringify({
    level: "error",
    event,
    requestId: reqId,
    message: String(err?.message || err || "unknown").slice(0, 180),
    detail,
  }));
}

function logAdminSecurity(level, event, reqId, request, url, details = {}) {
  const payload = {
    level,
    event,
    requestId: reqId,
    method: request.method,
    path: url.pathname,
    ...details,
  };
  if (level === "error") console.error(JSON.stringify(payload));
  else if (level === "warn") console.warn(JSON.stringify(payload));
  else console.log(JSON.stringify(payload));
}

function isAdminRoute(url) {
  return url.pathname === "/admin" || url.pathname.startsWith("/admin/");
}

function isLegacyAdminRoute(pathname) {
  return pathname === "/rental-requests" || pathname.startsWith("/rental-request/");
}

function assertAdminOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return;
  if (!ADMIN_REQUEST_ORIGINS.has(origin) && !lokalErlaubt(origin, env)) {
    throw new RuntimeGuardError("ADMIN_ORIGIN_FORBIDDEN", 403);
  }
}

async function authorizeRouteEnv(request, env, url, reqId) {
  const adminRoute = isAdminRoute(url);
  const legacyAdminRoute = isLegacyAdminRoute(url.pathname);
  if (!adminRoute && !legacyAdminRoute) return { env, request };

  assertAdminOrigin(request, env);
  if (request.method === "OPTIONS" && adminRoute) return { env, request };

  let requiredRole;
  if (legacyAdminRoute) {
    requiredRole = request.method === "GET" ? ADMIN_ROLE_READER : ADMIN_ROLE_OWNER;
  } else {
    requiredRole = adminRequiredRoleForMethod(request.method);
  }

  try {
    const auth = await authorizeAdminRequest(request, env, requiredRole);
    if (requiredRole === ADMIN_ROLE_OWNER) {
      logAdminSecurity("info", "admin_write_authorized", reqId, request, url, {
        role: auth.role,
        authMode: auth.mode,
      });
    }
    let routedRequest = request;
    if (auth.mode === "PASSKEY_SESSION") {
      // Jedes Admin-Modul prueft selbst noch einen Bearer-Token. Eine per
      // Passkey angemeldete Anfrage bekommt dafuer einen Einmal-Schluessel,
      // der nur fuer genau diese Anfrage gilt und den Worker nie verlaesst.
      auth.token = `${crypto.randomUUID()}${crypto.randomUUID()}`;
      const headers = new Headers(request.headers);
      headers.set("Authorization", `Bearer ${auth.token}`);
      routedRequest = new Request(request, { headers });
    }
    return { env: scopeAdminEnv(env, auth), request: routedRequest };
  } catch (err) {
    logAdminSecurity("warn", "admin_access_denied", reqId, request, url, {
      requiredRole,
      code: err instanceof RuntimeGuardError ? err.code : "AUTH_ERROR",
    });
    throw err;
  }
}

async function runBackground(ctx, task, event, reqId) {
  const guarded = Promise.resolve(task).catch(err => logBackgroundFailure(event, reqId, err));
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(guarded);
    return;
  }
  await guarded;
}

// Alles nach einer gesicherten Zahlung (reserviert oder eingezogen): Adresse
// von PayPal, Bestellbestaetigung, Gutschein, Telegram, Konto-Link. Jeder
// Schritt ist fuer sich gegen Doppelungen gesichert - ein zweiter Lauf holt
// nur nach, was fehlt.
//
// Reihenfolge ist wichtig: die Bestellbestaetigung braucht die Kundenadresse,
// die erst der PayPal-Abzug in die Datenbank schreibt. Scheitert der Abzug,
// wird das protokolliert und die Mail meldet sauber NO_CUSTOMER_EMAIL, statt
// die Kette zu kippen.
async function bestellungNachbereiten(env, ctx, orderId, providerOrderId, reqId) {
  await runBackground(
    ctx,
    (providerOrderId ? snapshotPaypalOrder(env, String(providerOrderId), reqId) : Promise.resolve(false))
      .catch(err => logBackgroundFailure("checkout_snapshot_failed", reqId, err))
      .then(() => sendOrderConfirmation(env, String(orderId), reqId)),
    "order_confirmation_failed",
    reqId,
  );
  await runBackground(ctx, redeemCouponAfterPayment(env, String(orderId), reqId), "coupon_redeem_failed", reqId);
  await runBackground(ctx, notifyPaidOrder(env, String(orderId), reqId), "sale_notification_failed", reqId);
  // Geschaeftskundenvertrag mit Automatik (DHL_AUTO_MARKE): Marke sofort nach dem Kauf.
  await runBackground(ctx, dhlAutoMarken(env, reqId), "dhl_auto_label_failed", reqId);
  await runBackground(ctx, sendRequestedAccountLink(env, String(orderId), reqId), "account_link_failed", reqId);
}

// Bestellungen, deren Abschluss nicht ueber die Kasse lief (Abbruch nach der
// PayPal-Freigabe, Abgleich, Mail-Aussetzer): Bestaetigung & Co. nachholen.
// Nur die letzten drei Tage und erst zwei Minuten nach der Zahlung, damit der
// Lauf der Kasse selbst Vorrang hat.
async function offeneBestellungenNachbereiten(env, reqId, now) {
  if (!env?.DB) return;
  const rows = (await env.DB.prepare(`SELECT o.id AS order_id,
      (SELECT p.provider_order_id FROM payments p WHERE p.order_id=o.id AND p.provider='PAYPAL'
        AND p.status IN ('AUTHORIZED','COMPLETED') ORDER BY p.created_at DESC LIMIT 1) AS provider_order_id
    FROM commerce_orders o
    WHERE o.status IN ('PAID','PREPARING','SHIPPED','DELIVERED') AND o.created_at>=?
      AND EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.provider='PAYPAL'
        AND p.status IN ('AUTHORIZED','COMPLETED') AND COALESCE(p.authorized_at,p.updated_at,p.created_at)<=?)
      AND NOT EXISTS (SELECT 1 FROM audit_events a WHERE a.id='notify:email:confirmation:' || o.id)
    ORDER BY o.created_at LIMIT 5`)
    .bind(new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(), new Date(now.getTime() - 2 * 60 * 1000).toISOString())
    .all()).results || [];
  for (const row of rows) {
    await bestellungNachbereiten(env, null, row.order_id, row.provider_order_id, reqId);
  }
}

function replaceJsonResponse(response, payload) {
  const headers = new Headers(response.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.delete("Content-Length");
  return new Response(JSON.stringify(payload), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function couponRuntimeError(error) {
  if (error instanceof RuntimeGuardError) return error;
  if (error instanceof CouponCheckoutError || error?.code) {
    return new RuntimeGuardError(String(error.code || "COUPON_APPLY_FAILED"), Number(error.status) || 409);
  }
  return new RuntimeGuardError("COUPON_APPLY_FAILED", 502);
}

// Anfragen, die der Testshop schon uebersetzt hat (sandbox.js).
const TESTSHOP_INNEN = new WeakSet();

const worker = {
  async fetch(request, env, ctx) {
    const aussen = !TESTSHOP_INNEN.has(request);
    // Unverschluesselt (http://, Cloudflare leitet nicht selbst um): vor
    // Anmeldung und Routing auf HTTPS umleiten bzw. ablehnen (https-pflicht.js).
    if (aussen) {
      const nurHttps = httpsErzwingen(request);
      if (nurHttps) return nurHttps;
      // Geo-Sperre (geo-sperre.js) wie auf disorder119.com. PayPal-, Packlink-
      // und eBay-Meldungen kommen aus nie gesperrten Laendern (US) bzw. ohne
      // Laenderangabe ueber die interne Dienstbindung.
      if (geoGesperrt(request, env)) return geoSperrAntwort(request);
    }
    // Testshop (api-test.disorder119.com): Herkunft rein und raus uebersetzen.
    // HSTS auch fuer Antworten, die nicht ueber finish laufen (/sandbox/verkauft).
    if (istSandbox(env) && aussen) {
      return mitHsts(await testshopFetch(request, env, anfrage => {
        TESTSHOP_INNEN.add(anfrage);
        return worker.fetch(anfrage, env, ctx);
      }), request);
    }
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const reqId = requestId(request);
    const begonnen = Date.now();
    const finish = async response => {
      // Waechter: 404 der API zaehlen (Scanner raten Adressen).
      waechterNachher(request, env, ctx, url, response?.status);
      const out = await finalizeRuntimeResponse(response, request, env, reqId, url.pathname);
      // Admin-App: Bearbeitungszeit im Worker (Datenbank, GitHub, PayPal) fuer
      // die Messung im Browser (DevTools > Timing) - nur fuer die eigene App.
      if (url.pathname.startsWith("/admin/")) {
        try {
          out.headers.set("Server-Timing", `app;dur=${Date.now() - begonnen}`);
          const erlaubt = out.headers.get("Access-Control-Allow-Origin");
          if (erlaubt && erlaubt === origin) out.headers.set("Timing-Allow-Origin", erlaubt);
        } catch {
          // unveraenderliche Kopfzeilen: dann eben ohne Messwert
        }
      }
      return out;
    };

    // Waechter-Meldungen und -Abfragen des Storefront-Workers (Dienstbindung).
    if (istWaechterIntern(url)) return waechterIntern(request, env, ctx, url);

    try {
      // Waechter (waechter.js): Angriffsproben, gesperrte Anschluesse, Fluten.
      const abgewiesen = await waechterVorab(request, env, ctx, url);
      if (abgewiesen) return finish(abgewiesen);

      // Telegram sendet Callback-Daten ohne Browser-Origin. Der Handler prueft
      // den geheimen Header sowie den verbundenen privaten Inhaber-Chat.
      if (isTelegramPickupWebhook(url)) return finish(await handleTelegramPickupWebhook(request, env, reqId));

      // Vorschau der tatsaechlichen Kundenmail aus dem Telegram-Knopf. Der
      // Link selbst ist eine zufaellige Kennung und ist zeitlich begrenzt.
      if (isTelegramPickupPreview(url)) return finish(await handleTelegramPickupPreview(url, env, reqId));

      if (isEbayRoute(url)) {
        await guardRuntimeRequest(request, env, url);
        return finish(await handleEbayGateway(request, env, url));
      }
      // Face-ID-/Windows-Hello-Anmeldung der Admin-App: muss ohne Sitzung
      // erreichbar sein und prueft Herkunft und Berechtigung selbst.
      if (isManagerRoute(url)) {
        await guardRuntimeRequest(request, env, url);
        return finish(await handleManagerConnection(request, env, url));
      }
      if (isAdminAuthRoute(url)) {
        await guardRuntimeRequest(request, env, url);
        return finish(await handleAdminAuth(request, env, url, reqId));
      }

      const routed = await authorizeRouteEnv(request, env, url, reqId);
      const runtimeEnv = routed.env;
      request = routed.request;
      await guardRuntimeRequest(request, runtimeEnv, url);

      // Versandoptionen fuer Produktseite und Warenkorb: oeffentlich, nur lesen.
      // DHL-Packstationen und -Filialen zur Adresse (oeffentlich, nur lesen).
      if (isAbholorteRoute(url)) {
        return finish(await handleAbholorte(request, runtimeEnv, url, reqId, origin));
      }
      // Ruecksendeetikett aus der Kundenmail: QR-Code, PDF und Seite fuer den
      // Schalter - oeffentlich, nur mit dem langen Zugang (ruecksendung.js).
      if (isRuecksendungOeffentlich(url)) {
        return finish(await handleRuecksendungOeffentlich(request, runtimeEnv, url));
      }
      // Luftbild-Kacheln fuer die Abholort-Karte (amtliche Luftbilder der Laender).
      if (isKarteRoute(url)) {
        return finish(await handleKarte(request, runtimeEnv, url));
      }

      if (isVersandOptionenRoute(url)) {
        return finish(await handleVersandOptionen(request, runtimeEnv, url, reqId, origin));
      }

      // Adressvorschlaege fuer die Kasse (PLZ -> Ort, Strassenanfang -> Strassen).
      if (isAdresseRoute(url)) {
        return finish(await handleAdresse(request, runtimeEnv, url, reqId, origin));
      }

      // Meldungen von Packlink kommen ohne Origin und ohne Anmeldung - der
      // Schluessel steckt im Pfad. Deshalb vor worker.js, das Schreibzugriffe
      // ohne erlaubte Herkunft ablehnt.
      if (isPacklinkWebhookRoute(url)) {
        return finish(await handlePacklinkWebhook(request, runtimeEnv, url, reqId));
      }

      if (isGameRewardsRoute(url.pathname)) {
        const antwort = await handleGameRewards(request, runtimeEnv, url, reqId, origin);
        // Waechter: falsche Gutschein-Codes zaehlen (Durchprobieren).
        if (url.pathname === "/coupons/validate" && antwort.ok) {
          const ergebnis = await antwort.clone().json().catch(() => null);
          if (ergebnis && ergebnis.valid === false) await waechterFehlversuch(request, runtimeEnv, ctx, url, "enum");
        }
        return finish(antwort);
      }

      if (url.pathname === "/rental-bundle") {
        return finish(await handleRentalBundle(request, runtimeEnv, url, reqId, origin));
      }

      if (url.pathname === "/admin/insights") {
        return finish(await handleAdminInsights(request, runtimeEnv, url, reqId, origin));
      }

      if (url.pathname === "/admin/commerce-metrics") {
        return finish(await handleAdminCommerceMetrics(request, runtimeEnv, url, reqId, origin));
      }

      if (url.pathname.startsWith("/admin/privacy/")) {
        return finish(await handleAdminPrivacy(request, runtimeEnv, url));
      }

      if (url.pathname === "/admin/system" || url.pathname === "/admin/connections") {
        return finish(await handleAdminSystem(request, runtimeEnv, url, reqId, origin));
      }

      if (url.pathname === "/admin/alerts/sync") {
        return finish(await handleAdminAlerts(request, runtimeEnv, url, reqId, origin));
      }

      // Abholorte aus OpenStreetMap: Stand (GET) und einen Schritt einlesen (POST).
      if (isAbholorteOsmAdminRoute(url)) {
        return finish(await handleAbholorteOsmAdmin(request, runtimeEnv, url, reqId, origin));
      }

      // Das Kundenkonto laeuft vor den Shop-Routen, weil worker.js /account/
      // bisher bewusst mit 501 beantwortet hat.
      if (isAccountRoute(url)) {
        return finish(await handleAccountRequest(request, runtimeEnv, url, reqId, origin, {
          widerrufErfassen: orderId => widerrufAusKonto(runtimeEnv, orderId, reqId),
        }));
      }

      // Widerrufsfunktion nach § 356a BGB ("Vertrag widerrufen" auf der Website).
      if (isWiderrufRoute(url)) {
        return finish(await widerrufVonWebsite(request, runtimeEnv, url, reqId, origin));
      }

      // Katalog-Editor der Admin-App: speichert ueber Pull Requests, ohne
      // GitHub-Token im Browser.
      if (isKatalogRoute(url)) {
        return finish(await handleKatalog(request, runtimeEnv, url, reqId, origin));
      }

      // Shop voruebergehend sperren: /site-status und /site-unlock fragt der
      // Shop ohne Anmeldung, /admin/site-lock schaltet die Admin-App.
      if (isSiteLockRoute(url)) {
        return finish(await handleSiteLock(request, runtimeEnv, url, reqId, origin, {
          // Telegram: jemand hat den gesperrten Shop mit dem Passwort geoeffnet.
          entsperrt: () => runBackground(ctx, entsperrtMelden(request, runtimeEnv), "besucher_unlock_failed", reqId),
        }));
      }

      // Live-Besucher: /besuch vom Shop (nur mit Einwilligung), Seitenaufrufe
      // vom Storefront-Worker (Dienstbindung) und die Auswertung der Admin-App.
      // Sicherheit (Waechter-Sperren) in der Admin-App: Liste und "Sperre aufheben".
      if (istWaechterAdmin(url)) {
        return finish(await handleWaechterAdmin(request, runtimeEnv, url));
      }

      if (istBesucherRoute(url)) {
        const antwort = await handleBesucher(request, runtimeEnv, url, reqId, ctx);
        // Nebenbei faellige Besuchs-Zusammenfassungen schicken (Rueckfall,
        // falls der Wecker fehlt; doppelt senden verhindert der Status 3).
        if (url.pathname === "/besuch" || url.pathname === SEITENAUFRUF_PFAD) {
          await runBackground(ctx, sitzungenMelden(runtimeEnv, Date.now(), { limit: 3 }), "besucher_summary_failed", reqId);
        }
        return finish(antwort);
      }

      // Postfach der Admin-App (Mails an kontakt@disorder119.com).
      if (isPostfachRoute(url)) {
        return finish(await handlePostfach(request, runtimeEnv, url, reqId, origin));
      }

      // Lager der Admin-App: welche Artikelnummer liegt in welcher Kiste.
      if (isLagerRoute(url)) {
        return finish(await handleLager(request, runtimeEnv, url, reqId, origin));
      }

      // Newsletter: Anmeldung, Bestaetigung und Abmeldung von der Website,
      // /admin/newsletter fuer die Liste in der Admin-App.
      if (isNewsletterRoute(url)) {
        return finish(await handleNewsletter(request, runtimeEnv, url, reqId, origin, {
          // Verstecktes Feld ausgefuellt: Bot - zaehlt beim Waechter.
          falle: () => waechterFehlversuch(request, runtimeEnv, ctx, url, "falle"),
        }));
      }

      // Packlink PRO (DPD, DHL): Angebote, Etikett kaufen, Entwurf, Sendungsnummer.
      if (isPacklinkRoute(url)) {
        return finish(await handlePacklink(request, runtimeEnv, url, reqId, origin));
      }

      // QR-Versandmarke (DHL Online Frankierung) vor dem Geschaeftskunden-Versand:
      // beide liegen unter /admin/versand/.
      if (isDhlQrRoute(url)) {
        return finish(await handleDhlQr(request, runtimeEnv, url, reqId, origin));
      }

      // Ruecksendeetikett anlegen, nachsehen, Mail senden (Admin-App).
      if (isRuecksendungAdmin(url)) {
        return finish(await handleRuecksendungAdmin(request, runtimeEnv, url, reqId, origin));
      }

      if (istVersandRoute(url)) {
        return finish(await handleVersand(request, runtimeEnv, url, reqId, origin));
      }

      if (istBuchhaltungsRoute(url)) {
        return finish(await handleBuchhaltung(request, runtimeEnv, url, reqId, origin));
      }

      if (url.pathname === "/admin/notifications/telegram/test" || url.pathname === "/admin/notifications/mail/test" || url.pathname === "/admin/notifications/mail/versand-test" || url.pathname === "/admin/notifications/mail/abholbereit-test") {
        return finish(await handleAdminNotifications(request, runtimeEnv, url, reqId, origin));
      }

      if (url.pathname === "/admin/rental-groups" || url.pathname.startsWith("/admin/rental-groups/")) {
        return finish(await handleAdminRentalGroups(request, runtimeEnv, url, reqId, origin));
      }

      if (
        url.pathname === "/admin/cases" ||
        url.pathname === "/admin/returns" || url.pathname.startsWith("/admin/returns/") ||
        url.pathname === "/admin/damages" || url.pathname.startsWith("/admin/damages/") ||
        url.pathname === "/admin/tasks" || url.pathname.startsWith("/admin/tasks/")
      ) {
        return finish(await handleAdminCases(request, runtimeEnv, url, reqId, origin));
      }

      if (isAdminRoute(url)) {
        return finish(await handleAdminRequest(request, runtimeEnv, url, reqId, origin, ctx));
      }

      const shouldInspectRental = url.pathname === "/rental-request" && request.method === "POST";
      const shouldInspectCreate = url.pathname === "/create-order" && request.method === "POST";
      const shouldInspectCapture = url.pathname === "/capture-order" && request.method === "POST";
      const shouldInspectWebhook = url.pathname === "/paypal-webhook" && request.method === "POST";
      const requestCopy = (shouldInspectRental || shouldInspectCreate || shouldInspectCapture || shouldInspectWebhook) ? request.clone() : null;

      let couponCode = "";
      if (shouldInspectCreate && requestCopy) {
        try {
          couponCode = await couponCodeFromCreateRequest(requestCopy.clone());
          // Mit Schluessel: ein Wiederholungsaufruf bekommt seine Bestellung
          // samt dort reserviertem Code zurueck, statt am Code zu scheitern.
          if (couponCode) {
            await assertCouponUsable(runtimeEnv, couponCode, await idempotencyKeyFromCreateRequest(requestCopy.clone()));
          }
        } catch (error) {
          throw couponRuntimeError(error);
        }
      }

      let response = await shopWorker.fetch(request, runtimeEnv, ctx);

      if (response.ok && shouldInspectCreate && couponCode && runtimeEnv.DB) {
        try {
          const result = await response.clone().json();
          const coupon = await applyCouponToCreatedOrder(runtimeEnv, couponCode, result, reqId);
          response = replaceJsonResponse(response, { ...result, coupon });
        } catch (error) {
          throw couponRuntimeError(error);
        }
      }

      // Waechter: viele fehlgeschlagene Zahlungsabschluesse von einem Anschluss.
      if (shouldInspectCapture && response.status >= 400 && response.status < 500 && response.status !== 429) {
        await waechterFehlversuch(request, runtimeEnv, ctx, url, "kasse");
      }

      if (!response.ok || !requestCopy || !runtimeEnv.DB) return finish(response);

      if (shouldInspectRental) {
        try {
          const [payload, result] = await Promise.all([
            requestCopy.json(),
            response.clone().json(),
          ]);
          if (result?.rentalReservationId) {
            await enrichRentalReservation(runtimeEnv, result.rentalReservationId, payload, reqId);
          }
        } catch (err) {
          logBackgroundFailure("rental_metadata_snapshot_failed", reqId, err);
        }
      }

      if (shouldInspectCapture) {
        try {
          const [payload, result] = await Promise.all([
            requestCopy.json(),
            response.clone().json(),
          ]);
          if (result?.orderId) {
            await bestellungNachbereiten(runtimeEnv, ctx, String(result.orderId), payload?.orderId ? String(payload.orderId) : null, reqId);
          } else if (payload?.orderId) {
            await runBackground(ctx, snapshotPaypalOrder(runtimeEnv, String(payload.orderId), reqId), "checkout_snapshot_failed", reqId);
          }
        } catch (err) {
          logBackgroundFailure("capture_observer_failed", reqId, err);
        }
      }

      if (shouldInspectWebhook) {
        let event = null;
        try {
          event = await requestCopy.json();
          if (event?.event_type === "PAYMENT.CAPTURE.COMPLETED") {
            const providerOrderId = event?.resource?.supplementary_data?.related_ids?.order_id;
            if (providerOrderId) {
              await runBackground(
                ctx,
                snapshotPaypalOrder(runtimeEnv, String(providerOrderId), reqId)
                  .catch(err => logBackgroundFailure("webhook_checkout_snapshot_failed", reqId, err))
                  .then(() => sendOrderConfirmationByProviderOrder(runtimeEnv, String(providerOrderId), reqId)),
                "webhook_order_confirmation_failed",
                reqId,
              );
              await runBackground(ctx, notifyPaidOrderByProviderOrder(runtimeEnv, String(providerOrderId), reqId), "webhook_sale_notification_failed", reqId);
              await runBackground(ctx, dhlAutoMarken(runtimeEnv, reqId), "dhl_auto_label_failed", reqId);
              await runBackground(ctx, sendRequestedAccountLinkByProviderOrder(runtimeEnv, String(providerOrderId), reqId), "webhook_account_link_failed", reqId);
              // Eingezogene Reservierung: die Rechnung (hoechstens einmal).
              await runBackground(ctx, sendInvoiceAfterCaptureByProviderOrder(runtimeEnv, String(providerOrderId), reqId), "webhook_invoice_failed", reqId);
            }
          }
          if (event?.event_type === "PAYMENT.CAPTURE.REFUNDED") {
            // Erst dann 2xx an PayPal senden, wenn Refund, Zahlungsstatus und
            // Bestellstatus dauerhaft geschrieben wurden. Bei einem Fehler
            // bekommt PayPal non-2xx und stellt das Ereignis erneut zu.
            await erstattungAusPaypal(runtimeEnv, event, reqId);
          }
        } catch (err) {
          logBackgroundFailure("webhook_observer_failed", reqId, err);
          if (event?.event_type === "PAYMENT.CAPTURE.REFUNDED") throw err;
        }
      }

      return finish(response);
    } catch (err) {
      if (!(err instanceof RuntimeGuardError)) {
        logBackgroundFailure("worker_entry_unhandled", reqId, err);
      }
      return finish(runtimeErrorResponse(err, reqId, origin));
    }
  },

  async scheduled(event, env, ctx) {
    const scheduledTime = Number(event?.scheduledTime || Date.now());
    const reqId = `cron-${scheduledTime}`;
    // Eigener stuendlicher Cron (abholorte-osm.js): Packstationen und Filialen
    // aus OpenStreetMap, ein Gebiet je Lauf - ohne die Viertelstunden-Jobs,
    // damit beide ihre eigene Rechenzeit und ihre eigenen Abfragen haben.
    if (istAbholorteOsmCron(event?.cron)) {
      await runBackground(ctx, abholorteOsmPflegen(env, scheduledTime), "abholorte_osm_import_failed", reqId);
      return;
    }
    await runBackground(ctx, reconcilePurchasePayments(env, reqId), "purchase_reconciliation_failed", reqId);
    await runBackground(ctx, offeneBestellungenNachbereiten(env, reqId, new Date(scheduledTime)), "order_followup_failed", reqId);
    // Reservierte Zahlungen spaetestens am Ende der PayPal-Garantiezeit
    // einziehen, gepruefte Abbuchungen nachfragen, Rechnungen nachholen.
    await runBackground(ctx, zahlungenPflegen(env, reqId, new Date(scheduledTime)), "payment_capture_failed", reqId);
    // DHL-Vertragsmarken fuer bezahlte Bestellungen ohne Sendung (nur mit DHL_AUTO_MARKE = "an").
    await runBackground(ctx, dhlAutoMarken(env, reqId, scheduledTime), "dhl_auto_label_failed", reqId);
    // Online-Frankierung: offene Marken mit Warenkorb-Nummer (aus der DHL-Mail)
    // bei DHL nachsehen - bezahlt? Sendungsnummer? (dhl-qr.js)
    await runBackground(ctx, dhlMarkenAbgleichen(env, scheduledTime), "dhl_cart_refresh_failed", reqId);
    await runBackground(ctx, ensureTelegramPickupWebhook(env, reqId), "telegram_pickup_webhook_failed", reqId);
    await runBackground(ctx, sendQueuedPickupSamples(env, reqId), "telegram_pickup_samples_failed", reqId);
    await runBackground(ctx, sendQueuedStatusTests(env, reqId), "telegram_status_tests_failed", reqId);
    // Ruecksendeetiketten: bezahlt? QR-Code holen, Mail an die Kundin (ruecksendung.js).
    await runBackground(ctx, ruecksendungenAbgleichen(env, scheduledTime), "ruecksendung_refresh_failed", reqId);
    // Sendungsverfolgung: unterwegs -> Versendet, zugestellt -> Zugestellt.
    // Kundenmails gehen dabei nie von selbst: je Anlass eine Telegram-Freigabe
    // an den Inhaber (Vorschau, "Kundenmail senden", "Nicht senden").
    await runBackground(ctx, sendungenVerfolgen(env, reqId, scheduledTime, sendungsVerdrahtung(env, reqId)), "dhl_tracking_failed", reqId);
    await runBackground(ctx, paypalErstattungenAbgleichen(env, reqId, true), "paypal_refund_reconciliation_failed", reqId);
    // Nach dem Abgleich: wartende Erstattungen erneut versuchen, erledigte
    // abschliessen (Kundenmail, wieder im Shop), an Offenes erinnern.
    await runBackground(ctx, ruecklaufPflegen(env, reqId, new Date(scheduledTime)), "refund_jobs_failed", reqId);
    await runBackground(
      ctx,
      syncOperationsAlerts(env, {
        now: new Date(scheduledTime).toISOString(),
        requestId: reqId,
        source: "CRON",
      }),
      "operations_automation_failed",
      reqId,
    );
    await runBackground(ctx, besucherAufraeumen(env, scheduledTime), "besucher_cleanup_failed", reqId);
    // Besuchs-Zusammenfassungen, die der Wecker verpasst hat, und Waechter
    // (Sammelmeldung bei Angriffswellen, abgelaufene Vorfaelle loeschen).
    await runBackground(ctx, sitzungenMelden(env, scheduledTime, { limit: 25 }), "besucher_summary_failed", reqId);
    await runBackground(ctx, waechterPflegen(env, scheduledTime), "waechter_maintenance_failed", reqId);
    // Montags 08:00 Berlin: Wochenbericht (Besuche, Herkunft, Teile, Umsatz, Waechter).
    await runBackground(ctx, wochenberichtSenden(env, scheduledTime), "weekly_report_failed", reqId);
    // Taeglich 08:00 Berlin: Sicherheits-Tagesbericht (abgewehrte Angriffe, still gefilterte Bots).
    await runBackground(ctx, tagesberichtSenden(env, scheduledTime), "security_daily_report_failed", reqId);
    // Telegram-Meldungen, die beim ersten Versuch nicht ankamen (Zahlungen) bzw.
    // gedrosselt gesammelt wurden (Postfach), nachholen.
    await runBackground(ctx, zahlungsMeldungenNachholen(env, reqId, new Date(scheduledTime)), "payment_notice_retry_failed", reqId);
    await runBackground(ctx, postfachMeldungNachholen(env, scheduledTime), "mailbox_notice_retry_failed", reqId);
    // Einmalig: fruehere Shop-Mails aus dem Brevo-Protokoll in "Gesendet" uebernehmen.
    await runBackground(ctx, postausgangNachholen(env, scheduledTime), "sent_mail_backfill_failed", reqId);
    // Zaehler gegen Missbrauch (IP-Hashes) nach Ablauf ihres Fensters loeschen.
    await runBackground(ctx, kontingentAufraeumen(env.DB, new Date(scheduledTime)), "kontingent_cleanup_failed", reqId);
    // Offene Halte (Kasse, Miete) zaehlen hoechstens 30 Minuten - danach weg.
    await runBackground(ctx, halteAufraeumen(env.DB, new Date(scheduledTime)), "open_hold_cleanup_failed", reqId);
    // Datensparsamkeit: unbestaetigte Newsletter-Anmeldungen (30 Tage),
    // abgelaufene Anmeldelinks, Einmal-Schluessel und Sitzungen (datenpflege.js).
    await runBackground(ctx, datenPflegen(env, scheduledTime), "data_retention_failed", reqId);
    await runBackground(ctx, applePayDomainSicherstellen(env, scheduledTime), "apple_pay_domain_failed", reqId);
    // Einmal am Tag: Kassenpreise (Deutschland, EU) gegen den DHL-Produktkatalog.
    await runBackground(ctx, katalogAbgleich(env, scheduledTime), "dhl_catalog_check_failed", reqId);
  },

  // Cloudflare Email Routing: kontakt@disorder119.com -> Postfach + Kopie ins Gmail.
  async email(message, env, ctx) {
    return handleIncomingEmail(message, env, ctx);
  },
};

export default worker;
