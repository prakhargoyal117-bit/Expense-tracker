import { ExpenseCategory, type ExpenseEntry, PaymentMode } from '../types/expense';
import { getTodayDateStr } from '../data/seedData';
import { matchAppFromEmail } from '../utils/gmailParser';
import { getLocalHHmm } from '../utils/reminders';
import { detectUpiAppFromVpa, parseUpiDeepLink } from '../utils/upiHelpers';

export interface ParsedScreenshotResult {
  entry: ExpenseEntry | null;
  qrPayload?: {
    vpa: string;
    payeeName: string;
    amount?: number;
    note?: string;
  } | null;
  rejectedReason?: string;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.readAsDataURL(file);
  });
}

function mapCategoryString(raw?: string): ExpenseCategory {
  const normalized = (raw ?? '').trim().toLowerCase();
  for (const cat of Object.values(ExpenseCategory)) {
    if (cat.toLowerCase() === normalized) return cat;
  }
  if (normalized.includes('food') || normalized.includes('dining')) return ExpenseCategory.FOOD;
  if (normalized.includes('groc')) return ExpenseCategory.GROCERIES;
  if (normalized.includes('trans') || normalized.includes('travel')) return ExpenseCategory.TRANSPORT;
  if (normalized.includes('acad') || normalized.includes('book')) return ExpenseCategory.ACADEMICS;
  if (normalized.includes('ent')) return ExpenseCategory.ENTERTAINMENT;
  if (normalized.includes('shop')) return ExpenseCategory.SHOPPING;
  return ExpenseCategory.OTHER;
}

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

/**
 * Attempts offline UPI QR detection via the browser's BarcodeDetector API
 * (available in Chrome/Edge/Android). Returns null when unsupported or no QR found.
 */
export async function tryDecodeUpiQrFromFile(file: File): Promise<{
  vpa: string;
  payeeName: string;
  amount?: number;
  note?: string;
} | null> {
  const DetectorCtor = (
    globalThis as unknown as {
      BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
    }
  ).BarcodeDetector;
  if (!DetectorCtor || typeof createImageBitmap !== 'function') return null;

  try {
    const bitmap = await createImageBitmap(file);
    try {
      const detector = new DetectorCtor({ formats: ['qr_code'] });
      const codes = await detector.detect(bitmap);
      for (const code of codes) {
        if (!code.rawValue) continue;
        const parsed = parseUpiDeepLink(code.rawValue);
        if (parsed) return parsed;
      }
    } finally {
      bitmap.close();
    }
  } catch {
    // Graceful fallback to Gemini or manual entry
  }
  return null;
}

/**
 * Extracts structured UPI payment fields from a payment screenshot (GPay, PhonePe, Paytm,
 * FamPay, Navi UPI, BHIM, etc.) directly from the browser using the user's Gemini API key.
 */
export async function extractUpiReceiptFromScreenshot(
  file: File,
  apiKey: string,
): Promise<ParsedScreenshotResult> {
  const qrMatch = await tryDecodeUpiQrFromFile(file);
  if (qrMatch) {
    return { entry: null, qrPayload: qrMatch };
  }

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return {
      entry: null,
      rejectedReason:
        'Add your free Gemini API key above to scan payment screenshots automatically, or paste the bank SMS instead.',
    };
  }

  const { GoogleGenAI, Type } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey: trimmedKey });
  const base64Data = await fileToBase64(file);
  const mimeType = file.type || 'image/png';

  const prompt = [
    'You are inspecting an Indian UPI payment screenshot or transaction receipt.',
    'Extract only completed OUTGOING payments (paid/sent/debited).',
    'If the image shows money received, a failed/pending payment, an OTP, a promo/scratch card, or is not a payment receipt, set isOutgoingPayment=false.',
    'For completed outgoing payments, extract merchant/payee name, exact rounded INR integer amount, date (YYYY-MM-DD if visible else empty), time (HH:mm 24h if visible else empty), UPI app name (e.g. Google Pay, PhonePe, Paytm, FamPay, Navi UPI, BHIM UPI, Amazon Pay, CRED, Super.money, Bank UPI), payee UPI VPA if visible, 12-digit UTR/UPI Reference ID if visible, and the best matching ExpenseCategory.',
  ].join(' ');

  const schema = {
    type: Type.OBJECT,
    properties: {
      isOutgoingPayment: { type: Type.BOOLEAN },
      rejectionReason: { type: Type.STRING },
      merchant: { type: Type.STRING },
      amount: { type: Type.NUMBER },
      date: { type: Type.STRING },
      time: { type: Type.STRING },
      upiApp: { type: Type.STRING },
      vpa: { type: Type.STRING },
      utr: { type: Type.STRING },
      category: { type: Type.STRING },
    },
    required: ['isOutgoingPayment'],
  };

  let rawJson = '';
  try {
    const response = await ai.models.generateContent({
      model: 'gemini-3-flash-preview',
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType, data: base64Data } },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
      },
    });
    rawJson = response.text ?? '';
  } catch {
    const fallbackResponse = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType, data: base64Data } },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
      },
    });
    rawJson = fallbackResponse.text ?? '';
  }

  const parsed = JSON.parse(rawJson) as {
    isOutgoingPayment?: boolean;
    rejectionReason?: string;
    merchant?: string;
    amount?: number;
    date?: string;
    time?: string;
    upiApp?: string;
    vpa?: string;
    utr?: string;
    category?: string;
  };

  if (!parsed.isOutgoingPayment) {
    return {
      entry: null,
      rejectedReason:
        parsed.rejectionReason ||
        'Screenshot did not show a completed outgoing UPI payment.',
    };
  }

  const amount = Math.round(Number(parsed.amount ?? 0));
  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      entry: null,
      rejectedReason: 'Could not read a valid INR amount from this screenshot.',
    };
  }

  const vpa = parsed.vpa?.trim().toLowerCase() || undefined;
  const upiApp =
    parsed.upiApp?.trim() || detectUpiAppFromVpa(vpa) || 'UPI Payment App';
  const utr = parsed.utr?.trim() || undefined;
  const payeeRaw = parsed.merchant?.trim() || vpa || `${upiApp} Payment`;
  const matchedApp = matchAppFromEmail('', payeeRaw, `${payeeRaw} ${vpa ?? ''}`);

  const date =
    parsed.date && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date.trim())
      ? parsed.date.trim()
      : getTodayDateStr();
  const time =
    parsed.time && /^([01]\d|2[0-3]):[0-5]\d$/.test(parsed.time.trim())
      ? parsed.time.trim()
      : getLocalHHmm();

  const merchantLabel = payeeRaw.toLowerCase().includes(upiApp.toLowerCase())
    ? payeeRaw
    : `${payeeRaw} (${upiApp})`;

  const noteParts = [
    `${upiApp} screenshot receipt`,
    vpa ? `VPA ${vpa}` : null,
    utr ? `Ref ${utr}` : null,
  ].filter(Boolean);

  return {
    entry: {
      id: `upishot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      merchant: merchantLabel.slice(0, 90),
      amount,
      date,
      time,
      mode: PaymentMode.ONLINE,
      category: matchedApp?.category ?? mapCategoryString(parsed.category),
      appId: matchedApp?.appId ?? 'upi_payment',
      source: 'app_sync',
      notes: noteParts.join(' · '),
      upiMeta: {
        upiApp,
        vpa,
        utr,
        payeeRaw,
      },
    },
  };
}
