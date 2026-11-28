const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { reconcileDepositTransaction, reconcileStrowalletTransfer } = require('../services/paymentReconciliation');
const { reconcileCryptoDeposit } = require('../services/cryptoReconciliation');

/**
 * Handle incoming Paystack Webhooks with cryptographic HMAC SHA512 signature validation.
 */
async function handlePaystackWebhook(req, res) {
  try {
    const signature = String(req.headers['x-paystack-signature'] || '').trim();
    const secretKey = String(process.env.PAYSTACK_SECRET_KEY || '').trim();

    if (!secretKey) {
      console.error('[Paystack Webhook] PAYSTACK_SECRET_KEY is not configured in environment.');
      return res.status(500).send('Webhook configuration missing.');
    }

    if (!signature) {
      console.warn('[Paystack Webhook] Received webhook request without x-paystack-signature header.');
      return res.status(401).send('Missing signature');
    }

    // Verify cryptographic signature against raw request body
    let rawBodyBuffer = req.rawBody;
    if (!rawBodyBuffer) {
      if (Buffer.isBuffer(req.body)) {
        rawBodyBuffer = req.body;
      } else if (typeof req.body === 'string') {
        rawBodyBuffer = Buffer.from(req.body, 'utf8');
      } else {
        rawBodyBuffer = Buffer.from(JSON.stringify(req.body), 'utf8');
      }
    }

    const expectedSignature = crypto
      .createHmac('sha512', secretKey)
      .update(rawBodyBuffer)
      .digest('hex');

    let isMatch = false;
    try {
      const sigBuf = Buffer.from(signature, 'hex');
      const expBuf = Buffer.from(expectedSignature, 'hex');
      if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
        isMatch = true;
      }
    } catch (_) { }

    if (!isMatch && signature.toLowerCase() === expectedSignature.toLowerCase()) {
      isMatch = true;
    }

    if (!isMatch) {
      console.warn('[Paystack Webhook] HMAC signature mismatch. Request rejected.');
      return res.status(401).send('Invalid signature');
    }

    let eventPayload = req.body;
    if (typeof eventPayload === 'string') {
      try { eventPayload = JSON.parse(eventPayload); } catch (_) { }
    } else if (Buffer.isBuffer(eventPayload)) {
      try { eventPayload = JSON.parse(eventPayload.toString('utf8')); } catch (_) { }
    }

    const event = eventPayload ? eventPayload.event : null;
    const data = eventPayload ? eventPayload.data : null;

    console.log(`[Paystack Webhook] Event received: ${event}, Reference: ${data ? data.reference : 'N/A'}`);

    // Immediately respond 200 to acknowledge delivery as required by Paystack
    res.status(200).json({ status: 'success', message: 'Webhook received' });

    // Process event asynchronously
    if (data && data.reference) {
      if (event === 'charge.success') {
        let depositKobo;
        if (data.metadata && data.metadata.depositAmount) {
          depositKobo = Math.round(parseFloat(data.metadata.depositAmount) * 100);
        } else if (data.requested_amount && data.requested_amount > 0) {
          depositKobo = data.requested_amount;
        } else {
          depositKobo = data.amount;
        }

        const paystackData = {
          status: data.status,
          amount: depositKobo / 100,
          chargedAmount: data.amount ? data.amount / 100 : (depositKobo / 100),
          fee: data.fees ? data.fees / 100 : 0,
          email: data.customer ? data.customer.email : '',
          channel: data.channel || 'unknown',
          cardType: data.authorization ? (data.authorization.card_type || data.authorization.brand || null) : null,
          bank: data.authorization ? (data.authorization.bank || null) : null,
          paidAt: data.paid_at || data.paidAt || null,
          gatewayResponse: data.gateway_response || 'Successful',
          paystackId: data.id,
          metadata: data.metadata || {},
          raw: data
        };

        await reconcileDepositTransaction({
          reference: data.reference,
          paystackData,
          triggeredBy: 'webhook'
        });
      } else if (event === 'charge.failed') {
        const paystackData = {
          status: 'failed',
          amount: (data.amount || 0) / 100,
          email: data.customer ? data.customer.email : '',
          channel: data.channel || 'unknown',
          gatewayResponse: data.gateway_response || 'Payment failed',
          paystackId: data.id,
          metadata: data.metadata || {},
          raw: data
        };

        await reconcileDepositTransaction({
          reference: data.reference,
          paystackData,
          triggeredBy: 'webhook'
        });
      }
    }
  } catch (error) {
    console.error('[Paystack Webhook Error]:', error);
    if (!res.headersSent) {
      res.status(500).send('Webhook processing error');
    }
  }
}

