import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { asalPermintaan } from "@/lib/creative/kalender-langganan";
import { isTopLevelAdmin, loadViraSettingsPageState } from "@/lib/vira/connect-service";
import { defaultViraSettings, isViraEncryptionKeyConfigured } from "@/lib/vira/connection";
import { ViraSettingsClient } from "./ViraSettingsClient";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function ViraSettingsPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/login");
  }
  const permissions = session.user.permissions ?? [];
  if (!isTopLevelAdmin(permissions)) {
    redirect("/backoffice");
  }

  const hdrs = await headers();
  const ownOrigin = asalPermintaan((name) => hdrs.get(name), "http://localhost:3000");

  const loaded = await loadViraSettingsPageState(
    { id: session.user.id, name: session.user.name ?? null, permissions },
    ownOrigin,
  );

  const initialState = loaded.ok
    ? loaded.state
    : {
        encryptionKeyConfigured: isViraEncryptionKeyConfigured(),
        connected: false,
        hasPending: false,
        appId: null,
        appName: null,
        pendingAppName: null,
        connectedByName: null,
        connectedAt: null,
        lastCheck: null,
        settings: defaultViraSettings(),
      };

  return <ViraSettingsClient initialState={initialState} />;
}
