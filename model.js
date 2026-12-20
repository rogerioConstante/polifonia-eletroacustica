// ============================================================
// model.js — Estado do projeto, camadas, relações e histórico
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================

import {
  FAIXAS_PADRAO, FAIXAS_MASTER, MAX_FAIXAS, ehParametro, valorParametro, aplicavel,
} from './automacao.js';
import { distribuicaoPadrao, normalizarDistribuicao } from './ritmo.js';

export function uid() {
  return Math.random().toString(36).slice(2, 9);
}

export function hslParaHex(h, s, l) {
  s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const to = x => Math.round(255 * x).toString(16).padStart(2, '0');
  return '#' + to(f(0)) + to(f(8)) + to(f(4));
}

export function corAleatoria() {
  const h = Math.floor(Math.random() * 360);
  return hslParaHex(h, 60, 55);
}

/** Tipos de objeto válidos (natureza temporal do polígono). */
export const TIPOS_OBJETO = ['nota', 'gliss', 'continuo', 'esculpido'];

/** Timbres aceitos pelo Espectro esculpido. */
export const TIMBRES_ESCULPIDO = ['aditiva', 'fm'];

/** Tipos de síntese/timbre válidos. */
export const TIPOS_TIMBRE = ['sine', 'aditiva', 'fm', 'granular', 'ruido'];

/** Timbre padrão por tipo de síntese. */
export function timbrePadrao(tipo) {
  switch (tipo) {
    case 'sine':     return { tipo: 'sine' };
    case 'aditiva':
      return {
        tipo: 'aditiva', nHarm: 6, inclinacao: 1.5,
        // Entrada/saída dos harmônicos quando a curva de harmônicos muda (ms).
        suavidadeHarmMs: 0,
        // Campos abaixo: usados só no Espectro esculpido.
        original: true,       // série harmônica a partir da fundamental f1
        // f1: automático = freq. mínima do polígono; manual = fundOrig (Hz)
        fundOrigAuto: true,
        fundOrig: null,
        nivel: 100,           // %
        espelho: false,       // forma espelhada a partir da fundamental f2
        // f2: automático = freq. máxima do polígono; manual = fundEsp (Hz)
        fundEspAuto: true,
        fundEsp: null,
        // 'intervalos' (A): f2/h · 'hz' (B): f2 − (h−1)·f1
        tipoEspelho: 'intervalos',
        nHarmEsp: 6,
        inclinacaoEsp: 1.5,
        nivelEsp: 100,        // %
      };
    case 'fm':
      return {
        tipo: 'fm', razao: 2, indice: 3,
        // Espectro esculpido. Frequência de referência: automática =
        // média aritmética entre as freq. mínima e máxima do polígono;
        // manual = portadora (Hz). Ela é a própria portadora
        // (referencia 'portadora') ou o centroide do espectro
        // (referencia 'centro'), e então a portadora é calculada.
        referencia: 'centro',
        portadoraAuto: true,
        portadora: null,
      };
    case 'granular':
      return {
        tipo: 'granular',
        duracaoGraoMs: 30,
        suavizacaoEnv: 50,
        aleatoriedadeGrao: 0,
        sobreposicao: 10,
        // Massa sonora: grãos/s por oitava. Glissando: grãos/s por trajetória.
        densidadeGraos: 100,
        // Material do grão: 'senoide' | 'arquivo' (nome em audios/).
        material: 'senoide',
        arquivo: '',
        // Leva a frequência dominante do grão à altura-alvo. Desligado,
        // só a máscara do polígono delimita as frequências.
        transporGrao: true,
        // Percurso do cursor: 100% = velocidade original do arquivo.
        velocidadePercurso: 100,
        // Desvio da posição: 0% = linear; 100% = qualquer ponto do arquivo.
        aleatoriedadePosicao: 0,
      };
    case 'ruido':    return { tipo: 'ruido', q: 4, larguraBandaSt: 1 };
    default:         return { tipo: 'sine' };
  }
}

