"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { StageLike } from "@/lib/domain/types";
import { DEAL_LOST_REASONS } from "@/lib/domain/deal-loss";

/**
 * Le menu d'une carte du kanban.
 *
 * ## Pourquoi il existe
 *
 * Le tableau ne se pilotait qu'au glisser-déposer, qui **n'existe pas au
 * doigt** : sur un téléphone, faire avancer une affaire demandait d'ouvrir la
 * fiche, de trouver « Faire avancer », de viser une étape. « Déplacer vers »
 * met les mêmes étapes à un tap, et c'est ce qui rend le pipeline utilisable en
 * mobilité — le reste du menu suit la même règle : agir sans ouvrir le tiroir.
 *
 * ## « Supprimer… » ouvre la fiche, il ne supprime pas
 *
 * Jusqu'au jalon 117, le menu ne proposait **pas** la suppression : effacer
 * devait demander d'avoir ouvert la fiche, et un geste destructeur à deux taps
 * depuis une liste est un geste qu'on finit par faire par erreur. La règle
 * tient toujours — mais son effet était qu'on **ne trouvait pas** comment
 * supprimer, le lien vivant tout en bas d'un tiroir. L'entrée existe donc, et
 * elle fait la seule chose compatible avec la règle : elle ouvre la fiche
 * **sur sa confirmation**, qui nomme l'affaire, dit ce qui part, et demande le
 * nom dès qu'il y a une histoire (voir `deal-close-actions`).
 *
 * ## Le menu flotte au-dessus du tableau, il n'y est plus enfermé
 *
 * Il était posé en `absolute` sous son bouton, **à l'intérieur de la colonne**,
 * qui défile (`overflow-y-auto`). Pour une carte du bas, les dernières entrées
 * tombaient donc sous le bord de l'écran : mesuré au jalon 117, « Supprimer… »
 * se trouvait à 916 px dans une fenêtre de 900 — `reachable()` l'a refusé, et
 * « Marquer perdue… » était déjà à moitié coupée avant lui. Une entrée qu'il
 * faut aller chercher en faisant défiler une colonne est une entrée qu'on ne
 * trouve pas.
 *
 * Le menu est maintenant rendu dans `document.body` et positionné en `fixed`
 * d'après le rectangle du bouton : il s'ouvre **vers le haut** quand la place
 * manque en dessous, et aucun conteneur ne peut plus le rogner. Un portail, et
 * non un simple `fixed` : la carte se translate au survol, et un ancêtre
 * transformé redevient le repère d'un descendant `fixed`.
 *
 * Le motif de perte se choisit **dans le menu lui-même** plutôt que dans une
 * boîte de dialogue : deux taps au total, et la perte reste aussi rapide que
 * le geste qu'elle remplace.
 */
