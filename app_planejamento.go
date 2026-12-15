package main

// Planejamento de contatos no app: camada de planejamento POR CIMA do CRM 360.
// REGRA (14/12/2026): somente LEITURA no 360 — o app lê a fila de tickets com
// a sessão local (mesma de sempre) e envia o lote pronto ao site, que grava
// só no banco da nuvem. Nenhuma função aqui escreve no 360; mover card lá é
// sempre manual do usuário.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"rota-smart/internal/contasync"
)

// ---------- tipos espelhando o JSON da API do site ----------

type ItemPlanejamento struct {
	ID          int64  `json:"id"`
	UsuarioID   string `json:"usuario_id"`
	Ticket360ID string `json:"ticket_360_id,omitempty"`
	NomeCliente string `json:"nome_cliente"`
	Assunto     string `json:"assunto"`
	Responsavel string `json:"responsavel"`
	FocoHoje    bool   `json:"foco_hoje"`
	Ordem       int    `json:"ordem"`
	Status      string `json:"status"`
}

type TarefaContato struct {
	ID        int64  `json:"id"`
	ItemID    int64  `json:"item_id"`
	Texto     string `json:"texto"`
	Prazo     string `json:"prazo,omitempty"`
	Concluida bool   `json:"concluida"`
	CriadoEm  string `json:"criado_em"`
}

type ObservacaoPlanejamento struct {
	ID       int64  `json:"id"`
	ItemID   int64  `json:"item_id"`
	Autor    string `json:"autor"`
	Texto    string `json:"texto"`
	CriadoEm string `json:"criado_em"`
}

type ResumoImportPlanejamento struct {
	Importados int `json:"importados"`
	Lidos      int `json:"lidos"`
}

// CandidatoImportPlanejamento é um item que o 360 oferece na prévia seletiva
// (novo=false = já está no planejamento).
type CandidatoImportPlanejamento struct {
	Ticket360ID     string `json:"ticket_360_id,omitempty"`
	Negociacao360ID string `json:"negociacao_360_id,omitempty"`
	NomeCliente     string `json:"nome_cliente"`
	Assunto         string `json:"assunto"`
	Responsavel     string `json:"responsavel"`
	Novo            bool   `json:"novo"`
}

// ItemLoteImportPlanejamento é um candidato escolhido na prévia, pronto pro lote.
type ItemLoteImportPlanejamento struct {
	Ticket360ID     string `json:"ticket_360_id,omitempty"`
	Negociacao360ID string `json:"negociacao_360_id,omitempty"`
	NomeCliente     string `json:"nome_cliente"`
	Assunto         string `json:"assunto"`
	Responsavel     string `json:"responsavel"`
}

// sitePlanejamento chama a API do site com o token da conta (mesma via dos
// cancelamentos). saida pode ser nil.
func (a *App) sitePlanejamento(metodo, caminho string, corpo, saida any) error {
	tok, err := lerTokenConta()
	if err != nil || tok == "" {
		return fmt.Errorf("o app não está conectado à conta — conecte para usar o planejamento")
	}
	var leitor io.Reader
	if corpo != nil {
		b, err := json.Marshal(corpo)
		if err != nil {
			return err
		}
		leitor = bytes.NewReader(b)
	}
	ctxHttp, cancelHttp := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancelHttp()
	req, err := http.NewRequestWithContext(ctxHttp, metodo, contasync.URLPadrao+caminho, leitor)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("site não respondeu: %w", err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var erroBody struct {
			Erro string `json:"erro"`
		}
		msg := strings.TrimSpace(string(b))
		if json.Unmarshal(b, &erroBody) == nil && erroBody.Erro != "" {
			msg = erroBody.Erro
		}
		return fmt.Errorf("site recusou (%d): %s", resp.StatusCode, msg)
	}
	if saida == nil {
		return nil
	}
	return json.Unmarshal(b, saida)
}

