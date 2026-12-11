import { notFound } from "next/navigation";
import { linkedinEnabled } from "@/lib/api/linkedin-flag";
import { readQueue } from "@/lib/api/linkedin-queue";
import { readConnectionsOverview } from "@/lib/api/linkedin-import";
import { listContactOptions } from "@/lib/api/contact-options";
import { QueueView } from "@/components/linkedin/queue-view";

export const dynamic = "force-dynamic";

/**
 * **La file LinkedIn.**
 *
 * Derrière `LINKEDIN_COPILOT_ENABLED` : interrupteur absent, l'écran n'existe
 * pas (404), au même titre que ses routes. La page **lit** la file ; elle ne
 * prépare rien et n'appelle jamais le modèle, donc l'ouvrir ne coûte rien.
 */
export default async function LinkedinPage() {
  if (!linkedinEnabled()) notFound();

  const [queue, overview, contacts] = await Promise.all([
    readQueue(),
    readConnectionsOverview(),
    listContactOptions(),
  ]);

  return (
    <QueueView
      initial={queue}
      contacts={contacts}
      connections={{ ...overview, lastImportAt: overview.lastImportAt?.toISOString() ?? null }}
    />
  );
}
