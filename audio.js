// ============================================================
// audio.js — Motor de áudio
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================
//
// Tipos de objeto:
//  - 'nota'     → ataques pulsados (grid do passo rítmico)
//  - 'gliss'    → feixe de trajetórias contínuas entre as bordas do
//                  polígono (ver continuo.js); ignora ritmo, ADSR e
//                  quantização
//  - 'continuo' → Massa sonora: material pré-calculado que preenche a
//                  área do polígono (ver continuo.js); ignora ritmo, ADSR
//                  e série de alturas
//  - 'esculpido'→ Espectro esculpido: som base estático (Aditiva ou FM)
//                  filtrado pela forma do polígono (ver continuo.js);
//                  ignora ritmo, ADSR e quantização
//
// Timbres:
//  - 'sine', 'aditiva', 'fm', 'granular', 'ruido'
//
// A duração de cada evento em 'nota' é:
//   durBase = passo * multiplicadorDuracao
//   se aleatoriedadeDuracao > 0:
//     fator ∈ [1-k, 1+k], k = aleatoriedadeDuracao/100
//     dur = durBase * fator
//   senão dur = durBase
//   trunca por tMax com piso 0.01 s.
// ============================================================

import { estado, camadaPorId, valorAutomacao, envelopePadrao } from './model.js';
import { autoTimbre, funcaoTimbre, temCurva, valorParametro, limitesParametro } from './automacao.js';
import { aplicarRelacoes } from './relations.js';
import { gerarAtaques, normalizarDistribuicao } from './ritmo.js';
import { parseSerie } from './serie.js';
import { suavizarPesos } from './continuo.js';
import { versaoArquivo, decodificarArquivo } from './arquivos.js';

/** Cauda depois do fim: tempo para o reverb terminar (maior cauda das
 *  camadas que tocam + maior pré-delay + 0,5 s). Usada no "▶ Seleção"
 *  (cursor parado no fim da seleção enquanto a cauda soa) e no WAV.
 *  cams: camadas consideradas (padrão: todas). */
export function caudaSelecao(projeto, cams = null) {
  const lista = (cams || (projeto && projeto.camadas) || []);
  let maior = 0;
  for (const c of lista) {
    let pre = 0;
    if (temCurva(c, 'reverbPreDelay')) {
      for (const p of c.automacoes.reverbPreDelay) pre = Math.max(pre, Math.min(500, p.v) / 1000);
    }
    maior = Math.max(maior, caudaReverbCamada(c, projeto) + pre);
  }
  if (!lista.length) maior = projeto && projeto.reverbTempo > 0 ? projeto.reverbTempo : 2;
  return maior + 0.5;
}

// ------------------------------------------------------------
// PRNG
// ------------------------------------------------------------
export function prng(semente) {
  let a = (semente >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------
// Utilidades musicais
// ------------------------------------------------------------
export function midiParaHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }
export function hzParaMidi(f) { return 69 + 12 * Math.log2(f / 440); }

export function quantizar(f, quant) {
  if (!quant || quant.modo === 'livre' || quant.modo === 'serie') return f;
  const m = Math.round(hzParaMidi(f));
  if (quant.modo === 'semitons') return midiParaHz(m);
  if (quant.modo === 'conjunto') {
    const classes = quant.classes && quant.classes.length ? quant.classes : [0,2,4,5,7,9,11];
    const alvo = ((m % 12) + 12) % 12;
    if (classes.includes(alvo)) return midiParaHz(m);
    let desloc = 0;
    for (let d = 1; d <= 6; d++) {
      if (classes.includes((alvo + d) % 12)) { desloc = d; break; }
      if (classes.includes((alvo - d + 12) % 12)) { desloc = -d; break; }
    }
    return midiParaHz(m + desloc);
  }
  return f;
}

export function transporPorOitava(f, fMin, fMax) {
  if (!(f > 0) || !(fMin > 0) || !(fMax >= fMin)) return null;
  const kMin = Math.ceil(Math.log2(fMin / f) - 1e-9);
  const kMax = Math.floor(Math.log2(fMax / f) + 1e-9);
  if (kMin > kMax) return null;
  const k = (kMin > 0) ? kMin : (kMax < 0 ? kMax : 0);
  return f * Math.pow(2, k);
}

export function quantizarNaFaixa(f, quant, fMin, fMax) {
  if (!(fMin > 0) || !(fMax >= fMin)) return null;
  const mTop = Math.floor(hzParaMidi(fMax));
  const mBase = Math.ceil(hzParaMidi(fMin));
  if (mBase > mTop) return null;
  const classes = (quant && quant.modo === 'conjunto' && quant.classes && quant.classes.length)
    ? quant.classes : null;
  let melhor = null, melhorDist = Infinity;
  for (let m = mBase; m <= mTop; m++) {
    if (classes) {
      const c = ((m % 12) + 12) % 12;
      if (!classes.includes(c)) continue;
    }
    const hz = midiParaHz(m);
    const d = Math.abs(hzParaMidi(f) - m);
    if (d < melhorDist) { melhorDist = d; melhor = hz; }
  }
  return melhor;
}

export function ajustarAoPoligono(f, faixa, quant, opcoes = {}) {
  const quantizarAntes = opcoes.quantizarAntes !== false;
  const [fMin, fMax] = faixa || [0, 0];
  if (!(fMin > 0) || !(fMax >= fMin)) return { f, ajuste: 'nenhum' };
  let alvo = f;
  if (quantizarAntes) alvo = quantizar(alvo, quant);
  if (alvo >= fMin * 0.999 && alvo <= fMax * 1.001) return { f: alvo, ajuste: 'nenhum' };
  const oit = transporPorOitava(alvo, fMin, fMax);
  if (oit != null) {
    if (quantizarAntes) {
      const q = quantizar(oit, quant);
      if (q >= fMin * 0.999 && q <= fMax * 1.001) return { f: q, ajuste: 'oitava' };
    }
    return { f: oit, ajuste: 'oitava' };
  }
  const prox = quantizarNaFaixa(alvo, quant, fMin, fMax);
  if (prox != null) return { f: prox, ajuste: 'proxima' };
  const borda = (alvo < fMin) ? fMin : fMax;
  return { f: borda, ajuste: 'proxima' };
}

// ------------------------------------------------------------
// Interseção polígono × vertical
// ------------------------------------------------------------
// Em polígonos que começam ou terminam em ponta (um único vértice no
// extremo), a vertical nesse instante toca só o vértice: a faixa tem
// largura zero e o ataque seria descartado. Nesse caso a faixa é medida
// um pouco para dentro do polígono: o mínimo necessário para caber ao
// menos um semitom (até 100 ms); senão, a faixa mais larga encontrada.
const SONDAS_PONTA_S = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1];
const RAZAO_SEMITOM = Math.pow(2, 1 / 12);

export function intervalosVerticaisEm(vertices, t) {
  const ints = intervalosVerticaisBrutos(vertices, t);
  if (ints.length) return ints;
  if (!vertices || vertices.length < 3) return [];
  // Só sonda dentro da extensão temporal do polígono, e só para dentro.
  let tMin = Infinity, tMax = -Infinity;
  for (const v of vertices) { if (v.t < tMin) tMin = v.t; if (v.t > tMax) tMax = v.t; }
  if (t < tMin - 1e-9 || t > tMax + 1e-9) return [];
  const razao = (fx) => Math.max(...fx.map(([a, b]) => b / a));
  let melhor = [], melhorRazao = 1;
  for (const dt of SONDAS_PONTA_S) {
    for (const s of [dt, -dt]) {
      const ts = Math.max(tMin, Math.min(tMax, t + s));
      if (ts === t) continue;
      const sonda = intervalosVerticaisBrutos(vertices, ts);
      if (!sonda.length) continue;
      const r = razao(sonda);
      if (r >= RAZAO_SEMITOM) return sonda;
      if (r > melhorRazao) { melhor = sonda; melhorRazao = r; }
    }
  }
  return melhor;
}

function intervalosVerticaisBrutos(vertices, t) {
  if (!vertices || vertices.length < 3) return [];
  const fInts = [];
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const a = vertices[j], b = vertices[i];
    if ((a.t <= t && b.t > t) || (b.t <= t && a.t > t)) {
      const u = (t - a.t) / (b.t - a.t);
      fInts.push(a.f + u * (b.f - a.f));
    }
  }
  if (fInts.length < 2) return [];
  fInts.sort((x, y) => x - y);
  const out = [];
  for (let i = 0; i + 1 < fInts.length; i += 2) {
    if (fInts[i + 1] > fInts[i]) out.push([fInts[i], fInts[i + 1]]);   // ignora faixas de largura zero
  }
  return out;
}

export function faixaVerticalEm(vertices, t) {
  const ints = intervalosVerticaisEm(vertices, t);
  if (!ints.length) return null;
  return [ints[0][0], ints[ints.length - 1][1]];
}

