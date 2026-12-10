// Sicherheits-Tagesbericht per Telegram (10.12.2026, Inhaber: "einen
// Tagesbericht, wie viele komische Hacker-Script-Angriffe es gab").
// Taeglich 08:00 Berlin eine Nachricht ueber die letzten 24 Stunden:
// abgewiesene Angriffsanfragen, gesperrte Anschluesse nach Art und Herkunft,
// verteilte Angriffe, dringende Faelle (die schon sofort gemeldet wurden) und
// wie viele automatische Besuche still geblieben sind. Nur aus dem, was ohnehin
// gespeichert ist (keine IP, keine Kennung). Ausgeloest vom 15-Minuten-Cron
// (worker-entry.js); gegen Doppelungen merkt sich site_settings das Datum.
// SICHERHEIT_TAGESBERICHT=aus schaltet ab.
import { landName } from "./besucher.js";
import { sendTelegramMessage, telegramTransportReady } from "./notifications.js";
import { berlin } from "./wochenbericht.js";
import { DRINGENDE_GRUENDE } from "./waechter.js";
import { GRUND_TEXT } from "./waechter-regeln.js";

const TAG = 24 * 60 * 60 * 1000;
const SCHLUESSEL = "sicherheit_tagesbericht";
const STUNDE_BERLIN = 8;
const AUS = ["aus", "false", "0", "off", "nein"];

const iso = ms => new Date(ms).toISOString();
const zahlText = n => new Intl.NumberFormat("de-DE").format(Number(n || 0));

function aktiv(env) {
  return !AUS.includes(String(env?.SICHERHEIT_TAGESBERICHT ?? "").trim().toLowerCase());
}

export function tagesberichtFaellig(now) {
  const b = berlin(now);
  return b.stunde === STUNDE_BERLIN ? b.datum : null;
}

async function zahl(env, sql, ...args) {
  const row = await env.DB.prepare(sql).bind(...args).first();
  return Number(row?.n || 0);
}

async function liste(env, sql, ...args) {
  return (await env.DB.prepare(sql).bind(...args).all()).results || [];
}

const ohneTabelle = err => /no such (table|column)/i.test(String(err?.message || err));
async function sicher(versuch, ersatz) {
  try { return await versuch(); } catch (err) { if (ohneTabelle(err)) return ersatz; throw err; }
}

// Zahlen fuer [now-24h, now). Nur lesend.
export async function tagesDaten(env, now = Date.now()) {
  const von = iso(now - TAG), bis = iso(now);
  const d = { von: now - TAG, bis: now };
  d.anfragen = await sicher(() => zahl(env, "SELECT COUNT(*) AS n FROM waechter_vorfaelle WHERE zeit>=? AND zeit<?", von, bis), 0);
  d.arten = await sicher(() => liste(env, `SELECT grund, COUNT(*) AS n FROM waechter_vorfaelle WHERE zeit>=? AND zeit<?
    GROUP BY grund ORDER BY n DESC LIMIT 8`, von, bis), []);
  d.sperren = await sicher(() => zahl(env, "SELECT COUNT(*) AS n FROM waechter_sperren WHERE seit>=? AND seit<?", von, bis), 0);
  d.wiederholer = await sicher(() => zahl(env, "SELECT COUNT(*) AS n FROM waechter_sperren WHERE seit>=? AND seit<? AND anzahl>1", von, bis), 0);
  d.laender = await sicher(() => liste(env, `SELECT land, COUNT(*) AS n FROM waechter_sperren WHERE seit>=? AND seit<?
    GROUP BY land ORDER BY n DESC LIMIT 5`, von, bis), []);
  d.kampagnen = await sicher(() => zahl(env, "SELECT COUNT(*) AS n FROM waechter_kampagnen WHERE seit>=? AND seit<?", von, bis), 0);
  d.dringend = await sicher(() => zahl(env, `SELECT COUNT(*) AS n FROM waechter_sperren WHERE seit>=? AND seit<?
    AND grund IN (${DRINGENDE_GRUENDE.map(() => "?").join(",")})`, von, bis, ...DRINGENDE_GRUENDE), 0);
  d.menschen = await sicher(() => zahl(env, "SELECT COUNT(*) AS n FROM besucher_sitzungen WHERE gemeldet=1 AND gemeldet_zeit>=? AND gemeldet_zeit<?", von, bis), 0);
  d.automatisch = await sicher(() => zahl(env, `SELECT COUNT(*) AS n FROM besucher_sitzungen WHERE gemeldet=2
    AND meldung_grund IN ('bot','kein-mensch') AND gemeldet_zeit>=? AND gemeldet_zeit<?`, von, bis), 0);
  return d;
}

