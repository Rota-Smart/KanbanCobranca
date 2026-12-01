package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"rota-smart/internal/db"
	"rota-smart/internal/rota360"
)

// appComConfig liga o repo de config (o startup faz; o newTestApp não).
func appComConfig(t *testing.T) *App {
	t.Helper()
	a := newTestApp(t)
	a.config = db.NewConfigRepo(a.db)
	return a
}

// TestVerificarFunilCRMFluxo reproduz o cenário real do vigia contra um 360
// simulado: 1ª leitura é base (só grava estado), a negociação sai de "Não
// atendido" para "Tentativa de contato" entre duas leituras e o card do
// cliente aparece em "Fazer contato" (criado ou movido).
func TestVerificarFunilCRMFluxo(t *testing.T) {
	a := appComConfig(t)

	etapaNeg := "e1" // etapa atual da negociação no "360"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/crm/funis":
			_, _ = w.Write([]byte(`{"funis":[{"id":"f1","nome":"Comercial"}],"etapas":[
				{"id":"e1","funil_id":"f1","nome":"Não atendido"},
				{"id":"e2","funil_id":"f1","nome":"Tentativa de contato"}]}`))
		case "/api/crm/negociacoes":
			if r.URL.Query().Get("status") != "aberta" {
				t.Errorf("negociações deveriam ser abertas: %s", r.URL.RawQuery)
			}
			_, _ = w.Write([]byte(`{"total":1,"itens":[
				{"id":"neg-77","funil_id":"f1","etapa_id":"` + etapaNeg + `",
				 "etapa_nome":"etapa","titulo":"Ticket #900 · Outro",
				 "cliente_nome":"30991 - CLIENTE FLUXO","cod_cliente_service":30991}]}`))
		default:
			t.Errorf("caminho inesperado: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	a.rota = rota360.NovoClienteEmBase(&rota360.Cookie{Nome: "sess", Valor: "x"}, srv.URL)
	verificar := func() string {
		t.Helper()
		resumo, err := a.verificarFunilCRM()
		if err != nil {
			t.Fatalf("verificarFunilCRM: %v", err)
		}
		return resumo
	}
	card := func() *struct {
		Coluna string
	} {
		t.Helper()
		c, err := a.tickets.GetPorCodService(a.ctx, "30991")
		if err != nil {
			t.Fatalf("GetPorCodService: %v", err)
		}
		if c == nil {
			return nil
		}
		return &struct{ Coluna string }{Coluna: c.ColunaAtual}
	}

	// 1ª leitura (base): negociação em "Não atendido" — só grava estado,
	// nada é criado nem movido.
	if resumo := verificar(); resumo != "" {
		t.Fatalf("1ª leitura deveria ser base, veio %q", resumo)
	}
	if c := card(); c != nil {
		t.Fatalf("1ª leitura não deveria criar card: %+v", c)
	}
	if bruto := a.configGet(a.ctx, cfgCrmWatchEstado); !strings.Contains(bruto, `"neg-77":"e1"`) {
		t.Fatalf("estado não gravado: %q", bruto)
	}

	// Negociação sai de "Não atendido" para "Tentativa de contato" entre
	// duas leituras → card criado em "Fazer contato".
	etapaNeg = "e2"
	resumo := verificar()
	if !strings.Contains(resumo, "criado") {
		t.Fatalf("esperava criação, veio %q", resumo)
	}
	if c := card(); c == nil || c.Coluna != "Fazer contato" {
		t.Fatalf("card deveria estar em Fazer contato: %+v", c)
	}

	// Leituras seguintes não mexem: card já na coluna certa.
	if resumo := verificar(); resumo != "" {
		t.Fatalf("leitura repetida deveria ser no-op, veio %q", resumo)
	}
	// Card movido para outra coluna + negociação volta e refaz a transição
	// (novo ciclo e1→e2): vigia traz o card de volta.
	if err := a.MoveTicket(mustCardID(t, a, "30991"), "Negociando", 0); err != nil {
		t.Fatalf("mover p/ Negociando: %v", err)
	}
	etapaNeg = "e1"
	if resumo := verificar(); resumo != "" {
		t.Fatalf("voltar pra e1 não deveria mexer, veio %q", resumo)
	}
	etapaNeg = "e2"
	resumo = verificar()
	if !strings.Contains(resumo, "movido") {
		t.Fatalf("esperava movimento, veio %q", resumo)
	}
	if c := card(); c == nil || c.Coluna != "Fazer contato" {
		t.Fatalf("card deveria voltar p/ Fazer contato: %+v", c)
	}

	// App fechado durante a mudança: estado anterior e1 salvo, negociação
	// já está em e2 na 1ª leitura pós-abertura → o vigia AGENTA o card
	// (base só vale quando não há estado nenhum).
	a.cardApagarSeExistir(t, "30991")
	_ = a.config.Set(a.ctx, cfgCrmWatchEstado, `{"neg-77":"e1"}`)
	resumo = verificar()
	if !strings.Contains(resumo, "criado") {
		t.Fatalf("mudança enquanto fechado deveria ser agendada, veio %q", resumo)
	}
	if c := card(); c == nil || c.Coluna != "Fazer contato" {
		t.Fatalf("card pós-reabertura deveria estar em Fazer contato: %+v", c)
	}
}

// mustCardID devolve o id do card pelo código service (falha o teste se não houver).
func mustCardID(t *testing.T, a *App, cod string) int64 {
	t.Helper()
	c, err := a.tickets.GetPorCodService(a.ctx, cod)
	if err != nil || c == nil {
		t.Fatalf("card %s: %+v, err=%v", cod, c, err)
	}
	return c.ID
}

// cardApagarSeExistir apaga o card do código service (simula quadro sem o card).
func (a *App) cardApagarSeExistir(t *testing.T, cod string) {
	t.Helper()
	c, err := a.tickets.GetPorCodService(a.ctx, cod)
	if err != nil || c == nil {
		return
	}
	if err := a.DeleteTicket(c.ID); err != nil {
		t.Fatalf("apagar card %s: %v", cod, err)
	}
}

// TestVerificarFunilCRMPrimeiraLeituraSemEstado: sem estado nenhum salvo e a
// negociação JÁ em "Tentativa de contato" (app aberto depois da mudança com
// base vazia), a 1ª leitura só grava o snapshot — não cria nem move card.
func TestVerificarFunilCRMPrimeiraLeituraSemEstado(t *testing.T) {
	a := appComConfig(t)
	etapaNeg := "e2"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/crm/funis":
			_, _ = w.Write([]byte(`{"funis":[],"etapas":[
				{"id":"e1","nome":"Não atendido"},
				{"id":"e2","nome":"Tentativa de contato"}]}`))
		case "/api/crm/negociacoes":
			_, _ = w.Write([]byte(`{"total":1,"itens":[
				{"id":"neg-77","etapa_id":"` + etapaNeg + `","titulo":"T",
				 "cliente_nome":"30991 - CLIENTE FLUXO","cod_cliente_service":30991}]}`))
		default:
			t.Errorf("caminho inesperado: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	a.rota = rota360.NovoClienteEmBase(&rota360.Cookie{Nome: "sess", Valor: "x"}, srv.URL)

	resumo, err := a.verificarFunilCRM()
	if err != nil {
		t.Fatalf("verificarFunilCRM: %v", err)
	}
	if resumo != "" {
		t.Fatalf("1ª leitura sem estado não deveria agir, veio %q", resumo)
	}
	if c, _ := a.tickets.GetPorCodService(a.ctx, "30991"); c != nil {
		t.Fatalf("nada deveria ser criado: %+v", c)
	}

	// Depois da base, uma negociação que entra DIRETO em e2 (nunca vista em
	// e1) também não dispara: só transição e1→e2 conta.
	resumo, err = a.verificarFunilCRM()
	if err != nil || resumo != "" {
		t.Fatalf("negociação nova direto em e2 não deveria disparar: %q err=%v", resumo, err)
	}
}

// TestVerificarFunilCRMRetentaFalha: falha ao garantir o card NÃO consome a
// transição — o snapshot mantém a etapa anterior e a leitura seguinte re-tenta.
func TestVerificarFunilCRMRetentaFalha(t *testing.T) {
	a := appComConfig(t)
	etapaNeg := "e1"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/crm/funis":
			_, _ = w.Write([]byte(`{"funis":[],"etapas":[
				{"id":"e1","nome":"Não atendido"},
				{"id":"e2","nome":"Tentativa de contato"}]}`))
		case "/api/crm/negociacoes":
			_, _ = w.Write([]byte(`{"total":1,"itens":[
				{"id":"neg-99","etapa_id":"` + etapaNeg + `","titulo":"T",
				 "cliente_nome":"51234 - CLIENTE RETENTA","cod_cliente_service":51234}]}`))
		default:
			t.Errorf("caminho inesperado: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	a.rota = rota360.NovoClienteEmBase(&rota360.Cookie{Nome: "sess", Valor: "x"}, srv.URL)

	if resumo, err := a.verificarFunilCRM(); err != nil || resumo != "" {
		t.Fatalf("base: %q err=%v", resumo, err)
	}

	// transição e1→e2 com o garantidor falhando: nada é criado e o snapshot
	// mantém e1 (a transição não foi consumida).
	etapaNeg = "e2"
	original := crmWatchGarantirFn
	crmWatchGarantirFn = func(*App, rota360.NegociacaoCRM) (string, error) {
		return "", errors.New("falha forçada")
	}
	resumo, err := a.verificarFunilCRM()
	crmWatchGarantirFn = original
	if err != nil || resumo != "" {
		t.Fatalf("falha deveria ser engolida com aviso: %q err=%v", resumo, err)
	}
	if c, _ := a.tickets.GetPorCodService(a.ctx, "51234"); c != nil {
		t.Fatalf("nada deveria ser criado na falha: %+v", c)
	}
	if bruto := a.configGet(a.ctx, cfgCrmWatchEstado); !strings.Contains(bruto, `"neg-99":"e1"`) {
		t.Fatalf("snapshot deveria manter a etapa anterior (e1): %q", bruto)
	}

	// garantidor de volta ao normal: a leitura seguinte re-tenta e cria.
	resumo, err = a.verificarFunilCRM()
	if err != nil || !strings.Contains(resumo, "criado") {
		t.Fatalf("re-tentativa deveria criar o card: %q err=%v", resumo, err)
	}
	if c, _ := a.tickets.GetPorCodService(a.ctx, "51234"); c == nil || c.ColunaAtual != "Fazer contato" {
		t.Fatalf("card deveria estar em Fazer contato: %+v", c)
	}
}
