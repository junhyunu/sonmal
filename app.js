import { FilesetResolver, HandLandmarker, PoseLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";
import { featurize, classify, activeRange, DOMINANT_LABEL } from "./recognizer.js";
import { SignPlayer, drawHand, palette } from "./player.js";

const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const CONF_MIN = 0.25;         // below this we ask instead of adding the word
const QUIET_FRAMES = 9;        // ~0.3s without raised hands ends a sign
const MAX_FRAMES = 180;        // ~6s cap per sign
const REST_Y = 1.45;
const MAX_SAMPLES_PER_WORD = 5;
const STORE_KEY = "sonmal.samples.v1";
const PREF_KEY = "sonmal.prefs.v1";
const DICT_URL = (no) => `https://sldict.korean.go.kr/front/sign/signContentsView.do?origin_no=${no}&top_category=CTE`;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

const $ = (id) => document.getElementById(id);
const els = {
  stage: $("stage"), video: $("video"), overlay: $("overlay"), cameraBtn: $("cameraBtn"), cameraError: $("cameraError"),
  statusText: $("statusText"), stageResult: $("stageResult"), listenBtn: $("listenBtn"), listenLabel: $("listenLabel"),
  tray: $("tray"), trayEmpty: $("trayEmpty"), clearBtn: $("clearBtn"), sendBtn: $("sendBtn"),
  suggest: $("suggest"), suggestLabel: $("suggestLabel"), suggestChips: $("suggestChips"), announcer: $("announcer"),
  thread: $("thread"), threadEmpty: $("threadEmpty"), resetChat: $("resetChat"), cards: $("cards"),
  sheet: $("sheet"), sheetTitle: $("sheetTitle"), sheetCanvas: $("sheetCanvas"), sheetClose: $("sheetClose"),
  sheetDesc: $("sheetDesc"), sheetAdd: $("sheetAdd"), sheetPractice: $("sheetPractice"), sheetDict: $("sheetDict"),
  coach: $("coach"), coachCanvas: $("coachCanvas"), coachWord: $("coachWord"), coachStatus: $("coachStatus"),
  coachSave: $("coachSave"), coachEnd: $("coachEnd"), leftHanded: $("leftHanded"), exportBtn: $("exportBtn"), sampleCount: $("sampleCount"),
};

// ---------- storage helpers (never required to work) ----------
const load = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

// ---------- data ----------
const SIGNS = await (await fetch("data/signs.json")).json();
const KEYS = Object.keys(SIGNS);
// Trim idle frames (hands down or not yet visible) from each example so playback starts on the sign.
for (const k of KEYS) {
  const c = SIGNS[k];
  const raised = (f) => !!f.p && f.h.some((h) => (h[0][1] - (f.p[3] + f.p[5]) / 2) / Math.max(Math.abs(f.p[2] - f.p[4]) * c.aspect, 0.05) < REST_Y);
  const r = activeRange(c.frames.map(raised));
  if (r) c.frames = c.frames.slice(Math.max(0, r[0] - 6), Math.min(c.frames.length, r[1] + 7));
}
const label = (k) => SIGNS[k]?.label ?? k;
let bundledSamples = {};
try { const r = await fetch("data/extra-samples.json"); if (r.ok) bundledSamples = await r.json(); } catch { /* optional */ }
let mySamples = load(STORE_KEY, {});
const prefs = load(PREF_KEY, { leftHanded: false });
els.leftHanded.checked = !!prefs.leftHanded;

let templates = [];
function buildTemplates() {
  templates = [];
  for (const k of KEYS) {
    const seq = featurize(SIGNS[k].frames, SIGNS[k].aspect);
    if (seq) templates.push({ key: k, seq });
  }
  for (const src of [bundledSamples, mySamples]) {
    for (const [k, list] of Object.entries(src)) {
      if (!SIGNS[k]) continue;
      for (const s of list) {
        const seq = featurize(s.frames, s.aspect, { leftHanded: !!s.lh });
        if (seq) templates.push({ key: k, seq });
      }
    }
  }
}
buildTemplates();

/** Classify a live buffer; tries the mirror image too, so either hand works. */
function recognize(frames, aspect) {
  const a = featurize(frames, aspect);
  const b = featurize(frames, aspect, { leftHanded: true });
  if (!a && !b) return null;
  const best = new Map();
  for (const seq of [a, b]) {
    if (!seq) continue;
    for (const r of classify(seq, templates)) {
      if (!best.has(r.key) || r.dist < best.get(r.key).dist) best.set(r.key, r);
    }
  }
  const ranked = [...best.values()].sort((x, y) => x.dist - y.dist);
  const d0 = ranked[0].dist, d1 = ranked[1]?.dist ?? d0 * 2;
  ranked[0].confidence = Math.round((0.6 * Math.max(0, 1 - d0 / 1.6) + 0.4 * Math.min(1, (d1 - d0) / (d0 + 1e-6))) * 100) / 100;
  return ranked;
}

// ---------- players ----------
const mirrorExamples = () => !els.leftHanded.checked;
const sheetPlayer = new SignPlayer(els.sheetCanvas);
const coachPlayer = new SignPlayer(els.coachCanvas);
const cardPlayers = new Map();

// ---------- word cards ----------
function sampleCount(k) { return (mySamples[k]?.length ?? 0); }
function renderCards() {
  els.cards.replaceChildren();
  for (const k of KEYS) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "card";
    btn.dataset.key = k;
    const n = sampleCount(k);
    if (n) btn.dataset.mine = "";
    btn.setAttribute("aria-label", `${label(k)} 예시 동작 보기${n ? `, 내 동작 ${n}개 저장됨` : ""}`);
    const cv = document.createElement("canvas");
    cv.setAttribute("aria-hidden", "true");
    const lab = document.createElement("span");
    lab.className = "card-label";
    const strong = document.createElement("strong");
    strong.textContent = label(k);
    const small = document.createElement("small");
    small.textContent = n ? `내 동작 ${n}` : "예시 보기";
    lab.append(strong, small);
    btn.append(cv, lab);
    li.append(btn);
    els.cards.append(li);
    const pl = new SignPlayer(cv);
    cardPlayers.set(k, pl);
    const animate = () => { if (!reducedMotion.matches) { pl.mirror = mirrorExamples(); pl.play(SIGNS[k], { loop: true }); } };
    const rest = () => { pl.mirror = mirrorExamples(); pl.still(SIGNS[k]); };
    btn.addEventListener("pointerenter", animate);
    btn.addEventListener("focus", animate);
    btn.addEventListener("pointerleave", rest);
    btn.addEventListener("blur", rest);
    btn.addEventListener("click", () => openSheet(k));
  }
  requestAnimationFrame(redrawStills);
  const total = Object.values(mySamples).reduce((a, l) => a + l.length, 0);
  els.sampleCount.textContent = total ? `저장된 내 동작 ${total}개` : "";
  els.exportBtn.hidden = !total;
}
function redrawStills() {
  for (const [k, pl] of cardPlayers) if (!pl.playing) { pl.mirror = mirrorExamples(); pl.still(SIGNS[k]); }
}
new ResizeObserver(() => redrawStills()).observe(els.cards);

