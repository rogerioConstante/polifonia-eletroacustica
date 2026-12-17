// ============================================================
// harmonia.js — Relação harmônica entre duas camadas do tipo Nota
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================
//
// A referência fica fixa; só a dependente é ajustada.
//
// Segmento vertical: cada par (nota da dependente, nota da referência)
// que soa junto. Tipo do segmento, pelo início:
//   'S' — ataques simultâneos (|Δt| ≤ toleranciaAtaqueMs)  → tempo forte
//   'D' — a dependente ataca sobre nota sustentada da ref.  → tempo fraco
//   'R' — a referência ataca sobre nota sustentada da dep.  → ligadura
//
// Intervalo: semitons a partir da nota mais grave, arredondados se o
// desvio for ≤ toleranciaCents (senão "indefinido" = não desejável),
// reduzidos à classe (0–11).
//
// Modos:
//   'simultaneos' — segmentos 'S' devem ser desejáveis
//   'tratadas'    — todo segmento não desejável deve ter tratamento
//   'consonantes' — todo segmento deve ser desejável
//
// Restrições extras (qualquer modo): 5ªs/8ªs paralelas, ocultas e
// cruzamento de vozes — proibições rígidas, evitadas sempre que possível.
//
// As alturas não são corrigidas aqui: modeloHarmonico() expõe as regras
// para a otimização conjunta das alturas (melodia.js), que escolhe a linha
// inteira da dependente com as metas de Direção, Int. melódico e
// Int. Harmônico (rigor = fração das sonoridades que cumprem o modo).
//
// Regras de grau, terça, salto e dos tratamentos seguem o programa
// "Tratamentos de Dissonância" (isStep, isThird, isLeapPermitido,
// hasParalelas, hasOcultas, analisar*).
// ============================================================

import { hzParaMidi } from './audio.js';
import { TRATAMENTOS_HARMONICOS } from './model.js';

const EPS = 1e-4;
const CLASSES_CONJUNTO_PADRAO = [0, 2, 4, 5, 7, 9, 11];

// ------------------------------------------------------------
// Utilidades melódicas (alturas em MIDI fracionário)
// ------------------------------------------------------------
function classesDe(quant) {
  if (quant && quant.modo === 'conjunto') {
    return (quant.classes && quant.classes.length) ? quant.classes : CLASSES_CONJUNTO_PADRAO;
  }
  return null;
}
const pc = (m) => ((Math.round(m) % 12) + 12) % 12;
const mesmaAltura = (a, b) => Math.abs(a - b) < 0.5;
function sentido(a, b) {
  if (mesmaAltura(a, b)) return 0;
  return b > a ? 1 : -1;
}
/** Grau conjunto: 1–2 st; com quantização 'conjunto', grau vizinho do conjunto (≤ 4 st). */
function grau(a, b, classes) {
  const d = Math.round(Math.abs(b - a));
  if (d === 0) return false;
  if (!classes) return d === 1 || d === 2;
  if (d > 4) return false;
  const lo = Math.round(Math.min(a, b)), hi = Math.round(Math.max(a, b));
  for (let k = lo + 1; k < hi; k++) if (classes.includes(((k % 12) + 12) % 12)) return false;
  return true;
}
function terca(a, b) {
  const d = Math.round(Math.abs(b - a));
  return d === 3 || d === 4;
}
/** isLeapPermitido: ≤ 5ªJ sempre; 6ªm, 6ªM ou 8ª só com compensação contrária ≤ 5ªJ. */
function saltoPermitido(a, b, prox) {
  const semi = Math.round(Math.abs(b - a));
  if (semi <= 7) return true;
  if (semi === 8 || semi === 9 || semi === 12) {
    if (prox == null) return false;
    const comp = prox - b;
    return Math.sign(comp) === -Math.sign(b - a) && Math.round(Math.abs(comp)) <= 7;
  }
  return false;
}

// ------------------------------------------------------------
// Linhas melódicas (dependente ou referência) vistas pelos padrões
// ------------------------------------------------------------
// L = { n, m(i), cons(i), classes }

function existe(L, ...idx) { return idx.every(i => i >= 0 && i < L.n); }

