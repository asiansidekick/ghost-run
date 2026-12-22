// Pocket mode: a pure black screen over the app while it records. The page stays open and the screen stays
// on (that's what keeps the GPS going), but it uses little power on an OLED screen and ignores stray taps.
// Only holding the ring in the middle for two seconds, with one finger, brings the app back.
import { isIOS } from './perms.js';

const HOLD_MS = 2000;
const INTRO_MS = 6000;  // how long the instructions stay up once the GPS is recording
const PEEK_MS = 3000;   // how long the ring shows after a touch
const FRESH_MS = 15000; // a GPS reading this recent counts as recording
const RING_R = 70;      // px from the middle of the ring that still counts as on it

// Home-screen web apps on iPhone are told the screen is being kept on, but before iOS 18.4 it sleeps anyway
// (WebKit bug 254545).
export function lockUnreliable(ua = navigator.userAgent) {
  if (!isIOS() || !(navigator.standalone || matchMedia('(display-mode: standalone)').matches)) return false;
  const m = ua.match(/OS (\d+)_(\d+)/);
  return !!m && (+m[1] < 18 || (+m[1] === 18 && +m[2] < 4));
}

export class PocketMode {
  // opts: { recorder, info() -> short text (time and distance), onWake({ ms, offMs }) }
  constructor(opts) {
    this.opts = opts;
    const r = this.rec = opts.recorder;
    this.at = Date.now(); this.off0 = r.offMs;
    this.state = 'intro'; this.readyAt = null; this.holdT = null;
    const el = this.el = document.createElement('div');
    el.className = 'pocket intro';
    el.innerHTML = `
      <div class="pk-top"><h2>Pocket mode</h2><p class="pk-msg"></p></div>
      <div class="pk-ring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52"/><circle cx="60" cy="60" r="52" class="pk-fill"/></svg><span>Hold 2 s<br>to wake</span></div>
      <div class="pk-bottom"><p class="pk-info"></p><p class="pk-warn">Don't press the side button or leave the app: that pauses recording.</p><button class="btn ghost pk-now">Go black now</button></div>`;
    document.body.appendChild(el);
    document.body.classList.add('pocketing');
    this.$ = s => el.querySelector(s);
    this.$('.pk-now').onclick = () => this.set('black');
    el.style.setProperty('--hold', HOLD_MS + 'ms');

    // no scrolling, edge swipes, long-press menus or clicks from the pocket
    el.addEventListener('touchstart', e => { if (!e.target.closest('.pk-now')) e.preventDefault(); }, { passive: false });
    el.addEventListener('touchmove', e => e.preventDefault(), { passive: false });
    el.addEventListener('contextmenu', e => e.preventDefault());
    const onRing = e => {
      const b = this.$('.pk-ring').getBoundingClientRect();
      return Math.hypot(e.clientX - b.left - b.width / 2, e.clientY - b.top - b.height / 2) <= RING_R;
    };
    el.addEventListener('pointerdown', e => {
      this.cancelHold();
      if (this.state === 'black' || this.state === 'peek') this.peek();
      if (e.isPrimary && onRing(e)) this.startHold(); // a second touch means fabric or a palm, not a fingertip
    });
    el.addEventListener('pointermove', e => { if (this.holdT && e.isPrimary && !onRing(e)) this.cancelHold(); });
    ['pointerup', 'pointercancel'].forEach(ev => el.addEventListener(ev, () => this.cancelHold()));

    this.onUpdate = () => { if (!r.active) this.close(); else this.render(); };
    this.onVis = () => { if (document.visibilityState === 'visible') { if (this.state !== 'intro') this.peek(INTRO_MS); } else this.cancelHold(); };
    r.addEventListener('update', this.onUpdate);
    document.addEventListener('visibilitychange', this.onVis);
    this.tick = setInterval(() => this.render(), 1000);
    // hides the status and navigation bars where the browser allows it (Android)
    try { document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })?.catch(() => {}); } catch {}
    this.render();
  }

  set(state) {
    this.state = state;
    this.el.className = 'pocket ' + state;
    clearTimeout(this.peekT);
    this.render();
  }

  peek(ms = PEEK_MS) {
    this.set('peek');
    this.peekT = setTimeout(() => { if (this.holdT) this.peek(); else this.set('black'); }, ms);
  }

  startHold() {
    this.el.classList.add('holding');
    this.holdT = setTimeout(() => this.wake(), HOLD_MS);
  }

  cancelHold() {
    clearTimeout(this.holdT); this.holdT = null;
    this.el.classList.remove('holding');
  }

  render() {
    if (this.state === 'black') return; // nothing to draw: let the phone rest
    const r = this.rec, unsafe = !r.wakeLock || lockUnreliable();
    const recording = !r.denied && r.lastFixAt != null && Date.now() - r.lastFixAt < FRESH_MS; // one bad reading doesn't matter
    if (this.state === 'intro') {
      this.$('.pk-msg').textContent = !recording ? (r.denied ? r.error : 'Waiting for GPS. Keep the phone out in the open for a moment…')
        : unsafe ? 'This phone may not keep the screen on. Set Settings › Display & Brightness › Auto-Lock to Never before you ride.'
          : 'Recording. The screen now goes black and ignores taps, so you can pocket it.';
      this.el.classList.toggle('bad', recording ? unsafe : r.denied);
      // goes black by itself only once it's sure to keep recording
      if (!recording || unsafe) this.readyAt = null;
      else if (this.readyAt == null) this.readyAt = Date.now();
      else if (Date.now() - this.readyAt >= INTRO_MS && !this.holdT) { this.set('black'); return; }
    }
    this.$('.pk-info').textContent = (recording ? '● ' : 'No GPS · ') + this.opts.info();
  }

  wake() {
    const res = { ms: Date.now() - this.at, offMs: this.rec.offMs - this.off0 };
    this.close();
    this.opts.onWake?.(res);
  }

  close() {
    if (!this.el) return;
    this.cancelHold();
    clearTimeout(this.peekT); clearInterval(this.tick);
    this.rec.removeEventListener('update', this.onUpdate);
    document.removeEventListener('visibilitychange', this.onVis);
    document.body.classList.remove('pocketing');
    this.el.remove(); this.el = null;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.opts.onClose?.();
  }
}

// How to lock an iPhone into the app. The warning comes first: Apple says Crash Detection and Emergency
// Services are unavailable during a session (support.apple.com/en-us/ht202612).
export const guidedAccessHelp = () => !isIOS() ? '' : `
  <details class="pk-help"><summary>Block the side button too (Guided Access)</summary>
    <p class="pk-danger"><b>Safety:</b> Apple says Crash Detection and Emergency Services don't work during Guided Access. You'd have to end it before you could call for help. Think twice before using it on a ride, especially alone.</p>
    <p>It's an iPhone setting that holds the phone in one app.</p>
    <ol>
      <li>Once: open <b>Settings › Accessibility › Guided Access</b>, turn it on, set a passcode, and set <b>Display Auto-Lock</b> to Never.</li>
      <li>Start recording here, then triple-click the side button.</li>
      <li>In <b>Options</b> (or Session Settings), turn off <b>Side Button</b>, then tap <b>Start</b>. Leave Touch on, or the ring won't respond.</li>
      <li>To end it, triple-click the side button (double-click if you use Face ID on iOS 18 or older), then enter the passcode or use Face ID and tap <b>End</b>.</li>
    </ol>
  </details>`;
