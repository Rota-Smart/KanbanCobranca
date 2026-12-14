package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"rota-smart/internal/contasync"
	"rota-smart/internal/hotkey"
	"rota-smart/internal/rota360"
	"rota-smart/internal/service"
	"rota-smart/internal/tela"
)

// Eventos Wails emitidos quando um atalho global dispara (o frontend
// escuta via EventsOn e abre o chat do Groq ou a busca de clientes).
const (
	evAtalhoTela  = "atalho:tela"
	evAtalhoBusca = "atalho:busca"
	// Shift+F4: abre a pesquisa de tickets do helpdesk.
	evAtalhoBuscaTickets = "atalho:busca-tickets"
	// Shift+F5: lê a tela do Access (OS) e abre o chat com o texto.
	evAtalhoAcesso = "atalho:acesso"
	// Shift+F6: abre o diálogo de movimentar ticket para coluna (sem IA).
	evAtalhoMovimenta = "atalho:movimenta"
)

// TicketDaTela é o resultado da identificação do que estava na tela
// quando o usuário apertou Shift+F2.
type TicketDaTela struct {
	Achou       bool   `json:"achou"`
	Fonte       string `json:"fonte"` // "tela", "clipboard" ou "fila360"
	TicketID    int64  `json:"ticketId"`
	NomeCliente string `json:"nomeCliente"`
	CodService  string `json:"codService"`
	Titulo      string `json:"titulo"`
	Mensagem    string `json:"mensagem"`
}

// TicketTelaCapturado guarda o ticket do 360 identificado pelo Shift+F2, para
// vinculá-lo automaticamente ao card caso o cliente do ticket seja adicionado
// ao Kanban depois (import do 360, chat do assistente, card manual). Válido só
// com uuid/numero: código service sozinho não identifica um ticket.
type TicketTelaCapturado struct {
	UUID        string
	Numero      string
	CodService  string
	NomeCliente string
}

// guardarTicketTela anota o último ticket visto na tela pelo Shift+F2.
func (a *App) guardarTicketTela(t TicketTelaCapturado) {
	a.muTicketTela.Lock()
	a.ticketTela = t
	a.muTicketTela.Unlock()
}

// ultimoTicketTela devolve uma cópia do último ticket capturado.
func (a *App) ultimoTicketTela() TicketTelaCapturado {
	a.muTicketTela.Lock()
	defer a.muTicketTela.Unlock()
	return a.ticketTela
}

// iniciarAtalhos registra os atalhos globais em goroutine dedicada —
// a thread do hotkey precisa viver com o loop de mensagens até o fim.
func (a *App) iniciarAtalhos() {
	go func() {
		if err := hotkey.Registrar(a.onAtalhoTicketTela, a.onAtalhoBusca, a.onAtalhoBuscaTickets, a.onAtalhoAcesso, a.onAtalhoMovimenta); err != nil {
			slog.Warn("atalhos globais indisponíveis", "err", err)
		}
	}()
}

// mostrarJanela traz o app para frente em tela cheia (maximizada), mesmo
// que tenha sido fechada minimizada de um tamanho menor.
func (a *App) mostrarJanela() {
	runtime.WindowUnminimise(a.ctx)
	runtime.WindowShow(a.ctx)
	runtime.WindowMaximise(a.ctx)
}

// onAtalhoBusca (Shift+F3): com o Service (Access) em foco, reconhece o
// cliente — lê o texto da tela e abre o chat com o briefing (igual ao
// Shift+F5). Em qualquer outra janela, abre a busca de clientes como antes.
func (a *App) onAtalhoBusca() {
	cap := tela.CapturaTextoDaTela()
	if strings.EqualFold(cap.Processo, "msaccess.exe") {
		a.reconhecerNoService(cap)
		return
	}
	a.mostrarJanela()
	runtime.EventsEmit(a.ctx, evAtalhoBusca)
}

