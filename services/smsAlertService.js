const db = require('../db');
const { sendAlertSms } = require('./strowallet');

// In-memory mutex lock map for idempotency
const activeSmsLocks = new Map();

async function withSmsLock(key, fn) {
  const lockKey = (key || '').trim();
  if (!lockKey) return fn();

  while (activeSmsLocks.has(lockKey)) {
    try {
      await activeSmsLocks.get(lockKey);
    } catch (_) {}
  }

  let resolveLock;
  const lockPromise = new Promise(resolve => { resolveLock = resolve; });
  activeSmsLocks.set(lockKey, lockPromise);

  try {
    return await fn();
  } finally {
    activeSmsLocks.delete(lockKey);
    resolveLock();
  }
}

/**
 * Format numeric amount dynamically and cleanly without trailing zeroes.
 * E.g., 5000 -> "5000", 250 -> "250", 250.5 -> "250.5", 250.75 -> "250.75"
 */
function formatSmsAmount(amount) {
  if (amount === undefined || amount === null) return '0';
  const clean = typeof amount === 'string' ? amount.replace(/[^0-9.-]/g, '') : amount;
  const num = typeof clean === 'number' ? clean : parseFloat(clean);
  if (isNaN(num)) return '0';
  if (Number.isInteger(num)) {
    return num.toString();
  }
  return parseFloat(num.toFixed(2)).toString();
}

/**
 * Programmatically format and validate an SMS transaction description.
 * CRITICAL REQUIREMENT: Must not exceed 19 characters (including spaces & punctuation).
 * Replaces generic descriptions ("Credit" / "Debit") with descriptions identifying the actual activity.
 *
 * Examples of outputs:
 * - Airtime: "Airtime MTN" (11), "Airtime Airtel" (14), "Airtime GLO" (11), "Airtime 9mobile" (15)
 * - Data: "MTN Data 2GB" (12), "Airtel Data 1.5GB" (17), "9mobile Data 1GB" (16)
 * - Ticket purchase: "Ticket Summer Party" (19), "Ticket AfroTech" (15)
 * - Ticket sale: "Sale: Summer Party" (18), "Ticket Sale" (11)
 * - Wallet funding: "Wallet Funding" (14)
 * - Bank transfer: "Bank Transfer" (13)
 * - Withdrawal: "Wallet Withdrawal" (17)
 * - Creator withdrawal: "Creator Withdrawal" (18)
 * - Crypto deposit: "USDT Deposit" (12), "Crypto Deposit" (14)
 *
 * @param {object} params
 * @param {string} [params.transactionType] - airtime, data, withdrawal, creator_withdrawal, ticket_purchase, creator_credit, deposit, admin_adjustment
 * @param {'credit'|'debit'} [params.alertType] - 'credit' or 'debit'
 * @param {string} [params.desc] - Caller provided description
 * @param {object} [params.details] - Transaction-specific metadata: { network, size, planName, eventTitle, bankName, token, channel, ... }
 * @returns {string} Clean description strictly <= 19 characters.
 */
