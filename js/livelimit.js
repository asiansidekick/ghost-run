// The speed limit where you are right now, while recording a drive.
// Following a route: limits for the whole route are looked up once at the start.
// Otherwise (or off the route): roads around the last few hundred metres are fetched now and then.
import { fetchWays, matchLimits, computeLimits, defaultLimit } from './limits.js';
import { hav } from './analysis.js';
import { SPEED_TOLERANCE } from './analysis.js';

const REFETCH_M = 450;       // fetch nearby roads again after this far
const RETRY_MS = 20000;      // and not more often than this after a failure
const routeLimits = new WeakMap();

export class LiveLimit {
  constructor(guide) {
    this.guide = guide || null;
    this.ways = new Map();      // id -> way, from the last few fetches
    this.batches = [];
    this.fetchAt = null; this.fetching = false; this.failedAt = 0;
    if (guide) {
      if (!routeLimits.has(guide)) routeLimits.set(guide, computeLimits(guide.points).catch(() => null));
      routeLimits.get(guide).then(l => { this.route = l; });
    }
  }

  // track: [[la, lo], ...] (recorder.track); st: the guide tracker's state
  at(track, st) {
    if (!track.length) return null;
    const [la, lo] = track[track.length - 1];
    if (this.route && st && st.started && !st.off && this.route.v[st.idx] != null) {
      return { kmh: this.route.v[st.idx], tagged: this.route.src[st.idx] === 'o' };
    }
    this.maybeFetch(track);
    if (this.ways.size) {
      const recent = track.slice(-6).map(([a, b]) => ({ la: a, lo: b }));
      const m = matchLimits(recent, [...this.ways.values()]);
      return { kmh: m.v[m.v.length - 1], tagged: m.src[m.src.length - 1] === 'o' };
    }
    return { kmh: defaultLimit(null, la, lo), tagged: false };
  }

  maybeFetch(track) {
    if (this.fetching || navigator.onLine === false || Date.now() - this.failedAt < RETRY_MS) return;
    const [la, lo] = track[track.length - 1];
    if (this.fetchAt && hav(this.fetchAt[0], this.fetchAt[1], la, lo) < REFETCH_M) return;
    this.fetching = true;
    const pts = track.slice(-40).filter((p, k, a) => k % 4 === 0 || k === a.length - 1).map(([a, b]) => ({ la: a, lo: b }));
    fetchWays(pts).then(ways => {
      this.fetchAt = [la, lo];
      this.batches.push(ways.map(w => w.id));
      ways.forEach(w => this.ways.set(w.id, w));
      // keep the roads from the last three fetches only
      while (this.batches.length > 3) {
        const keep = new Set(this.batches.slice(1).flat());
        this.batches.shift().forEach(id => { if (!keep.has(id)) this.ways.delete(id); });
      }
    }).catch(() => { this.failedAt = Date.now(); }).finally(() => { this.fetching = false; });
  }
}

export const isOver = (kmh, limit) => limit != null && kmh > limit + SPEED_TOLERANCE;
