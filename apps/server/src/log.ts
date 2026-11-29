/** Writes one line to the server log. */
export type Log = (line: string) => void;

export const consoleLog: Log = (line) => console.log(line);
