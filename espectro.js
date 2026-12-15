// ============================================================
// espectro.js — Anatomia espectral das camadas (para o desenho)
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================
//
// O preenchimento dos polígonos é um "espectrograma esquemático": cada
// componente que vai soar vira um traço no plano tempo × log-frequência.
// Nada é analisado no áudio: os parciais vêm do próprio modelo (eventos,
// timbre e as curvas de timbre), pelas mesmas funções da síntese. Só a
// anatomia: a opacidade de um traço segue a amplitude relativa do parcial
// no timbre, sem dinâmica, envelope ou filtros.
//
// Resultado de anatomiaCamada (l = log2 da frequência):
//   linhas:  [t0, l0, t1, l1, a, ...]      parciais (senoidal, aditiva, FM)
//   tracos:  idem, desenhados tracejados    grãos (granular)
//   bandas:  [t0, l0, t1, l1, a, larg, …]   ruído filtrado (larg em oitavas)
//   pontos:  [t, l, a, ...]                 grãos da massa granular
//   area:    true                           ruído que preenche a área
//   recorte: 'dentro' (o som não sai do polígono: massa e esculpido) ou
//            'livre' (harmônicos acima do polígono soam: nota, glissando)
//
// Módulo puro: sem DOM.
// ============================================================

import { gerarEventosCamada } from './audio.js';
import { aplicarRelacoes } from './relations.js';
import { funcaoTimbre } from './automacao.js';
import {
  besselTodos, poligonoLog, intervalosEmTempo, intervalosEmAltura,
  alturaNaProporcao, gradeDeAlturas, listarParciais, parciaisEsculpido,
  portadoraEsculpido,
} from './continuo.js';

const SR = 44100;
const A_MIN = 0.03;              // amplitude relativa mínima (≈ −30 dB)
const L_TETO = Math.log2(20000);
const L_PISO = Math.log2(20);    // bandas da FM rebatidas perto de 0 Hz
const SALTO_OITAVAS = 0.25;      // mesmo critério da síntese do glissando
const MAX_SEGMENTOS = 60000;     // por camada (orçamento do desenho)

// ------------------------------------------------------------
// Eventos de todas as camadas (inclusive as mudas), com relações
// ------------------------------------------------------------
export function eventosParaDesenho(projeto) {
  const eventos = new Map(), porId = new Map();
  for (const cam of projeto.camadas) {
    porId.set(cam.id, cam);
    if (cam.vertices.length < 3) continue;
    const c = cam.mudo ? { ...cam, mudo: false } : cam;
    eventos.set(cam.id, gerarEventosCamada(c, projeto.duracaoTotal));
  }
  const rels = (projeto.relacoes || []).filter(r =>
    eventos.has(r.camadaReferencia) && r.camadasDependentes.some(id => eventos.has(id)));
  if (rels.length) {
    try { aplicarRelacoes(eventos, rels, porId); } catch (_) { /* desenho sem relações */ }
  }
  return eventos;
}

// ------------------------------------------------------------
// Moldes espectrais (pico = 1)
// ------------------------------------------------------------
// Cada componente tem uma chave k estável no tempo (o harmônico h, a
// banda k da FM), para que, com curvas de timbre, o mesmo componente seja
// ligado de um instante ao seguinte por um traço contínuo (inclinado
// quando a frequência muda) em vez de degraus. d = deslocamento em
// oitavas (log2 do fator) ou, no esculpido, log2 da frequência.
const pesoHarm = (h, nH) => Math.max(0, Math.min(1, nH - (h - 1)));

function normalizar(lista) {
  let max = 0;
  for (const p of lista) max = Math.max(max, p.a);
  if (!(max > 0)) return [];
  return lista.map(p => ({ k: p.k, d: p.d, a: p.a / max })).filter(p => p.a >= A_MIN);
}

/** Bandas da FM sem somar as coincidentes: fc·|1 + k·razão|, |J_k(β)|. */
function bandasFM(razaoBruta, indice) {
  const razao = razaoBruta > 0 ? razaoBruta : 2;
  const beta = Math.max(0, indice) / razao;
  const kMax = Math.min(400, Math.ceil(beta) + 8);
  const J = besselTodos(kMax, beta);
  const out = [];
  for (let k = -kMax; k <= kMax; k++) {
    const r = Math.abs(1 + k * razao);
    if (r < 1e-9) continue;
    out.push({ k, r, a: Math.abs(J[Math.abs(k)]) });
  }
  return out;
}