// reconhecerNoService é o fluxo do Shift+F3 com o Access em foco. A janela
// do Access não expõe texto via UIA, então: print da tela → modelo de visão
// da Cloudflare lê os campos → briefing no chat com nome/CNPJ/código. Se a
// visão falhar, cai para a leitura de texto UIA e, sem texto, sobe o print
// para a nuvem (logs_app) para diagnóstico.
func (a *App) reconhecerNoService(cap tela.CapturaTexto) {
	print := tela.CapturaPrint()
	briefing := ""
	if len(print) > 0 {
		if cli, err := a.clienteDaVisao(print); err != nil {
			slog.Warn("visão falhou na tela do service", "err", err)
		} else {
			briefing = briefingClienteService(cli)
		}
	} else {
		slog.Warn("não consegui capturar o print da janela do Access")
	}

	if briefing == "" {
		// Sem visão: volta para a leitura de texto (alguns formulários do
		// Access expõem algo) e, com a tela vazia, sobe o print para a
		// nuvem para mapear a causa.
		res := a.lerAcesso(cap)
		if !res.Achou && len(print) > 0 {
			if err := a.enviarPrintNuvem(print, cap.Titulo); err != nil {
				slog.Warn("print do service não subiu", "err", err)
			}
		}
		slog.Info("atalho shift+f3 service (sem visão)", "processo", cap.Processo, "achou", res.Achou,
			"runas", len([]rune(cap.Texto)), "print", len(print) > 0)
		a.mostrarJanela()
		runtime.EventsEmit(a.ctx, evAtalhoAcesso, res)
		return
	}

	slog.Info("atalho shift+f3 service", "processo", cap.Processo, "print", len(print) > 0)
	a.mostrarJanela()
	runtime.EventsEmit(a.ctx, evAtalhoAcesso, LeituraAcesso{
		Achou:    true,
		Processo: cap.Processo,
		Titulo:   "Service: " + cap.Titulo,
		Mensagem: briefing,
	})
}

// clienteDaVisao lê o cliente do print com o modelo de visão da Cloudflare,
// usando as mesmas credenciais configuradas/embutidas do cliente de chat.
func (a *App) clienteDaVisao(jpeg []byte) (service.ClienteTela, error) {
	if a.groq == nil {
		return service.ClienteTela{}, fmt.Errorf("IA não inicializada")
	}
	conta := ""
	if a.groq.CloudflareContaInjetavel != nil {
		conta = a.groq.CloudflareContaInjetavel()
	}
	chave := ""
	if a.groq.CloudflareChaveInjetavel != nil {
		chave = a.groq.CloudflareChaveInjetavel()
	}
	return service.ClienteDaTela(jpeg, conta, chave)
}

// briefingClienteService monta a mensagem inicial do chat com o que a visão
// leu da tela do Service. O código vem de OCR e pode ter um dígito errado,
// então o agente confirma no 360 pelo nome/CNPJ antes de consultar dados.
func briefingClienteService(cli service.ClienteTela) string {
	var sb strings.Builder
	fmt.Fprintf(&sb, "O usuário está com a tela do cliente aberta no Service (Access): %s", cli.Nome)
	if cli.Codigo != "" {
		fmt.Fprintf(&sb, ", código %s", cli.Codigo)
	}
	if cli.CNPJ != "" {
		fmt.Fprintf(&sb, ", CNPJ %s", cli.CNPJ)
	}
	if cli.Mensalidade != "" {
		fmt.Fprintf(&sb, ", mensalidade %s", cli.Mensalidade)
	}
	if cli.Modalidade != "" {
		fmt.Fprintf(&sb, ", modalidade %s", cli.Modalidade)
	}
	sb.WriteString(".\n\n")
	sb.WriteString("O código acima foi lido por OCR e pode ter um dígito errado: localize o cliente no 360 pelo nome ou CNPJ com a ferramenta de busca antes de qualquer consulta, e use o código confirmado lá. ")
	sb.WriteString("Depois decida quais dados do cliente faltam para um atendimento de cobrança/suporte e consulte SÓ isso com as ferramentas (financeiro, equipamentos, atendimentos), aponte pendências relevantes e sugira os próximos passos.")
	return sb.String()
}

