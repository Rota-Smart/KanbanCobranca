package main

import (
	"context"
	"errors"
	"fmt"
	"time"

	"rota-smart/internal/service"
)

// ResultadoFecharSemVinculo resume o disparo do botão que fecha os cards
// sem vínculo a tickets.
type ResultadoFecharSemVinculo struct {
	Fechados []CardFechado `json:"fechados"` // movidos para a Ticket Fechado
	Ficaram  int           `json:"ficaram"`  // cards com vínculo — nada a ver com este botão
	// Cards de cancelamento sem motivo registrados: ficam na coluna atual;
	// o usuário resolve pelo quadro (diálogo de motivo), como na verificação
	// automática de fechados.
	AguardandoMotivo []CardFechado `json:"aguardandoMotivo"`
	// Cards de upgrade sem registro de valor: movidos, mas o popup de valor
	// abre em sequência no frontend (mesmo fluxo da verificação de fechados).
	UpgradesPendentes []CardFechado `json:"upgradesPendentes"`
	Erros             []string      `json:"erros"`
	Coluna            string        `json:"coluna"`
}

// FecharSemVinculo move para a coluna Ticket Fechado todos os cards que não
// têm nenhum vínculo a ticket do 360 — cards soltos criados na mão ou cujo
// vínculo foi removido. É um disparo manual (botão), então cards que o usuário
// arrastou de volta da coluna de fechados são fechados de novo sem cerimônia;
// as colunas de negociação (assinatura/pagamento) e as colunas de fechamento
// continuam intocadas.
func (a *App) FecharSemVinculo() (ResultadoFecharSemVinculo, error) {
	ctx, cancel := context.WithTimeout(a.ctx, 60*time.Second)
	defer cancel()

	res := ResultadoFecharSemVinculo{
		Fechados:          []CardFechado{},
		AguardandoMotivo:  []CardFechado{},
		UpgradesPendentes: []CardFechado{},
		Erros:             []string{},
		Coluna:            ColunaTicketFechado,
	}

	if ok, err := a.colunas.Existe(ctx, ColunaTicketFechado); err == nil && !ok {
		if _, err := a.colunas.Add(ctx, ColunaTicketFechado); err != nil {
			return res, fmt.Errorf("não consegui criar a coluna %s: %w", ColunaTicketFechado, err)
		}
		a.garantirUpgradeUltimo(ctx)
	}

	ts, err := a.tickets.List(ctx)
	if err != nil {
		return res, err
	}
	vs, err := a.vinculos.ListTodos(ctx)
	if err != nil {
		return res, err
	}
	comVinculo := map[int64]bool{}
	for _, v := range vs {
		comVinculo[v.TicketID] = true
	}

	for _, t := range ts {
		// Já fechado ou em coluna de fechamento: fora.
		if ehColunaFechamento(t.ColunaAtual) {
			continue
		}
		// Negociação viva (assinatura/pagamento pendentes) não fecha nem sem vínculo.
		if colunaNegociacaoFechado(t.ColunaAtual) {
			continue
		}
		if comVinculo[t.ID] {
			res.Ficaram++
			continue
		}
		// Cancelamento obrigatório vale mesmo sem vínculo: o card pode estar
		// marcado como cancelamento por outro caminho. Sem motivo, fica para
		// o usuário fechar à mão pelo quadro.
		precisa, err := a.cancelamentoPendente(t.ID)
		if err != nil {
			res.Erros = append(res.Erros, fmt.Sprintf("card %d: falhou ao conferir cancelamento (%v)", t.ID, err))
			continue
		}
		if precisa {
			res.AguardandoMotivo = append(res.AguardandoMotivo, CardFechado{
				CardID:  t.ID,
				Cliente: t.NomeCliente,
				Motivo:  "cancelamento sem motivo registrado",
			})
			continue
		}
		upPend, _ := a.upgradePendente(t.ID)
		if upPend {
			if err := a.tickets.Move(ctx, t.ID, t.ColunaAtual, ColunaTicketFechado, a.contagemColuna(ColunaTicketFechado)); err != nil {
				res.Erros = append(res.Erros, fmt.Sprintf("card %d: falhou ao mover para %s (%v)", t.ID, ColunaTicketFechado, err))
				continue
			}
			res.UpgradesPendentes = append(res.UpgradesPendentes, CardFechado{
				CardID:  t.ID,
				Cliente: t.NomeCliente,
				Motivo:  "upgrade pendente",
			})
		} else if err := a.MoveTicket(t.ID, ColunaTicketFechado, a.contagemColuna(ColunaTicketFechado)); err != nil {
			// MoveTicket valida tudo de novo (coluna, guarda de cancelamento/
			// upgrade); falha de um card não interrompe o lote.
			if errors.Is(err, service.ErrCancelamentoSemMotivo) || errors.Is(err, service.ErrUpgradeSemRegistro) {
				res.AguardandoMotivo = append(res.AguardandoMotivo, CardFechado{
					CardID:  t.ID,
					Cliente: t.NomeCliente,
					Motivo:  "precisa de registro antes de fechar",
				})
				continue
			}
			res.Erros = append(res.Erros, fmt.Sprintf("card %d: falhou ao mover para %s (%v)", t.ID, ColunaTicketFechado, err))
			continue
		}
		res.Fechados = append(res.Fechados, CardFechado{
			CardID:  t.ID,
			Cliente: t.NomeCliente,
			Motivo:  "sem vínculo a ticket",
		})
	}
	return res, nil
}
