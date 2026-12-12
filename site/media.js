// Homepage hero ascent skip-controller + latest-sermon video stage.
(function () {
  "use strict";

  var hero = document.getElementById("hero");
  if (hero) {
    var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      hero.setAttribute("data-intro", "settled");
    } else {
      hero.setAttribute("data-intro", "playing");
      var settled = false;
      var timer = null;
      var events = ["pointerdown", "wheel", "touchstart", "keydown"];
      var settle = function () {
        if (settled) return;
        settled = true;
        hero.setAttribute("data-intro", "settled");
        if (timer) clearTimeout(timer);
        events.forEach(function (ev) { window.removeEventListener(ev, settle); });
      };
      events.forEach(function (ev) {
        window.addEventListener(ev, settle, { passive: true });
      });
      var total = parseFloat(getComputedStyle(hero).getPropertyValue("--duration-ascent")) || 1.7;
      timer = setTimeout(settle, total * 1000);
    }
  }

  var still = document.getElementById("latestStill");
  var thumbBtn = document.getElementById("latestThumbBtn");
  var playBtn = document.getElementById("latestPlay");
  var titleEl = document.getElementById("latestTitle");
  if (!still || !thumbBtn) return;

  var videoId = thumbBtn.getAttribute("data-id") || "zaT-pOHRGtQ";
  var videoTitle = titleEl ? titleEl.textContent.trim() : "Latest sermon";

  function playVideo() {
    if (still.querySelector("iframe")) return;
    var iframe = document.createElement("iframe");
    iframe.src = "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(videoId) + "?autoplay=1&rel=0";
    iframe.title = videoTitle;
    iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    iframe.allowFullscreen = true;
    still.innerHTML = "";
    still.appendChild(iframe);
    if (playBtn) playBtn.hidden = true;
    iframe.focus();
  }

  thumbBtn.addEventListener("click", playVideo);
  if (playBtn) playBtn.addEventListener("click", playVideo);
})();
