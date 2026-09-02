import Anthropic from "@anthropic-ai/sdk";
import { env } from "./env.ts";
import { listOllamaModels, matchModelName, type OllamaModelInfo } from "./llm.ts";
import type { ProductSpec } from "./detailPage.ts";

/**
 * 상세페이지 이미지에서 제품 사양을 추출한다.
 *
 * 🔴 이 모듈이 AI 상품 등록기의 핵심이다.
 * 실측(RESEARCH §2.0.4): 도매매 API 는 모델명을 `상세페이지 참조` 로만 주고
 * 브랜드·KC인증·규격을 아예 주지 않는다. 그 값들은 **이미지 안에** 있다.
 *
 * 비전 모델은 설정 화면의 OLLAMA_VISION_MODEL을 우선 사용하고, 없으면 Ollama 설치
 * 목록에서 vision capability 를 가진 로컬 모델을 자동으로 고른다(resolveVisionModel).
 * 로컬 경로가 실패하면 Claude 키가 있을 때만 폴백한다.
 */

const ollamaBase = () =>
  (env().OLLAMA_BASE_URL || process.env.OLLAMA_HOST || "http://127.0.0.1:11434").replace(/\/+$/, "");

/** 이름만으로 비전 계열임을 아는 관용 패턴 — capabilities 를 안 주는 구버전 Ollama 폴백 */
const VISION_NAME_HINT = /vl|vision|llava|minicpm|moondream|bakllava|gemma3(?![\w-]*text)/i;

/**
 * 🔴 비전 모델 자동 감지 — 이름 하드코딩 금지.
 * 실사고(2026-08-26): 기본값 'qwen3.5:9b' 가 설치 목록에 없어 비전 추출이 전면 실패했는데,
 * 실제로는 qwen3-vl:8b(vision capability)가 깔려 있었다. 설정값이 있으면 그것만 믿고,
 * 없으면 /api/tags 의 capabilities 로 비전 가능한 **로컬** 모델을 우선 고른다.
 */
export async function resolveVisionModel(): Promise<
  { ok: true; model: string } | { ok: false; reason: string }
