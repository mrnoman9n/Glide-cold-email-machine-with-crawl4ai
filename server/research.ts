import { classifyAiError, runResearchAnalysisWithMeta } from './ai.ts';
import { decryptSecret, validateExternalHttpUrl } from './crypto.ts';
import { db } from './db.ts';
import { sendDiscordNotification } from './discord.ts';
import { sanitizeAndChunkWebsiteMarkdown } from './research-sanitize.ts';
import type { LeadResearch } from './types.ts';
import { broadcastToOrg } from './ws.ts';

export interface Crawl4AIConfig {
  baseUrl: string;
  apiToken: string;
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
  const rawBaseUrl =
    settings.crawl4ai_base_url?.trim() ||
    process.env.CRAWL4AI_BASE_URL?.trim() ||
    process.env.CRAWL4AI_API_URL?.trim() ||
    '';
  let baseUrl = '';
  if (rawBaseUrl) {
    try {
      baseUrl = normalizeCrawl4AIBaseUrl(rawBaseUrl);
    } catch {
      baseUrl = '';
    }
  }
  const fromDbToken = decryptSecret(settings.crawl4ai_token_enc);
  const apiToken = fromDbToken || process.env.CRAWL4AI_API_TOKEN?.trim() || '';
  return { baseUrl, apiToken };
}

