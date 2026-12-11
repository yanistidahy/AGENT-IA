"use client";

import { useRouter } from "next/navigation";
import type { StageWithAction } from "@/lib/api/reference";
import type { ReminderDelays } from "@/lib/domain/automation";
import type { PilotageSettings, SettingsListKind } from "@/lib/domain/types";
import type { AgentProfile } from "@/lib/api/agents";
import { BackupPanel } from "./backup-panel";
import { ListEditor } from "./list-editor";
import { PilotageForm } from "./pilotage-form";
import { RelancesForm } from "./relances-form";
import { TargetsForm } from "./targets-form";
import type { WeeklyTargets } from "@/lib/domain/pilotage";
import { SequenceEditor, type SequenceEditable } from "./sequence-editor";
import { TagsEditor } from "./tags-editor";
import { MaintenancePanel } from "./maintenance-panel";
import { ApiDiagnostic } from "./api-diagnostic";
import { MailPanel, type MailStatus, type Signatory } from "./mail-panel";
import { LogoPanel, type LogoState } from "./logo-panel";
import { VideoPanel, type VideoState } from "./video-panel";
import { MailboxesPanel } from "./mailboxes-panel";
import type { MailboxDraft } from "./mailbox-fields";
import { ImapPanel, type ImapStatus, type TrackingStatus, type SendLimits } from "./imap-panel";
import { InboxPanel, type InboxStatus } from "./inbox-panel";
import { SnapshotsPanel } from "./snapshots-panel";
import { CouncilPanel } from "./council-panel";
import { ShiftsPanel } from "./shifts-panel";
import { ModelsForm, type ModelsSettings } from "./models-form";
import { StagesEditor } from "./stages-editor";
import { RoleAnglesPanel } from "./role-angles-panel";
import { ContactGroupsPanel } from "./contact-groups-panel";
import type { RoleCoverage } from "@/lib/api/role-angles";

interface SettingsViewProps {
  readonly sequences: readonly SequenceEditable[];
  readonly stages: readonly StageWithAction[];
  readonly dealCounts: Record<string, number>;
  readonly settings: PilotageSettings;
  readonly tokenBudget: number;
  readonly mail: MailStatus;
  readonly logo: LogoState;
  readonly video: VideoState;
  /** Les boîtes, avec la variable d'environnement de chacune. */
  readonly mailboxes: readonly MailboxDraft[];
  readonly passwordEnv: string;
  readonly signatories: readonly Signatory[];
  readonly imap: ImapStatus;
  readonly inbox: InboxStatus;
  readonly tracking: TrackingStatus;
  readonly limits: SendLimits;
  readonly dailyCap: number;
  readonly delays: ReminderDelays;
  /** Cibles hebdomadaires du pilotage. `0` = pas de cible. */
  readonly targets: WeeklyTargets;
  /** Fenêtre de l'avertissement « collègue déjà écrit », en jours. */
  readonly colleagueWarningDays: number;
  readonly lists: Record<SettingsListKind, readonly string[]>;
  readonly tags: ReadonlyArray<{ value: string; count: number }>;
  readonly agents: readonly AgentProfile[];
  readonly modelSettings: ModelsSettings;
  /**
   * Le rapport de coûts, rendu **côté serveur** et passé en enfant.
   *
   * Un tableau de chiffres déjà agrégés n'a aucune raison de traverser la
   * frontière client : il est composé dans la page et posé ici.
   */
  /**
   * L'identité du déploiement, rendue **côté serveur** — elle vient de
   * `process.env`, qui n'existe pas dans le navigateur.
   */
  readonly roleAngles: RoleCoverage;
  /** Les compteurs de groupes de fonction, lus côté serveur. */
  readonly contactGroups: {
    readonly byGroup: Readonly<Record<string, number>>;
    readonly unclassified: number;
    readonly total: number;
  };
  readonly deploy: React.ReactNode;
  readonly costs: React.ReactNode;
  /**
   * Le diagnostic des ouvertures, rendu **côté serveur** et passé en enfant —
   * même raison que `costs` : des lignes déjà agrégées n'ont pas à traverser la
   * frontière client.
   */
  readonly opens: React.ReactNode;
  readonly lemlist: React.ReactNode;
  readonly backfill: React.ReactNode;
  /**
   * La section LinkedIn, **absente** quand `LINKEDIN_COPILOT_ENABLED` n'est pas
   * mis : la page ne la passe pas, donc l'écran ne la rend pas.
   */
  readonly linkedin?: React.ReactNode;
}

const LIST_LABELS: Array<{ kind: SettingsListKind; label: string }> = [
  { kind: "owners", label: "Propriétaires" },
  { kind: "offers", label: "Offres" },
  { kind: "sources", label: "Sources" },
  { kind: "lifecycles", label: "Cycles de vie" },
];

