import "server-only";

/**
 * **L'interrupteur du copilote LinkedIn**, lu à un seul endroit.
 *
 * Comparé à la chaîne `"true"` exactement, comme `AGENT_ETIENNE_ENABLED` depuis
 * le jalon 2 : absente, vide, `1` ou `TRUE`, la variable **ferme**. Coupé, il
 * n'existe ni écran, ni entrée de navigation, ni section de réglages, et les
 * routes répondent 404 : le produit est exactement celui d'avant.
 *
 * Le drapeau n'est jamais sondé depuis le navigateur. Un appel qui répondrait
 * 404 écrirait une erreur dans la console de chaque page ; les composants le
 * reçoivent donc du serveur, par leurs propriétés.
 */
export const LINKEDIN_FLAG = "LINKEDIN_COPILOT_ENABLED";

export function linkedinEnabled(): boolean {
  return process.env[LINKEDIN_FLAG] === "true";
}
