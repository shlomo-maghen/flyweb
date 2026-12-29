/** Receives one line per event. createApp and makeChat default to noLog, so tests stay quiet. */
export type Log = (line: string) => void;

export const noLog: Log = () => {};
export const consoleLog: Log = (line) => console.log(new Date().toLocaleTimeString('en-GB') + ' ' + line);

/** Starts a stopwatch; call the result for the elapsed time, e.g. "12.3s". */
export function timer(): () => string {
  const start = performance.now();
  return () => {
    const ms = performance.now() - start;
    return ms < 1000 ? Math.round(ms) + 'ms' : (ms / 1000).toFixed(1) + 's';
  };
}
