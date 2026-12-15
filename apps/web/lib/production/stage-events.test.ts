import { describe, expect, it } from "vitest";
import {
  canEditStepSupplier,
  sumOkQtyForStep,
  validateStageEventInput,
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

  it("blocks supplier edit once events or issues exist", () => {
    expect(canEditStepSupplier({ stepId: "s1", hasStageEvents: false, hasMaterialIssues: false })).toBe(true);
    expect(canEditStepSupplier({ stepId: "s1", hasStageEvents: true, hasMaterialIssues: false })).toBe(false);
    expect(canEditStepSupplier({ stepId: "s1", hasStageEvents: false, hasMaterialIssues: true })).toBe(false);
  });
});
