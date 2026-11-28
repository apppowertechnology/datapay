const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { sendOtpSms } = require('./strowallet');

const JWT_SECRET = process.env.JWT_SECRET || 'strictwallet_otp_hmac_secret_2026_secure';
const OTP_EXPIRY_MS = 5 * 60 * 1000; // Strictly 5 minutes (Requirement 1 & 7)
const RESEND_COOLDOWN_MS = 55 * 1000; // 55 seconds cooldown between resends
const MAX_VERIFICATION_ATTEMPTS = 5; // Max 5 verification attempts before invalidating (Requirement 7)

// In-memory rate limiting map keyed by phone & IP to protect against spam / abuse
// Stores { count: number, firstRequestTime: number, lastRequestTime: number }
const rateLimitMap = new Map();

/**
 * Clean expired rate limit records periodically
 */
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of rateLimitMap.entries()) {
    if (now - val.lastRequestTime > 15 * 60 * 1000) {
      rateLimitMap.delete(key);
    }
  }
}, 10 * 60 * 1000);

/**
 * Check rate limit for an identifier (phone or IP)
 * Max 4 OTP requests per 10-minute window, with a 55-second cooldown between consecutive requests.
 */
function checkRateLimit(key) {
  const cleanKey = String(key || '').trim().toLowerCase();
  if (!cleanKey) return { allowed: true };

  const now = Date.now();
  const entry = rateLimitMap.get(cleanKey);

  if (!entry) {
    rateLimitMap.set(cleanKey, { count: 1, firstRequestTime: now, lastRequestTime: now });
    return { allowed: true };
  }

  // Check 55-second cooldown
  if (now - entry.lastRequestTime < RESEND_COOLDOWN_MS) {
    const remainingSecs = Math.ceil((RESEND_COOLDOWN_MS - (now - entry.lastRequestTime)) / 1000);
    return {
      allowed: false,
      reason: 'cooldown',
      retryAfterSeconds: remainingSecs,
      message: `Please wait ${remainingSecs} seconds before requesting a new verification code.`
    };
  }

  // Check 10-minute sliding window
  if (now - entry.firstRequestTime < 10 * 60 * 1000) {
    if (entry.count >= 4) {
      const waitMins = Math.ceil((10 * 60 * 1000 - (now - entry.firstRequestTime)) / 60000);
      return {
        allowed: false,
        reason: 'rate_limit_exceeded',
        retryAfterSeconds: waitMins * 60,
        message: `Too many verification requests. Please wait ${waitMins} minute(s) before trying again.`
      };
    }
    entry.count += 1;
    entry.lastRequestTime = now;
  } else {
    // Reset window
    entry.count = 1;
    entry.firstRequestTime = now;
    entry.lastRequestTime = now;
  }

  return { allowed: true };
}

/**
 * 1. Generate a cryptographically secure 5-digit numeric OTP (Requirement 1)
 * Must contain exactly 5 numeric characters. Nothing more and nothing less.
 */
function generate5DigitOtp() {
  const num = crypto.randomInt(10000, 100000);
  return num.toString();
}

/**
 * Hash an OTP using HMAC-SHA256 before storing (Requirement 7)
 * Never stores or logs plaintext OTP values.
 */
function hashOtp(otp) {
  const clean = String(otp || '').trim();
  return crypto.createHmac('sha256', JWT_SECRET).update(clean).digest('hex');
}

/**
 * Timing-safe comparison of OTP hashes to prevent timing side-channel attacks
 */
