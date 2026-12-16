import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as bindings from '../../wailsjs/go/main/App';
import type { Cancelamento, Comissao, TentativaContato, Ticket } from '../wails-types';
import { formatCents } from '../money';
import {
  BadgeCheck, CalendarCheck2, FileText, Handshake, Link2, Lock, Magnet,
  PhoneCall, ScanSearch, SquareCheck, Ticket as TicketIcon, TrendingDown, Undo2,
} from 'lucide-react';

// Cores por tipo: faixa lateral + avatar, estilo card de pedido (delivery).
const corPorTipo: Record<string, { faixa: string; avatar: string; pill: string }> = {
  'Manutenção': {
    faixa: 'bg-gradient-to-b from-amber-400 to-orange-500',
    avatar: 'bg-gradient-to-br from-amber-400 to-orange-500',
    pill: 'bg-amber-400/75 text-white shadow-sm',
  },
  'Instalação': {
    faixa: 'bg-gradient-to-b from-sky-400 to-blue-500',
    avatar: 'bg-gradient-to-br from-sky-400 to-blue-500',
    pill: 'bg-teal-500/70 text-white shadow-sm',
  },
  'Suporte': {
    faixa: 'bg-gradient-to-b from-violet-400 to-purple-500',
    avatar: 'bg-gradient-to-br from-violet-400 to-purple-500',
    pill: 'bg-violet-500/65 text-white shadow-sm',
  },
  'Outro': {
    faixa: 'bg-gradient-to-b from-slate-400 to-slate-500',
    avatar: 'bg-gradient-to-br from-slate-400 to-slate-500',
    pill: 'bg-slate-500/55 text-white shadow-sm',
  },
};

function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return '?';
  return ((partes[0][0] ?? '') + (partes.length > 1 ? partes[partes.length - 1][0] ?? '' : '')).toUpperCase();
}

// SeloItem é um símbolo do card (ticket, visita, acordo...): ícone curto
// exibido no card e nome completo mostrado no popover do overflow.
export interface SeloItem {
  key: string;
  icone: React.ReactNode;
  titulo: string;
  /** Pílula completa (modo resumido); se ausente, mostra só o ícone. */
  node?: React.ReactNode;
}

const LIMITE_SELOS = 2;

// Selos do card com overflow: mostra os 2 primeiros e, se houver mais, um
// botão "…+" que abre um popover com TODOS os selos e seus nomes (o nome
// também aparece no tooltip de cada linha e de cada ícone visível).
function Selos({ itens }: { itens: SeloItem[] }) {
  const [aberto, setAberto] = useState(false);
  const ancora = useRef<HTMLSpanElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  if (itens.length === 0) return null;
  const visiveis = itens.slice(0, LIMITE_SELOS);
  const extras = itens.length - visiveis.length;

  function alternar() {
    if (aberto) {
      setAberto(false);
      return;
    }
    const r = ancora.current?.getBoundingClientRect();
    if (r) {
      setPos({
        left: Math.max(8, Math.min(r.left, window.innerWidth - 232)),
        top: Math.min(r.bottom + 4, window.innerHeight - 200),
      });
    }
    setAberto(true);
  }

  return (
    <span ref={ancora} className="relative inline-flex items-center gap-1 shrink-0">
      {visiveis.map((s) =>
        s.node ? (
          <span key={s.key}>{s.node}</span>
        ) : (
          <span key={s.key} className="text-[11px] shrink-0" title={s.titulo}>
            {s.icone}
          </span>
        )
      )}
      {extras > 0 && (
        <button
          aria-label={`Mais ${extras} selo(s) — ver todos`}
          title={`Mais ${extras} selo(s) — clique para ver todos`}
          className="glass-badge selo-neutro text-[10px] leading-none px-1.5 py-0.5 shrink-0 touch-none"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            alternar();
          }}
        >
          …+
        </button>
      )}
      {aberto &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[99]"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setAberto(false);
              }}
            />
            <div
              className="fixed z-[100] rounded-xl text-xs bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-600/60 shadow-xl p-1.5 min-w-[13rem]"
              style={{ left: pos?.left ?? 8, top: pos?.top ?? 8 }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <p className="px-2 py-1 text-[10px] font-medium text-slate-400">Selos do card</p>
              {itens.map((s) =>
                s.node ? (
                  <div key={s.key} className="px-2 py-1 flex items-center gap-2" title={s.titulo}>
                    {s.node}
                  </div>
                ) : (
                  <div
                    key={s.key}
                    className="px-2 py-1 flex items-center gap-2 rounded-lg hover:bg-slate-500/10 text-slate-700 dark:text-slate-200"
                    title={s.titulo}
                  >
                    <span className="text-[13px] w-5 text-center shrink-0">{s.icone}</span>
                    <span className="min-w-0">{s.titulo}</span>
                  </div>
                )
              )}
            </div>
          </>,
          document.body
        )}
    </span>
  );
}

