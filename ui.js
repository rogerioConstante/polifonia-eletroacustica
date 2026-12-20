// ============================================================
// ui.js — Interações: mouse, teclado, painel, persistência
// Polifonia Eletroacústica — Copyright (C) 2026 Rogério Tavares Constante
// Licença GPL-3.0 ou posterior (ver LICENSE).
// ============================================================

import {
  estado, pushUndo, undo, redo, criarCamada, camadaPorId,
  camadaSelecionada, estaSelecionada, uid, timbrePadrao,
  pontoAutomacao, criarRelacaoDaSelecao, removerRelacao,
  normalizarEnvelope, MAX_PONTOS_ENVELOPE, extensaoTemporal, TIMBRES_ESCULPIDO,
  harmonicoPadrao, TRATAMENTOS_HARMONICOS, donoAutomacao, donoPorId,
} from './model.js';
import { resumoHarmonico } from './harmonia.js';
import { amostrasEnvelope } from './espectro.js';
import {
  initView, marcarRender, tamanhoCanvas, tParaX, xParaT,
  fParaY, yParaF, midiParaHz, hzParaMidi, estadoAutomacao,
  automacaoHitTest, valorParaY, yParaValor, CALHA_PX, REGUA_PX,
} from './view.js';
import {
  baixarProjeto, abrirProjetoDialogo, novoProjeto,
  restaurarAutosave, iniciarAutosave, salvarAutosave,
} from './persist.js';
import {
  motor, tocarSomenteSelecionada, valoresAtingidos, recalcularAtingidos, gerarEventosCamada,
} from './audio.js';
import { exportarWAV } from './export.js';
import { parseSerie, resumoSerie } from './serie.js';
import { listarArquivos, urlArquivo } from './arquivos.js';
import { portadoraEsculpido } from './continuo.js';
import {
  DISTRIBUICOES, CAMPOS_DISTRIBUICAO, DIST_TEMPO_REAL, infoDistribuicao, normalizarDistribuicao,
} from './ritmo.js';
import {
  MAX_FAIXAS, FAIXAS_PADRAO, FAIXAS_MASTER, PARAMETROS, GERAIS, RITMO, parametrosDisponiveis, aplicavel,
  nomeParametro, curtoParametro, corParametro, escalaDe, desnormalizar, normalizar,
  limitesParametro, temCurva, temPontos, curvaDesligada, imaRazao, formatarParametro,
  textoEditavelParametro, unidadeParametro, lerParametro,
} from './automacao.js';

let canvas;

export function initUI(canvasEl) {
  canvas = canvasEl;
  initView(canvas);
  const restaurou = restaurarAutosave();

  ligarFerramentas();
  ligarPainelProjeto();
  ligarPainelCamada();
  ligarPainelEnvelope();
  ligarPainelSerie();
  ligarPainelRelacoes();
  ligarMouse();
  ligarAutomacoes();
  ligarTeclado();
  ligarBotoesZoom();
  ligarTransporte();
  ligarExportacao();

  motor._onFrame = () => { seguirCursor(); marcarRender(); };
  motor._onStatus = (txt) => setStatus(txt, true);  // andamento do cálculo
  motor._onFim = () => {
    const btnPlay = document.getElementById('btnPlay');
    if (btnPlay) btnPlay.textContent = '▶';
    const fill = document.getElementById('medidorFill');
    if (fill) fill.style.width = '0%';
    setStatus('fim');
    marcarRender();
  };

  // Rola só se o trecho [t, tFim] não estiver inteiro na tela. A margem
  // é proporcional ao zoom (10% da largura visível), não 0,5 s fixos:
  // com zoom forte, 0,5 s podia empurrar a camada para fora da tela.
  window.__rolarParaTempo = (t, tFim = t) => {
    if (typeof t !== 'number' || !isFinite(t)) return;
    const larguraUtil = tamanhoCanvas().W - CALHA_PX;
    const span = larguraUtil / estado.zoomX;
    const visivelIni = estado.scrollX;
    const visivelFim = estado.scrollX + span;
    if (t < visivelIni || Math.min(tFim, t + span * 0.8) > visivelFim) {
      estado.scrollX = Math.max(0, t - span * 0.1);
      marcarRender();
    }
  };

  iniciarAutosave();
  atualizarPainel();
  marcarRender();
  if (restaurou) setStatus('autosave restaurado');
}

// -------- Seguir o cursor --------
// Preferência do usuário (não vai no projeto). Com ela ligada, durante a
// reprodução o cursor anda livre até o meio da tela; daí em diante a tela
// corre e o cursor fica no centro. Rolar ou dar zoom à mão pausa o
// acompanhamento até o próximo play.
const CHAVE_SEGUIR = 'polifonia_seguir_cursor';
let seguirLigado = false;
let seguirPausado = false;
try { seguirLigado = localStorage.getItem(CHAVE_SEGUIR) === '1'; } catch (_) {}

function seguirCursor() {
  if (!seguirLigado || seguirPausado || !motor.tocando) return;
  const t = window.__tempoReproducao;
  if (typeof t !== 'number' || !isFinite(t)) return;
  const span = (tamanhoCanvas().W - CALHA_PX) / estado.zoomX;
  if (!(span > 0)) return;
  // Não passa do fim da composição (sem área vazia depois da duração total).
  const maxScroll = Math.max(0, estado.projeto.duracaoTotal - span);
  let novo = estado.scrollX;
  if (t < estado.scrollX || t > estado.scrollX + span) novo = t - span * 0.1;  // fora da tela
  else if (t > estado.scrollX + span / 2) novo = t - span / 2;                // passou do meio
  novo = Math.max(0, Math.min(maxScroll, novo));
  if (novo !== estado.scrollX) estado.scrollX = novo;
}
/** Rolagem ou zoom feitos à mão durante a reprodução. */
function interacaoManualTela() { if (motor.tocando) seguirPausado = true; }

// -------- Automação Master --------
// Alterna as faixas de baixo entre a camada selecionada e o master.
export function definirModoMaster(ligado) {
  estado.modoMaster = !!ligado;
  estadoAutomacao.selecionada = null; estadoAutomacao.arrasto = null;
  const b = document.getElementById('btnMaster');
  if (b) b.classList.toggle('ativo', estado.modoMaster);
  renderizarFaixas(true); marcarRender();
}
function ligarMaster() {
  const b = document.getElementById('btnMaster'); if (!b) return;
  b.onclick = () => {
    definirModoMaster(!estado.modoMaster);
    setStatus(estado.modoMaster
      ? 'Automação Master: as faixas mostram a saída geral'
      : 'faixas da camada selecionada');
  };
}
let ultimaSelecaoVista = '';

// Parciais fora do polígono (desenho): preferência guardada no navegador.
const CHAVE_FORA = 'polifonia_parciais_fora';
try { estado.parciaisFora = localStorage.getItem(CHAVE_FORA) !== '0'; } catch (_) {}
function ligarParciaisFora() {
  const b = document.getElementById('btnFora'); if (!b) return;
  const atualizar = () => {
    b.classList.toggle('ativo', estado.parciaisFora);
    b.title = estado.parciaisFora
      ? 'Parciais fora do polígono: visíveis (harmônicos da Nota e do Glissando que soam além da borda)'
      : 'Parciais fora do polígono: ocultos (só o desenho; o som não muda)';
  };
  b.onclick = () => {
    estado.parciaisFora = !estado.parciaisFora;
    try { localStorage.setItem(CHAVE_FORA, estado.parciaisFora ? '1' : '0'); } catch (_) {}
    atualizar();
    setStatus(estado.parciaisFora ? 'parciais fora do polígono: visíveis' : 'parciais fora do polígono: ocultos');
    marcarRender();
  };
  atualizar();
}

function ligarSeguir() {
  const b = document.getElementById('btnSeguir'); if (!b) return;
  const atualizar = () => {
    b.classList.toggle('ativo', seguirLigado);
    b.title = seguirLigado
      ? 'Seguir o cursor: ligado (a tela corre durante a reprodução)'
      : 'Seguir o cursor: desligado (a tela fica parada)';
  };
  b.onclick = () => {
    seguirLigado = !seguirLigado;
    seguirPausado = false;
    try { localStorage.setItem(CHAVE_SEGUIR, seguirLigado ? '1' : '0'); } catch (_) {}
    atualizar();
    setStatus(seguirLigado ? 'seguir o cursor: ligado' : 'seguir o cursor: desligado');
    marcarRender();
  };
  atualizar();
}

/** Tecla Home: cursor no início do projeto.
 *  - tocando a composição: recomeça do início;
 *  - tocando uma seleção: recomeça a seleção (o trecho antes dela é mudo);
 *  - pausado ou parado: para, e o próximo ▶ começa do início.
 *  A tela volta ao começo (no caso da seleção, ao início dela). */
function irParaInicio() {
  const tocandoSelecao = motor.tocando && motor.modo && motor.modo.somenteCamadaId;
  if (tocandoSelecao) { document.getElementById('btnPlayCamada').click(); return; }
  const tocando = motor.tocando;
  motor.parar();
  estado.inicioPlay = 0;
  estado.scrollX = 0;
  if (tocando) document.getElementById('btnPlay').click();
  else {
    document.getElementById('btnPlay').textContent = '▶';
    setStatus('cursor no início');
  }
  marcarRender();
}

/** Início do ▶ da composição: a marca da régua, se cair dentro da duração. */
function inicioDoPlay() {
  const t = estado.inicioPlay || 0;
  return t < estado.projeto.duracaoTotal ? t : 0;
}
/** Clique (ou arrasto) na régua do tempo: move a marca de início do ▶.
 *  Pausado, o ponto de retomada vai junto. */
function moverInicioPlay(t) {
  t = Math.max(0, Math.min(estado.projeto.duracaoTotal, t));
  estado.inicioPlay = t;
  const m = motor.modo;
  const foraDaSelecao = m && m.somenteCamadaId && t >= m.fimCursor;
  if (motor.pausado && !foraDaSelecao) {
    motor.tPausa = t;
    window.__tempoReproducao = t;
  }
  if (!motor.tocando) {
    const el = document.getElementById('tempoAtual');
    if (el) el.textContent = t.toFixed(2) + ' s';
  }
  marcarRender();
}
/** Ao soltar o mouse na régua: tocando, a reprodução salta para a marca. */
async function aplicarInicioPlay() {
  const t = estado.inicioPlay;
  if (!motor.tocando) {
    setStatus(`início do ▶ em ${t.toFixed(2)} s` + (motor.pausado ? ' (pausado)' : ''));
    return;
  }
  seguirPausado = false;
  const m = motor.modo;
  try {
    if (m && m.somenteCamadaId) {
      if (t >= m.fimCursor) { setStatus('a marca está depois do fim da seleção'); return; }
      await motor.play(t, { somenteCamadaId: m.somenteCamadaId, ate: m.ate, fimCursor: m.fimCursor });
    } else {
      await motor.play(t, {});
    }
    setStatus(`tocando a partir de ${t.toFixed(2)} s` + avisoRender());
  } catch (e) { setStatus('erro de áudio: ' + e.message); }
}

// -------- Transporte --------
function ligarTransporte() {
  ligarSeguir();
  ligarParciaisFora();
  ligarMaster();
  const btnPlay = document.getElementById('btnPlay');
  const btnPlayCamada = document.getElementById('btnPlayCamada');
  const btnStop = document.getElementById('btnStop');

  btnPlay.onclick = async () => {
    try {
      if (motor.tocando) { motor.pausar(); btnPlay.textContent = '▶'; setStatus('pausado'); }
      else {
        seguirPausado = false;
        const ok = motor.pausado ? await motor.retomar() : await motor.play(inicioDoPlay(), {});
        if (ok) { btnPlay.textContent = '⏸'; setStatus('tocando' + avisoRender()); }
      }
    } catch (e) { setStatus('erro de áudio: ' + e.message); }
  };
  btnPlayCamada.onclick = async () => {
    try {
      const cams = estado.selecao.map(id => camadaPorId(id)).filter(Boolean);
      if (!cams.length) return;
      if (motor.tocando || motor.pausado) motor.parar();
      seguirPausado = false;
      const ok = await tocarSomenteSelecionada();
      const desc = cams.length === 1
        ? cams[0].nome + ' (relações ignoradas)'
        : cams.length + ' camadas selecionadas (' + cams.map(c => c.nome).join(', ') + ')';
      if (ok) { btnPlay.textContent = '⏸'; setStatus('tocando somente ' + desc + avisoRender()); }
    } catch (e) { setStatus('erro de áudio: ' + e.message); }
  };
  btnStop.onclick = () => {
    motor.parar(); btnPlay.textContent = '▶'; setStatus('parado');
    const ti = inicioDoPlay();
    const elT = document.getElementById('tempoAtual');
    if (elT && ti > 0) elT.textContent = ti.toFixed(2) + ' s';
    const fill = document.getElementById('medidorFill'); if (fill) fill.style.width = '0%';
    marcarRender();
  };
  atualizarBotaoCamada();
}
function atualizarBotaoCamada() {
  const btn = document.getElementById('btnPlayCamada');
  if (!btn) return;
  btn.disabled = estado.selecao.length === 0;
  btn.textContent = estado.selecao.length > 1 ? `▶ Seleção (${estado.selecao.length})` : '▶ Seleção';
}

// -------- Automações: faixas dinâmicas --------
let assinaturaFaixas = '';
function faixasDaCamada(cam) {
  if (cam && Array.isArray(cam.faixas) && cam.faixas.length) return cam.faixas;
  return cam && cam.ehMaster ? FAIXAS_MASTER : FAIXAS_PADRAO;
}

