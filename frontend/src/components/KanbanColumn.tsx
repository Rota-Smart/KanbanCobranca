import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useState } from 'react';
import type { Cancelamento, Comissao, Ticket } from '../wails-types';
import TicketCard, { type ModoCard } from './TicketCard';

// Ponto colorido da coluna, estilo ClickUp (uma cor por status).
const corPorColuna: Record<string, string> = {
  'Fazer contato': 'bg-sky-400',
  'Contatado': 'bg-violet-400',
  'Cobrança': 'bg-amber-400',
  'Acordo': 'bg-emerald-400',
  'Concluído': 'bg-slate-400',
};

// Cores congeladas do dot (UI_MIGRATION_PLAN.md §1.1): só as colunas com
// token definido no plano; as demais mantêm a cor Tailwind de corPorColuna.
const corDotToken: Record<string, string> = {
  'Fazer contato': 'var(--rs-dim-col)',
  'Cobrança': 'var(--rs-danger-col)',
  'Visita Agendada': 'var(--rs-violet-col)',
};

// Seta de recolher/expandir: chevron que gira, estilo ClickUp.
function Seta({ aberta }: { aberta: boolean }) {
  return (
    <svg
      className={`seta-coluna w-4 h-4 text-white/60 hover:text-white ${aberta ? '' : 'rotate-180'}`}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M10 3 5 8l5 5" />
    </svg>
  );
}

// Ordenação dos cards dentro da coluna. "manual" respeita a ordem dos
// arrastes (posição salva no banco); as demais só mudam a exibição.
export type OrdenacaoModo = 'manual' | 'data' | 'alfabetica';

interface Props {
  coluna: string;
  tickets: Ticket[];
  /** Ordenação ativa da coluna (exibida no controle do cabeçalho). */
  ordenacaoModo?: OrdenacaoModo;
  ordenacaoDesc?: boolean;
  /** Troca o modo; a direção (desc) é alternada pela seta ao lado. */
  onOrdenacao?: (modo: OrdenacaoModo, desc: boolean) => void;
  acordosPorTicket: Record<number, number>;
  modoDoCard: (ticket: Ticket) => ModoCard;
  onModoCard: (ticket: Ticket, modo: ModoCard | 'completo') => void;
  modoColuna: ModoCard;
  onModoColuna: (coluna: string, modo: ModoCard) => void;
  onAbrir: (ticket: Ticket) => void;
  onExcluir: (ticket: Ticket) => void;
  /** Abre o diálogo de agendamento de visita (coluna "Visita Agendada"). */
  onAgendarVisita?: (ticket: Ticket) => void;
  /** Menu ⋯ do card: move direto para "Ticket Fechado" ( fora dela). */
  onMarcarFechado?: (ticket: Ticket) => void;
  /** Comissões por card (coluna Upgrade) + ações de comissão. */
  comissoes?: Record<number, Comissao>;
  onReceberComissao?: (ticket: Ticket) => void;
  onEditarComissao?: (ticket: Ticket) => void;
  cancelamentosPorTicket?: Record<number, Cancelamento>;
  onNovoCard: (coluna: string, nome: string, tipo: string) => void;
  onBuscar360: (coluna: string) => void;
  onRenomear: (antigo: string, novo: string) => void;
  onRemover: (coluna: string) => void;
  onMover: (coluna: string, direcao: -1 | 1) => void;
  /** Alça de arrastar a coluna (reordenação), renderizada no início do cabeçalho. */
  alca?: React.ReactNode;
  /** Contagem real de cards (quando a coluna exibe só uma fatia deles). */
  contagem?: number;
  /** Conteúdo extra entre os cards e o rodapé padrão (ex.: botão de histórico). */
  rodape?: React.ReactNode;
  /** Seleção múltipla: repassa direto aos cards. */
  selecionado?: (t: Ticket) => boolean;
  emSelecao?: boolean;
  onAlternarSelecao?: (ticket: Ticket) => void;
}

// Botãozinho de modo (minimizar/resumir) aplicado a todos os cards da coluna.
function BotaoModo({ ativo, titulo, children, onClick }: { ativo: boolean; titulo: string; children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      aria-label={titulo}
      title={titulo}
      onClick={onClick}
      className={`p-0.5 rounded text-[13px] leading-none transition ${
        ativo
          ? 'bg-white/25 text-white'
          : 'text-white/60 hover:text-white'
      }`}
    >
      {children}
    </button>
  );
}

