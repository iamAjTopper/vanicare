package guardrails

import "strings"

// KnownTerms acts as our canonical dictionary of hospital departments and diagnostic tests.
// Any transcribed medical term from speech-to-text is checked against this list before database writes.
var KnownTerms = []string{
	"Cardiology", "Urology", "Orthopaedics", "General Medicine",
	"Lipid Profile", "ECG", "Fasting Blood Sugar", "TPA Insurance",
}

// levenshtein computes the single-character edit distance (insertions, deletions, substitutions)
// between two strings in O(len(a) * len(b)) time to catch speech-to-text transcription errors.
func levenshtein(a, b string) int {
	a, b = strings.ToLower(a), strings.ToLower(b)

	// Allocate a 2D dynamic programming matrix of size (len(a)+1) x (len(b)+1)
	dp := make([][]int, len(a)+1)
	for i := range dp {
		dp[i] = make([]int, len(b)+1)
		// Base case: transforming a prefix of length i into an empty string takes i deletions
		dp[i][0] = i
	}
	for j := range dp[0] {
		// Base case: transforming an empty string into a prefix of length j takes j insertions
		dp[0][j] = j
	}

	// Fill DP table comparing each character pair
	for i := 1; i <= len(a); i++ {
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0 // Characters match; no edit required
			}
			// Take minimum of deletion, insertion, or substitution
			dp[i][j] = min(dp[i-1][j]+1, min(dp[i][j-1]+1, dp[i-1][j-1]+cost))
		}
	}
	return dp[len(a)][len(b)]
}

// VerifyMedicalTerm checks whether a transcribed department or test name is an exact match
// or phonetically close to one or more hospital terms (e.g., "Urology" vs "Cardiology").
// Returns:
// - matched: closest canonical term
// - needsConfirm: true if the voice agent must ask the caller to confirm aloud before booking
// - candidates: list of close terms within edit distance <= 4
func VerifyMedicalTerm(input string) (matched string, needsConfirm bool, candidates []string) {
	bestDist := 999
	for _, term := range KnownTerms {
		d := levenshtein(input, term)
		if d < bestDist {
			bestDist = d
			matched = term
		}
		// Collect all plausible terms within 4 character edits to surface ambiguity
		if d <= 4 {
			candidates = append(candidates, term)
		}
	}

	// Exact match (distance 0): safe to proceed automatically without interrupting the caller
	if bestDist == 0 {
		return matched, false, nil
	}

	// Borderline match or multiple close candidates: trigger Single-Word Confirmation (SWC)
	if len(candidates) > 1 || bestDist <= 4 {
		return matched, true, candidates
	}

	return input, false, nil
}
