/**
 * Converte uma expressão de páginas ("1-3, 5, 8-", "fim", "par", "impar")
 * em grupos de índices (base 0). Cada item separado por vírgula vira um grupo.
 */
export function parseRanges(expr: string, total: number): number[][] {
  const groups: number[][] = [];
  const clean = (expr || '').toLowerCase().replace(/\s+/g, '');
  if (!clean) return groups;
  for (const part of clean.split(/[,;]+/)) {
    if (!part) continue;
    if (part === 'par' || part === 'pares') {
      groups.push(range(2, total, 2));
      continue;
    }
    if (part === 'impar' || part === 'ímpar' || part === 'impares' || part === 'ímpares') {
      groups.push(range(1, total, 2));
      continue;
    }
    const m = part.match(/^(\d+|fim|ultima|última|z)?(?:(-)(\d+|fim|ultima|última|z)?)?$/);
    if (!m) throw new Error(`Intervalo inválido: "${part}"`);
    const toNum = (s: string | undefined, def: number) =>
      s === undefined ? def : /^\d+$/.test(s) ? parseInt(s, 10) : total;
    let a = toNum(m[1], 1);
    let b = m[2] ? toNum(m[3], total) : a;
    if (a > b) [a, b] = [b, a];
    a = Math.max(1, a);
    b = Math.min(total, b);
    if (a > total) continue;
    groups.push(range(a, b, 1));
  }
  return groups.map((g) => g.map((p) => p - 1)).filter((g) => g.length);
}

function range(a: number, b: number, step: number) {
  const out: number[] = [];
  for (let i = a; i <= b; i += step) out.push(i);
  return out;
}