// Envelope da Nota: pontos (x = fração da duração, y = amplitude 0–1),
// em ordem de x. O primeiro fica em x = 0 e o último em x = 1 (só a
// amplitude deles muda). Dois pontos no mesmo x formam um degrau.
// desvioTempo / desvioAmplitude (0–100 %): variação sorteada nota a nota
// em cada ponto (ver sortearEnvelope em audio.js).
export const MAX_PONTOS_ENVELOPE = 32;

export function envelopePadrao() {
  return {
    pontos: [{ x: 0, y: 0 }, { x: 0.05, y: 1 }, { x: 0.15, y: 0.7 }, { x: 0.85, y: 0.7 }, { x: 1, y: 0 }],
    desvioTempo: 0,
    desvioAmplitude: 0,
  };
}

/** Pontos equivalentes ao antigo ADSR (porcentagens da duração). */
function pontosDeADSR(env) {
  let a = Math.max(0, +env.a || 0), d = Math.max(0, +env.d || 0);
  let s = Math.max(0, +env.s || 0), r = Math.max(0, +env.r || 0);
  const soma = a + d + s + r;
  if (soma <= 0) return envelopePadrao().pontos;
  a /= soma; d /= soma; s /= soma;
  const sus = Math.min(1, Math.max(0, Number.isFinite(+env.nivelSustain) ? +env.nivelSustain : 0.7));
  const pts = [{ x: 0, y: 0 }, { x: a, y: 1 }];
  const td = a + d, ts = a + d + s;
  if (d > 0) pts.push({ x: td, y: sus });
  // Sem decaimento, a síntese antiga segurava o pico e descia ao sustain
  // de uma vez no fim da sustentação.
  if (s > 0) { if (d > 0) pts.push({ x: ts, y: sus }); else pts.push({ x: ts, y: 1 }, { x: ts, y: sus }); }
  pts.push({ x: 1, y: 0 });
  return pts;
}

export function normalizarEnvelope(env) {
  const base = envelopePadrao();
  if (!env || typeof env !== 'object') return base;
  const lim = (v, a, b, padrao) => Number.isFinite(+v) ? Math.min(b, Math.max(a, +v)) : padrao;
  let pts;
  if (Array.isArray(env.pontos) && env.pontos.length >= 2) {
    pts = env.pontos.map(p => ({ x: lim(p && p.x, 0, 1, 0), y: lim(p && p.y, 0, 1, 0) }));
    pts.sort((p, q) => p.x - q.x);
    pts[0].x = 0; pts[pts.length - 1].x = 1;
  } else {
    pts = pontosDeADSR({ ...{ a: 5, d: 10, s: 70, r: 15, nivelSustain: 0.7 }, ...env });
  }
  if (pts.length > MAX_PONTOS_ENVELOPE) pts = [...pts.slice(0, MAX_PONTOS_ENVELOPE - 1), pts[pts.length - 1]];
  // O antigo rigor vira os dois desvios.
  const doRigor = env.rigor != null && env.desvioTempo == null ? 100 - lim(env.rigor, 0, 100, 100) : null;
  return {
    pontos: pts,
    desvioTempo: doRigor ?? lim(env.desvioTempo, 0, 100, 0),
    desvioAmplitude: doRigor ?? lim(env.desvioAmplitude, 0, 100, 0),
  };
}

export function serieAlturasPadrao() {
  return { ativa: false, texto: '', modo: 'absoluta', oitava: 'proxima' };
}

