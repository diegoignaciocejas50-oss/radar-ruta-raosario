// ===================== RADAR RUTA — ADMIN.JS =====================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  getFirestore, collection, onSnapshot, doc, getDoc, setDoc,
  deleteDoc, updateDoc, getDocs, addDoc, serverTimestamp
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

// ---- ROLES ----
// Email del dueño ofuscado (no visible en UI)
const _o = ["d","i","e","g","o","i","g","n","a","c","i","o","c","e","j","a","s","5","0","@","g","m","a","i","l",".","c","o","m"];
const OWNER_EMAIL = _o.join("");

// Hardcoded fallback — el socio se agrega desde el panel
const ADMIN_EMAILS_HARDCODED = [];

let currentAdmin = null;
let currentRole = null; // "owner" | "partner"
let reportsUnsub = null;
let usersUnsub = null;
let adminEmailsList = [];

// ---- AUTH STATE ----
onAuthStateChanged(auth, async (user) => {
  if (user) {
    const role = await checkAdminRole(user.email);
    if (role) {
      currentAdmin = user;
      currentRole = role;
      document.getElementById("admin-auth").classList.remove("active");
      document.getElementById("admin-app").classList.remove("hidden");
      applyRoleUI(role);
      initAdmin();
    } else {
      await signOut(auth);
      document.getElementById("adm-msg").textContent = "No tenés permisos de administrador";
    }
  } else {
    document.getElementById("admin-auth").classList.add("active");
    document.getElementById("admin-app").classList.add("hidden");
  }
});

async function checkAdminRole(email) {
  // Dueño
  if (email === OWNER_EMAIL) return "owner";
  // Socios hardcoded
  if (ADMIN_EMAILS_HARDCODED.includes(email)) return "partner";
  // Socios en Firestore
  try {
    const snap = await getDoc(doc(db, "config", "admins"));
    if (snap.exists()) {
      const admins = snap.data().emails || [];
      if (admins.includes(email)) return "partner";
    }
  } catch(e) {}
  return null;
}

function applyRoleUI(role) {
  const badge = document.getElementById("role-badge");
  if (role === "owner") {
    badge.innerHTML = `<span class="role-owner">● Dueño</span>`;
    // El dueño ve todo
  } else {
    badge.innerHTML = `<span class="role-partner">● Vendedor</span>`;
    // El socio no ve Ajustes ni Suscripción
    const navSettings = document.getElementById("nav-settings");
    if (navSettings) navSettings.style.display = "none";
    // Ocultamos secciones restringidas via CSS
    document.getElementById("section-settings").style.display = "none";
    document.getElementById("section-subscription").style.display = "none";
  }
}

// ---- LOGIN ----
window.adminLogin = async () => {
  const email = document.getElementById("adm-email").value.trim();
  const pass = document.getElementById("adm-pass").value;
  const msg = document.getElementById("adm-msg");
  if (!email || !pass) { msg.textContent = "Completá todos los campos"; return; }
  try { msg.textContent = "Verificando..."; await signInWithEmailAndPassword(auth, email, pass); }
  catch(e) { msg.textContent = "Credenciales incorrectas"; }
};

window.adminLogout = async () => {
  if (reportsUnsub) reportsUnsub();
  if (usersUnsub) usersUnsub();
  await signOut(auth);
};

// ---- INIT ----
function initAdmin() {
  loadDashboard();
  loadReports();
  loadUsers();
  if (currentRole === "owner") { loadSettings(); }
  loadFinanceSection();
  showSection("dashboard");
}

// ---- SECTIONS ----
window.showSection = (name) => {
  document.querySelectorAll(".admin-section").forEach(s => s.classList.remove("active"));
  const target = document.getElementById("section-" + name);
  if (target) target.classList.add("active");
  document.querySelectorAll(".nav-item").forEach(n => {
    n.classList.toggle("active", n.getAttribute("onclick")?.includes(name));
  });
};

// ---- DASHBOARD ----
function loadDashboard() {
  usersUnsub = onSnapshot(collection(db, "usuarios"), snap => {
    let total = 0, premium = 0, trial = 0;
    snap.forEach(d => {
      total++;
      const data = d.data();
      if (data.plan === "premium" && Date.now() < (data.premiumEnd || 0)) premium++;
      else if (data.plan === "trial" && Date.now() < (data.trialEnd || 0)) trial++;
    });
    document.getElementById("stat-users").textContent = total;
    document.getElementById("stat-premium").textContent = premium;
    document.getElementById("stat-trial").textContent = trial;
  });
  onSnapshot(collection(db, "InfoTransitoUrb"), snap => {
    let active = 0;
    snap.forEach(d => { if (d.data().Estado === "Activo") active++; });
    document.getElementById("stat-reports").textContent = active;
  });
}

