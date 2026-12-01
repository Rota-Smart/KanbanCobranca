package main

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"rota-smart/internal/rota360"
)

// TestGetHoje monta as partes do painel "Hoje" a partir de um 360 simulado:
// quem está devendo meta, visitas sem baixa, liberações e negociações paradas.
func TestGetHoje(t *testing.T) {
	a := newTestApp(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/crm/prospeccoes/painel":
			_, _ = w.Write([]byte(`{"ranking":[
				{"nome":"Cristian","isento":false,"fechados":12,"semana":{"realizado":2,"metaCobrada":5,"metaPeriodo":25,"divida":3},"mes":{"realizado":2,"metaPeriodo":110}},
				{"nome":"Luis","isento":true,"semana":{"realizado":0,"metaCobrada":0,"metaPeriodo":0,"divida":0},"mes":{}}]}`))
		case "/api/crm/visitas":
			if r.URL.Query().Get("ini") == "" || r.URL.Query().Get("fim") == "" {
				t.Errorf("visitas sem período: %s", r.URL.RawQuery)
			}
			_, _ = w.Write([]byte(`{"visitas":[
				{"cliente_nome":"PAOLA","consultor_nome":"Luis","prevista_em":"2026-12-01T09:00:00","realizada_em":null},
				{"cliente_nome":"FEITA","consultor_nome":"Luis","prevista_em":"2026-12-01T08:00:00","realizada_em":"2026-12-01T08:30:00"}]}`))
		case "/api/crm/unicidade/tentativas":
			_, _ = w.Write([]byte(`{"mes":"2026-12","cards":{"pedidos_pendentes":2}}`))
		case "/api/crm/aprovacoes/pendentes/contagem":
			_, _ = w.Write([]byte(`{"total":1}`))
		case "/api/crm/negociacoes":
			if r.URL.Query().Get("status") != "aberta" {
				t.Errorf("negociações deveriam ser abertas: %s", r.URL.RawQuery)
			}
			_, _ = w.Write([]byte(`{"total":3,"itens":[
				{"titulo":"NOVA","etapa_nome":"Oportunidade","responsavel_nome":"Julio","dias_na_etapa":0,"exige_acao":null},
				{"titulo":"PARADA","etapa_nome":"Contrato enviado","responsavel_nome":"Thiago","dias_na_etapa":7,
				 "exige_acao":{"motivos":["sem_tarefa_pendente","esfriando"]}},
				{"titulo":"COM TAREFA","etapa_nome":"Visita agendada","responsavel_nome":"Thiago","dias_na_etapa":1,
				 "exige_acao":{"motivos":["esfriando"]},
				 "proxima_tarefa":{"titulo":"Visita de orçamento","prevista_em":"2026-11-30T08:00:00","atrasada":true}}]}`))
		case "/api/crm/metas-qualidade":
			_, _ = w.Write([]byte(`{"linhas":[{"itens":{"fechados":{"meta":null}}}],"equipe":{}}`))
		default:
			t.Errorf("caminho inesperado: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	a.rota = rota360.NovoClienteEmBase(&rota360.Cookie{Nome: "sess", Valor: "x"}, srv.URL)

	h, err := a.GetHoje(true)
	if err != nil {
		t.Fatalf("GetHoje: %v", err)
	}
	if len(h.Erros) != 0 {
		t.Fatalf("partes com erro: %v", h.Erros)
	}
	if h.Devendo != 1 || len(h.Equipe) != 2 || h.Equipe[0].Nome != "Cristian" || h.Equipe[0].Divida != 3 {
		t.Errorf("equipe inesperada: %+v (devendo %d)", h.Equipe, h.Devendo)
	}
	if len(h.VisitasSemBaixa) != 1 || h.VisitasSemBaixa[0].Cliente != "PAOLA" || h.VisitasHoje != 2 {
		t.Errorf("visitas inesperadas: %+v / hoje %d", h.VisitasSemBaixa, h.VisitasHoje)
	}
	if h.Liberacoes != 3 || h.UnicidadePend != 2 || h.AprovacoesPend != 1 {
		t.Errorf("liberações: %d (uni %d, apr %d)", h.Liberacoes, h.UnicidadePend, h.AprovacoesPend)
	}
	if h.Abertas != 3 || h.ExigemAcao != 2 || len(h.Negociacoes) != 2 {
		t.Fatalf("negociações: abertas %d exigem %d lista %d", h.Abertas, h.ExigemAcao, len(h.Negociacoes))
	}
	if h.Negociacoes[0].Titulo != "PARADA" || h.Negociacoes[0].Motivos != "sem tarefa pendente, esfriando" || h.Negociacoes[0].Tarefa != "" {
		t.Errorf("a mais parada deveria vir primeiro: %+v", h.Negociacoes[0])
	}
	if got := h.Negociacoes[1]; got.Tarefa != "Visita de orçamento" || got.TarefaQuando != "2026-11-30 08:00 (atrasada)" {
		t.Errorf("tarefa inesperada: %+v", got)
	}
	if h.QualidadeSemMeta != 1 {
		t.Errorf("qualidade sem meta: %d", h.QualidadeSemMeta)
	}
}

// Sem sessão do 360 o painel não carrega — o app pede login.
func TestGetHojeSemSessao(t *testing.T) {
	a := newTestApp(t)
	a.rota = nil
	if _, err := a.GetHoje(true); err == nil {
		t.Fatal("deveria devolver erro sem sessão")
	}
}
