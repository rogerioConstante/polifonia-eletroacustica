
// ============================================================
// melodia.js — Direção e intervalo melódico entre duas camadas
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
// até atingir a meta; direção e intervalo são tratados juntos.
// ============================================================

import { hzParaMidi, midiParaHz, intervalosVerticaisEm } from './audio.js';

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
// Busca dos preços que atingem as metas com o menor deslocamento
// ------------------------------------------------------------
function otimizar(cands, orig, alvos, metaD, metaI, porClasse, rand) {
  const n = cands.length;
  let melhor = null;
  const avaliar = (pD, pI) => {
    const linha = melhorLinha(cands, orig, alvos, pD, pI, porClasse);
    const r = contar(linha, alvos, porClasse);
    r.linha = linha;
    r.falta = Math.max(0, metaD - r.direcao) + Math.max(0, metaI - r.intervalo);
    r.desloc = 0;
    for (let i = 0; i < n; i++) r.desloc += Math.abs(linha[i] - orig[i]);
    if (!melhor || r.falta < melhor.falta ||
        (r.falta === melhor.falta && r.desloc < melhor.desloc - 1e-6)) melhor = r;
    return r;
  };
  avaliar(() => 0, () => 0);
  if (!melhor.falta) return melhor;

  // Ordem sorteada dos movimentos: quando um preço único salta além da
  // meta, só parte deles recebe o preço maior, espalhada pela linha.
  const posto = new Int32Array(n);
  const sortearOrdem = () => {
    const ordem = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [ordem[i], ordem[j]] = [ordem[j], ordem[i]]; }
    ordem.forEach((i, k) => { posto[i] = k; });
  };
  const longa = n > 400;   // linhas longas: busca mais curta

  const preco = { direcao: () => 0, intervalo: () => 0 };
  const buscar = (qual, meta) => {
    if (!meta) return;
    const testar = (p) => {
      preco[qual] = p;
      return avaliar(preco.direcao, preco.intervalo)[qual] >= meta;
    };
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
  // Um preço influi no outro: as buscas se alternam.
  const voltas = metaD && metaI ? (longa ? 2 : 3) : 1;
  const rodada = (mD, mI) => {
    sortearOrdem();
    for (let v = 0; v < voltas; v++) { buscar('direcao', mD); buscar('intervalo', mI); }
  };
  rodada(metaD, metaI);
  // As duas metas juntas podem ficar por pouco fora: novas tentativas,
  // com outra ordem e metas um pouco maiores.
  // (Se nem o preço máximo chega lá, a meta é impossível: fica o melhor.)
  if (melhor.falta && metaD && metaI && !longa &&
      !avaliar(() => PRECO_MAX, () => PRECO_MAX).falta) {
    const total = alvos.filter(a => a !== null).length;
    for (let k = 1; k <= 6 && melhor.falta; k++) {
      rodada(Math.min(total, metaD + (k & 1)), Math.min(total, metaI + ((k >> 1) & 1)));
    }
  }
  return melhor;
}

// O desenho, o painel e o áudio pedem o mesmo cálculo: guarda os últimos.
const LIMITE_CACHE = 12;
const cacheLinhas = new Map();
function linhaOtima(cands, orig, alvos, metaD, metaI, porClasse, rand, semente) {
  const chave = JSON.stringify([semente, metaD, metaI, porClasse, alvos, orig, cands.map(c => [c.length, c[0], c[c.length - 1]])]);
  let linha = cacheLinhas.get(chave);
  if (linha) cacheLinhas.delete(chave);
  else linha = otimizar(cands, orig, alvos, metaD, metaI, porClasse, rand).linha;
  cacheLinhas.set(chave, linha);
  if (cacheLinhas.size > LIMITE_CACHE) cacheLinhas.delete(cacheLinhas.keys().next().value);
  return linha;
}

/**
 * Ajusta as alturas de `deps` (em ordem de tempo, já dentro do polígono).
 * opcoes: { direcao, intervalar (0–100 ou null), ordinal, comRitmo, porClasse }
 * Devolve { modo, total, alcance, medir() }; medir() conta os movimentos que
 * conferem nas alturas atuais (a relação harmônica pode mudá-las depois).
 */
export function aplicarMelodico(deps, refEvs, opcoes, rand, camDep) {
  const refs = refEvs.filter(r => r._ativo !== false).sort((a, b) => a.t - b.t);
  const { modo, alvos } = corresponder(deps, refs, opcoes.ordinal, opcoes.comRitmo);
  const total = alvos.filter(a => a !== null).length;
  const porClasse = !!opcoes.porClasse;
  const meta = (v) => v == null ? 0 : Math.round(Math.max(0, Math.min(100, v)) / 100 * total);

  let alcance = 0;
  if (total) {
    const orig = deps.map(e => hzParaMidi(e.f));
    const linha = linhaOtima(deps.map(e => candidatos(e, camDep)), orig, alvos,
      meta(opcoes.direcao), meta(opcoes.intervalar), porClasse, rand,
      JSON.stringify([camDep.semente, camDep.quantizacaoAltura]));
    deps.forEach((e, i) => {
      const d = Math.abs(linha[i] - orig[i]);
      if (d < 1e-6) return;
      alcance = Math.max(alcance, d);
      e.f = midiParaHz(linha[i]);
    });
  }
  return { modo, total, alcance,
    medir: () => contar(deps.map(e => hzParaMidi(e.f)), alvos, porClasse) };
}
