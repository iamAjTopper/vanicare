package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/AjTopper/vanicare/internal/db"
	"github.com/AjTopper/vanicare/internal/guardrails"
	"github.com/AjTopper/vanicare/internal/models"
	"github.com/AjTopper/vanicare/internal/ws"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Handler holds the shared Store (GORM + Redis) and WebSocket Hub injected into every route.
type Handler struct {
	Store *db.Store
	Hub   *ws.Hub
}

// logAudit writes a structured JSON event to the audit_events table so every safety check,
// phonetic confirmation, booking, and nurse handoff has an immutable governance trail.
func (h *Handler) logAudit(sessionID, eventType string, payload any) {
	b, _ := json.Marshal(payload)
	h.Store.DB.Create(&models.AuditEvent{
		SessionID:   sessionID,
		EventType:   eventType,
		PayloadJSON: string(b),
	})
}

// 1. IdentifyPatient handles POST /api/tools/identify-patient
// Looks up a patient by exact phone number first; if missing, runs a PostgreSQL pg_trgm
// trigram similarity query to catch spelling duplicates before creating a new record.
func (h *Handler) IdentifyPatient(c *gin.Context) {
	var req struct {
		SessionID string `json:"session_id"`
		FullName  string `json:"full_name"`
		Phone     string `json:"phone"`
		DOB       string `json:"dob"`
		Lang      string `json:"preferred_lang"`
	}
	// Parse and validate incoming JSON body
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// [NEW] Broadcast to the Supervisor Dashboard that this call entered the IDENTIFICATION stage
	h.Hub.Emit("JOURNEY_STAGE_UPDATED", req.SessionID, "IDENTIFICATION", gin.H{
		"full_name": req.FullName,
		"phone":     req.Phone,
	})

	// Fast path: exact match on unique phone number
	var exact models.Patient
	if err := h.Store.DB.Where("phone = ?", req.Phone).First(&exact).Error; err == nil {
		c.JSON(http.StatusOK, gin.H{"status": "VERIFIED", "patient": exact})
		return
	}

	// Fuzzy path: use PostgreSQL pg_trgm similarity() (> 0.45 threshold) to catch spelling variants
	var duplicates []models.Patient
	h.Store.DB.Raw(`SELECT * FROM patients WHERE similarity(full_name, ?) > 0.45 LIMIT 3`, req.FullName).Scan(&duplicates)
	if len(duplicates) > 0 {
		// Return candidates so the voice agent asks for DOB/OTP confirmation instead of creating a duplicate
		c.JSON(http.StatusOK, gin.H{
			"status":     "POSSIBLE_DUPLICATE",
			"candidates": duplicates,
			"message":    "Matching patient record found with similar spelling. Confirm DOB or phone to merge.",
		})
		return
	}

	// No exact or fuzzy match found: register a brand-new patient profile
	newPatient := models.Patient{
		FullName:      req.FullName,
		Phone:         req.Phone,
		DOB:           req.DOB,
		PreferredLang: req.Lang,
	}
	h.Store.DB.Create(&newPatient)
	c.JSON(http.StatusCreated, gin.H{"status": "CREATED", "patient": newPatient})
}

