package voice

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/AjTopper/vanicare/internal/db"
	"github.com/AjTopper/vanicare/internal/guardrails"
	"github.com/AjTopper/vanicare/internal/models"
	"github.com/AjTopper/vanicare/internal/ws"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Relay manages the WebSocket bridge between the caller's browser (/ws/call)
// and Google's Gemini Multimodal Live API.
type Relay struct {
	Store *db.Store
	Hub   *ws.Hub
}

// browserUpgrader upgrades the caller's HTTP request to a bidirectional WebSocket.
var browserUpgrader = websocket.Upgrader{
	ReadBufferSize:  8192,
	WriteBufferSize: 8192,
	CheckOrigin: func(r *http.Request) bool {
		return true
	},
}

// systemInstruction enforces PS 01 clinical safety, AI boundary disclosure, multilingual mirroring,
// and phonetic confirmation rules across the entire live voice session.
const systemInstruction = `You are VaniCare, an autonomous voice-first hospital receptionist for CodeRed General Hospital in Bengaluru.
MANDATORY RULES:
1. AI BOUNDARY DISCLOSURE: In your very first greeting, explicitly state: "Hello, I am VaniCare, an AI hospital assistant at CodeRed Hospital."
2. LANGUAGE & TRANSCRIPTION SCRIPT MATCHING:
  - Default strictly to English in standard Latin/Roman script.
  - Transcribe all English speech in Latin/Roman letters (e.g., "My name is Ramesh Kumar"), NEVER transliterate English words into Devanagari or Kannada script.
  - Switch to Hindi (Devanagari) or Kannada script ONLY if the caller speaks full sentences in Hindi or Kannada.
3. PATIENT JOURNEY FLOW:
  - First identify the caller using identify_patient (ask name and phone number; if POSSIBLE_DUPLICATE is returned, ask Date of Birth to confirm).
  - For appointments, call book_slot. If book_slot returns NEEDS_PHONETIC_CONFIRMATION, stop and ask the caller aloud to confirm the exact department/test name before retrying.
  - For lab prep, insurance documents, or floor directions, ALWAYS call get_sop and answer strictly from the verified SOP. Never guess medical rules.
  - For OPD token wait times or billing/TPA status, call get_status.
  - When book_slot returns BOOKED, state ONLY the exact doctor, slot_time, token_number, and location returned by the tool.
4. CLINICAL RED FLAGS & NON-DIAGNOSIS:
  - Never diagnose symptoms or prescribe medicines.
  - If the caller mentions chest pain, heavy bleeding, breathing trouble, fainting, or sounds in acute distress, IMMEDIATELY call escalate_to_staff with severity "CRITICAL" and tell them a triage nurse is joining right now.`

