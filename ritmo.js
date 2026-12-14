// ============================================================
// ritmo.js — Distribuição dos ataques das camadas Nota
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================
//
// Três famílias:
//  A. Padrões na grade — o pulso continua; escolhem quais passos soam.
//  B. Progressões de intervalos — um único gesto ao longo do objeto;
//     os intervalos são medidos em passos (pulso / densidade), por isso
//     as curvas de andamento e densidade deformam o gesto.
//  C. Distribuições no objeto — N notas espalhadas pela duração do
//     polígono, em tempo real (andamento e densidade não valem).
//
// Cada ataque sai como { t, passo }: passo é o intervalo que define a
// duração nominal da nota (duração = passo × multiplicador).
//
// Módulo puro: sem DOM.
// ============================================================

export const DISTRIBUICOES = [
  { familia: 'Padrões na grade (o pulso continua)', itens: [
    { id: 'manual', nome: 'Padrão manual',
      dica: 'Sequência de 1 (ataque) e 0 (pausa) digitada abaixo, repetida em ciclo sobre o pulso.' },
    { id: 'euclidiano', nome: 'Euclidiano (k em n)',
      dica: 'Distribui k ataques em n passos da forma mais regular possível (3 em 8 = tresillo; 5 em 8 = cinquillo). A rotação escolhe por onde o ciclo começa. Camadas com k/n diferentes formam polirritmos que voltam a se alinhar.' },
    { id: 'fibonacciPalavra', nome: 'Quase periódico (Fibonacci)',
      dica: 'Sequência de ataques e pausas gerada pela regra 1→10, 0→1 (em matemática, palavra de Fibonacci): ordenada, mas nunca se repete. A proporção de ataques tende à razão áurea. Fica entre o pulso fixo e o acaso.' },
    { id: 'probabilistico', nome: 'Probabilístico',
      dica: 'Cada passo soa com probabilidade p. A grade continua presente, mas rarefeita de modo irregular. A probabilidade pode ter curva de automação: a camada se adensa ou se dissolve sem mudar o andamento.' },
    { id: 'jitter', nome: 'Grade com desvio gaussiano',
      dica: 'Usa o padrão manual, mas desloca cada ataque um pouco (desvio em % do passo, distribuição normal). Dá humanização, rubato ou "imprecisão de ensemble", sem perder o pulso.' },
  ] },
  { familia: 'Progressões de intervalos (um gesto no objeto)', itens: [
    { id: 'aritmetica', nome: 'Aritmética (linear)',
      dica: 'Os intervalos mudam em quantidades iguais, do intervalo inicial ao final (em passos). A mudança é percebida como brusca no fim, porque a diferença pesa mais nos intervalos curtos.' },
    { id: 'geometrica', nome: 'Geométrica',
      dica: 'Os intervalos mudam numa razão constante, do inicial ao final (em passos). Encurtando, é a "bola quicando", um accelerando natural; alongando, um ritardando que se dissolve. A mudança é percebida como uniforme.' },
    { id: 'fibonacci', nome: 'Fibonacci (1, 1, 2, 3, 5, 8…)',
      dica: 'Intervalos proporcionais à série de Fibonacci (cada valor é a soma dos dois anteriores), ajustados para preencher o objeto: expansão orgânica em proporção áurea. Ordem crescente, decrescente ou em espelho.' },
    { id: 'poisson', nome: 'Poisson (acaso, sem pulso)',
      dica: 'Intervalos aleatórios exponenciais, com média de um passo: chuva, granizo, contador Geiger. Não há pulso, só uma taxa média; a curva de densidade vira o controle principal.' },
  ] },
  { familia: 'Distribuições no objeto (N notas)', itens: [
    { id: 'gaussiana', nome: 'Gaussiana (nuvem)',
      dica: 'N notas sorteadas em torno de um centro, com espalhamento σ (em % da duração do objeto). A densidade cresce e se desfaz num único gesto; com o centro deslocado, o gesto fica assimétrico.' },
    { id: 'potencia', nome: 'Potência',
      dica: 'N notas em t = início + duração × (n/N)^k. k > 1 concentra as notas no começo e as rarefaz no fim; k < 1 faz o contrário; k = 1 distribui por igual.' },
    { id: 'proporcional', nome: 'Proporcional ao polígono',
      dica: 'N notas com densidade proporcional à altura do polígono em cada instante (em oitavas): onde ele se abre há mais notas, onde afunila há menos. A forma desenhada vira também a forma rítmica.' },
  ] },
];

