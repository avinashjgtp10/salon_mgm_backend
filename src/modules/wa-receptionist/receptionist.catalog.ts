// Finding services in a catalogue of any size. A salon can have thousands, so code narrows them down: the client is
// shown a short list of matches, and the model is only ever given the services that matter to the message.

export type CatalogService = { name: string; category_name?: string | null; booking_count?: number | null };

// Chat words that say nothing about which service is meant.
const FILLER = new Set(
    ("a an the i you u we do does did have has had offer provide want wanted need like would book booking appointment please pls for me my of and or " +
        "with is are it its any some get can could your price prices cost charge charges rate how much what which long take takes hi hey hello yes " +
        "service services today tomorrow on at in to also there this that one").split(" ")
);

const words = (s: string): string[] =>
    s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean)
        .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
const squash = (s: string) => words(s).join("");

/** One letter wrong, missing, extra, or two neighbours swapped. */
function oneSlip(a: string, b: string): boolean {
    if (a === b || Math.abs(a.length - b.length) > 1) return a === b;
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return (
        a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1) ||
        (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
    );
}

function wordScore(token: string, name: string[], joined: string): number {
    if (name.includes(token)) return 4;
    if (token.length >= 3 && name.some((w) => w.startsWith(token))) return 3;
    if (token.length >= 5 && joined.includes(token)) return 3; // "haircut" in "Hair Cut"
    if (token.length >= 5 && name.some((w) => oneSlip(token, w))) return 2;
    return 0;
}

/** `full`: every word of the request matched. `partial`: only some did. Best first, then most booked. */
export function searchServices<T extends CatalogService>(services: T[], request: string): { full: T[]; partial: T[] } {
    const asked = words(request).filter((w) => !FILLER.has(w));
    if (!asked.length) return { full: [], partial: [] };
    const phrase = asked.join("");
    const scored = services.map((service) => {
        const name = words(service.name);
        const joined = name.join("");
        const category = words(service.category_name ?? "");
        const together = phrase.length >= 5 && joined.includes(phrase); // "hair cut" in "Haircut"
        let hits = 0;
        let score = together ? 4 : 0;
        // Two words the salon writes as one: "hair cut" is also "Haircut" inside "Haircut Women".
        const isHalf = (a?: string, b?: string) => !!a && !!b && (a + b).length >= 5 && name.some((w) => w === a + b);
        for (const [i, token] of asked.entries()) {
            const inName = wordScore(token, name, joined) || (isHalf(token, asked[i + 1]) || isHalf(asked[i - 1], token) ? 3 : 0);
            // A category match counts for less than the name itself.
            const best = inName || (wordScore(token, category, category.join("")) ? 1 : 0);
            if (best || together) hits++;
            score += best;
        }
        return { service, hits, score };
    }).filter((x) => x.hits > 0);

    scored.sort((a, b) => b.hits - a.hits || b.score - a.score ||
        Number(b.service.booking_count ?? 0) - Number(a.service.booking_count ?? 0) || a.service.name.localeCompare(b.service.name));
    return {
        full: scored.filter((x) => x.hits === asked.length).map((x) => x.service),
        partial: scored.filter((x) => x.hits < asked.length).map((x) => x.service),
    };
}

export type Found<T> = { kind: "one"; service: T } | { kind: "many"; services: T[] } | { kind: "none" };

/** Which service the client means. One is picked only when nothing else fits every word they used. */
export function findService<T extends CatalogService>(services: T[], request: string): Found<T> {
    const wanted = squash(request);
    const exact = wanted ? services.filter((s) => squash(s.name) === wanted) : [];
    if (exact.length === 1) return { kind: "one", service: exact[0] };
    if (exact.length > 1) return { kind: "many", services: exact };
    const { full, partial } = searchServices(services, request);
    if (full.length === 1) return { kind: "one", service: full[0] };
    const matches = full.length ? full : partial;
    return matches.length ? { kind: "many", services: matches } : { kind: "none" };
}

/** The categories clients book most, as examples to open with. */
export function topCategories(services: CatalogService[], count: number): string[] {
    const totals = new Map<string, { bookings: number; services: number }>();
    for (const s of services) {
        const name = (s.category_name ?? "").trim();
        if (!name || name.toLowerCase() === "other") continue;
        const total = totals.get(name) ?? { bookings: 0, services: 0 };
        totals.set(name, { bookings: total.bookings + Number(s.booking_count ?? 0), services: total.services + 1 });
    }
    return [...totals.entries()]
        .sort((a, b) => b[1].bookings - a[1].bookings || b[1].services - a[1].services || a[0].localeCompare(b[0]))
        .slice(0, count)
        .map(([name]) => name);
}

/**
 * The services to give the model for a question: all of them when they fit, otherwise the ones matching what the client
 * has been saying (newest message first), then others up to the limit.
 */
export function servicesForQuestion<T extends CatalogService>(services: T[], clientMessages: string[], limit: number): T[] {
    if (services.length <= limit) return services;
    const picked = new Set<T>();
    for (const message of [...clientMessages].reverse()) {
        const { full, partial } = searchServices(services, message);
        for (const s of [...full, ...partial]) {
            if (picked.size >= limit) return [...picked];
            picked.add(s);
        }
    }
    for (const s of services) {
        if (picked.size >= limit) break;
        picked.add(s);
    }
    return [...picked];
}