/**
 * Handle incoming Strowallet Webhooks for Sterling Bank virtual account transfers.
 * Validates payload structure, verifies transaction session, identifies user,
 * applies exactly ₦25 fee, credits wallet atomically, and prevents duplicate processing.
 */
/**
 * Handle incoming Strowallet Webhooks for Sterling Bank virtual account transfers.
 * Validates payload structure, verifies transaction session with Strowallet,
 * identifies user, applies strictly ₦25 fee, credits wallet atomically, and prevents duplicates.
 */
async function handleStrowalletWebhook(req, res) {
  try {
    let payload = req.body;

    // 1. Buffer handling
    if (Buffer.isBuffer(payload)) {
      try {
        payload = JSON.parse(payload.toString('utf8'));
      } catch (_) { }
    }

    // 2. String handling
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (_) { }
    }

    // 3. Fallback to rawBody buffer if body was unparsed
    if ((!payload || (typeof payload === 'object' && Object.keys(payload).length === 0)) && req.rawBody) {
      try {
        const rawStr = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody);
        payload = JSON.parse(rawStr);
      } catch (_) { }
    }

    // 4. Handle urlencoded single JSON key artifact: { '{"sessionId":...}': '' }
    if (payload && typeof payload === 'object' && !payload.sessionId && !payload.accountNumber) {
      const keys = Object.keys(payload);
      if (keys.length === 1 && keys[0].trim().startsWith('{') && keys[0].trim().endsWith('}')) {
        try {
          payload = JSON.parse(keys[0]);
        } catch (_) { }
      }
    }

    // 5. Fallback to req.query if body is completely empty
    if ((!payload || (typeof payload === 'object' && Object.keys(payload).length === 0)) && req.query && Object.keys(req.query).length > 0) {
      payload = req.query;
    }

    const data = (payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object')
      ? payload.data
      : (payload && typeof payload === 'object' && payload.response && typeof payload.response === 'object')
        ? payload.response
        : (payload || {});

    const sessionId = String(
      data.sessionId || data.session_id || data.sessionID || data.reference ||
      payload.sessionId || payload.session_id || payload.sessionID || payload.reference || ''
    ).trim();

    const accountNumber = String(
      data.accountNumber || data.account_number || data.account ||
      payload.accountNumber || payload.account_number || payload.account || ''
    ).trim();

    const amount = data.transactionAmount ?? data.transaction_amount ?? data.amount ??
      payload.transactionAmount ?? payload.transaction_amount ?? payload.amount;

    const settledAmount = data.settledAmount ?? data.settled_amount ??
      payload.settledAmount ?? payload.settled_amount;

    console.log('[Strowallet Webhook] Received transfer notification:', {
      sessionId,
      accountNumber: accountNumber.length > 4 ? `****${accountNumber.slice(-4)}` : '****',
      amount,
      settledAmount,
      channelId: data.channelId || payload.channelId || null,
      tranRemarks: data.tranRemarks || payload.tranRemarks || null
    });

    if (!sessionId) {
      return res.status(400).json({ status: 'error', message: 'Invalid webhook payload: missing sessionId' });
    }

    if (!accountNumber) {
      return res.status(400).json({ status: 'error', message: 'Invalid webhook payload: missing accountNumber' });
    }

    // Process reconciliation idempotently with mutex locking & session verification
    const result = await reconcileStrowalletTransfer(payload);

    if (result.success) {
      return res.status(200).json({
        status: 'success',
        message: result.message || 'Transfer processed successfully',
        sessionId: sessionId
      });
    } else if (result.suspended) {
      console.warn(`[Strowallet Webhook] Held transfer for suspended virtual account: ${sessionId}`);
      return res.status(200).json({
        status: 'acknowledged',
        held: true,
        suspended: true,
        message: 'Virtual account is temporarily suspended. Transfer recorded for reconciliation without wallet credit.',
        sessionId: sessionId
      });
    } else if (result.alreadyCredited) {
      return res.status(200).json({
        status: 'success',
        message: 'Transfer has already been processed.',
        sessionId: sessionId
      });
    } else if (result.timeout) {
      return res.status(504).json({
        status: 'error',
        message: 'Provider verification timed out. Delivery will be retried.'
      });
    } else if (result.unconfirmed) {
      console.warn('[Strowallet Webhook] Unconfirmed transaction rejected:', result.message);
      return res.status(200).json({
        status: 'rejected',
        message: result.message || 'Transaction unconfirmed by provider.'
      });
    } else {
      console.warn('[Strowallet Webhook] Reconciliation non-success:', result.message);
      return res.status(200).json({
        status: 'acknowledged',
        message: result.message || 'Notification received and recorded.'
      });
    }
  } catch (error) {
    console.error('[Strowallet Webhook Error]:', error);
    if (!res.headersSent) {
      res.status(500).json({ status: 'error', message: 'Internal server error processing Strowallet webhook' });
    }
  }
}

