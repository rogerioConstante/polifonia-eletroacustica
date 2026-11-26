# Polifonia Eletroacústica

Editor para compor e ouvir **texturas polifônicas eletroacústicas** em
camadas. Cada camada é desenhada como um polígono no plano tempo × altura e
preenchida com eventos sonoros gerados a partir de regras de ritmo,
densidade, altura e timbre; relações entre camadas permitem coordenar ritmo,
direção e intervalos.

**Criado por Rogério Tavares Constante.**

### ▶ [Abrir o editor no navegador](https://rogerioconstante.github.io/polifonia-eletroacustica/)

Funciona em navegadores modernos, sem instalação.

📖 [Manual do Usuário](https://rogerioconstante.github.io/polifonia-eletroacustica/Manual_PolifoniaEletroacustica.html)
(também acessível pelo link **Manual** no topo do painel do editor).

## Funcionalidades

- **Tipos de objeto:** notas pontuais, glissandos/trajetórias, massa sonora
  e espectro esculpido.
- **Ritmo:** pulso, andamento, densidade, padrão rítmico cíclico (1 = ataque,
  0 = pausa), duração e aleatoriedade.
- **Altura:** livre, por semitons, por conjunto de classes de altura ou por
  série; notação por nome (C3 = dó central, `C#3`, `mib4`), MIDI ou Hz.
- **Timbre:** senoidal, aditiva, FM, granular, ruído filtrado ou arquivos de
  áudio da pasta `audios/`; envelope ADSR.
- **Relações entre camadas** (ritmo, direção, intervalar e harmônica),
  mudo/solo (camadas mudas ficam visíveis em cinza) e reprodução só das
  camadas selecionadas (**▶ Seleção**).
- **Faixas de automação** (1 a 6 por camada): cada faixa escolhe o parâmetro
  que o contorno desenhado controla ao longo do tempo:
  - gerais: dinâmica, pan, reverb, filtros passa-baixa e passa-alta e Q
    dos filtros;
  - de timbre:
    - FM: razão (com ímã opcional para razões simples p/q) e índice;
    - aditiva: nº de harmônicos e inclinação;
    - granular: duração, densidade, sobreposição, velocidade e
      aleatoriedade dos grãos;
    - ruído filtrado: Q;
    - no espectro esculpido: também a fundamental / o centro do
      espectro.

  Sem curva, vale o valor do painel. No ⚙ de cada faixa: escala mín./máx.,
  **liga/desliga da curva** (desligada, fica guardada mas o som usa o
  valor do painel) e apagar curva.
- **Projetos** salvos e abertos em JSON (com salvamento automático no
  navegador) e **exportação em WAV** (16/24 bits, 44,1/48 kHz), da composição
  inteira ou das camadas selecionadas.
- **Relação harmônica** entre camadas de notas, em quatro modos (livre,
  ataques simultâneos desejáveis, dissonâncias tratadas, tudo consonante),
  com tabela de intervalos desejáveis, os tratamentos de dissonância do
  contraponto (nota de passagem, bordadura, cambiata, suspensão, apojatura,
  escapada, antecipação etc.) e controle opcional de 5ªs/8ªs paralelas e
  ocultas e de cruzamento de vozes.
- Desfazer/refazer e atalhos de teclado (`V`, `P`, `Del`, `Ctrl+D`, `Ctrl+Z`,
  `Ctrl+S`, `Ctrl+E`…).

## Usar no próprio computador

1. Baixe o repositório (**Code ▸ Download ZIP**) e descompacte.
2. Rode o servidor local na pasta (os módulos JavaScript e os arquivos de
   áudio exigem HTTP):
   - **Linux/macOS:** `./iniciar-servidor.sh` (abre o navegador sozinho;
     `./parar-servidor.sh` encerra);
   - **qualquer sistema com Python 3:** `python3 servidor-sem-cache.py` e abra
     <http://localhost:8880/>.

### Usar suas próprias amostras

Coloque arquivos de áudio (`.wav`, `.flac`, `.mp3`, `.ogg`…) na pasta
`audios/` e clique em **↻** no editor. Com o servidor local a lista é lida
automaticamente; para o site publicado, inclua também o nome do arquivo em
[`audios/lista.json`](audios/lista.json).

## Créditos e licenças

Código: © 2026 Rogério Tavares Constante, licença [GPL-3.0](LICENSE).
Amostras de áudio: ver [CREDITOS.md](CREDITOS.md).

## Veja também

- [Stretto Fuga — Calculadora de Intervalos](https://rogerioconstante.github.io/stretto-fuga/)
- [Exercícios de Tratamentos de Dissonância](https://rogerioconstante.github.io/tratamentos-de-dissonancia/)
- [Ditado de Movimento das Vozes](https://rogerioconstante.github.io/ditado-movimento-de-vozes/)
  e [Ditado de Intervalos](https://rogerioconstante.github.io/ditado-intervalos/)

## Autor

Prof. Rogério Tavares Constante (UFRJ). Desenvolvido no âmbito do projeto
*Polifonia: o contraponto latino-americano*.

Sugestões e relatos de problemas são bem-vindos na aba **Issues**.
