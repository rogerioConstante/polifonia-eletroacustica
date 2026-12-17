
// ============================================================
// melodia.js — Alturas da dependente: Direção, Int. melódico e Int. Harmônico
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================
//
// A porcentagem é uma meta: a fração dos movimentos da dependente (de uma
// nota à seguinte) que conferem com o movimento correspondente da
// referência. Só contam os movimentos que têm correspondente:
//   coincidentes — as duas notas caem sobre ataques da referência;
//   temporal     — movimento da referência entre os instantes das duas
//                  notas (sem ataque da referência no meio, não há
//                  movimento a comparar);
//   ordinal      — 1º movimento com o 1º, 2º com o 2º… (imitação defasada).
//
// A linha inteira é otimizada de uma vez (algoritmo de Viterbi): entre as
// alturas possíveis de cada nota, escolhe-se a linha de menor deslocamento
// total, com um preço por movimento que não confere. O preço é ajustado
// até atingir a meta. Direção, intervalo melódico e Int. Harmônico
// (harmonia.js: fração das sonoridades que cumprem o modo) são tratados
// juntos; em conflito, o Int. Harmônico tem prioridade.
// ============================================================

import { hzParaMidi, midiParaHz, intervalosVerticaisEm } from './audio.js';
import { modeloHarmonico } from './harmonia.js';

const COINCIDE_S = 0.005;
const PRECO_MIN = 0.01, PRECO_MAX = 1e6;
const CLASSES_PADRAO = [0, 2, 4, 5, 7, 9, 11];

/** Intervalo em semitons inteiros, com sinal. */
const semitons = (a, b) => { const d = b - a; return Math.sign(d) * Math.floor(Math.abs(d) + 0.5 + 1e-6) || 0; };
const classeInt = (k, porClasse) => porClasse ? Math.abs(k) % 12 : Math.abs(k);

const confereDirecao = (k, alvo) => Math.sign(k) === Math.sign(alvo);
const confereIntervalo = (k, alvo, porClasse) => classeInt(k, porClasse) === classeInt(alvo, porClasse);

// ------------------------------------------------------------
// Correspondência: alvo[i] = movimento da referência (semitons, com
// sinal) para o movimento i−1 → i da dependente; null = sem correspondente
// ------------------------------------------------------------
function alvosCoincidentes(tD, tR, mR) {
  const par = tD.map(t => tR.findIndex(r => Math.abs(r - t) < COINCIDE_S));
  return tD.map((_, i) => (i > 0 && par[i] >= 0 && par[i - 1] >= 0 && par[i] !== par[i - 1])
    ? semitons(mR[par[i - 1]], mR[par[i]]) : null);
}
function alvosTemporais(tD, tR, mR) {
  let k = -1;
  const soando = tD.map(t => { while (k + 1 < tR.length && tR[k + 1] <= t + COINCIDE_S) k++; return k; });
  return tD.map((_, i) => (i > 0 && soando[i - 1] >= 0 && soando[i] > soando[i - 1])
    ? semitons(mR[soando[i - 1]], mR[soando[i]]) : null);
}
function alvosOrdinais(tD, tR, mR) {
  return tD.map((_, i) => (i > 0 && i < mR.length) ? semitons(mR[i - 1], mR[i]) : null);
}
function corresponder(deps, refs, ordinal, comRitmo) {
  const tD = deps.map(e => e.t), tR = refs.map(e => e.t), mR = refs.map(e => hzParaMidi(e.f));
  if (ordinal) return { modo: 'ordinal', alvos: alvosOrdinais(tD, tR, mR) };
  if (comRitmo) {
    const alvos = alvosCoincidentes(tD, tR, mR);
    if (alvos.some(a => a !== null)) return { modo: 'coincidentes', alvos };
  }
  return { modo: 'temporal', alvos: alvosTemporais(tD, tR, mR) };
}

