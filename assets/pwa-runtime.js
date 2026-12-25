(function () {
  "use strict";

  var standalone = false;
  try {
    standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  } catch (e) {
    standalone = window.navigator.standalone === true;
  }
  document.documentElement.setAttribute("data-display-mode", standalone ? "standalone" : "browser");

  // Passwort-Sperre (in der Admin-App schaltbar): als Erstes laden, damit ein
  // gesperrter Shop so kurz wie moeglich sichtbar ist.
  if (!document.querySelector('script[data-d119-site-lock]')) {
    var siteLockScript = document.createElement("script");
    siteLockScript.src = "/assets/site-lock.js?v=20261008-1";
    siteLockScript.async = false;
    siteLockScript.setAttribute("data-d119-site-lock", "");
    document.head.appendChild(siteLockScript);
  }

  // iOS Safari can ignore viewport zoom restrictions. Load the dedicated
  // iPhone/iPad guard on every shop page while leaving other platforms alone.
  if (!document.querySelector('script[data-d119-ios-zoom-lock]')) {
    var zoomLockScript = document.createElement("script");
    zoomLockScript.src = "/assets/ios-zoom-lock.js?v=20260924-1";
    zoomLockScript.async = false;
    zoomLockScript.setAttribute("data-d119-ios-zoom-lock", "");
    document.head.appendChild(zoomLockScript);
  }

  var ARTICLE_NAV_KEY = "disorder119_article_nav_v2";
  var ARTICLE_NAV_TTL_MS = 2 * 60 * 60 * 1000;
  var PRODUCT_CSS_ID = "d119-product-page-v4";

  function articleIdFromHref(href) {
    var match = /\/artikel\/(\d+)\/?/i.exec(href || "");
    return match ? String(match[1]) : "";
  }

  function saveCatalogSequence(ids) {
    if (!Array.isArray(ids) || ids.length < 2) return;
    var clean = [];
    var seen = {};
    ids.forEach(function (id) {
      id = String(id || "");
      if (!id || seen[id]) return;
      seen[id] = true;
      clean.push(id);
    });
    if (clean.length < 2) return;
    try {
      window.sessionStorage.setItem(ARTICLE_NAV_KEY, JSON.stringify({
        ids: clean,
        savedAt: Date.now(),
        sourcePath: location.pathname + location.search
      }));
    } catch (e) {}
  }

  // Capture the exact rendered catalogue order before entering a product.
  // This preserves active filters and sorting across previous/next navigation.
  function captureCatalogSequenceBeforeOpen(event) {
    var target = event.target;
    if (!target || !target.closest) return;

    var plate = target.closest("a.plate");
    if (!plate) return;

    var grid = document.getElementById("grid");
    if (!grid || !grid.contains(plate)) return;
    if (target.closest("button, input, select, textarea, [data-brand-filter]")) return;

    var clickedId = articleIdFromHref(plate.getAttribute("href") || plate.href);
    if (!clickedId) return;

    var simpleLeftClick = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    if (simpleLeftClick) event.preventDefault();

    var loadMore = document.getElementById("loadMoreBtn");
    var guard = 0;
    while (loadMore && !loadMore.classList.contains("hidden") && guard < 100) {
      loadMore.click();
      guard += 1;
    }

    var ids = [];
    Array.prototype.forEach.call(grid.querySelectorAll("a.plate[href*='/artikel/']"), function (link) {
      var id = articleIdFromHref(link.getAttribute("href") || link.href);
      if (id) ids.push(id);
    });

    if (ids.indexOf(clickedId) !== -1) saveCatalogSequence(ids);
    if (simpleLeftClick) location.href = plate.href;
  }

  document.addEventListener("click", captureCatalogSequenceBeforeOpen, true);

  function loadStoredSequence(currentId) {
    try {
      var raw = window.sessionStorage.getItem(ARTICLE_NAV_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || !Array.isArray(data.ids)) return null;
      if (!data.savedAt || Date.now() - Number(data.savedAt) > ARTICLE_NAV_TTL_MS) return null;

      var ids = data.ids.map(function (id) { return String(id); }).filter(Boolean);
      if (ids.length < 2 || ids.indexOf(String(currentId)) === -1) return null;
      return ids;
    } catch (e) {
      return null;
    }
  }

  function copyFor(lang) {
    var labels = {
      de: {
        prev: "← Vorheriger",
        archive: "Zum Archiv",
        next: "Nächster →",
        prevAria: "Zum vorherigen Artikel",
        archiveAria: "Zum Archiv",
        nextAria: "Zum nächsten Artikel",
        navAria: "Artikelnavigation",
        menuAria: "Archiv öffnen",
        cartAria: "Shopping Bag öffnen"
      },
      en: {
        prev: "← Previous",
        archive: "To archive",
        next: "Next →",
        prevAria: "Go to previous item",
        archiveAria: "To archive",
        nextAria: "Go to next item",
        navAria: "Item navigation",
        menuAria: "Open archive",
        cartAria: "Open shopping bag"
      },
      fr: {
        prev: "← Précédent",
        archive: "Vers l’archive",
        next: "Suivant →",
        prevAria: "Voir l’article précédent",
        archiveAria: "Vers l’archive",
        nextAria: "Voir l’article suivant",
        navAria: "Navigation des articles",
        menuAria: "Ouvrir l’archive",
        cartAria: "Ouvrir le Shopping Bag"
      }
    };
    return labels[lang] || labels.de;
  }

  function prefixFor(lang) {
    return lang === "de" ? "/" : "/" + lang + "/";
  }

  function installProductLayout(lang) {
    if (!document.getElementById(PRODUCT_CSS_ID)) {
      var css = document.createElement("link");
      css.id = PRODUCT_CSS_ID;
      css.rel = "stylesheet";
      css.href = "/assets/product-page-v4.css?v=20260911-1";
      document.head.appendChild(css);
    }

    var head = document.querySelector(".page-head");
    var brand = document.querySelector(".page-head__brand");
    if (head && brand && !head.querySelector(".page-head__menu")) {
      var menu = document.createElement("a");
      menu.className = "page-head__menu";
      menu.href = prefixFor(lang);
      menu.setAttribute("aria-label", copyFor(lang).menuAria);
      menu.innerHTML = "<span></span><span></span><span></span>";
      head.insertBefore(menu, brand);
    }

    var cart = document.getElementById("pageHeadCart");
    if (cart) cart.setAttribute("aria-label", copyFor(lang).cartAria);
  }

  function ensureArticleNavShell(lang) {
    var existing = document.querySelector(".article-sequence-nav");
    if (existing) return existing;

    var copy = copyFor(lang);
    var nav = document.createElement("nav");
    nav.className = "article-sequence-nav";
    nav.setAttribute("aria-label", copy.navAria);

    var previous = document.createElement("a");
    previous.className = "article-sequence-nav__link article-sequence-nav__link--prev";
    previous.textContent = copy.prev;
    previous.setAttribute("aria-label", copy.prevAria);
    previous.style.visibility = "hidden";

    var archive = document.createElement("a");
    archive.className = "article-sequence-nav__link article-sequence-nav__link--archive";
    archive.href = prefixFor(lang);
    archive.textContent = copy.archive;
    archive.setAttribute("aria-label", copy.archiveAria);

    var next = document.createElement("a");
    next.className = "article-sequence-nav__link article-sequence-nav__link--next";
    next.textContent = copy.next;
    next.setAttribute("aria-label", copy.nextAria);
    next.style.visibility = "hidden";

    nav.appendChild(previous);
    nav.appendChild(archive);
    nav.appendChild(next);

    var product = document.querySelector(".product");
    if (product && product.parentNode) product.parentNode.insertBefore(nav, product);
    else document.body.appendChild(nav);
    return nav;
  }

  function renderArticleSequence(ids, currentId, lang) {
    var currentIndex = ids.indexOf(String(currentId));
    if (currentIndex < 0 || ids.length < 2) return;

    var previousId = ids[(currentIndex - 1 + ids.length) % ids.length];
    var nextId = ids[(currentIndex + 1) % ids.length];
    if (!previousId || !nextId) return;

    var prefix = prefixFor(lang);
    var nav = ensureArticleNavShell(lang);
    var previous = nav.querySelector(".article-sequence-nav__link--prev");
    var next = nav.querySelector(".article-sequence-nav__link--next");

    previous.href = prefix + "artikel/" + encodeURIComponent(previousId) + "/";
    previous.rel = "prev";
    previous.style.visibility = "visible";

    next.href = prefix + "artikel/" + encodeURIComponent(nextId) + "/";
    next.rel = "next";
    next.style.visibility = "visible";

    if (!document.querySelector('link[rel="prev"][data-d119-sequence]')) {
      var headPrev = document.createElement("link");
      headPrev.rel = "prev";
      headPrev.href = previous.href;
      headPrev.setAttribute("data-d119-sequence", "");
      document.head.appendChild(headPrev);
    }
    if (!document.querySelector('link[rel="next"][data-d119-sequence]')) {
      var headNext = document.createElement("link");
      headNext.rel = "next";
      headNext.href = next.href;
      headNext.setAttribute("data-d119-sequence", "");
      document.head.appendChild(headNext);
    }
  }

  function initArticleSequence() {
    var current = window.ARTICLE_ITEM;
    if (!current || !current.id || !/\/(?:en\/|fr\/)?artikel\/\d+\/?$/i.test(location.pathname)) return;

    var lang = window.ARTICLE_LANG || "de";
    var currentId = String(current.id);

    installProductLayout(lang);
    ensureArticleNavShell(lang);

    var stored = loadStoredSequence(currentId);
    if (stored) {
      renderArticleSequence(stored, currentId, lang);
      return;
    }
    // Seit 04.11.2026 stehen Vorheriger/Naechster (Standardreihenfolge) schon im HTML
    // (build_site.py sequenz_nachbarn) - dann nichts nachladen.
    var shell = ensureArticleNavShell(lang);
    var serverNext = shell.querySelector(".article-sequence-nav__link--next");
    if (serverNext && serverNext.getAttribute("href")) return;

    // Directly opened product pages use the normal public archive fallback:
    // AVAILABLE items only, never SOLD. The navigation shell is reserved from
    // first paint so asynchronous catalogue loading does not shift the page.
    function loadFallbackSequence() {
      fetch("/data/catalog.json", { cache: "no-store" })
      .then(function (response) {
        if (!response.ok) throw new Error("catalog HTTP " + response.status);
        return response.json();
      })
      .then(function (items) {
        if (!Array.isArray(items)) return;
        var available = items.filter(function (item) {
          return item && item.id && item.public_status === "AVAILABLE";
        });
        available.sort(function (a, b) {
          var av = typeof a.brightness === "number" ? a.brightness : 0.5;
          var bv = typeof b.brightness === "number" ? b.brightness : 0.5;
          return bv - av;
        });
        var ids = available.map(function (item) { return String(item.id); });
        if (ids.indexOf(currentId) === -1) return;
        renderArticleSequence(ids, currentId, lang);
      })
      .catch(function () {
        // Navigation is optional. Never block the product page on failure.
      });
    }

    // The 170 KB catalogue only powers optional previous/next links. Let the
    // already-preloaded product hero paint first so this request and JSON
    // parsing cannot compete with the mobile LCP.
    function scheduleFallbackSequence() {
      window.setTimeout(loadFallbackSequence, 2500);
    }
    if (document.readyState === "complete") scheduleFallbackSequence();
    else window.addEventListener("load", scheduleFallbackSequence, { once: true });
  }

  initArticleSequence();

  if (!("serviceWorker" in navigator)) return;
  var secureEnough = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if (!secureEnough) return;

  function registerWorker() {
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(function (error) {
      console.warn("Disorder119 App-Service-Worker konnte nicht registriert werden.", error);
    });
  }

  // Die Runtime kommt seit 05.11.2026 erst nach "load" (pwa.js) - dann sofort planen.
  function nachDemLaden() {
    if (standalone) {
      registerWorker();
      return;
    }
    window.setTimeout(registerWorker, 3500);
  }
  if (document.readyState === "complete") nachDemLaden();
  else window.addEventListener("load", nachDemLaden, { once: true });
})();

