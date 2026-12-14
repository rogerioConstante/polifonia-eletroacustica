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
  espectroFM, poligonoLog, intervalosEmTempo, intervalosEmAltura,
  alturaNaProporcao, gradeDeAlturas, listarParciais, parciaisEsculpido,
} from './continuo.js';

const SR = 44100;
const A_MIN = 0.03;              // amplitude relativa mínima (≈ −30 dB)
const L_TETO = Math.log2(20000);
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
// Moldes espectrais (relativos à fundamental, pico = 1)
// ------------------------------------------------------------
const pesoHarm = (h, nH) => Math.max(0, Math.min(1, nH - (h - 1)));

function normalizar(lista) {
  let max = 0;
  for (const p of lista) max = Math.max(max, p.a);
  if (!(max > 0)) return [];
  return lista.map(p => ({ r: p.r, a: p.a / max })).filter(p => p.a >= A_MIN);
}

/** Parciais da nota, do glissando e da massa (fatores r de frequência). */
export function molde(timbre) {
  if (timbre.tipo === 'aditiva') {
    const nH = Math.max(1, Math.min(32, timbre.nHarm ?? 6));
    const incl = timbre.inclinacao ?? 1.5;
    const out = [];
    for (let h = 1; h <= Math.ceil(nH - 1e-9); h++) {
      out.push({ r: h, a: pesoHarm(h, nH) / Math.pow(h, incl) });
    }
    return normalizar(out);
  }
  if (timbre.tipo === 'fm') return normalizar(espectroFM(timbre.razao ?? 2, timbre.indice ?? 3));
  return [{ r: 1, a: 1 }];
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

function anatomiaNota(evs) {
  const out = novo('livre');
  let total = 0;
  for (const ev of evs) {
    if (ev._ativo === false || !(ev.f > 0) || !(ev.dur > 0)) continue;
    if (total > MAX_SEGMENTOS) break;
    const timbre = ev.timbre || { tipo: 'sine' };
    const l = Math.log2(ev.f), t0 = ev.t, t1 = ev.t + ev.dur;
    // As curvas de timbre estão no tempo da partitura (tMusica).
    const tm = (ev.tMusica != null ? ev.tMusica : ev.t) - ev.t;
    if (timbre.tipo === 'ruido') {
      const Q = Math.max(0.1, funcaoTimbre(ev.auto, 'q', timbre.q || 4)(t0 + tm));
      out.bandas.push(t0, l, t1, l + Math.log2(1.05), 1, Math.max(1 / 24, 1.44 / Q));
      total++;
    } else if (timbre.tipo === 'granular') {
      out.tracos.push(t0, l, t1, l, 1);
      total++;
    } else {
      const auto = ev.auto && Object.keys(ev.auto).length ? ev.auto : null;
      const n = auto ? Math.max(1, Math.min(40, Math.ceil(ev.dur / 0.1))) : 1;
      for (let i = 0; i < n; i++) {
        const ta = t0 + ev.dur * i / n, tb = t0 + ev.dur * (i + 1) / n;
        const m = auto ? moldeCache(timbreEm(timbre, auto, (ta + tb) / 2 + tm)) : moldeCache(timbre);
        for (const p of m) {
          const lp = l + Math.log2(p.r);
          if (lp > L_TETO) continue;
          out.linhas.push(ta, lp, tb, lp, p.a);
          total++;
        }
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
  for (let k = 0; k < K; k++) {
    const m = (tipo === 'ruido' || tipo === 'granular') ? null
      : moldeCache(timbreEm(timbre, auto, (ts[k] + ts[k + 1]) / 2));
    for (let i = 0; i < N; i++) {
      const la = L[k][i], lb = L[k + 1][i];
      if (!isFinite(la) || !isFinite(lb) || Math.abs(lb - la) > SALTO_OITAVAS) continue;
      if (tipo === 'ruido') out.bandas.push(ts[k], la, ts[k + 1], lb, 1, larg);
      else if (tipo === 'granular') out.tracos.push(ts[k], la, ts[k + 1], lb, 1);
      else {
        for (const p of m) {
          const d = Math.log2(p.r);
          if (la + d > L_TETO) continue;
          out.linhas.push(ts[k], la + d, ts[k + 1], lb + d, p.a);
        }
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
  for (let k = 0; k < K; k++) {
    const ta = t0 + (t1 - t0) * k / K, tb = t0 + (t1 - t0) * (k + 1) / K;
    const tm = (ta + tb) / 2;
    const ints = intervalosEmTempo(poly, tm);
    if (!ints.length) continue;
    const m = moldeCache(timbreEm(timbre, auto, tm));
    for (const lV of vozes) {
      if (!dentro(ints, lV)) continue;
      for (const p of m) {
        const l = lV + Math.log2(p.r);
        if (l <= lMax && dentro(ints, l)) out.linhas.push(ta, l, tb, l, p.a);
      }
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
  const K = quadrosDe(t0, t1, 40, 120);
  for (let k = 0; k < K; k++) {
    const ta = t0 + (t1 - t0) * k / K, tb = t0 + (t1 - t0) * (k + 1) / K;
    const tm = (ta + tb) / 2;
    const ints = intervalosEmTempo(poly, tm);
    if (!ints.length) continue;
    for (const p of norm(parciaisEsculpido(timbreEm(timbre, auto, tm), fMin, fMax, SR))) {
      if (dentro(ints, p.l)) out.linhas.push(ta, p.l, tb, p.l, p.a);
    }
  }
  return out;
}