/** Monta as faixas da camada selecionada (só quando algo mudou). */
export function renderizarFaixas(forcar = false) {
  const cont = document.getElementById('automacoes'); if (!cont) return;
  const cam = donoAutomacao();
  const faixas = faixasDaCamada(cam);
  const t = (cam && cam.timbre) || {};
  const comCurva = cam ? Object.keys(PARAMETROS).filter(id => temPontos(cam, id))
    .map(id => curvaDesligada(cam, id) ? id + ':off' : id) : [];
  cont.classList.toggle('modoMaster', !!(cam && cam.ehMaster));
  const assin = JSON.stringify([cam && cam.id, faixas, t.tipo, t.material, t.referencia,
                                cam && cam.tipoObjeto, comCurva,
                                cam && cam.distribuicao && cam.distribuicao.modo]);
  if (!forcar && assin === assinaturaFaixas) return;
  assinaturaFaixas = assin;
  atualizarResumoRitmo();
  fecharDlgFaixa();
  cont.innerHTML = '';
  const disp = cam ? parametrosDisponiveis(cam) : GERAIS;

  faixas.forEach((id, idx) => {
    const fx = document.createElement('div');
    fx.className = 'faixa';
    fx.dataset.tipo = id;
    fx.style.setProperty('--cor-faixa', corParametro(id));
    const ativa = !cam || aplicavel(id, cam);
    if (!ativa) fx.classList.add('inativa');

    const lab = document.createElement('div');
    lab.className = 'faixaLabel';
    const sel = document.createElement('select');
    sel.disabled = !cam;
    sel.title = nomeParametro(id, cam) + (ativa ? '' : ' — inativo para o timbre/objeto atual');
    const opcao = (grupo, pid, sufixo = '') => {
      const o = document.createElement('option');
      o.value = pid;
      o.textContent = `${curtoParametro(pid, cam)} — ${nomeParametro(pid, cam)}` +
        (cam && temPontos(cam, pid) ? (curvaDesligada(cam, pid) ? ' ○' : ' ●') : '') + sufixo;
      o.disabled = pid !== id && faixas.includes(pid);
      grupo.appendChild(o);
    };
    const gG = document.createElement('optgroup'); gG.label = 'Gerais';
    for (const pid of GERAIS) if (!cam || aplicavel(pid, cam)) opcao(gG, pid);
    sel.appendChild(gG);
    const deRitmo = disp.filter(pid => RITMO.includes(pid));
    if (deRitmo.length) {
      const gR = document.createElement('optgroup'); gR.label = 'Ritmo';
      for (const pid of deRitmo) opcao(gR, pid);
      sel.appendChild(gR);
    }
    const deTimbre = disp.filter(pid => !GERAIS.includes(pid) && !RITMO.includes(pid));
    if (deTimbre.length) {
      const gT = document.createElement('optgroup'); gT.label = 'Timbre';
      for (const pid of deTimbre) opcao(gT, pid);
      sel.appendChild(gT);
    }
    if (!ativa) {
      const gI = document.createElement('optgroup'); gI.label = 'Inativo';
      opcao(gI, id, ' (inativo)');
      sel.appendChild(gI);
    }
    sel.value = id;
    sel.style.setProperty('--cor-texto-faixa', corParametro(id));
    sel.addEventListener('change', () => {
      const c = donoAutomacao(); if (!c) return;
      pushUndo();
      c.faixas = faixasDaCamada(c).slice();
      c.faixas[idx] = sel.value;
      estadoAutomacao.selecionada = null;
      renderizarFaixas(); marcarRender();
    });
    lab.appendChild(sel);

    const btns = document.createElement('div');
    btns.className = 'faixaBotoes';
    const bCfg = document.createElement('button');
    bCfg.textContent = '⚙';
    bCfg.title = 'Configurar faixa: escala, liga/desliga da curva, apagar';
    if (cam && temPontos(cam, id) && curvaDesligada(cam, id)) bCfg.classList.add('curvaOff');
    bCfg.disabled = !cam;
    bCfg.addEventListener('click', () => abrirDlgFaixa(id, fx));
    const bRem = document.createElement('button');
    bRem.textContent = '×'; bRem.title = 'Remover esta faixa (a curva fica guardada)';
    bRem.disabled = !cam || faixas.length <= 1;
    bRem.addEventListener('click', () => {
      const c = donoAutomacao(); if (!c) return;
      pushUndo();
      c.faixas = faixasDaCamada(c).filter((_, i) => i !== idx);
      estadoAutomacao.selecionada = null;
      renderizarFaixas(); marcarRender();
    });
    btns.appendChild(bCfg); btns.appendChild(bRem);
    lab.appendChild(btns);

    const cv = document.createElement('canvas');
    cv.className = 'faixaCanvas';
    fx.appendChild(lab); fx.appendChild(cv);
    cont.appendChild(fx);
  });

  const rod = document.createElement('div');
  rod.className = 'faixasRodape';
  const bAdd = document.createElement('button');
  bAdd.textContent = '+ faixa';
  bAdd.title = `Adicionar faixa de automação (até ${MAX_FAIXAS})`;
  bAdd.disabled = !cam || faixas.length >= MAX_FAIXAS;
  bAdd.addEventListener('click', () => {
    const c = donoAutomacao(); if (!c) return;
    const atuais = faixasDaCamada(c);
    if (atuais.length >= MAX_FAIXAS) return;
    const livres = parametrosDisponiveis(c).filter(pid => !atuais.includes(pid));
    if (!livres.length) { setStatus('todos os parâmetros já estão em faixas'); return; }
    // Prefere um parâmetro do timbre, se houver.
    const novo = livres.find(pid => PARAMETROS[pid].timbre)
      || livres.find(pid => !GERAIS.includes(pid)) || livres[0];
    pushUndo();
    c.faixas = [...atuais, novo];
    renderizarFaixas(); marcarRender();
  });
  rod.appendChild(bAdd);
  cont.appendChild(rod);
  marcarRender();
}

// ---- Escala da faixa ----
let dlgFaixaParam = null;
function fecharDlgFaixa() {
  const dlg = document.getElementById('dlgFaixa');
  if (dlg) dlg.style.display = 'none';
  dlgFaixaParam = null;
}
function arredondar(v) { return +(+v).toPrecision(5); }
function preencherDlgFaixa() {
  const cam = donoAutomacao(); const id = dlgFaixaParam;
  if (!cam || !id) return;
  const d = PARAMETROS[id];
  const esc = escalaDe(cam, id);
  const [lo, hi] = limitesParametro(id, cam);
  document.querySelector('#dlgFaixa .dlgFaixaTitulo').textContent = nomeParametro(id, cam);
  document.getElementById('fxMin').value = arredondar(esc.min);
  document.getElementById('fxMax').value = arredondar(esc.max);
  document.getElementById('fxImaLinha').style.display = d.ima ? '' : 'none';
  document.getElementById('fxIma').checked = esc.ima;
  const tem = temPontos(cam, id);
  const lig = document.getElementById('fxLigada');
  lig.checked = !curvaDesligada(cam, id);
  lig.disabled = !tem;
  document.getElementById('fxLigadaLinha').classList.toggle('semCurva', !tem);
  document.getElementById('fxDica').textContent =
    `Limites: ${formatarParametro(id, lo)} a ${formatarParametro(id, hi)} · escala ` +
    `${d.escala === 'log' ? 'logarítmica' : 'linear'}. A escala só muda a visualização: ` +
    'os valores da curva ficam como estão.';
}
function abrirDlgFaixa(id, fxEl) {
  const cam = donoAutomacao(); if (!cam) return;
  const dlg = document.getElementById('dlgFaixa'); if (!dlg) return;
  dlgFaixaParam = id;
  preencherDlgFaixa();
  const r = fxEl.getBoundingClientRect();
  dlg.style.left = Math.min(window.innerWidth - 270, r.left + CALHA_PX + 8) + 'px';
  dlg.style.top = '';
  dlg.style.bottom = Math.max(8, window.innerHeight - r.top + 6) + 'px';
  dlg.style.display = 'block';
}
function ligarDlgFaixa() {
  const dlg = document.getElementById('dlgFaixa'); if (!dlg) return;
  const ajuste = (cam, id) => (cam.escalas = cam.escalas || {}, cam.escalas[id] = cam.escalas[id] || {});
  for (const campoId of ['fxMin', 'fxMax']) {
    const el = document.getElementById(campoId);
    el.addEventListener('focus', () => { if (donoAutomacao()) pushUndo(); });
    el.addEventListener('change', () => {
      const cam = donoAutomacao(); const id = dlgFaixaParam;
      if (!cam || !id) return;
      const [lo, hi] = limitesParametro(id, cam);
      const log = PARAMETROS[id].escala === 'log';
      let mn = +document.getElementById('fxMin').value;
      let mx = +document.getElementById('fxMax').value;
      if (!Number.isFinite(mn) || !Number.isFinite(mx)) { preencherDlgFaixa(); return; }
      mn = Math.max(lo, Math.min(hi, mn)); mx = Math.max(lo, Math.min(hi, mx));
      if (log && mn <= 0) mn = Math.max(lo, 1e-3);
      if (!(mx > mn)) { setStatus('o máximo precisa ser maior que o mínimo'); preencherDlgFaixa(); return; }
      const a = ajuste(cam, id); a.min = mn; a.max = mx;
      preencherDlgFaixa(); marcarRender();
    });
  }
  document.getElementById('fxIma').addEventListener('change', (e) => {
    const cam = donoAutomacao(); const id = dlgFaixaParam;
    if (!cam || !id) return;
    pushUndo();
    const a = ajuste(cam, id);
    if (e.target.checked) {
      a.ima = true;
      // Prende também os pontos que já existem.
      for (const p of (cam.automacoes[id] || [])) p.v = imaRazao(p.v);
      setStatus('ímã ligado: pontos presos em razões simples');
    } else delete a.ima;
    marcarRender();
  });
  document.getElementById('fxLigada').addEventListener('change', (e) => {
    const cam = donoAutomacao(); const id = dlgFaixaParam;
    if (!cam || !id || !temPontos(cam, id)) return;
    pushUndo();
    const a = ajuste(cam, id);
    if (e.target.checked) { delete a.desligada; setStatus('curva ligada'); }
    else { a.desligada = true; setStatus('curva desligada: o som usa o valor do painel'); }
    renderizarFaixas(); marcarRender();
    // renderizarFaixas fecha o diálogo ao reconstruir; reabre na mesma faixa.
    const fx = document.querySelector(`#automacoes .faixa[data-tipo="${id}"]`);
    if (fx) abrirDlgFaixa(id, fx);
  });
  document.getElementById('fxPadrao').addEventListener('click', () => {
    const cam = donoAutomacao(); const id = dlgFaixaParam;
    if (!cam || !id) return;
    pushUndo();
    const a = ajuste(cam, id); delete a.min; delete a.max;
    preencherDlgFaixa(); marcarRender();
  });
  document.getElementById('fxApagar').addEventListener('click', () => {
    const cam = donoAutomacao(); const id = dlgFaixaParam;
    if (!cam || !id || !temPontos(cam, id)) return;
    pushUndo();
    cam.automacoes[id] = [];
    estadoAutomacao.selecionada = null;
    setStatus('curva apagada: vale o valor do painel');
    renderizarFaixas(); marcarRender();
  });
  document.getElementById('fxFechar').addEventListener('click', fecharDlgFaixa);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') fecharDlgFaixa(); });
}

/** Valor do parâmetro na altura y da faixa (escala, limites e ímã). */
function valorNaFaixa(cam, tipo, y, h) {
  const esc = escalaDe(cam, tipo);
  let v = desnormalizar(yParaValor(y, h), esc);
  const [lo, hi] = limitesParametro(tipo, cam);
  v = Math.min(hi, Math.max(lo, v));
  if (esc.ima) v = imaRazao(v);
  return v;
}

// -------- Automações --------
function ligarAutomacoes() {
  ligarDlgFaixa();
  renderizarFaixas(true);
  const cont = document.getElementById('automacoes'); if (!cont) return;
  cont.addEventListener('mousedown', soltarFocoCampo);
  cont.addEventListener('mousedown', onAutomacaoMouseDown);
  cont.addEventListener('dblclick', onAutomacaoDblClick);
  cont.addEventListener('contextmenu', e => {
    const cv = e.target.closest('.faixaCanvas'); if (!cv) return;
    e.preventDefault();
    const { x, y } = posNoCanvas(cv, e);
    const hit = automacaoHitTest(cv, x, y);
    if (hit && hit.idx >= 0) removerPontoAutomacao(hit.tipo, hit.ponto);
  });
  window.addEventListener('mousemove', onAutomacaoMouseMove);
  window.addEventListener('mouseup', onAutomacaoMouseUp);
}
function posNoCanvas(cv, e) {
  const r = cv.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function onAutomacaoMouseDown(e) {
  if (e.button !== 0) return;
  const cv = e.target.closest('.faixaCanvas'); if (!cv) return;
  const cam = donoAutomacao(); if (!cam) return;
  const { x, y } = posNoCanvas(cv, e);
  const tipo = cv.parentElement.dataset.tipo;
  if (!aplicavel(tipo, cam)) { setStatus('parâmetro inativo para o timbre / objeto atual'); return; }
  const h = cv.getBoundingClientRect().height;
  const hit = automacaoHitTest(cv, x, y);
  if (hit && hit.idx >= 0) {
    if (e.altKey) { alternarCurvaPonto(cam, tipo, hit.ponto); return; }
    pushUndo();
    estadoAutomacao.selecionada = { camId: cam.id, tipo, ponto: hit.ponto };
    estadoAutomacao.arrasto = { camId: cam.id, tipo, ponto: hit.ponto };
    marcarRender(); return;
  }
  if (e.shiftKey) return;
  const t = Math.max(0, xParaT(x + CALHA_PX));
  const ext = extensaoTemporal(cam);
  if (ext && (t < ext.t0 - 1e-6 || t > ext.t1 + 1e-6)) { setStatus('fora do intervalo do polígono'); return; }
  const v = valorNaFaixa(cam, tipo, y, h);
  pushUndo();
  const pts = cam.automacoes[tipo] || [];
  const novo = pontoAutomacao(t, v, 'linear');
  pts.push(novo); pts.sort((a, b) => a.t - b.t);
  cam.automacoes[tipo] = pts;
  estadoAutomacao.selecionada = { camId: cam.id, tipo, ponto: novo };
  estadoAutomacao.arrasto = { camId: cam.id, tipo, ponto: novo };
  marcarRender();
}
function onAutomacaoMouseMove(e) {
  const arr = estadoAutomacao.arrasto; if (!arr) return;
  const cam = donoPorId(arr.camId); if (!cam) return;
  const cont = document.getElementById('automacoes');
  const cv = cont.querySelector(`.faixa[data-tipo="${arr.tipo}"] .faixaCanvas`); if (!cv) return;
  const { x, y } = posNoCanvas(cv, e);
  const h = cv.getBoundingClientRect().height;
  const p = arr.ponto; if (!p) return;
  const ext = extensaoTemporal(cam);
  let t = Math.max(0, xParaT(x + CALHA_PX));
  if (ext) t = Math.min(Math.max(t, ext.t0), ext.t1);
  p.t = t; p.v = valorNaFaixa(cam, arr.tipo, y, h);
  const pts = cam.automacoes[arr.tipo]; pts.sort((a, b) => a.t - b.t);
  marcarRender();
}
function onAutomacaoMouseUp() {
  if (estadoAutomacao.arrasto) {
    const cam = donoAutomacao();
    if (cam) {
      const tipo = estadoAutomacao.arrasto.tipo;
      const pts = cam.automacoes[tipo]; pts.sort((a, b) => a.t - b.t);
    }
    estadoAutomacao.arrasto = null; marcarRender();
    renderizarFaixas();  // marca ● no seletor quando a curva nasce
  }
}
function onAutomacaoDblClick(e) {
  const cv = e.target.closest('.faixaCanvas'); if (!cv) return;
  const cam = donoAutomacao(); if (!cam) return;
  const { x, y } = posNoCanvas(cv, e);
  const hit = automacaoHitTest(cv, x, y);
  if (!hit || hit.idx < 0) return;
  estadoAutomacao.arrasto = null;
  abrirEditorPonto(cam, hit.tipo, hit.ponto, cv);
}
function alternarCurvaPonto(cam, tipo, ponto) {
  pushUndo();
  ponto.curva = (ponto.curva === 'suave') ? 'linear' : 'suave';
  estadoAutomacao.selecionada = { camId: cam.id, tipo, ponto };
  marcarRender();
  setStatus(ponto.curva === 'suave' ? 'curva suave' : 'curva linear');
}

// -------- Editor flutuante do ponto (duplo clique) --------
// Valor e tempo digitados; Enter ou clique fora aplicam, Esc cancela.
let editorPonto = null;
function abrirEditorPonto(cam, tipo, ponto, cv) {
  fecharEditorPonto(false);
  const div = document.createElement('div');
  div.id = 'editorPonto';
  const unid = unidadeParametro(tipo);
  div.innerHTML =
    `<div class="epTitulo">${nomeParametro(tipo, cam)}</div>` +
    `<label>Valor <input type="text" class="epValor" spellcheck="false"><span class="epUn"></span></label>` +
    `<label>Tempo <input type="text" class="epTempo" spellcheck="false"><span class="epUn">s</span></label>` +
    `<label>Curva <select class="epCurva"><option value="linear">linear</option>` +
    `<option value="suave">suave (S)</option></select></label>` +
    `<div class="epDica">Enter aplica · Esc cancela</div>`;
  div.querySelector('.epUn').textContent = unid;
  const inV = div.querySelector('.epValor');
  const inT = div.querySelector('.epTempo');
  const selC = div.querySelector('.epCurva');
  inV.value = textoEditavelParametro(tipo, ponto.v);
  inT.value = String(+ponto.t.toFixed(3));
  selC.value = ponto.curva === 'suave' ? 'suave' : 'linear';
  document.body.appendChild(div);

  // Posição: ao lado do ponto, sem sair da janela.
  const r = cv.getBoundingClientRect();
  const esc = escalaDe(cam, tipo);
  const u = Math.min(1, Math.max(0, normalizar(ponto.v, esc)));
  const px = r.left + tParaX(ponto.t) - CALHA_PX;
  const py = r.top + valorParaY(u, r.height);
  const w = div.offsetWidth, h = div.offsetHeight;
  let left = px + 12, top = py - h - 8;
  if (left + w > window.innerWidth - 4) left = px - w - 12;
  if (top < 4) top = py + 12;
  div.style.left = Math.max(4, left) + 'px';
  div.style.top = Math.max(4, Math.min(window.innerHeight - h - 4, top)) + 'px';

  editorPonto = { div, cam, tipo, ponto };
  div.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); fecharEditorPonto(true); }
    else if (e.key === 'Escape') { e.preventDefault(); fecharEditorPonto(false); }
  });
  setTimeout(() => window.addEventListener('mousedown', cliqueForaEditor, true), 0);
  inV.focus(); inV.select();
}
function cliqueForaEditor(e) {
  if (editorPonto && !editorPonto.div.contains(e.target)) fecharEditorPonto(true);
}
function fecharEditorPonto(aplicar) {
  if (!editorPonto) return;
  const { div, cam, tipo, ponto } = editorPonto;
  editorPonto = null;
  window.removeEventListener('mousedown', cliqueForaEditor, true);
  if (aplicar) {
    const v = lerParametro(tipo, div.querySelector('.epValor').value);
    const t = Number(String(div.querySelector('.epTempo').value).trim().replace(',', '.'));
    const curva = div.querySelector('.epCurva').value;
    if (!isFinite(v) || !isFinite(t)) {
      setStatus('valor inválido: ponto não alterado');
    } else {
      const [lo, hi] = limitesParametro(tipo, cam);
      const vC = Math.min(hi, Math.max(lo, v));
      const ext = extensaoTemporal(cam);
      let tC = Math.max(0, t);
      if (ext) tC = Math.min(Math.max(tC, ext.t0), ext.t1);
      const mudou = vC !== ponto.v || tC !== ponto.t || curva !== (ponto.curva || 'linear');
      if (mudou) {
        pushUndo();
        ponto.v = vC; ponto.t = tC; ponto.curva = curva;
        const pts = cam.automacoes[tipo]; if (pts) pts.sort((a, b) => a.t - b.t);
        estadoAutomacao.selecionada = { camId: cam.id, tipo, ponto };
        const avisos = [];
        if (vC !== v) avisos.push(`valor limitado a ${formatarParametro(tipo, vC)}`);
        if (tC !== t) avisos.push(`tempo limitado a ${tC.toFixed(3)} s (extensão do polígono)`);
        setStatus(avisos.length ? avisos.join(' · ') : `ponto: ${formatarParametro(tipo, vC)} em ${tC.toFixed(3)} s`);
        marcarRender();
      }
    }
  }
  div.remove();
}
function removerPontoAutomacao(tipo, ponto) {
  const cam = donoAutomacao(); if (!cam) return;
  const pts = cam.automacoes[tipo]; if (!pts) return;
  const idx = pts.indexOf(ponto); if (idx < 0) return;
  pushUndo(); pts.splice(idx, 1);
  estadoAutomacao.selecionada = null;
  renderizarFaixas();
  marcarRender(); setStatus(pts.length ? 'ponto removido' : 'curva vazia: vale o valor do painel');
}

