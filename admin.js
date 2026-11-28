/**
 * STRICTWALLET — MASTER ADMINISTRATOR CONTROL CORE
 * Real-time analytics, user wallet regulation, pricing matrix, customer support, and audit trails
 */

const AdminState = {
  token: localStorage.getItem('strictwallet_admin_token') || null,
  user: null,
  stats: null,
  chartInstance: null,
  selectedUserForAdj: null,
  selectedPlanForEdit: null,
  activeAdminTicketId: null,
  financialData: null,
  financialTimeframe: 'allTime'
};

// API Base URL (Relative /api for local development & same-origin production)
const API_BASE = '/api';



// Toast Notification Manager
function showAdminToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;

  let icon = 'fa-circle-info';
  if (type === 'success') icon = 'fa-circle-check';
  if (type === 'error') icon = 'fa-circle-exclamation';
  if (type === 'warning') icon = 'fa-triangle-exclamation';

  toast.innerHTML = `
    <i class="fa-solid ${icon}" style="font-size: 1.1rem;"></i>
    <div style="flex: 1;">${message}</div>
    <button style="background: transparent; color: var(--text-muted); cursor: pointer;" onclick="this.parentElement.remove()">&times;</button>
  `;

  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(100%)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 4500);
}

function formatNaira(amount) {
  const num = parseFloat(amount || 0);
  return '₦' + num.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatDateTime(isoString) {
  if (!isoString) return '-';
  const d = new Date(isoString);
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.add('active');
    document.body.classList.add('modal-open');
  }
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.remove('active');
  const activeModals = document.querySelectorAll('.modal-overlay.active');
  if (!activeModals || activeModals.length === 0) {
    document.body.classList.remove('modal-open');
  }
}

async function adminFetch(endpoint, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };

  if (AdminState.token) {
    headers['Authorization'] = `Bearer ${AdminState.token}`;
  }

  try {
    const res = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      headers
    });
    const data = await res.json();

    if (res.status === 401 || res.status === 403) {
      if (endpoint !== '/auth/login' && data.message && (data.message.includes('required') || data.message.includes('denied') || data.message.includes('Invalid') || data.message.includes('expired'))) {
        logoutAdmin(false);
        showAdminToast('Admin authorization expired. Please log in.', 'warning');
      }
    }

    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    console.error('Admin API Fetch Error:', err);
    return { ok: false, status: 0, data: { success: false, message: 'Server connection error.' } };
  }
}

// -------------------------------------------------------------
// INITIALIZATION & AUTHENTICATION
// -------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
  setupAdminEventListeners();

  if (AdminState.token) {
    await initAdminConsole();
  } else {
    showAdminAuthScreen();
  }
});

function showAdminAuthScreen() {
  document.getElementById('adminAuthWrapper').style.display = 'flex';
  document.getElementById('adminAppContainer').style.display = 'none';
}

function showAdminAppScreen() {
  document.getElementById('adminAuthWrapper').style.display = 'none';
  document.getElementById('adminAppContainer').style.display = 'flex';
  navigateAdminView('viewAdminOverview');
}

async function initAdminConsole() {
  const { ok, data } = await adminFetch('/auth/me');
  if (ok && data.success && data.user.role === 'admin') {
    AdminState.user = data.user;
    document.getElementById('adminProfileEmail').innerText = data.user.email;
    showAdminAppScreen();
  } else {
    logoutAdmin(false);
  }
}

function navigateAdminView(viewId) {
  document.querySelectorAll('.view-section').forEach(sec => sec.classList.remove('active-view'));
  const target = document.getElementById(viewId);
  if (target) target.classList.add('active-view');

  document.querySelectorAll('#adminSidebar .nav-item[data-admin-view]').forEach(item => {
    item.classList.toggle('active', item.getAttribute('data-admin-view') === viewId);
  });

  document.getElementById('adminSidebar')?.classList.remove('mobile-open');
  document.getElementById('adminSidebarBackdrop')?.classList.remove('active');

  const titles = {
    viewAdminOverview: 'Overview & Analytics',
    viewAdminFinancialSummary: 'Financial Summary & Total Profit',
    viewAdminUsers: 'User Management',
    viewAdminTransactions: 'Master Transaction Ledger',
    viewAdminDeposits: 'Payments & Paystack Deposits Management',
    viewAdminEvents: 'Events & Creator Payouts Management',
    viewAdminPricing: 'Pricing & Profit Matrix',
    viewAdminSupport: 'Support Desk & Tickets',
    viewAdminLogs: 'Administrative Audit Trail',
    viewAdminSocial: 'Social Media & Community Channels',
    viewAdminSms: 'SMS Alert Revenue & Audit',
    viewAdminOtp: 'OTP Profit & Audit Tracking',
    viewAdminCrypto: 'Cryptocurrency Management & Fee Reports',
    viewAdminReferrals: 'Referral Program & Campaigns'
  };
  document.getElementById('adminPageHeadline').innerText = titles[viewId] || 'Admin Console';

  if (viewId === 'viewAdminOverview') loadAdminOverview();
  if (viewId === 'viewAdminFinancialSummary') loadAdminFinancialSummary();
  if (viewId === 'viewAdminUsers') loadAdminUsers();
  if (viewId === 'viewAdminTransactions') loadAdminTransactions();
  if (viewId === 'viewAdminDeposits') loadAdminDeposits();
  if (viewId === 'viewAdminEvents') loadAdminEventsAnalytics();
  if (viewId === 'viewAdminPricing') loadAdminPricing();
  if (viewId === 'viewAdminSupport') loadAdminSupportTickets();
  if (viewId === 'viewAdminLogs') loadAdminAuditLogs();
  if (viewId === 'viewAdminSocial') loadAdminSocialLinks();
  if (viewId === 'viewAdminSms') loadAdminSmsRevenue();
  if (viewId === 'viewAdminOtp') loadAdminOtpFinancials();
  if (viewId === 'viewAdminCrypto') loadAdminCryptoManagement();
  if (viewId === 'viewAdminReferrals') loadAdminReferrals();
}

// -------------------------------------------------------------
// EVENT LISTENERS
// -------------------------------------------------------------
function setupAdminEventListeners() {

  // Toggle Admin Password Visibility
  document.getElementById('toggleAdminPass')?.addEventListener('click', function () {
    const input = document.getElementById('adminPassword');
    const isPass = input.type === 'password';
    input.type = isPass ? 'text' : 'password';
    this.querySelector('i').className = isPass ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye';
  });

  // Admin Login
  document.getElementById('adminLoginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('adminEmail').value.trim();
    const password = document.getElementById('adminPassword').value;

    const btn = document.getElementById('adminLoginBtn');
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Authenticating...`;

    const { ok, data } = await adminFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    });

    btn.disabled = false;
    btn.innerHTML = `<i class="fa-solid fa-shield-halved"></i> Authenticate & Enter Console`;

    if (ok && data.success && data.user && data.user.role === 'admin') {
      AdminState.token = data.token;
      localStorage.setItem('strictwallet_admin_token', data.token);
      showAdminToast('Welcome Administrator to STRICTWALLET Control Engine', 'success');
      await initAdminConsole();
    } else if (ok && data.success && data.user && data.user.role !== 'admin') {
      showAdminToast('Access denied: Administrator privileges required.', 'error');
    } else {
      showAdminToast(data.message || 'Unauthorized: Administrator credentials required.', 'error');
    }
  });

  // Sidebar Routing
  document.querySelectorAll('#adminSidebar .nav-item[data-admin-view]').forEach(item => {
    item.addEventListener('click', () => {
      navigateAdminView(item.getAttribute('data-admin-view'));
    });
  });

  // Mobile Drawer & Backdrop Handlers
  const adminSidebar = document.getElementById('adminSidebar');
  const adminSidebarBackdrop = document.getElementById('adminSidebarBackdrop');
  const toggleAdminSidebar = () => {
    const isOpen = adminSidebar?.classList.toggle('mobile-open');
    adminSidebarBackdrop?.classList.toggle('active', !!isOpen);
  };
  const closeAdminSidebar = () => {
    adminSidebar?.classList.remove('mobile-open');
    adminSidebarBackdrop?.classList.remove('active');
  };

  document.getElementById('adminMobileToggle')?.addEventListener('click', toggleAdminSidebar);
  document.getElementById('adminSidebarCloseBtn')?.addEventListener('click', closeAdminSidebar);
  adminSidebarBackdrop?.addEventListener('click', closeAdminSidebar);

  // Refresh
  document.getElementById('btnRefreshAdminData')?.addEventListener('click', () => {
    const activeView = document.querySelector('.view-section.active-view')?.id || 'viewAdminOverview';
    navigateAdminView(activeView);
    showAdminToast('Dashboard refreshed with latest ledger data', 'info');
  });

  // Logout
  document.getElementById('btnAdminLogout')?.addEventListener('click', () => {
    if (confirm('Sign out of STRICTWALLET Administrator Console?')) {
      logoutAdmin(true);
    }
  });

  // Filter & Search bindings
  document.getElementById('adminUserSearch')?.addEventListener('input', debounce(loadAdminUsers, 300));
  document.getElementById('adminUserStatusFilter')?.addEventListener('change', loadAdminUsers);

  document.getElementById('adminTxSearch')?.addEventListener('input', debounce(loadAdminTransactions, 300));
  document.getElementById('adminTxTypeFilter')?.addEventListener('change', loadAdminTransactions);
  document.getElementById('adminTxStatusFilter')?.addEventListener('change', loadAdminTransactions);

  document.getElementById('adminSupportSearch')?.addEventListener('input', debounce(loadAdminSupportTickets, 300));
  document.getElementById('adminSupportStatusFilter')?.addEventListener('change', loadAdminSupportTickets);

  // Payments & Deposits Management Listeners
  document.getElementById('adminDepositTableSearch')?.addEventListener('input', debounce(loadAdminDeposits, 300));
  document.getElementById('adminDepositTableStatus')?.addEventListener('change', loadAdminDeposits);
  document.getElementById('btnRefreshAdminDeposits')?.addEventListener('click', loadAdminDeposits);

  // Financial Summary Listeners
  document.querySelectorAll('#financialTimeframePills button[data-timeframe]').forEach(btn => {
    btn.addEventListener('click', () => {
      const timeframe = btn.getAttribute('data-timeframe');
      document.querySelectorAll('#financialTimeframePills button[data-timeframe]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (!AdminState.financialData) {
        loadAdminFinancialSummary(timeframe);
      } else {
        renderFinancialSummaryForTimeframe(timeframe);
      }
    });
  });

  document.getElementById('btnRefreshFinancialSummary')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnRefreshFinancialSummary');
    const icon = btn?.querySelector('i');
    if (icon) icon.classList.add('fa-spin');
    try {
      await loadAdminFinancialSummary(AdminState.financialTimeframe || 'allTime', true);
      showAdminToast('Financial ledger refreshed from live transactions', 'info');
    } finally {
      if (icon) icon.classList.remove('fa-spin');
    }
  });

  document.getElementById('btnAdminDepositLookup')?.addEventListener('click', () => {
    const q = document.getElementById('adminDepositLookupInput')?.value.trim();
    if (q) lookupAdminDeposit(q);
  });

  document.getElementById('adminDepositLookupInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = e.target.value.trim();
      if (q) lookupAdminDeposit(q);
    }
  });

  document.getElementById('btnAdminDepositLookupClear')?.addEventListener('click', () => {
    const input = document.getElementById('adminDepositLookupInput');
    if (input) input.value = '';
    const resBox = document.getElementById('adminDepositLookupResult');
    if (resBox) {
      resBox.style.display = 'none';
      resBox.innerHTML = '';
    }
  });

  // Plan Management Search & Filter bindings
  document.getElementById('adminPlanSearch')?.addEventListener('input', debounce(loadAdminPricing, 300));
  document.getElementById('adminPlanNetworkFilter')?.addEventListener('change', loadAdminPricing);
  document.getElementById('adminPlanTypeFilter')?.addEventListener('change', loadAdminPricing);
  document.getElementById('adminPlanStatusFilter')?.addEventListener('change', loadAdminPricing);

  // Open Add Plan Modal
  function openAddPlanModal() {
    // Reset form fields
    const form = document.getElementById('adminAddPlanForm');
    if (form) form.reset();
    // Clear profit preview
    const profitEl = document.getElementById('addProfitPreview');
    if (profitEl) profitEl.innerText = '+₦0.00';
    openModal('adminAddPlanModal');
  }
  window.openAddPlanModal = openAddPlanModal;
  document.getElementById('btnOpenAddPlanModal')?.addEventListener('click', openAddPlanModal);

  // Live Profit Calculation for Edit Modal
  const updateEditProfit = () => {
    const cost = parseFloat(document.getElementById('editPlanCostPrice')?.value || 0);
    const selling = parseFloat(document.getElementById('editSellingPrice')?.value || 0);
    const profit = Math.round((selling - cost) * 100) / 100;
    const el = document.getElementById('editProfitPreview');
    if (el) {
      el.innerText = `${profit >= 0 ? '+' : ''}${formatNaira(profit)}`;
      el.style.color = profit >= 0 ? 'var(--accent-emerald)' : 'var(--status-error)';
    }
  };
  document.getElementById('editPlanCostPrice')?.addEventListener('input', updateEditProfit);
  document.getElementById('editSellingPrice')?.addEventListener('input', updateEditProfit);

  // Live Profit Calculation for Add Modal
  const updateAddProfit = () => {
    const cost = parseFloat(document.getElementById('addPlanCostPrice')?.value || 0);
    const selling = parseFloat(document.getElementById('addSellingPrice')?.value || 0);
    const profit = Math.round((selling - cost) * 100) / 100;
    const el = document.getElementById('addProfitPreview');
    if (el) {
      el.innerText = `${profit >= 0 ? '+' : ''}${formatNaira(profit)}`;
      el.style.color = profit >= 0 ? 'var(--accent-emerald)' : 'var(--status-error)';
    }
  };
  document.getElementById('addPlanCostPrice')?.addEventListener('input', updateAddProfit);
  document.getElementById('addSellingPrice')?.addEventListener('input', updateAddProfit);

  // Revert Plan to Default Button
  document.getElementById('btnResetPlanDefault')?.addEventListener('click', async () => {
    if (!AdminState.selectedPlanForEdit) return;
    if (!confirm(`Revert ${AdminState.selectedPlanForEdit.name} to original default settings?`)) return;

    const { ok, data } = await adminFetch(`/admin/pricing/${AdminState.selectedPlanForEdit.id}/reset`, {
      method: 'POST'
    });

    if (ok && data.success) {
      closeModal('adminEditPriceModal');
      showAdminToast(data.message, 'success');
      loadAdminPricing();
    } else {
      showAdminToast(data.message || 'Failed to revert plan', 'error');
    }
  });

  // Delete Plan from Edit Modal Button
  document.getElementById('btnDeletePlanFromModal')?.addEventListener('click', () => {
    if (!AdminState.selectedPlanForEdit) return;
    const plan = AdminState.selectedPlanForEdit;
    closeModal('adminEditPriceModal');
    deletePlan(plan.id, plan.name);
  });

  // Manual Balance Adjustment Form Submission
  document.getElementById('adminBalanceForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!AdminState.selectedUserForAdj) return;

    const type = document.getElementById('adjType').value;
    const amount = parseFloat(document.getElementById('adjAmount').value);
    const reason = document.getElementById('adjReason').value.trim();

    const { ok, data } = await adminFetch(`/admin/users/${AdminState.selectedUserForAdj.id}/adjust-balance`, {
      method: 'POST',
      body: JSON.stringify({ type, amount, reason })
    });

    if (ok && data.success) {
      closeModal('adminBalanceModal');
      showAdminToast(data.message, 'success');
      loadAdminUsers();
      document.getElementById('adminBalanceForm').reset();
    } else {
      showAdminToast(data.message || 'Balance adjustment failed', 'error');
    }
  });

  // Edit Pricing & Plan Form Submission
  document.getElementById('adminEditPriceForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!AdminState.selectedPlanForEdit) return;

    const network = document.getElementById('editPlanNetwork').value;
    const planType = document.getElementById('editPlanType').value.trim();
    const size = document.getElementById('editPlanSize').value.trim();
    const name = document.getElementById('editPlanNameInput').value.trim();
    const providerPlanId = document.getElementById('editPlanIdInput').value.trim();
    const validity = document.getElementById('editPlanValidity').value.trim();
    const costPrice = parseFloat(document.getElementById('editPlanCostPrice').value);
    const sellingPrice = parseFloat(document.getElementById('editSellingPrice').value);
    const status = document.getElementById('editPlanStatus').value;

    const { ok, data } = await adminFetch(`/admin/pricing/${AdminState.selectedPlanForEdit.id}`, {
      method: 'POST',
      body: JSON.stringify({
        network,
        planType,
        size,
        name,
        providerPlanId,
        validity,
        costPrice,
        sellingPrice,
        status
      })
    });

    if (ok && data.success) {
      closeModal('adminEditPriceModal');
      showAdminToast(data.message, 'success');
      loadAdminPricing();
    } else {
      showAdminToast(data.message || 'Failed to update plan configurations', 'error');
    }
  });

  // Add New Data Plan Form Submission
  document.getElementById('adminAddPlanForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();

    const network = document.getElementById('addPlanNetwork').value;
    const planType = document.getElementById('addPlanType').value.trim();
    const size = document.getElementById('addPlanSize').value.trim();
    const name = document.getElementById('addPlanName').value.trim();
    const providerPlanId = document.getElementById('addPlanIdInput').value.trim();
    const validity = document.getElementById('addPlanValidity').value.trim();
    const costPrice = parseFloat(document.getElementById('addPlanCostPrice').value);
    const sellingPrice = parseFloat(document.getElementById('addSellingPrice').value);
    const status = document.getElementById('addPlanStatus').value;

    const { ok, data } = await adminFetch('/admin/pricing', {
      method: 'POST',
      body: JSON.stringify({
        network,
        planType,
        size,
        name,
        providerPlanId,
        validity,
        costPrice,
        sellingPrice,
        status
      })
    });

    if (ok && data.success) {
      closeModal('adminAddPlanModal');
      document.getElementById('adminAddPlanForm').reset();
      showAdminToast(data.message, 'success');
      loadAdminPricing();
    } else {
      showAdminToast(data.message || 'Failed to create plan', 'error');
    }
  });

  // Admin Ticket Reply Submission
  document.getElementById('adminTicketReplyForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('adminTicketReplyInput');
    const message = input.value.trim();

    if (!message || !AdminState.activeAdminTicketId) return;

    const { ok, data } = await adminFetch(`/support/ticket/${AdminState.activeAdminTicketId}/reply`, {
      method: 'POST',
      body: JSON.stringify({ message })
    });

    if (ok && data.success) {
      input.value = '';
      await loadAdminTicketChat(AdminState.activeAdminTicketId);
    } else {
      showAdminToast(data.message || 'Error sending reply', 'error');
    }
  });

  // Ticket Status Actions in Admin Modal
  document.getElementById('btnMarkTicketResolved')?.addEventListener('click', async () => {
    if (!AdminState.activeAdminTicketId) return;
    const { ok, data } = await adminFetch(`/admin/support/tickets/${AdminState.activeAdminTicketId}/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'Resolved' })
    });
    if (ok && data.success) {
      showAdminToast(data.message, 'success');
      closeModal('adminTicketModal');
      loadAdminSupportTickets();
    }
  });

  document.getElementById('btnMarkTicketClosed')?.addEventListener('click', async () => {
    if (!AdminState.activeAdminTicketId) return;
    const { ok, data } = await adminFetch(`/admin/support/tickets/${AdminState.activeAdminTicketId}/status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'Closed' })
    });
    if (ok && data.success) {
      showAdminToast(data.message, 'success');
      closeModal('adminTicketModal');
      loadAdminSupportTickets();
    }
  });

  // Social Media Management Form Submit & Button
  document.getElementById('btnOpenAddSocialModal')?.addEventListener('click', openAddSocialModal);

  document.getElementById('adminSocialForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('socialEditId').value;
    const platform = document.getElementById('socialPlatform').value;
    const name = document.getElementById('socialName').value.trim();
    const actionText = document.getElementById('socialActionText').value.trim();
    const url = document.getElementById('socialUrl').value.trim();
    const order = parseInt(document.getElementById('socialOrder').value, 10) || 1;
    const enabled = document.getElementById('socialStatus').value === 'true';

    const btn = document.getElementById('btnSaveSocialLink');
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Saving...`;

    const { ok, data } = await adminFetch('/admin/social-links', {
      method: 'POST',
      body: JSON.stringify({ id: id || undefined, platform, name, actionText, url, order, enabled })
    });

    btn.disabled = false;
    btn.innerHTML = `<i class="fa-solid fa-floppy-disk"></i> Save Channel`;

    if (ok && data.success) {
      closeModal('adminSocialModal');
      showAdminToast(data.message || 'Social media channel saved successfully!', 'success');
      loadAdminSocialLinks();
    } else {
      showAdminToast(data.message || 'Failed to save social channel', 'error');
    }
  });

  // OTP Financial Filter Listeners
  document.getElementById('admOtpTimeframe')?.addEventListener('change', (e) => {
    const rangeContainer = document.getElementById('admOtpDateRangeContainer');
    if (rangeContainer) {
      rangeContainer.style.display = e.target.value === 'custom' ? 'flex' : 'none';
    }
    loadAdminOtpFinancials();
  });
  document.getElementById('admOtpStatusFilter')?.addEventListener('change', loadAdminOtpFinancials);
  document.getElementById('admOtpPurposeFilter')?.addEventListener('change', loadAdminOtpFinancials);
}

