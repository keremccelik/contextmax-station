/* Halden Cross, live: the interface. Everything drawn in HTML over the scene: the moment (clock, the sky, the line),
   the thread of Savant's notes, the scores of the two worlds and the timeline. The markup is in index.html, the
   styles, icons and font in ui/. live3d.js owns `app`.

   app: { data, byTick, first, last, excluded, world, playing, following, msPerTick, stepMs, p, live, lap, seek(p),
          goLive(), behind(), exists(tick), storyOpen, openStory?(), closeStory?(), screens?.thumb?(), now() }
     data      web/live/replay.json: ticks, worlds.on/off (screens `s`, `sales`), notes, biz, prices, analysis, excluded
     world     'on' | 'off': which world the scene shows. Set it to switch.
     live      the live edge, in ticks, set by the broadcast clock (live3d.js): one step every stepMs of real time.
     p         what is on screen. While `following`, p is the live edge; a pause or a seek back leaves it behind, and
               it then replays at msPerTick until it reaches the edge again.
     now()     the animation clock in ms
   Return { update(i, f), inset() }. inset() gives the px on each side that the interface covers, so the scene can
   centre the city in what is left: { left, right, top, bottom }. live3d.js reads it at start and on window resize.

   The scene draws only a few frames a second while it is still, so the interface keeps its own frame loop: a press
   shows at once, and the sky keeps moving while the replay is paused. Everything it moves is stepped
   from app.now(), never by a CSS transition. It writes to the page only what changed, and it stops while the story
   window is open.

   Nothing here is hardcoded from a run: the scores are running sums of worlds.*.sales (they end on analysis.all),
   the headline and the per-day lifts are read from analysis, the markers from ticks, the left-out ticks from excluded. */
