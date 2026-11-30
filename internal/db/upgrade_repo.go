package db

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

const (
	UpgradeVendaPct    = 5
	UpgradeServicoPct  = 5
	UpgradeComodatoPct = 75
)

// CalcularUpgrade devolve (totalCents, comissaoCents).
// Venda e serviço rendem 5%; comodato rende 75% do valor da parcela informado.
func CalcularUpgrade(vendaCents, comodatoCents, servicoCents int64) (int64, int64) {
	total := vendaCents + comodatoCents + servicoCents
	comissao := (vendaCents*UpgradeVendaPct)/100 +
		(servicoCents*UpgradeServicoPct)/100 +
		(comodatoCents*UpgradeComodatoPct)/100
	return total, comissao
}

type Upgrade struct {
	ID            int64  `json:"id"`
	TicketID      int64  `json:"ticketId"`
	NomeCliente   string `json:"nomeCliente"`
	CodService    string `json:"codService"`
	VendaCents    int64  `json:"vendaCents"`
	ComodatoCents int64  `json:"comodatoCents"`
	ServicoCents  int64  `json:"servicoCents"`
	TotalCents    int64  `json:"totalCents"`
	ComissaoCents int64  `json:"comissaoCents"`
	SemVenda      bool   `json:"semVenda"`
	Observacoes   string `json:"observacoes"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

type UpgradeRepo struct{ db *sql.DB }

func NewUpgradeRepo(db *sql.DB) *UpgradeRepo { return &UpgradeRepo{db: db} }

func condicaoTextoUpgradeSQLite(col string) string {
	return fmt.Sprintf(
		"(LOWER(%s) LIKE '%%upgrade%%' OR LOWER(%s) LIKE '%%ampliação%%' OR LOWER(%s) LIKE '%%ampliacao%%' OR %s LIKE '%%AMPLIAÇÃO%%' OR LOWER(%s) LIKE '%%adição%%' OR LOWER(%s) LIKE '%%adicao%%' OR %s LIKE '%%ADIÇÃO%%')",
		col, col, col, col, col, col, col,
	)
}

func (r *UpgradeRepo) EhCardUpgrade(ctx context.Context, ticketID int64) (bool, error) {
	var n int
	err := r.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM tickets t
		WHERE t.id = ? AND t.apagado = 0 AND (
			`+condicaoTextoUpgradeSQLite("t.tipo_ticket")+`
			OR EXISTS (
				SELECT 1 FROM tickets_vinculos v
				WHERE v.ticket_id = t.id AND `+condicaoTextoUpgradeSQLite("v.assunto")+`
			)
		)
	`, ticketID).Scan(&n)
	return n > 0, err
}

