import { useEffect, useRef, useState, useCallback } from "react";

const API_BASE = "http://localhost:8080";
const WS_BASE = "ws://localhost:8080";

function detectLanguageScript(text) {
  if (/[\u0900-\u097F]/.test(text)) return "HI";
  if (/[\u0C80-\u0CFF]/.test(text)) return "KN";
  return "EN";
}

function classifyUtterance(text) {
  const lower = text.toLowerCase();
  if (/(chest pain|sweating|bleeding|stroke|breath|unconscious|emergency|severe pain|heart attack)/.test(lower)) {
    return { category: "URGENT", intent: "CLINICAL_RED_FLAG", urgency: "CRITICAL" };
  }
  if (/(book|appointment|reschedule|cancel|slot|doctor|delay|queue|status|where|floor|room|directions)/.test(lower)) {
    return { category: "LOGISTICAL", intent: "OPD_SCHEDULING", urgency: "ROUTINE" };
  }
  if (/(tpa|insurance|cashless|bill|fasting|lipid|test|document|prep|report)/.test(lower)) {
    return { category: "ADMINISTRATIVE", intent: "SOP_BILLING_QUERY", urgency: "ROUTINE" };
  }
  return { category: "ADMINISTRATIVE", intent: "GENERAL_RECEPTION", urgency: "ROUTINE" };
}