/** Parciais da nota, do glissando e da massa (relativos à fundamental). */
export function molde(timbre) {
  if (timbre.tipo === 'aditiva') {
    const nH = Math.max(1, Math.min(32, timbre.nHarm ?? 6));
    const incl = timbre.inclinacao ?? 1.5;
    const out = [];
    for (let h = 1; h <= Math.ceil(nH - 1e-9); h++) {
      out.push({ k: h, d: Math.log2(h), a: pesoHarm(h, nH) / Math.pow(h, incl) });
    }
    return normalizar(out);
  }
  if (timbre.tipo === 'fm') {
    return normalizar(bandasFM(timbre.razao ?? 2, timbre.indice ?? 3)
      .map(b => ({ k: b.k, d: Math.log2(b.r), a: b.a })));
  }
  return [{ k: 1, d: 0, a: 1 }];
}

/** Componentes do som base do esculpido (d = log2 da frequência). */
function componentesEsculpido(t, fMin, fMax) {
  const fTeto = SR * 0.49, out = [];
  const conf = (auto, manual, padrao) => (auto === false && manual > 0) ? manual : padrao;
  if (t.tipo === 'fm') {
    const fc = portadoraEsculpido(t, conf(t.portadoraAuto, t.portadora, (fMin + fMax) / 2), SR);
    for (const b of bandasFM(t.razao ?? 2, t.indice ?? 3)) {
      const f = fc * b.r;
      if (f >= 20 && f <= fTeto) out.push({ k: b.k, d: Math.log2(f), a: b.a });
    }
    return normalizar(out);
  }
  const nivel = (v) => Math.max(0, Math.min(100, v ?? 100)) / 100;
  const espelho = t.espelho === true;
  const original = t.original !== false || !espelho;
  const f1 = conf(t.fundOrigAuto, t.fundOrig, fMin), f2 = conf(t.fundEspAuto, t.fundEsp, fMax);
  if (original) {
    const nH = Math.max(1, Math.min(256, t.nHarm ?? 6)), incl = t.inclinacao ?? 1.5, g = nivel(t.nivel);
    for (let h = 1; h <= Math.ceil(nH - 1e-9); h++) {
      const f = f1 * h;
      if (f > fTeto) break;
      out.push({ k: 'o' + h, d: Math.log2(f), a: g * pesoHarm(h, nH) / Math.pow(h, incl) });
    }
  }
  if (espelho) {
    const nH = Math.max(1, Math.min(256, t.nHarmEsp ?? 6)), incl = t.inclinacaoEsp ?? 1.5, g = nivel(t.nivelEsp);
    for (let h = 1; h <= Math.ceil(nH - 1e-9); h++) {
      const f = t.tipoEspelho === 'hz' ? f2 - (h - 1) * f1 : f2 / h;
      if (f < 20) break;
      if (f > fTeto) continue;
      out.push({ k: 'e' + h, d: Math.log2(f), a: g * pesoHarm(h, nH) / Math.pow(h, incl) });
    }
  }
  return normalizar(out);
}

/** Liga os componentes de dois instantes: cb(d0, d1, a) por chave. Um
 *  componente presente só num dos lados fica na mesma altura. */
function ligar(m0, m1, cb) {
  if (m0 === m1) { for (const p of m0) cb(p.d, p.d, p.a); return; }
  const em1 = new Map();
  for (const q of m1) em1.set(q.k, q);
  for (const p of m0) {
    const q = em1.get(p.k);
    if (q) { cb(p.d, q.d, Math.max(p.a, q.a)); em1.delete(p.k); }
    else cb(p.d, p.d, p.a);
  }
  for (const q of em1.values()) cb(q.d, q.d, q.a);
}

/** Timbre com os valores das curvas no instante t. */
function timbreEm(timbre, auto, t) {
  if (!auto) return timbre;
  const o = { ...timbre };
  for (const k of Object.keys(auto)) {
    const v = funcaoTimbre(auto, k, timbre[k])(t);
    if (k === 'referencia') { o.portadoraAuto = false; o.portadora = v; }
    else if (k === 'fundOrig') { o.fundOrigAuto = false; o.fundOrig = v; }
    else if (k === 'fundEsp') { o.fundEspAuto = false; o.fundEsp = v; }
    else o[k] = v;
  }
  return o;
}

