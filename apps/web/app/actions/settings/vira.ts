"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { asalPermintaan } from "@/lib/creative/kalender-langganan";
import type { ViraChatLanguage } from "@/lib/vira/config";
import {
  disconnectVira,
  isTopLevelAdmin,
  loadViraSettingsPageState,
  pollViraStatus,
  startViraConnect,
  startViraKeyRotate,
  triggerViraCheck,
  updateViraSettings,
  type ViraAdminActor,
  type ViraServiceResult,
} from "@/lib/vira/connect-service";

async function requireTopLevelAdmin(): Promise<
  { ok: true; actor: ViraAdminActor; ownOrigin: string } | { ok: false; error: "forbidden" }
> {
  const session = await auth();
  const userId = session?.user?.id;
  const permissions = session?.user?.permissions ?? [];
  if (!userId || !isTopLevelAdmin(permissions)) {
    return { ok: false, error: "forbidden" };
  }
  const hdrs = await headers();
  const ownOrigin = asalPermintaan((name) => hdrs.get(name), "http://localhost:3000");
  return {
    ok: true,
    actor: { id: userId, name: session.user.name ?? null, permissions },
    ownOrigin,
  };
}

function revalidateViraPaths(): void {
  revalidatePath("/backoffice", "layout");
  revalidatePath("/backoffice/settings/vira");
}

export async function getViraSettingsStateAction(): Promise<ViraServiceResult> {
  const gate = await requireTopLevelAdmin();
  if (!gate.ok) return gate;
  return loadViraSettingsPageState(gate.actor, gate.ownOrigin);
}

export async function connectViraAction(input: {
  code: string;
  password: string;
}): Promise<ViraServiceResult<{ completeAccepted: boolean }>> {
  const gate = await requireTopLevelAdmin();
  if (!gate.ok) return gate;
  const code = typeof input?.code === "string" ? input.code : "";
  const password = typeof input?.password === "string" ? input.password : "";
  const res = await startViraConnect({
    actor: gate.actor,
    ownOrigin: gate.ownOrigin,
    code,
    password,
  });
  if (res.ok) revalidateViraPaths();
  return res;
}

export async function pollViraStatusAction(): Promise<
  ViraServiceResult<{ status: "checking" | "connected" | "failed" | "pending"; promoted: boolean }>
> {
  const gate = await requireTopLevelAdmin();
  if (!gate.ok) return gate;
  const res = await pollViraStatus(gate.actor, gate.ownOrigin);
  if (res.ok && res.promoted) revalidateViraPaths();
  return res;
}

export async function checkViraConnectionAction(): Promise<ViraServiceResult> {
  const gate = await requireTopLevelAdmin();
  if (!gate.ok) return gate;
  return triggerViraCheck(gate.actor, gate.ownOrigin);
}

export async function rotateViraKeyAction(input: {
  password: string;
}): Promise<ViraServiceResult<{ completeAccepted: boolean }>> {
  const gate = await requireTopLevelAdmin();
  if (!gate.ok) return gate;
  const password = typeof input?.password === "string" ? input.password : "";
  const res = await startViraKeyRotate({
    actor: gate.actor,
    ownOrigin: gate.ownOrigin,
    password,
  });
  if (res.ok) revalidateViraPaths();
  return res;
}

export async function disconnectViraAction(input: {
  password: string;
}): Promise<ViraServiceResult<{ viraNotified: boolean }>> {
  const gate = await requireTopLevelAdmin();
  if (!gate.ok) return gate;
  const password = typeof input?.password === "string" ? input.password : "";
  const res = await disconnectVira({
    actor: gate.actor,
    ownOrigin: gate.ownOrigin,
    password,
  });
  if (res.ok) revalidateViraPaths();
  return res;
}

export async function updateViraSettingsAction(input: {
  chatLanguage: ViraChatLanguage;
  approvalMinutes: number;
  password: string;
}): Promise<ViraServiceResult> {
  const gate = await requireTopLevelAdmin();
  if (!gate.ok) return gate;
  const approvalMinutes = Number(input?.approvalMinutes);
  if (!Number.isFinite(approvalMinutes)) {
    return { ok: false, error: "invalid_settings" };
  }
  const chatLanguage = input?.chatLanguage;
  const password = typeof input?.password === "string" ? input.password : "";
  const res = await updateViraSettings({
    actor: gate.actor,
    ownOrigin: gate.ownOrigin,
    chatLanguage,
    approvalMinutes,
    password,
  });
  if (res.ok) revalidateViraPaths();
  return res;
}
