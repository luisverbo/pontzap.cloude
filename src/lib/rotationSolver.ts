/**
 * Gerador da escala rotativa (6x1 → 5x2).
 *
 * Cada guardião ganha UMA folga extra por semana, coberta por um folguista
 * "dinâmico" que vai ao condomínio dele naquele dia. Regras:
 *
 *  Duras (nunca quebradas):
 *   - a folga extra não cai no dia de folga fixa do guardião;
 *   - não cai num dia em que ele já tem outra folga registrada;
 *   - todo dia de folga extra tem um folguista cobrindo;
 *   - um folguista cobre no máximo um condomínio por dia;
 *   - um folguista não passa do número de dias por semana definido;
 *   - folguista não trabalha nos dias de folga fixa dele.
 *
 *  Do mês (o gerador tenta várias combinações e fica com a melhor):
 *   - o dia da folga extra muda de uma semana para a outra;
 *   - todo guardião folga pelo menos um sábado OU domingo no mês;
 *   - todo folguista folga pelo menos um sábado OU domingo no mês;
 *   - a carga fica proporcional aos dias de cada folguista.
 *
 * Semanas: segunda a domingo. O plano de um mês cobre as semanas que COMEÇAM
 * nele (a última pode terminar no mês seguinte); os dias antes da primeira
 * segunda pertencem à última semana do plano do mês anterior.
 *
 * Dias da semana no padrão JS: 0 = domingo, 1 = segunda … 6 = sábado.
 */

export interface GuardianInput {
  id: string;
  name: string;
  locationId: string | null;
  /** Folga fixa semanal (ex.: [1] = toda segunda). */
  offWeekdays: number[];
  /** Datas (YYYY-MM-DD) em que ele já tem folga registrada. */
  blockedDates?: string[];
}

export interface FloaterInput {
  id: string;
  name: string;
  /** Quantos dias por semana ele cobre, no máximo. */
  daysPerWeek: number;
  /** Folga fixa semanal (padrão: segunda). */
  offWeekdays: number[];
  /** Datas em que ele não pode cobrir (férias, folga já marcada…). */
  blockedDates?: string[];
  /**
   * Quantos condomínios ele cobre no mesmo dia (padrão 1). Empresa parceira
   * entra como um "folguista" só, com tantas coberturas por dia quantos
   * folguistas ela tiver.
   */
  perDay?: number;
  /**
   * Pessoa (não empresa) com perDay 2: só dobra quando as duas folgas são no
   * MESMO condomínio (turnos seguidos) — conta como 1 dia de trabalho dele.
   */
  /** Empresa parceira: não tem a regra de "1 sáb/dom livre por mês". */
  company?: boolean;
}

export interface Assignment {
  guardianId: string;
  floaterId: string;
  date: string; // YYYY-MM-DD
}

export interface PlanWeek {
  index: number;
  dates: string[]; // 7 datas, de segunda a domingo
}

export interface PlanResult {
  weeks: PlanWeek[];
  assignments: Assignment[];
  /** Problemas que a empresa precisa saber (em português, para a tela). */
  warnings: string[];
  /** Guardião sem folga extra em alguma semana (falta de cobertura). */
  uncovered: { guardianId: string; weekIndex: number }[];
}

export interface SolveOptions {
  /** Dia da semana da última folga extra de cada guardião no mês anterior. */
  previousWeekday?: Record<string, number>;
  /** Quantas combinações testar. Mais = melhor escala, mais lento. */
  attempts?: number;
  seed?: number;
}

export const WEEKDAY_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export const WEEKDAY_LONG = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

// ---------------------------------------------------------------------------
// Datas (sempre em UTC para não sofrer com fuso/horário de verão)
// ---------------------------------------------------------------------------

const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (d: Date) => d.toISOString().slice(0, 10);
export const weekdayOf = (iso: string) => toDate(iso).getUTCDay();
const isWeekend = (iso: string) => {
  const w = weekdayOf(iso);
  return w === 0 || w === 6;
};

