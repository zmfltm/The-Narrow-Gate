// Gallery plate lightbox for /gospel/ (native <dialog>, zero hardcoded colors).
(function () {
  "use strict";

  var dialog = document.getElementById("plateDialog");
  var stage = document.getElementById("plateDialogStage");
  var numEl = document.getElementById("plateDialogNum");
  var titleOut = document.getElementById("plateDialogTitle");
  var refOut = document.getElementById("plateDialogRef");
  var prevBtn = document.getElementById("platePrev");
  var nextBtn = document.getElementById("plateNext");
  var closeBtn = document.getElementById("plateClose");
  var plates = Array.prototype.slice.call(document.querySelectorAll(".gallery-plate"));

  if (!dialog || !stage || !plates.length) return;

  var activeIdx = 0;

  function renderPlate(idx) {
    activeIdx = (idx + plates.length) % plates.length;
    var btn = plates[activeIdx];
    var slug = btn.getAttribute("data-plate-slug");
    var num = btn.getAttribute("data-plate-num") || "";
    var title = btn.getAttribute("data-plate-title") || "";
    var ref = btn.getAttribute("data-plate-ref") || "";
    var href = btn.getAttribute("data-plate-href") || "";
    var alt = btn.getAttribute("data-plate-alt") || title;

    if (numEl) numEl.textContent = num + " / " + String(plates.length);
    if (titleOut) titleOut.textContent = title;
    if (refOut) {
      refOut.textContent = ref + " (KJV) \u2197";
      refOut.href = href;
    }

    var pic = document.createElement("picture");
    var src = document.createElement("source");
    src.type = "image/webp";
    src.srcset = "/assets/paintings/" + slug + ".webp";
    var img = document.createElement("img");
    img.src = "/assets/paintings/" + slug + ".jpg";
    img.width = 900;
    img.height = 1200;
    img.alt = alt;
    img.decoding = "async";
    pic.appendChild(src);
    pic.appendChild(img);
    stage.innerHTML = "";
    stage.appendChild(pic);
  }

  plates.forEach(function (btn, idx) {
    btn.addEventListener("click", function () {
      renderPlate(idx);
      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
      if (closeBtn) closeBtn.focus();
    });
  });

  if (prevBtn) prevBtn.addEventListener("click", function () { renderPlate(activeIdx - 1); });
  if (nextBtn) nextBtn.addEventListener("click", function () { renderPlate(activeIdx + 1); });
  if (closeBtn) closeBtn.addEventListener("click", function () { dialog.close(); });

  dialog.addEventListener("click", function (e) {
    if (e.target === dialog) dialog.close();
  });

  dialog.addEventListener("keydown", function (e) {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      renderPlate(activeIdx - 1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      renderPlate(activeIdx + 1);
    }
  });
})();
