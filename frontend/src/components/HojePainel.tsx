import { useEffect, useState } from 'react';
import { GetHoje } from '../../wailsjs/go/main/App';
import type { main } from '../../wailsjs/go/models';

// Hoje: o que exige a ação do gestor AGORA, em uma tela — quem está devendo
// meta na semana, visitas do dia sem baixa, liberações esperando resposta,
// negociações paradas e cancelamentos em tratamento. Espelho resumido da aba
// "Hoje" do site; os números vêm do 360 pelo cookie da conta.

type Hoje = main.Hoje;

function Kpi({ titulo, valor, sub, icone, alerta }: { titulo: string; valor: string; sub?: string; icone: string; alerta?: boolean }) {
  return (
    <div className="relative overflow-hidden rounded-2xl p-4 border border-white/60 dark:border-white/10 bg-white/70 dark:bg-slate-800/60">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">{titulo}</p>
          <p className={`text-2xl font-black tracking-tight mt-1 truncate ${alerta ? 'text-orange-600 dark:text-orange-400' : 'text-slate-800 dark:text-white'}`}>{valor}</p>
          {sub && <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5 truncate">{sub}</p>}
        </div>
        <div className="w-10 h-10 rounded-xl bg-white/80 dark:bg-white/10 shadow-sm flex items-center justify-center text-lg shrink-0">{icone}</div>
      </div>
    </div>
  );
}

function Bloco({ titulo, nota, children }: { titulo: string; nota?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl p-4 border border-white/60 dark:border-white/10 bg-white/70 dark:bg-slate-800/60">
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{titulo}</p>
      {nota && <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-2">{nota}</p>}
      {children}
    </div>
  );
}

function Tabela({ colunas, linhas, vazio }: { colunas: string[]; linhas: (string | number)[][]; vazio: string }) {
  if (!linhas.length) return <p className="text-sm text-slate-500 dark:text-slate-400 py-3">{vazio}</p>;
  return (
    <div className="max-h-56 overflow-auto -mx-1 px-1">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-slate-500 dark:text-slate-400 border-b border-slate-300/60 dark:border-slate-600/60">
            {colunas.map((c) => (
              <th key={c} className="text-left py-1.5 pr-3 font-medium">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {linhas.map((l, i) => (
            <tr key={i} className="border-b border-slate-200/70 dark:border-slate-700/60">
              {l.map((c, j) => (
                <td key={j} className={`py-1.5 pr-3 ${j === 0 ? 'text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300'}`}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function HojePainel() {
  const [h, setH] = useState<Hoje | null>(null);
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(true);

  const abrir = (forcar: boolean) => {
    setCarregando(true);
    GetHoje(forcar)
      .then((d) => {
        setH(d as unknown as Hoje);
        setErro('');
      })
      .catch((e) => setErro(String(e)))
      .finally(() => setCarregando(false));
  };

  useEffect(() => {
    abrir(false);
  }, []);

  const pendencias: string[] = [];
  if ((h?.qualidadeSemMeta ?? 0) > 0) pendencias.push(`Metas de qualidade sem configurar para ${h?.qualidadeSemMeta} consultor(es) — defina no 360`);
  if ((h?.liberacoes ?? 0) > 0) pendencias.push(`${h?.liberacoes} pedido(s) de liberação esperando resposta`);

  const avisos = Object.entries(h?.erros ?? {}).map(([parte]) => ({ equipe: 'meta da semana', visitas: 'visitas', liberacoes: 'liberações', negociacoes: 'negociações' }[parte] ?? parte));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <span className="text-[11px] text-slate-500 dark:text-slate-400">
          {h ? `atualizado agora · ${h.atualizadoEm ? new Date(h.atualizadoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''}` : ''}
        </span>
        <span className="flex-1" />
        <button
          className="text-xs rounded-xl px-3 py-1.5 font-semibold bg-white/60 hover:bg-white/80 text-slate-700 border border-white/70 dark:bg-white/10 dark:hover:bg-white/20 dark:text-slate-100 dark:border-white/10 transition"
          onClick={() => abrir(true)}
          disabled={carregando}
        >
          ↻ Atualizar
        </button>
      </div>

      {erro && (
        <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-sm">{erro}</div>
      )}
      {!h && !erro && (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <span className="animate-pulse">Buscando o que precisa de você hoje…</span>
        </div>
      )}

      {h && (
        <>
          {pendencias.length > 0 && (
            <div className="p-3 rounded-xl bg-orange-500/10 border border-orange-500/25 text-orange-700 dark:text-orange-300 text-sm flex flex-wrap gap-x-4 gap-y-1">
              <strong>Pendências</strong>
              {pendencias.map((p) => (
                <span key={p}>• {p}</span>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Kpi titulo="Devendo meta" valor={String(h.devendo)} sub={h.devendo ? 'na semana' : 'equipe em dia'} icone="🎯" alerta={h.devendo > 0} />
            <Kpi titulo="Visitas sem baixa" valor={String(h.visitasSemBaixa.length)} sub={`${h.visitasHoje} hoje`} icone="📍" alerta={h.visitasSemBaixa.length > 0} />
            <Kpi titulo="Liberações" valor={String(h.liberacoes)} sub={`${h.unicidadePend} unicidade · ${h.aprovacoesPend} aprovações`} icone="🔓" alerta={h.liberacoes > 0} />
            <Kpi titulo="Negociações paradas" valor={String(h.exigemAcao)} sub={`de ${h.abertas} abertas`} icone="💬" alerta={h.exigemAcao > 0} />
            <Kpi titulo="Cancelamentos" valor={String(h.emTratamento)} sub={`${h.revertidos} revertidos`} icone="🚪" alerta={h.emTratamento > 0} />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Bloco titulo="Meta da semana por consultor" nota="realizado / meta cobrada até hoje">
              <Tabela
                colunas={['Consultor', 'Semana', 'Situação', 'Mês']}
                linhas={(h.equipe || []).map((p) => [
                  p.nome,
                  p.isento ? 'isento' : `${p.realizado}/${p.metaCobrada}`,
                  p.isento ? 'Isento' : p.divida > 0 ? `devendo ${p.divida}` : 'em dia',
                  `${p.realizadoMes}/${p.metaMes}`,
                ])}
                vazio="sem equipe na prospecção"
              />
            </Bloco>
            <Bloco titulo="Negociações que precisam de você" nota="mais tempo na etapa primeiro">
              <Tabela
                colunas={['Negociação', 'Etapa', 'Dias', 'Tarefa']}
                linhas={(h.negociacoes || []).slice(0, 10).map((n) => [n.titulo, n.etapa, n.diasNaEtapa, n.tarefaQuando ? `${n.tarefa} · ${n.tarefaQuando}` : n.motivos])}
                vazio="nenhuma negociação exigindo ação"
              />
            </Bloco>
            <Bloco titulo="Visitas do dia" nota="agenda contra execução">
              <Tabela
                colunas={['Cliente', 'Consultor', 'Prevista', 'Situação']}
                linhas={(h.visitasSemBaixa || []).slice(0, 12).map((v) => [v.cliente, v.consultor, v.prevista, v.situacao])}
                vazio="todas as visitas do dia estão baixadas"
              />
            </Bloco>
            <Bloco titulo="Cancelamentos em tratamento" nota="do nosso quadro">
              <div className="grid grid-cols-2 gap-3 mt-1">
                <Kpi titulo="Em tratamento" valor={String(h.emTratamento)} icone="⏳" />
                <Kpi titulo="Revertidos" valor={String(h.revertidos)} icone="✅" />
              </div>
            </Bloco>
          </div>

          {avisos.length > 0 && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Não foi possível carregar: {avisos.join(', ')}. Clique em ↻ Atualizar para tentar de novo.
            </p>
          )}
        </>
      )}
    </div>
  );
}
