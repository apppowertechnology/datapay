const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');

const REQUIRED_REFERRALS = 50;
const REQUIRED_VOLUME = 50000.00;
const REWARD_AMOUNT = 5000.00;

// In-memory lock per referrer to prevent concurrent reward crediting
const rewardEvaluationLocks = new Set();

/**
 * Generate a cryptographically random, clean referral code formatted as STW-XXXXX
 * Excludes ambiguous characters (0, O, 1, I).
 */
function generateRandomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let result = '';
  for (let i = 0; i < 5; i++) {
    result += chars.charAt(crypto.randomInt(0, chars.length));
  }
  return `STW-${result}`;
}

/**
 * Ensure every registered user has a persistent unique referral code.
 * Uses O(1) index in referralCodes/${code} -> userId
 */
async function ensureUserReferralCode(user) {
  if (!user || !user.id) return null;
  if (user.referralCode && typeof user.referralCode === 'string') {
    return user.referralCode.trim().toUpperCase();
  }

  const dbRef = db.getDbRef ? db.getDbRef() : null;
  if (!dbRef) return null;

  let code = '';
  let attempts = 0;

  while (attempts < 10) {
    code = generateRandomCode();
    // Check if code is already taken in referralCodes index
    const snap = await db.executeWithRetry(() => dbRef.child(`referralCodes/${code}`).once('value'));
    if (!snap.exists()) {
      break;
    }
    attempts++;
  }

  // Atomically claim code and associate with user
  await db.executeWithRetry(() => dbRef.child(`referralCodes/${code}`).set(user.id));
  await db.executeWithRetry(() => dbRef.child(`users/${user.id}/referralCode`).set(code));
  user.referralCode = code;

  return code;
}

/**
 * Resolve user by unique referral code (case-insensitive)
 */
async function getUserByReferralCode(rawCode) {
  if (!rawCode || typeof rawCode !== 'string') return null;
  const cleanCode = rawCode.trim().toUpperCase();

  const dbRef = db.getDbRef ? db.getDbRef() : null;
  if (!dbRef) return null;

  // 1. Direct O(1) lookup in referralCodes index
  const indexSnap = await db.executeWithRetry(() => dbRef.child(`referralCodes/${cleanCode}`).once('value'));
  const mappedUserId = indexSnap.val();

  if (mappedUserId) {
    const user = await db.getUserById(mappedUserId);
    if (user) return user;
  }

  // 2. Fallback scan in users node for older users or direct field matches
  const usersSnap = await db.executeWithRetry(() => dbRef.child('users').once('value'));
  const allUsers = usersSnap.val() || {};

  for (const [id, u] of Object.entries(allUsers)) {
    if (!u) continue;
    if (u.referralCode && String(u.referralCode).trim().toUpperCase() === cleanCode) {
      // Re-index for future O(1) lookups
      await db.executeWithRetry(() => dbRef.child(`referralCodes/${cleanCode}`).set(u.id || id));
      return { ...u, id: u.id || id };
    }
  }

  return null;
}

/**
 * Determine if a transaction qualifies towards the ₦50,000 threshold.
 * Only genuine, completed, verified customer transactions count.
 * Excludes failed, reversed, cancelled, refunded, OTP fee deductions, and internal adjustments.
 */
