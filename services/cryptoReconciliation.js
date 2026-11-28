const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const ziiropay = require('./ziiropay');
const { sendTransactionalAlert } = require('./smsAlertService');

// Active mutex locks keyed by transaction reference/hash to serialize local concurrent requests
const activeLocks = new Map();

/**
 * Mutex lock per reference/hash to serialize concurrent webhook or verification requests
 */
async function withLock(key, fn) {
  const lockKey = (key || '').trim().toLowerCase();
  if (!lockKey) return fn();

  while (activeLocks.has(lockKey)) {
    try {
      await activeLocks.get(lockKey);
    } catch (_) {}
  }

  let resolveLock;
  const lockPromise = new Promise(resolve => { resolveLock = resolve; });
  activeLocks.set(lockKey, lockPromise);

  try {
    return await fn();
  } finally {
    activeLocks.delete(lockKey);
    resolveLock();
  }
}

/**
 * Core Authoritative & Idempotent Cryptocurrency Deposit Reconciliation Engine
 * Strictly adheres to production financial rules:
 * - Database-level idempotency prevents duplicate wallet credits.
 * - Independently verifies deposits via authenticated Ziiropay API before crediting.
 * - Never invents or estimates conversion rates. Ziiropay's lack of automated NGN
 *   conversion is handled by pausing automatic credit or using verified admin rates.
 * - Deducts strictly the $1 platform service fee.
 *
 * @param {object} params
 * @param {string} params.address - Deposit address cryptocurrency was received on
 * @param {number|string} params.amount - Amount of cryptocurrency received
 * @param {string} params.currency - Token symbol (USDT, USDC)
 * @param {string} params.chain - Blockchain network (tron, solana, bsc, etc.)
 * @param {string} [params.hash] - On-chain transaction hash
 * @param {string} [params.reference] - Ziiropay reference / transaction id
 * @param {string} [params.providerId] - Ziiropay event or credit id
 * @param {object} [params.rawWebhook] - Raw webhook payload
 * @param {string} [params.triggeredBy] - 'webhook' | 'user_poll' | 'admin_manual'
 */
