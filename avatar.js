// 2D talking avatar: an original SVG character that blinks, breathes, reacts to
// the app state and moves its mouth in time with speechSynthesis.
// Web Speech gives no audio stream, so lip sync is estimated from the text
// (vowel-based mouth shapes on a timeline) and re-synced on word boundary events
// where the browser sends them.

const NS = "http://www.w3.org/2000/svg";

// Two original characters: one per target language.
const CHARS = {
  en: { name: "Mia", hair: "#7a4a2a", hairDark: "#5c3519", skin: "#f6d3b8", skinShade: "#eab894", eye: "#3b5f86", top: "#3a7d8c", topDark: "#2c6372", accent: "#f2b84b", bg1: "#dff1f2", bg2: "#bfe1e4", style: "pony" },
  zh: { name: "Lin", hair: "#22201f", hairDark: "#0f0e0e", skin: "#f7dcc4", skinShade: "#ecc3a2", eye: "#3a2a22", top: "#c8553d", topDark: "#a6402b", accent: "#f6d06b", bg1: "#fbe8df", bg2: "#f5cdbd", style: "bob" },
};

// mouth shapes: open (0..1), wide (0..1)
const V = {
  rest: [0.02, 0.5], a: [0.9, 0.6], i: [0.28, 1], u: [0.35, 0.1], e: [0.55, 0.85], o: [0.7, 0.25],
  m: [0, 0.45], f: [0.12, 0.65], c: [0.32, 0.55],
};
const ORDER = ["a", "o", "i", "e", "u"];

function shapesForText(text, lang) {
  // returns [{shape, w}] per character, w = relative duration weight
  const out = [];
  for (const ch of text) {
    const l = ch.toLowerCase();
    if (/\s/.test(ch)) out.push({ s: "rest", w: 0.6 });
    else if (/[.,!?;:。，！？、；：…]/.test(ch)) out.push({ s: "rest", w: 2.2 });
    else if (/[a-z]/.test(l)) {
      const s = "aeiou".includes(l) ? l : l === "y" ? "i" : l === "w" ? "u" : "mbp".includes(l) ? "m" : "fv".includes(l) ? "f" : "c";
      out.push({ s, w: 1 });
    } else if (/[0-9]/.test(ch)) out.push({ s: ORDER[ch.charCodeAt(0) % 5], w: 2 });
    else if (/[぀-ヿ]/.test(ch)) {
      // kana: vowel from the kana row
      const k = ch.charCodeAt(0) - (ch >= "゠" ? 0x60 : 0);
      out.push({ s: KANA_V[k] || "a", w: 1 });
    } else if (/[一-鿿]/.test(ch)) {
      // Hanzi/Kanji: consonant-ish onset then a vowel, chosen from the code point
      const c = ch.charCodeAt(0);
      out.push({ s: c % 3 === 0 ? "m" : "c", w: 0.35 }, { s: ORDER[(c >> 2) % 5], w: 0.65 });
    } else out.push({ s: "c", w: 0.5 });
  }
  return out;
}
const KANA_V = (() => {
  // map hiragana code points to vowels (approximate; small kana etc. fall back)
  const rows = "あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん";
  const vs = "aiueoaiueoaiueoaiueoaiueoaiueoaiueoauoaiueoaom";
  const m = {};
  [...rows].forEach((ch, i) => (m[ch.charCodeAt(0)] = vs[i] === "m" ? "m" : vs[i]));
  // voiced variants (が, ば ...) sit right after their base
  for (let c = 0x3041; c <= 0x3096; c++) if (!m[c]) m[c] = m[c - 1] || m[c - 2] || "a";
  return m;
})();

// characters per second at rate 1.0
const CPS = { en: 14, zh: 4.6, ja: 7.5 };

function svg(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}