function faixaMaisProxima(ints, fAlvo) {
  if (!ints.length) return null;
  let melhor = ints[0], melhorDist = Infinity;
  for (const [a, b] of ints) {
    const d = (fAlvo < a) ? (a - fAlvo) : (fAlvo > b ? fAlvo - b : 0);
    if (d < melhorDist) { melhorDist = d; melhor = [a, b]; }
  }
  return melhor;
}

// ------------------------------------------------------------
// Envelope ADSR
// ------------------------------------------------------------
/** Envelope de uma nota: cada ponto se desloca por sorteio (tempo e
 *  amplitude), sem passar dos vizinhos; o primeiro e o último ficam no
 *  lugar no tempo. */
function sortearEnvelope(base, rEnv) {
  const pts = (base && base.pontos) || envelopePadrao().pontos;
  const fT = Math.max(0, Math.min(100, base.desvioTempo || 0)) / 100;
  const fA = Math.max(0, Math.min(100, base.desvioAmplitude || 0)) / 100;
  if (!fT && !fA) return { pontos: pts };
  const n = pts.length;
  return { pontos: pts.map((p, i) => {
    const ux = rEnv() * 2 - 1, uy = rEnv() * 2 - 1;
    let x = p.x;
    if (i > 0 && i < n - 1 && fT) {
      const folga = ux > 0 ? (pts[i + 1].x - p.x) / 2 : (p.x - pts[i - 1].x) / 2;
      x = p.x + fT * ux * folga;
    }
    const y = Math.min(1, Math.max(0, p.y * (1 + fA * uy)));
    return { x, y };
  }) };
}

const PISO_ENV = 0.0001;
/**
 * Trechos do envelope de uma nota de duração `dur` (s), como a síntese os
 * agenda: [{ t, g, salto }], t em segundos desde o ataque, g de PISO_ENV
 * a 1 (×pico). salto = muda de uma vez (degrau); senão, rampa exponencial
 * desde o trecho anterior. Começo e fim acima de zero ganham rampas de
 * 2 ms (sem estalo), e os pontos internos ficam a 2 ms das pontas.
 */
export function trechosEnvelope(env, dur) {
  const pts = (env && env.pontos) || envelopePadrao().pontos;
  const m = Math.min(0.002, dur / 4);
  const g = (y) => Math.max(PISO_ENV, y);
  const out = [{ t: 0, g: PISO_ENV, salto: true }];
  const n = pts.length;
  let tAnt = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    let t;
    if (i === 0) {
      if (p.y <= PISO_ENV) continue;
      t = m;                                   // rampa curta até o início
    } else if (i === n - 1) {
      if (p.y > PISO_ENV) {                    // fim acima de zero: corta em 2 ms
        const tf = Math.max(tAnt, dur - m);
        out.push({ t: tf, g: g(p.y), salto: tf <= tAnt + 1e-9 });
        tAnt = tf;
      }
      out.push({ t: dur, g: PISO_ENV, salto: false });
      break;
    } else {
      t = Math.min(dur - m, Math.max(m, p.x * dur));
    }
    t = Math.max(t, tAnt);
    out.push({ t, g: g(p.y), salto: i > 0 && t <= tAnt + 1e-9 && out.length > 1 });
    tAnt = t;
  }
  return out;
}

function agendarEnvelope(ctx, dest, env, t0, dur, pico) {
  const gn = ctx.createGain();
  gn.connect(dest);
  const peak = Math.max(PISO_ENV, pico);
  for (const tr of trechosEnvelope(env, dur)) {
    const v = Math.max(PISO_ENV, tr.g * peak);
    if (tr.salto) gn.gain.setValueAtTime(v, t0 + tr.t);
    else gn.gain.exponentialRampToValueAtTime(v, t0 + tr.t);
  }
  return gn;
}

// Envelope específico do grão (suavização em 0..100).
//  100%: A=50%, S=0%, R=50% (triangular)
//   50%: A=25%, S=50%, R=25%
//    0%: A=R=~0% (retangular)
function envelopeGrao(ctx, dest, t0, durGrao, suavizacao) {
  const g = ctx.createGain();
  g.connect(dest);
  const piso = 0.0001;
  const pico = 1.0;
  const s = Math.min(100, Math.max(0, suavizacao)) / 100;
  // A = metade de s (máx 50%), S = 1 - s, R = metade de s.
  const A = (0.5 * s) * durGrao;
  const R = (0.5 * s) * durGrao;
  const S = Math.max(0, durGrao - A - R);
  const aMin = 0.0005, rMin = 0.0005;
  const A2 = Math.max(aMin, A);
  const R2 = Math.max(rMin, R);
  const tS0 = t0 + A2;
  const tS1 = t0 + durGrao - R2;
  g.gain.setValueAtTime(piso, t0);
  if (A2 > aMin) g.gain.linearRampToValueAtTime(pico, tS0);
  else g.gain.setValueAtTime(pico, t0);
  if (S > 0 && tS1 > tS0) g.gain.setValueAtTime(pico, tS1);
  if (R2 > rMin) g.gain.linearRampToValueAtTime(piso, t0 + durGrao);
  else g.gain.setValueAtTime(piso, t0 + durGrao);
  return g;
}

// ------------------------------------------------------------
// Escolha de altura por série
// ------------------------------------------------------------
function alturaDaSerie(entradaMidi, cam, ints, rSerie, midiAnterior) {
  if (ints.length === 0) return null;
  const serie = cam.serieAlturas || { modo: 'absoluta', oitava: 'proxima' };
  const modo = serie.modo || 'absoluta';
  const alvoHz = midiParaHz(entradaMidi);
  const faixa = faixaMaisProxima(ints, alvoHz);
  if (!faixa) return null;
  const [fMin, fMax] = faixa;

  if (modo === 'absoluta') {
    const { f } = ajustarAoPoligono(midiParaHz(entradaMidi), faixa,
      cam.quantizacaoAltura, { quantizarAntes: false });
    return f;
  }
  const classe = ((Math.round(entradaMidi) % 12) + 12) % 12;
  const mTop = Math.floor(hzParaMidi(fMax));
  const mBase = Math.ceil(hzParaMidi(fMin));
  if (serie.oitava === 'aleatoria') {
    const cands = [];
    for (let m = mBase; m <= mTop; m++)
      if ((((m % 12) + 12) % 12) === classe) cands.push(m);
    if (cands.length) return midiParaHz(cands[Math.floor(rSerie() * cands.length)]);
  } else {
    const centro = (mBase + mTop) / 2;
    const ref = (midiAnterior != null) ? midiAnterior : centro;
    let melhor = null, melhorDist = Infinity;
    for (let m = mBase; m <= mTop; m++) {
      if ((((m % 12) + 12) % 12) !== classe) continue;
      const d = Math.abs(m - ref);
      if (d < melhorDist) { melhorDist = d; melhor = m; }
    }
    if (melhor != null) return midiParaHz(melhor);
  }
  const prox = quantizarNaFaixa(alvoHz, cam.quantizacaoAltura, fMin, fMax);
  return prox != null ? prox : alvoHz;
}

