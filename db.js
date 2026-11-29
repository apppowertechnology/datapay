const { initializeApp, cert } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const DEFAULT_DATABASE_URL = 'https://strictwallet-b8418-default-rtdb.firebaseio.com/';
const DB_TIMEOUT_MS = parseInt(process.env.FIREBASE_TIMEOUT_MS, 10) || 15000;

let dbRef = null;
let isFirebaseAvailable = false;
let firebaseApp = null;

// Resolve Service Account Credentials securely
function resolveCredential() {
  // 1. Direct JSON string or Base64 string in env (ideal for Render / CI)
  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    try {
      const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY.trim();
      const jsonStr = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
      const parsed = JSON.parse(jsonStr);
      return cert(parsed);
    } catch (err) {
      throw new Error(`Failed to parse FIREBASE_SERVICE_ACCOUNT_KEY environment variable: ${err.message}`);
    }
  }

  // 2. Individual environment variables
  if (process.env.FIREBASE_PRIVATE_KEY && process.env.FIREBASE_CLIENT_EMAIL) {
    return cert({
      projectId: process.env.FIREBASE_PROJECT_ID || 'strictwallet-b8418',
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
    });
  }

  // 3. Custom path via FIREBASE_SERVICE_ACCOUNT_PATH
  if (process.env.FIREBASE_SERVICE_ACCOUNT_PATH) {
    const resolvedPath = path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT_PATH);
    if (fs.existsSync(resolvedPath)) {
      try {
        const fileContent = fs.readFileSync(resolvedPath, 'utf8');
        return cert(JSON.parse(fileContent));
      } catch (e) {
        return cert(require(resolvedPath));
      }
    }
    throw new Error(`Configured FIREBASE_SERVICE_ACCOUNT_PATH file not found at: ${resolvedPath}`);
  }

  // 4. Default local serviceAccountKey.json file in root
  const defaultLocalPath = path.join(__dirname, 'serviceAccountKey.json');
  if (fs.existsSync(defaultLocalPath)) {
    try {
      const fileContent = fs.readFileSync(defaultLocalPath, 'utf8');
      return cert(JSON.parse(fileContent));
    } catch (e) {
      return cert(require(defaultLocalPath));
    }
  }

  // 5. Google Application Default Credentials path
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS && fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
    return cert(require(path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS)));
  }

  return null;
}

// Strip undefined values before sending to Firebase Realtime Database
function sanitizeForFirebase(data) {
  if (data === undefined) return null;
  return JSON.parse(JSON.stringify(data));
}

// Ensure database connection is active; fail safely without silent local fallback
function ensureConnected() {
  if (!dbRef || !isFirebaseAvailable) {
    const error = new Error('Database connection error: Firebase Realtime Database is unavailable.');
    error.status = 503;
    error.isDbError = true;
    throw error;
  }
}

// Resilient execution with configurable timeout and retry logic for cold-starts/wake-ups
async function executeWithRetry(operationFn, maxRetries = 2) {
  ensureConnected();
  let lastError = null;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      return await Promise.race([
        operationFn(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`Firebase operation timed out after ${DB_TIMEOUT_MS / 1000}s`)), DB_TIMEOUT_MS)
        )
      ]);
    } catch (err) {
      lastError = err;
      if (attempt <= maxRetries) {
        console.warn(`[Firebase RTDB] Attempt ${attempt} failed: ${err.message}. Retrying...`);
        await new Promise(res => setTimeout(res, 500 * attempt));
      }
    }
  }
  console.error(`[Firebase RTDB Error] Operation failed after ${maxRetries + 1} attempts: ${lastError.message}`);
  throw lastError;
}

