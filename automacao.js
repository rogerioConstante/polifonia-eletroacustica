// ============================================================
// automacao.js — Parâmetros automatizáveis das faixas inferiores
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================
//
// Cada camada tem até MAX_FAIXAS faixas (cam.faixas: ids de parâmetro)
// e uma curva por parâmetro (cam.automacoes[id]: pontos {t, v, curva}).
// Os valores dos pontos ficam na unidade do parâmetro (Hz, razão, %…);
// a escala da faixa (mín./máx., cam.escalas[id]) só muda a visualização.
// Sem pontos, vale o valor do painel (ou o valor neutro dos gerais).
// Parâmetros de escala logarítmica são interpolados em log, como a
// linha desenhada na faixa.
//
// Módulo puro: sem DOM. Também é usado pelo Worker.
// ============================================================

import { DIST_TEMPO_REAL } from './ritmo.js';

export const MAX_FAIXAS = 6;
export const FAIXAS_PADRAO = ['dinamica', 'panorama', 'reverb'];

function faixaDoPoligono(cam) {
  const fs = ((cam && cam.vertices) || []).map(v => v.f).filter(f => f > 0);
  if (!fs.length) return { fMin: 110, fMax: 880 };
  return { fMin: Math.min(...fs), fMax: Math.max(...fs) };
}
function freqConfigurada(auto, manual, padrao) {
  return (auto === false && manual > 0) ? manual : padrao;
}
const tb = (cam) => (cam && cam.timbre) || {};
const modoDist = (cam) => (cam && cam.distribuicao && cam.distribuicao.modo) || 'manual';
/** Andamento e densidade não valem nas distribuições em tempo real. */
const comPasso = (cam) => !DIST_TEMPO_REAL.includes(modoDist(cam));

/** Catálogo. timbre/objetos/material restringem onde o parâmetro existe;
 *  chave é o campo do timbre; min/max = escala padrão da faixa;
 *  limites = valores aceitos. */
