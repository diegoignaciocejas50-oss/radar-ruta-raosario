// ===================== RADAR RUTA — APP.JS =====================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  onAuthStateChanged, signOut, sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  getFirestore, collection, addDoc, onSnapshot, doc,
  updateDoc, deleteDoc, getDoc, setDoc, query, where, orderBy, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBCzowx9_uAGg85k8uO5WU2R-o_75AE8BU",
  authDomain: "radar-ruta.firebaseapp.com",
  projectId: "radar-ruta",
  storageBucket: "radar-ruta.firebasestorage.app",
  messagingSenderId: "348651693768",
  appId: "1:348651693768:web:5be8f5b69570f7fc5767fd"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ---- MAPBOX ----
mapboxgl.accessToken = "pk.eyJ1IjoicmFkYXItcnV0YS1yb3NhcmlvIiwiYSI6ImNtcWo3cTczZTBkdDgycW9oZm8xZnlydW8ifQ.VDMPKTabGrxcDQThG1hWbA";

let map;
let markers = {};
let currentUser = null;
let userProfile = null;
let selectedIncidentType = null;
let selectedIncidentIcon = null;
let reportsUnsubscribe = null;
let settingsCache = {};
let detailPanelReportId = null;

// ---- CHAT ----
let chatMetaUnsub = null;
let chatMessagesUnsub = null;
let chatMetaLoaded = false;
let chatPanelOpen = false;

// ---- MENSAJE DEL OPERADOR (broadcast) ----
let broadcastUnsub = null;
let broadcastLoaded = false;
let currentBroadcastId = null;

// ---- INIT MAP — coordenadas Rosario ----
function initMap(lat = -32.9468, lng = -60.6393) {
  map = new mapboxgl.Map({
    container: "map",
    style: "mapbox://styles/mapbox/dark-v11",
    center: [lng, lat],
    zoom: 13
  });
  map.addControl(new mapboxgl.NavigationControl(), "bottom-right");
  map.addControl(new mapboxgl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true },
    trackUserLocation: true,
    showUserHeading: true
  }), "bottom-right");
  map.on("load", () => listenReports());
}

// ---- AUTH STATE ----
onAuthStateChanged(auth, async (user) => {
  if (user) {
    currentUser = user;
    await loadOrCreateUserProfile(user);
    const allowed = await checkSubscription();
    if (allowed) {
      showApp();
    } else {
      showSubOverlay();
    }
  } else {
    currentUser = null;
    userProfile = null;
    showAuthOverlay();
  }
});

// ---- LOAD USER PROFILE ----
async function loadOrCreateUserProfile(user) {
  const ref = doc(db, "usuarios", user.uid);
  const snap = await getDoc(ref);
  const now = Date.now();
  if (!snap.exists()) {
    const settings = await getSettings();
    const trialDays = settings.trialDays || 7;
    const profile = {
      email: user.email,
      nombre: user.displayName || user.email.split("@")[0],
      plan: "trial",
      trialStart: now,
      trialEnd: now + trialDays * 86400000,
      createdAt: serverTimestamp()
    };
    await setDoc(ref, profile);
    userProfile = profile;
  } else {
    userProfile = snap.data();
  }
}

// ---- CHECK SUBSCRIPTION ----
async function checkSubscription() {
  if (!userProfile) return false;
  const now = Date.now();
  if (userProfile.plan === "free") { setBadge("free"); return true; }
  if (userProfile.plan === "premium") {
    const premiumEnd = userProfile.premiumEnd;
    if (!premiumEnd || now < premiumEnd) { setBadge("premium"); return true; }
  }
  if (userProfile.plan === "trial" || !userProfile.plan) {
    const trialEnd = userProfile.trialEnd;
    if (trialEnd && now < trialEnd) { setBadge("trial"); return true; }
  }
  return false;
}

function setBadge(type) {
  const badge = document.getElementById("sub-badge");
  if (type === "premium") { badge.textContent = "PREMIUM"; badge.className = "badge-trial premium"; }
  else if (type === "free") { badge.textContent = "GRATIS"; badge.className = "badge-trial free"; }
  else { badge.textContent = "TRIAL"; badge.className = "badge-trial trial"; }
}

// ---- AUDIO ALERT ----
const ALERT_TYPES = ["Control policial", "Control municipal", "Control Zorros municipales", "Peligro en ruta", "Accidente"];
const ALERT_RADIUS_M = 400;
let audioCtx = null;
let alertEnabled = true;
let userLat = null;
let userLng = null;
let alertedReportIds = new Set();
let proximityInterval = null;

function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}

document.addEventListener("click", () => { try { getAudioCtx().resume(); } catch(e) {} }, { once: true });
document.addEventListener("touchend", () => { try { getAudioCtx().resume(); } catch(e) {} }, { once: true });

function playAlertSound() {
  try {
    const ctx = getAudioCtx();
    const pulses = [880, 1100, 1320];
    pulses.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.18;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.5, start + 0.04);
      gain.gain.linearRampToValueAtTime(0, start + 0.14);
      osc.start(start);
      osc.stop(start + 0.16);
    });
  } catch(e) {}
}

function getDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2)
    + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180)
    * Math.sin(dLng/2) * Math.sin(dLng/2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function checkProximityAlerts() {
  if (!alertEnabled || userLat === null || userLng === null) return;
  Object.entries(markers).forEach(([id, { data }]) => {
    if (!ALERT_TYPES.includes(data.Tipo)) return;
    if (alertedReportIds.has(id)) return;
    const rLat = parseFloat(data.Lat || data.lat);
    const rLng = parseFloat(data.lng || data.Lng);
    if (isNaN(rLat) || isNaN(rLng)) return;
    const dist = getDistanceMeters(userLat, userLng, rLat, rLng);
    if (dist <= ALERT_RADIUS_M) {
      alertedReportIds.add(id);
      playAlertSound();
      showAlertBanner(data, Math.round(dist));
    }
  });
  alertedReportIds.forEach(id => { if (!markers[id]) alertedReportIds.delete(id); });
}

// ---- SERVICE WORKER ----
let swRegistration = null;

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    swRegistration = await navigator.serviceWorker.register("/sw.js");
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "MARK_ALERTED") alertedReportIds.add(event.data.reportId);
      if (event.data?.type === "REQUEST_POSITION") sendPositionToSW();
    });
    if ("periodicSync" in swRegistration) {
      try {
        await swRegistration.periodicSync.register("radar-proximity-check", { minInterval: 30 * 1000 });
      } catch(e) {}
    }
  } catch(e) {}
}