> {
  let infos: OllamaModelInfo[];
  try {
    infos = await listOllamaModels();
  } catch (e) {
    return {
      ok: false,
      reason: `Ollama 연결 실패(${ollamaBase()}) — ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  const configured = (env().OLLAMA_VISION_MODEL || "").trim();
  if (configured) {
    const hit = infos.find((m) => matchModelName(m.name, configured));
    if (hit) return { ok: true, model: hit.name };
    return {
      ok: false,
      reason: `설정한 비전 모델 '${configured}'이 Ollama에 없습니다 (설치됨: ${
        infos.map((m) => m.name).join(", ") || "없음"
      })`,
    };
  }
  const visionCapable = infos.filter(
    (m) =>
      m.capabilities.includes("vision") ||
      (m.capabilities.length === 0 && VISION_NAME_HINT.test(m.name)),
  );
  // 로컬 가중치 우선, 그중에서도 이름이 비전 전용(vl/llava…)인 것을 먼저
  const ranked = [...visionCapable].sort(
    (a, b) =>
      Number(a.remote) - Number(b.remote) ||
      Number(VISION_NAME_HINT.test(b.name)) - Number(VISION_NAME_HINT.test(a.name)),
  );
  const picked = ranked[0];
  if (!picked) {
    return {
      ok: false,
      reason: `비전 가능한 Ollama 모델이 없습니다 (설치됨: ${
        infos.map((m) => m.name).join(", ") || "없음"
      }) — 설정에서 OLLAMA_VISION_MODEL 을 지정하거나 'ollama pull qwen3-vl:8b' 로 받으십시오`,
    };
  }
  return { ok: true, model: picked.name };
}

const TABLE_PROMPT =
  "이 이미지는 한국 제품 상세페이지입니다. '제품 사양' 표가 있으면 그 표 오른쪽 칸에 " +
  "실제로 적힌 값만 읽으세요. 라벨(항목명)을 값으로 쓰지 마세요. 읽은 값만 JSON으로 출력하세요.";

const KC_PROMPT =
  "이미지에서 KC 마크 옆의 '전파안전인증번호' 또는 '안전인증번호'를 찾아 정확히 읽어주세요. " +
  "영문·숫자·하이픈을 그대로. 값만 답하고 없으면 '없음'이라고만 답하세요.";

const BRAND_PROMPT =
  "이 상품 상세페이지 상단의 브랜드 로고에 적힌 영문 브랜드명을 읽어주세요. " +
  "값만 답하고 없으면 '없음'이라고만 답하세요.";

export interface VisionResult {
  spec: ProductSpec;
  summary?: string;
  highlights?: string[];
  /** 못 찾은 필수 필드 — 사람이 채워야 할 목록 */
  missing: string[];
  /** 어느 엔진이 읽었는지 */
  engine: "local" | "claude";
  model: string;
}

export type VisionOutcome =
  | { ok: true; data: VisionResult }
  | { ok: false; reason: string };

const REQUIRED = ["modelNo", "brand"] as const;

// --- 공통 -------------------------------------------------------------------

/**
 * 🔴 긴 상세 이미지는 **조각내서** 준다.
 * 실측: 원본(15,379px 세로)을 통째로 주면 하단 '제품 사양' 표를 못 읽는다.
 *       하단을 크롭해 확대하면 9/9 로 정확히 읽는다.
 * → 세로가 아주 길면 아래쪽부터 겹치게 잘라 여러 장으로 만든다(사양표는 보통 하단).
 */
async function toTiles(url: string, maxTiles = 3): Promise<string[]> {
  let buf: Buffer;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      cache: "no-store",
    });
    if (!res.ok) return [];
    buf = Buffer.from(await res.arrayBuffer());
  } catch {
    return [];
  }

  try {
    const sharp = (await import("sharp")).default;
    const meta = await sharp(buf).metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    // 가로 대비 세로가 3배 이상이면 세로로 긴 상세 이미지로 본다
    if (!w || !h || h < w * 3) {
      return [buf.toString("base64")];
    }

    const sliceH = Math.min(Math.round(w * 2.2), h); // 대략 정사각~2배 비율 조각
    const tiles: string[] = [];
    for (let i = 0; i < maxTiles; i++) {
      const bottom = h - i * Math.round(sliceH * 0.85); // 15% 겹치게
      const top = Math.max(0, bottom - sliceH);
      if (bottom - top < 100) break;
      const t = await sharp(buf)
        .extract({ left: 0, top, width: w, height: bottom - top })
        .resize({ width: Math.min(w * 2, 1600) }) // 작은 글자를 키운다
        .jpeg({ quality: 90 })
        .toBuffer();
      tiles.push(t.toString("base64"));
      if (top === 0) break;
    }
    return tiles;
  } catch {
    return [buf.toString("base64")];
  }
}

async function toBase64(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer()).toString("base64");
  } catch {
    return null;
  }
}

/** ```json ...``` 울타리를 벗기고 JSON 을 뽑는다 */
function parseLoose(text: string): Record<string, string> {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return {};
  try {
    return JSON.parse(m[0]) as Record<string, string>;
  } catch {
    return {};
  }
}

const clean = (v?: string) => {
  const t = (v ?? "").trim();
  if (!t || /^(없음|N\/A|-|해당없음)$/i.test(t)) return undefined;
  return t;
};

/**
 * 🔴 어떤 이미지를 볼지 고른다.
 * 실측(RESEARCH §2.0.4): 도매매 상세 이미지 31장 중 뒤쪽은 **공급사 추천상품 배너**
 * (전혀 다른 상품)였고, **파일 크기 상위가 실제 상세·사양표**였다.
 * 앞에서부터 N장만 보면 사양표를 놓친다(실측: modelNo 누락).
 * → 첫 장(브랜드 로고)은 유지하고, 나머지는 크기 상위로 채운다.
 */
async function pickImages(urls: string[], take = 4): Promise<string[]> {
  const sized = await Promise.all(
    urls.slice(0, 24).map(async (u) => {
      try {
        const r = await fetch(u, { method: "HEAD", cache: "no-store" });
        return { u, size: Number(r.headers.get("content-length") ?? 0) };
      } catch {
        return { u, size: 0 };
      }
    }),
  );
  const biggest = sized
    .sort((a, b) => b.size - a.size)
    .map((s) => s.u)
    .slice(0, take);
  // 브랜드 로고는 보통 첫 장에 있다
  const first = urls[0];
  return first && !biggest.includes(first) ? [first, ...biggest].slice(0, take + 1) : biggest;
}

/** 한국어 표 라벨을 우리 스펙 키로 매핑 */
function mapKorean(raw: Record<string, string>): ProductSpec {
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const hit = Object.keys(raw).find((rk) => rk.replace(/\s/g, "").includes(k));
      if (hit) {
        const v = clean(String(raw[hit]));
        if (v) return v;
      }
    }
    return undefined;
  };

  const nameField = pick("품명", "제품명", "상품명") ?? "";
  // "자외선 광파 모기 퇴치기 (기본모델명:203)" 에서 모델명만 뽑는다
  const inline = nameField.match(/(?:기본)?모델명\s*[:：]\s*([^)\s]+)/);

  return {
    brand: pick("브랜드"),
    modelNo: pick("모델명", "모델", "품번") ?? inline?.[1],
    kcCert: pick("KC", "인증번호", "안전인증"),
    material: pick("재질", "소재"),
    color: pick("색상", "컬러"),
    power: pick("전원", "전압"),
    size: pick("사이즈", "크기"),
    weight: pick("무게", "중량"),
    madeIn: pick("제조국", "원산지"),
    maker: pick("제조사", "제조자"),
  };
}

// --- 로컬 (ollama) ----------------------------------------------------------

/**
 * 🔴 num_predict 는 thinking 토큰까지 포함한 총량이다.
 * 실측(2026-08-26, qwen3-vl:8b): think:false 를 줘도 사고가 꺼지지 않는 모델이 있고,
 * 상한 120·60 으로는 생각만 하다 잘려 **답이 빈 문자열**로 온다(500에서도 빈 답,
 * 3000에서 정답 4/4). 그래서 상한을 사고 몫까지 넉넉히 준다 — 로컬이라 비용은 시간뿐이다.
 */
async function ollamaAsk(
  model: string,
  prompt: string,
  imageB64: string,
  numPredict = 3000,
): Promise<string | null> {
  try {
    const res = await fetch(`${ollamaBase()}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        options: { temperature: 0, num_predict: numPredict, num_ctx: 8192 },
        messages: [{ role: "user", content: prompt, images: [imageB64] }],
      }),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { message?: { content?: string } };
    return j.message?.content ?? null;
  } catch {
    return null;
  }
}