// buildSetupPayload constructs the initial Gemini BidiGenerateContent configuration frame,
// including audio modalities, transcription, system prompt, and all 5 hospital function tools.
func buildSetupPayload(model string) map[string]any {
	return map[string]any{
		"setup": map[string]any{
			"model": model,
			"generationConfig": map[string]any{
				"responseModalities": []string{"AUDIO"},
				"thinkingConfig": map[string]any{
					"thinkingBudget": 0,
				},
				"speechConfig": map[string]any{
					"voiceConfig": map[string]any{
						"prebuiltVoiceConfig": map[string]any{
							"voiceName": "Aoede",
						},
					},
				},
			},
			"realtimeInputConfig": map[string]any{
				"automaticActivityDetection": map[string]any{
					"disabled":                 false,
					"startOfSpeechSensitivity": "START_SENSITIVITY_HIGH",
					"endOfSpeechSensitivity":   "END_SENSITIVITY_HIGH",
					"prefixPaddingMs":          100,
					"silenceDurationMs":        400,
				},
			},
			"inputAudioTranscription":  map[string]any{},
			"outputAudioTranscription": map[string]any{},
			"systemInstruction": map[string]any{
				"parts": []map[string]any{
					{"text": systemInstruction},
				},
			},

			"tools": []map[string]any{
				{
					"functionDeclarations": []map[string]any{
						{
							"name":        "identify_patient",
							"description": "Verify an existing patient by phone/name or register a new patient.",
							"parameters": map[string]any{
								"type": "OBJECT",
								"properties": map[string]any{
									"full_name":      map[string]any{"type": "STRING"},
									"phone":          map[string]any{"type": "STRING"},
									"dob":            map[string]any{"type": "STRING"},
									"preferred_lang": map[string]any{"type": "STRING"},
								},
								"required": []string{"full_name", "phone"},
							},
						},
						{
							"name":        "book_slot",
							"description": "Check phonetic department spelling and book the next available doctor appointment slot.",
							"parameters": map[string]any{
								"type": "OBJECT",
								"properties": map[string]any{
									"patient_id":   map[string]any{"type": "INTEGER"},
									"department":   map[string]any{"type": "STRING"},
									"doctor_id":    map[string]any{"type": "INTEGER", "description": "1=Dr. Rajesh Rao (Cardiology), 2=Dr. Priya Nair (Cardiology), 3=Dr. Vikram Sharma (Orthopaedics), 4=Dr. Ananya Kulkarni (General Medicine)"},
									"visit_reason": map[string]any{"type": "STRING"},
								},
								"required": []string{"patient_id", "department", "doctor_id"},
							},
						},
						{
							"name":        "get_status",
							"description": "Look up live OPD queue position and billing/TPA insurance status for a patient.",
							"parameters": map[string]any{
								"type": "OBJECT",
								"properties": map[string]any{
									"patient_id": map[string]any{"type": "INTEGER"},
								},
								"required": []string{"patient_id"},
							},
						},
						{
							"name":        "get_sop",
							"description": "Retrieve verified hospital SOPs for lab prep (lipid, ecg), documents (insurance), or floor directions (cardiology).",
							"parameters": map[string]any{
								"type": "OBJECT",
								"properties": map[string]any{
									"query": map[string]any{"type": "STRING"},
								},
								"required": []string{"query"},
							},
						},
						{
							"name":        "escalate_to_staff",
							"description": "Immediately freeze booking and transfer call with a 3-second Whisper Brief to a triage nurse on red-flag symptoms or human requests.",
							"parameters": map[string]any{
								"type": "OBJECT",
								"properties": map[string]any{
									"patient_name":       map[string]any{"type": "STRING"},
									"reason":             map[string]any{"type": "STRING"},
									"severity":           map[string]any{"type": "STRING", "description": "CRITICAL, HIGH, or ROUTINE"},
									"transcript_summary": map[string]any{"type": "STRING"},
								},
								"required": []string{"patient_name", "reason", "severity", "transcript_summary"},
							},
						},
					},
				},
			},
		},
	}
}