async function requestNotificationPermission() {
  if (!("Notification" in window)) return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  const result = await Notification.requestPermission();
  return result === "granted";
}

function sendPositionToSW() {
  if (!swRegistration?.active || userLat === null || userLng === null) return;
  const reports = Object.entries(markers).map(([id, { data }]) => ({
    id, tipo: data.Tipo, icono: data.icono || "⚠️",
    lat: parseFloat(data.Lat || data.lat), lng: parseFloat(data.lng || data.Lng)
  })).filter(r => !isNaN(r.lat) && !isNaN(r.lng));
  swRegistration.active.postMessage({ type: "CHECK_PROXIMITY", userLat, userLng, reports, alertedIds: [...alertedReportIds] });
}

function describeGeoError(err) {
  switch (err.code) {
    case err.PERMISSION_DENIED: return "El navegador no tiene permiso para acceder a tu ubicación.";
    case err.POSITION_UNAVAILABLE: return "No se pudo determinar tu ubicación. Verificá que el GPS esté activado.";
    case err.TIMEOUT: return "La búsqueda de tu ubicación demoró demasiado. Probá de nuevo.";
    default: return "No pudimos obtener tu ubicación GPS.";
  }
}

function requestInitialPosition() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => { userLat = pos.coords.latitude; userLng = pos.coords.longitude; checkProximityAlerts(); sendPositionToSW(); },
    (err) => console.warn("Posición inicial no disponible:", err.message),
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 8000 }
  );
}

function startProximityWatch() {
  if (!navigator.geolocation) return;
  requestInitialPosition();
  navigator.geolocation.watchPosition(
    (pos) => { userLat = pos.coords.latitude; userLng = pos.coords.longitude; checkProximityAlerts(); sendPositionToSW(); },
    (err) => console.warn("GPS no disponible:", err.message),
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
  );
  if (proximityInterval) clearInterval(proximityInterval);
  proximityInterval = setInterval(() => { checkProximityAlerts(); sendPositionToSW(); }, 15000);
}

// ---- SHOW/HIDE ----
function showApp() {
  document.getElementById("auth-overlay").classList.remove("active");
  document.getElementById("sub-overlay").classList.remove("active");
  document.getElementById("app").classList.remove("hidden");
  const name = userProfile?.nombre || currentUser?.email || "";
  document.getElementById("user-display").textContent = name;
  if (!map) { initMap(); } else { listenReports(); }
  loadReportButton();
  if (!swRegistration) registerServiceWorker();
  if (!proximityInterval) startProximityWatch();
  requestNotificationPermission();
  initQuickReportFab();
  maybeShowOnboarding();
  if (!chatMetaUnsub) listenChatMeta();
  if (!broadcastUnsub) listenBroadcast();
}

function showAuthOverlay() {
  document.getElementById("auth-overlay").classList.add("active");
  document.getElementById("sub-overlay").classList.remove("active");
  document.getElementById("app").classList.add("hidden");
}

function showSubOverlay() {
  document.getElementById("auth-overlay").classList.remove("active");
  document.getElementById("sub-overlay").classList.add("active");
  document.getElementById("app").classList.add("hidden");
  loadSubPrice();
}

async function loadSubPrice() {
  const settings = await getSettings();
  const price = settings.price || 4999;
  const el = document.getElementById("premium-price-display");
  if (el) el.textContent = `$${Number(price).toLocaleString("es-AR")}`;
}

async function loadReportButton() {
  const settings = await getSettings();
  const btn = document.getElementById("report-toggle-btn");
  if (btn) btn.disabled = settings.reportsEnabled === false;
  const fab = document.getElementById("quick-report-fab");
  if (fab) fab.classList.toggle("hidden", settings.reportsEnabled === false);
}

async function getSettings() {
  try {
    const snap = await getDoc(doc(db, "config", "settings"));
    if (snap.exists()) { settingsCache = snap.data(); return settingsCache; }
  } catch(e) {}
  return { price: 4999, trialDays: 7, reportsEnabled: true, autoClean: false, votesEnabled: true };
}

// ---- AUTH ----
window.switchTab = (tab) => {
  document.querySelectorAll(".tab-btn").forEach((b, i) => b.classList.toggle("active", (i === 0) === (tab === "login")));
  document.getElementById("login-form").classList.toggle("active", tab === "login");
  document.getElementById("register-form").classList.toggle("active", tab === "register");
};

window.doLogin = async () => {
  const email = document.getElementById("login-email").value.trim();
  const pass = document.getElementById("login-pass").value;
  const msg = document.getElementById("login-msg");
  if (!email || !pass) { msg.textContent = "Completá todos los campos"; return; }
  try { msg.textContent = "Ingresando..."; await signInWithEmailAndPassword(auth, email, pass); }
  catch(e) { msg.textContent = friendlyError(e.code); }
};

