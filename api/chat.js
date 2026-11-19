import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { SYSTEM_PROMPT, buildMessages, cleanResult } from "./_prompt.js";

const Reply = z.object({
  understood: z.string(),
  reply: z.string(),
  signs: z.array(z.string()),
});

const client = new Anthropic();

export async function POST(request) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json({ error: "서버에 AI 키가 아직 설정되지 않았어요. 관리자에게 알려 주세요." }, { status: 503 });
  }
  let messages;
  try {
    messages = buildMessages(await request.json());
  } catch (e) {
    return Response.json({ error: e.message }, { status: 400 });
  }
  try {
    const response = await client.messages.parse({
      model: "claude-sonnet-5-5",
      max_tokens: 2000,
      system: SYSTEM_PROMPT,
      messages,
      output_config: { effort: "low", format: zodOutputFormat(Reply) },
    });
    if (response.stop_reason === "refusal" || !response.parsed_output) {
      return Response.json({ error: "이 문장에는 답할 수 없어요. 다른 단어로 다시 보내 주세요." }, { status: 422 });
    }
    return Response.json(cleanResult(response.parsed_output));
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) {
      return Response.json({ error: "지금 요청이 많아요. 잠시 후 다시 보내 주세요." }, { status: 429 });
    }
    if (error instanceof Anthropic.AuthenticationError) {
      return Response.json({ error: "서버의 API 키 설정을 확인해 주세요." }, { status: 500 });
    }
    if (error instanceof Anthropic.APIError) {
      return Response.json({ error: `AI 서버 오류(${error.status})가 났어요. 다시 보내 주세요.` }, { status: 502 });
    }
    return Response.json({ error: "답변을 받지 못했어요. 네트워크를 확인하고 다시 보내 주세요." }, { status: 500 });
  }
}
