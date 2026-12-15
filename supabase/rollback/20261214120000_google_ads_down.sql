-- Retour arrière de 20261214120000_google_ads.sql. Arrêter d'abord le processus
-- pacman-google-ads et mettre la campagne en pause dans Google Ads.
-- Détruit l'historique de pilotage et les attributions; `lead` n'est pas touchée.
DROP FUNCTION IF EXISTS public.google_ads_acquire_lease(text, text, integer);
DROP FUNCTION IF EXISTS public.google_ads_renew_lease(text, text, integer);
DROP TABLE IF EXISTS
  public.google_ads_phone_clicks,
  public.google_ads_lead_attribution,
  public.google_ads_leases,
  public.google_ads_reports,
  public.google_ads_alerts,
  public.google_ads_state,
  public.google_ads_operations,
  public.google_ads_runs,
  public.google_ads_resources;
