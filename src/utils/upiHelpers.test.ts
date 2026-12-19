import test from 'node:test';
import assert from 'node:assert/strict';
import { ExpenseCategory, type ExpenseEntry, PaymentMode } from '../types/expense';
import {
  extractAmountINR,
  parseOnlinePaymentReceipt,
  parsePaymentAppReceiptBatch,
  parseStatementCsvDetailed,
} from './gmailParser';
import {
  applyMerchantRules,
  buildUpiDeepLink,
  computeUpiInsights,
  detectUpiAppFromVpa,
  extractVpaFromText,
  isDuplicateExpense,
  parseFlexibleIndianDate,
  parseUpiDeepLink,
} from './upiHelpers';

test('detectUpiAppFromVpa and extractVpaFromText distinguish UPI VPAs from normal email addresses', () => {
  assert.equal(detectUpiAppFromVpa('chai@okaxis'), 'Google Pay');
  assert.equal(detectUpiAppFromVpa('shop@ybl'), 'PhonePe');
  assert.equal(detectUpiAppFromVpa('store@paytm'), 'Paytm');
  assert.equal(detectUpiAppFromVpa('teen@fam'), 'FamPay');
  assert.equal(detectUpiAppFromVpa('cafe@naviaxis'), 'Navi UPI');
  assert.equal(detectUpiAppFromVpa('snack@superyes'), 'Super.money');

  assert.equal(
    extractVpaFromText('Mail from orders@zomato.com paid to raju.tea@okicici via UPI'),
    'raju.tea@okicici',
  );
  assert.equal(extractVpaFromText('Contact support@amazon.in for help'), null);
});

test('extractAmountINR ignores Available Balance tails on Indian bank debit SMS', () => {
  const hdfcSms =
    'Rs 180.00 debited from A/c **4321 on 19-12-26 to VPA chaiwala@okaxis (UPI Ref No 435112233445). Avl Bal Rs 24,500.00';
  assert.equal(extractAmountINR(hdfcSms), 180);

  const sbiSms =
    'Dear UPI user A/C X9012 debited by 240.0 on date 19Dec26 trf to SHARMA XEROX Refno 435199887766. Clear Bal INR 15,200.00';
  assert.equal(extractAmountINR(sbiSms), 240);
});

test('parseOnlinePaymentReceipt parses Indian bank debit SMS with VPA, UTR, date, and ignores balance', () => {
  const iciciSms = parseOnlinePaymentReceipt({
    id: 'icici-1',
    headers: {},
    bodyText:
      'Acct XX1234 debited with INR 250.00 on 19-12-2026; metro.auto@ybl credited. UPI:435112233999. Avl Bal INR 9,800.00',
  });
  assert.ok(iciciSms);
  assert.equal(iciciSms.amount, 250);
  assert.equal(iciciSms.date, '2026-12-19');
  assert.equal(iciciSms.mode, PaymentMode.ONLINE);
  assert.equal(iciciSms.upiMeta?.upiApp, 'PhonePe');
  assert.equal(iciciSms.upiMeta?.vpa, 'metro.auto@ybl');
  assert.equal(iciciSms.upiMeta?.utr, '435112233999');

  // Incoming credit without debit must still be rejected
  const incomingCredit = parseOnlinePaymentReceipt({
    id: 'credit-1',
    headers: {},
    bodyText: 'Acct XX1234 credited with INR 1500.00 from friend@okaxis. UPI:998877665544',
  });
  assert.equal(incomingCredit, null);
});

test('parsePaymentAppReceiptBatch preserves multi-line bank SMS while splitting multi-line batches', () => {
  const singleMultilineSms = [
    'HDFC Bank: Rs. 320.00 debited from A/c **1234',
    'on 19-12-2026 to VPA canteen@okaxis',
    'UPI Ref No 435188776655. Avl Bal Rs 10,000.00',
  ].join('\n');

  const multiRes = parsePaymentAppReceiptBatch(singleMultilineSms, '2026-12-19');
  assert.equal(multiRes.totalScanned, 1);
  assert.equal(multiRes.receipts.length, 1);
  assert.equal(multiRes.receipts[0].amount, 320);
  assert.equal(multiRes.receipts[0].upiMeta?.utr, '435188776655');
});