const PADROES_D = {
  passagem(L, i) {
    const P = i - 1, N = i + 1;
    if (!existe(L, P, N)) return false;
    const mp = L.m(P), mx = L.m(i), mn = L.m(N);
    return grau(mp, mx, L.classes) && grau(mx, mn, L.classes)
      && sentido(mp, mx) === sentido(mx, mn)
      && L.cons(P) && L.cons(N);
  },
  bordadura(L, i) {
    const P = i - 1, N = i + 1;
    if (!existe(L, P, N)) return false;
    const mp = L.m(P), mx = L.m(i), mn = L.m(N);
    return grau(mp, mx, L.classes) && grau(mx, mn, L.classes)
      && sentido(mp, mx) === -sentido(mx, mn)
      && mesmaAltura(mp, mn)
      && L.cons(P) && L.cons(N);
  },
  grupoPassagem(L, i) {
    for (const a of [i - 1, i - 2]) {
      const b = a + 1, c = a + 2, d = a + 3;
      if (!existe(L, a, b, c, d)) continue;
      const [ma, mb, mc, md] = [L.m(a), L.m(b), L.m(c), L.m(d)];
      if (!grau(ma, mb, L.classes) || !grau(mb, mc, L.classes) || !grau(mc, md, L.classes)) continue;
      const s = sentido(ma, mb);
      if (s === 0 || sentido(mb, mc) !== s || sentido(mc, md) !== s) continue;
      if (!L.cons(a) || !L.cons(d)) continue;
      return true;
    }
    return false;
  },
  bordaduraDupla(L, i) {
    for (const a of [i - 1, i - 2]) {
      const b = a + 1, c = a + 2, d = a + 3;
      if (!existe(L, a, b, c, d)) continue;
      const [ma, mb, mc, md] = [L.m(a), L.m(b), L.m(c), L.m(d)];
      if (!L.cons(a) || !L.cons(d) || !mesmaAltura(ma, md)) continue;
      if (!grau(ma, mb, L.classes) || !grau(ma, mc, L.classes)) continue;
      const d1 = sentido(ma, mb), d2 = sentido(ma, mc);
      if (d1 === 0 || d1 !== -d2) continue;
      return true;
    }
    return false;
  },
  cambiata(L, i) {
    for (const a of [i - 1, i - 2, i - 3]) {
      const idx = [a, a + 1, a + 2, a + 3, a + 4];
      if (!existe(L, ...idx)) continue;
      const [m1, m2, m3, m4, m5] = idx.map(k => L.m(k));
      const dir = sentido(m1, m2);
      if (dir === 0 || !grau(m1, m2, L.classes)) continue;
      if (!terca(m2, m3) || sentido(m2, m3) !== dir) continue;
      if (!grau(m3, m4, L.classes) || sentido(m3, m4) !== -dir) continue;
      if (!grau(m4, m5, L.classes) || sentido(m4, m5) !== sentido(m3, m4)) continue;
      if (!L.cons(a) || !L.cons(a + 4)) continue;
      const nDiss = [a + 1, a + 2, a + 3].filter(k => !L.cons(k)).length;
      if (nDiss > 2) continue;
      return true;
    }
    return false;
  },
  escapada(L, i) {
    const P = i - 1, N = i + 1;
    if (!existe(L, P, N)) return false;
    const mp = L.m(P), mx = L.m(i), mn = L.m(N);
    if (!grau(mp, mx, L.classes)) return false;
    if (grau(mx, mn, L.classes) || mesmaAltura(mx, mn)) return false;   // sai por salto
    if (sentido(mx, mn) !== -sentido(mp, mx)) return false;            // direção oposta
    if (!saltoPermitido(mx, mn, null)) return false;                    // ≤ 5ª
    return L.cons(P) && L.cons(N);
  },
  antecipacao(L, i) {
    const P = i - 1, N = i + 1;
    if (!existe(L, P, N)) return false;
    return L.cons(P) && mesmaAltura(L.m(i), L.m(N)) && L.cons(N);
  },
};

const PADROES_S = {
  passagemAcentuada: PADROES_D.passagem,
  bordaduraAcentuada: PADROES_D.bordadura,
  apojatura(L, i) {
    const P = i - 1, N = i + 1;
    if (!existe(L, P, N)) return false;
    const mp = L.m(P), mx = L.m(i), mn = L.m(N);
    if (grau(mp, mx, L.classes) || mesmaAltura(mp, mx)) return false;   // alcançada por salto
    if (!saltoPermitido(mp, mx, mn)) return false;
    return grau(mx, mn, L.classes) && L.cons(P) && L.cons(N);
  },
};

