/**
 * Design & Supply cookie consent dialog + consent manager.
 *
 * Categories:
 *   essential — always on (session cookies, no banner choice needed)
 *   analytics — Google Analytics 4. HARD-GATED: gtag.js is not loaded at all
 *               until the visitor grants analytics consent (window.dsLoadGA is
 *               defined in the head block injected by build.js).
 *   marketing — DesignForce email tracking (df). Wired to the spec's two
 *               functions: dfTrackConsent() on every page load while consent
 *               stands, dfTrackRevoke() on refusal/withdrawal.
 *
 * First visit shows a BLOCKING modal (page dimmed, scroll locked) until the
 * visitor accepts or rejects — both equal, one click each; access is never
 * conditioned on accepting. The choice is stored in localStorage
 * ("ds_consent") and re-applied on every page load. A [data-cookie-settings]
 * link (footer) reopens the dialog so consent can be withdrawn at any time;
 * reopened with a choice already stored, Esc closes it without changes.
 */
(function () {
  "use strict";
  var KEY = "ds_consent";

  function read() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY));
      return v && v.v === 1 && typeof v.analytics === "boolean" && typeof v.marketing === "boolean" ? v : null;
    } catch (e) { return null; }
  }
  function save(analytics, marketing) {
    try { localStorage.setItem(KEY, JSON.stringify({ v: 1, analytics: !!analytics, marketing: !!marketing, ts: Date.now() })); } catch (e) {}
  }

  // Best-effort removal of GA cookies when analytics consent is withdrawn.
  function clearGaCookies() {
    try {
      var names = (document.cookie || "").split(";").map(function (c) { return c.split("=")[0].trim(); });
      var domains = ["", "; Domain=" + location.hostname, "; Domain=." + location.hostname.replace(/^www\./, "")];
      names.forEach(function (n) {
        if (n === "_ga" || n.indexOf("_ga_") === 0) {
          domains.forEach(function (d) { document.cookie = n + "=; Max-Age=0; Path=/" + d; });
        }
      });
    } catch (e) {}
  }

  function apply(c) {
    if (c.analytics) {
      if (window.dsLoadGA) window.dsLoadGA();
    } else {
      clearGaCookies();
    }
    if (c.marketing) {
      if (window.dfTrackConsent) window.dfTrackConsent();
    } else {
      if (window.dfTrackRevoke) window.dfTrackRevoke();
    }
  }

  // ---- blocking dialog ------------------------------------------------------
  var BAR_ID = "ds-consent";
  var prevOverflow = null;

  function lockScroll() {
    prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
  }
  function unlockScroll() {
    document.documentElement.style.overflow = prevOverflow || "";
    prevOverflow = null;
  }
  function removeBanner() {
    var el = document.getElementById(BAR_ID);
    if (el) el.parentNode.removeChild(el);
    unlockScroll();
    document.removeEventListener("keydown", onKeydown, true);
    if (el && opener) opener.focus();
  }

  var allowEscClose = false, opener = null; // opener: where focus goes back to when the dialog closes
  function onKeydown(e) {
    var wrap = document.getElementById(BAR_ID);
    if (!wrap) return;
    if (e.key === "Escape" && allowEscClose) { removeBanner(); return; }
    if (e.key === "Tab") {
      // Keep keyboard focus inside the dialog while it blocks the page.
      var focusables = [].filter.call(wrap.querySelectorAll("button, input:not([disabled]), a[href]"), function (el) { return el.getClientRects().length; }); // not the closed choices
      if (!focusables.length) return;
      var first = focusables[0], last = focusables[focusables.length - 1], out = !wrap.contains(document.activeElement); // out: after a click on the dimmed page
      if (e.shiftKey && (out || document.activeElement === first)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (out || document.activeElement === last)) { e.preventDefault(); first.focus(); }
    }
  }

  function showBanner(existing) {
    removeBanner();
    opener = document.activeElement;
    allowEscClose = !!existing; // first-run: a choice must be made; reopened: Esc backs out
    var wrap = document.createElement("div");
    wrap.id = BAR_ID;
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "Cookie choices");
    wrap.innerHTML =
      '<style>' +
      '#ds-consent{position:fixed;inset:0;z-index:99999;background:rgba(15,29,25,.6);display:flex;align-items:center;justify-content:center;padding:18px;font-family:Inter,Arial,Helvetica,sans-serif}' +
      '#ds-consent .dsc-card{width:100%;max-width:560px;background:var(--pine);color:var(--mist);border:1px solid var(--slate-ink);border-radius:0;box-shadow:none;padding:22px 24px;max-height:calc(100vh - 36px);overflow-y:auto}' +
      '#ds-consent h2{margin:0 0 8px;font-size:17px;font-weight:600;color:var(--mist);font-family:inherit}' +
      '#ds-consent p{margin:0 0 14px;font-size:13.5px;line-height:1.6;color:var(--mist)}' +
      '#ds-consent a{color:var(--cyan);text-decoration:underline}' +
      '#ds-consent .dsc-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}' +
      '#ds-consent button{font:inherit;font-size:13.5px;font-weight:600;border-radius:2px;padding:10px 18px;cursor:pointer;border:1px solid transparent}' +
      '#ds-consent .dsc-accept{background:var(--cyan);color:var(--pine)}' +
      '#ds-consent .dsc-accept:hover{background:var(--mist)}' +
      '#ds-consent .dsc-plain{background:none;color:var(--mist);border-color:var(--mist)}' +
      '#ds-consent .dsc-plain:hover{border-color:var(--cyan);color:#fff}' +
      '#ds-consent .dsc-manage{display:none;border-top:1px solid var(--slate-ink);margin-top:14px;padding-top:12px}' +
      '#ds-consent.dsc-open .dsc-manage{display:block}#ds-consent :focus-visible{outline:2px solid var(--cyan);outline-offset:2px}' +
      '#ds-consent label{display:flex;gap:9px;align-items:flex-start;font-size:13.5px;margin:0 0 9px;color:var(--mist)}' +
      '#ds-consent label input{margin-top:3px;accent-color:var(--cyan)}' +
      '#ds-consent label b{color:#fff;font-weight:600}' +
      '#ds-consent .dsc-cat{color:var(--mist);font-size:12.5px;display:block}' +
      '@media (max-width:600px){#ds-consent{padding:0;align-items:flex-end}#ds-consent .dsc-card{border-radius:0;max-width:none}#ds-consent button{flex:1;min-width:120px}}' +
      '</style>' +
      '<div class="dsc-card">' +
      '<h2>Cookies on this site</h2>' +
      '<p>Essential cookies make the site work. With your permission we also use analytics cookies to understand how the site is used, and marketing cookies that connect your visit to an email we’ve sent you, or to the post, advert or QR code that brought you here, so we can follow up helpfully. See our <a href="/privacy-policy">privacy policy</a>.</p>' +
      '<div class="dsc-row">' +
      '<button type="button" class="dsc-accept" data-act="accept">Accept all</button>' +
      '<button type="button" class="dsc-plain" data-act="reject">Essential only</button>' +
      '<button type="button" class="dsc-plain" data-act="manage">Manage choices</button>' +
      '</div>' +
      '<div class="dsc-manage">' +
      '<label><input type="checkbox" checked disabled><span><b>Essential</b><span class="dsc-cat">Required for the site to function. Always on.</span></span></label>' +
      '<label><input type="checkbox" id="dsc-analytics"><span><b>Analytics</b><span class="dsc-cat">Google Analytics — anonymous usage statistics that help us improve the site.</span></span></label>' +
      '<label><input type="checkbox" id="dsc-marketing"><span><b>Marketing</b><span class="dsc-cat">Connects your visit to a Design &amp; Supply email you clicked, or to the post, advert or QR code that brought you here, so our team can follow up with relevant information.</span></span></label>' +
      '<div class="dsc-row" style="margin-top:4px"><button type="button" class="dsc-accept" data-act="save">Save choices</button></div>' +
      '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    lockScroll();
    document.addEventListener("keydown", onKeydown, true);

    if (existing) {
      var a = document.getElementById("dsc-analytics"), m = document.getElementById("dsc-marketing");
      if (a) a.checked = !!existing.analytics;
      if (m) m.checked = !!existing.marketing;
    }
    var firstBtn = wrap.querySelector("button[data-act=accept]");
    firstBtn.focus();
    requestAnimationFrame(function () { firstBtn.focus(); }); // again: at a #section address the browser jumps there next, which clears the focus

    wrap.addEventListener("click", function (e) {
      var btn = e.target.closest ? e.target.closest("button[data-act]") : null;
      if (!btn) return;
      var act = btn.getAttribute("data-act");
      if (act === "manage") { wrap.classList.toggle("dsc-open"); return; }
      var analytics, marketing;
      if (act === "accept") { analytics = true; marketing = true; }
      else if (act === "reject") { analytics = false; marketing = false; }
      else { // save
        analytics = !!(document.getElementById("dsc-analytics") || {}).checked;
        marketing = !!(document.getElementById("dsc-marketing") || {}).checked;
      }
      save(analytics, marketing);
      apply({ analytics: analytics, marketing: marketing });
      removeBanner();
    });
  }

  // Reopen from the footer "Cookies" link (withdrawal path).
  window.dsCookieSettings = function () { showBanner(read()); };

  function init() {
    document.addEventListener("click", function (e) {
      var link = e.target.closest ? e.target.closest("[data-cookie-settings]") : null;
      if (link) { e.preventDefault(); window.dsCookieSettings(); opener = link; } // Safari doesn't focus a clicked link
    });
    var c = read();
    if (c) apply(c);          // returning visitor: re-apply on every page load (per spec)
    else showBanner(null);    // first visit: blocking dialog until they choose
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
