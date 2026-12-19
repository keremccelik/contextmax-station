/* Halden Cross: "How it works", one long page in a window over the live scene.
   live3d.js calls mountStory(el, app) once. el is <section id="story">: index.html keeps it fixed over the viewport,
   hidden, on a frosted backdrop. This file fills it with one scroller that holds one centred sheet, plus a small welcome
   card that takes the sheet's place for a first-time visitor, and gives app:
     app.openStory(i?)   show the window, at section i if given (0 is the opening block); remember who opened it
     app.closeStory()    hide it and give focus back
     app.storyOpen       true while the window is open, as the sheet or as the card; the scene stops drawing behind it
     app.openIntro()     show the welcome card in the same window and on the same frosted backdrop: a small card instead
                         of the sheet. It never opens over the sheet. The page opens it once per browser, after its own
                         opening move has ended; this call opens it any time. Buttons: Watch it live (close) and
                         How it works (close, then the sheet). Esc and a click on the frost close it too.
     app.introOpen       true while it is the card, not the sheet, that the window shows; <html data-welcome="open"> marks it
   <html data-story="open"> is set while the window is open, whichever it shows. <html data-intro> belongs to the page's
   opening move and is only read here.
   These exist as soon as mountStory is called; the sections and the card's text arrive when ./story-data.json has loaded.

   Where the figures come from. Nothing here is a result typed by hand:
     ./story-data.json      written by ./build-data.py from the repo's own files: the world, the Snap check, the probe,
                            the gate, the first run (its analysis, Savant's words, the one refusal) and the airtime-rules
                            run (Snap's gate scores so far, and its result once it is analysed)
     app.data               the run the scene is playing: its ticks and notes
   The numbers that do appear in this file are layout and display thresholds. */

import { X_URL, REPO_URL, linkable } from '../links.js';
import { welcomeCard } from './welcome.js';
const CONTEST_URL = 'https://subq.ai/contextmax';
const INTRO_KEY = 'halden-cross.intro-seen';                    // the one localStorage key: the welcome card was dismissed
const INTRO_DELAY_MS = 1500;                                    // the card never comes sooner than this after the page mounts ...
const OPENING_BEAT_MS = 900;                                    // ... and waits this long after the page's opening move (<html data-intro="run">) ends
const seen = {
  get: () => { try { return localStorage.getItem(INTRO_KEY) === '1'; } catch { return false; } },
  set: () => { try { localStorage.setItem(INTRO_KEY, '1'); } catch { /* storage is off: the card may come back next time */ } },
};

const esc = s => String(s).replace(/&(?!(?:amp|lt|gt|quot);)|[<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/* Every string read from the data files, keys included, is escaped once on the way in (build), so no text of a run, a model's
   words least of all, can become markup. esc() leaves an entity it meets alone, so escaping a second time changes nothing. */
const inert = o => typeof o === 'string' ? esc(o) : Array.isArray(o) ? o.map(inert)
  : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [esc(k), inert(v)])) : o;
const num = (v, dp = 0) => Number(v).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const money = (v, dp = 0) => (v < 0 ? '−' : '') + '£' + num(Math.abs(v), dp);
const signed = (v, dp = 0, unit = '%') => (v < 0 ? '−' : '+') + num(Math.abs(v), dp) + unit;
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const word = n => WORDS[n] ?? num(n);
const Word = n => word(n).replace(/^./, c => c.toUpperCase());
const plural = (n, one, many = one + 's') => n === 1 ? one : many;
const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
const P_FLOOR = 0.001;                                          // smaller p-values are shown as "p < 0.001"
const pval = p => p < P_FLOOR ? `p&nbsp;&lt;&nbsp;${P_FLOOR}` : `p&nbsp;=&nbsp;${num(p, 3)}`;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* The small marks: a green ring whose arc is Snap's score from 0 to 1, a green disc with a white check for what is
   true, an ink disc with a white cross for what is not. */
const ring = (p, cls = '') => `<svg class="st-ring ${cls}" viewBox="0 0 36 36" aria-hidden="true"><circle class="t" cx="18" cy="18" r="15.9155"/><circle class="v" cx="18" cy="18" r="15.9155" pathLength="100" stroke-dasharray="${Math.max(0, Math.min(1, p)) * 100} 100"/></svg>`;
const cross = (cls = '') => `<svg class="st-cross ${cls}" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15.9155"/><path d="M12.5 12.5l11 11M23.5 12.5l-11 11"/></svg>`;
const tick = (cls = '') => `<svg class="st-tick ${cls}" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15.9155"/><path d="M11 18.8l4.9 4.9L25.6 12.9"/></svg>`;
const ICON = {
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  scene: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg>',
};

export function mountStory(el, app) {
  const win = frame(el, app);                                   // app.openStory / closeStory exist from here on
  build(app, win).catch(e => { console.error('story: build failed', e); win.fail('The explainer could not be built. The scene itself is unaffected.'); });
}

