// The map on the route planner: tilted 3D (MapLibre, buildings, rotate with two fingers) where the
// phone can, flat Leaflet otherwise. Both offer the same few things the planner needs.
import { open3D } from './map3d.js';

const lnglat = ([la, lo]) => [lo, la];
// The planned route: a thick neon-yellow line with a glow, so it stands out from the cyan roads.
// A dashed line joins the stops straight away, while the route is worked out (or if it can't be).
export const ROUTE_COLOR = '#ffe14d';
const EMPTY = { type: 'FeatureCollection', features: [] };
const lineFC = lls => lls && lls.length > 1 ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: lls.map(lnglat) } }] } : EMPTY;

export async function plan3D(el) {
  const m3 = await open3D(el);
  const map = m3.map;
  map.setMaxPitch(70);
  map.jumpTo({ pitch: 50 });
  m3.cam = 'plan';
  map.addSource('plan-draft', { type: 'geojson', data: EMPTY });
  map.addSource('plan-route', { type: 'geojson', data: EMPTY });
  const round = { 'line-join': 'round', 'line-cap': 'round' };
  map.addLayer({ id: 'plan-draft', type: 'line', source: 'plan-draft', layout: round, paint: { 'line-color': ROUTE_COLOR, 'line-width': 3, 'line-opacity': 0.75, 'line-dasharray': [1.2, 1.6] } }, m3.before);
  map.addLayer({ id: 'plan-glow', type: 'line', source: 'plan-route', layout: round, paint: { 'line-color': ROUTE_COLOR, 'line-width': 22, 'line-blur': 12, 'line-opacity': 0.5 } }, m3.before);
  map.addLayer({ id: 'plan-casing', type: 'line', source: 'plan-route', layout: round, paint: { 'line-color': '#000', 'line-width': 12, 'line-opacity': 0.85 } }, m3.before);
  map.addLayer({ id: 'plan-line', type: 'line', source: 'plan-route', layout: round, paint: { 'line-color': ROUTE_COLOR, 'line-width': 7 } }, m3.before);
  map.addLayer({ id: 'plan-core', type: 'line', source: 'plan-route', layout: round, paint: { 'line-color': '#fff', 'line-width': 2, 'line-opacity': 0.85 } }, m3.before);
  let me = null;
  return {
    is3D: true,
    addPin(ll, html, onDrag) {
      const e = document.createElement('div');
      e.innerHTML = html;
      const mk = new maplibregl.Marker({ element: e, draggable: true }).setLngLat(lnglat(ll)).addTo(map);
      mk.on('dragend', () => { const p = mk.getLngLat(); onDrag([p.lat, p.lng]); });
      return { remove: () => mk.remove() };
    },
    setRoute(lls) { map.getSource('plan-route').setData(lineFC(lls)); },
    setDraft(lls) { map.getSource('plan-draft').setData(lineFC(lls)); },
    inView(lls) {
      const c = map.getContainer(), w = c.clientWidth, h = c.clientHeight;
      return lls.every(p => { const q = map.project(lnglat(p)); return q.x > 20 && q.x < w - 20 && q.y > 50 && q.y < h - 60; });
    },
    fit(lls) {
      const b = new maplibregl.LngLatBounds();
      lls.forEach(p => b.extend(lnglat(p)));
      const cam = map.cameraForBounds(b, { padding: { top: 70, bottom: 80, left: 40, right: 40 }, maxZoom: 17, bearing: map.getBearing() });
      if (cam) map.easeTo({ center: cam.center, zoom: cam.zoom - (map.getPitch() > 20 ? 0.6 : 0), duration: 600 });
    },
    setView(ll, z) { map.easeTo({ center: lnglat(ll), zoom: z, duration: 600 }); },
    center() { const c = map.getCenter(); return [c.lat, c.lng]; },
    zoom() { return map.getZoom(); },
    onClick(cb) { map.on('click', e => cb([e.lngLat.lat, e.lngLat.lng])); },
    setMe(ll) {
      if (!me) { const e = document.createElement('div'); e.className = 'me-dot'; me = new maplibregl.Marker({ element: e }).setLngLat(lnglat(ll)).addTo(map); }
      else me.setLngLat(lnglat(ll));
    },
    tilt(on) { map.easeTo({ pitch: on ? 50 : 0, bearing: on ? map.getBearing() : 0, duration: 500 }); },
    remove() { m3.remove(); },
  };
}

export function flatPlanMap(el, newMap) {
  const map = newMap(el);
  let route = null, draft = null, me = null;
  return {
    is3D: false,
    addPin(ll, html, onDrag) {
      const mk = L.marker(ll, { icon: L.divIcon({ className: 'dot-wrap', html, iconSize: [28, 28], iconAnchor: [14, 14] }), draggable: true }).addTo(map);
      mk.on('dragend', () => { const p = mk.getLatLng(); onDrag([p.lat, p.lng]); });
      return { remove: () => mk.remove() };
    },
    setRoute(lls) {
      if (route) { route.remove(); route = null; }
      if (lls && lls.length) route = L.layerGroup([
        L.polyline(lls, { color: ROUTE_COLOR, weight: 20, opacity: 0.3, interactive: false }),
        L.polyline(lls, { color: '#000', weight: 12, opacity: 0.85, interactive: false }),
        L.polyline(lls, { color: ROUTE_COLOR, weight: 7, interactive: false }),
        L.polyline(lls, { color: '#fff', weight: 2, opacity: 0.85, interactive: false }),
      ]).addTo(map);
    },
    setDraft(lls) {
      if (draft) { draft.remove(); draft = null; }
      if (lls && lls.length > 1) draft = L.polyline(lls, { color: ROUTE_COLOR, weight: 3, opacity: 0.75, dashArray: '6 8', interactive: false }).addTo(map);
    },
    inView(lls) { const b = map.getBounds().pad(-0.08); return lls.every(p => b.contains(p)); },
    fit(lls) { map.fitBounds(L.latLngBounds(lls), { paddingTopLeft: [30, 60], paddingBottomRight: [30, 70] }); },
    setView(ll, z) { map.setView(ll, z); },
    center() { const c = map.getCenter(); return [c.lat, c.lng]; },
    zoom() { return map.getZoom(); },
    onClick(cb) { map.on('click', e => cb([e.latlng.lat, e.latlng.lng])); },
    setMe(ll) {
      if (!me) me = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#00f0ff', fillOpacity: 1, interactive: false }).addTo(map);
      else me.setLatLng(ll);
    },
    remove() { try { map.stop(); } catch {} setTimeout(() => { try { map.off(); map.remove(); } catch {} }, 600); },
  };
}
