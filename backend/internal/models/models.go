package models

import (
	"time"

	"gorm.io/gorm"
)

// Patient represents a hospital caller or registered patient in PostgreSQL.
// Embedding gorm.Model automatically adds ID (primary key), CreatedAt, UpdatedAt, and DeletedAt (soft delete).
type Patient struct {
	gorm.Model
	// FullName is indexed to speed up prefix searches and fuzzy similarity lookups.
	FullName string `json:"full_name" gorm:"size:120;not null;index"`
	// Phone acts as the primary unique lookup key when a patient calls in.
	Phone string `json:"phone" gorm:"size:20;uniqueIndex;not null"`
	// DOB (Date of Birth) is used as a secondary verification factor when resolving duplicate names.
	DOB string `json:"dob" gorm:"size:20"`
	// PreferredLang stores the ISO code ('en', 'hi', 'kn') so SMS/WhatsApp summaries go out in the patient's language.
	PreferredLang string `json:"preferred_lang" gorm:"size:10;default:'en'"`
	// ProxyPhone stores the mobile number of a family member (e.g., adult child) authorized to manage appointments.
	ProxyPhone string `json:"proxy_phone" gorm:"size:20"`
}

// Doctor stores specialist schedules, clinic locations, and live OPD delay status.
type Doctor struct {
	gorm.Model
	Name string `json:"name" gorm:"size:120;not null"`
	// Department is indexed because callers frequently book by specialty (e.g., Cardiology) rather than doctor name.
	Department string `json:"department" gorm:"size:80;not null;index"`
	// FloorRoom provides exact wayfinding instructions for the patient reminder stage.
	FloorRoom string `json:"floor_room" gorm:"size:80"`
	// DelayMinutes is updated by the Supervisor Console to trigger the Self-Healing Waitlist Cascade.
	DelayMinutes int `json:"delay_minutes" gorm:"default:0"`
}

// Slot represents an individual appointment window for a specific doctor.
type Slot struct {
	gorm.Model
	// DoctorID links this time slot to a Doctor record.
	DoctorID uint `json:"doctor_id" gorm:"not null;index"`
	// Doctor is the GORM association struct populated when preloading doctor details.
	Doctor   Doctor    `gorm:"foreignKey:DoctorID" json:"doctor"`
	SlotTime time.Time `json:"slot_time" gorm:"not null"`
	// Status tracks slot lifecycle:
	// - AVAILABLE: open for booking
	// - BOOKED: confirmed to a patient
	// - SHADOW_HOLD: temporarily reserved by the Doctor-Delay Cascade for incoming re-balancing
	Status string `json:"status" gorm:"size:20;default:'AVAILABLE'"`
	// PatientID is a pointer (*uint) so it remains NULL in Postgres while Status is 'AVAILABLE'.
	PatientID   *uint  `json:"patient_id"`
	TokenNumber string `json:"token_number" gorm:"size:20"`
	VisitReason string `json:"visit_reason" gorm:"type:text"`
}

// BillingQueue tracks real-time OPD queue wait counts and insurance/billing clearance for follow-up queries.
type BillingQueue struct {
	gorm.Model
	PatientID uint `json:"patient_id" gorm:"not null;index"`
	// TokenNumber matches the patient's active OPD visit token (e.g., "CARD-102").
	TokenNumber string `json:"token_number" gorm:"size:20;not null"`
	// QueueAheadCount tells the caller how many patients are currently ahead of them in line.
	QueueAheadCount int `json:"queue_ahead_count" gorm:"default:0"`
	// BillAmount stores pending consultation/lab charges in INR.
	BillAmount int `json:"bill_amount" gorm:"default:0"`
	// BillStatus tracks payment/insurance state: PAID, PENDING_TPA, or UNPAID.
	BillStatus string `json:"bill_status" gorm:"size:20;default:'UNPAID'"`
}

// HospitalSOP holds verified hospital rules so the AI never hallucinates medical prep or document requirements.
type HospitalSOP struct {
	gorm.Model
	// Category groups rules into LAB_PREP, DOCUMENTS, or DIRECTIONS.
	Category string `json:"category" gorm:"size:40;not null"`
	// Keyword is searched case-insensitively (e.g., "lipid", "ecg", "insurance").
	Keyword string `json:"keyword" gorm:"size:80;not null;index"`
	// VerifiedAnswer contains the exact hospital-approved instructions read back to the caller.
	VerifiedAnswer string `json:"verified_answer" gorm:"type:text;not null"`
}

// AuditEvent creates a tamper-evident FHIR-style governance log for every safety check, booking, and nurse escalation.
type AuditEvent struct {
	gorm.Model
	// SessionID ties all events from a single phone/WebRTC call together.
	SessionID string `json:"session_id" gorm:"size:64;not null;index"`
	// EventType categorizes the action (e.g., AI_DISCLOSURE, PHONETIC_CONFIRM, SLOT_BOOKED, RED_FLAG_ESCALATION).
	EventType string `json:"event_type" gorm:"size:50;not null"`
	// PayloadJSON stores serialized context (heard words, matched candidates, escalation reason) for audit review.
	PayloadJSON string `json:"payload_json" gorm:"type:text"`
}