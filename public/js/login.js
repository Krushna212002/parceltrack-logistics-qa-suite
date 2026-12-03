(function () {
  const form = document.getElementById('login-form');
  const emailInput = document.getElementById('email');
  const passwordInput = document.getElementById('password');
  const errorBox = document.getElementById('login-error');

  function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.remove('hidden');
  }

  function clearError() {
    errorBox.textContent = '';
    errorBox.classList.add('hidden');
  }

  document.querySelectorAll('.quick-fill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      emailInput.value = btn.getAttribute('data-email') || '';
      passwordInput.value = btn.getAttribute('data-password') || '';
      clearError();
    });
  });

  // Check if already logged in
  fetch('/api/auth/me')
    .then((res) => {
      if (res.ok) {
        window.location.href = '/dashboard';
      }
    })
    .catch(() => {});

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError();

    const email = emailInput.value.trim();
    const password = passwordInput.value;

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();
      if (!res.ok) {
        showError(data.error || 'Login failed');
        return;
      }

      window.location.href = '/dashboard';
    } catch {
      showError('Network error while connecting to ParcelTrack server');
    }
  });
})();