window.doRegister = async () => {
  const email = document.getElementById("reg-email").value.trim();
  const pass = document.getElementById("reg-pass").value;
  const name = document.getElementById("reg-name").value.trim();
  const msg = document.getElementById("reg-msg");
  if (!email || !pass || !name) { msg.textContent = "Completá todos los campos"; return; }
  if (pass.length < 8) { msg.textContent = "La contraseña debe tener al menos 8 caracteres"; return; }
  if (!/[A-Z]/.test(pass)) { msg.textContent = "Usá al menos una letra mayúscula"; return; }
  if (!/[0-9]/.test(pass)) { msg.textContent = "Usá al menos un número"; return; }
  try { msg.textContent = "Creando cuenta..."; await createUserWithEmailAndPassword(auth, email, pass); }
  catch(e) { msg.textContent = friendlyError(e.code); }
};

window.doForgotPassword = async () => {
  const email = document.getElementById("login-email").value.trim();
  const msg = document.getElementById("login-msg");
  if (!email) { msg.textContent = "Escribí tu email arriba y volvé a tocar el enlace"; return; }
  try {
    msg.textContent = "Enviando enlace...";
    await sendPasswordResetEmail(auth, email);
    msg.textContent = "✅ Te enviamos un email para restablecer tu contraseña";
  } catch(e) { msg.textContent = friendlyError(e.code); }
};

window.doLogout = async () => {
  if (reportsUnsubscribe) reportsUnsubscribe();
  clearAllMarkers();
  if (chatMetaUnsub) { chatMetaUnsub(); chatMetaUnsub = null; }
  if (chatMessagesUnsub) { chatMessagesUnsub(); chatMessagesUnsub = null; }
  if (broadcastUnsub) { broadcastUnsub(); broadcastUnsub = null; }
  chatMetaLoaded = false;
  chatPanelOpen = false;
  broadcastLoaded = false;
  currentBroadcastId = null;
  await signOut(auth);
};

window.goToPay = async () => {
  const settings = await getSettings();
  const alias = settings.mpAlias || "cuentadelservicio";
  const desc = settings.mpDesc || "Radar Ruta Premium";
  const price = settings.price || 4999;
  const userEmail = currentUser?.email || "";
  const mensaje = `Hola! 👋 Quiero suscribirme a ${desc} por $${Number(price).toLocaleString("es-AR")}/mes.\n\n💳 Alias MP: ${alias}\n📧 Mi email en la app: ${userEmail}\n\nTe envío el comprobante del pago a continuación.`;
  const waUrl = `https://wa.me/5493425986562?text=${encodeURIComponent(mensaje)}`;
  window.open(waUrl, "_blank");
};

// ---- REPORT MODAL ----
let quickReportCoords = null;

window.openReportModal = () => {
  document.getElementById("report-modal").classList.remove("hidden");
  document.getElementById("map-crosshair").classList.remove("hidden");
  selectedIncidentType = null;
  selectedIncidentIcon = null;
  document.getElementById("selected-incident").classList.add("hidden");
  document.getElementById("report-desc").value = "";
  document.querySelectorAll(".inc-btn").forEach(b => b.classList.remove("selected"));
  if (!quickReportCoords) {
    const preview = document.getElementById("modal-location-preview");
    if (preview) preview.classList.add("hidden");
  }
};

window.closeReportModal = () => {
  document.getElementById("report-modal").classList.add("hidden");
  document.getElementById("map-crosshair").classList.add("hidden");
  if (quickReportCoords) { quickReportCoords = null; exitQuickReportMode(); }
};

window.selectIncident = (icon, label) => {
  selectedIncidentIcon = icon;
  selectedIncidentType = label;
  document.getElementById("sel-icon").textContent = icon;
  document.getElementById("sel-label").textContent = label;
  document.getElementById("selected-incident").classList.remove("hidden");
  document.querySelectorAll(".inc-btn").forEach(b => {
    b.classList.toggle("selected", b.querySelector("span")?.textContent === label);
  });
  if (quickReportCoords) submitReport();
};

window.submitReport = async () => {
  if (!selectedIncidentType) { alert("Seleccioná un tipo de incidente"); return; }
  const settings = await getSettings();
  if (settings.reportsEnabled === false) { alert("Los reportes están desactivados por el administrador"); return; }
  const desc = document.getElementById("report-desc").value.trim();
  let lat, lng;
  if (quickReportCoords) { lat = quickReportCoords.lat; lng = quickReportCoords.lng; }
  else { const center = map.getCenter(); lat = center.lat; lng = center.lng; }
  try {
    await addDoc(collection(db, "InfoTransitoUrb"), {
      Tipo: selectedIncidentType, icono: selectedIncidentIcon,
      Descripcion: desc || "Sin descripción", Estado: "Activo",
      Lat: String(lat), lng: String(lng),
      usuario: currentUser.email, timestamp: serverTimestamp(), votos: 0, votantes: []
    });
    const wasQuick = !!quickReportCoords;
    quickReportCoords = null;
    closeReportModal();
    if (wasQuick) exitQuickReportMode();
    if (settings.autoClean) scheduleAutoClean();
  } catch(e) { alert("Error al enviar reporte: " + e.message); }
};

// ---- QUICK REPORT FAB ----
const QUICK_REPORT_HOLD_MS = 3000;
let qrHoldTimer = null;
let qrHoldStart = null;
let qrProgressRAF = null;
let qrActive = false;
let qrTapMarker = null;

function initQuickReportFab() {
  const fab = document.getElementById("quick-report-fab");
  if (!fab || fab.dataset.bound) return;
  fab.dataset.bound = "1";
  const start = (e) => { e.preventDefault(); if (qrActive) return; startQrHold(); };
  const cancel = () => cancelQrHold();
  fab.addEventListener("pointerdown", start);
  fab.addEventListener("pointerup", cancel);
  fab.addEventListener("pointerleave", cancel);
  fab.addEventListener("pointercancel", cancel);
  fab.addEventListener("contextmenu", (e) => e.preventDefault());
}