// PlanejamentoListar traz os itens ativos do planejamento (da nuvem).
func (a *App) PlanejamentoListar() ([]ItemPlanejamento, error) {
	var itens []ItemPlanejamento
	if err := a.sitePlanejamento(http.MethodGet, "/planejamento", nil, &itens); err != nil {
		return nil, err
	}
	return itens, nil
}

// PlanejamentoTarefas traz todas as tarefas do planejamento (o frontend agrupa).
func (a *App) PlanejamentoTarefas() ([]TarefaContato, error) {
	var tarefas []TarefaContato
	if err := a.sitePlanejamento(http.MethodGet, "/planejamento/tarefas", nil, &tarefas); err != nil {
		return nil, err
	}
	return tarefas, nil
}

// PlanejamentoAlterarItem muda assunto/foco_hoje/status/ordem de um item.
func (a *App) PlanejamentoAlterarItem(id int64, campo, valor string) (ItemPlanejamento, error) {
	var item ItemPlanejamento
	corpo := map[string]string{"campo": campo, "valor": valor}
	err := a.sitePlanejamento(http.MethodPatch, fmt.Sprintf("/planejamento/%d", id), corpo, &item)
	return item, err
}

// PlanejamentoTarefaCriar adiciona uma tarefa ao item.
func (a *App) PlanejamentoTarefaCriar(itemID int64, texto, prazo string) (TarefaContato, error) {
	var t TarefaContato
	corpo := map[string]string{"texto": texto}
	if prazo != "" {
		corpo["prazo"] = prazo
	}
	err := a.sitePlanejamento(http.MethodPost, fmt.Sprintf("/planejamento/%d/tarefas", itemID), corpo, &t)
	return t, err
}

// PlanejamentoTarefaConcluir marca/desmarca a conclusão.
func (a *App) PlanejamentoTarefaConcluir(id int64, concluida bool) error {
	valor := "nao"
	if concluida {
		valor = "sim"
	}
	return a.sitePlanejamento(http.MethodPatch, fmt.Sprintf("/planejamento/tarefas/%d", id),
		map[string]string{"campo": "concluida", "valor": valor}, nil)
}

// PlanejamentoTarefaApagar remove uma tarefa.
func (a *App) PlanejamentoTarefaApagar(id int64) error {
	return a.sitePlanejamento(http.MethodDelete, fmt.Sprintf("/planejamento/tarefas/%d", id), nil, nil)
}

// PlanejamentoObservacoes lista as observações de um item.
func (a *App) PlanejamentoObservacoes(itemID int64) ([]ObservacaoPlanejamento, error) {
	var obs []ObservacaoPlanejamento
	err := a.sitePlanejamento(http.MethodGet, fmt.Sprintf("/planejamento/%d/observacoes", itemID), nil, &obs)
	return obs, err
}

// PlanejamentoObservacaoCriar anota uma observação de planejamento.
func (a *App) PlanejamentoObservacaoCriar(itemID int64, texto string) (ObservacaoPlanejamento, error) {
	var o ObservacaoPlanejamento
	err := a.sitePlanejamento(http.MethodPost, fmt.Sprintf("/planejamento/%d/observacoes", itemID),
		map[string]string{"texto": texto}, &o)
	return o, err
}