function debounce(func, wait) {
  let timeout;
  return function (...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), wait);
  };
}

// -------------------------------------------------------------
// 1. OVERVIEW & ANALYTICS
// -------------------------------------------------------------
async function loadAdminOverview() {
  const { ok, data } = await adminFetch('/admin/stats');
  if (!ok || !data.success) return;

  const s = data.stats;
  AdminState.stats = s;

  // Master Overview KPI Cards
  const elUsers = document.getElementById('statAdminTotalUsers');
  if (elUsers) elUsers.innerText = (s.totalUsers || 0).toLocaleString();

  const elPlatVol = document.getElementById('statAdminTotalPlatformVolume');
  if (elPlatVol) elPlatVol.innerText = formatNaira(s.totalPlatformVolume || 0);

  const elRev = document.getElementById('statAdminTotalRevenue');
  if (elRev) elRev.innerText = formatNaira(s.totalRevenue || 0);

  const elProfit = document.getElementById('statAdminTotalProfit');
  if (elProfit) elProfit.innerText = formatNaira(s.totalProfit || 0);

  // Secondary Cards
  const elAirSales = document.getElementById('statAdminAirtimeSales');
  if (elAirSales) elAirSales.innerText = formatNaira(s.totalAirtimeSales || 0);

  const elAirProfit = document.getElementById('statAdminAirtimeProfit');
  if (elAirProfit) elAirProfit.innerText = `+${formatNaira(s.totalAirtimeProfit || 0)}`;

  const elDataSales = document.getElementById('statAdminDataSales');
  if (elDataSales) elDataSales.innerText = formatNaira(s.totalDataSales || 0);

  const elDataProfit = document.getElementById('statAdminDataProfit');
  if (elDataProfit) elDataProfit.innerText = `+${formatNaira(s.totalDataProfit || 0)}`;

  const elDeposits = document.getElementById('statAdminTotalDeposits');
  if (elDeposits) elDeposits.innerText = formatNaira(s.totalDeposits || 0);

  const elDepCharges = document.getElementById('statAdminDepositCharges');
  if (elDepCharges) elDepCharges.innerText = formatNaira(s.totalDepositCharges || 0);

  const elTx = document.getElementById('statAdminTotalTx');
  if (elTx) elTx.innerText = (s.totalTransactions || 0).toLocaleString();

  const elTickets = document.getElementById('statAdminOpenTickets');
  if (elTickets) elTickets.innerText = (s.openTickets || 0).toLocaleString();

  // REQUIREMENT 2: DASHBOARD SMS FINANCIAL SUMMARY (Visible directly on main dashboard)
  const sms = data.smsSummary || {};
  const setEl = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.innerText = val;
  };

  setEl('dashSmsTotalProcessed', (sms.totalProcessed || 0).toLocaleString());
  setEl('dashSmsDelivered', (sms.successfullyDelivered || sms.totalDelivered || 0).toLocaleString());
  setEl('dashSmsFailed', (sms.failedUncharged || sms.totalFailed || 0).toLocaleString());
  setEl('dashSmsCharged', (sms.totalChargedToCustomers || sms.totalCharged || 0).toLocaleString());
  setEl('dashSmsRevenue', formatNaira(sms.revenue || 0));
  setEl('dashSmsExpenses', formatNaira(sms.expenses || 0));
  setEl('dashSmsProfit', `+${formatNaira(sms.grossProfit || 0)}`);

  setEl('dashSmsDailyProfit', `+${formatNaira(sms.dailyProfit || 0)}`);
  setEl('dashSmsWeeklyProfit', `+${formatNaira(sms.weeklyProfit || 0)}`);
  setEl('dashSmsMonthlyProfit', `+${formatNaira(sms.monthlyProfit || 0)}`);
  setEl('dashSmsAllTimeProfit', `+${formatNaira(sms.allTimeProfit || 0)}`);

  // Render Chart
  renderAdminChart(data.chartData || []);

  // Load Strowallet Virtual Account Suspension Status
  loadAdminVaStatus();
}

async function loadAdminVaStatus() {
  try {
    const { ok, data } = await adminFetch('/admin/virtual-accounts/status');
    if (!ok || !data.success) return;
    const badgeEl = document.getElementById('adminVaSuspensionBadge');
    const heldEl = document.getElementById('adminVaSuspensionHeldCount');
    if (badgeEl) {
      if (data.suspended) {
        badgeEl.className = 'badge';
        badgeEl.style.background = '#ef4444';
        badgeEl.style.color = '#FFF';
        badgeEl.innerText = 'TEMPORARILY SUSPENDED';
      } else {
        badgeEl.className = 'badge';
        badgeEl.style.background = '#10b981';
        badgeEl.style.color = '#060B19';
        badgeEl.innerText = 'ACTIVE';
      }
    }
    if (heldEl) {
      heldEl.innerText = `Held Transfers: ${data.heldTransfersCount || 0}`;
    }
  } catch (err) {
    console.warn('[Admin VA Status] Load error:', err);
  }
}
window.loadAdminVaStatus = loadAdminVaStatus;

// -------------------------------------------------------------
// 1B. FINANCIAL SUMMARY & TOTAL PROFIT LEDGER (REQUIREMENT 1)
// -------------------------------------------------------------
window.loadAdminFinancialSummary = async function (selectedTimeframe = 'allTime', forceRefresh = false) {
  const refreshBtn = document.getElementById('btnRefreshFinancialSummary');
  const refreshIcon = refreshBtn?.querySelector('i');
  if (refreshIcon) refreshIcon.classList.add('fa-spin');

  try {
    if (forceRefresh || !AdminState.financialData) {
      const { ok, data } = await adminFetch('/admin/financial-summary');
      if (!ok || !data.success) {
        showAdminToast(data?.message || 'Failed to load financial ledger data.', 'error');
        return;
      }
      AdminState.financialData = data;
    }

    AdminState.financialTimeframe = selectedTimeframe;

    // Sync button active state
    document.querySelectorAll('#financialTimeframePills button[data-timeframe]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-timeframe') === selectedTimeframe);
    });

    renderFinancialSummaryForTimeframe(selectedTimeframe);
  } finally {
    if (refreshIcon) refreshIcon.classList.remove('fa-spin');
  }
};