// ------------------------------------------------------------
// Geração de eventos
// ------------------------------------------------------------
export function gerarEventosCamada(cam, duracaoTotal) {
  const ev = [];
  if (!cam || cam.mudo) return ev;
  if (cam.vertices.length < 3) return ev;

  const rand = prng(cam.semente);
  const auto = autoTimbre(cam);  // curvas de timbre (null = som estático)
  const rEnv = prng((cam.semente ^ 0xA5A5A5A5) >>> 0);
  const rSerie = prng((cam.semente ^ 0x51ED270B) >>> 0);
  const rDur = prng((cam.semente ^ 0x8BADF00D) >>> 0);

  const bpm = cam.andamento > 0 ? cam.andamento : 120;
  const pulsoSeg = cam.pulso > 0 ? cam.pulso : (60 / bpm);
  const dens = Math.max(0.1, cam.densidadeRitmica || 1);
  const passo = pulsoSeg / dens;
  const padrao = (cam.padraoRitmico && cam.padraoRitmico.length) ? cam.padraoRitmico : [1];
  const envBase = cam.envelope && cam.envelope.pontos ? cam.envelope : envelopePadrao();

  const multDur = Math.max(0.1, Math.min(10, cam.multiplicadorDuracao ?? 1));
  const aleatDur = Math.max(0, Math.min(100, cam.aleatoriedadeDuracao ?? 0));
  const kDur = aleatDur / 100;

  const serieAtiva = cam.quantizacaoAltura && cam.quantizacaoAltura.modo === 'serie'
    && cam.serieAlturas && (cam.serieAlturas.texto || '').trim().length > 0;
  const serieValores = serieAtiva ? parseSerie(cam.serieAlturas.texto).valores : [];
  let idxAtaque = 0;
  let midiAnterior = null;

  const tMin = Math.min(...cam.vertices.map(v => v.t));
  const tMax = Math.max(...cam.vertices.map(v => v.t));
  const t0 = Math.max(0, tMin);
  const t1 = Math.min(duracaoTotal, tMax);
  if (t1 <= t0) return ev;

  // ---- Massa sonora, glissando e espectro esculpido: um único evento,
  //      calculado por continuo.js ----
  if (cam.tipoObjeto === 'continuo' || cam.tipoObjeto === 'gliss' ||
      cam.tipoObjeto === 'esculpido') {
    const fs = cam.vertices.map(v => v.f);
    ev.push({
      t: t0,
      f: Math.sqrt(Math.min(...fs) * Math.max(...fs)),
      dur: t1 - t0,
      tipoObjeto: cam.tipoObjeto,
      timbre: cam.timbre || { tipo: 'sine' },
      vol: cam.volume != null ? cam.volume : 0.8,
      // Descritor próprio: t0/t1 não mudam mesmo que uma relação
      // desloque ev.t.
      _cont: {
        modo: cam.tipoObjeto,
        vertices: cam.vertices.map(v => ({ t: v.t, f: v.f })),
        timbre: cam.timbre || { tipo: 'sine' },
        quant: cam.tipoObjeto === 'continuo'
          ? (cam.quantizacaoAltura || { modo: 'livre' }) : null,
        nGliss: cam.tipoObjeto === 'gliss' ? cam.densidadeGliss : null,
        suavidadeBordaMs: cam.tipoObjeto === 'esculpido'
          ? Math.max(0, Math.min(2000, +(cam.suavidadeBordaMs ?? 150) || 0))
          : cam.tipoObjeto === 'continuo'
            ? Math.max(0, Math.min(2000, +(cam.suavidadeBordaMassaMs ?? 5) || 0))
            : null,
        semente: cam.semente,
        t0, t1,
        auto,
      },
    });
    return ev;
  }

  // ---- Nota: ataques pulsados ----
  // Com curvas do grupo Ritmo, o passo de cada ataque vem do andamento e
  // da densidade naquele instante (o próximo ataque cai um passo depois),
  // e a duração usa o multiplicador e a aleatoriedade do instante do ataque.
  const curvaRitmo = id => temCurva(cam, id);
  const valorRitmo = (id, t, fixo) => {
    if (!curvaRitmo(id)) return fixo;
    const [lo, hi] = limitesParametro(id, cam);
    return Math.min(hi, Math.max(lo, valorParametro(cam, id, t)));
  };
  // A distribuição (ritmo.js) escolhe os instantes dos ataques: padrão
  // manual na grade, outros padrões, progressões ou distribuições.
  const dist = normalizarDistribuicao(cam.distribuicao);
  const variavel = curvaRitmo('ritmo.andamento') || curvaRitmo('ritmo.densidade');
  const ataques = gerarAtaques(dist, t0, t1, {
    passoFixo: passo,
    variavel,
    passoEm: (t) => (60 / valorRitmo('ritmo.andamento', t, 60 / pulsoSeg))
                    / valorRitmo('ritmo.densidade', t, dens),
    padrao,
    rand: prng((cam.semente ^ 0x2545F491) >>> 0),
    probEm: (t) => valorRitmo('ritmo.probabilidade', t, dist.prob),
    larguraEm: (t) => intervalosVerticaisEm(cam.vertices, t)
      .reduce((s, [a, b]) => s + (a > 0 && b > a ? Math.log2(b / a) : 0), 0),
  });

  for (const slot of ataques) {
    const t = slot.t;
    const ints = intervalosVerticaisEm(cam.vertices, t);
    if (!ints.length) continue;
    const centroFaixa = (ints[0][0] + ints[ints.length - 1][1]) / 2;
    const faixaRef = faixaMaisProxima(ints, centroFaixa);
    if (!faixaRef) continue;
    const [fMinRef, fMaxRef] = faixaRef;
    if (!(fMaxRef > 0) || !(fMinRef > 0) || fMaxRef <= fMinRef) continue;

    const r1 = rand();

    let f = null;
    let usadoSerie = false;
    if (serieAtiva && serieValores.length) {
      const token = serieValores[idxAtaque % serieValores.length];
      if (token != null) {
        const cand = alturaDaSerie(token, cam, ints, rSerie, midiAnterior);
        if (cand != null) { midiAnterior = hzParaMidi(cand); f = cand; usadoSerie = true; }
      }
    }
    if (!usadoSerie) {
      f = fMinRef + (fMaxRef - fMinRef) * r1;
      f = quantizar(f, cam.quantizacaoAltura);
      midiAnterior = hzParaMidi(f);
    }
    idxAtaque++;

    // Duração: passo * multiplicador, com aleatoriedade simétrica.
    const multT = valorRitmo('ritmo.multDuracao', t, multDur);
    const kT = valorRitmo('ritmo.aleatDuracao', t, aleatDur) / 100;
    const durBase = slot.passo * multT;
    let dur = durBase;
    if (kT > 0) {
      const fator = 1 + kT * (rDur() * 2 - 1);
      dur = durBase * fator;
    }
    if (t + dur > tMax) dur = Math.max(0.01, tMax - t);

    const envEv = sortearEnvelope(envBase, rEnv);

    ev.push({
      t, f, dur,
      tipoObjeto: cam.tipoObjeto,
      timbre: cam.timbre || { tipo: 'sine' },
      vol: cam.volume != null ? cam.volume : 0.8,
      env: envEv,
      semente: (cam.semente ^ Math.imul(idxAtaque, 0x9E3779B1)) >>> 0,
      _vertices: cam.vertices,
      auto,
    });
  }

  ev.sort((a, b) => a.t - b.t);
  return ev;
}

// ------------------------------------------------------------
// Síntese de um evento
// ------------------------------------------------------------
/** Curvas de timbre levadas para o relógio do áudio: os pontos (em tempo
 *  da partitura) são deslocados de desloc segundos, para que a síntese,
 *  que trabalha no relógio do áudio, as consulte no instante certo. */
function deslocarAuto(auto, desloc) {
  if (!auto || !desloc) return auto;
  const out = {};
  for (const [chave, c] of Object.entries(auto)) {
    out[chave] = { ...c, pts: c.pts.map(p => ({ ...p, t: p.t + desloc })) };
  }
  return out;
}

