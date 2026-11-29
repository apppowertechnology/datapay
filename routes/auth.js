const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { verifyAccount, createSterlingVirtualAccount } = require('../services/strowallet');
const { authenticateToken } = require('../middleware/auth');
const otpService = require('../services/otpService');
const referralService = require('../services/referralService');
const { isOtpSuspended } = require('../services/otpSuspension');

const JWT_SECRET = process.env.JWT_SECRET || 'strictwallet_jwt_secret_production_ready_key_2026_!98#x';

function normalizePhoneNumber(phone) {
  if (typeof db.normalizePhoneNumber === 'function') {
    return db.normalizePhoneNumber(phone);
  }
  if (!phone) return '';
  let cleaned = String(phone).replace(/[^\d+]/g, '');
  if (cleaned.startsWith('+234')) {
    cleaned = '0' + cleaned.slice(4);
  } else if (cleaned.startsWith('234') && cleaned.length === 13) {
    cleaned = '0' + cleaned.slice(3);
  }
  return cleaned;
}

// Customer Privacy: Strip internal OTP debt fields from any customer-facing user payload (Requirement 6)
function stripInternalDebtFields(userObj) {
  if (!userObj || typeof userObj !== 'object') return userObj;
  const copy = { ...userObj };
  delete copy.otpDebt;
  delete copy.pendingOtpFee;
  delete copy.otpFeePending;
  delete copy.otpFeeDeducted;
  delete copy.otpFeeDeductedAt;
  delete copy.otpFeeDeductionRef;
  return copy;
}

