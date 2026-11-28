const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const referralService = require('../services/referralService');

/**
 * GET /api/referrals/my-stats
 * Authenticated customer referral overview & statistics
 */
router.get('/my-stats', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;

    // Check & credit reward if eligible before returning fresh stats
    try {
      await referralService.checkAndCreditReferralReward(userId);
    } catch (rewardErr) {
      console.warn('[Referrals API] Error during reward evaluation:', rewardErr.message);
    }

    const host = req.get('host') || req.headers.host || '';
    const stats = await referralService.getReferralStats(userId, host);

    if (!stats) {
      return res.status(404).json({
        success: false,
        message: 'Referral profile could not be loaded.'
      });
    }

    return res.json({
      success: true,
      stats
    });
  } catch (error) {
    console.error('[Referrals API Error /my-stats]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve referral statistics.'
    });
  }
});

/**
 * GET /api/referrals/validate-code/:code
 * Public endpoint to validate a referral code during signup or registration
 */
router.get('/validate-code/:code', async (req, res) => {
  try {
    const rawCode = req.params.code;
    if (!rawCode || !rawCode.trim()) {
      return res.status(400).json({ success: false, valid: false, message: 'Referral code is required.' });
    }

    const referrer = await referralService.getUserByReferralCode(rawCode);
    if (!referrer) {
      return res.status(404).json({
        success: false,
        valid: false,
        message: 'Invalid or unrecognized referral code.'
      });
    }

    return res.json({
      success: true,
      valid: true,
      code: rawCode.trim().toUpperCase(),
      referrerName: referrer.firstName ? `${referrer.firstName}` : 'STRICTWALLET Member'
    });
  } catch (error) {
    console.error('[Referrals API Error /validate-code]:', error);
    return res.status(500).json({
      success: false,
      valid: false,
      message: 'Error verifying referral code.'
    });
  }
});

module.exports = router;
