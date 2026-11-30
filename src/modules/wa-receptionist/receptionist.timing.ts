// One log line per client message showing where the time went, or why the assistant stayed silent. It holds step names
// and durations only — never message text or phone numbers.
export type StepTimer = ReturnType<typeof stepTimer>;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export function stepTimer(startedAt: number, clock: () => number = Date.now) {
    let last = startedAt;
    const steps: string[] = [];
    let silentBecause: string | null = null;
    return {
        /** Only salons with the assistant switched on are logged. */
        watching: false,
        /** Records the time since the previous mark under `step`. */
        mark(step: string) {
            const now = clock();
            steps.push(`${step} ${seconds(now - last)}`);
            last = now;
        },
        /** Notes why nothing is being sent. */
        silent(reason: string) {
            silentBecause = reason;
        },
        summary(): string {
            const result = silentBecause ? `no reply (${silentBecause})` : "done";
            return `[receptionist] ${result}, ${seconds(clock() - startedAt)} total${steps.length ? ` | ${steps.join(", ")}` : ""}`;
        },
    };
}
