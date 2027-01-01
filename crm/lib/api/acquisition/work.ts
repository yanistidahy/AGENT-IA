import type { RunOutcome } from "../../domain/acquisition";

/** Ce qu'un agent rend au moteur : le journal l'écrit tel quel. */
export interface AgentWork {
  readonly outcome: Exclude<RunOutcome, "running">;
  readonly produced: number;
  readonly detail: string;
}