const TODAS = DISTRIBUICOES.flatMap(f => f.itens);
export function infoDistribuicao(id) { return TODAS.find(d => d.id === id) || TODAS[0]; }

/** Modos em que o andamento e a densidade não valem (tempo real). */
export const DIST_TEMPO_REAL = ['gaussiana', 'potencia', 'proporcional'];

/** Campos de cada modo, para o painel. */
export const CAMPOS_DISTRIBUICAO = {
  euclidiano: [
    { chave: 'k', rotulo: 'Ataques (k)', min: 0, max: 64, passo: 1, inteiro: true },
    { chave: 'n', rotulo: 'Passos (n)', min: 1, max: 64, passo: 1, inteiro: true },
    { chave: 'rot', rotulo: 'Rotação', min: 0, max: 63, passo: 1, inteiro: true },
  ],
  fibonacciPalavra: [
    { chave: 'rot', rotulo: 'Rotação', min: 0, max: 63, passo: 1, inteiro: true,
      dica: 'Começa a sequência alguns passos adiante.' },
  ],
  probabilistico: [
    { chave: 'prob', rotulo: 'Probabilidade (%)', min: 0, max: 100, passo: 1 },
  ],
  jitter: [
    { chave: 'desvio', rotulo: 'Desvio (% do passo)', min: 0, max: 100, passo: 1 },
  ],
  aritmetica: [
    { chave: 'i0', rotulo: 'Intervalo inicial (passos)', min: 0.05, max: 64, passo: 0.05 },
    { chave: 'i1', rotulo: 'Intervalo final (passos)', min: 0.05, max: 64, passo: 0.05 },
  ],
  geometrica: [
    { chave: 'i0', rotulo: 'Intervalo inicial (passos)', min: 0.05, max: 64, passo: 0.05 },
    { chave: 'i1', rotulo: 'Intervalo final (passos)', min: 0.05, max: 64, passo: 0.05 },
  ],
  fibonacci: [
    { chave: 'termos', rotulo: 'Termos', min: 2, max: 20, passo: 1, inteiro: true },
    { chave: 'ordem', rotulo: 'Ordem', tipo: 'select',
      opcoes: [['crescente', 'crescente (expande)'], ['decrescente', 'decrescente (contrai)'],
               ['espelho', 'espelho (expande e contrai)']] },
  ],
  poisson: [],
  gaussiana: [
    { chave: 'notas', rotulo: 'Notas (N)', min: 1, max: 2000, passo: 1, inteiro: true },
    { chave: 'centro', rotulo: 'Centro (% do objeto)', min: 0, max: 100, passo: 1 },
    { chave: 'sigma', rotulo: 'Espalhamento σ (%)', min: 1, max: 100, passo: 1 },
  ],
  potencia: [
    { chave: 'notas', rotulo: 'Notas (N)', min: 1, max: 2000, passo: 1, inteiro: true },
    { chave: 'expoente', rotulo: 'Expoente (k)', min: 0.1, max: 10, passo: 0.1 },
  ],
  proporcional: [
    { chave: 'notas', rotulo: 'Notas (N)', min: 1, max: 2000, passo: 1, inteiro: true },
  ],
};

export function distribuicaoPadrao() {
  return { modo: 'manual', k: 3, n: 8, rot: 0, prob: 50, desvio: 10,
           i0: 2, i1: 0.25, termos: 8, ordem: 'crescente', notas: 24,
           centro: 50, sigma: 20, expoente: 2 };
}

/** Mescla com os padrões e limita cada campo. */
export function normalizarDistribuicao(d) {
  const out = { ...distribuicaoPadrao(), ...(d && typeof d === 'object' ? d : {}) };
  if (!TODAS.some(x => x.id === out.modo)) out.modo = 'manual';
  for (const campos of Object.values(CAMPOS_DISTRIBUICAO)) {
    for (const c of campos) {
      if (c.tipo === 'select') {
        if (!c.opcoes.some(o => o[0] === out[c.chave])) out[c.chave] = c.opcoes[0][0];
        continue;
      }
      let v = Number(out[c.chave]);
      if (!Number.isFinite(v)) v = distribuicaoPadrao()[c.chave];
      v = Math.max(c.min, Math.min(c.max, v));
      out[c.chave] = c.inteiro ? Math.round(v) : v;
    }
  }
  return out;
}

