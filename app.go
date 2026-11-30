package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"rota-smart/internal/backup"
	"rota-smart/internal/db"
	"rota-smart/internal/rota360"
	"rota-smart/internal/service"
)

// App expõe a API para o frontend via bridge do Wails (Etapa 5).
// Os métodos públicos são a única ponte com o React.
type App struct {
	ctx           context.Context
	db            *sql.DB
	dbPath        string // caminho do arquivo do banco; vazio em testes antigos
	tickets       *db.TicketRepo
	tentativas    *db.TentativaRepo
	vinculos      *db.VinculoRepo
	cancelamentos *db.CancelamentoRepo
	cobrancas     *db.CobrancaRepo
	// uiPronta: true após startup do Wails — sem isso o EventsEmit mata o
	// processo (testes unitários emitem sem UI).
	uiPronta  bool
	colunas   *db.ColumnRepo
	comissoes *db.ComissaoRepo
	upgrades  *db.UpgradeRepo
	propostas *service.PropostaService

	// Integração Rota 360 + Groq + parâmetros (wired em main; nil em testes antigos).
	config     *db.ConfigRepo
	parametros *db.ParametroRepo
	clientes   *db.Cliente360Repo
	groq       *service.GroqCliente
	avaliador  *service.Avaliador
	chats      *db.ChatRepo
	auditoria  *db.AuditoriaRepo
	padroes    *db.PadraoRepo
	stats      *db.AgenteStatsRepo // aprendizado da pré-busca (classe → ferramentas)

	// caminhoRelatorios: arquivo do histórico dos resumos semanais; vazio
	// usa a pasta de dados do app (testes apontam pra pasta própria).
	caminhoRelatorios string

	// Pré-busca de contexto do assistente: resultado da coleta local antes
	// de chamar a IA; o ExecutarAgente serve daqui se o modelo pedir de novo.
	muPrebusca sync.Mutex
	// cache é por chatID: duas conversas em andamento não se sobrescrevem
	cachePrebusca map[int64]map[string]string

	// Cancelamentos confirmados nesta sessão (popup de motivo respondido):
	// todo card com vínculo de cancelamento pergunta ao fechar, mas depois de
	// responder o movimento passa. Apaga quando o card sai do Ticket Fechado.
	cancelMu        sync.Mutex
	cancelConfirmas map[int64]bool

	// Cancelamento dos pedidos ao assistente: enquanto a IA responde, os
	// CancelFunc da conversa ficam aqui (pode haver mais de um pedido
	// simultâneo: a IA longa + um comando local rápido). O ⏹ do chat chama
	// CancelarChat, que aborta todos da conversa. O item é um ponteiro para
	// poder tirar só o pedido que terminou (func não é comparável em Go).
	muCancela   sync.Mutex
	cancelaChat map[int64][]*cancelaItem

	muRota        sync.Mutex
	rota          *rota360.Cliente // sessão ativa do 360; nil se desconectado
	muConectando  sync.Mutex
	conectando360 bool // detecção CDP em andamento (ConectarRota360 em background)

	muAtualiza          sync.Mutex
	baixandoAtualizacao bool   // download do exe novo em background
	prontaVersao        string // versão já baixada e trocada, esperando reinício

	muModeloVoz sync.Mutex
	gzModeloVoz []byte // .tar.gz do modelo montado p/ o vosk-browser (cache)

	muVoz        sync.Mutex
	vozPumpAtivo bool          // gravação via Chrome em andamento
	vozParar     chan struct{} // sinaliza o fim da gravação via Chrome

	muTicketTela sync.Mutex
	ticketTela   TicketTelaCapturado // último ticket identificado pelo Shift+F2 (vínculo automático ao criar card)

	// Sync com a conta (Etapa 4). O token não fica nestes campos.
	acordarSync chan struct{}
	muSync      sync.Mutex
	muConta     sync.Mutex
	estadoConta ContaStatus
}