function renderFinancialSummaryForTimeframe(timeframe = 'allTime') {
  const fin = AdminState.financialData;
  if (!fin) return;

  AdminState.financialTimeframe = timeframe;
  const period = fin[timeframe] || fin.allTime;
  if (!period) return;

  const s = period.services || {};
  const allTimePeriod = fin.allTime || period;
  const allS = allTimePeriod.services || {};

  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.innerText = val;
  };

  // 1. Master Totals Grid (4 High-Level Cards)
  setVal('finStatTotalRevenue', formatNaira(period.totalRevenue || 0));
  setVal('finStatTotalExpenses', formatNaira(period.totalExpenses || 0));
  setVal('finStatTotalGrossProfit', formatNaira(period.totalGrossProfit || 0));
  setVal('finStatTotalNetProfit', formatNaira(period.totalNetProfit || 0));

  // 2. Individual Service Profits Summary
  setVal('finStatAirtimeProfit', `+${formatNaira(s.airtime?.grossProfit || 0)}`);
  setVal('finStatAirtimeVolume', formatNaira(s.airtime?.volume || 0));

  setVal('finStatDataProfit', `+${formatNaira(s.data?.grossProfit || 0)}`);
  setVal('finStatDataVolume', formatNaira(s.data?.volume || 0));

  setVal('finStatDepositCharges', formatNaira(s.deposits?.applicableChargesCollected || 0));
  setVal('finStatDepositProfit', `+${formatNaira(s.deposits?.depositProfit || 0)}`);

  setVal('finStatWithdrawalProfit', `+${formatNaira(s.withdrawals?.withdrawalProfit || 0)}`);

  setVal('finStatSmsProfit', `+${formatNaira(s.sms?.grossProfit || 0)}`);
  setVal('finStatSmsRevenue', formatNaira(s.sms?.revenue || 0));

  setVal('finStatEventProfit', `+${formatNaira(s.events?.eventProfit || s.events?.commissionRevenue || s.events?.commissionProfit || 0)}`);

  // 3. Platform Volume vs Customer Funds Under Management
  setVal('finStatPlatformVolume', formatNaira(period.totalPlatformVolume || 0));
  setVal('finStatNetCustomerCredits', formatNaira(s.deposits?.netAmountsCredited || 0));

  // 4. SMS Deep-Dive Table (Selected Period & All-Time)
  setVal('finSmsPeriodProcessed', (s.sms?.totalProcessed || 0).toLocaleString());
  setVal('finSmsPeriodDelivered', (s.sms?.successfullyDelivered || s.sms?.totalDelivered || 0).toLocaleString());
  setVal('finSmsPeriodFailed', (s.sms?.failedUncharged || s.sms?.totalFailed || 0).toLocaleString());
  setVal('finSmsPeriodCharged', (s.sms?.totalChargedToCustomers || s.sms?.totalCharged || 0).toLocaleString());
  setVal('finSmsPeriodRevenue', formatNaira(s.sms?.revenue || 0));
  setVal('finSmsPeriodExpenses', formatNaira(s.sms?.expenses || 0));
  setVal('finSmsPeriodProfit', `+${formatNaira(s.sms?.grossProfit || 0)}`);

  const smsAll = allS.sms || {};
  setVal('finSmsAllProcessed', (smsAll.totalProcessed || 0).toLocaleString());
  setVal('finSmsAllDelivered', (smsAll.successfullyDelivered || smsAll.totalDelivered || 0).toLocaleString());
  setVal('finSmsAllFailed', (smsAll.failedUncharged || smsAll.totalFailed || 0).toLocaleString());
  setVal('finSmsAllCharged', (smsAll.totalChargedToCustomers || smsAll.totalCharged || 0).toLocaleString());
  setVal('finSmsAllRevenue', formatNaira(smsAll.revenue || 0));
  setVal('finSmsAllExpenses', formatNaira(smsAll.expenses || 0));
  setVal('finSmsAllProfit', `+${formatNaira(smsAll.grossProfit || 0)}`);

  // 5. Bank Withdrawal Economics
  const wth = s.withdrawals || {};
  setVal('finWthVolume', formatNaira(wth.totalVolume || 0));
  setVal('finWthSuccCount', (wth.successfulCount || wth.successfulWithdrawals || 0).toLocaleString());
  setVal('finWthCharges', formatNaira(wth.customerChargesCollected || wth.withdrawalChargesCollected || 0));
  setVal('finWthCost', formatNaira(wth.apiCosts || wth.apiProviderCost || 0));
  setVal('finWthProfit', `+${formatNaira(wth.withdrawalProfit || 0)}`);

  setVal('finWthStatusSucc', `${(wth.successfulCount || wth.successfulWithdrawals || 0).toLocaleString()} (${formatNaira(wth.totalVolume || 0)})`);
  setVal('finWthStatusPending', `${(wth.pendingCount || 0).toLocaleString()} (${formatNaira(wth.pendingVolume || 0)})`);
  setVal('finWthStatusFailed', `${(wth.failedCount || 0).toLocaleString()} (${formatNaira(wth.failedVolume || 0)})`);
  setVal('finWthStatusReversed', `${(wth.reversedCount || 0).toLocaleString()} (${formatNaira(wth.reversedVolume || 0)})`);

  // 6. Deposits & Virtual Account Charges
  const dep = s.deposits || {};
  setVal('finDepGrossVolume', formatNaira(dep.incomingDepositVolume || 0));
  setVal('finDepSuccCount', (dep.successfulDepositsCount || dep.successfulDeposits || 0).toLocaleString());
  setVal('finDepNetCredited', formatNaira(dep.netAmountsCredited || 0));
  setVal('finDepCharges', formatNaira(dep.applicableChargesCollected || 0));
  setVal('finDepProfit', `+${formatNaira(dep.depositProfit || 0)}`);

  setVal('finDepStatusPending', `${(dep.pendingCount || 0).toLocaleString()} (${formatNaira(dep.pendingVolume || 0)})`);
  setVal('finDepStatusFailed', `${(dep.failedCount || 0).toLocaleString()} (${formatNaira(dep.failedVolume || 0)})`);
  setVal('finDepStatusCancelled', `${(dep.reversedCount || 0).toLocaleString()} (${formatNaira(dep.reversedVolume || 0)})`);

  // 7. Airtime & Data VTU Reselling Table
  const air = s.airtime || {};
  setVal('finAirtimeCount', (air.successfulTransactions || air.successfulCount || 0).toLocaleString());
  setVal('finAirtimeVolumeTable', formatNaira(air.volume || 0));
  setVal('finAirtimeCostTable', formatNaira(air.cost || air.expenses || 0));
  setVal('finAirtimeProfitTable', `+${formatNaira(air.grossProfit || 0)}`);

  const dat = s.data || {};
  setVal('finDataCount', (dat.successfulTransactions || dat.successfulCount || 0).toLocaleString());
  setVal('finDataVolumeTable', formatNaira(dat.volume || 0));
  setVal('finDataCostTable', formatNaira(dat.cost || dat.expenses || 0));
  setVal('finDataProfitTable', `+${formatNaira(dat.grossProfit || 0)}`);

  // 8. Event Ticketing & Creator Services
  const ev = s.events || {};
  setVal('finEvGrossSales', formatNaira(ev.grossTicketSales || 0));
  setVal('finEvTicketsSold', (ev.totalTicketsSold || 0).toLocaleString());
  setVal('finEvCreatorEarnings', formatNaira(ev.creatorEarningsLiability || 0));
  setVal('finEvCommissionProfit', `+${formatNaira(ev.commissionProfit || ev.commissionRevenue || ev.eventProfit || 0)}`);

  // 9. Master Reconciliation Audit Badge
  const badgeEl = document.getElementById('finReconciliationBadge');
  if (badgeEl) {
    if (period.reconciles) {
      badgeEl.className = 'badge badge-success';
      badgeEl.innerHTML = '<i class="fa-solid fa-check-double"></i> 100% RECONCILED';
      badgeEl.style.padding = '6px 14px';
    } else {
      badgeEl.className = 'badge badge-danger';
      badgeEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> Discrepancy (${formatNaira(period.discrepancy || 0)})`;
      badgeEl.style.padding = '6px 14px';
    }
  }
}
window.renderFinancialSummaryForTimeframe = renderFinancialSummaryForTimeframe;

function renderAdminChart(chartData) {
  const ctx = document.getElementById('adminSalesChart');
  if (!ctx) return;

  if (AdminState.chartInstance) {
    AdminState.chartInstance.destroy();
  }

  const labels = chartData.map(d => {
    const dt = new Date(d.date);
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  });
  const sales = chartData.map(d => d.sales);
  const profit = chartData.map(d => d.profit);

  AdminState.chartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Sales Revenue (₦)',
          data: sales,
          borderColor: '#38BDF8',
          backgroundColor: 'rgba(56, 189, 248, 0.1)',
          fill: true,
          tension: 0.35,
          pointBackgroundColor: '#38BDF8',
          pointRadius: 4
        },
        {
          label: 'Net Platform Profit (₦)',
          data: profit,
          borderColor: '#00D09C',
          backgroundColor: 'rgba(0, 208, 156, 0.15)',
          fill: true,
          tension: 0.35,
          pointBackgroundColor: '#00D09C',
          pointRadius: 5
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: { color: '#94A3B8', font: { family: "'Plus Jakarta Sans', sans-serif", size: 12 } }
        }
      },
      scales: {
        x: {
          grid: { color: 'rgba(255, 255, 255, 0.05)' },
          ticks: { color: '#94A3B8' }
        },
        y: {
          grid: { color: 'rgba(255, 255, 255, 0.05)' },
          ticks: {
            color: '#94A3B8',
            callback: value => '₦' + value.toLocaleString()
          }
        }
      }
    }
  });
}

// -------------------------------------------------------------
// 2. USER MANAGEMENT
// -------------------------------------------------------------
async function loadAdminUsers() {
  const search = document.getElementById('adminUserSearch')?.value.trim() || '';
  const status = document.getElementById('adminUserStatusFilter')?.value || 'all';

  const { ok, data } = await adminFetch(`/admin/users?search=${encodeURIComponent(search)}&status=${status}`);
  const tbody = document.getElementById('adminUsersTableBody');
  if (!tbody) return;

  if (ok && data.success && data.users.length > 0) {
    tbody.innerHTML = data.users.map(u => {
      const isSuspended = u.status === 'suspended';
      const badgeClass = isSuspended ? 'badge-danger' : 'badge-success';

      return `
        <tr>
          <td>
            <strong style="color: #FFF;">${u.fullName}</strong>
            <div style="font-size: 0.75rem; color: var(--text-muted);">${u.email}</div>
          </td>
          <td>${u.phone || '-'}</td>
          <td>
            <strong style="color: var(--accent-blue-light); font-size: 0.82rem;">${u.virtualBankName || 'Sterling Bank'}</strong>
            <div style="font-family: var(--font-mono); color: #FFF;">${u.virtualAccountNumber || 'Not Generated'}</div>
          </td>
          <td style="font-family: var(--font-mono); font-weight: 700; color: var(--accent-emerald);">
            ${formatNaira(u.walletBalance)}
          </td>
          <td><span class="badge ${badgeClass}">${u.status}</span></td>
          <td>
            <div style="display: flex; gap: 6px;">
              <button class="btn btn-outline btn-sm" onclick='openBalanceModal(${JSON.stringify(u).replace(/'/g, "&apos;")})'>
                <i class="fa-solid fa-wallet"></i> Adjust
              </button>
              <button class="btn ${isSuspended ? 'btn-primary' : 'btn-danger'} btn-sm" onclick="toggleUserStatus('${u.id}', '${isSuspended ? 'active' : 'suspended'}')">
                <i class="fa-solid ${isSuspended ? 'fa-user-check' : 'fa-user-slash'}"></i> ${isSuspended ? 'Activate' : 'Suspend'}
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  } else {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 28px; color: var(--text-muted);">No users found.</td></tr>`;
  }
}

window.openBalanceModal = function (user) {
  AdminState.selectedUserForAdj = user;
  document.getElementById('adjUserName').innerText = `${user.fullName} (${user.email})`;
  document.getElementById('adjUserBalance').innerText = formatNaira(user.walletBalance);
  document.getElementById('adjAmount').value = '';
  document.getElementById('adjReason').value = '';
  openModal('adminBalanceModal');
};

window.toggleUserStatus = async function (userId, newStatus) {
  if (!confirm(`Are you sure you want to set this user status to ${newStatus.toUpperCase()}?`)) return;

  const { ok, data } = await adminFetch(`/admin/users/${userId}/status`, {
    method: 'POST',
    body: JSON.stringify({ status: newStatus })
  });

  if (ok && data.success) {
    showAdminToast(data.message, 'success');
    loadAdminUsers();
  } else {
    showAdminToast(data.message || 'Status update failed', 'error');
  }
};

// -------------------------------------------------------------
// 3. MASTER TRANSACTION LEDGER
// -------------------------------------------------------------
async function loadAdminTransactions() {
  const search = document.getElementById('adminTxSearch')?.value.trim() || '';
  const type = document.getElementById('adminTxTypeFilter')?.value || 'all';
  const status = document.getElementById('adminTxStatusFilter')?.value || 'all';

  const { ok, data } = await adminFetch(`/admin/transactions?search=${encodeURIComponent(search)}&type=${type}&status=${status}`);
  const tbody = document.getElementById('adminTransactionsTableBody');
  if (!tbody) return;

  if (ok && data.success && data.transactions.length > 0) {
    tbody.innerHTML = data.transactions.map(tx => {
      let badgeClass = tx.status === 'Successful' ? 'badge-success' : tx.status === 'Pending' ? 'badge-warning' : 'badge-danger';

      return `
        <tr>
          <td><code style="color: var(--accent-emerald); font-size: 0.78rem;">${tx.id}</code></td>
          <td>
            <strong style="color: #FFF;">${tx.userFullName || 'User'}</strong>
            <div style="font-size: 0.72rem; color: var(--text-muted);">${tx.userEmail || ''}</div>
          </td>
          <td>
            <span style="text-transform: capitalize; font-weight: 700;">${tx.type}</span>
            ${tx.network ? `<span style="font-size: 0.75rem; color: var(--accent-blue-light); display: block;">${tx.network}</span>` : ''}
          </td>
          <td>${tx.phoneNumber || tx.virtualAccountNumber || '-'}</td>
          <td style="font-family: var(--font-mono); color: var(--text-muted);">${formatNaira(tx.costPrice)}</td>
          <td style="font-family: var(--font-mono); font-weight: 700; color: #FFF;">${formatNaira(tx.sellingPrice || tx.amount)}</td>
          <td style="font-family: var(--font-mono); font-weight: 700; color: var(--accent-emerald);">${formatNaira(tx.profit)}</td>
          <td><span class="badge ${badgeClass}">${tx.status}</span></td>
          <td style="font-size: 0.78rem; color: var(--text-muted);">${formatDateTime(tx.createdAt)}</td>
        </tr>
      `;
    }).join('');
  } else {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; padding: 28px; color: var(--text-muted);">No matching ledger entries found.</td></tr>`;
  }
}