// ---- REPORTS ----
function loadReports() {
  reportsUnsub = onSnapshot(collection(db, "InfoTransitoUrb"), snap => {
    const container = document.getElementById("reports-list");
    if (snap.empty) { container.innerHTML = "<p class='loading-txt'>No hay reportes</p>"; return; }
    let html = `<table><thead><tr>
      <th>Tipo</th><th>Descripción</th><th>Usuario</th>
      <th>Ubicación</th><th>Estado</th><th>Votos</th><th></th>
    </tr></thead><tbody>`;
    snap.forEach(d => {
      const data = d.data();
      const estado = data.Estado === "Activo"
        ? '<span class="badge badge-premium">Activo</span>'
        : '<span class="badge badge-expired">Inactivo</span>';
      html += `<tr>
        <td>${data.icono || ""} ${data.Tipo || "—"}</td>
        <td>${(data.Descripcion || "").substring(0, 40)}</td>
        <td>${data.usuario || "—"}</td>
        <td>${parseFloat(data.Lat || 0).toFixed(3)}, ${parseFloat(data.lng || 0).toFixed(3)}</td>
        <td>${estado}</td>
        <td>${data.votos || 0}/3</td>
        <td><button class="btn-delete-report" onclick="deleteReport('${d.id}')" title="Eliminar">🗑</button></td>
      </tr>`;
    });
    html += "</tbody></table>";
    container.innerHTML = html;
  });
}

window.deleteReport = async (id) => {
  if (!confirm("¿Eliminar este reporte?")) return;
  await deleteDoc(doc(db, "InfoTransitoUrb", id));
};

window.clearAllReports = async () => {
  if (!confirm("¿Eliminar TODOS los reportes? Esta acción no se puede deshacer.")) return;
  const snap = await getDocs(collection(db, "InfoTransitoUrb"));
  await Promise.all(snap.docs.map(d => deleteDoc(doc(db, "InfoTransitoUrb", d.id))));
  alert("Todos los reportes eliminados.");
};

// ---- USERS ----
function loadUsers() {
  onSnapshot(collection(db, "usuarios"), snap => {
    const container = document.getElementById("users-list");
    if (snap.empty) { container.innerHTML = "<p class='loading-txt'>No hay usuarios</p>"; return; }
    let html = "";
    snap.forEach(d => {
      const data = d.data();
      const now = Date.now();
      let badge = "";
      if (data.plan === "free") badge = '<span class="badge badge-free">🎁 Gratis</span>';
      else if (data.plan === "premium" && now < (data.premiumEnd || 0)) badge = '<span class="badge badge-premium">Premium</span>';
      else if (data.plan === "trial" && now < (data.trialEnd || 0)) {
        const days = Math.ceil(((data.trialEnd || 0) - now) / 86400000);
        badge = `<span class="badge badge-trial2">Trial (${days}d)</span>`;
      } else badge = '<span class="badge badge-expired">Expirado</span>';

      html += `<div class="user-card">
        <div class="user-card-row">
          <div class="user-card-email">${data.email || "—"}</div>
          ${badge}
        </div>
        <div class="user-card-sub">${data.nombre || "—"} · plan: ${data.plan || "—"}</div>
        <div class="user-card-actions">
          <button class="btn-free" onclick="activateFree('${d.id}')">🎁 Free</button>
          <button class="btn-danger" onclick="activatePremium('${d.id}', '${data.email}')">✅ Premium</button>
          <button class="btn-danger" onclick="revokeUser('${d.id}')">❌ Revocar</button>
        </div>
      </div>`;
    });
    container.innerHTML = html;
  });
}

window.activateFree = async (uid) => {
  await updateDoc(doc(db, "usuarios", uid), { plan: "free", premiumEnd: null, trialEnd: null });
  alert("Usuario activado con plan Gratuito permanente.");
};

window.activatePremium = async (uid, userEmail) => {
  const settings = await getSettingsData();
  const price = settings.price || 4999;
  const premiumEnd = Date.now() + 30 * 86400000;
  await updateDoc(doc(db, "usuarios", uid), { plan: "premium", premiumEnd });

  // Registrar la activación en el historial financiero
  await addDoc(collection(db, "activaciones"), {
    userEmail: userEmail || uid,
    activatedBy: currentAdmin.email,
    activatedByRole: currentRole,
    amount: price,
    ownerShare: Math.round(price * 0.5),
    partnerShare: Math.round(price * 0.5),
    timestamp: serverTimestamp(),
    premiumEnd
  });

  alert(`Usuario activado como Premium por 30 días. ($${Number(price).toLocaleString("es-AR")} registrado)`);
};

