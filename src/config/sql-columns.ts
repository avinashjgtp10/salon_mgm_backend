// Update queries build `SET <key> = $n` from the keys of a request body. Values are
// parameterised but a key cannot be, so every such patch must pass through here first:
// only plain column names survive. `allow` limits the patch to known columns; `block`
// removes columns a request must never change.
const COLUMN_NAME = /^[a-z_][a-z0-9_]*$/;

export function safeColumns<T extends object>(
    patch: T,
    opts: { allow?: readonly string[]; block?: readonly string[] } = {},
): T {
    return Object.fromEntries(
        Object.entries(patch ?? {}).filter(([key]) =>
            COLUMN_NAME.test(key)
            && (!opts.allow || opts.allow.includes(key))
            && !opts.block?.includes(key)),
    ) as T;
}