function kurz(ms) {
  return new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    .format(new Date(ms));
}

// Reiner Text, testbar.
export function tagesberichtText(d) {
  const zeilen = [`🛡 TAGESBERICHT SICHERHEIT · ${kurz(d.von)} – ${kurz(d.bis)}`];
  zeilen.push(d.dringend
    ? `⚠️ ${d.dringend} dringende ${d.dringend === 1 ? "Fall wurde" : "Fälle wurden"} schon sofort gemeldet – bitte in der Admin-App ansehen`
    : "✅ Alles abgewehrt – nichts zu tun");
  zeilen.push(`🤖 Hacker-/Skript-Angriffe: ${zahlText(d.anfragen)} ${d.anfragen === 1 ? "Anfrage" : "Anfragen"} abgewiesen`);
  if (d.arten?.length) {
    zeilen.push(`🔎 Arten: ${d.arten.map(a => `${GRUND_TEXT[a.grund] || a.grund || "unbekannt"} ${zahlText(a.n)}`).join(" · ")}`);
  }
  zeilen.push(`🔒 Neu gesperrte Anschlüsse: ${zahlText(d.sperren)}${d.wiederholer ? ` (davon ${d.wiederholer} Wiederholungstäter)` : ""}`);
  if (d.laender?.length) {
    zeilen.push(`🌍 Herkunft: ${d.laender.map(l => `${landName(l.land) || "unbekannt"} ${zahlText(l.n)}`).join(" · ")}`);
  }
  if (d.kampagnen) zeilen.push(`🌐 Verteilte Angriffe (viele Anschlüsse, gleiches Muster): ${zahlText(d.kampagnen)}`);
  zeilen.push(`👤 Besucher: ${zahlText(d.menschen)} echte Menschen gemeldet · ${zahlText(d.automatisch)} automatische Aufrufe (Crawler/Skripte) still gefiltert`);
  zeilen.push("Details: Admin-App → Besucher → Sicherheit");
  return zeilen.join("\n").slice(0, 4000);
}

async function zuletztGemeldet(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM site_settings WHERE key=?").bind(SCHLUESSEL).first();
    return row ? JSON.parse(row.value)?.datum || null : null;
  } catch {
    return null;
  }
}

async function merken(env, datum, now) {
  await env.DB.prepare(`INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
    .bind(SCHLUESSEL, JSON.stringify({ datum, gesendet: iso(now) }), iso(now)).run();
}

// Vom Cron: genau einmal je Berliner Tag im 08-Uhr-Fenster.
// erzwingen=true (Admin/Test) schickt sofort.
export async function tagesberichtSenden(env, now = Date.now(), { erzwingen = false } = {}) {
  if (!env?.DB || !aktiv(env) || !telegramTransportReady(env)) return { gesendet: 0, grund: "aus" };
  const datum = erzwingen ? berlin(now).datum : tagesberichtFaellig(now);
  if (!datum) return { gesendet: 0, grund: "nicht faellig" };
  if (!erzwingen && (await zuletztGemeldet(env)) === datum) return { gesendet: 0, grund: "schon gemeldet" };
  try {
    const ergebnis = await sendTelegramMessage(env, tagesberichtText(await tagesDaten(env, now)));
    if (!ergebnis?.sent) return { gesendet: 0, grund: ergebnis?.reason || "telegram" };
    await merken(env, datum, now);
    return { gesendet: 1, datum };
  } catch (err) {
    console.error(JSON.stringify({ level: "error", event: "security_daily_report_failed", message: String(err?.message || err).slice(0, 160) }));
    return { gesendet: 0, grund: "fehler" };
  }
}
