"""Einzige, massgebliche Build-Pipeline fuer den Disorder119-Shop.

Eine Datenquelle (data/items.json) speist alles Weitere:
  data/items.json -> index.html            (aus index_template.html)
  data/items.json -> artikel/{id}.html      (236 Produktseiten)
  data/items.json -> sitemap.xml

Vorher lief das umgekehrt (regen_articles.py las die Artikeldaten aus dem
bereits erzeugten index.html zurueck) - fragil, weil index.html damit
gleichzeitig Ausgabe UND Datenquelle war. Jetzt gibt es nur noch eine
Richtung.

Nutzung: python build_site.py [--thumbs]
  --thumbs erzeugt zusaetzlich kleine WebP-Vorschaubilder fuer die
  Thumbnail-Leiste (assets/img/{ordner}/thumbs/{n}.webp). Das ist ein
  separater, laengerer Bildverarbeitungsschritt (PIL) und muss nur einmal
  bzw. nach neuen Fotos erneut laufen, nicht bei jeder Textaenderung.
"""
import datetime
import hashlib
import html
import json
from urllib.parse import quote
import os
import time
import random
import re
import sys
from pathlib import Path

BASE = Path(__file__).parent
# Titel- und Beschreibungslogik ist mit scripts/repair_public_article_integrity.py
# geteilt, das die Meta-Beschreibung nach dem Bauen erneut setzt.
sys.path.insert(0, str(BASE / "scripts"))
from sync_legal_content import sync_legal_content
sync_legal_content(BASE)
from seo_text import compose_description, distinct_metadata_name, is_internal_product, seo_title  # noqa: E402
# Englische Titel/Farben fuer /en/ (Wort-fuer-Wort aus dem deutschen Titel,
# sonst Marke + Produktart + Bereich + Farbe) - geteilt mit
# scripts/repair_public_article_integrity.py.
from english_titles import english_description, english_title, farbe_en  # noqa: E402
from french_titles import french_color, french_description, french_title  # noqa: E402
# Strukturierte Produktbeschreibung (Schlagzeilen, Hook, Fakten, Klappleisten,
# Puppenmasse) aus dem vorhandenen Beschreibungstext - beschreibung.py.
import beschreibung  # noqa: E402
# Beschriftungen aus der I18N-Tabelle von assets/app.js (Startseite /en/, /fr/).
from app_i18n import app_text  # noqa: E402
from aehnliche_teile import aehnliche_teile  # noqa: E402
# Markenseiten /marke/<slug>/ und /marken/ (scripts/markenseiten.py).
import markenseiten  # noqa: E402
# Kategorieseiten /damen/, /herren/ und /damen/<kategorie>/ (scripts/kategorieseiten.py).
import kategorieseiten  # noqa: E402
SITE_URL = "https://disorder119.com/"
DATA_PATH = BASE / "data" / "items.json"


def _asset_version(rel_path):
    # app.css/app.js liegen mit Cache-Control:max-age=600 (10 Minuten) aus -
    # ohne Cache-Busting sieht ein Browser, der die Seite kurz vor einem
    # Deploy schon offen hatte oder kurz danach neu laedt, bis zu 10 Minuten
    # lang die ALTE Datei, obwohl der neue Code laengst live ist (genau so
    # als "Mieten-Mieten-Zufall/Reihenfolge falsch"-Meldung aufgefallen,
    # obwohl der Fix bereits laenger deployt war). Der Query-Parameter aendert
    # sich nur, wenn sich der tatsaechliche Dateiinhalt aendert (Content-Hash
    # statt z.B. Build-Zeitstempel) - ein unveraenderter Deploy erzwingt so
    # keinen unnoetigen Re-Download.
    try:
        data = (BASE / rel_path).read_bytes()
    except FileNotFoundError:
        return "0"
    return hashlib.sha256(data).hexdigest()[:10]


APP_CSS_VERSION = _asset_version("assets/app.css")
THEME_CSS_VERSION = _asset_version("assets/theme.css")
APP_JS_VERSION = _asset_version("assets/app.js")
ARTICLE_CSS_VERSION = _asset_version("assets/article.css")
ARTICLE_JS_VERSION = _asset_version("assets/article.js")
PWA_JS_VERSION = _asset_version("assets/pwa.js")
PRODUCT_PAGE_CSS_VERSION = _asset_version("assets/product-page-v4.css")
# Eine gemeinsame Kennung fuer beide Kontodateien: aendert sich eine davon,
# laedt der Browser auch die andere neu. Sonst koennte ein neues Skript auf
# altem CSS landen.
KONTO_ASSET_VERSION = _asset_version("assets/konto.js")[:5] + _asset_version("assets/konto.css")[:5]
KASSE_ASSET_VERSION = _asset_version("assets/kasse.js")[:5] + _asset_version("assets/kasse.css")[:5]
PROMOS_ASSET_VERSION = _asset_version("assets/shop-promos.js")[:10]
# Dasselbe fuer die Newsletter-Anmeldung: newsletter.js laedt sein CSS mit
# derselben Kennung nach.
NEWSLETTER_ASSET_VERSION = _asset_version("assets/newsletter.js")[:5] + _asset_version("assets/newsletter.css")[:5]
PWA_JS_VERSION = _asset_version("assets/pwa.js")

# The first mobile product viewport must not wait for two external stylesheets
# before it can paint the already-preloaded hero image. Keep only the stable
# shell geometry inline; the complete shared stylesheets are still cached and
# applied immediately afterwards.
PRODUCT_CRITICAL_CSS = """:root{--ink:#000;--paper:#f2efe7;--rule:rgba(242,239,231,.14);--rule-strong:rgba(242,239,231,.28);--text-muted:rgba(242,239,231,.58);--surface:#121212;color-scheme:dark}*{box-sizing:border-box}html,body{margin:0;padding:0;overflow-x:hidden}body{background:#000;color:#f2efe7;font-family:Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%}a{color:inherit}.page-head{display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid var(--rule)}.page-head__brand{font-family:"Helvetica Neue Condensed","Arial Narrow",Helvetica,Arial,sans-serif;font-weight:800;text-transform:uppercase;font-size:1.3rem;letter-spacing:-.01em;text-decoration:none}.page-head__right,.lang-switch{display:flex;align-items:center}.page-head__right{gap:12px}.lang-switch{gap:2px;border:1px solid var(--rule-strong)}.lang-switch__btn{display:inline-flex;align-items:center;justify-content:center;min-width:24px;min-height:24px;text-decoration:none}.page-head__back{display:none!important}.page-head__menu{display:none}.article-sequence-nav{max-width:1240px;margin:16px auto 0;padding:0 clamp(20px,5vw,48px);display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:14px}.article-sequence-nav__link{min-height:38px;display:inline-flex;align-items:center;justify-content:center;text-decoration:none;white-space:nowrap}.article-sequence-nav__link--prev{justify-self:start}.article-sequence-nav__link--archive{justify-self:center}.article-sequence-nav__link--next{justify-self:end}.product{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(280px,.85fr);gap:clamp(24px,4vw,56px);max-width:1240px;margin:0 auto;padding:clamp(20px,3vw,40px) clamp(20px,5vw,48px) 60px}.gallery,.info{min-width:0}.gallery{position:sticky;top:16px;align-self:start}.gallery__stage{position:relative;background:#121212;aspect-ratio:3/4;overflow:hidden}.gallery__stage img{width:100%;height:100%;object-fit:contain;display:block;background:#121212}.gallery__nav{position:absolute;top:50%;transform:translateY(-50%)}.gallery__nav--prev{left:10px}.gallery__nav--next{right:10px}.gallery__counter{position:absolute;right:10px;bottom:10px}.gallery__badge{position:absolute;left:10px;top:10px}.gallery__thumbs{display:flex;gap:8px;margin-top:10px;overflow-x:auto}.gallery__thumbs--reserved{min-height:84px}@media(max-width:860px){.page-head{position:relative;min-height:74px;padding:14px 16px;gap:8px}.page-head__menu{width:38px;height:38px;flex:0 0 38px;display:inline-flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;text-decoration:none}.page-head__menu span{display:block;width:22px;height:1px;background:currentColor}.page-head__brand{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);margin:0;font-size:.7rem;line-height:1;letter-spacing:.01em;white-space:nowrap}.page-head__right{margin-left:auto;justify-content:flex-end;flex-wrap:nowrap!important;gap:7px}.lang-switch{gap:2px}.lang-switch__btn{width:32px;height:32px;flex:0 0 32px;padding:0;font-size:.59rem}.page-head__cart{position:relative;width:34px;height:34px;flex:0 0 34px;padding:0;display:inline-flex;align-items:center;justify-content:center;font-size:0}.page-head__cart>span:first-child{display:none}.article-sequence-nav{max-width:none;width:auto;margin:0;padding:0 16px;min-height:58px;grid-template-columns:1fr auto 1fr;gap:0;border-bottom:1px solid rgba(242,239,231,.18)}.article-sequence-nav__link{min-width:0;min-height:58px;padding:0 10px}.article-sequence-nav__link--archive{padding-left:22px;padding-right:22px;border-left:1px solid rgba(242,239,231,.16);border-right:1px solid rgba(242,239,231,.16)}.product{grid-template-columns:1fr;gap:22px;padding:12px 16px 48px}.gallery{position:static}.gallery__stage{border:0}.gallery__thumbs--reserved{min-height:100px}}@media(max-width:380px){.page-head{padding-left:12px;padding-right:12px}.page-head__menu{width:34px;flex-basis:34px}.page-head__brand{font-size:.68rem}.page-head__right{gap:5px}.lang-switch__btn{width:30px;height:30px;flex-basis:30px}.page-head__cart{width:31px;height:31px;flex-basis:31px}.article-sequence-nav{padding:0 12px}.article-sequence-nav__link{padding:0 6px}.article-sequence-nav__link--archive{padding-left:12px;padding-right:12px}.product{padding-left:16px;padding-right:16px}}"""
PRODUCT_CRITICAL_CSS += "@media(max-width:860px){.lang-switch__btn{width:26px;flex-basis:26px}}"
PRODUCT_CRITICAL_CSS += ":root[data-theme=hell]{--ink:#fff;--paper:#151514;--rule:rgba(21,21,20,.12);--rule-strong:rgba(21,21,20,.26);--surface:#f3f2ef;color-scheme:light}:root[data-theme=hell] body{background:#fff;color:#151514}:root[data-theme=hell] .gallery__stage,:root[data-theme=hell] .gallery__stage img{background:#fff}"
PRODUCT_CRITICAL_CSS += ".gallery__stage>picture{display:block;width:100%;height:100%}"
# Produktseite am Desktop: Die drei Stylesheets kommen dort zusaetzlich als
# normales (blockierendes) <link media=...>. Nur mit dem kritischen Inline-CSS
# sprang die Seite nach dem Nachladen sichtbar (Kopfzeile 4 px hoeher,
# Kauf-Knoepfe rutschten in der Spalte nach oben): CLS 0,24-0,43 gemessen,
# danach 0,005 bei gleichem LCP. Am Handy (bis 860 px) bleibt es beim
# asynchronen Laden, dort liegt die Info-Spalte unter dem Bild.
DESKTOP_CSS_MEDIA = "(min-width: 861px)"

# Jede dieser Seiten ist inhaltlich die Startseite (gleiches HTML/JS/CSS-Bundle),
# oeffnet beim Laden aber automatisch das passende Panel anhand von
# location.pathname (siehe index_template.html). So bekommt jede "Einstellung"
# eine echte, eigenstaendige, teilbare URL statt eines reinen JS-Modals.
# Slug bleibt sprachuebergreifend gleich (nur das Sprachpraefix davor
# aendert sich, z.B. /agb/ vs. /en/agb/) - eine vollstaendig uebersetzte
# URL-Struktur (z.B. /en/terms/) waere zwar denkbar, haette aber jede
# interne Verlinkung/Routing-Stelle verdoppelt, ohne einen SEO-Vorteil
# gegenueber dem Sprachpraefix allein zu bringen.
SPECIAL_PAGES = {
    "cart": {"de": "Shopping Bag", "en": "Shopping Bag", "fr": "Shopping Bag"},
    "impressum": {"de": "Impressum", "en": "Legal Notice", "fr": "Mentions légales"},
    "agb": {"de": "AGB", "en": "Terms & Conditions", "fr": "CGV"},
    "datenschutz": {"de": "Datenschutz", "en": "Privacy Policy", "fr": "Politique de confidentialité"},
    "ueber-uns": {"de": "Über Disorder119", "en": "About Disorder119", "fr": "À propos de Disorder119"},
    "faq": {"de": "FAQ", "en": "FAQ", "fr": "FAQ"},
    # Frueher nur clientseitig ein-/ausgeblendeter Zustand auf derselben
    # Adresse (kein eigener Link, kein Direktaufruf, Browser-Zurueck sprang
    # dadurch unzuverlaessig hin und her) - jetzt echte, eigene Seiten wie
    # /cart/, mit denselben Vorteilen (direkt aufrufbar, teilbar, echter
    # Verlaufseintrag). Das Umschalten dorthin bleibt trotzdem schnell/ohne
    # Neuladen, weil app.js beim Klick per pushState navigiert (siehe
    # showSwipe()/showChaos()/showOutfit() in assets/app.js) - ein
    # Direktaufruf/Reload rendert dieselbe Seite ganz normal serverseitig.
    "match": {"de": "Match", "en": "Match", "fr": "Match"},
    "chaos": {"de": "Universum", "en": "Universe", "fr": "Univers"},
    "baukasten": {"de": "Outfit-Baukasten", "en": "Outfit Builder", "fr": "Configurateur de tenues"},
    # Eigene Kategorie statt nur ein Button auf jeder Archiv-Kachel (frueher):
    # /mieten/ zeigt den Katalog wie das normale Archiv, aber mit
    # "Anfragen"-Button pro Stueck (RENTAL_CATALOG_MODE in assets/app.js)
    # und einer Einleitung inkl. Konditionen (MIETEN_INTRO_HTML oben) - nicht
    # mehr nur fuer Shooting/Musikvideo, sondern breiter (Film/Theater,
    # Redaktion, Event, privater Anlass).
    "mieten": {"de": "Mieten & Ausleihen", "en": "Rent & Borrow", "fr": "Location"},
}

# Impressum, AGB und Datenschutz muessen Name und ladungsfaehige Anschrift
# nennen (§ 5 DDG, Widerrufsbelehrung, Art. 13 DSGVO). Sie bleiben vollstaendig
# und von jeder Seite verlinkt, stehen aber nicht im Suchindex und nicht in der
# Sitemap - wer den Namen des Inhabers googelt, soll nicht bei seiner
# Wohnadresse landen (Wunsch des Inhabers, 27.09.2026).
PRIVATE_LEGAL_PAGES = {"impressum", "agb", "datenschutz"}

# Diese drei zeigen exakt denselben Katalog wie die Archiv-Startseite, nur
# in einer anderen Ansicht/Interaktionsform - fuer Suchmaschinen ist die
# Startseite die kanonische Quelle dieser Produktdaten (dieselbe Logik wie
# bei ItemList-JSON-LD, das ebenfalls nur auf der Startseite steht).
CATALOG_VARIANT_SLUGS = {"match", "chaos", "baukasten", "mieten"}

# ---------------------------------------------------------------------------
# Mehrsprachigkeit: echte eigene URLs pro Sprache (/, /en/, /fr/) statt nur
# eines JS-Umschalters auf derselben Adresse - Voraussetzung dafuer, dass
# hreflang-Angaben ueberhaupt zulaessig sind (Google verlangt dafuer
# unterschiedliche URLs, nicht nur unterschiedlichen Client-Zustand).
# Deutsch bleibt an der Wurzel (kein "/de/"-Praefix) und ist zugleich der
# hreflang="x-default".
# ---------------------------------------------------------------------------
LANGS = ["de", "en", "fr"]


def lang_home(lang):
    return "/" if lang == "de" else "/" + lang + "/"


CATEGORY_TR = {
    "Jackets": {"de": "Jacken", "en": "Jackets", "fr": "Vestes"},
    "Coats": {"de": "Mäntel", "en": "Coats", "fr": "Manteaux"},
    "Tops": {"de": "Tops", "en": "Tops", "fr": "Hauts"},
    "Shirts": {"de": "Hemden/Shirts", "en": "Shirts", "fr": "Chemises/T-shirts"},
    "Knitwear": {"de": "Strickwaren", "en": "Knitwear", "fr": "Maille"},
    "Pants": {"de": "Hosen", "en": "Pants", "fr": "Pantalons"},
    "Skirts": {"de": "Röcke", "en": "Skirts", "fr": "Jupes"},
    "Dresses": {"de": "Kleider", "en": "Dresses", "fr": "Robes"},
    "Shoes": {"de": "Schuhe", "en": "Shoes", "fr": "Chaussures"},
    "Accessories": {"de": "Accessoires", "en": "Accessories", "fr": "Accessoires"},
    "Objects": {"de": "Objekte", "en": "Objects", "fr": "Objets"},
}
CONDITION_TR = {
    "Repariert": {"de": "Repariert", "en": "Repaired", "fr": "Réparé"},
    "Mit Defekt": {"de": "Mit Defekt", "en": "With defect", "fr": "Avec défaut"},
    "Gut": {"de": "Gut", "en": "Good", "fr": "Bon"},
    "Sehr gut": {"de": "Sehr gut", "en": "Very good", "fr": "Très bon"},
    "Zufriedenstellend": {"de": "Zufriedenstellend", "en": "Satisfactory", "fr": "Satisfaisant"},
}
SIZE_TR = {
    "Einheitsgröße": {"de": "Einheitsgröße", "en": "One size", "fr": "Taille unique"},
    "verstellbar": {"de": "verstellbar", "en": "adjustable", "fr": "réglable"},
    "Größenverstellbar": {"de": "verstellbar", "en": "adjustable", "fr": "réglable"},
    "Kindergröße L": {"de": "Kindergröße L", "en": "Kids' size L", "fr": "Taille enfant L"},
    "Sonstige": {"de": "Sonstige", "en": "Other", "fr": "Autre"},
}


def _tr(table, key, lang):
    entry = table.get(key)
    if not entry:
        return key or ""
    return entry.get(lang) or entry.get("de") or ""


def cat_tr(cat, lang):
    return _tr(CATEGORY_TR, cat, lang)


def cond_tr(cond, lang):
    return _tr(CONDITION_TR, cond, lang)


def size_tr(size, lang):
    return _tr(SIZE_TR, size, lang)


META_PHRASES = {
    "de": {
        "sold": "{name} – bereits verkauft, Teil des kuratierten Disorder119-Archivs für Designer- und Vintage-Mode.",
        "size_label": "Größe", "condition_label": "Zustand", "no_brand": "Ohne Marke",
        "price_on_request": "Preis auf Anfrage",
        "tail_suffix": ". Aus dem kuratierten Second-Hand-Archiv von Disorder119.",
        "auto_suffix": ". Aus dem kuratierten Archiv von Disorder119.",
        "home_title": "Designer Second Hand & Vintage Mode | Disorder119",
        "home_desc": "Vintage Archive Shop für Designer-Mode aus zweiter Hand: Prada, Dior, Jean Paul Gaultier, Yves Saint Laurent, Y-3 und mehr. Jedes Teil nur 1× verfügbar, individuell fotografiert.",
    },
    "en": {
        "sold": "{name} – already sold, part of the curated Disorder119 archive for designer and vintage fashion.",
        "size_label": "Size", "condition_label": "Condition", "no_brand": "No brand",
        "price_on_request": "Price on request",
        "tail_suffix": ". From the curated second-hand archive of Disorder119.",
        "auto_suffix": ". From the curated archive of Disorder119.",
        "home_title": "Pre-Owned Designer & Vintage Fashion | Disorder119",
        "home_desc": "Vintage archive shop for pre-owned designer fashion: Prada, Dior, Jean Paul Gaultier, Yves Saint Laurent, Y-3 and more. Each piece available only once, individually photographed.",
    },
    "fr": {
        "sold": "{name} – déjà vendu, fait partie de l'archive sélectionnée Disorder119 pour la mode de créateurs et vintage.",
        "size_label": "Taille", "condition_label": "État", "no_brand": "Sans marque",
        "price_on_request": "Prix sur demande",
        "tail_suffix": ". Issu de l'archive seconde main sélectionnée de Disorder119.",
        "auto_suffix": ". Issu de l'archive sélectionnée de Disorder119.",
        "home_title": "Mode Designer Seconde Main & Vintage | Disorder119",
        "home_desc": "Vintage archive shop de mode de créateurs de seconde main : Prada, Dior, Jean Paul Gaultier, Yves Saint Laurent, Y-3 et plus. Chaque pièce disponible une seule fois, photographiée individuellement.",
    },
}

SPECIAL_META_DESCRIPTIONS = {
    "ueber-uns": {
        "de": "Über Disorder119: unabhängig kuratiertes Archiv für Designer-, Vintage- und Contemporary-Mode aus zweiter Hand.",
        "en": "About Disorder119: an independently curated archive of pre-owned designer, vintage and contemporary fashion.",
        "fr": "À propos de Disorder119 : archive indépendante et sélectionnée de mode designer, vintage et contemporaine de seconde main.",
    },
    "faq": {
        "de": "Antworten zu Bestellung, Zustand, Authentizität, Versand, Widerruf und dem Designer-Second-Hand-Archiv von Disorder119.",
        "en": "Answers about ordering, condition, authenticity, shipping, returns and the Disorder119 pre-owned designer archive.",
        "fr": "Réponses sur les commandes, l’état, l’authenticité, l’expédition, les retours et l’archive designer seconde main Disorder119.",
    },
    "mieten": {
        "de": "Designer- und Vintage-Mode von Disorder119 für Shootings, Film, Theater, Events und private Anlässe mieten oder ausleihen.",
        "en": "Rent or borrow designer and vintage fashion from Disorder119 for shoots, film, theatre, events and private occasions.",
        "fr": "Louez des pièces designer et vintage Disorder119 pour shootings, film, théâtre, événements et occasions privées.",
    },
    "impressum": {
        "de": "Impressum und Anbieterinformationen von Disorder119.",
        "en": "Legal notice and provider information for Disorder119.",
        "fr": "Mentions légales et informations sur Disorder119.",
    },
    "agb": {
        "de": "Allgemeine Geschäftsbedingungen von Disorder119 für Bestellungen und Käufe.",
        "en": "Terms and conditions for orders and purchases from Disorder119.",
        "fr": "Conditions générales applicables aux commandes et achats chez Disorder119.",
    },
    "datenschutz": {
        "de": "Datenschutzhinweise von Disorder119 zur Verarbeitung personenbezogener Daten.",
        "en": "Disorder119 privacy information on the processing of personal data.",
        "fr": "Politique de confidentialité Disorder119 concernant le traitement des données personnelles.",
    },
}

OG_LOCALES = {"de": "de_DE", "en": "en_US", "fr": "fr_FR"}

LEGAL_CONTENT_HTML = json.loads((BASE / "config/legal-content.json").read_text(encoding="utf-8"))["legal"]