const $ = id => document.getElementById(id);
const ICONS = './ui/icons.svg#';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cap = s => String(s).charAt(0).toUpperCase() + String(s).slice(1);
const money = v => '£' + Math.round(v).toLocaleString('en-GB');
const signed = (v, text) => (v < 0 ? '−' : '+') + text;      // a real minus, so it is as wide as the plus
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const easeOut = k => 1 - Math.pow(1 - clamp(k, 0, 1), 3);
const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="${ICONS}${name}"/></svg>`;
/* Set an attribute or a style only when it changes: most frames change nothing. */
const put = (el, name, v) => { const c = el.__put || (el.__put = {}); if (c[name] !== v) { c[name] = v; el.setAttribute(name, v); } };
const sty = (el, name, v) => { const c = el.__sty || (el.__sty = {}); if (c[name] !== v) { c[name] = v; el.style[name] = v; } };

/* A number that rolls: one wheel per digit, everything else stands still. set(text) names the value; step(k) moves
   every wheel a share k of the way to its digit, the short way round, and says whether any is still moving. Digits
   keep their wheel from the right, so £999 becoming £1,000 rolls three wheels and adds one. */
const STRIP = [...'01234567890'].map(d => `<u>${d}</u>`).join('');
function makeRoll(el) {
  let shape = null, wheels = [];
  return {
    set(text, snap) {
      text = String(text);
      const sh = text.replace(/\d/g, '0');
      if (sh !== shape) {
        const old = wheels, fresh = shape === null; shape = sh;
        el.innerHTML = '<i class="z">0</i>' + [...text].map(c => /\d/.test(c) ? `<i class="w"><b>${STRIP}</b></i>` : `<i>${esc(c)}</i>`).join('');
        wheels = [...el.querySelectorAll('.w > b')].map(b => ({ b, pos: 0, to: 0, drawn: -1 }));
        for (let k = 1; k <= wheels.length; k++) { const o = old[old.length - k]; if (o) wheels[wheels.length - k].pos = o.pos; }
        if (fresh) snap = true;
      }
      const digits = text.replace(/\D/g, '');
      wheels.forEach((w, k) => { w.to = +digits[k]; if (snap) w.pos = w.to; });
    },
    step(k) {
      let busy = false;
      for (const w of wheels) {
        const d = ((w.to - w.pos) % 10 + 15) % 10 - 5;
        w.pos = Math.abs(d) < 0.004 ? w.to : (w.pos + d * k + 10) % 10;
        if (w.pos !== w.to) busy = true;
        if (w.pos !== w.drawn) { w.b.style.transform = `translateY(${(-w.pos * 1.12).toFixed(3)}em)`; w.drawn = w.pos; }
      }
      return busy;
    },
  };
}

/* The sky beside the clock: one filled icon (ui/icons.svg) that turns from sun to moon to cloud to rain as the ticks
   do, by a cross-fade. The sun turns once in forty seconds; the others breathe a little. */
function makeSky(svg) {
  const names = ['moon', 'sun', 'cloud', 'rain', 'drizzle', 'snow'];
  svg.innerHTML = names.map(n => `<g class="sk-${n}"><use href="${ICONS}${n === 'drizzle' ? 'rain' : n}" width="32" height="32"/></g>`).join('');
  const L = {}, w = {}, want = {};
  for (const n of names) { L[n] = svg.querySelector('.sk-' + n); w[n] = 0; want[n] = 0; }
  let label = '';
  return {
    set(t) {
      const wet = t.weather === 'rain' || t.rain_mm_h >= 1 ? 'rain' : t.weather === 'drizzle' || t.rain_mm_h > 0 ? 'drizzle' : /snow|sleet/i.test(t.weather) ? 'snow' : null;
      for (const n of names) want[n] = 0;
      want[wet || (t.weather === 'clear' || t.weather === 'sunny' ? (t.daylight >= 0.4 ? 'sun' : 'moon') : 'cloud')] = 1;
      if (label !== t.weather) { label = t.weather; svg.setAttribute('aria-label', cap(t.weather)); }
    },
    step(now, k, snap) {
      let busy = false;
      for (const n of names) {
        const v = snap || Math.abs(want[n] - w[n]) < 0.004 ? want[n] : w[n] + (want[n] - w[n]) * k;
        if (v !== want[n]) busy = true;
        w[n] = v;
        sty(L[n], 'opacity', v.toFixed(3)); sty(L[n], 'display', v > 0 ? '' : 'none');
      }
      const s = now / 1000;
      if (w.sun > 0) put(L.sun, 'transform', `rotate(${(s * 9 % 360).toFixed(1)} 16 16)`);
      for (const n of ['moon', 'cloud', 'rain', 'drizzle', 'snow']) if (w[n] > 0) put(L[n], 'transform', `translate(${(0.7 * Math.sin(s * 0.42)).toFixed(2)} ${(0.5 * Math.sin(s * 0.6)).toFixed(2)})`);
      return busy;
    },
  };
}

import { X_URL, REPO_URL, linkable } from './links.js';

export function createPanel(app) {
  for (const [id, url] of [['linkX', X_URL], ['linkRepo', REPO_URL]]) { const l = document.getElementById(id); if (l && linkable(url)) { l.href = url; l.hidden = false; } }
  const { data, first, last, excluded } = app;
  const ticks = data.ticks, T = ticks.length, live = $('live'), ui = $('ui'), story = $('story');
  const A = data.analysis || {};
  /* A run still going: worlds and analysis cover the ticks both worlds have finished (app.last); the rest of the three
     days is not played yet. data.partial.final turns true once the run is over, and the page reads as a finished run. */
  const P = data.partial && !data.partial.final ? data.partial : null;
  const tickNo = i => ticks[i].tick;
  const mins = s => +s.slice(0, 2) * 60 + +s.slice(3, 5);
  const tickMin = T > 1 ? ((mins(ticks[1].time) - mins(ticks[0].time)) % 1440 + 1440) % 1440 || 10 : 10;

  /* ---------------------------------------------------------------- what each world took, per tick and so far */
  const series = {};
  for (const w of ['on', 'off']) {
    const rev = new Float64Array(T), cnt = new Float64Array(T), cumRev = new Float64Array(T), cumCnt = new Float64Array(T);
    let r = 0, c = 0;
    for (let i = 0; i < T; i++) {
      const row = app.byTick[w].get(tickNo(i));
      if (row && !excluded.has(tickNo(i))) for (const v of Object.values(row.sales || {})) { cnt[i] += v[0]; rev[i] += v[1]; }
      cumRev[i] = r += rev[i]; cumCnt[i] = c += cnt[i];
    }
    /* The wave: takings per ten minutes, smoothed over about forty. Only the ticks that count go in, so the
       left-out tail neither bends the line before it nor sets the scale. */
    const wave = new Float64Array(T), counts = i => i >= first && i <= last && !excluded.has(tickNo(i));
    for (let i = first; i <= last; i++) {
      let num = 0, den = 0;
      for (let j = Math.max(first, i - 6); j <= Math.min(last, i + 6); j++) if (counts(j)) { const k = Math.exp(-((i - j) ** 2) / 8); num += rev[j] * k; den += k; }
      wave[i] = den ? num / den : 0;
    }
    series[w] = { rev, cnt, cumRev, cumCnt, wave };
  }
  const waveAt = (w, p) => {                                   // the line's value at p; points sit mid-tick
    const q = clamp(p - 0.5, first, last), a = Math.floor(q), b = Math.min(last, a + 1);
    return series[w].wave[a] + (series[w].wave[b] - series[w].wave[a]) * (q - a);
  };

  /* ---------------------------------------------------------------- reading a tick */
  const skyIcon = t => t.weather === 'rain' ? 'rain' : t.weather === 'drizzle' ? 'drizzle' : t.rain_mm_h > 0 ? 'rain'
    : t.weather === 'clear' || t.weather === 'sunny' ? (t.daylight >= 0.4 ? 'sun' : 'moon') : 'cloud';
  const skyKind = t => t.weather === 'rain' || t.weather === 'drizzle' || t.rain_mm_h > 0 ? 'wet' : t.weather === 'clear' || t.weather === 'sunny' ? 'fair' : 'grey';
  const lineKind = t => !t.line_status || /good/i.test(t.line_status) ? 'good' : /severe|suspend|closed/i.test(t.line_status) ? 'severe' : 'minor';
  const degrees = t => signed(t.temp_c, Math.abs(Math.round(t.temp_c)) + '°').replace(/^\+/, '');
  const short = i => `${ticks[i].weekday.slice(0, 3)} ${ticks[i].time}`;
  const span = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} m` : ''}`;
  function runs(key) {                                         // stretches of ticks that share key(t)
    const out = []; let cur = null;
    ticks.forEach((t, i) => { const k = key(t, i); if (cur && cur.k === k) cur.b = i; else out.push(cur = { k, a: i, b: i }); });
    return out;
  }

  /* ---------------------------------------------------------------- the moment */
  const rolls = {};
  for (const id of ['clock', 'temp', 'revOn', 'revOff', 'cntOn', 'cntOff', 'leadPct', 'leadAbs']) rolls[id] = makeRoll($(id));
  const sky = makeSky($('sky'));
  /* The clock walks through the minutes of a step while a step lasts long enough to read them (live, or 1×). */
  const two = n => String(n).padStart(2, '0');
  let momentAt = -1, clockAt = '';
  function moment(i, f, snap) {
    const t = ticks[i], slow = (app.following ? app.stepMs : app.msPerTick) >= 5000;
    const m = mins(t.time) + (slow ? Math.min(tickMin - 1, Math.floor(f * tickMin)) : 0), tx = `${two(Math.floor(m / 60) % 24)}:${two(m % 60)}`;
    if (tx !== clockAt) { clockAt = tx; rolls.clock.set(tx, snap); }
    if (i === momentAt) return; momentAt = i;
    $('day').textContent = t.weekday;
    sky.set(t);
    $('weatherTx').textContent = cap(t.weather);
    $('rainTx').hidden = !t.rain_mm_h; $('rainTx').textContent = t.rain_mm_h ? `${t.rain_mm_h} mm/h` : '';
    rolls.temp.set(degrees(t), snap);
    $('lineTx').textContent = cap(t.line_status || 'good service'); $('line').dataset.s = lineKind(t);
    $('event').hidden = !t.event; if (t.event) $('eventTx').textContent = cap(t.event);
  }

  /* ---------------------------------------------------------------- the scores */
  let scoresAt = -1;
  function scores(i, snap) {
    if (i === scoresAt) return; scoresAt = i;
    const on = series.on.cumRev[i], off = series.off.cumRev[i], diff = on - off;
    rolls.revOn.set(money(on), snap); rolls.revOff.set(money(off), snap);
    for (const [w, W] of [['on', 'On'], ['off', 'Off']]) {
      const n = Math.round(series[w].cumCnt[i]);
      rolls['cnt' + W].set(n.toLocaleString('en-GB'), snap); $('unit' + W).textContent = n === 1 ? 'conversion' : 'conversions';
    }
    const pct = off > 0 ? diff / off * 100 : null;
    rolls.leadPct.set(pct === null || Math.abs(pct) >= 1000 ? '–' : signed(pct, Math.abs(pct).toFixed(1) + '%'), snap);
    rolls.leadAbs.set(signed(diff, money(Math.abs(diff))), snap);
    $('lead').dataset.sign = diff < 0 ? 'neg' : 'pos';
  }
  const all = A.all, lift = all?.revenue_lift_pct, visits = all?.visits ?? P?.visits;
  const overVisits = visits ? ` over ${visits.toLocaleString('en-GB')} visits` : '';
  if (P) {                                                     // provisional: say how far the run has got
    const at = ticks.findIndex(t => t.tick === P.through_tick), through = at >= 0 ? short(at) : P.through;
    $('whole').textContent = lift != null ? `So far, through ${through}: ${signed(lift, Math.abs(lift) + '%')} revenue${overVisits}` : `So far, through ${through}: no visits finished in both worlds yet`;
    $('whole').title = 'Provisional: the run is still going, and these figures change as it plays on. Reload for the latest hours.';
    $('whole').dataset.partial = '';
  } else if (lift != null) {
    $('whole').textContent = `Whole run, paired: ${signed(lift, Math.abs(lift) + '%')} revenue${overVisits}`;
    if (all.ci95_per_visit) $('whole').title = `£${all.revenue_diff_per_visit} more per visit (95% interval £${all.ci95_per_visit[0]} to £${all.ci95_per_visit[1]})` + (A.excluded?.reason ? `. ${A.excluded.reason}` : '');
  } else $('whole').hidden = true;

  /* ---------------------------------------------------------------- the thread
     With Savant: its notes, newest first. The station's own line (the hour and what it brought) sits on the end
     side in a pane, Savant's words straight on the frost, then a snippet for each screen it changed: a small picture
     of the ad, whose it is and what it says, why, and Snap's scores where the copy went through Snap's gate. Four
     notes at first; "Show earlier" adds four more, up to twelve. Rotation: nobody writes, so the thread says so and
     lists what the rotation has up. */
  const feed = $('feed'), notes = $('notes'), noteKeys = Object.keys(data.notes || {}).map(Number).sort((a, b) => a - b);
  const PAGE = 4, MAX_PAGES = 3;
  const HUE = { coffee: 38, bakery: 64, bar: 318, 'bike share': 152, cinema: 284, 'craft shop': 350, food: 16, 'grocery delivery': 124, gym: 204, shoes: 238, sneakers: 182 };
  const hueOf = b => { const c = data.biz?.[b]?.category ?? b; if (c in HUE) return HUE[c]; let h = 0; for (const ch of String(c)) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
  const bizName = b => data.biz?.[b]?.name || b;
  const bizKind = b => { const c = data.biz?.[b]?.category, n = bizName(b).toLowerCase(); return c && !c.split(' ').some(w => n.includes(w)) ? c : ''; };   // "coffee", unless the name says it
  const PLACE = { roof: 'Rooftop', facade: 'Facade', shelter: 'Bus shelter', ribbon: 'Hall ribbon', col: 'Hall column', island: 'Platform' };
  const placeOf = s => PLACE[String(s).replace(/-.*$/, '')] || s;
  const heard = i => {
    const t = ticks[i], k = lineKind(t);
    return `<p class="heard">${icon(skyIcon(t))}<span>${esc(short(i))}</span><small>${esc(cap(t.weather))}, ${degrees(t)}</small>`
      + (k !== 'good' ? `<span class="w-${k}">${esc(cap(t.line_status))}</span>` : '') + (t.event ? `<span>${esc(cap(t.event))}</span>` : '') + '</p>';
  };
  /* Snap's gate: [screen, business, headline, {names_product, clean, honest}, passed]. Three rings, full at 1. */
  const SNAP = [['names_product', 'product'], ['clean', 'clean'], ['honest', 'honest']];
  const gateOf = (n, s, b, h) => (n.gate || []).find(g => g[0] === s && g[1] === b && g[2] === h);
  function snapHTML(g) {
    const sc = g[3] || {};
    const rings = SNAP.filter(([key]) => typeof sc[key] === 'number').map(([key, label]) => {
      const v = clamp(sc[key], 0, 1);
      return `<span class="ring ${v >= 0.5 ? 'ok' : 'low'}" title="${esc(label)}: ${v.toFixed(2)}"><svg viewBox="0 0 14 14" aria-hidden="true"><circle class="tr" cx="7" cy="7" r="5.3"/><circle class="val" cx="7" cy="7" r="5.3" pathLength="100" stroke-dasharray="${(v * 100).toFixed(1)} 100" transform="rotate(-90 7 7)"/></svg>${esc(label)}</span>`;
    }).join('');
    return rings ? `<span class="snap"><b>Snap</b>${rings}</span>` : '';
  }
  const FAILS = { names_product: 'product not named', clean: 'not clean', honest: 'not honest' };   // one wording for rej and gate
  const reason = s => String(s || 'refused').replace(/^gate:\s*/, '').split(/\s*,\s*/).map(k => FAILS[k] || k.replace(/_/g, ' ')).join(', ');
  /* A change that was turned down is still in `changed`, but never reached its screen: shown once, struck, with why.
     Snap's gate gives reasons "gate: …"; the station's rules give others (e.g. "business cap: at most 4 screens at
     once") and may name no headline. */
  const sameRej = (x, s, b, h) => x.screen === s && x.business === b && (x.headline == null || x.headline === h);
  const isGate = r => /^gate:/.test(r?.reason || '');
  function snippet(n, s, b, h, why) {
    const g = gateOf(n, s, b, h), r = (n.rej || []).find(x => sameRej(x, s, b, h));
    const low = g && g[4] === false ? SNAP.filter(([key]) => typeof g[3]?.[key] === 'number' && g[3][key] < 0.5).map(([key]) => FAILS[key]) : [];
    const held = r && isGate(r) ? `Held back by the check: ${reason(r.reason)}` : r ? `Not placed: ${String(r.reason === 'unknown business' ? 'the shop was given by name, not by its id' : r.reason || 'refused').replace(/\b(?:new|pool):[a-z0-9-]+:/g, '').replace(/:\s*/, ', ')}`
      : g && g[4] === false ? `Held back by the check: ${low.join(', ') || 'refused'}` : null;
    const name = bizName(b), kind = bizKind(b);
    return `<li class="snip${held ? ' stopped' : ''}"><span class="thumb" data-s="${esc(s)}" data-b="${esc(b)}" data-h="${esc(h ?? '')}" style="--hue:${hueOf(b)}"><i>${esc(name.charAt(0))}</i></span>`
      + `<span class="what"><b>${esc(name)}</b>${kind ? `<small>${esc(kind)}</small>` : ''}${h ? ` “${esc(h)}”` : ''}</span><span class="scr" title="${esc(s)}">${esc(placeOf(s))}</span>`
      + `<span class="why">${held ? esc(held) : esc(why || '')}</span>${g ? snapHTML(g) : ''}</li>`;
  }
  function noteHTML(k, newest) {
    const n = data.notes[k], i = ticks.findIndex(t => t.tick === k), ch = n.changed || [];
    const rows = ch.map(c => [c[0], c[1], c[2], c[3]]);
    for (const r of n.rej || []) if (!ch.some(c => sameRej(r, c[0], c[1], c[2]))) rows.push([r.screen, r.business, r.headline, '']);
    const show = newest ? (innerHeight >= 860 ? 3 : 2) : 1, rest = rows.length - show;
    const snips = rows.slice(0, show).map(c => snippet(n, ...c)).join('');
    return `<article class="note${newest ? '' : ' old'}" data-k="${k}">${i >= 0 ? heard(i) : ''}<p class="by"><b>Savant</b>${n.tok ? `<span class="meta" title="The whole diary, read in one request">${icon('tokens')}${Number(n.tok).toLocaleString('en-GB')} tokens read</span>` : ''}${n.sec != null ? `<span class="meta" title="Time to read it all and answer">${icon('think')}${esc(n.sec)} s</span>` : ''}</p>`
      + (String(n.note ?? '').trim() ? `<p class="say">${esc(String(n.note).replace(/\s*[{}]+\s*$/, ''))}</p>` : `<p class="say none">No note came back at this step${rows.length ? '' : ' and changed nothing; every screen kept its ad'}.</p>`) + `${snips ? `<ul class="snips">${snips}</ul>` : ''}`
      + (rest > 0 ? `<p class="more">and ${rest} more ${rest === 1 ? 'screen' : 'screens'}</p>` : '') + '</article>';
  }
  function quietHTML(i) {
    const row = app.byTick.off.get(tickNo(i)), on = Object.entries(row?.s || {});
    const show = innerHeight >= 860 ? 3 : 2, rest = on.length - show;
    const snips = on.slice(0, show).map(([sc, v]) => snippet({}, sc, v[0], v[1], v[2] || '')).join('');
    return `<article class="note quiet">${heard(i)}<p class="by"><b>Rotation</b><span class="meta">${icon('repeat')}screens take turns</span></p>`
      + `<p class="say">This is the comparison. No model is involved here: every screen shows the next ad on a fixed list, so each open shop gets the same share of airtime, in rain or rush hour alike. The people and the dice are the same as with routing, so any gap in revenue comes from the screens.</p>`
      + (snips ? `<p class="more">On the screens now</p><ul class="snips">${snips}</ul>` : '') + (rest > 0 ? `<p class="more">and ${rest} more ${rest === 1 ? 'screen' : 'screens'}</p>` : '') + '</article>';
  }
  /* The ad itself, small: screens.js draws it (app.screens.thumb(screen, business, headline, { w, h, dpr }) gives a
     data URL, or null while the picture loads or when the copy has no art). Until then, and for copy with no art, a
     chip in the business's colour with its initial. A miss is asked again a few times, also while the replay is paused. */
  let thumbRetry = null;
  function fillThumbs(tries = 0) {
    clearTimeout(thumbRetry);
    const fn = app.screens?.thumb; if (typeof fn !== 'function') return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    let missed = false;
    for (const el of notes.querySelectorAll('.thumb:not(.art):not([data-h=""])')) {   // a rule's refusal with no headline keeps its chip
      let url = null;
      try { url = fn.call(app.screens, el.dataset.s, el.dataset.b, el.dataset.h, { w: 44, h: 28, dpr }); } catch { url = null; }
      if (typeof url !== 'string' || !url) { missed = true; continue; }
      const img = new Image(); img.alt = ''; img.decoding = 'async'; img.src = url;
      el.replaceChildren(img); el.classList.add('art');
    }
    if (missed && tries < 5) thumbRetry = setTimeout(() => fillThumbs(tries + 1), 500 * (tries + 1));
  }
  let threadKey = '', threadTick = -1, threadWorld = '', pages = 1, slide = null;
  function thread(i, now) {
    const tk = tickNo(i), key = `${app.world}:${tk}:${pages}`; if (key === threadKey) return;
    const stepped = app.world === 'on' && threadWorld === 'on' && tk === threadTick + 1 && app.playing;
    if (app.world !== threadWorld || (tk !== threadTick && tk !== threadTick + 1)) { pages = 1; feed.scrollTop = 0; }   // a switch or a jump starts at the top
    threadKey = `${app.world}:${tk}:${pages}`; threadTick = tk; threadWorld = app.world;
    endSlide();
    if (app.world === 'off') { notes.innerHTML = quietHTML(i); fillThumbs(); return; }
    const before = stepped ? new Map([...notes.children].filter(a => a.dataset.k).map(a => [a.dataset.k, a.offsetTop])) : null;
    /* keep the reader's place: the note at the top of the view stays where it is */
    let anchor = null;
    if (feed.scrollTop > 0) for (const a of notes.children) if (a.offsetTop + a.offsetHeight > feed.scrollTop) { anchor = { k: a.dataset.k, d: a.offsetTop - feed.scrollTop }; break; }
    const upto = noteKeys.filter(k => k <= tk), ids = upto.slice(-PAGE * pages).reverse();
    const older = upto.length > ids.length;
    notes.innerHTML = (ids.map((k, n) => noteHTML(k, n === 0)).join('') || '<article class="note quiet"><p class="say">No notes in this run yet.</p></article>')
      + (older ? (pages < MAX_PAGES ? `<button type="button" class="earlier" id="earlier">Show earlier notes</button>` : `<p class="end">Earlier notes: go back on the timeline</p>`) : '');
    fillThumbs();
    if (anchor) { const a = notes.querySelector(`[data-k="${anchor.k}"]`); if (a) feed.scrollTop = a.offsetTop - anchor.d; }
    /* A new note: every note that was there starts where it stood and glides to its new place, and the new one fades
       in at the top once they have made room. Nothing jumps first. */
    if (before && !anchor && feed.scrollTop === 0 && ids[0] === tk) {
      const items = [];
      for (const el of notes.children) {
        const was = before.get(el.dataset.k), fresh = was === undefined && el.dataset.k !== undefined;
        const d = fresh ? -14 : was === undefined ? 0 : was - el.offsetTop;
        if (d || fresh) items.push({ el, d, fresh });
      }
      if (items.length) { slide = { t0: now, ms: Math.min(640, Math.max(260, app.msPerTick * 0.6)), items }; stepSlide(now); }
    }
  }
  function endSlide() {
    if (slide) for (const it of slide.items) { it.el.style.transform = ''; it.el.style.opacity = ''; }
    slide = null;
  }
  function stepSlide(now) {
    if (!slide) return false;
    const k = (now - slide.t0) / slide.ms, e = easeOut(k);
    if (k >= 1) { endSlide(); return false; }
    for (const it of slide.items) {
      it.el.style.transform = `translateY(${(it.d * (1 - e)).toFixed(2)}px)`;
      if (it.fresh) it.el.style.opacity = clamp((k - 0.3) / 0.6, 0, 1).toFixed(3);
    }
    return true;
  }
  feed.addEventListener('click', e => { if (e.target.closest('#earlier')) { pages = Math.min(MAX_PAGES, pages + 1); poke(); } });

  /* ---------------------------------------------------------------- the timeline
     A live broadcast of three days. The band and the two lines exist up to the live edge, nothing after it. Behind
     the playhead they are drawn in full, between the playhead and the live edge faintly (there, not yet watched). The
     live edge shows as a dashed line while the playhead is behind it; "Live" in the transport goes back to it. Behind the lines: the days as
     vertical blocks, light by day and dark by night. Above: what changed, weather on the first row, the line and
     events on the second. Left-out ticks are hatched. */
  const chart = $('chart');
  let geo = null;
  function buildChart() {
    const W = Math.round(chart.clientWidth), H = Math.round(chart.clientHeight); if (W < 40 || H < 40) return;
    const lane = H < 110 ? 14 : 16, ic = lane - 3, axis = 20, top = lane * 2 + 4, bottom = H - axis - 1, ph = bottom - top;
    const x = v => (v - first) / (T - first) * W;
    const max = Math.max(1e-6, ...series.on.wave, ...series.off.wave) * 1.1, y = v => bottom - v / max * (ph - 3);
    const f1 = v => v.toFixed(1);

    /* day and night */
    const stops = cls => ticks.map((t, i) => i >= first ? `<stop class="${cls}" offset="${((i + 0.5 - first) / (T - first)).toFixed(4)}" stop-opacity="${(cls === 'sd' ? t.daylight : 1 - t.daylight).toFixed(2)}"/>` : '').join('');
    const blocks = runs(t => t.daylight >= 0.5).filter(r => r.b >= first);
    const glyphs = blocks.map(r => { const a = Math.max(r.a, first), w = x(r.b + 1) - x(a); return w >= 30 ? `<use class="glyph" href="${ICONS}${r.k ? 'sun' : 'moon'}" x="${f1(x(a) + w / 2 - 5.5)}" y="${top + 4}" width="11" height="11"/>` : ''; }).join('');

    /* the lines and the gap between them */
    const pts = w => { let d = ''; for (let i = first; i <= last; i++) d += `${i === first ? 'M' : 'L'}${f1(x(i + 0.5))} ${f1(y(series[w].wave[i]))}`; return d; };
    const gap = { on: '', off: '' };
    for (let i = first; i < last; i++) {
      const xa = x(i + 0.5), xb = x(i + 1.5), a1 = series.on.wave[i], a2 = series.on.wave[i + 1], b1 = series.off.wave[i], b2 = series.off.wave[i + 1], d1 = a1 - b1, d2 = a2 - b2;
      if (d1 * d2 < 0) {                                       // the lines cross inside this step: split it there
        const k = d1 / (d1 - d2), xm = xa + (xb - xa) * k, ym = y(a1 + (a2 - a1) * k);
        gap[d1 > 0 ? 'on' : 'off'] += `M${f1(xa)} ${f1(y(a1))}L${f1(xm)} ${f1(ym)}L${f1(xa)} ${f1(y(b1))}Z`;
        gap[d2 > 0 ? 'on' : 'off'] += `M${f1(xm)} ${f1(ym)}L${f1(xb)} ${f1(y(a2))}L${f1(xb)} ${f1(y(b2))}Z`;
      } else gap[d1 + d2 >= 0 ? 'on' : 'off'] += `M${f1(xa)} ${f1(y(a1))}L${f1(xb)} ${f1(y(a2))}L${f1(xb)} ${f1(y(b2))}L${f1(xa)} ${f1(y(b1))}Z`;
    }
    const lines = `<path class="g-on" d="${gap.on}"/><path class="g-off" d="${gap.off}"/><path class="l-off" d="${pts('off')}"/><path class="l-on" d="${pts('on')}"/>`;

    /* what changed: an icon where a stretch starts, a line for as long as it lasts */
    const lastIcon = [-1e9, -1e9];                               // where each row's last icon ended: two never overlap
    const mark = (r, name, cls, row, label, thin) => {
      const a = Math.max(r.a, first), xa = x(a), xb = x(r.b + 1), yy = row * lane, room = xa >= lastIcon[row] + 2, from = room ? xa + ic + 3 : Math.max(xa, lastIcon[row] + 3);
      if (room) lastIcon[row] = xa + ic;
      return `<g class="mk ${cls}"><title>${esc(label)}: ${esc(short(a))} to ${esc(ticks[r.b].time)}</title><rect x="${f1(xa)}" y="${yy}" width="${f1(Math.max(ic, xb - xa))}" height="${lane}" fill="transparent"/>`
        + (room ? `<use href="${ICONS}${name}" x="${f1(xa)}" y="${yy + 1}" width="${ic}" height="${ic}"/>` : '')
        + (xb - from > 4 ? `<line class="span${thin ? ' thin' : ''}" x1="${f1(from)}" x2="${f1(xb - 2)}" y1="${yy + 1 + ic / 2}" y2="${yy + 1 + ic / 2}"/>` : '') + '</g>';
    };
    let marks = '';
    for (const r of runs(skyKind)) {
      if (r.b < first) continue;
      const t = ticks[Math.max(r.a, first)], hard = ticks.slice(r.a, r.b + 1).some(q => q.weather === 'rain');
      if (r.k === 'wet') marks += mark(r, hard ? 'rain' : 'drizzle', 'mk-wet', 0, hard ? 'Rain' : 'Drizzle');
      else if (r.k === 'grey') marks += mark(r, 'cloud', '', 0, cap(t.weather), true);
      else marks += mark({ ...r, b: Math.max(r.a, first) }, t.daylight >= 0.4 ? 'sun' : 'moon', '', 0, cap(t.weather));
    }
    const trouble = runs(t => lineKind(t) !== 'good');           // one icon per spell of trouble, a line per status in it
    for (const r of trouble) if (r.k && r.b >= first) {
      marks += mark({ ...r, b: Math.max(r.a, first) }, 'delay', 'mk-' + lineKind(ticks[r.a]), 1, cap(ticks[r.a].line_status));
      for (const s of runs(lineKind)) if (s.k !== 'good' && s.a >= r.a && s.b <= r.b) {
        const from = Math.max(x(s.a), x(r.a) + ic + 3), to = x(s.b + 1) - 2;
        if (to - from > 3) marks += `<g class="mk mk-${s.k}"><title>${esc(cap(ticks[s.a].line_status))}: ${esc(short(s.a))} to ${esc(ticks[s.b].time)}</title><line class="span" x1="${f1(from)}" x2="${f1(to)}" y1="${lane + 1 + ic / 2}" y2="${lane + 1 + ic / 2}"/></g>`;
      }
    }
    for (const r of runs(t => t.event || '')) if (r.k && r.b >= first) marks += mark(r, 'event', 'mk-event', 1, cap(r.k));

    /* left out of the comparison: known in advance, so drawn whether or not the broadcast has reached it */
    const outs = runs((t, i) => (P ? i <= last : true) && (i > last || excluded.has(t.tick))).filter(r => r.k && r.b >= first);
    const hatch = outs.map(r => `<rect x="${f1(x(Math.max(r.a, first)))}" y="${top}" width="${f1(x(r.b + 1) - x(Math.max(r.a, first)))}" height="${ph}" rx="3" fill="url(#hc-hatch)"><title>${esc(data.excluded?.reason || 'Left out of the comparison')}</title></rect>`).join('')
      + (P && last < T - 1 ? `<rect class="pending" x="${f1(x(last + 1))}" y="${top}" width="${f1(W - x(last + 1))}" height="${ph}" rx="3" fill="url(#hc-hatch)"><title>Not played yet: the run is still going</title></rect>` : '');
    const tail = outs.find(r => r.b === T - 1);
    const outTx = W < 720 ? '' : P && last < T - 1 ? `<text class="out-tx" x="${W}" y="${lane - 4}" text-anchor="end">not played yet</text>`
      : tail ? `<text class="out-tx" x="${W}" y="${lane - 4}" text-anchor="end">not counted: failed requests</text>` : '';

    /* days and hours */
    const dayStarts = ticks.map((t, i) => i === first || (i > first && t.day !== ticks[i - 1].day) ? i : -1).filter(i => i >= 0);
    const seps = dayStarts.slice(1).map(i => `<line class="sep" x1="${f1(x(i))}" x2="${f1(x(i))}" y1="0" y2="${H - 2}"/>`).join('');
    const dayW = dayStarts.length > 1 ? x(dayStarts[1]) - x(dayStarts[0]) : W;
    const hours = dayW >= 300 ? ticks.map((t, i) => i > first && /^(09|12|15|18|21):00$/.test(t.time) && (dayW >= 520 || /^(12|18)/.test(t.time))
      ? `<text class="hour" data-x="${f1(x(i))}" x="${f1(x(i))}" y="${H - 5}" text-anchor="middle">${esc(t.time)}</text><line class="sep" x1="${f1(x(i))}" x2="${f1(x(i))}" y1="${bottom}" y2="${bottom + 4}"/>` : '').join('') : '';

    const rect = (id, yy, hh) => `<rect id="${id}" x="0" y="${yy}" width="0" height="${hh}"/>`;
    chart.innerHTML = `<svg class="plot scrub" id="plot" viewBox="0 0 ${W} ${H}" role="slider" tabindex="0" aria-label="Timeline" aria-valuemin="${first}" aria-valuemax="${last}">