export function criarCamada(vertices = []) {
  return {
    id: uid(),
    nome: 'Camada ' + Math.floor(Math.random() * 1000),
    vertices,
    cor: corAleatoria(),
    padraoPreenchimento: 'hachura',
    // tipoObjeto: 'nota' | 'gliss' | 'continuo' (Massa sonora) | 'esculpido'
    tipoObjeto: 'nota',
    timbre: timbrePadrao('sine'),
    envelope: envelopePadrao(),
    volume: 0.8,
    andamento: 120,
    pulso: 0.5,
    densidadeRitmica: 1,
    // Duração dos eventos, em múltiplos do passo rítmico.
    // multiplicadorDuracao: 0.1..10.0
    // aleatoriedadeDuracao: 0..100 (%)
    multiplicadorDuracao: 1.0,
    aleatoriedadeDuracao: 0,
    // Glissando: quantidade de trajetórias simultâneas (2..100).
    densidadeGliss: 24,
    // Espectro esculpido: ataque e release dos parciais na borda (ms).
    suavidadeBordaMs: 150,
    // Massa sonora (Senoidal, Aditiva, FM): idem; 5 ms = borda nítida.
    suavidadeBordaMassaMs: 5,
    padraoRitmico: [1, 0, 1, 1],
    // Distribuição dos ataques (ritmo.js): padrão manual ou gerado.
    distribuicao: distribuicaoPadrao(),
    semente: Math.floor(Math.random() * 100000),
    quantizacaoAltura: { modo: 'livre' },  // 'livre' | 'semitons' | 'conjunto' | 'serie'
    serieAlturas: serieAlturasPadrao(),
    automacoes: { dinamica: [], panorama: [], reverb: [] },
    // Parâmetro mostrado em cada faixa inferior (1..MAX_FAIXAS) e ajustes
    // de escala por parâmetro: { id: { min, max, ima } }.
    faixas: FAIXAS_PADRAO.slice(),
    escalas: {},
    // Reverb da camada (fixos): cauda em s (null = tempo de reverb do
    // projeto) e largura estéreo do retorno (0 = mono, 1 = estéreo pleno).
    reverbCauda: null,
    reverbLargura: 1,
    mudo: false,
    solo: false,
    origemSlots: 'poligono',
  };
}

/** Ponto de automação; v na unidade do parâmetro (ver automacao.js). */
export function pontoAutomacao(t, v, curva = 'linear') {
  return { t: Math.max(0, t), v, curva };
}

/** Valor de um parâmetro de faixa no instante t (sem curva: valor do
 *  painel ou o neutro). */
export function valorAutomacao(cam, tipo, t) {
  return valorParametro(cam, tipo, t);
}

export function extensaoTemporal(cam) {
  if (cam && cam.ehMaster) return { t0: 0, t1: Math.max(0, estado.projeto.duracaoTotal) };
  if (!cam || !Array.isArray(cam.vertices) || cam.vertices.length < 3) return null;
  let t0 = Infinity, t1 = -Infinity;
  for (const v of cam.vertices) {
    if (v.t < t0) t0 = v.t;
    if (v.t > t1) t1 = v.t;
  }
  return { t0: Math.max(0, t0), t1: Math.max(0, t1) };
}

// ------------------------------------------------------------
// Relação harmônica (Nota ↔ Nota) — ver harmonia.js
// ------------------------------------------------------------

/** Modos da relação harmônica. */
export const MODOS_HARMONICO = ['simultaneos', 'tratadas', 'consonantes'];

/** Classes desejáveis padrão: as consonâncias do "Tratamentos de Dissonância". */
export const DESEJAVEIS_PADRAO = [0, 3, 4, 7, 8, 9];

/**
 * Tratamentos de dissonância (mesmos nomes e regras do programa
 * "Tratamentos de Dissonância"). tipo: 'D' = tempo fraco (a dependente
 * ataca sobre nota sustentada da referência), 'S' = acentuada (ataques
 * simultâneos), 'R' = ligadura (a referência ataca sobre nota sustentada
 * da dependente).
 */
export const TRATAMENTOS_HARMONICOS = [
  { id: 'passagem',          nome: 'Nota de passagem',              sigla: 'NP',   tipo: 'D' },
  { id: 'bordadura',         nome: 'Bordadura',                     sigla: 'B',    tipo: 'D' },
  { id: 'grupoPassagem',     nome: 'Grupo de notas de passagem',    sigla: 'GNP',  tipo: 'D' },
  { id: 'bordaduraDupla',    nome: 'Bordadura dupla',               sigla: 'BD',   tipo: 'D' },
  { id: 'cambiata',          nome: 'Cambiata',                      sigla: 'Camb', tipo: 'D' },
  { id: 'escapada',          nome: 'Escapada',                      sigla: 'Esc',  tipo: 'D' },
  { id: 'antecipacao',       nome: 'Antecipação',                   sigla: 'Ant',  tipo: 'D' },
  { id: 'passagemAcentuada', nome: 'Nota de passagem acentuada',    sigla: 'NPA',  tipo: 'S' },
  { id: 'bordaduraAcentuada',nome: 'Bordadura acentuada',           sigla: 'BA',   tipo: 'S' },
  { id: 'apojatura',         nome: 'Apojatura',                     sigla: 'Apoj', tipo: 'S' },
  { id: 'suspensao',         nome: 'Suspensão',                     sigla: 'Susp', tipo: 'R' },
  { id: 'retardo',           nome: 'Retardo',                       sigla: 'Ret',  tipo: 'R' },
  { id: 'suspensaoInterrompida', nome: 'Suspensão com resolução interrompida', sigla: 'Sri', tipo: 'R' },
  { id: 'retardoInterrompido',   nome: 'Retardo com resolução interrompida',   sigla: 'Rri', tipo: 'R' },
];

