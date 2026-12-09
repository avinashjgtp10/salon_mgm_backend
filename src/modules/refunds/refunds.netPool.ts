import pool from "../../config/database";

// "Bill amounts after refunds", defined once. A refund comes off the original
// bill, as if that part had never been billed. Queries sent through this pool
// read `sales`, `sale_items` and `payments` with refunds already taken off, so
// each report needs no refund logic of its own. Rows are never removed, only
// their amounts and quantities lowered, and nothing is written to the database.
//
// For screens that REPORT money only. Anything that bills, takes payment or
// prices a refund must keep using the plain pool, or it would see lowered
// amounts. Don't group by a bare table id and then select other columns from
// that table: Postgres only allows that on a real table.

let tableExists = false;

export async function hasRefundsTable(): Promise<boolean> {
    if (tableExists) return true;
    const { rows } = await pool.query(`SELECT to_regclass('public.refunds') IS NOT NULL AS present`);
    tableExists = !!rows[0]?.present;
    return tableExists;
}

type MoneyTable = "sales" | "sale_items" | "payments";
type Column = { name: string; type: string };
export type Columns = Record<MoneyTable, Column[]>;

const COUNTED = `('completed', 'partial')`;

/** SELECT list of every column of a table (alias t), with the netted ones replaced. */
const selectList = (columns: Column[], netted: Record<string, string>): string =>
    columns
        .map(({ name, type }) => (netted[name] ? `(${netted[name]})::${type} AS "${name}"` : `t."${name}"`))
        .join(", ");

/** `column` unchanged when `untouched`, otherwise `reduced`. */
const unless = (untouched: string, column: string, reduced: string) =>
    `CASE WHEN ${untouched} THEN t.${column} ELSE ${reduced} END`;

function salesSource(columns: Column[]): string {
    const lower = (column: string, by: string) =>
        unless("rf.amount IS NULL", column, `GREATEST(t.${column} - ${by}, 0)`);
    return `SELECT ${selectList(columns, {
        total_amount: lower("total_amount", "rf.amount"),
        tax_amount: lower("tax_amount", "rf.tax"),
        subtotal: lower("subtotal", "(rf.amount - rf.tax)"),
    })}
    FROM public.sales t
    LEFT JOIN LATERAL (
      SELECT SUM(x.amount) AS amount, SUM(x.tax_amount) AS tax FROM public.refunds x WHERE x.sale_id = t.id
    ) rf ON TRUE`;
}

// A line loses the share of its quantity that was refunded, so a fully refunded
// item drops to zero. Matching lines the way refunds.calc.ts lineKey() does.
// An unrefunded line gets no row from "part", so "keep" stays NULL. A NULL must
// never reach LEAST: it skips NULLs and would answer 1.
// No "--" comments inside these SQL strings: they are joined onto one line, so
// a comment would swallow the rest of the query.
function saleItemsSource(columns: Column[]): string {
    const share = (column: string) => unless("part.keep IS NULL", column, `t.${column} * part.keep`);
    const netted: Record<string, string> = {};
    for (const column of ["quantity", "total_price", "discount_amount", "tax_amount", "taxable_amount"]) {
        netted[column] = share(column);
    }
    return `SELECT ${selectList(columns, netted)}
    FROM public.sale_items t
    LEFT JOIN LATERAL (
      SELECT SUM(ri.quantity)::numeric AS quantity
        FROM public.refunds r
        JOIN public.refund_items ri ON ri.refund_id = r.id
       WHERE r.sale_id = t.sale_id
         AND ri.line_key = CONCAT(t.item_type, '|', t.item_id::text, '|', t.name, '|', t.unit_price::numeric(14,2)::text, '|',
               COALESCE(t.staff_id, (SELECT h.staff_id FROM public.sales h WHERE h.id = t.sale_id))::text,
               CASE WHEN jsonb_array_length(COALESCE(to_jsonb(t) -> 'co_staff_ids', '[]'::jsonb)) > 0 THEN '|' || (
                 SELECT string_agg(c.id, ',' ORDER BY c.n)
                   FROM jsonb_array_elements_text(to_jsonb(t) -> 'co_staff_ids') WITH ORDINALITY AS c(id, n)) END)
    ) done ON TRUE
    LEFT JOIN LATERAL (
      SELECT 1 - LEAST(1, done.quantity / (
        SELECT NULLIF(SUM(same.quantity), 0) FROM public.sale_items same
         WHERE same.sale_id = t.sale_id AND same.item_type = t.item_type
           AND same.item_id IS NOT DISTINCT FROM t.item_id AND same.name = t.name
           AND same.unit_price = t.unit_price AND same.staff_id IS NOT DISTINCT FROM t.staff_id
           AND (to_jsonb(same) -> 'co_staff_ids') IS NOT DISTINCT FROM (to_jsonb(t) -> 'co_staff_ids')
      )) AS keep
       WHERE done.quantity IS NOT NULL
    ) part ON TRUE`;
}

