import "server-only";
import { listCampaignChoices, readAgents } from "./agents";
import { listItems } from "./items";
import { listReports } from "./report";
import { listRuns } from "./runner";

/** Ce que l'écran affiche, lu d'un seul endroit : la page et sa route de relecture. */
export async function readAcquisitionState() {
  const [agents, campaigns, items, runs, reports] = await Promise.all([
    readAgents(),
    listCampaignChoices(),
    listItems(),
    listRuns(),
    listReports(),
  ]);
  return { agents, campaigns, items, runs, reports };
}
