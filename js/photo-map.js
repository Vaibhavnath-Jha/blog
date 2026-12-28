document.addEventListener("DOMContentLoaded", () => {
  const el = document.getElementById("photo-map");
  if (!el) return;

  /* --- SETTINGS --- */
  const HEAT = {
    strength: 0.45,   // how strong a single photo looks, from 0 to 1
    opacity: 0.65,    // of the whole heat layer
    radius: (zoom) => Math.min(36, 16 + zoom * 2),   // glow size in pixels
    colours: [        // from few photos to many
      [0.0, "rgba(106, 63, 196, 0)"],
      [0.25, "#6a3fc4"],
      [0.5, "#2a8fe0"],
      [0.7, "#22b8a8"],
      [0.88, "#f7d23e"],
      [1.0, "#f2622e"]
    ]
  };
  const SPOT_SIZE = 44;          // photos closer than this on screen share a spot (pixels)
  const SAME_PLACE = 150;        // photos closer than this open together (metres)

  const photos = JSON.parse(el.dataset.photos || "[]")
    .map((p) => ({ latlng: L.latLng(p.lat, p.lon), image: p.thumb || p.image }));

  const map = L.map(el).setView([20, 40], 3);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    className: "photo-map-tiles",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);

  if (!photos.length) return;
  map.fitBounds(L.latLngBounds(photos.map((p) => p.latlng)), { padding: [40, 40], animate: false });

  /* --- HEATMAP --- */
  const HeatLayer = L.Layer.extend({
    onAdd() {
      this._canvas = L.DomUtil.create("canvas", "photo-map-heat leaflet-zoom-animated");
      this._canvas.style.opacity = HEAT.opacity;
      this._palette = this._makePalette();
      this.getPane().appendChild(this._canvas);
      this._draw();
    },

    onRemove() {
      this._canvas.remove();
    },

    getEvents() {
      return { moveend: this._draw, resize: this._draw, zoom: this._onZoom, zoomanim: this._onZoomAnim };
    },

    // Keep the glow in place while the map is zooming, until it is redrawn.
    _onZoom() {
      this._place(this._map.latLngToLayerPoint(this._corner), this._map.getZoom());
    },

    _onZoomAnim(e) {
      this._place(this._map._latLngToNewLayerPoint(this._corner, e.zoom, e.center), e.zoom);
    },

    _place(point, zoom) {
      L.DomUtil.setTransform(this._canvas, point, this._map.getZoomScale(zoom, this._zoom));
    },

    _draw() {
      const map = this._map;
      const size = map.getSize();
      if (!size.x || !size.y) return;

      // Draw a bit more than the visible area, so dragging doesn't show an edge.
      const extra = size.multiplyBy(0.5).round();
      const origin = map.containerPointToLayerPoint(L.point(0, 0).subtract(extra));
      const canvas = this._canvas;
      this._zoom = map.getZoom();
      this._corner = map.layerPointToLatLng(origin);
      canvas.width = size.x + extra.x * 2;
      canvas.height = size.y + extra.y * 2;
      this._place(origin, this._zoom);

      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const r = HEAT.radius(this._zoom);
      const glow = this._makeGlow(r);
      photos.forEach((p) => {
        const at = map.latLngToLayerPoint(p.latlng).subtract(origin);
        ctx.drawImage(glow, at.x - r, at.y - r);
      });

      // Overlapping glows add up. Turn that density into colour.
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const px = image.data;
      for (let i = 0; i < px.length; i += 4) {
        const density = px[i + 3];
        if (!density) continue;
        for (let c = 0; c < 4; c++) px[i + c] = this._palette[density * 4 + c];
      }
      ctx.putImageData(image, 0, 0);
    },

    _makeGlow(r) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = r * 2;
      const ctx = canvas.getContext("2d");
      const fade = ctx.createRadialGradient(r, r, 0, r, r, r);
      for (let i = 0; i <= 10; i++) {
        const d = i / 10;
        const edge = Math.exp(-4.5);
        const alpha = HEAT.strength * (Math.exp(-4.5 * d * d) - edge) / (1 - edge);
        fade.addColorStop(d, `rgba(0, 0, 0, ${alpha.toFixed(4)})`);
      }
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, r * 2, r * 2);
      return canvas;
    },

    _makePalette() {
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 1;
      const ctx = canvas.getContext("2d");
      const scale = ctx.createLinearGradient(0, 0, 256, 0);
      HEAT.colours.forEach(([stop, colour]) => scale.addColorStop(stop, colour));
      ctx.fillStyle = scale;
      ctx.fillRect(0, 0, 256, 1);
      return ctx.getImageData(0, 0, 256, 1).data;
    }
  });

  new HeatLayer().addTo(map);

  /* --- SPOTS: invisible buttons on top of the heat --- */
  const spots = L.layerGroup().addTo(map);

  function drawSpots() {
    const hadFocus = el.contains(document.activeElement) &&
      document.activeElement.classList.contains("photo-spot");
    const groups = [];
    photos.forEach((p) => {
      const at = map.project(p.latlng);
      const near = groups.find((g) => g.at.distanceTo(at) < SPOT_SIZE);
      if (near) near.photos.push(p);
      else groups.push({ at, photos: [p] });
    });

    spots.clearLayers();
    groups.forEach((g) => {
      const bounds = L.latLngBounds(g.photos.map((p) => p.latlng));
      const label = g.photos.length === 1 ? "1 photo" : `${g.photos.length} photos`;
      const spot = L.marker(bounds.getCenter(), {
        icon: L.divIcon({ className: "photo-spot", iconSize: [SPOT_SIZE, SPOT_SIZE] }),
        title: label
      }).addTo(spots);
      spot.on("click", () => openSpot(g.photos, bounds));
      const button = spot.getElement();
      button.setAttribute("aria-label", label);
      button.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        openSpot(g.photos, bounds);
      });
    });
    if (hadFocus) el.focus({ preventScroll: true });
  }

  function openSpot(group, bounds) {
    const samePlace = bounds.getSouthWest().distanceTo(bounds.getNorthEast()) < SAME_PLACE;
    if (samePlace || map.getZoom() >= map.getMaxZoom()) {
      showPhotos(group, bounds.getCenter());
    } else {
      const zoom = Math.max(map.getZoom() + 1, map.getBoundsZoom(bounds, false, L.point(80, 80)));
      map.closePopup();
      map.setView(bounds.getCenter(), Math.min(zoom, map.getMaxZoom()));
    }
  }

  function showPhotos(group, latlng) {
    const box = L.DomUtil.create("div", "photo-view");
    const img = L.DomUtil.create("img", "", box);
    let current = 0;
    let count;

    function show(i) {
      current = (i + group.length) % group.length;
      img.src = group[current].image;
      img.alt = group.length > 1 ? `Photo ${current + 1} of ${group.length}` : "Photo";
      if (count) count.textContent = `${current + 1} of ${group.length}`;
    }

    if (group.length > 1) {
      const bar = L.DomUtil.create("div", "photo-view-bar", box);
      const button = (text, step) => {
        const b = L.DomUtil.create("button", "", bar);
        b.type = "button";
        b.textContent = text;
        b.addEventListener("click", () => show(current + step));
      };
      button("Previous", -1);
      count = L.DomUtil.create("span", "", bar);
      count.setAttribute("aria-live", "polite");
      button("Next", 1);
    }

    show(0);
    L.popup({ closeButton: false, className: "minimal-popup", minWidth: 225 })
      .setLatLng(latlng)
      .setContent(box)
      .openOn(map);
  }

  map.on("zoomend", drawSpots);
  drawSpots();
});
