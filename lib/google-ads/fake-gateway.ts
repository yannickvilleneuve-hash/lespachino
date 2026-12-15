import { AdsError, type AdsGateway, type AdsReportData, type MutationOp, type MutationResult } from "./gateway";
import type { ObservedState } from "./types";

/** Google Ads simulé en mémoire, pour les fixtures et les tests. Aucun réseau. */

export function emptyObserved(opts: { customerId: string; campaignId: string; cpcCeilingMicros?: number }): ObservedState {
  return {
    account: {
      customerId: opts.customerId,
      currencyCode: "CAD",
      timeZone: "America/Toronto",
      testAccount: true,
      finalUrlSuffix: null,
      autoTaggingEnabled: true,
    },
    campaign: {
      id: opts.campaignId,
      resourceName: `customers/${opts.customerId}/campaigns/${opts.campaignId}`,
      status: "PAUSED",
      channelType: "SEARCH",
      targetGoogleSearch: true,
      targetSearchNetwork: false,
      targetContentNetwork: false,
      targetPartnerSearchNetwork: false,
      positiveGeoTargetType: "PRESENCE",
      geoTargets: ["geoTargetConstants/20123"],
      languages: ["languageConstants/1002"],
      biddingStrategyType: "TARGET_SPEND",
      cpcCeilingMicros: opts.cpcCeilingMicros ?? 2_500_000,
      finalUrlSuffix: null,
      euPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
      budget: {
        resourceName: `customers/${opts.customerId}/campaignBudgets/1`,
        amountMicros: 4_930_000,
        explicitlyShared: false,
        referenceCount: 1,
        period: "DAILY",
      },
    },
    adGroups: [],
    ads: [],
    keywords: [],
    negatives: [],
  };
}

export class FakeGateway implements AdsGateway {
  private nextId = 1000;
  /** Chaque appel à `mutate`, y compris les validations. */
  readonly calls: Array<{ ops: MutationOp[]; validateOnly: boolean }> = [];
  reads = 0;
  cost = 0;
  reportData: AdsReportData | null = null;
  /** Tests: levée par le prochain `mutate`; `applied` = Google a tout de même écrit. */
  failNext: { error: AdsError; applied: boolean } | null = null;

  constructor(public state: ObservedState) {}

  async readObserved(): Promise<ObservedState> {
    this.reads++;
    return structuredClone(this.state);
  }

  async readCost(): Promise<number> {
    return this.cost;
  }

  async readReport(): Promise<AdsReportData> {
    if (!this.reportData) throw new AdsError("transport", "statistiques indisponibles (simulation)");
    return structuredClone(this.reportData);
  }

  async mutate(ops: MutationOp[], options: { validateOnly: boolean }): Promise<MutationResult> {
    this.calls.push({ ops: structuredClone(ops), validateOnly: options.validateOnly });
    const failure = this.failNext;
    this.failNext = null;
    if (failure && !failure.applied) throw failure.error;
    if (options.validateOnly) return { resourceNames: [], requestId: "fake-validate" };
    const resourceNames = this.apply(ops);
    if (failure) throw failure.error;
    return { resourceNames, requestId: "fake" };
  }

  private apply(ops: MutationOp[]): string[] {
    const s = this.state;
    const c = `customers/${s.account.customerId}`;
    const refs = new Map<string, string>();
    const group = (ref: string) => refs.get(ref) ?? ref;
    return ops.map((op) => {
      const id = this.nextId++;
      switch (op.kind) {
        case "createAdGroup": {
          const resourceName = `${c}/adGroups/${id}`;
          refs.set(op.ref, resourceName);
          s.adGroups.push({ resourceName, name: op.name, status: op.status, marker: op.marker, finalUrlSuffix: op.finalUrlSuffix });
          return resourceName;
        }
        case "createKeyword": {
          const adGroupResourceName = group(op.adGroupRef);
          const resourceName = `${c}/adGroupCriteria/${adGroupResourceName.split("/").pop()}~${id}`;
          s.keywords.push({ resourceName, adGroupResourceName, text: op.keyword.text, matchType: op.keyword.matchType, status: op.status });
          return resourceName;
        }
        case "createNegative": {
          const resourceName = `${c}/campaignCriteria/${s.campaign.id}~${id}`;
          s.negatives.push({ resourceName, text: op.keyword.text, matchType: op.keyword.matchType });
          return resourceName;
        }
        case "createAd": {
          const adGroupResourceName = group(op.adGroupRef);
          const resourceName = `${c}/adGroupAds/${adGroupResourceName.split("/").pop()}~${id}`;
          s.ads.push({
            resourceName,
            adResourceName: `${c}/ads/${id}`,
            adGroupResourceName,
            status: op.status,
            marker: op.marker,
            content: structuredClone(op.content),
            approvalStatus: null,
            reviewStatus: null,
            policyTopics: [],
          });
          return resourceName;
        }
        case "updateAd":
          s.ads.find((a) => a.adResourceName === op.adResourceName)!.content = structuredClone(op.content);
          return op.adResourceName;
        case "updateAdGroup":
          s.adGroups.find((g) => g.resourceName === op.resourceName)!.finalUrlSuffix = op.finalUrlSuffix;
          return op.resourceName;
        case "setStatus": {
          const target =
            op.target === "campaign"
              ? s.campaign
              : { adGroup: s.adGroups, ad: s.ads, keyword: s.keywords }[op.target].find((r) => r.resourceName === op.resourceName)!;
          target.status = op.status;
          return op.resourceName;
        }
      }
    });
  }
}
