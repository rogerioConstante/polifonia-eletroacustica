// ============================================================
// relations.js — Relações (ritmo, direção, intervalar, harmônica → harmonia.js)
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================

import {
  faixaVerticalEm, intervalosVerticaisEm,
  ajustarAoPoligono, quantizar, hzParaMidi, midiParaHz,
} from './audio.js';
import { aplicarHarmonico } from './harmonia.js';

function prng(semente) {
  let a = (semente >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function eventoRefMaisProximo(refEvs, t, janela = 0.25) {
  let melhor = null, melhorDist = Infinity;
  for (const e of refEvs) {
    const d = Math.abs(e.t - t);
    if (d < melhorDist) { melhorDist = d; melhor = e; }
  }
  if (melhor && melhorDist <= janela) return melhor;
  return null;
}
function anterior(evs, i) {
  for (let k = i - 1; k >= 0; k--) if (evs[k]._ativo !== false) return evs[k];
  return null;
}
function intervaloSemitons(a, b) { return Math.round(hzParaMidi(b.f) - hzParaMidi(a.f)); }
function direcao(intervalo) {
  if (intervalo > 0) return 1;
  if (intervalo < 0) return -1;
  return 0;
}
function extensao(cam) {
  if (!cam || !cam.vertices || cam.vertices.length < 3) return null;
  let t0 = Infinity, t1 = -Infinity;
  for (const v of cam.vertices) {
    if (v.t < t0) t0 = v.t;
    if (v.t > t1) t1 = v.t;
  }
  return { t0, t1 };
}
function fixarEvento(e, camDep, ajustes) {
  const ints = intervalosVerticaisEm(camDep.vertices, e.t);
  if (!ints.length) { e._ativo = false; ajustes.descartadas++; return; }
  let faixa = ints[0], melhorDist = Infinity;
  for (const [a, b] of ints) {
    const d = (e.f < a) ? (a - e.f) : (e.f > b ? e.f - b : 0);
    if (d < melhorDist) { melhorDist = d; faixa = [a, b]; }
  }
  const { f, ajuste } = ajustarAoPoligono(e.f, faixa, camDep.quantizacaoAltura, {});
  if (ajuste === 'oitava') ajustes.oitava++;
  else if (ajuste === 'proxima') ajustes.proxima++;
  e.f = f;
  e._ajuste = ajuste;
}

export function aplicarRelacoes(eventosPorCamada, relacoes, camadasPorId) {
  const atingidos = new Map();
  for (const rel of relacoes) {
    const refEvs = eventosPorCamada.get(rel.camadaReferencia) || [];
    for (const depId of rel.camadasDependentes) {
      const depEvs = eventosPorCamada.get(depId);
      if (!depEvs || !depEvs.length) continue;
      const camDep = camadasPorId.get(depId);
      if (!camDep) continue;

      for (const e of depEvs) e._ativo = true;
      const rand = prng((camDep.semente ^ 0x5BD1E995) >>> 0);
      const ajustes = { oitava: 0, proxima: 0, descartadas: 0 };
      const res = {};

      if (rel.ritmo != null) {
        const r = aplicarRitmo(depEvs, refEvs, rel.ritmo, rand, camDep, ajustes);
        res.ritmo = r.pct; res.alcanceRitmo = r.alcance;
      }

      let ativos = depEvs.filter(e => e._ativo !== false);
      ativos.sort((a, b) => a.t - b.t);

      if (rel.direcao != null) res.direcao = aplicarDirecao(ativos, refEvs, rel.direcao, rand, camDep, ajustes);
      if (rel.intervalar != null) res.intervalar = aplicarIntervalar(
        ativos, refEvs, rel.intervalar, rand, camDep,
        rel.parametros && rel.parametros.compararPorClasse, ajustes, rel);

      for (const e of ativos) {
        if (e._ajuste === undefined) {
          try { fixarEvento(e, camDep, ajustes); } catch (_) { e._ativo = false; ajustes.descartadas++; }
        }
      }
      ativos = ativos.filter(e => e._ativo !== false);

      // Relação harmônica: só entre camadas do tipo Nota; aplicada por
      // último, sobre as alturas já fixadas no polígono.
      const camRef = camadasPorId.get(rel.camadaReferencia);
      if (rel.harmonico && camRef && camRef.tipoObjeto === 'nota' && camDep.tipoObjeto === 'nota') {
        const randH = prng((camDep.semente ^ 0x48A12C3D) >>> 0);
        res.harmonico = aplicarHarmonico(ativos, refEvs, rel.harmonico, randH, camDep, camRef);
      }
      eventosPorCamada.set(depId, ativos);
      res.ajustes = ajustes;
      atingidos.set(depId + ':' + rel.id, res);
    }
  }
  return atingidos;
}

// Ritmo: a porcentagem é o único ajuste. Os ataques da dependente são
// ligados um para um aos ataques da referência, dos pares mais próximos
// para os mais distantes, até atingir a porcentagem; o alcance (a maior
// distância percorrida) sai dessa conta. A base dos 100% é o menor dos
// dois lados: os ataques da dependente ou os da referência que caem no
// polígono da dependente. Os ataques que não forem ligados ficam onde estão.
const JANELA_ANTIGA_S = 0.25;   // só para manter a sequência de sorteios
const COINCIDE_S = 0.005;

/** Pareia todos os tempos do lado menor (A ou B, ordenados) com tempos
 *  distintos do outro, mantendo a ordem e com a menor soma de distâncias
 *  (programação dinâmica). Devolve pares [índice em A, índice em B]. */
function parearEmOrdem(A, B) {
  const troca = A.length > B.length;
  const P = troca ? B : A, Q = troca ? A : B;   // P menor, Q maior
  const n = P.length, m = Q.length;
  if (!n) return [];
  if (n * m > 2e7) {
    // Grande demais: cada um ao mais próximo ainda livre, na ordem.
    const out = [];
    let j = 0;
    for (let i = 0; i < n; i++) {
      const limite = m - (n - i);
      while (j < limite && Math.abs(Q[j + 1] - P[i]) <= Math.abs(Q[j] - P[i])) j++;
      out.push(troca ? [j, i] : [i, j]);
      j++;
    }
    return out;
  }
  // c[i][j]: custo de parear P[0..i] dentro de Q[0..j]; usa[i][j]: P[i]↔Q[j].
  const usa = new Uint8Array(n * m);
  let ant = new Float64Array(m), atual = new Float64Array(m);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      if (j < i || j > m - n + i) { atual[j] = Infinity; continue; }
      const comPar = (i === 0 ? 0 : (j > 0 ? ant[j - 1] : Infinity)) + Math.abs(P[i] - Q[j]);
      const semPar = j > 0 ? atual[j - 1] : Infinity;
      if (comPar <= semPar) { atual[j] = comPar; usa[i * m + j] = 1; }
      else atual[j] = semPar;
    }
    [ant, atual] = [atual, ant];
  }
  const out = [];
  for (let i = n - 1, j = m - 1; i >= 0 && j >= 0;) {
    if (usa[i * m + j]) { out.push(troca ? [j, i] : [i, j]); i--; j--; }
    else j--;
  }
  return out.reverse();
}