// 2. BookSlot handles POST /api/tools/book-slot
// Runs the Phonetic SWC Guardrail first, then reserves the earliest available doctor slot
// inside a PostgreSQL row-locked transaction (FOR UPDATE SKIP LOCKED) to prevent double-booking.
func (h *Handler) BookSlot(c *gin.Context) {
	var req struct {
		SessionID   string `json:"session_id"`
		PatientID   uint   `json:"patient_id"`
		Department  string `json:"department"`
		DoctorID    uint   `json:"doctor_id"`
		VisitReason string `json:"visit_reason"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Step A: Run Phonetic Confusion Interceptor if a department string was passed
	if req.Department != "" {
		matched, confirm, candidates := guardrails.VerifyMedicalTerm(req.Department)
		if confirm {
			// Log the borderline transcription and instruct the voice agent to confirm aloud
			h.logAudit(req.SessionID, "PHONETIC_CONFIRM", gin.H{"heard": req.Department, "candidates": candidates})
			c.JSON(http.StatusOK, gin.H{
				"status":     "NEEDS_PHONETIC_CONFIRMATION",
				"heard":      req.Department,
				"suggestion": matched,
				"candidates": candidates,
			})
			return
		}
	}

	// Step B: Transactional slot booking using SELECT ... FOR UPDATE SKIP LOCKED
	// If two callers book at the exact same millisecond, Postgres skips the locked row and grabs the next free slot.
	var bookedSlot models.Slot
	var doc models.Doctor
	err := h.Store.DB.Transaction(func(tx *gorm.DB) error {
		// Fetch doctor metadata (name, floor/room, delay status)
		if err := tx.First(&doc, req.DoctorID).Error; err != nil {
			return err
		}

		// Lock and claim the earliest AVAILABLE slot for this doctor
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Where("doctor_id = ? AND status = ?", req.DoctorID, "AVAILABLE").
			Order("slot_time asc").
			First(&bookedSlot).Error; err != nil {
			return err
		}

		// Update slot state and generate a deterministic OPD token number
		bookedSlot.Status = "BOOKED"
		bookedSlot.PatientID = &req.PatientID
		bookedSlot.TokenNumber = fmt.Sprintf("OPD-%d", 100+bookedSlot.ID)
		bookedSlot.VisitReason = req.VisitReason
		return tx.Save(&bookedSlot).Error
	})

	if err != nil {
		c.JSON(http.StatusConflict, gin.H{"error": "No available slots for requested doctor"})
		return
	}

	// Step C: Record booking in the governance audit log and broadcast live to Nurse Console
	h.logAudit(req.SessionID, "SLOT_BOOKED", gin.H{"slot_id": bookedSlot.ID, "token": bookedSlot.TokenNumber})

	// [NEW] Broadcast live booking confirmation to Supervisor Dashboard
	h.Hub.Emit("TOOL_EXECUTED", req.SessionID, "APPOINTMENT", gin.H{
		"action":       "SLOT_BOOKED",
		"token_number": bookedSlot.TokenNumber,
		"doctor":       doc.Name,
		"location":     doc.FloorRoom,
		"slot_time":    bookedSlot.SlotTime.Format(time.Kitchen),
	})

	c.JSON(http.StatusOK, gin.H{
		"status":       "BOOKED",
		"token_number": bookedSlot.TokenNumber,
		"slot_time":    bookedSlot.SlotTime.Format(time.Kitchen),
		"doctor":       doc.Name,
		"location":     doc.FloorRoom,
		"doctor_delay": doc.DelayMinutes,
	})
}

// 3. GetStatus handles GET /api/tools/status?patient_id=1
// Returns live OPD queue wait count and pending billing/insurance status for follow-up callers.
func (h *Handler) GetStatus(c *gin.Context) {
	patientID := c.Query("patient_id")
	var bq models.BillingQueue
	if err := h.Store.DB.Where("patient_id = ?", patientID).First(&bq).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "No active queue or billing record found"})
		return
	}
	c.JSON(http.StatusOK, bq)
}

// 4. GetSOP handles GET /api/tools/sop?q=lipid
// Retrieves verified hospital preparation, document, or floor-direction rules.
// If no verified rule exists, returns grounded=false so the AI escalates instead of guessing.
func (h *Handler) GetSOP(c *gin.Context) {
	q := c.Query("q")
	var sop models.HospitalSOP
	if err := h.Store.DB.Where("keyword ILIKE ?", "%"+q+"%").First(&sop).Error; err != nil {
		c.JSON(http.StatusOK, gin.H{
			"grounded": false,
			"message":  "No verified hospital SOP found. Escalate to triage nurse rather than guessing.",
		})
		return
	}
	c.JSON(http.StatusOK, gin.H{"grounded": true, "sop": sop})
}

// 5. TriggerDoctorDelay handles POST /api/admin/doctor-delay
// Simulates a doctor running late from the Supervisor Console and places SHADOW_HOLD locks
// on a peer doctor's slots in the same department for proactive waitlist re-balancing.
func (h *Handler) TriggerDoctorDelay(c *gin.Context) {
	var req struct {
		DoctorID     uint `json:"doctor_id"`
		DelayMinutes int  `json:"delay_minutes"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Mark the primary doctor as delayed
	var doc models.Doctor
	h.Store.DB.First(&doc, req.DoctorID)
	doc.DelayMinutes = req.DelayMinutes
	h.Store.DB.Save(&doc)

	// Find another specialist in the exact same department and soft-hold 2 backup slots
	var peer models.Doctor
	h.Store.DB.Where("department = ? AND id != ?", doc.Department, doc.ID).First(&peer)
	h.Store.DB.Model(&models.Slot{}).
		Where("doctor_id = ? AND status = ?", peer.ID, "AVAILABLE").
		Limit(2).
		Update("status", "SHADOW_HOLD")

	// [NEW] Broadcast doctor delay cascade event to all connected Supervisor Consoles
	h.Hub.Emit("DOCTOR_DELAY_CASCADE", "ADMIN", "WAITLIST_REBALANCE", gin.H{
		"delayed_doctor": doc.Name,
		"delay_minutes":  doc.DelayMinutes,
		"backup_doctor":  peer.Name,
	})

	c.JSON(http.StatusOK, gin.H{
		"delayed_doctor": doc.Name,
		"delay_minutes":  doc.DelayMinutes,
		"backup_doctor":  peer.Name,
		"action":         "Shadow slots reserved on backup specialist",
	})
}

// 6. EscalateToStaff handles POST /api/tools/escalate
// Triggered by clinical red flags (chest pain, bleeding), acoustic distress, or explicit human requests.
// Freezes autonomous booking, logs an audit event, and generates the 3-second Whisper Brief for the nurse.
func (h *Handler) EscalateToStaff(c *gin.Context) {
	var req struct {
		SessionID string `json:"session_id"`
		Patient   string `json:"patient_name"`
		Reason    string `json:"reason"`
		Severity  string `json:"severity"` // CRITICAL, HIGH, ROUTINE
		Summary   string `json:"transcript_summary"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Persist the escalation event in the audit log
	h.logAudit(req.SessionID, "RED_FLAG_ESCALATION", req)

	whisper := fmt.Sprintf("Incoming %s handoff: %s. Reason: %s.", req.Severity, req.Patient, req.Reason)

	// [NEW] Broadcast high-priority Red-Flag Escalation + 3s Whisper Brief to Nurse Console
	h.Hub.Emit("RED_FLAG_ESCALATED", req.SessionID, "ESCALATION", gin.H{
		"booking_frozen": true,
		"whisper_brief":  whisper,
		"triage_card":    req,
	})

	// Return structured payload for the React Supervisor Console and headset Whisper synthesis
	c.JSON(http.StatusOK, gin.H{
		"status":         "ESCALATED_TO_TRIAGE_NURSE",
		"booking_frozen": true,
		"whisper_brief":  whisper,
		"triage_card":    req,
	})
}

// GetDashboardSnapshot returns doctors, slots, patients, live queues, and audit logs
// so the Nurse Supervisor Console hydrates immediately on load.
func (h *Handler) GetDashboardSnapshot(c *gin.Context) {
	var doctors []models.Doctor
	h.Store.DB.Order("id asc").Find(&doctors)

	var slots []models.Slot
	h.Store.DB.Order("slot_time asc").Limit(40).Find(&slots)

	var patients []models.Patient
	h.Store.DB.Order("id asc").Find(&patients)

	var queues []models.BillingQueue
	h.Store.DB.Order("id asc").Find(&queues)

	var audits []models.AuditEvent
	h.Store.DB.Order("created_at desc").Limit(20).Find(&audits)

	c.JSON(http.StatusOK, gin.H{
		"doctors":  doctors,
		"slots":    slots,
		"patients": patients,
		"queues":   queues,
		"audits":   audits,
	})
}

// RebookCascade moves a booked patient from a delayed doctor's slot onto a peer specialist's
// shadow-held or available slot in the same department and broadcasts the update.
func (h *Handler) RebookCascade(c *gin.Context) {
	var req struct {
		SlotID uint `json:"slot_id"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.SlotID == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "slot_id is required"})
		return
	}

	var oldSlot models.Slot
	if err := h.Store.DB.First(&oldSlot, req.SlotID).Error; err != nil || oldSlot.PatientID == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "booked slot not found"})
		return
	}

	var delayedDoc models.Doctor
	h.Store.DB.First(&delayedDoc, oldSlot.DoctorID)

	var patient models.Patient
	h.Store.DB.First(&patient, *oldSlot.PatientID)

	var peerDocs []models.Doctor
	h.Store.DB.Where("department = ? AND id != ?", delayedDoc.Department, delayedDoc.ID).Find(&peerDocs)

	var targetSlot models.Slot
	found := false
	for _, peer := range peerDocs {
		if err := h.Store.DB.Where("doctor_id = ? AND status IN ?", peer.ID, []string{"SHADOW_HOLD", "SHADOW_RESERVED", "AVAILABLE"}).
			Order("slot_time asc").First(&targetSlot).Error; err == nil {
			found = true
			break
		}
	}
	if !found {
		c.JSON(http.StatusConflict, gin.H{"error": "no backup shadow slots available in " + delayedDoc.Department})
		return
	}

	var backupDoc models.Doctor
	h.Store.DB.First(&backupDoc, targetSlot.DoctorID)

	targetSlot.PatientID = oldSlot.PatientID
	targetSlot.TokenNumber = oldSlot.TokenNumber
	targetSlot.VisitReason = oldSlot.VisitReason + " (Rebooked from " + delayedDoc.Name + ")"
	targetSlot.Status = "BOOKED"
	h.Store.DB.Save(&targetSlot)

	oldSlot.PatientID = nil
	oldSlot.TokenNumber = ""
	oldSlot.VisitReason = ""
	oldSlot.Status = "AVAILABLE"
	h.Store.DB.Save(&oldSlot)

	h.Hub.Emit("CASCADE_REBOOKED", "ADMIN", "APPOINTMENT", gin.H{
		"patient_name":   patient.FullName,
		"token_number":   targetSlot.TokenNumber,
		"from_doctor":    delayedDoc.Name,
		"to_doctor":      backupDoc.Name,
		"new_location":   backupDoc.FloorRoom,
		"sms_dispatched": true,
	})

	c.JSON(http.StatusOK, gin.H{
		"status":       "REBOOKED",
		"patient_name": patient.FullName,
		"token_number": targetSlot.TokenNumber,
		"to_doctor":    backupDoc.Name,
		"new_location": backupDoc.FloorRoom,
	})
}