// ------------------------------------------------------------
// Auxiliares
// ------------------------------------------------------------
function gauss(rand) {
  let u = 0; while (u <= 1e-12) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** Padrão euclidiano: k ataques em n passos, com rotação. */
export function padraoEuclidiano(k, n, rot = 0) {
  n = Math.max(1, Math.round(n)); k = Math.max(0, Math.min(n, Math.round(k)));
  const out = [];
  for (let i = 0; i < n; i++) out.push((((i + rot) * k) % n) < k ? 1 : 0);
  return out;
}

/** Palavra de Fibonacci (1→10, 0→1) com pelo menos n símbolos. */
export function palavraFibonacci(n) {
  let s = [1];
  while (s.length < n) {
    const prox = [];
    for (const b of s) { if (b === 1) prox.push(1, 0); else prox.push(1); }
    s = prox;
  }
  return s;
}

/** Grade de passos do objeto (a mesma da versão sem distribuição). */
function grade(t0, t1, passoFixo, variavel, passoEm) {
  const slots = [];
  if (!variavel) {
    const nSlots = Math.max(1, Math.floor((t1 - t0) / passoFixo));
    for (let i = 0; i < nSlots; i++) slots.push({ t: t0 + i * passoFixo, passo: passoFixo });
    return slots;
  }
  for (let t = t0; slots.length < 100000; ) {
    const p = passoEm(t);
    if (slots.length && t + p > t1 + 1e-9) break;
    slots.push({ t, passo: p });
    t += p;
    if (t >= t1) break;
  }
  return slots;
}

/** Tempo medido em passos: U = passos no objeto; tDe(u) = instante. */
function mapaPassos(t0, t1, passoFixo, variavel, passoEm) {
  if (!variavel) return { U: (t1 - t0) / passoFixo, tDe: u => t0 + u * passoFixo };
  const n = Math.min(200000, Math.max(400, Math.ceil((t1 - t0) / 0.005)));
  const dt = (t1 - t0) / n;
  const us = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) us[i + 1] = us[i] + dt / passoEm(t0 + (i + 0.5) * dt);
  const tDe = (u) => {
    if (u <= 0) return t0;
    if (u >= us[n]) return t1;
    let lo = 0, hi = n;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (us[m] <= u) lo = m; else hi = m; }
    const f = (u - us[lo]) / Math.max(1e-12, us[lo + 1] - us[lo]);
    return t0 + (lo + f) * dt;
  };
  return { U: us[n], tDe };
}

/** Intervalos (em passos) → ataques em tempo real. */
function deIntervalos(I, mapa) {
  const out = [];
  let u = 0;
  for (const d of I) {
    const ta = mapa.tDe(u), tb = mapa.tDe(u + d);
    out.push({ t: ta, passo: Math.max(0.001, tb - ta) });
    u += d;
  }
  return out;
}
function escalar(I, U) {
  const soma = I.reduce((a, b) => a + b, 0);
  return soma > 0 ? I.map(x => x * U / soma) : I;
}

/** Posições (0..1 do objeto) → ataques; passo = distância até a próxima. */
function dePosicoes(xs, t0, t1) {
  const L = t1 - t0;
  const ts = xs.map(x => t0 + Math.max(0, Math.min(1, x)) * L).filter(t => t < t1).sort((a, b) => a - b);
  return ts.map((t, i) => {
    let p = i + 1 < ts.length ? ts[i + 1] - t : (i > 0 ? t - ts[i - 1] : t1 - t);
    return { t, passo: Math.max(0.001, Math.min(p, t1 - t) || 0.001) };
  });
}

// ------------------------------------------------------------
// Geração
// ------------------------------------------------------------
/**
 * @param d          distribuição normalizada
 * @param t0, t1     extensão do objeto
 * @param o.passoFixo, o.variavel, o.passoEm   passo (pulso/densidade)
 * @param o.padrao   padrão manual (array de 0/1)
 * @param o.rand     gerador (0..1) próprio da distribuição
 * @param o.probEm   (t) → probabilidade 0..100 (com curva)
 * @param o.larguraEm (t) → altura do polígono em oitavas
 */