function startQrHold() {
  const fab = document.getElementById("quick-report-fab");
  const circle = document.getElementById("fab-progress-circle");
  const hint = document.getElementById("quick-report-hint");
  if (!fab || !circle) return;
  fab.classList.add("charging");
  if (hint) hint.classList.remove("hidden");
  qrHoldStart = performance.now();
  const circumference = 276.5;
  const tick = () => {
    const elapsed = performance.now() - qrHoldStart;
    const pct = Math.min(elapsed / QUICK_REPORT_HOLD_MS, 1);
    circle.style.strokeDashoffset = String(circumference * (1 - pct));
    if (pct < 1) qrProgressRAF = requestAnimationFrame(tick);
  };
  qrProgressRAF = requestAnimationFrame(tick);
  qrHoldTimer = setTimeout(() => { triggerQuickReport(); resetQrFabVisual(); }, QUICK_REPORT_HOLD_MS);
}

function cancelQrHold() {
  if (qrHoldTimer) { clearTimeout(qrHoldTimer); qrHoldTimer = null; }
  if (qrProgressRAF) { cancelAnimationFrame(qrProgressRAF); qrProgressRAF = null; }
  resetQrFabVisual();
}

function resetQrFabVisual() {
  const fab = document.getElementById("quick-report-fab");
  const circle = document.getElementById("fab-progress-circle");
  const hint = document.getElementById("quick-report-hint");
  if (fab) fab.classList.remove("charging");
  if (circle) circle.style.strokeDashoffset = "276.5";
  if (hint) hint.classList.add("hidden");
}

function triggerQuickReport() {
  if (navigator.vibrate) navigator.vibrate([40, 60, 40]);
  if (userLat !== null && userLng !== null) { enterQuickReportMode(); return; }
  if (!navigator.geolocation) { alert("Este dispositivo/navegador no soporta geolocalización."); return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => { userLat = pos.coords.latitude; userLng = pos.coords.longitude; enterQuickReportMode(); },
    (err) => { alert(describeGeoError(err)); },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 8000 }
  );
}

function enterQuickReportMode() {
  qrActive = true;
  const bar = document.getElementById("quick-report-bar");
  const fab = document.getElementById("quick-report-fab");
  if (bar) bar.classList.remove("hidden");
  if (fab) fab.classList.add("hidden");
  map.jumpTo({ center: [userLng, userLat], zoom: 16.5 });
  map.getCanvas().style.cursor = "crosshair";
  map.on("click", onQuickReportMapClick);
}

function onQuickReportMapClick(e) {
  if (!qrActive) return;
  quickReportCoords = { lat: e.lngLat.lat, lng: e.lngLat.lng };
  if (qrTapMarker) qrTapMarker.remove();
  const el = document.createElement("div");
  el.className = "quick-report-pin";
  el.textContent = "📍";
  qrTapMarker = new mapboxgl.Marker({ element: el, anchor: "bottom" }).setLngLat(e.lngLat).addTo(map);
  openReportModal();
  document.getElementById("modal-location-preview").textContent = "📍 Ubicación marcada en el mapa";
  document.getElementById("modal-location-preview").classList.remove("hidden");
}

window.cancelQuickReport = () => { exitQuickReportMode(); };

function exitQuickReportMode() {
  qrActive = false;
  quickReportCoords = null;
  const bar = document.getElementById("quick-report-bar");
  const fab = document.getElementById("quick-report-fab");
  if (bar) bar.classList.add("hidden");
  if (fab) fab.classList.remove("hidden");
  if (map) { map.getCanvas().style.cursor = ""; map.off("click", onQuickReportMapClick); }
  if (qrTapMarker) { qrTapMarker.remove(); qrTapMarker = null; }
  const preview = document.getElementById("modal-location-preview");
  if (preview) { preview.classList.add("hidden"); preview.textContent = ""; }
}

// ---- SHARE ----
window.shareApp = async () => {
  const url = location.origin + location.pathname.replace(/\/?$/, "/");
  const text = "Usá Radar Ruta para ver controles y reportes en Rosario en tiempo real 🚦";
  const shareData = { title: "Radar Ruta", text, url };
  if (navigator.share) {
    try { await navigator.share(shareData); } catch(e) {}
    return;
  }
  const fullText = `${text}\n${url}`;
  try { await navigator.clipboard.writeText(fullText); alert("Copiado. Pegalo en WhatsApp o donde quieras 📤"); }
  catch(e) { alert(fullText); }
};

// ---- ONBOARDING ----
const ONBOARDING_KEY = "radarRuta_onboardingSeen_v1";

window.openHelpModal = () => { document.getElementById("help-modal").classList.remove("hidden"); };
window.closeHelpModal = () => {
  document.getElementById("help-modal").classList.add("hidden");
  try { localStorage.setItem(ONBOARDING_KEY, "1"); } catch(e) {}
};

function maybeShowOnboarding() {
  try { if (!localStorage.getItem(ONBOARDING_KEY)) openHelpModal(); } catch(e) {}
}

// ---- SONIDO SUAVE DE MENSAJE ----
function playChatSound() {
  try {
    const ctx = getAudioCtx();
    const notes = [660, 880];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.12;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.35, start + 0.03);
      gain.gain.linearRampToValueAtTime(0, start + 0.18);
      osc.start(start);
      osc.stop(start + 0.2);
    });
  } catch(e) {}
}

// ---- CHAT CON SOPORTE (1 a 1 con los administradores) ----
function listenChatMeta() {
  if (!currentUser) return;
  const ref = doc(db, "chats", currentUser.uid);
  chatMetaUnsub = onSnapshot(ref, (snap) => {
    if (!snap.exists()) { chatMetaLoaded = true; return; }
    const data = snap.data();
    updateChatBadge(data.unreadByUser === true);
    if (chatMetaLoaded && data.lastSender === "admin" && data.unreadByUser === true && !chatPanelOpen) {
      notifyNewChatMessage(data.lastMessage);
    }
    chatMetaLoaded = true;
  });
}

