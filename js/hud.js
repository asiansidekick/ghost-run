// Windscreen HUD: the phone lies flat on the dash and its screen reflects in the windscreen.
// Pure black (black doesn't reflect), a few huge bright readouts, the whole face mirrored,
// and keystone / stretch sliders so the reflection reads square on any windscreen angle.
import * as store from './store.js';
import { GHOST_SVG } from './livemap.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Big, thick arrows that stay readable as a faint reflection. viewBox 0 0 100 100, pointing up = straight on.
const HEAD = (x, y, a) => { // arrow head with its tip at (x, y), pointing at angle a (degrees, 0 = up)
  const r = a * Math.PI / 180, s = 24, d = 0.7;
  const back = k => [x - s * Math.sin(r + k), y + s * Math.cos(r + k)].map(v => v.toFixed(1)).join(' ');
  return `M${back(d)} L${x} ${y} L${back(-d)}`;
};
const ARROWS = {
  straight: `M50 92 V14 ${HEAD(50, 12, 0)}`,
  right: `M34 92 V52 Q34 36 50 36 H84 ${HEAD(86, 36, 90)}`,
  'slight right': `M40 92 V62 L74 24 ${HEAD(76, 22, 42)}`,
  'sharp right': `M30 92 V30 Q30 16 42 26 L76 66 ${HEAD(77, 68, 140)}`,
  uturn: `M28 92 V44 A22 22 0 0 1 72 44 V76 ${HEAD(72, 80, 180)}`,
};
export function arrowSvg(t) {
  if (!t) return '';
  if (t.type === 'arrive') return '<svg viewBox="0 0 100 100"><path d="M30 94 V10" class="st"/><path d="M33 12 H80 L68 30 L80 48 H33 Z" class="fl"/></svg>';
  if (t.type === 'waypoint') return '<svg viewBox="0 0 100 100"><path d="M50 92 C50 92 22 60 22 40 a28 28 0 0 1 56 0 C78 60 50 92 50 92 Z" class="st"/><circle cx="50" cy="40" r="9" class="fl"/></svg>';
  if (t.type === 'roundabout' || t.type === 'rotary') return `<svg viewBox="0 0 100 100"><circle cx="50" cy="56" r="17" class="st"/><path d="M50 92 V73 M50 39 V14 ${HEAD(50, 12, 0)}" class="st"/></svg>`;
  const m = t.modifier || 'straight';
  const left = m.includes('left');
  const key = m.replace('left', 'right');
  const d = ARROWS[key] || ARROWS.straight;
  return `<svg viewBox="0 0 100 100"><path d="${d}" class="st"${left ? ' transform="translate(100 0) scale(-1 1)"' : ''}/></svg>`;
}
const pointer = deg => `<svg viewBox="0 0 100 100"><path d="${ARROWS.straight}" class="st" transform="rotate(${Math.round(deg)} 50 52)"/></svg>`;

const MIRRORS = [['h', '↔ Side to side'], ['v', '↕ Top to bottom'], ['off', 'Off']];