INFO_CONTENT_HTML = {
    "aboutHtml": {
        "de": '<h2>Über Disorder119</h2><p>DISORDER119 ist ein unabhängig geführtes, kuratiertes Archiv für ausgewählte Designer-, Vintage- und Contemporary-Pieces mit Fokus auf Qualität, Authentizität und Zeitlosigkeit.</p><h3>Auswahl &amp; Dokumentation</h3><p>Jedes angebotene Stück wird einzeln ausgewählt, fotografiert und beschrieben. Da es sich überwiegend um gebrauchte Teile handelt, werden Zustand und erkennbare Besonderheiten nach bestem Wissen dokumentiert. Wenn zu einem Artikel Angaben fehlen oder du zusätzliche Detailfotos oder Maße brauchst, klären wir das vor dem Kauf.</p><h3>Transparent einkaufen</h3><p>Disorder119 ist ein Einzelunternehmen aus Deutschland. Anbieterangaben, Widerrufsbelehrung, Gewährleistungsinformationen und Datenschutz findest du jederzeit in Impressum, AGB und Datenschutz.</p>',
        "en": '<h2>About Disorder119</h2><p>DISORDER119 is an independently run, curated archive of selected designer, vintage and contemporary pieces with a focus on quality, authenticity and timelessness.</p><h3>Selection &amp; documentation</h3><p>Every listed piece is individually selected, photographed and described. As most pieces are pre-owned, condition and visible characteristics are documented to the best of our knowledge. If information is missing or you need additional detail photos or measurements, we clarify this before purchase.</p><h3>Transparent shopping</h3><p>Disorder119 is a sole proprietorship based in Germany. Seller information, withdrawal instructions, statutory warranty information and privacy details are available at all times in the legal notice, terms and privacy policy.</p>',
        "fr": '<h2>À propos de Disorder119</h2><p>DISORDER119 est une archive indépendante et sélectionnée de pièces de créateurs, vintage et contemporaines, axée sur la qualité, l’authenticité et l’intemporalité.</p><h3>Sélection &amp; documentation</h3><p>Chaque pièce proposée est sélectionnée, photographiée et décrite individuellement. La plupart étant des pièces d’occasion, leur état et leurs particularités visibles sont documentés au mieux de notre connaissance. Si une information manque ou si tu souhaites des photos de détail ou des mesures supplémentaires, nous clarifions cela avant l’achat.</p><h3>Achat transparent</h3><p>Disorder119 est une entreprise individuelle basée en Allemagne. Les informations vendeur, le droit de rétractation, les droits de garantie légaux et les informations de confidentialité sont disponibles à tout moment dans les mentions légales, les CGV et la politique de confidentialité.</p>',
    },
    "faqHtml": {
        "de": '<h2>FAQ</h2><h3>Wie oft gibt es einen Artikel?</h3><p>Jeder Artikel ist nur 1× verfügbar. Nach dem Verkauf kann er deshalb nicht erneut bestellt werden.</p><h3>Wie funktioniert eine Bestellung?</h3><p>Lege verfügbare Artikel in den Warenkorb und sende die Bestellanfrage über die angebotene Kontaktmöglichkeit. Die Anfrage ist zunächst unverbindlich. Verfügbarkeit, Gesamtpreis, Zahlungsart und Versand werden bestätigt; erst mit dieser Bestätigung kommt der Kaufvertrag zustande.</p><h3>Was kostet der Versand?</h3><p>Das hängt von Paketgröße und Versandart ab: Standard ist der günstigste Paketdienst mit Lieferung an die Haustür (meist 2 Werktage), Express kommt in der Regel am nächsten Werktag, soweit angeboten. Shirts, Tops und Accessoires gehen im kleinen Paket, Jacken, Hosen, Kleider und Schuhe im mittleren, Mäntel, Stiefel oder mehrere Teile im großen. Den genauen Betrag siehst du im Warenkorb und vor dem Kaufknopf. Versand ins Ausland und Abholung klären wir individuell.</p><h3>Sind die Artikel neu?</h3><p>In der Regel nicht. Disorder119 ist ein Designer-, Vintage- und Second-Hand-Archiv. Zustand und erkennbare Besonderheiten werden nach bestem Wissen in den Produktangaben beschrieben.</p><h3>Was ist, wenn Angaben wie Größe, Zustand oder Maße fehlen?</h3><p>Dann solltest du vor dem Kauf nachfragen. Zusätzliche Maße, Detailfotos und produktbezogene Informationen können vor Vertragsabschluss geklärt werden.</p><h3>Wie wird mit Authentizität umgegangen?</h3><p>Authentizität ist Teil des Auswahlfokus von Disorder119. Eine Prüfung oder Zertifizierung durch den jeweiligen Markenhersteller oder einen externen Authentifizierungsdienst wird jedoch nur dann zugesichert, wenn dies beim konkreten Artikel ausdrücklich angegeben ist. Bei Fragen können zusätzliche Detailfotos angefragt werden.</p><h3>Kann ich widerrufen und welche Gewährleistung gilt?</h3><p>Für Verbraucher:innen gilt das gesetzliche 14-tägige Widerrufsrecht. Am einfachsten widerrufst du über <a href="/widerruf/">Vertrag widerrufen</a> – du bekommst sofort eine Eingangsbestätigung per E-Mail und die Anleitung zur Rücksendung. Außerdem gelten die gesetzlichen Gewährleistungsrechte. Die vollständigen Bedingungen und die Widerrufsbelehrung findest du in den AGB.</p><h3>Wie werden meine Daten behandelt?</h3><p>Die Website verwendet keine Analyse-, Marketing- oder Tracking-Cookies. Warenkorb und Outfit-Baukasten werden lokal im Browser gespeichert. Details findest du in der Datenschutzerklärung.</p><h3>Warum bleiben verkaufte Artikel sichtbar?</h3><p>Verkaufte Pieces bleiben als Teil des DISORDER119-Archivs sichtbar und sind eindeutig als verkauft gekennzeichnet.</p>',
        "en": '<h2>FAQ</h2><h3>How many of each item are available?</h3><p>Each item is available only once, so it cannot be ordered again once sold.</p><h3>How do orders work?</h3><p>Add available pieces to the cart and send an order enquiry through the available contact method. The enquiry is initially non-binding. Availability, total price, payment method and shipping are confirmed; the purchase contract is only formed with that confirmation.</p><h3>What does shipping cost?</h3><p>It depends on the parcel size and the service: standard is the cheapest carrier with home delivery (usually 2 working days), express usually arrives the next working day where offered. Shirts, tops and accessories go in a small parcel, jackets, trousers, dresses and shoes in a medium one, coats, boots or several pieces in a large one. You see the exact amount in the cart and before the buy button. International shipping and pickup are arranged individually.</p><h3>Are the items new?</h3><p>Usually not. Disorder119 is a designer, vintage and second-hand archive. Condition and visible characteristics are described in the product information to the best of our knowledge.</p><h3>What if size, condition or measurements are missing?</h3><p>Please ask before purchasing. Additional measurements, detail photos and product-specific information can be clarified before the contract is concluded.</p><h3>How is authenticity handled?</h3><p>Authenticity is part of Disorder119’s selection focus. Authentication or certification by the respective brand or an external authentication service is only promised when this is explicitly stated for the specific item. Additional detail photos can be requested if needed.</p><h3>Can I withdraw and what warranty applies?</h3><p>Consumers have the statutory 14-day right of withdrawal. The easiest way is <a href="/en/widerruf/">Withdraw from contract here</a> – you immediately receive an acknowledgement of receipt by email and the return instructions. Statutory warranty rights also apply. Full terms and withdrawal instructions are available in the terms and conditions.</p><h3>How is my data handled?</h3><p>The website does not use analytics, marketing or tracking cookies. The cart and outfit builder are stored locally in your browser. See the privacy policy for details.</p><h3>Why do sold pieces remain visible?</h3><p>Sold pieces remain visible as part of the DISORDER119 archive and are clearly marked as sold.</p>',
        "fr": '<h2>FAQ</h2><h3>Combien d’exemplaires de chaque article sont disponibles ?</h3><p>Chaque article n’est disponible qu’une seule fois ; une fois vendu, il ne peut donc pas être commandé une seconde fois.</p><h3>Comment commander ?</h3><p>Ajoute les articles disponibles au panier et envoie une demande de commande via le moyen de contact proposé. La demande est d’abord sans engagement. La disponibilité, le prix total, le mode de paiement et l’expédition sont confirmés ; le contrat de vente n’est conclu qu’avec cette confirmation.</p><h3>Combien coûte la livraison ?</h3><p>Cela dépend de la taille du colis et du mode d\'envoi : le standard est le transporteur le moins cher avec livraison à domicile (généralement 2 jours ouvrés), l\'express arrive en général le jour ouvré suivant, si proposé. T-shirts, tops et accessoires partent en petit colis, vestes, pantalons, robes et chaussures en colis moyen, manteaux, bottes ou plusieurs pièces en grand colis. Le montant exact est indiqué dans le panier et avant le bouton d\'achat. Les envois à l\'étranger et le retrait sur place sont convenus individuellement.</p><h3>Les articles sont-ils neufs ?</h3><p>En général non. Disorder119 est une archive de créateurs, vintage et seconde main. L’état et les particularités visibles sont décrits au mieux de notre connaissance dans les informations produit.</p><h3>Que faire si la taille, l’état ou les mesures manquent ?</h3><p>Merci de demander avant l’achat. Des mesures, photos de détail et informations spécifiques supplémentaires peuvent être clarifiées avant la conclusion du contrat.</p><h3>Comment l’authenticité est-elle traitée ?</h3><p>L’authenticité fait partie des critères de sélection de Disorder119. Une authentification ou certification par la marque concernée ou un service externe n’est toutefois garantie que si cela est expressément indiqué pour l’article concerné. Des photos de détail supplémentaires peuvent être demandées.</p><h3>Puis-je me rétracter et quelle garantie s’applique ?</h3><p>Les consommateurs disposent du droit légal de rétractation de 14 jours. Le plus simple : <a href="/fr/widerruf/">Se rétracter du contrat ici</a> – tu reçois immédiatement un accusé de réception par e-mail et les instructions de retour. Les droits de garantie légaux s’appliquent également. Les conditions complètes et les informations de rétractation figurent dans les CGV.</p><h3>Comment mes données sont-elles traitées ?</h3><p>Le site n’utilise aucun cookie d’analyse, de marketing ou de suivi. Le panier et le configurateur de tenues sont enregistrés localement dans le navigateur. Consulte la politique de confidentialité pour les détails.</p><h3>Pourquoi les articles vendus restent-ils visibles ?</h3><p>Les pièces vendues restent visibles dans l’archive DISORDER119 et sont clairement indiquées comme vendues.</p>',
    },
}

INFO_CONTENT_HTML["faqHtml"] = json.loads((BASE / "config/legal-content.json").read_text(encoding="utf-8"))["faq"]

MIETEN_INTRO_HTML = {
    "de": (
        "<h2>Mieten &amp; Ausleihen</h2>"
        "<p>Jedes verfügbare Stück im Archiv kann auch geliehen statt gekauft werden — "
        "für Shootings, Musikvideos, Film- und Theaterproduktionen, redaktionelle Strecken, "
        "Events oder private Anlässe. Wähle unten ein Stück und sende eine unverbindliche "
        "Anfrage mit deinem Wunschzeitraum.</p>"
        "<h3>Wie die Miete funktioniert</h3>"
        "<ul>"
        "<li><strong>Mietpreis:</strong> exakt 10&nbsp;% des im Archiv angegebenen Verkaufspreises "
        "pro ausgewähltem Kalendertag. Standardmäßig sind bis zu 7 Miettage auswählbar; Start- und "
        "Rückgabetag zählen jeweils als Miettag.</li>"
        "<li><strong>Kaution:</strong> wird bei Abholung/Versand hinterlegt und nach unbeschädigter, "
        "vollständiger Rückgabe innerhalb von 7 Tagen zurückerstattet.</li>"
        "<li><strong>Reinigung:</strong> normale Gebrauchsspuren und einfache Verschmutzungen sind "
        "im Mietpreis enthalten. Für die professionelle Reinigung nach der Nutzung wird ggf. eine "
        "Reinigungspauschale einbehalten.</li>"
        "<li><strong>Schäden:</strong> Reparable Schäden werden von der Kaution beglichen; bei nicht "
        "behebbaren Schäden oder Verlust wird der aktuelle Archivwert des Stücks fällig.</li>"
        "<li><strong>Zeitraum:</strong> Standard bis zu 4 Tage, längere Zeiträume auf Anfrage möglich.</li>"
        "<li>Alle Angaben sind unverbindlich und werden bei jeder Anfrage individuell bestätigt — "
        "dies ist kein automatisiertes Buchungssystem.</li>"
        "</ul>"
    ),
    "en": (
        "<h2>Rent &amp; Borrow</h2>"
        "<p>Every available piece in the archive can also be rented instead of bought — for shoots, "
        "music videos, film and theatre productions, editorial stories, events or personal occasions. "
        "Pick a piece below and send a non-binding request with your preferred dates.</p>"
        "<h3>How renting works</h3>"
        "<ul>"
        "<li><strong>Rental price:</strong> exactly 10% of the listed archive sale price per selected "
        "calendar day. Up to 7 rental days can be selected as standard; both start and return day count.</li>"
        "<li><strong>Deposit:</strong> collected at pickup/shipping and refunded after undamaged, "
        "complete return within 7 days.</li>"
        "<li><strong>Cleaning:</strong> normal wear and light soiling are included in the rental price. "
        "A cleaning fee may be withheld for professional cleaning after use.</li>"
        "<li><strong>Damage:</strong> repairable damage is settled from the deposit; for damage beyond "
        "repair or loss, the piece's current archive value becomes due.</li>"
        "<li><strong>Duration:</strong> up to 4 days by default, longer periods on request.</li>"
        "<li>All details are non-binding and confirmed individually for every request — this is not an "
        "automated booking system.</li>"
        "</ul>"
    ),
    "fr": (
        "<h2>Location</h2>"
        "<p>Chaque pièce disponible de l'archive peut aussi être louée plutôt qu'achetée — pour des "
        "shootings, clips musicaux, productions de film ou de théâtre, sujets éditoriaux, événements ou "
        "occasions privées. Choisis une pièce ci-dessous et envoie une demande sans engagement avec tes "
        "dates souhaitées.</p>"
        "<h3>Comment fonctionne la location</h3>"
        "<ul>"
        "<li><strong>Prix de location :</strong> exactement 10&nbsp;% du prix de vente indiqué dans "
        "l’archive par jour calendaire sélectionné. Jusqu’à 7 jours de location sont sélectionnables par "
        "défaut ; le premier et le dernier jour comptent chacun comme jour de location.</li>"
        "<li><strong>Caution :</strong> déposée au retrait/à l'envoi et remboursée après un retour complet "
        "et non endommagé sous 7 jours.</li>"
        "<li><strong>Nettoyage :</strong> l'usure normale et les salissures légères sont incluses dans le "
        "prix de location. Des frais de nettoyage professionnel peuvent être retenus après usage.</li>"
        "<li><strong>Dommages :</strong> les dommages réparables sont réglés via la caution ; en cas de "
        "dommage irréparable ou de perte, la valeur actuelle de la pièce dans l'archive est due.</li>"
        "<li><strong>Durée :</strong> 4 jours maximum par défaut, périodes plus longues sur demande.</li>"
        "<li>Toutes les informations sont sans engagement et confirmées individuellement pour chaque "
        "demande — il ne s'agit pas d'un système de réservation automatisé.</li>"
        "</ul>"
    ),
}

LEGAL_EMAIL_PENDING = {
    "de": 'wird nachgereicht, sobald der Shop live geht',
    "en": 'to be added once the shop goes live',
    "fr": 'sera ajoutée dès la mise en ligne de la boutique',
}

SOURCE_ITEMS = json.loads(DATA_PATH.read_text(encoding="utf-8"))
ITEMS = [it for it in SOURCE_ITEMS if not is_internal_product(it)]

# Manche Marken im Rohbestand sind eigentlich Linien/Kollaborationen einer
# anderen Marke und sollen im Shop nicht als eigene Marke gezaehlt/gefiltert
# werden, sondern unter der Hauptmarke laufen. Der Titel behaelt den
# spezifischeren Namen (z.B. "Luna Rossa Sweatjacke"), nur das brand-Feld
# wird hier zentral normalisiert - wirkt dadurch ueberall (Kachel-Filter,
# Menue-Markenliste, "MEHR VON ..."-Vorschlaege, Markenzaehler im Header).
BRAND_ALIASES = {
    "Luna Rossa": "Prada",
    "Maison Margiela x H&M": "Maison Margiela",
    "Dior Homme": "Dior",
    "MM6 Maison Margiela": "Maison Margiela",
}
for _it in ITEMS:
    _alias = BRAND_ALIASES.get(_it.get("brand") or "")
    if _alias:
        _it["brand"] = _alias
    # Keine "Einzelstück"-Behauptungen im Shop (nur im Speicher, data/items.json bleibt).
    for _feld in ("desc", "desc_de", "desc_en", "desc_fr"):
        if isinstance(_it.get(_feld), str):
            _it[_feld] = beschreibung.ohne_unikat_saetze(_it[_feld])

BY_ID = {it["id"]: it for it in ITEMS}


def esc(s):
    return html.escape(s or "", quote=True)


def fmt_price_de(v):
    s = f"{v:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return s + " €"


def item_title(it, lang="de"):
    """Sichtbarer Artikeltitel in der Shop-Sprache, sonst aus data/items.json."""
    if lang == "en":
        return english_title(it)
    if lang == "fr":
        return french_title(it)
    return it.get("title") or ""


def item_description(it, lang):
    """Eigener Beschreibungstext der Sprache; im EN-Shop ohne deutsche
    Titel-/Farbreste (english_description)."""
    text = {"de": it.get("desc_de") or it.get("desc"), "en": it.get("desc_en"), "fr": it.get("desc_fr")}[lang]
    if lang == "en" and text:
        return english_description(it, text)
    return french_description(it, text) if lang == "fr" and text else text


def item_color(it, lang="de"):
    farbe = it.get("color") or ""
    if lang == "en":
        return farbe_en(farbe) or farbe
    return french_color(farbe) if lang == "fr" else farbe


def display_name(it, lang="de"):
    brand = it.get("brand") or ""
    title = it.get("title") or ""
    # Eigenstaendig fuer Deutsch: shop-worker/commerce-core.test.mjs fuehrt
    # genau diese Funktion ohne den Rest des Moduls aus.
    if lang in {"en", "fr"}:
        title = item_title(it, lang)
    # Steht die Marke schon irgendwo im Titel - etwa hinter einer Linie wie
    # "MM6 Maison Margiela" oder "Pierre Balmain" -, wird sie nicht noch
    # einmal vorangestellt. Sonst entstand "Maison Margiela MM6 Maison
    # Margiela Top".
    if brand and re.search(r"(?<!\w)" + re.escape(brand) + r"(?!\w)", title, re.I):
        return title
    return (brand + " " + title).strip()


def product_metadata_name(it, lang):
    """Disambiguate search metadata while leaving the visible H1 unchanged."""
    name = display_name(it, lang)
    peers = [other for other in ITEMS if other.get("public_status") != "DRAFT"
             and display_name(other, lang).casefold() == name.casefold()]
    return distinct_metadata_name(name, it, peers, lang, item_color(it, lang))


def title_size(it, lang):
    """Groesse fuer den Seitentitel - nur Konfektionsgroessen, keine Masse
    wie "ca. 28 x 18 x 15.5 cm" und nichts Unbekanntes."""
    raw = str(it.get("size") or "").strip()
    if not raw or it.get("size_normalized") in ("Dimensions", "Unknown", None):
        return ""
    if "cm" in raw.lower() or len(raw) > 14:
        return ""
    return size_tr(raw, lang)


def meta_description(it, lang):
    ph = META_PHRASES[lang]
    cat = cat_tr(it.get("category") or "", lang)
    name = product_metadata_name(it, lang)
    if it.get("public_status") == "SOLD":
        return ph["sold"].format(name=name)
    tail = []
    if cat:
        tail.append(cat)
    metadata_size = {"de": "Gr.", "en": "Size", "fr": "Taille"}[lang] + " " + str(it.get("size") or "")
    if it.get("size") and metadata_size.casefold() not in name.casefold():
        tail.append(ph["size_label"] + " " + size_tr(it["size"], lang))
    tail_str = ", ".join(tail)
    prefix = (name + " – " + tail_str) if tail_str else name
    eigener_text = item_description(it, lang)
    return compose_description(prefix, eigener_text, ph["tail_suffix"], name)


def auto_description(it, lang):
    ph = META_PHRASES[lang]
    facts = []
    if it.get("category"):
        facts.append(cat_tr(it["category"], lang))
    if it.get("size"):
        facts.append(ph["size_label"] + " " + size_tr(it["size"], lang))
    name = display_name(it, lang)
    tail = (" – " + ", ".join(facts)) if facts else ""
    return name + tail + ph["auto_suffix"]


# ---------------------------------------------------------------------------
# Related items (Task 4 Fix): zwei GETRENNTE Gruppen statt einer vermischten
# Liste - "MORE FROM BRAND" darf ausschliesslich exakt dieselbe Marke zeigen.
# ---------------------------------------------------------------------------
def related_same_brand(it, n=4):
    others = [x for x in ITEMS if x["id"] != it["id"] and x.get("gallery") and x["gallery"][0]
              and x.get("brand") and x.get("brand") == it.get("brand")]
    others.sort(key=lambda x: (x.get("public_status") == "SOLD"))
    return others[:n]


def related_same_category(it, exclude_ids, n=4):
    # "AEHNLICHE ARCHIVSTUECKE": Punktewertung nach Produktart, Bereich,
    # Groesse, Preis, Marke, Farbe (scripts/aehnliche_teile.py) statt der
    # ersten vier derselben Kategorie.
    return aehnliche_teile(it, ITEMS, exclude_ids, n)


def related_card_html(x, lang):
    ph = META_PHRASES[lang]
    sold = x.get("public_status") == "SOLD"
    if sold:
        price_html = '<span class="related-card__sold">SOLD</span>'
        price_line = ""
    else:
        price_html = ""
        price_line = (
            '<span class="related-card__price">' + fmt_price_de(x["price"]) + "</span>"
            if x.get("price", 0) > 0
            else '<span class="related-card__price" data-price-on-request>' + esc(ph["price_on_request"]) + '</span>'
        )
    href = lang_home(lang) + "artikel/" + str(x.get("url_slug", x["id"])) + "/"
    return (
        '<a class="related-card" href="' + href + '">'
        '<div class="related-card__frame">'
        # Die Karte zeigt das Bild in einem 3:4-Rahmen von rund 140-200 px
        # Breite. Dafuer das volle Galeriebild (bis 2400 px, bis 2 MiB) zu
        # laden kostete auf der gemessenen Produktseite 915 KB fuer zwei
        # briefmarkengrosse Kacheln - mehr als das Dreifache des eigentlichen
        # Hauptbilds - und verzoegerte dessen Ladestart um 1892 ms. Das
        # ohnehin vorhandene Vorschaubild (220x293) hat genau die richtige
        # Groesse. width/height reservieren zusaetzlich den Platz.
        '<img src="/' + esc(card_image(x)) + '" alt="' + esc(display_name(x, lang)) + '" loading="lazy" decoding="async" fetchpriority="low" width="220" height="293" />' +
        (price_html if sold else "") +
        "</div>"
        '<span class="related-card__brand">' + esc(x.get("brand") or ph["no_brand"]) + "</span>"
        '<span class="related-card__title">' + esc(item_title(x, lang)) + "</span>" +
        price_line +
        "</a>"
    )


def related_sections_html(it, lang):
    brand_items = related_same_brand(it)
    exclude = {it["id"]} | {b["id"] for b in brand_items}
    cat_items = related_same_category(it, exclude)
    labels = {
        "de": {"brand": "MEHR VON {brand}", "category": "ÄHNLICHE ARCHIVSTÜCKE"},
        "en": {"brand": "MORE FROM {brand}", "category": "SIMILAR ARCHIVE PIECES"},
        "fr": {"brand": "PLUS DE {brand}", "category": "PIÈCES D’ARCHIVE SIMILAIRES"},
    }[lang]
    parts = []
    if brand_items:
        parts.append(
            '<div class="related"><h2 class="related__title" data-related-heading="brand">'
            + esc(labels["brand"].format(brand=(it.get("brand") or "").upper())) + "</h2>"
            '<div class="related__grid">' + "".join(related_card_html(x, lang) for x in brand_items) + "</div></div>"
        )
    if cat_items:
        parts.append(
            '<div class="related"><h2 class="related__title" data-related-heading="category">'
            + esc(labels["category"]) + "</h2>"
            '<div class="related__grid">' + "".join(related_card_html(x, lang) for x in cat_items) + "</div></div>"
        )
    return "".join(parts)


def facts_html(it, lang):
    labels = {
        "de": {"category": "Kategorie", "size": "Größe", "color": "Farbe", "condition": "Zustand", "article": "Artikelnummer"},
        "en": {"category": "Category", "size": "Size", "color": "Colour", "condition": "Condition", "article": "Article number"},
        "fr": {"category": "Catégorie", "size": "Taille", "color": "Couleur", "condition": "État", "article": "Numéro d’article"},
    }[lang]
    facts = []
    if it.get("category"):
        facts.append(('factCategory', labels["category"], "factCategoryValue", cat_tr(it["category"], lang)))
    if it.get("size"):
        facts.append(('factSize', labels["size"], "factSizeValue", size_tr(it["size"], lang)))
    if it.get("color"):
        facts.append(('factColor', labels["color"], None, item_color(it, lang)))
    out = []
    for i18n_key, label, value_id, value in facts:
        value_attr = f' id="{value_id}"' if value_id else ""
        out.append(
            '<div><div class="fact__label" data-i18n="' + i18n_key + '">' + esc(label) + "</div>"
            '<div class="fact__value"' + value_attr + ">" + esc(value) + "</div></div>"
        )
    # Interne Artikelnummern bleiben in ARTICLE_ITEM/Anfragen erhalten,
    # werden aber nicht als sichtbarer Produkt-Fakt an Kundschaft ausgegeben.
    return "".join(out)


# Texte der Produktseite, die assets/article.js nach dem Start ueber
# data-i18n setzt (I18N dort). Sie stehen schon im ausgelieferten HTML in der
# Seitensprache: Vorher zeigte /en/ bis zum Skriptstart - und ganz ohne
# Skript - "In den Warenkorb" und "Jetzt kaufen". Wortlaut wie in article.js,
# damit beim Start nichts springt; Deutsch ist unveraendert.
ARTIKEL_UI = {
    "de": {
        "langGroupAria": "Sprache wählen", "backToArchive": "← Zum Archiv", "cartLink": "Shopping Bag",
        "prevPhotoAria": "Vorheriges Foto", "nextPhotoAria": "Nächstes Foto", "closeAria": "Schließen",
        "priceOnRequest": "Preis auf Anfrage", "priceEstimatedPrefix": "ca. ", "priceEstimatedBadge": "Preis wird geprüft",
        "soldNote": "Dieses Stück ist bereits verkauft und bleibt als Teil des Disorder119-Archivs sichtbar.",
        "addToCart": "In den Shopping Bag", "buyNow": "Jetzt kaufen",
        "inquireWhatsapp": "Anfrage per WhatsApp", "inquireEmail": "Anfrage per E-Mail",
        "configWarning": "Shop-Kontakt noch nicht eingerichtet: WhatsApp-Nummer oder E-Mail-Adresse fehlen in SHOP_CONFIG (index.html).",
        "footerNote": "Disorder119 · Kuratiertes Archiv für Designer-, Vintage- und Contemporary-Mode. Jedes Stück wird einzeln ausgewählt, fotografiert und beschrieben.",
        "footerFullArchive": "Zum vollständigen Archiv", "noBrand": "Ohne Marke",
    },
    "en": {
        "langGroupAria": "Choose language", "backToArchive": "← To the archive", "cartLink": "Shopping Bag",
        "prevPhotoAria": "Previous photo", "nextPhotoAria": "Next photo", "closeAria": "Close",
        "priceOnRequest": "Price on request", "priceEstimatedPrefix": "approx. ", "priceEstimatedBadge": "Price being confirmed",
        "soldNote": "This piece has already been sold and remains visible as part of the Disorder119 archive.",
        "addToCart": "Add to Shopping Bag", "buyNow": "Buy now",
        "inquireWhatsapp": "Enquire via WhatsApp", "inquireEmail": "Enquire via e-mail",
        "configWarning": "Shop contact not set up yet: WhatsApp number or e-mail address missing in SHOP_CONFIG (index.html).",
        "footerNote": "Disorder119 · Curated archive for designer, vintage and contemporary fashion. Every piece is individually selected, photographed and described.",
        "footerFullArchive": "To the full archive", "noBrand": "No brand",
    },
    "fr": {
        "langGroupAria": "Choisir la langue", "backToArchive": "← Vers l'archive", "cartLink": "Shopping Bag",
        "prevPhotoAria": "Photo précédente", "nextPhotoAria": "Photo suivante", "closeAria": "Fermer",
        "priceOnRequest": "Prix sur demande", "priceEstimatedPrefix": "env. ", "priceEstimatedBadge": "Prix en cours de vérification",
        "soldNote": "Cette pièce est déjà vendue et reste visible comme partie de l'archive Disorder119.",
        "addToCart": "Ajouter au Shopping Bag", "buyNow": "Acheter",
        "inquireWhatsapp": "Demande par WhatsApp", "inquireEmail": "Demande par e-mail",
        "configWarning": "Le contact de la boutique n'est pas encore configuré : numéro WhatsApp ou e-mail manquant dans SHOP_CONFIG (index.html).",
        "footerNote": "Disorder119 · Archive sélectionnée pour la mode de créateurs, vintage et contemporaine. Chaque pièce est choisie, photographiée et décrite individuellement.",
        "footerFullArchive": "Vers l'archive complète", "noBrand": "Sans marque",
    },
}


def ui(lang, key):
    return ARTIKEL_UI.get(lang, ARTIKEL_UI["de"])[key]


def price_block_html(it, lang="de"):
    sold = it.get("public_status") == "SOLD"
    if sold:
        return '<div class="info__badge info__badge--sold">SOLD — DISORDER119 ARCHIVE</div>'
    if it.get("price_estimated"):
        return (
            '<div class="info__price">' + esc(ui(lang, "priceEstimatedPrefix")) + fmt_price_de(it["price"]) + "</div>"
            '<div class="info__badge info__badge--estimate">' + esc(ui(lang, "priceEstimatedBadge")) + "</div>"
        )
    if it.get("price", 0) > 0:
        return '<div class="info__price">' + fmt_price_de(it["price"]) + "</div>"
    return '<div class="info__price">' + esc(ui(lang, "priceOnRequest")) + "</div>"