async function reconcileCryptoDeposit({
  address,
  amount,
  currency = 'USDT',
  chain = 'tron',
  hash = '',
  reference = '',
  providerId = '',
  rawWebhook = null,
  triggeredBy = 'webhook'
}) {
  const cleanAddress = String(address || '').trim();
  const numAmount = parseFloat(amount || 0);
  const cleanCurrency = String(currency || 'USDT').trim().toUpperCase();
  const cleanChain = String(chain || 'tron').trim().toLowerCase();
  const cleanHash = String(hash || '').trim().toLowerCase();
  const cleanReference = String(reference || '').trim().toLowerCase();
  const cleanProviderId = String(providerId || '').trim().toLowerCase();

  // 1. BASIC PAYLOAD VALIDATION
  if (!cleanAddress && !cleanReference && !cleanHash) {
    return {
      success: false,
      status: 'Failed',
      message: 'Deposit address, reference, or on-chain transaction hash is required.'
    };
  }

  if (isNaN(numAmount) || numAmount <= 0) {
    return {
      success: false,
      status: 'Failed',
      message: 'A valid positive cryptocurrency amount is required.'
    };
  }

  // Stable identifier for mutex and database-level idempotency
  const stableId = cleanHash || cleanReference || cleanProviderId || cleanAddress;
  const idempotencyKey = `crypto_${cleanChain}_${stableId}`;
  const lockRef = stableId;

  return withLock(lockRef, async () => {
    // 2. DATABASE-LEVEL IDEMPOTENCY CHECK (Requirement 2)
    // Check if this deposit has already been processed or is in progress
    const reservation = await db.reserveCryptoDeposit(idempotencyKey, {
      address: cleanAddress,
      amount: numAmount,
      currency: cleanCurrency,
      chain: cleanChain,
      hash: cleanHash,
      reference: cleanReference,
      providerId: cleanProviderId,
      triggeredBy
    });

    if (reservation.alreadyCredited) {
      console.log(`[CryptoReconciliation] Duplicate deposit event ignored. Already credited in DB: ${idempotencyKey}`);
      const existingConv = await db.getCryptoConversionByReference(lockRef);
      return {
        success: true,
        alreadyCredited: true,
        status: 'Successful',
        conversion: existingConv || reservation.record,
        message: 'Cryptocurrency deposit has already been converted and credited to user wallet.'
      };
    }

    if (reservation.inProgress) {
      console.log(`[CryptoReconciliation] Deposit currently being processed by another worker: ${idempotencyKey}`);
      return {
        success: false,
        status: 'Processing',
        message: 'Deposit is currently being processed. Please check back in a moment.'
      };
    }

    // Also check legacy tables for safety
    const legacyConv = await db.getCryptoConversionByReference(lockRef);
    if (legacyConv && (legacyConv.status === 'Successful' || legacyConv.credited === true)) {
      await db.completeCryptoDeposit(idempotencyKey, { credited: true, conversionId: legacyConv.id });
      return {
        success: true,
        alreadyCredited: true,
        status: 'Successful',
        conversion: legacyConv,
        message: 'Cryptocurrency deposit has already been credited.'
      };
    }

    // 3. IDENTIFY & VALIDATE MATCHING STRICTWALLET CUSTOMER (Requirement 6)
    let addressRecord = await db.getCryptoAddress(cleanAddress);
    let user = null;

    if (addressRecord && addressRecord.userId) {
      user = await db.getUserById(addressRecord.userId);
    }

    // Fallback: search user records for registered address
    if (!user) {
      const allUsers = await db.getAllUsers();
      for (const u of allUsers) {
        if (!u) continue;
        if (addressRecord && addressRecord.subId && u.ziiropaySubId === addressRecord.subId) {
          user = u;
          break;
        }
        if (u.cryptoAddresses && typeof u.cryptoAddresses === 'object') {
          for (const k of Object.keys(u.cryptoAddresses)) {
            const addrEntry = u.cryptoAddresses[k];
            if (addrEntry && addrEntry.address && addrEntry.address.toLowerCase() === cleanAddress.toLowerCase()) {
              user = u;
              break;
            }
          }
        }
        if (user) break;
      }
    }

    if (!user) {
      console.error(`[CryptoReconciliation] Unknown deposit address received: ${cleanAddress}. No matching STRICTWALLET user.`);
      return {
        success: false,
        status: 'Failed',
        message: `Matching STRICTWALLET user could not be found for deposit address ${cleanAddress}.`
      };
    }

    const subId = user.ziiropaySubId || (addressRecord ? addressRecord.subId : null);

    // 4. INDEPENDENTLY VERIFY DEPOSIT VIA AUTHENTICATED ZIIROPAY API (Requirement 6)
    // Never trust unauthenticated webhook payloads. Confirm the transaction genuinely exists
    // and is marked completed in Ziiropay's subaccount history.
    let verifiedDeposit = null;
    let confirmedAmount = numAmount;

    if (subId) {
      try {
        const verifyRes = await ziiropay.verifyDepositTransaction({
          subId: subId,
          hash: cleanHash,
          reference: cleanReference,
          amount: numAmount,
          token: cleanCurrency,
          chain: cleanChain
        });

        if (!verifyRes.verified) {
          console.warn(`[CryptoReconciliation] Provider verification rejected for ${idempotencyKey}: ${verifyRes.reason}`);
          return {
            success: false,
            status: 'Unconfirmed',
            message: `Deposit could not be verified with Ziiropay: ${verifyRes.reason}`
          };
        }

        verifiedDeposit = verifyRes.deposit;
        confirmedAmount = verifyRes.providerAmount || numAmount;
      } catch (verifyErr) {
        console.error(`[CryptoReconciliation] Ziiropay verification call error: ${verifyErr.message}`);
        return {
          success: false,
          status: 'Verification Error',
          message: `Unable to verify deposit with Ziiropay API: ${verifyErr.message}`
        };
      }
    } else {
      console.warn(`[CryptoReconciliation] User ${user.id} has no ziiropaySubId. Cannot perform authenticated API verification.`);
      return {
        success: false,
        status: 'Unverified',
        message: 'User does not have an active Ziiropay subaccount. Verification cannot proceed.'
      };
    }

    // 5. OBTAIN CONVERSION RATE & PRESERVE $1 FEE (Requirements 3, 4, 5)
    // Fact: Ziiropay API operates strictly in native crypto/USD units and does NOT provide
    // an automated NGN buying rate endpoint.
    // In accordance with Requirements 3 and 4:
    // - Never use hardcoded rates or invent an unverified formula.
    // - If autoCreditWithAdminRate is NOT explicitly enabled or no valid admin rate is configured,
    //   stop automatic wallet crediting and hold for administrative conversion confirmation.
    const settings = await db.getCryptoSettings();
    const customerRates = settings.customerRates || {};
    const adminTokenRate = parseFloat(customerRates[cleanCurrency] || 0);
    const adminUsdNgnRate = parseFloat(settings.usdNgnRate || 0);
    const feeUsd = 1.00; // Fixed $1 cryptocurrency service fee (Requirement 4)

    // Check whether administrative conversion rate is active and permitted
    const hasValidAdminRate = adminTokenRate > 0 && adminUsdNgnRate > 0;
    const isAutoCreditAllowed = settings.autoCreditWithAdminRate === true;

    // If no provider rate is possible and auto-credit is not permitted, hold deposit for review
    if (!hasValidAdminRate || (!isAutoCreditAllowed && triggeredBy !== 'admin_manual')) {
      const convId = `CRYPTO-CONV-${Date.now()}-${uuidv4().slice(0, 8)}`;
      const nowIso = new Date().toISOString();

      const pendingConversion = {
        id: convId,
        userId: user.id,
        userFullName: user.fullName || `${user.firstName || ''} ${user.lastName || ''}`.trim(),
        userEmail: user.email,
        token: cleanCurrency,
        chain: cleanChain,
        depositAddress: cleanAddress,
        cryptoAmount: confirmedAmount,
        status: 'Pending Admin Rate Confirmation',
        credited: false,
        reference: lockRef,
        hash: cleanHash || '',
        providerId: cleanProviderId || (verifiedDeposit ? verifiedDeposit.trx : ''),
        triggeredBy: triggeredBy,
        rateSource: 'Provider rate unavailable (held for admin review)',
        reason: 'Ziiropay does not supply an automated NGN conversion rate. In compliance with strict financial rules, automatic crediting is paused until confirmed by administrator.',
        createdAt: nowIso,
        updatedAt: nowIso
      };

      await db.saveCryptoConversion(pendingConversion);

      return {
        success: true,
        status: 'Pending Admin Rate Confirmation',
        credited: false,
        conversion: pendingConversion,
        message: `Deposit of ${confirmedAmount} ${cleanCurrency} was verified by Ziiropay! In accordance with STRICTWALLET financial safety rules, conversion to NGN is queued for administrative review.`
      };
    }

    // 6. CALCULATE CONVERSION AMOUNTS USING VERIFIED ADMINISTRATIVE RATE
    // Gross Naira = cryptoAmount * verified conversion rate
    const grossNaira = Math.round(confirmedAmount * adminTokenRate * 100) / 100;

    // Service fee: $1 converted using verified rate (Requirement 4)
    const feeNaira = Math.round(feeUsd * adminUsdNgnRate * 100) / 100;

    // Net Credit to user's Main Wallet = Gross Naira - Fee Naira
    const netCreditNaira = Math.round((grossNaira - feeNaira) * 100) / 100;

    if (netCreditNaira <= 0) {
      console.warn(`[CryptoReconciliation] Deposit value (₦${grossNaira}) does not exceed the $1 fee (₦${feeNaira}).`);
      return {
        success: false,
        status: 'Deposit Too Small',
        message: `Cryptocurrency deposit value (₦${grossNaira.toLocaleString()}) must exceed the $1 platform fee (₦${feeNaira.toLocaleString()}).`
      };
    }

    console.log(`[CryptoReconciliation] Executing conversion:`, {
      userId: user.id,
      email: user.email,
      cryptoAmount: confirmedAmount,
      currency: cleanCurrency,
      chain: cleanChain,
      customerRate: adminTokenRate,
      rateSource: 'Administrator Configured (Manual Rate)',
      grossNaira,
      feeUsd,
      feeNaira,
      netCreditNaira
    });

    // 7. ATOMICALLY CREDIT USER'S EXISTING MAIN WALLET (Requirement 2)
    let creditResult;
    try {
      creditResult = await db.atomicCreditUserWallet(user.id, netCreditNaira, {
        isDeposit: true,
        txReference: lockRef,
        channel: 'crypto'
      });
    } catch (creditErr) {
      console.error(`[CryptoReconciliation] Atomic wallet credit FAILED for user ${user.id}:`, creditErr.message);
      return {
        success: false,
        status: 'Failed',
        message: `Failed to credit user wallet: ${creditErr.message}`
      };
    }

    const txId = `TXN-CRYPTO-${Date.now()}-${uuidv4().slice(0, 8)}`;
    const convId = `CRYPTO-CONV-${Date.now()}-${uuidv4().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    // 8. CREATE UNIFIED TRANSACTION RECORD (Main Wallet Ledger)
    const transactionRecord = {
      id: txId,
      userId: user.id,
      userFullName: user.fullName || `${user.firstName || ''} ${user.lastName || ''}`.trim(),
      userEmail: user.email,
      type: 'deposit',
      depositMethod: 'crypto',
      channel: 'crypto',
      cryptoAmount: confirmedAmount,
      currency: cleanCurrency,
      chain: cleanChain,
      depositAddress: cleanAddress,
      customerRate: adminTokenRate,
      rateSource: 'Administrator Configured (Manual Rate)',
      rateUpdatedAt: settings.updatedAt || nowIso,
      rateUpdatedBy: settings.updatedBy || 'admin',
      grossAmount: grossNaira,
      fee: feeNaira,
      feeUsd: feeUsd,
      usdNgnRate: adminUsdNgnRate,
      amount: netCreditNaira, // Net credited to Main Wallet
      costPrice: 0,
      sellingPrice: netCreditNaira,
      profit: feeNaira, // The $1 platform conversion fee collected
      provider: 'ziiropay',
      providerReference: lockRef,
      reference: lockRef,
      hash: cleanHash || (verifiedDeposit ? verifiedDeposit.hash : undefined),
      providerId: cleanProviderId || (verifiedDeposit ? verifiedDeposit.trx : undefined),
      status: 'Successful',
      credited: true,
      description: `Crypto Conversion — ${confirmedAmount} ${cleanCurrency} (${cleanChain.toUpperCase()}) to Main Wallet`,
      balanceBefore: creditResult.balanceBefore,
      balanceAfter: creditResult.balanceAfter,
      rawProviderPayload: rawWebhook || undefined,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    await db.createTransaction(transactionRecord);

    // 9. RECORD INTO DEDICATED CRYPTOCURRENCY CONVERSION & FEE LEDGER (Requirement 8)
    const conversionRecord = {
      id: convId,
      transactionId: txId,
      userId: user.id,
      userFullName: user.fullName || `${user.firstName || ''} ${user.lastName || ''}`.trim(),
      userEmail: user.email,
      token: cleanCurrency,
      chain: cleanChain,
      depositAddress: cleanAddress,
      cryptoAmount: confirmedAmount,
      customerRate: adminTokenRate,
      rateSource: 'Administrator Configured (Manual Rate)',
      rateUpdatedAt: settings.updatedAt || nowIso,
      rateUpdatedBy: settings.updatedBy || 'admin',
      grossNaira: grossNaira,
      feeUsd: feeUsd,
      usdNgnRate: adminUsdNgnRate,
      feeNaira: feeNaira,
      netCreditedNaira: netCreditNaira,
      reference: lockRef,
      hash: cleanHash || '',
      providerId: cleanProviderId || (verifiedDeposit ? verifiedDeposit.trx : ''),
      status: 'Successful',
      credited: true,
      balanceBefore: creditResult.balanceBefore,
      balanceAfter: creditResult.balanceAfter,
      triggeredBy: triggeredBy,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    await db.saveCryptoConversion(conversionRecord);

    // 10. MARK DATABASE-LEVEL IDEMPOTENCY RESERVATION COMPLETED (Requirement 2)
    await db.completeCryptoDeposit(idempotencyKey, {
      transactionId: txId,
      conversionId: convId,
      netCreditNaira,
      grossNaira,
      feeNaira
    });

    // 11. AUDIT LOG RECORD
    try {
      await db.addAuditLog({
        id: `LOG-CRYPTO-${Date.now()}`,
        adminId: triggeredBy === 'admin_manual' ? 'admin' : 'system',
        adminEmail: 'ziiropay-reconciler@strictwallet.com',
        action: 'CRYPTO_CONVERSION_SUCCESS',
        description: `Verified and converted ${confirmedAmount} ${cleanCurrency} (${cleanChain}) for ${user.fullName} (${user.email}). Gross: ₦${grossNaira}, Fee: $${feeUsd} (₦${feeNaira}), Credited to Main Wallet: ₦${netCreditNaira}`
      });
    } catch (_) {}

    // 12. SEND TRANSACTIONAL ALERT NOTIFICATION (Max 19 chars description)
    try {
      const cryptoToken = String(cleanCurrency || 'Crypto').toUpperCase().trim();
      const cryptoDesc = `${cryptoToken} Deposit`.substring(0, 19).trim();
      sendTransactionalAlert({
        userId: user.id,
        alertType: 'credit',
        amount: netCreditNaira,
        userBalance: creditResult.balanceAfter,
        balanceType: 'main',
        desc: cryptoDesc,
        reference: txId,
        transactionType: 'deposit',
        details: { token: cryptoToken, chain: cleanChain }
      }).catch(err => console.warn(`[Crypto Alert Notification Warning]: ${err.message}`));
    } catch (_) {}

    // 13. REFERRAL REWARD EVALUATION HOOK
    if (user.referredBy) {
      try {
        const referralService = require('./referralService');
        referralService.checkAndCreditReferralReward(user.referredBy).catch(err => {
          console.warn('[Crypto Referral Check Warning]:', err.message);
        });
      } catch (refErr) {
        console.warn('[Crypto Referral Hook Warning]:', refErr.message);
      }
    }

    return {
      success: true,
      status: 'Successful',
      credited: true,
      amount: netCreditNaira,
      grossAmount: grossNaira,
      feeNaira: feeNaira,
      feeUsd: feeUsd,
      newBalance: creditResult.balanceAfter,
      transaction: transactionRecord,
      conversion: conversionRecord,
      message: `Deposit confirmed! ${confirmedAmount} ${cleanCurrency} was converted to ₦${netCreditNaira.toLocaleString('en-NG', { minimumFractionDigits: 2 })} and credited to your Main Wallet.`
    };
  });
}

module.exports = {
  reconcileCryptoDeposit,
  withLock
};
