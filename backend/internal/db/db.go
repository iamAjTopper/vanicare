package db

import (
	"context"
	"fmt"
	"time"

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
// seeds initial hospital data, and verifies Redis connectivity.
func Connect(dsn, redisAddr string) (*Store, error) {
	// Open a connection pool to PostgreSQL using the DSN from .env
	gormDB, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		return nil, fmt.Errorf("gorm open: %w", err)
	}

	// Enable PostgreSQL's pg_trgm extension so we can run similarity() queries
	// to catch near-duplicate patient names (e.g., "Ramesh Kumar" vs "Ramesh Kumaar").
	gormDB.Exec("CREATE EXTENSION IF NOT EXISTS pg_trgm;")

	// AutoMigrate inspects our Go structs and automatically creates/updates the corresponding
	// PostgreSQL tables, columns, and indexes without needing manual CREATE TABLE SQL scripts.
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

	// Populate initial doctors, slots, patients, and SOPs if the database is brand new
	seedData(gormDB)

	// Initialize Redis client for fast call-session state and live queue caching
	rdb := redis.NewClient(&redis.Options{Addr: redisAddr})
	if err := rdb.Ping(context.Background()).Err(); err != nil {
		return nil, fmt.Errorf("redis ping: %w", err)
	}

	return &Store{DB: gormDB, Redis: rdb}, nil
}

// seedData inserts realistic Indian hospital records on first boot so all demo scenarios work immediately.
func seedData(db *gorm.DB) {
	// Guard check: if doctors already exist, skip seeding so restarts don't duplicate records
	var count int64
	db.Model(&models.Doctor{}).Count(&count)
	if count > 0 {
		return
	}

	// 1. Seed doctors across key OPD departments (two in Cardiology to demonstrate Doctor-Delay Cascade)
	doctors := []models.Doctor{
		{Name: "Dr. Rajesh Rao", Department: "Cardiology", FloorRoom: "2nd Floor, Wing B - Room 204"},
		{Name: "Dr. Priya Nair", Department: "Cardiology", FloorRoom: "2nd Floor, Wing B - Room 206"},
		{Name: "Dr. Vikram Sharma", Department: "Orthopaedics", FloorRoom: "1st Floor, Wing A - Room 102"},
		{Name: "Dr. Ananya Kulkarni", Department: "General Medicine", FloorRoom: "Ground Floor, OPD-4"},
	}
	db.Create(&doctors)

	// 2. Generate four 30-minute appointment slots per doctor starting 2 hours from current server time
	base := time.Now().Truncate(time.Hour).Add(2 * time.Hour)
	for _, doc := range doctors {
		for i := 0; i < 4; i++ {
			db.Create(&models.Slot{
				DoctorID: doc.ID,
				SlotTime: base.Add(time.Duration(i*30) * time.Minute),
				Status:   "AVAILABLE",
			})
		}
	}

	// 3. Seed patients, including an intentional spelling variant to demo pg_trgm duplicate resolution
	patients := []models.Patient{
		{FullName: "Ramesh Kumar", Phone: "+919876543210", DOB: "1971-05-14", PreferredLang: "hi"},
		{FullName: "Ramesh Kumaar", Phone: "+919876543211", DOB: "1971-05-14", PreferredLang: "hi"},
		{FullName: "Lakshmi Devi", Phone: "+919123456780", DOB: "1964-11-02", PreferredLang: "kn", ProxyPhone: "+919988776655"},
	}
	db.Create(&patients)

	// 4. Seed an active OPD queue and pending TPA insurance bill for Ramesh Kumar
	db.Create(&models.BillingQueue{
		PatientID:       patients[0].ID,
		TokenNumber:     "CARD-102",
		QueueAheadCount: 3,
		BillAmount:      1200,
		BillStatus:      "PENDING_TPA",
	})

	// 5. Seed grounded hospital SOPs (Lab prep, TPA documents, and floor wayfinding)
	sops := []models.HospitalSOP{
		{
			Category:       "LAB_PREP",
			Keyword:        "lipid",
			VerifiedAnswer: "Lipid Profile & Fasting Blood Sugar require a 10-12 hour water-only fast. Do not drink coffee, tea, or juice before sample collection.",
		},
		{
			Category:       "LAB_PREP",
			Keyword:        "ecg",
			VerifiedAnswer: "Avoid caffeine and heavy exercise for 4 hours before an ECG or TMT. Wear loose, comfortable clothing.",
		},
		{
			Category:       "DOCUMENTS",
			Keyword:        "insurance",
			VerifiedAnswer: "For Cashless TPA claims, bring your Aadhaar/Government ID, Insurance E-Card, and last 6 months of diagnostic reports to the Ground Floor TPA Desk.",
		},
		{
			Category:       "DIRECTIONS",
			Keyword:        "cardiology",
			VerifiedAnswer: "Cardiology OPD and ECG Diagnostics are located on the 2nd Floor, Wing B (take Lift Bank 2).",
		},
	}
	db.Create(&sops)
}