export const PARAMETROS = {
  // ---- Gerais ----
  // escopo: 'ambos' (camada e master), 'master' (só master); sem escopo,
  // só camada.
  dinamica:  { nome: c => (c && c.ehMaster ? 'Volume (master)' : 'Dinâmica'),
               curto: c => (c && c.ehMaster ? 'Vol.' : 'Din.'), escopo: 'ambos',
               min: 0, max: 1, limites: [0, 1],
               escala: 'lin', fmt: 'pct1', cor: '#6ab04c', padrao: () => 1 },
  panorama:  { nome: 'Panorama', curto: 'Pan.', min: 0, max: 1, limites: [0, 1],
               escala: 'lin', fmt: 'pan', cor: '#4a90d9', padrao: () => 0.5 },
  reverb:    { nome: 'Reverb (envio)', curto: 'Rev.', min: 0, max: 1, limites: [0, 1],
               escala: 'lin', fmt: 'pct1', cor: '#9b59b6', padrao: () => 0 },
  passaBaixa:{ nome: 'Filtro passa-baixa', curto: 'P-baixa', min: 20, max: 20000,
               limites: [20, 20000], escala: 'log', fmt: 'hz', cor: '#d35400',
               escopo: 'ambos', padrao: () => 20000 },
  passaAlta: { nome: 'Filtro passa-alta', curto: 'P-alta', min: 20, max: 20000,
               limites: [20, 20000], escala: 'log', fmt: 'hz', cor: '#c0392b',
               escopo: 'ambos', padrao: () => 20 },
  filtroQ:   { nome: 'Ressonância dos filtros (Q)', curto: 'Q filtr.', min: 0.5, max: 20,
               limites: [0.1, 40], escala: 'log', fmt: 'num', cor: '#e67e22',
               escopo: 'ambos', padrao: () => 0.707 },
  // Equalizador bell (peaking): só entra no som quando há curva.
  eqFreq:    { nome: 'EQ bell: frequência', curto: 'EQ freq.', min: 20, max: 20000,
               limites: [20, 20000], escala: 'log', fmt: 'hz', cor: '#00838f',
               escopo: 'ambos', padrao: () => 1000 },
  eqQ:       { nome: 'EQ bell: Q', curto: 'EQ Q', min: 0.3, max: 20,
               limites: [0.1, 40], escala: 'log', fmt: 'num', cor: '#0097a7',
               escopo: 'ambos', padrao: () => 1 },
  eqGanho:   { nome: 'EQ bell: ganho', curto: 'EQ ganho', min: -24, max: 24,
               limites: [-30, 30], escala: 'lin', fmt: 'db', cor: '#00acc1',
               escopo: 'ambos', padrao: () => 0 },
  // Reverb: envio da camada (pré-delay, brilho) e retorno geral (master).
  reverbPreDelay: { nome: 'Reverb: pré-delay', curto: 'Pré-delay', min: 0, max: 200,
               limites: [0, 500], escala: 'lin', fmt: 'ms', cor: '#7d3c98',
               padrao: () => 0 },
  reverbBrilho:   { nome: 'Reverb: brilho do envio', curto: 'Brilho rev.', min: 200, max: 20000,
               limites: [20, 20000], escala: 'log', fmt: 'hz', cor: '#a569bd',
               padrao: () => 20000 },
  reverbRetorno:  { nome: 'Reverb: retorno', curto: 'Retorno', min: 0, max: 2,
               limites: [0, 4], escala: 'lin', fmt: 'pct1', cor: '#8e44ad',
               escopo: 'master', padrao: () => 1 },
  reverbAmortec:  { nome: 'Reverb: amortecimento', curto: 'Amortec.', min: 200, max: 20000,
               limites: [20, 20000], escala: 'log', fmt: 'hz', cor: '#6c3483',
               escopo: 'master', padrao: () => 20000 },

  // ---- Ritmo (só Nota): passo e duração de cada ataque ----
  'ritmo.andamento': { ritmo: true, objetos: ['nota'], dist: comPasso, nome: 'Andamento', curto: 'BPM',
    min: 30, max: 240, limites: [20, 600], escala: 'log', fmt: 'bpm', cor: '#2c7fb8',
    padrao: c => (c && c.pulso > 0) ? 60 / c.pulso : ((c && c.andamento > 0) ? c.andamento : 120) },
  'ritmo.densidade': { ritmo: true, objetos: ['nota'], dist: comPasso, nome: 'Densidade (ev/pulso)', curto: 'Dens.',
    min: 0.25, max: 8, limites: [0.1, 32], escala: 'log', fmt: 'num', cor: '#41b6c4',
    padrao: c => Math.max(0.1, (c && c.densidadeRitmica) || 1) },
  'ritmo.multDuracao': { ritmo: true, objetos: ['nota'], nome: 'Multiplicador da duração',
    curto: 'Mult. dur.', min: 0.1, max: 10, limites: [0.1, 10], escala: 'log', fmt: 'num',
    cor: '#7fcdbb', padrao: c => (c && c.multiplicadorDuracao) ?? 1 },
  'ritmo.aleatDuracao': { ritmo: true, objetos: ['nota'], nome: 'Aleatoriedade da duração',
    curto: 'Aleat. dur.', min: 0, max: 100, limites: [0, 100], escala: 'lin', fmt: 'pct',
    cor: '#1d91c0', padrao: c => (c && c.aleatoriedadeDuracao) ?? 0 },
  'ritmo.probabilidade': { ritmo: true, objetos: ['nota'], dist: c => modoDist(c) === 'probabilistico',
    nome: 'Probabilidade de ataque', curto: 'Prob.', min: 0, max: 100, limites: [0, 100],
    escala: 'lin', fmt: 'pct', cor: '#225ea8',
    padrao: c => (c && c.distribuicao && Number.isFinite(+c.distribuicao.prob)) ? +c.distribuicao.prob : 50 },

  // ---- FM ----
  'fm.razao':  { timbre: 'fm', chave: 'razao', nome: 'Razão (FM)', curto: 'Razão',
                 min: 0.25, max: 8, limites: [0.01, 32], escala: 'log', fmt: 'num',
                 cor: '#16a085', ima: true, padrao: c => tb(c).razao ?? 2 },
  'fm.indice': { timbre: 'fm', chave: 'indice', nome: 'Índice (FM)', curto: 'Índice',
                 min: 0, max: 20, limites: [0, 100], escala: 'lin', fmt: 'num',
                 cor: '#27ae60', padrao: c => tb(c).indice ?? 3 },
  'fm.referencia': {
    timbre: 'fm', chave: 'referencia', objetos: ['esculpido'],
    nome: c => tb(c).referencia === 'centro' ? 'Centro do espectro (FM)' : 'Portadora (FM)',
    curto: c => tb(c).referencia === 'centro' ? 'Centro' : 'Portad.',
    faixaPoligono: true, limites: [10, 22000], escala: 'log', fmt: 'hz', cor: '#2980b9',
    padrao: c => {
      const { fMin, fMax } = faixaDoPoligono(c);
      return freqConfigurada(tb(c).portadoraAuto, tb(c).portadora, (fMin + fMax) / 2);
    },
  },

  // ---- Aditiva ----
  'aditiva.nHarm': {
    timbre: 'aditiva', chave: 'nHarm', nome: 'Harmônicos (Aditiva)', curto: 'Harm.',
    min: 1, max: c => (c && c.tipoObjeto === 'esculpido') ? 64 : 32,
    limites: c => [1, (c && c.tipoObjeto === 'esculpido') ? 256 : 32],
    escala: 'lin', fmt: 'num1', cor: '#8e44ad', padrao: c => tb(c).nHarm ?? 6 },
  'aditiva.inclinacao': { timbre: 'aditiva', chave: 'inclinacao', nome: 'Inclinação (Aditiva)',
    curto: 'Inclin.', min: 0.1, max: 5, limites: [0, 10], escala: 'lin', fmt: 'num',
    cor: '#9b59b6', padrao: c => tb(c).inclinacao ?? 1.5 },
  'aditiva.fundOrig': { timbre: 'aditiva', chave: 'fundOrig', objetos: ['esculpido'],
    nome: 'Fundamental — original', curto: 'Fund. 1', faixaPoligono: true,
    limites: [10, 22000], escala: 'log', fmt: 'hz', cor: '#2980b9',
    padrao: c => freqConfigurada(tb(c).fundOrigAuto, tb(c).fundOrig, faixaDoPoligono(c).fMin) },
  'aditiva.nivel': { timbre: 'aditiva', chave: 'nivel', objetos: ['esculpido'],
    nome: 'Nível — original', curto: 'Nível 1', min: 0, max: 100, limites: [0, 100],
    escala: 'lin', fmt: 'pct', cor: '#6ab04c', padrao: c => tb(c).nivel ?? 100 },
  'aditiva.nHarmEsp': { timbre: 'aditiva', chave: 'nHarmEsp', objetos: ['esculpido'],
    nome: 'Harmônicos — espelho', curto: 'Harm. 2', min: 1, max: 64, limites: [1, 256],
    escala: 'lin', fmt: 'num1', cor: '#8e44ad', padrao: c => tb(c).nHarmEsp ?? 6 },
  'aditiva.inclinacaoEsp': { timbre: 'aditiva', chave: 'inclinacaoEsp', objetos: ['esculpido'],
    nome: 'Inclinação — espelho', curto: 'Incl. 2', min: 0.1, max: 5, limites: [0, 10],
    escala: 'lin', fmt: 'num', cor: '#9b59b6', padrao: c => tb(c).inclinacaoEsp ?? 1.5 },
  'aditiva.fundEsp': { timbre: 'aditiva', chave: 'fundEsp', objetos: ['esculpido'],
    nome: 'Fundamental — espelho', curto: 'Fund. 2', faixaPoligono: true,
    limites: [10, 22000], escala: 'log', fmt: 'hz', cor: '#2980b9',
    padrao: c => freqConfigurada(tb(c).fundEspAuto, tb(c).fundEsp, faixaDoPoligono(c).fMax) },
  'aditiva.nivelEsp': { timbre: 'aditiva', chave: 'nivelEsp', objetos: ['esculpido'],
    nome: 'Nível — espelho', curto: 'Nível 2', min: 0, max: 100, limites: [0, 100],
    escala: 'lin', fmt: 'pct', cor: '#6ab04c', padrao: c => tb(c).nivelEsp ?? 100 },

  // ---- Granular ----
  'granular.duracaoGraoMs': { timbre: 'granular', chave: 'duracaoGraoMs',
    nome: 'Duração do grão', curto: 'Grão', min: 5, max: 200, limites: [2, 2000],
    escala: 'log', fmt: 'ms', cor: '#b8860b', padrao: c => tb(c).duracaoGraoMs ?? 30 },
  'granular.suavizacaoEnv': { timbre: 'granular', chave: 'suavizacaoEnv',
    nome: 'Suavização do grão', curto: 'Suav.', min: 0, max: 100, limites: [0, 100],
    escala: 'lin', fmt: 'pct', cor: '#a0522d', padrao: c => tb(c).suavizacaoEnv ?? 50 },
  'granular.aleatoriedadeGrao': { timbre: 'granular', chave: 'aleatoriedadeGrao',
    nome: 'Aleatoriedade do grão', curto: 'Aleat.', min: 0, max: 100, limites: [0, 100],
    escala: 'lin', fmt: 'pct', cor: '#cd853f', padrao: c => tb(c).aleatoriedadeGrao ?? 0 },
  'granular.sobreposicao': { timbre: 'granular', chave: 'sobreposicao', objetos: ['nota'],
    nome: 'Sobreposição dos grãos', curto: 'Sobrep.', min: 0, max: 50, limites: [0, 95],
    escala: 'lin', fmt: 'pct', cor: '#d2691e', padrao: c => tb(c).sobreposicao ?? 10 },
  'granular.densidadeGraos': { timbre: 'granular', chave: 'densidadeGraos',
    objetos: ['continuo', 'gliss'], nome: 'Densidade de grãos', curto: 'Dens.',
    min: 1, max: 2000, limites: [0.1, 20000], escala: 'log', fmt: 'num',
    cor: '#daa520', padrao: c => tb(c).densidadeGraos ?? 100 },
  'granular.velocidadePercurso': { timbre: 'granular', chave: 'velocidadePercurso',
    material: 'arquivo', nome: 'Velocidade do percurso', curto: 'Veloc.',
    min: 10, max: 400, limites: [1, 1000], escala: 'log', fmt: 'pct', cor: '#808000',
    padrao: c => tb(c).velocidadePercurso ?? 100 },
  'granular.aleatoriedadePosicao': { timbre: 'granular', chave: 'aleatoriedadePosicao',
    material: 'arquivo', nome: 'Aleatoriedade da posição', curto: 'Pos.',
    min: 0, max: 100, limites: [0, 100], escala: 'lin', fmt: 'pct', cor: '#6b8e23',
    padrao: c => tb(c).aleatoriedadePosicao ?? 0 },

  // ---- Ruído ----
  'ruido.q': { timbre: 'ruido', chave: 'q', objetos: ['nota'], nome: 'Q do filtro (Ruído)',
    curto: 'Q', min: 0.5, max: 30, limites: [0.1, 100], escala: 'log', fmt: 'num',
    cor: '#7f8c8d', padrao: c => tb(c).q ?? 4 },
};

