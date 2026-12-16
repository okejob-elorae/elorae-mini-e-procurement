import { describe, expect, it } from "vitest";
import {
  canEditStepSupplier,
  effectiveOkQtyForStep,
  sumOkQtyForStep,
  validateStageEventInput,
  wouldVoidBreakLaterSteps,
  type ExistingStageEvent,
  type StageStepSnapshot,
} from "./stage-events";

const steps: StageStepSnapshot[] = [
  { id: "s1", sequence: 1, supplierId: "a" },
  { id: "s2", sequence: 2, supplierId: "b" },
  { id: "s3", sequence: 3, supplierId: "c" },
];

const base = {
  kind: "HANDOFF" as const,
  disposition: "OK" as const,
  stepId: "s1",
  supplierId: "a",
  qtyConfirmed: 100,
  countedByParty: "NEXT_VENDOR" as const,
  idempotencyKey: "k1",
};

describe("validateStageEventInput", () => {
  it("refuses unknown step, supplier mismatch, invalid qty", () => {
    expect(validateStageEventInput(steps, [], { ...base, stepId: "x" })).toBe("STEP_NOT_FOUND");
    expect(validateStageEventInput(steps, [], { ...base, supplierId: "z" })).toBe("SUPPLIER_MISMATCH");
    expect(validateStageEventInput(steps, [], { ...base, qtyConfirmed: 0 })).toBe("QTY_INVALID");
  });

  it("handoff must be counted by receiver; unlock-only by admin-from-CMT-report", () => {
    expect(
      validateStageEventInput(steps, [], { ...base, countedByParty: "ADMIN_FROM_CMT_REPORT" })
    ).toBe("HANDOFF_COUNTED_BY_WRONG");
    expect(
      validateStageEventInput(steps, [], {
        ...base,
        countedByParty: "ELORAE",
        countedById: null,
      })
    ).toBe("COUNTED_BY_REQUIRED");
    expect(
      validateStageEventInput(steps, [], {
        ...base,
        kind: "UNLOCK_REPORT",
        countedByParty: "NEXT_VENDOR",
      })
    ).toBe("UNLOCK_COUNTED_BY_WRONG");
    expect(
      validateStageEventInput(steps, [], {
        ...base,
        kind: "UNLOCK_REPORT",
        countedByParty: "ADMIN_FROM_CMT_REPORT",
      })
    ).toBeNull();
  });

  it("prior-step OK must cover cumulative OK on the next step", () => {
    const existing: ExistingStageEvent[] = [{ stepId: "s1", disposition: "OK", qtyConfirmed: 80 }];
    expect(
      validateStageEventInput(steps, existing, {
        ...base,
        stepId: "s2",
        supplierId: "b",
        qtyConfirmed: 90,
        idempotencyKey: "k2",
      })
    ).toBe("PRIOR_STEP_SHORT");
    expect(
      validateStageEventInput(steps, existing, {
        ...base,
        stepId: "s2",
        supplierId: "b",
        qtyConfirmed: 80,
        idempotencyKey: "k2",
      })
    ).toBeNull();
  });

  it("REWORK only to an earlier step", () => {
    expect(
      validateStageEventInput(steps, [], {
        ...base,
        stepId: "s2",
        supplierId: "b",
        disposition: "REWORK",
        reworkToStepId: "s3",
        idempotencyKey: "rw",
      })
    ).toBe("REWORK_TARGET_INVALID");
    expect(
      validateStageEventInput(steps, [], {
        ...base,
        stepId: "s2",
        supplierId: "b",
        disposition: "REWORK",
        reworkToStepId: "s1",
        idempotencyKey: "rw",
      })
    ).toBeNull();
  });
});

describe("sumOkQtyForStep / canEditStepSupplier", () => {
  it("sums OK only", () => {
    expect(
      sumOkQtyForStep(
        [
          { stepId: "s1", disposition: "OK", qtyConfirmed: 10 },
          { stepId: "s1", disposition: "LOST", qtyConfirmed: 5 },
          { stepId: "s1", disposition: "OK", qtyConfirmed: 3 },
        ],
        "s1"
      )
    ).toBe(13);
  });

  it("effective OK is the larger of handoff and unlock-report sums, never their total", () => {
    const events: ExistingStageEvent[] = [
      { stepId: "s1", disposition: "OK", qtyConfirmed: 60, kind: "HANDOFF" },
      { stepId: "s1", disposition: "OK", qtyConfirmed: 80, kind: "UNLOCK_REPORT" },
      { stepId: "s1", disposition: "OK", qtyConfirmed: 30, kind: "HANDOFF" },
    ];
    expect(effectiveOkQtyForStep(events, "s1")).toBe(90);
  });

  it("voided events count nowhere", () => {
    const events: ExistingStageEvent[] = [
      { stepId: "s1", disposition: "OK", qtyConfirmed: 50, kind: "HANDOFF" },
      { stepId: "s1", disposition: "OK", qtyConfirmed: 40, kind: "HANDOFF", voidedAt: new Date() },
    ];
    expect(effectiveOkQtyForStep(events, "s1")).toBe(50);
  });

  it("refuses a void that would leave a later step above this one", () => {
    const events = [
      { id: "e1", stepId: "s1", disposition: "OK" as const, qtyConfirmed: 60, kind: "HANDOFF" as const },
      { id: "e2", stepId: "s1", disposition: "OK" as const, qtyConfirmed: 40, kind: "HANDOFF" as const },
      { id: "e3", stepId: "s2", disposition: "OK" as const, qtyConfirmed: 70, kind: "HANDOFF" as const },
    ];
    const getEventId = (e: { id?: string }) => e.id;
    expect(wouldVoidBreakLaterSteps({ steps, events, voidEventId: "e2", getEventId })).toBe(true);
    expect(wouldVoidBreakLaterSteps({ steps, events, voidEventId: "e3", getEventId })).toBe(false);
  });

  it("blocks supplier edit once events or issues exist", () => {
    expect(canEditStepSupplier({ stepId: "s1", hasStageEvents: false, hasMaterialIssues: false })).toBe(true);
    expect(canEditStepSupplier({ stepId: "s1", hasStageEvents: true, hasMaterialIssues: false })).toBe(false);
    expect(canEditStepSupplier({ stepId: "s1", hasStageEvents: false, hasMaterialIssues: true })).toBe(false);
  });
});