export function harmonicoPadrao() {
  const tratamentos = {};
  for (const t of TRATAMENTOS_HARMONICOS) tratamentos[t.id] = true;
  return {
    modo: 'simultaneos',
    rigor: 100,                       // meta: % das sonoridades que cumprem o modo
    desejaveis: DESEJAVEIS_PADRAO.slice(),
    toleranciaCents: 20,              // arredondamento microtonal
    toleranciaAtaqueMs: 5,            // ataques "simultâneos"
    tratamentos,
    // Restrições extras (valem em qualquer modo).
    paralelas: false,                 // 5ªs/8ªs paralelas
    ocultas: false,                   // 5ªs/8ªs ocultas (diretas)
    cruzamento: false,                // cruzamento de vozes
  };
}

export function normalizarHarmonico(h) {
  if (!h || typeof h !== 'object') return null;
  const base = harmonicoPadrao();
  const out = { ...base, ...h };
  out.rigor = Math.max(0, Math.min(100, Math.round(+out.rigor)));
  if (!Number.isFinite(out.rigor)) out.rigor = 100;
  // O antigo modo Livre (só estatística) equivale a "tudo consonante" com
  // meta 0: nada muda e a estatística continua aparecendo.
  if (out.modo === 'livre') { out.modo = 'consonantes'; out.rigor = 0; }
  if (!MODOS_HARMONICO.includes(out.modo)) out.modo = 'simultaneos';
  out.desejaveis = Array.isArray(h.desejaveis)
    ? [...new Set(h.desejaveis.map(x => ((Math.round(+x) % 12) + 12) % 12))].sort((a, b) => a - b)
    : base.desejaveis;
  out.toleranciaCents = Math.max(0, Math.min(50, +out.toleranciaCents || 0));
  out.toleranciaAtaqueMs = Math.max(0, Math.min(200, +out.toleranciaAtaqueMs || 0));
  out.tratamentos = { ...base.tratamentos, ...(h.tratamentos || {}) };
  out.paralelas = !!out.paralelas;
  out.ocultas = !!out.ocultas;
  out.cruzamento = !!out.cruzamento;
  return out;
}

export function criarRelacao(camadaReferencia, camadasDependentes) {
  return {
    id: uid(),
    camadaReferencia,
    camadasDependentes,
    ritmo: null,
    direcao: null,
    intervalar: null,
    correspondencia: 'auto',  // movimentos comparados: 'auto' | 'ordinal' (melodia.js)
    harmonico: null,   // null = inativa; objeto = ver harmonicoPadrao()
    parametros: { compararPorClasse: false, maxTentativas: 8 },
  };
}

export function criarProjeto() {
  return {
    versao: 5,
    volumeMaster: 0.8,
    duracaoTotal: 30,
    reverbTempo: 2.0,
    master: criarMaster(),
    camadas: [],
    relacoes: [],
  };
}

export const estado = {
  projeto: criarProjeto(),
  selecao: [],
  ferramenta: 'select',
  desenhando: null,
  relacaoSelecionada: null,
  scrollX: 0,
  zoomX: 80,
  zoomY: 90,
  fMin: 55,
  oitavasVisiveis: 4,
  snapAltura: false,
  modoMaster: false,        // faixas de automação mostram o master
  inicioPlay: 0,            // ponto de início do ▶ (clique na régua do tempo)
  parciaisFora: true,       // desenho: parciais da nota e do glissando fora do polígono
  _undo: [],
  _redo: [],
};