// -------- Snap --------
function snapAltura(f) {
  if (!estado.snapAltura) return f;
  return midiParaHz(Math.round(hzParaMidi(f)));
}

// -------- Ferramentas / mouse / teclado --------
function ligarFerramentas() {
  document.getElementById('btnSelect').onclick = () => setFerramenta('select');
  document.getElementById('btnDraw').onclick = () => setFerramenta('draw');
  document.getElementById('btnDelete').onclick = excluirSelecao;
  ligarMudoSoloTodas();
  document.getElementById('btnDuplicate').onclick = duplicarSelecao;
  document.getElementById('btnUndo').onclick = () => { if (undo()) { atualizarPainel(); marcarRender(); } };
  document.getElementById('btnRedo').onclick = () => { if (redo()) { atualizarPainel(); marcarRender(); } };
}
function setFerramenta(f) {
  estado.ferramenta = f; estado.desenhando = null;
  document.getElementById('btnSelect').classList.toggle('ativo', f === 'select');
  document.getElementById('btnDraw').classList.toggle('ativo', f === 'draw');
  marcarRender();
}
let arrasto = null;
function ligarMouse() {
  canvas.addEventListener('mousedown', onMouseDown);
  // clicar na tela tira o foco de campos do painel, para Del/atalhos funcionarem
  canvas.addEventListener('mousedown', soltarFocoCampo);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  canvas.addEventListener('dblclick', onDblClick);
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  const faixas = document.getElementById('automacoes');
  if (faixas) faixas.addEventListener('wheel', onWheelFaixas, { passive: false });
}
const RAIO_VERTICE_PX = 7;
const RAIO_ARESTA_PX = 6;

function verticeNoPonto(cam, x, y) {
  return cam.vertices.findIndex(v =>
    Math.hypot(tParaX(v.t) - x, fParaY(v.f) - y) < RAIO_VERTICE_PX);
}

/** Aresta mais próxima de (x, y), medida na tela, onde as arestas são
 *  retas: { idx, x, y }, com idx = vértice inicial da aresta. */
function arestaNoPonto(cam, x, y) {
  const n = cam.vertices.length;
  let melhor = null, melhorDist = RAIO_ARESTA_PX;
  for (let i = 0; i < n; i++) {
    const a = cam.vertices[i], b = cam.vertices[(i + 1) % n];
    const ax = tParaX(a.t), ay = fParaY(a.f);
    const dx = tParaX(b.t) - ax, dy = fParaY(b.f) - ay;
    const L2 = dx * dx + dy * dy;
    if (L2 === 0) continue;
    const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
    const px = ax + u * dx, py = ay + u * dy;
    const d = Math.hypot(px - x, py - y);
    if (d < melhorDist) { melhorDist = d; melhor = { idx: i, x: px, y: py }; }
  }
  return melhor;
}

function onContextMenu(e) {
  e.preventDefault();
  if (estado.ferramenta !== 'select' || estado.selecao.length !== 1) return;
  const cam = camadaSelecionada(); if (!cam) return;
  const { x, y } = posMouse(e);
  if (y < REGUA_PX) return;
  const idx = verticeNoPonto(cam, x, y);
  if (idx < 0) return;
  if (cam.vertices.length <= 3) { setStatus('um polígono precisa de ao menos 3 vértices'); return; }
  pushUndo();
  cam.vertices.splice(idx, 1);
  setStatus('vértice removido');
  marcarRender();
}

function posMouse(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
// Camada que já estava selecionada antes do 1º clique do duplo clique:
// o clique que apenas seleciona uma camada não deve inserir vértice.
let selecaoAntesDoClique = null;

function onMouseDown(e) {
  if (e.button !== 0) return;
  if (e.detail <= 1) {
    selecaoAntesDoClique = estado.selecao.length === 1 ? estado.selecao[0] : null;
  }
  const { x, y } = posMouse(e);
  if (x < CALHA_PX) return;
  const t = xParaT(x), f = yParaF(y);
  if (y < REGUA_PX) {
    arrasto = { tipo: 'regua' };
    moverInicioPlay(t);
    return;
  }
  if (estado.ferramenta === 'draw') {
    if (!estado.desenhando) estado.desenhando = { vertices: [] };
    estado.desenhando.vertices.push({ t, f: snapAltura(f) });
    marcarRender(); return;
  }
  if (estado.selecao.length === 1) {
    const cam = camadaSelecionada();
    if (cam) {
      const idx = verticeNoPonto(cam, x, y);
      if (idx >= 0) { pushUndo(); arrasto = { tipo: 'vertice', id: cam.id, idx }; return; }
      // Sobre a aresta, o clique não desfaz a seleção nem move a camada:
      // o duplo clique que insere um vértice começa aqui.
      if (arestaNoPonto(cam, x, y)) return;
    }
  }
  const cam = camadaNoPonto(t, f);
  if (cam) {
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      if (estaSelecionada(cam.id)) estado.selecao = estado.selecao.filter(id => id !== cam.id);
      else estado.selecao.push(cam.id);
    } else {
      estado.selecao = [cam.id]; pushUndo();
      // Todas as curvas acompanham a camada (gerais e de timbre).
      const origAuto = {};
      for (const [id, pts] of Object.entries(cam.automacoes || {})) {
        if (Array.isArray(pts)) origAuto[id] = pts.map(p => ({ obj: p, t: p.t }));
      }
      arrasto = { tipo: 'camada', id: cam.id, t0: t, f0: f,
                  orig: cam.vertices.map(v => ({ ...v })), origAuto };
    }
    atualizarPainel(); marcarRender(); return;
  }
  if (!e.shiftKey) estado.selecao = [];
  atualizarPainel(); marcarRender();
}
function onMouseMove(e) {
  if (!arrasto) {
    // Cursor de seta horizontal sobre a régua do tempo.
    if (e.target === canvas) {
      const { x, y } = posMouse(e);
      canvas.style.cursor = (y < REGUA_PX && x >= CALHA_PX) ? 'col-resize' : '';
    }
    return;
  }
  const { x, y } = posMouse(e);
  if (arrasto.tipo === 'regua') { moverInicioPlay(xParaT(x)); return; }
  const cam = camadaPorId(arrasto.id); if (!cam) return;
  if (arrasto.tipo === 'vertice') {
    cam.vertices[arrasto.idx] = { t: Math.max(0, xParaT(x)), f: snapAltura(yParaF(y)) };
  } else if (arrasto.tipo === 'camada') {
    let dt = xParaT(x) - arrasto.t0;
    const df = yParaF(y) / arrasto.f0;
    let minT = Infinity;
    for (const v of arrasto.orig) if (v.t < minT) minT = v.t;
    for (const lista of Object.values(arrasto.origAuto))
      for (const { t: tOrig } of lista) if (tOrig < minT) minT = tOrig;
    dt = Math.max(dt, -minT);
    for (let i = 0; i < cam.vertices.length; i++) {
      cam.vertices[i].t = arrasto.orig[i].t + dt;
      cam.vertices[i].f = arrasto.orig[i].f * df;
    }
    for (const lista of Object.values(arrasto.origAuto)) {
      for (const { obj, t: tOrig } of lista) obj.t = Math.max(0, tOrig + dt);
      const tipo = Object.keys(arrasto.origAuto).find(k => arrasto.origAuto[k] === lista);
      if (tipo && cam.automacoes[tipo]) cam.automacoes[tipo].sort((a, b) => a.t - b.t);
    }
  }
  marcarRender();
}
function onMouseUp() {
  if (!arrasto) return;
  const eraRegua = arrasto.tipo === 'regua';
  arrasto = null;
  if (eraRegua) { aplicarInicioPlay(); return; }
  atualizarPainel();
}
function onDblClick(e) {
  if (posMouse(e).y < REGUA_PX) return;
  if (estado.ferramenta === 'draw') { fecharPoligono(); return; }
  if (estado.selecao.length !== 1) return;
  const cam = camadaSelecionada();
  if (!cam || cam.id !== selecaoAntesDoClique) return;
  const { x, y } = posMouse(e);
  if (verticeNoPonto(cam, x, y) >= 0) return;
  const aresta = arestaNoPonto(cam, x, y);
  if (!aresta) return;
  pushUndo();
  cam.vertices.splice(aresta.idx + 1, 0,
    { t: Math.max(0, xParaT(aresta.x)), f: snapAltura(yParaF(aresta.y)) });
  setStatus('vértice inserido');
  marcarRender();
}
function onWheel(e) {
  e.preventDefault();
  interacaoManualTela();
  const { x, y } = posMouse(e);
  if (e.ctrlKey) {
    zoomHorizontal(x, e.deltaY);
  } else if (e.altKey) {
    // Centrado no mouse: a altura sob o cursor fica no mesmo lugar.
    // (Alguns navegadores entregam Alt+roda em deltaX.)
    const d = e.deltaY || e.deltaX; if (!d) return;
    const fAntes = yParaF(y);
    const fator = d < 0 ? 1.1 : 1 / 1.1;
    estado.zoomY = Math.max(20, Math.min(600, estado.zoomY * fator));
    estado.fMin *= fAntes / yParaF(y);
  } else if (e.shiftKey) {
    estado.fMin *= Math.pow(2, e.deltaY * 0.002);
  } else {
    estado.scrollX += e.deltaY * 0.002 * ((tamanhoCanvas().W - CALHA_PX) / estado.zoomX);
    estado.scrollX = Math.max(0, estado.scrollX);
  }
  marcarRender();
}
/** Zoom horizontal centrado em x (coordenada do gráfico): o instante sob
 *  o ponteiro fica no mesmo lugar. */
function zoomHorizontal(x, deltaY) {
  if (!deltaY) return;
  const tAntes = xParaT(x);
  const fator = deltaY < 0 ? 1.15 : 1 / 1.15;
  estado.zoomX = Math.max(10, Math.min(1000, estado.zoomX * fator));
  estado.scrollX += tAntes - xParaT(x);
}
/** Ctrl+roda sobre as faixas de automação: o mesmo zoom do gráfico (sem
 *  isso, o navegador aplicava o zoom da página). A roda sem Ctrl continua
 *  rolando a lista de faixas. */
function onWheelFaixas(e) {
  if (!e.ctrlKey) return;
  e.preventDefault();
  interacaoManualTela();
  const cv = e.target.closest && e.target.closest('.faixaCanvas');
  // Nas faixas, x = 0 corresponde à borda da calha do gráfico.
  const x = cv ? e.clientX - cv.getBoundingClientRect().left + CALHA_PX
               : CALHA_PX + (tamanhoCanvas().W - CALHA_PX) / 2;
  zoomHorizontal(x, e.deltaY || e.deltaX);
  marcarRender();
}
function fecharPoligono() {
  const d = estado.desenhando;
  if (!d || d.vertices.length < 3) { estado.desenhando = null; marcarRender(); return; }
  pushUndo();
  const cam = criarCamada(d.vertices);
  estado.projeto.camadas.push(cam);
  estado.selecao = [cam.id];
  estado.desenhando = null;
  setFerramenta('select');
  atualizarPainel(); marcarRender();
}
function camadaNoPonto(t, f) {
  // Mesma ordem do desenho: as ativas ficam por cima das mudas.
  const cams = [...estado.projeto.camadas].reverse();
  const muda = (cam) => !!cam.mudo;
  for (const grupo of [cams.filter(c => !muda(c)), cams.filter(muda)]) {
    for (const cam of grupo) if (cam.vertices.length >= 3 && pontoEmPoligono(t, f, cam.vertices)) return cam;
  }
  return null;
}
function pontoEmPoligono(t, f, verts) {
  let dentro = false;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
    const xi = verts[i].t, yi = verts[i].f;
    const xj = verts[j].t, yj = verts[j].f;
    const inter = ((yi > f) !== (yj > f)) && (t < (xj - xi) * (f - yi) / (yj - yi) + xi);
    if (inter) dentro = !dentro;
  }
  return dentro;
}