// -------------------------------------------------------------
// 4. PRICING & PROFIT MATRIX
// -------------------------------------------------------------
async function loadAdminPricing() {
  const search = document.getElementById('adminPlanSearch')?.value.trim() || '';
  const network = document.getElementById('adminPlanNetworkFilter')?.value || 'all';
  const planType = document.getElementById('adminPlanTypeFilter')?.value || 'all';
  const status = document.getElementById('adminPlanStatusFilter')?.value || 'all';

  const { ok, data } = await adminFetch(`/admin/pricing?search=${encodeURIComponent(search)}&network=${network}&planType=${encodeURIComponent(planType)}&status=${status}`);
  const tbody = document.getElementById('adminPricingTableBody');
  if (!tbody) return;

  if (ok && data.success && data.plans.length > 0) {
    tbody.innerHTML = data.plans.map(p => {
      const isActive = p.status === 'active';
      const profit = Math.round((parseFloat(p.sellingPrice) - parseFloat(p.costPrice)) * 100) / 100;
      const safePlanStr = JSON.stringify(p).replace(/'/g, "&apos;");

      return `
        <tr>
          <td><strong style="color: var(--accent-blue-light); font-weight: 800;">${p.network}</strong></td>
          <td><span class="badge" style="background: rgba(255, 255, 255, 0.08); color: #FFF; font-weight: 700;">${p.planType || 'SME'}</span></td>
          <td>
            <strong style="color: #FFF;">${p.name}</strong>
            <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;"><i class="fa-regular fa-clock"></i> ${p.validity}</div>
          </td>
          <td><code style="color: var(--accent-emerald); font-size: 0.8rem;">${p.providerPlanId || '-'}</code></td>
          <td style="font-family: var(--font-mono); color: #38BDF8;">${formatNaira(p.costPrice)}</td>
          <td style="font-family: var(--font-mono); font-weight: 700; color: #FFF; font-size: 0.95rem;">${formatNaira(p.sellingPrice)}</td>
          <td style="font-family: var(--font-mono); font-weight: 700; color: ${profit >= 0 ? 'var(--accent-emerald)' : 'var(--status-error)'};">
            ${profit >= 0 ? '+' : ''}${formatNaira(profit)}
          </td>
          <td>
            <span class="badge ${isActive ? 'badge-success' : 'badge-danger'}">
              <i class="fa-solid ${isActive ? 'fa-circle-check' : 'fa-circle-xmark'}"></i> ${isActive ? 'Active' : 'Suspended'}
            </span>
          </td>
          <td>
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              <button class="btn btn-outline btn-sm" onclick='openEditPriceModal(${safePlanStr})' title="Edit Plan">
                <i class="fa-solid fa-pen-to-square"></i> Edit
              </button>
              ${isActive ? `
                <button class="btn btn-sm" onclick="togglePlanStatus('${p.id}', 'inactive', '${p.name.replace(/'/g, "\\'")}')" style="background: rgba(245, 158, 11, 0.15); color: #F59E0B; border: 1px solid rgba(245, 158, 11, 0.4);" title="Suspend this plan">
                  <i class="fa-solid fa-ban"></i> Suspend
                </button>
              ` : `
                <button class="btn btn-primary btn-sm" onclick="togglePlanStatus('${p.id}', 'active', '${p.name.replace(/'/g, "\\'")}')" title="Reactivate this plan">
                  <i class="fa-solid fa-check"></i> Activate
                </button>
              `}
              <button class="btn btn-danger btn-sm" onclick="deletePlan('${p.id}', '${p.name.replace(/'/g, "\\'")}')" title="Permanently Delete Plan">
                <i class="fa-solid fa-trash"></i> Delete
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  } else {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; padding: 28px; color: var(--text-muted);">No data plans found matching your search and filter criteria.</td></tr>`;
  }
}

window.openEditPriceModal = function (plan) {
  AdminState.selectedPlanForEdit = plan;
  document.getElementById('editPlanNetwork').value = plan.network || 'MTN';
  document.getElementById('editPlanType').value = plan.planType || 'SME';
  document.getElementById('editPlanSize').value = plan.size || '';
  document.getElementById('editPlanNameInput').value = plan.name || '';
  document.getElementById('editPlanIdInput').value = plan.providerPlanId || '';
  document.getElementById('editPlanValidity').value = plan.validity || '30 Days';
  document.getElementById('editPlanCostPrice').value = plan.costPrice || 0;
  document.getElementById('editSellingPrice').value = plan.sellingPrice || 0;
  document.getElementById('editPlanStatus').value = plan.status || 'active';

  const cost = parseFloat(plan.costPrice || 0);
  const selling = parseFloat(plan.sellingPrice || 0);
  const profit = Math.round((selling - cost) * 100) / 100;
  const el = document.getElementById('editProfitPreview');
  if (el) {
    el.innerText = `${profit >= 0 ? '+' : ''}${formatNaira(profit)}`;
    el.style.color = profit >= 0 ? 'var(--accent-emerald)' : 'var(--status-error)';
  }

  openModal('adminEditPriceModal');
};

window.togglePlanStatus = async function (planId, newStatus, planName) {
  const isActivating = newStatus === 'active';
  const actionText = isActivating ? 'reactivate' : 'suspend';
  const displayName = planName ? ` "${planName}"` : '';

  if (!confirm(`Are you sure you want to ${actionText} this data plan${displayName}?`)) return;

  const { ok, data } = await adminFetch(`/admin/pricing/${planId}/status`, {
    method: 'POST',
    body: JSON.stringify({ status: newStatus })
  });

  if (ok && data.success) {
    showAdminToast(data.message || `Plan ${isActivating ? 'activated' : 'suspended'} successfully!`, 'success');
    loadAdminPricing();
  } else {
    showAdminToast(data.message || `Failed to ${actionText} plan`, 'error');
  }
};

window.deletePlan = async function (planId, planName) {
  const displayName = planName ? ` "${planName}"` : '';
  if (!confirm(`Are you sure you want to delete this plan${displayName}?\n\nThis action cannot be undone and will immediately remove the plan from the database, Admin Panel, and User Interface.`)) {
    return;
  }

  const { ok, data } = await adminFetch(`/admin/pricing/${planId}`, { method: 'DELETE' });
  if (ok && data.success) {
    showAdminToast(data.message || 'Plan permanently deleted successfully', 'success');
    loadAdminPricing();
  } else {
    showAdminToast(data.message || 'Failed to delete plan', 'error');
  }
};

// -------------------------------------------------------------
// 5. SUPPORT TICKETS MANAGEMENT
// -------------------------------------------------------------
async function loadAdminSupportTickets() {
  const search = document.getElementById('adminSupportSearch')?.value.trim() || '';
  const status = document.getElementById('adminSupportStatusFilter')?.value || 'all';

  const { ok, data } = await adminFetch(`/admin/support/tickets?search=${encodeURIComponent(search)}&status=${status}`);
  const tbody = document.getElementById('adminSupportTableBody');
  if (!tbody) return;

  if (ok && data.success && data.tickets.length > 0) {
    tbody.innerHTML = data.tickets.map(t => {
      let badgeClass = t.status === 'Open' ? 'badge-info' : t.status === 'Resolved' ? 'badge-success' : 'badge-warning';

      return `
        <tr>
          <td><code style="color: var(--accent-emerald);">${t.ticketNumber}</code></td>
          <td>
            <strong style="color: #FFF;">${t.userName || 'User'}</strong>
            <div style="font-size: 0.75rem; color: var(--text-muted);">${t.userEmail || ''}</div>
          </td>
          <td><strong>${t.subject}</strong></td>
          <td>${t.category}</td>
          <td><span class="badge ${badgeClass}">${t.status}</span></td>
          <td style="font-size: 0.78rem; color: var(--text-muted);">${formatDateTime(t.createdAt)}</td>
          <td>
            <button class="btn btn-outline btn-sm" onclick="openAdminTicketChat('${t.id}', '${t.ticketNumber}', '${t.subject.replace(/'/g, "&apos;")}', '${(t.userName || 'User').replace(/'/g, "&apos;")}')">
              <i class="fa-solid fa-comments"></i> Manage & Chat
            </button>
          </td>
        </tr>
      `;
    }).join('');
  } else {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 28px; color: var(--text-muted);">No support tickets found.</td></tr>`;
  }
}

window.openAdminTicketChat = async function (ticketId, ticketNumber, subject, customerName) {
  AdminState.activeAdminTicketId = ticketId;
  document.getElementById('admChatTicketNumber').innerText = `Ticket #${ticketNumber}`;
  document.getElementById('admChatTicketSubject').innerText = subject;
  document.getElementById('admChatCustomerName').innerText = customerName;
  openModal('adminTicketModal');
  await loadAdminTicketChat(ticketId);
};

async function loadAdminTicketChat(ticketId) {
  const container = document.getElementById('adminTicketChatContainer');
  const { ok, data } = await adminFetch(`/support/ticket/${ticketId}`);

  if (ok && data.success) {
    if (data.messages.length === 0) {
      container.innerHTML = `<div style="text-align: center; color: var(--text-muted); padding: 20px;">No messages in this ticket yet.</div>`;
      return;
    }

    container.innerHTML = data.messages.map(m => `
      <div class="chat-bubble ${m.senderRole === 'admin' ? 'admin' : 'user'}" style="${m.senderRole === 'admin' ? 'background: rgba(0, 208, 156, 0.15); border: 1px solid rgba(0, 208, 156, 0.3);' : ''}">
        <strong style="font-size: 0.75rem; opacity: 0.8; display: block; margin-bottom: 3px;">
          ${m.senderRole === 'admin' ? 'Administrator (You)' : (m.senderName || 'Customer')}
        </strong>
        <div>${m.message}</div>
        <span class="chat-time">${formatDateTime(m.createdAt)}</span>
      </div>
    `).join('');

    container.scrollTop = container.scrollHeight;
  }
}

// -------------------------------------------------------------
// 6. AUDIT LOGS
// -------------------------------------------------------------
async function loadAdminAuditLogs() {
  const { ok, data } = await adminFetch('/admin/audit-logs');
  const tbody = document.getElementById('adminAuditLogsTableBody');
  if (!tbody) return;

  if (ok && data.success && data.logs.length > 0) {
    tbody.innerHTML = data.logs.map(l => `
      <tr>
        <td style="font-size: 0.78rem; color: var(--text-muted);">${formatDateTime(l.timestamp)}</td>
        <td><strong style="color: var(--accent-blue-light);">${l.adminEmail || 'admin'}</strong></td>
        <td><code style="color: var(--accent-emerald);">${l.action}</code></td>
        <td style="color: #FFF;">${l.description}</td>
      </tr>
    `).join('');
  } else {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; padding: 28px; color: var(--text-muted);">No audit logs recorded yet.</td></tr>`;
  }
}

// -------------------------------------------------------------
// 7. SOCIAL MEDIA MANAGEMENT
// -------------------------------------------------------------
async function loadAdminSocialLinks() {
  const { ok, data } = await adminFetch('/admin/social-links');
  const tbody = document.getElementById('adminSocialTableBody');
  if (!tbody) return;

  if (ok && data.success && data.links.length > 0) {
    tbody.innerHTML = data.links.map(s => {
      const isEnabled = s.enabled === true;
      const safeLinkStr = JSON.stringify(s).replace(/'/g, "&apos;");

      return `
        <tr>
          <td>
            <div style="display: flex; align-items: center; gap: 10px;">
              <i class="${s.icon || 'fa-solid fa-globe'}" style="font-size: 1.3rem; color: var(--accent-emerald);"></i>
              <strong style="color: #FFF;">${s.platform}</strong>
            </div>
          </td>
          <td>
            <strong style="color: #FFF;">${s.name}</strong>
          </td>
          <td><span class="badge" style="background: rgba(255, 255, 255, 0.08); color: #38BDF8;">${s.actionText || 'Visit Us'}</span></td>
          <td>
            <a href="${s.url}" target="_blank" rel="noopener noreferrer" style="color: var(--accent-blue-light); font-size: 0.82rem; word-break: break-all;">
              ${s.url} <i class="fa-solid fa-arrow-up-right-from-square" style="font-size: 0.72rem;"></i>
            </a>
          </td>
          <td>
            <span class="badge ${isEnabled ? 'badge-success' : 'badge-danger'}">
              <i class="fa-solid ${isEnabled ? 'fa-circle-check' : 'fa-circle-xmark'}"></i> ${isEnabled ? 'Active' : 'Disabled'}
            </span>
          </td>
          <td>
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              <button class="btn btn-outline btn-sm" onclick='openEditSocialModal(${safeLinkStr})' title="Edit Channel">
                <i class="fa-solid fa-pen-to-square"></i> Edit
              </button>
              <button class="btn btn-sm ${isEnabled ? 'btn-secondary' : 'btn-primary'}" onclick="toggleSocialLinkStatus('${s.id}')" title="${isEnabled ? 'Disable' : 'Enable'}">
                <i class="fa-solid ${isEnabled ? 'fa-eye-slash' : 'fa-eye'}"></i> ${isEnabled ? 'Disable' : 'Enable'}
              </button>
              <button class="btn btn-danger btn-sm" onclick="deleteSocialLink('${s.id}', '${s.platform}')" title="Delete Channel">
                <i class="fa-solid fa-trash"></i>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  } else {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 28px; color: var(--text-muted);">No social media platforms added yet. Click "Add Platform" to configure one.</td></tr>`;
  }
}

window.openAddSocialModal = function () {
  document.getElementById('adminSocialForm').reset();
  document.getElementById('socialEditId').value = '';
  document.getElementById('adminSocialModalTitle').innerText = 'Add Social Media Channel';
  document.getElementById('socialStatus').value = 'true';
  document.getElementById('socialActionText').value = 'Follow Us';
  openModal('adminSocialModal');
};

window.openEditSocialModal = function (link) {
  document.getElementById('socialEditId').value = link.id;
  document.getElementById('adminSocialModalTitle').innerText = `Edit ${link.platform} Channel`;
  document.getElementById('socialPlatform').value = link.platform || 'WhatsApp';
  document.getElementById('socialName').value = link.name || '';
  document.getElementById('socialActionText').value = link.actionText || 'Follow Us';
  document.getElementById('socialUrl').value = link.url || '';
  document.getElementById('socialOrder').value = link.order || 1;
  document.getElementById('socialStatus').value = link.enabled ? 'true' : 'false';
  openModal('adminSocialModal');
};

window.toggleSocialLinkStatus = async function (linkId) {
  const { ok, data } = await adminFetch(`/admin/social-links/${linkId}/toggle`, { method: 'POST' });
  if (ok && data.success) {
    showAdminToast(data.message || 'Social link status updated', 'success');
    loadAdminSocialLinks();
  } else {
    showAdminToast(data.message || 'Failed to update social link', 'error');
  }
};

window.deleteSocialLink = async function (linkId, platform) {
  if (!confirm(`Are you sure you want to remove the ${platform} social media channel?`)) return;
  const { ok, data } = await adminFetch(`/admin/social-links/${linkId}`, { method: 'DELETE' });
  if (ok && data.success) {
    showAdminToast(data.message || 'Social channel removed successfully', 'success');
    loadAdminSocialLinks();
  } else {
    showAdminToast(data.message || 'Failed to remove social channel', 'error');
  }
};

function logoutAdmin(showNotification = true) {
  AdminState.token = null;
  AdminState.user = null;
  localStorage.removeItem('strictwallet_admin_token');
  showAdminAuthScreen();
  if (showNotification) showAdminToast('Admin signed out safely.', 'info');
}

// ==========================================================================
// ADMIN EVENT TICKETING & WITHDRAWAL ANALYTICS
// ==========================================================================

async function loadAdminEventsAnalytics() {
  const tbodyEvents = document.getElementById('admEventsTableBody');
  const tbodyWth = document.getElementById('admWithdrawalsTableBody');

  if (tbodyEvents) {
    tbodyEvents.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-muted); padding: 30px;"><i class="fa-solid fa-spinner fa-spin"></i> Loading event analytics...</td></tr>`;
  }
  if (tbodyWth) {
    tbodyWth.innerHTML = `<tr><td colspan="11" style="text-align: center; color: var(--text-muted); padding: 30px;"><i class="fa-solid fa-spinner fa-spin"></i> Loading withdrawal ledger...</td></tr>`;
  }

  try {
    const { ok, data } = await adminFetch('/admin/events/analytics');
    if (!ok || !data.success) {
      showAdminToast(data.message || 'Failed to retrieve event analytics', 'error');
      return;
    }

    AdminState.adminEventsData = data;
    const m = data.metrics;

    // 1. Update KPI Card Values
    document.getElementById('admStatGrossTicketSales').innerText = formatNaira(m.ticketSales.grossTicketSales);
    document.getElementById('admStatTicketsSold').innerText = m.ticketSales.totalTicketsSold;
    document.getElementById('admStatTicketCommission').innerText = formatNaira(m.ticketSales.strictwalletCommission);
    document.getElementById('admStatCreatorEarnings').innerText = formatNaira(m.ticketSales.creatorEarnings);

    document.getElementById('admStatTotalEvents').innerText = m.events.total;
    document.getElementById('admStatPublishedEvents').innerText = m.events.published;
    document.getElementById('admStatDraftEvents').innerText = m.events.draft;

    // 2. Update Withdrawal Economics & Platform Profit
    document.getElementById('admStatSuccessfulWithdrawals').innerText = m.withdrawals.successful;
    document.getElementById('admStatWithdrawalVolume').innerText = formatNaira(m.withdrawals.totalVolume);
    document.getElementById('admStatChargesCollected').innerText = formatNaira(m.withdrawals.totalChargesCollected);
    document.getElementById('admStatProviderFees').innerText = formatNaira(m.withdrawals.totalProviderFees);
    document.getElementById('admStatNetWithdrawalProfit').innerText = formatNaira(m.withdrawals.totalStrictwalletProfit);

    // 3. Render Tables
    renderAdminEventsTable(data.events || []);
    renderAdminWithdrawalsTable(data.withdrawals || []);

  } catch (err) {
    console.error('Admin Event Analytics Load Error:', err);
    showAdminToast('Error connecting to event analytics service', 'error');
  }
}

function renderAdminEventsTable(events) {
  const tbody = document.getElementById('admEventsTableBody');
  if (!tbody) return;

  if (events.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-muted); padding: 30px;">No events created yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = events.map(ev => {
    const isPub = ev.status === 'published';
    const cats = (ev.ticketTypes || []).map(t => `${t.name} (${formatNaira(t.price)})`).join(', ');

    return `
      <tr>
        <td>
          <div style="font-weight: 700; color: #FFF;">${ev.id}</div>
          <div style="font-size: 0.76rem; color: var(--accent-blue-light); font-family: var(--font-mono);">${ev.slug}</div>
        </td>
        <td><strong>${ev.title}</strong></td>
        <td>
          <div>${ev.creatorName || '-'}</div>
          <div style="font-size: 0.76rem; color: var(--text-muted);">${ev.creatorEmail || ''}</div>
        </td>
        <td>${ev.date} ${ev.time || ''}</td>
        <td><span style="font-size: 0.85rem; color: var(--text-secondary);">${ev.venue}</span></td>
        <td style="max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.8rem;">
          ${cats || 'None'}
        </td>
        <td>
          <span class="badge badge-${isPub ? 'success' : 'warning'}">${isPub ? 'PUBLISHED' : 'DRAFT'}</span>
        </td>
        <td>
          <button class="btn btn-outline btn-sm" style="color: var(--status-error); border-color: rgba(239, 68, 68, 0.4); padding: 4px 10px; font-size: 0.78rem;" onclick="adminDeleteEvent('${ev.id}', '${ev.title.replace(/'/g, "\\'")}')">
            <i class="fa-solid fa-trash-can"></i> Delete
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

async function adminDeleteEvent(eventId, eventTitle) {
  if (!confirm(`Are you sure you want to delete event "${eventTitle}" (${eventId}) as administrator?\n\nThis will remove the event from public display and disable ticket sales.`)) {
    return;
  }

  try {
    const { ok, data } = await adminFetch(`/admin/events/${eventId}`, {
      method: 'DELETE'
    });

    if (ok && data.success) {
      showAdminToast(data.message || 'Event deleted successfully.', 'success');
      loadAdminEventsAnalytics();
    } else {
      showAdminToast(data.message || 'Failed to delete event.', 'error');
    }
  } catch (err) {
    console.error('Admin delete event error:', err);
    showAdminToast('Server error while deleting event.', 'error');
  }
}

function filterAdminEventsTable() {
  if (!AdminState.adminEventsData) return;
  const q = document.getElementById('admEventsSearch').value.toLowerCase().trim();
  const filtered = (AdminState.adminEventsData.events || []).filter(e =>
    (e.title && e.title.toLowerCase().includes(q)) ||
    (e.creatorName && e.creatorName.toLowerCase().includes(q)) ||
    (e.id && e.id.toLowerCase().includes(q)) ||
    (e.slug && e.slug.toLowerCase().includes(q))
  );
  renderAdminEventsTable(filtered);
}

function renderAdminWithdrawalsTable(withdrawals) {
  const tbody = document.getElementById('admWithdrawalsTableBody');
  if (!tbody) return;

  if (withdrawals.length === 0) {
    tbody.innerHTML = `<tr><td colspan="12" style="text-align: center; color: var(--text-muted); padding: 30px;">No withdrawal requests recorded yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = withdrawals.map(w => {
    let statusBadge = 'badge-info';
    if (w.status === 'Successful') statusBadge = 'badge-success';
    if (w.status === 'Failed') statusBadge = 'badge-error';

    const amt = parseFloat(w.amount || 0);
    const charge = parseFloat(w.charge || 20.00);
    const providerFee = parseFloat(w.providerFee || 10.00);
    const stampDuty = parseFloat(w.stampDuty !== undefined ? w.stampDuty : (amt >= 10000 ? 50.00 : 0.00));

    let profit = (charge - providerFee) + stampDuty;
    if (w.profit !== undefined && w.profit !== null) {
      const storedProfit = parseFloat(w.profit);
      if (storedProfit >= profit) {
        profit = storedProfit;
      }
    }
    const profitDisplay = w.status === 'Successful' ? formatNaira(profit) : '₦0.00';

    return `
      <tr>
        <td style="font-family: var(--font-mono); font-size: 0.78rem; color: var(--accent-blue-light);">${w.id}</td>
        <td><strong>${w.userFullName || '-'}</strong></td>
        <td style="font-family: var(--font-mono); font-weight: 700; color: #FFF;">${formatNaira(w.amount)}</td>
        <td style="color: var(--accent-emerald);">₦20.00</td>
        <td style="color: ${stampDuty > 0 ? 'var(--status-warning)' : 'var(--text-muted)'}; font-weight: 600;">${formatNaira(stampDuty)}</td>
        <td style="color: var(--status-warning);">₦10.00</td>
        <td style="color: var(--accent-emerald); font-weight: 700;">${profitDisplay}</td>
        <td>${w.bankName || w.bankCode}</td>
        <td style="font-family: var(--font-mono);">${w.accountNumber}</td>
        <td style="font-size: 0.8rem; color: var(--text-muted);">${w.narration || '-'}</td>
        <td><span class="badge ${statusBadge}">${w.status.toUpperCase()}</span></td>
        <td style="font-size: 0.78rem; color: var(--text-muted);">${formatDateTime(w.createdAt)}</td>
      </tr>
    `;
  }).join('');
}

function filterAdminWithdrawalsTable() {
  if (!AdminState.adminEventsData) return;
  const q = document.getElementById('admWithdrawalsSearch').value.toLowerCase().trim();
  const filtered = (AdminState.adminEventsData.withdrawals || []).filter(w =>
    (w.userFullName && w.userFullName.toLowerCase().includes(q)) ||
    (w.id && w.id.toLowerCase().includes(q)) ||
    (w.accountNumber && w.accountNumber.includes(q)) ||
    (w.bankName && w.bankName.toLowerCase().includes(q))
  );
  renderAdminWithdrawalsTable(filtered);
}

// ==========================================
// ADMIN PAYMENTS & DEPOSITS MANAGEMENT
// ==========================================

async function loadAdminDeposits() {
  const status = document.getElementById('adminDepositTableStatus')?.value || 'all';
  const search = document.getElementById('adminDepositTableSearch')?.value.trim() || '';
  const tbody = document.getElementById('adminDepositsTableBody');
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 24px; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> Loading deposits ledger...</td></tr>`;

  try {
    const { ok, data } = await adminFetch(`/admin/deposits?status=${status}&search=${encodeURIComponent(search)}&limit=100`);
    if (!ok || !data.success) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--status-error); padding: 24px;">Failed to load deposits.</td></tr>`;
      return;
    }

    const deposits = data.deposits || [];
    if (deposits.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-muted); padding: 30px;">No matching deposit records found.</td></tr>`;
      return;
    }

    tbody.innerHTML = deposits.map(dep => {
      let badgeClass = 'badge-success';
      if (dep.status === 'Processing') badgeClass = 'badge-processing';
      else if (dep.status === 'Pending') badgeClass = 'badge-warning';
      else if (dep.status === 'Failed') badgeClass = 'badge-danger';
      else if (dep.status === 'Cancelled') badgeClass = 'badge-cancelled';

      const ref = dep.providerReference || dep.paystackReference || dep.reference || dep.id;
      const credited = dep.credited === true || (dep.status === 'Successful' && dep.credited !== false);

      return `
        <tr>
          <td><code style="color: var(--accent-blue-light); font-size: 0.8rem;">${ref}</code></td>
          <td>
            <div style="font-weight: 600; color: #FFF;">${dep.userFullName || 'User'}</div>
            <div style="font-size: 0.78rem; color: var(--text-muted);">${dep.userEmail || '-'}</div>
          </td>
          <td style="font-family: var(--font-mono); font-weight: 700; color: var(--accent-emerald);">
            ${formatNaira(dep.amount)}
          </td>
          <td style="text-transform: capitalize; font-size: 0.82rem; color: var(--text-muted);">
            ${dep.channel || 'Paystack'}
          </td>
          <td><span class="badge ${badgeClass}">${dep.status}</span></td>
          <td>
            ${credited
          ? '<span class="badge badge-success" style="font-size: 0.72rem;"><i class="fa-solid fa-check"></i> YES</span>'
          : '<span class="badge badge-warning" style="font-size: 0.72rem;">NO</span>'
        }
          </td>
          <td style="font-size: 0.8rem; color: var(--text-muted);">${formatDateTime(dep.createdAt)}</td>
          <td>
            <div style="display: flex; gap: 6px;">
              <button class="btn btn-secondary btn-sm" onclick="quickLookupAdminDeposit('${ref}')" title="Lookup & Live Verify">
                <i class="fa-solid fa-magnifying-glass"></i>
              </button>
              ${!credited && dep.status !== 'Cancelled' ? `
              <button class="btn btn-primary btn-sm" onclick="reconcileAdminDeposit('${ref}')" title="Reconcile & Credit Wallet">
                <i class="fa-solid fa-check-double"></i>
              </button>` : ''}
            </div>
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('loadAdminDeposits Error:', err);
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--status-error); padding: 24px;">Error connecting to deposits server.</td></tr>`;
  }
}

window.quickLookupAdminDeposit = function (ref) {
  const input = document.getElementById('adminDepositLookupInput');
  if (input) input.value = ref;
  lookupAdminDeposit(ref);
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

async function lookupAdminDeposit(query) {
  const resBox = document.getElementById('adminDepositLookupResult');
  if (!resBox) return;

  resBox.style.display = 'block';
  resBox.innerHTML = `<div style="text-align: center; padding: 24px; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> Checking local records and live Paystack status...</div>`;

  try {
    const { ok, data } = await adminFetch(`/admin/deposits/lookup?query=${encodeURIComponent(query)}`);
    if (!ok || !data.success) {
      resBox.innerHTML = `<div style="color: var(--status-error); padding: 14px;"><i class="fa-solid fa-circle-exclamation"></i> ${data.message || 'Lookup failed'}</div>`;
      return;
    }

    const { transaction, user, livePaystack, paystackError, walletCredited, recommendation } = data;
    const refToReconcile = transaction ? (transaction.providerReference || transaction.paystackReference || transaction.id) : (livePaystack ? query : null);

    let bannerColor = 'rgba(59, 130, 246, 0.15)';
    let bannerBorder = 'rgba(59, 130, 246, 0.4)';
    let bannerText = '#60a5fa';

    if (livePaystack && livePaystack.status === 'success') {
      if (walletCredited) {
        bannerColor = 'rgba(16, 185, 129, 0.15)';
        bannerBorder = 'rgba(16, 185, 129, 0.4)';
        bannerText = 'var(--accent-emerald)';
      } else {
        bannerColor = 'rgba(245, 158, 11, 0.15)';
        bannerBorder = 'rgba(245, 158, 11, 0.4)';
        bannerText = 'var(--status-warning)';
      }
    } else if (livePaystack && livePaystack.status === 'failed') {
      bannerColor = 'rgba(239, 68, 68, 0.15)';
      bannerBorder = 'rgba(239, 68, 68, 0.4)';
      bannerText = 'var(--status-error)';
    }

    resBox.innerHTML = `
      <!-- Status Recommendation Banner -->
      <div style="background: ${bannerColor}; border: 1px solid ${bannerBorder}; color: ${bannerText}; border-radius: var(--radius-sm); padding: 14px; margin-bottom: 18px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
        <div>
          <i class="fa-solid fa-shield-halved"></i> <span>${recommendation}</span>
        </div>
        ${(livePaystack && livePaystack.status === 'success' && !walletCredited && refToReconcile) ? `
        <button class="btn btn-primary btn-sm" onclick="reconcileAdminDeposit('${refToReconcile}')">
          <i class="fa-solid fa-check-double"></i> Reconcile & Credit Wallet (₦${livePaystack.amount})
        </button>` : ''}
      </div>

      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 18px;">
        <!-- User Information -->
        <div style="background: rgba(255, 255, 255, 0.03); border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 14px;">
          <h4 style="font-size: 0.85rem; color: var(--accent-blue-light); text-transform: uppercase; margin-bottom: 12px; letter-spacing: 0.5px;">
            <i class="fa-solid fa-user"></i> Customer Account
          </h4>
          ${user ? `
            <div style="display: flex; flex-direction: column; gap: 6px; font-size: 0.86rem;">
              <div><span style="color: var(--text-muted);">Name:</span> <strong>${user.fullName || '-'}</strong></div>
              <div><span style="color: var(--text-muted);">Email:</span> <code>${user.email}</code></div>
              <div><span style="color: var(--text-muted);">Phone:</span> ${user.phone || '-'}</div>
              <div><span style="color: var(--text-muted);">Current Balance:</span> <strong style="color: var(--accent-emerald); font-family: var(--font-mono);">${formatNaira(user.walletBalance)}</strong></div>
            </div>
          ` : `<p style="color: var(--text-muted); font-size: 0.86rem;">No matching registered user linked to this search.</p>`}
        </div>

        <!-- Local STRICTWALLET Record -->
        <div style="background: rgba(255, 255, 255, 0.03); border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 14px;">
          <h4 style="font-size: 0.85rem; color: var(--accent-emerald); text-transform: uppercase; margin-bottom: 12px; letter-spacing: 0.5px;">
            <i class="fa-solid fa-database"></i> STRICTWALLET Database Record
          </h4>
          ${transaction ? `
            <div style="display: flex; flex-direction: column; gap: 6px; font-size: 0.86rem;">
              <div><span style="color: var(--text-muted);">Tx ID:</span> <code>${transaction.id}</code></div>
              <div><span style="color: var(--text-muted);">Reference:</span> <code style="color: #FFF;">${transaction.providerReference || transaction.reference}</code></div>
              <div><span style="color: var(--text-muted);">Amount:</span> <strong style="color: var(--accent-emerald); font-family: var(--font-mono);">${formatNaira(transaction.amount)}</strong></div>
              <div><span style="color: var(--text-muted);">Status:</span> <span class="badge ${transaction.status === 'Successful' ? 'badge-success' : transaction.status === 'Pending' ? 'badge-warning' : 'badge-danger'}">${transaction.status}</span></div>
              <div><span style="color: var(--text-muted);">Wallet Credited:</span> <strong>${walletCredited ? '<span style="color: var(--accent-emerald);">YES</span>' : '<span style="color: var(--status-warning);">NO</span>'}</strong></div>
              <div><span style="color: var(--text-muted);">Created:</span> ${formatDateTime(transaction.createdAt)}</div>
            </div>
          ` : `<p style="color: var(--text-muted); font-size: 0.86rem;">No transaction record found in local database for this reference.</p>`}
        </div>

        <!-- Live Paystack Verification -->
        <div style="background: rgba(255, 255, 255, 0.03); border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 14px;">
          <h4 style="font-size: 0.85rem; color: var(--status-warning); text-transform: uppercase; margin-bottom: 12px; letter-spacing: 0.5px;">
            <i class="fa-solid fa-satellite-dish"></i> Live Paystack API Status
          </h4>
          ${livePaystack ? `
            <div style="display: flex; flex-direction: column; gap: 6px; font-size: 0.86rem;">
              <div><span style="color: var(--text-muted);">Gateway Status:</span> <strong style="text-transform: uppercase; color: ${livePaystack.status === 'success' ? 'var(--accent-emerald)' : 'var(--status-error)'};">${livePaystack.status}</strong></div>
              <div><span style="color: var(--text-muted);">Net Amount:</span> <strong style="color: var(--accent-emerald); font-family: var(--font-mono);">${formatNaira(livePaystack.amount)}</strong></div>
              <div><span style="color: var(--text-muted);">Charged Total:</span> ${formatNaira(livePaystack.chargedAmount)} (Fee: ${formatNaira(livePaystack.fee)})</div>
              <div><span style="color: var(--text-muted);">Channel:</span> <span style="text-transform: capitalize;">${livePaystack.channel}</span> ${livePaystack.cardType ? `(${livePaystack.cardType})` : ''} ${livePaystack.bank ? `- ${livePaystack.bank}` : ''}</div>
              <div><span style="color: var(--text-muted);">Gateway Response:</span> <em>${livePaystack.gatewayResponse || 'N/A'}</em></div>
              <div><span style="color: var(--text-muted);">Paid At:</span> ${livePaystack.paidAt ? formatDateTime(livePaystack.paidAt) : 'N/A'}</div>
            </div>
          ` : `<p style="color: var(--text-muted); font-size: 0.86rem;">${paystackError || 'No live record on Paystack.'}</p>`}
        </div>
      </div>
    `;
  } catch (err) {
    console.error('lookupAdminDeposit Error:', err);
    resBox.innerHTML = `<div style="color: var(--status-error); padding: 14px;">Error communicating with lookup service.</div>`;
  }
}

window.reconcileAdminDeposit = async function (reference) {
  if (!reference) return;
  if (!confirm(`Reconcile and credit wallet for transaction reference "${reference}"? This action is idempotent and safe.`)) {
    return;
  }

  showAdminToast('Initiating safe payment reconciliation...', 'info');

  try {
    const { ok, data } = await adminFetch('/admin/deposits/reconcile', {
      method: 'POST',
      body: JSON.stringify({ reference })
    });

    if (ok && data.success) {
      if (data.alreadyCredited) {
        showAdminToast(`Reference ${reference} has already been credited. No duplicate credit applied.`, 'warning');
      } else if (data.credited) {
        showAdminToast(`Payment successfully reconciled! Wallet credited with new balance: ${formatNaira(data.newBalance)}`, 'success');
      } else {
        showAdminToast(data.message || 'Payment reconciled.', 'info');
      }
      lookupAdminDeposit(reference);
      loadAdminDeposits();
    } else {
      showAdminToast(data?.message || 'Reconciliation failed.', 'error');
    }
  } catch (err) {
    console.error('reconcileAdminDeposit Error:', err);
    showAdminToast('Error during reconciliation: ' + err.message, 'error');
  }
};

// -------------------------------------------------------------
// SMS ALERT REVENUE & AUDIT LEDGER
// -------------------------------------------------------------
function escapeAdminHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.appendChild(document.createTextNode(str));
  return div.innerHTML;
}

window.loadAdminSmsRevenue = async function () {
  const tbody = document.getElementById('admSmsTableBody');
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> Loading SMS revenue and audit records...</td></tr>';
  }

  try {
    const { ok, data } = await adminFetch('/admin/sms-revenue');
    if (!ok || !data.success) {
      showAdminToast(data?.message || 'Failed to fetch SMS revenue records.', 'error');
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--status-error);">${escapeAdminHtml(data?.message || 'Failed to load SMS audit records.')}</td></tr>`;
      }
      return;
    }

    const { summary, alerts } = data;

    // Update metric cards
    const totalSentEl = document.getElementById('admSmsTotalSent');
    const totalRevEl = document.getElementById('admSmsTotalRevenue');
    const totalCostEl = document.getElementById('admSmsTotalCost');
    const totalProfitEl = document.getElementById('admSmsTotalProfit');

    if (totalSentEl) totalSentEl.innerText = (summary?.totalSmsSent || 0).toLocaleString();
    if (totalRevEl) totalRevEl.innerText = formatNaira(summary?.totalSmsRevenue || 0);
    if (totalCostEl) totalCostEl.innerText = formatNaira(summary?.totalProviderCost || 0);
    if (totalProfitEl) totalProfitEl.innerText = formatNaira(summary?.totalGrossProfit || 0);

    if (!alerts || alerts.length === 0) {
      if (tbody) {
        tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--text-muted);">No transactional SMS alerts recorded in the system yet.</td></tr>';
      }
      return;
    }

    if (tbody) {
      tbody.innerHTML = alerts.map(a => {
        const isSuccess = a.status === 'sent';
        const statusBadge = isSuccess
          ? '<span class="badge badge-success"><i class="fa-solid fa-check"></i> Sent</span>'
          : `<span class="badge badge-danger">${escapeAdminHtml(a.status || 'Failed')}</span>`;

        const typeBadge = a.alertType === 'credit'
          ? '<span class="badge" style="background: rgba(0, 208, 156, 0.15); color: #00D09C;"><i class="fa-solid fa-arrow-down"></i> Credit</span>'
          : '<span class="badge" style="background: rgba(239, 68, 68, 0.15); color: #f87171;"><i class="fa-solid fa-arrow-up"></i> Debit</span>';

        return `
          <tr>
            <td style="font-family: var(--font-mono); font-size: 0.8rem; font-weight: 700;">
              ${escapeAdminHtml(a.reference || a.id || '-')}
            </td>
            <td>
              <div style="font-weight: 600; color: #FFF;">${escapeAdminHtml(a.userPhone || a.phone || '-')}</div>
              <div style="font-size: 0.72rem; color: var(--text-muted);">User: ${escapeAdminHtml(a.userId || '-')}</div>
            </td>
            <td>${typeBadge}</td>
            <td style="font-family: var(--font-mono); font-weight: 600;">${formatNaira(a.amount || 0)}</td>
            <td style="font-family: var(--font-mono);">${formatNaira(a.userBalance || 0)}</td>
            <td style="font-family: var(--font-mono); color: var(--accent-emerald); font-weight: 700;">${formatNaira(a.customerCharge || 0)}</td>
            <td style="font-family: var(--font-mono); color: #f87171;">${formatNaira(a.providerCost || 0)}</td>
            <td style="font-family: var(--font-mono); color: #60a5fa; font-weight: 700;">+${formatNaira(a.grossProfit || 0)}</td>
            <td>${statusBadge}</td>
            <td style="font-size: 0.8rem; color: var(--text-muted);">${formatDateTime(a.createdAt)}</td>
          </tr>
        `;
      }).join('');
    }
  } catch (err) {
    console.error('loadAdminSmsRevenue Error:', err);
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--status-error);">Connection error loading SMS records.</td></tr>';
    }
  }
};