// Password Strength Validator
function validateStrongPassword(password) {
  if (!password || password.length < 8) return false;
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const hasSpecial = /[!@#$%^&*(),.?":{}|<>]/.test(password);
  return hasUpper && hasLower && hasNumber && hasSpecial;
}

// 1. USER REGISTRATION - INITIATE & SEND OTP
router.post('/register', async (req, res) => {
  try {
    const { firstName, lastName, fullName, email, phone, password, confirmPassword, nextOfKin, referralCode, ref } = req.body;

    const trimmedFirstName = (firstName || '').trim();
    const trimmedLastName = (lastName || '').trim();

    let finalFirstName = trimmedFirstName;
    let finalLastName = trimmedLastName;

    // Graceful fallback for legacy callers that might pass fullName
    if ((!finalFirstName || !finalLastName) && fullName) {
      const parts = fullName.trim().split(/\s+/);
      if (!finalFirstName) finalFirstName = parts[0] || '';
      if (!finalLastName) finalLastName = parts.slice(1).join(' ') || '';
    }

    // Validation
    if (!finalFirstName) {
      return res.status(400).json({ success: false, message: 'First Name is required.' });
    }

    if (!finalLastName) {
      return res.status(400).json({ success: false, message: 'Last Name is required.' });
    }

    if (!email || !phone || !password || !confirmPassword || !nextOfKin) {
      return res.status(400).json({ success: false, message: 'All registration fields are required.' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const cleanEmail = email.trim().toLowerCase();
    if (!emailRegex.test(cleanEmail)) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
    }

    const cleanPhone = normalizePhoneNumber(phone);
    if (!cleanPhone || cleanPhone.length < 10) {
      return res.status(400).json({ success: false, message: 'Please provide a valid phone number.' });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Passwords do not match.' });
    }

    if (!validateStrongPassword(password)) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 8 characters and include uppercase, lowercase, number, and special character.'
      });
    }

    // Optional Referral Code Validation & Resolution
    let referrerUser = null;
    const rawReferralCode = (referralCode || ref || '').toString().trim().toUpperCase();
    if (rawReferralCode) {
      referrerUser = await referralService.getUserByReferralCode(rawReferralCode);
      if (referrerUser) {
        // Anti-fraud: prevent self-referral
        if (referrerUser.email && referrerUser.email.toLowerCase() === cleanEmail) {
          return res.status(400).json({ success: false, message: 'You cannot use your own referral code.' });
        }
        if (referrerUser.phone && normalizePhoneNumber(referrerUser.phone) === cleanPhone) {
          return res.status(400).json({ success: false, message: 'You cannot use your own referral code.' });
        }
      }
    }

    // Check if user already exists by email
    const existingUser = await db.getUserByEmail(cleanEmail);
    if (existingUser) {
      return res.status(400).json({ success: false, message: 'An account with this email address already exists.' });
    }

    // Check if user already exists by phone
    const existingPhone = await db.getUserByPhone(cleanPhone);
    if (existingPhone) {
      return res.status(400).json({ success: false, message: 'An account with this phone number already exists.' });
    }

    // -------------------------------------------------------------
    // TEMPORARY OTP SUSPENSION: DIRECT REGISTRATION WITHOUT OTP
    // -------------------------------------------------------------
    if (isOtpSuspended()) {
      const salt = await bcrypt.genSalt(10);
      const passwordHash = await bcrypt.hash(password, salt);
      const nextOfKinAnswer = nextOfKin.trim().toLowerCase();
      const finalFullName = `${finalFirstName} ${finalLastName}`.trim();

      const userId = `usr_${uuidv4().replace(/-/g, '').slice(0, 12)}`;
      const myReferralCode = referralService.generateRandomCode();

      // Zero OTP debt during suspension period (Requirement 3: no ₦20 charge, no debt created)
      const newUser = {
        id: userId,
        firstName: finalFirstName,
        lastName: finalLastName,
        fullName: finalFullName,
        nameDetailsUpdated: true,
        rawHasSeparateNames: true,
        email: cleanEmail,
        phone: cleanPhone,
        passwordHash,
        nextOfKin: nextOfKin.trim(),
        nextOfKinAnswer,
        transactionPinHash: null,
        role: 'user',
        status: 'active',
        walletBalance: 0.00,
        totalDeposited: 0.00,
        totalAirtimeSpent: 0.00,
        totalDataSpent: 0.00,
        otpDebt: 0.00,
        pendingOtpFee: 0.00,
        otpFeePending: false,
        otpFeeDeducted: false,
        referralCode: myReferralCode,
        referredBy: referrerUser ? referrerUser.id : null,
        referralCodeUsed: referrerUser ? (referrerUser.referralCode || rawReferralCode) : (rawReferralCode || null),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      // Save to Firebase Realtime Database
      await db.saveUser(newUser);

      // Confirm persistent write
      const verifiedUser = await db.getUserById(newUser.id);
      if (!verifiedUser || !verifiedUser.id || verifiedUser.email !== cleanEmail) {
        const dbErr = new Error(`Firebase persistence confirmation failed for user ${newUser.id} (${cleanEmail})`);
        dbErr.isDbError = true;
        throw dbErr;
      }

      // Index referral code in referralCodes
      try {
        const dbRef = db.getDbRef ? db.getDbRef() : null;
        if (dbRef && myReferralCode) {
          await db.executeWithRetry(() => dbRef.child(`referralCodes/${myReferralCode}`).set(verifiedUser.id));
        }
      } catch (codeIndexErr) {
        console.warn('[Register] Referral code index warning:', codeIndexErr.message);
      }

      // Record referral & check reward if referred
      if (referrerUser && referrerUser.id) {
        try {
          await referralService.recordNewReferral({
            referrerId: referrerUser.id,
            referredUserId: verifiedUser.id,
            referredUserFullName: verifiedUser.fullName,
            referredUserPhone: verifiedUser.phone,
            referredUserEmail: verifiedUser.email,
            referralCode: referrerUser.referralCode || rawReferralCode,
            ip: req.ip || req.headers['x-forwarded-for'] || ''
          });
          await referralService.checkAndCreditReferralReward(referrerUser.id);
        } catch (refRecordErr) {
          console.warn('[Register] Referral record warning:', refRecordErr.message);
        }
      }

      // Virtual Account creation (Respects virtual account suspension)
      const { isVirtualAccountSuspended } = require('../services/virtualAccountSuspension');
      const isVaSuspended = isVirtualAccountSuspended();
      if (!verifiedUser.virtualAccountNumber && !isVaSuspended) {
        try {
          const vaResult = await createSterlingVirtualAccount({
            firstName: verifiedUser.firstName,
            lastName: verifiedUser.lastName,
            accountName: verifiedUser.fullName,
            email: verifiedUser.email,
            phone: verifiedUser.phone
          });
          if (vaResult && vaResult.success && vaResult.accountNumber) {
            verifiedUser.virtualBankName = 'Sterling Bank';
            verifiedUser.virtualAccountNumber = vaResult.accountNumber;
            verifiedUser.virtualAccountName = vaResult.accountName || verifiedUser.fullName;
            verifiedUser.virtualAccountCreatedAt = new Date().toISOString();
            verifiedUser.virtualAccountProvider = 'strowallet';
            await db.saveUser(verifiedUser);
            console.info(`[Auth Register] Sterling Bank virtual account assigned to user ${verifiedUser.id}: ${vaResult.accountNumber}`);
          }
        } catch (vaErr) {
          console.warn('[Auth Register] Strowallet virtual account creation error during signup:', vaErr.message);
        }
      }

      // Generate JWT token for immediate auto-login
      const token = jwt.sign(
        { id: verifiedUser.id, email: verifiedUser.email, role: verifiedUser.role },
        JWT_SECRET,
        { expiresIn: '30d' }
      );

      const { passwordHash: _, nextOfKinAnswer: __, ...safeUser } = verifiedUser;

      return res.status(201).json({
        success: true,
        requiresOtp: false,
        message: 'Account registered successfully! Welcome to STRICTWALLET.',
        token,
        user: stripInternalDebtFields(safeUser)
      });
    }

    // Send 5-digit registration OTP via Strowallet SMS
    // Note: User is NOT created in DB and NOT charged any fee during signup.
    const otpResult = await otpService.sendRegistrationOtp({
      phone: cleanPhone,
      ip: req.ip || req.headers['x-forwarded-for'] || ''
    });

    if (!otpResult.success) {
      return res.status(400).json({
        success: false,
        message: otpResult.message || 'Unable to send SMS verification code. Please try again.'
      });
    }

    // Hash password & nextOfKin
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);
    const nextOfKinAnswer = nextOfKin.trim().toLowerCase();
    const finalFullName = `${finalFirstName} ${finalLastName}`.trim();

    // Store pending registration temporarily (expires in 10 minutes)
    const regId = `reg_${uuidv4().replace(/-/g, '').slice(0, 16)}`;
    const pendingData = {
      regId,
      firstName: finalFirstName,
      lastName: finalLastName,
      fullName: finalFullName,
      email: cleanEmail,
      phone: cleanPhone,
      passwordHash,
      nextOfKin: nextOfKin.trim(),
      nextOfKinAnswer,
      referrerId: referrerUser ? referrerUser.id : null,
      referralCode: referrerUser ? (referrerUser.referralCode || rawReferralCode) : (rawReferralCode || null),
      expiresAt: Date.now() + 10 * 60 * 1000,
      createdAt: new Date().toISOString()
    };

    await db.savePendingRegistration(regId, pendingData);

    return res.status(200).json({
      success: true,
      requiresOtp: true,
      regId,
      phone: cleanPhone,
      maskedPhone: otpResult.maskedPhone,
      message: 'A 5-digit verification code has been sent to your phone number. Please enter it to complete registration.'
    });
  } catch (error) {
    console.error('[Registration Error]:', error);
    if (error.isDbError || (error.message && (error.message.includes('Firebase') || error.message.includes('Database connection') || error.message.includes('persistence')))) {
      return res.status(503).json({
        success: false,
        message: 'Database service is temporarily unavailable. Your account was not registered. Please try again shortly.'
      });
    }
    return res.status(500).json({ success: false, message: 'Server error occurred during registration. Please try again.' });
  }
});