function soltarFocoCampo() {
  const a = document.activeElement;
  if (a && a !== document.body && typeof a.blur === 'function') a.blur();
}
function campoDeTexto(el) {
  const tag = (el.tagName || '').toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag !== 'input') return false;
  const tipo = (el.type || 'text').toLowerCase();
  return !['checkbox', 'radio', 'button', 'range', 'color'].includes(tipo);
}
function pontoAutomacaoValido(sel) {
  if (!sel || !sel.ponto) return false;
  const cam = donoAutomacao();
  if (!cam || cam.id !== sel.camId) return false;
  const pts = cam.automacoes && cam.automacoes[sel.tipo];
  return !!pts && pts.includes(sel.ponto);
}
function ligarTeclado() {
  window.addEventListener('keydown', e => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (campoDeTexto(e.target)) return;
      e.preventDefault();
      const sel = estadoAutomacao.selecionada;
      if (pontoAutomacaoValido(sel)) { removerPontoAutomacao(sel.tipo, sel.ponto); return; }
      estadoAutomacao.selecionada = null;
      if (estado.modoMaster) { setStatus('modo Automação Master: selecione um ponto para apagar'); return; }
      excluirSelecao(); return;
    }
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
    if (e.key === 'v' || e.key === 'V') setFerramenta('select');
    else if (e.key === 'p' || e.key === 'P') setFerramenta('draw');
    else if (e.key === 'Enter') fecharPoligono();
    else if (e.key === 'Escape') { estado.desenhando = null; estadoAutomacao.selecionada = null; marcarRender(); }
    else if (e.key === ' ') { e.preventDefault(); document.getElementById('btnPlay').click(); }
    else if (e.key === 'Home') { e.preventDefault(); irParaInicio(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (undo()) { atualizarPainel(); marcarRender(); } }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); if (redo()) { atualizarPainel(); marcarRender(); } }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicarSelecao(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); baixarProjeto(); setStatus('salvo'); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); abrirProjetoDialogo().then(ok => { if (ok) { atualizarPainel(); marcarRender(); setStatus('aberto'); } }); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') { e.preventDefault();
      const btn = document.getElementById('btnExportar'); if (btn) btn.click();
    }
  });
}

// -------- Mudo / solo em todas as camadas --------
// Se alguma estiver ligada, desliga todas; senão, liga todas.
function ligarMudoSoloTodas() {
  const alternar = (chave, nomeLiga, nomeDesliga) => () => {
    const cams = estado.projeto.camadas; if (!cams.length) return;
    const algum = cams.some(c => c[chave]);
    pushUndo();
    for (const c of cams) c[chave] = !algum;
    setStatus(algum ? nomeDesliga : nomeLiga);
    atualizarLista(); marcarRender();
  };
  document.getElementById('btnMudoTodas').onclick =
    alternar('mudo', 'todas as camadas mudas', 'mudo desligado em todas as camadas');
  document.getElementById('btnSoloTodas').onclick =
    alternar('solo', 'todas as camadas em solo', 'solo desligado em todas as camadas');
}

// -------- Ações --------
function excluirSelecao() {
  if (!estado.selecao.length) { setStatus('nenhuma camada selecionada para excluir'); return; }
  const n = estado.selecao.length;
  pushUndo();
  estado.projeto.camadas = estado.projeto.camadas.filter(c => !estaSelecionada(c.id));
  estado.projeto.relacoes = estado.projeto.relacoes.filter(r =>
    !estado.selecao.includes(r.camadaReferencia) &&
    !r.camadasDependentes.some(id => estado.selecao.includes(id))
  );
  estado.selecao = [];
  estadoAutomacao.selecionada = null;
  atualizarBotaoCamada(); atualizarPainel(); marcarRender();
  setStatus(n > 1 ? `${n} camadas excluídas (Ctrl+Z desfaz)` : 'camada excluída (Ctrl+Z desfaz)');
}
function duplicarSelecao() {
  if (!estado.selecao.length) return;
  pushUndo();
  const novas = [];
  for (const id of estado.selecao) {
    const cam = camadaPorId(id); if (!cam) continue;
    const copia = JSON.parse(JSON.stringify(cam));
    copia.id = uid(); copia.nome = cam.nome + ' (cópia)';
    copia.vertices = copia.vertices.map(v => ({ t: v.t + 0.5, f: v.f }));
    for (const tipo of Object.keys(copia.automacoes || {})) {
      copia.automacoes[tipo] = (copia.automacoes[tipo] || []).map(p => ({ ...p, t: p.t + 0.5 }));
    }
    estado.projeto.camadas.push(copia); novas.push(copia.id);
  }
  estado.selecao = novas;
  atualizarPainel(); marcarRender();
}

// -------- Zoom --------
function ligarBotoesZoom() {
  document.getElementById('btnZoomHMais').onclick = () => { interacaoManualTela(); estado.zoomX = Math.min(1000, estado.zoomX * 1.25); marcarRender(); };
  document.getElementById('btnZoomHMenos').onclick = () => { interacaoManualTela(); estado.zoomX = Math.max(10, estado.zoomX / 1.25); marcarRender(); };
  document.getElementById('btnZoomVMais').onclick = () => { interacaoManualTela(); estado.zoomY = Math.min(600, estado.zoomY * 1.15); marcarRender(); };
  document.getElementById('btnZoomVMenos').onclick = () => { interacaoManualTela(); estado.zoomY = Math.max(20, estado.zoomY / 1.15); marcarRender(); };
  document.getElementById('btnFit').onclick = () => {
    interacaoManualTela();
    estado.scrollX = 0;
    estado.zoomX = (tamanhoCanvas().W - CALHA_PX) / estado.projeto.duracaoTotal;
    estado.zoomY = tamanhoCanvas().H / estado.oitavasVisiveis;
    marcarRender();
  };
}

// -------- Painel: Projeto --------
function ligarPainelProjeto() {
  document.getElementById('btnNovo').onclick = () => {
    if (!confirm('Criar novo projeto? O atual será descartado.')) return;
    novoProjeto(); atualizarPainel(); marcarRender(); setStatus('novo projeto');
  };
  document.getElementById('btnAbrir').onclick = () => {
    abrirProjetoDialogo().then(ok => {
      if (ok) { atualizarPainel(); marcarRender(); setStatus('aberto'); }
    }).catch(err => setStatus('erro ao abrir: ' + err.message));
  };
  document.getElementById('btnSalvar').onclick = () => { baixarProjeto(); setStatus('salvo'); };

  const vm = document.getElementById('volMaster');
  vm.oninput = () => {
    estado.projeto.volumeMaster = +vm.value;
    document.getElementById('volMasterVal').textContent = (+vm.value).toFixed(2);
  };
  document.getElementById('durTotal').oninput = e => {
    estado.projeto.duracaoTotal = +e.target.value || 30;
    marcarRender();
  };
  document.getElementById('snapAltura').onchange = e => { estado.snapAltura = e.target.checked; };
  const rt = document.getElementById('reverbTempo');
  if (rt) rt.oninput = e => { estado.projeto.reverbTempo = Math.max(0.1, +e.target.value || 2); };
}

// -------- Painel: Camada --------
function ligarPainelCamada() {
  const camposSimples = {
    cNome:   (c, el) => { c.nome = el.value; },
    cCor:    (c, el) => { c.cor = el.value; },
    cTipo:   (c, el) => {
      c.tipoObjeto = el.value;
      // Espectro esculpido aceita só Aditiva e FM.
      if (c.tipoObjeto === 'esculpido' &&
          !TIMBRES_ESCULPIDO.includes(c.timbre && c.timbre.tipo)) {
        c.timbre = timbrePadrao('aditiva');
      }
    },
    cVol:    (c, el) => { c.volume = +el.value; },
    cNGliss: (c, el) => { c.densidadeGliss = Math.max(2, Math.min(100, Math.round(+el.value) || 2)); },
    cSuavBorda: (c, el) => { c.suavidadeBordaMs = Math.max(0, Math.min(2000, +el.value || 0)); },
    cRevCauda: (c, el) => {
      const v = parseFloat(String(el.value).replace(',', '.'));
      c.reverbCauda = v > 0 ? Math.max(0.1, Math.min(20, v)) : null;
    },
    cRevLargura: (c, el) => {
      const v = +el.value;
      c.reverbLargura = Number.isFinite(v) ? Math.max(0, Math.min(100, v)) / 100 : 1;
    },
    cSuavBordaMassa: (c, el) => { c.suavidadeBordaMassaMs = Math.max(0, Math.min(2000, +el.value || 0)); },
    cDens:   (c, el) => { c.densidadeRitmica = +el.value; },
    cSemente:(c, el) => { c.semente = +el.value; },
  };
  for (const [id, aplicar] of Object.entries(camposSimples)) {
    const el = document.getElementById(id);
    el.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
    el.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
    el.addEventListener('input', () => {
      const cam = camadaSelecionada(); if (!cam) return;
      aplicar(cam, el);
      if (el.type === 'range') {
        const span = document.getElementById(id + 'Val');
        if (span) span.textContent = (+el.value).toFixed(2);
      }
      if (id === 'cDens') atualizarResumoRitmo();
      if (id === 'cTipo') atualizarPainel();
      atualizarLista(); marcarRender();
    });
  }

  // Pulso / BPM
  const cPulso = document.getElementById('cPulso');
  const cBpm = document.getElementById('cBpm');
  cPulso.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
  cPulso.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  cPulso.addEventListener('input', () => {
    const cam = camadaSelecionada(); if (!cam) return;
    const p = Math.max(0.02, +cPulso.value || 0.5);
    cam.pulso = p; cam.andamento = Math.round(60 / p);
    cBpm.value = cam.andamento;
    atualizarResumoRitmo();
  });
  cBpm.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
  cBpm.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  cBpm.addEventListener('input', () => {
    const cam = camadaSelecionada(); if (!cam) return;
    const b = Math.max(20, Math.min(600, +cBpm.value || 120));
    cam.andamento = b; cam.pulso = 60 / b;
    cPulso.value = cam.pulso.toFixed(3);
    atualizarResumoRitmo();
  });

  // Padrão rítmico
  const elPad = document.getElementById('cPadraoRitmico');
  elPad.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
  elPad.addEventListener('change', () => {
    const cam = camadaSelecionada(); if (!cam) return;
    const arr = elPad.value.split(',')
      .map(s => s.trim()).filter(s => s !== '')
      .map(s => (s === '1' || s === '0') ? +s : null)
      .filter(v => v !== null);
    if (!arr.length) { elPad.value = cam.padraoRitmico.join(','); return; }
    cam.padraoRitmico = arr;
    elPad.value = arr.join(',');
    atualizarResumoRitmo();
  });

  // Distribuição dos ataques: seletor com separadores por família; a
  // explicação de cada opção aparece no mouseover e abaixo do seletor.
  const selDist = document.getElementById('cDist');
  for (const fam of DISTRIBUICOES) {
    const g = document.createElement('optgroup');
    g.label = fam.familia;
    for (const it of fam.itens) {
      const o = document.createElement('option');
      o.value = it.id; o.textContent = it.nome; o.title = it.dica;
      g.appendChild(o);
    }
    selDist.appendChild(g);
  }
  selDist.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
  selDist.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  selDist.addEventListener('change', () => {
    const cam = camadaSelecionada(); if (!cam) return;
    cam.distribuicao = normalizarDistribuicao({ ...cam.distribuicao, modo: selDist.value });
    montarCamposDistribuicao(cam);
    atualizarResumoRitmo(); renderizarFaixas(); marcarRender();
  });

  // Multiplicador e Aleatoriedade da duração
  const cMult = document.getElementById('cMultDur');
  const cAleat = document.getElementById('cAleatDur');
  cMult.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
  cMult.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  cMult.addEventListener('input', () => {
    const cam = camadaSelecionada(); if (!cam) return;
    cam.multiplicadorDuracao = Math.max(0.1, Math.min(10, +cMult.value || 1));
    document.getElementById('cMultDurVal').textContent = cam.multiplicadorDuracao.toFixed(1);
  });
  cAleat.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
  cAleat.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  cAleat.addEventListener('input', () => {
    const cam = camadaSelecionada(); if (!cam) return;
    cam.aleatoriedadeDuracao = Math.max(0, Math.min(100, +cAleat.value || 0));
    document.getElementById('cAleatDurVal').textContent = cam.aleatoriedadeDuracao + '%';
  });

  // Quantização (com 'serie')
  const selQ = document.getElementById('cQuant');
  selQ.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  selQ.addEventListener('change', () => {
    const cam = camadaSelecionada(); if (!cam) return;
    const modo = selQ.value;
    if (modo === 'conjunto') {
      const classes = cam.quantizacaoAltura.classes || [0,2,4,5,7,9,11];
      cam.quantizacaoAltura = { modo, classes };
    } else if (modo === 'serie') {
      cam.quantizacaoAltura = { modo: 'serie' };
    } else {
      cam.quantizacaoAltura = { modo };
    }
    atualizarPainel(); marcarRender();
  });

  // Sortear semente
  document.getElementById('btnSortear').onclick = () => {
    const cam = camadaSelecionada(); if (!cam) return;
    pushUndo();
    cam.semente = Math.floor(Math.random() * 1e6);
    document.getElementById('cSemente').value = cam.semente;
  };

  // Timbre
  const selT = document.getElementById('cTimbre');
  selT.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  selT.addEventListener('change', () => {
    const cam = camadaSelecionada(); if (!cam) return;
    cam.timbre = timbrePadrao(selT.value);
    renderizarTimbre(cam);
    atualizarBordaMassa(cam);
    atualizarAvisoQuant(cam);
    marcarRender();
  });
}

// Suavidade da borda da massa sonora: só nos timbres de parciais.
function atualizarBordaMassa(cam) {
  const tipo = cam.timbre && cam.timbre.tipo;
  const vis = cam.tipoObjeto === 'continuo' && ['sine', 'aditiva', 'fm'].includes(tipo);
  document.getElementById('blocoBordaMassa').style.display = vis ? 'block' : 'none';
}

