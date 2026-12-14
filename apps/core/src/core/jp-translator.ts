const JP_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FAF]/;

const translationCache = new Map<string, string>();
const MAX_CACHE = 200;

export function hasJapaneseText(text: string): boolean {
  return JP_CHAR_RE.test(text);
}

async function fetchGtxTranslate(text: string, targetLang: 'id' | 'en', timeoutMs = 4500): Promise<string | null> {
  const clean = text.trim().slice(0, 900);
  if (!clean) return null;

  const cacheKey = `${targetLang}:${clean}`;
  const cached = translationCache.get(cacheKey);
  if (cached) return cached;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const url =
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=ja&tl=${targetLang}&dt=t&q=` +
      encodeURIComponent(clean);
    const res = await fetch(url, {
      method: 'GET',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'KeigoContentHub/2.0' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data) || !Array.isArray(data[0])) return null;
    const translated = (data[0] as unknown[])
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('')
      .trim();
    if (!translated || translated.toLowerCase() === clean.toLowerCase()) return null;

    if (translationCache.size >= MAX_CACHE) {
      const oldest = translationCache.keys().next().value;
      if (oldest) translationCache.delete(oldest);
    }
    translationCache.set(cacheKey, translated);
    return translated;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function appendJapaneseTranslationIfNeeded(
  text: string,
  enabled: boolean,
): Promise<string> {
  if (!enabled || !text.trim() || !hasJapaneseText(text)) {
    return text;
  }
  try {
    const [idText, enText] = await Promise.all([
      fetchGtxTranslate(text, 'id'),
      fetchGtxTranslate(text, 'en'),
    ]);
    const blocks: string[] = [];
    if (idText) blocks.push(`🇮🇩 ${idText.slice(0, 450)}`);
    if (enText) blocks.push(`🇬🇧 ${enText.slice(0, 450)}`);
    if (blocks.length === 0) return text;
    return `${text.trim()}\n\n${blocks.join('\n')}`;
  } catch {
    return text;
  }
}