// ------------------------------------------------------------
// Contexto
// ------------------------------------------------------------
function criarContexto(dep, ref, cfg, camDep, camRef) {
  const ctx = {
    dep, ref, cfg,
    des: new Set(cfg.desejaveis || []),
    tolC: cfg.toleranciaCents ?? 20,
    tolA: (cfg.toleranciaAtaqueMs ?? 5) / 1000,
    classesDep: classesDe(camDep.quantizacaoAltura),
    classesRef: classesDe(camRef && camRef.quantizacaoAltura),
    camDep,
    ov: dep.map(() => []),       // por nota da dep: segmentos
    ovRef: ref.map(() => []),    // por nota da ref: segmentos
    sons: [],                    // todos os segmentos, em ordem de início
    lado: 1,                     // +1: dependente acima da referência
  };
  // Segmentos (o tempo não muda durante a correção harmônica).
  for (let di = 0; di < dep.length; di++) {
    const d = dep[di];
    const dFim = d.t + d.dur;
    for (let ri = 0; ri < ref.length; ri++) {
      const r = ref[ri];
      if (r.t >= dFim - EPS) break;
      if (r.t + r.dur <= d.t + EPS) continue;
      const dt = d.t - r.t;
      const tipo = Math.abs(dt) <= ctx.tolA ? 'S' : (dt > 0 ? 'D' : 'R');
      const s = { di, ri, tipo, inicio: Math.max(d.t, r.t), k: -1 };
      ctx.ov[di].push(s);
      ctx.ovRef[ri].push(s);
      ctx.sons.push(s);
    }
  }
  ctx.sons.sort((a, b) => a.inicio - b.inicio || a.di - b.di || a.ri - b.ri);
  ctx.sons.forEach((s, k) => { s.k = k; });
  // Sonoridade anterior: o último segmento que começa antes.
  ctx.ant = new Array(ctx.sons.length).fill(-1);
  let ult = -1;
  for (let k = 0; k < ctx.sons.length; k++) {
    while (ult + 1 < k && ctx.sons[ult + 1].inicio < ctx.sons[k].inicio - EPS) ult++;
    ctx.ant[k] = ult;
  }
  // Lado da dependente (antes das correções), para o cruzamento de vozes.
  let soma = 0;
  for (const s of ctx.sons) soma += Math.sign(mDep(ctx, s.di) - mRef(ctx, s.ri));
  ctx.lado = soma >= 0 ? 1 : -1;
  ctx.alt = null;   // alturas em teste (MIDI); null = as dos eventos
  ctx.linhaDep = {
    n: dep.length, classes: ctx.classesDep,
    m: (i) => mDep(ctx, i), cons: (i) => consDep(ctx, i),
  };
  ctx.linhaRef = {
    n: ref.length, classes: ctx.classesRef,
    m: (i) => mRef(ctx, i), cons: (i) => consRef(ctx, i),
  };
  return ctx;
}

const mDep = (ctx, i) => ctx.alt ? ctx.alt[i] : hzParaMidi(ctx.dep[i].f);
const mRef = (ctx, i) => hzParaMidi(ctx.ref[i].f);

/** Intervalo do segmento em semitons (0..), ou null se indefinido (microtom). */
function intervalo(ctx, s) {
  const diff = Math.abs(mDep(ctx, s.di) - mRef(ctx, s.ri));
  const r = Math.round(diff);
  if (Math.abs(diff - r) * 100 > ctx.tolC + 1e-9) return null;
  return r;
}
function desejavel(ctx, s) {
  const iv = intervalo(ctx, s);
  return iv !== null && ctx.des.has(iv % 12);
}
/** Nota "consonante com o CF": todos os seus segmentos são desejáveis. */
function consDep(ctx, di) { return ctx.ov[di].every(s => desejavel(ctx, s)); }
function consRef(ctx, ri) { return ctx.ovRef[ri].every(s => desejavel(ctx, s)); }

// ------------------------------------------------------------
// Tratamentos
// ------------------------------------------------------------
function habilitado(ctx, id) { return !!(ctx.cfg.tratamentos && ctx.cfg.tratamentos[id]); }