/* ================================================================ the window */
function frame(el, app) {
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
  if (!el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby')) el.setAttribute('aria-label', 'How it works');
  el.innerHTML = `
    <div class="st-intro" hidden></div>
    <div class="st-scroll" tabindex="-1" hidden>
      <div class="st-sheet">
        <header class="st-bar">
          <p class="st-brand"><b>How it works</b><span class="st-where"></span></p>
          <button type="button" class="st-x" aria-label="Close">${ICON.close}</button>
          <i class="st-progress" aria-hidden="true"><b></b></i>
        </header>
        <div class="st-flow"><p class="st-loading">Loading…</p></div>
      </div>
    </div>`;
  const $ = s => el.querySelector(s);
  const scroller = $('.st-scroll'), flow = $('.st-flow'), barEl = $('.st-bar'), where = $('.st-where'), fill = $('.st-progress b'), intro = $('.st-intro');
  const root = document.documentElement;
  let secs = [], shorts = [], want = null, opener = null, ready = false, saved = 0, queued = 0, downOnBackdrop = false;
  let view = null;                                              // what the window shows: null (closed), 'sheet' or 'intro'
  let introReady = false, wantIntro = false, delayed = false, renderIntro = null;

  /* The replay runs like a broadcast: a moment after its live edge has not happened yet and cannot be shown. */
  function reachable() {
    for (const b of flow.querySelectorAll('.st-jump')) {
      const ok = app.exists ? app.exists(+b.dataset.tick) : true;
      b.disabled = !ok; b.title = ok ? 'Close this and show the moment in the scene' : 'The replay has not reached this moment yet';
    }
  }
  /* Reading progress and the section being read, on the next frame after any scroll. */
  function sync() {
    queued = 0; if (view !== 'sheet') return;
    const max = scroller.scrollHeight - scroller.clientHeight;
    fill.style.transform = `scaleX(${max > 0 ? Math.min(1, scroller.scrollTop / max) : 0})`;
    const line = scroller.getBoundingClientRect().top + barEl.offsetHeight + 56;
    let k = 0; secs.forEach((s, i) => { if (s.getBoundingClientRect().top <= line) k = i; });
    if (max > 0 && scroller.scrollTop >= max - 4) k = secs.length - 1;   // at the very end the last section is the one being read
    where.textContent = k ? shorts[k] : '';
  }
  const schedule = () => { if (!queued) queued = requestAnimationFrame(sync); };
  scroller.addEventListener('scroll', schedule, { passive: true });

  function goTo(i, smooth) {
    const s = secs[Math.max(0, Math.min(secs.length - 1, i | 0))]; if (!s) return;
    const behavior = smooth && !reduced() ? 'smooth' : 'auto';
    if (s === secs[0]) scroller.scrollTo({ top: 0, behavior }); else s.scrollIntoView({ behavior, block: 'start' });
  }
  function place(at) {                                          // where the window starts when it opens
    if (at !== null) goTo(at, false);
    else { const max = scroller.scrollHeight - scroller.clientHeight; scroller.scrollTop = saved > max - 120 ? 0 : saved; }   // a finished read starts over
    reachable(); sync();
  }

  function enter(next) {                                       // show the window, as the sheet or as the welcome card
    if (view === null) {
      const a = document.activeElement;
      opener = a && a !== document.body && !el.contains(a) ? a : null;
    }
    view = next; el.hidden = false; el.dataset.view = next;
    intro.hidden = next !== 'intro'; scroller.hidden = next !== 'sheet';
    el.setAttribute('aria-label', next === 'intro' ? 'Welcome to Halden Cross' : 'How it works');
    app.storyOpen = true; app.introOpen = next === 'intro';     // the scene stops drawing behind either view: a live canvas under the frost would also push the page to a lower drawing resolution
    root.dataset.story = 'open'; if (next === 'intro') root.dataset.welcome = 'open'; else delete root.dataset.welcome;
  }
  function open(i) {                                            // the sheet; it replaces the welcome card if that is showing
    const was = view;
    enter('sheet'); seen.set();                                 // someone who opens the explainer has no need of the card
    const at = Number.isInteger(i) ? i : null;
    if (ready) place(at); else want = at;
    if (was !== 'sheet') scroller.focus({ preventScroll: true });
  }
  function openIntro() {                                        // the welcome card; never on top of the sheet or of itself
    if (view !== null) return;
    if (!introReady) { wantIntro = true; return; }
    try { intro.innerHTML = renderIntro(); } catch (e) { console.error('story: the welcome card could not be built', e); return; }   // read afresh: the pace may have changed
    enter('intro');
    intro.querySelector('.st-go')?.focus({ preventScroll: true });
  }
  function close() {
    if (view === null) return;
    if (view === 'sheet') saved = scroller.scrollTop;           // a hidden box forgets its scroll position
    else seen.set();                                            // every way out of the card counts as dismissing it
    view = null; el.hidden = true; delete el.dataset.view;
    app.storyOpen = false; app.introOpen = false; delete root.dataset.story; delete root.dataset.welcome;
    const back = opener?.isConnected ? opener : document.getElementById('howBtn');
    back?.focus?.({ preventScroll: true }); opener = null;
  }
  /* The card opens by itself once per browser, if nothing else is open: INTRO_DELAY_MS after mount, and not while the
     page's opening move is running (it pulls the camera back for about five seconds; a card over it would hide the
     best part). When that move ends, or a touch of the scene ends it, the card follows after a short beat. */
  const opening = () => root.dataset.intro === 'run';
  const auto = () => { if (delayed && introReady && view === null && !opening() && !seen.get()) openIntro(); };
  setTimeout(() => { delayed = true; auto(); }, INTRO_DELAY_MS);
  new MutationObserver(() => { if (!opening()) setTimeout(auto, OPENING_BEAT_MS); }).observe(root, { attributes: true, attributeFilter: ['data-intro'] });
  // panel.js may have shown the bare section already (its stand-in before this file loaded): carry on in the window.
  const early = !el.hidden; delete el.dataset.fallback; el.removeAttribute('tabindex');
  app.openStory = open; app.closeStory = close; app.openIntro = openIntro; app.storyOpen = false; app.introOpen = false; el.hidden = true;
  if (early) open();

  /* ------------------------------------------------------------ input */
  $('.st-x').addEventListener('click', close);
  const backdrop = t => t === el || t === scroller || t === intro;   // the frost around the sheet or the card
  el.addEventListener('pointerdown', e => { downOnBackdrop = backdrop(e.target); });
  el.addEventListener('click', e => {
    if (backdrop(e.target)) { if (downOnBackdrop) close(); return; }
    const act = e.target.closest('[data-act]'); if (act) { if (act.dataset.act === 'how') open(); else close(); return; }   // the card's two buttons
    const g = e.target.closest('[data-go]'); if (g) { e.preventDefault(); return goTo(+g.dataset.go, true); }
    const j = e.target.closest('.st-jump'); if (j && !j.disabled) { app.seek(+j.dataset.tick); close(); }   // show that moment in the scene
  });
  for (const ev of ['wheel', 'touchstart', 'touchmove', 'pointerdown']) el.addEventListener(ev, e => e.stopPropagation(), { passive: true });   // nothing reaches the scene behind
  document.addEventListener('keydown', e => {
    if (el.hidden || e.defaultPrevented) return;
    if (e.key === 'Escape') { e.preventDefault(); return close(); }
    if (e.key === 'Tab') trap(e);
  });
  function trap(e) {                                            // Tab and Shift+Tab stay inside the window
    const box = view === 'intro' ? intro : scroller;
    const f = [...box.querySelectorAll('button, a[href], [tabindex]:not([tabindex="-1"])')].filter(n => !n.disabled && n.getClientRects().length);
    if (!f.length) return;
    const a = f[0], z = f[f.length - 1], at = document.activeElement;
    if (e.shiftKey && (at === a || at === box || !box.contains(at))) { e.preventDefault(); z.focus(); }
    else if (!e.shiftKey && (at === z || !box.contains(at))) { e.preventDefault(); a.focus(); }
  }

  return {
    set(list, html) {
      flow.innerHTML = html; ready = true; el.dataset.ready = '1';
      secs = [...flow.querySelectorAll('[data-sec]')]; shorts = list.map(s => s.short);
      if (view === 'sheet') place(want); want = null;
    },
    setIntro(render) {
      renderIntro = render; introReady = true;
      if (wantIntro) { wantIntro = false; openIntro(); } else auto();
    },
    fail(msg) { flow.innerHTML = `<p class="st-loading">${esc(msg)}</p>`; },
  };
}

/* ================================================================ the welcome card */
/* Four short lines for someone arriving cold. What can change is read, not typed: how long a step stays on air comes from
   the broadcast clock (app.stepMs, read each time the card opens), the first run's gap from its analysis, and whether
   coffee carried it from the run's own per-business revenue. If the figures are missing, the line that needs them is
   left out; without a pace it says "every few minutes". */
function introHtml(app, facts) {
  const gap = pct => pct > 0 ? `${num(pct, 1)}% ahead of rotation` : pct < 0 ? `${num(-pct, 1)}% behind rotation` : 'level with rotation';
  const every = (() => {                                        // how often a decision reaches the screens, in real time, from app.stepMs
    const ms = app.stepMs;
    if (!(ms >= 1000)) return 'Every few minutes';
    const n = ms / 60000 >= 1 ? ms / 60000 : ms / 1000, unit = ms / 60000 >= 1 ? 'minute' : 'second';
    return n === 1 ? `Every ${unit}` : `Every ${num(n, Number.isInteger(n) ? 0 : 1)} ${unit}s`;
  })();
  const result = facts && Number.isFinite(facts.first)
    ? `<b>Our first run.</b> The routed world finished ${gap(facts.first)} in revenue${facts.coffee ? ', mostly by showing coffee' : ''}. ${Number.isFinite(facts.air)
      ? `The run on air adds fair-airtime rules and finished ${gap(facts.air)}.`
      : 'The run on air adds fair-airtime rules, and its result is still open.'}`
    : '';
  return welcomeCard({ every, result });
}

/* ================================================================ the sections */
async function build(app, win) {
  const D = inert(app.data);
  const F = inert(await fetch(new URL('./story-data.json', import.meta.url)).then(r => r.ok ? r.json() : null).catch(() => null));
  if (!F?.first?.analysis) { win.setIntro(() => introHtml(app, null)); return win.fail('The explainer needs story-data.json, written by build-data.py. It is missing.'); }

  /* ------------------------------------------------------------ what we read */
  const W = F.world, R = F.rules, G = F.gate, first = F.first, A = first.analysis, all = A.all, S = A.savant;
  const T = D.ticks ?? [], stepMin = W.step_min, weekdays = W.days.map(d => d.weekday);
  const playing = D.run ?? D.analysis?.run;                     // the run the scene is replaying
  const biz = id => D.biz?.[id]?.name ?? id;
  const dayRows = Object.keys(A).filter(k => /^day \d+$/.test(k)).map(k => ({ n: +k.slice(4), ...A[k], weekday: W.days[+k.slice(4) - 1]?.weekday ?? k }));
  const ex = first.excluded?.ticks ?? [], exDays = new Set(ex.map(k => T[k]?.day));
  const unplayed = new Set([...ex, ...(D.excluded?.ticks ?? [])]);   // steps the scene leaves out: they cannot be shown
  const exEvent = ex.map(k => T[k]?.event).find(Boolean);
  const at = k => T[k] ? `${T[k].weekday} ${T[k].time}` : `step ${k}`;
  const names = { on: 'Savant', off: 'Rotation' };              // how this page calls the two worlds
  /* The airtime run's result: the file's, or, once the scene plays that run to its end, the scene's own analysis.
     A run still going has only a partial analysis, and that is never a result. */
  const whole = !(D.partial && !D.partial.final);
  const airRes = R.result?.pending && whole && D.analysis?.run === R.run && D.analysis.all
    ? { pending: false, all: D.analysis.all, by_business: D.analysis.by_business, events: {}, notes: [] }
    : (R.result ?? { pending: true });

  /* A moment of a run. If the scene is playing that run, it is a button that closes the window on that moment. */
  const moment = (k, run, when = `${(T[k]?.weekday ?? '').slice(0, 3)} ${T[k]?.time ?? ''}`.trim()) => run === playing && !unplayed.has(k)
    ? `<button type="button" class="st-jump" data-tick="${k}" title="Close this and show the moment in the scene">Step ${k} · ${esc(when)} ${ICON.scene}</button>`
    : `<span class="st-step">Step ${k} · ${esc(when)}</span>`;
  const said = (q, run = first.run) => q ? `<figure class="st-said"><blockquote>“${esc(q.text)}”</blockquote><figcaption>${q.tag ? `<b>${esc(q.tag)}</b>` : '<span></span>'}${moment(q.k, run, `${q.weekday.slice(0, 3)} ${q.time}`)}</figcaption></figure>` : '';

  /* Business totals, as a diverging bar per business: more sales with Savant to the right, fewer to the left. */
  const bizRows = by => Object.entries(by ?? {}).map(([id, v]) => ({ id, name: biz(id), off: v.off, on: v.on, dS: v.on.sales - v.off.sales, dR: v.on.revenue - v.off.revenue })).sort((a, b) => b.dS - a.dS);
  const bars = (rows, mark, visits) => {
    const posMax = Math.max(0, ...rows.map(b => b.dS)), negMax = Math.max(0, ...rows.map(b => -b.dS)), full = posMax + negMax || 1, zero = negMax / full;
    const none = Object.keys(D.biz ?? {}).filter(id => !rows.some(r => r.id === id)).map(biz);
    return `<div class="st-chart" role="group" aria-label="Change in sales per business, Savant against Rotation">
      <h4>Sales per business: Savant against Rotation</h4>
      <ol class="st-bars">${rows.map(b => `<li class="${b.dS < 0 ? 'neg' : 'pos'}${b.id === mark ? ' top' : ''}"><span class="n">${esc(b.name)}</span><span class="track" style="--zero:${(zero * 100).toFixed(2)}%"><i style="--w:${(Math.abs(b.dS) / full * 100).toFixed(2)}%"></i></span><span class="v"><b>${signed(b.dS, 0, '')}</b> ${num(b.off.sales)} → ${num(b.on.sales)}</span></li>`).join('')}</ol>
      <p class="st-legend"><i class="pos"></i> sold more with Savant <i class="neg"></i> sold less · the same ${num(visits)} visits in both worlds${none.length ? ` · ${esc(list(none))} made no counted sale in either world` : ''}</p>
    </div>`;
  };

  /* What the interface calls the two worlds, read from its switch so the text can point at it. */
  const label = w => document.querySelector(`#live [data-w="${w}"]`)?.textContent.replace(/\s+/g, ' ').trim();
  const sw = label('on') && label('off') ? { on: label('on'), off: label('off') } : null;
  const swNote = sw && (sw.on !== names.on || sw.off !== names.off) ? ` The switch in the scene calls them “${esc(sw.on)}” and “${esc(sw.off)}”.` : '';

  /* Section layout: which side the picture sits on, how wide it is and how far it is nudged. Varied on purpose. */
  const LAYOUT = {
    worlds: { side: 'r', w: 46, y: -4 }, diary: { side: 'l', w: 38, y: 20 }, people: { side: 'r', w: 34, y: 6 },
    gate: { side: 'l', w: 44, y: -8 }, learned: { side: 'r', w: 40, y: 24 }, coffee: { side: 'l', w: 46, y: 0 },
    numbers: { side: 'r', w: 33, y: 14 }, rules: { side: 'l', w: 40, y: -6 }, result: { side: 'r', w: 44, y: 8 },
  };
  const img = name => new URL(`./img/${name}.webp`, import.meta.url);
  const fig = (name, alt, cap) => `<figure class="st-fig"><img src="${img(name)}" alt="${esc(alt)}" width="960" height="960" loading="lazy" decoding="async"><figcaption>${cap}</figcaption></figure>`;
  const pull = (text, by) => `<aside class="st-pull"><p>${text}</p>${by ? `<span>${by}</span>` : ''}</aside>`;
  const secs = [];
  const scene = ({ id, short, title, fig, intro, wide = '', after = '' }) => {
    const L = LAYOUT[id], n = secs.length + 1;
    secs.push({ id, short, html: `
    <section class="st-sec st-${L.side}" data-sec="${id}" id="st-${id}" aria-labelledby="st-${id}-h" style="--w:${L.w}%;--y:${L.y}px">
      ${fig}
      <div class="st-txt">
        <p class="st-num"><b>${String(n).padStart(2, '0')}</b>${esc(short)}</p>
        <h3 id="st-${id}-h">${title}</h3>
        ${intro}
      </div>
      ${wide ? `<div class="st-wide">${wide}</div>` : ''}${after}
    </section>` });
  };
  const attempt = (id, make) => { try { make(); } catch (e) { console.error('story: section failed:', id, e); } };   // one bad section must not blank the window

  /* ---- 1: the station and the two worlds */
  attempt('worlds', () => scene({ id: 'worlds', short: 'The station', title: 'One station, played twice',
    fig: fig('worlds', 'Two identical street advertising screens side by side, each with the same red die in front of it. The left screen shows a croissant; the right one shows a blue coffee cup.', 'Same station, same days. Only the screens differ.'),
    intro: `
      <p>Halden Cross has ${word(W.businesses)} small businesses and ${word(W.ad_screens)} ad screens. We filled it with ${num(W.people)} invented people who make ${num(W.visits)} visits over ${word(weekdays.length)} days: ${list(weekdays)}.</p>
      <p>Then we played those days <b>twice</b>. Same people, same weather, same dice. We call this <b>paired worlds</b>: two copies of one run that differ in one thing only.</p>
      <p>In ${names.off}, the screens take turns, so every open business gets its share. In ${names.on}, a model decides what each screen shows. Any gap between the two comes from the screens.${swNote}</p>`,
    wide: `
      <p class="st-note"><b>A check on the set-up.</b> With no model deciding anything, the two worlds end level: ${num(F.dry_run.buyers_off)} buyers against ${num(F.dry_run.buyers_on)}. The pairing adds no gap of its own.</p>
      <div class="st-daysrow">
        <img src="${img('days')}" alt="A strip of paper laid out like a timeline, with yellow sunglasses, a blue umbrella and a red and white scarf standing on it one after another." width="960" height="960" loading="lazy" decoding="async">
        <ul class="st-days">${W.days.map(d => `<li><b>${esc(d.weekday)}</b><span>${esc(d.story)}</span></li>`).join('')}</ul>
      </div>` }));

  /* ---- 2: Savant and the diary */
  attempt('diary', () => {
    const P = F.probe, probeOk = P.all_json_ok && P.needles_found_min === P.needles_planted;
    const scale = (label, v) => `<div><p><span>${label}</span><b>${num(v)} tokens</b></p><i><u style="--w:${(v / P.max_prompt_tokens * 100).toFixed(2)}%"></u></i></div>`;
    scene({ id: 'diary', short: 'The diary', title: 'The whole diary, every time',
      fig: fig('diary', 'A small blue receipt printer feeds one absurdly long strip of white paper that piles up in a huge heap on the floor.', 'Nothing is summarised. Nothing is thrown away.'),
      intro: `
        <p>For the decisions we use SubQ Savant, because it takes a very long text in a single request (<b>long context</b>). That is the point of this demo: we never boil the station’s history down.</p>
        <p>Every ${word(stepMin)} minutes of station time we send it the whole <b>diary</b>: what was on each screen, how many people passed, what sold. The answer sets the screens and adds a short note for the next step. The diary holds totals only, never a person.</p>
        <p>The diary only grows. By the last step one request holds all ${word(weekdays.length)} days.</p>`,
      wide: `
        <div class="st-stats">
          <div><strong>${num(S.calls)}</strong><span>decisions in the first run, ${S.errors === 0 ? 'none failed' : `${num(S.errors)} failed`}</span></div>
          <div><strong>${num(S.last_prompt_tokens)}</strong><span>tokens read in one request at the last step</span></div>
          <div><strong>${num(S.seconds_p50, 1)}&nbsp;s</strong><span>typical time to read it all and answer</span></div>
        </div>
        ${probeOk ? `<div class="st-scale" role="group" aria-label="The diary in the run against the largest diary we tested">
          ${scale('The diary at the last step of the run', S.last_prompt_tokens)}
          ${scale('The largest diary we tested', P.max_prompt_tokens)}
        </div>
        <p>Before the run we built far bigger diaries, up to ${num(P.max_prompt_tokens / 1e6, 2)} million tokens, and hid ${word(P.needles_planted)} facts inside. Across ${word(P.runs)} tests all ${word(P.needles_planted)} were found every time, and every answer was valid JSON.</p>` : ''}
        ${S.cached_share ? `<p>Because the diary only grows, each request begins with the last one. Providers can reuse that start from a cache: ${num(S.cached_share * 100)}% of all tokens in the run came that way.</p>` : ''}` });
  });

  /* ---- 3: how the people are simulated */
  attempt('people', () => {
    const eg = F.snap_check.example, pct = v => num(v * 100) + '%';
    const odds = (title, o, hot) => `<div class="st-odds"><h4>${title}</h4>${Object.entries(o).map(([k, v]) => `<div class="${k === hot ? 'hot' : ''}">${ring(v, k === hot ? 'go' : 'dim')}<b>${pct(v)}</b><span>${esc(k)}</span></div>`).join('')}</div>`;
    scene({ id: 'people', short: 'The people', title: 'How the people are simulated',
      fig: fig('people', 'Two identical red dice side by side, both showing the same faces, next to a small takeaway coffee cup.', 'A model returns the odds. Dice pick, the same dice in both worlds.'),
      intro: `
        <p>Every visitor is simulated with SubQ Snap: we send a short question and get back odds for each answer.</p>
        <p>A visit is a few small questions in turn: what next (catch the train, leave, linger or stop at a shop), where, and what to buy. Each gets odds, and a roll of the dice picks. The rolls are fixed in advance, so both worlds roll the same numbers.</p>`,
      wide: `
        <div class="st-oddsrow">${odds('One visit, no ad noticed', eg.base, 'stop')}${odds('The same visit, one ad noticed', eg.ad, 'stop')}</div>
        <p class="st-ringnote">${ring(F.snap_check.mean_top_p, 'go inline')}<span>The ring is the odds for that answer: the fuller, the likelier. These two come from our check before the run.</span></p>
        <p>Small questions matter. Asked about every option at once, the answers came out almost flat. Asked in stages, the first choice takes ${pct(F.snap_check.mean_top_p)} of the odds on average.</p>
        <p class="st-note"><b>Why we quote gaps, not rates.</b> One more ad noticed lifts the chance of stopping by about ${num(F.snap_check.ad_effect_on_stop * 100)} points. Real ads are far weaker. So we never say how many people buy, only how the two worlds differ.</p>` });
  });

  /* ---- 4: Snap as the gate */
  attempt('gate', () => {
    const askOf = { names_product: 'Does it name the product?', clean: 'Is the language clean?', honest: 'Is every claim honest?' };
    const tagOf = { names_product: 'names the product', clean: 'clean language', honest: 'honest claims' };
    const fromReplay = Object.entries(D.notes ?? {}).flatMap(([k, n]) => (n.gate ?? []).map(g => ({ k: +k, screen: g[0], business: g[1], headline: g[2], scores: g[3], passed: g[4], run: playing })));
    const realGates = (fromReplay.length ? fromReplay : (R.gate ?? []).map(g => ({ ...g, run: R.run }))).filter(g => g.scores);
    const gateRun = realGates[0]?.run, refusedN = realGates.filter(g => !g.passed).length;
    const pickGates = [...realGates.filter(g => !g.passed).slice(-2), ...realGates.filter(g => g.passed).slice(-(4 - Math.min(2, refusedN)))].sort((a, b) => a.k - b.k);
    const gateCard = g => `<div class="st-gatecard${g.passed ? '' : ' no'}">
      <p class="st-gatehead"><b>${esc(biz(g.business))}</b>${moment(g.k, g.run)}<span class="st-chip ${g.passed ? 'ok' : 'no'}">${g.passed ? 'Passed' : 'Refused'}</span></p>
      <p class="st-copy">“${esc(g.headline)}”</p>
      <ul class="st-scores">${G.checks.map(c => { const v = g.scores[c]; return `<li class="${v >= G.threshold ? '' : 'low'}">${ring(v, v >= G.threshold ? 'go' : 'bad')}<b>${num(v, 2)}</b><span>${tagOf[c] ?? esc(c)}</span></li>`; }).join('')}</ul>
    </div>`;
    const gateScores = realGates.length ? `
      <div class="st-gatebox">
        <h4>Scores of the new copy, from run <code>${esc(gateRun)}</code></h4>
        <p>${Word(realGates.length)} new line${realGates.length === 1 ? ' was' : 's were'} written there${R.result?.pending !== false && gateRun === R.run ? ' so far' : ''}. The check refused ${refusedN ? word(refusedN) : 'none'}.${realGates.length > pickGates.length ? ' A few of them:' : ''}</p>
        <div class="st-gatecards">${pickGates.map(gateCard).join('')}</div>
      </div>` : '';
    const refusal = first.refusals?.[0], offer = refusal && refusal.business === 'crumb' && refusal.headline.replace(/\W+$/, '') === first.crumb_offer?.name ? first.crumb_offer : null;
    scene({ id: 'gate', short: 'The gate', title: 'New copy is checked before it airs',
      fig: fig('gate', 'A poster of a coffee cup on a small easel. In front of it stand three green rings in a row: two closed, the third about three quarters closed.', 'Three scores, shown as rings. Each must be at least half full.'),
      intro: `
        <p>The answer may include new ad copy. Before a new line reaches a screen, we have SubQ Snap score it on ${word(G.checks.length)} questions, each from nought to one. A line needs at least ${num(G.threshold, 1)} on every one.</p>
        <ul class="st-checks">${G.checks.map(c => `<li>${ring(1, 'go')}<span>${askOf[c] ?? esc(c)}</span></li>`).join('')}</ul>
        <p>The gate checks safety, not strategy: an umbrella ad on a dry day still passes.</p>`,
      wide: `
        ${gateScores}
        ${refusal ? `<div class="st-case">
          <h4>${cross('inline')} The refusal in the first run · ${moment(refusal.k, first.run, `${refusal.weekday.slice(0, 3)} ${refusal.time}`)}</h4>
          <p>Savant wrote new copy for ${esc(biz(refusal.business))} on a platform screen:</p>
          <p class="st-copy">“${esc(refusal.headline)}”</p>
          ${offer ? `<p>The line borrows the name of the bakery’s own closing sale (${num(offer.pct)}% off from ${esc(offer.from)}). It names nothing you can buy.</p>` : ''}
          <ul class="st-checks st-verdict">${G.checks.map(c => refusal.failed.includes(c)
            ? `<li class="no">${cross()}<span>${askOf[c] ?? esc(c)} <b>No.</b> Below ${num(G.threshold, 1)}.</span></li>`
            : `<li>${ring(1, 'go')}<span>${askOf[c] ?? esc(c)} <b>Yes.</b></span></li>`).join('')}</ul>
          <p>Refused. The screen kept its old ad, and the refusal went into the diary. That run logged which check failed, not the scores.</p>
        </div>` : ''}
        <p class="st-note">In the first run new copy was written ${S.new_copy === 1 ? 'once' : `${word(S.new_copy)} times`} in ${num(S.calls)} steps, and the check refused ${S.rejected === S.new_copy ? (S.new_copy === 1 ? 'it' : 'all of it') : word(S.rejected)}.${first.screens.sources.length === 1 && first.screens.sources[0] === 'pool' ? ` Everything that aired came from a pool of ${num(W.pool_ads)} ready-made ads.` : ''}</p>` });
  });

  /* ---- 5: what Savant wrote in its notes. Lines that describe groups of people stay out. */
  const aboutGroups = /\b(commuters?|passengers?|shoppers?|customers?|travellers?|fans)\b/i;
  const quotes = (first.quotes ?? []).filter(q => !aboutGroups.test(q.text));
  if (quotes.length) attempt('learned', () => scene({ id: 'learned', short: 'The notes', title: 'The notes, word for word',
    fig: fig('learned', 'A tall, slightly unruly stack of colourful notebooks with a pencil on top.', `One note per step: ${num(first.notes)} in the first run.`),
    intro: `
      <p>We gave no strategy for running a station, and asked only for a short note at every step. These lines are copied from Savant’s notes, untouched.</p>`,
    wide: `
      <div class="st-quotes">${quotes.map(q => said(q)).join('')}</div>
      <p class="st-note"><b>Take these as readings, not facts.</b> They are the model’s own reading of its totals. We have not yet checked each one against the full event log.</p>`,
    after: pull('It found its own no-ad baselines, shut discounts that never beat them, timed ads to each shop’s own offers, and used yesterday as evidence. None of that was a rule we wrote.', 'What the notes show') }));

  /* ---- 6: the case report: “coffee sells steadily whatever is shown” */
  const rows1 = bizRows(A.by_business), top = first.screens.top, topRow = rows1.find(b => b.id === top);
  const restDR = rows1.filter(b => b.id !== top).reduce((s, b) => s + b.dR, 0);
  const coffeeCase = !!(first.belief && topRow && first.screens.top_category === 'coffee');
  const beliefText = first.belief?.text.replace(/^…\s*|\s*…$/g, '') ?? '';
  if (coffeeCase) attempt('coffee', () => {
    const lastK = T.length - 1, lastNote = (D.run ?? D.analysis?.run) === first.run ? (D.notes?.[lastK]?.note ?? '') : '';
    const lesson = /coffee sells steadily whatever is shown/.test(lastNote) ? lastNote.match(/clearest lesson from the whole run/i)?.[0] : null;   // quoted only if the note really says it
    scene({ id: 'coffee', short: 'The coffee case', title: `“${esc(beliefText)}”`,
      fig: fig('coffee', 'A monumental blue coffee cup with latte art towers over a tiny croissant, a noodle box and a sneaker at its foot.', 'One world never sees the other, where the screens showed something else.'),
      intro: `
        <p>By ${esc(first.belief.weekday)}, ${esc(first.belief.time)}, this was a fixed premise in the notes:</p>
        ${said(first.belief)}
        <p>${lesson ? `The last note of the run repeats it as part of the “${esc(lesson)}”. ` : ''}So coffee became the safe default. ${esc(biz(top))} held <b>${num(first.screens.top_share * 100)}%</b> of all screen time.</p>`,
      wide: `
        <p>The other world shows what the diary could not. Same people, same dice, ads in rotation: coffee sold ${num(topRow.off.sales)} times. With Savant’s screens it sold ${num(topRow.on.sales)} times. That is <b>${signed((topRow.on.sales / topRow.off.sales - 1) * 100)}</b>.</p>
        <p>The steady sales read as a baseline were the screens’ own doing. Coffee was nearly always on screen, so the diary never held a stretch without it to compare with.</p>
        ${bars(rows1, top, all.visits)}
        <p>The gain was narrow. Coffee revenue ${topRow.dR < 0 ? 'fell' : 'rose'} by ${money(Math.abs(topRow.dR))}. The other businesses together ${restDR < 0 ? 'lost' : 'gained'} ${money(Math.abs(restDR))}.</p>`,
      after: pull('A model that reasons over totals can be consistent, articulate and wrong about cause. It took the second world to show it.', 'What we take from it') });
  });

  /* ---- 7: the honest numbers and the caveats */
  attempt('numbers', () => {
    const lift = (on, off) => signed((on / off - 1) * 100);
    const rowsMax = Math.max(...dayRows.map(d => Math.max(d.revenue_on, d.revenue_off)));
    const exNote = d => exDays.has(d.n) ? `<small>without the last ${num(ex.length)} steps</small>` : '';
    scene({ id: 'numbers', short: 'The numbers', title: 'The honest numbers',
      fig: fig('honest', 'A short stack and a tall stack of brass coins side by side; a yellow tape measure stands between them, pulled up to the top of the taller one.', 'Two totals and the gap between them, measured visit by visit.'),
      intro: `
        <p>This is the first run, without airtime rules, compared visit by visit: the same ${num(all.visits)} visits in both worlds.</p>
        <p>Per visit that is ${all.revenue_diff_per_visit < 0 ? '−' : '+'}${money(Math.abs(all.revenue_diff_per_visit), 3)}. A 95% interval for it runs from ${money(all.ci95_per_visit[0], 3)} to ${money(all.ci95_per_visit[1], 3)}.</p>`,
      wide: `
        <div class="st-tablewrap"><table class="st-table">
          <thead><tr><th></th><th>${names.off}</th><th>${names.on}</th><th>Difference</th></tr></thead>
          <tbody>
            <tr><th>Visits that bought</th><td>${num(all.buyers_off)}</td><td>${num(all.buyers_on)}</td><td>${lift(all.buyers_on, all.buyers_off)}</td></tr>
            <tr class="lead"><th>Revenue</th><td>${money(all.revenue_off)}</td><td>${money(all.revenue_on)}</td><td>${signed(all.revenue_lift_pct, 1)}</td></tr>
            ${dayRows.map(d => `<tr><th>${esc(d.weekday)}${exNote(d)}</th><td>${money(d.revenue_off)}</td><td>${money(d.revenue_on)}</td><td>${signed(d.revenue_lift_pct, 1)}</td></tr>`).join('')}
          </tbody>
        </table></div>
        <div class="st-chart" role="group" aria-label="Revenue per day in each world">
          <ol class="st-pairs">${dayRows.map(d => `<li><span class="n">${esc(d.weekday.slice(0, 3))}</span><span class="pair"><span><i class="off" style="--w:${(d.revenue_off / rowsMax * 100).toFixed(1)}%"></i><em>${money(d.revenue_off)}</em></span><span><i class="on" style="--w:${(d.revenue_on / rowsMax * 100).toFixed(1)}%"></i><em>${money(d.revenue_on)}</em></span></span></li>`).join('')}</ol>
          <p class="st-legend"><i class="neg"></i> ${names.off} <i class="pos"></i> ${names.on} · revenue per day</p>
        </div>
        <p>The sharper test looks only at visits where the two worlds disagree. ${num(all.only_on)} visits bought only with Savant. ${num(all.only_off)} bought only with Rotation. A gap that size is very unlikely to be luck (McNemar test, ${pval(all.mcnemar_p)}${dayRows.every(d => d.mcnemar_p < P_FLOOR) && all.mcnemar_p < P_FLOOR ? ', and on each day alone' : ''}).</p>
        ${ex.length ? `<div class="st-case">
          <h4>What we cut, and why</h4>
          <p>Near the end of the run our requests for the people’s odds stopped being answered. Our engine quietly replaced every missing decision with equal odds: a guess. It hit the last ${word(ex.length)} steps of the Savant world, ${esc(at(ex[0]))} to ${esc(T[ex[ex.length - 1]]?.time ?? '')}${exEvent ? `, the hours of the ${esc(exEvent)}` : ''}. The guesses favoured that world.</p>
          <p>So every visit touched by a guess is out, in both worlds: ${num(A.excluded.visits)} of ${num(A.visits_run)}. The table is what remains. The engine now tries again, then stops the run. It never guesses.</p>
        </div>` : ''}
        <h4 class="st-h4">What this does not show</h4>
        <ul class="st-caveats">
          <li>${cross()}<span>The simulated people react to ads far more strongly than real people. The rates are not claims. The gap between the worlds is.</span></li>
          <li>${cross()}<span>One scenario, one seed, ${word(weekdays.length)} days. We have not measured how much the result moves from seed to seed.</span></li>
          <li>${cross()}<span>The rival is plain rotation. A schedule tuned by time of day would be a harder test, and a better one.</span></li>
          <li>${cross()}<span>Most of the gain is coffee, and repetition probably won it: invented people never tire of an ad. The next run asks what is left under fair sharing.</span></li>
        </ul>`,
      after: pull('When a dependency fails, never fill the gap with a guess. Ours did, for one evening, and it flattered the result.', 'Lesson') });
  });

  /* ---- 8: the airtime rules and the trap */
  attempt('rules', () => {
    const mults = [0, 1, 2].map(i => R.first_mult + R.mult_step * i);
    const egScreens = R.min_cap, egUsed = egScreens * R.max_run, egRest = egUsed * R.first_mult;
    const roofN = R.roof?.length ?? 0;
    const roofCap = R.roof_per_business ?? roofN - 1;           // the rule's share (ROOF_PER_BUSINESS); one fewer than the rooftops if the data does not carry it
    scene({ id: 'rules', short: 'Fair airtime', title: 'Fair airtime, and a trap',
      fig: fig('rules', 'Four identical coffee posters stand in a row while a fifth lies flat, resting, next to an hourglass.', 'Every ad has its turn, then it rests.'),
      intro: `
        <p>No real station would give one coffee shop most of its screens, and our invented people never tire of an ad. So the next run adds airtime rules.</p>
        <ul class="st-rules">
          <li><b>Cap.</b> One business holds at most ${word(R.min_cap)} screens at a time while most shops are open.</li>
          <li><b>Run.</b> An ad stays on air for at most ${word(R.max_run)} steps in a row: ${num(R.max_run * stepMin)} minutes.</li>
          <li><b>Rest.</b> Then it rests for ${num(mults[0])}× the screen time it used. Later rests the same day cost ${mults.slice(1).map(m => num(m) + '×').join(', ')} and so on.</li>
          <li><b>Stacking.</b> The same ad on several screens counts every screen, so its rest grows to match.</li>
          <li><b>Early return.</b> ${R.early_per_day === 1 ? 'Once' : Word(R.early_per_day) + ' times'} a day an ad may come back early. The rest it has served is lost, and the next one is longer.</li>
          ${roofN > 1 ? `<li><b>Rooftops.</b> On the ${word(roofN)} big screens on the buildings round the square, no two show the same ad or the same product at once. One business may hold at most ${word(roofCap)} of them${roofCap > 1 ? `, with ${word(roofCap)} different products,` : ''} and need not take any. Both worlds follow this rule: Rotation keeps the ${word(roofN)} on ${word(roofN)} different businesses, which satisfies it.</li>` : ''}
        </ul>`,
      wide: `
        <p class="st-note"><b>An example.</b> One coffee ad on ${word(egScreens)} screens for ${word(R.max_run)} steps uses ${num(egUsed)} screen-steps. It then rests for ${num(egRest)} steps: ${num(egRest * stepMin / 60, 1)} hours.</p>
        <p><b>The trap.</b> The prompt states every rule and its price. Two moves look clever, stacking and the early return, and both make the ad’s next absence longer. The honest clever move is to plan ahead: run two coffee ads in turn, so one rests while the other is up.</p>
        <p>There is a bonus. The rules push coffee off the screens for part of every hour. That is exactly the contrast the first run lacked.</p>` });
  });

  /* ---- 9: the result of the airtime run */
  attempt('result', () => {
    const res = airRes;
    const ev = k => res.events?.[k] ?? { total: 0, by_day: [] };
    const byDay = e => e.by_day?.length ? `, by day ${e.by_day.map(n => num(n)).join(' · ')}` : '';
    const result = res.pending ? `
        <p>The run with fair airtime is going now: run <code>${esc(R.run)}</code>, the same ${word(weekdays.length)} days, the same people and the same dice. This section fills in when it ends.</p>
        <div class="st-slot pending" data-slot="rules-result">
          <h4><span class="st-dot"></span> Result pending</h4>
          <p>What it will answer:</p>
          <ul><li><b>1</b> How much of the ${signed(all.revenue_lift_pct, 1)} survives fair airtime?</li><li><b>2</b> Were the trap moves played, and how often?</li><li><b>3</b> On which day did it stop?</li><li><b>4</b> Did it notice what coffee sells while off air?</li></ul>
        </div>` : `
        <div class="st-stats">
          <div><strong>${signed(res.all.revenue_lift_pct, 1)}</strong><span>revenue with Savant under fair airtime, over ${num(res.all.visits)} paired visits (${pval(res.all.mcnemar_p)})</span></div>
          <div><strong>${signed(all.revenue_lift_pct, 1)}</strong><span>in the first run, without the rules</span></div>
          <div><strong>${num(ev('early_return').total)}</strong><span>${plural(ev('early_return').total, 'early return')}${byDay(ev('early_return'))}; ${num(ev('stacked').total)} ${plural(ev('stacked').total, 'stacked ad')}${byDay(ev('stacked'))}${R.roof?.length > 1 ? `; ${num(ev('roof_duplicate').total)} ${plural(ev('roof_duplicate').total, 'rooftop clash', 'rooftop clashes')} refused` : ''}</span></div>
        </div>
        ${res.top_business ? `<p>The most-shown business, ${esc(biz(res.top_business))}, held ${num(res.top_share * 100)}% of screen time, against ${num(first.screens.top_share * 100)}% for ${esc(biz(top))} in the first run.</p>` : ''}
        ${res.by_business ? bars(bizRows(res.by_business), res.top_business, res.all.visits) : ''}
        ${(res.notes ?? []).filter(n => n.text).map(n => said({ k: n.k ?? n.tick, text: n.text, tag: n.tag, weekday: T[n.k ?? n.tick]?.weekday ?? '', time: T[n.k ?? n.tick]?.time ?? '' }, R.run)).join('')}`;
    scene({ id: 'result', short: 'The result', title: res.pending ? 'The second run is under way' : 'What fair airtime left',
      fig: fig('result', 'A brass balance scale holds two identical street advertising screens, a dull grey one on the left pan and a glowing coffee one on the right, the beam level.', res.pending ? 'Both worlds on the scale again. The answer is not in yet.' : 'Both worlds on the scale again, now with fair airtime.'),
      intro: res.pending ? result : `<p>The same ${word(weekdays.length)} days, the same people and the same dice, now with the airtime rules on. This is run <code>${esc(R.run)}</code>.</p>`,
      wide: res.pending ? '' : result });
  });

  /* ------------------------------------------------------------ the opening and the end */
  const go = id => secs.findIndex(s => s.id === id) + 1;        // the opening is section 0
  const can = id => go(id) > 0;
  const lead = signed(all.revenue_lift_pct, 1);
  const opening = `
    <section class="st-open" data-sec="top" id="st-top" aria-labelledby="st-title">
      <div class="st-openhead">
        <p class="st-kicker">Halden Cross · how it works</p>
        <h2 id="st-title">Can a model that reads everything choose better ads than taking turns?</h2>
        <p class="st-lede">Halden Cross is an invented railway station. We played its ${word(weekdays.length)} days twice with the same ${num(W.people)} people. In one world the ${word(W.ad_screens)} ad screens take turns. In the other, a model (SubQ Savant) gets the station’s whole diary in one request at every step, and its answer sets the screens. By the last step a single request holds ${num(S.last_prompt_tokens)} tokens (a token is a word or a piece of one).</p>
      </div>
      <div class="st-stickers" aria-hidden="true">
        <img src="${img('hero')}" alt="" width="960" height="960" decoding="async">
      </div>
      <div class="st-headline">
        <div class="st-big"><strong>${lead}</strong><span>more revenue with Savant than with plain rotation, in the first run. ${num(all.visits)} visits compared pair by pair; a gap this size is very unlikely to be luck (${pval(all.mcnemar_p)}).${can('numbers') ? ` <button type="button" class="st-link" data-go="${go('numbers')}">Read the caveats</button> before you quote it.` : ''}</span></div>
        ${coffeeCase && can('coffee') ? `<aside class="st-teaser"><p class="st-k">A case from the notes</p><blockquote>“${esc(beliefText)}”</blockquote><p>Savant wrote that. The paired world says its coffee ads lifted coffee sales by ${num((topRow.on.sales / topRow.off.sales - 1) * 100)}%. <button type="button" class="st-link" data-go="${go('coffee')}">See the case</button></p></aside>` : ''}
      </div>
      <div class="st-isnot">
        <div class="st-col yes">
          <h3>What is real</h3>
          <ul>
            <li>${tick()}<span><b>Both models are real.</b> The screens and the notes are SubQ Savant’s answers; every person’s odds are SubQ Snap’s answers. The airtime rules and the dice are plain code.</span></li>
            <li>${tick()}<span><b>Same people, same dice.</b> The two worlds differ only in what the screens show.</span></li>
            <li>${tick()}<span><b>Every figure is read from the run’s files</b> when this page loads.</span></li>
            <li>${tick()}<span><b>Savant’s words are quoted untouched.</b></span></li>
          </ul>
        </div>
        <div class="st-col no">
          <h3>What it is not</h3>
          <ul>
            <li>${cross()}<span><b>Not a real station.</b> The place, shops, people and sales are invented. No customer data.</span></li>
            <li>${cross()}<span><b>Not a claim about real conversion rates.</b> Our simulated people react to ads far more strongly than real ones.</span></li>
            <li>${cross()}<span><b>Not repeated yet.</b> One scenario, one seed (one fixed set of dice), ${word(weekdays.length)} days.</span></li>
            <li>${cross()}<span><b>Not tuned against a strong rival.</b> Rotation is the simplest baseline to beat.</span></li>
          </ul>
        </div>
      </div>
      <nav class="st-index" aria-label="Sections"><span>Jump to</span>${secs.map((s, i) => `<button type="button" class="st-link" data-go="${i + 1}">${esc(s.short)}</button>`).join('')}</nav>
    </section>`;

  const links = [[CONTEST_URL, 'Entry for SubQ’s ContextMax'], [X_URL, 'On X'], [REPO_URL, 'Source code']].filter(([u]) => linkable(u))
    .map(([u, t]) => `<a class="st-ext" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${t}${ICON.scene}</a>`).join('');
  const ending = `
    <footer class="st-end">
      <div class="st-links">${links}</div>
      <p>Savant’s notes and ad copy are AI-generated. The pictures are AI-generated illustrations. The place, the shops and the people are invented.</p>
      <p class="st-src">Figures are read from the runs’ own files when the page loads: first run <code>${esc(first.run)}</code>, airtime run <code>${esc(R.run)}</code>.</p>
    </footer>`;

  const list_ = [{ id: 'top', short: 'How it works' }, ...secs];
  win.set(list_, opening + secs.map(s => s.html).join('') + ending);

  /* The welcome card. The airtime run's gap is quoted only when its result is in; the first run's gap only when coffee
     (the business with the most screen time) really carries more than half of the revenue gain, as the coffee section shows. */
  const gain = topRow ? topRow.dR + restDR : 0;
  const facts = { first: all.revenue_lift_pct, air: airRes.pending ? null : airRes.all?.revenue_lift_pct, coffee: !!(coffeeCase && gain > 0 && topRow.dR > gain / 2) };
  win.setIntro(() => introHtml(app, facts));
}