// =============================================================
// OTP FINANCIAL & PROFIT TRACKING (Requirement 5)
// =============================================================
window.loadAdminOtpFinancials = async function () {
  const tbody = document.getElementById('admOtpTableBody');
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> Loading OTP financial audit data...</td></tr>';
  }

  try {
    const timeframe = document.getElementById('admOtpTimeframe')?.value || 'all';
    const startDate = document.getElementById('admOtpStartDate')?.value || '';
    const endDate = document.getElementById('admOtpEndDate')?.value || '';
    const status = document.getElementById('admOtpStatusFilter')?.value || 'all';
    const purpose = document.getElementById('admOtpPurposeFilter')?.value || 'all';

    const params = new URLSearchParams();
    if (timeframe && timeframe !== 'all') params.append('timeframe', timeframe);
    if (startDate) params.append('startDate', startDate);
    if (endDate) params.append('endDate', endDate);
    if (status && status !== 'all') params.append('status', status);
    if (purpose && purpose !== 'all') params.append('purpose', purpose);

    const queryStr = params.toString() ? `?${params.toString()}` : '';

    let res = await adminFetch(`/admin/otp-financials${queryStr}`);
    if (!res.ok && res.status === 404) {
      res = await adminFetch(`/otp-financials${queryStr}`);
    }

    const { ok, data } = res;
    if (!ok || !data || data.success === false) {
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--status-error);">${escapeAdminHtml(data?.message || 'Failed to load OTP financial data.')}</td></tr>`;
      }
      return;
    }

    const summary = data.summary || data;
    const records = data.records || data.transactions || data.recentTransactions || [];

    // Master Financial Cards (Requirement 7)
    const totalTransactions = summary.totalTransactions !== undefined ? summary.totalTransactions : (records ? records.length : 0);
    const successfulCount = summary.successfulCount ?? summary.counts?.successful ?? 0;
    const failedCount = summary.failedCount ?? summary.counts?.failed ?? 0;
    const pendingCount = summary.pendingCount ?? summary.counts?.pending ?? 0;

    const totalSent = summary.totalOtpsSent !== undefined ? summary.totalOtpsSent : (summary.totalSent !== undefined ? summary.totalSent : 0);
    const totalCharges = summary.totalBillingRevenue !== undefined ? summary.totalBillingRevenue : (summary.totalCustomerCharges !== undefined ? summary.totalCustomerCharges : 0);
    const totalCosts = summary.totalProviderCosts !== undefined ? summary.totalProviderCosts : 0;
    const totalProfit = summary.totalProfit !== undefined ? summary.totalProfit : 0;

    const totalTxEl = document.getElementById('admOtpTotalTransactions');
    const totalSentEl = document.getElementById('admOtpTotalSent');
    const successCountEl = document.getElementById('admOtpSuccessCount');
    const failedCountEl = document.getElementById('admOtpFailedCount');
    const pendingCountEl = document.getElementById('admOtpPendingCount');

    const totalChargesEl = document.getElementById('admOtpTotalCharges');
    const totalCostsEl = document.getElementById('admOtpTotalCosts');
    const totalProfitEl = document.getElementById('admOtpTotalProfit');

    if (totalTxEl) totalTxEl.innerText = Number(totalTransactions).toLocaleString();
    if (totalSentEl) totalSentEl.innerText = Number(totalSent).toLocaleString();
    if (successCountEl) successCountEl.innerText = Number(successfulCount).toLocaleString();
    if (failedCountEl) failedCountEl.innerText = Number(failedCount).toLocaleString();
    if (pendingCountEl) pendingCountEl.innerText = Number(pendingCount).toLocaleString();

    if (totalChargesEl) totalChargesEl.innerText = formatNaira(totalCharges);
    if (totalCostsEl) totalCostsEl.innerText = formatNaira(totalCosts);
    if (totalProfitEl) totalProfitEl.innerText = formatNaira(totalProfit);

    // Debt Recovery Specific Metrics (Requirement 7)
    const totalImmediate = summary.totalCollectedImmediately !== undefined ? summary.totalCollectedImmediately : 0;
    const totalRecovered = summary.totalRecovered !== undefined ? summary.totalRecovered : 0;
    const totalOutstanding = summary.totalOutstandingDebt !== undefined ? summary.totalOutstandingDebt : 0;

    const totalImmediateEl = document.getElementById('admOtpTotalImmediate');
    const totalRecoveredEl = document.getElementById('admOtpTotalRecovered');
    const totalOutstandingEl = document.getElementById('admOtpTotalOutstanding');

    if (totalImmediateEl) totalImmediateEl.innerText = formatNaira(totalImmediate);
    if (totalRecoveredEl) totalRecoveredEl.innerText = formatNaira(totalRecovered);
    if (totalOutstandingEl) totalOutstandingEl.innerText = formatNaira(totalOutstanding);

    // Registration Breakdown
    const regCount = summary.counts?.registration ?? summary.breakdown?.registration?.count ?? summary.registrationCount ?? 0;
    const regCharges = summary.registrationRecovered ?? summary.registrationOtpCharges ?? summary.breakdown?.registration?.charges ?? 0;
    const regCosts = summary.registrationProviderCosts ?? Math.round(regCount * 9.00 * 100) / 100;
    const regOutstanding = summary.registrationOutstanding ?? summary.breakdown?.registration?.outstanding ?? 0;
    const regProfit = summary.registrationProfit ?? Math.round((regCharges - regCosts) * 100) / 100;

    const regCountEl = document.getElementById('admOtpRegCount');
    const regChargesEl = document.getElementById('admOtpRegCharges');
    const regCostsEl = document.getElementById('admOtpRegCosts');
    const regOutstandingEl = document.getElementById('admOtpRegOutstanding');
    const regProfitEl = document.getElementById('admOtpRegProfit');

    if (regCountEl) regCountEl.innerText = Number(regCount).toLocaleString();
    if (regChargesEl) regChargesEl.innerText = formatNaira(regCharges);
    if (regCostsEl) regCostsEl.innerText = formatNaira(regCosts);
    if (regOutstandingEl) regOutstandingEl.innerText = formatNaira(regOutstanding);
    if (regProfitEl) regProfitEl.innerText = formatNaira(regProfit);

    // Forgot Password Breakdown
    const forgotCount = summary.counts?.forgotPassword ?? summary.breakdown?.forgotPassword?.count ?? summary.forgotPasswordCount ?? 0;
    const forgotCharges = summary.forgotPasswordOtpCharges ?? summary.breakdown?.forgotPassword?.charges ?? 0;
    const forgotCosts = summary.forgotPasswordProviderCosts ?? Math.round(forgotCount * 9.00 * 100) / 100;
    const forgotOutstanding = summary.forgotPasswordOutstanding ?? summary.breakdown?.forgotPassword?.outstanding ?? 0;
    const forgotProfit = summary.forgotPasswordProfit ?? Math.round((forgotCharges - forgotCosts) * 100) / 100;

    const forgotCountEl = document.getElementById('admOtpForgotCount');
    const forgotChargesEl = document.getElementById('admOtpForgotCharges');
    const forgotCostsEl = document.getElementById('admOtpForgotCosts');
    const forgotOutstandingEl = document.getElementById('admOtpForgotOutstanding');
    const forgotProfitEl = document.getElementById('admOtpForgotProfit');

    if (forgotCountEl) forgotCountEl.innerText = Number(forgotCount).toLocaleString();
    if (forgotChargesEl) forgotChargesEl.innerText = formatNaira(forgotCharges);
    if (forgotCostsEl) forgotCostsEl.innerText = formatNaira(forgotCosts);
    if (forgotOutstandingEl) forgotOutstandingEl.innerText = formatNaira(forgotOutstanding);
    if (forgotProfitEl) forgotProfitEl.innerText = formatNaira(forgotProfit);

    // Comprehensive Audit Table (Requirement 7)
    if (tbody) {
      if (!records || records.length === 0) {
        tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--text-muted);">No OTP SMS transactions recorded matching filter.</td></tr>';
        return;
      }

      tbody.innerHTML = records.map(r => {
        const isReg = r.type === 'registration';
        const typeBadge = isReg
          ? '<span class="badge" style="background: rgba(37, 99, 235, 0.15); color: #60a5fa;"><i class="fa-solid fa-user-plus"></i> Registration</span>'
          : '<span class="badge" style="background: rgba(0, 208, 156, 0.15); color: #00D09C;"><i class="fa-solid fa-key"></i> Forgot Password</span>';

        const isDelivered = r.status === 'delivered' || r.status === 'sent' || r.status === 'success' || r.status === 'Successful';
        const statusBadge = isDelivered
          ? '<span class="badge badge-success"><i class="fa-solid fa-check"></i> Delivered</span>'
          : (r.status === 'pending'
            ? '<span class="badge badge-warning"><i class="fa-solid fa-clock"></i> Pending</span>'
            : `<span class="badge badge-danger">${escapeAdminHtml(r.status || 'Failed')}</span>`);

        // Determine recovery status and badge
        const charge = parseFloat(r.customerCharge !== undefined ? r.customerCharge : 20.00);
        let recAmt = parseFloat(r.recoveredAmount || 0);
        let unrecAmt = r.unrecoveredAmount !== undefined
          ? parseFloat(r.unrecoveredAmount)
          : (r.deducted === true ? 0 : charge);

        let recoveryBadge = '';
        if (r.recoveryStatus === 'collected_immediately' || (r.deducted === true && r.deductionType === 'immediate')) {
          recAmt = charge;
          unrecAmt = 0;
          recoveryBadge = '<span class="badge badge-success" style="background: rgba(0, 208, 156, 0.15); color: #00D09C;"><i class="fa-solid fa-circle-check"></i> Collected Immediately</span>';
        } else if (r.recoveryStatus === 'recovered' || (r.deducted === true && (r.deductionType === 'pending_deposit' || r.deductionType === 'first_deposit' || r.recoveryStatus === 'recovered'))) {
          recAmt = charge;
          unrecAmt = 0;
          const isImmediate = r.recoveryType === 'immediate_recovery';
          recoveryBadge = isImmediate
            ? '<span class="badge badge-success" style="background: rgba(16, 185, 129, 0.15); color: #10B981;"><i class="fa-solid fa-bolt"></i> Immediate Recovery</span>'
            : '<span class="badge badge-success" style="background: rgba(16, 185, 129, 0.15); color: #10B981;"><i class="fa-solid fa-arrows-rotate"></i> Recovered</span>';
        } else if (r.recoveryStatus === 'partially_recovered' || (recAmt > 0 && unrecAmt > 0)) {
          recoveryBadge = '<span class="badge badge-warning" style="background: rgba(245, 158, 11, 0.15); color: #F59E0B;"><i class="fa-solid fa-clock-rotate-left"></i> Partially Recovered</span>';
        } else {
          unrecAmt = charge;
          recAmt = 0;
          recoveryBadge = '<span class="badge badge-warning" style="background: rgba(239, 68, 68, 0.12); color: #F87171;"><i class="fa-solid fa-hourglass-half"></i> Outstanding Debt</span>';
        }

        const providerCost = r.providerCost !== undefined ? parseFloat(r.providerCost) : (isDelivered ? 9.00 : 0.00);
        const profit = r.profit !== undefined ? parseFloat(r.profit) : (isDelivered && recAmt > 0 ? (recAmt - providerCost) : 0.00);

        // Recovery details
        let recoveryDetailsHtml = '<span style="color: var(--text-muted); font-size: 0.78rem;"><i class="fa-regular fa-clock"></i> Awaiting Funding</span>';
        if (r.recoveredAt || recAmt > 0) {
          recoveryDetailsHtml = `
            <div><i class="fa-regular fa-calendar-check" style="color: var(--accent-emerald);"></i> ${formatDateTime(r.recoveredAt || r.deductedAt || r.updatedAt)}</div>
            ${r.walletDebitTxId ? `<div style="font-size: 0.72rem; color: var(--accent-blue-light); font-family: var(--font-mono);"><i class="fa-solid fa-receipt"></i> ${escapeAdminHtml(r.walletDebitTxId)}</div>` : ''}
            ${r.recoveryTxReference ? `<div style="font-size: 0.7rem; color: var(--text-muted); font-family: var(--font-mono);">Ref: ${escapeAdminHtml(r.recoveryTxReference)}</div>` : ''}
          `;
        }

        // Customer display
        const customerInfoHtml = `
          <div style="font-weight: 600; color: #FFF; font-family: var(--font-mono); font-size: 0.85rem;">${escapeAdminHtml(r.phone || '-')}</div>
          ${r.userFullName ? `<div style="font-size: 0.78rem; color: var(--text-secondary);">${escapeAdminHtml(r.userFullName)}</div>` : ''}
          ${r.userId ? `<div style="font-size: 0.72rem; color: var(--text-muted); font-family: var(--font-mono);">ID: ${escapeAdminHtml(r.userId)}</div>` : ''}
        `;

        return `
          <tr>
            <td style="font-family: var(--font-mono); font-size: 0.8rem; font-weight: 700;">
              <div>${escapeAdminHtml(r.id || '-')}</div>
              <button class="btn btn-sm btn-icon" style="padding: 2px 6px; font-size: 0.7rem; margin-top: 2px;" onclick="navigator.clipboard?.writeText('${escapeAdminHtml(r.id || '')}'); showAdminToast('Reference copied', 'info');" title="Copy Reference">
                <i class="fa-regular fa-copy"></i> Copy
              </button>
            </td>
            <td>${customerInfoHtml}</td>
            <td>${typeBadge}</td>
            <td style="font-family: var(--font-mono); color: var(--accent-emerald); font-weight: 700;">${formatNaira(charge)}</td>
            <td style="font-family: var(--font-mono); color: #EF4444; font-weight: 700;">${formatNaira(providerCost)}</td>
            <td style="font-family: var(--font-mono); color: ${profit > 0 ? '#10B981' : (profit < 0 ? '#EF4444' : 'var(--text-muted)')}; font-weight: 700;">${profit > 0 ? '+' : ''}${formatNaira(profit)}</td>
            <td>${statusBadge}</td>
            <td>${recoveryBadge}</td>
            <td>${recoveryDetailsHtml}</td>
            <td style="font-size: 0.8rem; color: var(--text-muted);">${formatDateTime(r.createdAt)}</td>
          </tr>
        `;
      }).join('');
    }
  } catch (err) {
    console.error('loadAdminOtpFinancials Error:', err);
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding: 24px; color: var(--status-error);">Connection error loading OTP financial records.</td></tr>';
    }
  }
};

