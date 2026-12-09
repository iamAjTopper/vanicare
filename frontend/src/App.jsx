import { useState, useRef, useEffect } from "react";
import {
  Phone, PhoneOff, Mic, MicOff, Send, AlertTriangle, CheckCircle2,
  Clock, Activity, ShieldAlert, Stethoscope, FileText, Sparkles,
  Volume2, CalendarClock, ShieldCheck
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
  { label: "Queue & TPA Status", text: "What is the current OPD queue and insurance status for patient ID 1?" },
  { label: "Lipid Fasting SOP", text: "Do I need to fast before my lipid profile blood test?" },
  { label: "TPA Insurance Docs", text: "What documents do I need for cashless TPA insurance?" },
  { label: "🚨 Chest Pain Red-Flag", text: "Stop, I am having severe chest pain and sweating for the last 20 minutes." },
];

function getInitialViewFromPath() {
  const path = window.location.pathname.toLowerCase();
  if (path.includes("caller")) return "CALLER";
  if (path.includes("supervisor")) return "SUPERVISOR";
  return "SPLIT";
}

export default function App() {
  const {
    callState, isMuted, setIsMuted, micLevel, messages, receipts,
    wsConnected, journeyStage, events, whisperAlert, setWhisperAlert,
    snapshot, startCall, endCall, sendText, updateDoctorDelay,
  } = useVaniCare();

  const [viewMode, setViewMode] = useState(getInitialViewFromPath);
  const [inputText, setInputText] = useState("");
  const chatEndRef = useRef(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, receipts]);

  useEffect(() => {
    const onPopState = () => setViewMode(getInitialViewFromPath());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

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

  const activeStageIndex = JOURNEY_STAGES.indexOf(journeyStage);

  // Map doctor IDs to names for the Slot & Shadow Buffer matrix
  const doctorMap = {};
  (snapshot?.doctors || []).forEach((d) => {
    doctorMap[d.ID ?? d.id] = d.Name ?? d.name ?? "Doctor";
  });

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      {/* TOP NAVIGATION BAR */}
      <header className="border-b border-slate-800 bg-slate-900/90 backdrop-blur px-6 py-3.5 flex items-center justify-between">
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

        {/* ROUTE-SYNCED VIEW SWITCHER (/, /caller, /supervisor) */}
        <div className="flex items-center gap-2 bg-slate-950 p-1 rounded-lg border border-slate-800">
          {[
            { id: "SPLIT", label: "Split View" },
            { id: "CALLER", label: "Patient Caller (/caller)" },
            { id: "SUPERVISOR", label: "Nurse Console (/supervisor)" },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => switchView(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                viewMode === tab.id
                  ? "bg-teal-500 text-slate-950"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* LIVE STREAM STATUS */}
        <div className="flex items-center gap-3">
          <span
            className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold border ${
              wsConnected
                ? "bg-emerald-950/70 text-emerald-300 border-emerald-500/40"
                : "bg-rose-950/70 text-rose-300 border-rose-500/40"
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${wsConnected ? "bg-emerald-400 animate-pulse" : "bg-rose-400"}`} />
            {wsConnected ? "WS Telemetry Live" : "WS Disconnected"}
          </span>
        </div>
      </header>

      {/* RED-FLAG 3-SECOND WHISPER BRIEF GLOBAL BANNER */}
      {whisperAlert && (
        <div className="bg-rose-950 border-b-2 border-rose-500 px-6 py-4 flex items-center justify-between gap-4 shadow-lg shadow-rose-950/60">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-rose-500/20 border border-rose-400 text-rose-300 animate-bounce">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider px-2 py-0.5 rounded bg-rose-500 text-white">
                  3-Second Whisper Brief • CRITICAL HANDOFF
                </span>
                <span className="text-xs text-rose-200 font-mono">Autonomous Booking Frozen</span>
              </div>
              <p className="text-sm font-semibold text-white mt-1">{whisperAlert.whisper_brief}</p>
            </div>
          </div>
          <button
            onClick={() => setWhisperAlert(null)}
            className="px-4 py-2 rounded-lg bg-white text-rose-950 font-bold text-xs hover:bg-rose-100 transition shrink-0 cursor-pointer"
          >
            Acknowledge & Take Over Call
          </button>
        </div>
      )}

      {/* MAIN WORKSPACE */}
      <main className="flex-1 p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 max-w-[1600px] w-full mx-auto">
        {/* LEFT COLUMN: PATIENT CALLER SIMULATOR */}
        {(viewMode === "SPLIT" || viewMode === "CALLER") && (
          <section
            className={`${
              viewMode === "SPLIT" ? "lg:col-span-5" : "lg:col-span-8 lg:col-start-3"
            } bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col h-[calc(100vh-110px)]`}
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <Phone className="w-5 h-5 text-teal-400" />
                <h2 className="font-bold text-base">Patient Voice Line</h2>
              </div>

              {/* CALL STATE BADGE */}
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

            {/* CALL CONTROLS + MIC METER */}
            <div className="flex items-center gap-2.5 my-3.5">
              {callState === "IDLE" ? (
                <button
                  onClick={startCall}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-sm transition cursor-pointer"
                >
                  <Phone className="w-4 h-4" /> Start Voice Call
                </button>
              ) : (
                <>
                  <button
                    onClick={endCall}
                    className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-sm transition cursor-pointer"
                  >
                    <PhoneOff className="w-4 h-4" /> End Call
                  </button>
                  <button
                    onClick={() => setIsMuted(!isMuted)}
                    className={`flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl font-semibold text-sm border transition cursor-pointer ${
                      isMuted
                        ? "bg-amber-500/20 border-amber-400 text-amber-300"
                        : "bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700"
                    }`}
                  >
                    {isMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                    {isMuted ? "Unmute" : "Mute"}
                  </button>
                </>
              )}

              {/* LIVE RMS VOLUME BAR */}
              <div className="flex-1 bg-slate-950 h-3 rounded-full overflow-hidden border border-slate-800">
                <div
                  className="h-full bg-gradient-to-r from-teal-500 to-emerald-400 transition-all duration-75"
                  style={{ width: `${micLevel}%` }}
                />
              </div>
            </div>

            {/* ONE-CLICK DEMO SCENARIO CHIPS (6 SCENARIOS) */}
            <div className="flex flex-wrap gap-1.5 mb-3">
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
                  <p className="text-xs mt-1">Click Start Voice Call to test English, Hindi, or Kannada reception.</p>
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

              {/* CROSS-CHANNEL SMS / WHATSAPP RECEIPT CARDS */}
              {receipts.map((r) => (
                <div
                  key={r.id}
                  className="rounded-xl bg-emerald-950/60 border border-emerald-500/50 p-3.5 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between text-emerald-300 font-bold">
                    <span className="flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" /> SMS / WhatsApp Appointment Receipt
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

            {/* TEXT FALLBACK BAR */}
            <form onSubmit={handleSend} className="mt-3 flex gap-2">
              <input
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                disabled={callState === "IDLE"}
                placeholder={callState === "IDLE" ? "Start call to speak or type..." : "Type a message to VaniCare..."}
                className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-teal-500"
              />
              <button
                type="submit"
                disabled={callState === "IDLE"}
                className="px-4 py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 disabled:opacity-40 text-slate-950 font-bold text-sm flex items-center gap-1.5 cursor-pointer"
              >
                <Send className="w-4 h-4" /> Send
              </button>
            </form>
          </section>
        )}

        {/* RIGHT COLUMN: NURSE SUPERVISOR & TRIAGE CONSOLE */}
        {(viewMode === "SPLIT" || viewMode === "SUPERVISOR") && (
          <section
            className={`${
              viewMode === "SPLIT" ? "lg:col-span-7" : "lg:col-span-12"
            } flex flex-col gap-4 h-[calc(100vh-110px)] overflow-y-auto pr-1`}
          >
            {/* 6-STAGE PATIENT JOURNEY PROGRESS BAR */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Live Patient Journey State Machine
                </span>
                <span className="text-xs font-mono text-teal-400">{journeyStage}</span>
              </div>
              <div className="grid grid-cols-6 gap-2">
                {JOURNEY_STAGES.map((stage, idx) => {
                  const isActive = stage === journeyStage;
                  const isPast = activeStageIndex > idx;
                  const isEscalation = stage === "ESCALATION" && isActive;
                  return (
                    <div
                      key={stage}
                      className={`px-2 py-2 rounded-lg text-center text-[10px] font-bold border transition ${
                        isEscalation
                          ? "bg-rose-600 text-white border-rose-400 animate-pulse"
                          : isActive
                          ? "bg-teal-500/20 text-teal-300 border-teal-400"
                          : isPast
                          ? "bg-slate-800 text-slate-300 border-slate-700"
                          : "bg-slate-950 text-slate-600 border-slate-800/80"
                      }`}
                    >
                      {stage}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* DOCTOR DELAY CASCADE & LIVE OPD QUEUE GRID */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* DOCTOR STATUS & INTERACTIVE DELAY CASCADE */}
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
                            title="Add 15 mins delay & reserve shadow slot"
                          >
                            +15m
                          </button>

                          {delay > 0 && (
                            <button
                              onClick={() => updateDoctorDelay(id, 0)}
                              className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 font-semibold text-[10px] cursor-pointer"
                              title="Clear delay"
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

              {/* LIVE OPD QUEUE & TPA DESK */}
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
                  <span className="text-amber-400">● Shadow Reserved</span>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-40 overflow-y-auto">
                {(snapshot?.slots || []).slice(0, 16).map((s, i) => {
                  const status = String(s.Status ?? s.status ?? "AVAILABLE");
                  const docId = s.DoctorID ?? s.doctor_id;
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

            {/* TELEMETRY & COMPLIANCE AUDIT TRAIL */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 flex-1 min-h-[210px]">
              {/* REAL-TIME WEBSOCKET TELEMETRY */}
              <div className="md:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col">
                <div className="flex items-center justify-between mb-2.5">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-teal-400" /> Real-Time Tool & Guardrail Telemetry
                  </h3>
                  <span className="text-xs text-slate-400">{events.length} live</span>
                </div>
                <div className="flex-1 bg-slate-950 rounded-xl border border-slate-800 p-3 overflow-y-auto space-y-2 font-mono text-xs max-h-52">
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
                          {JSON.stringify(ev.payload, null, 2)}
                        </pre>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* PERSISTED COMPLIANCE AUDIT LOGS */}
              <div className="md:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col">
                <div className="flex items-center justify-between mb-2.5">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" /> Compliance Audit Log
                  </h3>
                  <span className="text-xs text-slate-400">{(snapshot?.audits || []).length} saved</span>
                </div>
                <div className="flex-1 bg-slate-950 rounded-xl border border-slate-800 p-3 overflow-y-auto space-y-2 text-xs max-h-52">
                  {(snapshot?.audits || []).length === 0 ? (
                    <div className="text-slate-500 text-center py-6">No persisted audit logs yet.</div>
                  ) : (
                    (snapshot?.audits || []).map((a, i) => {
                      const eventType = a.EventType ?? a.event_type ?? "AUDIT";
                      const details = a.Details ?? a.details ?? "";
                      const session = a.SessionID ?? a.session_id ?? "";
                      return (
                        <div key={a.ID ?? a.id ?? i} className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                          <div className="flex items-center justify-between text-[11px] font-bold text-emerald-300">
                            <span>{eventType}</span>
                            <span className="font-mono text-[10px] text-slate-500">{session}</span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5 line-clamp-2">{details}</p>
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