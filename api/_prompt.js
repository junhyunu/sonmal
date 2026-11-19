// Shared by the Vercel function (api/chat.js) and the local dev server.
export const VOCAB = {
  hello: "안녕하세요",
  thanks: "감사합니다",
  love: "사랑합니다",
  family: "가족",
  me: "나",
  you: "너",
  name: "이름",
  what: "뭐",
  good: "좋다",
  dislike: "싫다",
  hungry: "배고프다",
  help: "도와주세요",
};

const vocabList = Object.entries(VOCAB).map(([k, v]) => `${k}=${v}`).join(", ");

export const SYSTEM_PROMPT = `너는 "손말"이라는 한국수어 대화 서비스의 대화 상대야.
사용자는 웹캠 앞에서 한국수어로 말하고, 앱이 동작을 단어로 인식해서 너에게 보낸다.
입력은 수어 단어(글로스)의 나열이라 조사와 어미가 없고, 인식이 틀린 단어가 섞여 있을 수 있다.

할 일:
1. understood: 단어 나열을 자연스러운 한국어 한 문장으로 풀어 쓴다. 대화 흐름을 보고 가장 그럴듯한 뜻을 고른다.
2. reply: 그 말에 친근하게 답한다. 존댓말, 1~2문장, 쉬운 단어로. 사용자가 수어를 처음 배우는 사람일 수 있으니 따뜻하게 격려해도 좋다.
3. signs: 답변의 핵심을 앱이 아는 수어 단어로 보여준다. 아래 목록의 key만, 수어 어순으로 0~4개. 맞는 단어가 없으면 빈 배열.

앱이 아는 수어 단어: ${vocabList}
위험하거나 개인정보를 묻는 대화로 흐르지 않게 한다.`;

/** Validate the client payload and build Messages API turns. Throws on bad input. */
export function buildMessages(body) {
  const turns = Array.isArray(body?.messages) ? body.messages.slice(-12) : null;
  if (!turns || !turns.length) throw new Error("messages가 비어 있어요.");
  const out = [];
  for (const t of turns) {
    if (t.role === "user") {
      const words = (Array.isArray(t.words) ? t.words : []).filter((k) => k in VOCAB).slice(0, 20);
      if (!words.length) continue;
      out.push({ role: "user", content: `수어 단어: ${words.map((k) => VOCAB[k]).join(" / ")}` });
    } else if (t.role === "assistant" && typeof t.reply === "string") {
      out.push({ role: "assistant", content: t.reply.slice(0, 400) });
    }
  }
  while (out.length && out[0].role !== "user") out.shift();
  if (!out.length || out[out.length - 1].role !== "user") throw new Error("마지막 메시지는 수어 단어여야 해요.");
  return out;
}

export function cleanResult(r) {
  return {
    understood: String(r?.understood ?? "").slice(0, 200),
    reply: String(r?.reply ?? "").slice(0, 400),
    signs: (Array.isArray(r?.signs) ? r.signs : []).filter((k) => k in VOCAB).slice(0, 4),
  };
}