// PlanejamentoImportarDo360 lê a fila de tickets ABERTOS do 360 (leitura,
// sessão local) e envia o lote ao site, que grava os novos no planejamento.
// Idempotente: rodar de novo não duplica.
func (a *App) PlanejamentoImportarDo360() (ResumoImportPlanejamento, error) {
	var res ResumoImportPlanejamento
	c := a.rotaAtual()
	if c == nil {
		return res, fmt.Errorf("sem sessão do 360 — conecte antes de importar")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	type itemLote struct {
		Ticket360ID     string `json:"ticket_360_id"`
		Negociacao360ID string `json:"negociacao_360_id"`
		NomeCliente     string `json:"nome_cliente"`
		Assunto         string `json:"assunto"`
	}
	var itens []itemLote
	vistos := map[string]bool{}
	// Fila de tickets PRIMEIRO: além de virar itens, fornece o dicionário
	// número→ASSUNTO DO TICKET (o mesmo filtro "Assunto do ticket" do funil),
	// que os cards do CRM usam para formar os grupos do mapa.
	assuntoPorTicket := map[string]string{}
	for page := 1; page <= 3; page++ { // até 300 tickets abertos
		tickets, _, err := c.TicketsDaFila(ctx, "em_aberto", page, 100)
		if err != nil {
			return res, fmt.Errorf("leitura da fila do 360 falhou: %w", err)
		}
		for _, t := range tickets {
			if t.AssuntoNome != "" && t.Numero != "" {
				assuntoPorTicket[t.Numero] = t.AssuntoNome
			}
			if t.ID == "" || vistos["tk:"+t.ID] {
				continue
			}
			vistos["tk:"+t.ID] = true
			nome := strings.TrimSpace(t.Solicitante)
			if nome == "" {
				nome = strings.TrimSpace(t.Titulo)
			}
			if nome == "" {
				nome = "sem nome"
			}
			itens = append(itens, itemLote{
				Ticket360ID: t.ID,
				NomeCliente: nome,
				Assunto:     t.AssuntoNome,
			})
		}
		if len(tickets) < 100 {
			break
		}
	}
	// Negociações do CRM: cards abertos de todos os funis (leitura) — assim
	// cards sem ticket também entram no planejamento. O assunto é o do ticket
	// de origem; sem ticket na fila, cai para a etapa do funil.
	if funis, _, _, err := c.FunisCRM(ctx); err == nil {
		for _, f := range funis {
			pag, err := c.NegociacoesCRM(ctx, f.ID, "aberta")
			if err != nil {
				slog.Warn("negociações do CRM no import", "funil", f.Nome, "err", err)
				continue
			}
			for _, n := range pag.Itens {
				if n.ID == "" || vistos["crm:"+n.ID] {
					continue
				}
				vistos["crm:"+n.ID] = true
				nome := strings.TrimSpace(n.ClienteNome)
				if nome == "" {
					nome = strings.TrimSpace(n.Titulo)
				}
				if nome == "" {
					nome = "sem nome"
				}
				assunto := ""
				if n.TicketNumero != nil {
					assunto = assuntoPorTicket[strings.TrimPrefix(*n.TicketNumero, "#")]
				}
				if assunto == "" {
					assunto = n.EtapaNome
				}
				itens = append(itens, itemLote{
					Negociacao360ID: n.ID,
					NomeCliente:     nome,
					Assunto:         assunto,
				})
			}
		}
	} else {
		slog.Warn("funis do CRM no import do planejamento", "err", err)
	}
	err := a.sitePlanejamento(http.MethodPost, "/planejamento/importar-lote", map[string]any{"itens": itens}, &res)
	if err != nil {
		return res, err
	}
	slog.Info("planejamento importado do 360", "lidos", res.Lidos, "novos", res.Importados)
	return res, nil
}

// PlanejamentoImportarPrevia devolve o que o 360 oferece (tickets + cards do
// CRM) marcando o que JÁ está no planejamento — a prévia seletiva. Só leitura.
func (a *App) PlanejamentoImportarPrevia() ([]CandidatoImportPlanejamento, error) {
	var candidatos []CandidatoImportPlanejamento
	err := a.sitePlanejamento(http.MethodPost, "/planejamento/importar-previa",
		map[string]string{"fonte": "ambas"}, &candidatos)
	return candidatos, err
}

// PlanejamentoImportarLote grava apenas os itens escolhidos na prévia.
func (a *App) PlanejamentoImportarLote(itens []ItemLoteImportPlanejamento) (ResumoImportPlanejamento, error) {
	var res ResumoImportPlanejamento
	err := a.sitePlanejamento(http.MethodPost, "/planejamento/importar-lote",
		map[string]any{"itens": itens}, &res)
	return res, err
}