// WireIntegracao injeta as dependências da integração (chamado pelo main).
func (a *App) WireIntegracao(config *db.ConfigRepo, parametros *db.ParametroRepo,
	clientes *db.Cliente360Repo, groq *service.GroqCliente, avaliador *service.Avaliador) {
	a.config = config
	a.parametros = parametros
	a.clientes = clientes
	a.groq = groq
	a.avaliador = avaliador
	// Prompt de polimento da proposta: o que o usuário salvou (config
	// prompt_polir, editável pelo assistente) sobrepõe o padrão.
	if groq != nil {
		groq.PromptPolirInjetavel = func() string {
			return a.configGet(context.Background(), "prompt_polir")
		}
	}
}

// configGet lê uma chave da tabela config; vazia se não houver wiring.
func (a *App) configGet(ctx context.Context, chave string) string {
	if a.config == nil {
		return ""
	}
	v, err := a.config.Get(ctx, chave)
	if err != nil {
		return ""
	}
	return v
}

// NewApp monta a App com suas dependências; usado pelos testes e pelo main.
// O ctx inicia como Background para os testes (startup troca pelo do Wails).
func NewApp(database *sql.DB, propostas *service.PropostaService) *App {
	return &App{
		ctx:           context.Background(),
		db:            database,
		tickets:       db.NewTicketRepo(database),
		tentativas:    db.NewTentativaRepo(database),
		vinculos:      db.NewVinculoRepo(database),
		cancelamentos: db.NewCancelamentoRepo(database),
		cobrancas:     db.NewCobrancaRepo(database),
		colunas:       db.NewColumnRepo(database),
		comissoes:     db.NewComissaoRepo(database),
		upgrades:      db.NewUpgradeRepo(database),
		chats:         db.NewChatRepo(database),
		auditoria:     db.NewAuditoriaRepo(database),
		padroes:       db.NewPadraoRepo(database),
		stats:         db.NewAgenteStatsRepo(database),
		propostas:     propostas,
	}
}

// DefinirCaminhoBanco informa onde o banco vive (usado pelo sync).
func (a *App) DefinirCaminhoBanco(path string) { a.dbPath = path }

// colunasAtivas lista as colunas do board (dinâmicas), com fallback estático
// se a tabela não tiver nada.
func (a *App) colunasAtivas() []string {
	if cs, err := a.colunas.List(a.ctx); err == nil && len(cs) > 0 {
		return cs
	}
	return service.ColunasValidas
}

// colunaValida aceita variação de caixa/acento/pontuação: "aguardando
// assinatura" casa com "Aguardando Assinatura" — o nome digitado pelo usuário
// (ou escolhido pelo agente) nunca é rejeitado por detalhe de grafia.
func (a *App) colunaValida(nome string) bool {
	_, ok := a.colunaCanonica(nome)
	return ok
}

// colunaCanonica devolve o nome EXATO da coluna do board que casa com nome
// sem caixa/acento; ok=false se nenhuma casa.
func (a *App) colunaCanonica(nome string) (string, bool) {
	alvo := strings.Join(strings.Fields(service.Normalizar(nome)), " ")
	for _, c := range a.colunasAtivas() {
		if strings.Join(strings.Fields(service.Normalizar(c)), " ") == alvo {
			return c, true
		}
	}
	return "", false
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.uiPronta = true
	a.iniciarAtalhos()
	a.garantirColunaOrcamento()
	a.MonitorAtualizacao()
	a.garantirUpgradeUltimo(a.ctx)
	a.iniciarContaSync()
	// Motivos duplicados (antes da chave canônica singular/caixa/acento)
	// viram uma tag só: cancelamentos re-atribuídos, duplicadas apagadas.
	if a.cancelamentos != nil {
		if n, err := a.cancelamentos.DeduplicarMotivos(a.ctx); err == nil && n > 0 {
			slog.Info("motivos de cancelamento duplicados mesclados", "qtde", n)
		}
		// Histórico de cancelamentos só existia no banco local: sobe tudo à
		// nuvem (upsert idempotente) para o dashboard do site não nascer zerado.
		// Cancelamentos cujo ticket ainda não sincronizou falham de primeira —
		// re-tenta por até 1h até a fila de sync drenar.
		go func() {
			for tentativa := 0; tentativa < 12; tentativa++ {
				pausa := 5 * time.Minute
				if tentativa == 0 {
					pausa = 15 * time.Second // primeira tentativa logo no boot
				}
				if !dormir(a.ctx, pausa) {
					return
				}
				registrados, falhas, err := a.SincronizarCancelamentosNuvem()
				if err != nil {
					slog.Warn("sync cancelamentos para a nuvem", "err", err)
					continue
				}
				if falhas == 0 {
					return
				}
				slog.Info("cancelamentos pendentes na nuvem; re-tentando", "registrados", registrados, "falhas", falhas)
			}
		}()
	}
}

