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
//   'livre'       — só estatística
//   'simultaneos' — segmentos 'S' devem ser desejáveis
//   'tratadas'    — todo segmento não desejável deve ter tratamento
//   'consonantes' — todo segmento deve ser desejável
//
// Restrições extras (qualquer modo): 5ªs/8ªs paralelas, ocultas e
// cruzamento de vozes.
//
// Regras de grau, terça, salto e dos tratamentos seguem o programa
// "Tratamentos de Dissonância" (isStep, isThird, isLeapPermitido,
// hasParalelas, hasOcultas, analisar*).
// ============================================================

import { hzParaMidi, midiParaHz, intervalosVerticaisEm } from './audio.js';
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

const mDep = (ctx, i) => hzParaMidi(ctx.dep[i].f);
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
  if (modo === 'livre') return false;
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
// Correção
// ------------------------------------------------------------
/** Alturas candidatas (MIDI) dentro do polígono e da quantização, da mais próxima à mais distante. */
function candidatos(ctx, di) {
  const e = ctx.dep[di];
  const m0 = hzParaMidi(e.f);
  const faixas = intervalosVerticaisEm(ctx.camDep.vertices, e.t)
    .map(([a, b]) => [hzParaMidi(a) - 1e-6, hzParaMidi(b) + 1e-6]);
  if (!faixas.length) return [];
  const quant = ctx.camDep.quantizacaoAltura || { modo: 'livre' };
  const inteiro = quant.modo === 'semitons' || quant.modo === 'conjunto';
  const classes = classesDe(quant);
  const bases = [m0];
  for (const s of ctx.ov[di]) bases.push(mRef(ctx, s.ri));
  const vistos = new Set();
  const out = [];
  for (const b of bases) {
    for (let k = -24; k <= 24; k++) {
      let m = b + k;
      if (inteiro) m = Math.round(m);
      if (classes && !classes.includes(pc(m))) continue;
      if (!faixas.some(([lo, hi]) => m >= lo && m <= hi)) continue;
      if (Math.abs(m - m0) < 0.005) continue;
      const chave = Math.round(m * 100);
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      out.push(m);
    }
  }
  out.sort((a, b) => Math.abs(a - m0) - Math.abs(b - m0));
  return out;
}

function vizinhos(ctx, di) {
  const out = [];
  for (let k = di - 4; k <= di + 4; k++) if (k !== di && k >= 0 && k < ctx.dep.length) out.push(k);
  return out;
}
const somaProblemas = (ctx, idx) => idx.reduce((acc, k) => acc + problemas(ctx, k), 0);

/**
 * Tenta mudar a altura da nota `alvo` para que a nota `di` fique sem
 * problemas, sem aumentar os problemas das vizinhas.
 */
function tentarAltura(ctx, di, alvo) {
  const e = ctx.dep[alvo];
  const fOrig = e.f;
  const viz = vizinhos(ctx, alvo).filter(k => k !== di);
  const antes = somaProblemas(ctx, viz) + (alvo !== di ? problemas(ctx, alvo) : 0);
  const indesAntes = nIndesejaveis(ctx, alvo);
  const lista = candidatos(ctx, alvo);
  // 1ª passada: sem criar intervalos indesejáveis novos na nota alterada;
  // 2ª passada: qualquer candidata que resolva.
  for (const exigirDesejaveis of [true, false]) {
    for (const m of lista) {
      e.f = midiParaHz(m);
      if (problemas(ctx, di) !== 0) continue;
      if (exigirDesejaveis && nIndesejaveis(ctx, alvo) > indesAntes) continue;
      const depois = somaProblemas(ctx, viz) + (alvo !== di ? problemas(ctx, alvo) : 0);
      if (depois <= antes) return true;
    }
  }
  e.f = fOrig;
  return false;
}

// ------------------------------------------------------------
// Entrada principal
// ------------------------------------------------------------
/**
 * Aplica a relação harmônica sobre os eventos ativos da dependente
 * (ordenados por tempo). Altera e.f no lugar. Retorna as estatísticas.
 */
export function aplicarHarmonico(depEvs, refEvs, cfg, rand, camDep, camRef) {
  if (!cfg || !depEvs.length || !refEvs.length) return null;
  const ref = refEvs.filter(e => e._ativo !== false).slice().sort((a, b) => a.t - b.t);
  const ctx = criarContexto(depEvs, ref, cfg, camDep, camRef);
  const rigor = Math.max(0, Math.min(100, cfg.rigor ?? 100)) / 100;

  let corrigidas = 0, mantidas = 0;
  for (let di = 0; di < depEvs.length; di++) {
    if (problemas(ctx, di) === 0) continue;
    if (rand() >= rigor) continue;           // fora do rigor: fica como está
    // 1) altura da própria nota
    if (tentarAltura(ctx, di, di)) { corrigidas++; continue; }
    // 2) modo 3: ajustar a nota seguinte para completar um tratamento
    if (cfg.modo === 'tratadas' && di + 1 < depEvs.length && tentarAltura(ctx, di, di + 1)) {
      corrigidas++; continue;
    }
    mantidas++;                               // impossível: mantém e reporta
  }
  return estatisticas(ctx, corrigidas, mantidas);
}

function estatisticas(ctx, corrigidas, mantidas) {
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
    naoResolvidas: cfg.modo === 'livre' ? 0 : total - ok,
    tratadas, tratadasRef,
    indefinidos, paralelas, ocultas, cruzamentos,
    corrigidas, mantidas,
  };
}

/** Texto curto para o relatório "atingido". */
export function resumoHarmonico(h) {
  if (!h) return '';
  const partes = [];
  const rotulo = { livre: 'desejáveis', simultaneos: 'simult. desejáveis',
                   tratadas: 'ok', consonantes: 'consonantes' }[h.modo] || 'ok';
  partes.push(`int. harmônico ${h.pct}% ${rotulo}`);
  const siglas = Object.fromEntries(TRATAMENTOS_HARMONICOS.map(t => [t.id, t.sigla]));
  const tr = Object.entries(h.tratadas || {}).map(([id, n]) => `${n} ${siglas[id] || id}`);
  if (tr.length) partes.push('tratadas: ' + tr.join(', ') + (h.tratadasRef ? ` (${h.tratadasRef} pela ref.)` : ''));
  if (h.naoResolvidas) partes.push(`${h.naoResolvidas} não resolvida(s)`);
  if (h.paralelas) partes.push(`${h.paralelas} paralela(s)`);
  if (h.ocultas) partes.push(`${h.ocultas} oculta(s)`);
  if (h.cruzamentos) partes.push(`${h.cruzamentos} cruzamento(s)`);
  if (h.indefinidos) partes.push(`${h.indefinidos} indefinido(s) >±tol.`);
  if (h.corrigidas) partes.push(`${h.corrigidas} corrigida(s)`);
  return partes.join(' · ');
}