export default function KanbanColumn({ coluna, tickets, ordenacaoModo = 'manual', ordenacaoDesc = false, onOrdenacao, acordosPorTicket, modoDoCard, onModoCard, modoColuna, onModoColuna, onAbrir, onExcluir, onAgendarVisita, onMarcarFechado, comissoes, onReceberComissao, onEditarComissao, cancelamentosPorTicket, onNovoCard, onBuscar360, onRenomear, onRemover, onMover, alca, contagem, rodape, selecionado, emSelecao, onAlternarSelecao }: Props) {
  const { setNodeRef, isOver } = useDroppable({ id: coluna });
  const [recolhida, setRecolhida] = useState(false);
  const [novoAberto, setNovoAberto] = useState(false);
  const [nome, setNome] = useState('');
  const [tipo, setTipo] = useState('Outro');
  const [menuAberto, setMenuAberto] = useState(false);
  const [editando, setEditando] = useState(false);
  const [nomeNovo, setNomeNovo] = useState(coluna);

  function confirmarRenomear() {
    const n = nomeNovo.trim();
    setEditando(false);
    setMenuAberto(false);
    if (!n || n === coluna) return;
    onRenomear(coluna, n);
  }

  if (recolhida) {
    return (
      <div className="glass-col w-12 shrink-0 flex flex-col items-center py-3 gap-3">
        <button
          aria-label={`Expandir coluna ${coluna}`}
          onClick={() => setRecolhida(false)}
          className="p-0.5"
        >
          <Seta aberta={false} />
        </button>
        <span className="titulo-coluna mono text-white/90 [writing-mode:vertical-rl]">
          {coluna} ({contagem ?? tickets.length})
        </span>
      </div>
    );
  }

  return (
    <div
      className={`group/coluna glass-col w-72 shrink-0 flex flex-col p-3 transition-shadow ${
        coluna === 'Cobrança' ? 'ring-1 ring-red-500/20' : ''
      } ${isOver ? 'ring-2 ring-white/70' : ''}`}
    >
      <div className="flex items-center justify-between px-1 pb-3 pt-0.5">
        <div className="flex items-center gap-2 min-w-0">
          {alca}
          <span
            className={`col-dot shrink-0 ring-2 ring-white/40 ${corPorColuna[coluna] ?? 'bg-slate-300'}`}
            style={corDotToken[coluna] ? { backgroundColor: corDotToken[coluna] } : undefined}
            aria-hidden
          />
          {editando ? (
            <form
              className="flex items-center gap-1 min-w-0"
              onSubmit={(e) => {
                e.preventDefault();
                confirmarRenomear();
              }}
            >
              <input
                className="glass-input px-2 py-1 text-sm outline-none w-40"
                value={nomeNovo}
                maxLength={40}
                onChange={(e) => setNomeNovo(e.target.value)}
                onBlur={confirmarRenomear}
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
              />
            </form>
          ) : (
            <>
              <h2 className="titulo-coluna mono text-white truncate">{coluna}</h2>
              <span className="mono text-xs font-medium text-white/70 shrink-0">
                ({contagem ?? tickets.length})
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {/* Controles finos aparecem ao passar o mouse; o título fica inteiro. */}
          <div className="hidden group-hover/coluna:flex group-focus-within/coluna:flex items-center gap-1">
          {onOrdenacao && (
            <div className="flex items-center rounded-lg bg-white/15 overflow-hidden" title="Ordenar os cards da coluna">
              <select
                aria-label={`Ordenar cards de ${coluna}`}
                className="border-0 bg-transparent text-[11px] text-white/85 py-0.5 pl-1.5 pr-0.5 outline-none cursor-pointer appearance-none max-w-[72px] [&>option]:text-slate-800"
                value={ordenacaoModo}
                onChange={(e) => onOrdenacao(e.target.value as OrdenacaoModo, ordenacaoDesc)}
              >
                <option value="manual">Ordem</option>
                <option value="data">Data</option>
                <option value="alfabetica">A-Z</option>
              </select>
              <button
                aria-label={ordenacaoDesc ? `Ordem decrescente em ${coluna}` : `Ordem crescente em ${coluna}`}
                title={ordenacaoDesc ? 'Decrescente (clique p/ crescente)' : 'Crescente (clique p/ decrescente)'}
                className="px-1 py-0.5 text-[11px] leading-none text-white/70 hover:text-white"
                onClick={() => onOrdenacao(ordenacaoModo, !ordenacaoDesc)}
              >
                {ordenacaoDesc ? '↓' : '↑'}
              </button>
            </div>
          )}
          <BotaoModo ativo={modoColuna === 'min'} titulo={`Minimizar todos os cards de ${coluna}`} onClick={() => onModoColuna(coluna, 'min')}>
            ▁
          </BotaoModo>
          <BotaoModo ativo={modoColuna === 'resumo'} titulo={`Deixar resumidos todos os cards de ${coluna}`} onClick={() => onModoColuna(coluna, 'resumo')}>
            ▤
          </BotaoModo>
          </div>
          <div className="relative">
            <button
              aria-label={`Opções da coluna ${coluna}`}
              title="Renomear, mover ou apagar a coluna"
              className="px-1 rounded text-base leading-none text-white/70 hover:text-white"
              onClick={() => setMenuAberto((v) => !v)}
            >
              ⋯
            </button>
            {menuAberto && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMenuAberto(false)} />
                <div className="absolute right-0 top-6 z-50 bg-white/95 dark:bg-slate-800/95 border border-white/60 dark:border-slate-700 rounded-2xl shadow-2xl py-1 w-48 text-sm text-slate-700 dark:text-slate-200">
                  <button
                    className="block w-full text-left px-3 py-1.5 hover:bg-sky-500/10"
                    onClick={() => {
                      setNomeNovo(coluna);
                      setEditando(true);
                      setMenuAberto(false);
                    }}
                  >
                    ✏️ Renomear
                  </button>
                  <button
                    className="block w-full text-left px-3 py-1.5 hover:bg-sky-500/10"
                    onClick={() => {
                      setMenuAberto(false);
                      onMover(coluna, -1);
                    }}
                  >
                    ← Mover para a esquerda
                  </button>
                  <button
                    className="block w-full text-left px-3 py-1.5 hover:bg-sky-500/10"
                    onClick={() => {
                      setMenuAberto(false);
                      onMover(coluna, 1);
                    }}
                  >
                    → Mover para a direita
                  </button>
                  <button
                    className="block w-full text-left px-3 py-1.5 text-red-600 hover:bg-red-500/10"
                    onClick={() => {
                      setMenuAberto(false);
                      if (window.confirm(`Apagar a coluna "${coluna}"? Só funciona se ela estiver vazia.`))
                        onRemover(coluna);
                    }}
                  >
                    🗑 Apagar coluna
                  </button>
                </div>
              </>
            )}
          </div>
          <button
            aria-label={`Recolher coluna ${coluna}`}
            onClick={() => setRecolhida(true)}
            className="p-0.5 shrink-0"
          >
            <Seta aberta={true} />
          </button>
        </div>
      </div>

      <div ref={setNodeRef} className="flex flex-col gap-3 flex-1 min-h-[4rem] overflow-y-auto scroll-hide pr-0.5">
        <SortableContext items={tickets.map((t) => t.id)} strategy={verticalListSortingStrategy}>
          {tickets.map((t) => (
            <TicketCard
              key={t.id}
              ticket={t}
              qtdAcordos={acordosPorTicket[t.id]}
              modo={modoDoCard(t)}
              onModo={onModoCard}
              onAbrir={() => onAbrir(t)}
              onExcluir={onExcluir}
              onAgendarVisita={onAgendarVisita}
              onMarcarFechado={onMarcarFechado}
              comissao={comissoes?.[t.id]}
              onReceberComissao={onReceberComissao}
              onEditarComissao={onEditarComissao}
              cancelamento={cancelamentosPorTicket?.[t.id]}
              selecionado={selecionado?.(t)}
              emSelecao={emSelecao}
              onAlternarSelecao={onAlternarSelecao}
            />
          ))}
        </SortableContext>
      </div>

      {rodape}

      {novoAberto ? (
        <form
          className="mt-2.5 flex flex-col gap-1.5 glass-card p-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!nome.trim()) return;
            onNovoCard(coluna, nome.trim(), tipo);
            setNome('');
            setNovoAberto(false);
          }}
        >
          <input
            className="glass-input px-2.5 py-1.5 text-sm outline-none placeholder:text-slate-400"
            placeholder="Nome do cliente"
            maxLength={120}
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            autoFocus
          />
          <select
            className="glass-input px-2.5 py-1.5 text-sm outline-none"
            value={tipo}
            onChange={(e) => setTipo(e.target.value)}
          >
            {['Manutenção', 'Instalação', 'Suporte', 'Outro'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <div className="flex gap-1">
            <button
              type="submit"
              className="flex-1 bg-gradient-to-r from-sky-500 to-blue-600 text-white rounded-lg px-2 py-1.5 text-sm font-medium shadow hover:brightness-110 transition"
            >
              Criar
            </button>
            <button type="button" className="text-sm text-slate-600 hover:text-slate-800 dark:text-slate-300 dark:hover:text-white px-2" onClick={() => setNovoAberto(false)}>
              Cancelar
            </button>
          </div>
        </form>
      ) : (
        <div className="mt-2.5 flex items-center justify-between px-1.5">
          <button
            className="text-sm text-white/80 hover:text-white py-1 text-left rounded font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
            onClick={() => setNovoAberto(true)}
          >
            + Novo card
          </button>
          <button
            className="text-xs text-white/80 hover:text-white bg-white/10 hover:bg-white/20 px-2.5 py-1 rounded-full font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
            aria-label={`Buscar cliente do 360 para a coluna ${coluna}`}
            onClick={() => onBuscar360(coluna)}
          >
            Buscar no 360
          </button>
        </div>
      )}
    </div>
  );
}
