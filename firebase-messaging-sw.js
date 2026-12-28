// ============================================================================
// GREY CORNER — FIREBASE CLOUD MESSAGING SERVICE WORKER
// Reçoit les notifications Push en arrière-plan (application et écran fermés)
// ============================================================================

const SW_VERSION = "fcm-sw-v7.7";
const CACHE_NAME = "waiter-cache-v7.7";

// 1. Chargement des bibliothèques officielles Firebase compat
importScripts("https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging-compat.js");

// 2. Configuration Firebase Grey Corner
const firebaseConfig = {
    apiKey: "AIzaSyAoINLpUCCic9Xz9_PnM3al9Iu69q1FQpY",
    authDomain: "grey-corner-restaurant.firebaseapp.com",
    projectId: "grey-corner-restaurant",
    storageBucket: "grey-corner-restaurant.firebasestorage.app",
    messagingSenderId: "251703175568",
    appId: "1:251703175568:web:8d693adc297eb869d12b15",
    measurementId: "G-3HVHB0EELC"
};

try {
    firebase.initializeApp(firebaseConfig);
    console.log(`[${SW_VERSION}] Firebase initialisé dans le Service Worker.`);
} catch (e) {
    console.warn(`[${SW_VERSION}] Firebase déjà initialisé ou avertissement:`, e);
}

let messaging = null;
try {
    if (firebase.messaging.isSupported()) {
        messaging = firebase.messaging();
    }
} catch (e) {
    console.warn(`[${SW_VERSION}] Firebase Messaging non supporté dans cet environnement:`, e);
}

// ── CACHE OFFLINE DES ASSETS SERVEUR ────────────────────────────────────────
const STATIC_ASSETS = [
    "/waiter",
    "/waiter.css",
    "/waiter.js",
    "/firebase-config.js",
    "/images/logo-gold.png",
    "/images/android-chrome-192x192.png",
    "/images/android-chrome-512x512.png",
    "/sounds/call_alert.mp3",
    "/sounds/order_alert.mp3",
    "/sounds/urgent_alert.mp3"
];

self.addEventListener("install", (event) => {
    console.log(`[${SW_VERSION}] Installation du Service Worker FCM.`);
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return cache.addAll(STATIC_ASSETS).catch(() => {});
        }).then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    console.log(`[${SW_VERSION}] Service Worker FCM activé.`);
    event.waitUntil(
        caches.keys().then((keys) => {
            return Promise.all(
                keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
            );
        }).then(() => self.clients.claim())
    );
});

// Stratégie Network-First sûre pour navigation (sans init sur Request navigate) et assets
self.addEventListener("fetch", (event) => {
    if (event.request.method !== "GET") return;
    const url = new URL(event.request.url);
    if (url.hostname !== self.location.hostname) return;
    if (url.pathname.startsWith("/api/")) return;

    const isNavigate = event.request.mode === "navigate";
    const isCodeAsset = url.pathname.endsWith(".html") || url.pathname.endsWith(".js") || url.pathname.endsWith(".css");

    // IMPORTANT : ne jamais passer d'objet init ({ cache: "no-cache" }) avec un Request
    // dont mode === "navigate" (Chromium/WebView lève un TypeError -> net::ERR_FAILED).
    const networkFetch = isNavigate
        ? fetch(event.request)
        : (isCodeAsset ? fetch(new Request(event.request.url, { cache: "no-cache", credentials: "same-origin" })) : fetch(event.request));

    event.respondWith(
        networkFetch
            .then((res) => {
                if (res && res.status === 200 && !res.redirected && res.type === "basic") {
                    const clone = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(event.request, clone)).catch(() => {});
                }
                return res;
            })
            .catch(async () => {
                const cached = await caches.match(event.request)
                    || await caches.match(event.request, { ignoreSearch: true })
                    || (isNavigate && url.pathname.startsWith("/waiter") ? await caches.match("/waiter", { ignoreSearch: true }) : null);
                if (cached) return cached;
                return new Response("Hors ligne — veuillez vérifier votre connexion et réessayer.", {
                    status: 503,
                    statusText: "Service Unavailable",
                    headers: { "Content-Type": "text/plain; charset=utf-8" }
                });
            })
    );
});