// ------------------------------------------------------------
// Alturas possíveis de uma nota: a original e as da grade da camada que
// cabem no polígono naquele instante (sem grade: a original ± semitons,
// para conservar a afinação da nota)
// ------------------------------------------------------------
function candidatos(e, cam) {
  const m0 = hzParaMidi(e.f);
  const q = cam.quantizacaoAltura || { modo: 'livre' };
  const naGrade = q.modo === 'semitons' || q.modo === 'conjunto';
  const classes = q.modo === 'conjunto' ? (q.classes && q.classes.length ? q.classes : CLASSES_PADRAO) : null;
  const base = naGrade ? 0 : m0 - Math.floor(m0);
  const alturas = [m0];
  for (const [a, b] of intervalosVerticaisEm(cam.vertices, e.t)) {
    if (!(a > 0)) continue;
    const lo = hzParaMidi(a) - 1e-6, hi = hzParaMidi(b) + 1e-6;
    for (let m = Math.ceil(lo - base) + base; m <= hi; m++) {
      if (classes && !classes.includes(((Math.round(m) % 12) + 12) % 12)) continue;
      if (Math.abs(m - m0) > 1e-4) alturas.push(m);
    }
  }
  return Float64Array.from(alturas).sort();
}

// ------------------------------------------------------------
// Linha de menor custo para preços dados (Viterbi)
// ------------------------------------------------------------
/** pD(i), pI(i): preço do movimento i que não confere em direção/intervalo. */
function melhorLinha(cands, orig, alvos, pD, pI, porClasse) {
  const n = cands.length;
  const custoNota = (i, m) => { const d = Math.abs(m - orig[i]); return d + 0.01 * d * d; };
  let ant = Float64Array.from(cands[0], m => custoNota(0, m));
  const volta = [null];
  for (let i = 1; i < n; i++) {
    const X = cands[i], Y = cands[i - 1], nY = Y.length;
    const atual = new Float64Array(X.length), de = new Int32Array(X.length);
    let jMin = 0;
    for (let j = 1; j < nY; j++) if (ant[j] < ant[jMin]) jMin = j;
    const alvo = alvos[i], vD = alvo === null ? 0 : pD(i), vI = alvo === null ? 0 : pI(i);
    if (!vD && !vI) {
      for (let x = 0; x < X.length; x++) { atual[x] = ant[jMin] + custoNota(i, X[x]); de[x] = jMin; }
    } else {
      // Mínimos acumulados: a melhor altura anterior abaixo (pre) e acima (suf).
      const pre = new Int32Array(nY), suf = new Int32Array(nY);
      for (let j = 1; j < nY; j++) pre[j] = ant[j] < ant[pre[j - 1]] ? j : pre[j - 1];
      suf[nY - 1] = nY - 1;
      for (let j = nY - 2; j >= 0; j--) suf[j] = ant[j] < ant[suf[j + 1]] ? j : suf[j + 1];
      const primeiro = (v) => { let lo = 0, hi = nY; while (lo < hi) { const m = (lo + hi) >> 1; if (Y[m] < v) lo = m + 1; else hi = m; } return lo; };
      const alvoAbs = Math.abs(alvo), sinal = Math.sign(alvo);
      for (let x = 0; x < X.length; x++) {
        let melhor = Infinity, jm = jMin;
        // Custo exato da transição; cada grupo abaixo contém o seu melhor.
        const tentar = (j) => {
          const k = semitons(Y[j], X[x]);
          const c = ant[j] + (confereDirecao(k, alvo) ? 0 : vD) + (confereIntervalo(k, alvo, porClasse) ? 0 : vI);
          if (c < melhor) { melhor = c; jm = j; }
        };
        tentar(jMin);
        if (vD) {
          if (sinal > 0) { const j = primeiro(X[x] - 0.5 + 1e-6) - 1; if (j >= 0) tentar(pre[j]); }
          else if (sinal < 0) { const j = primeiro(X[x] + 0.5 - 1e-6); if (j < nY) tentar(suf[j]); }
          else for (let j = primeiro(X[x] - 0.5); j < nY && Y[j] <= X[x] + 0.5; j++) tentar(j);
        }
        if (vI) {
          const passo = porClasse ? 12 : Infinity;
          const alcance = Math.max(Math.abs(X[x] - Y[0]), Math.abs(Y[nY - 1] - X[x])) + 1;
          for (let k = porClasse ? alvoAbs % 12 : alvoAbs; k <= alcance; k += passo) {
            for (const s of k === 0 ? [1] : [1, -1]) {
              const c = X[x] - s * k;
              for (let j = primeiro(c - 0.5 - 1e-6); j < nY && Y[j] <= c + 0.5 + 1e-6; j++) tentar(j);
            }
          }
        }
        atual[x] = melhor + custoNota(i, X[x]);
        de[x] = jm;
      }
    }
    volta.push(de);
    ant = atual;
  }
  let j = 0;
  for (let k = 1; k < ant.length; k++) if (ant[k] < ant[j]) j = k;
  const linha = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) { linha[i] = cands[i][j]; if (i > 0) j = volta[i][j]; }
  return linha;
}