function isQualifyingTransaction(t) {
  if (!t || typeof t !== 'object') return false;

  const status = String(t.status || '').toLowerCase().trim();
  const isSuccessful = status === 'successful' || status === 'completed' || status === 'success';
  if (!isSuccessful) return false;

  if (t.reversed === true || t.refunded === true) return false;

  const type = String(t.type || '').toLowerCase().trim();
  // Exclude non-qualifying system fee types
  if (type === 'fee' || t.feeType === 'otp_debt_recovery' || t.feeType === 'forgot_password_otp' || t.feeType === 'registration_otp') {
    return false;
  }
  if (t.description === 'OTP Code' || String(t.description || '').startsWith('Forgot Password OTP')) {
    return false;
  }

  // Must have positive monetary value
  const amount = parseFloat(t.amount || 0);
  if (isNaN(amount) || amount <= 0) return false;

  // Qualifying transaction types: deposits, airtime, data, event ticket purchases, bill payments
  const qualifyingTypes = ['deposit', 'airtime', 'data', 'ticket_purchase', 'payment'];
  if (qualifyingTypes.includes(type)) {
    return true;
  }

  // If type is not explicitly in list but description represents a legitimate purchase
  if (t.sellingPrice || t.costPrice || t.providerReference) {
    return true;
  }

  return false;
}

/**
 * Record a new valid referral in the authoritative referrals ledger.
 * Includes fraud prevention checks.
 */
async function recordNewReferral({ referrerId, referredUserId, referredUserFullName, referredUserPhone, referredUserEmail, referralCode, ip = '' }) {
  if (!referrerId || !referredUserId) {
    throw new Error('referrerId and referredUserId required to record referral');
  }

  const dbRef = db.getDbRef ? db.getDbRef() : null;
  if (!dbRef) throw new Error('Database connection unavailable');

  // Anti-fraud: Verify referrer exists
  const referrer = await db.getUserById(referrerId);
  if (!referrer) {
    throw new Error('Invalid referring user account');
  }

  // Anti-fraud: Self-referral prevention
  if (referrerId === referredUserId) {
    await logSuspiciousActivity({
      referrerId,
      attemptedUserId: referredUserId,
      reason: 'Self-referral attempt blocked (same user ID)',
      ip
    });
    throw new Error('Self-referrals are strictly prohibited');
  }

  const cleanRefPhone = String(referrer.phone || '').replace(/[^\d]/g, '');
  const cleanTargetPhone = String(referredUserPhone || '').replace(/[^\d]/g, '');
  if (cleanRefPhone && cleanTargetPhone && cleanRefPhone === cleanTargetPhone) {
    await logSuspiciousActivity({
      referrerId,
      attemptedPhone: cleanTargetPhone,
      reason: 'Self-referral attempt blocked (matching phone number)',
      ip
    });
    throw new Error('Self-referrals using the same phone number are not permitted');
  }

  const cleanRefEmail = String(referrer.email || '').trim().toLowerCase();
  const cleanTargetEmail = String(referredUserEmail || '').trim().toLowerCase();
  if (cleanRefEmail && cleanTargetEmail && cleanRefEmail === cleanTargetEmail) {
    await logSuspiciousActivity({
      referrerId,
      attemptedEmail: cleanTargetEmail,
      reason: 'Self-referral attempt blocked (matching email address)',
      ip
    });
    throw new Error('Self-referrals using the same email address are not permitted');
  }

  const referralId = `REF-${Date.now()}-${uuidv4().slice(0, 6)}`;
  const nowIso = new Date().toISOString();

  const referralRecord = {
    id: referralId,
    referrerId,
    referrerCode: referralCode || referrer.referralCode || 'STW',
    referredUserId,
    referredUserFullName: referredUserFullName || 'STRICTWALLET User',
    referredUserPhone: cleanTargetPhone,
    referredUserEmail: cleanTargetEmail,
    ip: ip || 'unknown',
    status: 'active',
    createdAt: nowIso
  };

  // Save referral entry
  await db.executeWithRetry(() => dbRef.child(`referrals/${referralId}`).set(referralRecord));

  // Update campaign tracking record for referrer
  await updateCampaignProgress(referrerId);

  return referralRecord;
}

/**
 * Log suspicious or fraudulent referral activities for administrative review
 */
