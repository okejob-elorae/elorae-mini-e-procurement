import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { asalPermintaan } from "@/lib/creative/kalender-langganan";
import { hasPermission } from "@/lib/rbac";
import { getViraBaseUrl, getViraWidgetUrl, VIRA_USE_PERMISSION } from "@/lib/vira/config";
import { matchingSlotForOrigin, readViraConnection } from "@/lib/vira/connection";
import { ViraWidget, type ViraWidgetConfig } from "@/components/vira/ViraWidget";
import { BackofficeShell } from "./BackofficeShell";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function BackofficeLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();
  const canUseVira =
    !!session?.user && hasPermission(session.user.permissions ?? [], VIRA_USE_PERMISSION);

  let widgetConfig: ViraWidgetConfig | null = null;
  if (canUseVira) {
    const hdrs = await headers();
    const ownOrigin = asalPermintaan((name) => hdrs.get(name), "http://localhost:3000");
    const read = await readViraConnection();
    if (read.status === "ok") {
      const current = matchingSlotForOrigin(read.connection.current, ownOrigin);
      if (current) {
        widgetConfig = {
          app: current.appId,
          runtimeUrl: getViraBaseUrl(),
          widgetUrl: getViraWidgetUrl(),
          locale: read.connection.settings.chatLanguage,
        };
      }
    }
  }

  return (
    <>
      <BackofficeShell>{children}</BackofficeShell>
      <ViraWidget config={widgetConfig} />
    </>
  );
}