function contar(linha, alvos, porClasse) {
  let direcao = 0, intervalo = 0;
  for (let i = 1; i < linha.length; i++) {
    if (alvos[i] === null) continue;
    const k = semitons(linha[i - 1], linha[i]);
    if (confereDirecao(k, alvos[i])) direcao++;
    if (confereIntervalo(k, alvos[i], porClasse)) intervalo++;
  }
  return { direcao, intervalo };
}

// ------------------------------------------------------------
// Linha de menor custo com o Int. Harmônico (modelo de harmonia.js)
// ------------------------------------------------------------
const RIGIDO = 1e9;           // paralelas, ocultas, cruzamento: proibições
const K_PRIMEIRA = 25;        // alturas testadas por nota (modos 1 e 3)
const K_SEGUNDA = 11;         // no modo de tratamentos (janela de 3 notas)

/** Candidatas com o Int. Harmônico: as de candidatos() e, sem grade, também
 *  as alturas a semitons inteiros da referência (intervalos exatos); só as
 *  K mais próximas da original. */
function candidatosHarm(e, cam, modelo, j, K) {
  const m0 = hzParaMidi(e.f);
  const lista = Array.from(candidatos(e, cam));
  const q = cam.quantizacaoAltura || { modo: 'livre' };
  if (q.modo !== 'semitons' && q.modo !== 'conjunto') {
    const faixas = intervalosVerticaisEm(cam.vertices, e.t).map(([a, b]) => [hzParaMidi(a) - 1e-6, hzParaMidi(b) + 1e-6]);
    for (const r of modelo.alturasRef(j)) {
      for (let k = -24; k <= 24; k++) {
        const m = r + k;
        if (faixas.some(([lo, hi]) => m >= lo && m <= hi) && !lista.some(x => Math.abs(x - m) < 0.005)) lista.push(m);
      }
    }
  }
  lista.sort((a, b) => Math.abs(a - m0) - Math.abs(b - m0) || a - b);
  return Float64Array.from(lista.slice(0, K)).sort();
}