function generateSmsTransactionDescription({ transactionType, alertType, desc, details = {} } = {}) {
  const MAX_DESC_LENGTH = 19;
  const isCredit = String(alertType || '').toLowerCase().trim() === 'credit';
  const type = String(transactionType || '').toLowerCase().trim();

  // Helper to format network names cleanly (e.g. 'MTN', 'GLO', 'Airtel', '9mobile')
  function formatNetwork(net) {
    if (!net) return '';
    const n = String(net).trim();
    if (n.toUpperCase() === 'MTN') return 'MTN';
    if (n.toUpperCase() === 'GLO') return 'GLO';
    if (n.toUpperCase() === 'AIRTEL') return 'Airtel';
    if (n.toUpperCase() === '9MOBILE') return '9mobile';
    return n.charAt(0).toUpperCase() + n.slice(1).toLowerCase();
  }

  // Helper to simplify data size (e.g. '2.0 GB' -> '2GB', '500.0 MB' -> '500MB', '1.5 GB' -> '1.5GB')
  function formatDataSize(rawSize) {
    if (!rawSize) return '';
    const s = String(rawSize).trim();
    const match = s.match(/(\d+(?:\.\d+)?)\s*(GB|MB|TB)/i);
    if (match) {
      const num = parseFloat(match[1]);
      const unit = match[2].toUpperCase();
      const cleanNum = Number.isInteger(num) ? num.toString() : num.toString();
      return `${cleanNum}${unit}`;
    }
    return s.replace(/(GIFTING|SME|CORPORATE|DATA|MONTHLY|WEEKLY|DAILY)/gi, '').trim();
  }

  // Helper to intelligently shorten title while preserving word boundaries
  function shortenTitle(rawTitle, maxLen) {
    if (!rawTitle) return '';
    const t = String(rawTitle).trim().replace(/\s+/g, ' ');
    if (t.length <= maxLen) return t;
    const lastSpace = t.lastIndexOf(' ', maxLen);
    if (lastSpace > 3) {
      return t.substring(0, lastSpace).trim();
    }
    return t.substring(0, maxLen).trim();
  }

  let result = '';

  // 1. Airtime Purchase
  if (type === 'airtime') {
    const net = formatNetwork(details.network);
    result = net ? `Airtime ${net}` : 'Airtime Purchase';
  }
  // 2. Data Purchase
  else if (type === 'data') {
    const net = formatNetwork(details.network);
    const size = formatDataSize(details.size || details.planName);
    if (net && size) {
      result = `${net} Data ${size}`;
      if (result.length > MAX_DESC_LENGTH) {
        result = `${net} ${size}`;
      }
      if (result.length > MAX_DESC_LENGTH) {
        result = `${net} Data`;
      }
    } else if (net) {
      result = `${net} Data`;
    } else if (size) {
      result = `Data ${size}`;
    } else {
      result = 'Data Purchase';
    }
  }
  // 3. Event Ticket Purchase (Buyer)
  else if (type === 'ticket_purchase') {
    const title = (details.eventTitle || '').trim();
    if (title) {
      const avail = MAX_DESC_LENGTH - 7; // "Ticket " is 7 chars
      const shortTitle = shortenTitle(title, avail);
      result = `Ticket ${shortTitle}`;
    } else {
      result = 'Ticket Purchase';
    }
  }
  // 4. Event Creator Ticket Sale (Credit to Organizer)
  else if (type === 'creator_credit') {
    const title = (details.eventTitle || '').trim();
    if (title) {
      const avail = MAX_DESC_LENGTH - 6; // "Sale: " is 6 chars
      const shortTitle = shortenTitle(title, avail);
      result = `Sale: ${shortTitle}`;
    } else {
      result = 'Ticket Sale';
    }
  }
  // 5. Creator Wallet Withdrawal
  else if (type === 'creator_withdrawal') {
    result = 'Creator Withdrawal';
  }
  // 6. Main Wallet Withdrawal
  else if (type === 'withdrawal') {
    result = 'Wallet Withdrawal';
  }
  // 7. Wallet Funding / Deposits
  else if (type === 'deposit') {
    if (details.token) {
      const tok = String(details.token).toUpperCase().trim();
      result = `${tok} Deposit`;
      if (result.length > MAX_DESC_LENGTH) {
        result = 'Crypto Deposit';
      }
    } else if (details.channel === 'virtual_account' || details.bank) {
      result = 'Bank Transfer';
    } else {
      result = 'Wallet Funding';
    }
  }
  // 8. Admin Manual Adjustment
  else if (type === 'admin_adjustment') {
    result = isCredit ? 'Wallet Credit' : 'Wallet Debit';
  }
  // 9. Caller provided clean description (if not the legacy generic "Credited ₦..." or "Debited ₦...")
  else if (desc && typeof desc === 'string') {
    const cleanDesc = desc.trim();
    if (!cleanDesc.startsWith('Credited ₦') && !cleanDesc.startsWith('Debited ₦')) {
      result = cleanDesc;
    }
  }

  // 10. Fallback if result is still empty
  if (!result) {
    if (desc && typeof desc === 'string' && !desc.startsWith('Credited ₦') && !desc.startsWith('Debited ₦')) {
      result = desc.trim();
    } else {
      result = isCredit ? 'Wallet Funding' : 'Wallet Debit';
    }
  }

  // Normalize spaces
  result = result.replace(/\s+/g, ' ').trim();

  // Programmatically enforce the strict 19-character limit (including spaces and punctuation)
  if (result.length > MAX_DESC_LENGTH) {
    result = result.substring(0, MAX_DESC_LENGTH).trim();
  }

  return result;
}

/**
 * Backward compatibility wrapper for getProviderSmsDescription.
 * Guarantees output is strictly <= 19 characters.
 */
