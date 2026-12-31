/**
 * Un entier lu dans l'environnement. Illisible ou sous `min`, il laisse la place
 * au défaut, et le journal le dit : `NaN` passait partout sans un mot
 * (`setInterval(…, NaN)` tourne sans pause, `slice(0, NaN)` vide une liste).
 */
export function envInt(
  name: string,
  fallback: number,
  { min = 0, max = Number.MAX_SAFE_INTEGER }: { min?: number; max?: number } = {},
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = parseInt(raw, 10);
  const used = Number.isNaN(n) || n < min ? fallback : Math.min(n, max);
  if (String(used) !== raw) console.warn(`[config] ${name}="${raw}" is not a valid value here: using ${used}`);
  return used;
}