/**
 * Handle incoming Ziiropay Webhooks for Cryptocurrency Deposits
 * Strictly enforces Requirement 1 (Webhook Authentication & Validation):
 * - Validates mandatory deposit fields: address, currency, chain, amount, hash/reference.
 * - Confirms event represents a genuine successful credit ('coin.received.success').
 * - Verifies optional webhook secret/token if configured in environment.
 * - Independently verifies the transaction via Ziiropay's authenticated API (/GetSubHistory)
 *   to ensure spoofed or unconfirmed callbacks cannot credit any wallet.
 */
async function handleZiiropayWebhook(req, res) {
  try {
    // 1. Check optional Webhook Token/Secret if configured in backend environment
    const webhookSecret = (process.env.ZIIROPAY_WEBHOOK_SECRET || process.env.ZIIROPAY_WEBHOOK_TOKEN || '').trim();
    if (webhookSecret) {
      const providedToken = (
        req.headers['x-ziiropay-signature'] ||
        req.headers['x-ziiropay-token'] ||
        req.headers['x-webhook-token'] ||
        req.query.token ||
        ''
      ).trim();

      if (!providedToken || providedToken !== webhookSecret) {
        console.warn('[Ziiropay Webhook] Unauthorized webhook attempt: Token/signature mismatch.');
        return res.status(401).json({ status: 'unauthorized', message: 'Invalid or missing Ziiropay webhook authentication.' });
      }
    }

    let payload = req.body;

    if (Buffer.isBuffer(payload)) {
      try { payload = JSON.parse(payload.toString('utf8')); } catch (_) { }
    }
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch (_) { }
    }
    if ((!payload || (typeof payload === 'object' && Object.keys(payload).length === 0)) && req.rawBody) {
      try {
        const rawStr = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody);
        payload = JSON.parse(rawStr);
      } catch (_) { }
    }

    const data = (payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object')
      ? payload.data
      : (payload || {});

    const event = String(data.event || payload.event || '').trim();
    const action = String(data.action || payload.action || '').trim();
    const type = String(data.type || payload.type || '').trim().toLowerCase();
    const status = String(data.status || payload.status || '').trim().toLowerCase();

    // 2. Reject events that are not genuine successful crypto deposits
    const isReceivedSuccess = event === 'coin.received.success';
    const isReceiveAction = action.startsWith('receive_') && (status === 'success' || status === 'completed');

    if (!isReceivedSuccess && !isReceiveAction) {
      console.log(`[Ziiropay Webhook] Ignored non-deposit event: ${event || action || 'unknown'}`);
      return res.status(200).json({ status: 'ignored', message: 'Event is not a cryptocurrency deposit completion event.' });
    }

    if (type && type !== 'credit') {
      console.log(`[Ziiropay Webhook] Ignored non-credit transaction type: ${type}`);
      return res.status(200).json({ status: 'ignored', message: 'Transaction type is not a deposit credit.' });
    }

    // 3. Validate mandatory deposit fields
    const address = String(data.address || payload.address || '').trim();
    const amount = parseFloat(data.amount ?? payload.amount ?? 0);
    const currency = String(data.currency || payload.currency || (action ? action.replace('receive_', '').toUpperCase() : 'USDT')).trim().toUpperCase();
    const chain = String(data.chain || payload.chain || 'tron').trim().toLowerCase();
    const hash = String(data.hash || payload.hash || '').trim();
    const reference = String(data.reference || payload.reference || data.id || payload.id || '').trim();
    const providerId = String(data.id || payload.id || '').trim();

    if (!address) {
      console.warn('[Ziiropay Webhook] Rejected: Missing receiving deposit address.');
      return res.status(400).json({ status: 'rejected', message: 'Missing deposit address in payload.' });
    }

    if (isNaN(amount) || amount <= 0) {
      console.warn(`[Ziiropay Webhook] Rejected: Invalid deposit amount (${amount}).`);
      return res.status(400).json({ status: 'rejected', message: 'Invalid or non-positive deposit amount.' });
    }

    if (!hash && !reference && !providerId) {
      console.warn('[Ziiropay Webhook] Rejected: Missing transaction identifiers (hash/reference/id).');
      return res.status(400).json({ status: 'rejected', message: 'Missing transaction hash or provider reference.' });
    }

    console.log(`[Ziiropay Webhook] Authenticated deposit notification:`, {
      event,
      address,
      amount,
      currency,
      chain,
      hash,
      reference,
      providerId
    });

    // Respond HTTP 200 immediately to acknowledge receipt as required by provider
    res.status(200).json({ status: 'success', message: 'Ziiropay webhook verified and accepted for reconciliation.' });

    // 4. Process deposit asynchronously with authenticated API verification & database-level idempotency
    try {
      await reconcileCryptoDeposit({
        address,
        amount,
        currency,
        chain,
        hash,
        reference,
        providerId,
        rawWebhook: data,
        triggeredBy: 'webhook'
      });
    } catch (reconcileErr) {
      console.error('[Ziiropay Webhook Async Reconciliation Error]:', reconcileErr);
    }
  } catch (error) {
    console.error('[Ziiropay Webhook Error]:', error);
    if (!res.headersSent) {
      res.status(500).json({ status: 'error', message: 'Internal server error processing Ziiropay webhook' });
    }
  }
}