/**
 * 🔴 한 번에 다 묻지 않고 **나눠 묻는다.**
 * 실측: 표 전체를 한 번에 물으면 표 밖의 KC·브랜드를 놓쳤다(7/9).
 *       따로 물으니 각각 1초·18초에 정확히 잡았다(9/9).
 */
async function extractLocal(model: string, imageUrls: string[]): Promise<VisionResult | null> {
  const candidates = await pickImages(imageUrls);
  // 긴 이미지는 조각으로 펼친다 — 사양표가 하단에 있으므로 아래 조각부터 온다
  const b64s = (await Promise.all(candidates.map((u) => toTiles(u)))).flat();
  if (!b64s.length) return null;

  let spec: ProductSpec = {};
  // 1차 — 사양표 일괄
  for (const b of b64s) {
    const txt = await ollamaAsk(model, TABLE_PROMPT, b);
    if (!txt) continue;
    const got = mapKorean(parseLoose(txt));
    spec = { ...got, ...spec }; // 먼저 찾은 값을 유지
    if (spec.modelNo && spec.size) break; // 사양표를 찾았다고 보고 중단
  }

  // 2차 — KC 인증번호만 콕 집어
  if (!spec.kcCert) {
    for (const b of b64s) {
      const t = clean((await ollamaAsk(model, KC_PROMPT, b, 1500)) ?? "");
      if (t && /[A-Z0-9]{4,}/i.test(t)) {
        spec.kcCert = t.split(/\s/)[0];
        break;
      }
    }
  }

  // 3차 — 브랜드만 콕 집어 (상단 이미지 우선)
  if (!spec.brand) {
    for (const b of b64s.slice(0, 2)) {
      const t = clean((await ollamaAsk(model, BRAND_PROMPT, b, 1500)) ?? "");
      if (t && t.length <= 30) {
        spec.brand = t.split(/\s/)[0];
        break;
      }
    }
  }

  if (!spec.modelNo && !spec.brand) return null; // 아무것도 못 읽었으면 실패로 본다

  return {
    spec,
    missing: REQUIRED.filter((k) => !spec[k]),
    engine: "local",
    model,
  };
}

