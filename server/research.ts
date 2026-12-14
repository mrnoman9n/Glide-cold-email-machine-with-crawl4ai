import { classifyAiError, runResearchAnalysisWithMeta } from './ai.ts';
import { decryptSecret, validateExternalHttpUrl } from './crypto.ts';
import { db } from './db.ts';
import { sendDiscordNotification } from './discord.ts';
import { sanitizeAndChunkWebsiteMarkdown } from './research-sanitize.ts';
import type { LeadResearch, ResearchDepth } from './types.ts';
import { broadcastToOrg } from './ws.ts';

export interface Crawl4AIConfig {
  baseUrl: string;
  fallbackUrl: string;
  endpoints: string[];
  apiToken: string;
}

const CRAWL_HEALTH_OK_TTL_MS = 30_000;
const CRAWL_FAILURE_COOLDOWN_MS = 15_000;

interface EndpointHealthEntry {
  ok: boolean;
  checkedAt: number;
  cooldownUntil: number;
  lastError: string;
}

const crawlEndpointHealth = new Map<string, EndpointHealthEntry>();
const recentCrawlOutcomes: boolean[] = [];

function recordCrawlOutcome(ok: boolean): void {
  recentCrawlOutcomes.push(ok);
  if (recentCrawlOutcomes.length > 50) {
    recentCrawlOutcomes.shift();
  }
}

export function getRecentCrawlSuccessRatePct(): number | undefined {
  if (recentCrawlOutcomes.length === 0) return undefined;
  const okCount = recentCrawlOutcomes.filter(Boolean).length;
  return Math.round((okCount / recentCrawlOutcomes.length) * 100);
}

export function isCloudRuntimeEnvironment(): boolean {
  if (process.env.GLIDE_TEST_MODE === '1') return false;
  return Boolean(
    process.env.K_SERVICE ||
      process.env.K_REVISION ||
      process.env.CLOUD_RUN_TIMEOUT_SECONDS
  );
}

export function isLoopbackEndpointUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host === 'host.docker.internal'
    );
  } catch {
    return false;
  }
}

function splitEndpointList(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const t = part.trim();
    if (!t) continue;
    try {
      out.push(normalizeCrawl4AIBaseUrl(t));
    } catch {
      // Skip invalid URL entries
    }
  }
  return out;
}

function markEndpointHealthy(endpointUrl: string): void {
  crawlEndpointHealth.set(endpointUrl, {
    ok: true,
    checkedAt: Date.now(),
    cooldownUntil: 0,
    lastError: '',
  });
}

function markEndpointUnhealthy(endpointUrl: string, error: string): void {
  const now = Date.now();
  const cooldownMs = process.env.GLIDE_TEST_MODE === '1' ? 150 : CRAWL_FAILURE_COOLDOWN_MS;
  crawlEndpointHealth.set(endpointUrl, {
    ok: false,
    checkedAt: now,
    cooldownUntil: now + cooldownMs,
    lastError: error.slice(0, 240),
  });
}

function isEndpointInCooldown(endpointUrl: string): { cooling: boolean; reason: string } {
  const entry = crawlEndpointHealth.get(endpointUrl);
  if (!entry) return { cooling: false, reason: '' };
  if (!entry.ok && entry.cooldownUntil > Date.now()) {
    return { cooling: true, reason: entry.lastError || 'Endpoint in cooldown' };
  }
  return { cooling: false, reason: '' };
}