PAYPAL_VORSCHAU_TEXT = {
    "de": ("Bald verfügbar", "Bezahlen mit PayPal – bald verfügbar"),
    "en": ("Coming soon", "Pay with PayPal – coming soon"),
    "fr": ("Bientôt disponible", "Payer avec PayPal – bientôt disponible"),
}


def paypal_vorschau_html(lang):
    """PAYPAL_VORSCHAU: PayPal schon sichtbar zeigen. Sobald features.paypalCheckout
    mit Client-ID und Worker-URL aktiv ist, rendert article.js den echten Button."""
    tag, aria = PAYPAL_VORSCHAU_TEXT.get(lang, PAYPAL_VORSCHAU_TEXT["de"])
    return (
        '<div class="paypal-soon" role="note" aria-label="' + esc(aria) + '" data-i18n-aria="paypalSoonAria">'
        '<span class="paypal-soon__mark" aria-hidden="true"><i>Pay</i><i>Pal</i></span>'
        '<span class="paypal-soon__tag" data-i18n="paypalSoon">' + esc(tag) + "</span></div>"
    )


_VERSANDKOSTENFREI_AB = []


def versandkostenfrei_ab_cents():
    """Ab welchem Warenwert (Cent) der Shop den guenstigsten Standard
    uebernimmt - config/shop-config.json versand.versandkostenfrei, sonst None.
    Dieselbe Zahl rechnet der Worker (shop-worker/versand-config.js)."""
    if not _VERSANDKOSTENFREI_AB:
        roh = json.loads(SHOP_CONFIG_PATH.read_text(encoding="utf-8")).get("versand") or {}
        wert = (roh.get("versandkostenfrei") or {}).get("abCents")
        _VERSANDKOSTENFREI_AB.append(wert if isinstance(wert, int) and wert > 0 else None)
    return _VERSANDKOSTENFREI_AB[0]


def euro_text(cents, lang):
    betrag = f"{cents / 100:.2f}"
    return "€" + betrag if lang == "en" else betrag.replace(".", ",") + " €"


def cta_html(it, shop_config, home, lang):
    sold = it.get("public_status") == "SOLD"
    if sold:
        return '<p class="info__note" id="soldNote">' + esc(ui(lang, "soldNote")) + '</p>'
    has_price = it.get("price", 0) > 0
    paypal_ready = (
        bool((shop_config.get("features") or {}).get("paypalCheckout"))
        and bool(shop_config.get("paypalClientId"))
        and bool(shop_config.get("shopWorkerUrl"))
    )
    parts = ['<div class="info__cta">']
    if has_price:
        parts.append('<button type="button" class="btn" id="addToCartBtn" data-i18n="addToCart">' + esc(ui(lang, "addToCart")) + '</button>')
    if has_price and not paypal_ready:
        parts.append(paypal_vorschau_html(lang))
    if has_price and paypal_ready:
        # Gekauft wird in der Kasse (/kasse/?artikel=<id>): Lieferadresse mit
        # Vorschlaegen, Versandart und PayPal - derselbe Weg wie fuer mehrere
        # Stuecke aus dem Warenkorb (build_checkout_pages, assets/kasse.js).
        parts.append('<a class="btn btn--buy" id="buyNowBtn" href="' + home + 'kasse/?artikel=' + str(it["id"]) + '" data-i18n="buyNow">' + esc(ui(lang, "buyNow")) + '</a>')
    # Kundennachricht und Anfrage per WhatsApp/E-Mail nur noch, wenn online
    # nicht bezahlt werden kann (Inhaber 08.10.2026: Produktseite ohne
    # Anfrage-Knoepfe; Warenkorb und Kontakt bleiben).
    anfrage_noetig = not (has_price and paypal_ready)
    if anfrage_noetig and (shop_config.get("whatsappNumber") or shop_config.get("email")):
        message_copy = {
            "de": ("Kundennachricht", "optional", "Frage, Maße, Versandwunsch …"),
            "en": ("Customer message", "optional", "Question, measurements, shipping request …"),
            "fr": ("Message client", "facultatif", "Question, mesures, souhait de livraison …"),
        }.get(lang, ("Kundennachricht", "optional", "Frage, Maße, Versandwunsch …"))
        parts.append(
            '<label id="articleOrderMessageField" class="article-order-message"><span>'
            + esc(message_copy[0]) + " (" + esc(message_copy[1]) + ")</span>"
            + '<textarea id="articleOrderMessage" maxlength="500" placeholder="'
            + esc(message_copy[2]) + '"></textarea></label>'
        )
    if anfrage_noetig:
        whatsapp_hidden = "" if shop_config.get("whatsappNumber") else ' style="display:none"'
        email_hidden = "" if shop_config.get("email") else ' style="display:none"'
        parts.append('<a class="btn btn--outline" id="inquireWhatsapp" target="_blank" rel="noopener" data-i18n="inquireWhatsapp"' + whatsapp_hidden + '>' + esc(ui(lang, "inquireWhatsapp")) + '</a>')
        parts.append('<a class="btn btn--outline" id="inquireEmail" data-i18n="inquireEmail"' + email_hidden + '>' + esc(ui(lang, "inquireEmail")) + '</a>')
    parts.append("</div>")
    # Kein "Auch mietbar"-Knopf mehr auf jeder Produktseite (Inhaber
    # 08.10.2026): Der Mietbereich /mieten/ bleibt, /mieten/?item=<id>
    # oeffnet die Anfrage weiter direkt fuer ein Stueck (assets/app.js).
    trust_notes = {
        "de": "Nur 1× verfügbar · gesetzliches Widerrufsrecht von 14 Tagen für Verbraucher:innen · gesetzliche Gewährleistungsrechte.",
        "en": "Only 1 available · 14-day statutory withdrawal right for consumers · statutory warranty rights.",
        "fr": "Un seul exemplaire disponible · droit légal de rétractation de 14 jours pour les consommateurs · droits de garantie légaux.",
    }
    # Versandkosten gehoeren vor den Kaufknopf, nicht nur in die AGB (§ 312a
    # BGB, § 6 PAngV). Seit dem Versand ueber Packlink haengen sie an
    # Paketgroesse und Versandart; den genauen Betrag holt assets/article.js
    # live vom Worker und zeigt ihn unter dem Preis und direkt ueber dem
    # Kaufknopf. Hier steht deshalb bewusst keine feste Zahl - ausser der
    # Grenze, ab der der Shop den guenstigsten Standard uebernimmt
    # (config/shop-config.json versand.versandkostenfrei, AGB § 4).
    frei_ab = versandkostenfrei_ab_cents()
    if frei_ab and it.get("price", 0) * 100 >= frei_ab:
        ship_notes = {
            "de": " Versand innerhalb Deutschlands mit DHL kostenlos (auch an Packstation oder Filiale); ab 500 € Warenwert auf Wunsch bis 2.500 € versichert – der genaue Betrag steht vor der Bestellung.",
            "en": " Free DHL shipping within Germany (also to a Packstation or post office); from €500 goods value optionally insured up to €2,500 – the exact amount is shown before you order.",
            "fr": " Livraison DHL gratuite en Allemagne (aussi en Packstation ou bureau de poste) ; dès 500 € d'articles, assurance jusqu’à 2 500 € en option – le montant exact est indiqué avant la commande.",
        }
    elif frei_ab:
        ship_notes = {
            "de": " Zzgl. DHL-Versand je nach Paketgewicht, ab " + euro_text(frei_ab, "de") + " Warenwert kostenlos – der genaue Betrag steht vor der Bestellung.",
            "en": " Plus DHL shipping depending on parcel weight, free from " + euro_text(frei_ab, "en") + " goods value – the exact amount is shown before you order.",
            "fr": " Livraison DHL en sus selon le poids du colis, gratuite dès " + euro_text(frei_ab, "fr") + " d'articles – le montant exact est indiqué avant la commande.",
        }
    else:
        ship_notes = {
            "de": " Zzgl. Versand je nach Paketgröße und Versandart (Standard oder Express) – der genaue Betrag steht vor der Bestellung.",
            "en": " Plus shipping depending on parcel size and service (standard or express) – the exact amount is shown before you order.",
            "fr": " Livraison en sus selon la taille du colis et le mode d'envoi (standard ou express) – le montant exact est indiqué avant la commande.",
        }
    # Liefergebiet (AGB § 4, FAQ "Wohin versendet ihr?"): die Kasse liefert
    # nach Deutschland und in alle EU-Laender (seit 28.10.2026, ohne Zoll),
    # uebriges Europa und USA nur auf Anfrage, sonst nirgends.
    liefergebiet = {
        "de": " In alle EU-Länder liefern wir direkt über die Kasse, ins übrige Europa und in die USA auf Anfrage.",
        "en": " We deliver to every EU country straight through checkout – to the rest of Europe and the USA on request.",
        "fr": " Nous livrons dans tous les pays de l'UE directement via la caisse – ailleurs en Europe et aux États-Unis sur demande.",
    }
    ship_notes = {sprache: text + liefergebiet[sprache] for sprache, text in ship_notes.items()}
    note_text = trust_notes.get(lang, trust_notes["de"]) + ship_notes.get(lang, ship_notes["de"])
    # Mittelpunkte als eigene Elemente: am Handy je Punkt eine Zeile (article.css info__note-trenner).
    note_html = esc(note_text).replace(" · ", '<span class="info__note-trenner"> · </span>')
    parts.append('<p class="info__note">' + note_html + '</p>')
    parts.append(product_data_gap_html(it, lang))
    if not shop_config["whatsappNumber"] and not shop_config["email"]:
        parts.append('<p class="info__config-warning" data-i18n="configWarning">' + esc(ui(lang, "configWarning")) + '</p>')
    return "".join(parts)


def json_ld(it, lang):
    status = it.get("public_status") or "DRAFT"
    sold = status == "SOLD"
    url = SITE_URL.rstrip("/") + lang_home(lang) + "artikel/" + str(it.get("url_slug", it["id"])) + "/"
    desc_field = item_description(it, lang)
    data = {
        "@context": "https://schema.org",
        "@type": "Product",
        "@id": url + "#product",
        "name": display_name(it, lang),
        "url": url,
        "image": [SITE_URL + g for g in it.get("gallery") or []],
        "description": (desc_field or meta_description(it, lang))[:500],
        # Dieselbe ID wie im Merchant-Feed (g:id), damit Google Feed-Eintrag und
        # Produktseite als ein Produkt erkennt.
        "sku": merchant_id(it),
        "brand": {"@type": "Brand", "name": it.get("brand") or "Disorder119"},
        "seller": {"@id": SITE_URL + "#store"},
    }
    if it.get("category"):
        data["category"] = cat_tr(it["category"], lang)
    if it.get("color"):
        data["color"] = item_color(it, lang)
    if it.get("size"):
        data["size"] = size_tr(it["size"], lang)
    if not sold and it.get("price", 0) > 0:
        availability = (
            "https://schema.org/LimitedAvailability"
            if status == "RESERVED"
            else "https://schema.org/InStock"
        )
        data["offers"] = {
            "@type": "Offer",
            "url": data["url"],
            "priceCurrency": "EUR",
            "price": f'{it["price"]:.2f}',
            "availability": availability,
            "itemCondition": "https://schema.org/UsedCondition",
            "seller": {"@id": SITE_URL + "#store"},
            # Laut AGB Abschnitt 6: 14 Tage Widerrufsrecht, die unmittelbaren
            # Kosten der Ruecksendung traegt die Kundin bzw. der Kunde.
            "hasMerchantReturnPolicy": {
                "@type": "MerchantReturnPolicy",
                "applicableCountry": "DE",
                "returnPolicyCategory": "https://schema.org/MerchantReturnFiniteReturnWindow",
                "merchantReturnDays": 14,
                "returnMethod": "https://schema.org/ReturnByMail",
                "returnFees": "https://schema.org/ReturnFeesCustomerResponsibility",
            },
        }
        # shippingDetails nur, wo der Versand sicher kostenlos ist (ab der
        # Grenze aus config/shop-config.json). Darunter haengt der Preis an
        # Paketgroesse und Versandart und kommt live aus der Kasse; eine feste
        # Zahl koennte bei Google anders aussehen als dort.
        frei_ab = versandkostenfrei_ab_cents()
        versand_cents = None
        if frei_ab and it["price"] * 100 >= frei_ab:
            versand_cents = 0
        else:
            # Darunter gilt der feste DHL-Preis nach Gewichtsklasse - dieselbe
            # Zahl wie im Merchant-Feed und in der Kasse (merchant_shipping).
            try:
                from merchant_shipping import merchant_shipping_cents
                versand_cents = merchant_shipping_cents(it, get_shop_config())
            except Exception:
                versand_cents = None
        if versand_cents is not None:
            data["offers"]["shippingDetails"] = {
                "@type": "OfferShippingDetails",
                "shippingRate": {"@type": "MonetaryAmount", "value": f"{versand_cents / 100:.2f}", "currency": "EUR"},
                "shippingDestination": {"@type": "DefinedRegion", "addressCountry": "DE"},
            }
        # Jedes Lieferland der Kasse mit seinem Preis und seiner Laufzeit - dieselben
        # Zahlen wie im Merchant-Feed. Vorher stand hier nur Deutschland: Google legte
        # die /en/- und /fr/-Seiten als Produkte fuer Belgien, Frankreich, Irland usw.
        # an und sperrte sie dort wegen fehlender Versandangaben (Merchant Center 14.11.2026).
        try:
            from merchant_shipping import merchant_shipping_entries
            # dieselbe Datei wie der Merchant-Feed (write_merchant_feed)
            zeilen = merchant_shipping_entries(it, json.loads(SHOP_CONFIG_PATH.read_text(encoding="utf-8")))
        except Exception:
            zeilen = []
        if zeilen:
            def _tage(von, bis):
                return {"@type": "QuantitativeValue", "minValue": von, "maxValue": bis, "unitCode": "DAY"}
            details = []
            # Laender mit gleichem Preis und gleicher Laufzeit in einem Eintrag (haelt die Seite klein).
            gruppen = {}
            for z in zeilen:
                schluessel = (z["cents"], z["min_handling_time"], z["max_handling_time"], z["min_transit_time"], z["max_transit_time"])
                gruppen.setdefault(schluessel, []).append(z)
            for gruppe in gruppen.values():
                z = gruppe[0]
                laender = [x["country"] for x in gruppe]
                eintrag = {
                    "@type": "OfferShippingDetails",
                    "shippingRate": {"@type": "MonetaryAmount", "value": f'{z["cents"] / 100:.2f}', "currency": "EUR"},
                    "shippingDestination": {"@type": "DefinedRegion", "addressCountry": laender[0] if len(laender) == 1 else laender},
                }
                lieferzeit = {"@type": "ShippingDeliveryTime",
                              "handlingTime": _tage(z["min_handling_time"], z["max_handling_time"])}
                if z["min_transit_time"] is not None:
                    lieferzeit["transitTime"] = _tage(z["min_transit_time"], z["max_transit_time"])
                eintrag["deliveryTime"] = lieferzeit
                details.append(eintrag)
            data["offers"]["shippingDetails"] = details
            # Das Widerrufsrecht gilt in jedem Lieferland.
            data["offers"]["hasMerchantReturnPolicy"]["applicableCountry"] = [z["country"] for z in zeilen]
    return json.dumps(data, ensure_ascii=False)


def product_json_ld_tag(it, lang):
    """Product-Auszeichnung als <script>-Tag. Verkaufte Stuecke bekommen keine
    (Inhaber 14.10.2026: verkaufte Teile nicht im Merchant Center und ohne
    Preis). Ohne Angebot meldet die Search Console sonst zudem einen kritischen
    Fehler bei Produkt-Snippets; Google legt aus diesen Seiten so auch keine
    "gefundenen Produkte" mehr an."""
    if (it.get("public_status") or "DRAFT") == "SOLD":
        return ""
    return '<script type="application/ld+json">' + json_ld(it, lang) + "</script>"


def _dieses_modul():
    return sys.modules[__name__]


def marken_link(it, lang):
    """Adresse der Markenseite des Artikels (/marke/<slug>/) - gibt es keine
    (weniger als markenseiten.MIN_TEILE verfuegbare Teile), wie bisher der
    Markenfilter des Archivs."""
    return markenseiten.marken_pfad(_dieses_modul(), it, lang) or (lang_home(lang) + "?brand=" + quote(it.get("brand") or ""))


MARKEN_FUSSLINK_TEXT = {"de": "Marken", "en": "Brands", "fr": "Marques"}


def marken_fusslink(lang):
    """Fusszeilen-Link der Bundle-Seiten zur Markenuebersicht (/marken/). Die
    Kategorie- und Einstiegsseiten (scripts/kategorieseiten.py) verlinkt der Shop
    bewusst nicht - sie sind nur fuer den Einstieg ueber Suchmaschinen da."""
    if not markenseiten.marken(_dieses_modul()):
        return ""
    return f'<a href="{lang_home(lang)}{markenseiten.UEBERSICHT_SEGMENT}">{MARKEN_FUSSLINK_TEXT[lang]}</a>'


def build_markenseiten():
    markenseiten.build(_dieses_modul())


def build_kategorieseiten():
    kategorieseiten.build(_dieses_modul())


def breadcrumb_json_ld(it, lang):
    home_url = SITE_URL.rstrip("/") + lang_home(lang)
    product_url = home_url + "artikel/" + str(it.get("url_slug", it["id"])) + "/"
    labels = {"de": "Archiv", "en": "Archive", "fr": "Archive"}
    eintraege = [(labels.get(lang, "Archiv"), home_url)]
    # Markenebene nur, wenn die Marke eine eigene Seite hat.
    marken_pfad = markenseiten.marken_pfad(_dieses_modul(), it, lang)
    if marken_pfad:
        eintraege.append((it.get("brand"), SITE_URL.rstrip("/") + marken_pfad))
    eintraege.append((display_name(it, lang), product_url))
    data = {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": i + 1, "name": name, "item": url}
            for i, (name, url) in enumerate(eintraege)
        ],
    }
    return json.dumps(data, ensure_ascii=False)


def thumb_path(p):
    parts = p.rsplit("/", 1)
    if len(parts) != 2:
        return p
    return parts[0] + "/thumbs/" + parts[1]


def mobile_hero_path(p):
    parts = p.rsplit("/", 1)
    return parts[0] + "/mobile-hero/" + parts[1] if len(parts) == 2 else p


def display_path(p):
    parts = p.rsplit("/", 1)
    if len(parts) != 2:
        return p
    return parts[0] + "/display/" + parts[1]

def card_image(it):
    """Kleinste vorhandene Fassung des Titelbilds fuer Karten und Kacheln."""
    gallery = it.get("gallery") or []
    if not gallery:
        return "assets/favicon-centered.png"
    for kandidat in (thumb_path(gallery[0]), display_path(gallery[0])):
        if (BASE / kandidat).is_file():
            return kandidat
    return gallery[0]


def image_intrinsic_attributes(relative_path):
    """Reserve the actual source aspect ratio, including landscape photos."""
    from PIL import Image
    try:
        with Image.open(BASE / relative_path) as image:
            return f' width="{image.width}" height="{image.height}"'
    except (OSError, ValueError):
        return ""



def build_page(it, shop_config, lang):
    name = display_name(it, lang)
    title_tag = seo_title(product_metadata_name(it, lang), it.get("product_type"), title_size(it, lang), lang)
    desc = meta_description(it, lang)
    raw_body_desc = item_description(it, lang) or ""
    body_desc = raw_body_desc.strip() or auto_description(it, lang)
    # Hinweis-Punkte (" · ") als eigene Elemente: am Handy je Punkt eine Zeile (article.css).
    desc_html = esc(body_desc).replace(" · ", '<span class="info__desc-trenner"> · </span>')
    # Inhaber 05.11.2026: statt der Textwand rechts drei Schlagzeilen aus den
    # Daten, ein Hook-Absatz, Kaufknoepfe sofort, Fakten als Tabelle, der lange
    # Text in Klappleisten; die Puppenmasse als Leiste unter dem Foto.
    teile = beschreibung.teile(raw_body_desc, lang)
    caption_html = beschreibung.caption_html(beschreibung.caption_zeilen(
        it, teile, lang, title=item_title(it, lang), color=item_color(it, lang),
        size_label=size_tr(it["size"], lang) if it.get("size") else "",
        kategorie_label=cat_tr(it["category"], lang) if it.get("category") else ""))
    hook_html = beschreibung.hook_html(beschreibung.hook_text(teile, body_desc))
    frei_ab_cents = versandkostenfrei_ab_cents()
    akkordeon_html = beschreibung.akkordeon_html(
        it, teile, lang, beschreibung_text=body_desc, gebraucht_hinweis=GEBRAUCHT_HINWEIS[lang],
        frei_ab_text=euro_text(frei_ab_cents, lang) if frei_ab_cents else "")
    spec_rows_html = beschreibung.spec_rows_html(it, teile, lang, archiv_nr=str(it.get("url_slug") or ""))
    trust_html = beschreibung.trust_html(lang)
    gallery = it.get("gallery") or []
    hero = gallery[0] if gallery else "assets/favicon-centered.png"
    hero_display_candidate = display_path(hero)
    hero_display = hero_display_candidate if (BASE / hero_display_candidate).is_file() else hero
    hero_dimensions = image_intrinsic_attributes(hero_display)
    mobile_candidate = mobile_hero_path(hero)
    hero_mobile = mobile_candidate if (BASE / mobile_candidate).is_file() else hero_display
    hell = foto_hell(grid_thumb_path(it))
    gallery_attr = f' style="--d119-hell:{hell}"' if hell else ""
    home = lang_home(lang)
    seq_prev, seq_next = sequenz_nachbarn(it)
    nav_prev_attr = f' href="{home}artikel/{esc(seq_prev)}/" rel="prev"' if seq_prev else ' style="visibility:hidden"'
    nav_next_attr = f' href="{home}artikel/{esc(seq_next)}/" rel="next"' if seq_next else ' style="visibility:hidden"'
    canonical = SITE_URL.rstrip("/") + home + "artikel/" + str(it.get("url_slug", it["id"])) + "/"
    hreflang_links = "\n".join(
        '<link rel="alternate" hreflang="' + l + '" href="'
        + SITE_URL.rstrip("/") + lang_home(l) + "artikel/" + str(it.get("url_slug", it["id"])) + '/">'
        for l in LANGS
    ) + '\n<link rel="alternate" hreflang="x-default" href="' + SITE_URL.rstrip("/") + lang_home("de") + "artikel/" + str(it.get("url_slug", it["id"])) + '/">'
    og_locale_alternates = "\n".join(
        '<meta property="og:locale:alternate" content="' + OG_LOCALES[l] + '">'
        for l in LANGS if l != lang
    )
    sold = it.get("public_status") == "SOLD"
    product_nav_copy = {
        "de": {
            "prev": "← Vorheriger", "archive": "Zum Archiv", "next": "Nächster →",
            "prev_aria": "Vorheriger Artikel", "archive_aria": "Zum Archiv",
            "next_aria": "Nächster Artikel", "nav_aria": "Artikelnavigation",
            "menu_aria": "Archiv öffnen",
        },
        "en": {
            "prev": "← Previous", "archive": "To archive", "next": "Next →",
            "prev_aria": "Previous item", "archive_aria": "To archive",
            "next_aria": "Next item", "nav_aria": "Item navigation",
            "menu_aria": "Open archive",
        },
        "fr": {
            "prev": "← Précédent", "archive": "Vers l’archive", "next": "Suivant →",
            "prev_aria": "Article précédent", "archive_aria": "Vers l’archive",
            "next_aria": "Article suivant", "nav_aria": "Navigation des articles",
            "menu_aria": "Ouvrir l’archive",
        },
    }[lang]
    # PayPal laedt nur noch die Kasse (build_checkout_pages) - die Produktseite
    # verlinkt dorthin und braucht das SDK nicht.
    paypal_sdk_tag = ""

    # ARTICLE_ITEM enthaelt bei SOLD-Artikeln bewusst KEINEN Preis (Task 2) -
    # article.js bekommt stattdessen nur sold:true und zeigt ausschliesslich
    # die Archiv-Kennzeichnung.
    article_data = {
        "id": it["id"],
        "article": it.get("article"),
        "url_slug": it.get("url_slug", str(it["id"])),
        "title": item_title(it, lang),
        # Teilen-Text im Ausland (d119-ui.js, Inhaber 06.11.2026): englischer Name.
        "title_en": item_title(it, "en") or "",
        "brand": it.get("brand"),
        "size": it.get("size"),
        "color": it.get("color"),
        "condition": it.get("condition"),
        "category": it.get("category"),
        # Ohne Platzhalter-Angaben ("Material: Nicht eindeutig lesbar", Inhaber
        # 06.11.2026) - article.js zeigt unstrukturierte Beschreibungen roh an.
        "desc": beschreibung.ohne_platzhalter_zeilen(it.get("desc") or ""),
        "desc_de": beschreibung.ohne_platzhalter_zeilen(it.get("desc_de") or it.get("desc") or ""),
        "desc_en": beschreibung.ohne_platzhalter_zeilen((item_description(it, "en") if lang == "en" else it.get("desc_en")) or ""),
        "desc_fr": beschreibung.ohne_platzhalter_zeilen(it.get("desc_fr") or ""),
        "gallery": gallery,
        "thumbs": [thumb_path(g) for g in gallery],
        "sold": sold,
        "priceEstimated": bool(it.get("price_estimated")) and not sold,
        "price": 0 if sold else it.get("price", 0),
    }

    return f"""<!DOCTYPE html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#000000">
<meta name="application-name" content="Disorder119">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black">
<meta name="apple-mobile-web-app-title" content="Disorder119">
<link rel="manifest" href="/manifest.webmanifest"> <!-- D119_PWA_V1_ARTICLE -->
<link rel="apple-touch-icon" href="/assets/favicon-centered.png">
<title>{esc(title_tag)}</title>
<meta name="description" content="{esc(desc)}">
{'<meta name="robots" content="noindex,nofollow">' if it.get("public_status") == "DRAFT" else '<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1">'}
<link rel="canonical" href="{canonical}">
{hreflang_links}
<link rel="icon" type="image/png" href="/assets/favicon-centered.png">
<link rel="preload" as="image" href="/{esc(hero_mobile)}" media="(max-width: 600px)" fetchpriority="high">
<link rel="preload" as="image" href="/{esc(hero_display)}" media="(min-width: 601px)" fetchpriority="high">
<style>{PRODUCT_CRITICAL_CSS}</style>
<link rel="preload" as="style" href="/assets/article.css?v={ARTICLE_CSS_VERSION}" fetchpriority="low" onload="this.onload=null;this.rel='stylesheet'">
<link rel="stylesheet" href="/assets/article.css?v={ARTICLE_CSS_VERSION}" media="{DESKTOP_CSS_MEDIA}">
<link id="d119-product-page-v4" rel="preload" as="style" href="/assets/product-page-v4.css?v={PRODUCT_PAGE_CSS_VERSION}" fetchpriority="low" onload="this.onload=null;this.rel='stylesheet'">
<link rel="stylesheet" href="/assets/product-page-v4.css?v={PRODUCT_PAGE_CSS_VERSION}" media="{DESKTOP_CSS_MEDIA}">
<noscript><link rel="stylesheet" href="/assets/article.css?v={ARTICLE_CSS_VERSION}"><link rel="stylesheet" href="/assets/product-page-v4.css?v={PRODUCT_PAGE_CSS_VERSION}"><link rel="stylesheet" href="/assets/theme.css?v={THEME_CSS_VERSION}"></noscript>
<meta property="og:type" content="product">
<meta property="og:site_name" content="Disorder119">
<meta property="og:locale" content="{OG_LOCALES[lang]}">
{og_locale_alternates}
<meta property="og:title" content="{esc(title_tag)}">
<meta property="og:description" content="{esc(desc)}">
<meta property="og:url" content="{canonical}">
<meta property="og:image" content="{og_bild_url(it, hero)}">
<meta property="og:image:alt" content="{esc(name)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{esc(title_tag)}">
<meta name="twitter:description" content="{esc(desc)}">
<meta name="twitter:image" content="{og_bild_url(it, hero)}">
<meta name="twitter:image:alt" content="{esc(name)}">
<script type="application/ld+json">{site_entities_jsonld(shop_config)}</script>
{product_json_ld_tag(it, lang)}
<script type="application/ld+json">{breadcrumb_json_ld(it, lang)}</script>
<link rel="preload" as="style" href="/assets/theme.css?v={THEME_CSS_VERSION}" fetchpriority="low" onload="this.onload=null;this.rel='stylesheet'">
<link rel="stylesheet" href="/assets/theme.css?v={THEME_CSS_VERSION}" media="{DESKTOP_CSS_MEDIA}">
<script src="/assets/ansicht.js" type="text/d119-spaet" defer></script>
<script src="/assets/zurueck.js" type="text/d119-spaet" defer></script>
<script>try{{var a=localStorage.getItem("d119_ansicht");if(a==="hell")document.documentElement.setAttribute("data-theme",a)}}catch(e){{}}</script>
<script src="/assets/catalog-number-links.js" type="text/d119-spaet" defer></script>{ui_tags()}
<script src="/assets/spaet-lader.js" defer></script>
<!-- Datenschutz-Hinweis gleich mit der Seite (06.11.2026, wie index_template.html). -->
<script src="/assets/besucher.js" defer></script>
</head>
<body>
<div class="page-head">
  <a class="page-head__menu" href="{home}" aria-label="{esc(product_nav_copy['menu_aria'])}"><span></span><span></span><span></span></a>
  <a class="page-head__brand" href="{home}">DISORDER119</a>
  <div class="page-head__right">
    <div class="lang-switch" id="langSwitch" role="group" aria-label="{esc(ui(lang, 'langGroupAria'))}">
      <a class="lang-switch__btn" data-lang="de" href="/artikel/{it.get('url_slug', it['id'])}/">DE</a>
      <a class="lang-switch__btn" data-lang="en" href="/en/artikel/{it.get('url_slug', it['id'])}/">EN</a>
      <a class="lang-switch__btn" data-lang="fr" href="/fr/artikel/{it.get('url_slug', it['id'])}/">FR</a>
    </div>
    <a class="page-head__back" href="{home}" data-i18n="backToArchive">{esc(ui(lang, 'backToArchive'))}</a>
    <a class="page-head__cart" id="pageHeadCart" href="{home}cart/"><span data-i18n="cartLink">{esc(ui(lang, 'cartLink'))}</span><span class="page-head__cart-count" id="pageHeadCartCount"></span></a>
  </div>
</div>
<nav class="article-sequence-nav" aria-label="{esc(product_nav_copy['nav_aria'])}">
  <a class="article-sequence-nav__link article-sequence-nav__link--prev" aria-label="{esc(product_nav_copy['prev_aria'])}"{nav_prev_attr}>{esc(product_nav_copy['prev'])}</a>
  <a class="article-sequence-nav__link article-sequence-nav__link--archive" href="{home}" aria-label="{esc(product_nav_copy['archive_aria'])}">{esc(product_nav_copy['archive'])}</a>
  <a class="article-sequence-nav__link article-sequence-nav__link--next" aria-label="{esc(product_nav_copy['next_aria'])}"{nav_next_attr}>{esc(product_nav_copy['next'])}</a>
</nav>
<div class="product" role="main">
  <div class="gallery"{gallery_attr}>
    <div class="gallery__stage">
{'      <span class="gallery__badge">SOLD</span>' if sold else ""}
      <picture>
        <source media="(max-width: 600px)" srcset="/{esc(hero_mobile)}">
      <img id="galleryMain" src="/{esc(hero_display)}" alt="{esc(name)}"{hero_dimensions} fetchpriority="high" decoding="sync">
      </picture>
      <button type="button" class="gallery__nav gallery__nav--prev" id="galleryPrev" data-i18n-aria="prevPhotoAria" aria-label="{esc(ui(lang, 'prevPhotoAria'))}">‹</button>
      <button type="button" class="gallery__nav gallery__nav--next" id="galleryNext" data-i18n-aria="nextPhotoAria" aria-label="{esc(ui(lang, 'nextPhotoAria'))}">›</button>
      <span class="gallery__counter" id="galleryCounter">1 / {max(len(gallery), 1)}</span>
    </div>
    <div class="gallery__thumbs{' gallery__thumbs--reserved' if len(gallery) > 1 else ''}" id="galleryThumbs"></div>
  </div>
  <div class="info">
    <a class="info__brand" href="{esc(marken_link(it, lang))}">{esc(it.get("brand") or ui(lang, "noBrand"))}</a>
    <h1>{esc(item_title(it, lang))}</h1>
    <div id="priceBlock">{price_block_html(it, lang)}</div>{dhl_logo_info_html(it)}
    {caption_html}
    {hook_html}
    {cta_html(it, shop_config, home, lang)}
    <div class="info__facts">{facts_html(it, lang)}{spec_rows_html}</div>
    {akkordeon_html}
    {trust_html}
  </div>
</div>
{related_sections_html(it, lang)}
<div class="page-foot">
  <div data-d119-newsletter data-quelle="artikel"></div>
  <p data-i18n="footerNote">{esc(ui(lang, 'footerNote'))}</p>
  <p><a href="{home}" data-i18n="footerFullArchive">{esc(ui(lang, 'footerFullArchive'))}</a></p>
  <p><a href="{home}katalog/">{esc(CATALOG_COPY[lang]['all'])}</a></p>
  {instagram_link_html(lang)}
  {dhl_logo_html("dhl-logo dhl-logo--fuss")}
  {artikel_recht_nav(home, lang)}
</div>
<div class="lightbox" id="lightbox">
  <button type="button" class="lightbox__close" id="lightboxClose" data-i18n-aria="closeAria" aria-label="{esc(ui(lang, 'closeAria'))}">✕</button>
  <img id="lightboxImg" src="" alt="">
</div>
{paypal_sdk_tag}<script>
  window.ARTICLE_ITEM = {json.dumps(article_data, ensure_ascii=False)};
  window.ARTICLE_SHOP_CONFIG = {json.dumps(shop_config, ensure_ascii=False)};
  window.ARTICLE_LANG = "{lang}";
</script>
<script src="/assets/newsletter.js?v={NEWSLETTER_ASSET_VERSION}" type="text/d119-spaet" fetchpriority="low" defer></script>
<script src="/assets/pwa.js?v={PWA_JS_VERSION}" defer></script>
<script src="/assets/article.js?v={ARTICLE_JS_VERSION}" fetchpriority="low" defer></script>
</body>
</html>
"""


