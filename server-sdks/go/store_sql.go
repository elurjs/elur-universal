package elursdui

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

// KVStore abstrae persistencia durable (FileStore, PostgreSQL, SQLite) sin
// acoplar el core Go a drivers externos.
type KVStore interface {
	Get(ctx context.Context, key string) (string, bool, error)
	Set(ctx context.Context, key, value string) error
	Delete(ctx context.Context, key string) error
}

// FileStore persiste estado de forma atómica (write tmp + rename) en disco.
type FileStore struct {
	mu   sync.Mutex
	path string
}

func NewFileStore(path string) *FileStore {
	return &FileStore{path: path}
}

func (f *FileStore) loadAll() (map[string]string, error) {
	raw, err := os.ReadFile(f.path)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]string{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	if len(raw) == 0 {
		return out, nil
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (f *FileStore) saveAll(m map[string]string) error {
	dir := filepath.Dir(f.path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return err
	}
	tmpFile, err := os.CreateTemp(dir, ".elur-store-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmpFile.Name()
	if err := tmpFile.Chmod(0o600); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpName)
		return err
	}
	if _, err := tmpFile.Write(raw); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpName)
		return err
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, f.path); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

func (f *FileStore) Get(_ context.Context, key string) (string, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	m, err := f.loadAll()
	if err != nil {
		return "", false, err
	}
	v, ok := m[key]
	return v, ok, nil
}

func (f *FileStore) Set(_ context.Context, key, value string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	m, err := f.loadAll()
	if err != nil {
		return err
	}
	m[key] = value
	return f.saveAll(m)
}

func (f *FileStore) Delete(_ context.Context, key string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	m, err := f.loadAll()
	if err != nil {
		return err
	}
	delete(m, key)
	return f.saveAll(m)
}

// SQLDialect selecciona el estilo de placeholders SQL (Postgres $1 vs SQLite ?).
type SQLDialect string

const (
	DialectPostgres SQLDialect = "postgres"
	DialectSQLite   SQLDialect = "sqlite"
)

var safeSQLIdentRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// SQLStore implementa KVStore sobre `database/sql` estándar de Go (compatible
// con pgx, lib/pq, modernc.org/sqlite y mattn/go-sqlite3 sin deps en go.mod).
type SQLStore struct {
	db      *sql.DB
	table   string
	dialect SQLDialect
}

func NewSQLStore(db *sql.DB, dialect SQLDialect, table string) (*SQLStore, error) {
	if table == "" {
		table = "elur_sdui_kv"
	}
	if !safeSQLIdentRe.MatchString(table) {
		return nil, fmt.Errorf("invalid SQL table name: %q", table)
	}
	return &SQLStore{db: db, table: table, dialect: dialect}, nil
}

func (s *SQLStore) Init(ctx context.Context) error {
	ddl := fmt.Sprintf(
		"CREATE TABLE IF NOT EXISTS %s (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at BIGINT NOT NULL)",
		s.table,
	)
	_, err := s.db.ExecContext(ctx, ddl)
	return err
}

func (s *SQLStore) Get(ctx context.Context, key string) (string, bool, error) {
	q := fmt.Sprintf("SELECT v FROM %s WHERE k = ?", s.table)
	if s.dialect == DialectPostgres {
		q = fmt.Sprintf("SELECT v FROM %s WHERE k = $1", s.table)
	}
	var val string
	err := s.db.QueryRowContext(ctx, q, key).Scan(&val)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return val, true, nil
}

func (s *SQLStore) Set(ctx context.Context, key, value string) error {
	now := time.Now().UnixMilli()
	q := fmt.Sprintf(
		"INSERT INTO %s (k, v, updated_at) VALUES (?, ?, ?) "+
			"ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at",
		s.table,
	)
	if s.dialect == DialectPostgres {
		q = fmt.Sprintf(
			"INSERT INTO %s (k, v, updated_at) VALUES ($1, $2, $3) "+
				"ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = EXCLUDED.updated_at",
			s.table,
		)
	}
	_, err := s.db.ExecContext(ctx, q, key, value, now)
	return err
}

func (s *SQLStore) Delete(ctx context.Context, key string) error {
	q := fmt.Sprintf("DELETE FROM %s WHERE k = ?", s.table)
	if s.dialect == DialectPostgres {
		q = fmt.Sprintf("DELETE FROM %s WHERE k = $1", s.table)
	}
	_, err := s.db.ExecContext(ctx, q, key)
	return err
}