export const GERAIS = ['dinamica', 'panorama', 'reverb', 'passaBaixa', 'passaAlta', 'filtroQ',
                       'eqFreq', 'eqQ', 'eqGanho',
                       'reverbPreDelay', 'reverbBrilho', 'reverbRetorno', 'reverbAmortec'];
/** Faixas mostradas no master quando ele ainda não tem escolha própria. */
export const FAIXAS_MASTER = ['dinamica', 'passaBaixa', 'reverbRetorno'];

const valorDe = (x, cam) => (typeof x === 'function' ? x(cam) : x);

/** Parâmetros do grupo Ritmo (andamento, densidade, duração). */
export const RITMO = Object.keys(PARAMETROS).filter(id => PARAMETROS[id].ritmo);

export function ehParametro(id) { return Object.prototype.hasOwnProperty.call(PARAMETROS, id); }

/** O parâmetro existe para o timbre e o tipo de objeto atuais da camada? */
export function aplicavel(id, cam) {
  const d = PARAMETROS[id];
  if (!d) return false;
  if (cam && cam.ehMaster) return d.escopo === 'ambos' || d.escopo === 'master';
  if (d.escopo === 'master') return false;
  if (d.dist && !d.dist(cam)) return false;
  if (!d.timbre) return !d.objetos || !!(cam && d.objetos.includes(cam.tipoObjeto));
  const t = tb(cam);
  if (t.tipo !== d.timbre) return false;
  if (d.objetos && !d.objetos.includes(cam.tipoObjeto)) return false;
  if (d.material && t.material !== d.material) return false;
  return true;
}