export function sintetizarEvento(ctx, dest, ev) {
  if (ev._cont) return;  // ver agendarContinuos()
  if (ev.auto && ev.tMusica != null) {
    ev = { ...ev, auto: deslocarAuto(ev.auto, ev.t - ev.tMusica) };
  }
  if (usaArquivo(ev.timbre) && !ev._render) return;  // arquivo indisponível
  const t0 = ev.t;
  const dur = Math.max(0.005, ev.dur);
  const t1 = t0 + dur;
  const peak = Math.max(0.0001, ev.vol);
  const env = ev.env || envelopePadrao();
  const envNode = agendarEnvelope(ctx, dest, env, t0, dur, peak);

  const timbre = ev.timbre || { tipo: 'sine' };

  // ---------- Ataques (nota) ----------
  if (usaArquivo(timbre)) {
    const dados = ev._render.dados;
    const buf = ctx.createBuffer(1, dados.length, ctx.sampleRate);
    buf.copyToChannel(dados, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(envNode);
    src.start(t0);
    return;
  }
  if (timbre.tipo === 'granular') {
    sintetizarGranularAtaque(ctx, envNode, ev, t0, t1, timbre);
    return;
  }
  if (timbre.tipo === 'ruido') {
    sintetizarRuidoAtaque(ctx, envNode, ev, t0, t1, timbre);
    return;
  }
  // nota + sine/aditiva/fm
  sintetizarNota(ctx, envNode, ev, t0, t1, timbre);
}

// ------------------------------------------------------------
// Síntese: nota (timbres senoidal, aditivo, FM)
// ------------------------------------------------------------
/** Instantes de controle de uma nota: t0, a cada PASSO_CTRL_S, e t1. */
const PASSO_CTRL_S = 0.02;
function instantesDeControle(t0, t1) {
  const out = [];
  for (let t = t0; t < t1; t += PASSO_CTRL_S) out.push(t);
  out.push(t1);
  return out;
}
/** Agenda f(t) num AudioParam ao longo da nota (rampas lineares). */
function automatizarParam(param, fn, t0, t1, transf = (v) => v) {
  const ts = instantesDeControle(t0, t1);
  param.setValueAtTime(transf(fn(ts[0])), ts[0]);
  for (let i = 1; i < ts.length; i++) param.linearRampToValueAtTime(transf(fn(ts[i])), ts[i]);
}
/** Peso do harmônico h com nH (fracionário) harmônicos: o último entra
 *  e sai gradualmente. */
export function pesoHarmonico(h, nH) {
  return Math.max(0, Math.min(1, nH - (h - 1)));
}

function sintetizarNota(ctx, dest, ev, t0, t1, timbre) {
  const f = ev.f;
  const auto = ev.auto;
  if (timbre.tipo === 'aditiva' && auto && (auto.nHarm || auto.inclinacao)) {
    const fN = funcaoTimbre(auto, 'nHarm', timbre.nHarm || 6);
    const fI = funcaoTimbre(auto, 'inclinacao', timbre.inclinacao || 1.5);
    const ts = instantesDeControle(t0, t1);
    const nHs = ts.map(t => Math.max(1, Math.min(32, fN(t))));
    const incls = ts.map(fI);
    // Suavidade dos harmônicos: até metade da nota (para entrar e sair).
    const suavS = Math.min(Math.max(0, Math.min(2000, +timbre.suavidadeHarmMs || 0)) / 1000, (t1 - t0) / 2);
    const rampa = suavS / PASSO_CTRL_S;
    const nMax = Math.ceil(Math.max(...nHs));
    const soma = ctx.createGain();
    soma.gain.value = 1;
    soma.connect(dest);
    for (let h = 1; h <= nMax; h++) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(f * h, t0);
      const g = ctx.createGain();
      const W = suavizarPesos(Float64Array.from(nHs, nH => pesoHarmonico(h, nH)), rampa);
      const ganho = (i) => W[i] / Math.pow(h, incls[i]);
      g.gain.setValueAtTime(ganho(0), ts[0]);
      for (let i = 1; i < ts.length; i++) g.gain.linearRampToValueAtTime(ganho(i), ts[i]);
      o.connect(g); g.connect(soma);
      o.start(t0); o.stop(t1);
    }
    return;
  }
  if (timbre.tipo === 'aditiva') {
    const n = Math.max(1, Math.min(32, timbre.nHarm || 6));
    const incl = timbre.inclinacao || 1.5;
    const soma = ctx.createGain();
    soma.gain.value = 1;
    soma.connect(dest);
    for (let h = 1; h <= n; h++) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(f * h, t0);
      const g = ctx.createGain();
      g.gain.value = 1 / Math.pow(h, incl);
      o.connect(g); g.connect(soma);
      o.start(t0); o.stop(t1);
    }
    return;
  }
  if (timbre.tipo === 'fm') {
    const razao = timbre.razao || 2;
    const indice = timbre.indice ?? 3;
    const carrier = ctx.createOscillator();
    carrier.type = 'sine';
    carrier.frequency.setValueAtTime(f, t0);
    const mod = ctx.createOscillator();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(f * razao, t0);
    const modGain = ctx.createGain();
    modGain.gain.value = f * indice;
    if (auto && auto.razao) automatizarParam(mod.frequency, funcaoTimbre(auto, 'razao', razao), t0, t1, v => f * v);
    if (auto && auto.indice) automatizarParam(modGain.gain, funcaoTimbre(auto, 'indice', indice), t0, t1, v => f * Math.max(0, v));
    mod.connect(modGain); modGain.connect(carrier.frequency);
    carrier.connect(dest);
    mod.start(t0); carrier.start(t0);
    mod.stop(t1); carrier.stop(t1);
    return;
  }
  const o = ctx.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(f, t0);
  o.connect(dest);
  o.start(t0); o.stop(t1);
}

// ------------------------------------------------------------
// Síntese: ruído filtrado para ataques (nota+ruido)
// ------------------------------------------------------------
function sintetizarRuidoAtaque(ctx, dest, ev, t0, t1, timbre) {
  const dur = Math.max(0.02, t1 - t0);
  const buf = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate * dur)), ctx.sampleRate);
  const d = buf.getChannelData(0);
  const r = prng(Math.floor(ev.f * 1000) ^ 0x9e3779b9);
  for (let i = 0; i < d.length; i++) d[i] = r() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(ev.f, t0);
  bp.frequency.linearRampToValueAtTime(ev.f * 1.05, t1);
  bp.Q.value = (timbre && timbre.q) || 4;
  if (ev.auto && ev.auto.q) {
    automatizarParam(bp.Q, funcaoTimbre(ev.auto, 'q', bp.Q.value), t0, t1, v => Math.max(0.0001, v));
  }
  src.connect(bp); bp.connect(dest);
  src.start(t0); src.stop(t1);
}

// ------------------------------------------------------------
// Síntese: granular para ataques (nota+granular)
// ------------------------------------------------------------
function sintetizarGranularAtaque(ctx, dest, ev, t0, t1, timbre) {
  const auto = ev.auto;
  const fDur = funcaoTimbre(auto, 'duracaoGraoMs', timbre.duracaoGraoMs ?? 30);
  const fAleat = funcaoTimbre(auto, 'aleatoriedadeGrao', timbre.aleatoriedadeGrao ?? 0);
  const fSobrep = funcaoTimbre(auto, 'sobreposicao', timbre.sobreposicao ?? 10);
  const fSuav = funcaoTimbre(auto, 'suavizacaoEnv', timbre.suavizacaoEnv ?? 50);
  const r = prng(Math.floor((ev.f * 1000) ^ 0x9e3779b9));

  // Fluxo de grãos ao longo da nota; os parâmetros são lidos no
  // instante de cada grão.
  for (let tG = t0; tG < t1;) {
    const durGraoBase = Math.max(0.002, fDur(tG) / 1000);
    const aleat = Math.max(0, Math.min(1, fAleat(tG) / 100));
    const sobrep = Math.max(0, Math.min(0.95, fSobrep(tG) / 100));
    const suav = fSuav(tG);
    const passoGrao = Math.max(0.002, durGraoBase * (1 - sobrep));
    const fatorDur = 1 + aleat * (r() * 2 - 1);
    const durGrao = Math.max(0.002, durGraoBase * fatorDur);
    const g = envelopeGrao(ctx, dest, tG, Math.min(durGrao, t1 - tG), suav);
    // cada grão é uma senoide curta na altura f (evento).
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(ev.f, tG);
    o.connect(g);
    o.start(tG); o.stop(tG + durGrao);
    tG += passoGrao;
  }
}

// ------------------------------------------------------------
// Massa sonora, glissando e espectro esculpido: cálculo em Worker,
// cache e agendamento
// ------------------------------------------------------------
const CACHE_CONTINUO_MAX_AMOSTRAS = 120e6;  // ≈ 480 MB
const cacheContinuo = new Map();            // chave → Promise<resultado>
let proximoJob = 1;

