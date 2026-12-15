import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, CalendarCheck2, Check, ChevronDown, ChevronUp, FolderInput,
  ListPlus, Moon, RefreshCw, Sun, Target, Trash2, User, X,
} from 'lucide-react';
import * as bindings from '../../wailsjs/go/main/App';
import type { main } from '../../wailsjs/go/models';

// MapaPlanejamento: o quadro do app como MAPA MENTAL de planejamento —
// nó central → ramos por assunto → cards do 360 como folhas. EDITÁVEL:
// seleção múltipla com ações em massa (contato hoje, mover de ramo, tarefa
// para vários) e arrastar card entre ramos. Camada POR CIMA do CRM 360
// (só leitura lá). Dados via API do site (nuvem é a fonte da verdade).

const hojeISO = () => new Date().toISOString().slice(0, 10);

const CENTRO_W = 180;
const ASSUNTO_W = 170;
const CARD_W = 300;
const X_ASSUNTO = 250;
const X_CARD = 480;
const LINHA_H = 58;
const RAMO_GAP = 26;

function dataCurta(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

function corAssunto(assunto: string) {
  switch (assunto) {
    case 'cobrança': return 'border-red-400/40 bg-red-500/20 text-red-100';
    case 'cancelamento': return 'border-orange-400/40 bg-orange-500/20 text-orange-100';
    case 'upgrade': return 'border-emerald-400/40 bg-emerald-500/20 text-emerald-100';
    case 'visita': return 'border-sky-400/40 bg-sky-500/20 text-sky-100';
    case 'acordo': case 'negociação': return 'border-violet-400/40 bg-violet-500/20 text-violet-100';
    case 'fidelidade': return 'border-pink-400/40 bg-pink-500/20 text-pink-100';
    default: return 'border-white/20 bg-white/10 text-slate-200';
  }
}

type Item = main.ItemPlanejamento;
type Tarefa = main.TarefaContato;
type Obs = main.ObservacaoPlanejamento;

export default function MapaPlanejamento(props: { onToast?: (msg: string) => void }) {
  const [itens, setItens] = useState<Item[] | null>(null);
  const [tarefas, setTarefas] = useState<Tarefa[]>([]);
  const [erro, setErro] = useState('');
  const [importando, setImportando] = useState(false);
  const [selecionado, setSelecionado] = useState<number | null>(null);
  const [selecionados, setSelecionados] = useState<number[]>([]);
  const [previaModal, setPreviaModal] = useState(false);
  const [previa, setPrevia] = useState<main.CandidatoImportPlanejamento[] | null>(null);
  const [previaMarcados, setPreviaMarcados] = useState<Set<string>>(new Set());
  const [previaCarregando, setPreviaCarregando] = useState(false);
  const [consultorFiltro, setConsultorFiltro] = useState('');
  const [focoAberto, setFocoAberto] = useState(true);
  const [arrastando, setArrastando] = useState<number | null>(null);
  const [ramoAlvo, setRamoAlvo] = useState<string | null>(null);
  const [emMassa, setEmMassa] = useState(false);
  const [moverModal, setMoverModal] = useState(false);
  const [novoAssunto, setNovoAssunto] = useState('');
  const [tarefaModal, setTarefaModal] = useState(false);
  const [tarefaTexto, setTarefaTexto] = useState('');
  const [tarefaPrazo, setTarefaPrazo] = useState('');
  const lembreteExibido = useRef('');

  const carregar = () => {
    setErro('');
    Promise.all([bindings.PlanejamentoListar(), bindings.PlanejamentoTarefas()])
      .then(([i, t]) => {
        setItens(i ?? []);
        setTarefas(t ?? []);
      })
      .catch((e) => setErro(String(e)));
  };

  useEffect(carregar, []);

  const consultores = useMemo(() => {
    const set = new Set<string>();
    for (const it of itens ?? []) if (it.responsavel) set.add(it.responsavel);
    return [...set].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [itens]);

  const assuntos = useMemo(() => {
    const mapa = new Map<string, Item[]>();
    for (const it of itens ?? []) {
      if (consultorFiltro && (it.responsavel ?? '') !== consultorFiltro) continue;
      const lista = mapa.get(it.assunto) || [];
      lista.push(it);
      mapa.set(it.assunto, lista);
    }
    return [...mapa.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([nome, cards]) => ({ nome, cards }));
  }, [itens, consultorFiltro]);

  // Foco do dia: quem tem tarefa vencida sobe sozinho na fila (as funções
  // tarefasDo/vencidasDo são declaradas mais abaixo — hoisting de função
  // não se aplica a const, por isso o cálculo inline aqui).
  const foco = useMemo(() => {
    const venc = (id: number) =>
      (tarefas ?? []).filter((t) => t.item_id === id && !t.concluida && t.prazo && t.prazo < hojeISO()).length;
    const doFiltro = (itens ?? []).filter(
      (i) => i.foco_hoje && (!consultorFiltro || (i.responsavel ?? '') === consultorFiltro),
    );
    return doFiltro.sort((a, b) => {
      const va = venc(a.id) > 0 ? 0 : 1;
      const vb = venc(b.id) > 0 ? 0 : 1;
      if (va !== vb) return va - vb;
      if (a.ordem !== b.ordem) return a.ordem - b.ordem;
      return a.id - b.id;
    });
  }, [itens, tarefas, consultorFiltro]);

  // Lembrete de tarefas vencendo (avisa na carga e a cada 5 min).
  useEffect(() => {
    const checar = () => {
      const doDia = (tarefas ?? []).filter((t) => !t.concluida && t.prazo && t.prazo <= hojeISO());
      const chave = doDia.map((t) => t.id).sort().join(',');
      if (doDia.length > 0 && chave !== lembreteExibido.current) {
        lembreteExibido.current = chave;
        const nomes = doDia.slice(0, 3).map((t) => {
          const it = (itens ?? []).find((i) => i.id === t.item_id);
          return it ? it.nome_cliente.split(' ')[0] : '?';
        });
        props.onToast?.(`⏰ ${doDia.length} tarefa(s) vencendo hoje/vencida(s) — ${nomes.join(', ')}${doDia.length > 3 ? '…' : ''}`);
      }
    };
    checar();
    const t = setInterval(checar, 5 * 60 * 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tarefas, itens]);
  const itemSelecionado = (itens ?? []).find((i) => i.id === selecionado) ?? null;

  const layout = useMemo(() => {
    let y = 20;
    const ramos = assuntos.map((a) => {
      const cards = a.cards.map((c) => {
        const pos = { item: c, y };
        y += LINHA_H;
        return pos;
      });
      const centro = cards.length > 0 ? (cards[0].y + cards[cards.length - 1].y) / 2 : y;
      y += RAMO_GAP;
      return { assunto: a.nome, cards, centro };
    });
    return { ramos, altura: Math.max(y, 240) };
  }, [assuntos]);

  const centroY = layout.altura / 2;
  const largura = X_CARD + CARD_W + 40;
  const bordaCentro = X_ASSUNTO - 70;

  const chaveCandidato = (c: { ticket_360_id?: string; negociacao_360_id?: string }) =>
    c.ticket_360_id ? 'tk:' + c.ticket_360_id : 'crm:' + c.negociacao_360_id;

  async function importar() {
    if (importando) return;
    setPreviaModal(true);
    setPreviaCarregando(true);
    setPrevia(null);
    try {
      const c = await bindings.PlanejamentoImportarPrevia();
      setPrevia(c ?? []);
      setPreviaMarcados(new Set((c ?? []).filter((x) => x.novo).map(chaveCandidato)));
    } catch (e) {
      setErro(String(e));
      setPreviaModal(false);
    } finally {
      setPreviaCarregando(false);
    }
  }

  async function importarSelecionados() {
    if (!previa) return;
    const escolhidos = previa.filter((c) => previaMarcados.has(chaveCandidato(c)));
    if (escolhidos.length === 0) return;
    setImportando(true);
    try {
      const r = await bindings.PlanejamentoImportarLote(
        escolhidos.map((c) => ({
          ticket_360_id: c.ticket_360_id ?? '',
          negociacao_360_id: c.negociacao_360_id ?? '',
          nome_cliente: c.nome_cliente,
          assunto: c.assunto,
          responsavel: c.responsavel ?? '',
        })),
      );
      props.onToast?.(`Importado: ${r.importados} novo(s) de ${r.lidos} escolhido(s)`);
      setPreviaModal(false);
      carregar();
    } catch (e) {
      setErro(String(e));
    } finally {
      setImportando(false);
    }
  }

  // Foco do dia: sobe/desce na fila (troca a ordem entre os dois).
  async function moverFoco(item: Item, dir: -1 | 1) {
    const idx = foco.findIndex((f) => f.id === item.id);
    const outro = foco[idx + dir];
    if (!outro) return;
    try {
      await bindings.PlanejamentoAlterarItem(item.id, 'ordem', String(outro.ordem));
      await bindings.PlanejamentoAlterarItem(outro.id, 'ordem', String(item.ordem));
      setItens((atual) =>
        (atual ?? []).map((i) => (i.id === item.id ? { ...i, ordem: outro.ordem } : i.id === outro.id ? { ...i, ordem: item.ordem } : i)),
      );
    } catch (e) {
      setErro(String(e));
    }
  }

  // ---------- Ações em massa ----------

  async function lote(texto: string, fn: (it: Item) => Promise<void>) {
    const alvos = (itens ?? []).filter((i) => selecionados.includes(i.id));
    if (alvos.length === 0) return;
    setEmMassa(true);
    let ok = 0;
    for (const it of alvos) {
      try {
        await fn(it);
        ok++;
      } catch (e) {
        setErro(String(e));
      }
    }
    setEmMassa(false);
    props.onToast?.(`${texto}: ${ok}/${alvos.length} card(s)`);
    if (ok > 0 && (texto.startsWith('Movido') || texto.startsWith('Concluído') || texto.startsWith('Descartado'))) {
      setSelecionados([]);
      carregar();
    }
  }

  function moverSelecionadosPraRamo(ramo: string) {
    const itensAlvo = (itens ?? []).filter((i) => selecionados.includes(i.id) && i.assunto !== ramo);
    if (itensAlvo.length === 0) return;
    void lote(`Movido p/ "${ramo}"`, async (it) => {
      if (!itensAlvo.find((x) => x.id === it.id)) return;
      await bindings.PlanejamentoAlterarItem(it.id, 'assunto', ramo);
      setItens((atual) => (atual ?? []).map((i) => (i.id === it.id ? { ...i, assunto: ramo } : i)));
    });
  }

  function soltarNoRamo(ramo: string) {
    setRamoAlvo(null);
    const idArrastado = arrastando;
    setArrastando(null);
    const alvos = idArrastado !== null ? [idArrastado] : [];
    for (const id of selecionados) if (!alvos.includes(id)) alvos.push(id);
    setSelecionados(alvos);
    moverSelecionadosPraRamo(ramo);
  }

  // ---------- Atalhos de teclado ----------

  const onTecla = useCallback(
    (e: KeyboardEvent) => {
      const alvo = e.target as HTMLElement | null;
      if (alvo && /^(INPUT|TEXTAREA|SELECT)$/.test(alvo.tagName)) return;
      if (previaModal || moverModal || tarefaModal) return;
      if (e.key === 'Escape') {
        setSelecionados([]);
        setSelecionado(null);
        return;
      }
      if (e.key === 's' || e.key === 'S') {
        setSelecionados((itens ?? []).map((i) => i.id));
        props.onToast?.(`${(itens ?? []).length} card(s) selecionados`);
        return;
      }
      if (e.key === 'f' || e.key === 'F') {
        if (selecionados.length !== 1) return;
        const it = (itens ?? []).find((i) => i.id === selecionados[0]);
        if (it) void alterar(it, 'foco_hoje', it.foco_hoje ? 'nao' : 'sim');
        return;
      }
      if (e.key === ' ') {
        e.preventDefault();
        if (selecionados.length > 0) setSelecionado(selecionados[0]);
        return;
      }
      const n = parseInt(e.key, 10);
      if (!isNaN(n) && n >= 1 && n <= 9 && selecionados.length > 0) {
        const ramo = assuntos[n - 1];
        if (ramo) moverSelecionadosPraRamo(ramo.nome);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [itens, selecionados, assuntos, previaModal, moverModal, tarefaModal],
  );

  useEffect(() => {
    window.addEventListener('keydown', onTecla);
    return () => window.removeEventListener('keydown', onTecla);
  }, [onTecla]);

  async function alterar(item: Item, campo: string, valor: string) {
    try {
      await bindings.PlanejamentoAlterarItem(item.id, campo, valor);
      setItens((atual) =>
        (atual ?? []).map((i) => (i.id === item.id ? { ...i, [campo]: campo === 'foco_hoje' ? valor === 'sim' : valor } : i)),
      );
    } catch (e) {
      setErro(String(e));
    }
  }

  async function criarTarefa(item: Item, texto: string, prazo?: string) {
    const t = await bindings.PlanejamentoTarefaCriar(item.id, texto, prazo ?? '');
    setTarefas((atual) => [...(atual ?? []), t]);
  }

  async function concluirTarefa(t: Tarefa) {
    await bindings.PlanejamentoTarefaConcluir(t.id, true);
    setTarefas((atual) => (atual ?? []).filter((x) => x.id !== t.id));
    props.onToast?.('Tarefa concluída ✓');
  }

  async function apagarTarefa(t: Tarefa) {
    await bindings.PlanejamentoTarefaApagar(t.id);
    setTarefas((atual) => (atual ?? []).filter((x) => x.id !== t.id));
  }

  const curva = (x1: number, y1: number, x2: number, y2: number) =>
    `M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}`;

  const tarefasDo = (id: number) => (tarefas ?? []).filter((t) => t.item_id === id && !t.concluida);
  const vencidasDo = (id: number) => tarefasDo(id).filter((t) => t.prazo && t.prazo < hojeISO()).length;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex items-center gap-2 px-1 pb-2">
        <p className="text-[11px] text-slate-400 dark:text-slate-400 mr-auto">
          Marque os cards pra ações em massa, arraste entre ramos. Atalhos: <b>S</b> seleciona · <b>F</b> foco · <b>1–9</b> move · <b>Espaço</b> abre · <b>Esc</b> limpa.
        </p>
        {consultores.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 mr-1">
            <button
              className={`text-[10px] rounded-lg px-2 py-0.5 border ${consultorFiltro === '' ? 'border-sky-300/40 bg-sky-500/25 text-sky-100' : 'bg-white/10 hover:bg-white/20 text-slate-200 border-white/10'}`}
              onClick={() => setConsultorFiltro('')}
            >
              Todos
            </button>
            {consultores.map((c) => (
              <button
                key={c}
                className={`text-[10px] rounded-lg px-2 py-0.5 border max-w-[10rem] truncate ${consultorFiltro === c ? 'border-sky-300/40 bg-sky-500/25 text-sky-100' : 'bg-white/10 hover:bg-white/20 text-slate-200 border-white/10'}`}
                onClick={() => setConsultorFiltro(consultorFiltro === c ? '' : c)}
                title={c}
              >
                👤 {c}
              </button>
            ))}
          </div>
        )}
        <button
          className="text-xs rounded-lg px-2.5 py-1.5 bg-white/70 hover:bg-white text-indigo-700 border border-white/70 shadow-sm dark:bg-white/10 dark:hover:bg-white/20 dark:text-indigo-200 dark:border-white/10 disabled:opacity-60"
          onClick={() => void importar()}
          disabled={importando}
        >
          {importando ? '⏳ carregando…' : (<><RefreshCw size={13} className="inline mr-1" /> Importar do 360 (seletivo)</>)}
        </button>
      </div>

      {erro && (
        <div className="rounded-2xl bg-red-500/15 border border-red-400/30 text-red-100 text-sm px-3 py-2 mb-2 flex items-center gap-3">
          <span className="flex-1">{erro}</span>
          <button className="rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-xs" onClick={carregar}>Tentar de novo</button>
        </div>
      )}

      {foco.length > 0 && focoAberto && (
        <div className="glass-panel rounded-2xl px-3 py-2 mb-2">
          <div className="flex items-center gap-2">
            <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-wide mr-auto">
              <Sun size={12} className="inline mr-1" /> Foco do dia ({foco.length}) — ↑↓ muda a ordem
            </h2>
            <button className="text-[10px] rounded-lg px-2 py-0.5 bg-white/10 hover:bg-white/20 text-slate-200" onClick={() => setFocoAberto(false)}>ocultar</button>
          </div>
          <ol className="mt-1 flex flex-col gap-0.5">
            {foco.map((it, idx) => {
              const venc = vencidasDo(it.id);
              return (
                <li key={it.id} className="flex items-center gap-2 text-xs">
                  <span className={`w-5 text-center text-[10px] rounded-full ${idx === 0 ? 'bg-amber-400/30 text-amber-100' : 'bg-white/10 text-slate-400'}`}>
                    {idx + 1}
                  </span>
                  <button className="truncate flex-1 text-left text-white hover:underline" onClick={() => setSelecionado(it.id)}>
                    {it.nome_cliente}
                  </button>
                  {venc > 0 && <span className="text-[10px] text-red-300">⚠ vencida(s)</span>}
                  <button className="text-slate-400 hover:text-white px-0.5" title="Subir" onClick={() => void moverFoco(it, -1)}><ChevronUp size={12} /></button>
                  <button className="text-slate-400 hover:text-white px-0.5" title="Descer" onClick={() => void moverFoco(it, 1)}><ChevronDown size={12} /></button>
                  <button className="text-slate-400 hover:text-white px-0.5" title="Tirar do foco" onClick={() => void alterar(it, 'foco_hoje', 'nao')}><X size={12} /></button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {!focoAberto && foco.length > 0 && (
        <button className="mb-2 self-start text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10" onClick={() => setFocoAberto(true)}>
          <Sun size={12} className="inline mr-1" /> Foco do dia ({foco.length})
        </button>
      )}

      <div className="flex-1 min-h-0 overflow-auto rounded-2xl border border-white/10 bg-black/10">
        {itens === null ? (
          <div className="px-3 py-3 text-xs text-slate-400">carregando…</div>
        ) : itens.length === 0 ? (
          <div className="px-3 py-3 text-xs text-slate-400">
            Nada no planejamento ainda — clique em <b>Importar do 360</b> pra trazer os tickets abertos e os cards do CRM (o 360 é lido, nada é alterado lá).
          </div>
        ) : (
          <div className="relative" style={{ width: largura, height: layout.altura, minWidth: '100%' }}>
            <svg className="absolute inset-0 pointer-events-none" width={largura} height={layout.altura} aria-hidden>
              <path d={curva(bordaCentro, centroY, X_ASSUNTO, centroY)} stroke="rgba(255,255,255,0.35)" strokeWidth={2} fill="none" />
              {layout.ramos.map((r) => (
                <g key={r.assunto}>
                  <path d={curva(bordaCentro, centroY, X_ASSUNTO, r.centro)} stroke="rgba(148,163,184,0.45)" strokeWidth={1.5} fill="none" />
                  {r.cards.map((c) => (
                    <path
                      key={c.item.id}
                      d={curva(X_ASSUNTO + ASSUNTO_W, r.centro, X_CARD, c.y)}
                      stroke={c.item.foco_hoje ? 'rgba(251,191,36,0.55)' : 'rgba(148,163,184,0.3)'}
                      strokeWidth={c.item.foco_hoje ? 2 : 1}
                      fill="none"
                    />
                  ))}
                </g>
              ))}
            </svg>

            <div
              className="absolute glass-panel rounded-2xl border-2 border-white/30 flex flex-col items-center justify-center text-center px-2"
              style={{ left: 20, top: centroY - 52, width: CENTRO_W, height: 104 }}
            >
              <CalendarCheck2 size={22} className="text-white" />
              <span className="text-sm font-semibold text-white mt-1 leading-tight">Meu planejamento</span>
              <span className="text-[10px] text-slate-400 mt-0.5">{itens.length} card(s)</span>
              {foco.length > 0 && (
                <span className="text-[10px] mt-1 px-2 py-0.5 rounded-full border border-amber-300/40 bg-amber-400/20 text-amber-100">
                  ☀️ {foco.length} no foco hoje
                </span>
              )}
            </div>

            {layout.ramos.map((r) => (
              <div key={r.assunto}>
                <div
                  onDragOver={(e) => { e.preventDefault(); setRamoAlvo(r.assunto); }}
                  onDragLeave={() => setRamoAlvo((atual) => (atual === r.assunto ? null : atual))}
                  onDrop={() => soltarNoRamo(r.assunto)}
                  className={`absolute rounded-full border text-[11px] px-3 py-1.5 font-medium flex items-center gap-1.5 transition-all ${corAssunto(r.assunto)} ${
                    ramoAlvo === r.assunto ? 'ring-2 ring-white/70 scale-105' : ''
                  }`}
                  style={{ left: X_ASSUNTO, top: r.centro - 15, width: ASSUNTO_W }}
                  title={`Solte um card aqui pra mover para "${r.assunto}"`}
                >
                  <span className="truncate">{r.assunto}</span>
                  <span className="ml-auto text-[10px] opacity-80">{r.cards.length}</span>
                </div>
                {r.cards.map((c) => {
                  const pend = tarefasDo(c.item.id).length;
                  const venc = vencidasDo(c.item.id);
                  const ativo = selecionado === c.item.id;
                  const marcado = selecionados.includes(c.item.id);
                  return (
                    <div
                      key={c.item.id}
                      className={`absolute glass-panel rounded-xl text-left px-2.5 py-1.5 transition-all hover:border-white/40 ${
                        ativo ? '!border-white/70 shadow-lg' : c.item.foco_hoje ? '!border-amber-300/50' : ''
                      } ${marcado ? '!border-sky-300/70 !bg-sky-500/15' : ''}`}
                      style={{ left: X_CARD, top: c.y - 21, width: CARD_W, cursor: 'grab' }}
                      draggable
                      onDragStart={() => setArrastando(c.item.id)}
                      onDragEnd={() => { setArrastando(null); setRamoAlvo(null); }}
                    >
                      <div className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={marcado}
                          onChange={() =>
                            setSelecionados((atual) => (marcado ? atual.filter((x) => x !== c.item.id) : [...atual, c.item.id]))
                          }
                          onClick={(e) => e.stopPropagation()}
                          className="shrink-0"
                          aria-label={`selecionar ${c.item.nome_cliente}`}
                        />
                        <button
                          className="text-xs text-white truncate flex-1 text-left"
                          onClick={() => setSelecionado(c.item.id)}
                          title="Abrir detalhe (foco, tarefas, observações)"
                        >
                          {c.item.nome_cliente}
                        </button>
                        {c.item.foco_hoje && <span title="No foco de hoje"><Target size={12} className="text-amber-300" /></span>}
                      </div>
                      <div className="flex items-center gap-2 mt-0.5 text-[10px] text-slate-400 pl-5">
                        {pend > 0 && <span>{pend} tarefa(s)</span>}
                        {venc > 0 && <span className="text-red-300 inline-flex items-center gap-0.5"><AlertTriangle size={11} /> {venc} vencida(s)</span>}
                        {pend === 0 && venc === 0 && <span>sem tarefas</span>}
                        <span className="ml-auto">ver detalhe ›</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Barra de ações em massa */}
      {selecionados.length > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 glass-panel rounded-2xl shadow-2xl border border-white/20 px-3 py-2 flex flex-wrap items-center gap-1.5 max-w-[95vw]">
          <span className="text-xs font-semibold text-white mr-1">{selecionados.length} selecionado(s)</span>
          <button
            className="text-[11px] rounded-lg px-2 py-1 border border-amber-300/40 bg-amber-400/25 text-amber-100 disabled:opacity-60"
            disabled={emMassa}
            onClick={() => void lote('Contato hoje', async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'foco_hoje', 'sim'); setItens((a) => (a ?? []).map((x) => (x.id === it.id ? { ...x, foco_hoje: true } : x))); })}
          >
            <Sun size={13} /> Vou fazer contato hoje
          </button>
          <button
            className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10 disabled:opacity-60"
            disabled={emMassa}
            onClick={() => void lote('Fora do foco', async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'foco_hoje', 'nao'); setItens((a) => (a ?? []).map((x) => (x.id === it.id ? { ...x, foco_hoje: false } : x))); })}
          >
            <Moon size={13} /> Tirar do foco
          </button>
          <button className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10 disabled:opacity-60" disabled={emMassa} onClick={() => { setNovoAssunto(''); setMoverModal(true); }}>
            <FolderInput size={13} /> Mover de assunto
          </button>
          <button className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10 disabled:opacity-60" disabled={emMassa} onClick={() => { setTarefaTexto(''); setTarefaPrazo(''); setTarefaModal(true); }}>
            <ListPlus size={13} /> Tarefa para todos
          </button>
          <button
            className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10 disabled:opacity-60"
            disabled={emMassa}
            onClick={() => void lote('Concluído', async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'status', 'concluido'); })}
          >
            <Check size={13} /> Concluir
          </button>
          <button
            className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10 disabled:opacity-60"
            disabled={emMassa}
            onClick={() => void lote('Descartado', async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'status', 'descartado'); })}
          >
            <X size={13} /> Descartar
          </button>
          <button className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10" onClick={() => setSelecionados([])}>limpar</button>
        </div>
      )}

      {/* Modal: mover de assunto em massa */}
      {moverModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setMoverModal(false)}>
          <div className="glass-panel rounded-2xl border border-white/20 shadow-2xl p-4 w-[22rem]" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-semibold text-white mb-2">Mover {selecionados.length} card(s) para…</h3>
            <input
              className="w-full rounded-lg border border-white/15 bg-white/5 px-2 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
              placeholder="novo assunto (ex.: contato hoje, cobrança…)"
              value={novoAssunto}
              onChange={(e) => setNovoAssunto(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && novoAssunto.trim()) { setMoverModal(false); const alvo = novoAssunto.trim(); void lote(`Movido p/ "${alvo}"`, async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'assunto', alvo); setItens((a) => (a ?? []).map((x) => (x.id === it.id ? { ...x, assunto: alvo } : x))); }); } }}
              autoFocus
            />
            <div className="flex flex-wrap gap-1 mt-2">
              {assuntos.slice(0, 8).map((a) => (
                <button key={a.nome} className="text-[10px] rounded-lg px-2 py-0.5 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10" onClick={() => setNovoAssunto(a.nome)}>{a.nome}</button>
              ))}
            </div>
            <div className="flex justify-end gap-1.5 mt-3">
              <button className="text-xs rounded-lg px-3 py-1.5 bg-white/10 hover:bg-white/20 text-slate-200" onClick={() => setMoverModal(false)}>Cancelar</button>
              <button
                className="text-xs rounded-lg px-3 py-1.5 border border-sky-300/40 bg-sky-500/25 text-sky-100 disabled:opacity-60"
                disabled={!novoAssunto.trim() || emMassa}
                onClick={() => { setMoverModal(false); const alvo = novoAssunto.trim(); void lote(`Movido p/ "${alvo}"`, async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'assunto', alvo); setItens((a) => (a ?? []).map((x) => (x.id === it.id ? { ...x, assunto: alvo } : x))); }); }}
              >
                <Check size={13} className="inline mr-1" /> Mover
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: tarefa para vários */}
      {tarefaModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setTarefaModal(false)}>
          <div className="glass-panel rounded-2xl border border-white/20 shadow-2xl p-4 w-[22rem]" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-semibold text-white mb-2">Criar a mesma tarefa em {selecionados.length} card(s)</h3>
            <input
              className="w-full rounded-lg border border-white/15 bg-white/5 px-2 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
              placeholder="texto da tarefa (ex.: ligar pra confirmar visita)"
              value={tarefaTexto}
              onChange={(e) => setTarefaTexto(e.target.value)}
              autoFocus
            />
            <input type="date" className="rounded-lg border border-white/15 bg-white/5 px-2 py-1.5 text-xs text-slate-100 w-40 mt-2" value={tarefaPrazo} onChange={(e) => setTarefaPrazo(e.target.value)} aria-label="prazo" />
            <div className="flex justify-end gap-1.5 mt-3">
              <button className="text-xs rounded-lg px-3 py-1.5 bg-white/10 hover:bg-white/20 text-slate-200" onClick={() => setTarefaModal(false)}>Cancelar</button>
              <button
                className="text-xs rounded-lg px-3 py-1.5 border border-emerald-300/40 bg-emerald-500/25 text-emerald-100 disabled:opacity-60"
                disabled={!tarefaTexto.trim() || emMassa}
                onClick={() => {
                  setTarefaModal(false);
                  void lote('Tarefa criada', async (it) => {
                    const t = await bindings.PlanejamentoTarefaCriar(it.id, tarefaTexto.trim(), tarefaPrazo || '');
                    setTarefas((atual) => [...(atual ?? []), t]);
                  });
                }}
              >
                <ListPlus size={13} className="inline mr-1" /> Criar em todos
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Barra de ações em massa */}
      {selecionados.length > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 glass-panel rounded-2xl shadow-2xl border border-white/20 px-3 py-2 flex flex-wrap items-center gap-1.5 max-w-[95vw]">
          <span className="text-xs font-semibold text-white mr-1">{selecionados.length} selecionado(s)</span>
          <button
            className="text-[11px] rounded-lg px-2 py-1 border border-amber-300/40 bg-amber-400/25 text-amber-100 disabled:opacity-60"
            disabled={emMassa}
            onClick={() => void lote('Contato hoje', async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'foco_hoje', 'sim'); setItens((a) => (a ?? []).map((x) => (x.id === it.id ? { ...x, foco_hoje: true } : x))); })}
          >
            <Sun size={13} /> Vou fazer contato hoje
          </button>
          <button
            className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10 disabled:opacity-60"
            disabled={emMassa}
            onClick={() => void lote('Fora do foco', async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'foco_hoje', 'nao'); setItens((a) => (a ?? []).map((x) => (x.id === it.id ? { ...x, foco_hoje: false } : x))); })}
          >
            <Moon size={13} /> Tirar do foco
          </button>
          <button className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10 disabled:opacity-60" disabled={emMassa} onClick={() => { setNovoAssunto(''); setMoverModal(true); }}>
            <FolderInput size={13} /> Mover de assunto
          </button>
          <button className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10 disabled:opacity-60" disabled={emMassa} onClick={() => { setTarefaTexto(''); setTarefaPrazo(''); setTarefaModal(true); }}>
            <ListPlus size={13} /> Tarefa para todos
          </button>
          <button
            className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10 disabled:opacity-60"
            disabled={emMassa}
            onClick={() => void lote('Concluído', async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'status', 'concluido'); })}
          >
            <Check size={13} /> Concluir
          </button>
          <button
            className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10 disabled:opacity-60"
            disabled={emMassa}
            onClick={() => void lote('Descartado', async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'status', 'descartado'); })}
          >
            <X size={13} /> Descartar
          </button>
          <button className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10" onClick={() => setSelecionados([])}>limpar</button>
        </div>
      )}

      {/* Modal: mover de assunto em massa */}
      {moverModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setMoverModal(false)}>
          <div className="glass-panel rounded-2xl border border-white/20 shadow-2xl p-4 w-[22rem]" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-semibold text-white mb-2">Mover {selecionados.length} card(s) para…</h3>
            <input
              className="w-full rounded-lg border border-white/15 bg-white/5 px-2 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
              placeholder="novo assunto (ex.: contato hoje, cobrança…)"
              value={novoAssunto}
              onChange={(e) => setNovoAssunto(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && novoAssunto.trim()) { setMoverModal(false); const alvo = novoAssunto.trim(); void lote(`Movido p/ "${alvo}"`, async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'assunto', alvo); setItens((a) => (a ?? []).map((x) => (x.id === it.id ? { ...x, assunto: alvo } : x))); }); } }}
              autoFocus
            />
            <div className="flex flex-wrap gap-1 mt-2">
              {assuntos.slice(0, 8).map((a) => (
                <button key={a.nome} className="text-[10px] rounded-lg px-2 py-0.5 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10" onClick={() => setNovoAssunto(a.nome)}>{a.nome}</button>
              ))}
            </div>
            <div className="flex justify-end gap-1.5 mt-3">
              <button className="text-xs rounded-lg px-3 py-1.5 bg-white/10 hover:bg-white/20 text-slate-200" onClick={() => setMoverModal(false)}>Cancelar</button>
              <button
                className="text-xs rounded-lg px-3 py-1.5 border border-sky-300/40 bg-sky-500/25 text-sky-100 disabled:opacity-60"
                disabled={!novoAssunto.trim() || emMassa}
                onClick={() => { setMoverModal(false); const alvo = novoAssunto.trim(); void lote(`Movido p/ "${alvo}"`, async (it) => { await bindings.PlanejamentoAlterarItem(it.id, 'assunto', alvo); setItens((a) => (a ?? []).map((x) => (x.id === it.id ? { ...x, assunto: alvo } : x))); }); }}
              >
                <Check size={13} className="inline mr-1" /> Mover
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: tarefa para vários */}
      {tarefaModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setTarefaModal(false)}>
          <div className="glass-panel rounded-2xl border border-white/20 shadow-2xl p-4 w-[22rem]" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-semibold text-white mb-2">Criar a mesma tarefa em {selecionados.length} card(s)</h3>
            <input
              className="w-full rounded-lg border border-white/15 bg-white/5 px-2 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
              placeholder="texto da tarefa (ex.: ligar pra confirmar visita)"
              value={tarefaTexto}
              onChange={(e) => setTarefaTexto(e.target.value)}
              autoFocus
            />
            <input type="date" className="rounded-lg border border-white/15 bg-white/5 px-2 py-1.5 text-xs text-slate-100 w-40 mt-2" value={tarefaPrazo} onChange={(e) => setTarefaPrazo(e.target.value)} aria-label="prazo" />
            <div className="flex justify-end gap-1.5 mt-3">
              <button className="text-xs rounded-lg px-3 py-1.5 bg-white/10 hover:bg-white/20 text-slate-200" onClick={() => setTarefaModal(false)}>Cancelar</button>
              <button
                className="text-xs rounded-lg px-3 py-1.5 border border-emerald-300/40 bg-emerald-500/25 text-emerald-100 disabled:opacity-60"
                disabled={!tarefaTexto.trim() || emMassa}
                onClick={() => {
                  setTarefaModal(false);
                  void lote('Tarefa criada', async (it) => {
                    const t = await bindings.PlanejamentoTarefaCriar(it.id, tarefaTexto.trim(), tarefaPrazo || '');
                    setTarefas((atual) => [...(atual ?? []), t]);
                  });
                }}
              >
                <ListPlus size={13} className="inline mr-1" /> Criar em todos
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: importação seletiva */}
      {previaModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setPreviaModal(false)}>
          <div className="glass-panel rounded-2xl border border-white/20 shadow-2xl p-4 w-[30rem] max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-semibold text-white mb-1">Importar do 360 — escolha o que entra</h3>
            <p className="text-[11px] text-slate-400 mb-2">Já vem marcado só o que ainda não está no planejamento.</p>
            {previaCarregando && <div className="text-xs text-slate-400 py-4">lendo o 360 (tickets + CRM)…</div>}
            {!previaCarregando && previa && previa.length === 0 && (
              <div className="text-xs text-slate-400 py-4">Nada novo no 360 agora 🎉</div>
            )}
            {!previaCarregando && previa && previa.length > 0 && (
              <>
                <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-0.5 pr-1">
                  {previa.map((c) => {
                    const chave = chaveCandidato(c);
                    const marcado = previaMarcados.has(chave);
                    return (
                      <label key={chave} className={`flex items-center gap-2 text-xs rounded-lg px-2 py-1 ${marcado ? 'bg-sky-500/10' : ''}`}>
                        <input
                          type="checkbox"
                          checked={marcado}
                          onChange={() =>
                            setPreviaMarcados((atual) => {
                              const novo = new Set(atual);
                              if (marcado) novo.delete(chave);
                              else novo.add(chave);
                              return novo;
                            })
                          }
                        />
                        <span className="truncate flex-1 text-white">{c.nome_cliente}</span>
                        {!c.novo && <span className="text-[10px] text-slate-500">já está</span>}
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-full border ${corAssunto(c.assunto)}`}>{c.assunto}</span>
                        {c.responsavel && <span className="text-[10px] text-slate-400 max-w-[7rem] truncate" title={c.responsavel}><User size={10} className="inline mr-0.5" />{c.responsavel}</span>}
                      </label>
                    );
                  })}
                </div>
                <div className="flex justify-between items-center mt-3">
                  <button
                    className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10"
                    onClick={() => setPreviaMarcados(new Set(previa.filter((c) => c.novo).map(chaveCandidato)))}
                  >
                    marcar só os novos
                  </button>
                  <div className="flex gap-1.5">
                    <button className="text-xs rounded-lg px-3 py-1.5 bg-white/10 hover:bg-white/20 text-slate-200" onClick={() => setPreviaModal(false)}>Cancelar</button>
                    <button
                      className="text-xs rounded-lg px-3 py-1.5 border border-emerald-300/40 bg-emerald-500/25 text-emerald-100 disabled:opacity-60"
                      disabled={previaMarcados.size === 0 || importando}
                      onClick={() => void importarSelecionados()}
                    >
                      Importar {previaMarcados.size} selecionado(s)
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Painel de detalhe */}
      {itemSelecionado && (
        <div className="fixed inset-y-0 right-0 z-40 w-full max-w-sm p-3 pointer-events-none">
          <div className="glass-panel rounded-3xl h-full overflow-y-auto p-4 pointer-events-auto">
            <div className="flex items-center gap-2">
              <span className="font-medium text-white text-sm truncate flex-1">{itemSelecionado.nome_cliente}</span>
              <span className={`text-[10px] px-2 py-0.5 rounded-full border ${corAssunto(itemSelecionado.assunto)}`}>
                {itemSelecionado.assunto}
              </span>
              <button className="text-xs rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20" onClick={() => setSelecionado(null)}><X size={12} /></button>
            </div>
            <div className="flex items-center gap-1.5 mt-2">
              <button
                className={`text-[11px] rounded-lg px-2 py-1 border ${
                  itemSelecionado.foco_hoje
                    ? 'border-amber-300/40 bg-amber-400/25 text-amber-100'
                    : 'bg-white/10 hover:bg-white/20 text-slate-200 border-white/10'
                }`}
                onClick={() => void alterar(itemSelecionado, 'foco_hoje', itemSelecionado.foco_hoje ? 'nao' : 'sim')}
              >
                <Target size={13} /> {itemSelecionado.foco_hoje ? 'no foco de hoje' : 'foco hoje'}
              </button>
              <button
                className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10"
                onClick={() => {
                  void alterar(itemSelecionado, 'status', 'concluido');
                  setSelecionado(null);
                }}
              >
                <Check size={13} /> concluir
              </button>
              <button
                className="text-[11px] rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20 text-slate-200 border border-white/10"
                onClick={() => {
                  void alterar(itemSelecionado, 'status', 'descartado');
                  setSelecionado(null);
                }}
              >
                <X size={13} /> descartar
              </button>
            </div>

            <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide mt-3">Tarefas</h3>
            <div className="flex flex-col gap-1">
              {tarefasDo(itemSelecionado.id).map((t) => (
                <div key={t.id} className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={false} onChange={() => void concluirTarefa(t)} aria-label={`concluir ${t.texto}`} />
                  <span className={`flex-1 ${t.prazo && t.prazo < hojeISO() ? 'text-red-300' : 'text-slate-200'}`}>{t.texto}</span>
                  {t.prazo && (
                    <span className={`text-[10px] ${t.prazo < hojeISO() ? 'text-red-300' : 'text-slate-400'}`}>
                      até {dataCurta(t.prazo + 'T12:00:00')}
                    </span>
                  )}
                  <button className="text-slate-400 hover:text-white px-1" onClick={() => void apagarTarefa(t)} title="Apagar tarefa"><Trash2 size={12} /></button>
                </div>
              ))}
              {vencidasDo(itemSelecionado.id) > 0 && (
                <div className="text-[10px] text-red-300 inline-flex items-center gap-1"><AlertTriangle size={11} /> {vencidasDo(itemSelecionado.id)} tarefa(s) vencida(s)</div>
              )}
              <div className="flex items-center gap-1.5 mt-0.5">
                <TarefaInput onCriar={(texto, prazo) => void criarTarefa(itemSelecionado, texto, prazo)} />
              </div>
            </div>

            <Observacoes itemId={itemSelecionado.id} onErro={setErro} />
            <Historico
              itemId={itemSelecionado.id}
              tarefas={(tarefas ?? []).filter((t) => t.item_id === itemSelecionado.id && t.concluida)}
              onErro={setErro}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function TarefaInput(props: { onCriar: (texto: string, prazo?: string) => void }) {
  const [texto, setTexto] = useState('');
  const [prazo, setPrazo] = useState('');
  const criar = () => {
    if (!texto.trim()) return;
    props.onCriar(texto.trim(), prazo || undefined);
    setTexto('');
    setPrazo('');
  };
  return (
    <>
      <input
        className="flex-1 min-w-0 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500"
        placeholder="nova tarefa (ex.: ligar pra Sueli)"
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') criar(); }}
      />
      <input
        type="date"
        className="rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs text-slate-100 max-w-[9.5rem]"
        value={prazo}
        onChange={(e) => setPrazo(e.target.value)}
        aria-label="prazo"
      />
      <button className="rounded-lg px-2 py-1 text-xs bg-white/10 hover:bg-white/20 text-slate-200" onClick={criar}>+</button>
    </>
  );
}

function Observacoes(props: { itemId: number; onErro: (m: string) => void }) {
  const [obs, setObs] = useState<Obs[] | null>(null);
  const [nova, setNova] = useState('');
  useEffect(() => {
    setObs(null);
    bindings.PlanejamentoObservacoes(props.itemId)
      .then(setObs)
      .catch((e) => { props.onErro(String(e)); setObs([]); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.itemId]);
  const criar = async () => {
    if (!nova.trim()) return;
    try {
      const o = await bindings.PlanejamentoObservacaoCriar(props.itemId, nova.trim());
      setObs((atual) => [o, ...(atual ?? [])]);
      setNova('');
    } catch (e) {
      props.onErro(String(e));
    }
  };
  return (
    <>
      <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide mt-3">Observações</h3>
      <div className="flex flex-col gap-1">
        {(obs ?? []).map((o) => (
          <div key={o.id} className="text-xs text-slate-200">
            <span className="text-[10px] text-slate-500 mr-1.5">{o.autor || '—'} · {dataCurta(o.criado_em)}</span>
            {o.texto}
          </div>
        ))}
        {obs !== null && obs.length === 0 && <div className="text-[10px] text-slate-500">Nenhuma observação ainda.</div>}
        <div className="flex items-center gap-1.5">
          <input
            className="flex-1 min-w-0 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500"
            placeholder="anotar observação de planejamento…"
            value={nova}
            onChange={(e) => setNova(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void criar(); }}
          />
          <button className="rounded-lg px-2 py-1 text-xs bg-white/10 hover:bg-white/20 text-slate-200" onClick={() => void criar()}>+</button>
        </div>
      </div>
    </>
  );
}

// Historico: observações + tarefas concluídas do card, mais recente primeiro.
function Historico(props: { itemId: number; tarefas: Tarefa[]; onErro: (m: string) => void }) {
  const [obs, setObs] = useState<Obs[] | null>(null);
  useEffect(() => {
    setObs(null);
    bindings.PlanejamentoObservacoes(props.itemId)
      .then(setObs)
      .catch(() => setObs([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.itemId]);
  const eventos = useMemo(() => {
    const lista: { quando: string; texto: string; tipo: string }[] = [];
    for (const o of obs ?? []) lista.push({ quando: o.criado_em, texto: o.texto, tipo: '📝' });
    for (const t of props.tarefas) lista.push({ quando: t.criado_em, texto: `tarefa concluída: ${t.texto}`, tipo: '✓' });
    return lista.sort((a, b) => b.quando.localeCompare(a.quando)).slice(0, 8);
  }, [obs, props.tarefas]);
  if (eventos.length === 0) return null;
  return (
    <>
      <h3 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide mt-3">Histórico do card</h3>
      <div className="flex flex-col gap-1">
        {eventos.map((ev, i) => (
          <div key={i} className="text-xs text-slate-400">
            <span className="mr-1">{ev.tipo}</span>
            <span className="text-[10px] text-slate-500 mr-1.5">{dataCurta(ev.quando)}</span>
            {ev.texto}
          </div>
        ))}
      </div>
    </>
  );
}
