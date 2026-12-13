-- =============================================================================
-- BalanceOS Supabase Security Audit, Function Hardening, and RLS Migration
-- Target path in repo: supabase/security_policies_and_functions.sql
--
-- Safety & Separation Guarantees:
-- 1. Zero API keys, service-role secrets, passwords, or personal/financial data.
-- 2. Section 1 is COMMENTED OUT documentation of observed prior state (no-op).
-- 3. Section 2 performs the executable migration inside a transaction.
-- 4. Do NOT treat security issues as resolved until verified via the read-only
--    verification script and live testing with authenticated/unauthenticated/other-user
--    and other-household contexts.
-- =============================================================================


-- =============================================================================
-- SECTION 1: DOCUMENTATION OF PRIOR OBSERVED STATE (COMMENTED / NO-OP)
-- =============================================================================
/*
Observed prior function definitions:
- is_device_verified():
    STABLE SECURITY DEFINER, SET search_path TO 'public'.
    Returns false if auth.uid() IS NULL.
    Checks public.webauthn_credentials for user_id = auth.uid() OR
    household_id IN (SELECT public.my_household_ids()).
    Returns true when no credentials exist (initial enrollment bootstrap).
    When credentials exist, reads auth.jwt() ->> 'session_id', parses uuid,
    and checks public.verified_device_sessions for matching session_id,
    user_id = auth.uid(), and expires_at > now().

- approve_device_session(p_session_id uuid, p_user_id uuid, p_credential_id text):
    SECURITY DEFINER, SET search_path TO 'public'.
    Previously lacked strict caller identity verification (auth.uid() = p_user_id)
    and JWT session_id binding, and had EXECUTE revoked from anon/authenticated
    in pg_proc output.

- register_webauthn_credential(p_user_id uuid, p_session_id uuid, p_credential_id text, p_public_key text, p_device_label text):
    SECURITY DEFINER, SET search_path TO 'public'.
    Previously lacked explicit auth.uid() = COALESCE(p_user_id, auth.uid()) check,
    JWT session_id binding when session_id is supplied, and strict non-empty
    credential/public_key checks.

- append_vault_item_photos(p_item_id uuid, p_new_photos jsonb):
    SECURITY INVOKER, SET search_path TO 'public'.
    Previously checked auth.uid() IS NOT NULL and jsonb_typeof = 'array', but did
    not explicitly check public.is_device_verified(), non-empty array length, or
    explicit household/owner ownership in the UPDATE WHERE clause.

Observed prior RLS issues from pg_policies export:
- Overly permissive policies using (auth.role() = 'authenticated'::text) on
  recipes, shopping_items, and shopping_lists.
- Redundant/conflicting ALL policies omitting is_device_verified() on categories,
  maaser_donations, recurring_bills, shopping_items, transactions, and vault_items.
- Overlapping policies on household_members and households.
- Storage policies (storage.objects) were not included in the prior pg_policies
  export and must be explicitly scoped to authenticated users, verified devices,
  and owning user/household folders.
*/


-- =============================================================================
-- SECTION 2: EXECUTABLE SECURITY MIGRATION
-- =============================================================================
BEGIN;

-- -----------------------------------------------------------------------------
-- 2.1 Supporting Indexes (Idempotent)
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_household_members_user_household
  ON public.household_members (user_id, household_id);

CREATE INDEX IF NOT EXISTS idx_household_members_household_user
  ON public.household_members (household_id, user_id);

CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_user_id
  ON public.webauthn_credentials (user_id);

CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_household_id
  ON public.webauthn_credentials (household_id)
  WHERE household_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_verified_device_sessions_lookup
  ON public.verified_device_sessions (session_id, user_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_verified_device_sessions_expires_at
  ON public.verified_device_sessions (expires_at);


-- -----------------------------------------------------------------------------
-- 2.2 Helper: Safe JWT Session UUID Extraction
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_jwt_session_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_raw text;
BEGIN
  v_raw := NULLIF(btrim(COALESCE(auth.jwt() ->> 'session_id', '')), '');
  IF v_raw IS NULL THEN
    RETURN NULL;
  END IF;

  BEGIN
    RETURN v_raw::uuid;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;
END;
$$;


-- -----------------------------------------------------------------------------
-- 2.3 Hardened Function: is_device_verified()
-- Review notes:
-- - Denies unauthenticated callers (auth.uid() IS NULL -> false).
-- - Permits initial setup only when zero WebAuthn credentials exist for the
--   current user or their households.
-- - Once any passkey exists, requires an active, non-expired row in
--   public.verified_device_sessions for auth.uid() and the JWT session_id.
--   Note: If a JWT lacks a session_id claim, this returns false rather than
--   falling back to any unexpired session for the user.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_device_verified()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_jwt_session_id uuid;
  v_has_devices boolean;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.webauthn_credentials wc
    WHERE wc.user_id = v_uid
       OR (
         wc.household_id IS NOT NULL
         AND wc.household_id IN (SELECT public.my_household_ids())
       )
  ) INTO v_has_devices;

  IF NOT COALESCE(v_has_devices, false) THEN
    RETURN true;
  END IF;

  v_jwt_session_id := public.current_jwt_session_id();
  IF v_jwt_session_id IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.verified_device_sessions vds
    WHERE vds.session_id = v_jwt_session_id
      AND vds.user_id = v_uid
      AND vds.expires_at > now()
  );
END;
$$;


-- -----------------------------------------------------------------------------
-- 2.4 Hardened Function: is_current_device_approved()
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_current_device_approved()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN false;
  END IF;
  RETURN public.is_device_verified();
END;
$$;


-- -----------------------------------------------------------------------------
-- 2.5 Hardened Function: approve_device_session(uuid, uuid, text)
-- Authorization fixes:
-- - Requires authenticated caller (auth.uid() IS NOT NULL).
-- - Enforces p_user_id = auth.uid().
-- - If JWT session_id is present, requires p_session_id = jwt session_id.
-- - Requires credential_id to belong to caller or caller's household.
-- - Direct EXECUTE is revoked from anon and authenticated (Edge Function /
--   service_role only).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approve_device_session(
  p_session_id uuid,
  p_user_id uuid,
  p_credential_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_uid uuid := auth.uid();
  v_jwt_session_id uuid := public.current_jwt_session_id();
  v_clean_cred_id text := btrim(COALESCE(p_credential_id, ''));
  v_allowed boolean;
BEGIN
  IF v_caller_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_session_id IS NULL OR p_user_id IS NULL OR v_clean_cred_id = '' THEN
    RAISE EXCEPTION 'Missing session or credential parameters';
  END IF;

  IF p_user_id <> v_caller_uid THEN
    RAISE EXCEPTION 'Cannot approve session for another user';
  END IF;

  IF v_jwt_session_id IS NOT NULL AND p_session_id <> v_jwt_session_id THEN
    RAISE EXCEPTION 'Session ID does not match active JWT session';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.webauthn_credentials wc
    WHERE wc.credential_id = v_clean_cred_id
      AND (
        wc.user_id = v_caller_uid
        OR (
          wc.household_id IS NOT NULL
          AND wc.household_id IN (
            SELECT hm.household_id
            FROM public.household_members hm
            WHERE hm.user_id = v_caller_uid
              AND hm.household_id IS NOT NULL
          )
        )
      )
  ) INTO v_allowed;

  IF NOT COALESCE(v_allowed, false) THEN
    RAISE EXCEPTION 'Credential does not belong to user or household';
  END IF;

  DELETE FROM public.verified_device_sessions
  WHERE expires_at <= now();

  INSERT INTO public.verified_device_sessions (
    session_id,
    user_id,
    credential_id,
    verified_at,
    expires_at
  )
  VALUES (
    p_session_id,
    v_caller_uid,
    v_clean_cred_id,
    now(),
    now() + interval '12 hours'
  )
  ON CONFLICT (session_id) DO UPDATE
    SET user_id = EXCLUDED.user_id,
        credential_id = EXCLUDED.credential_id,
        verified_at = now(),
        expires_at = now() + interval '12 hours';

  RETURN true;
END;
$$;


