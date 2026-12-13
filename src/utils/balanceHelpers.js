export const DEFAULT_LOGIN_EMAIL = 'levigordon1@gmail.com';

export const VAULT_CATEGORIES = [
  { id: 'Credit Cards', desc: 'Front & back card photos, numbers' },
  { id: "Driver's Licenses", desc: 'Licenses & renewal details' },
  { id: 'IDs', desc: 'Teudat Zehut, passports & birth certs' },
  { id: 'Car & Insurance', desc: 'Policies, registration & emergency info' },
  { id: 'Notes', desc: 'Recovery codes & private records' },
];

export const sanitizeAmount = (val) => {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (val === null || val === undefined) return 0;

  let str = String(val).trim();
  if (!str) return 0;

  // Strip currency symbols and whitespace
  str = str.replace(/[₪$€£\s]/g, '');

  // Allow valid thousands-grouped numbers (e.g. 1,500 or 1,500.50) while rejecting malformed commas like 1,5
  if (str.includes(',')) {
    if (!/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(str)) return 0;
    str = str.replace(/,/g, '');
  }

  // Strictly reject strings with letters, multiple decimals, scientific notation, etc.
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(str)) return 0;

  const num = Number(str);
  return Number.isFinite(num) ? num : 0;
};

export const parseStrictPositiveAmount = (val, max = 1000000) => {
  const num = sanitizeAmount(val);
  if (!Number.isFinite(num) || num <= 0 || num > max) return null;
  return Math.round(num * 100) / 100;
};

export const formatILS = (num) =>
  `\u20AA${sanitizeAmount(num).toLocaleString('en-IL', { maximumFractionDigits: 0 })}`;

export const sanitizeCsvCell = (val) => {
  const str = String(val ?? '').replace(/"/g, '""');
  const guarded = /^[=+\-@\t\r]/.test(str.trimStart()) ? `'${str}` : str;
  return `"${guarded}"`;
};

export const toLocalDateStr = (d = new Date()) => {
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.trim())) return d.trim();
  const dateObj = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dateObj.getTime())) return '';
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const day = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

export const formatDisplayDate = (isoStr) => {
  if (!isoStr) return '';
  const cleanDate = String(isoStr).slice(0, 10);
  const [y, m, d] = cleanDate.split('-').map(Number);
  if (!y || !m || !d) return cleanDate;
  const dt = new Date(y, m - 1, d);
  if (Number.isNaN(dt.getTime())) return cleanDate;
  return dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
};

export const currentMonthKey = () => toLocalDateStr(new Date()).slice(0, 7);

export const getClampedBillDueDay = (
  dueDay,
  year = new Date().getFullYear(),
  monthZeroIndexed = new Date().getMonth()
) => {
  const desired = Math.max(1, Math.min(31, parseInt(dueDay, 10) || 1));
  const lastDayOfMonth = new Date(year, monthZeroIndexed + 1, 0).getDate();
  return Math.min(desired, lastDayOfMonth);
};

export const getNextMonthKeyClamped = (monthKey, dueDay = 1) => {
  const [y, m] = String(monthKey || currentMonthKey()).slice(0, 7).split('-').map(Number);
  if (!y || !m) return currentMonthKey();
  const nextMonthIndex = m;
  const clampedDay = getClampedBillDueDay(dueDay, y, nextMonthIndex);
  const nextDate = new Date(y, nextMonthIndex, clampedDay);
  return toLocalDateStr(nextDate).slice(0, 7);
};

// Web Crypto Helpers (Browser-Side AES-GCM-256 + PBKDF2)
export const bufToBase64 = (buffer) => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

