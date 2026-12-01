// "Hoje" do gestor: o que exige ação AGORA, reunido numa tela — quem está
// devendo meta, visitas sem baixa, liberações esperando, negociações paradas
// e cancelamentos em tratamento. Só leitura; escopo (equipe/unidade) vem
// pronto do 360 pelo cookie. Cada parte falha sozinha (Erro preenchido) sem
// derrubar as outras. Cache de 45s em memória: o 360 limita a 60 consultas/min.
package main

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"

	"rota-smart/internal/rota360"
)

// HojeParce é o resumo de uma pessoa da equipe na meta da semana.
type HojeParce struct {
	Nome         string `json:"nome"`
	Isento       bool   `json:"isento"`
	Realizado    int    `json:"realizado"`
	MetaCobrada  int    `json:"metaCobrada"`
	MetaPeriodo  int    `json:"metaPeriodo"`
	Divida       int    `json:"divida"`
	RealizadoMes int    `json:"realizadoMes"`
	MetaMes      int    `json:"metaMes"`
	Fechados     int    `json:"fechados"`
}

// HojeVisita é uma visita do dia ainda sem baixa.
type HojeVisita struct {
	Cliente   string `json:"cliente"`
	Consultor string `json:"consultor"`
	Prevista  string `json:"prevista"`
	Situacao  string `json:"situacao"`
}

// HojeNegociacao é uma negociação que exige ação (sem tarefa ou esfriando).
type HojeNegociacao struct {
	Titulo       string `json:"titulo"`
	Etapa        string `json:"etapa"`
	Consultor    string `json:"consultor"`
	DiasNaEtapa  int    `json:"diasNaEtapa"`
	Motivos      string `json:"motivos"`
	Tarefa       string `json:"tarefa"`
	TarefaQuando string `json:"tarefaQuando"`
}

// Hoje é o payload de GetHoje.
type Hoje struct {
	// Devendo = consultores não isentos com dívida na semana.
	Equipe           []HojeParce      `json:"equipe"`
	Devendo          int              `json:"devendo"`
	VisitasSemBaixa  []HojeVisita     `json:"visitasSemBaixa"`
	VisitasHoje      int              `json:"visitasHoje"`
	Liberacoes       int              `json:"liberacoes"`
	UnicidadePend    int              `json:"unicidadePend"`
	AprovacoesPend   int              `json:"aprovacoesPend"`
	Negociacoes      []HojeNegociacao `json:"negociacoes"`
	Abertas          int              `json:"abertas"`
	ExigemAcao       int              `json:"exigemAcao"`
	QualidadeSemMeta int              `json:"qualidadeSemMeta"`
	// Cancelamentos do nosso kanban.
	EmTratamento int `json:"emTratamento"`
	Revertidos   int `json:"revertidos"`
	// Erro de cada parte (vazio = ok); o painel mostra o aviso na seção.
	Erros        map[string]string `json:"erros"`
	AtualizadoEm time.Time         `json:"atualizadoEm"`
}

const hojeCache = 45 * time.Second

var (
	hojeMu    sync.Mutex
	hojeValor *Hoje
	hojeEm    time.Time
)

