// ============================================================
// view.js — Renderização do gráfico
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================

import { estado, estaSelecionada, camadaSelecionada, extensaoTemporal, donoAutomacao } from './model.js';
import { eventosParaDesenho, anatomiaCamada } from './espectro.js';
import {
  escalaDe, normalizar, aplicavel, padraoParametro, formatarParametro,
  corParametro, nomeRazao, curvaDesligada,
} from './automacao.js';

export const CALHA_PX = 52;
/** Altura da régua do tempo, no alto do gráfico: clicar nela marca o início do ▶. */
export const REGUA_PX = 13;
let _rotulosTempo = [];   // segundos com rótulo na régua (calculados na grade)

let canvas, ctx, dpr = 1;
let W = 0, H = 0;
let _resizeObserver = null;

export function initView(canvasEl) {
  canvas = canvasEl;
  ctx = canvas.getContext('2d');
  redimensionar();
  document.documentElement.style.setProperty('--calha', CALHA_PX + 'px');

  const wrap = canvas.parentElement;
  if (_resizeObserver) _resizeObserver.disconnect();
  _resizeObserver = new ResizeObserver(() => { redimensionar(); });
  _resizeObserver.observe(wrap);
}

function redimensionar() {
  dpr = window.devicePixelRatio || 1;
  const r = canvas.parentElement.getBoundingClientRect();
  const novoW = Math.max(1, Math.floor(r.width));
  const novoH = Math.max(1, Math.floor(r.height));
  if (novoW === W && novoH === H && canvas.width === novoW * dpr) return;
  W = novoW; H = novoH;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.width = W + 'px';
  canvas.style.height = H + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Redesenha já: mudar o tamanho limpa o canvas (ex.: quando as faixas
  // de automação mudam de altura) e esperar o próximo quadro pisca.
  if (loopAtivo) desenharTudo(); else marcarRender();
}

export function tamanhoCanvas() { return { W, H }; }

export function tParaX(t) { return CALHA_PX + (t - estado.scrollX) * estado.zoomX; }
export function xParaT(x) { return (x - CALHA_PX) / estado.zoomX + estado.scrollX; }
export function fParaY(f) {
  const base = Math.log2(estado.fMin);
  return H - (Math.log2(f) - base) * estado.zoomY;
}
export function yParaF(y) {
  const base = Math.log2(estado.fMin);
  return Math.pow(2, base + (H - y) / estado.zoomY);
}

export function midiParaHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }
export function hzParaMidi(f) { return 69 + 12 * Math.log2(f / 440); }

const NOMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
export function nomeNota(m) {
  const oit = Math.floor(m / 12) - 2;
  return NOMES[((m % 12) + 12) % 12] + oit;
}

export function desenharGrade() {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(CALHA_PX, 0, W - CALHA_PX, H);
  ctx.fillStyle = '#2b2b2b';
  ctx.fillRect(0, 0, CALHA_PX, H);

  const t0 = estado.scrollX;
  const t1 = xParaT(W);
  const passo = passoBonito(t1 - t0, 10);
  const sIni = Math.floor(t0 / passo) * passo;
  const sFim = Math.ceil(t1 / passo) * passo;

  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(0,0,0,0.12)';
  ctx.beginPath();
  for (let s = sIni; s <= sFim + 1e-9; s += passo) {
    const x = Math.round(tParaX(s)) + 0.5;
    if (x < CALHA_PX - 1 || x > W + 1) continue;
    ctx.moveTo(x, 0); ctx.lineTo(x, H);
  }
  ctx.stroke();

  ctx.strokeStyle = 'rgba(0,0,0,0.05)';
  ctx.beginPath();
  for (let s = sIni; s <= sFim + 1e-9; s += passo) {
    for (let k = 1; k < 5; k++) {
      const x = Math.round(tParaX(s + k * passo / 5)) + 0.5;
      if (x < CALHA_PX - 1 || x > W + 1) continue;
      ctx.moveTo(x, 0); ctx.lineTo(x, H);
    }
  }
  ctx.stroke();

  _rotulosTempo = [];
  for (let s = sIni; s <= sFim + 1e-9; s += passo) _rotulosTempo.push(s);

  const fTopo = yParaF(0), fBase = yParaF(H);
  const mTopo = Math.ceil(hzParaMidi(fTopo));
  const mBase = Math.floor(hzParaMidi(fBase));

  ctx.strokeStyle = 'rgba(0,0,0,0.05)';
  ctx.beginPath();
  for (let m = mBase; m <= mTopo; m++) {
    if (m % 12 === 0) continue;
    const y = Math.round(fParaY(midiParaHz(m))) + 0.5;
    if (y < 0 || y > H) continue;
    ctx.moveTo(CALHA_PX, y); ctx.lineTo(W, y);
  }
  ctx.stroke();

  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  ctx.beginPath();
  for (let m = mBase; m <= mTopo; m++) {
    if (m % 12 !== 0) continue;
    const y = Math.round(fParaY(midiParaHz(m))) + 0.5;
    if (y < 0 || y > H) continue;
    ctx.moveTo(CALHA_PX, y); ctx.lineTo(W, y);
  }
  ctx.stroke();

  ctx.fillStyle = 'rgba(220,220,220,0.85)';
  ctx.font = '9px system-ui';
  ctx.textAlign = 'left';
  for (let m = mBase; m <= mTopo; m++) {
    if (m % 12 !== 0) continue;
    const f = midiParaHz(m);
    const y = Math.round(fParaY(f)) + 0.5;
    if (y < 0 || y > H) continue;
    ctx.fillText(`${nomeNota(m)} ${Math.round(f)}`, 3, y - 2);
  }

  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  ctx.moveTo(CALHA_PX + 0.5, 0);
  ctx.lineTo(CALHA_PX + 0.5, H);
  ctx.stroke();
}