// Verification / Probe endpoints for provider dashboard URL testing
router.get('/ziiropay', (req, res) => {
  res.status(200).json({ status: 'success', message: 'STRICTWALLET Ziiropay Webhook endpoint is active and listening.' });
});

router.get('/strowallet', (req, res) => {
  res.status(200).json({ status: 'success', message: 'STRICTWALLET Strowallet Webhook endpoint is active and listening.' });
});

router.get('/', (req, res) => {
  res.status(200).json({ status: 'success', message: 'STRICTWALLET Webhook gateway is active and listening.' });
});

// Dedicated routes
router.post('/ziiropay', handleZiiropayWebhook);
router.post('/strowallet', handleStrowalletWebhook);
router.post('/paystack', handlePaystackWebhook);

// Universal root webhook route: intelligently dispatch based on payload signatures
router.post('/', (req, res) => {
  // Paystack explicitly supplies HMAC SHA-512 signature header
  if (req.headers['x-paystack-signature']) {
    return handlePaystackWebhook(req, res);
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { }
  }
  const data = (body && typeof body === 'object' && body.data && typeof body.data === 'object') ? body.data : body;

  // 1. Ziiropay Signature
  const isZiiropay = data && (
    data.event === 'coin.received.success' ||
    data.event === 'coin.transfer.success' ||
    (typeof data.action === 'string' && data.action.includes('receive_')) ||
    (data.channel === 'onchain' && data.currency) ||
    (data.currency && data.chain && data.address)
  );

  if (isZiiropay) {
    return handleZiiropayWebhook(req, res);
  }

  // 2. Strowallet Signature
  const isStrowallet = data && (
    data.sessionId || data.session_id || data.sessionID ||
    data.accountNumber || data.account_number ||
    data.initiationTranRef || data.sourceAccountNumber ||
    data.settlementId || data.tranRemarks ||
    (typeof data.channelId === 'string' && data.channelId.includes('STERLING'))
  );

  if (isStrowallet) {
    return handleStrowalletWebhook(req, res);
  }

  // 3. Fallback to Paystack if no other provider matched, where handlePaystackWebhook will verify signature
  return handlePaystackWebhook(req, res);
});

module.exports = router;