// Vários Workers em paralelo (um por núcleo, deixando um para a interface).
// Cada Worker faz um cálculo por vez; a fila atende primeiro os pedidos do
// ▶ (prioridade 1) e depois os do pré-cálculo em segundo plano (0).
const N_WORKERS = Math.max(1, Math.min(4,
  ((typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2) - 1));
const workers = [];                         // { w, job, fontes: Map(chave → versão) }
const filaContinuo = [];                    // jobs à espera
const jobPorChave = new Map();              // chave → job (na fila ou calculando)
const fontesDecodificadas = new Map();      // nome|sr → { versao, dados }

function criarWorker() {
  const item = { w: null, job: null, fontes: new Map() };
  item.w = new Worker(new URL('./continuo.worker.js', import.meta.url), { type: 'module' });
  item.w.onmessage = (e) => {
    const job = item.job;
    item.job = null;
    if (job && job.id === e.data.id) {
      jobPorChave.delete(job.chave);
      if (e.data.erro) job.rejeitar(new Error(e.data.erro));
      else job.resolver(e.data);
    }
    despachar();
  };
  item.w.onerror = (e) => {
    const job = item.job;
    workers.splice(workers.indexOf(item), 1);
    try { item.w.terminate(); } catch (_) {}
    if (job) { jobPorChave.delete(job.chave); job.rejeitar(new Error(e.message || 'erro no Worker')); }
    despachar();
  };
  workers.push(item);
  return item;
}

/** Entrega os jobs da fila aos Workers livres, os de maior prioridade antes. */
function despachar() {
  while (filaContinuo.length) {
    let livre = workers.find(x => !x.job);
    if (!livre && workers.length < N_WORKERS) livre = criarWorker();
    if (!livre) return;
    let melhor = 0;
    for (let k = 1; k < filaContinuo.length; k++) {
      if (filaContinuo[k].prioridade > filaContinuo[melhor].prioridade) melhor = k;
    }
    const job = filaContinuo.splice(melhor, 1)[0];
    // O arquivo de áudio vai para o Worker uma vez por versão (cópia).
    const ref = job.desc.fonte;
    if (ref && livre.fontes.get(ref.chave) !== ref.versao) {
      const f = fontesDecodificadas.get(ref.chave);
      if (f) {
        livre.w.postMessage({ tipo: 'arquivo', chave: ref.chave, dados: f.dados, sr: job.sr });
        livre.fontes.set(ref.chave, ref.versao);
      }
    }
    livre.job = job;
    livre.w.postMessage({ id: job.id, desc: job.desc, sr: job.sr });
  }
}

// geracao: a passagem do pré-cálculo que pediu o som (os pedidos do ▶
// têm prioridade 1 e nunca são podados).
function calcularContinuo(desc, sr, prioridade = 1, geracao = 0) {
  const chave = JSON.stringify([sr, desc]);
  const emCache = cacheContinuo.get(chave);
  if (emCache) {
    cacheContinuo.delete(chave); cacheContinuo.set(chave, emCache);  // recente
    const job = jobPorChave.get(chave);
    if (job) {
      if (prioridade > job.prioridade) job.prioridade = prioridade;  // o ▶ passa na frente
      job.geracao = Math.max(job.geracao, geracao);                   // ainda é preciso
    }
    return emCache;
  }
  const promessa = new Promise((resolver, rejeitar) => {
    const job = { id: proximoJob++, chave, desc, sr, prioridade, geracao, resolver, rejeitar };
    jobPorChave.set(chave, job);
    filaContinuo.push(job);
  });
  cacheContinuo.set(chave, promessa);
  promessa.then(limitarCacheContinuo, () => cacheContinuo.delete(chave));
  despachar();
  return promessa;
}

/** Descarta os cálculos do pré-cálculo que ficaram obsoletos (de uma
 *  passagem anterior a `geracaoMin` e não pedidos de novo): os da fila e
 *  também os que estão em andamento (o Worker é encerrado e recriado),
 *  para não atrasar o ▶ com versões antigas de uma camada editada. */
function podarPreCalculo(geracaoMin) {
  const obsoleto = (job) => job && job.prioridade === 0 && job.geracao < geracaoMin;
  const descartar = (job) => {
    jobPorChave.delete(job.chave);
    cacheContinuo.delete(job.chave);
    job.rejeitar(new Error('cancelado'));
  };
  for (let k = filaContinuo.length - 1; k >= 0; k--) {
    if (obsoleto(filaContinuo[k])) descartar(filaContinuo.splice(k, 1)[0]);
  }
  for (const item of [...workers]) {
    if (!obsoleto(item.job)) continue;
    const job = item.job;
    item.job = null;
    try { item.w.terminate(); } catch (_) {}
    workers.splice(workers.indexOf(item), 1);
    descartar(job);
  }
  despachar();
}

async function limitarCacheContinuo() {
  const chaves = [...cacheContinuo.keys()];
  let total = 0;
  for (let i = chaves.length - 1; i >= 0; i--) {
    const r = await Promise.resolve(cacheContinuo.get(chaves[i])).catch(() => null);
    total += r ? r.dados.length : 0;
    if (total > CACHE_CONTINUO_MAX_AMOSTRAS && i < chaves.length - 1) {
      cacheContinuo.delete(chaves[i]);
    }
  }
}

function usaArquivo(timbre) {
  return !!timbre && timbre.tipo === 'granular' && timbre.material === 'arquivo';
}

/** Decodifica o arquivo (uma vez por versão) e devolve sua referência;
 *  despachar() o envia a cada Worker que for usá-lo. */
async function garantirFonte(nome, sampleRate) {
  const versao = await versaoArquivo(nome);
  const chave = `${nome}|${sampleRate}`;
  const atual = fontesDecodificadas.get(chave);
  if (!atual || atual.versao !== versao) {
    const dados = await decodificarArquivo(nome, sampleRate);
    fontesDecodificadas.set(chave, { versao, dados });
  }
  return { chave, versao };
}

/** Calcula os sons pré-renderizados, inclusive notas com grãos de arquivo.
 *  Guarda o resultado em ev._render. Devolve { omitidos, avisos }. */
export async function prepararContinuos(eventos, sampleRate, aoProgredir = null, prioridade = 1, geracao = 0) {
  const lista = [];
  for (const evs of eventos.values())
    for (const ev of evs) if (ev._cont || usaArquivo(ev.timbre)) lista.push(ev);
  const fontes = new Map();
  const avisos = new Set();
  const fonteDe = (nome) => {
    if (!fontes.has(nome)) {
      fontes.set(nome, garantirFonte(nome, sampleRate).catch((e) => {
        avisos.add(e.message);
        return null;
      }));
    }
    return fontes.get(nome);
  };
  let prontos = 0, omitidos = 0;
  if (aoProgredir && lista.length) aoProgredir(0, lista.length);
  await Promise.all(lista.map(async (ev) => {
    let fonte = null;
    const arquivo = usaArquivo(ev.timbre);
    if (arquivo) {
      if (ev.timbre.arquivo) fonte = await fonteDe(ev.timbre.arquivo);
      else avisos.add('granular sem arquivo selecionado');
    }
    if (!arquivo || fonte) {
      const desc = ev._cont
        ? { ...ev._cont, fonte }
        : { modo: 'nota', timbre: ev.timbre, semente: ev.semente,
            t0: ev.t, t1: ev.t + ev.dur, f: ev.f, fonte, auto: ev.auto || null,
            vertices: ev.timbre.transporGrao === false ? ev._vertices : undefined };
      const r = await calcularContinuo(desc, sampleRate, prioridade, geracao);
      ev._render = r;
      omitidos += r.omitidos || 0;
    }
    prontos++;
    if (aoProgredir) aoProgredir(prontos, lista.length);
  }));
  return { omitidos, avisos: [...avisos] };
}

/** Agenda de uma só vez os sons pré-calculados ainda não terminados em deTempo. */
function agendarContinuos(ctx, projeto, eventos, grafo, inicioCtx, deTempo) {
  const FADE = 0.005;
  for (const cam of projeto.camadas) {
    const nos = grafo.camadas.get(cam.id);
    const evs = eventos.get(cam.id);
    if (!nos || !evs) continue;
    for (const ev of evs) {
      if (!ev._cont || !ev._render) continue;
      const { t0, t1 } = ev._cont;
      if (deTempo >= t1) continue;
      const dados = ev._render.dados;
      const buf = ctx.createBuffer(1, dados.length, ctx.sampleRate);
      buf.copyToChannel(dados, 0);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const deslocamento = Math.max(0, deTempo - t0);
      const quando = inicioCtx + t0 + deslocamento;
      const g = ctx.createGain();
      if (deslocamento > 0) {  // começo no meio do objeto: evita clique
        g.gain.setValueAtTime(0, quando);
        g.gain.linearRampToValueAtTime(1, quando + FADE);
      }
      src.connect(g); g.connect(nos.dinamica);
      src.start(quando, deslocamento);
      grafo.fontesContinuas.push(src);
    }
  }
}

// ------------------------------------------------------------
// IR
// ------------------------------------------------------------
export function criarIR(ctx, tempoSeg) {
  const sr = ctx.sampleRate;
  const n = Math.max(1, Math.floor(sr * Math.max(0.1, tempoSeg)));
  const buf = ctx.createBuffer(2, n, sr);
  const r = prng(0xC0FFEE);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) {
      const decai = Math.pow(1 - i / n, 2.5);
      d[i] = (r() * 2 - 1) * decai;
    }
  }
  return buf;
}

// ------------------------------------------------------------
// Cálculo de eventos
// ------------------------------------------------------------
// Filtro "somente estas camadas": aceita um id, uma lista de ids ou null.
function conjuntoFiltro(somente) {
  if (somente == null) return null;
  const ids = Array.isArray(somente) ? somente : [somente];
  return ids.length ? new Set(ids) : null;
}

export function calcularEventos(projeto, somenteCamadaId = null) {
  const filtro = conjuntoFiltro(somenteCamadaId);
  const eventosPorCamada = new Map();
  const camadasPorId = new Map();
  const soloGlobal = projeto.camadas.some(c => c.solo);

  for (const cam of projeto.camadas) {
    camadasPorId.set(cam.id, cam);
    if (filtro) {
      if (!filtro.has(cam.id)) continue;
    } else {
      if (cam.mudo) continue;
      if (soloGlobal && !cam.solo) continue;
    }
    if (cam.vertices.length < 3) continue;
    eventosPorCamada.set(cam.id, gerarEventosCamada(cam, projeto.duracaoTotal));
  }

  // Relações valem entre as camadas que tocam (no modo seleção, só entre as selecionadas).
  let atingidos = new Map();
  {
    const relacoesAtivas = projeto.relacoes.filter(r =>
      eventosPorCamada.has(r.camadaReferencia) &&
      r.camadasDependentes.some(id => eventosPorCamada.has(id))
    );
    if (relacoesAtivas.length) {
      atingidos = aplicarRelacoes(eventosPorCamada, relacoesAtivas, camadasPorId);
    }
  }
  return { eventos: eventosPorCamada, atingidos };
}

