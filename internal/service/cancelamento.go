package service

import (
	"errors"
	"strings"
)

// Regras do cancelamento obrigatório: todo card com ticket de assunto
// "Cancelamento" precisa de motivo + resultado antes de entrar em
// "Ticket Fechado".

// Resultados válidos do cancelamento.
const (
	CancelamentoReversao   = "reversao"      // cliente reverteu, ficou
	CancelamentoPerda      = "perda"         // cancelamento confirmado, cliente saiu
	CancelamentoTratamento = "em_tratamento" // ainda tratando, ticket em aberto (lista colada)
)

// ErrCancelamentoSemMotivo bloqueia o fechamento: a mensagem carrega o marcador
// CANCELAMENTO_SEM_MOTIVO para o frontend abrir o diálogo de motivo.
var ErrCancelamentoSemMotivo = errors.New(
	"CANCELAMENTO_SEM_MOTIVO: este card tem ticket de cancelamento — escolha o motivo (reversão ou perda) antes de fechar")

// ErrUpgradeSemRegistro bloqueia o fechamento manual de cards de upgrade
// até o usuário informar os valores de venda/comodato/serviço (ou sem venda).
var ErrUpgradeSemRegistro = errors.New(
	"UPGRADE_SEM_REGISTRO: informe os valores do upgrade antes de fechar o ticket")

// CancelamentoResultadoValido confere o resultado marcado no fechamento
// (em_tratamento só entra pela lista colada — nunca pela trava de fechamento).
func CancelamentoResultadoValido(r string) bool {
	return r == CancelamentoReversao || r == CancelamentoPerda || r == CancelamentoTratamento
}

// AssuntoCancelamento diz se o assunto do vínculo é de cancelamento — sem
// olhar caixa/acento e tolerando texto em volta ("cancelamento de internet").
func AssuntoCancelamento(assunto string) bool {
	return strings.Contains(normalizar(assunto), "cancelamento")
}