window.resetAdminOtpFilters = function () {
  const tf = document.getElementById('admOtpTimeframe');
  if (tf) tf.value = 'all';
  const sd = document.getElementById('admOtpStartDate');
  if (sd) sd.value = '';
  const ed = document.getElementById('admOtpEndDate');
  if (ed) ed.value = '';
  const sf = document.getElementById('admOtpStatusFilter');
  if (sf) sf.value = 'all';
  const pf = document.getElementById('admOtpPurposeFilter');
  if (pf) pf.value = 'all';
  const container = document.getElementById('admOtpDateRangeContainer');
  if (container) container.style.display = 'none';

  loadAdminOtpFinancials();
};

// =============================================================
// CRYPTOCURRENCY MANAGEMENT & FEE REPORTS (ZIIROPAY LIVE INTEGRATION)
// =============================================================

/**
 * Master initializer for Admin Crypto Management view
 */
async function loadAdminCryptoManagement(forceRefresh = false) {
  try {
    await Promise.allSettled([
      loadAdminCryptoStatus(),
      loadAdminCryptoSettings(),
      loadAdminCryptoFeeReport()
    ]);
    if (forceRefresh) {
      showAdminToast('Cryptocurrency status and reports refreshed.', 'success');
    }
  } catch (err) {
    console.error('loadAdminCryptoManagement error:', err);
    showAdminToast('Failed to refresh some cryptocurrency modules.', 'warning');
  }
}