export function createAvatar(container) {
  let ch = CHARS.en, lang = "en";
  let state = "idle"; // idle | listening | thinking | speaking
  let mouth = { open: 0.02, wide: 0.5 }, target = V.rest;
  let tl = null; // speech timeline
  let blinkAt = performance.now() + 1500, blinkT = -1;
  let raf = 0, visible = true;
  const parts = {};

  function build() {
    container.innerHTML = "";
    const root = svg("svg", { viewBox: "0 0 200 200", class: "avatar-svg", role: "img", "aria-label": ch.name }, container);
    const defs = svg("defs", {}, root);
    const g = svg("radialGradient", { id: "abg", cx: "50%", cy: "42%", r: "60%" }, defs);
    svg("stop", { offset: "0%", "stop-color": ch.bg1 }, g);
    svg("stop", { offset: "100%", "stop-color": ch.bg2 }, g);
    const cp = svg("clipPath", { id: "mclip" }, defs);
    parts.mclipPath = svg("path", {}, cp);

    svg("circle", { cx: 100, cy: 100, r: 100, fill: "url(#abg)" }, root);
    parts.ring = svg("circle", { cx: 100, cy: 100, r: 97, fill: "none", "stroke-width": 5, stroke: "transparent", class: "av-ring" }, root);

    const body = parts.body = svg("g", {}, root);
    // shoulders / top
    svg("path", { d: "M30 200 C34 168 60 156 100 154 C140 156 166 168 170 200 Z", fill: ch.top }, body);
    svg("path", { d: "M84 156 L100 176 L116 156 C110 160 90 160 84 156 Z", fill: ch.skin }, body);
    svg("path", { d: "M80 155 L100 178 L120 155", fill: "none", stroke: ch.topDark, "stroke-width": 3, "stroke-linejoin": "round" }, body);
    svg("rect", { x: 89, y: 128, width: 22, height: 32, rx: 9, fill: ch.skinShade }, body);

    const head = parts.head = svg("g", {}, body);
    // back hair
    if (ch.style === "pony") {
      parts.pony = svg("path", { d: "M138 70 C168 78 170 120 150 146 C160 118 150 96 134 88 Z", fill: ch.hairDark }, head);
      svg("path", { d: "M50 92 C44 46 76 26 102 26 C134 26 158 48 150 96 L146 112 L54 112 Z", fill: ch.hairDark }, head);
    } else {
      svg("path", { d: "M44 100 C38 48 72 24 100 24 C128 24 162 48 156 100 C158 122 152 136 144 140 L56 140 C48 136 42 122 44 100 Z", fill: ch.hairDark }, head);
    }
    // ears
    svg("ellipse", { cx: 55, cy: 98, rx: 8, ry: 11, fill: ch.skinShade }, head);
    svg("ellipse", { cx: 145, cy: 98, rx: 8, ry: 11, fill: ch.skinShade }, head);
    svg("circle", { cx: 54, cy: 110, r: 2.6, fill: ch.accent }, head);
    svg("circle", { cx: 146, cy: 110, r: 2.6, fill: ch.accent }, head);
    // face
    svg("path", { d: "M58 82 C58 52 78 40 100 40 C122 40 142 52 142 82 L142 100 C142 128 122 146 100 146 C78 146 58 128 58 100 Z", fill: ch.skin }, head);
    // cheeks
    parts.cheeks = svg("g", { opacity: 0.45 }, head);
    svg("ellipse", { cx: 74, cy: 114, rx: 9, ry: 5, fill: "#f28b82" }, parts.cheeks);
    svg("ellipse", { cx: 126, cy: 114, rx: 9, ry: 5, fill: "#f28b82" }, parts.cheeks);

    // eyes
    parts.eyes = [];
    for (const x of [80, 120]) {
      const eg = svg("g", {}, head);
      svg("ellipse", { cx: x, cy: 96, rx: 9, ry: 10.5, fill: "#fff" }, eg);
      const pupil = svg("g", {}, eg);
      svg("circle", { cx: x, cy: 97, r: 6.6, fill: ch.eye }, pupil);
      svg("circle", { cx: x, cy: 97, r: 3.4, fill: "#141414" }, pupil);
      svg("circle", { cx: x + 2.4, cy: 94.2, r: 2, fill: "#fff" }, pupil);
      const lid = svg("rect", { x: x - 11, y: 84, width: 22, height: 0, fill: ch.skin }, eg);
      svg("path", { d: `M${x - 10} 92 Q${x} 82 ${x + 10} 92`, fill: "none", stroke: "#2a1d17", "stroke-width": 2.6, "stroke-linecap": "round" }, eg);
      parts.eyes.push({ x, pupil, lid });
    }
    // brows
    parts.brows = svg("g", {}, head);
    svg("path", { d: "M70 78 Q80 72 89 76", fill: "none", stroke: ch.hairDark, "stroke-width": 3.2, "stroke-linecap": "round" }, parts.brows);
    svg("path", { d: "M111 76 Q120 72 130 78", fill: "none", stroke: ch.hairDark, "stroke-width": 3.2, "stroke-linecap": "round" }, parts.brows);
    // nose
    svg("path", { d: "M100 104 Q97 112 101 114", fill: "none", stroke: ch.skinShade, "stroke-width": 2.4, "stroke-linecap": "round" }, head);

    // mouth
    const mg = svg("g", {}, head);
    parts.mouthFill = svg("path", { fill: "#7a2430" }, mg);
    const inner = svg("g", { "clip-path": "url(#mclip)" }, mg);
    parts.teeth = svg("rect", { x: 80, y: 0, width: 40, height: 4, fill: "#fff" }, inner);
    parts.tongue = svg("ellipse", { cx: 100, cy: 0, rx: 8, ry: 5, fill: "#e2727a" }, inner);
    parts.lips = svg("path", { fill: "none", stroke: "#b5525a", "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }, mg);

    // front hair / bangs
    if (ch.style === "pony") {
      svg("path", { d: "M54 88 C50 52 76 34 102 34 C130 34 152 52 146 86 C138 70 126 58 108 54 C104 64 90 72 70 74 C62 76 56 82 54 88 Z", fill: ch.hair }, head);
      svg("path", { d: "M134 52 C142 40 152 46 150 58", fill: ch.accent }, head);
    } else {
      svg("path", { d: "M52 96 C46 52 74 32 100 32 C126 32 154 52 148 96 C144 80 140 70 136 66 C120 70 96 70 80 64 C72 66 62 76 56 98 Z", fill: ch.hair }, head);
      svg("path", { d: "M56 98 C52 118 54 132 60 140 L52 140 C46 126 46 110 52 96 Z", fill: ch.hair }, head);
      svg("path", { d: "M144 98 C148 118 146 132 140 140 L148 140 C154 126 154 110 148 96 Z", fill: ch.hair }, head);
      svg("rect", { x: 126, y: 54, width: 14, height: 5, rx: 2.5, fill: ch.accent, transform: "rotate(-28 133 56)" }, head);
    }

    // thinking dots
    parts.think = svg("g", { opacity: 0 }, root);
    [[160, 40, 6], [172, 24, 4.5], [181, 12, 3]].forEach(([x, y, r]) => svg("circle", { cx: x, cy: y, r, fill: "#fff", stroke: "#0002" }, parts.think));
  }

  function drawMouth(open, wide) {
    const cx = 100, cy = 126;
    const w = 7 + 7 * wide + 2 * (1 - open);
    const h = 0.5 + 15 * open;
    const up = cy - h * 0.3;
    const lo = cy + h * 0.75;
    const d = `M${cx - w} ${cy} Q${cx - w * 0.5} ${up - 1.5} ${cx} ${up} Q${cx + w * 0.5} ${up - 1.5} ${cx + w} ${cy} Q${cx} ${lo + 3 + 2 * (1 - open) * 0} ${cx - w} ${cy} Z`;
    if (open < 0.06) {
      // closed: friendly smile line
      const s = `M${cx - w} ${cy - 1} Q${cx} ${cy + 5} ${cx + w} ${cy - 1}`;
      parts.mouthFill.setAttribute("d", "");
      parts.lips.setAttribute("d", s);
      parts.mclipPath.setAttribute("d", "");
      parts.teeth.setAttribute("height", 0); parts.tongue.setAttribute("ry", 0);
      return;
    }
    parts.mouthFill.setAttribute("d", d);
    parts.lips.setAttribute("d", d);
    parts.mclipPath.setAttribute("d", d);
    parts.teeth.setAttribute("y", up - 1); parts.teeth.setAttribute("height", Math.min(4, h * 0.3));
    parts.tongue.setAttribute("cy", lo + 1); parts.tongue.setAttribute("rx", w * 0.55); parts.tongue.setAttribute("ry", open > 0.3 ? 5 : 0);
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!visible) return;
    const t = now / 1000;

    // mouth target from the speech timeline
    if (state === "speaking" && tl) {
      const el = (now - tl.start) / 1000;
      if (el < tl.total) {
        let i = tl.lastIdx;
        while (i < tl.items.length - 1 && tl.items[i + 1].t <= el) i++;
        tl.lastIdx = i;
        target = V[tl.items[i].s];
      } else if (!tl.gotBoundary) {
        // estimate ran short and nothing re-synced: keep talking generically
        const k = Math.floor(t * 7.5);
        target = V[ORDER[(k * 7) % 5]];
      } else target = V.rest;
    } else target = V.rest;
    const sp = 0.38;
    mouth.open += (target[0] - mouth.open) * sp;
    mouth.wide += (target[1] - mouth.wide) * sp;
    drawMouth(mouth.open, mouth.wide);

    // blink
    if (blinkT < 0 && now > blinkAt) blinkT = now;
    let lid = 0;
    if (blinkT >= 0) {
      const p = (now - blinkT) / 150;
      lid = p < 1 ? Math.sin(p * Math.PI) : 0;
      if (p >= 1) { blinkT = -1; blinkAt = now + 1800 + Math.random() * 3200; if (Math.random() < 0.15) blinkAt = now + 220; }
    }
    if (state === "thinking") lid = Math.max(lid, 0.15);
    for (const e of parts.eyes) e.lid.setAttribute("height", 24 * lid);

    // gaze
    let gx = Math.sin(t * 0.35) * 1.2, gy = 0;
    if (state === "thinking") { gx = 3; gy = -3.5; }
    if (state === "listening") { gx = 0; gy = 0.5; }
    for (const e of parts.eyes) e.pupil.setAttribute("transform", `translate(${gx} ${gy})`);

    // head & body motion
    const breathe = Math.sin(t * 1.6) * 1.2;
    let rot = Math.sin(t * 0.5) * 1.2, dy = 0;
    if (state === "listening") rot = 5 + Math.sin(t * 1.2) * 1;
    if (state === "thinking") rot = -4;
    if (state === "speaking") { rot += Math.sin(t * 2.3) * 1.8; dy = Math.sin(t * 4.1) * 0.8 * mouth.open; }
    parts.body.setAttribute("transform", `translate(0 ${breathe})`);
    parts.head.setAttribute("transform", `rotate(${rot.toFixed(2)} 100 140) translate(0 ${dy.toFixed(2)})`);
    parts.brows.setAttribute("transform", `translate(0 ${state === "listening" ? -3 : state === "speaking" ? -mouth.open * 1.5 : 0})`);
    if (parts.pony) parts.pony.setAttribute("transform", `rotate(${(Math.sin(t * 1.3) * 3).toFixed(2)} 140 80)`);
    parts.think.setAttribute("opacity", state === "thinking" ? 0.55 + Math.sin(t * 4) * 0.35 : 0);
  }

  const api = {
    setLang(l) {
      const next = CHARS[l] ? l : "en";
      if (next === lang && container.firstChild) return;
      lang = next; ch = CHARS[lang]; build();
    },
    get name() { return ch.name; },
    setState(s) {
      if (s === state) return;
      state = s;
      container.dataset.state = s;
      if (s !== "speaking") tl = null;
    },
    // called from utterance.onstart
    speak(text, speechLang, rate) {
      const items = shapesForText(text, speechLang);
      const cps = (CPS[speechLang] || 12) * (rate || 1);
      const unit = 1 / cps;
      let acc = 0; const charT = [];
      const out = [];
      // charT maps UTF-16 index -> time, for boundary re-sync
      let ci = 0;
      for (const chr of text) {
        charT[ci] = acc;
        const n = /[一-鿿]/.test(chr) ? 2 : 1;
        for (let k = 0; k < n; k++) { const it = items[out.length]; if (!it) break; out.push({ s: it.s, t: acc }); acc += it.w * unit; }
        ci += chr.length;
      }
      tl = { items: out.length ? out : [{ s: "rest", t: 0 }], total: acc, start: performance.now(), charT, lastIdx: 0, gotBoundary: false };
      this.setState("speaking");
    },
    boundary(charIndex) {
      if (!tl) return;
      const ct = tl.charT[charIndex];
      if (ct == null) return;
      tl.gotBoundary = true;
      tl.start = performance.now() - ct * 1000;
      // rewind search if needed
      if (tl.items[tl.lastIdx].t > ct) tl.lastIdx = 0;
    },
    endUtterance() { tl = null; },
    setVisible(v) { visible = v; container.classList.toggle("hidden", !v); },
  };
  api.setLang("en");
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else if (!raf) raf = requestAnimationFrame(frame);
  });
  raf = requestAnimationFrame(frame);
  return api;
}
