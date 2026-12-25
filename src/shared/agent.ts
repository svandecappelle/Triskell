/** Première ligne de l'agent ; ce qui précède vient des fichiers de démarrage du shell. */
export const AGENT_READY = '@@triskell-agent@@';
export interface AgentRequest {
  id: number;
  method: string;
  args: unknown[];
}
