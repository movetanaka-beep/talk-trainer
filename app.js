import Anthropic from "./anthropic-sdk.js";

/* ================= constants ================= */
const LANGS = {
  en: { name: "英語", target: "English", flag: "🇺🇸" },
  zh: { name: "中国語", target: "Mandarin Chinese (Simplified characters, as spoken in mainland China)", flag: "🇨🇳" },
};
const LEVELS = {
  beginner: { name: "初級", hint: "短くやさしい文で、ゆっくり進めます。詰まったら日本語で質問してもOK。",
    guide: "The learner is a BEGINNER (CEFR A1-A2 / HSK 1-2). Use very short, simple sentences (max ~10 words for English, ~12 characters for Chinese per sentence), common everyday words, and present tense where possible. Ask one easy question at a time. If the learner seems stuck, rephrase more simply or offer two choices." },
  intermediate: { name: "中級", hint: "自然なスピードの日常会話。少し踏み込んだ質問もします。",
    guide: "The learner is INTERMEDIATE (CEFR B1-B2 / HSK 3-4). Speak naturally but clearly, use common idioms occasionally, and ask follow-up questions that make the learner explain, compare, or give reasons." },
  advanced: { name: "上級", hint: "ネイティブに近い表現・話題。議論や交渉もします。",
    guide: "The learner is ADVANCED (CEFR C1+ / HSK 5-6). Speak like a native speaker would in this situation, including idioms, colloquialisms, and nuanced vocabulary. Push back, negotiate, or debate where it fits the scene to make the learner work." },
};
const SCENES = [
  { id: "free", ja: "フリートーク", en: "Casual small talk getting to know each other. You are a friendly local the learner just met." },
  { id: "cafe", ja: "カフェで注文", en: "At a coffee shop. You are the barista taking the learner's order; ask about size, options, for here or to go, payment." },
  { id: "restaurant", ja: "レストラン", en: "At a restaurant. You are the server: seating, recommendations, taking the order, checking on the meal, the bill." },
  { id: "hotel", ja: "ホテル", en: "At a hotel front desk. You are the receptionist: check-in, room questions, a small problem with the room, local tips." },
  { id: "airport", ja: "空港・機内", en: "At the airport. You are an airline check-in agent / immigration officer: baggage, seat, purpose of visit, length of stay." },
  { id: "directions", ja: "道を尋ねる", en: "On the street. You are a local passer-by; the learner asks for directions and transport advice." },
  { id: "shopping", ja: "買い物", en: "In a clothing / electronics shop. You are the shop assistant: sizes, colors, prices, discounts, returns." },
  { id: "doctor", ja: "病院・薬局", en: "At a clinic or pharmacy. You are the doctor/pharmacist asking about symptoms and giving advice." },
  { id: "trouble", ja: "旅行トラブル", en: "Travel trouble: lost luggage / missed connection / wrong booking. You are the staff member handling it; be realistic, not instantly helpful." },
  { id: "phone", ja: "電話対応", en: "A phone call. You call the learner's office (or the learner calls a business) to make/change an appointment." },
  { id: "meeting", ja: "ビジネス会議", en: "A business meeting. You are a colleague/client discussing a project's schedule, budget and next steps." },
  { id: "interview", ja: "面接", en: "A job interview. You are the interviewer asking about experience, strengths and motivation." },
];