/** Semanas (segunda a domingo) que começam no mês. `month` = "YYYY-MM". */
export function weeksOfMonth(month: string): PlanWeek[] {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const offset = (8 - first.getUTCDay()) % 7; // dias até a primeira segunda
  const weeks: PlanWeek[] = [];
  for (let d = new Date(first.getTime() + offset * 86400000); d.getUTCMonth() === m - 1; ) {
    const dates: string[] = [];
    for (let i = 0; i < 7; i++) dates.push(toIso(new Date(d.getTime() + i * 86400000)));
    weeks.push({ index: weeks.length, dates });
    d = new Date(d.getTime() + 7 * 86400000);
  }
  return weeks;
}

// ---------------------------------------------------------------------------
// Aleatório com semente (a mesma semente gera a mesma escala)
// ---------------------------------------------------------------------------

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Uma semana: busca em profundidade com candidatos ordenados por preferência
// ---------------------------------------------------------------------------

interface MonthState {
  lastWeekday: Map<string, number>;        // guardião → dia da última folga extra
  weekdayUse: Map<string, number[]>;       // guardião → dias já usados no mês
  hasWeekend: Set<string>;                 // guardiões que já folgaram sáb/dom
  floaterLoad: Map<string, number>;        // folguista → dias cobertos no mês
  floaterWeekendOff: Set<string>;          // folguistas que já tiveram sáb/dom livre
}

interface Candidate { date: string; floaterId: string; score: number }

function solveWeek(
  week: PlanWeek,
  guardians: GuardianInput[],
  floaters: FloaterInput[],
  state: MonthState,
  weeksLeft: number,
  rng: () => number,
  allowRepeat: boolean,
): Assignment[] | null {
  const blocked = new Map(guardians.map((g) => [g.id, new Set(g.blockedDates ?? [])]));
  const floaterBlocked = new Map(floaters.map((f) => [f.id, new Set(f.blockedDates ?? [])]));

  // Folguista que ainda não teve sáb/dom livre e o mês está acabando: nesta
  // semana ele fica sem cobrir um dos dois dias do fim de semana.
  const reservedWeekendDay = new Map<string, string>();
  for (const f of floaters) {
    if (f.company || state.floaterWeekendOff.has(f.id)) continue;
    if (weeksLeft <= Math.max(1, floaters.indexOf(f) + 1)) {
      reservedWeekendDay.set(f.id, rng() < 0.5 ? week.dates[5] : week.dates[6]); // sáb ou dom
    }
  }

  const available = (f: FloaterInput, date: string) =>
    !f.offWeekdays.includes(weekdayOf(date)) &&
    !floaterBlocked.get(f.id)!.has(date) &&
    reservedWeekendDay.get(f.id) !== date;

  const candidatesFor = (g: GuardianInput): Candidate[] => {
    const out: Candidate[] = [];
    const needsWeekend = !state.hasWeekend.has(g.id);
    const urgency = needsWeekend ? 6 / Math.max(1, weeksLeft) : 0;
    const used = state.weekdayUse.get(g.id) ?? [];
    for (const date of week.dates) {
      const wd = weekdayOf(date);
      if (g.offWeekdays.includes(wd)) continue;
      if (blocked.get(g.id)!.has(date)) continue;
      const repeat = state.lastWeekday.get(g.id) === wd;
      if (repeat && !allowRepeat) continue;
      for (const f of floaters) {
        if (!available(f, date)) continue;
        let score = rng() * 2;
        if (isWeekend(date)) score += needsWeekend ? 10 + urgency * 5 : -1.5;
        score -= used.filter((u) => u === wd).length * 3; // variedade no mês
        if (repeat) score -= 25;
        // Equilíbrio: prefere o folguista mais "folgado" proporcionalmente.
        score -= ((state.floaterLoad.get(f.id) ?? 0) / Math.max(1, f.daysPerWeek)) * 1.5;
        out.push({ date, floaterId: f.id, score });
      }
    }
    return out.sort((a, b) => b.score - a.score);
  };

  // Opções calculadas uma vez só por guardião; quem tem menos escolhe primeiro.
  const options = new Map(guardians.map((g) => [g.id, candidatesFor(g)]));
  const order = [...guardians].sort(
    (a, b) => options.get(a.id)!.length - options.get(b.id)!.length || rng() - 0.5,
  );

  const floaterWeekCount = new Map<string, number>();
  const busy = new Map<string, number>(); // `${floaterId}|${date}` → coberturas no dia
  const result: Assignment[] = [];
  const busyLoc = new Map<string, string | null>(); // condomínio da 1ª cobertura do dia
  let capacityLeft = floaters.reduce((sum, f) => sum + Math.max(0, f.daysPerWeek) * Math.max(1, f.perDay ?? 1), 0);
  let steps = 0;

  const dfs = (i: number): boolean => {
    if (i === order.length) return true;
    if (order.length - i > capacityLeft) return false; // não cabe mais ninguém
    if (++steps > 4000) return false;
    const g = order[i];
    for (const c of options.get(g.id)!) {
      const key = `${c.floaterId}|${c.date}`;
      const f = floaters.find((x) => x.id === c.floaterId)!;
      const dayCount = busy.get(key) ?? 0;
      if (dayCount >= Math.max(1, f.perDay ?? 1)) continue;
      // Pessoa só dobra no mesmo condomínio; empresa tem várias pessoas.
      if (dayCount > 0 && !f.company && (!g.locationId || busyLoc.get(key) !== g.locationId)) continue;
      const count = floaterWeekCount.get(f.id) ?? 0;
      // Empresa: o limite semanal é de coberturas; pessoa: de dias trabalhados.
      const addsDay = f.company || dayCount === 0;
      if (addsDay && count >= f.daysPerWeek * (f.company ? Math.max(1, f.perDay ?? 1) : 1)) continue;
      busy.set(key, dayCount + 1);
      if (dayCount === 0) busyLoc.set(key, g.locationId);
      floaterWeekCount.set(f.id, addsDay ? count + 1 : count);
      capacityLeft--;
      result.push({ guardianId: g.id, floaterId: f.id, date: c.date });
      if (dfs(i + 1)) return true;
      result.pop();
      capacityLeft++;
      floaterWeekCount.set(f.id, count);
      if (dayCount) busy.set(key, dayCount); else busy.delete(key);
    }
    return false;
  };

  return dfs(0) ? result : null;
}