export function parametrosDisponiveis(cam) {
  return Object.keys(PARAMETROS).filter(id => aplicavel(id, cam));
}

export function nomeParametro(id, cam) {
  const d = PARAMETROS[id]; return d ? valorDe(d.nome, cam) : id;
}
export function curtoParametro(id, cam) {
  const d = PARAMETROS[id]; return d ? valorDe(d.curto, cam) : id;
}
export function corParametro(id) { return (PARAMETROS[id] && PARAMETROS[id].cor) || '#666'; }
export function padraoParametro(id, cam) {
  const d = PARAMETROS[id]; return d ? d.padrao(cam) : 0;
}
export function limitesParametro(id, cam) {
  const d = PARAMETROS[id]; return d ? valorDe(d.limites, cam) : [0, 1];
}

/** Escala atual da faixa: padrão do catálogo + ajuste da camada. */
export function escalaDe(cam, id) {
  const d = PARAMETROS[id] || PARAMETROS.dinamica;
  let min = valorDe(d.min, cam), max = valorDe(d.max, cam);
  if (d.faixaPoligono) {
    const { fMin, fMax } = faixaDoPoligono(cam);
    min = fMin; max = fMax;
    if (max / min < 1.06) { min /= 1.5; max *= 1.5; }  // polígono quase plano
  }
  const aj = cam && cam.escalas && cam.escalas[id];
  if (aj) {
    if (Number.isFinite(aj.min)) min = aj.min;
    if (Number.isFinite(aj.max)) max = aj.max;
  }
  return { min, max, escala: d.escala, ima: !!(d.ima && aj && aj.ima) };
}

