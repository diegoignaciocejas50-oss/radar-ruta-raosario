// ===================== RADAR RUTA — SERVICE WORKER =====================
// v1.1 — Chat soporte, mensaje del operador y recuperación de contraseña

const CACHE_NAME = "radar-ruta-v1.1";
const CACHE_ASSETS = [
  "/",
  "/index.html",
  "/css/style.css",
  "/js/app.js",
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-512.png"
];

const ALERT_TYPES = [
  "Control policial",
  "Control municipal",
  "Control Zorros municipales",
  "Peligro en ruta",
  "Accidente"
];
const ALERT_RADIUS_M = 400;

// ---- INSTALL ----
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(CACHE_ASSETS))
  );
  self.skipWaiting();
});

// ---- ACTIVATE ----
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ---- FETCH ----
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(response => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      });
    })
  );
});

// ---- MENSAJES ----
self.addEventListener("message", (event) => {
  if (!event.data) return;
  if (event.data.type === "CHECK_PROXIMITY") {
    const { userLat, userLng, reports, alertedIds } = event.data;
    checkAndNotify(userLat, userLng, reports, alertedIds);
  }
  if (event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// ---- NOTIFICATION CLICK ----
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then(clientList => {
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && "focus" in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow("/");
    })
  );
});

// ---- PERIODIC SYNC ----
self.addEventListener("periodicsync", (event) => {
  if (event.tag === "radar-proximity-check") {
    event.waitUntil(requestProximityCheckFromClients());
  }
});

async function requestProximityCheckFromClients() {
  const clientList = await clients.matchAll({ type: "window", includeUncontrolled: true });
  clientList.forEach(client => client.postMessage({ type: "REQUEST_POSITION" }));
}

// ---- PROXIMIDAD ----
function getDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2)
    + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180)
    * Math.sin(dLng/2) * Math.sin(dLng/2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function checkAndNotify(userLat, userLng, reports, alertedIds) {
  if (userLat == null || userLng == null) return;
  reports.forEach(report => {
    if (!ALERT_TYPES.includes(report.tipo)) return;
    if (alertedIds.includes(report.id)) return;
    const dist = getDistanceMeters(userLat, userLng, report.lat, report.lng);
    if (dist <= ALERT_RADIUS_M) {
      const distText = Math.round(dist);
      self.registration.showNotification(`${report.icono} ${report.tipo}`, {
        body: `A ${distText} metros de tu ubicación`,
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: `radar-alert-${report.id}`,
        renotify: false,
        vibrate: [200, 100, 200, 100, 300],
        data: { reportId: report.id, url: "/" },
        actions: [{ action: "ver", title: "Ver en mapa" }]
      });
      clients.matchAll({ type: "window" }).then(clientList => {
        clientList.forEach(c => c.postMessage({ type: "MARK_ALERTED", reportId: report.id }));
      });
    }
  });
}