func (r *UpgradeRepo) Pendente(ctx context.Context, ticketID int64) (bool, error) {
	eh, err := r.EhCardUpgrade(ctx, ticketID)
	if err != nil || !eh {
		return false, err
	}
	var n int
	err = r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM upgrades WHERE ticket_id = ?`, ticketID).Scan(&n)
	if err != nil {
		return false, err
	}
	return n == 0, nil
}

func (r *UpgradeRepo) Salvar(ctx context.Context, ticketID, vendaCents, comodatoCents, servicoCents int64, semVenda bool, observacoes string) (*Upgrade, error) {
	if semVenda {
		vendaCents, comodatoCents, servicoCents = 0, 0, 0
	}
	if vendaCents < 0 || comodatoCents < 0 || servicoCents < 0 {
		return nil, fmt.Errorf("valores não podem ser negativos")
	}
	if !semVenda && vendaCents == 0 && comodatoCents == 0 && servicoCents == 0 {
		return nil, fmt.Errorf("informe ao menos um valor ou marque como sem venda")
	}
	totalCents, comissaoCents := CalcularUpgrade(vendaCents, comodatoCents, servicoCents)
	semInt := 0
	if semVenda {
		semInt = 1
	}
	obs := strings.TrimSpace(observacoes)
	agora := time.Now().UTC().Format(time.RFC3339)

	_, err := r.db.ExecContext(ctx, `
		INSERT INTO upgrades (ticket_id, venda_cents, comodato_cents, servico_cents, total_cents, comissao_cents, sem_venda, observacoes, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(ticket_id) DO UPDATE SET
			venda_cents    = excluded.venda_cents,
			comodato_cents = excluded.comodato_cents,
			servico_cents  = excluded.servico_cents,
			total_cents    = excluded.total_cents,
			comissao_cents = excluded.comissao_cents,
			sem_venda      = excluded.sem_venda,
			observacoes    = excluded.observacoes,
			updated_at     = excluded.updated_at
	`, ticketID, vendaCents, comodatoCents, servicoCents, totalCents, comissaoCents, semInt, obs, agora)
	if err != nil {
		return nil, err
	}
	return r.PorTicket(ctx, ticketID)
}

func (r *UpgradeRepo) PorTicket(ctx context.Context, ticketID int64) (*Upgrade, error) {
	var u Upgrade
	var semInt int
	err := r.db.QueryRowContext(ctx, `
		SELECT u.id, u.ticket_id, COALESCE(t.nome_cliente, ''), COALESCE(t.cod_service, ''),
		       u.venda_cents, u.comodato_cents, u.servico_cents, u.total_cents, u.comissao_cents,
		       u.sem_venda, u.observacoes, u.created_at, u.updated_at
		FROM upgrades u
		JOIN tickets t ON t.id = u.ticket_id
		WHERE u.ticket_id = ?
	`, ticketID).Scan(
		&u.ID, &u.TicketID, &u.NomeCliente, &u.CodService,
		&u.VendaCents, &u.ComodatoCents, &u.ServicoCents, &u.TotalCents, &u.ComissaoCents,
		&semInt, &u.Observacoes, &u.CreatedAt, &u.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	u.SemVenda = semInt != 0
	return &u, nil
}

func (r *UpgradeRepo) Listar(ctx context.Context) ([]Upgrade, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT u.id, u.ticket_id, COALESCE(t.nome_cliente, ''), COALESCE(t.cod_service, ''),
		       u.venda_cents, u.comodato_cents, u.servico_cents, u.total_cents, u.comissao_cents,
		       u.sem_venda, u.observacoes, u.created_at, u.updated_at
		FROM upgrades u
		JOIN tickets t ON t.id = u.ticket_id
		WHERE t.apagado = 0
		ORDER BY u.created_at DESC, u.id DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Upgrade{}
	for rows.Next() {
		var u Upgrade
		var semInt int
		if err := rows.Scan(
			&u.ID, &u.TicketID, &u.NomeCliente, &u.CodService,
			&u.VendaCents, &u.ComodatoCents, &u.ServicoCents, &u.TotalCents, &u.ComissaoCents,
			&semInt, &u.Observacoes, &u.CreatedAt, &u.UpdatedAt,
		); err != nil {
			return nil, err
		}
		u.SemVenda = semInt != 0
		out = append(out, u)
	}
	return out, rows.Err()
}

// PendentesFechados retorna cards de upgrade já em Ticket Fechado sem registro em upgrades.
func (r *UpgradeRepo) PendentesFechados(ctx context.Context) ([]Ticket, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT t.id, t.nome_cliente, t.tipo_ticket, t.numero_ticket, t.cod_service,
		       t.endereco, t.telefone, t.coluna_atual, t.posicao, t.observacoes,
		       t.created_at, t.updated_at
		FROM tickets t
		WHERE t.apagado = 0
		  AND t.coluna_atual = 'Ticket Fechado'
		  AND (
			`+condicaoTextoUpgradeSQLite("t.tipo_ticket")+`
			OR EXISTS (SELECT 1 FROM tickets_vinculos v WHERE v.ticket_id = t.id AND `+condicaoTextoUpgradeSQLite("v.assunto")+`)
		  )
		  AND NOT EXISTS (SELECT 1 FROM upgrades u WHERE u.ticket_id = t.id)
		ORDER BY t.updated_at DESC, t.id DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Ticket{}
	for rows.Next() {
		var t Ticket
		if err := rows.Scan(
			&t.ID, &t.NomeCliente, &t.TipoTicket, &t.NumeroTicket, &t.CodService,
			&t.Endereco, &t.Telefone, &t.ColunaAtual, &t.Posicao, &t.Observacoes,
			&t.CreatedAt, &t.UpdatedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}