// -------- Painel: Timbre --------
function renderizarTimbre(cam) {
  const box = document.getElementById('timbreParams');
  if (!box) return;
  box.innerHTML = '';
  const t = cam.timbre || { tipo: 'sine' };

  function campo(id, rotulo, min, max, step, valor, unidade) {
    const l = document.createElement('label');
    l.textContent = rotulo + ' ';
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.id = id;
    inp.min = min; inp.max = max; inp.step = step;
    inp.value = valor;
    inp.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
    inp.addEventListener('change', () => {
      const cam2 = camadaSelecionada(); if (!cam2) return;
      cam2.timbre[id] = +inp.value;
      marcarRender();
    });
    l.appendChild(inp);
    if (unidade) {
      const sp = document.createElement('span');
      sp.textContent = unidade; l.appendChild(sp);
    }
    box.appendChild(l);
  }

  if (t.tipo === 'sine') {
    const d = document.createElement('div'); d.className = 'dica';
    d.textContent = 'Sem parâmetros.'; box.appendChild(d);
  } else if (t.tipo === 'aditiva' && cam.tipoObjeto === 'esculpido') {
    renderizarAditivaEsculpida(box, cam, t, campo);
  } else if (t.tipo === 'aditiva') {
    campo('nHarm', 'Harmônicos', 1, 32, 1, t.nHarm ?? 6);
    campo('inclinacao', 'Inclinação', 0.1, 5, 0.1, t.inclinacao ?? 1.5);
    campoSuavidadeHarm(campo, t, cam);
  } else if (t.tipo === 'fm') {
    let atualizarFreq = null;
    if (cam.tipoObjeto === 'esculpido') {
      const { fMin, fMax } = faixaDoPoligono(cam);
      const centro = t.referencia === 'centro';
      seletorReferenciaFM(box, cam, t);
      atualizarFreq = campoFrequencia(box, t, 'portadoraAuto', 'portadora',
        centro ? 'Centro do espectro' : 'Portadora', (fMin + fMax) / 2, fMin, fMax,
        centro ? (f) => {
          // Informativo: a taxa real é a do contexto de áudio.
          const fc = portadoraEsculpido(t, f, motor.ctx ? motor.ctx.sampleRate : 48000);
          return `portadora resultante: ${fc.toFixed(2)} Hz (${nomeNota(fc)})`;
        } : null);
    }
    campo('razao', 'Razão', 0.1, 10, 0.1, t.razao ?? 2);
    campo('indice', 'Índice', 0, 20, 0.1, t.indice ?? 3);
    if (atualizarFreq) {  // razão e índice mudam a portadora resultante
      for (const id of ['razao', 'indice']) {
        const el = box.querySelector('#' + id);
        if (el) el.addEventListener('change', atualizarFreq);
      }
    }
  } else if (t.tipo === 'granular') {
    renderizarMaterial(box, cam, t, campo);
    campo('duracaoGraoMs',   'Duração do grão', 10, 100, 1,   t.duracaoGraoMs   ?? 30, 'ms');
    campo('suavizacaoEnv',   'Suavização',      0,  100, 1,   t.suavizacaoEnv   ?? 50, '%');
    campo('aleatoriedadeGrao','Aleatoriedade',  0,  100, 1,   t.aleatoriedadeGrao ?? 0, '%');
    if (cam.tipoObjeto === 'continuo') {
      campo('densidadeGraos', 'Densidade', 1, 2000, 1, t.densidadeGraos ?? 100, 'grãos/s por oitava');
    } else if (cam.tipoObjeto === 'gliss') {
      campo('densidadeGraos', 'Densidade', 1, 2000, 1, t.densidadeGraos ?? 100, 'grãos/s por glissando');
    } else {
      campo('sobreposicao',  'Sobreposição',    0,   50, 1,   t.sobreposicao    ?? 10, '%');
    }
  } else if (t.tipo === 'ruido') {
    if (cam.tipoObjeto === 'continuo') {
      const d = document.createElement('div'); d.className = 'dica';
      d.textContent = 'Ruído branco limitado à área do polígono.'; box.appendChild(d);
    } else if (cam.tipoObjeto === 'gliss') {
      campo('larguraBandaSt', 'Largura da banda', 0.1, 12, 0.1, t.larguraBandaSt ?? 1, 'semitons');
    } else {
      campo('q', 'Q do filtro', 0.1, 30, 0.1, t.q ?? 4);
    }
  }
  renderizarFaixas();  // os parâmetros de timbre das faixas dependem do timbre
}

/** Aditiva do Espectro esculpido: forma original e forma espelhada,
 *  cada uma com seus parâmetros; pelo menos uma fica ligada. */
function renderizarAditivaEsculpida(box, cam, t, campo) {
  const { fMin, fMax } = faixaDoPoligono(cam);
  const caixas = {};
  function titulo(chave, rotulo, ligadoPadrao) {
    const l = document.createElement('label');
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.id = 'cAdit_' + chave;
    inp.checked = t[chave] ?? ligadoPadrao;
    const b = document.createElement('b');
    b.textContent = ' ' + rotulo;
    l.appendChild(inp); l.appendChild(b);
    box.appendChild(l);
    caixas[chave] = inp;
    inp.addEventListener('change', () => {
      const cam2 = camadaSelecionada(); if (!cam2) return;
      const outra = caixas[chave === 'original' ? 'espelho' : 'original'];
      if (!inp.checked && outra && !outra.checked) {  // não deixa as duas desligadas
        inp.checked = true;
        return;
      }
      pushUndo();
      cam2.timbre[chave] = inp.checked;
      marcarRender();
    });
  }

  titulo('original', 'Original', true);
  campoFrequencia(box, t, 'fundOrigAuto', 'fundOrig', 'Fundamental', fMin, fMin, fMax);
  campo('nHarm', 'Harmônicos', 1, 256, 1, t.nHarm ?? 6);
  campo('inclinacao', 'Inclinação', 0.1, 5, 0.1, t.inclinacao ?? 1.5);
  campo('nivel', 'Nível', 0, 100, 1, t.nivel ?? 100, '%');

  titulo('espelho', 'Espelho', false);
  campoFrequencia(box, t, 'fundEspAuto', 'fundEsp', 'Fundamental', fMax, fMin, fMax);
  const l = document.createElement('label');
  l.textContent = 'Espelhamento ';
  const sel = document.createElement('select');
  sel.id = 'cTipoEspelho';
  for (const [v, txt] of [['intervalos', 'A · intervalos (f2/h)'],
                          ['hz', 'B · Hz (f2 − (h−1)·f1)']]) {
    const op = document.createElement('option');
    op.value = v; op.textContent = txt; sel.appendChild(op);
  }
  sel.value = t.tipoEspelho === 'hz' ? 'hz' : 'intervalos';
  sel.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  sel.addEventListener('change', () => {
    const cam2 = camadaSelecionada(); if (!cam2) return;
    cam2.timbre.tipoEspelho = sel.value;
    marcarRender();
  });
  l.appendChild(sel);
  box.appendChild(l);
  campo('nHarmEsp', 'Harmônicos', 1, 256, 1, t.nHarmEsp ?? 6);
  campo('inclinacaoEsp', 'Inclinação', 0.1, 5, 0.1, t.inclinacaoEsp ?? 1.5);
  campo('nivelEsp', 'Nível', 0, 100, 1, t.nivelEsp ?? 100, '%');
  campoSuavidadeHarm(campo, t, cam);
}

/** Suavidade dos harmônicos (Aditiva): entrada e saída de cada harmônico
 *  quando a curva de harmônicos muda. */
function campoSuavidadeHarm(campo, t, cam) {
  campo('suavidadeHarmMs', 'Suavidade harm.', 0, 2000, 10, t.suavidadeHarmMs ?? 0, 'ms');
  const inp = document.getElementById('suavidadeHarmMs');
  if (!inp) return;
  inp.title = 'Suavidade dos harmônicos: com uma curva de Harmônicos, cada harmônico entra e sai '
    + 'em uma rampa com esta duração (0 = acompanha a curva, como antes).'
    + (cam.tipoObjeto === 'nota' ? ' Na nota, no máximo metade da duração dela.' : '');
  inp.addEventListener('change', () => {
    const cam2 = camadaSelecionada(); if (!cam2) return;
    cam2.timbre.suavidadeHarmMs = Math.max(0, Math.min(2000, +inp.value || 0));
    inp.value = cam2.timbre.suavidadeHarmMs;
  });
}

/** Frequências mínima e máxima dos vértices do polígono. */
function faixaDoPoligono(cam) {
  const fs = (cam.vertices || []).map(v => v.f).filter(f => f > 0);
  if (!fs.length) return { fMin: 110, fMax: 880 };
  return { fMin: Math.min(...fs), fMax: Math.max(...fs) };
}

/** Nome da nota mais próxima, com desvio em cents (ex.: "A2 +12 c"). */
function nomeNota(f) {
  if (!(f > 0)) return '';
  const nomes = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const midi = hzParaMidi(f);
  const m = Math.round(midi);
  const c = Math.round((midi - m) * 100);
  const desvio = c === 0 ? '' : ` ${c > 0 ? '+' : '−'}${Math.abs(c)} c`;
  return nomes[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1) + desvio;
}

/** Frequência automática (do polígono) ou manual (Hz), com nome da nota.
 *  Ao passar para manual, o campo começa com o valor automático atual. */
/** Seletor da referência da FM no espectro esculpido. */
function seletorReferenciaFM(box, cam, t) {
  const l = document.createElement('label');
  l.textContent = 'Referência ';
  const sel = document.createElement('select');
  sel.id = 'cReferenciaFM';
  for (const [v, txt] of [['centro', 'Centro do espectro'], ['portadora', 'Portadora']]) {
    const op = document.createElement('option');
    op.value = v; op.textContent = txt; sel.appendChild(op);
  }
  sel.value = t.referencia === 'centro' ? 'centro' : 'portadora';
  sel.title = 'Centro do espectro: o valor em Hz é o centroide das bandas ' +
    '(média ponderada pelas amplitudes), e a portadora é calculada. ' +
    'Portadora: o valor em Hz é a própria portadora.';
  sel.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  sel.addEventListener('change', () => {
    const cam2 = camadaSelecionada(); if (!cam2) return;
    cam2.timbre.referencia = sel.value;
    renderizarTimbre(cam2);
  });
  l.appendChild(sel);
  box.appendChild(l);
}

function campoFrequencia(box, t, chaveAuto, chaveHz, rotulo, valorAuto, fMin, fMax,
                         infoExtra = null) {
  const auto = t[chaveAuto] !== false || !(t[chaveHz] > 0);
  const l = document.createElement('label');
  l.textContent = rotulo + ' ';
  const inp = document.createElement('input');
  inp.type = 'number';
  inp.min = 1; inp.max = 20000; inp.step = 0.01;
  inp.disabled = auto;
  const valorAtual = () => (auto ? valorAuto : t[chaveHz]);
  inp.value = (+valorAtual()).toFixed(2);
  const hz = document.createElement('span');
  hz.textContent = 'Hz';
  l.appendChild(inp); l.appendChild(hz);
  box.appendChild(l);

  const linha = document.createElement('label');
  const chk = document.createElement('input');
  chk.type = 'checkbox';
  chk.checked = auto;
  linha.appendChild(chk);
  linha.appendChild(document.createTextNode(' Automático (do polígono)'));
  box.appendChild(linha);

  const info = document.createElement('div');
  info.className = 'dica';
  box.appendChild(info);
  function atualizarInfo() {
    const f = +inp.value;
    let txt = nomeNota(f);
    if (f > 0 && (f < fMin * 0.999 || f > fMax * 1.001)) {
      txt += ' · fora da faixa do polígono: cortada pelo filtro';
    }
    if (infoExtra && f > 0) txt += ' · ' + infoExtra(f);
    info.textContent = txt;
  }
  atualizarInfo();

  chk.addEventListener('change', () => {
    const cam2 = camadaSelecionada(); if (!cam2) return;
    pushUndo();
    if (chk.checked) {
      cam2.timbre[chaveAuto] = true;
      inp.value = (+valorAuto).toFixed(2);
    } else {
      cam2.timbre[chaveAuto] = false;
      cam2.timbre[chaveHz] = Math.round(+inp.value * 100) / 100;
    }
    inp.disabled = chk.checked;
    atualizarInfo();
  });
  inp.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
  inp.addEventListener('input', atualizarInfo);
  inp.addEventListener('change', () => {
    const cam2 = camadaSelecionada(); if (!cam2) return;
    const f = Math.max(1, Math.min(20000, +inp.value || 0));
    inp.value = f.toFixed(2);
    cam2.timbre[chaveAuto] = false;
    cam2.timbre[chaveHz] = f;
    atualizarInfo();
  });
  return atualizarInfo;
}

function renderizarMaterial(box, cam, t, campo) {
  const material = t.material === 'arquivo' ? 'arquivo' : 'senoide';
  const rotulo = document.createElement('label');
  rotulo.textContent = 'Material ';
  const sel = document.createElement('select');
  sel.id = 'cMaterial';
  sel.innerHTML = '<option value="senoide">Senoide</option><option value="arquivo">Arquivo de áudio</option>';
  sel.value = material;
  sel.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  sel.addEventListener('change', () => {
    const cam2 = camadaSelecionada(); if (!cam2) return;
    cam2.timbre.material = sel.value;
    renderizarTimbre(cam2);
  });
  rotulo.appendChild(sel);
  box.appendChild(rotulo);
  if (material !== 'arquivo') return;

  const linha = document.createElement('label');
  linha.textContent = 'Arquivo ';
  const selA = document.createElement('select');
  selA.id = 'cArquivo';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = '↻';
  btn.title = 'Atualizar a lista da pasta audios/';
  linha.appendChild(selA);
  linha.appendChild(btn);
  box.appendChild(linha);

  // Audição direta do arquivo, fora da cadeia de áudio do programa.
  const player = document.createElement('audio');
  player.id = 'cOuvirArquivo';
  player.controls = true;
  player.preload = 'metadata';
  box.appendChild(player);

  const aviso = document.createElement('div');
  aviso.className = 'dica';
  box.appendChild(aviso);

  const mostrarArquivo = (nome) => {
    player.style.display = nome ? 'block' : 'none';
    if (nome) player.src = urlArquivo(nome); else player.removeAttribute('src');
  };

  const preencher = async () => {
    let nomes = [];
    let erro = false;
    try { nomes = await listarArquivos(); } catch (_) { erro = true; }
    const atual = (camadaSelecionada() || cam).timbre.arquivo || '';
    const presente = !atual || nomes.includes(atual);
    selA.innerHTML = '';
    const opcao = (valor, texto) => {
      const o = document.createElement('option');
      o.value = valor; o.textContent = texto;
      selA.appendChild(o);
    };
    opcao('', '— escolher —');
    if (!presente) opcao(atual, atual + ' (ausente)');
    for (const nome of nomes) opcao(nome, nome);
    selA.value = atual;
    if (erro) aviso.textContent = 'Não foi possível ler a pasta audios/.';
    else if (!presente) aviso.textContent = 'Arquivo ausente da pasta audios/: a camada não soará.';
    else if (!nomes.length) aviso.textContent = 'Coloque arquivos na pasta audios/ e clique em ↻.';
    else aviso.textContent = '';
    mostrarArquivo(presente ? atual : '');
  };

  selA.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  selA.addEventListener('change', () => {
    const cam2 = camadaSelecionada(); if (!cam2) return;
    cam2.timbre.arquivo = selA.value;
    aviso.textContent = '';
    mostrarArquivo(selA.value);
  });
  btn.addEventListener('click', (e) => { e.preventDefault(); preencher(); });
  preencher();

  const rotuloT = document.createElement('label');
  const chkT = document.createElement('input');
  chkT.type = 'checkbox';
  chkT.id = 'cTransporGrao';
  chkT.checked = t.transporGrao !== false;
  chkT.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
  rotuloT.appendChild(chkT);
  rotuloT.appendChild(document.createTextNode(' Transpor grãos para a altura-alvo'));
  box.appendChild(rotuloT);
  const dicaT = document.createElement('div');
  dicaT.className = 'dica';
  const atualizarDicaT = () => {
    dicaT.textContent = chkT.checked ? ''
      : 'Só a filtragem delimita o polígono; o nível pode ficar baixo ou chegar ao silêncio.';
  };
  atualizarDicaT();
  box.appendChild(dicaT);
  chkT.addEventListener('change', () => {
    const cam2 = camadaSelecionada(); if (!cam2) return;
    cam2.timbre.transporGrao = chkT.checked;
    atualizarDicaT();
  });

  campo('velocidadePercurso', 'Velocidade do percurso', 1, 1000, 1, t.velocidadePercurso ?? 100, '%');
  campo('aleatoriedadePosicao', 'Aleatoriedade da posição', 0, 100, 1, t.aleatoriedadePosicao ?? 0, '%');
}