// enviarPrintNuvem sobe o print da tela como um envio de log (conteúdo em
// base64 JPEG) pelo mesmo POST /log dos logs de diagnóstico.
func (a *App) enviarPrintNuvem(jpeg []byte, titulo string) error {
	token, err := lerTokenConta()
	if err != nil || token == "" {
		return fmt.Errorf("conta não pareada — sem para onde mandar o print")
	}
	host, _ := os.Hostname()
	base64 := base64.StdEncoding.EncodeToString(jpeg)
	corpo, err := json.Marshal(map[string]string{
		"host":     fmt.Sprintf("print:%s:%s", host, titulo),
		"conteudo": base64,
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(a.ctx, http.MethodPost, contasync.URLPadrao+"/log", bytes.NewReader(corpo))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	cli := &http.Client{Timeout: 60 * time.Second}
	resp, err := cli.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 200))
		return fmt.Errorf("site recusou o print (HTTP %d): %s", resp.StatusCode, string(b))
	}
	slog.Info("print do service enviado", "host", host, "bytes", len(jpeg))
	return nil
}

// onAtalhoBuscaTickets (Shift+F4): abre o app na pesquisa de tickets do 360.
func (a *App) onAtalhoBuscaTickets() {
	a.mostrarJanela()
	runtime.EventsEmit(a.ctx, evAtalhoBuscaTickets)
}

// onAtalhoMovimenta (Shift+F6): abre o diálogo de movimentar ticket para
// coluna — ação manual, sem passar pela IA.
func (a *App) onAtalhoMovimenta() {
	a.mostrarJanela()
	runtime.EventsEmit(a.ctx, evAtalhoMovimenta)
}

// LeituraAcesso é o resultado do Shift+F5: o texto lido da janela em foco
// (normalmente o Access, com a OS) e o briefing pronto para o chat.
type LeituraAcesso struct {
	Achou    bool   `json:"achou"` // texto legível na janela
	Processo string `json:"processo"`
	Titulo   string `json:"titulo"`
	Mensagem string `json:"mensagem"` // briefing completo para o agente (vazio se falhou)
}

// onAtalhoAcesso (Shift+F5): lê o texto da janela em foco via UIA (a OS do
// Service no Access), traz o app para frente e abre o chat com o briefing.
func (a *App) onAtalhoAcesso() {
	cap := tela.CapturaTextoDaTela()
	res := a.lerAcesso(cap)
	slog.Info("atalho shift+f5", "processo", cap.Processo, "achou", res.Achou,
		"runas", len([]rune(cap.Texto)))
	a.mostrarJanela()
	runtime.EventsEmit(a.ctx, evAtalhoAcesso, res)
}

// lerAcesso monta o briefing do chat a partir do texto lido da tela. Só
// captura com o Access em foco: outra janela vira aviso, sem leitura.
func (a *App) lerAcesso(cap tela.CapturaTexto) LeituraAcesso {
	res := LeituraAcesso{Processo: cap.Processo, Titulo: cap.Titulo}
	if !strings.EqualFold(cap.Processo, "msaccess.exe") {
		res.Mensagem = fmt.Sprintf("A janela em foco é %q, não o Access. Abra a tela da OS no Service (Access) e aperte Shift+F5 de novo.", cap.Titulo)
		return res
	}
	texto := strings.TrimSpace(cap.Texto)
	if texto == "" {
		res.Mensagem = "Não consegui ler texto da tela do Access. Confira se a janela da OS está visível (não minimizada) e aperte Shift+F5 de novo."
		return res
	}
	res.Achou = true
	res.Mensagem = fmt.Sprintf(
		"Li a tela da OS no Access (Service), janela %q. O texto bruto da tela está abaixo. Extraia o que interessa — número da OS, cliente, código service, equipamento, defeito relatado — resuma o caso e sugira os próximos passos. Se precisar de dados do cliente no 360, use as ferramentas com o código service que aparecer (não invente se não estiver no texto).\n\n[texto da tela]\n%s",
		cap.Titulo, texto)
	return res
}