async function ensureEndpointHealthy(endpointUrl: string, apiToken: string): Promise<void> {
  const now = Date.now();
  const cached = crawlEndpointHealth.get(endpointUrl);
  if (cached?.ok && now - cached.checkedAt < CRAWL_HEALTH_OK_TTL_MS) {
    return;
  }
  if (cached && !cached.ok && cached.cooldownUntil > now) {
    throw new CrawlError(`Crawl4AI ${endpointUrl} cooling down: ${cached.lastError}`, {
      isTransient: true,
      isUnreachable: true,
    });
  }

  try {
    const res = await fetch(`${endpointUrl}/health`, {
      method: 'GET',
      headers: apiToken.trim() ? { Authorization: `Bearer ${apiToken.trim()}` } : undefined,
      signal: AbortSignal.timeout(7000),
    });
    const text = await res.text().catch(() => '');
    const looksHtml = /^\s*<!doctype|^\s*<html|just a moment|cloudflare/i.test(text);
    if (!res.ok || looksHtml) {
      const msg = looksHtml
        ? `Cloudflare/HTML challenge returned from ${endpointUrl}/health (${res.status})`
        : `Crawl4AI /health returned ${res.status}: ${text.slice(0, 140)}`;
      markEndpointUnhealthy(endpointUrl, msg);
      throw new CrawlError(msg, { isTransient: true, statusCode: res.status, isUnreachable: true });
    }
    markEndpointHealthy(endpointUrl);
  } catch (err) {
    if (err instanceof CrawlError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    markEndpointUnhealthy(endpointUrl, msg);
    throw new CrawlError(`Crawl4AI /health failed at ${endpointUrl}: ${msg}`, {
      isTransient: true,
      isUnreachable: true,
    });
  }
}

interface Crawl4AILinkItem {
  href?: string;
  url?: string;
  text?: string;
}

interface Crawl4AIMarkdownObject {
  raw_markdown?: string;
  fit_markdown?: string;
  markdown_with_citations?: string;
}

interface Crawl4AIResultItem {
  url?: string;
  success?: boolean;
  status_code?: number;
  error_message?: string;
  markdown?: string | Crawl4AIMarkdownObject | null;
  links?: {
    internal?: Array<string | Crawl4AILinkItem>;
    external?: Array<string | Crawl4AILinkItem>;
  };
}

interface Crawl4AIResponsePayload {
  success?: boolean;
  results?: Crawl4AIResultItem[];
  detail?: string;
  error?: string;
  url?: string;
  markdown?: string | Crawl4AIMarkdownObject | null;
  links?: Crawl4AIResultItem['links'];
}

export function normalizeCrawl4AIBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const parsed = new URL(withScheme);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Crawl4AI endpoint URL must use http:// or https://.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export async function getCrawl4AIConfig(organizationId: string): Promise<Crawl4AIConfig> {
  const settings = await db.getSettings(organizationId);
  const primaryList = [
    ...splitEndpointList(settings.crawl4ai_base_url),
    ...splitEndpointList(process.env.CRAWL4AI_BASE_URL),
    ...splitEndpointList(process.env.CRAWL4AI_API_URL),
  ];
  const fallbackList = [
    ...splitEndpointList(settings.crawl4ai_fallback_url),
    ...splitEndpointList(process.env.CRAWL4AI_FALLBACK_URL),
  ];
  const isCloud = isCloudRuntimeEnvironment();
  const orderedUnique: string[] = [];
  for (const url of [...primaryList, ...fallbackList]) {
    if (!url || orderedUnique.includes(url)) continue;
    if (isCloud && isLoopbackEndpointUrl(url)) continue;
    orderedUnique.push(url);
  }

  const fromDbToken = decryptSecret(settings.crawl4ai_token_enc);
  const apiToken = fromDbToken || process.env.CRAWL4AI_API_TOKEN?.trim() || '';
  return {
    baseUrl: primaryList[0] || orderedUnique[0] || '',
    fallbackUrl: fallbackList[0] || '',
    endpoints: orderedUnique,
    apiToken,
  };
}

export class CrawlError extends Error {
  isTransient: boolean;
  statusCode?: number;
  isUnreachable?: boolean;
  constructor(message: string, options?: { isTransient?: boolean; statusCode?: number; isUnreachable?: boolean }) {
    super(message);
    this.name = 'CrawlError';
    this.isTransient = options?.isTransient ?? true;
    this.statusCode = options?.statusCode;
    this.isUnreachable = options?.isUnreachable;
  }
}

function buildCrawl4AIHeaders(apiToken: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Connection: 'keep-alive',
  };
  if (apiToken.trim()) {
    headers.Authorization = `Bearer ${apiToken.trim()}`;
  }
  return headers;
}

function extractMarkdown(item: Crawl4AIResultItem): string {
  const md = item.markdown;
  if (!md) return '';
  if (typeof md === 'string') return md.trim();
  const fit = (md.fit_markdown || '').trim();
  const raw = (md.raw_markdown || '').trim();
  if (fit.length >= 80) return fit;
  return (raw || fit || md.markdown_with_citations || '').trim();
}

function canonicalUrlKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    const s = u.toString();
    return s.endsWith('/') && u.pathname === '/' ? s : s.replace(/\/+$/, '');
  } catch {
    return rawUrl.trim();
  }
}

function extractInternalLinks(baseUrl: string, item: Crawl4AIResultItem, markdown: string): string[] {
  const baseParsed = new URL(baseUrl);
  const discovered: string[] = [];

  const pushCandidate = (candidate: string | undefined) => {
    if (!candidate) return;
    const trimmed = candidate.trim();
    if (!trimmed || trimmed.startsWith('#') || /^(mailto:|tel:|javascript:)/i.test(trimmed)) return;
    try {
      const resolved = new URL(trimmed, baseParsed);
      resolved.hash = '';
      if (resolved.hostname.toLowerCase() !== baseParsed.hostname.toLowerCase()) return;
      validateExternalHttpUrl(resolved.toString());
      discovered.push(resolved.toString());
    } catch {
      // Ignore invalid or disallowed link targets
    }
  };

  for (const entry of item.links?.internal || []) {
    if (typeof entry === 'string') {
      pushCandidate(entry);
    } else if (entry && typeof entry === 'object') {
      pushCandidate(entry.href || entry.url);
    }
  }

  // Fallback: extract same-host links referenced in markdown if Crawl4AI returned none
  if (discovered.length === 0 && markdown) {
    const mdLinkRegex = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let match: RegExpExecArray | null;
    while ((match = mdLinkRegex.exec(markdown)) !== null) {
      pushCandidate(match[1]);
    }
  }

  return discovered;
}