function notifyNewChatMessage(lastMessage) {
  playChatSound();
  if (navigator.vibrate) navigator.vibrate([30, 50, 30]);
  if (document.visibilityState === "visible") {
    showAlertBanner({ icono: "💬", Tipo: "Nuevo mensaje de Soporte" }, null);
  } else if (swRegistration?.active && Notification.permission === "granted") {
    try {
      swRegistration.showNotification("💬 Radar Ruta — Soporte", {
        body: lastMessage || "Tenés un mensaje nuevo",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: "radar-chat",
        vibrate: [200, 100, 200]
      });
    } catch(e) {}
  }
}

function updateChatBadge(show) {
  const dot = document.getElementById("chat-badge");
  if (dot) dot.classList.toggle("hidden", !show);
}

function listenChatMessages() {
  if (!currentUser) return;
  const q = query(collection(db, "chats", currentUser.uid, "mensajes"), orderBy("timestamp", "asc"));
  chatMessagesUnsub = onSnapshot(q, (snap) => {
    const container = document.getElementById("chat-messages");
    if (!container) return;
    if (snap.empty) {
      container.innerHTML = `<div class="chat-empty">Escribinos lo que necesites. El equipo de Radar Ruta te responde a la brevedad.</div>`;
      return;
    }
    container.innerHTML = snap.docs.map(d => {
      const m = d.data();
      const mine = m.sender === "user";
      const ts = m.timestamp?.toDate ? m.timestamp.toDate().toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" }) : "";
      return `<div class="chat-bubble ${mine ? "mine" : "theirs"}">
        ${!mine ? `<div class="chat-bubble-label">${escHtml(m.senderLabel || "Soporte")}</div>` : ""}
        <div class="chat-bubble-text">${escHtml(m.text)}</div>
        <div class="chat-bubble-time">${ts}</div>
      </div>`;
    }).join("");
    container.scrollTop = container.scrollHeight;
  });
}

window.openChatPanel = () => {
  chatPanelOpen = true;
  document.getElementById("chat-panel").classList.remove("hidden");
  document.getElementById("chat-panel").classList.add("open");
  updateChatBadge(false);
  if (currentUser) {
    setDoc(doc(db, "chats", currentUser.uid), { unreadByUser: false }, { merge: true }).catch(()=>{});
    if (!chatMessagesUnsub) listenChatMessages();
  }
};

window.closeChatPanel = () => {
  chatPanelOpen = false;
  const panel = document.getElementById("chat-panel");
  panel.classList.remove("open");
  setTimeout(() => panel.classList.add("hidden"), 300);
};

window.sendChatMessage = async () => {
  const input = document.getElementById("chat-input");
  const text = input.value.trim();
  if (!text || !currentUser) return;
  input.value = "";
  const name = userProfile?.nombre || currentUser.email.split("@")[0];
  try {
    await addDoc(collection(db, "chats", currentUser.uid, "mensajes"), {
      text, sender: "user", senderLabel: name, timestamp: serverTimestamp()
    });
    await setDoc(doc(db, "chats", currentUser.uid), {
      userEmail: currentUser.email,
      userName: name,
      lastMessage: text.substring(0, 80),
      lastTimestamp: serverTimestamp(),
      lastSender: "user",
      unreadByAdmin: true,
      unreadByUser: false
    }, { merge: true });
  } catch(e) { alert("Error al enviar mensaje: " + e.message); }
};

// ---- MENSAJE DEL OPERADOR (broadcast a todos los usuarios) ----
function listenBroadcast() {
  broadcastUnsub = onSnapshot(doc(db, "config", "broadcast"), (snap) => {
    if (!snap.exists()) { broadcastLoaded = true; return; }
    const data = snap.data();
    if (!data.active || !data.text) {
      const m = document.getElementById("broadcast-modal");
      if (m) m.classList.add("hidden");
      broadcastLoaded = true;
      return;
    }
    const newId = data.broadcastId || "0";
    const isNewSinceOpen = newId !== currentBroadcastId;
    currentBroadcastId = newId;
    let closedId = null;
    try { closedId = localStorage.getItem("radarRuta_broadcastClosed"); } catch(e) {}
    if (closedId === newId) { broadcastLoaded = true; return; }
    if (broadcastLoaded && isNewSinceOpen) {
      playChatSound();
      if (navigator.vibrate) navigator.vibrate([30, 50, 30]);
    }
    document.getElementById("broadcast-text").textContent = data.text;
    document.getElementById("broadcast-modal").classList.remove("hidden");
    broadcastLoaded = true;
  });
}

window.closeBroadcastModal = () => {
  document.getElementById("broadcast-modal").classList.add("hidden");
  if (currentBroadcastId) {
    try { localStorage.setItem("radarRuta_broadcastClosed", currentBroadcastId); } catch(e) {}
  }
};

window.broadcastToChat = () => {
  closeBroadcastModal();
  openChatPanel();
};

// ---- LISTEN REPORTS ----
function listenReports() {
  if (reportsUnsubscribe) { reportsUnsubscribe(); reportsUnsubscribe = null; }
  reportsUnsubscribe = onSnapshot(collection(db, "InfoTransitoUrb"), (snap) => {
    const activeIds = new Set();
    let count = 0;
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      const estado = (data.Estado || "Activo").toLowerCase();
      if (estado === "inactivo") return;
      count++;
      activeIds.add(docSnap.id);
      if (markers[docSnap.id]) { markers[docSnap.id].data = data; }
      else { addMarker(docSnap.id, data); }
    });
    Object.keys(markers).forEach(id => {
      if (!activeIds.has(id)) { markers[id].marker.remove(); delete markers[id]; alertedReportIds.delete(id); }
    });
    document.getElementById("incident-count").textContent = `${count} reporte${count !== 1 ? "s" : ""}`;
    checkProximityAlerts();
  });
}

