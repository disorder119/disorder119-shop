import assert from "node:assert/strict";
import test, { mock } from "node:test";
import {
  TELEGRAM_FRIST_MS,
  adminBestellungLink,
  sendTelegramPhoto,
  formatSaleMessage,
  formatTelegramTestMessage,
  sendTelegramMessage,
  sendTelegramTest,
  telegramNotificationReady,
  telegramApi,
  telegramTransportReady,
  telegramZeile,
} from "./notifications.js";

function telegramLinkDb() {
  let storedMetadata = null;
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (String(sql).includes("SELECT metadata_json FROM audit_events")) {
                return storedMetadata ? { metadata_json: storedMetadata } : null;
              }
              return null;
            },
            async run() {
              if (String(sql).includes("INSERT OR REPLACE INTO audit_events")) {
                storedMetadata = String(args[3] || "");
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
}

test("telegram readiness separates transport from paid-order DB readiness", () => {
  assert.equal(telegramTransportReady({}), false);
  assert.equal(telegramTransportReady({ TELEGRAM_BOT_TOKEN: "x", TELEGRAM_CHAT_ID: "1" }), true);
  assert.equal(telegramTransportReady({ TELEGRAM_BOT_TOKEN: "x", DB: {} }), true);
  assert.equal(telegramNotificationReady({ TELEGRAM_BOT_TOKEN: "x", TELEGRAM_CHAT_ID: "1" }), false);
  assert.equal(telegramNotificationReady({ DB: {}, TELEGRAM_BOT_TOKEN: "x" }), true);
});

test("sale message contains operational data but no customer PII", () => {
  const message = formatSaleMessage({
    id: "order-1",
    order_number: "D119-260922-ABC123",
    article_no: "119-42",
    title_snapshot: "Prada Reversible Jacket",
    total_cents: 38000,
    currency: "EUR",
    guest_email: "customer@example.com",
    recipient_name: "Private Customer",
    address_line1: "Secret Street 1",
  });
  assert.match(message, /D119-260922-ABC123/);
  assert.match(message, /Prada Reversible Jacket/);
  assert.match(message, /380/);
  assert.doesNotMatch(message, /customer@example\.com/);
  assert.doesNotMatch(message, /Private Customer/);
  assert.doesNotMatch(message, /Secret Street/);
});

test("test message is explicit and contains no customer data", () => {
  const message = formatTelegramTestMessage(new Date("2026-09-22T19:30:00.000Z"));
  assert.match(message, /DISORDER119 — TELEGRAM TEST/);
  assert.match(message, /Verbindung funktioniert/);
  assert.match(message, /2026-09-22T19:30:00\.000Z/);
});

test("sendTelegramTest calls Telegram Bot API with configured private chat id", async () => {
  const originalFetch = globalThis.fetch;
  let seenUrl = "";
  let seenBody = null;
  globalThis.fetch = async (url, options) => {
    seenUrl = String(url);
    seenBody = JSON.parse(String(options?.body || "{}"));
    return new Response(JSON.stringify({ ok: true, result: { message_id: 119 } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const result = await sendTelegramTest({
      TELEGRAM_BOT_TOKEN: "fake-bot-token",
      TELEGRAM_CHAT_ID: "99887766",
    }, "req-test-1");
    assert.equal(result.sent, true);
    assert.equal(result.messageId, 119);
    assert.equal(result.requestId, "req-test-1");
    assert.equal(seenUrl, "https://api.telegram.org/botfake-bot-token/sendMessage");
    assert.equal(seenBody.chat_id, "99887766");
    assert.match(seenBody.text, /DISORDER119 — TELEGRAM TEST/);
    assert.equal(seenBody.disable_web_page_preview, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("sendTelegramTest auto-links private @joelb119 chat from /start update and caches it in D1", async () => {
  const originalFetch = globalThis.fetch;
  const db = telegramLinkDb();
  let getUpdatesCalls = 0;
  const sentBodies = [];
  globalThis.fetch = async (url, options) => {
    const target = String(url);
    if (target.endsWith("/getUpdates")) {
      getUpdatesCalls += 1;
      return new Response(JSON.stringify({
        ok: true,
        result: [{
          update_id: 1,
          message: {
            message_id: 10,
            text: "/start",
            from: { id: 77119, username: "joelb119" },
            chat: { id: 77119, username: "joelb119", type: "private" },
          },
        }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (target.endsWith("/sendMessage")) {
      sentBodies.push(JSON.parse(String(options?.body || "{}")));
      return new Response(JSON.stringify({ ok: true, result: { message_id: 120 + sentBodies.length } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error("unexpected Telegram API method");
  };

  try {
    const env = { TELEGRAM_BOT_TOKEN: "fake-bot-token", DB: db };
    const first = await sendTelegramTest(env, "req-auto-link-1");
    const second = await sendTelegramTest(env, "req-auto-link-2");
    assert.equal(first.sent, true);
    assert.equal(second.sent, true);
    assert.equal(getUpdatesCalls, 1);
    assert.equal(sentBodies.length, 2);
    assert.equal(String(sentBodies[0].chat_id), "77119");
    assert.equal(String(sentBodies[1].chat_id), "77119");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("sendTelegramTest returns TARGET_NOT_CONNECTED before @joelb119 starts the bot", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).endsWith("/getUpdates")) {
      return new Response(JSON.stringify({ ok: true, result: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error("sendMessage should not run without a linked target");
  };
  try {
    const result = await sendTelegramTest({ TELEGRAM_BOT_TOKEN: "fake-bot-token", DB: telegramLinkDb() }, "req-no-start");
    assert.deepEqual(result, { sent: false, reason: "TARGET_NOT_CONNECTED" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("sendTelegramTest fails closed when Telegram is not configured", async () => {
  const result = await sendTelegramTest({}, "req-test-2");
  assert.deepEqual(result, { sent: false, reason: "NOT_CONFIGURED" });
});

test("telegramZeile keeps foreign text on one line, without control or bidi characters", () => {
  assert.equal(telegramZeile("Rechnung\r\n\nDISORDER119 — NEUES ADMIN-GERÄT\tok"), "Rechnung DISORDER119 — NEUES ADMIN-GERÄT ok");
  assert.equal(telegramZeile("a\u2028b\u0085c\u2029d\u202ee"), "a b c d e");
  assert.equal(telegramZeile("x".repeat(200), 10), `${"x".repeat(9)}…`);
  assert.equal(telegramZeile(null), "");
});

test("only line feeds separate Telegram lines: NEL and Unicode line separators become spaces", async () => {
  const originalFetch = globalThis.fetch;
  let seenBody = null;
  globalThis.fetch = async (url, options) => {
    seenBody = JSON.parse(String(options?.body || "{}"));
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  try {
    await sendTelegramMessage({ TELEGRAM_BOT_TOKEN: "bot", TELEGRAM_CHAT_ID: "42" }, "Kopf\nBetreff: a\u2028b\u0085c\u2029d\r\nEnde");
    assert.equal(seenBody.text, "Kopf\nBetreff: a b c d\nEnde");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("sale photo carries two admin buttons: DHL-Marke kaufen (?dhl=1) and open order; foreign links are dropped", async () => {
  assert.equal(adminBestellungLink({ id: "e1bbbe11-fa0b" }, { dhl: true }), "https://admin.disorder119.com/?bestellung=e1bbbe11-fa0b&dhl=1");
  assert.equal(adminBestellungLink({ id: "e1bbbe11-fa0b" }), "https://admin.disorder119.com/?bestellung=e1bbbe11-fa0b");
  const originalFetch = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, options) => {
    seen = { url: String(url), body: JSON.parse(String(options?.body || "{}")) };
    return new Response(JSON.stringify({ ok: true, result: { message_id: 5 } }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const r = await sendTelegramPhoto({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "1" }, "https://disorder119.com/assets/og/6216.jpg", "VERKAUFT", "req", [
      { text: "DHL-Marke kaufen", url: adminBestellungLink({ id: "o1" }, { dhl: true }) },
      { text: "Bestellung öffnen", url: adminBestellungLink({ id: "o1" }) },
      { text: "fremd", url: "https://evil.example/" },
    ]);
    assert.equal(r.sent, true);
    assert.match(seen.url, /sendPhoto$/);
    assert.deepEqual(seen.body.reply_markup.inline_keyboard.map(z => z[0].url), [
      "https://admin.disorder119.com/?bestellung=o1&dhl=1",
      "https://admin.disorder119.com/?bestellung=o1",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// Befund 28.11.2026 (Fuzzing der Verkaufsmeldung): Telegram-Aufrufe hatten
// keine Frist - ein haengendes Telegram hielt jede meldende Anfrage auf.
test("Telegram: a hanging call gives up after the deadline - also when fetch ignores the abort or the body never arrives", async () => {
  const originalFetch = globalThis.fetch;
  const env = { TELEGRAM_BOT_TOKEN: "fake-bot-token", TELEGRAM_CHAT_ID: "42" };
  try {
    assert.equal(TELEGRAM_FRIST_MS, 5000);
    let signal = null;
    // 1. Der Abruf haengt, bis abgebrochen wird.
    globalThis.fetch = (url, init) => new Promise((_, reject) => {
      signal = init.signal;
      init.signal.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
    });
    const start = Date.now();
    await assert.rejects(telegramApi(env, "sendMessage", { text: "x" }, { frist: 25 }), /^Error: telegram_timeout$/);
    assert.equal(signal.aborted, true, "der Abruf selbst wird abgebrochen");
    // 2. Der Abruf ueberhoert den Abbruch.
    globalThis.fetch = () => new Promise(() => {});
    await assert.rejects(telegramApi(env, "sendMessage", { text: "x" }, { frist: 25 }), /telegram_timeout/);
    // 3. Kopf kommt, der Inhalt nie.
    globalThis.fetch = () => Promise.resolve(new Response(new ReadableStream({ start() {} }), { status: 200 }));
    await assert.rejects(telegramApi(env, "sendMessage", { text: "x" }, { frist: 25 }), /telegram_timeout/);
    assert.ok(Date.now() - start < 3000, "jeweils nach der Frist, nicht spaeter");
    // 4. Normale Antwort innerhalb der Frist: unveraendert; Netzfehler bleiben Netzfehler.
    globalThis.fetch = async () => Response.json({ ok: true, result: { message_id: 7 } });
    assert.deepEqual(await telegramApi(env, "sendMessage", { text: "x" }, { frist: 25 }), { ok: true, result: { message_id: 7 } });
    globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
    await assert.rejects(telegramApi(env, "sendMessage", {}), /telegram_network_error:fetch failed/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram: sendTelegramMessage waits exactly TELEGRAM_FRIST_MS for a hanging Telegram, then fails like any Telegram error", async () => {
  const originalFetch = globalThis.fetch;
  let gefragt = 0;
  globalThis.fetch = () => { gefragt++; return new Promise(() => {}); };
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let ergebnis = null;
    const laeuft = sendTelegramMessage({ TELEGRAM_BOT_TOKEN: "fake-bot-token", TELEGRAM_CHAT_ID: "42" }, "Hallo", "req-frist")
      .then(() => { ergebnis = "gesendet"; }, err => { ergebnis = err.message; });
    for (let i = 0; i < 100 && !gefragt; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(gefragt, 1);
    mock.timers.tick(TELEGRAM_FRIST_MS - 1);
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(ergebnis, null, "vor Ablauf der Frist wartet er noch");
    mock.timers.tick(1);
    await laeuft;
    assert.equal(ergebnis, "telegram_timeout");
  } finally {
    mock.timers.reset();
    globalThis.fetch = originalFetch;
  }
});