async function crawl4aiCrawlBatch(
  endpointUrl: string,
  apiToken: string,
  urls: string[],
  timeoutMs = 28000
): Promise<Array<{ url: string; markdown: string; internalLinks: string[] }>> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      console.log(`[Crawl4AI] POST ${endpointUrl}/crawl (${urls.length} URL${urls.length === 1 ? '' : 's'}): ${urls[0]}`);
      const res = await fetch(`${endpointUrl}/crawl`, {
        method: 'POST',
        headers: buildCrawl4AIHeaders(apiToken),
        body: JSON.stringify({ urls }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok) {
        const text = await res.text();
        const isTransient = res.status >= 500 || res.status === 429 || res.status === 408 || res.status === 403;
        const err = new CrawlError(`Crawl4AI crawl failed (${res.status}): ${text.slice(0, 220)}`, {
          isTransient,
          statusCode: res.status,
          isUnreachable: res.status >= 500 || res.status === 403 || res.status === 530,
        });
        if (isTransient && attempt === 0 && res.status < 520) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        throw err;
      }

      if (contentType && !contentType.includes('json')) {
        const txt = await res.text();
        throw new CrawlError(`Crawl4AI returned non-JSON response (${contentType}): ${txt.slice(0, 140)}`, {
          isTransient: true,
          isUnreachable: true,
        });
      }

      const payload = (await res.json()) as Crawl4AIResponsePayload;
      if (payload.success === false && !Array.isArray(payload.results)) {
        throw new CrawlError(payload.detail || payload.error || 'Crawl4AI returned an unsuccessful response.', {
          isTransient: true,
          isUnreachable: false,
        });
      }

      const rawItems: Crawl4AIResultItem[] = Array.isArray(payload.results)
        ? payload.results
        : [
            {
              url: payload.url || urls[0],
              success: payload.success ?? true,
              markdown: payload.markdown,
              links: payload.links,
            },
          ];

      const pages: Array<{ url: string; markdown: string; internalLinks: string[] }> = [];
      for (let i = 0; i < rawItems.length; i++) {
        const item = rawItems[i];
        if (item.success === false) continue;
        const pageUrl = item.url || urls[i] || urls[0];
        const markdown = extractMarkdown(item);
        const internalLinks = extractInternalLinks(pageUrl, item, markdown);
        pages.push({ url: pageUrl, markdown, internalLinks });
      }
      return pages;
    } catch (err) {
      lastErr = err;
      if (err instanceof CrawlError && !err.isTransient) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const isNetworkUnreachable = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|EAI_AGAIN|fetch failed|connect ECONN|non-JSON|Cloudflare/i.test(msg);
      const looksTransient =
        err instanceof CrawlError
          ? err.isTransient
          : /timeout|timed out|abort|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network|socket/i.test(msg);
      if (looksTransient && attempt === 0 && !isNetworkUnreachable) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      if (err instanceof CrawlError) throw err;
      throw new CrawlError(msg, { isTransient: looksTransient, isUnreachable: isNetworkUnreachable });
    }
  }
  throw lastErr instanceof Error ? lastErr : new CrawlError('Crawl4AI batch crawl failed', { isTransient: true });
}