// Cache dos moldes: com curvas, valores repetidos são comuns.
const _moldes = new Map();
function moldeCache(timbre) {
  const chave = JSON.stringify(timbre);
  let m = _moldes.get(chave);
  if (!m) {
    m = molde(timbre);
    if (_moldes.size > 5000) _moldes.clear();
    _moldes.set(chave, m);
  }
  return m;
}

const dentro = (ints, l) => ints.some(([a, b]) => l >= a && l <= b);

function novo(recorte) {
  return { linhas: [], tracos: [], bandas: [], pontos: [], area: false, recorte };
}

// ------------------------------------------------------------
// Anatomia de uma camada
// ------------------------------------------------------------
export function anatomiaCamada(cam, evs) {
  if (!cam || cam.vertices.length < 3) return null;
  if (cam.tipoObjeto === 'nota') return anatomiaNota(evs || []);
  const ev = (evs || []).find(e => e._cont);
  if (!ev) return null;
  const desc = ev._cont;
  if (desc.modo === 'gliss') return anatomiaGliss(desc);
  if (desc.modo === 'esculpido') return anatomiaEsculpido(desc);
  return anatomiaMassa(desc);
}

// ------------------------------------------------------------
// Nota: silhuetas com o envelope de amplitude
// ------------------------------------------------------------
// Cada parcial de cada ataque vira uma silhueta simétrica em torno da
// sua altura, com a espessura seguindo o envelope do ataque (o mesmo
// cálculo de agendarEnvelope em audio.js: rampas exponenciais entre o
// piso e o pico; A, D, S e R em % da duração).
const PISO_ENV = 1e-4;
const AMOSTRAS_RAMPA = 6;

/** Envelope do ataque: pares (u, g), u = 0..1 da duração, g = 0..1. */
export function amostrasEnvelope(env, dur) {
  const e = env || { a: 5, d: 10, s: 70, r: 15, nivelSustain: 0.7 };
  const A = Math.max(0.002, Math.max(0, (e.a || 0) / 100) * dur);
  const D = Math.max(0, (e.d || 0) / 100) * dur;
  const R = Math.max(0.002, Math.max(0, (e.r || 0) / 100) * dur);
  let ta = A, tr = dur - R;
  if (tr < ta) { ta = tr = dur / 2; }
  const td = Math.min(tr, ta + D);
  const ts = Math.max(td, tr);
  const sus = Math.max(PISO_ENV, e.nivelSustain != null ? e.nivelSustain : 0.7);
  const pts = [0, PISO_ENV];
  const rampa = (t0, g0, t1, g1) => {
    if (!(t1 > t0)) return;
    for (let k = 1; k <= AMOSTRAS_RAMPA; k++) {
      const x = k / AMOSTRAS_RAMPA;
      pts.push((t0 + (t1 - t0) * x) / dur, g0 * Math.pow(g1 / g0, x));
    }
  };
  rampa(0, PISO_ENV, ta, 1);
  rampa(ta, 1, td, sus);
  // Sem decaimento, a síntese segura o pico até o sustain começar.
  if (ts > td) { if (td <= ta) pts.push(ts / dur, 1); pts.push(ts / dur, sus); }
  rampa(ts, ts > ta ? sus : 1, dur, PISO_ENV);
  return pts;
}

function anatomiaNota(evs) {
  const out = novo('livre');
  out.silhuetas = [];   // [t0, l0, t1, l1, a, meiaLargura(oitavas), iEnvelope, ...]
  out.envelopes = [];   // { t0, dur, pts }
  let total = 0;
  for (const ev of evs) {
    if (ev._ativo === false || !(ev.f > 0) || !(ev.dur > 0)) continue;
    if (total > MAX_SEGMENTOS) break;
    const timbre = ev.timbre || { tipo: 'sine' };
    const l = Math.log2(ev.f), t0 = ev.t, t1 = ev.t + ev.dur;
    const iEnv = out.envelopes.length;
    out.envelopes.push({ t0, dur: ev.dur, pts: amostrasEnvelope(ev.env, ev.dur) });
    // As curvas de timbre estão no tempo da partitura (tMusica).
    const tm = (ev.tMusica != null ? ev.tMusica : ev.t) - ev.t;
    if (timbre.tipo === 'ruido') {
      const Q = Math.max(0.1, funcaoTimbre(ev.auto, 'q', timbre.q || 4)(t0 + tm));
      out.silhuetas.push(t0, l, t1, l + Math.log2(1.05), 1, Math.max(1 / 24, 1.44 / Q) / 2, iEnv);
      total++;
    } else if (timbre.tipo === 'granular') {
      out.silhuetas.push(t0, l, t1, l, 1, 0, iEnv);
      total++;
    } else {
      const auto = ev.auto && Object.keys(ev.auto).length ? ev.auto : null;
      const n = auto ? Math.max(1, Math.min(40, Math.ceil(ev.dur / 0.1))) : 1;
      const mEm = (i) => auto ? moldeCache(timbreEm(timbre, auto, t0 + ev.dur * i / n + tm)) : moldeCache(timbre);
      let m0 = mEm(0);
      for (let i = 0; i < n; i++) {
        const ta = t0 + ev.dur * i / n, tb = t0 + ev.dur * (i + 1) / n;
        const m1 = mEm(i + 1);
        ligar(m0, m1, (d0, d1, a) => {
          if (l + Math.min(d0, d1) > L_TETO || l + Math.min(d0, d1) < L_PISO) return;
          out.silhuetas.push(ta, l + d0, tb, l + d1, a, 0, iEnv);
          total++;
        });
        m0 = m1;
      }
    }
  }
  return out;
}