SHOP_CONFIG_PATH = BASE / "config" / "shop-config.json"


def get_shop_config():
    # Einzige Quelle fuer nicht-geheime Shop-Konfiguration (config/shop-config.json) -
    # wird identisch fuer Startseite (SHOP_CONFIG) und jede Produktseite
    # (ARTICLE_SHOP_CONFIG) verwendet. Vorher stand dieselbe Config als
    # JS-Literal doppelt im Code (einmal in index_template.html, einmal - nach
    # dem Monolith-Split - in assets/app.js) und ist genau dadurch schon einmal
    # auseinandergelaufen: get_shop_config() las weiter aus index_template.html,
    # obwohl die echten Werte laengst nur noch in app.js standen, wodurch jede
    # Produktseite eine leere Konfiguration bekam. Eine einzige Datei macht
    # dieses Auseinanderlaufen strukturell unmoeglich.
    if not SHOP_CONFIG_PATH.is_file():
        raise SystemExit(f"FEHLER: {SHOP_CONFIG_PATH} fehlt - Build abgebrochen.")
    raw = json.loads(SHOP_CONFIG_PATH.read_text(encoding="utf-8"))
    features_raw = raw.get("features") or {}
    if not isinstance(features_raw, dict):
        raise SystemExit(f"FEHLER: {SHOP_CONFIG_PATH} Feld 'features' muss ein Objekt sein.")
    environment = raw.get("environment") or "sandbox"
    if environment not in ("sandbox", "live"):
        raise SystemExit(f"FEHLER: {SHOP_CONFIG_PATH} environment muss 'sandbox' oder 'live' sein.")
    # Versand: Paketgroessen und Ersatzpreise stehen in "versand" und werden
    # vom Worker gelesen (shop-worker/versand-config.js); die Seiten zeigen
    # den Live-Preis. Fehlt der Block, bricht der Build ab statt ohne
    # Versandangaben zu verkaufen.
    if not isinstance(raw.get("versand"), dict) or not isinstance(raw["versand"].get("pakete"), dict):
        raise SystemExit(f"FEHLER: {SHOP_CONFIG_PATH} Feld 'versand' mit 'pakete' fehlt.")
    cfg = {
        "whatsappNumber": raw.get("whatsappNumber") or "",
        "email": raw.get("email") or "",
        "paypalClientId": raw.get("paypalClientId") or "",
        "shopWorkerUrl": raw.get("shopWorkerUrl") or "",
        # Oeffentlicher Turnstile-Site-Key (kein Secret - das Gegenstueck
        # TURNSTILE_SECRET liegt nur im Worker). assets/schutz.js holt damit
        # das Token, das der Worker im Livebetrieb fuer Kauf, Miete und
        # Konto-Anmeldung verlangt.
        "turnstileSiteKey": raw.get("turnstileSiteKey") or "",
        # Instagram-Profil (Fussbereich, Artikelseiten, Google "sameAs").
        "instagram": raw.get("instagram") if str(raw.get("instagram") or "").startswith("https://www.instagram.com/") else "",
        "environment": environment,
        "features": {
            "paypalCheckout": bool(features_raw.get("paypalCheckout")),
            "customerAccounts": bool(features_raw.get("customerAccounts")),
        },
    }
    if cfg["features"]["paypalCheckout"] and (not cfg["paypalClientId"] or not cfg["shopWorkerUrl"]):
        raise SystemExit(
            "FEHLER: paypalCheckout=true, aber paypalClientId oder shopWorkerUrl fehlt. "
            "Checkout bleibt aus, bis die Sandbox-Konfiguration vollstaendig ist."
        )
    if environment == "live" and cfg["shopWorkerUrl"] and not cfg["turnstileSiteKey"]:
        # Der Live-Worker lehnt Kauf, Miete und Anmeldung ohne Turnstile-Token
        # ab. Ohne Site-Key saehe der Shop fertig aus, und jeder Kauf scheiterte.
        raise SystemExit(
            "FEHLER: environment=live mit shopWorkerUrl, aber turnstileSiteKey fehlt. "
            "Ohne ihn lehnt der Live-Worker jede Bestellung ab."
        )
    for secret_key in ("paypalClientSecret", "dhlApiSecret", "dpdApiSecret", "hermesApiSecret", "dbKey", "adminKey", "serviceRoleKey"):
        if raw.get(secret_key):
            raise SystemExit(
                f"FEHLER: {SHOP_CONFIG_PATH} enthaelt '{secret_key}' - Secrets duerfen "
                "niemals in der oeffentlichen Shop-Konfiguration stehen. Build abgebrochen."
            )
    return cfg


def validate_shop_contact_consistency(shop_config, articles_html_by_id):
    # Automatisierte Kontrolle fuer genau den Fehler, der frueher passiert ist:
    # der Hauptshop kennt eine Kontaktadresse, aber verfuegbare Produktseiten
    # zeigen "Shop-Kontakt noch nicht eingerichtet". Struktur allein verhindert
    # das jetzt schon (eine Quelle fuer beide Seiten), diese Pruefung faengt
    # zusaetzlich jede zukuenftige Regression ab, bevor sie deployt wird.
    has_contact = bool(shop_config["whatsappNumber"] or shop_config["email"])
    if not has_contact:
        return
    broken = [
        item_id for item_id, html in articles_html_by_id.items()
        if "info__config-warning" in html
    ]
    if broken:
        raise SystemExit(
            "FEHLER: Shop-Konfiguration hat eine Kontaktmoeglichkeit (E-Mail/WhatsApp), "
            f"aber {len(broken)} verfuegbare Produktseite(n) zeigen trotzdem die "
            "Konfigurationswarnung (kein Kontaktbutton). Betroffene Artikel-IDs: "
            f"{sorted(broken)[:10]}{'...' if len(broken) > 10 else ''}. Build abgebrochen."
        )


def site_entities_jsonld(shop_config):
    store = {
        "@type": "OnlineStore",
        "@id": SITE_URL + "#store",
        "name": "Disorder119",
        "url": SITE_URL,
        "logo": SITE_URL + "assets/favicon-centered.png",
        "image": SITE_URL + "assets/og-image.png",
        "currenciesAccepted": "EUR",
        # Nur das Land: die Anschrift steht im Impressum, aber nicht in den
        # Google-Daten jeder Seite (sonst taucht sie zu Namenssuchen auf).
        "address": {"@type": "PostalAddress", "addressCountry": "DE"},
    }
    if shop_config.get("email"):
        store["email"] = shop_config["email"]
    # Instagram (Inhaber 06.11.2026): Google verknuepft Shop und Profil.
    if str(shop_config.get("instagram", "")).startswith("https://www.instagram.com/"):
        store["sameAs"] = [shop_config["instagram"]]
    data = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "WebSite",
                "@id": SITE_URL + "#website",
                "url": SITE_URL,
                "name": "Disorder119",
                "inLanguage": LANGS,
                "publisher": {"@id": SITE_URL + "#store"},
            },
            store,
        ],
    }
    return json.dumps(data, ensure_ascii=False)


def webpage_jsonld(title, description, canonical, lang, slug=""):
    page_type = "AboutPage" if slug == "ueber-uns" else "WebPage"
    data = {
        "@context": "https://schema.org",
        "@type": page_type,
        "@id": canonical + "#webpage",
        "url": canonical,
        "name": title,
        "description": description,
        "inLanguage": lang,
        "isPartOf": {"@id": SITE_URL + "#website"},
        "publisher": {"@id": SITE_URL + "#store"},
    }
    return json.dumps(data, ensure_ascii=False)


def page_breadcrumb_jsonld(title, canonical, lang):
    home = SITE_URL.rstrip("/") + lang_home(lang)
    label = {"de": "Archiv", "en": "Archive", "fr": "Archive"}[lang]
    data = {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": label, "item": home},
            {"@type": "ListItem", "position": 2, "name": title, "item": canonical},
        ],
    }
    return json.dumps(data, ensure_ascii=False)


def item_list_jsonld(public_items, lang):
    home = SITE_URL.rstrip("/") + lang_home(lang)
    entries = [
        {"@type": "ListItem", "position": i + 1, "url": home + "artikel/" + str(it.get("url_slug", it["id"])) + "/"}
        for i, it in enumerate(public_items)
    ]
    data = {"@context": "https://schema.org", "@type": "ItemList", "name": "Disorder119 — Archiv-Katalog", "itemListElement": entries}
    return json.dumps(data, ensure_ascii=False)


def hreflang_block(urls_by_lang):
    links = [f'<link rel="alternate" hreflang="{l}" href="{urls_by_lang[l]}">' for l in LANGS]
    links.append(f'<link rel="alternate" hreflang="x-default" href="{urls_by_lang["de"]}">')
    return "\n".join(links)


def legal_email_line(shop_config, lang):
    email = shop_config.get("email")
    if email:
        return '<a href="mailto:' + esc(email) + '">' + esc(email) + "</a>"
    return esc(LEGAL_EMAIL_PENDING[lang])


LEGAL_SLUG_KEY = {"impressum": "legalImpressumHtml", "agb": "legalAgbHtml", "datenschutz": "legalDatenschutzHtml"}
INFO_SLUG_KEY = {"ueber-uns": "aboutHtml", "faq": "faqHtml"}


def static_page_content_html(slug, lang, shop_config):
    # Echte, serverseitig gerenderte Seiteninhalte fuer Impressum/AGB/
    # Datenschutz/FAQ/Ueber-uns - direkter Aufruf dieser URLs enthaelt den
    # Text bereits im HTML, unabhaengig von JavaScript (vorher steckte dieser
    # Text ausschliesslich als JS-String in app.js und wurde erst nach dem
    # Laden in ein leeres Modal-Panel geschrieben - ohne JS war die Seite leer).
    if slug in LEGAL_SLUG_KEY:
        html = LEGAL_CONTENT_HTML[LEGAL_SLUG_KEY[slug]][lang]
        html = html.replace("{email}", legal_email_line(shop_config, lang))
    elif slug in INFO_SLUG_KEY:
        html = INFO_CONTENT_HTML[INFO_SLUG_KEY[slug]][lang]
    elif slug == "mieten":
        # Anders als bei den reinen Rechts-/Info-Seiten bleibt der Katalog
        # auf /mieten/ NICHT versteckt - dieser Text ist nur die Einleitung
        # oberhalb des (client-seitig nachgeladenen) Katalog-Grids in der
        # eigenen Mieten-Kategorie (siehe showMieten() in assets/app.js).
        html = MIETEN_INTRO_HTML[lang]
    else:
        return ""
    return '<div class="static-page"><div class="legal-panel">' + html + "</div></div>"


# FOCUS3_MOBILE_SSR_LCP
# The classic German homepage is the primary mobile landing page. Its first
# two default cards are emitted in the initial HTML and their images are
# preloaded. This removes the previous request chain HTML -> app.js ->
# catalog.json -> image that Lighthouse measured as ~4.8 s load delay.
# The exact same cards are then hydrated by app.js instead of being replaced.
_SSR_PAAR = {}


def initial_archive_items(limit=2):
    # Die vorgeladenen Karten (Ladezeit) wechseln mit jedem Seitenbau: zwei zufaellige aus den
    # zwoelf hellsten verfuegbaren Teilen (Inhaber 04.11.2026: Startseite soll nicht immer gleich
    # aussehen; den Rest mischt app.js bei jedem Aufruf). Je Bau dieselbe Wahl fuer Vorladen und Raster.
    if limit not in _SSR_PAAR:
        available = [it for it in ITEMS if it.get("public_status") == "AVAILABLE"]
        hell = sorted(
            available,
            key=lambda it: it.get("brightness") if isinstance(it.get("brightness"), (int, float)) else 0.5,
            reverse=True,
        )
        kandidaten = hell[:max(limit, 12)]
        wahl = random.Random(int(time.time())).sample(kandidaten, min(limit, len(kandidaten)))
        _SSR_PAAR[limit] = sorted(wahl, key=lambda it: kandidaten.index(it))
    return _SSR_PAAR[limit]


# Vorheriger/Naechster auf der Produktseite schon im HTML (Inhaber 04.11.: die Links
# erschienen erst eine Sekunde nach "Zum Archiv", weil pwa-runtime.js sie aus
# catalog.json nachlud). Dieselbe Reihenfolge wie dort: verfuegbare Teile nach
# Helligkeit, rundum. Hat die Kundschaft im Archiv gefiltert, ersetzt pwa-runtime.js
# die Links durch die gespeicherte Reihenfolge.
_SEQUENZ = None


def sequenz_nachbarn(it):
    global _SEQUENZ
    if _SEQUENZ is None:
        verfuegbar = [x for x in ITEMS if x.get("public_status") == "AVAILABLE"]
        _SEQUENZ = [(str(x["id"]), str(x.get("url_slug", x["id"]))) for x in sorted(
            verfuegbar,
            key=lambda x: x.get("brightness") if isinstance(x.get("brightness"), (int, float)) else 0.5,
            reverse=True,
        )]
    ids = [x[0] for x in _SEQUENZ]
    aktuell = str(it.get("id"))
    if aktuell not in ids or len(ids) < 2:
        return None, None
    i = ids.index(aktuell)
    return _SEQUENZ[(i - 1) % len(ids)][1], _SEQUENZ[(i + 1) % len(ids)][1]


def grid_thumb_path(it):
    gallery = it.get("gallery") or []
    if not gallery:
        return ""
    hero = gallery[0]
    candidate = thumb_path(hero)
    return candidate if (BASE / candidate).is_file() else hero


def initial_archive_alt(it, lang="de"):
    title = str(item_title(it, lang) or "").strip()
    brand = str(it.get("brand") or "").strip()
    if not brand or title.lower().startswith(brand.lower()):
        return title
    return (brand + " " + title).strip()


def initial_archive_card_html(it, lang):
    ph = META_PHRASES[lang]
    home = lang_home(lang)
    gallery = it.get("gallery") or []
    original = gallery[0] if gallery else ""
    mobile = grid_thumb_path(it)
    # Die Kachel wird mit rund 299x398 dargestellt. Das <source> unten greift
    # nur bis 600 px Fensterbreite; darueber lud das <img> bisher die volle
    # Datei mit 1800x2400 und bis zu 2 MiB. Die Anzeigefassung (960 px lange
    # Kante) reicht auch bei hoher Pixeldichte deutlich aus.
    desktop_kandidat = display_path(original) if original else ""
    desktop = desktop_kandidat if (desktop_kandidat and (BASE / desktop_kandidat).is_file()) else original
    size_raw = it.get("size_normalized")
    if not size_raw or size_raw == "Unknown":
        size_raw = it.get("size") or ""
    size_label = size_tr(size_raw, lang) if size_raw else ""
    # Wie app.js cardSizeLabel: reine Zahlen bei Schuhen als EU-Groesse.
    schuh = (it.get("taxonomy_category") or it.get("category")) == "Shoes"
    if size_label and schuh and re.fullmatch(r"\d+(?:[.,]\d+)?", size_label):
        size_label = "EU " + size_label
    price = float(it.get("price") or 0)
    if price > 0:
        praefix = app_text(lang, "priceEstimatedPrefix") if it.get("price_estimated") else ""
        price_text = praefix + fmt_price_de(price)
    else:
        price_text = ph["price_on_request"]
    picture = ""
    if original:
        source = ""
        if mobile and mobile != desktop:
            source = '<source media="(max-width: 600px)" srcset="/' + esc(mobile) + '">'
        srcset = grid_srcset(original)
        srcset_attr = (' srcset="' + esc(srcset) + '" sizes="' + GRID_SIZES + '"') if srcset else ""
        picture = (
            '<picture>' + source
            + '<img src="/' + esc(desktop) + '"' + srcset_attr + ' alt="' + esc(initial_archive_alt(it, lang))
            + '" loading="eager" fetchpriority="high" decoding="sync">'  # FOCUS3_MEASURED_LCP_FOLLOWUP
            + '</picture>'
        )
    return (
        '<a class="plate" data-ssr-item-id="' + str(it["id"]) + '" href="'
        + home + 'artikel/' + str(it.get("url_slug", it["id"])) + '/">'
        + '<div class="plate__frame">' + picture + '</div>'
        + '<div class="plate__body">'
        + '<button type="button" class="plate__brand" data-brand-filter>'
        + esc(it.get("brand") or ph["no_brand"]) + '</button>'
        + '<span class="plate__title">' + esc(item_title(it, lang)) + '</span>'
        + (('<span class="plate__size">' + esc(size_label) + '</span>') if size_label else "")
        + '<div class="plate__row"><span class="plate__price">' + esc(price_text) + '</span></div>'
        + '</div></a>'
    )


def initial_archive_grid_html(lang):
    return "".join(initial_archive_card_html(it, lang) for it in initial_archive_items(2))


def initial_archive_preloads():
    # Je Kachel zwei Vorlade-Angaben mit media-Bedingung: schmale Bildschirme
    # bekommen das Vorschaubild, breitere die Anzeigefassung - also genau die
    # Datei, die das <picture> dort auch verwendet. Vorher wurde nur das
    # Vorschaubild vorgeladen; am Desktop blieb dieser Download ungenutzt und
    # das Vollbild kam zusaetzlich obendrauf.
    links = []
    for it in initial_archive_items(2):
        mobil = grid_thumb_path(it)
        gallery = it.get("gallery") or []
        original = gallery[0] if gallery else ""
        kandidat = display_path(original) if original else ""
        breit = kandidat if (kandidat and (BASE / kandidat).is_file()) else original
        if mobil:
            links.append('<link rel="preload" as="image" href="/' + esc(mobil)
                         + '" media="(max-width: 600px)" fetchpriority="high">')
        srcset = grid_srcset(original)
        if breit and srcset:
            # Gleiche Auswahl wie das <img srcset> der Kachel, sonst laedt
            # der Browser am normalen Monitor beide Fassungen.
            links.append('<link rel="preload" as="image" href="/' + esc(breit)
                         + '" imagesrcset="' + esc(srcset) + '" imagesizes="' + GRID_SIZES
                         + '" media="(min-width: 601px)" fetchpriority="high">')
        elif breit:
            links.append('<link rel="preload" as="image" href="/' + esc(breit)
                         + '" media="(min-width: 601px)" fetchpriority="high">')
    return "\n".join(links)