// -------- Painel: Envelope (pontos) --------
// x = fração da duração da nota, y = amplitude. O primeiro e o último
// ponto ficam em x = 0 e x = 1 (só sobem e descem). Clique no vazio cria,
// arrastar move, botão direito apaga.
const envEd = { camId: null, sel: -1, arrasto: false };
const ENV_PAD = 7, ENV_RAIO = 6;

function geometriaEnvelope(cv) {
  const w = cv.clientWidth || 280, h = cv.clientHeight || 120;
  return { w, h,
    X: (x) => ENV_PAD + x * (w - 2 * ENV_PAD),
    Y: (y) => h - ENV_PAD - y * (h - 2 * ENV_PAD),
    xDe: (px) => (px - ENV_PAD) / (w - 2 * ENV_PAD),
    yDe: (py) => (h - ENV_PAD - py) / (h - 2 * ENV_PAD) };
}
function pontoEnvelopeEm(cv, env, px, py) {
  const G = geometriaEnvelope(cv);
  let melhor = -1, dMin = ENV_RAIO + 2;
  env.pontos.forEach((p, i) => {
    const d = Math.hypot(G.X(p.x) - px, G.Y(p.y) - py);
    if (d <= dMin) { dMin = d; melhor = i; }
  });
  return melhor;
}
function envelopeAlterado(cam) {
  renderizarEnvelope(cam.envelope);
  atualizarCamposEnvelope(cam);
  marcarRender();
}
function atualizarCamposEnvelope(cam) {
  const env = cam.envelope;
  const p = env.pontos[envEd.sel];
  const ix = document.getElementById('envPontoX'), iy = document.getElementById('envPontoY');
  if (ix && iy) {
    const extremo = envEd.sel === 0 || envEd.sel === env.pontos.length - 1;
    ix.disabled = !p || extremo; iy.disabled = !p;
    ix.value = p ? +(p.x * 100).toFixed(1) : '';
    iy.value = p ? +p.y.toFixed(3) : '';
  }
  document.getElementById('envDesvioT').value = env.desvioTempo;
  document.getElementById('envDesvioA').value = env.desvioAmplitude;
}
function ligarPainelEnvelope() {
  const cv = document.getElementById('envPreview'); if (!cv) return;
  const posEnv = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const moverPara = (cam, i, px, py) => {
    const pts = cam.envelope.pontos, G = geometriaEnvelope(cv), n = pts.length;
    const p = pts[i];
    p.y = Math.min(1, Math.max(0, G.yDe(py)));
    if (i > 0 && i < n - 1) p.x = Math.min(pts[i + 1].x, Math.max(pts[i - 1].x, G.xDe(px)));
  };
  cv.addEventListener('mousedown', (e) => {
    const cam = camadaSelecionada(); if (!cam || e.button !== 0) return;
    e.preventDefault();
    const [px, py] = posEnv(e);
    const env = cam.envelope;
    let i = pontoEnvelopeEm(cv, env, px, py);
    pushUndo();
    if (i < 0) {
      if (env.pontos.length >= MAX_PONTOS_ENVELOPE) { setStatus(`no máximo ${MAX_PONTOS_ENVELOPE} pontos`); return; }
      const G = geometriaEnvelope(cv);
      const x = Math.min(1, Math.max(0, G.xDe(px)));
      i = env.pontos.findIndex(p => p.x > x);
      if (i <= 0) i = env.pontos.length - 1;   // nunca antes do primeiro nem depois do último
      env.pontos.splice(i, 0, { x, y: 0 });
      moverPara(cam, i, px, py);
    }
    envEd.camId = cam.id; envEd.sel = i; envEd.arrasto = true;
    envelopeAlterado(cam);
  });
  window.addEventListener('mousemove', (e) => {
    if (!envEd.arrasto) return;
    const cam = camadaSelecionada(); if (!cam || cam.id !== envEd.camId) { envEd.arrasto = false; return; }
    const [px, py] = posEnv(e);
    moverPara(cam, envEd.sel, px, py);
    renderizarEnvelope(cam.envelope); atualizarCamposEnvelope(cam);
  });
  window.addEventListener('mouseup', () => {
    if (!envEd.arrasto) return;
    envEd.arrasto = false;
    const cam = camadaSelecionada(); if (cam) envelopeAlterado(cam);
  });
  cv.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const cam = camadaSelecionada(); if (!cam) return;
    const [px, py] = posEnv(e);
    const pts = cam.envelope.pontos;
    const i = pontoEnvelopeEm(cv, cam.envelope, px, py);
    if (i <= 0 || i >= pts.length - 1) {
      if (i === 0 || i === pts.length - 1) setStatus('o primeiro e o último ponto não podem ser apagados');
      return;
    }
    pushUndo();
    pts.splice(i, 1);
    envEd.sel = -1;
    envelopeAlterado(cam);
  });
  cv.addEventListener('mousemove', (e) => {
    if (envEd.arrasto) return;
    const cam = camadaSelecionada(); if (!cam) return;
    const [px, py] = posEnv(e);
    const i = pontoEnvelopeEm(cv, cam.envelope, px, py);
    cv.style.cursor = i < 0 ? 'crosshair' : (i === 0 || i === cam.envelope.pontos.length - 1 ? 'ns-resize' : 'move');
  });
  // Campos numéricos: ponto selecionado e desvios.
  const campo = (id, aplicar) => {
    const el = document.getElementById(id); if (!el) return;
    el.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
    el.addEventListener('change', () => {
      const cam = camadaSelecionada(); if (!cam) return;
      aplicar(cam, +el.value || 0);
      envelopeAlterado(cam);
    });
  };
  campo('envPontoX', (cam, v) => {
    const pts = cam.envelope.pontos, i = envEd.sel;
    if (i <= 0 || i >= pts.length - 1) return;
    pts[i].x = Math.min(pts[i + 1].x, Math.max(pts[i - 1].x, v / 100));
  });
  campo('envPontoY', (cam, v) => {
    const p = cam.envelope.pontos[envEd.sel]; if (p) p.y = Math.min(1, Math.max(0, v));
  });
  campo('envDesvioT', (cam, v) => { cam.envelope.desvioTempo = Math.min(100, Math.max(0, Math.round(v))); });
  campo('envDesvioA', (cam, v) => { cam.envelope.desvioAmplitude = Math.min(100, Math.max(0, Math.round(v))); });
}
function renderizarEnvelope(env) {
  const cv = document.getElementById('envPreview'); if (!cv) return;
  const c = cv.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const G = geometriaEnvelope(cv), { w, h, X, Y } = G;
  if (cv.width !== Math.floor(w * dpr) || cv.height !== Math.floor(h * dpr)) { cv.width = Math.floor(w * dpr); cv.height = Math.floor(h * dpr); }
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = '#1e1e1e'; c.fillRect(0, 0, w, h);
  c.strokeStyle = 'rgba(255,255,255,0.06)'; c.lineWidth = 1; c.beginPath();
  for (let i = 1; i < 10; i++) { const x = X(i / 10); c.moveTo(x, Y(0)); c.lineTo(x, Y(1)); }
  for (const y of [0.25, 0.5, 0.75]) { c.moveTo(X(0), Y(y)); c.lineTo(X(1), Y(y)); }
  c.stroke();
  c.strokeStyle = 'rgba(255,255,255,0.18)'; c.strokeRect(X(0), Y(1), X(1) - X(0), Y(0) - Y(1));
  const pts = env.pontos, n = pts.length;
  // Zonas de desvio de cada ponto.
  const fT = (env.desvioTempo || 0) / 100, fA = (env.desvioAmplitude || 0) / 100;
  if (fT || fA) {
    c.fillStyle = 'rgba(120,170,230,0.13)';
    pts.forEach((p, i) => {
      const x0 = i > 0 && i < n - 1 ? p.x - fT * (p.x - pts[i - 1].x) / 2 : p.x;
      const x1 = i > 0 && i < n - 1 ? p.x + fT * (pts[i + 1].x - p.x) / 2 : p.x;
      const y0 = Math.max(0, p.y * (1 - fA)), y1 = Math.min(1, p.y * (1 + fA));
      const bx = X(x0) - 2, by = Y(y1) - 2;
      c.fillRect(bx, by, X(x1) - X(x0) + 4, Y(y0) - Y(y1) + 4);
    });
  }
  // Curva real (rampas exponenciais, como soa) e o contorno pelos pontos.
  const A = amostrasEnvelope(env, 1);
  c.fillStyle = 'rgba(74,127,181,0.22)'; c.beginPath(); c.moveTo(X(0), Y(0));
  for (let k = 0; k < A.length; k += 2) c.lineTo(X(A[k]), Y(A[k + 1]));
  c.lineTo(X(1), Y(0)); c.closePath(); c.fill();
  c.strokeStyle = '#6fa3d8'; c.lineWidth = 1.6; c.beginPath();
  for (let k = 0; k < A.length; k += 2) (k ? c.lineTo : c.moveTo).call(c, X(A[k]), Y(A[k + 1]));
  c.stroke();
  c.strokeStyle = 'rgba(255,255,255,0.25)'; c.setLineDash([3, 3]); c.lineWidth = 1; c.beginPath();
  pts.forEach((p, i) => (i ? c.lineTo : c.moveTo).call(c, X(p.x), Y(p.y)));
  c.stroke(); c.setLineDash([]);
  pts.forEach((p, i) => {
    const extremo = i === 0 || i === n - 1;
    c.beginPath();
    if (extremo) c.rect(X(p.x) - 4, Y(p.y) - 4, 8, 8); else c.arc(X(p.x), Y(p.y), 4, 0, 2 * Math.PI);
    c.fillStyle = i === envEd.sel ? '#ffd166' : (extremo ? '#9aa4ae' : '#e6e6e6');
    c.fill(); c.strokeStyle = '#1e1e1e'; c.lineWidth = 1; c.stroke();
  });
}

// -------- Painel: Série --------
function ligarPainelSerie() {
  const texto = document.getElementById('cSerieTexto');
  const modo = document.getElementById('cSerieModo');
  const oitava = document.getElementById('cSerieOitava');
  if (texto) {
    texto.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
    texto.addEventListener('input', () => {
      const cam = camadaSelecionada(); if (!cam) return;
      cam.serieAlturas.texto = texto.value;
      atualizarResumosSerie(cam); marcarRender();
    });
  }
  if (modo) {
    modo.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
    modo.addEventListener('change', () => {
      const cam = camadaSelecionada(); if (!cam) return;
      cam.serieAlturas.modo = modo.value;
      atualizarOitavaVisivel(modo.value);
      atualizarResumosSerie(cam); marcarRender();
    });
  }
  if (oitava) {
    oitava.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
    oitava.addEventListener('change', () => {
      const cam = camadaSelecionada(); if (!cam) return;
      cam.serieAlturas.oitava = oitava.value;
      marcarRender();
    });
  }
}
function atualizarOitavaVisivel(modo) {
  const wrap = document.getElementById('serieOitavaWrap');
  if (wrap) wrap.style.display = (modo === 'classe') ? 'flex' : 'none';
}
function atualizarResumosSerie(cam) {
  const el = document.getElementById('cSerieResumo');
  const inp = document.getElementById('cSerieTexto');
  if (!el) return;
  const serie = cam.serieAlturas || { texto: '', modo: 'absoluta' };
  const dens = Math.max(0.1, cam.densidadeRitmica || 1);
  const pulso = cam.pulso > 0 ? cam.pulso : 0.5;
  const passo = pulso / dens;
  const { validos, ignorados, cicloAtaques, cicloSegundos } =
    resumoSerie(serie.texto || '', cam.padraoRitmico || [], passo);
  const tokens = parseSerie(serie.texto || '').valores.slice(0, 8);
  const preview = tokens.map(v => v == null ? '*' : Math.round(v)).join(' ');
  let txt = `${validos} ${validos === 1 ? 'altura' : 'alturas'}`;
  if (validos) txt += `: ${preview}`;
  txt += ` · ciclo de ${cicloAtaques} ataques`;
  if (cicloSegundos != null) txt += ` (${cicloSegundos.toFixed(2)} s)`;
  if (ignorados.length) txt += ` · ${ignorados.length} token(s) ignorado(s): "${ignorados.slice(0, 3).join(' ')}"`;
  el.textContent = txt;
  if (inp) inp.classList.toggle('erro', ignorados.length > 0);
}

// -------- Relações --------
function ligarPainelRelacoes() {
  const btnNova = document.getElementById('btnNovaRelacao');
  if (btnNova) btnNova.onclick = () => {
    if (estado.selecao.length < 2) { setStatus('selecione 2+ camadas (1ª = referência)'); return; }
    pushUndo();
    const r = criarRelacaoDaSelecao();
    if (r) { recalcularAtingidos(); setStatus('relação criada'); atualizarPainel(); }
  };
  const btnRemover = document.getElementById('btnRemoverRelacao');
  if (btnRemover) btnRemover.onclick = () => {
    const sel = estado.relacaoSelecionada;
    if (!sel) { setStatus('nenhuma relação selecionada'); return; }
    pushUndo();
    removerRelacao(sel);
    estado.relacaoSelecionada = null;
    recalcularAtingidos(); atualizarPainel();
    setStatus('relação removida');
  };
}

// -------- Exportação --------
function ligarExportacao() {
  const btn = document.getElementById('btnExportar');
  const dlg = document.getElementById('dlgExportar');
  const btnCancelar = document.getElementById('expCancelar');
  const btnConfirmar = document.getElementById('expConfirmar');
  const progFill = document.getElementById('expProgressoFill');
  const statusEl = document.getElementById('expStatus');
  if (!btn || !dlg) return;
  btn.onclick = () => {
    const cam = camadaSelecionada();
    const selEscopo = document.getElementById('expEscopo');
    if (selEscopo) {
      const optSolo = selEscopo.querySelector('option[value="solo"]');
      if (optSolo) { optSolo.disabled = !cam; if (!cam && selEscopo.value === 'solo') selEscopo.value = 'tudo'; }
    }
    progFill.style.width = '0%'; statusEl.textContent = 'Pronto.';
    dlg.style.display = 'flex';
  };
  btnCancelar.onclick = () => { dlg.style.display = 'none'; };
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.style.display = 'none'; });
  btnConfirmar.onclick = async () => {
    btnConfirmar.disabled = true; btnCancelar.disabled = true;
    statusEl.textContent = 'Renderizando…';
    try {
      const nome = (document.getElementById('expNome').value || 'polifonia').trim();
      const bits = +document.getElementById('expBits').value || 16;
      const sampleRate = +document.getElementById('expSR').value || 44100;
      const escopo = document.getElementById('expEscopo').value;
      const somenteCamadaId = (escopo === 'solo' && estado.selecao.length) ? [...estado.selecao] : null;
      let aviso = '';
      await exportarWAV(estado.projeto,
        { bits, sampleRate, somenteCamadaId, nome: nome + '.wav', aoAvisar: (txt) => { aviso = txt; } },
        (p) => { progFill.style.width = Math.round(p * 100) + '%'; });
      statusEl.textContent = 'Pronto: ' + nome + '.wav' + (aviso ? ' · ' + aviso : '');
      // Com aviso, o diálogo fica aberto para que ele possa ser lido.
      if (!aviso) setTimeout(() => { dlg.style.display = 'none'; }, 700);
    } catch (e) { statusEl.textContent = 'Erro: ' + e.message; }
    finally { btnConfirmar.disabled = false; btnCancelar.disabled = false; }
  };
}

