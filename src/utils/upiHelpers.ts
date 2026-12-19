import {
  ExpenseCategory,
  type ExpenseEntry,
  PaymentMode,
  type UpiMerchantRule,
} from '../types/expense';

export const UPI_APP_PROVIDERS = [
  'Google Pay',
  'PhonePe',
  'Paytm',
  'FamPay',
  'Navi UPI',
  'BHIM UPI',
  'Amazon Pay',
  'CRED',
  'Super.money',
  'Slice',
  'Jupiter',
  'PayZapp',
  'Bank UPI',
] as const;

const VPA_HANDLE_TO_APP: Array<[RegExp, string]> = [
  [/@ok(?:icici|axis|sbi|hdfcbank)\b/i, 'Google Pay'],
  [/@(?:ybl|ibl|axl)\b/i, 'PhonePe'],
  [/@(?:paytm|ptaxis|pthdfc|ptsbi|ptyes|ptybl)\b/i, 'Paytm'],
  [/@fam\b/i, 'FamPay'],
  [/@naviaxis\b/i, 'Navi UPI'],
  [/@(?:apl|rapl)\b/i, 'Amazon Pay'],
  [/@(?:cred|axisb)\b/i, 'CRED'],
  [/@superyes\b/i, 'Super.money'],
  [/@slice(?:axis)?\b/i, 'Slice'],
  [/@jupiter(?:axis)?\b/i, 'Jupiter'],
  [/@upi\b/i, 'BHIM UPI'],
];

const EMAIL_DOMAIN_BLOCKLIST =
  /\.(?:com|in|org|net|co|io|edu|gov|bike|club|app|dev|info|biz)$/i;

const COMMON_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'yahoo.in',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'live.com',
  'rediffmail.com',
]);

/** Detects the UPI app name from a VPA handle suffix (e.g. `@okaxis` -> Google Pay). */
export function detectUpiAppFromVpa(vpa?: string | null): string | null {
  if (!vpa) return null;
  for (const [pattern, appName] of VPA_HANDLE_TO_APP) {
    if (pattern.test(vpa)) return appName;
  }
  return null;
}

/** Extracts a UPI VPA (e.g. `chai@okaxis`) while filtering out regular email addresses. */
export function extractVpaFromText(text: string): string | null {
  const matches = text.match(/\b[a-zA-Z0-9._-]{2,48}@[a-zA-Z0-9.-]{2,48}\b/g);
  if (!matches) return null;
  for (const candidate of matches) {
    const cleaned = candidate.replace(/[.-]+$/, '').toLowerCase();
    const [, domain = ''] = cleaned.split('@');
    if (!domain || domain.includes('.')) continue;
    if (COMMON_EMAIL_DOMAINS.has(domain)) continue;
    if (EMAIL_DOMAIN_BLOCKLIST.test(domain)) continue;
    return cleaned;
  }
  return null;
}

/** Parses `upi://pay?pa=...&pn=...&am=...&tn=...` QR/deep-link strings. */
export function parseUpiDeepLink(raw: string): {
  vpa: string;
  payeeName: string;
  amount?: number;
  note?: string;
} | null {
  const trimmed = raw.trim();
  if (!/^upi:\/\/pay\b/i.test(trimmed)) return null;
  try {
    const queryIdx = trimmed.indexOf('?');
    if (queryIdx === -1) return null;
    const params = new URLSearchParams(trimmed.slice(queryIdx + 1));
    const pa = params.get('pa')?.trim() ?? '';
    if (!pa || !pa.includes('@')) return null;

    const pn = params.get('pn')?.trim() || pa.split('@')[0];
    const amRaw = params.get('am')?.trim();
    const amNum = amRaw ? Math.round(Number(amRaw)) : undefined;
    const tn = params.get('tn')?.trim() || undefined;

    return {
      vpa: pa.toLowerCase(),
      payeeName: pn,
      amount: amNum && Number.isFinite(amNum) && amNum > 0 ? amNum : undefined,
      note: tn,
    };
  } catch {
    return null;
  }
}