/** Quadros no tempo: ~1 a cada 50 ms, no máximo `teto` (o espectro
 *  recalculado por quadro, com curvas de timbre, é o que mais custa). */
function quadrosDe(t0, t1, porQuadro, teto = 300) {
  const ideal = Math.ceil((t1 - t0) / 0.05);
  return Math.max(12, Math.min(teto, ideal, Math.floor(MAX_SEGMENTOS / Math.max(1, porQuadro))));
}

function anatomiaGliss(desc) {
  const out = novo('livre');
  const { t0, t1, timbre, auto } = desc;
  if (!(t1 > t0)) return out;
  const poly = poligonoLog(desc.vertices);
  const N = Math.max(2, Math.min(100, Math.round(desc.nGliss ?? 24)));
  const tipo = timbre.tipo;
  const parciais = (tipo === 'ruido' || tipo === 'granular') ? 1
    : Math.max(moldeCache(timbre).length, auto ? 8 : 1);
  const K = quadrosDe(t0, t1, N * parciais, auto ? 150 : 300);
  const eps = 1e-6;
  const ts = [], L = [];
  for (let k = 0; k <= K; k++) {
    const t = Math.min(t1 - eps, Math.max(t0 + eps, t0 + (t1 - t0) * k / K));
    ts.push(t);
    const ints = intervalosEmTempo(poly, t);
    const linha = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const l = alturaNaProporcao(ints, i / (N - 1));
      linha[i] = l == null ? NaN : l;
    }
    L.push(linha);
  }
  const larg = Math.max(0.1, timbre.larguraBandaSt ?? 1) / 12;
  const comParciais = tipo !== 'ruido' && tipo !== 'granular';
  const mEm = (k) => comParciais ? moldeCache(timbreEm(timbre, auto, ts[k])) : null;
  let m1 = mEm(0);
  for (let k = 0; k < K; k++) {
    const m0 = m1;
    m1 = mEm(k + 1);
    for (let i = 0; i < N; i++) {
      const la = L[k][i], lb = L[k + 1][i];
      if (!isFinite(la) || !isFinite(lb) || Math.abs(lb - la) > SALTO_OITAVAS) continue;
      if (tipo === 'ruido') out.bandas.push(ts[k], la, ts[k + 1], lb, 1, larg);
      else if (tipo === 'granular') out.tracos.push(ts[k], la, ts[k + 1], lb, 1);
      else {
        ligar(m0, m1, (d0, d1, a) => {
          if (la + d0 > L_TETO || Math.min(la + d0, lb + d1) < L_PISO) return;
          out.linhas.push(ts[k], la + d0, ts[k + 1], lb + d1, a);
        });
      }
    }
  }
  return out;
}