// onAtalhoTicketTela (Shift+F2): identifica o ticket/cliente na janela em
// foco, traz o app para frente e emite o evento para o chat do Groq.
func (a *App) onAtalhoTicketTela() {
	cap := tela.Capturar()
	dado := a.identificarDaTela(cap)
	slog.Info("atalho shift+f2", "processo", cap.Processo, "achou", dado.Achou,
		"fonte", dado.Fonte, "cod", dado.CodService != "", "temUrl", cap.URL != "",
		"urlTicket", regexTicketURL.MatchString(cap.URL))
	a.mostrarJanela()
	runtime.EventsEmit(a.ctx, evAtalhoTela, dado)
}

// regexUUID captura ids de ticket no estilo Octadesk/360 na URL.
var regexUUID = regexp.MustCompile(`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`)

// regexTicketURL captura o uuid quando a tela é a página de um ticket.
var regexTicketURL = regexp.MustCompile(`/helpdesk/tickets/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})`)

// regexCrmNegociacaoURL captura o uuid quando a tela é o DETALHE de uma
// negociação do CRM (aba nova do 360, /crm/negociacoes/<uuid>). O uuid é da
// negociação, não do ticket — a negociação é resolvida pela API do CRM e o
// ticket de origem (quando veio de um) dá o contexto completo (bug de
// 17/11/2026: a aba nova do CRM não era reconhecida pelo Shift+F2).
var regexCrmNegociacaoURL = regexp.MustCompile(`/crm/negociacoes/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})`)

// regexCodigo procura um código numérico curto (cod service / nº do ticket).
var regexCodigo = regexp.MustCompile(`\d{3,10}`)

