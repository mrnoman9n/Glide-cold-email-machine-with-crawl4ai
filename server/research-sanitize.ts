import type { Lead } from './types.ts';

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 2.9);
}

const HIGH_SIGNAL_LINE_RE =
  /(?:\b(?:service|services|product|products|inventory|vehicles?|financing|trade-?in|test\s+drive|treatment|patients?|insurance|consultation|demo|repair|install|installation|maintenance|emergency|24\/7|book|booking|schedule|appointment|quote|estimate|about|founder|owner|president|ceo|general\s+manager|team|hours|monday|sunday|licensed|insured|commercial|residential|pricing|call|reviews?|stars?|serving|areas?)\b|(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i;

export interface DeterministicWebsiteSignals {
  verifiedBusinessNames: string[];
  emails: string[];
  phones: string[];
  decisionMakerHints: Array<{ name: string; role: string; source: string }>;
  locations: string[];
  serviceAreas: string[];
  customerFocus: 'residential' | 'commercial' | 'both' | 'unknown';
  contactForms: string[];
  bookingOrChatTools: string[];
  gbpUrls: string[];
  hasGbpSignals: boolean;
  socialLinks: string[];
  hasViewportMeta: boolean | null;
  isHttps: boolean | null;
  onlinePresenceSignals: string[];
  reviewSignals: string[];
  hoursSignals: string[];
  serviceHints: string[];
  contradictions: string[];
  isParkedOrThin: boolean;
  cleanWordCount: number;
}

const GENERIC_EMAIL_LOCAL_RE =
  /^(?:info|contact|hello|support|sales|office|admin|service|services|help|team|noreply|no-reply|donotreply|jobs|careers|billing|accounts|privacy|webmaster)$/i;
const ASSET_OR_PLACEHOLDER_EMAIL_RE =
  /(?:example\.com|domain\.com|email\.com|sentry\.io|wixpress\.com|wordpress\.org|\.(?:png|jpg|jpeg|gif|svg|webp|css|js)$)/i;

function extractEmailsFromText(raw: string): string[] {
  const found = new Set<string>();
  const mailtoRe = /mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;
  let m: RegExpExecArray | null;
  while ((m = mailtoRe.exec(raw)) !== null) {
    const email = m[1].toLowerCase().trim();
    if (!ASSET_OR_PLACEHOLDER_EMAIL_RE.test(email)) found.add(email);
  }
  const plainRe = /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10})\b/g;
  while ((m = plainRe.exec(raw)) !== null) {
    const email = m[1].toLowerCase().trim();
    if (!ASSET_OR_PLACEHOLDER_EMAIL_RE.test(email)) found.add(email);
  }
  return Array.from(found)
    .sort((a, b) => {
      const aGen = GENERIC_EMAIL_LOCAL_RE.test(a.split('@')[0] || '') ? 1 : 0;
      const bGen = GENERIC_EMAIL_LOCAL_RE.test(b.split('@')[0] || '') ? 1 : 0;
      return aGen - bGen;
    })
    .slice(0, 8);
}

function normalizePhoneDigits(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits;
}

