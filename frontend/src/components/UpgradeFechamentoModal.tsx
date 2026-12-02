import { useState } from 'react';
import * as bindings from '../../wailsjs/go/main/App';
import { formatCents, parseCents } from '../money';

interface Props {
  ticketId: number;
  nomeCliente: string;
  progressoFila?: string;
  onConfirmado: () => Promise<void> | void;
  onFechar: () => void;
}

export default function UpgradeFechamentoModal({
  ticketId,
  nomeCliente,
  progressoFila,
  onConfirmado,
  onFechar,
}: Props) {
  const [venda, setVenda] = useState('');
  const [comodato, setComodato] = useState('');
  const [servico, setServico] = useState('');
  const [semVenda, setSemVenda] = useState(false);
  const [obs, setObs] = useState('');
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);

  const lerCampo = (txt: string): number | null => {
    if (!txt.trim()) return 0;
    return parseCents(txt);
  };

  const centsVenda = semVenda ? 0 : lerCampo(venda);
  const centsComodato = semVenda ? 0 : lerCampo(comodato);
  const centsServico = semVenda ? 0 : lerCampo(servico);

  const validos = centsVenda !== null && centsComodato !== null && centsServico !== null;
  const totalVenda = validos ? centsVenda + centsComodato + centsServico : 0;
  const comVenda = centsVenda !== null ? Math.floor((centsVenda * 5) / 100) : 0;
  const comServico = centsServico !== null ? Math.floor((centsServico * 5) / 100) : 0;
  const comComodato = centsComodato !== null ? Math.floor((centsComodato * 75) / 100) : 0;
  const comissaoTotal = semVenda ? 0 : comVenda + comServico + comComodato;

  async function salvar() {
    if (!validos) {
      setErro('Confira os valores — use números como 1.200,00');
      return;
    }
    if (!semVenda && totalVenda <= 0) {
      setErro('Informe pelo menos um valor ou marque "Fechado sem venda".');
      return;
    }
    setErro('');
    setSalvando(true);
    try {
      await (bindings as any).SalvarUpgradeFechamento(
        ticketId,
        centsVenda!,
        centsComodato!,
        centsServico!,
        semVenda,
        obs.trim(),
      );
      await onConfirmado();
    } catch (e) {
      setErro(String(e));
      setSalvando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      {/* Sem clique-fora-para-fechar: fechar aqui = pular o registro do
          upgrade, então só sai pelos botões (✕ / Cancelar), de propósito. */}
      <form
        className="painel-modal rounded-3xl w-[30rem] max-w-full p-5 shadow-xl space-y-3"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void salvar();
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold dark:text-slate-100">🚀 Registro de Upgrade</h2>
              {progressoFila && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 font-medium">
                  {progressoFila}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {nomeCliente || `Card #${ticketId}`}
            </p>
          </div>
          <button type="button" aria-label="Fechar" className="text-slate-400 hover:text-slate-600" onClick={onFechar}>
            ✕
          </button>
        </div>

        <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 cursor-pointer select-none">
          <input
            type="checkbox"
            className="accent-indigo-600 w-4 h-4"
            checked={semVenda}
            onChange={(e) => setSemVenda(e.target.checked)}
          />
          <span className="text-sm text-slate-700 dark:text-slate-200">Fechado sem venda (R$ 0,00)</span>
        </label>

        <div className={`grid grid-cols-3 gap-2 ${semVenda ? 'opacity-45 pointer-events-none' : ''}`}>
          <label className="flex flex-col gap-0.5 text-xs">
            <span className="text-slate-600 dark:text-slate-300">Venda (5%)</span>
            <input
              inputMode="decimal"
              placeholder="0,00"
              disabled={semVenda}
              autoFocus={!semVenda}
              className="border rounded px-2 py-1.5 bg-white/80 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100"
              value={venda}
              onChange={(e) => setVenda(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-0.5 text-xs">
            <span className="text-slate-600 dark:text-slate-300">Comodato parc. (75%)</span>
            <input
              inputMode="decimal"
              placeholder="0,00"
              disabled={semVenda}
              className="border rounded px-2 py-1.5 bg-white/80 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100"
              value={comodato}
              onChange={(e) => setComodato(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-0.5 text-xs">
            <span className="text-slate-600 dark:text-slate-300">Serviço (5%)</span>
            <input
              inputMode="decimal"
              placeholder="0,00"
              disabled={semVenda}
              className="border rounded px-2 py-1.5 bg-white/80 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100"
              value={servico}
              onChange={(e) => setServico(e.target.value)}
            />
          </label>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 p-3 space-y-1.5 text-xs">
          <div className="flex justify-between text-sm font-semibold text-slate-800 dark:text-slate-100">
            <span>Total da venda</span>
            <span>R$ {formatCents(totalVenda)}</span>
          </div>
          <div className="border-t border-slate-200 dark:border-slate-700 pt-1.5 space-y-0.5 text-slate-600 dark:text-slate-300">
            <div className="flex justify-between">
              <span>Comissão Venda (5%)</span>
              <span>R$ {formatCents(comVenda)}</span>
            </div>
            <div className="flex justify-between">
              <span>Comissão Comodato (75% parcela)</span>
              <span>R$ {formatCents(comComodato)}</span>
            </div>
            <div className="flex justify-between">
              <span>Comissão Serviço (5%)</span>
              <span>R$ {formatCents(comServico)}</span>
            </div>
          </div>
          <div className="border-t border-slate-200 dark:border-slate-700 pt-1.5 flex justify-between text-sm font-bold text-emerald-600 dark:text-emerald-400">
            <span>Sua comissão total</span>
            <span>R$ {formatCents(comissaoTotal)}</span>
          </div>
        </div>

        <label className="flex flex-col gap-0.5 text-xs">
          <span className="text-slate-600 dark:text-slate-300">Observações (opcional)</span>
          <input
            placeholder={semVenda ? 'Motivo do fechamento sem venda…' : 'Detalhes do upgrade…'}
            className="border rounded px-2 py-1.5 bg-white/80 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100"
            value={obs}
            onChange={(e) => setObs(e.target.value)}
          />
        </label>

        {erro && <p className="text-xs text-red-600 dark:text-red-400">{erro}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            className="px-3 py-1.5 rounded-xl text-sm border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200"
            onClick={onFechar}
            disabled={salvando}
          >
            Cancelar
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60"
            disabled={salvando}
          >
            {salvando ? 'Salvando…' : 'Confirmar e fechar'}
          </button>
        </div>
      </form>
    </div>
  );
}