/** Tabelas de custo que não dependem dos preços (para uma linha de base). */
function tabelasHarm(cands, orig, alvos, porClasse, modelo, base) {
  const n = cands.length, seg = modelo.dependeDeVizinhas;
  modelo.definirBase(base);
  const T = { n, seg, no: [], hu: [], par: [], mD: [], mI: [], h3: [] };
  for (let j = 0; j < n; j++) {
    const X = cands[j], K = X.length;
    const no = new Float64Array(K), hu = new Float64Array(K);
    for (let x = 0; x < K; x++) {
      const d = Math.abs(X[x] - orig[j]);
      no[x] = d + 0.01 * d * d;
      if (modelo.temSons(j)) {
        const r = modelo.testar(j, X[x]);
        no[x] += RIGIDO * r.rigidas;
        if (!seg) hu[x] = r.modo;
      }
    }
    T.no.push(no); T.hu.push(hu);
    if (j === 0) { T.par.push(null); T.mD.push(null); T.mI.push(null); continue; }
    const Y = cands[j - 1], KY = Y.length;
    const par = new Float64Array(KY * K), mD = new Uint8Array(KY * K), mI = new Uint8Array(KY * K);
    for (let y = 0; y < KY; y++) for (let x = 0; x < K; x++) {
      const q = y * K + x;
      par[q] = RIGIDO * modelo.rigidasPar(j, X[x], Y[y]);
      if (alvos[j] !== null) {
        const k = semitons(Y[y], X[x]);
        mD[q] = confereDirecao(k, alvos[j]) ? 0 : 1;
        mI[q] = confereIntervalo(k, alvos[j], porClasse) ? 0 : 1;
      }
    }
    T.par.push(par); T.mD.push(mD); T.mI.push(mI);
  }
  if (seg) {
    // h3[j][(a·K + x)·KC + c]: violações do modo na nota j, com vizinhas a e c.
    for (let j = 0; j < n; j++) {
      const X = cands[j];
      const A = j > 0 ? cands[j - 1] : [undefined], C = j + 1 < n ? cands[j + 1] : [undefined];
      const KA = A.length, K = X.length, KC = C.length;
      const h = new Uint8Array(KA * K * KC);
      if (modelo.temSons(j)) {
        for (let a = 0; a < KA; a++) for (let x = 0; x < K; x++) for (let c = 0; c < KC; c++) {
          h[(a * K + x) * KC + c] = modelo.testar(j, X[x], A[a], C[c]).modo;
        }
      }
      T.h3.push(h);
    }
  }
  return T;
}

/** Viterbi sobre as tabelas: de 1ª ordem, ou de 2ª ordem no modo 3. */
function linhaHarm(cands, T, pD, pI, pH) {
  const n = T.n;
  const noJ = (j) => { const v = Float64Array.from(T.no[j]); if (!T.seg) { const h = pH(j); if (h) for (let x = 0; x < v.length; x++) v[x] += h * T.hu[j][x]; } return v; };
  const aresta = (j) => {   // custo da transição (j−1 → j), matriz KY×K
    const par = Float64Array.from(T.par[j]), dj = pD(j), ij = pI(j);
    if (dj || ij) for (let q = 0; q < par.length; q++) par[q] += dj * T.mD[j][q] + ij * T.mI[j][q];
    return par;
  };
  if (!T.seg) {
    let ant = noJ(0);
    const volta = [null];
    for (let j = 1; j < n; j++) {
      const KY = cands[j - 1].length, K = cands[j].length, e = aresta(j), no = noJ(j);
      const atual = new Float64Array(K), de = new Int32Array(K);
      for (let x = 0; x < K; x++) {
        let m = Infinity, im = 0;
        for (let y = 0; y < KY; y++) { const c = ant[y] + e[y * K + x]; if (c < m) { m = c; im = y; } }
        atual[x] = m + no[x]; de[x] = im;
      }
      volta.push(de); ant = atual;
    }
    let x = 0; for (let k = 1; k < ant.length; k++) if (ant[k] < ant[x]) x = k;
    const linha = new Float64Array(n);
    for (let j = n - 1; j >= 0; j--) { linha[j] = cands[j][x]; if (j > 0) x = volta[j][x]; }
    return linha;
  }
  // 2ª ordem: estado (a, x) = alturas de j−1 e j.
  if (n === 1) {
    const no = noJ(0), h = pH(0), K = no.length;
    let x = 0, m = Infinity;
    for (let k = 0; k < K; k++) { const c = no[k] + h * T.h3[0][k]; if (c < m) { m = c; x = k; } }
    return Float64Array.of(cands[0][x]);
  }
  const K0 = cands[0].length, K1 = cands[1].length;
  let dp = new Float64Array(K0 * K1);
  {
    const n0 = noJ(0), n1 = noJ(1), e = aresta(1), h = pH(0);
    for (let a = 0; a < K0; a++) for (let x = 0; x < K1; x++) {
      dp[a * K1 + x] = n0[a] + n1[x] + e[a * K1 + x] + h * T.h3[0][a * K1 + x];   // nota 0: sem vizinha à esquerda
    }
  }
  const volta = [null, null];
  for (let j = 2; j < n; j++) {
    const KA = cands[j - 2].length, KB = cands[j - 1].length, KC = cands[j].length;
    const e = aresta(j), no = noJ(j), h = pH(j - 1), H = T.h3[j - 1];
    const novo = new Float64Array(KB * KC), de = new Int32Array(KB * KC);
    for (let b = 0; b < KB; b++) for (let c = 0; c < KC; c++) {
      let m = Infinity, im = 0;
      for (let a = 0; a < KA; a++) {
        const v = dp[a * KB + b] + (h ? h * H[(a * KB + b) * KC + c] : 0);
        if (v < m) { m = v; im = a; }
      }
      novo[b * KC + c] = m + no[c] + e[b * KC + c];
      de[b * KC + c] = im;
    }
    volta.push(de); dp = novo;
  }
  // Última nota: sem vizinha à direita.
  const KB = cands[n - 2].length, KC = cands[n - 1].length, h = pH(n - 1), H = T.h3[n - 1];
  let best = Infinity, bb = 0, bc = 0;
  for (let b = 0; b < KB; b++) for (let c = 0; c < KC; c++) {
    const v = dp[b * KC + c] + h * H[b * KC + c];
    if (v < best) { best = v; bb = b; bc = c; }
  }
  const idx = new Int32Array(n);
  idx[n - 1] = bc; idx[n - 2] = bb;
  for (let j = n - 1; j >= 2; j--) idx[j - 2] = volta[j][idx[j - 1] * cands[j].length + idx[j]];
  return Float64Array.from(idx, (k, j) => cands[j][k]);
}