-- -----------------------------------------------------------------------------
-- 2.6 Hardened Function: register_webauthn_credential(uuid, uuid, text, text, text)
-- Authorization fixes:
-- - Requires authenticated caller (auth.uid() IS NOT NULL).
-- - Enforces COALESCE(p_user_id, auth.uid()) = auth.uid().
-- - Rejects blank credential_id or public_key.
-- - Enforces household/user max of 3 registered credentials.
-- - When credentials already exist, requires an active, unexpired verified
--   session for auth.uid() matching p_session_id (and matching JWT session_id
--   when present).
-- - Direct EXECUTE is revoked from anon and authenticated.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_webauthn_credential(
  p_user_id uuid,
  p_session_id uuid,
  p_credential_id text,
  p_public_key text,
  p_device_label text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_uid uuid := auth.uid();
  v_target_uid uuid;
  v_jwt_session_id uuid := public.current_jwt_session_id();
  v_hh_id uuid;
  v_existing_count integer;
  v_session_verified boolean := false;
  v_clean_cred_id text := btrim(COALESCE(p_credential_id, ''));
  v_clean_pub_key text := btrim(COALESCE(p_public_key, ''));
  v_inserted public.webauthn_credentials%ROWTYPE;
BEGIN
  IF v_caller_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  v_target_uid := COALESCE(p_user_id, v_caller_uid);
  IF v_target_uid <> v_caller_uid THEN
    RAISE EXCEPTION 'Cannot register credential for another user';
  END IF;

  IF v_clean_cred_id = '' OR v_clean_pub_key = '' THEN
    RAISE EXCEPTION 'Credential ID and public key are required';
  END IF;

  SELECT hm.household_id INTO v_hh_id
  FROM public.household_members hm
  WHERE hm.user_id = v_caller_uid
    AND hm.household_id IS NOT NULL
  ORDER BY hm.household_id
  LIMIT 1;

  IF v_hh_id IS NOT NULL THEN
    SELECT COUNT(*) INTO v_existing_count
    FROM public.webauthn_credentials wc
    WHERE wc.household_id = v_hh_id;
  ELSE
    SELECT COUNT(*) INTO v_existing_count
    FROM public.webauthn_credentials wc
    WHERE wc.user_id = v_caller_uid;
  END IF;

  IF v_existing_count >= 3 THEN
    RAISE EXCEPTION 'Maximum of 3 registered devices reached';
  END IF;

  IF v_existing_count > 0 THEN
    IF p_session_id IS NULL THEN
      RAISE EXCEPTION 'Verified session ID is required to enroll an additional device';
    END IF;

    IF v_jwt_session_id IS NOT NULL AND p_session_id <> v_jwt_session_id THEN
      RAISE EXCEPTION 'Session ID does not match active JWT session';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.verified_device_sessions vds
      WHERE vds.session_id = p_session_id
        AND vds.user_id = v_caller_uid
        AND vds.expires_at > now()
    ) INTO v_session_verified;

    IF NOT COALESCE(v_session_verified, false) THEN
      RAISE EXCEPTION 'Verify an existing passkey before registering an additional device';
    END IF;
  END IF;

  INSERT INTO public.webauthn_credentials (
    user_id,
    household_id,
    credential_id,
    public_key,
    device_label
  )
  VALUES (
    v_caller_uid,
    v_hh_id,
    v_clean_cred_id,
    v_clean_pub_key,
    COALESCE(NULLIF(btrim(COALESCE(p_device_label, '')), ''), 'Registered Device')
  )
  RETURNING * INTO v_inserted;

  IF p_session_id IS NOT NULL THEN
    PERFORM public.approve_device_session(p_session_id, v_caller_uid, v_clean_cred_id);
  END IF;

  RETURN jsonb_build_object(
    'id', v_inserted.id,
    'credential_id', v_inserted.credential_id,
    'device_label', v_inserted.device_label,
    'created_at', v_inserted.created_at
  );
END;
$$;


