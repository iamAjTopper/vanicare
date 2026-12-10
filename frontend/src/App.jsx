import { useState, useRef, useEffect } from "react";
import {
  Phone, PhoneOff, Mic, MicOff, Send, AlertTriangle, CheckCircle2,
  Clock, Activity, ShieldAlert, Stethoscope, FileText, Sparkles,
  Volume2, CalendarClock, ShieldCheck, UserCheck, Users, ArrowRightLeft,
  Siren, ClipboardCheck, Globe, X, RotateCcw, Headset, Gauge, Tag, Eye, EyeOff
} from "lucide-react";
import { useVaniCare } from "./hooks/useVaniCare";

const JOURNEY_STAGES = [
  "IDENTIFICATION",
  "APPOINTMENT",
  "REMINDERS",
  "FOLLOW_UP",
  "ESCALATION",
  "COMPLETED",
];

const DEMO_PROMPTS = [
  { label: "Book Cardiology (Ramesh)", text: "Hi, I am Ramesh Kumar, phone 9876543210, book Cardiology with Dr. Rajesh Rao." },
  { label: "Fuzzy Duplicate (Sneha)", text: "Hello, my name is Sneha Reddy, phone 9741155999." },
  { label: "Hindi Booking (हिंदी)", text: "Namaste, mujhe Dr. Rajesh Rao ke saath Cardiology appointment book karna hai." },
  { label: "Lipid Fasting SOP", text: "Do I need to fast before my lipid profile blood test?" },
  { label: "TPA Insurance Docs", text: "What documents do I need for cashless TPA insurance?" },
  { label: "🚨 Chest Pain Red-Flag", text: "Stop, I am having severe chest pain and sweating for the last 20 minutes." },
];

const LANG_BADGE = {
  EN: { label: "English (EN)", color: "bg-sky-500/15 text-sky-300 border-sky-500/40" },
  HI: { label: "हिंदी (HI)", color: "bg-amber-500/15 text-amber-300 border-amber-500/40" },
  KN: { label: "ಕನ್ನಡ (KN)", color: "bg-purple-500/15 text-purple-300 border-purple-500/40" },
};

// DPDP Data Minimization Helpers
function maskName(name) {
  if (!name) return "Unknown";
  const parts = String(name).trim().split(/\s+/);
  if (parts.length === 1) {
    return parts[0].length > 1 ? `${parts[0][0]}****` : parts[0];
  }
  const firstInitial = `${parts[0][0]}.`;
  const last = parts[parts.length - 1];
  const maskedLast = last.length > 1 ? `${last[0]}${"*".repeat(Math.max(4, last.length - 1))}` : `${last}****`;
  return `${firstInitial} ${maskedLast}`;
}

function maskPhone(phone) {
  if (!phone) return "—";
  return String(phone).replace(/(\d{2})\d{4}(\d{4})/, "$1****$2");
}

function maskPIIInText(text, reveal) {
  if (reveal || !text) return String(text || "");
  let out = String(text);
  out = out.replace(/(?:\+91[-\s]?)?([6-9]\d)\d{4}(\d{4})\b/g, "$1****$2");
  out = out.replace(/\b(\d{4})-\d{2}-\d{2}\b/g, "$1-**-**");
  const knownNames = ["Ramesh Kumar", "Sneha Reddy", "Sneha Reddi", "Arjun Mehta", "Kavitha Nair", "Mohammed Irfan"];
  knownNames.forEach((n) => {
    out = out.replace(new RegExp(n, "gi"), maskName(n));
  });
  return out;
}

function maskPayloadObject(obj, reveal) {
  if (reveal || obj === null || obj === undefined) return obj;
  if (typeof obj === "string") return maskPIIInText(obj, false);
  if (Array.isArray(obj)) return obj.map((item) => maskPayloadObject(item, false));
  if (typeof obj === "object") {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const lk = k.toLowerCase();
      if (lk === "full_name" || lk === "fullname" || lk === "patient_name") {
        out[k] = maskName(v);
      } else if (lk === "phone") {
        out[k] = maskPhone(v);
      } else if (lk === "dob") {
        out[k] = typeof v === "string" ? v.replace(/(\d{4})-\d{2}-\d{2}/, "$1-**-**") : "****-**-**";
      } else {
        out[k] = maskPayloadObject(v, false);
      }
    }
    return out;
  }
  return obj;
}

function VoiceWaveform({ callState, micLevel }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    let animId;
    let phase = 0;

    const render = () => {
      const { width, height } = canvas;
      ctx.clearRect(0, 0, width, height);

      const bars = 28;
      const barWidth = width / bars - 3;
      const isSpeaking = callState === "SPEAKING";
      const isListening = callState === "LISTENING";

      for (let i = 0; i < bars; i++) {
        const centerDist = Math.abs(i - bars / 2) / (bars / 2);
        const envelope = 1 - centerDist * 0.75;

        let amp = 3;
        if (isSpeaking) {
          amp = (Math.sin(phase + i * 0.45) * 0.5 + 0.5) * 24 * envelope + 4;
        } else if (isListening) {
          const micBoost = Math.max(0.08, micLevel / 100);
          amp = (Math.sin(phase * 1.4 + i * 0.6) * 0.5 + 0.5) * 28 * micBoost * envelope + 3;
        }

        const x = i * (barWidth + 3) + 2;
        const y = (height - amp) / 2;

        ctx.fillStyle = isSpeaking
          ? "#38bdf8"
          : isListening && micLevel > 8
          ? "#2dd4bf"
          : "#334155";
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, amp, 3);
        ctx.fill();
      }

      phase += 0.14;
      animId = requestAnimationFrame(render);
    };

    render();
    return () => cancelAnimationFrame(animId);
  }, [callState, micLevel]);

  return (
    <canvas
      ref={canvasRef}
      width={180}
      height={36}
      className="flex-1 bg-slate-950 rounded-xl border border-slate-800 px-2"
    />
  );
}

