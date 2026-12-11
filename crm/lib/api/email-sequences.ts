import "server-only";
import { z } from "zod";
import { lemlistRetired } from "./linkedin-config";
import {
  STEP_MODES,
  subjectTagErrors,
  toStepMode,
  type StepMode,
} from "../domain/merge-tags";
import {
  CONTACT_GROUPS,
  GROUP_LABELS,
  isContactGroup,
  type ContactGroup,
} from "../domain/contact-group";
import {
  subjectForGroup,
  SUBJECT_MODES,
  toSubjectMode,
  type StepVariant,
} from "../domain/step-variants";
import { activeLemlistCampaign, type LemlistTouch } from "../domain/lemlist";
import { REMOVED } from "../domain/campaign-members";
import { prisma } from "../db";
import { autoUnlock, BLOCK_LABELS, MAX_STEPS, type AutoUnlock } from "../domain/sequence-rules";
import { contactTitle } from "../domain/contact-identity";
import type { ResyncReport } from "../domain/departure-content";
import { resyncManualDepartures } from "./manual-resync";
import {
  daysUntilDue,
  FINISHED_STATUS,
  reopenable,
  type ReopenCandidate,
  type ReopenExclusion,
  type ReopenPlan,
} from "../domain/sequence-reopen";

/**
 * Les séquences d'emails : définition, inscriptions, état du verrou.
 *
 * **Distinctes des séquences de tâches du jalon 4.** Celles-ci envoient des
 * messages, celles-là créent des tâches à faire à la main. Les fondre aurait
 * produit un objet dont la moitié des champs n'aurait eu de sens qu'une fois
 * sur deux — et un écran obligé de demander « celle-ci envoie-t-elle
 * vraiment ? » à chaque ligne.
 */

export interface SequenceStepView {
  readonly id: string;
  readonly position: number;
  readonly delayDays: number;
  readonly brief: string;
  /** `alex` ou `manual` (jalon 87). */
  readonly mode: StepMode;
  /** Le gabarit d'une étape écrite à la main ; vides pour une étape d'Alex. */
  readonly subject: string;
  readonly body: string;
  /**
   * Le dernier objet **réellement composé** pour cette étape.
   *
   * Une étape ne porte pas de texte : elle porte une consigne, et le message
   * est écrit par contact au moment de composer. Le seul aperçu honnête de ce
   * qu'elle produit est donc un objet déjà sorti — vide tant qu'aucun départ
   * n'a été écrit, jamais un exemple inventé.
   */
  readonly lastSubject: string;
  /**
   * Les variantes par groupe de fonction, celles qui sont écrites seulement.
   *
   * Elles voyagent avec l'étape dans les deux sens : l'écran les reçoit, les
   * modifie et les renvoie. Un groupe absent de cette liste reçoit le message
   * par défaut de l'étape.
   */
  readonly variants: readonly StepVariant[];
}

export interface SequenceView {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly autoMode: boolean;
  readonly steps: readonly SequenceStepView[];
  readonly enrolled: number;
  readonly running: number;
  /** L'état du verrou, calculé — jamais stocké, donc jamais périmé. */
  readonly unlock: AutoUnlock;
}

/**
 * Ce qui déverrouille le mode automatique, compté depuis les faits.
 *
 * `validated` ne compte que les départs **décidés à la main** (`auto: false`) :
 * compter les envois automatiques ferait grandir le compteur tout seul une fois
 * le mode activé, ce qui reviendrait à ce qu'il se justifie lui-même.
 *
 * `replies` compte les inscriptions arrêtées parce que le contact a répondu.
 * C'est la seule mesure disponible tant que la détection est manuelle, et elle
 * a le mérite d'être exactement ce qu'on veut savoir : cette séquence a-t-elle
 * déjà fait parler quelqu'un ?
 */
async function unlockFor(sequenceId: string): Promise<AutoUnlock> {
  const [validated, replies] = await Promise.all([
    prisma.sequenceDeparture.count({
      where: { status: "sent", auto: false, enrollment: { sequenceId } },
    }),
    prisma.sequenceEnrollment.count({
      where: { sequenceId, status: "stopped", stopReason: { contains: "répondu" } },
    }),
  ]);
  return autoUnlock(validated, replies);
}

/**
 * Le dernier objet composé, par rang d'étape.
 *
 * Une seule requête pour toute la séquence plutôt qu'une par étape : trois
 * allers-retours pour trois lignes d'aperçu seraient un prix absurde, et la
 * liste des rangs se compte sur les doigts d'une main.
 */
