const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_AUDIO_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const POLLINATIONS_URL = "https://text.pollinations.ai/";

export type LlmResult = { text: string; provider: string };

export function hasGroq(): boolean {
  return Boolean(process.env.GROQ_API_KEY);
}

// Очередь к провайдеру: запросы идут по одному с минимальной паузой,
// иначе Groq отвечает 429 по лимиту токенов в минуту.
let chain: Promise<unknown> = Promise.resolve();
let lastCallAt = 0;
const MIN_GAP_MS = 2500;

/**
 * Учёт токенов в скользящем окне в минуту.
 *
 * У Groq лимит — 8000 токенов в минуту на организацию (prompt + completion).
 * Юридический ответ — это ~4000 токенов промпта плюс несколько тысяч ответа,
 * поэтому два таких запроса подряд не помещаются в окно: Groq отвечает 429,
 * и код молча уходил на слабый запасной провайдер. Здесь мы считаем расход
 * сами и ждём освобождения окна, вместо того чтобы получать отказ.
 */
const TOKEN_WINDOW_MS = 60_000;
const TOKEN_LIMIT = 5200; // с запасом от 8000 (prompt + completion)
let tokenLog: { at: number; tokens: number }[] = [];

/** Грубая оценка токенов: для русского текста ~2 символа на токен. */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 2);
}

function tokenSpend(): number {
  const now = Date.now();
  tokenLog = tokenLog.filter((t) => now - t.at < TOKEN_WINDOW_MS);
  return tokenLog.reduce((s, t) => s + t.tokens, 0);
}

/** Ждёт, пока в окне освободится место под запрос. */
async function waitForTokenWindow(estimate: number): Promise<void> {
  const now = Date.now();
  const spent = tokenSpend();
  // Запрос, который больше самого окна, в пустом окне всё равно пройдёт —
  // ждать тут нечего.
  if (spent === 0) return;
  if (spent + estimate <= TOKEN_LIMIT) return;
  const oldest = tokenLog.length ? Math.min(...tokenLog.map((t) => t.at)) : now;
  const waitMs = Math.max(1500, oldest + TOKEN_WINDOW_MS - now + 500);
  console.error(`[llm] окно токенов занято (${spent}/${TOKEN_LIMIT}), ждём ${Math.round(waitMs / 1000)} с`);
  await new Promise((r) => setTimeout(r, waitMs));
}

