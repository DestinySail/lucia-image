import { logError, logWarn } from "./log.js";

const MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
// 模型输出的脱敏预算：日志和错误里只允许出现这么长的前缀（D4）。
const RAW_PREVIEW_LIMIT = 200;
let licenseReady;

export async function generateTags(env, arrayBuffer, contentType = "image/jpeg") {
  if (!env.AI) throw new Error("AI binding not available");

  await agreeToModel(env);
  let response;
  try {
    response = await env.AI.run(MODEL, {
      messages: [
        { role: "system", content: "You are a JSON API. Output ONLY a valid JSON object. No markdown, no explanation, no code fences." },
        { role: "user", content: "为这张图片生成3到5个简短中文标签。只输出JSON对象，不要任何其他文字。\n格式示例: {\"tags\":[\"风景\",\"天空\",\"自然\"]}" },
      ],
      image: `data:${contentType};base64,${arrayBufferToBase64(arrayBuffer)}`,
      max_tokens: 512,
    });
  } catch (error) {
    logError("tag_generation_failed", { message: "AI.run failed", model: MODEL, error }, env);
    throw error;
  }
  const responseValue = response?.response;
  // 如果 AI 直接返回了对象（非字符串），尝试从对象中提取
  if (responseValue && typeof responseValue === "object" && !Array.isArray(responseValue)) {
    const tags = Array.isArray(responseValue.tags) ? responseValue.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8) : [];
    if (tags.length) return tags;
  }
  const rawText = String(responseValue || "");
  // D4: 模型原始输出只留长度 + 前 200 字符。整段输出既没用（解析失败才是重点）又可能很长。
  logWarn("tag_raw_response", {
    model: MODEL,
    length: rawText.length,
    preview: rawText.slice(0, RAW_PREVIEW_LIMIT),
  }, env);
  const tags = parseTags(rawText);
  if (!tags.length) {
    // 错误消息会经由调用方日志扩散，所以这里同样只带前缀。
    throw new Error(`AI returned no valid tags (length ${rawText.length}): "${rawText.slice(0, RAW_PREVIEW_LIMIT)}"`);
  }
  return tags;
}

function agreeToModel(env) {
  // ponytail: per-isolate promise; durable license state is owned by Cloudflare.
  licenseReady ||= env.AI.run(MODEL, { prompt: "agree" }).catch(() => null);
  return licenseReady;
}

export function arrayBufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(""));
}

function parseTags(text) {
  const str = String(text || "");
  if (!str) return [];

  // 尝试从文本中提取所有 "标签文本" 模式（兼容模型输出非纯 JSON 的情况）
  const allTags = new Set();
  for (const match of str.matchAll(/"tags"\s*:\s*\[([^\]]*)\]/g)) {
    for (const tag of match[1].matchAll(/"([^"]+)"/g)) {
      allTags.add(tag[1].trim());
    }
  }
  if (allTags.size) return Array.from(allTags).filter(Boolean).slice(0, 8);

  // 回退：尝试作为纯 JSON 解析
  try {
    const objectText = str.match(/\{[\s\S]*\}/)?.[0] || str;
    const data = JSON.parse(objectText);
    return Array.from(new Set((Array.isArray(data.tags) ? data.tags : [])
      .map((tag) => String(tag).trim())
      .filter(Boolean)))
      .slice(0, 8);
  } catch {
    return [];
  }
}