// ------------------------------------------------------------
// criarGrafo / agendarEventos / construirGrafo
// ------------------------------------------------------------
// Cadeia de cada camada:
//   síntese → dinâmica → [passa-alta] → [passa-baixa] → [bell] → volume → panorama → somaMaster
//                                                           ↘ envio → [pré-delay] → [brilho] → reverb do grupo
// Reverbs: um por combinação (cauda, largura) das camadas que tocam; os
// retornos somam em `retorno` → [amortecimento] → somaMaster.
// Master: somaMaster → [passa-alta] → [passa-baixa] → [bell] → volume (curva)
//         → master (volume do projeto; fade do parar) → saída.
// Filtros, bell, pré-delay, brilho e amortecimento só entram na cadeia
// quando há curva para eles: sem curva, o som fica intacto.
const RETORNO_REVERB = 0.9;  // nível do retorno com a curva em 100%

/** Cauda (s) do reverb da camada: a própria ou a do projeto. */
export function caudaReverbCamada(cam, projeto) {
  const c = cam && Number(cam.reverbCauda);
  if (c > 0) return Math.max(0.1, Math.min(20, c));
  return projeto && projeto.reverbTempo > 0 ? projeto.reverbTempo : 2;
}
function larguraReverbCamada(cam) {
  const w = cam && Number(cam.reverbLargura);
  return Number.isFinite(w) ? Math.max(0, Math.min(1, w)) : 1;
}

/** Largura estéreo em mid/side: L' = L·(1+w)/2 + R·(1−w)/2 (e o
 *  simétrico). Com w = 1 não cria nada. */
function criarLargura(ctx, w, todos) {
  if (w >= 0.999) return null;
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const a = (1 + w) / 2, b = (1 - w) / 2;
  for (const [de, para, k] of [[0, 0, a], [1, 0, b], [1, 1, a], [0, 1, b]]) {
    const g = ctx.createGain(); g.gain.value = k;
    split.connect(g, de); g.connect(merge, 0, para);
    todos.push(g);
  }
  todos.push(split, merge);
  return { entrada: split, saida: merge };
}

/** Filtros (passa-alta, passa-baixa) e bell de uma cadeia, conforme as
 *  curvas do dono (camada ou master). Devolve o último nó. */
function cadeiaFiltros(ctx, dono, ultimo, nos, tIni, todos) {
  for (const [id, tipo, chave] of [['passaAlta', 'highpass', 'hp'], ['passaBaixa', 'lowpass', 'lp']]) {
    if (!temCurva(dono, id)) continue;
    const fl = ctx.createBiquadFilter();
    fl.type = tipo;
    fl.frequency.value = freqFiltro(ctx, valorAutomacao(dono, id, tIni));
    fl.Q.value = Math.max(0.0001, valorAutomacao(dono, 'filtroQ', tIni));
    ultimo.connect(fl); ultimo = fl;
    nos[chave] = fl; todos.push(fl);
  }
  if (temCurva(dono, 'eqFreq') || temCurva(dono, 'eqQ') || temCurva(dono, 'eqGanho')) {
    const eq = ctx.createBiquadFilter();
    eq.type = 'peaking';
    eq.frequency.value = freqFiltro(ctx, valorAutomacao(dono, 'eqFreq', tIni));
    eq.Q.value = Math.max(0.0001, valorAutomacao(dono, 'eqQ', tIni));
    eq.gain.value = valorAutomacao(dono, 'eqGanho', tIni);
    ultimo.connect(eq); ultimo = eq;
    nos.eq = eq; todos.push(eq);
  }
  return ultimo;
}

export function criarGrafo(ctx, projeto, opcoes = {}) {
  const todos = [];
  const tIni = opcoes.deTempo || 0;
  const mDono = projeto.master || { ehMaster: true, automacoes: {}, escalas: {} };

  // ---- Master ----
  const master = ctx.createGain();
  master.gain.value = projeto.volumeMaster;
  master.connect(ctx.destination);
  const somaMaster = ctx.createGain();
  const nosMaster = { dono: mDono, hp: null, lp: null, eq: null };
  const fimMaster = cadeiaFiltros(ctx, mDono, somaMaster, nosMaster, tIni, todos);
  const volMaster = ctx.createGain();
  volMaster.gain.value = valorAutomacao(mDono, 'dinamica', tIni);
  fimMaster.connect(volMaster); volMaster.connect(master);
  nosMaster.volume = volMaster;
  todos.push(somaMaster, volMaster);

  // ---- Retorno geral do reverb ----
  const retorno = ctx.createGain();
  retorno.gain.value = RETORNO_REVERB * valorAutomacao(mDono, 'reverbRetorno', tIni);
  let fimRetorno = retorno;
  if (temCurva(mDono, 'reverbAmortec')) {
    const am = ctx.createBiquadFilter();
    am.type = 'lowpass'; am.Q.value = 0.707;
    am.frequency.value = freqFiltro(ctx, valorAutomacao(mDono, 'reverbAmortec', tIni));
    retorno.connect(am); fimRetorno = am;
    nosMaster.amortec = am; todos.push(am);
  }
  fimRetorno.connect(somaMaster);
  nosMaster.retorno = retorno;
  todos.push(retorno);

  // ---- Reverbs por (cauda, largura) ----
  const reverbs = new Map();
  const reverbDe = (cam) => {
    const cauda = caudaReverbCamada(cam, projeto), w = larguraReverbCamada(cam);
    const chave = `${cauda}|${w}`;
    if (!reverbs.has(chave)) {
      const conv = ctx.createConvolver();
      conv.buffer = criarIR(ctx, cauda);
      const larg = criarLargura(ctx, w, todos);
      if (larg) { conv.connect(larg.entrada); larg.saida.connect(retorno); }
      else conv.connect(retorno);
      todos.push(conv);
      reverbs.set(chave, conv);
    }
    return reverbs.get(chave);
  };

  // ---- Camadas ----
  const camadas = new Map();
  const soloGlobal = projeto.camadas.some(c => c.solo);
  const filtro = conjuntoFiltro(opcoes.somenteCamadaId);
  for (const cam of projeto.camadas) {
    if (filtro) {
      if (!filtro.has(cam.id)) continue;
    } else {
      if (cam.mudo) continue;
      if (soloGlobal && !cam.solo) continue;
    }
    if (cam.vertices.length < 3) continue;

    const dinamica = ctx.createGain(); dinamica.gain.value = 1.0;
    const g = ctx.createGain(); g.gain.value = cam.volume != null ? cam.volume : 0.8;
    const pan = ctx.createStereoPanner(); pan.pan.value = 0;
    const send = ctx.createGain(); send.gain.value = 0;
    todos.push(dinamica, g, pan, send);

    const nos = { dinamica, gain: g, panner: pan, send, hp: null, lp: null, eq: null,
                  preDelay: null, brilho: null };
    const ultimo = cadeiaFiltros(ctx, cam, dinamica, nos, tIni, todos);
    ultimo.connect(g);
    g.connect(pan); pan.connect(somaMaster);

    // Envio: volume → envio → [pré-delay] → [brilho] → reverb do grupo.
    g.connect(send);
    let fimEnvio = send;
    if (temCurva(cam, 'reverbPreDelay')) {
      const dl = ctx.createDelay(0.6);
      dl.delayTime.value = Math.min(0.5, valorAutomacao(cam, 'reverbPreDelay', tIni) / 1000);
      fimEnvio.connect(dl); fimEnvio = dl;
      nos.preDelay = dl; todos.push(dl);
    }
    if (temCurva(cam, 'reverbBrilho')) {
      const br = ctx.createBiquadFilter();
      br.type = 'lowpass'; br.Q.value = 0.707;
      br.frequency.value = freqFiltro(ctx, valorAutomacao(cam, 'reverbBrilho', tIni));
      fimEnvio.connect(br); fimEnvio = br;
      nos.brilho = br; todos.push(br);
    }
    fimEnvio.connect(reverbDe(cam));
    camadas.set(cam.id, nos);
  }
  return { master, nosMaster, camadas, todos, fontesContinuas: [] };
}

function freqFiltro(ctx, f) {
  return Math.max(10, Math.min(ctx.sampleRate * 0.45, f));
}

export function agendarEventos(ctx, projeto, eventos, grafo, opcoes = {}) {
  const inicioCtx = opcoes.inicioCtx != null ? opcoes.inicioCtx : 0;
  const deTempo = opcoes.deTempo != null ? opcoes.deTempo : 0;
  const janelaAte = opcoes.janelaAte != null ? opcoes.janelaAte : Infinity;

  for (const cam of projeto.camadas) {
    const nos = grafo.camadas.get(cam.id);
    if (!nos) continue;
    const evs = eventos.get(cam.id);
    if (!evs) continue;
    for (const ev of evs) {
      if (ev.t < deTempo - 1e-6) continue;
      if (ev.t >= janelaAte) continue;
      const tAbs = inicioCtx + ev.t;
      // t = relógio do áudio (para agendar); tMusica = tempo da partitura
      // (para consultar as curvas de timbre).
      try { sintetizarEvento(ctx, nos.dinamica, { ...ev, t: tAbs, tMusica: ev.t }); } catch (_) {}
    }
  }
  agendarAutomacoes(ctx, projeto, grafo.camadas, inicioCtx, deTempo, janelaAte);
  agendarAutomacoesMaster(ctx, projeto, grafo.nosMaster, inicioCtx, deTempo, janelaAte);
}