// identificarDaTela deduz qual cliente/ticket estava na tela:
//  1. página de ticket do 360 na URL → detalhe completo do ticket;
//  2. código numérico na URL ou no título da janela → card local;
//  3. uuid de ticket na URL → acha o código service na fila do 360;
//  4. texto recém-copiado (clipboard) como último recurso.
func (a *App) identificarDaTela(cap tela.Captura) TicketDaTela {
	res := TicketDaTela{Titulo: cap.Titulo}

	if m := regexTicketURL.FindStringSubmatch(cap.URL); m != nil {
		uuidTela := m[1]
		if det := a.detalheDoTicket(uuidTela); det != nil {
			res.Fonte = "tela"
			res.CodService = det.CodService
			res.NomeCliente = det.Solicitante
			res.Titulo = "#" + det.Numero + " " + det.Titulo
			a.guardarTicketTela(TicketTelaCapturado{
				UUID: uuidTela, Numero: det.Numero,
				CodService: det.CodService, NomeCliente: det.Solicitante,
			})
			autor := a.autorSessao360()
			if autor == "" {
				autor = det.ResponsavelNome // sem config, quem responde o ticket serve de aproximação
			}
			res.Mensagem = mensagemTicketDetalhe(det, autor)
			if t, err := a.tickets.GetPorCodService(a.ctx, det.CodService); err == nil && t != nil {
				res.Achou = true
				res.TicketID = t.ID
				res.NomeCliente = t.NomeCliente
			}
			return res
		}
		// A URL é de um ticket, mas o detalhe falhou (sem sessão no 360,
		// erro de rede, sessão expirada...) e a fila não resolveu o código.
		// Sem sessão o aviso precisa apontar a causa: sem ela nada resolve.
		if a.rotaAtual() == nil {
			res.Mensagem = "O app não está conectado ao 360. Abra as Configurações e clique em Conectar; depois aperte Shift+F2 de novo."
			return res
		}
		// Com sessão, pode ser ticket fora da primeira página da fila:
		// procurar o código nas pistas genéricas antes de desistir.
		if cod := a.codigoDoTicketNaFila(m[1]); cod != "" {
			res.CodService = cod
			res.Fonte = "fila360"
			a.guardarTicketTela(TicketTelaCapturado{UUID: uuidTela, CodService: cod})
			if t, err := a.tickets.GetPorCodService(a.ctx, cod); err == nil && t != nil {
				res.Achou = true
				res.TicketID = t.ID
				res.NomeCliente = t.NomeCliente
			}
			if res.Mensagem == "" {
				res.Mensagem = fmt.Sprintf(
					"Estou no ticket do cliente de código %s no 360. Decida quais dados dele faltam e consulte SÓ isso com as ferramentas (financeiro, equipamentos, atendimentos), aponte pendências relevantes e sugira os próximos passos.",
					cod)
			}
			return res
		}
	}

	// Detalhe de negociação do CRM: resolve o card pela API do CRM e usa o
	// código service do cliente (e o ticket de origem, se houver).
	if m := regexCrmNegociacaoURL.FindStringSubmatch(cap.URL); m != nil {
		return a.identificarDaNegociacaoCRM(m[1], res)
	}

	urlSemUUID := regexUUID.ReplaceAllString(cap.URL, " ")
	// O host (360.rotagroup.com.br) não tem código de cliente — só o caminho
	// interessa, senão o "360" do domínio vira falso positivo.
	if u, err := url.Parse(urlSemUUID); err == nil && u.Host != "" {
		urlSemUUID = u.Path + "?" + u.RawQuery
	}
	if cod := primeiroCodigo(urlSemUUID); cod != "" {
		res.CodService = cod
		res.Fonte = "tela"
	} else if cod := primeiroCodigo(cap.Titulo); cod != "" {
		res.CodService = cod
		res.Fonte = "tela"
	} else if cod := primeiroCodigo(cap.Clipboard); cod != "" {
		res.CodService = cod
		res.Fonte = "clipboard"
	} else if u := regexUUID.FindString(cap.URL); u != "" {
		if cod := a.codigoDoTicketNaFila(u); cod != "" {
			res.CodService = cod
			res.Fonte = "fila360"
			a.guardarTicketTela(TicketTelaCapturado{UUID: u, CodService: cod})
		}
	}

	if res.CodService == "" {
		if strings.EqualFold(cap.Processo, "msaccess.exe") {
			res.Mensagem = "O foco está no Service (Access). Para reconhecer o cliente a partir da tela dele, aperte Shift+F3."
			return res
		}
		res.Mensagem = "Não reconheci um ticket ou cliente na tela em foco. Cole o código ou peça no chat."
		return res
	}
	if t, err := a.tickets.GetPorCodService(a.ctx, res.CodService); err == nil && t != nil {
		res.Achou = true
		res.TicketID = t.ID
		res.NomeCliente = t.NomeCliente
	}
	if res.Mensagem == "" {
		if res.Achou && res.TicketID > 0 {
			res.Mensagem = fmt.Sprintf(
				"Continue o atendimento do card #%d — %s (código service %s). Decida quais dados do cliente faltam e consulte SÓ isso no 360 com as ferramentas (financeiro, equipamentos, atendimentos), revise acordos e avaliação, e sugira os próximos passos.",
				res.TicketID, res.NomeCliente, res.CodService)
		} else {
			res.Mensagem = fmt.Sprintf(
				"Estou com o cliente de código %s na tela do 360. Decida quais dados dele faltam e consulte SÓ isso com as ferramentas (financeiro, equipamentos, atendimentos), aponte pendências relevantes e sugira os próximos passos.",
				res.CodService)
		}
	}
	return res
}

// detalheDoTicket busca o ticket completo pelo uuid; devolve nil se não houver
// sessão no 360 ou se a busca falhar (o fluxo segue pelos caminhos antigos).
func (a *App) detalheDoTicket(uuid string) *rota360.TicketDetalhe360 {
	c := a.rotaAtual()
	if c == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(a.ctx, 10*time.Second)
	defer cancel()
	t, err := c.DetalheTicket(ctx, uuid)
	if err != nil {
		slog.Warn("detalhe do ticket do 360", "uuid", uuid, "err", err)
		return nil
	}
	a.sanearVinculo(ctx, t.ID, assuntoDoDetalhe(t), t.SetorNome)
	return t
}