// ---------------------------------------------------------------------------
// O mês
// ---------------------------------------------------------------------------

function solveOnce(
  weeks: PlanWeek[],
  guardians: GuardianInput[],
  floaters: FloaterInput[],
  rng: () => number,
  previousWeekday: Record<string, number>,
) {
  const state: MonthState = {
    lastWeekday: new Map(Object.entries(previousWeekday)),
    weekdayUse: new Map(),
    hasWeekend: new Set(),
    floaterLoad: new Map(),
    floaterWeekendOff: new Set(),
  };
  const assignments: Assignment[] = [];
  const uncovered: { guardianId: string; weekIndex: number }[] = [];
  let repeats = 0;

  for (const week of weeks) {
    const weeksLeft = weeks.length - week.index;
    let sol = solveWeek(week, guardians, floaters, state, weeksLeft, rng, false);
    if (!sol) {
      sol = solveWeek(week, guardians, floaters, state, weeksLeft, rng, true);
    }
    if (!sol) {
      // Não cabe todo mundo: cobre o máximo possível, um guardião a menos por vez.
      const weekCapacity = floaters.reduce((sum, f) => sum + Math.max(0, f.daysPerWeek), 0);
      const firstDrop = Math.max(1, guardians.length - weekCapacity);
      for (let drop = firstDrop; drop <= guardians.length && !sol; drop++) {
        const keep = [...guardians].sort(
          (a, b) => Number(state.hasWeekend.has(a.id)) - Number(state.hasWeekend.has(b.id)) || rng() - 0.5,
        ).slice(0, guardians.length - drop);
        sol = solveWeek(week, keep, floaters, state, weeksLeft, rng, true);
        if (sol) {
          const kept = new Set(keep.map((g) => g.id));
          guardians.filter((g) => !kept.has(g.id)).forEach((g) => uncovered.push({ guardianId: g.id, weekIndex: week.index }));
        }
      }
    }
    if (!sol) {
      guardians.forEach((g) => uncovered.push({ guardianId: g.id, weekIndex: week.index }));
      continue;
    }

    for (const a of sol) {
      const wd = weekdayOf(a.date);
      if (state.lastWeekday.get(a.guardianId) === wd) repeats++;
      state.lastWeekday.set(a.guardianId, wd);
      state.weekdayUse.set(a.guardianId, [...(state.weekdayUse.get(a.guardianId) ?? []), wd]);
      if (isWeekend(a.date)) state.hasWeekend.add(a.guardianId);
      state.floaterLoad.set(a.floaterId, (state.floaterLoad.get(a.floaterId) ?? 0) + 1);
    }
    // Folguista com sábado OU domingo livre nesta semana?
    for (const f of floaters) {
      const worked = new Set(sol.filter((a) => a.floaterId === f.id).map((a) => a.date));
      const sat = week.dates[5];
      const sun = week.dates[6];
      const satFree = !worked.has(sat);
      const sunFree = !worked.has(sun);
      if (satFree || sunFree) state.floaterWeekendOff.add(f.id);
    }
    assignments.push(...sol);
  }

  const missingWeekendGuardians = guardians.filter((g) => !state.hasWeekend.has(g.id));
  const missingWeekendFloaters = floaters.filter((f) => !f.company && !state.floaterWeekendOff.has(f.id));

  // Quanto MENOR, melhor.
  const loads = floaters.map((f) => (state.floaterLoad.get(f.id) ?? 0) / Math.max(1, f.daysPerWeek));
  const imbalance = loads.length ? Math.max(...loads) - Math.min(...loads) : 0;
  const cost =
    uncovered.length * 10000 +
    missingWeekendGuardians.length * 1000 +
    missingWeekendFloaters.length * 500 +
    repeats * 50 +
    imbalance * 5;

  return { assignments, uncovered, missingWeekendGuardians, missingWeekendFloaters, repeats, cost };
}