export function pushUndo() {
  estado._undo.push(JSON.stringify(estado.projeto));
  if (estado._undo.length > 100) estado._undo.shift();
  estado._redo.length = 0;
}

export function undo() {
  if (!estado._undo.length) return false;
  estado._redo.push(JSON.stringify(estado.projeto));
  estado.projeto = JSON.parse(estado._undo.pop());
  limparSelecaoInvalida();
  return true;
}

export function redo() {
  if (!estado._redo.length) return false;
  estado._undo.push(JSON.stringify(estado.projeto));
  estado.projeto = JSON.parse(estado._redo.pop());
  limparSelecaoInvalida();
  return true;
}

function limparSelecaoInvalida() {
  const ids = new Set(estado.projeto.camadas.map(c => c.id));
  estado.selecao = estado.selecao.filter(id => ids.has(id));
}

export function camadaPorId(id) {
  return estado.projeto.camadas.find(c => c.id === id);
}
export function camadaSelecionada() {
  if (estado.selecao.length === 0) return null;
  return camadaPorId(estado.selecao[0]);
}
export function estaSelecionada(id) {
  return estado.selecao.includes(id);
}

export function migrarProjeto(p) {
  if (!p || typeof p !== 'object') return criarProjeto();
  const novo = criarProjeto();
  novo.volumeMaster = typeof p.volumeMaster === 'number' ? p.volumeMaster : 0.8;
  novo.duracaoTotal = typeof p.duracaoTotal === 'number' ? p.duracaoTotal : 30;
  novo.reverbTempo  = typeof p.reverbTempo  === 'number' ? p.reverbTempo  : 2.0;
  novo.master = migrarMaster(p.master);
  novo.camadas = Array.isArray(p.camadas) ? p.camadas.map(migrarCamada) : [];
  novo.relacoes = Array.isArray(p.relacoes)
    ? p.relacoes.map(r => ({ ...r, harmonico: normalizarHarmonico(r.harmonico) }))
    : [];
  return novo;
}

function migrarCamada(c) {
  const base = criarCamada(Array.isArray(c.vertices) ? c.vertices : []);
  if (c.id) base.id = c.id;
  if (c.nome) base.nome = c.nome;
  for (const k of ['cor','padraoPreenchimento','volume','andamento',
                   'pulso','densidadeRitmica','padraoRitmico','semente',
                   'mudo','solo','origemSlots',
                   'multiplicadorDuracao','aleatoriedadeDuracao',
                   'densidadeGliss', 'suavidadeBordaMs', 'suavidadeBordaMassaMs',
                   'reverbCauda', 'reverbLargura']) {
    if (c[k] !== undefined) base[k] = c[k];
  }
  base.distribuicao = normalizarDistribuicao(c.distribuicao);

  // tipoObjeto: migra legado 'granular'/'ruido' (que eram tipos de
  // objeto) para tipo de objeto + tipo de síntese.
  const tipoAntigo = c.tipoObjeto;
  if (tipoAntigo === 'granular') {
    base.tipoObjeto = 'nota';
    base.timbre = { ...timbrePadrao('granular'),
                    ...(c.timbre && typeof c.timbre === 'object' ? c.timbre : {}) };
    base.timbre.tipo = 'granular';
  } else if (tipoAntigo === 'ruido') {
    base.tipoObjeto = 'nota';
    base.timbre = { ...timbrePadrao('ruido'),
                    ...(c.timbre && typeof c.timbre === 'object' ? c.timbre : {}) };
    base.timbre.tipo = 'ruido';
  } else if (TIPOS_OBJETO.includes(tipoAntigo)) {
    base.tipoObjeto = tipoAntigo;
  } else {
    base.tipoObjeto = 'nota';
  }

  // timbre: mescla e valida.
  if (c.timbre && typeof c.timbre === 'object') {
    const t = c.timbre.tipo || 'sine';
    if (TIPOS_TIMBRE.includes(t)) {
      base.timbre = { ...timbrePadrao(t), ...c.timbre };
    } else {
      base.timbre = { ...base.timbre, ...c.timbre };
    }
  }

  // FM salva antes da opção de referência: mantém a portadora (soa igual).
  if (base.timbre.tipo === 'fm' && c.timbre && c.timbre.referencia === undefined) {
    base.timbre.referencia = 'portadora';
  }

  if (base.tipoObjeto === 'esculpido' && !TIMBRES_ESCULPIDO.includes(base.timbre.tipo)) {
    base.timbre = timbrePadrao('aditiva');
  }

  if (c.envelope && typeof c.envelope === 'object') {
    base.envelope = normalizarEnvelope(c.envelope);
  }
  if (typeof c.quantizacaoAltura === 'string') {
    base.quantizacaoAltura = { modo: c.quantizacaoAltura };
  } else if (c.quantizacaoAltura && typeof c.quantizacaoAltura === 'object') {
    base.quantizacaoAltura = { ...base.quantizacaoAltura, ...c.quantizacaoAltura };
  }
  if (c.serieAlturas && typeof c.serieAlturas === 'object') {
    base.serieAlturas = { ...serieAlturasPadrao(), ...c.serieAlturas };
  }
  if (base.serieAlturas && base.serieAlturas.ativa === true &&
      base.quantizacaoAltura.modo !== 'serie') {
    base.quantizacaoAltura = { modo: 'serie' };
    base.serieAlturas.ativa = false;
  }
  migrarCurvas(base, c);
  return base;
}