// friendly devolve erros de validação como estão; todo o resto vai para o
// slog e vira mensagem genérica, para nunca expor detalhes de banco ou rede.
func friendly(op string, err error) error {
	for _, e := range service.ErrosDeValidacao {
		if errors.Is(err, e) {
			return err
		}
	}
	slog.Error("falha na operação", "op", op, "err", err)
	return errors.New("Não foi possível concluir a operação. Tente novamente.")
}

const dataLayout = "2006-01-02"

func dataValida(s string) error {
	if s == "" {
		return nil
	}
	if _, err := time.Parse(dataLayout, s); err != nil {
		return service.ErrDataInvalida
	}
	return nil
}

func (a *App) validaTicket(t *db.Ticket) error {
	if !a.colunaValida(t.ColunaAtual) {
		return service.ErrColunaInvalida
	}
	if !service.TipoTicketValido(t.TipoTicket) {
		return service.ErrTipoTicketInvalido
	}
	switch {
	case len(t.NomeCliente) > service.MaxNomeCliente,
		len(t.Endereco) > service.MaxEndereco,
		len(t.Telefone) > service.MaxTelefone:
		return service.ErrTextoMuitoLongo
	}
	return nil
}

// SaveTicket cria (ID 0) ou atualiza um ticket. Card novo entra no fim da coluna.
func (a *App) SaveTicket(t db.Ticket) (db.Ticket, error) {
	if err := a.validaTicket(&t); err != nil {
		return db.Ticket{}, err
	}
	novo := t.ID == 0
	id, err := a.tickets.Save(a.ctx, &t)
	if err != nil {
		return db.Ticket{}, friendly("SaveTicket", err)
	}
	salvo, err := a.tickets.Get(a.ctx, id)
	if err != nil {
		return db.Ticket{}, friendly("SaveTicket", err)
	}
	if novo {
		if t2, err := a.vinculoAutomaticoTela(salvo.ID, salvo.CodService, salvo.NomeCliente); err == nil {
			salvo = &t2
		}
	}
	return *salvo, nil
}

// GetTickets devolve todos os tickets ordenados por coluna e posição.
func (a *App) GetTickets() ([]db.Ticket, error) {
	tickets, err := a.tickets.List(a.ctx)
	if err != nil {
		return nil, friendly("GetTickets", err)
	}
	if tickets == nil {
		tickets = []db.Ticket{}
	}
	return tickets, nil
}