// visitaResumo junta dia/turno/horário para o badge 📅 do card.
function visitaResumo(t: Ticket): string {
  const dia = t.visitaData ? t.visitaData.slice(8, 10) + '/' + t.visitaData.slice(5, 7) : '';
  return [dia, t.visitaTurno, t.visitaHora].filter(Boolean).join(' · ');
}

// Avisa o App que o card mudou (vínculo com o ticket 360), para o board
// atualizar sem prop drilling por coluna.
function notificarCardAtualizado(t: Ticket) {
  window.dispatchEvent(new CustomEvent('ticket-atualizado', { detail: t }));
}

// Modo de visualização do card: compacto (só avatar + nome) ou resumido (atual).
export type ModoCard = 'min' | 'resumo';

interface Props {
  ticket: Ticket;
  qtdAcordos?: number;
  modo: ModoCard;
  onModo: (ticket: Ticket, modo: ModoCard | 'completo') => void;
  onAbrir: () => void;
  onExcluir: (ticket: Ticket) => void;
  /** Abre o diálogo de agendamento de visita (coluna "Visita Agendada"). */
  onAgendarVisita?: (ticket: Ticket) => void;
  /** Menu ⋯: move o card direto para "Ticket Fechado" (ausente na própria coluna). */
  onMarcarFechado?: (ticket: Ticket) => void;
  /** Comissão do card (coluna Upgrade): mostra selo 💰/✅ e ações no menu. */
  comissao?: Comissao | null;
  onReceberComissao?: (ticket: Ticket) => void;
  onEditarComissao?: (ticket: Ticket) => void;
  /** Cancelamento vinculado ao card (exibe badge com motivo e status). */
  cancelamento?: Cancelamento | null;
  /** Seleção múltipla: card marcado, modo seleção ativo e alternância. */
  selecionado?: boolean;
  emSelecao?: boolean;
  onAlternarSelecao?: (ticket: Ticket) => void;
}

// Botãozinho de checkbox do modo seleção múltipla. stopPropagation no
// pointerdown evita que o dnd-kit transforme o toque em arrastar do card.
function CheckSelecao({ ticket, selecionado, onAlternar }: { ticket: Ticket; selecionado: boolean; onAlternar: (t: Ticket) => void }) {
  return (
    <button
      aria-label={selecionado ? 'Desmarcar card' : 'Selecionar card'}
      title={selecionado ? 'Desmarcar card' : 'Selecionar card'}
      className={`shrink-0 w-5 h-5 rounded-md border flex items-center justify-center text-[11px] font-bold leading-none transition touch-none ${
        selecionado
          ? 'bg-indigo-500 border-indigo-500 text-white'
          : 'bg-white/70 dark:bg-slate-800/70 border-slate-400/70 dark:border-slate-500/70 text-transparent opacity-50 hover:opacity-100'
      }`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onAlternar(ticket);
      }}
    >
      ✓
    </button>
  );
}