function queue<T>(fn: () => Promise<T>, estimate = 0): Promise<T> {
  const next = chain.then(async () => {
    const wait = MIN_GAP_MS - (Date.now() - lastCallAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    await waitForTokenWindow(estimate);
    lastCallAt = Date.now();
    return fn();
  });
  chain = next.catch(() => undefined);
  return next;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  attempts = 4,
  timeoutMs = 60_000,
  estimate = 0,
): Promise<Response> {
  let lastErr: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await queue(() => fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }), estimate);
      if (res.ok) return res;
      if (res.status < 500 && res.status !== 429) return res;
      lastErr = new Error(`http ${res.status}`);
      if (res.status === 429) {
        let body = "";
        try {
          body = await res.clone().text();
        } catch {
          /* тело недоступно */
        }
        // Суточный лимит (TPD) общий для всех моделей организации: повторы
        // только тратят время — сразу уходим на запасной ответ по базе.
        if (/tokens per day|\bTPD\b/i.test(body)) {
          lastErr = new Error("http 429 (суточный лимит токенов Groq исчерпан)");
          throw lastErr;
        }
        // лимит токенов в минуту: ждём дольше и пробуем снова
        if (i < attempts - 1) await new Promise((r) => setTimeout(r, 20_000 * (i + 1)));
        continue;
      }
    } catch (e) {
      lastErr = e;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 800 * (i + 1)));
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Groq, если есть ключ, иначе бесплатный Pollinations (без ключа). */
export async function generate(system: string, user: string, maxTokens = 2200): Promise<LlmResult> {
  const groq = process.env.GROQ_API_KEY;
  if (groq) {
    // Дешёвая модель идёт первой: у организации общий суточный лимит токенов,
    // и «120b» первой его выбирает. Если лимит исчерпан, Groq отвечает 429 —
    // тогда переходим на «20b», а если и он недоступен, отдаём деградационный
    // разбор по нормам (не пустоту и не слабый бесплатный провайдер).
    const models = [process.env.GROQ_MODEL, "openai/gpt-oss-20b", "openai/gpt-oss-120b"].filter(
      (m): m is string => Boolean(m),
    );
    for (const model of models) {
      try {
        // Лимит Groq — 8000 токенов в минуту на организацию (prompt + completion).
        // Если промпт уже большой, урезаем ответ, чтобы запрос целиком влез
        // в окно: иначе Groq отвечает 429 и клиент получает короткий ответ.
        const promptTokens = estimateTokens(system) + estimateTokens(user);
        const effMax = Math.max(1000, Math.min(maxTokens, 7800 - promptTokens));
        const est = promptTokens + effMax;
        const r = await fetchWithRetry(GROQ_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${groq}` },
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
            temperature: 0.4,
            max_tokens: effMax,
            reasoning_effort: "low",
          }),
        }, process.env.GROQ_NO_RETRY ? 1 : 6, 45_000, est);
        if (r.ok) {
          const j = (await r.json()) as any;
          const text = j?.choices?.[0]?.message?.content;
          // Учитываем реальный расход, а не оценку: иначе окно считается неверно.
          const used = Number(j?.usage?.total_tokens || 0);
          tokenLog.push({ at: Date.now(), tokens: used > 0 ? used : est });
          if (text) return { text: String(text).trim(), provider: `groq:${model}` };
        } else if (r.status === 429) {
          console.error(`[llm] Groq ${model}: лимит токенов в минуту, пробуем следующую модель`);
        }
      } catch (e) {
        console.error(`[llm] Groq ${model}: ${String(e).slice(0, 160)}`);
      }
    }
  }
  const models = ["openai-fast", "openai", "mistral"];
  let lastErr: unknown = null;
  for (const model of models) {
    try {
      const r = await fetchWithRetry(
        POLLINATIONS_URL,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
            seed: 42,
            private: true,
          }),
        },
        2,
        60_000
      );
      const raw = await r.text();
      let text = "";
      try {
        const j = JSON.parse(raw) as any;
        text = typeof j === "string" ? j : j?.choices?.[0]?.message?.content;
      } catch {
        text = raw.slice(0, 4000);
      }
      const clean = String(text || "").trim();
      if (clean && !/Free limit reached|get unlimited replies|enter\.pollinations/i.test(clean)) {
        return { text: clean, provider: `pollinations:${model}` };
      }
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("generation failed");
}


/**
 * Запасной бесплатный провайдер (Pollinations) — включается, когда Groq
 * упёрся в лимит запросов. Используется как страховка, чтобы клиент
 * всегда получал разбор, а не заглушку.
 */
export async function generateFallback(system: string, user: string, budgetMs = 60_000): Promise<LlmResult | null> {
  const models = ["openai-fast", "openai", "mistral"];
  let lastErr: unknown = null;
  for (const model of models) {
    try {
      const r = await fetchWithRetry(
        POLLINATIONS_URL,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, messages: [{ role: "system", content: system }, { role: "user", content: user }], seed: 42, private: true }),
        },
        1,
        Math.max(10_000, Math.min(budgetMs, 45_000)),
      );
      const raw = await r.text();
      let text = "";
      try {
        const j = JSON.parse(raw) as any;
        text = typeof j === "string" ? j : j?.choices?.[0]?.message?.content;
      } catch {
        text = raw.slice(0, 4000);
      }
      const clean = String(text || "").trim();
      if (clean && !/Free limit reached|get unlimited replies|enter\.pollinations/i.test(clean)) {
        return { text: clean, provider: `pollinations:${model}` };
      }
    } catch (e) {
      lastErr = e;
    }
  }
  console.error("[llm] fallback failed", String(lastErr));
  return null;
}

/**
 * Быстрая генерация для коротких задач (темы постов, роликов, вопросов).
 * Модель gpt-oss-20b с низким reasoning и малым max_tokens отвечает за 2–4 секунды
 * вместо десятков секунд у «думающей» модели.
 */
export async function generateFast(
  system: string,
  user: string,
  budgetMs = 15_000,
  maxTokens = 400,
): Promise<LlmResult | null> {
  const groq = process.env.GROQ_API_KEY;
  if (groq) {
    const models = ["openai/gpt-oss-20b", "openai/gpt-oss-120b"];
    for (const model of models) {
      try {
        const r = await fetchWithRetry(
          GROQ_URL,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${groq}` },
            body: JSON.stringify({
              model,
              messages: [
                { role: "system", content: system },
                { role: "user", content: user },
              ],
              temperature: 0.6,
              max_tokens: maxTokens,
              reasoning_effort: "low",
            }),
          },
          1,
          Math.min(12_000, budgetMs),
        );
        if (r.ok) {
          const j = (await r.json()) as any;
          const text = j?.choices?.[0]?.message?.content;
          if (text) return { text: String(text).trim(), provider: `groq:${model}` };
        }
      } catch {
        /* следующая модель */
      }
    }
  }
  return generateQuick(system, user, budgetMs);
}