// MoveTicket move o card numa transação; posicao é o índice final na coluna de destino.
func (a *App) MoveTicket(id int64, coluna string, posicao int) error {
	// grava sempre o nome canônico do board, mesmo que veio "aguardando assinatura"
	if canon, ok := a.colunaCanonica(coluna); ok {
		coluna = canon
	}
	if !a.colunaValida(coluna) {
		return service.ErrColunaInvalida
	}
	if posicao < 0 {
		return service.ErrPosicaoInvalida
	}
	t, err := a.tickets.Get(a.ctx, id)
	if err != nil {
		return friendly("MoveTicket", err)
	}
	// Cancelamento obrigatório: card com ticket de assunto "Cancelamento" só
	// entra numa coluna de fechamento (Ticket Fechado / Concluido) com motivo
	// + resultado registrados. Sentinela volta para o frontend abrir o diálogo
	// de motivo e refazer o movimento.
	if ehColunaFechamento(coluna) && t.ColunaAtual != coluna {
		precisa, err := a.cancelamentoPendente(id)
		if err != nil {
			return friendly("MoveTicket", err)
		}
		if precisa {
			return service.ErrCancelamentoSemMotivo
		}
		upPend, err := a.upgradePendente(id)
		if err != nil {
			return friendly("MoveTicket", err)
		}
		if upPend {
			return service.ErrUpgradeSemRegistro
		}
	}
	// Card saiu de Ticket Fechado (decisão manual): o cancelamento deixa de
	// valer — o registro sai para poder exigir motivo de novo se voltar.
	// Sair da Concluido não apaga: quem veio de lá com motivo importado
	// mantém a resposta final.
	if t.ColunaAtual == ColunaTicketFechado && coluna != ColunaTicketFechado && a.cancelamentos != nil {
		a.cancelarEsquecer(id)
		if err := a.cancelamentos.CancelarApagar(a.ctx, id); err != nil {
			return friendly("MoveTicket", err)
		}
	}
	if err := a.tickets.Move(a.ctx, id, t.ColunaAtual, coluna, posicao); err != nil {
		return friendly("MoveTicket", err)
	}
	// Origem da visita: entrou em "Visita Agendada" vindo de outra coluna,
	// grava de onde veio (cancelar a visita devolve o card pra lá); saiu da
	// coluna, limpa a marca. Reordenação na mesma coluna não mexe.
	if coluna == ColunaVisitaAgendada && t.ColunaAtual != coluna {
		if err := a.tickets.SetVisitaOrigem(a.ctx, id, t.ColunaAtual); err != nil {
			return friendly("MoveTicket", err)
		}
	} else if t.ColunaAtual == ColunaVisitaAgendada && coluna != ColunaVisitaAgendada {
		if err := a.tickets.SetVisitaOrigem(a.ctx, id, ""); err != nil {
			return friendly("MoveTicket", err)
		}
	}
	// Chegou a uma coluna que fecha a visita ("Visita Realizada" ou
	// "Ticket Fechado"): grava a data-hora da realização — sempre que ainda
	// não há marca, com ou sem agendamento (idempotente; re-agendar limpa).
	if t.VisitaRealizada == "" && (service.EhColunaVisitaRealizada(coluna) || coluna == ColunaTicketFechado) {
		quando := time.Now().UTC().Format("2006-01-02T15:04:05Z")
		if err := a.tickets.MarcarVisitaRealizada(a.ctx, id, quando); err != nil {
			return friendly("MoveTicket", err)
		}
	}
	// Acordo fechado: card chegou ao Ticket Fechado, o acordo ativo vira
	// "concluida" e sai da contagem de valor em acordos do painel.
	if coluna == ColunaTicketFechado {
		if err := a.cobrancas.ConcluirPorTicket(a.ctx, id); err != nil {
			return friendly("MoveTicket", err)
		}
	}
	return nil
}

// DeleteTicket apaga o card; a confirmação é do frontend.
func (a *App) DeleteTicket(id int64) error {
	if err := a.tickets.Delete(a.ctx, id); err != nil {
		return friendly("DeleteTicket", err)
	}
	return nil
}

// CalculateDebt é a função pura de reparcelamento exposta ao frontend.
func (a *App) CalculateDebt(in service.ReparcelamentoInput) (service.ReparcelamentoResult, error) {
	return service.CalculateReparcelamento(in)
}

// SaveCobranca recalcula tudo no backend, ignora os campos derivados vindos
// do frontend e grava como acordo ativo do ticket.
func (a *App) SaveCobranca(c db.Cobranca) (db.Cobranca, error) {
	if _, err := a.tickets.Get(a.ctx, c.TicketID); err != nil {
		return db.Cobranca{}, friendly("SaveCobranca", err)
	}
	if err := dataValida(c.DataContrato); err != nil {
		return db.Cobranca{}, err
	}
	if err := dataValida(c.DataVencimento); err != nil {
		return db.Cobranca{}, err
	}
	if c.Status != "" && !service.StatusCobrancaValido(c.Status) {
		return db.Cobranca{}, service.ErrStatusInvalido
	}
	if c.Status == "" {
		c.Status = service.StatusProposta
	}

	in := service.ReparcelamentoInput{
		TotalAbertoCents: c.TotalAbertoCents,
		EntradaCents:     c.EntradaCents,
		NumeroVezes:      c.NumeroVezes,
		ParcelaBaseCents: c.ParcelaBaseCents,
	}
	res, err := service.CalculateReparcelamento(in)
	if err != nil {
		return db.Cobranca{}, err
	}

	c.ParceladoCents = res.ParceladoCents
	c.UltimaParcelaCents = res.UltimaParcelaCents
	c.FinalCents = res.FinalCents
	c.Ativa = true
	c.VersaoRegra = service.VersaoRegra

	if _, err := a.cobrancas.SaveAtiva(a.ctx, &c); err != nil {
		return db.Cobranca{}, friendly("SaveCobranca", err)
	}
	salva, err := a.cobrancas.GetAtiva(a.ctx, c.TicketID)
	if err != nil || salva == nil {
		return db.Cobranca{}, friendly("SaveCobranca", err)
	}
	return *salva, nil
}