-- -----------------------------------------------------------------------------
-- 2.7 Hardened Function: append_vault_item_photos(uuid, jsonb)
-- Review notes:
-- - Enforces authentication and verified device session (is_device_verified()).
-- - Requires non-null item ID and non-empty JSON array payload.
-- - Explicitly checks item ownership or household membership in WHERE in
--   addition to RLS on vault_items.
-- - Note: If vault_items.photos is stored as a non-array JSON type or text,
--   adjust the cast/concatenation safely for your exact column type.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.append_vault_item_photos(
  p_item_id uuid,
  p_new_photos jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_updated jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public.is_device_verified() THEN
    RAISE EXCEPTION 'Verified device session required';
  END IF;

  IF p_item_id IS NULL THEN
    RAISE EXCEPTION 'Vault item ID is required';
  END IF;

  IF p_new_photos IS NULL OR jsonb_typeof(p_new_photos) <> 'array' OR jsonb_array_length(p_new_photos) = 0 THEN
    RAISE EXCEPTION 'p_new_photos must be a non-empty JSON array';
  END IF;

  UPDATE public.vault_items vi
  SET photos = COALESCE(vi.photos::jsonb, '[]'::jsonb) || p_new_photos
  WHERE vi.id = p_item_id
    AND (
      vi.user_id = v_uid
      OR (
        vi.household_id IS NOT NULL
        AND vi.household_id IN (SELECT public.my_household_ids())
      )
    )
  RETURNING vi.photos::jsonb INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vault item not found or access denied';
  END IF;

  RETURN v_updated;
END;
$$;


-- -----------------------------------------------------------------------------
-- 2.8 Explicit Function Privileges (GRANT / REVOKE)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.current_jwt_session_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_jwt_session_id() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_device_verified() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_device_verified() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_current_device_approved() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_current_device_approved() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.approve_device_session(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_device_session(uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.register_webauthn_credential(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_webauthn_credential(uuid, uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.append_vault_item_photos(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.append_vault_item_photos(uuid, jsonb) TO authenticated, service_role;


-- -----------------------------------------------------------------------------
-- 2.9 RLS Policies: Households & Membership
-- -----------------------------------------------------------------------------
ALTER TABLE public.households ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Authenticated create household" ON public.households;
DROP POLICY IF EXISTS "Members read households" ON public.households;
DROP POLICY IF EXISTS "Members update households" ON public.households;
DROP POLICY IF EXISTS "households_select" ON public.households;
DROP POLICY IF EXISTS "households_select_member" ON public.households;
DROP POLICY IF EXISTS "households_insert_auth" ON public.households;
DROP POLICY IF EXISTS "households_update_member" ON public.households;

CREATE POLICY "households_select_member"
  ON public.households
  FOR SELECT
  TO authenticated
  USING (
    public.is_device_verified()
    AND id IN (SELECT public.my_household_ids())
  );

CREATE POLICY "households_insert_auth"
  ON public.households
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND public.is_device_verified()
  );

CREATE POLICY "households_update_member"
  ON public.households
  FOR UPDATE
  TO authenticated
  USING (
    public.is_device_verified()
    AND id IN (SELECT public.my_household_ids())
  )
  WITH CHECK (
    public.is_device_verified()
    AND id IN (SELECT public.my_household_ids())
  );


ALTER TABLE public.household_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Members delete household_members" ON public.household_members;
DROP POLICY IF EXISTS "Members insert household_members safely" ON public.household_members;
DROP POLICY IF EXISTS "Members read household_members" ON public.household_members;
DROP POLICY IF EXISTS "Members update household_members" ON public.household_members;
DROP POLICY IF EXISTS "household_members_access" ON public.household_members;
DROP POLICY IF EXISTS "members_select" ON public.household_members;
DROP POLICY IF EXISTS "household_members_select" ON public.household_members;
DROP POLICY IF EXISTS "household_members_insert_self_or_member" ON public.household_members;
DROP POLICY IF EXISTS "household_members_update_member" ON public.household_members;
DROP POLICY IF EXISTS "household_members_delete_self_or_member" ON public.household_members;

CREATE POLICY "household_members_select"
  ON public.household_members
  FOR SELECT
  TO authenticated
  USING (
    public.is_device_verified()
    AND (
      user_id = auth.uid()
      OR household_id IN (SELECT public.my_household_ids())
    )
  );

CREATE POLICY "household_members_insert_self_or_member"
  ON public.household_members
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_device_verified()
    AND (
      (
        user_id = auth.uid()
        AND NOT EXISTS (
          SELECT 1
          FROM public.household_members hm
          WHERE hm.household_id = household_members.household_id
        )
      )
      OR (
        household_id IN (SELECT public.my_household_ids())
      )
    )
  );

CREATE POLICY "household_members_update_member"
  ON public.household_members
  FOR UPDATE
  TO authenticated
  USING (
    public.is_device_verified()
    AND household_id IN (SELECT public.my_household_ids())
  )
  WITH CHECK (
    public.is_device_verified()
    AND household_id IN (SELECT public.my_household_ids())
  );

CREATE POLICY "household_members_delete_self_or_member"
  ON public.household_members
  FOR DELETE
  TO authenticated
  USING (
    public.is_device_verified()
    AND (
      user_id = auth.uid()
      OR household_id IN (SELECT public.my_household_ids())
    )
  );


-- -----------------------------------------------------------------------------
-- 2.10 RLS Policies: Finance, Maaser, Shopping, Recipes, and Vault
-- -----------------------------------------------------------------------------
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "categories_all" ON public.categories;
DROP POLICY IF EXISTS "household_isolation" ON public.categories;

CREATE POLICY "household_isolation"
  ON public.categories
  FOR ALL
  TO authenticated
  USING (
    public.is_device_verified()
    AND household_id IN (SELECT public.my_household_ids())
  )
  WITH CHECK (
    public.is_device_verified()
    AND household_id IN (SELECT public.my_household_ids())
  );


ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "transactions_all" ON public.transactions;
DROP POLICY IF EXISTS "household_isolation" ON public.transactions;

CREATE POLICY "household_isolation"
  ON public.transactions
  FOR ALL
  TO authenticated
  USING (
    public.is_device_verified()
    AND (
      (household_id IS NOT NULL AND household_id IN (SELECT public.my_household_ids()))
      OR (household_id IS NULL AND user_id = auth.uid())
    )
  )
  WITH CHECK (
    public.is_device_verified()
    AND user_id = auth.uid()
    AND (
      household_id IS NULL
      OR household_id IN (SELECT public.my_household_ids())
    )
  );

ALTER TABLE public.recurring_bills ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bills_all" ON public.recurring_bills;
DROP POLICY IF EXISTS "household_isolation" ON public.recurring_bills;

CREATE POLICY "household_isolation"
  ON public.recurring_bills
  FOR ALL
  TO authenticated
  USING (
    public.is_device_verified()
    AND household_id IN (SELECT public.my_household_ids())
  )
  WITH CHECK (
    public.is_device_verified()
    AND household_id IN (SELECT public.my_household_ids())
  );


ALTER TABLE public.maaser_donations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Household members can manage maaser_donations" ON public.maaser_donations;
DROP POLICY IF EXISTS "household_isolation" ON public.maaser_donations;

CREATE POLICY "household_isolation"
  ON public.maaser_donations
  FOR ALL
  TO authenticated
  USING (
    public.is_device_verified()
    AND (
      (household_id IS NOT NULL AND household_id IN (SELECT public.my_household_ids()))
      OR (household_id IS NULL AND user_id = auth.uid())
    )
  )
  WITH CHECK (
    public.is_device_verified()
    AND user_id = auth.uid()
    AND (
      household_id IS NULL
      OR household_id IN (SELECT public.my_household_ids())
    )
  );


ALTER TABLE public.maaser_manual_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "household_isolation" ON public.maaser_manual_entries;

CREATE POLICY "household_isolation"
  ON public.maaser_manual_entries
  FOR ALL
  TO authenticated
  USING (
    public.is_device_verified()
    AND (
      (household_id IS NOT NULL AND household_id IN (SELECT public.my_household_ids()))
      OR (household_id IS NULL AND user_id = auth.uid())
    )
  )
  WITH CHECK (
    public.is_device_verified()
    AND user_id = auth.uid()
    AND (
      household_id IS NULL
      OR household_id IN (SELECT public.my_household_ids())
    )
  );


ALTER TABLE public.shopping_lists ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Allow authenticated shopping_lists" ON public.shopping_lists;
DROP POLICY IF EXISTS "household_isolation" ON public.shopping_lists;

CREATE POLICY "household_isolation"
  ON public.shopping_lists
  FOR ALL
  TO authenticated
  USING (
    public.is_device_verified()
    AND (
      (household_id IS NOT NULL AND household_id IN (SELECT public.my_household_ids()))
      OR (household_id IS NULL AND user_id = auth.uid())
    )
  )
  WITH CHECK (
    public.is_device_verified()
    AND user_id = auth.uid()
    AND (
      household_id IS NULL
      OR household_id IN (SELECT public.my_household_ids())
    )
  );


ALTER TABLE public.shopping_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Allow authenticated shopping_items" ON public.shopping_items;
DROP POLICY IF EXISTS "shopping_items_household_isolation" ON public.shopping_items;
DROP POLICY IF EXISTS "household_isolation" ON public.shopping_items;

CREATE POLICY "household_isolation"
  ON public.shopping_items
  FOR ALL
  TO authenticated
  USING (
    public.is_device_verified()
    AND list_id IN (
      SELECT sl.id
      FROM public.shopping_lists sl
      WHERE (sl.household_id IS NOT NULL AND sl.household_id IN (SELECT public.my_household_ids()))
         OR (sl.household_id IS NULL AND sl.user_id = auth.uid())
    )
  )
  WITH CHECK (
    public.is_device_verified()
    AND list_id IN (
      SELECT sl.id
      FROM public.shopping_lists sl
      WHERE (sl.household_id IS NOT NULL AND sl.household_id IN (SELECT public.my_household_ids()))
         OR (sl.household_id IS NULL AND sl.user_id = auth.uid())
    )
  );


ALTER TABLE public.recipes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Allow authenticated recipes" ON public.recipes;
DROP POLICY IF EXISTS "household_isolation" ON public.recipes;

CREATE POLICY "household_isolation"
  ON public.recipes
  FOR ALL
  TO authenticated
  USING (
    public.is_device_verified()
    AND (
      (household_id IS NOT NULL AND household_id IN (SELECT public.my_household_ids()))
      OR (household_id IS NULL AND user_id = auth.uid())
    )
  )
  WITH CHECK (
    public.is_device_verified()
    AND user_id = auth.uid()
    AND (
      household_id IS NULL
      OR household_id IN (SELECT public.my_household_ids())
    )
  );


ALTER TABLE public.vault_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own vault items" ON public.vault_items;
DROP POLICY IF EXISTS "household_isolation" ON public.vault_items;

CREATE POLICY "household_isolation"
  ON public.vault_items
  FOR ALL
  TO authenticated
  USING (
    public.is_device_verified()
    AND (
      (household_id IS NOT NULL AND household_id IN (SELECT public.my_household_ids()))
      OR (household_id IS NULL AND user_id = auth.uid())
    )
  )
  WITH CHECK (
    public.is_device_verified()
    AND user_id = auth.uid()
    AND (
      household_id IS NULL
      OR household_id IN (SELECT public.my_household_ids())
    )
  );


-- -----------------------------------------------------------------------------
-- 2.11 RLS Policies: WebAuthn Credentials, Sessions, Challenges & Aux Tables
-- -----------------------------------------------------------------------------
ALTER TABLE public.webauthn_credentials ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Household reads webauthn_credentials" ON public.webauthn_credentials;
DROP POLICY IF EXISTS "Verified household deletes webauthn_credentials" ON public.webauthn_credentials;
DROP POLICY IF EXISTS "webauthn_credentials_select" ON public.webauthn_credentials;
DROP POLICY IF EXISTS "webauthn_credentials_delete" ON public.webauthn_credentials;

CREATE POLICY "webauthn_credentials_select"
  ON public.webauthn_credentials
  FOR SELECT
  TO authenticated
  USING (
    public.is_device_verified()
    AND (
      user_id = auth.uid()
      OR (household_id IS NOT NULL AND household_id IN (SELECT public.my_household_ids()))
    )
  );

CREATE POLICY "webauthn_credentials_delete"
  ON public.webauthn_credentials
  FOR DELETE
  TO authenticated
  USING (
    public.is_device_verified()
    AND (
      user_id = auth.uid()
      OR (household_id IS NOT NULL AND household_id IN (SELECT public.my_household_ids()))
    )
  );


ALTER TABLE public.verified_device_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own verified device sessions" ON public.verified_device_sessions;
DROP POLICY IF EXISTS "verified_device_sessions_select" ON public.verified_device_sessions;

CREATE POLICY "verified_device_sessions_select"
  ON public.verified_device_sessions
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());


ALTER TABLE public.webauthn_challenges ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "own_challenges" ON public.webauthn_challenges;

CREATE POLICY "own_challenges"
  ON public.webauthn_challenges
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());


DO $$
BEGIN
  IF to_regclass('public.approved_devices') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.approved_devices ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Users manage own devices" ON public.approved_devices';
    EXECUTE $pol$
      CREATE POLICY "Users manage own devices"
        ON public.approved_devices
        FOR ALL
        TO authenticated
        USING (public.is_device_verified() AND user_id = auth.uid())
        WITH CHECK (public.is_device_verified() AND user_id = auth.uid())
    $pol$;
  END IF;

  IF to_regclass('public.user_passkeys') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.user_passkeys ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Users manage own passkeys" ON public.user_passkeys';
    EXECUTE $pol$
      CREATE POLICY "Users manage own passkeys"
        ON public.user_passkeys
        FOR ALL
        TO authenticated
        USING (public.is_device_verified() AND user_id = auth.uid())
        WITH CHECK (public.is_device_verified() AND user_id = auth.uid())
    $pol$;
  END IF;
END;
$$;


-- -----------------------------------------------------------------------------
-- 2.12 Supabase Storage Policies (storage.objects)
-- Adjust bucket_id values if your buckets use different names.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS "balanceos_storage_select" ON storage.objects';
    EXECUTE 'DROP POLICY IF EXISTS "balanceos_storage_insert" ON storage.objects';
    EXECUTE 'DROP POLICY IF EXISTS "balanceos_storage_update" ON storage.objects';
    EXECUTE 'DROP POLICY IF EXISTS "balanceos_storage_delete" ON storage.objects';

    EXECUTE $pol$
      CREATE POLICY "balanceos_storage_select"
        ON storage.objects
        FOR SELECT
        TO authenticated
        USING (
          bucket_id IN ('vault', 'vault-photos', 'receipts')
          AND public.is_device_verified()
          AND (
            owner = auth.uid()
            OR (storage.foldername(name))[1] = auth.uid()::text
            OR (storage.foldername(name))[1] IN (
              SELECT hm.household_id::text
              FROM public.household_members hm
              WHERE hm.user_id = auth.uid()
                AND hm.household_id IS NOT NULL
            )
          )
        )
    $pol$;

    EXECUTE $pol$
      CREATE POLICY "balanceos_storage_insert"
        ON storage.objects
        FOR INSERT
        TO authenticated
        WITH CHECK (
          bucket_id IN ('vault', 'vault-photos', 'receipts')
          AND public.is_device_verified()
          AND (
            (storage.foldername(name))[1] = auth.uid()::text
            OR (storage.foldername(name))[1] IN (
              SELECT hm.household_id::text
              FROM public.household_members hm
              WHERE hm.user_id = auth.uid()
                AND hm.household_id IS NOT NULL
            )
          )
        )
    $pol$;

    EXECUTE $pol$
      CREATE POLICY "balanceos_storage_update"
        ON storage.objects
        FOR UPDATE
        TO authenticated
        USING (
          bucket_id IN ('vault', 'vault-photos', 'receipts')
          AND public.is_device_verified()
          AND (
            owner = auth.uid()
            OR (storage.foldername(name))[1] = auth.uid()::text
            OR (storage.foldername(name))[1] IN (
              SELECT hm.household_id::text
              FROM public.household_members hm
              WHERE hm.user_id = auth.uid()
                AND hm.household_id IS NOT NULL
            )
          )
        )
        WITH CHECK (
          bucket_id IN ('vault', 'vault-photos', 'receipts')
          AND public.is_device_verified()
          AND (
            owner = auth.uid()
            OR (storage.foldername(name))[1] = auth.uid()::text
            OR (storage.foldername(name))[1] IN (
              SELECT hm.household_id::text
              FROM public.household_members hm
              WHERE hm.user_id = auth.uid()
                AND hm.household_id IS NOT NULL
            )
          )
        )
    $pol$;

    EXECUTE $pol$
      CREATE POLICY "balanceos_storage_delete"
        ON storage.objects
        FOR DELETE
        TO authenticated
        USING (
          bucket_id IN ('vault', 'vault-photos', 'receipts')
          AND public.is_device_verified()
          AND (
            owner = auth.uid()
            OR (storage.foldername(name))[1] = auth.uid()::text
            OR (storage.foldername(name))[1] IN (
              SELECT hm.household_id::text
              FROM public.household_members hm
              WHERE hm.user_id = auth.uid()
                AND hm.household_id IS NOT NULL
            )
          )
        )
    $pol$;
  END IF;
END;
$$;

COMMIT;