/** Gera a escala do mês ("YYYY-MM"). */
export function solveRotation(
  month: string,
  guardians: GuardianInput[],
  floaters: FloaterInput[],
  options: SolveOptions = {},
): PlanResult {
  const weeks = weeksOfMonth(month);
  const warnings: string[] = [];

  if (!guardians.length || !floaters.length) {
    return {
      weeks,
      assignments: [],
      uncovered: [],
      warnings: [!guardians.length ? 'Escolha os guardiões da escala.' : 'Escolha pelo menos um folguista.'],
    };
  }

  // Capacidade: dias de cobertura por semana x folgas extras necessárias.
  const capacity = floaters.reduce((s, f) => s + Math.max(0, f.daysPerWeek) * Math.max(1, f.perDay ?? 1), 0);
  if (capacity < guardians.length) {
    warnings.push(
      `Os folguistas cobrem ${capacity} dia(s) por semana, mas são ${guardians.length} guardiões. ` +
      `Faltam ${guardians.length - capacity} dia(s) de cobertura por semana — aumente os dias dos folguistas.`,
    );
  }

  const seed = options.seed ?? Date.now();
  const attempts = options.attempts ?? 60;
  let best: ReturnType<typeof solveOnce> | null = null;
  for (let i = 0; i < attempts; i++) {
    const rng = mulberry32(seed + i * 7919);
    const r = solveOnce(weeks, guardians, floaters, rng, options.previousWeekday ?? {});
    if (!best || r.cost < best.cost) best = r;
    if (best.cost < 10) break; // perfeita o suficiente
  }

  const nameOf = (id: string) =>
    guardians.find((g) => g.id === id)?.name ?? floaters.find((f) => f.id === id)?.name ?? 'Alguém';

  if (best!.uncovered.length) {
    const byGuardian = new Map<string, number>();
    best!.uncovered.forEach((u) => byGuardian.set(u.guardianId, (byGuardian.get(u.guardianId) ?? 0) + 1));
    for (const [id, n] of byGuardian) {
      warnings.push(`${nameOf(id)} ficou sem folga extra em ${n} semana(s): não sobrou folguista nos dias possíveis.`);
    }
  }
  for (const g of best!.missingWeekendGuardians) {
    warnings.push(`${g.name} não pegou nenhum sábado ou domingo de folga neste mês.`);
  }
  for (const f of best!.missingWeekendFloaters) {
    warnings.push(`O folguista ${f.name} trabalha todos os sábados e domingos do mês.`);
  }
  if (best!.repeats > 0) {
    warnings.push(`${best!.repeats} folga(s) caíram no mesmo dia da semana anterior (não havia outra combinação).`);
  }

  const assignments = [...best!.assignments].sort((a, b) => a.date.localeCompare(b.date));
  return { weeks, assignments, warnings, uncovered: best!.uncovered };
}

