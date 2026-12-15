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
  kind?: StageEventKindValue;
  /** Soft-voided events are kept for audit and excluded from sums. */
  voidedAt?: Date | string | null;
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

/** OK qty of one kind for a step (voided excluded). */
export function sumOkQtyForStepKind(
  events: ExistingStageEvent[],
  stepId: string,
  kind: StageEventKindValue
): number {
  let sum = 0;
  for (const e of events) {
    if (e.voidedAt) continue;
    if (e.stepId !== stepId || e.disposition !== "OK") continue;
    if (e.kind != null && e.kind !== kind) continue;
    sum += e.qtyConfirmed;
  }
  return sum;
}

/**
 * Effective OK for a step: max(Σ HANDOFF OK, Σ UNLOCK_REPORT OK).
 * Events without kind count toward both (legacy / tests).
 */
export function effectiveOkQtyForStep(events: ExistingStageEvent[], stepId: string): number {
  const live = events.filter((e) => !e.voidedAt && e.stepId === stepId && e.disposition === "OK");
  let handoff = 0;
  let unlock = 0;
  let untyped = 0;
  for (const e of live) {
    if (e.kind === "HANDOFF") handoff += e.qtyConfirmed;
    else if (e.kind === "UNLOCK_REPORT") unlock += e.qtyConfirmed;
    else untyped += e.qtyConfirmed;
  }
  return Math.max(handoff + untyped, unlock + untyped);
}

/** Shared OK qty used by headroom, prior-step check, notifications and card badges. */
export function sumOkQtyForStep(events: ExistingStageEvent[], stepId: string): number {
  return effectiveOkQtyForStep(events, stepId);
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
      const priorOk = effectiveOkQtyForStep(existing, prior.id);
      const projected: ExistingStageEvent[] = [
        ...existing,
        {
          stepId: step.id,
          disposition: "OK",
          qtyConfirmed: input.qtyConfirmed,
          kind: input.kind,
        },
      ];
      const thisOkAfter = effectiveOkQtyForStep(projected, step.id);
      if (thisOkAfter > priorOk) return "PRIOR_STEP_SHORT";
    }
  }

  return null;
}

/**
 * Refuse voiding an OK event when a later step's effective OK would exceed the
 * reduced quantity on this step.
 */
export function wouldVoidBreakLaterSteps(args: {
  steps: StageStepSnapshot[];
  events: ExistingStageEvent[];
  voidEventId: string;
  getEventId: (e: ExistingStageEvent & { id?: string }) => string | undefined;
}): boolean {
  const target = args.events.find((e) => args.getEventId(e) === args.voidEventId);
  if (!target || target.disposition !== "OK" || target.voidedAt) return false;
  const after = args.events.map((e) =>
    args.getEventId(e) === args.voidEventId ? { ...e, voidedAt: new Date() } : e
  );
  const ordered = [...args.steps].sort((a, b) => a.sequence - b.sequence);
  const stepIdx = ordered.findIndex((s) => s.id === target.stepId);
  if (stepIdx < 0) return false;
  for (let i = stepIdx + 1; i < ordered.length; i++) {
    const later = ordered[i]!;
    const laterOk = effectiveOkQtyForStep(after, later.id);
    const thisOk = effectiveOkQtyForStep(after, target.stepId);
    if (laterOk > thisOk) return true;
  }
  return false;
}

export function canEditStepSupplier(args: {
  stepId: string;
  hasStageEvents: boolean;
  hasMaterialIssues: boolean;
}): boolean {
  return !args.hasStageEvents && !args.hasMaterialIssues;
}