/* UNIVERSE_V2_ROUTE_GUARD — the old /chaos/ runtime contained game code and
   lived inside the heavy archive bundle. Keep old URLs compatible, but route
   every normal Universe entry to the dedicated, game-free renderer. */
(function () {
  "use strict";

  function langPrefixFromPath(path) {
    var match = /^\/(en|fr)(?:\/|$)/.exec(path || "");
    return match ? "/" + match[1] + "/" : "/";
  }
  function isLegacyUniverse(path) {
    return /^\/(?:en\/|fr\/)?chaos\/?$/i.test(path || "");
  }
  function universePath(path) {
    return langPrefixFromPath(path) + "universe/";
  }

  // Direct links/bookmarks to the former route remain valid.
  if (isLegacyUniverse(location.pathname)) {
    location.replace(universePath(location.pathname) + location.search + location.hash);
    return;
  }

  // Remove all visible game entry points from the shared archive shell. The
  // detached legacy code is never entered because Universe navigation below
  // always performs a real navigation to the standalone renderer.
  var gameStyle = document.createElement("style");
  gameStyle.textContent = "[data-d119-game-launch],.chaos-game{display:none!important}";
  document.head.appendChild(gameStyle);

  document.addEventListener("click", function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var target = event.target;
    if (!target || !target.closest) return;
    var link = target.closest('a[data-mode-view="chaos"]');
    if (!link) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    location.assign(universePath(location.pathname));
  }, true);

  // Browser back/forward can otherwise restore the old in-page /chaos/ state.
  window.addEventListener("popstate", function () {
    if (isLegacyUniverse(location.pathname)) location.replace(universePath(location.pathname));
  });
})();