function verifyOtpHash(providedOtp, storedHash) {
  if (!providedOtp || !storedHash) return false;
  const providedHash = hashOtp(providedOtp);
  try {
    const bufA = Buffer.from(providedHash, 'hex');
    const bufB = Buffer.from(storedHash, 'hex');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch (_) {
    return false;
  }
}

/**
 * Normalize phone number to standard Strowallet delivery format
 */
function normalizeForDelivery(phone) {
  if (!phone) return '';
  let cleaned = String(phone).replace(/[^\d]/g, '');
  if (cleaned.startsWith('234') && cleaned.length === 13) {
    return cleaned;
  }
  if (cleaned.startsWith('0') && cleaned.length === 11) {
    return '234' + cleaned.slice(1);
  }
  return cleaned;
}

/**
 * Mask phone number for safe user interface presentation (e.g. 080****1234)
 */
function maskPhoneNumber(phone) {
  const p = String(phone || '').trim();
  if (p.length < 8) return p;
  return `${p.slice(0, 3)}****${p.slice(-4)}`;
}

/**
 * 2. Send Registration OTP (Requirement 3 & 4)
 * - Generates 5-digit OTP.
 * - Dispatches via Strowallet Otp-sms endpoint.
 * - Does NOT charge user during signup.
 * - Flags ₦20 customer charge to be deducted on user's FIRST successful deposit >= ₦20.
 *
 * @param {object} params
 * @param {string} params.phone - User's phone number
 * @param {string} [params.ip] - Client IP address for rate limiting
 * @returns {Promise<{ success: boolean, message: string, phone: string, maskedPhone: string }>}
 */
async function sendRegistrationOtp({ phone, ip = '' }) {
  const cleanPhone = normalizeForDelivery(phone);
  if (!cleanPhone || cleanPhone.length < 10) {
    return { success: false, message: 'Please provide a valid phone number for SMS verification.' };
  }

  // Rate limit checks
  const phoneLimit = checkRateLimit(`phone_${cleanPhone}`);
  if (!phoneLimit.allowed) return phoneLimit;

  if (ip) {
    const ipLimit = checkRateLimit(`ip_${ip}`);
    if (!ipLimit.allowed) return ipLimit;
  }

  // Generate 5-digit OTP
  const otp = generate5DigitOtp();
  const hashedOtp = hashOtp(otp);
  const now = Date.now();
  const expiresAt = now + OTP_EXPIRY_MS;

  // Dispatch via Strowallet OTP API
  const smsResult = await sendOtpSms({
    phone: cleanPhone,
    otp: otp
  });

  if (!smsResult.success) {
    return {
      success: false,
      message: smsResult.message || 'Unable to deliver SMS verification code. Please verify your phone number and try again.'
    };
  }

  // Save OTP verification record (hashed, expires in 5 minutes)
  await db.saveOtpRecord({
    phone: cleanPhone,
    purpose: 'registration',
    otpHash: hashedOtp,
    expiresAt,
    attempts: 0,
    used: false,
    createdAt: new Date().toISOString()
  });

  // Record into authoritative OTP financial ledger (Requirement 4 & 5)
  // Registration OTP charges are marked recoveryStatus: 'outstanding', deducted: false (recovered on subsequent wallet deposit)
  const otpTxId = `OTP-REG-${Date.now()}-${uuidv4().slice(0, 6)}`;
  await db.saveOtpTransaction({
    id: otpTxId,
    type: 'registration',
    phone: cleanPhone,
    customerCharge: 20.00,
    providerCost: 9.00,
    profit: 11.00,
    status: 'delivered',
    deducted: false,
    recoveryStatus: 'outstanding',
    recoveredAmount: 0.00,
    unrecoveredAmount: 20.00,
    recoveredAt: null,
    strowalletStatus: smsResult.status,
    createdAt: new Date().toISOString()
  });

  return {
    success: true,
    message: 'A 5-digit verification code has been sent to your phone number.',
    phone: cleanPhone,
    maskedPhone: maskPhoneNumber(phone)
  };
}

/**
 * 3. Verify Registration OTP (Requirement 3)
 * Validates the 5-digit code against the stored hash.
 * Enforces single-use, 5-minute expiry, and max 5 attempts.
 */
async function verifyRegistrationOtp({ phone, otp }) {
  const cleanPhone = normalizeForDelivery(phone);
  const cleanOtp = String(otp || '').trim();

  if (!cleanOtp || !/^\d{5}$/.test(cleanOtp)) {
    return { success: false, message: 'Please enter the exact 5-digit verification code sent to your phone.' };
  }

  const record = await db.getOtpRecord(cleanPhone, 'registration');
  if (!record) {
    return { success: false, message: 'No active verification code found for this phone number. Please request a new code.' };
  }

  if (record.used === true) {
    return { success: false, message: 'This verification code has already been used. Please request a new code.' };
  }

  if (Date.now() > record.expiresAt) {
    return { success: false, message: 'Verification code has expired (5-minute limit). Please request a new code.' };
  }

  if (record.attempts >= MAX_VERIFICATION_ATTEMPTS) {
    return { success: false, message: 'Too many incorrect attempts. This code is now invalid. Please request a new code.' };
  }

  // Validate OTP
  const isMatch = verifyOtpHash(cleanOtp, record.otpHash);
  if (!isMatch) {
    const attempts = (record.attempts || 0) + 1;
    await db.updateOtpRecord(cleanPhone, 'registration', { attempts });
    const remaining = MAX_VERIFICATION_ATTEMPTS - attempts;
    return {
      success: false,
      message: remaining > 0 
        ? `Incorrect verification code. ${remaining} attempt(s) remaining.` 
        : 'Too many incorrect attempts. Please request a new code.'
    };
  }

  // Mark as used immediately (single-use enforcement)
  await db.updateOtpRecord(cleanPhone, 'registration', {
    used: true,
    usedAt: new Date().toISOString()
  });

  return {
    success: true,
    message: 'Phone number verified successfully.'
  };
}

/**
 * 4. Send Forgot Password OTP (Requirement 2 & 4)
 * - Requires prior Next of Kin security question verification.
 * - Generates 5-digit OTP and dispatches via Strowallet.
 * - Deducts ₦20 customer charge only upon confirmed provider dispatch.
 * - Never causes an artificial negative balance: if balance < ₦20, queues fee on next deposit.
 *
 * @param {object} params
 * @param {object} params.user - User database record
 * @param {string} params.phone - User's registered phone
 * @param {string} [params.ip] - Client IP address
 * @returns {Promise<{ success: boolean, message: string, maskedPhone: string }>}
 */
async function sendForgotPasswordOtp({ user, phone, ip = '' }) {
  if (!user || !user.id) {
    return { success: false, message: 'User account required for password recovery.' };
  }

  const cleanPhone = normalizeForDelivery(phone || user.phone);
  if (!cleanPhone || cleanPhone.length < 10) {
    return { success: false, message: 'User does not have a valid registered phone number.' };
  }

  // Rate limiting checks
  const phoneLimit = checkRateLimit(`phone_${cleanPhone}`);
  if (!phoneLimit.allowed) return phoneLimit;

  if (ip) {
    const ipLimit = checkRateLimit(`ip_${ip}`);
    if (!ipLimit.allowed) return ipLimit;
  }

  // Generate 5-digit OTP
  const otp = generate5DigitOtp();
  const hashedOtp = hashOtp(otp);
  const now = Date.now();
  const expiresAt = now + OTP_EXPIRY_MS;

  // Dispatch via Strowallet
  const smsResult = await sendOtpSms({
    phone: cleanPhone,
    otp: otp
  });

  if (!smsResult.success) {
    return {
      success: false,
      message: smsResult.message || 'Unable to deliver OTP SMS. Please try again in a few moments.'
    };
  }

  // Requirement 1 & 2: Deduct ₦20 customer charge for Forgot Password OTP
  // Deduct ₦20 only when OTP has been successfully sent by Strowallet.
  // The wallet must never show an artificial negative balance.
  let isDeductedImmediately = false;
  let walletDebitTxId = null;
  const currentBal = parseFloat(user.walletBalance || 0);

  if (currentBal >= 20.00) {
    const debitRes = await db.atomicDebitUserWallet(user.id, 20.00);
    if (debitRes.success) {
      isDeductedImmediately = true;
      walletDebitTxId = `TXN-DEBIT-OTP-${Date.now()}-${uuidv4().slice(0, 6)}`;
      try {
        await db.createTransaction({
          id: walletDebitTxId,
          userId: user.id,
          userFullName: user.fullName,
          userEmail: user.email,
          type: 'Debit', // STRICT REQUIREMENT: transaction type is Debit
          amount: 20.00,
          profit: 11.00,
          providerCost: 9.00,
          feeType: 'forgot_password_otp',
          description: 'OTP Code', // STRICT REQUIREMENT: description is 'OTP Code'
          status: 'Successful',
          balanceBefore: debitRes.balanceBefore,
          balanceAfter: debitRes.balanceAfter,
          createdAt: new Date().toISOString()
        });
      } catch (txErr) {
        console.error('[Forgot Password OTP Fee Tx Error]:', txErr.message);
      }
    }
  }

  // If user balance was < ₦20, record debt internally (invisible to customer, wallet never negative)
  if (!isDeductedImmediately) {
    user.otpDebt = Math.round((parseFloat(user.otpDebt || user.pendingOtpFee || 0) + 20.00) * 100) / 100;
    user.pendingOtpFee = user.otpDebt;
    user.otpFeePending = true;
    await db.saveUser(user);
  }

  // Save OTP verification record (hashed, expires in 5 minutes)
  await db.saveOtpRecord({
    phone: cleanPhone,
    userId: user.id,
    purpose: 'forgot_password',
    otpHash: hashedOtp,
    expiresAt,
    attempts: 0,
    used: false,
    createdAt: new Date().toISOString()
  });

  // Record into authoritative OTP financial ledger (Requirement 5 & 7)
  const otpTxId = `OTP-FP-${Date.now()}-${uuidv4().slice(0, 6)}`;
  await db.saveOtpTransaction({
    id: otpTxId,
    type: 'forgot_password',
    userId: user.id,
    userFullName: user.fullName || '',
    userEmail: user.email || '',
    phone: cleanPhone,
    customerCharge: 20.00,
    providerCost: 9.00,
    profit: 11.00,
    status: 'delivered',
    deducted: isDeductedImmediately,
    recoveryStatus: isDeductedImmediately ? 'collected_immediately' : 'outstanding',
    recoveredAmount: isDeductedImmediately ? 20.00 : 0.00,
    unrecoveredAmount: isDeductedImmediately ? 0.00 : 20.00,
    recoveredAt: isDeductedImmediately ? new Date().toISOString() : null,
    walletDebitTxId: walletDebitTxId,
    strowalletStatus: smsResult.status,
    createdAt: new Date().toISOString()
  });

  return {
    success: true,
    message: 'A 5-digit OTP has been sent to your registered phone number.',
    maskedPhone: maskPhoneNumber(user.phone || cleanPhone)
  };
}

/**
 * 5. Verify Forgot Password OTP (Requirement 2)
 */
async function verifyForgotPasswordOtp({ phone, otp }) {
  const cleanPhone = normalizeForDelivery(phone);
  const cleanOtp = String(otp || '').trim();

  if (!cleanOtp || !/^\d{5}$/.test(cleanOtp)) {
    return { success: false, message: 'Please enter the exact 5-digit OTP sent to your phone.' };
  }

  const record = await db.getOtpRecord(cleanPhone, 'forgot_password');
  if (!record) {
    return { success: false, message: 'No active OTP found for this account. Please request a new OTP.' };
  }

  if (record.used === true) {
    return { success: false, message: 'This OTP has already been used. Please request a new OTP.' };
  }

  if (Date.now() > record.expiresAt) {
    return { success: false, message: 'OTP has expired (5-minute limit). Please request a new OTP.' };
  }

  if (record.attempts >= MAX_VERIFICATION_ATTEMPTS) {
    return { success: false, message: 'Too many incorrect attempts. This OTP is now invalid. Please request a new OTP.' };
  }

  const isMatch = verifyOtpHash(cleanOtp, record.otpHash);
  if (!isMatch) {
    const attempts = (record.attempts || 0) + 1;
    await db.updateOtpRecord(cleanPhone, 'forgot_password', { attempts });
    const remaining = MAX_VERIFICATION_ATTEMPTS - attempts;
    return {
      success: false,
      message: remaining > 0 
        ? `Incorrect OTP code. ${remaining} attempt(s) remaining.` 
        : 'Too many incorrect attempts. Please restart password recovery.'
    };
  }

  // Mark as used
  await db.updateOtpRecord(cleanPhone, 'forgot_password', {
    used: true,
    usedAt: new Date().toISOString()
  });

  return {
    success: true,
    userId: record.userId,
    message: 'OTP verified successfully.'
  };
}

/**
 * 6. Get Comprehensive OTP Financial & Profit Summary (Requirement 5 & 7)
 * Financial calculation strictly per requirement:
 * - Customer charge: ₦20 per delivered OTP
 * - Provider cost: ₦9 per delivered OTP
 * - STRICTWALLET profit: ₦11 per collected OTP
 * - Accurately distinguishes between:
 *   1. Successfully delivered OTPs
 *   2. Charges collected immediately
 *   3. Outstanding OTP debt awaiting funding
 *   4. Debt recovered later from deposits
 * - Does not count outstanding debt as collected revenue.
 */
async function getOtpFinancialSummary(filterOptions = {}) {
  const allTxns = await db.getAllOtpTransactions();

  // Date and Timeframe filtering (Requirement 5)
  let filteredTxns = allTxns;

  if (filterOptions.timeframe || filterOptions.startDate || filterOptions.endDate) {
    const now = new Date();
    let startMs = 0;
    let endMs = Infinity;

    if (filterOptions.timeframe === 'today') {
      startMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      endMs = now.getTime();
    } else if (filterOptions.timeframe === '7days' || filterOptions.timeframe === 'week') {
      startMs = now.getTime() - (7 * 24 * 60 * 60 * 1000);
      endMs = now.getTime();
    } else if (filterOptions.timeframe === '30days' || filterOptions.timeframe === 'month') {
      startMs = now.getTime() - (30 * 24 * 60 * 60 * 1000);
      endMs = now.getTime();
    }

    if (filterOptions.startDate) {
      const s = new Date(filterOptions.startDate).getTime();
      if (!isNaN(s)) startMs = s;
    }
    if (filterOptions.endDate) {
      const e = new Date(filterOptions.endDate);
      e.setHours(23, 59, 59, 999);
      const eMs = e.getTime();
      if (!isNaN(eMs)) endMs = eMs;
    }

    filteredTxns = filteredTxns.filter(t => {
      if (!t || !t.createdAt) return false;
      const tMs = new Date(t.createdAt).getTime();
      return tMs >= startMs && tMs <= endMs;
    });
  }

  // Purpose filter if specified
  if (filterOptions.purpose && filterOptions.purpose !== 'all') {
    filteredTxns = filteredTxns.filter(t => t && t.type === filterOptions.purpose);
  }

  // Count delivery statuses across all transactions (Requirement 2)
  let successfulDeliveries = 0;
  let failedDeliveries = 0;
  let pendingDeliveries = 0;

  for (const t of filteredTxns) {
    const s = String(t.status || '').toLowerCase().trim();
    if (s === 'delivered' || s === 'sent' || s === 'successful' || s === 'success') {
      successfulDeliveries++;
    } else if (s === 'failed' || s === 'rejected' || s === 'error') {
      failedDeliveries++;
    } else {
      pendingDeliveries++;
    }
  }

  // Delivery status filter if specified
  if (filterOptions.status && filterOptions.status !== 'all') {
    const desired = String(filterOptions.status).toLowerCase();
    filteredTxns = filteredTxns.filter(t => {
      const s = String(t.status || '').toLowerCase().trim();
      if (desired === 'delivered' || desired === 'successful' || desired === 'sent') {
        return s === 'delivered' || s === 'sent' || s === 'successful' || s === 'success';
      }
      if (desired === 'failed') {
        return s === 'failed' || s === 'rejected' || s === 'error';
      }
      if (desired === 'pending') {
        return s !== 'delivered' && s !== 'sent' && s !== 'successful' && s !== 'success' && s !== 'failed';
      }
      return true;
    });
  }

  // Only count successful deliveries for billing & provider costs (Requirement 1, 3, 5, 7)
  const deliveredTxns = filteredTxns.filter(t => t && (t.status === 'delivered' || t.status === 'sent' || t.status === 'Successful' || t.status === 'success'));

  const totalDelivered = deliveredTxns.length;
  const totalProviderCosts = Math.round(totalDelivered * 9.00 * 100) / 100;

  let totalCollectedImmediately = 0;
  let totalRecovered = 0;
  let totalOutstandingDebt = 0;

  let registrationCount = 0;
  let registrationRecovered = 0;
  let registrationOutstanding = 0;

  let forgotPasswordCount = 0;
  let forgotPasswordImmediate = 0;
  let forgotPasswordRecovered = 0;
  let forgotPasswordOutstanding = 0;

  for (const t of deliveredTxns) {
    const isReg = t.type === 'registration';
    if (isReg) registrationCount++;
    else forgotPasswordCount++;

    const charge = parseFloat(t.customerCharge !== undefined ? t.customerCharge : 20.00);

    // Normalize recovery status
    const isImmediate = t.recoveryStatus === 'collected_immediately' || (t.deducted === true && t.deductionType === 'immediate');
    const isRecovered = t.recoveryStatus === 'recovered' || (t.deducted === true && (t.deductionType === 'pending_deposit' || t.deductionType === 'first_deposit' || t.recoveryStatus === 'recovered'));
    const isPartiallyRecovered = t.recoveryStatus === 'partially_recovered';

    if (isImmediate) {
      const recAmt = parseFloat(t.recoveredAmount !== undefined ? t.recoveredAmount : charge);
      totalCollectedImmediately += recAmt;
      if (!isReg) forgotPasswordImmediate += recAmt;
    } else if (isRecovered) {
      const recAmt = parseFloat(t.recoveredAmount !== undefined ? t.recoveredAmount : charge);
      totalRecovered += recAmt;
      if (isReg) registrationRecovered += recAmt;
      else forgotPasswordRecovered += recAmt;
    } else if (isPartiallyRecovered) {
      const recAmt = parseFloat(t.recoveredAmount || 0);
      const unrecAmt = parseFloat(t.unrecoveredAmount || 0);
      totalRecovered += recAmt;
      totalOutstandingDebt += unrecAmt;
      if (isReg) {
        registrationRecovered += recAmt;
        registrationOutstanding += unrecAmt;
      } else {
        forgotPasswordRecovered += recAmt;
        forgotPasswordOutstanding += unrecAmt;
      }
    } else {
      // Outstanding debt (unrecovered)
      const unrecAmt = parseFloat(t.unrecoveredAmount !== undefined ? t.unrecoveredAmount : (t.deducted ? 0 : charge));
      totalOutstandingDebt += unrecAmt;
      if (isReg) registrationOutstanding += unrecAmt;
      else forgotPasswordOutstanding += unrecAmt;
    }
  }

  totalCollectedImmediately = Math.round(totalCollectedImmediately * 100) / 100;
  totalRecovered = Math.round(totalRecovered * 100) / 100;
  totalOutstandingDebt = Math.round(totalOutstandingDebt * 100) / 100;

  // Total collected revenue = collected immediately + recovered later
  // Strictly does NOT count outstanding debt as collected revenue (Requirement 7)
  const totalBillingRevenue = Math.round((totalCollectedImmediately + totalRecovered) * 100) / 100;
  const totalProfit = Math.round((totalBillingRevenue - totalProviderCosts) * 100) / 100;

  // Potential revenue if all outstanding debt is recovered
  const totalPotentialRevenue = Math.round(totalDelivered * 20.00 * 100) / 100;

  const registrationCharges = Math.round(registrationRecovered * 100) / 100;
  const registrationProfit = Math.round((registrationRecovered - (registrationCount * 9.00)) * 100) / 100;

  const forgotPasswordCharges = Math.round((forgotPasswordImmediate + forgotPasswordRecovered) * 100) / 100;
  const forgotPasswordProfit = Math.round(((forgotPasswordImmediate + forgotPasswordRecovered) - (forgotPasswordCount * 9.00)) * 100) / 100;

  const summary = {
    totalTransactions: filteredTxns.length,
    successfulCount: successfulDeliveries,
    failedCount: failedDeliveries,
    pendingCount: pendingDeliveries,
    totalSent: totalDelivered,
    totalOtpsSent: totalDelivered,
    totalCustomerCharges: totalBillingRevenue, // Collected billing revenue
    totalBillingRevenue,
    totalCollectedImmediately,
    totalRecovered,
    totalOutstandingDebt,
    totalPotentialRevenue,
    totalProviderCosts,
    totalProfit,
    registrationCount,
    registrationRecovered: Math.round(registrationRecovered * 100) / 100,
    registrationOutstanding: Math.round(registrationOutstanding * 100) / 100,
    registrationOtpCharges: registrationCharges,
    registrationProviderCosts: Math.round(registrationCount * 9.00 * 100) / 100,
    registrationProfit,
    forgotPasswordCount,
    forgotPasswordImmediate: Math.round(forgotPasswordImmediate * 100) / 100,
    forgotPasswordRecovered: Math.round(forgotPasswordRecovered * 100) / 100,
    forgotPasswordOutstanding: Math.round(forgotPasswordOutstanding * 100) / 100,
    forgotPasswordOtpCharges: forgotPasswordCharges,
    forgotPasswordProviderCosts: Math.round(forgotPasswordCount * 9.00 * 100) / 100,
    forgotPasswordProfit,
    counts: {
      total: totalDelivered,
      totalTransactions: filteredTxns.length,
      successful: successfulDeliveries,
      failed: failedDeliveries,
      pending: pendingDeliveries,
      registration: registrationCount,
      forgotPassword: forgotPasswordCount
    },
    pricingRule: {
      customerCharge: 20.00,
      providerCost: 9.00,
      profitPerOtp: 11.00
    }
  };

  // Sort and enrich transaction-level records
  const sortedRecords = [...filteredTxns].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  const enrichedRecords = sortedRecords.map(r => {
    const isDelivered = r.status === 'delivered' || r.status === 'sent' || r.status === 'Successful' || r.status === 'success';
    const charge = parseFloat(r.customerCharge !== undefined ? r.customerCharge : 20.00);
    const recAmt = parseFloat(r.recoveredAmount || (r.deducted ? charge : 0));
    const providerCost = isDelivered ? 9.00 : 0.00;
    const profit = isDelivered && recAmt > 0 ? Math.round((recAmt - providerCost) * 100) / 100 : 0.00;

    return {
      ...r,
      providerCost,
      profit
    };
  });

  return {
    success: true,
    summary,
    totalTransactions: filteredTxns.length,
    successfulCount: successfulDeliveries,
    failedCount: failedDeliveries,
    pendingCount: pendingDeliveries,
    totalSent: totalDelivered,
    totalOtpsSent: totalDelivered,
    totalCustomerCharges: totalBillingRevenue,
    totalBillingRevenue,
    totalCollectedImmediately,
    totalRecovered,
    totalOutstandingDebt,
    totalPotentialRevenue,
    totalProviderCosts,
    totalProfit,
    registrationCount,
    registrationRecovered: Math.round(registrationRecovered * 100) / 100,
    registrationOutstanding: Math.round(registrationOutstanding * 100) / 100,
    registrationOtpCharges: registrationCharges,
    registrationProviderCosts: Math.round(registrationCount * 9.00 * 100) / 100,
    registrationProfit,
    forgotPasswordCount,
    forgotPasswordImmediate: Math.round(forgotPasswordImmediate * 100) / 100,
    forgotPasswordRecovered: Math.round(forgotPasswordRecovered * 100) / 100,
    forgotPasswordOutstanding: Math.round(forgotPasswordOutstanding * 100) / 100,
    forgotPasswordOtpCharges: forgotPasswordCharges,
    forgotPasswordProviderCosts: Math.round(forgotPasswordCount * 9.00 * 100) / 100,
    forgotPasswordProfit,
    breakdown: {
      registration: {
        count: registrationCount,
        recovered: Math.round(registrationRecovered * 100) / 100,
        outstanding: Math.round(registrationOutstanding * 100) / 100,
        charges: registrationCharges,
        profit: registrationProfit
      },
      forgotPassword: {
        count: forgotPasswordCount,
        immediate: Math.round(forgotPasswordImmediate * 100) / 100,
        recovered: Math.round(forgotPasswordRecovered * 100) / 100,
        outstanding: Math.round(forgotPasswordOutstanding * 100) / 100,
        charges: forgotPasswordCharges,
        profit: forgotPasswordProfit
      }
    },
    counts: {
      total: totalDelivered,
      totalTransactions: filteredTxns.length,
      successful: successfulDeliveries,
      failed: failedDeliveries,
      pending: pendingDeliveries,
      registration: registrationCount,
      forgotPassword: forgotPasswordCount
    },
    pricingRule: {
      customerCharge: 20.00,
      providerCost: 9.00,
      profitPerOtp: 11.00
    },
    records: enrichedRecords,
    transactions: enrichedRecords,
    recentTransactions: enrichedRecords.slice(0, 100)
  };
}

module.exports = {
  generate5DigitOtp,
  hashOtp,
  verifyOtpHash,
  sendRegistrationOtp,
  verifyRegistrationOtp,
  sendForgotPasswordOtp,
  verifyForgotPasswordOtp,
  getOtpFinancialSummary,
  maskPhoneNumber
};