// 1b. USER REGISTRATION - VERIFY OTP & CREATE ACCOUNT
router.post('/register-verify-otp', async (req, res) => {
  try {
    const { regId, otp } = req.body;

    if (!regId || !otp) {
      return res.status(400).json({ success: false, message: 'Registration ID and 5-digit verification code are required.' });
    }

    const pending = await db.getPendingRegistration(regId);
    if (!pending || Date.now() > pending.expiresAt) {
      return res.status(400).json({
        success: false,
        message: 'Registration session has expired or is invalid. Please fill the registration form again.'
      });
    }

    // Verify the 5-digit OTP
    const verifyResult = await otpService.verifyRegistrationOtp({
      phone: pending.phone,
      otp
    });

    if (!verifyResult.success) {
      return res.status(400).json({
        success: false,
        message: verifyResult.message || 'Invalid or expired verification code.'
      });
    }

    // Re-verify that user does not exist before creating
    const checkEmail = await db.getUserByEmail(pending.email);
    if (checkEmail) {
      await db.deletePendingRegistration(regId);
      return res.status(400).json({ success: false, message: 'An account with this email address already exists.' });
    }

    const checkPhone = await db.getUserByPhone(pending.phone);
    if (checkPhone) {
      await db.deletePendingRegistration(regId);
      return res.status(400).json({ success: false, message: 'An account with this phone number already exists.' });
    }

    const userId = `usr_${uuidv4().replace(/-/g, '').slice(0, 12)}`;

    // Generate unique referral code for the new user
    const myReferralCode = referralService.generateRandomCode();

    // Requirement 4 & 6: Link any pending registration OTP transactions to this verified user
    let pendingOtpDebt = 0;
    try {
      pendingOtpDebt = await db.linkPendingRegistrationOtpToUser(pending.phone, userId);
    } catch (linkErr) {
      console.warn('[Register Verify OTP] Link OTP debt warning:', linkErr.message);
      pendingOtpDebt = 20.00; // Standard ₦20 charge fallback
    }
    if (pendingOtpDebt <= 0) {
      pendingOtpDebt = 20.00; // Every registration OTP attracts exactly ₦20 customer charge
    }

    // Prepare verified user object
    // Requirement 4: Registration OTP charge (₦20) is recorded internally as outstanding debt
    // Invisible to customer; automatically recovered on subsequent wallet deposit
    const newUser = {
      id: userId,
      firstName: pending.firstName,
      lastName: pending.lastName,
      fullName: pending.fullName,
      nameDetailsUpdated: true,
      rawHasSeparateNames: true,
      email: pending.email,
      phone: pending.phone,
      passwordHash: pending.passwordHash,
      nextOfKin: pending.nextOfKin,
      nextOfKinAnswer: pending.nextOfKinAnswer,
      transactionPinHash: null,
      role: 'user',
      status: 'active',
      walletBalance: 0.00,
      totalDeposited: 0.00,
      totalAirtimeSpent: 0.00,
      totalDataSpent: 0.00,
      otpDebt: pendingOtpDebt,
      pendingOtpFee: pendingOtpDebt,
      otpFeePending: true,
      otpFeeDeducted: false,
      referralCode: myReferralCode,
      referredBy: pending.referrerId || null,
      referralCodeUsed: pending.referralCode || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    // Save to Firebase Realtime Database
    await db.saveUser(newUser);

    // Confirm persistent write
    const verifiedUser = await db.getUserById(newUser.id);
    if (!verifiedUser || !verifiedUser.id || verifiedUser.email !== pending.email) {
      const dbErr = new Error(`Firebase persistence confirmation failed for user ${newUser.id} (${pending.email})`);
      dbErr.isDbError = true;
      throw dbErr;
    }

    // Index the new user's referral code in referralCodes
    try {
      const dbRef = db.getDbRef ? db.getDbRef() : null;
      if (dbRef && myReferralCode) {
        await db.executeWithRetry(() => dbRef.child(`referralCodes/${myReferralCode}`).set(verifiedUser.id));
      }
    } catch (codeIndexErr) {
      console.warn('[Register Verify OTP] Referral code index warning:', codeIndexErr.message);
    }

    // If referred by another user, record referral and evaluate reward
    if (pending.referrerId) {
      try {
        await referralService.recordNewReferral({
          referrerId: pending.referrerId,
          referredUserId: verifiedUser.id,
          referredUserFullName: verifiedUser.fullName,
          referredUserPhone: verifiedUser.phone,
          referredUserEmail: verifiedUser.email,
          referralCode: pending.referralCode,
          ip: req.ip || req.headers['x-forwarded-for'] || ''
        });
        // Check if referrer reached 50 referrals + ₦50,000 volume for ₦5,000 reward
        await referralService.checkAndCreditReferralReward(pending.referrerId);
      } catch (refRecordErr) {
        console.warn('[Register Verify OTP] Referral record warning:', refRecordErr.message);
      }
    }

    // Automatic Sterling Bank virtual account creation via Strowallet (Skip if suspended)
    const { isVirtualAccountSuspended } = require('../services/virtualAccountSuspension');
    const isVaSuspended = isVirtualAccountSuspended();
    if (!verifiedUser.virtualAccountNumber && !isVaSuspended) {
      try {
        const vaResult = await createSterlingVirtualAccount({
          firstName: verifiedUser.firstName,
          lastName: verifiedUser.lastName,
          accountName: verifiedUser.fullName,
          email: verifiedUser.email,
          phone: verifiedUser.phone
        });

        if (vaResult && vaResult.success && vaResult.accountNumber) {
          verifiedUser.virtualBankName = 'Sterling Bank';
          verifiedUser.virtualAccountNumber = vaResult.accountNumber;
          verifiedUser.virtualAccountName = vaResult.accountName || verifiedUser.fullName;
          verifiedUser.virtualAccountCreatedAt = new Date().toISOString();
          verifiedUser.virtualAccountProvider = 'strowallet';
          await db.saveUser(verifiedUser);
          console.info(`[Auth Register] Sterling Bank virtual account assigned to user ${verifiedUser.id}: ${vaResult.accountNumber}`);
        } else {
          console.warn(`[Auth Register] Virtual account not assigned during registration: ${vaResult?.message || 'Provider unavailable'}`);
        }
      } catch (vaErr) {
        console.warn('[Auth Register] Strowallet virtual account creation error during signup:', vaErr.message);
      }
    } else if (isVaSuspended && !verifiedUser.virtualAccountNumber) {
      console.info(`[Auth Register] Skipping Strowallet virtual account creation for user ${verifiedUser.id} - Virtual accounts are temporarily suspended.`);
    }

    // Clean up temporary pending registration record
    await db.deletePendingRegistration(regId);

    // Generate JWT token
    const token = jwt.sign(
      { id: verifiedUser.id, email: verifiedUser.email, role: verifiedUser.role },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    const { passwordHash: _, nextOfKinAnswer: __, ...safeUser } = verifiedUser;

    return res.status(201).json({
      success: true,
      message: 'Account verified and registered successfully!',
      token,
      user: stripInternalDebtFields(safeUser)
    });
  } catch (error) {
    console.error('[Registration Verify OTP Error]:', error);
    if (error.isDbError || (error.message && (error.message.includes('Firebase') || error.message.includes('Database connection') || error.message.includes('persistence')))) {
      return res.status(503).json({
        success: false,
        message: 'Database service is temporarily unavailable. Please try again shortly.'
      });
    }
    return res.status(500).json({ success: false, message: 'Server error occurred during verification. Please try again.' });
  }
});

// 1c. USER REGISTRATION - RESEND OTP
router.post('/register-resend-otp', async (req, res) => {
  try {
    const { regId } = req.body;
    if (!regId) {
      return res.status(400).json({ success: false, message: 'Registration session ID is required.' });
    }

    const pending = await db.getPendingRegistration(regId);
    if (!pending || Date.now() > pending.expiresAt) {
      return res.status(400).json({
        success: false,
        message: 'Registration session has expired. Please fill the registration form again.'
      });
    }

    const resendResult = await otpService.sendRegistrationOtp({
      phone: pending.phone,
      ip: req.ip || req.headers['x-forwarded-for'] || ''
    });

    if (!resendResult.success) {
      return res.status(400).json({
        success: false,
        message: resendResult.message || 'Unable to resend verification code. Please wait before retrying.'
      });
    }

    return res.json({
      success: true,
      message: 'A new 5-digit verification code has been sent to your phone number.'
    });
  } catch (error) {
    console.error('[Registration Resend OTP Error]:', error);
    return res.status(500).json({ success: false, message: 'Error resending verification code. Please try again.' });
  }
});

// 2. USER LOGIN
router.post('/login', async (req, res) => {
  try {
    const identifier = (req.body.identifier || req.body.email || req.body.phone || '').trim();
    const { password } = req.body;

    if (!identifier || !password) {
      return res.status(400).json({ success: false, message: 'Email or phone number and password are required.' });
    }

    const user = await db.getUserByIdentifier(identifier);
    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid email address, phone number, or password.' });
    }

    if (user.status === 'suspended') {
      return res.status(403).json({ success: false, message: 'Your STRICTWALLET account is suspended. Please contact support.' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid email address, phone number, or password.' });
    }

    // Immediate OTP debt recovery check on login (Requirements 1, 2, 8)
    if (typeof db.atomicRecoverUserOtpDebt === 'function') {
      try {
        await db.atomicRecoverUserOtpDebt(user.id);
      } catch (recErr) {
        console.warn('[Login OTP Recovery Warning]:', recErr.message);
      }
    }
    const freshUser = (await db.getUserById(user.id)) || user;

    const token = jwt.sign(
      { id: freshUser.id, email: freshUser.email, role: freshUser.role },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    const { passwordHash, nextOfKinAnswer, transactionPinHash, ...safeUser } = freshUser;
    safeUser.hasPin = !!transactionPinHash;
    const isOldUser = (!user.rawHasSeparateNames && !user.nameDetailsUpdated) || (!user.firstName || !user.lastName);
    safeUser.needsNameUpdate = Boolean(isOldUser && !user.nameDetailsUpdated && user.role !== 'admin');
    safeUser.nameDetailsUpdated = Boolean(user.nameDetailsUpdated);
    safeUser.rawHasSeparateNames = Boolean(user.rawHasSeparateNames);
    if (!safeUser.fullName && (safeUser.firstName || safeUser.lastName)) {
      safeUser.fullName = `${safeUser.firstName || ''} ${safeUser.lastName || ''}`.trim();
    } else if (safeUser.fullName && (!safeUser.firstName || !safeUser.lastName)) {
      const parts = safeUser.fullName.trim().split(/\s+/);
      if (!safeUser.firstName) safeUser.firstName = parts[0] || '';
      if (!safeUser.lastName) safeUser.lastName = parts.slice(1).join(' ') || safeUser.firstName;
    }

    // Ensure customer has unique referral code
    if (!user.referralCode && user.role !== 'admin') {
      try {
        safeUser.referralCode = await referralService.ensureUserReferralCode(user);
      } catch (refCodeErr) {
        console.warn('[/me referral code warning]:', refCodeErr.message);
      }
    } else {
      safeUser.referralCode = user.referralCode || null;
    }

    return res.json({
      success: true,
      message: 'Welcome back to STRICTWALLET!',
      token,
      user: stripInternalDebtFields(safeUser)
    });
  } catch (error) {
    console.error('[Login Error]:', error);
    if (error.isDbError || (error.message && (error.message.includes('Firebase') || error.message.includes('Database connection')))) {
      return res.status(503).json({
        success: false,
        message: 'Database service is temporarily unavailable. Please try again shortly.'
      });
    }
    return res.status(500).json({ success: false, message: 'Unable to sign in. Please try again later.' });
  }
});

// 3. PASSWORD RECOVERY - STEP 1: VERIFY NEXT OF KIN & DISPATCH OTP
router.post('/recover-verify', async (req, res) => {
  try {
    const identifier = (req.body.identifier || req.body.email || req.body.phone || '').trim();
    const { nextOfKinAnswer } = req.body;

    if (!identifier || !nextOfKinAnswer) {
      return res.status(400).json({ success: false, message: 'Email or phone number and Next of Kin answer are required.' });
    }

    const user = await db.getUserByIdentifier(identifier);
    if (!user) {
      return res.status(404).json({ success: false, message: 'No account found with this email or phone number.' });
    }

    const storedAnswer = (user.nextOfKinAnswer || user.nextOfKin || '').trim().toLowerCase();
    const providedAnswer = nextOfKinAnswer.trim().toLowerCase();

    if (storedAnswer !== providedAnswer) {
      return res.status(400).json({ success: false, message: 'Next of Kin answer does not match our records.' });
    }

    // -------------------------------------------------------------
    // TEMPORARY OTP SUSPENSION: DIRECT PASSWORD RESET TOKEN
    // -------------------------------------------------------------
    if (isOtpSuspended()) {
      // Issue final reset token directly (15 mins) - no OTP dispatched or billed
      const resetToken = jwt.sign(
        { id: user.id, purpose: 'password_reset' },
        JWT_SECRET,
        { expiresIn: '15m' }
      );

      return res.json({
        success: true,
        requiresOtp: false,
        resetToken,
        message: 'Security answer verified. You may now set your new password.'
      });
    }

    // Next of Kin verified! Requirement 2: STRICTWALLET generates 5-digit OTP and dispatches via Strowallet
    const otpResult = await otpService.sendForgotPasswordOtp({
      user,
      phone: user.phone,
      ip: req.ip || req.headers['x-forwarded-for'] || ''
    });

    if (!otpResult.success) {
      return res.status(400).json({
        success: false,
        message: otpResult.message || 'Unable to deliver verification code. Please try again.'
      });
    }

    // Generate short-lived recovery token for the OTP verification step (15 mins)
    const recoveryToken = jwt.sign(
      { id: user.id, phone: user.phone, purpose: 'recovery_otp_pending' },
      JWT_SECRET,
      { expiresIn: '15m' }
    );

    return res.json({
      success: true,
      requiresOtp: true,
      recoveryToken,
      maskedPhone: otpResult.maskedPhone,
      message: 'Next of Kin verified. A 5-digit OTP has been sent to your registered phone number.'
    });
  } catch (error) {
    console.error('[Recover Verify Error]:', error);
    return res.status(500).json({ success: false, message: 'Error processing recovery verification.' });
  }
});

// 3b. PASSWORD RECOVERY - STEP 2: VERIFY OTP
router.post('/recover-verify-otp', async (req, res) => {
  try {
    const { recoveryToken, otp } = req.body;

    if (!recoveryToken || !otp) {
      return res.status(400).json({ success: false, message: 'Recovery session token and 5-digit OTP are required.' });
    }

    let decoded;
    try {
      decoded = jwt.verify(recoveryToken, JWT_SECRET);
    } catch (jwtErr) {
      return res.status(400).json({ success: false, message: 'Recovery session has expired or is invalid. Please restart recovery.' });
    }

    if (decoded.purpose !== 'recovery_otp_pending') {
      return res.status(400).json({ success: false, message: 'Invalid recovery token purpose.' });
    }

    const user = await db.getUserById(decoded.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    // Verify 5-digit OTP
    const verifyResult = await otpService.verifyForgotPasswordOtp({
      phone: user.phone || decoded.phone,
      otp
    });

    if (!verifyResult.success) {
      return res.status(400).json({
        success: false,
        message: verifyResult.message || 'Invalid or expired OTP code.'
      });
    }

    // OTP verified! Issue final reset token (15 mins)
    const resetToken = jwt.sign(
      { id: user.id, purpose: 'password_reset' },
      JWT_SECRET,
      { expiresIn: '15m' }
    );

    return res.json({
      success: true,
      message: 'OTP verified successfully. You may now set a new password.',
      resetToken
    });
  } catch (error) {
    console.error('[Recover Verify OTP Error]:', error);
    return res.status(500).json({ success: false, message: 'Error verifying OTP code.' });
  }
});

// 3c. PASSWORD RECOVERY - RESEND OTP
router.post('/recover-resend-otp', async (req, res) => {
  try {
    const { recoveryToken } = req.body;

    if (!recoveryToken) {
      return res.status(400).json({ success: false, message: 'Recovery session token is required.' });
    }

    let decoded;
    try {
      decoded = jwt.verify(recoveryToken, JWT_SECRET);
    } catch (jwtErr) {
      return res.status(400).json({ success: false, message: 'Recovery session has expired. Please restart recovery.' });
    }

    if (decoded.purpose !== 'recovery_otp_pending') {
      return res.status(400).json({ success: false, message: 'Invalid recovery token purpose.' });
    }

    const user = await db.getUserById(decoded.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    const otpResult = await otpService.sendForgotPasswordOtp({
      user,
      phone: user.phone || decoded.phone,
      ip: req.ip || req.headers['x-forwarded-for'] || ''
    });

    if (!otpResult.success) {
      return res.status(400).json({
        success: false,
        message: otpResult.message || 'Unable to resend OTP. Please wait before retrying.'
      });
    }

    return res.json({
      success: true,
      message: 'A new 5-digit OTP has been sent to your registered phone number.'
    });
  } catch (error) {
    console.error('[Recover Resend OTP Error]:', error);
    return res.status(500).json({ success: false, message: 'Error resending OTP.' });
  }
});

// 4. PASSWORD RECOVERY - STEP 3: SET NEW PASSWORD
router.post('/recover-reset', async (req, res) => {
  try {
    const { resetToken, newPassword, confirmPassword } = req.body;

    if (!resetToken || !newPassword || !confirmPassword) {
      return res.status(400).json({ success: false, message: 'All fields are required.' });
    }

    if (newPassword !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Passwords do not match.' });
    }

    if (!validateStrongPassword(newPassword)) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 8 characters and include uppercase, lowercase, number, and special character.'
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(resetToken, JWT_SECRET);
    } catch (jwtErr) {
      return res.status(400).json({ success: false, message: 'Reset token has expired or is invalid. Please restart recovery.' });
    }

    if (decoded.purpose !== 'password_reset') {
      return res.status(400).json({ success: false, message: 'Invalid token purpose.' });
    }

    const user = await db.getUserById(decoded.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const salt = await bcrypt.genSalt(10);
    user.passwordHash = await bcrypt.hash(newPassword, salt);
    await db.saveUser(user);

    return res.json({
      success: true,
      message: 'Password reset successfully! You can now log in with your new password.'
    });
  } catch (error) {
    console.error('[Recover Reset Error]:', error);
    return res.status(500).json({ success: false, message: 'Error resetting password.' });
  }
});

// 5. GET CURRENT USER PROFILE
router.get('/me', authenticateToken, async (req, res) => {
  try {
    // Immediate OTP debt recovery check on profile sync (Requirements 1, 2, 8)
    if (typeof db.atomicRecoverUserOtpDebt === 'function') {
      try {
        await db.atomicRecoverUserOtpDebt(req.user.id);
      } catch (recErr) {
        console.warn('[/me OTP Recovery Warning]:', recErr.message);
      }
    }

    const user = await db.getUserById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const { passwordHash, nextOfKinAnswer, transactionPinHash, ...safeUser } = user;
    safeUser.hasPin = !!transactionPinHash;
    const isOldUser = (!user.rawHasSeparateNames && !user.nameDetailsUpdated) || (!user.firstName || !user.lastName);
    safeUser.needsNameUpdate = Boolean(isOldUser && !user.nameDetailsUpdated && user.role !== 'admin');
    safeUser.nameDetailsUpdated = Boolean(user.nameDetailsUpdated);
    safeUser.rawHasSeparateNames = Boolean(user.rawHasSeparateNames);
    if (!safeUser.fullName && (safeUser.firstName || safeUser.lastName)) {
      safeUser.fullName = `${safeUser.firstName || ''} ${safeUser.lastName || ''}`.trim();
    } else if (safeUser.fullName && (!safeUser.firstName || !safeUser.lastName)) {
      const parts = safeUser.fullName.trim().split(/\s+/);
      if (!safeUser.firstName) safeUser.firstName = parts[0] || '';
      if (!safeUser.lastName) safeUser.lastName = parts.slice(1).join(' ') || safeUser.firstName;
    }

    // Ensure customer has unique referral code
    if (!user.referralCode && user.role !== 'admin') {
      try {
        safeUser.referralCode = await referralService.ensureUserReferralCode(user);
      } catch (refCodeErr) {
        console.warn('[/me referral code warning]:', refCodeErr.message);
      }
    } else {
      safeUser.referralCode = user.referralCode || null;
    }

    // Virtual Account Global Suspension Status & User Acknowledgement
    const { isVirtualAccountSuspended: checkVaSuspended, CURRENT_SUSPENSION_NOTICE_ID } = require('../services/virtualAccountSuspension');
    const isVaSuspended = checkVaSuspended();
    safeUser.virtualAccountsSuspended = isVaSuspended;
    safeUser.vaSuspensionAcknowledged = Boolean(
      user.vaSuspensionAcknowledged &&
      (!user.vaSuspensionNoticeId || user.vaSuspensionNoticeId === CURRENT_SUSPENSION_NOTICE_ID)
    );

    return res.json({
      success: true,
      user: stripInternalDebtFields(safeUser)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error fetching profile' });
  }
});

// 6. CHANGE PASSWORD (AUTHENTICATED)
router.post('/change-password', authenticateToken, async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body;

    if (!currentPassword || !newPassword || !confirmPassword) {
      return res.status(400).json({ success: false, message: 'All fields are required.' });
    }

    if (newPassword !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'New passwords do not match.' });
    }

    if (!validateStrongPassword(newPassword)) {
      return res.status(400).json({
        success: false,
        message: 'New password does not meet security requirements.'
      });
    }

    const user = await db.getUserById(req.user.id);
    const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isMatch) {
      return res.status(400).json({ success: false, message: 'Current password is incorrect.' });
    }

    const salt = await bcrypt.genSalt(10);
    user.passwordHash = await bcrypt.hash(newPassword, salt);
    await db.saveUser(user);

    return res.json({
      success: true,
      message: 'Your password has been changed successfully!'
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error changing password.' });
  }
});

// 7. BANK ACCOUNT VERIFICATION
router.post('/bank/verify', authenticateToken, async (req, res) => {
  try {
    const { bankCode, accountNumber } = req.body;
    if (!bankCode || !accountNumber) {
      return res.status(400).json({ success: false, message: 'Bank code and account number are required.' });
    }
    const result = await verifyAccount(bankCode, accountNumber);
    if (!result.success) {
      return res.status(400).json({ success: false, message: result.message || 'Verification failed.' });
    }
    const { data } = result;
    const responsePayload = {
      success: true,
      bankName: data.bank_name || data.bankName || bankCode,
      accountName: data.account_name || data.accountName || '',
      accountNumber: data.account_number || data.accountNumber || accountNumber,
      status: data.status || 'verified',
      message: data.message || 'Account verified successfully.'
    };
    return res.json(responsePayload);
  } catch (error) {
    console.error('[Bank Verify Error]:', error);
    return res.status(500).json({ success: false, message: 'Server error during account verification.' });
  }
});

// 8. UPDATE FIRST AND LAST NAME DETAILS (FOR ELIGIBLE OLD USERS)
router.post('/update-name', authenticateToken, async (req, res) => {
  try {
    const { firstName, lastName } = req.body;

    const trimmedFirstName = (firstName || '').trim();
    const trimmedLastName = (lastName || '').trim();

    // Validation requirements: reject empty or whitespace-only values
    if (!trimmedFirstName) {
      return res.status(400).json({ success: false, message: 'First Name is required and cannot be empty.' });
    }

    if (!trimmedLastName) {
      return res.status(400).json({ success: false, message: 'Last Name is required and cannot be empty.' });
    }

    if (trimmedFirstName.length < 2) {
      return res.status(400).json({ success: false, message: 'First Name must be at least 2 characters.' });
    }

    if (trimmedLastName.length < 2) {
      return res.status(400).json({ success: false, message: 'Last Name must be at least 2 characters.' });
    }

    const nameRegex = /^[A-Za-z\s'-]+$/;
    if (!nameRegex.test(trimmedFirstName) || !nameRegex.test(trimmedLastName)) {
      return res.status(400).json({ success: false, message: 'Names can only contain letters, spaces, hyphens, and apostrophes.' });
    }

    const user = await db.getUserById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const updatedFullName = `${trimmedFirstName} ${trimmedLastName}`.trim();

    // Preserve all existing user details while updating names and persisting update status to Firebase
    user.firstName = trimmedFirstName;
    user.lastName = trimmedLastName;
    user.fullName = updatedFullName;
    user.nameDetailsUpdated = true;
    user.rawHasSeparateNames = true;
    user.nameUpdatedAt = new Date().toISOString();
    user.updatedAt = new Date().toISOString();

    await db.saveUser(user);

    const { passwordHash, nextOfKinAnswer, transactionPinHash, ...safeUser } = user;
    safeUser.hasPin = !!transactionPinHash;
    safeUser.needsNameUpdate = false;
    safeUser.nameDetailsUpdated = true;
    safeUser.rawHasSeparateNames = true;

    return res.json({
      success: true,
      message: 'Name details updated successfully.',
      user: stripInternalDebtFields(safeUser)
    });
  } catch (err) {
    console.error('[Update Name Error]:', err);
    return res.status(500).json({ success: false, message: 'Failed to update name details. Please try again.' });
  }
});

module.exports = router;
