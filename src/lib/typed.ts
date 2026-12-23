/** Read a number typed beside a slider ("85", "85%", "1,5 s") and keep it in range. Null = not a number. */
export function typedValue(text: string, factor: number, min: number, max: number): number | null {
  const m = text.trim().replace(",", ".").match(/^[+-]?(\d+\.?\d*|\.\d+)/);
  if (!m) return null;
  return Math.min(max, Math.max(min, Number(m[0]) / factor));
}