/** Ligadura: X consonante antes do ataque da referência, resolve por grau em `dir`. */
function ligadura(ctx, s, dir, interrompida) {
  const di = s.di;
  const L = ctx.linhaDep;
  // Preparação: segmentos de X que começam antes deste, todos consonantes.
  const prep = ctx.ov[di].filter(o => o.inicio < s.inicio - EPS);
  if (!prep.length || !prep.every(o => desejavel(ctx, o))) return false;
  const mx = L.m(di);
  if (!interrompida) {
    const N = di + 1;
    if (!existe(L, N)) return false;
    const mn = L.m(N);
    return grau(mx, mn, L.classes) && sentido(mx, mn) === dir && L.cons(N);
  }
  const I = di + 1, N = di + 2;
  if (!existe(L, I, N)) return false;
  const mi = L.m(I), mn = L.m(N);
  return L.cons(I) && Math.round(Math.abs(mi - mx)) <= 7 && !mesmaAltura(mi, mn)
    && grau(mx, mn, L.classes) && sentido(mx, mn) === dir && L.cons(N);
}

/**
 * Tratamento que justifica o segmento dissonante `s`, ou null.
 * Retorna { id, voz: 'dep' | 'ref' }.
 */
function tratamentoDe(ctx, s) {
  if (s.tipo === 'D') {
    for (const id of Object.keys(PADROES_D)) {
      if (habilitado(ctx, id) && PADROES_D[id](ctx.linhaDep, s.di)) return { id, voz: 'dep' };
    }
    return null;
  }
  if (s.tipo === 'S') {
    for (const id of Object.keys(PADROES_S)) {
      if (habilitado(ctx, id) && PADROES_S[id](ctx.linhaDep, s.di)) return { id, voz: 'dep' };
    }
    return null;
  }
  // 'R': a referência atacou sobre a nota sustentada da dependente.
  if (habilitado(ctx, 'suspensao') && ligadura(ctx, s, -1, false)) return { id: 'suspensao', voz: 'dep' };
  if (habilitado(ctx, 'retardo') && ligadura(ctx, s, 1, false)) return { id: 'retardo', voz: 'dep' };
  if (habilitado(ctx, 'suspensaoInterrompida') && ligadura(ctx, s, -1, true)) return { id: 'suspensaoInterrompida', voz: 'dep' };
  if (habilitado(ctx, 'retardoInterrompido') && ligadura(ctx, s, 1, true)) return { id: 'retardoInterrompido', voz: 'dep' };
  // Voz causadora: a própria referência trata a dissonância (tempo fraco dela).
  for (const id of Object.keys(PADROES_D)) {
    if (habilitado(ctx, id) && PADROES_D[id](ctx.linhaRef, s.ri)) return { id, voz: 'ref' };
  }
  return null;
}

/** O segmento viola o modo? */
function violaModo(ctx, s) {
  const modo = ctx.cfg.modo;
  if (desejavel(ctx, s)) return false;
  if (modo === 'simultaneos') return s.tipo === 'S';
  if (modo === 'consonantes') return true;
  if (modo === 'tratadas') return !tratamentoDe(ctx, s);
  return false;
}

// ------------------------------------------------------------
// Restrições extras
// ------------------------------------------------------------
/** hasParalelas: as duas vozes se movem e chegam à mesma classe 0 ou 7. */
function paralela(ctx, a, b) {
  if (a.di === b.di || a.ri === b.ri) return false;
  if (mesmaAltura(mDep(ctx, a.di), mDep(ctx, b.di))) return false;
  if (mesmaAltura(mRef(ctx, a.ri), mRef(ctx, b.ri))) return false;
  const ia = intervalo(ctx, a), ib = intervalo(ctx, b);
  if (ia === null || ib === null) return false;
  return ia % 12 === ib % 12 && (ia % 12 === 0 || ia % 12 === 7);
}
/** hasOcultas: chegada a 5ª/8ª por movimento direto com a voz superior saltando. */
function oculta(ctx, a, b) {
  if (a.di === b.di || a.ri === b.ri) return false;
  const ib = intervalo(ctx, b), ia = intervalo(ctx, a);
  if (ib === null || (ib % 12 !== 0 && ib % 12 !== 7)) return false;
  if (ia === ib) return false;
  if (ia !== null && ia % 12 === ib % 12) return false;   // já é paralela
  const d0 = mDep(ctx, a.di), d1 = mDep(ctx, b.di);
  const r0 = mRef(ctx, a.ri), r1 = mRef(ctx, b.ri);
  const sd = sentido(d0, d1), sr = sentido(r0, r1);
  if (sd === 0 || sr === 0 || sd !== sr) return false;
  const depSup = d1 >= r1;
  return depSup ? !grau(d0, d1, ctx.classesDep) : !grau(r0, r1, ctx.classesRef);
}
function cruzado(ctx, s) {
  const d = mDep(ctx, s.di) - mRef(ctx, s.ri);
  return Math.abs(d) >= 0.5 && Math.sign(d) === -ctx.lado;
}