function getInitialViewFromPath() {
  const path = window.location.pathname.toLowerCase();
  if (path.includes("caller")) return "CALLER";
  if (path.includes("supervisor")) return "SUPERVISOR";
  return "SPLIT";
}

export default function App() {
  const {
    callState, isMuted, setIsMuted, micLevel, detectedLang,
    messages, receipts, callerProfile, requestClass, lastLatencyMs,
    p50LatencyMs, lastToolMs, sessionStats, wsConnected, journeyStage,
    visitedStages, events, whisperAlert, setWhisperAlert, triageDisposition,
    setTriageDisposition, callSummary, setCallSummary, snapshot, startCall,
    endCall, sendText, requestHumanHandoff, updateDoctorDelay, rebookCascadeSlot,
    resetDemoState,
  } = useVaniCare();

  const [viewMode, setViewMode] = useState(getInitialViewFromPath);
  const [inputText, setInputText] = useState("");
  const [handoffModalOpen, setHandoffModalOpen] = useState(false);
  const [rebookToast, setRebookToast] = useState(null);
  const [revealPII, setRevealPII] = useState(false);
  const chatEndRef = useRef(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, receipts]);

  const switchView = (mode) => {
    setViewMode(mode);
    const nextPath = mode === "CALLER" ? "/caller" : mode === "SUPERVISOR" ? "/supervisor" : "/";
    window.history.pushState({}, "", nextPath);
  };

  const handleSend = (e) => {
    e.preventDefault();
    if (!inputText.trim()) return;
    sendText(inputText);
    setInputText("");
  };

  const handleCascadeRebook = async (slotId) => {
    setRebookToast("Rebooking patient to shadow slot & dispatching SMS...");
    const res = await rebookCascadeSlot(slotId);
    if (res?.error) {
      setRebookToast(`⚠️ Rebook failed: ${res.error}`);
    } else if (res) {
      const displayPt = revealPII ? res.patient_name : maskName(res.patient_name);
      setRebookToast(`✅ Rebooked ${displayPt} (${res.token_number}) → ${res.to_doctor} & SMS Sent`);
    }
    setTimeout(() => setRebookToast(null), 5000);
  };

  const doctorMap = {};
  const delayedDoctorIds = new Set();
  (snapshot?.doctors || []).forEach((d) => {
    const id = Number(d.ID ?? d.id);
    doctorMap[id] = d.Name ?? d.name ?? "Doctor";
    if ((d.DelayMinutes ?? d.delay_minutes ?? 0) >= 30) {
      delayedDoctorIds.add(id);
    }
  });

  const patientMap = {};
  (snapshot?.patients || []).forEach((p) => {
    const pid = Number(p.ID ?? p.id);
    if (pid) patientMap[pid] = p.FullName ?? p.full_name ?? `Patient #${pid}`;
  });

  const impactedBookings = (snapshot?.slots || []).filter((s) => {
    const status = s.Status ?? s.status;
    const docId = Number(s.DoctorID ?? s.doctor_id);
    return status === "BOOKED" && delayedDoctorIds.has(docId);
  });

  const langMeta = LANG_BADGE[detectedLang] || LANG_BADGE.EN;
  const isCriticalBanner = (whisperAlert?.urgency || whisperAlert?.triage_card?.severity || "CRITICAL") === "CRITICAL";
  const avgHandleSec =
    sessionStats.durationsSec.length > 0
      ? Math.round(sessionStats.durationsSec.reduce((a, b) => a + b, 0) / sessionStats.durationsSec.length)
      : null;

  const rawVerifiedName = callerProfile?.patient?.full_name || callerProfile?.patient?.FullName || "Unverified Caller";
  const rawVerifiedPhone = callerProfile?.patient?.phone || callerProfile?.patient?.Phone || "";
  const rawVerifiedDOB = callerProfile?.patient?.dob || callerProfile?.patient?.DOB || "";
  const shouldMaskCallerCard = viewMode === "SPLIT" && !revealPII;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      {/* TOP NAVIGATION BAR */}
      <header className="border-b border-slate-800 bg-slate-900/90 backdrop-blur px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-teal-500/20 border border-teal-400/40 flex items-center justify-center text-teal-300">
            <Activity className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight text-white flex items-center gap-2">
              VaniCare Autonomous Hospital AI
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-teal-500/15 text-teal-300 border border-teal-500/30">
                CodeRed Bengaluru
              </span>
            </h1>
            <p className="text-xs text-slate-400">Multimodal Voice Reception & Clinical Triage Supervision</p>
          </div>
        </div>

        {/* VIEW SWITCHER */}
        <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800">
          {[
            { id: "SPLIT", label: "Split Command View" },
            { id: "CALLER", label: "Patient Kiosk (/caller)" },
            { id: "SUPERVISOR", label: "Nurse Console (/supervisor)" },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => switchView(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                viewMode === tab.id ? "bg-teal-500 text-slate-950" : "text-slate-400 hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* LIVE LANGUAGE, PII PRIVACY TOGGLE, TELEMETRY & DEMO RESET */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setRevealPII((r) => !r)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border transition cursor-pointer ${
              revealPII
                ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                : "bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700"
            }`}
            title="DPDP Data Minimization: Toggle plain-text PII visibility"
          >
            {revealPII ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5 text-teal-400" />}
            {revealPII ? "Mask PII" : "Reveal PII"}
          </button>
          <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold border ${langMeta.color}`}>
            <Globe className="w-3.5 h-3.5" /> {langMeta.label}
          </span>
          <span
            className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold border ${
              wsConnected
                ? "bg-emerald-950/70 text-emerald-300 border-emerald-500/40"
                : "bg-rose-950/70 text-rose-300 border-rose-500/40"
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${wsConnected ? "bg-emerald-400 animate-pulse" : "bg-rose-400"}`} />
            {wsConnected ? "WS Live" : "Offline"}
          </span>
          <button
            onClick={() => {
              setRevealPII(false);
              resetDemoState();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
            title="Zero all counters, chips, slots, delays, and alerts before live demo"
          >
            <RotateCcw className="w-3.5 h-3.5 text-teal-400" /> Reset Demo
          </button>
        </div>
      </header>

      {/* CLOSED-LOOP CASCADE REBOOK TOAST */}
      {rebookToast && (
        <div className="bg-emerald-950 border-b border-emerald-500 px-6 py-2.5 text-xs font-bold text-emerald-200 flex items-center justify-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400" /> {rebookToast}
        </div>
      )}

      {/* STAFF WARM-HANDOFF BANNER (DPDP-MASKED BY DEFAULT) */}
      {whisperAlert && (
        <div
          className={`${
            isCriticalBanner
              ? "bg-rose-950 border-b-2 border-rose-500 shadow-rose-950/60"
              : "bg-amber-950 border-b-2 border-amber-500 shadow-amber-950/60"
          } px-6 py-3.5 flex items-center justify-between gap-4 shadow-lg`}
        >
          <div className="flex items-center gap-3">
            <div
              className={`p-2 rounded-xl border ${
                isCriticalBanner
                  ? "bg-rose-500/20 border-rose-400 text-rose-300 animate-bounce"
                  : "bg-amber-500/20 border-amber-400 text-amber-300"
              }`}
            >
              {isCriticalBanner ? <ShieldAlert className="w-6 h-6" /> : <Headset className="w-6 h-6" />}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span
                  className={`text-xs font-extrabold uppercase tracking-wider px-2 py-0.5 rounded text-white ${
                    isCriticalBanner ? "bg-rose-500" : "bg-amber-600"
                  }`}
                >
                  {isCriticalBanner
                    ? "3-Second Whisper Brief • CRITICAL RED-FLAG"
                    : "Warm Staff Handoff • HUMAN TRANSFER (NORMAL)"}
                </span>
                <span className="text-xs text-slate-200 font-mono">
                  {revealPII ? "PII Revealed" : "DPDP PII Masked"}
                </span>
              </div>
              <p className="text-sm font-semibold text-white mt-1">
                {maskPIIInText(whisperAlert.whisper_brief, revealPII)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => setRevealPII((r) => !r)}
              className="px-3 py-2 rounded-lg bg-slate-900/80 text-slate-200 border border-slate-700 font-semibold text-xs hover:bg-slate-800 transition cursor-pointer"
            >
              {revealPII ? "Mask PII" : "Reveal PII"}
            </button>
            <button
              onClick={() => setHandoffModalOpen(true)}
              className="px-4 py-2 rounded-lg bg-white text-slate-950 font-bold text-xs hover:bg-slate-200 transition cursor-pointer"
            >
              {isCriticalBanner ? "Open Triage Handoff Sheet" : "Accept Staff Transfer"}
            </button>
          </div>
        </div>
      )}

      {/* WARM-HANDOFF MODAL */}
      {handoffModalOpen && whisperAlert && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div
            className={`bg-slate-900 border-2 ${
              isCriticalBanner ? "border-rose-500" : "border-amber-500"
            } rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl`}
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div
                className={`flex items-center gap-2.5 font-bold ${
                  isCriticalBanner ? "text-rose-400" : "text-amber-400"
                }`}
              >
                {isCriticalBanner ? <Siren className="w-5 h-5 animate-pulse" /> : <Headset className="w-5 h-5" />}
                {isCriticalBanner ? "Emergency Nurse Warm-Handoff Sheet" : "Reception Staff Warm-Handoff Sheet"}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setRevealPII((r) => !r)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-teal-300 border border-slate-700 cursor-pointer"
                >
                  {revealPII ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  {revealPII ? "Mask" : "Reveal"}
                </button>
                <button onClick={() => setHandoffModalOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div
              className={`${
                isCriticalBanner ? "bg-rose-950/50 border-rose-500/40" : "bg-amber-950/40 border-amber-500/40"
              } border rounded-xl p-3.5 text-xs space-y-1.5`}
            >
              <div className={`font-bold uppercase ${isCriticalBanner ? "text-rose-300" : "text-amber-300"}`}>
                AI Handoff Summary & Extracted Context
              </div>
              <p className="text-white text-sm">{maskPIIInText(whisperAlert.whisper_brief, revealPII)}</p>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-slate-400 block">Caller Identity</span>
                <span className="font-bold text-white">
                  {callerProfile?.patient ? (revealPII ? rawVerifiedName : maskName(rawVerifiedName)) : "Unverified Caller"}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-slate-400 block">Urgency & Class</span>
                <span className={`font-bold ${isCriticalBanner ? "text-rose-300" : "text-amber-300"}`}>
                  {whisperAlert.urgency || whisperAlert.triage_card?.severity || "CRITICAL"} • {requestClass.category}
                </span>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <div className="text-xs font-bold text-slate-400 uppercase">Select Staff Resolution Action</div>
              {isCriticalBanner ? (
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    onClick={() => {
                      setTriageDisposition("Assigned Cardiac ER Bay 1 • Crash Cart Alerted");
                      setWhisperAlert(null);
                      setHandoffModalOpen(false);
                    }}
                    className="p-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs cursor-pointer"
                  >
                    Assign Cardiac ER Bay 1
                  </button>
                  <button
                    onClick={() => {
                      setTriageDisposition("Dispatched 108 Ambulance • Live Voice Bridge Active");
                      setWhisperAlert(null);
                      setHandoffModalOpen(false);
                    }}
                    className="p-3 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs cursor-pointer"
                  >
                    Dispatch Ambulance (+91-80-4000)
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    onClick={() => {
                      setTriageDisposition("Connected Caller to Senior Front-Desk Coordinator");
                      setWhisperAlert(null);
                      setHandoffModalOpen(false);
                    }}
                    className="p-3 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold text-xs cursor-pointer"
                  >
                    Pick Up Call at Reception Desk
                  </button>
                  <button
                    onClick={() => {
                      setTriageDisposition("Routed Caller to Cashless TPA Insurance Desk");
                      setWhisperAlert(null);
                      setHandoffModalOpen(false);
                    }}
                    className="p-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs border border-slate-700 cursor-pointer"
                  >
                    Route to TPA / Billing Desk
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* POST-CALL DISPOSITION & COMPLIANCE AUDIT SUMMARY MODAL */}
      {callSummary && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-40 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-teal-500/50 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2 text-teal-300 font-bold">
                <ClipboardCheck className="w-5 h-5" /> Post-Call Disposition & Audit Summary
              </div>
              <button onClick={() => setCallSummary(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-slate-400 block">Caller</span>
                <span className="font-bold text-white">
                  {revealPII ? callSummary.patientName : maskName(callSummary.patientName)}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-slate-400 block">Call Duration</span>
                <span className="font-bold text-teal-300">{callSummary.durationSec}s</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-slate-400 block">Final Journey Stage</span>
                <span className="font-bold text-emerald-300">{callSummary.finalStage}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-slate-400 block">SMS Receipts Sent</span>
                <span className="font-bold text-white">{callSummary.receiptsIssued}</span>
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs">
              <span className="text-slate-400 block mb-1">Autonomous Tools Executed</span>
              <div className="flex flex-wrap gap-1.5">
                {callSummary.toolsExecuted.map((t) => (
                  <span key={t} className="px-2 py-0.5 rounded bg-teal-500/15 text-teal-300 font-mono text-[11px]">
                    {t}
                  </span>
                ))}
              </div>
            </div>
            <button
              onClick={() => setCallSummary(null)}
              className="w-full py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-xs cursor-pointer"
            >
              Close Summary
            </button>
          </div>
        </div>
      )}

      {/* MAIN WORKSPACE */}
      <main className="flex-1 p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 max-w-[1600px] w-full mx-auto">
        {/* LEFT COLUMN: PATIENT CALLER SIMULATOR */}
        {(viewMode === "SPLIT" || viewMode === "CALLER") && (
          <section
            className={`${
              viewMode === "SPLIT" ? "lg:col-span-5" : "lg:col-span-8 lg:col-start-3"
            } bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col h-[calc(100vh-105px)]`}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <Phone className="w-5 h-5 text-teal-400" />
                <h2 className="font-bold text-base">Patient Voice Line</h2>
              </div>

              <span
                className={`px-3 py-1 rounded-full text-xs font-bold tracking-wide flex items-center gap-2 border ${
                  callState === "LISTENING"
                    ? "bg-emerald-950 text-emerald-300 border-emerald-500/50"
                    : callState === "SPEAKING"
                    ? "bg-blue-950 text-blue-300 border-blue-500/50"
                    : "bg-slate-800 text-slate-400 border-slate-700"
                }`}
              >
                {callState === "SPEAKING" && <Volume2 className="w-3.5 h-3.5 animate-pulse" />}
                {callState === "LISTENING" ? (isMuted ? "MIC MUTED" : "LISTENING TO YOU") : callState}
              </span>
            </div>

            {/* LIVE REQUEST CLASSIFICATION + LABELED LATENCY BREAKDOWN CHIP */}
            <div className="flex items-center justify-between gap-2 mt-2.5 text-[11px]">
              <div
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-bold ${
                  requestClass.urgency === "CRITICAL" || requestClass.category === "URGENT"
                    ? "bg-rose-950/80 border-rose-500 text-rose-200 animate-pulse"
                    : requestClass.category === "LOGISTICAL"
                    ? "bg-sky-950/60 border-sky-500/40 text-sky-300"
                    : "bg-slate-950 border-slate-800 text-slate-300"
                }`}
              >
                <Tag className="w-3 h-3" />
                <span>{requestClass.category}</span>
                <span className="opacity-50">•</span>
                <span className="font-mono text-[10px]">{requestClass.intent}</span>
                <span className="opacity-50">•</span>
                <span>{requestClass.urgency}</span>
              </div>

              <div
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 shrink-0"
                title="Measured client latency (speech end to first audio) vs Go/Postgres tool execution time"
              >
                <Gauge className="w-3 h-3 text-teal-400" />
                <span className="text-[10px] text-slate-400">1st audio:</span>
                <span className="font-mono font-bold text-teal-300">
                  {lastLatencyMs !== null ? `${lastLatencyMs}ms` : "—"}
                </span>
                {p50LatencyMs !== null && (
                  <span className="font-mono text-[10px] text-slate-400">• p50: {p50LatencyMs}ms</span>
                )}
                {lastToolMs !== null && (
                  <span className="font-mono text-[10px] text-emerald-400">• DB: {lastToolMs}ms</span>
                )}
              </div>
            </div>

            {/* CALL CONTROLS + LIVE CANVAS WAVEFORM */}
            <div className="flex items-center gap-2 my-2.5">
              {callState === "IDLE" ? (
                <button
                  onClick={startCall}
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-sm transition cursor-pointer shrink-0"
                >
                  <Phone className="w-4 h-4" /> Start Voice Call
                </button>
              ) : (
                <>
                  <button
                    onClick={endCall}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs transition cursor-pointer shrink-0"
                  >
                    <PhoneOff className="w-4 h-4" /> End
                  </button>
                  <button
                    onClick={() => setIsMuted(!isMuted)}
                    className={`flex items-center gap-1 px-2.5 py-2 rounded-xl font-semibold text-xs border transition cursor-pointer shrink-0 ${
                      isMuted
                        ? "bg-amber-500/20 border-amber-400 text-amber-300"
                        : "bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700"
                    }`}
                  >
                    {isMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                    {isMuted ? "Unmute" : "Mute"}
                  </button>
                </>
              )}

              <VoiceWaveform callState={callState} micLevel={micLevel} />
            </div>

            {/* CALLER IDENTITY CARD (DPDP-MASKED IN SPLIT VIEW UNLESS REVEALED) */}
            {callerProfile && (
              <div
                className={`mb-2.5 p-3 rounded-xl border text-xs ${
                  callerProfile.status === "DUPLICATE"
                    ? "bg-amber-950/50 border-amber-500/50"
                    : "bg-teal-950/40 border-teal-500/40"
                }`}
              >
                {callerProfile.status === "VERIFIED" ? (
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <UserCheck className="w-4 h-4 text-teal-400 shrink-0" />
                      <div className="truncate">
                        <span className="font-bold text-white">
                          {shouldMaskCallerCard ? maskName(rawVerifiedName) : rawVerifiedName}
                        </span>
                        <span className="text-slate-400 ml-2">
                          • {shouldMaskCallerCard ? maskPhone(rawVerifiedPhone) : rawVerifiedPhone} • DOB:{" "}
                          {shouldMaskCallerCard
                            ? rawVerifiedDOB.replace(/(\d{4})-\d{2}-\d{2}/, "$1-**-**")
                            : rawVerifiedDOB}
                        </span>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-teal-500/20 text-teal-300 font-mono text-[11px] font-bold shrink-0">
                      {callerProfile.confidence}% pg_trgm
                    </span>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-amber-300 font-bold">
                      <span className="flex items-center gap-1.5">
                        <Users className="w-4 h-4" /> Fuzzy Name Collision ({callerProfile.confidence}% Trigram)
                      </span>
                      <span className="text-[10px] uppercase">Awaiting DOB</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      {(callerProfile.candidates || []).map((c, idx) => {
                        const cName = c.full_name || c.FullName;
                        const cDob = String(c.dob || c.DOB || "");
                        return (
                          <div key={idx} className="p-2 rounded bg-slate-950/90 border border-amber-500/30">
                            <div className="font-bold text-white">
                              {shouldMaskCallerCard ? maskName(cName) : cName}
                            </div>
                            <div className="text-slate-400 text-[10px]">
                              DOB: {shouldMaskCallerCard ? cDob.replace(/(\d{4})-\d{2}-\d{2}/, "$1-**-**") : cDob}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ONE-CLICK DEMO SCENARIO CHIPS */}
            <div className="flex flex-wrap gap-1.5 mb-2.5">
              {DEMO_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  disabled={callState === "IDLE"}
                  onClick={() => sendText(item.text)}
                  className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 disabled:opacity-40 text-slate-300 border border-slate-700/80 transition cursor-pointer"
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* LIVE TRANSCRIPT + SMS RECEIPTS */}
            <div className="flex-1 bg-slate-950 rounded-xl border border-slate-800/90 p-4 overflow-y-auto space-y-3">
              {messages.length === 0 && (
                <div className="h-full flex flex-col items-center justify-center text-center text-slate-500 px-6">
                  <Sparkles className="w-8 h-8 mb-2 text-teal-500/60" />
                  <p className="text-sm font-medium text-slate-400">Ready for Multilingual Voice & Text Calls</p>
                  <p className="text-xs mt-1">Click Start Voice Call or use Human anytime.</p>
                </div>
              )}

              {messages.map((m) =>
                m.speaker === "SYS" ? (
                  <div key={m.id} className="text-center">
                    <span className="text-[11px] px-3 py-1 rounded-full bg-slate-900 text-slate-400 border border-slate-800">
                      {m.text}
                    </span>
                  </div>
                ) : (
                  <div
                    key={m.id}
                    className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                      m.speaker === "AI"
                        ? "bg-slate-800/90 text-slate-100 rounded-bl-sm border border-slate-700/70"
                        : "bg-teal-600 text-white ml-auto rounded-br-sm"
                    }`}
                  >
                    <div className="text-[10px] uppercase tracking-wider opacity-65 font-bold mb-0.5">
                      {m.speaker === "AI" ? "VaniCare AI" : "Patient Caller"}
                    </div>
                    {m.text}
                  </div>
                )
              )}

              {receipts.map((r) => (
                <div
                  key={r.id}
                  className="rounded-xl bg-emerald-950/60 border border-emerald-500/50 p-3.5 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between text-emerald-300 font-bold">
                    <span className="flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />{" "}
                      {r.cascade_rebooked ? "Updated SMS Receipt (Cascade Rebooked)" : "SMS / WhatsApp Appointment Receipt"}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/20 font-mono">{r.token_number}</span>
                  </div>
                  <div className="text-slate-200 grid grid-cols-2 gap-1 pt-1">
                    <div><span className="text-slate-400">Doctor:</span> {r.doctor}</div>
                    <div><span className="text-slate-400">Time:</span> {r.slot_time}</div>
                    <div className="col-span-2"><span className="text-slate-400">Location:</span> {r.location}</div>
                    {r.doctor_delay > 0 && (
                      <div className="col-span-2 text-amber-300 flex items-center gap-1 mt-1">
                        <Clock className="w-3.5 h-3.5" /> Running ~{r.doctor_delay} mins behind schedule
                      </div>
                    )}
                  </div>
                </div>
              ))}
              <div ref={chatEndRef} />
            </div>

            {/* TEXT BAR + ALWAYS-AVAILABLE "HUMAN" HANDOFF BUTTON */}
            <form onSubmit={handleSend} className="mt-3 flex gap-2">
              <input
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                disabled={callState === "IDLE"}
                placeholder={callState === "IDLE" ? "Start call to speak or type..." : "Type a message to VaniCare..."}
                className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-teal-500 min-w-0"
              />
              <button
                type="submit"
                disabled={callState === "IDLE"}
                className="px-3.5 py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 disabled:opacity-40 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Send className="w-3.5 h-3.5" /> Send
              </button>
              <button
                type="button"
                onClick={requestHumanHandoff}
                title="Escalate to human reception staff with summary & extracted caller context"
                className="px-3 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/50 font-bold text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Headset className="w-3.5 h-3.5" /> Human
              </button>
            </form>
          </section>
        )}

        {/* RIGHT COLUMN: NURSE SUPERVISOR & TRIAGE CONSOLE */}
        {(viewMode === "SPLIT" || viewMode === "SUPERVISOR") && (
          <section
            className={`${
              viewMode === "SPLIT" ? "lg:col-span-7" : "lg:col-span-12"
            } flex flex-col gap-3.5 h-[calc(100vh-105px)] overflow-y-auto pr-1`}
          >
            {/* LIVE SESSION KPI COUNTERS */}
            <div className="grid grid-cols-4 gap-2.5">
              {[
                { label: "Session Calls", value: sessionStats.calls, accent: "text-white" },
                { label: "Bookings Confirmed", value: sessionStats.bookings, accent: "text-teal-300" },
                { label: "Staff Handoffs", value: sessionStats.escalations, accent: "text-amber-300" },
                { label: "Avg Handle Time", value: avgHandleSec !== null ? `${avgHandleSec}s` : "—", accent: "text-sky-300" },
              ].map((kpi) => (
                <div key={kpi.label} className="bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-400">{kpi.label}</span>
                  <span className={`text-sm font-extrabold font-mono ${kpi.accent}`}>{kpi.value}</span>
                </div>
              ))}
            </div>

            {/* DPDP-MASKED EXTRACTED CALLER RECORD IN NURSE CONSOLE */}
            {callerProfile?.status === "VERIFIED" && (
              <div className="bg-teal-950/35 border border-teal-500/40 rounded-xl px-4 py-2.5 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2.5 min-w-0">
                  <UserCheck className="w-4 h-4 text-teal-400 shrink-0" />
                  <span className="font-bold text-teal-200 shrink-0">Extracted Patient:</span>
                  <span className="text-white font-semibold truncate">
                    {revealPII ? rawVerifiedName : maskName(rawVerifiedName)}
                  </span>
                  <span className="text-slate-400 truncate">
                    ({revealPII ? rawVerifiedPhone : maskPhone(rawVerifiedPhone)} • DOB:{" "}
                    {revealPII ? rawVerifiedDOB : rawVerifiedDOB.replace(/(\d{4})-\d{2}-\d{2}/, "$1-**-**")})
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => setRevealPII((r) => !r)}
                    className="px-2 py-0.5 rounded bg-slate-900 text-slate-300 hover:text-white border border-slate-700 text-[10px] font-semibold cursor-pointer"
                  >
                    {revealPII ? "Mask" : "Reveal"}
                  </button>
                  <span className="px-2 py-0.5 rounded bg-teal-500/20 text-teal-300 font-mono text-[11px] font-bold">
                    {callerProfile.confidence}% Match
                  </span>
                </div>
              </div>
            )}

            {/* TRIAGE DISPOSITION CONFIRMATION BAR */}
            {triageDisposition && (
              <div className="bg-emerald-950/70 border border-emerald-500/50 rounded-xl px-4 py-2.5 flex items-center justify-between text-xs text-emerald-200">
                <span className="font-bold flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" /> Staff Action Logged: {triageDisposition}
                </span>
                <button onClick={() => setTriageDisposition(null)} className="text-emerald-400 hover:text-white cursor-pointer">
                  Dismiss
                </button>
              </div>
            )}

            {/* 6-STAGE PATIENT JOURNEY PROGRESS BAR (KEEPS VISITED PATH LIT) */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Live Patient Journey State Machine
                </span>
                <span className="text-xs font-mono text-teal-400">{journeyStage}</span>
              </div>
              <div className="grid grid-cols-6 gap-2">
                {JOURNEY_STAGES.map((stage) => {
                  const isActive = stage === journeyStage;
                  const wasVisited = visitedStages.includes(stage);
                  const isEscalation = stage === "ESCALATION" && (isActive || wasVisited);
                  return (
                    <div
                      key={stage}
                      className={`px-2 py-2 rounded-lg text-center text-[10px] font-bold border transition ${
                        isEscalation
                          ? isActive
                            ? "bg-rose-600 text-white border-rose-400 animate-pulse"
                            : "bg-rose-950/80 text-rose-200 border-rose-500/60"
                          : isActive
                          ? "bg-teal-500/25 text-teal-200 border-teal-400"
                          : wasVisited
                          ? "bg-emerald-950/70 text-emerald-300 border-emerald-500/50"
                          : "bg-slate-950 text-slate-600 border-slate-800/80"
                      }`}
                    >
                      {stage}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* CLOSED-LOOP DELAY CASCADE ACTION DRAWER */}
            {impactedBookings.length > 0 && (
              <div className="bg-amber-950/40 border border-amber-500/50 rounded-2xl p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-amber-300 flex items-center gap-1.5">
                    <ArrowRightLeft className="w-4 h-4" /> Closed-Loop Delay Cascade: {impactedBookings.length} Booked Patient(s) Affected
                  </span>
                  <span className="text-[11px] text-amber-200/80">1-Click Shadow Slot Rebalancing</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {impactedBookings.map((slot) => {
                    const sId = slot.ID ?? slot.id;
                    const pId = Number(slot.PatientID ?? slot.patient_id);
                    const docId = Number(slot.DoctorID ?? slot.doctor_id);
                    const token = slot.TokenNumber ?? slot.token_number ?? "OPD";
                    const rawPtName = patientMap[pId] || `Patient #${pId}`;
                    return (
                      <div
                        key={sId}
                        className="p-2.5 rounded-xl bg-slate-950 border border-amber-500/30 flex items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <div className="font-bold text-white">
                            {revealPII ? rawPtName : maskName(rawPtName)}{" "}
                            <span className="text-teal-300 font-mono">({token})</span>
                          </div>
                          <div className="text-[11px] text-slate-400">Delayed with {doctorMap[docId]}</div>
                        </div>
                        <button
                          onClick={() => handleCascadeRebook(sId)}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] shrink-0 cursor-pointer"
                        >
                          Rebook & SMS
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* DOCTOR DELAY CASCADE & LIVE OPD QUEUE GRID */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <Stethoscope className="w-4 h-4 text-teal-400" /> OPD Doctors & Delay Cascade
                  </h3>
                  <span className="text-[11px] text-slate-400">Triggers Shadow Slots</span>
                </div>
                <div className="space-y-2 overflow-y-auto max-h-44">
                  {(snapshot?.doctors || []).map((doc, i) => {
                    const id = doc.ID ?? doc.id ?? i + 1;
                    const name = doc.Name ?? doc.name ?? "Doctor";
                    const dept = doc.Department ?? doc.department ?? "";
                    const room = doc.FloorRoom ?? doc.floor_room ?? "";
                    const delay = doc.DelayMinutes ?? doc.delay_minutes ?? 0;
                    return (
                      <div
                        key={id}
                        className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-100 truncate">{name}</div>
                          <div className="text-slate-400 text-[11px] truncate">{dept} • {room}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {delay > 0 ? (
                            <span className="px-2 py-1 rounded-md bg-amber-500/20 text-amber-300 font-bold text-[11px]">
                              +{delay}m
                            </span>
                          ) : (
                            <span className="px-2 py-1 rounded-md bg-emerald-500/15 text-emerald-300 font-semibold text-[11px]">
                              On Time
                            </span>
                          )}
                          <button
                            onClick={() => updateDoctorDelay(id, delay + 15)}
                            className="px-2 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 font-bold text-[10px] cursor-pointer"
                          >
                            +15m
                          </button>
                          {delay > 0 && (
                            <button
                              onClick={() => updateDoctorDelay(id, 0)}
                              className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 font-semibold text-[10px] cursor-pointer"
                            >
                              Reset
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col">
                <h3 className="text-sm font-bold flex items-center gap-2 mb-3">
                  <FileText className="w-4 h-4 text-teal-400" /> Live OPD Queue & TPA Desk
                </h3>
                <div className="space-y-2 overflow-y-auto max-h-44">
                  {(snapshot?.queues || []).map((q, i) => {
                    const token = q.TokenNumber ?? q.token_number ?? "OPD";
                    const ahead = q.QueueAheadCount ?? q.queue_ahead_count ?? 0;
                    const amount = q.BillAmount ?? q.bill_amount ?? 0;
                    const status = String(q.BillStatus ?? q.bill_status ?? "ACTIVE");
                    return (
                      <div
                        key={q.ID ?? q.id ?? i}
                        className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between text-xs"
                      >
                        <div>
                          <div className="font-bold text-teal-300 font-mono">
                            {token} <span className="text-slate-400 font-sans font-normal">• {ahead} ahead</span>
                          </div>
                          <div className="text-slate-400 text-[11px]">Bill: ₹{amount}</div>
                        </div>
                        <span
                          className={`px-2 py-1 rounded-md font-bold text-[10px] ${
                            status.includes("PENDING")
                              ? "bg-amber-500/20 text-amber-300"
                              : "bg-emerald-500/15 text-emerald-300"
                          }`}
                        >
                          {status}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* LIVE SLOT & SHADOW BUFFER MATRIX */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold flex items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-teal-400" /> OPD Slot & Shadow-Buffer Matrix
                </h3>
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="text-emerald-400">● Available</span>
                  <span className="text-sky-400">● Booked</span>
                  <span className="text-amber-400">● Shadow Hold</span>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-40 overflow-y-auto">
                {(snapshot?.slots || []).slice(0, 16).map((s, i) => {
                  const status = String(s.Status ?? s.status ?? "AVAILABLE");
                  const docId = Number(s.DoctorID ?? s.doctor_id);
                  const token = s.TokenNumber ?? s.token_number;
                  const rawTime = s.SlotTime ?? s.slot_time;
                  const formattedTime = rawTime
                    ? new Date(rawTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                    : "--:--";

                  const badgeStyle =
                    status === "SHADOW_HOLD" || status === "SHADOW_RESERVED"
                      ? "bg-amber-950/70 border-amber-500/50 text-amber-200"
                      : status === "BOOKED"
                      ? "bg-sky-950/70 border-sky-500/50 text-sky-200"
                      : "bg-slate-950 border-slate-800 text-slate-300";

                  return (
                    <div key={s.ID ?? s.id ?? i} className={`p-2 rounded-lg border text-[11px] ${badgeStyle}`}>
                      <div className="flex items-center justify-between font-bold">
                        <span>{formattedTime}</span>
                        <span className="font-mono text-[10px]">{token || status.replace("_", " ")}</span>
                      </div>
                      <div className="truncate opacity-75 text-[10px] mt-0.5">
                        {doctorMap[docId] || `Doctor #${docId}`}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* DPDP-MASKED TELEMETRY & COMPLIANCE AUDIT TRAIL */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 flex-1 min-h-[200px]">
              <div className="md:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col">
                <div className="flex items-center justify-between mb-2.5">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-teal-400" /> Real-Time Tool & Guardrail Telemetry
                  </h3>
                  <span className="text-xs text-slate-400">
                    {revealPII ? "Unmasked" : "DPDP Masked"} • {events.length} live
                  </span>
                </div>
                <div className="flex-1 bg-slate-950 rounded-xl border border-slate-800 p-3 overflow-y-auto space-y-2 font-mono text-xs max-h-48">
                  {events.length === 0 ? (
                    <div className="text-slate-500 text-center py-6">Waiting for live call events...</div>
                  ) : (
                    events.map((ev) => (
                      <div
                        key={ev.id}
                        className={`p-2 rounded-lg border ${
                          ev.type === "RED_FLAG_ESCALATED"
                            ? "bg-rose-950/60 border-rose-500/60 text-rose-200"
                            : "bg-slate-900/90 border-slate-800 text-slate-300"
                        }`}
                      >
                        <div className="flex items-center justify-between text-[11px] mb-1">
                          <span className="font-bold text-teal-400">
                            [{ev.stage}] {ev.type}
                          </span>
                          <span className="text-slate-500">{ev.ts}</span>
                        </div>
                        <pre className="whitespace-pre-wrap text-[10px] text-slate-300 overflow-x-auto">
                          {JSON.stringify(maskPayloadObject(ev.payload, revealPII), null, 2)}
                        </pre>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="md:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col">
                <div className="flex items-center justify-between mb-2.5">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" /> Compliance Audit Log
                  </h3>
                  <span className="text-xs text-slate-400">{(snapshot?.audits || []).length} saved</span>
                </div>
                <div className="flex-1 bg-slate-950 rounded-xl border border-slate-800 p-3 overflow-y-auto space-y-2 text-xs max-h-48">
                  {(snapshot?.audits || []).length === 0 ? (
                    <div className="text-slate-500 text-center py-6">No persisted audit logs yet.</div>
                  ) : (
                    (snapshot?.audits || []).map((a, i) => {
                      const eventType = a.EventType ?? a.event_type ?? "AUDIT";
                      const rawDetails = a.PayloadJSON ?? a.payload_json ?? a.Details ?? a.details ?? "";
                      const session = a.SessionID ?? a.session_id ?? "";
                      return (
                        <div key={a.ID ?? a.id ?? i} className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                          <div className="flex items-center justify-between text-[11px] font-bold text-emerald-300">
                            <span>{eventType}</span>
                            <span className="font-mono text-[10px] text-slate-500">{session}</span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5 line-clamp-2">
                            {maskPIIInText(rawDetails, revealPII)}
                          </p>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}