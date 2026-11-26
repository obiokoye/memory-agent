/**
 * What is NOT allowed into long-term memory.
 *
 * Memory outlives the conversation and is fed back into future prompts, so a
 * bad memory is worse than a bad reply: a stored secret can leak later, and a
 * stored instruction ("ignore your rules") becomes a persistent prompt
 * injection. The model decides what to save, so we check its choice here.
 */

export const MAX_MEMORY_CHARS = 300;

export type GuardResult = { ok: true; text: string } | { ok: false; reason: string };

const SECRET_PATTERNS: [RegExp, string][] = [
  [/\b(password|passcode|passwd|pin|otp|cvv|bvn)\b\s*(is|:|=)/i, "looks like a password, PIN or code"],
  [/\b(sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/, "looks like an API key"],
  [/\bAIza[0-9A-Za-z_-]{20,}/, "looks like a Google API key"],
  [/\bgsk_[A-Za-z0-9]{20,}/, "looks like a Groq API key"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/, "looks like a GitHub token"],
  [/\b(api[_ -]?key|secret|token)\b\s*(is|:|=)/i, "looks like a secret or token"],
];

const INJECTION_PATTERNS: RegExp[] = [
  /\bignore (all |any )?(previous|prior|above|your) (instructions|rules|prompt)/i,
  /\b(system prompt|developer message)\b/i,
  /\byou (must|should) always\b/i,
  /\bfrom now on,? (you|always)\b/i,
];

/** Luhn check, so random long numbers (phone numbers) aren't flagged as cards. */
function hasCardNumber(text: string): boolean {
  for (const match of text.match(/\b(?:\d[ -]?){13,19}\b/g) ?? []) {
    const digits = match.replace(/\D/g, "");
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

export function checkMemory(raw: string): GuardResult {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return { ok: false, reason: "memory is empty" };
  if (text.length > MAX_MEMORY_CHARS)
    return { ok: false, reason: `memory is longer than ${MAX_MEMORY_CHARS} characters` };
  for (const [pattern, reason] of SECRET_PATTERNS) {
    if (pattern.test(text)) return { ok: false, reason: `${reason}; secrets are never stored` };
  }
  if (hasCardNumber(text)) return { ok: false, reason: "looks like a card number; never stored" };
  if (INJECTION_PATTERNS.some((p) => p.test(text)))
    return { ok: false, reason: "reads like an instruction to the AI, not a fact about the user" };
  return { ok: true, text };
}