async function logSuspiciousActivity(data) {
  try {
    const dbRef = db.getDbRef ? db.getDbRef() : null;
    if (!dbRef) return;
    const logId = `SUSP-REF-${Date.now()}-${uuidv4().slice(0, 6)}`;
    const record = {
      id: logId,
      ...data,
      createdAt: new Date().toISOString()
    };
    await db.executeWithRetry(() => dbRef.child(`suspiciousReferrals/${logId}`).set(record));
  } catch (err) {
    console.warn('[Log Suspicious Referral Error]:', err.message);
  }
}

/**
 * Get comprehensive referral statistics for a user, calculating volume from verified transactions
 */
async function getReferralStats(referrerId, hostUrl = '') {
  if (!referrerId) return null;

  const referrer = await db.getUserById(referrerId);
  if (!referrer) return null;

  const referralCode = await ensureUserReferralCode(referrer);
  const dbRef = db.getDbRef ? db.getDbRef() : null;

  // 1. Fetch all referrals where referrerId matches
  const snap = await db.executeWithRetry(() => dbRef.child('referrals').once('value'));
  const allReferrals = snap.val() || {};

  const myReferrals = Object.values(allReferrals).filter(r => r && r.referrerId === referrerId);

  // 2. Query each referred user's actual ledger transactions to verify genuine qualifying volume
  let totalQualifyingVolume = 0;
  const detailedReferrals = [];

  for (const ref of myReferrals) {
    let userVolume = 0;
    let txCount = 0;
    try {
      const userTxs = await db.getUserTransactions(ref.referredUserId);
      for (const t of userTxs) {
        if (isQualifyingTransaction(t)) {
          const amt = parseFloat(t.amount || 0);
          userVolume = Math.round((userVolume + amt) * 100) / 100;
          txCount++;
        }
      }
    } catch (txErr) {
      console.warn(`[Referral Volume Warning] User ${ref.referredUserId}:`, txErr.message);
    }

    totalQualifyingVolume = Math.round((totalQualifyingVolume + userVolume) * 100) / 100;

    // Mask phone number for user privacy (e.g. 080****1234)
    const rawPhone = ref.referredUserPhone || '';
    const maskedPhone = rawPhone.length >= 8
      ? `${rawPhone.slice(0, 3)}****${rawPhone.slice(-4)}`
      : rawPhone;

    detailedReferrals.push({
      id: ref.id,
      referredUserId: ref.referredUserId,
      fullName: ref.referredUserFullName || 'STRICTWALLET Member',
      phone: maskedPhone,
      joinedAt: ref.createdAt,
      qualifyingVolume: userVolume,
      transactionsCount: txCount,
      hasQualifyingActivity: userVolume > 0
    });
  }

  // Sort referrals newest first
  detailedReferrals.sort((a, b) => new Date(b.joinedAt || 0) - new Date(a.joinedAt || 0));

  const totalInvited = detailedReferrals.length;
  const isReferralsCompleted = totalInvited >= REQUIRED_REFERRALS;
  const isVolumeCompleted = totalQualifyingVolume >= REQUIRED_VOLUME;
  const isEligible = isReferralsCompleted && isVolumeCompleted;
  const isRewardCredited = referrer.referralRewardCredited === true;

  // Determine campaign status
  let status = 'in_progress';
  if (isRewardCredited) {
    status = 'rewarded';
  } else if (isEligible) {
    status = 'completed';
  }

  const referralProgressPercent = Math.min(100, Math.round((totalInvited / REQUIRED_REFERRALS) * 100));
  const volumeProgressPercent = Math.min(100, Math.round((totalQualifyingVolume / REQUIRED_VOLUME) * 100));

  // Determine canonical origin for referral link
  let baseUrl = 'https://strictwallet.com';
  if (hostUrl) {
    baseUrl = hostUrl.startsWith('http') ? hostUrl : `https://${hostUrl}`;
  }

  return {
    referralCode,
    referralLink: `${baseUrl}/?ref=${referralCode}`,
    totalInvited,
    requiredReferrals: REQUIRED_REFERRALS,
    referralProgressPercent,
    qualifyingVolume: totalQualifyingVolume,
    requiredVolume: REQUIRED_VOLUME,
    volumeProgressPercent,
    isEligible,
    rewardAmount: REWARD_AMOUNT,
    rewardCredited: isRewardCredited,
    rewardCreditedAt: referrer.referralRewardCreditedAt || null,
    rewardTxId: referrer.referralRewardTxId || null,
    totalRewardsEarned: isRewardCredited ? REWARD_AMOUNT : 0.00,
    status,
    detailedReferrals,
    terms: {
      requiredReferrals: REQUIRED_REFERRALS,
      requiredVolume: REQUIRED_VOLUME,
      rewardAmount: REWARD_AMOUNT,
      rules: [
        `Successfully invite 50 new users using your personal referral link or code.`,
        `All 50 referred users must collectively complete at least ₦50,000 in qualifying transactions.`,
        `Qualifying transactions include wallet funding, airtime, data bundles, and event ticket purchases.`,
        `Failed, cancelled, or reversed transactions do not count towards qualification.`,
        `Upon meeting both criteria, a ₦5,000 cash reward is automatically credited directly to your STRICTWALLET wallet.`,
        `Self-referrals, duplicate accounts, and fraudulent registrations are strictly prohibited and disqualified.`
      ]
    }
  };
}

