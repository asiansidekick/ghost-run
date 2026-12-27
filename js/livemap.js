// The live map while recording: a 3D, heading-up view that turns with you (like a sat-nav),
// or a flat north-up view. Built on MapLibre with OpenFreeMap vector maps (3D buildings, day and night);
// loaded only when needed.
import { styleNow, isVector, mapTheme, add3dBuildings, labelLayerId, routeLayerId, foldCredits } from './basemap.js';
import { addTerrain } from './terrain.js';
let loading = null;
export function loadMapLibre() {
  if (window.maplibregl) return Promise.resolve(window.maplibregl);
  if (!loading) loading = new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'vendor/maplibre-gl.css';
    document.head.appendChild(css);
    const s = document.createElement('script');
    s.src = 'vendor/maplibre-gl.js';
    s.onload = () => resolve(window.maplibregl);
    s.onerror = () => { loading = null; reject(new Error('map library failed to load')); };
    document.head.appendChild(s);
  });
  return loading;
}

export function webglOk() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}

// the ghost on the live map: a big glowing ghost (the app's logo shape) with a label
export const GHOST_SVG = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M6 28V14a10 10 0 0 1 20 0v14l-3.3-3-3.4 3-3.3-3-3.3 3-3.4-3z"/><circle cx="12.5" cy="14" r="2"/><circle cx="19.5" cy="14" r="2"/></svg>';
const GHOST_HTML = `<div class="ghost-mk">${GHOST_SVG}<span class="spd">Ghost</span></div>`;

const line = coords => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} });

