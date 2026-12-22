// Records a drive: GPS fixes, motion sensor peaks between fixes, screen wake lock, auto-stop.
import * as store from './store.js';
import { hav, GAP_MS } from './analysis.js';
import { GuideTracker } from './guide.js';
import { ACTIVITIES, actKey } from './activity.js';

const MAX_ACCURACY_M = 50;
const FLUSH_EVERY = 10;
const GPS_SILENT_MS = 30000;   // no word from the GPS for this long: ask for it again
const PARKED_RADIUS_M = 60;    // creeping further than this in a traffic jam isn't being parked
const PARKED_GAP_MS = 60000;   // time with no fixes doesn't count as time parked

export class Recorder extends EventTarget {
  constructor() {
    super();
    this.active = false;
    this.reset();
  }

  reset() {
    this.id = null; this.seq = 0; this.buf = []; this.count = 0;
    this.distance = 0; this.last = null; this.startedAt = null;
    this.speedKmh = 0; this.accuracy = null; this.motionPeak = null; this.motionOk = false;
    this.stillSince = null; this.stillAt = null; this.hasMoved = false; this.wakeLock = null; this.error = null;
    this.track = []; this.tracker = null; this.guide = null; this.guideState = null; this.lastFixAt = null;
    this.gpsAt = 0; this.denied = false; this.weak = false; this.hiddenAt = null;
    this.offMs = 0; this.offSinceFix = 0; this.noGpsMs = 0; this.weakFixes = 0;
  }

  // Must be called straight from a tap: iPhone only shows the motion permission prompt then.
  async start(resumeId, guide = null, activity = 'drive') {
    if (this.active) return this.id;
    const motionPerm = typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function'
      ? DeviceMotionEvent.requestPermission().catch(() => 'denied') : Promise.resolve('granted');
    this.reset();
    this.active = true;
    if (guide && !resumeId) { this.guide = guide; this.tracker = new GuideTracker(guide); }
    const s = store.settings();
    this.autoStopMs = (s.autoStopMin ?? 15) * 60000; // 0 = never;
    this.activity = activity;
    if (resumeId) {
      const d = await store.getDrive(resumeId);
      const pts = await store.chunkPoints(resumeId);
      this.id = resumeId; this.startedAt = d.startedAt; this.activity = actKey(d);
      this.seq = await store.nextSeq(resumeId);
      this.count = pts.length;
      for (let i = 1; i < pts.length; i++) this.distance += hav(pts[i - 1].la, pts[i - 1].lo, pts[i].la, pts[i].lo);
      this.last = pts[pts.length - 1] || null;
      this.track = pts.map(p => [p.la, p.lo]);
      this.hasMoved = !!ACTIVITIES[this.activity].moveKmh;
      if (d.guide) { this.guide = d.guide; this.tracker = new GuideTracker(d.guide, { anywhere: true }); }
    } else {
      this.id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      this.startedAt = Date.now();
      await store.putDrive({ id: this.id, status: 'recording', startedAt: this.startedAt, name: '', activity, guide: guide || undefined });
    }
    // GPS first: nothing else (motion prompt, screen lock) may hold it up
    this.onVis = () => {
      if (!this.active) return;
      if (document.visibilityState !== 'visible') { this.hiddenAt = Date.now(); this.flush().catch(() => {}); return; }
      const away = this.hiddenAt ? Date.now() - this.hiddenAt : 0;
      this.hiddenAt = null;
      this.offMs += away; this.offSinceFix += away;
      // the phone may have cut off the GPS and the screen lock while we were in the background
      this.lockScreen();
      this.watchGps();
      if (away > GAP_MS) this.dispatchEvent(new CustomEvent('paused', { detail: away }));
    };
    this.onHide = () => { this.flush().catch(() => {}); };
    this.onTouch = () => { if (!this.wakeLock) this.lockScreen(); }; // some phones only allow it from a tap
    document.addEventListener('visibilitychange', this.onVis);
    window.addEventListener('pagehide', this.onHide);
    document.addEventListener('pointerup', this.onTouch);
    this.lockScreen();
    motionPerm.then(r => {
      if (r !== 'granted' || !this.active || this.onMotion) return;
      this.onMotion = e => {
        const a = e.acceleration;
        if (!a || a.x == null) return;
        const mag = Math.hypot(a.x, a.y, a.z);
        this.motionOk = true;
        if (this.motionPeak == null || mag > this.motionPeak) this.motionPeak = mag;
      };
      window.addEventListener('devicemotion', this.onMotion);
    });
    if (!('geolocation' in navigator)) { this.error = 'This browser has no GPS access.'; this.emit(); return this.id; }
    this.watchGps();
    this.guard = setInterval(() => this.check(), 5000);
    this.emit();
    return this.id;
  }