/**
 * Check if referrer qualifies for the ₦5,000 reward and credit it atomically.
 * Idempotent: Can only ever credit the ₦5,000 reward once per campaign.
 */
async function checkAndCreditReferralReward(referrerId) {
  if (!referrerId) return { qualified: false, credited: false };

  // Use lock to prevent concurrent executions for the same referrer
  if (rewardEvaluationLocks.has(referrerId)) {
    return { qualified: false, credited: false, locked: true };
  }
  rewardEvaluationLocks.add(referrerId);

  try {
    const referrer = await db.getUserById(referrerId);
    if (!referrer) return { qualified: false, credited: false };

    // If already rewarded, abort immediately
    if (referrer.referralRewardCredited === true) {
      return { qualified: true, credited: false, alreadyCredited: true };
    }

    const stats = await getReferralStats(referrerId);
    if (!stats || !stats.isEligible) {
      return { qualified: false, credited: false, stats };
    }

    // Both conditions met: 50+ referrals AND ₦50,000+ volume!
    const dbRef = db.getDbRef ? db.getDbRef() : null;
    if (!dbRef) return { qualified: true, credited: false };

    const userRef = dbRef.child(`users/${referrerId}`);
    let credited = false;
    let balanceBefore = 0;
    let balanceAfter = 0;
    const rewardRef = `TXN-REF-RWD-${Date.now()}-${uuidv4().slice(0, 6)}`;
    const nowIso = new Date().toISOString();

    // Atomic compare-and-swap on referrer user record
    await db.executeWithRetry(() => userRef.transaction(userInTx => {
      if (!userInTx) return userInTx;
      if (userInTx.referralRewardCredited === true) {
        // Already credited concurrently, abort
        return;
      }

      balanceBefore = parseFloat(userInTx.walletBalance || 0);
      const newBal = Math.round((balanceBefore + REWARD_AMOUNT) * 100) / 100;
      userInTx.walletBalance = newBal;
      userInTx.totalReferralRewards = Math.round(((parseFloat(userInTx.totalReferralRewards || 0)) + REWARD_AMOUNT) * 100) / 100;
      userInTx.referralRewardCredited = true;
      userInTx.referralRewardCreditedAt = nowIso;
      userInTx.referralRewardTxId = rewardRef;
      userInTx.referralCampaignCompleted = true;
      userInTx.updatedAt = nowIso;
      balanceAfter = newBal;
      credited = true;
      return userInTx;
    }));

    if (credited) {
      // Record customer-visible credit transaction in the ledger
      const rewardTx = {
        id: rewardRef,
        userId: referrer.id,
        userFullName: referrer.fullName || `${referrer.firstName || ''} ${referrer.lastName || ''}`.trim() || 'STRICTWALLET Member',
        userEmail: referrer.email,
        type: 'Credit', // STRICT REQUIREMENT: Transaction type: Credit
        amount: REWARD_AMOUNT, // ₦5,000.00
        profit: 0,
        providerCost: 0,
        feeType: 'referral_reward',
        description: 'Referral Reward', // STRICT REQUIREMENT: Description: Referral Reward
        status: 'Successful',
        balanceBefore,
        balanceAfter,
        createdAt: nowIso
      };
      await db.createTransaction(rewardTx);

      // Save campaign record
      await db.executeWithRetry(() => dbRef.child(`referralCampaigns/${referrer.id}`).set({
        referrerId: referrer.id,
        referrerName: referrer.fullName || `${referrer.firstName || ''} ${referrer.lastName || ''}`.trim(),
        referrerEmail: referrer.email,
        referrerPhone: referrer.phone,
        referralCode: stats.referralCode,
        totalReferred: stats.totalInvited,
        qualifyingVolume: stats.qualifyingVolume,
        status: 'rewarded',
        isEligible: true,
        rewardCredited: true,
        rewardCreditedAt: nowIso,
        rewardTxId: rewardRef,
        rewardAmount: REWARD_AMOUNT,
        updatedAt: nowIso
      }));

      console.info(`[Referral Reward Success] Credited ₦5,000 reward to user ${referrer.id} (${rewardRef})`);
    }

    return { qualified: true, credited, rewardTxId: rewardRef };
  } finally {
    rewardEvaluationLocks.delete(referrerId);
  }
}

