/* ==========================================================================
   SPECTA CMS Storage — IndexedDB (Kapasitas Besar, Bebas Limit 5MB localStorage)
   + Auto-fetch default/terbaru dari ./specta-cms-backup.json (GitHub Pages friendly)
   + Live Sync antar tab menggunakan BroadcastChannel
   ========================================================================== */
(function (global) {
  const DB_NAME = 'specta_cms_idb_v1';
  const STORE_NAME = 'cms_store';
  const RECORD_KEY = 'specta_config';
  const META_KEY = 'specta_config_meta';
  const LEGACY_LS_KEY = 'specta_cms_config_v1';
  const SYNC_PING_KEY = 'specta_cms_sync_ping';
  const BACKUP_JSON_URL = './specta-cms-backup.json';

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

  async function idbGet(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPut(key, value) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async function idbDelete(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  function extractRemoteMeta(response) {
    const etag = response.headers.get('etag') || '';
    const lastModifiedHeader = response.headers.get('last-modified') || '';
    const contentLength = response.headers.get('content-length') || '';
    const lastModifiedMs = lastModifiedHeader ? Date.parse(lastModifiedHeader) : 0;
    const signature = [etag, lastModifiedHeader, contentLength].filter(Boolean).join('|');
    return {
      signature,
      lastModifiedMs: Number.isFinite(lastModifiedMs) ? lastModifiedMs : 0
    };
  }

  async function checkRemoteMeta() {
    if (typeof global.fetch !== 'function') return null;
    try {
      const res = await global.fetch(BACKUP_JSON_URL, {
        method: 'HEAD',
        cache: 'no-cache'
      });
      if (!res.ok) return null;
      return extractRemoteMeta(res);
    } catch (e) {
      return null;
    }
  }

  async function fetchBackupJson() {
    if (typeof global.fetch !== 'function') return null;
    try {
      const res = await global.fetch(BACKUP_JSON_URL, { cache: 'no-cache' });
      if (!res.ok) return null;
      const remoteMeta = extractRemoteMeta(res);
      const data = await res.json();
      if (!data || typeof data !== 'object') return null;
      return { data, remoteMeta };
    } catch (e) {
      return null;
    }
  }

  async function saveLocalRecord(configObj, metaObj, broadcast) {
    try {
      await idbPut(RECORD_KEY, configObj);
      if (metaObj) {
        await idbPut(META_KEY, metaObj);
      }
    } catch (e) {
      // Abaikan jika IndexedDB tidak tersedia
    }
    try { localStorage.removeItem(LEGACY_LS_KEY); } catch (e) {}

    if (broadcast) {
      if (syncChannel) {
        try { syncChannel.postMessage({ type: 'updated', ts: Date.now() }); } catch (e) {}
      }
      try { localStorage.setItem(SYNC_PING_KEY, String(Date.now())); } catch (e) {}
    }
  }

  async function getLocalConfigAndMeta() {
    try {
      let data = await idbGet(RECORD_KEY);
      let meta = await idbGet(META_KEY);

      if (!data) {
        // Migrasi otomatis dari localStorage lama jika ada
        const legacyRaw = localStorage.getItem(LEGACY_LS_KEY);
        if (legacyRaw) {
          try {
            data = JSON.parse(legacyRaw);
            meta = { source: 'legacy', updatedAt: 0, remoteSignature: '' };
            await saveLocalRecord(data, meta, false);
          } catch (e) {
            data = null;
          }
        }
      }
      return { data: data || null, meta: meta || null };
    } catch (e) {
      // Fallback ke localStorage jika IndexedDB tidak tersedia
      try {
        const raw = localStorage.getItem(LEGACY_LS_KEY);
        return { data: raw ? JSON.parse(raw) : null, meta: null };
      } catch (err) {
        return { data: null, meta: null };
      }
    }
  }

  function shouldUpdateFromRemote(localData, localMeta, remoteMeta) {
    if (!localData) return true;
    if (!remoteMeta) return false;

    const localSource = localMeta && localMeta.source ? localMeta.source : 'legacy';
    const localUpdatedAt = localMeta && Number.isFinite(localMeta.updatedAt) ? localMeta.updatedAt : 0;
    const localSignature = localMeta && localMeta.remoteSignature ? localMeta.remoteSignature : '';

    // Jika data lokal belum punya metadata (pengunjung lama / legacy), prioritaskan backup JSON terbaru
    if (localSource === 'legacy') {
      return true;
    }

    // Jika data lokal berasal dari edit AdminLTE di browser ini, hanya timpa jika file JSON di server lebih baru
    if (localSource === 'local') {
      return remoteMeta.lastModifiedMs > 0 && remoteMeta.lastModifiedMs > localUpdatedAt;
    }

    // Jika data lokal berasal dari fetch remote sebelumnya, perbarui jika signature/Last-Modified berubah
    if (remoteMeta.signature && remoteMeta.signature !== localSignature) {
      return true;
    }
    if (remoteMeta.lastModifiedMs > 0 && remoteMeta.lastModifiedMs > localUpdatedAt) {
      return true;
    }
    return false;
  }

  async function getConfig() {
    const { data: localData, meta: localMeta } = await getLocalConfigAndMeta();

    // 1. Jika penyimpanan lokal kosong, langsung fetch ./specta-cms-backup.json
    if (!localData) {
      const remote = await fetchBackupJson();
      if (remote && remote.data) {
        const newMeta = {
          source: 'remote',
          updatedAt: remote.remoteMeta.lastModifiedMs || Date.now(),
          remoteSignature: remote.remoteMeta.signature || ''
        };
        await saveLocalRecord(remote.data, newMeta, false);
        return remote.data;
      }
      return null;
    }

    // 2. Jika penyimpanan lokal ada, cek apakah ./specta-cms-backup.json lebih baru
    const remoteMeta = await checkRemoteMeta();
    if (shouldUpdateFromRemote(localData, localMeta, remoteMeta)) {
      const remote = await fetchBackupJson();
      if (remote && remote.data) {
        const newMeta = {
          source: 'remote',
          updatedAt: remote.remoteMeta.lastModifiedMs || Date.now(),
          remoteSignature: remote.remoteMeta.signature || ''
        };
        await saveLocalRecord(remote.data, newMeta, false);
        return remote.data;
      }
    }

    return localData;
  }

  async function setConfig(configObj, broadcast = true) {
    const meta = {
      source: 'local',
      updatedAt: Date.now(),
      remoteSignature: ''
    };
    await saveLocalRecord(configObj, meta, broadcast);
  }

  async function clearConfig() {
    try {
      await idbDelete(RECORD_KEY);
      await idbDelete(META_KEY);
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