// GetHoje devolve o painel "Hoje". Serve do cache de 45s quando a sessão do
// 360 é a mesma; com forcar=true ignora o cache (botão ↻).
func (a *App) GetHoje(forcar bool) (*Hoje, error) {
	c := a.rotaAtual()
	if c == nil || !c.Autenticado() {
		return nil, rota360.ErrSemSessao
	}
	hojeMu.Lock()
	if !forcar && hojeValor != nil && time.Since(hojeEm) < hojeCache {
		v := hojeValor
		hojeMu.Unlock()
		return v, nil
	}
	hojeMu.Unlock()

	h := &Hoje{
		Equipe:          []HojeParce{},
		VisitasSemBaixa: []HojeVisita{},
		Negociacoes:     []HojeNegociacao{},
		Erros:           map[string]string{},
		AtualizadoEm:    time.Now(),
	}
	ctx, cancel := context.WithTimeout(a.ctx, 25*time.Second)
	defer cancel()

	hojeISO := time.Now().Format("2006-01-02")
	var wg sync.WaitGroup
	var mu sync.Mutex
	falha := func(partes ...string) {
		mu.Lock()
		defer mu.Unlock()
		for _, p := range partes {
			h.Erros[p] = "não foi possível carregar"
		}
	}

	// 1) Meta da semana por consultor (prospecção).
	wg.Add(1)
	go func() {
		defer wg.Done()
		var r struct {
			Ranking []struct {
				Nome     string `json:"nome"`
				Isento   bool   `json:"isento"`
				Fechados int    `json:"fechados"`
				Semana   struct {
					Realizado   int `json:"realizado"`
					MetaCobrada int `json:"metaCobrada"`
					MetaPeriodo int `json:"metaPeriodo"`
					Divida      int `json:"divida"`
				} `json:"semana"`
				Mes struct {
					Realizado   int `json:"realizado"`
					MetaPeriodo int `json:"metaPeriodo"`
				} `json:"mes"`
			} `json:"ranking"`
		}
		if err := c.Ler(ctx, "/api/crm/prospeccoes/painel", &r); err != nil {
			falha("equipe")
			return
		}
		equipe := make([]HojeParce, 0, len(r.Ranking))
		devendo := 0
		for _, x := range r.Ranking {
			p := HojeParce{Nome: x.Nome, Isento: x.Isento, Realizado: x.Semana.Realizado, MetaCobrada: x.Semana.MetaCobrada,
				MetaPeriodo: x.Semana.MetaPeriodo, Divida: x.Semana.Divida, RealizadoMes: x.Mes.Realizado, MetaMes: x.Mes.MetaPeriodo, Fechados: x.Fechados}
			if !p.Isento && p.Divida > 0 {
				devendo++
			}
			equipe = append(equipe, p)
		}
		sort.Slice(equipe, func(i, j int) bool { return equipe[i].Divida > equipe[j].Divida })
		mu.Lock()
		h.Equipe, h.Devendo = equipe, devendo
		mu.Unlock()
	}()

	// 2) Visitas do dia: agenda contra execução.
	wg.Add(1)
	go func() {
		defer wg.Done()
		var r struct {
			Visitas []struct {
				ClienteNome   string  `json:"cliente_nome"`
				ConsultorNome string  `json:"consultor_nome"`
				PrevistaEm    string  `json:"prevista_em"`
				RealizadaEm   *string `json:"realizada_em"`
			} `json:"visitas"`
		}
		if err := c.Ler(ctx, "/api/crm/visitas?ini="+hojeISO+"&fim="+hojeISO, &r); err != nil {
			falha("visitas")
			return
		}
		lista := make([]HojeVisita, 0, len(r.Visitas))
		agora := time.Now()
		for _, v := range r.Visitas {
			quando, _ := time.Parse(time.RFC3339, v.PrevistaEm)
			sit := "Agendada"
			if v.RealizadaEm != nil {
				sit = "Realizada"
			} else if !quando.IsZero() && quando.Before(agora) {
				sit = "Venceu sem baixa"
			}
			if v.RealizadaEm == nil {
				lista = append(lista, HojeVisita{Cliente: v.ClienteNome, Consultor: v.ConsultorNome,
					Prevista: strings.Replace(v.PrevistaEm[:min(16, len(v.PrevistaEm))], "T", " ", 1), Situacao: sit})
			}
		}
		mu.Lock()
		h.VisitasSemBaixa, h.VisitasHoje = lista, len(r.Visitas)
		mu.Unlock()
	}()

	// 3) Liberações esperando resposta: unicidade + aprovações.
	wg.Add(1)
	go func() {
		defer wg.Done()
		var u struct {
			Cards struct {
				PedidosPendentes int `json:"pedidos_pendentes"`
			} `json:"cards"`
		}
		var ap struct {
			Total int `json:"total"`
		}
		var wg2 sync.WaitGroup
		erros := make(chan error, 2)
		wg2.Add(2)
		go func() {
			defer wg2.Done()
			if err := c.Ler(ctx, "/api/crm/unicidade/tentativas", &u); err != nil {
				erros <- err
			}
		}()
		go func() {
			defer wg2.Done()
			if err := c.Ler(ctx, "/api/crm/aprovacoes/pendentes/contagem", &ap); err != nil {
				erros <- err
			}
		}()
		wg2.Wait()
		close(erros)
		if len(erros) > 0 {
			falha("liberacoes")
			return
		}
		mu.Lock()
		h.UnicidadePend, h.AprovacoesPend = u.Cards.PedidosPendentes, ap.Total
		h.Liberacoes = u.Cards.PedidosPendentes + ap.Total
		mu.Unlock()
	}()

	// 4) Negociações do funil que exigem ação.
	wg.Add(1)
	go func() {
		defer wg.Done()
		// Decode próprio: o app precisa da tarefa (objeto) e do prazo da etapa,
		// que o NegociacaoCRM do app achata.
		var r struct {
			Itens []struct {
				Titulo      string `json:"titulo"`
				EtapaNome   string `json:"etapa_nome"`
				Responsavel string `json:"responsavel_nome"`
				DiasNaEtapa int    `json:"dias_na_etapa"`
				ExigeAcao   *struct {
					Motivos []string `json:"motivos"`
				} `json:"exige_acao"`
				ProximaTarefa *struct {
					Titulo   string `json:"titulo"`
					Prevista string `json:"prevista_em"`
					Atrasada bool   `json:"atrasada"`
				} `json:"proxima_tarefa"`
			} `json:"itens"`
			Total int `json:"total"`
		}
		if err := c.Ler(ctx, "/api/crm/negociacoes?status=aberta&limit=500", &r); err != nil {
			falha("negociacoes")
			return
		}
		lista := make([]HojeNegociacao, 0)
		exigem := 0
		for _, n := range r.Itens {
			if n.ExigeAcao == nil || len(n.ExigeAcao.Motivos) == 0 {
				continue
			}
			exigem++
			motivos := make([]string, 0, len(n.ExigeAcao.Motivos))
			for _, m := range n.ExigeAcao.Motivos {
				if m == "sem_tarefa_pendente" {
					m = "sem tarefa pendente"
				}
				motivos = append(motivos, m)
			}
			linha := HojeNegociacao{
				Titulo: n.Titulo, Etapa: n.EtapaNome, Consultor: n.Responsavel, DiasNaEtapa: n.DiasNaEtapa,
				Motivos: strings.Join(motivos, ", "),
			}
			if n.ProximaTarefa != nil {
				linha.Tarefa = n.ProximaTarefa.Titulo
				if n.ProximaTarefa.Titulo == "" {
					linha.Tarefa = "tarefa"
				}
				if q := n.ProximaTarefa.Prevista; len(q) >= 16 {
					linha.TarefaQuando = strings.Replace(q[:16], "T", " ", 1)
					if n.ProximaTarefa.Atrasada {
						linha.TarefaQuando += " (atrasada)"
					}
				}
			}
			lista = append(lista, linha)
		}
		sort.Slice(lista, func(i, j int) bool { return lista[i].DiasNaEtapa > lista[j].DiasNaEtapa })
		mu.Lock()
		h.Negociacoes, h.Abertas, h.ExigemAcao = lista, r.Total, exigem
		mu.Unlock()
	}()

	// 5) Metas de qualidade sem configurar (pendência para o gestor).
	wg.Add(1)
	go func() {
		defer wg.Done()
		var r struct {
			Linhas []struct {
				Itens map[string]struct {
					Meta *float64 `json:"meta"`
				} `json:"itens"`
			} `json:"linhas"`
		}
		if err := c.Ler(ctx, "/api/crm/metas-qualidade", &r); err != nil {
			return // parte opcional: sem ela o painel segue
		}
		sem := 0
		for _, l := range r.Linhas {
			for _, it := range l.Itens {
				if it.Meta == nil {
					sem++
					break
				}
			}
		}
		mu.Lock()
		h.QualidadeSemMeta = sem
		mu.Unlock()
	}()

	// 6) Cancelamentos do nosso kanban (banco local/nuvem — não vai ao 360).
	if a.cancelamentos != nil {
		if m, err := a.cancelamentos.Metricas(ctx, 0, true); err == nil && m != nil {
			mu.Lock()
			h.EmTratamento, h.Revertidos = m.Tratamento, m.Reversao
			mu.Unlock()
		}
	}

	wg.Wait()

	// Tudo falhou = sessão do 360 vencida (o app pede login em vez de
	// mostrar um painel zerado).
	if len(h.Erros) >= 4 {
		return nil, rota360.ErrSessaoExpirada
	}
	hojeMu.Lock()
	hojeValor, hojeEm = h, time.Now()
	hojeMu.Unlock()
	return h, nil
}