# Real HTML catalogue pages complement the interactive archive. They deliberately
# do not load app.js: its infinite-scroll/filter state continues to belong to the
# homepage, while every item here is reachable through ordinary links without JS.
CATALOG_PAGE_SIZE = 24
CATALOG_CATEGORY_SLUGS = {
    "Jackets": "jackets", "Coats": "coats", "Tops": "tops", "Shirts": "shirts",
    "Knitwear": "knitwear", "Pants": "pants", "Skirts": "skirts", "Dresses": "dresses",
    "Shoes": "shoes", "Accessories": "accessories",
    "Objects": "objects",
}
CATALOG_COPY = {
    "de": {"title": "Designer Second Hand & Vintage Katalog", "all": "Alle Stücke",
           "archive": "Interaktives Archiv", "categories": "Kategorien", "page": "Seite",
           "of": "von", "previous": "Zurück", "next": "Weiter", "sold": "Verkauft",
           "intro": "Verfügbare Einzelstücke und bereits verkaufte Stücke aus dem Disorder119-Archiv.",
           "description": "{name} bei Disorder119: Designer- und Vintage-Einzelstücke aus zweiter Hand, mit Fotos, Größen und Beschreibungen."},
    "en": {"title": "Designer Second Hand & Vintage Catalogue", "all": "All pieces",
           "archive": "Interactive archive", "categories": "Categories", "page": "Page",
           "of": "of", "previous": "Previous", "next": "Next", "sold": "Sold",
           "intro": "Available one-off pieces and previously sold pieces from the Disorder119 archive.",
           "description": "{name} at Disorder119: one-off pre-owned designer and vintage pieces, with photos, sizes and descriptions."},
    "fr": {"title": "Catalogue de mode de créateurs et vintage d’occasion", "all": "Toutes les pièces",
           "archive": "Archive interactive", "categories": "Catégories", "page": "Page",
           "of": "sur", "previous": "Précédente", "next": "Suivante", "sold": "Vendu",
           "intro": "Pièces uniques disponibles et pièces déjà vendues des archives Disorder119.",
           "description": "{name} chez Disorder119 : pièces uniques de créateurs et vintage d’occasion, avec photos, tailles et descriptions."},
}
CATALOG_CSS = """html,body{margin:0}.catalogue{max-width:1280px;margin:auto;padding:24px 20px 48px}.catalogue__head,.catalogue__languages,.catalogue__pagination,.catalogue__categories{display:flex;flex-wrap:wrap;gap:12px;align-items:center}.catalogue__head{justify-content:space-between;margin-bottom:32px}.catalogue__brand{font-weight:800;letter-spacing:.04em;text-decoration:none}.catalogue h1{font-size:clamp(1.5rem,4vw,2.4rem);line-height:1.2;margin:0 0 16px}.catalogue__intro{max-width:720px;line-height:1.6;margin-bottom:24px}.catalogue__categories{padding:16px 0;border-top:1px solid var(--rule);border-bottom:1px solid var(--rule);margin-bottom:28px}.catalogue a{color:inherit}.catalogue__categories a,.catalogue__pagination a,.catalogue__pagination span{padding:8px 10px}.catalogue [aria-current=page]{font-weight:700;text-decoration:underline}.catalogue .grid{width:100%;margin:0}.catalogue__pagination{justify-content:center;margin:32px 0}.catalogue__foot{padding-top:24px;border-top:1px solid var(--rule)}.catalogue .plate__brand{font:inherit}.catalogue .plate__price--sold{color:var(--text-muted)}"""


def catalog_segment(category=None, page=1):
    segment = "katalog/"
    if category:
        segment += "kategorie/" + CATALOG_CATEGORY_SLUGS[category] + "/"
    return segment + (("seite/" + str(page) + "/") if page > 1 else "")


def catalog_page_specs():
    public = [it for it in ITEMS if it.get("public_status") in {"AVAILABLE", "SOLD"}]
    public.sort(key=lambda it: it.get("public_status") == "SOLD")
    groups = [(None, public)] + [
        (category, [it for it in public if (it.get("taxonomy_category") or it.get("category")) == category])
        for category in CATALOG_CATEGORY_SLUGS
    ]
    specs = []
    for category, items in groups:
        if not items:
            continue
        pages = (len(items) + CATALOG_PAGE_SIZE - 1) // CATALOG_PAGE_SIZE
        for page in range(1, pages + 1):
            specs.append({"segment": catalog_segment(category, page), "category": category,
                          "page": page, "pages": pages, "count": len(items),
                          "items": items[(page - 1) * CATALOG_PAGE_SIZE:page * CATALOG_PAGE_SIZE]})
    return specs


def catalog_card_html(it, lang, position):
    card = initial_archive_card_html(it, lang)
    card = re.sub(r' data-ssr-item-id="[^"]*"', "", card)
    # The standalone page has no brand-filter action or nested interactive button.
    card = card.replace('<button type="button" class="plate__brand" data-brand-filter>', '<span class="plate__brand">')
    card = card.replace('</button>', '</span>')
    if it.get("public_status") == "SOLD":
        card = re.sub(r'<span class="plate__price">.*?</span>',
                      '<span class="plate__price plate__price--sold">' + CATALOG_COPY[lang]["sold"] + '</span>', card)
    if position >= 2:
        card = card.replace('loading="eager"', 'loading="lazy"').replace('fetchpriority="high"', 'fetchpriority="auto"')
    return card.replace('decoding="sync"', 'decoding="async"')


def catalog_categories_html(lang, current=None):
    copy = CATALOG_COPY[lang]
    categories = {spec["category"] for spec in catalog_page_specs()}
    links = []
    for category in [None] + list(CATALOG_CATEGORY_SLUGS):
        if category is not None and category not in categories:
            continue
        label = copy["all"] if category is None else cat_tr(category, lang)
        active = ' aria-current="page"' if current == category else ""
        links.append('<a href="' + lang_home(lang) + catalog_segment(category) + '"' + active + '>' + esc(label) + '</a>')
    return '<nav class="catalogue__categories" aria-label="' + copy["categories"] + '">' + "".join(links) + '</nav>'


def catalog_pagination_html(spec, lang):
    if spec["pages"] < 2:
        return ""
    copy = CATALOG_COPY[lang]
    links = []
    def link(page, label, rel=""):
        return '<a href="' + lang_home(lang) + catalog_segment(spec["category"], page) + '"' + rel + '>' + esc(label) + '</a>'
    if spec["page"] > 1:
        links.append(link(spec["page"] - 1, copy["previous"], ' rel="prev"'))
    for page in range(1, spec["pages"] + 1):
        if page == spec["page"]:
            links.append('<span aria-current="page">' + str(page) + '</span>')
        else:
            links.append(link(page, str(page)))
    if spec["page"] < spec["pages"]:
        links.append(link(spec["page"] + 1, copy["next"], ' rel="next"'))
    return '<nav class="catalogue__pagination" aria-label="' + copy["page"] + '">' + "".join(links) + '</nav>'


def catalog_page_html(spec, lang, shop_config):
    copy = CATALOG_COPY[lang]
    name = cat_tr(spec["category"], lang) if spec["category"] else copy["title"]
    heading = name + " · " + copy["page"] + " " + str(spec["page"]) + " " + copy["of"] + " " + str(spec["pages"])
    title = heading + " | Disorder119"
    description = copy["description"].format(name=name) + " " + copy["page"] + " " + str(spec["page"]) + "."
    urls = {l: SITE_URL.rstrip("/") + lang_home(l) + spec["segment"] for l in LANGS}
    canonical = urls[lang]
    item_list = json.loads(item_list_jsonld(spec["items"], lang))
    item_list["name"] = heading
    item_list["@id"] = canonical + "#items"
    for index, entry in enumerate(item_list["itemListElement"]):
        entry["position"] = (spec["page"] - 1) * CATALOG_PAGE_SIZE + index + 1
    schemas = [site_entities_jsonld(shop_config), webpage_jsonld(title, description, canonical, lang),
               page_breadcrumb_jsonld(heading, canonical, lang), json.dumps(item_list, ensure_ascii=False)]
    structured = "\n".join('<script type="application/ld+json">' + block + '</script>' for block in schemas)
    languages = "".join('<a href="' + lang_home(l) + spec["segment"] + '" lang="' + l + '"'
                        + (' aria-current="page"' if l == lang else '') + '>' + l.upper() + '</a>' for l in LANGS)
    cards = "".join(catalog_card_html(it, lang, index) for index, it in enumerate(spec["items"]))
    return f'''<!DOCTYPE html>
<html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(title)}</title><meta name="description" content="{esc(description)}">
<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1">
<link rel="canonical" href="{canonical}">{hreflang_block(urls)}
<meta property="og:type" content="website"><meta property="og:site_name" content="Disorder119"><meta property="og:title" content="{esc(title)}"><meta property="og:description" content="{esc(description)}"><meta property="og:url" content="{canonical}"><meta property="og:image" content="{SITE_URL}assets/og-image.png">
<link rel="icon" href="/assets/favicon.png"><link rel="stylesheet" href="/assets/app.css?v={APP_CSS_VERSION}"><link rel="stylesheet" href="/assets/theme.css?v={THEME_CSS_VERSION}">
<style>{CATALOG_CSS}</style>{structured}<script src="/assets/ansicht.js" defer></script></head>
<body><main class="catalogue"><header class="catalogue__head"><a class="catalogue__brand" href="{lang_home(lang)}">DISORDER119</a><a href="{lang_home(lang)}">{copy['archive']}</a><nav class="catalogue__languages" aria-label="Language">{languages}</nav></header>
<h1>{esc(heading)}</h1><p class="catalogue__intro">{copy['intro']}</p>{catalog_categories_html(lang, spec['category'])}
<div class="grid">{cards}</div>{catalog_pagination_html(spec, lang)}
<footer class="catalogue__foot"><a href="{lang_home(lang)}">{copy['archive']} →</a></footer></main></body></html>'''


def build_catalog_pages():
    shop_config = get_shop_config()
    specs = catalog_page_specs()
    for lang in LANGS:
        base = BASE / lang_home(lang).strip("/") / "katalog"
        # A smaller inventory must not leave stale page/category URLs behind.
        if base.is_dir():
            for path in base.rglob("index.html"):
                path.unlink()
            for path in sorted(base.rglob("*"), reverse=True):
                if path.is_dir():
                    try:
                        path.rmdir()
                    except OSError:
                        pass
        for spec in specs:
            directory = BASE / lang_home(lang).strip("/") / spec["segment"]
            directory.mkdir(parents=True, exist_ok=True)
            (directory / "index.html").write_text(catalog_page_html(spec, lang, shop_config), encoding="utf-8")
    print(f"{len(specs) * len(LANGS)} crawlbare Katalogseiten geschrieben.")


# Kein Zustand je Artikel (Wunsch des Inhabers, 07.10.2026): jede
# Produktseite traegt denselben allgemeinen Hinweis, Besonderheiten stehen
# als "Hinweis zum Zustand" in der Beschreibung (siehe AGB Abschnitt 3).
GEBRAUCHT_HINWEIS = {
    "de": "Gebrauchter Artikel (Vintage / Second Hand) mit normalen, altersgemäßen Gebrauchsspuren. Besonderheiten stehen in der Beschreibung und sind auf den Fotos zu sehen.",
    "en": "Pre-owned item (vintage / second hand) with normal, age-appropriate signs of wear. Any particular features are noted in the description and shown in the photos.",
    "fr": "Article d’occasion (vintage / seconde main) avec des traces d’usure normales liées à l’âge. Les particularités sont indiquées dans la description et visibles sur les photos.",
}


def product_data_gap_html(it, lang):
    """Truthful disclosure for unresolved source metadata; never invent facts."""
    category = it.get("taxonomy_category") or it.get("category") or ""
    size_expected = category in {"Jackets", "Coats", "Tops", "Shirts", "Knitwear", "Pants", "Skirts", "Dresses", "Shoes"}
    missing = []
    if size_expected and not str(it.get("size") or "").strip():
        missing.append({"de": "Größe", "en": "size", "fr": "taille"}[lang])
    if not str(it.get("color") or "").strip():
        missing.append({"de": "Farbe", "en": "color", "fr": "couleur"}[lang])
    if not missing:
        return ""
    copy = {
        "de": "Nicht angegeben: {fields}. Bitte die Fotos beachten; Fragen beantworten wir gern vor dem Kauf.",
        "en": "Not specified: {fields}. Please refer to the photos; we are happy to answer questions before you buy.",
        "fr": "Non indiqué : {fields}. Merci de vous référer aux photos ; nous répondons volontiers à vos questions avant l’achat.",
    }[lang]
    return '<p class="info__note info__note--data-gap" data-product-data-gap>' + esc(copy.format(fields=", ".join(missing))) + '</p>'


def render_bundle_page(lang, path_segment, title_tag, desc_text, shop_config,
                        include_item_list=False, robots=None, static_content="",
                        canonical_path_segment=None, slug=""):
    tmpl = (BASE / "index_template.html").read_text(encoding="utf-8")
    canonical_segment = path_segment if canonical_path_segment is None else canonical_path_segment
    urls_by_lang = {l: SITE_URL.rstrip("/") + lang_home(l) + canonical_segment for l in LANGS}
    canonical = urls_by_lang[lang]

    structured = []
    if include_item_list:
        public_items = [it for it in ITEMS if it.get("public_status") != "DRAFT"]
        structured.append(site_entities_jsonld(shop_config))
        structured.append(item_list_jsonld(public_items, lang))
    elif robots != "noindex,follow":
        structured.append(webpage_jsonld(title_tag, desc_text, canonical, lang, slug))
        if path_segment:
            structured.append(page_breadcrumb_jsonld(title_tag, canonical, lang))
    structured_block = "\n".join('<script type="application/ld+json">' + block + "</script>" for block in structured)

    robots_value = robots or "index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1"
    locale_alternates = "\n".join(
        f'<meta property="og:locale:alternate" content="{OG_LOCALES[l]}">'
        for l in LANGS if l != lang
    )

    out = tmpl
    out = out.replace("__ITEMLIST_JSONLD_BLOCK__", structured_block)
    # Bewusst hier oben: CI-Skripte (apply_focus_three_hardening, apply_pwa)
    # suchen die Zeilen weiter unten als zusammenhaengenden Block.
    out = out.replace("__MARKEN_FUSSLINK__", marken_fusslink(lang))
    out = out.replace("__HTML_LANG__", lang)
    out = out.replace("__CANONICAL_URL__", canonical)
    out = out.replace("__HREFLANG_TAGS__", hreflang_block(urls_by_lang))
    out = out.replace("__META_TITLE__", esc(title_tag))
    out = out.replace("__META_DESC__", esc(desc_text))
    out = out.replace("__ROBOTS_META__", f'<meta name="robots" content="{robots_value}">')
    out = out.replace("__OG_LOCALE__", OG_LOCALES[lang])
    out = out.replace("__OG_LOCALE_ALTERNATES__", locale_alternates)
    # Bewusst hier und nicht bei den uebrigen Versions-Tokens: CI-Skripte
    # (apply_focus_three_hardening, apply_pwa) suchen die Zeilen darunter
    # als zusammenhaengenden Block.
    out = out.replace("__NEWSLETTER_VERSION__", NEWSLETTER_ASSET_VERSION)
    out = out.replace("__STATIC_PAGE_CONTENT__", static_content)
    initial_ssr_home = (lang == "de" and path_segment == "" and slug == "")
    out = out.replace("__CRITICAL_IMAGE_PRELOADS__", initial_archive_preloads() if initial_ssr_home else "")
    out = out.replace("__APP_SHELL_HIDDEN_CLASS__", "" if initial_ssr_home else " hidden")
    out = out.replace("__SSR_GRID_ATTR__", ' data-ssr-initial="1"' if initial_ssr_home else "")
    out = out.replace("__SSR_INITIAL_GRID__", initial_archive_grid_html(lang) if initial_ssr_home else "")
    out = out.replace("__SHOP_CONFIG_JSON__", json.dumps(shop_config, ensure_ascii=False))
    out = out.replace("__APP_CSS_VERSION__", APP_CSS_VERSION)
    out = out.replace("__THEME_VERSION__", THEME_CSS_VERSION)
    # Oberflaeche vor den Versions-Tokens einhaengen: scripts/apply_pwa.py erwartet
    # APP_JS_VERSION, PWA_JS_VERSION und "return out" direkt hintereinander.
    if include_item_list:
        out = out.replace("</head>", ui_tags() + "\n</head>", 1)
    out = out.replace("__APP_JS_VERSION__", APP_JS_VERSION)
    out = out.replace("__PWA_JS_VERSION__", PWA_JS_VERSION)
    # A normal link remains discoverable before app.js hydrates the archive.
    marker = '<nav class="footer__nav" aria-label="Footer">'
    out = out.replace(marker, marker + '<a href="' + lang_home(lang) + 'katalog/">'
                      + esc(CATALOG_COPY[lang]["all"]) + '</a>', 1)
    return out


# Ladezeit /en/ und /fr/ (28.10.2026): Bisher war dort die ganze Seite
# versteckt, bis app.js nach dem Laden die deutschen Beschriftungen
# uebersetzt und das Archiv gebaut hatte - am Handy ein schwarzer Bildschirm
# (LCP 2,3-2,6 s gegen 1,25 s auf Deutsch). Jetzt bekommen sie dasselbe wie
# die deutsche Startseite: sichtbar, die ersten zwei Kacheln fertig im HTML,
# Bilder vorgeladen, Skripte erst nach dem Laden (apply_focus_three_followup).
# Die Beschriftungen setzt der Build mit genau der Tabelle, die app.js
# verwendet (I18N in assets/app.js), so wie applyLanguage() es im Browser tut:
# data-i18n (Inhalt), data-i18n-placeholder, data-i18n-aria, brandLineMore,
# mountToggle. app.js setzt sie beim Start noch einmal - gleiche Texte, kein
# Springen. Inline-Skripte bleiben unberuehrt (CSP-Hashes). Die Tabelle liest
# scripts/app_i18n.py.


ANSICHT_WEISS = {"en": "White view", "fr": "Affichage blanc"}  # wie assets/ansicht.js


def _attribut_setzen(tag, name, wert):
    wert = html.escape(wert, quote=True)
    muster = re.compile(r'(\s' + re.escape(name) + r'=")[^"]*(")')
    if muster.search(tag):
        return muster.sub(lambda m: m.group(1) + wert + m.group(2), tag, count=1)
    ende = len(tag) - (2 if tag.endswith("/>") else 1)
    return tag[:ende].rstrip() + f' {name}="{wert}"' + tag[ende:]


def _inhalt_ersetzen(segment, start_tag_muster, neuer_inhalt):
    """Ersetzt den Inhalt jedes passenden Elements (wie el.innerHTML = ...).
    Verschachtelte Elemente gleichen Namens werden mitgezaehlt; liegt ein
    weiteres passendes Element im ersetzten Inhalt, verschwindet es - wie
    im Browser, wo das aeussere innerHTML gewinnt."""
    aus, pos = [], 0
    while True:
        m = start_tag_muster.search(segment, pos)
        if not m:
            break
        name = m.group("tag").lower()
        inhalt_start = m.end()
        oeffnen = re.compile(r"<" + name + r"\b", re.I)
        schliessen = re.compile(r"</" + name + r"\s*>", re.I)
        tiefe, such = 1, inhalt_start
        while tiefe:
            o, s = oeffnen.search(segment, such), schliessen.search(segment, such)
            if not s:
                raise ValueError(f"Kein </{name}> zu {m.group(0)[:60]}")
            if o and o.start() < s.start():
                tiefe, such = tiefe + 1, o.end()
            else:
                tiefe, such = tiefe - 1, s.end()
        ende_inhalt = s.start()
        aus.append(segment[pos:inhalt_start])
        aus.append(neuer_inhalt(m))
        pos = ende_inhalt
    aus.append(segment[pos:])
    return "".join(aus)


def html_vorab_uebersetzen(out, lang):
    """Statische Beschriftungen einer Bundle-Seite in lang setzen (wie applyLanguage)."""
    teile = re.split(r"(<script\b[^>]*>.*?</script\s*>)", out, flags=re.S | re.I)
    i18n_tag = re.compile(r'<(?P<tag>[a-zA-Z][\w-]*)\b[^>]*\sdata-i18n="(?P<key>[^"]+)"[^>]*>')
    for n in range(0, len(teile), 2):
        segment = teile[n]
        segment = re.sub(r'<[a-zA-Z][^>]*\sdata-i18n-placeholder="([^"]+)"[^>]*>',
                         lambda m: _attribut_setzen(m.group(0), "placeholder", app_text(lang, m.group(1))), segment)
        segment = re.sub(r'<[a-zA-Z][^>]*\sdata-i18n-aria="([^"]+)"[^>]*>',
                         lambda m: _attribut_setzen(m.group(0), "aria-label", app_text(lang, m.group(1))), segment)
        segment = _inhalt_ersetzen(segment, i18n_tag, lambda m: app_text(lang, m.group("key")))
        segment = _inhalt_ersetzen(segment, re.compile(r'<(?P<tag>span)\b[^>]*\sid="brandLineMore"[^>]*>'),
                                   lambda m: html.escape(app_text(lang, "brandLineMore"), quote=False))
        segment = _inhalt_ersetzen(segment, re.compile(r'<(?P<tag>button)\b[^>]*\sid="mountToggle"[^>]*>'),
                                   lambda m: html.escape(app_text(lang, "viewDark"), quote=False))
        # Archiv-Ueberschrift im Startzustand (app.js render: statusAvailable)
        segment = _inhalt_ersetzen(segment, re.compile(r'<(?P<tag>span)\b[^>]*\sid="catalogTitle"[^>]*>'),
                                   lambda m: html.escape(app_text(lang, "statusAvailable"), quote=False))
        # Umschalter Schwarz/Weiss als Text (ansicht.js TEXT[lang].dunkel).
        weiss = ANSICHT_WEISS.get(lang)
        if weiss:
            segment = _inhalt_ersetzen(segment, re.compile(r'<(?P<tag>button)\b[^>]*\sdata-ansicht-umschalten\b[^>]*>'),
                                       lambda m: html.escape(weiss, quote=False))
        # Sortierfeld: app.js setzt diese Beschriftung fest im Code (PERF_A11Y_95_ARCHIVE).
        sortier = {"en": "Sort items", "fr": "Trier les articles"}.get(lang)
        if sortier:
            segment = re.sub(r'<select\b[^>]*\sid="sortSelect"[^>]*>',
                             lambda m: _attribut_setzen(m.group(0), "aria-label", sortier), segment)
        teile[n] = segment
    return "".join(teile)


def startseite_vorab_zeigen(out, lang):
    """EN/FR-Startseite wie die deutsche: sichtbar, uebersetzt, erste Kacheln im HTML."""
    out = html_vorab_uebersetzen(out, lang)
    ersetzungen = (
        ('<div class="app-shell hidden" id="appShell">', '<div class="app-shell" id="appShell">'),
        ('<div class="grid" id="grid"></div>',
         '<div class="grid" id="grid" data-ssr-initial="1">' + initial_archive_grid_html(lang) + '</div>'),
        ('<link rel="stylesheet" href="/assets/app.css',
         initial_archive_preloads() + '\n<link rel="stylesheet" href="/assets/app.css'),
    )
    for alt, neu in ersetzungen:
        if out.count(alt) != 1:
            raise SystemExit(f"FEHLER: Startseite {lang}: erwartete genau einmal {alt!r}")
        out = out.replace(alt, neu, 1)
    return out


def build_index():
    shop_config = get_shop_config()
    for lang in LANGS:
        ph = META_PHRASES[lang]
        out = render_bundle_page(lang, "", ph["home_title"], ph["home_desc"], shop_config, include_item_list=True)
        if lang != "de":
            out = startseite_vorab_zeigen(out, lang)
        path = BASE / "index.html" if lang == "de" else BASE / lang / "index.html"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(out, encoding="utf-8")
    print(f"index.html + {len(LANGS) - 1} Sprachvarianten geschrieben.")


# Suchtitel der Sonderseiten: Thema vorn, Shopname hinten (vorher "Disorder119 — FAQ").
SPECIAL_TITLES = {
    "mieten": {"de": "Designermode mieten & ausleihen", "en": "Rent Designer Fashion", "fr": "Louer de la mode de créateur"},
    "faq": {"de": "Häufige Fragen (FAQ)", "en": "Frequently Asked Questions (FAQ)", "fr": "Questions fréquentes (FAQ)"},
}


def build_special_pages():
    shop_config = get_shop_config()
    n = 0
    duplicate_variants = {"match", "chaos", "baukasten"}
    for lang in LANGS:
        ph = META_PHRASES[lang]
        for slug, labels in SPECIAL_PAGES.items():
            label = labels[lang]
            title_tag = SPECIAL_TITLES.get(slug, {}).get(lang, label) + " | Disorder119"
            desc_text = SPECIAL_META_DESCRIPTIONS.get(slug, {}).get(lang, ph["home_desc"])
            robots = "noindex,follow" if slug == "cart" or slug in duplicate_variants or slug in PRIVATE_LEGAL_PAGES else None
            canonical_segment = "" if slug in duplicate_variants else None
            static_content = static_page_content_html(slug, lang, shop_config)
            out = render_bundle_page(
                lang, slug + "/", title_tag, desc_text, shop_config,
                include_item_list=False, robots=robots, static_content=static_content,
                canonical_path_segment=canonical_segment, slug=slug,
            )
            out_dir = (BASE / slug) if lang == "de" else (BASE / lang / slug)
            out_dir.mkdir(parents=True, exist_ok=True)
            (out_dir / "index.html").write_text(out, encoding="utf-8")
            n += 1
    print(f"{n} Sonderseiten geschrieben ({len(SPECIAL_PAGES)} x {len(LANGS)} Sprachen).")


ACCOUNT_TITLES = {
    "de": ("Kundenkonto", "Deine Bestellungen, Lieferadresse und Daten bei Disorder119."),
    "en": ("Customer account", "Your orders, delivery address and data at Disorder119."),
    "fr": ("Compte client", "Tes commandes, ton adresse de livraison et tes données chez Disorder119."),
}


def build_account_pages():
    # Eigene, schlanke Seite statt eines weiteren Zustands im Archiv-Bundle:
    # das Konto teilt sich mit dem Katalog weder Filter noch Warenkorb noch
    # Modi. Eine Aenderung hier kann den laufenden Shop nicht beschaedigen,
    # und die Kundin laedt nicht das komplette Archiv-JavaScript nur, um ihre
    # Bestellungen zu sehen.
    tmpl = (BASE / "konto_template.html").read_text(encoding="utf-8")
    shop_config = get_shop_config()
    count = 0
    for lang in LANGS:
        titel, beschreibung = ACCOUNT_TITLES[lang]
        home = lang_home(lang)
        out = tmpl
        out = out.replace("__HTML_LANG__", lang)
        out = out.replace("__META_TITLE__", esc(titel + " | Disorder119"))
        out = out.replace("__META_DESC__", esc(beschreibung))
        out = out.replace("__CANONICAL_URL__", SITE_URL.rstrip("/") + home + "konto/")
        out = out.replace("__HOME__", home)
        out = out.replace("__APP_CSS_VERSION__", KONTO_ASSET_VERSION)
        out = out.replace("__WIDERRUF_LABEL__", esc(WIDERRUF_LINK_TEXT[lang]))
        out = out.replace("__THEME_VERSION__", THEME_CSS_VERSION)
        out = out.replace("__NEWSLETTER_VERSION__", NEWSLETTER_ASSET_VERSION)
        out = out.replace("__SHOP_CONFIG_JSON__", json.dumps(shop_config, ensure_ascii=False))
        for token in ("__HTML_LANG__", "__META_TITLE__", "__META_DESC__", "__CANONICAL_URL__",
                      "__HOME__", "__APP_CSS_VERSION__", "__NEWSLETTER_VERSION__", "__SHOP_CONFIG_JSON__"):
            if token in out:
                raise SystemExit(f"FEHLER: Platzhalter {token} blieb in der Kontoseite stehen.")
        out_dir = (BASE / "konto") if lang == "de" else (BASE / lang / "konto")
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "index.html").write_text(out, encoding="utf-8")
        count += 1
    print(f"{count} Kontoseiten geschrieben ({len(LANGS)} Sprachen).")


