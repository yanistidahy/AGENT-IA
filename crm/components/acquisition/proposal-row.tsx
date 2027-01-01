"use client";

import { useState } from "react";
import Link from "next/link";
import { AGENT_INFO } from "@/lib/domain/acquisition";
import { REPLY_CATEGORIES, REPLY_CATEGORY_LABELS, isReplyCategory } from "@/lib/domain/outreach";
import { BUTTON, FIELD, PRIMARY, QUIET, type ItemRecord } from "./shared";

interface ProposalRowProps {
  readonly item: ItemRecord;
  readonly disabled: boolean;
  readonly onDecide: (item: ItemRecord, action: "accept" | "dismiss", category?: string) => void;
}

const ACCEPT_LABELS: Record<ItemRecord["agentSlug"], string> = {
  enroll: "Inscrire",
  replies: "Classer",
  calls: "Ajouter aux appels",
  report: "Valider",
};

/**
 * Une proposition. Pour le tri des réponses, la catégorie proposée est
 * **pré-choisie et modifiable** avant de valider, et l'extrait montré est une
 * phrase de la réponse, vérifiée mot pour mot par le serveur — jamais une
 * paraphrase du modèle.
 */
export function ProposalRow({ item, disabled, onDecide }: ProposalRowProps) {
  const replies = item.agentSlug === "replies";
  const [category, setCategory] = useState(isReplyCategory(item.reason) ? item.reason : "interested");

  return (
    <li data-proposal={item.agentSlug} className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-surface p-3">
      <div className="min-w-0 flex-1">
        <Link href={`/contacts/${item.contactId}`} className="text-[14px] font-semibold hover:underline">
          {item.contactName}
        </Link>
        {item.companyName !== "" && <span className="text-[13px] text-muted"> · {item.companyName}</span>}
        <p className="text-[12px] text-muted">
          {AGENT_INFO[item.agentSlug].title} —{" "}
          {replies && isReplyCategory(item.reason) ? `proposé : ${REPLY_CATEGORY_LABELS[item.reason]}` : item.reason}
        </p>
        {replies && item.detail !== "" && (
          <blockquote data-proposal-quote className="mt-1 border-l-2 border-line pl-2 text-[13px] italic">
            « {item.detail} »
          </blockquote>
        )}
        {item.agentSlug === "calls" && item.phone !== "" && (
          <a href={`tel:${item.phone}`} className="text-[13px] font-medium text-brand-d underline">
            {item.phone}
          </a>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {replies && (
          <select
            data-proposal-category
            aria-label={`Catégorie de la réponse de ${item.contactName}`}
            value={category}
            onChange={(event) => setCategory(isReplyCategory(event.target.value) ? event.target.value : category)}
            className={`${FIELD.replace("w-full ", "")} min-h-11`}
          >
            {REPLY_CATEGORIES.map((code) => (
              <option key={code} value={code}>
                {REPLY_CATEGORY_LABELS[code]}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          data-proposal-accept
          disabled={disabled}
          onClick={() => onDecide(item, "accept", replies ? category : undefined)}
          className={`${BUTTON} ${PRIMARY}`}
        >
          {ACCEPT_LABELS[item.agentSlug]}
        </button>
        <button
          type="button"
          data-proposal-dismiss
          disabled={disabled}
          onClick={() => onDecide(item, "dismiss")}
          className={`${BUTTON} ${QUIET}`}
        >
          Écarter
        </button>
      </div>
    </li>
  );
}