function cancelAlertNotifications(targetId) {
    const isCancelAll = !targetId || targetId === "all";
    const targetStr = isCancelAll ? "all" : String(targetId);

    const closePromise = self.registration.getNotifications().then((notifications) => {
        const genericNotifs = [];
        let remainingSpecificCount = 0;

        notifications.forEach((n) => {
            const nData = (n && n.data) || {};
            const nDocId = nData.docId || nData.orderId || nData.callId || "";
            const isGeneric = n.tag === "pending_reminder"
                || n.tag === "waiter-fcm-alert"
                || (!nDocId && n.tag && n.tag.startsWith("waiter-"));

            if (isCancelAll) {
                n.close();
                return;
            }

            const matchesTarget = n.tag === targetStr || (nDocId && String(nDocId) === targetStr);
            if (matchesTarget) {
                n.close();
            } else if (isGeneric) {
                genericNotifs.push(n);
            } else {
                remainingSpecificCount++;
            }
        });

        // Ne fermer les rappels génériques que s'il ne reste plus aucune autre alerte spécifique ouverte
        if (!isCancelAll && remainingSpecificCount === 0) {
            genericNotifs.forEach((n) => n.close());
        }
    }).catch(() => {});

    const notifyClientsPromise = self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
        clients.forEach((client) => {
            try {
                client.postMessage({ type: "CANCEL_ALERT", docId: targetStr });
            } catch (e) {}
        });
    }).catch(() => {});

    return Promise.all([closePromise, notifyClientsPromise]);
}

// ── RÉCEPTION DES NOTIFICATIONS FCM EN ARRIÈRE-PLAN ──────────────────────────
// S'exécute lorsque l'application ou l'écran du smartphone sont ÉTEINTS / FERMÉS
if (messaging) {
    messaging.onBackgroundMessage((payload) => {
        console.log(`[${SW_VERSION}] onBackgroundMessage FCM reçu:`, payload);

        // Si c'est une demande d'annulation d'alerte (un serveur a validé)
        if (payload.data && (payload.data.type === "CANCEL_ALERT" || payload.data.type === "DISMISS")) {
            const targetId = payload.data.docId || payload.data.orderId || payload.data.callId || "all";
            return cancelAlertNotifications(targetId);
        }

        const title = (payload.notification && payload.notification.title)
            || (payload.data && payload.data.title)
            || "🔔 Grey Corner — Appel Serveur";

        const body = (payload.notification && payload.notification.body)
            || (payload.data && payload.data.body)
            || "Un client a besoin de votre attention.";

        const notifTag = (payload.data && (payload.data.docId || payload.data.orderId || payload.data.callId || payload.data.tag))
            || "waiter-fcm-alert";

        const options = {
            body: body,
            icon: "/images/android-chrome-192x192.png",
            badge: "/images/android-chrome-192x192.png",
            vibrate: [500, 200, 500, 200, 1000],
            tag: notifTag,
            renotify: true,
            requireInteraction: true,
            actions: [
                { action: "open", title: "👀 Voir l'appel" }
            ],
            data: {
                url: "/waiter.html",
                ...payload.data
            }
        };

        return self.registration.showNotification(title, options);
    });
}

// ── RECOURS PUSH STANDARD (Web Push fallback) ──────────────────────────────
self.addEventListener("push", (event) => {
    if (!event.data) return;

    let payload = {};
    try {
        payload = event.data.json();
    } catch (e) {
        payload = { title: "🔔 Grey Corner", body: event.data.text() };
    }

    // Si onBackgroundMessage a déjà traité le message FCM standard, éviter le doublon
    if (payload.fcmOptions || payload.from) {
        // Géré par Firebase Messaging
        return;
    }

    // Si annulation d'alerte
    if (payload.type === "CANCEL_ALERT" || payload.type === "DISMISS") {
        const targetId = payload.docId || payload.orderId || payload.callId || "all";
        return event.waitUntil(cancelAlertNotifications(targetId));
    }

    const title = payload.title || "🔔 Grey Corner — Serveur";
    const body = payload.body || "Nouvelle notification client.";
    const notifTag = payload.docId || payload.orderId || payload.callId || payload.tag || "waiter-push-alert";
    const options = {
        body: body,
        icon: "/images/android-chrome-192x192.png",
        badge: "/images/android-chrome-192x192.png",
        vibrate: [500, 200, 500, 200, 1000],
        tag: notifTag,
        renotify: true,
        requireInteraction: true,
        data: {
            url: payload.url || "/waiter.html",
            ...payload
        }
    };

    event.waitUntil(
        self.registration.showNotification(title, options)
    );
});

// ── CLIC SUR LA NOTIFICATION (Réveil de l'écran & Navigation) ───────────────
self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const targetUrl = (event.notification.data && event.notification.data.url) || "/waiter.html";

    event.waitUntil(
        self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
            for (const client of clientList) {
                if (client.url.includes("waiter") && "focus" in client) {
                    return client.focus();
                }
            }
            if (self.clients.openWindow) {
                return self.clients.openWindow(targetUrl);
            }
        })
    );
});

// ── MESSAGES INTERNES DEPUIS LA PAGE ─────────────────────────────────────────
self.addEventListener("message", (event) => {
    if (!event.data) return;
    if (event.data.type === "SKIP_WAITING") {
        self.skipWaiting();
    }
    if (event.data.type === "KEEP_ALIVE" && event.source && event.source.postMessage) {
        event.source.postMessage({ type: "KEEP_ALIVE_ACK", timestamp: Date.now() });
    }
});
