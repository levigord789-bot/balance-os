import React, { useState, useEffect, useMemo, useRef } from 'react';
import { supabase } from '../supabaseClient';
import {
  Lock,
  Eye,
  EyeOff,
  Smartphone,
  ChevronRight,
  ChevronLeft,
  ImagePlus,
  X,
  Share2,
  Trash2,
  Loader2,
  Check,
  Copy,
} from 'lucide-react';
import {
  VAULT_CATEGORIES,
  bufToBase64,
  base64ToBuf,
  deriveVaultKey,
  encryptJsonWithKey,
  decryptJsonWithKey,
  encryptBytesWithKey,
  decryptBytesToBlobAndUrl,
  compressImageToBuffer,
} from '../utils/balanceHelpers';

export default function VaultSection({
  session,
  darkMode,
  cardBg,
  subText,
  vaultRows,
  setVaultRows,
  vaultKey,
  setVaultKey,
  lockVaultImmediately,
  registeredDevices,
  setShowDevicesModal,
  setDeviceStatusMsg,
  activeHouseholdId,
}) {
  const lockoutStorageKey = `balanceos_vault_lockout_${session?.user?.id || 'default'}`;

  const readStoredLockout = () => {
    try {
      const raw = localStorage.getItem(lockoutStorageKey);
      if (!raw) return { attempts: 0, lockedUntil: 0 };
      const parsed = JSON.parse(raw);
      return {
        attempts: Number(parsed?.attempts) || 0,
        lockedUntil: Number(parsed?.lockedUntil) || 0,
      };
    } catch {
      return { attempts: 0, lockedUntil: 0 };
    }
  };

  const writeStoredLockout = (attempts, lockedUntil) => {
    try {
      if (!attempts && !lockedUntil) {
        localStorage.removeItem(lockoutStorageKey);
      } else {
        localStorage.setItem(lockoutStorageKey, JSON.stringify({ attempts, lockedUntil }));
      }
    } catch {
      // ignore storage errors
    }
  };

  const [vaultPassInput, setVaultPassInput] = useState('');
  const [vaultConfirmInput, setVaultConfirmInput] = useState('');
  const [showVaultPass, setShowVaultPass] = useState(false);
  const [vaultUnlocking, setVaultUnlocking] = useState(false);
  const [vaultError, setVaultError] = useState('');
  const [vaultAttempts, setVaultAttempts] = useState(() => readStoredLockout().attempts);
  const [vaultLockedUntil, setVaultLockedUntil] = useState(() => readStoredLockout().lockedUntil);
  const [lockoutSecondsLeft, setLockoutSecondsLeft] = useState(0);
  const [showVaultResetConfirm, setShowVaultResetConfirm] = useState(false);
  const [vaultResetText, setVaultResetText] = useState('');

  const [selectedVaultCategory, setSelectedVaultCategory] = useState(null);
  const [activeVaultItemId, setActiveVaultItemId] = useState(null);
  const [decryptedVaultView, setDecryptedVaultView] = useState(null);
  const [decryptingVaultItem, setDecryptingVaultItem] = useState(false);
  const [copiedVaultField, setCopiedVaultField] = useState(false);
  const [confirmDeleteVaultId, setConfirmDeleteVaultId] = useState(null);

  // Add Vault Item Form State
  const [showAddVaultItem, setShowAddVaultItem] = useState(false);
  const [newVaultCategory, setNewVaultCategory] = useState('Credit Cards');
  const [newVaultTitle, setNewVaultTitle] = useState('');
  const [newVaultNumber, setNewVaultNumber] = useState('');
  const [newVaultNotes, setNewVaultNotes] = useState('');
  const [newVaultDraftPhotos, setNewVaultDraftPhotos] = useState([]);
  const [compressingPhotos, setCompressingPhotos] = useState(false);
  const [savingVaultItem, setSavingVaultItem] = useState(false);
  const [addingExtraPhoto, setAddingExtraPhoto] = useState(false);

  const vaultPhotoInputRef = useRef(null);
  const vaultExtraPhotoInputRef = useRef(null);
  const openReqIdRef = useRef(0);
  const lockGenRef = useRef(0);
  const copyTimerRef = useRef(null);
  const lastCopiedSecretRef = useRef('');

  const revokePhotoList = (list) => {
    if (!Array.isArray(list)) return;
    list.forEach((p) => {
      if (p?.url) {
        try {
          URL.revokeObjectURL(p.url);
        } catch {
          // ignore
        }
      }
    });
  };

  const revokeDraftList = (list) => {
    if (!Array.isArray(list)) return;
    list.forEach((p) => {
      if (p?.previewUrl && p.previewUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(p.previewUrl);
        } catch {
          // ignore
        }
      }
    });
  };

  const clearCopiedClipboardIfUnchanged = async () => {
    const secret = lastCopiedSecretRef.current;
    lastCopiedSecretRef.current = '';
    if (!secret || !navigator.clipboard?.writeText) return;
    try {
      if (navigator.clipboard.readText) {
        const currentClip = await navigator.clipboard.readText();
        if (currentClip !== secret) return;
      }
      await navigator.clipboard.writeText('');
    } catch {
      // Clipboard read/write may be restricted when tab is unfocused
    }
  };

  const clearSensitiveVaultUiState = () => {
    openReqIdRef.current += 1;
    lockGenRef.current += 1;
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    clearCopiedClipboardIfUnchanged();
    setDecryptedVaultView((prev) => {
      revokePhotoList(prev?.photoUrls);
      return null;
    });
    setNewVaultDraftPhotos((prev) => {
      revokeDraftList(prev);
      return [];
    });
    setVaultPassInput('');
    setVaultConfirmInput('');
    setShowVaultPass(false);
    setNewVaultCategory('Credit Cards');
    setNewVaultTitle('');
    setNewVaultNumber('');
    setNewVaultNotes('');
    setSelectedVaultCategory(null);
    setActiveVaultItemId(null);
    setShowAddVaultItem(false);
    setConfirmDeleteVaultId(null);
    setCopiedVaultField(false);
    setShowVaultResetConfirm(false);
    setVaultResetText('');
  };

  useEffect(() => {
    if (!vaultLockedUntil || Date.now() >= vaultLockedUntil) {
      setLockoutSecondsLeft(0);
      if (vaultLockedUntil) {
        setVaultLockedUntil(0);
        writeStoredLockout(0, 0);
      }
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((vaultLockedUntil - Date.now()) / 1000));
      setLockoutSecondsLeft(rem);
      if (rem === 0) {
        setVaultLockedUntil(0);
        writeStoredLockout(0, 0);
        setVaultError('');
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [vaultLockedUntil]);

  useEffect(() => {
    if (!vaultKey) {
      clearSensitiveVaultUiState();
    }
  }, [vaultKey]);

  useEffect(() => {
    return () => {
      clearSensitiveVaultUiState();
    };
  }, []);

  const vaultConfigRow = useMemo(
    () => vaultRows.find((r) => r.category === '__CONFIG__'),
    [vaultRows]
  );

  const vaultRecords = useMemo(
    () => vaultRows.filter((r) => r.category && !r.category.startsWith('__')),
    [vaultRows]
  );

  const handleLockNow = () => {
    clearSensitiveVaultUiState();
    lockVaultImmediately();
  };

  const handleSetupVaultPasscode = async (e) => {
    e.preventDefault();
    if (vaultUnlocking) return;
    setVaultError('');
    if (vaultPassInput.length < 8) {
      setVaultError('Choose a passcode of at least 8 characters (passphrase or longer PIN).');
      return;
    }
    if (vaultPassInput !== vaultConfirmInput) {
      setVaultError('Passcodes do not match.');
      return;
    }
    setVaultUnlocking(true);
    try {
      const salt = window.crypto.getRandomValues(new Uint8Array(16));
      const key = await deriveVaultKey(vaultPassInput, salt);
      const encrypted = await encryptJsonWithKey(key, { check: 'VAULT_VERIFIED' });
      const payload = {
        user_id: session.user.id,
        category: '__CONFIG__',
        title: 'Vault Config',
        encrypted_payload: {
          salt: bufToBase64(salt),
          iv: encrypted.iv,
          data: encrypted.data,
        },
        photos: [],
      };
      if (activeHouseholdId) payload.household_id = activeHouseholdId;

      let { data, error } = await supabase.from('vault_items').insert(payload).select();
      if (error && error.code === '42703') {
        const { household_id: _omit, ...fallbackPayload } = payload;
        const retry = await supabase.from('vault_items').insert(fallbackPayload).select();
        data = retry.data;
        error = retry.error;
      }
      if (error) throw error;
      if (data?.length) {
        setVaultRows((prev) => (prev.some((r) => r.id === data[0].id) ? prev : [...prev, ...data]));
      }
      setVaultKey(key);
      setVaultPassInput('');
      setVaultConfirmInput('');
    } catch (err) {
      setVaultError(err.message || 'Could not initialize Vault.');
    } finally {
      setVaultUnlocking(false);
    }
  };

  const handleUnlockVault = async (e) => {
    e.preventDefault();
    if (!vaultConfigRow || vaultUnlocking) return;
    const stored = readStoredLockout();
    const activeLockedUntil = Math.max(vaultLockedUntil, stored.lockedUntil);
    if (Date.now() < activeLockedUntil) {
      setVaultLockedUntil(activeLockedUntil);
      const rem = Math.max(1, Math.ceil((activeLockedUntil - Date.now()) / 1000));
      setVaultError(`Too many wrong attempts. Locked for ${rem}s.`);
      return;
    }
    setVaultError('');
    setVaultUnlocking(true);
    try {
      const cfg = vaultConfigRow.encrypted_payload;
      const salt = base64ToBuf(cfg.salt);
      const key = await deriveVaultKey(vaultPassInput, salt);
      const decoded = await decryptJsonWithKey(key, { iv: cfg.iv, data: cfg.data });
      if (decoded?.check !== 'VAULT_VERIFIED') throw new Error('Invalid passcode');
      setVaultKey(key);
      setVaultPassInput('');
      setVaultAttempts(0);
      setVaultLockedUntil(0);
      writeStoredLockout(0, 0);
    } catch (err) {
      const isWrongPasscode =
        err?.name === 'OperationError' ||
        err?.message === 'Invalid passcode' ||
        err?.name === 'SyntaxError';
      if (!isWrongPasscode) {
        setVaultError(err?.message || 'Could not unlock Vault. Please try again.');
        return;
      }
      const nextAttempts = Math.max(vaultAttempts, stored.attempts) + 1;
      if (nextAttempts >= 5) {
        const until = Date.now() + 60000;
        setVaultLockedUntil(until);
        setVaultAttempts(0);
        writeStoredLockout(0, until);
        setVaultError('Too many wrong attempts. Locked for 60s.');
      } else {
        setVaultAttempts(nextAttempts);
        writeStoredLockout(nextAttempts, 0);
        setVaultError('Incorrect passcode.');
      }
    } finally {
      setVaultUnlocking(false);
    }
  };

  const handleResetVaultCompletely = async () => {
    if (vaultResetText.trim().toUpperCase() !== 'RESET' || !session?.user) return;
    try {
      const allowedResetCategories = new Set([
        '__CONFIG__',
        ...VAULT_CATEGORIES.map((c) => c.id),
      ]);

      let query = supabase.from('vault_items').select('id, category, photos');
      query = activeHouseholdId
        ? query.eq('household_id', activeHouseholdId)
        : query.eq('user_id', session.user.id);

      let { data: freshRows, error: fetchErr } = await query;
      if (fetchErr && fetchErr.code === '42703' && activeHouseholdId) {
        const retry = await supabase
          .from('vault_items')
          .select('id, category, photos')
          .eq('user_id', session.user.id);
        freshRows = retry.data;
        fetchErr = retry.error;
      }
      if (fetchErr) throw fetchErr;

      const sourceRows = Array.isArray(freshRows) ? freshRows : vaultRows;
      const rowsToClear = sourceRows.filter((r) => allowedResetCategories.has(r.category));
      const allPaths = rowsToClear.flatMap((r) =>
        Array.isArray(r.photos) ? r.photos.map((p) => p.path).filter(Boolean) : []
      );
      const idsToDelete = rowsToClear.map((r) => r.id).filter(Boolean);

      if (idsToDelete.length > 0) {
        let delQuery = supabase.from('vault_items').delete().in('id', idsToDelete);
        delQuery = activeHouseholdId
          ? delQuery.eq('household_id', activeHouseholdId)
          : delQuery.eq('user_id', session.user.id);

        let { error: delErr } = await delQuery;
        if (delErr && delErr.code === '42703' && activeHouseholdId) {
          const retryDel = await supabase
            .from('vault_items')
            .delete()
            .in('id', idsToDelete)
            .eq('user_id', session.user.id);
          delErr = retryDel.error;
        }
        if (delErr) throw delErr;
      }

      if (allPaths.length > 0) {
        await supabase.storage.from('vault-files').remove(allPaths).catch(() => {});
      }

      setVaultRows((prev) => prev.filter((r) => !allowedResetCategories.has(r.category)));
      writeStoredLockout(0, 0);
      setVaultAttempts(0);
      setVaultLockedUntil(0);
      handleLockNow();
    } catch (err) {
      setVaultError(err.message || 'Could not reset Vault.');
    }
  };

  const handlePickVaultDraftPhotos = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length || compressingPhotos || !vaultKey) return;
    const startGen = lockGenRef.current;
    setCompressingPhotos(true);
    setVaultError('');
    try {
      const baseCount = newVaultDraftPhotos.length;
      for (let idx = 0; idx < files.length; idx++) {
        const { buffer, previewUrl } = await compressImageToBuffer(files[idx]);
        if (lockGenRef.current !== startGen) {
          if (previewUrl?.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
          return;
        }
        const totalIndex = baseCount + idx;
        const defaultLabel =
          totalIndex === 0 ? 'Front' : totalIndex === 1 ? 'Back' : `Photo ${totalIndex + 1}`;
        const draftEntry = {
          id: crypto.randomUUID(),
          label: defaultLabel,
          buffer,
          previewUrl,
        };
        setNewVaultDraftPhotos((prev) => [...prev, draftEntry]);
      }
    } catch (err) {
      if (lockGenRef.current === startGen) {
        setVaultError(err.message || 'Could not process one or more photos.');
      }
    } finally {
      if (lockGenRef.current === startGen) {
        setCompressingPhotos(false);
      }
    }
  };

  const handleSaveVaultItem = async (e) => {
    e.preventDefault();
    if (!vaultKey || !newVaultTitle.trim() || savingVaultItem) return;
    const startGen = lockGenRef.current;
    setSavingVaultItem(true);
    setVaultError('');
    const uploadedPaths = [];
    try {
      const itemId = crypto.randomUUID();
      const uploadedPhotos = [];

      for (const draft of newVaultDraftPhotos) {
        if (lockGenRef.current !== startGen) throw new Error('Vault locked during upload');
        const { iv, blob } = await encryptBytesWithKey(vaultKey, draft.buffer);
        const path = `${session.user.id}/${itemId}/${draft.id}.enc`;
        const { error: upErr } = await supabase.storage
          .from('vault-files')
          .upload(path, blob, { contentType: 'application/octet-stream' });
        if (upErr) throw upErr;
        uploadedPaths.push(path);
        uploadedPhotos.push({
          path,
          iv,
          label: draft.label.trim() || 'Photo',
        });
      }

      if (lockGenRef.current !== startGen) throw new Error('Vault locked during save');

      const encryptedPayload = await encryptJsonWithKey(vaultKey, {
        number: newVaultNumber.trim(),
        notes: newVaultNotes.trim(),
      });

      const insertPayload = {
        id: itemId,
        user_id: session.user.id,
        category: newVaultCategory,
        title: newVaultTitle.trim(),
        encrypted_payload: encryptedPayload,
        photos: uploadedPhotos,
      };
      if (activeHouseholdId) insertPayload.household_id = activeHouseholdId;

      let { data, error } = await supabase
        .from('vault_items')
        .insert(insertPayload)
        .select();

      if (error && error.code === '42703') {
        const { household_id: _omit, ...fallbackInsert } = insertPayload;
        const retry = await supabase.from('vault_items').insert(fallbackInsert).select();
        data = retry.data;
        error = retry.error;
      }

      if (error) throw error;
      if (data?.length) {
        setVaultRows((prev) => (prev.some((r) => r.id === data[0].id) ? prev : [data[0], ...prev]));
      }

      if (lockGenRef.current === startGen) {
        revokeDraftList(newVaultDraftPhotos);
        setNewVaultTitle('');
        setNewVaultNumber('');
        setNewVaultNotes('');
        setNewVaultDraftPhotos([]);
        setShowAddVaultItem(false);
      }
    } catch (err) {
      if (uploadedPaths.length > 0) {
        await supabase.storage.from('vault-files').remove(uploadedPaths).catch(() => {});
      }
      if (lockGenRef.current === startGen) {
        setVaultError(err.message || 'Could not encrypt & save item.');
      }
    } finally {
      if (lockGenRef.current === startGen) {
        setSavingVaultItem(false);
      }
    }
  };

  const openVaultItem = async (item) => {
    if (!vaultKey) return;
    const reqId = ++openReqIdRef.current;
    const startGen = lockGenRef.current;
    setActiveVaultItemId(item.id);
    setConfirmDeleteVaultId(null);
    setCopiedVaultField(false);
    setDecryptingVaultItem(true);
    setVaultError('');
    setDecryptedVaultView((prev) => {
      revokePhotoList(prev?.photoUrls);
      return null;
    });

    const createdUrls = [];
    try {
      const textData = await decryptJsonWithKey(vaultKey, item.encrypted_payload);
      if (openReqIdRef.current !== reqId || lockGenRef.current !== startGen) return;

      const photoUrls = [];
      const photosMeta = Array.isArray(item.photos) ? item.photos : [];
      let downloadFailedCount = 0;

      for (const p of photosMeta) {
        if (openReqIdRef.current !== reqId || lockGenRef.current !== startGen) {
          revokePhotoList(createdUrls);
          return;
        }
        const { data: fileBlob, error: dlErr } = await supabase.storage
          .from('vault-files')
          .download(p.path);
        if (openReqIdRef.current !== reqId || lockGenRef.current !== startGen) {
          revokePhotoList(createdUrls);
          return;
        }
        if (dlErr || !fileBlob) {
          downloadFailedCount += 1;
          continue;
        }
        const buf = await fileBlob.arrayBuffer();
        if (openReqIdRef.current !== reqId || lockGenRef.current !== startGen) {
          revokePhotoList(createdUrls);
          return;
        }
        const { blob, url } = await decryptBytesToBlobAndUrl(vaultKey, buf, p.iv);
        if (openReqIdRef.current !== reqId || lockGenRef.current !== startGen) {
          URL.revokeObjectURL(url);
          revokePhotoList(createdUrls);
          return;
        }
        const entry = { label: p.label || 'Photo', url, blob };
        createdUrls.push(entry);
        photoUrls.push(entry);
      }

      if (openReqIdRef.current !== reqId || lockGenRef.current !== startGen) {
        revokePhotoList(createdUrls);
        return;
      }

      if (downloadFailedCount > 0) {
        setVaultError(
          `Network error: ${downloadFailedCount} photo${
            downloadFailedCount > 1 ? 's' : ''
          } could not be downloaded.`
        );
      }

      setDecryptedVaultView({
        number: textData?.number || '',
        notes: textData?.notes || '',
        photoUrls,
      });
    } catch (err) {
      revokePhotoList(createdUrls);
      if (openReqIdRef.current === reqId && lockGenRef.current === startGen) {
        setVaultError(err?.message || 'Could not decrypt item.');
      }
    } finally {
      if (openReqIdRef.current === reqId && lockGenRef.current === startGen) {
        setDecryptingVaultItem(false);
      }
    }
  };

  const handleAttachMorePhotosToItem = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    const targetItem = vaultRecords.find((r) => r.id === activeVaultItemId);
    if (!files.length || !vaultKey || !targetItem || addingExtraPhoto) return;

    const targetItemId = targetItem.id;
    const startGen = lockGenRef.current;
    setAddingExtraPhoto(true);
    setVaultError('');
    const uploadedPaths = [];
    const addedMeta = [];
    const newUrls = [];

    try {
      const baseCount = Array.isArray(targetItem.photos) ? targetItem.photos.length : 0;

      for (let idx = 0; idx < files.length; idx++) {
        if (lockGenRef.current !== startGen) throw new Error('Vault locked during upload');
        const { buffer } = await compressImageToBuffer(files[idx]);
        if (lockGenRef.current !== startGen) throw new Error('Vault locked during upload');

        const { iv, blob } = await encryptBytesWithKey(vaultKey, buffer);
        const photoId = crypto.randomUUID();
        const path = `${session.user.id}/${targetItemId}/${photoId}.enc`;
        const totalIndex = baseCount + idx;
        const label =
          totalIndex === 0 ? 'Front' : totalIndex === 1 ? 'Back' : `Photo ${totalIndex + 1}`;

        const { error: upErr } = await supabase.storage
          .from('vault-files')
          .upload(path, blob, { contentType: 'application/octet-stream' });
        if (upErr) throw upErr;
        uploadedPaths.push(path);

        addedMeta.push({ path, iv, label });

        // buffer is already the compressed unencrypted JPEG ArrayBuffer
        const decBlob = new Blob([buffer], { type: 'image/jpeg' });
        const url = URL.createObjectURL(decBlob);
        newUrls.push({ label, url, blob: decBlob });
      }

      if (lockGenRef.current !== startGen) throw new Error('Vault locked during save');

      let mergedPhotos = null;

      // Try atomic DB append RPC first if available, else fall back to deduplicated merge
      const rpcRes = await supabase.rpc('append_vault_item_photos', {
        p_item_id: targetItemId,
        p_new_photos: addedMeta,
      });

      if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        mergedPhotos = rpcRes.data;
      } else {
        const { data: latestRow, error: readErr } = await supabase
          .from('vault_items')
          .select('photos')
          .eq('id', targetItemId)
          .single();
        if (readErr) throw readErr;

        const existing = Array.isArray(latestRow?.photos) ? latestRow.photos : [];
        const seenPaths = new Set(existing.map((p) => p?.path).filter(Boolean));
        mergedPhotos = [...existing, ...addedMeta.filter((p) => !seenPaths.has(p.path))];

        const { error: updErr } = await supabase
          .from('vault_items')
          .update({ photos: mergedPhotos })
          .eq('id', targetItemId);
        if (updErr) throw updErr;
      }

      setVaultRows((prev) =>
        prev.map((r) => (r.id === targetItemId ? { ...r, photos: mergedPhotos } : r))
      );

      if (lockGenRef.current === startGen && activeVaultItemId === targetItemId) {
        setDecryptedVaultView((prev) =>
          prev ? { ...prev, photoUrls: [...prev.photoUrls, ...newUrls] } : prev
        );
      } else {
        revokePhotoList(newUrls);
      }
    } catch (err) {
      revokePhotoList(newUrls);
      if (uploadedPaths.length > 0) {
        await supabase.storage.from('vault-files').remove(uploadedPaths).catch(() => {});
      }
      if (lockGenRef.current === startGen) {
        setVaultError(err.message || 'Could not attach additional photos.');
      }
    } finally {
      if (lockGenRef.current === startGen) {
        setAddingExtraPhoto(false);
      }
    }
  };

  const handleDeleteVaultItem = async (item) => {
    const paths = Array.isArray(item.photos) ? item.photos.map((p) => p.path).filter(Boolean) : [];
    const { error } = await supabase.from('vault_items').delete().eq('id', item.id);
    if (!error) {
      if (paths.length > 0) {
        await supabase.storage.from('vault-files').remove(paths).catch(() => {});
      }
      openReqIdRef.current += 1;
      setVaultRows((prev) => prev.filter((r) => r.id !== item.id));
      setDecryptedVaultView((prev) => {
        revokePhotoList(prev?.photoUrls);
        return null;
      });
      setActiveVaultItemId(null);
      setConfirmDeleteVaultId(null);
    } else {
      setVaultError(error.message || 'Could not delete item.');
    }
  };

  const handleCopyVaultNumber = async (text) => {
    if (!text) return;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }

    if (!copied) {
      setVaultError('Could not copy to clipboard on this browser.');
      return;
    }

    lastCopiedSecretRef.current = text;
    setCopiedVaultField(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedVaultField(false);
      copyTimerRef.current = null;
      clearCopiedClipboardIfUnchanged();
    }, 30000);
  };

  const handleShareVaultPhotos = async (photosList, itemTitle, fallbackText = '') => {
    try {
      if (Array.isArray(photosList) && photosList.length > 0) {
        const cleanTitle = (itemTitle || 'Document').replace(/[^a-z0-9_-]/gi, '_');
        const files = photosList
          .filter((p) => p?.blob)
          .map((p, idx) => {
            const cleanLabel = (p.label || `Photo_${idx + 1}`).replace(/[^a-z0-9_-]/gi, '_');
            return new File([p.blob], `${cleanTitle}_${cleanLabel}.jpg`, {
              type: 'image/jpeg',
            });
          });

        if (files.length > 0 && navigator.canShare && navigator.canShare({ files })) {
          await navigator.share({
            files,
            title: itemTitle || 'Vault Document',
          });
          return;
        }

        files.forEach((file, idx) => {
          setTimeout(() => {
            const dlUrl = URL.createObjectURL(file);
            const a = document.createElement('a');
            a.href = dlUrl;
            a.download = file.name;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(dlUrl), 5000);
          }, idx * 350);
        });
        return;
      }

      if (fallbackText) {
        if (navigator.share) {
          await navigator.share({ title: itemTitle || 'Vault Details', text: fallbackText });
        } else {
          await handleCopyVaultNumber(fallbackText);
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setVaultError(err.message || 'Could not share item.');
      }
    }
  };

  const activeVaultItemObj = vaultRecords.find((r) => r.id === activeVaultItemId);
  const visibleVaultItems = vaultRecords.filter((r) => r.category === selectedVaultCategory);

  const renderAddVaultForm = () => (
    <form onSubmit={handleSaveVaultItem} className={`border rounded-3xl p-5 space-y-3 ${cardBg}`}>
      {vaultError && (
        <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 p-2.5 rounded-xl">
          {vaultError}
        </p>
      )}

      <div className="grid grid-cols-2 gap-2">
        <select
          value={newVaultCategory}
          onChange={(e) => setNewVaultCategory(e.target.value)}
          className={`rounded-xl px-3 py-2 text-xs font-semibold border ${
            darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'
          }`}
        >
          {VAULT_CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.id}
            </option>
          ))}
        </select>

        <input
          type="text"
          required
          placeholder="Name (e.g. Levi's Card)"
          value={newVaultTitle}
          onChange={(e) => setNewVaultTitle(e.target.value)}
          className={`rounded-xl px-3 py-2 text-xs font-semibold border ${
            darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'
          }`}
        />
      </div>

      <input
        type="text"
        placeholder="ID / Card / Policy number (optional, one-tap copy)"
        value={newVaultNumber}
        onChange={(e) => setNewVaultNumber(e.target.value)}
        className={`w-full rounded-xl px-3 py-2 text-xs border ${
          darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'
        }`}
      />

      <textarea
        rows={2}
        placeholder="Extra details (e.g. Exp 08/29, CVV, insurer phone)..."
        value={newVaultNotes}
        onChange={(e) => setNewVaultNotes(e.target.value)}
        className={`w-full rounded-xl px-3 py-2 text-xs border ${
          darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'
        }`}
      />

      <div className="space-y-2">
        <input
          ref={vaultPhotoInputRef}
          type="file"
          accept="image/*"
          multiple
          onChange={handlePickVaultDraftPhotos}
          className="hidden"
        />
        <button
          type="button"
          disabled={compressingPhotos}
          onClick={() => vaultPhotoInputRef.current?.click()}
          className={`w-full py-2.5 px-3 rounded-2xl border border-dashed flex items-center justify-center gap-2 text-xs font-bold ${
            darkMode
              ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
              : 'border-emerald-600/50 bg-emerald-50/70 text-emerald-800'
          }`}
        >
          {compressingPhotos ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Preparing photos...</span>
            </>
          ) : (
            <>
              <ImagePlus className="w-4 h-4" />
              <span>Add Photos (Front, Back, etc.)</span>
            </>
          )}
        </button>

        {newVaultDraftPhotos.length > 0 && (
          <div className="grid grid-cols-2 gap-2">
            {newVaultDraftPhotos.map((p, idx) => (
              <div
                key={p.id}
                className={`rounded-2xl border p-2 space-y-1.5 ${
                  darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'
                }`}
              >
                <img
                  src={p.previewUrl}
                  alt={p.label}
                  className="w-full h-24 object-cover rounded-xl"
                />
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={p.label}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewVaultDraftPhotos((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, label: val } : item))
                      );
                    }}
                    className={`flex-1 min-w-0 rounded-lg px-2 py-1 text-[11px] font-semibold border ${
                      darkMode ? 'bg-zinc-900 border-zinc-700' : 'bg-white border-slate-200'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (p.previewUrl && p.previewUrl.startsWith('blob:')) {
                        URL.revokeObjectURL(p.previewUrl);
                      }
                      setNewVaultDraftPhotos((prev) => prev.filter((_, i) => i !== idx));
                    }}
                    className="p-1 text-slate-400 hover:text-rose-500"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <button
        type="submit"
        disabled={savingVaultItem || compressingPhotos}
        className="w-full bg-emerald-700 hover:bg-emerald-600 text-white font-bold py-2.5 rounded-xl text-sm disabled:opacity-50"
      >
        {savingVaultItem ? 'Encrypting & Uploading...' : 'Encrypt & Save'}
      </button>
    </form>
  );

  // ================= LOCKED VAULT VIEW =================
  if (!vaultKey) {
    return (
      <section className={`border rounded-3xl p-6 space-y-4 ${cardBg}`}>
        <div className="w-12 h-12 rounded-2xl bg-emerald-700 text-white flex items-center justify-center mx-auto">
          <Lock className="w-6 h-6" />
        </div>

        {!vaultConfigRow ? (
          <form onSubmit={handleSetupVaultPasscode} className="space-y-3.5 text-center">
            <div>
              <h2 className="font-bold text-base">Create Vault Passcode</h2>
              <p className={`text-xs mt-1 ${subText}`}>
                Scrambles your IDs, cards, and photos in your browser before saving (min 8
                characters). Keep a written backup—it cannot be recovered if lost.
              </p>
            </div>

            {vaultError && (
              <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 p-2.5 rounded-xl">
                {vaultError}
              </p>
            )}

            <div className="relative">
              <input
                type={showVaultPass ? 'text' : 'password'}
                required
                placeholder="New passcode (min 8 characters)"
                value={vaultPassInput}
                onChange={(e) => setVaultPassInput(e.target.value)}
                className={`w-full rounded-xl px-3.5 py-3 pr-10 text-sm border focus:outline-none focus:border-emerald-500 ${
                  darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowVaultPass((v) => !v)}
                className="absolute right-3 top-3 text-slate-400"
              >
                {showVaultPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <input
              type={showVaultPass ? 'text' : 'password'}
              required
              placeholder="Confirm passcode"
              value={vaultConfirmInput}
              onChange={(e) => setVaultConfirmInput(e.target.value)}
              className={`w-full rounded-xl px-3.5 py-3 text-sm border focus:outline-none focus:border-emerald-500 ${
                darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'
              }`}
            />

            <button
              type="submit"
              disabled={vaultUnlocking}
              className="w-full bg-emerald-700 hover:bg-emerald-600 text-white font-bold py-3 rounded-xl text-sm shadow-md"
            >
              {vaultUnlocking ? 'Encrypting...' : 'Set Passcode & Open'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleUnlockVault} className="space-y-3.5 text-center">
            <div>
              <h2 className="font-bold text-base">Vault Locked</h2>
              <p className={`text-xs mt-1 ${subText}`}>
                Enter your Vault passcode to decrypt your files
              </p>
            </div>

            {(vaultError || lockoutSecondsLeft > 0) && (
              <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 p-2.5 rounded-xl">
                {lockoutSecondsLeft > 0
                  ? `Too many wrong attempts. Locked for ${lockoutSecondsLeft}s.`
                  : vaultError}
              </p>
            )}

            <div className="relative">
              <input
                type={showVaultPass ? 'text' : 'password'}
                required
                disabled={lockoutSecondsLeft > 0}
                placeholder="Passcode"
                value={vaultPassInput}
                onChange={(e) => setVaultPassInput(e.target.value)}
                className={`w-full rounded-xl px-3.5 py-3 pr-10 text-sm border focus:outline-none focus:border-emerald-500 ${
                  darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowVaultPass((v) => !v)}
                className="absolute right-3 top-3 text-slate-400"
              >
                {showVaultPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <button
              type="submit"
              disabled={vaultUnlocking || lockoutSecondsLeft > 0}
              className="w-full bg-emerald-700 hover:bg-emerald-600 text-white font-bold py-3 rounded-xl text-sm shadow-md disabled:opacity-50"
            >
              {lockoutSecondsLeft > 0
                ? `Locked (${lockoutSecondsLeft}s)`
                : vaultUnlocking
                ? 'Decrypting...'
                : 'Unlock Vault'}
            </button>

            {!showVaultResetConfirm ? (
              <button
                type="button"
                onClick={() => setShowVaultResetConfirm(true)}
                className={`text-[11px] font-semibold ${subText} hover:text-rose-500 pt-1`}
              >
                Forgot passcode? Reset Vault
              </button>
            ) : (
              <div className="pt-2 border-t border-slate-200 dark:border-zinc-800 space-y-2 text-left">
                <p className="text-[11px] text-rose-600 font-semibold">
                  Resetting permanently erases all encrypted Vault items. Type RESET to confirm:
                </p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="RESET"
                    value={vaultResetText}
                    onChange={(e) => setVaultResetText(e.target.value)}
                    className={`flex-1 rounded-xl px-3 py-1.5 text-xs border ${
                      darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={handleResetVaultCompletely}
                    className="bg-rose-600 text-white text-xs font-bold px-3 py-1.5 rounded-xl"
                  >
                    Wipe
                  </button>
                </div>
              </div>
            )}
          </form>
        )}
      </section>
    );
  }

  // ================= UNLOCKED VAULT: CATEGORY FOLDERS SCREEN =================
  if (!selectedVaultCategory && !activeVaultItemId) {
    return (
      <>
        <section className={`border rounded-3xl p-5 space-y-3 ${cardBg}`}>
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-bold text-base tracking-tight">Household Vault</h2>
              <p className={`text-[11px] ${subText}`}>End-to-end encrypted • Auto-locks on exit</p>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDeviceStatusMsg('');
                  setShowDevicesModal(true);
                }}
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold ${
                  darkMode ? 'border-zinc-800 hover:bg-zinc-800' : 'border-slate-200 hover:bg-slate-100'
                }`}
                title="Manage approved devices"
              >
                <Smartphone className="w-3.5 h-3.5 text-emerald-700" />
                <span>{registeredDevices.length}/3</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setVaultError('');
                  setShowAddVaultItem((v) => !v);
                }}
                className="bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold px-3 py-1.5 rounded-xl"
              >
                {showAddVaultItem ? 'Close' : '+ Add'}
              </button>

              <button
                type="button"
                onClick={handleLockNow}
                className={`p-1.5 rounded-xl border ${
                  darkMode ? 'border-zinc-800 hover:bg-zinc-800' : 'border-slate-200 hover:bg-slate-100'
                }`}
                title="Lock Vault now"
              >
                <Lock className="w-4 h-4 text-emerald-700" />
              </button>
            </div>
          </div>
        </section>

        {showAddVaultItem && renderAddVaultForm()}

        <div className="space-y-2.5">
          {VAULT_CATEGORIES.map((cat) => {
            const count = vaultRecords.filter((r) => r.category === cat.id).length;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setSelectedVaultCategory(cat.id);
                  setShowAddVaultItem(false);
                  setVaultError('');
                }}
                className={`w-full border rounded-3xl p-4 flex items-center justify-between text-left transition active:scale-[0.99] ${cardBg} hover:border-emerald-500/60`}
              >
                <div>
                  <h3 className="font-bold text-sm">{cat.id}</h3>
                  <p className={`text-[11px] mt-0.5 ${subText}`}>
                    {count} {count === 1 ? 'item' : 'items'} • {cat.desc}
                  </p>
                </div>
                <ChevronRight className={`w-4 h-4 shrink-0 ${subText}`} />
              </button>
            );
          })}
        </div>
      </>
    );
  }

  // ================= UNLOCKED VAULT: CATEGORY ITEMS LIST =================
  if (selectedVaultCategory && !activeVaultItemId) {
    return (
      <>
        <section className={`border rounded-3xl p-5 flex items-center justify-between gap-2 ${cardBg}`}>
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                setSelectedVaultCategory(null);
                setShowAddVaultItem(false);
                setVaultError('');
              }}
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold shrink-0 ${
                darkMode ? 'border-zinc-800 hover:bg-zinc-800' : 'border-slate-200 hover:bg-slate-100'
              }`}
            >
              <ChevronLeft className="w-4 h-4" />
              Back
            </button>
            <div className="truncate">
              <h2 className="font-bold text-base truncate">{selectedVaultCategory}</h2>
              <p className={`text-[11px] ${subText}`}>
                {visibleVaultItems.length} {visibleVaultItems.length === 1 ? 'item' : 'items'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setVaultError('');
                setNewVaultCategory(selectedVaultCategory);
                setShowAddVaultItem((v) => !v);
              }}
              className="bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold px-3 py-1.5 rounded-xl"
            >
              {showAddVaultItem ? 'Close' : '+ Add'}
            </button>

            <button
              type="button"
              onClick={handleLockNow}
              className={`p-2 rounded-xl border ${
                darkMode ? 'border-zinc-800 hover:bg-zinc-800' : 'border-slate-200 hover:bg-slate-100'
              }`}
              title="Lock Vault"
            >
              <Lock className="w-4 h-4 text-emerald-700" />
            </button>
          </div>
        </section>

        {showAddVaultItem && renderAddVaultForm()}

        {visibleVaultItems.length === 0 ? (
          <div className={`border rounded-3xl p-6 text-center text-xs ${cardBg} ${subText}`}>
            No items in {selectedVaultCategory} yet. Tap + Add above.
          </div>
        ) : (
          <div className="space-y-2.5">
            {visibleVaultItems.map((item) => {
              const photoCount = Array.isArray(item.photos) ? item.photos.length : 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openVaultItem(item)}
                  className={`w-full border rounded-3xl p-4 flex items-center justify-between text-left transition active:scale-[0.99] ${cardBg} hover:border-emerald-500/60`}
                >
                  <div className="min-w-0 pr-2">
                    <h3 className="font-bold text-sm truncate">{item.title}</h3>
                    <p className={`text-[11px] mt-0.5 ${subText}`}>
                      {photoCount} {photoCount === 1 ? 'photo' : 'photos'} • Encrypted
                    </p>
                  </div>
                  <ChevronRight className={`w-4 h-4 shrink-0 ${subText}`} />
                </button>
              );
            })}
          </div>
        )}
      </>
    );
  }

  // ================= UNLOCKED VAULT: SINGLE ITEM VIEW =================
  if (activeVaultItemObj) {
    return (
      <section className={`border rounded-3xl p-5 space-y-4 ${cardBg}`}>
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              openReqIdRef.current += 1;
              setDecryptedVaultView((prev) => {
                revokePhotoList(prev?.photoUrls);
                return null;
              });
              setActiveVaultItemId(null);
              setConfirmDeleteVaultId(null);
              setVaultError('');
            }}
            className={`inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold shrink-0 ${
              darkMode ? 'border-zinc-800 hover:bg-zinc-800' : 'border-slate-200 hover:bg-slate-100'
            }`}
          >
            <ChevronLeft className="w-4 h-4" />
            Back
          </button>

          <div className="flex items-center gap-1.5">
            {decryptedVaultView && (
              <button
                type="button"
                onClick={() =>
                  handleShareVaultPhotos(
                    decryptedVaultView.photoUrls,
                    activeVaultItemObj.title,
                    [decryptedVaultView.number, decryptedVaultView.notes].filter(Boolean).join('\n')
                  )
                }
                className="inline-flex items-center gap-1 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white px-2.5 py-1.5 text-xs font-semibold"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share</span>
              </button>
            )}

            <input
              ref={vaultExtraPhotoInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={handleAttachMorePhotosToItem}
              className="hidden"
            />
            <button
              type="button"
              disabled={addingExtraPhoto}
              onClick={() => vaultExtraPhotoInputRef.current?.click()}
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold ${
                darkMode ? 'border-zinc-800 hover:bg-zinc-800' : 'border-slate-200 hover:bg-slate-100'
              }`}
            >
              <ImagePlus className="w-3.5 h-3.5 text-emerald-700" />
              <span>{addingExtraPhoto ? 'Adding...' : '+ Photo'}</span>
            </button>

            {confirmDeleteVaultId === activeVaultItemObj.id ? (
              <button
                type="button"
                onClick={() => handleDeleteVaultItem(activeVaultItemObj)}
                className="rounded-xl bg-rose-600 text-white px-2.5 py-1.5 text-xs font-semibold"
              >
                Confirm Delete
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDeleteVaultId(activeVaultItemObj.id)}
                className={`p-1.5 rounded-xl border text-slate-400 hover:text-rose-500 ${
                  darkMode ? 'border-zinc-800' : 'border-slate-200'
                }`}
                title="Delete item"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={handleLockNow}
              className={`p-1.5 rounded-xl border ${
                darkMode ? 'border-zinc-800 hover:bg-zinc-800' : 'border-slate-200 hover:bg-slate-100'
              }`}
              title="Lock Vault"
            >
              <Lock className="w-4 h-4 text-emerald-700" />
            </button>
          </div>
        </div>

        {vaultError && (
          <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 p-2.5 rounded-xl">
            {vaultError}
          </p>
        )}

        <div>
          <span className="inline-block text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 mb-1">
            {activeVaultItemObj.category}
          </span>
          <h2 className="font-bold text-lg">{activeVaultItemObj.title}</h2>
        </div>

        {decryptingVaultItem ? (
          <div className={`py-8 flex items-center justify-center gap-2 text-xs ${subText}`}>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Decrypting...</span>
          </div>
        ) : (
          decryptedVaultView && (
            <div className="space-y-4">
              {decryptedVaultView.number && (
                <div
                  className={`rounded-2xl border p-3.5 flex items-center justify-between gap-2 ${
                    darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200/80'
                  }`}
                >
                  <div className="min-w-0">
                    <p className={`text-[10px] font-semibold uppercase ${subText}`}>Number</p>
                    <p className="font-mono font-bold text-sm truncate">
                      {decryptedVaultView.number}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopyVaultNumber(decryptedVaultView.number)}
                    className="inline-flex items-center gap-1 rounded-xl bg-emerald-700 text-white px-3 py-1.5 text-xs font-semibold shrink-0"
                  >
                    {copiedVaultField ? (
                      <>
                        <Check className="w-3.5 h-3.5" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Copy
                      </>
                    )}
                  </button>
                </div>
              )}

              {decryptedVaultView.notes && (
                <div
                  className={`rounded-2xl border p-3.5 text-xs whitespace-pre-line leading-relaxed ${
                    darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200/80'
                  }`}
                >
                  {decryptedVaultView.notes}
                </div>
              )}

              {decryptedVaultView.photoUrls.length > 0 && (
                <div className="space-y-3">
                  {decryptedVaultView.photoUrls.map((p, i) => (
                    <div key={i} className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <p className={`text-[11px] font-semibold ${subText}`}>{p.label}</p>
                        <button
                          type="button"
                          onClick={() => handleShareVaultPhotos([p], activeVaultItemObj.title)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold ${
                            darkMode
                              ? 'border-zinc-800 hover:bg-zinc-800 text-zinc-200'
                              : 'border-slate-200 hover:bg-slate-100 text-slate-700'
                          }`}
                        >
                          <Share2 className="w-3 h-3 text-emerald-700" />
                          <span>Send Picture</span>
                        </button>
                      </div>
                      <img
                        src={p.url}
                        alt={p.label}
                        className="w-full rounded-2xl border border-slate-200/80 dark:border-zinc-800 object-contain"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        )}
      </section>
    );
  }

  return null;
}