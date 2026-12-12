import { SettingsView } from "@/components/settings/settings-view";
import {
  getPilotage,
  getReminderDelays,
  listOffers,
  listOwners,
  listSources,
  listStagesWithActions,
} from "@/lib/api/reference";
import { listSequences } from "@/lib/api/sequences";
import { listTags } from "@/lib/api/contacts";
import { readGroupCounts } from "@/lib/api/contact-groups";
import { prisma as db } from "@/lib/db";
import { stageDealCounts } from "@/lib/api/settings";
import { prisma } from "@/lib/db";
import { listAgentProfiles } from "@/lib/api/agents";
import { readMailStatus, PASSWORD_ENV } from "@/lib/api/mail";
import { listMailboxViews } from "@/lib/api/mailboxes";
import { readImapStatus } from "@/lib/api/imap";
import { inboxHealth } from "@/lib/api/inbox-health";
import { readRoleCoverage } from "@/lib/api/role-angles";
import { readTrackingConfig } from "@/lib/api/email-sends";
import { readDailyCap } from "@/lib/api/mailbox-cap";
import { readLimits } from "@/lib/api/send-rate";
import { listSignatories } from "@/lib/api/signatories";
import { LIFECYCLES } from "@/lib/domain/types";
import { readUsageReport } from "@/lib/api/usage";
import { CostPanel } from "@/components/settings/cost-panel";
import { OpenAuditPanel } from "@/components/settings/open-audit-panel";
import { LemlistPanel } from "@/components/settings/lemlist-panel";
import { LinkedinPanel } from "@/components/settings/linkedin-panel";
import { LinkedinAccountPanel } from "@/components/settings/linkedin-account";
import { readAccountStatus } from "@/lib/api/linkedin-account";
import { linkedinEnabled } from "@/lib/api/linkedin-flag";
import { readLinkedinSettings } from "@/lib/api/linkedin-config";
import { BackfillPanel } from "@/components/settings/backfill-panel";
import { readLemlistStatus } from "@/lib/api/lemlist-sync";
import { readOpenAudit } from "@/lib/api/open-audit";
import { DEFAULT_MODELS } from "@/lib/domain/model-pricing";
import { DEFAULT_TARGETS } from "@/lib/domain/pilotage";
import { DeployCard } from "@/components/settings/deploy-card";
import { readLogoPanelState } from "@/lib/api/logo-panel";
import { readVideoPanelState } from "@/lib/api/video-panel";
import { publicBaseUrl } from "@/lib/api/email-sends";
import { readDeployInfo } from "@/lib/deploy-info";

export const dynamic = "force-dynamic";