// ------------------------------------------------------------
// Busca dos preços que atingem as metas com o menor deslocamento
// ------------------------------------------------------------
/**
 * resolver(precos) → linha; medir(linha) → contagens por meta.
 * metas: { chave: número mínimo }. prioridade: chave cuja falta pesa
 * primeiro (o Int. Harmônico). Devolve o melhor { linha, ... } encontrado.
 */
function buscarPrecos({ n, orig, metas, resolver, medir, prioridade, rand }) {
  const chaves = Object.keys(metas).filter(k => !k.startsWith('total_') && metas[k] > 0);
  let melhor = null;
  const melhorQue = (r, m) => !m || r.faltaP < m.faltaP ||
    (r.faltaP === m.faltaP && (r.falta < m.falta || (r.falta === m.falta && r.desloc < m.desloc - 1e-6)));
  const preco = {};
  for (const k of Object.keys(metas)) preco[k] = () => 0;
  const avaliar = () => {
    const linha = resolver(preco);
    const r = medir(linha);
    r.linha = linha;
    r.faltaP = prioridade && metas[prioridade] ? Math.max(0, metas[prioridade] - r[prioridade]) : 0;
    r.falta = chaves.reduce((s, k) => s + Math.max(0, metas[k] - r[k]), 0);
    r.desloc = 0;
    for (let i = 0; i < n; i++) r.desloc += Math.abs(linha[i] - orig[i]);
    if (melhorQue(r, melhor)) melhor = r;
    return r;
  };
  avaliar();
  if (!melhor.falta) return melhor;

  // Ordem sorteada das notas: quando um preço único salta além da meta,
  // só parte delas recebe o preço maior, espalhada pela linha.
  const posto = new Int32Array(n);
  const sortearOrdem = () => {
    const ordem = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [ordem[i], ordem[j]] = [ordem[j], ordem[i]]; }
    ordem.forEach((i, k) => { posto[i] = k; });
  };
  const longa = n > 400;   // linhas longas: busca mais curta
  const buscar = (qual, meta) => {
    if (!meta) return;
    const testar = (p) => { preco[qual] = p; return avaliar()[qual] >= meta; };
    if (testar(() => 0)) return;
    if (!testar(() => PRECO_MAX)) return;      // inatingível: fica o máximo
    let lo = Math.log(PRECO_MIN), hi = Math.log(PRECO_MAX);
    for (let k = 0; k < (longa ? 9 : 14); k++) {
      const m = (lo + hi) / 2, v = Math.exp(m);
      if (testar(() => v)) hi = m; else lo = m;
    }
    const baixo = Math.exp(lo), alto = Math.exp(hi);
    const p = Int32Array.from(posto);
    const misto = (q) => (i) => p[i] < q ? alto : baixo;
    let a = 0, b = n;
    while (b - a > 1) { const m = (a + b) >> 1; if (testar(misto(m))) b = m; else a = m; }
    preco[qual] = misto(b);
  };
  // Os preços influem uns nos outros: as buscas se alternam, com a
  // prioridade por último em cada volta.
  const ordemChaves = [...chaves.filter(k => k !== prioridade), ...chaves.filter(k => k === prioridade)];
  const voltas = chaves.length > 1 ? (longa ? 2 : 3) : 1;
  const rodada = (ms) => {
    sortearOrdem();
    for (let v = 0; v < voltas; v++) for (const k of ordemChaves) buscar(k, ms[k]);
  };
  rodada(metas);
  // Metas juntas podem ficar por pouco fora: novas tentativas, com outra
  // ordem e metas um pouco maiores. (Se nem o preço máximo chega lá, a
  // meta é impossível: fica o melhor.)
  if (melhor.falta && chaves.length > 1 && !longa) {
    for (const k of chaves) preco[k] = () => PRECO_MAX;
    if (!avaliar().falta) {
      const total = (k) => metas['total_' + k] ?? Infinity;
      for (let t = 1; t <= 6 && melhor.falta; t++) {
        const ms = {};
        chaves.forEach((k, i) => { ms[k] = Math.min(total(k), metas[k] + ((t >> i) & 1)); });
        for (const k of chaves) preco[k] = () => 0;
        rodada(ms);
      }
    }
  }
  return melhor;
}