export function normalizar(v, esc) {
  if (esc.escala === 'log') {
    const a = Math.log(esc.min), b = Math.log(esc.max);
    return b > a ? (Math.log(Math.max(1e-9, v)) - a) / (b - a) : 0.5;
  }
  return esc.max > esc.min ? (v - esc.min) / (esc.max - esc.min) : 0.5;
}
export function desnormalizar(u, esc) {
  if (esc.escala === 'log') return Math.exp(Math.log(esc.min) + u * (Math.log(esc.max) - Math.log(esc.min)));
  return esc.min + u * (esc.max - esc.min);
}

/** Pontos ordenados; log = interpolação geométrica. Antes do primeiro
 *  ponto e depois do último, vale o valor da extremidade. */
export function curvaEm(pts, t, log = false) {
  const n = pts.length;
  if (t <= pts[0].t) return pts[0].v;
  if (t >= pts[n - 1].t) return pts[n - 1].v;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m].t <= t) lo = m; else hi = m; }
  const a = pts[lo], b = pts[hi];
  const u = (t - a.t) / Math.max(1e-9, b.t - a.t);
  const k = a.curva === 'suave' ? 0.5 - 0.5 * Math.cos(Math.PI * u) : u;
  if (log && a.v > 0 && b.v > 0) return Math.exp(Math.log(a.v) + (Math.log(b.v) - Math.log(a.v)) * k);
  return a.v + (b.v - a.v) * k;
}