async function lastSubjects(sequenceId: string): Promise<Map<number, string>> {
  const rows = await prisma.sequenceDeparture.findMany({
    where: { enrollment: { sequenceId }, subject: { not: "" } },
    orderBy: { createdAt: "desc" },
    select: { step: true, subject: true },
    take: 60,
  });
  const map = new Map<number, string>();
  // Antéchronologique : la première rencontrée est la plus récente.
  for (const row of rows) if (!map.has(row.step)) map.set(row.step, row.subject);
  return map;
}

export async function listSequences(): Promise<SequenceView[]> {
  const rows = await prisma.emailSequence.findMany({
    orderBy: { createdAt: "asc" },
    include: {
      steps: { orderBy: { position: "asc" }, include: { variants: true } },
      _count: { select: { enrollments: true } },
    },
  });

  const views: SequenceView[] = [];
  for (const row of rows) {
    const running = await prisma.sequenceEnrollment.count({
      where: { sequenceId: row.id, status: "active" },
    });
    const samples = await lastSubjects(row.id);
    views.push({
      id: row.id,
      name: row.name,
      active: row.active,
      autoMode: row.autoMode,
      steps: row.steps.map((step) => ({
        id: step.id,
        position: step.position,
        delayDays: step.delayDays,
        brief: step.brief,
        mode: toStepMode(step.mode),
        subjectMode: toSubjectMode(step.subjectMode),
        subject: step.subject,
        body: step.body,
        lastSubject: samples.get(step.position) ?? "",
        variants: step.variants
          .filter((variant) => isContactGroup(variant.group))
          .map((variant) => ({
            group: variant.group as ContactGroup,
            subject: variant.subject,
            body: variant.body,
          })),
      })),
      enrolled: row._count.enrollments,
      running,
      unlock: await unlockFor(row.id),
    });
  }
  return views;
}

/**
 * Qui l'ajout d'une étape rouvrirait, et quand chacun serait dû.
 *
 * **N'écrit rien** : c'est la phrase de confirmation qui se compose ici, et
 * elle est demandée avant l'enregistrement — les étapes proposées viennent donc
 * du formulaire, pas de la base.
 */
export async function planReopen(
  sequenceId: string,
  steps: ReadonlyArray<{ readonly delayDays: number }>,
  now = new Date(),
): Promise<ReopenPlan> {
  const rows = await prisma.sequenceEnrollment.findMany({
    where: { sequenceId, status: { not: "active" } },
    include: {
      contact: {
        select: {
          firstName: true,
          lastName: true,
          email: true,
          instagram: true,
          company: { select: { name: true } },
        },
      },
    },
  });

  const candidates: ReopenCandidate[] = [];
  const excluded: ReopenExclusion[] = [];
  // Les motifs **tels qu'en base** : c'est ce que l'écran affichera le jour où
  // rien ne rouvre, et c'est la seule façon de voir ce que la base porte
  // vraiment plutôt que ce que le code croit qu'elle porte.
  const reasons = new Map<string, number>();
  let exhausted = 0;
  let step = Number.POSITIVE_INFINITY;

  for (const row of rows) {
    const name = contactTitle(row.contact);
    reasons.set(row.stopReason, (reasons.get(row.stopReason) ?? 0) + 1);
    if (!reopenable(row.status, row.stopReason)) {
      // Retirée à la main, a répondu, fiche close, opposition : ces motifs
      // protègent la personne, et ils sont nommés plutôt que tus.
      excluded.push({ name, reason: row.stopReason });
      continue;
    }

    const wanted = row.lastStep + 1;
    const next = steps[wanted - 1];
    // Personne ne rouvre sans étape à recevoir : quelqu'un qui a déjà eu les
    // trois étapes n'est pas concerné par l'ajout d'une quatrième, qui
    // n'existe pas.
    if (next === undefined) {
      exhausted += 1;
      continue;
    }

    step = Math.min(step, wanted);
    candidates.push({
      enrollmentId: row.id,
      name,
      inDays: daysUntilDue(row.lastSentAt, next.delayDays, now),
    });
  }

  return {
    step: Number.isFinite(step) ? step : steps.length,
    candidates,
    excluded,
    reasons: [...reasons.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count),
    exhausted,
  };
}

/**
 * Rouvre les inscriptions que la séquence avait épuisées.
 *
 * `lastStep` et `lastSentAt` ne bougent pas, et c'est tout le mécanisme : la
 * personne reprend **là où elle en était**, donc son étape suivante et son
 * délai se calculent depuis son dernier message. Les remettre à zéro lui
 * renverrait le premier message.
 */