// --- 클라우드 (Claude) 폴백 --------------------------------------------------

const SYSTEM = `당신은 상품 상세페이지 이미지에서 제품 사양을 정확히 읽어내는 도구다.

규칙:
1. **이미지에 실제로 보이는 값만** 추출한다. 추측하거나 지어내지 않는다.
2. 값이 안 보이면 그 필드는 생략한다.
3. 여러 이미지에서 값이 충돌하면 '제품 사양' 표에 있는 값을 우선한다.
4. 모델명은 "기본모델명", "MODEL", "품번" 등으로 표기된 실제 식별자다.
   "상세페이지 참조" 같은 안내 문구는 모델명이 아니다 — 그런 경우 생략한다.
5. 반드시 JSON만 출력한다.`;

const SCHEMA = {
  type: "object" as const,
  properties: {
    brand: { type: "string" },
    modelNo: { type: "string" },
    kcCert: { type: "string" },
    material: { type: "string" },
    color: { type: "string" },
    power: { type: "string" },
    size: { type: "string" },
    weight: { type: "string" },
    madeIn: { type: "string" },
    maker: { type: "string" },
    summary: { type: "string", description: "제품 한 줄 소개 (40자 이내)" },
    highlights: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
  required: [] as string[],
};

async function extractClaude(imageUrls: string[], localReason: string): Promise<VisionOutcome> {
  const apiKey = env().ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      reason: `${localReason} · ANTHROPIC_API_KEY 도 없습니다`,
    };
  }
  const client = new Anthropic({ apiKey });
  try {
    const res = await client.messages.create({
      model: "claude-opus-5",
      max_tokens: 4000,
      system: SYSTEM,
      output_config: { format: { type: "json_schema", schema: SCHEMA } },
      messages: [
        {
          role: "user",
          content: [
            ...imageUrls.slice(0, 6).map((url) => ({
              type: "image" as const,
              source: { type: "url" as const, url },
            })),
            {
              type: "text" as const,
              text: "이 상세페이지 이미지들에서 제품 사양을 추출하십시오. '제품 사양' 표를 우선하십시오.",
            },
          ],
        },
      ],
    });
    const block = res.content.find((b) => b.type === "text");
    if (!block || block.type !== "text") {
      return { ok: false, reason: "모델이 텍스트를 반환하지 않았습니다" };
    }
    const parsed = JSON.parse(block.text) as ProductSpec & {
      summary?: string;
      highlights?: string[];
    };
    const { summary, highlights, ...spec } = parsed;
    return {
      ok: true,
      data: {
        spec,
        summary,
        highlights,
        missing: REQUIRED.filter((k) => !spec[k]),
        engine: "claude",
        model: "claude-opus-5",
      },
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

// --- 진입점 -----------------------------------------------------------------

export async function extractSpec(imageUrls: string[]): Promise<VisionOutcome> {
  if (!imageUrls.length) return { ok: false, reason: "분석할 이미지가 없습니다" };

  // 로컬 우선 — 무료이고 실측 정확도가 클라우드와 같았다
  const resolved = await resolveVisionModel();
  let localReason: string;
  if (resolved.ok) {
    const local = await extractLocal(resolved.model, imageUrls);
    if (local) return { ok: true, data: local };
    localReason = `로컬 비전 모델(${resolved.model})이 이미지에서 사양을 읽지 못했습니다`;
  } else {
    localReason = resolved.reason;
  }

  return extractClaude(imageUrls, localReason);
}
