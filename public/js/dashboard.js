(function () {
  let currentUser = null;
  let allPincodes = [];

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

  function showGlobalAlert(msg, type = 'success') {
    const el = document.getElementById('global-alert');
    el.textContent = msg;
    el.className = `alert ${type === 'error' ? 'alert-error' : 'alert-success'}`;
    el.classList.remove('hidden');
    setTimeout(() => el.classList.add('hidden'), 5000);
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

  function renderKpis(items) {
    const strip = document.getElementById('kpi-strip');
    strip.innerHTML = items
      .map(
        (item) => `
        <div class="kpi-card" data-testid="${item.testId}">
          <div class="kpi-label">${escapeHtml(item.label)}</div>
          <div class="kpi-value ${item.mono ? 'mono' : ''}">${escapeHtml(item.value)}</div>
          ${item.sub ? `<div class="kpi-sub">${escapeHtml(item.sub)}</div>` : ''}
        </div>
      `
      )
      .join('');
  }

  async function initAdmin() {
    document.getElementById('admin-view').classList.remove('hidden');

    setupNav(
      [
        { id: 'shipments', label: 'Overview & Shipments', testId: 'tab-admin-shipments' },
        { id: 'pincodes', label: 'Pincode Serviceability', testId: 'tab-admin-pincodes' },
      ],
      (tabId) => {
        document.getElementById('panel-admin-shipments').classList.toggle('hidden', tabId !== 'shipments');
        document.getElementById('panel-admin-pincodes').classList.toggle('hidden', tabId !== 'pincodes');
      }
    );

    async function refreshAdminSummary() {
      const s = await apiJson('/api/dashboard/summary');
      renderKpis([
        { label: 'Active Shipments', value: String(s.activeShipments), sub: `${s.totalShipments} total orders`, testId: 'kpi-active-shipments' },
        { label: 'Delivered Count', value: String(s.deliveredCount), sub: 'Completed deliveries', testId: 'kpi-delivered-count' },
        { label: 'Serviceable Pincodes', value: `${s.serviceablePincodes} / ${s.totalPincodes}`, sub: 'Active Indian zones', testId: 'kpi-serviceable-pincodes' },
        { label: 'Total Revenue', value: formatInr(s.totalRevenue), sub: s.hubName, mono: true, testId: 'kpi-total-revenue' },
      ]);
    }

    async function loadAdminShipments() {
      const search = document.getElementById('admin-search-input').value.trim();
      const status = document.getElementById('admin-status-filter').value;
      const qs = new URLSearchParams();
      if (search) qs.set('search', search);
      if (status) qs.set('status', status);

      const data = await apiJson(`/api/shipments?${qs.toString()}`);
      const tbody = document.getElementById('admin-shipments-tbody');
      if (data.shipments.length === 0) {
        tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:var(--text-muted);">No shipments found</td></tr>';
        return;
      }

      tbody.innerHTML = data.shipments
        .map(
          (s) => `
          <tr data-testid="shipment-row-${escapeHtml(s.awbNumber)}">
            <td><a href="/track?awb=${encodeURIComponent(s.awbNumber)}" class="mono" style="font-weight:700;">${escapeHtml(s.awbNumber)}</a></td>
            <td>${escapeHtml(s.merchantCompany || s.merchantName || '')}</td>
            <td>${escapeHtml(s.originCity)} (${escapeHtml(s.originPincode)}) &rarr; ${escapeHtml(s.destCity)} (${escapeHtml(s.destPincode)})</td>
            <td><span class="badge badge-zone">${escapeHtml(s.zone)}</span></td>
            <td>${escapeHtml(s.receiverName)}</td>
            <td>${escapeHtml(s.paymentMode)}${s.paymentMode === 'COD' ? ` (${formatInr(s.codAmount)})` : ''}</td>
            <td class="num-col mono">${s.chargeableWeightKg.toFixed(2)} kg</td>
            <td class="num-col mono">${formatInr(s.totalCharge)}</td>
            <td><span class="badge badge-${escapeHtml(s.status)}">${escapeHtml(s.status)}</span></td>
            <td style="white-space:nowrap;">
              <a class="btn btn-secondary btn-sm" href="/api/shipments/${encodeURIComponent(s.awbNumber)}/label" target="_blank">Label</a>
              ${
                s.status === 'BOOKED'
                  ? `<button type="button" class="btn btn-danger btn-sm admin-cancel-btn" data-awb="${escapeHtml(s.awbNumber)}" data-testid="cancel-btn-${escapeHtml(s.awbNumber)}">Cancel</button>`
                  : ''
              }
            </td>
          </tr>
        `
        )
        .join('');

      tbody.querySelectorAll('.admin-cancel-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const awb = btn.getAttribute('data-awb');
          try {
            await apiJson(`/api/shipments/${encodeURIComponent(awb)}/cancel`, { method: 'POST' });
            showGlobalAlert(`Cancelled ${awb} and refunded freight to merchant wallet.`);
            await Promise.all([refreshAdminSummary(), loadAdminShipments()]);
          } catch (err) {
            showGlobalAlert(err.message, 'error');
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
            <td>${escapeHtml(p.city)}</td>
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
            showGlobalAlert(`Updated serviceability for ${pin}`);
            await Promise.all([refreshAdminSummary(), loadPincodes()]);
          } catch (err) {
            showGlobalAlert(err.message, 'error');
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
            showGlobalAlert(`Updated COD flag for ${pin}`);
            await loadPincodes();
          } catch (err) {
            showGlobalAlert(err.message, 'error');
          }
        });
      });
    }

    document.getElementById('admin-search-input').addEventListener('input', loadAdminShipments);
    document.getElementById('admin-status-filter').addEventListener('change', loadAdminShipments);

    await Promise.all([refreshAdminSummary(), loadAdminShipments(), loadPincodes()]);
  }

  async function initMerchant() {
    document.getElementById('merchant-view').classList.remove('hidden');

    setupNav(
      [
        { id: 'shipments', label: 'Shipments & Booking', testId: 'tab-merchant-shipments' },
        { id: 'rates', label: 'Rate Calculator', testId: 'tab-merchant-rates' },
        { id: 'wallet', label: 'Wallet & Ledger', testId: 'tab-merchant-wallet' },
      ],
      (tabId) => {
        document.getElementById('panel-merchant-shipments').classList.toggle('hidden', tabId !== 'shipments');
        document.getElementById('panel-merchant-rates').classList.toggle('hidden', tabId !== 'rates');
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
    });

    async function refreshMerchantSummary() {
      const s = await apiJson('/api/dashboard/summary');
      renderKpis([
        { label: 'Wallet Balance', value: formatInr(s.walletBalance), sub: s.companyName, mono: true, testId: 'kpi-wallet-balance' },
        { label: 'Active Shipments', value: String(s.activeShipments), sub: `${s.totalShipments} total booked`, testId: 'kpi-active-shipments' },
        { label: 'Delivered Count', value: String(s.deliveredCount), sub: 'Completed orders', testId: 'kpi-delivered-count' },
        { label: 'Total Freight Spent', value: formatInr(s.totalSpent), sub: 'Excluding cancelled', mono: true, testId: 'kpi-total-spent' },
      ]);
    }

    async function loadMerchantShipments() {
      const data = await apiJson('/api/shipments');
      const tbody = document.getElementById('merchant-shipments-tbody');
      if (data.shipments.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--text-muted);">No shipments booked yet</td></tr>';
        return;
      }

      tbody.innerHTML = data.shipments
        .map(
          (s) => `
          <tr data-testid="shipment-row-${escapeHtml(s.awbNumber)}">
            <td><a href="/track?awb=${encodeURIComponent(s.awbNumber)}" class="mono" style="font-weight:700;">${escapeHtml(s.awbNumber)}</a></td>
            <td>${escapeHtml(s.originCity)} (${escapeHtml(s.originPincode)}) &rarr; ${escapeHtml(s.destCity)} (${escapeHtml(s.destPincode)})</td>
            <td><span class="badge badge-zone">${escapeHtml(s.zone)}</span></td>
            <td>${escapeHtml(s.receiverName)}</td>
            <td>${escapeHtml(s.paymentMode)}${s.paymentMode === 'COD' ? ` (${formatInr(s.codAmount)})` : ''}</td>
            <td class="num-col mono">${s.chargeableWeightKg.toFixed(2)} kg</td>
            <td class="num-col mono">${formatInr(s.totalCharge)}</td>
            <td><span class="badge badge-${escapeHtml(s.status)}">${escapeHtml(s.status)}</span></td>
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

      tbody.querySelectorAll('.merchant-cancel-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const awb = btn.getAttribute('data-awb');
          try {
            const res = await apiJson(`/api/shipments/${encodeURIComponent(awb)}/cancel`, { method: 'POST' });
            showGlobalAlert(`Cancelled ${awb}. Refunded ${formatInr(res.refundedAmount)} to wallet.`);
            await Promise.all([refreshMerchantSummary(), loadMerchantShipments(), loadWalletLedger()]);
          } catch (err) {
            showGlobalAlert(err.message, 'error');
          }
        });
      });
    }

    async function loadWalletLedger() {
      const data = await apiJson('/api/wallet');
      const tbody = document.getElementById('wallet-ledger-tbody');
      if (data.transactions.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);">No transactions yet</td></tr>';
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

    document.getElementById('preview-rate-btn').addEventListener('click', async () => {
      const errEl = document.getElementById('booking-error');
      const previewEl = document.getElementById('book-rate-preview');
      errEl.classList.add('hidden');
      previewEl.classList.add('hidden');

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

        previewEl.innerHTML = `
          <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:12px;align-items:center;">
            <div>
              <strong>Zone:</strong> ${escapeHtml(rate.zone)} (${escapeHtml(rate.originCity)} &rarr; ${escapeHtml(rate.destCity)}) &middot;
              <strong>Volumetric:</strong> ${rate.volumetricWeightKg.toFixed(2)} kg &middot;
              <strong>Chargeable:</strong> ${rate.chargeableWeightKg.toFixed(2)} kg (${rate.slabs} slabs)
            </div>
            <div class="mono" style="font-size:15px;font-weight:700;color:var(--accent-orange);">
              Total: ${formatInr(rate.totalCharge)}
              <span style="font-size:12px;color:var(--text-muted);font-weight:400;">
                (Base ${formatInr(rate.baseFreight)} + Fuel ${formatInr(rate.fuelSurcharge)} + COD ${formatInr(rate.codFee)} + GST ${formatInr(rate.gstAmount)})
              </span>
            </div>
          </div>
        `;
        previewEl.classList.remove('hidden');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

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

        await Promise.all([refreshMerchantSummary(), loadMerchantShipments(), loadWalletLedger()]);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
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
        await Promise.all([refreshMerchantSummary(), loadWalletLedger()]);
      } catch (err) {
        alertEl.textContent = err.message;
        alertEl.className = 'alert alert-error';
        alertEl.classList.remove('hidden');
      }
    });

    await Promise.all([refreshMerchantSummary(), loadMerchantShipments(), loadWalletLedger()]);
  }

  async function initRider() {
    document.getElementById('rider-view').classList.remove('hidden');
    setupNav([{ id: 'hub', label: 'Hub Overview', testId: 'tab-rider-overview' }], () => {});

    const s = await apiJson('/api/dashboard/summary');
    document.getElementById('rider-hub-title').textContent = `Field Rider Overview — ${s.hubName}`;
    renderKpis([
      { label: 'Assigned Hub', value: s.hubName, sub: s.city, testId: 'kpi-rider-hub' },
      { label: 'Active Assigned', value: String(s.assignedActive), sub: 'Awaiting Phase 2 scan', testId: 'kpi-rider-active' },
      { label: 'Delivered Count', value: String(s.deliveredCount), sub: 'Completed deliveries', testId: 'kpi-rider-delivered' },
    ]);

    const tbody = document.getElementById('rider-shipments-tbody');
    if (s.assignedShipments.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);">No shipments assigned yet</td></tr>';
      return;
    }

    tbody.innerHTML = s.assignedShipments
      .map(
        (sh) => `
        <tr>
          <td><a href="/track?awb=${encodeURIComponent(sh.awbNumber)}" class="mono" style="font-weight:700;">${escapeHtml(sh.awbNumber)}</a></td>
          <td>${escapeHtml(sh.destCity)} (${escapeHtml(sh.destPincode)})</td>
          <td>${escapeHtml(sh.paymentMode)}</td>
          <td class="num-col mono">${sh.paymentMode === 'COD' ? formatInr(sh.codAmount) : '-'}</td>
          <td class="mono">${escapeHtml(sh.promisedDate)}</td>
          <td><span class="badge badge-${escapeHtml(sh.status)}">${escapeHtml(sh.status)}</span></td>
        </tr>
      `
      )
      .join('');
  }

  async function bootstrap() {
    try {
      const me = await apiJson('/api/auth/me');
      currentUser = me.user;

      document.getElementById('nav-user-name').textContent = currentUser.name;
      document.getElementById('nav-user-meta').textContent = `${currentUser.role} · ${currentUser.hubName || currentUser.city}`;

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