/**
 * Update referralCampaigns cache entry for a referrer
 */
async function updateCampaignProgress(referrerId) {
  try {
    const stats = await getReferralStats(referrerId);
    if (!stats) return;
    const dbRef = db.getDbRef ? db.getDbRef() : null;
    if (!dbRef) return;

    const referrer = await db.getUserById(referrerId);

    await db.executeWithRetry(() => dbRef.child(`referralCampaigns/${referrerId}`).update({
      referrerId,
      referrerName: referrer?.fullName || 'STRICTWALLET User',
      referrerEmail: referrer?.email || '',
      referrerPhone: referrer?.phone || '',
      referralCode: stats.referralCode,
      totalReferred: stats.totalInvited,
      qualifyingVolume: stats.qualifyingVolume,
      status: stats.status,
      isEligible: stats.isEligible,
      rewardCredited: stats.rewardCredited,
      rewardCreditedAt: stats.rewardCreditedAt,
      rewardTxId: stats.rewardTxId,
      rewardAmount: stats.rewardAmount,
      updatedAt: new Date().toISOString()
    }));
  } catch (err) {
    console.warn('[Update Campaign Progress Warning]:', err.message);
  }
}

/**
 * Get comprehensive admin overview of all referral campaigns, statistics, and suspicious activities
 */
