import Anthropic from "./anthropic-sdk.js";
import { createAvatar } from "./avatar.js";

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
  { id: "news", ja: "📰 時事ニュース", en: "" },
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
const prefs = Object.assign({ lang: "en", level: "intermediate", scene: "free", interval: "5", handsFree: false, showText: true, avatar: true }, store.get("prefs", {}));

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
    const want = lang === "zh" ? "zh-CN" : lang === "ja" ? "ja-JP" : settings.enLocale;
    const chosen = lang === "ja" ? null : this.voices.find((v) => v.voiceURI === (lang === "zh" ? settings.voiceZh : settings.voiceEn));
    if (chosen) return chosen;
    const cands = this.voices.filter((v) => v.lang.replace("_", "-").startsWith(want))
      .concat(this.voices.filter((v) => v.lang.startsWith(lang)));
    const score = (v) => (/premium|enhanced|natural|neural/i.test(v.name) ? 3 : 0) + (/Google|Samantha|Ava|Tingting|Ting-Ting|Lili|Yu-shu|Kyoko|O-ren/i.test(v.name) ? 2 : 0) + (v.localService ? 1 : 0);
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
    u.lang = v?.lang || (item.lang === "zh" ? "zh-CN" : item.lang === "ja" ? "ja-JP" : settings.enLocale);
    u.rate = item.lang === "ja" ? 1.05 : Number(settings.rate) || 1;
    u.onstart = () => avatar?.speak(item.t, item.lang, u.rate);
    u.onboundary = (e) => avatar?.boundary(e.charIndex);
    u.onend = u.onerror = () => { avatar?.endUtterance(); this.next(); };
    avatar?.speak(item.t, item.lang, u.rate); // re-synced in onstart when audio actually begins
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
const drive = { on: false, paused: false, errors: 0, pendingFb: [], wakeLock: null, lastAi: "" };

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
  let fatal = false, softErr = false;
  rec.onerror = (ev) => {
    if (ev.error === "no-speech" || ev.error === "aborted") softErr = true; else if (!["not-allowed", "service-not-allowed"].includes(ev.error)) drive.errors++;
    if (ev.error === "not-allowed" || ev.error === "service-not-allowed") { fatal = true; toast("マイクの使用が許可されていません。ブラウザの設定で許可してください"); }
    else if (ev.error === "no-speech") setStatus("聞き取れませんでした。もう一度タップしてください");
    else if (ev.error !== "aborted") setStatus("音声認識エラー: " + ev.error);
  };
  rec.onend = () => {
    listening = false; setMicState();
    const text = (finalText || $("#interim").textContent || "").trim();
    $("#interim").textContent = "";
    if (text) { drive.errors = 0; sendUser(text); return; }
    // Drive mode: nothing heard -> keep listening, without any tap.
    if (drive.on && session && !fatal && !busy && !tts.speaking) {
      if (drive.errors >= 5) { driveSay("マイクがうまく使えないため、ドライブモードを止めます。停車してから画面を確認してください。"); stopDrive(); return; }
      setTimeout(() => { if (drive.on && session && !listening && !busy && !tts.speaking) startListening(); }, softErr ? 250 : 1500);
    }
  };
  try { rec.start(); listening = true; setMicState(); setStatus(drive.paused ? "一時停止中（「resume」で再開）" : "聞いています… 話し終わったら自動で送信（タップでも送信）"); }
  catch (e) { listening = false; setMicState(); setStatus("マイクをタップして話してください"); }
}
function stopListening() { if (rec && listening) rec.stop(); }

