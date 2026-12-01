import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** Old Production menu path — keep bookmarks working. */
export default function ServiceTypesRedirect() {
  redirect("/backoffice/settings/service-types");
}
