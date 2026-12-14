import { OWNER_PARAM } from "./constants";
import type { AdsGateway, CampaignMetrics, MutationOp } from "./gateway";
import { QUERIES } from "./queries";
import type { RestClient } from "./rest-client";
import type { AdContent, ObservedState, RemoteStatus } from "./types";

/** Traduction entre nos opérations et l'API REST. Les int64 arrivent en chaînes. */

interface Param {
  key?: string;
  value?: string;
}
type Row = {
  customer?: { id?: string; currencyCode?: string; timeZone?: string; testAccount?: boolean; finalUrlSuffix?: string; autoTaggingEnabled?: boolean };
  campaign?: {
    id?: string;
    resourceName?: string;
    status?: string;
    advertisingChannelType?: string;
    networkSettings?: Record<string, boolean | undefined>;
    geoTargetTypeSetting?: { positiveGeoTargetType?: string };
    biddingStrategyType?: string;
    targetSpend?: { cpcBidCeilingMicros?: string };
    finalUrlSuffix?: string;
    containsEuPoliticalAdvertising?: string;
  };
  campaignBudget?: { resourceName?: string; amountMicros?: string; explicitlyShared?: boolean; referenceCount?: string; period?: string };
  campaignCriterion?: {
    resourceName?: string;
    type?: string;
    negative?: boolean;
    location?: { geoTargetConstant?: string };
    language?: { languageConstant?: string };
    keyword?: { text?: string; matchType?: string };
  };
  adGroup?: { resourceName?: string; name?: string; status?: string; urlCustomParameters?: Param[]; finalUrlSuffix?: string };
  adGroupAd?: {
    resourceName?: string;
    status?: string;
    adGroup?: string;
    ad?: {
      resourceName?: string;
      urlCustomParameters?: Param[];
      finalUrls?: string[];
      responsiveSearchAd?: { headlines?: Array<{ text?: string }>; descriptions?: Array<{ text?: string }>; path1?: string; path2?: string };
    };
    policySummary?: { approvalStatus?: string; reviewStatus?: string; policyTopicEntries?: Array<{ topic?: string }> };
  };
  adGroupCriterion?: { resourceName?: string; adGroup?: string; status?: string; keyword?: { text?: string; matchType?: string } };
  searchTermView?: { searchTerm?: string };
  metrics?: { costMicros?: string; impressions?: string; clicks?: string; conversions?: number; phoneCalls?: string };
};

const status = (s: string | undefined): RemoteStatus => (s === "ENABLED" ? "ENABLED" : s === "PAUSED" ? "PAUSED" : "REMOVED");
const marker = (p: Param[] | undefined) => p?.find((x) => x.key === OWNER_PARAM)?.value ?? null;
const num = (v: string | number | undefined) => Number(v ?? 0);

function sumMetrics(rows: Row[]): CampaignMetrics {
  const total: CampaignMetrics = { costMicros: 0, impressions: 0, clicks: 0, conversions: 0, phoneCalls: null };
  for (const r of rows) {
    total.costMicros += num(r.metrics?.costMicros);
    total.impressions += num(r.metrics?.impressions);
    total.clicks += num(r.metrics?.clicks);
    total.conversions += num(r.metrics?.conversions);
  }
  return total;
}

function adPayload(content: AdContent) {
  return {
    finalUrls: [content.finalUrl],
    responsiveSearchAd: {
      headlines: content.headlines.map((text) => ({ text })),
      descriptions: content.descriptions.map((text) => ({ text })),
      path1: content.path1,
      path2: content.path2,
    },
  };
}