function onRelacaoSliderChange(relId, campo, valor, elSaida) {
  const rel = estado.projeto.relacoes.find(r => r.id === relId);
  if (!rel) return;
  pushUndo();
  if (valor === null) rel[campo] = null;
  else rel[campo] = Math.max(0, Math.min(100, Math.round(+valor)));
  if (elSaida) elSaida.textContent = rel[campo] == null ? 'inativa' : rel[campo] + '%';
  recalcularAtingidos();
}

// -------- Atualizar painel --------
export function atualizarPainel() {
  const cam = camadaSelecionada();
  // Selecionar outra camada sai do modo Automação Master.
  const chaveSel = estado.selecao.join(',');
  if (chaveSel !== ultimaSelecaoVista) {
    ultimaSelecaoVista = chaveSel;
    if (estado.modoMaster && estado.selecao.length) definirModoMaster(false);
  }
  const props = document.getElementById('propsCamada');
  const sem = document.getElementById('semCamada');

  const rt = document.getElementById('reverbTempo');
  if (rt) rt.value = estado.projeto.reverbTempo ?? 2.0;
  const vm = document.getElementById('volMaster');
  if (vm) {
    vm.value = estado.projeto.volumeMaster;
    document.getElementById('volMasterVal').textContent = (+estado.projeto.volumeMaster).toFixed(2);
  }
  const dt = document.getElementById('durTotal');
  if (dt) dt.value = estado.projeto.duracaoTotal;

  if (!cam) {
    props.style.display = 'none';
    sem.style.display = 'block';
  } else {
    props.style.display = 'block';
    sem.style.display = 'none';

    document.getElementById('cNome').value = cam.nome;
    document.getElementById('cCor').value = cam.cor;
    document.getElementById('cTipo').value = cam.tipoObjeto;
    document.getElementById('cVol').value = cam.volume;
    document.getElementById('cVolVal').textContent = (+cam.volume).toFixed(2);
    document.getElementById('cRevCauda').value = cam.reverbCauda > 0 ? cam.reverbCauda : '';
    document.getElementById('cRevCauda').placeholder = String(estado.projeto.reverbTempo ?? 2);
    document.getElementById('cRevLargura').value = Math.round((cam.reverbLargura ?? 1) * 100);
    document.getElementById('cPulso').value = cam.pulso;
    document.getElementById('cBpm').value = cam.andamento;
    document.getElementById('cDens').value = cam.densidadeRitmica;
    document.getElementById('cPadraoRitmico').value = cam.padraoRitmico.join(',');
    montarCamposDistribuicao(cam);
    document.getElementById('cSemente').value = cam.semente;

    // Multiplicador / aleatoriedade
    const md = cam.multiplicadorDuracao ?? 1;
    const ad = cam.aleatoriedadeDuracao ?? 0;
    document.getElementById('cMultDur').value = md;
    document.getElementById('cMultDurVal').textContent = md.toFixed(1);
    document.getElementById('cAleatDur').value = ad;
    document.getElementById('cAleatDurVal').textContent = ad + '%';

    // Envelope
    if (!cam.envelope || !cam.envelope.pontos) cam.envelope = normalizarEnvelope(cam.envelope);
    if (envEd.camId !== cam.id) { envEd.camId = cam.id; envEd.sel = -1; envEd.arrasto = false; }
    if (envEd.sel >= cam.envelope.pontos.length) envEd.sel = -1;
    renderizarEnvelope(cam.envelope);
    atualizarCamposEnvelope(cam);

    // Quantização
    const modo = cam.quantizacaoAltura.modo || 'livre';
    const continuo = cam.tipoObjeto === 'continuo';
    const gliss = cam.tipoObjeto === 'gliss';
    const esculpido = cam.tipoObjeto === 'esculpido';
    // Ritmo e ADSR valem só para Nota. Na massa sonora a série fica
    // indisponível; no glissando e no espectro esculpido, toda a
    // quantização. Os dados ficam guardados e voltam se o tipo de
    // objeto mudar.
    document.getElementById('blocoRitmo').style.display = (continuo || gliss || esculpido) ? 'none' : 'block';
    document.getElementById('blocoEnvelope').style.display = (continuo || gliss || esculpido) ? 'none' : 'block';
    document.getElementById('blocoAltura').style.display = (gliss || esculpido) ? 'none' : 'block';
    document.getElementById('blocoGliss').style.display = gliss ? 'block' : 'none';
    document.getElementById('blocoEsculpido').style.display = esculpido ? 'block' : 'none';
    document.getElementById('cNGliss').value = cam.densidadeGliss ?? 24;
    document.getElementById('cSuavBorda').value = cam.suavidadeBordaMs ?? 150;
    atualizarBordaMassa(cam);
    document.getElementById('cSuavBordaMassa').value = cam.suavidadeBordaMassaMs ?? 5;
    document.getElementById('cQuantSerie').disabled = continuo;
    const modoVisivel = (continuo && modo === 'serie') ? 'livre' : modo;
    document.getElementById('cQuant').value = modoVisivel;
    document.getElementById('conjuntoWrap').style.display = modoVisivel === 'conjunto' ? 'block' : 'none';
    document.getElementById('serieWrap').style.display = modoVisivel === 'serie' ? 'block' : 'none';
    atualizarAvisoQuant(cam);

    if (modo === 'conjunto') {
      const classes = cam.quantizacaoAltura.classes || [];
      const box = document.getElementById('classesBox');
      box.innerHTML = '';
      const nomes = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
      for (let i = 0; i < 12; i++) {
        const l = document.createElement('label');
        const inp = document.createElement('input');
        inp.type = 'checkbox';
        inp.checked = classes.includes(i);
        inp.addEventListener('change', () => {
          const cam2 = camadaSelecionada(); if (!cam2) return;
          pushUndo();
          const set = new Set(cam2.quantizacaoAltura.classes || []);
          if (inp.checked) set.add(i); else set.delete(i);
          cam2.quantizacaoAltura.classes = [...set].sort((a,b)=>a-b);
        });
        const span = document.createElement('span');
        span.textContent = nomes[i];
        l.appendChild(inp); l.appendChild(span);
        box.appendChild(l);
      }
    }
    if (modo === 'serie') {
      const sa = cam.serieAlturas || { texto:'', modo:'absoluta', oitava:'proxima' };
      document.getElementById('cSerieTexto').value = sa.texto || '';
      document.getElementById('cSerieModo').value = sa.modo || 'absoluta';
      document.getElementById('cSerieOitava').value = sa.oitava || 'proxima';
      atualizarOitavaVisivel(sa.modo || 'absoluta');
      atualizarResumosSerie(cam);
    }

    const selTimbre = document.getElementById('cTimbre');
    for (const op of selTimbre.options) {
      op.disabled = esculpido && !TIMBRES_ESCULPIDO.includes(op.value);
    }
    selTimbre.value = (cam.timbre && cam.timbre.tipo) || 'sine';
    renderizarTimbre(cam);
    atualizarResumoRitmo();
  }

  atualizarBotaoCamada();
  atualizarLista();
  atualizarListaRelacoes();
  atualizarLegenda();
  renderizarFaixas();
}

function avisoRender() {
  return motor.avisos.length ? ' · ' + motor.avisos.join(' · ') : '';
}

function atualizarAvisoQuant(cam) {
  const el = document.getElementById('cQuantAviso');
  if (!el) return;
  let txt = '';
  if (cam.tipoObjeto === 'continuo') {
    if (cam.timbre && cam.timbre.tipo === 'ruido') {
      txt = 'O ruído preenche toda a faixa: a quantização não se aplica.';
    } else if (cam.quantizacaoAltura.modo === 'serie') {
      txt = 'Série indisponível na massa sonora: soa como Livre.';
    }
  }
  el.textContent = txt;
  el.style.display = txt ? 'block' : 'none';
}

/** Campos do modo de distribuição da camada (painel, bloco Ritmo). */
function montarCamposDistribuicao(cam) {
  const d = cam.distribuicao = normalizarDistribuicao(cam.distribuicao);
  const info = infoDistribuicao(d.modo);
  const sel = document.getElementById('cDist');
  sel.value = d.modo;
  sel.title = info.dica;
  document.getElementById('cDistDica').textContent = info.dica;
  document.getElementById('blocoPadraoManual').style.display =
    (d.modo === 'manual' || d.modo === 'jitter') ? '' : 'none';
  const cont = document.getElementById('cDistParams');
  cont.innerHTML = '';
  const campos = CAMPOS_DISTRIBUICAO[d.modo] || [];
  cont.style.display = campos.length ? '' : 'none';
  for (const c of campos) {
    const lab = document.createElement('label');
    lab.textContent = c.rotulo + ' ';
    if (c.dica) lab.title = c.dica;
    let el;
    if (c.tipo === 'select') {
      el = document.createElement('select');
      for (const [v, txt] of c.opcoes) {
        const o = document.createElement('option'); o.value = v; o.textContent = txt; el.appendChild(o);
      }
    } else {
      el = document.createElement('input');
      el.type = 'number'; el.min = c.min; el.max = c.max; el.step = c.passo;
    }
    el.value = d[c.chave];
    el.addEventListener('focus', () => { if (camadaSelecionada()) pushUndo(); });
    el.addEventListener('pointerdown', () => { if (camadaSelecionada()) pushUndo(); });
    el.addEventListener('change', () => {
      const cm = camadaSelecionada(); if (!cm) return;
      const v = c.tipo === 'select' ? el.value : +el.value;
      cm.distribuicao = normalizarDistribuicao({ ...cm.distribuicao, [c.chave]: v });
      el.value = cm.distribuicao[c.chave];
      atualizarResumoRitmo(); marcarRender();
    });
    lab.appendChild(el);
    cont.appendChild(lab);
  }
}

function atualizarResumoRitmo() {
  const el = document.getElementById('cRitmoResumo'); if (!el) return;
  const cam = camadaSelecionada();
  if (!cam) { el.textContent = ''; return; }
  const dens = Math.max(0.1, cam.densidadeRitmica || 1);
  const pulso = cam.pulso > 0 ? cam.pulso : 0.5;
  const passo = pulso / dens;
  const eventosPorSeg = 1 / passo;
  const nPad = (cam.padraoRitmico && cam.padraoRitmico.length) || 0;
  const ciclo = nPad * passo;
  const md = cam.multiplicadorDuracao ?? 1;
  const modo = (cam.distribuicao && cam.distribuicao.modo) || 'manual';
  if (modo === 'manual') {
    el.textContent =
      `passo efetivo: ${passo.toFixed(3)} s · ` +
      `${eventosPorSeg.toFixed(2)} eventos/s · ` +
      `padrão de ${nPad} passos = ciclo de ${ciclo.toFixed(2)} s · ` +
      `duração nominal ${(passo * md).toFixed(3)} s`;
  } else {
    let n = 0;
    try { n = gerarEventosCamada({ ...cam, mudo: false }, estado.projeto.duracaoTotal).length; } catch (_) {}
    el.textContent = `${infoDistribuicao(modo).nome}: ${n} ataque${n === 1 ? '' : 's'} no objeto · ` +
      (DIST_TEMPO_REAL.includes(modo)
        ? 'pulso, andamento e densidade não valem neste modo · '
        : `passo efetivo: ${passo.toFixed(3)} s · `) +
      (['euclidiano', 'fibonacciPalavra', 'probabilistico', 'jitter'].includes(modo)
        ? `duração nominal ${(passo * md).toFixed(3)} s`
        : `duração = intervalo até o próximo ataque × ${md.toFixed(1)}`);
  }
  const comCurva = RITMO.filter(id => temCurva(cam, id)).map(id => nomeParametro(id, cam).toLowerCase());
  if (comCurva.length) {
    el.textContent += ` · com curva: ${comCurva.join(', ')}. ` +
      'Os campos do painel não valem para o que tem curva.';
  }
}

function atualizarLista() {
  const ul = document.getElementById('listaCamadas');
  ul.innerHTML = '';
  const cams = estado.projeto.camadas;
  const soloGlobal = cams.some(c => c.solo);
  // Botões gerais: acesos quando alguma camada está muda / em solo.
  const bM = document.getElementById('btnMudoTodas');
  const bS = document.getElementById('btnSoloTodas');
  if (bM) bM.classList.toggle('ligado', cams.some(c => c.mudo));
  if (bS) bS.classList.toggle('ligado', soloGlobal);
  for (const cam of cams) {
    const li = document.createElement('li');
    const muda = !!cam.mudo;
    // Silenciada pelo solo de outra camada (no ▶ não soa).
    const silenciada = !muda && soloGlobal && !cam.solo;
    li.className = (estaSelecionada(cam.id) ? 'sel' : '') + (muda ? ' muda' : '') +
      (silenciada ? ' silenciada' : '');
    li.title = muda ? 'Camada muda: clique em M para reativar'
      : silenciada ? 'Não soa no ▶: outra camada está em solo' : '';
    li.innerHTML = `<span class="cor" style="background:${muda ? '#c8c8c8' : cam.cor}"></span>` +
      `<span class="nomeCamada"></span>` +
      `<button class="ms msMudo${cam.mudo ? ' ligado' : ''}" title="Mudo">M</button>` +
      `<button class="ms msSolo${cam.solo ? ' ligado' : ''}" title="Solo">S</button>`;
    li.querySelector('.nomeCamada').textContent = cam.nome;
    li.querySelector('.msMudo').onclick = (e) => {
      e.stopPropagation(); pushUndo(); cam.mudo = !cam.mudo;
      setStatus(`${cam.nome}: ${cam.mudo ? 'muda' : 'mudo desligado'}`);
      atualizarLista(); marcarRender();
    };
    li.querySelector('.msSolo').onclick = (e) => {
      e.stopPropagation(); pushUndo(); cam.solo = !cam.solo;
      setStatus(`${cam.nome}: ${cam.solo ? 'em solo' : 'solo desligado'}`);
      atualizarLista(); marcarRender();
    };
    li.onclick = (e) => {
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        if (estaSelecionada(cam.id)) estado.selecao = estado.selecao.filter(id => id !== cam.id);
        else estado.selecao.push(cam.id);
      } else estado.selecao = [cam.id];
      atualizarPainel(); marcarRender();
    };
    ul.appendChild(li);
  }
}

