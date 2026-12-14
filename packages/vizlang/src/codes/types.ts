// Item 10 (docs/design/item10-output.md): the registry of codes. Every error, runtime_error, limit, warning, stop and
// usage or file error that a command prints has a code from this registry: a stable dotted name, its area, the section
// of docs/spec.md whose rule it is about (`rule`, the heading's anchor) and the keys of its `values`. A code is never
// renamed or reused with another meaning (test/codes.ts compares the registry with docs/codes.json).

export type Area = "syntax" | "type" | "runtime" | "limit" | "warning" | "stop" | "trace" | "usage" | "file" | "gen";

export interface CodeInfo {
  /** the section of docs/spec.md, as `spec.md#anchor`, or `spec.md` for a rule of the whole grammar */
  rule: string;
  /** what the code means, in one sentence, for docs/codes.md */
  summary: string;
  /** the keys of `values`, when the message has values a consumer needs */
  values?: readonly string[];
}

/** The text and the exact edit that would satisfy the rule, when there is one (design 2.2). `edit` is given only
 *  where the fix is certain; lines and columns count from 1, `column` and `length` in UTF-16 code units. */
export interface Fix {
  text: string;
  edit?: { line: number; column: number; length: number; text: string };
}