function extractPhonesFromText(raw: string): string[] {
  const seenDigits = new Set<string>();
  const out: string[] = [];
  const addPhone = (candidate: string) => {
    const clean = candidate.trim();
    const digits = normalizePhoneDigits(clean);
    if (digits.length < 10 || digits.length > 13) return;
    // Filter fake/repeated numbers like 0000000000 or 1234567890
    if (/^(\d)\1+$/.test(digits) || digits === '1234567890' || digits === '5555555555') return;
    if (seenDigits.has(digits)) return;
    seenDigits.add(digits);
    out.push(clean);
  };

  const telRe = /tel:([+()\d.\-\s]{7,22})/gi;
  let m: RegExpExecArray | null;
  while ((m = telRe.exec(raw)) !== null) {
    addPhone(m[1]);
  }
  const phoneRe = /(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/g;
  while ((m = phoneRe.exec(raw)) !== null) {
    addPhone(m[0]);
  }
  return out.slice(0, 6);
}

function extractDecisionMakerHints(
  raw: string,
  sourceUrls: string[]
): Array<{ name: string; role: string; source: string }> {
  const hints: Array<{ name: string; role: string; source: string }> = [];
  const seen = new Set<string>();
  const fallbackSource =
    sourceUrls.find((u) => /about|team|leadership|founder|owner/i.test(u)) || sourceUrls[0] || 'website';

  const roleWords =
    '(?:Founder|Co-Founder|Owner|President|CEO|Chief Executive Officer|Managing Director|General Manager|Principal|Broker|Practice Owner)';
  const namePattern = '([A-Z][a-z]{1,18}(?:\\s+[A-Z][a-z]{1,20}){1,2})';

  const patterns: Array<{ re: RegExp; nameIdx: number; roleIdx: number }> = [
    { re: new RegExp(`\\b(${roleWords})\\s*[:\\-–|,]\\s*${namePattern}`, 'g'), nameIdx: 2, roleIdx: 1 },
    { re: new RegExp(`${namePattern}\\s*[,\\-–|]\\s*(${roleWords})\\b`, 'g'), nameIdx: 1, roleIdx: 2 },
    {
      re: new RegExp(
        `(?:founded by|owned by|led by|run by)\\s+${namePattern}(?:\\s*\\((${roleWords})\\))?`,
        'gi'
      ),
      nameIdx: 1,
      roleIdx: 2,
    },
  ];

  const badNames = /^(?:contact us|learn more|about us|our team|get started|free quote|home page|read more|privacy policy)$/i;

  for (const { re, nameIdx, roleIdx } of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
      const name = (m[nameIdx] || '').trim();
      const role = (m[roleIdx] || 'Owner / Leadership').trim();
      if (!name || name.length < 4 || name.length > 42 || badNames.test(name)) continue;
      if (/\d/.test(name)) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      hints.push({ name, role, source: fallbackSource });
      if (hints.length >= 4) return hints;
    }
  }

  return hints;
}