NEWSLETTER_TITLES = {
    "de": ("Newsletter", "Neue Stücke zuerst sehen – der Newsletter von Disorder119.",
           "Für die Newsletter-Anmeldung braucht diese Seite JavaScript."),
    "en": ("Newsletter", "See new pieces first – the Disorder119 newsletter.",
           "This page needs JavaScript for the newsletter sign-up."),
    "fr": ("Newsletter", "Découvre les nouvelles pièces en premier – la newsletter de Disorder119.",
           "Cette page a besoin de JavaScript pour l'inscription à la newsletter."),
}


KASSE_TITLES = {
    "de": ("Kasse", "Lieferadresse, Versand und Bezahlung für deine Stücke bei Disorder119.",
           "Für die Kasse braucht diese Seite JavaScript."),
    "en": ("Checkout", "Delivery address, shipping and payment for your pieces at Disorder119.",
           "This page needs JavaScript for the checkout."),
    "fr": ("Commande", "Adresse de livraison, envoi et paiement pour tes pièces chez Disorder119.",
           "Cette page a besoin de JavaScript pour la commande."),
}


def build_checkout_pages():
    # Eigene, schlanke Seite wie Konto und Newsletter: Stuecke aus dem
    # Warenkorb (oder ?artikel=<id> von der Produktseite), Lieferadresse mit
    # Vorschlaegen, Versandart und PayPal. Das PayPal-SDK kommt nur hierher und
    # nur, wenn der Checkout in config/shop-config.json freigeschaltet ist.
    tmpl = (BASE / "kasse_template.html").read_text(encoding="utf-8")
    shop_config = get_shop_config()
    paypal_ready = (
        bool((shop_config.get("features") or {}).get("paypalCheckout"))
        and bool(shop_config.get("paypalClientId"))
        and bool(shop_config.get("shopWorkerUrl"))
    )
    paypal_sdk = ""
    if paypal_ready:
        paypal_sdk = (
            '<script src="https://www.paypal.com/sdk/js?client-id=' + esc(shop_config["paypalClientId"])
            # Nur PayPal selbst: keine Karten- oder Lastschrift-Knoepfe.
            # intent=authorize: PayPal reserviert nur, eingezogen wird beim
            # Versand (shop-worker/zahlung.js) - muss zur Bestellung passen.
            + '&currency=EUR&intent=authorize&commit=true&components=buttons,applepay&disable-funding=card,sepa"></script>\n'
            + '<script src="https://applepay.cdn-apple.com/jsapi/1.latest/apple-pay-sdk.js"></script>\n'
        )
    count = 0
    for lang in LANGS:
        titel, beschreibung, noscript = KASSE_TITLES[lang]
        home = lang_home(lang)
        out = tmpl
        out = out.replace("__HTML_LANG__", lang)
        out = out.replace("__META_TITLE__", esc(titel + " | Disorder119"))
        out = out.replace("__META_DESC__", esc(beschreibung))
        out = out.replace("__CANONICAL_URL__", SITE_URL.rstrip("/") + home + "kasse/")
        out = out.replace("__HOME__", home)
        out = out.replace("__NOSCRIPT__", esc(noscript))
        out = out.replace("__APP_CSS_VERSION__", APP_CSS_VERSION)
        out = out.replace("__THEME_VERSION__", THEME_CSS_VERSION)
        out = out.replace("__KASSE_VERSION__", KASSE_ASSET_VERSION)
        out = out.replace("__PWA_VERSION__", PWA_JS_VERSION)
        out = out.replace("__PROMOS_VERSION__", PROMOS_ASSET_VERSION)
        out = out.replace("__PAYPAL_SDK__", paypal_sdk)
        out = out.replace("__SHOP_CONFIG_JSON__", json.dumps(shop_config, ensure_ascii=False))
        leftover = re.findall(r"__[A-Z_]+__", out)
        if leftover:
            raise SystemExit(f"FEHLER: Platzhalter {leftover[0]} blieb in der Kasse stehen.")
        out_dir = (BASE / "kasse") if lang == "de" else (BASE / lang / "kasse")
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "index.html").write_text(out, encoding="utf-8")
        count += 1
    print(f"{count} Kassenseiten geschrieben ({len(LANGS)} Sprachen).")


def build_newsletter_pages():
    # Anmelden, Bestaetigen (?bestaetigen=) und Abmelden (?abmelden=) auf einer
    # eigenen, schlanken Seite wie das Konto: die Links aus den Mails fuehren
    # hierher, newsletter.js erledigt den Rest.
    tmpl = (BASE / "newsletter_template.html").read_text(encoding="utf-8")
    shop_config = get_shop_config()
    count = 0
    for lang in LANGS:
        titel, beschreibung, noscript = NEWSLETTER_TITLES[lang]
        home = lang_home(lang)
        out = tmpl
        out = out.replace("__HTML_LANG__", lang)
        out = out.replace("__META_TITLE__", esc(titel + " | Disorder119"))
        out = out.replace("__META_DESC__", esc(beschreibung))
        out = out.replace("__CANONICAL_URL__", SITE_URL.rstrip("/") + home + "newsletter/")
        out = out.replace("__HOME__", home)
        out = out.replace("__NOSCRIPT__", esc(noscript))
        out = out.replace("__APP_CSS_VERSION__", APP_CSS_VERSION)
        out = out.replace("__THEME_VERSION__", THEME_CSS_VERSION)
        out = out.replace("__KONTO_VERSION__", KONTO_ASSET_VERSION)
        out = out.replace("__WIDERRUF_LABEL__", esc(WIDERRUF_LINK_TEXT[lang]))
        out = out.replace("__NEWSLETTER_VERSION__", NEWSLETTER_ASSET_VERSION)
        out = out.replace("__SHOP_CONFIG_JSON__", json.dumps(shop_config, ensure_ascii=False))
        leftover = re.findall(r"__[A-Z_]+__", out)
        if leftover:
            raise SystemExit(f"FEHLER: Platzhalter {leftover[0]} blieb in der Newsletter-Seite stehen.")
        out_dir = (BASE / "newsletter") if lang == "de" else (BASE / lang / "newsletter")
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "index.html").write_text(out, encoding="utf-8")
        count += 1
    print(f"{count} Newsletter-Seiten geschrieben ({len(LANGS)} Sprachen).")

# ---------------------------------------------------------------- Widerruf

# Widerrufsfunktion nach § 356a BGB: Die Schaltflaeche heisst "Vertrag
# widerrufen" - mit nichts anderem beschriftet -, der zweite Schritt
# "Widerruf bestaetigen". Englisch und Franzoesisch folgen der Formulierung
# der EU-Richtlinie 2023/2673 ("withdraw from contract here").
WIDERRUF_LINK_TEXT = {
    "de": "Vertrag widerrufen",
    "en": "Withdraw from contract here",
    "fr": "Se rétracter du contrat ici",
}

WIDERRUF_ASSET_VERSION = _asset_version("assets/widerruf.js")[:5] + _asset_version("assets/widerruf.css")[:5]

# Produktseiten hatten im Fuss bisher keine Rechtslinks - jetzt dieselbe
# Reihe wie ueberall: "Vertrag widerrufen" hervorgehoben, dazu AGB,
# Datenschutz und Impressum.
ARTIKEL_RECHT_LINKS = {
    "de": ("Rechtliches", [("agb/", "AGB"), ("datenschutz/", "Datenschutz"), ("impressum/", "Impressum")]),
    "en": ("Legal", [("agb/", "Terms"), ("datenschutz/", "Privacy"), ("impressum/", "Legal notice")]),
    "fr": ("Informations légales", [("agb/", "CGV"), ("datenschutz/", "Confidentialité"), ("impressum/", "Mentions légales")]),
}


ANSICHT_KNOPF_TEXT = {"de": "Weiße Ansicht", "en": "White view", "fr": "Affichage blanc"}


INSTAGRAM_TEXT = {"de": "Mehr Looks auf Instagram", "en": "More looks on Instagram", "fr": "Plus de looks sur Instagram"}


_INSTAGRAM_URL = None


def dhl_logo_html(klasse="dhl-logo", breite=120):
    """DHL-Logo "Zustellung durch" - Originaldateien von DHL Group Brand Services (Freigabe
    17.11.2026), unveraendert. Mindestbreite 100 px, Schutzzone 1/7 der Breite (CSS .dhl-logo).
    Dunkle Ansicht: weisse Schrift; weisse Ansicht (data-theme="hell"): schwarze Schrift."""
    hoehe = round(breite * 401.2197 / 900)
    return (
        f'<div class="{klasse}">'
        f'<img class="dhl-zd dhl-zd--dunkel" src="/assets/dhl/dhl-zustellung-durch-weiss.svg" alt="Zustellung durch DHL" '
        f'width="{breite}" height="{hoehe}" loading="lazy" decoding="async">'
        f'<img class="dhl-zd dhl-zd--hell" src="/assets/dhl/dhl-zustellung-durch.svg" alt="" aria-hidden="true" '
        f'width="{breite}" height="{hoehe}" loading="lazy" decoding="async">'
        '</div>'
    )


def dhl_logo_info_html(it):
    """Artikelseite: Logo unter Preis und Versandangaben (Inhaber 25.12.2026). Den
    Versandhinweis setzt assets/article.js direkt hinter den Preisblock, also davor."""
    return "" if it.get("public_status") == "SOLD" else dhl_logo_html("dhl-logo dhl-logo--info")


def instagram_link_html(lang):
    # Instagram (Inhaber 06.11.2026) - Adresse aus config/shop-config.json,
    # einmal je Build gelesen (die Funktion laeuft fuer jede Artikelseite).
    global _INSTAGRAM_URL
    if _INSTAGRAM_URL is None:
        _INSTAGRAM_URL = str(get_shop_config().get("instagram", ""))
    url = _INSTAGRAM_URL
    if not url.startswith("https://www.instagram.com/"):
        return ""
    handle = "@" + url.rstrip("/").rsplit("/", 1)[-1]
    return (f'<p class="page-foot__instagram"><a href="{esc(url)}" target="_blank" rel="noopener">'
            f'{esc(INSTAGRAM_TEXT.get(lang, INSTAGRAM_TEXT["de"]))} · {esc(handle)}</a></p>')


def artikel_recht_nav(home, lang):
    beschriftung, links = ARTIKEL_RECHT_LINKS[lang]
    rest = "".join(f'<a href="{home}{pfad}">{esc(text)}</a>' for pfad, text in links)
    # Schwarz/Weiss-Umschalter als Text (ansicht.js) - am Handy ersetzt er den runden Knopf.
    ansicht = f'<button type="button" class="fuss-ansicht" data-ansicht-umschalten aria-pressed="false">{esc(ANSICHT_KNOPF_TEXT[lang])}</button>'
    return (f'<nav class="page-foot__recht" aria-label="{esc(beschriftung)}">'
            f'<a class="fuss-widerruf" href="{home}widerruf/">{esc(WIDERRUF_LINK_TEXT[lang])}</a>{rest}{ansicht}</nav>')

WIDERRUF_SEITE = {
    "de": {
        "titel": "Vertrag widerrufen",
        "beschreibung": "Widerrufsfunktion von Disorder119: Kaufvertrag online widerrufen, mit sofortiger Eingangsbestätigung per E-Mail.",
        "labels": {"agb": "AGB", "datenschutz": "Datenschutz", "impressum": "Impressum"},
        "inhalt": """<main class="konto-inhalt widerruf">
  <h1>Vertrag widerrufen</h1>
  <p class="widerruf__intro">Du kannst deinen Kauf innerhalb von 14 Tagen, nachdem du die Ware erhalten hast, ohne Angabe von Gründen widerrufen – auch schon vor dem Versand. Gib hier deine Angaben ein; im nächsten Schritt bestätigst du den Widerruf.</p>
  <p class="konto-meldung" id="wdMeldung" tabindex="-1" role="status" hidden></p>
  <form id="wdForm" class="konto-form widerruf__form" novalidate>
    <p class="widerruf__schritt">Schritt 1 von 2 · Angaben</p>
    <label class="konto-feld konto-feld--breit"><span>Dein Name</span>
      <input type="text" id="wdName" name="name" autocomplete="name" maxlength="120" required></label>
    <label class="konto-feld konto-feld--breit"><span>E-Mail-Adresse</span>
      <input type="email" id="wdEmail" name="email" autocomplete="email" maxlength="200" required>
      <small>Hierhin schicken wir die Eingangsbestätigung.</small></label>
    <label class="konto-feld konto-feld--breit"><span>Bestellung</span>
      <input type="text" id="wdBestellung" name="bestellnummer" autocomplete="off" maxlength="120" placeholder="D119-20260930-…" required>
      <small>Die Bestellnummer steht in deiner Bestellbestätigung. Findest du sie nicht, schreib Bestelldatum und Artikel hinein.</small></label>
    <fieldset class="widerruf__umfang">
      <legend>Was widerrufst du?</legend>
      <label><input type="radio" name="umfang" value="GANZ" checked> Die ganze Bestellung</label>
      <label><input type="radio" name="umfang" value="TEIL"> Nur einzelne Stücke</label>
    </fieldset>
    <label class="konto-feld konto-feld--breit" id="wdTeileFeld" hidden><span>Welche Stücke?</span>
      <textarea id="wdTeile" name="teile" maxlength="600" rows="3"></textarea></label>
    <label class="konto-feld konto-feld--breit"><span>Nachricht an uns (freiwillig)</span>
      <textarea id="wdNachricht" name="nachricht" maxlength="1000" rows="3"></textarea>
      <small>Einen Grund musst du nicht angeben.</small></label>
    <div class="widerruf__knoepfe"><button type="submit" class="konto-btn">Weiter zur Bestätigung</button></div>
  </form>
  <section class="widerruf__pruefen" id="wdPruefen" hidden>
    <p class="widerruf__schritt">Schritt 2 von 2 · Bestätigen</p>
    <h2 id="wdPruefenTitel" tabindex="-1">Stimmen deine Angaben?</h2>
    <dl class="widerruf__angaben" id="wdZusammenfassung"></dl>
    <p class="widerruf__intro">Mit „Widerruf bestätigen“ schickst du uns deine Widerrufserklärung. Du bekommst sofort eine Eingangsbestätigung per E-Mail.</p>
    <div class="widerruf__knoepfe">
      <button type="button" class="konto-btn widerruf__bestaetigen" id="wdBestaetigen">Widerruf bestätigen</button>
      <button type="button" class="konto-btn konto-btn--schlicht" id="wdAendern">Angaben ändern</button>
    </div>
  </section>
  <section class="widerruf__fertig" id="wdFertig" hidden>
    <h2 id="wdFertigTitel" tabindex="-1">Dein Widerruf ist eingegangen</h2>
    <p class="widerruf__intro" id="wdEingang"></p>
    <dl class="widerruf__angaben" id="wdBeleg"></dl>
    <p class="widerruf__intro" id="wdMailHinweis"></p>
    <div class="widerruf__knoepfe"><button type="button" class="konto-btn konto-btn--schlicht" id="wdDrucken">Beleg drucken oder speichern</button></div>
  </section>
  <noscript><p class="konto-meldung konto-meldung--fehler">Das Formular braucht JavaScript. Du kannst deinen Widerruf genauso gültig per E-Mail an {email} schicken.</p></noscript>
  <section class="widerruf__info">
    <div class="konto-block"><h2>So geht es weiter</h2>
      <ol>
        <li>Du bekommst sofort eine Eingangsbestätigung per E-Mail – mit deinen Angaben, Datum und Uhrzeit.</li>
        <li>Ist deine Bestellung noch nicht verschickt, halten wir sie an. Hat PayPal den Betrag nur reserviert, heben wir die Reservierung auf – dann wird nichts abgebucht. Sonst erstatten wir dir den vollen Betrag.</li>
        <li>Ist sie schon unterwegs oder bei dir: Schick die Ware innerhalb von 14 Tagen an die Adresse unten zurück, am besten mit Sendungsnummer. Die unmittelbaren Kosten der Rücksendung trägst du.</li>
        <li>Das Geld kommt über PayPal zurück, sobald die Ware bei uns ist oder du uns den Versand nachweist – spätestens 14 Tage nach Eingang deines Widerrufs. Beim Widerruf der ganzen Bestellung auch die Standard-Versandkosten.</li>
      </ol></div>
    <div class="konto-block"><h2>Rücksendeadresse</h2>
      <address class="widerruf__adresse"><span data-nosnippet>Joel Bittner — Disorder119<br>Nelseestraße 25<br>63739 Aschaffenburg<br>Deutschland</span></address></div>
    <div class="konto-block"><h2>Lieber per E-Mail oder Brief?</h2>
      <p>Das geht genauso: Schreib uns an {email} oder per Post an die Adresse oben. Die vollständige Widerrufsbelehrung steht in den <a href="{home}agb/">AGB</a>.</p></div>
  </section>
</main>""",
        "ui": {
            "name": "Name", "email": "E-Mail", "bestellung": "Bestellung", "umfang": "Erklärung",
            "umfangGanz": "Widerruf der ganzen Bestellung", "umfangTeil": "Widerruf für folgende Stücke",
            "nachricht": "Nachricht", "eingegangen": "Eingegangen", "vorgang": "Vorgang",
            "pflicht": "Bitte gib deinen Namen, deine E-Mail-Adresse und die Bestellung an – beim Teilwiderruf auch die Stücke.",
            "emailFalsch": "Diese E-Mail-Adresse sieht nicht vollständig aus. Bitte prüf sie noch einmal.",
            "sende": "Einen Moment …",
            "fehlerPruefung": "Die automatische Sicherheitsprüfung hat nicht geklappt. Lade die Seite neu oder schick uns deinen Widerruf per E-Mail an {kontakt} – das ist genauso gültig.",
            "fehlerZuOft": "Zu viele Versuche in kurzer Zeit. Bitte warte kurz oder schick uns deinen Widerruf per E-Mail an {kontakt}.",
            "fehlerAllgemein": "Das hat gerade nicht geklappt. Versuch es bitte gleich noch einmal oder schick uns deinen Widerruf per E-Mail an {kontakt} – das ist genauso gültig.",
            "eingangText": "Deine Widerrufserklärung ist am {zeit} bei uns eingegangen.",
            "mailGesendet": "Die Eingangsbestätigung mit allen Angaben ist an {email} unterwegs. Bewahre sie gut auf.",
            "mailFolgt": "Deine Erklärung ist sicher bei uns gespeichert. Die Eingangsbestätigung an {email} folgt in Kürze.",
        },
    },
    "en": {
        "titel": "Withdraw from contract",
        "beschreibung": "Disorder119 withdrawal function: withdraw from your purchase online and receive an immediate acknowledgement of receipt by email.",
        "labels": {"agb": "Terms", "datenschutz": "Privacy", "impressum": "Legal notice"},
        "inhalt": """<main class="konto-inhalt widerruf">
  <h1>Withdraw from contract</h1>
  <p class="widerruf__intro">You can withdraw from your purchase within 14 days of receiving the goods without giving any reason – even before they ship. Enter your details here; in the next step you confirm the withdrawal.</p>
  <p class="konto-meldung" id="wdMeldung" tabindex="-1" role="status" hidden></p>
  <form id="wdForm" class="konto-form widerruf__form" novalidate>
    <p class="widerruf__schritt">Step 1 of 2 · Details</p>
    <label class="konto-feld konto-feld--breit"><span>Your name</span>
      <input type="text" id="wdName" name="name" autocomplete="name" maxlength="120" required></label>
    <label class="konto-feld konto-feld--breit"><span>Email address</span>
      <input type="email" id="wdEmail" name="email" autocomplete="email" maxlength="200" required>
      <small>We send the acknowledgement of receipt to this address.</small></label>
    <label class="konto-feld konto-feld--breit"><span>Order</span>
      <input type="text" id="wdBestellung" name="bestellnummer" autocomplete="off" maxlength="120" placeholder="D119-20260930-…" required>
      <small>Your order number is in your order confirmation. If you cannot find it, enter the order date and the item instead.</small></label>
    <fieldset class="widerruf__umfang">
      <legend>What are you withdrawing from?</legend>
      <label><input type="radio" name="umfang" value="GANZ" checked> The whole order</label>
      <label><input type="radio" name="umfang" value="TEIL"> Only some pieces</label>
    </fieldset>
    <label class="konto-feld konto-feld--breit" id="wdTeileFeld" hidden><span>Which pieces?</span>
      <textarea id="wdTeile" name="teile" maxlength="600" rows="3"></textarea></label>
    <label class="konto-feld konto-feld--breit"><span>Message to us (optional)</span>
      <textarea id="wdNachricht" name="nachricht" maxlength="1000" rows="3"></textarea>
      <small>You do not have to give a reason.</small></label>
    <div class="widerruf__knoepfe"><button type="submit" class="konto-btn">Continue to confirmation</button></div>
  </form>
  <section class="widerruf__pruefen" id="wdPruefen" hidden>
    <p class="widerruf__schritt">Step 2 of 2 · Confirm</p>
    <h2 id="wdPruefenTitel" tabindex="-1">Are your details correct?</h2>
    <dl class="widerruf__angaben" id="wdZusammenfassung"></dl>
    <p class="widerruf__intro">“Confirm withdrawal” sends us your notice of withdrawal. You will immediately receive an acknowledgement of receipt by email.</p>
    <div class="widerruf__knoepfe">
      <button type="button" class="konto-btn widerruf__bestaetigen" id="wdBestaetigen">Confirm withdrawal</button>
      <button type="button" class="konto-btn konto-btn--schlicht" id="wdAendern">Change details</button>
    </div>
  </section>
  <section class="widerruf__fertig" id="wdFertig" hidden>
    <h2 id="wdFertigTitel" tabindex="-1">Your withdrawal has been received</h2>
    <p class="widerruf__intro" id="wdEingang"></p>
    <dl class="widerruf__angaben" id="wdBeleg"></dl>
    <p class="widerruf__intro" id="wdMailHinweis"></p>
    <div class="widerruf__knoepfe"><button type="button" class="konto-btn konto-btn--schlicht" id="wdDrucken">Print or save receipt</button></div>
  </section>
  <noscript><p class="konto-meldung konto-meldung--fehler">This form needs JavaScript. You can just as validly send us your withdrawal by email to {email}.</p></noscript>
  <section class="widerruf__info">
    <div class="konto-block"><h2>What happens next</h2>
      <ol>
        <li>You immediately receive an acknowledgement of receipt by email – with your details and the date and time.</li>
        <li>If your order has not shipped yet, we stop it. If PayPal has only reserved the amount, we release the reservation – nothing is charged. Otherwise we refund the full amount.</li>
        <li>If it is on its way or already with you: send the goods back to the address below within 14 days, ideally with a tracking number. You bear the direct cost of returning the goods.</li>
        <li>The money comes back via PayPal as soon as the goods are with us or you show us proof of dispatch – no later than 14 days after we receive your withdrawal. If you withdraw from the whole order, this includes the standard shipping costs.</li>
      </ol></div>
    <div class="konto-block"><h2>Return address</h2>
      <address class="widerruf__adresse"><span data-nosnippet>Joel Bittner — Disorder119<br>Nelseestraße 25<br>63739 Aschaffenburg<br>Germany</span></address></div>
    <div class="konto-block"><h2>Prefer email or post?</h2>
      <p>That works just as well: write to {email} or send a letter to the address above. The full withdrawal instructions are in the <a href="{home}agb/">terms and conditions</a>.</p></div>
  </section>
</main>""",
        "ui": {
            "name": "Name", "email": "Email", "bestellung": "Order", "umfang": "Notice",
            "umfangGanz": "Withdrawal from the whole order", "umfangTeil": "Withdrawal for these pieces",
            "nachricht": "Message", "eingegangen": "Received", "vorgang": "Reference",
            "pflicht": "Please enter your name, your email address and the order – and the pieces for a partial withdrawal.",
            "emailFalsch": "This email address does not look complete. Please check it again.",
            "sende": "One moment …",
            "fehlerPruefung": "The automatic security check did not work. Reload the page or send us your withdrawal by email to {kontakt} – that is just as valid.",
            "fehlerZuOft": "Too many attempts in a short time. Please wait a moment or send us your withdrawal by email to {kontakt}.",
            "fehlerAllgemein": "That did not work just now. Please try again in a moment or send us your withdrawal by email to {kontakt} – that is just as valid.",
            "eingangText": "We received your notice of withdrawal on {zeit} (German time).",
            "mailGesendet": "The acknowledgement of receipt with all details is on its way to {email}. Please keep it.",
            "mailFolgt": "Your notice is safely stored. The acknowledgement of receipt to {email} will follow shortly.",
        },
    },
    "fr": {
        "titel": "Se rétracter du contrat",
        "beschreibung": "Fonction de rétractation Disorder119 : rétracte-toi de ton achat en ligne et reçois immédiatement un accusé de réception par e-mail.",
        "labels": {"agb": "CGV", "datenschutz": "Confidentialité", "impressum": "Mentions légales"},
        "inhalt": """<main class="konto-inhalt widerruf">
  <h1>Se rétracter du contrat</h1>
  <p class="widerruf__intro">Tu peux te rétracter de ton achat dans les 14 jours suivant la réception des biens, sans avoir à te justifier – même avant l’expédition. Saisis tes informations ici ; à l’étape suivante, tu confirmes la rétractation.</p>
  <p class="konto-meldung" id="wdMeldung" tabindex="-1" role="status" hidden></p>
  <form id="wdForm" class="konto-form widerruf__form" novalidate>
    <p class="widerruf__schritt">Étape 1 sur 2 · Informations</p>
    <label class="konto-feld konto-feld--breit"><span>Ton nom</span>
      <input type="text" id="wdName" name="name" autocomplete="name" maxlength="120" required></label>
    <label class="konto-feld konto-feld--breit"><span>Adresse e-mail</span>
      <input type="email" id="wdEmail" name="email" autocomplete="email" maxlength="200" required>
      <small>Nous envoyons l’accusé de réception à cette adresse.</small></label>
    <label class="konto-feld konto-feld--breit"><span>Commande</span>
      <input type="text" id="wdBestellung" name="bestellnummer" autocomplete="off" maxlength="120" placeholder="D119-20260930-…" required>
      <small>Le numéro de commande figure dans ta confirmation de commande. Si tu ne le trouves pas, indique la date de commande et l’article.</small></label>
    <fieldset class="widerruf__umfang">
      <legend>De quoi te rétractes-tu ?</legend>
      <label><input type="radio" name="umfang" value="GANZ" checked> De toute la commande</label>
      <label><input type="radio" name="umfang" value="TEIL"> De certaines pièces seulement</label>
    </fieldset>
    <label class="konto-feld konto-feld--breit" id="wdTeileFeld" hidden><span>Quelles pièces ?</span>
      <textarea id="wdTeile" name="teile" maxlength="600" rows="3"></textarea></label>
    <label class="konto-feld konto-feld--breit"><span>Message (facultatif)</span>
      <textarea id="wdNachricht" name="nachricht" maxlength="1000" rows="3"></textarea>
      <small>Tu n’as pas à donner de motif.</small></label>
    <div class="widerruf__knoepfe"><button type="submit" class="konto-btn">Continuer vers la confirmation</button></div>
  </form>
  <section class="widerruf__pruefen" id="wdPruefen" hidden>
    <p class="widerruf__schritt">Étape 2 sur 2 · Confirmer</p>
    <h2 id="wdPruefenTitel" tabindex="-1">Tes informations sont-elles correctes ?</h2>
    <dl class="widerruf__angaben" id="wdZusammenfassung"></dl>
    <p class="widerruf__intro">« Confirmer la rétractation » nous envoie ta déclaration de rétractation. Tu reçois immédiatement un accusé de réception par e-mail.</p>
    <div class="widerruf__knoepfe">
      <button type="button" class="konto-btn widerruf__bestaetigen" id="wdBestaetigen">Confirmer la rétractation</button>
      <button type="button" class="konto-btn konto-btn--schlicht" id="wdAendern">Modifier</button>
    </div>
  </section>
  <section class="widerruf__fertig" id="wdFertig" hidden>
    <h2 id="wdFertigTitel" tabindex="-1">Ta rétractation a bien été reçue</h2>
    <p class="widerruf__intro" id="wdEingang"></p>
    <dl class="widerruf__angaben" id="wdBeleg"></dl>
    <p class="widerruf__intro" id="wdMailHinweis"></p>
    <div class="widerruf__knoepfe"><button type="button" class="konto-btn konto-btn--schlicht" id="wdDrucken">Imprimer ou enregistrer le justificatif</button></div>
  </section>
  <noscript><p class="konto-meldung konto-meldung--fehler">Ce formulaire nécessite JavaScript. Tu peux tout aussi valablement nous envoyer ta rétractation par e-mail à {email}.</p></noscript>
  <section class="widerruf__info">
    <div class="konto-block"><h2>La suite</h2>
      <ol>
        <li>Tu reçois immédiatement un accusé de réception par e-mail – avec tes informations, la date et l’heure.</li>
        <li>Si ta commande n’est pas encore expédiée, nous l’arrêtons. Si PayPal n’a fait que réserver le montant, nous levons la réservation – rien n’est débité. Sinon, nous te remboursons l’intégralité du montant.</li>
        <li>Si elle est en route ou déjà chez toi : renvoie les biens à l’adresse ci-dessous dans les 14 jours, de préférence avec un numéro de suivi. Les frais directs de renvoi sont à ta charge.</li>
        <li>L’argent te revient via PayPal dès que les biens sont chez nous ou que tu nous prouves l’envoi – au plus tard 14 jours après réception de ta rétractation. En cas de rétractation de toute la commande, les frais de livraison standard sont inclus.</li>
      </ol></div>
    <div class="konto-block"><h2>Adresse de retour</h2>
      <address class="widerruf__adresse"><span data-nosnippet>Joel Bittner — Disorder119<br>Nelseestraße 25<br>63739 Aschaffenburg<br>Allemagne</span></address></div>
    <div class="konto-block"><h2>Plutôt par e-mail ou par courrier ?</h2>
      <p>C’est tout aussi valable : écris-nous à {email} ou envoie une lettre à l’adresse ci-dessus. Les informations complètes sur la rétractation figurent dans les <a href="{home}agb/">CGV</a>.</p></div>
  </section>
</main>""",
        "ui": {
            "name": "Nom", "email": "E-mail", "bestellung": "Commande", "umfang": "Déclaration",
            "umfangGanz": "Rétractation de toute la commande", "umfangTeil": "Rétractation pour ces pièces",
            "nachricht": "Message", "eingegangen": "Reçue le", "vorgang": "Référence",
            "pflicht": "Indique ton nom, ton adresse e-mail et la commande – ainsi que les pièces en cas de rétractation partielle.",
            "emailFalsch": "Cette adresse e-mail ne semble pas complète. Vérifie-la encore une fois.",
            "sende": "Un instant …",
            "fehlerPruefung": "La vérification de sécurité automatique n’a pas fonctionné. Recharge la page ou envoie-nous ta rétractation par e-mail à {kontakt} – c’est tout aussi valable.",
            "fehlerZuOft": "Trop de tentatives en peu de temps. Attends un instant ou envoie-nous ta rétractation par e-mail à {kontakt}.",
            "fehlerAllgemein": "Cela n’a pas fonctionné. Réessaie dans un instant ou envoie-nous ta rétractation par e-mail à {kontakt} – c’est tout aussi valable.",
            "eingangText": "Nous avons reçu ta déclaration de rétractation le {zeit} (heure allemande).",
            "mailGesendet": "L’accusé de réception avec toutes les informations est en route vers {email}. Conserve-le bien.",
            "mailFolgt": "Ta déclaration est enregistrée en toute sécurité. L’accusé de réception vers {email} suit sous peu.",
        },
    },
}