/**
 * Pares de sonoridades consecutivas em que a nota `di` é a de chegada.
 * (Quando `di` é a de partida, o problema é contado na nota seguinte,
 * que entra na verificação de vizinhas durante a correção.)
 */
function paresDaNota(ctx, di) {
  const pares = [];
  for (const s of ctx.ov[di]) {
    const a = ctx.ant[s.k];
    if (a >= 0) pares.push([ctx.sons[a], s]);
  }
  return pares;
}
function nIndesejaveis(ctx, di) {
  return ctx.ov[di].filter(s => !desejavel(ctx, s)).length;
}

/** Número de problemas da nota `di` (modo + restrições extras). */
function problemas(ctx, di) {
  const cfg = ctx.cfg;
  let n = 0;
  for (const s of ctx.ov[di]) {
    if (violaModo(ctx, s)) n++;
    if (cfg.cruzamento && cruzado(ctx, s)) n++;
  }
  if (cfg.paralelas || cfg.ocultas) {
    for (const [a, b] of paresDaNota(ctx, di)) {
      if (cfg.paralelas && paralela(ctx, a, b)) n++;
      if (cfg.ocultas && oculta(ctx, a, b)) n++;
    }
  }
  return n;
}

// ------------------------------------------------------------
// Modelo para a otimização das alturas (melodia.js)
// ------------------------------------------------------------
/**
 * As regras vistas nota a nota, para alturas em teste. A referência é
 * fixa: as violações de uma nota dependem da altura dela e das vizinhas
 * (tratamentos e restrições). O otimizador fixa uma linha de base
 * (definirBase) e testa alturas em volta de cada nota (testar).
 */
export function modeloHarmonico(depEvs, refEvs, cfg, camDep, camRef) {
  if (!cfg || !depEvs.length || !refEvs.length) return null;
  const ref = refEvs.filter(e => e._ativo !== false).slice().sort((a, b) => a.t - b.t);
  const ctx = criarContexto(depEvs, ref, cfg, camDep, camRef);
  const n = depEvs.length;
  const base = Float64Array.from(depEvs, e => hzParaMidi(e.f));
  ctx.alt = Float64Array.from(base);
  // Pares de sonoridades consecutivas (para paralelas/ocultas), pela nota de chegada.
  const pares = Array.from({ length: n }, () => []);
  if (cfg.paralelas || cfg.ocultas) {
    for (let k = 0; k < ctx.sons.length; k++) {
      const a = ctx.ant[k];
      if (a < 0) continue;
      const sa = ctx.sons[a], sb = ctx.sons[k];
      if (sa.di !== sb.di) pares[sb.di].push([sa, sb]);
    }
  }
  // Pares entre notas não vizinhas (uma nota sem sonoridade no meio):
  // a nota de partida é vista pela linha de base.
  const paresDistantes = pares.some((ps, j) => ps.some(([sa]) => sa.di < j - 1));
  const restaurar = (...idx) => { for (const i of idx) if (i >= 0 && i < n) ctx.alt[i] = base[i]; };
  return {
    n,
    temSons: (j) => ctx.ov[j].length > 0,
    /** As sonoridades desta nota dependem das vizinhas? (só no modo 3) */
    dependeDeVizinhas: cfg.modo === 'tratadas',
    /** Alguma regra olha além da nota vizinha (precisa de nova passada)? */
    olhaLonge: cfg.modo === 'tratadas' || paresDistantes,
    /** Alturas de referência que soam com a nota j (para candidatas). */
    alturasRef: (j) => ctx.ov[j].map(s => mRef(ctx, s.ri)),
    definirBase(linha) { base.set(linha); ctx.alt.set(linha); },
    /** Testa a nota j na altura m, com j−1 = a e j+1 = c (undefined = base). */
    testar(j, m, a, c) {
      if (a !== undefined && j > 0) ctx.alt[j - 1] = a;
      if (c !== undefined && j + 1 < n) ctx.alt[j + 1] = c;
      ctx.alt[j] = m;
      let modo = 0, rigidas = 0;
      for (const s of ctx.ov[j]) {
        if (violaModo(ctx, s)) modo++;
        if (cfg.cruzamento && cruzado(ctx, s)) rigidas++;
      }
      restaurar(j - 1, j, j + 1);
      return { modo, rigidas };
    },
    /** Paralelas/ocultas chegando à nota j, com j−1 = a. */
    rigidasPar(j, m, a) {
      if (!pares[j].length) return 0;
      if (a !== undefined && j > 0) ctx.alt[j - 1] = a;
      ctx.alt[j] = m;
      let r = 0;
      for (const [sa, sb] of pares[j]) {
        if (cfg.paralelas && paralela(ctx, sa, sb)) r++;
        if (cfg.ocultas && oculta(ctx, sa, sb)) r++;
      }
      restaurar(j - 1, j);
      return r;
    },
    /** Estatísticas exatas de uma linha (todas as regras). */
    medir(linha) {
      ctx.alt.set(linha);
      const est = estatisticas(ctx);
      ctx.alt.set(base);
      return est;
    },
  };
}

