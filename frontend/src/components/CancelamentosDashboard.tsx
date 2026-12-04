import { useEffect, useMemo, useState } from 'react';
import {
  PieChart, Pie, Cell, Tooltip, Legend, ResponsiveContainer,
  LineChart, Line, XAxis, YAxis, CartesianGrid,
  BarChart, Bar,
} from 'recharts';
import {
  CancelamentosDoMotivo,
  GetColunas,
  GetTickets,
  ImportarCancelamentos,
  MetricasCancelamentos,
  PreviaImportarCancelamentos,
} from '../../wailsjs/go/main/App';
import { EventsOn } from '../../wailsjs/runtime/runtime';
import type { Ticket } from '../wails-types';

interface Metricas {
  total: number;
  reversao: number;
  perda: number;
  tratamento: number;
  porMotivo: { motivo: string; total: number; reversao: number; perda: number; tratamento: number }[];
  serie: { dia: string; reversao: number; perda: number }[];
}

interface LinhaImport {
  linha: number;
  nome: string;
  motivo: string;
  resultado: string;
  acao: string;
  ticketId: number;
  codService: string;
  coluna: string;
  ticket360: string;
  candidatos: string[];
}

interface PreviaImport {
  cancelados: LinhaImport[];
  revertidos: LinhaImport[];
  tratamento: LinhaImport[];
  ambiguos: LinhaImport[];
  semCard: LinhaImport[];
  erros: string[];
  totalLinhas: number;
}

interface ResumoImport {
  registrados: number;
  movidos: number;
  importados: number;
  jaFechados: number;
  falhas: string[];
}

interface Cancelamento {
  id: number;
  ticketId: number;
  motivo: string;
  resultado: string;
  criadoEm: string;
}

// Paleta congelada (--rs-chart-1..6, ordem fixa das séries).
const CORES = ['#818CF8', '#C084FC', '#38BDF8', '#34D399', '#FBBF24', '#F87171'];

// Nomes longos de motivo comprimem os gráficos (a legenda/eixo come o espaço
// da pizza e das barras): encurta nos rótulos; o nome completo fica no tooltip.
function encurtaNome(nome: string, max = 18): string {
  return nome.length > max ? `${nome.slice(0, max - 1)}…` : nome;
}

const PERIODOS: { rotulo: string; dias: number }[] = [
  { rotulo: '7 Dias', dias: 7 },
  { rotulo: '30 Dias', dias: 30 },
  { rotulo: '90 Dias', dias: 90 },
  { rotulo: 'Todo Histórico', dias: 0 },
];

interface KpiCardProps {
  titulo: string;
  valor: string;
  subtitulo?: string;
  icone: string;
  destaque?: string;
}

function KpiCard({ titulo, valor, subtitulo, icone, destaque }: KpiCardProps) {
  return (
    <div className="glass-panel relative overflow-hidden p-4 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
            {titulo}
          </p>
          <p className={`mono text-2xl font-black tracking-tight mt-1 truncate ${destaque || 'text-slate-800 dark:text-white'}`}>
            {valor}
          </p>
          {subtitulo && (
            <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5 truncate">
              {subtitulo}
            </p>
          )}
        </div>
        <div className="w-10 h-10 rounded-xl bg-white/80 dark:bg-white/10 shadow-sm flex items-center justify-center text-lg shrink-0">
          {icone}
        </div>
      </div>
    </div>
  );
}