// GetCobrancaAtiva devolve o acordo ativo do ticket, ou nil se não houver.
func (a *App) GetCobrancaAtiva(ticketID int64) (*db.Cobranca, error) {
	c, err := a.cobrancas.GetAtiva(a.ctx, ticketID)
	if err != nil {
		return nil, friendly("GetCobrancaAtiva", err)
	}
	return c, nil
}

// GetHistoricoCobrancas devolve os acordos do ticket, mais recente primeiro.
func (a *App) GetHistoricoCobrancas(ticketID int64) ([]db.Cobranca, error) {
	list, err := a.cobrancas.History(a.ctx, ticketID)
	if err != nil {
		return nil, friendly("GetHistoricoCobrancas", err)
	}
	if list == nil {
		list = []db.Cobranca{}
	}
	return list, nil
}

// ContagemAcordos devolve quantos acordos salvos cada card tem (ativa e
// histórico): alimenta o selo 🤝 do card. Chaves JSON são o id do card.
func (a *App) ContagemAcordos() map[int64]int {
	m, err := a.cobrancas.ContagemPorTicket(a.ctx)
	if err != nil || m == nil {
		return map[int64]int{}
	}
	return m
}

// ValorAtualCliente reconsulta o 360 e devolve o total em aberto de agora
// (com encargos), em centavos — o "depois do giro dos juros".
func (a *App) ValorAtualCliente(ticketID int64) (int64, error) {
	t, err := a.tickets.Get(a.ctx, ticketID)
	if err != nil {
		return 0, friendly("ValorAtualCliente", err)
	}
	c := a.rotaAtual()
	if c == nil {
		return 0, rota360.ErrSemSessao
	}
	if strings.TrimSpace(t.CodService) == "" {
		return 0, fmt.Errorf("card sem código service — importe o cliente do 360")
	}
	ctx, cancel := context.WithTimeout(a.ctx, 25*time.Second)
	defer cancel()
	_, fin, err := a.sincronizarCliente(ctx, c, t.CodService)
	if err != nil {
		if cli, _ := a.clientes.Get(ctx, t.CodService); cli != nil && cli.SaldoCents > 0 {
			return cli.SaldoCents, nil
		}
		return 0, friendly("ValorAtualCliente", err)
	}
	if fin == nil {
		if cli, _ := a.clientes.Get(ctx, t.CodService); cli != nil {
			return cli.SaldoCents, nil
		}
		return 0, fmt.Errorf("360 não devolveu financeiro para %s", t.CodService)
	}
	return floatParaCents(fin.Sources.InsideService.Data.Financeiro.TotalDevendoComEncargos), nil
}

// AtualizarTotalCobranca substitui o total em aberto do acordo ativo (a
// confirmação é do frontend) e devolve o acordo recalculado.
func (a *App) AtualizarTotalCobranca(ticketID int64, totalCents int64) (db.Cobranca, error) {
	cob, err := a.cobrancas.GetAtiva(a.ctx, ticketID)
	if err != nil {
		return db.Cobranca{}, friendly("AtualizarTotalCobranca", err)
	}
	if cob == nil {
		return db.Cobranca{}, fmt.Errorf("sem acordo ativo para atualizar")
	}
	res, err := service.CalculateReparcelamento(service.ReparcelamentoInput{
		TotalAbertoCents: totalCents,
		EntradaCents:     cob.EntradaCents,
		NumeroVezes:      cob.NumeroVezes,
		ParcelaBaseCents: cob.ParcelaBaseCents,
	})
	if err != nil {
		return db.Cobranca{}, err
	}
	if err := a.cobrancas.UpdateTotal(a.ctx, cob.ID, totalCents, res.ParceladoCents, res.UltimaParcelaCents, res.FinalCents); err != nil {
		return db.Cobranca{}, friendly("AtualizarTotalCobranca", err)
	}
	salva, err := a.cobrancas.GetAtiva(a.ctx, ticketID)
	if err != nil || salva == nil {
		return db.Cobranca{}, friendly("AtualizarTotalCobranca", err)
	}
	return *salva, nil
}

