export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.5);
}

export function sanitizeAndChunkWebsiteMarkdown(
  rawMarkdown: string,
  maxChars = 11000
): { cleanedText: string; totalChars: number; estimatedTokens: number; chunkCount: number } {
  if (!rawMarkdown) {
    return { cleanedText: '', totalChars: 0, estimatedTokens: 0, chunkCount: 0 };
  }

  // 1. Remove navigation bars, footers, cookie banners, SVG/base64 markup, scripts, and repetitive boilerplate
  let cleaned = rawMarkdown
    .replace(/<nav[\s\S]*?>[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?>[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg[\s\S]*?>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/data:image\/[a-z0-9+]+;base64,[a-z0-9+/=]+/gi, ' ')
    .replace(
      /cookie consent|accept all cookies|manage cookies|privacy policy|terms of service|terms & conditions|all rights reserved|skip to main content/gi,
      ' '
    )
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ') // Strip markdown images
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1') // Keep anchor text, strip long URLs
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();

  // Deduplicate repeated short nav/menu lines across crawled subpages
  const lines = cleaned.split('\n');
  const seenShortLines = new Set<string>();
  const filteredLines: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      filteredLines.push('');
      continue;
    }
    const normalized = t.toLowerCase();
    if (t.length < 70 && !t.startsWith('### SOURCE:')) {
      if (seenShortLines.has(normalized)) continue;
      seenShortLines.add(normalized);
    }
    filteredLines.push(t);
  }
  cleaned = filteredLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  const safeLimit = Math.max(1500, maxChars);
  if (cleaned.length > safeLimit) {
    const head = cleaned.slice(0, Math.floor(safeLimit * 0.72));
    const tail = cleaned.slice(cleaned.length - Math.floor(safeLimit * 0.25));
    cleaned = `${head}\n\n[...truncated middle content to fit token budget...]\n\n${tail}`;
  }

  return {
    cleanedText: cleaned,
    totalChars: cleaned.length,
    estimatedTokens: estimateTokens(cleaned),
    chunkCount: 1,
  };
}

export function splitMarkdownIntoResearchChunks(
  rawMarkdown: string,
  maxCharsPerChunk = 5800,
  maxTotalChunks = 3
): string[] {
  if (!rawMarkdown) return [];
  const { cleanedText } = sanitizeAndChunkWebsiteMarkdown(rawMarkdown, maxCharsPerChunk * maxTotalChunks + 500);
  if (!cleanedText) return [];
  if (cleanedText.length <= maxCharsPerChunk) return [cleanedText];

  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < cleanedText.length && chunks.length < maxTotalChunks) {
    let end = Math.min(cleanedText.length, cursor + maxCharsPerChunk);
    if (end < cleanedText.length) {
      const lastBreak = cleanedText.lastIndexOf('\n', end);
      if (lastBreak > cursor + Math.floor(maxCharsPerChunk * 0.5)) {
        end = lastBreak;
      }
    }
    const slice = cleanedText.slice(cursor, end).trim();
    if (slice) chunks.push(slice);
    cursor = end;
  }
  return chunks;
}
