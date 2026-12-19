import { useEffect, useState, type FormEvent } from 'react';
import { Users, X } from 'lucide-react';
import {
  type AppId,
  type ConnectedApp,
  ExpenseCategory,
  type GroupOrderSplit,
  type ManualExpenseInput,
  PaymentMode,
  type ValidationErrors,
} from '../types/expense';
import { getTodayDateStr } from '../data/seedData';
import { formatINR, validateManualExpense } from '../utils/analytics';
import { computeGroupOrderSplit, getLocalHHmm } from '../utils/reminders';
import { detectUpiAppFromVpa } from '../utils/upiHelpers';
import { ModalDialog } from './ModalDialog';

interface AddExpenseModalProps {
  isOpen: boolean;
  apps: ConnectedApp[];
  defaultDate?: string;
  initialPreset?: 'default' | 'irctc' | 'upi';
  onClose: () => void;
  onSubmitExpense: (input: ManualExpenseInput) => void;
}

export function AddExpenseModal({
  isOpen,
  apps,
  defaultDate,
  initialPreset = 'default',
  onClose,
  onSubmitExpense,
}: AddExpenseModalProps) {
  const [merchant, setMerchant] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(defaultDate || getTodayDateStr());
  const [time, setTime] = useState(() => getLocalHHmm());
  const [mode, setMode] = useState<PaymentMode>(PaymentMode.ONLINE);
  const [category, setCategory] = useState<ExpenseCategory>(ExpenseCategory.FOOD);
  const [appId, setAppId] = useState<AppId>('manual');
  const [notes, setNotes] = useState('');
  const [upiProvider, setUpiProvider] = useState<string>('');
  const [upiVpa, setUpiVpa] = useState<string>('');
  const [upiUtr, setUtr] = useState<string>('');
  const [errors, setErrors] = useState<ValidationErrors>({});
  const [isGroupSplit, setIsGroupSplit] = useState(false);
  const [totalBillInput, setTotalBillInput] = useState('');
  const [splitCountInput, setSplitCountInput] = useState('2');

  const applyQuickTemplate = (
    tpl: 'irctc' | 'food' | 'upi' | 'cash',
  ) => {
    setErrors({});
    if (tpl === 'irctc') {
      setAppId('irctc');
      setCategory(ExpenseCategory.TRANSPORT);
      setMode(PaymentMode.ONLINE);
      if (!merchant.trim()) setMerchant('IRCTC Train Ticket');
      if (!notes.trim()) setNotes('');
    } else if (tpl === 'food') {
      setAppId('zomato');
      setCategory(ExpenseCategory.FOOD);
      setMode(PaymentMode.ONLINE);
    } else if (tpl === 'upi') {
      setAppId('upi_payment');
      setCategory(ExpenseCategory.OTHER);
      setMode(PaymentMode.ONLINE);
    } else {
      setAppId('manual');
      setCategory(ExpenseCategory.FOOD);
      setMode(PaymentMode.CASH);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setDate(defaultDate || getTodayDateStr());
      setTime(getLocalHHmm());
      setAmount('');
      setNotes('');
      setUpiVpa('');
      setUtr('');
      setIsGroupSplit(false);
      setTotalBillInput('');
      setSplitCountInput('2');
      setErrors({});
      if (initialPreset === 'irctc') {
        setAppId('irctc');
        setCategory(ExpenseCategory.TRANSPORT);
        setMode(PaymentMode.ONLINE);
        setMerchant('IRCTC Train Ticket');
        setUpiProvider('');
      } else if (initialPreset === 'upi') {
        setMerchant('');
        setAppId('upi_payment');
        setMode(PaymentMode.ONLINE);
        setCategory(ExpenseCategory.OTHER);
        setUpiProvider('Google Pay');
      } else {
        setMerchant('');
        setAppId('manual');
        setMode(PaymentMode.ONLINE);
        setCategory(ExpenseCategory.FOOD);
        setUpiProvider('');
      }
    }
  }, [isOpen, defaultDate, initialPreset]);

  const sortedApps = [...apps].sort((a, b) => Number(b.isConnected) - Number(a.isConnected));

  const applySplit = (billVal: number, countVal: number) => {
    if (!Number.isFinite(billVal) || billVal <= 0) return;
    const split = computeGroupOrderSplit(billVal, countVal);
    setAmount(String(split.yourShare));
    setErrors((p) => ({ ...p, amount: undefined }));
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    let groupSplit: GroupOrderSplit | undefined;
    if (isGroupSplit) {
      const share = Math.round(Number(amount));
      const bill = Math.round(Number(totalBillInput) || share);
      const count = Math.max(2, Math.round(Number(splitCountInput) || 2));
      if (bill > 0 && share > 0) {
        groupSplit = {
          totalBillAmount: Math.max(bill, share),
          splitCount: count,
          yourShare: share,
        };
      }
    }

    const cleanVpa = upiVpa.trim().toLowerCase();
    const cleanUtr = upiUtr.trim();
    const resolvedProvider =
      upiProvider || detectUpiAppFromVpa(cleanVpa) || '';

    const trimmedNotes = notes.trim();
    const noteParts: string[] = [];
    if (appId === 'upi_payment' || resolvedProvider || cleanVpa || cleanUtr) {
      if (resolvedProvider) noteParts.push(`Paid via ${resolvedProvider}`);
      if (cleanVpa) noteParts.push(`VPA ${cleanVpa}`);
      if (cleanUtr) noteParts.push(`Ref ${cleanUtr}`);
    }
    if (trimmedNotes) noteParts.push(trimmedNotes);
    const finalNotes = noteParts.length > 0 ? noteParts.join(' · ') : undefined;

    const payload: ManualExpenseInput = {
      merchant,
      amount,
      date,
      time,
      mode,
      category,
      appId,
      notes: finalNotes,
      groupSplit,
      upiMeta:
        appId === 'upi_payment' || resolvedProvider || cleanVpa || cleanUtr
          ? {
              upiApp: resolvedProvider || 'Bank UPI',
              vpa: cleanVpa || undefined,
              utr: cleanUtr || undefined,
              payeeRaw: merchant.trim() || undefined,
            }
          : undefined,
    };

    const nextErrors = validateManualExpense(payload);
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    onSubmitExpense(payload);
    onClose();
  };

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      ariaLabelledBy="add-expense-title"
      maxWidthClass="w-full max-w-lg"
    >
      <div className="w-full bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 id="add-expense-title" className="text-base font-semibold text-slate-900">
              {appId === 'irctc' ? 'Log IRCTC Train Ticket' : 'Add Expense'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Encrypted locally with AES-256-GCM before saving to your vault.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Add Expense dialog"
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-6 space-y-4 max-h-[82vh] overflow-y-auto">
          {/* One-Tap Quick Templates */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-slate-500 mr-1">
              Quick fill:
            </span>
            {(
              [
                { id: 'irctc', label: 'IRCTC Ticket' },
                { id: 'food', label: 'Food App' },
                { id: 'upi', label: 'UPI Payment' },
                { id: 'cash', label: 'Cash Spend' },
              ] as const
            ).map((tpl) => {
              const isSelected =
                (tpl.id === 'irctc' && appId === 'irctc') ||
                (tpl.id === 'food' &&
                  (appId === 'zomato' || appId === 'swiggy' || appId === 'eatsure')) ||
                (tpl.id === 'upi' && appId === 'upi_payment') ||
                (tpl.id === 'cash' &&
                  appId === 'manual' &&
                  mode === PaymentMode.CASH);
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyQuickTemplate(tpl.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors ${
                    isSelected
                      ? 'bg-teal-50 text-teal-900 border-teal-300'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  {tpl.label}
                </button>
              );
            })}
          </div>

          {appId === 'upi_payment' && (
            <div className="space-y-3 p-3.5 rounded-xl bg-teal-50/60 border border-teal-200/80" data-testid="upi-provider-selector">
              <div className="space-y-1.5">
                <span className="block text-[11px] font-medium text-slate-700">
                  UPI App Used (optional)
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(['Google Pay', 'PhonePe', 'Paytm', 'FamPay', 'Navi UPI', 'BHIM UPI', 'Super.money', 'CRED'] as const).map(
                    (provider) => {
                      const active = upiProvider === provider;
                      return (
                        <button
                          key={provider}
                          type="button"
                          onClick={() => setUpiProvider(active ? '' : provider)}
                          aria-pressed={active}
                          className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-teal-700 text-white border-teal-700'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {provider}
                        </button>
                      );
                    },
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="add-upi-vpa" className="block text-[11px] font-medium text-slate-700 mb-1">
                    Payee UPI ID / VPA (optional)
                  </label>
                  <input
                    id="add-upi-vpa"
                    type="text"
                    value={upiVpa}
                    onChange={(e) => setUpiVpa(e.target.value)}
                    placeholder="e.g. chai@okaxis"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                </div>
                <div>
                  <label htmlFor="add-upi-utr" className="block text-[11px] font-medium text-slate-700 mb-1">
                    UTR / Ref No. (optional)
                  </label>
                  <input
                    id="add-upi-utr"
                    type="text"
                    value={upiUtr}
                    onChange={(e) => setUtr(e.target.value)}
                    placeholder="12-digit UPI Ref"
                    inputMode="numeric"
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Merchant */}
          <div>
            <label
              htmlFor="expense-merchant"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              {appId === 'irctc'
                ? 'Train / Route / Booking Label'
                : 'Merchant or Item Description'}
            </label>
            <input
              id="expense-merchant"
              type="text"
              value={merchant}
              onChange={(e) => {
                setMerchant(e.target.value);
                if (errors.merchant) setErrors((p) => ({ ...p, merchant: undefined }));
              }}
              placeholder={
                appId === 'irctc'
                  ? 'e.g., IRCTC 12952 Rajdhani NDLS–MMCT'
                  : 'e.g., Chai Stall, EatSure Biryani, Metro Card'
              }
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
            />
            {errors.merchant && (
              <p className="mt-1 text-xs text-red-700" role="alert">
                {errors.merchant}
              </p>
            )}
          </div>

          {/* Amount & Mode */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="expense-amount"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Amount (INR)
              </label>
              <input
                id="expense-amount"
                type="number"
                min="1"
                step="1"
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  if (errors.amount) setErrors((p) => ({ ...p, amount: undefined }));
                }}
                placeholder="450"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
              />
              {errors.amount && (
                <p className="mt-1 text-xs text-red-700" role="alert">
                  {errors.amount}
                </p>
              )}
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 mb-1">
                Payment Mode
              </span>
              <div
                role="group"
                aria-label="Payment Mode"
                className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg"
              >
                <button
                  type="button"
                  onClick={() => setMode(PaymentMode.ONLINE)}
                  aria-pressed={mode === PaymentMode.ONLINE}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                    mode === PaymentMode.ONLINE
                      ? 'bg-white text-teal-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Online (UPI)
                </button>
                <button
                  type="button"
                  onClick={() => setMode(PaymentMode.CASH)}
                  aria-pressed={mode === PaymentMode.CASH}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                    mode === PaymentMode.CASH
                      ? 'bg-white text-amber-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Cash
                </button>
              </div>
            </div>
          </div>

          {/* App / Source & Category */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="expense-app"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                App or Source
              </label>
              <select
                id="expense-app"
                value={appId}
                onChange={(e) => setAppId(e.target.value as AppId)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
              >
                <option value="manual">Manual / Direct Shop</option>
                {sortedApps.map((app) => (
                  <option key={app.id} value={app.id}>
                    {app.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="expense-category"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Category
              </label>
              <select
                id="expense-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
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

          {/* Date & Time */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="expense-date"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Date
              </label>
              <input
                id="expense-date"
                type="date"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  if (errors.date) setErrors((p) => ({ ...p, date: undefined }));
                }}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
              />
              {errors.date && (
                <p className="mt-1 text-xs text-red-700" role="alert">
                  {errors.date}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="expense-time"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Time
              </label>
              <input
                id="expense-time"
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
              />
            </div>
          </div>

          {/* Notes */}
          <div>
            <label
              htmlFor="expense-notes"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Notes (Optional)
            </label>
            <input
              id="expense-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Split with hostel roommate"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
            />
          </div>

          {/* Optional Group Order Split */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={isGroupSplit}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setIsGroupSplit(checked);
                  if (checked) {
                    const initialBill = Number(totalBillInput) || Number(amount) || 0;
                    if (initialBill > 0) {
                      setTotalBillInput(String(initialBill));
                      applySplit(initialBill, Number(splitCountInput) || 2);
                    }
                  } else if (Number(totalBillInput) > 0) {
                    setAmount(totalBillInput);
                  }
                }}
                className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
              />
              <span>
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  <Users className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
                  <span>Group Order (Split Among Friends)</span>
                </span>
                <span className="block text-[11px] text-slate-500 mt-0.5">
                  Automatically calculates your personal share from the total bill.
                </span>
              </span>
            </label>

            {isGroupSplit && (
              <div className="pt-2 border-t border-slate-200 space-y-2">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="add-total-bill"
                      className="block text-[11px] font-medium text-slate-700 mb-1"
                    >
                      Total Group Bill (INR)
                    </label>
                    <input
                      id="add-total-bill"
                      type="number"
                      min="1"
                      step="1"
                      value={totalBillInput}
                      onChange={(e) => {
                        setTotalBillInput(e.target.value);
                        applySplit(Number(e.target.value), Number(splitCountInput) || 2);
                      }}
                      placeholder="1200"
                      className="w-full px-3 py-1.5 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="add-split-count"
                      className="block text-[11px] font-medium text-slate-700 mb-1"
                    >
                      People in Group
                    </label>
                    <input
                      id="add-split-count"
                      type="number"
                      min="2"
                      max="25"
                      step="1"
                      value={splitCountInput}
                      onChange={(e) => {
                        setSplitCountInput(e.target.value);
                        applySplit(Number(totalBillInput) || Number(amount), Number(e.target.value));
                      }}
                      className="w-full px-3 py-1.5 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700/20 focus:border-teal-700"
                    />
                  </div>
                </div>
                {Number(totalBillInput) > 0 && Number(amount) > 0 && (
                  <p className="text-[11px] font-medium text-teal-800">
                    Recording your share as {formatINR(Number(amount))} out of{' '}
                    {formatINR(Number(totalBillInput))} total bill.
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
            >
              Save Encrypted Expense
            </button>
          </div>
        </form>
      </div>
    </ModalDialog>
  );
}
