import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest'];

const jsonResponse = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

const isValidMoneyAmount = (val: unknown): val is number => {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 && n <= 1000000;
};

const b64OrUrlToBytes = (str: string): Uint8Array => {
  const b64 = str
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(str.length / 4) * 4, '=');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
};

const bytesToStdBase64 = (bytes: Uint8Array): string => {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
};

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
};

const derToRawEcdsa = (der: Uint8Array): Uint8Array => {
  if (der[0] !== 0x30) throw new Error('Invalid DER signature');
  let offset = 2;
  if (der[1] & 0x80) offset += der[1] & 0x7f;
  if (der[offset] !== 0x02) throw new Error('Invalid DER r');
  const rLen = der[offset + 1];
  const r = der.slice(offset + 2, offset + 2 + rLen);
  offset += 2 + rLen;
  if (der[offset] !== 0x02) throw new Error('Invalid DER s');
  const sLen = der[offset + 1];
  const s = der.slice(offset + 2, offset + 2 + sLen);

  const raw = new Uint8Array(64);
  const rTrim = r.length > 32 ? r.slice(r.length - 32) : r;
  const sTrim = s.length > 32 ? s.slice(s.length - 32) : s;
  raw.set(rTrim, 32 - rTrim.length);
  raw.set(sTrim, 64 - sTrim.length);
  return raw;
};