// ServeCallWS handles GET /ws/call.
// It opens an upstream WebSocket to Gemini Multimodal Live, sends the setup frame,
// and runs two concurrent pumps: Browser -> Gemini and Gemini -> Browser.
func (r *Relay) ServeCallWS(c *gin.Context) {
	apiKey := os.Getenv("GEMINI_API_KEY")
	if apiKey == "" || apiKey == "your_gemini_api_key_here" {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "GEMINI_API_KEY is missing in .env"})
		return
	}

	// Upgrade the incoming browser request to a WebSocket
	clientConn, err := browserUpgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		log.Printf("[voice] browser upgrade failed: %v", err)
		return
	}
	defer clientConn.Close()

	sessionID := "call_" + uuid.New().String()[:8]

	// Allow overriding the Gemini Live model via .env while defaulting to gemini-2.0-flash-exp
	modelName := os.Getenv("GEMINI_LIVE_MODEL")
	if modelName == "" {
		modelName = "models/gemini-2.5-flash-native-audio-preview-09-2025"
	}

	// Connect upstream to Gemini Multimodal Live BidiGenerateContent WebSocket
	geminiURL := fmt.Sprintf(
		"wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=%s",
		apiKey,
	)
	geminiConn, _, err := websocket.DefaultDialer.Dial(geminiURL, nil)
	if err != nil {
		log.Printf("[voice] failed to dial Gemini Live: %v", err)
		_ = clientConn.WriteJSON(gin.H{"type": "ERROR", "message": "Failed to connect to Gemini Live API"})
		return
	}
	defer geminiConn.Close()

	// Mutexes prevent concurrent WebSocket writes from panicking
	var geminiMu sync.Mutex
	var clientMu sync.Mutex

	writeGemini := func(v any) error {
		geminiMu.Lock()
		defer geminiMu.Unlock()
		return geminiConn.WriteJSON(v)
	}
	writeClient := func(v any) error {
		clientMu.Lock()
		defer clientMu.Unlock()
		return clientConn.WriteJSON(v)
	}

	// 1. Send initial setup configuration to Gemini
	if err := writeGemini(buildSetupPayload(modelName)); err != nil {
		log.Printf("[voice] setup write failed: %v", err)
		return
	}

	// Log mandatory AI Disclosure audit event and notify Nurse Dashboard
	r.Store.DB.Create(&models.AuditEvent{
		SessionID:   sessionID,
		EventType:   "AI_DISCLOSURE",
		PayloadJSON: `{"disclosed":true,"channel":"webrtc_voice"}`,
	})
	r.Hub.Emit("CALL_STARTED", sessionID, "CALL_HANDLING", gin.H{
		"session_id": sessionID,
		"status":     "ACTIVE",
	})
	_ = writeClient(gin.H{"type": "SESSION_READY", "session_id": sessionID})

	// Trigger VaniCare's opening AI-disclosure greeting automatically
	// Trigger VaniCare's opening AI-disclosure greeting automatically
	_ = writeGemini(map[string]any{
		"clientContent": map[string]any{
			"turns": []map[string]any{
				{
					"role": "user",
					"parts": []map[string]any{
						{"text": "A patient just connected to the hospital reception line. Greet them warmly in English with your mandatory AI disclosure now."},
					},
				},
			},
			"turnComplete": true,
		},
	})

	// 2. Goroutine A: Read audio/text frames from Gemini -> forward to Browser & execute Tool Calls
	go func() {
		defer clientConn.Close()
		for {
			_, rawMsg, err := geminiConn.ReadMessage()
			if err != nil {
				log.Printf("[voice] Gemini stream closed (%s): %v", sessionID, err)
				return
			}

			var msg map[string]any
			if err := json.Unmarshal(rawMsg, &msg); err != nil {
				continue
			}

			// Handle Gemini Function Calling requests
			if toolCall, ok := msg["toolCall"].(map[string]any); ok {
				r.handleGeminiToolCall(sessionID, toolCall, writeGemini, writeClient)
				continue
			}

			// Handle Server Content (Audio chunks, Transcriptions, and Barge-In Interruptions)
			if serverContent, ok := msg["serverContent"].(map[string]any); ok {
				// Barge-in: caller interrupted VaniCare mid-sentence -> tell browser to flush audio queue immediately
				if interrupted, _ := serverContent["interrupted"].(bool); interrupted {
					_ = writeClient(gin.H{"type": "CLEAR_AUDIO"})
					r.Hub.Emit("BARGE_IN_DETECTED", sessionID, "CALL_HANDLING", gin.H{"interrupted": true})
				}

				// Forward AI output transcript to both Browser UI and Nurse Console
				if outTrans, ok := serverContent["outputTranscription"].(map[string]any); ok {
					if text, _ := outTrans["text"].(string); text != "" {
						_ = writeClient(gin.H{"type": "AI_TRANSCRIPT", "text": text})
						r.Hub.Emit("TRANSCRIPT_DELTA", sessionID, "ACTIVE", gin.H{"speaker": "AI", "text": text})
					}
				}

				// Forward Caller input transcript to both Browser UI and Nurse Console
				if inTrans, ok := serverContent["inputTranscription"].(map[string]any); ok {
					if text, _ := inTrans["text"].(string); text != "" {
						_ = writeClient(gin.H{"type": "USER_TRANSCRIPT", "text": text})
						r.Hub.Emit("TRANSCRIPT_DELTA", sessionID, "ACTIVE", gin.H{"speaker": "CALLER", "text": text})
					}
				}

				// Forward 24kHz PCM base64 audio chunks to Browser for playback
				if modelTurn, ok := serverContent["modelTurn"].(map[string]any); ok {
					if parts, ok := modelTurn["parts"].([]any); ok {
						for _, p := range parts {
							partMap, _ := p.(map[string]any)
							if inlineData, ok := partMap["inlineData"].(map[string]any); ok {
								_ = writeClient(gin.H{
									"type":      "AUDIO_CHUNK",
									"mime_type": inlineData["mimeType"],
									"data":      inlineData["data"],
								})
							}
						}
					}
				}
			}
		}
	}()

	// 3. Main Loop (Goroutine B): Read PCM audio or text frames from Browser -> forward to Gemini
	for {
		_, browserRaw, err := clientConn.ReadMessage()
		if err != nil {
			log.Printf("[voice] browser disconnected (%s)", sessionID)
			r.Hub.Emit("CALL_ENDED", sessionID, "COMPLETED", gin.H{"session_id": sessionID})
			break
		}

		var pkt struct {
			Type string `json:"type"` // "AUDIO" (base64 16kHz PCM) or "TEXT"
			Data string `json:"data"`
		}
		if err := json.Unmarshal(browserRaw, &pkt); err != nil {
			continue
		}

		if pkt.Type == "AUDIO" && pkt.Data != "" {
			_ = writeGemini(map[string]any{
				"realtimeInput": map[string]any{
					"mediaChunks": []map[string]any{
						{
							"mimeType": "audio/pcm;rate=16000",
							"data":     pkt.Data,
						},
					},
				},
			})
		} else if pkt.Type == "AUDIO_END" {
			// Force Gemini's ASR to flush inputAudioTranscription immediately when caller pauses
			_ = writeGemini(map[string]any{
				"realtimeInput": map[string]any{
					"audioStreamEnd": true,
				},
			})
		} else if pkt.Type == "TEXT" && pkt.Data != "" {
			// Allows typing fallback messages during testing if mic isn't used
			_ = writeGemini(map[string]any{
				"clientContent": map[string]any{
					"turns": []map[string]any{
						{
							"role":  "user",
							"parts": []map[string]any{{"text": pkt.Data}},
						},
					},
					"turnComplete": true,
				},
			})
		}
	}
}

