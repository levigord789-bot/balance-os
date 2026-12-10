import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { supabase } from './supabaseClient';
import {
  Home, BarChart3, Sparkles, Plus, Sun, Moon, LogOut,
  CheckCircle2, Clock, TrendingUp, TrendingDown, Send, Trash2, X,
  Wallet, ArrowUpRight, Utensils, ShoppingCart, Zap, Car, ShoppingBag,
  Tag, Pencil, Mic, Square, Calendar, Search,
  Camera, Loader2, Menu, Heart, Check, Download, ChefHat, RotateCcw,
  ChevronDown, ChevronUp, ChevronRight, ChevronLeft, Lock, ShieldCheck,
  KeyRound, AlertCircle
} from 'lucide-react';
import {
  DEFAULT_LOGIN_EMAIL,
  sanitizeAmount,
  formatILS,
  toLocalDateStr,
  formatDisplayDate,
  currentMonthKey,
  getClampedBillDueDay,
  bufToBase64,
  base64ToBuf,
  compressImageToBase64,
  isValidWebAuthnRpId,
} from './utils/balanceHelpers';
import ModernDatePicker from './components/ModernDatePicker';
import VaultSection from './components/VaultSection';
import RecipesSection from './components/RecipesSection';

const CATEGORY_ICONS = {
  Home,
  ShoppingCart,
  Zap,
  Car,
  Utensils,
  ShoppingBag,
  Tag,
};

const upsertById = (list, item, prepend = true) => {
  if (!item || !item.id) return list;
  const idx = list.findIndex((x) => x.id === item.id);
  if (idx >= 0) {
    const next = [...list];
    next[idx] = { ...next[idx], ...item };
    return next;
  }
  return prepend ? [item, ...list] : [...list, item];
};

const getMonogram = (text) => {
  const words = String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return '₪';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
};

const INITIAL_CHAT_MESSAGES = [
  {
    role: 'assistant',
    text: 'Ready. Snap a receipt, speak, or type to log expenses, add shopping items, deduct מעשרות, add bills, or check trends.',
  },
];