export class WindscreenHud {
  // opts: { guide: bool, ghost: bool, onExit(), say(text) }
  constructor(parent, opts) {
    this.opts = opts;
    const el = this.el = document.createElement('div');
    el.className = 'whud' + (opts.guide ? ' has-nav' : '') + (opts.ghost ? ' has-ghost' : '');
    el.innerHTML = `
      <div class="wh-face">
        <div class="wh-nav"><div class="wh-arrow"></div><div class="wh-navtxt"><b class="wh-dist"></b><span class="wh-road"></span></div></div>
        <div class="wh-speed"><b class="wh-v">0</b><div class="wh-side"><div class="wh-limit" hidden><span></span></div><small class="wh-unit">km/h</small></div></div>
        <div class="wh-ghost"><div class="wh-gap"><b></b><span></span></div><div class="wh-bar"><i class="wh-track"></i><i class="wh-me"></i><i class="wh-gh">${GHOST_SVG}</i></div></div>
        <div class="wh-info"></div>
      </div>
      <div class="wh-quick" hidden>
        <label class="wh-row"><span>Keystone</span><input type="range" class="wh-key" min="-40" max="40" step="1"><em class="wh-keyv"></em></label>
        <label class="wh-row"><span>Brightness</span><input type="range" class="wh-bri" min="15" max="100" step="5"><em class="wh-briv"></em></label>
        <div class="wh-row wh-btns"><button class="wh-more">⚙ More</button><button class="wh-exit">Exit HUD</button></div>
      </div>
      <div class="wh-ctl" hidden>
        <div class="wh-row"><span>Mirror</span><div class="wh-seg">${MIRRORS.map(([k, l]) => `<button data-m="${k}">${l}</button>`).join('')}</div></div>
        <label class="wh-row"><span>Stretch</span><input type="range" class="wh-str" min="100" max="220" step="5"><em class="wh-strv"></em></label>
        <div class="wh-row wh-btns"><button class="wh-reset">Reset shape</button><button class="wh-exit">Exit HUD</button></div>
        <p class="wh-tip">Lay the phone flat on the dash under the windscreen, screen up, its top towards you (or pick ↕ if the top faces the glass). Turn the phone's brightness right up; the HUD's Brightness slider only dims it. Use Keystone if one end of the reflection looks wider than the other, and Stretch if it looks squashed.</p>
      </div>
      <div class="wh-hint">Tap to adjust</div>`;
    parent.appendChild(el);
    this.$ = s => el.querySelector(s);
    this.cur = {};
    this.prevSign = 0; this.flashUntil = 0;

    const s = store.settings();
    this.cfg = { mirror: s.hudMirror || 'h', key: s.hudKey ?? 0, stretch: s.hudStretch ?? 100, bright: s.hudBright ?? (s.hudDim ? 50 : 100) };
    // tap: keystone and brightness sliders drop in at the top, and go again 3 s after the last touch;
    // the rest (mirror, stretch, exit) is one tap further, under More
    const quick = this.$('.wh-quick'), ctl = this.$('.wh-ctl');
    let qT = null, cT = null;
    const showQuick = () => { quick.hidden = false; clearTimeout(qT); qT = setTimeout(() => { quick.hidden = true; }, 3000); };
    const showCtl = () => { ctl.hidden = false; clearTimeout(cT); cT = setTimeout(() => { ctl.hidden = true; }, 8000); };
    this.$('.wh-face').addEventListener('click', () => {
      if (!ctl.hidden) { ctl.hidden = true; return; }
      if (quick.hidden) showQuick(); else { clearTimeout(qT); quick.hidden = true; }
    });
    ['pointerdown', 'pointermove', 'input'].forEach(ev => { quick.addEventListener(ev, showQuick); ctl.addEventListener(ev, showCtl); });
    this.$('.wh-more').onclick = () => { clearTimeout(qT); quick.hidden = true; showCtl(); };
    ctl.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { this.cfg.mirror = b.dataset.m; this.apply(); });
    this.$('.wh-key').oninput = e => { this.cfg.key = +e.target.value; this.apply(); };
    this.$('.wh-bri').oninput = e => { this.cfg.bright = +e.target.value; this.apply(); };
    this.$('.wh-str').oninput = e => { this.cfg.stretch = +e.target.value; this.apply(); };
    this.$('.wh-reset').onclick = () => { this.cfg = { ...this.cfg, key: 0, stretch: 100 }; this.apply(); };
    this.el.querySelectorAll('.wh-exit').forEach(b => b.onclick = () => opts.onExit());
    this.onResize = () => this.apply(false);
    window.addEventListener('resize', this.onResize);
    setTimeout(() => this.$('.wh-hint')?.classList.add('gone'), 4000);
    this.apply(false);
  }

  apply(save = true) {
    const { mirror, key, stretch, bright } = this.cfg;
    if (save) store.saveSettings({ ...store.settings(), hudMirror: mirror, hudKey: key, hudStretch: stretch, hudBright: bright });
    const face = this.$('.wh-face');
    // perspective tilt makes one end wider (keystone): measure the warped face, then shrink and
    // re-centre it so the wide end still fits on the screen
    const mx = mirror === 'h' ? -1 : 1, my = mirror === 'v' ? -1 : 1;
    const warp = `perspective(900px) rotateX(${key}deg) scaleY(${stretch / 100})`;
    face.style.transform = warp;
    const box = this.el.getBoundingClientRect(), r = face.getBoundingClientRect();
    const fit = Math.min(1, box.width / r.width, box.height / r.height);
    const dx = (box.left + box.width / 2) - (r.left + r.width / 2), dy = (box.top + box.height / 2) - (r.top + r.height / 2);
    face.style.transform = `scale(${mx}, ${my}) translate(${dx * fit}px, ${dy * fit}px) scale(${fit}) ${warp}`;
    face.style.opacity = bright / 100;
    this.el.querySelectorAll('[data-m]').forEach(b => b.classList.toggle('on', b.dataset.m === mirror));
    this.$('.wh-key').value = key; this.$('.wh-keyv').textContent = (key > 0 ? '+' : '') + key + '°';
    this.$('.wh-str').value = stretch; this.$('.wh-strv').textContent = (stretch / 100).toFixed(2) + '×';
    this.$('.wh-bri').value = bright; this.$('.wh-briv').textContent = bright + '%';
  }

  set(sel, prop, v) {
    const k = sel + prop;
    if (this.cur[k] === v) return;
    this.cur[k] = v;
    const e = this.$(sel);
    if (prop === 'cls') e.className = v; else if (prop === 'html') e.innerHTML = v; else if (prop === 'hidden') e.hidden = v; else e.textContent = v;
  }

  // s: { speed, unit, limit, over, nav: {kind, turn, dist, road, deg}, ghost: {deltaS, finished}, info }
  update(s) {
    this.set('.wh-v', 'text', s.speed);
    this.set('.wh-unit', 'text', s.unit);
    this.set('.wh-limit', 'hidden', s.limit == null);
    if (s.limit != null) this.set('.wh-limit span', 'text', String(s.limit));
    this.set('.wh-speed', 'cls', 'wh-speed' + (s.over ? ' over' : ''));
    this.set('.wh-info', 'html', s.info || '');

    const n = s.nav;
    if (n) {
      let arrow = '', dist = '', road = '', cls = '';
      if (n.kind === 'turn') { arrow = arrowSvg(n.turn); dist = n.dist; road = n.road; cls = n.soon ? ' soon' : ''; }
      else if (n.kind === 'start') { arrow = n.deg != null ? pointer(n.deg) : ''; dist = n.dist || '…'; road = 'to the start'; }
      else if (n.kind === 'off') { arrow = '<svg viewBox="0 0 100 100"><path d="M50 10 L94 88 H6 Z M50 40 V62 M50 74 V76" class="st"/></svg>'; dist = 'OFF ROUTE'; road = n.road; cls = ' off'; }
      else if (n.kind === 'done') { arrow = arrowSvg({ type: 'arrive' }); dist = 'FINISH'; road = ''; }
      else { dist = '…'; road = n.road || ''; }
      this.set('.wh-nav', 'cls', 'wh-nav' + cls);
      this.set('.wh-arrow', 'html', arrow);
      this.set('.wh-dist', 'text', dist);
      this.set('.wh-road', 'text', road);
    }

    const g = s.ghost;
    if (this.opts.ghost) {
      let big = '', lbl = '', cls = '';
      if (!g || g.deltaS == null) { big = '—'; lbl = g && g.waiting ? 'ghost waits at the start' : 'ghost'; }
      else {
        const a = Math.abs(Math.round(g.deltaS));
        const sign = a < 1 ? 0 : g.deltaS < 0 ? 1 : -1; // 1 = you're ahead
        // passing: the lead changed hands
        if (sign && this.prevSign && sign !== this.prevSign && !g.finished) {
          this.flash = sign > 0 ? 'YOU PASSED THE GHOST' : 'THE GHOST PASSED YOU';
          this.flashUntil = Date.now() + 4000;
          this.opts.say?.(sign > 0 ? 'You passed the ghost' : 'The ghost passed you');
        }
        if (sign) this.prevSign = sign;
        big = a < 1 ? '0' : (g.deltaS < 0 ? '−' : '+') + (a >= 60 ? `${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}` : `${a}`);
        lbl = a < 2 ? 'side by side' : g.deltaS < 0 ? 's ahead' : 's behind';
        if (a >= 60) lbl = lbl.replace(/^s /, '');
        cls = a < 2 ? ' level' : g.deltaS < 0 ? ' ahead' : ' behind';
        if (g.finished) lbl += ' · finished';
      }
      const flashing = Date.now() < this.flashUntil;
      if (flashing) cls += ' passing';
      this.set('.wh-ghost', 'cls', 'wh-ghost' + cls);
      this.set('.wh-gap b', 'text', flashing ? '' : big);
      this.set('.wh-gap span', 'text', flashing ? this.flash : lbl);
    }
  }

  // metres the ghost is ahead of you along the route (negative: behind you); moves the ghost on the bar
  setGhostGap(m) {
    if (m == null) { this.$('.wh-gh').style.opacity = 0; return; }
    const f = Math.max(-1, Math.min(1, m / 250));
    const gh = this.$('.wh-gh');
    gh.style.opacity = 1;
    gh.style.left = (50 + f * 44) + '%';
  }

  remove() { window.removeEventListener('resize', this.onResize); this.el.remove(); }
}