function setStatus(s) { $("#status").textContent = s; const ds = $("#driveStatus"); if (ds) ds.textContent = drive.paused ? "⏸ 一時停止中" : listening ? "🎤 どうぞ話してください" : busy ? "💭 考え中…" : tts.speaking ? "🔊 話しています" : s; }
function setMicState() {
  const m = $("#micBtn"); if (!m) return;
  m.classList.toggle("listening", listening);
  m.classList.toggle("busy", busy && !listening);
  m.classList.toggle("speaking", tts.speaking && !listening && !busy);
  m.querySelector(".mic-icon").textContent = listening ? "■" : busy ? "…" : tts.speaking ? "🔊" : "🎤";
  avatar?.setState(listening ? "listening" : busy ? "thinking" : tts.speaking ? "speaking" : "idle");
  const di = $("#driveIcon");
  if (di) { di.textContent = drive.paused ? "⏸" : listening ? "🎤" : busy ? "💭" : tts.speaking ? "🔊" : "🚗"; di.className = "drive-icon" + (listening ? " listening" : ""); }
  setStatus($("#status").textContent);
}

/* ================= Session ================= */
let session = null;

function sceneText() {
  if (prefs.scene === "news" && newsSel) {
    const n = newsSel;
    return { ja: "📰 " + n.title_ja, news: n,
      en: `Chatting about a current news story, as a well-informed friend who has also read it.
NEWS (${n.source || "news"}, ${n.date || "recent"}): "${n.title_ja}"
Summary: ${n.brief_target || ""}
Japanese summary: ${n.summary_ja || ""}
Open by briefly introducing the story in simple words for the learner's level, then ask for their reaction. Discuss causes, effects, and how it relates to the learner's life or to Japan. Share light opinions and ask for theirs. Stick to the facts in the summary; if asked for details you don't know, say you're not sure rather than inventing them.` };
  }
  const custom = $("#customScene").value.trim();
  if (custom) return { ja: custom, en: `Scene requested by the learner (in Japanese): "${custom}". Play the most natural counterpart role for this scene.` };
  return SCENES.find((s) => s.id === prefs.scene) || SCENES[0];
}

