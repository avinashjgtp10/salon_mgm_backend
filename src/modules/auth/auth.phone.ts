const digitsOf = (value: unknown) => String(value ?? "").replace(/\D/g, "");

// Is `requested` (E.164, "+91...") the number saved on this user? users.phone holds either a full international number or
// a local one with the dialing code in users.country_code. When the dialing code can't be known, the answer is no:
// matching only the last digits would let the same local number in another country through.
export function isRegisteredPhone(user: { phone?: string | null; country_code?: string | null }, requested: string): boolean {
  const wanted = digitsOf(requested);
  const raw = String(user.phone ?? "").trim();
  const stored = digitsOf(raw);
  if (!wanted || !stored) return false;
  if (raw.startsWith("+")) return wanted === stored;

  const code = String(user.country_code ?? "").trim();
  const dial = /^\+?\d{1,4}$/.test(code) ? digitsOf(code) : "";
  // Saved with the dialing code but without the "+".
  if (stored.length > 10 && wanted === stored && (!dial || stored.startsWith(dial))) return true;
  return !!dial && (wanted === dial + stored || wanted === dial + stored.replace(/^0+/, ""));
}