// ---------- sheet ----------
let sheetKey = null;
// The dictionary numbers fingers (1지 = 검지 … 5지 = 엄지). Replace with names people know.
const FINGER = { 1: "검지", 2: "중지", 3: "약지", 4: "새끼손가락", 5: "엄지" };
const plainDesc = (s = "") => s.replace(/(\d(?:·\d)*)지/g, (_, nums) => nums.split("·").map((n) => FINGER[n] ?? `${n}지`).join("·"));
function playSheet() {
  sheetPlayer.mirror = mirrorExamples();
  sheetPlayer.speed = Number(document.querySelector('input[name="speed"]:checked').value);
  if (reducedMotion.matches) sheetPlayer.play(SIGNS[sheetKey]);
  else sheetPlayer.play(SIGNS[sheetKey], { loop: true });
}
function openSheet(k) {
  sheetKey = k;
  els.sheetTitle.textContent = label(k);
  els.sheetDesc.textContent = plainDesc(SIGNS[k].desc) || "설명이 없어요. 사전 영상을 확인해 주세요.";
  els.sheetDict.href = DICT_URL(SIGNS[k].origin_no);
  els.sheet.showModal();
  requestAnimationFrame(playSheet);
}
els.sheet.addEventListener("close", () => sheetPlayer.stop());
els.sheetClose.addEventListener("click", () => els.sheet.close());
els.sheet.addEventListener("click", (e) => { if (e.target === els.sheet) els.sheet.close(); });
els.sheetCanvas.addEventListener("click", playSheet);
document.querySelectorAll('input[name="speed"]').forEach((r) => r.addEventListener("change", playSheet));
els.sheetAdd.addEventListener("click", () => { addWord(sheetKey); els.sheet.close(); announce(`${label(sheetKey)}를 보낼 단어에 넣었어요.`); });
els.sheetPractice.addEventListener("click", async () => {
  const k = sheetKey;
  els.sheet.close();
  await startPractice(k);
});