function systemPrompt(s) {
  const L = LANGS[s.lang];
  return `You are a conversation partner in a speaking-practice app for a Japanese native speaker learning ${L.target}.

Your name is ${s.lang === "zh" ? "Lin (林)" : "Mia"}. The learner sees you as an animated character on screen; you are like a friendly native-speaker friend who keeps giving them chances to speak. If the scene gives you a role, play that role under this name.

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

function startSession(withDrive = false) {
  if (prefs.scene === "news" && !newsSel && !$("#customScene").value.trim()) { toast("話したいニュースを選んでください"); $("#newsPanel").scrollIntoView({ behavior: "smooth" }); return; }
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
  $("#showAvatar").checked = prefs.avatar;
  avatar.setLang(session.lang); avatar.setVisible(prefs.avatar);
  $("#avatarStage").classList.toggle("hidden", !prefs.avatar);
  $("#avatarName").textContent = avatar.name;
  $("#textForm").classList.toggle("hidden", !!SR);
  show("chat");
  if (!SR) addSys("このブラウザは音声認識に未対応のため、テキスト入力で会話します（返事は読み上げます）");
  if (scene.news) $("#log").append(newsCard(scene.news));
  if (withDrive && SR) startDrive(true); else aiTurn();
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
  if (drive.on && handleDriveCommand(text)) return;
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
    drive.lastAi = full;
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
    if (drive.on) {
      driveSay(e?.message === "NO_KEY" ? "APIキーが設定されていません。停車してから設定してください。" : "うまく通信できませんでした。もう一度話してください。");
      tts.onIdle = afterSpeech;
      if (session.history.length === 1) setTimeout(() => drive.on && aiTurn(), 4000);
    }
    return;
  }
  busy = false; setMicState();
  setStatus($("#handsFree").checked ? "聞き終わったら自動でマイクが入ります" : "マイクをタップして話してください");

  if (session.interval && session.sinceFb >= session.interval) runFeedback(false);
  tts.onIdle = afterSpeech;
  if (!tts.speaking) afterSpeech();
}

// Called whenever the speech queue empties after an AI turn.
function afterSpeech() {
  tts.onIdle = null;
  if (!session || busy || !$("#chat").classList.contains("active")) return;
  if (drive.on && drive.pendingFb.length) {
    const fb = drive.pendingFb.shift();
    speakFeedback(fb, false);
    tts.onIdle = afterSpeech;
    return;
  }
  if (drive.on || $("#handsFree").checked) startListening();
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
  if (!session) return null;
  const from = session.fbFrom;
  const reviewSlice = session.history.slice(from);
  const learnerTurns = reviewSlice.filter((m) => m.role === "user").length;
  session.sinceFb = 0; session.fbFrom = session.history.length;
  if (!learnerTurns) { if (isFinal) addSys("添削する発言がまだありません"); return null; }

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
    if (drive.on && !isFinal) drive.pendingFb.push(fb);
    return fb;
  } catch (e) {
    placeholder.textContent = "添削に失敗しました: " + explainError(e);
    session.fbFrom = Math.min(session.fbFrom, from); // retry next time
    return null;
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

/* ================= Drive mode (eyes-free, hands-free) ================= */
const CMDS = {
  en: { pause: /^(stop|pause)( please)?$/i, resume: /^(resume|continue|start( again)?|go on)( please)?$/i,
        repeat: /^(repeat|again|say (it|that) again|one more time|pardon|sorry)( please)?\??$/i, slow: /^(slow(er|ly)?|more slowly|slow down)( please)?$/i,
        feedback: /^(feedback|check|review|correct(ion|ions)?|how am i doing)( please)?\??$/i, end: /^(finish|end|quit|exit|goodbye drive)( please)?$/i },
  zh: { pause: /^(停|停止|暂停|停一下)/, resume: /^(继续|开始|恢复)/, repeat: /^(再说一遍|再说一次|重复|没听清|什么)/,
        slow: /^(慢一点|慢点|说慢一点)/, feedback: /^(纠错|点评|反馈|帮我纠正)/, end: /^(结束|退出|不练了)/ },
};
function driveSay(ja) { tts.enqueue(ja, "ja"); }

function handleDriveCommand(raw) {
  const t = raw.trim().replace(/[.!?。！？,，、]+$/g, "");
  const c = CMDS[session.lang];
  const is = (k) => c[k].test(t);
  if (drive.paused) {
    if (is("resume")) { drive.paused = false; $("#drivePause").textContent = "⏸ 一時停止"; driveSay("再開します。"); tts.enqueue(drive.lastAi, session.lang); tts.onIdle = afterSpeech; }
    else if (is("end")) endDrive();
    else { setTimeout(() => startListening(), 200); }
    return true;
  }
  if (is("pause")) {
    drive.paused = true;
    driveSay(session.lang === "zh" ? "一時停止します。再開するときは「继续」と言ってください。" : "一時停止します。再開するときは、レジューム、と言ってください。");
    tts.onIdle = () => { tts.onIdle = null; startListening(); };
    return true;
  }
  if (is("repeat")) { tts.enqueue(drive.lastAi, session.lang); tts.onIdle = afterSpeech; return true; }
  if (is("slow")) { const r = settings.rate; settings.rate = Math.max(0.5, r - 0.3); tts.enqueue(drive.lastAi, session.lang); settings.rate = r; tts.onIdle = afterSpeech; return true; }
  if (is("feedback")) {
    driveSay("ここまでを添削します。少し待ってください。");
    tts.onIdle = null;
    runFeedback(false).then(() => {
      const fb = drive.pendingFb.pop();
      if (fb) speakFeedback(fb, false); else driveSay("まだ添削する発言がありません。会話を続けましょう。");
      tts.onIdle = afterSpeech;
    });
    return true;
  }
  if (is("end")) { endDrive(); return true; }
  return false;
}

function speakFeedback(fb, isFinal) {
  const L = session?.lang || "en";
  driveSay(isFinal ? "今日の会話の振り返りです。" : "ここで添削です。");
  if (fb.summary_ja) driveSay(fb.summary_ja);
  (fb.corrections || []).slice(0, 3).forEach((x, i) => {
    driveSay(`${["ひとつめ", "ふたつめ", "みっつめ"][i]}。こう言うと良いです。`);
    tts.enqueue(x.better, L);
    if (x.why_ja) driveSay(x.why_ja);
    tts.enqueue(x.better, L);
  });
  const ph = (fb.useful_phrases || []).slice(0, 2);
  if (ph.length) { driveSay("使える表現です。"); ph.forEach((p) => { tts.enqueue(p.phrase, L); if (p.ja) driveSay(p.ja); }); }
  if (L === "zh" && fb.pronunciation_tips?.length) {
    driveSay("声調のポイントです。");
    fb.pronunciation_tips.slice(0, 2).forEach((p) => { tts.enqueue(p.word, L); if (p.tip_ja) driveSay(p.tip_ja); });
  }
  if (!isFinal) driveSay("では、会話に戻ります。");
}

async function keepScreenOn() {
  try { if ("wakeLock" in navigator && document.visibilityState === "visible") drive.wakeLock = await navigator.wakeLock.request("screen"); } catch {}
}
document.addEventListener("visibilitychange", () => { if (drive.on && document.visibilityState === "visible") keepScreenOn(); });

function startDrive(fresh) {
  drive.on = true; drive.paused = false; drive.errors = 0; drive.pendingFb = [];
  $("#driveOverlay").classList.remove("hidden");
  $("#driveCmds").textContent = session.lang === "zh"
    ? "声で操作：「再说一遍」もう一回 ／「慢一点」ゆっくり ／「纠错」添削 ／「暂停」一時停止 ／「结束」終了"
    : "声で操作：“repeat” もう一回 ／ “slowly” ゆっくり ／ “feedback” 添削 ／ “stop” 一時停止 ／ “finish” 終了";
  keepScreenOn();
  tts.stop();
  driveSay("ドライブモードです。画面は見ずに、声だけで会話できます。");
  if (fresh) { tts.onIdle = () => { tts.onIdle = null; aiTurn(); }; }
  else { tts.enqueue(drive.lastAi || "", session.lang); tts.onIdle = afterSpeech; }
  setMicState();
}
function stopDrive() {
  drive.on = false; drive.paused = false;
  $("#driveOverlay").classList.add("hidden");
  try { drive.wakeLock?.release(); } catch {}
  drive.wakeLock = null;
  setMicState();
}
async function endDrive() {
  try { rec?.abort(); } catch {}
  tts.stop();
  driveSay("おつかれさまでした。最後に添削をします。");
  const fb = await runFeedback(true);
  if (fb) speakFeedback(fb, true); else driveSay("添削はここまでで済んでいます。");
  driveSay("ドライブモードを終了します。");
  tts.onIdle = () => { tts.onIdle = null; };
  stopDrive();
}

/* ================= News topics (Claude web search / fetch) ================= */
const NEWS_CATS = [
  { id: "top", ja: "総合", en: "top general news" }, { id: "world", ja: "国際", en: "international news" },
  { id: "biz", ja: "経済", en: "business and economy" }, { id: "tech", ja: "IT・科学", en: "technology and science" },
  { id: "sports", ja: "スポーツ", en: "sports" }, { id: "ent", ja: "エンタメ", en: "entertainment and culture" },
  { id: "life", ja: "暮らし", en: "lifestyle, health, food and travel" },
];
let newsSel = null, newsItems = [], newsCat = "top";

function newsJsonSpec(lang, level) {
  const L = LANGS[lang];
  return `Output ONLY one JSON object and nothing else (no markdown fences, no commentary):
{"items":[{"title_ja":"Japanese headline","summary_ja":"2-sentence Japanese summary","brief_target":"4-6 sentence summary written in ${L.target} at a level suitable for a ${LEVELS[level].name} (${level}) learner","keywords":[{"word":"key ${L.target} word or phrase from the story","reading":"${lang === "zh" ? "pinyin with tone marks" : "empty string"}","ja":"Japanese meaning"}],"source":"outlet name","url":"article URL","date":"YYYY-MM-DD"}]}
Give 4 keywords per item.`;
}
function parseJsonLoose(text) {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("ニュースの形式を読み取れませんでした");
  return JSON.parse(text.slice(a, b + 1));
}
async function askWithWeb(prompt, tools) {
  const messages = [{ role: "user", content: prompt }];
  let res;
  for (let i = 0; i < 5; i++) {
    res = await withFallbackRetry((fb) => getClient().beta.messages.create({
      model: "claude-opus-5-5", max_tokens: 16000, output_config: { effort: "low" }, tools, messages, ...fb,
    }), "claude-opus-5-5");
    if (res.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: res.content }); // server tool loop hit its limit; let it continue
  }
  if (res.stop_reason === "refusal") throw new Error("ニュースを取得できませんでした");
  return res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
}

async function findNews() {
  const list = $("#newsList");
  const cat = NEWS_CATS.find((c) => c.id === newsCat);
  list.innerHTML = '<div class="sys">最新ニュースを探しています…（20〜40秒ほど）</div>';
  $("#findNews").disabled = true;
  try {
    const today = new Date().toLocaleDateString("sv-SE");
    const text = await askWithWeb(
      `Today is ${today} (Japan time). Use web search to find 5 notable news stories from the last 2 days in this category: ${cat.en}.
Prefer stories covered by Yahoo!ニュース Japan (news.yahoo.co.jp) and major outlets (NHK, Nikkei, Kyodo, Reuters, BBC, AP, Xinhua etc.). Pick stories that are good to chat about; skip graphic violence, disasters with many victims, and crime details.
${newsJsonSpec(prefs.lang, prefs.level)}`,
      [{ type: "web_search_20260209", name: "web_search", max_uses: 5, user_location: { type: "approximate", country: "JP", timezone: "Asia/Tokyo" } }]
    );
    newsItems = (parseJsonLoose(text).items || []).slice(0, 6);
    if (!newsItems.length) throw new Error("ニュースが見つかりませんでした");
    renderNewsList();
  } catch (e) { list.innerHTML = ""; toast(explainNewsError(e), 5000); }
  $("#findNews").disabled = false;
}

async function loadNewsUrl() {
  const url = $("#newsUrl").value.trim();
  if (!/^https?:\/\//.test(url)) { toast("https:// から始まる記事のURLを貼ってください"); return; }
  const list = $("#newsList");
  list.innerHTML = '<div class="sys">記事を読んでいます…</div>';
  try {
    const text = await askWithWeb(
      `Read this news article with web_fetch: ${url}
If it cannot be fetched (paywall, blocked), use web search to find the same story from another outlet. Produce exactly one item about this article.
${newsJsonSpec(prefs.lang, prefs.level)}`,
      [{ type: "web_fetch_20260209", name: "web_fetch", max_uses: 2 }, { type: "web_search_20260209", name: "web_search", max_uses: 3 }]
    );
    newsItems = (parseJsonLoose(text).items || []).slice(0, 1);
    if (!newsItems.length) throw new Error("記事を読めませんでした");
    if (!newsItems[0].url) newsItems[0].url = url;
    newsSel = newsItems[0];
    renderNewsList();
  } catch (e) { list.innerHTML = ""; toast(explainNewsError(e), 5000); }
}
function explainNewsError(e) {
  if (e instanceof Anthropic.BadRequestError && /web|tool|search|fetch/i.test(e.message || "")) return "ウェブ検索が使えないようです。Claude Consoleの設定でウェブ検索（Web search / Web fetch）を有効にしてください";
  return explainError(e);
}
function safeUrl(u) { return /^https?:\/\//.test(u || "") ? u : ""; }

function renderNewsList() {
  const list = $("#newsList"); list.innerHTML = "";
  newsItems.forEach((n) => {
    const d = el("div", "news-item" + (newsSel === n ? " on" : ""));
    d.innerHTML = `<div class="t">${esc(n.title_ja)}</div><div class="m">${esc(n.source)} ・ ${esc(n.date)}</div><div class="s">${esc(n.summary_ja)}</div>`;
    d.onclick = () => { newsSel = n; renderNewsList(); };
    list.append(d);
  });
  if (newsItems.length > 1) list.prepend(el("div", "hint", "話したいニュースをタップして選んでください"));
}
function newsCard(n) {
  const c = el("div", "news-card");
  const url = safeUrl(n.url);
  c.innerHTML = `<div class="t">📰 ${esc(n.title_ja)}</div><div>${esc(n.summary_ja)}</div>
    ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(n.source || "記事を開く")} ↗</a>` : ""}
    <div class="kw">${(n.keywords || []).map((k) => `<span><b>${esc(k.word)}</b>${k.reading ? " " + esc(k.reading) : ""} ＝ ${esc(k.ja)}</span>`).join("")}</div>`;
  return c;
}
function renderNewsCats() {
  const box = $("#newsCats"); box.innerHTML = "";
  NEWS_CATS.forEach((c) => {
    const b = el("button", c.id === newsCat ? "on" : "", c.ja);
    b.onclick = () => { newsCat = c.id; renderNewsCats(); };
    box.append(b);
  });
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
  $("#newsPanel").classList.toggle("hidden", prefs.scene !== "news" || !!$("#customScene").value.trim());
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

let avatar = null;
function init() {
  avatar = createAvatar($("#avatar"));
  bindSeg("#langSeg", "lang", () => { newsItems = []; newsSel = null; $("#newsList").innerHTML = ""; });
  bindSeg("#levelSeg", "level", updateLevelHint);
  bindSeg("#intervalSeg", "interval");
  renderScenes(); updateLevelHint(); renderNewsCats();
  $("#findNews").onclick = findNews;
  $("#loadUrl").onclick = loadNewsUrl;
  $("#customScene").addEventListener("input", () => { if ($("#customScene").value.trim()) { $("#sceneChips").querySelectorAll("button").forEach((b) => b.classList.remove("on")); $("#newsPanel").classList.add("hidden"); } else renderScenes(); });
  if (!settings.apiKey) $("#setupWarn").textContent = "⚙️ 設定でClaude APIキーを入力すると始められます";
  if (!SR) $("#setupWarn").textContent += "（このブラウザは音声入力に未対応です。iPhoneはSafari、AndroidはChromeがおすすめです）";

  $("#startBtn").onclick = () => startSession(false);
  $("#startDriveBtn").onclick = () => startSession(true);
  $("#driveBtn").onclick = () => { if (!session || !SR) return; stopListening(); startDrive(false); };
  $("#drivePause").onclick = () => {
    if (!drive.paused) { drive.paused = true; tts.stop(); try { rec?.abort(); } catch {} driveSay("一時停止します。"); tts.onIdle = () => { tts.onIdle = null; startListening(); }; $("#drivePause").textContent = "▶︎ 再開"; }
    else { drive.paused = false; $("#drivePause").textContent = "⏸ 一時停止"; tts.stop(); tts.enqueue(drive.lastAi, session.lang); tts.onIdle = afterSpeech; }
    setMicState();
  };
  $("#driveExit").onclick = () => { tts.stop(); try { rec?.abort(); } catch {} stopDrive(); setStatus("マイクをタップして話してください"); };
  $("#driveEnd").onclick = () => endDrive();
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
  $("#showAvatar").onchange = () => { prefs.avatar = $("#showAvatar").checked; store.set("prefs", prefs); avatar.setVisible(prefs.avatar); $("#avatarStage").classList.toggle("hidden", !prefs.avatar); };
  $("#showText").onchange = () => { prefs.showText = $("#showText").checked; store.set("prefs", prefs); };
  $("#endBtn").onclick = async () => { tts.stop(); stopListening(); await runFeedback(true); };
  $("#backBtn").onclick = () => {
    if (session && session.history.length > 2 && !confirm("会話を終了してトップに戻りますか？（添削済みの内容は復習ノートに残ります）")) return;
    tts.stop(); stopListening(); stopDrive(); session = null; show("setup");
  };

  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
}
init();