function aplicarRitmo(depEvs, refEvs, alvo, rand, camDep, ajustes) {
  // A versão anterior sorteava um número por ataque com vizinho a até
  // 0,25 s; os sorteios continuam, para que direção e intervalar (que
  // usam a mesma sequência) não mudem nos projetos existentes.
  for (const e of depEvs) if (eventoRefMaisProximo(refEvs, e.t, JANELA_ANTIGA_S)) rand();

  const ext = extensao(camDep);
  if (!ext || !refEvs.length) return { pct: 0, alcance: 0 };
  const refs = refEvs
    .filter(r => r._ativo !== false && r.t >= ext.t0 - 1e-6 && r.t <= ext.t1 + 1e-6 &&
                 faixaVerticalEm(camDep.vertices, r.t))
    .map(r => r.t).sort((a, b) => a - b);
  const deps = depEvs.filter(e => e._ativo !== false);
  const base = Math.min(deps.length, refs.length);
  if (!base) return { pct: 0, alcance: 0 };
  const meta = Math.round(Math.max(0, Math.min(100, alvo)) / 100 * base);

  // Pareamento completo do lado menor com o maior, na ordem do tempo (sem
  // cruzar ataques), com o menor deslocamento total; depois, os pares que
  // menos deslocam são aplicados primeiro, até a porcentagem.
  const ordemD = deps.map((e, i) => i).sort((a, b) => deps[a].t - deps[b].t);
  const tD = ordemD.map(i => deps[i].t);
  const pares = parearEmOrdem(tD, refs)
    .map(([a, k]) => [Math.abs(tD[a] - refs[k]), ordemD[a], k])
    .sort((x, y) => x[0] - y[0] || x[2] - y[2]);
  const ligacoes = pares.slice(0, meta).map(([, i, k]) => [i, k]);

  let alcance = 0;
  for (const [i, k] of ligacoes) {
    const e = deps[i];
    alcance = Math.max(alcance, Math.abs(e.t - refs[k]));
    if (Math.abs(e.t - refs[k]) < 1e-9) continue;
    e.t = refs[k];
    if (e.t + e.dur > ext.t1) e.dur = Math.max(0.02, ext.t1 - e.t);
    try { fixarEvento(e, camDep, ajustes); } catch (_) { e._ativo = false; ajustes.descartadas++; }
  }

  // Atingido: ataques da referência com um ataque da dependente em cima.
  const tempos = depEvs.filter(e => e._ativo !== false).map(e => e.t).sort((a, b) => a - b);
  let acertos = 0;
  for (const r of refs) {
    let lo = 0, hi = tempos.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (tempos[m] < r - COINCIDE_S) lo = m + 1; else hi = m; }
    if (lo < tempos.length && Math.abs(tempos[lo] - r) < COINCIDE_S) acertos++;
  }
  return { pct: Math.round(Math.min(1, acertos / base) * 100), alcance };
}