// ---------- tray ----------
let tray = [];            // [{id, key}]
let lastRecognizedId = null;
let nextId = 1;
const X_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
function addWord(key, { recognized = false } = {}) {
  const item = { id: nextId++, key };
  tray.push(item);
  if (recognized) lastRecognizedId = item.id;
  renderTray();
  return item;
}
function renderTray() {
  els.tray.replaceChildren(...tray.map((it) => {
    const li = document.createElement("li");
    li.className = "chip";
    li.textContent = label(it.key);
    const rm = document.createElement("button");
    rm.type = "button";
    rm.innerHTML = X_ICON;
    rm.setAttribute("aria-label", `${label(it.key)} 빼기`);
    rm.addEventListener("click", () => {
      tray = tray.filter((t) => t.id !== it.id);
      if (lastRecognizedId === it.id) { lastRecognizedId = null; hideSuggest(); }
      renderTray();
      els.listenBtn.focus();
    });
    li.append(rm);
    return li;
  }));
  const empty = !tray.length;
  els.trayEmpty.hidden = !empty;
  els.clearBtn.disabled = empty;
  els.sendBtn.disabled = empty || sending;
}
els.clearBtn.addEventListener("click", () => { tray = []; lastRecognizedId = null; hideSuggest(); renderTray(); });

function showSuggest(text, keys, onPick) {
  if (!keys.length) return hideSuggest();
  els.suggestLabel.textContent = text;
  els.suggestChips.replaceChildren(...keys.map((k) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label(k);
    b.addEventListener("click", () => { onPick(k); hideSuggest(); });
    return b;
  }));
  els.suggest.hidden = false;
}
function hideSuggest() { els.suggest.hidden = true; els.suggestChips.replaceChildren(); }

function announce(msg) { els.announcer.textContent = ""; setTimeout(() => (els.announcer.textContent = msg), 30); }

let resultTimer = 0;
function flashResult(text, unsure = false) {
  els.stageResult.textContent = text;
  els.stageResult.classList.toggle("unsure", unsure);
  els.stageResult.classList.add("show");
  clearTimeout(resultTimer);
  resultTimer = setTimeout(() => els.stageResult.classList.remove("show"), 2200);
}

// ---------- camera + landmarkers ----------
let handLm = null, poseLm = null, stream = null, rafId = 0, lastVideoTime = -1;
let listening = false;
let practiceKey = null;

async function createLandmarkers() {
  const fileset = await FilesetResolver.forVisionTasks(WASM);
  const make = async (delegate) => Promise.all([
    HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: "models/hand_landmarker.task", delegate },
      runningMode: "VIDEO", numHands: 2, minHandDetectionConfidence: 0.4, minHandPresenceConfidence: 0.4, minTrackingConfidence: 0.4,
    }),
    PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: "models/pose_landmarker_lite.task", delegate }, runningMode: "VIDEO",
    }),
  ]);
  try { [handLm, poseLm] = await make("GPU"); } catch { [handLm, poseLm] = await make("CPU"); }
}

function setStageState(s) {
  els.stage.dataset.state = s;
  els.statusText.textContent = { off: "꺼짐", ready: "멈춤", listening: "손을 올려 수어를 해 주세요", signing: "보고 있어요…" }[s] ?? s;
}

async function startCamera() {
  if (stream) return true;
  els.cameraError.hidden = true;
  els.cameraBtn.disabled = true;
  els.cameraBtn.textContent = "준비하는 중…";
  try {
    const [s] = await Promise.all([
      navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 720 } }, audio: false }),
      handLm ? null : createLandmarkers(),
    ]);
    stream = s;
    els.video.srcObject = stream;
    await els.video.play();
    setStageState("ready");
    els.listenBtn.disabled = false;
    $("hintOff").hidden = true;
    $("hintOn").hidden = false;
    rafId = requestAnimationFrame(loop);
    return true;
  } catch (e) {
    const msg = e?.name === "NotAllowedError"
      ? "카메라 권한이 꺼져 있어요. 주소창의 자물쇠 아이콘에서 카메라를 허용한 뒤 다시 눌러 주세요."
      : e?.name === "NotFoundError" || e?.name === "OverconstrainedError"
        ? "연결된 카메라를 찾지 못했어요. 카메라를 연결한 뒤 다시 눌러 주세요."
        : e?.name === "NotReadableError"
          ? "다른 앱이 카메라를 쓰고 있어요. 그 앱을 닫고 다시 눌러 주세요."
          : "인식 모델을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.";
    els.cameraError.textContent = msg;
    els.cameraError.hidden = false;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    return false;
  } finally {
    els.cameraBtn.disabled = false;
    els.cameraBtn.textContent = "카메라 켜기";
  }
}
els.cameraBtn.addEventListener("click", async () => { if (await startCamera()) setListening(true); });