export async function applyReopen(sequenceId: string): Promise<{ reopened: number }> {
  const steps = await prisma.emailSequenceStep.count({ where: { sequenceId } });

  /*
    **La sélection se fait par `reopenable`, pas par une clause SQL jumelle.**
    La première version filtrait `status: FINISHED_STATUS` et
    `stopReason: BLOCK_LABELS.finished` directement dans le `updateMany` : une
    seconde écriture de la règle, à côté de celle du domaine, et c'est celle-là
    qui décidait réellement. Le jour où la base porte l'une des deux moitiés
    sous une autre forme, le plan annonce des candidats et l'écriture n'en
    trouve aucun — ou l'inverse. Une seule fonction tranche désormais, et le
    `updateMany` ne fait qu'appliquer sa liste.
  */
  const closed = await prisma.sequenceEnrollment.findMany({
    where: { sequenceId, status: { not: "active" }, lastStep: { lt: steps } },
    select: { id: true, status: true, stopReason: true },
  });
  const ids = closed
    .filter((row) => reopenable(row.status, row.stopReason))
    .map((row) => row.id);
  if (ids.length === 0) return { reopened: 0 };

  const { count } = await prisma.sequenceEnrollment.updateMany({
    where: { id: { in: ids } },
    data: { status: "active", stopReason: "" },
  });
  return { reopened: count };
}

/**
 * Referme celles qui n'ont plus d'étape à recevoir.
 *
 * Retirer une étape qu'on vient d'ajouter doit **rendre l'état d'avant**, sans
 * attendre qu'une composition passe : les inscriptions rouvertes redeviennent
 * terminées, et leurs brouillons jamais partis disparaissent avec l'étape qui
 * les justifiait. Ce qui est **envoyé** ne bouge pas — c'est un fait.
 */
async function closeWithoutNextStep(sequenceId: string, steps: number): Promise<void> {
  await prisma.sequenceDeparture.deleteMany({
    where: { enrollment: { sequenceId }, step: { gt: steps }, status: { not: "sent" } },
  });
  await prisma.sequenceEnrollment.updateMany({
    where: { sequenceId, status: "active", lastStep: { gte: steps } },
    data: { status: FINISHED_STATUS, stopReason: BLOCK_LABELS.finished },
  });
}

export const sequenceSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1, "Le nom ne peut pas être vide").max(80),
  active: z.boolean(),
  autoMode: z.boolean(),
  steps: z
    .array(
      z.object({
        delayDays: z.number().int().min(0, "Un délai ne peut être négatif").max(90),
        brief: z.string().trim().max(400),
        // Le mode est **validé ici**, pas seulement à l'écran : une valeur
        // inconnue retomberait sur `alex` à la lecture, donc sur un texte écrit
        // à la main qui ne partirait jamais. Mieux vaut refuser la charge utile.
        mode: z.enum(STEP_MODES).default("alex"),
        /*
          **D'où vient l'objet de cette étape** (jalon 104). Validé ici et pas
          seulement à l'écran : une valeur inconnue retomberait sur « garder le
          fil » à la lecture, donc sur un objet que personne n'a choisi.
        */
        subjectMode: z.enum(SUBJECT_MODES).default("thread"),
        subject: z.string().trim().max(200).default(""),
        body: z.string().max(8000).default(""),
        /**
         * Les variantes par groupe de fonction.
         *
         * **Envoyées avec l'étape, et remplacées avec elle.** Les étapes sont
         * réécrites d'un bloc à chaque enregistrement : une variante attachée à
         * l'ancienne ligne partirait en cascade. L'écran manipule donc l'état
         * complet, variantes comprises, et une variante absente de l'envoi est
         * une variante retirée — exactement le contrat des étapes.
         */
        variants: z
          .array(
            z.object({
              group: z.enum(CONTACT_GROUPS),
              subject: z.string().trim().max(200).default(""),
              body: z.string().max(8000).default(""),
            }),
          )
          .max(CONTACT_GROUPS.length)
          .default([]),
      }),
    )
    .min(1, "Une séquence a au moins une étape")
    // **Trois au maximum**, refusé ici et pas seulement à l'écran : la limite
    // est une décision produit, et une route appelée directement doit s'y
    // heurter comme le formulaire.
    .max(MAX_STEPS, `Trois étapes au maximum`),
});

export type SequenceInput = z.infer<typeof sequenceSchema>;