/** Copia automações, faixas e escalas válidas de `c` para `base`
 *  (camada ou master). */
function migrarCurvas(base, c) {
  if (c.automacoes && typeof c.automacoes === 'object') {
    for (const [id, pts] of Object.entries(c.automacoes)) {
      if (ehParametro(id) && Array.isArray(pts)) {
        base.automacoes[id] = pts.filter(p => p && Number.isFinite(p.t) && Number.isFinite(p.v));
      }
    }
  }
  if (Array.isArray(c.faixas)) {
    const vistas = [...new Set(c.faixas.filter(ehParametro))].slice(0, MAX_FAIXAS);
    if (vistas.length) base.faixas = vistas;
  }
  if (c.escalas && typeof c.escalas === 'object') {
    for (const [id, e] of Object.entries(c.escalas)) {
      if (!ehParametro(id) || !e || typeof e !== 'object') continue;
      const o = {};
      if (Number.isFinite(e.min)) o.min = e.min;
      if (Number.isFinite(e.max)) o.max = e.max;
      if (e.ima) o.ima = true;
      if (e.desligada) o.desligada = true;
      base.escalas[id] = o;
    }
  }
}

// ------------------------------------------------------------
// Master: curvas da saída geral (volume, filtros, EQ, retorno do reverb)
// ------------------------------------------------------------
export function criarMaster() {
  return { id: 'master', ehMaster: true, automacoes: {}, faixas: FAIXAS_MASTER.slice(), escalas: {} };
}
function migrarMaster(m) {
  const base = criarMaster();
  if (m && typeof m === 'object') {
    migrarCurvas(base, m);
    base.faixas = base.faixas.filter(id => aplicavel(id, base));
    if (!base.faixas.length) base.faixas = FAIXAS_MASTER.slice();
  }
  return base;
}
export function masterDoProjeto(projeto = estado.projeto) {
  if (!projeto.master) projeto.master = criarMaster();
  return projeto.master;
}
/** Dono das faixas de automação na tela: o master (modo "Automação
 *  Master") ou a camada selecionada. */
export function donoAutomacao() {
  return estado.modoMaster ? masterDoProjeto() : camadaSelecionada();
}
/** Camada ou master pelo id usado em estadoAutomacao. */
export function donoPorId(id) {
  return id === 'master' ? masterDoProjeto() : camadaPorId(id);
}

export function relacaoDaDependente(id) {
  return estado.projeto.relacoes.find(r => r.camadasDependentes.includes(id)) || null;
}

export function removerRelacao(id) {
  estado.projeto.relacoes = estado.projeto.relacoes.filter(r => r.id !== id);
}

export function criarRelacaoDaSelecao() {
  if (estado.selecao.length < 2) return null;
  const [ref, ...deps] = estado.selecao;
  const r = criarRelacao(ref, deps.slice());
  estado.projeto.relacoes.push(r);
  return r;
}