export function toMutateOperations(ops: MutationOp[], customerId: string): unknown[] {
  const refs = new Map<string, string>();
  const owner = (value: string) => [{ key: OWNER_PARAM, value }];
  const group = (ref: string) => (ref.startsWith("tmp:") ? refs.get(ref)! : ref);

  return ops.map((op) => {
    switch (op.kind) {
      case "createAdGroup": {
        // Nom de ressource temporaire (négatif), résolu dans la même requête.
        const resourceName = `customers/${customerId}/adGroups/-${refs.size + 1}`;
        refs.set(op.ref, resourceName);
        return {
          adGroupOperation: {
            create: {
              resourceName,
              campaign: op.campaignResourceName,
              name: op.name,
              status: op.status,
              type: "SEARCH_STANDARD",
              finalUrlSuffix: op.finalUrlSuffix,
              urlCustomParameters: owner(op.marker),
            },
          },
        };
      }
      case "createKeyword":
        return { adGroupCriterionOperation: { create: { adGroup: group(op.adGroupRef), status: op.status, keyword: op.keyword } } };
      case "createNegative":
        return { campaignCriterionOperation: { create: { campaign: op.campaignResourceName, negative: true, keyword: op.keyword } } };
      case "createAd":
        return {
          adGroupAdOperation: {
            create: {
              adGroup: group(op.adGroupRef),
              status: op.status,
              ad: { ...adPayload(op.content), urlCustomParameters: owner(op.marker) },
            },
          },
        };
      case "updateAd":
        return {
          adOperation: {
            updateMask: "finalUrls,responsiveSearchAd.headlines,responsiveSearchAd.descriptions,responsiveSearchAd.path1,responsiveSearchAd.path2",
            update: { resourceName: op.adResourceName, ...adPayload(op.content) },
          },
        };
      case "updateAdGroup":
        return { adGroupOperation: { updateMask: "finalUrlSuffix", update: { resourceName: op.resourceName, finalUrlSuffix: op.finalUrlSuffix } } };
      case "setStatus": {
        const key = { campaign: "campaignOperation", adGroup: "adGroupOperation", ad: "adGroupAdOperation", keyword: "adGroupCriterionOperation" }[op.target];
        return { [key]: { updateMask: "status", update: { resourceName: op.resourceName, status: op.status } } };
      }
    }
  });
}

