/**
 * STRICTWALLET - OTP Verification & Billing Suspension Controller
 * 
 * Manages the temporary platform-wide suspension of OTP verification and OTP billing
 * for Signup (account registration) and Forgot Password (account recovery).
 * 
 * Safety & Maintenance Guarantees:
 * - Temporary suspension: Can be easily re-enabled at any time by setting process.env.OTP_SUSPENDED = 'false'
 *   or calling setOtpSuspensionState(false).
 * - Signup: Users can register without receiving or verifying an SMS OTP.
 * - Forgot Password: Users can reset password using their Next of Kin security answer without SMS OTP.
 * - OTP Billing Suspended: No ₦20 charge, no OTP debt created, no deductions from wallet deposits.
 * - Preserves Strowallet credentials, OTP services, historical records, and audit info.
 */

// Default to SUSPENDED (true) during this temporary maintenance window
let cachedSuspended = process.env.OTP_SUSPENDED !== 'false';

/**
 * Check if OTP verification and OTP billing are currently suspended platform-wide.
 * @returns {boolean}
 */
function isOtpSuspended() {
  if (process.env.OTP_SUSPENDED !== undefined) {
    return process.env.OTP_SUSPENDED !== 'false';
  }
  return cachedSuspended;
}

/**
 * Update the in-memory OTP suspension state (for admin toggling or testing).
 * @param {boolean} suspended 
 */
function setOtpSuspensionState(suspended) {
  cachedSuspended = Boolean(suspended);
  console.info(`[OtpSuspension] Global OTP suspension state updated to: ${cachedSuspended}`);
}

module.exports = {
  isOtpSuspended,
  setOtpSuspensionState
};