function setListening(on) {
  if (on && !stream) return;
  listening = on;
  seg.reset();
  els.listenBtn.setAttribute("aria-pressed", String(on));
  els.listenLabel.textContent = on ? "멈추기" : "수어 시작";
  setStageState(on ? "listening" : stream ? "ready" : "off");
}
els.listenBtn.addEventListener("click", () => setListening(!listening));
document.addEventListener("keydown", (e) => {
  if (e.code !== "Space" || e.repeat || els.sheet.open) return;
  const t = e.target;
  if (t.closest?.("button, a, input, textarea, select, [contenteditable]")) return;
  if (!stream) return;
  e.preventDefault();
  setListening(!listening);
});

// ---------- per-frame processing ----------
let bodyRef = null;
function toFrame(hr, pr) {
  let p = null;
  if (pr.landmarks?.length) {
    const L = pr.landmarks[0];
    p = [0, 11, 12, 13, 14, 15, 16].flatMap((i) => [L[i].x, L[i].y]);
  }
  return {
    p,
    h: hr.landmarks.map((lm) => lm.map((pt) => [pt.x, pt.y])),
    s: (hr.handedness ?? hr.handednesses ?? []).map((c) => (c[0]?.categoryName ?? "Right")[0]),
  };
}
function isActive(frame, aspect) {
  if (!frame.h.length) return false;
  if (frame.p) {
    const sc = Math.max(Math.abs(frame.p[2] - frame.p[4]) * aspect, 0.05);
    bodyRef = { cy: (frame.p[3] + frame.p[5]) / 2, sc };
  }
  if (!bodyRef) return true;
  return frame.h.some((h) => (h[0][1] - bodyRef.cy) / bodyRef.sc < REST_Y);
}

const seg = {
  state: "idle", buf: [], pre: [], quiet: 0,
  reset() { this.state = "idle"; this.buf = []; this.pre = []; this.quiet = 0; },
  push(frame, aspect) {
    const active = isActive(frame, aspect);
    if (this.state === "idle") {
      this.pre.push(frame);
      if (this.pre.length > 4) this.pre.shift();
      if (active) { this.state = "rec"; this.buf = [...this.pre]; this.quiet = 0; setStageState("signing"); }
      return;
    }
    this.buf.push(frame);
    this.quiet = active ? 0 : this.quiet + 1;
    if (this.quiet >= QUIET_FRAMES || this.buf.length >= MAX_FRAMES) {
      const buf = this.buf;
      this.reset();
      if (listening) setStageState("listening");
      onSegment(buf, aspect);
    }
  },
};

function drawOverlay(frame) {
  const c = els.overlay, v = els.video;
  if (c.width !== v.videoWidth || c.height !== v.videoHeight) { c.width = v.videoWidth; c.height = v.videoHeight; }
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, c.width, c.height);
  const pal = palette();
  const main = els.leftHanded.checked ? "L" : DOMINANT_LABEL;
  frame.h.forEach((h, i) => {
    const color = frame.s[i] === main ? pal.main : pal.other;
    drawHand(ctx, h.map(([x, y]) => [x * c.width, y * c.height]), color, Math.max(3, c.width / 220));
  });
}

function loop() {
  const v = els.video;
  if (v.readyState >= 2 && v.currentTime !== lastVideoTime && handLm) {
    lastVideoTime = v.currentTime;
    const ts = performance.now();
    const frame = toFrame(handLm.detectForVideo(v, ts), poseLm.detectForVideo(v, ts));
    drawOverlay(frame);
    if (listening) seg.push(frame, v.videoWidth / v.videoHeight);
  }
  rafId = requestAnimationFrame(loop);
}