/** Builds a standard `upi://pay` URI for launching a UPI app on mobile. */
export function buildUpiDeepLink(params: {
  vpa: string;
  payeeName?: string;
  amount?: number;
  note?: string;
}): string {
  const search = new URLSearchParams();
  search.set('pa', params.vpa.trim());
  if (params.payeeName?.trim()) {
    search.set('pn', params.payeeName.trim());
  }
  if (params.amount && Number.isFinite(params.amount) && params.amount > 0) {
    search.set('am', String(Math.round(params.amount)));
  }
  search.set('cu', 'INR');
  if (params.note?.trim()) {
    search.set('tn', params.note.trim());
  }
  return `upi://pay?${search.toString()}`;
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function formatYmd(year: number, month: number, day: number): string | null {
  if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(year, month - 1, day);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parses YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, DD-MM-YY, and DD-MMM-YYYY/YY
 * using local calendar dates so IST/UTC offsets never shift the day.
 */
export function parseFlexibleIndianDate(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;

  // ISO YYYY-MM-DD (at start or standalone)
  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\b|T|\s)/.exec(cleaned);
  if (isoMatch) {
    return formatYmd(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  // DD/MM/YYYY, DD-MM-YYYY, DD/MM/YY, DD-MM-YY
  const dmyMatch = /\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/.exec(cleaned);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += 2000;
    return formatYmd(year, month, day);
  }

  // DD MMM YYYY or DD-MMM-YY (e.g. 19 Dec 2026 or 19-Dec-26)
  const dMonYMatch = /\b(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s,]*(?:20)?(\d{2,4})\b/.exec(
    cleaned,
  );
  if (dMonYMatch) {
    const day = Number(dMonYMatch[1]);
    const month = MONTH_NAME_MAP[dMonYMatch[2].toLowerCase()];
    let year = Number(dMonYMatch[3]);
    if (year < 100) year += 2000;
    if (month) return formatYmd(year, month, day);
  }

  // Fallback to Date.parse using local calendar components
  const parsed = new Date(cleaned);
  if (!Number.isNaN(parsed.getTime())) {
    return formatYmd(
      parsed.getFullYear(),
      parsed.getMonth() + 1,
      parsed.getDate(),
    );
  }

  return null;
}

/** Applies saved user VPA/merchant renaming and category rules to an imported entry. */
export function applyMerchantRules(
  entry: ExpenseEntry,
  rules: UpiMerchantRule[] = [],
): ExpenseEntry {
  if (rules.length === 0) return entry;
  const vpa = entry.upiMeta?.vpa?.toLowerCase() ?? '';
  const raw = entry.upiMeta?.payeeRaw?.toLowerCase() ?? '';
  const merchant = entry.merchant.toLowerCase();

  for (const rule of rules) {
    const needle = rule.matchPattern.trim().toLowerCase();
    if (!needle) continue;
    if (
      (vpa && vpa.includes(needle)) ||
      (raw && raw.includes(needle)) ||
      merchant.includes(needle)
    ) {
      const appTag = entry.upiMeta?.upiApp ? ` (${entry.upiMeta.upiApp})` : '';
      return {
        ...entry,
        merchant: `${rule.displayName}${appTag}`,
        category: rule.category,
        appId: rule.appId ?? entry.appId,
      };
    }
  }
  return entry;
}

/** Detects duplicates by ID, UTR/UPI Ref, or same-day amount + VPA/merchant match. */
export function isDuplicateExpense(
  candidate: ExpenseEntry,
  existing: ExpenseEntry[],
): boolean {
  const candidateUtr = candidate.upiMeta?.utr?.trim().toLowerCase();
  const candidateVpa = candidate.upiMeta?.vpa?.trim().toLowerCase();
  const candidateMerchant = candidate.merchant.trim().toLowerCase();

  for (const item of existing) {
    if (item.id === candidate.id) return true;

    const itemUtr = item.upiMeta?.utr?.trim().toLowerCase();
    if (candidateUtr && itemUtr && candidateUtr.length >= 6 && candidateUtr === itemUtr) {
      return true;
    }

    if (item.date === candidate.date && item.amount === candidate.amount) {
      const itemVpa = item.upiMeta?.vpa?.trim().toLowerCase();
      if (candidateVpa && itemVpa && candidateVpa === itemVpa) {
        return true;
      }
      if (item.merchant.trim().toLowerCase() === candidateMerchant) {
        return true;
      }
    }
  }
  return false;
}

export interface UpiAppBreakdown {
  upiApp: string;
  totalSpend: number;
  count: number;
  sharePct: number;
}

export interface UpiPayeeSummary {
  label: string;
  vpa?: string;
  category: ExpenseCategory;
  totalSpend: number;
  count: number;
}

export interface UpiAnalyticsSummary {
  totalUpiSpend: number;
  upiCount: number;
  upiShareOfOnlinePct: number;
  appBreakdown: UpiAppBreakdown[];
  topPayees: UpiPayeeSummary[];
}

const KNOWN_UPI_APP_NAMES = [
  'Google Pay',
  'PhonePe',
  'Paytm',
  'FamPay',
  'Navi UPI',
  'BHIM UPI',
  'Amazon Pay',
  'CRED',
  'Super.money',
  'Slice',
  'Jupiter',
  'PayZapp',
  'Bank UPI',
  'UPI Payment App',
];

function inferUpiAppName(entry: ExpenseEntry): string | null {
  if (entry.upiMeta?.upiApp) return entry.upiMeta.upiApp;
  const fromVpa = detectUpiAppFromVpa(entry.upiMeta?.vpa);
  if (fromVpa) return fromVpa;

  const combined = `${entry.merchant} ${entry.notes ?? ''}`;
  for (const name of KNOWN_UPI_APP_NAMES) {
    if (combined.toLowerCase().includes(name.toLowerCase())) {
      return name;
    }
  }
  if (entry.appId === 'upi_payment') return 'UPI Payment App';
  if (entry.mode === PaymentMode.ONLINE && /\bupi\b/i.test(combined)) {
    return 'Bank UPI';
  }
  return null;
}

/** Computes UPI-specific spending insights across apps and frequent payees/VPAs. */
export function computeUpiInsights(
  expenses: ExpenseEntry[],
  month: string,
): UpiAnalyticsSummary {
  const scoped =
    month === 'all'
      ? expenses
      : expenses.filter((e) => e.date.startsWith(month));

  let totalOnlineSpend = 0;
  let totalUpiSpend = 0;
  let upiCount = 0;

  const byApp = new Map<string, { total: number; count: number }>();
  const byPayee = new Map<
    string,
    { label: string; vpa?: string; category: ExpenseCategory; total: number; count: number }
  >();

  for (const item of scoped) {
    if (item.mode === PaymentMode.ONLINE) {
      totalOnlineSpend += item.amount;
    }
    const upiApp = inferUpiAppName(item);
    if (!upiApp) continue;

    totalUpiSpend += item.amount;
    upiCount += 1;

    const appStats = byApp.get(upiApp) ?? { total: 0, count: 0 };
    appStats.total += item.amount;
    appStats.count += 1;
    byApp.set(upiApp, appStats);

    const rawLabel = item.upiMeta?.payeeRaw || item.merchant.replace(/\s*\([^)]+\)\s*$/, '');
    const key = item.upiMeta?.vpa?.toLowerCase() || rawLabel.toLowerCase();
    const prevPayee = byPayee.get(key) ?? {
      label: rawLabel,
      vpa: item.upiMeta?.vpa,
      category: item.category,
      total: 0,
      count: 0,
    };
    prevPayee.total += item.amount;
    prevPayee.count += 1;
    byPayee.set(key, prevPayee);
  }

  const appBreakdown: UpiAppBreakdown[] = Array.from(byApp.entries())
    .map(([upiApp, stats]) => ({
      upiApp,
      totalSpend: stats.total,
      count: stats.count,
      sharePct: totalUpiSpend > 0 ? Math.round((stats.total / totalUpiSpend) * 100) : 0,
    }))
    .sort((a, b) => b.totalSpend - a.totalSpend);

  const topPayees: UpiPayeeSummary[] = Array.from(byPayee.values())
    .map((p) => ({
      label: p.label,
      vpa: p.vpa,
      category: p.category,
      totalSpend: p.total,
      count: p.count,
    }))
    .sort((a, b) => b.totalSpend - a.totalSpend)
    .slice(0, 8);

  return {
    totalUpiSpend,
    upiCount,
    upiShareOfOnlinePct:
      totalOnlineSpend > 0
        ? Math.min(100, Math.round((totalUpiSpend / totalOnlineSpend) * 100))
        : 0,
    appBreakdown,
    topPayees,
  };
}