function showAlertBanner(data, distMetros) {
  let banner = document.getElementById("alert-banner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "alert-banner";
    banner.className = "alert-banner";
    document.getElementById("app").appendChild(banner);
  }
  const distText = distMetros ? ` · a ${distMetros}m` : "";
  banner.innerHTML = `${data.icono || "⚠️"} <strong>${data.Tipo}</strong>${distText}`;
  banner.classList.add("visible");
  clearTimeout(banner._timeout);
  banner._timeout = setTimeout(() => banner.classList.remove("visible"), 5000);
}

// ---- MARKERS ----
function addMarker(id, data) {
  const lat = parseFloat(data.Lat || data.lat);
  const lng = parseFloat(data.lng || data.Lng);
  if (isNaN(lat) || isNaN(lng)) return;
  const el = document.createElement("div");
  el.className = "report-marker";
  el.setAttribute("data-id", id);
  const icon = data.icono || data.Tipo?.split(" ")[0] || "⚠️";
  el.innerHTML = `<span class="report-marker-emoji">${icon}</span>`;
  const handler = (e) => { e.stopPropagation(); const latest = markers[id]?.data || data; openDetailPanel(id, latest); };
  el.addEventListener("click", handler);
  el.addEventListener("touchend", handler, { passive: false });
  const marker = new mapboxgl.Marker({ element: el, anchor: "center" }).setLngLat([lng, lat]).addTo(map);
  markers[id] = { marker, data };
}

function clearAllMarkers() {
  Object.values(markers).forEach(m => m.marker.remove());
  markers = {};
}

// ---- DETAIL PANEL ----
window.openDetailPanel = (id, data) => {
  detailPanelReportId = id;
  const panel = document.getElementById("detail-panel");
  const content = document.getElementById("detail-content");
  const ts = data.timestamp?.toDate ? data.timestamp.toDate().toLocaleString("es-AR") : "Hace un momento";
  const votos = data.votos || 0;
  const maxVotos = 3;
  const pct = Math.min((votos / maxVotos) * 100, 100);
  const yaVote = data.votantes?.includes(currentUser?.uid);
  content.innerHTML = `
    <div class="detail-icon">${data.icono || "⚠️"}</div>
    <div class="detail-type">${data.Tipo || "Incidente"}</div>
    <div class="detail-desc">${data.Descripcion || "Sin descripción"}</div>
    <div class="detail-meta">
      <div>👤 <strong>${data.usuario || "Anónimo"}</strong></div>
      <div>🕐 ${ts}</div>
      <div>📍 ${parseFloat(data.Lat).toFixed(4)}, ${parseFloat(data.lng).toFixed(4)}</div>
    </div>
    <div class="vote-section">
      <p>⚠️ Votar si el incidente ya no existe (${votos}/${maxVotos} votos para caducar)</p>
      <div class="vote-bar-wrap"><div class="vote-bar" style="width:${pct}%"></div></div>
      <div class="vote-count">${votos} de ${maxVotos} votos</div>
      <button class="btn-vote" id="vote-btn" onclick="castVote('${id}')" ${yaVote ? "disabled" : ""}>
        ${yaVote ? "✅ Ya votaste" : "👎 Ya no existe"}
      </button>
    </div>
  `;
  panel.classList.remove("hidden");
  panel.classList.add("open");
};

window.closeDetailPanel = () => {
  document.getElementById("detail-panel").classList.remove("open");
  setTimeout(() => document.getElementById("detail-panel").classList.add("hidden"), 300);
};

window.castVote = async (id) => {
  const settings = await getSettings();
  if (settings.votesEnabled === false) return;
  const ref = doc(db, "InfoTransitoUrb", id);
  const snap = await getDoc(ref);
  if (!snap.exists()) return;
  const data = snap.data();
  const uid = currentUser.uid;
  if (data.votantes?.includes(uid)) return;
  const newVotos = (data.votos || 0) + 1;
  const newVotantes = [...(data.votantes || []), uid];
  if (newVotos >= 3) {
    await updateDoc(ref, { Estado: "Inactivo", votos: newVotos, votantes: newVotantes });
    closeDetailPanel();
  } else {
    await updateDoc(ref, { votos: newVotos, votantes: newVotantes });
    openDetailPanel(id, { ...data, votos: newVotos, votantes: newVotantes });
  }
};

// ---- AUTO CLEAN ----
function scheduleAutoClean() {
  const lastClean = localStorage.getItem("lastAutoClean");
  const now = Date.now();
  if (!lastClean || now - parseInt(lastClean) > 86400000) {
    cleanOldReports();
    localStorage.setItem("lastAutoClean", String(now));
  }
}

async function cleanOldReports() {
  const cutoff = Date.now() - 86400000;
  const snap = await import("https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js")
    .then(m => m.getDocs(collection(db, "InfoTransitoUrb")));
  snap.forEach(async d => {
    const ts = d.data().timestamp?.toMillis?.() || 0;
    if (ts < cutoff) await deleteDoc(doc(db, "InfoTransitoUrb", d.id));
  });
}

// ---- ERRORS ----
function friendlyError(code) {
  const map = {
    "auth/user-not-found": "Usuario no encontrado",
    "auth/wrong-password": "Contraseña incorrecta",
    "auth/email-already-in-use": "El email ya está registrado",
    "auth/weak-password": "La contraseña debe tener al menos 6 caracteres",
    "auth/invalid-email": "Email inválido",
    "auth/invalid-credential": "Email o contraseña incorrectos",
    "auth/missing-email": "Escribí tu email primero",
    "auth/too-many-requests": "Demasiados intentos. Probá de nuevo en unos minutos."
  };
  return map[code] || "Error: " + code;
}

// ---- BUSCADOR — ROSARIO ----
const ROSARIO_BBOX = "-60.8,-33.1,-60.4,-32.8";
const ROSARIO_VIEWBOX = "-60.8,-32.8,-60.4,-33.1";