// identificarDaNegociacaoCRM reconhece o Shift+F2 na tela de DETALHE de uma
// negociação do CRM 360 (/crm/negociacoes/<uuid>). Procura o card nos funis,
// usa o código service do cliente e menciona o ticket de origem quando o card
// veio de um — a leitura é só leitura, nada é escrito no 360.
func (a *App) identificarDaNegociacaoCRM(uuidNeg string, res TicketDaTela) TicketDaTela {
	c := a.rotaAtual()
	if c == nil {
		res.Mensagem = "O app não está conectado ao 360. Abra as Configurações e clique em Conectar; depois aperte Shift+F2 de novo."
		return res
	}
	ctx, cancel := context.WithTimeout(a.ctx, 25*time.Second)
	defer cancel()
	funis, _, _, err := c.FunisCRM(ctx)
	if err != nil {
		slog.Warn("funis do CRM no Shift+F2", "err", err)
		res.Mensagem = "Não consegui listar os funis do CRM (sessão do 360 venceu?). Reconecte e aperte Shift+F2 de novo."
		return res
	}
	for _, f := range funis {
		pag, err := c.NegociacoesCRM(ctx, f.ID, "todas")
		if err != nil {
			slog.Warn("negociações do CRM no Shift+F2", "funil", f.Nome, "err", err)
			continue
		}
		for i := range pag.Itens {
			neg := pag.Itens[i]
			if neg.ID != uuidNeg {
				continue
			}
			res.Fonte = "tela-crm"
			res.Titulo = neg.Titulo
			res.NomeCliente = neg.ClienteNome
			if neg.CodCliente != nil && *neg.CodCliente > 0 {
				res.CodService = fmt.Sprintf("%d", *neg.CodCliente)
				if t, err := a.tickets.GetPorCodService(a.ctx, res.CodService); err == nil && t != nil {
					res.Achou = true
					res.TicketID = t.ID
					res.NomeCliente = t.NomeCliente
				}
			}
			origem := ""
			if neg.TicketNumero != nil && *neg.TicketNumero != "" {
				origem = fmt.Sprintf(" (veio do ticket #%s)", *neg.TicketNumero)
			}
			res.Mensagem = fmt.Sprintf(
				"Estou no card do CRM do cliente %s (código %s)%s, negociação \"%s\", etapa \"%s\", %d dia(s) na etapa. Decida quais dados dele faltam e consulte SÓ isso com as ferramentas (financeiro, equipamentos, atendimentos), aponte pendências relevantes e sugira os próximos passos.",
				res.NomeCliente, res.CodService, origem, neg.Titulo, neg.EtapaNome, neg.DiasNaEtapa)
			return res
		}
	}
	res.Mensagem = "Estou numa negociação do CRM que não achei na lista (pode ter sido movida de funil ou fechada). Abra o card de novo, ou me diga o código do cliente."
	return res
}

// Limites do resumo de ticket enviado à IA: o Go lê o ticket inteiro no 360,
// mas a IA recebe só o que serve para formular a resposta, dentro de um teto
// — cada rune daqui é reenviado em toda rodada do agente (TPM 8K).
const (
	maxRunasDescricaoTicket = 700
	maxRunasInteracaoTicket = 700
	maxRunasResumoTicket    = 2500
)

// resumoMensagensTicket formata o resumo do ticket para a IA: a descrição
// (primeira mensagem, o pedido original) e a última interação que NÃO é do
// autor da sessão — o último recado do outro lado, que é o que a resposta
// precisa endereçar. Interações intermediárias ficam de fora; a nota diz
// quantas existem no 360. autorSessao vazio desativa o filtro (pega a última).
func resumoMensagensTicket(mensagens []rota360.MensagemTicket360, autorSessao string) string {
	indiceDesc := -1
	for i, m := range mensagens {
		if m.Tipo == "descricao" && strings.TrimSpace(m.Corpo) != "" {
			indiceDesc = i
			break
		}
	}
	indiceUltima := -1
	for i := len(mensagens) - 1; i >= 0; i-- {
		m := mensagens[i]
		if m.Tipo == "sistema" || strings.TrimSpace(m.Corpo) == "" {
			continue
		}
		if autorSessao != "" && strings.EqualFold(strings.TrimSpace(m.Autor), autorSessao) {
			continue // mensagem da própria sessão: não é o "último recado"
		}
		indiceUltima = i
		break
	}
	if indiceDesc < 0 && indiceUltima < 0 {
		return ""
	}

	var validas int
	for _, m := range mensagens {
		if m.Tipo != "sistema" && strings.TrimSpace(m.Corpo) != "" {
			validas++
		}
	}

	var sb strings.Builder
	if indiceDesc >= 0 {
		fmt.Fprintf(&sb, "[descrição] %s: %s\n\n",
			mensagens[indiceDesc].Autor, limitarTexto(mensagens[indiceDesc].Corpo, maxRunasDescricaoTicket))
	}
	if indiceUltima >= 0 && indiceUltima != indiceDesc {
		m := mensagens[indiceUltima]
		titulo := m.Tipo
		if titulo == "descricao" {
			titulo = "descrição"
		}
		fmt.Fprintf(&sb, "[última interação] %s: %s\n\n",
			m.Autor, limitarTexto(m.Corpo, maxRunasInteracaoTicket))
	}
	resumo := sb.String()
	if r := []rune(resumo); len(r) > maxRunasResumoTicket {
		resumo = string(r[:maxRunasResumoTicket]) + "…\n"
	}
	incluidas := 1
	if indiceUltima >= 0 && indiceUltima != indiceDesc {
		incluidas = 2
	}
	if validas > incluidas {
		resumo += fmt.Sprintf("(+%d interação(ões) anteriores no ticket no 360)\n", validas-incluidas)
	}
	return resumo
}