window.revokeUser = async (uid) => {
  if (!confirm("¿Revocar acceso a este usuario?")) return;
  await updateDoc(doc(db, "usuarios", uid), { plan: "expired" });
};

// ---- FINANZAS ----
async function loadFinanceSection() {
  const container = document.getElementById("finance-content");
  const title = document.getElementById("finance-title");

  try {
    const snap = await getDocs(collection(db, "activaciones"));
    const settings = await getSettingsData();
    const price = settings.price || 4999;

    let allActivations = [];
    snap.forEach(d => allActivations.push({ id: d.id, ...d.data() }));
    allActivations.sort((a, b) => (b.timestamp?.toMillis?.() || 0) - (a.timestamp?.toMillis?.() || 0));

    if (currentRole === "owner") {
      // ---- VISTA DUEÑO ----
      title.textContent = "💰 Finanzas — Vista completa";
      const totalAmount = allActivations.reduce((s, a) => s + (a.amount || 0), 0);
      const myShare = Math.round(totalAmount * 0.5);
      const partnerShare = Math.round(totalAmount * 0.5);
      const partnerActivations = allActivations.filter(a => a.activatedByRole === "partner");
      const ownerActivations = allActivations.filter(a => a.activatedByRole === "owner");

      container.innerHTML = `
        <div class="finance-grid">
          <div class="finance-stat"><div class="num">$${Number(totalAmount).toLocaleString("es-AR")}</div><div class="lbl">Total cobrado</div></div>
          <div class="finance-stat"><div class="num">${allActivations.length}</div><div class="lbl">Activaciones totales</div></div>
          <div class="finance-stat"><div class="num">$${Number(myShare).toLocaleString("es-AR")}</div><div class="lbl">Tu 50%</div></div>
          <div class="finance-stat"><div class="num">$${Number(partnerShare).toLocaleString("es-AR")}</div><div class="lbl">50% de tu socio</div></div>
        </div>

        <div class="finance-card">
          <h3>Activaciones de tu socio (${partnerActivations.length})</h3>
          ${partnerActivations.length === 0
            ? '<div class="empty-state">Tu socio aún no registró activaciones</div>'
            : partnerActivations.map(a => `
              <div class="activation-row">
                <div class="activation-email">${a.userEmail || "—"}</div>
                <div class="activation-who">por ${a.activatedBy || "—"}</div>
                <div class="activation-amount">$${Number(a.amount || 0).toLocaleString("es-AR")}</div>
                <div class="activation-date">${a.timestamp?.toDate ? a.timestamp.toDate().toLocaleDateString("es-AR") : "—"}</div>
              </div>`).join("")}
          ${partnerActivations.length > 0 ? `
            <div style="margin-top:12px;padding-top:12px;border-top:1px solid #2a2a4a;font-size:13px;color:#888;">
              Te debe reclamar: <strong style="color:#4ade80">$${Number(Math.round(partnerActivations.reduce((s,a) => s+(a.amount||0),0)*0.5)).toLocaleString("es-AR")}</strong>
            </div>` : ""}
        </div>

        <div class="finance-card">
          <h3>Tus activaciones (${ownerActivations.length})</h3>
          ${ownerActivations.length === 0
            ? '<div class="empty-state">Aún no registraste activaciones propias</div>'
            : ownerActivations.map(a => `
              <div class="activation-row">
                <div class="activation-email">${a.userEmail || "—"}</div>
                <div class="activation-amount">$${Number(a.amount || 0).toLocaleString("es-AR")}</div>
                <div class="activation-date">${a.timestamp?.toDate ? a.timestamp.toDate().toLocaleDateString("es-AR") : "—"}</div>
              </div>`).join("")}
        </div>
      `;

    } else {
      // ---- VISTA SOCIO ----
      title.textContent = "💰 Mis ventas";
      const myActivations = allActivations.filter(a => a.activatedBy === currentAdmin.email);
      const myTotal = myActivations.reduce((s, a) => s + (a.amount || 0), 0);
      const myEarnings = Math.round(myTotal * 0.5);

      container.innerHTML = `
        <div class="partner-note">
          📋 Acá ves solo tus ventas. Usá este resumen para reclamar tu parte al dueño del servicio.
        </div>
        <div class="finance-grid">
          <div class="finance-stat"><div class="num">${myActivations.length}</div><div class="lbl">Mis activaciones</div></div>
          <div class="finance-stat"><div class="num">$${Number(myTotal).toLocaleString("es-AR")}</div><div class="lbl">Total vendido</div></div>
          <div class="finance-stat" style="grid-column:span 2"><div class="num" style="color:#4ade80">$${Number(myEarnings).toLocaleString("es-AR")}</div><div class="lbl">Mi 50% a cobrar</div></div>
        </div>

        <div class="finance-card">
          <h3>Historial de mis activaciones</h3>
          ${myActivations.length === 0
            ? '<div class="empty-state">Aún no registraste activaciones</div>'
            : myActivations.map(a => `
              <div class="activation-row">
                <div class="activation-email">${a.userEmail || "—"}</div>
                <div class="activation-amount">$${Number(a.amount || 0).toLocaleString("es-AR")}</div>
                <div class="activation-date">${a.timestamp?.toDate ? a.timestamp.toDate().toLocaleDateString("es-AR") : "—"}</div>
              </div>`).join("")}
        </div>
      `;
    }
  } catch(e) {
    container.innerHTML = `<p class="loading-txt">Error al cargar finanzas: ${e.message}</p>`;
  }
}