function estatisticas(ctx) {
  const cfg = ctx.cfg;
  const tratadas = {};
  let total = 0, ok = 0, indefinidos = 0, tratadasRef = 0, cruzamentos = 0;
  for (const s of ctx.sons) {
    const iv = intervalo(ctx, s);
    if (iv === null) indefinidos++;
    const des = iv !== null && ctx.des.has(iv % 12);
    if (cfg.cruzamento && cruzado(ctx, s)) cruzamentos++;
    if (cfg.modo === 'simultaneos' && s.tipo !== 'S') continue;
    total++;
    if (des) { ok++; continue; }
    if (cfg.modo === 'tratadas') {
      const t = tratamentoDe(ctx, s);
      if (t) {
        ok++;
        tratadas[t.id] = (tratadas[t.id] || 0) + 1;
        if (t.voz === 'ref') tratadasRef++;
      }
    }
  }
  let paralelas = 0, ocultas = 0;
  if (cfg.paralelas || cfg.ocultas) {
    for (let k = 0; k < ctx.sons.length; k++) {
      const a = ctx.ant[k];
      if (a < 0) continue;
      if (cfg.paralelas && paralela(ctx, ctx.sons[a], ctx.sons[k])) paralelas++;
      if (cfg.ocultas && oculta(ctx, ctx.sons[a], ctx.sons[k])) ocultas++;
    }
  }
  return {
    modo: cfg.modo,
    total, ok,
    pct: total ? Math.round((ok / total) * 100) : 100,
    naoResolvidas: total - ok,
    tratadas, tratadasRef,
    indefinidos, paralelas, ocultas, cruzamentos,
  };
}

/** Texto curto para o relatório "atingido". */
export function resumoHarmonico(h) {
  if (!h) return '';
  const partes = [];
  const rotulo = { simultaneos: 'simult. desejáveis',
                   tratadas: 'ok', consonantes: 'consonantes' }[h.modo] || 'ok';
  partes.push(`int. harmônico ${h.pct}% ${rotulo} (${h.ok} de ${h.total})`);
  const siglas = Object.fromEntries(TRATAMENTOS_HARMONICOS.map(t => [t.id, t.sigla]));
  const tr = Object.entries(h.tratadas || {}).map(([id, n]) => `${n} ${siglas[id] || id}`);
  if (tr.length) partes.push('tratadas: ' + tr.join(', ') + (h.tratadasRef ? ` (${h.tratadasRef} pela ref.)` : ''));
  if (h.paralelas) partes.push(`${h.paralelas} paralela(s)`);
  if (h.ocultas) partes.push(`${h.ocultas} oculta(s)`);
  if (h.cruzamentos) partes.push(`${h.cruzamentos} cruzamento(s)`);
  if (h.indefinidos) partes.push(`${h.indefinidos} indefinido(s) >±tol.`);
  return partes.join(' · ');
}
