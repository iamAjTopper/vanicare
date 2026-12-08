package db

import (
	"context"
	"fmt"

	"github.com/AjTopper/vanicare/internal/models"
	"github.com/redis/go-redis/v9"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// Store wraps both our relational database (GORM/Postgres) and in-memory cache (Redis)
// so handlers can be cleanly dependency-injected without global variables.
type Store struct {
	DB    *gorm.DB
	Redis *redis.Client
}

// Connect initializes PostgreSQL via GORM, enables trigram extensions, runs schema migrations,
// seeds comprehensive Round 2 demo data, and verifies Redis connectivity.
func Connect(dsn, redisAddr string) (*Store, error) {
	gormDB, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		return nil, fmt.Errorf("gorm open: %w", err)
	}

	// Enable PostgreSQL's pg_trgm extension for similarity() fuzzy patient matching
	gormDB.Exec("CREATE EXTENSION IF NOT EXISTS pg_trgm;")

	if err := gormDB.AutoMigrate(
		&models.Patient{},
		&models.Doctor{},
		&models.Slot{},
		&models.BillingQueue{},
		&models.HospitalSOP{},
		&models.AuditEvent{},
	); err != nil {
		return nil, fmt.Errorf("automigrate: %w", err)
	}

	// Populate idempotent Round 2 demo dataset (safe across restarts)
	Seed(gormDB)

	rdb := redis.NewClient(&redis.Options{Addr: redisAddr})
	if err := rdb.Ping(context.Background()).Err(); err != nil {
		return nil, fmt.Errorf("redis ping: %w", err)
	}

	return &Store{DB: gormDB, Redis: rdb}, nil
}
