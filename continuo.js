// ============================================================
// continuo.js — Síntese dos objetos "Massa sonora", "Glissando" e
//                "Espectro esculpido"
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================
//
// O polígono funciona como MÁSCARA no plano tempo × log-frequência:
// o material sonoro tem altura fixa e só soa onde está dentro da
// área. A interpolação das bordas é feita em log-frequência, igual
// ao desenho (eixo vertical logarítmico).
//
//  - sine     → cluster de senoides na grade de alturas
//  - aditiva  → cluster + harmônicos de cada altura
//  - fm       → cluster + espectro calculado (bandas de Bessel)
//  - granular → grãos sorteados dentro da área
//  - ruido    → ruído branco filtrado por STFT
//
// Grade de alturas (quantização):
//  - livre / série → quarto de tom
//  - semitons      → semitom
//  - conjunto      → somente as classes escolhidas
//
// Um parcial soa apenas enquanto sua voz (a altura da grade que o
// gerou) e ele próprio estiverem dentro do polígono. Os parciais
// mantêm a frequência natural: não são quantizados.
//
// Glissando (desc.modo === 'gliss'): feixe de N trajetórias contínuas.
// Cada uma mantém uma proporção fixa u = i/(N-1) da área em log-
// frequência, então u = 0 e u = 1 seguem as bordas. Aqui os parciais de
// Aditiva e FM acompanham a trajetória mesmo fora do polígono: só são
// retirados os inaudíveis ou acima de Nyquist.
//
// Granular com arquivo de áudio: um cursor percorre o arquivo em vaivém,
// em função do tempo musical. Cada grão é sempre lido para a frente e
// transposto para que a frequência dominante do trecho caia na altura-
// alvo. Na massa sonora, o resultado ainda passa pela máscara do polígono.
// Com timbre.transporGrao === false não há transposição nem seleção de
// grãos pela geometria: em todos os tipos de objeto, só a máscara delimita
// as frequências, e o nível reflete a energia realmente presente na área.
//
// Espectro esculpido (desc.modo === 'esculpido'): um som base estático,
// que dura todo o objeto, filtrado pela forma do polígono. Cada parcial
// soa enquanto sua frequência está dentro do polígono (equivale a um
// passa-banda ideal que segue a seção vertical da área), com ataque e
// release em cosseno de desc.suavidadeBordaMs, sempre por dentro da área:
// num trecho mais curto que ataque + release, as rampas são encurtadas.
// A massa sonora com Senoidal, Aditiva ou FM usa o mesmo mecanismo, com
// desc.suavidadeBordaMs vindo de cam.suavidadeBordaMassaMs (padrão 5 ms).
//  - aditiva → até duas formas, somadas:
//              original: fundamental f1, harmônicos f1·h
//              espelho:  fundamental f2, parciais descendo:
//                        A (intervalos): f2/h
//                        B (Hz):         f2 − (h−1)·f1
//  - fm      → frequência de referência F: é a própria portadora, ou o
//              centroide do espectro (média das frequências ponderada
//              pelas amplitudes, já com as bandas rebatidas e sem as
//              descartadas); neste caso a portadora é fc = F / C, onde
//              C é o centroide do molde espectral (o formato só muda de
//              escala com fc, porque razão e índice são relativos a fc)
// Fundamentais e referência da FM em modo automático vêm do polígono:
// f1 = freq. mínima, f2 = freq. máxima, F = média aritmética entre as
// duas. Em modo manual, valem os valores em Hz do timbre.
// A extensão do espectro depende só dos parâmetros do timbre.
//
// Automação de timbre (desc.auto, ver automacao.js): com curvas de
// razão/índice (FM), harmônicos/inclinação (Aditiva) ou dos parâmetros
// do esculpido, o espectro é recalculado a cada quadro de controle
// (CTRL_AMOSTRAS) e cada componente vira um oscilador de frequência e
// ganho variáveis. Na FM, as bandas têm fases coerentes (φc + k·φm) e
// frequência com sinal, então o rebatimento das bandas negativas sai
// naturalmente. O filtro do polígono vira um "portão" por quadro, com
// rampas em cosseno por dentro da área. Sem curvas, o cálculo é o de
// sempre. No granular, os parâmetros são lidos no instante de cada grão.
//
// Módulo puro: sem DOM e sem Web Audio. Roda dentro do Worker.
// ============================================================

import { funcaoTimbre } from './automacao.js';

const ALVO_PICO = 0.7;           // pico do material normalizado
const FADE_S = 0.005;            // fade das bordas de cada segmento
const SEGMENTO_MIN_S = 0.002;    // segmentos menores são descartados
const AMP_MIN = 1e-3;            // parciais mais fracos são ignorados
// Limite de custo: amostras de oscilador somadas num render.
const ORCAMENTO_AMOSTRAS = 6e9;
const MAX_GRAOS = 2e6;
const STFT_N = 4096;
const STFT_HOP = 1024;
const DENSIDADE_GRAOS_PADRAO = 100;
const CTRL_AMOSTRAS = 64;        // taxa de controle das trajetórias
const SALTO_OITAVAS = 0.25;      // variação num quadro tratada como salto
const LARGURA_BANDA_PADRAO_ST = 1;
const ANALISE_N = 4096;          // análise da frequência dominante
const ANALISE_HOP = 1024;
const ANALISE_F_MIN = 40;
const TRANSPOSICAO_MAX = 4;      // ±2 oitavas
const MAX_HARM_ESCULPIDO = 256;  // harmônicos da Aditiva no espectro esculpido
const F_AUDIVEL_MIN = 20;        // parciais espelhados abaixo disto são descartados

// ------------------------------------------------------------
// PRNG (a mesma família usada em audio.js)
// ------------------------------------------------------------
function prng(semente) {
  let a = (semente >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const midiParaHz = m => 440 * Math.pow(2, (m - 69) / 12);
const hzParaMidi = f => 69 + 12 * Math.log2(f / 440);

// ------------------------------------------------------------
// Geometria (t, l), com l = log2(f)
// ------------------------------------------------------------
export function poligonoLog(vertices) {
  return vertices.map(v => ({ t: v.t, l: Math.log2(Math.max(1, v.f)) }));
}

/** Intervalos de log-frequência dentro do polígono no instante t. */
export function intervalosEmTempo(poly, t) {
  const c = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if ((a.t <= t && b.t > t) || (b.t <= t && a.t > t)) {
      c.push(a.l + (t - a.t) / (b.t - a.t) * (b.l - a.l));
    }
  }
  return pares(c);
}

/** Intervalos de tempo em que a log-frequência l está no polígono. */
export function intervalosEmAltura(poly, l) {
  const c = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if ((a.l <= l && b.l > l) || (b.l <= l && a.l > l)) {
      c.push(a.t + (l - a.l) / (b.l - a.l) * (b.t - a.t));
    }
  }
  return pares(c);
}

/** Altura na proporção u da área: percorre as regiões do instante t,
 *  sem atravessar os vazios de um polígono côncavo. */
export function alturaNaProporcao(intervalos, u) {
  if (!intervalos.length) return null;
  let total = 0;
  for (const [a, b] of intervalos) total += b - a;
  let resto = u * total;
  for (const [a, b] of intervalos) {
    const L = b - a;
    if (resto <= L) return a + resto;
    resto -= L;
  }
  return intervalos[intervalos.length - 1][1];
}

function pares(c) {
  c.sort((x, y) => x - y);
  const out = [];
  for (let i = 0; i + 1 < c.length; i += 2) out.push([c[i], c[i + 1]]);
  return out;
}

function intersecao(A, B) {
  const out = [];
  let i = 0, j = 0;
  while (i < A.length && j < B.length) {
    const ini = Math.max(A[i][0], B[j][0]);
    const fim = Math.min(A[i][1], B[j][1]);
    if (fim > ini) out.push([ini, fim]);
    if (A[i][1] < B[j][1]) i++; else j++;
  }
  return out;
}

// ------------------------------------------------------------
// Grade de alturas
// ------------------------------------------------------------
export function gradeDeAlturas(quant, fMin, fMax) {
  const modo = quant && quant.modo;
  const passo = (modo === 'semitons' || modo === 'conjunto') ? 1 : 0.5;
  const classes = modo === 'conjunto'
    ? (Array.isArray(quant.classes) ? quant.classes : [0,2,4,5,7,9,11])
    : null;
  const inicio = Math.ceil(hzParaMidi(fMin) / passo - 1e-9) * passo;
  const fim = hzParaMidi(fMax) + 1e-9;
  const out = [];
  for (let m = inicio; m <= fim; m += passo) {
    if (classes && !classes.includes(((m % 12) + 12) % 12)) continue;
    out.push(midiParaHz(m));
  }
  return out;
}

