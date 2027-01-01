import crypto from 'node:crypto';

export const URL_SHORTENERS = new Set([
  'bit.ly',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'rb.gy',
  'is.gd',
  'cutt.ly',
  'shorturl.at',
  'clck.ru',
  'tiny.cc',
  'buff.ly',
  'rebrand.ly',
  'soo.gd',
  's.id',
]);

const HIGH_RISK_THREAT_PATTERNS = [
  /\b(i\s+will|gonna|going\s+to|we\s+will)\s+(kill|murder|shoot|stab|bomb|blow\s+up|attack|execute|slaughter)\s+(you|him|her|them|everyone|this\s+group)\b/i,
  /\b(death\s+to|hang\s+all|burn\s+down|shoot\s+up)\b/i,
  /\b(doxx|swat)\s+(you|him|her|them)\b/i,
];

const BORDERLINE_VIOLENCE_PATTERNS = [
  /\b(kill|murder|bomb|attack|weapon|shooting|assault|threat|violence|stab)\b/i,
];

const EDUCATIONAL_OR_NEWS_MARKERS = [
  /\b(news|report|article|history|historical|study|research|documentary|movie|film|game|gaming|novel|book|police\s+said|according\s+to|reuters|bbc|ap\s+news|court|law|cybersecurity|self-defense)\b/i,
];

export interface MessageEntityLike {
  type?: string;
  offset?: number;
  length?: number;
  url?: string;
}

export interface ModerationRuleConfig {
  antiSpamEnabled: boolean;
  repeatThreshold: number;
  duplicateWindowSec: number;
  floodMaxMessages: number;
  floodWindowSec: number;
  linkProtectionEnabled: boolean;
  allowAdminLinks: boolean;
  blockShorteners: boolean;
  blockForwardedLinks: boolean;
  blockedWords: string[];
  allowedWords: string[];
  violenceFilterEnabled: boolean;
  violenceSensitivity: string; // 'low' | 'medium' | 'high'
  requireHumanReviewForViolence: boolean;
  warnThresholdForMute: number;
  muteDurationMinutes: number;
  warnThresholdForBan: number;
  banDurationMinutes: number;
  preserveEvidence: boolean;
}

export interface ModerationCandidate {
  chatKey: string;
  userId: string;
  text: string;
  entities?: MessageEntityLike[];
  isForwarded?: boolean;
  isAdmin?: boolean;
  blockedDomains: string[];
  allowedDomains: string[];
  rules: ModerationRuleConfig;
  nowMs?: number;
}

export interface ModerationVerdict {
  flagged: boolean;
  action: 'allow' | 'delete_and_warn' | 'delete_only' | 'mute' | 'ban' | 'review_queued';
  category: 'clean' | 'spam' | 'flood' | 'link' | 'blocked_word' | 'violence_threat';
  severity: 'low' | 'medium' | 'high' | 'critical';
  confidence: number;
  reason: string;
  shouldDeleteMessage: boolean;
  shouldWarnUser: boolean;
  needsHumanReview: boolean;
  extractedDomains: string[];
}

interface RecentUserActivity {
  timestamps: number[];
  recentHashes: Array<{ hash: string; ts: number }>;
}

// In-memory sliding window tracker per (chatKey:userId) for fast flood & duplicate detection
const activityStore = new Map<string, RecentUserActivity>();

export function clearModerationWindowCache(): void {
  activityStore.clear();
}

export function extractUrlsAndDomains(
  text: string,
  entities: MessageEntityLike[] = [],
): { urls: string[]; domains: string[] } {
  const urls = new Set<string>();

  // 1. Plain URLs in text
  const regex = /\b(?:https?:\/\/|www\.)[^\s<>()]+/gi;
  const matches = text.match(regex) || [];
  for (const m of matches) {
    urls.add(m);
  }

  // Bare domain-like links (e.g. t.me/foo, bit.ly/xyz, example.com/test)
  const bareRegex = /\b([a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s<>()]*)?)/gi;
  const bareMatches = text.match(bareRegex) || [];
  for (const m of bareMatches) {
    const tld = m.split('/')[0].split('.').pop()?.toLowerCase() || '';
    if (['com', 'net', 'org', 'io', 'me', 'ly', 'co', 'ru', 'xyz', 'info', 'biz', 'gg', 'gd', 'to'].includes(tld)) {
      urls.add(m.startsWith('http') ? m : `https://${m}`);
    }
  }

  // 2. Hidden / embedded URLs from Telegram message entities
  for (const ent of entities) {
    if (ent.type === 'text_link' && ent.url) {
      urls.add(ent.url);
    } else if (ent.type === 'url' && typeof ent.offset === 'number' && typeof ent.length === 'number') {
      const slice = text.slice(ent.offset, ent.offset + ent.length);
      if (slice) urls.add(slice.startsWith('http') ? slice : `https://${slice}`);
    }
  }

  const domains = new Set<string>();
  for (const raw of urls) {
    try {
      const normalized = raw.startsWith('http') ? raw : `https://${raw}`;
      const parsed = new URL(normalized);
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      if (host) domains.add(host);
    } catch {
      // Ignore malformed URL fragments
    }
  }

  return { urls: Array.from(urls), domains: Array.from(domains) };
}

