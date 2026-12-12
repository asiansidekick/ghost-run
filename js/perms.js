// Permissions the recorder needs, asked for on the record screen before Start is shown.
// Location is required. Motion (iPhone only asks) is optional: without it acceleration comes from GPS alone.

export const motionAsks = () => typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function';
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const state = { location: 'unknown', motion: motionAsks() ? 'unknown' : 'granted' };
export const permState = () => ({ ...state });

// What we can find out without a tap. 'unknown' means we have to ask.
export async function checkPerms() {
  if (!('geolocation' in navigator)) state.location = 'unsupported';
  else if (state.location !== 'granted') {
    try {
      const s = await navigator.permissions.query({ name: 'geolocation' });
      if (s.state === 'granted') state.location = 'granted';
      else if (s.state === 'denied') state.location = 'denied';
    } catch { /* no Permissions API: ask */ }
  }
  if (state.motion === 'unknown') {
    // Safari answers without a tap once you've already said yes or no; otherwise it refuses and we ask on the tap.
    try { const r = await DeviceMotionEvent.requestPermission(); if (r === 'granted' || r === 'denied') state.motion = r; } catch {}
  }
  return permState();
}

// Must be called straight from a tap: iPhone only shows the prompts then.
export function askPerms() {
  const motion = state.motion === 'unknown' || state.motion === 'denied'
    ? DeviceMotionEvent.requestPermission().then(r => { state.motion = r === 'granted' ? 'granted' : 'denied'; }, () => { state.motion = 'denied'; })
    : Promise.resolve();
  const loc = state.location === 'unsupported' ? Promise.resolve() : new Promise(res => {
    navigator.geolocation.getCurrentPosition(
      () => { state.location = 'granted'; res(); },
      err => { state.location = err.code === 1 ? 'denied' : 'granted'; res(); }, // no fix yet is fine: permission was given
      { enableHighAccuracy: true, maximumAge: 60000, timeout: 20000 });
  });
  return Promise.all([motion, loc]).then(permState);
}

export const permsReady = s => s.location === 'granted' && s.motion !== 'unknown';

export function locationHelp() {
  if (isIOS()) return `On iPhone: open <b>Settings › Privacy &amp; Security › Location Services</b>, check it's on, then <b>Safari Websites</b> › <b>While Using the App</b> with Precise Location on. Then in Safari tap <b>aA › Website Settings › Location › Allow</b>, come back and tap Try again.`;
  return `In Chrome: tap the icon left of the web address › <b>Permissions</b> (or Site settings) › <b>Location</b> › <b>Allow</b>. Also check the phone's own Location setting is on. Then tap Try again.`;
}
export const motionHelp = () => `Motion access was refused, so acceleration will come from GPS only. To ask again, fully close the app (swipe it away), open it again and tap <b>Allow</b>. Or just record without it.`;
