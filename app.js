(function () {
  const API_URL = window.API_URL; // configuré dans config.js
  const TOKEN_KEY = 'scanner_app_token';

  const $ = (id) => document.getElementById(id);
  const screens = { login: $('login-screen'), scanner: $('scanner-screen'), manual: $('manual-screen') };

  function showScreen(name) {
    Object.values(screens).forEach((s) => s.classList.remove('active'));
    screens[name].classList.add('active');
  }

  async function api(path, options = {}) {
    const token = localStorage.getItem(TOKEN_KEY);
    const res = await fetch(API_URL + path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(options.headers || {})
      }
    });
    let json = null;
    try { json = await res.json(); } catch (e) {}
    if (!res.ok || (json && json.success === false)) {
      throw new Error((json && json.message) || 'Erreur réseau (' + res.status + ')');
    }
    return json;
  }

  // ---------- Login ----------
  $('login-btn').addEventListener('click', async () => {
    const username = $('login-username').value.trim();
    const password = $('login-password').value;
    const errorEl = $('login-error');
    errorEl.style.display = 'none';
    if (!username || !password) {
      errorEl.textContent = 'Renseignez vos identifiants administrateur.';
      errorEl.style.display = 'block';
      return;
    }
    $('login-btn').disabled = true;
    try {
      const res = await api('/api/mobile/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
      localStorage.setItem(TOKEN_KEY, res.token);
      showScreen('scanner');
      startCamera();
    } catch (e) {
      errorEl.textContent = e.message || 'Connexion impossible.';
      errorEl.style.display = 'block';
    } finally {
      $('login-btn').disabled = false;
    }
  });

  function logout() {
    localStorage.removeItem(TOKEN_KEY);
    stopCamera();
    showScreen('login');
  }
  $('logout-btn').addEventListener('click', logout);
  $('logout-btn-2').addEventListener('click', logout);

  // ---------- Camera / QR scanning ----------
  const video = $('video');
  const canvas = $('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let stream = null;
  let scanLoopId = null;
  let etat = 'qr'; // 'qr' | 'verif' | 'result'
  let qrCapture = null;
  let dernierScan = { code: null, ts: 0 };
  const COOLDOWN_MS = 8000;

  async function startCamera() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
      video.srcObject = stream;
      await video.play();
      tickScan();
    } catch (e) {
      $('result-title').textContent = 'Caméra indisponible';
      $('result-sub').textContent = e.message || 'Autorise l\'accès à la caméra dans les réglages du navigateur.';
      $('result-overlay').className = 'overlay active fail';
    }
  }

  function stopCamera() {
    if (scanLoopId) cancelAnimationFrame(scanLoopId);
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  }

  function tickScan() {
    scanLoopId = requestAnimationFrame(tickScan);
    if (etat !== 'qr') return;
    if (video.readyState !== video.HAVE_ENOUGH_DATA) return;

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = jsQR(imageData.data, imageData.width, imageData.height);

    if (code && code.data) {
      const now = Date.now();
      if (dernierScan.code === code.data && now - dernierScan.ts < COOLDOWN_MS) return;
      dernierScan = { code: code.data, ts: now };
      demarrerVerification(code.data);
    }
  }

  function demarrerVerification(code) {
    qrCapture = code;
    etat = 'verif';
    $('verify-overlay').classList.add('active');
  }

  $('confirm-face-btn').addEventListener('click', async () => {
    if (!qrCapture) return;
    $('confirm-face-btn').disabled = true;
    try {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const photoBase64 = canvas.toDataURL('image/jpeg', 0.7);

      const res = await api('/api/mobile/scan', { method: 'POST', body: JSON.stringify({ qrContent: qrCapture, photoBase64 }) });
      afficherResultat(true, res.type === 'ARRIVEE' ? 'Arrivée enregistrée' : 'Départ enregistré',
        (res.agentNom || '') + (res.heure ? ' — ' + new Date(res.heure).toLocaleTimeString('fr-FR') : ''));
    } catch (e) {
      afficherResultat(false, 'Pointage refusé', e.message || 'Erreur réseau.');
    } finally {
      $('confirm-face-btn').disabled = false;
    }
  });

  function afficherResultat(ok, titre, sous) {
    $('verify-overlay').classList.remove('active');
    $('result-title').textContent = titre;
    $('result-sub').textContent = sous;
    const overlay = $('result-overlay');
    overlay.className = 'overlay active ' + (ok ? 'ok' : 'fail');
    etat = 'result';
    setTimeout(() => {
      overlay.className = 'overlay';
      qrCapture = null;
      etat = 'qr';
    }, 2500);
  }

  // ---------- Manual check-in ----------
  $('manual-toggle-btn').addEventListener('click', () => {
    showScreen('manual');
    chercherAgents('');
  });
  $('back-to-scan-btn').addEventListener('click', () => showScreen('scanner'));

  let searchTimeout = null;
  $('search-input').addEventListener('input', (e) => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => chercherAgents(e.target.value), 300);
  });

  async function chercherAgents(q) {
    try {
      const res = await api('/api/mobile/scan/personnel?q=' + encodeURIComponent(q));
      renderAgents(res.agents || []);
    } catch (e) {
      $('agents-list').innerHTML = '<div style="color:#8A94A6;text-align:center;padding:20px">Erreur de recherche</div>';
    }
  }

  function renderAgents(agents) {
    const list = $('agents-list');
    if (!agents.length) {
      list.innerHTML = '<div style="color:#8A94A6;text-align:center;padding:20px">Aucun agent trouvé.</div>';
      return;
    }
    list.innerHTML = '';
    agents.forEach((a) => {
      const row = document.createElement('div');
      row.className = 'agent-row';
      row.innerHTML = '<div class="nom">' + a.prenom + ' ' + a.nom + '</div><div class="matricule">' + a.matricule + '</div>';
      row.addEventListener('click', () => pointerManuel(a));
      list.appendChild(row);
    });
  }

  async function pointerManuel(agent) {
    if (!agent.qrToken) {
      showScreen('scanner');
      afficherResultat(false, 'Badge manquant', agent.prenom + ' ' + agent.nom + " n'a pas encore de carte générée.");
      return;
    }
    try {
      const res = await api('/api/mobile/scan', { method: 'POST', body: JSON.stringify({ qrContent: agent.qrToken, photoBase64: null }) });
      showScreen('scanner');
      afficherResultat(true, res.type === 'ARRIVEE' ? 'Arrivée enregistrée' : 'Départ enregistrée', res.agentNom || '');
    } catch (e) {
      showScreen('scanner');
      afficherResultat(false, 'Pointage refusé', e.message || 'Erreur réseau');
    }
  }

  // ---------- Boot ----------
  const existingToken = localStorage.getItem(TOKEN_KEY);
  if (existingToken) {
    showScreen('scanner');
    startCamera();
  } else {
    showScreen('login');
  }
})();