function computeP50(values) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function useVaniCare() {
  const [callState, setCallState] = useState("IDLE");
  const [isMuted, setIsMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [detectedLang, setDetectedLang] = useState("EN");
  const [messages, setMessages] = useState([]);
  const [receipts, setReceipts] = useState([]);

  const [callerProfile, setCallerProfile] = useState(null);
  const [requestClass, setRequestClass] = useState({
    category: "ADMINISTRATIVE",
    intent: "AWAITING_INPUT",
    urgency: "ROUTINE",
  });

  const [latencyHistory, setLatencyHistory] = useState([]);
  const [lastToolMs, setLastToolMs] = useState(null);

  const [sessionStats, setSessionStats] = useState({
    calls: 0,
    bookings: 0,
    escalations: 0,
    durationsSec: [],
  });

  const [wsConnected, setWsConnected] = useState(false);
  const [journeyStage, setJourneyStage] = useState("IDLE");
  const [visitedStages, setVisitedStages] = useState([]);
  const [events, setEvents] = useState([]);
  const [whisperAlert, setWhisperAlert] = useState(null);
  const [triageDisposition, setTriageDisposition] = useState(null);
  const [callSummary, setCallSummary] = useState(null);
  const [snapshot, setSnapshot] = useState({ doctors: [], slots: [], patients: [], queues: [], audits: [] });

  const callWSRef = useRef(null);
  const audioCtxRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const processorRef = useRef(null);
  const recognitionRef = useRef(null);
  const usingBrowserASRRef = useRef(false);
  const nextPlayTimeRef = useRef(0);
  const speakingTimerRef = useRef(null);
  const isMutedRef = useRef(false);
  const callStartTimeRef = useRef(null);
  const turnStartPerfRef = useRef(null);
  const toolsRunRef = useRef([]);
  const manualHandoffInFlightRef = useRef(false);
  const bookingFrozenRef = useRef(false);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  const cleanupAudioAndASR = useCallback(() => {
    clearTimeout(speakingTimerRef.current);
    nextPlayTimeRef.current = 0;

    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {}
      recognitionRef.current = null;
    }
    usingBrowserASRRef.current = false;

    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {}
      processorRef.current = null;
    }

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }

    if (audioCtxRef.current) {
      if (audioCtxRef.current.state !== "closed") {
        audioCtxRef.current.close().catch(() => {});
      }
      audioCtxRef.current = null;
    }
  }, []);

  const markStageVisited = useCallback((stage) => {
    if (!stage || stage === "IDLE" || stage === "ACTIVE" || stage === "CALL_HANDLING") return;
    setJourneyStage(stage);
    setVisitedStages((prev) => (prev.includes(stage) ? prev : [...prev, stage]));
  }, []);

  const recordFirstResponseLatency = useCallback(() => {
    if (turnStartPerfRef.current !== null) {
      const elapsed = Math.round(performance.now() - turnStartPerfRef.current);
      if (elapsed > 0 && elapsed < 30000) {
        setLatencyHistory((prev) => [...prev.slice(-19), elapsed]);
      }
      turnStartPerfRef.current = null;
    }
  }, []);

  const fetchSnapshot = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/dashboard/snapshot`);
      if (res.ok) {
        const data = await res.json();
        setSnapshot({
          doctors: Array.isArray(data?.doctors) ? data.doctors : [],
          slots: Array.isArray(data?.slots) ? data.slots : [],
          patients: Array.isArray(data?.patients) ? data.patients : [],
          queues: Array.isArray(data?.queues) ? data.queues : [],
          audits: Array.isArray(data?.audits) ? data.audits : [],
        });
      }
    } catch (err) {
      console.error("Failed to fetch dashboard snapshot:", err);
    }
  }, []);

  useEffect(() => {
    fetchSnapshot();
    const dashWS = new WebSocket(`${WS_BASE}/ws/dashboard`);

    dashWS.onopen = () => setWsConnected(true);
    dashWS.onclose = () => setWsConnected(false);

    dashWS.onmessage = (e) => {
      const evt = JSON.parse(e.data);
      if (evt.type === "TRANSCRIPT_DELTA") return;

      if (evt.stage) {
        markStageVisited(evt.stage);
      }
      setEvents((prev) => [{ ...evt, id: crypto.randomUUID(), ts: new Date().toLocaleTimeString() }, ...prev].slice(0, 50));

      if (evt.type === "TOOL_EXECUTED") {
        const toolName = evt.payload?.tool || "tool";
        if (typeof evt.payload?.tool_ms === "number") {
          setLastToolMs(evt.payload.tool_ms);
        }
        if (!toolsRunRef.current.includes(toolName)) {
          toolsRunRef.current.push(toolName);
        }

        if (toolName === "identify_patient") {
          markStageVisited("IDENTIFICATION");
        } else if (toolName === "book_slot") {
          markStageVisited("APPOINTMENT");
          setRequestClass({ category: "LOGISTICAL", intent: "APPOINTMENT_BOOKING", urgency: "ROUTINE" });
          setSessionStats((s) => ({ ...s, bookings: s.bookings + 1 }));
        } else if (toolName === "get_sop") {
          markStageVisited("REMINDERS");
          setRequestClass({ category: "ADMINISTRATIVE", intent: "SOP_VERIFICATION", urgency: "ROUTINE" });
        } else if (toolName === "get_status") {
          markStageVisited("FOLLOW_UP");
          setRequestClass({ category: "LOGISTICAL", intent: "QUEUE_TPA_STATUS", urgency: "ROUTINE" });
        }

        const res = evt.payload?.result || evt.payload;
        if (toolName === "identify_patient" || res?.patient || res?.candidates) {
          if (res?.status === "POSSIBLE_DUPLICATE" || Array.isArray(res?.candidates)) {
            setCallerProfile({
              status: "DUPLICATE",
              candidates: res.candidates || [],
              confidence: res.similarity ? Math.round(res.similarity * 100) : 86,
            });
          } else if (res?.patient || res?.full_name) {
            const p = res.patient || res;
            setCallerProfile({
              status: "VERIFIED",
              patient: p,
              confidence: res.similarity ? Math.round(res.similarity * 100) : 99,
            });
            if (p.preferred_lang || p.PreferredLang) {
              setDetectedLang(String(p.preferred_lang || p.PreferredLang).toUpperCase());
            }
          }
        }
        fetchSnapshot();
      }

      if (evt.type === "CASCADE_REBOOKED") {
        const tok = evt.payload?.token_number;
        const newDoc = evt.payload?.to_doctor;
        const newTime = evt.payload?.new_slot_time;
        if (tok && newDoc) {
          setReceipts((prev) =>
            prev.map((r) =>
              r.token_number === tok
                ? {
                    ...r,
                    doctor: newDoc,
                    slot_time: newTime || r.slot_time,
                    doctor_delay: 0,
                    cascade_rebooked: true,
                  }
                : r
            )
          );
        }
        fetchSnapshot();
      }

      if (evt.type === "DOCTOR_DELAY_CASCADE") {
        fetchSnapshot();
      }

      if (evt.type === "RED_FLAG_ESCALATED") {
        markStageVisited("ESCALATION");
        const isCritical = (evt.payload?.urgency || evt.payload?.triage_card?.severity || "CRITICAL") === "CRITICAL";
        if (isCritical) {
          bookingFrozenRef.current = true;
        }
        setRequestClass({
          category: isCritical ? "URGENT" : "ADMINISTRATIVE",
          intent: isCritical ? "CLINICAL_RED_FLAG" : "HUMAN_STAFF_HANDOFF",
          urgency: isCritical ? "CRITICAL" : "NORMAL",
        });

        if (!manualHandoffInFlightRef.current) {
          setSessionStats((s) => ({ ...s, escalations: s.escalations + 1 }));
        }
        manualHandoffInFlightRef.current = false;

        setWhisperAlert(evt.payload);
        if (isCritical && "speechSynthesis" in window && evt.payload?.whisper_brief) {
          window.speechSynthesis.cancel();
          window.speechSynthesis.speak(new SpeechSynthesisUtterance(evt.payload.whisper_brief));
        }
        fetchSnapshot();
      }
    };

    return () => dashWS.close();
  }, [fetchSnapshot, markStageVisited]);

  const appendBubble = useCallback(
    (speaker, chunk) => {
      if (speaker === "AI") {
        recordFirstResponseLatency();
      } else if (speaker === "USER") {
        setRequestClass((prev) => (prev.urgency === "CRITICAL" ? prev : classifyUtterance(chunk)));
      }
      setDetectedLang(detectLanguageScript(chunk));
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.speaker === speaker && !last.sealed) {
          const needsSpace = /[.!?]$/.test(last.text) && /^[A-Za-z0-9\u0900-\u0CFF]/.test(chunk);
          return [...prev.slice(0, -1), { ...last, text: last.text + (needsSpace ? " " : "") + chunk }];
        }
        return [...prev, { id: crypto.randomUUID(), speaker, text: chunk, sealed: false }];
      });
    },
    [recordFirstResponseLatency]
  );

  const sealLastBubble = useCallback(() => {
    setMessages((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      return [...prev.slice(0, -1), { ...last, sealed: true }];
    });
  }, []);

  const playPCM24k = useCallback(
    (base64Data) => {
      recordFirstResponseLatency();
      const ctx = audioCtxRef.current;
      if (!ctx || ctx.state === "closed") return;
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }

      setCallState("SPEAKING");
      clearTimeout(speakingTimerRef.current);

      const bin = atob(base64Data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const int16 = new Int16Array(bytes.buffer);
      const float32 = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;

      const buf = ctx.createBuffer(1, float32.length, 24000);
      buf.getChannelData(0).set(float32);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);

      const now = ctx.currentTime;
      if (nextPlayTimeRef.current < now) nextPlayTimeRef.current = now;
      src.start(nextPlayTimeRef.current);
      nextPlayTimeRef.current += buf.duration;

      const remainingMs = Math.max(150, (nextPlayTimeRef.current - ctx.currentTime) * 1000 + 120);
      speakingTimerRef.current = setTimeout(() => {
        if (callWSRef.current?.readyState === WebSocket.OPEN) {
          setCallState("LISTENING");
        }
      }, remainingMs);
    },
    [recordFirstResponseLatency]
  );

  const startCall = useCallback(async () => {
    // Always close any previous WebSocket, AudioContext, and ASR instance before starting
    if (callWSRef.current) {
      try {
        callWSRef.current.onclose = null;
        callWSRef.current.close();
      } catch {}
      callWSRef.current = null;
    }
    cleanupAudioAndASR();

    setCallState("CONNECTING");
    setMessages([]);
    setReceipts([]);
    setWhisperAlert(null);
    setTriageDisposition(null);
    setCallSummary(null);
    setCallerProfile(null);
    setLatencyHistory([]);
    setLastToolMs(null);
    setDetectedLang("EN");
    setVisitedStages(["IDENTIFICATION"]);
    setJourneyStage("IDENTIFICATION");
    setRequestClass({ category: "ADMINISTRATIVE", intent: "GREETING_DISCLOSURE", urgency: "ROUTINE" });
    bookingFrozenRef.current = false;
    toolsRunRef.current = [];
    callStartTimeRef.current = Date.now();
    turnStartPerfRef.current = performance.now();
    setSessionStats((s) => ({ ...s, calls: s.calls + 1 }));

    const ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.resume();
    audioCtxRef.current = ctx;

    const ws = new WebSocket(`${WS_BASE}/ws/call`);
    callWSRef.current = ws;

    ws.onopen = async () => {
      setCallState("LISTENING");
      setMessages([{ id: crypto.randomUUID(), speaker: "SYS", text: "Connected to CodeRed Hospital Reception Line • AI Disclosure Active", sealed: true }]);

      // Start browser en-IN SpeechRecognition for crisp Latin-script English caller bubbles
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SpeechRec) {
        try {
          const rec = new SpeechRec();
          rec.lang = "en-IN";
          rec.continuous = true;
          rec.interimResults = false;
          rec.onresult = (event) => {
            if (isMutedRef.current) return;
            for (let i = event.resultIndex; i < event.results.length; i++) {
              if (event.results[i].isFinal) {
                const spoken = event.results[i][0].transcript.trim();
                if (spoken) {
                  sealLastBubble();
                  setRequestClass((prev) => (prev.urgency === "CRITICAL" ? prev : classifyUtterance(spoken)));
                  setMessages((prev) => [...prev, { id: crypto.randomUUID(), speaker: "USER", text: spoken, sealed: true }]);
                }
              }
            }
          };
          rec.onend = () => {
            if (callWSRef.current?.readyState === WebSocket.OPEN && recognitionRef.current === rec) {
              try {
                rec.start();
              } catch {}
            }
          };
          rec.start();
          recognitionRef.current = rec;
          usingBrowserASRRef.current = true;
        } catch {
          usingBrowserASRRef.current = false;
        }
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      mediaStreamRef.current = stream;

      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(1024, 1, 1);
      processorRef.current = processor;
      source.connect(processor);
      processor.connect(ctx.destination);

      let isSpeaking = false;
      let silenceStart = 0;
      const preRoll = [];

      const toPCM16Base64 = (f32) => {
        const i16 = new Int16Array(f32.length);
        for (let i = 0; i < f32.length; i++) i16[i] = Math.max(-1, Math.min(1, f32[i])) * 32767;
        return btoa(String.fromCharCode(...new Uint8Array(i16.buffer)));
      };

      processor.onaudioprocess = (e) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const f32 = new Float32Array(e.inputBuffer.getChannelData(0));

        let sum = 0;
        for (let i = 0; i < f32.length; i++) sum += f32[i] * f32[i];
        const rms = Math.sqrt(sum / f32.length);
        setMicLevel(isMutedRef.current ? 0 : Math.min(100, Math.round(rms * 450)));

        if (isMutedRef.current) return;

        if (rms >= 0.008) {
          if (!isSpeaking) {
            isSpeaking = true;
            while (preRoll.length > 0) {
              ws.send(JSON.stringify({ type: "AUDIO", data: preRoll.shift() }));
            }
          }
          silenceStart = 0;
          ws.send(JSON.stringify({ type: "AUDIO", data: toPCM16Base64(f32) }));
        } else if (isSpeaking) {
          ws.send(JSON.stringify({ type: "AUDIO", data: toPCM16Base64(f32) }));
          if (!silenceStart) silenceStart = performance.now();
          if (performance.now() - silenceStart > 700) {
            isSpeaking = false;
            silenceStart = 0;
            turnStartPerfRef.current = performance.now();
            ws.send(JSON.stringify({ type: "AUDIO_END" }));
          }
        } else {
          preRoll.push(toPCM16Base64(f32));
          if (preRoll.length > 3) preRoll.shift();
        }
      };
    };

    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === "AUDIO_CHUNK") {
        playPCM24k(msg.data);
      } else if (msg.type === "CLEAR_AUDIO") {
        nextPlayTimeRef.current = 0;
        clearTimeout(speakingTimerRef.current);
        setCallState("LISTENING");
        sealLastBubble();
        setMessages((prev) => [...prev, { id: crypto.randomUUID(), speaker: "SYS", text: "⚡ Barge-In: Listening to you", sealed: true }]);
      } else if (msg.type === "AI_TRANSCRIPT") {
        appendBubble("AI", msg.text);
      } else if (msg.type === "USER_TRANSCRIPT") {
        // Only fall back to Gemini's ASR transcript if browser en-IN SpeechRecognition isn't active
        if (!usingBrowserASRRef.current) {
          appendBubble("USER", msg.text);
        }
      } else if (msg.type === "CROSS_CHANNEL_RECEIPT") {
        if (bookingFrozenRef.current) return;
        sealLastBubble();
        markStageVisited("APPOINTMENT");
        setReceipts((prev) => [{ ...msg.receipt, id: crypto.randomUUID() }, ...prev]);
        fetchSnapshot();
      }
    };

    ws.onclose = () => {
      cleanupAudioAndASR();
      setCallState("IDLE");
      setMicLevel(0);
    };
  }, [appendBubble, cleanupAudioAndASR, fetchSnapshot, markStageVisited, playPCM24k, sealLastBubble]);

  const endCall = useCallback(() => {
    cleanupAudioAndASR();
    if (callWSRef.current) {
      try {
        callWSRef.current.onclose = null;
        callWSRef.current.close();
      } catch {}
      callWSRef.current = null;
    }
    setCallState("IDLE");
    setMicLevel(0);
    sealLastBubble();
    markStageVisited("COMPLETED");

    const durationSec = callStartTimeRef.current
      ? Math.max(1, Math.round((Date.now() - callStartTimeRef.current) / 1000))
      : 0;

    if (durationSec > 0) {
      setSessionStats((s) => ({ ...s, durationsSec: [...s.durationsSec, durationSec] }));
    }

    setCallSummary({
      durationSec,
      finalStage: "COMPLETED",
      visitedStages: [...visitedStages, "COMPLETED"],
      toolsExecuted: toolsRunRef.current.length > 0 ? [...toolsRunRef.current] : ["ai_disclosure_logged"],
      receiptsIssued: receipts.length,
      patientName: callerProfile?.patient?.full_name || callerProfile?.patient?.FullName || "Walk-In / Unverified Caller",
      timestamp: new Date().toLocaleTimeString(),
    });
    fetchSnapshot();
  }, [callerProfile, cleanupAudioAndASR, fetchSnapshot, markStageVisited, receipts.length, sealLastBubble, visitedStages]);

  const sendText = useCallback(
    (text) => {
      const trimmed = text.trim();
      if (!trimmed || callWSRef.current?.readyState !== WebSocket.OPEN) return;
      sealLastBubble();
      setDetectedLang(detectLanguageScript(trimmed));
      setRequestClass((prev) => (prev.urgency === "CRITICAL" ? prev : classifyUtterance(trimmed)));
      turnStartPerfRef.current = performance.now();
      callWSRef.current.send(JSON.stringify({ type: "TEXT", data: trimmed }));
      setMessages((prev) => [...prev, { id: crypto.randomUUID(), speaker: "USER", text: trimmed, sealed: true }]);
    },
    [sealLastBubble]
  );

  const requestHumanHandoff = useCallback(async () => {
    const patientName = callerProfile?.patient?.full_name || callerProfile?.patient?.FullName || "Unverified Caller";
    const patientPhone = callerProfile?.patient?.phone || callerProfile?.patient?.Phone || "Not provided";
    const recentContext = messages
      .filter((m) => m.speaker !== "SYS")
      .slice(-3)
      .map((m) => `${m.speaker}: ${m.text}`)
      .join(" | ");

    const summary = `Caller requested live front-desk agent. Patient: ${patientName} (${patientPhone}). Class: ${requestClass.category}. Recent context: ${recentContext || "Direct human transfer requested."}`;

    setRequestClass({
      category: "ADMINISTRATIVE",
      intent: "HUMAN_STAFF_HANDOFF",
      urgency: "NORMAL",
    });
    markStageVisited("ESCALATION");
    manualHandoffInFlightRef.current = true;
    setSessionStats((s) => ({ ...s, escalations: s.escalations + 1 }));

    const handoffPayload = {
      urgency: "NORMAL",
      reason: "Caller requested human receptionist assistance",
      whisper_brief: summary,
      collected_data: {
        patient_name: patientName,
        phone: patientPhone,
        language: detectedLang,
        classification: requestClass.category,
      },
    };

    setWhisperAlert(handoffPayload);
    setMessages((prev) => [
      ...prev,
      { id: crypto.randomUUID(), speaker: "SYS", text: "👤 Warm Handoff Requested: Transferring context & summary to Reception Staff", sealed: true },
    ]);

    try {
      await fetch(`${API_BASE}/api/tools/escalate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patient_name: patientName,
          reason: "Non-emergency human transfer requested by caller",
          symptoms: summary,
          urgency: "NORMAL",
        }),
      });
    } catch {
      manualHandoffInFlightRef.current = false;
    }
  }, [callerProfile, detectedLang, markStageVisited, messages, requestClass.category]);

  const updateDoctorDelay = useCallback(
    async (doctorId, delayMinutes) => {
      await fetch(`${API_BASE}/api/admin/doctor-delay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doctor_id: doctorId, delay_minutes: delayMinutes }),
      });
      await fetchSnapshot();
    },
    [fetchSnapshot]
  );

  const rebookCascadeSlot = useCallback(
    async (slotId) => {
      try {
        const res = await fetch(`${API_BASE}/api/admin/rebook-cascade`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slot_id: Number(slotId) }),
        });
        const data = await res.json().catch(() => ({}));
        await fetchSnapshot();
        if (!res.ok) return { error: data.error || `HTTP ${res.status}` };
        return data;
      } catch (err) {
        return { error: err.message };
      }
    },
    [fetchSnapshot]
  );

  const resetDemoState = useCallback(async () => {
    await fetch(`${API_BASE}/api/admin/reset-demo`, { method: "POST" });
    setMessages([]);
    setReceipts([]);
    setCallerProfile(null);
    setWhisperAlert(null);
    setTriageDisposition(null);
    setCallSummary(null);
    setLatencyHistory([]);
    setLastToolMs(null);
    setEvents([]);
    setVisitedStages([]);
    setJourneyStage("IDLE");
    setDetectedLang("EN");
    bookingFrozenRef.current = false;
    setRequestClass({ category: "ADMINISTRATIVE", intent: "AWAITING_INPUT", urgency: "ROUTINE" });
    setSessionStats({ calls: 0, bookings: 0, escalations: 0, durationsSec: [] });
    await fetchSnapshot();
  }, [fetchSnapshot]);

  const lastLatencyMs = latencyHistory.length > 0 ? latencyHistory[latencyHistory.length - 1] : null;
  const p50LatencyMs = computeP50(latencyHistory);

  return {
    callState,
    isMuted,
    setIsMuted,
    micLevel,
    detectedLang,
    messages,
    receipts,
    callerProfile,
    requestClass,
    lastLatencyMs,
    p50LatencyMs,
    lastToolMs,
    sessionStats,
    wsConnected,
    journeyStage,
    visitedStages,
    events,
    whisperAlert,
    setWhisperAlert,
    triageDisposition,
    setTriageDisposition,
    callSummary,
    setCallSummary,
    snapshot,
    startCall,
    endCall,
    sendText,
    requestHumanHandoff,
    updateDoctorDelay,
    rebookCascadeSlot,
    resetDemoState,
  };
}