/**
 * Enregistre une séquence.
 *
 * **Le mode automatique est refusé si les conditions ne sont pas réunies**, et
 * le refus est explicite. L'écran verrouille déjà l'interrupteur ; le serveur
 * le revérifie, parce que l'écran n'est pas la seule porte — c'est la même
 * règle que l'acceptation groupée des domaines au jalon 26.
 */
export async function saveSequence(
  input: SequenceInput,
): Promise<
  { ok: true; sequence: SequenceView; resync: ResyncReport } | { ok: false; message: string }
> {
  const id = input.id;

  if (input.autoMode && id !== undefined) {
    const unlock = await unlockFor(id);
    if (!unlock.unlocked) {
      return { ok: false, message: `Mode automatique indisponible. ${unlock.reason}` };
    }
  }
  if (input.autoMode && id === undefined) {
    return {
      ok: false,
      message:
        "Une séquence qui vient d'être créée ne peut pas démarrer en automatique : elle n'a encore rien prouvé.",
    };
  }

  /*
    **Jamais d'objet vide, refusé avant d'écrire.**

    Une variante sans objet retombe explicitement sur celui de l'étape
    (`templateFor`), et c'est le cas fréquent : l'objet est souvent le même pour
    les quatre groupes. Mais si l'étape n'en porte pas non plus, plus rien ne
    rattrape, et un `Subject:` vide part — un message qui ne se lit pas, quand
    les filtres le laissent passer. Le refus nomme l'étape et le geste plutôt
    que de laisser l'écran deviner.
  */
  /*
    **L'objet se juge sur celui du fil, pas sur celui de l'étape.** Depuis le
    jalon 101, une relance reprend l'objet de l'étape 1 : exiger qu'elle en
    porte un à elle refuserait un enregistrement parfaitement correct.
  */
  /*
    Les étapes telles que le décideur les lit : leur objet, **leur mode**, et
    leurs variantes. C'est `subjectForGroup` qui tranche, donc la validation voit
    exactement ce que l'envoi verra — y compris qu'une étape en mode « Garder »
    ignore l'objet qu'elle porte encore en base.
  */
  const positions = input.steps.map((step, index) => ({
    position: index + 1,
    subject: step.subject,
    subjectMode: step.subjectMode,
    variants: step.variants,
  }));

  for (const [index, step] of input.steps.entries()) {
    if (toStepMode(step.mode) !== "manual") continue;

    /*
      **{video} est refusée dans un objet, avec sa raison.** Un objet ne porte
      pas de lien cliquable : remplacer la balise par son libellé ferait partir
      un appel à l'action qui n'en est pas un. La phrase vient du domaine, donc
      l'éditeur et cette route disent exactement la même chose.
    */
    for (const error of subjectTagErrors(step.subject)) {
      return {
        ok: false,
        message: `Étape ${index + 1}, objet : ${error.tag} n'y est pas acceptée, ${error.reason}. Retirez-la de l'objet, elle reste utilisable dans le message.`,
      };
    }
    for (const variant of step.variants) {
      for (const error of subjectTagErrors(variant.subject)) {
        return {
          ok: false,
          message: `Étape ${index + 1}, variante « ${GROUP_LABELS[variant.group]} », objet : ${error.tag} n'y est pas acceptée, ${error.reason}.`,
        };
      }
    }

    /*
      **L'objet du fil se juge groupe par groupe** (jalon 103) : une variante
      Direction dont l'objet vit sur la variante d'étape 1 est parfaitement
      valide, même quand le défaut de l'étape 1 est vide. Lire le seul défaut
      refusait cet enregistrement — et c'était l'autre moitié du même défaut.
    */
    for (const variant of step.variants) {
      if (variant.subject.trim() !== "" || variant.body.trim() !== "") {
        const plan = subjectForGroup(positions, index + 1, variant.group);
        if (plan.template.trim() === "") {
          return {
            ok: false,
            message:
              `Étape ${index + 1}, variante « ${GROUP_LABELS[variant.group]} » : aucun objet. ` +
              "Écrivez-en un sur la variante, ou sur le message par défaut de l'étape 1 — " +
              "un message sans objet n'arrive pas.",
          };
        }
      }
    }
    /*
      Le défaut de l'étape reste exigé dès qu'un message par défaut est écrit :
      c'est lui que reçoivent les groupes sans variante et les fiches jamais
      classées, et un `Subject:` vide ne se lit pas. Une campagne qui n'écrit que
      des variantes laisse ce corps vide, et la garde ne la gêne pas.
    */
    const plan = subjectForGroup(positions, index + 1, null);
    if (step.body.trim() !== "" && plan.template.trim() === "") {
      return {
        ok: false,
        message: `Étape ${index + 1} : aucun objet. L'objet du fil est celui de l'étape 1 — écrivez-le là. Un message sans objet n'arrive pas.`,
      };
    }
  }

  const data = { name: input.name, active: input.active, autoMode: input.autoMode };

  const saved = await prisma.$transaction(async (tx) => {
    const sequence =
      id === undefined
        ? await tx.emailSequence.create({ data })
        : await tx.emailSequence.update({ where: { id }, data });

    // Les étapes sont remplacées d'un bloc : l'écran manipule la liste entière,
    // et décrire des suppressions étape par étape n'apporterait rien.
    await tx.emailSequenceStep.deleteMany({ where: { sequenceId: sequence.id } });
    for (const [index, step] of input.steps.entries()) {
      const created = await tx.emailSequenceStep.create({
        data: {
          sequenceId: sequence.id,
          position: index + 1,
          delayDays: step.delayDays,
          brief: step.brief,
          mode: step.mode,
          subjectMode: step.subjectMode,
          subject: step.subject,
          body: step.body,
        },
      });

      // Une variante vide n'est pas enregistrée : « aucune variante » et « une
      // variante vide » doivent se comporter pareil, et le second état ferait
      // partir un message sans objet.
      const written = step.variants.filter(
        (variant) => variant.subject.trim() !== "" || variant.body.trim() !== "",
      );
      if (written.length > 0) {
        await tx.emailStepVariant.createMany({
          data: written.map((variant) => ({
            stepId: created.id,
            group: variant.group,
            subject: variant.subject,
            body: variant.body,
          })),
        });
      }
    }
    return sequence.id;
  });

  // Après l'écriture, et non dedans : la fermeture lit les inscriptions et les
  // départs, ce qui n'a rien à faire dans la transaction qui remplace trois
  // lignes d'étapes.
  await closeWithoutNextStep(saved, input.steps.length);

  /*
    **Et la file suit l'enregistrement, pour les étapes écrites à la main.**
    Le jalon 70 a débranché la composition d'ici, et sa raison tient : un
    enregistrement ne doit ni facturer ni écraser un brouillon qu'on relit. Elle
    ne vaut cependant que pour une étape rédigée par Alex, dont chaque brouillon
    est un appel au modèle. Réécrire une étape manuelle ne coûte rien, et laisser
    la file porter le texte d'avant n'est pas une précaution : c'est un écran qui
    montre autre chose que ce qui partira.
  */
  const resync = await resyncManualDepartures(saved);

  const all = await listSequences();
  const sequence = all.find((entry) => entry.id === saved);
  if (sequence === undefined) return { ok: false, message: "Séquence introuvable après écriture." };
  return { ok: true, sequence, resync };
}

