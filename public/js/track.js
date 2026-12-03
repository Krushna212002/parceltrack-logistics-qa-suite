(function () {
  const form = document.getElementById('track-form');
  const awbInput = document.getElementById('awb-input');
  const errorBox = document.getElementById('track-error');
  const resultSection = document.getElementById('track-result');
  const stepperWrap = document.getElementById('stepper-wrap');
  const stepperEl = document.getElementById('stepper');
  const stepperFill = document.getElementById('stepper-fill');
  const cancelledBanner = document.getElementById('cancelled-banner');
  const rtoBanner = document.getElementById('rto-banner');
  const slaBadge = document.getElementById('res-sla-badge');
  const eventsListEl = document.getElementById('events-tbody');

  if (window.ptkTheme) {
    window.ptkTheme.bindToggleButton(document.getElementById('theme-toggle-track'));
  }

  const MILESTONES = [
    { key: 'BOOKED', label: 'Booked' },
    { key: 'PICKED_UP', label: 'Picked Up' },
    { key: 'ORIGIN_HUB', label: 'Origin Hub' },
    { key: 'IN_TRANSIT', label: 'In Transit' },
    { key: 'DEST_HUB', label: 'Dest Hub' },
    { key: 'OUT_FOR_DELIVERY', label: 'Out for Delivery' },
    { key: 'DELIVERED', label: 'Delivered' },
  ];

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderStepper(status, ndrAttempts) {
    cancelledBanner.classList.add('hidden');
    rtoBanner.classList.add('hidden');

    if (status === 'CANCELLED') {
      cancelledBanner.classList.remove('hidden');
      stepperWrap.classList.add('hidden');
      return;
    }

    if (status === 'RTO_INITIATED' || status === 'RTO_DELIVERED') {
      rtoBanner.textContent =
        status === 'RTO_INITIATED'
          ? `Return to Origin (RTO) initiated after ${ndrAttempts || 3} failed delivery attempts. Returning parcel to origin hub.`
          : `Return to Origin (RTO) completed — parcel delivered back to shipper origin hub.`;
      rtoBanner.classList.remove('hidden');
      stepperWrap.classList.add('hidden');
      return;
    }

    stepperWrap.classList.remove('hidden');

    const currentIndex = MILESTONES.findIndex((m) => m.key === status);
    const fillPercent =
      status === 'DELIVERED'
        ? 100
        : currentIndex <= 0
          ? 0
          : Math.round((currentIndex / (MILESTONES.length - 1)) * 100);

    stepperFill.style.width = '0%';
    requestAnimationFrame(() => {
      stepperFill.style.width = `${fillPercent}%`;
    });

    stepperEl.innerHTML = MILESTONES.map((m, idx) => {
      let cls = 'step-item';
      let mark = String(idx + 1);
      if (currentIndex > idx || status === 'DELIVERED') {
        cls += ' done';
        mark = '&#10003;';
      } else if (currentIndex === idx) {
        cls += ' current';
      }
      return `
        <div class="${cls}" data-testid="step-${m.key}">
          <div class="step-dot">${mark}</div>
          <div class="step-label">${m.label}</div>
        </div>
      `;
    }).join('');
  }

  async function trackAwb(rawAwb) {
    const awb = rawAwb.trim().toUpperCase();
    if (!awb) return;
    awbInput.value = awb;

    document.querySelectorAll('.sample-awb-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-awb') === awb);
    });

    errorBox.classList.add('hidden');
    resultSection.classList.add('hidden');

    try {
      const res = await fetch(`/api/track/${encodeURIComponent(awb)}`);
      const data = await res.json();

      if (!res.ok) {
        errorBox.textContent = data.error || 'Shipment not found';
        errorBox.classList.remove('hidden');
        return;
      }

      document.getElementById('res-awb').textContent = data.awbNumber;
      const badge = document.getElementById('res-status-badge');
      badge.textContent = data.status;
      const pulseClass =
        data.status === 'IN_TRANSIT' ||
        data.status === 'OUT_FOR_DELIVERY' ||
        data.status === 'ORIGIN_HUB' ||
        data.status === 'DEST_HUB'
          ? ' badge-pulse'
          : '';
      badge.className = `badge badge-${data.status}${pulseClass}`;

      slaBadge.classList.toggle('hidden', !data.slaBreached);

      document.getElementById('res-origin').textContent = `${data.originCity} (${data.originPincode})`;
      document.getElementById('res-dest').textContent = `${data.destCity} (${data.destPincode})`;
      document.getElementById('res-zone-pay').textContent = `${data.zone} · ${data.paymentMode}`;
      document.getElementById('res-promised').textContent = data.promisedDate;

      renderStepper(data.status, data.ndrAttempts);

      const ordered = [...(data.events || [])].reverse();
      eventsListEl.innerHTML = ordered
        .map(
          (ev, idx) => `
          <div class="timeline-card" style="${idx === 0 ? 'border-left: 3px solid var(--accent-orange);' : ''}">
            <div style="display:flex;flex-direction:column;gap:4px;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="badge badge-${escapeHtml(ev.status)}">${escapeHtml(ev.status)}</span>
                <strong style="font-size:13.5px;color:var(--text-primary);">${escapeHtml(ev.location)}</strong>
              </div>
              <div style="font-size:13px;color:var(--text-secondary);">${escapeHtml(ev.remarks)}</div>
            </div>
            <div class="mono" style="font-size:12px;color:var(--text-muted);white-space:nowrap;">
              ${escapeHtml(ev.createdAt)}
            </div>
          </div>
        `
        )
        .join('');

      resultSection.classList.remove('hidden');
    } catch {
      errorBox.textContent = 'Unable to connect to tracking service';
      errorBox.classList.remove('hidden');
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    trackAwb(awbInput.value);
  });

  document.querySelectorAll('.sample-awb-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      trackAwb(btn.getAttribute('data-awb') || '');
    });
  });

  const params = new URLSearchParams(window.location.search);
  const initialAwb = params.get('awb');
  if (initialAwb) {
    trackAwb(initialAwb);
  }
})();