<defs>
<linearGradient id="hc-day" gradientUnits="userSpaceOnUse" x1="0" x2="${W}" y1="0" y2="0">${stops('sd')}</linearGradient>
<linearGradient id="hc-night" gradientUnits="userSpaceOnUse" x1="0" x2="${W}" y1="0" y2="0">${stops('sn')}</linearGradient>
<pattern id="hc-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line class="hatch" x1="0" y1="0" x2="0" y2="5"/></pattern>
<clipPath id="hc-exist">${rect('hcExist', -2, H + 4)}</clipPath>
<clipPath id="hc-past">${rect('hcPast', top - 4, ph + 8)}</clipPath>
<clipPath id="hc-buf">${rect('hcBuf', top - 4, ph + 8)}</clipPath>
</defs>
<rect x="0" y="0" width="${W}" height="${H}" fill="transparent"/>
<rect class="band-empty" x="0" y="${top}" width="${W}" height="${ph}" rx="7"/>
<g clip-path="url(#hc-exist)"><rect x="0" y="${top}" width="${W}" height="${ph}" rx="7" fill="url(#hc-night)"/><rect x="0" y="${top}" width="${W}" height="${ph}" rx="7" fill="url(#hc-day)"/>${glyphs}${marks}</g>
${seps}${hours}${hatch}${outTx}
<line class="base" x1="0" x2="${W}" y1="${bottom + 0.5}" y2="${bottom + 0.5}"/>
<g class="buf" clip-path="url(#hc-buf)">${lines}</g><g clip-path="url(#hc-past)">${lines}</g>
<line class="livemk" id="hcLive" x1="0" x2="0" y1="${top}" y2="${bottom}" opacity="0"/>
<g class="head" id="hcHead"><line x1="0" x2="0" y1="${top - 6}" y2="${bottom + 5}"/></g>
</svg>
<div class="days">${dayStarts.map((i, n) => {
      const d = ticks[i], lift = A['day ' + d.day]?.revenue_lift_pct, end = (dayStarts[n + 1] ?? T) - 1;
      return `<button type="button" data-k="${i}" data-end="${end}" style="left:${f1(x(i) + (n ? 3 : -6))}px" title="Jump to ${esc(d.weekday)}">${esc(dayW >= 300 ? d.weekday : d.weekday.slice(0, 3))}${lift != null ? `<small>${signed(lift, Math.abs(lift) + '%')}</small>` : ''}</button>`;
    }).join('')}</div>