export function CardMenu({
  dealName,
  stages,
  currentStageId,
  onMove,
  onOpen,
  onLost,
  onDelete,
}: {
  readonly dealName: string;
  readonly stages: readonly StageLike[];
  readonly currentStageId: string;
  readonly onMove: (stageId: string) => void;
  readonly onOpen: () => void;
  readonly onLost: (reason: string) => void;
  /** Ouvre la fiche sur la confirmation de suppression — n'efface rien ici. */
  readonly onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [place, setPlace] = useState<{ readonly top: number; readonly left: number } | null>(null);
  const node = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // Fermer au clic extérieur et à Échap — mêmes règles que le tiroir et le
  // menu de la file d'accueil : deux surfaces flottantes qui se refermeraient
  // différemment se remarquent tout de suite.
  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setAsking(false);
    };
    // « Dehors » se juge sur la cible, pas sur la propagation : le menu vit
    // dans un portail, hors de la carte, et un clic dedans ne doit pas le
    // refermer avant que l'entrée ait agi.
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Node) {
        if (panel.current?.contains(target) === true) return;
        if (node.current?.contains(target) === true) return;
      }
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("click", onClick);
    window.addEventListener("keydown", onKey);
    // Un menu `fixed` ne suit pas son bouton : dès que quelque chose défile ou
    // que la fenêtre change, il se referme plutôt que de flotter au mauvais
    // endroit. `capture` attrape le défilement des colonnes, qui ne remonte pas.
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("click", onClick);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  /*
    La place se décide **après** le rendu, sur la hauteur réelle du menu — elle
    change entre « Déplacer vers » et « Motif de la perte ». En dessous du
    bouton s'il y a la place, au-dessus sinon, et jamais hors de l'écran.
  */
  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    const button = node.current?.getBoundingClientRect();
    const menu = panel.current?.getBoundingClientRect();
    if (button === undefined || menu === undefined) return;
    const margin = 8;
    const below = button.bottom + 4;
    const fits = below + menu.height <= window.innerHeight - margin;
    const top = fits ? below : Math.max(margin, button.top - 4 - menu.height);
    const left = Math.min(
      Math.max(margin, button.right - menu.width),
      window.innerWidth - menu.width - margin,
    );
    setPlace({ top, left });
  }, [open, asking]);

  return (
    <div ref={node} className="relative shrink-0" onClick={(event) => event.stopPropagation()}>
      <button
        type="button"
        aria-label={`Actions pour ${dealName}`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={(event) => {
          event.stopPropagation();
          setOpen((current) => !current);
          setAsking(false);
        }}
        className="flex items-center justify-center rounded-control text-muted transition-colors hover:bg-paper hover:text-ink max-lg:size-11 max-lg:text-[17px] lg:size-7 lg:text-[13px]"
      >
        ⋯
      </button>

      {open &&
        createPortal(
        <div
          ref={panel}
          role="menu"
          // Invisible le temps d'être mesuré : sans cela il clignoterait en
          // haut à gauche avant de sauter à sa place.
          style={{
            top: place?.top ?? 0,
            left: place?.left ?? 0,
            visibility: place === null ? "hidden" : "visible",
          }}
          // Un clic dans le menu reste dans le menu : les événements d'un
          // portail remontent l'arbre React, donc jusqu'à la carte, qui
          // s'ouvrirait.
          onClick={(event) => event.stopPropagation()}
          className="fixed z-50 max-h-[calc(100vh-16px)] w-56 overflow-y-auto rounded-card border border-line bg-surface py-1 shadow-float"
        >
          {asking ? (
            <>
              <p className="px-3 py-1.5 font-mono text-[9.5px] tracking-[0.12em] text-muted uppercase">
                Motif de la perte
              </p>
              {DEAL_LOST_REASONS.map((reason) => (
                <Item
                  key={reason}
                  onClick={() => {
                    setOpen(false);
                    setAsking(false);
                    onLost(reason);
                  }}
                >
                  {reason}
                </Item>
              ))}
              {/* Un motif à soi demande de la place : c'est le tiroir qui
                  l'offre, et le menu le dit plutôt que de le taire. */}
              <Item
                onClick={() => {
                  setOpen(false);
                  setAsking(false);
                  onOpen();
                }}
              >
                <span className="text-muted">Autre motif — ouvrir la fiche…</span>
              </Item>
            </>
          ) : (
            <>
              <p className="px-3 py-1.5 font-mono text-[9.5px] tracking-[0.12em] text-muted uppercase">
                Déplacer vers
              </p>
              {stages
                .filter((stage) => stage.id !== currentStageId)
                .map((stage) => (
                  <Item
                    key={stage.id}
                    onClick={() => {
                      setOpen(false);
                      onMove(stage.id);
                    }}
                  >
                    <span
                      aria-hidden
                      className="mr-2 inline-block size-2 rounded-full align-middle"
                      style={{ backgroundColor: stage.color }}
                    />
                    {stage.name}
                  </Item>
                ))}

              <div className="my-1 border-t border-line-2" />
              <Item
                onClick={() => {
                  setOpen(false);
                  onOpen();
                }}
              >
                Ouvrir la fiche
              </Item>
              <Item
                tone="danger"
                onClick={(event) => {
                  // Le menu reste ouvert : la perte demande un motif, et le
                  // demander ici évite d'ouvrir le tiroir pour un seul choix.
                  event.stopPropagation();
                  setAsking(true);
                }}
              >
                Marquer perdue…
              </Item>
              <Item
                tone="danger"
                onClick={() => {
                  setOpen(false);
                  onDelete();
                }}
              >
                Supprimer…
              </Item>
            </>
          )}
        </div>,
          document.body,
        )}
    </div>
  );
}

function Item({
  children,
  onClick,
  tone,
}: {
  readonly children: React.ReactNode;
  readonly onClick: (event: React.MouseEvent) => void;
  readonly tone?: "danger";
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`block w-full px-3 py-1.5 text-left text-[12.5px] transition-colors hover:bg-surface-2 max-lg:min-h-11 max-lg:py-3 max-lg:text-[13.5px] ${
        tone === "danger" ? "text-[#B2311F]" : ""
      }`}
    >
      {children}
    </button>
  );
}