// autorSessao360 é o nome do usuário logado no 360, configurado uma vez em
// ⚙ Configurações; sem ele, o resumo usa o responsável do ticket como
// aproximação de "quem responde pelo app".
func (a *App) autorSessao360() string {
	if n := strings.TrimSpace(a.configGet(a.ctx, cfgAutor360)); n != "" {
		return n
	}
	return ""
}

// mensagemTicketDetalhe monta o briefing inicial do chat: identificação do
// ticket, o que ele pede, o último recado do cliente e a instrução de puxar
// do 360 só os dados que faltarem para formular a resposta.
func mensagemTicketDetalhe(det *rota360.TicketDetalhe360, autorSessao string) string {
	var sb strings.Builder
	assunto := det.AssuntoNome
	if assunto == "" {
		assunto = det.CategoriaNome
	}
	fmt.Fprintf(&sb, "Analise o ticket #%s (%s) do cliente %s (código service %s), assunto %s.\n\n",
		det.Numero, det.Titulo, det.Solicitante, det.CodService, assunto)
	sb.WriteString(resumoMensagensTicket(det.Mensagens, autorSessao))
	sb.WriteString("A partir do que o ticket pede, decida quais dados do cliente faltam para formular a resposta ")
	sb.WriteString("e consulte SÓ isso com as ferramentas (financeiro, equipamentos, atendimentos — cada uma é separada). ")
	sb.WriteString("Depois resuma o caso e diga os próximos passos.")
	return sb.String()
}

// primeiroCodigo devolve o primeiro código numérico isolado do texto
// (não pode estar colado em letra, para não pegar pedaços de palavras).
// "360" é pulado: é o nome do sistema (domínio/título da janela), não código.
func primeiroCodigo(s string) string {
	for _, m := range regexCodigo.FindAllString(s, -1) {
		if m == "360" {
			continue
		}
		if _, err := strconv.ParseInt(m, 10, 64); err == nil {
			return m
		}
	}
	return ""
}

// codigoDoTicketNaFila procura o uuid na fila de tickets do 360 e devolve
// o código service do cliente. Melhor esforço: sem sessão ou fora da
// primeira página da fila, devolve vazio.
func (a *App) codigoDoTicketNaFila(uuid string) string {
	c := a.rotaAtual()
	if c == nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(a.ctx, 10*time.Second)
	defer cancel()
	for _, view := range []string{"em_aberto", "meus_em_aberto"} {
		itens, _, err := c.TicketsDaFila(ctx, view, 1, 50)
		if err != nil {
			return ""
		}
		for _, t := range itens {
			if strings.EqualFold(t.ID, uuid) && t.CodigoService != "" {
				return t.CodigoService
			}
		}
	}
	return ""
}

// CapturarTicketDaTela é o binding para o frontend recapturar a tela sob
// demanda (ex.: botão no chat).
func (a *App) CapturarTicketDaTela() TicketDaTela {
	return a.identificarDaTela(tela.Capturar())
}
