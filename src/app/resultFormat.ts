/** Stance damage is small, so it keeps one decimal place */
export function formatStance(value: number) {
  return (Math.round(value * 10) / 10).toFixed(1);
}

/** Damage per point of stamina keeps one decimal place */
export function formatDamagePerStamina(value: number) {
  return (Math.round(value * 10) / 10).toFixed(1);
}

/** Stance damage per point of stamina is mostly below a few points, so it keeps two */
export function formatStancePerStamina(value: number) {
  return (Math.round(value * 100) / 100).toFixed(2);
}

/** Blank if unknown, "–" if the attack never breaks it */
export function formatAttacksToBreak(attacks: number | undefined) {
  return attacks == null ? "" : Number.isFinite(attacks) ? String(attacks) : "–";
}

/** A fraction as a whole percentage */
export function formatPercent(fraction: number) {
  return `${Math.round(fraction * 100)}%`;
}

/** A value per point of stamina, blank if the attack's stamina cost isn't known */
export function perStaminaCell(value: number | undefined, format: (value: number) => string) {
  return value != null ? format(value) : "";
}

/** Stamina costs are mostly whole numbers, but a chain's weighted average keeps one decimal place */
export function formatStamina(value: number) {
  return (Math.round(value * 10) / 10).toString();
}