function getProviderSmsDescription(alertType, amount, transactionType, details) {
  return generateSmsTransactionDescription({
    transactionType,
    alertType,
    details
  });
}

/**
 * Trigger transactional SMS alert for an eligible successful transaction.
 *
 * @param {object} params
 * @param {string} params.userId - User ID
 * @param {'credit'|'debit'} params.alertType - 'credit' or 'debit'
 * @param {number} params.amount - Transaction amount
 * @param {number} params.userBalance - Applicable balance after transaction
 * @param {'main'|'organizer'} [params.balanceType='main'] - 'main' for Main Wallet, 'organizer' for Event Creator Wallet
 * @param {string} [params.desc] - Narration / description (replaces generic Credit/Debit, max 19 chars)
 * @param {string} params.reference - Unique transaction reference (for idempotency)
 * @param {string} params.transactionType - Type of transaction (deposit, airtime, data, ticket_purchase, creator_credit, creator_withdrawal, withdrawal)
 * @param {object} [params.details] - Transaction metadata (e.g. { network, size, eventTitle, bankName, token, channel })
 */
async function sendTransactionalAlert({
  userId,
  alertType,
  amount,
  userBalance,
  balanceType = 'main',
  desc,
  reference,
  transactionType,
  details = {}
}) {
  if (!userId || !alertType || amount === undefined || userBalance === undefined || !reference) {
    console.warn('[SMS Alert Service] Missing required parameters. Skipping alert.');
    return { skipped: true, reason: 'missing_parameters' };
  }

  const lockKey = `sms_${reference}_${alertType}`;

  return withSmsLock(lockKey, async () => {
    // 1. Idempotency Check: Verify if an SMS has already been recorded for this reference and alertType
    const existingAlerts = await db.getAllSmsAlerts();
    const alreadyProcessed = existingAlerts.some(a => 
      a && a.reference === reference && a.alertType === alertType && (a.status === 'sent' || a.status === 'timeout' || a.status === 'uncertain')
    );
    if (alreadyProcessed) {
      console.log(`[SMS Alert Service] Alert already processed for reference: ${reference} (${alertType}). Skipping duplicate.`);
      return { skipped: true, reason: 'already_processed' };
    }

    // 2. Fetch User & Check SMS Preferences
    const user = await db.getUserById(userId);
    if (!user) {
      console.warn(`[SMS Alert Service] User not found: ${userId}. Skipping alert.`);
      return { skipped: true, reason: 'user_not_found' };
    }

    // Check if user has SMS alerts turned ON (default is false until explicitly turned ON)
    if (user.smsAlertsEnabled !== true) {
      console.log(`[SMS Alert Service] SMS alerts disabled by user ${userId}. Skipping.`);
      return { skipped: true, reason: 'alerts_disabled' };
    }

    // Ensure user has a valid phone number
    const phone = user.phone;
    if (!phone || String(phone).trim().length < 10) {
      console.warn(`[SMS Alert Service] User ${userId} has no valid phone number. Skipping alert.`);
      return { skipped: true, reason: 'invalid_phone' };
    }

    // 3. Check existing wallet balance (₦10 required per alert)
    const SMS_CHARGE = 10.00;
    const PROVIDER_COST = 6.00;
    const GROSS_PROFIT = 4.00;

    const currentWalletBalance = parseFloat(user.walletBalance || 0);

    // If the user has insufficient available wallet funds to pay for the SMS,
    // do not allow the SMS charge to make their wallet balance negative.
    // Skip the paid SMS alert until the user has sufficient funds.
    if (currentWalletBalance < SMS_CHARGE) {
      console.log(`[SMS Alert Service] Insufficient wallet funds (₦${currentWalletBalance.toFixed(2)} < ₦${SMS_CHARGE.toFixed(2)}) for user ${userId}. Skipping paid SMS alert.`);
      return { skipped: true, reason: 'insufficient_wallet_balance' };
    }

    // 4. Format description strictly <= 19 characters identifying actual activity (per critical requirement)
    const providerDesc = generateSmsTransactionDescription({
      transactionType,
      alertType,
      desc,
      details
    });
    const alertId = `SMS-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;

    // 5. Call Strowallet SMS API
    try {
      const smsResult = await sendAlertSms({
        phone: phone,
        alertType: alertType,
        amount: amount,
        userBalance: userBalance,
        desc: providerDesc
      });

      if (smsResult.success) {
        // Confirmed delivery by provider!
        // Deduct ₦10 directly from customer's existing STRICTWALLET wallet balance
        user.walletBalance = Math.round((currentWalletBalance - SMS_CHARGE) * 100) / 100;
        await db.saveUser(user);

        // Record SMS Alert audit log
        const alertRecord = {
          id: alertId,
          userId: user.id,
          userFullName: user.fullName || 'STRICTWALLET User',
          userPhone: phone,
          reference: reference,
          transactionType: transactionType,
          alertType: alertType,
          amount: parseFloat(amount),
          userBalance: parseFloat(userBalance),
          balanceType: balanceType,
          desc: providerDesc,
          customerCharge: SMS_CHARGE,
          providerCost: PROVIDER_COST,
          profit: GROSS_PROFIT,
          status: 'sent',
          providerResponse: smsResult.raw || null,
          createdAt: new Date().toISOString()
        };
        await db.createSmsAlertRecord(alertRecord);

        // Record in existing transactions ledger
        await db.createTransaction({
          id: `TXN-SMS-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
          userId: user.id,
          userFullName: user.fullName,
          userEmail: user.email,
          type: 'sms_charge',
          amount: SMS_CHARGE,
          costPrice: PROVIDER_COST,
          profit: GROSS_PROFIT,
          status: 'Successful',
          providerReference: alertId,
          relatedReference: reference,
          description: `Transaction SMS Alert (${providerDesc})`,
          balanceBefore: currentWalletBalance,
          balanceAfter: user.walletBalance,
          createdAt: new Date().toISOString()
        });

        console.info(`[SMS Alert Service] Successfully sent SMS and charged ₦10 (Profit: ₦4) from wallet for user ${user.id}, ref: ${reference}`);
        return { success: true, alertId, customerCharge: SMS_CHARGE, profit: GROSS_PROFIT };
      } else if (smsResult.timeout || smsResult.outcome === 'uncertain') {
        // Timed out: outcome cannot be confirmed
        // Do not blindly retry. Do not charge customer. Do not record profit.
        console.warn(`[SMS Alert Service] Provider timed out for user ${user.id}, ref: ${reference}. Outcome uncertain; no charge applied.`);
        await db.createSmsAlertRecord({
          id: alertId,
          userId: user.id,
          userFullName: user.fullName || 'STRICTWALLET User',
          userPhone: phone,
          reference: reference,
          transactionType: transactionType,
          alertType: alertType,
          amount: parseFloat(amount),
          userBalance: parseFloat(userBalance),
          balanceType: balanceType,
          desc: providerDesc,
          customerCharge: 0,
          providerCost: 0,
          profit: 0,
          status: 'timeout',
          outcome: 'uncertain',
          failureReason: smsResult.message || 'SMS request timed out. Outcome unconfirmed.',
          providerResponse: smsResult.raw || null,
          createdAt: new Date().toISOString()
        });
        return { success: false, timeout: true, outcome: 'uncertain', reason: smsResult.message };
      } else {
        // Provider rejected or failed
        // Do not charge customer. Do not record profit.
        console.warn(`[SMS Alert Service] SMS rejected by provider for user ${user.id}: ${smsResult.message}`);
        if (typeof smsResult.message === 'string' && (smsResult.message.toLowerCase().includes('sender id') || smsResult.message.toLowerCase().includes('not active'))) {
          console.warn(`[SMS Alert Service] SMS delivery failed: Sender ID is awaiting manual verification/activation by Strowallet support.`);
        }
        await db.createSmsAlertRecord({
          id: alertId,
          userId: user.id,
          userFullName: user.fullName || 'STRICTWALLET User',
          userPhone: phone,
          reference: reference,
          transactionType: transactionType,
          alertType: alertType,
          amount: parseFloat(amount),
          userBalance: parseFloat(userBalance),
          balanceType: balanceType,
          desc: providerDesc,
          customerCharge: 0,
          providerCost: 0,
          profit: 0,
          status: 'failed',
          failureReason: smsResult.message || 'Provider rejected SMS',
          providerResponse: smsResult.raw || null,
          createdAt: new Date().toISOString()
        });
        return { success: false, reason: smsResult.message };
      }
    } catch (err) {
      console.error('[SMS Alert Service] Unexpected error processing SMS:', err);
      return { success: false, error: err.message };
    }
  });
}

module.exports = {
  sendTransactionalAlert,
  formatSmsAmount,
  getProviderSmsDescription,
  generateSmsTransactionDescription
};