/* ================= storage ================= */
const store = {
  get(k, d) { try { const v = localStorage.getItem("tt_" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem("tt_" + k, JSON.stringify(v)); },
};
const settings = Object.assign(
  { apiKey: "", model: "claude-opus-5-5", rate: 0.95, voiceEn: "", voiceZh: "", enLocale: "en-US" },
  store.get("settings", {})
);
const prefs = Object.assign({ lang: "en", level: "intermediate", scene: "free", interval: "5", handsFree: false, showText: true }, store.get("prefs", {}));

/* ================= helpers ================= */
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
function toast(msg, ms = 2600) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), ms); }
function show(id) { document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id)); }
function esc(s) { return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

let client = null;
function getClient() {
  if (!settings.apiKey) throw new Error("NO_KEY");
  if (!client || client._key !== settings.apiKey) {
    client = new Anthropic({ apiKey: settings.apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
    client._key = settings.apiKey;
  }
  return client;
}
// Server-side refusal fallback for Opus/Sonnet 5.5 (rarely needed for language practice, but avoids dead turns).
function fallbackParams(model) {
  if (model === "claude-opus-5-5" || model === "claude-sonnet-5-5") return { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
  return {};
}
// If the API ever rejects the fallback beta for a request shape, retry once without it.
async function withFallbackRetry(fn, model) {
  try { return await fn(fallbackParams(model)); }
  catch (e) {
    if (e instanceof Anthropic.BadRequestError && Object.keys(fallbackParams(model)).length && /fallback|beta/i.test(e.message || "")) return await fn({});
    throw e;
  }
}
function explainError(e) {
  if (e?.message === "NO_KEY") return "設定画面でAPIキーを入力してください";
  if (e instanceof Anthropic.AuthenticationError) return "APIキーが正しくないようです（設定を確認してください）";
  if (e instanceof Anthropic.RateLimitError) return "混み合っています。少し待ってからもう一度どうぞ";
  if (e instanceof Anthropic.APIConnectionError) return "通信できませんでした。電波状況を確認してください";
  if (e instanceof Anthropic.APIError) return `APIエラー (${e.status ?? "?"}): ${e.message?.slice(0, 120)}`;
  return "エラー: " + (e?.message || e);
}

/* ================= TTS ================= */
const tts = {
  queue: [], speaking: false, onIdle: null, voices: [],
  loadVoices() { this.voices = speechSynthesis.getVoices(); fillVoiceSelects(); },
  pick(lang) {
    const want = lang === "zh" ? "zh-CN" : settings.enLocale;
    const chosen = this.voices.find((v) => v.voiceURI === (lang === "zh" ? settings.voiceZh : settings.voiceEn));
    if (chosen) return chosen;
    const cands = this.voices.filter((v) => v.lang.replace("_", "-").startsWith(want))
      .concat(this.voices.filter((v) => v.lang.startsWith(lang)));
    const score = (v) => (/premium|enhanced|natural|neural/i.test(v.name) ? 3 : 0) + (/Google|Samantha|Ava|Tingting|Ting-Ting|Lili|Yu-shu/i.test(v.name) ? 2 : 0) + (v.localService ? 1 : 0);
    return cands.sort((a, b) => score(b) - score(a))[0] || null;
  },
  enqueue(text, lang) {
    const t = text.replace(/[*_#`>]/g, "").trim();
    if (!t) return;
    this.queue.push({ t, lang });
    if (!this.speaking) this.next();
  },
  next() {
    const item = this.queue.shift();
    if (!item) { this.speaking = false; setMicState(); this.onIdle?.(); return; }
    this.speaking = true; setMicState();
    const u = new SpeechSynthesisUtterance(item.t);
    const v = this.pick(item.lang);
    if (v) u.voice = v;
    u.lang = v?.lang || (item.lang === "zh" ? "zh-CN" : settings.enLocale);
    u.rate = Number(settings.rate) || 1;
    u.onend = u.onerror = () => this.next();
    speechSynthesis.speak(u);
  },
  stop() { this.queue = []; this.speaking = false; speechSynthesis.cancel(); setMicState(); },
  unlock() { try { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } catch {} },
};
if ("speechSynthesis" in window) {
  tts.loadVoices();
  speechSynthesis.onvoiceschanged = () => tts.loadVoices();
}

/* ================= Speech recognition ================= */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, busy = false;

function startListening() {
  if (!SR) { toast("このブラウザは音声認識に未対応です。テキスト入力をお使いください"); $("#textForm").classList.remove("hidden"); return; }
  if (busy || listening) return;
  tts.stop();
  rec = new SR();
  rec.lang = session.lang === "zh" ? "zh-CN" : settings.enLocale;
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let finalText = "";
  rec.onresult = (ev) => {
    let interim = "";
    finalText = "";
    for (let i = 0; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
    }
    $("#interim").textContent = (finalText + interim).trim();
  };
  rec.onerror = (ev) => {
    if (ev.error === "not-allowed" || ev.error === "service-not-allowed") toast("マイクの使用が許可されていません。ブラウザの設定で許可してください");
    else if (ev.error === "no-speech") setStatus("聞き取れませんでした。もう一度タップしてください");
    else if (ev.error !== "aborted") setStatus("音声認識エラー: " + ev.error);
  };
  rec.onend = () => {
    listening = false; setMicState();
    const text = (finalText || $("#interim").textContent || "").trim();
    $("#interim").textContent = "";
    if (text) sendUser(text);
  };
  try { rec.start(); listening = true; setMicState(); setStatus("聞いています… 話し終わったら自動で送信（タップでも送信）"); }
  catch (e) { listening = false; setMicState(); setStatus("マイクをタップして話してください"); }
}
function stopListening() { if (rec && listening) rec.stop(); }

function setStatus(s) { $("#status").textContent = s; }
function setMicState() {
  const m = $("#micBtn"); if (!m) return;
  m.classList.toggle("listening", listening);
  m.classList.toggle("busy", busy && !listening);
  m.classList.toggle("speaking", tts.speaking && !listening && !busy);
  m.querySelector(".mic-icon").textContent = listening ? "■" : busy ? "…" : tts.speaking ? "🔊" : "🎤";
}

/* ================= Session ================= */
let session = null;

function sceneText() {
  const custom = $("#customScene").value.trim();
  if (custom) return { ja: custom, en: `Scene requested by the learner (in Japanese): "${custom}". Play the most natural counterpart role for this scene.` };
  return SCENES.find((s) => s.id === prefs.scene) || SCENES[0];
}

function systemPrompt(s) {
  const L = LANGS[s.lang];
  return `You are a conversation partner in a speaking-practice app for a Japanese native speaker learning ${L.target}.

Scene: ${s.scene.en}
${LEVELS[s.level].guide}

How to talk:
- Stay in character for the scene and keep the conversation moving like a real person would. Speak ONLY in ${L.target}.
- Your reply is read aloud by text-to-speech, so write plain spoken text: no markdown, no lists, no emojis, no stage directions, no romanization/pinyin, no translations.
- Keep each turn short (1-3 sentences) and usually end with a question or a prompt so the learner talks more than you.
- Do NOT correct the learner's mistakes during the conversation; corrections are given separately later. If you genuinely can't understand, ask them to clarify naturally, in character.
- The learner's turns come from speech recognition, so ignore capitalization, punctuation, and obvious recognition glitches.
- If the learner speaks Japanese or asks how to say something, give the ${L.target} expression briefly (you may use a few Japanese words only to confirm the meaning), then continue the scene in ${L.target}.
- When you receive "[START]", open the conversation in character with a natural first line for the scene.`;
}

function startSession() {
  if (!settings.apiKey) { show("settings"); toast("最初にAPIキーを設定してください"); return; }
  tts.unlock();
  const scene = sceneText();
  session = {
    lang: prefs.lang, level: prefs.level, scene, interval: Number(prefs.interval),
    history: [{ role: "user", content: "[START]" }],
    sinceFb: 0, fbFrom: 1, // index in history from which learner turns are not yet reviewed
    started: new Date().toISOString(), feedbacks: [],
  };
  session.system = systemPrompt(session);
  $("#log").innerHTML = "";
  $("#chatTitle").textContent = `${LANGS[session.lang].flag} ${scene.ja}`;
  $("#chatSub").textContent = `${LEVELS[session.level].name} ・ 添削: ${session.interval ? session.interval + "往復ごと" : "終了時"}`;
  $("#handsFree").checked = prefs.handsFree;
  $("#showText").checked = prefs.showText;
  $("#textForm").classList.toggle("hidden", !!SR);
  show("chat");
  if (!SR) addSys("このブラウザは音声認識に未対応のため、テキスト入力で会話します（返事は読み上げます）");
  aiTurn();
}

function addSys(t) { const d = el("div", "sys", t); $("#log").append(d); scrollLog(); return d; }
function scrollLog() { const l = $("#log"); requestAnimationFrame(() => (l.scrollTop = l.scrollHeight)); }

function addMe(text) {
  const d = el("div", "msg me"); d.append(el("div", "txt", text)); $("#log").append(d); scrollLog();
}
function addAi() {
  const d = el("div", "msg ai" + ($("#showText").checked ? "" : " blur"));
  const txt = el("div", "txt", ""); d.append(txt);
  d.addEventListener("click", (e) => { if (!e.target.closest("button")) d.classList.remove("blur"); });
  $("#log").append(d); scrollLog();
  return { d, txt };
}
function addAiTools(box, text) {
  const tools = el("div", "tools");
  const replay = el("button", null, "🔊 もう一度");
  replay.onclick = () => { tts.stop(); tts.enqueue(text, session.lang); };
  const slow = el("button", null, "🐢 ゆっくり");
  slow.onclick = () => { tts.stop(); const r = settings.rate; settings.rate = Math.max(0.5, r - 0.3); tts.enqueue(text, session.lang); settings.rate = r; };
  const tr = el("button", null, session.lang === "zh" ? "訳・ピンイン" : "日本語訳");
  tr.onclick = () => translate(box, text, tr);
  tools.append(replay, slow, tr);
  box.append(tools);
}

async function sendUser(text) {
  if (!session || busy) return;
  addMe(text);
  session.history.push({ role: "user", content: text });
  session.sinceFb++;
  await aiTurn();
}

async function aiTurn() {
  busy = true; setMicState(); setStatus("考え中…");
  const { d, txt } = addAi();
  txt.innerHTML = '<span class="dots"></span>';
  let full = "", buf = "", first = true;
  const flushSentences = (final) => {
    const re = /^([\s\S]*?(?:[。！？]+["'”’」）)]?|[.!?…]+["'”’)]?(?=\s)))/;
    let m;
    while ((m = buf.match(re))) { tts.enqueue(m[1], session.lang); buf = buf.slice(m[1].length); }
    if (final && buf.trim()) { tts.enqueue(buf, session.lang); buf = ""; }
  };
  try {
    const model = settings.model;
    const msg = await withFallbackRetry(async (fb) => {
      const stream = getClient().beta.messages.stream({
        model, max_tokens: 4000,
        system: session.system,
        messages: session.history,
        output_config: { effort: "low" },
        ...fb,
      });
      stream.on("text", (delta) => {
        if (first) { txt.textContent = ""; first = false; setStatus("話しています…（マイクで割り込みOK）"); }
        full += delta; buf += delta; txt.textContent = full; scrollLog();
        flushSentences(false);
      });
      return await stream.finalMessage();
    }, model);
    if (msg.stop_reason === "refusal") throw new Error("応答が生成できませんでした。話題を変えてみてください");
    flushSentences(true);
    full = full.trim();
    if (!full) throw new Error("空の応答でした");
    txt.textContent = full;
    session.history.push({ role: "assistant", content: full });
    addAiTools(d, full);
  } catch (e) {
    d.remove();
    if (session.history.at(-1)?.role === "user" && session.history.length > 1) {
      // keep history consistent: drop the unanswered learner turn so they can retry
      session.history.pop(); session.sinceFb = Math.max(0, session.sinceFb - 1);
      addSys("送信できなかったので、もう一度話してください");
    }
    toast(explainError(e), 4000);
    busy = false; setMicState(); setStatus("マイクをタップして話してください");
    return;
  }
  busy = false; setMicState();
  setStatus($("#handsFree").checked ? "聞き終わったら自動でマイクが入ります" : "マイクをタップして話してください");

  if (session.interval && session.sinceFb >= session.interval) runFeedback(false);
  tts.onIdle = () => {
    tts.onIdle = null;
    if ($("#handsFree").checked && session && !busy && $("#chat").classList.contains("active")) startListening();
  };
  if (!tts.speaking) tts.onIdle();
}

/* ================= Feedback ================= */
const FB_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary_ja", "good_points_ja", "corrections", "useful_phrases", "pronunciation_tips"],
  properties: {
    summary_ja: { type: "string", description: "2-3 sentence overall comment in Japanese, encouraging but honest" },
    good_points_ja: { type: "array", items: { type: "string" }, description: "What the learner did well (Japanese), 1-3 items" },
    corrections: {
      type: "array",
      description: "Most important fixes first, max 6. Only real issues, not speech-recognition glitches.",
      items: {
        type: "object", additionalProperties: false,
        required: ["you_said", "better", "better_pinyin", "category", "why_ja"],
        properties: {
          you_said: { type: "string" },
          better: { type: "string", description: "Corrected or more natural version in the target language" },
          better_pinyin: { type: "string", description: "Pinyin with tone marks for Chinese; empty string for English" },
          category: { type: "string", enum: ["文法", "語彙", "自然さ", "丁寧さ", "声調・発音"] },
          why_ja: { type: "string", description: "Short explanation in Japanese" },
        },
      },
    },
    useful_phrases: {
      type: "array", description: "2-4 phrases that would have been useful in this exchange",
      items: {
        type: "object", additionalProperties: false, required: ["phrase", "pinyin", "ja"],
        properties: { phrase: { type: "string" }, pinyin: { type: "string", description: "empty for English" }, ja: { type: "string" } },
      },
    },
    pronunciation_tips: {
      type: "array",
      description: "For Chinese: tones of key words the learner used or should use (tone sandhi etc). For English: likely-difficult sounds/stress for a Japanese speaker in words they used. 0-4 items.",
      items: {
        type: "object", additionalProperties: false, required: ["word", "reading", "tip_ja"],
        properties: { word: { type: "string" }, reading: { type: "string", description: "pinyin with tone marks or IPA/stress hint" }, tip_ja: { type: "string" } },
      },
    },
  },
};

async function runFeedback(isFinal) {
  if (!session) return;
  const from = session.fbFrom;
  const reviewSlice = session.history.slice(from);
  const learnerTurns = reviewSlice.filter((m) => m.role === "user").length;
  session.sinceFb = 0; session.fbFrom = session.history.length;
  if (!learnerTurns) { if (isFinal) addSys("添削する発言がまだありません"); return; }

  const L = LANGS[session.lang];
  const fmt = (m) => (m.role === "user" ? "LEARNER: " : "PARTNER: ") + m.content;
  const context = session.history.slice(1, from).map(fmt).join("\n");
  const review = reviewSlice.map(fmt).join("\n");
  const placeholder = addSys(isFinal ? "会話全体を添削しています…" : `ここまでの${learnerTurns}往復を添削しています…（会話は続けてOK）`);

  try {
    const res = await withFallbackRetry((fbp) => getClient().beta.messages.create({
      model: "claude-opus-5-5", max_tokens: 16000,
      output_config: { effort: "medium", format: { type: "json_schema", schema: FB_SCHEMA } },
      ...fbp,
      system: `You are an expert ${L.target} teacher for Japanese learners. You give clear, kind, practical feedback in Japanese on a learner's spoken turns in a role-play.
Learner level: ${LEVELS[session.level].name}. Scene: ${session.scene.en}
Rules:
- Review ONLY the LEARNER lines in the "TO REVIEW" section; earlier lines are context.
- The learner's lines are speech-recognition transcripts: ignore punctuation/capitalization and words that are clearly mis-recognized. You cannot hear actual pronunciation, so phrase pronunciation tips as things to be careful about, not as errors you heard.
- Prioritise what will most improve the learner's real conversations at this level: grammar errors, wrong or unnatural word choice, register/politeness, and more natural native expressions.
- ${session.lang === "zh" ? "For Chinese, always include pinyin with tone marks for corrected sentences, useful phrases, and tone tips (mention tone sandhi like 不/一/3rd-tone when relevant)." : "For English, leave pinyin fields as empty strings."}
- If a learner line was already good, don't invent problems; say so in good points.`,
      messages: [{ role: "user", content: `${context ? "EARLIER CONTEXT:\n" + context + "\n\n" : ""}TO REVIEW:\n${review}` }],
    }), "claude-opus-5-5");
    if (res.stop_reason === "refusal") throw new Error("添削を生成できませんでした");
    const textBlock = res.content.find((b) => b.type === "text");
    const fb = JSON.parse(textBlock.text);
    placeholder.remove();
    const card = renderFeedback(fb, { lang: session.lang, scene: session.scene.ja, level: session.level, turns: learnerTurns, final: isFinal });
    $("#log").append(card); scrollLog();
    saveNote(fb, { lang: session.lang, scene: session.scene.ja, level: session.level, at: new Date().toISOString() });
  } catch (e) {
    placeholder.textContent = "添削に失敗しました: " + explainError(e);
    session.fbFrom = Math.min(session.fbFrom, from); // retry next time
  }
}

function renderFeedback(fb, meta) {
  const c = el("div", "fb");
  const lang = meta.lang;
  c.append(el("h3", null, meta.final ? "📝 会話全体の振り返り" : `📝 ここまでの添削（${meta.turns}往復）`));
  if (meta.at) c.append(el("div", "meta", `${LANGS[lang].flag} ${meta.scene} ・ ${LEVELS[meta.level]?.name ?? ""} ・ ${new Date(meta.at).toLocaleString("ja-JP")}`));
  c.append(el("div", "summary", fb.summary_ja));
  if (fb.good_points_ja?.length) {
    c.append(el("h4", null, "👍 よかったところ"));
    const ul = el("ul"); fb.good_points_ja.forEach((g) => ul.append(el("li", null, g))); c.append(ul);
  }
  if (fb.corrections?.length) {
    c.append(el("h4", null, "✏️ 直すとよいところ"));
    fb.corrections.forEach((x) => {
      const d = el("div", "corr");
      d.innerHTML = `<span class="tag">${esc(x.category)}</span><span class="bad">${esc(x.you_said)}</span><br>
        → <span class="good">${esc(x.better)}</span> <button class="say">🔊</button>
        ${x.better_pinyin ? `<div class="py" style="color:#3a5bb8;font-size:13px">${esc(x.better_pinyin)}</div>` : ""}
        <div class="why">${esc(x.why_ja)}</div>`;
      d.querySelector(".say").onclick = () => { tts.stop(); tts.enqueue(x.better, lang); };
      c.append(d);
    });
  }
  if (fb.useful_phrases?.length) {
    c.append(el("h4", null, "💬 使える表現"));
    const ul = el("ul");
    fb.useful_phrases.forEach((p) => {
      const li = el("li");
      li.innerHTML = `<b>${esc(p.phrase)}</b> <button class="say">🔊</button>${p.pinyin ? `<br><span style="color:#3a5bb8;font-size:13px">${esc(p.pinyin)}</span>` : ""}<br><span class="why">${esc(p.ja)}</span>`;
      li.querySelector(".say").onclick = () => { tts.stop(); tts.enqueue(p.phrase, lang); };
      ul.append(li);
    });
    c.append(ul);
  }
  if (fb.pronunciation_tips?.length) {
    c.append(el("h4", null, lang === "zh" ? "🎵 声調・発音のポイント" : "🎵 発音のポイント"));
    const ul = el("ul");
    fb.pronunciation_tips.forEach((p) => {
      const li = el("li");
      li.innerHTML = `<b>${esc(p.word)}</b> <span style="color:#3a5bb8">${esc(p.reading)}</span> <button class="say">🔊</button><br><span class="why">${esc(p.tip_ja)}</span>`;
      li.querySelector(".say").onclick = () => { tts.stop(); tts.enqueue(p.word, lang); };
      ul.append(li);
    });
    c.append(ul);
  }
  return c;
}

function saveNote(fb, meta) {
  const notes = store.get("notes", []);
  notes.unshift({ fb, meta });
  store.set("notes", notes.slice(0, 60));
}
function renderNotes() {
  const list = $("#notesList"); list.innerHTML = "";
  const notes = store.get("notes", []);
  if (!notes.length) { list.append(el("div", "sys", "まだ添削はありません。会話をすると、ここにたまっていきます。")); return; }
  notes.forEach((n) => list.append(renderFeedback(n.fb, { ...n.meta, turns: "", final: true })));
  list.querySelectorAll("h3").forEach((h) => (h.textContent = "📝 添削"));
}

/* ================= Translation & hints (fast model) ================= */
async function translate(box, text, btn) {
  if (box.querySelector(".extra")) { box.querySelector(".extra").remove(); return; }
  btn.disabled = true; const label = btn.textContent; btn.textContent = "…";
  try {
    const zh = session.lang === "zh";
    const res = await getClient().messages.create({
      model: "claude-haiku-5-5", max_tokens: 2000,
      output_config: { effort: "low", format: { type: "json_schema", schema: {
        type: "object", additionalProperties: false, required: ["ja", "pinyin"],
        properties: { ja: { type: "string" }, pinyin: { type: "string" } } } } },
      messages: [{ role: "user", content: `Translate this ${zh ? "Chinese" : "English"} line into natural Japanese.${zh ? " Also give the full pinyin with tone marks." : " Set pinyin to an empty string."}\n\n${text}` }],
    });
    const r = JSON.parse(res.content.find((b) => b.type === "text").text);
    const ex = el("div", "extra");
    ex.innerHTML = (r.pinyin ? `<div class="py">${esc(r.pinyin)}</div>` : "") + `<div>${esc(r.ja)}</div>`;
    box.append(ex); box.classList.remove("blur"); scrollLog();
  } catch (e) { toast(explainError(e)); }
  btn.disabled = false; btn.textContent = label;
}

async function showHint() {
  if (!session || busy) return;
  const lastAi = [...session.history].reverse().find((m) => m.role === "assistant");
  if (!lastAi) return;
  const box = el("div", "hintbox", "💡 返し方の例を考えています…"); $("#log").append(box); scrollLog();
  try {
    const zh = session.lang === "zh";
    const convo = session.history.slice(1).slice(-8).map((m) => (m.role === "user" ? "Learner: " : "Partner: ") + m.content).join("\n");
    const res = await getClient().messages.create({
      model: "claude-haiku-5-5", max_tokens: 2000,
      output_config: { effort: "low", format: { type: "json_schema", schema: {
        type: "object", additionalProperties: false, required: ["options"],
        properties: { options: { type: "array", items: { type: "object", additionalProperties: false, required: ["text", "pinyin", "ja"],
          properties: { text: { type: "string" }, pinyin: { type: "string" }, ja: { type: "string" } } } } } } } },
      messages: [{ role: "user", content: `A Japanese learner (${LEVELS[session.level].name} level) is practicing ${zh ? "Mandarin Chinese" : "English"} in this role-play. Suggest 3 different natural replies the learner could say next, matching their level. ${zh ? "Give pinyin with tone marks." : "Set pinyin to an empty string."} Give a Japanese meaning for each.\n\n${convo}` }],
    });
    const r = JSON.parse(res.content.find((b) => b.type === "text").text);
    box.innerHTML = "<b>💡 こんなふうに返せます</b>";
    r.options.slice(0, 3).forEach((o) => {
      const d = el("div", "opt");
      d.innerHTML = `${esc(o.text)} <button class="say" style="border:none;background:none">🔊</button>${o.pinyin ? `<div class="ja" style="color:#3a5bb8">${esc(o.pinyin)}</div>` : ""}<div class="ja">${esc(o.ja)}</div>`;
      d.querySelector(".say").onclick = () => { tts.stop(); tts.enqueue(o.text, session.lang); };
      box.append(d);
    });
    scrollLog();
  } catch (e) { box.remove(); toast(explainError(e)); }
}

/* ================= Setup UI ================= */
function bindSeg(id, key, onChange) {
  const seg = $(id);
  seg.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("on", b.dataset.v === String(prefs[key]));
    b.onclick = () => { prefs[key] = b.dataset.v; store.set("prefs", prefs); seg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); onChange?.(); };
  });
}
function renderScenes() {
  const box = $("#sceneChips"); box.innerHTML = "";
  SCENES.forEach((s) => {
    const b = el("button", s.id === prefs.scene ? "on" : "", s.ja);
    b.onclick = () => { prefs.scene = s.id; store.set("prefs", prefs); $("#customScene").value = ""; renderScenes(); };
    box.append(b);
  });
}
function updateLevelHint() { $("#levelHint").textContent = LEVELS[prefs.level].hint; }

function fillVoiceSelects() {
  const fill = (sel, prefix, cur) => {
    if (!sel) return;
    sel.innerHTML = '<option value="">自動で選ぶ</option>';
    tts.voices.filter((v) => v.lang.toLowerCase().startsWith(prefix)).forEach((v) => {
      const o = el("option", null, `${v.name} (${v.lang})`); o.value = v.voiceURI; if (v.voiceURI === cur) o.selected = true; sel.append(o);
    });
  };
  fill($("#voiceEn"), "en", settings.voiceEn);
  fill($("#voiceZh"), "zh", settings.voiceZh);
}

function loadSettingsForm() {
  $("#apiKey").value = settings.apiKey;
  $("#model").value = settings.model;
  $("#rate").value = settings.rate; $("#rateVal").textContent = "×" + settings.rate;
  $("#enLocale").value = settings.enLocale;
  fillVoiceSelects();
}

function init() {
  bindSeg("#langSeg", "lang");
  bindSeg("#levelSeg", "level", updateLevelHint);
  bindSeg("#intervalSeg", "interval");
  renderScenes(); updateLevelHint();
  $("#customScene").addEventListener("input", () => { if ($("#customScene").value.trim()) { $("#sceneChips").querySelectorAll("button").forEach((b) => b.classList.remove("on")); } else renderScenes(); });
  if (!settings.apiKey) $("#setupWarn").textContent = "⚙️ 設定でClaude APIキーを入力すると始められます";
  if (!SR) $("#setupWarn").textContent += "（このブラウザは音声入力に未対応です。iPhoneはSafari、AndroidはChromeがおすすめです）";

  $("#startBtn").onclick = startSession;
  $("#openSettings").onclick = () => { loadSettingsForm(); show("settings"); };
  $("#openNotes").onclick = () => { renderNotes(); show("notes"); };
  document.querySelectorAll("[data-back]").forEach((b) => (b.onclick = () => show("setup")));
  $("#clearNotes").onclick = () => { if (confirm("復習ノートをすべて削除しますか？")) { store.set("notes", []); renderNotes(); } };

  $("#rate").oninput = () => ($("#rateVal").textContent = "×" + $("#rate").value);
  $("#testVoice").onclick = () => {
    const prev = { ...settings };
    settings.voiceEn = $("#voiceEn").value; settings.voiceZh = $("#voiceZh").value; settings.rate = Number($("#rate").value); settings.enLocale = $("#enLocale").value;
    tts.stop(); tts.enqueue("Hi! Nice to meet you. How was your day?", "en"); tts.enqueue("你好！很高兴认识你。你今天过得怎么样？", "zh");
    Object.assign(settings, { voiceEn: prev.voiceEn, voiceZh: prev.voiceZh, rate: prev.rate, enLocale: prev.enLocale });
  };
  $("#saveSettings").onclick = () => {
    Object.assign(settings, {
      apiKey: $("#apiKey").value.trim(), model: $("#model").value, rate: Number($("#rate").value),
      voiceEn: $("#voiceEn").value, voiceZh: $("#voiceZh").value, enLocale: $("#enLocale").value,
    });
    store.set("settings", settings);
    $("#setupWarn").textContent = settings.apiKey ? "" : "⚙️ 設定でClaude APIキーを入力すると始められます";
    toast("保存しました"); show("setup");
  };

  // chat controls
  $("#micBtn").onclick = () => {
    if (busy) return;
    if (listening) { stopListening(); return; }
    startListening(); // also interrupts TTS (barge-in)
  };
  $("#kbBtn").onclick = () => { $("#textForm").classList.toggle("hidden"); if (!$("#textForm").classList.contains("hidden")) $("#textInput").focus(); };
  $("#textForm").onsubmit = (e) => { e.preventDefault(); const v = $("#textInput").value.trim(); if (!v || busy) return; $("#textInput").value = ""; tts.stop(); sendUser(v); };
  $("#hintBtn").onclick = showHint;
  $("#handsFree").onchange = () => { prefs.handsFree = $("#handsFree").checked; store.set("prefs", prefs); };
  $("#showText").onchange = () => { prefs.showText = $("#showText").checked; store.set("prefs", prefs); };
  $("#endBtn").onclick = async () => { tts.stop(); stopListening(); await runFeedback(true); };
  $("#backBtn").onclick = () => {
    if (session && session.history.length > 2 && !confirm("会話を終了してトップに戻りますか？（添削済みの内容は復習ノートに残ります）")) return;
    tts.stop(); stopListening(); session = null; show("setup");
  };

  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
}
init();