// Connection reachability verification against Firebase Realtime Database
function verifyReachability(timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Connection to Firebase Realtime Database timed out after ${timeoutMs / 1000}s`));
      }
    }, timeoutMs);

    dbRef.child('.info/serverTimeOffset').once('value')
      .then(snapshot => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(snapshot.val());
        }
      })
      .catch(err => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
  });
}

function normalizePhoneNumber(phone) {
  if (!phone) return '';
  let cleaned = String(phone).replace(/[^\d+]/g, '');
  if (cleaned.startsWith('+234')) {
    cleaned = '0' + cleaned.slice(4);
  } else if (cleaned.startsWith('234') && cleaned.length === 13) {
    cleaned = '0' + cleaned.slice(3);
  }
  return cleaned;
}

// Default fallback data plans loaded in-memory only (never overwriting RTDB on startup)
const defaultDataPlans = require('./dataPlans.json');

// Default social links in-memory reference
const defaultSocialLinks = {
  'social_whatsapp': {
    id: 'social_whatsapp',
    platform: 'WhatsApp',
    name: 'WhatsApp Customer Service',
    url: 'https://wa.me/2349161041419?text=Hello%20STRICTWALLET%20Customer%20Care,%20I%20need%20assistance.',
    actionText: 'Chat on WhatsApp',
    icon: 'fa-brands fa-whatsapp',
    enabled: true,
    order: 1
  },
  'social_telegram': {
    id: 'social_telegram',
    platform: 'Telegram',
    name: 'Official Telegram Channel',
    url: 'https://t.me/strictwallet',
    actionText: 'Join Channel',
    icon: 'fa-brands fa-telegram',
    enabled: true,
    order: 2
  },
  'social_x': {
    id: 'social_x',
    platform: 'X/Twitter',
    name: 'X (Twitter)',
    url: 'https://x.com/strictwallet',
    actionText: 'Follow Us',
    icon: 'fa-brands fa-x-twitter',
    enabled: true,
    order: 3
  },
  'social_instagram': {
    id: 'social_instagram',
    platform: 'Instagram',
    name: 'Instagram Official',
    url: 'https://instagram.com/strictwallet',
    actionText: 'Follow Us',
    icon: 'fa-brands fa-instagram',
    enabled: true,
    order: 4
  },
  'social_facebook': {
    id: 'social_facebook',
    platform: 'Facebook',
    name: 'Facebook Page',
    url: 'https://facebook.com/strictwallet',
    actionText: 'Follow Page',
    icon: 'fa-brands fa-facebook',
    enabled: true,
    order: 5
  }
};

// Normalize customer record to ensure both firstName/lastName and fullName are consistently available
function normalizeUserRecord(user) {
  if (!user || typeof user !== 'object') return user;
  const rawHadFirstName = Boolean(user.firstName && String(user.firstName).trim());
  const rawHadLastName = Boolean(user.lastName && String(user.lastName).trim());
  if (user.rawHasSeparateNames === undefined) {
    user.rawHasSeparateNames = rawHadFirstName && rawHadLastName;
  }
  if (!user.fullName && (user.firstName || user.lastName)) {
    user.fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim();
  } else if (user.fullName && (!user.firstName || !user.lastName)) {
    const parts = user.fullName.trim().split(/\s+/);
    if (!user.firstName) user.firstName = parts[0] || '';
    if (!user.lastName) user.lastName = parts.slice(1).join(' ') || user.firstName;
  }
  return user;
}

// In-memory per-user lock map to serialize immediate OTP recovery attempts and guarantee idempotency (Requirement 8 & 9)
const immediateRecoveryLocks = new Map();

async function withImmediateRecoveryLock(userId, fn) {
  const currentLock = immediateRecoveryLocks.get(userId);
  if (currentLock) {
    try {
      await currentLock;
    } catch (_) { }
  }

  const recoveryPromise = (async () => {
    try {
      return await fn();
    } finally {
      if (immediateRecoveryLocks.get(userId) === recoveryPromise) {
        immediateRecoveryLocks.delete(userId);
      }
    }
  })();

  immediateRecoveryLocks.set(userId, recoveryPromise);
  return await recoveryPromise;
}

const db = {
  async init() {
    if (isFirebaseAvailable && dbRef !== null) {
      return true;
    }

    const rawUrl = process.env.FIREBASE_DATABASE_URL || DEFAULT_DATABASE_URL;
    const dbUrl = rawUrl.endsWith('/') ? rawUrl : `${rawUrl}/`;
    console.log(`[Firebase Init] Target Database URL: ${dbUrl}`);

    let credential;
    try {
      credential = resolveCredential();
    } catch (credErr) {
      isFirebaseAvailable = false;
      console.error(`[Firebase Init] Credential resolution error: ${credErr.message}`);
      throw credErr;
    }

    if (!credential) {
      isFirebaseAvailable = false;
      const errMsg = '[Firebase Init] Missing Firebase Admin credentials. Provide FIREBASE_SERVICE_ACCOUNT_KEY (env JSON/base64), FIREBASE_SERVICE_ACCOUNT_PATH, or place serviceAccountKey.json in the project root.';
      console.error(errMsg);
      console.error('[Firebase Init] Production database is offline. Fallback to local files is disabled.');
      throw new Error(errMsg);
    }

    try {
      const { getApps, getApp } = require('firebase-admin/app');
      if (getApps().length > 0) {
        firebaseApp = getApp();
      } else {
        firebaseApp = initializeApp({
          credential,
          databaseURL: dbUrl
        });
      }
      dbRef = getDatabase(firebaseApp).ref();
    } catch (err) {
      isFirebaseAvailable = false;
      console.error(`[Firebase Init] initializeApp failed: ${err.message}`);
      throw err;
    }

    // Verify connectivity to the Realtime Database
    console.log('[Firebase Init] Verifying connectivity to Firebase Realtime Database...');
    try {
      await verifyReachability(DB_TIMEOUT_MS);
      isFirebaseAvailable = true;
      console.log(`[Firebase Init] SUCCESS: Connected and verified reachability to Firebase Realtime Database: ${dbUrl}`);

      // Ensure all baseline data plans exist in Firebase RTDB
      try {
        const plansSnap = await executeWithRetry(() => dbRef.child('dataPlans').once('value'));
        const existingFbPlans = plansSnap.val() || {};
        const missingKeys = Object.keys(defaultDataPlans).filter(k => !existingFbPlans[k]);
        if (missingKeys.length > 0) {
          const toSeed = {};
          for (const k of missingKeys) {
            toSeed[k] = defaultDataPlans[k];
          }
          await executeWithRetry(() => dbRef.child('dataPlans').update(sanitizeForFirebase(toSeed)));
          console.log(`[Firebase Init] Auto-seeded ${missingKeys.length} baseline data plans to Firebase RTDB.`);
        }
      } catch (seedErr) {
        console.warn('[Firebase Init] Warning: Could not auto-sync data plans to Firebase:', seedErr.message);
      }

      return true;
    } catch (reachErr) {
      isFirebaseAvailable = false;
      console.error(`[Firebase Init] FAILED: Could not reach Firebase Realtime Database: ${reachErr.message}`);
      console.error('[Firebase Init] Local fallback to data_backup.json is prohibited in production.');
      throw new Error(`Firebase Realtime Database unreachable: ${reachErr.message}`);
    }
  },

  isReady() {
    return isFirebaseAvailable && dbRef !== null;
  },

  getDbRef() {
    ensureConnected();
    return dbRef;
  },

  reloadLocalBackup() {
    // Retained for backward interface compatibility; production uses live Firebase RTDB
    return false;
  },

  // ==========================================
  // USERS
  // ==========================================
  async getUserById(id) {
    if (!id) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child(`users/${id}`).once('value'));
    return normalizeUserRecord(snap.val());
  },

  async getUserByIdentifier(identifier) {
    if (!identifier) return null;
    ensureConnected();
    const cleanIdent = identifier.trim().toLowerCase();
    const cleanPhone = normalizePhoneNumber(identifier);
    const isEmail = cleanIdent.includes('@');

    const snap = await executeWithRetry(() => dbRef.child('users').once('value'));
    const users = snap.val() || {};

    for (const key of Object.keys(users)) {
      const u = users[key];
      if (!u) continue;
      if (isEmail && u.email && u.email.trim().toLowerCase() === cleanIdent) {
        return normalizeUserRecord(u);
      }
      if (!isEmail && cleanPhone && u.phone && normalizePhoneNumber(u.phone) === cleanPhone) {
        return normalizeUserRecord(u);
      }
      if (u.email && u.email.trim().toLowerCase() === cleanIdent) {
        return normalizeUserRecord(u);
      }
    }
    return null;
  },

  async getUserByEmail(email) {
    if (!email) return null;
    ensureConnected();
    const cleanEmail = email.trim().toLowerCase();
    const snap = await executeWithRetry(() => dbRef.child('users').once('value'));
    const users = snap.val() || {};
    for (const key of Object.keys(users)) {
      const u = users[key];
      if (u && u.email && u.email.trim().toLowerCase() === cleanEmail) {
        return normalizeUserRecord(u);
      }
    }
    return null;
  },

  async getUserByPhone(phone) {
    if (!phone) return null;
    ensureConnected();
    const cleanPhone = normalizePhoneNumber(phone);
    if (!cleanPhone) return null;
    const snap = await executeWithRetry(() => dbRef.child('users').once('value'));
    const users = snap.val() || {};
    for (const key of Object.keys(users)) {
      const u = users[key];
      if (u && u.phone && normalizePhoneNumber(u.phone) === cleanPhone) {
        return normalizeUserRecord(u);
      }
    }
    return null;
  },

  async getUserByVirtualAccount(accNum) {
    if (!accNum) return null;
    ensureConnected();
    const cleanTarget = String(accNum).trim();
    const strippedTarget = cleanTarget.replace(/^0+/, '');
    const targetNum = Number(cleanTarget);

    const snap = await executeWithRetry(() => dbRef.child('users').once('value'));
    const users = snap.val() || {};
    for (const key of Object.keys(users)) {
      const u = users[key];
      if (!u) continue;
      const rawAcc = u.virtualAccountNumber || u.virtual_account_number || u.accountNumber || (u.virtualAccount && u.virtualAccount.accountNumber);
      if (!rawAcc) continue;

      const userAcc = String(rawAcc).trim();
      const strippedUserAcc = userAcc.replace(/^0+/, '');

      // 1. Exact string match
      if (userAcc === cleanTarget) {
        return normalizeUserRecord(u);
      }
      // 2. Normalized stripped leading zeros (e.g. 096034733 vs 96034733)
      if (strippedUserAcc && strippedTarget && strippedUserAcc === strippedTarget) {
        return normalizeUserRecord(u);
      }
      // 3. Numeric match
      if (!isNaN(targetNum) && Number(userAcc) === targetNum) {
        return normalizeUserRecord(u);
      }
    }
    return null;
  },

  async getAllUsers() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('users').once('value'));
    const users = snap.val() || {};
    return Object.values(users).map(normalizeUserRecord);
  },

  async saveUser(user) {
    ensureConnected();
    normalizeUserRecord(user);
    user.updatedAt = new Date().toISOString();
    const sanitized = sanitizeForFirebase(user);
    await executeWithRetry(() => dbRef.child(`users/${user.id}`).set(sanitized));

    // Confirm persistent write in Firebase Realtime Database
    const verifySnap = await executeWithRetry(() => dbRef.child(`users/${user.id}`).once('value'));
    const saved = verifySnap.val();
    if (!saved || saved.id !== user.id) {
      const err = new Error(`Firebase write confirmation failed for user ${user.id}`);
      err.isDbError = true;
      throw err;
    }
    return normalizeUserRecord(saved);
  },

  /**
   * Atomically increment user wallet balance using Firebase Realtime Database transaction.
   * Prevents race conditions and duplicate concurrent increments.
   * Automatic ₦20 OTP Debt Recovery:
   * Whenever a customer with outstanding OTP debt receives funds (deposit),
   * recovers outstanding charges in chronological order (oldest first).
   * Supports partial recovery without creating negative wallet balances.
   * Creates customer-visible wallet debit transaction(s) with description 'OTP Code' and type 'Debit'.
   */
  async atomicCreditUserWallet(userId, creditAmount, options = {}) {
    if (!userId || isNaN(parseFloat(creditAmount)) || parseFloat(creditAmount) <= 0) {
      throw new Error('Valid userId and positive creditAmount required for atomic wallet credit');
    }
    ensureConnected();
    const numCredit = Math.round(parseFloat(creditAmount) * 100) / 100;
    const userRef = dbRef.child(`users/${userId}`);

    // If this is a deposit, query user's outstanding OTP debts in chronological order (oldest first)
    // NOTE: If OTP billing is temporarily suspended, do not deduct OTP charges from deposits (Requirement 3)
    let outstandingDebts = [];
    let isOtpSuspendedFn;
    try {
      isOtpSuspendedFn = require('./services/otpSuspension').isOtpSuspended;
    } catch (_) {}
    const otpSuspended = typeof isOtpSuspendedFn === 'function' && isOtpSuspendedFn();

    if (options.isDeposit && !otpSuspended) {
      try {
        const userSnap = await executeWithRetry(() => userRef.once('value'));
        const existingUser = userSnap.val();
        if (existingUser) {
          outstandingDebts = await this.getOutstandingOtpTransactions(userId, existingUser.phone);
        }
      } catch (qErr) {
        console.warn(`[OTP Debt Query Warning] User ${userId}:`, qErr.message);
      }
    }

    // Build chronological recovery plan against incoming deposit amount
    let availableForRecovery = numCredit;
    const recoveryPlan = [];
    let plannedTotalDebtDeduction = 0;

    if (options.isDeposit && outstandingDebts.length > 0) {
      for (const item of outstandingDebts) {
        if (availableForRecovery <= 0) break;
        const toRecover = Math.min(item.unrecoveredAmount, availableForRecovery);
        if (toRecover > 0) {
          const remainingUnrec = Math.round((item.unrecoveredAmount - toRecover) * 100) / 100;
          recoveryPlan.push({
            item,
            recoveredThisTime: toRecover,
            remainingUnrecovered: remainingUnrec,
            isFullyRecovered: remainingUnrec <= 0
          });
          plannedTotalDebtDeduction = Math.round((plannedTotalDebtDeduction + toRecover) * 100) / 100;
          availableForRecovery = Math.round((availableForRecovery - toRecover) * 100) / 100;
        }
      }
    }

    let balanceBefore = 0;
    let balanceAfter = 0;
    let effectiveCredit = numCredit;
    let actualOtpDeducted = 0;

    const result = await executeWithRetry(() => userRef.transaction(currentUser => {
      if (!currentUser) return currentUser; // Abort if user does not exist
      balanceBefore = parseFloat(currentUser.walletBalance || 0);

      // Determine total debt to deduct
      let totalDebtToDeduct = plannedTotalDebtDeduction;

      // Fallback for legacy user.otpDebt / user.pendingOtpFee if individual records were not yet created
      if (totalDebtToDeduct === 0 && options.isDeposit && !otpSuspended) {
        const legacyDebt = parseFloat(currentUser.otpDebt || currentUser.pendingOtpFee || (currentUser.otpFeePending ? 20.00 : 0));
        if (legacyDebt > 0) {
          totalDebtToDeduct = Math.min(legacyDebt, numCredit);
        }
      }

      actualOtpDeducted = totalDebtToDeduct;
      effectiveCredit = Math.round((numCredit - totalDebtToDeduct) * 100) / 100;

      const newBal = Math.round((balanceBefore + effectiveCredit) * 100) / 100;
      const currentTotalDeposited = parseFloat(currentUser.totalDeposited || 0);

      // Update wallet balance and total deposited
      currentUser.walletBalance = newBal;
      currentUser.totalDeposited = Math.round((currentTotalDeposited + numCredit) * 100) / 100;

      // Update internal debt counters safely (invisible to customer, wallet never negative)
      const currentDebt = parseFloat(currentUser.otpDebt || currentUser.pendingOtpFee || (currentUser.otpFeePending ? 20.00 : 0));
      const remainingDebt = Math.max(0, Math.round((currentDebt - totalDebtToDeduct) * 100) / 100);
      currentUser.otpDebt = remainingDebt;
      currentUser.pendingOtpFee = remainingDebt;
      currentUser.otpFeePending = remainingDebt > 0;
      if (remainingDebt === 0) {
        currentUser.otpFeeDeducted = true;
        currentUser.otpFeeDeductedAt = new Date().toISOString();
        currentUser.otpFeeDeductionRef = options.txReference || null;
      }
      currentUser.updatedAt = new Date().toISOString();
      balanceAfter = newBal;
      return currentUser;
    }));

    if (!result.committed) {
      throw new Error(`Firebase atomic wallet transaction was not committed for user ${userId}`);
    }

    const updated = normalizeUserRecord(result.snapshot.val());

    // Record customer-visible debit transactions and update authoritative OTP records
    if (actualOtpDeducted > 0) {
      if (recoveryPlan.length > 0) {
        for (const plan of recoveryPlan) {
          try {
            const debitTxId = `TXN-DEBIT-OTP-${Date.now()}-${uuidv4().slice(0, 6)}`;
            const debitTx = {
              id: debitTxId,
              userId: updated.id,
              userFullName: updated.fullName,
              userEmail: updated.email,
              type: 'Debit', // STRICT REQUIREMENT: transaction type is Debit
              amount: plan.recoveredThisTime, // Amount actually deducted
              costPrice: Math.round((plan.recoveredThisTime * (9 / 20)) * 100) / 100,
              profit: Math.round((plan.recoveredThisTime * (11 / 20)) * 100) / 100,
              providerCost: Math.round((plan.recoveredThisTime * (9 / 20)) * 100) / 100,
              feeType: 'otp_debt_recovery',
              description: 'OTP Code', // STRICT REQUIREMENT: description is OTP Code
              depositReference: options.txReference || null,
              otpTxId: plan.item.id,
              status: 'Successful',
              createdAt: new Date().toISOString()
            };
            await this.createTransaction(debitTx);

            // Update authoritative OTP transaction record
            const priorRecovered = parseFloat(plan.item.recoveredAmount || 0);
            const currentTotalRecovered = Math.round((priorRecovered + plan.recoveredThisTime) * 100) / 100;
            await executeWithRetry(() => dbRef.child(`otpTransactions/${plan.item.dbKey}`).update(sanitizeForFirebase({
              userId: updated.id,
              userFullName: updated.fullName,
              userEmail: updated.email,
              deducted: plan.isFullyRecovered,
              recoveryStatus: plan.isFullyRecovered ? 'recovered' : 'partially_recovered',
              recoveredAmount: currentTotalRecovered,
              unrecoveredAmount: plan.remainingUnrecovered,
              recoveredAt: new Date().toISOString(),
              recoveryTxReference: options.txReference || null,
              walletDebitTxId: debitTxId,
              updatedAt: new Date().toISOString()
            })));
          } catch (itemErr) {
            console.error(`[OTP Debt Recovery Error] Item ${plan.item.id}:`, itemErr.message);
          }
        }
      } else {
        // Fallback for legacy user with debt but no individual records
        try {
          const debitTxId = `TXN-DEBIT-OTP-${Date.now()}-${uuidv4().slice(0, 6)}`;
          const debitTx = {
            id: debitTxId,
            userId: updated.id,
            userFullName: updated.fullName,
            userEmail: updated.email,
            type: 'Debit',
            amount: actualOtpDeducted,
            costPrice: Math.round((actualOtpDeducted * (9 / 20)) * 100) / 100,
            profit: Math.round((actualOtpDeducted * (11 / 20)) * 100) / 100,
            providerCost: Math.round((actualOtpDeducted * (9 / 20)) * 100) / 100,
            feeType: 'otp_debt_recovery',
            description: 'OTP Code',
            depositReference: options.txReference || null,
            status: 'Successful',
            createdAt: new Date().toISOString()
          };
          await this.createTransaction(debitTx);
          await this.markOtpDeductedForUser(updated.id, updated.phone, options.txReference, debitTxId);
        } catch (legacyErr) {
          console.error('[Legacy OTP Fee Record Warning]:', legacyErr.message);
        }
      }
    }

    return {
      user: updated,
      balanceBefore,
      balanceAfter: updated.walletBalance,
      effectiveCredit,
      otpDeducted: actualOtpDeducted
    };
  },

  /**
   * Atomically debit user wallet balance using Firebase Realtime Database transaction.
   * Prevents negative balance by strictly checking available funds before debit.
   */
  async atomicDebitUserWallet(userId, debitAmount) {
    if (!userId || isNaN(parseFloat(debitAmount)) || parseFloat(debitAmount) <= 0) {
      throw new Error('Valid userId and positive debitAmount required for atomic wallet debit');
    }
    ensureConnected();
    const numDebit = Math.round(parseFloat(debitAmount) * 100) / 100;
    const userRef = dbRef.child(`users/${userId}`);

    let balanceBefore = 0;
    let balanceAfter = 0;

    const result = await executeWithRetry(() => userRef.transaction(currentUser => {
      if (!currentUser) return currentUser; // Abort if user does not exist
      balanceBefore = parseFloat(currentUser.walletBalance || 0);
      if (balanceBefore < numDebit) {
        return; // Abort transaction to prevent negative balance
      }
      const newBal = Math.round((balanceBefore - numDebit) * 100) / 100;
      currentUser.walletBalance = newBal;
      currentUser.updatedAt = new Date().toISOString();
      balanceAfter = newBal;
      return currentUser;
    }));

    if (!result.committed) {
      return { success: false, reason: 'insufficient_balance', balanceBefore };
    }

    const updated = normalizeUserRecord(result.snapshot.val());
    return {
      success: true,
      user: updated,
      balanceBefore,
      balanceAfter: updated.walletBalance
    };
  },

  /**
   * Immediate Outstanding OTP Debt Recovery:
   * Checks whether the user has outstanding OTP debt.
   * If the user's wallet balance has sufficient funds, immediately deducts the ₦20 per outstanding OTP charge
   * without waiting for another wallet funding transaction.
   * Deducts in chronological order, starting with the oldest.
   * If balance is insufficient for a charge, does not deduct anything that cannot be covered, keeping debt internally.
   * Records customer-visible wallet debit transaction with description 'OTP Code' and type 'Debit'.
   * Uses atomic database transactions and per-user locking to prevent race conditions and duplicate deductions.
   */
  async atomicRecoverUserOtpDebt(userId) {
    if (!userId) return { success: false, recoveredCount: 0, totalDeducted: 0 };
    let isOtpSuspendedFn;
    try {
      isOtpSuspendedFn = require('./services/otpSuspension').isOtpSuspended;
    } catch (_) {}
    if (typeof isOtpSuspendedFn === 'function' && isOtpSuspendedFn()) {
      return { success: true, recoveredCount: 0, totalDeducted: 0, suspended: true };
    }
    ensureConnected();

    // Idempotency lock to prevent concurrent recovery executions for the same user
    if (!global.__otpRecoveryLocks) {
      global.__otpRecoveryLocks = new Set();
    }
    if (global.__otpRecoveryLocks.has(userId)) {
      return { success: true, recoveredCount: 0, totalDeducted: 0, locked: true };
    }
    global.__otpRecoveryLocks.add(userId);

    try {
      const userRef = dbRef.child(`users/${userId}`);
      const userSnap = await executeWithRetry(() => userRef.once('value'));
      const currentUser = userSnap.val();
      if (!currentUser) {
        return { success: false, reason: 'user_not_found' };
      }

      const currentBal = parseFloat(currentUser.walletBalance || 0);
      if (isNaN(currentBal) || currentBal <= 0) {
        return { success: true, recoveredCount: 0, totalDeducted: 0, balance: currentBal };
      }

      // Query outstanding OTP debt records in chronological order (oldest first)
      const outstandingDebts = await this.getOutstandingOtpTransactions(userId, currentUser.phone);

      // Prepare recovery plan: deduct ₦20 per outstanding charge only if sufficient funds exist
      let availableBalance = currentBal;
      const recoveryPlan = [];
      let totalPlannedDeduction = 0;

      if (outstandingDebts.length > 0) {
        for (const item of outstandingDebts) {
          const needed = parseFloat(item.unrecoveredAmount || 20.00);
          if (needed <= 0) continue;

          // Requirement 4: If wallet balance is insufficient, do not deduct anything that cannot be covered.
          if (availableBalance >= needed) {
            recoveryPlan.push({
              item,
              amountToDeduct: needed
            });
            availableBalance = Math.round((availableBalance - needed) * 100) / 100;
            totalPlannedDeduction = Math.round((totalPlannedDeduction + needed) * 100) / 100;
          } else {
            // Cannot cover this full charge; stop and keep remaining debt internally
            break;
          }
        }
      } else {
        // Fallback for legacy user.otpDebt if no individual records exist
        const legacyDebt = parseFloat(currentUser.otpDebt || currentUser.pendingOtpFee || 0);
        if (legacyDebt > 0 && currentBal >= 20.00) {
          let legacyAvail = currentBal;
          let remainingLegacy = legacyDebt;
          while (remainingLegacy >= 20.00 && legacyAvail >= 20.00) {
            recoveryPlan.push({
              item: { id: `LEGACY-OTP-${Date.now()}`, unrecoveredAmount: 20.00, customerCharge: 20.00 },
              amountToDeduct: 20.00,
              isLegacy: true
            });
            legacyAvail = Math.round((legacyAvail - 20.00) * 100) / 100;
            remainingLegacy = Math.round((remainingLegacy - 20.00) * 100) / 100;
            totalPlannedDeduction = Math.round((totalPlannedDeduction + 20.00) * 100) / 100;
          }
        }
      }

      if (recoveryPlan.length === 0 || totalPlannedDeduction <= 0) {
        return { success: true, recoveredCount: 0, totalDeducted: 0, balance: currentBal };
      }

      // Execute atomic deduction from wallet
      let balanceBefore = 0;
      let balanceAfter = 0;

      const result = await executeWithRetry(() => userRef.transaction(userInTx => {
        if (!userInTx) return userInTx;
        balanceBefore = parseFloat(userInTx.walletBalance || 0);

        // Double-check funds inside atomic transaction to prevent race conditions
        if (balanceBefore < totalPlannedDeduction) {
          return; // Abort transaction if balance changed concurrently and is insufficient
        }

        const newBal = Math.round((balanceBefore - totalPlannedDeduction) * 100) / 100;
        userInTx.walletBalance = newBal;

        // Decrement debt counters
        const currentDebt = parseFloat(userInTx.otpDebt || userInTx.pendingOtpFee || 0);
        const remainingDebt = Math.max(0, Math.round((currentDebt - totalPlannedDeduction) * 100) / 100);
        userInTx.otpDebt = remainingDebt;
        userInTx.pendingOtpFee = remainingDebt;
        userInTx.otpFeePending = remainingDebt > 0;
        if (remainingDebt === 0) {
          userInTx.otpFeeDeducted = true;
          userInTx.otpFeeDeductedAt = new Date().toISOString();
        }
        userInTx.updatedAt = new Date().toISOString();
        balanceAfter = newBal;
        return userInTx;
      }));

      if (!result.committed) {
        return { success: false, reason: 'concurrency_or_insufficient_funds', balance: currentBal };
      }

      const updated = normalizeUserRecord(result.snapshot.val());

      // Create ledger transactions and update authoritative OTP records
      for (const plan of recoveryPlan) {
        try {
          const debitTxId = `TXN-DEBIT-OTP-${Date.now()}-${uuidv4().slice(0, 6)}`;
          const debitTx = {
            id: debitTxId,
            userId: updated.id,
            userFullName: updated.fullName,
            userEmail: updated.email,
            type: 'Debit', // STRICT REQUIREMENT: Transaction type: Debit
            amount: plan.amountToDeduct, // STRICT REQUIREMENT: Amount: ₦20 per OTP
            profit: Math.round((plan.amountToDeduct * (11 / 20)) * 100) / 100,
            providerCost: Math.round((plan.amountToDeduct * (9 / 20)) * 100) / 100,
            feeType: 'otp_debt_recovery',
            description: 'OTP Code', // STRICT REQUIREMENT: Description: OTP Code
            otpTxId: plan.item.id || null,
            recoveryType: 'immediate_recovery',
            status: 'Successful',
            balanceBefore,
            balanceAfter,
            createdAt: new Date().toISOString()
          };
          await this.createTransaction(debitTx);

          if (!plan.isLegacy && plan.item.dbKey) {
            const priorRecovered = parseFloat(plan.item.recoveredAmount || 0);
            const newTotalRecovered = Math.round((priorRecovered + plan.amountToDeduct) * 100) / 100;
            const newUnrecovered = Math.max(0, Math.round((plan.item.unrecoveredAmount - plan.amountToDeduct) * 100) / 100);
            const isFullyRecovered = newUnrecovered === 0;

            await executeWithRetry(() => dbRef.child(`otpTransactions/${plan.item.dbKey}`).update(sanitizeForFirebase({
              userId: updated.id,
              userFullName: updated.fullName,
              userEmail: updated.email,
              deducted: isFullyRecovered,
              recoveryStatus: isFullyRecovered ? 'recovered' : 'partially_recovered',
              recoveredAmount: newTotalRecovered,
              unrecoveredAmount: newUnrecovered,
              recoveredAt: new Date().toISOString(),
              recoveryType: 'immediate_recovery',
              walletDebitTxId: debitTxId,
              updatedAt: new Date().toISOString()
            })));
          }
        } catch (itemErr) {
          console.error(`[Immediate OTP Recovery Error] Item ${plan.item.id}:`, itemErr.message);
        }
      }

      return {
        success: true,
        recoveredCount: recoveryPlan.length,
        totalDeducted: totalPlannedDeduction,
        balanceBefore,
        balanceAfter,
        user: updated
      };
    } finally {
      global.__otpRecoveryLocks.delete(userId);
    }
  },

  // ==========================================
  // TRANSACTIONS
  // ==========================================
  async createTransaction(tx) {
    ensureConnected();
    tx.createdAt = tx.createdAt || new Date().toISOString();
    const sanitized = sanitizeForFirebase(tx);
    await executeWithRetry(() => dbRef.child(`transactions/${tx.id}`).set(sanitized));
    return tx;
  },

  async getTransactionById(id) {
    if (!id) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child(`transactions/${id}`).once('value'));
    return snap.val();
  },

  async updateTransaction(id, updates) {
    if (!id) return null;
    ensureConnected();
    const sanitized = sanitizeForFirebase(updates);
    await executeWithRetry(() => dbRef.child(`transactions/${id}`).update(sanitized));
    const snap = await executeWithRetry(() => dbRef.child(`transactions/${id}`).once('value'));
    return snap.val();
  },

  async getTransactionByReference(ref) {
    if (!ref) return null;
    ensureConnected();
    const cleanRef = String(ref).trim();

    // 1. Fast direct lookup by transaction ID (covers 99%+ of Paystack & system references)
    try {
      const directSnap = await executeWithRetry(() => dbRef.child(`transactions/${cleanRef}`).once('value'));
      const directTx = directSnap.val();
      if (directTx && (
        directTx.id === cleanRef ||
        directTx.providerReference === cleanRef ||
        directTx.reference === cleanRef ||
        directTx.paystackReference === cleanRef
      )) {
        return directTx;
      }
    } catch (_) { }

    // 2. Fallback to scan if reference was stored under another internal ID or secondary key
    const snap = await executeWithRetry(() => dbRef.child('transactions').once('value'));
    const all = snap.val() || {};
    for (const key of Object.keys(all)) {
      const tx = all[key];
      if (tx && (
        tx.id === cleanRef ||
        tx.providerReference === cleanRef ||
        tx.reference === cleanRef ||
        tx.paystackReference === cleanRef ||
        tx.sessionId === cleanRef ||
        (tx.initiationTranRef && String(tx.initiationTranRef).trim() === cleanRef) ||
        (tx.settlementId && String(tx.settlementId).trim() === cleanRef)
      )) {
        return tx;
      }
    }
    return null;
  },

  async getUserTransactions(userId) {
    if (!userId) return [];
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('transactions').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .filter(tx => tx && tx.userId === userId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async getAllTransactions() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('transactions').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  // ==========================================
  // DEPOSITS
  // ==========================================
  async saveDeposit(dep) {
    ensureConnected();
    dep.createdAt = dep.createdAt || new Date().toISOString();
    const sanitized = sanitizeForFirebase(dep);
    await executeWithRetry(() => dbRef.child(`deposits/${dep.id}`).set(sanitized));
    return dep;
  },

  async updateDeposit(id, updates) {
    if (!id) return null;
    ensureConnected();
    const sanitized = sanitizeForFirebase(updates);
    await executeWithRetry(() => dbRef.child(`deposits/${id}`).update(sanitized));
    const snap = await executeWithRetry(() => dbRef.child(`deposits/${id}`).once('value'));
    return snap.val();
  },

  async getDepositByReference(ref) {
    if (!ref) return null;
    ensureConnected();
    const cleanRef = String(ref).trim();

    // 1. Fast direct lookup by standard keys
    try {
      const depSnap = await executeWithRetry(() => dbRef.child(`deposits/DEP-${cleanRef}`).once('value'));
      const depVal = depSnap.val();
      if (depVal) return depVal;

      const directSnap = await executeWithRetry(() => dbRef.child(`deposits/${cleanRef}`).once('value'));
      const directVal = directSnap.val();
      if (directVal) return directVal;
    } catch (_) { }

    // 2. Fallback scan if stored under custom key
    const snap = await executeWithRetry(() => dbRef.child('deposits').once('value'));
    const all = snap.val() || {};
    for (const key of Object.keys(all)) {
      const dep = all[key];
      if (dep && (dep.id === ref || dep.reference === ref || dep.providerReference === ref || dep.paystackReference === ref)) {
        return dep;
      }
    }
    return null;
  },

  // ==========================================
  // DATA PLANS
  // ==========================================
  async getAllDataPlans() {
    ensureConnected();
    const [plansSnap, deletedSnap] = await Promise.all([
      executeWithRetry(() => dbRef.child('dataPlans').once('value')),
      executeWithRetry(() => dbRef.child('deletedPlans').once('value'))
    ]);
    const fbPlans = plansSnap.val() || {};
    const deletedPlans = deletedSnap.val() || {};

    // Merge baseline default plans with Firebase overrides/customizations
    const merged = {};
    for (const [id, plan] of Object.entries(defaultDataPlans)) {
      if (plan && !deletedPlans[id]) {
        merged[id] = { ...plan };
      }
    }
    for (const [id, plan] of Object.entries(fbPlans)) {
      if (plan && !deletedPlans[id]) {
        merged[id] = { ...(merged[id] || {}), ...plan };
      }
    }

    return Object.values(merged).filter(p => p && p.id && !deletedPlans[p.id]);
  },

  async getDataPlanById(id) {
    if (!id) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child(`dataPlans/${id}`).once('value'));
    const plan = snap.val();
    if (plan) return plan;
    return defaultDataPlans[id] || null;
  },

  async saveAllDataPlans(plans) {
    ensureConnected();
    const sanitized = sanitizeForFirebase(plans);
    await executeWithRetry(() => dbRef.child('dataPlans').set(sanitized));
    return plans;
  },

  async updateDataPlan(id, updateData) {
    ensureConnected();
    const current = await this.getDataPlanById(id);
    if (!current) return null;
    const updated = { ...current, ...updateData };
    const sanitized = sanitizeForFirebase(updated);
    await executeWithRetry(() => dbRef.child(`dataPlans/${id}`).set(sanitized));
    return updated;
  },

  async addDataPlan(plan) {
    ensureConnected();
    if (!plan.id) {
      const net = (plan.network || 'NET').toLowerCase();
      const type = (plan.planType || 'PLAN').toLowerCase().replace(/[^a-z0-9]/g, '_');
      plan.id = `${net}_${type}_${plan.providerPlanId || Date.now()}`;
    }
    plan.createdAt = new Date().toISOString();
    plan.updatedAt = new Date().toISOString();
    const sanitized = sanitizeForFirebase(plan);
    await executeWithRetry(() => dbRef.child(`dataPlans/${plan.id}`).set(sanitized));
    await executeWithRetry(() => dbRef.child(`deletedPlans/${plan.id}`).remove());
    return plan;
  },

  async deleteDataPlan(id) {
    ensureConnected();
    const plan = await this.getDataPlanById(id);
    if (plan) {
      await executeWithRetry(() => dbRef.child(`dataPlans/${id}`).remove());
      await executeWithRetry(() => dbRef.child(`deletedPlans/${id}`).set(true));
      return plan;
    }
    return null;
  },

  async resetDataPlan(id) {
    ensureConnected();
    const defaultPlan = defaultDataPlans[id];
    if (defaultPlan) {
      const sanitized = sanitizeForFirebase(defaultPlan);
      await executeWithRetry(() => dbRef.child(`dataPlans/${id}`).set(sanitized));
      await executeWithRetry(() => dbRef.child(`deletedPlans/${id}`).remove());
      return defaultPlan;
    }
    return null;
  },

  // ==========================================
  // SUPPORT TICKETS
  // ==========================================
  async createSupportTicket(ticket) {
    ensureConnected();
    ticket.createdAt = new Date().toISOString();
    ticket.updatedAt = new Date().toISOString();
    const sanitized = sanitizeForFirebase(ticket);
    await executeWithRetry(() => dbRef.child(`supportTickets/${ticket.id}`).set(sanitized));
    return ticket;
  },

  async getSupportTicketById(id) {
    if (!id) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child(`supportTickets/${id}`).once('value'));
    return snap.val();
  },

  async getUserTickets(userId) {
    if (!userId) return [];
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('supportTickets').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .filter(t => t && t.userId === userId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async getAllSupportTickets() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('supportTickets').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async updateSupportTicket(id, updateData) {
    ensureConnected();
    const ticket = await this.getSupportTicketById(id);
    if (!ticket) return null;
    const updated = {
      ...ticket,
      ...updateData,
      updatedAt: new Date().toISOString()
    };
    const sanitized = sanitizeForFirebase(updated);
    await executeWithRetry(() => dbRef.child(`supportTickets/${id}`).set(sanitized));
    return updated;
  },

  // ==========================================
  // SUPPORT MESSAGES
  // ==========================================
  async addSupportMessage(msg) {
    ensureConnected();
    msg.createdAt = new Date().toISOString();
    const sanitized = sanitizeForFirebase(msg);
    await executeWithRetry(() => dbRef.child(`supportMessages/${msg.id}`).set(sanitized));
    return msg;
  },

  async getMessagesByTicketId(ticketId) {
    if (!ticketId) return [];
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('supportMessages').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .filter(m => m && m.ticketId === ticketId)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  },

  // ==========================================
  // AUDIT LOGS
  // ==========================================
  async addAuditLog(log) {
    ensureConnected();
    log.timestamp = new Date().toISOString();
    const sanitized = sanitizeForFirebase(log);
    await executeWithRetry(() => dbRef.child(`adminAuditLogs/${log.id}`).set(sanitized));
    return log;
  },

  async getAllAuditLogs() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('adminAuditLogs').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  },

  // ==========================================
  // SOCIAL LINKS
  // ==========================================
  async getAllSocialLinks() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('socialLinks').once('value'));
    const fbLinks = snap.val();
    const links = fbLinks && Object.keys(fbLinks).length > 0 ? fbLinks : defaultSocialLinks;
    return Object.values(links)
      .sort((a, b) => (parseInt(a.order, 10) || 99) - (parseInt(b.order, 10) || 99));
  },

  async getActiveSocialLinks() {
    const all = await this.getAllSocialLinks();
    return all.filter(s => s && s.enabled === true);
  },

  async getSocialLinkById(id) {
    if (!id) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child(`socialLinks/${id}`).once('value'));
    const val = snap.val();
    if (val) return val;
    return defaultSocialLinks[id] || null;
  },

  async saveSocialLink(link) {
    ensureConnected();
    if (!link.id) {
      const slug = (link.platform || 'social').toLowerCase().replace(/[^a-z0-9]/g, '_');
      link.id = `social_${slug}_${Date.now()}`;
    }
    link.updatedAt = new Date().toISOString();
    const sanitized = sanitizeForFirebase(link);
    await executeWithRetry(() => dbRef.child(`socialLinks/${link.id}`).set(sanitized));
    return link;
  },

  async deleteSocialLink(id) {
    ensureConnected();
    const existing = await this.getSocialLinkById(id);
    if (existing) {
      await executeWithRetry(() => dbRef.child(`socialLinks/${id}`).remove());
      return existing;
    }
    return null;
  },

  // ==========================================
  // EVENTS
  // ==========================================
  async createEvent(event) {
    ensureConnected();
    event.createdAt = event.createdAt || new Date().toISOString();
    event.updatedAt = new Date().toISOString();
    const sanitized = sanitizeForFirebase(event);
    await executeWithRetry(() => dbRef.child(`events/${event.id}`).set(sanitized));
    return event;
  },

  async getEventById(id) {
    if (!id) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child(`events/${id}`).once('value'));
    const directVal = snap.val();
    if (directVal) return directVal;

    // Fallback: search by case-insensitive id or slug
    const cleanId = id.toString().toLowerCase().trim();
    const allSnap = await executeWithRetry(() => dbRef.child('events').once('value'));
    const all = allSnap.val() || {};
    for (const key of Object.keys(all)) {
      const ev = all[key];
      if (ev) {
        if (ev.id && ev.id.toString().toLowerCase().trim() === cleanId) return ev;
        if (ev.slug && ev.slug.toString().toLowerCase().trim() === cleanId) return ev;
      }
    }
    return null;
  },

  async getEventBySlug(slug) {
    if (!slug) return null;
    ensureConnected();
    const cleanSlug = slug.toString().toLowerCase().trim();
    const snap = await executeWithRetry(() => dbRef.child('events').once('value'));
    const all = snap.val() || {};
    for (const key of Object.keys(all)) {
      const ev = all[key];
      if (ev) {
        if (ev.slug && ev.slug.toString().toLowerCase().trim() === cleanSlug) return ev;
        if (ev.id && ev.id.toString().toLowerCase().trim() === cleanSlug) return ev;
      }
    }
    if (all[slug]) return all[slug];
    return null;
  },

  async getAllEvents(options = {}) {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('events').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .filter(ev => ev && (options.includeDeleted ? true : !ev.isDeleted))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async getEventsByCreator(creatorId, options = {}) {
    if (!creatorId) return [];
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('events').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .filter(ev => ev && ev.creatorId === creatorId && (options.includeDeleted ? true : !ev.isDeleted))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async updateEvent(id, updateData) {
    ensureConnected();
    const ev = await this.getEventById(id);
    if (!ev) return null;
    const updated = {
      ...ev,
      ...updateData,
      updatedAt: new Date().toISOString()
    };
    const sanitized = sanitizeForFirebase(updated);
    await executeWithRetry(() => dbRef.child(`events/${id}`).set(sanitized));
    return updated;
  },

  async deleteEvent(id) {
    ensureConnected();
    const ev = await this.getEventById(id);
    if (ev) {
      await executeWithRetry(() => dbRef.child(`events/${id}`).remove());
      return ev;
    }
    return null;
  },

  // ==========================================
  // TICKETS
  // ==========================================
  async createTicket(ticket) {
    ensureConnected();
    ticket.createdAt = ticket.createdAt || new Date().toISOString();
    ticket.updatedAt = ticket.updatedAt || new Date().toISOString();
    const sanitized = sanitizeForFirebase(ticket);
    await executeWithRetry(() => dbRef.child(`tickets/${ticket.id}`).set(sanitized));
    return ticket;
  },

  async getTicketById(id) {
    if (!id) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child(`tickets/${id}`).once('value'));
    return snap.val();
  },

  async getTicketByQrToken(qrToken) {
    if (!qrToken) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('tickets').once('value'));
    const all = snap.val() || {};
    for (const key of Object.keys(all)) {
      const t = all[key];
      if (t && t.qrToken === qrToken) {
        return t;
      }
    }
    return null;
  },

  async getTicketsByEvent(eventId) {
    if (!eventId) return [];
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('tickets').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .filter(t => t && t.eventId === eventId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async getUserTickets(userId) {
    if (!userId) return [];
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('tickets').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .filter(t => t && t.buyerId === userId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async getAllTickets() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('tickets').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async updateTicket(id, updateData) {
    ensureConnected();
    const ticket = await this.getTicketById(id);
    if (!ticket) return null;
    const updated = {
      ...ticket,
      ...updateData,
      updatedAt: new Date().toISOString()
    };
    const sanitized = sanitizeForFirebase(updated);
    await executeWithRetry(() => dbRef.child(`tickets/${id}`).set(sanitized));
    return updated;
  },

  // ==========================================
  // EVENT CREATOR / ORGANIZER WALLET
  // ==========================================
  async getOrganizerWallet(userId) {
    if (!userId) return null;
    ensureConnected();
    // Verify against Firebase RTDB first to NEVER overwrite an existing wallet with balance 0
    const snap = await executeWithRetry(() => dbRef.child(`organizerWallets/${userId}`).once('value'));
    const existing = snap.val();
    if (existing) {
      return existing;
    }

    // Only if record does not exist in Firebase, initialize a new organizer wallet
    const newWallet = {
      userId,
      balance: 0.00,
      totalEarned: 0.00,
      totalWithdrawn: 0.00,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const sanitized = sanitizeForFirebase(newWallet);
    await executeWithRetry(() => dbRef.child(`organizerWallets/${userId}`).set(sanitized));
    return newWallet;
  },

  async saveOrganizerWallet(wallet) {
    ensureConnected();
    wallet.updatedAt = new Date().toISOString();
    const sanitized = sanitizeForFirebase(wallet);
    await executeWithRetry(() => dbRef.child(`organizerWallets/${wallet.userId}`).set(sanitized));
    return wallet;
  },

  async creditOrganizerWallet(userId, amount) {
    const wallet = await this.getOrganizerWallet(userId);
    const amt = parseFloat(amount || 0);
    wallet.balance = Math.round(((parseFloat(wallet.balance) || 0) + amt) * 100) / 100;
    wallet.totalEarned = Math.round(((parseFloat(wallet.totalEarned) || 0) + amt) * 100) / 100;
    return await this.saveOrganizerWallet(wallet);
  },

  async debitOrganizerWallet(userId, amount) {
    const wallet = await this.getOrganizerWallet(userId);
    const amt = parseFloat(amount || 0);
    wallet.balance = Math.round(((parseFloat(wallet.balance) || 0) - amt) * 100) / 100;
    wallet.totalWithdrawn = Math.round(((parseFloat(wallet.totalWithdrawn) || 0) + amt) * 100) / 100;
    return await this.saveOrganizerWallet(wallet);
  },

  // ==========================================
  // EVENT CREATOR WITHDRAWALS
  // ==========================================
  async createEventWithdrawal(wth) {
    ensureConnected();
    wth.createdAt = wth.createdAt || new Date().toISOString();
    wth.updatedAt = new Date().toISOString();
    const sanitized = sanitizeForFirebase(wth);
    await executeWithRetry(() => dbRef.child(`eventWithdrawals/${wth.id}`).set(sanitized));
    return wth;
  },

  async getEventWithdrawalById(id) {
    if (!id) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child(`eventWithdrawals/${id}`).once('value'));
    return snap.val();
  },

  async updateEventWithdrawal(id, updateData) {
    ensureConnected();
    const wth = await this.getEventWithdrawalById(id);
    if (!wth) return null;
    const updated = {
      ...wth,
      ...updateData,
      updatedAt: new Date().toISOString()
    };
    const sanitized = sanitizeForFirebase(updated);
    await executeWithRetry(() => dbRef.child(`eventWithdrawals/${id}`).set(sanitized));
    return updated;
  },

  async getAllEventWithdrawals() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('eventWithdrawals').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async getUserEventWithdrawals(userId) {
    if (!userId) return [];
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('eventWithdrawals').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .filter(w => w && w.userId === userId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  // ==========================================
  // SMS ALERTS REVENUE & AUDIT LEDGER
  // ==========================================
  async createSmsAlertRecord(record) {
    ensureConnected();
    record.createdAt = record.createdAt || new Date().toISOString();
    const sanitized = sanitizeForFirebase(record);
    await executeWithRetry(() => dbRef.child(`smsAlerts/${record.id}`).set(sanitized));
    return record;
  },

  async getAllSmsAlerts() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('smsAlerts').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async getUserSmsAlerts(userId) {
    if (!userId) return [];
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('smsAlerts').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .filter(s => s && s.userId === userId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  // ==========================================
  // CRYPTOCURRENCY SETTINGS & CONVERSIONS
  // ==========================================
  async getCryptoSettings() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('cryptoSettings').once('value'));
    const val = snap.val();

    const defaults = {
      usdNgnRate: 1500, // Exchange rate for calculating the fixed $1 fee in NGN
      customerRates: {
        'USDT': 1550,
        'USDC': 1550
      },
      feeUsd: 1.00,
      updatedAt: new Date().toISOString(),
      updatedBy: 'system'
    };

    if (!val) {
      return defaults;
    }

    return {
      usdNgnRate: parseFloat(val.usdNgnRate) || defaults.usdNgnRate,
      customerRates: val.customerRates || defaults.customerRates,
      feeUsd: 1.00, // Fixed $1 cryptocurrency conversion fee
      updatedAt: val.updatedAt || defaults.updatedAt,
      updatedBy: val.updatedBy || defaults.updatedBy
    };
  },

  async saveCryptoSettings(settings) {
    ensureConnected();
    const current = await this.getCryptoSettings();
    const updated = {
      ...current,
      ...settings,
      feeUsd: 1.00, // Always strictly $1
      updatedAt: new Date().toISOString()
    };
    const sanitized = sanitizeForFirebase(updated);
    await executeWithRetry(() => dbRef.child('cryptoSettings').set(sanitized));
    return updated;
  },

  // ==========================================
  // VIRTUAL ACCOUNT SUSPENSION SETTINGS
  // ==========================================
  async getVirtualAccountSettings() {
    ensureConnected();
    try {
      const snap = await executeWithRetry(() => dbRef.child('virtualAccountSettings').once('value'));
      const val = snap.val();
      const defaults = {
        suspended: true,
        noticeId: 'va_suspension_2026_11',
        suspendedAt: '2026-11-28T10:00:00.000Z',
        reason: 'Temporary platform-wide Strowallet virtual bank account suspension',
        updatedBy: 'system'
      };
      if (!val) return defaults;
      return {
        suspended: typeof val.suspended === 'boolean' ? val.suspended : true,
        noticeId: val.noticeId || defaults.noticeId,
        suspendedAt: val.suspendedAt || defaults.suspendedAt,
        reason: val.reason || defaults.reason,
        updatedAt: val.updatedAt || new Date().toISOString(),
        updatedBy: val.updatedBy || 'system'
      };
    } catch (err) {
      console.warn('[db.getVirtualAccountSettings Warning]:', err.message);
      return {
        suspended: true,
        noticeId: 'va_suspension_2026_11',
        suspendedAt: '2026-11-28T10:00:00.000Z',
        reason: 'Temporary platform-wide Strowallet virtual bank account suspension',
        updatedBy: 'system'
      };
    }
  },

  async saveVirtualAccountSettings(settings) {
    ensureConnected();
    const current = await this.getVirtualAccountSettings();
    const updated = {
      ...current,
      ...settings,
      updatedAt: new Date().toISOString()
    };
    const sanitized = sanitizeForFirebase(updated);
    await executeWithRetry(() => dbRef.child('virtualAccountSettings').set(sanitized));
    return updated;
  },

  async acknowledgeVirtualAccountSuspension(userId, noticeId = 'va_suspension_2026_11') {
    if (!userId) return false;
    ensureConnected();
    const userRef = dbRef.child(`users/${userId}`);
    const snap = await executeWithRetry(() => userRef.once('value'));
    const user = snap.val();
    if (!user) return false;
    user.vaSuspensionAcknowledged = true;
    user.vaSuspensionNoticeId = noticeId;
    user.vaSuspensionAcknowledgedAt = new Date().toISOString();
    await executeWithRetry(() => userRef.set(sanitizeForFirebase(user)));
    return true;
  },

  async saveCryptoAddress(record) {
    ensureConnected();
    if (!record.address) throw new Error('Crypto address required');
    record.createdAt = record.createdAt || new Date().toISOString();
    record.updatedAt = new Date().toISOString();
    const sanitized = sanitizeForFirebase(record);
    // Key by sanitized address
    const cleanKey = String(record.address).trim().replace(/[.#$/[\]]/g, '_');
    await executeWithRetry(() => dbRef.child(`cryptoAddresses/${cleanKey}`).set(sanitized));
    return record;
  },

  async getCryptoAddress(address) {
    if (!address) return null;
    ensureConnected();
    const cleanKey = String(address).trim().replace(/[.#$/[\]]/g, '_');
    const directSnap = await executeWithRetry(() => dbRef.child(`cryptoAddresses/${cleanKey}`).once('value'));
    const directVal = directSnap.val();
    if (directVal) return directVal;

    // Search all if sanitized key differed
    const snap = await executeWithRetry(() => dbRef.child('cryptoAddresses').once('value'));
    const all = snap.val() || {};
    for (const k of Object.keys(all)) {
      const item = all[k];
      if (item && item.address && item.address.toLowerCase() === address.trim().toLowerCase()) {
        return item;
      }
    }
    return null;
  },

  async getUserCryptoAddresses(userId) {
    if (!userId) return [];
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('cryptoAddresses').once('value'));
    const all = snap.val() || {};
    return Object.values(all).filter(a => a && a.userId === userId);
  },

  async saveCryptoConversion(conv) {
    ensureConnected();
    conv.createdAt = conv.createdAt || new Date().toISOString();
    conv.updatedAt = new Date().toISOString();
    const sanitized = sanitizeForFirebase(conv);
    await executeWithRetry(() => dbRef.child(`cryptoConversions/${conv.id}`).set(sanitized));
    return conv;
  },

  async getCryptoConversionById(id) {
    if (!id) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child(`cryptoConversions/${id}`).once('value'));
    return snap.val();
  },

  async getCryptoConversionByReference(ref) {
    if (!ref) return null;
    ensureConnected();
    const cleanRef = String(ref).trim().toLowerCase();
    const snap = await executeWithRetry(() => dbRef.child('cryptoConversions').once('value'));
    const all = snap.val() || {};
    for (const k of Object.keys(all)) {
      const c = all[k];
      if (c && (
        (c.id && c.id.toLowerCase() === cleanRef) ||
        (c.reference && c.reference.toLowerCase() === cleanRef) ||
        (c.providerReference && c.providerReference.toLowerCase() === cleanRef) ||
        (c.hash && c.hash.toLowerCase() === cleanRef) ||
        (c.providerId && c.providerId.toLowerCase() === cleanRef)
      )) {
        return c;
      }
    }
    return null;
  },

  async getAllCryptoConversions() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('cryptoConversions').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  async getUserCryptoConversions(userId) {
    if (!userId) return [];
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('cryptoConversions').once('value'));
    const all = snap.val() || {};
    return Object.values(all)
      .filter(c => c && c.userId === userId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  // ==========================================
  // DATABASE-LEVEL CRYPTO IDEMPOTENCY & LOCKING (Requirement 2)
  // Ensures each genuine blockchain deposit is credited exactly once.
  // Prevents concurrent race conditions and makes reconciliation recoverable.
  // ==========================================
  async reserveCryptoDeposit(idempotencyKey, depositDetails = {}) {
    if (!idempotencyKey) throw new Error('idempotencyKey is required for crypto reservation');
    ensureConnected();
    const cleanKey = String(idempotencyKey).trim().replace(/[.#$/[\]]/g, '_').toLowerCase();
    const nodeRef = dbRef.child(`cryptoDepositsProcessed/${cleanKey}`);

    let wasAlreadyCredited = false;
    let wasInProgress = false;
    let existingRecord = null;

    const result = await executeWithRetry(() => nodeRef.transaction(current => {
      if (current) {
        existingRecord = current;
        if (current.status === 'completed' || current.credited === true) {
          wasAlreadyCredited = true;
          return; // Abort transaction without modifying
        }
        // If in progress and updated within last 4 minutes, consider active lock
        const lastUpdated = new Date(current.updatedAt || current.reservedAt || 0).getTime();
        if (current.status === 'processing' && (Date.now() - lastUpdated) < 240000) {
          wasInProgress = true;
          return; // Abort transaction without modifying
        }
      }

      // Reserve node for atomic processing
      const now = new Date().toISOString();
      return {
        idempotencyKey: cleanKey,
        status: 'processing',
        credited: false,
        reservedAt: current?.reservedAt || now,
        updatedAt: now,
        ...depositDetails
      };
    }));

    if (wasAlreadyCredited) {
      return { reserved: false, alreadyCredited: true, record: existingRecord };
    }
    if (wasInProgress) {
      return { reserved: false, inProgress: true, record: existingRecord };
    }
    if (!result.committed) {
      // Transaction aborted or failed to commit
      return { reserved: false, error: 'Database transaction could not be committed' };
    }

    return {
      reserved: true,
      key: cleanKey,
      record: result.snapshot ? result.snapshot.val() : null
    };
  },

  async completeCryptoDeposit(idempotencyKey, completionData = {}) {
    if (!idempotencyKey) return;
    ensureConnected();
    const cleanKey = String(idempotencyKey).trim().replace(/[.#$/[\]]/g, '_').toLowerCase();
    const now = new Date().toISOString();
    const sanitized = sanitizeForFirebase({
      status: 'completed',
      credited: true,
      completedAt: now,
      updatedAt: now,
      ...completionData
    });
    await executeWithRetry(() => dbRef.child(`cryptoDepositsProcessed/${cleanKey}`).update(sanitized));
  },

  async getCryptoDepositReservation(idempotencyKey) {
    if (!idempotencyKey) return null;
    ensureConnected();
    const cleanKey = String(idempotencyKey).trim().replace(/[.#$/[\]]/g, '_').toLowerCase();
    const snap = await executeWithRetry(() => dbRef.child(`cryptoDepositsProcessed/${cleanKey}`).once('value'));
    return snap.val();
  },

  // ==========================================
  // OTP STORAGE, REGISTRATION & PROFIT AUDITING (Requirements 1, 3, 4, 5, 7)
  // ==========================================
  async saveOtpRecord(otpRecord) {
    if (!otpRecord.phone || !otpRecord.purpose) throw new Error('Phone and purpose required for OTP record');
    ensureConnected();
    const cleanPhone = String(otpRecord.phone).trim().replace(/[^\d]/g, '');
    const cleanKey = `${cleanPhone}_${otpRecord.purpose.toLowerCase()}`.replace(/[.#$/[\]]/g, '_');
    const sanitized = sanitizeForFirebase({
      ...otpRecord,
      phone: cleanPhone,
      updatedAt: new Date().toISOString()
    });
    await executeWithRetry(() => dbRef.child(`otps/${cleanKey}`).set(sanitized));
    return sanitized;
  },

  async getOtpRecord(phone, purpose) {
    if (!phone || !purpose) return null;
    ensureConnected();
    const cleanPhone = String(phone).trim().replace(/[^\d]/g, '');
    const cleanKey = `${cleanPhone}_${purpose.toLowerCase()}`.replace(/[.#$/[\]]/g, '_');
    const snap = await executeWithRetry(() => dbRef.child(`otps/${cleanKey}`).once('value'));
    return snap.val();
  },

  async updateOtpRecord(phone, purpose, updates) {
    if (!phone || !purpose) return;
    ensureConnected();
    const cleanPhone = String(phone).trim().replace(/[^\d]/g, '');
    const cleanKey = `${cleanPhone}_${purpose.toLowerCase()}`.replace(/[.#$/[\]]/g, '_');
    const sanitized = sanitizeForFirebase({
      ...updates,
      updatedAt: new Date().toISOString()
    });
    await executeWithRetry(() => dbRef.child(`otps/${cleanKey}`).update(sanitized));
  },

  async deleteOtpRecord(phone, purpose) {
    if (!phone || !purpose) return;
    ensureConnected();
    const cleanPhone = String(phone).trim().replace(/[^\d]/g, '');
    const cleanKey = `${cleanPhone}_${purpose.toLowerCase()}`.replace(/[.#$/[\]]/g, '_');
    await executeWithRetry(() => dbRef.child(`otps/${cleanKey}`).remove());
  },

  async savePendingRegistration(regId, data) {
    if (!regId) throw new Error('regId required for pending registration');
    ensureConnected();
    const sanitized = sanitizeForFirebase({
      ...data,
      id: regId,
      createdAt: data.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    await executeWithRetry(() => dbRef.child(`pendingRegistrations/${regId}`).set(sanitized));
    return sanitized;
  },

  async getPendingRegistration(regId) {
    if (!regId) return null;
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child(`pendingRegistrations/${regId}`).once('value'));
    return snap.val();
  },

  async deletePendingRegistration(regId) {
    if (!regId) return;
    ensureConnected();
    await executeWithRetry(() => dbRef.child(`pendingRegistrations/${regId}`).remove());
  },

  async saveOtpTransaction(txn) {
    if (!txn.id) throw new Error('Transaction ID required for OTP transaction');
    ensureConnected();
    const sanitized = sanitizeForFirebase({
      ...txn,
      createdAt: txn.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    await executeWithRetry(() => dbRef.child(`otpTransactions/${txn.id}`).set(sanitized));
    return sanitized;
  },

  async getAllOtpTransactions() {
    ensureConnected();
    const snap = await executeWithRetry(() => dbRef.child('otpTransactions').once('value'));
    const all = snap.val() || {};
    return Object.values(all).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  },

  /**
   * Query outstanding OTP debts for a customer in chronological order (oldest first).
   * Matches either by verified userId or by normalized phone number.
   * Only includes delivered OTPs that have not yet been fully recovered.
   */
  async getOutstandingOtpTransactions(userId, phone) {
    ensureConnected();
    const cleanPhone = phone ? String(phone).trim().replace(/[^\d]/g, '') : null;
    const snap = await executeWithRetry(() => dbRef.child('otpTransactions').once('value'));
    const all = snap.val() || {};
    const outstanding = [];

    for (const [key, txn] of Object.entries(all)) {
      if (!txn) continue;

      // Must be confirmed delivered
      const isDelivered = txn.status === 'delivered' || txn.status === 'sent' || txn.status === 'Successful' || txn.status === 'success';
      if (!isDelivered) continue;

      // Match user ID or clean phone
      const matchesUser = userId && txn.userId === userId;
      const matchesPhone = cleanPhone && String(txn.phone || '').replace(/[^\d]/g, '') === cleanPhone;
      if (!matchesUser && !matchesPhone) continue;

      let unrec = txn.unrecoveredAmount !== undefined
        ? parseFloat(txn.unrecoveredAmount)
        : (txn.deducted === true ? 0 : parseFloat(txn.customerCharge || 20.00));

      if (isNaN(unrec)) unrec = 0;

      if (unrec > 0) {
        outstanding.push({
          ...txn,
          dbKey: key,
          unrecoveredAmount: Math.round(unrec * 100) / 100,
          customerCharge: parseFloat(txn.customerCharge || 20.00),
          recoveredAmount: parseFloat(txn.recoveredAmount || 0)
        });
      }
    }

    // Sort chronologically ascending: oldest first (Requirement 3)
    outstanding.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
    return outstanding;
  },

  /**
   * Link pending registration OTP transactions to a newly verified user ID.
   * Returns total outstanding debt attached to the user.
   */
  async linkPendingRegistrationOtpToUser(phone, userId) {
    if (!phone || !userId) return 0;
    ensureConnected();
    const cleanPhone = String(phone).trim().replace(/[^\d]/g, '');
    const snap = await executeWithRetry(() => dbRef.child('otpTransactions').once('value'));
    const all = snap.val() || {};
    let totalPendingDebt = 0;

    for (const [key, txn] of Object.entries(all)) {
      if (!txn) continue;
      const matchesPhone = cleanPhone && String(txn.phone || '').replace(/[^\d]/g, '') === cleanPhone;
      if (matchesPhone) {
        const unrec = txn.unrecoveredAmount !== undefined
          ? parseFloat(txn.unrecoveredAmount)
          : (txn.deducted === true ? 0 : parseFloat(txn.customerCharge || 20.00));

        if (unrec > 0) {
          totalPendingDebt += unrec;
        }

        // Link userId to this transaction record
        if (txn.userId !== userId) {
          await executeWithRetry(() => dbRef.child(`otpTransactions/${key}`).update({
            userId,
            updatedAt: new Date().toISOString()
          }));
        }
      }
    }

    return Math.round(totalPendingDebt * 100) / 100;
  },

  async markOtpDeductedForUser(userId, phone, depositRef, walletDebitTxId) {
    ensureConnected();
    const cleanPhone = String(phone || '').trim().replace(/[^\d]/g, '');
    const snap = await executeWithRetry(() => dbRef.child('otpTransactions').once('value'));
    const all = snap.val() || {};

    for (const [key, txn] of Object.entries(all)) {
      if (!txn) continue;
      const matchesUser = userId && txn.userId === userId;
      const matchesPhone = cleanPhone && String(txn.phone || '').replace(/[^\d]/g, '') === cleanPhone;
      if ((matchesUser || matchesPhone) && txn.deducted !== true) {
        const charge = parseFloat(txn.customerCharge || 20.00);
        await executeWithRetry(() => dbRef.child(`otpTransactions/${key}`).update({
          deducted: true,
          recoveryStatus: 'recovered',
          recoveredAmount: charge,
          unrecoveredAmount: 0.00,
          recoveredAt: new Date().toISOString(),
          recoveryTxReference: depositRef || null,
          walletDebitTxId: walletDebitTxId || null,
          updatedAt: new Date().toISOString()
        }));
        break; // Only deduct the earliest qualifying pending OTP fee
      }
    }
  },

  /**
   * Immediate Outstanding OTP Debt Recovery Engine (₦20 Automatic Wallet Debit).
   * Checks whether a user has outstanding OTP debt and sufficient wallet balance.
   * If wallet balance is sufficient, immediately deducts ₦20 per outstanding charge
   * in chronological order (oldest first) without waiting for another wallet funding transaction.
   * If wallet balance is insufficient, does not deduct anything that cannot be covered.
   * Creates customer-visible wallet debit transaction(s) with description 'OTP Code' and type 'Debit'.
   * Fully idempotent, atomic, and prevents race conditions and negative balances.
   */
  async recoverOutstandingOtpDebtImmediately(userId) {
    if (!userId) return { recovered: 0 };
    let isOtpSuspendedFn;
    try {
      isOtpSuspendedFn = require('./services/otpSuspension').isOtpSuspended;
    } catch (_) {}
    if (typeof isOtpSuspendedFn === 'function' && isOtpSuspendedFn()) {
      return { recovered: 0, suspended: true };
    }
    ensureConnected();

    return await withImmediateRecoveryLock(userId, async () => {
      // 1. Fetch fresh user record
      const user = await this.getUserById(userId);
      if (!user) return { recovered: 0 };

      let currentBal = parseFloat(user.walletBalance || 0);
      if (currentBal <= 0) {
        return { recovered: 0, reason: 'zero_balance' };
      }

      // 2. Query outstanding OTP transactions for this user in chronological order (oldest first)
      const outstanding = await this.getOutstandingOtpTransactions(userId, user.phone);

      // Check legacy debt counter on user if no individual records exist
      const legacyDebt = parseFloat(user.otpDebt || user.pendingOtpFee || (user.otpFeePending ? 20.00 : 0));

      if (outstanding.length === 0 && legacyDebt <= 0) {
        return { recovered: 0, reason: 'no_debt' };
      }

      // 3. Determine which charges can be covered by available balance (oldest first)
      // Requirement 4: If wallet balance is insufficient, do not deduct anything that cannot be covered.
      // Wallet balance must NEVER become negative.
      const itemsToDeduct = [];
      let runningBal = currentBal;

      if (outstanding.length > 0) {
        for (const item of outstanding) {
          const needed = item.unrecoveredAmount;
          if (needed <= 0) continue;

          // Check if available running balance can fully cover this charge
          if (runningBal >= needed) {
            itemsToDeduct.push({
              item,
              amount: needed
            });
            runningBal = Math.round((runningBal - needed) * 100) / 100;
          } else {
            // Cannot cover this charge without making wallet balance negative.
            // Requirement 4: Stop and keep remaining debt internally.
            break;
          }
        }
      } else if (legacyDebt > 0) {
        // Fallback for legacy user with debt counter but no itemized records
        const canCoverCount = Math.floor(Math.min(legacyDebt, currentBal) / 20.00);
        for (let i = 0; i < canCoverCount; i++) {
          itemsToDeduct.push({
            isLegacy: true,
            amount: 20.00
          });
          runningBal = Math.round((runningBal - 20.00) * 100) / 100;
        }
      }

      if (itemsToDeduct.length === 0) {
        return {
          recovered: 0,
          reason: 'insufficient_balance_to_cover_charge',
          walletBalance: currentBal
        };
      }

      const totalToDeduct = Math.round(itemsToDeduct.reduce((sum, i) => sum + i.amount, 0) * 100) / 100;

      // 4. Atomically deduct totalToDeduct from user's wallet balance using Firebase RTDB transaction
      const userRef = dbRef.child(`users/${userId}`);
      let balanceBefore = 0;
      let balanceAfter = 0;

      const txResult = await executeWithRetry(() => userRef.transaction(currentUser => {
        if (!currentUser) return currentUser;
        balanceBefore = parseFloat(currentUser.walletBalance || 0);

        // Atomic check: wallet balance must strictly cover totalToDeduct
        if (balanceBefore < totalToDeduct) {
          return; // Abort transaction to prevent negative balance!
        }

        const newBal = Math.round((balanceBefore - totalToDeduct) * 100) / 100;
        currentUser.walletBalance = newBal;

        // Update internal debt counters safely (invisible to customer)
        const curDebt = parseFloat(currentUser.otpDebt || currentUser.pendingOtpFee || 0);
        const remDebt = Math.max(0, Math.round((curDebt - totalToDeduct) * 100) / 100);
        currentUser.otpDebt = remDebt;
        currentUser.pendingOtpFee = remDebt;
        currentUser.otpFeePending = remDebt > 0;
        if (remDebt === 0) {
          currentUser.otpFeeDeducted = true;
          currentUser.otpFeeDeductedAt = new Date().toISOString();
        }
        currentUser.updatedAt = new Date().toISOString();
        balanceAfter = newBal;
        return currentUser;
      }));

      if (!txResult.committed) {
        return {
          recovered: 0,
          reason: 'aborted_insufficient_or_concurrent'
        };
      }

      const updatedUser = normalizeUserRecord(txResult.snapshot.val());
      const recoveredTransactions = [];

      // 5. For each successfully recovered charge, create customer debit transaction and update OTP record
      for (const entry of itemsToDeduct) {
        const debitTxId = `TXN-DEBIT-OTP-${Date.now()}-${uuidv4().slice(0, 6)}`;
        const debitTx = {
          id: debitTxId,
          userId: updatedUser.id,
          userFullName: updatedUser.fullName,
          userEmail: updatedUser.email,
          type: 'Debit', // STRICT REQUIREMENT: transaction type is Debit
          amount: entry.amount, // ₦20 per OTP
          costPrice: Math.round((entry.amount * (9 / 20)) * 100) / 100,
          profit: Math.round((entry.amount * (11 / 20)) * 100) / 100,
          providerCost: Math.round((entry.amount * (9 / 20)) * 100) / 100,
          feeType: 'immediate_otp_recovery',
          description: 'OTP Code', // STRICT REQUIREMENT: description is 'OTP Code'
          otpTxId: entry.item?.id || null,
          status: 'Successful',
          createdAt: new Date().toISOString()
        };

        try {
          await this.createTransaction(debitTx);
          recoveredTransactions.push(debitTx);
        } catch (txErr) {
          console.error('[Immediate OTP Debt Recovery Tx Error]:', txErr.message);
        }

        // Update authoritative OTP record in RTDB
        if (entry.item && entry.item.dbKey) {
          try {
            const priorRecovered = parseFloat(entry.item.recoveredAmount || 0);
            const totalRec = Math.round((priorRecovered + entry.amount) * 100) / 100;
            await executeWithRetry(() => dbRef.child(`otpTransactions/${entry.item.dbKey}`).update(sanitizeForFirebase({
              userId: updatedUser.id,
              userFullName: updatedUser.fullName,
              userEmail: updatedUser.email,
              deducted: true,
              recoveryStatus: 'recovered',
              recoveredAmount: totalRec,
              unrecoveredAmount: 0.00,
              recoveredAt: new Date().toISOString(),
              recoveryTxReference: 'immediate_wallet_sync',
              walletDebitTxId: debitTxId,
              updatedAt: new Date().toISOString()
            })));
          } catch (itemErr) {
            console.error(`[Immediate OTP Debt Update Error] Key ${entry.item.dbKey}:`, itemErr.message);
          }
        } else if (entry.isLegacy) {
          try {
            await this.markOtpDeductedForUser(updatedUser.id, updatedUser.phone, 'immediate_wallet_sync', debitTxId);
          } catch (legErr) {
            console.error('[Immediate Legacy OTP Deduct Error]:', legErr.message);
          }
        }
      }

      return {
        recovered: totalToDeduct,
        recoveredCount: itemsToDeduct.length,
        balanceBefore,
        balanceAfter: updatedUser.walletBalance,
        transactions: recoveredTransactions
      };
    });
  }
};

db.normalizePhoneNumber = normalizePhoneNumber;
db.executeWithRetry = executeWithRetry;
db.ensureConnected = ensureConnected;
db.getDbRef = () => {
  ensureConnected();
  return dbRef;
};
db.sanitizeForFirebase = sanitizeForFirebase;

module.exports = db;