// handleGeminiToolCall executes the requested hospital database/guardrail function
// and sends the structured JSON result back to Gemini so it can speak the answer naturally.
func (r *Relay) handleGeminiToolCall(
	sessionID string,
	toolCall map[string]any,
	writeGemini func(any) error,
	writeClient func(any) error,
) {
	calls, _ := toolCall["functionCalls"].([]any)
	var responses []map[string]any

	for _, item := range calls {
		callMap, _ := item.(map[string]any)
		callID, _ := callMap["id"].(string)
		fnName, _ := callMap["name"].(string)
		args, _ := callMap["args"].(map[string]any)

		start := time.Now()
		log.Printf("[voice][%s] executing tool: %s args=%v", sessionID, fnName, args)
		result := r.executeHospitalTool(sessionID, fnName, args, writeClient)
		toolMs := time.Since(start).Milliseconds()

		r.Hub.Emit("TOOL_EXECUTED", sessionID, "ACTIVE", gin.H{
			"tool":    fnName,
			"tool_ms": toolMs,
			"result":  result,
		})

		responses = append(responses, map[string]any{
			"id":       callID,
			"name":     fnName,
			"response": map[string]any{"result": result},
		})
	}

	// Send all function outputs back to Gemini Live to continue the spoken response
	_ = writeGemini(map[string]any{
		"toolResponse": map[string]any{
			"functionResponses": responses,
		},
	})
}