export const base64ToBuf = (b64) => {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

export const deriveVaultKey = async (passcode, saltBytes) => {
  const enc = new TextEncoder();
  const keyMaterial = await window.crypto.subtle.importKey(
    'raw',
    enc.encode(passcode),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 300000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
};

export const encryptJsonWithKey = async (key, obj) => {
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(obj));
  const cipherBuf = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return { iv: bufToBase64(iv), data: bufToBase64(cipherBuf) };
};

export const decryptJsonWithKey = async (key, payload) => {
  const iv = base64ToBuf(payload.iv);
  const data = base64ToBuf(payload.data);
  const plainBuf = await window.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  return JSON.parse(new TextDecoder().decode(plainBuf));
};

export const encryptBytesWithKey = async (key, arrayBuffer) => {
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, arrayBuffer);
  return {
    iv: bufToBase64(iv),
    blob: new Blob([cipherBuf], { type: 'application/octet-stream' }),
  };
};

export const decryptBytesToBlobAndUrl = async (key, arrayBuffer, ivBase64) => {
  const iv = base64ToBuf(ivBase64);
  const plainBuf = await window.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, arrayBuffer);
  const blob = new Blob([plainBuf], { type: 'image/jpeg' });
  return {
    blob,
    url: URL.createObjectURL(blob),
  };
};

const getSafeCanvasDimensions = (origWidth, origHeight, maxDim) => {
  let width = origWidth;
  let height = origHeight;
  if (width > maxDim || height > maxDim) {
    if (width > height) {
      height = Math.round((height * maxDim) / width);
      width = maxDim;
    } else {
      width = Math.round((width * maxDim) / height);
      height = maxDim;
    }
  }
  const maxSafariPixels = 16000000;
  if (width * height > maxSafariPixels) {
    const scale = Math.sqrt(maxSafariPixels / (width * height));
    width = Math.floor(width * scale);
    height = Math.floor(height * scale);
  }
  return { width: Math.max(1, width), height: Math.max(1, height) };
};

export const compressImageToBase64 = (file) =>
  new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const { width, height } = getSafeCanvasDimensions(
          img.naturalWidth || img.width,
          img.naturalHeight || img.height,
          1200
        );
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas context unavailable');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        canvas.width = 0;
        canvas.height = 0;
        URL.revokeObjectURL(objectUrl);
        resolve({
          base64: dataUrl.split(',')[1],
          mimeType: 'image/jpeg',
        });
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not read image file. Please choose a valid photo.'));
    };
    img.src = objectUrl;
  });

export const compressImageToBuffer = (file) =>
  new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const { width, height } = getSafeCanvasDimensions(
          img.naturalWidth || img.width,
          img.naturalHeight || img.height,
          1600
        );
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas context unavailable');
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          async (blob) => {
            canvas.width = 0;
            canvas.height = 0;
            URL.revokeObjectURL(objectUrl);
            if (!blob || blob.size === 0) {
              return reject(new Error('Image compression failed on this device'));
            }
            try {
              const buffer = await blob.arrayBuffer();
              const previewUrl = URL.createObjectURL(blob);
              resolve({ buffer, previewUrl });
            } catch (readErr) {
              reject(readErr);
            }
          },
          'image/jpeg',
          0.84
        );
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not read image file. Please choose a valid photo.'));
    };
    img.src = objectUrl;
  });

export const normalizeRecipeList = (val) => {
  if (Array.isArray(val)) {
    return val.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  if (typeof val === 'string') {
    return val
      .split(/\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
};

export const parseExtractedRecipeJson = (data) => {
  if (!data) return null;
  if (typeof data.recipe === 'object' && data.recipe !== null) {
    return data.recipe;
  }
  if (typeof data === 'object' && (data.title || data.ingredients || data.steps)) {
    return data;
  }
  const candidates = [data.recipe, data.reply].filter((v) => typeof v === 'string');
  for (const raw of candidates) {
    const cleaned = raw
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      const parsed = JSON.parse(cleaned);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      const braceMatch = cleaned.match(/\{[\s\S]*\}/);
      if (braceMatch) {
        try {
          const parsed = JSON.parse(braceMatch[0]);
          if (parsed && typeof parsed === 'object') return parsed;
        } catch {
          // continue
        }
      }
    }
  }
  return null;
};

export const isValidWebAuthnRpId = (hostname) => {
  if (!hostname) return false;
  if (hostname === 'localhost') return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return false;
  if (hostname.includes(':') || hostname.startsWith('[')) return false;
  return hostname.includes('.');
};