/**
 * Длинная генерация (юридический разбор).
 *
 * У моделей gpt-oss reasoning-токены считаются в общий лимит max_tokens,
 * поэтому обычные 2200 токенов на ответ не хватает: текст обрывался на
 * середине и последние блоки («Куда обращаться», «Последствия», цена)
 * до клиента не доходили. Здесь лимит заметно выше.
 */
export async function generateLong(
  system: string,
  user: string,
  budgetMs = 150_000,
  maxTokens = 2500,
): Promise<LlmResult | null> {
  let timer: NodeJS.Timeout | undefined;
  const guard = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs);
  });
  const work = generate(system, user, maxTokens).catch(() => null);
  try {
    return await Promise.race([work, guard]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Быстрая генерация с жёстким лимитом времени.
 * Нужна там, где пользователь ждёт ответа в чате: если провайдер тупит,
 * лучше честно ответить запасным вариантом, чем держать чат «висящим».
 */
export async function generateQuick(system: string, user: string, budgetMs = 25_000): Promise<LlmResult | null> {
  let timer: NodeJS.Timeout | undefined;
  const guard = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs);
  });
  // Проигравший в гонке промис не должен падать «в пустоту»: AbortSignal.timeout
  // роняет процесс необработанным отказом. Поэтому глушим его здесь же.
  const work = generate(system, user).catch(() => null);
  try {
    return await Promise.race([work, guard]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Распознаёт речь через Groq Whisper.
 * Язык не задаётся жёстко: Whisper определяет его сам (ru, en, es, zh, ar и др.),
 * переданный lang используется только как подсказка.
 */
export async function transcribeAudio(buf: Buffer, filename = "audio.mp3", lang?: string): Promise<string> {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error("GROQ_API_KEY is not set");
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(buf)], { type: "audio/mpeg" }), filename);
  form.append("model", process.env.GROQ_WHISPER_MODEL || "whisper-large-v3-turbo");
  if (lang && lang !== "ru") form.append("language", lang);
  const r = await fetchWithRetry(
    GROQ_AUDIO_URL,
    { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form },
    3,
    120_000
  );
  if (!r.ok) throw new Error(`groq transcription failed: ${r.status}`);
  const j = (await r.json()) as any;
  const text = String(j?.text || "").trim();
  if (!text) throw new Error("empty transcription");
  return text;
}

/**
 * Описывает изображение через vision-модель Groq.
 * Если передан prompt — используется он (в нём можно задать язык ответа).
 */
export async function describeImage(base64: string, prompt?: string): Promise<string> {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error("GROQ_API_KEY is not set");
  const models = (process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const question =
    prompt ||
    "Опиши изображение по-русски, кратко и по делу (2–4 предложения). Если на изображении текст — выпиши его. Если это скриншот оплаты — назови сервис, сумму и признаки оплаты.";
  let lastErr: unknown = null;
  for (const model of models) {
    try {
      const r = await fetchWithRetry(
        GROQ_URL,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: question },
                  { type: "image_url", image_url: { url: `data:image/jpeg;base64,${base64}` } },
                ],
              },
            ],
            temperature: 0.3,
            max_tokens: 700,
          }),
        },
        2,
        90_000
      );
      if (!r.ok) {
        lastErr = new Error(`groq vision failed for ${model}: ${r.status}`);
        continue;
      }
      const j = (await r.json()) as any;
      const text = String(j?.choices?.[0]?.message?.content || "").trim();
      if (text) return text;
      lastErr = new Error(`empty vision answer for ${model}`);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/**
 * Определение языка через LLM — запасной путь, когда по словам и алфавиту
 * язык определить не удалось (например, короткая фраза на французском).
 */
export async function detectLanguageLLM(text: string): Promise<string> {
  const t = (text || "").trim().slice(0, 400);
  if (!t) return "ru";
  // Язык любой: код ISO 639-1 (it, pt, pl, tr, ja, ko, he, uk, vi, nl, sv, cs, el, he...).
  const r = await generate(
    "Определи язык сообщения. Ответь одним кодом языка ISO 639-1 (например ru, be, en, de, fr, es, zh, ar, it, pt, pl, tr, uk, ja, ko, he, vi, nl, sv, cs, el, ro, hu, id, th, hi, ur, fa). Ничего больше не пиши. Если язык русский — ru, белорусский — be.",
    t,
  );
  const m = (r.text || "").toLowerCase().trim().match(/\b([a-z]{2,3})\b/);
  return m ? m[1] : "ru";
}

/** Перевод текста через LLM — используется для сервисных текстов на языке клиента. */
export async function translate(text: string, lang: string): Promise<string> {
  const r = await generate(
    `Переведи текст на язык "${lang}". Сохрани структуру, форматирование и все числа без изменений. Верни только перевод.`,
    text
  );
  return r.text || text;
}