// ---- SETTINGS (solo dueño) ----
async function loadSettings() {
  try {
    const snap = await getDoc(doc(db, "config", "settings"));
    if (snap.exists()) {
      const d = snap.data();
      setVal("price-input", d.price || 4999);
      setVal("trial-days-input", d.trialDays || 7);
      setVal("mp-alias-input", d.mpAlias || "cuentadelservicio");
      setVal("mp-desc-input", d.mpDesc || "Radar Ruta Premium");
      setCheck("toggle-reports", d.reportsEnabled !== false);
      setCheck("toggle-autoclean", d.autoClean === true);
      setCheck("toggle-votes", d.votesEnabled !== false);
    }
  } catch(e) {}
  try {
    const snap = await getDoc(doc(db, "config", "admins"));
    if (snap.exists()) renderAdminEmails(snap.data().emails || []);
  } catch(e) {}
}

function setVal(id, val) { const el = document.getElementById(id); if (el) el.value = val; }
function setCheck(id, val) { const el = document.getElementById(id); if (el) el.checked = val; }

window.saveSubscriptionSettings = async () => {
  const price = parseInt(document.getElementById("price-input").value) || 4999;
  const trialDays = parseInt(document.getElementById("trial-days-input").value) || 7;
  const mpAlias = document.getElementById("mp-alias-input").value.trim() || "cuentadelservicio";
  const mpDesc = document.getElementById("mp-desc-input").value.trim();
  if (price < 1) { alert("El precio debe ser mayor a $0"); return; }
  await setDoc(doc(db, "config", "settings"), { price, trialDays, mpAlias, mpDesc }, { merge: true });
  const msg = document.getElementById("sub-save-msg");
  msg.textContent = "✅ Guardado correctamente";
  setTimeout(() => msg.textContent = "", 3000);
};

window.saveReportsToggle = async (val) => { await setDoc(doc(db, "config", "settings"), { reportsEnabled: val }, { merge: true }); };
window.saveAutoClean = async (val) => { await setDoc(doc(db, "config", "settings"), { autoClean: val }, { merge: true }); };
window.saveVotesToggle = async (val) => { await setDoc(doc(db, "config", "settings"), { votesEnabled: val }, { merge: true }); };

async function getSettingsData() {
  const snap = await getDoc(doc(db, "config", "settings"));
  return snap.exists() ? snap.data() : {};
}

// ---- ADMIN EMAILS ----
window.addAdminEmail = async () => {
  const email = document.getElementById("admin-email-input").value.trim();
  if (!email || !email.includes("@")) { alert("Email inválido"); return; }
  if (!adminEmailsList.includes(email)) {
    adminEmailsList.push(email);
    await setDoc(doc(db, "config", "admins"), { emails: adminEmailsList }, { merge: true });
    document.getElementById("admin-email-input").value = "";
    renderAdminEmails(adminEmailsList);
    alert(`✅ ${email} agregado como vendedor/admin`);
  }
};

function renderAdminEmails(emails) {
  adminEmailsList = emails;
  const container = document.getElementById("admin-emails-list");
  if (!container) return;
  container.innerHTML = emails.map(e => `
    <div class="email-tag">
      ${e}
      <button onclick="removeAdminEmail('${e}')">✕</button>
    </div>
  `).join("");
}

window.removeAdminEmail = async (email) => {
  adminEmailsList = adminEmailsList.filter(e => e !== email);
  await setDoc(doc(db, "config", "admins"), { emails: adminEmailsList }, { merge: true });
  renderAdminEmails(adminEmailsList);
};
