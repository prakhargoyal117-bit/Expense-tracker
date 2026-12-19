import { useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  BookmarkPlus,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  ExternalLink,
  ImagePlus,
  KeyRound,
  MessageSquareText,
  QrCode,
  Send,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import {
  ExpenseCategory,
  type ExpenseEntry,
  type ManualExpenseInput,
  PaymentMode,
  type SavedUpiPayee,
  type UpiMerchantRule,
} from '../types/expense';
import { getTodayDateStr } from '../data/seedData';
import { formatINR } from '../utils/analytics';
import {
  parsePaymentAppReceiptBatch,
  parseStatementCsvDetailed,
} from '../utils/gmailParser';
import { getLocalHHmm } from '../utils/reminders';
import {
  UPI_APP_PROVIDERS,
  applyMerchantRules,
  buildUpiDeepLink,
  computeUpiInsights,
  detectUpiAppFromVpa,
  isDuplicateExpense,
  parseUpiDeepLink,
} from '../utils/upiHelpers';
import { extractUpiReceiptFromScreenshot } from '../services/upiScreenshotService';

interface PreviewRow {
  entry: ExpenseEntry;
  selected: boolean;
  isDuplicate: boolean;
  rememberRule: boolean;
  ruleDisplayName: string;
}

interface UpiHubViewProps {
  expenses: ExpenseEntry[];
  selectedMonth: string;
  savedPayees: SavedUpiPayee[];
  merchantRules: UpiMerchantRule[];
  geminiApiKey: string;
  onLogQuickUpi: (input: ManualExpenseInput, savePayee?: Omit<SavedUpiPayee, 'id'>) => void;
  onBatchImportEntries: (
    entries: ExpenseEntry[],
    newRules: Array<Omit<UpiMerchantRule, 'id'>>,
  ) => { imported: number; duplicates: number };
  onDeleteSavedPayee: (id: string) => void;
  onAddMerchantRule: (rule: Omit<UpiMerchantRule, 'id'>) => void;
  onDeleteMerchantRule: (id: string) => void;
  onSaveGeminiApiKey: (key: string) => void;
  onFilterUpiLedger: () => void;
}

type HubTab = 'quick' | 'sms' | 'screenshot';

const QUICK_AMOUNTS = [20, 50, 100, 200, 500] as const;

export function UpiHubView({
  expenses,
  selectedMonth,
  savedPayees,
  merchantRules,
  geminiApiKey,
  onLogQuickUpi,
  onBatchImportEntries,
  onDeleteSavedPayee,
  onAddMerchantRule,
  onDeleteMerchantRule,
  onSaveGeminiApiKey,
  onFilterUpiLedger,
}: UpiHubViewProps) {
  const [activeTab, setActiveTab] = useState<HubTab>('quick');

  // Quick UPI Log + QR Deep-Link state
  const [qrInput, setQrInput] = useState('');
  const [quickPayee, setQuickPayee] = useState('');
  const [quickVpa, setQuickVpa] = useState('');
  const [quickAmount, setQuickAmount] = useState('');
  const [quickApp, setQuickApp] = useState<string>('Google Pay');
  const [quickCategory, setQuickCategory] = useState<ExpenseCategory>(ExpenseCategory.FOOD);
  const [quickUtr, setQuickUtr] = useState('');
  const [quickNotes, setQuickNotes] = useState('');
  const [saveAsFrequent, setSaveAsFrequent] = useState(true);
  const [quickNotice, setQuickNotice] = useState<string | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);

  // SMS / Notification Batch Scanner + Preview state
  const [smsText, setSmsText] = useState('');
  const [previewRows, setPreviewRows] = useState<PreviewRow[]>([]);
  const [scanSummary, setScanSummary] = useState<string | null>(null);

  // Screenshot / QR Image Scanner state
  const [apiKeyDraft, setApiKeyDraft] = useState(geminiApiKey);
  const [showKeyInput, setShowKeyInput] = useState(!geminiApiKey);
  const [isScanningShot, setIsScanningShot] = useState(false);
  const [shotError, setShotError] = useState<string | null>(null);

  // Merchant Rule manual form state
  const [rulePattern, setRulePattern] = useState('');
  const [ruleName, setRuleName] = useState('');
  const [ruleCategory, setRuleCategory] = useState<ExpenseCategory>(ExpenseCategory.FOOD);

  const upiInsights = useMemo(
    () => computeUpiInsights(expenses, selectedMonth),
    [expenses, selectedMonth],
  );

  const populatePreviewFromEntries = (rawEntries: ExpenseEntry[], summaryMsg: string) => {
    const rows: PreviewRow[] = rawEntries.map((raw) => {
      const enriched = applyMerchantRules(raw, merchantRules);
      const dup = isDuplicateExpense(enriched, expenses);
      return {
        entry: enriched,
        selected: !dup,
        isDuplicate: dup,
        rememberRule: false,
        ruleDisplayName: enriched.upiMeta?.payeeRaw || enriched.merchant.replace(/\s*\([^)]+\)\s*$/, ''),
      };
    });
    setPreviewRows(rows);
    setScanSummary(summaryMsg);
  };

  const handleApplyQrString = (val: string) => {
    setQrInput(val);
    const parsed = parseUpiDeepLink(val);
    if (parsed) {
      setQuickPayee(parsed.payeeName);
      setQuickVpa(parsed.vpa);
      if (parsed.amount) setQuickAmount(String(parsed.amount));
      if (parsed.note) setQuickNotes(parsed.note);
      const detectedApp = detectUpiAppFromVpa(parsed.vpa);
      if (detectedApp) setQuickApp(detectedApp);
      setQuickNotice(`Decoded UPI QR for ${parsed.payeeName} (${parsed.vpa}).`);
      setQuickError(null);
    }
  };

  const handleSelectSavedPayee = (payee: SavedUpiPayee) => {
    setQuickPayee(payee.name);
    setQuickVpa(payee.vpa ?? '');
    setQuickCategory(payee.category);
    if (payee.preferredApp) setQuickApp(payee.preferredApp);
    if (payee.defaultAmount) setQuickAmount(String(payee.defaultAmount));
    setSaveAsFrequent(false);
    setQuickError(null);
    setQuickNotice(`Loaded saved payee "${payee.name}". Tap an amount or log directly.`);
  };

  const submitQuickUpi = (launchUpiApp: boolean) => {
    setQuickError(null);
    setQuickNotice(null);

    const payeeTrimmed = quickPayee.trim();
    const vpaTrimmed = quickVpa.trim().toLowerCase();
    const amt = Math.round(Number(quickAmount));

    if (payeeTrimmed.length < 2 && !vpaTrimmed) {
      setQuickError('Enter a merchant/payee name or UPI VPA.');
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0 || amt > 1_000_000) {
      setQuickError('Enter a valid INR amount between ₹1 and ₹10,00,000.');
      return;
    }
    if (launchUpiApp && !vpaTrimmed.includes('@')) {
      setQuickError('Enter a valid UPI ID (e.g. merchant@okaxis) to launch your UPI app.');
      return;
    }

    const displayMerchant = payeeTrimmed || vpaTrimmed;
    const resolvedApp = quickApp || detectUpiAppFromVpa(vpaTrimmed) || 'Bank UPI';
    const noteParts = [
      `Paid via ${resolvedApp}`,
      vpaTrimmed ? `VPA ${vpaTrimmed}` : null,
      quickUtr.trim() ? `Ref ${quickUtr.trim()}` : null,
      quickNotes.trim() || null,
    ].filter(Boolean);

    const payload: ManualExpenseInput = {
      merchant: `${displayMerchant} (${resolvedApp})`,
      amount: String(amt),
      date: getTodayDateStr(),
      time: getLocalHHmm(),
      mode: PaymentMode.ONLINE,
      category: quickCategory,
      appId: 'upi_payment',
      notes: noteParts.join(' · '),
      upiMeta: {
        upiApp: resolvedApp,
        vpa: vpaTrimmed || undefined,
        utr: quickUtr.trim() || undefined,
        payeeRaw: displayMerchant,
      },
    };

    onLogQuickUpi(
      payload,
      saveAsFrequent
        ? {
            name: displayMerchant,
            vpa: vpaTrimmed || undefined,
            category: quickCategory,
            defaultAmount: amt,
            preferredApp: resolvedApp,
          }
        : undefined,
    );

    if (launchUpiApp && vpaTrimmed) {
      const deepLink = buildUpiDeepLink({
        vpa: vpaTrimmed,
        payeeName: displayMerchant,
        amount: amt,
        note: quickNotes.trim() || undefined,
      });
      window.location.href = deepLink;
    }

    setQuickAmount('');
    setQuickUtr('');
    setQuickNotes('');
    setQrInput('');
    setQuickNotice(`Logged ${formatINR(amt)} to ${displayMerchant} via ${resolvedApp}.`);
  };

  const handlePasteFromClipboard = async () => {
    setScanSummary(null);
    if (!navigator.clipboard?.readText) {
      setScanSummary('Clipboard read is unavailable in this browser—paste your SMS or UPI alert manually below.');
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setScanSummary('Your clipboard is empty. Copy a bank debit SMS or UPI alert first.');
        return;
      }
      setSmsText((prev) => (prev.trim() ? `${prev.trim()}\n\n${text.trim()}` : text.trim()));
      const batch = parsePaymentAppReceiptBatch(text, getTodayDateStr());
      if (batch.receipts.length > 0) {
        populatePreviewFromEntries(
          batch.receipts,
          `Detected ${batch.receipts.length} UPI/bank debit message(s) from clipboard (${batch.ignoredCount} non-debit ignored). Review and import below.`,
        );
      } else {
        setScanSummary('Pasted clipboard text above, but no outgoing UPI debit was detected automatically.');
      }
    } catch {
      setScanSummary('Browser blocked clipboard access. Paste directly into the box below.');
    }
  };

  const handleScanSmsBatch = (e: FormEvent) => {
    e.preventDefault();
    if (!smsText.trim()) {
      setScanSummary('Paste one or more bank debit SMS, UPI alerts, or Bank CSV rows first.');
      return;
    }
    const batch = parsePaymentAppReceiptBatch(smsText, getTodayDateStr());
    if (batch.receipts.length === 0) {
      setPreviewRows([]);
      setScanSummary(
        `Scanned ${batch.totalScanned} message(s) · No outgoing UPI or bank debit transactions found (OTPs, promos, and money-received alerts were ignored).`,
      );
      return;
    }
    populatePreviewFromEntries(
      batch.receipts,
      `Parsed ${batch.receipts.length} outgoing UPI/bank transaction(s) (${batch.ignoredCount} ignored). Edit categories or check duplicates before importing.`,
    );
  };

  const handleCsvPreviewUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    e.target.value = '';

    const detailed = parseStatementCsvDetailed(text);
    if (detailed.entries.length === 0) {
      setPreviewRows([]);
      setScanSummary(
        `No debit rows found in ${file.name} (skipped ${detailed.skippedCredits} credit/deposit rows). Ensure columns include Date, Narration/Merchant, and Debit/Amount.`,
      );
      return;
    }

    populatePreviewFromEntries(
      detailed.entries,
      `Parsed ${detailed.entries.length} debit row(s) from ${file.name} (skipped ${detailed.skippedCredits} credit/income row(s)). Review and import below.`,
    );
  };

  const handleScreenshotFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setShotError(null);
    setIsScanningShot(true);
    const extracted: ExpenseEntry[] = [];
    const errors: string[] = [];

    for (const file of files) {
      try {
        const res = await extractUpiReceiptFromScreenshot(file, geminiApiKey);
        if (res.qrPayload) {
          setActiveTab('quick');
          setQuickPayee(res.qrPayload.payeeName);
          setQuickVpa(res.qrPayload.vpa);
          if (res.qrPayload.amount) setQuickAmount(String(res.qrPayload.amount));
          const detectedApp = detectUpiAppFromVpa(res.qrPayload.vpa);
          if (detectedApp) setQuickApp(detectedApp);
          setQuickNotice(`Decoded UPI QR from "${file.name}": ${res.qrPayload.payeeName} (${res.qrPayload.vpa}).`);
        } else if (res.entry) {
          extracted.push(res.entry);
        } else if (res.rejectedReason) {
          errors.push(`${file.name}: ${res.rejectedReason}`);
        }
      } catch (err) {
        errors.push(
          `${file.name}: ${err instanceof Error ? err.message : 'Could not scan image.'}`,
        );
      }
    }

    setIsScanningShot(false);
    if (errors.length > 0) {
      setShotError(errors.join(' '));
    }
    if (extracted.length > 0) {
      populatePreviewFromEntries(
        extracted,
        `Extracted ${extracted.length} UPI receipt(s) from screenshot(s). Review and import below.`,
      );
    }
  };

  const handleConfirmPreviewImport = () => {
    const selectedRows = previewRows.filter((r) => r.selected);
    if (selectedRows.length === 0) return;

    const newRules: Array<Omit<UpiMerchantRule, 'id'>> = [];
    for (const row of selectedRows) {
      if (row.rememberRule) {
        const pattern =
          row.entry.upiMeta?.vpa ||
          row.entry.upiMeta?.payeeRaw ||
          row.entry.merchant;
        if (pattern.trim().length >= 2) {
          newRules.push({
            matchPattern: pattern.trim().toLowerCase(),
            displayName: row.ruleDisplayName.trim() || pattern.trim(),
            category: row.entry.category,
            appId: row.entry.appId,
          });
        }
      }
    }

    const result = onBatchImportEntries(
      selectedRows.map((r) => r.entry),
      newRules,
    );
    setPreviewRows([]);
    setSmsText('');
    setScanSummary(
      `Imported ${result.imported} UPI transaction(s) into your encrypted vault${
        result.duplicates > 0 ? ` · Skipped ${result.duplicates} duplicate(s)` : ''
      }.`,
    );
  };

  const selectedPreviewCount = previewRows.filter((r) => r.selected).length;

  return (
    <div className="space-y-6">
      {/* KPI Summary Strip */}
      <section aria-label="UPI Spending Summary" className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-500">UPI Spend (Selected Period)</p>
            <span className="text-xs font-mono font-semibold text-teal-800">
              {upiInsights.upiShareOfOnlinePct}% of Online
            </span>
          </div>
          <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatINR(upiInsights.totalUpiSpend)}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            {upiInsights.upiCount} UPI {upiInsights.upiCount === 1 ? 'transaction' : 'transactions'} tracked
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <p className="text-xs font-medium text-slate-500">Primary UPI App Rail</p>
          {upiInsights.appBreakdown[0] ? (
            <>
              <p className="mt-2 text-xl font-bold text-slate-900 truncate">
                {upiInsights.appBreakdown[0].upiApp}
              </p>
              <p className="mt-2 text-xs text-slate-500 font-mono tabular-nums">
                {formatINR(upiInsights.appBreakdown[0].totalSpend)} across{' '}
                {upiInsights.appBreakdown[0].count} txns ({upiInsights.appBreakdown[0].sharePct}%)
              </p>
            </>
          ) : (
            <>
              <p className="mt-2 text-sm font-medium text-slate-700">No UPI entries yet</p>
              <p className="mt-2 text-xs text-slate-500">
                Log via Quick Pay, Bank Debit SMS, Bank CSV, or Screenshots
              </p>
            </>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-500">Smart UPI Automation</p>
            <button
              type="button"
              onClick={onFilterUpiLedger}
              className="text-xs font-medium text-teal-800 hover:underline"
            >
              View UPI Ledger
            </button>
          </div>
          <p className="mt-2 text-xl font-bold font-mono tabular-nums text-slate-900">
            {savedPayees.length} Payees · {merchantRules.length} Rules
          </p>
          <p className="mt-2 text-xs text-slate-500">
            Auto-renames cryptic VPAs &amp; blocks duplicate UTRs
          </p>
        </div>
      </section>

      {/* Main Interactive UPI Capture Workbench */}
      <section
        aria-label="UPI Payment Capture Tools"
        className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Capture UPI Payments Without Email Receipts
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Because GPay, PhonePe, Paytm, FamPay &amp; Navi UPI don&apos;t email everyday spends, capture them via 1-tap Quick Log, Bank Debit SMS, CSV statements, or Payment Screenshots.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="UPI capture methods"
            className="inline-flex flex-wrap items-center p-1 bg-slate-100 rounded-xl gap-1 self-start"
          >
            {(
              [
                { id: 'quick', label: 'Quick UPI & QR', icon: Zap },
                { id: 'sms', label: 'Bank SMS & CSV', icon: MessageSquareText },
                { id: 'screenshot', label: 'Screenshot / QR Scan', icon: Camera },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* TAB 1: QUICK UPI LOG + SAVED PAYEES + QR DEEP LINK */}
        {activeTab === 'quick' && (
          <div className="space-y-5">
            {savedPayees.length > 0 && (
              <div className="space-y-2">
                <span className="block text-xs font-semibold text-slate-700">
                  Frequent UPI Payees (1-Tap Fill)
                </span>
                <div className="flex flex-wrap gap-2">
                  {savedPayees.map((payee) => (
                    <div
                      key={payee.id}
                      className="inline-flex items-center bg-slate-50 border border-slate-200 rounded-lg overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectSavedPayee(payee)}
                        className="px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-teal-50 hover:text-teal-900 transition-colors text-left"
                      >
                        <span>{payee.name}</span>
                        {payee.defaultAmount ? (
                          <span className="ml-1.5 font-mono text-[11px] text-teal-800">
                            {formatINR(payee.defaultAmount)}
                          </span>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteSavedPayee(payee.id)}
                        aria-label={`Remove saved payee ${payee.name}`}
                        className="px-2 py-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 border-l border-slate-200"
                      >
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-8 space-y-4">
                <div>
                  <label htmlFor="upi-qr-string" className="block text-xs font-medium text-slate-700 mb-1">
                    Optional: Paste UPI QR Link (<code className="font-mono">upi://pay?pa=...</code>)
                  </label>
                  <div className="relative">
                    <QrCode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                    <input
                      id="upi-qr-string"
                      type="text"
                      value={qrInput}
                      onChange={(e) => handleApplyQrString(e.target.value)}
                      placeholder="upi://pay?pa=merchant@okaxis&pn=Chai%20Stall&am=40"
                      className="w-full pl-9 pr-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="upi-quick-payee" className="block text-xs font-medium text-slate-700 mb-1">
                      Merchant / Payee Name
                    </label>
                    <input
                      id="upi-quick-payee"
                      data-testid="upi-quick-payee-input"
                      type="text"
                      value={quickPayee}
                      onChange={(e) => setQuickPayee(e.target.value)}
                      placeholder="e.g., Sharma Chai, Metro Auto"
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    />
                  </div>

                  <div>
                    <label htmlFor="upi-quick-vpa" className="block text-xs font-medium text-slate-700 mb-1">
                      UPI ID / VPA (Optional)
                    </label>
                    <input
                      id="upi-quick-vpa"
                      type="text"
                      value={quickVpa}
                      onChange={(e) => {
                        setQuickVpa(e.target.value);
                        const inferred = detectUpiAppFromVpa(e.target.value);
                        if (inferred) setQuickApp(inferred);
                      }}
                      placeholder="e.g., sharma@okaxis"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="upi-quick-amount" className="block text-xs font-medium text-slate-700 mb-1">
                      Amount (INR)
                    </label>
                    <input
                      id="upi-quick-amount"
                      data-testid="upi-quick-amount-input"
                      type="number"
                      min="1"
                      value={quickAmount}
                      onChange={(e) => setQuickAmount(e.target.value)}
                      placeholder="150"
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    />
                  </div>

                  <div>
                    <label htmlFor="upi-quick-app" className="block text-xs font-medium text-slate-700 mb-1">
                      UPI App
                    </label>
                    <select
                      id="upi-quick-app"
                      value={quickApp}
                      onChange={(e) => setQuickApp(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    >
                      {UPI_APP_PROVIDERS.map((app) => (
                        <option key={app} value={app}>
                          {app}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="upi-quick-category" className="block text-xs font-medium text-slate-700 mb-1">
                      Category
                    </label>
                    <select
                      id="upi-quick-category"
                      value={quickCategory}
                      onChange={(e) => setQuickCategory(e.target.value as ExpenseCategory)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    >
                      {Object.values(ExpenseCategory).map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Quick Amount Chips */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-slate-500 mr-1">Quick amount:</span>
                  {QUICK_AMOUNTS.map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setQuickAmount(String(amt))}
                      className="px-2.5 py-1 text-xs font-mono font-medium bg-slate-100 hover:bg-teal-50 hover:text-teal-900 border border-slate-200 rounded-md transition-colors"
                    >
                      +{formatINR(amt)}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="upi-quick-utr" className="block text-xs font-medium text-slate-700 mb-1">
                      UTR / UPI Ref No. (Optional)
                    </label>
                    <input
                      id="upi-quick-utr"
                      type="text"
                      value={quickUtr}
                      onChange={(e) => setQuickUtr(e.target.value)}
                      placeholder="12-digit UTR (for dedup)"
                      className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    />
                  </div>
                  <div>
                    <label htmlFor="upi-quick-notes" className="block text-xs font-medium text-slate-700 mb-1">
                      Note (Optional)
                    </label>
                    <input
                      id="upi-quick-notes"
                      type="text"
                      value={quickNotes}
                      onChange={(e) => setQuickNotes(e.target.value)}
                      placeholder="e.g., Evening snacks"
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    />
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveAsFrequent}
                    onChange={(e) => setSaveAsFrequent(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                  />
                  <span>Save payee to Frequent UPI Payees for 1-tap logging later</span>
                </label>

                {quickError && (
                  <p role="alert" className="text-xs font-medium text-red-700">
                    {quickError}
                  </p>
                )}
                {quickNotice && (
                  <p role="status" className="text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 rounded-lg px-3 py-2">
                    {quickNotice}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    data-testid="upi-quick-log-btn"
                    onClick={() => submitQuickUpi(false)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Log UPI Expense</span>
                  </button>

                  {quickVpa.includes('@') && (
                    <button
                      type="button"
                      onClick={() => submitQuickUpi(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Open UPI App &amp; Log</span>
                    </button>
                  )}
                </div>
              </div>

              <aside className="lg:col-span-4 bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3 text-xs text-slate-600">
                <h3 className="font-semibold text-slate-900 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-teal-700" aria-hidden="true" />
                  <span>Why this works without UPI emails</span>
                </h3>
                <p className="leading-relaxed">
                  UPI apps in India rarely send spent emails. SpendVault fills that gap locally:
                </p>
                <ul className="space-y-1.5 list-disc list-inside leading-relaxed">
                  <li>Save daily merchants (chai, canteen, auto) for 1-tap logging.</li>
                  <li>On mobile, <strong>Open UPI App &amp; Log</strong> triggers your installed UPI app and records the entry in one tap.</li>
                  <li>Or switch to <strong>Bank SMS &amp; CSV</strong> / <strong>Screenshot Scan</strong> to import past UPI spends in bulk.</li>
                </ul>
              </aside>
            </div>
          </div>
        )}

        {/* TAB 2: BANK DEBIT SMS + CLIPBOARD + CSV */}
        {activeTab === 'sms' && (
          <form onSubmit={handleScanSmsBatch} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-600">
                Paste SMS alerts from HDFC, SBI, ICICI, Axis, Kotak, PNB, or UPI notifications from GPay, PhonePe, Paytm, FamPay, Navi UPI &amp; Super.money. Available balances, OTPs, promos, and money-received credits are filtered out automatically.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handlePasteFromClipboard()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg transition-colors"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Paste from Clipboard</span>
                </button>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer">
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Upload Bank / UPI CSV</span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCsvPreviewUpload}
                    className="sr-only"
                  />
                </label>
              </div>
            </div>

            <div>
              <label htmlFor="upi-sms-textarea" className="sr-only">
                Paste Bank Debit SMS or UPI alerts
              </label>
              <textarea
                id="upi-sms-textarea"
                data-testid="upi-sms-textarea"
                rows={4}
                value={smsText}
                onChange={(e) => setSmsText(e.target.value)}
                placeholder={
                  'Examples:\nRs 180.00 debited from A/c **4321 on 19-12-26 to VPA chaiwala@okaxis (UPI Ref No 435112233445). Avl Bal Rs 9,420.00\nDear UPI user A/C X9012 debited by 240.0 on date 19Dec26 trf to SHARMA XEROX Refno 435199887766'
                }
                className="w-full px-3 py-2.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] text-slate-500">
                100% client-side parsing · UTR numbers automatically block duplicate imports
              </span>
              <button
                type="submit"
                data-testid="upi-sms-scan-btn"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
              >
                <MessageSquareText className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Scan &amp; Preview Debits</span>
              </button>
            </div>
          </form>
        )}

        {/* TAB 3: SCREENSHOT & QR IMAGE SCANNER */}
        {activeTab === 'screenshot' && (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-teal-700 shrink-0" aria-hidden="true" />
                  <p className="text-xs font-semibold text-slate-900">
                    Gemini Vision Key (Optional — Encrypted Inside Your Vault)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowKeyInput((p) => !p)}
                  className="text-xs font-medium text-teal-800 hover:underline self-start sm:self-auto"
                >
                  {showKeyInput ? 'Hide Key' : geminiApiKey ? 'Update Key' : 'Add Key'}
                </button>
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Merchant UPI QR photos are decoded offline when your browser supports QR detection. To also read GPay, PhonePe, Paytm, or FamPay payment screenshots, paste a Gemini API key (stored encrypted inside your vault, never sent to SpendVault servers).
              </p>
              {showKeyInput && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    placeholder="AIza... (optional Gemini API key)"
                    className="flex-1 min-w-[220px] px-3 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      onSaveGeminiApiKey(apiKeyDraft.trim());
                      setShowKeyInput(false);
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors"
                  >
                    Save to Vault
                  </button>
                </div>
              )}
            </div>

            <label className="flex flex-col items-center justify-center gap-2 p-6 border-2 border-dashed border-slate-300 rounded-xl bg-slate-50 hover:bg-slate-100/70 cursor-pointer transition-colors text-center">
              <ImagePlus className="w-6 h-6 text-teal-700" aria-hidden="true" />
              <span className="text-xs font-semibold text-slate-900">
                {isScanningShot
                  ? 'Scanning image(s)...'
                  : 'Select UPI Payment Screenshot(s) or Merchant QR Image'}
              </span>
              <span className="text-[11px] text-slate-500">
                Supports PNG, JPG, WebP from Google Pay, PhonePe, Paytm, FamPay, Navi UPI &amp; BHIM
              </span>
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={isScanningShot}
                onChange={handleScreenshotFiles}
                className="sr-only"
              />
            </label>

            {shotError && (
              <p role="alert" className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {shotError}
              </p>
            )}
          </div>
        )}

        {/* SCAN SUMMARY & PREVIEW TABLE */}
        {scanSummary && (
          <p role="status" className="text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 rounded-lg px-3.5 py-2.5">
            {scanSummary}
          </p>
        )}

        {previewRows.length > 0 && (
          <div className="border border-slate-200 rounded-xl overflow-hidden space-y-0" data-testid="upi-preview-table">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900">
                Review Parsed UPI Transactions ({selectedPreviewCount} of {previewRows.length} selected)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewRows([])}
                  className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  Discard
                </button>
                <button
                  type="button"
                  disabled={selectedPreviewCount === 0}
                  onClick={handleConfirmPreviewImport}
                  data-testid="upi-confirm-import-btn"
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Import {selectedPreviewCount} Selected</span>
                </button>
              </div>
            </div>

            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
              {previewRows.map((row, idx) => (
                <div key={row.entry.id} className="p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      aria-label={`Select ${row.entry.merchant}`}
                      checked={row.selected}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setPreviewRows((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, selected: checked } : item)),
                        );
                      }}
                      className="mt-1 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          aria-label="Edit merchant name"
                          value={row.ruleDisplayName}
                          onChange={(e) => {
                            const nextName = e.target.value;
                            setPreviewRows((prev) =>
                              prev.map((item, i) => {
                                if (i !== idx) return item;
                                const appTag = item.entry.upiMeta?.upiApp
                                  ? ` (${item.entry.upiMeta.upiApp})`
                                  : '';
                                return {
                                  ...item,
                                  ruleDisplayName: nextName,
                                  entry: {
                                    ...item.entry,
                                    merchant: `${nextName}${appTag}`,
                                  },
                                };
                              }),
                            );
                          }}
                          className="px-2 py-1 text-xs font-semibold text-slate-900 bg-slate-50 border border-slate-200 rounded-md focus:bg-white focus:outline-none focus:border-teal-700"
                        />
                        {row.entry.upiMeta?.upiApp && (
                          <span className="px-2 py-0.5 text-[10px] font-mono font-medium bg-teal-50 text-teal-900 border border-teal-200 rounded-full">
                            {row.entry.upiMeta.upiApp}
                          </span>
                        )}
                        {row.isDuplicate && (
                          <span className="px-2 py-0.5 text-[10px] font-mono font-medium bg-amber-50 text-amber-900 border border-amber-200 rounded-full">
                            Possible Duplicate
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] font-mono text-slate-500 truncate">
                        {row.entry.date} · {row.entry.upiMeta?.vpa ?? 'No VPA'} ·{' '}
                        {row.entry.upiMeta?.utr ? `UTR ${row.entry.upiMeta.utr}` : 'No UTR'}
                      </p>
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={row.rememberRule}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setPreviewRows((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, rememberRule: checked } : item,
                              ),
                            );
                          }}
                          className="rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                        />
                        <span>Remember name &amp; category for future imports</span>
                      </label>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0 pl-7 lg:pl-0">
                    <select
                      aria-label={`Category for ${row.entry.merchant}`}
                      value={row.entry.category}
                      onChange={(e) => {
                        const nextCat = e.target.value as ExpenseCategory;
                        setPreviewRows((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, entry: { ...item.entry, category: nextCat } }
                              : item,
                          ),
                        );
                      }}
                      className="px-2.5 py-1 text-xs bg-white border border-slate-200 rounded-md text-slate-800"
                    >
                      {Object.values(ExpenseCategory).map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                    <span className="text-sm font-bold font-mono tabular-nums text-slate-900 min-w-[72px] text-right">
                      {formatINR(row.entry.amount)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* UPI App Rail Breakdown & Smart VPA Rules */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section
          aria-label="Spend by UPI App"
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="pb-3 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">
              Spend by UPI App &amp; Top Payees
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Automatic grouping across GPay, PhonePe, Paytm, FamPay, Navi UPI &amp; bank VPAs.
            </p>
          </div>

          {upiInsights.appBreakdown.length > 0 ? (
            <div className="space-y-3">
              {upiInsights.appBreakdown.map((item) => (
                <div key={item.upiApp} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900">
                      {item.upiApp}{' '}
                      <span className="font-normal text-slate-500">({item.count} txns)</span>
                    </span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900">
                      {formatINR(item.totalSpend)} · {item.sharePct}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-teal-700 rounded-full"
                      style={{ width: `${Math.max(4, item.sharePct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="py-6 text-xs text-slate-500 text-center">
              No UPI transactions recorded in this period yet.
            </p>
          )}

          {upiInsights.topPayees.length > 0 && (
            <div className="pt-4 border-t border-slate-100 space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-700">Top UPI Payees</h3>
              <ul className="divide-y divide-slate-100">
                {upiInsights.topPayees.slice(0, 5).map((payee) => (
                  <li
                    key={`${payee.label}-${payee.vpa ?? ''}`}
                    className="py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 truncate">{payee.label}</p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {payee.vpa ? `${payee.vpa} · ` : ''}
                        {payee.category} · {payee.count} {payee.count === 1 ? 'pay' : 'pays'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono font-semibold text-slate-900">
                        {formatINR(payee.totalSpend)}
                      </span>
                      {payee.vpa && (
                        <button
                          type="button"
                          onClick={() => {
                            setRulePattern(payee.vpa!);
                            setRuleName(payee.label);
                            setRuleCategory(payee.category);
                          }}
                          title="Create auto-label rule for this VPA"
                          className="p-1 text-slate-400 hover:text-teal-800 rounded"
                        >
                          <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {/* Smart Merchant / VPA Learning Rules */}
        <section
          aria-label="Smart VPA Naming Rules"
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="pb-3 border-b border-slate-100 flex items-center gap-2">
            <Tag className="w-4 h-4 text-teal-700" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Smart VPA &amp; Merchant Auto-Rules
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Turn cryptic UPI IDs like <code className="font-mono">q98123@ybl</code> into clean labels &amp; categories automatically.
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!rulePattern.trim() || !ruleName.trim()) return;
              onAddMerchantRule({
                matchPattern: rulePattern.trim().toLowerCase(),
                displayName: ruleName.trim(),
                category: ruleCategory,
                appId: 'upi_payment',
              });
              setRulePattern('');
              setRuleName('');
            }}
            className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end bg-slate-50 border border-slate-200 rounded-xl p-3.5"
          >
            <div>
              <label htmlFor="rule-pattern" className="block text-[11px] font-medium text-slate-700 mb-1">
                VPA or Text Match
              </label>
              <input
                id="rule-pattern"
                type="text"
                value={rulePattern}
                onChange={(e) => setRulePattern(e.target.value)}
                placeholder="e.g., q98123@ybl"
                className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="rule-display-name" className="block text-[11px] font-medium text-slate-700 mb-1">
                Clean Name
              </label>
              <input
                id="rule-display-name"
                type="text"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder="e.g., Campus Chai"
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
              />
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label="Rule category"
                value={ruleCategory}
                onChange={(e) => setRuleCategory(e.target.value as ExpenseCategory)}
                className="flex-1 px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
              >
                {Object.values(ExpenseCategory).map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap"
              >
                Save
              </button>
            </div>
          </form>

          {merchantRules.length > 0 ? (
            <ul className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
              {merchantRules.map((rule) => (
                <li
                  key={rule.id}
                  className="py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">{rule.displayName}</p>
                    <p className="text-[11px] text-slate-500 truncate">
                      Matches <code className="font-mono">{rule.matchPattern}</code> → {rule.category}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDeleteMerchantRule(rule.id)}
                    aria-label={`Delete rule ${rule.displayName}`}
                    className="p-1.5 text-slate-400 hover:text-red-700 rounded"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-6 text-xs text-slate-500 text-center">
              No VPA rules saved yet. Add one above or check &ldquo;Remember name &amp; category&rdquo; when importing SMS/CSV.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
