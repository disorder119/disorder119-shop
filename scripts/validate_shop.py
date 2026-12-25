#!/usr/bin/env python3
"""Qualitaets- und Regressionschecks fuer Disorder119.

Ziele:
- harte Shop-Invarianten vor jedem Deploy pruefen
- versehentliche Veraenderungen an Match/Chaos/Baukasten erkennen
- Datenqualitaet des Katalogs transparent machen, ohne Altbestand zu blockieren
- verhindern, dass Kunden-/Bestelldaten versehentlich im oeffentlichen Repo landen

Die kreativen Modi werden ueber Hashes ihrer eigenen HTML-/JS-Bloecke geschuetzt.
Aenderungen dort sind weiterhin moeglich, muessen aber bewusst durch ein neues
`--init-mode-guard` bestaetigt werden.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from seo_text import is_internal_product

BASE = Path(__file__).resolve().parents[1]
ITEMS_PATH = BASE / "data" / "items.json"
CATALOG_PATH = BASE / "data" / "catalog.json"
CONFIG_PATH = BASE / "config" / "shop-config.json"
TEMPLATE_PATH = BASE / "index_template.html"
APP_JS_PATH = BASE / "assets" / "app.js"
MODE_GUARD_PATH = BASE / "config" / "mode-guard.json"
QUALITY_REPORT_PATH = BASE / "data" / "shop-quality.json"

PUBLIC_STATUSES = {"AVAILABLE", "SOLD", "RESERVED"}
KNOWN_STATUSES = PUBLIC_STATUSES | {"DRAFT"}
SECRET_KEYS = {
    "paypalClientSecret", "paypal_client_secret", "PAYPAL_CLIENT_SECRET",
    "dhlApiSecret", "DHL_API_SECRET", "dbKey", "serviceRoleKey",
    "adminKey", "ADMIN_TOKEN", "githubToken", "GITHUB_TOKEN",
}


def fail(message: str) -> None:
    print("FEHLER:", message, file=sys.stderr)
    raise SystemExit(1)


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        fail(f"Datei fehlt: {path.relative_to(BASE)}")
    except json.JSONDecodeError as exc:
        fail(f"Ungueltiges JSON in {path.relative_to(BASE)}: {exc}")


def between(text: str, start: str, end: str, label: str) -> str:
    i = text.find(start)
    if i < 0:
        fail(f"Mode-Guard: Startmarker fehlt fuer {label}: {start!r}")
    j = text.find(end, i + len(start))
    if j < 0:
        fail(f"Mode-Guard: Endmarker fehlt fuer {label}: {end!r}")
    return text[i:j]


def sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def current_mode_hashes() -> dict[str, str]:
    template = TEMPLATE_PATH.read_text(encoding="utf-8")
    app = APP_JS_PATH.read_text(encoding="utf-8")
    sections = {
        "html_match": between(
            template,
            '<div class="swipe-view hidden" id="swipeView">',
            '<div class="chaos-view hidden" id="chaosView">',
            "Match HTML",
        ),
        "html_chaos": between(
            template,
            '<div class="chaos-view hidden" id="chaosView">',
            '<div class="outfit-view hidden" id="outfitView">',
            "Chaos HTML",
        ),
        "html_baukasten": between(
            template,
            '<div class="outfit-view hidden" id="outfitView">',
            '<nav class="mode-rail site-header hidden" id="modeRail"',
            "Baukasten HTML",
        ),
        "js_match": between(
            app,
            "  // ---- Swipe-Minigame ----",
            "  function chaosItemCount()",
            "Match JS",
        ),
        "js_chaos": between(
            app,
            "  function chaosItemCount()",
            "  // ---- Outfit-Baukasten ----",
            "Chaos JS",
        ),
        "js_baukasten": between(
            app,
            "  // ---- Outfit-Baukasten ----",
            "  // ---- Rechtliches (Impressum / AGB / Datenschutz) ----",
            "Baukasten JS",
        ),
    }
    return {name: sha(value) for name, value in sections.items()}


def init_mode_guard() -> None:
    data = {
        "_comment": (
            "Automatischer Regression-Guard. Diese Hashes frieren ausschliesslich "
            "Match/Chaos/Baukasten ein. Nur bewusst mit `python scripts/validate_shop.py "
            "--init-mode-guard` aktualisieren, wenn genau diese Modi absichtlich geaendert werden."
        ),
        "hashes": current_mode_hashes(),
    }
    MODE_GUARD_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("Mode-Guard geschrieben:", MODE_GUARD_PATH.relative_to(BASE))


def validate_mode_guard() -> None:
    if not MODE_GUARD_PATH.is_file():
        fail("config/mode-guard.json fehlt. Einmal bewusst mit --init-mode-guard anlegen.")
    expected = read_json(MODE_GUARD_PATH).get("hashes") or {}
    actual = current_mode_hashes()
    if expected != actual:
        changed = sorted(k for k in set(expected) | set(actual) if expected.get(k) != actual.get(k))
        fail(
            "Geschuetzte Fun-Modi wurden veraendert: " + ", ".join(changed) +
            ". Falls beabsichtigt, Mode-Guard bewusst neu initialisieren; sonst Aenderung rueckgaengig machen."
        )
    print("Mode-Guard: Match, Chaos und Baukasten unveraendert.")


def normalize_id(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def validate_and_report() -> None:
    items = read_json(ITEMS_PATH)
    catalog = read_json(CATALOG_PATH)
    cfg = read_json(CONFIG_PATH)
    if not isinstance(items, list):
        fail("data/items.json muss eine JSON-Liste sein.")
    if not isinstance(catalog, list):
        fail("data/catalog.json muss eine JSON-Liste sein.")

    # Keine Secrets in der absichtlich oeffentlichen Shop-Konfiguration.
    for key in SECRET_KEYS:
        if cfg.get(key):
            fail(f"Secret '{key}' steht in config/shop-config.json. Sofort entfernen.")
    if cfg.get("environment") not in {None, "sandbox", "live"}:
        fail("config/shop-config.json: environment muss sandbox oder live sein.")
    features = cfg.get("features") or {}
    if not isinstance(features, dict):
        fail("config/shop-config.json: features muss ein Objekt sein.")
    if features.get("paypalCheckout"):
        if not cfg.get("paypalClientId") or not cfg.get("shopWorkerUrl"):
            fail("paypalCheckout=true, aber paypalClientId oder shopWorkerUrl fehlt.")

    # Versand: Paketgroessen, Masse und Ersatzpreise stehen genau einmal in
    # config/shop-config.json ("versand"). Der Worker liest die Datei selbst
    # (shop-worker/versand-config.js) und rechnet Preis und Paketgroesse beim
    # Bestellen serverseitig - eine zweite Zahl im Code oder eine Pauschale
    # im Browser wuerde auseinanderlaufen. Genau das faengt diese Pruefung ab.
    versand = cfg.get("versand")
    if not isinstance(versand, dict) or not isinstance(versand.get("pakete"), dict):
        fail("config/shop-config.json: Feld 'versand' mit 'pakete' fehlt.")
    else:
        for key in ("S", "M", "L", "XL", "XXL"):
            paket = versand["pakete"].get(key)
            if not isinstance(paket, dict):
                fail(f"config/shop-config.json: versand.pakete.{key} fehlt.")
                continue
            for feld in ("laenge", "breite", "hoehe", "ersatzCents"):
                wert = paket.get(feld)
                if not isinstance(wert, int) or isinstance(wert, bool) or wert <= 0:
                    fail(f"config/shop-config.json: versand.pakete.{key}.{feld} muss eine positive ganze Zahl sein.")
            gewicht = paket.get("gewichtKg")
            if not isinstance(gewicht, (int, float)) or isinstance(gewicht, bool) or not 0 < gewicht <= 31.5:
                fail(f"config/shop-config.json: versand.pakete.{key}.gewichtKg muss zwischen 0 und 31,5 kg liegen.")
        # Schaetzung je Stueck (Gewicht in kg, Volumen in Litern), daraus die DHL-Klasse.
        schaetzung = versand.get("schaetzung")
        if not isinstance(schaetzung, dict):
            fail("config/shop-config.json: versand.schaetzung fehlt.")
        else:
            tabellen = [("standard", {"": schaetzung.get("standard")})]
            tabellen += [(name, schaetzung.get(name) or {}) for name in ("nachProdukttyp", "nachKategorie")]
            for name, tabelle in tabellen:
                for art, wert in tabelle.items():
                    kg = wert.get("kg") if isinstance(wert, dict) else None
                    liter = wert.get("liter") if isinstance(wert, dict) else None
                    if not isinstance(kg, (int, float)) or isinstance(kg, bool) or not 0 < kg <= 31.5 \
                            or not isinstance(liter, (int, float)) or isinstance(liter, bool) or not 0 < liter <= 500:
                        fail(f"config/shop-config.json: versand.schaetzung.{name}.{art} braucht kg (0-31,5) und liter (0-500).")
        if versand.get("standardGroesse") not in ("S", "M", "L", "XL", "XXL"):
            fail("config/shop-config.json: versand.standardGroesse muss S, M, L, XL oder XXL sein.")
        dienste = versand.get("dienste")
        if dienste is not None:
            # Entweder eine Erlaubt-Liste oder eine Sperrliste ("ausgeschlossen").
            listen = {name: dienste.get(name) for name in ("erlaubt", "ausgeschlossen")} if isinstance(dienste, dict) else {}
            if not any(liste is not None for liste in listen.values()):
                fail("config/shop-config.json: versand.dienste braucht \"erlaubt\" oder \"ausgeschlossen\".")
            for name, liste in listen.items():
                if liste is not None and (not isinstance(liste, list) or not liste or not all(isinstance(n, str) and n.strip() for n in liste)):
                    fail(f"config/shop-config.json: versand.dienste.{name} muss eine Liste von Paketdienst-Namen sein.")
            grenze = dienste.get("expressMaxCents") if isinstance(dienste, dict) else None
            if grenze is not None and (not isinstance(grenze, int) or isinstance(grenze, bool) or grenze <= 0):
                fail("config/shop-config.json: versand.dienste.expressMaxCents muss eine positive ganze Zahl in Cent sein.")
    versand_js = (BASE / "shop-worker" / "versand-config.js").read_text(encoding="utf-8")
    if 'from "../config/shop-config.json"' not in versand_js:
        fail("shop-worker/versand-config.js liest config/shop-config.json nicht mehr - Paketdaten doppelt?")
    for quelle in ("assets/app.js", "assets/article.js", "build_site.py", "shop-worker/commerce-core.js", "shop-worker/worker.js"):
        text_quelle = (BASE / quelle).read_text(encoding="utf-8")
        if "shippingFlatCents" in text_quelle or "SHIPPING_FLAT_CENTS" in text_quelle:
            fail(f"{quelle}: alte Versandpauschale (shippingFlatCents/SHIPPING_FLAT_CENTS) ist zurueck.")
    if "shippingFlatCents" in cfg:
        fail("config/shop-config.json: shippingFlatCents ist ersetzt durch 'versand'.")
    # Die Bestellbestaetigung ist eine Pflichtmail mit Anbieterkennung. Steht
    # dort eine andere Anschrift als im Impressum, ist das ein echter
    # Rechtsfehler - deshalb werden beide Stellen hier verglichen.
    mail_js = (BASE / "shop-worker" / "customer-mail.js").read_text(encoding="utf-8")
    build_py = (BASE / "build_site.py").read_text(encoding="utf-8")
    for feld, muster in (
        ("street", r'street:\s*"([^"]+)"'),
        ("city", r'city:\s*"([^"]+)"'),
    ):
        treffer = re.search(muster, mail_js)
        if not treffer:
            fail(f"shop-worker/customer-mail.js: SELLER.{feld} nicht gefunden.")
        elif treffer.group(1) not in build_py:
            fail(
                f"Anbieterkennung laeuft auseinander: SELLER.{feld}="
                f"{treffer.group(1)!r} steht nicht im Impressum (build_site.py)."
            )

    ids: list[int] = []
    article_numbers: list[str] = []
    by_id = {}
    severe = []
    issues = {
        "missing_size": [],
        "missing_color": [],
        "missing_or_thin_description": [],
        "missing_gallery": [],
        "single_photo_only": [],
        "price_on_request": [],
        "missing_brand": [],
        "duplicate_article_number": [],
    }

    counts = {"AVAILABLE": 0, "SOLD": 0, "RESERVED": 0, "DRAFT": 0}

    for pos, item in enumerate(items):
        if not isinstance(item, dict):
            severe.append(f"Eintrag {pos} ist kein Objekt")
            continue
        item_id = normalize_id(item.get("id"))
        if item_id is None:
            severe.append(f"Eintrag {pos} hat keine gueltige numerische id")
            continue
        ids.append(item_id)
        by_id[item_id] = item
        status = item.get("public_status") or "DRAFT"
        if status not in KNOWN_STATUSES:
            severe.append(f"Artikel {item_id}: unbekannter public_status={status!r}")
        else:
            counts[status] += 1
        art = str(item.get("article") or "").strip()
        if art:
            article_numbers.append(art)
        if not str(item.get("title") or "").strip():
            severe.append(f"Artikel {item_id}: Titel fehlt")
        if status in PUBLIC_STATUSES and not str(item.get("brand") or "").strip():
            issues["missing_brand"].append(item_id)

        gallery = item.get("gallery") or []
        if not gallery:
            issues["missing_gallery"].append(item_id)
        elif len(gallery) == 1:
            issues["single_photo_only"].append(item_id)
        for rel in gallery:
            p = BASE / str(rel).lstrip("/")
            if not p.is_file():
                severe.append(f"Artikel {item_id}: Bild fehlt: {rel}")

        if not str(item.get("size") or "").strip():
            issues["missing_size"].append(item_id)
        if not str(item.get("color") or "").strip():
            issues["missing_color"].append(item_id)
        desc = str(item.get("desc_de") or item.get("desc") or "").strip()
        if len(desc) < 80:
            issues["missing_or_thin_description"].append(item_id)
        try:
            price = float(item.get("price") or 0)
        except (TypeError, ValueError):
            severe.append(f"Artikel {item_id}: ungueltiger Preis")
            price = 0
        if status == "AVAILABLE" and price <= 0:
            issues["price_on_request"].append(item_id)

    if len(ids) != len(set(ids)):
        seen = set()
        dupes = sorted({x for x in ids if x in seen or seen.add(x)})
        severe.append("Doppelte Artikel-IDs: " + ", ".join(map(str, dupes)))
    if len(article_numbers) != len(set(article_numbers)):
        seen_art = set()
        dupes = sorted({x for x in article_numbers if x in seen_art or seen_art.add(x)})
        issues["duplicate_article_number"].extend(dupes)

    catalog_ids = []
    for item in catalog:
        cid = normalize_id(item.get("id")) if isinstance(item, dict) else None
        if cid is not None:
            catalog_ids.append(cid)
        if isinstance(item, dict) and item.get("public_status") == "DRAFT":
            severe.append(f"DRAFT-Artikel {cid} ist in data/catalog.json oeffentlich gelandet")
        if isinstance(item, dict) and is_internal_product(item):
            severe.append(f"Interner Testartikel {cid} ist in data/catalog.json oeffentlich gelandet")
    expected_catalog = {i for i, it in by_id.items() if (it.get("public_status") or "DRAFT") != "DRAFT" and not is_internal_product(it)}
    if set(catalog_ids) != expected_catalog:
        missing = sorted(expected_catalog - set(catalog_ids))
        extra = sorted(set(catalog_ids) - expected_catalog)
        if missing:
            severe.append("Oeffentliche Artikel fehlen im catalog.json: " + ", ".join(map(str, missing[:20])))
        if extra:
            severe.append("Unerwartete Artikel im catalog.json: " + ", ".join(map(str, extra[:20])))

    # Generierte Produktseiten muessen fuer jeden nicht-DRAFT Artikel existieren.
    for item_id in sorted(expected_catalog):
        slug=by_id[item_id].get("url_slug",str(item_id))
        page = BASE / "artikel" / str(slug) / "index.html"
        if not page.is_file():
            severe.append(f"Produktseite fehlt: artikel/{item_id}/index.html")
            continue
        html = page.read_text(encoding="utf-8", errors="replace")
        if f'https://disorder119.com/artikel/{slug}/' not in html:
            severe.append(f"Artikel {item_id}: Canonical/URL fehlt auf Produktseite")
        # Verkaufte Stuecke tragen bewusst keine Product-Auszeichnung (Inhaber
        # 14.10.2026: nicht im Merchant Center, kein Preis); alle anderen schon.
        if by_id[item_id].get("public_status") == "SOLD":
            if '"@type": "Product"' in html:
                severe.append(f"Artikel {item_id}: verkauft, aber noch Product JSON-LD")
        elif '"@type": "Product"' not in html:
            severe.append(f"Artikel {item_id}: Product JSON-LD fehlt")

    # Technische SEO-Invarianten: Homepage-Entitaeten, Produkt-Metadaten,
    # Duplicate-Control fuer alternative Katalogansichten und saubere Sitemap.
    robots_text = (BASE / "robots.txt").read_text(encoding="utf-8", errors="replace")
    if "Sitemap: https://disorder119.com/sitemap.xml" not in robots_text:
        severe.append("robots.txt: Sitemap-Verweis fehlt")
    for blocked in ["/admin/", "/config/", "/scripts/", "/shop-worker/", "/data/items.json", "/data/shop-quality.json"]:
        if f"Disallow: {blocked}" not in robots_text:
            severe.append(f"robots.txt: interner Pfad nicht ausgeschlossen: {blocked}")

    home_html = (BASE / "index.html").read_text(encoding="utf-8", errors="replace")
    for needle, label in [
        ('"@type": "OnlineStore"', "OnlineStore JSON-LD"),
        ('"@type": "WebSite"', "WebSite JSON-LD"),
        ('hreflang="x-default"', "x-default hreflang"),
        ('max-image-preview:large', "Robots Rich Preview Directive"),
    ]:
        if needle not in home_html:
            severe.append(f"Homepage: {label} fehlt")

    # Stichprobe aus den kaufbaren Teilen: verkaufte haben keine Product-Auszeichnung mehr.
    sample_public = next((it for it in items if (it.get("public_status") or "DRAFT") not in {"DRAFT", "SOLD"}), None)
    if sample_public:
        sample_path = BASE / "artikel" / str(sample_public["id"]) / "index.html"
        sample_html = sample_path.read_text(encoding="utf-8", errors="replace")
        for needle, label in [
            ('"@type": "Product"', "Product JSON-LD"),
            ('"@type": "BreadcrumbList"', "Breadcrumb JSON-LD"),
            ('property="og:image:alt"', "OpenGraph Bild-Alt"),
            ('name="twitter:image:alt"', "Twitter Bild-Alt"),
            ('fetchpriority="high"', "LCP Bildpriorisierung"),
        ]:
            if needle not in sample_html:
                severe.append(f"Produktseite {sample_public['id']}: {label} fehlt")

    for variant in ["match", "chaos", "baukasten"]:
        variant_html = (BASE / variant / "index.html").read_text(encoding="utf-8", errors="replace")
        if 'name="robots" content="noindex,follow"' not in variant_html:
            severe.append(f"/{variant}/: noindex,follow fehlt")
        if '<link rel="canonical" href="https://disorder119.com/">' not in variant_html:
            severe.append(f"/{variant}/: Canonical auf Archiv fehlt")

    sitemap_text = (BASE / "sitemap.xml").read_text(encoding="utf-8", errors="replace")
    for forbidden_slug in ["/cart/", "/match/", "/chaos/", "/baukasten/"]:
        if forbidden_slug in sitemap_text:
            severe.append(f"Sitemap enthaelt nicht-indexierbare URL: {forbidden_slug}")
    if 'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' not in sitemap_text:
        severe.append("Sitemap: Image-Sitemap Namespace fehlt")
    if "<image:image>" not in sitemap_text:
        severe.append("Sitemap: Produktbilder fehlen")

    # Kunden-/Bestelldaten duerfen in diesem oeffentlichen Repo nicht als JSON liegen.
    for forbidden in [
        BASE / "data" / "rental-requests.json",
        BASE / "data" / "orders.json",
        BASE / "data" / "customers.json",
    ]:
        if forbidden.exists():
            severe.append(
                f"Potentiell personenbezogene Datei im oeffentlichen Repo: {forbidden.relative_to(BASE)}"
            )

    report = {
        "summary": {
            "items_total": len(items),
            "catalog_public": len(catalog_ids),
            "available": counts["AVAILABLE"],
            "reserved": counts["RESERVED"],
            "sold": counts["SOLD"],
            "draft": counts["DRAFT"],
        },
        "quality": {key: {"count": len(value), "item_ids": sorted(value)} for key, value in issues.items()},
    }
    new_report = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    old_report = QUALITY_REPORT_PATH.read_text(encoding="utf-8") if QUALITY_REPORT_PATH.is_file() else ""
    if old_report != new_report:
        QUALITY_REPORT_PATH.write_text(new_report, encoding="utf-8")
    print("Shop-Qualitaetsreport:", json.dumps(report["summary"], ensure_ascii=False))
    for name, info in report["quality"].items():
        if info["count"]:
            print(f"WARNUNG: {name}: {info['count']}")

    if severe:
        for msg in severe:
            print("FEHLER:", msg, file=sys.stderr)
        raise SystemExit(1)
    print("Shop-Invarianten: OK")


def validate_english_pages() -> None:
    """Englischer Shop ohne deutsche Titel und Knoepfe (22.10.2026: /en/ zeigte
    "In den Warenkorb", "Jetzt kaufen" und Titel wie "Balmain Kunstfelljacke
    Damen"). Die deutschen Seiten behalten den gepflegten Titel."""
    import html as html_lib
    sys.path.insert(0, str(BASE / "scripts"))
    from english_titles import english_title, uebersetzter_titel

    items = read_json(ITEMS_PATH)
    catalog = {int(row["id"]): row for row in read_json(CATALOG_PATH)}
    h1_re = re.compile(r"<h1>(.*?)</h1>", re.S)
    deutsch = re.compile(r"\b(Damen|Herren|In den Warenkorb|In den Shopping Bag|Jetzt kaufen|Zum Archiv|Ohne Marke)\b")
    rueckfall, seiten = [], 0
    for item in items:
        if item.get("public_status") == "DRAFT" or is_internal_product(item):
            continue
        slug = str(item.get("url_slug", item["id"]))
        titel_en = english_title(item)
        if deutsch.search(titel_en):
            fail(f"Englischer Titel von {item['id']} enthaelt Deutsch: {titel_en}")
        if uebersetzter_titel(item) is None:
            rueckfall.append(str(item["id"]))
        row = catalog.get(int(item["id"]))
        if row is None or not str(row.get("title_en") or "").strip():
            fail(f"catalog.json: title_en fehlt bei {item['id']}")
        # build_site.py rechnet mit der normalisierten Marke (BRAND_ALIASES);
        # Massstab fuer die Seite ist deshalb der Katalogwert.
        titel_en = row["title_en"]
        if deutsch.search(titel_en):
            fail(f"catalog.json: title_en von {item['id']} enthaelt Deutsch: {titel_en}")
        for lang, erwartet in (("de", item.get("title") or ""), ("en", titel_en)):
            page = (BASE if lang == "de" else BASE / lang) / "artikel" / slug / "index.html"
            if not page.is_file():
                fail(f"Produktseite fehlt: {page.relative_to(BASE)}")
            text = page.read_text(encoding="utf-8")
            match = h1_re.search(text)
            if not match or html_lib.unescape(match.group(1)) != erwartet:
                fail(f"{page.relative_to(BASE)}: <h1> ist nicht der erwartete Titel ({erwartet})")
            if lang == "en":
                sichtbar = text.split("window.ARTICLE_ITEM", 1)[0]
                treffer = deutsch.search(re.sub(r"<script[^>]*>.*?</script>", "", sichtbar, flags=re.S))
                if treffer:
                    fail(f"{page.relative_to(BASE)}: deutscher Text im englischen Shop: {treffer.group(0)}")
                if 'id="addToCartBtn"' in text and 'data-i18n="addToCart">Add to Shopping Bag<' not in text:
                    fail(f"{page.relative_to(BASE)}: Warenkorb-Knopf nicht englisch")
                if 'id="buyNowBtn"' in text and 'data-i18n="buyNow">Buy now<' not in text:
                    fail(f"{page.relative_to(BASE)}: Kaufen-Knopf nicht englisch")
            seiten += 1
    print(f"Englischer Shop: {seiten} Produktseiten geprueft (DE-Titel unveraendert, EN ohne deutsche Titel/Knoepfe); "
          f"{len(rueckfall)} Titel aus Marke/Produktart/Bereich/Farbe abgeleitet"
          + (f" (unbekannte Woerter, scripts/english_titles.py ergaenzen: {', '.join(rueckfall)})" if rueckfall else "") + ".")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--init-mode-guard", action="store_true")
    parser.add_argument("--skip-mode-guard", action="store_true")
    args = parser.parse_args()
    if args.init_mode_guard:
        init_mode_guard()
    if not args.skip_mode_guard:
        validate_mode_guard()
    validate_and_report()
    validate_english_pages()


if __name__ == "__main__":
    main()