/**
 * 1. Load Live Ziiropay Connection Status & Health Audit (Requirement 11)
 */
async function loadAdminCryptoStatus() {
  const badgeEl = document.getElementById('admCryptoStatusBadge');
  const modeEl = document.getElementById('admCryptoProviderMode');
  const balEl = document.getElementById('admCryptoMasterBalance');
  const coinsEl = document.getElementById('admCryptoAvailCoins');
  const chainsEl = document.getElementById('admCryptoChainsCount');
  const noticeEl = document.getElementById('admCryptoProviderRateNotice');

  try {
    const { ok, data } = await adminFetch('/admin/crypto/status');
    if (!ok || !data?.success) {
      if (badgeEl) {
        badgeEl.innerHTML = `<span class="badge" style="background: rgba(239, 68, 68, 0.15); color: #f87171;"><i class="fa-solid fa-triangle-exclamation"></i> API Error</span>`;
      }
      if (noticeEl) {
        noticeEl.innerHTML = `
          <div style="font-size: 0.82rem; font-weight: 700; color: #f87171; display: flex; align-items: center; gap: 8px;">
            <i class="fa-solid fa-triangle-exclamation"></i> Ziiropay Connection Error
          </div>
          <p style="font-size: 0.8rem; color: #fca5a5; margin: 4px 0 0 0;">
            ${escapeAdminHtml(data?.message || 'Failed to communicate with Ziiropay API.')}
          </p>
        `;
      }
      return;
    }

    const s = data.status || {};

    if (badgeEl) {
      if (s.connected) {
        badgeEl.innerHTML = `<span class="badge" style="background: rgba(0, 208, 156, 0.15); color: #00D09C;"><i class="fa-solid fa-circle-check"></i> Connected & Live (${s.latencyMs || 0}ms)</span>`;
      } else {
        badgeEl.innerHTML = `<span class="badge" style="background: rgba(239, 68, 68, 0.15); color: #f87171;"><i class="fa-solid fa-circle-xmark"></i> ${escapeAdminHtml(s.error || 'Connection Failed')}</span>`;
      }
    }

    if (modeEl) modeEl.innerText = `Ziiropay (mode: ${s.mode || 'live'})`;
    if (balEl) balEl.innerText = `$${Number(s.masterBalanceUsd || 0).toFixed(2)} USD`;

    if (coinsEl && Array.isArray(s.coins)) {
      coinsEl.innerText = s.coins.map(c => c.token).join(', ') || 'USDT, USDC';
    }

    if (chainsEl && Array.isArray(s.coins)) {
      const allChains = new Set();
      s.coins.forEach(c => (c.chains || []).forEach(ch => allChains.add(ch)));
      chainsEl.innerText = `${allChains.size} Supported Networks`;
    }

    if (noticeEl) {
      const rateStatus = s.providerRateStatus || {};
      noticeEl.innerHTML = `
        <div style="font-size: 0.82rem; font-weight: 700; color: var(--accent-blue-light); display: flex; align-items: center; gap: 8px;">
          <i class="fa-solid fa-circle-info"></i> Provider Rate Source & Limitation Audit (Requirement 5.A)
        </div>
        <p style="font-size: 0.8rem; color: var(--text-secondary); margin: 6px 0 0 0; line-height: 1.5;">
          <strong style="color: #FFF;">Provider Settlement Currency:</strong> ${escapeAdminHtml(rateStatus.settlementCurrency || 'USD')}<br>
          <strong style="color: #FFF;">Rate Endpoint Status:</strong> ${escapeAdminHtml(rateStatus.message || 'Ziiropay operates natively in token/USD units. Direct NGN market conversion rate is not provided by Ziiropay.')}<br>
          <strong style="color: #FFF;">Status Compliance:</strong> As required by STRICTWALLET specification, this provider limitation is audited transparently without fabricating false provider rates. Customer conversion rates are independently configured below.
        </p>
      `;
    }
  } catch (err) {
    console.error('loadAdminCryptoStatus error:', err);
    if (badgeEl) {
      badgeEl.innerHTML = `<span class="badge" style="background: rgba(239, 68, 68, 0.15); color: #f87171;"><i class="fa-solid fa-triangle-exclamation"></i> Network Failed</span>`;
    }
  }
}

/**
 * 2. Load Customer Conversion Rates & USD/NGN Setting (Requirements 5.B & 6)
 */
async function loadAdminCryptoSettings() {
  try {
    const { ok, data } = await adminFetch('/admin/crypto/settings');
    if (!ok || !data?.success) return;

    const s = data.settings || {};
    const rates = s.customerRates || {};
    const usdNgn = Number(s.usdNgnRate) || 1500;
    const usdtRate = Number(rates.USDT) || 1550;
    const usdcRate = Number(rates.USDC) || 1545;

    const inputUsdt = document.getElementById('admRateUsdt');
    const inputUsdc = document.getElementById('admRateUsdc');
    const inputUsdNgn = document.getElementById('admRateUsdNgn');
    const autoCreditCheckbox = document.getElementById('admCryptoAutoCredit');
    const metaEl = document.getElementById('admCryptoSettingsMeta');

    if (inputUsdt) inputUsdt.value = usdtRate;
    if (inputUsdc) inputUsdc.value = usdcRate;
    if (inputUsdNgn) inputUsdNgn.value = usdNgn;
    if (autoCreditCheckbox) autoCreditCheckbox.checked = s.autoCreditWithAdminRate === true;

    if (metaEl) {
      const dateStr = s.updatedAt ? formatDateTime(s.updatedAt) : 'Never';
      const userStr = s.updatedBy ? `by ${escapeAdminHtml(s.updatedBy)}` : '';
      const sourceStr = s.rateSource || 'Administrator Configured (Manual Rate)';
      metaEl.innerHTML = `<strong>Rate Source:</strong> ${escapeAdminHtml(sourceStr)}<br><strong>Last Updated:</strong> ${dateStr} ${userStr}`;
    }

    updateAdminIllustration(usdtRate, usdNgn);
  } catch (err) {
    console.error('loadAdminCryptoSettings error:', err);
  }
}

/**
 * Update illustration values based on current rates
 */