async function callGemini(apiKey: string, parts: unknown[], systemInstruction: string) {
  let lastErr = 'No Gemini models responded';

  for (const model of MODELS) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(25000),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction }] },
            contents: [{ role: 'user', parts }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json',
            },
          }),
        }
      );

      if (!res.ok) {
        lastErr = `${model}: ${res.status} ${await res.text()}`;
        continue;
      }

      const data = await res.json();
      const candidateParts = data?.candidates?.[0]?.content?.parts || [];
      const textPart =
        candidateParts.find((p: any) => typeof p?.text === 'string' && !p?.thought) ||
        candidateParts.find((p: any) => typeof p?.text === 'string');
      const rawText = textPart?.text?.trim();

      if (rawText) {
        const cleaned = rawText
          .replace(/^```json\s*/i, '')
          .replace(/```\s*$/, '')
          .trim();
        return JSON.parse(cleaned);
      }
    } catch (err) {
      lastErr = `${model}: ${(err as Error).message}`;
    }
  }

  throw new Error(lastErr);
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const authHeader = req.headers.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();

    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const {
      data: { user },
    } = token ? await supabase.auth.getUser(token) : { data: { user: null } };
    if (!user) throw new Error('Unauthorized — please sign out and sign back in');

    const body = await req.json();
    const { message = '', history = [], context = {}, imageBase64, mimeType, mode } = body;

    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const adminSupabase = serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : null;

    const getJwtSessionId = (authHeaderStr: string): string | null => {
      try {
        const rawToken = authHeaderStr.replace(/^Bearer\s+/i, '').trim();
        const parts = rawToken.split('.');
        if (parts.length < 2) return null;
        const claims = JSON.parse(new TextDecoder().decode(b64OrUrlToBytes(parts[1])));
        return typeof claims?.session_id === 'string' && claims.session_id ? claims.session_id : null;
      } catch {
        return null;
      }
    };

    // Mode 0A: Issue single-use server WebAuthn challenge
    if (mode === 'webauthn_challenge') {
      const purpose = body.purpose === 'register' ? 'register' : 'authenticate';
      const challenge = bytesToStdBase64(crypto.getRandomValues(new Uint8Array(32)));

      await supabase
        .from('webauthn_challenges')
        .delete()
        .eq('user_id', user.id)
        .lt('expires_at', new Date().toISOString());

      const { data: chalRow, error: chalErr } = await supabase
        .from('webauthn_challenges')
        .insert({ user_id: user.id, challenge, purpose })
        .select('id, challenge')
        .single();

      if (chalErr || !chalRow) {
        return jsonResponse({ error: chalErr?.message || 'Failed to create passkey challenge' });
      }
      return jsonResponse({ challengeId: chalRow.id, challenge: chalRow.challenge });
    }

    // Mode 0B: Cryptographically verify WebAuthn assertion signature & bind to server session
    if (mode === 'webauthn_verify') {
      const { challengeId, credentialId, authenticatorData, clientDataJSON, signature } = body;
      if (!challengeId || !credentialId || !authenticatorData || !clientDataJSON || !signature) {
        return jsonResponse({ error: 'Missing WebAuthn verification fields' });
      }

      const { data: chalRow, error: chalErr } = await supabase
        .from('webauthn_challenges')
        .select('*')
        .eq('id', challengeId)
        .eq('user_id', user.id)
        .eq('purpose', 'authenticate')
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();

      // Always delete challenge immediately (strictly single-use)
      await supabase.from('webauthn_challenges').delete().eq('id', challengeId);

      if (chalErr || !chalRow) {
        return jsonResponse({ error: 'Passkey challenge expired or invalid. Please try again.' });
      }

      const clientDataBytes = b64OrUrlToBytes(clientDataJSON);
      const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes));

      const expectedChalBytes = b64OrUrlToBytes(chalRow.challenge);
      const receivedChalBytes = b64OrUrlToBytes(String(clientData.challenge || ''));
      if (clientData.type !== 'webauthn.get' || !bytesEqual(expectedChalBytes, receivedChalBytes)) {
        return jsonResponse({ error: 'Passkey challenge mismatch' });
      }

      const reqOrigin = req.headers.get('origin');
      if (reqOrigin && clientData.origin !== reqOrigin) {
        return jsonResponse({ error: 'Passkey origin mismatch' });
      }

      const incomingCredBytes = b64OrUrlToBytes(credentialId);
      const { data: credRows, error: credErr } = await supabase
        .from('webauthn_credentials')
        .select('*');

      if (credErr || !credRows?.length) {
        return jsonResponse({ error: 'No registered devices found' });
      }

      const credRow = credRows.find((row: any) => {
        try {
          return (
            row.credential_id === credentialId ||
            bytesEqual(b64OrUrlToBytes(row.credential_id), incomingCredBytes)
          );
        } catch {
          return false;
        }
      });

      if (!credRow) {
        return jsonResponse({ error: 'Unrecognized device passkey' });
      }

      const authDataBytes = b64OrUrlToBytes(authenticatorData);
      if (authDataBytes.length < 37) {
        return jsonResponse({ error: 'Invalid authenticator data' });
      }

      const expectedRpHost = new URL(clientData.origin).hostname;
      const expectedRpIdHash = new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(expectedRpHost))
      );
      if (!bytesEqual(authDataBytes.slice(0, 32), expectedRpIdHash)) {
        return jsonResponse({ error: 'Passkey RP ID mismatch' });
      }

      const flags = authDataBytes[32];
      const userPresent = (flags & 0x01) !== 0;
      const userVerified = (flags & 0x04) !== 0;
      if (!userPresent || !userVerified) {
        return jsonResponse({ error: 'Biometric or device PIN verification is required' });
      }

      const clientDataHash = new Uint8Array(
        await crypto.subtle.digest('SHA-256', clientDataBytes)
      );
      const signedData = new Uint8Array(authDataBytes.length + clientDataHash.length);
      signedData.set(authDataBytes, 0);
      signedData.set(clientDataHash, authDataBytes.length);

      const spkiBytes = b64OrUrlToBytes(credRow.public_key);
      const sigBytes = b64OrUrlToBytes(signature);
      let isValid = false;

      try {
        const ecKey = await crypto.subtle.importKey(
          'spki',
          spkiBytes,
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify']
        );
        const rawSig = derToRawEcdsa(sigBytes);
        isValid = await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          ecKey,
          rawSig,
          signedData
        );
      } catch {
        const rsaKey = await crypto.subtle.importKey(
          'spki',
          spkiBytes,
          { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
          false,
          ['verify']
        );
        isValid = await crypto.subtle.verify(
          { name: 'RSASSA-PKCS1-v1_5' },
          rsaKey,
          sigBytes,
          signedData
        );
      }

      if (!isValid) {
        return jsonResponse({ error: 'Cryptographic passkey verification failed' });
      }

      const sessionId = getJwtSessionId(authHeader);
      if (!adminSupabase || !sessionId) {
        return jsonResponse({ error: 'Server session approval unavailable' });
      }

      const view = new DataView(authDataBytes.buffer, authDataBytes.byteOffset + 33, 4);
      const nextSignCount = view.getUint32(0, false);
      if (nextSignCount > Number(credRow.sign_count || 0)) {
        await adminSupabase
          .from('webauthn_credentials')
          .update({ sign_count: nextSignCount })
          .eq('id', credRow.id);
      }

      const { error: approveErr } = await adminSupabase.rpc('approve_device_session', {
        p_session_id: sessionId,
        p_user_id: user.id,
        p_credential_id: credRow.credential_id,
      });
      if (approveErr) {
        return jsonResponse({ error: approveErr.message || 'Could not approve device session' });
      }

      return jsonResponse({ verified: true });
    }

    // Mode 0C: Server-verified passkey registration (enforces challenge, origin, max 3 devices, & prior passkey check)
    if (mode === 'webauthn_register') {
      const { challengeId, credentialId, publicKey, clientDataJSON, deviceLabel } = body;
      if (!challengeId || !credentialId || !publicKey || !clientDataJSON) {
        return jsonResponse({ error: 'Missing passkey registration fields' });
      }
      if (!adminSupabase) {
        return jsonResponse({ error: 'Server registration unavailable' });
      }

      const { data: chalRow, error: chalErr } = await supabase
        .from('webauthn_challenges')
        .select('*')
        .eq('id', challengeId)
        .eq('user_id', user.id)
        .eq('purpose', 'register')
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();

      await supabase.from('webauthn_challenges').delete().eq('id', challengeId);

      if (chalErr || !chalRow) {
        return jsonResponse({ error: 'Registration challenge expired or invalid' });
      }

      const clientDataBytes = b64OrUrlToBytes(clientDataJSON);
      const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes));
      const expectedChalBytes = b64OrUrlToBytes(chalRow.challenge);
      const receivedChalBytes = b64OrUrlToBytes(String(clientData.challenge || ''));

      if (clientData.type !== 'webauthn.create' || !bytesEqual(expectedChalBytes, receivedChalBytes)) {
        return jsonResponse({ error: 'Registration challenge mismatch' });
      }

      const reqOrigin = req.headers.get('origin');
      if (reqOrigin && clientData.origin !== reqOrigin) {
        return jsonResponse({ error: 'Registration origin mismatch' });
      }

      const sessionId = getJwtSessionId(authHeader);
      const { data: regDevice, error: regErr } = await adminSupabase.rpc(
        'register_webauthn_credential',
        {
          p_user_id: user.id,
          p_session_id: sessionId,
          p_credential_id: credentialId,
          p_public_key: publicKey,
          p_device_label: String(deviceLabel || 'Registered Device').slice(0, 80),
        }
      );

      if (regErr) {
        return jsonResponse({ error: regErr.message || 'Could not register device' });
      }

      return jsonResponse({ registered: true, device: regDevice });
    }

    const apiKey = Deno.env.get('GEMINI_API_KEY');
    if (!apiKey) throw new Error('Missing GEMINI_API_KEY secret in Supabase');

    // Mode 1: Extract Recipe from Screenshot
    if (mode === 'extract_recipe' && imageBase64) {
      const recipeExtractPrompt = `You are an expert OCR and recipe parser. Carefully read ALL text in this recipe image (English or Hebrew, including multi-column infographics, Instagram posts, or recipe cards).
Extract:
- "title": The clean recipe title (e.g. "Chocolate Chip Cookies").
- "category": Must be either "Baking" (cookies, cakes, breads, pastries, desserts) or "Cooking" (savory dishes, mains, salads, soups, sides).
- "ingredients": Array of strings, each with quantity + ingredient (e.g. "280 g all-purpose flour"). Do NOT list kitchen tools/equipment as ingredients.
- "steps": Array of step-by-step directions in order.

Return ONLY a single JSON object (not an array):
{
  "title": "string",
  "category": "Baking" | "Cooking",
  "ingredients": ["string"],
  "steps": ["string"]
}`;

      const rawExtracted = await callGemini(
        apiKey,
        [
          { text: 'Read every word in this recipe image and extract title, category, ingredients, and steps.' },
          { inlineData: { mimeType: mimeType || 'image/jpeg', data: imageBase64 } },
        ],
        recipeExtractPrompt
      );

      const item = Array.isArray(rawExtracted)
        ? rawExtracted[0]
        : rawExtracted?.recipe || rawExtracted;

      const normalized = {
        title: String(item?.title || item?.name || '').trim().slice(0, 160),
        category: String(item?.category || '').toLowerCase().includes('cook') ? 'Cooking' : 'Baking',
        ingredients: Array.isArray(item?.ingredients) ? item.ingredients : [],
        steps: Array.isArray(item?.steps)
          ? item.steps
          : Array.isArray(item?.directions)
          ? item.directions
          : Array.isArray(item?.instructions)
          ? item.instructions
          : [],
      };

      return jsonResponse(normalized);
    }

    // Mode 1B: Simplify recipe lines into clean grocery items
    if (mode === 'clean_ingredients' && Array.isArray(body.ingredients)) {
      const cleanPrompt = `Convert each recipe ingredient line into a short, clean grocery store item name (in the same language as the input, English or Hebrew).
Rules:
- Remove quantities, units, fractions, prep notes, parentheses, and adjectives (e.g., "3 cups old-fashioned rolled oats" -> "oats", "1/2 cup almonds (sliced or roughly chopped)" -> "almonds", "1/2 teaspoon fine sea salt" -> "salt").
- If there is an "or" option (e.g., "maple syrup or honey"), pick the primary first item ("maple syrup").
- Return ONLY a JSON object: { "items": ["string"] }`;

      const cleaned = await callGemini(
        apiKey,
        [{ text: JSON.stringify(body.ingredients.slice(0, 60)) }],
        cleanPrompt
      );

      const items = Array.isArray(cleaned?.items)
        ? cleaned.items.map((x: unknown) => String(x || '').trim().slice(0, 120)).filter(Boolean)
        : body.ingredients;

      return jsonResponse({ items });
    }

    const [mRes, cRes, tRes, bRes, dRes, slRes, siRes, recRes] = await Promise.all([
      supabase.from('household_members').select('user_id, household_id').eq('user_id', user.id),
      supabase.from('categories').select('id, name, monthly_budget, is_essential'),
      supabase
        .from('transactions')
        .select('id, amount, type, note, spent_at, category_id')
        .order('spent_at', { ascending: false })
        .limit(80),
      supabase.from('recurring_bills').select('id, title, amount, due_day, last_paid_month'),
      supabase
        .from('maaser_donations')
        .select('id, recipient, amount, donated_at')
        .order('donated_at', { ascending: false })
        .limit(50),
      supabase.from('shopping_lists').select('id, name, is_quick'),
      supabase.from('shopping_items').select('id, list_id, name, in_cart'),
      supabase
        .from('recipes')
        .select('id, title, category, ingredients, steps')
        .order('created_at', { ascending: false })
        .limit(50),
    ]);

    const myMember = (mRes.data || []).find((m: any) => m.user_id === user.id);
    const householdId = myMember?.household_id || null;
    const categories = cRes.data || [];
    const transactions = tRes.data || [];
    const bills = bRes.data || [];
    const donations = dRes.data || [];
    const shoppingLists = slRes.data || [];
    const shoppingItems = siRes.data || [];
    const recipes = recRes.data || [];

    const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

    // Mode 2: Scan Receipt
    if (mode === 'scan_receipt' && imageBase64) {
      const scanPrompt = `You are a receipt scanner for an Israeli household finance app (currency ₪ ILS).
Today's date is ${todayStr}.
Available categories: ${JSON.stringify(categories)}.

Examine the receipt image (which may be in Hebrew or English) and extract:
1. "note": The clean store/merchant name (e.g., "Rami Levy", "Super-Pharm", "Shufersal", "Aroma"). Keep it short and clear.
2. "amount": The final total amount paid as a positive number (look for סה"כ לתשלום, סה"כ, TOTAL).
3. "spent_at": Receipt date formatted as YYYY-MM-DD (if not visible or unreadable, use "${todayStr}").
4. "category_id": The matching "id" from Available categories that best fits the purchase, or null if none fit.

Return ONLY valid JSON:
{ "note": string, "amount": number, "spent_at": string, "category_id": string | null }`;

      const receipt = await callGemini(
        apiKey,
        [
          { text: 'Extract the store name, total amount, date, and category from this receipt.' },
          { inlineData: { mimeType: mimeType || 'image/jpeg', data: imageBase64 } },
        ],
        scanPrompt
      );

      return jsonResponse({ receipt });
    }

    // Mode 3: Full-App AI Assistant
    const chatSystemPrompt = `You are BalanceOS AI Assistant, a helpful household assistant for an Israeli household app (currency ₪ ILS). You understand both English and Hebrew fluently—reply in the same language the user used.
Today's date is ${todayStr}.
Current active screen: ${context?.activePage || 'balance'}

=== BALANCEOS APP CAPABILITIES GUIDE ===
What the app CAN do (use this to answer "how do I..." or "can I do X on this app?" questions):
1. BalanceOS (Home & Insights):
  - Track monthly net balance, income, expenses, and Safe-to-Spend per day.
  - Log expenses/income manually (+ button), by voice (Hebrew עב or English EN), or by scanning a receipt photo.
  - Manage custom spending categories (mark as Essential or Flexible) via "Edit" on Spending by Category.
  - Track Fixed Recurring Bills with monthly Paid/Due toggles.
  - View Full Transactions with date filters and search.
  - Insights tab: 6-month Income vs. Outcome chart, Category Trend chart, Higher Than 3-Month Avg alerts, and an interactive Savings Simulator.
2. מעשרות (Ma'aser):
  - Automatically calculates 10% of all logged positive income.
  - Supports "Add Manual Ma'aser" for extra obligations, logging donations to deduct from the Ma'aser balance, date filtering, and exporting all donations to Excel (CSV).
3. Shopping List:
  - "Quick List" for fast one-off items + custom saved lists (e.g., Supermarket, Shabbat) with "Shop" mode, In Cart check-off, Clear Checked, and Reset.
  - Users can ask you in chat/voice to add items to Quick List or any named shopping list.
4. Recipes:
  - Save, search, edit, and organize recipes under "Baking" or "Cooking", extract recipes from screenshots, and send selected ingredients directly to a shopping list ("To List").
  - Users can ask you in chat/voice to save a new recipe or check existing recipes.
5. Vault & Security:
  - Client-side encrypted storage for IDs, cards, and documents, plus up to 3 registered device passkeys (Face ID, Touch ID, Windows Hello, or QR).
  - For privacy and encryption, the AI assistant CANNOT view or edit Vault contents.

What the app CANNOT do (be honest and helpful if asked):
- No automatic bank or credit card syncing (transactions are entered manually, by voice, or by receipt scan).
- Supports only Israeli Shekel (₪ ILS), not multi-currency conversion.
- Maximum of 3 registered device passkeys at once.
- AI cannot read encrypted Vault items or delete/edit existing database rows from chat (users delete/edit directly in each screen).

=== LIVE HOUSEHOLD DATA (NON-VAULT) ===
Monthly Summary: ${JSON.stringify(context?.monthlySummary || {})}
Ma'aser Stats: ${JSON.stringify(context?.maaserStats || {})}
Categories: ${JSON.stringify(categories)}
Recurring Bills: ${JSON.stringify(bills)}
Recent 80 Transactions: ${JSON.stringify(transactions)}
Recent Ma'aser Donations: ${JSON.stringify(donations)}
Shopping Lists: ${JSON.stringify(shoppingLists)}
Shopping Items: ${JSON.stringify(shoppingItems)}
Saved Recipes: ${JSON.stringify(recipes)}
Recent Chat History: ${JSON.stringify(Array.isArray(history) ? history.slice(-8) : [])}

=== ACTION RULES ===
Choose ONE "action" and return ONLY valid JSON:
1. "add_transaction": User wants to log/add an expense or income (via text, voice, or receipt photo). Populate "transaction" with exact amount, type ("expense" or "income"), clean merchant/note, matching category_id, and spent_at (YYYY-MM-DD, default "${todayStr}").
2. "add_shopping_items": User wants to add one or more items to a shopping list (in English or Hebrew). Populate "shopping" with "items" (array of clean item strings) and "target_list_name" (exact name of the matching list from Shopping Lists, or "Quick List" if they didn't specify a list).
3. "add_recipe": User asks to save/add a recipe (or asks you to create and save a recipe to their app). Populate "recipe" with "title", "category" ("Baking" or "Cooking"), "ingredients" (array of strings), and "steps" (array of strings).
4. "add_maaser_donation": User asks to log/deduct a Ma'aser (מעשרות) donation. Populate "donation" with "recipient", "amount", and "donated_at" (YYYY-MM-DD, default "${todayStr}").
5. "add_bill": User asks to add a recurring monthly bill. Populate "bill" with "title", "amount", and "due_day" (1-31, default 10).
6. "none": User is asking a question about their finances, Ma'aser, shopping lists, recipes, or asking a general question about how BalanceOS works / whether something is possible on the app. Answer clearly, warmly, and concisely in "reply".

Return ONLY valid JSON matching this schema:
{
  "reply": "string",
  "action": "none" | "add_transaction" | "add_shopping_items" | "add_recipe" | "add_maaser_donation" | "add_bill",
  "transaction": {
    "type": "expense" | "income",
    "amount": number,
    "note": "string",
    "category_id": "string or null",
    "spent_at": "YYYY-MM-DD"
  },
  "shopping": {
    "target_list_name": "string",
    "items": ["string"]
  },
  "recipe": {
    "title": "string",
    "category": "Baking" | "Cooking",
    "ingredients": ["string"],
    "steps": ["string"]
  },
  "donation": {
    "recipient": "string",
    "amount": number,
    "donated_at": "YYYY-MM-DD"
  },
  "bill": {
    "title": "string",
    "amount": number,
    "due_day": number
  }
}`;

    const parts: unknown[] = [
      { text: String(message || 'Please scan this receipt and log the expense.').slice(0, 2000) },
    ];
    if (imageBase64) {
      parts.push({ inlineData: { mimeType: mimeType || 'image/jpeg', data: imageBase64 } });
    }

    const aiResult = await callGemini(apiKey, parts, chatSystemPrompt);
    let mutated = false;
    let actionError = '';

    const insertRow = async (table: string, basePayload: Record<string, unknown>) => {
      const withHh = householdId ? { ...basePayload, household_id: householdId } : basePayload;
      const res = await supabase.from(table).insert(withHh);
      if (res.error && res.error.code === '42703' && householdId) {
        return await supabase.from(table).insert(basePayload);
      }
      return res;
    };

    if (aiResult?.action === 'add_transaction' && isValidMoneyAmount(aiResult?.transaction?.amount)) {
      const tx = aiResult.transaction;
      const validCatId =
        tx.type === 'income'
          ? null
          : categories.some((c: any) => c.id === tx.category_id)
          ? tx.category_id
          : null;
      const rawDate = String(tx.spent_at || '').slice(0, 10);
      const validSpentAt = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayStr;
      const { error: insertErr } = await insertRow('transactions', {
        user_id: user.id,
        type: tx.type === 'income' ? 'income' : 'expense',
        amount: Math.round(Number(tx.amount) * 100) / 100,
        note: String(tx.note || 'Expense').trim().slice(0, 200),
        category_id: validCatId,
        spent_at: validSpentAt,
      });
      if (!insertErr) mutated = true;
      else actionError = insertErr.message;
    }

    if (
      aiResult?.action === 'add_shopping_items' &&
      Array.isArray(aiResult?.shopping?.items) &&
      aiResult.shopping.items.length > 0
    ) {
      const cleanItems = aiResult.shopping.items
        .map((i: unknown) => String(i || '').trim().slice(0, 120))
        .filter(Boolean)
        .slice(0, 50);

      if (cleanItems.length > 0) {
        const requestedName = String(aiResult.shopping.target_list_name || '').trim().slice(0, 100);
        const isQuickReq = !requestedName || requestedName.toLowerCase() === 'quick list';

        let targetList = isQuickReq
          ? shoppingLists.find((l: any) => l.is_quick)
          : shoppingLists.find(
              (l: any) => String(l.name || '').trim().toLowerCase() === requestedName.toLowerCase()
            );

        if (!targetList) {
          const newListBase: Record<string, unknown> = {
            user_id: user.id,
            name: isQuickReq ? 'Quick List' : requestedName,
            is_quick: isQuickReq,
          };
          let listRes = await supabase
            .from('shopping_lists')
            .insert(householdId ? { ...newListBase, household_id: householdId } : newListBase)
            .select()
            .single();
          if (listRes.error && listRes.error.code === '42703' && householdId) {
            listRes = await supabase.from('shopping_lists').insert(newListBase).select().single();
          }
          if (listRes.error && listRes.error.code === '23505' && isQuickReq) {
            const existingRes = await supabase
              .from('shopping_lists')
              .select('id, name, is_quick')
              .eq('is_quick', true)
              .limit(1)
              .single();
            targetList = existingRes.data;
          } else {
            targetList = listRes.data;
          }
        }

        if (targetList?.id) {
          const rows = cleanItems.map((name: string) => ({
            list_id: targetList.id,
            name,
            in_cart: false,
          }));
          const { error: shopErr } = await supabase.from('shopping_items').insert(rows);
          if (!shopErr) mutated = true;
          else actionError = shopErr.message;
        }
      }
    }

    if (aiResult?.action === 'add_recipe' && String(aiResult?.recipe?.title || '').trim()) {
      const rec = aiResult.recipe;
      const cleanTitle = String(rec.title).trim().slice(0, 160);
      const cleanCat =
        String(rec.category || '').toLowerCase().includes('bak') ? 'Baking' : 'Cooking';
      const ingArr = Array.isArray(rec.ingredients)
        ? rec.ingredients.map((x: unknown) => String(x || '').trim().slice(0, 200)).filter(Boolean)
        : [];
      const stepArr = Array.isArray(rec.steps)
        ? rec.steps.map((x: unknown) => String(x || '').trim().slice(0, 1000)).filter(Boolean)
        : [];

      const recipePayload: Record<string, unknown> = {
        user_id: user.id,
        title: cleanTitle,
        category: cleanCat,
        ingredients: ingArr,
        steps: stepArr,
      };
      if (householdId) recipePayload.household_id = householdId;

      let { error: recErr } = await supabase.from('recipes').insert(recipePayload);
      if (recErr && recErr.code === '42703') {
        const { household_id: _omit, ...noHousehold } = recipePayload;
        const retry = await supabase.from('recipes').insert(noHousehold);
        recErr = retry.error;
      }
      if (recErr && (recErr.code === '22P02' || recErr.code === '42804')) {
        const { household_id: _omit, ...base } = recipePayload;
        const retry = await supabase.from('recipes').insert({
          ...base,
          ingredients: ingArr.join('\n'),
          steps: stepArr.join('\n'),
        });
        recErr = retry.error;
      }
      if (!recErr) mutated = true;
      else actionError = recErr.message;
    }

    if (
      aiResult?.action === 'add_maaser_donation' &&
      isValidMoneyAmount(aiResult?.donation?.amount)
    ) {
      const don = aiResult.donation;
      const rawDonDate = String(don.donated_at || '').slice(0, 10);
      const validDonDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDonDate) ? rawDonDate : todayStr;
      const { error: donErr } = await insertRow('maaser_donations', {
        user_id: user.id,
        recipient: String(don.recipient || 'Charity').trim().slice(0, 160),
        amount: Math.round(Number(don.amount) * 100) / 100,
        donated_at: validDonDate,
      });
      if (!donErr) mutated = true;
      else actionError = donErr.message;
    }

    if (
      aiResult?.action === 'add_bill' &&
      String(aiResult?.bill?.title || '').trim() &&
      isValidMoneyAmount(aiResult?.bill?.amount)
    ) {
      const b = aiResult.bill;
      const clampedDay = Math.max(1, Math.min(31, parseInt(String(b.due_day || 10), 10) || 10));
      const { error: billErr } = await insertRow('recurring_bills', {
        user_id: user.id,
        title: String(b.title).trim().slice(0, 120),
        amount: Math.round(Number(b.amount) * 100) / 100,
        due_day: clampedDay,
      });
      if (!billErr) mutated = true;
      else actionError = billErr.message;
    }

    return jsonResponse({
      reply: actionError ? `Could not save to database: ${actionError}` : aiResult?.reply || 'Done!',
      mutated,
    });
  } catch (err) {
    const errMsg = (err as Error).message || 'Unknown error';
    return jsonResponse({ error: errMsg, reply: `Error: ${errMsg}` });
  }
});