  watchGps() {
    if (!('geolocation' in navigator)) return;
    if (this.watch != null) navigator.geolocation.clearWatch(this.watch);
    this.gpsAt = Date.now();
    this.denied = false;
    this.watch = navigator.geolocation.watchPosition(p => this.onPos(p), err => {
      this.denied = err.code === 1;
      this.error = this.denied ? 'Location permission was refused. Allow location for this site in your browser settings.' : 'Waiting for GPS…';
      this.emit();
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  }

  // Runs every few seconds: brings the GPS and the screen lock back if either has quietly stopped.
  check() {
    if (!this.active || document.visibilityState !== 'visible') return;
    if (!this.wakeLock) this.lockScreen();
    if (!this.denied && Date.now() - this.gpsAt > GPS_SILENT_MS) {
      this.error = 'GPS went quiet, restarting it…';
      this.watchGps();
      this.emit();
    }
  }

  // A new route while driving (after leaving the planned one): keep recording, follow the new line.
  async setGuide(guide) {
    this.guide = guide;
    this.tracker = new GuideTracker(guide, { anywhere: true });
    this.guideState = null;
    try { const d = await store.getDrive(this.id); if (d) await store.putDrive({ ...d, guide }); } catch {}
    this.emit();
  }

  async lockScreen() {
    if (this.wakeLock || this.locking || !('wakeLock' in navigator)) return;
    this.locking = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (!this.active) lock.release().catch(() => {});
      else {
        this.wakeLock = lock;
        lock.addEventListener('release', () => { if (this.wakeLock === lock) { this.wakeLock = null; this.emit(); } });
      }
    } catch {} finally { this.locking = false; }
    this.emit();
  }

  onPos(pos) {
    if (!this.active) return;
    const c = pos.coords;
    this.gpsAt = Date.now();
    this.accuracy = c.accuracy;
    this.error = null;
    this.weak = c.accuracy > MAX_ACCURACY_M;
    if (this.weak) { this.weakFixes++; this.emit(); return; }
    const t = pos.timestamp || Date.now();
    if (this.last ? t <= this.last.t : t < this.startedAt - 2000) return; // already have it, or left over from before Start
    const p = { t, la: +c.latitude.toFixed(6), lo: +c.longitude.toFixed(6), ac: Math.round(c.accuracy), s: c.speed != null && !isNaN(c.speed) ? +c.speed.toFixed(2) : null, m: this.motionPeak != null ? +this.motionPeak.toFixed(2) : null };
    this.motionPeak = null;
    const since = this.last ? t - this.last.t : 0;
    let kmh = p.s != null ? p.s * 3.6 : 0;
    if (this.last) {
      const d = hav(this.last.la, this.last.lo, p.la, p.lo);
      if (t - this.last.t < 15000) this.distance += d;
      if (p.s == null) kmh = d / ((t - this.last.t) / 1000) * 3.6;
    }
    this.speedKmh = kmh;
    this.last = p;
    this.countGap(t, since);
    this.lastFixAt = Date.now();
    this.gpsHeading = c.heading != null && !isNaN(c.heading) && kmh > 5 ? c.heading : null;
    this.track.push([p.la, p.lo]);
    if (this.tracker) this.guideState = this.tracker.update(p);
    this.buf.push(p);
    this.count++;
    if (this.buf.length >= FLUSH_EVERY) this.flush().catch(() => {}); // kept and tried again with the next points
    // auto-stop once parked for a while after having got going (not for walks and hikes: you may stop to look)
    const moveKmh = ACTIVITIES[this.activity]?.moveKmh;
    if (moveKmh && kmh > moveKmh) this.hasMoved = true;
    if (kmh >= 3) this.stillSince = null;
    else if (this.stillSince == null || since > PARKED_GAP_MS || hav(this.stillAt.la, this.stillAt.lo, p.la, p.lo) > PARKED_RADIUS_M) {
      this.stillSince = t; this.stillAt = p;
    }
    this.emit();
    if (this.autoStopMs && this.hasMoved && this.stillSince != null && t - this.stillSince >= this.autoStopMs) {
      this.dispatchEvent(new CustomEvent('autostop'));
    }
  }

  // Time with no usable GPS although the app was on screen, kept with the recording to explain its gaps.
  countGap(t, since) {
    const quiet = since - this.offSinceFix;
    if (since > GAP_MS && quiet > GAP_MS) this.noGpsMs += quiet;
    this.offSinceFix = 0;
  }

  flush() {
    if (!this.buf.length) return Promise.resolve();
    const pts = this.buf, id = this.id; this.buf = [];
    return store.putChunk(id, this.seq++, pts).catch(e => {
      if (this.id === id) this.buf = pts.concat(this.buf);
      throw e;
    });
  }

  async stop(auto = false) {
    if (!this.active) return null;
    this.active = false;
    if (this.watch != null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null;
    clearInterval(this.guard);
    if (this.onMotion) window.removeEventListener('devicemotion', this.onMotion);
    this.onMotion = null;
    document.removeEventListener('visibilitychange', this.onVis);
    window.removeEventListener('pagehide', this.onHide);
    document.removeEventListener('pointerup', this.onTouch);
    try { await this.wakeLock?.release(); } catch {}
    await this.flush().catch(() => {}); // still finish with everything saved so far
    const id = this.id, now = Date.now();
    this.countGap(now, now - (this.lastFixAt || this.startedAt));
    const log = { stoppedAt: now, offMs: this.offMs, noGpsMs: this.noGpsMs, weakFixes: this.weakFixes };
    await finishDrive(id, { log, ...(auto ? { autoStopped: Math.round(this.autoStopMs / 60000) } : {}) });
    this.reset();
    this.emit();
    return id;
  }

  emit() { this.dispatchEvent(new Event('update')); }
}

// Gathers the saved chunks into the drive record. Also used to rescue a drive interrupted by a closed page.
export async function finishDrive(id, extra = {}) {
  const d = await store.getDrive(id);
  if (!d) return;
  const pts = await store.chunkPoints(id);
  pts.sort((a, b) => a.t - b.t);
  // trim time spent parked at the very end (auto-stop waits a few minutes)
  let end = pts.length - 1;
  // speed in m/s; when the phone gave none, work it out over the 10 s before so a slow walk isn't taken for parked
  const speed = i => {
    if (pts[i].s != null) return pts[i].s;
    let j = i - 1; while (j > 0 && pts[i].t - pts[j].t < 10000) j--;
    return hav(pts[i].la, pts[i].lo, pts[j].la, pts[j].lo) / Math.max(1, (pts[i].t - pts[j].t) / 1000);
  };
  while (end > 1 && speed(end) < 0.8 && hav(pts[end].la, pts[end].lo, pts[end - 1].la, pts[end - 1].lo) < 3) end--;
  if (end <= 1) end = pts.length - 1; // never got going: keep it all rather than cut it to nothing
  const points = pts.slice(0, end + 1);
  Object.assign(d, extra, { status: 'done', points, endedAt: points.length ? points[points.length - 1].t : d.startedAt });
  await store.putDrive(d);
  await store.clearChunks(id);
  return d;
}
