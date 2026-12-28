// Turns raw GPS points into speeds, acceleration, events, speeding stretches and a summary.
// A point is { t: ms epoch, la, lo, ac: accuracy m, s: GPS speed m/s or null, m: motion peak m/s² or null }.

export const G = 9.80665;
export const GAP_MS = 15000;          // longer than this between fixes counts as a recording gap
export const SPEED_TOLERANCE = 2;     // km/h over the limit before a point counts as speeding
export const SPEEDING_MIN_MS = 2000;  // a stretch must last this long to be marked red
export const HARSH_ACCEL_G = 0.30;
export const HARSH_BRAKE_G = 0.35;
// goes up when the stats change, so summaries saved by an older version are worked out again
export const SUMMARY_V = 2;
const MOVING_KMH = 5;
const STOPPED_KMH = 2;

export function hav(aLat, aLon, bLat, bLon) {
  const R = 6371008.8, r = Math.PI / 180;
  const dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}

export function bearing(aLat, aLon, bLat, bLon) {
  const r = Math.PI / 180;
  const y = Math.sin((bLon - aLon) * r) * Math.cos(bLat * r);
  const x = Math.cos(aLat * r) * Math.sin(bLat * r) - Math.sin(aLat * r) * Math.cos(bLat * r) * Math.cos((bLon - aLon) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

const median3 = (a, b, c) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));

// GPS wanders a few metres from fix to fix (far more between tall buildings), which draws a wobbly line
// and shakes the replay. This gives a calmer line to draw: each point becomes a weighted average of its
// neighbours over about as many metres as the GPS was unsure by, so a slow walk is smoothed over many
// fixes and a fast drive over hardly any, and real corners stay put. The recording itself isn't changed.
// k: how many metres to average over per metre of GPS uncertainty (at least `least` metres).
const DRAWN = { k: 1.3, least: 4 };
// Distance uses a lighter touch: enough that wobble doesn't add metres nobody covered, little enough
// that hairpins on a trail aren't cut short.
const MEASURED = { k: 0.4, least: 2 };
// done twice: the second pass rounds off the small kinks the first leaves
const smoothTrack = (points, gapBefore, how) => smoothOnce(smoothOnce(points, gapBefore, how), gapBefore, how);
function smoothOnce(points, gapBefore, { k: perM, least }) {
  const n = points.length, out = new Array(n);
  for (let s = 0; s < n;) {
    let e = s; while (e + 1 < n && !gapBefore[e + 1]) e++;
    let a = s, b = s;
    for (let i = s; i <= e; i++) {
      const p = points[i];
      // speed over 10 s from where you got to, so the wobble itself doesn't count as moving; or the
      // phone's own speed when that's higher, as in a hairpin, which would otherwise be cut short
      while (points[a].t < p.t - 5000) a++;
      while (b < e && points[b].t < p.t + 5000) b++;
      let sp = 0;
      for (let k = a; k <= b; k++) sp += Math.max(0, points[k].s ?? 0);
      const v = Math.max(sp / (b - a + 1), hav(points[a].la, points[a].lo, points[b].la, points[b].lo) / Math.max(1, (points[b].t - points[a].t) / 1000));
      const metres = Math.max(least, Math.min(18, perM * (p.ac ?? 8)));
      const sig = Math.min(20, metres / Math.max(0.5, v)) * 1000;
      // the same reach either way, so the line isn't dragged in at its ends
      const reach = Math.min(2.5 * sig, p.t - points[s].t, points[e].t - p.t);
      let w = 0, la = 0, lo = 0;
      const add = q => {
        // near in time and in place, so standing at a light isn't pulled back along the way you came
        const k = Math.exp(-0.5 * (((q.t - p.t) / sig) ** 2 + (hav(p.la, p.lo, q.la, q.lo) / (1.5 * metres)) ** 2)) / ((q.ac ?? 8) ** 2 + 9);
        w += k; la += k * (q.la - p.la); lo += k * (q.lo - p.lo);
      };
      add(p);
      for (let k = i - 1; k >= s && p.t - points[k].t <= reach; k--) add(points[k]);
      for (let k = i + 1; k <= e && points[k].t - p.t <= reach; k++) add(points[k]);
      out[i] = { t: p.t, ac: p.ac, s: p.s, la: p.la + la / w, lo: p.lo + lo / w };
    }
    s = e + 1;
  }
  return out;
}

