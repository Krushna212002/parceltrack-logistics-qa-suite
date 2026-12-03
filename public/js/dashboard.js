(function () {
  let currentUser = null;
  let allPincodes = [];
  let pendingCancelCallback = null;
  let activeOtpCallback = null;
  let activeNdrCallback = null;
  let lastErrorCsv = '';

  const SCAN_CHAIN = [
    'BOOKED',
    'PICKED_UP',
    'ORIGIN_HUB',
    'IN_TRANSIT',
    'DEST_HUB',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
  ];

  if (window.ptkTheme) {
    window.ptkTheme.bindToggleButton(document.getElementById('theme-toggle-dashboard'));
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatInr(amount) {
    return '₹' + Number(amount || 0).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function getInitials(name) {
    const parts = String(name || 'PT').trim().split(/\s+/);
    return (parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '');
  }

  let toastTimer = null;
  function showToast(msg, type = 'success') {
    const el = document.getElementById('global-alert');
    el.innerHTML = `<span>${escapeHtml(msg)}</span><div class="toast-bar"></div>`;
    el.className = `toast ${type === 'error' ? 'toast-error' : 'toast-success'}`;
    el.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 4500);
  }

  function bindCopyButtons(rootEl) {
    rootEl.querySelectorAll('.copy-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const val = btn.getAttribute('data-copy');
        try {
          if (navigator.clipboard) {
            await navigator.clipboard.writeText(val);
          }
          showToast(`Copied AWB ${val} to clipboard`);
        } catch {
          showToast(`AWB: ${val}`);
        }
      });
    });
  }

  // Cancel Modal
  const cancelModal = document.getElementById('cancel-modal');
  const cancelModalDesc = document.getElementById('cancel-modal-desc');
  document.getElementById('cancel-modal-close').addEventListener('click', () => {
    cancelModal.classList.add('hidden');
    pendingCancelCallback = null;
  });
  document.getElementById('cancel-modal-confirm').addEventListener('click', async () => {
    cancelModal.classList.add('hidden');
    if (pendingCancelCallback) {
      const fn = pendingCancelCallback;
      pendingCancelCallback = null;
      await fn();
    }
  });
  function openCancelModal(awb, onConfirm) {
    cancelModalDesc.textContent = `Cancel shipment ${awb}? Because it is still in BOOKED status, the full freight charge will be credited back to the merchant wallet immediately.`;
    pendingCancelCallback = onConfirm;
    cancelModal.classList.remove('hidden');
  }

  // OTP Modal
  const otpModal = document.getElementById('otp-modal');
  const otpModalAwb = document.getElementById('otp-modal-awb');
  const otpModalInput = document.getElementById('otp-modal-input');
  const otpModalError = document.getElementById('otp-modal-error');
  document.getElementById('otp-modal-close').addEventListener('click', () => {
    otpModal.classList.add('hidden');
    activeOtpCallback = null;
  });
  document.getElementById('otp-modal-submit').addEventListener('click', async () => {
    if (!activeOtpCallback) return;
    otpModalError.classList.add('hidden');
    try {
      await activeOtpCallback(otpModalInput.value.trim());
      otpModal.classList.add('hidden');
      activeOtpCallback = null;
    } catch (err) {
      otpModalError.textContent = err.message;
      otpModalError.classList.remove('hidden');
    }
  });
  function openOtpModal(awb, onSubmit) {
    otpModalAwb.textContent = awb;
    otpModalInput.value = '';
    otpModalError.classList.add('hidden');
    activeOtpCallback = onSubmit;
    otpModal.classList.remove('hidden');
    otpModalInput.focus();
  }

  // NDR Modal
  const ndrModal = document.getElementById('ndr-modal');
  const ndrModalAwb = document.getElementById('ndr-modal-awb');
  const ndrModalAttempt = document.getElementById('ndr-modal-attempt');
  const ndrReasonSelect = document.getElementById('ndr-reason-select');
  const ndrRemarksInput = document.getElementById('ndr-remarks-input');
  const ndrModalError = document.getElementById('ndr-modal-error');
  document.getElementById('ndr-modal-close').addEventListener('click', () => {
    ndrModal.classList.add('hidden');
    activeNdrCallback = null;
  });
  document.getElementById('ndr-modal-submit').addEventListener('click', async () => {
    if (!activeNdrCallback) return;
    ndrModalError.classList.add('hidden');
    try {
      await activeNdrCallback(ndrReasonSelect.value, ndrRemarksInput.value.trim());
      ndrModal.classList.add('hidden');
      activeNdrCallback = null;
    } catch (err) {
      ndrModalError.textContent = err.message;
      ndrModalError.classList.remove('hidden');
    }
  });
  function openNdrModal(awb, currentAttempts, onSubmit) {
    ndrModalAwb.textContent = awb;
    ndrModalAttempt.textContent = `${currentAttempts + 1}/3`;
    ndrRemarksInput.value = '';
    ndrModalError.classList.add('hidden');
    activeNdrCallback = onSubmit;
    ndrModal.classList.remove('hidden');
  }

  async function apiJson(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function setupNav(tabs, onSelect) {
    const nav = document.getElementById('role-nav');
    nav.innerHTML = tabs
      .map(
        (t, idx) => `
        <button
          type="button"
          class="nav-tab ${idx === 0 ? 'active' : ''}"
          data-tab="${t.id}"
          data-testid="${t.testId}"
        >${escapeHtml(t.label)}</button>
      `
      )
      .join('');

    nav.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        nav.querySelectorAll('.nav-tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        onSelect(btn.getAttribute('data-tab'));
      });
    });
  }

  function animateCount(el, targetValue, formatter) {
    const duration = 550;
    const start = performance.now();
    function tick(now) {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = formatter(targetValue * eased);
      if (progress < 1) {
        requestAnimationFrame(tick);
      } else {
        el.textContent = formatter(targetValue);
      }
    }
    requestAnimationFrame(tick);
  }

  function renderKpis(items) {
    const strip = document.getElementById('kpi-strip');
    strip.innerHTML = items
      .map(
        (item, idx) => `
        <div
          class="kpi-card"
          style="--kpi-accent:${item.accent || 'var(--accent-orange)'};--kpi-icon-bg:${item.iconBg || 'var(--accent-orange-tint)'};"
          data-testid="${item.testId}"
        >
          <div class="kpi-top">
            <div class="kpi-label">${escapeHtml(item.label)}</div>
            <div class="kpi-icon">${item.icon || ''}</div>
          </div>
          <div class="kpi-value ${item.mono ? 'mono' : ''}" data-kpi-idx="${idx}">${escapeHtml(item.value)}</div>
          ${item.sub ? `<div class="kpi-sub">${escapeHtml(item.sub)}</div>` : ''}
        </div>
      `
      )
      .join('');

    items.forEach((item, idx) => {
      if (typeof item.numericValue === 'number' && item.formatter) {
        const valEl = strip.querySelector(`[data-kpi-idx="${idx}"]`);
        if (valEl) animateCount(valEl, item.numericValue, item.formatter);
      }
    });
  }

  function renderAnalyticsCharts(shipments) {
    const row = document.getElementById('analytics-row');
    row.classList.remove('hidden');

    const STATUS_META = [
      { key: 'BOOKED', label: 'Booked', color: '#64748B' },
      { key: 'PICKED_UP', label: 'Picked Up', color: '#38BDF8' },
      { key: 'ORIGIN_HUB', label: 'Origin Hub', color: '#6366F1' },
      { key: 'IN_TRANSIT', label: 'In Transit', color: '#2563EB' },
      { key: 'DEST_HUB', label: 'Dest Hub', color: '#0EA5E9' },
      { key: 'OUT_FOR_DELIVERY', label: 'Out for Delivery', color: '#F59E0B' },
      { key: 'DELIVERED', label: 'Delivered', color: '#15803D' },
      { key: 'RTO_INITIATED', label: 'RTO Initiated', color: '#EF4444' },
      { key: 'RTO_DELIVERED', label: 'RTO Delivered', color: '#991B1B' },
      { key: 'CANCELLED', label: 'Cancelled', color: '#DC2626' },
    ];

    const counts = {};
    for (const s of shipments) {
      counts[s.status] = (counts[s.status] || 0) + 1;
    }

    const total = shipments.length;
    const radius = 58;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;

    const segments = STATUS_META.filter((m) => (counts[m.key] || 0) > 0).map((m) => {
      const count = counts[m.key] || 0;
      const pct = total > 0 ? count / total : 0;
      const len = pct * circumference;
      const seg = { ...m, count, pct: Math.round(pct * 100), len, offset };
      offset += len;
      return seg;
    });

    const donutContainer = document.getElementById('status-donut-container');
    donutContainer.innerHTML = `
      <div class="donut-svg-box">
        <svg viewBox="0 0 156 156" width="156" height="156">
          <circle cx="78" cy="78" r="${radius}" fill="none" stroke="var(--border-subtle)" stroke-width="18" />
          ${segments
            .map(
              (seg) => `
            <circle
              cx="78"
              cy="78"
              r="${radius}"
              fill="none"
              stroke="${seg.color}"
              stroke-width="18"
              stroke-dasharray="${seg.len.toFixed(2)} ${circumference.toFixed(2)}"
              stroke-dashoffset="${(-seg.offset).toFixed(2)}"
              transform="rotate(-90 78 78)"
            />`
            )
            .join('')}
        </svg>
        <div class="donut-center">
          <strong class="mono">${total}</strong>
          <span>Orders</span>
        </div>
      </div>
      <div class="chart-legend">
        ${
          segments.length === 0
            ? '<div style="color:var(--text-muted);font-size:13px;">No shipments yet</div>'
            : segments
                .map(
                  (seg) => `
              <div class="legend-row">
                <span class="legend-left">
                  <span class="legend-dot" style="background:${seg.color};"></span>
                  ${escapeHtml(seg.label)}
                </span>
                <span class="mono" style="font-weight:700;">${seg.count} (${seg.pct}%)</span>
              </div>
            `
                )
                .join('')
        }
      </div>
    `;

    const ZONES = ['LOCAL', 'REGIONAL', 'METRO', 'REMOTE'];
    const zoneStats = ZONES.map((z) => {
      const matching = shipments.filter((s) => s.zone === z && s.status !== 'CANCELLED');
      const revenue = matching.reduce((acc, s) => acc + Number(s.totalCharge || 0), 0);
      return { zone: z, count: matching.length, revenue };
    });
    const maxRev = Math.max(1, ...zoneStats.map((z) => z.revenue));

    const barContainer = document.getElementById('zone-bar-container');
    barContainer.innerHTML = zoneStats
      .map(
        (z) => `
        <div class="hbar-row">
          <div class="hbar-meta">
            <span>${escapeHtml(z.zone)} <span style="color:var(--text-muted);font-weight:500;">(${z.count} orders)</span></span>
            <span class="mono">${formatInr(z.revenue)}</span>
          </div>
          <div class="hbar-track">
            <div class="hbar-fill" data-target-width="${Math.round((z.revenue / maxRev) * 100)}"></div>
          </div>
        </div>
      `
      )
      .join('');

    requestAnimationFrame(() => {
      barContainer.querySelectorAll('.hbar-fill').forEach((bar) => {
        bar.style.width = `${bar.getAttribute('data-target-width') || 0}%`;
      });
    });
  }

  function renderStatusCell(s, showOtpChip) {
    const pulsing =
      s.status === 'IN_TRANSIT' ||
      s.status === 'OUT_FOR_DELIVERY' ||
      s.status === 'ORIGIN_HUB' ||
      s.status === 'DEST_HUB'
        ? ' badge-pulse'
        : '';

    const parts = [
      `<span class="badge badge-${escapeHtml(s.status)}${pulsing}">${escapeHtml(s.status)}</span>`,
    ];
    if (s.slaBreached) {
      parts.push(
        `<span class="badge badge-SLA" data-testid="sla-breached-badge-${escapeHtml(s.awbNumber)}">SLA Breached</span>`
      );
    }
    if (s.ndrAttempts > 0) {
      parts.push(
        `<span class="badge badge-NDR" data-testid="ndr-pill-${escapeHtml(s.awbNumber)}">NDR (${s.ndrAttempts}/3)</span>`
      );
    }
    if (showOtpChip && s.status === 'OUT_FOR_DELIVERY' && s.deliveryOtp) {
      parts.push(
        `<span class="otp-chip" data-testid="otp-chip-${escapeHtml(s.awbNumber)}">OTP: ${escapeHtml(s.deliveryOtp)}</span>`
      );
    }
    return `<div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;">${parts.join('')}</div>`;
  }

  function renderAwbCell(awb) {
    return `
      <div class="awb-chip">
        <a href="/track?awb=${encodeURIComponent(awb)}" class="mono" style="font-weight:700;">${escapeHtml(awb)}</a>
        <button type="button" class="copy-btn" data-copy="${escapeHtml(awb)}" title="Copy AWB">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
        </button>
      </div>
    `;
  }

  function getNextScanStatus(status) {
    const idx = SCAN_CHAIN.indexOf(status);
    if (idx === -1 || idx >= SCAN_CHAIN.length - 1) return null;
    return SCAN_CHAIN[idx + 1];
  }

  async function initAdmin() {
    document.getElementById('admin-view').classList.remove('hidden');

    setupNav(
      [
        { id: 'shipments', label: 'Overview & Shipments', testId: 'tab-admin-shipments' },
        { id: 'cod', label: 'COD Settlement', testId: 'tab-admin-cod' },
        { id: 'claims', label: 'Claims Review', testId: 'tab-admin-claims' },
        { id: 'pincodes', label: 'Pincode Serviceability', testId: 'tab-admin-pincodes' },
        { id: 'users', label: 'Users', testId: 'tab-admin-users' },
      ],
      (tabId) => {
        document.getElementById('panel-admin-shipments').classList.toggle('hidden', tabId !== 'shipments');
        document.getElementById('panel-admin-cod').classList.toggle('hidden', tabId !== 'cod');
        document.getElementById('panel-admin-claims').classList.toggle('hidden', tabId !== 'claims');
        document.getElementById('panel-admin-pincodes').classList.toggle('hidden', tabId !== 'pincodes');
        document.getElementById('panel-admin-users').classList.toggle('hidden', tabId !== 'users');
      }
    );

    async function refreshAdminSummary() {
      const s = await apiJson('/api/dashboard/summary');
      renderKpis([
        {
          label: 'Active Shipments',
          value: String(s.activeShipments),
          numericValue: s.activeShipments,
          formatter: (v) => String(Math.round(v)),
          sub: `${s.totalShipments} total · ${s.ndrRtoCount} NDR/RTO · ${s.slaBreachedCount} SLA breached`,
          accent: '#2563EB',
          iconBg: 'var(--info-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/></svg>',
          testId: 'kpi-active-shipments',
        },
        {
          label: 'Delivered Count',
          value: String(s.deliveredCount),
          numericValue: s.deliveredCount,
          formatter: (v) => String(Math.round(v)),
          sub: `${s.serviceablePincodes}/${s.totalPincodes} pincodes active`,
          accent: '#15803D',
          iconBg: 'var(--success-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>',
          testId: 'kpi-delivered-count',
        },
        {
          label: 'Pending COD & Claims',
          value: formatInr(s.pendingCodAmount),
          numericValue: s.pendingCodAmount,
          formatter: formatInr,
          sub: `${s.pendingCodCount} unsettled COD · ${s.openClaimsCount} open claims`,
          mono: true,
          accent: '#F59E0B',
          iconBg: 'var(--warn-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>',
          testId: 'kpi-serviceable-pincodes',
        },
        {
          label: 'Total Revenue',
          value: formatInr(s.totalRevenue),
          numericValue: s.totalRevenue,
          formatter: formatInr,
          sub: s.hubName,
          mono: true,
          accent: '#EA580C',
          iconBg: 'var(--accent-orange-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3h12M6 8h12M6 13l8.5 8M6 13h3a4 4 0 0 0 0-8"/></svg>',
          testId: 'kpi-total-revenue',
        },
      ]);
    }

    async function loadAdminShipments() {
      const search = document.getElementById('admin-search-input').value.trim();
      const status = document.getElementById('admin-status-filter').value;
      const qs = new URLSearchParams();
      if (search) qs.set('search', search);
      if (status) qs.set('status', status);

      const data = await apiJson(`/api/shipments?${qs.toString()}`);
      if (!search && !status) {
        renderAnalyticsCharts(data.shipments);
      }

      const tbody = document.getElementById('admin-shipments-tbody');
      if (data.shipments.length === 0) {
        tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:var(--text-muted);padding:24px;">No shipments match the current filter</td></tr>';
        return;
      }

      tbody.innerHTML = data.shipments
        .map((s) => {
          const nextScan = getNextScanStatus(s.status);
          let scanBtnHtml = '';
          if (nextScan && nextScan !== 'DELIVERED') {
            scanBtnHtml = `<button type="button" class="btn btn-secondary btn-sm admin-scan-btn" data-awb="${escapeHtml(s.awbNumber)}" data-next="${escapeHtml(nextScan)}" data-testid="admin-scan-btn-${escapeHtml(s.awbNumber)}">Scan &rarr; ${escapeHtml(nextScan)}</button>`;
          } else if (nextScan === 'DELIVERED') {
            scanBtnHtml = `<button type="button" class="btn btn-primary btn-sm admin-otp-btn" data-awb="${escapeHtml(s.awbNumber)}" data-testid="admin-deliver-otp-btn-${escapeHtml(s.awbNumber)}">Deliver (OTP)</button>`;
          }
          return `
          <tr data-testid="shipment-row-${escapeHtml(s.awbNumber)}">
            <td>${renderAwbCell(s.awbNumber)}</td>
            <td><strong>${escapeHtml(s.merchantCompany || s.merchantName || '')}</strong></td>
            <td>${escapeHtml(s.originCity)} <span class="mono" style="color:var(--text-muted);">(${escapeHtml(s.originPincode)})</span> &rarr; ${escapeHtml(s.destCity)} <span class="mono" style="color:var(--text-muted);">(${escapeHtml(s.destPincode)})</span></td>
            <td><span class="badge badge-zone">${escapeHtml(s.zone)}</span></td>
            <td>${escapeHtml(s.receiverName)}</td>
            <td>${escapeHtml(s.paymentMode)}${s.paymentMode === 'COD' ? ` <span class="mono">(${formatInr(s.codAmount)})</span>` : ''}</td>
            <td class="num-col mono">${s.chargeableWeightKg.toFixed(2)} kg</td>
            <td class="num-col mono" style="font-weight:700;">${formatInr(s.totalCharge)}</td>
            <td>${renderStatusCell(s, true)}</td>
            <td style="white-space:nowrap;">
              ${scanBtnHtml}
              <a class="btn btn-secondary btn-sm" href="/api/shipments/${encodeURIComponent(s.awbNumber)}/label" target="_blank">Label</a>
              ${
                s.status === 'BOOKED'
                  ? `<button type="button" class="btn btn-danger btn-sm admin-cancel-btn" data-awb="${escapeHtml(s.awbNumber)}" data-testid="cancel-btn-${escapeHtml(s.awbNumber)}">Cancel</button>`
                  : ''
              }
            </td>
          </tr>
        `;
        })
        .join('');

      bindCopyButtons(tbody);

      tbody.querySelectorAll('.admin-scan-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const awb = btn.getAttribute('data-awb');
          const nextStatus = btn.getAttribute('data-next');
          try {
            await apiJson(`/api/shipments/${encodeURIComponent(awb)}/scan`, {
              method: 'POST',
              body: JSON.stringify({ nextStatus }),
            });
            showToast(`Scanned ${awb} → ${nextStatus}`);
            await Promise.all([refreshAdminSummary(), loadAdminShipments(), loadAdminCod()]);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      tbody.querySelectorAll('.admin-otp-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const awb = btn.getAttribute('data-awb');
          openOtpModal(awb, async (otp) => {
            await apiJson(`/api/shipments/${encodeURIComponent(awb)}/scan`, {
              method: 'POST',
              body: JSON.stringify({ nextStatus: 'DELIVERED', otp }),
            });
            showToast(`Delivered ${awb} with OTP verification`);
            await Promise.all([refreshAdminSummary(), loadAdminShipments(), loadAdminCod()]);
          });
        });
      });

      tbody.querySelectorAll('.admin-cancel-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const awb = btn.getAttribute('data-awb');
          openCancelModal(awb, async () => {
            try {
              await apiJson(`/api/shipments/${encodeURIComponent(awb)}/cancel`, { method: 'POST' });
              showToast(`Cancelled ${awb} and refunded freight to merchant wallet.`);
              await Promise.all([refreshAdminSummary(), loadAdminShipments()]);
            } catch (err) {
              showToast(err.message, 'error');
            }
          });
        });
      });
    }

    async function loadAdminCod() {
      const [pendingData, batchesData] = await Promise.all([
        apiJson('/api/cod/pending'),
        apiJson('/api/cod/batches'),
      ]);

      const merchantSelect = document.getElementById('cod-merchant-select');
      const uniqueMerchants = new Map();
      for (const p of pendingData.pendingShipments) {
        if (!uniqueMerchants.has(p.merchantId)) {
          uniqueMerchants.set(p.merchantId, p.merchantCompany);
        }
      }

      if (uniqueMerchants.size === 0) {
        merchantSelect.innerHTML = '<option value="">No pending COD merchants</option>';
      } else {
        merchantSelect.innerHTML = Array.from(uniqueMerchants.entries())
          .map(([id, name]) => `<option value="${id}">${escapeHtml(name)}</option>`)
          .join('');
      }

      const pendingTbody = document.getElementById('admin-cod-pending-tbody');
      if (pendingData.pendingShipments.length === 0) {
        pendingTbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:20px;">All delivered COD shipments are settled</td></tr>';
      } else {
        pendingTbody.innerHTML = pendingData.pendingShipments
          .map(
            (p) => `
            <tr>
              <td><input type="checkbox" class="cod-awb-checkbox" data-merchant-id="${p.merchantId}" value="${escapeHtml(p.awbNumber)}" checked data-testid="cod-select-${escapeHtml(p.awbNumber)}" /></td>
              <td class="mono" style="font-weight:700;">${escapeHtml(p.awbNumber)}</td>
              <td>${escapeHtml(p.merchantCompany)}</td>
              <td>${escapeHtml(p.destCity)} (${escapeHtml(p.destPincode)})</td>
              <td>${escapeHtml(p.receiverName)}</td>
              <td class="num-col mono" style="font-weight:700;">${formatInr(p.codAmount)}</td>
              <td class="mono">${escapeHtml(p.deliveredAt)}</td>
            </tr>
          `
          )
          .join('');
      }

      const batchesTbody = document.getElementById('admin-cod-batches-tbody');
      if (batchesData.batches.length === 0) {
        batchesTbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:20px;">No COD remittance batches settled yet</td></tr>';
      } else {
        batchesTbody.innerHTML = batchesData.batches
          .map(
            (b) => `
            <tr data-testid="cod-batch-row-${escapeHtml(b.batchCode)}">
              <td class="mono" style="font-weight:700;">${escapeHtml(b.batchCode)}</td>
              <td>${escapeHtml(b.merchantCompany)}</td>
              <td class="num-col mono">${b.totalShipments}</td>
              <td class="num-col mono" style="color:var(--success-green);font-weight:700;">${formatInr(b.totalCodAmount)}</td>
              <td>${escapeHtml(b.approvedByName || '')}</td>
              <td class="mono">${escapeHtml(b.settledAt || b.createdAt)}</td>
              <td><span class="badge badge-DELIVERED">${escapeHtml(b.status)}</span></td>
            </tr>
          `
          )
          .join('');
      }
    }

    document.getElementById('cod-settle-btn').addEventListener('click', async () => {
      const merchantId = Number(document.getElementById('cod-merchant-select').value);
      if (!merchantId) {
        showToast('No pending COD shipments selected for settlement', 'error');
        return;
      }

      const checked = Array.from(document.querySelectorAll('.cod-awb-checkbox:checked'))
        .filter((el) => Number(el.getAttribute('data-merchant-id')) === merchantId)
        .map((el) => el.value);

      if (checked.length === 0) {
        showToast('Select at least one COD AWB for the chosen merchant', 'error');
        return;
      }

      try {
        const res = await apiJson('/api/cod/settle', {
          method: 'POST',
          body: JSON.stringify({ merchantId, awbNumbers: checked }),
        });
        showToast(`Settled ${res.batch.batchCode} (${formatInr(res.batch.totalCodAmount)}) to merchant wallet`);
        await Promise.all([refreshAdminSummary(), loadAdminCod(), loadAdminShipments()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    async function loadAdminClaims() {
      const data = await apiJson('/api/claims');
      const tbody = document.getElementById('admin-claims-tbody');
      if (data.claims.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:20px;">No claims submitted yet</td></tr>';
        return;
      }

      tbody.innerHTML = data.claims
        .map(
          (c) => `
          <tr data-testid="claim-row-${escapeHtml(c.claimCode)}">
            <td class="mono" style="font-weight:700;">${escapeHtml(c.claimCode)}</td>
            <td class="mono">${escapeHtml(c.awbNumber)}</td>
            <td>${escapeHtml(c.merchantCompany || '')}</td>
            <td><span class="badge badge-zone">${escapeHtml(c.claimType)}</span></td>
            <td class="num-col mono" style="font-weight:700;">${formatInr(c.claimAmount)}</td>
            <td class="num-col mono">${formatInr(c.declaredValue)}</td>
            <td>${escapeHtml(c.reason)}</td>
            <td><span class="badge badge-${escapeHtml(c.status)}">${escapeHtml(c.status)}</span></td>
            <td>
              ${
                c.status === 'OPEN'
                  ? `
                  <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                    <input type="text" class="input" style="width:140px;padding:4px 8px;font-size:12px;" placeholder="Decision notes" id="claim-notes-${c.id}" data-testid="claim-notes-${c.id}" />
                    <button type="button" class="btn btn-primary btn-sm claim-decision-btn" data-id="${c.id}" data-decision="APPROVED" data-testid="claim-approve-btn-${c.id}">Approve</button>
                    <button type="button" class="btn btn-danger btn-sm claim-decision-btn" data-id="${c.id}" data-decision="REJECTED" data-testid="claim-reject-btn-${c.id}">Reject</button>
                  </div>
                `
                  : `<span style="font-size:12px;color:var(--text-muted);">${escapeHtml(c.resolutionNotes || c.reviewedByName || '-')}</span>`
              }
            </td>
          </tr>
        `
        )
        .join('');

      tbody.querySelectorAll('.claim-decision-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-id');
          const decision = btn.getAttribute('data-decision');
          const notesEl = document.getElementById(`claim-notes-${id}`);
          const resolutionNotes = notesEl ? notesEl.value.trim() : '';
          try {
            const res = await apiJson(`/api/claims/${id}/decision`, {
              method: 'PATCH',
              body: JSON.stringify({ decision, resolutionNotes }),
            });
            showToast(`Claim ${res.claim.claimCode} ${decision}`);
            await Promise.all([refreshAdminSummary(), loadAdminClaims()]);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    }

    async function loadPincodes() {
      const data = await apiJson('/api/pincodes');
      const tbody = document.getElementById('admin-pincodes-tbody');
      tbody.innerHTML = data.pincodes
        .map(
          (p) => `
          <tr data-testid="pincode-row-${escapeHtml(p.pincode)}">
            <td class="mono" style="font-weight:700;">${escapeHtml(p.pincode)}</td>
            <td><strong>${escapeHtml(p.city)}</strong></td>
            <td>${escapeHtml(p.state)}</td>
            <td><span class="badge badge-zone">${escapeHtml(p.zone)}</span></td>
            <td class="num-col mono">${p.slaDays}</td>
            <td>
              <span class="badge ${p.serviceable ? 'badge-DELIVERED' : 'badge-CANCELLED'}">
                ${p.serviceable ? 'ACTIVE' : 'DISABLED'}
              </span>
            </td>
            <td>
              <span class="badge ${p.codAllowed ? 'badge-DELIVERED' : 'badge-BOOKED'}">
                ${p.codAllowed ? 'YES' : 'NO'}
              </span>
            </td>
            <td style="white-space:nowrap;">
              <button
                type="button"
                class="btn btn-secondary btn-sm toggle-serviceable-btn"
                data-pincode="${escapeHtml(p.pincode)}"
                data-next="${!p.serviceable}"
                data-testid="toggle-serviceable-${escapeHtml(p.pincode)}"
              >${p.serviceable ? 'Disable' : 'Enable'}</button>
              <button
                type="button"
                class="btn btn-secondary btn-sm toggle-cod-btn"
                data-pincode="${escapeHtml(p.pincode)}"
                data-next="${!p.codAllowed}"
                data-testid="toggle-cod-${escapeHtml(p.pincode)}"
              >${p.codAllowed ? 'Disable COD' : 'Enable COD'}</button>
            </td>
          </tr>
        `
        )
        .join('');

      tbody.querySelectorAll('.toggle-serviceable-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const pin = btn.getAttribute('data-pincode');
          const next = btn.getAttribute('data-next') === 'true';
          try {
            await apiJson(`/api/pincodes/${encodeURIComponent(pin)}`, {
              method: 'PATCH',
              body: JSON.stringify({ serviceable: next }),
            });
            showToast(`Updated serviceability for ${pin}`);
            await Promise.all([refreshAdminSummary(), loadPincodes()]);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      tbody.querySelectorAll('.toggle-cod-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const pin = btn.getAttribute('data-pincode');
          const next = btn.getAttribute('data-next') === 'true';
          try {
            await apiJson(`/api/pincodes/${encodeURIComponent(pin)}`, {
              method: 'PATCH',
              body: JSON.stringify({ codAllowed: next }),
            });
            showToast(`Updated COD flag for ${pin}`);
            await loadPincodes();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    }

    async function loadAdminUsers() {
      const data = await apiJson('/api/admin/users');
      const tbody = document.getElementById('admin-users-tbody');
      tbody.innerHTML = data.users
        .map(
          (u) => `
          <tr data-testid="admin-user-row-${escapeHtml(u.email)}">
            <td class="mono">#${u.id}</td>
            <td><strong>${escapeHtml(u.name)}</strong></td>
            <td class="mono">${escapeHtml(u.email)}</td>
            <td><span class="badge ${u.role === 'ADMIN' ? 'badge-zone' : u.role === 'RIDER' ? 'badge-OUT_FOR_DELIVERY' : 'badge-BOOKED'}">${escapeHtml(u.role)}</span></td>
            <td>${escapeHtml(u.companyName)}</td>
            <td>${escapeHtml(u.hubName)} (${escapeHtml(u.city)})</td>
            <td class="num-col mono">${u.role === 'MERCHANT' ? formatInr(u.walletBalance) : '-'}</td>
            <td class="mono">${escapeHtml(u.createdAt)}</td>
          </tr>
        `
        )
        .join('');
    }

    document.getElementById('admin-add-user-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('admin-user-error');
      errEl.classList.add('hidden');
      try {
        const res = await apiJson('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify({
            name: document.getElementById('admin-user-name').value.trim(),
            email: document.getElementById('admin-user-email').value.trim(),
            password: document.getElementById('admin-user-password').value,
            role: document.getElementById('admin-user-role').value,
            companyName: document.getElementById('admin-user-company').value.trim(),
            city: document.getElementById('admin-user-city').value.trim(),
            hubName: document.getElementById('admin-user-hub').value.trim(),
          }),
        });
        document.getElementById('admin-add-user-form').reset();
        document.getElementById('admin-user-city').value = 'Nashik';
        showToast(`Created ${res.user.role} account for ${res.user.email}`);
        await loadAdminUsers();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    const statusSelect = document.getElementById('admin-status-filter');
    const filterPills = document.querySelectorAll('#admin-filter-pills .filter-pill');
    filterPills.forEach((pill) => {
      pill.addEventListener('click', () => {
        filterPills.forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        statusSelect.value = pill.getAttribute('data-status') || '';
        loadAdminShipments();
      });
    });

    statusSelect.addEventListener('change', () => {
      filterPills.forEach((p) => {
        p.classList.toggle('active', (p.getAttribute('data-status') || '') === statusSelect.value);
      });
      loadAdminShipments();
    });

    document.getElementById('admin-search-input').addEventListener('input', loadAdminShipments);

    await Promise.all([
      refreshAdminSummary(),
      loadAdminShipments(),
      loadAdminCod(),
      loadAdminClaims(),
      loadPincodes(),
      loadAdminUsers(),
    ]);
  }

  async function initMerchant() {
    document.getElementById('merchant-view').classList.remove('hidden');

    setupNav(
      [
        { id: 'shipments', label: 'Shipments & Booking', testId: 'tab-merchant-shipments' },
        { id: 'rates', label: 'Rate Calculator', testId: 'tab-merchant-rates' },
        { id: 'bulk', label: 'Bulk CSV', testId: 'tab-merchant-bulk' },
        { id: 'cod', label: 'COD Remittances', testId: 'tab-merchant-cod' },
        { id: 'claims', label: 'Claims Desk', testId: 'tab-merchant-claims' },
        { id: 'wallet', label: 'Wallet & Ledger', testId: 'tab-merchant-wallet' },
      ],
      (tabId) => {
        document.getElementById('panel-merchant-shipments').classList.toggle('hidden', tabId !== 'shipments');
        document.getElementById('panel-merchant-rates').classList.toggle('hidden', tabId !== 'rates');
        document.getElementById('panel-merchant-bulk').classList.toggle('hidden', tabId !== 'bulk');
        document.getElementById('panel-merchant-cod').classList.toggle('hidden', tabId !== 'cod');
        document.getElementById('panel-merchant-claims').classList.toggle('hidden', tabId !== 'claims');
        document.getElementById('panel-merchant-wallet').classList.toggle('hidden', tabId !== 'wallet');
      }
    );

    const pincodeData = await apiJson('/api/pincodes');
    allPincodes = pincodeData.pincodes;

    const pincodeOptionsHtml = allPincodes
      .map(
        (p) =>
          `<option value="${escapeHtml(p.pincode)}">${escapeHtml(p.pincode)} — ${escapeHtml(p.city)} (${escapeHtml(p.zone)}${
            p.serviceable ? '' : ', UNSERVICEABLE'
          }${p.serviceable && !p.codAllowed ? ', PREPAID ONLY' : ''})</option>`
      )
      .join('');

    const bookOrigin = document.getElementById('book-origin');
    const bookDest = document.getElementById('book-dest');
    const calcOrigin = document.getElementById('calc-origin');
    const calcDest = document.getElementById('calc-dest');

    bookOrigin.innerHTML = pincodeOptionsHtml;
    bookDest.innerHTML = pincodeOptionsHtml;
    calcOrigin.innerHTML = pincodeOptionsHtml;
    calcDest.innerHTML = pincodeOptionsHtml;

    const defaultOrigin = currentUser.city === 'Mumbai' ? '400001' : '411001';
    bookOrigin.value = defaultOrigin;
    bookDest.value = '560001';
    calcOrigin.value = defaultOrigin;
    calcDest.value = '560001';

    const bookModeEl = document.getElementById('book-payment-mode');
    const bookCodEl = document.getElementById('book-cod-amount');
    bookModeEl.addEventListener('change', () => {
      const isCod = bookModeEl.value === 'COD';
      bookCodEl.disabled = !isCod;
      if (!isCod) bookCodEl.value = '0';
      else if (Number(bookCodEl.value) <= 0) bookCodEl.value = '1500';
      updateLiveReceipt(false);
    });

    async function updateLiveReceipt(showBookingErrorOnFail) {
      const errEl = document.getElementById('booking-error');
      const receiptSubtitle = document.getElementById('receipt-route-subtitle');
      const receiptZone = document.getElementById('receipt-zone-badge');
      const receiptBody = document.getElementById('receipt-body');
      if (showBookingErrorOnFail) errEl.classList.add('hidden');

      try {
        const rate = await apiJson('/api/rates/calculate', {
          method: 'POST',
          body: JSON.stringify({
            originPincode: bookOrigin.value,
            destPincode: bookDest.value,
            actualWeightKg: Number(document.getElementById('book-weight').value),
            lengthCm: Number(document.getElementById('book-length').value),
            widthCm: Number(document.getElementById('book-width').value),
            heightCm: Number(document.getElementById('book-height').value),
            paymentMode: bookModeEl.value,
            codAmount: Number(bookCodEl.value),
          }),
        });

        receiptSubtitle.textContent = `${rate.originCity} (${rate.originPincode}) → ${rate.destCity} (${rate.destPincode}) · ${rate.slaDays}d SLA`;
        receiptZone.textContent = rate.zone;

        const maxWt = Math.max(0.5, rate.actualWeightKg, rate.volumetricWeightKg);
        const actPct = Math.round((rate.actualWeightKg / maxWt) * 100);
        const volPct = Math.round((rate.volumetricWeightKg / maxWt) * 100);

        receiptBody.innerHTML = `
          <div class="weight-compare-bar">
            <div style="display:flex;justify-content:space-between;font-size:11.5px;">
              <span>Actual: <strong class="mono">${rate.actualWeightKg.toFixed(2)} kg</strong></span>
              <span>Volumetric: <strong class="mono">${rate.volumetricWeightKg.toFixed(2)} kg</strong></span>
            </div>
            <div class="hbar-track" style="height:6px;"><div style="height:100%;width:${actPct}%;background:var(--info-blue);border-radius:999px;"></div></div>
            <div class="hbar-track" style="height:6px;"><div style="height:100%;width:${volPct}%;background:var(--accent-orange);border-radius:999px;"></div></div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:2px;">
              <span style="font-size:11.5px;color:var(--text-muted);">Billed Slab</span>
              <span class="badge badge-BOOKED mono">${rate.chargeableWeightKg.toFixed(2)} kg (${rate.slabs} &times; 0.5kg)</span>
            </div>
          </div>

          <div class="receipt-line"><span>Base Freight (${rate.slabs} &times; ₹${rate.ratePerSlab})</span><span class="mono">${formatInr(rate.baseFreight)}</span></div>
          <div class="receipt-line"><span>Fuel Surcharge (8%)</span><span class="mono">${formatInr(rate.fuelSurcharge)}</span></div>
          <div class="receipt-line"><span>COD Handling Fee</span><span class="mono">${formatInr(rate.codFee)}</span></div>
          <div class="receipt-line"><span>GST (18%)</span><span class="mono">${formatInr(rate.gstAmount)}</span></div>

          <div class="receipt-total">
            <span style="font-weight:700;color:var(--text-primary);">Total Payable</span>
            <strong class="mono" style="font-size:20px;color:var(--accent-orange);">${formatInr(rate.totalCharge)}</strong>
          </div>
        `;
      } catch (err) {
        receiptZone.textContent = 'CHECK';
        receiptSubtitle.textContent = 'Validation required';
        receiptBody.innerHTML = `<div class="alert alert-error" style="margin:0;">${escapeHtml(err.message)}</div>`;
        if (showBookingErrorOnFail) {
          errEl.textContent = err.message;
          errEl.classList.remove('hidden');
        }
      }
    }

    ['book-origin', 'book-dest', 'book-weight', 'book-length', 'book-width', 'book-height', 'book-cod-amount'].forEach(
      (id) => {
        document.getElementById(id).addEventListener('change', () => updateLiveReceipt(false));
      }
    );

    async function refreshMerchantSummary() {
      const s = await apiJson('/api/dashboard/summary');
      renderKpis([
        {
          label: 'Wallet Balance',
          value: formatInr(s.walletBalance),
          numericValue: s.walletBalance,
          formatter: formatInr,
          sub: s.companyName,
          mono: true,
          accent: '#15803D',
          iconBg: 'var(--success-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/></svg>',
          testId: 'kpi-wallet-balance',
        },
        {
          label: 'Active Shipments',
          value: String(s.activeShipments),
          numericValue: s.activeShipments,
          formatter: (v) => String(Math.round(v)),
          sub: `${s.totalShipments} total · ${s.slaBreachedCount} SLA breached`,
          accent: '#2563EB',
          iconBg: 'var(--info-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/></svg>',
          testId: 'kpi-active-shipments',
        },
        {
          label: 'Delivered & COD Due',
          value: String(s.deliveredCount),
          numericValue: s.deliveredCount,
          formatter: (v) => String(Math.round(v)),
          sub: `COD Pending: ${formatInr(s.pendingCodAmount)} · ${s.openClaimsCount} open claims`,
          accent: '#F59E0B',
          iconBg: 'var(--warn-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>',
          testId: 'kpi-delivered-count',
        },
        {
          label: 'Total Freight Spent',
          value: formatInr(s.totalSpent),
          numericValue: s.totalSpent,
          formatter: formatInr,
          sub: 'Excluding cancelled',
          mono: true,
          accent: '#EA580C',
          iconBg: 'var(--accent-orange-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3h12M6 8h12M6 13l8.5 8M6 13h3a4 4 0 0 0 0-8"/></svg>',
          testId: 'kpi-total-spent',
        },
      ]);
    }

    let merchantShipmentsCache = [];

    async function loadMerchantShipments() {
      const data = await apiJson('/api/shipments');
      merchantShipmentsCache = data.shipments;
      renderAnalyticsCharts(data.shipments);

      // Sync Claim AWB dropdown
      const claimSelect = document.getElementById('claim-awb-select');
      const declaredEl = document.getElementById('claim-declared-value');
      if (data.shipments.length > 0) {
        const prev = claimSelect.value;
        claimSelect.innerHTML = data.shipments
          .map(
            (s) =>
              `<option value="${escapeHtml(s.awbNumber)}" data-declared="${s.declaredValue}">${escapeHtml(s.awbNumber)} — ${escapeHtml(s.receiverName)} (${escapeHtml(s.status)})</option>`
          )
          .join('');
        if (prev && data.shipments.some((s) => s.awbNumber === prev)) {
          claimSelect.value = prev;
        }
        const selectedOpt = claimSelect.selectedOptions[0];
        declaredEl.textContent = formatInr(selectedOpt ? Number(selectedOpt.getAttribute('data-declared')) : 0);
      } else {
        claimSelect.innerHTML = '<option value="">No shipments</option>';
        declaredEl.textContent = '₹0.00';
      }

      const tbody = document.getElementById('merchant-shipments-tbody');
      if (data.shipments.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:24px;">No shipments booked yet</td></tr>';
        return;
      }

      tbody.innerHTML = data.shipments
        .map(
          (s) => `
          <tr data-testid="shipment-row-${escapeHtml(s.awbNumber)}">
            <td>${renderAwbCell(s.awbNumber)}</td>
            <td>${escapeHtml(s.originCity)} <span class="mono" style="color:var(--text-muted);">(${escapeHtml(s.originPincode)})</span> &rarr; ${escapeHtml(s.destCity)} <span class="mono" style="color:var(--text-muted);">(${escapeHtml(s.destPincode)})</span></td>
            <td><span class="badge badge-zone">${escapeHtml(s.zone)}</span></td>
            <td>${escapeHtml(s.receiverName)}</td>
            <td>${escapeHtml(s.paymentMode)}${s.paymentMode === 'COD' ? ` <span class="mono">(${formatInr(s.codAmount)})</span>` : ''}</td>
            <td class="num-col mono">${s.chargeableWeightKg.toFixed(2)} kg</td>
            <td class="num-col mono" style="font-weight:700;">${formatInr(s.totalCharge)}</td>
            <td>${renderStatusCell(s, true)}</td>
            <td style="white-space:nowrap;">
              <a class="btn btn-secondary btn-sm" href="/api/shipments/${encodeURIComponent(s.awbNumber)}/label" target="_blank" data-testid="label-btn-${escapeHtml(s.awbNumber)}">Label</a>
              ${
                s.status === 'BOOKED'
                  ? `<button type="button" class="btn btn-danger btn-sm merchant-cancel-btn" data-awb="${escapeHtml(s.awbNumber)}" data-testid="cancel-btn-${escapeHtml(s.awbNumber)}">Cancel</button>`
                  : ''
              }
            </td>
          </tr>
        `
        )
        .join('');

      bindCopyButtons(tbody);
      tbody.querySelectorAll('.merchant-cancel-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const awb = btn.getAttribute('data-awb');
          openCancelModal(awb, async () => {
            try {
              const res = await apiJson(`/api/shipments/${encodeURIComponent(awb)}/cancel`, { method: 'POST' });
              showToast(`Cancelled ${awb}. Refunded ${formatInr(res.refundedAmount)} to wallet.`);
              await Promise.all([refreshMerchantSummary(), loadMerchantShipments(), loadWalletLedger()]);
            } catch (err) {
              showToast(err.message, 'error');
            }
          });
        });
      });
    }

    document.getElementById('claim-awb-select').addEventListener('change', (e) => {
      const opt = e.target.selectedOptions[0];
      document.getElementById('claim-declared-value').textContent = formatInr(
        opt ? Number(opt.getAttribute('data-declared')) : 0
      );
    });

    async function loadMerchantCod() {
      const [pendingData, batchesData] = await Promise.all([
        apiJson('/api/cod/pending'),
        apiJson('/api/cod/batches'),
      ]);

      const pendingTbody = document.getElementById('merchant-cod-pending-tbody');
      if (pendingData.pendingShipments.length === 0) {
        pendingTbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:20px;">No pending COD payouts</td></tr>';
      } else {
        pendingTbody.innerHTML = pendingData.pendingShipments
          .map(
            (p) => `
            <tr>
              <td class="mono" style="font-weight:700;">${escapeHtml(p.awbNumber)}</td>
              <td>${escapeHtml(p.destCity)} (${escapeHtml(p.destPincode)})</td>
              <td>${escapeHtml(p.receiverName)}</td>
              <td class="num-col mono" style="font-weight:700;">${formatInr(p.codAmount)}</td>
              <td class="mono">${escapeHtml(p.deliveredAt)}</td>
            </tr>
          `
          )
          .join('');
      }

      const batchesTbody = document.getElementById('merchant-cod-batches-tbody');
      if (batchesData.batches.length === 0) {
        batchesTbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:20px;">No settled COD batches yet</td></tr>';
      } else {
        batchesTbody.innerHTML = batchesData.batches
          .map(
            (b) => `
            <tr data-testid="cod-batch-row-${escapeHtml(b.batchCode)}">
              <td class="mono" style="font-weight:700;">${escapeHtml(b.batchCode)}</td>
              <td class="num-col mono">${b.totalShipments}</td>
              <td class="num-col mono" style="color:var(--success-green);font-weight:700;">${formatInr(b.totalCodAmount)}</td>
              <td>${escapeHtml(b.approvedByName || '')}</td>
              <td class="mono">${escapeHtml(b.settledAt || b.createdAt)}</td>
              <td><span class="badge badge-DELIVERED">${escapeHtml(b.status)}</span></td>
            </tr>
          `
          )
          .join('');
      }
    }

    async function loadMerchantClaims() {
      const data = await apiJson('/api/claims');
      const tbody = document.getElementById('merchant-claims-tbody');
      if (data.claims.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:20px;">No claims submitted yet</td></tr>';
        return;
      }

      tbody.innerHTML = data.claims
        .map(
          (c) => `
          <tr data-testid="claim-row-${escapeHtml(c.claimCode)}">
            <td class="mono" style="font-weight:700;">${escapeHtml(c.claimCode)}</td>
            <td class="mono">${escapeHtml(c.awbNumber)}</td>
            <td><span class="badge badge-zone">${escapeHtml(c.claimType)}</span></td>
            <td class="num-col mono" style="font-weight:700;">${formatInr(c.claimAmount)}</td>
            <td class="num-col mono">${formatInr(c.declaredValue)}</td>
            <td>${escapeHtml(c.reason)}</td>
            <td><span class="badge badge-${escapeHtml(c.status)}">${escapeHtml(c.status)}</span></td>
            <td>${escapeHtml(c.resolutionNotes || '-')}</td>
          </tr>
        `
        )
        .join('');
    }

    async function loadWalletLedger() {
      const data = await apiJson('/api/wallet');
      const tbody = document.getElementById('wallet-ledger-tbody');
      if (data.transactions.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px;">No transactions yet</td></tr>';
        return;
      }

      tbody.innerHTML = data.transactions
        .map((t) => {
          const isCredit = t.amount >= 0;
          return `
            <tr data-testid="wallet-tx-row-${t.id}">
              <td class="mono" style="white-space:nowrap;">${escapeHtml(t.createdAt)}</td>
              <td><span class="badge ${isCredit ? 'badge-DELIVERED' : 'badge-BOOKED'}">${escapeHtml(t.txType)}</span></td>
              <td class="mono">${t.awbNumber ? escapeHtml(t.awbNumber) : '-'}</td>
              <td class="num-col mono" style="color:${isCredit ? 'var(--success-green)' : 'var(--danger-red)'};font-weight:700;">
                ${isCredit ? '+' : ''}${formatInr(t.amount)}
              </td>
              <td class="num-col mono">${formatInr(t.balanceAfter)}</td>
              <td>${escapeHtml(t.notes)}</td>
            </tr>
          `;
        })
        .join('');
    }

    document.getElementById('preview-rate-btn').addEventListener('click', () => updateLiveReceipt(true));

    document.getElementById('book-shipment-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('booking-error');
      const okEl = document.getElementById('booking-success');
      errEl.classList.add('hidden');
      okEl.classList.add('hidden');

      try {
        const res = await apiJson('/api/shipments', {
          method: 'POST',
          body: JSON.stringify({
            originPincode: bookOrigin.value,
            destPincode: bookDest.value,
            receiverName: document.getElementById('book-receiver-name').value.trim(),
            receiverPhone: document.getElementById('book-receiver-phone').value.trim(),
            receiverAddress: document.getElementById('book-receiver-address').value.trim(),
            paymentMode: bookModeEl.value,
            codAmount: Number(bookCodEl.value),
            declaredValue: Number(document.getElementById('book-declared').value),
            actualWeightKg: Number(document.getElementById('book-weight').value),
            lengthCm: Number(document.getElementById('book-length').value),
            widthCm: Number(document.getElementById('book-width').value),
            heightCm: Number(document.getElementById('book-height').value),
          }),
        });

        okEl.innerHTML = `Shipment booked! AWB: <strong class="mono">${escapeHtml(
          res.shipment.awbNumber
        )}</strong> &middot; Charged ${formatInr(res.shipment.totalCharge)} &middot; <a href="/api/shipments/${encodeURIComponent(
          res.shipment.awbNumber
        )}/label" target="_blank">Print Label &rarr;</a>`;
        okEl.classList.remove('hidden');
        showToast(`Booked ${res.shipment.awbNumber} (${formatInr(res.shipment.totalCharge)})`);

        await Promise.all([refreshMerchantSummary(), loadMerchantShipments(), loadWalletLedger()]);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
        showToast(err.message, 'error');
      }
    });

    document.getElementById('rate-calc-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('calc-error');
      const resBox = document.getElementById('calc-result-box');
      errEl.classList.add('hidden');
      resBox.classList.add('hidden');

      try {
        const rate = await apiJson('/api/rates/calculate', {
          method: 'POST',
          body: JSON.stringify({
            originPincode: calcOrigin.value,
            destPincode: calcDest.value,
            paymentMode: document.getElementById('calc-mode').value,
            codAmount: Number(document.getElementById('calc-cod').value),
            actualWeightKg: Number(document.getElementById('calc-weight').value),
            lengthCm: Number(document.getElementById('calc-length').value),
            widthCm: Number(document.getElementById('calc-width').value),
            heightCm: Number(document.getElementById('calc-height').value),
          }),
        });

        resBox.innerHTML = `
          <div class="table-wrap">
            <table class="data-table">
              <tbody>
                <tr><td>Route &amp; Zone</td><td class="num-col"><strong>${escapeHtml(rate.originCity)} &rarr; ${escapeHtml(rate.destCity)} (${escapeHtml(rate.zone)}, SLA ${rate.slaDays}d)</strong></td></tr>
                <tr><td>Actual Weight</td><td class="num-col mono">${rate.actualWeightKg.toFixed(2)} kg</td></tr>
                <tr><td>Volumetric Weight</td><td class="num-col mono">${rate.volumetricWeightKg.toFixed(2)} kg</td></tr>
                <tr><td>Chargeable Weight (${rate.slabs} &times; 0.5 kg @ ${formatInr(rate.ratePerSlab)})</td><td class="num-col mono"><strong>${rate.chargeableWeightKg.toFixed(2)} kg</strong></td></tr>
                <tr><td>Base Freight</td><td class="num-col mono">${formatInr(rate.baseFreight)}</td></tr>
                <tr><td>Fuel Surcharge (8%)</td><td class="num-col mono">${formatInr(rate.fuelSurcharge)}</td></tr>
                <tr><td>COD Fee</td><td class="num-col mono">${formatInr(rate.codFee)}</td></tr>
                <tr><td>GST (18%)</td><td class="num-col mono">${formatInr(rate.gstAmount)}</td></tr>
                <tr><td><strong>Total Payable Freight</strong></td><td class="num-col mono" style="color:var(--accent-orange);font-size:15px;"><strong>${formatInr(rate.totalCharge)}</strong></td></tr>
              </tbody>
            </table>
          </div>
        `;
        resBox.classList.remove('hidden');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    // Bulk CSV handler
    document.getElementById('bulk-csv-upload-btn').addEventListener('click', async () => {
      const fileInput = document.getElementById('bulk-csv-input');
      const errEl = document.getElementById('bulk-error');
      const resultBox = document.getElementById('bulk-result-box');
      errEl.classList.add('hidden');
      resultBox.classList.add('hidden');

      const file = fileInput.files?.[0];
      if (!file) {
        errEl.textContent = 'Please select a CSV file to upload';
        errEl.classList.remove('hidden');
        return;
      }

      try {
        const csvContent = await file.text();
        const res = await apiJson('/api/shipments/bulk-csv', {
          method: 'POST',
          body: JSON.stringify({ csvContent }),
        });

        document.getElementById('bulk-total-count').textContent = String(res.totalRows);
        document.getElementById('bulk-booked-count').textContent = String(res.bookedCount);
        document.getElementById('bulk-failed-count').textContent = String(res.failedCount);

        document.getElementById('bulk-booked-awbs').innerHTML =
          res.bookedAwbs.length > 0
            ? `<div class="alert alert-success">Booked AWBs: ${res.bookedAwbs
                .map((a) => `<strong class="mono">${escapeHtml(a)}</strong>`)
                .join(', ')}</div>`
            : '';

        lastErrorCsv = res.errorCsv || '';
        const errorsWrap = document.getElementById('bulk-errors-wrap');
        if (res.errors.length > 0) {
          errorsWrap.classList.remove('hidden');
          document.getElementById('bulk-errors-tbody').innerHTML = res.errors
            .map(
              (e) => `
              <tr>
                <td class="mono">${e.rowNumber}</td>
                <td class="mono">${escapeHtml(e.destPincode || '-')}</td>
                <td>${escapeHtml(e.receiverName || '-')}</td>
                <td style="color:var(--danger-red);">${escapeHtml(e.errorReason)}</td>
              </tr>
            `
            )
            .join('');
        } else {
          errorsWrap.classList.add('hidden');
        }

        resultBox.classList.remove('hidden');
        showToast(`Bulk CSV processed: ${res.bookedCount} booked, ${res.failedCount} failed`);
        await Promise.all([refreshMerchantSummary(), loadMerchantShipments(), loadWalletLedger()]);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    document.getElementById('bulk-download-errors-btn').addEventListener('click', () => {
      if (!lastErrorCsv) return;
      const blob = new Blob([lastErrorCsv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'parceltrack-bulk-errors.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });

    // Claims submit
    document.getElementById('claim-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('claim-error');
      errEl.classList.add('hidden');
      try {
        const res = await apiJson('/api/claims', {
          method: 'POST',
          body: JSON.stringify({
            awbNumber: document.getElementById('claim-awb-select').value,
            claimType: document.getElementById('claim-type-select').value,
            claimAmount: Number(document.getElementById('claim-amount-input').value),
            reason: document.getElementById('claim-reason-input').value.trim(),
          }),
        });
        showToast(`Submitted claim ${res.claim.claimCode}`);
        document.getElementById('claim-reason-input').value = '';
        await Promise.all([refreshMerchantSummary(), loadMerchantClaims()]);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    document.getElementById('wallet-recharge-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const alertEl = document.getElementById('wallet-alert');
      alertEl.classList.add('hidden');
      try {
        const amount = Number(document.getElementById('recharge-amount').value);
        const notes = document.getElementById('recharge-notes').value.trim();
        const res = await apiJson('/api/wallet/recharge', {
          method: 'POST',
          body: JSON.stringify({ amount, notes }),
        });
        alertEl.textContent = `Added ${formatInr(amount)}. New balance: ${formatInr(res.walletBalance)}`;
        alertEl.className = 'alert alert-success';
        alertEl.classList.remove('hidden');
        showToast(`Wallet topped up by ${formatInr(amount)}`);
        await Promise.all([refreshMerchantSummary(), loadWalletLedger()]);
      } catch (err) {
        alertEl.textContent = err.message;
        alertEl.className = 'alert alert-error';
        alertEl.classList.remove('hidden');
      }
    });

    await Promise.all([
      refreshMerchantSummary(),
      loadMerchantShipments(),
      loadMerchantCod(),
      loadMerchantClaims(),
      loadWalletLedger(),
      updateLiveReceipt(false),
    ]);
  }

  async function initRider() {
    document.getElementById('rider-view').classList.remove('hidden');
    setupNav([{ id: 'hub', label: 'Delivery & Scan Console', testId: 'tab-rider-overview' }], () => {});

    async function refreshRiderData() {
      const [s, listData] = await Promise.all([
        apiJson('/api/dashboard/summary'),
        apiJson('/api/rider/shipments'),
      ]);

      document.getElementById('rider-hub-title').textContent = `Field Delivery & Hub Scan Console — ${s.hubName}`;
      renderKpis([
        {
          label: 'Assigned Hub',
          value: s.hubName,
          sub: s.city,
          accent: '#EA580C',
          iconBg: 'var(--accent-orange-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>',
          testId: 'kpi-rider-hub',
        },
        {
          label: 'Active Consignments',
          value: String(s.assignedActive),
          numericValue: s.assignedActive,
          formatter: (v) => String(Math.round(v)),
          sub: `${s.rtoCount || 0} RTO orders`,
          accent: '#F59E0B',
          iconBg: 'var(--warn-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
          testId: 'kpi-rider-active',
        },
        {
          label: 'Delivered Count',
          value: String(s.deliveredCount),
          numericValue: s.deliveredCount,
          formatter: (v) => String(Math.round(v)),
          sub: 'OTP verified deliveries',
          accent: '#15803D',
          iconBg: 'var(--success-tint)',
          icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>',
          testId: 'kpi-rider-delivered',
        },
      ]);

      const shipments = listData.shipments;
      const cardsGrid = document.getElementById('rider-cards-grid');
      const activeCards = shipments.filter(
        (sh) => sh.status !== 'DELIVERED' && sh.status !== 'CANCELLED' && sh.status !== 'RTO_DELIVERED'
      );

      if (activeCards.length === 0) {
        cardsGrid.innerHTML = '<div style="color:var(--text-muted);font-size:13px;">No active deliveries or pending hub scans.</div>';
      } else {
        cardsGrid.innerHTML = activeCards
          .map((sh) => {
            const nextStatus = getNextScanStatus(sh.status);
            let actionButtons = '';
            if (nextStatus && nextStatus !== 'DELIVERED') {
              actionButtons = `<button type="button" class="btn btn-primary btn-sm rider-scan-btn" data-awb="${escapeHtml(sh.awbNumber)}" data-next="${escapeHtml(nextStatus)}" data-testid="rider-scan-btn-${escapeHtml(sh.awbNumber)}">Scan &rarr; ${escapeHtml(nextStatus)}</button>`;
            } else if (sh.status === 'OUT_FOR_DELIVERY') {
              actionButtons = `
                <button type="button" class="btn btn-primary btn-sm rider-otp-btn" data-awb="${escapeHtml(sh.awbNumber)}" data-testid="rider-deliver-otp-btn-${escapeHtml(sh.awbNumber)}">Deliver with OTP</button>
                <button type="button" class="btn btn-danger btn-sm rider-ndr-btn" data-awb="${escapeHtml(sh.awbNumber)}" data-attempts="${sh.ndrAttempts}" data-testid="rider-ndr-btn-${escapeHtml(sh.awbNumber)}">Mark NDR (${sh.ndrAttempts}/3)</button>
              `;
            } else if (sh.status === 'RTO_INITIATED') {
              actionButtons = `<button type="button" class="btn btn-secondary btn-sm rider-rto-btn" data-awb="${escapeHtml(sh.awbNumber)}" data-testid="rider-rto-complete-btn-${escapeHtml(sh.awbNumber)}">Complete RTO</button>`;
            }

            return `
              <div class="rider-card" data-testid="rider-card-${escapeHtml(sh.awbNumber)}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  ${renderAwbCell(sh.awbNumber)}
                  ${renderStatusCell(sh, false)}
                </div>
                <div style="font-size:13px;">
                  <strong>${escapeHtml(sh.receiverName)}</strong> · <span class="mono">${escapeHtml(sh.receiverPhone)}</span>
                  <div style="color:var(--text-muted);font-size:12px;margin-top:2px;">${escapeHtml(sh.receiverAddress)}</div>
                </div>
                <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--text-muted);border-top:1px solid var(--border-subtle);padding-top:8px;">
                  <span>${escapeHtml(sh.originCity)} &rarr; ${escapeHtml(sh.destCity)} (${escapeHtml(sh.destPincode)})</span>
                  <span class="mono" style="font-weight:700;color:var(--text-primary);">${
                    sh.paymentMode === 'COD' ? `COD ${formatInr(sh.codAmount)}` : 'PREPAID'
                  }</span>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  ${actionButtons}
                </div>
              </div>
            `;
          })
          .join('');
      }

      const tbody = document.getElementById('rider-shipments-tbody');
      if (shipments.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:24px;">No shipments assigned yet</td></tr>';
      } else {
        tbody.innerHTML = shipments
          .map((sh) => {
            const nextStatus = getNextScanStatus(sh.status);
            let rowAction = '';
            if (nextStatus && nextStatus !== 'DELIVERED') {
              rowAction = `<button type="button" class="btn btn-secondary btn-sm rider-scan-btn" data-awb="${escapeHtml(sh.awbNumber)}" data-next="${escapeHtml(nextStatus)}">Scan &rarr; ${escapeHtml(nextStatus)}</button>`;
            } else if (sh.status === 'OUT_FOR_DELIVERY') {
              rowAction = `<button type="button" class="btn btn-primary btn-sm rider-otp-btn" data-awb="${escapeHtml(sh.awbNumber)}">OTP Deliver</button>`;
            } else if (sh.status === 'RTO_INITIATED') {
              rowAction = `<button type="button" class="btn btn-secondary btn-sm rider-rto-btn" data-awb="${escapeHtml(sh.awbNumber)}">Complete RTO</button>`;
            }
            return `
              <tr>
                <td>${renderAwbCell(sh.awbNumber)}</td>
                <td><strong>${escapeHtml(sh.receiverName)}</strong> · ${escapeHtml(sh.destCity)} <span class="mono">(${escapeHtml(sh.destPincode)})</span></td>
                <td>${escapeHtml(sh.paymentMode)}</td>
                <td class="num-col mono">${sh.paymentMode === 'COD' ? formatInr(sh.codAmount) : '-'}</td>
                <td class="mono">${sh.ndrAttempts}/3</td>
                <td>${renderStatusCell(sh, false)}</td>
                <td style="white-space:nowrap;">${rowAction}</td>
              </tr>
            `;
          })
          .join('');
      }

      const root = document.getElementById('rider-view');
      bindCopyButtons(root);

      root.querySelectorAll('.rider-scan-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const awb = btn.getAttribute('data-awb');
          const nextStatus = btn.getAttribute('data-next');
          try {
            await apiJson(`/api/shipments/${encodeURIComponent(awb)}/scan`, {
              method: 'POST',
              body: JSON.stringify({ nextStatus }),
            });
            showToast(`Scanned ${awb} → ${nextStatus}`);
            await refreshRiderData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      root.querySelectorAll('.rider-otp-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const awb = btn.getAttribute('data-awb');
          openOtpModal(awb, async (otp) => {
            await apiJson(`/api/shipments/${encodeURIComponent(awb)}/scan`, {
              method: 'POST',
              body: JSON.stringify({ nextStatus: 'DELIVERED', otp }),
            });
            showToast(`Delivered ${awb} with OTP verification`);
            await refreshRiderData();
          });
        });
      });

      root.querySelectorAll('.rider-ndr-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const awb = btn.getAttribute('data-awb');
          const attempts = Number(btn.getAttribute('data-attempts') || 0);
          openNdrModal(awb, attempts, async (reason, remarks) => {
            const res = await apiJson(`/api/shipments/${encodeURIComponent(awb)}/ndr`, {
              method: 'POST',
              body: JSON.stringify({ reason, remarks }),
            });
            if (res.rtoTriggered) {
              showToast(`3rd NDR recorded for ${awb}. Auto-RTO initiated (₹${res.rtoCharge.toFixed(2)} debited).`);
            } else {
              showToast(`NDR Attempt ${res.shipment.ndrAttempts}/3 recorded for ${awb}`);
            }
            await refreshRiderData();
          });
        });
      });

      root.querySelectorAll('.rider-rto-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const awb = btn.getAttribute('data-awb');
          try {
            await apiJson(`/api/shipments/${encodeURIComponent(awb)}/rto-complete`, { method: 'POST' });
            showToast(`Completed RTO return for ${awb}`);
            await refreshRiderData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    }

    await refreshRiderData();
  }

  async function bootstrap() {
    try {
      const me = await apiJson('/api/auth/me');
      currentUser = me.user;

      document.getElementById('nav-user-name').textContent = currentUser.name;
      document.getElementById('nav-user-meta').textContent = `${currentUser.role} · ${currentUser.hubName || currentUser.city}`;
      document.getElementById('nav-user-avatar').textContent = getInitials(currentUser.name).toUpperCase();
      document.getElementById('live-hub-text').textContent = `${currentUser.hubName || currentUser.city} · LIVE`;

      document.getElementById('logout-btn').addEventListener('click', async () => {
        await fetch('/api/auth/logout', { method: 'POST' });
        window.location.href = '/login';
      });

      if (currentUser.role === 'ADMIN') {
        await initAdmin();
      } else if (currentUser.role === 'MERCHANT') {
        await initMerchant();
      } else {
        await initRider();
      }
    } catch {
      window.location.href = '/login';
    }
  }

  bootstrap();
})();