/**
 * Confere uma escala (inclusive depois de ajustes manuais) contra as regras
 * duras. Devolve os problemas em português; lista vazia = tudo certo.
 */
/** Prefixo dos avisos que não impedem salvar. */
export const SOFT = 'Atenção:';

export function validateRotation(
  weeks: PlanWeek[],
  assignments: Assignment[],
  guardians: GuardianInput[],
  floaters: FloaterInput[],
): string[] {
  const problems: string[] = [];
  const g = new Map(guardians.map((x) => [x.id, x]));
  const f = new Map(floaters.map((x) => [x.id, x]));
  const fmt = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)} (${WEEKDAY_SHORT[weekdayOf(iso)]})`;

  const busy = new Map<string, number>();
  const firstLoc = new Map<string, string | null>();
  for (const a of assignments) {
    const gu = g.get(a.guardianId);
    const fl = f.get(a.floaterId);
    if (!gu || !fl) continue;
    const wd = weekdayOf(a.date);
    if (gu.offWeekdays.includes(wd)) problems.push(`${gu.name}: ${fmt(a.date)} já é a folga fixa dele.`);
    if (gu.blockedDates?.includes(a.date)) problems.push(`${gu.name}: já tem outra folga em ${fmt(a.date)}.`);
    if (fl.offWeekdays.includes(wd)) problems.push(`${fl.name} folga em ${fmt(a.date)} e não pode cobrir.`);
    if (fl.blockedDates?.includes(a.date)) problems.push(`${fl.name} não está disponível em ${fmt(a.date)}.`);
    const key = `${a.floaterId}|${a.date}`;
    const n = (busy.get(key) ?? 0) + 1;
    const perDay = Math.max(1, fl.perDay ?? 1);
    // Avisos que começam com "Atenção:" NÃO travam o salvar — quem decide é a empresa.
    if (fl.company) {
      if (n > perDay) problems.push(`${SOFT} ${fl.name} tem ${n} coberturas em ${fmt(a.date)} (você configurou ${perDay} por dia).`);
    } else if (n > 2) {
      problems.push(`${fl.name} tem ${n} coberturas em ${fmt(a.date)} — o máximo é 2 no mesmo dia.`);
    } else if (n === 2) {
      const first = firstLoc.get(key);
      if (!gu.locationId || first !== gu.locationId) {
        problems.push(`${SOFT} ${fl.name} cobre 2 folgas em ${fmt(a.date)} em condomínios diferentes. Confira se é isso mesmo.`);
      }
    }
    if (n === 1) firstLoc.set(key, gu.locationId);
    busy.set(key, n);
  }

  for (const w of weeks) {
    const inWeek = assignments.filter((a) => w.dates.includes(a.date));
    for (const fl of floaters) {
      const mineW = inWeek.filter((a) => a.floaterId === fl.id);
      // Empresa conta coberturas; pessoa conta dias (dobra no mesmo dia = 1 dia).
      const n = fl.company ? Math.ceil(mineW.length / Math.max(1, fl.perDay ?? 1)) : new Set(mineW.map((a) => a.date)).size;
      if (n > fl.daysPerWeek) {
        problems.push(`${fl.company ? `${SOFT} ` : ''}${fl.name} passou de ${fl.daysPerWeek} dias na semana de ${fmt(w.dates[0])} (${n} dias).`);
      }
    }
    for (const gu of guardians) {
      const n = inWeek.filter((a) => a.guardianId === gu.id).length;
      if (n > 1) problems.push(`${gu.name} tem ${n} folgas extras na semana de ${fmt(w.dates[0])}.`);
    }
  }
  return [...new Set(problems)];
}