export function createRestGateway(
  client: RestClient,
  target: { customerId: string; campaignId: string },
): AdsGateway {
  const { customerId, campaignId } = target;
  const search = (query: string) => client.search<Row>(query);

  return {
    async readObserved(): Promise<ObservedState> {
      const [[acct], [camp], criteria, groups, ads, keywords] = await Promise.all([
        search(QUERIES.account()),
        search(QUERIES.campaign(campaignId)),
        search(QUERIES.campaignCriteria(campaignId)),
        search(QUERIES.adGroups(campaignId)),
        search(QUERIES.ads(campaignId)),
        search(QUERIES.keywords(campaignId)),
      ]);
      const customer = acct?.customer ?? {};
      const c = camp?.campaign ?? {};
      const b = camp?.campaignBudget ?? {};
      const cc = criteria.map((r) => r.campaignCriterion!).filter(Boolean);
      return {
        account: {
          customerId: String(customer.id ?? ""),
          currencyCode: customer.currencyCode ?? "",
          timeZone: customer.timeZone ?? "America/Toronto",
          testAccount: customer.testAccount ?? false,
          finalUrlSuffix: customer.finalUrlSuffix || null,
          autoTaggingEnabled: customer.autoTaggingEnabled ?? false,
        },
        campaign: {
          id: String(c.id ?? ""),
          resourceName: c.resourceName ?? "",
          status: status(c.status),
          channelType: c.advertisingChannelType ?? "",
          // L'API omet les booléens faux.
          targetGoogleSearch: c.networkSettings?.targetGoogleSearch ?? false,
          targetSearchNetwork: c.networkSettings?.targetSearchNetwork ?? false,
          targetContentNetwork: c.networkSettings?.targetContentNetwork ?? false,
          targetPartnerSearchNetwork: c.networkSettings?.targetPartnerSearchNetwork ?? false,
          positiveGeoTargetType: c.geoTargetTypeSetting?.positiveGeoTargetType ?? "",
          geoTargets: cc.filter((x) => x.type === "LOCATION" && !x.negative).map((x) => x.location!.geoTargetConstant!),
          languages: cc.filter((x) => x.type === "LANGUAGE").map((x) => x.language!.languageConstant!),
          biddingStrategyType: c.biddingStrategyType ?? "",
          cpcCeilingMicros: c.targetSpend?.cpcBidCeilingMicros ? Number(c.targetSpend.cpcBidCeilingMicros) : null,
          finalUrlSuffix: c.finalUrlSuffix || null,
          euPoliticalAdvertising: c.containsEuPoliticalAdvertising ?? "",
          budget: {
            resourceName: b.resourceName ?? "",
            amountMicros: num(b.amountMicros),
            explicitlyShared: b.explicitlyShared ?? false,
            referenceCount: num(b.referenceCount),
            period: b.period ?? "",
          },
        },
        adGroups: groups.map((r) => {
          const g = r.adGroup!;
          return {
            resourceName: g.resourceName!,
            name: g.name ?? "",
            status: status(g.status),
            marker: marker(g.urlCustomParameters),
            finalUrlSuffix: g.finalUrlSuffix || null,
          };
        }),
        ads: ads.map((r) => {
          const a = r.adGroupAd!;
          const rsa = a.ad?.responsiveSearchAd;
          return {
            resourceName: a.resourceName!,
            adResourceName: a.ad!.resourceName!,
            adGroupResourceName: a.adGroup!,
            status: status(a.status),
            marker: marker(a.ad?.urlCustomParameters),
            content: {
              headlines: rsa?.headlines?.map((h) => h.text ?? "") ?? [],
              descriptions: rsa?.descriptions?.map((d) => d.text ?? "") ?? [],
              path1: rsa?.path1 ?? "",
              path2: rsa?.path2 ?? "",
              finalUrl: a.ad?.finalUrls?.[0] ?? "",
            },
            approvalStatus: a.policySummary?.approvalStatus ?? null,
            reviewStatus: a.policySummary?.reviewStatus ?? null,
            policyTopics: a.policySummary?.policyTopicEntries?.map((t) => t.topic ?? "").filter(Boolean) ?? [],
          };
        }),
        keywords: keywords.map((r) => {
          const k = r.adGroupCriterion!;
          return {
            resourceName: k.resourceName!,
            adGroupResourceName: k.adGroup!,
            text: k.keyword?.text ?? "",
            matchType: k.keyword?.matchType ?? "",
            status: status(k.status),
          };
        }),
        negatives: cc
          .filter((x) => x.type === "KEYWORD" && x.negative)
          .map((x) => ({ resourceName: x.resourceName!, text: x.keyword?.text ?? "", matchType: x.keyword?.matchType ?? "" })),
      };
    },

    async readCost(from, to) {
      return sumMetrics(await search(QUERIES.metrics(campaignId, from, to))).costMicros;
    },

    async readReport({ from, to, monthFrom }) {
      const week = sumMetrics(await search(QUERIES.metrics(campaignId, from, to)));
      try {
        const calls = (await search(QUERIES.phoneCalls(campaignId, from, to))).reduce((n, r) => n + num(r.metrics?.phoneCalls), 0);
        // Zéro ne distingue pas « aucun appel » de « suivi absent ».
        week.phoneCalls = calls > 0 ? calls : null;
      } catch {
        week.phoneCalls = null;
      }
      const month = sumMetrics(await search(QUERIES.metrics(campaignId, monthFrom, to)));
      const byAd = (await search(QUERIES.metricsByAd(campaignId, from, to))).map((r) => ({
        ...sumMetrics([r]),
        adGroupName: r.adGroup?.name ?? "",
        adResourceName: r.adGroupAd?.ad?.resourceName ?? "",
      }));
      const searchTerms = (await search(QUERIES.searchTerms(campaignId, from, to))).map((r) => ({
        term: r.searchTermView?.searchTerm ?? "",
        costMicros: num(r.metrics?.costMicros),
        clicks: num(r.metrics?.clicks),
        conversions: num(r.metrics?.conversions),
      }));
      const disapprovals = (await search(QUERIES.ads(campaignId)))
        .map((r) => r.adGroupAd!)
        .filter((a) => a.policySummary?.approvalStatus === "DISAPPROVED")
        .map((a) => ({
          adResourceName: a.ad!.resourceName!,
          topics: a.policySummary?.policyTopicEntries?.map((t) => t.topic ?? "") ?? [],
        }));
      return { week, monthCostMicros: month.costMicros, byAd, searchTerms, disapprovals };
    },

    async mutate(ops, { validateOnly }) {
      const idempotent = ops.every((o) => o.kind === "setStatus" || o.kind === "updateAd" || o.kind === "updateAdGroup");
      const { body, requestId } = await client.mutate<{ mutateOperationResponses?: Array<Record<string, { resourceName?: string }>> }>(
        { mutateOperations: toMutateOperations(ops, customerId), partialFailure: false, validateOnly },
        validateOnly || idempotent,
      );
      return {
        resourceNames: (body.mutateOperationResponses ?? []).map((r) => Object.values(r)[0]?.resourceName ?? ""),
        requestId,
      };
    },
  };
}
