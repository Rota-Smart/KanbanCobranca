package db

func init() {
	migrations = append(migrations, migracao025())
}

// migracao025: tabela upgrades para monitoramento completo dos tickets de
// upgrade fechados (venda, comodato, serviço, total, comissão e sem_venda).
func migracao025() string {
	return `
CREATE TABLE IF NOT EXISTS upgrades (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id       INTEGER NOT NULL UNIQUE REFERENCES tickets(id) ON DELETE CASCADE,
    venda_cents     INTEGER NOT NULL DEFAULT 0,
    comodato_cents  INTEGER NOT NULL DEFAULT 0,
    servico_cents   INTEGER NOT NULL DEFAULT 0,
    total_cents     INTEGER NOT NULL DEFAULT 0,
    comissao_cents  INTEGER NOT NULL DEFAULT 0,
    sem_venda       INTEGER NOT NULL DEFAULT 0 CHECK (sem_venda IN (0,1)),
    observacoes     TEXT    NOT NULL DEFAULT '',
    created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`
}