function anatomiaMassa(desc) {
  const out = novo('dentro');
  const { t0, t1, timbre, auto } = desc;
  if (!(t1 > t0)) return out;
  const poly = poligonoLog(desc.vertices);
  const ls = poly.map(p => p.l);
  const lMin = Math.min(...ls), lMax = Math.max(...ls);
  if (timbre.tipo === 'ruido') { out.area = true; return out; }
  if (timbre.tipo === 'granular') {
    // Grãos espalhados pela área, com semente fixa (o desenho não pisca).
    let s = (desc.semente >>> 0) || 1;
    const r = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    const n = Math.max(150, Math.min(4000, Math.round((t1 - t0) * (lMax - lMin) * 60)));
    for (let tent = 0, achados = 0; achados < n && tent < n * 8; tent++) {
      const t = t0 + r() * (t1 - t0), l = lMin + r() * (lMax - lMin);
      if (dentro(intervalosEmTempo(poly, t), l)) { out.pontos.push(t, l, 1); achados++; }
    }
    return out;
  }
  const automatizado = !!auto && ['razao', 'indice', 'nHarm', 'inclinacao'].some(k => auto[k]);
  if (!automatizado) {
    // Os mesmos trechos que a síntese usa: voz e parcial dentro da área.
    const lista = listarParciais(desc, SR, poly, lMin, lMax);
    let max = 0;
    for (const p of lista) max = Math.max(max, p.a);
    for (const p of lista) {
      const a = max > 0 ? p.a / max : 0;
      if (a < A_MIN) continue;
      const l = Math.log2(p.f);
      for (const [a0, b0] of p.segs) out.linhas.push(a0, l, b0, l, a);
      if (out.linhas.length > MAX_SEGMENTOS * 5) break;
    }
    return out;
  }
  const vozes = gradeDeAlturas(desc.quant, Math.pow(2, lMin), Math.min(Math.pow(2, lMax), SR * 0.49))
    .map(f => Math.log2(f));
  const K = quadrosDe(t0, t1, vozes.length * 8, 150);
  let m1 = moldeCache(timbreEm(timbre, auto, t0));
  for (let k = 0; k < K; k++) {
    const ta = t0 + (t1 - t0) * k / K, tb = t0 + (t1 - t0) * (k + 1) / K;
    const m0 = m1;
    m1 = moldeCache(timbreEm(timbre, auto, tb));
    const ints = intervalosEmTempo(poly, (ta + tb) / 2);
    if (!ints.length) continue;
    for (const lV of vozes) {
      if (!dentro(ints, lV)) continue;
      ligar(m0, m1, (d0, d1, a) => {
        const la = lV + d0, lb = lV + d1;
        if (Math.max(la, lb) <= lMax && dentro(ints, (la + lb) / 2)) out.linhas.push(ta, la, tb, lb, a);
      });
    }
  }
  return out;
}

function anatomiaEsculpido(desc) {
  const out = novo('dentro');
  const { t0, t1, timbre, auto } = desc;
  if (!(t1 > t0)) return out;
  const poly = poligonoLog(desc.vertices);
  const fs = desc.vertices.map(v => v.f).filter(f => f > 0);
  const fMin = Math.min(...fs), fMax = Math.max(...fs);
  const norm = (lista) => {
    let max = 0;
    for (const p of lista) max = Math.max(max, p.a);
    return max > 0 ? lista.map(p => ({ l: Math.log2(p.f), a: p.a / max })).filter(p => p.a >= A_MIN) : [];
  };
  const chaves = timbre.tipo === 'fm' ? ['razao', 'indice', 'referencia']
    : ['nHarm', 'inclinacao', 'nivel', 'fundOrig', 'nHarmEsp', 'inclinacaoEsp', 'nivelEsp', 'fundEsp'];
  const automatizado = !!auto && chaves.some(k => auto[k]);
  if (!automatizado) {
    // Cada parcial soa nos trechos em que está dentro do polígono.
    for (const p of norm(parciaisEsculpido(timbre, fMin, fMax, SR))) {
      for (const [a, b] of intervalosEmAltura(poly, p.l)) {
        const ia = Math.max(a, t0), ib = Math.min(b, t1);
        if (ib > ia) out.linhas.push(ia, p.l, ib, p.l, p.a);
      }
    }
    return out;
  }
  // O desenho é recortado pelo polígono, que é a própria máscara.
  const K = quadrosDe(t0, t1, 40, 120);
  const cEm = (t) => componentesEsculpido(timbreEm(timbre, auto, t), fMin, fMax);
  let c1 = cEm(t0);
  for (let k = 0; k < K; k++) {
    const ta = t0 + (t1 - t0) * k / K, tb = t0 + (t1 - t0) * (k + 1) / K;
    const c0 = c1;
    c1 = cEm(tb);
    if (!intervalosEmTempo(poly, (ta + tb) / 2).length) continue;
    ligar(c0, c1, (la, lb, a) => out.linhas.push(ta, la, tb, lb, a));
  }
  return out;
}
