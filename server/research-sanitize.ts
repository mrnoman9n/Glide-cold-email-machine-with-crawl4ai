export function sanitizeAndChunkWebsiteMarkdown(
  rawMarkdown: string,
  maxChars = 18000
): { cleanedText: string; totalChars: number; chunkCount: number } {
  if (!rawMarkdown) {
    return { cleanedText: '', totalChars: 0, chunkCount: 0 };
  }

  // 1. Remove navigation bars, footers, cookie banners, SVG markup, and repetitive boilerplate
  let cleaned = rawMarkdown
    .replace(/<nav[\s\S]*?>[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?>[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg[\s\S]*?>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/cookie consent|accept all cookies|privacy policy|terms of service|all rights reserved/gi, ' ')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1') // Strip markdown URLs keeping anchor text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n/g, '\n\n')
    .trim();

  if (cleaned.length > maxChars) {
    // Keep most relevant first 70% and last 30% or truncate safely
    const head = cleaned.slice(0, Math.floor(maxChars * 0.75));
    const tail = cleaned.slice(cleaned.length - Math.floor(maxChars * 0.25));
    cleaned = `${head}\n\n[...truncated middle content to fit model token limits...]\n\n${tail}`;
  }

  return {
    cleanedText: cleaned,
    totalChars: cleaned.length,
    chunkCount: 1,
  };
}
