/**
 * STRICTWALLET - Virtual Account Suspension Service
 * Manages the global platform-wide suspension mechanism for Strowallet virtual bank accounts.
 * 
 * Safety Guarantee:
 * - All existing virtual account records are preserved in database records.
 * - Platform-wide default is SUSPENDED (true) during this maintenance/suspension window.
 * - Automatic wallet crediting for virtual account deposits is blocked.
 * - Incoming transfers are held and recorded for administrative reconciliation without wallet crediting.
 * - New account assignment and generation are disabled.
 */

const CURRENT_SUSPENSION_NOTICE_ID = 'va_suspension_2026_11';

// Default to suspended (true) unless explicitly set to 'false' in environment
let cachedSuspended = process.env.STROWALLET_VA_SUSPENDED !== 'false';
let cachedSettings = {
  suspended: cachedSuspended,
  noticeId: CURRENT_SUSPENSION_NOTICE_ID,
  suspendedAt: '2026-11-28T10:00:00.000Z',
  reason: 'Temporary platform-wide Strowallet virtual bank account suspension',
  updatedBy: 'system'
};

let dbInitialized = false;

async function syncWithDatabase(db) {
  if (!db || typeof db.getVirtualAccountSettings !== 'function') return;
  try {
    const settings = await db.getVirtualAccountSettings();
    if (settings && typeof settings.suspended === 'boolean') {
      // If environment explicitly specifies STROWALLET_VA_SUSPENDED, honor env precedence
      if (process.env.STROWALLET_VA_SUSPENDED !== undefined) {
        cachedSuspended = process.env.STROWALLET_VA_SUSPENDED !== 'false';
      } else {
        cachedSuspended = settings.suspended;
      }
      cachedSettings = {
        ...cachedSettings,
        ...settings,
        suspended: cachedSuspended
      };
    }
    dbInitialized = true;
  } catch (err) {
    console.warn('[VirtualAccountSuspension] Database sync warning:', err.message);
  }
}

/**
 * Check if Strowallet virtual accounts are currently suspended platform-wide.
 * Fast, synchronous lookup backed by in-memory state.
 */
function isVirtualAccountSuspended() {
  if (process.env.STROWALLET_VA_SUSPENDED !== undefined) {
    return process.env.STROWALLET_VA_SUSPENDED !== 'false';
  }
  return cachedSuspended;
}

/**
 * Returns complete suspension metadata and notice details.
 */
function getSuspensionInfo() {
  return {
    ...cachedSettings,
    suspended: isVirtualAccountSuspended(),
    noticeId: CURRENT_SUSPENSION_NOTICE_ID
  };
}

/**
 * Updates suspension state globally (admin control).
 */
async function setSuspensionState(db, { suspended, reason, adminId }) {
  cachedSuspended = Boolean(suspended);
  cachedSettings = {
    ...cachedSettings,
    suspended: cachedSuspended,
    noticeId: CURRENT_SUSPENSION_NOTICE_ID,
    reason: reason || cachedSettings.reason,
    updatedAt: new Date().toISOString(),
    updatedBy: adminId || 'admin'
  };

  if (db && typeof db.saveVirtualAccountSettings === 'function') {
    try {
      await db.saveVirtualAccountSettings(cachedSettings);
    } catch (err) {
      console.error('[VirtualAccountSuspension] Failed to save settings to database:', err);
    }
  }

  console.info(`[VirtualAccountSuspension] Global virtual account suspension set to: ${cachedSuspended}`);
  return getSuspensionInfo();
}

module.exports = {
  CURRENT_SUSPENSION_NOTICE_ID,
  isVirtualAccountSuspended,
  getSuspensionInfo,
  setSuspensionState,
  syncWithDatabase
};