// UpdateStatusCobranca altera o status do acordo.
func (a *App) UpdateStatusCobranca(id int64, status string) error {
	if !service.StatusCobrancaValido(status) {
		return service.ErrStatusInvalido
	}
	if err := a.cobrancas.UpdateStatus(a.ctx, id, status); err != nil {
		return friendly("UpdateStatusCobranca", err)
	}
	return nil
}

// GenerateProposal sempre gera pelo template; com a chave da Groq configurada
// e polirComIA=true, tenta o polimento e valida os valores antes de aceitar.
func (a *App) GenerateProposal(ticketID int64, in service.ReparcelamentoInput, polirComIA bool) (service.Proposta, error) {
	t, err := a.tickets.Get(a.ctx, ticketID)
	if err != nil {
		return service.Proposta{}, friendly("GenerateProposal", err)
	}
	res, err := service.CalculateReparcelamento(in)
	if err != nil {
		return service.Proposta{}, err
	}
	prop, err := a.propostas.Gerar(t.NomeCliente, in, res, false)
	if err != nil {
		return service.Proposta{}, friendly("GenerateProposal", err)
	}
	if !polirComIA || a.groq == nil || !a.groq.TemChave() {
		return prop, nil
	}
	ctx, cancel := context.WithTimeout(a.ctx, 15*time.Second)
	defer cancel()
	params, _ := a.parametros.TodosParametros(ctx)
	av, _ := a.avaliador.Avaliar(ctx, ticketID, t.CodService)
	resumo := ""
	if av != nil {
		resumo = av.ResumoUmaLinha()
	}
	polido, err := a.groq.Polir(ctx, prop.Texto, params, resumo)
	if err != nil {
		if errors.Is(err, service.ErrGroqSemChave) {
			return prop, nil
		}
		prop.Aviso = "IA indisponível (" + err.Error() + "); proposta gerada pelo modelo padrão."
		return prop, nil
	}
	return service.Proposta{Texto: polido, Origem: "ia"}, nil
}

// HasAI diz ao frontend se o botão "Polir com IA" deve aparecer.
func (a *App) HasAI() bool {
	return a.groq != nil && a.groq.TemChave()
}

// PromptPolirAtual devolve o prompt de polimento da proposta: o salvo pelo
// usuário ou o padrão. Para as Configurações e para o assistente (ler).
func (a *App) PromptPolirAtual() string {
	if v := strings.TrimSpace(a.configGet(a.ctx, "prompt_polir")); v != "" {
		return v
	}
	return service.PromptPolirPadrao()
}

// SalvarPromptPolir grava o prompt de polimento da proposta (config
// prompt_polir). Texto vazio restaura o padrão.
func (a *App) SalvarPromptPolir(texto string) error {
	if a.config == nil {
		return fmt.Errorf("configuração indisponível")
	}
	texto = strings.TrimSpace(texto)
	if texto == "" || texto == service.PromptPolirPadrao() {
		// padrão = apaga o override (mantém um único lugar com a verdade)
		return a.config.Set(a.ctx, "prompt_polir", "")
	}
	if len(texto) > 8000 {
		return fmt.Errorf("prompt muito longo (máx. 8000 caracteres)")
	}
	return a.config.Set(a.ctx, "prompt_polir", texto)
}

// ExportBackup abre o diálogo de salvar e grava uma cópia consistente
// do banco com VACUUM INTO.
func (a *App) ExportBackup() (string, error) {
	caminho, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title:           "Exportar backup",
		DefaultFilename: "rotasmart-" + time.Now().Format("2006-01-02") + ".db",
	})
	if err != nil {
		return "", friendly("ExportBackup", err)
	}
	if caminho == "" {
		return "", nil // usuário cancelou
	}
	if err := backup.Export(a.db, caminho); err != nil {
		return "", friendly("ExportBackup", err)
	}
	return caminho, nil
}

// GetColunas devolve as colunas do Kanban na ordem de exibição.
func (a *App) GetColunas() []string {
	return a.colunasAtivas()
}