/** Valor do parâmetro da camada no instante t. */
export function valorParametro(cam, id, t) {
  const pts = cam && cam.automacoes && cam.automacoes[id];
  if (!pts || !pts.length || curvaDesligada(cam, id)) return padraoParametro(id, cam);
  const arr = pts.slice().sort((a, b) => a.t - b.t);
  return curvaEm(arr, t, (PARAMETROS[id] || {}).escala === 'log');
}

/** A curva tem pontos (ligada ou não). */
export function temPontos(cam, id) {
  const pts = cam && cam.automacoes && cam.automacoes[id];
  return !!(pts && pts.length);
}
/** Curva desligada: fica guardada, mas o som usa o valor do painel. */
export function curvaDesligada(cam, id) {
  const aj = cam && cam.escalas && cam.escalas[id];
  return !!(aj && aj.desligada);
}
/** A curva age no som: tem pontos e está ligada. */
export function temCurva(cam, id) {
  return temPontos(cam, id) && !curvaDesligada(cam, id);
}

/** Curvas de timbre ativas, por chave do timbre: { chave: {pts, log} }.
 *  null quando não há nenhuma (o som é calculado como antes). */
export function autoTimbre(cam) {
  let out = null;
  for (const id of Object.keys(PARAMETROS)) {
    const d = PARAMETROS[id];
    if (!d.timbre || !aplicavel(id, cam) || !temCurva(cam, id)) continue;
    const [lo, hi] = valorDe(d.limites, cam);
    const pts = cam.automacoes[id].slice().sort((a, b) => a.t - b.t)
      .map(p => ({ t: p.t, v: Math.min(hi, Math.max(lo, p.v)), curva: p.curva }));
    (out = out || {})[d.chave] = { pts, log: d.escala === 'log' };
  }
  return out;
}

/** Função do tempo para uma chave de timbre (constante sem curva). */
export function funcaoTimbre(auto, chave, padrao) {
  const c = auto && auto[chave];
  if (!c) return () => padrao;
  return (t) => curvaEm(c.pts, t, c.log);
}

// ------------------------------------------------------------
// Ímã da razão da FM: razões simples p/q (q ≤ 4)
// ------------------------------------------------------------
export const RAZOES_SIMPLES = (() => {
  const s = new Set();
  for (let q = 1; q <= 4; q++) for (let p = 1; p <= 32 * q; p++) s.add(Math.round(p / q * 1e6) / 1e6);
  return [...s].sort((a, b) => a - b);
})();
export function imaRazao(v) {
  let melhor = v, dist = Infinity;
  for (const r of RAZOES_SIMPLES) {
    const d = Math.abs(Math.log(r / v));
    if (d < dist) { dist = d; melhor = r; }
  }
  return melhor;
}
export function nomeRazao(v) {
  for (let q = 1; q <= 4; q++) {
    const p = Math.round(v * q);
    if (Math.abs(p / q - v) < 1e-6) return q === 1 ? String(p) : `${p}/${q}`;
  }
  return v.toFixed(3);
}

// ------------------------------------------------------------
// Formatação
// ------------------------------------------------------------
/** Valor do ponto como texto editável, na unidade mostrada na faixa
 *  (% para pct1, −100..100 para o panorama). */
