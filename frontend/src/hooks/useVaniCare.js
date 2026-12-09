import { useEffect, useRef, useState, useCallback } from "react";

const API_BASE = "http://localhost:8080";
const WS_BASE = "ws://localhost:8080";

export function useVaniCare() {
  const [callState, setCallState] = useState("IDLE"); // IDLE | CONNECTING | LISTENING | SPEAKING
  const [isMuted, setIsMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [messages, setMessages] = useState([]);
  const [receipts, setReceipts] = useState([]);

  // Nurse Console live state
  const [wsConnected, setWsConnected] = useState(false);
  const [journeyStage, setJourneyStage] = useState("IDLE");
  const [events, setEvents] = useState([]);
  const [whisperAlert, setWhisperAlert] = useState(null);
  const [snapshot, setSnapshot] = useState({ doctors: [], slots: [], queues: [], audits: [] });

  const callWSRef = useRef(null);
  const audioCtxRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const processorRef = useRef(null);
  const nextPlayTimeRef = useRef(0);
  const speakingTimerRef = useRef(null);
  const isMutedRef = useRef(false);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  const fetchSnapshot = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/dashboard/snapshot`);
      if (res.ok) {
        const data = await res.json();
        setSnapshot({
          doctors: Array.isArray(data?.doctors) ? data.doctors : [],
          slots: Array.isArray(data?.slots) ? data.slots : [],
          queues: Array.isArray(data?.queues) ? data.queues : [],
          audits: Array.isArray(data?.audits) ? data.audits : [],
        });
      }
    } catch (err) {
      console.error("Failed to fetch dashboard snapshot:", err);
    }
  }, []);

  // Connect Nurse Supervisor WebSocket & load initial DB snapshot
  useEffect(() => {
    fetchSnapshot();
    const dashWS = new WebSocket(`${WS_BASE}/ws/dashboard`);

    dashWS.onopen = () => setWsConnected(true);
    dashWS.onclose = () => setWsConnected(false);

    dashWS.onmessage = (e) => {
      const evt = JSON.parse(e.data);
      if (evt.type === "TRANSCRIPT_DELTA") return;

      if (evt.stage) setJourneyStage(evt.stage);
      setEvents((prev) => [{ ...evt, id: crypto.randomUUID(), ts: new Date().toLocaleTimeString() }, ...prev].slice(0, 50));

      if (evt.type === "TOOL_EXECUTED" || evt.type === "DOCTOR_DELAY_CASCADE") {
        fetchSnapshot();
      }

      if (evt.type === "RED_FLAG_ESCALATED") {
        setWhisperAlert(evt.payload);
        if ("speechSynthesis" in window && evt.payload?.whisper_brief) {
          window.speechSynthesis.cancel();
          window.speechSynthesis.speak(new SpeechSynthesisUtterance(evt.payload.whisper_brief));
        }
      }
    };

    return () => dashWS.close();
  }, [fetchSnapshot]);

  const appendBubble = useCallback((speaker, chunk) => {
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.speaker === speaker && !last.sealed) {
        return [...prev.slice(0, -1), { ...last, text: last.text + chunk }];
      }
      return [...prev, { id: crypto.randomUUID(), speaker, text: chunk, sealed: false }];
    });
  }, []);

  const sealLastBubble = useCallback(() => {
    setMessages((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      return [...prev.slice(0, -1), { ...last, sealed: true }];
    });
  }, []);

  const playPCM24k = useCallback((base64Data) => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;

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
  }, []);

  const startCall = useCallback(async () => {
    setCallState("CONNECTING");
    setMessages([]);
    setReceipts([]);
    setWhisperAlert(null);

    const ctx = new AudioContext({ sampleRate: 16000 });
    audioCtxRef.current = ctx;
    const ws = new WebSocket(`${WS_BASE}/ws/call`);
    callWSRef.current = ws;

    ws.onopen = async () => {
      setCallState("LISTENING");
      setMessages([{ id: crypto.randomUUID(), speaker: "SYS", text: "Connected to CodeRed Hospital Reception Line", sealed: true }]);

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
        appendBubble("USER", msg.text);
      } else if (msg.type === "CROSS_CHANNEL_RECEIPT") {
        sealLastBubble();
        setReceipts((prev) => [{ ...msg.receipt, id: crypto.randomUUID() }, ...prev]);
        fetchSnapshot();
      }
    };

    ws.onclose = () => {
      setCallState("IDLE");
      setMicLevel(0);
    };
  }, [appendBubble, fetchSnapshot, playPCM24k, sealLastBubble]);

  const endCall = useCallback(() => {
    processorRef.current?.disconnect();
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    callWSRef.current?.close();
    setCallState("IDLE");
    setMicLevel(0);
    sealLastBubble();
    setMessages((prev) => [...prev, { id: crypto.randomUUID(), speaker: "SYS", text: "Call Ended", sealed: true }]);
  }, [sealLastBubble]);

  const sendText = useCallback(
    (text) => {
      const trimmed = text.trim();
      if (!trimmed || callWSRef.current?.readyState !== WebSocket.OPEN) return;
      sealLastBubble();
      callWSRef.current.send(JSON.stringify({ type: "TEXT", data: trimmed }));
      setMessages((prev) => [...prev, { id: crypto.randomUUID(), speaker: "USER", text: trimmed, sealed: true }]);
    },
    [sealLastBubble]
  );

  const updateDoctorDelay = useCallback(
    async (doctorId, delayMinutes) => {
      try {
        const res = await fetch(`${API_BASE}/api/admin/doctor-delay`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            doctor_id: doctorId,
            delay_minutes: delayMinutes,
            delay_mins: delayMinutes,
          }),
        });
        if (!res.ok) {
          console.error("Doctor delay API error:", res.status, await res.text());
        }
        await fetchSnapshot();
      } catch (err) {
        console.error("Failed to update doctor delay:", err);
      }
    },
    [fetchSnapshot]
  );

  return {
    callState,
    isMuted,
    setIsMuted,
    micLevel,
    messages,
    receipts,
    wsConnected,
    journeyStage,
    events,
    whisperAlert,
    setWhisperAlert,
    snapshot,
    startCall,
    endCall,
    sendText,
    updateDoctorDelay,
  };
}