export function gerarAtaques(d, t0, t1, o) {
  const MAX = 20000;
  const modo = d.modo;
  const L = t1 - t0;

  // ---- A. Grade ----
  if (['manual', 'euclidiano', 'fibonacciPalavra', 'probabilistico', 'jitter'].includes(modo)) {
    const slots = grade(t0, t1, o.passoFixo, o.variavel, o.passoEm);
    let soa;
    if (modo === 'euclidiano') {
      const pad = padraoEuclidiano(d.k, d.n, d.rot);
      soa = (i) => pad[i % pad.length] === 1;
    } else if (modo === 'fibonacciPalavra') {
      const pal = palavraFibonacci(slots.length + d.rot + 1);
      soa = (i) => pal[i + d.rot] === 1;
    } else if (modo === 'probabilistico') {
      soa = (i) => o.rand() * 100 < o.probEm(slots[i].t);
    } else {
      const pad = o.padrao;
      soa = (i) => pad[i % pad.length] === 1;
    }
    const out = [];
    for (let i = 0; i < slots.length; i++) if (soa(i)) out.push({ ...slots[i] });
    if (modo === 'jitter' && d.desvio > 0) {
      for (const a of out) {
        a.t = Math.max(t0, Math.min(t1 - 0.001, a.t + gauss(o.rand) * a.passo * d.desvio / 100));
      }
      out.sort((a, b) => a.t - b.t);
    }
    return out;
  }

  // ---- B. Progressões (em passos) ----
  if (['aritmetica', 'geometrica', 'fibonacci', 'poisson'].includes(modo)) {
    const mapa = mapaPassos(t0, t1, o.passoFixo, o.variavel, o.passoEm);
    const U = mapa.U;
    if (!(U > 0)) return [];
    let I = [];
    if (modo === 'aritmetica') {
      const a = d.i0, b = d.i1;
      const N = Math.max(1, Math.min(MAX, Math.round(U / ((a + b) / 2))));
      for (let k = 0; k < N; k++) I.push(N === 1 ? a : a + (b - a) * k / (N - 1));
      I = escalar(I, U);
    } else if (modo === 'geometrica') {
      const a = d.i0, b = d.i1;
      const soma = (N) => {
        if (N === 1) return a;
        const r = Math.pow(b / a, 1 / (N - 1));
        return Math.abs(r - 1) < 1e-9 ? N * a : a * (Math.pow(r, N) - 1) / (r - 1);
      };
      let melhor = 1, erro = Infinity;
      for (let N = 1; N <= MAX; N++) {
        const s = soma(N), e = Math.abs(s - U);
        if (e < erro) { erro = e; melhor = N; }
        if (s > U * 1.5) break;
      }
      const N = melhor, r = N > 1 ? Math.pow(b / a, 1 / (N - 1)) : 1;
      for (let k = 0; k < N; k++) I.push(a * Math.pow(r, k));
      I = escalar(I, U);
    } else if (modo === 'fibonacci') {
      const F = [1, 1];
      while (F.length < d.termos) F.push(F[F.length - 1] + F[F.length - 2]);
      const f = F.slice(0, d.termos);
      if (d.ordem === 'decrescente') I = f.slice().reverse();
      else if (d.ordem === 'espelho') I = [...f, ...f.slice(0, -1).reverse()];
      else I = f;
      I = escalar(I, U);
    } else {  // poisson
      let u = 0;
      while (u < U && I.length < MAX) {
        let x = -Math.log(1 - o.rand());
        if (u + x > U) x = U - u;
        I.push(x); u += x;
      }
    }
    return deIntervalos(I, mapa);
  }

  // ---- C. Distribuições no objeto (tempo real) ----
  const N = Math.max(1, Math.min(MAX, d.notas));
  const xs = [];
  if (modo === 'gaussiana') {
    const c = d.centro / 100, s = Math.max(0.005, d.sigma / 100);
    for (let tent = 0; xs.length < N && tent < N * 50; tent++) {
      const x = c + gauss(o.rand) * s;
      if (x >= 0 && x < 1) xs.push(x);
    }
  } else if (modo === 'potencia') {
    for (let k = 0; k < N; k++) xs.push(Math.pow(k / N, d.expoente));
  } else if (modo === 'proporcional') {
    const M = 512;
    const cdf = new Float64Array(M + 1);
    for (let i = 0; i < M; i++) cdf[i + 1] = cdf[i] + Math.max(0, o.larguraEm(t0 + (i + 0.5) * L / M));
    const total = cdf[M];
    for (let k = 0; k < N; k++) {
      const alvo = (k + 0.5) / N;
      if (!(total > 0)) { xs.push(alvo); continue; }
      const v = alvo * total;
      let lo = 0, hi = M;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cdf[m] <= v) lo = m; else hi = m; }
      const f = (v - cdf[lo]) / Math.max(1e-12, cdf[lo + 1] - cdf[lo]);
      xs.push((lo + f) / M);
    }
  }
  return dePosicoes(xs, t0, t1);
}