async function crawl4aiMap(endpointUrl: string, apiToken: string, url: string): Promise<{
  rootPage: { url: string; markdown: string } | null;
  links: string[];
}> {
  const results = await crawl4aiCrawlBatch(endpointUrl, apiToken, [url]);
  const first = results[0];
  if (!first) {
    return { rootPage: null, links: [url] };
  }
  const uniqueLinks = Array.from(new Set([url, ...first.internalLinks])).slice(0, 30);
  return {
    rootPage: first.markdown ? { url: first.url, markdown: first.markdown } : null,
    links: uniqueLinks,
  };
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

export function extractHtmlStructuredMetaAndMarkdown(
  pageUrl: string,
  html: string
): { markdown: string; internalLinks: string[] } {
  const metaLines: string[] = [];
  const internalLinks: string[] = [];
  const baseParsed = new URL(pageUrl);

  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (titleMatch?.[1]) {
    const t = decodeBasicEntities(titleMatch[1].replace(/\s+/g, ' ').trim());
    if (t) metaLines.push(`[META:TITLE] ${t}`);
  }

  const descMatch =
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i.exec(html) ||
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i.exec(html);
  if (descMatch?.[1]) {
    metaLines.push(`[META:DESCRIPTION] ${decodeBasicEntities(descMatch[1].trim())}`);
  }

  // Extract JSON-LD structured business / founder / rating / address metadata
  const ldRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch: RegExpExecArray | null;
  while ((ldMatch = ldRe.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(ldMatch[1].trim()) as unknown;
      const nodes = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { '@graph'?: unknown[] })['@graph'])
        ? (parsed as { '@graph': unknown[] })['@graph']
        : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const obj = node as Record<string, unknown>;
        if (typeof obj.name === 'string' && obj.name.trim()) {
          const t = String(obj['@type'] || '');
          if (/person/i.test(t)) {
            metaLines.push(`[META:DECISION_MAKER] ${obj.name.trim()} | ${String(obj.jobTitle || 'Leadership')}`);
          } else {
            metaLines.push(`[META:BUSINESS_NAME] ${obj.name.trim()}`);
          }
        }
        if (typeof obj.telephone === 'string' && obj.telephone.trim()) {
          metaLines.push(`tel:${obj.telephone.trim()}`);
        }
        if (typeof obj.email === 'string' && obj.email.trim()) {
          metaLines.push(`mailto:${obj.email.trim()}`);
        }
        if (obj.founder && typeof obj.founder === 'object') {
          const founder = obj.founder as Record<string, unknown>;
          if (typeof founder.name === 'string' && founder.name.trim()) {
            metaLines.push(`[META:DECISION_MAKER] ${founder.name.trim()} | Founder`);
          }
        }
        if (obj.address && typeof obj.address === 'object') {
          const addr = obj.address as Record<string, unknown>;
          const locParts = [addr.streetAddress, addr.addressLocality, addr.addressRegion, addr.postalCode]
            .filter((x) => typeof x === 'string' && x.trim())
            .map((x) => String(x).trim());
          if (locParts.length > 0) metaLines.push(`[META:LOCATION] ${locParts.join(', ')}`);
        }
        if (obj.areaServed) {
          const areas = Array.isArray(obj.areaServed) ? obj.areaServed : [obj.areaServed];
          const names = areas
            .map((a) => (typeof a === 'string' ? a : typeof a === 'object' && a ? String((a as { name?: string }).name || '') : ''))
            .filter(Boolean);
          if (names.length > 0) metaLines.push(`[META:AREA_SERVED] ${names.join(', ')}`);
        }
        if (obj.aggregateRating && typeof obj.aggregateRating === 'object') {
          const ar = obj.aggregateRating as Record<string, unknown>;
          if (ar.ratingValue) {
            metaLines.push(`${ar.ratingValue} stars (${ar.reviewCount || ar.ratingCount || ''} reviews)`);
          }
        }
        if (typeof obj.openingHours === 'string') {
          metaLines.push(`[META:OPENING_HOURS] ${obj.openingHours}`);
        }
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  }

  metaLines.push(`[META:PROTOCOL] ${baseParsed.protocol.replace(':', '')}`);
  const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  metaLines.push(`[META:HAS_VIEWPORT] ${hasViewport ? 'true' : 'false'}`);

  if (/<form[\s>]/i.test(html)) {
    metaLines.push('[META:HAS_FORM] true');
  }

  // Extract links, mailto, tel, GBP maps URLs, and social profile URLs
  const hrefRe = /href=["']([^"']+)["']/gi;
  let hm: RegExpExecArray | null;
  while ((hm = hrefRe.exec(html)) !== null) {
    const href = hm[1].trim();
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) continue;
    if (/^(mailto:|tel:)/i.test(href)) {
      metaLines.push(href);
      continue;
    }
    if (/google\.com\/maps|maps\.app\.goo\.gl|g\.page\//i.test(href)) {
      metaLines.push(href);
    }
    if (
      /(?:facebook\.com|instagram\.com|linkedin\.com|youtube\.com|tiktok\.com|twitter\.com|x\.com)\//i.test(href) &&
      !/(?:sharer|intent\/tweet|share\.php|plugins\/)/i.test(href)
    ) {
      metaLines.push(`[META:SOCIAL_LINK] ${href}`);
    }
    try {
      const resolved = new URL(href, baseParsed);
      resolved.hash = '';
      if (resolved.hostname.toLowerCase() === baseParsed.hostname.toLowerCase()) {
        validateExternalHttpUrl(resolved.toString());
        internalLinks.push(resolved.toString());
      }
    } catch {
      // Ignore non-external or invalid URLs
    }
  }

  // Convert body HTML to clean Markdown preserving headings & paragraphs
  const cleanHtml = html
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl, txt) => `\n${'#'.repeat(Number(lvl))} ${txt.replace(/<[^>]+>/g, ' ').trim()}\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, txt) => `\n- ${txt.replace(/<[^>]+>/g, ' ').trim()}`)
    .replace(/<\/(?:p|div|section|article|header|footer|tr|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const textBody = decodeBasicEntities(cleanHtml)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();

  const metaHeader = metaLines.length > 0 ? `${Array.from(new Set(metaLines)).join('\n')}\n\n` : '';
  return {
    markdown: `${metaHeader}${textBody}`.trim(),
    internalLinks: Array.from(new Set(internalLinks)).slice(0, 30),
  };
}

async function directHttpFetchPage(url: string, timeoutMs = 12000): Promise<{ url: string; markdown: string; internalLinks: string[] } | null> {
  validateExternalHttpUrl(url);
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new CrawlError(`HTTP ${res.status} fetching ${url}`, {
      isTransient: res.status >= 500 || res.status === 429 || res.status === 408,
      statusCode: res.status,
    });
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType && !contentType.includes('text/') && !contentType.includes('html') && !contentType.includes('xml') && !contentType.includes('json')) {
    return null;
  }
  const finalUrl = res.url || url;
  const body = await res.text();
  if (!body || !body.trim()) return null;
  if (contentType.includes('text/plain') || contentType.includes('text/markdown')) {
    return { url: finalUrl, markdown: body.trim(), internalLinks: [] };
  }
  const extracted = extractHtmlStructuredMetaAndMarkdown(finalUrl, body);
  return { url: finalUrl, markdown: extracted.markdown, internalLinks: extracted.internalLinks };
}

async function directHttpCrawlWebsite(
  targetUrl: string,
  maxPages: number
): Promise<Array<{ url: string; markdown: string }>> {
  console.log(`[Crawler-Fallback] Direct HTTP parallel fetch starting for ${targetUrl} (maxPages=${maxPages})`);
  const root = await directHttpFetchPage(targetUrl, 12000);
  if (!root || !root.markdown) {
    throw new CrawlError(`Could not extract readable content from ${targetUrl}.`, { isTransient: true });
  }

  const pagesToCrawl = selectRelevantUrls(targetUrl, root.internalLinks, maxPages);
  const seen = new Set<string>([canonicalUrlKey(targetUrl), canonicalUrlKey(root.url)]);
  const scrapedPages: Array<{ url: string; markdown: string }> = [{ url: root.url, markdown: root.markdown }];

  const remaining = pagesToCrawl.filter((u) => !seen.has(canonicalUrlKey(u)));
  if (remaining.length > 0) {
    const results = await Promise.allSettled(remaining.map((u) => directHttpFetchPage(u, 10000)));
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value && r.value.markdown && !seen.has(canonicalUrlKey(r.value.url))) {
        seen.add(canonicalUrlKey(r.value.url));
        scrapedPages.push({ url: r.value.url, markdown: r.value.markdown });
      }
    }
  }
  console.log(`[Crawler-Fallback] Extracted ${scrapedPages.length} page(s) via direct HTTP for ${targetUrl}`);
  return scrapedPages;
}

function getMaxPagesForDepth(depth: ResearchDepth): number {
  if (depth === 'fast') return 3;
  if (depth === 'deep') return 8;
  return 5;
}

function selectRelevantUrls(baseUrl: string, discovered: string[], maxPages = 5): string[] {
  const priorityKeywords = [
    'about',
    'team',
    'staff',
    'leadership',
    'owner',
    'founder',
    'service',
    'product',
    'solution',
    'pricing',
    'plan',
    'package',
    'inventory',
    'vehicle',
    'car',
    'model',
    'truck',
    'suv',
    'financ',
    'special',
    'part',
    'treatment',
    'patient',
    'dental',
    'medical',
    'insurance',
    'practice',
    'provider',
    'menu',
    'catalog',
    'demo',
    'consultation',
    'support',
    'portal',
    'contact',
    'review',
    'testimonial',
    'area',
    'location',
    'commercial',
    'residential',
    'repair',
    'install',
    'emergency',
    'book',
    'appointment',
    'schedule',
    'quote',
    'estimate',
    'faq',
    'how-it-works',
  ];

  const seenKeys = new Set<string>();
  const unique: string[] = [];
  for (const raw of [baseUrl, ...discovered]) {
    try {
      const validated = validateExternalHttpUrl(raw).toString();
      if (/\.(pdf|jpg|jpeg|png|gif|svg|webp|mp4|zip|css|js)$/i.test(validated)) continue;
      const key = canonicalUrlKey(validated);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      unique.push(validated);
    } catch {
      // Skip invalid or non-external URLs
    }
  }

  const baseKey = canonicalUrlKey(baseUrl);
  const scored = unique.map((u) => {
    const lower = u.toLowerCase();
    let score = canonicalUrlKey(u) === baseKey ? 100 : 0;
    for (const kw of priorityKeywords) {
      if (lower.includes(kw)) score += 12;
    }
    if (/\/(?:privacy|terms|cookie|cart|checkout|wp-content|tag|category)\b/i.test(lower)) {
      score -= 40;
    }
    return { url: u, score };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, maxPages))
    .map((s) => s.url);
}

export async function testCrawl4AIConnection(
  rawBaseUrl: string,
  apiToken = ''
): Promise<{ ok: boolean; message: string }> {
  let baseUrl = '';
  try {
    baseUrl = normalizeCrawl4AIBaseUrl(rawBaseUrl);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Invalid Crawl4AI endpoint URL.' };
  }
  if (!baseUrl) {
    return { ok: false, message: 'Crawl4AI private API endpoint URL is missing.' };
  }
  crawlEndpointHealth.delete(baseUrl);

  try {
    const healthRes = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      headers: apiToken.trim() ? { Authorization: `Bearer ${apiToken.trim()}` } : undefined,
      signal: AbortSignal.timeout(10000),
    });
    if (!healthRes.ok) {
      const txt = await healthRes.text();
      markEndpointUnhealthy(baseUrl, `HTTP ${healthRes.status}`);
      return {
        ok: false,
        message: `Crawl4AI /health returned ${healthRes.status}: ${txt.slice(0, 160)}`,
      };
    }

    const pages = await crawl4aiCrawlBatch(baseUrl, apiToken, ['https://example.com'], 30000);
    if (pages.length === 0 || !pages[0].markdown) {
      return {
        ok: false,
        message: 'Crawl4AI /health responded, but /crawl did not return readable Markdown.',
      };
    }
    markEndpointHealthy(baseUrl);

    return {
      ok: true,
      message: `Crawl4AI private endpoint verified at ${baseUrl} (/health & Markdown crawling operational).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Crawl4AI connection test failed.';
    markEndpointUnhealthy(baseUrl, msg);
    return {
      ok: false,
      message: msg,
    };
  }
}