export default function App() {
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [syncError, setSyncError] = useState('');

  // Native Browser 3-Device Hardware Passkey Gate
  const [deviceGateChecked, setDeviceGateChecked] = useState(false);
  const [deviceRegistryRow, setDeviceRegistryRow] = useState(null);
  const [passkeyRequired, setPasskeyRequired] = useState(false);
  const [passkeyVerifying, setPasskeyVerifying] = useState(false);
  const [passkeyError, setPasskeyError] = useState('');
  const [showDevicesModal, setShowDevicesModal] = useState(false);
  const [newDeviceName, setNewDeviceName] = useState('');
  const [enrollingDevice, setEnrollingDevice] = useState(false);
  const [deviceStatusMsg, setDeviceStatusMsg] = useState('');

  // Top-level Hub Switcher ('balance' | 'maaser' | 'shopping' | 'recipes' | 'vault')
  const [activePage, setActivePage] = useState('balance');
  const [showNavMenu, setShowNavMenu] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);

  // BalanceOS UI & Data State
  const [darkMode, setDarkMode] = useState(false);
  const [activeTab, setActiveTab] = useState('home');
  const [homeFilter, setHomeFilter] = useState('all'); // 'all' | 'essential' | 'flexible' | 'bills'
  const [homeSearch, setHomeSearch] = useState('');
  const [members, setMembers] = useState([]);
  const [categories, setCategories] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [bills, setBills] = useState([]);
  const [donations, setDonations] = useState([]);
  const [manualMaaserRow, setManualMaaserRow] = useState(null);
  const [manualMaaserEntries, setManualMaaserEntries] = useState([]);
  const [loadingData, setLoadingData] = useState(false);
  const [realtimeReconnectKey, setRealtimeReconnectKey] = useState(0);

  // מעשרות Form & History State
  const [donationRecipient, setDonationRecipient] = useState('');
  const [donationAmount, setDonationAmount] = useState('');
  const [donationDate, setDonationDate] = useState(() => toLocalDateStr(new Date()));
  const [savingDonation, setSavingDonation] = useState(false);
  const [maaserError, setMaaserError] = useState('');
  const [showFullMaaserModal, setShowFullMaaserModal] = useState(false);

  // Manual Ma'aser Obligation State
  const [showManualMaaserModal, setShowManualMaaserModal] = useState(false);
  const [manualMaaserAmount, setManualMaaserAmount] = useState('');
  const [manualMaaserDate, setManualMaaserDate] = useState(() => toLocalDateStr(new Date()));
  const [manualMaaserNote, setManualMaaserNote] = useState('');
  const [savingManualMaaser, setSavingManualMaaser] = useState(false);

  // Maasrot History Date Filter State
  const [maaserFromDate, setMaaserFromDate] = useState('');
  const [maaserToDate, setMaaserToDate] = useState('');

  // Add Entry Modal & Receipt Scanner
  const [showAddModal, setShowAddModal] = useState(false);
  const [txType, setTxType] = useState('expense');
  const [amount, setAmount] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [note, setNote] = useState('');
  const [spentAt, setSpentAt] = useState(() => toLocalDateStr(new Date()));
  const [scanningReceipt, setScanningReceipt] = useState(false);
  const [submittingTx, setSubmittingTx] = useState(false);
  const [deletingTxIds, setDeletingTxIds] = useState({});
  const [scanError, setScanError] = useState('');
  const receiptInputRef = useRef(null);

  // Full Transactions Modal & Date Filters
  const [showFullTxModal, setShowFullTxModal] = useState(false);
  const [txPreset, setTxPreset] = useState('all');
  const [txFromDate, setTxFromDate] = useState('');
  const [txToDate, setTxToDate] = useState('');
  const [txSearch, setTxSearch] = useState('');

  // Manage Categories Modal
  const [showCatModal, setShowCatModal] = useState(false);
  const [editedCats, setEditedCats] = useState([]);
  const [newCatName, setNewCatName] = useState('');
  const [newCatBudget, setNewCatBudget] = useState('');
  const [newCatIcon, setNewCatIcon] = useState('Tag');
  const [newCatEssential, setNewCatEssential] = useState(false);
  const [savingCats, setSavingCats] = useState(false);
  const [catError, setCatError] = useState('');

  // Add Bill Modal & Tap Locks
  const [showBillModal, setShowBillModal] = useState(false);
  const [billTitle, setBillTitle] = useState('');
  const [billAmount, setBillAmount] = useState('');
  const [billDueDay, setBillDueDay] = useState('10');
  const [submittingBill, setSubmittingBill] = useState(false);
  const [togglingBillIds, setTogglingBillIds] = useState({});
  const [deletingBillIds, setDeletingBillIds] = useState({});

  // Insights Trend & Savings Sliders
  const [selectedTrendCatId, setSelectedTrendCatId] = useState('');
  const [cutSliders, setCutSliders] = useState({});

  // Shopping List State
  const [shoppingLists, setShoppingLists] = useState([]);
  const [shoppingItems, setShoppingItems] = useState([]);
  const [selectedListId, setSelectedListId] = useState('');
  const [quickItemInput, setQuickItemInput] = useState('');
  const [newListNameInput, setNewListNameInput] = useState('');
  const [creatingList, setCreatingList] = useState(false);
  const [confirmDeleteListId, setConfirmDeleteListId] = useState(null);
  const [shopMode, setShopMode] = useState(false);
  const [inCartOpen, setInCartOpen] = useState(false);
  const [listDetailOpen, setListDetailOpen] = useState(false);

  // Recipes State
  const [recipes, setRecipes] = useState([]);
  const [selectedRecipeCategory, setSelectedRecipeCategory] = useState(null);
  const [recipeSearch, setRecipeSearch] = useState('');
  const [expandedRecipeId, setExpandedRecipeId] = useState(null);

  // Encrypted Vault Key & Rows (Key held in memory only)
  const [vaultRows, setVaultRows] = useState([]);
  const [vaultKey, setVaultKey] = useState(null);

  // Global Floating AI Bot Widget State (Isolated from Vault)
  const [showFloatingAi, setShowFloatingAi] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [voiceLang, setVoiceLang] = useState('he-IL');
  const recognitionRef = useRef(null);
  const chatImageInputRef = useRef(null);
  const [messages, setMessages] = useState(INITIAL_CHAT_MESSAGES);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // Refs for deduplication, schema caching, and safe async checks
  const checkedGateUserIdRef = useRef(null);
  const checkingGateInFlightRef = useRef(false);
  const initialFetchDoneForUserRef = useRef(null);
  const fetchingInFlightRef = useRef(false);
  const ensuringQuickListRef = useRef(false);
  const tablesWithoutHouseholdIdRef = useRef(new Set());
  const passkeyRequiredRef = useRef(passkeyRequired);
  passkeyRequiredRef.current = passkeyRequired;
  const deviceGateCheckedRef = useRef(deviceGateChecked);
  deviceGateCheckedRef.current = deviceGateChecked;

  const registeredDevices = useMemo(
    () =>
      Array.isArray(deviceRegistryRow?.encrypted_payload?.devices)
        ? deviceRegistryRow.encrypted_payload.devices
        : [],
    [deviceRegistryRow]
  );

  const lockVaultImmediately = useCallback(() => {
    setVaultKey(null);
  }, []);

  const resetAllAppState = useCallback(() => {
    lockVaultImmediately();
    recognitionRef.current?.abort();
    setIsListening(false);
    setMembers([]);
    setCategories([]);
    setTransactions([]);
    setBills([]);
    setDonations([]);
    setManualMaaserRow(null);
    setManualMaaserEntries([]);
    setShoppingLists([]);
    setShoppingItems([]);
    setRecipes([]);
    setVaultRows([]);
    setDeviceRegistryRow(null);
    setPasskeyRequired(false);
    setDeviceGateChecked(false);
    setPasskeyError('');
    setSyncError('');
    setActivePage('balance');
    setActiveTab('home');
    setHomeFilter('all');
    setHomeSearch('');
    setSelectedRecipeCategory(null);
    setExpandedRecipeId(null);
    setListDetailOpen(false);
    setShowFloatingAi(false);
    setShowProfileMenu(false);
    setMessages(INITIAL_CHAT_MESSAGES);
    checkedGateUserIdRef.current = null;
    initialFetchDoneForUserRef.current = null;
  }, [lockVaultImmediately]);

  // Smart Supabase Insert Helper
  const insertWithHouseholdFallback = useCallback(async (table, payload, householdId) => {
    const useHousehold =
      Boolean(householdId) && !tablesWithoutHouseholdIdRef.current.has(table);
    const firstPayload = useHousehold ? { ...payload, household_id: householdId } : { ...payload };

    const res = await supabase.from(table).insert(firstPayload).select().single();
    if (res.error && res.error.code === '42703' && useHousehold) {
      tablesWithoutHouseholdIdRef.current.add(table);
      return supabase.from(table).insert(payload).select().single();
    }
    return res;
  }, []);

  // Auto-lock Vault when switching away from Vault page or hiding tab > 2 min
  useEffect(() => {
    if (activePage !== 'vault' && vaultKey) {
      lockVaultImmediately();
    }
  }, [activePage, vaultKey, lockVaultImmediately]);

  useEffect(() => {
    let hiddenTimer = null;
    const handleVisibility = () => {
      if (document.hidden && vaultKey) {
        hiddenTimer = setTimeout(() => {
          lockVaultImmediately();
        }, 120000);
      } else if (hiddenTimer) {
        clearTimeout(hiddenTimer);
        hiddenTimer = null;
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if (hiddenTimer) clearTimeout(hiddenTimer);
    };
  }, [vaultKey, lockVaultImmediately]);

  // Stop speech recognition if widget closes or component unmounts
  useEffect(() => {
    if (!showFloatingAi && isListening) {
      recognitionRef.current?.abort();
      setIsListening(false);
    }
  }, [showFloatingAi, isListening]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
    };
  }, []);

  const checkDeviceGate = useCallback(async (userId) => {
    if (!userId) {
      setDeviceGateChecked(true);
      return;
    }
    if (checkingGateInFlightRef.current) return;
    checkingGateInFlightRef.current = true;

    try {
      const { data, error } = await supabase
        .from('vault_items')
        .select('*')
        .eq('user_id', userId)
        .eq('category', '__DEVICES__')
        .maybeSingle();

      if (error) {
        const hasLocalCred = Boolean(localStorage.getItem('balanceos_device_cred_id'));
        setPasskeyRequired(!hasLocalCred);
        return;
      }

      setDeviceRegistryRow(data || null);
      const list = Array.isArray(data?.encrypted_payload?.devices)
        ? data.encrypted_payload.devices
        : [];

      const savedCredId = localStorage.getItem('balanceos_device_cred_id');
      const isApprovedDevice =
        Boolean(savedCredId) && list.some((d) => d.id === savedCredId);

      if (list.length > 0 && !isApprovedDevice) {
        setPasskeyRequired(true);
      } else {
        setPasskeyRequired(false);
      }
      checkedGateUserIdRef.current = userId;
    } catch {
      const hasLocalCred = Boolean(localStorage.getItem('balanceos_device_cred_id'));
      setPasskeyRequired(!hasLocalCred);
    } finally {
      checkingGateInFlightRef.current = false;
      setDeviceGateChecked(true);
    }
  }, []);

  // Startup Auth Effect
  useEffect(() => {
    let active = true;

    supabase.auth.getSession().then(async ({ data: { session: initialSession } }) => {
      if (!active) return;
      setSession(initialSession);
      if (initialSession?.user?.id) {
        if (checkedGateUserIdRef.current !== initialSession.user.id) {
          await checkDeviceGate(initialSession.user.id);
        }
      } else {
        setDeviceGateChecked(true);
      }
      if (active) setAuthLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, nextSession) => {
      if (!active) return;

      if (!nextSession) {
        setSession(null);
        resetAllAppState();
        setDeviceGateChecked(true);
        setAuthLoading(false);
        return;
      }

      setSession((prev) => {
        if (prev?.user?.id && prev.user.id !== nextSession.user.id) {
          resetAllAppState();
        }
        return nextSession;
      });

      if (event === 'TOKEN_REFRESHED') {
        return;
      }

      if (checkedGateUserIdRef.current !== nextSession.user.id) {
        setDeviceGateChecked(false);
        await checkDeviceGate(nextSession.user.id);
      }
      if (active) setAuthLoading(false);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [checkDeviceGate, resetAllAppState]);

  // PWA Foreground Resume
  useEffect(() => {
    let lastResumeAt = Date.now();
    const handleResume = async () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastResumeAt < 15000) return;
      lastResumeAt = now;

      try {
        const { data } = await supabase.auth.getSession();
        if (data?.session) {
          const expiresAtMs = (data.session.expires_at || 0) * 1000;
          if (expiresAtMs && expiresAtMs - now < 120000) {
            await supabase.auth.refreshSession();
          }
          setRealtimeReconnectKey((k) => k + 1);
        }
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          reg?.update?.().catch(() => {});
        }
      } catch {
        // Ignore transient resume network hiccups
      }
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
    };
  }, []);

  const ensureQuickList = useCallback(async (userId, currentLists) => {
    const existingQuick = currentLists.filter((l) => l.is_quick);
    if (existingQuick.length > 0) return currentLists;
    if (ensuringQuickListRef.current) return currentLists;

    ensuringQuickListRef.current = true;
    try {
      const { data: freshCheck } = await supabase
        .from('shopping_lists')
        .select('*')
        .eq('is_quick', true)
        .limit(1);
      if (freshCheck?.length) {
        return upsertById(currentLists, freshCheck[0], false);
      }

      const { data, error } = await supabase
        .from('shopping_lists')
        .insert({ user_id: userId, name: 'Quick List', is_quick: true })
        .select();
      if (!error && data?.length) {
        return upsertById(currentLists, data[0], false);
      }
      return currentLists;
    } finally {
      ensuringQuickListRef.current = false;
    }
  }, []);

  const fetchAllData = useCallback(
    async ({ silent = false } = {}) => {
      const userId = session?.user?.id;
      if (!userId || !deviceGateCheckedRef.current || passkeyRequiredRef.current) return;
      if (fetchingInFlightRef.current) return;

      fetchingInFlightRef.current = true;
      if (!silent) setLoadingData(true);

      try {
        const [mRes, cRes, tRes, bRes, dRes, slRes, siRes, recRes, vRes] = await Promise.all([
          supabase.from('household_members').select('*'),
          supabase.from('categories').select('*').order('name'),
          supabase
            .from('transactions')
            .select('*')
            .order('spent_at', { ascending: false })
            .order('created_at', { ascending: false }),
          supabase.from('recurring_bills').select('*').order('due_day', { ascending: true }),
          supabase
            .from('maaser_donations')
            .select('*')
            .order('donated_at', { ascending: false })
            .order('created_at', { ascending: false }),
          supabase.from('shopping_lists').select('*').order('created_at', { ascending: true }),
          supabase.from('shopping_items').select('*').order('created_at', { ascending: true }),
          supabase.from('recipes').select('*').order('created_at', { ascending: false }),
          supabase.from('vault_items').select('*').order('created_at', { ascending: false }),
        ]);

        if (!vRes.error && vRes.data) {
          const devRow = vRes.data.find((r) => r.category === '__DEVICES__');
          setDeviceRegistryRow(devRow || null);
          const list = Array.isArray(devRow?.encrypted_payload?.devices)
            ? devRow.encrypted_payload.devices
            : [];
          const savedCredId = localStorage.getItem('balanceos_device_cred_id');
          if (list.length > 0 && (!savedCredId || !list.some((d) => d.id === savedCredId))) {
            setPasskeyRequired(true);
            return;
          }
          setVaultRows(vRes.data);

          const manualRow = vRes.data.find((r) => r.category === '__MAASER_MANUAL__');
          setManualMaaserRow(manualRow || null);
          const cloudManual = Array.isArray(manualRow?.encrypted_payload?.entries)
            ? manualRow.encrypted_payload.entries
            : [];

          let localLegacy = [];
          try {
            localLegacy = JSON.parse(localStorage.getItem('balanceos_manual_maaser') || '[]');
          } catch {
            localLegacy = [];
          }

          if (Array.isArray(localLegacy) && localLegacy.length > 0) {
            const seenIds = new Set(cloudManual.map((e) => e.id));
            const merged = [...cloudManual, ...localLegacy.filter((e) => !seenIds.has(e.id))];
            setManualMaaserEntries(merged);
            localStorage.removeItem('balanceos_manual_maaser');
            if (manualRow?.id) {
              await supabase
                .from('vault_items')
                .update({ encrypted_payload: { entries: merged } })
                .eq('id', manualRow.id);
            } else {
              const { data: createdManual } = await supabase
                .from('vault_items')
                .insert({
                  user_id: userId,
                  category: '__MAASER_MANUAL__',
                  title: 'Manual Maaser Entries',
                  encrypted_payload: { entries: merged },
                  photos: [],
                })
                .select()
                .single();
              if (createdManual) setManualMaaserRow(createdManual);
            }
          } else {
            setManualMaaserEntries(cloudManual);
          }
        }

        if (mRes.data) setMembers(mRes.data);
        if (cRes.data) {
          setCategories(cRes.data);
          if (cRes.data.length > 0) {
            setCategoryId((prev) =>
              prev && cRes.data.some((c) => c.id === prev) ? prev : cRes.data[0].id
            );
            const utilCat =
              cRes.data.find((c) => c.name.toLowerCase().includes('util')) || cRes.data[0];
            setSelectedTrendCatId((prev) =>
              prev && cRes.data.some((c) => c.id === prev) ? prev : utilCat.id
            );
          }
        }
        if (tRes.data) setTransactions(tRes.data);
        if (bRes.data) setBills(bRes.data);

        if (!dRes.error && dRes.data) {
          setDonations(dRes.data);
        } else {
          try {
            const cached = JSON.parse(localStorage.getItem('balanceos_maaser_donations') || '[]');
            setDonations(cached);
          } catch {
            setDonations([]);
          }
        }

        if (!slRes.error && slRes.data) {
          const listsWithQuick = await ensureQuickList(userId, slRes.data);
          setShoppingLists(listsWithQuick);

          const firstCustom = listsWithQuick.find((l) => !l.is_quick);
          if (firstCustom) {
            setSelectedListId((prev) =>
              prev && listsWithQuick.some((l) => l.id === prev && !l.is_quick)
                ? prev
                : firstCustom.id
            );
          }
        }

        if (!siRes.error && siRes.data) setShoppingItems(siRes.data);
        if (!recRes.error && recRes.data) setRecipes(recRes.data);
      } finally {
        fetchingInFlightRef.current = false;
        if (!silent) setLoadingData(false);
      }
    },
    [session?.user?.id, ensureQuickList]
  );

  // Initial Data Fetch
  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId || !deviceGateChecked || passkeyRequired) return;
    if (initialFetchDoneForUserRef.current === userId) return;
    initialFetchDoneForUserRef.current = userId;
    fetchAllData({ silent: false });
  }, [session?.user?.id, deviceGateChecked, passkeyRequired, fetchAllData]);

  // Incremental Realtime Subscription
  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId || !deviceGateChecked || passkeyRequired) return;

    const applyTableChange = (setter, payload, prepend = true) => {
      if (payload.eventType === 'INSERT' && payload.new) {
        setter((prev) => upsertById(prev, payload.new, prepend));
      } else if (payload.eventType === 'UPDATE' && payload.new) {
        setter((prev) => upsertById(prev, payload.new, prepend));
      } else if (payload.eventType === 'DELETE' && payload.old?.id) {
        setter((prev) => prev.filter((row) => row.id !== payload.old.id));
      }
    };

    const channel = supabase
      .channel(`household-sync-${userId}-${realtimeReconnectKey}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions' }, (p) =>
        applyTableChange(setTransactions, p, true)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'recurring_bills' }, (p) =>
        applyTableChange(setBills, p, false)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'categories' }, (p) =>
        applyTableChange(setCategories, p, false)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'maaser_donations' }, (p) =>
        applyTableChange(setDonations, p, true)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shopping_lists' }, (p) =>
        applyTableChange(setShoppingLists, p, false)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shopping_items' }, (p) =>
        applyTableChange(setShoppingItems, p, false)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'recipes' }, (p) =>
        applyTableChange(setRecipes, p, true)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vault_items' }, (p) => {
        applyTableChange(setVaultRows, p, true);
        if (p.new?.category === '__DEVICES__') {
          setDeviceRegistryRow(p.new);
          const list = Array.isArray(p.new?.encrypted_payload?.devices)
            ? p.new.encrypted_payload.devices
            : [];
          const savedCredId = localStorage.getItem('balanceos_device_cred_id');
          if (list.length > 0 && (!savedCredId || !list.some((d) => d.id === savedCredId))) {
            setPasskeyRequired(true);
          }
        }
        if (p.new?.category === '__MAASER_MANUAL__') {
          setManualMaaserRow(p.new);
          setManualMaaserEntries(
            Array.isArray(p.new?.encrypted_payload?.entries)
              ? p.new.encrypted_payload.entries
              : []
          );
        }
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED' && realtimeReconnectKey > 0) {
          fetchAllData({ silent: true });
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session?.user?.id, deviceGateChecked, passkeyRequired, realtimeReconnectKey, fetchAllData]);

  const myMember = useMemo(
    () => members.find((m) => m.user_id === session?.user?.id) || members[0],
    [members, session?.user?.id]
  );

  const activeHouseholdId = useMemo(
    () =>
      myMember?.household_id ||
      categories[0]?.household_id ||
      transactions[0]?.household_id ||
      null,
    [myMember, categories, transactions]
  );

  // Maasrot Calculations
  const maaserStats = useMemo(() => {
    const validIncomes = transactions.filter(
      (t) => t.type === 'income' && sanitizeAmount(t.amount) > 0
    );
    const totalIncome = validIncomes.reduce((s, t) => s + sanitizeAmount(t.amount), 0);
    const incomeMaaser = Math.round(totalIncome * 0.1 * 100) / 100;
    const manualMaaserTotal = manualMaaserEntries.reduce(
      (s, m) => s + Math.max(0, sanitizeAmount(m.amount)),
      0
    );
    const maaserRequired = Math.round((incomeMaaser + manualMaaserTotal) * 100) / 100;
    const totalGiven = donations.reduce((s, d) => s + Math.max(0, sanitizeAmount(d.amount)), 0);
    const diff = Math.round((maaserRequired - totalGiven) * 100) / 100;

    return {
      totalIncome,
      maaserRequired,
      manualMaaserTotal,
      totalGiven,
      remainingToGive: Math.max(0, diff),
      extraCredit: diff < 0 ? Math.abs(diff) : 0,
    };
  }, [transactions, donations, manualMaaserEntries]);

  const filteredMaaserDonations = useMemo(() => {
    return donations.filter((d) => {
      const dateKey = String(d.donated_at || '').slice(0, 10);
      if (maaserFromDate && dateKey < maaserFromDate) return false;
      if (maaserToDate && dateKey > maaserToDate) return false;
      return true;
    });
  }, [donations, maaserFromDate, maaserToDate]);

  const filteredMaaserGivenTotal = useMemo(
    () => filteredMaaserDonations.reduce((s, d) => s + sanitizeAmount(d.amount), 0),
    [filteredMaaserDonations]
  );

  const handleExportMaaserExcel = () => {
    const escapeCSV = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const headers = ['Date', 'Recipient', 'Amount (ILS)'];
    const rows = donations.map((d) => [
      escapeCSV(String(d.donated_at || '').slice(0, 10)),
      escapeCSV(d.recipient),
      escapeCSV(sanitizeAmount(d.amount)),
    ]);
    const totalRow = [escapeCSV('TOTAL'), escapeCSV(''), escapeCSV(maaserStats.totalGiven)];
    const csvContent =
      '\uFEFF' +
      [headers.map(escapeCSV).join(','), ...rows.map((r) => r.join(',')), totalRow.join(',')].join(
        '\r\n'
      );
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `maasrot-given-${toLocalDateStr(new Date())}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  // Synced Manual Ma'aser Entries
  const persistManualMaaserToCloud = async (nextEntries) => {
    if (!session?.user?.id) return;
    if (manualMaaserRow?.id) {
      const { data, error } = await supabase
        .from('vault_items')
        .update({ encrypted_payload: { entries: nextEntries } })
        .eq('id', manualMaaserRow.id)
        .select()
        .single();
      if (error) throw error;
      if (data) setManualMaaserRow(data);
    } else {
      const { data, error } = await supabase
        .from('vault_items')
        .insert({
          user_id: session.user.id,
          category: '__MAASER_MANUAL__',
          title: 'Manual Maaser Entries',
          encrypted_payload: { entries: nextEntries },
          photos: [],
        })
        .select()
        .single();
      if (error) throw error;
      if (data) setManualMaaserRow(data);
    }
  };

  const handleAddManualMaaser = async (e) => {
    e.preventDefault();
    const cleanAmt = sanitizeAmount(manualMaaserAmount);
    if (cleanAmt <= 0 || savingManualMaaser) return;

    setSavingManualMaaser(true);
    setMaaserError('');
    const previous = manualMaaserEntries;
    const entry = {
      id: crypto.randomUUID(),
      amount: cleanAmt,
      date: manualMaaserDate || toLocalDateStr(new Date()),
      note: manualMaaserNote.trim() || "Manual Ma'aser",
    };
    const next = [entry, ...manualMaaserEntries];
    setManualMaaserEntries(next);
    setManualMaaserAmount('');
    setManualMaaserNote('');
    setShowManualMaaserModal(false);

    try {
      await persistManualMaaserToCloud(next);
    } catch (err) {
      setManualMaaserEntries(previous);
      setMaaserError(`Could not sync manual Ma'aser entry: ${err.message}`);
    } finally {
      setSavingManualMaaser(false);
    }
  };

  const handleDeleteManualMaaser = async (id) => {
    const previous = manualMaaserEntries;
    const next = manualMaaserEntries.filter((m) => m.id !== id);
    setManualMaaserEntries(next);
    setMaaserError('');
    try {
      await persistManualMaaserToCloud(next);
    } catch (err) {
      setManualMaaserEntries(previous);
      setMaaserError(`Could not delete manual Ma'aser entry: ${err.message}`);
    }
  };

  const handleAddDonation = async (e) => {
    e.preventDefault();
    const cleanAmt = sanitizeAmount(donationAmount);
    if (!donationRecipient.trim() || cleanAmt <= 0 || savingDonation) return;

    setSavingDonation(true);
    setMaaserError('');
    const tempId = crypto.randomUUID();
    const payload = {
      id: tempId,
      user_id: session.user.id,
      recipient: donationRecipient.trim(),
      amount: cleanAmt,
      donated_at: donationDate || toLocalDateStr(new Date()),
    };

    const optimisticItem = {
      ...payload,
      created_at: new Date().toISOString(),
    };
    const previousDonations = donations;
    setDonations((prev) => upsertById(prev, optimisticItem, true));
    setDonationRecipient('');
    setDonationAmount('');

    try {
      const { data, error } = await insertWithHouseholdFallback(
        'maaser_donations',
        payload,
        activeHouseholdId
      );

      if (error) {
        setDonations(previousDonations);
        setMaaserError(`Could not save donation to database: ${error.message}`);
      } else if (data) {
        setDonations((prev) => upsertById(prev, data, true));
      }
    } finally {
      setSavingDonation(false);
    }
  };

  const handleDeleteDonation = async (id) => {
    const previous = donations;
    setDonations((prev) => prev.filter((d) => d.id !== id));
    setMaaserError('');

    const { error } = await supabase.from('maaser_donations').delete().eq('id', id);
    if (error) {
      setDonations(previous);
      setMaaserError(`Could not delete donation: ${error.message}`);
    }
  };

  const applyTxPreset = (preset) => {
    setTxPreset(preset);
    const now = new Date();
    if (preset === 'all') {
      setTxFromDate('');
      setTxToDate('');
      return;
    }
    const offset = preset === 'this_month' ? 0 : preset === 'last_month' ? -1 : -2;
    const start = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const end = new Date(now.getFullYear(), now.getMonth() + offset + 1, 0);
    setTxFromDate(toLocalDateStr(start));
    setTxToDate(toLocalDateStr(end));
  };

  const filteredFullTransactions = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return transactions.filter((tx) => {
      const dateKey = String(tx.spent_at || '').slice(0, 10);
      if (txFromDate && dateKey < txFromDate) return false;
      if (txToDate && dateKey > txToDate) return false;
      if (q) {
        const cat = categories.find((c) => c.id === tx.category_id);
        const hay = `${tx.note || ''} ${cat?.name || ''} ${dateKey}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [transactions, categories, txFromDate, txToDate, txSearch]);

  const filteredTxTotals = useMemo(() => {
    const inc = filteredFullTransactions
      .filter((t) => t.type === 'income')
      .reduce((s, t) => s + sanitizeAmount(t.amount), 0);
    const exp = filteredFullTransactions
      .filter((t) => t.type === 'expense')
      .reduce((s, t) => s + sanitizeAmount(t.amount), 0);
    return { inc, exp };
  }, [filteredFullTransactions]);

  const openCategoryManager = () => {
    setCatError('');
    setEditedCats(
      categories.map((c) => ({
        id: c.id,
        name: c.name,
        monthly_budget: sanitizeAmount(c.monthly_budget),
        is_essential: Boolean(c.is_essential),
        icon: c.icon || 'Tag',
      }))
    );
    setShowCatModal(true);
  };

  const handleSaveAllCategories = async (e) => {
    e.preventDefault();
    if (savingCats) return;
    setSavingCats(true);
    setCatError('');
    try {
      const results = await Promise.all(
        editedCats.map((c) =>
          supabase
            .from('categories')
            .update({
              name: c.name.trim() || 'Category',
              monthly_budget: sanitizeAmount(c.monthly_budget),
              is_essential: c.is_essential,
            })
            .eq('id', c.id)
        )
      );
      const firstErr = results.find((r) => r.error)?.error;
      if (firstErr) throw firstErr;
      await fetchAllData({ silent: true });
      setShowCatModal(false);
    } catch (err) {
      setCatError(err.message || 'Could not save categories.');
    } finally {
      setSavingCats(false);
    }
  };

  const handleAddCategory = async () => {
    if (!newCatName.trim() || savingCats) return;
    setSavingCats(true);
    setCatError('');
    try {
      const payload = {
        name: newCatName.trim(),
        monthly_budget: sanitizeAmount(newCatBudget),
        icon: newCatIcon,
        color: '#0B57D0',
        is_essential: newCatEssential,
      };

      const { data, error } = await insertWithHouseholdFallback(
        'categories',
        payload,
        activeHouseholdId
      );
      if (error) throw error;
      if (data) {
        setCategories((prev) => upsertById(prev, data, false));
        setEditedCats((prev) => [
          ...prev,
          {
            id: data.id,
            name: data.name,
            monthly_budget: sanitizeAmount(data.monthly_budget),
            is_essential: Boolean(data.is_essential),
            icon: data.icon || 'Tag',
          },
        ]);
        setNewCatName('');
        setNewCatBudget('');
        setNewCatIcon('Tag');
        setNewCatEssential(false);
      }
    } catch (err) {
      setCatError(err.message || 'Could not add category.');
    } finally {
      setSavingCats(false);
    }
  };

  const handleDeleteCategory = async (id) => {
    setCatError('');
    try {
      const { error: txUnlinkErr } = await supabase
        .from('transactions')
        .update({ category_id: null })
        .eq('category_id', id);
      if (txUnlinkErr) throw txUnlinkErr;

      const { error: billUnlinkErr } = await supabase
        .from('recurring_bills')
        .update({ category_id: null })
        .eq('category_id', id);
      if (billUnlinkErr && billUnlinkErr.code !== '42P01' && billUnlinkErr.code !== '42703') {
        throw billUnlinkErr;
      }

      const { error: delErr } = await supabase.from('categories').delete().eq('id', id);
      if (delErr) throw delErr;

      setTransactions((prev) =>
        prev.map((t) => (t.category_id === id ? { ...t, category_id: null } : t))
      );
      setCategories((prev) => prev.filter((c) => c.id !== id));
      setEditedCats((prev) => prev.filter((c) => c.id !== id));
    } catch (err) {
      setCatError(err.message || 'Could not delete category.');
    }
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    setAuthError('');
    const { error } = await supabase.auth.signInWithPassword({
      email: DEFAULT_LOGIN_EMAIL,
      password,
    });
    if (error) {
      setAuthError(error.message);
    } else {
      setPassword('');
    }
  };

  const handleSignOut = async () => {
    resetAllAppState();
    await supabase.auth.signOut();
  };

  // Native Browser WebAuthn Verification & Enrollment
  const handleVerifyPasskey = async () => {
    if (!registeredDevices.length || passkeyVerifying) return;
    setPasskeyVerifying(true);
    setPasskeyError('');
    try {
      if (!window.PublicKeyCredential || !navigator.credentials) {
        throw new Error('Passkeys are not supported in this browser.');
      }

      const allowCredentials = registeredDevices.map((d) => ({
        type: 'public-key',
        id: base64ToBuf(d.id),
      }));

      const publicKeyOptions = {
        challenge: window.crypto.getRandomValues(new Uint8Array(32)),
        allowCredentials,
        userVerification: 'required',
        timeout: 60000,
      };
      if (isValidWebAuthnRpId(window.location.hostname)) {
        publicKeyOptions.rpId = window.location.hostname;
      }

      const assertion = await navigator.credentials.get({
        publicKey: publicKeyOptions,
      });

      if (assertion?.rawId) {
        localStorage.setItem('balanceos_device_cred_id', bufToBase64(assertion.rawId));
      }
      setPasskeyRequired(false);
    } catch (err) {
      setPasskeyError(
        err?.name === 'NotAllowedError'
          ? 'Verification canceled or timed out. Tap Verify again, or approve via QR code from a registered phone.'
          : err?.name === 'SecurityError'
          ? 'Passkey domain mismatch on this URL. Open BalanceOS on its main domain.'
          : err.message || 'Passkey verification failed on this device.'
      );
    } finally {
      setPasskeyVerifying(false);
    }
  };

  const handleEnrollDevicePasskey = async (e) => {
    e.preventDefault();
    if (registeredDevices.length >= 3 || enrollingDevice || !session?.user) return;
    setEnrollingDevice(true);
    setDeviceStatusMsg('');
    setPasskeyError('');
    try {
      if (!window.PublicKeyCredential || !navigator.credentials) {
        throw new Error('This browser does not support device passkeys.');
      }

      const label = newDeviceName.trim() || `Device ${registeredDevices.length + 1}`;
      const uniqueUserId = window.crypto.getRandomValues(new Uint8Array(16));
      const excludeCredentials = registeredDevices.map((d) => ({
        type: 'public-key',
        id: base64ToBuf(d.id),
      }));

      const rpConfig = { name: 'BalanceOS' };
      if (isValidWebAuthnRpId(window.location.hostname)) {
        rpConfig.id = window.location.hostname;
      }

      const credential = await navigator.credentials.create({
        publicKey: {
          challenge: window.crypto.getRandomValues(new Uint8Array(32)),
          rp: rpConfig,
          user: {
            id: uniqueUserId,
            name: `${label} (${DEFAULT_LOGIN_EMAIL})`,
            displayName: label,
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'preferred',
          },
          excludeCredentials,
          timeout: 60000,
        },
      });

      if (!credential) throw new Error('Passkey creation was canceled.');

      const credB64 = bufToBase64(credential.rawId);
      const newEntry = {
        id: credB64,
        name: label,
        createdAt: new Date().toISOString(),
      };
      const updatedList = [...registeredDevices, newEntry];

      if (deviceRegistryRow?.id) {
        const { data, error } = await supabase
          .from('vault_items')
          .update({ encrypted_payload: { devices: updatedList } })
          .eq('id', deviceRegistryRow.id)
          .select()
          .single();
        if (error) throw error;
        setDeviceRegistryRow(data);
      } else {
        const { data, error } = await supabase
          .from('vault_items')
          .insert({
            user_id: session.user.id,
            category: '__DEVICES__',
            title: 'Approved Devices',
            encrypted_payload: { devices: updatedList },
            photos: [],
          })
          .select()
          .single();
        if (error) throw error;
        setDeviceRegistryRow(data);
      }

      localStorage.setItem('balanceos_device_cred_id', credB64);
      setNewDeviceName('');
      setDeviceStatusMsg(`${label} registered.`);
      if (passkeyRequired) {
        setPasskeyRequired(false);
      }
    } catch (err) {
      const msg =
        err?.name === 'InvalidStateError'
          ? 'This device already has a passkey registered—tap Verify Device Passkey above.'
          : err?.name === 'NotAllowedError'
          ? 'Device registration was canceled or timed out.'
          : err?.name === 'SecurityError'
          ? 'Passkey domain mismatch on this URL. Open BalanceOS on its main domain.'
          : err.message || 'Could not register this device.';
      setDeviceStatusMsg(msg);
      setPasskeyError(msg);
    } finally {
      setEnrollingDevice(false);
    }
  };

  const handleRemoveDevicePasskey = async (credId) => {
    if (!deviceRegistryRow?.id) return;
    setDeviceStatusMsg('');
    const updatedList = registeredDevices.filter((d) => d.id !== credId);
    const { data, error } = await supabase
      .from('vault_items')
      .update({ encrypted_payload: { devices: updatedList } })
      .eq('id', deviceRegistryRow.id)
      .select()
      .single();
    if (error) {
      setDeviceStatusMsg(error.message);
    } else {
      setDeviceRegistryRow(data);
      if (localStorage.getItem('balanceos_device_cred_id') === credId) {
        localStorage.removeItem('balanceos_device_cred_id');
      }
    }
  };

  const handleScanReceiptForModal = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || scanningReceipt) return;

    setScanError('');
    setScanningReceipt(true);
    try {
      const { base64, mimeType } = await compressImageToBase64(file);
      const { data, error } = await supabase.functions.invoke('ai-finance-assistant', {
        body: {
          mode: 'scan_receipt',
          imageBase64: base64,
          mimeType,
        },
      });

      if (error || !data?.receipt) {
        throw new Error(error?.message || data?.error || 'Could not read receipt');
      }

      const r = data.receipt;
      setTxType('expense');
      if (r.amount) setAmount(String(sanitizeAmount(r.amount)));
      if (r.note) setNote(r.note);
      if (r.spent_at) setSpentAt(String(r.spent_at).slice(0, 10));
      if (r.category_id && categories.some((c) => c.id === r.category_id)) {
        setCategoryId(r.category_id);
      }
    } catch (err) {
      setScanError(`Receipt scan failed: ${err.message}`);
    } finally {
      setScanningReceipt(false);
    }
  };

  const handleAddTransaction = async (e) => {
    e.preventDefault();
    const cleanAmt = sanitizeAmount(amount);
    if (cleanAmt <= 0 || submittingTx) return;

    setSubmittingTx(true);
    setSyncError('');
    const tempId = crypto.randomUUID();
    const payload = {
      id: tempId,
      user_id: session.user.id,
      category_id: txType === 'expense' ? categoryId || null : null,
      amount: cleanAmt,
      type: txType,
      note: note.trim() || (txType === 'income' ? 'Income' : 'Expense'),
      spent_at: spentAt || toLocalDateStr(new Date()),
    };

    const optimisticTx = {
      ...payload,
      created_at: new Date().toISOString(),
    };
    const previousTx = transactions;
    setTransactions((prev) => upsertById(prev, optimisticTx, true));
    setAmount('');
    setNote('');
    setSpentAt(toLocalDateStr(new Date()));
    setScanError('');
    setShowAddModal(false);

    try {
      const { data, error } = await insertWithHouseholdFallback(
        'transactions',
        payload,
        activeHouseholdId
      );
      if (error) {
        setTransactions(previousTx);
        setSyncError(`Transaction failed to save: ${error.message}`);
      } else if (data) {
        setTransactions((prev) => upsertById(prev, data, true));
      }
    } finally {
      setSubmittingTx(false);
    }
  };

  const handleDeleteTransaction = async (id) => {
    if (deletingTxIds[id]) return;
    setDeletingTxIds((prev) => ({ ...prev, [id]: true }));
    setSyncError('');
    const previous = transactions;
    setTransactions((prev) => prev.filter((t) => t.id !== id));

    try {
      const { error } = await supabase.from('transactions').delete().eq('id', id);
      if (error) {
        setTransactions(previous);
        setSyncError(`Could not delete transaction: ${error.message}`);
      }
    } finally {
      setDeletingTxIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const handleAddBill = async (e) => {
    e.preventDefault();
    const cleanAmt = sanitizeAmount(billAmount);
    if (!billTitle.trim() || cleanAmt <= 0 || submittingBill) return;

    setSubmittingBill(true);
    setSyncError('');
    const tempId = crypto.randomUUID();
    const clampedDay = Math.max(1, Math.min(31, parseInt(billDueDay, 10) || 1));
    const payload = {
      id: tempId,
      title: billTitle.trim(),
      amount: cleanAmt,
      due_day: clampedDay,
    };

    const previousBills = bills;
    setBills((prev) => upsertById(prev, { ...payload, last_paid_month: null }, false));
    setBillTitle('');
    setBillAmount('');
    setShowBillModal(false);

    try {
      const { data, error } = await insertWithHouseholdFallback(
        'recurring_bills',
        payload,
        activeHouseholdId
      );
      if (error) {
        setBills(previousBills);
        setSyncError(`Bill failed to save: ${error.message}`);
      } else if (data) {
        setBills((prev) => upsertById(prev, data, false));
      }
    } finally {
      setSubmittingBill(false);
    }
  };

  const handleDeleteBill = async (id) => {
    if (deletingBillIds[id]) return;
    setDeletingBillIds((prev) => ({ ...prev, [id]: true }));
    setSyncError('');
    const previous = bills;
    setBills((prev) => prev.filter((b) => b.id !== id));

    try {
      const { error } = await supabase.from('recurring_bills').delete().eq('id', id);
      if (error) {
        setBills(previous);
        setSyncError(`Could not delete bill: ${error.message}`);
      }
    } finally {
      setDeletingBillIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const toggleBillPaid = async (bill) => {
    if (togglingBillIds[bill.id]) return;
    setTogglingBillIds((prev) => ({ ...prev, [bill.id]: true }));
    setSyncError('');

    const curMonth = currentMonthKey();
    const wasPaid = bill.last_paid_month === curMonth;
    const nextVal = wasPaid ? null : curMonth;
    const previous = bills;

    setBills((prev) =>
      prev.map((b) => (b.id === bill.id ? { ...b, last_paid_month: nextVal } : b))
    );

    try {
      let query = supabase
        .from('recurring_bills')
        .update({ last_paid_month: nextVal })
        .eq('id', bill.id);

      if (!wasPaid) {
        query = query.or(`last_paid_month.is.null,last_paid_month.neq.${curMonth}`);
      } else {
        query = query.eq('last_paid_month', curMonth);
      }

      const { data, error } = await query.select();
      if (error) {
        setBills(previous);
        setSyncError(`Could not update bill status: ${error.message}`);
      } else if (!data || data.length === 0) {
        await fetchAllData({ silent: true });
      }
    } finally {
      setTogglingBillIds((prev) => {
        const next = { ...prev };
        delete next[bill.id];
        return next;
      });
    }
  };

  // Shopping List Operations
  const sortShoppingItemsDeterministically = useCallback((items) => {
    return [...items].sort((a, b) => {
      const ca = String(a.created_at || '');
      const cb = String(b.created_at || '');
      if (ca !== cb) return ca.localeCompare(cb);
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
  }, []);

  const quickList = useMemo(() => {
    const quicks = shoppingLists.filter((l) => l.is_quick);
    if (!quicks.length) return undefined;
    return [...quicks].sort((a, b) =>
      String(a.created_at || '').localeCompare(String(b.created_at || ''))
    )[0];
  }, [shoppingLists]);

  const quickListIds = useMemo(
    () => new Set(shoppingLists.filter((l) => l.is_quick).map((l) => l.id)),
    [shoppingLists]
  );

  const customLists = useMemo(
    () => shoppingLists.filter((l) => !l.is_quick),
    [shoppingLists]
  );

  const quickListItems = useMemo(
    () =>
      sortShoppingItemsDeterministically(
        shoppingItems.filter((i) => quickListIds.has(i.list_id))
      ),
    [shoppingItems, quickListIds, sortShoppingItemsDeterministically]
  );

  const selectedListItems = useMemo(
    () =>
      sortShoppingItemsDeterministically(
        selectedListId ? shoppingItems.filter((i) => i.list_id === selectedListId) : []
      ),
    [shoppingItems, selectedListId, sortShoppingItemsDeterministically]
  );

  const addShoppingItem = async (listId, rawName) => {
    const clean = rawName.trim();
    if (!clean || !listId) return false;
    setSyncError('');

    const tempId = crypto.randomUUID();
    const optimisticItem = {
      id: tempId,
      list_id: listId,
      name: clean,
      in_cart: false,
      created_at: new Date().toISOString(),
    };

    const previous = shoppingItems;
    setShoppingItems((prev) => upsertById(prev, optimisticItem, false));

    const { data, error } = await supabase
      .from('shopping_items')
      .insert({ id: tempId, list_id: listId, name: clean, in_cart: false })
      .select()
      .single();

    if (error) {
      setShoppingItems(previous);
      setSyncError(`Could not add "${clean}": ${error.message}`);
      return false;
    }
    if (data) {
      setShoppingItems((prev) => upsertById(prev, data, false));
    }
    return true;
  };

  const addShoppingItemsBatch = async (listId, rawNames) => {
    const cleanNames = rawNames.map((n) => String(n || '').trim()).filter(Boolean);
    if (!cleanNames.length || !listId) return false;
    setSyncError('');

    const baseTime = Date.now();
    const rows = cleanNames.map((name, idx) => ({
      id: crypto.randomUUID(),
      list_id: listId,
      name,
      in_cart: false,
      created_at: new Date(baseTime + idx).toISOString(),
    }));

    const previous = shoppingItems;
    setShoppingItems((prev) => {
      let next = prev;
      for (const r of rows) next = upsertById(next, r, false);
      return next;
    });

    const insertPayload = rows.map(({ id, list_id, name, in_cart }) => ({
      id,
      list_id,
      name,
      in_cart,
    }));
    const { data, error } = await supabase.from('shopping_items').insert(insertPayload).select();
    if (error) {
      setShoppingItems(previous);
      setSyncError(`Could not add items to list: ${error.message}`);
      return false;
    }
    if (data?.length) {
      setShoppingItems((prev) => {
        let next = prev;
        for (const r of data) next = upsertById(next, r, false);
        return next;
      });
    }
    return true;
  };

  const handleCreateShoppingList = async (e) => {
    e.preventDefault();
    if (!newListNameInput.trim() || !session?.user || creatingList) return;
    setCreatingList(true);
    setSyncError('');
    try {
      const { data, error } = await supabase
        .from('shopping_lists')
        .insert({ user_id: session.user.id, name: newListNameInput.trim(), is_quick: false })
        .select();
      if (error) throw error;
      if (data?.length) {
        setShoppingLists((prev) => upsertById(prev, data[0], false));
        setSelectedListId(data[0].id);
        setNewListNameInput('');
      }
    } catch (err) {
      setSyncError(`Could not create shopping list: ${err.message}`);
    } finally {
      setCreatingList(false);
    }
  };

  const handleDeleteShoppingList = async (listId) => {
    if (!listId) return;
    setSyncError('');
    const prevLists = shoppingLists;
    const prevItems = shoppingItems;

    const remainingCustom = customLists.filter((l) => l.id !== listId);
    setShoppingLists((prev) => prev.filter((l) => l.id !== listId));
    setShoppingItems((prev) => prev.filter((i) => i.list_id !== listId));
    setConfirmDeleteListId(null);
    setListDetailOpen(false);
    setSelectedListId(remainingCustom[0]?.id || '');

    try {
      await supabase.from('shopping_items').delete().eq('list_id', listId);
      const { error } = await supabase.from('shopping_lists').delete().eq('id', listId);
      if (error) throw error;
    } catch (err) {
      setShoppingLists(prevLists);
      setShoppingItems(prevItems);
      setSyncError(`Could not delete list: ${err.message}`);
    }
  };

  const toggleShoppingItemInCart = async (item) => {
    const nextVal = !item.in_cart;
    const previous = shoppingItems;
    setShoppingItems((prev) =>
      prev.map((i) => (i.id === item.id ? { ...i, in_cart: nextVal } : i))
    );
    const { error } = await supabase
      .from('shopping_items')
      .update({ in_cart: nextVal })
      .eq('id', item.id);
    if (error) {
      setShoppingItems(previous);
      setSyncError(`Could not update item: ${error.message}`);
    }
  };

  const deleteShoppingItem = async (id) => {
    const previous = shoppingItems;
    setShoppingItems((prev) => prev.filter((i) => i.id !== id));
    const { error } = await supabase.from('shopping_items').delete().eq('id', id);
    if (error) {
      setShoppingItems(previous);
      setSyncError(`Could not delete item: ${error.message}`);
    }
  };

  const clearCheckedShoppingItems = async (listId) => {
    const checkedIds = shoppingItems
      .filter((i) => i.list_id === listId && i.in_cart)
      .map((i) => i.id);
    if (!checkedIds.length) return;
    const previous = shoppingItems;
    setShoppingItems((prev) => prev.filter((i) => !checkedIds.includes(i.id)));
    const { error } = await supabase.from('shopping_items').delete().in('id', checkedIds);
    if (error) {
      setShoppingItems(previous);
      setSyncError(`Could not clear checked items: ${error.message}`);
    }
  };

  const resetShoppingList = async (listId) => {
    const ids = shoppingItems.filter((i) => i.list_id === listId).map((i) => i.id);
    if (!ids.length) return;
    const previous = shoppingItems;
    setShoppingItems((prev) =>
      prev.map((i) => (i.list_id === listId ? { ...i, in_cart: false } : i))
    );
    const { error } = await supabase
      .from('shopping_items')
      .update({ in_cart: false })
      .in('id', ids);
    if (error) {
      setShoppingItems(previous);
      setSyncError(`Could not reset list: ${error.message}`);
    }
  };

  // Analytics & Graphs
  const analytics = useMemo(() => {
    const now = new Date();
    const curMonth = currentMonthKey();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const daysLeft = Math.max(1, daysInMonth - now.getDate() + 1);

    const monthTx = transactions.filter((t) => String(t.spent_at || '').startsWith(curMonth));
    const income = monthTx
      .filter((t) => t.type === 'income')
      .reduce((s, t) => s + sanitizeAmount(t.amount), 0);
    const expense = monthTx
      .filter((t) => t.type === 'expense')
      .reduce((s, t) => s + sanitizeAmount(t.amount), 0);
    const net = income - expense;
    const savingsRate = income > 0 ? Math.round((net / income) * 100) : 0;

    const dueBillsList = bills.filter((b) => b.last_paid_month !== curMonth);
    const unpaidBills = dueBillsList.reduce((s, b) => s + sanitizeAmount(b.amount), 0);
    const totalBills = bills.reduce((s, b) => s + sanitizeAmount(b.amount), 0);

    const safeRemaining = Math.max(0, net - unpaidBills);
    const safePerDay = Math.round(safeRemaining / daysLeft);

    const monthlyTrend = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = toLocalDateStr(d).slice(0, 7);
      const label = d.toLocaleString('en-US', { month: 'short' });
      const mList = transactions.filter((t) => String(t.spent_at || '').startsWith(key));
      const mInc = mList
        .filter((t) => t.type === 'income')
        .reduce((s, t) => s + sanitizeAmount(t.amount), 0);
      const mExp = mList
        .filter((t) => t.type === 'expense')
        .reduce((s, t) => s + sanitizeAmount(t.amount), 0);
      const mCatExp = selectedTrendCatId
        ? mList
            .filter((t) => t.type === 'expense' && t.category_id === selectedTrendCatId)
            .reduce((s, t) => s + sanitizeAmount(t.amount), 0)
        : 0;
      monthlyTrend.push({ key, label, income: mInc, expense: mExp, catExpense: mCatExp });
    }

    const priorKeys = monthlyTrend.slice(2, 5).map((m) => m.key);
    const catStats = categories.map((cat) => {
      const curSpent = monthTx
        .filter((t) => t.type === 'expense' && t.category_id === cat.id)
        .reduce((s, t) => s + sanitizeAmount(t.amount), 0);

      const priorTotal = transactions
        .filter(
          (t) =>
            t.type === 'expense' &&
            t.category_id === cat.id &&
            priorKeys.some((k) => String(t.spent_at || '').startsWith(k))
        )
        .reduce((s, t) => s + sanitizeAmount(t.amount), 0);

      const priorAvg = priorTotal / 3;
      const driftPct = priorAvg > 0 ? Math.round(((curSpent - priorAvg) / priorAvg) * 100) : 0;

      return { ...cat, curSpent, priorAvg, driftPct };
    });

    const spendMoreOn = [...catStats]
      .filter((c) => c.curSpent > 0 && c.driftPct > 5)
      .sort((a, b) => b.driftPct - a.driftPct);

    const spendLessOn = [...catStats]
      .filter((c) => !c.is_essential)
      .sort((a, b) => b.curSpent - a.curSpent);

    return {
      income,
      expense,
      net,
      savingsRate,
      safeRemaining,
      unpaidBills,
      totalBills,
      dueCount: dueBillsList.length,
      safePerDay,
      daysLeft,
      monthlyTrend,
      catStats,
      spendMoreOn,
      spendLessOn,
    };
  }, [transactions, bills, categories, selectedTrendCatId]);

  const visibleHomeTransactions = useMemo(() => {
    const q = homeSearch.trim().toLowerCase();
    return transactions
      .filter((tx) => {
        const cat = categories.find((c) => c.id === tx.category_id);
        if (homeFilter === 'essential' && !cat?.is_essential) return false;
        if (homeFilter === 'flexible' && (tx.type !== 'expense' || cat?.is_essential)) return false;
        if (q) {
          const hay = `${tx.note || ''} ${cat?.name || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .slice(0, q || homeFilter !== 'all' ? 20 : 8);
  }, [transactions, categories, homeFilter, homeSearch]);

  const simulatedMonthlySavings = useMemo(() => {
    return analytics.spendLessOn.reduce((sum, cat) => {
      const pct = cutSliders[cat.id] ?? 15;
      const base = cat.curSpent || 0;
      return sum + (base * pct) / 100;
    }, 0);
  }, [analytics.spendLessOn, cutSliders]);

  // Global AI Controller
  const handleSendChat = async (promptText, imagePayload = null) => {
    const text = (promptText ?? chatInput).trim();
    if ((!text && !imagePayload) || chatLoading) return;
    const currentHistory = [...messagesRef.current].slice(-12);
    setChatInput('');
    setMessages((prev) => [
      ...prev,
      { role: 'user', text: imagePayload ? `📷 Receipt photo${text ? `: ${text}` : ''}` : text },
    ]);
    setChatLoading(true);

    try {
      const shopMatch = text.match(
        /^add\s+(.+?)\s+(?:to|on)\s+(?:the\s+|my\s+)?(?:quick|shopping)\s+list$/i
      );
      if (shopMatch) {
        const items = shopMatch[1]
          .split(/,|\band\b/i)
          .map((s) => s.trim())
          .filter(Boolean);

        let targetQuick = quickList;
        if (!targetQuick && session?.user?.id) {
          const updated = await ensureQuickList(session.user.id, shoppingLists);
          setShoppingLists(updated);
          targetQuick = updated.find((l) => l.is_quick);
        }

        if (!targetQuick) {
          setMessages((prev) => [
            ...prev,
            { role: 'assistant', text: 'Could not find or create Quick List right now.' },
          ]);
          return;
        }

        const ok = await addShoppingItemsBatch(targetQuick.id, items);
        if (ok) {
          setMessages((prev) => [
            ...prev,
            { role: 'assistant', text: `Added ${items.join(', ')} to Quick List.` },
          ]);
        } else {
          setMessages((prev) => [
            ...prev,
            { role: 'assistant', text: 'Failed to save items to Quick List. Please try again.' },
          ]);
        }
        return;
      }

      const safeContextPage = activePage === 'vault' ? 'balance' : activePage;
      const compactContext = {
        activePage: safeContextPage,
        activeTab,
        localDate: toLocalDateStr(new Date()),
        currentMonth: currentMonthKey(),
        maaserStats,
        monthlySummary: {
          income: analytics.income,
          expense: analytics.expense,
          net: analytics.net,
          safePerDay: analytics.safePerDay,
          daysLeft: analytics.daysLeft,
          dueBillsCount: analytics.dueCount,
          unpaidBillsTotal: analytics.unpaidBills,
        },
        recentTransactions: transactions.slice(0, 15).map((t) => ({
          id: t.id,
          type: t.type,
          amount: sanitizeAmount(t.amount),
          note: t.note,
          spent_at: String(t.spent_at || '').slice(0, 10),
          category_id: t.category_id,
        })),
      };

      const { data, error } = await supabase.functions.invoke('ai-finance-assistant', {
        body: {
          message: text,
          history: currentHistory,
          context: compactContext,
          ...(imagePayload || {}),
        },
      });
      if (error || !data?.reply) throw new Error(error?.message || data?.error || 'Function unavailable');
      setMessages((prev) => [...prev, { role: 'assistant', text: data.reply }]);
      if (data.mutated) fetchAllData({ silent: true });
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: `Could not reach Gemini backend (${err.message}).` },
      ]);
    } finally {
      setChatLoading(false);
    }
  };

  const handleChatReceiptUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || chatLoading) return;
    try {
      const { base64, mimeType } = await compressImageToBase64(file);
      await handleSendChat(chatInput, { imageBase64: base64, mimeType });
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: `Could not process receipt image (${err.message}).` },
      ]);
    }
  };

  const toggleVoiceInput = () => {
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }
    if (recognitionRef.current) return;

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: 'Voice recording is not supported in this browser. Please use Chrome or Safari.',
        },
      ]);
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = voiceLang;
    recognition.interimResults = true;
    recognition.continuous = false;

    let finalSpoken = '';

    recognition.onstart = () => setIsListening(true);

    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalSpoken += transcript;
        else interim += transcript;
      }
      setChatInput((finalSpoken || interim).trim());
    };

    recognition.onerror = (event) => {
      recognitionRef.current = null;
      setIsListening(false);
      if (event.error === 'not-allowed') {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            text: 'Microphone access was denied. Enable microphone permission in your browser settings and try again.',
          },
        ]);
      }
    };

    recognition.onend = () => {
      recognitionRef.current = null;
      setIsListening(false);
      const clean = finalSpoken.trim();
      if (clean) handleSendChat(clean);
    };

    recognitionRef.current = recognition;
    recognition.start();
  };

  if (authLoading || (session && !deviceGateChecked)) {
    return (
      <div className="min-h-[100dvh] bg-[#F6F8FC] text-[#1F1F1F] flex items-center justify-center font-medium">
        Loading BalanceOS...
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-[100dvh] bg-[#F6F8FC] text-[#1F1F1F] flex items-center justify-center p-4">
        <form
          onSubmit={handleLogin}
          className="w-full max-w-sm bg-white border border-[#E1E5EA] rounded-[28px] p-6 space-y-4 shadow-lg"
        >
          <div className="flex items-center gap-2.5 text-[#0B57D0] font-bold text-xl">
            <div className="w-10 h-10 rounded-2xl bg-[#D3E3FD] text-[#041E49] flex items-center justify-center">
              <Wallet className="w-5 h-5" />
            </div>
            <span className="text-[#1F1F1F]">BalanceOS</span>
          </div>
          <p className="text-sm text-[#444746]">Enter password to unlock.</p>
          {authError && (
            <div className="text-xs text-[#B3261E] bg-[#F9DEDC] p-3 rounded-2xl">
              {authError}
            </div>
          )}
          <input
            type="password"
            required
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full bg-[#EAF1FB] border border-transparent rounded-full px-4 py-3 text-sm focus:outline-none focus:bg-white focus:border-[#0B57D0]"
          />
          <button
            type="submit"
            className="w-full bg-[#0B57D0] hover:bg-[#0842A0] text-white font-semibold py-3 rounded-full transition shadow-sm"
          >
            Unlock
          </button>
        </form>
      </div>
    );
  }

  // 3-Device Passkey Gate Screen
  if (passkeyRequired) {
    return (
      <div className="min-h-[100dvh] bg-[#F6F8FC] text-[#1F1F1F] flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-white border border-[#E1E5EA] rounded-[28px] p-6 space-y-4 shadow-lg text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#D3E3FD] text-[#041E49] flex items-center justify-center mx-auto">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="font-bold text-lg">Registered Device Required</h1>
            <p className="text-xs text-[#444746] mt-1">
              Verify with Face ID, Touch ID, Windows Hello, or scan the QR code with one of your 3 registered phones.
            </p>
          </div>
          {passkeyError && (
            <div className="text-xs text-[#B3261E] bg-[#F9DEDC] p-3 rounded-2xl text-left">
              {passkeyError}
            </div>
          )}
          <button
            type="button"
            onClick={handleVerifyPasskey}
            disabled={passkeyVerifying}
            className="w-full bg-[#0B57D0] hover:bg-[#0842A0] text-white font-semibold py-3 rounded-full transition shadow-sm disabled:opacity-50"
          >
            {passkeyVerifying ? 'Checking Device...' : 'Verify Device Passkey'}
          </button>

          {registeredDevices.length === 0 && (
            <form
              onSubmit={handleEnrollDevicePasskey}
              className="pt-3 border-t border-[#E1E5EA] space-y-2.5 text-left"
            >
              <p className="text-xs font-semibold text-[#444746]">
                New phone or PC? Register this device ({registeredDevices.length}/3 slots used):
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Name (e.g. Ora's Phone)"
                  value={newDeviceName}
                  onChange={(e) => setNewDeviceName(e.target.value)}
                  className="flex-1 min-w-0 bg-[#EAF1FB] rounded-full px-3.5 py-2.5 text-xs focus:outline-none focus:bg-white focus:ring-1 focus:ring-[#0B57D0]"
                />
                <button
                  type="submit"
                  disabled={enrollingDevice}
                  className="bg-[#041E49] text-white text-xs font-semibold px-4 py-2.5 rounded-full shrink-0 disabled:opacity-50"
                >
                  {enrollingDevice ? 'Adding...' : 'Register'}
                </button>
              </div>
            </form>
          )}

          <button
            type="button"
            onClick={handleSignOut}
            className="text-xs font-semibold text-[#444746] hover:text-[#1F1F1F] pt-1"
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  // Gmail Material 3 Surface Tokens
  const pageBg = darkMode ? 'bg-[#111315] text-[#E3E3E3]' : 'bg-[#F6F8FC] text-[#1F1F1F]';
  const headerBg = darkMode ? 'bg-[#111315]/90' : 'bg-[#F6F8FC]/90';
  const cardBg = darkMode
    ? 'bg-[#1B1E22] border-[#2C3036]'
    : 'bg-white border-[#E1E5EA] shadow-[0_1px_2px_rgba(16,24,40,0.04)]';
  const subText = darkMode ? 'text-[#A0A4AB]' : 'text-[#444746]';
  const pillSearchBg = darkMode ? 'bg-[#1E2329] text-[#E3E3E3]' : 'bg-[#EAF1FB] text-[#1F1F1F]';
  const tonalPillActive = darkMode
    ? 'bg-[#004A77] text-[#C2E7FF] border-transparent'
    : 'bg-[#D3E3FD] text-[#041E49] border-transparent';
  const tonalPillIdle = darkMode
    ? 'bg-transparent border-[#3C4043] text-[#C4C7C5] hover:bg-[#1E2329]'
    : 'bg-white border-[#C4C7C5] text-[#444746] hover:bg-[#F0F4F9]';

  // Gmail Inbox-Style Ledger Row
  const renderTransactionRow = (tx) => {
    const cat = categories.find((c) => c.id === tx.category_id);
    const IconComp = (cat && CATEGORY_ICONS[cat.icon]) || null;
    const isIncome = tx.type === 'income';
    const displayName = tx.note || cat?.name || 'Transaction';
    const monogram = getMonogram(displayName);

    return (
      <div
        key={tx.id}
        className={`flex items-center justify-between py-3 px-2 rounded-2xl transition ${
          darkMode ? 'hover:bg-[#23272D]' : 'hover:bg-[#F2F6FC]'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 text-xs font-bold ${
              isIncome
                ? darkMode
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'bg-[#CEEAD6] text-[#0D652D]'
                : darkMode
                ? 'bg-[#282D35] text-[#C2E7FF]'
                : 'bg-[#EAF1FB] text-[#0B57D0]'
            }`}
          >
            {IconComp ? <IconComp className="w-4 h-4" /> : monogram}
          </div>
          <div className="min-w-0">
            <p className="text-[14px] font-semibold truncate leading-snug">{displayName}</p>
            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
              <span className={`text-[11px] ${subText}`}>
                {isIncome ? 'Income' : cat?.name || 'General'}
              </span>
              {cat && (
                <span
                  className={`text-[10px] font-semibold px-2 py-0.2 rounded-md ${
                    isIncome
                      ? darkMode
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-[#E6F4EA] text-[#137333]'
                      : cat.is_essential
                      ? darkMode
                        ? 'bg-[#004A77]/60 text-[#C2E7FF]'
                        : 'bg-[#E8F0FE] text-[#1967D2]'
                      : darkMode
                      ? 'bg-[#2C3036] text-[#C4C7C5]'
                      : 'bg-[#F1F3F4] text-[#444746]'
                  }`}
                >
                  {cat.is_essential ? 'Essential' : 'Flexible'}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 pl-2">
          <div className="text-right">
            <p className={`text-[11px] ${subText}`}>{formatDisplayDate(tx.spent_at)}</p>
            <p
              className={`text-[14px] font-bold tabular-nums mt-0.5 ${
                isIncome
                  ? darkMode
                    ? 'text-emerald-400'
                    : 'text-[#137333]'
                  : ''
              }`}
            >
              {isIncome ? '+' : ''}
              {formatILS(tx.amount)}
            </p>
          </div>
          <button
            type="button"
            disabled={Boolean(deletingTxIds[tx.id])}
            onClick={() => handleDeleteTransaction(tx.id)}
            className="p-1.5 rounded-full opacity-35 hover:opacity-100 hover:text-rose-500 disabled:opacity-20"
            title="Delete transaction"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const renderDonationRow = (d) => (
    <div
      key={d.id}
      className={`flex items-center justify-between py-2.5 px-2 rounded-2xl transition ${
        darkMode ? 'hover:bg-[#23272D]' : 'hover:bg-[#F2F6FC]'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div
          className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
            darkMode ? 'bg-[#004A77] text-[#C2E7FF]' : 'bg-[#D3E3FD] text-[#041E49]'
          }`}
        >
          <Heart className="w-4 h-4" />
        </div>
        <div className="truncate">
          <p className="text-sm font-semibold truncate">{d.recipient}</p>
          <p className={`text-[11px] ${subText}`}>{formatDisplayDate(d.donated_at)}</p>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <span
          className={`text-sm font-bold tabular-nums ${
            darkMode ? 'text-[#7CACF8]' : 'text-[#0B57D0]'
          }`}
        >
          -{formatILS(d.amount)}
        </span>
        <button
          type="button"
          onClick={() => handleDeleteDonation(d.id)}
          className="p-1 rounded-full opacity-40 hover:opacity-100 hover:text-rose-500"
          title="Delete donation"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );

  const activeCustomListObj = customLists.find((l) => l.id === selectedListId);

  return (
    <div className={`min-h-[100dvh] ${pageBg} flex justify-center`}>
      <div className="w-full max-w-md min-h-[100dvh] flex flex-col pb-[calc(6.5rem+env(safe-area-inset-bottom))]">
        {/* Gmail Signature Top Search Pill Bar */}
        <header
          className={`px-4 pt-[calc(0.9rem+env(safe-area-inset-top))] pb-2.5 sticky top-0 z-30 backdrop-blur-md ${headerBg}`}
        >
          <div className="relative">
            <div
              className={`h-12 rounded-full px-2.5 flex items-center gap-2 transition shadow-xs ${pillSearchBg}`}
            >
              <button
                type="button"
                onClick={() => {
                  setShowProfileMenu(false);
                  setShowNavMenu((v) => !v);
                }}
                className={`p-2 rounded-full transition ${
                  darkMode ? 'hover:bg-white/10' : 'hover:bg-black/5'
                }`}
                title="Navigation menu"
              >
                <Menu className="w-5 h-5" />
              </button>

              <input
                type="text"
                value={activePage === 'recipes' ? recipeSearch : homeSearch}
                onChange={(e) => {
                  if (activePage === 'recipes') {
                    setRecipeSearch(e.target.value);
                  } else {
                    setHomeSearch(e.target.value);
                    if (activePage !== 'balance') setActivePage('balance');
                    if (activeTab !== 'home') setActiveTab('home');
                  }
                }}
                placeholder="Search transactions & AI assistant..."
                className="flex-1 min-w-0 bg-transparent text-sm placeholder:opacity-70 focus:outline-none"
              />

              {(activePage === 'recipes' ? recipeSearch : homeSearch) && (
                <button
                  type="button"
                  onClick={() => {
                    setHomeSearch('');
                    setRecipeSearch('');
                  }}
                  className="p-1.5 rounded-full opacity-60 hover:opacity-100"
                  title="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}

              {activePage !== 'vault' && (
                <button
                  type="button"
                  onClick={() => setShowFloatingAi((v) => !v)}
                  className={`p-2 rounded-full transition ${
                    showFloatingAi
                      ? darkMode
                        ? 'bg-[#004A77] text-[#C2E7FF]'
                        : 'bg-[#D3E3FD] text-[#041E49]'
                      : darkMode
                      ? 'hover:bg-white/10'
                      : 'hover:bg-black/5'
                  }`}
                  title="Voice & AI Assistant"
                >
                  <Mic className="w-4 h-4" />
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setShowNavMenu(false);
                  setShowProfileMenu((v) => !v);
                }}
                className="w-8 h-8 rounded-full bg-[#0B57D0] text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs"
                title="Account & Theme"
              >
                L
              </button>
            </div>

            {/* Gmail Slide-Out Drawer Menu */}
            {showNavMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowNavMenu(false)} />
                <div
                  className={`absolute left-0 top-14 z-50 w-72 rounded-[28px] border p-2.5 shadow-2xl space-y-1 ${
                    darkMode
                      ? 'bg-[#1E2329] border-[#2C3036] text-[#E3E3E3]'
                      : 'bg-white border-[#E1E5EA] text-[#1F1F1F]'
                  }`}
                >
                  <div className="px-3.5 py-2 flex items-center gap-2">
                    <span className="font-bold text-base tracking-tight text-[#0B57D0]">
                      BalanceOS
                    </span>
                    <span className={`text-[11px] ${subText}`}>• ₪ ILS</span>
                  </div>

                  {[
                    { id: 'balance', label: 'Balance', sub: 'Household balance & bills', Icon: Wallet },
                    { id: 'maaser', label: 'מעשרות', sub: '10% Maaser & deductions', Icon: Heart },
                    { id: 'shopping', label: 'Shopping', sub: 'Quick & saved lists', Icon: ShoppingCart },
                    { id: 'recipes', label: 'Recipes', sub: 'Baking & cooking notes', Icon: ChefHat },
                    { id: 'vault', label: 'Vault', sub: 'Encrypted IDs, cards & docs', Icon: Lock },
                  ].map(({ id, label, sub, Icon }) => {
                    const isSelected = activePage === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setActivePage(id);
                          setListDetailOpen(false);
                          setShopMode(false);
                          setInCartOpen(false);
                          setSelectedRecipeCategory(null);
                          setExpandedRecipeId(null);
                          setRecipeSearch('');
                          setShowNavMenu(false);
                        }}
                        className={`w-full flex items-center justify-between px-4 py-3 rounded-full text-left text-xs font-semibold transition ${
                          isSelected
                            ? tonalPillActive
                            : darkMode
                            ? 'hover:bg-white/5'
                            : 'hover:bg-[#F2F6FC]'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <Icon className="w-4 h-4 shrink-0" />
                          <div>
                            <p className="font-bold text-[13px]">{label}</p>
                            <p className={`text-[10px] ${isSelected ? 'opacity-80' : subText}`}>
                              {sub}
                            </p>
                          </div>
                        </div>
                        {isSelected && <Check className="w-4 h-4" />}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {/* Profile / Theme / Sign Out Popover */}
            {showProfileMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowProfileMenu(false)} />
                <div
                  className={`absolute right-0 top-14 z-50 w-60 rounded-[24px] border p-2 shadow-2xl space-y-1 ${
                    darkMode
                      ? 'bg-[#1E2329] border-[#2C3036] text-[#E3E3E3]'
                      : 'bg-white border-[#E1E5EA] text-[#1F1F1F]'
                  }`}
                >
                  <div className="px-3 py-2 border-b border-[#E1E5EA] dark:border-[#2C3036]">
                    <p className="text-xs font-bold">Levi &amp; Ora Gordon</p>
                    <p className={`text-[11px] truncate ${subText}`}>{DEFAULT_LOGIN_EMAIL}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setDarkMode(!darkMode);
                      setShowProfileMenu(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-full text-xs font-semibold ${
                      darkMode ? 'hover:bg-white/5' : 'hover:bg-[#F2F6FC]'
                    }`}
                  >
                    {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                    <span>{darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowProfileMenu(false);
                      setDeviceStatusMsg('');
                      setShowDevicesModal(true);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-full text-xs font-semibold ${
                      darkMode ? 'hover:bg-white/5' : 'hover:bg-[#F2F6FC]'
                    }`}
                  >
                    <KeyRound className="w-4 h-4" />
                    <span>Approved Devices ({registeredDevices.length}/3)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-full text-xs font-semibold text-rose-600 hover:bg-rose-500/10"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign out</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </header>

        {/* Main Content */}
        <main className="px-4 space-y-4 flex-1">
          {syncError && (
            <div className="flex items-center justify-between gap-2 text-xs text-[#B3261E] bg-[#F9DEDC] px-4 py-2.5 rounded-2xl">
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="truncate">{syncError}</span>
              </div>
              <button
                type="button"
                onClick={() => setSyncError('')}
                className="opacity-70 hover:opacity-100 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* ================= ENCRYPTED VAULT ================= */}
          {activePage === 'vault' && (
            <VaultSection
              session={session}
              darkMode={darkMode}
              cardBg={cardBg}
              subText={subText}
              vaultRows={vaultRows}
              setVaultRows={setVaultRows}
              vaultKey={vaultKey}
              setVaultKey={setVaultKey}
              lockVaultImmediately={lockVaultImmediately}
              registeredDevices={registeredDevices}
              setShowDevicesModal={setShowDevicesModal}
              setDeviceStatusMsg={setDeviceStatusMsg}
              activeHouseholdId={activeHouseholdId}
            />
          )}

          {/* ================= מעשרות ================= */}
          {activePage === 'maaser' && (
            <>
              <div className="pt-1">
                <h1 className="text-[22px] font-bold tracking-tight">מעשרות</h1>
                <p className={`text-xs ${subText}`}>10% Household Ma&apos;aser • ₪ ILS</p>
              </div>

              <div
                className={`rounded-[24px] p-5 ${
                  darkMode ? 'bg-[#004A77]/55 text-[#E3E3E3]' : 'bg-[#D3E3FD] text-[#041E49]'
                }`}
              >
                <p className="text-xs font-semibold opacity-80">יתרה למעשרות</p>
                <p className="text-3xl font-extrabold mt-1 tracking-tight tabular-nums">
                  {formatILS(maaserStats.remainingToGive)}
                </p>
                <div className="flex flex-wrap gap-2 mt-3">
                  <span
                    className={`text-[11px] font-semibold px-3 py-1 rounded-full ${
                      darkMode ? 'bg-black/25' : 'bg-white/80'
                    }`}
                  >
                    Required: {formatILS(maaserStats.maaserRequired)}
                  </span>
                  <span
                    className={`text-[11px] font-semibold px-3 py-1 rounded-full ${
                      darkMode ? 'bg-black/25' : 'bg-white/80'
                    }`}
                  >
                    Given: {formatILS(maaserStats.totalGiven)}
                  </span>
                  {maaserStats.extraCredit > 0 && (
                    <span className="text-[11px] font-semibold px-3 py-1 rounded-full bg-[#CEEAD6] text-[#0D652D]">
                      זכות: +{formatILS(maaserStats.extraCredit)}
                    </span>
                  )}
                </div>
              </div>

              {maaserError && (
                <p className="text-xs text-[#B3261E] bg-[#F9DEDC] p-3 rounded-2xl">
                  {maaserError}
                </p>
              )}

              <button
                type="button"
                onClick={() => {
                  setMaaserError('');
                  setShowManualMaaserModal(true);
                }}
                className={`w-full font-semibold py-3 rounded-full text-sm transition ${
                  darkMode
                    ? 'bg-[#004A77] text-[#C2E7FF] hover:bg-[#005C94]'
                    : 'bg-[#C2E7FF] text-[#001D35] hover:bg-[#B2DDFD]'
                }`}
              >
                + Add Manual Ma&apos;aser
              </button>

              <form onSubmit={handleAddDonation} className={`border rounded-[24px] p-5 space-y-3 ${cardBg}`}>
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="font-bold text-[15px]">הוספת תרומה</h2>
                    <p className={`text-xs ${subText}`}>Deducts from your מעשרות balance</p>
                  </div>
                  <Heart className="w-4 h-4 text-[#0B57D0]" />
                </div>

                <input
                  type="text"
                  required
                  placeholder="Recipient (e.g., Yad Eliezer, Kollel)"
                  value={donationRecipient}
                  onChange={(e) => setDonationRecipient(e.target.value)}
                  className={`w-full rounded-2xl px-3.5 py-2.5 text-sm border focus:outline-none focus:border-[#0B57D0] ${
                    darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                  }`}
                />

                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0.01"
                    required
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder="Amount in ₪"
                    value={donationAmount}
                    onChange={(e) => setDonationAmount(e.target.value)}
                    className={`w-full rounded-2xl px-3.5 py-2.5 text-sm font-bold border focus:outline-none focus:border-[#0B57D0] ${
                      darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                    }`}
                  />
                  <ModernDatePicker
                    value={donationDate}
                    onChange={setDonationDate}
                    placeholder="Date"
                    darkMode={darkMode}
                  />
                </div>

                <button
                  type="submit"
                  disabled={savingDonation}
                  className="w-full bg-[#0B57D0] hover:bg-[#0842A0] text-white font-semibold py-3 rounded-full shadow-xs transition disabled:opacity-50"
                >
                  {savingDonation ? 'Deducting...' : 'Deduct from מעשרות'}
                </button>
              </form>

              <section className={`border rounded-[24px] p-4 space-y-2 ${cardBg}`}>
                <div className="flex items-center justify-between gap-2 px-1">
                  <div>
                    <h2 className="font-bold text-[15px]">Recent מעשרות ({donations.length})</h2>
                    <p className={`text-[11px] font-semibold tabular-nums ${subText}`}>
                      All-Time Total: {formatILS(maaserStats.totalGiven)}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowFullMaaserModal(true)}
                      className={`text-[11px] font-semibold px-3 py-1.5 rounded-full transition ${
                        darkMode ? 'bg-[#282D35] text-[#E3E3E3]' : 'bg-[#EAF1FB] text-[#041E49]'
                      }`}
                    >
                      Full History
                    </button>
                    <button
                      type="button"
                      onClick={handleExportMaaserExcel}
                      disabled={donations.length === 0}
                      className={`text-[11px] font-semibold px-3 py-1.5 rounded-full flex items-center gap-1 transition shrink-0 disabled:opacity-40 ${
                        darkMode ? 'bg-[#004A77] text-[#C2E7FF]' : 'bg-[#D3E3FD] text-[#041E49]'
                      }`}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Excel</span>
                    </button>
                  </div>
                </div>

                {donations.length === 0 ? (
                  <p className={`text-xs px-1 py-2 ${subText}`}>No donations logged yet.</p>
                ) : (
                  <div className="divide-y divide-[#E1E5EA]/60 dark:divide-[#2C3036]">
                    {donations.slice(0, 5).map(renderDonationRow)}
                  </div>
                )}
              </section>
            </>
          )}

          {/* ================= SHOPPING LIST ================= */}
          {activePage === 'shopping' && !listDetailOpen && (
            <>
              <div className="pt-1">
                <h1 className="text-[22px] font-bold tracking-tight">Shopping Lists</h1>
                <p className={`text-xs ${subText}`}>Quick items &amp; reusable household lists</p>
              </div>

              <section className={`border rounded-[24px] p-5 space-y-3 ${cardBg}`}>
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="font-bold text-[15px]">Quick List</h2>
                    <p className={`text-xs ${subText}`}>Fast one-off items</p>
                  </div>
                  {quickList && (
                    <button
                      type="button"
                      onClick={() => resetShoppingList(quickList.id)}
                      className={`text-xs font-semibold flex items-center gap-1 ${subText} hover:text-[#0B57D0]`}
                    >
                      <RotateCcw className="w-3.5 h-3.5" /> Reset
                    </button>
                  )}
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const val = quickItemInput;
                    if (!val.trim()) return;
                    setQuickItemInput('');
                    let target = quickList;
                    if (!target && session?.user?.id) {
                      const updated = await ensureQuickList(session.user.id, shoppingLists);
                      setShoppingLists(updated);
                      target = updated.find((l) => l.is_quick);
                    }
                    if (target) addShoppingItem(target.id, val);
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    value={quickItemInput}
                    onChange={(e) => setQuickItemInput(e.target.value)}
                    placeholder="Add item (e.g. eggs, bread, milk)..."
                    className={`flex-1 rounded-full px-4 py-2.5 text-sm border focus:outline-none focus:border-[#0B57D0] ${
                      darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                    }`}
                  />
                  <button
                    type="submit"
                    className="bg-[#0B57D0] hover:bg-[#0842A0] text-white font-semibold px-5 py-2.5 rounded-full text-sm"
                  >
                    Add
                  </button>
                </form>

                <div className="flex flex-wrap gap-2">
                  {quickListItems
                    .filter((i) => !i.in_cart)
                    .map((item) => (
                      <div
                        key={item.id}
                        className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold border ${
                          darkMode
                            ? 'bg-[#111315] border-[#2C3036]'
                            : 'bg-[#EAF1FB] border-transparent text-[#041E49]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleShoppingItemInCart(item)}
                          className="inline-flex items-center gap-1.5"
                        >
                          <span>{item.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteShoppingItem(item.id)}
                          className="opacity-60 hover:text-rose-500"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                </div>
              </section>

              <section className={`border rounded-[24px] p-5 space-y-4 ${cardBg}`}>
                <div>
                  <h2 className="font-bold text-[15px]">Saved Lists</h2>
                  <p className={`text-xs ${subText}`}>Tap a list to open and shop</p>
                </div>

                <form onSubmit={handleCreateShoppingList} className="flex gap-2">
                  <input
                    type="text"
                    value={newListNameInput}
                    onChange={(e) => setNewListNameInput(e.target.value)}
                    placeholder="New list (e.g. Supermarket, Shabbat)..."
                    className={`flex-1 rounded-full px-4 py-2.5 text-xs border focus:outline-none focus:border-[#0B57D0] ${
                      darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                    }`}
                  />
                  <button
                    type="submit"
                    disabled={creatingList}
                    className={`text-xs font-semibold px-4 py-2.5 rounded-full disabled:opacity-50 shrink-0 ${
                      darkMode ? 'bg-[#004A77] text-[#C2E7FF]' : 'bg-[#D3E3FD] text-[#041E49]'
                    }`}
                  >
                    + List
                  </button>
                </form>

                {customLists.length === 0 ? (
                  <p className={`text-xs ${subText}`}>No saved lists yet. Create one above.</p>
                ) : (
                  <div className="divide-y divide-[#E1E5EA]/60 dark:divide-[#2C3036]">
                    {customLists.map((lst) => {
                      const remainingCount = shoppingItems.filter(
                        (i) => i.list_id === lst.id && !i.in_cart
                      ).length;

                      return (
                        <button
                          key={lst.id}
                          type="button"
                          onClick={() => {
                            setSelectedListId(lst.id);
                            setConfirmDeleteListId(null);
                            setListDetailOpen(true);
                          }}
                          className="w-full flex items-center justify-between py-3.5 px-1 text-left transition"
                        >
                          <span className="font-bold text-sm truncate">{lst.name}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`text-xs font-semibold px-2.5 py-0.5 rounded-full ${
                                darkMode ? 'bg-[#282D35] text-[#C4C7C5]' : 'bg-[#EAF1FB] text-[#041E49]'
                              }`}
                            >
                              {remainingCount}
                            </span>
                            <ChevronRight className={`w-4 h-4 ${subText}`} />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}

          {activePage === 'shopping' && listDetailOpen && (
            <section className={`border rounded-[24px] p-5 space-y-4 ${cardBg}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {!shopMode && (
                    <button
                      type="button"
                      onClick={() => {
                        setListDetailOpen(false);
                        setShopMode(false);
                        setInCartOpen(false);
                        setConfirmDeleteListId(null);
                      }}
                      className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold shrink-0 ${tonalPillIdle}`}
                    >
                      <ChevronLeft className="w-4 h-4" />
                      Back
                    </button>
                  )}
                  <div className="truncate">
                    <h2 className="font-bold text-base truncate">
                      {activeCustomListObj?.name || 'Shopping List'}
                    </h2>
                    <p className={`text-[11px] ${subText}`}>
                      {shopMode ? 'Tap items as you pick them up' : 'Tap item to check off'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setShopMode((s) => !s)}
                  className={`px-4 py-1.5 rounded-full text-xs font-bold shrink-0 transition ${
                    shopMode ? 'bg-[#0B57D0] text-white' : tonalPillActive
                  }`}
                >
                  {shopMode ? 'Done' : 'Shop'}
                </button>
              </div>

              {!shopMode && (
                <>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => resetShoppingList(selectedListId)}
                      className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold ${tonalPillIdle}`}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reset
                    </button>

                    {confirmDeleteListId === selectedListId ? (
                      <button
                        type="button"
                        onClick={() => handleDeleteShoppingList(selectedListId)}
                        className="rounded-full bg-[#B3261E] text-white px-3.5 py-1.5 text-xs font-semibold"
                      >
                        Confirm Delete
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteListId(selectedListId)}
                        className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold hover:text-rose-500 ${tonalPillIdle}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete List
                      </button>
                    )}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const input = e.currentTarget.elements.itemName;
                      if (!input?.value?.trim()) return;
                      const val = input.value;
                      input.value = '';
                      addShoppingItem(selectedListId, val);
                    }}
                    className="flex gap-2"
                  >
                    <input
                      name="itemName"
                      type="text"
                      placeholder={`Add item to ${activeCustomListObj?.name || 'list'}...`}
                      className={`flex-1 rounded-full px-4 py-2.5 text-sm border focus:outline-none focus:border-[#0B57D0] ${
                        darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                      }`}
                    />
                    <button
                      type="submit"
                      className="bg-[#0B57D0] hover:bg-[#0842A0] text-white text-sm font-semibold px-5 py-2.5 rounded-full shrink-0"
                    >
                      Add
                    </button>
                  </form>
                </>
              )}

              <div className="divide-y divide-[#E1E5EA]/60 dark:divide-[#2C3036]">
                {selectedListItems
                  .filter((i) => !i.in_cart)
                  .map((item) => (
                    <div
                      key={item.id}
                      onClick={() => toggleShoppingItemInCart(item)}
                      className="cursor-pointer flex items-center justify-between py-3 px-1 transition"
                    >
                      <span className="text-sm font-semibold">{item.name}</span>
                      {!shopMode && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteShoppingItem(item.id);
                          }}
                          className="p-1 opacity-50 hover:opacity-100 hover:text-rose-500"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  ))}

                {selectedListItems.filter((i) => !i.in_cart).length === 0 && (
                  <p className={`text-xs py-2 ${subText}`}>
                    {shopMode
                      ? 'All items picked up! Tap Done when finished.'
                      : 'Nothing left on this list. Tap Reset above or add new items.'}
                  </p>
                )}
              </div>

              {selectedListItems.some((i) => i.in_cart) && (
                <div className="pt-2 border-t border-[#E1E5EA] dark:border-[#2C3036]">
                  <div className="flex items-center justify-between gap-2 py-1">
                    <button
                      type="button"
                      onClick={() => setInCartOpen((o) => !o)}
                      className={`flex items-center gap-1.5 text-xs font-semibold ${subText}`}
                    >
                      <span>In Cart ({selectedListItems.filter((i) => i.in_cart).length})</span>
                      {inCartOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>

                    {!shopMode && (
                      <button
                        type="button"
                        onClick={() => clearCheckedShoppingItems(selectedListId)}
                        className="text-[11px] font-semibold text-rose-600 hover:underline"
                      >
                        Clear Checked
                      </button>
                    )}
                  </div>

                  {inCartOpen && (
                    <div className="mt-2 space-y-1.5">
                      {selectedListItems
                        .filter((i) => i.in_cart)
                        .map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => toggleShoppingItemInCart(item)}
                            className={`w-full flex items-center justify-between rounded-xl px-3 py-2 text-xs ${subText}`}
                          >
                            <span className="line-through">{item.name}</span>
                            <span className="text-[#0B57D0] font-semibold">Put back</span>
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* ================= RECIPES ================= */}
          {activePage === 'recipes' && (
            <RecipesSection
              session={session}
              darkMode={darkMode}
              cardBg={cardBg}
              subText={subText}
              recipes={recipes}
              setRecipes={setRecipes}
              selectedRecipeCategory={selectedRecipeCategory}
              setSelectedRecipeCategory={setSelectedRecipeCategory}
              expandedRecipeId={expandedRecipeId}
              setExpandedRecipeId={setExpandedRecipeId}
              recipeSearch={recipeSearch}
              setRecipeSearch={setRecipeSearch}
              shoppingLists={shoppingLists}
              quickList={quickList}
              onBatchAddShoppingItems={addShoppingItemsBatch}
              activeHouseholdId={activeHouseholdId}
            />
          )}

          {/* ================= BALANCEOS HOME (GMAIL MATERIAL 3) ================= */}
          {activePage === 'balance' && activeTab === 'home' && (
            <>
              {/* Title & Subtitle */}
              <div className="pt-0.5 px-0.5">
                <h1 className="text-[22px] font-bold tracking-tight">BalanceOS</h1>
                <p className={`text-xs ${subText}`}>
                  Household Finance •{' '}
                  {new Date().toLocaleString('en-US', { month: 'long', year: 'numeric' })}
                </p>
              </div>

              {/* Gmail Tonal Safe-to-Spend Hero Card */}
              <div
                className={`rounded-[24px] p-5 transition ${
                  darkMode ? 'bg-[#004A77]/55 text-[#E3E3E3]' : 'bg-[#D3E3FD] text-[#041E49]'
                }`}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <div>
                    <p className="text-[32px] font-extrabold tracking-tight tabular-nums leading-none">
                      {formatILS(analytics.safePerDay)}{' '}
                      <span className="text-xl font-bold">/ day</span>
                    </p>
                    <p className="text-xs font-medium mt-1.5 opacity-85 tabular-nums">
                      Safe-to-Spend • {formatILS(analytics.safeRemaining)} remaining ({analytics.daysLeft}d left)
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('insights')}
                    className={`p-2 rounded-full transition ${
                      darkMode ? 'bg-white/10 hover:bg-white/20' : 'bg-white/70 hover:bg-white'
                    }`}
                    title="View Insights & Charts"
                  >
                    <BarChart3 className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar mt-4">
                  <span
                    className={`shrink-0 inline-flex items-center gap-1.5 text-[11px] font-semibold px-3 py-1.5 rounded-xl tabular-nums ${
                      darkMode ? 'bg-[#111315]/65 text-[#E3E3E3]' : 'bg-white/85 text-[#1F1F1F]'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full bg-[#1E8E3E]" />
                    Income: +{formatILS(analytics.income)}
                  </span>

                  <span
                    className={`shrink-0 inline-flex items-center gap-1.5 text-[11px] font-semibold px-3 py-1.5 rounded-xl tabular-nums ${
                      darkMode ? 'bg-[#111315]/65 text-[#E3E3E3]' : 'bg-white/85 text-[#1F1F1F]'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full bg-[#5F6368]" />
                    Expenses: {formatILS(analytics.expense)}
                  </span>

                  <button
                    type="button"
                    onClick={() => setActivePage('maaser')}
                    className={`shrink-0 inline-flex items-center gap-1.5 text-[11px] font-semibold px-3 py-1.5 rounded-xl tabular-nums ${
                      darkMode ? 'bg-[#111315]/65 text-[#E3E3E3]' : 'bg-white/85 text-[#1F1F1F]'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full bg-[#E37400]" />
                    Ma&apos;aser Due: {formatILS(maaserStats.remainingToGive)}
                  </button>
                </div>
              </div>

              {/* Horizontal Material Filter Chips */}
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
                {[
                  { id: 'all', label: 'All' },
                  { id: 'essential', label: 'Essential' },
                  { id: 'flexible', label: 'Flexible' },
                  { id: 'bills', label: `Bills (${analytics.dueCount})` },
                  { id: 'maaser_jump', label: "Ma'aser" },
                  { id: 'shopping_jump', label: 'Shopping' },
                ].map((chip) => {
                  const isActive = homeFilter === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => {
                        if (chip.id === 'maaser_jump') {
                          setActivePage('maaser');
                          return;
                        }
                        if (chip.id === 'shopping_jump') {
                          setActivePage('shopping');
                          return;
                        }
                        setHomeFilter(chip.id);
                      }}
                      className={`shrink-0 px-4 py-1.5 rounded-full text-xs font-semibold border transition ${
                        isActive ? tonalPillActive : tonalPillIdle
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>

              {/* Recurring Bills Section (Visible on All or Bills filter) */}
              {(homeFilter === 'all' || homeFilter === 'bills') && (
                <section className="space-y-2">
                  <div className="flex justify-between items-center px-1">
                    <span className={`text-[11px] font-bold uppercase tracking-wider ${subText}`}>
                      Recurring Bills ({analytics.dueCount} due)
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowBillModal(true)}
                      className="text-xs font-semibold text-[#0B57D0] hover:underline"
                    >
                      + Add Bill
                    </button>
                  </div>

                  <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-1">
                    {bills.map((b) => {
                      const paid = b.last_paid_month === currentMonthKey();
                      const effectiveDueDay = getClampedBillDueDay(b.due_day);
                      return (
                        <div
                          key={b.id}
                          className={`min-w-[148px] shrink-0 p-3 rounded-2xl border transition ${
                            paid
                              ? cardBg
                              : darkMode
                              ? 'bg-[#1B1E22] border-[#004A77]'
                              : 'bg-white border-[#A8C7FA]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <button
                              type="button"
                              disabled={Boolean(togglingBillIds[b.id])}
                              onClick={() => toggleBillPaid(b)}
                              className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full disabled:opacity-50 ${
                                paid
                                  ? darkMode
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-[#CEEAD6] text-[#0D652D]'
                                  : darkMode
                                  ? 'bg-[#004A77] text-[#C2E7FF]'
                                  : 'bg-[#D3E3FD] text-[#041E49]'
                              }`}
                            >
                              {paid ? (
                                <>
                                  <CheckCircle2 className="w-3 h-3" /> Paid
                                </>
                              ) : (
                                <>
                                  <Clock className="w-3 h-3" /> Due {effectiveDueDay}
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(deletingBillIds[b.id])}
                              onClick={() => handleDeleteBill(b.id)}
                              className="opacity-40 hover:opacity-100 hover:text-rose-500 p-0.5"
                              title="Delete bill"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <p
                            onClick={() => toggleBillPaid(b)}
                            className={`cursor-pointer font-semibold text-xs truncate mt-2 ${
                              paid ? 'line-through opacity-60' : ''
                            }`}
                          >
                            {b.title}
                          </p>
                          <p className="font-bold text-sm tabular-nums mt-0.5">
                            {formatILS(b.amount)}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Gmail Inbox-Style Transactions Feed */}
              {homeFilter !== 'bills' && (
                <section className="space-y-1.5">
                  <div className="flex items-center justify-between px-1">
                    <span className={`text-[11px] font-bold uppercase tracking-wider ${subText}`}>
                      {homeFilter === 'all' ? 'Recent Activity' : `${homeFilter} Activity`}
                    </span>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={openCategoryManager}
                        className="text-xs font-semibold text-[#0B57D0] hover:underline"
                      >
                        Categories
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowFullTxModal(true)}
                        className="text-xs font-semibold text-[#0B57D0] hover:underline"
                      >
                        View All ({transactions.length})
                      </button>
                    </div>
                  </div>

                  <div className={`border rounded-[24px] p-2 ${cardBg}`}>
                    {visibleHomeTransactions.length === 0 ? (
                      <p className={`text-xs text-center py-8 ${subText}`}>
                        {loadingData
                          ? 'Loading activity...'
                          : 'No transactions match this view. Tap + Add Entry below.'}
                      </p>
                    ) : (
                      <div className="divide-y divide-[#E1E5EA]/60 dark:divide-[#2C3036]">
                        {visibleHomeTransactions.map(renderTransactionRow)}
                      </div>
                    )}
                  </div>
                </section>
              )}
            </>
          )}

          {/* ================= BALANCEOS INSIGHTS & GRAPHS ================= */}
          {activePage === 'balance' && activeTab === 'insights' && (
            <>
              <div className="flex items-center justify-between pt-1">
                <div>
                  <h1 className="text-[22px] font-bold tracking-tight">Insights</h1>
                  <p className={`text-xs ${subText}`}>6-month trends &amp; savings simulator</p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('home')}
                  className={`inline-flex items-center gap-1 rounded-full border px-3.5 py-1.5 text-xs font-semibold ${tonalPillIdle}`}
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Ledger
                </button>
              </div>

              <section className={`border rounded-[24px] p-5 space-y-3 ${cardBg}`}>
                <div className="flex justify-between items-center">
                  <div>
                    <h2 className="font-bold text-[15px]">Income vs. Outcome</h2>
                    <p className={`text-[11px] ${subText}`}>Last 6 months</p>
                  </div>
                  <span
                    className={`text-xs font-bold px-3 py-1 rounded-full ${
                      darkMode ? 'bg-[#004A77] text-[#C2E7FF]' : 'bg-[#D3E3FD] text-[#041E49]'
                    }`}
                  >
                    Savings: {analytics.savingsRate}%
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-2 pt-3 items-end h-40">
                  {analytics.monthlyTrend.map((m) => {
                    const maxVal = Math.max(
                      1,
                      ...analytics.monthlyTrend.flatMap((x) => [x.income, x.expense])
                    );
                    const incH = Math.max(8, Math.round((m.income / maxVal) * 100));
                    const expH = Math.max(8, Math.round((m.expense / maxVal) * 100));
                    return (
                      <div key={m.key} className="flex flex-col items-center gap-1.5 h-full justify-end">
                        <div className="flex items-end gap-1 h-28 w-full justify-center">
                          <div
                            className="w-2.5 bg-[#0B57D0] rounded-t-md transition-all"
                            style={{ height: `${incH}%` }}
                            title={`Income: ${formatILS(m.income)}`}
                          />
                          <div
                            className="w-2.5 bg-[#747775] rounded-t-md transition-all"
                            style={{ height: `${expH}%` }}
                            title={`Spent: ${formatILS(m.expense)}`}
                          />
                        </div>
                        <span className={`text-[10px] font-semibold ${subText}`}>{m.label}</span>
                      </div>
                    );
                  })}
                </div>
                <div className={`flex justify-center gap-5 text-xs font-medium ${subText}`}>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#0B57D0]" /> Income
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#747775]" /> Spent
                  </span>
                </div>
              </section>

              <section className={`border rounded-[24px] p-5 space-y-3 ${cardBg}`}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="font-bold text-[15px]">Category Trend</h2>
                    <p className={`text-[11px] ${subText}`}>6-month comparison</p>
                  </div>
                  <select
                    value={selectedTrendCatId}
                    onChange={(e) => setSelectedTrendCatId(e.target.value)}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold border ${
                      darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                    }`}
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-6 gap-2 pt-3 items-end h-36">
                  {analytics.monthlyTrend.map((m) => {
                    const maxCat = Math.max(1, ...analytics.monthlyTrend.map((x) => x.catExpense));
                    const barH = Math.max(8, Math.round((m.catExpense / maxCat) * 100));
                    return (
                      <div key={m.key} className="flex flex-col items-center gap-1 h-full justify-end">
                        <span className="text-[10px] font-semibold tabular-nums">
                          {m.catExpense > 0 ? formatILS(m.catExpense) : '₪0'}
                        </span>
                        <div
                          className="w-full max-w-[28px] bg-[#0B57D0] rounded-t-lg transition-all"
                          style={{ height: `${barH}%` }}
                        />
                        <span className={`text-[10px] font-semibold ${subText}`}>{m.label}</span>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className={`border rounded-[24px] p-5 space-y-3 ${cardBg}`}>
                <h2 className="font-bold text-[15px]">Higher Than 3-Month Avg</h2>
                {analytics.spendMoreOn.length === 0 ? (
                  <p className={`text-xs ${subText}`}>
                    No categories are spiking above your 3-month average right now.
                  </p>
                ) : (
                  analytics.spendMoreOn.map((c) => (
                    <div
                      key={c.id}
                      className="flex justify-between items-center text-xs py-1.5 border-b last:border-b-0 border-[#E1E5EA] dark:border-[#2C3036]"
                    >
                      <span className="font-semibold">{c.name}</span>
                      <span className="font-bold tabular-nums text-[#0B57D0]">
                        +{c.driftPct}% ({formatILS(c.curSpent)} vs {formatILS(c.priorAvg)} avg)
                      </span>
                    </div>
                  ))
                )}
              </section>

              <section className={`border rounded-[24px] p-5 space-y-3.5 ${cardBg}`}>
                <div className="flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-[#0B57D0]" />
                  <h2 className="font-bold text-[15px]">Savings Simulator</h2>
                </div>
                <div className="space-y-3.5">
                  {analytics.spendLessOn.map((cat) => {
                    const pct = cutSliders[cat.id] ?? 15;
                    const base = cat.curSpent || 0;
                    const saved = (base * pct) / 100;
                    return (
                      <div key={cat.id} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="font-semibold">
                            {cat.name} (-{pct}%)
                          </span>
                          <span className="text-[#0B57D0] font-bold tabular-nums">
                            +{formatILS(saved)}/mo
                          </span>
                        </div>
                        <input
                          type="range"
                          min="0"
                          max="50"
                          step="5"
                          value={pct}
                          onChange={(e) =>
                            setCutSliders((prev) => ({ ...prev, [cat.id]: Number(e.target.value) }))
                          }
                          className="w-full accent-[#0B57D0]"
                        />
                      </div>
                    );
                  })}
                </div>

                <div
                  className={`rounded-2xl p-3.5 flex justify-between items-center ${
                    darkMode ? 'bg-[#004A77]/50' : 'bg-[#D3E3FD]'
                  }`}
                >
                  <span className="text-xs font-semibold">Projected Extra Savings</span>
                  <div className="text-right tabular-nums">
                    <p className="text-sm font-extrabold">
                      {formatILS(simulatedMonthlySavings)} / mo
                    </p>
                    <p className={`text-[11px] ${subText}`}>
                      {formatILS(simulatedMonthlySavings * 12)} / year
                    </p>
                  </div>
                </div>
              </section>
            </>
          )}
        </main>

        {/* Gmail Signature Floating Action Button (+ Add Entry) */}
        {activePage === 'balance' && (
          <button
            type="button"
            onClick={() => {
              setScanError('');
              setShowAddModal(true);
            }}
            style={{
              bottom: 'calc(5.25rem + env(safe-area-inset-bottom))',
            }}
            className={`fixed right-5 z-30 h-14 px-5 rounded-2xl font-semibold text-sm shadow-lg flex items-center gap-2 transition active:scale-95 ${
              darkMode
                ? 'bg-[#004A77] text-[#C2E7FF] hover:bg-[#005C94]'
                : 'bg-[#C2E7FF] text-[#001D35] hover:bg-[#B2DDFD]'
            }`}
            title="Add Entry or Scan Receipt"
          >
            <Plus className="w-5 h-5" />
            <span>Add Entry</span>
          </button>
        )}

        {/* Global Floating AI Chat Drawer (Triggered from Search Bar Mic/AI or Button) */}
        {showFloatingAi && activePage !== 'vault' && (
          <div
            style={{
              bottom: 'calc(5.25rem + env(safe-area-inset-bottom))',
            }}
            className={`fixed right-4 left-4 sm:left-auto sm:right-5 sm:w-96 z-40 rounded-[28px] border p-4 shadow-2xl flex flex-col max-h-[68dvh] ${cardBg}`}
          >
            <div className="flex items-center justify-between pb-2.5 border-b border-[#E1E5EA] dark:border-[#2C3036] shrink-0">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#0B57D0]" />
                <span className="font-bold text-xs">BalanceOS AI Assistant</span>
              </div>
              <div className="flex items-center gap-2">
                {isListening && (
                  <span className="text-[10px] font-bold text-[#0B57D0] animate-pulse">
                    Listening...
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setVoiceLang((l) => (l === 'he-IL' ? 'en-US' : 'he-IL'))}
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                    darkMode ? 'border-[#2C3036] bg-[#111315]' : 'border-[#E1E5EA] bg-[#F6F8FC]'
                  }`}
                >
                  {voiceLang === 'he-IL' ? 'עב' : 'EN'}
                </button>
                <button type="button" onClick={() => setShowFloatingAi(false)}>
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar py-2.5 space-y-2">
              {messages.map((m, idx) => (
                <div
                  key={idx}
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed whitespace-pre-line ${
                    m.role === 'user'
                      ? 'bg-[#0B57D0] text-white font-medium ml-auto'
                      : darkMode
                      ? 'bg-[#282D35] text-[#E3E3E3]'
                      : 'bg-[#EAF1FB] text-[#1F1F1F]'
                  }`}
                >
                  {m.text}
                </div>
              ))}
              {chatLoading && <p className={`text-xs ${subText}`}>Thinking...</p>}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendChat();
              }}
              className="flex gap-1.5 pt-1 shrink-0"
            >
              <input
                ref={chatImageInputRef}
                type="file"
                accept="image/*"
                onChange={handleChatReceiptUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => chatImageInputRef.current?.click()}
                disabled={chatLoading}
                className={`p-2.5 rounded-full border shrink-0 ${
                  darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                }`}
                title="Scan receipt"
              >
                <Camera className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={toggleVoiceInput}
                className={`p-2.5 rounded-full border shrink-0 ${
                  isListening
                    ? 'bg-[#0B57D0] text-white border-[#0B57D0] animate-pulse'
                    : darkMode
                    ? 'bg-[#111315] border-[#2C3036]'
                    : 'bg-[#F6F8FC] border-[#E1E5EA]'
                }`}
                title={isListening ? 'Stop recording' : 'Voice input'}
              >
                {isListening ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <input
                type="text"
                placeholder={isListening ? 'Speak now...' : 'Ask or command...'}
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                className={`flex-1 min-w-0 rounded-full px-3.5 py-2 text-xs border focus:outline-none focus:border-[#0B57D0] ${
                  darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                }`}
              />
              <button
                type="submit"
                className="bg-[#0B57D0] hover:bg-[#0842A0] text-white p-2.5 rounded-full shrink-0"
                title="Send"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        )}

        {/* Gmail Material 3 5-Tab Bottom Navigation Bar */}
        <nav
          className={`fixed bottom-0 w-full max-w-md border-t px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] grid grid-cols-5 items-center backdrop-blur-md z-30 ${
            darkMode ? 'bg-[#1B1E22]/95 border-[#2C3036]' : 'bg-[#F0F4F9]/95 border-[#E1E5EA]'
          }`}
        >
          {[
            { id: 'balance', label: 'Balance', Icon: Home },
            { id: 'maaser', label: "Ma'aser", Icon: Heart },
            { id: 'shopping', label: 'Shopping', Icon: ShoppingCart },
            { id: 'recipes', label: 'Recipes', Icon: ChefHat },
            { id: 'vault', label: 'Vault', Icon: Lock },
          ].map(({ id, label, Icon }) => {
            const active = activePage === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  if (id === 'balance' && activePage === 'balance') {
                    setActiveTab((t) => (t === 'home' ? 'insights' : 'home'));
                  } else {
                    setActivePage(id);
                    if (id === 'balance') setActiveTab('home');
                  }
                }}
                className="flex flex-col items-center justify-center gap-1 text-[11px] font-semibold"
              >
                <div
                  className={`px-4 py-1 rounded-full transition ${
                    active
                      ? darkMode
                        ? 'bg-[#004A77] text-[#C2E7FF]'
                        : 'bg-[#D3E3FD] text-[#041E49]'
                      : subText
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <span className={active ? (darkMode ? 'text-[#E3E3E3]' : 'text-[#1F1F1F]') : subText}>
                  {label}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Approved Devices Modal */}
        {showDevicesModal && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-end sm:items-center justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            <div className={`w-full max-w-sm rounded-[28px] p-5 border space-y-3.5 ${cardBg}`}>
              <div className="flex justify-between items-center">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-[#0B57D0]" />
                  <h3 className="font-bold text-sm">Approved Devices ({registeredDevices.length}/3)</h3>
                </div>
                <button type="button" onClick={() => setShowDevicesModal(false)}>
                  <X className="w-5 h-5" />
                </button>
              </div>

              <p className={`text-xs ${subText}`}>
                Register up to 3 devices (your PC, your phone, and your wife&apos;s phone). Once registered, only those devices can open the app.
              </p>

              {deviceStatusMsg && (
                <p
                  className={`text-[11px] p-2.5 rounded-2xl ${
                    darkMode ? 'bg-[#004A77] text-[#C2E7FF]' : 'bg-[#D3E3FD] text-[#041E49]'
                  }`}
                >
                  {deviceStatusMsg}
                </p>
              )}

              <div className="space-y-2">
                {registeredDevices.length === 0 ? (
                  <p className={`text-xs py-2 ${subText}`}>No devices locked yet.</p>
                ) : (
                  registeredDevices.map((d) => (
                    <div
                      key={d.id}
                      className={`flex items-center justify-between rounded-2xl px-3.5 py-2.5 text-xs border ${
                        darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                      }`}
                    >
                      <span className="font-semibold truncate">{d.name || 'Registered Device'}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveDevicePasskey(d.id)}
                        className="p-1 opacity-50 hover:opacity-100 hover:text-rose-500"
                        title="Remove device"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              {registeredDevices.length < 3 && (
                <form onSubmit={handleEnrollDevicePasskey} className="flex gap-2 pt-1">
                  <input
                    type="text"
                    placeholder="Device name (e.g. Levi's PC)"
                    value={newDeviceName}
                    onChange={(e) => setNewDeviceName(e.target.value)}
                    className={`flex-1 rounded-full px-3.5 py-2 text-xs border ${
                      darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                    }`}
                  />
                  <button
                    type="submit"
                    disabled={enrollingDevice}
                    className="bg-[#0B57D0] text-white text-xs font-semibold px-3.5 py-2 rounded-full shrink-0 disabled:opacity-50"
                  >
                    {enrollingDevice ? 'Adding...' : 'Register'}
                  </button>
                </form>
              )}
            </div>
          </div>
        )}

        {/* Full מעשרות Given Modal */}
        {showFullMaaserModal && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-end sm:items-center justify-center p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <div
              className={`w-full max-w-md rounded-[28px] p-5 border flex flex-col max-h-[88dvh] gap-3 ${cardBg}`}
            >
              <div className="flex justify-between items-center shrink-0">
                <div>
                  <h3 className="font-bold text-base">Full מעשרות</h3>
                  <p className="text-[11px] font-semibold text-[#0B57D0] tabular-nums">
                    {maaserFromDate || maaserToDate ? 'Filtered: ' : 'All-Time: '}
                    {formatILS(filteredMaaserGivenTotal)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExportMaaserExcel}
                    className={`text-[11px] font-semibold px-3 py-1.5 rounded-full flex items-center gap-1 ${
                      darkMode ? 'bg-[#004A77] text-[#C2E7FF]' : 'bg-[#D3E3FD] text-[#041E49]'
                    }`}
                  >
                    <Download className="w-3.5 h-3.5" /> Excel
                  </button>
                  <button type="button" onClick={() => setShowFullMaaserModal(false)}>
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 shrink-0">
                <div>
                  <label className={`block text-[10px] font-semibold mb-1 ${subText}`}>From Date</label>
                  <ModernDatePicker
                    value={maaserFromDate}
                    onChange={setMaaserFromDate}
                    placeholder="Start date"
                    allowClear
                    darkMode={darkMode}
                  />
                </div>
                <div>
                  <label className={`block text-[10px] font-semibold mb-1 ${subText}`}>To Date</label>
                  <ModernDatePicker
                    value={maaserToDate}
                    onChange={setMaaserToDate}
                    placeholder="End date"
                    allowClear
                    darkMode={darkMode}
                  />
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar divide-y divide-[#E1E5EA]/60 dark:divide-[#2C3036]">
                {filteredMaaserDonations.map(renderDonationRow)}
              </div>
            </div>
          </div>
        )}

        {/* Add Manual Ma'aser Modal */}
        {showManualMaaserModal && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-end sm:items-center justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            <form
              onSubmit={handleAddManualMaaser}
              className={`w-full max-w-sm rounded-[28px] p-5 border space-y-3.5 max-h-[85dvh] overflow-y-auto no-scrollbar ${cardBg}`}
            >
              <div className="flex justify-between items-center">
                <h3 className="font-bold text-base">Add Manual Ma&apos;aser</h3>
                <button type="button" onClick={() => setShowManualMaaserModal(false)}>
                  <X className="w-5 h-5" />
                </button>
              </div>

              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                required
                onWheel={(e) => e.currentTarget.blur()}
                placeholder="Ma'aser amount in ₪"
                value={manualMaaserAmount}
                onChange={(e) => setManualMaaserAmount(e.target.value)}
                className={`w-full rounded-2xl px-3.5 py-3 text-lg font-extrabold border focus:outline-none focus:border-[#0B57D0] ${
                  darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                }`}
              />

              <ModernDatePicker
                value={manualMaaserDate}
                onChange={setManualMaaserDate}
                placeholder="Date"
                darkMode={darkMode}
              />

              <input
                type="text"
                placeholder="Note / period (e.g., Sept–Oct backlog)"
                value={manualMaaserNote}
                onChange={(e) => setManualMaaserNote(e.target.value)}
                className={`w-full rounded-2xl px-3.5 py-2.5 text-sm border focus:outline-none focus:border-[#0B57D0] ${
                  darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                }`}
              />

              <button
                type="submit"
                disabled={savingManualMaaser}
                className="w-full bg-[#0B57D0] hover:bg-[#0842A0] text-white font-semibold py-3 rounded-full text-sm transition disabled:opacity-50"
              >
                {savingManualMaaser ? 'Saving...' : "Add Manual Ma'aser"}
              </button>

              {manualMaaserEntries.length > 0 && (
                <div className="pt-3 border-t border-[#E1E5EA] dark:border-[#2C3036] space-y-2">
                  <p className={`text-[11px] font-semibold ${subText}`}>
                    Saved Manual Entries ({manualMaaserEntries.length})
                  </p>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto no-scrollbar">
                    {manualMaaserEntries.map((entry) => (
                      <div
                        key={entry.id}
                        className={`flex items-center justify-between rounded-2xl px-3 py-2 text-xs border ${
                          darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                        }`}
                      >
                        <div className="truncate pr-2">
                          <p className="font-semibold truncate">{entry.note}</p>
                          <p className={`text-[10px] ${subText}`}>{formatDisplayDate(entry.date)}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-bold tabular-nums">{formatILS(entry.amount)}</span>
                          <button
                            type="button"
                            onClick={() => handleDeleteManualMaaser(entry.id)}
                            className="p-1 opacity-50 hover:opacity-100 hover:text-rose-500"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </form>
          </div>
        )}

        {/* Full Transactions Modal */}
        {showFullTxModal && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-end sm:items-center justify-center p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <div
              className={`w-full max-w-md rounded-[28px] p-5 border flex flex-col max-h-[88dvh] gap-3 ${cardBg}`}
            >
              <div className="flex justify-between items-center shrink-0">
                <div>
                  <h3 className="font-bold text-base">Full Transactions</h3>
                  <p className={`text-xs ${subText}`}>{filteredFullTransactions.length} entries</p>
                </div>
                <button type="button" onClick={() => setShowFullTxModal(false)}>
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5 shrink-0">
                {[
                  { id: 'all', label: 'All Time' },
                  { id: 'this_month', label: 'This Month' },
                  { id: 'last_month', label: 'Last Month' },
                  { id: 'two_months_ago', label: '2 Months Ago' },
                ].map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyTxPreset(p.id)}
                    className={`shrink-0 whitespace-nowrap text-xs font-semibold px-3.5 py-1.5 rounded-full border transition ${
                      txPreset === p.id ? tonalPillActive : tonalPillIdle
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2 shrink-0">
                <div>
                  <label className={`block text-[10px] font-semibold mb-1 ${subText}`}>From Date</label>
                  <ModernDatePicker
                    value={txFromDate}
                    onChange={(val) => {
                      setTxPreset('custom');
                      setTxFromDate(val);
                    }}
                    placeholder="Start date"
                    allowClear
                    darkMode={darkMode}
                  />
                </div>
                <div>
                  <label className={`block text-[10px] font-semibold mb-1 ${subText}`}>To Date</label>
                  <ModernDatePicker
                    value={txToDate}
                    onChange={(val) => {
                      setTxPreset('custom');
                      setTxToDate(val);
                    }}
                    placeholder="End date"
                    allowClear
                    darkMode={darkMode}
                  />
                </div>
              </div>

              <div className="relative shrink-0">
                <Search className={`w-3.5 h-3.5 absolute left-3.5 top-3 ${subText}`} />
                <input
                  type="text"
                  placeholder="Search note or category..."
                  value={txSearch}
                  onChange={(e) => setTxSearch(e.target.value)}
                  className={`w-full rounded-full pl-9 pr-3 py-2 text-xs border focus:outline-none focus:border-[#0B57D0] ${
                    darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#EAF1FB] border-transparent'
                  }`}
                />
              </div>

              <div
                className={`flex justify-between items-center px-3.5 py-2 rounded-2xl text-xs font-semibold shrink-0 ${
                  darkMode ? 'bg-[#111315]' : 'bg-[#F6F8FC]'
                }`}
              >
                <span className="text-[#137333] dark:text-emerald-400">
                  Income: {formatILS(filteredTxTotals.inc)}
                </span>
                <span className="font-bold">Spent: {formatILS(filteredTxTotals.exp)}</span>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar divide-y divide-[#E1E5EA]/60 dark:divide-[#2C3036] pr-0.5">
                {filteredFullTransactions.length === 0 ? (
                  <p className={`text-xs text-center py-8 ${subText}`}>
                    No transactions match this filter.
                  </p>
                ) : (
                  filteredFullTransactions.map(renderTransactionRow)
                )}
              </div>
            </div>
          </div>
        )}

        {/* Manage Categories Modal */}
        {showCatModal && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-end sm:items-center justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            <form
              onSubmit={handleSaveAllCategories}
              className={`w-full max-w-md rounded-[28px] p-5 border space-y-4 max-h-[85dvh] overflow-y-auto no-scrollbar ${cardBg}`}
            >
              <div className="flex justify-between items-center">
                <div>
                  <h3 className="font-bold text-base">Manage Categories</h3>
                  <p className={`text-xs ${subText}`}>Add, rename, or remove categories</p>
                </div>
                <button type="button" onClick={() => setShowCatModal(false)}>
                  <X className="w-5 h-5" />
                </button>
              </div>

              {catError && (
                <p className="text-xs text-[#B3261E] bg-[#F9DEDC] p-2.5 rounded-2xl">{catError}</p>
              )}

              <div className="space-y-2">
                {editedCats.map((cat, idx) => (
                  <div
                    key={cat.id}
                    className={`p-2.5 rounded-2xl border flex items-center justify-between gap-2 ${
                      darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                    }`}
                  >
                    <input
                      type="text"
                      value={cat.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditedCats((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, name: val } : item))
                        );
                      }}
                      className={`flex-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold border ${
                        darkMode ? 'bg-[#1B1E22] border-[#2C3036]' : 'bg-white border-[#E1E5EA]'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setEditedCats((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, is_essential: !item.is_essential } : item
                          )
                        )
                      }
                      className={`text-[11px] px-2.5 py-1 rounded-full font-semibold ${
                        cat.is_essential ? tonalPillActive : tonalPillIdle
                      }`}
                    >
                      {cat.is_essential ? 'Essential' : 'Flexible'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteCategory(cat.id)}
                      className="p-1.5 opacity-50 hover:opacity-100 hover:text-rose-500"
                      title="Delete category"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="p-3 rounded-2xl border border-dashed border-[#C4C7C5] dark:border-[#3C4043] space-y-2.5">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold">Add New Category</p>
                  <button
                    type="button"
                    onClick={() => setNewCatEssential((v) => !v)}
                    className={`text-[11px] px-2.5 py-0.5 rounded-full font-semibold border ${
                      newCatEssential ? tonalPillActive : tonalPillIdle
                    }`}
                  >
                    {newCatEssential ? 'Essential' : 'Flexible'}
                  </button>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Name (e.g., Water, Health)"
                    value={newCatName}
                    onChange={(e) => setNewCatName(e.target.value)}
                    className={`flex-1 rounded-full px-3.5 py-2 text-xs border ${
                      darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                    }`}
                  />
                  <select
                    value={newCatIcon}
                    onChange={(e) => setNewCatIcon(e.target.value)}
                    className={`rounded-full px-2.5 py-1.5 text-xs border ${
                      darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                    }`}
                  >
                    <option value="Tag">General</option>
                    <option value="Utensils">Food</option>
                    <option value="ShoppingCart">Groceries</option>
                    <option value="Home">Home</option>
                    <option value="Zap">Utilities</option>
                    <option value="Car">Transport</option>
                    <option value="ShoppingBag">Shopping</option>
                  </select>
                  <button
                    type="button"
                    onClick={handleAddCategory}
                    disabled={!newCatName.trim() || savingCats}
                    className={`text-xs font-semibold px-3.5 py-1.5 rounded-full disabled:opacity-40 ${tonalPillActive}`}
                  >
                    + Add
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={savingCats}
                className="w-full bg-[#0B57D0] hover:bg-[#0842A0] text-white font-semibold py-3 rounded-full disabled:opacity-50"
              >
                {savingCats ? 'Saving...' : 'Save Categories'}
              </button>
            </form>
          </div>
        )}

        {/* Add Transaction Modal */}
        {showAddModal && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-end sm:items-center justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            <form
              onSubmit={handleAddTransaction}
              className={`w-full max-w-sm rounded-[28px] p-5 border space-y-3.5 ${cardBg}`}
            >
              <div className="flex justify-between items-center">
                <h3 className="font-bold text-base">New Entry (₪)</h3>
                <button type="button" onClick={() => setShowAddModal(false)}>
                  <X className="w-5 h-5" />
                </button>
              </div>

              <input
                ref={receiptInputRef}
                type="file"
                accept="image/*"
                onChange={handleScanReceiptForModal}
                className="hidden"
              />
              <button
                type="button"
                disabled={scanningReceipt}
                onClick={() => receiptInputRef.current?.click()}
                className={`w-full py-2.5 px-3.5 rounded-full flex items-center justify-center gap-2 text-xs font-semibold transition ${
                  darkMode
                    ? 'bg-[#004A77] text-[#C2E7FF]'
                    : 'bg-[#D3E3FD] text-[#041E49]'
                }`}
              >
                {scanningReceipt ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Reading receipt...</span>
                  </>
                ) : (
                  <>
                    <Camera className="w-4 h-4" />
                    <span>Scan Receipt</span>
                  </>
                )}
              </button>

              {scanError && (
                <p className="text-[11px] text-[#B3261E] bg-[#F9DEDC] px-3 py-1.5 rounded-2xl">
                  {scanError}
                </p>
              )}

              <div className="grid grid-cols-2 gap-2">
                {['expense', 'income'].map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTxType(t)}
                    className={`py-2 rounded-full text-xs font-semibold capitalize border transition ${
                      txType === t ? tonalPillActive : tonalPillIdle
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                required
                onWheel={(e) => e.currentTarget.blur()}
                placeholder="Amount in ₪"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className={`w-full rounded-2xl px-3.5 py-3 text-lg font-extrabold border ${
                  darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                }`}
              />

              {txType === 'expense' && (
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className={`w-full rounded-2xl px-3.5 py-2.5 text-sm font-medium border ${
                    darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                  }`}
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}

              <input
                type="text"
                placeholder={txType === 'income' ? 'Income source' : 'Store / Note'}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className={`w-full rounded-2xl px-3.5 py-2.5 text-sm border ${
                  darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                }`}
              />

              <ModernDatePicker
                value={spentAt}
                onChange={setSpentAt}
                placeholder="Select date"
                darkMode={darkMode}
              />

              <button
                type="submit"
                disabled={submittingTx}
                className="w-full bg-[#0B57D0] hover:bg-[#0842A0] text-white font-semibold py-3 rounded-full disabled:opacity-50"
              >
                {submittingTx ? 'Saving...' : 'Save Entry'}
              </button>
            </form>
          </div>
        )}

        {/* Add Recurring Bill Modal */}
        {showBillModal && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-end sm:items-center justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            <form
              onSubmit={handleAddBill}
              className={`w-full max-w-sm rounded-[28px] p-5 border space-y-3.5 ${cardBg}`}
            >
              <div className="flex justify-between items-center">
                <h3 className="font-bold text-base">Add Recurring Bill</h3>
                <button type="button" onClick={() => setShowBillModal(false)}>
                  <X className="w-5 h-5" />
                </button>
              </div>
              <input
                type="text"
                required
                placeholder="Bill name (e.g., Rent, Arnona, Water)"
                value={billTitle}
                onChange={(e) => setBillTitle(e.target.value)}
                className={`w-full rounded-2xl px-3.5 py-2.5 text-sm border ${
                  darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                }`}
              />
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                required
                onWheel={(e) => e.currentTarget.blur()}
                placeholder="Monthly amount in ₪"
                value={billAmount}
                onChange={(e) => setBillAmount(e.target.value)}
                className={`w-full rounded-2xl px-3.5 py-2.5 text-sm border ${
                  darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                }`}
              />
              <input
                type="number"
                inputMode="numeric"
                min="1"
                max="31"
                required
                onWheel={(e) => e.currentTarget.blur()}
                placeholder="Due day of month (1-31)"
                value={billDueDay}
                onChange={(e) => setBillDueDay(e.target.value)}
                className={`w-full rounded-2xl px-3.5 py-2.5 text-sm border ${
                  darkMode ? 'bg-[#111315] border-[#2C3036]' : 'bg-[#F6F8FC] border-[#E1E5EA]'
                }`}
              />
              <button
                type="submit"
                disabled={submittingBill}
                className="w-full bg-[#0B57D0] hover:bg-[#0842A0] text-white font-semibold py-3 rounded-full disabled:opacity-50"
              >
                {submittingBill ? 'Saving...' : 'Save Bill'}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}