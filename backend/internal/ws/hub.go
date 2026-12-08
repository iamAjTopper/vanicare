package ws

import (
	"encoding/json"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

// Event represents a standardized real-time message pushed from the Go backend
// to all connected Supervisor & Triage Nurse Console clients.
type Event struct {
	Type      string    `json:"type"`       // e.g., CALL_STARTED, JOURNEY_STAGE_UPDATED, TOOL_EXECUTED, RED_FLAG_ESCALATED
	SessionID string    `json:"session_id"` // Ties the event to a specific active caller session
	Stage     string    `json:"stage"`      // Current stage of the 6-step patient journey
	Timestamp time.Time `json:"timestamp"`  // Server UTC timestamp for live dashboard timelines
	Payload   any       `json:"payload"`    // Flexible JSON payload (tool result, transcript delta, triage card, etc.)
}

// Hub maintains the active set of connected dashboard WebSocket clients and safely
// broadcasts events across goroutines without race conditions.
type Hub struct {
	// mu protects concurrent reads/writes to the clients map.
	mu sync.RWMutex
	// clients tracks every active Nurse Console browser tab connected to /ws/dashboard.
	clients map[*websocket.Conn]bool
	// broadcast is a buffered channel that queues outgoing events so HTTP/voice handlers never block.
	broadcast chan Event
}

// upgrader converts an incoming HTTP GET /ws/dashboard request into a persistent WebSocket connection.
var upgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 1024,
	// Allow connections from any local dev port (React Vite on :5173, static test files, etc.)
	CheckOrigin: func(r *http.Request) bool {
		return true
	},
}

// NewHub allocates and initializes a new WebSocket Hub instance.
func NewHub() *Hub {
	return &Hub{
		clients:   make(map[*websocket.Conn]bool),
		broadcast: make(chan Event, 256),
	}
}

// Run starts the background event loop that fans out every queued Event to all connected clients.
// Launch this in its own goroutine (`go hub.Run()`) inside main.go.
func (h *Hub) Run() {
	for event := range h.broadcast {
		data, err := json.Marshal(event)
		if err != nil {
			log.Printf("[ws] failed to marshal event: %v", err)
			continue
		}

		// Acquire a read lock while iterating over active dashboard connections
		h.mu.RLock()
		for conn := range h.clients {
			if err := conn.WriteMessage(websocket.TextMessage, data); err != nil {
				log.Printf("[ws] client write error, closing connection: %v", err)
				conn.Close()
				// Schedule cleanup outside the read lock
				go h.removeClient(conn)
			}
		}
		h.mu.RUnlock()
	}
}

// removeClient safely deletes a disconnected WebSocket client under a full write lock.
func (h *Hub) removeClient(conn *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, exists := h.clients[conn]; exists {
		delete(h.clients, conn)
		_ = conn.Close()
	}
}

// Emit queues a live event for broadcast to all connected Nurse Console dashboards.
// Safe to call from any REST handler or Gemini Live voice goroutine.
func (h *Hub) Emit(eventType, sessionID, stage string, payload any) {
	if h == nil {
		return
	}
	evt := Event{
		Type:      eventType,
		SessionID: sessionID,
		Stage:     stage,
		Timestamp: time.Now().UTC(),
		Payload:   payload,
	}

	select {
	case h.broadcast <- evt:
	default:
		log.Printf("[ws] broadcast channel full, dropping event: %s", eventType)
	}
}

// ServeDashboardWS is the Gin handler for GET /ws/dashboard.
// Upgrades the browser connection, sends an immediate welcome handshake, and keeps the socket alive.
func (h *Hub) ServeDashboardWS(c *gin.Context) {
	conn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		log.Printf("[ws] upgrade failed: %v", err)
		return
	}

	// Register the newly connected Nurse Console tab
	h.mu.Lock()
	h.clients[conn] = true
	h.mu.Unlock()

	log.Printf("[ws] dashboard client connected (total: %d)", len(h.clients))

	// Send an immediate confirmation frame so the UI knows the live feed is active
	_ = conn.WriteJSON(Event{
		Type:      "DASHBOARD_CONNECTED",
		Stage:     "IDLE",
		Timestamp: time.Now().UTC(),
		Payload:   gin.H{"message": "Connected to VaniCare Live Operations Stream"},
	})

	// Keep reading control/ping frames until the browser tab closes, then clean up
	defer h.removeClient(conn)
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			break
		}
	}
}
