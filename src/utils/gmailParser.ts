import {
  type AppId,
  ExpenseCategory,
  type ExpenseEntry,
  PaymentMode,
} from '../types/expense';
import { getTodayDateStr } from '../data/seedData';
import {
  detectUpiAppFromVpa,
  extractVpaFromText,
  parseFlexibleIndianDate,
} from './upiHelpers';

export interface GmailRawMessage {
  id: string;
  internalDate?: string;
  snippet?: string;
  headers: {
    from?: string;
    subject?: string;
    date?: string;
  };
  bodyText?: string;
}

interface AppMatcher {
  appId: AppId;
  category: ExpenseCategory;
  patterns: RegExp[];
  displayName: string;
}

const APP_MATCHERS: AppMatcher[] = [
  {
    appId: 'irctc',
    category: ExpenseCategory.TRANSPORT,
    displayName: 'IRCTC',
    patterns: [
      /\birctc\b/i,
      /indian\s*railways/i,
      /ticketadmin@irctc/i,
      /\be-?ticket\b.*\bpnr\b/i,
      /\bpnr\s*[:#\-]?\s*\d{10}\b/i,
    ],
  },
  {
    appId: 'zomato',
    category: ExpenseCategory.FOOD,
    displayName: 'Zomato',
    patterns: [/\bzomato\b/i, /@zomato\.com/i],
  },
  {
    appId: 'swiggy',
    category: ExpenseCategory.FOOD,
    displayName: 'Swiggy',
    patterns: [/\bswiggy\b/i, /\binstamart\b/i, /@swiggy\.in/i],
  },
  {
    appId: 'eatsure',
    category: ExpenseCategory.FOOD,
    displayName: 'EatSure',
    patterns: [/\beatsure\b/i, /\beat\s*sure\b/i, /\bovenstory\b/i, /@eatsure\.com/i],
  },
  {
    appId: 'bigbasket',
    category: ExpenseCategory.GROCERIES,
    displayName: 'BigBasket',
    patterns: [/\bbigbasket\b/i, /\bbig\s*basket\b/i, /\bbbnow\b/i, /\bbbdaily\b/i, /@bigbasket\.com/i],
  },
  {
    appId: 'meesho',
    category: ExpenseCategory.SHOPPING,
    displayName: 'Meesho',
    patterns: [/\bmeesho\b/i, /@meesho\.com/i],
  },
  {
    appId: 'amazon',
    category: ExpenseCategory.SHOPPING,
    displayName: 'Amazon',
    patterns: [/amazon\.in/i, /amazon\.com/i, /\bamazon\b/i],
  },
  {
    appId: 'blinkit',
    category: ExpenseCategory.GROCERIES,
    displayName: 'Blinkit',
    patterns: [/\bblinkit\b/i, /\bgrofers\b/i],
  },
  {
    appId: 'flipkart',
    category: ExpenseCategory.SHOPPING,
    displayName: 'Flipkart',
    patterns: [/\bflipkart\b/i, /@flipkart\.com/i],
  },
  {
    appId: 'zepto',
    category: ExpenseCategory.GROCERIES,
    displayName: 'Zepto',
    patterns: [/\bzepto\b/i, /@zeptonow\.com/i],
  },
  {
    appId: 'jiomart',
    category: ExpenseCategory.GROCERIES,
    displayName: 'JioMart',
    patterns: [/\bjiomart\b/i, /\bjio\s*mart\b/i, /@jiomart\.com/i],
  },
  {
    appId: 'myntra',
    category: ExpenseCategory.SHOPPING,
    displayName: 'Myntra',
    patterns: [/\bmyntra\b/i, /@myntra\.com/i],
  },
  {
    appId: 'ajio',
    category: ExpenseCategory.SHOPPING,
    displayName: 'Ajio',
    patterns: [/\bajio\b/i, /@ajio\.com/i],
  },
  {
    appId: 'nykaa',
    category: ExpenseCategory.SHOPPING,
    displayName: 'Nykaa',
    patterns: [/\bnykaa\b/i, /@nykaa\.com/i],
  },
  {
    appId: 'uber',
    category: ExpenseCategory.TRANSPORT,
    displayName: 'Uber',
    patterns: [/@uber\.com/i, /\buber\s*(?:india|receipts?|trip|ride|eats|cab|auto|moto|premier|go|xl)\b/i, /\buber\b/i],
  },
  {
    appId: 'ola',
    category: ExpenseCategory.TRANSPORT,
    displayName: 'Ola',
    patterns: [/@olacabs\.com/i, /\bolacabs\b/i, /\bola\s*(?:cabs?|auto|electric|money|ride|trip|bike)\b/i],
  },
  {
    appId: 'rapido',
    category: ExpenseCategory.TRANSPORT,
    displayName: 'Rapido',
    patterns: [/\brapido\b/i, /@rapido\.bike/i],
  },
  {
    appId: 'bookmyshow',
    category: ExpenseCategory.ENTERTAINMENT,
    displayName: 'BookMyShow',
    patterns: [/\bbookmyshow\b/i, /@bookmyshow\.com/i],
  },
];

/**
 * Matches a merchant app strictly from sender (`from`) and `subject` for Gmail messages
 * so casual mentions in email bodies (like "YouTuber", "Kuber", or footer text) never trigger false matches.
 * When `from` is empty (e.g., UPI payee name or CSV merchant cell), checks the provided merchant text with strict word boundaries.
 */
export function matchAppFromEmail(from: string, subject: string, text: string): AppMatcher | null {
  const hasEmailHeaders = Boolean(from.trim());
  const target = hasEmailHeaders ? `${from}\n${subject}` : `${subject} ${text.slice(0, 200)}`;

  for (const matcher of APP_MATCHERS) {
    if (matcher.appId === 'uber' && hasEmailHeaders) {
      // Strict check for Uber in Gmail: sender must be from uber.com / "Uber", OR subject must explicitly mention a real Uber trip/ride/receipt
      const fromIsUber = /@uber\.com|\buber\b/i.test(from);
      const subjectIsUberReceipt = /\buber\b/i.test(subject) && /\b(trip|ride|receipt|invoice|eats|order)\b/i.test(subject);
      if (fromIsUber || subjectIsUberReceipt) {
        return matcher;
      }
      continue;
    }
    if (matcher.patterns.some((re) => re.test(target))) {
      return matcher;
    }
  }
  return null;
}

function stripBankBalanceTail(text: string): string {
  // Remove trailing available/clear balance snippets so balance figures (e.g. "Avl Bal Rs 12,450.00") are never picked as spend
  return text.replace(
    /(?:avl\.?\s*bal(?:ance)?|avail\.?\s*bal(?:ance)?|available\s*bal(?:ance)?|clear\s*bal(?:ance)?|closing\s*bal(?:ance)?|total\s*bal(?:ance)?|a\/c\s*bal(?:ance)?|bal(?:ance)?\s*(?:is|:))\s*[:\-]?\s*(?:₹|rs\.?|inr)?\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?/gi,
    ' ',
  );
}

export function extractAmountINR(text: string): number | null {
  const sanitized = stripBankBalanceTail(text);

  // Prioritize explicit final total labels first (avoiding "Subtotal"), then bank debit / fare / paid labels, then currency markers
  const priorityPatterns = [
    /(?:grand\s*total|order\s*total|total\s*paid|amount\s*paid|total\s*amount|bill\s*total|total\s*fare|net\s*payable|(?<!sub\s*)(?<!sub)\btotal)\s*[:\-]?\s*(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
    /(?:debited\s*(?:by|for|with|of)?|spent|sent|paid|ticket\s*fare|fare)\s*[:\-]?\s*(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
    /debited\s*(?:by|for|with|of)\s*(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
    /(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi,
  ];

  for (const re of priorityPatterns.slice(0, 3)) {
    const match = re.exec(sanitized);
    if (match && match[1]) {
      const val = Math.round(Number(match[1].replace(/,/g, '')));
      if (Number.isFinite(val) && val > 0 && val < 500_000) {
        return val;
      }
    }
  }

  const allMatches = Array.from(sanitized.matchAll(priorityPatterns[3]));
  const candidates = allMatches
    .map((m) => Math.round(Number(m[1].replace(/,/g, ''))))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 500_000);

  if (candidates.length === 0) return null;
  // Often the largest total on an email receipt is the order total (avoid picking ₹20 delivery fee when ₹349 total exists)
  return Math.max(...candidates);
}

export function detectPaymentMode(text: string): PaymentMode {
  if (
    /\b(?:cash\s*on\s*delivery|pay\s*on\s*delivery|cod|paid\s*(?:by|in)\s*cash|cash\s*payment)\b/i.test(
      text,
    )
  ) {
    return PaymentMode.CASH;
  }
  return PaymentMode.ONLINE;
}

export function formatEmailDateTime(
  internalDate?: string,
  headerDate?: string,
): { date: string; time: string } {
  let d: Date | null = null;
  if (internalDate && /^\d+$/.test(internalDate)) {
    const ms = Number(internalDate);
    if (Number.isFinite(ms)) d = new Date(ms);
  }
  if ((!d || Number.isNaN(d.getTime())) && headerDate) {
    const parsed = new Date(headerDate);
    if (!Number.isNaN(parsed.getTime())) d = parsed;
  }
  if (!d || Number.isNaN(d.getTime())) {
    d = new Date();
  }

  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hours = String(d.getHours()).padStart(2, '0');
  const mins = String(d.getMinutes()).padStart(2, '0');

  return {
    date: `${year}-${month}-${day}`,
    time: `${hours}:${mins}`,
  };
}

export function extractIrctcDetails(text: string): {
  pnr: string | null;
  trainNo: string | null;
} {
  const pnrMatch = /\bpnr\s*(?:no\.?|number)?\s*[:#\-]?\s*(\d{10})\b/i.exec(text);
  const trainMatch =
    /\b(?:trn|train(?:\s*no\.?|\s*number)?)\s*[:#\-]?\s*(\d{5})\b/i.exec(text);
  return {
    pnr: pnrMatch?.[1] ?? null,
    trainNo: trainMatch?.[1] ?? null,
  };
}

export function parseGmailReceiptMessage(msg: GmailRawMessage): ExpenseEntry | null {
  const from = msg.headers.from ?? '';
  const subject = msg.headers.subject ?? '';
  const body = msg.bodyText ?? msg.snippet ?? '';
  const fullText = `${subject}\n${msg.snippet ?? ''}\n${body}`;

  // Reject OTPs / login / verification codes
  if (
    /\b(otp|one[\s-]*time\s*password|verification\s*code|login\s*code|security\s*code)\b/i.test(
      fullText,
    )
  ) {
    return null;
  }

  // Reject promotional offers, coupons, discounts, vouchers, and marketing blasts
  if (
    /\b(flat\s*(?:\d+%|₹|rs\.?)\s*off|up\s*to\s*(?:\d+%|₹|rs\.?)\s*off|get\s*(?:₹|rs\.?)\s*\d+\s*off|save\s*(?:up\s*to\s*)?(?:₹|rs\.?)\s*\d+|use\s*(?:promo\s*)?code|promo\s*code|coupon\s*code|refer\s*(?:&|and)\s*earn|scratch\s*card|claim\s*(?:your\s*)?(?:reward|cashback|offer|voucher)|ride\s*pass\s*offer|limited[\s-]*time\s*offer|discount\s*up\s*to|win\s*(?:up\s*to|upto))\b/i.test(
      fullText,
    )
  ) {
    return null;
  }

  // Reject refunds, cancellations, and incoming credits
  if (
    /\b(refund\s*(?:processed|credited|initiated|issued)|order\s*cancel(?:led|ed)|trip\s*cancel(?:led|ed)|ride\s*cancel(?:led|ed)|booking\s*cancel(?:led|ed)|credited\s*(?:to|in|into)\s*(?:your|a\/c))\b/i.test(
      fullText,
    )
  ) {
    return null;
  }

  // Must confirm a real completed order, ticket, or payment receipt
  const looksLikeReceipt =
    /\b(order\s*(?:confirmed|delivered|summary|placed|id|#)|receipt|invoice|tax\s*invoice|delivered|trip\s*with\s*uber|your\s*.*\s*trip|booking\s*confirmed|ticket\s*booked|e-?ticket|pnr|total\s*fare|ticket\s*fare|amount\s*paid|total\s*paid|grand\s*total|order\s*total|bill\s*total|payment\s*(?:successful|confirmed|receipt))\b/i.test(
      fullText,
    );
  if (!looksLikeReceipt) return null;

  const matcher = matchAppFromEmail(from, subject, fullText);
  if (!matcher) return null;

  // Extra guard for Uber: reject emails without an actual charge/receipt breakdown (e.g. generic trip safety/promo notices)
  if (
    matcher.appId === 'uber' &&
    !/\b(total|receipt|invoice|charged|paid|fare|trip\s*fare|subtotal|payments?)\b/i.test(
      fullText,
    )
  ) {
    return null;
  }

  const amount = extractAmountINR(fullText);
  if (!amount) return null;

  const mode = detectPaymentMode(fullText);
  const { date, time } = formatEmailDateTime(msg.internalDate, msg.headers.date);

  const cleanSubject = subject
    .replace(/^(re:|fwd?:)\s*/i, '')
    .trim()
    .slice(0, 70);

  let merchant = cleanSubject
    ? `${matcher.displayName} · ${cleanSubject}`
    : `${matcher.displayName} Order`;

  let notes = 'Imported from Gmail receipt';
  if (matcher.appId === 'irctc') {
    const { pnr, trainNo } = extractIrctcDetails(fullText);
    const metaParts = [
      pnr ? `PNR ${pnr}` : null,
      trainNo ? `Train ${trainNo}` : null,
    ].filter(Boolean);
    if (!cleanSubject) {
      merchant = trainNo ? `IRCTC Train ${trainNo}` : 'IRCTC Rail Ticket';
    }
    notes =
      metaParts.length > 0
        ? `IRCTC e-ticket · ${metaParts.join(' · ')}`
        : 'Imported from IRCTC ticket receipt';
  }

  return {
    id: `gmail-${msg.id}`,
    merchant,
    amount,
    date,
    time,
    mode,
    category: matcher.category,
    appId: matcher.appId,
    source: 'app_sync',
    notes,
  };
}

interface PaymentAppMatcher {
  name: string;
  patterns: RegExp[];
}

const ONLINE_PAYMENT_APP_MATCHERS: PaymentAppMatcher[] = [
  {
    name: 'Google Pay',
    patterns: [
      /google\s*pay/i,
      /\bgpay\b/i,
      /@ok(?:icici|axis|sbi|hdfcbank)\b/i,
    ],
  },
  {
    name: 'PhonePe',
    patterns: [/phonepe/i, /@(?:ybl|ibl|axl)\b/i],
  },
  {
    name: 'Paytm',
    patterns: [/paytm/i, /one97/i],
  },
  {
    name: 'BHIM UPI',
    patterns: [/\bbhim\b/i, /@upi\b/i],
  },
  {
    name: 'CRED',
    patterns: [/\bcred(?:\s*pay)?\b/i, /cred\.club/i],
  },
  {
    name: 'Amazon Pay',
    patterns: [/amazon\s*pay/i, /amazonpay/i],
  },
  {
    name: 'Razorpay',
    patterns: [/razorpay/i],
  },
  {
    name: 'Cashfree',
    patterns: [/cashfree/i],
  },
  {
    name: 'MobiKwik',
    patterns: [/mobikwik/i],
  },
  {
    name: 'Freecharge',
    patterns: [/freecharge/i],
  },
  {
    name: 'PayZapp',
    patterns: [/payzapp/i],
  },
  {
    name: 'Jupiter',
    patterns: [/\bjupiter\b/i],
  },
  {
    name: 'Slice',
    patterns: [/\bslice\s*(?:pay|upi|card)?\b/i],
  },
  {
    name: 'Super.money',
    patterns: [/super\.?money/i, /@superyes\b/i],
  },
  {
    name: 'FamPay',
    patterns: [/\bfampay\b/i, /\bfamx\b/i, /\bfamapp\b/i, /@fam\b/i, /fampay\.in/i],
  },
  {
    name: 'Navi UPI',
    patterns: [/\bnavi\s*(?:upi|pay)\b/i, /@naviaxis\b/i, /navi\.com/i],
  },
  {
    name: 'UPI Payment App',
    patterns: [
      /\bupi\s*(?:ref|reference|id|txn|transaction|payment)\b/i,
      /\b(?:paid|debited|sent)\s*(?:via|using|through|by)\s*upi\b/i,
      /\bvpa\b/i,
      /\bupi\/(?:dr|p2m|p2a)\//i,
    ],
  },
];

export function detectOnlinePaymentApp(
  from: string,
  subject: string,
  text: string,
): string | null {
  const combined = `${from}\n${subject}\n${text.slice(0, 600)}`;
  for (const matcher of ONLINE_PAYMENT_APP_MATCHERS) {
    if (matcher.patterns.some((re) => re.test(combined))) {
      if (matcher.name === 'UPI Payment App') {
        const vpa = extractVpaFromText(combined);
        const byVpa = detectUpiAppFromVpa(vpa);
        if (byVpa) return byVpa;
        if (/\b(?:hdfc|sbi|icici|axis|kotak|pnb|bob|canara|indusind|yes\s*bank|federal|airtel|jio)\b/i.test(combined)) {
          return 'Bank UPI';
        }
      }
      return matcher.name;
    }
  }
  const vpa = extractVpaFromText(combined);
  const byVpa = detectUpiAppFromVpa(vpa);
  if (byVpa) return byVpa;
  if (/\b(?:a\/c|acct|account)\b.*\bdebited\b/i.test(combined) && /\b(?:upi|vpa)\b/i.test(combined)) {
    return 'Bank UPI';
  }
  return null;
}

function inferExpenseCategory(text: string): ExpenseCategory {
  if (
    /\b(chai|tea|coffee|cafe|canteen|mess|biryani|pizza|burger|food|bakery|kitchen|restaurant|dhaba|tiffin|sweets|snacks|eatsure|zomato|swiggy)\b/i.test(
      text,
    )
  ) {
    return ExpenseCategory.FOOD;
  }
  if (
    /\b(uber|ola|rapido|metro|auto|cab|rickshaw|bus|train|irctc|petrol|fuel|diesel|parking|toll|fastag)\b/i.test(
      text,
    )
  ) {
    return ExpenseCategory.TRANSPORT;
  }
  if (
    /\b(grocery|groceries|mart|supermarket|kirana|milk|dairy|blinkit|zepto|instamart|bigbasket|bbnow|bbdaily|jiomart|dmart|reliance\s*fresh|vegetables|fruits)\b/i.test(
      text,
    )
  ) {
    return ExpenseCategory.GROCERIES;
  }
  if (
    /\b(xerox|print|photocopy|book|stationery|tuition|exam|library|campus|college|course|notebook|fees)\b/i.test(
      text,
    )
  ) {
    return ExpenseCategory.ACADEMICS;
  }
  if (
    /\b(movie|cinema|bookmyshow|netflix|spotify|prime|hotstar|ticket|concert|gaming|pvr|inox)\b/i.test(
      text,
    )
  ) {
    return ExpenseCategory.ENTERTAINMENT;
  }
  if (
    /\b(amazon|flipkart|meesho|myntra|ajio|nykaa|store|shop|apparel|pharmacy|medical|chemist|clinic)\b/i.test(
      text,
    )
  ) {
    return ExpenseCategory.SHOPPING;
  }
  return ExpenseCategory.OTHER;
}

function cleanPayeeCandidate(raw: string): string {
  return raw
    .replace(/\b(?:vpa|upi\s*id)\b[:\s-]*/gi, '')
    .replace(/\s*\(?(?:credited|debited)\)?$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPayeeName(
  text: string,
  paymentAppName: string,
  vpa: string | null,
): string {
  // Structured bank UPI narration like UPI/DR/123456789012/SHARMA TEA/HDFC/sharma@okaxis
  const slashNarration =
    /\bUPI\/(?:DR|P2M|P2A)\/\d{6,16}\/([A-Za-z0-9 &.'\-\/]{2,42}?)(?:\/|$)/i.exec(text);
  if (slashNarration?.[1]) {
    const cleaned = cleanPayeeCandidate(slashNarration[1]);
    if (cleaned.length >= 2 && !/^(?:upi|dr|cr)$/i.test(cleaned)) {
      return cleaned;
    }
  }

  const patterns = [
    /(?:paid|sent|transferred|payment(?:\s+successful|\s+confirmed)?(?:\s+of)?)\s+(?:(?:₹|rs\.?|inr)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?\s+)?to\s+(?:vpa\s+)?([A-Za-z0-9][A-Za-z0-9 &.'@_\-\/]{1,48}?)(?=\s+(?:via|using|through|on|for|at|upi|ref|refno|with|from|not\s+you)\b|[.,;\n]|$)/i,
    /(?:trf\s+to|transfer\s+to)\s+([A-Za-z0-9][A-Za-z0-9 &.'@_\-\/]{1,44}?)(?=\s+(?:ref|refno|utr|on|via|upi|not\s+you)\b|[.,;\n]|$)/i,
    /(?:merchant|payee|beneficiary|to\s+vpa)\s*[:\-]?\s*([A-Za-z0-9][A-Za-z0-9 &.'@_\-\/]{1,44}?)(?=\s+(?:via|upi|ref|refno|utr|credited)\b|[.,;\n]|$)/i,
    /\b(?:paid|debited).*?\bto\s+(?:vpa\s+)?([A-Za-z0-9][A-Za-z0-9 &.'@_\-\/]{1,48}?)(?=\s+(?:via|using|through|on|for|at|upi|ref|refno|with)\b|[.,;\n]|$)/i,
    /;\s*([A-Za-z0-9][A-Za-z0-9 &.'@_\-]{1,44}?)\s+credited\b/i,
    /\bat\s+([A-Za-z0-9][A-Za-z0-9 &.'\-\/]{1,42}?)(?=\s+(?:via|using|on|upi|ref|refno)\b|[.,;\n]|$)/i,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const candidate = match?.[1] ? cleanPayeeCandidate(match[1]) : '';
    if (
      candidate &&
      candidate.length >= 2 &&
      !/^(?:your|the|upi|account|a\/c|vpa|not you)$/i.test(candidate)
    ) {
      return candidate;
    }
  }

  if (vpa) {
    const handlePrefix = vpa.split('@')[0]?.replace(/[._-]+/g, ' ').trim();
    if (handlePrefix && handlePrefix.length >= 3 && !/^\d+$/.test(handlePrefix)) {
      return handlePrefix;
    }
    return vpa;
  }

  return `${paymentAppName} Payment`;
}

function extractUpiRef(text: string): string | null {
  const explicit =
    /(?:upi\s*(?:ref(?:\s*no\.?)?|id|txn(?:\s*id)?)|ref(?:\s*no\.?)?|utr|transaction\s*(?:id|ref(?:erence)?))\s*[:#\-]?\s*([A-Za-z0-9]{6,24})/i.exec(
      text,
    );
  if (explicit?.[1]) return explicit[1];

  const slashRef = /\bUPI\/(?:DR|CR|P2M|P2A)\/(\d{8,18})\b/i.exec(text);
  if (slashRef?.[1]) return slashRef[1];

  const colonRef = /\bUPI[:\-](\d{9,16})\b/i.exec(text);
  return colonRef?.[1] ?? null;
}

export function parseOnlinePaymentReceipt(
  msg: GmailRawMessage & { defaultDate?: string },
): ExpenseEntry | null {
  const from = msg.headers.from ?? '';
  const subject = msg.headers.subject ?? '';
  const body = msg.bodyText ?? msg.snippet ?? '';
  const fullText = `${subject}\n${msg.snippet ?? ''}\n${body}`.trim();

  if (!fullText) return null;

  // Reject OTPs / verification codes
  if (
    /\b(otp|one[\s-]*time\s*password|verification\s*code|login\s*code|do\s*not\s*share\s*(?:this|your)?\s*(?:code|otp))\b/i.test(
      fullText,
    )
  ) {
    return null;
  }

  // Reject promotional / cashback / reward spam
  if (
    /\b(win\s*(?:up\s*to|upto)|scratch\s*card|refer\s*(?:&|and)\s*earn|pre[\s-]*approved|apply\s*now|flat\s*\d+%\s*off|claim\s*(?:your\s*)?(?:reward|cashback)|unlocked\s*a\s*reward)\b/i.test(
      fullText,
    )
  ) {
    return null;
  }

  const hasExplicitDebit =
    /\b(?:a\/c|acct|account)\b[^.\n]{0,30}\bdebited\b|\bdebited\s*(?:by|for|with|from|of)\b|\b(?:you\s+)?paid\b|\bsent\s*(?:to|₹|rs\.?|inr)\b/i.test(
      fullText,
    );

  // Reject incoming credits / money received / refunds (while allowing bank debit SMS like "A/c debited; merchant@ybl credited")
  if (
    /\b(money\s*received|you\s*(?:have\s*)?received|received\s*(?:from|₹|rs\.?|inr)|refund\s*(?:processed|credited|initiated)|cashback\s*credited|credited\s*(?:to|in|into)\s*(?:your|a\/c|acct))\b/i.test(
      fullText,
    ) ||
    (!hasExplicitDebit &&
      /\bcredited\s*(?:to|in|into|with)\b/i.test(fullText))
  ) {
    return null;
  }

  // Must confirm an outgoing payment / receipt / IRCTC ticket booking
  const isIrctcTicket =
    /\b(irctc|indian\s*railways)\b/i.test(fullText) ||
    /\bpnr\s*[:#\-]?\s*\d{10}\b/i.test(fullText);

  const hasPaymentConfirmation =
    /\b(paid|debited|spent|sent\s*(?:to|₹|rs\.?|inr)|trf\s+to|payment\s*(?:of|to|successful|success|confirmed|completed|receipt)|upi\s*(?:ref|txn|transaction)|upi\/(?:dr|p2m|p2a)|ref\s*no|utr|transaction\s*(?:id|ref|successful)|bill\s*paid|order\s*paid|receipt|ticket\s*booked|e-?ticket|fare|booked)\b/i.test(
      fullText,
    );
  if (!hasPaymentConfirmation) return null;

  const vpa = extractVpaFromText(fullText);
  const paymentAppName = detectOnlinePaymentApp(from, subject, fullText);
  if (!paymentAppName && !isIrctcTicket) return null;

  const amount = extractAmountINR(fullText);
  if (!amount) return null;

  let date: string;
  let time: string;
  if (msg.internalDate || msg.headers.date) {
    const formatted = formatEmailDateTime(msg.internalDate, msg.headers.date);
    date = formatted.date;
    time = formatted.time;
  } else {
    const inlineDate =
      parseFlexibleIndianDate(
        /(?:\bon\b|\bdate\b)\s*[:\-]?\s*([0-9]{1,4}[-/\s][A-Za-z0-9]{2,9}[-/\s][0-9]{2,4})/i.exec(
          fullText,
        )?.[1] ??
          /\b(\d{4}-\d{2}-\d{2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4})\b/.exec(
            fullText,
          )?.[1] ??
          '',
      );
    date = inlineDate ?? msg.defaultDate ?? getTodayDateStr();
    const inlineTimeMatch = /\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\s*(am|pm)?\b/i.exec(
      fullText,
    );
    if (inlineTimeMatch) {
      let hh = Number(inlineTimeMatch[1]);
      const mm = inlineTimeMatch[2];
      const mer = inlineTimeMatch[3]?.toLowerCase();
      if (mer === 'pm' && hh < 12) hh += 12;
      if (mer === 'am' && hh === 12) hh = 0;
      time = `${String(hh).padStart(2, '0')}:${mm}`;
    } else {
      time = '18:00';
    }
  }

  const upiRef = extractUpiRef(fullText);

  if (isIrctcTicket) {
    const { pnr, trainNo } = extractIrctcDetails(fullText);
    const metaParts = [
      pnr ? `PNR ${pnr}` : null,
      trainNo ? `Train ${trainNo}` : null,
      paymentAppName ? `via ${paymentAppName}` : null,
      upiRef ? `Ref ${upiRef}` : null,
    ].filter(Boolean);

    const merchantLabel = trainNo
      ? `IRCTC Train ${trainNo}${paymentAppName ? ` (${paymentAppName})` : ''}`
      : `IRCTC Rail Ticket${paymentAppName ? ` (${paymentAppName})` : ''}`;

    return {
      id: msg.id.startsWith('gmail-') || msg.id.startsWith('pay-') ? msg.id : `pay-${msg.id}`,
      merchant: merchantLabel.slice(0, 90),
      amount,
      date,
      time,
      mode: PaymentMode.ONLINE,
      category: ExpenseCategory.TRANSPORT,
      appId: 'irctc',
      source: 'app_sync',
      notes:
        metaParts.length > 0
          ? `IRCTC e-ticket · ${metaParts.join(' · ')}`
          : 'IRCTC e-ticket receipt',
      upiMeta:
        paymentAppName || vpa || upiRef
          ? {
              upiApp: paymentAppName ?? undefined,
              vpa: vpa ?? undefined,
              utr: upiRef ?? undefined,
              payeeRaw: 'IRCTC',
            }
          : undefined,
    };
  }

  const effectivePaymentApp = paymentAppName!;
  const payee = extractPayeeName(fullText, effectivePaymentApp, vpa);
  const matchedMerchantApp = matchAppFromEmail('', payee, `${payee} ${vpa ?? ''}`);

  const merchantLabel = payee.toLowerCase().includes(effectivePaymentApp.toLowerCase())
    ? payee
    : `${payee} (${effectivePaymentApp})`;

  const noteParts = [
    `${effectivePaymentApp} payment receipt`,
    vpa ? `VPA ${vpa}` : null,
    upiRef ? `Ref ${upiRef}` : null,
  ].filter(Boolean);

  return {
    id: msg.id.startsWith('gmail-') || msg.id.startsWith('pay-') ? msg.id : `pay-${msg.id}`,
    merchant: merchantLabel.slice(0, 90),
    amount,
    date,
    time,
    mode: PaymentMode.ONLINE,
    category: matchedMerchantApp?.category ?? inferExpenseCategory(`${payee} ${vpa ?? ''} ${fullText}`),
    appId: matchedMerchantApp?.appId ?? 'upi_payment',
    source: 'app_sync',
    notes: noteParts.join(' · '),
    upiMeta: {
      upiApp: effectivePaymentApp,
      vpa: vpa ?? undefined,
      utr: upiRef ?? undefined,
      payeeRaw: payee,
    },
  };
}

export interface PaymentReceiptBatchResult {
  receipts: ExpenseEntry[];
  totalScanned: number;
  ignoredCount: number;
}

export function parsePaymentAppReceiptBatch(
  rawText: string,
  defaultDate?: string,
): PaymentReceiptBatchResult {
  const blocks = rawText
    .split(/\n\s*(?:---+|===+)\s*\n|\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  // Split single-newline blocks only when multiple lines are standalone alerts/receipts (not a single multi-line SMS)
  let candidates = blocks;
  if (blocks.length === 1 && blocks[0].includes('\n')) {
    const lines = blocks[0]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const hasContinuationLine = lines.some((l) =>
      /^(?:on\s+\d|to\s+|at\s+|via\s+|for\s+|from\s+|upi\s*ref|ref\s*no|refno|utr|avl\.?\s*bal|avail\.?\s*bal|clear\s*bal|not\s+you)/i.test(
        l,
      ),
    );
    const standaloneLines = lines.filter((l) =>
      /\b(?:paid|debited|credited|received|otp|verification\s*code|scratch\s*card|cashback|pnr|ticket\s*booked)\b/i.test(
        l,
      ),
    );
    if (!hasContinuationLine && standaloneLines.length >= 2 && standaloneLines.length === lines.length) {
      candidates = lines;
    }
  }

  const receipts: ExpenseEntry[] = [];
  let ignoredCount = 0;

  candidates.forEach((block, idx) => {
    const parsed = parseOnlinePaymentReceipt({
      id: `pay-${Date.now()}-${idx}`,
      headers: {},
      bodyText: block,
      defaultDate,
    });
    if (parsed) {
      receipts.push(parsed);
    } else {
      ignoredCount += 1;
    }
  });

  return {
    receipts,
    totalScanned: candidates.length,
    ignoredCount,
  };
}

export interface CsvStatementParseResult {
  entries: ExpenseEntry[];
  skippedCredits: number;
  skippedInvalid: number;
}

export function parseStatementCsvDetailed(csvText: string): CsvStatementParseResult {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return { entries: [], skippedCredits: 0, skippedInvalid: 0 };
  }

  const splitCsvLine = (line: string): string[] => {
    const out: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    out.push(current.trim());
    return out;
  };

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const dateIdx = headers.findIndex((h) => h.includes('date'));
  const descIdx = headers.findIndex(
    (h) =>
      h.includes('merchant') ||
      h.includes('description') ||
      h.includes('item') ||
      h.includes('narration') ||
      h.includes('particular') ||
      h.includes('remark') ||
      h.includes('title'),
  );
  const debitIdx = headers.findIndex(
    (h) =>
      h.includes('debit') ||
      h.includes('withdrawal') ||
      h.includes('dr amt') ||
      h.includes('paid'),
  );
  const creditIdx = headers.findIndex(
    (h) => h.includes('credit') || h.includes('deposit') || h.includes('cr amt'),
  );
  const amtIdx =
    debitIdx !== -1
      ? debitIdx
      : headers.findIndex(
          (h) => h.includes('amount') || h.includes('total') || h.includes('inr'),
        );
  const typeIdx = headers.findIndex(
    (h) => h === 'type' || h.includes('dr/cr') || h.includes('cr/dr'),
  );
  const modeIdx = headers.findIndex((h) => h.includes('mode') || h.includes('payment'));
  const utrIdx = headers.findIndex(
    (h) => h.includes('utr') || h.includes('ref') || h.includes('txn'),
  );

  if (descIdx === -1 || amtIdx === -1) {
    return { entries: [], skippedCredits: 0, skippedInvalid: 0 };
  }

  const todayFallback = getTodayDateStr();
  const entries: ExpenseEntry[] = [];
  let skippedCredits = 0;
  let skippedInvalid = 0;

  for (let i = 1; i < lines.length; i += 1) {
    const cols = splitCsvLine(lines[i]);
    const merchant = cols[descIdx]?.trim();

    const typeVal = typeIdx !== -1 ? (cols[typeIdx] ?? '').trim().toLowerCase() : '';
    const creditVal =
      creditIdx !== -1 ? Number((cols[creditIdx] ?? '').replace(/[₹,\s]/g, '')) : 0;
    const rawAmtStr = (cols[amtIdx] ?? '').replace(/[₹,\s]/g, '');
    const numericAmt = Number(rawAmtStr);

    if (
      typeVal === 'cr' ||
      typeVal === 'credit' ||
      (debitIdx !== -1 &&
        (!Number.isFinite(numericAmt) || numericAmt <= 0) &&
        Number.isFinite(creditVal) &&
        creditVal > 0) ||
      numericAmt < 0
    ) {
      skippedCredits += 1;
      continue;
    }

    const amount = Math.round(numericAmt);
    if (!merchant || !Number.isFinite(amount) || amount <= 0) {
      skippedInvalid += 1;
      continue;
    }

    const date =
      (dateIdx !== -1 && cols[dateIdx]
        ? parseFlexibleIndianDate(cols[dateIdx])
        : null) ?? todayFallback;

    const modeStr = modeIdx !== -1 ? (cols[modeIdx] ?? '') : '';
    const mode = /\bcash\b|\bcod\b/i.test(modeStr)
      ? PaymentMode.CASH
      : /\bonline\b|\bupi\b|\bcard\b|\bimps\b|\bneft\b/i.test(modeStr)
        ? PaymentMode.ONLINE
        : detectPaymentMode(merchant);

    const vpa = extractVpaFromText(merchant);
    const utr = (utrIdx !== -1 ? cols[utrIdx]?.trim() : null) || extractUpiRef(merchant);
    const upiApp =
      mode === PaymentMode.ONLINE
        ? detectOnlinePaymentApp('', '', `${merchant} ${modeStr}`) ??
          detectUpiAppFromVpa(vpa) ??
          (/\bupi\b/i.test(`${merchant} ${modeStr}`) ? 'Bank UPI' : null)
        : null;

    const matched = matchAppFromEmail('', merchant, merchant);
    const cleanMerchant = upiApp
      ? extractPayeeName(merchant, upiApp, vpa)
      : merchant;

    entries.push({
      id: `csv-${Date.now()}-${i}`,
      merchant: (cleanMerchant || merchant).slice(0, 120),
      amount,
      date,
      time: '12:00',
      mode,
      category:
        matched?.category ??
        (upiApp ? inferExpenseCategory(`${merchant} ${vpa ?? ''}`) : ExpenseCategory.OTHER),
      appId: matched?.appId ?? (upiApp ? 'upi_payment' : 'manual'),
      source: matched || upiApp ? 'app_sync' : 'manual',
      notes: [
        'Imported from CSV statement',
        upiApp ? `via ${upiApp}` : null,
        vpa ? `VPA ${vpa}` : null,
        utr ? `Ref ${utr}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      upiMeta:
        upiApp || vpa || utr
          ? {
              upiApp: upiApp ?? undefined,
              vpa: vpa ?? undefined,
              utr: utr ?? undefined,
              payeeRaw: cleanMerchant || merchant,
            }
          : undefined,
    });
  }

  return { entries, skippedCredits, skippedInvalid };
}

export function parseStatementCsv(csvText: string): ExpenseEntry[] {
  return parseStatementCsvDetailed(csvText).entries;
}
