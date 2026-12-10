package main

import (
	"log"
	"net/http"
	"os"

	"github.com/AjTopper/vanicare/internal/db"
	"github.com/AjTopper/vanicare/internal/handlers"
	"github.com/AjTopper/vanicare/internal/voice"
	"github.com/AjTopper/vanicare/internal/ws"
	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"
	"github.com/joho/godotenv"
)

func main() {
	// Load .env from project root (../.env) when running inside backend/, or ./.env otherwise
	if _, err := os.Stat("../.env"); err == nil {
		_ = godotenv.Load("../.env")
	} else {
		_ = godotenv.Load(".env")
	}

	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		dbURL = "host=localhost user=vanicare password=vanicare_pass dbname=vanicare_db port=5432 sslmode=disable"
	}

	redisAddr := os.Getenv("REDIS_ADDR")
	if redisAddr == "" {
		redisAddr = "localhost:6379"
	}

	// Default to port 8080 if PORT is not specified in .env
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	// Initialize PostgreSQL (GORM) + Redis
	store, err := db.Connect(dbURL, redisAddr)
	if err != nil {
		log.Fatalf("startup failed: %v", err)
	}

	// Initialize and start the real-time WebSocket Event Hub in the background
	hub := ws.NewHub()
	go hub.Run()

	// Inject both the database Store and the WebSocket Hub into our HTTP handlers
	h := &handlers.Handler{
		Store: store,
		Hub:   hub,
	}

	// Create a Gin router with default Logger and Recovery middleware
	r := gin.Default()
	// Allow cross-origin requests from our local React/Vite frontend during development
	r.Use(cors.Default())

	// Health-check route to verify container and database readiness
	r.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{
			"status": "ok",
			"db":     "gorm+postgres",
			"redis":  "connected",
		})
	})

	// WebSocket endpoint for the live Supervisor & Triage Nurse Console
	r.GET("/ws/dashboard", hub.ServeDashboardWS)

	// WebSocket endpoint for real-time multilingual patient voice calls (Gemini Live Relay)
	voiceRelay := &voice.Relay{Store: store, Hub: hub}
	r.GET("/ws/call", voiceRelay.ServeCallWS)

	// Group all hospital receptionist tool and admin endpoints under /api
	api := r.Group("/api")
	{
		// Initial snapshot of doctors, slots, queues, and audit logs for the Nurse Console
		api.GET("/dashboard/snapshot", h.GetDashboardSnapshot)
		// Patient identification & fuzzy duplicate check
		api.POST("/tools/identify-patient", h.IdentifyPatient)
		// Phonetic check + row-locked appointment booking
		api.POST("/tools/book-slot", h.BookSlot)
		// Live OPD queue & billing/TPA status lookup
		api.GET("/tools/status", h.GetStatus)
		// Grounded hospital SOP lookup (lab prep, documents, directions)
		api.GET("/tools/sop", h.GetSOP)
		// Red-flag clinical escalation & Whisper-Brief handoff trigger
		api.POST("/tools/escalate", h.EscalateToStaff)
		// Supervisor dashboard trigger to simulate doctor delay & reserve shadow slots
		api.POST("/admin/doctor-delay", h.TriggerDoctorDelay)

		api.POST("/admin/rebook-cascade", h.RebookCascade)

		api.POST("/admin/reset-demo", h.ResetDemoState)
	}

	// Start listening for incoming HTTP & WebSocket requests
	log.Printf("VaniCare Go API + Voice Relay running on :%s", port)
	if err := r.Run(":" + port); err != nil {
		log.Fatalf("server error: %v", err)
	}
}