function passoBonito(range, alvoDivisoes) {
  const bruto = range / alvoDivisoes;
  const pot = Math.pow(10, Math.floor(Math.log10(bruto)));
  const n = bruto / pot;
  let mult;
  if (n < 1.5) mult = 1;
  else if (n < 3.5) mult = 2;
  else if (n < 7.5) mult = 5;
  else mult = 10;
  return mult * pot;
}

function formatarSegundos(s) {
  if (Math.abs(s) < 1e-9) return '0s';
  if (s < 10) {
    const txt = (Math.round(s * 10) / 10).toString().replace('.', ',');
    return txt + 's';
  }
  return s.toFixed(0) + 's';
}

// Camadas mudas continuam visíveis (cinza claro) para que possam ser
// selecionadas e desmutadas. São desenhadas primeiro, por baixo das ativas.
const COR_MUDA = '#c8c8c8';
const estaMuda = (cam) => !!cam.mudo;

export function desenharCamadas() {
  const cams = estado.projeto.camadas;
  for (const cam of cams) if (estaMuda(cam)) desenharPoligono(cam);
  for (const cam of cams) if (!estaMuda(cam)) desenharPoligono(cam);
}

function corComAlfa(hex, alfa) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alfa})`;
}

function desenharPoligono(cam) {
  const v = cam.vertices;
  const muda = estaMuda(cam);
  const cor = muda ? COR_MUDA : cam.cor;
  if (v.length < 3) {
    if (v.length === 2) desenharLinhaTemporaria(v, cor);
    return;
  }
  const pts = v.map(p => [tParaX(p.t), fParaY(p.f)]);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.clip();
  // Fundo leve: as sobreposições continuam legíveis.
  ctx.fillStyle = corComAlfa(cor, muda ? 0.05 : 0.08);
  ctx.fillRect(CALHA_PX, 0, W - CALHA_PX, H);
  ctx.restore();
  desenharAnatomia(cam, pts, cor, muda);

  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.lineWidth = estaSelecionada(cam.id) ? 2.5 : 1.5;
  ctx.strokeStyle = estaSelecionada(cam.id) ? '#000' : corComAlfa(cor, 0.9);
  if (muda) ctx.setLineDash([5, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  for (const p of pts) {
    ctx.beginPath();
    ctx.arc(p[0], p[1], estaSelecionada(cam.id) ? 4 : 3, 0, Math.PI * 2);
    ctx.fillStyle = estaSelecionada(cam.id) ? '#000' : cor;
    ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke();
  }

  const c = centroide(pts);
  ctx.fillStyle = muda ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.7)';
  ctx.font = '11px system-ui'; ctx.textAlign = 'center';
  ctx.fillText(muda ? cam.nome + ' (mudo)' : cam.nome, c[0], c[1]);
}

function centroide(pts) {
  let x = 0, y = 0;
  for (const p of pts) { x += p[0]; y += p[1]; }
  return [x / pts.length, y / pts.length];
}

function desenharLinhaTemporaria(v, cor) {
  ctx.beginPath();
  ctx.moveTo(tParaX(v[0].t), fParaY(v[0].f));
  for (let i = 1; i < v.length; i++) ctx.lineTo(tParaX(v[i].t), fParaY(v[i].f));
  ctx.strokeStyle = cor; ctx.lineWidth = 2; ctx.stroke();
}

// ------------------------------------------------------------
// Preenchimento: anatomia espectral (ver espectro.js)
// ------------------------------------------------------------
// Os traços ficam guardados em coordenadas do gráfico (tempo, log2 f):
// zoom e rolagem só redesenham. O cálculo é refeito quando o projeto
// muda; durante um arraste, no máximo a cada ~2× o custo do cálculo
// (até lá vale o desenho anterior, recortado pelo polígono novo).
const _anat = { chave: null, mapa: new Map(), porCamada: new Map(), fim: 0, custo: 0, timer: null };

function anatomias() {
  const p = estado.projeto;
  const chave = JSON.stringify([p.camadas, p.relacoes, p.duracaoTotal]);
  if (chave === _anat.chave) return _anat.mapa;
  const espera = Math.min(400, _anat.custo * 2) - (performance.now() - _anat.fim);
  if (_anat.chave !== null && espera > 0) {
    if (!_anat.timer) _anat.timer = setTimeout(() => { _anat.timer = null; marcarRender(); }, espera + 5);
    return _anat.mapa;
  }
  const t0 = performance.now();
  const mapa = new Map(), porCamada = new Map();
  let eventos = null;
  for (const cam of p.camadas) {
    // Massa, glissando e esculpido dependem só da camada: reaproveitados.
    const chaveCam = cam.tipoObjeto === 'nota' ? null
      : JSON.stringify([cam.vertices, cam.tipoObjeto, cam.timbre, cam.automacoes,
                        cam.densidadeGliss, cam.quantizacaoAltura, cam.semente, p.duracaoTotal]);
    const ant = chaveCam && _anat.porCamada.get(cam.id);
    let an;
    if (ant && ant.chave === chaveCam) an = ant.an;
    else {
      if (!eventos) eventos = eventosParaDesenho(p);
      try { an = anatomiaCamada(cam, eventos.get(cam.id)); } catch (e) { an = null; }
    }
    mapa.set(cam.id, an);
    if (chaveCam) porCamada.set(cam.id, { chave: chaveCam, an });
  }
  _anat.chave = chave; _anat.mapa = mapa; _anat.porCamada = porCamada;
  _anat.fim = performance.now(); _anat.custo = _anat.fim - t0;
  return mapa;
}

const NIVEIS = 6;
/** Faixa de opacidade (0..NIVEIS-1) pela amplitude relativa, de −30 a 0 dB. */
function nivelDe(a) {
  const db = 20 * Math.log10(Math.max(a, 1e-6));
  return Math.max(0, Math.min(NIVEIS - 1, Math.floor((db + 30) / 30 * NIVEIS)));
}
const alfaDoNivel = (n) => 0.12 + 0.60 * (n + 0.5) / NIVEIS;
// Parciais fortes mais espessos: a fundamental se destaca dos harmônicos.
const larguraDoNivel = (n) => n >= NIVEIS - 1 ? 2 : n >= NIVEIS - 3 ? 1.5 : 1;

const _texturas = new Map();
function texturaRuido(cor) {
  let t = _texturas.get(cor);
  if (t) return t;
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const g = c.getContext('2d');
  let s = 12345;
  const r = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < 900; i++) {
    g.fillStyle = corComAlfa(cor, 0.15 + 0.45 * r());
    g.fillRect(Math.floor(r() * 96), Math.floor(r() * 96), 1 + (r() < 0.3 ? 1 : 0), 1);
  }
  t = ctx.createPattern(c, 'repeat');
  _texturas.set(cor, t);
  return t;
}

/** Envelope (pares u, g) no instante u, por interpolação linear. */
function envelopeEm(P, u) {
  if (u <= P[0]) return P[1];
  for (let k = 2; k < P.length; k += 2) {
    if (u <= P[k]) {
      const u0 = P[k - 2], g0 = P[k - 1];
      return P[k] > u0 ? g0 + (P[k + 1] - g0) * (u - u0) / (P[k] - u0) : P[k + 1];
    }
  }
  return P[P.length - 1];
}

function desenharAnatomia(cam, pts, cor, muda) {
  const an = anatomias().get(cam.id);
  if (!an) return;
  const poli = new Path2D();
  poli.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) poli.lineTo(pts[i][0], pts[i][1]);
  poli.closePath();

  const base = Math.log2(estado.fMin), zy = estado.zoomY, zx = estado.zoomX, sx = estado.scrollX;
  const X = (t) => CALHA_PX + (t - sx) * zx;
  const Y = (l) => H - (l - base) * zy;
  const fora = (xa, xb, ya, yb) => (xa < CALHA_PX && xb < CALHA_PX) || (xa > W && xb > W) ||
                                   (ya < 0 && yb < 0) || (ya > H && yb > H);

  // Traços agrupados por faixa de opacidade: um caminho por faixa.
  const linhas = Array.from({ length: NIVEIS }, () => null);
  const juntar = (vet, destino) => {
    for (let i = 0; i < vet.length; i += 5) {
      const xa = X(vet[i]), xb = X(vet[i + 2]), ya = Y(vet[i + 1]), yb = Y(vet[i + 3]);
      if (fora(xa, xb, ya, yb)) continue;
      const n = nivelDe(vet[i + 4]);
      const p = destino[n] || (destino[n] = new Path2D());
      p.moveTo(xa, ya); p.lineTo(Math.max(xb, xa + 0.5), yb);
    }
  };
  juntar(an.linhas, linhas);
  const tracos = Array.from({ length: NIVEIS }, () => null);
  juntar(an.tracos, tracos);
  // Nota: silhuetas com o envelope (espessura = envelope × fator do parcial).
  const silh = Array.from({ length: NIVEIS }, () => null);
  if (an.silhuetas) {
    const hBase = Math.max(2.5, Math.min(9, zy / 12 * 0.9));
    const S = an.silhuetas, E = an.envelopes;
    const us = [], gs = [];
    for (let i = 0; i < S.length; i += 7) {
      const xa = X(S[i]), xb = X(S[i + 2]), ya = Y(S[i + 1]), yb = Y(S[i + 3]);
      if (fora(xa, xb, ya, yb)) continue;
      const n = nivelDe(S[i + 4]);
      const h = Math.max(hBase * (0.35 + 0.65 * (n + 1) / NIVEIS), S[i + 5] * zy);
      const env = E[S[i + 6]], P = env.pts;
      const ua = (S[i] - env.t0) / env.dur, ub = (S[i + 2] - env.t0) / env.dur;
      us.length = 0; gs.length = 0;
      us.push(ua); gs.push(envelopeEm(P, ua));
      for (let k = 0; k < P.length; k += 2) if (P[k] > ua && P[k] < ub) { us.push(P[k]); gs.push(P[k + 1]); }
      us.push(ub); gs.push(envelopeEm(P, ub));
      const p = silh[n] || (silh[n] = new Path2D());
      const yEm = (u) => ya + (yb - ya) * (ub > ua ? (u - ua) / (ub - ua) : 0);
      const xEm = (u) => X(env.t0 + u * env.dur);
      p.moveTo(xEm(us[0]), yEm(us[0]) - h * gs[0]);
      for (let k = 1; k < us.length; k++) p.lineTo(xEm(us[k]), yEm(us[k]) - h * gs[k]);
      for (let k = us.length - 1; k >= 0; k--) p.lineTo(xEm(us[k]), yEm(us[k]) + h * gs[k]);
      p.closePath();
    }
  }
  let pontos = null;
  for (let i = 0; i < an.pontos.length; i += 3) {
    const x = X(an.pontos[i]), y = Y(an.pontos[i + 1]);
    if (x < CALHA_PX || x > W || y < 0 || y > H) continue;
    (pontos || (pontos = new Path2D())).rect(x - 0.8, y - 0.8, 1.6, 1.6);
  }

  // Na massa, muitas vozes próximas: traços mais leves.
  const kTipo = cam.tipoObjeto === 'continuo' ? 0.6 : 1;
  const pintar = (fator) => {
    for (let n = 0; n < NIVEIS; n++) {
      if (!linhas[n]) continue;
      ctx.lineWidth = larguraDoNivel(n);
      ctx.strokeStyle = corComAlfa(cor, alfaDoNivel(n) * fator * kTipo);
      ctx.stroke(linhas[n]);
    }
    for (let n = 0; n < NIVEIS; n++) {
      if (!silh[n]) continue;
      ctx.fillStyle = corComAlfa(cor, alfaDoNivel(n) * fator);
      ctx.fill(silh[n]);
    }
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1.5;
    for (let n = 0; n < NIVEIS; n++) {
      if (!tracos[n]) continue;
      ctx.strokeStyle = corComAlfa(cor, alfaDoNivel(n) * fator);
      ctx.stroke(tracos[n]);
    }
    ctx.setLineDash([]);
    ctx.lineCap = 'butt';
    for (let i = 0; i < an.bandas.length; i += 6) {
      const xa = X(an.bandas[i]), xb = X(an.bandas[i + 2]);
      const ya = Y(an.bandas[i + 1]), yb = Y(an.bandas[i + 3]);
      if (fora(xa, xb, ya, yb)) continue;
      ctx.lineWidth = Math.max(1, an.bandas[i + 5] * zy);
      ctx.strokeStyle = corComAlfa(cor, 0.22 * fator);
      ctx.beginPath(); ctx.moveTo(xa, ya); ctx.lineTo(Math.max(xb, xa + 0.5), yb); ctx.stroke();
    }
    if (pontos) { ctx.fillStyle = corComAlfa(cor, 0.55 * fator); ctx.fill(pontos); }
    if (an.area) { ctx.fillStyle = texturaRuido(cor); ctx.globalAlpha = fator; ctx.fill(poli); ctx.globalAlpha = 1; }
  };

  const fMuda = muda ? 0.5 : 1;
  ctx.save();
  ctx.clip(poli);
  pintar(fMuda);
  ctx.restore();
  // Harmônicos da nota e do glissando soam acima do polígono: mais leves.
  if (an.recorte === 'livre' && estado.parciaisFora !== false) {
    const foraPoli = new Path2D();
    foraPoli.rect(CALHA_PX, 0, W - CALHA_PX, H);
    foraPoli.addPath(poli);
    ctx.save();
    ctx.clip(foraPoli, 'evenodd');
    pintar(0.45 * fMuda);
    ctx.restore();
  }
}

export function desenharEmProgresso() {
  const d = estado.desenhando;
  if (!d || d.vertices.length === 0) return;
  const v = d.vertices;
  ctx.beginPath();
  ctx.moveTo(tParaX(v[0].t), fParaY(v[0].f));
  for (let i = 1; i < v.length; i++) ctx.lineTo(tParaX(v[i].t), fParaY(v[i].f));
  ctx.strokeStyle = '#000'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.stroke();
  ctx.setLineDash([]);
  for (const p of v) {
    ctx.beginPath(); ctx.arc(tParaX(p.t), fParaY(p.f), 4, 0, Math.PI * 2);
    ctx.fillStyle = '#000'; ctx.fill();
  }
}

/** Régua do tempo: faixa no alto, por cima das camadas, com os rótulos
 *  de segundos e a marca verde do início do ▶. */
function desenharRegua() {
  ctx.fillStyle = 'rgba(236,236,236,0.92)';
  ctx.fillRect(CALHA_PX, 0, W - CALHA_PX, REGUA_PX);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(CALHA_PX, REGUA_PX - 1, W - CALHA_PX, 1);
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.font = '9px system-ui';
  ctx.textAlign = 'left';
  for (const s of _rotulosTempo) {
    const x = tParaX(s);
    if (x < CALHA_PX + 2 || x > W + 30) continue;
    ctx.fillRect(Math.round(x), REGUA_PX - 4, 1, 3);
    ctx.fillText(formatarSegundos(s), x + 3, 9);
  }
  const ti = estado.inicioPlay || 0;
  const xi = tParaX(ti);
  if (xi < CALHA_PX - 6 || xi > W + 6) return;
  if (ti > 0) {
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(30,150,60,0.75)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(Math.round(xi) + 0.5, REGUA_PX); ctx.lineTo(Math.round(xi) + 0.5, H); ctx.stroke();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.moveTo(xi - 5, 0); ctx.lineTo(xi + 5, 0); ctx.lineTo(xi, REGUA_PX - 2); ctx.closePath();
  ctx.fillStyle = '#1e963c'; ctx.fill();
}

export function desenharCursor(tempo) {
  if (tempo == null) return;
  const x = tParaX(tempo);
  if (x < CALHA_PX || x > W) return;
  ctx.beginPath();
  ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H);
  ctx.strokeStyle = 'rgba(200,30,30,0.85)'; ctx.lineWidth = 1.5; ctx.stroke();
}

// ------------------------------------------------------------
// Faixas de automação
// ------------------------------------------------------------
export const estadoAutomacao = {
  selecionada: null,
  arrasto: null,
};

/** Desenha o esqueleto (grid + linhas 0.0 / 0.5 / 1.0) sempre,
 *  e adiciona curva/pontos apenas quando há camada selecionada. */
export function desenharAutomacoes() {
  const cont = document.getElementById('automacoes');
  if (!cont) return;
  const cam = donoAutomacao();

  const ext = cam ? extensaoTemporal(cam) : null;
  const t0 = ext ? ext.t0 : null;
  const t1 = ext ? ext.t1 : null;

  const canvases = cont.querySelectorAll('.faixaCanvas');
  canvases.forEach(cv => {
    const tipo = cv.parentElement.dataset.tipo;
    const dpr = window.devicePixelRatio || 1;

    const r = cv.getBoundingClientRect();
    const w = Math.max(1, Math.floor(r.width));
    const h = Math.max(1, Math.floor(r.height));
    if (cv.width !== Math.floor(w * dpr) || cv.height !== Math.floor(h * dpr)) {
      cv.width = Math.floor(w * dpr);
      cv.height = Math.floor(h * dpr);
    }
    const c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Fundo
    c.fillStyle = '#fff';
    c.fillRect(0, 0, w, h);

    const xT = (t) => tParaX(t) - CALHA_PX;
    const tDeX = (x) => xParaT(x + CALHA_PX);

    // --- Esqueleto: grid vertical (segue scroll/zoom) ---
    const tv0 = estado.scrollX, tv1 = tDeX(w);
    const passo = passoBonito(tv1 - tv0, 10);
    const sIni = Math.floor(tv0 / passo) * passo;
    const sFim = Math.ceil(tv1 / passo) * passo;
    c.strokeStyle = 'rgba(0,0,0,0.08)';
    c.lineWidth = 1;
    c.beginPath();
    for (let s = sIni; s <= sFim + 1e-9; s += passo) {
      const x = Math.round(xT(s)) + 0.5;
      if (x < 0 || x > w) continue;
      c.moveTo(x, 0); c.lineTo(x, h);
    }
    c.stroke();

    // --- Esqueleto: linhas horizontais 1.0 / 0.5 / 0.0 ---
    // 1.0 (topo) e 0.0 (base): linhas suaves.
    c.strokeStyle = 'rgba(0,0,0,0.10)';
    c.beginPath();
    c.moveTo(0, 0.5);
    c.lineTo(w, 0.5);
    c.moveTo(0, h - 0.5);
    c.lineTo(w, h - 0.5);
    c.stroke();

    const esc = cam ? escalaDe(cam, tipo) : null;
    const ativa = cam ? aplicavel(tipo, cam) : true;

    // Linha pontilhada: valor do painel (vale quando não há curva).
    let yRef = Math.round(h / 2) + 0.5;
    if (esc) {
      const u = normalizar(padraoParametro(tipo, cam), esc);
      yRef = Math.round(valorParaY(Math.min(1, Math.max(0, u)), h)) + 0.5;
    }
    c.strokeStyle = 'rgba(0,0,0,0.20)';
    c.setLineDash([4, 4]);
    c.beginPath();
    c.moveTo(0, yRef);
    c.lineTo(w, yRef);
    c.stroke();
    c.setLineDash([]);

    // Escala: máximo no topo, mínimo na base.
    if (esc) {
      c.fillStyle = 'rgba(0,0,0,0.45)';
      c.font = '9px system-ui';
      c.textAlign = 'left';
      c.textBaseline = 'top';
      c.fillText(formatarParametro(tipo, esc.max), 3, 1);
      c.textBaseline = 'bottom';
      c.fillText(formatarParametro(tipo, esc.min), 3, h - 1);
      c.textBaseline = 'alphabetic';
      if (!ativa) {
        c.textAlign = 'center';
        c.fillStyle = 'rgba(0,0,0,0.55)';
        c.font = '11px system-ui';
        c.fillText('inativo para o timbre / objeto atual (a curva fica guardada)', w / 2, h / 2 + 4);
      }
    }

    // Só desenha curva/pontos/véus se houver camada.
    if (cam) {
      // Véu fora de [t0, t1]
      if (t0 != null && t1 != null) {
        const xa = xT(t0);
        const xb = xT(t1);
        c.fillStyle = 'rgba(0,0,0,0.18)';
        if (xa > 0) c.fillRect(0, 0, Math.min(xa, w), h);
        if (xb < w) c.fillRect(Math.max(0, xb), 0, w - Math.max(0, xb), h);
        c.strokeStyle = 'rgba(0,0,0,0.35)';
        c.beginPath();
        if (xa >= 0 && xa <= w) { c.moveTo(Math.round(xa) + 0.5, 0); c.lineTo(Math.round(xa) + 0.5, h); }
        if (xb >= 0 && xb <= w) { c.moveTo(Math.round(xb) + 0.5, 0); c.lineTo(Math.round(xb) + 0.5, h); }
        c.stroke();
      }

      const pts = (cam.automacoes[tipo] || []).slice().sort((a, b) => a.t - b.t);
      const desligada = pts.length > 0 && curvaDesligada(cam, tipo);
      desenharCurva(c, pts, tipo, w, h, cam.id, xT, t0, t1, esc, desligada);
      if (desligada && ativa) {
        c.textAlign = 'right';
        c.fillStyle = 'rgba(0,0,0,0.55)';
        c.font = '10px system-ui';
        c.fillText('curva desligada', w - 4, 11);
        c.textAlign = 'left';
      }
    }

    // Cursor de reprodução (sempre)
    if (window.__tempoReproducao != null) {
      const xc = xT(window.__tempoReproducao);
      if (xc >= 0 && xc <= w) {
        c.beginPath();
        c.moveTo(xc + 0.5, 0); c.lineTo(xc + 0.5, h);
        c.strokeStyle = 'rgba(200,30,30,0.85)';
        c.lineWidth = 1.5; c.stroke();
      }
    }

    // Valor do ponto selecionado
    const sel = estadoAutomacao.selecionada;
    if (cam && sel && sel.camId === cam.id && sel.tipo === tipo && sel.ponto) {
      const p = sel.ponto;
      const x = xT(p.t);
      const y = valorParaY(uDe(p.v, esc), h);
      c.fillStyle = '#000';
      c.font = '11px system-ui';
      c.textAlign = x > w - 90 ? 'right' : 'left';
      const txt = (esc.ima ? nomeRazao(p.v) : formatarParametro(tipo, p.v));
      c.fillText(txt, x + (x > w - 90 ? -6 : 6), Math.max(11, y - 6));
    }
  });
}

export function valorParaY(v, h) { return h - v * h; }
export function yParaValor(y, h) { return Math.min(1, Math.max(0, 1 - y / h)); }

/** Posição normalizada (0..1, limitada) de um valor na escala da faixa. */
function uDe(v, esc) { return Math.min(1, Math.max(0, normalizar(v, esc))); }

function desenharCurva(c, pts, tipo, w, h, camId, xT, t0, t1, esc, desligada = false) {
  const alfa = desligada ? 0.3 : 1;
  const corFaixa = corParametro(tipo);

  if (pts.length === 0) return;
  // A linha segue a escala da faixa: em escala log, a interpolação é
  // geométrica e aparece reta, como no som.
  pts = pts.map(p => ({ ...p, v: uDe(p.v, esc), _orig: p }));

  c.strokeStyle = corFaixa;
  c.lineWidth = 1.6;
  c.globalAlpha = alfa;
  if (desligada) c.setLineDash([5, 4]);
  c.beginPath();

  const primeiro = pts[0];
  c.moveTo(-10, valorParaY(primeiro.v, h));
  c.lineTo(xT(primeiro.t), valorParaY(primeiro.v, h));

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const xa = xT(a.t), xb = xT(b.t);
    const ya = valorParaY(a.v, h), yb = valorParaY(b.v, h);
    if (b.t <= estado.scrollX || a.t >= xParaT(w + CALHA_PX)) continue;
    if (a.curva === 'suave') {
      const n = 20;
      for (let k = 1; k <= n; k++) {
        const u = k / n;
        const kk = 0.5 - 0.5 * Math.cos(Math.PI * u);
        c.lineTo(xa + (xb - xa) * u, ya + (yb - ya) * kk);
      }
    } else {
      c.lineTo(xb, yb);
    }
  }

  const ultimo = pts[pts.length - 1];
  c.lineTo(xT(ultimo.t), valorParaY(ultimo.v, h));
  c.lineTo(w + 10, valorParaY(ultimo.v, h));
  c.stroke();
  c.setLineDash([]);

  const sel = estadoAutomacao.selecionada;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const x = xT(p.t);
    const y = valorParaY(p.v, h);
    if (x < -8 || x > w + 8) continue;
    const fora = (t0 != null && t1 != null) && (p.t < t0 || p.t > t1);
    const ehSel = sel && sel.camId === camId && sel.tipo === tipo && sel.ponto === p._orig;
    c.globalAlpha = (fora ? 0.35 : 1) * alfa;
    c.beginPath();
    c.arc(x, y, ehSel ? 4.5 : 3, 0, Math.PI * 2);
    c.fillStyle = ehSel ? '#000' : corFaixa;
    c.fill();
    c.strokeStyle = '#fff'; c.lineWidth = 1; c.stroke();
    if (p.curva === 'suave') {
      c.beginPath();
      c.arc(x, y, ehSel ? 6.5 : 5, 0, Math.PI * 2);
      c.strokeStyle = corFaixa; c.lineWidth = 1; c.stroke();
    }
    c.globalAlpha = 1;
  }
}

export function automacaoHitTest(canvasEl, x, y) {
  const cam = donoAutomacao();
  if (!cam) return null;
  const tipo = canvasEl.parentElement.dataset.tipo;
  const h = canvasEl.getBoundingClientRect().height;
  const esc = escalaDe(cam, tipo);
  const pts = (cam.automacoes[tipo] || []).slice().sort((a, b) => a.t - b.t);
  const xT = (t) => tParaX(t) - CALHA_PX;
  // Raio 6 px: confortável mesmo com faixa de 38 px.
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const px = xT(p.t);
    const py = valorParaY(uDe(p.v, esc), h);
    if (Math.hypot(px - x, py - y) < 6) return { tipo, idx: i, ponto: p };
  }
  return { tipo, idx: -1 };
}

// ------------------------------------------------------------
// Loop
// ------------------------------------------------------------
let precisaRender = true;
export function marcarRender() { precisaRender = true; }

let loopAtivo = false;
function desenharTudo() {
  precisaRender = false;
  desenharGrade();
  ctx.save();
  ctx.beginPath();
  ctx.rect(CALHA_PX, 0, W - CALHA_PX, H);
  ctx.clip();
  desenharCamadas();
  desenharRelacoes();
  desenharEmProgresso();
  desenharRegua();
  desenharCursor(window.__tempoReproducao);
  ctx.restore();
  desenharAutomacoes();
}

export function iniciarLoop() {
  loopAtivo = true;
  function frame() {
    if (!ctx) { requestAnimationFrame(frame); return; }
    if (precisaRender) desenharTudo();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

export function desenharRelacoes() {
  for (const r of estado.projeto.relacoes) {
    const ref = camadaPorIdLocal(r.camadaReferencia);
    if (!ref || ref.vertices.length < 3) continue;
    const centroRef = centroideTela(ref.vertices);
    for (const depId of r.camadasDependentes) {
      const dep = camadaPorIdLocal(depId);
      if (!dep || dep.vertices.length < 3) continue;
      const centroDep = centroideTela(dep.vertices);

      ctx.save();
      ctx.strokeStyle = hexParaRgba(ref.cor, 0.6);
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(centroRef[0], centroRef[1]);
      ctx.lineTo(centroDep[0], centroDep[1]);
      ctx.stroke();
      ctx.setLineDash([]);

      const mx = (centroRef[0] + centroDep[0]) / 2;
      const my = (centroRef[1] + centroDep[1]) / 2;
      const ativos = [];
      if (r.ritmo != null)      ativos.push('R' + r.ritmo);
      if (r.direcao != null)    ativos.push('D' + r.direcao);
      if (r.intervalar != null) ativos.push('I' + r.intervalar);
      if (r.harmonico) {
        const nModo = { livre: 1, simultaneos: 2, tratadas: 3, consonantes: 4 }[r.harmonico.modo] || 1;
        ativos.push('H' + nModo + (nModo > 1 ? '·' + r.harmonico.rigor : ''));
      }
      if (ativos.length) {
        const txt = ativos.join(' ');
        ctx.font = '10px system-ui';
        const w = ctx.measureText(txt).width + 6;
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.fillRect(mx - w / 2, my - 9, w, 14);
        ctx.strokeStyle = hexParaRgba(ref.cor, 0.9);
        ctx.strokeRect(mx - w / 2, my - 9, w, 14);
        ctx.fillStyle = '#000';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, mx, my - 2);
      }
      ctx.restore();
    }
  }
}

function camadaPorIdLocal(id) {
  return estado.projeto.camadas.find(c => c.id === id);
}
function centroideTela(verts) {
  let x = 0, y = 0;
  for (const p of verts) { x += tParaX(p.t); y += fParaY(p.f); }
  return [x / verts.length, y / verts.length];
}
function hexParaRgba(hex, alfa) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alfa})`;
}