function domainMatchesList(domain: string, list: string[]): boolean {
  const clean = domain.toLowerCase();
  return list.some((entry) => {
    const target = entry.toLowerCase().trim().replace(/^www\./, '');
    return target.length > 0 && (clean === target || clean.endsWith(`.${target}`));
  });
}

export function evaluateMessageModeration(candidate: ModerationCandidate): ModerationVerdict {
  const now = candidate.nowMs ?? Date.now();
  const { rules } = candidate;
  const text = candidate.text || '';
  const lower = text.toLowerCase();

  // 1. Check Link Protection (supports admin exceptions, shorteners, forwarded links, whitelist/blacklist)
  const { domains } = extractUrlsAndDomains(text, candidate.entities);
  if (rules.linkProtectionEnabled && domains.length > 0) {
    const adminBypass = candidate.isAdmin && rules.allowAdminLinks;
    if (!adminBypass) {
      // Always block explicitly blacklisted domains
      for (const d of domains) {
        if (domainMatchesList(d, candidate.blockedDomains)) {
          return {
            flagged: true,
            action: 'delete_and_warn',
            category: 'link',
            severity: 'high',
            confidence: 100,
            reason: `Blocked domain detected: ${d}`,
            shouldDeleteMessage: true,
            shouldWarnUser: true,
            needsHumanReview: false,
            extractedDomains: domains,
          };
        }
      }

      // Check URL shorteners
      if (rules.blockShorteners) {
        const shortener = domains.find((d) => URL_SHORTENERS.has(d));
        if (shortener && !domainMatchesList(shortener, candidate.allowedDomains)) {
          return {
            flagged: true,
            action: 'delete_and_warn',
            category: 'link',
            severity: 'high',
            confidence: 95,
            reason: `Unauthorized URL shortener detected: ${shortener}`,
            shouldDeleteMessage: true,
            shouldWarnUser: true,
            needsHumanReview: false,
            extractedDomains: domains,
          };
        }
      }

      // Check forwarded links
      if (candidate.isForwarded && rules.blockForwardedLinks) {
        const nonAllowed = domains.find((d) => !domainMatchesList(d, candidate.allowedDomains));
        if (nonAllowed) {
          return {
            flagged: true,
            action: 'delete_and_warn',
            category: 'link',
            severity: 'medium',
            confidence: 90,
            reason: `Forwarded message containing external link (${nonAllowed})`,
            shouldDeleteMessage: true,
            shouldWarnUser: true,
            needsHumanReview: false,
            extractedDomains: domains,
          };
        }
      }

      // Standard unauthorized link check against whitelist
      const unauthorized = domains.find((d) => !domainMatchesList(d, candidate.allowedDomains));
      if (unauthorized) {
        return {
          flagged: true,
          action: 'delete_and_warn',
          category: 'link',
          severity: 'medium',
          confidence: 95,
          reason: `Unauthorized link domain: ${unauthorized}`,
          shouldDeleteMessage: true,
          shouldWarnUser: true,
          needsHumanReview: false,
          extractedDomains: domains,
        };
      }
    }
  }

  // 2. Check Custom Blocked Words (respecting Allowed Words overrides)
  if (rules.blockedWords.length > 0 && text.trim().length > 0) {
    let scrubbed = lower;
    for (const allowed of rules.allowedWords) {
      const cleanAllowed = allowed.trim().toLowerCase();
      if (cleanAllowed) {
        scrubbed = scrubbed.split(cleanAllowed).join(' ');
      }
    }
    for (const word of rules.blockedWords) {
      const cleanWord = word.trim().toLowerCase();
      if (cleanWord && scrubbed.includes(cleanWord)) {
        return {
          flagged: true,
          action: 'delete_and_warn',
          category: 'blocked_word',
          severity: 'medium',
          confidence: 100,
          reason: `Matched blocked term policy`,
          shouldDeleteMessage: true,
          shouldWarnUser: true,
          needsHumanReview: false,
          extractedDomains: domains,
        };
      }
    }
  }

  // 3. Anti-Spam: Flood & Repeated/Duplicate Message Detection
  if (rules.antiSpamEnabled && !candidate.isAdmin && text.trim().length > 0) {
    const storeKey = `${candidate.chatKey}:${candidate.userId}`;
    const entry = activityStore.get(storeKey) ?? { timestamps: [], recentHashes: [] };
    const floodCutoff = now - rules.floodWindowSec * 1000;
    const dupCutoff = now - rules.duplicateWindowSec * 1000;

    entry.timestamps = entry.timestamps.filter((ts) => ts >= floodCutoff);
    entry.recentHashes = entry.recentHashes.filter((h) => h.ts >= dupCutoff);

    entry.timestamps.push(now);
    const normalizedText = lower.replace(/\s+/g, ' ').trim();
    const msgHash = crypto.createHash('sha1').update(normalizedText).digest('hex');
    entry.recentHashes.push({ hash: msgHash, ts: now });
    activityStore.set(storeKey, entry);

    if (entry.timestamps.length > rules.floodMaxMessages) {
      return {
        flagged: true,
        action: 'mute',
        category: 'flood',
        severity: 'high',
        confidence: 98,
        reason: `Flood limit exceeded (${entry.timestamps.length} messages in ${rules.floodWindowSec}s)`,
        shouldDeleteMessage: true,
        shouldWarnUser: true,
        needsHumanReview: false,
        extractedDomains: domains,
      };
    }

    const repeatCount = entry.recentHashes.filter((h) => h.hash === msgHash).length;
    if (repeatCount >= rules.repeatThreshold) {
      return {
        flagged: true,
        action: 'delete_and_warn',
        category: 'spam',
        severity: 'medium',
        confidence: 95,
        reason: `Repeated duplicate message (${repeatCount}x within ${rules.duplicateWindowSec}s)`,
        shouldDeleteMessage: true,
        shouldWarnUser: true,
        needsHumanReview: false,
        extractedDomains: domains,
      };
    }

    // Excessive character repetition / spammy promo markers
    if (/(.)\1{14,}/.test(text) || (text.length > 120 && (text.match(/[!$🚀🔥💰💯]/g)?.length ?? 0) >= 8)) {
      return {
        flagged: true,
        action: 'delete_only',
        category: 'spam',
        severity: 'low',
        confidence: 82,
        reason: 'Spam formatting heuristics triggered',
        shouldDeleteMessage: true,
        shouldWarnUser: false,
        needsHumanReview: false,
        extractedDomains: domains,
      };
    }
  }

  // 4. Violence & Threat Moderation (separating credible threats from news/educational content)
  if (rules.violenceFilterEnabled && text.trim().length > 0) {
    const isNewsOrEdu = EDUCATIONAL_OR_NEWS_MARKERS.some((rx) => rx.test(text));
    const isExplicitThreat = HIGH_RISK_THREAT_PATTERNS.some((rx) => rx.test(text));
    const isBorderline = BORDERLINE_VIOLENCE_PATTERNS.some((rx) => rx.test(text));

    if (isExplicitThreat && !isNewsOrEdu) {
      // Even high-confidence threats route to review_queued when human review is required (never auto-perm-ban blindly)
      if (rules.requireHumanReviewForViolence) {
        return {
          flagged: true,
          action: 'review_queued',
          category: 'violence_threat',
          severity: 'critical',
          confidence: 90,
          reason: 'Credible violent threat detected — queued for immediate moderator review',
          shouldDeleteMessage: true,
          shouldWarnUser: false,
          needsHumanReview: true,
          extractedDomains: domains,
        };
      }
      return {
        flagged: true,
        action: 'mute',
        category: 'violence_threat',
        severity: 'critical',
        confidence: 90,
        reason: 'Credible violent threat detected — temporary restriction applied pending review',
        shouldDeleteMessage: true,
        shouldWarnUser: true,
        needsHumanReview: true,
        extractedDomains: domains,
      };
    }

    if (isBorderline && rules.violenceSensitivity === 'high' && !isNewsOrEdu) {
      return {
        flagged: true,
        action: 'review_queued',
        category: 'violence_threat',
        severity: 'medium',
        confidence: 62,
        reason: 'Potential violent language detected — flagged for human review without auto-ban',
        shouldDeleteMessage: false,
        shouldWarnUser: false,
        needsHumanReview: true,
        extractedDomains: domains,
      };
    }
  }

  return {
    flagged: false,
    action: 'allow',
    category: 'clean',
    severity: 'low',
    confidence: 100,
    reason: 'Message passed moderation rules',
    shouldDeleteMessage: false,
    shouldWarnUser: false,
    needsHumanReview: false,
    extractedDomains: domains,
  };
}