export default async function ReglagesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
  const [
    sequences,
    stages,
    dealCounts,
    settings,
    delays,
    owners,
    offers,
    sources,
    lifecycleRows,
    tags,
    settingsRow,
    agents,
    mail,
    signatories,
    usage,
  ] = await Promise.all([
      listSequences(),
      listStagesWithActions(),
      stageDealCounts(),
      getPilotage(),
      getReminderDelays(),
      listOwners(),
      listOffers(),
      listSources(),
      prisma.settingsList.findMany({
        where: { kind: "lifecycles" },
        orderBy: { position: "asc" },
        select: { value: true },
      }),
      listTags(),
      db.settings.findUnique({ where: { id: "singleton" } }),
      listAgentProfiles(),
      readMailStatus(),
      listSignatories(),
      readUsageReport(),
    ]);

  // Lus après `mail` : l'état IMAP dépend de l'identifiant et du secret SMTP.
  const imap = await readImapStatus(mail, mail.passwordSet);
  // Lu après `imap` : « configuré » veut dire que le relevé pourrait tourner,
  // ce qui dépend de l'hôte, de l'identifiant et du secret.
  const inbox = await inboxHealth(imap.ready);
  // Le logo, par la composition partagée avec la route de téléversement :
  // deux compositions finiraient par afficher deux écrans différents.
  const lemlistStatus = await readLemlistStatus();
  const linkedinSettings = linkedinEnabled() ? await readLinkedinSettings() : null;
  const linkedinAccount = linkedinEnabled() ? await readAccountStatus() : null;
  const linkedinReturn = one(query["linkedin"]);
  const logo = await readLogoPanelState();
  // La vidéo, même motif : une seule composition, partagée avec sa route.
  const video = await readVideoPanelState();
  const roleAngles = await readRoleCoverage();
  const contactGroups = await readGroupCounts();
  const tracking = await readTrackingConfig();
  const limits = await readLimits();
  const dailyCap = await readDailyCap();
  const openAudit = await readOpenAudit();
  const lifecycles = lifecycleRows.map((row) => row.value);

  return (
    <>
      {/*
        Les réglages sont un écran de bureau, et il le dit. Corrections de
        maintenance, éditeur de séquences, relecture des domaines : tout ici
        écrit en base après relecture ligne à ligne — un travail qui demande de
        voir ce qu'on valide, pas un écran rendu cassé à 390 px. Le contenu
        reste dans le DOM (`lg` le rend) : aucune « version mobile » séparée,
        la même page dit simplement où elle se travaille.
      */}
      <div className="px-5 py-10 lg:hidden">
        <div className="mx-auto max-w-[42ch] rounded-card border border-line bg-surface px-5 py-6 text-center shadow-card">
          <b className="mb-1.5 block font-display text-[16px]">
            Cet écran demande un écran large
          </b>
          <p className="text-[13.5px] leading-relaxed text-muted">
            Les réglages — corrections de données, séquences, relecture des
            domaines — se valident ligne à ligne. Ouvrez cette page depuis un
            ordinateur ; le reste du CRM fonctionne sur ce téléphone.
          </p>
        </div>
      </div>

      <div className="max-lg:hidden">
    <SettingsView
      sequences={sequences.map((sequence) => ({
        id: sequence.id,
        name: sequence.name,
        trigger: sequence.trigger,
        active: sequence.active,
        steps: sequence.steps.map((step) => ({
          day: step.day,
          channel: step.channel,
          label: step.label,
        })),
      }))}
      agents={agents}
      roleAngles={roleAngles}
      contactGroups={contactGroups}
      mail={mail}
      logo={logo}
      video={video}
      passwordEnv={PASSWORD_ENV}
      mailboxes={await listMailboxViews()}
      signatories={signatories}
      imap={imap}
      inbox={{
        enabled: inbox.enabled,
        configured: inbox.configured,
        lastPollAt: inbox.lastPollAt?.toISOString() ?? null,
        stale: inbox.stale,
        hours: inbox.hours,
      }}
      tracking={tracking}
      limits={limits}
      dailyCap={dailyCap}
      stages={stages}
      dealCounts={dealCounts}
      settings={settings}
      tokenBudget={settingsRow?.shiftTokenBudget ?? 4000}
      modelSettings={{
        draft: settingsRow?.modelDraft ?? DEFAULT_MODELS.draft,
        revision: settingsRow?.modelRevision ?? DEFAULT_MODELS.revision,
        chat: settingsRow?.modelChat ?? DEFAULT_MODELS.chat,
        shift: settingsRow?.modelShift ?? DEFAULT_MODELS.shift,
        monthlyBudgetCents: settingsRow?.monthlyBudgetCents ?? 2000,
      }}
      deploy={<DeployCard deploy={readDeployInfo()} now={new Date()} />}
      costs={<CostPanel report={usage} />}
      opens={<OpenAuditPanel audit={openAudit} />}
      backfill={<BackfillPanel />}
      lemlist={
        <LemlistPanel
          // Le panneau garde son état : la clé le remonte quand « lemlist n'est
          // plus utilisé » change, sans quoi il afficherait l'état d'avant.
          key={lemlistStatus.status}
          initial={{
            ...lemlistStatus,
            lastSuccessAt: lemlistStatus.lastSuccessAt?.toISOString() ?? null,
            lastAttemptAt: lemlistStatus.lastAttemptAt?.toISOString() ?? null,
          }}
        />
      }
      linkedin={
        linkedinSettings === null || linkedinAccount === null ? undefined : (
          <>
            <LinkedinAccountPanel
              status={linkedinAccount}
              returned={linkedinReturn === "" ? null : { code: linkedinReturn, message: one(query["linkedinMessage"]) }}
            />
            <LinkedinPanel
              initial={{
                lemlistRetired: linkedinSettings.lemlistRetired,
                dmDailyCap: linkedinSettings.dmDailyCap,
                thanksDays: linkedinSettings.thanksDays,
                dmMaxChars: linkedinSettings.dmMaxChars,
                forbiddenTerms: linkedinSettings.forbiddenTerms,
                voiceDm: linkedinSettings.voiceDm,
                voiceComment: linkedinSettings.voiceComment,
              }}
            />
          </>
        )
      }
      delays={delays}
      colleagueWarningDays={settingsRow?.colleagueWarningDays ?? 30}
      targets={{
        messages: settingsRow?.cibleMessagesSemaine ?? DEFAULT_TARGETS.messages,
        demos: settingsRow?.cibleDemosSemaine ?? DEFAULT_TARGETS.demos,
        qualified: settingsRow?.cibleQualifieesSemaine ?? DEFAULT_TARGETS.qualified,
      }}
      tags={tags}
      lists={{
        owners,
        offers,
        sources,
        // Repli sur l'union du domaine : la liste peut ne jamais avoir été peuplée.
        lifecycles: lifecycles.length > 0 ? lifecycles : [...LIFECYCLES],
      }}
    />
      </div>
    </>
  );
}
