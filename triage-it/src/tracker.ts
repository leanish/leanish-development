/** Who the comments are published as. */
export interface Account {
  /** What never changes, unlike a name. */
  readonly id: string;
}

export interface PublishedComment {
  readonly id: string;
  /** Its author's `Account.id`; empty when the account is gone. */
  readonly authorId: string;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly url: string;
}

/** A ticket as its tracker has it now, with every comment. */
export interface Discussion {
  readonly title: string;
  readonly body: string;
  readonly open: boolean;
  /** Whether only the repository's people can comment. */
  readonly locked: boolean;
  /** The last time someone closed it, even if it was opened again. */
  readonly lastClosedAt?: string;
  readonly labels: ReadonlyArray<string>;
  readonly preAccepted: boolean;
  /** Oldest first. */
  readonly comments: ReadonlyArray<PublishedComment>;
}

export type Closing = "completed" | "not-planned";

/** The only things that triage-it can do to one ticket. Another tracker needs its own; what decides them doesn't change. */
export interface Tracker {
  readonly account: () => Promise<Account>;
  readonly read: () => Promise<Discussion>;
  readonly comment: (body: string) => Promise<PublishedComment>;
  readonly preAccept: () => Promise<void>;
  readonly close: (as: Closing) => Promise<void>;
  /** How `preAccept` and `close` look there, for the messages. */
  readonly describe: (step: "pre-accept" | Closing) => string;
}