function getHostname(rawUrl: string): string {
  try {
    const withScheme = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
    return new URL(withScheme).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function extractDeterministicWebsiteSignals(
  rawContent: string,
  sourceUrls: string[],
  lead?: Partial<Lead>
): DeterministicWebsiteSignals {
  const raw = rawContent || '';
  const lower = raw.toLowerCase();

  // Extract structured page meta injected by crawler if present
  const verifiedBusinessNames: string[] = [];
  const locations: string[] = [];
  const serviceAreas: string[] = [];
  const metaNameRe = /^\[META:BUSINESS_NAME\]\s*(.+)$/gim;
  let m: RegExpExecArray | null;
  while ((m = metaNameRe.exec(raw)) !== null) {
    const val = m[1].trim();
    if (val && !verifiedBusinessNames.includes(val)) verifiedBusinessNames.push(val);
  }
  const metaLocRe = /^\[META:LOCATION\]\s*(.+)$/gim;
  while ((m = metaLocRe.exec(raw)) !== null) {
    const val = m[1].trim();
    if (val && !locations.includes(val)) locations.push(val);
  }
  const metaAreaRe = /^\[META:AREA_SERVED\]\s*(.+)$/gim;
  while ((m = metaAreaRe.exec(raw)) !== null) {
    for (const part of m[1].split(/[,;|]/)) {
      const clean = part.trim();
      if (clean && clean.length <= 60 && !serviceAreas.includes(clean)) serviceAreas.push(clean);
    }
  }

  // Fallback page title / H1 business name extraction
  if (verifiedBusinessNames.length === 0) {
    const titleMatch = /^\[META:TITLE\]\s*(.+)$/im.exec(raw) || /^#\s+([^\n]{3,90})$/m.exec(raw);
    if (titleMatch) {
      const candidate = titleMatch[1]
        .split(/\s+[|\-–—]\s+/)[0]
        .replace(/^https?:\/\//i, '')
        .trim();
      if (candidate && candidate.length >= 2 && candidate.length <= 80 && !/^(home|welcome|index)$/i.test(candidate)) {
        verifiedBusinessNames.push(candidate);
      }
    }
  }

  const emails = extractEmailsFromText(raw);
  const phones = extractPhonesFromText(raw);
  const decisionMakerHints = extractDecisionMakerHints(raw, sourceUrls);

  // Also grab JSON-LD Person / Founder metadata if injected
  const metaDmRe = /^\[META:DECISION_MAKER\]\s*(.+)$/gim;
  while ((m = metaDmRe.exec(raw)) !== null) {
    const parts = m[1].split('|').map((s) => s.trim());
    const name = parts[0] || '';
    const role = parts[1] || 'Owner / Founder';
    if (name && !decisionMakerHints.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
      decisionMakerHints.unshift({ name, role, source: sourceUrls[0] || 'website JSON-LD' });
    }
  }

  // City, State patterns from text
  const cityStateRe = /\b([A-Z][a-zA-Z.\s]{2,24}),\s*(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/g;
  while ((m = cityStateRe.exec(raw)) !== null) {
    const loc = `${m[1].trim()}, ${m[2]}`;
    if (!locations.includes(loc) && locations.length < 5) {
      locations.push(loc);
    }
  }

  const servingRe = /\b(?:serving|areas?\s+we\s+serve|service\s+areas?|proudly\s+serving)\s*[:\-]?\s*([^\n.]{4,110})/gi;
  while ((m = servingRe.exec(raw)) !== null) {
    const snippet = m[1].trim().replace(/\s+/g, ' ');
    if (snippet && !serviceAreas.includes(snippet) && serviceAreas.length < 6) {
      serviceAreas.push(snippet);
    }
  }

  // Residential vs commercial focus
  const resCount = (raw.match(/\bresidential\b|\bhomeowners?\b|\bhouse\b/gi) || []).length;
  const comCount = (raw.match(/\bcommercial\b|\bbusinesses\b|\bindustrial\b|\bfacilit(?:y|ies)\b|\boffices?\b/gi) || []).length;
  let customerFocus: DeterministicWebsiteSignals['customerFocus'] = 'unknown';
  if (resCount > 0 && comCount > 0) customerFocus = 'both';
  else if (resCount > 0) customerFocus = 'residential';
  else if (comCount > 0) customerFocus = 'commercial';

  // Contact forms & booking/chat widgets
  const contactForms: string[] = [];
  if (
    /\[META:HAS_FORM\]/i.test(raw) ||
    /\b(?:contact\s+form|request\s+a?\s*quote|free\s+estimate|get\s+a?\s*quote|request\s+service|submit\s+inquiry|schedule\s+a?\s*test\s+drive|value\s+your\s+trade|apply\s+for\s+financing|new\s+patient\s+form|request\s+an?\s+appointment|book\s+a\s+demo|request\s+consultation)\b/i.test(
      raw
    )
  ) {
    if (/\bfree\s+estimate\b/i.test(raw)) contactForms.push('Free estimate request form');
    else if (/\bschedule\s+a?\s*test\s+drive|value\s+your\s+trade|apply\s+for\s+financing\b/i.test(raw)) {
      contactForms.push('Dealership lead / test-drive / financing form');
    } else if (/\bnew\s+patient|request\s+an?\s+appointment\b/i.test(raw)) {
      contactForms.push('Patient / appointment request form');
    } else if (/\brequest\s+a?\s*quote|get\s+a?\s*quote\b/i.test(raw)) contactForms.push('Quote request form');
    else contactForms.push('Website contact/inquiry form');
  }

  const bookingTools: Array<[string, RegExp]> = [
    ['Calendly', /calendly\.com/i],
    ['ServiceTitan', /servicetitan/i],
    ['Housecall Pro', /housecallpro/i],
    ['Jobber', /getjobber|jobber/i],
    ['Podium', /podium\.com/i],
    ['Birdeye', /birdeye/i],
    ['Weave', /getweave|weave\.com/i],
    ['NexHealth', /nexhealth/i],
    ['Dealer.com / Digital Retail', /dealer\.com|autofi|roadster|carnow|gubagoo/i],
    ['Drift / Intercom / LiveChat', /drift\.com|intercom|livechat|tawk\.to|crisp\.chat|zendesk/i],
    ['Acuity Scheduling', /acuityscheduling/i],
    ['HubSpot Chat/Forms', /hubspot|hsforms/i],
    ['Zenbooker', /zenbooker/i],
    ['Online Booking Link', /\b(?:book\s+now|book\s+online|schedule\s+online|book\s+appointment|schedule\s+service|schedule\s+test\s+drive)\b/i],
  ];
  const bookingOrChatTools = bookingTools.filter(([, re]) => re.test(raw)).map(([label]) => label);

  // Google Business Profile & Review signals
  const gbpUrlMatches = raw.match(/https?:\/\/(?:www\.)?(?:google\.com\/maps|maps\.app\.goo\.gl|g\.page)\/[^\s)"'<]+/gi) || [];
  const gbpUrls = Array.from(new Set(gbpUrlMatches)).slice(0, 4);
  const reviewSignals: string[] = [];
  const ratingRe = /\b([345]\.\d)\s*(?:\/\s*5)?\s*(?:stars?|★|rating)[^\n]{0,40}/gi;
  while ((m = ratingRe.exec(raw)) !== null) {
    const s = m[0].trim().replace(/\s+/g, ' ');
    if (!reviewSignals.includes(s) && reviewSignals.length < 4) reviewSignals.push(s);
  }
  const revCountRe = /\b(\d{2,5})\+?\s*(?:google\s+)?reviews?\b/gi;
  while ((m = revCountRe.exec(raw)) !== null) {
    const s = m[0].trim();
    if (!reviewSignals.some((r) => r.includes(s)) && reviewSignals.length < 4) reviewSignals.push(s);
  }
  const hasGbpSignals =
    gbpUrls.length > 0 || /\bgoogle\s+(?:business|reviews?|maps|rating)\b/i.test(raw);

  // Social media & verified website presence signals
  const socialLinkSet = new Set<string>();
  const metaSocialRe = /^\[META:SOCIAL_LINK\]\s*(.+)$/gim;
  while ((m = metaSocialRe.exec(raw)) !== null) {
    const val = m[1].trim();
    if (val && socialLinkSet.size < 8) socialLinkSet.add(val);
  }
  const inlineSocialMatches =
    raw.match(
      /https?:\/\/(?:www\.)?(?:facebook\.com|instagram\.com|linkedin\.com|youtube\.com|tiktok\.com|twitter\.com|x\.com)\/[^\s)"'<]+/gi
    ) || [];
  for (const sUrl of inlineSocialMatches) {
    if (!/(?:sharer|intent\/tweet|share\.php|plugins\/)/i.test(sUrl) && socialLinkSet.size < 8) {
      socialLinkSet.add(sUrl.trim());
    }
  }
  const socialLinks = Array.from(socialLinkSet);

  const viewportMatch = /^\[META:HAS_VIEWPORT\]\s*(true|false)$/im.exec(raw);
  const hasViewportMeta = viewportMatch ? viewportMatch[1].toLowerCase() === 'true' : null;
  const protoMatch = /^\[META:PROTOCOL\]\s*(https?)$/im.exec(raw);
  const isHttps = protoMatch
    ? protoMatch[1].toLowerCase() === 'https'
    : sourceUrls.some((u) => /^https:\/\//i.test(u))
    ? true
    : sourceUrls.some((u) => /^http:\/\//i.test(u))
    ? false
    : null;

  const onlinePresenceSignals: string[] = [];
  if (isHttps === false) onlinePresenceSignals.push('Website served over non-HTTPS HTTP protocol');
  if (hasViewportMeta === false) onlinePresenceSignals.push('Mobile viewport meta tag missing on crawled HTML');
  if (hasViewportMeta === true) onlinePresenceSignals.push('Mobile viewport meta tag present');
  if (socialLinks.length > 0) {
    const platforms = Array.from(
      new Set(
        socialLinks.map((u) => {
          if (/facebook\.com/i.test(u)) return 'Facebook';
          if (/instagram\.com/i.test(u)) return 'Instagram';
          if (/linkedin\.com/i.test(u)) return 'LinkedIn';
          if (/youtube\.com/i.test(u)) return 'YouTube';
          if (/tiktok\.com/i.test(u)) return 'TikTok';
          return 'X/Twitter';
        })
      )
    );
    onlinePresenceSignals.push(`Linked social profiles: ${platforms.join(', ')}`);
  } else if (sourceUrls.length > 0) {
    onlinePresenceSignals.push('No social media profile links detected on crawled pages');
  }
  if (contactForms.length > 0 && bookingOrChatTools.length === 0) {
    onlinePresenceSignals.push('Static inquiry/estimate form only without live chat or instant online scheduling');
  } else if (bookingOrChatTools.length > 0) {
    onlinePresenceSignals.push(`Interactive booking/chat tools detected: ${bookingOrChatTools.join(', ')}`);
  }

  // Hours / emergency coverage
  const hoursSignals: string[] = [];
  if (/\b24\/7\b|\b24\s*hours\b/i.test(raw)) hoursSignals.push('24/7 availability advertised');
  if (/\bemergency\s+(?:service|repair|dispatch|response)\b/i.test(raw)) hoursSignals.push('Emergency service offered');
  if (/\bsame[-\s]?day\b/i.test(raw)) hoursSignals.push('Same-day service advertised');
  const openHoursRe = /^\[META:OPENING_HOURS\]\s*(.+)$/gim;
  while ((m = openHoursRe.exec(raw)) !== null) {
    hoursSignals.push(m[1].trim());
  }

  // Service & product keywords across industries
  const serviceHintMatches = raw.match(
    /\b(?:hvac|heating|air conditioning|furnace|ac repair|ductless|plumbing|drain cleaning|water heater|sewer|hydro jetting|roofing|shingle|metal roof|storm damage|solar|electrical|panel upgrade|remodeling|landscaping|pest control|car dealership|used cars|new inventory|pre-owned|trade-?in|auto financing|service department|test drive|oil change|brake service|dental|orthodontics|implant|cosmetic dentistry|teeth whitening|invisalign|chiropractic|medspa|med spa|legal|accounting|bookkeeping|web design|seo|marketing|cleaning|janitorial|maintenance|repair|installation)\b/gi
  ) || [];
  const serviceHints = Array.from(new Set(serviceHintMatches.map((s) => s.trim().toLowerCase()))).slice(0, 12);

  // Clean word count & parked/thin check
  const strippedForCount = raw
    .replace(/\[META:[^\]]+\][^\n]*/g, ' ')
    .replace(/### SOURCE:[^\n]*/g, ' ')
    .replace(/[#*_`>|[\]()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cleanWordCount = strippedForCount ? strippedForCount.split(' ').length : 0;
  const isParkedOrThin =
    cleanWordCount < 12 ||
    /\b(?:domain is for sale|buy this domain|this domain may be for sale|parked free|domain parking|account suspended|404 not found|page not found|coming soon|under construction)\b/i.test(
      lower
    );

  // Contradiction checks comparing CRM lead record vs crawled website
  const contradictions: string[] = [];
  if (isParkedOrThin) {
    contradictions.push('Crawled website appears parked, broken, or contains minimal business content.');
  }
  if (lead?.website && lead?.email) {
    const webHost = getHostname(lead.website);
    const emailDomain = (lead.email.split('@')[1] || '').toLowerCase().trim();
    const isFreeMail = /^(?:gmail|yahoo|outlook|hotmail|icloud|aol|protonmail|proton)\./i.test(emailDomain);
    const siteHasSameEmailDomain = emails.some((e) => e.toLowerCase().endsWith(`@${emailDomain}`));
    if (
      webHost &&
      emailDomain &&
      !isFreeMail &&
      !siteHasSameEmailDomain &&
      webHost !== emailDomain &&
      !webHost.endsWith(`.${emailDomain}`) &&
      !emailDomain.endsWith(`.${webHost}`)
    ) {
      contradictions.push(`Lead email domain (${emailDomain}) differs from website domain (${webHost}).`);
    }
  }
  if (lead?.phone && phones.length > 0) {
    const leadPhoneDigits = normalizePhoneDigits(lead.phone);
    if (leadPhoneDigits.length >= 10) {
      const matchesSitePhone = phones.some((p) => normalizePhoneDigits(p) === leadPhoneDigits);
      if (!matchesSitePhone) {
        contradictions.push(`CRM phone (${lead.phone}) does not match phone numbers extracted from website (${phones.join(', ')}).`);
      }
    }
  }
  if (lead?.location && locations.length > 0) {
    const leadLocTokens = lead.location
      .toLowerCase()
      .split(/[,\s]+/)
      .filter((t) => t.length > 2);
    const siteLocLower = [...locations, ...serviceAreas].join(' ').toLowerCase();
    if (leadLocTokens.length > 0 && !leadLocTokens.some((t) => siteLocLower.includes(t))) {
      contradictions.push(
        `CRM location ("${lead.location}") does not match locations extracted from website (${locations.slice(0, 2).join('; ')}).`
      );
    }
  }
  if (lead?.company_name && verifiedBusinessNames.length > 0) {
    const cleanLeadName = lead.company_name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const siteNameMatch = verifiedBusinessNames.some((bn) => {
      const cleanSite = bn.toLowerCase().replace(/[^a-z0-9]/g, '');
      return cleanLeadName.length >= 4 && (cleanSite.includes(cleanLeadName.slice(0, 6)) || cleanLeadName.includes(cleanSite.slice(0, 6)));
    });
    if (cleanLeadName.length >= 4 && !siteNameMatch && !lower.includes(lead.company_name.toLowerCase().slice(0, 10))) {
      contradictions.push(
        `CRM company name ("${lead.company_name}") could not be matched cleanly against website identity ("${verifiedBusinessNames[0]}").`
      );
    }
  }

  return {
    verifiedBusinessNames,
    emails,
    phones,
    decisionMakerHints,
    locations,
    serviceAreas,
    customerFocus,
    contactForms,
    bookingOrChatTools,
    gbpUrls,
    hasGbpSignals,
    socialLinks,
    hasViewportMeta,
    isHttps,
    onlinePresenceSignals,
    reviewSignals,
    hoursSignals,
    serviceHints,
    contradictions,
    isParkedOrThin,
    cleanWordCount,
  };
}

export function formatDeterministicSignalsForPrompt(signals: DeterministicWebsiteSignals): string {
  const lines: string[] = ['[PRE-EXTRACTED VERIFIED SIGNALS FROM CRAWL]'];
  if (signals.verifiedBusinessNames.length) lines.push(`Business Names: ${signals.verifiedBusinessNames.join(' | ')}`);
  if (signals.locations.length) lines.push(`Locations: ${signals.locations.join(' | ')}`);
  if (signals.serviceAreas.length) lines.push(`Service Areas: ${signals.serviceAreas.join(' | ')}`);
  if (signals.customerFocus !== 'unknown') lines.push(`Customer Focus Signal: ${signals.customerFocus}`);
  if (signals.decisionMakerHints.length) {
    lines.push(
      `Decision-Maker Mentions: ${signals.decisionMakerHints.map((d) => `${d.name} (${d.role})`).join('; ')}`
    );
  }
  if (signals.emails.length) lines.push(`Emails on Site: ${signals.emails.join(', ')}`);
  if (signals.phones.length) lines.push(`Phones on Site: ${signals.phones.join(', ')}`);
  if (signals.contactForms.length) lines.push(`Contact Forms: ${signals.contactForms.join(', ')}`);
  if (signals.bookingOrChatTools.length) lines.push(`Booking/Chat Tools: ${signals.bookingOrChatTools.join(', ')}`);
  if (signals.hasGbpSignals) {
    lines.push(`GBP/Google Signals: ${signals.gbpUrls.length ? signals.gbpUrls.join(', ') : 'Google Maps/Reviews referenced'}`);
  }
  if (signals.socialLinks.length) lines.push(`Social Profile Links: ${signals.socialLinks.join(', ')}`);
  if (signals.onlinePresenceSignals.length) lines.push(`Online Presence Signals: ${signals.onlinePresenceSignals.join(' | ')}`);
  if (signals.reviewSignals.length) lines.push(`Review Signals: ${signals.reviewSignals.join(' | ')}`);
  if (signals.hoursSignals.length) lines.push(`Hours/Coverage: ${signals.hoursSignals.join(' | ')}`);
  if (signals.contradictions.length) lines.push(`Detected Contradictions: ${signals.contradictions.join(' | ')}`);
  lines.push(`Clean Content Word Count: ${signals.cleanWordCount}`);
  return lines.join('\n');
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
    .replace(/<noscript[\s\S]*?>[\s\S]*?<\/noscript>/gi, ' ')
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
    if (t.length < 70 && !t.startsWith('### SOURCE:') && !t.startsWith('[META:')) {
      if (seenShortLines.has(normalized)) continue;
      seenShortLines.add(normalized);
    }
    filteredLines.push(t);
  }
  cleaned = filteredLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  const safeLimit = Math.max(1500, maxChars);
  if (cleaned.length > safeLimit) {
    const headLen = Math.floor(safeLimit * 0.58);
    const tailLen = Math.floor(safeLimit * 0.2);
    const head = cleaned.slice(0, headLen);
    const tail = cleaned.slice(cleaned.length - tailLen);
    const middle = cleaned.slice(headLen, cleaned.length - tailLen);

    // Extract high-signal contact/services/booking lines from middle so truncation doesn't drop key facts
    const signalLines = middle
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length >= 12 && l.length <= 220 && HIGH_SIGNAL_LINE_RE.test(l));
    const midBudget = Math.max(0, safeLimit - head.length - tail.length - 80);
    let signalBlock = '';
    for (const sl of signalLines) {
      const candidate = signalBlock ? `${signalBlock}\n${sl}` : sl;
      if (candidate.length > midBudget) break;
      signalBlock = candidate;
    }

    cleaned = signalBlock
      ? `${head}\n\n[Key Business Signals]\n${signalBlock}\n\n${tail}`
      : `${head}\n\n[...truncated middle content to fit token budget...]\n\n${tail}`;
    if (cleaned.length > safeLimit) {
      cleaned = cleaned.slice(0, safeLimit);
    }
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