export class CrawlError extends Error {
  isTransient: boolean;
  statusCode?: number;
  constructor(message: string, options?: { isTransient?: boolean; statusCode?: number }) {
    super(message);
    this.name = 'CrawlError';
    this.isTransient = options?.isTransient ?? true;
    this.statusCode = options?.statusCode;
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
  config: Crawl4AIConfig,
  urls: string[],
  timeoutMs = 28000
): Promise<Array<{ url: string; markdown: string; internalLinks: string[] }>> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${config.baseUrl}/crawl`, {
        method: 'POST',
        headers: buildCrawl4AIHeaders(config.apiToken),
        body: JSON.stringify({ urls }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const text = await res.text();
        const isTransient = res.status >= 500 || res.status === 429 || res.status === 408;
        const err = new CrawlError(`Crawl4AI crawl failed (${res.status}): ${text.slice(0, 220)}`, {
          isTransient,
          statusCode: res.status,
        });
        if (isTransient && attempt === 0) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        throw err;
      }

      const payload = (await res.json()) as Crawl4AIResponsePayload;
      if (payload.success === false && !Array.isArray(payload.results)) {
        throw new CrawlError(payload.detail || payload.error || 'Crawl4AI returned an unsuccessful response.', {
          isTransient: true,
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
      const looksTransient =
        err instanceof CrawlError
          ? err.isTransient
          : /timeout|timed out|abort|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network|socket/i.test(msg);
      if (looksTransient && attempt === 0) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      if (err instanceof CrawlError) throw err;
      throw new CrawlError(msg, { isTransient: looksTransient });
    }
  }
  throw lastErr instanceof Error ? lastErr : new CrawlError('Crawl4AI batch crawl failed', { isTransient: true });
}

async function crawl4aiMap(config: Crawl4AIConfig, url: string): Promise<{
  rootPage: { url: string; markdown: string } | null;
  links: string[];
}> {
  const results = await crawl4aiCrawlBatch(config, [url]);
  const first = results[0];
  if (!first) {
    return { rootPage: null, links: [url] };
  }
  const uniqueLinks = Array.from(new Set([url, ...first.internalLinks])).slice(0, 24);
  return {
    rootPage: first.markdown ? { url: first.url, markdown: first.markdown } : null,
    links: uniqueLinks,
  };
}

function selectRelevantUrls(baseUrl: string, discovered: string[]): string[] {
  const priorityKeywords = [
    'service',
    'about',
    'contact',
    'repair',
    'install',
    'hvac',
    'plumb',
    'roof',
    'electr',
    'emergency',
    'book',
    'schedule',
  ];

  const seenKeys = new Set<string>();
  const unique: string[] = [];
  for (const raw of [baseUrl, ...discovered]) {
    try {
      const validated = validateExternalHttpUrl(raw).toString();
      if (/\.(pdf|jpg|jpeg|png|gif|svg|webp|mp4|zip)$/i.test(validated)) continue;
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
      if (lower.includes(kw)) score += 10;
    }
    return { url: u, score };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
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

  try {
    const healthRes = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      headers: apiToken.trim() ? { Authorization: `Bearer ${apiToken.trim()}` } : undefined,
      signal: AbortSignal.timeout(10000),
    });
    if (!healthRes.ok) {
      const txt = await healthRes.text();
      return {
        ok: false,
        message: `Crawl4AI /health returned ${healthRes.status}: ${txt.slice(0, 160)}`,
      };
    }

    const pages = await crawl4aiCrawlBatch({ baseUrl, apiToken }, ['https://example.com'], 30000);
    if (pages.length === 0 || !pages[0].markdown) {
      return {
        ok: false,
        message: 'Crawl4AI /health responded, but /crawl did not return readable Markdown.',
      };
    }

    return {
      ok: true,
      message: `Crawl4AI private endpoint verified at ${baseUrl} (/health & Markdown crawling operational).`,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Crawl4AI connection test failed.',
    };
  }
}

export interface ResearchLeadOptions {
  force?: boolean;
  managedByQueue?: boolean;
  cachedCrawl?: { sourceUrls: string[]; rawCombinedMarkdown: string } | null;
  contextBudgetOverride?: number;
  allowPartialFallback?: boolean;
  onCrawlSuccess?: (crawl: { sourceUrls: string[]; rawCombinedMarkdown: string }) => Promise<void> | void;
  onStage?: (
    stage: string,
    progressPct: number,
    meta?: { providerAttempted?: string; modelAttempted?: string }
  ) => Promise<void> | void;
  onProviderAttempt?: (provider: string, model: string) => Promise<void> | void;
}

export async function researchLeadWebsiteWithMeta(
  organizationId: string,
  leadId: string,
  options?: ResearchLeadOptions
): Promise<{ research: LeadResearch; providerUsed: string; modelUsed: string }> {
  const lead = await db.getLead(organizationId, leadId);
  if (!lead) throw new Error('Lead not found.');
  if (!lead.website) {
    await db.updateLead(organizationId, leadId, { research_status: 'skipped', research_error: '' });
    throw new Error('Lead has no website URL to crawl.');
  }

  if (!options?.force && lead.research_status === 'completed') {
    const existingResearch = await db.getLeadResearch(organizationId, leadId);
    if (existingResearch) {
      return { research: existingResearch, providerUsed: 'cached', modelUsed: 'cached' };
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

  try {
    const [crawl4aiConfig, settings] = await Promise.all([
      getCrawl4AIConfig(organizationId),
      db.getSettings(organizationId),
    ]);

    let sourceUrls: string[] = [];
    let rawCombinedMarkdown = '';

    // Reuse cached crawl from current job retry or TTL crawl_cache when valid
    if (options?.cachedCrawl?.rawCombinedMarkdown && options.cachedCrawl.sourceUrls.length > 0) {
      sourceUrls = options.cachedCrawl.sourceUrls;
      rawCombinedMarkdown = options.cachedCrawl.rawCombinedMarkdown;
      await options?.onStage?.('sanitizing', 40);
    } else {
      const dbCached = !options?.force ? await db.getCrawlCache(urlCacheKey).catch(() => null) : null;
      if (dbCached && dbCached.raw_markdown && dbCached.source_urls.length > 0) {
        sourceUrls = dbCached.source_urls;
        rawCombinedMarkdown = dbCached.raw_markdown;
        await options?.onCrawlSuccess?.({ sourceUrls, rawCombinedMarkdown });
        await options?.onStage?.('sanitizing', 40);
      } else {
        if (!crawl4aiConfig.baseUrl) {
          throw new Error(
            'Crawl4AI private endpoint is not configured. Set CRAWL4AI_BASE_URL in environment variables or Settings.'
          );
        }

        await options?.onStage?.('crawling', 15);
        // Step 1: Crawl root website to map internal links and extract root Markdown
        const { rootPage, links: discoveredLinks } = await crawl4aiMap(crawl4aiConfig, targetUrl);

        // Step 2: Score and select the most relevant business pages (home + up to 3 subpages)
        const pagesToCrawl = selectRelevantUrls(targetUrl, discoveredLinks);
        const scrapedPages: Array<{ url: string; markdown: string }> = [];
        const seenScraped = new Set<string>();

        if (rootPage) {
          scrapedPages.push(rootPage);
          seenScraped.add(canonicalUrlKey(rootPage.url));
          seenScraped.add(canonicalUrlKey(targetUrl));
        }

        // Step 3: Extract Markdown from remaining selected pages
        const remainingUrls = pagesToCrawl.filter((u) => !seenScraped.has(canonicalUrlKey(u)));
        if (remainingUrls.length > 0) {
          try {
            const subPages = await crawl4aiCrawlBatch(crawl4aiConfig, remainingUrls);
            for (const page of subPages) {
              if (page.markdown && !seenScraped.has(canonicalUrlKey(page.url))) {
                scrapedPages.push({ url: page.url, markdown: page.markdown });
                seenScraped.add(canonicalUrlKey(page.url));
              }
            }
          } catch {
            for (const pageUrl of remainingUrls) {
              try {
                const single = await crawl4aiCrawlBatch(crawl4aiConfig, [pageUrl]);
                for (const page of single) {
                  if (page.markdown && !seenScraped.has(canonicalUrlKey(page.url))) {
                    scrapedPages.push({ url: page.url, markdown: page.markdown });
                    seenScraped.add(canonicalUrlKey(page.url));
                  }
                }
              } catch {
                // Continue with other pages if a single subpage fails
              }
            }
          }
        }

        if (scrapedPages.length === 0) {
          throw new CrawlError(`Crawl4AI could not extract readable content from ${targetUrl}.`, {
            isTransient: true,
          });
        }

        sourceUrls = scrapedPages.map((p) => p.url);
        rawCombinedMarkdown = scrapedPages
          .map((p) => `### SOURCE: ${p.url}\n\n${p.markdown}`)
          .join('\n\n---\n\n');