function agendarAutomacoes(ctx, projeto, camadas, inicioCtx, deTempo, janelaAte) {
  const PASSO = 0.03;
  for (const cam of projeto.camadas) {
    const nos = camadas.get(cam.id);
    if (!nos) continue;
    const tIni = Math.max(0, deTempo);
    const tFim = isFinite(janelaAte) ? janelaAte : projeto.duracaoTotal;
    for (let t = tIni; t <= tFim + 1e-9; t += PASSO) {
      const tAbs = inicioCtx + t;
      const din = valorAutomacao(cam, 'dinamica', t);
      const panNorm = valorAutomacao(cam, 'panorama', t);
      const rev = valorAutomacao(cam, 'reverb', t);
      try { nos.dinamica.gain.linearRampToValueAtTime(Math.max(0.0001, din), tAbs); } catch(_){}
      try { nos.panner.pan.linearRampToValueAtTime(panNorm * 2 - 1, tAbs); } catch(_){}
      try { nos.send.gain.linearRampToValueAtTime(rev * 0.8, tAbs); } catch(_){}
      rampasFiltros(ctx, cam, nos, t, tAbs);
      if (nos.preDelay) {
        const d = Math.max(0, Math.min(0.5, valorAutomacao(cam, 'reverbPreDelay', t) / 1000));
        try { nos.preDelay.delayTime.linearRampToValueAtTime(d, tAbs); } catch(_){}
      }
      if (nos.brilho) {
        try { nos.brilho.frequency.linearRampToValueAtTime(freqFiltro(ctx, valorAutomacao(cam, 'reverbBrilho', t)), tAbs); } catch(_){}
      }
    }
  }
}

/** Rampas dos filtros e do bell de uma cadeia (camada ou master). */
function rampasFiltros(ctx, dono, nos, t, tAbs) {
  if (nos.hp || nos.lp) {
    const q = Math.max(0.0001, valorAutomacao(dono, 'filtroQ', t));
    for (const [fl, id] of [[nos.hp, 'passaAlta'], [nos.lp, 'passaBaixa']]) {
      if (!fl) continue;
      try { fl.frequency.linearRampToValueAtTime(freqFiltro(ctx, valorAutomacao(dono, id, t)), tAbs); } catch(_){}
      try { fl.Q.linearRampToValueAtTime(q, tAbs); } catch(_){}
    }
  }
  if (nos.eq) {
    try { nos.eq.frequency.linearRampToValueAtTime(freqFiltro(ctx, valorAutomacao(dono, 'eqFreq', t)), tAbs); } catch(_){}
    try { nos.eq.Q.linearRampToValueAtTime(Math.max(0.0001, valorAutomacao(dono, 'eqQ', t)), tAbs); } catch(_){}
    try { nos.eq.gain.linearRampToValueAtTime(valorAutomacao(dono, 'eqGanho', t), tAbs); } catch(_){}
  }
}

/** Curvas do master: volume, filtros, bell, retorno e amortecimento. */
function agendarAutomacoesMaster(ctx, projeto, nm, inicioCtx, deTempo, janelaAte) {
  if (!nm) return;
  const m = nm.dono;
  const PASSO = 0.03;
  const tIni = Math.max(0, deTempo);
  const tFim = isFinite(janelaAte) ? janelaAte : projeto.duracaoTotal + 30;
  for (let t = tIni; t <= tFim + 1e-9; t += PASSO) {
    const tAbs = inicioCtx + t;
    try { nm.volume.gain.linearRampToValueAtTime(Math.max(0.0001, valorAutomacao(m, 'dinamica', t)), tAbs); } catch(_){}
    try { nm.retorno.gain.linearRampToValueAtTime(RETORNO_REVERB * valorAutomacao(m, 'reverbRetorno', t), tAbs); } catch(_){}
    if (nm.amortec) {
      try { nm.amortec.frequency.linearRampToValueAtTime(freqFiltro(ctx, valorAutomacao(m, 'reverbAmortec', t)), tAbs); } catch(_){}
    }
    rampasFiltros(ctx, m, nm, t, tAbs);
    // Depois do fim do projeto as curvas valem o último ponto: basta uma rampa.
    if (t > projeto.duracaoTotal + PASSO) break;
  }
}

export function construirGrafo(ctx, projeto, eventos, opcoes = {}) {
  const grafo = criarGrafo(ctx, projeto, { ...opcoes, deTempo: opcoes.deTempo || 0 });
  agendarEventos(ctx, projeto, eventos, grafo, {
    somenteCamadaId: opcoes.somenteCamadaId,
    inicioCtx: opcoes.inicioCtx != null ? opcoes.inicioCtx : 0,
    deTempo: opcoes.deTempo != null ? opcoes.deTempo : 0,
    janelaAte: opcoes.janelaAte != null ? opcoes.janelaAte : Infinity,
  });
  agendarContinuos(ctx, projeto, eventos, grafo,
    opcoes.inicioCtx != null ? opcoes.inicioCtx : 0,
    opcoes.deTempo != null ? opcoes.deTempo : 0);
  return grafo;
}

