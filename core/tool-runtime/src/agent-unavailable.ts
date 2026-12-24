/** The agent wasn't started: its CLI already failed in this command, so nothing ran and nothing was used up. */
export class AgentUnavailableError extends Error {
  constructor(reason: string) {
    super(`the coding agent wasn't started again: it already failed in this run (${reason})`);
    this.name = "AgentUnavailableError";
  }
}