export const enrollSchema = z.object({
  sequenceId: z.string().min(1),
  contactIds: z.array(z.string().min(1)).min(1, "Aucun contact sélectionné").max(200),
});

export interface EnrollOutcome {
  readonly enrolled: number;
  readonly already: number;
  readonly refused: ReadonlyArray<{ readonly contactId: string; readonly reason: string }>;
}

/**
 * Inscrit des contacts.
 *
 * **On n'écarte ici que ce qui n'a aucun sens à inscrire** — une fiche close,
 * une opposition, une adresse absente. Le reste est vérifié **à l'envoi**, et
 * c'est la règle centrale : entre l'inscription et le troisième message, il
 * peut se passer trois semaines pendant lesquelles la personne répond ou se
 * désabonne. Filtrer une bonne fois à l'inscription reviendrait à décider avec
 * l'information d'hier.
 */
export async function enroll(input: z.infer<typeof enrollSchema>): Promise<EnrollOutcome> {
  const contacts = await prisma.contact.findMany({
    where: { id: { in: input.contactIds } },
    select: { id: true, lifecycle: true, lostReason: true, email: true },
  });

  let enrolled = 0;
  let already = 0;
  const refused: Array<{ contactId: string; reason: string }> = [];

  /*
    **Un prospect, un outil** (jalon 111).

    Quelqu'un qu'une campagne lemlist travaille encore ne s'inscrit pas dans une
    campagne du CRM : il recevrait deux messages de deux outils qui ne se voient
    pas, et c'est la seule façon certaine de se faire marquer comme indésirable.
    Le refus **nomme la campagne**, parce qu'« inscription refusée » sans dire
    laquelle oblige à chercher dans lemlist.

    La question se répond sur le journal, sans appeler lemlist : une clé absente
    ou une API lente ne doit ni empêcher d'inscrire quelqu'un, ni le permettre
    par accident. Voir `activeLemlistCampaign`.
  */
  const lemlistTouches = await prisma.outreachEvent.findMany({
    where: { source: "lemlist", contactId: { in: input.contactIds } },
    orderBy: { occurredAt: "desc" },
    select: { contactId: true, type: true, occurredAt: true, extCampaignName: true },
  });
  const touchesByContact = new Map<string, LemlistTouch[]>();
  for (const touch of lemlistTouches) {
    // Une ligne sans fiche (jalon 112) ne concerne personne : elle ne peut
    // donc pas rendre quelqu'un « actif dans lemlist ». La requête les écarte
    // déjà par `contactId: { in: … }`, mais le type le dit et on le respecte.
    if (touch.contactId === null) continue;
    const list = touchesByContact.get(touch.contactId) ?? [];
    list.push({
      type: touch.type as LemlistTouch["type"],
      occurredAt: touch.occurredAt,
      campaignName: touch.extCampaignName,
    });
    touchesByContact.set(touch.contactId, list);
  }
  const now = new Date();
  /*
    **« lemlist n'est plus utilisé » lève ce refus, et lui seul.** Le refus du
    jalon 111 protégeait d'une double prospection par deux outils ; quand l'un
    des deux est résilié, il ne protège plus personne et bloquerait pour
    toujours quiconque était en cours de campagne au dernier relevé. Les autres
    refus (adresse absente, opposition, déjà inscrit) ne bougent pas.
  */
  const retired = await lemlistRetired();

  for (const contact of contacts) {
    if (contact.email.trim() === "") {
      refused.push({ contactId: contact.id, reason: "Aucune adresse électronique" });
      continue;
    }

    const lemlistCampaign = retired
      ? null
      : activeLemlistCampaign(touchesByContact.get(contact.id) ?? [], now);
    if (lemlistCampaign !== null) {
      refused.push({
        contactId: contact.id,
        reason: `Déjà travaillé par la campagne lemlist « ${lemlistCampaign} »`,
      });
      continue;
    }

    const existing = await prisma.sequenceEnrollment.findUnique({
      where: { sequenceId_contactId: { sequenceId: input.sequenceId, contactId: contact.id } },
    });

    if (existing !== null && existing.status !== REMOVED) {
      already += 1;
      continue;
    }

    /*
      **Réinscrire quelqu'un qu'on avait retiré réactive son inscription**, il
      n'en crée pas une seconde : la contrainte d'unicité `(séquence, contact)`
      l'interdirait de toute façon, et c'est elle qui garantit l'absence de
      doublon. Ce qui redémarre, c'est l'étape : `lastStep` est remis à zéro
      pour que la personne reparte du premier message. Ses envois passés ne
      bougent pas — ils sont dans /emails et sur sa fiche, et retirer quelqu'un
      d'une campagne ne réécrit pas le passé.

      **Les départs jamais partis sont effacés**, en revanche, et c'est ce qui
      rend la réinscription réelle. Le retrait avait écarté le départ en attente
      (`skipped`) plutôt que de le supprimer, pour que la file dise pourquoi il
      n'est pas parti ; mais la composition refuse d'écrire là où un départ
      existe déjà, quel qu'il soit. Le laisser ferait une personne réinscrite à
      qui plus rien ne peut être écrit — un retour sans retour. Les départs
      **envoyés** restent : ce sont des faits, et /emails les compte.
    */
    if (existing !== null) {
      await prisma.$transaction([
        prisma.sequenceEnrollment.update({
          where: { id: existing.id },
          data: { status: "active", stopReason: "", lastStep: 0, lastSentAt: null },
        }),
        prisma.sequenceDeparture.deleteMany({
          where: { enrollmentId: existing.id, status: { not: "sent" } },
        }),
      ]);
      enrolled += 1;
      continue;
    }

    await prisma.sequenceEnrollment.create({
      data: { sequenceId: input.sequenceId, contactId: contact.id },
    });
    enrolled += 1;
  }

  return { enrolled, already, refused };
}

/** Arrête une inscription en écrivant **pourquoi**. */
export async function stopEnrollment(id: string, reason: string): Promise<void> {
  await prisma.sequenceEnrollment.update({
    where: { id },
    data: { status: "stopped", stopReason: reason },
  });
}