// A bill's refund comes off its payments newest first: out of the received money,
// and only what that can't cover out of the eWallet part. net_amount (the billed
// figure client totals add up) is lowered the same way across completed payments.
function paymentsSource(columns: Column[]): string {
    const untouched = `rf.amount IS NULL OR t.status NOT IN ${COUNTED}`;
    const newer = `(o.created_at, o.id) > (t.created_at, t.id)`;
    return `SELECT ${selectList(columns, {
        paid_amount: unless(untouched, "paid_amount",
            `GREATEST(t.paid_amount - GREATEST(rf.amount - bill.newer_paid, 0), 0)`),
        net_amount: unless("rf.amount IS NULL OR t.status <> 'completed'", "net_amount",
            `GREATEST(t.net_amount - GREATEST(rf.amount - bill.newer_net, 0), 0)`),
        ewallet_used: unless(untouched, "ewallet_used",
            `GREATEST(t.ewallet_used - GREATEST(GREATEST(rf.amount - bill.paid, 0) - bill.newer_ewallet, 0), 0)`),
    })}
    FROM public.payments t
    LEFT JOIN LATERAL (
      SELECT SUM(x.amount) AS amount FROM public.refunds x WHERE x.appointment_id = t.appointment_id
    ) rf ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(o.paid_amount), 0) AS paid,
             COALESCE(SUM(o.paid_amount) FILTER (WHERE ${newer}), 0) AS newer_paid,
             COALESCE(SUM(o.ewallet_used) FILTER (WHERE ${newer}), 0) AS newer_ewallet,
             COALESCE(SUM(o.net_amount) FILTER (WHERE ${newer} AND o.status = 'completed'), 0) AS newer_net
        FROM public.payments o
       WHERE rf.amount IS NOT NULL AND o.appointment_id = t.appointment_id AND o.status IN ${COUNTED}
    ) bill ON TRUE`;
}

// Words that can directly follow a table name and so are not its alias.
const NOT_AN_ALIAS = new Set([
    "WHERE", "ON", "JOIN", "LEFT", "RIGHT", "INNER", "FULL", "CROSS", "NATURAL", "GROUP", "ORDER",
    "LIMIT", "OFFSET", "UNION", "INTERSECT", "EXCEPT", "HAVING", "WINDOW", "USING", "LATERAL",
]);

/** Swaps every `FROM`/`JOIN` of a money table for its after-refunds version, keeping the alias. */
export function rewriteMoneyTables(sql: string, columns: Columns): string {
    // Each replacement stays on one line, so one landing inside a "--" comment stays commented out.
    const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
    const sources: Record<MoneyTable, string> = {
        sales: oneLine(salesSource(columns.sales)),
        sale_items: oneLine(saleItemsSource(columns.sale_items)),
        payments: oneLine(paymentsSource(columns.payments)),
    };
    return sql.replace(
        /(?<!DELETE\s+)\b(FROM|JOIN)(\s+)(sales|sale_items|payments)\b(?!\.)(?:(\s+)(AS\s+)?([A-Za-z_]\w*))?/g,
        (_match, keyword: string, gap: string, table: MoneyTable, space = "", as = "", word = "") => {
            const hasAlias = !!word && !NOT_AN_ALIAS.has(word.toUpperCase());
            const rest = hasAlias ? `${space}${as}${word}` : ` AS ${table}${space}${as}${word}`;
            return `${keyword}${gap}(${sources[table]})${rest}`;
        },
    );
}

let columnsPromise: Promise<Columns> | null = null;

async function readColumns(): Promise<Columns> {
    const read = async (table: MoneyTable): Promise<Column[]> => {
        const { rows } = await pool.query(
            `SELECT attname AS name, format_type(atttypid, atttypmod) AS type
               FROM pg_attribute
              WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped
              ORDER BY attnum`,
            [`public.${table}`],
        );
        return rows;
    };
    const [sales, sale_items, payments] = await Promise.all([read("sales"), read("sale_items"), read("payments")]);
    return { sales, sale_items, payments };
}

const netPool = {
    // Typed like pool.query for the calls reports make: (sql, values).
    async query<T extends Record<string, any> = any>(sql: string, values?: any[]) {
        // No refunds table yet (migration not run): send the query as written.
        if (!(await hasRefundsTable())) return pool.query<T>(sql, values);
        columnsPromise ??= readColumns().catch((err) => {
            columnsPromise = null;
            throw err;
        });
        return pool.query<T>(rewriteMoneyTables(sql, await columnsPromise), values);
    },
};

export default netPool;