function otimizar(cands, orig, alvos, metaD, metaI, porClasse, rand) {
  const total = alvos.filter(a => a !== null).length;
  return buscarPrecos({
    n: cands.length, orig, rand,
    metas: { direcao: metaD, intervalo: metaI, total_direcao: total, total_intervalo: total },
    resolver: (p) => melhorLinha(cands, orig, alvos, p.direcao, p.intervalo, porClasse),
    medir: (linha) => contar(linha, alvos, porClasse),
  });
}

function otimizarComHarmonia(deps, camDep, modelo, orig, alvos, metaD, metaI, metaH, totalH, porClasse, rand) {
  const K = modelo.dependeDeVizinhas ? K_SEGUNDA : K_PRIMEIRA;
  const cands = deps.map((e, j) => candidatosHarm(e, camDep, modelo, j, K));
  const totalM = alvos.filter(a => a !== null).length;
  const metas = { direcao: metaD, intervalo: metaI, harmonico: metaH,
    total_direcao: totalM, total_intervalo: totalM, total_harmonico: totalH };
  const medir = (linha) => ({ ...contar(linha, alvos, porClasse), harmonico: modelo.medir(linha).ok });
  const rodar = (base) => {
    const T = tabelasHarm(cands, orig, alvos, porClasse, modelo, base);
    return buscarPrecos({ n: cands.length, orig, rand, metas, medir, prioridade: 'harmonico',
      resolver: (p) => linhaHarm(cands, T, p.direcao, p.intervalo, p.harmonico) });
  };
  const rigidas = (linha) => { const e = modelo.medir(linha); return e.paralelas + e.ocultas + e.cruzamentos; };
  const melhorQue = (a, b) => {
    const ra = rigidas(a.linha), rb = rigidas(b.linha);
    if (ra !== rb) return ra < rb;
    return a.faltaP < b.faltaP || (a.faltaP === b.faltaP && (a.falta < b.falta ||
      (a.falta === b.falta && a.desloc < b.desloc)));
  };
  let r = rodar(Float64Array.from(orig));
  // Os tratamentos de 4–5 notas, os da referência e as paralelas entre
  // notas não vizinhas olham além da janela da busca: novas passadas usam
  // a melhor linha como base.
  if (modelo.olhaLonge && cands.length <= 400) {
    for (let k = 0; k < 2; k++) {
      const r2 = rodar(r.linha);
      if (!melhorQue(r2, r)) break;
      r = r2;
    }
  }
  modelo.definirBase(Float64Array.from(orig));
  return r;
}