// ---------- results ----------
let lastPracticeBuf = null;
function onSegment(buf, aspect) {
  if (buf.length < 8) return;
  const ranked = recognize(buf, aspect);
  if (!ranked) return;
  const top = ranked[0];
  if (practiceKey) return onPracticeResult(ranked, buf, aspect);

  if (top.confidence >= CONF_MIN) {
    addWord(top.key, { recognized: true });
    flashResult(label(top.key));
    announce(`${label(top.key)}(으)로 알아들었어요.`);
    const alts = ranked.slice(1, 4).map((r) => r.key);
    showSuggest("다른 단어였나요?", alts, (k) => {
      const it = tray.find((t) => t.id === lastRecognizedId);
      if (it) { it.key = k; renderTray(); announce(`${label(k)}(으)로 바꿨어요.`); }
    });
  } else {
    flashResult("잘 못 알아봤어요. 다시 해 볼까요?", true);
    announce("잘 못 알아봤어요. 비슷한 단어 중에서 고를 수 있어요.");
    showSuggest("이 중에 있나요?", ranked.slice(0, 3).map((r) => r.key), (k) => { addWord(k); announce(`${label(k)}를 넣었어요.`); });
  }
}

// ---------- practice ----------
async function startPractice(k) {
  if (!stream && !(await startCamera())) { els.stage.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
  practiceKey = k;
  lastPracticeBuf = null;
  els.coachWord.textContent = label(k);
  els.coachStatus.textContent = "예시를 보고 따라 한 뒤 손을 내려 주세요.";
  els.coachStatus.classList.remove("ok");
  els.coachSave.hidden = true;
  els.coach.hidden = false;
  coachPlayer.mirror = mirrorExamples();
  if (reducedMotion.matches) coachPlayer.still(SIGNS[k]); else coachPlayer.play(SIGNS[k], { loop: true });
  hideSuggest();
  setListening(true);
  els.stage.scrollIntoView({ behavior: reducedMotion.matches ? "auto" : "smooth", block: "center" });
  els.coachEnd.focus({ preventScroll: true });
}
function endPractice() {
  practiceKey = null;
  coachPlayer.stop();
  els.coach.hidden = true;
  els.listenBtn.focus();
}
els.coachEnd.addEventListener("click", endPractice);

function onPracticeResult(ranked, buf, aspect) {
  const top = ranked[0];
  lastPracticeBuf = { buf, aspect };
  const ok = top.key === practiceKey;
  els.coachStatus.classList.toggle("ok", ok);
  els.coachStatus.textContent = ok
    ? `맞았어요! ${label(practiceKey)}(으)로 알아들었어요.`
    : `${label(top.key)}(으)로 알아들었어요. 다시 해 보거나, 방금 동작을 ${label(practiceKey)}(으)로 기억해 두세요.`;
  els.coachSave.hidden = false;
  els.coachSave.textContent = ok ? "이 동작도 기억하기" : "이 동작으로 기억하기";
  flashResult(ok ? `${label(practiceKey)} ✓` : label(top.key), !ok);
}
els.coachSave.addEventListener("click", () => {
  if (!lastPracticeBuf || !practiceKey) return;
  const r4 = (v) => Math.round(v * 10000) / 10000;
  const frames = lastPracticeBuf.buf.map((f) => ({ p: f.p && f.p.map(r4), h: f.h.map((h) => h.map(([x, y]) => [r4(x), r4(y)])), s: f.s }));
  const list = (mySamples[practiceKey] ||= []);
  list.push({ aspect: lastPracticeBuf.aspect, lh: false, frames });
  while (list.length > MAX_SAMPLES_PER_WORD) list.shift();
  const stored = save(STORE_KEY, mySamples);
  buildTemplates();
  renderCards();
  lastPracticeBuf = null;
  els.coachSave.hidden = true;
  els.coachStatus.classList.add("ok");
  els.coachStatus.textContent = stored
    ? `기억했어요. 이제 이 동작도 ${label(practiceKey)}(으)로 알아들어요.`
    : `이번 방문 동안 기억할게요. 브라우저 저장소가 막혀 있어 새로고침하면 사라져요.`;
});

// ---------- chat ----------
let history = [];  // [{role:'user', words}] | [{role:'assistant', reply, understood, signs}]
let sending = false;

function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
function scrollThread() { els.thread.scrollTo({ top: els.thread.scrollHeight, behavior: reducedMotion.matches ? "auto" : "smooth" }); }

function renderUser(words) {
  const li = el("li", "msg msg-user");
  li.append(el("div", "bubble", words.map(label).join("  ·  ")));
  els.thread.append(li);
  return li;
}
function renderAI(res) {
  const li = el("li", "msg msg-ai");
  const bubble = el("div", "bubble", res.reply);
  li.append(bubble);
  if (res.signs?.length) {
    const box = el("div", "sign-reply");
    const cv = el("canvas");
    cv.setAttribute("role", "img");
    cv.setAttribute("aria-label", `수어 답변: ${res.signs.map(label).join(", ")}`);
    const side = el("div", "sign-reply-side");
    const words = el("div", "sign-words");
    const spans = res.signs.map((k) => el("span", null, label(k)));
    words.append(...spans);
    const again = el("button", "btn btn-small btn-secondary", "수어로 다시 보기");
    again.type = "button";
    side.append(words, again);
    box.append(cv, side);
    li.append(box);
    const pl = new SignPlayer(cv);
    const play = () => {
      pl.mirror = mirrorExamples();
      pl.play(res.signs.map((k) => SIGNS[k]), {
        onWord: (i) => spans.forEach((s, j) => s.classList.toggle("on", i === j)),
        onEnd: () => spans.forEach((s) => s.classList.remove("on")),
      });
    };
    again.addEventListener("click", play);
    requestAnimationFrame(() => (reducedMotion.matches ? pl.still(SIGNS[res.signs[0]]) : play()));
  }
  els.thread.append(li);
}
function renderUnderstood(userLi, text) {
  if (!text) return;
  const p = el("p", "understood");
  p.append("AI가 이해한 뜻: ");
  p.append(el("q", null, text));
  userLi.append(p);
}

async function send(words) {
  if (sending || !words.length) return;
  sending = true;
  els.threadEmpty.hidden = true;
  els.resetChat.hidden = false;
  const userLi = renderUser(words);
  history.push({ role: "user", words });
  const typing = el("li", "msg msg-ai");
  const dots = el("div", "typing");
  dots.setAttribute("aria-label", "AI가 답을 쓰는 중");
  dots.append(el("i"), el("i"), el("i"));
  typing.append(dots);
  els.thread.append(typing);
  scrollThread();
  renderTray();
  try {
    const r = await fetch("api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: history }) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.error) throw new Error(data.error || `서버 오류(${r.status})가 났어요.`);
    typing.remove();
    history.push({ role: "assistant", ...data });
    renderUnderstood(userLi, data.understood);
    renderAI(data);
    announce(`AI 답변: ${data.reply}`);
    // On one-column layouts the chat sits below the composer: bring the reply into view.
    if (matchMedia("(max-width: 760px)").matches) {
      els.thread.lastElementChild?.scrollIntoView({ behavior: reducedMotion.matches ? "auto" : "smooth", block: "nearest" });
    }
  } catch (e) {
    typing.remove();
    history.pop();
    userLi.remove();
    const li = el("li", "msg msg-ai msg-error");
    li.append(el("div", "bubble", e.message || "답변을 받지 못했어요."));
    const retry = el("button", "btn btn-small btn-secondary", "다시 보내기");
    retry.type = "button";
    retry.addEventListener("click", () => { li.remove(); send(words); });
    li.append(retry);
    els.thread.append(li);
    announce(e.message);
  } finally {
    sending = false;
    renderTray();
    scrollThread();
  }
}
els.sendBtn.addEventListener("click", () => {
  const words = tray.map((t) => t.key);
  tray = []; lastRecognizedId = null; hideSuggest();
  send(words);
});
els.resetChat.addEventListener("click", () => {
  history = [];
  els.thread.querySelectorAll(".msg").forEach((n) => n.remove());
  els.threadEmpty.hidden = false;
  els.resetChat.hidden = true;
});

// ---------- prefs + export ----------
const themeBtn = $("themeBtn");
function applyTheme(dark) {
  if (dark) document.documentElement.dataset.theme = "dark";
  else delete document.documentElement.dataset.theme;
  themeBtn.setAttribute("aria-pressed", String(dark));
  themeBtn.title = dark ? "라이트 모드로 바꾸기" : "다크 모드로 바꾸기";
  redrawStills();
}
applyTheme(prefs.theme === "dark");
themeBtn.addEventListener("click", () => {
  prefs.theme = prefs.theme === "dark" ? "light" : "dark";
  save(PREF_KEY, prefs);
  applyTheme(prefs.theme === "dark");
});
els.leftHanded.addEventListener("change", () => {
  prefs.leftHanded = els.leftHanded.checked;
  save(PREF_KEY, prefs);
  redrawStills();
  if (practiceKey && !reducedMotion.matches) { coachPlayer.mirror = mirrorExamples(); coachPlayer.play(SIGNS[practiceKey], { loop: true }); }
});
els.exportBtn.addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(mySamples)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "extra-samples.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

renderCards();
renderTray();
setStageState("off");