// Card estilo app de delivery: avatar com iniciais, faixa colorida do tipo,
// código do pedido, endereço/telefone e badge de acordos.
export default function TicketCard({ ticket, qtdAcordos = 0, modo, onModo, onAbrir, onExcluir, onAgendarVisita, onMarcarFechado, comissao, onReceberComissao, onEditarComissao, cancelamento, selecionado = false, emSelecao = false, onAlternarSelecao }: Props) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: ticket.id });
  const [menu, setMenu] = useState<{ right: number; top: number } | null>(null);
  const [erroVisita, setErroVisita] = useState('');
  const [vinculando, setVinculando] = useState(false);
  const [entradaTicket, setEntradaTicket] = useState('');
  const [erroVinculo, setErroVinculo] = useState('');
  // Envio do card ao CRM do 360: escolhe funil/etapa e cria/move a negociação.
  const [crmAberto, setCrmAberto] = useState(false);
  const [crmFunis, setCrmFunis] = useState<{ id: string; nome: string }[]>([]);
  const [crmEtapas, setCrmEtapas] = useState<{ id: string; funil_id: string; nome: string; ordem: number }[]>([]);
  const [crmFunil, setCrmFunil] = useState('');
  const [crmEtapa, setCrmEtapa] = useState('');
  const [crmMsg, setCrmMsg] = useState('');
  const [crmNegociacao, setCrmNegociacao] = useState<{ id: string } | null>(null);
  const [crmEnviando, setCrmEnviando] = useState(false);
  const [tentativas, setTentativas] = useState<TentativaContato[]>([]);
  // Planejamento de contatos: 🎯 foco de hoje (camada por cima do CRM 360,
  // somente leitura lá — grava só na nuvem via site).
  const [planejMsg, setPlanejMsg] = useState('');
  const [planejFoco, setPlanejFoco] = useState(false);
  const [planejEnviando, setPlanejEnviando] = useState(false);
  const cor = corPorTipo[ticket.tipoTicket] ?? corPorTipo['Outro'];

  async function marcarFocoPlanejamento() {
    if (planejEnviando) return;
    setPlanejEnviando(true);
    setPlanejMsg('');
    try {
      if (!ticket.ticket360Id) {
        setPlanejMsg('Vincule um ticket 360 antes de usar o foco.');
        return;
      }
      let itens = await bindings.PlanejamentoListar();
      let item = (itens ?? []).find((i) => i.ticket_360_id === ticket.ticket360Id);
      if (!item) {
        await bindings.PlanejamentoImportarDo360();
        itens = await bindings.PlanejamentoListar();
        item = (itens ?? []).find((i) => i.ticket_360_id === ticket.ticket360Id);
      }
      if (!item) {
        setPlanejMsg('Ticket não entrou no planejamento — tente de novo.');
        return;
      }
      await bindings.PlanejamentoAlterarItem(item.id, 'foco_hoje', planejFoco ? 'nao' : 'sim');
      const novo = !planejFoco;
      setPlanejFoco(novo);
      setPlanejMsg(novo ? '✓ no foco de hoje' : 'saiu do foco de hoje');
    } catch (e) {
      setPlanejMsg(String(e));
    } finally {
      setPlanejEnviando(false);
    }
  }

  // Abre o menu ⋯ ancorado no botão. Usa position: fixed em vez de absolute
  // porque o card tem overflow-hidden, que cortava o menu comprido.
  function abrirMenu(e: React.MouseEvent) {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu((m) => (m ? null : { right: window.innerWidth - r.right, top: r.bottom + 4 }));
  }

  // Tentativas de contato: a lista carrega ao abrir o menu; registrar grava
  // uma tentativa agora (data automática) e devolve o card atualizado.
  useEffect(() => {
    if (!menu) return;
    bindings.ListarTentativasContato(ticket.id)
      .then((l) => setTentativas(l as TentativaContato[]))
      .catch(() => setTentativas([]));
  }, [menu, ticket.id, ticket.tentativas]);

  async function registrarTentativa(canal: string) {
    try {
      const t = await bindings.RegistrarTentativaContato(ticket.id, canal, '');
      notificarCardAtualizado(t as Ticket);
    } catch (e) {
      setErroVinculo(String(e));
    }
  }

  async function removerTentativa(id: number) {
    try {
      const t = await bindings.RemoverTentativaContato(id);
      notificarCardAtualizado(t as Ticket);
    } catch (e) {
      setErroVinculo(String(e));
    }
  }

  const menuBox = useRef<HTMLDivElement | null>(null);
  // Menu perto do rodapé abriria cortado pela janela: depois de medir,
  // sobe o suficiente para caber inteiro.
  useEffect(() => {
    const el = menuBox.current;
    if (menu && el) {
      const t = Math.min(menu.top, window.innerHeight - el.offsetHeight - 8);
      if (t > 8 && t !== menu.top) setMenu({ ...menu, top: t });
    }
  }, [menu]);

  // Impede que o pointerdown no botão ative o drag do card (dnd-kit), o que
  // engolia o clique e nunca deixava o menu abrir.
  function pararDrag(e: React.PointerEvent) {
    e.stopPropagation();
  }

  // Vincula (ou desvincula, com entrada vazia) o ticket do 360 ao card.
  async function vincular(entrada: string) {
    setErroVinculo('');
    try {
      const t = await bindings.VincularTicket360(ticket.id, entrada);
      notificarCardAtualizado(t);
      setVinculando(false);
      setEntradaTicket('');
    } catch (e) {
      setErroVinculo(String(e));
    }
  }

  async function abrirTicket360() {
    setErroVinculo('');
    try {
      await bindings.AbrirTicket360DoCard(ticket.ticket360Id ?? '');
    } catch (e) {
      setErroVinculo(String(e));
    }
  }

  // Abre o formulário de envio ao CRM; carrega funis/etapas na primeira vez.
  function alternarCrm() {
    const proximo = !crmAberto;
    setCrmAberto(proximo);
    setCrmMsg('');
    setCrmNegociacao(null);
    if (proximo && crmFunis.length === 0) {
      bindings.CrmFunis()
        .then((cfg) => {
          const ativos = (cfg?.funis || []).filter((f) => f.situacao !== 'arquivado');
          setCrmFunis(ativos);
          setCrmEtapas(cfg?.etapas || []);
          const rel = ativos.find((f) => /relacionamento/i.test(f.nome) || f.chave === 'relacionamento');
          setCrmFunil(rel?.id ?? ativos[0]?.id ?? '');
        })
        .catch((e) => setCrmMsg(String(e)));
    }
  }

  async function enviarCrm() {
    if (!crmFunil) {
      setCrmMsg('Escolha o funil.');
      return;
    }
    setCrmEnviando(true);
    setCrmMsg('');
    try {
      const n = await bindings.CrmEnviarCard(ticket.id, crmFunil, crmEtapa);
      setCrmNegociacao(n);
      setCrmMsg('Enviado ao CRM ✓');
    } catch (e) {
      setCrmMsg(String(e));
    } finally {
      setCrmEnviando(false);
    }
  }

  const crmEtapasFunil = crmEtapas
    .filter((e) => e.funil_id === crmFunil)
    .sort((a, b) => a.ordem - b.ordem);

  const itemMenu =
    'block w-full text-left px-3 py-2 hover:bg-slate-500/10 text-slate-700 dark:text-slate-200';

  // Menu de opções do card, compartilhado entre os modos min/resumido.
  // Fundo sólido (o glass ficava transparente), scroll interno e backdrop
  // para fechar ao clicar fora. Vai em <body> via portal: o backdrop-filter
  // do .glass transforma o card no containing block do position:fixed e o
  // overflow-hidden corta o menu (flicava e sumia).
  const menuEl = menu && createPortal(
    <>
      <div
        className="fixed inset-0 z-[99]"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => {
          // o backdrop engoliria o scroll: repassa para o scrollable atrás
          const alvo = (e.currentTarget as HTMLElement).parentElement?.closest('.overflow-y-auto, .overflow-x-auto, [data-scroll]');
          if (alvo) alvo.scrollTop += e.deltaY;
        }}
        onClick={(e) => {
          e.stopPropagation();
          setMenu(null);
        }}
      />
      <div
        ref={menuBox}
        className="fixed z-[100] rounded-xl text-xs bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-600/60 shadow-xl overflow-y-auto max-h-[60vh] min-w-[13rem]"
        style={{ right: menu.right, top: menu.top }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          className={itemMenu}
          onClick={() => {
            setMenu(null);
            onModo(ticket, 'min');
          }}
        >
          Minimizar card
        </button>
        <button
          className={itemMenu}
          onClick={() => {
            setMenu(null);
            onModo(ticket, 'resumo');
          }}
        >
          Deixar resumido
        </button>
        <button
          className={itemMenu}
          onClick={() => {
            setMenu(null);
            onModo(ticket, 'completo');
          }}
        >
          Abrir completo
        </button>
        {onMarcarFechado && (
          <button
            className={itemMenu}
            onClick={() => {
              setMenu(null);
              onMarcarFechado(ticket);
            }}
          >
            <Lock size={12} className="inline mr-1" /> Marcar como fechado
          </button>
        )}
        <button
          className={itemMenu}
          onClick={() => {
            setErroVinculo('');
            setVinculando((v) => !v);
          }}
        >
          {ticket.ticket360Numero ? `Trocar ticket 360 (agora #${ticket.ticket360Numero})` : <><Link2 size={12} className="inline mr-1" /> Vincular ticket 360…</>}
        </button>
        {vinculando && (
          <form
            className="px-3 py-2 border-t border-slate-500/10"
            onSubmit={(e) => {
              e.preventDefault();
              vincular(entradaTicket.trim());
            }}
          >
            <input
              autoFocus
              className="w-full border rounded px-2 py-1 text-xs bg-white/70 dark:bg-slate-800/70 text-slate-800 dark:text-slate-100"
              placeholder="nº, #nº, uuid ou URL do ticket"
              value={entradaTicket}
              onChange={(e) => setEntradaTicket(e.target.value)}
            />
            <p className="mt-1 text-[10px] text-slate-500">
              Cole a URL do ticket no 360, o uuid ou só o número. Vazio + Enter desvincula.
            </p>
          </form>
        )}
        {ticket.ticket360Numero && (
          <button
            className={itemMenu}
            onClick={() => {
              setMenu(null);
              vincular('');
            }}
          >
            <Link2 size={12} className="inline mr-1" /> Desvincular ticket (#{ticket.ticket360Numero})
          </button>
        )}
        {erroVinculo && (
          <p className="px-3 py-2 text-[10px] text-red-600 dark:text-red-400 max-w-[16rem] break-words">
            {erroVinculo}
          </p>
        )}
        <button
          className={itemMenu}
          onClick={() => {
            setMenu(null);
            onAlternarSelecao?.(ticket);
          }}
        >
          {selecionado ? <>Desmarcar card</> : <><SquareCheck size={12} className="inline mr-1" /> Selecionar (ações em massa)</>}
        </button>
        <button
          className={itemMenu}
          onClick={() => {
            setMenu(null);
            onAgendarVisita?.(ticket);
          }}
        >
          {ticket.visitaData ? `Editar visita (${visitaResumo(ticket)})` : <><CalendarCheck2 size={12} className="inline mr-1" /> Agendar visita…</>}
        </button>
        <button
          className={itemMenu}
          onClick={() => void marcarFocoPlanejamento()}
          disabled={planejEnviando}
        >
          {planejEnviando ? '⏳ marcando…' : planejFoco ? '🎯 Tirar do foco de hoje' : '🎯 Foco hoje (planejamento)'}
        </button>
        {planejMsg && (
          <p className={`px-3 py-1.5 text-[10px] ${planejMsg.startsWith('✓') ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
            {planejMsg}
          </p>
        )}
        <button className={itemMenu} onClick={alternarCrm}>
          <Magnet size={12} className="inline mr-1" /> Enviar ao CRM…
        </button>
        {crmAberto && (
          <div className="px-3 py-2 border-t border-slate-500/10 space-y-1.5">
            <select
              className="w-full border rounded px-2 py-1 text-xs bg-white/70 dark:bg-slate-800/70"
              value={crmFunil}
              onChange={(e) => {
                setCrmFunil(e.target.value);
                setCrmEtapa('');
              }}
              aria-label="Funil do CRM"
            >
              <option value="">Funil…</option>
              {crmFunis.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.nome}
                </option>
              ))}
            </select>
            <select
              className="w-full border rounded px-2 py-1 text-xs bg-white/70 dark:bg-slate-800/70"
              value={crmEtapa}
              onChange={(e) => setCrmEtapa(e.target.value)}
              aria-label="Etapa do CRM"
            >
              <option value="">Etapa (padrão do funil)…</option>
              {crmEtapasFunil.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.nome}
                </option>
              ))}
            </select>
            <button
              className="w-full rounded-lg bg-indigo-600 text-white py-1.5 text-xs font-semibold disabled:opacity-60"
              disabled={crmEnviando || !crmFunil}
              onClick={enviarCrm}
            >
              {crmEnviando ? 'Enviando…' : 'Enviar ao CRM'}
            </button>
            {crmMsg && (
              <p className={`text-[10px] ${crmMsg.includes('✓') ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                {crmMsg}
              </p>
            )}
            {crmNegociacao && (
              <button
                className="w-full rounded-lg border border-slate-300/60 dark:border-slate-600/60 py-1.5 text-xs hover:bg-slate-500/10"
                onClick={() => bindings.CrmAbrirJanela(`/crm/negociacoes/${crmNegociacao.id}`).catch((e) => setCrmMsg(String(e)))}
              >
                🗔 Abrir negociação no 360
              </button>
            )}
          </div>
        )}
        {ticket.visitaData && !ticket.visitaRealizada && (
          <button
            className="block w-full text-left px-3 py-2 hover:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
            onClick={async () => {
              setMenu(null);
              try {
                const t = await bindings.MarcarVisitaRealizada(ticket.id);
                notificarCardAtualizado(t as Ticket);
              } catch (e) {
                setErroVisita(String(e) || 'Não foi possível marcar como realizada.');
              }
            }}
          >
            ✅ Marcar visita realizada
          </button>
        )}
        {ticket.visitaRealizada && (
          <button
            className={itemMenu}
            onClick={async () => {
              setMenu(null);
              try {
                const t = await bindings.DesmarcarVisitaRealizada(ticket.id);
                notificarCardAtualizado(t as Ticket);
              } catch (e) {
                setErroVisita(String(e) || 'Não foi possível desmarcar a visita.');
              }
            }}
          >
            ↩ Desmarcar visita realizada
          </button>
        )}
        {erroVisita && (
          <p className="px-3 py-2 text-[10px] text-red-600 dark:text-red-400 max-w-[16rem] break-words">
            {erroVisita}
          </p>
        )}
        {onEditarComissao && (
          <button
            className={itemMenu}
            onClick={() => {
              setMenu(null);
              onEditarComissao(ticket);
            }}
          >
            {comissao ? `💰 Comissão (${formatCents(comissao.comissaoCents)})…` : '💰 Comissão de upgrade…'}
          </button>
        )}
        {comissao && !comissao.recebido && onReceberComissao && (
          <button
            className="block w-full text-left px-3 py-2 hover:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
            onClick={() => {
              setMenu(null);
              onReceberComissao(ticket);
            }}
          >
            ✅ Marcar comissão como recebida
          </button>
        )}
        <button
          className="block w-full text-left px-3 py-2 hover:bg-sky-500/10 text-sky-700 dark:text-sky-300"
          onClick={() => registrarTentativa('')}
        >
          📞 Registrar tentativa de contato
        </button>
        {tentativas.length > 0 && (
          <div className="px-3 py-1.5 border-t border-slate-500/10 text-[10px] text-slate-500 dark:text-slate-400">
            <p className="font-medium">Tentativas ({tentativas.length}) — clique para remover:</p>
            {tentativas.slice(0, 5).map((t) => (
              <button
                key={t.id}
                className="block w-full text-left py-0.5 hover:text-red-600 dark:hover:text-red-400"
                title={`Remover tentativa de ${t.createdAt.slice(8, 10)}/${t.createdAt.slice(5, 7)}${t.canal ? ` (${t.canal})` : ''}`}
                onClick={() => removerTentativa(t.id)}
              >
                {t.createdAt.slice(8, 10)}/{t.createdAt.slice(5, 7)} {t.createdAt.slice(11, 16)}
                {t.canal ? ` — ${t.canal}` : ''}
              </button>
            ))}
            {tentativas.length > 5 && <p>+ {tentativas.length - 5} mais antigas</p>}
          </div>
        )}
        <button
          className="block w-full text-left px-3 py-2 hover:bg-red-500/10 text-red-600 dark:text-red-400"
          onClick={() => {
            setMenu(null);
            onExcluir(ticket);
          }}
        >
          Excluir
        </button>
      </div>
    </>, document.body);

  // Selos do card: símbolos ao lado do nome (modo min) e pílulas (resumo).
  // O 🤝 novo marca acordo de renegociação salvo (ativa ou histórico).
  const selosMin: SeloItem[] = [];
  if (ticket.ticket360Numero) {
    selosMin.push({ key: 'ticket360', icone: <TicketIcon size={12} />, titulo: `Ticket 360 #${ticket.ticket360Numero}` });
  }
  if (ticket.observacoes?.trim()) {
    selosMin.push({ key: 'obs', icone: <FileText size={12} />, titulo: 'Tem observações internas' });
  }
  if ((ticket.tentativas ?? 0) > 0) {
    selosMin.push({
      key: 'tentativas',
      icone: <span className="inline-flex items-center gap-0.5"><PhoneCall size={12} />{ticket.tentativas}</span>,
      titulo: `${ticket.tentativas} tentativa(s) de contato${ticket.ultimaTentativa ? ` — última: ${ticket.ultimaTentativa.slice(8, 10)}/${ticket.ultimaTentativa.slice(5, 7)}` : ''}`,
    });
  }
  if (ticket.visitaData) {
    selosMin.push({
      key: 'visita',
      icone: ticket.visitaRealizada ? <BadgeCheck size={12} /> : <CalendarCheck2 size={12} />,
      titulo: `Visita ${ticket.visitaRealizada ? 'realizada' : `agendada: ${visitaResumo(ticket)}`}`,
    });
  }
  if (qtdAcordos > 0) {
    selosMin.push({
      key: 'acordo',
      icone: <span className="inline-flex items-center gap-0.5"><Handshake size={12} />{qtdAcordos > 1 ? qtdAcordos : ''}</span>,
      titulo: `Acordo de renegociação salvo (${qtdAcordos})`,
    });
  }
  if (comissao) {
    selosMin.push({
      key: 'comissao',
      icone: comissao.recebido ? <BadgeCheck size={12} /> : <span className="text-amber-300 font-semibold">R$</span>,
      titulo: comissao.recebido
        ? `Comissão recebida: ${formatCents(comissao.comissaoCents)}`
        : `Comissão a receber: ${formatCents(comissao.comissaoCents)}`,
    });
  }
  if (cancelamento) {
    const rotuloRes = cancelamento.resultado === 'perda' ? 'Perda' : cancelamento.resultado === 'reversao' ? 'Reversão' : 'Em tratamento';
    const iconeRes = cancelamento.resultado === 'perda' ? '📉' : cancelamento.resultado === 'reversao' ? '↩️' : '⏳';
    selosMin.push({
      key: 'cancelamento',
      icone: <span className="inline-flex items-center gap-0.5">{iconeRes === '📉' ? <TrendingDown size={12} /> : iconeRes === '↩️' ? <Undo2 size={12} /> : <ScanSearch size={12} />}🚪</span>,
      titulo: `Cancelamento (${rotuloRes}): ${cancelamento.motivo}`,
    });
  }
  const selosResumo: SeloItem[] = [];
  if (ticket.ticket360Numero) {
    selosResumo.push({
      key: 'ticket360',
      icone: <TicketIcon size={12} />,
      titulo: `Ticket 360 #${ticket.ticket360Numero} — clique para abrir no navegador`,
      node: (
        <button
          className="glass-badge selo-info mono text-[10px] px-1.5 py-0.5 font-medium"
          onClick={(e) => {
            e.stopPropagation();
            abrirTicket360();
          }}
        >
          🎫 #{ticket.ticket360Numero}
        </button>
      ),
    });
  }
  if (qtdAcordos > 0) {
    selosResumo.push({
      key: 'acordo',
      icone: <Handshake size={12} />,
      titulo: `Acordo de renegociação salvo (${qtdAcordos})`,
      node: (
        <span className="glass-badge selo-ok text-[10px] px-1.5 py-0.5 font-medium">
          🤝 {qtdAcordos} acordo{qtdAcordos > 1 ? 's' : ''}
        </span>
      ),
    });
  }
  if (ticket.observacoes?.trim()) {
    selosResumo.push({
      key: 'obs',
      icone: '🗒️',
      titulo: ticket.observacoes,
      node: (
        <span className="glass-badge selo-neutro text-[10px] px-1.5 py-0.5 font-medium" title={ticket.observacoes}>
          🗒️ obs
        </span>
      ),
    });
  }
  if (ticket.visitaData) {
    selosResumo.push({
      key: 'visita',
      icone: ticket.visitaRealizada ? <BadgeCheck size={12} /> : <CalendarCheck2 size={12} />,
      titulo: `Visita ${visitaResumo(ticket)}${ticket.visitaEndereco ? ` — ${ticket.visitaEndereco}` : ''} — clique para editar`,
      node: (
        <button
          className="glass-badge selo-info mono text-[10px] px-1.5 py-0.5 font-medium"
          onClick={(e) => {
            e.stopPropagation();
            onAgendarVisita?.(ticket);
          }}
        >
          {ticket.visitaRealizada ? <BadgeCheck size={12} className="inline mr-0.5" /> : <CalendarCheck2 size={12} className="inline mr-0.5" />} {visitaResumo(ticket)}
        </button>
      ),
    });
  }
  if (comissao && onEditarComissao) {
    selosResumo.push({
      key: 'comissao',
      icone: comissao.recebido ? <BadgeCheck size={12} /> : <span className="text-amber-300 font-semibold">R$</span>,
      titulo: comissao.recebido
        ? `Comissão recebida em ${comissao.recebidoEm} — clique para ver`
        : `Comissão a receber: ${formatCents(comissao.comissaoCents)} — clique para editar`,
      node: (
        <button
          className={`glass-badge mono text-[10px] px-1.5 py-0.5 font-medium hover:brightness-95 ${comissao.recebido ? 'selo-ok' : 'selo-warn'}`}
          onClick={(e) => {
            e.stopPropagation();
            if (!comissao.recebido) onEditarComissao(ticket);
          }}
        >
          {comissao.recebido ? '✅ Recebida' : `💰 ${formatCents(comissao.comissaoCents)}`}
        </button>
      ),
    });
  }
  if (cancelamento) {
    const isPerda = cancelamento.resultado === 'perda';
    const isRev = cancelamento.resultado === 'reversao';
    const rotuloRes = isPerda ? 'Perda' : isRev ? 'Reversão' : 'Em tratamento';
    const iconeRes = isPerda ? '📉' : isRev ? '↩️' : '⏳';
    const corBadge = isPerda
      ? 'selo-danger'
      : isRev
      ? 'selo-ok'
      : 'selo-warn';

    selosResumo.push({
      key: 'cancelamento',
      icone: <span className="inline-flex items-center gap-0.5">{iconeRes === '📉' ? <TrendingDown size={12} /> : iconeRes === '↩️' ? <Undo2 size={12} /> : <ScanSearch size={12} />}🚪</span>,
      titulo: `Cancelamento [${rotuloRes}]: ${cancelamento.motivo}`,
      node: (
        <span
          className={`glass-badge text-[10px] px-1.5 py-0.5 font-medium inline-flex items-center gap-1 max-w-[14rem] truncate ${corBadge}`}
          title={`Cancelamento [${rotuloRes}]: ${cancelamento.motivo}`}
        >
          <span>{iconeRes}</span>
          <span className="font-semibold shrink-0">[{rotuloRes}]</span>
          <span className="truncate">{cancelamento.motivo}</span>
        </span>
      ),
    });
  }

  if (modo === 'min') {
    return (
      <div
        ref={setNodeRef}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        className={`glass-card card-delivery relative overflow-hidden text-sm cursor-pointer ${isDragging ? 'opacity-50 scale-95' : ''} ${selecionado ? 'ring-2 ring-indigo-500' : ''}`}
        {...attributes}
        {...listeners}
        onClick={onAbrir}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onAbrir();
        }}
      >
        <div className="pl-3.5 pr-2 py-2.5 flex items-center gap-2.5">
          <div
            className={`shrink-0 w-7 h-7 rounded-full ${cor.avatar} text-white flex items-center justify-center text-[10px] font-bold shadow-inner select-none`}
            aria-hidden
          >
            {iniciais(ticket.nomeCliente || '?')}
          </div>
          <span className="font-semibold text-[12px] text-slate-100 truncate flex-1 min-w-0">
            {ticket.nomeCliente || 'Sem nome'}
          </span>
          <Selos itens={selosMin} />
          {(emSelecao || selecionado) && onAlternarSelecao && (
            <CheckSelecao ticket={ticket} selecionado={selecionado} onAlternar={onAlternarSelecao} />
          )}
          <button
            aria-label="Opções do card"
            className="text-slate-400 hover:text-slate-600 dark:hover:text-white px-1 rounded shrink-0 touch-none"
            onPointerDown={pararDrag}
            onClick={abrirMenu}
          >
            ⋯
          </button>
        </div>
        {menuEl}
      </div>
    );
  }

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`glass-card card-delivery relative overflow-hidden text-sm ${isDragging ? 'opacity-50 scale-95' : ''} ${selecionado ? 'ring-2 ring-indigo-500' : ''}`}
      {...attributes}
      {...listeners}
      onClick={onAbrir}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onAbrir();
      }}
    >
      <div className="px-3.5 pt-3 pb-2.5">
        <div className="flex items-start justify-between gap-1">
          <div className="min-w-0">
            <span className="font-medium text-[12px] text-slate-100 break-words leading-snug block">
              {ticket.nomeCliente || 'Sem nome'}
            </span>
            {ticket.codService && (
              <span className="mono text-[10px] text-slate-400">#{ticket.codService}</span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0 -mr-0.5">
            {(emSelecao || selecionado) && onAlternarSelecao && (
              <CheckSelecao ticket={ticket} selecionado={selecionado} onAlternar={onAlternarSelecao} />
            )}
            <button
              aria-label="Opções do card"
              className="text-slate-400 hover:text-slate-700 dark:hover:text-white px-1 rounded shrink-0 touch-none"
              onPointerDown={pararDrag}
              onClick={abrirMenu}
            >
              ⋯
            </button>
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${cor.pill}`}>
            {ticket.tipoTicket}
          </span>
          <Selos itens={selosResumo} />
        </div>

        {/* Rodapé: linhas de contato à esquerda e avatar do cliente à direita */}
        <div className="mt-2.5 flex items-end justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            {ticket.endereco && (
              <div className="flex items-center gap-1 text-[11px] text-slate-500">
                <span aria-hidden>📍</span>
                <span className="truncate">{ticket.endereco}</span>
              </div>
            )}
            {ticket.telefone && (
              <div className="flex items-center gap-1 text-[11px] text-slate-500">
                <span aria-hidden>📞</span>
                <span className="truncate">{ticket.telefone}</span>
              </div>
            )}
          </div>
          <div
            className={`relative shrink-0 w-8 h-8 rounded-full ${cor.avatar} text-white flex items-center justify-center text-[11px] font-bold ring-2 ring-white/80 dark:ring-white/20 shadow select-none`}
            aria-hidden
          >
            {iniciais(ticket.nomeCliente || '?')}
            {(ticket.tentativas ?? 0) > 0 && (
              <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-sky-400 ring-2 ring-white dark:ring-slate-800" />
            )}
          </div>
        </div>
      </div>

      {menuEl}
    </div>
  );
}
