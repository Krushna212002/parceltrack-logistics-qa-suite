(function () {
  const form = document.getElementById('track-form');
  const awbInput = document.getElementById('awb-input');
  const errorBox = document.getElementById('track-error');
  const resultSection = document.getElementById('track-result');
  const stepperEl = document.getElementById('stepper');
  const cancelledBanner = document.getElementById('cancelled-banner');
  const eventsTbody = document.getElementById('events-tbody');

  const MILESTONES = [
    { key: 'BOOKED', label: 'Booked' },
    { key: 'PICKED_UP', label: 'Picked Up' },
    { key: 'IN_TRANSIT', label: 'In Transit' },
    { key: 'OUT_FOR_DELIVERY', label: 'Out for Delivery' },
    { key: 'DELIVERED', label: 'Delivered' },
  ];

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderStepper(status) {
    if (status === 'CANCELLED') {
      cancelledBanner.classList.remove('hidden');
      stepperEl.classList.add('hidden');
      return;
    }

    cancelledBanner.classList.add('hidden');
    stepperEl.classList.remove('hidden');

    const currentIndex = MILESTONES.findIndex((m) => m.key === status);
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
      badge.className = `badge badge-${data.status}`;

      document.getElementById('res-origin').textContent = `${data.originCity} (${data.originPincode})`;
      document.getElementById('res-dest').textContent = `${data.destCity} (${data.destPincode})`;
      document.getElementById('res-zone-pay').textContent = `${data.zone} / ${data.paymentMode}`;
      document.getElementById('res-promised').textContent = data.promisedDate;

      renderStepper(data.status);

      const ordered = [...(data.events || [])].reverse();
      eventsTbody.innerHTML = ordered
        .map(
          (ev) => `
          <tr>
            <td class="mono" style="white-space:nowrap;">${escapeHtml(ev.createdAt)}</td>
            <td><span class="badge badge-${escapeHtml(ev.status)}">${escapeHtml(ev.status)}</span></td>
            <td>${escapeHtml(ev.location)}</td>
            <td>${escapeHtml(ev.remarks)}</td>
          </tr>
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