        await db
          .setCrawlCache({
            urlKey: urlCacheKey,
            canonicalUrl: targetUrl,
            sourceUrls,
            rawMarkdown: rawCombinedMarkdown.slice(0, 45000),
          })
          .catch(() => {});
        await options?.onCrawlSuccess?.({ sourceUrls, rawCombinedMarkdown: rawCombinedMarkdown.slice(0, 45000) });
        await options?.onStage?.('sanitizing', 40);
      }
    }

    const inputTokenBudget = options?.contextBudgetOverride
      ? Math.max(750, options.contextBudgetOverride)
      : Math.max(800, Math.min(12000, settings.research_input_token_budget || 2800));
    const maxSanitizedChars = Math.max(2400, Math.min(20000, Math.floor(inputTokenBudget * 6.5)));
    const { cleanedText: combinedMarkdown } = sanitizeAndChunkWebsiteMarkdown(rawCombinedMarkdown, maxSanitizedChars);

    await options?.onStage?.('analyzing', 65);
    const { research: analysis, providerUsed, modelUsed } = await runResearchAnalysisWithMeta(
      organizationId,
      lead,
      sourceUrls,
      combinedMarkdown,
      {
        contextBudgetOverride: options?.contextBudgetOverride,
        onProviderAttempt: options?.onProviderAttempt,
        allowPartialFallback: options?.allowPartialFallback,
      }
    );

    await options?.onStage?.('saving', 90, { providerAttempted: providerUsed, modelAttempted: modelUsed });
    const saved = await db.upsertLeadResearch(organizationId, leadId, analysis);
    const nowIso = new Date().toISOString();
    await db.updateLead(organizationId, leadId, {
      research_status: 'completed',
      research_error: '',
      last_researched_at: nowIso,
    });
    await options?.onStage?.('completed', 100, { providerAttempted: providerUsed, modelAttempted: modelUsed });

    const log = await db.logActivity({
      organization_id: organizationId,
      actor_id: null,
      entity_type: 'lead',
      entity_id: leadId,
      action: 'research_completed',
      summary: `Researched ${lead.company_name || lead.email} (${saved.source_urls.length} pages, confidence ${saved.confidence_score}%, ${providerUsed}/${modelUsed}${saved.is_partial ? ', partial' : ''})`,
      level: 'info',
    });

    broadcastToOrg(organizationId, 'lead:researched', { leadId, research: saved });
    broadcastToOrg(organizationId, 'activity:logged', log);

    return { research: saved, providerUsed, modelUsed };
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