function aplicarDirecao(ativos, refEvs, alvo, rand, camDep, ajustes) {
  if (ativos.length < 2 || !refEvs.length) return 0;
  const alvoFrac = alvo / 100;
  let acertos = 0, total = 0;
  for (let i = 1; i < ativos.length; i++) {
    const ant = anterior(ativos, i);
    const at = ativos[i];
    if (!ant) continue;
    const dirDep = direcao(intervaloSemitons(ant, at));
    const refAnt = refEvs.filter(r => r.t < at.t).pop() || null;
    const refAt = refEvs.find(r => r.t >= at.t) || null;
    if (!refAnt || !refAt) { total++; continue; }
    const dirRef = direcao(intervaloSemitons(refAnt, refAt));
    total++;
    if (dirDep === dirRef) { acertos++; continue; }
    if (rand() >= alvoFrac) continue;

    const mag = Math.abs(intervaloSemitons(ant, at));
    const sinalRef = dirRef === 0 ? 1 : dirRef;
    const candidatos = [];
    for (let m = mag; m >= 1; m--) candidatos.push(midiParaHz(hzParaMidi(ant.f) + m * sinalRef));
    candidatos.push(midiParaHz(hzParaMidi(ant.f) + mag * sinalRef));

    for (const cand of candidatos) {
      const original = at.f;
      at.f = quantizar(cand, camDep.quantizacaoAltura);
      fixarEvento(at, camDep, ajustes);
      if (direcao(intervaloSemitons(ant, at)) === dirRef) { acertos++; break; }
      if (cand !== candidatos[candidatos.length - 1]) at.f = original;
    }
  }
  return total ? Math.round((acertos / total) * 100) : 0;
}

function aplicarIntervalar(ativos, refEvs, alvo, rand, camDep, porClasse, ajustes, rel) {
  if (ativos.length < 2 || !refEvs.length) return 0;
  const alvoFrac = alvo / 100;
  let acertos = 0, total = 0;
  for (let i = 1; i < ativos.length; i++) {
    const ant = anterior(ativos, i);
    const at = ativos[i];
    if (!ant) continue;
    const magDep = Math.abs(intervaloSemitons(ant, at));
    const refAnt = refEvs.filter(r => r.t < at.t).pop() || null;
    const refAt = refEvs.find(r => r.t >= at.t) || null;
    if (!refAnt || !refAt) { total++; continue; }
    const magRef = Math.abs(intervaloSemitons(refAnt, refAt));
    total++;
    const mDep = porClasse ? (magDep % 12) : magDep;
    const mRef = porClasse ? (magRef % 12) : magRef;
    if (mDep === mRef) { acertos++; continue; }
    if (rand() >= alvoFrac) continue;

    const dirAtual = direcao(intervaloSemitons(ant, at));
    const sinal = dirAtual === 0 ? 1 : dirAtual;
    const candidatos = [midiParaHz(hzParaMidi(ant.f) + magRef * sinal)];
    if (!rel || rel.direcao == null) {
      candidatos.push(midiParaHz(hzParaMidi(ant.f) - magRef * Math.sign(sinal || 1)));
    }
    for (let k = 0; k < candidatos.length; k++) {
      const original = at.f;
      at.f = quantizar(candidatos[k], camDep.quantizacaoAltura);
      fixarEvento(at, camDep, ajustes);
      const mAtual = Math.abs(intervaloSemitons(ant, at));
      const mAtualC = porClasse ? (mAtual % 12) : mAtual;
      if (mAtualC === mRef) { acertos++; break; }
      if (k < candidatos.length - 1) at.f = original;
    }
  }
  return total ? Math.round((acertos / total) * 100) : 0;
}