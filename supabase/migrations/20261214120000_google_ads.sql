-- Pilotage de la campagne Google Ads Search. Migration additive.
-- Accès serveur seulement (service_role): aucune politique anon/authenticated,
-- et les privilèges par défaut sont retirés. Aucun droit existant n'est modifié.
--
-- Retour arrière: supabase/rollback/20261214120000_google_ads_down.sql

CREATE TABLE public.google_ads_resources (
  account_id        text NOT NULL,
  campaign_id       text NOT NULL,
  resource_type     text NOT NULL CHECK (resource_type IN ('ad_group','ad','keyword','negative')),
  business_key      text NOT NULL,
  vehicle_id        text,
  resource_name     text NOT NULL,
  content_hash      text,
  applied_status    text NOT NULL CHECK (applied_status IN ('ENABLED','PAUSED','REMOVED')),
  observed_status   text NOT NULL CHECK (observed_status IN ('ENABLED','PAUSED','REMOVED')),
  pause_reason      text CHECK (pause_reason IN
    ('vehicle_withdrawn','destination_unavailable','not_eligible','price_stale','group_empty','capacity')),
  manual_hold       boolean NOT NULL DEFAULT false,
  last_operation_at timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, campaign_id, resource_type, business_key),
  -- Une ressource Google ne se rattache qu'à une seule clé métier.
  UNIQUE (resource_name)
);

CREATE TABLE public.google_ads_runs (
  id           uuid PRIMARY KEY,
  account_id   text NOT NULL,
  campaign_id  text NOT NULL,
  mode         text NOT NULL,
  source_cycle text,
  started_at   timestamptz NOT NULL,
  finished_at  timestamptz,
  status       text NOT NULL CHECK (status IN ('running','ok','partial','failed','blocked')),
  counts       jsonb NOT NULL DEFAULT '{}'::jsonb,
  plan         jsonb,
  error        text
);
CREATE INDEX google_ads_runs_started_idx ON public.google_ads_runs (account_id, campaign_id, started_at DESC);

CREATE TABLE public.google_ads_operations (
  id            uuid PRIMARY KEY,
  run_id        uuid NOT NULL REFERENCES public.google_ads_runs(id) ON DELETE CASCADE,
  account_id    text NOT NULL,
  campaign_id   text NOT NULL,
  operation_id  text NOT NULL,
  resource_type text NOT NULL,
  business_key  text NOT NULL,
  status        text NOT NULL CHECK (status IN ('pending','confirmed','failed','uncertain')),
  content_hash  text,
  error         text,
  request_id    text,
  at            timestamptz NOT NULL
);
CREATE INDEX google_ads_operations_scope_idx ON public.google_ads_operations (account_id, campaign_id, at);

CREATE TABLE public.google_ads_state (
  account_id  text NOT NULL,
  campaign_id text NOT NULL,
  state       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, campaign_id)
);

CREATE TABLE public.google_ads_alerts (
  dedupe_key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.google_ads_reports (
  account_id  text NOT NULL,
  campaign_id text NOT NULL,
  week_start  date NOT NULL,
  claimed_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  PRIMARY KEY (account_id, campaign_id, week_start)
);

CREATE TABLE public.google_ads_leases (
  name       text PRIMARY KEY,
  owner      text NOT NULL,
  expires_at timestamptz NOT NULL
);

-- Mesure: identifiants publicitaires seulement, après consentement. Aucun gclid,
-- aucune coordonnée, aucun message.
CREATE TABLE public.google_ads_lead_attribution (
  lead_id        uuid PRIMARY KEY REFERENCES public.lead(id) ON DELETE CASCADE,
  vehicle_id     text NOT NULL,
  campaign_id    text,
  ad_group_id    text,
  ad_id          text,
  conversion_uid uuid NOT NULL UNIQUE,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX google_ads_lead_attribution_created_idx ON public.google_ads_lead_attribution (created_at);

CREATE TABLE public.google_ads_phone_clicks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id  text NOT NULL,
  campaign_id text,
  ad_group_id text,
  ad_id       text,
  clicked_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX google_ads_phone_clicks_at_idx ON public.google_ads_phone_clicks (clicked_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'google_ads_resources','google_ads_runs','google_ads_operations','google_ads_state',
    'google_ads_alerts','google_ads_reports','google_ads_leases',
    'google_ads_lead_attribution','google_ads_phone_clicks'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', t);
  END LOOP;
END $$;

-- Bail atomique renouvelable. L'heure est celle de la base, pas des clients.
CREATE FUNCTION public.google_ads_acquire_lease(p_name text, p_owner text, p_ttl_ms integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.google_ads_leases AS l (name, owner, expires_at)
  VALUES (p_name, p_owner, now() + make_interval(secs => p_ttl_ms / 1000.0))
  ON CONFLICT (name) DO UPDATE
    SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
    WHERE l.owner = EXCLUDED.owner OR l.expires_at <= now();
  RETURN FOUND;
END $$;

CREATE FUNCTION public.google_ads_renew_lease(p_name text, p_owner text, p_ttl_ms integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  UPDATE public.google_ads_leases
     SET expires_at = now() + make_interval(secs => p_ttl_ms / 1000.0)
   WHERE name = p_name AND owner = p_owner AND expires_at > now();
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION public.google_ads_acquire_lease(text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.google_ads_renew_lease(text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.google_ads_acquire_lease(text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.google_ads_renew_lease(text, text, integer) TO service_role;