def build_widerruf_pages():
    # Eigene, schlanke Seite wie Konto und Kasse - und bewusst ohne pwa.js,
    # damit die Passwort-Sperre des Shops die Widerrufsfunktion nie verdeckt.
    tmpl = (BASE / "widerruf_template.html").read_text(encoding="utf-8")
    shop_config = get_shop_config()
    kontakt = shop_config.get("email") or ""
    count = 0
    for lang in LANGS:
        seite = WIDERRUF_SEITE[lang]
        home = lang_home(lang)
        inhalt = seite["inhalt"].replace("{email}", legal_email_line(shop_config, lang)).replace("{home}", home)
        ui = {key: wert.replace("{kontakt}", kontakt or LEGAL_EMAIL_PENDING[lang]) for key, wert in seite["ui"].items()}
        out = tmpl
        out = out.replace("__HTML_LANG__", lang)
        out = out.replace("__META_TITLE__", esc(seite["titel"] + " | Disorder119"))
        out = out.replace("__META_DESC__", esc(seite["beschreibung"]))
        out = out.replace("__CANONICAL_URL__", SITE_URL.rstrip("/") + home + "widerruf/")
        out = out.replace("__HOME__", home)
        out = out.replace("__APP_CSS_VERSION__", APP_CSS_VERSION)
        out = out.replace("__KONTO_VERSION__", KONTO_ASSET_VERSION)
        out = out.replace("__WIDERRUF_VERSION__", WIDERRUF_ASSET_VERSION)
        out = out.replace("__THEME_VERSION__", THEME_CSS_VERSION)
        out = out.replace("__WIDERRUF_INHALT__", inhalt)
        out = out.replace("__WIDERRUF_LABEL__", esc(WIDERRUF_LINK_TEXT[lang]))
        out = out.replace("__AGB_LABEL__", esc(seite["labels"]["agb"]))
        out = out.replace("__DATENSCHUTZ_LABEL__", esc(seite["labels"]["datenschutz"]))
        out = out.replace("__IMPRESSUM_LABEL__", esc(seite["labels"]["impressum"]))
        out = out.replace("__SHOP_CONFIG_JSON__", json.dumps(shop_config, ensure_ascii=False))
        out = out.replace("__WIDERRUF_TEXT_JSON__", json.dumps(ui, ensure_ascii=False))
        leftover = re.findall(r"__[A-Z_]+__", out)
        if leftover:
            raise SystemExit(f"FEHLER: Platzhalter {leftover[0]} blieb in der Widerrufsseite stehen.")
        # Pflichtbeschriftungen nach § 356a BGB - nie versehentlich umformulieren.
        if lang == "de" and (">Vertrag widerrufen<" not in out or ">Widerruf bestätigen<" not in out):
            raise SystemExit("FEHLER: Widerrufsseite ohne die Beschriftungen 'Vertrag widerrufen' / 'Widerruf bestätigen'.")
        out_dir = (BASE / "widerruf") if lang == "de" else (BASE / lang / "widerruf")
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "index.html").write_text(out, encoding="utf-8")
        count += 1
    print(f"{count} Widerrufsseiten geschrieben ({len(LANGS)} Sprachen).")


def article_dir(lang, item_id):
    base = BASE if lang == "de" else BASE / lang
    return base / "artikel" / str(item_id)


def build_articles():
    shop_config = get_shop_config()
    for it in SOURCE_ITEMS:
        if not is_internal_product(it):
            continue
        for slug in {str(it.get("id") or ""), str(it.get("url_slug") or "")}:
            if not re.fullmatch(r"[0-9]+", slug):
                continue
            for lang in LANGS:
                page = article_dir(lang, slug) / "index.html"
                page.unlink(missing_ok=True)
                try:
                    page.parent.rmdir()
                except OSError:
                    pass
    count = 0
    de_pages_by_id = {}
    for it in ITEMS:
        if it.get("hidden_from_shop"):
            # Ein vorher öffentliches Stück kann jederzeit im Admin verborgen
            # werden. Bereits eingecheckte Seiten müssen beim Rebuild weg.
            for lang in LANGS:
                for identifier in {str(it.get("url_slug", it["id"])), str(it["id"])}:
                    old_page = article_dir(lang, identifier) / "index.html"
                    old_page.unlink(missing_ok=True)
            continue
        for lang in LANGS:
            page = build_page(it, shop_config, lang)
            item_dir = article_dir(lang, it.get("url_slug", it["id"]))
            item_dir.mkdir(parents=True, exist_ok=True)
            (item_dir / "index.html").write_text(page, encoding="utf-8")
            if str(it.get("url_slug",it["id"])) != str(it["id"]):
                # Keep previous product IDs usable; the edge emits a 301.
                legacy_dir=article_dir(lang,it["id"]); legacy_dir.mkdir(parents=True,exist_ok=True)
                (legacy_dir / "index.html").write_text(page.replace('<head>','<head><meta name="robots" content="noindex,follow"><meta http-equiv="refresh" content="0;url='+lang_home(lang)+'artikel/'+str(it['url_slug'])+'/">',1),encoding='utf-8')
            if lang == "de" and it.get("public_status") != "SOLD":
                de_pages_by_id[it["id"]] = page
            count += 1
    validate_shop_contact_consistency(shop_config, de_pages_by_id)
    print(f"{count} Produktseiten geschrieben ({len(ITEMS)} Artikel x {len(LANGS)} Sprachen).")


LASTMOD_PATH = BASE / "data" / "sitemap-lastmod.json"
_VERSION_PARAM = re.compile(r"\?v=[0-9a-f]+")


def page_fingerprint(segment, item, lang, public_items):
    """Fingerabdruck dessen, was eine Seite inhaltlich ausmacht.

    Aendert er sich, bekommt die URL in der Sitemap das heutige Datum als
    <lastmod>; sonst bleibt das gespeicherte Datum stehen. Ohne <lastmod> hat
    Google kein Signal, welche Seiten neu oder geaendert sind - gemessen am
    2026-09-16 waren nur rund 20 der ueber 700 Seiten im Index.
    """
    h = hashlib.sha1()
    if item is not None:
        h.update(json.dumps(item, sort_keys=True, ensure_ascii=False).encode("utf-8"))
        for rel in item.get("gallery") or []:
            datei = BASE / rel
            groesse = datei.stat().st_size if datei.is_file() else -1
            h.update(f"{rel}:{groesse}".encode("utf-8"))
    elif segment == "":
        # Die Startseite zeigt den oeffentlichen Katalog.
        for it in public_items:
            erstes = (it.get("gallery") or [""])[0]
            h.update(f"{it['id']}|{it.get('price')}|{it.get('public_status')}|{erstes}".encode("utf-8"))
    else:
        datei = BASE / lang_home(lang).strip("/") / segment / "index.html"
        text = datei.read_text(encoding="utf-8", errors="replace") if datei.is_file() else ""
        # Versionsparameter der Assets aendern sich bei jeder CSS-/JS-Aenderung,
        # ohne dass sich der Seiteninhalt aendert.
        h.update(_VERSION_PARAM.sub("", text).encode("utf-8"))
    return h.hexdigest()


LLMS_PATH = BASE / "llms.txt"

# ---------------------------------------------------------------- Oberflaeche
# assets/d119-ui.js/.css (04.11.2026, aus der UI-Vorschau uebernommen) auf der
# Startseite und jeder Produktseite; Link-Vorschaubilder assets/og/<id>.jpg
# (Foto, Marke, Titel, Preis, Groesse) fuer WhatsApp/Instagram.
def ui_tags():
    v = _asset_version("assets/d119-ui.js")[:8] + _asset_version("assets/d119-ui.css")[:4]
    # Stylesheet nicht blockierend und beides mit niedriger Prioritaet (Muster wie theme.css/newsletter.js:
    # sonst verdraengen die beiden Dateien auf dem Handy die erste Darstellung um rund eine Sekunde): die Kopf-Regeln der Startseite stehen inline in
    # index_template.html, alles andere (Slideshow, Teilen, Zuletzt angesehen ...) braucht es erst nach dem Laden.
    # Seit 05.11.2026 (Handy-Ladezeit) kommt d119-ui.css wie d119-ui.js erst nach dem ersten Bild
    # (rel="d119-spaet", assets/spaet-lader.js). Was schon beim ersten Bild gelten muss, steht inline:
    # Seitenuebergang, keine Scrollleiste unter den Vorschaubildern, Markenlink als 24-px-Tippziel (axe).
    sofort = ('<style>/* d119-ui: sofort gueltig, der Rest kommt mit assets/d119-ui.css nach dem Laden */'
              '@view-transition{navigation:auto}'
              '::view-transition-old(root){animation:ui-raus .22s ease-in both}'
              '::view-transition-new(root){animation:ui-rein .32s ease-out both}'
              '@keyframes ui-raus{to{opacity:0}}@keyframes ui-rein{from{opacity:0}}'
              '@media (prefers-reduced-motion:reduce){::view-transition-old(root),::view-transition-new(root){animation:none}}'
              '.gallery__thumbs{scrollbar-width:none}'
              '.info__brand{display:inline-flex;align-items:center;min-height:24px}</style>')
    return (f'\n{sofort}<link rel="d119-spaet" href="/assets/d119-ui.css?v={v}">'
            f'<noscript><link rel="stylesheet" href="/assets/d119-ui.css?v={v}"></noscript>'
            f'\n<script src="/assets/d119-ui.js?v={v}" type="text/d119-spaet" fetchpriority="low" defer></script>')


def og_bild_url(it, hero):
    return f"{SITE_URL}assets/og/{esc(str(it['id']))}.jpg"


def _og_schrift(groesse, fett=False):
    from PIL import ImageFont
    for name in (["arialbd.ttf", "Arial Bold.ttf"] if fett else ["arial.ttf", "Arial.ttf"]):
        for ordner in (Path("C:/Windows/Fonts"), Path("/usr/share/fonts/truetype/dejavu")):
            p = ordner / name
            if p.is_file():
                return ImageFont.truetype(str(p), groesse)
    try:
        return ImageFont.truetype("DejaVuSans-Bold.ttf" if fett else "DejaVuSans.ttf", groesse)
    except OSError:
        return ImageFont.load_default()


def _og_zeilen(draw, text, schrift, breite, max_zeilen):
    woerter, zeilen, aktuell = text.split(), [], ""
    for w in woerter:
        probe = (aktuell + " " + w).strip()
        if draw.textlength(probe, font=schrift) <= breite:
            aktuell = probe
        else:
            if aktuell:
                zeilen.append(aktuell)
            aktuell = w
        if len(zeilen) == max_zeilen:
            break
    if aktuell and len(zeilen) < max_zeilen:
        zeilen.append(aktuell)
    if len(zeilen) == max_zeilen and " ".join(zeilen) != text:
        zeilen[-1] = zeilen[-1].rstrip(".,") + " …"
    return zeilen