export class LiveMap {
  constructor(el, { center, onUserMove } = {}) {
    this.el = el;
    this.mode = 'pov';
    this.heading = 0;
    this.ready = false;
    this.onUserMove = onUserMove;
    this.theme = mapTheme();
    const style = styleNow(this.theme);
    this.vector = isVector(style);
    el.classList.add('theme-' + this.theme);
    this.map = new maplibregl.Map({
      container: el, style, center: center ? [center[1], center[0]] : [100.5018, 13.7563],
      zoom: 16, pitch: 0, attributionControl: { compact: true }, dragRotate: true, pitchWithRotate: true,
    });
    foldCredits(this.map);
    this.loaded = new Promise(res => this.map.once('style.load', () => {
      const m = this.map;
      if (this.vector) add3dBuildings(m, this.theme, 0.55);
      const before = this.vector ? routeLayerId(m) : undefined;
      addTerrain(m, { three: true, moving: true, theme: this.theme, before: this.vector ? labelLayerId(m) : undefined });
      m.addSource('guide', { type: 'geojson', data: line([]) });
      m.addSource('trail', { type: 'geojson', data: line([]) });
      // line widths grow with zoom, like a sat-nav
      const w = k => ['interpolate', ['exponential', 1.5], ['zoom'], 12, k * 0.45, 16, k, 19, k * 1.8];
      m.addLayer({ id: 'guide-casing', type: 'line', source: 'guide', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#000', 'line-width': w(14), 'line-opacity': 0.85 } }, before);
      m.addLayer({ id: 'guide', type: 'line', source: 'guide', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ff2bd6', 'line-width': w(8) } }, before);
      m.addLayer({ id: 'trail', type: 'line', source: 'trail', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#00f0ff', 'line-width': w(5), 'line-opacity': 0.9 } }, before);
      this.ready = true;
      res();
    }));
    // dragging, turning or tilting the map means "let me look around": stop following until Re-centre
    for (const ev of ['dragstart', 'rotatestart', 'pitchstart']) this.map.on(ev, e => { if (e.originalEvent && this.onUserMove) this.onUserMove(); });
    // a pinch (or mouse wheel) only zooms: the sat-nav keeps following, at the new distance
    this.zoomBias = 0;
    this.map.on('zoom', e => { if (!e.originalEvent) return; this.userZoom = true; if (this.mode === 'pov') { this.zoomBias = Math.max(-5, Math.min(2.5, this.map.getZoom() - 17.6 - (this.gzOff || 0))); this.gz = this.map.getZoom(); } });
    // no camera moves while fingers are on the map, so they don't fight the pinch
    this.touches = 0;
    const tc = e => { this.touches = e.touches.length; if (!this.touches) this.touchEnd = performance.now(); };
    for (const ev of ['touchstart', 'touchend', 'touchcancel']) el.addEventListener(ev, tc, { passive: true });
  }

  marker(html, cls) {
    const el = document.createElement('div');
    el.className = 'ml-marker ' + (cls || '');
    el.innerHTML = html;
    return new maplibregl.Marker({ element: el, rotationAlignment: 'viewport', pitchAlignment: 'viewport' });
  }

  async setGuide(points) {
    await this.loaded;
    this.map.getSource('guide').setData(line(points.map(p => [p.lo, p.la])));
    const s = points[0], e = points[points.length - 1];
    this.marker('<i class="pin start"></i>').setLngLat([s.lo, s.la]).addTo(this.map);
    this.marker('<i class="pin finish"></i>').setLngLat([e.lo, e.la]).addTo(this.map);
  }

  async setTrail(track) {
    await this.loaded;
    this.map.getSource('trail').setData(line(track.map(([la, lo]) => [lo, la])));
  }

  setMe(ll, speedText, over) {
    if (!this.me) {
      this.meEl = document.createElement('div');
      this.meEl.className = 'ml-me';
      this.meEl.innerHTML = '<div class="me-arrow"></div><span class="spd">0</span>';
      // only the arrow turns; the speed label stays upright
      this.me = new maplibregl.Marker({ element: this.meEl, rotationAlignment: 'viewport', pitchAlignment: 'viewport' }).setLngLat([ll[1], ll[0]]).addTo(this.map);
      this.map.on('rotate', () => this.turnArrow());
    }
    this.me.setLngLat([ll[1], ll[0]]);
    this.turnArrow();
    this.meEl.classList.toggle('over', !!over);
    const sp = this.meEl.querySelector('.spd');
    if (sp) sp.textContent = speedText;
  }

  turnArrow() {
    const a = this.meEl && this.meEl.querySelector('.me-arrow');
    if (a) a.style.transform = `rotate(${this.heading - this.map.getBearing()}deg)`;
  }

  setGhost(ll, label) {
    this.ghostLL = ll;
    if (!this.ghost) {
      this.ghost = this.marker(GHOST_HTML).setLngLat([ll[1], ll[0]]).addTo(this.map);
    }
    this.ghost.setLngLat([ll[1], ll[0]]);
    const sp = this.ghost.getElement().querySelector('.spd');
    if (sp) sp.textContent = label;
  }

  // Move the camera to you. In POV mode the map turns so your direction of travel points up,
  // tilts like a sat-nav and puts you low on the screen so you see the road ahead.
  // When you're following a ghost, the camera also pulls back (smoothly) just enough to keep it in view.
  follow(ll, ahead) {
    const center = [ll[1], ll[0]];
    if (this.touches || performance.now() - (this.touchEnd || 0) < 300) return;
    const g = this.ghostLL;
    if (this.mode === 'pov') {
      const h = this.el.clientHeight;
      const base = 17.6 + this.zoomBias;
      const zoom = g ? this.ghostZoom(center, [g[1], g[0]], base, h * 0.2) : base;
      this.map.easeTo({ center, bearing: this.heading, pitch: 60, zoom, offset: [0, h * 0.2], duration: 900, easing: t => t });
    } else if ((ahead && !this.userZoom) || (g && !this.onScreen(g, 50))) {
      const b = new maplibregl.LngLatBounds(center, center);
      if (ahead && !this.userZoom) b.extend([ahead[1], ahead[0]]);
      if (g) b.extend([g[1], g[0]]);
      const maxZoom = this.userZoom ? Math.max(this.map.getZoom(), 12) : 17;
      this.map.fitBounds(b, { padding: { top: 140, bottom: 90, left: 50, right: 90 }, maxZoom, bearing: 0, pitch: 0, duration: 900 });
    } else {
      this.map.easeTo({ center, bearing: 0, pitch: 0, zoom: this.userZoom ? this.map.getZoom() : Math.max(this.map.getZoom(), 15), duration: 700 });
    }
  }

  // How far to zoom out (from the usual sat-nav zoom) so the ghost stays on screen with you.
  // Tries the coming camera on a copy of the map's view, steps out until the ghost fits, then
  // glides there: out quickly enough to keep the ghost, back in slowly, so the camera stays calm.
  ghostZoom(me, ghost, base, offY) {
    const tr = this.map.transform, w = this.el.clientWidth, h = this.el.clientHeight;
    const M = maplibregl.LngLat, P = maplibregl.Point;
    const fits = (z, m) => {
      try {
        const t = tr.clone();
        t.bearing = this.heading; t.pitch = 60; t.zoom = z;
        t.setLocationAtPoint(M.convert(me), new P(w / 2, h / 2 + offY)); // you sit low on the screen, as easeTo's offset puts you
        const p = t.locationPoint(M.convert(ghost));
        return p.x > m && p.x < w - m && p.y > Math.max(m + 110, h * 0.22) && p.y < h - m - 30;
      } catch { return true; }
    };
    const fitAt = m => { let z = base; while (z > 12 && !fits(z, m)) z -= 0.25; return z; };
    const prev = this.gz == null ? base : Math.min(this.gz, base);
    const out = fitAt(40);
    let z;
    if (out < prev) z = Math.max(out, prev - 0.6); // pull back to catch the ghost
    else { const inn = fitAt(80); z = inn > prev ? Math.min(inn, prev + 0.15) : prev; } // ease back in only with room to spare
    this.gz = z; this.gzOff = z - base;
    return z;
  }

  // is this spot on screen (with a margin), and which way is "up" on the map
  onScreen([la, lo], m = 30) {
    const p = this.map.project([lo, la]), w = this.el.clientWidth, h = this.el.clientHeight;
    // at a steep tilt, far spots end up near the horizon: count the top fifth as off screen
    return p.x > m && p.x < w - m && p.y > Math.max(m, this.map.getPitch() > 40 ? h * 0.2 : m) && p.y < h - m;
  }
  bearingNow() { return this.map.getBearing(); }

  fitPoints(lls) {
    const b = new maplibregl.LngLatBounds();
    lls.forEach(([la, lo]) => b.extend([lo, la]));
    this.map.fitBounds(b, { padding: 60, maxZoom: 16, bearing: 0, pitch: 0, duration: 0 });
  }

  // Heading from GPS when it gives one, otherwise from your last few metres of travel; smoothed.
  updateHeading(gpsHeading, track) {
    let h = gpsHeading != null && !isNaN(gpsHeading) ? gpsHeading : null;
    if (h == null && track.length > 1) {
      const [la1, lo1] = track[track.length - 1];
      for (let i = track.length - 2; i >= 0 && i >= track.length - 8; i--) {
        const [la0, lo0] = track[i];
        const dy = (la1 - la0) * 110540, dx = (lo1 - lo0) * 111320 * Math.cos(la1 * Math.PI / 180);
        if (Math.hypot(dx, dy) > 8) { h = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360; break; }
      }
    }
    if (h == null) return this.heading;
    let d = ((h - this.heading + 540) % 360) - 180;
    this.heading = (this.heading + d * 0.6 + 360) % 360;
    return this.heading;
  }

  remove() { try { this.map.remove(); } catch {} }
}

// Fallback for phones without WebGL: the same interface on a flat, north-up Leaflet map.
export class FlatLiveMap {
  constructor(el, { center, onUserMove } = {}) {
    this.mode = 'north';
    this.heading = 0;
    this.map = L.map(el, { zoomControl: false }).setView(center || [13.7563, 100.5018], 16);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(this.map);
    this.casing = L.polyline([], { color: '#000', weight: 13, opacity: 0.85 }).addTo(this.map);
    this.guide = L.polyline([], { color: '#ff2bd6', weight: 7 }).addTo(this.map);
    this.trail = L.polyline([], { color: '#00f0ff', weight: 4, opacity: 0.9 }).addTo(this.map);
    this.map.on('dragstart', () => onUserMove && onUserMove());
  }
  setGuide(points) {
    const ll = points.map(p => [p.la, p.lo]);
    this.casing.setLatLngs(ll); this.guide.setLatLngs(ll);
    L.circleMarker(ll[0], { radius: 7, color: '#fff', weight: 2, fillColor: '#3cffb0', fillOpacity: 1 }).addTo(this.map);
    L.circleMarker(ll[ll.length - 1], { radius: 7, color: '#fff', weight: 2, fillColor: '#111', fillOpacity: 1 }).addTo(this.map);
  }
  setTrail(track) { this.trail.setLatLngs(track); }
  setMe(ll, speedText, over) {
    if (!this.me) this.me = L.marker(ll, { icon: L.divIcon({ className: 'dot-wrap', html: '<div class="live-dot" style="--c:#00f0ff"><i></i><span class="spd">0</span></div>', iconSize: [26, 26], iconAnchor: [13, 13] }), zIndexOffset: 1000, interactive: false }).addTo(this.map);
    this.me.setLatLng(ll);
    const el = this.me.getElement();
    el?.querySelector('.live-dot')?.classList.toggle('over', !!over);
    const sp = el?.querySelector('.spd'); if (sp) sp.textContent = speedText;
  }
  setGhost(ll, label) {
    this.ghostLL = ll;
    if (!this.ghost) this.ghost = L.marker(ll, { icon: L.divIcon({ className: 'dot-wrap', html: GHOST_HTML, iconSize: [44, 44], iconAnchor: [22, 22] }), zIndexOffset: 900, interactive: false }).addTo(this.map);
    this.ghost.setLatLng(ll);
    const sp = this.ghost.getElement()?.querySelector('.spd'); if (sp) sp.textContent = label;
  }
  follow(ll, ahead) {
    const g = this.ghostLL;
    if (ahead || (g && !this.onScreen(g))) this.map.fitBounds(L.latLngBounds([ll, ahead || ll, g || ll]), { paddingTopLeft: [50, 120], paddingBottomRight: [50, 80], maxZoom: 17 });
    else this.map.panTo(ll);
  }
  fitPoints(lls) { this.map.fitBounds(L.latLngBounds(lls), { padding: [40, 40] }); }
  onScreen(ll) { return this.map.getBounds().pad(-0.08).contains(ll); }
  bearingNow() { return 0; }
  updateHeading() { return 0; }
  remove() { const m = this.map; try { m.stop(); } catch {} setTimeout(() => { try { m.remove(); } catch {} }, 600); }
}