// Speed averaged over roughly half a minute: on foot, pace jumps by minutes per km from fix to fix.
function steadySpeeds(pts) {
  const SIG = 12000;
  return pts.map((p, i) => {
    let w = 1, v = p.v;
    const add = q => { const k = Math.exp(-0.5 * ((q.t - p.t) / SIG) ** 2); w += k; v += k * q.v; };
    for (let k = i - 1; k >= 0 && !pts[k + 1].gapBefore && p.t - pts[k].t <= 2.5 * SIG; k--) add(pts[k]);
    for (let k = i + 1; k < pts.length && !pts[k].gapBefore && pts[k].t - p.t <= 2.5 * SIG; k++) add(pts[k]);
    return v / w;
  });
}

// limits: { v: [km/h|null per point], src: ['o'|'d' per point] } or undefined
// pace: an activity shown as pace. Points come back with la/lo smoothed for drawing, and vs: the speed
// to show in a replay (steadied for pace, otherwise the same as v). Distances are measured along
// `track`, a lightly smoothed line; the raw fixes are never changed.
export function analyse(points, limits, { pace = false } = {}) {
  const n = points.length;
  const out = new Array(n);
  const raw = new Array(n).fill(0);
  const gapBefore = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const p = points[i];
    let step = 0;
    if (i > 0) {
      const q = points[i - 1];
      const dt = p.t - q.t;
      step = hav(q.la, q.lo, p.la, p.lo);
      if (dt > GAP_MS) gapBefore[i] = true;
      if (p.s != null && p.s >= 0) raw[i] = p.s;
      else raw[i] = dt > 0 && !gapBefore[i] ? step / (dt / 1000) : raw[i - 1];
    } else {
      raw[i] = p.s != null && p.s >= 0 ? p.s : 0;
    }
    out[i] = { i, t: p.t, la: p.la, lo: p.lo, dist: 0, gapBefore: gapBefore[i] };
  }
  const track = smoothTrack(points, gapBefore, MEASURED);
  let dist = 0;
  for (let i = 1; i < n; i++) {
    if (!gapBefore[i]) dist += hav(track[i - 1].la, track[i - 1].lo, track[i].la, track[i].lo);
    out[i].dist = dist;
  }
  // smooth: median of 3 then a light weighted average, never across a gap
  const med = raw.map((v, i) => {
    if (i === 0 || i === n - 1 || gapBefore[i] || gapBefore[i + 1]) return v;
    return median3(raw[i - 1], v, raw[i + 1]);
  });
  const sm = med.map((v, i) => {
    if (i === 0 || i === n - 1 || gapBefore[i] || gapBefore[i + 1]) return v;
    return 0.25 * med[i - 1] + 0.5 * v + 0.25 * med[i + 1];
  });
  for (let i = 0; i < n; i++) out[i].v = sm[i] * 3.6; // km/h
  const steady = pace ? steadySpeeds(out) : null;
  smoothTrack(points, gapBefore, DRAWN).forEach((q, i) => { out[i].la = q.la; out[i].lo = q.lo; out[i].vs = steady ? steady[i] : out[i].v; });

  // longitudinal acceleration (g) from the change in speed
  for (let i = 0; i < n; i++) {
    let a = 0;
    const lo = i > 0 && !gapBefore[i] ? i - 1 : i;
    const hi = i < n - 1 && !gapBefore[i + 1] ? i + 1 : i;
    const dt = (points[hi].t - points[lo].t) / 1000;
    if (hi !== lo && dt > 0.2) a = (sm[hi] - sm[lo]) / dt / G;
    out[i].a = Math.max(-1.5, Math.min(1.5, a));
    out[i].m = points[i].m != null ? points[i].m / G : null;
  }

  // speed limits and speeding
  for (let i = 0; i < n; i++) {
    out[i].limit = limits && limits.v ? limits.v[i] ?? null : null;
    out[i].limitSrc = limits && limits.src ? limits.src[i] ?? null : null;
    out[i].over = false;
  }
  const speeding = [];
  let runStart = -1;
  const closeRun = (end) => {
    if (runStart < 0) return;
    const span = out[end].t - out[runStart].t;
    if (span >= SPEEDING_MIN_MS) {
      let maxOver = 0, d = 0;
      for (let k = runStart; k <= end; k++) {
        out[k].over = true;
        maxOver = Math.max(maxOver, out[k].v - out[k].limit);
      }
      d = out[end].dist - out[runStart].dist;
      speeding.push({ i0: runStart, i1: end, maxOver, dist: d, ms: span, limit: out[runStart].limit });
    }
    runStart = -1;
  };
  for (let i = 0; i < n; i++) {
    const o = out[i];
    const isOver = o.limit != null && o.v > o.limit + SPEED_TOLERANCE && !o.gapBefore;
    if (isOver && runStart < 0) runStart = i;
    else if (!isOver && runStart >= 0) closeRun(i - 1);
    else if (isOver && o.gapBefore) { closeRun(i - 1); runStart = i; }
  }
  if (runStart >= 0) closeRun(n - 1);

  // harsh events
  const events = [];
  let ev = null;
  for (let i = 0; i < n; i++) {
    const a = out[i].a;
    const type = a >= HARSH_ACCEL_G ? 'accel' : a <= -HARSH_BRAKE_G ? 'brake' : null;
    if (type && ev && ev.type === type) { if (Math.abs(a) > Math.abs(ev.g)) { ev.g = a; ev.i = i; } }
    else {
      if (ev) events.push(ev);
      ev = type ? { type, i, g: a } : null;
    }
  }
  if (ev) events.push(ev);

  // stops and moving time
  let moving = false, stops = 0, stoppedSince = null, movingMs = 0, maxV = 0;
  for (let i = 0; i < n; i++) {
    const o = out[i];
    maxV = Math.max(maxV, o.v);
    if (i > 0 && !o.gapBefore && (o.v > STOPPED_KMH || out[i - 1].v > STOPPED_KMH)) movingMs += o.t - out[i - 1].t;
    if (o.v > MOVING_KMH) { moving = true; stoppedSince = null; }
    else if (o.v < STOPPED_KMH && moving) {
      if (stoppedSince == null) stoppedSince = o.t;
      else if (o.t - stoppedSince >= 3000) { stops++; moving = false; stoppedSince = null; }
    }
  }
  // a drive that ends parked shouldn't count that final stop
  if (!moving && stops > 0 && n && out[n - 1].v < STOPPED_KMH) stops--;

  const durationMs = n ? points[n - 1].t - points[0].t : 0;
  const harshAccel = events.filter(e => e.type === 'accel').length;
  const harshBrake = events.filter(e => e.type === 'brake').length;
  // hard events per 10 km, counting short drives as 10 km so one event doesn't sink a short trip
  const per10 = (harshAccel + harshBrake) / (Math.max(dist, 10000) / 10000);
  const smoothness = per10 === 0 ? 5 : per10 <= 1 ? 4 : per10 <= 2 ? 3 : per10 <= 4 ? 2 : 1;
  const gaps = gapBefore.filter(Boolean).length;
  const withLimit = out.filter(o => o.limit != null);
  const osmShare = withLimit.length ? withLimit.filter(o => o.limitSrc === 'o').length / withLimit.length : 0;

  return {
    pts: out,
    track,
    speeding,
    events,
    summary: {
      v: SUMMARY_V,
      start: n ? points[0].t : null,
      end: n ? points[n - 1].t : null,
      durationMs,
      movingMs,
      distance: dist,
      avgKmh: movingMs > 0 ? dist / (movingMs / 1000) * 3.6 : 0,
      maxKmh: maxV,
      stops,
      harshAccel,
      harshBrake,
      smoothness,
      gaps,
      speedingCount: speeding.length,
      speedingDist: speeding.reduce((s, x) => s + x.dist, 0),
      speedingMs: speeding.reduce((s, x) => s + x.ms, 0),
      maxOver: speeding.reduce((m, x) => Math.max(m, x.maxOver), 0),
      osmShare,
      hasLimits: withLimit.length > 0,
    },
  };
}

// Douglas–Peucker on lat/lon, tolerance in metres. Returns kept indices.
export function simplifyIdx(points, tol) {
  const n = points.length;
  if (n < 3) return points.map((_, i) => i);
  const lat0 = points[0].la * Math.PI / 180;
  const X = p => p.lo * 111320 * Math.cos(lat0), Y = p => p.la * 110540;
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = X(points[a]), ay = Y(points[a]), bx = X(points[b]), by = Y(points[b]);
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let maxD = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = X(points[i]), py = Y(points[i]);
      let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const res = [];
  for (let i = 0; i < n; i++) if (keep[i]) res.push(i);
  return res;
}