export interface ResearchLeadOptions {
  force?: boolean;
  managedByQueue?: boolean;
  cachedCrawl?: { sourceUrls: string[]; rawCombinedMarkdown: string } | null;
  contextBudgetOverride?: number;
  allowPartialFallback?: boolean;
  researchDepth?: ResearchDepth;
  onCrawlSuccess?: (crawl: {
    sourceUrls: string[];
    rawCombinedMarkdown: string;
    crawlEndpointUsed?: string;
    crawlStatus?: string;
    crawlError?: string;
  }) => Promise<void> | void;
  onStage?: (
    stage: string,
    progressPct: number,
    meta?: {
      providerAttempted?: string;
      modelAttempted?: string;
      keyIdUsed?: string;
      keyNameUsed?: string;
      crawlEndpointUsed?: string;
      crawlStatus?: string;
      crawlError?: string;
    }
  ) => Promise<void> | void;
  onProviderAttempt?: (provider: string, model: string, keyId?: string, keyName?: string) => Promise<void> | void;
}

export async function researchLeadWebsiteWithMeta(
  organizationId: string,
  leadId: string,
  options?: ResearchLeadOptions
): Promise<{
  research: LeadResearch;
  providerUsed: string;
  modelUsed: string;
  keyIdUsed: string;
  keyNameUsed: string;
  crawlEndpointUsed: string;
  crawlStatus: string;
  crawlError: string;
}> {
  const lead = await db.getLead(organizationId, leadId);
  if (!lead) throw new Error('Lead not found.');
  if (!lead.website) {
    await db.updateLead(organizationId, leadId, { research_status: 'skipped', research_error: '' });
    throw new Error('Lead has no website URL to crawl.');
  }

  if (!options?.force && lead.research_status === 'completed') {
    const existingResearch = await db.getLeadResearch(organizationId, leadId);
    if (existingResearch) {
      return {
        research: existingResearch,
        providerUsed: 'cached',
        modelUsed: 'cached',
        keyIdUsed: '',
        keyNameUsed: '',
        crawlEndpointUsed: 'cache',
        crawlStatus: 'cached',
        crawlError: '',
      };
    }
  }

  const parsedUrl = validateExternalHttpUrl(lead.website);
  const targetUrl = parsedUrl.toString();
  const urlCacheKey = canonicalUrlKey(targetUrl);

  await db.updateLead(organizationId, leadId, {
    research_status: 'researching',
    research_error: '',
  });
  broadcastToOrg(organizationId, 'lead:updated', { leadId, research_status: 'researching' });

  let crawlEndpointUsed = '';
  let crawlStatus = 'http_fallback';
  let crawlError = '';

  try {
    const [crawl4aiConfig, settings] = await Promise.all([
      getCrawl4AIConfig(organizationId),
      db.getSettings(organizationId),
    ]);
    const researchDepth: ResearchDepth = options?.researchDepth || settings.research_depth || 'standard';
    const maxPages = getMaxPagesForDepth(researchDepth);

    let sourceUrls: string[] = [];
    let rawCombinedMarkdown = '';

    // Reuse cached crawl from current job retry or TTL crawl_cache when valid
    if (options?.cachedCrawl?.rawCombinedMarkdown && options.cachedCrawl.sourceUrls.length > 0) {
      sourceUrls = options.cachedCrawl.sourceUrls;
      rawCombinedMarkdown = options.cachedCrawl.rawCombinedMarkdown;
      crawlEndpointUsed = 'job_cache';
      crawlStatus = 'cached';
      console.log(`[ResearchEngine] Reusing job cached crawl (${sourceUrls.length} page(s)) for ${targetUrl}`);
      await options?.onStage?.('extracting', 38, { crawlEndpointUsed, crawlStatus, crawlError });
    } else {
      const dbCached = !options?.force ? await db.getCrawlCache(urlCacheKey).catch(() => null) : null;
      if (dbCached && dbCached.raw_markdown && dbCached.source_urls.length > 0) {
        sourceUrls = dbCached.source_urls;
        rawCombinedMarkdown = dbCached.raw_markdown;
        crawlEndpointUsed = 'crawl_cache';
        crawlStatus = 'cached';
        console.log(`[ResearchEngine] Hit crawl_cache (${sourceUrls.length} page(s)) for ${targetUrl}`);
        await options?.onCrawlSuccess?.({ sourceUrls, rawCombinedMarkdown, crawlEndpointUsed, crawlStatus });
        await options?.onStage?.('extracting', 38, { crawlEndpointUsed, crawlStatus, crawlError });
      } else {
        await options?.onStage?.('crawling', 15);
        const scrapedPages: Array<{ url: string; markdown: string }> = [];
        const crawlErrors: string[] = [];

        // Try each configured Crawl4AI endpoint (primary tunnel, then secondary/local)
        for (const endpoint of crawl4aiConfig.endpoints) {
          if (crawl4aiConfig.endpoints.length > 1) {
            const cool = isEndpointInCooldown(endpoint);
            if (cool.cooling) {
              crawlErrors.push(`${endpoint}: ${cool.reason}`);
              continue;
            }
          }
          try {
            await ensureEndpointHealthy(endpoint, crawl4aiConfig.apiToken);
            const { rootPage, links: discoveredLinks } = await crawl4aiMap(endpoint, crawl4aiConfig.apiToken, targetUrl);
            const pagesToCrawl = selectRelevantUrls(targetUrl, discoveredLinks, maxPages);
            const seenScraped = new Set<string>();

            if (rootPage) {
              scrapedPages.push(rootPage);
              seenScraped.add(canonicalUrlKey(rootPage.url));
              seenScraped.add(canonicalUrlKey(targetUrl));
            }

            const remainingUrls = pagesToCrawl.filter((u) => !seenScraped.has(canonicalUrlKey(u)));
            if (remainingUrls.length > 0) {
              try {
                const subPages = await crawl4aiCrawlBatch(endpoint, crawl4aiConfig.apiToken, remainingUrls);
                for (const page of subPages) {
                  if (page.markdown && !seenScraped.has(canonicalUrlKey(page.url))) {
                    scrapedPages.push({ url: page.url, markdown: page.markdown });
                    seenScraped.add(canonicalUrlKey(page.url));
                  }
                }
              } catch {
                // Parallel individual subpage fallback via same Crawl4AI endpoint
                const settled = await Promise.allSettled(
                  remainingUrls.map((pageUrl) => crawl4aiCrawlBatch(endpoint, crawl4aiConfig.apiToken, [pageUrl]))
                );
                for (const item of settled) {
                  if (item.status === 'fulfilled') {
                    for (const page of item.value) {
                      if (page.markdown && !seenScraped.has(canonicalUrlKey(page.url))) {
                        scrapedPages.push({ url: page.url, markdown: page.markdown });
                        seenScraped.add(canonicalUrlKey(page.url));
                      }
                    }
                  }
                }
              }
            }

            if (scrapedPages.length > 0) {
              markEndpointHealthy(endpoint);
              crawlEndpointUsed = endpoint;
              crawlStatus = 'crawl4ai_ok';
              break;
            }
            const emptyMsg = `Crawl4AI ${endpoint} returned 0 readable pages for ${targetUrl}`;
            crawlErrors.push(emptyMsg);
          } catch (crawlErr) {
            const errMsg = crawlErr instanceof Error ? crawlErr.message : String(crawlErr);
            crawlErrors.push(`${endpoint}: ${errMsg}`);
            if (crawlErr instanceof CrawlError && crawlErr.isUnreachable) {
              markEndpointUnhealthy(endpoint, errMsg);
            }
            console.warn(`[Crawl4AI] Endpoint failed (${endpoint}): ${errMsg}`);
          }
        }

        // Tier 2: Fall back to built-in direct multi-page HTTP crawler if Crawl4AI endpoints failed or blocked
        if (scrapedPages.length === 0) {
          crawlError = crawlErrors.join(' | ').slice(0, 400);
          try {
            console.log(`[ResearchEngine] Crawl4AI failed/blocked for ${targetUrl}; attempting direct HTTP crawler fallback.`);
            const fallbackPages = await directHttpCrawlWebsite(targetUrl, maxPages);
            scrapedPages.push(...fallbackPages);
            crawlEndpointUsed = 'direct_http';
            crawlStatus = 'http_fallback';
          } catch (httpErr) {
            const httpMsg = httpErr instanceof Error ? httpErr.message : String(httpErr);
            crawlErrors.push(`Direct HTTP: ${httpMsg}`);
          }
        }

        // Tier 3: Final fallback to AI estimated partial research profile if all crawlers failed (e.g. WAF/Cloudflare protection)
        if (scrapedPages.length === 0) {
          crawlError = crawlErrors.join(' | ').slice(0, 400);
          console.log(`[ResearchEngine] Target ${targetUrl} protected or unreachable (${crawlError || 'guarded'}). Generating AI estimated partial research profile.`);
          scrapedPages.push({
            url: targetUrl,
            markdown: `# ${lead.company_name || targetUrl}\n\nWebsite: ${targetUrl}\nIndustry: ${lead.industry || 'General'}\nNote: Direct website crawling encountered a connection/security block or WAF/Cloudflare challenge (${crawlError || 'guarded'}). Profile estimated from domain & industry metadata.`,
          });
          crawlEndpointUsed = 'ai_estimation_fallback';
          crawlStatus = 'partial_fallback';
        }
        recordCrawlOutcome(true);

        sourceUrls = scrapedPages.map((p) => p.url);
        rawCombinedMarkdown = scrapedPages
          .map((p) => `### SOURCE: ${p.url}\n\n${p.markdown}`)
          .join('\n\n---\n\n');

        await db
          .setCrawlCache({
            urlKey: urlCacheKey,
            canonicalUrl: targetUrl,
            sourceUrls,
            rawMarkdown: rawCombinedMarkdown.slice(0, 60000),
          })
          .catch(() => {});
        await options?.onCrawlSuccess?.({
          sourceUrls,
          rawCombinedMarkdown: rawCombinedMarkdown.slice(0, 60000),
          crawlEndpointUsed,
          crawlStatus,
          crawlError,
        });
        await options?.onStage?.('extracting', 38, { crawlEndpointUsed, crawlStatus, crawlError });
      }
    }

    const depthTokenMultiplier = researchDepth === 'deep' ? 1.35 : researchDepth === 'fast' ? 0.75 : 1;
    const baseTokenBudget = options?.contextBudgetOverride
      ? Math.max(750, options.contextBudgetOverride)
      : Math.max(800, Math.min(12000, Math.round((settings.research_input_token_budget || 2800) * depthTokenMultiplier)));
    const maxSanitizedChars = Math.max(2400, Math.min(26000, Math.floor(baseTokenBudget * 6.5)));
    const { cleanedText: combinedMarkdown } = sanitizeAndChunkWebsiteMarkdown(rawCombinedMarkdown, maxSanitizedChars);

    await options?.onStage?.('analyzing', 65, { crawlEndpointUsed, crawlStatus, crawlError });
    const { research: analysis, providerUsed, modelUsed, keyIdUsed, keyNameUsed } = await runResearchAnalysisWithMeta(
      organizationId,
      lead,
      sourceUrls,
      combinedMarkdown,
      {
        contextBudgetOverride: options?.contextBudgetOverride,
        onProviderAttempt: options?.onProviderAttempt,
        allowPartialFallback: options?.allowPartialFallback ?? !options?.managedByQueue,
        researchDepth,
        rawContentForSignals: rawCombinedMarkdown,
        isCrawlPartialFallback: crawlStatus === 'partial_fallback',
      }
    );

    await options?.onStage?.('saving', 90, {
      providerAttempted: providerUsed,
      modelAttempted: modelUsed,
      keyIdUsed,
      keyNameUsed,
      crawlEndpointUsed,
      crawlStatus,
      crawlError,
    });
    const saved = await db.upsertLeadResearch(organizationId, leadId, analysis);
    const nowIso = new Date().toISOString();
    await db.updateLead(organizationId, leadId, {
      research_status: 'completed',
      research_error: '',
      last_researched_at: nowIso,
    });
    await options?.onStage?.('completed', 100, {
      providerAttempted: providerUsed,
      modelAttempted: modelUsed,
      keyIdUsed,
      keyNameUsed,
      crawlEndpointUsed,
      crawlStatus,
      crawlError,
    });

    console.log(
      `[ResearchEngine] Completed lead=${leadId} (${lead.company_name || lead.email}) depth=${researchDepth} pages=${saved.source_urls.length} confidence=${saved.confidence_score}% provider=${providerUsed}/${modelUsed} key=${keyNameUsed || keyIdUsed || 'n/a'} crawl=${crawlStatus}(${crawlEndpointUsed || 'n/a'})`
    );

    const log = await db.logActivity({
      organization_id: organizationId,
      actor_id: null,
      entity_type: 'lead',
      entity_id: leadId,
      action: 'research_completed',
      summary: `Researched ${lead.company_name || lead.email} (${saved.source_urls.length} pages, ${researchDepth}, confidence ${saved.confidence_score}%, ${providerUsed}/${modelUsed}${saved.is_partial ? ', partial' : ''})`,
      level: 'info',
    });

    broadcastToOrg(organizationId, 'lead:researched', { leadId, research: saved });
    broadcastToOrg(organizationId, 'activity:logged', log);

    return {
      research: saved,
      providerUsed,
      modelUsed,
      keyIdUsed,
      keyNameUsed,
      crawlEndpointUsed,
      crawlStatus,
      crawlError,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const classified = classifyAiError(err);
    const isCrawlTransient = err instanceof CrawlError ? err.isTransient : false;

    if (
      options?.managedByQueue &&
      (isCrawlTransient || classified.isTransient || classified.status === 'rate_limited' || classified.isJsonValidation)
    ) {
      // Queue worker will put job into retrying / cooldown; keep lead research_status pending rather than failed or completed
      await db.updateLead(organizationId, leadId, {
        research_status: 'pending',
        research_error: msg.slice(0, 500),
      });
      broadcastToOrg(organizationId, 'lead:updated', {
        leadId,
        research_status: 'pending',
        research_error: msg.slice(0, 240),
      });
      throw err;
    }

    await db.updateLead(organizationId, leadId, {
      research_status: 'failed',
      research_error: msg.slice(0, 500),
    });
    const log = await db.logActivity({
      organization_id: organizationId,
      actor_id: null,
      entity_type: 'lead',
      entity_id: leadId,
      action: 'research_failed',
      summary: `Research failed for ${lead.company_name || lead.email}: ${msg}`,
      level: 'error',
    });
    broadcastToOrg(organizationId, 'lead:updated', { leadId, research_status: 'failed', research_error: msg });
    broadcastToOrg(organizationId, 'activity:logged', log);
    await sendDiscordNotification(organizationId, {
      type: 'system_error',
      title: 'Lead Research Error',
      message: `Failed researching ${lead.company_name || lead.email}: ${msg}`,
    }).catch(() => {});
    throw err;
  }
}

export async function researchLeadWebsite(
  organizationId: string,
  leadId: string,
  options?: ResearchLeadOptions
): Promise<LeadResearch> {
  const { research } = await researchLeadWebsiteWithMeta(organizationId, leadId, options);
  return research;
}