function updateAdminIllustration(usdtRate, usdNgnRate) {
  const feeEl = document.getElementById('admIllustrationFeeNaira');
  const grossEl = document.getElementById('admIllustrationGross');
  const netEl = document.getElementById('admIllustrationNet');

  const feeNaira = 1.00 * usdNgnRate;
  const grossNaira = 100 * usdtRate;
  const netNaira = Math.max(0, grossNaira - feeNaira);

  if (feeEl) feeEl.innerText = `₦${feeNaira.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (grossEl) grossEl.innerText = `₦${grossNaira.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Gross`;
  if (netEl) netEl.innerText = `₦${netNaira.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Save Customer Rates & USD/NGN Exchange Rate (Requirements 5.B & 6)
 */
async function saveAdminCryptoSettings(e) {
  if (e) e.preventDefault();

  const usdtRate = parseFloat(document.getElementById('admRateUsdt')?.value);
  const usdcRate = parseFloat(document.getElementById('admRateUsdc')?.value);
  const usdNgnRate = parseFloat(document.getElementById('admRateUsdNgn')?.value);
  const autoCredit = document.getElementById('admCryptoAutoCredit')?.checked === true;
  const btn = document.getElementById('btnSaveCryptoSettings');

  if (isNaN(usdtRate) || usdtRate <= 0 || isNaN(usdcRate) || usdcRate <= 0) {
    showAdminToast('Please provide valid positive rates for USDT and USDC.', 'warning');
    return;
  }
  if (isNaN(usdNgnRate) || usdNgnRate <= 0) {
    showAdminToast('Please provide a valid USD-to-NGN exchange rate.', 'warning');
    return;
  }

  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Saving Rates...`;
  }

  try {
    const { ok, data } = await adminFetch('/admin/crypto/settings', {
      method: 'POST',
      body: JSON.stringify({
        customerRates: {
          USDT: usdtRate,
          USDC: usdcRate
        },
        usdNgnRate: usdNgnRate,
        autoCreditWithAdminRate: autoCredit,
        autoConvertEnabled: true
      })
    });

    if (ok && data?.success) {
      showAdminToast('Customer conversion rates and USD/NGN exchange rate updated successfully!', 'success');
      loadAdminCryptoSettings();
    } else {
      showAdminToast(data?.message || 'Failed to update cryptocurrency rates.', 'error');
    }
  } catch (err) {
    console.error('saveAdminCryptoSettings error:', err);
    showAdminToast(`Network error: ${err.message}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}

/**
 * 3. Load Independent Fee Report & Ledger (Requirement 8)
 */
async function loadAdminCryptoFeeReport() {
  const tokenFilter = document.getElementById('admCryptoTokenFilter')?.value || 'all';
  const searchFilter = document.getElementById('admCryptoSearchInput')?.value || '';

  const totalCountEl = document.getElementById('admCryptoTotalCount');
  const feesUsdEl = document.getElementById('admCryptoTotalFeesUsd');
  const feesNgnEl = document.getElementById('admCryptoTotalFeesNgn');
  const grossNgnEl = document.getElementById('admCryptoTotalGrossNgn');

  const coinTbody = document.getElementById('admCryptoFeesByCoinBody');
  const dateTbody = document.getElementById('admCryptoFeesByDateBody');
  const convTbody = document.getElementById('admCryptoConversionsTableBody');

  try {
    const query = new URLSearchParams({
      token: tokenFilter,
      search: searchFilter
    });

    const { ok, data } = await adminFetch(`/admin/crypto/fee-report?${query.toString()}`);
    if (!ok || !data?.success) {
      if (convTbody) {
        convTbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding: 24px; color: #f87171;">Failed to load conversion fee records.</td></tr>`;
      }
      return;
    }

    const sum = data.summary || {};

    if (totalCountEl) totalCountEl.innerText = (sum.totalConversions || 0).toLocaleString();
    if (feesUsdEl) feesUsdEl.innerText = `$${Number(sum.totalFeesUsd || 0).toFixed(2)}`;
    if (feesNgnEl) feesNgnEl.innerText = formatNaira(sum.totalFeesNaira || 0);
    if (grossNgnEl) grossNgnEl.innerText = formatNaira(sum.totalGrossNaira || 0);

    // Grouped by Coin
    if (coinTbody) {
      const coins = Object.values(data.groupedByCoin || {});
      if (coins.length === 0) {
        coinTbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding: 18px; color: var(--text-muted);">No conversion fees recorded yet</td></tr>`;
      } else {
        coinTbody.innerHTML = coins.map(c => `
          <tr>
            <td><strong style="color: #FFF;">${escapeAdminHtml(c.token)}</strong></td>
            <td>${(c.count || 0).toLocaleString()}</td>
            <td style="font-family: var(--font-mono);">${c.totalCryptoAmount} ${escapeAdminHtml(c.token)}</td>
            <td style="font-family: var(--font-mono); color: var(--accent-emerald); font-weight: 700;">$${Number(c.totalFeesUsd || 0).toFixed(2)}</td>
            <td style="font-family: var(--font-mono); color: #60a5fa; font-weight: 700;">${formatNaira(c.totalFeesNaira || 0)}</td>
          </tr>
        `).join('');
      }
    }

    // Grouped by Date
    if (dateTbody) {
      const dates = Object.values(data.groupedByDate || {});
      if (dates.length === 0) {
        dateTbody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding: 18px; color: var(--text-muted);">No conversion fees recorded yet</td></tr>`;
      } else {
        dateTbody.innerHTML = dates.map(d => `
          <tr>
            <td style="font-size: 0.82rem; color: #FFF;">${escapeAdminHtml(d.date)}</td>
            <td>${(d.count || 0).toLocaleString()}</td>
            <td style="font-family: var(--font-mono); color: var(--accent-emerald); font-weight: 700;">$${Number(d.totalFeesUsd || 0).toFixed(2)}</td>
            <td style="font-family: var(--font-mono); color: #60a5fa; font-weight: 700;">${formatNaira(d.totalFeesNaira || 0)}</td>
          </tr>
        `).join('');
      }
    }

    // Conversions Ledger Table
    if (convTbody) {
      const list = data.conversions || [];
      if (list.length === 0) {
        convTbody.innerHTML = `
          <tr>
            <td colspan="10" style="text-align: center; padding: 36px 14px; color: var(--text-muted);">
              <i class="fa-solid fa-receipt" style="font-size: 2rem; opacity: 0.35; margin-bottom: 8px; display: block;"></i>
              No cryptocurrency conversions recorded yet. Incoming deposits confirmed by Ziiropay will automatically show here with $1 platform fees audited.
            </td>
          </tr>
        `;
      } else {
        convTbody.innerHTML = list.map(c => {
          const statusBadge = getAdminCryptoStatusBadge(c.status);
          const dateStr = c.createdAt ? formatDateTime(c.createdAt) : 'N/A';
          const grossNaira = Number(c.grossNaira || 0);
          const feeNaira = Number(c.feeNaira || (1.00 * (Number(c.usdNgnRate) || 1500)));
          const credited = Number(c.creditedAmount || c.netCreditedNaira || 0);
          const usdRate = Number(c.usdNgnRate || 1500);

          return `
            <tr>
              <td style="font-size: 0.8rem; color: var(--text-muted); white-space: nowrap;">${dateStr}</td>
              <td>
                <div style="font-family: var(--font-mono); font-size: 0.78rem; font-weight: 700; color: #FFF;" title="${escapeAdminHtml(c.reference || '')}">
                  ${escapeAdminHtml((c.reference || '-').slice(0, 18))}...
                </div>
                ${c.hash ? `<div style="font-size: 0.7rem; color: var(--text-muted);" title="${escapeAdminHtml(c.hash)}">Tx: ${escapeAdminHtml(c.hash.slice(0, 14))}...</div>` : ''}
              </td>
              <td>
                <div style="font-weight: 600; color: #FFF; font-size: 0.84rem;">${escapeAdminHtml(c.userName || c.userFullName || 'User')}</div>
                <div style="font-size: 0.72rem; color: var(--text-muted);">${escapeAdminHtml(c.userEmail || c.userPhone || c.userId || '')}</div>
              </td>
              <td>
                <strong style="color: #FFF;">${escapeAdminHtml(c.token || 'USDT')}</strong>
                <span style="font-size: 0.72rem; background: rgba(56, 189, 248, 0.12); color: var(--accent-blue-light); padding: 2px 6px; border-radius: 4px; margin-left: 4px;">${escapeAdminHtml(c.chain || '-')}</span>
              </td>
              <td style="font-family: var(--font-mono); font-weight: 700; color: #FFF;">
                ${c.cryptoAmount != null ? `${c.cryptoAmount} ${escapeAdminHtml(c.token || '')}` : '-'}
              </td>
              <td style="font-family: var(--font-mono); color: #FFF;">${formatNaira(grossNaira)}</td>
              <td style="font-family: var(--font-mono); color: #f87171; font-weight: 600;">
                -${formatNaira(feeNaira)} <span style="font-size: 0.7rem; color: var(--text-muted);">($1)</span>
              </td>
              <td style="font-family: var(--font-mono); font-size: 0.8rem; color: var(--text-secondary);">₦${usdRate.toLocaleString()}</td>
              <td style="font-family: var(--font-mono); font-weight: 700; color: var(--accent-emerald); font-size: 0.95rem;">
                ${formatNaira(credited)}
              </td>
              <td>${statusBadge}</td>
            </tr>
          `;
        }).join('');
      }
    }
  } catch (err) {
    console.error('loadAdminCryptoFeeReport error:', err);
    if (convTbody) {
      convTbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding: 20px; color: #f87171;">Connection error loading reports: ${escapeAdminHtml(err.message)}</td></tr>`;
    }
  }
}

/**
 * Status badge for admin conversion ledger
 */
function getAdminCryptoStatusBadge(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'successful' || s === 'completed') {
    return `<span class="badge" style="background: rgba(0, 208, 156, 0.15); color: #00D09C; border: 1px solid rgba(0, 208, 156, 0.3);"><i class="fa-solid fa-check"></i> Successful</span>`;
  }
  if (s === 'detected' || s === 'received') {
    return `<span class="badge" style="background: rgba(56, 189, 248, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.3);"><i class="fa-solid fa-satellite-dish"></i> Detected</span>`;
  }
  if (s === 'confirming') {
    return `<span class="badge" style="background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.3);"><i class="fa-solid fa-spinner fa-spin"></i> Confirming</span>`;
  }
  if (s === 'processing' || s === 'converting') {
    return `<span class="badge" style="background: rgba(168, 85, 247, 0.15); color: #c084fc; border: 1px solid rgba(168, 85, 247, 0.3);"><i class="fa-solid fa-gear fa-spin"></i> Converting</span>`;
  }
  if (s === 'failed' || s === 'rejected') {
    return `<span class="badge" style="background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.3);"><i class="fa-solid fa-xmark"></i> Failed</span>`;
  }
  return `<span class="badge" style="background: rgba(148, 163, 184, 0.15); color: #cbd5e1;"><i class="fa-regular fa-clock"></i> Awaiting</span>`;
}

/**
 * 4. Manual Deposit Reconcile Tool (Requirement 4 & 10)
 */
async function triggerAdminCryptoReconcile() {
  const inputEl = document.getElementById('admReconcileRefInput');
  const noticeEl = document.getElementById('admReconcileResultNotice');
  const btn = document.getElementById('btnAdminTriggerReconcile');

  const val = inputEl?.value?.trim();
  if (!val) {
    showAdminToast('Please enter a Ziiropay reference, sub_id, or address to reconcile.', 'warning');
    return;
  }

  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Reconciling with Ziiropay...`;
  }
  if (noticeEl) noticeEl.style.display = 'none';

  try {
    const { ok, data } = await adminFetch('/admin/crypto/reconcile', {
      method: 'POST',
      body: JSON.stringify({ reference: val, hash: val })
    });

    if (noticeEl) {
      noticeEl.style.display = 'block';
      if (ok && data?.success) {
        noticeEl.innerHTML = `
          <div style="background: rgba(0, 208, 156, 0.12); border: 1px solid rgba(0, 208, 156, 0.3); border-radius: var(--radius-sm); padding: 14px; color: #a7f3d0; font-size: 0.86rem;">
            <strong style="color: #FFF;"><i class="fa-solid fa-circle-check" style="color: var(--accent-emerald);"></i> Reconciliation Complete:</strong>
            <p style="margin: 4px 0 0 0; color: #FFF;">${escapeAdminHtml(data.message)}</p>
            ${data.credited ? `<div style="margin-top: 6px; font-weight: 700; color: var(--accent-emerald);">₦${Number(data.netCreditedNaira || 0).toLocaleString()} credited to user Main Wallet (Fixed $1 fee applied: ₦${Number(data.feeNaira || 0).toLocaleString()}).</div>` : ''}
          </div>
        `;
        showAdminToast(data.message, 'success');
        loadAdminCryptoFeeReport();
      } else {
        noticeEl.innerHTML = `
          <div style="background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.3); border-radius: var(--radius-sm); padding: 14px; color: #fca5a5; font-size: 0.86rem;">
            <strong style="color: #FFF;"><i class="fa-solid fa-circle-exclamation" style="color: #ef4444;"></i> Reconciliation Result:</strong>
            <p style="margin: 4px 0 0 0;">${escapeAdminHtml(data?.message || 'Transaction could not be reconciled or was not found in confirmed status.')}</p>
          </div>
        `;
        showAdminToast(data?.message || 'Reconciliation did not find confirmed transaction.', 'info');
      }
    }
  } catch (err) {
    console.error('triggerAdminCryptoReconcile error:', err);
    if (noticeEl) {
      noticeEl.style.display = 'block';
      noticeEl.innerHTML = `
        <div style="background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.3); border-radius: var(--radius-sm); padding: 14px; color: #fca5a5; font-size: 0.86rem;">
          <i class="fa-solid fa-triangle-exclamation"></i> Communication error: ${escapeAdminHtml(err.message)}
        </div>
      `;
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}

// -------------------------------------------------------------
// ADMIN REFERRAL PROGRAM MANAGEMENT
// -------------------------------------------------------------
async function loadAdminReferrals(forceRefresh = false) {
  const campaignsTbody = document.getElementById('admRefCampaignsTableBody');
  const suspTbody = document.getElementById('admRefSuspiciousTableBody');

  try {
    const { ok, data } = await adminFetch('/admin/referrals');
    if (!ok || !data.success) {
      showAdminToast(data?.message || 'Failed to load referral program data', 'error');
      return;
    }

    // 1. Render Summary Cards
    const summary = data.summary || {};
    const totalRefEl = document.getElementById('admRefTotalReferrers');
    if (totalRefEl) totalRefEl.innerText = (summary.totalReferrers || 0).toLocaleString();

    const totalReferredUsersEl = document.getElementById('admRefTotalReferredUsers');
    if (totalReferredUsersEl) totalReferredUsersEl.innerText = (summary.totalReferredUsers || 0).toLocaleString();

    const totalVolumeEl = document.getElementById('admRefTotalVolume');
    if (totalVolumeEl) totalVolumeEl.innerText = `₦${(summary.totalQualifyingVolume || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const totalRewardsPaidEl = document.getElementById('admRefTotalRewardsPaid');
    if (totalRewardsPaidEl) totalRewardsPaidEl.innerText = `₦${(summary.totalRewardsPaid || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    // 2. Render Campaigns Table
    if (campaignsTbody) {
      const campaigns = data.campaigns || [];
      if (campaigns.length === 0) {
        campaignsTbody.innerHTML = `
          <tr>
            <td colspan="8" style="text-align: center; padding: 28px; color: var(--text-muted);">
              No customer referral campaigns recorded yet.
            </td>
          </tr>
        `;
      } else {
        campaignsTbody.innerHTML = campaigns.map(c => {
          let statusBadge = '';
          if (c.status === 'rewarded') {
            statusBadge = `<span class="badge" style="background: rgba(16, 185, 129, 0.15); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.3);"><i class="fa-solid fa-check"></i> Rewarded</span>`;
          } else if (c.status === 'completed') {
            statusBadge = `<span class="badge" style="background: rgba(245, 158, 11, 0.15); color: #f59e0b; border: 1px solid rgba(245, 158, 11, 0.3);"><i class="fa-solid fa-circle-check"></i> Eligible</span>`;
          } else {
            statusBadge = `<span class="badge" style="background: rgba(59, 130, 246, 0.15); color: #60a5fa; border: 1px solid rgba(59, 130, 246, 0.3);">In Progress</span>`;
          }

          const rewardCreditedBadge = c.rewardCredited
            ? `<span style="color: #10b981; font-weight: 700;"><i class="fa-solid fa-check"></i> Yes (₦5,000)</span>`
            : `<span style="color: var(--text-muted);">No</span>`;

          const refProgress = `${c.totalReferred} / ${c.targetReferrals || 50}`;
          const volProgress = `₦${(c.qualifyingVolume || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

          return `
            <tr>
              <td>
                <div style="font-weight: 700; color: #FFF;">${escapeAdminHtml(c.referrerName)}</div>
                <div style="font-size: 0.78rem; color: var(--text-muted);">${escapeAdminHtml(c.referrerEmail)} | ${escapeAdminHtml(c.referrerPhone)}</div>
              </td>
              <td style="font-family: var(--font-mono); font-weight: 700; color: var(--accent-blue-light);">${escapeAdminHtml(c.referralCode)}</td>
              <td style="font-weight: 700;">
                <div>${refProgress}</div>
                <div style="font-size: 0.74rem; color: var(--text-muted);">${Math.min(100, Math.round((c.totalReferred / (c.targetReferrals || 50)) * 100))}% of target</div>
              </td>
              <td style="font-family: var(--font-mono); font-weight: 700; color: ${c.qualifyingVolume >= 50000 ? 'var(--accent-emerald)' : '#FFF'};">
                <div>${volProgress}</div>
                <div style="font-size: 0.74rem; color: var(--text-muted);">${Math.min(100, Math.round(((c.qualifyingVolume || 0) / (c.targetVolume || 50000)) * 100))}% of ₦50k</div>
              </td>
              <td>${statusBadge}</td>
              <td>${rewardCreditedBadge}</td>
              <td style="font-family: var(--font-mono); font-size: 0.78rem; color: var(--text-muted);">
                ${c.rewardTxId ? escapeAdminHtml(c.rewardTxId) : '-'}
              </td>
              <td>
                <button type="button" class="btn btn-outline btn-sm" onclick="adminReevaluateReferral('${c.referrerId}')" style="font-size: 0.75rem; padding: 4px 8px;">
                  <i class="fa-solid fa-calculator"></i> Re-check
                </button>
              </td>
            </tr>
          `;
        }).join('');
      }
    }

    // 3. Render Suspicious / Anti-Fraud Table
    if (suspTbody) {
      const suspicious = data.suspiciousActivities || [];
      if (suspicious.length === 0) {
        suspTbody.innerHTML = `
          <tr>
            <td colspan="5" style="text-align: center; padding: 24px; color: var(--text-muted);">
              <i class="fa-solid fa-shield-check" style="color: var(--accent-emerald); font-size: 1.2rem; margin-right: 6px;"></i> No suspicious referral attempts or fraud events recorded.
            </td>
          </tr>
        `;
      } else {
        suspTbody.innerHTML = suspicious.map(s => {
          const dateStr = s.createdAt
            ? new Date(s.createdAt).toLocaleString('en-GB')
            : '-';
          return `
            <tr>
              <td style="font-size: 0.8rem; color: var(--text-muted);">${dateStr}</td>
              <td style="font-family: var(--font-mono); font-size: 0.82rem; color: #FFF;">${escapeAdminHtml(s.referrerId || '-')}</td>
              <td style="font-family: var(--font-mono); font-size: 0.82rem; color: var(--text-muted);">${escapeAdminHtml(s.attemptedUserId || s.phone || s.email || '-')}</td>
              <td>
                <span class="badge" style="background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.3);">
                  <i class="fa-solid fa-ban"></i> ${escapeAdminHtml(s.reason || 'Blocked')}
                </span>
              </td>
              <td style="font-family: var(--font-mono); font-size: 0.8rem; color: var(--text-muted);">${escapeAdminHtml(s.ip || '-')}</td>
            </tr>
          `;
        }).join('');
      }
    }

    if (forceRefresh) {
      showAdminToast('Referral program data refreshed successfully', 'success');
    }
  } catch (err) {
    console.error('loadAdminReferrals error:', err);
    showAdminToast(`Error loading referrals: ${err.message}`, 'error');
  }
}

/**
 * Manually evaluate and credit a referrer's reward if criteria are satisfied
 */
async function adminReevaluateReferral(userId) {
  if (!userId) return;
  try {
    showAdminToast('Re-evaluating user referral status...', 'info');
    const { ok, data } = await adminFetch(`/admin/referrals/evaluate/${userId}`, {
      method: 'POST'
    });
    if (ok && data.success) {
      const res = data.result || {};
      if (res.credited) {
        showAdminToast(`Success! ₦5,000 reward credited (Tx: ${res.rewardTxId})`, 'success');
      } else if (res.alreadyCredited) {
        showAdminToast('Referrer has already received their ₦5,000 reward.', 'info');
      } else {
        showAdminToast('Evaluation complete: User has not yet met the 50 referrals & ₦50,000 volume threshold.', 'info');
      }
      loadAdminReferrals(false);
    } else {
      showAdminToast(data?.message || 'Failed to evaluate referral', 'error');
    }
  } catch (err) {
    console.error('adminReevaluateReferral error:', err);
    showAdminToast(`Evaluation error: ${err.message}`, 'error');
  }
}

window.loadAdminReferrals = loadAdminReferrals;
window.adminReevaluateReferral = adminReevaluateReferral;