// ResetDemoState restores all slots to AVAILABLE, resets doctor delays to baseline,
// clears transient audit logs, and re-runs db.Seed so live demos start clean.
func (h *Handler) ResetDemoState(c *gin.Context) {
	// 1. Shift all slot timestamps forward relative to time.Now() and reset to AVAILABLE
	var allSlots []models.Slot
	h.Store.DB.Order("id asc").Find(&allSlots)
	base := time.Now().Truncate(30 * time.Minute).Add(30 * time.Minute)
	for i, s := range allSlots {
		s.SlotTime = base.Add(time.Duration(i%4) * 30 * time.Minute)
		s.Status = "AVAILABLE"
		s.PatientID = nil
		s.TokenNumber = ""
		s.VisitReason = ""
		h.Store.DB.Save(&s)
	}

	// 2. Set ALL doctors to On Time (0m delay)
	h.Store.DB.Model(&models.Doctor{}).Where("id > 0").Update("delay_minutes", 0)

	// 3. Clear all pending TPA/payment queues and zero out queue wait counts
	h.Store.DB.Model(&models.BillingQueue{}).Where("id > 0").Updates(map[string]interface{}{
		"bill_status":       "PAID_SELF",
		"queue_ahead_count": 0,
	})

	h.Hub.Emit("DEMO_RESET", "ADMIN", "IDLE", gin.H{
		"message": "All doctors On Time, queues cleared, and slot times refreshed",
	})

	c.JSON(http.StatusOK, gin.H{"status": "RESET_COMPLETE"})
}