// ------------------------------------------------------------
// Espectros
// ------------------------------------------------------------
/** Função de Bessel J_n(x), n ≥ 0, pela integral de Bessel. */
export function besselJ(n, x) {
  const M = Math.max(64, 2 * (n + Math.ceil(Math.abs(x))) + 32);
  let soma = 0;
  for (let i = 0; i < M; i++) {
    const tau = Math.PI * (i + 0.5) / M;
    soma += Math.cos(n * tau - x * Math.sin(tau));
  }
  return soma / M;
}

/** J_0..J_nMax em x de uma vez: a mesma integral de besselJ, com
 *  cos(nτ − x·sen τ) obtido por rotação (dois senos/cossenos por passo
 *  em vez de um cosseno por termo). Coincide com besselJ (~1e-15). */
export function besselTodos(nMax, x) {
  const M = Math.max(64, 2 * (nMax + Math.ceil(Math.abs(x))) + 32);
  const soma = new Float64Array(nMax + 1);
  for (let i = 0; i < M; i++) {
    const tau = Math.PI * (i + 0.5) / M;
    const base = -x * Math.sin(tau);
    let c = Math.cos(base), s = Math.sin(base);
    const pc = Math.cos(tau), ps = Math.sin(tau);
    for (let n = 0; n <= nMax; n++) {
      soma[n] += c;
      const c2 = c * pc - s * ps;
      s = s * pc + c * ps; c = c2;
    }
  }
  for (let n = 0; n <= nMax; n++) soma[n] /= M;
  return soma;
}

/** Fatores de frequência e amplitudes, relativos à fundamental. */
function moldeEspectral(timbre) {
  if (timbre.tipo === 'aditiva') {
    const n = Math.max(1, Math.min(32, Math.round(timbre.nHarm ?? 6)));
    const incl = timbre.inclinacao ?? 1.5;
    const out = [];
    for (let h = 1; h <= n; h++) out.push({ r: h, a: 1 / Math.pow(h, incl) });
    return out;
  }
  if (timbre.tipo === 'fm') return espectroFM(timbre.razao ?? 2, timbre.indice ?? 3);
  return [{ r: 1, a: 1 }];
}

/** Bandas laterais fc + k·fm. O desvio da FM é f·índice, então
 *  beta = índice / razão. Frequências negativas são rebatidas com
 *  inversão de fase e somadas às positivas coincidentes. */
export function espectroFM(razaoBruta, indice) {
  const razao = razaoBruta > 0 ? razaoBruta : 2;
  const beta = Math.max(0, indice) / razao;
  const kMax = Math.min(400, Math.ceil(beta) + 8);
  const J = besselTodos(kMax, beta);
  const mapa = new Map();
  for (let k = -kMax; k <= kMax; k++) {
    const n = Math.abs(k);
    let a = J[n];
    if (k < 0 && n % 2 === 1) a = -a;
    let r = 1 + k * razao;
    if (r < 0) { r = -r; a = -a; }
    if (r < 1e-9) continue;
    const chave = Math.round(r * 1e6);
    const atual = mapa.get(chave);
    mapa.set(chave, { r, a: (atual ? atual.a : 0) + a });
  }
  return [...mapa.values()]
    .filter(p => Math.abs(p.a) >= AMP_MIN)
    .map(p => ({ r: p.r, a: Math.abs(p.a) }));
}

// ------------------------------------------------------------
// Render: cluster (senoidal, aditiva, FM)
// ------------------------------------------------------------
export function listarParciais(desc, sr, poly, lMin, lMax) {
  const { t0, t1, timbre, quant } = desc;
  const r = prng((desc.semente ^ 0x2F0B4A87) >>> 0);
  const fTeto = Math.min(Math.pow(2, lMax), sr * 0.49);
  const vozes = gradeDeAlturas(quant, Math.pow(2, lMin), fTeto);
  const molde = moldeEspectral(timbre);
  const lista = [];
  for (const fV of vozes) {
    const lV = Math.log2(fV);
    const segV = intersecao(intervalosEmAltura(poly, lV), [[t0, t1]]);
    for (const p of molde) {
      const fase = r() * 2 * Math.PI;
      const f = fV * p.r;
      if (f > fTeto) continue;
      const l = Math.log2(f);
      if (l < lMin || l > lMax) continue;
      const segs = intersecao(segV, intervalosEmAltura(poly, l))
        .filter(([a, b]) => b - a >= SEGMENTO_MIN_S);
      if (segs.length) lista.push({ f, a: p.a, fase, segs });
    }
  }
  return lista;
}

function somarParcial(saida, p, sr, t0, fadeS = FADE_S) {
  const w = 2 * Math.PI * p.f / sr;
  const cr = Math.cos(w), ci = Math.sin(w);
  const BLOCO = 4096;  // refaz a fase exata para não acumular erro
  for (const [ta, tb] of p.segs) {
    const iA = Math.max(0, Math.round((ta - t0) * sr));
    const iB = Math.min(saida.length, Math.round((tb - t0) * sr));
    const L = iB - iA;
    if (L <= 1) continue;
    const F = Math.min(Math.round(fadeS * sr), L >> 1);
    const dG = F > 0 ? Math.PI / F : 0;
    for (let ini = iA; ini < iB; ini += BLOCO) {
      const fim = Math.min(iB, ini + BLOCO);
      const fase = p.fase + w * ini;
      let re = Math.cos(fase), im = Math.sin(fase);
      if (ini - iA >= F && iB - fim >= F) {  // miolo do segmento, sem fade
        const a = p.a;
        for (let i = ini; i < fim; i++) {
          saida[i] += a * im;
          const nr = re * cr - im * ci;
          im = re * ci + im * cr;
          re = nr;
        }
        continue;
      }
      for (let i = ini; i < fim; i++) {
        let g = p.a;
        const dA = i - iA, dB = iB - 1 - i;
        if (dA < F) g *= 0.5 - 0.5 * Math.cos(dG * dA);
        else if (dB < F) g *= 0.5 - 0.5 * Math.cos(dG * dB);
        saida[i] += g * im;
        const nr = re * cr - im * ci;
        im = re * ci + im * cr;
        re = nr;
      }
    }
  }
}

/** Rampa de entrada/saída dos parciais na borda (massa sonora):
 *  desc.suavidadeBordaMs, no mínimo FADE_S. */
function fadeDaBorda(desc) {
  const ms = Math.max(0, Math.min(2000, +desc.suavidadeBordaMs || 0));
  return Math.max(FADE_S, ms / 1000);
}

function renderCluster(desc, sr, n, poly, lMin, lMax) {
  const saida = new Float64Array(n);
  const fadeS = fadeDaBorda(desc);
  const lista = listarParciais(desc, sr, poly, lMin, lMax);
  lista.sort((a, b) => b.a - a.a);
  let custo = 0, omitidos = 0;
  for (const p of lista) {
    const dur = p.segs.reduce((s, [a, b]) => s + (b - a), 0);
    custo += dur * sr;
    if (custo > ORCAMENTO_AMOSTRAS) { omitidos++; continue; }
    somarParcial(saida, p, sr, desc.t0, fadeS);
  }
  return { saida, omitidos, itens: lista.length };
}

// ------------------------------------------------------------
// Render: granular
// ------------------------------------------------------------
/** Grão de L amostras; o incremento de fase vai de w0 a w1. */
function somarGrao(saida, i0, L, w0, w1, fase, suav, sr) {
  const R = Math.max(Math.round(0.0005 * sr), Math.round(0.5 * suav * L));
  const Rlim = Math.min(R, L >> 1);
  const dw = (w1 - w0) / L;
  let w = w0;
  const fim = Math.min(L, saida.length - i0);
  for (let k = 0; k < fim; k++) {
    const borda = Math.min(k, L - 1 - k);
    const g = borda < Rlim ? (borda + 0.5) / Rlim : 1;
    saida[i0 + k] += g * Math.sin(fase);
    fase += w;
    w += dw;
  }
}