export default function CancelamentosDashboard(props: {
  onFechar?: () => void;
  onAbrirCard?: (t: Ticket) => void;
  embutido?: boolean;
}) {
  const [dias, setDias] = useState(30);
  // Desligado = só finalizados (reversão/perda); ligado inclui em tratamento.
  const [todos, setTodos] = useState(false);
  const [m, setM] = useState<Metricas | null>(null);
  const [erro, setErro] = useState('');
  const [motivoAberto, setMotivoAberto] = useState<string | null>(null);
  const [detalhe, setDetalhe] = useState<Cancelamento[]>([]);
  const [tickets, setTickets] = useState<Record<number, Ticket>>({});
  const [importador, setImportador] = useState(false);
  const [texto, setTexto] = useState('');
  const [previa, setPrevia] = useState<PreviaImport | null>(null);
  const [colunaTratamento, setColunaTratamento] = useState('');
  const [colunas, setColunas] = useState<string[]>([]);
  const [importando, setImportando] = useState(false);
  const [resumo, setResumo] = useState<ResumoImport | null>(null);
  const [erroImport, setErroImport] = useState('');
  // Desfecho do reenvio da lista ao site (evento do backend em background).
  const [avisoSite, setAvisoSite] = useState<{ ok: boolean; mensagem: string } | null>(null);

  function recarregar() {
    MetricasCancelamentos(dias, todos)
      .then((d) => setM(d as unknown as Metricas))
      .catch((e) => setErro(String(e)));
  }

  useEffect(() => {
    recarregar();
    GetTickets()
      .then((ts) => {
        const idx: Record<number, Ticket> = {};
        for (const t of ts as unknown as Ticket[]) idx[t.id] = t;
        setTickets(idx);
      })
      .catch(() => setTickets({}));

    const off = EventsOn('cancelamentos:mudou', () => {
      recarregar();
    });
    const offSite = EventsOn('cancelamentos:sync-site', (d: { ok?: boolean; mensagem?: string }) => {
      if (!d || !d.mensagem) return;
      setAvisoSite({ ok: !!d.ok, mensagem: d.mensagem });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => {
      if (typeof off === 'function') off();
      if (typeof offSite === 'function') offSite();
    };
  }, [dias, todos]);

  async function abrirImportador() {
    setImportador(true);
    setPrevia(null);
    setResumo(null);
    setErroImport('');
    try {
      setColunas((await GetColunas()) as unknown as string[]);
    } catch {
      setColunas([]);
    }
  }

  async function analisar() {
    setErroImport('');
    setResumo(null);
    setPrevia(null);
    try {
      setPrevia((await PreviaImportarCancelamentos(texto)) as unknown as PreviaImport);
    } catch (e) {
      setErroImport(String(e));
    }
  }

  function aplicarCodService(linhaNum: number, cod: string) {
    if (!cod.trim()) return;
    const linhas = texto.split('\n');
    const idx = linhaNum - 1;
    if (idx >= 0 && idx < linhas.length) {
      const l = linhas[idx];
      const partes = l.split('-');
      if (partes.length >= 2) {
        const nomeOriginal = partes[0].trim();
        const resto = partes.slice(1).map((p) => p.trim()).join(' - ');
        linhas[idx] = `${nomeOriginal} - ${cod.trim()} - ${resto}`;
        setTexto(linhas.join('\n'));
      }
    }
  }

  async function importar() {
    setImportando(true);
    setErroImport('');
    try {
      const r = (await ImportarCancelamentos(texto, colunaTratamento)) as unknown as ResumoImport;
      setResumo(r);
      setPrevia(null);
      recarregar();
    } catch (e) {
      setErroImport(String(e));
    } finally {
      setImportando(false);
    }
  }

  useEffect(() => {
    if (!motivoAberto) return setDetalhe([]);
    CancelamentosDoMotivo(motivoAberto, todos)
      .then((cs) => setDetalhe((cs as unknown as Cancelamento[]) || []))
      .catch(() => setDetalhe([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [motivoAberto, todos]);

  async function clicarMotivo(nome: string) {
    const nomeAberto = motivoAberto === nome ? null : nome;
    setMotivoAberto(nomeAberto);
    if (!nomeAberto) return setDetalhe([]);
  }

  const barraEncurtada = useMemo(
    () => (m?.porMotivo ?? []).map((x) => ({ ...x, motivo: encurtaNome(x.motivo, 30) })),
    [m],
  );

  const fechados = useMemo(() => {
    if (!m) return 0;
    return m.reversao + m.perda;
  }, [m]);

  const taxaReversao = useMemo(() => {
    if (!m || fechados === 0) return '—';
    return `${Math.round((m.reversao / fechados) * 100)}%`;
  }, [m, fechados]);

  const conteudo = (
    <div className="space-y-5">
      {avisoSite && (
        <div
          className={`flex items-start justify-between gap-2 rounded-xl px-3 py-2 text-xs ${
            avisoSite.ok
              ? 'glass-badge selo-ok'
              : 'glass-badge selo-danger'
          }`}
        >
          <span>{avisoSite.ok ? '✅ ' : '⚠️ '}{avisoSite.mensagem}</span>
          <button
            className="shrink-0 opacity-60 hover:opacity-100"
            title="Fechar aviso"
            onClick={() => setAvisoSite(null)}
          >
            ✕
          </button>
        </div>
      )}
      {/* Barra de Filtro de Período e Ação de Importar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-white/8">
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-500/10 dark:bg-white/5">
          {PERIODOS.map((p) => (
            <button
              key={p.dias}
              className={`text-xs px-3 py-1.5 rounded-lg font-medium transition ${
                dias === p.dias
                  ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
              onClick={() => setDias(p.dias)}
            >
              {p.rotulo}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button
            className={`flex items-center gap-2 text-xs font-medium rounded-xl px-3 py-2 border transition ${
              todos
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300'
                : 'bg-slate-500/10 border-transparent text-slate-600 dark:text-slate-300 hover:bg-slate-500/20'
            }`}
            onClick={() => setTodos((t) => !t)}
            title={
              todos
                ? 'Mostrando todos, inclusive quem ainda está em tratativa'
                : 'Mostrando só os finalizados (reversão/perda)'
            }
          >
            <span
              className="relative inline-block rounded-full transition"
              style={{ height: 18, width: 32, background: todos ? '#FBBF24' : 'rgba(148,163,184,.6)' }}
            >
              <span
                className="absolute rounded-full bg-white shadow transition-all"
                style={{ height: 14, width: 14, top: 2, left: 2, transform: todos ? 'translateX(14px)' : 'translateX(0)' }}
              />
            </span>
            Incluir em tratamento
          </button>
          <button
            className="text-xs font-semibold rounded-xl px-3.5 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow hover:shadow-md transition flex items-center gap-1.5"
            onClick={abrirImportador}
            title="Colar uma lista pronta e importar para o sistema e nuvem"
          >
            <span>📋</span> Colar Lista de Cancelamentos
          </button>
        </div>
      </div>

      {/* Painel do Importador / Análise */}
      {importador && (
        <div className="glass-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
              <span>📋</span> Importador Inteligente de Cancelamentos
            </h3>
            <button
              className="text-slate-400 hover:text-slate-600 text-sm p-1"
              onClick={() => {
                setImportador(false);
                setPrevia(null);
                setResumo(null);
              }}
            >
              ✕
            </button>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Formato: <code>NOME - MOTIVO - CANCELADO</code> (perda), <code>... - REVERTIDO</code> (reversão) ou só{' '}
            <code>NOME - MOTIVO</code> (em tratamento com ticket em aberto).
          </p>
          <textarea
            className="glass-input w-full h-36 p-2.5 text-xs font-mono"
            placeholder={'CLIENTE EXEMPLO - TROCA DE ENDERECO - CANCELADO\nOUTRO CLIENTE - PREÇO'}
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
          />

          {previa && (
            <div className="space-y-3 pt-2">
              <div className="grid grid-cols-4 gap-2 text-center text-xs">
                <div className="glass-badge selo-danger rounded-xl p-2">
                  <div className="mono text-lg font-black">{previa.cancelados?.length ?? 0}</div>
                  <div className="text-[10px] text-slate-500">📉 Cancelados</div>
                </div>
                <div className="glass-badge selo-ok rounded-xl p-2">
                  <div className="mono text-lg font-black">{previa.revertidos?.length ?? 0}</div>
                  <div className="text-[10px] text-slate-500">↩️ Revertidos</div>
                </div>
                <div className="glass-badge selo-warn rounded-xl p-2">
                  <div className="mono text-lg font-black">{previa.tratamento?.length ?? 0}</div>
                  <div className="text-[10px] text-slate-500">⏳ Em tratamento</div>
                </div>
                <div className="glass-badge selo-neutro rounded-xl p-2">
                  <div className="mono text-lg font-black">{previa.totalLinhas ?? 0}</div>
                  <div className="text-[10px] text-slate-500">Total Linhas</div>
                </div>
              </div>

              {(previa.tratamento?.length ?? 0) > 0 && (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-600 dark:text-slate-300 font-medium">
                    Coluna de destino dos "Em tratamento":
                  </span>
                  <select
                    className="glass-input px-3 py-1.5 text-xs outline-none"
                    value={colunaTratamento}
                    onChange={(e) => setColunaTratamento(e.target.value)}
                  >
                    <option value="">Escolha a coluna…</option>
                    {colunas.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
              )}

              {(previa.semCard?.length ?? 0) > 0 && (
                <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 space-y-2">
                  <p className="text-xs font-bold text-amber-800 dark:text-amber-300">
                    ⚠️ {previa.semCard.length} cliente(s) não foram localizados pelo nome no 360. Forneça o código service:
                  </p>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                    {previa.semCard.map((x) => (
                      <div key={x.linha} className="glass-card flex items-center justify-between gap-2 text-xs p-1.5">
                        <span className="font-semibold text-slate-700 dark:text-slate-200 truncate">
                          {x.nome}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <input
                            type="text"
                            placeholder="Cód. Service"
                            className="glass-input mono w-24 px-2 py-0.5 text-xs"
                            id={`cod-semcard-${x.linha}`}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                aplicarCodService(x.linha, (e.target as HTMLInputElement).value);
                                (e.target as HTMLInputElement).value = '';
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="px-2.5 py-0.5 rounded bg-indigo-600 text-white hover:bg-indigo-500 text-[11px] font-medium"
                            onClick={() => {
                              const input = document.getElementById(`cod-semcard-${x.linha}`) as HTMLInputElement;
                              if (input && input.value.trim()) {
                                aplicarCodService(x.linha, input.value.trim());
                                input.value = '';
                              }
                            }}
                          >
                            OK
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {resumo && (
            <div className="glass-badge selo-ok p-3 rounded-xl text-xs">
              ✅ {resumo.registrados ?? 0} registrados · {resumo.movidos ?? 0} movidos · {resumo.importados ?? 0} criados do 360 · {resumo.jaFechados ?? 0} já na coluna.
            </div>
          )}

          {erroImport && (
            <div className="glass-badge selo-danger p-2.5 rounded-xl text-xs">
              {erroImport}
            </div>
          )}

          <div className="flex gap-2 pt-1">
            <button
              className="text-xs font-semibold rounded-xl px-3 py-1.5 border border-slate-300 dark:border-slate-700 hover:bg-slate-500/10 text-slate-700 dark:text-slate-200 disabled:opacity-50"
              onClick={analisar}
              disabled={!texto.trim()}
            >
              🔍 Analisar Prévia
            </button>
            <button
              className="text-xs font-semibold rounded-xl px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white shadow disabled:opacity-50"
              onClick={importar}
              disabled={!previa || importando}
            >
              {importando ? 'Sincronizando…' : '✅ Gravar e Sincronizar'}
            </button>
          </div>
        </div>
      )}

      {erro && (
        <div className="glass-badge selo-danger p-3 rounded-xl text-sm">
          {erro}
        </div>
      )}
      {!m && !erro && (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <span className="animate-pulse">Carregando indicadores de cancelamento…</span>
        </div>
      )}

      {m && (
        <>
          {/* KPIs Executivos */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <KpiCard
              titulo="Total Analisado"
              valor={String(m.total)}
              subtitulo="Demandas de cancelamento"
              icone="🚪"
            />
            <KpiCard
              titulo="Reversões"
              valor={String(m.reversao)}
              subtitulo="Clientes mantidos"
              icone="↩️"
              destaque="text-emerald-600 dark:text-emerald-400"
            />
            <KpiCard
              titulo="Perdas"
              valor={String(m.perda)}
              subtitulo="Contratos cancelados"
              icone="📉"
              destaque="text-red-600 dark:text-red-400"
            />
            <KpiCard
              titulo="Em Tratamento"
              valor={String(m.tratamento)}
              subtitulo="Negociações abertas"
              icone="⏳"
              destaque="text-amber-600 dark:text-amber-400"
            />
            <KpiCard
              titulo="Taxa de Reversão"
              valor={taxaReversao}
              subtitulo="Eficácia de retenção"
              icone="🎯"
              destaque="text-indigo-600 dark:text-indigo-400"
            />
          </div>

          {m.total === 0 ? (
            <div className="py-12 text-center text-slate-400">
              Nenhum cancelamento registrado no período. Importe uma lista ou encerre um card de cancelamento.
            </div>
          ) : (
            <>
              {/* Gráficos Interativos Power BI */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Donut Chart com Drill-down */}
                <div className="glass-card p-4 shadow-sm flex flex-col">
                  <div className="flex items-center justify-between pb-2 border-b border-white/8">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-2">
                      <span>🍩</span> Composição por Motivo
                    </h3>
                    <span className="text-[10px] text-slate-400">Clique na fatia para detalhar</span>
                  </div>
                  {/* Pizza em tamanho fixo; a legenda é HTML próprio ao lado
                      (nomes completos, com scroll) — a Legend do recharts
                      esmagava o desenho conforme o tamanho dos nomes. */}
                  <div className="mt-2 flex gap-3">
                    <div className="h-60 w-1/2 min-w-0 shrink-0">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={m.porMotivo}
                            dataKey="total"
                            nameKey="motivo"
                            innerRadius={50}
                            outerRadius={80}
                            paddingAngle={3}
                            onClick={(data: { name?: unknown }) => clicarMotivo(String(data?.name ?? ''))}
                            className="cursor-pointer focus:outline-none"
                          >
                            {m.porMotivo.map((_, i) => (
                              <Cell key={i} fill={CORES[i % CORES.length]} />
                            ))}
                          </Pie>
                          <Tooltip
                            contentStyle={{
                              background: 'rgba(20,23,38,.92)',
                              border: '1px solid rgba(255,255,255,.14)',
                              borderRadius: 8,
                            }}
                            labelStyle={{ color: '#D6D9E0' }}
                            itemStyle={{ color: '#D6D9E0' }}
                          />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                    <ul className="flex-1 min-w-0 max-h-60 overflow-y-auto space-y-0.5 text-[11px] pr-1">
                      {(m?.porMotivo ?? []).length === 0 && (
                        <li className="py-4 text-center text-slate-400">Sem motivos no período.</li>
                      )}
                      {(m?.porMotivo ?? []).map((x, i) => (
                        <li key={x.motivo}>
                          <button
                            className={`w-full flex items-start gap-2 text-left rounded-lg px-1.5 py-1 transition hover:bg-indigo-500/10 ${
                              motivoAberto && motivoAberto !== x.motivo ? 'opacity-50' : ''
                            }`}
                            onClick={() => clicarMotivo(x.motivo)}
                            title={x.motivo}
                          >
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0 mt-0.5"
                              style={{ background: CORES[i % CORES.length] }}
                            />
                            <span className="min-w-0 break-words text-slate-700 dark:text-slate-200">{x.motivo}</span>
                            <span className="mono ml-auto pl-1 text-slate-400 shrink-0 font-semibold">{x.total}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {motivoAberto && (
                    <div className="mt-3 p-2.5 rounded-xl bg-slate-500/10 dark:bg-white/5 border border-white/8 max-h-40 overflow-y-auto">
                      <div className="flex items-center justify-between mb-1 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                        <span>Clientes: {motivoAberto}</span>
                        <span className="text-[10px] text-slate-400">{detalhe.length} ocorrência(s)</span>
                      </div>
                      {detalhe.map((c) => {
                        const t = tickets[c.ticketId];
                        return (
                          <button
                            key={c.id}
                            className="w-full flex items-center justify-between text-xs rounded-lg px-2 py-1 hover:bg-slate-500/10 transition"
                            onClick={() => t && props.onAbrirCard?.(t)}
                            title={t ? 'Abrir card no quadro' : ''}
                          >
                            <span className="truncate font-medium text-slate-700 dark:text-slate-300">
                              {t?.nomeCliente ?? `Card #${c.ticketId}`}
                            </span>
                            <span className={`text-[11px] font-semibold px-1.5 py-0.5 ${c.resultado === 'reversao' ? 'glass-badge selo-ok' : 'glass-badge selo-danger'}`}>
                              {c.resultado === 'reversao' ? '↩️ Reversão' : '📉 Perda'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Gráfico de Barras Segmentadas */}
                <div className="glass-card p-4 shadow-sm flex flex-col">
                  <div className="flex items-center justify-between pb-2 border-b border-white/8">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-2">
                      <span>📊</span> Reversão × Perda por Motivo
                    </h3>
                    <span className="text-[10px] text-slate-400">Segmentação direta</span>
                  </div>
                  <div className="mt-2 h-72">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={barraEncurtada} layout="vertical" margin={{ left: 10, right: 10 }} barCategoryGap="25%">
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,.06)" />
                        <XAxis type="number" allowDecimals={false} fontSize={10} tick={{ fill: '#94A3B8' }} />
                        <YAxis
                          type="category"
                          dataKey="motivo"
                          width={200}
                          interval={0}
                          fontSize={10}
                          tick={{ fill: '#94A3B8' }}
                          tickFormatter={(v: unknown) => encurtaNome(String(v ?? ''), 30)}
                        />
                        <Tooltip
                          contentStyle={{
                            background: 'rgba(20,23,38,.92)',
                            border: '1px solid rgba(255,255,255,.14)',
                            borderRadius: 8,
                          }}
                          labelStyle={{ color: '#D6D9E0' }}
                          itemStyle={{ color: '#D6D9E0' }}
                        />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Bar dataKey="reversao" name="Reversão" stackId="a" fill="#818CF8" radius={[0, 0, 0, 0]} />
                        <Bar dataKey="perda" name="Perda" stackId="a" fill="#C084FC" radius={[0, 0, 0, 0]} />
                        <Bar dataKey="tratamento" name="Em tratamento" stackId="a" fill="#38BDF8" radius={[0, 4, 4, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>

              {/* Tendência Diária (Série Temporal) */}
              {m.serie.length > 1 && (
                <div className="glass-card p-4 shadow-sm">
                  <div className="flex items-center justify-between pb-2 border-b border-white/8">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-2">
                      <span>📈</span> Evolução Temporal dos Cancelamentos
                    </h3>
                    <span className="text-[10px] text-slate-400">Tendência diária</span>
                  </div>
                  <div className="mt-2 h-56">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={m.serie} margin={{ left: -10, right: 10 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,.06)" />
                        <XAxis dataKey="dia" fontSize={10} tick={{ fill: '#94A3B8' }} />
                        <YAxis allowDecimals={false} fontSize={10} tick={{ fill: '#94A3B8' }} />
                        <Tooltip
                          contentStyle={{
                            background: 'rgba(20,23,38,.92)',
                            border: '1px solid rgba(255,255,255,.14)',
                            borderRadius: 8,
                          }}
                          labelStyle={{ color: '#D6D9E0' }}
                          itemStyle={{ color: '#D6D9E0' }}
                        />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Line type="monotone" dataKey="reversao" name="Reversão" stroke="#818CF8" strokeWidth={2.5} dot={{ r: 3 }} />
                        <Line type="monotone" dataKey="perda" name="Perda" stroke="#C084FC" strokeWidth={2.5} dot={{ r: 3 }} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );

  if (props.embutido) return conteudo;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={props.onFechar}>
      <div
        className="glass-panel w-[58rem] max-w-[96vw] max-h-[90vh] overflow-y-auto p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 mb-2 border-b border-white/8">
          <h2 className="font-bold text-lg text-slate-900 dark:text-white flex items-center gap-2">
            <span>🚪</span> Dashboard Executivo de Cancelamentos
          </h2>
          <button aria-label="Fechar" className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-lg" onClick={props.onFechar}>
            ✕
          </button>
        </div>
        {conteudo}
      </div>
    </div>
  );
}