test('parseStatementCsvDetailed skips credits, parses Indian DD/MM/YYYY dates, and extracts UPI metadata', () => {
  const bankCsv = [
    'Date,Narration,Withdrawal Amt.,Deposit Amt.,Ref No',
    '19/12/2026,"UPI/DR/435112233445/SHARMA TEA/HDFC/sharma@okaxis",120,,435112233445',
    '18-12-2026,"UPI/CR/435112233446/FRIEND REFUND",,500,435112233446',
    '17 Dec 2026,"UPI/DR/435112233447/METRO RECHARGE/ICICI/metro@ybl",300,,435112233447',
  ].join('\n');

  const res = parseStatementCsvDetailed(bankCsv);
  assert.equal(res.entries.length, 2);
  assert.equal(res.skippedCredits, 1);
  assert.equal(res.entries[0].date, '2026-12-19');
  assert.equal(res.entries[0].amount, 120);
  assert.equal(res.entries[0].upiMeta?.upiApp, 'Google Pay');
  assert.equal(res.entries[0].upiMeta?.vpa, 'sharma@okaxis');
  assert.equal(res.entries[0].upiMeta?.utr, '435112233445');
  assert.equal(res.entries[1].date, '2026-12-17');
  assert.equal(res.entries[1].upiMeta?.upiApp, 'PhonePe');
});

test('parseFlexibleIndianDate converts DD/MM/YYYY and DD MMM YYYY without timezone off-by-one', () => {
  assert.equal(parseFlexibleIndianDate('19/12/2026'), '2026-12-19');
  assert.equal(parseFlexibleIndianDate('01-01-26'), '2026-01-01');
  assert.equal(parseFlexibleIndianDate('19 Dec 2026'), '2026-12-19');
  assert.equal(parseFlexibleIndianDate('2026-12-19'), '2026-12-19');
});

test('parseUpiDeepLink and buildUpiDeepLink round-trip QR payment parameters', () => {
  const uri = buildUpiDeepLink({
    vpa: 'chai@okaxis',
    payeeName: 'Campus Chai',
    amount: 40,
    note: 'Evening tea',
  });
  const parsed = parseUpiDeepLink(uri);
  assert.ok(parsed);
  assert.equal(parsed.vpa, 'chai@okaxis');
  assert.equal(parsed.payeeName, 'Campus Chai');
  assert.equal(parsed.amount, 40);
  assert.equal(parsed.note, 'Evening tea');
});

test('applyMerchantRules, isDuplicateExpense, and computeUpiInsights automate UPI cleanup and analytics', () => {
  const rawEntry: ExpenseEntry = {
    id: 'pay-1',
    merchant: 'q98123@ybl (PhonePe)',
    amount: 85,
    date: '2026-12-19',
    time: '18:00',
    mode: PaymentMode.ONLINE,
    category: ExpenseCategory.OTHER,
    appId: 'upi_payment',
    source: 'app_sync',
    upiMeta: {
      upiApp: 'PhonePe',
      vpa: 'q98123@ybl',
      utr: '435199001122',
      payeeRaw: 'q98123@ybl',
    },
  };

  const ruled = applyMerchantRules(rawEntry, [
    {
      id: 'rule-1',
      matchPattern: 'q98123@ybl',
      displayName: 'Hostel Canteen',
      category: ExpenseCategory.FOOD,
      appId: 'upi_payment',
    },
  ]);
  assert.equal(ruled.merchant, 'Hostel Canteen (PhonePe)');
  assert.equal(ruled.category, ExpenseCategory.FOOD);

  // Same UTR should be flagged as duplicate even with a different generated ID
  assert.equal(
    isDuplicateExpense({ ...ruled, id: 'csv-999' }, [ruled]),
    true,
  );
  assert.equal(
    isDuplicateExpense(
      {
        ...ruled,
        id: 'csv-1000',
        amount: 95,
        upiMeta: { ...ruled.upiMeta, utr: '999999888888' },
      },
      [ruled],
    ),
    false,
  );

  const insights = computeUpiInsights([ruled], '2026-12');
  assert.equal(insights.totalUpiSpend, 85);
  assert.equal(insights.upiCount, 1);
  assert.equal(insights.appBreakdown[0].upiApp, 'PhonePe');
  assert.equal(insights.topPayees[0].vpa, 'q98123@ybl');
});