function atualizarListaRelacoes() {
  const ul = document.getElementById('listaRelacoes');
  const sem = document.getElementById('semRelacoes');
  ul.innerHTML = '';
  if (!estado.projeto.relacoes.length) { sem.style.display = 'block'; return; }
  sem.style.display = 'none';
  const atingidos = (typeof valoresAtingidos === 'function') ? valoresAtingidos() : new Map();
  for (const r of estado.projeto.relacoes) {
    const ref = camadaPorId(r.camadaReferencia);
    const li = document.createElement('li');
    li.className = (estado.relacaoSelecionada === r.id) ? 'sel' : '';
    li.onclick = (e) => {
      if (e.target.closest('input') || e.target.closest('button') ||
          e.target.closest('select') || e.target.closest('.harmDetalhes')) return;
      estado.relacaoSelecionada = (estado.relacaoSelecionada === r.id) ? null : r.id;
      atualizarListaRelacoes();
    };
    const refNome = ref ? ref.nome : '(?)';
    const depsNomes = r.camadasDependentes.map(id => camadaPorId(id))
      .filter(Boolean).map(c => c.nome).join(', ');
    const head = document.createElement('div');
    head.innerHTML = `<span class="tag">ref</span> ${refNome} → ${depsNomes || '(nenhuma)'}`;
    li.appendChild(head);

    const campos = [['ritmo','Ritmo'],['direcao','Direção'],['intervalar','Int. melódico']];
    for (const [campo, rotulo] of campos) {
      const linha = document.createElement('div'); linha.className = 'relacaoLinha';
      const lbl = document.createElement('span'); lbl.className = 'relacaoRotulo'; lbl.textContent = rotulo;
      linha.appendChild(lbl);
      const inp = document.createElement('input');
      inp.type = 'range'; inp.min = 0; inp.max = 100; inp.step = 1;
      inp.value = r[campo] == null ? 0 : r[campo];
      inp.className = 'relacaoRange'; linha.appendChild(inp);
      const valTxt = document.createElement('span'); valTxt.className = 'relacaoValor';
      valTxt.textContent = r[campo] == null ? 'inativa' : r[campo] + '%';
      linha.appendChild(valTxt);
      const btAtiva = document.createElement('button');
      btAtiva.className = 'relacaoToggle';
      btAtiva.textContent = r[campo] == null ? '—' : '✓';
      btAtiva.onclick = (ev) => {
        ev.stopPropagation(); pushUndo();
        r[campo] = (r[campo] == null) ? 50 : null;
        recalcularAtingidos(); atualizarListaRelacoes();
      };
      linha.appendChild(btAtiva);
      inp.oninput = () => { valTxt.textContent = inp.value + '%'; };
      inp.onchange = () => { onRelacaoSliderChange(r.id, campo, inp.value, valTxt); atualizarListaRelacoes(); };
      li.appendChild(linha);
    }

    montarLinhaCorrespondencia(li, r);
    montarLinhaHarmonica(li, r);

    const linhaAting = document.createElement('div');
    linhaAting.className = 'relacaoAtingidos';
    const partes = [];
    for (const depId of r.camadasDependentes) {
      const dep = camadaPorId(depId); if (!dep) continue;
      const a = atingidos.get(depId + ':' + r.id) || {};
      const vals = [];
      if (r.ritmo != null) vals.push(`ritmo ${a.ritmo ?? '—'}%` +
        (a.alcanceRitmo > 0 ? ` (alcance ${a.alcanceRitmo.toFixed(2).replace('.', ',')} s)` : ''));
      if (r.direcao != null || r.intervalar != null) vals.push(...resumoMelodico(r, a.melodico));
      if (r.harmonico && a.harmonico) vals.push(resumoHarmonico(a.harmonico));
      if (a.ajustes) {
        const { oitava, proxima, descartadas } = a.ajustes;
        const aj = [];
        if (oitava) aj.push(`${oitava} por oitava`);
        if (proxima) aj.push(`${proxima} realocada(s)`);
        if (descartadas) aj.push(`${descartadas} descartada(s)`);
        if (aj.length) vals.push('ajustes: ' + aj.join(', '));
      }
      if (vals.length) partes.push(`<b>${dep.nome}</b>: ${vals.join(' · ')}`);
    }
    linhaAting.innerHTML = partes.length ? 'atingido — ' + partes.join(' | ') : '';
    li.appendChild(linhaAting);

    const btRem = document.createElement('button');
    btRem.textContent = 'remover'; btRem.className = 'relacaoRemover';
    btRem.onclick = (ev) => {
      ev.stopPropagation(); pushUndo();
      removerRelacao(r.id);
      if (estado.relacaoSelecionada === r.id) estado.relacaoSelecionada = null;
      recalcularAtingidos(); atualizarListaRelacoes();
    };
    li.appendChild(btRem);
    ul.appendChild(li);
  }
}

// -------- Direção e intervalo melódico --------
const NOMES_CORRESPONDENCIA = {
  coincidentes: 'por ataques coincidentes', temporal: 'temporal', ordinal: 'ordinal',
};
function resumoMelodico(r, m) {
  if (!m) return [];   // ainda não calculado
  if (!m.total) return ['direção/int. melódico: nenhum movimento correspondente'];
  const fracao = (n) => `${Math.round(n / m.total * 100)}% (${n} de ${m.total})`;
  const out = [];
  if (r.direcao != null) out.push(`direção ${fracao(m.direcao)}`);
  if (r.intervalar != null) out.push(`int. melódico ${fracao(m.intervalo)}`);
  if (m.alcance > 0) out.push(`alcance ${+m.alcance.toFixed(1)} st`.replace('.', ','));
  out.push(`comparação ${NOMES_CORRESPONDENCIA[m.modo]}`);
  return out;
}

function montarLinhaCorrespondencia(li, r) {
  if (r.direcao == null && r.intervalar == null) return;
  const linha = document.createElement('div'); linha.className = 'relacaoLinha';
  const lbl = document.createElement('span'); lbl.className = 'relacaoRotulo'; lbl.textContent = 'Comparar';
  linha.appendChild(lbl);
  const sel = document.createElement('select'); sel.className = 'harmModo';
  for (const [v, txt] of [['auto', 'Automático'], ['ordinal', 'Ordinal (1º com 1º…)']]) {
    const o = document.createElement('option'); o.value = v; o.textContent = txt; sel.appendChild(o);
  }
  sel.value = r.correspondencia === 'ordinal' ? 'ordinal' : 'auto';
  sel.title = 'Qual movimento da referência vale para cada movimento da dependente (Direção e Int. melódico). '
    + 'Automático: entre ataques coincidentes, se houver Ritmo; senão, o movimento da referência no mesmo trecho de tempo. '
    + 'Ordinal: o 1º com o 1º, o 2º com o 2º… (imitação defasada, como num cânone)';
  sel.onchange = () => {
    pushUndo(); r.correspondencia = sel.value;
    recalcularAtingidos(); atualizarListaRelacoes();
  };
  linha.appendChild(sel);
  li.appendChild(linha);
}

// -------- Relação harmônica (Nota ↔ Nota) --------
const NOMES_CLASSES = ['U/8ª', '2ªm', '2ªM', '3ªm', '3ªM', '4ªJ',
                       'Trít.', '5ªJ', '6ªm', '6ªM', '7ªm', '7ªM'];
const ROTULOS_MODO = {
  simultaneos: '1 · Simultâneos desejáveis',
  tratadas: '2 · Dissonâncias tratadas',
  consonantes: '3 · Tudo consonante',
};

function relacaoHarmonicaPossivel(r) {
  const ref = camadaPorId(r.camadaReferencia);
  if (!ref || ref.tipoObjeto !== 'nota') return false;
  return r.camadasDependentes.some(id => {
    const c = camadaPorId(id);
    return c && c.tipoObjeto === 'nota';
  });
}

function alterarHarmonico(r, fn) {
  pushUndo();
  fn(r.harmonico);
  recalcularAtingidos();
  atualizarListaRelacoes();
}

function montarLinhaHarmonica(li, r) {
  if (!relacaoHarmonicaPossivel(r)) return;
  const h = r.harmonico;

  const linha = document.createElement('div'); linha.className = 'relacaoLinha';
  const lbl = document.createElement('span'); lbl.className = 'relacaoRotulo'; lbl.textContent = 'Int. Harmônico';
  linha.appendChild(lbl);
  const inp = document.createElement('input');
  inp.type = 'range'; inp.min = 0; inp.max = 100; inp.step = 1;
  inp.value = h ? h.rigor : 0; inp.className = 'relacaoRange';
  inp.title = 'Meta: % das sonoridades que cumprem o modo (as alturas da dependente são escolhidas junto com Direção e Int. melódico; em conflito, o Int. Harmônico tem prioridade)';
  inp.disabled = !h;
  linha.appendChild(inp);
  const valTxt = document.createElement('span'); valTxt.className = 'relacaoValor';
  valTxt.textContent = h ? h.rigor + '%' : 'inativa';
  linha.appendChild(valTxt);
  const bt = document.createElement('button');
  bt.className = 'relacaoToggle'; bt.textContent = h ? '✓' : '—';
  bt.onclick = (ev) => {
    ev.stopPropagation(); pushUndo();
    r.harmonico = r.harmonico ? null : harmonicoPadrao();
    if (r.harmonico) estado.relacaoSelecionada = r.id;
    recalcularAtingidos(); atualizarListaRelacoes();
  };
  linha.appendChild(bt);
  inp.oninput = () => { valTxt.textContent = inp.value + '%'; };
  inp.onchange = () => alterarHarmonico(r, hh => { hh.rigor = Math.round(+inp.value); });
  li.appendChild(linha);
  if (!h) return;

  const linhaModo = document.createElement('div'); linhaModo.className = 'relacaoLinha';
  const lblM = document.createElement('span'); lblM.className = 'relacaoRotulo'; lblM.textContent = 'Modo';
  linhaModo.appendChild(lblM);
  const sel = document.createElement('select'); sel.className = 'harmModo';
  for (const [v, txt] of Object.entries(ROTULOS_MODO)) {
    const o = document.createElement('option'); o.value = v; o.textContent = txt; sel.appendChild(o);
  }
  sel.value = h.modo;
  sel.onchange = () => alterarHarmonico(r, hh => { hh.modo = sel.value; });
  linhaModo.appendChild(sel);
  li.appendChild(linhaModo);

  // Detalhes: só com a relação selecionada.
  if (estado.relacaoSelecionada !== r.id) return;
  const det = document.createElement('div'); det.className = 'harmDetalhes';
  det.onclick = (ev) => ev.stopPropagation();

  const tit = document.createElement('div'); tit.className = 'harmTitulo';
  tit.textContent = 'Intervalos (clique: verde = desejável, vermelho = não desejável)';
  det.appendChild(tit);
  const grade = document.createElement('div'); grade.className = 'harmGrade';
  for (let c = 0; c < 12; c++) {
    const b = document.createElement('button');
    const des = h.desejaveis.includes(c);
    b.className = 'harmIntervalo ' + (des ? 'desejavel' : 'indesejavel');
    b.innerHTML = `<b>${c}</b><span>${NOMES_CLASSES[c]}</span>`;
    b.title = `${c} semitons (${NOMES_CLASSES[c]}): ${des ? 'desejável' : 'não desejável'}`;
    b.onclick = (ev) => {
      ev.stopPropagation();
      alterarHarmonico(r, hh => {
        hh.desejaveis = des ? hh.desejaveis.filter(x => x !== c)
                            : [...hh.desejaveis, c].sort((x, y) => x - y);
      });
    };
    grade.appendChild(b);
  }
  det.appendChild(grade);

  const tol = document.createElement('div'); tol.className = 'harmLinhaNum';
  const campoNum = (rotulo, chave, min, max, titulo) => {
    const l = document.createElement('label'); l.title = titulo;
    l.append(rotulo + ' ');
    const n = document.createElement('input');
    n.type = 'number'; n.min = min; n.max = max; n.step = 1; n.value = h[chave];
    n.onchange = () => alterarHarmonico(r, hh => {
      hh[chave] = Math.max(min, Math.min(max, Math.round(+n.value || 0)));
    });
    l.appendChild(n);
    return l;
  };
  tol.appendChild(campoNum('microtom ±¢', 'toleranciaCents', 0, 50,
    'Desvio máximo (cents) para arredondar ao semitom; acima disso o intervalo é indefinido'));
  tol.appendChild(campoNum('simultâneo ms', 'toleranciaAtaqueMs', 0, 200,
    'Diferença máxima entre ataques para serem considerados simultâneos'));
  det.appendChild(tol);

  const caixa = (rotulo, marcado, onChange, titulo) => {
    const l = document.createElement('label'); l.className = 'harmCheck';
    if (titulo) l.title = titulo;
    const c = document.createElement('input'); c.type = 'checkbox'; c.checked = marcado;
    c.onchange = () => onChange(c.checked);
    l.append(c, ' ' + rotulo);
    return l;
  };

  if (h.modo === 'tratadas') {
    const grupos = [
      ['D', 'Tempo fraco (dependente ataca sobre nota da referência)'],
      ['S', 'Acentuadas (ataques simultâneos)'],
      ['R', 'Ligadura (referência ataca sobre nota da dependente)'],
    ];
    for (const [tipo, txt] of grupos) {
      const tt = document.createElement('div'); tt.className = 'harmTitulo'; tt.textContent = txt;
      det.appendChild(tt);
      const box = document.createElement('div'); box.className = 'harmChecks';
      for (const t of TRATAMENTOS_HARMONICOS.filter(x => x.tipo === tipo)) {
        box.appendChild(caixa(t.nome, !!h.tratamentos[t.id],
          v => alterarHarmonico(r, hh => { hh.tratamentos = { ...hh.tratamentos, [t.id]: v }; })));
      }
      det.appendChild(box);
    }
  }

  const tx = document.createElement('div'); tx.className = 'harmTitulo';
  tx.textContent = 'Restrições extras (valem em qualquer modo)';
  det.appendChild(tx);
  const boxX = document.createElement('div'); boxX.className = 'harmChecks';
  boxX.appendChild(caixa('5ªs/8ªs paralelas', h.paralelas,
    v => alterarHarmonico(r, hh => { hh.paralelas = v; }),
    'Proíbe chegar a uma 5ª ou 8ª/uníssono vindo da mesma classe, com as duas vozes em movimento'));
  boxX.appendChild(caixa('5ªs/8ªs ocultas', h.ocultas,
    v => alterarHarmonico(r, hh => { hh.ocultas = v; }),
    'Proíbe chegar a uma 5ª ou 8ª por movimento direto com a voz superior saltando'));
  boxX.appendChild(caixa('cruzamento de vozes', h.cruzamento,
    v => alterarHarmonico(r, hh => { hh.cruzamento = v; }),
    'Mantém a dependente do mesmo lado (acima/abaixo) da referência'));
  det.appendChild(boxX);

  li.appendChild(det);
}

function atualizarLegenda() {
  const div = document.getElementById('legendaItens');
  div.innerHTML = '';
  const vistos = new Set();
  for (const cam of estado.projeto.camadas) {
    const chave = cam.tipoObjeto + '|' + (cam.timbre && cam.timbre.tipo);
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    const item = document.createElement('div');
    item.className = 'item';
    item.innerHTML = `<span class="amostra" style="background:${cam.cor};opacity:.5"></span>
      <span>${cam.tipoObjeto} + ${(cam.timbre && cam.timbre.tipo) || '?'}</span>`;
    div.appendChild(item);
  }
}

/** Mensagem no canto superior direito. Volta a "pronto" depois de 2,5 s,
 *  exceto as de andamento (fixa = true), que ficam até a próxima mensagem. */
function setStatus(txt, fixa = false) {
  const el = document.getElementById('statusInfo');
  if (el) el.textContent = txt;
  clearTimeout(setStatus._t);
  if (!fixa) setStatus._t = setTimeout(() => { if (el) el.textContent = 'pronto'; }, 2500);
}

export function salvarAgora() { salvarAutosave(); }
export function getCanvas() { return canvas; }