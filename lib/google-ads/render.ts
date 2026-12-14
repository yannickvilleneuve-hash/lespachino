import type { RunResult } from "./run";
import { adLength } from "./text";
import type { PlanOperation } from "./types";

/** Version lisible d'un passage, avec la longueur de chaque texte. */

const ACTION = { create: "CRÉER", update: "MODIFIER", pause: "SUSPENDRE", enable: "ACTIVER" } as const;
const TYPE = { ad_group: "groupe", ad: "annonce", keyword: "mot-clé", negative: "exclusion" } as const;

function line(op: PlanOperation): string[] {
  const status = op.action === "create" && op.status ? ` [${op.status}]` : "";
  const what = op.keyword ? `${op.keyword.matchType === "EXACT" ? `[${op.keyword.text}]` : `"${op.keyword.text}"`}` : (op.group?.name ?? op.key);
  const out = [`- ${ACTION[op.action]} ${TYPE[op.type]} ${what}${status} — ${op.reason}`];
  if (op.content) {
    for (const h of op.content.headlines) out.push(`    titre (${adLength(h)}/30): ${h}`);
    for (const d of op.content.descriptions) out.push(`    description (${adLength(d)}/90): ${d}`);
    out.push(`    chemin: /${op.content.path1}/${op.content.path2}`);
    out.push(`    destination: ${op.content.finalUrl}`);
  }
  return out;
}

export function renderResult(r: RunResult): string {
  const out = [`Résultat: ${r.status} — ${r.message}`];
  const plan = r.plan;
  if (plan) {
    out.push("", `Opérations (${plan.operations.length}):`, ...(plan.operations.length ? plan.operations.flatMap(line) : ["- aucun changement"]));
    const list = (title: string, items: string[]) => {
      if (items.length) out.push("", `${title} (${items.length}):`, ...items.map((i) => `- ${i}`));
    };
    list("Bloquées", plan.blocked.map((b) => `${b.operation.id} — ${b.reason}`));
    list("Conflits (décision conservée)", plan.conflicts.map((c) => `${c.key}: ${c.reason}`));
    list("Fiches exclues", plan.exclusions.map((e) => `${e.vehicleId} « ${e.title} »: ${e.reason}`));
    list("File d'attente", plan.queued.map((e) => `${e.vehicleId} ${e.title}: ${e.reason}`));
    list("Notes", plan.notes);
  }
  if (r.validation) {
    out.push("", `Validées à blanc: ${r.validation.validated.length}`);
    if (r.validation.notValidatable.length) out.push("Non validables:", ...r.validation.notValidatable.map((v) => `- ${v}`));
  }
  if (r.errors.length) out.push("", "Erreurs:", ...r.errors.map((e) => `- ${e.operationId} [${e.kind}] ${e.message}`));
  out.push("", "À vérifier à la main dans Google Ads:", ...r.manualChecks.map((c) => `- ${c}`));
  return out.join("\n");
}