// ------------------------------------------------------------
// Motor online
// ------------------------------------------------------------
export const motor = {
  ctx: null, grafo: null, analisador: null,
  eventosPorCamada: new Map(), atingidos: new Map(),
  tocando: false, pausado: false,
  tInicio: 0, tPausa: 0, modo: null, _fimCursor: Infinity,
  timerJanela: null, timerAnimacao: null,
  JANELA_S: 4.0, INTERVALO_MS: 250,
  _janelaAte: 0, _ate: Infinity,
  _onFim: null, _onFrame: null, _onStatus: null,
  _tokenPlay: 0, avisos: [],

  /** Cria o contexto de áudio (suspenso até o primeiro ▶). */
  criarCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.analisador = this.ctx.createAnalyser();
      this.analisador.fftSize = 512;
    }
    return this.ctx;
  },

  async garantirCtx() {
    this.criarCtx();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  },

  async play(de = 0, opcoes = {}) {
    const token = ++this._tokenPlay;
    await this.garantirCtx();
    if (token !== this._tokenPlay) return false;
    this._pararTimers();
    this.tocando = false;
    this._desmontarGrafo();
    this.modo = opcoes.somenteCamadaId
      ? { somenteCamadaId: opcoes.somenteCamadaId, ate: opcoes.ate ?? Infinity,
          fimCursor: opcoes.fimCursor ?? Infinity } : null;
    // O cursor não passa do fim da seleção (a cauda soa com ele parado).
    this._fimCursor = (this.modo && isFinite(this.modo.fimCursor)) ? this.modo.fimCursor : Infinity;
    this._ate = (this.modo && isFinite(this.modo.ate))
      ? this.modo.ate : estado.projeto.duracaoTotal;

    const { eventos, atingidos } = calcularEventos(
      estado.projeto,
      this.modo ? this.modo.somenteCamadaId : null
    );
    this.eventosPorCamada = eventos;
    this.atingidos = atingidos;

    const preparo = prepararContinuos(eventos, this.ctx.sampleRate, (n, total) => {
      if (n < total && this._onStatus) this._onStatus(`calculando sons (${n}/${total})…`);
    });
    // O que o ▶ precisa já subiu para a prioridade 1: o pré-cálculo que
    // sobrou (versões antigas) não pode atrasar o início.
    setTimeout(() => podarPreCalculo(Infinity), 0);
    const { omitidos, avisos } = await preparo;
    if (token !== this._tokenPlay) return false;  // stop ou novo play durante o cálculo
    this.avisos = omitidos
      ? [...avisos, `${omitidos} parciais fracos omitidos por custo`] : avisos;

    this.grafo = criarGrafo(this.ctx, estado.projeto, {
      somenteCamadaId: this.modo ? this.modo.somenteCamadaId : null,
      deTempo: de,
    });
    this.grafo.master.connect(this.analisador);

    this.tInicio = this.ctx.currentTime - de;
    this.tPausa = de;
    this.tocando = true; this.pausado = false;
    this._janelaAte = de;
    agendarContinuos(this.ctx, estado.projeto, eventos, this.grafo, this.tInicio, de);
    this._agendarJanela();
    this._iniciarAnimacao();
    if (this._onFrame) this._onFrame();
    return true;
  },

  async retomar() {
    if (!this.pausado) return;
    const de = this.tPausa;
    if (this.modo && this.modo.somenteCamadaId) {
      return this.play(de, { somenteCamadaId: this.modo.somenteCamadaId,
                             ate: this.modo.ate, fimCursor: this.modo.fimCursor });
    }
    return this.play(de, {});
  },

  pausar() {
    if (!this.tocando) return;
    this._tokenPlay++;
    this.tPausa = this.tempoAtual();
    this.pausado = true; this.tocando = false;
    // Pausa durante a cauda: o cursor fica no fim da seleção.
    window.__tempoReproducao = Math.min(this.tPausa, this._fimCursor);
    this._pararTimers(); this._desmontarGrafo();
    atualizarTempoUI(window.__tempoReproducao);
    if (this._onFrame) this._onFrame();
  },

  parar() {
    this._tokenPlay++;
    const eraTocando = this.tocando;
    this.tocando = false; this.pausado = false;
    this.tPausa = 0; this.modo = null;
    this._pararTimers();
    if (eraTocando && this.grafo && this.ctx) {
      const t = this.ctx.currentTime;
      const g = this.grafo.master.gain;
      try {
        g.cancelScheduledValues(t);
        g.setValueAtTime(Math.max(0.0001, g.value), t);
        g.linearRampToValueAtTime(0.0001, t + 0.04);
      } catch(_){}
      // Guarda o grafo que está saindo: o desligamento, 60 ms depois, vale
      // só para ele, mesmo que um novo play já tenha montado outro.
      const saindo = this.grafo;
      this.grafo = null;
      setTimeout(() => this._desmontarGrafo(saindo), 60);
    } else this._desmontarGrafo();
    window.__tempoReproducao = null;
    atualizarTempoUI(0);
    if (this._onFrame) this._onFrame();
  },

  tempoAtual() {
    if (!this.ctx) return 0;
    if (!this.tocando) return this.tPausa;
    return Math.max(0, this.ctx.currentTime - this.tInicio);
  },

  _agendarJanela() {
    if (!this.tocando || !this.grafo) return;
    const tAgoraMusica = this.tempoAtual();
    const alvoAte = Math.min(tAgoraMusica + this.JANELA_S, this._ate);
    if (alvoAte > this._janelaAte) {
      const inicioCtx = this.tInicio;
      agendarEventos(this.ctx, estado.projeto, this.eventosPorCamada, this.grafo, {
        somenteCamadaId: this.modo ? this.modo.somenteCamadaId : null,
        inicioCtx, deTempo: this._janelaAte, janelaAte: alvoAte,
      });
      this._janelaAte = alvoAte;
    }
    if (tAgoraMusica >= this._ate) {
      const cb = this._onFim;
      this.parar();
      if (typeof cb === 'function') cb();
      return;
    }
    // Perto do fim, a próxima verificação cai no instante exato da parada,
    // para o som e o cursor não passarem do ponto (antes: até 250 ms a mais).
    const ateFimMs = (this._ate - tAgoraMusica) * 1000;
    const espera = Math.max(5, Math.min(this.INTERVALO_MS, ateFimMs + 5));
    this.timerJanela = setTimeout(() => this._agendarJanela(), espera);
  },

  _pararTimers() {
    if (this.timerJanela) clearTimeout(this.timerJanela);
    this.timerJanela = null;
    if (this.timerAnimacao) cancelAnimationFrame(this.timerAnimacao);
    this.timerAnimacao = null;
  },

  /** Desliga um grafo (por padrão, o atual). Só esquece this.grafo se for
   *  esse mesmo: um desligamento atrasado (parar → 60 ms) não pode atingir
   *  o grafo de um play que começou nesse meio-tempo. */
  _desmontarGrafo(grafo = this.grafo) {
    if (!grafo) return;
    for (const src of grafo.fontesContinuas) {
      try { src.stop(); } catch(_){}
      try { src.disconnect(); } catch(_){}
    }
    try { grafo.master.disconnect(); } catch(_){}
    for (const no of grafo.todos || []) { try { no.disconnect(); } catch(_){} }
    if (this.grafo === grafo) this.grafo = null;
  },

  _iniciarAnimacao() {
    const loop = () => {
      if (!this.tocando) return;
      const t = Math.min(this.tempoAtual(), this._fimCursor);
      window.__tempoReproducao = t;
      atualizarTempoUI(t);
      atualizarMedidor(this.analisador);
      if (this._onFrame) this._onFrame();
      this.timerAnimacao = requestAnimationFrame(loop);
    };
    this.timerAnimacao = requestAnimationFrame(loop);
  },
};

function atualizarTempoUI(t) {
  const el = document.getElementById('tempoAtual');
  if (el) el.textContent = t.toFixed(2) + ' s';
}
function atualizarMedidor(analisador) {
  const fill = document.getElementById('medidorFill');
  if (!fill || !analisador) return;
  const buf = new Uint8Array(analisador.fftSize);
  analisador.getByteTimeDomainData(buf);
  let pico = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = Math.abs(buf[i] - 128) / 128;
    if (v > pico) pico = v;
  }
  fill.style.width = Math.min(100, pico * 140) + '%';
}

export async function tocarSomenteSelecionada() {
  const cams = estado.selecao.map(id => camadaPorId(id)).filter(c => c && c.vertices.length >= 3);
  if (!cams.length) return false;
  const ts = cams.flatMap(c => c.vertices.map(v => v.t));
  const t0 = Math.max(0, Math.min(...ts));
  const t1 = Math.min(estado.projeto.duracaoTotal, Math.max(...ts));
  if (t1 <= t0) return false;
  // A marca de início da régua vale se cair dentro do trecho da seleção.
  const ti = estado.inicioPlay || 0;
  const de = (ti > t0 && ti < t1) ? ti : t0;
  const iniciou = await motor.play(de, { somenteCamadaId: cams.map(c => c.id),
                                        ate: t1 + caudaSelecao(estado.projeto, cams), fimCursor: t1 });
  if (!iniciou) return false;
  if (typeof window.__rolarParaTempo === 'function') window.__rolarParaTempo(t0, t1);
  return true;
}
// ------------------------------------------------------------
// Pré-cálculo em segundo plano
// ------------------------------------------------------------
// Quando o projeto para de mudar, os sons longos (massa, glissando,
// esculpido, notas com grãos de arquivo) começam a ser calculados com
// prioridade baixa, os mesmos que o ▶ da composição vai pedir. O ▶ usa o
// que já estiver pronto e passa à frente do que faltar.
const PRE_INTERVALO_MS = 500;
const PRE_ESTAVEL_MS = 700;
let _pre = { assinatura: null, desde: 0, feita: null, timer: null, geracao: 0 };

export function iniciarPreCalculo() {
  if (_pre.timer) return;
  _pre.timer = setInterval(verificarPreCalculo, PRE_INTERVALO_MS);
  // O contexto de áudio (de onde vem a taxa de amostragem) só pode nascer
  // num gesto do usuário: o primeiro clique ou tecla na página o cria.
  const gesto = () => {
    try { motor.criarCtx(); } catch (_) {}
    window.removeEventListener('pointerdown', gesto, true);
    window.removeEventListener('keydown', gesto, true);
  };
  window.addEventListener('pointerdown', gesto, true);
  window.addEventListener('keydown', gesto, true);
}

function verificarPreCalculo() {
  const p = estado.projeto;
  if (!p || motor.tocando) return;
  let assinatura;
  try { assinatura = JSON.stringify([p.camadas, p.relacoes, p.duracaoTotal]); } catch (_) { return; }
  const agora = performance.now();
  if (assinatura !== _pre.assinatura) { _pre.assinatura = assinatura; _pre.desde = agora; return; }
  if (assinatura === _pre.feita || agora - _pre.desde < PRE_ESTAVEL_MS) return;
  if (!motor.ctx) return;   // antes do primeiro gesto do usuário
  _pre.feita = assinatura;
  const sr = motor.ctx.sampleRate;
  const { eventos } = calcularEventos(p, null);
  const g = ++_pre.geracao;
  prepararContinuos(eventos, sr, null, 0, g).catch(() => {});
  // Os pedidos acima já renovaram o que continua valendo; o resto, de
  // versões anteriores do projeto, é descartado.
  setTimeout(() => podarPreCalculo(g), 0);
}

export function valoresAtingidos() { return motor.atingidos || new Map(); }
export function recalcularAtingidos() {
  const { eventos, atingidos } = calcularEventos(estado.projeto, null);
  motor.eventosPorCamada = eventos;
  motor.atingidos = atingidos;
  // Durante a reprodução, as notas com grãos de arquivo ainda por tocar
  // precisam do áudio calculado para as novas alturas.
  if (motor.tocando) prepararContinuos(eventos, motor.ctx.sampleRate).catch(() => {});
  return atingidos;
}