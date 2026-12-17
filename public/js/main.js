/* Design & Supply — site behaviour (header/footer markup is baked in by build.js) */
(function () {
  "use strict";

  document.addEventListener("DOMContentLoaded", function () {
    // Doors-manufactured ticker (home page). Baseline figure that grows by 100
    // each week, computed from a fixed anchor date so every visitor sees the
    // same, ever-increasing number. Animates a short count-up on load.
    var doors = document.getElementById("doors-made");
    if (doors) {
      var BASE = 150124;
      var ANCHOR = Date.UTC(2026, 6, 21); // 21 Jul 2026 baseline
      var WEEK = 604800000; // 7 days in ms
      var weeks = Math.floor((Date.now() - ANCHOR) / WEEK);
      if (weeks < 0) weeks = 0;
      var target = BASE + weeks * 100;
      var fmt = function (n) { return n.toLocaleString("en-GB"); };
      var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduce || !window.requestAnimationFrame) {
        doors.textContent = fmt(target);
      } else {
        var from = Math.max(BASE - 100, target - 240), t0 = null, dur = 1400;
        var step = function (ts) {
          if (t0 === null) t0 = ts;
          var p = Math.min((ts - t0) / dur, 1);
          var eased = 1 - Math.pow(1 - p, 3);
          doors.textContent = fmt(Math.round(from + (target - from) * eased));
          if (p < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }
    }

    // Active nav item
    var page = document.body.getAttribute("data-page");
    if (page) {
      var active = document.querySelector('[data-nav~="' + page + '"]');
      if (active) { active.classList.add("active"); active.querySelector("a").setAttribute("aria-current", "true"); }
    }
    document.querySelectorAll('.nav a[href="' + location.pathname + '"]').forEach(function (a) { a.setAttribute("aria-current", "page"); });

    // Mobile nav
    var toggle = document.getElementById("navToggle");
    if (toggle) {
      toggle.addEventListener("click", function () {
        var open = document.body.classList.toggle("nav-open");
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
      });
      // Escape closes the menu and returns focus to the toggle; tabbing out of the menu closes it,
      // so focus never sits on a link hidden behind the open panel.
      var nav = document.getElementById("nav");
      var closeNav = function (refocus) {
        document.body.classList.remove("nav-open");
        toggle.setAttribute("aria-expanded", "false");
        if (refocus) toggle.focus();
      };
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && document.body.classList.contains("nav-open")) closeNav(true);
      });
      // A link to a section of the page you are on doesn't reload it, so close the menu to show that section.
      if (nav) nav.addEventListener("click", function (e) {
        if (!e.defaultPrevented && e.target.closest("a")) closeNav(false);
      });
      if (nav) document.addEventListener("focusin", function (e) {
        if (document.body.classList.contains("nav-open") && !nav.contains(e.target) && e.target !== toggle) closeNav(false);
      });
    }

    // Menu items with a list. The first tap opens the list and the second follows the link, on small
    // screens and by touch on wide ones. Hover and keyboard focus open it in style.css.
    document.querySelectorAll(".nav > li").forEach(function (li) {
      var dd = li.querySelector(".dropdown");
      var link = li.querySelector("a.nav-link");
      if (!dd || !link) return;
      var firstTap = false;
      link.addEventListener("pointerdown", function (e) {
        firstTap = e.pointerType === "touch" && getComputedStyle(dd).visibility !== "visible";
      });
      link.addEventListener("click", function (e) {
        var small = window.innerWidth <= 1120;
        if (small ? li.classList.contains("open") : !firstTap || !e.detail) return; // no detail: the Enter key
        e.preventDefault();
        li.classList.remove("dd-off");
        if (small) { li.classList.add("open"); link.setAttribute("aria-expanded", "true"); }
      });
      // The small-screen menu says which items open a list (read out, and drawn as a chevron). On wide screens CSS opens it, so say nothing.
      var state = function () { if (window.innerWidth <= 1120) link.setAttribute("aria-expanded", li.classList.contains("open")); else link.removeAttribute("aria-expanded"); };
      state(); window.addEventListener("resize", state);
      // Following a link shuts the list, so it isn't left over a section of this page or after Back. Keyboard users keep their place.
      li.addEventListener("click", function (e) {
        if (!e.defaultPrevented && e.detail && !e.ctrlKey && !e.metaKey && e.target.closest("a")) li.classList.add("dd-off");
      });
      // Escape shuts it too; pointing at the item or focusing it opens it again.
      document.addEventListener("keydown", function (e) {
        if (e.key !== "Escape") return;
        if (dd.contains(document.activeElement)) link.focus();
        li.classList.add("dd-off");
      });
      ["mouseenter", "focusin"].forEach(function (t) { li.addEventListener(t, function () { li.classList.remove("dd-off"); }); });
      // Focus a mouse click left on the item would open the list again at the next key press.
      li.addEventListener("mouseleave", function () { if (!link.matches(":focus-visible")) link.blur(); });
    });

    // Hero photo slider (home page): a new photo every 3 seconds, wrapping round, until the visitor pauses it or
    // uses previous/next. It starts paused for visitors who ask for less motion, and waits for the page to load and
    // the cookie choice.
    var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.querySelectorAll(".lib-slider").forEach(function (slider) {
      var track = slider.querySelector(".lib-slides"), pause = slider.querySelector("[data-pause]"), timer;
      var go = function (dir) {
        var n = track.children.length, w = track.clientWidth;
        var i = (Math.round(track.scrollLeft / w) + dir + n) % n;
        track.scrollTo({ left: i * w, behavior: calm ? "auto" : "smooth" });
      };
      var play = function (on) {
        clearInterval(timer);
        timer = on && setInterval(function () { if (document.readyState === "complete" && !document.hidden && !document.getElementById("ds-consent")) go(1); }, 3000);
        pause.setAttribute("aria-label", on ? "Pause the photos" : "Play the photos");
        pause.querySelector("path").setAttribute("d", on ? "M0 0h4v14H0zM8 0h4v14H8z" : "M0 0l12 7-12 7z");
      };
      pause.addEventListener("click", function () { play(!timer); });
      slider.querySelectorAll("[data-dir]").forEach(function (btn) {
        btn.addEventListener("click", function () { play(false); go(Number(btn.getAttribute("data-dir"))); });
      });
      track.addEventListener("pointerdown", function () { if (timer) play(true); }); // a photo swiped to gets its own 3 seconds
      play(!calm);
    });

    // Header shadow on scroll
    var header = document.getElementById("siteHeader");
    var onScroll = function () {
      if (header) header.classList.toggle("scrolled", window.scrollY > 8);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();

    // Reveal on scroll.
    // threshold must stay 0: a percentage threshold can never be met by an
    // element taller than the viewport (e.g. a long article body), which would
    // leave it stuck at opacity 0. rootMargin gives the same "reveal slightly
    // after it enters" feel without that failure mode.
    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) { en.target.classList.add("visible"); io.unobserve(en.target); }
        });
      }, { threshold: 0, rootMargin: "0px 0px -8% 0px" });
      document.querySelectorAll(".reveal").forEach(function (el) { io.observe(el); });
    } else {
      document.querySelectorAll(".reveal").forEach(function (el) { el.classList.add("visible"); });
    }

    // Contact form — posts to the Express endpoint (see server.js)
    var form = document.getElementById("contactForm");
    if (form) {
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var msg = document.getElementById("formMessage");
        var field = function (id) { var el = document.getElementById(id); return el ? el.value : ""; };
        var show = function (text, failed) {
          if (msg) { msg.style.display = "block"; msg.className = failed ? "notice notice-error" : "notice"; msg.textContent = text; }
        };
        fetch("/api/contact", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: field("name"),
            email: field("email"),
            phone: field("phone"),
            subject: field("subject"),
            message: field("message"),
            company: field("company"),
            // The DesignForce script fills #df_ref for consented email visitors.
            // Fallback: derive it from the df_t cookie (same documented value,
            // DFREF- + id; the cookie only exists after marketing consent) so the
            // reference still reaches the sales email if the script hasn't
            // filled the field — today's staging s.js doesn't fill it yet.
            df_ref: field("df_ref") || (function () {
              var m = document.cookie.match(/(?:^|;\s*)df_t=([A-Za-z0-9_-]{1,64})(?:;|$)/);
              return m ? "DFREF-" + m[1] : "";
            })()
          })
        }).then(function (r) {
          if (!r.ok) throw new Error("bad status");
          show("Thank you. Your enquiry has been received. Our team will be in touch shortly.");
          form.reset();
        }).catch(function () {
          show("Sorry, something went wrong sending your enquiry. Please email sales@designandsupply.co.uk or call 01685 350 114.", true);
        });
      });
    }

    // Specification pack (downloads page) — posts to /api/spec-pack (see specpack.js)
    var pack = document.getElementById("specPackForm");
    if (pack) {
      pack.addEventListener("submit", function (e) {
        e.preventDefault();
        var msg = document.getElementById("specPackMessage");
        var btn = pack.querySelector("button[type=submit]");
        var val = function (n) { var el = pack.elements[n]; return el ? String(el.value || "").trim() : ""; };
        var say = function (text, ok) { msg.textContent = text; msg.className = "spec-msg " + (ok ? "ok" : "err"); };
        if (!val("name")) return say("Please enter your name.");
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val("email"))) return say("Please enter a valid email address.");
        btn.disabled = true;
        say("Sending…", true);
        fetch("/api/spec-pack", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: val("name"),
            email: val("email"),
            company: val("company"),
            website: val("website"),
            marketing: pack.elements.marketing && pack.elements.marketing.checked ? "yes" : "",
            // same DesignForce reference fallback as the contact form
            df_ref: val("df_ref") || (function () {
              var m = document.cookie.match(/(?:^|;\s*)df_t=([A-Za-z0-9_-]{1,64})(?:;|$)/);
              return m ? "DFREF-" + m[1] : "";
            })()
          })
        }).then(function (r) {
          return r.json().then(function (j) { return { ok: r.ok && j.ok, j: j }; });
        }).then(function (res) {
          if (!res.ok) throw new Error(res.j && res.j.error);
          say("Sent — check your inbox for your specification pack.", true);
          pack.reset();
        }).catch(function (err) {
          say((err && err.message) || "Sorry, something went wrong. Every document is on this page to download, or email sales@designandsupply.co.uk.");
        }).then(function () { btn.disabled = false; });
      });
    }
  });
})();
