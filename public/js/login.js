(function () {
  const form = document.getElementById('login-form');
  const emailInput = document.getElementById('email');
  const passwordInput = document.getElementById('password');
  const errorBox = document.getElementById('login-error');
  const submitBtn = document.getElementById('login-submit-btn');
  const submitLabel = document.getElementById('login-submit-label');
  const togglePwdBtn = document.getElementById('toggle-password-btn');
  const eyeIcon = document.getElementById('eye-icon');
  const toastContainer = document.getElementById('toast-container');

  if (window.ptkTheme) {
    window.ptkTheme.bindToggleButton(document.getElementById('theme-toggle-login'));
  }

  function showToast(message) {
    if (!toastContainer) return;
    const toast = document.createElement('div');
    toast.className = 'toast toast-success';
    toast.innerHTML = `<span>${message}</span><div class="toast-bar"></div>`;
    toastContainer.innerHTML = '';
    toastContainer.appendChild(toast);
    setTimeout(() => {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 3200);
  }

  function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.remove('hidden');
  }

  function clearError() {
    errorBox.textContent = '';
    errorBox.classList.add('hidden');
  }

  function setLoading(loading) {
    submitBtn.disabled = loading;
    if (loading) {
      submitLabel.innerHTML = '<span class="btn-spinner" style="display:inline-block;vertical-align:middle;margin-right:8px;"></span>Signing in...';
    } else {
      submitLabel.textContent = 'Sign In to Operations';
    }
  }

  togglePwdBtn.addEventListener('click', () => {
    const isPassword = passwordInput.type === 'password';
    passwordInput.type = isPassword ? 'text' : 'password';
    togglePwdBtn.setAttribute('aria-label', isPassword ? 'Hide password' : 'Show password');
    eyeIcon.innerHTML = isPassword
      ? '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>'
      : '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>';
  });

  const roleButtons = document.querySelectorAll('.quick-fill-btn');
  roleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      roleButtons.forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      emailInput.value = btn.getAttribute('data-email') || '';
      passwordInput.value = btn.getAttribute('data-password') || '';
      clearError();
      const roleName = btn.getAttribute('data-role-name') || 'Account';
      showToast(`Filled credentials for ${roleName}`);
    });
  });

  // Redirect if already authenticated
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
    setLoading(true);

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
        setLoading(false);
        return;
      }

      window.location.href = '/dashboard';
    } catch {
      showError('Network error while connecting to ParcelTrack server');
      setLoading(false);
    }
  });
})();