<div class="tag" id="tag"><span id="tagT"></span><small id="tagD"></small></div>`;

    const plot = $('plot');
    const seekAt = e => { const r = plot.getBoundingClientRect(); app.seek(first + clamp((e.clientX - r.left) / r.width, 0, 1) * (T - first)); poke(); };
    let drag = false;
    plot.addEventListener('pointerdown', e => { if (e.button) return; drag = true; seekAt(e); try { plot.setPointerCapture(e.pointerId); } catch { /* a pointer that is already gone */ } e.preventDefault(); });
    plot.addEventListener('pointermove', e => { if (drag) seekAt(e); });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) plot.addEventListener(ev, () => { drag = false; });
    plot.addEventListener('keydown', e => {
      const step = { ArrowLeft: -1, ArrowRight: 1, PageDown: -6, PageUp: 6 }[e.key];
      if (step) app.seek(Math.floor(app.p) + step); else if (e.key === 'Home') app.seek(first); else if (e.key === 'End') app.goLive();
      else if (e.key === ' ') app.playing = !app.playing; else return;
      e.preventDefault(); poke();
    });
    chart.querySelector('.days').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { app.seek(+b.dataset.k); poke(); } });
    for (const b of chart.querySelectorAll('.days button')) {     // an hour that would sit under a day's name stays out
      const from = b.offsetLeft - 4, to = b.offsetLeft + b.offsetWidth + 20;
      for (const h of plot.querySelectorAll('.hour')) if (+h.dataset.x > from && +h.dataset.x < to) h.remove();
    }
    geo = { W, H, x, y, plot, exist: $('hcExist'), past: $('hcPast'), buf: $('hcBuf'), live: $('hcLive'), head: $('hcHead'),
      tag: $('tag'), tagT: $('tagT'), tagD: $('tagD'), days: [...chart.querySelectorAll('.days button')], tagW: 0, tagAt: -1, dayAt: -1 };
  }
  function playhead(i, now) {
    if (!geo) return;
    const f2 = v => v.toFixed(2);
    const p = clamp(app.p, first, last + 1), l = clamp(app.live, first, last + 1);
    const whole = app.lap > 0;                                    // after the first lap every hour has been aired
    const xp = geo.x(p), xl = geo.x(l), xe = whole ? geo.x(last + 1) : xl;
    put(geo.exist, 'width', f2(xe));
    put(geo.past, 'width', f2(xp));
    put(geo.buf, 'x', f2(xp)); put(geo.buf, 'width', f2(Math.max(0, xe - xp)));
    put(geo.head, 'transform', `translate(${f2(xp)} 0)`);
    put(geo.live, 'transform', `translate(${f2(xl)} 0)`); put(geo.live, 'opacity', app.following ? '0' : '1');   // the edge shows apart from the playhead only while behind
    if (geo.tagAt !== i) {
      geo.tagAt = i; geo.tagT.textContent = short(i);
      const diff = series.on.cumRev[i] - series.off.cumRev[i]; geo.tagD.textContent = signed(diff, money(Math.abs(diff)));
      geo.tagW = geo.tag.offsetWidth; put(geo.plot, 'aria-valuenow', String(i)); put(geo.plot, 'aria-valuetext', short(i));
      const day = geo.days.findIndex(b => i >= +b.dataset.k && i <= +b.dataset.end);
      if (day !== geo.dayAt) { geo.dayAt = day; geo.days.forEach((b, n) => b.setAttribute('aria-current', n === day)); }
    }
    for (const b of geo.days) put(b, 'data-future', String(!whole && +b.dataset.k > l));
    sty(geo.tag, 'transform', `translateX(${clamp(xp - geo.tagW / 2, 0, Math.max(0, geo.W - geo.tagW)).toFixed(1)}px)`);
  }
  buildChart();
  new ResizeObserver(() => { const w = Math.round(chart.clientWidth), h = Math.round(chart.clientHeight); if (!geo || w !== geo.W || h !== geo.H) { buildChart(); threadKey = ''; } }).observe(chart);
  document.fonts?.ready.then(() => { buildChart(); threadKey = ''; });   // widths were measured in the fallback face

  /* ---------------------------------------------------------------- controls
     A control changes `app` and then draws at once (poke): it never waits for the scene's next frame. Everything else
     is drawn from what `app` says, so a change made elsewhere (the story, the opening) shows here too. */
  const worlds = $('worlds'), knob = $('knob'), liveBtn = $('goLive'), lagTx = $('lag'), speeds = $('speeds'), replay = $('replay');
  const pick = w => { if (w === 'on' || w === 'off') { app.world = w; poke(); } };
  worlds.addEventListener('click', e => { const w = e.target.closest('[data-w]')?.dataset.w; pick(w || (app.world === 'on' ? 'off' : 'on')); });
  $('scores').addEventListener('click', e => pick(e.target.closest('button')?.dataset.w));
  $('speeds').addEventListener('click', e => { const s = e.target.closest('button')?.dataset.s; if (s) { app.msPerTick = +s; poke(); } });
  $('play').addEventListener('click', () => { app.playing = !app.playing; poke(); });
  liveBtn.addEventListener('click', () => { app.goLive(); poke(); });
  replay.addEventListener('click', () => { app.seek(first); app.playing = true; poke(); });

  /* How it works: the story's window. story/story.js defines app.openStory / app.closeStory when it mounts and owns
     everything inside #story (role, labels, close, focus); this page owns #story's box and frost (index.html). */
  $('howBtn').addEventListener('click', () => app.openStory?.());
  $('aboutBtn').addEventListener('click', () => app.openIntro?.());

  const scoreButtons = [...ui.querySelectorAll('#scores .score')], speedButtons = [...$('speeds').children];
  let shown = { world: null, playing: null, speed: null, following: null, lag: null, next: null }, knobAt = null;
  const nextEl = $('next'), nextTx = $('nextTx'), nextIn = $('nextIn'), nextIc = $('nextIc');
  function controls(now, k) {
    /* While live: the time until the next decision reaches the screens. When the broadcast has aired every step this
       page holds, the next one is still being made, and the pill says so. */
    const waiting = app.following && app.waiting;
    const left = app.following && !waiting ? Math.max(0, Math.ceil((1 - (app.live - Math.floor(app.live))) * app.stepMs / 1000)) : -1;
    const nextKey = !app.following ? 'off' : `${app.world}${waiting ? 'wait' : left}`;
    if (nextKey !== shown.next) {
      shown.next = nextKey; nextEl.hidden = !app.following; nextEl.classList.toggle('thinking', !!waiting);
      nextIc.setAttribute('href', ICONS + (waiting ? 'spin' : 'next'));
      nextTx.textContent = waiting ? (app.world === 'on' ? 'Next decision on its way' : 'Waiting for the next step') : app.world === 'on' ? 'Next decision' : 'Next step';
      nextIn.textContent = left >= 0 ? `${two(Math.floor(left / 60))}:${two(left % 60)}` : '';
      $('nextSm').textContent = !app.following ? '' : waiting ? 'thinking' : `next ${nextIn.textContent}`;   // a phone has no room for the pill
    }
    if (app.world !== shown.world) {
      shown.world = app.world; live.dataset.world = app.world;
      worlds.setAttribute('aria-checked', app.world === 'on');
      for (const b of scoreButtons) b.setAttribute('aria-pressed', b.dataset.w === app.world);
    }
    const want = app.world === 'on' ? 1 : 0;                       // the knob slides; the track's colour turns at once
    knobAt = knobAt === null || Math.abs(want - knobAt) < 0.004 ? want : knobAt + (want - knobAt) * k;
    sty(knob, 'transform', `translateX(${(knobAt * 16).toFixed(2)}px)`);
    if (app.playing !== shown.playing) {
      shown.playing = app.playing; $('playIc').setAttribute('href', ICONS + (app.playing ? 'pause' : 'play')); $('play').setAttribute('aria-label', app.playing ? 'Pause' : 'Play');
    }
    if (app.msPerTick !== shown.speed) {
      shown.speed = app.msPerTick;
      const near = speedButtons.reduce((a, b) => Math.abs(Math.log(+b.dataset.s / app.msPerTick)) < Math.abs(Math.log(+a.dataset.s / app.msPerTick)) ? b : a);
      for (const b of speedButtons) b.setAttribute('aria-checked', b === near);
    }
    if (app.following !== shown.following) {                       // live: no speed to choose; behind: the replay's speeds
      shown.following = app.following; liveBtn.setAttribute('aria-pressed', !!app.following);
      liveBtn.title = app.following ? `Live: one step every ${span(Math.round(app.stepMs / 60000))}, on the server's clock` : 'Back to live';
      speeds.hidden = !!app.following; replay.hidden = !app.following;
    }
    const lag = app.following ? 0 : Math.round(app.behind() * tickMin);
    if (lag !== shown.lag) { shown.lag = lag; lagTx.textContent = lag >= 1 ? '−' + span(lag) : ''; }
    return knobAt !== want;
  }

  /* ---------------------------------------------------------------- day and night, and the fade-in
     The ink turns with the scene: dark on the pale clay of day, white on the blue of night. It turns over about a
     second as the light crosses the middle. While the opening runs (<html data-intro="run">) the
     interface stays out of the way and comes in when the camera has settled. */
  let night = null, nightDrawn = -1, tIn = null, opacity = -1;
  ui.style.opacity = 0; ui.dataset.ready = '';
  function light(i, f, k) {
    const a = ticks[i].daylight, b = ticks[Math.min(T - 1, i + 1)].daylight, want = a + (b - a) * f < 0.4 ? 1 : 0;
    night = night === null ? want : Math.abs(want - night) < 0.004 ? want : night + (want - night) * k;
    if (Math.abs(night - nightDrawn) > 0.002 || (night === want && nightDrawn !== want)) {
      nightDrawn = night; const v = (night * 100).toFixed(1) + '%';
      live.style.setProperty('--np', v); story.style.setProperty('--hc-np', v);   // the story's backdrop follows too
    }
    return night !== want;
  }
  function fadeIn(now) {
    if (document.documentElement.dataset.intro === 'run') { tIn = null; if (opacity !== 0) { opacity = 0; ui.style.opacity = 0; ui.style.visibility = 'hidden'; } return true; }
    if (tIn === null) tIn = now;
    const o = easeOut((now - tIn) / 700);
    if (o !== opacity) { opacity = o; ui.style.opacity = o < 1 ? o.toFixed(3) : ''; ui.style.visibility = o > 0 ? '' : 'hidden'; }
    return o < 1;
  }

  /* The card between two days. The station closes at midnight and opens at six, so the scene would cut from one day
     to the next (and from the last day back to the first). The card comes up over the last moment of a day, the scene
     changes behind it, and it lifts on the new morning. Only while playing: a seek shows its moment at once. */
  const card = $('daycard'), dayName = $('dayName'), daySub = $('daySub'), nDays = new Set(ticks.map(t => t.day)).size;
  let cardAt = 0, cardHold = -1e9, cardTick = -1, cardDrawn = -1;
  function dayCard(i, f, now, dt) {
    const pace = app.following ? app.stepMs : app.msPerTick, next = i >= last ? first : i + 1;
    const stepped = app.playing && cardTick >= 0 && (i === cardTick + 1 || (cardTick === last && i === first));
    if (stepped && ticks[i].day !== ticks[cardTick].day) cardHold = now;           // the new day has begun behind the card
    cardTick = i;
    const closing = app.playing && (app.complete || i < last) && ticks[next].day !== ticks[i].day && (1 - f) * pace <= 650;
    const want = closing || now - cardHold < 650 ? 1 : 0;
    if (closing) { const t = ticks[next]; dayName.textContent = t.weekday; daySub.textContent = `Day ${t.day} of ${nDays} · the station opens at ${t.time}`; }
    cardAt = Math.abs(want - cardAt) < 0.004 ? want : cardAt + (want - cardAt) * (1 - Math.exp(-dt / (want ? 150 : 320)));
    if (cardAt !== cardDrawn) { cardDrawn = cardAt; card.style.opacity = cardAt.toFixed(3); card.style.visibility = cardAt > 0 ? 'visible' : 'hidden'; }
    return cardAt !== want;
  }

  /* Where the city goes. live3d.js fits the camera's whole frame, which has room to spare around the model, into
     what these leave free. The corners are open ground, so only the rail and the thread's column are kept clear;
     a negative side lets the frame's spare room run off the screen, which gives the city a little more than the
     width that is left (on a phone, a little more than the screen's).
     Constants per layout: live3d.js reads this before fonts load. */
  function cover() {
    const w = innerWidth, h = innerHeight;
    if (w <= 760) return { top: 104, bottom: h <= 700 ? 388 : 410, left: -36, right: -36 };
    return { top: h <= 800 ? 20 : 24, bottom: h <= 800 ? 138 : 150, left: -24, right: w <= 1100 ? 330 : 274 };
  }

  /* ---------------------------------------------------------------- the interface's own frame loop */
  let seen = null, lastRun = -1e9, busy = true;
  function run(now) {
    const p = clamp(app.p, first, last + 0.999), i = clamp(Math.floor(p), 0, T - 1), f = p - i;
    const dt = seen === null ? 0 : clamp(now - seen, 0, 250), snap = seen === null; seen = now; lastRun = now;
    const k = 1 - Math.exp(-dt / 95);                         // the rolls' share of the way per frame: settled in about 0.4 s
    busy = fadeIn(now);
    busy = controls(now, 1 - Math.exp(-dt / 55)) || busy;
    busy = light(i, f, 1 - Math.exp(-dt / 360)) || busy;
    moment(i, f, snap); scores(i, snap); thread(i, now);
    busy = stepSlide(now) || busy;
    for (const r of Object.values(rolls)) busy = r.step(snap ? 1 : k) || busy;
    busy = sky.step(now, 1 - Math.exp(-dt / 160), snap) || busy;
    playhead(i, now);
    busy = dayCard(i, f, now, dt) || busy;
  }
  function poke() { if (!app.storyOpen) run(app.now()); }
  function loop() {
    requestAnimationFrame(loop);
    if (app.storyOpen || document.hidden) return;
    const now = app.now();
    if (!app.playing && !busy && Math.abs(now - lastRun) < 32) return;   // while still, 30 frames a second carry the sky
    run(now);
  }
  requestAnimationFrame(loop);

  return {
    update() {},                                                 // the scene's frame: the interface draws in its own loop
    inset: cover,
  };
}
