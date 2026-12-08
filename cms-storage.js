/* ==========================================================================
   SPECTA CMS Storage — IndexedDB (Kapasitas Besar, Bebas Limit 5MB localStorage)
   + Live Sync antar tab menggunakan BroadcastChannel
   ========================================================================== */
(function (global) {
  const DB_NAME = 'specta_cms_idb_v1';
  const STORE_NAME = 'cms_store';
  const RECORD_KEY = 'specta_config';
  const LEGACY_LS_KEY = 'specta_cms_config_v1';
  const SYNC_PING_KEY = 'specta_cms_sync_ping';

  let syncChannel = null;
  try {
    if ('BroadcastChannel' in global) {
      syncChannel = new BroadcastChannel('specta_cms_sync');
    }
  } catch (e) {}

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function getConfig() {
    try {
      const db = await openDb();
      const data = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(RECORD_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      if (data) return data;

      // Migrasi otomatis dari localStorage lama jika ada
      const legacyRaw = localStorage.getItem(LEGACY_LS_KEY);
      if (legacyRaw) {
        try {
          const parsed = JSON.parse(legacyRaw);
          await setConfig(parsed, false);
          localStorage.removeItem(LEGACY_LS_KEY);
          return parsed;
        } catch (e) {}
      }
      return null;
    } catch (e) {
      // Fallback ke localStorage jika IndexedDB tidak tersedia
      try {
        const raw = localStorage.getItem(LEGACY_LS_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (err) {
        return null;
      }
    }
  }

  async function setConfig(configObj, broadcast = true) {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(configObj, RECORD_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    // Bersihkan legacy localStorage agar tidak penuh
    try { localStorage.removeItem(LEGACY_LS_KEY); } catch (e) {}

    if (broadcast) {
      if (syncChannel) {
        try { syncChannel.postMessage({ type: 'updated', ts: Date.now() }); } catch (e) {}
      }
      try { localStorage.setItem(SYNC_PING_KEY, String(Date.now())); } catch (e) {}
    }
  }

  async function clearConfig() {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.delete(RECORD_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (e) {}
    try { localStorage.removeItem(LEGACY_LS_KEY); } catch (e) {}
    if (syncChannel) {
      try { syncChannel.postMessage({ type: 'updated', ts: Date.now() }); } catch (e) {}
    }
    try { localStorage.setItem(SYNC_PING_KEY, String(Date.now())); } catch (e) {}
  }

  function onSync(callback) {
    if (syncChannel) {
      syncChannel.onmessage = (e) => {
        if (e.data && e.data.type === 'updated') callback();
      };
    }
    global.addEventListener('storage', (e) => {
      if (e.key === SYNC_PING_KEY || e.key === LEGACY_LS_KEY) callback();
    });
  }

  function estimateSizeBytes(obj) {
    try {
      return new Blob([JSON.stringify(obj)]).size;
    } catch (e) {
      return 0;
    }
  }

  global.SpectaStorage = {
    getConfig,
    setConfig,
    clearConfig,
    onSync,
    estimateSizeBytes
  };
})(window);
