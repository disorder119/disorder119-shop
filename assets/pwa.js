(function () {
  "use strict";

  // Nur disorder119.com spricht mit dem Live-Server (api.disorder119.com
  // erlaubt keine anderen Herkuenfte). Lokale Vorschau und die Browser-Tests
  // der CI (127.0.0.1) laufen wie bisher ohne Server - sonst meldet jede
  // Seite CORS-Fehler in der Konsole. Laeuft vor app.js/article.js.
  // Der Testshop test.disorder119.com ist beim Ausliefern auf
  // api-test.disorder119.com umgebogen (shop-worker/sandbox-edge.js).
  if (!/^((www|test)\.)?disorder119\.com$/i.test(location.hostname)) {
    ["SHOP_CONFIG", "ARTICLE_SHOP_CONFIG"].forEach(function (name) {
      if (window[name] && typeof window[name] === "object") window[name].shopWorkerUrl = "";
    });
  }

  var RUNTIME = "/assets/pwa-runtime.js?v=20261008-1";

  function loadRuntime() {
    // Handy-Ladezeit (05.11.2026): die Runtime (Service Worker, Sperre, Promos, Lightbox …)
    // erst nach dem ersten Bild holen - vorher teilt sie sich die Leitung mit dem Foto.
    if (document.readyState !== "complete") {
      window.addEventListener("load", function () { setTimeout(loadRuntime, 0); }, { once: true });
      return;
    }
    if (document.querySelector('script[data-d119-pwa-runtime]')) return;
    var script = document.createElement("script");
    script.src = RUNTIME;
    script.async = false;
    script.setAttribute("data-d119-pwa-runtime", "");
    (document.head || document.documentElement).appendChild(script);
  }

  // Rest der befristeten Passwort-Sperre vom September 2026 (abgelaufen, entfernt).
  try { localStorage.removeItem("d119_temp_private_until"); } catch (e) {}
  loadRuntime();
})();