const LOCALIDADES_PERMITIDAS = [
  "rosario", "villa gobernador gálvez", "villa gobernador galvez",
  "granadero baigorria", "funes", "roldán", "roldan", "pérez", "perez",
  "capitán bermúdez", "capitan bermudez", "san lorenzo", "puerto general san martín",
  "pueblo esther", "general lagos"
];

let searchTimeout = null;
let streetTraceLayerId = null;

window.onSearchInput = (val) => {
  const clear = document.getElementById("search-clear");
  clear.classList.toggle("hidden", val.length === 0);
  clearTimeout(searchTimeout);
  if (val.length < 3) { hideResults(); return; }
  searchTimeout = setTimeout(() => doSearch(val), 400);
};

function parseIntersection(q) {
  const m = q.trim().match(/^(.+?)\s+(?:y|esquina|esq\.?|\/|x)\s+(.+)$/i);
  if (m && m[1].trim().length >= 3 && m[2].trim().length >= 3) return { streetA: m[1].trim(), streetB: m[2].trim() };
  return null;
}

function parseStreetAndNumber(q) {
  const m = q.trim().match(/^(.*\D)\s+(\d{1,5})$/);
  if (m) return { street: m[1].trim(), number: m[2] };
  return null;
}

window.doSearch = async (query) => {
  const input = document.getElementById("search-input");
  const q = query || input.value.trim();
  if (!q || q.length < 3) return;
  const resultsEl = document.getElementById("search-results");
  resultsEl.innerHTML = `<div class="search-no-results">Buscando...</div>`;
  resultsEl.classList.remove("hidden");
  try {
    const inter = parseIntersection(q);
    if (inter) {
      const interResult = await searchIntersection(inter.streetA, inter.streetB);
      if (interResult) {
        resultsEl.innerHTML = `<div class="search-result-item" onclick="goToIntersection(${interResult.lng}, ${interResult.lat}, '${escHtml(interResult.name)}')">
          <div class="result-icon">🚦</div>
          <div class="result-text">
            <div class="result-name">${escHtml(interResult.name)}</div>
            <div class="result-detail">Cruce de calles</div>
          </div>
        </div>`;
        return;
      }
    }
    const parsed = parseStreetAndNumber(q);
    const [mapboxResults, osmResults] = await Promise.allSettled([searchMapbox(q), searchNominatim(q, parsed)]);
    let results = [];
    if (mapboxResults.status === "fulfilled") results = results.concat(mapboxResults.value);
    if (osmResults.status === "fulfilled") results = results.concat(osmResults.value);
    results = results.filter(r => esLocalidadPermitida(r.detail));
    let deduped = results.filter((r, i) => !results.slice(0, i).some(prev => Math.abs(prev.lng - r.lng) < 0.001 && Math.abs(prev.lat - r.lat) < 0.001));
    if (parsed) {
      deduped.sort((a, b) => {
        const aMatch = (a.detail + " " + a.name).includes(parsed.number) ? 1 : 0;
        const bMatch = (b.detail + " " + b.name).includes(parsed.number) ? 1 : 0;
        return bMatch - aMatch;
      });
    }
    deduped = deduped.slice(0, 6);
    if (deduped.length === 0) { resultsEl.innerHTML = `<div class="search-no-results">No encontramos "${escHtml(q)}" en Rosario</div>`; return; }
    resultsEl.innerHTML = deduped.map(r =>
      `<div class="search-result-item" onclick="goToPlace(${r.lng}, ${r.lat}, '${escHtml(r.name)}', ${r.hasNumber ? "true" : "false"}, '${escHtml(r.streetName || r.name)}')">
        <div class="result-icon">${r.icon}</div>
        <div class="result-text">
          <div class="result-name">${escHtml(r.name)}</div>
          <div class="result-detail">${escHtml(r.detail)}</div>
        </div>
      </div>`
    ).join("");
  } catch(e) {
    resultsEl.innerHTML = `<div class="search-no-results">Error al buscar. Verificá tu conexión.</div>`;
  }
};

function esLocalidadPermitida(detail) {
  if (!detail) return true;
  const d = detail.toLowerCase();
  if (LOCALIDADES_PERMITIDAS.some(loc => d.includes(loc))) return true;
  const LOCALIDADES_LEJANAS = ["santa fe", "córdoba", "cordoba", "buenos aires", "mendoza", "tucumán", "tucuman", "esperanza", "rafaela"];
  if (LOCALIDADES_LEJANAS.some(loc => d.includes(loc))) return false;
  return true;
}

async function searchMapbox(q) {
  const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(q + ", Rosario, Santa Fe, Argentina")}.json`
    + `?access_token=${mapboxgl.accessToken}`
    + `&language=es&country=ar`
    + `&bbox=${ROSARIO_BBOX}`
    + `&limit=5`
    + `&types=address,place,neighborhood,poi,locality`;
  const res = await fetch(url);
  const data = await res.json();
  if (!data.features) return [];
  return data.features.map(f => ({
    name: f.text || f.place_name,
    detail: f.place_name.replace((f.text || "") + ", ", "").split(",").slice(0,2).join(","),
    lat: f.center[1], lng: f.center[0],
    icon: getPlaceIcon(f.place_type),
    hasNumber: (f.place_type || []).includes("address") && !!f.address,
    streetName: f.text
  }));
}

async function searchNominatim(q, parsed) {
  let url;
  if (parsed) {
    url = `https://nominatim.openstreetmap.org/search`
      + `?street=${encodeURIComponent(parsed.number + " " + parsed.street)}`
      + `&city=Rosario&state=Santa Fe&country=Argentina`
      + `&format=json&limit=5&addressdetails=1&countrycodes=ar`
      + `&bounded=1&viewbox=${ROSARIO_VIEWBOX}`;
  } else {
    url = `https://nominatim.openstreetmap.org/search`
      + `?q=${encodeURIComponent(q + ", Rosario")}`
      + `&format=json&limit=5&addressdetails=1&countrycodes=ar`
      + `&bounded=1&viewbox=${ROSARIO_VIEWBOX}`;
  }
  const res = await fetch(url, { headers: { "Accept-Language": "es" } });
  let data = await res.json();
  if (parsed && (!data || data.length === 0)) {
    const fallbackUrl = `https://nominatim.openstreetmap.org/search`
      + `?q=${encodeURIComponent(q + ", Rosario")}`
      + `&format=json&limit=5&addressdetails=1&countrycodes=ar`
      + `&bounded=1&viewbox=${ROSARIO_VIEWBOX}`;
    const res2 = await fetch(fallbackUrl, { headers: { "Accept-Language": "es" } });
    data = await res2.json();
  }
  return data.map(r => {
    const name = r.namedetails?.name || r.display_name.split(",")[0];
    const detail = r.display_name.split(",").slice(1,3).join(",").trim();
    return { name, detail, lat: parseFloat(r.lat), lng: parseFloat(r.lon), icon: getNominatimIcon(r.type, r.class), hasNumber: !!(r.address && r.address.house_number), streetName: (r.address && r.address.road) || name };
  });
}

