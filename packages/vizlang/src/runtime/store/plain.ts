/** what `plain` says of a line that it has escaped */
const NOTE = ` (written as in a JSON string: \\u and four hexadecimal digits are one character, \\\\ is a backslash, and \\" a double quote)`;
/**
 * A line the runtime itself writes to standard error, whatever its texts come from. A client chooses the name of an instance, a
 * message's id and more of what they hold, and a control character of it, written as it is, would act on the operator's terminal, or
 * begin a line that looks like another report. So where a line has one (an invisible one that orders the text, or half of a
 * surrogate pair, included), the line is written as the text between the quotes of a JSON string, and says so: what is between
 * them, a double quote included, can be given to a command as such a string. A hook is given its texts as they are. The text of an error that
 * names an instance, a message or a key is made so too, since a host prints it; what an error holds beside its text is the name as it is: the `values` of one with a code, the
 * `entity` of a StoreBreach. The others (what `settleUnit` throws, Quarantined, an EngineError) have their text alone: their caller gave the name, or reads it back from the text.
 */
export const plain = (line: string): string => {
  const odd = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}\p{Cs}]/u;
  if (!odd.test(line)) return line;
  const code = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
  return `${line.replace(/[\\"]/g, "\\$&").replace(new RegExp(odd, "gu"), code)}${NOTE}`;
};
/** The line that `plain` made `text` of, if it did; else `text` itself. An error of the runtime has its text escaped, and a report with it is escaped as a whole: so it is written there by this, and escaped once. What another wrote in just that form is
 *  read as it says of itself; and in each case `plain(bare(text))` is `plain(text)` */
export const bare = (text: string): string => {
  if (!text.endsWith(NOTE)) return text;
  const line = text.slice(0, -NOTE.length).replace(/\\(?:u([0-9a-f]{4})|(["\\]))/g, (_, code: string | undefined, c: string) => (code === undefined ? c : String.fromCharCode(parseInt(code, 16))));
  return plain(line) === text ? line : text;
};