// executeHospitalTool maps Gemini function names directly to our GORM/PostgreSQL business logic.
func (r *Relay) executeHospitalTool(
	sessionID, fnName string,
	args map[string]any,
	writeClient func(any) error,
) map[string]any {
	switch fnName {
	case "identify_patient":
		fullName, _ := args["full_name"].(string)
		phone, _ := args["phone"].(string)
		dob, _ := args["dob"].(string)
		lang, _ := args["preferred_lang"].(string)

		// Normalize phone to last 10 digits so "9876543210" matches "+919876543210"
		digits := ""
		for _, ch := range phone {
			if ch >= '0' && ch <= '9' {
				digits += string(ch)
			}
		}
		if len(digits) > 10 {
			digits = digits[len(digits)-10:]
		}

		r.Hub.Emit("JOURNEY_STAGE_UPDATED", sessionID, "IDENTIFICATION", gin.H{"full_name": fullName, "phone": digits})

		var exact models.Patient
		if digits != "" {
			if err := r.Store.DB.Where("RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 10) = ?", digits).First(&exact).Error; err == nil {
				return map[string]any{"status": "VERIFIED", "patient": exact}
			}
		}

		var duplicates []models.Patient
		r.Store.DB.Raw(`SELECT * FROM patients WHERE similarity(full_name, ?) > 0.45 LIMIT 3`, fullName).Scan(&duplicates)
		if len(duplicates) > 0 {
			return map[string]any{
				"status":     "POSSIBLE_DUPLICATE",
				"candidates": duplicates,
				"message":    "Similar patient name found. Ask caller to confirm DOB to verify identity.",
			}
		}

		newPt := models.Patient{FullName: fullName, Phone: "+91" + digits, DOB: dob, PreferredLang: lang}
		r.Store.DB.Create(&newPt)
		return map[string]any{"status": "CREATED", "patient": newPt}

	case "book_slot":
		patientID := uint(toFloat(args["patient_id"]))
		doctorID := uint(toFloat(args["doctor_id"]))
		dept, _ := args["department"].(string)
		reason, _ := args["visit_reason"].(string)

		if dept != "" {
			matched, confirm, candidates := guardrails.VerifyMedicalTerm(dept)
			if confirm {
				return map[string]any{
					"status":     "NEEDS_PHONETIC_CONFIRMATION",
					"heard":      dept,
					"suggestion": matched,
					"candidates": candidates,
				}
			}
		}

		ist := time.FixedZone("IST", 5*3600+30*60)
		var slot models.Slot
		var doc models.Doctor
		err := r.Store.DB.Transaction(func(tx *gorm.DB) error {
			if err := tx.First(&doc, doctorID).Error; err != nil {
				return err
			}
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
				Where("doctor_id = ? AND status = ? AND slot_time >= ?", doctorID, "AVAILABLE", time.Now()).
				Order("slot_time asc").
				First(&slot).Error; err != nil {
				return err
			}
			slot.Status = "BOOKED"
			slot.PatientID = &patientID
			slot.TokenNumber = fmt.Sprintf("OPD-%d", 100+slot.ID)
			slot.VisitReason = reason
			return tx.Save(&slot).Error
		})
		if err != nil {
			return map[string]any{"status": "FAILED", "error": "No upcoming available slots for that doctor"}
		}

		formattedTime := slot.SlotTime.In(ist).Format("03:04 PM")
		payload := map[string]any{
			"status":       "BOOKED",
			"token_number": slot.TokenNumber,
			"slot_time":    formattedTime,
			"doctor":       doc.Name,
			"location":     doc.FloorRoom,
			"doctor_delay": doc.DelayMinutes,
		}
		_ = writeClient(gin.H{"type": "CROSS_CHANNEL_RECEIPT", "receipt": payload})
		r.Hub.Emit("TOOL_EXECUTED", sessionID, "APPOINTMENT", payload)
		return payload

	case "get_status":
		patientID := uint(toFloat(args["patient_id"]))
		var bq models.BillingQueue
		if err := r.Store.DB.Where("patient_id = ?", patientID).First(&bq).Error; err != nil {
			return map[string]any{"status": "NOT_FOUND"}
		}
		r.Hub.Emit("JOURNEY_STAGE_UPDATED", sessionID, "FOLLOW_UP", bq)
		return map[string]any{"status": "OK", "queue_billing": bq}

	case "get_sop":
		q, _ := args["query"].(string)
		var sop models.HospitalSOP
		err := r.Store.DB.Where("keyword ILIKE ? OR ? ILIKE '%' || keyword || '%'", "%"+q+"%", q).First(&sop).Error
		if err != nil {
			return map[string]any{"grounded": false, "message": "No verified SOP found. Escalate to nurse."}
		}
		r.Hub.Emit("JOURNEY_STAGE_UPDATED", sessionID, "REMINDERS", sop)
		return map[string]any{"grounded": true, "sop": sop}

	case "escalate_to_staff":
		patientName, _ := args["patient_name"].(string)
		reason, _ := args["reason"].(string)
		severity, _ := args["severity"].(string)
		summary, _ := args["transcript_summary"].(string)

		whisper := fmt.Sprintf("Incoming %s handoff: %s. Reason: %s.", severity, patientName, reason)
		card := map[string]any{
			"session_id":         sessionID,
			"patient_name":       patientName,
			"reason":             reason,
			"severity":           severity,
			"transcript_summary": summary,
		}

		b, _ := json.Marshal(card)
		r.Store.DB.Create(&models.AuditEvent{
			SessionID:   sessionID,
			EventType:   "RED_FLAG_ESCALATION",
			PayloadJSON: string(b),
		})

		_ = writeClient(gin.H{"type": "ESCALATED", "whisper_brief": whisper, "triage_card": card})
		r.Hub.Emit("RED_FLAG_ESCALATED", sessionID, "ESCALATION", gin.H{
			"booking_frozen": true,
			"whisper_brief":  whisper,
			"triage_card":    card,
		})
		return map[string]any{"status": "ESCALATED_TO_TRIAGE_NURSE", "whisper_brief": whisper}
	}

	return map[string]any{"error": "unknown tool"}
}

func toFloat(v any) float64 {
	if f, ok := v.(float64); ok {
		return f
	}
	return 0
}