async function fetchStreetGeometry(streetName) {
  const url = `https://nominatim.openstreetmap.org/search`
    + `?q=${encodeURIComponent(streetName + ", Rosario, Santa Fe, Argentina")}`
    + `&format=geojson&polygon_geojson=1&limit=3&addressdetails=1&countrycodes=ar`
    + `&bounded=1&viewbox=${ROSARIO_VIEWBOX}`;
  const res = await fetch(url, { headers: { "Accept-Language": "es" } });
  const data = await res.json();
  if (!data.features) return null;
  const lineFeature = data.features.find(f => f.geometry && (f.geometry.type === "LineString" || f.geometry.type === "MultiLineString"));
  return lineFeature || data.features[0] || null;
}

async function searchIntersection(streetA, streetB) {
  try {
    const [featA, featB] = await Promise.all([fetchStreetGeometry(streetA), fetchStreetGeometry(streetB)]);
    if (!featA || !featB) return null;
    const lineA = featA.geometry.type === "LineString" ? turf.lineString(featA.geometry.coordinates) : turf.multiLineString(featA.geometry.coordinates);
    const lineB = featB.geometry.type === "LineString" ? turf.lineString(featB.geometry.coordinates) : turf.multiLineString(featB.geometry.coordinates);
    const intersection = turf.lineIntersect(lineA, lineB);
    if (!intersection.features || intersection.features.length === 0) return null;
    const point = intersection.features[0].geometry.coordinates;
    return { lng: point[0], lat: point[1], name: `${streetA} y ${streetB}` };
  } catch(e) { return null; }
}

function getNominatimIcon(type, cls) {
  if (cls === "amenity") {
    const m = { supermarket: "🛒", fuel: "⛽", hospital: "🏥", pharmacy: "💊", school: "🏫", restaurant: "🍽️", cafe: "☕", bank: "🏦", parking: "🅿️", police: "👮" };
    return m[type] || "🏢";
  }
  if (cls === "shop") return "🛍️";
  if (cls === "highway") return "🛣️";
  if (cls === "place") return "📌";
  return "📍";
}

function clearStreetTrace() {
  if (streetTraceLayerId && map.getLayer(streetTraceLayerId)) map.removeLayer(streetTraceLayerId);
  if (streetTraceLayerId && map.getSource(streetTraceLayerId)) map.removeSource(streetTraceLayerId);
  streetTraceLayerId = null;
}

async function drawStreetTrace(streetName) {
  clearStreetTrace();
  const feature = await fetchStreetGeometry(streetName);
  if (!feature || !feature.geometry) return null;
  if (feature.geometry.type !== "LineString" && feature.geometry.type !== "MultiLineString") return null;
  const id = "street-trace-" + Date.now();
  map.addSource(id, { type: "geojson", data: feature });
  map.addLayer({ id, type: "line", source: id, paint: { "line-color": "#FFD700", "line-width": 4, "line-opacity": 0.8 } });
  streetTraceLayerId = id;
  return turf.bbox(feature);
}

window.goToPlace = async (lng, lat, name, hasNumber, streetName) => {
  hideResults();
  document.getElementById("search-input").value = name.split(",")[0];
  if (!hasNumber && streetName) {
    const bbox = await drawStreetTrace(streetName);
    if (bbox) { map.fitBounds(bbox, { padding: 60, duration: 1200, maxZoom: 16 }); return; }
  }
  clearStreetTrace();
  map.flyTo({ center: [lng, lat], zoom: 16, duration: 1200 });
};

window.goToIntersection = (lng, lat, name) => {
  clearStreetTrace(); hideResults();
  document.getElementById("search-input").value = name;
  map.flyTo({ center: [lng, lat], zoom: 17, duration: 1200 });
};

window.clearSearch = () => {
  document.getElementById("search-input").value = "";
  document.getElementById("search-clear").classList.add("hidden");
  hideResults();
};

function hideResults() {
  const el = document.getElementById("search-results");
  el.classList.add("hidden");
  el.innerHTML = "";
}

function getPlaceIcon(types) {
  if (!types) return "📍";
  const t = Array.isArray(types) ? types[0] : types;
  const m = { address: "🛣️", street: "🛣️", poi: "🏢", place: "🏙️", neighborhood: "🏘️", locality: "📌", postcode: "📮" };
  return m[t] || "📍";
}

function escHtml(str) {
  return (str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&#39;")
    .replace(/"/g, "&quot;");
}

document.addEventListener("click", (e) => { if (!e.target.closest(".map-search-bar")) hideResults(); });

window.toggleAlert = () => {
  alertEnabled = !alertEnabled;
  const btn = document.getElementById("mute-btn");
  if (btn) btn.textContent = alertEnabled ? "🔔" : "🔕";
  if (alertEnabled) { checkProximityAlerts(); sendPositionToSW(); }
};
