const MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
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
  } catch (e) {
    console.error(`[generateTags] AI.run failed: ${e?.message || e}`);
    throw e;
  }
  const responseValue = response?.response;
  // 如果 AI 直接返回了对象（非字符串），尝试从对象中提取
  if (responseValue && typeof responseValue === "object" && !Array.isArray(responseValue)) {
    const tags = Array.isArray(responseValue.tags) ? responseValue.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8) : [];
    if (tags.length) return tags;
  }
  const rawText = String(responseValue || "");
  console.log(`[generateTags] raw response: ${rawText}`);
  const tags = parseTags(rawText);
  if (!tags.length) throw new Error(`AI returned no valid tags, raw: "${rawText}"`);
  return tags;
}

function agreeToModel(env) {
  // ponytail: per-isolate promise; durable license state is owned by Cloudflare.
  licenseReady ||= env.AI.run(MODEL, { prompt: "agree" }).catch(() => null);
  return licenseReady;
}

function arrayBufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let binary = "";
  // ponytail: inputs are 720px thumbnails; chunk this if full-size files ever reach tagging.
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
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