// O desenho, o painel e o áudio pedem o mesmo cálculo: guarda os últimos.
const LIMITE_CACHE = 12;
const cacheLinhas = new Map();
function memo(chave, calcular) {
  let linha = cacheLinhas.get(chave);
  if (linha) cacheLinhas.delete(chave);
  else linha = calcular();
  cacheLinhas.set(chave, linha);
  if (cacheLinhas.size > LIMITE_CACHE) cacheLinhas.delete(cacheLinhas.keys().next().value);
  return linha;
}

/**
 * Ajusta as alturas de `deps` (em ordem de tempo, já dentro do polígono).
 * opcoes: { direcao, intervalar (0–100 ou null), ordinal, comRitmo,
 *           porClasse, harmonico: { cfg, camRef } ou null }
 * Devolve { melodico: { modo, total, alcance, medir() } | null,
 *           harmonico: estatísticas | null }.
 */
export function aplicarAlturas(deps, refEvs, opcoes, rand, camDep) {
  const comMelodia = opcoes.direcao != null || opcoes.intervalar != null;
  const refs = refEvs.filter(r => r._ativo !== false).sort((a, b) => a.t - b.t);
  const { modo, alvos: alvosM } = comMelodia
    ? corresponder(deps, refs, opcoes.ordinal, opcoes.comRitmo) : { modo: null, alvos: null };
  const alvos = alvosM || deps.map(() => null);
  const total = alvos.filter(a => a !== null).length;
  const porClasse = !!opcoes.porClasse;
  const meta = (v, tot) => v == null ? 0 : Math.round(Math.max(0, Math.min(100, v)) / 100 * tot);
  const h = opcoes.harmonico;
  const modelo = h ? modeloHarmonico(deps, refEvs, h.cfg, camDep, h.camRef) : null;
  const orig = deps.map(e => hzParaMidi(e.f));
  const metaD = comMelodia ? meta(opcoes.direcao, total) : 0;
  const metaI = comMelodia ? meta(opcoes.intervalar, total) : 0;

  let linha = null;
  if (modelo) {
    const totalH = modelo.medir(Float64Array.from(orig)).total;
    const metaH = meta(h.cfg.rigor ?? 100, totalH);
    const chave = JSON.stringify(['h', camDep.semente, camDep.quantizacaoAltura, metaD, metaI, metaH, porClasse, alvos, h.cfg,
      deps.map(e => [e.t, e.dur, e.f]), refs.map(e => [e.t, e.dur, e.f])]);
    linha = memo(chave, () => otimizarComHarmonia(deps, camDep, modelo, orig, alvos, metaD, metaI, metaH, totalH, porClasse, rand).linha);
  } else if (total) {
    const cands = deps.map(e => candidatos(e, camDep));
    const chave = JSON.stringify(['m', camDep.semente, camDep.quantizacaoAltura, metaD, metaI, porClasse, alvos, orig,
      cands.map(c => [c.length, c[0], c[c.length - 1]])]);
    linha = memo(chave, () => otimizar(cands, orig, alvos, metaD, metaI, porClasse, rand).linha);
  }
  let alcance = 0;
  if (linha) deps.forEach((e, i) => {
    const d = Math.abs(linha[i] - orig[i]);
    if (d < 1e-6) return;
    alcance = Math.max(alcance, d);
    e.f = midiParaHz(linha[i]);
  });
  const atuais = () => Float64Array.from(deps, e => hzParaMidi(e.f));
  return {
    alcance,
    melodico: comMelodia ? { modo, total, alcance, medir: () => contar(atuais(), alvos, porClasse) } : null,
    harmonico: modelo ? { ...modelo.medir(atuais()), alcance } : null,
  };
}