// ------------------------------------------------------------
// Fonte: arquivo de áudio
// ------------------------------------------------------------
/** Frequência dominante por quadro (0 = quadro silencioso). */
export function analisarFonte(dados, sr) {
  const N = ANALISE_N, H = ANALISE_HOP;
  const quadros = Math.floor(Math.max(0, dados.length - N) / H) + 1;
  const dominante = new Float32Array(quadros);
  const janela = new Float64Array(N);
  for (let i = 0; i < N; i++) janela[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  let picoGlobal = 0;
  for (let i = 0; i < dados.length; i++) picoGlobal = Math.max(picoGlobal, Math.abs(dados[i]));
  const limiar = picoGlobal * 0.003;  // -50 dB
  const df = sr / N;
  const kMin = Math.max(2, Math.ceil(ANALISE_F_MIN / df));
  const re = new Float64Array(N), im = new Float64Array(N);
  const mag = new Float64Array(N / 2);
  for (let q = 0; q < quadros; q++) {
    const ini = q * H;
    let pico = 0;
    for (let i = 0; i < N; i++) {
      const v = ini + i < dados.length ? dados[ini + i] : 0;
      pico = Math.max(pico, Math.abs(v));
      re[i] = v * janela[i];
      im[i] = 0;
    }
    if (pico < limiar) continue;
    fft(re, im);
    let kPico = kMin;
    for (let k = kMin; k < N / 2 - 1; k++) {
      mag[k] = re[k] * re[k] + im[k] * im[k];
      if (mag[k] > mag[kPico]) kPico = k;
    }
    mag[N / 2 - 1] = 0;
    const y0 = Math.log(mag[kPico - 1] + 1e-30), y1 = Math.log(mag[kPico] + 1e-30);
    const y2 = Math.log(mag[kPico + 1] + 1e-30);
    const curv = y0 - 2 * y1 + y2;
    const ajuste = curv < 0 && kPico > kMin ? 0.5 * (y0 - y2) / curv : 0;
    dominante[q] = (kPico + ajuste) * df;
  }
  return dominante;
}

function dominanteEm(fonte, amostra) {
  const a = fonte.analise;
  const q = Math.min(a.length - 1, Math.max(0, Math.floor(amostra / ANALISE_HOP)));
  return a[q];
}

/** Razão de leitura que leva a dominante do trecho à altura-alvo. */
function transposicao(alvo, dominante) {
  if (!(dominante > 0)) return 1;
  return Math.max(1 / TRANSPOSICAO_MAX, Math.min(TRANSPOSICAO_MAX, alvo / dominante));
}

function somenteFiltro(timbre, fonte) {
  return !!fonte && timbre.transporGrao === false;
}

/** Cursor em vaivém, com desvio em uma janela ao redor da posição.
 *  Com 100%, a janela cobre todo o arquivo (posição uniforme). */
function criarCursor(timbre, fonte, semente, desc = {}) {
  const r = prng((semente ^ 0x9D2C5680) >>> 0);
  const D = fonte.dados.length / fonte.sr;
  const fVel = funcaoTimbre(desc.auto, 'velocidadePercurso', timbre.velocidadePercurso ?? 100);
  const fDesvio = funcaoTimbre(desc.auto, 'aleatoriedadePosicao', timbre.aleatoriedadePosicao ?? 0);
  let percurso;
  if (desc.auto && desc.auto.velocidadePercurso) {
    // Velocidade variável: o percurso é a integral da velocidade.
    const DT = 0.01, tab = [0];
    percurso = (t) => {
      const x = Math.max(0, t) / DT, i0 = Math.floor(x);
      while (tab.length < i0 + 2) {
        const j = tab.length - 1;
        tab.push(tab[j] + DT * Math.max(0.01, fVel((j + 0.5) * DT) / 100));
      }
      return tab[i0] + (tab[i0 + 1] - tab[i0]) * (x - i0);
    };
  } else {
    const vel = Math.max(0.01, fVel(0) / 100);
    percurso = (t) => t * vel;
  }
  return (t) => {
    const x = percurso(t) % (2 * D);
    let p = x <= D ? x : 2 * D - x;
    const sorteio = r();
    const desvio = Math.min(1, Math.max(0, fDesvio(t) / 100));
    if (desvio > 0) {
      p += (sorteio - 0.5) * desvio * D;
      p = ((p % D) + D) % D;
    }
    return Math.min(fonte.dados.length - 1, p * fonte.sr);
  };
}

/** Grão lido do arquivo; a razão de leitura vai de taxa0 a taxa1. */
function somarGraoFonte(saida, i0, L, taxa0, taxa1, inicio, fonte, suav, sr) {
  const dados = fonte.dados, tam = dados.length;
  const consumo = L * (taxa0 + taxa1) / 2;
  let pos = inicio + consumo < tam - 1 ? inicio : Math.max(0, tam - 1 - consumo);
  const R = Math.max(Math.round(0.0005 * sr), Math.round(0.5 * suav * L));
  const Rlim = Math.min(R, L >> 1);
  const dTaxa = (taxa1 - taxa0) / L;
  let taxa = taxa0;
  const fim = Math.min(L, saida.length - i0);
  for (let k = 0; k < fim; k++) {
    const borda = Math.min(k, L - 1 - k);
    const g = borda < Rlim ? (borda + 0.5) / Rlim : 1;
    const idx = Math.floor(pos);
    const fr = pos - idx;
    const a = dados[idx % tam], b = dados[(idx + 1) % tam];
    saida[i0 + k] += g * (a + (b - a) * fr);
    pos += taxa;
    taxa += dTaxa;
    if (pos >= tam) pos -= tam;
  }
}

function renderGranular(desc, sr, n, poly, lMin, lMax, fonte) {
  const { t0, t1, timbre, quant } = desc;
  const saida = new Float64Array(n);
  const r = prng((desc.semente ^ 0x7C15AD3B) >>> 0);
  const pg = parametrosGrao(desc);
  const { dens, aceitar } = densidadeVariavel(desc, r);

  // Em "livre" a altura do grão é contínua; nos demais, segue a grade.
  const soFiltro = somenteFiltro(timbre, fonte);
  const modo = quant && quant.modo;
  const grade = (!soFiltro && (modo === 'semitons' || modo === 'conjunto'))
    ? gradeDeAlturas(quant, Math.pow(2, lMin), Math.min(Math.pow(2, lMax), sr * 0.49))
    : null;
  if (grade && !grade.length) return { saida, omitidos: 0, itens: 0 };

  // Sorteio uniforme no retângulo envolvente, rejeitando o que cai
  // fora: a densidade por área não depende da forma do polígono.
  const area = (t1 - t0) * (lMax - lMin);
  const nTentativas = Math.min(MAX_GRAOS, Math.ceil(dens * area));
  const lTeto = Math.log2(sr * 0.49);
  const cursor = fonte ? criarCursor(timbre, fonte, desc.semente, desc) : null;
  let itens = 0;
  for (let i = 0; i < nTentativas; i++) {
    const tC = t0 + r() * (t1 - t0);
    const sorteioL = r(), sorteioFase = r(), sorteioDur = r();
    if (!aceitar(tC)) continue;
    const durBase = pg.dur(tC), aleat = pg.aleat(tC), suav = pg.suav(tC);
    const l = grade
      ? Math.log2(grade[Math.min(grade.length - 1, Math.floor(sorteioL * grade.length))])
      : lMin + sorteioL * (lMax - lMin);
    if (l > lTeto) continue;
    const seg = soFiltro ? [t0, t1]
      : intervalosEmAltura(poly, l).find(([a, b]) => tC >= a && tC <= b);
    if (!seg) continue;
    const d = Math.max(0.002, durBase * (1 + aleat * (sorteioDur * 2 - 1)));
    // O grão é recortado para não atravessar a borda do polígono.
    const ini = Math.max(seg[0], t0, tC - d / 2);
    const fim = Math.min(seg[1], t1, tC + d / 2);
    const L = Math.round((fim - ini) * sr);
    if (L < 8) continue;
    const i0 = Math.round((ini - t0) * sr);
    if (fonte) {
      const inicio = cursor(ini);
      const taxa = soFiltro ? 1 : transposicao(Math.pow(2, l), dominanteEm(fonte, inicio));
      somarGraoFonte(saida, i0, L, taxa, taxa, inicio, fonte, suav, sr);
    } else {
      const w = 2 * Math.PI * Math.pow(2, l) / sr;
      somarGrao(saida, i0, L, w, w, sorteioFase * 2 * Math.PI, suav, sr);
    }
    itens++;
  }
  return { saida, omitidos: 0, itens };
}

// ------------------------------------------------------------
// Render: ruído branco filtrado por STFT
// ------------------------------------------------------------
/** FFT complexa radix-2, in-place. inversa = true não divide por N. */
export function fft(re, im, inversa = false) {
  const N = re.length;
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let x = re[i]; re[i] = re[j]; re[j] = x;
      x = im[i]; im[i] = im[j]; im[j] = x;
    }
  }
  const sinal = inversa ? 1 : -1;
  for (let L = 2; L <= N; L <<= 1) {
    const ang = sinal * 2 * Math.PI / L;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    const meio = L >> 1;
    for (let i = 0; i < N; i += L) {
      let cr = 1, ci = 0;
      for (let k = 0; k < meio; k++) {
        const a = i + k, b = a + meio;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

function renderRuido(desc, sr, n, faixasEm) {
  const r = prng((desc.semente ^ 0xC0FFEE) >>> 0);
  // Ruído branco com margem de um quadro em cada lado.
  const ruido = new Float32Array(n + 2 * STFT_N);
  for (let i = 0; i < ruido.length; i++) ruido[i] = r() * 2 - 1;
  return { saida: filtrarPorMascara(ruido, desc, sr, n, faixasEm), omitidos: 0, itens: 0 };
}

/** Deixa passar só as faixas de faixasEm(t). `entrada` tem margem de
 *  STFT_N amostras antes e depois das n amostras úteis. */
function filtrarPorMascara(entrada, desc, sr, n, faixasEm) {
  const { t0, t1 } = desc;
  const N = STFT_N, H = STFT_HOP;
  const saida = new Float64Array(n);

  const janela = new Float64Array(N);
  for (let i = 0; i < N; i++) janela[i] = Math.sin(Math.PI * (i + 0.5) / N);
  const ganhoOLA = 1 / (N / H / 2);  // soma de sen² com sobreposição N/H

  const re = new Float64Array(N), im = new Float64Array(N);
  const pesos = new Float64Array(N / 2 + 1);
  const df = sr / N;
  const eps = 1e-6;

  for (let s = H - N; s < n; s += H) {
    // Quadros além das extremidades usam a máscara da extremidade,
    // para que o início e o fim do objeto não sejam arredondados.
    const tC = Math.min(t1 - eps, Math.max(t0 + eps, t0 + (s + N / 2) / sr));
    const ints = faixasEm(tC);
    if (!ints.length) continue;

    pesos.fill(0);
    for (const [la, lb] of ints) {
      const fa = Math.pow(2, la), fb = Math.min(Math.pow(2, lb), sr / 2);
      const kA = Math.max(1, Math.floor(fa / df - 0.5));
      const kB = Math.min(N / 2, Math.ceil(fb / df + 0.5));
      for (let k = kA; k <= kB; k++) {
        const cob = Math.min((k + 0.5) * df, fb) - Math.max((k - 0.5) * df, fa);
        if (cob > 0) pesos[k] += cob / df;
      }
    }

    for (let i = 0; i < N; i++) {
      re[i] = entrada[s + N + i] * janela[i];
      im[i] = 0;
    }
    fft(re, im);
    // Raiz do peso: a potência é proporcional à largura coberta.
    re[0] = im[0] = 0;
    for (let k = 1; k < N / 2; k++) {
      const g = Math.sqrt(Math.min(1, pesos[k]));
      re[k] *= g; im[k] *= g;
      re[N - k] *= g; im[N - k] *= g;
    }
    const gN = Math.sqrt(Math.min(1, pesos[N / 2]));
    re[N / 2] *= gN; im[N / 2] *= gN;
    fft(re, im, true);

    for (let i = 0; i < N; i++) {
      const idx = s + i;
      if (idx >= 0 && idx < n) saida[idx] += re[i] / N * janela[i] * ganhoOLA;
    }
  }
  return saida;
}

// ------------------------------------------------------------
// Automação: parâmetros de grão
// ------------------------------------------------------------
/** Parâmetros do grão como funções do tempo (em s e frações). */
function parametrosGrao(desc) {
  const t = desc.timbre, a = desc.auto;
  const fDur = funcaoTimbre(a, 'duracaoGraoMs', t.duracaoGraoMs ?? 30);
  const fAleat = funcaoTimbre(a, 'aleatoriedadeGrao', t.aleatoriedadeGrao ?? 0);
  const fSuav = funcaoTimbre(a, 'suavizacaoEnv', t.suavizacaoEnv ?? 50);
  const fSobrep = funcaoTimbre(a, 'sobreposicao', t.sobreposicao ?? 10);
  return {
    dur: (x) => Math.max(0.002, fDur(x) / 1000),
    aleat: (x) => Math.max(0, Math.min(1, fAleat(x) / 100)),
    suav: (x) => Math.min(100, Math.max(0, fSuav(x))) / 100,
    sobrep: (x) => Math.max(0, Math.min(0.95, fSobrep(x) / 100)),
  };
}

/** Densidade de grãos. Com curva, sorteia na densidade máxima e aceita
 *  cada grão com probabilidade dens(t)/máx. (sem curva, aceita todos e
 *  não consome sorteios: o resultado é o de sempre). */
function densidadeVariavel(desc, r) {
  const t = desc.timbre;
  const padrao = Math.max(0.1, t.densidadeGraos ?? DENSIDADE_GRAOS_PADRAO);
  const c = desc.auto && desc.auto.densidadeGraos;
  if (!c) return { dens: padrao, aceitar: () => true };
  const f = funcaoTimbre(desc.auto, 'densidadeGraos', padrao);
  const val = (x) => Math.max(0.1, f(x));
  let max = 0.1;
  for (const p of c.pts) max = Math.max(max, p.v);
  for (let i = 0; i <= 200; i++) max = Math.max(max, val(desc.t0 + (desc.t1 - desc.t0) * i / 200));
  return { dens: max, aceitar: (x) => r() * max < val(x) };
}

// ------------------------------------------------------------
// Automação: espectros variáveis no tempo
// ------------------------------------------------------------
const temAuto = (desc, chaves) => !!desc.auto && chaves.some(k => desc.auto[k]);
const CHAVES_MOLDE = { fm: ['razao', 'indice'], aditiva: ['nHarm', 'inclinacao'] };
const CHAVES_ESCULPIDO = {
  fm: ['razao', 'indice', 'referencia'],
  aditiva: ['nHarm', 'inclinacao', 'nivel', 'fundOrig', 'nHarmEsp', 'inclinacaoEsp', 'nivelEsp', 'fundEsp'],
};
function moldeAutomatizado(desc) {
  const ch = CHAVES_MOLDE[desc.timbre.tipo];
  return !!ch && temAuto(desc, ch);
}
function esculpidoAutomatizado(desc) {
  const ch = CHAVES_ESCULPIDO[desc.timbre.tipo];
  return !!ch && temAuto(desc, ch);
}

/** Peso do harmônico h com nH (fracionário) harmônicos. */
const pesoHarm = (h, nH) => Math.max(0, Math.min(1, nH - (h - 1)));

/** Suavidade dos harmônicos (Aditiva): quando a curva de harmônicos muda,
 *  cada harmônico entra e sai em `rampa` pontos de controle, em vez de
 *  acompanhar a velocidade da curva. A subida começa quando o peso sobe;
 *  a descida termina quando ele cai (sempre por dentro, como a borda do
 *  esculpido), com forma de cosseno. P: pesos 0..1; devolve um novo vetor. */
export function suavizarPesos(P, rampa) {
  if (!(rampa > 1)) return P;
  const Q = P.length, passo = 1 / rampa;
  const G = Float64Array.from(P);
  for (let k = 1; k < Q; k++) G[k] = Math.min(G[k], G[k - 1] + passo);
  for (let k = Q - 2; k >= 0; k--) G[k] = Math.min(G[k], G[k + 1] + passo);
  for (let k = 0; k < Q; k++) {
    if (G[k] < P[k] && P[k] > 0) G[k] = P[k] * (0.5 - 0.5 * Math.cos(Math.PI * G[k] / P[k]));
  }
  return G;
}

/** Suavidade dos harmônicos em quadros de controle (0 = desligada). */
function rampaHarmonicos(timbre, sr) {
  const ms = Math.max(0, Math.min(2000, +(timbre && timbre.suavidadeHarmMs) || 0));
  return ms > 0 ? ms / 1000 * sr / CTRL_AMOSTRAS : 0;
}

/** Valores de uma função do tempo em cada quadro de controle. */
function porQuadro(fn, quadros, tq) {
  const v = new Float64Array(quadros);
  for (let k = 0; k < quadros; k++) v[k] = fn(tq(k));
  return v;
}

/** Tabela J_n(β) por quadro, n = 0..K. */
function tabelaBessel(beta, quadros) {
  let bMax = 0;
  for (let k = 0; k < quadros; k++) bMax = Math.max(bMax, beta[k]);
  const K = Math.min(400, Math.ceil(bMax) + 8);
  const J = [];
  for (let m = 0; m <= K; m++) J.push(new Float32Array(quadros));
  // β muda devagar (curvas de timbre): a tabela é calculada a cada
  // PASSO_BESSEL quadros (~21 ms) e interpolada linearmente entre eles.
  const PASSO_BESSEL = 16;
  const cache = new Map();
  const coluna = (k) => {
    const chave = Math.round(beta[k] * 1e4);
    let col = cache.get(chave);
    if (!col) {
      col = besselTodos(K, beta[k]);
      if (cache.size < 20000) cache.set(chave, col);
    }
    return col;
  };
  for (let k0 = 0; k0 < quadros; k0 += PASSO_BESSEL) {
    const k1 = Math.min(quadros - 1, k0 + PASSO_BESSEL);
    const c0 = coluna(k0), c1 = coluna(k1);
    for (let k = k0; k < (k1 === quadros - 1 ? quadros : k1); k++) {
      const u = k1 > k0 ? (k - k0) / (k1 - k0) : 0;
      for (let m = 0; m <= K; m++) J[m][k] = c0[m] + (c1[m] - c0[m]) * u;
    }
  }
  return { J, K };
}

/** Molde variável (relativo à fundamental): componentes c = 0..n-1;
 *  preencher(c, R, A) escreve por quadro o fator de frequência (com
 *  sinal) e a amplitude (com sinal). kFM(c) = índice da banda na FM. */
function moldeVariavel(desc, quadros, tq, sr) {
  const t = desc.timbre, a = desc.auto;
  if (t.tipo === 'fm') {
    const razao = porQuadro(funcaoTimbre(a, 'razao', t.razao ?? 2), quadros, tq);
    const indice = porQuadro(funcaoTimbre(a, 'indice', t.indice ?? 3), quadros, tq);
    const beta = new Float64Array(quadros);
    for (let k = 0; k < quadros; k++) {
      if (!(razao[k] > 0)) razao[k] = 2;
      beta[k] = Math.max(0, indice[k]) / razao[k];
    }
    const { J, K } = tabelaBessel(beta, quadros);
    return {
      n: 2 * K + 1, fm: true, kFM: (c) => c - K,
      preencher(c, R, A) {
        const kb = c - K, m = Math.abs(kb), sinal = (kb < 0 && m % 2 === 1) ? -1 : 1;
        for (let q = 0; q < quadros; q++) { R[q] = 1 + kb * razao[q]; A[q] = sinal * J[m][q]; }
      },
    };
  }
  if (t.tipo === 'aditiva') {
    const nH = porQuadro(funcaoTimbre(a, 'nHarm', t.nHarm ?? 6), quadros, tq);
    const incl = porQuadro(funcaoTimbre(a, 'inclinacao', t.inclinacao ?? 1.5), quadros, tq);
    let nMax = 1;
    for (let k = 0; k < quadros; k++) { nH[k] = Math.max(1, Math.min(32, nH[k])); nMax = Math.max(nMax, nH[k]); }
    const rampa = rampaHarmonicos(t, sr);
    return {
      n: Math.ceil(nMax - 1e-9), fm: false,
      preencher(c, R, A) {
        const h = c + 1;
        const P = new Float64Array(quadros);
        for (let q = 0; q < quadros; q++) P[q] = pesoHarm(h, nH[q]);
        const W = suavizarPesos(P, rampa);
        for (let q = 0; q < quadros; q++) { R[q] = h; A[q] = W[q] / Math.pow(h, incl[q]); }
      },
    };
  }
  return { n: 1, fm: false, preencher(c, R, A) { R.fill(1); A.fill(1); } };
}

/** Portão (0/1 por quadro) → rampas em cosseno, por dentro da área.
 *  Com n (amostras do objeto), o início e o fim do objeto contam como
 *  borda: o quadro 0 e os quadros a partir da última amostra ficam em 0,
 *  como no cálculo sem curvas. */
function suavizarPortao(G, passo, n = 0) {
  const Q = G.length;
  if (n > 0) {
    G[0] = 0;
    for (let k = Math.ceil((n - 1) / CTRL_AMOSTRAS); k < Q; k++) G[k] = 0;
  }
  for (let k = 1; k < Q; k++) G[k] = Math.min(G[k], G[k - 1] + passo);
  for (let k = Q - 2; k >= 0; k--) G[k] = Math.min(G[k], G[k + 1] + passo);
  for (let k = 0; k < Q; k++) if (G[k] > 0 && G[k] < 1) G[k] = 0.5 - 0.5 * Math.cos(Math.PI * G[k]);
}

/** Oscilador com incremento de fase W (rad/amostra, com sinal) e ganho G
 *  dados por quadro de CTRL_AMOSTRAS, interpolados linearmente.
 *  Devolve as amostras efetivamente calculadas (custo). */
function somarComponente(saida, W, G, fase) {
  const H = CTRL_AMOSTRAS, n = saida.length;
  let w0 = W[0], g0 = G[0], custo = 0;
  for (let k = 0, ini = 0; ini < n; k++, ini += H) {
    const w1 = W[k + 1], g1 = G[k + 1];
    const dw = (w1 - w0) / H;
    if (g0 !== 0 || g1 !== 0) {
      let zr = Math.cos(fase), zi = Math.sin(fase);
      let rr = Math.cos(w0), ri = Math.sin(w0);
      const qr = Math.cos(dw), qi = Math.sin(dw);
      const dg = (g1 - g0) / H;
      let g = g0;
      const fim = Math.min(n, ini + H);
      for (let i = ini; i < fim; i++) {
        saida[i] += g * zi;
        g += dg;
        const nz = zr * rr - zi * ri;
        zi = zr * ri + zi * rr;
        zr = nz;
        const nr = rr * qr - ri * qi;
        ri = rr * qi + ri * qr;
        rr = nr;
      }
      custo += fim - ini;
    }
    fase += H * w0 + dw * H * (H - 1) / 2;
    if (fase > 1e6 || fase < -1e6) fase %= 2 * Math.PI;
    w0 = w1; g0 = g1;
  }
  return custo;
}

/** Instante de cada quadro de controle, limitado ao objeto. */
function instanteDoQuadro(desc, sr) {
  const eps = 1e-6;
  return (k) => Math.min(desc.t1 - eps, Math.max(desc.t0 + eps, desc.t0 + k * CTRL_AMOSTRAS / sr));
}

/** Intervalos (log2 f) do polígono em cada quadro, e teste de pertinência. */
function mascaraPorQuadro(poly, quadros, tq) {
  const ints = [];
  for (let k = 0; k < quadros; k++) ints.push(intervalosEmTempo(poly, tq(k)));
  return (k, l) => {
    for (const [a, b] of ints[k]) if (l >= a && l <= b) return true;
    return false;
  };
}

function renderGlissDinamico(desc, sr, n, poly) {
  const saida = new Float64Array(n);
  const { linhas, ganhos, N, quadros } = calcularTrajetorias(desc, sr, n, poly);
  const tq = instanteDoQuadro(desc, sr);
  const molde = moldeVariavel(desc, quadros, tq, sr);
  const r = prng((desc.semente ^ 0x41C64E6D) >>> 0);
  const R = new Float64Array(quadros), A = new Float64Array(quadros);
  const W = new Float64Array(quadros), G = new Float64Array(quadros);
  const kW = 2 * Math.PI / sr;
  let custo = 0, omitidos = 0;
  for (let i = 0; i < N; i++) {
    const fc = r() * 2 * Math.PI, fm = r() * 2 * Math.PI;
    const L = linhas[i], Gt = ganhos[i];
    for (let c = 0; c < molde.n; c++) {
      const fase = molde.fm ? fc + molde.kFM(c) * fm : r() * 2 * Math.PI;
      if (custo > ORCAMENTO_AMOSTRAS) { omitidos++; continue; }
      molde.preencher(c, R, A);
      for (let k = 0; k < quadros; k++) {
        const f = R[k] * Math.pow(2, L[k]);
        W[k] = kW * f;
        G[k] = A[k] * Gt[k] * ganhoDeFaixa(Math.abs(f), sr);
      }
      custo += somarComponente(saida, W, G, fase);
    }
  }
  return { saida, omitidos, itens: N * molde.n };
}

function renderClusterDinamico(desc, sr, n, poly, lMin, lMax) {
  const saida = new Float64Array(n);
  const fTeto = Math.min(Math.pow(2, lMax), sr * 0.49);
  const vozes = gradeDeAlturas(desc.quant, Math.pow(2, lMin), fTeto);
  const quadros = Math.ceil(n / CTRL_AMOSTRAS) + 2;
  const tq = instanteDoQuadro(desc, sr);
  const dentro = mascaraPorQuadro(poly, quadros, tq);
  const molde = moldeVariavel(desc, quadros, tq, sr);
  const r = prng((desc.semente ^ 0x2F0B4A87) >>> 0);
  const R = new Float64Array(quadros), A = new Float64Array(quadros);
  const W = new Float64Array(quadros), G = new Float64Array(quadros);
  const portaoV = new Uint8Array(quadros);
  const passo = CTRL_AMOSTRAS / Math.max(1, fadeDaBorda(desc) * sr);
  const kW = 2 * Math.PI / sr;
  let custo = 0, omitidos = 0, itens = 0;
  for (const fV of vozes) {
    const lV = Math.log2(fV);
    let algum = false;
    for (let k = 0; k < quadros; k++) { portaoV[k] = dentro(k, lV) ? 1 : 0; algum = algum || portaoV[k] === 1; }
    const fc = r() * 2 * Math.PI, fm = r() * 2 * Math.PI;
    for (let c = 0; c < molde.n; c++) {
      const fase = molde.fm ? fc + molde.kFM(c) * fm : r() * 2 * Math.PI;
      if (!algum) continue;
      molde.preencher(c, R, A);
      let soa = false;
      for (let k = 0; k < quadros; k++) {
        const f = fV * R[k], af = Math.abs(f);
        W[k] = kW * f;
        const ok = portaoV[k] && af >= F_AUDIVEL_MIN && af <= fTeto && A[k] !== 0 &&
                   dentro(k, Math.log2(af));
        G[k] = ok ? 1 : 0;
        soa = soa || ok;
      }
      if (!soa) continue;
      if (custo > ORCAMENTO_AMOSTRAS) { omitidos++; continue; }
      suavizarPortao(G, passo, n);
      for (let k = 0; k < quadros; k++) G[k] *= A[k];
      custo += somarComponente(saida, W, G, fase);
      itens++;
    }
  }
  return { saida, omitidos, itens };
}

function renderEsculpidoDinamico(desc, sr, n, poly) {
  const t = desc.timbre, a = desc.auto;
  const fs = (desc.vertices || []).map(v => v.f).filter(f => f > 0);
  const fMin = Math.min(...fs), fMax = Math.max(...fs);
  const fTeto = sr * 0.49;
  const quadros = Math.ceil(n / CTRL_AMOSTRAS) + 2;
  const tq = instanteDoQuadro(desc, sr);
  const dentro = mascaraPorQuadro(poly, quadros, tq);
  const fadeS = Math.max(FADE_S, Math.max(0, Math.min(2000, desc.suavidadeBordaMs ?? 150)) / 1000);
  const passo = CTRL_AMOSTRAS / Math.max(1, fadeS * sr);
  const r = prng((desc.semente ^ 0x5E5C0175) >>> 0);
  const F = new Float64Array(quadros), A = new Float64Array(quadros);
  const W = new Float64Array(quadros), G = new Float64Array(quadros);
  const kW = 2 * Math.PI / sr;

  // Componentes: { fase, preencher(F, A) } com F em Hz (com sinal).
  const comps = [];
  if (t.tipo === 'fm') {
    const razao = porQuadro(funcaoTimbre(a, 'razao', t.razao ?? 2), quadros, tq);
    const indice = porQuadro(funcaoTimbre(a, 'indice', t.indice ?? 3), quadros, tq);
    const alvo = porQuadro(funcaoTimbre(a, 'referencia',
      freqConfigurada(t.portadoraAuto, t.portadora, (fMin + fMax) / 2)), quadros, tq);
    const beta = new Float64Array(quadros), fc = new Float64Array(quadros);
    const cacheFc = new Map();
    for (let k = 0; k < quadros; k++) {
      if (!(razao[k] > 0)) razao[k] = 2;
      indice[k] = Math.max(0, indice[k]);
      beta[k] = indice[k] / razao[k];
      if (t.referencia === 'centro' && alvo[k] > 0) {
        // Centro fixo no alvo: a portadora acompanha razão e índice.
        const chave = `${razao[k].toFixed(5)}|${indice[k].toFixed(5)}|${alvo[k].toFixed(4)}`;
        let v = cacheFc.get(chave);
        if (v == null) {
          v = portadoraDoMolde(espectroFM(razao[k], indice[k]), alvo[k], sr);
          if (cacheFc.size < 20000) cacheFc.set(chave, v);
        }
        fc[k] = v;
      } else fc[k] = alvo[k];
    }
    const { J, K } = tabelaBessel(beta, quadros);
    // A sequência de sorteios não depende do número de bandas.
    const faseC = r() * 2 * Math.PI, faseM = r() * 2 * Math.PI;
    for (let kb = -K; kb <= K; kb++) {
      const m = Math.abs(kb), sinal = (kb < 0 && m % 2 === 1) ? -1 : 1;
      comps.push({ fase: faseC + kb * faseM, preencher(F, A) {
        for (let q = 0; q < quadros; q++) { F[q] = fc[q] * (1 + kb * razao[q]); A[q] = sinal * J[m][q]; }
      } });
    }
  } else {
    const espelho = t.espelho === true;
    const original = t.original !== false || !espelho;
    const nivel = (v) => Math.max(0, Math.min(100, v)) / 100;
    const f1 = porQuadro(funcaoTimbre(a, 'fundOrig', freqConfigurada(t.fundOrigAuto, t.fundOrig, fMin)), quadros, tq);
    const f2 = porQuadro(funcaoTimbre(a, 'fundEsp', freqConfigurada(t.fundEspAuto, t.fundEsp, fMax)), quadros, tq);
    const forma = (chN, chI, chV, nPad, iPad, vPad) => {
      const nH = porQuadro(funcaoTimbre(a, chN, nPad), quadros, tq);
      const incl = porQuadro(funcaoTimbre(a, chI, iPad), quadros, tq);
      const niv = porQuadro(funcaoTimbre(a, chV, vPad), quadros, tq);
      let nMax = 1;
      for (let k = 0; k < quadros; k++) {
        nH[k] = Math.max(1, Math.min(MAX_HARM_ESCULPIDO, nH[k]));
        nMax = Math.max(nMax, nH[k]);
        niv[k] = nivel(niv[k]);
      }
      return { nH, incl, niv, nMax: Math.ceil(nMax - 1e-9) };
    };
    const rampa = rampaHarmonicos(t, sr);
    const pesosSuaves = (h, nH) => {
      const P = new Float64Array(quadros);
      for (let q = 0; q < quadros; q++) P[q] = pesoHarm(h, nH[q]);
      return suavizarPesos(P, rampa);
    };
    if (original) {
      const o = forma('nHarm', 'inclinacao', 'nivel', t.nHarm ?? 6, t.inclinacao ?? 1.5, t.nivel ?? 100);
      for (let h = 1; h <= o.nMax; h++) {
        comps.push({ fase: r() * 2 * Math.PI, preencher(F, A) {
          const W = pesosSuaves(h, o.nH);
          for (let q = 0; q < quadros; q++) {
            F[q] = f1[q] * h; A[q] = o.niv[q] * W[q] / Math.pow(h, o.incl[q]);
          }
        } });
      }
    }
    if (espelho) {
      const e = forma('nHarmEsp', 'inclinacaoEsp', 'nivelEsp', t.nHarmEsp ?? 6, t.inclinacaoEsp ?? 1.5, t.nivelEsp ?? 100);
      const emHz = t.tipoEspelho === 'hz';
      for (let h = 1; h <= e.nMax; h++) {
        comps.push({ fase: r() * 2 * Math.PI, preencher(F, A) {
          const W = pesosSuaves(h, e.nH);
          for (let q = 0; q < quadros; q++) {
            F[q] = emHz ? f2[q] - (h - 1) * f1[q] : f2[q] / h;
            A[q] = e.niv[q] * W[q] / Math.pow(h, e.incl[q]);
          }
        } });
      }
    }
  }

  const saida = new Float64Array(n);
  let custo = 0, omitidos = 0, itens = 0;
  for (const cp of comps) {
    cp.preencher(F, A);
    let soa = false;
    for (let k = 0; k < quadros; k++) {
      const af = Math.abs(F[k]);
      W[k] = kW * F[k];
      const ok = af >= F_AUDIVEL_MIN && af <= fTeto && Math.abs(A[k]) >= AMP_MIN * 1e-3 &&
                 dentro(k, Math.log2(af));
      G[k] = ok ? 1 : 0;
      soa = soa || ok;
    }
    if (!soa) continue;
    if (custo > ORCAMENTO_AMOSTRAS) { omitidos++; continue; }
    suavizarPortao(G, passo, n);
    for (let k = 0; k < quadros; k++) G[k] *= A[k];
    custo += somarComponente(saida, W, G, cp.fase);
    itens++;
  }
  return { saida, omitidos, itens };
}

// ------------------------------------------------------------
// Render: espectro esculpido
// ------------------------------------------------------------
/** Frequência manual (Hz) ou, em modo automático, a do polígono. */
function freqConfigurada(auto, manual, padrao) {
  return (auto === false && manual > 0) ? manual : padrao;
}

/** Portadora da FM do espectro esculpido. Com referencia 'centro', o
 *  centroide (ponderado pela amplitude) das bandas que soam cai em
 *  `alvo`. As bandas fora de [F_AUDIVEL_MIN, sr·0,49] são descartadas,
 *  e quais ficam depende de fc: por isso o cálculo é refeito até
 *  estabilizar. Também usada pelo painel. */
export function portadoraEsculpido(timbre, alvo, sr) {
  if (timbre.referencia !== 'centro' || !(alvo > 0)) return alvo;
  return portadoraDoMolde(espectroFM(timbre.razao ?? 2, timbre.indice ?? 3), alvo, sr);
}

/** Portadora que põe em `alvo` o centroide das bandas audíveis do molde. */
function portadoraDoMolde(molde, alvo, sr) {
  const fTeto = sr * 0.49;
  const centroide = (ps) => {
    let sa = 0, sar = 0;
    for (const p of ps) { sa += p.a; sar += p.a * p.r; }
    return sa > 0 ? sar / sa : 1;
  };
  let fc = alvo / centroide(molde);
  for (let i = 0; i < 12; i++) {
    const soam = molde.filter(p => fc * p.r >= F_AUDIVEL_MIN && fc * p.r <= fTeto);
    if (!soam.length) break;
    const novo = alvo / centroide(soam);
    if (Math.abs(novo - fc) <= 1e-9 * fc) break;
    fc = novo;
  }
  return fc;
}

/** Parciais do som base: frequências absolutas e amplitudes. */
export function parciaisEsculpido(timbre, fMin, fMax, sr) {
  const fTeto = sr * 0.49;
  const out = [];
  if (timbre.tipo === 'fm') {
    const alvo = freqConfigurada(timbre.portadoraAuto, timbre.portadora, (fMin + fMax) / 2);
    const fc = portadoraEsculpido(timbre, alvo, sr);
    for (const p of espectroFM(timbre.razao ?? 2, timbre.indice ?? 3)) {
      const f = fc * p.r;
      if (f >= F_AUDIVEL_MIN && f <= fTeto) out.push({ f, a: p.a });
    }
  } else {  // aditiva (também o recurso para timbres não aceitos)
    const nHarm = (v) => Math.max(1, Math.min(MAX_HARM_ESCULPIDO, Math.round(v ?? 6)));
    const nivel = (v) => Math.max(0, Math.min(100, v ?? 100)) / 100;
    const espelho = timbre.espelho === true;
    // Sem nenhuma forma ligada, vale a original (não deixa o objeto mudo).
    const original = timbre.original !== false || !espelho;
    const f1 = freqConfigurada(timbre.fundOrigAuto, timbre.fundOrig, fMin);
    const f2 = freqConfigurada(timbre.fundEspAuto, timbre.fundEsp, fMax);
    if (original) {
      const nH = nHarm(timbre.nHarm), incl = timbre.inclinacao ?? 1.5;
      const g = nivel(timbre.nivel);
      for (let h = 1; h <= nH; h++) {
        const f = f1 * h;
        if (f > fTeto) break;
        const a = g / Math.pow(h, incl);
        if (a >= AMP_MIN) out.push({ f, a });
      }
    }
    if (espelho) {
      const nH = nHarm(timbre.nHarmEsp), incl = timbre.inclinacaoEsp ?? 1.5;
      const g = nivel(timbre.nivelEsp);
      const emHz = timbre.tipoEspelho === 'hz';
      for (let h = 1; h <= nH; h++) {
        const f = emHz ? f2 - (h - 1) * f1 : f2 / h;
        if (f < F_AUDIVEL_MIN) break;  // as duas séries só descem
        if (f > fTeto) continue;
        const a = g / Math.pow(h, incl);
        if (a >= AMP_MIN) out.push({ f, a });
      }
    }
  }
  return out;
}

function renderEsculpido(desc, sr, n, poly) {
  const { t0, t1 } = desc;
  const fs = (desc.vertices || []).map(v => v.f).filter(f => f > 0);
  const fMin = Math.min(...fs), fMax = Math.max(...fs);
  const r = prng((desc.semente ^ 0x5E5C0175) >>> 0);
  const parciais = parciaisEsculpido(desc.timbre, fMin, fMax, sr);
  const fadeS = Math.max(0, Math.min(2000, desc.suavidadeBordaMs ?? 150)) / 1000;

  // Filtro: cada parcial soa nos trechos em que sua frequência está
  // dentro do polígono; somarParcial aplica ataque e release por dentro.
  const lista = [];
  for (const p of parciais) {
    const fase = r() * 2 * Math.PI;  // sorteada sempre: não depende do filtro
    const segs = intersecao(intervalosEmAltura(poly, Math.log2(p.f)), [[t0, t1]])
      .filter(([a, b]) => b - a >= SEGMENTO_MIN_S);
    if (segs.length) lista.push({ f: p.f, a: p.a, fase, segs });
  }

  const saida = new Float64Array(n);
  lista.sort((a, b) => b.a - a.a);
  let custo = 0, omitidos = 0;
  for (const p of lista) {
    custo += p.segs.reduce((s, [a, b]) => s + (b - a), 0) * sr;
    if (custo > ORCAMENTO_AMOSTRAS) { omitidos++; continue; }
    somarParcial(saida, p, sr, t0, Math.max(FADE_S, fadeS));
  }
  return { saida, omitidos, itens: lista.length };
}

// ------------------------------------------------------------
// Render: glissando
// ------------------------------------------------------------
function numeroDeTrajetorias(desc) {
  return Math.max(2, Math.min(100, Math.round(desc.nGliss ?? 24)));
}

/** Calcula as N trajetórias na taxa de controle.
 *  linhas[i][k] = log2(f); ganhos[i][k] = 0..1 (fecha nos saltos). */
function calcularTrajetorias(desc, sr, n, poly) {
  const { t0, t1 } = desc;
  const N = numeroDeTrajetorias(desc);
  const quadros = Math.ceil(n / CTRL_AMOSTRAS) + 2;
  const linhas = [], ganhos = [];
  for (let i = 0; i < N; i++) {
    linhas.push(new Float64Array(quadros));
    ganhos.push(new Float32Array(quadros));
  }
  const eps = 1e-6;
  for (let k = 0; k < quadros; k++) {
    const t = Math.min(t1 - eps, Math.max(t0 + eps, t0 + k * CTRL_AMOSTRAS / sr));
    const ints = intervalosEmTempo(poly, t);
    for (let i = 0; i < N; i++) {
      const l = alturaNaProporcao(ints, i / (N - 1));
      if (l == null) {
        linhas[i][k] = k > 0 ? linhas[i][k - 1] : 0;
      } else {
        linhas[i][k] = l;
        ganhos[i][k] = 1;
      }
    }
  }
  // Salto brusco (ex.: degrau vertical): silencia ao redor e suaviza,
  // para a linha reaparecer na nova altura sem clique.
  const passoG = CTRL_AMOSTRAS / Math.max(1, FADE_S * sr);
  for (let i = 0; i < N; i++) {
    const L = linhas[i], G = ganhos[i];
    for (let k = 1; k < quadros; k++) {
      if (Math.abs(L[k] - L[k - 1]) > SALTO_OITAVAS) { G[k - 1] = 0; G[k] = 0; }
    }
    for (let k = 1; k < quadros; k++) G[k] = Math.min(G[k], G[k - 1] + passoG);
    for (let k = quadros - 2; k >= 0; k--) G[k] = Math.min(G[k], G[k + 1] + passoG);
  }
  return { linhas, ganhos, N, quadros };
}

/** Atenua parciais inaudíveis (< 20 Hz) ou perto de Nyquist. */
function ganhoDeFaixa(f, sr) {
  const alto = (0.49 * sr - f) / (0.04 * sr);
  const baixo = (f - 10) / 10;
  return Math.max(0, Math.min(1, alto, baixo));
}

function somarParcialMovel(saida, L, G, r, a, fase, sr) {
  const H = CTRL_AMOSTRAS;
  const n = saida.length;
  const kW = 2 * Math.PI * r / sr;
  let f0 = r * Math.pow(2, L[0]);
  let w0 = kW * Math.pow(2, L[0]);
  let g0 = a * G[0] * ganhoDeFaixa(f0, sr);
  for (let k = 0, ini = 0; ini < n; k++, ini += H) {
    const f1 = r * Math.pow(2, L[k + 1]);
    const w1 = kW * Math.pow(2, L[k + 1]);
    const g1 = a * G[k + 1] * ganhoDeFaixa(f1, sr);
    const dw = (w1 - w0) / H;
    if (g0 > 0 || g1 > 0) {
      // z = e^{i·fase}, avançado por r = e^{i·w}; r avança por q = e^{i·dw}.
      let zr = Math.cos(fase), zi = Math.sin(fase);
      let rr = Math.cos(w0), ri = Math.sin(w0);
      const qr = Math.cos(dw), qi = Math.sin(dw);
      const dg = (g1 - g0) / H;
      let g = g0;
      const fim = Math.min(n, ini + H);
      for (let i = ini; i < fim; i++) {
        saida[i] += g * zi;
        g += dg;
        const nz = zr * rr - zi * ri;
        zi = zr * ri + zi * rr;
        zr = nz;
        const nr = rr * qr - ri * qi;
        ri = rr * qi + ri * qr;
        rr = nr;
      }
    }
    fase += H * w0 + dw * H * (H - 1) / 2;
    if (fase > 1e6) fase %= 2 * Math.PI;
    w0 = w1; g0 = g1;
  }
}

function renderGlissParciais(desc, sr, n, poly) {
  const saida = new Float64Array(n);
  const { linhas, ganhos, N } = calcularTrajetorias(desc, sr, n, poly);
  const molde = moldeEspectral(desc.timbre).slice().sort((a, b) => b.a - a.a);
  const r = prng((desc.semente ^ 0x41C64E6D) >>> 0);
  const itens = [];
  for (let i = 0; i < N; i++) {
    for (const p of molde) itens.push({ i, r: p.r, a: p.a, fase: r() * 2 * Math.PI });
  }
  itens.sort((x, y) => y.a - x.a);
  let custo = 0, omitidos = 0;
  for (const it of itens) {
    custo += n;
    if (custo > ORCAMENTO_AMOSTRAS) { omitidos++; continue; }
    somarParcialMovel(saida, linhas[it.i], ganhos[it.i], it.r, it.a, it.fase, sr);
  }
  return { saida, omitidos, itens: itens.length };
}

function renderGlissGranular(desc, sr, n, poly, fonte) {
  const { t0, t1, timbre } = desc;
  const saida = new Float64Array(n);
  const { linhas, ganhos, N } = calcularTrajetorias(desc, sr, n, poly);
  const r = prng((desc.semente ^ 0x3C6EF372) >>> 0);
  const pg = parametrosGrao(desc);
  const { dens, aceitar } = densidadeVariavel(desc, r);
  const porLinha = Math.min(MAX_GRAOS / N, Math.ceil(dens * (t1 - t0)));
  const incremento = (l) => 2 * Math.PI * Math.pow(2, l) / sr;
  const cursor = fonte ? criarCursor(timbre, fonte, desc.semente, desc) : null;
  let itens = 0;
  for (let i = 0; i < N; i++) {
    const L = linhas[i], G = ganhos[i];
    for (let c = 0; c < porLinha; c++) {
      const centro = r() * n;
      const fase = r() * 2 * Math.PI;
      const tC = t0 + centro / sr;
      const durBase = pg.dur(tC), aleat = pg.aleat(tC), suav = pg.suav(tC);
      const dur = Math.max(0.002, durBase * (1 + aleat * (r() * 2 - 1))) * sr;
      if (!aceitar(tC)) continue;
      const ini = Math.max(0, Math.round(centro - dur / 2));
      const fim = Math.min(n, Math.round(centro + dur / 2));
      const tam = fim - ini;
      if (tam < 8) continue;
      const kA = Math.floor(ini / CTRL_AMOSTRAS), kB = Math.floor((fim - 1) / CTRL_AMOSTRAS);
      if (G[kA] < 0.5 || G[kB] < 0.5) continue;
      if (Math.pow(2, Math.max(L[kA], L[kB])) > sr * 0.49) continue;
      if (fonte) {
        const inicio = cursor(t0 + ini / sr);
        const dom = dominanteEm(fonte, inicio);
        const soFiltro = somenteFiltro(timbre, fonte);
        const taxa0 = soFiltro ? 1 : transposicao(Math.pow(2, L[kA]), dom);
        const taxa1 = soFiltro ? 1 : transposicao(Math.pow(2, L[kB]), dom);
        somarGraoFonte(saida, ini, tam, taxa0, taxa1, inicio, fonte, suav, sr);
      } else {
        somarGrao(saida, ini, tam, incremento(L[kA]), incremento(L[kB]), fase, suav, sr);
      }
      itens++;
    }
  }
  return { saida, omitidos: 0, itens };
}

/** Nota com arquivo de áudio: fluxo regular de grãos na altura do evento. */
function renderNotaGranular(desc, sr, n, fonte) {
  const { t0, t1, f, timbre } = desc;
  const saida = new Float64Array(n);
  const r = prng((desc.semente ^ 0x6C8E9CF5) >>> 0);
  const pg = parametrosGrao(desc);
  const cursor = criarCursor(timbre, fonte, desc.semente, desc);
  let itens = 0;
  for (let tG = t0, passo = 0; tG < t1; tG += passo) {
    const durBase = pg.dur(tG), aleat = pg.aleat(tG), suav = pg.suav(tG);
    passo = Math.max(0.002, durBase * (1 - pg.sobrep(tG)));
    const d = Math.max(0.002, durBase * (1 + aleat * (r() * 2 - 1)));
    const L = Math.round(Math.min(d, t1 - tG) * sr);
    if (L < 8) continue;
    const inicio = cursor(tG);
    const taxa = somenteFiltro(timbre, fonte) ? 1 : transposicao(f, dominanteEm(fonte, inicio));
    somarGraoFonte(saida, Math.round((tG - t0) * sr), L, taxa, taxa, inicio, fonte, suav, sr);
    itens++;
  }
  return { saida, omitidos: 0, itens };
}

/** Bandas de ruído centradas em cada trajetória, inclusive nos vértices,
 *  onde a área tem largura zero. */
function faixasDoGliss(desc, poly) {
  const N = numeroDeTrajetorias(desc);
  const larguraSt = Math.max(0.1, desc.timbre.larguraBandaSt ?? LARGURA_BANDA_PADRAO_ST);
  const meia = larguraSt / 24;  // semitons → metade em oitavas
  return (t) => {
    const ints = intervalosEmTempo(poly, t);
    const out = [];
    for (let i = 0; i < N; i++) {
      const l = alturaNaProporcao(ints, i / (N - 1));
      if (l != null) out.push([l - meia, l + meia]);
    }
    return out;
  };
}

// ------------------------------------------------------------
// Entrada
// ------------------------------------------------------------
function picoDe(sinal) {
  let pico = 0;
  for (let i = 0; i < sinal.length; i++) {
    const v = Math.abs(sinal[i]);
    if (v > pico) pico = v;
  }
  return pico;
}

/** desc: { modo, vertices, timbre, quant, semente, t0, t1, nGliss, suavidadeBordaMs, f }.
 *  fonte: { dados, sr, analise } quando o grão vem de um arquivo.
 *  Devolve { dados: Float32Array, omitidos, itens, pico }. */
export function renderizarContinuo(desc, sr, fonte = null) {
  const n = Math.max(1, Math.round((desc.t1 - desc.t0) * sr));
  const poly = poligonoLog(desc.vertices || []);
  const ls = poly.map(p => p.l);
  const lMin = Math.min(...ls), lMax = Math.max(...ls);

  let res;
  if (desc.modo === 'nota') {
    res = renderNotaGranular(desc, sr, n, fonte);
  } else if (desc.modo === 'esculpido') {
    res = esculpidoAutomatizado(desc) ? renderEsculpidoDinamico(desc, sr, n, poly)
                                      : renderEsculpido(desc, sr, n, poly);
  } else if (desc.modo === 'gliss') {
    if (desc.timbre.tipo === 'ruido') res = renderRuido(desc, sr, n, faixasDoGliss(desc, poly));
    else if (desc.timbre.tipo === 'granular') res = renderGlissGranular(desc, sr, n, poly, fonte);
    else if (moldeAutomatizado(desc)) res = renderGlissDinamico(desc, sr, n, poly);
    else res = renderGlissParciais(desc, sr, n, poly);
  } else if (desc.timbre.tipo === 'ruido') {
    res = renderRuido(desc, sr, n, (t) => intervalosEmTempo(poly, t));
  } else if (desc.timbre.tipo === 'granular') {
    res = renderGranular(desc, sr, n, poly, lMin, lMax, fonte);
  } else if (moldeAutomatizado(desc)) res = renderClusterDinamico(desc, sr, n, poly, lMin, lMax);
  else res = renderCluster(desc, sr, n, poly, lMin, lMax);

  // Máscara do polígono: sempre na massa sonora com arquivo; em todos os
  // tipos quando a transposição está desligada.
  const soFiltro = somenteFiltro(desc.timbre, fonte);
  let picoAntesDoFiltro = null;
  if (fonte && (soFiltro || desc.modo === 'continuo')) {
    if (soFiltro) picoAntesDoFiltro = picoDe(res.saida);
    const entrada = new Float32Array(n + 2 * STFT_N);
    entrada.set(res.saida, STFT_N);
    res.saida = filtrarPorMascara(entrada, desc, sr, n, (t) => intervalosEmTempo(poly, t));
  }

  const { saida } = res;

  // Bordas do objeto: evita clique nos extremos do buffer.
  const F = Math.min(Math.round(FADE_S * sr), n >> 1);
  for (let i = 0; i < F; i++) {
    const g = 0.5 - 0.5 * Math.cos(Math.PI * i / F);
    saida[i] *= g; saida[n - 1 - i] *= g;
  }

  const pico = picoDe(saida);
  // Sem transposição, a referência é o material antes do filtro: o que a
  // máscara retirou não é compensado.
  const referencia = picoAntesDoFiltro ?? pico;
  const k = referencia > 1e-9 ? ALVO_PICO / referencia : 0;
  const dados = new Float32Array(n);
  for (let i = 0; i < n; i++) dados[i] = saida[i] * k;
  return { dados, omitidos: res.omitidos, itens: res.itens, pico };
}
