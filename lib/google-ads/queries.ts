/**
 * Requêtes GAQL. Chaque champ est vérifié par les tests contre le document de
 * découverte officiel (tests/fixtures/google-ads-discovery-v26.json).
 */
const id = (v: string) => {
  if (!/^\d+$/.test(v)) throw new Error("identifiant de campagne invalide");
  return v;
};
const date = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error("date invalide");
  return v;
};
const period = (from: string, to: string) => `segments.date BETWEEN '${date(from)}' AND '${date(to)}'`;
const METRICS = "metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions";

export const QUERIES = {
  account: () =>
    "SELECT customer.id, customer.currency_code, customer.time_zone, customer.test_account, customer.final_url_suffix, customer.auto_tagging_enabled FROM customer LIMIT 1",
  campaign: (c: string) =>
    "SELECT campaign.id, campaign.resource_name, campaign.status, campaign.advertising_channel_type, " +
    "campaign.network_settings.target_google_search, campaign.network_settings.target_search_network, " +
    "campaign.network_settings.target_content_network, campaign.network_settings.target_partner_search_network, " +
    "campaign.geo_target_type_setting.positive_geo_target_type, campaign.bidding_strategy_type, " +
    "campaign.target_spend.cpc_bid_ceiling_micros, campaign.final_url_suffix, campaign.contains_eu_political_advertising, " +
    "campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.explicitly_shared, " +
    "campaign_budget.reference_count, campaign_budget.period " +
    `FROM campaign WHERE campaign.id = ${id(c)}`,
  campaignCriteria: (c: string) =>
    "SELECT campaign_criterion.resource_name, campaign_criterion.type, campaign_criterion.negative, " +
    "campaign_criterion.location.geo_target_constant, campaign_criterion.language.language_constant, " +
    "campaign_criterion.keyword.text, campaign_criterion.keyword.match_type " +
    `FROM campaign_criterion WHERE campaign.id = ${id(c)} AND campaign_criterion.status != 'REMOVED'`,
  adGroups: (c: string) =>
    "SELECT ad_group.resource_name, ad_group.name, ad_group.status, ad_group.url_custom_parameters, " +
    `ad_group.final_url_suffix FROM ad_group WHERE campaign.id = ${id(c)}`,
  ads: (c: string) =>
    "SELECT ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.ad_group, ad_group_ad.ad.resource_name, " +
    "ad_group_ad.ad.url_custom_parameters, ad_group_ad.ad.final_urls, " +
    "ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, " +
    "ad_group_ad.ad.responsive_search_ad.path1, ad_group_ad.ad.responsive_search_ad.path2, " +
    "ad_group_ad.policy_summary.approval_status, ad_group_ad.policy_summary.review_status, " +
    `ad_group_ad.policy_summary.policy_topic_entries FROM ad_group_ad WHERE campaign.id = ${id(c)}`,
  keywords: (c: string) =>
    "SELECT ad_group_criterion.resource_name, ad_group_criterion.ad_group, ad_group_criterion.keyword.text, " +
    "ad_group_criterion.keyword.match_type, ad_group_criterion.status FROM ad_group_criterion " +
    `WHERE campaign.id = ${id(c)} AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = FALSE`,
  metrics: (c: string, from: string, to: string) =>
    `SELECT ${METRICS} FROM campaign WHERE campaign.id = ${id(c)} AND ${period(from, to)}`,
  phoneCalls: (c: string, from: string, to: string) =>
    `SELECT metrics.phone_calls FROM campaign WHERE campaign.id = ${id(c)} AND ${period(from, to)}`,
  metricsByAd: (c: string, from: string, to: string) =>
    `SELECT ad_group.name, ad_group_ad.ad.resource_name, ${METRICS} FROM ad_group_ad ` +
    `WHERE campaign.id = ${id(c)} AND ${period(from, to)}`,
  searchTerms: (c: string, from: string, to: string) =>
    "SELECT search_term_view.search_term, metrics.cost_micros, metrics.clicks, metrics.conversions " +
    `FROM search_term_view WHERE campaign.id = ${id(c)} AND ${period(from, to)} ` +
    "ORDER BY metrics.cost_micros DESC LIMIT 50",
};