def og_bild_schreiben(it, ziel):
    """1200x630: Foto links, Marke/Titel/Preis/Groesse rechts, dunkler Grund."""
    from PIL import Image, ImageDraw
    bild = Image.new("RGB", (1200, 630), (17, 17, 17))
    draw = ImageDraw.Draw(bild)
    look = BASE / (it.get("look") or (it.get("gallery") or [""])[0] or "")
    if look.is_file():
        foto = Image.open(look).convert("RGBA")
        foto.thumbnail((540, 540))
        feld = Image.new("RGBA", (560, 630), (24, 24, 24, 255))
        feld.alpha_composite(foto, ((560 - foto.width) // 2, (630 - foto.height) // 2))
        bild.paste(feld.convert("RGB"), (0, 0))
    x = 610
    draw.text((x, 54), "DISORDER119 · ARCHIV", font=_og_schrift(24, True), fill=(160, 160, 160))
    draw.text((x, 110), (it.get("brand") or "").upper(), font=_og_schrift(46, True), fill=(242, 239, 231))
    y = 180
    for zeile in _og_zeilen(draw, item_title(it, "de"), _og_schrift(34), 540, 3):
        draw.text((x, y), zeile, font=_og_schrift(34), fill=(242, 239, 231))
        y += 44
    preis = fmt_price_de(it["price"]) if it.get("public_status") != "SOLD" and it.get("price", 0) > 0 else "SOLD"
    draw.text((x, y + 24), preis, font=_og_schrift(56, True), fill=(242, 239, 231))
    # Nur die Groesse (Inhaber 04.11.: Farbe und "Second Hand" klingen billig, das Teil steht fuer sich).
    if title_size(it, "de"):
        draw.text((x, y + 104), "Größe " + title_size(it, "de"), font=_og_schrift(26), fill=(170, 170, 170))
    draw.text((x, 560), "disorder119.com", font=_og_schrift(26, True), fill=(120, 120, 120))
    ziel.parent.mkdir(parents=True, exist_ok=True)
    bild.save(ziel, "JPEG", quality=82, optimize=True)


def build_og_bilder():
    public_items = [it for it in ITEMS if it.get("public_status") != "DRAFT"]
    og_dir = BASE / "assets" / "og"
    for it in public_items:
        og_bild_schreiben(it, og_dir / f"{it['id']}.jpg")
    # Verwaiste Bilder (Entwuerfe, geloeschte Artikel) weg.
    gueltig = {f"{it['id']}.jpg" for it in public_items}
    for alt in og_dir.glob("*.jpg"):
        if alt.name not in gueltig:
            alt.unlink()
    print(f"{len(public_items)} Link-Vorschaubilder (assets/og) geschrieben.")


def build_llms_txt():
    """llms.txt (llmstxt.org): Kurzbeschreibung des Shops fuer KI-Assistenten und
    Einkaufs-Agenten plus die Liste aller verfuegbaren Teile mit Preis, Groesse
    und Adresse. Ohne Anschrift (die bleibt im Impressum), ohne Entwuerfe.
    Wird bei jedem Build neu geschrieben; storefront-edge.js liefert die Datei
    an der Wurzel aus (ROOT_FILES)."""
    public_items = [it for it in ITEMS if it.get("public_status") != "DRAFT"]
    verfuegbar = [it for it in public_items if it.get("public_status") != "SOLD" and it.get("price", 0) > 0]
    verfuegbar.sort(key=lambda it: (it.get("brand") or "", -float(it.get("price") or 0), str(it["id"])))
    frei_ab = versandkostenfrei_ab_cents()
    try:
        email = json.loads(SHOP_CONFIG_PATH.read_text(encoding="utf-8")).get("email") or ""
    except (OSError, ValueError):
        email = ""
    marken = sorted({it.get("brand") for it in verfuegbar if it.get("brand")}, key=str.lower)
    site = SITE_URL.rstrip("/")
    zeilen = [
        "# Disorder119",
        "",
        "> Kuratiertes Archiv für Second-Hand-Designermode aus Deutschland: ausgewählte Teile von "
        + ", ".join(marken[:12]) + (" und weiteren" if len(marken) > 12 else "")
        + ". Jedes Teil ist im Shop nur 1× verfügbar, Zustand gebraucht, Fotos vom tatsächlichen Stück. "
        "Sprachen: Deutsch (/), Englisch (/en/), Französisch (/fr/).",
        "",
        "## Kaufen",
        "- Preise in EUR, Endpreise (Kleinunternehmer, keine Umsatzsteuer ausgewiesen).",
        "- Versand mit DHL aus Deutschland nach Deutschland und in alle EU-Länder; Versandkosten stehen in der Kasse"
        + (f", ab {frei_ab // 100} € Warenwert versandkostenfrei innerhalb Deutschlands" if frei_ab else "") + ".",
        "- Zahlung: PayPal, Apple Pay, Kreditkarte (über PayPal). Bezahlt wird erst beim Versand (Reservierung).",
        f"- Widerruf 14 Tage: {site}/widerruf/ · FAQ: {site}/faq/ · AGB: {site}/agb/ · Datenschutz: {site}/datenschutz/",
        f"- Kontakt: {email}" if email else "- Kontakt: über das Formular im Shop",
        "- Mieten einzelner Teile für Shootings/Events: " + site + "/mieten/",
        "",
        "## Maschinenlesbar (für Einkaufs-Agenten)",
        f"- Katalog als JSON (alle sichtbaren Teile, Preis, Größe, Bilder): {site}/data/catalog.json",
        f"- Produktfeed (Google-Merchant-Format): {site}/feed/google-merchant.xml · Englisch: {site}/feed/google-merchant-en.xml · Französisch: {site}/feed/google-merchant-fr.xml",
        f"- Sitemap: {site}/sitemap.xml",
        "- Jede Produktseite enthält schema.org Product + Offer als JSON-LD (Preis, Verfügbarkeit, Größe, Farbe, Zustand, Versand, Rückgabe).",
        "- Artikelnummer = Pfad: " + site + "/artikel/<nummer>/ (Englisch /en/artikel/<nummer>/, Französisch /fr/artikel/<nummer>/).",
        "- Impressum und Rechtstexte sind für Menschen auf der Seite erreichbar und werden bewusst nicht indexiert.",
        "",
        "## Verfügbare Teile",
    ]
    for it in verfuegbar:
        url = site + lang_home("de") + "artikel/" + str(it.get("url_slug", it["id"])) + "/"
        groesse = title_size(it, "de") or (it.get("size") or "")
        fakten = [f"{float(it['price']):.0f} €"]
        if groesse:
            fakten.append("Größe " + str(groesse))
        if it.get("color"):
            fakten.append(str(it["color"]))
        zeilen.append(f"- [{item_title(it, 'de')}]({url}): " + " · ".join(fakten))
    zeilen += markenseiten.llms_zeilen(_dieses_modul())
    zeilen += kategorieseiten.llms_zeilen(_dieses_modul())
    verkauft = len(public_items) - len(verfuegbar)
    if verkauft:
        zeilen += ["", f"Weitere {verkauft} Teile im Archiv sind verkauft und bleiben als Referenz sichtbar."]
    LLMS_PATH.write_text("\n".join(zeilen) + "\n", encoding="utf-8")


def build_sitemap():
    public_items = [it for it in ITEMS if it.get("public_status") != "DRAFT"]
    heute = datetime.date.today().isoformat()
    try:
        alt_stand = json.loads(LASTMOD_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        alt_stand = {}
    neu_stand = {}
    indexable_specials = [
        slug for slug in SPECIAL_PAGES
        if slug not in {"cart", "match", "chaos", "baukasten"} and slug not in PRIVATE_LEGAL_PAGES
    ]
    page_specs = (
        [("", None)]
        + [("artikel/" + str(it.get("url_slug", it["id"])) + "/", it) for it in public_items]
        + [(slug + "/", None) for slug in indexable_specials]
        + [(spec["segment"], None) for spec in catalog_page_specs()]
        + [(seg, None) for seg in markenseiten.sitemap_segmente(_dieses_modul())]
        + [(seg, None) for seg in kategorieseiten.sitemap_segmente(_dieses_modul())]
    )

    def url_entry(lang, segment, item=None):
        urls_by_lang = {l: SITE_URL.rstrip("/") + lang_home(l) + segment for l in LANGS}
        alt = "\n".join(
            f'    <xhtml:link rel="alternate" hreflang="{l}" href="{urls_by_lang[l]}"/>' for l in LANGS
        )
        alt += f'\n    <xhtml:link rel="alternate" hreflang="x-default" href="{urls_by_lang["de"]}"/>'
        images = ""
        if item:
            image_nodes = []
            for rel in item.get("gallery") or []:
                loc = html.escape(SITE_URL + rel, quote=True)
                image_nodes.append(f"    <image:image><image:loc>{loc}</image:loc></image:image>")
            if image_nodes:
                images = "\n" + "\n".join(image_nodes)
        loc = urls_by_lang[lang]
        fp = page_fingerprint(segment, item, lang, public_items)
        vorher = alt_stand.get(loc) or {}
        lastmod = vorher["lastmod"] if vorher.get("fp") == fp and vorher.get("lastmod") else heute
        neu_stand[loc] = {"fp": fp, "lastmod": lastmod}
        return (f"  <url>\n    <loc>{loc}</loc>\n    <lastmod>{lastmod}</lastmod>\n"
                f"{alt}{images}\n  </url>")

    entries = [url_entry(lang, seg, item) for seg, item in page_specs for lang in LANGS]
    body = "\n".join(entries)
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" '
        'xmlns:xhtml="http://www.w3.org/1999/xhtml" '
        'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n'
        f"{body}\n</urlset>\n"
    )
    (BASE / "sitemap.xml").write_text(xml, encoding="utf-8")
    LASTMOD_PATH.write_text(
        json.dumps(neu_stand, ensure_ascii=False, indent=1, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    print(f"sitemap.xml geschrieben ({len(entries)} indexierbare URLs, inklusive Produktbildern).")


CATALOG_PATH = BASE / "data" / "catalog.json"

# Felder, die der Client (assets/app.js) tatsaechlich fuer Grid, Filter,
# Match-Modus, Chaos-Modus und Outfit-Baukasten braucht (per grep auf
# it.<feld> in assets/app.js verifiziert). desc/desc_de/desc_en/desc_fr
# fehlen bewusst - die werden nur auf der einzelnen Produktseite gebraucht
# (dort direkt von build_page() aus ITEMS gerendert, nicht ueber diese
# JSON-Datei), nicht fuer alle 237 Artikel im Grid-Payload.
CATALOG_FIELDS = [
    "id", "article", "url_slug", "title", "brand", "price", "price_estimated",
    "public_status", "status", "category", "size", "color", "condition",
    "brightness", "gallery", "look",
    "department", "product_type", "taxonomy_category", "size_normalized",
    # Optionaler, fester Mietpreis (siehe /mieten/) - branchenueblich zeigt
    # kein Vermieter dem Kunden eine Berechnung/Formel, sondern legt pro
    # Stueck einen festen Preis fest (Vorbild: Rent the Runway, By Rotation).
    # Fehlt das Feld, zeigt die Mieten-Seite stattdessen "Preis auf Anfrage" -
    # kein Zwang, sofort den gesamten Bestand zu befuellen.
    "rental_price",
]


# Hover-Bild der Katalogkachel (Desktop). Bisher zeigte die Kachel beim
# Ueberfahren stur gallery[1] - bei rund 40 Artikeln ein Marken- oder
# Pflegeetikett, ein Detail oder ein nicht freigestelltes Foto. Jetzt kommt
# nur ein freigestelltes Foto in Frage, das den ganzen Artikel ungefaehr so
# zeigt wie das Titelbild. Grundlage ist die Freistellmaske (Alphakanal) der
# Vorschaubilder, abgestimmt am Katalog vom 17.09.2026:
#   - Detail- und Etikettfotos schneiden den Artikel links, rechts oder
#     grossflaechig oben an und zeigen kaum freien Hintergrund. Oben darf
#     der Kopf der Schaufensterpuppe stehen, mehr nicht.
#   - Nicht freigestellte Fotos haben keinen Alphakanal.
#   - Gesamtansichten decken sich in der Silhouette mit dem Titelbild
#     (Rueckansicht meist ueber 0,8, Seitenansicht um 0,5), ein einzeln
#     fotografiertes Etikett oder Detail kaum.
# Es gilt die Reihenfolge der Galerie: Das erste passende Foto wird
# gezeigt, meist wie bisher gallery[1]. Passt keines, wechselt die Kachel
# nicht: lieber kein Wechsel als ein Etikett.
HOVER_MASKE = (48, 72)
HOVER_RAND_MAX = 0.03        # Anteil deckender Pixel am linken/rechten Rand
HOVER_OBEN_MAX = 0.30        # dito am oberen Rand (dort steht der Puppenkopf)
HOVER_FREI_MIN = 0.40        # Anteil voll transparenter Pixel
HOVER_HALBTRANSPARENT_MAX = 0.12
HOVER_AEHNLICHKEIT_MIN = 0.25
HOVER_AEHNLICHKEIT_ANGESCHNITTEN = 0.60


def _hover_maske(path):
    """Kennwerte der Freistellmaske eines Galeriebilds, None ohne Alphakanal."""
    from PIL import Image

    quelle = BASE / thumb_path(path)
    if not quelle.is_file():
        quelle = BASE / path
    if not quelle.is_file():
        return None
    with Image.open(quelle) as im:
        if im.mode != "RGBA":
            return None
        alpha = im.getchannel("A").resize(HOVER_MASKE, Image.BILINEAR)
    breite, hoehe = HOVER_MASKE
    stufen = alpha.histogram()
    gesamt = breite * hoehe
    maske = alpha.point(lambda v: 255 if v > 128 else 0).convert("1")

    def rand(kasten):
        streifen = maske.crop(kasten)
        return streifen.histogram()[255] / (streifen.width * streifen.height)

    return {
        "maske": maske,
        "frei": sum(stufen[:9]) / gesamt,
        "halb": sum(stufen[9:247]) / gesamt,
        "rand": max(rand((0, 0, 2, hoehe)), rand((breite - 2, 0, breite, hoehe))),
        "oben": rand((0, 0, breite, 2)),
    }


def _hover_aehnlichkeit(a, b):
    from PIL import ImageChops

    schnitt = ImageChops.logical_and(a, b).histogram()[255]
    vereinigung = ImageChops.logical_or(a, b).histogram()[255]
    return schnitt / vereinigung if vereinigung else 0.0


def hover_image_path(it):
    """Foto fuer den Kachelwechsel beim Ueberfahren oder "" (kein Wechsel)."""
    gallery = it.get("gallery") or []
    if len(gallery) < 2:
        return ""
    titel = _hover_maske(gallery[0])
    if titel:
        rand_max = max(HOVER_RAND_MAX, titel["rand"] + HOVER_RAND_MAX)
        oben_max = max(HOVER_OBEN_MAX, titel["oben"] + 0.15)
        frei_min = min(HOVER_FREI_MIN, titel["frei"] - 0.10)
    else:
        rand_max, oben_max, frei_min = HOVER_RAND_MAX, HOVER_OBEN_MAX, HOVER_FREI_MIN
    for path in gallery[1:]:
        werte = _hover_maske(path)
        if (not werte or werte["rand"] > rand_max or werte["frei"] < frei_min
                or werte["halb"] > HOVER_HALBTRANSPARENT_MAX):
            continue
        # Ohne freigestelltes Titelbild fehlt der Vergleich; dann genuegt
        # der Zuschnitt.
        if not titel:
            return path
        # Fotos, die oben deutlich mehr anschneiden als das Titelbild, sind
        # entweder Nahaufnahmen (Aermel, Kragen) oder derselbe Gesamtblick,
        # naeher herangeholt - zum Beispiel ein Rock ohne den Kopf der Puppe.
        # Nur im zweiten Fall deckt sich die Silhouette klar.
        noetig = (HOVER_AEHNLICHKEIT_ANGESCHNITTEN if werte["oben"] > oben_max
                  else HOVER_AEHNLICHKEIT_MIN)
        if _hover_aehnlichkeit(titel["maske"], werte["maske"]) >= noetig:
            return path
    return ""


# Helle Ansicht: Viele Fotos sind etwas unterbelichtet - die hellsten Stellen
# (Puppenkopf, Tuell, helle Stoffe) liegen im Mittel bei 217 von 255. Auf
# reinem Weiss wirken sie dann matt. Gemessen wird am Kachelbild, nur am
# freigestellten Stueck; Massstab sind die Lichter (99,5-%-Wert). Der Faktor
# landet als --d119-hell am Bild (theme.css), die Datei bleibt unveraendert.
# Schwarze Stuecke ohne helle Stellen (Schuhe, Sonnenbrillen) werden nur
# wenig angehoben, damit Schwarz schwarz bleibt.
FOTO_HELL_ZIEL = 240
FOTO_HELL_MAX = 1.25
FOTO_HELL_DUNKEL = 130
FOTO_HELL_MAX_DUNKEL = 1.15
_FOTO_HELL_CACHE = {}


def foto_hell(path):
    """Aufhell-Faktor 1.0 bis 1.25 fuer die helle Ansicht, None ohne Foto."""
    if not path:
        return None
    if path in _FOTO_HELL_CACHE:
        return _FOTO_HELL_CACHE[path]
    from PIL import Image

    wert = None
    quelle = BASE / path
    if quelle.is_file():
        with Image.open(quelle) as im:
            if im.mode == "RGBA":
                maske = im.getchannel("A").point(lambda v: 255 if v > 200 else 0)
                stufen = im.convert("RGB").convert("L").histogram(mask=maske)
                gesamt = sum(stufen)
                if gesamt >= 500:
                    grenze, summe, lichter = gesamt * 0.995, 0, 255
                    for stufe, anzahl in enumerate(stufen):
                        summe += anzahl
                        if summe >= grenze:
                            lichter = max(stufe, 1)
                            break
                    obergrenze = FOTO_HELL_MAX if lichter >= FOTO_HELL_DUNKEL else FOTO_HELL_MAX_DUNKEL
                    wert = round(min(max(FOTO_HELL_ZIEL / lichter, 1.0), obergrenze), 2)
    _FOTO_HELL_CACHE[path] = wert
    return wert


def build_catalog_json():
    # Oeffentlicher Katalog fuer den Browser (assets/app.js laedt jetzt
    # /data/catalog.json statt /data/items.json). Zwei Gruende, warum das
    # eine eigene Datei sein muss statt einfach data/items.json direkt
    # auszuliefern: (1) DRAFT-Artikel duerfen nie ueber das Netzwerk
    # sichtbar sein, auch nicht im rohen JSON-Payload, bevor JS sie
    # herausfiltert - vorher waren sie das. (2) Markennormalisierung
    # (BRAND_ALIASES) passierte bisher nur im Python-Speicher fuer die
    # generierten HTML-Seiten, nie in der an den Browser ausgelieferten
    # items.json selbst - das Grid haette also unnormalisierte Markennamen
    # gesehen. catalog.json ist die einzige Quelle, die beides korrekt macht.
    public_items = [it for it in ITEMS if it.get("public_status") != "DRAFT"]
    catalog = []
    for it in public_items:
        row = {k: it.get(k) for k in CATALOG_FIELDS if k in it}
        row["grid_image"] = grid_thumb_path(it)
        catalog.append(row)
    for row, it in zip(catalog, public_items):
        if it.get("public_status") == "SOLD" and "price" in row:
            # Verkaufte Stuecke ohne Preis ausliefern (Inhaber 14.10.2026),
            # wie schon auf der Produktseite (article_data "price": 0).
            # Steht bewusst hier und nicht in der Schleife darueber: die ist
            # Anker fuer scripts/apply_focus_three_hardening.py.
            row["price"] = 0
            row.pop("price_estimated", None)
        hover = hover_image_cached(it)
        if hover:
            row["hover_image"] = hover
        hell = foto_hell(row.get("grid_image"))
        if hell:
            row["foto_hell"] = hell
        # Englischer Titel fuer /en/ (Kacheln, Warenkorb, Kasse, Match,
        # Baukasten, Universum): die Skripte nehmen ihn dort statt "title".
        row["title_en"] = english_title(it)
        farbe = farbe_en(it.get("color") or "")
        if farbe:
            row["color_en"] = farbe
        row["title_fr"] = french_title(it)
        couleur = french_color(it.get("color") or "")
        if couleur:
            row["color_fr"] = couleur
    CATALOG_PATH.write_text(
        json.dumps(catalog, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"catalog.json geschrieben ({len(catalog)} Artikel, {len(ITEMS) - len(public_items)} DRAFT ausgeschlossen).")


# ---------------------------------------------------------------- Merchant-Feed
# Google Merchant Center (kostenlose Produktlistings im Shopping-Tab und in der
# Suche): ein RSS-2.0-Feed mit Google-Attributen unter /feed/google-merchant.xml.
# Feste Versandpreise stammen aus derselben Konfiguration wie der Checkout.
# Dynamische Anbieter brauchen weiterhin die Merchant-Versandeinstellungen.
GOOGLE_CATEGORY = {
    "Jackets": "Apparel & Accessories > Clothing > Outerwear > Coats & Jackets",
    "Coats": "Apparel & Accessories > Clothing > Outerwear > Coats & Jackets",
    "Tops": "Apparel & Accessories > Clothing > Shirts & Tops",
    "Shirts": "Apparel & Accessories > Clothing > Shirts & Tops",
    "Knitwear": "Apparel & Accessories > Clothing > Shirts & Tops",
    "Pants": "Apparel & Accessories > Clothing > Pants",
    "Skirts": "Apparel & Accessories > Clothing > Skirts",
    "Dresses": "Apparel & Accessories > Clothing > Dresses",
    "Shoes": "Apparel & Accessories > Shoes",
    "Accessories": "Apparel & Accessories > Clothing Accessories",
}
GOOGLE_CATEGORY_BY_TYPE = {
    "Toaster": "Home & Garden > Kitchen & Dining > Kitchen Appliances > Toasters & Grills > Toasters",
    "Shorts": "Apparel & Accessories > Clothing > Shorts",
    "Swim Shorts": "Apparel & Accessories > Clothing > Swimwear",
    "Underwear Shorts": "Apparel & Accessories > Clothing > Underwear & Socks > Underwear",
    "Sleepwear": "Apparel & Accessories > Clothing > Sleepwear & Loungewear",
    "Hat": "Apparel & Accessories > Clothing Accessories > Hats",
    "Beanie": "Apparel & Accessories > Clothing Accessories > Hats",
    "Cap": "Apparel & Accessories > Clothing Accessories > Hats",
    "Belt": "Apparel & Accessories > Clothing Accessories > Belts",
    "Scarf": "Apparel & Accessories > Clothing Accessories > Scarves & Shawls",
    "Sunglasses": "Apparel & Accessories > Clothing Accessories > Sunglasses",
    "Backpack": "Luggage & Bags > Backpacks",
    "Bag": "Apparel & Accessories > Handbags, Wallets & Cases > Handbags",
    "Wallet": "Apparel & Accessories > Handbags, Wallets & Cases > Wallets & Money Clips",
}
MERCHANT_FEED_PATH = BASE / "feed" / "google-merchant.xml"
# Englischer Feed fuer die EU (seit 28.10.2026 liefert die Kasse in alle
# EU-Laender): Google zeigt einen Feed nur Nutzern seiner Sprache, und die
# Zielseite muss dieselbe Sprache haben - daher /en/-Produktseiten,
# englische Titel (english_titles.py) und desc_en. Im Merchant Center ist das
# eine eigene Datenquelle (Sprache Englisch, Laender EU).
MERCHANT_FEED_EN_PATH = BASE / "feed" / "google-merchant-en.xml"
MERCHANT_FEED_FR_PATH = BASE / "feed" / "google-merchant-fr.xml"
MERCHANT_FEED_TEXT = {
    "de": {"suffix": " – Second Hand", "home": "",
           "channel": "Kuratiertes Archiv für Designer-, Vintage- und Contemporary-Mode aus zweiter Hand.",
           "dep": {"Women": "Damen", "Men": "Herren"}},
    "en": {"suffix": " – Pre-Owned", "home": "en/",
           "channel": "Curated archive of pre-owned designer, vintage and contemporary fashion.",
           "dep": {"Women": "Women", "Men": "Men"}},
    "fr": {"suffix": " – Seconde main", "home": "fr/",
           "channel": "Archive sélectionnée de mode de créateurs, vintage et d'occasion.",
           "dep": {"Women": "Femme", "Men": "Homme"}},
}


def merchant_id(it):
    """Produkt-ID fuer Google = Artikelnummer (Inhaber 14.10.2026: Merchant Center
    mit denselben Nummern wie Excel, Manager und eBay). Nur wenn die Nummer auch
    die Adresse der Produktseite ist; alte Doppel (verkauft/Entwurf mit Shop-ID
    als Adresse) behalten ihre Shop-ID, damit keine ID zweimal vorkommt."""
    nummer = str(it.get("article") or "").strip()
    if nummer and str(it.get("url_slug", "")) == nummer:
        return nummer
    return str(it["id"])


def merchant_category(it):
    art = str(it.get("product_type") or "")
    cat = it.get("taxonomy_category") or it.get("category") or ""
    return GOOGLE_CATEGORY_BY_TYPE.get(art) or GOOGLE_CATEGORY.get(cat, "")


def merchant_description(it, lang="de"):
    from seo_text import description_snippet

    text = str(item_description(it, lang) or "").strip()
    auszug = description_snippet(text, 1500, display_name(it, lang)) if text else ""
    beschreibung = auszug or meta_description(it, lang)

    # Der Fliesstext endet vor "Details". Im Merchant-Feed fehlen dadurch
    # Suchmerkmale, die bereits fuer das einzelne Stueck dokumentiert sind.
    labels = {
        "de": ("Größe", "Farbe", "Material"),
        "en": ("Size", "Color", "Material"),
        "fr": ("Taille", "Couleur", "Matière"),
    }[lang]
    fakten = []
    if it.get("size"):
        fakten.append(f"{labels[0]}: {str(it['size']).split('/')[0].strip()}")
    farbe = item_color(it, lang)
    if farbe:
        fakten.append(f"{labels[1]}: {farbe}")
    material_zeile = re.search(
        r"(?im)^[ \t]*(?:Material|Matériau|Matière)[ \t]*:[ \t]*([^\r\n]+)", text
    )
    if material_zeile:
        material = material_zeile.group(1).strip(" .;")
        unbekannt = re.match(
            r"(?i)^(?:nicht angegeben|nicht bekannt|not specified|not stated|"
            r"unknown|non spécifi\w*|non indiqu\w*|inconnu\w*)\b", material
        )
        if material and len(material) <= 180 and not unbekannt:
            fakten.append(f"{labels[2]}: {material}")
    return beschreibung + (" " + ". ".join(fakten) + "." if fakten else "")


def merchant_shipping_xml(it, shipping_config, frei_cents):
    """g:shipping je Lieferland der Kasse (Deutschland + EU) mit Preis,
    Bearbeitungs- und Laufzeit - dieselben Zahlen wie in der Kasse."""
    from merchant_shipping import merchant_shipping_cents, merchant_shipping_entries

    def tag(name, value):
        return f"<{name}>{esc(str(value))}</{name}>"

    rows = merchant_shipping_entries(it, shipping_config)
    if not rows:
        # Dynamische Anbieter (Packlink): nur Deutschland, kostenlos ab Grenze.
        cents = merchant_shipping_cents(it, shipping_config)
        if cents is None and frei_cents and float(it["price"]) * 100 >= frei_cents:
            cents = 0
        return [] if cents is None else ["<g:shipping>" + tag("g:country", "DE") + tag("g:service", "DHL Standard")
                                         + tag("g:price", f"{cents / 100:.2f} EUR") + "</g:shipping>"]
    out = []
    for row in rows:
        teile = [tag("g:country", row["country"]), tag("g:service", row["service"]),
                 tag("g:price", f'{row["cents"] / 100:.2f} EUR'),
                 tag("g:min_handling_time", row["min_handling_time"]),
                 tag("g:max_handling_time", row["max_handling_time"])]
        if row["min_transit_time"] is not None:
            teile += [tag("g:min_transit_time", row["min_transit_time"]),
                      tag("g:max_transit_time", row["max_transit_time"])]
        out.append("<g:shipping>" + "".join(teile) + "</g:shipping>")
    return out


def build_merchant_feed():
    write_merchant_feed("de", MERCHANT_FEED_PATH)
    write_merchant_feed("en", MERCHANT_FEED_EN_PATH)
    write_merchant_feed("fr", MERCHANT_FEED_FR_PATH)


def write_merchant_feed(lang, path):
    def tag(name, value):
        return f"<{name}>{esc(str(value))}</{name}>"

    text = MERCHANT_FEED_TEXT[lang]
    frei_cents = versandkostenfrei_ab_cents()
    shipping_config = json.loads(SHOP_CONFIG_PATH.read_text(encoding='utf-8'))
    entries = []
    for it in ITEMS:
        if it.get("public_status") != "AVAILABLE" or float(it.get("price") or 0) <= 0:
            continue
        gallery = [g for g in (it.get("gallery") or []) if (BASE / g).is_file()]
        category = merchant_category(it)
        if not gallery or not category:
            continue
        link = SITE_URL + text["home"] + "artikel/" + str(it.get("url_slug", it["id"])) + "/"
        neu = bool(re.search(r"neu mit (original)?etikett", str(it.get("desc_de") or it.get("desc") or ""), re.I))
        dep = str(it.get("department") or "")
        felder = [
            tag("g:id", merchant_id(it)),
            tag("g:title", (display_name(it, lang) + text["suffix"])[:150]),
            tag("g:description", merchant_description(it, lang)[:5000]),
            tag("g:link", link),
            tag("g:image_link", SITE_URL + gallery[0]),
        ] + [tag("g:additional_image_link", SITE_URL + g) for g in gallery[1:11]] + [
            tag("g:availability", "in_stock"),
            # Meta-Shop (Instagram): ohne Bestandsangabe gelten Einzelstuecke als
            # "ausverkauft" und sind nicht taggbar. Google ignoriert das Feld.
            tag("g:quantity_to_sell_on_facebook", 1),
            tag("g:price", f'{float(it["price"]):.2f} EUR'),
            tag("g:condition", "new" if neu else "used"),
            tag("g:brand", it.get("brand") or "Disorder119"),
            tag("g:identifier_exists", "no"),
            tag("g:google_product_category", category),
            tag("g:product_type", " > ".join(p for p in (
                text["dep"].get(dep, ""),
                cat_tr(it.get("taxonomy_category") or it.get("category") or "", lang),
                str(it.get("product_type") or "")) if p)),
            tag("g:gender", {"Women": "female", "Men": "male"}.get(dep, "unisex")),
            tag("g:age_group", "adult"),
        ]
        if it.get("size"):
            felder.append(tag("g:size", str(it["size"]).split("/")[0].strip()[:100]))
        farbe = item_color(it, lang)
        if farbe:
            felder.append(tag("g:color", str(farbe)[:100]))
        felder += merchant_shipping_xml(it, shipping_config, frei_cents)
        entries.append("<item>" + "".join(felder) + "</item>")
    path.parent.mkdir(parents=True, exist_ok=True)
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>'
        "<title>Disorder119 – Designer Second Hand &amp; Vintage</title>"
        f"<link>{esc(SITE_URL + text['home'])}</link>"
        f"<description>{esc(text['channel'])}</description>\n"
        + "\n".join(entries) + "\n</channel></rss>\n"
    )
    path.write_text(xml, encoding="utf-8")
    print(f"feed/{path.name} geschrieben ({len(entries)} Artikel).")


def build_mobile_heroes():
    """Derive a smaller first-paint image; originals/order remain untouched."""
    from PIL import Image
    seen = set()
    for item in ITEMS:
        gallery = item.get("gallery") or []
        if not gallery or gallery[0] in seen:
            continue
        source = gallery[0]
        seen.add(source)
        src = BASE / source
        if not src.is_file():
            continue
        dest = BASE / mobile_hero_path(source)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(src) as image:
            image = image.convert("RGBA")
            image.thumbnail((600, 800), Image.Resampling.LANCZOS)
            image.save(dest, format="WEBP", quality=78, method=4)


# Ladezeit am PC (28.10.2026): Die Archivkachel ist dort hoechstens 307 px
# breit, geladen wurde aber immer die Anzeigefassung (720x960, 45-90 KB) -
# am normalen Monitor (Pixeldichte 1) rund doppelt so viele Pixel wie
# sichtbar, 650 von 790 KB Bildern der Startseite waren Ueberschuss. Dazu
# kommt eine Kachelfassung (grid, lange Kante 540 px, ~22 KB); per srcset
# waehlt der Browser sie nur, wenn sie fuer seine Pixeldichte reicht
# (bis ~1,3), Retina-Bildschirme bekommen weiter die Anzeigefassung.
# Das Hover-Foto kam bisher in voller Groesse (1200x1600, ~200 KB je
# Ueberfahren) und bekommt dieselben zwei Fassungen.
# Erzeugt wird nur, wenn das Quellbild neu ist oder sich geaendert hat
# (Pruefsumme in data/bildvarianten.json) - ein ausgetauschtes Foto bekommt
# so automatisch neue Fassungen. Die Originale bleiben unberuehrt.
GRID_BOX = (540, 540)
GRID_SRCSET_W = (405, 720)   # Breiten im srcset (3:4-Rahmen, lange Kante 540/960)
GRID_SIZES = "308px"         # groesste Kachelbreite ab 601 px Fenster (gemessen)
DISPLAY_BOX = (960, 960)
BILDVARIANTEN_PATH = BASE / "data" / "bildvarianten.json"
_HOVER_CACHE = {}


def grid_path(p):
    parts = p.rsplit("/", 1)
    return parts[0] + "/grid/" + parts[1] if len(parts) == 2 else p


def grid_srcset(p):
    """srcset Kachel-/Anzeigefassung oder "" (dann bleibt es beim src)."""
    if not p:
        return ""
    klein, gross = grid_path(p), display_path(p)
    if not ((BASE / klein).is_file() and (BASE / gross).is_file()):
        return ""
    return (f"/{klein} {GRID_SRCSET_W[0]}w, /{gross} {GRID_SRCSET_W[1]}w")


def hover_image_cached(it):
    key = tuple(it.get("gallery") or [])
    if key not in _HOVER_CACHE:
        _HOVER_CACHE[key] = hover_image_path(it)
    return _HOVER_CACHE[key]


def build_image_variants():
    from PIL import Image
    try:
        stand = json.loads(BILDVARIANTEN_PATH.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        stand = {}
    auftraege = {}
    for it in ITEMS:
        if it.get("public_status") == "DRAFT":
            continue
        gallery = it.get("gallery") or []
        if not gallery:
            continue
        auftraege[grid_path(gallery[0])] = (gallery[0], GRID_BOX)
        # Die Anzeigefassung des Titelbilds legt der Fotoimport an. Fehlt sie
        # (z. B. nach geaenderter Fotoreihenfolge, Artikel 9381), war die
        # Kachel am PC bisher ein kaputtes Bild - dann wird sie hier erzeugt.
        titel_display = display_path(gallery[0])
        if not (BASE / titel_display).is_file() or titel_display in stand:
            auftraege[titel_display] = (gallery[0], DISPLAY_BOX)
        hover = hover_image_cached(it)
        if hover:
            auftraege[grid_path(hover)] = (hover, GRID_BOX)
            auftraege[display_path(hover)] = (hover, DISPLAY_BOX)
    neu, erzeugt = {}, 0
    for ziel, (quelle, box) in sorted(auftraege.items()):
        src = BASE / quelle
        if not src.is_file():
            continue
        pruefsumme = hashlib.sha256(src.read_bytes()).hexdigest()[:16]
        dest = BASE / ziel
        neu[ziel] = pruefsumme
        if dest.is_file() and stand.get(ziel) == pruefsumme:
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(src) as image:
            meta = {k: image.info[k] for k in ("exif", "xmp") if image.info.get(k)}
            image = image.convert("RGBA")
            image.thumbnail(box, Image.Resampling.LANCZOS, reducing_gap=3.0)
            image.save(dest, format="WEBP", quality=90, method=4, **meta)
        erzeugt += 1
    if neu != stand:
        BILDVARIANTEN_PATH.write_text(json.dumps(neu, indent=0, sort_keys=True) + "\n", encoding="utf-8")
    print(f"Bildvarianten: {erzeugt} neu erzeugt, {len(neu)} aktuell.")


def build_thumbs():
    from PIL import Image
    THUMB_SIZE = (220, 293)
    count = 0
    for it in ITEMS:
        for g in it.get("gallery") or []:
            src = BASE / g
            if not src.is_file():
                continue
            dest = BASE / thumb_path(g)
            dest.parent.mkdir(parents=True, exist_ok=True)
            if dest.is_file():
                continue
            with Image.open(src) as im:
                im = im.convert("RGBA")
                im.thumbnail(THUMB_SIZE, Image.LANCZOS)
                im.save(dest, format="WEBP", quality=78, method=4)
            count += 1
    print(f"{count} Thumbnails erzeugt.")


def clean_old_flat_article_files():
    # Umstellung von artikel/{id}.html auf artikel/{id}/index.html (echte,
    # erweiterungslose URLs) - alte flache Dateien vom vorherigen Schema
    # muessen weg, sonst blieben sie als toter, nie mehr aktualisierter
    # Datenstand im Repo liegen.
    out_dir = BASE / "artikel"
    if not out_dir.is_dir():
        return
    removed = 0
    for f in out_dir.glob("*.html"):
        f.unlink()
        removed += 1
    if removed:
        print(f"{removed} alte artikel/*.html (Vorgaenger-Schema) entfernt.")


def main():
    clean_old_flat_article_files()
    build_image_variants()
    build_index()
    build_special_pages()
    build_account_pages()
    build_newsletter_pages()
    build_checkout_pages()
    build_widerruf_pages()
    build_mobile_heroes()
    build_articles()
    build_catalog_pages()
    build_markenseiten()
    build_kategorieseiten()
    build_catalog_json()
    build_merchant_feed()
    build_sitemap()
    build_llms_txt()
    build_og_bilder()
    if "--thumbs" in sys.argv:
        build_thumbs()


if __name__ == "__main__":
    main()
