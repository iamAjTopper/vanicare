package main

import (
	"log"
	"net/http"
	"os"

	"github.com/AjTopper/vanicare/internal/db"
	"github.com/AjTopper/vanicare/internal/handlers"
	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"
	"github.com/joho/godotenv"
)

func main() {
	// Load environment variables from the root .env file (two directories above backend/cmd/api)
	// Try loading .env from root or current folder
	// .env is in D:\Hackahon\vanicare\.env (one level up from backend/)
	if err := godotenv.Load("../.env", ".env"); err != nil {
		log.Printf("warning: .env not loaded: %v", err)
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

	// Initialize PostgreSQL (via GORM) and Redis connections; exit immediately if either fails
	store, err := db.Connect(os.Getenv("DATABASE_URL"), os.Getenv("REDIS_ADDR"))
	if err != nil {
		log.Fatalf("startup failed: %v", err)
	}

	// Inject the database store into our HTTP handlers
	h := &handlers.Handler{Store: store}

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

	// Group all hospital receptionist tool and admin endpoints under /api
	api := r.Group("/api")
	{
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
	}

	// Start listening for incoming HTTP requests
	log.Printf("VaniCare Go API running on :%s", port)
	if err := r.Run(":" + port); err != nil {
		log.Fatalf("server error: %v", err)
	}
}
