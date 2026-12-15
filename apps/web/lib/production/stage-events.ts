/**
 * Pure validators for WorkOrderStageEvent (WO stage / WIP recording).
 * No Prisma — safe for unit tests and client-adjacent previews.
 */

export type StageEventKindValue = "HANDOFF" | "UNLOCK_REPORT";
export type StageEventDispositionValue = "OK" | "REJECT" | "LOST" | "REWORK";
export type StageCountedByPartyValue = "NEXT_VENDOR" | "ELORAE" | "ADMIN_FROM_CMT_REPORT";

export type StageStepSnapshot = {
  id: string;
  sequence: number;
  supplierId: string;
};

export type ExistingStageEvent = {
  stepId: string;
  disposition: StageEventDispositionValue;
  qtyConfirmed: number;
};

export type StageEventInput = {
  kind: StageEventKindValue;
  disposition: StageEventDispositionValue;
  stepId: string;
  supplierId: string;
  qtyConfirmed: number;
  countedByParty: StageCountedByPartyValue;
  countedById?: string | null;
  reworkToStepId?: string | null;
  notes?: string | null;
  idempotencyKey: string;
};

export type StageEventRefuse =
  | "STEP_NOT_FOUND"
  | "SUPPLIER_MISMATCH"
  | "QTY_INVALID"
  | "PRIOR_STEP_SHORT"
  | "REWORK_TARGET_INVALID"
  | "COUNTED_BY_REQUIRED"
  | "HANDOFF_COUNTED_BY_WRONG"
  | "UNLOCK_COUNTED_BY_WRONG"
  | "NOTES_TOO_LONG"
  | "IDEMPOTENCY_REQUIRED";

export function sumOkQtyForStep(events: ExistingStageEvent[], stepId: string): number {
  let sum = 0;
  for (const e of events) {
    if (e.stepId === stepId && e.disposition === "OK") sum += e.qtyConfirmed;
  }
  return sum;
}

export function validateStageEventInput(
  steps: StageStepSnapshot[],
  existing: ExistingStageEvent[],
  input: StageEventInput
): StageEventRefuse | null {
  if (!input.idempotencyKey?.trim()) return "IDEMPOTENCY_REQUIRED";
  if (!(input.qtyConfirmed > 0) || !Number.isFinite(input.qtyConfirmed)) return "QTY_INVALID";
  if (input.notes != null && input.notes.length > 191) return "NOTES_TOO_LONG";

  const ordered = [...steps].sort((a, b) => a.sequence - b.sequence);
  const step = ordered.find((s) => s.id === input.stepId);
  if (!step) return "STEP_NOT_FOUND";
  if (step.supplierId !== input.supplierId) return "SUPPLIER_MISMATCH";

  if (input.disposition === "REWORK") {
    if (!input.reworkToStepId) return "REWORK_TARGET_INVALID";
    const target = ordered.find((s) => s.id === input.reworkToStepId);
    if (!target || target.sequence >= step.sequence) return "REWORK_TARGET_INVALID";
  } else if (input.reworkToStepId) {
    return "REWORK_TARGET_INVALID";
  }

  if (input.kind === "HANDOFF") {
    if (input.countedByParty === "ADMIN_FROM_CMT_REPORT") return "HANDOFF_COUNTED_BY_WRONG";
    if (input.countedByParty === "ELORAE" && !input.countedById?.trim()) return "COUNTED_BY_REQUIRED";
  } else {
    if (input.countedByParty !== "ADMIN_FROM_CMT_REPORT") return "UNLOCK_COUNTED_BY_WRONG";
  }

  if (input.disposition === "OK") {
    const idx = ordered.findIndex((s) => s.id === step.id);
    if (idx > 0) {
      const prior = ordered[idx - 1]!;
      const priorOk = sumOkQtyForStep(existing, prior.id);
      const thisOkAfter = sumOkQtyForStep(existing, step.id) + input.qtyConfirmed;
      if (thisOkAfter > priorOk) return "PRIOR_STEP_SHORT";
    }
  }

  return null;
}

export function canEditStepSupplier(args: {
  stepId: string;
  hasStageEvents: boolean;
  hasMaterialIssues: boolean;
}): boolean {
  return !args.hasStageEvents && !args.hasMaterialIssues;
}