export function textoEditavelParametro(id, v) {
  const d = PARAMETROS[id];
  const fmt = d ? d.fmt : 'num';
  const limpo = (x, casas) => String(+x.toFixed(casas));
  switch (fmt) {
    case 'pct1': return limpo(v * 100, 1);
    case 'pan':  return limpo((v * 2 - 1) * 100, 1);
    case 'hz':   return limpo(v, 2);
    case 'ms':   return limpo(v, 2);
    case 'pct':  return limpo(v, 2);
    default:     return limpo(v, 4);
  }
}
/** Unidade mostrada ao lado do campo de edição. */
export function unidadeParametro(id) {
  const fmt = PARAMETROS[id] ? PARAMETROS[id].fmt : 'num';
  return { pct1: '%', pct: '%', pan: 'L− / R+', hz: 'Hz', ms: 'ms', db: 'dB', bpm: 'BPM' }[fmt] || '';
}
/** Inverso de textoEditavelParametro. Aceita vírgula decimal, unidade
 *  digitada (%, Hz, kHz, k, ms) e, no panorama, L30 / R30 / centro.
 *  Devolve NaN se o texto não for um número. */
export function lerParametro(id, texto) {
  const fmt = PARAMETROS[id] ? PARAMETROS[id].fmt : 'num';
  let s = String(texto).trim().toLowerCase().replace(',', '.').replace(/\s+/g, '');
  if (fmt === 'pan') {
    if (s === 'c' || s === 'centro' || s === 'center') return 0.5;
    let sinal = 1;
    if (s.startsWith('l') || s.startsWith('e')) { sinal = -1; s = s.slice(1); }
    else if (s.startsWith('r') || s.startsWith('d')) { s = s.slice(1); }
    const n = Number(s.replace('%', ''));
    if (!isFinite(n) || s === '') return NaN;
    const p = Math.max(-1, Math.min(1, sinal * n / 100));
    return (p + 1) / 2;
  }
  let mult = 1;
  if (fmt === 'hz') {
    if (s.endsWith('khz')) { mult = 1000; s = s.slice(0, -3); }
    else if (s.endsWith('hz')) s = s.slice(0, -2);
    else if (s.endsWith('k')) { mult = 1000; s = s.slice(0, -1); }
  } else if (fmt === 'ms') {
    if (s.endsWith('ms')) s = s.slice(0, -2);
  } else if (fmt === 'db') {
    if (s.endsWith('db')) s = s.slice(0, -2);
  } else if (fmt === 'bpm') {
    if (s.endsWith('bpm')) s = s.slice(0, -3);
  } else if (fmt === 'pct' || fmt === 'pct1') {
    if (s.endsWith('%')) s = s.slice(0, -1);
    if (fmt === 'pct1') mult = 0.01;
  }
  if (s === '') return NaN;
  const n = Number(s);
  return isFinite(n) ? n * mult : NaN;
}

export function formatarParametro(id, v) {
  const d = PARAMETROS[id]; if (!d) return v.toFixed(2);
  switch (d.fmt) {
    case 'pct1': return `${(v * 100).toFixed(0)}%`;
    case 'pct':  return `${v.toFixed(v < 10 ? 1 : 0)}%`;
    case 'pan': {
      const p = v * 2 - 1;
      if (Math.abs(p) < 0.02) return 'centro';
      return p < 0 ? `L${Math.round(-p * 100)}` : `R${Math.round(p * 100)}`;
    }
    case 'hz':   return v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${v.toFixed(1)} Hz`;
    case 'ms':   return `${v.toFixed(1)} ms`;
    case 'db':   return `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
    case 'num1': return v.toFixed(1);
    case 'bpm':  return `${v.toFixed(v < 100 ? 1 : 0)} BPM`;
    default:     return v >= 100 ? v.toFixed(0) : v.toFixed(2);
  }
}