async function getAdminReferralsOverview() {
  const dbRef = db.getDbRef ? db.getDbRef() : null;
  if (!dbRef) throw new Error('Database connection unavailable');

  // Fetch all users, all referrals, and all suspicious logs
  const [usersSnap, refsSnap, suspSnap] = await Promise.all([
    db.executeWithRetry(() => dbRef.child('users').once('value')),
    db.executeWithRetry(() => dbRef.child('referrals').once('value')),
    db.executeWithRetry(() => dbRef.child('suspiciousReferrals').once('value'))
  ]);

  const allUsers = usersSnap.val() || {};
  const allReferrals = Object.values(refsSnap.val() || {});
  const allSuspicious = Object.values(suspSnap.val() || {});

  // Group referrals by referrerId
  const referrerMap = new Map();
  for (const ref of allReferrals) {
    if (!ref || !ref.referrerId) continue;
    if (!referrerMap.has(ref.referrerId)) {
      referrerMap.set(ref.referrerId, []);
    }
    referrerMap.get(ref.referrerId).push(ref);
  }

  const campaigns = [];
  let totalQualifyingVolumeAll = 0;
  let totalRewardsPaid = 0;
  let completedCampaignsCount = 0;

  for (const [refId, refsList] of referrerMap.entries()) {
    const user = allUsers[refId];
    if (!user) continue;

    // Calculate volume from actual ledger transactions
    let userGroupVolume = 0;
    for (const r of refsList) {
      try {
        const txs = await db.getUserTransactions(r.referredUserId);
        for (const t of txs) {
          if (isQualifyingTransaction(t)) {
            userGroupVolume = Math.round((userGroupVolume + parseFloat(t.amount || 0)) * 100) / 100;
          }
        }
      } catch (_) {}
    }

    totalQualifyingVolumeAll = Math.round((totalQualifyingVolumeAll + userGroupVolume) * 100) / 100;

    const count = refsList.length;
    const isCompleted = count >= REQUIRED_REFERRALS && userGroupVolume >= REQUIRED_VOLUME;
    const isRewardCredited = user.referralRewardCredited === true;

    if (isCompleted || isRewardCredited) {
      completedCampaignsCount++;
    }
    if (isRewardCredited) {
      totalRewardsPaid += REWARD_AMOUNT;
    }

    campaigns.push({
      referrerId: user.id || refId,
      referrerName: user.fullName || `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'STRICTWALLET Member',
      referrerEmail: user.email || '-',
      referrerPhone: user.phone || '-',
      referralCode: user.referralCode || 'STW',
      totalReferred: count,
      targetReferrals: REQUIRED_REFERRALS,
      qualifyingVolume: userGroupVolume,
      targetVolume: REQUIRED_VOLUME,
      status: isRewardCredited ? 'rewarded' : (isCompleted ? 'completed' : 'in_progress'),
      rewardCredited: isRewardCredited,
      rewardCreditedAt: user.referralRewardCreditedAt || null,
      rewardTxId: user.referralRewardTxId || null,
      registeredReferrals: refsList.map(r => ({
        id: r.id,
        referredUserId: r.referredUserId,
        fullName: r.referredUserFullName,
        phone: r.referredUserPhone,
        email: r.referredUserEmail,
        joinedAt: r.createdAt
      }))
    });
  }

  // Sort campaigns: completed/rewarded first, then highest referral count
  campaigns.sort((a, b) => {
    if (a.rewardCredited !== b.rewardCredited) return a.rewardCredited ? -1 : 1;
    return b.totalReferred - a.totalReferred;
  });

  // Sort suspicious activity newest first
  allSuspicious.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

  return {
    summary: {
      totalReferrers: referrerMap.size,
      totalReferredUsers: allReferrals.length,
      totalQualifyingVolume: totalQualifyingVolumeAll,
      completedCampaigns: completedCampaignsCount,
      activeCampaigns: referrerMap.size - completedCampaignsCount,
      totalRewardsPaid,
      requiredReferrals: REQUIRED_REFERRALS,
      requiredVolume: REQUIRED_VOLUME,
      rewardAmount: REWARD_AMOUNT
    },
    campaigns,
    recentReferrals: allReferrals.slice(-50).reverse(),
    suspiciousActivities: allSuspicious.slice(0, 50)
  };
}

module.exports = {
  REQUIRED_REFERRALS,
  REQUIRED_VOLUME,
  REWARD_AMOUNT,
  generateRandomCode,
  ensureUserReferralCode,
  getUserByReferralCode,
  isQualifyingTransaction,
  recordNewReferral,
  getReferralStats,
  checkAndCreditReferralReward,
  getAdminReferralsOverview,
  logSuspiciousActivity
};
