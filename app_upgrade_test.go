package main

import (
	"strconv"
	"testing"

	"rota-smart/internal/db"
)

func TestParseReaisParaCents(t *testing.T) {
	casos := []struct {
		in   string
		out  int64
		erro bool
	}{
		{"5000", 500000, false},
		{"5.000", 500000, false},
		{"5.000,50", 500050, false},
		{"1234.56", 123456, false},
		{"R$ 1.234,56", 123456, false},
		{"R$5000", 500000, false},
		{"0,5", 50, false},
		{"1.234,5678", 123456, false}, // centavos extras truncados
		{"", 0, true},
		{"abc", 0, true},
	}
	for _, c := range casos {
		got, err := parseReaisParaCents(c.in)
		if c.erro {
			if err == nil {
				t.Errorf("parseReaisParaCents(%q) deveria falhar, devolveu %d", c.in, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("parseReaisParaCents(%q): %v", c.in, err)
			continue
		}
		if got != c.out {
			t.Errorf("parseReaisParaCents(%q) = %d, queria %d", c.in, got, c.out)
		}
	}
}

func TestComissaoDe(t *testing.T) {
	// serviço 10.000,00 → 500,00 | parcela 1.000,00 → 750,00 | total 1.250,00
	if got := db.ComissaoDe(1000000, 100000); got != 125000 {
		t.Fatalf("ComissaoDe = %d, queria 125000", got)
	}
	if got := db.ComissaoDe(0, 0); got != 0 {
		t.Fatalf("ComissaoDe zerado = %d", got)
	}
}

func TestSalvarComissaoMoveParaUpgrade(t *testing.T) {
	a := newTestApp(t)
	tk, err := a.SaveTicket(exemploTicket())
	if err != nil {
		t.Fatalf("SaveTicket: %v", err)
	}

	c, err := a.SalvarComissao(tk.ID, 1000000, 200000, "upgrade de câmeras", "2026-10-28")
	if err != nil {
		t.Fatalf("SalvarComissao: %v", err)
	}
	// 5% de 10.000,00 = 500,00 + 75% de 2.000,00 = 1.500,00 → 2.000,00
	if c.ComissaoCents != 200000 {
		t.Fatalf("comissão = %d, queria 200000", c.ComissaoCents)
	}
	movido, err := a.tickets.Get(a.ctx, tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	if movido.ColunaAtual != ColunaUpgrade {
		t.Fatalf("card deveria ter ido para %s, está em %s", ColunaUpgrade, movido.ColunaAtual)
	}

	// upsert: sobrescreve, não duplica
	if _, err := a.SalvarComissao(tk.ID, 2000000, 0, "", "2026-10-29"); err != nil {
		t.Fatalf("upsert: %v", err)
	}
	cs, err := a.ListarComissoes()
	if err != nil {
		t.Fatal(err)
	}
	if len(cs) != 1 || cs[0].ValorServicoCents != 2000000 || cs[0].ValorParcelaCents != 0 {
		t.Fatalf("upsert falhou: %+v", cs)
	}

	// recebida → histórico
	rec, err := a.MarcarComissaoRecebida(tk.ID)
	if err != nil {
		t.Fatalf("MarcarComissaoRecebida: %v", err)
	}
	if !rec.Recebido || rec.RecebidoEm == "" {
		t.Fatalf("não marcou recebida: %+v", rec)
	}
}

func TestUpgradeUltimaColuna(t *testing.T) {
	a := newTestApp(t)
	cs, err := a.colunas.List(a.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if cs[len(cs)-1] != ColunaUpgrade {
		t.Fatalf("Upgrade deveria ser a última coluna, ordem: %v", cs)
	}

	// "Ticket Fechado" criada depois não pode passar na frente do Upgrade
	if _, err := a.colunas.Add(a.ctx, ColunaTicketFechado); err != nil {
		t.Fatal(err)
	}
	a.garantirUpgradeUltimo(a.ctx)
	cs, err = a.colunas.List(a.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if cs[len(cs)-1] != ColunaUpgrade {
		t.Fatalf("Upgrade deixou de ser a última: %v", cs)
	}
	if cs[len(cs)-2] != ColunaTicketFechado {
		t.Fatalf("Ticket Fechado deveria vir antes do Upgrade: %v", cs)
	}
}

func TestRegistrarComissaoTool(t *testing.T) {
	a := newTestApp(t)
	tk, err := a.SaveTicket(exemploTicket())
	if err != nil {
		t.Fatalf("SaveTicket: %v", err)
	}
	args := `{"ticketId":` + itoa64(tk.ID) + `,"valorServico":"5000","valorParcela":"800,00","observacoes":"teste","dataRegistro":"2026-10-28"}`
	res, resumo, err := a.ExecutarAgente(a.ctx, "registrar_comissao", args)
	if err != nil {
		t.Fatalf("registrar_comissao: %v", err)
	}
	if res == "" || resumo == "" {
		t.Fatalf("respostas vazias: %q / %q", res, resumo)
	}
	movido, err := a.tickets.Get(a.ctx, tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	if movido.ColunaAtual != ColunaUpgrade {
		t.Fatalf("card deveria estar em %s, está em %s", ColunaUpgrade, movido.ColunaAtual)
	}

	if _, _, err := a.ExecutarAgente(a.ctx, "comissao_recebida", `{"ticketId":`+itoa64(tk.ID)+`}`); err != nil {
		t.Fatalf("comissao_recebida: %v", err)
	}
	cs, err := a.ListarComissoes()
	if err != nil {
		t.Fatal(err)
	}
	if len(cs) != 1 || !cs[0].Recebido {
		t.Fatalf("histórico: %+v", cs)
	}
}

func itoa64(v int64) string {
	return strconv.FormatInt(v, 10)
}

func TestUpgradeFechamento(t *testing.T) {
	a := newTestApp(t)
	if _, err := a.colunas.Add(a.ctx, ColunaTicketFechado); err != nil {
		t.Fatal(err)
	}
	tk0 := exemploTicket()
	tk0.NomeCliente = "Cliente Upgrade Teste"
	tk0.ColunaAtual = "Fazer contato"
	tk, err := a.SaveTicket(tk0)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.vinculos.Upsert(a.ctx, tk.ID, "uuid-up-1", "9001", "Upgrade", ""); err != nil {
		t.Fatal(err)
	}
	// Movimento manual sem registro deve bloquear com UPGRADE_SEM_REGISTRO.
	if err := a.MoveTicket(tk.ID, ColunaTicketFechado, 0); err == nil {
		t.Fatalf("MoveTicket deveria bloquear upgrade sem registro")
	}
	// Registrar valores: venda 1000 (5%=50), comodato 200 (75%=150), serviço 300 (5%=15) => total 1500, comissão 215.
	up, err := a.SalvarUpgradeFechamento(tk.ID, 100000, 20000, 30000, false, "upgrade ok")
	if err != nil {
		t.Fatalf("SalvarUpgradeFechamento: %v", err)
	}
	if up.TotalCents != 150000 || up.ComissaoCents != 21500 {
		t.Fatalf("esperado total=150000 comissao=21500, obtido total=%d comissao=%d", up.TotalCents, up.ComissaoCents)
	}
	movido, err := a.tickets.Get(a.ctx, tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	if movido.ColunaAtual != ColunaTicketFechado {
		t.Fatalf("card deveria estar em %s, está em %s", ColunaTicketFechado, movido.ColunaAtual)
	}
	// Ticket sem venda: zera tudo.
	tk20 := exemploTicket()
	tk20.NomeCliente = "Cliente Upgrade Sem Venda"
	tk20.ColunaAtual = "Fazer contato"
	tk2, err := a.SaveTicket(tk20)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.vinculos.Upsert(a.ctx, tk2.ID, "uuid-up-2", "9002", "Upgrade", ""); err != nil {
		t.Fatal(err)
	}
	up2, err := a.SalvarUpgradeFechamento(tk2.ID, 5000, 0, 0, true, "desistiu")
	if err != nil {
		t.Fatalf("SalvarUpgradeFechamento semVenda: %v", err)
	}
	if !up2.SemVenda || up2.TotalCents != 0 || up2.ComissaoCents != 0 {
		t.Fatalf("semVenda deveria zerar valores: %+v", up2)
	}
	// Detecta também "Ampliação" e "Adição" no título/assunto.
	for i, titulo := range []string{"Ampliação de câmeras", "Adição de sensor"} {
		tx := exemploTicket()
		tx.NomeCliente = "Cliente " + titulo
		tx.ColunaAtual = "Fazer contato"
		created, err := a.SaveTicket(tx)
		if err != nil {
			t.Fatal(err)
		}
		if err := a.vinculos.Upsert(a.ctx, created.ID, "uuid-tit-"+itoa64(int64(i)), "910"+itoa64(int64(i)), titulo, ""); err != nil {
			t.Fatal(err)
		}
		if err := a.MoveTicket(created.ID, ColunaTicketFechado, 0); err == nil {
			t.Fatalf("MoveTicket deveria bloquear %q sem registro", titulo)
		}
	}
}
