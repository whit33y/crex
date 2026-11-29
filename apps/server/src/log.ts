/** Writes one line to the server log. */
export type Log = (line: string) => void;

export const consoleLog: Log = (line) => console.log(line);

/** The message of anything thrown, for a log line or a stored error. */
export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