export function SettingsView({
  sequences,
  stages,
  dealCounts,
  settings,
  tokenBudget,
  mail,
  logo,
  video,
  mailboxes,
  passwordEnv,
  signatories,
  imap,
  inbox,
  opens,
  lemlist,
  backfill,
  linkedin,
  tracking,
  limits,
  dailyCap,
  delays,
  targets,
  colleagueWarningDays,
  lists,
  tags,
  agents,
  roleAngles,
  contactGroups,
  modelSettings,
  costs,
  deploy,
}: SettingsViewProps) {
  const router = useRouter();
  const refresh = () => router.refresh();

  return (
    <div className="px-6 py-6">
      <header className="mb-5">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Réglages</h1>
        <p className="mt-0.5 text-[13px] text-muted">
          Ces valeurs pilotent le reste de l'application : seuils d'alerte, colonnes du
          Kanban, menus déroulants.
        </p>
      </header>

      <Section
        title="Version déployée"
        hint="quel commit sert cet écran, et depuis quand"
      >
        {deploy}
      </Section>

      <Section
        title="Conseil"
        hint="nom, rôle, photo et cadence de chaque agent — l'identifiant technique ne bouge pas"
      >
        <CouncilPanel agents={agents} />
      </Section>

      <Section
        title="Groupes de fonction"
        hint="à qui on écrit — un groupe par fiche, déduit de la fonction, corrigible à la main"
      >
        <ContactGroupsPanel initial={contactGroups} />
      </Section>

      <Section
        title="Notes d'angle par rôle"
        hint="ce qui compte pour chaque interlocuteur — Alex écrit avec, jamais sans"
      >
        <RoleAnglesPanel
          initial={roleAngles}
          warningDays={colleagueWarningDays}
          onSaved={refresh}
        />
      </Section>

      <Section
        title="Messagerie"
        hint="envoi par SMTP, copie dans « Envoyés », et détection des réponses"
      >
        <div className="space-y-4">
          <MailboxesPanel initial={mailboxes} />
          <MailPanel initial={mail} />
          <LogoPanel initial={logo} />
          <VideoPanel initial={video} />
          <ImapPanel
            initial={imap}
            initialTracking={tracking}
            initialLimits={limits}
            initialDailyCap={dailyCap}
          />
          <InboxPanel initial={inbox} />
          {opens}
          {/* La prospection sortante vit désormais aussi dans lemlist : la
              section s'ouvre là où les autres canaux d'envoi se règlent. */}
          {lemlist}
          {/* La reprise de l'historique du CRM : même section, parce qu'elle
              répond à la même question — « pourquoi /pilotage ne montre-t-il
              pas ce que j'ai envoyé ? ». */}
          {backfill}
        </div>
      </Section>

      {linkedin !== undefined && linkedin !== null && (
        <div id="linkedin">
          <Section title="LinkedIn" hint="la file du jour, le plafond de brouillons et la voix">
            {linkedin}
          </Section>
        </div>
      )}

      <Section
        title="Coûts de l'API"
        hint="ce que le mois a coûté, et quel modèle sert à quoi"
      >
        <div className="space-y-5">
          {costs}
          <ModelsForm initial={modelSettings} onSaved={refresh} />
        </div>
      </Section>

      <Section
        title="Connexion à l'API"
        hint="diagnostique un refus de l'API en nommant le champ en cause"
      >
        <ApiDiagnostic />
      </Section>

      <Section
        title="Seuils et objectif"
        hint="pilotent la chaleur des affaires, les alertes et la colonne « dernière touche »"
      >
        <PilotageForm settings={settings} tokenBudget={tokenBudget} onSaved={refresh} />
      </Section>

      <Section
        title="Délais de relance"
        hint="pré-remplissent la date proposée après une interaction — rien n'est écrit sans vous"
      >
        <RelancesForm delays={delays} onSaved={refresh} />
      </Section>

      <Section
        title="Cibles hebdomadaires"
        hint="l'avancement de la semaine s'affiche sur Pilotage"
      >
        <TargetsForm targets={targets} onSaved={refresh} />
      </Section>

      <Section title="Étapes du pipeline" hint="l'ordre ici est l'ordre des colonnes du Kanban">
        <StagesEditor stages={stages} dealCounts={dealCounts} onSaved={refresh} />
      </Section>

      <Section title="Listes éditables" hint="une valeur par ligne">
        <div className="grid gap-3 sm:grid-cols-2">
          {LIST_LABELS.map(({ kind, label }) => (
            <ListEditor
              key={kind}
              kind={kind}
              label={label}
              values={lists[kind]}
              onSaved={refresh}
            />
          ))}
        </div>
      </Section>

      <Section
        title="Étiquettes"
        hint="renommer met à jour toutes les fiches ; supprimer efface l'étiquette, pas les contacts"
      >
        <TagsEditor tags={tags} onSaved={refresh} />
      </Section>

      <Section
        title="Séquences"
        hint="lancez-les depuis la fiche d'un contact, d'une société ou d'une affaire"
      >
        <div className="grid gap-3">
          {sequences.map((sequence) => (
            <SequenceEditor key={sequence.id} sequence={sequence} onSaved={refresh} />
          ))}
        </div>
      </Section>

      <Section
        title="Vacations des agents"
        hint="ce que chaque passage a coûté, et ce qu'il a produit — y compris les échecs"
      >
        <ShiftsPanel />
      </Section>

      <Section
        title="Corrections de données"
        hint="simulez d'abord — rien ne s'écrit sans confirmation, et le détail s'affiche avant"
      >
        <MaintenancePanel />
      </Section>

      <Section
        title="Sauvegardes automatiques"
        hint="un instantané par jour, 14 quotidiennes et 8 hebdomadaires conservées"
      >
        <SnapshotsPanel />
      </Section>

      <Section title="Sauvegarde" hint="exportez avant toute manipulation risquée">
        <BackupPanel onRestored={refresh} />
      </Section>
    </div>
  );
}

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-6">
      <h2 className="mb-2.5 flex flex-wrap items-baseline gap-2 font-display text-sm font-semibold">
        {title}
        {hint !== undefined && (
          <span className="text-[12px] font-normal text-muted">{hint}</span>
        )}
      </h2>
      {children}
    </section>
  );
}
