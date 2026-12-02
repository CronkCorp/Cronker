/**
 * The time `cronk-runner` leads each line it prints with: the Machine's local date and time to the second, such as
 * `2026-12-02 13:45:07`, so a service log spanning days reads unambiguously and sorts by time.
 */

/** A line printer that may be told when what the line says happened. */
export type Print = (line: string, at?: Date) => void;

const two = (n: number) => String(n).padStart(2, "0");

export function stamp(at: Date): string {
  return (
    `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ` +
    `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
  );
}

/** Wraps a writer so each line it is given, each line of a message spanning several, is led by `at` or the time now. */
export function stamped(write: (line: string) => void, now: () => Date = () => new Date()): Print {
  return (text, at) => {
    const time = stamp(at ?? now());
    for (const line of text.split("\n")) write(`${time} ${line}`);
  };
}
