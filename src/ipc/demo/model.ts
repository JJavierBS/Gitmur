import type { FileChange, FileDiff, Oid } from "../types";

export interface Person {
  name: string;
  email: string;
}

export interface DCommit {
  oid: Oid;
  parents: Oid[];
  author: Person;
  time: number;
  summary: string;
  body: string;
  /** Branch the commit was made on; drives its lane color. */
  branch: string;
  seq: number;
  /** Real diffs for commits made during the session; synthesized lazily otherwise. */
  diffs?: FileDiff[];
  files?: FileChange[];
}

export const ME: Person = { name: "Alex Moreno", email: "alex@gitmur.dev" };
export const TEAM: Person[] = [
  ME,
  { name: "Ana Ruiz", email: "ana@gitmur.dev" },
  { name: "Marc Vidal", email: "marc@gitmur.dev" },
  { name: "Lucía Gómez", email: "lucia@gitmur.dev" },
  { name: "Jordi Puig", email: "jordi@gitmur.dev" },
];
