package db

import (
	"log"
	"time"

	"github.com/AjTopper/vanicare/internal/models"
	"gorm.io/gorm"
)

// Seed populates CodeRed General Hospital (Bengaluru) with rich Round 2 demo data.
// Uses FirstOrCreate so restarting the server adds missing demo rows without wiping existing bookings.
func Seed(database *gorm.DB) {
	log.Println("[seed] syncing comprehensive Round 2 hospital demo dataset...")

	// -------------------------------------------------------------------------
	// 1. PATIENTS (8 Profiles: Fuzzy Duplicates, Proxy Callers, Multilingual)
	// -------------------------------------------------------------------------
	patients := []models.Patient{
		{FullName: "Ramesh Kumar", Phone: "+919876543210", DOB: "1971-05-14", PreferredLang: "hi"},
		{FullName: "Ramesh Kumaar", Phone: "+919876543211", DOB: "1971-05-14", PreferredLang: "hi"},
		{FullName: "Lakshmi Devi", Phone: "+919123456780", DOB: "1964-11-02", PreferredLang: "kn", ProxyPhone: "+919988776655"},
		{FullName: "Mohammed Irfan", Phone: "+919900122334", DOB: "1990-03-22", PreferredLang: "hi"},
		{FullName: "Sneha Reddy", Phone: "+919741155667", DOB: "1994-08-19", PreferredLang: "en"},
		{FullName: "Sneha Reddi", Phone: "+919741155600", DOB: "1988-01-30", PreferredLang: "en"},
		{FullName: "Suresh Babu", Phone: "+919611233445", DOB: "1978-07-04", PreferredLang: "kn", ProxyPhone: "+919845098765"},
		{FullName: "Anjali Deshmukh", Phone: "+919820445566", DOB: "1992-12-11", PreferredLang: "en"},
	}
	for i := range patients {
		database.Where(models.Patient{Phone: patients[i].Phone}).FirstOrCreate(&patients[i])
	}

	// -------------------------------------------------------------------------
	// 2. DOCTORS (6 Specialists across 5 Departments)
	// -------------------------------------------------------------------------
	doctors := []models.Doctor{
		{Name: "Dr. Rajesh Rao", Department: "Cardiology", FloorRoom: "2nd Floor, Wing B - Room 204", DelayMinutes: 35},
		{Name: "Dr. Priya Nair", Department: "Cardiology", FloorRoom: "2nd Floor, Wing B - Room 206", DelayMinutes: 0},
		{Name: "Dr. Vikram Sharma", Department: "Orthopaedics", FloorRoom: "1st Floor, Wing A - Room 102", DelayMinutes: 0},
		{Name: "Dr. Ananya Kulkarni", Department: "General Medicine", FloorRoom: "Ground Floor, OPD-4", DelayMinutes: 15},
		{Name: "Dr. Karthik Hegde", Department: "Pediatrics", FloorRoom: "1st Floor, Wing C - Room 115", DelayMinutes: 0},
		{Name: "Dr. Meera Menon", Department: "Dermatology", FloorRoom: "3rd Floor, Wing A - Room 302", DelayMinutes: 0},
	}
	for i := range doctors {
		database.Where(models.Doctor{Name: doctors[i].Name}).FirstOrCreate(&doctors[i])
	}

	// -------------------------------------------------------------------------
	// 3. APPOINTMENT SLOTS (Ensure every doctor has upcoming AVAILABLE & SHADOW slots)
	// -------------------------------------------------------------------------

	// Clean up expired unbooked slots from previous hours/days before counting
	database.Where("slot_time < ? AND status = ?", time.Now(), "AVAILABLE").Delete(&models.Slot{})
	base := time.Now().Truncate(time.Hour).Add(2 * time.Hour)
	for _, doc := range doctors {
		var availCount int64
		database.Model(&models.Slot{}).Where("doctor_id = ? AND status = ?", doc.ID, "AVAILABLE").Count(&availCount)
		if availCount < 3 {
			for i := 0; i < 4; i++ {
				status := "AVAILABLE"
				reason := ""
				// Reserve 4th slot on delayed doctors as a shadow emergency slot
				if i == 3 && doc.DelayMinutes > 0 {
					status = "SHADOW_RESERVED"
					reason = "Auto-reserved buffer for OPD delay cascade"
				}
				database.Create(&models.Slot{
					DoctorID:    doc.ID,
					SlotTime:    base.Add(time.Duration(i*30) * time.Minute),
					Status:      status,
					VisitReason: reason,
				})
			}
		}
	}

	// -------------------------------------------------------------------------
	// 4. LIVE OPD QUEUE & BILLING / TPA STATUSES (Exact BillingQueue fields)
	// -------------------------------------------------------------------------
	queues := []models.BillingQueue{
		{
			PatientID:       patients[0].ID, // Ramesh Kumar
			TokenNumber:     "CARD-102",
			QueueAheadCount: 3,
			BillAmount:      1200,
			BillStatus:      "PENDING_TPA",
		},
		{
			PatientID:       patients[2].ID, // Lakshmi Devi
			TokenNumber:     "ORTH-201",
			QueueAheadCount: 1,
			BillAmount:      850,
			BillStatus:      "TPA_APPROVED",
		},
		{
			PatientID:       patients[3].ID, // Mohammed Irfan
			TokenNumber:     "LAB-014",
			QueueAheadCount: 0,
			BillAmount:      1800,
			BillStatus:      "PAID_SELF",
		},
		{
			PatientID:       patients[4].ID, // Sneha Reddy
			TokenNumber:     "MED-305",
			QueueAheadCount: 4,
			BillAmount:      600,
			BillStatus:      "PENDING_PAYMENT",
		},
	}
	for i := range queues {
		database.Where(models.BillingQueue{PatientID: queues[i].PatientID}).FirstOrCreate(&queues[i])
	}

	// -------------------------------------------------------------------------
	// 5. VERIFIED HOSPITAL SOPs (12 Grounded Rules across Lab, TPA, Navigation)
	// -------------------------------------------------------------------------
	sops := []models.HospitalSOP{
		{
			Category:       "LAB_PREP",
			Keyword:        "lipid",
			VerifiedAnswer: "Lipid Profile & Fasting Blood Sugar require a 10-12 hour water-only fast. Do not drink coffee, tea, or juice before sample collection.",
		},
		{
			Category:       "LAB_PREP",
			Keyword:        "fasting",
			VerifiedAnswer: "Fasting blood tests require 10 to 12 hours without food or beverages except plain water. Morning medicines may be taken with water unless advised otherwise.",
		},
		{
			Category:       "LAB_PREP",
			Keyword:        "ecg",
			VerifiedAnswer: "Avoid caffeine and heavy exercise for 4 hours before an ECG or TMT. Do not apply chest lotions or oils, and wear loose clothing.",
		},
		{
			Category:       "LAB_PREP",
			Keyword:        "ultrasound",
			VerifiedAnswer: "For an abdominal or pelvic ultrasound, drink 1 litre of water 1 hour before your slot and hold your bladder until the scan completes.",
		},
		{
			Category:       "LAB_PREP",
			Keyword:        "mri",
			VerifiedAnswer: "Remove all metallic jewelry, watches, belts, and hearing aids before entering the MRI suite. Inform staff if you have a pacemaker or metal implants.",
		},
		{
			Category:       "DOCUMENTS",
			Keyword:        "insurance",
			VerifiedAnswer: "For Cashless TPA claims (Star Health, Medi Assist, ICICI Lombard), bring your Government ID, Insurance E-Card, and last 6 months of diagnostic reports to the Ground Floor TPA Desk.",
		},
		{
			Category:       "DOCUMENTS",
			Keyword:        "tpa",
			VerifiedAnswer: "The Cashless TPA Helpdesk is on the Ground Floor next to Main Billing (Counter 4), open 8:00 AM to 8:00 PM. Pre-authorization takes 45 to 90 minutes.",
		},
		{
			Category:       "DIRECTIONS",
			Keyword:        "cardiology",
			VerifiedAnswer: "Cardiology OPD and ECG Diagnostics are located on the 2nd Floor, Wing B (take Lift Bank 2).",
		},
		{
			Category:       "DIRECTIONS",
			Keyword:        "orthopaedics",
			VerifiedAnswer: "Orthopaedics OPD and X-Ray/Physiotherapy are on the 1st Floor, Wing A (Rooms 101 to 108). Wheelchairs are available at the Main Entrance.",
		},
		{
			Category:       "FACILITY",
			Keyword:        "pharmacy",
			VerifiedAnswer: "The 24x7 In-House Pharmacy is on the Ground Floor opposite Emergency Triage. Free Bengaluru home delivery within 5 km is available for orders above ₹500.",
		},
		{
			Category:       "POLICY",
			Keyword:        "visiting",
			VerifiedAnswer: "In-patient ward visiting hours are 4:00 PM to 7:00 PM daily (max 2 visitors per patient). ICU visits are restricted to 15 minutes at 5:00 PM.",
		},
		{
			Category:       "TRIAGE",
			Keyword:        "emergency",
			VerifiedAnswer: "24x7 Casualty and Cardiac Emergency is at Gate 1 (Ground Floor). Ambulance dispatch helpline is +91-80-4000-1108.",
		},
	}
	for i := range sops {
		database.Where(models.HospitalSOP{Keyword: sops[i].Keyword}).FirstOrCreate(&sops[i])
	}

	log.Printf("[seed] Round 2 dataset ready: %d patients, %d doctors, %d queues, %d SOPs",
		len(patients), len(doctors), len(queues), len(sops))
}
