import React, { useState, useEffect, useCallback, useRef } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality, FunctionDeclaration, Type } from '@google/genai';
import { Category, MenuItem, CartItem, Order } from './types';
import { MENU_ITEMS, CATEGORIES } from './constants';

// --- CONFIGURACIÓN DE API KEY ---
const API_KEY = "AIzaSyCH_q6Pm1V-ObDnNTPWuYHwsdwI8JMOo5o";

// --- WEBHOOKS URLS ---
const WEBHOOK_URLS = {
  CREATED: "https://n8n-nevada-n8n.rjsdsx.easypanel.host/webhook/397935c2-1cde-4281-89ae-68ed6c39c4a8",
  ACCEPTED: "https://n8n-nevada-n8n.rjsdsx.easypanel.host/webhook/59bf7612-fcb4-4d78-a4b5-657048b2b48f",
  COMPLETED: "https://n8n-nevada-n8n.rjsdsx.easypanel.host/webhook/51d0a199-d465-4481-90bf-4dfc99793c4h"
};

// --- UTILIDADES ---
const isInAppBrowser = () => {
  const ua = navigator.userAgent || navigator.vendor || (window as any).opera;
  return (ua.indexOf("Instagram") > -1) || 
         (ua.indexOf("FBAN") > -1) || 
         (ua.indexOf("FBAV") > -1) || 
         (ua.indexOf("Line") > -1) || 
         (ua.indexOf("LinkedIn") > -1) ||
         ((/(iPhone|iPod|iPad).*AppleWebKit(?!.*Safari)/i.test(ua)));
};

const downsampleTo16k = (buffer: Float32Array, sampleRate: number) => {
  if (sampleRate === 16000) return buffer;
  const ratio = sampleRate / 16000;
  const newLength = Math.ceil(buffer.length / ratio);
  const result = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const offset = Math.floor(i * ratio);
    if (offset < buffer.length) {
        result[i] = buffer[offset];
    }
  }
  return result;
};

const floatTo16BitPCM = (float32Array: Float32Array) => {
  const buffer = new ArrayBuffer(float32Array.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32Array.length; i++) {
    let s = Math.max(-1, Math.min(1, float32Array[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }
  return new Uint8Array(buffer);
};

const arrayBufferToBase64 = (buffer: Uint8Array) => {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) binary += String.fromCharCode(bytes[i]);
  return window.btoa(binary);
};

// --- HERRAMIENTAS GEMINI ---
const manageOrderTool: FunctionDeclaration = {
  name: "manageOrder",
  description: "Herramienta de gestión de comanda.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      action: { type: Type.STRING, enum: ["add", "remove", "confirm"] },
      items: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            productName: { type: Type.STRING },
            quantity: { type: Type.NUMBER },
            notes: { type: Type.STRING }
          },
          required: ["productName", "quantity"]
        }
      }
    },
    required: ["action"]
  }
};

// --- COMPONENTE PRINCIPAL ---
export default function App() {
  const [view, setView] = useState<'landing' | 'table-select' | 'diners' | 'diners-app' | 'kds'>('landing');
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [dinersCount, setDinersCount] = useState<number>(2);
  const [activeTab, setActiveTab] = useState<'comanda' | 'carta'>('comanda');
  const [selectedCategory, setSelectedCategory] = useState<Category>("Todos");
  const [cart, setCart] = useState<CartItem[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [currentTime, setCurrentTime] = useState('');
  
  // Estado Ramiro
  const [isRamiroActive, setIsRamiroActive] = useState(false);
  const [ramiroStatus, setRamiroStatus] = useState<'disconnected' | 'connecting' | 'listening' | 'speaking' | 'processing' | 'reconnecting'>('disconnected');
  const [ramiroText, setRamiroText] = useState('Pulse para hablar con Ramiro');
  const [userTranscript, setUserTranscript] = useState('');
  const [micVolume, setMicVolume] = useState(0);
  
  // Diagnóstico
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Estado Cocina
  const [showKitchenModal, setShowKitchenModal] = useState(false);
  const [kitchenPin, setKitchenPin] = useState('');
  const [pinError, setPinError] = useState(false);

  // Refs
  const cartRef = useRef(cart);
  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const nextAudioStartTimeRef = useRef<number>(0);
  const sessionRef = useRef<any>(null);
  const connectionIdRef = useRef<number>(0);
  
  // Refs de Blindaje
  const reconnectAttemptsRef = useRef(0);
  const isUserIntentionalDisconnectRef = useRef(false);
  const MAX_RECONNECT_ATTEMPTS = 5;

  useEffect(() => { cartRef.current = cart; }, [cart]);
  useEffect(() => {
    const t = setInterval(() => setCurrentTime(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })), 1000);
    return () => clearInterval(t);
  }, []);
  
  // Limpieza final al desmontar componente
  useEffect(() => { return () => { isUserIntentionalDisconnectRef.current = true; disconnectRamiro(); }; }, []);

  // --- BLINDAJE SUPREMO: Wake Lock & Audio Resurrection ---
  useEffect(() => {
    let wakeLock: any = null;
    let osc: OscillatorNode | null = null;
    let gain: GainNode | null = null;

    const requestWakeLock = async () => {
        if ('wakeLock' in navigator) {
            try {
                wakeLock = await (navigator as any).wakeLock.request('screen');
                console.log("🛡️ RAMIRO: Pantalla Bloqueada (Wake Lock)");
            } catch (e) {}
        }
    };

    const handleVisibilityChange = () => {
        if (document.visibilityState === 'visible' && isRamiroActive) {
            requestWakeLock();
            if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
                audioContextRef.current.resume();
            }
        }
    };

    const activateArmor = async () => {
      if (isRamiroActive) {
        await requestWakeLock();
        document.addEventListener('visibilitychange', handleVisibilityChange);
        
        // ZOMBIE AUDIO: Mantener hilo de audio vivo
        if (audioContextRef.current) {
            audioContextRef.current.onstatechange = () => {
                if (audioContextRef.current?.state === 'suspended' && isRamiroActive) {
                    audioContextRef.current.resume();
                }
            };
            try {
                // Crear sonido inaudible pero activo
                osc = audioContextRef.current.createOscillator();
                gain = audioContextRef.current.createGain();
                gain.gain.value = 0.0001; // Casi cero, pero no cero
                osc.connect(gain);
                gain.connect(audioContextRef.current.destination);
                osc.start();
            } catch(e) {}
        }
      }
    };

    activateArmor();

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLock) wakeLock.release();
      if (osc) { try { osc.stop(); osc.disconnect(); } catch(e){} }
      if (gain) { try { gain.disconnect(); } catch(e){} }
    };
  }, [isRamiroActive, ramiroStatus]);

  // --- WEBHOOKS ---
  const sendWebhook = async (order: Order, type: 'CREATED' | 'ACCEPTED' | 'COMPLETED') => {
    let url = '';
    if (type === 'CREATED') url = WEBHOOK_URLS.CREATED;
    if (type === 'ACCEPTED') url = WEBHOOK_URLS.ACCEPTED;
    if (type === 'COMPLETED') url = WEBHOOK_URLS.COMPLETED;

    const pedidoString = order.items.map(i => `${i.quantity}x ${i.menuItem.name}`).join(', ');
    const notasString = order.items.filter(i => i.note).map(i => `${i.menuItem.name}: ${i.note}`).join(' | ') || "Ninguna";

    try {
        await fetch(url, { 
            method: 'POST', 
            headers: { 'Content-Type': 'application/json' }, 
            body: JSON.stringify({
                "Numero_Pedido": order.id,
                "Numero_Mesa": order.table,
                "Pedido": pedidoString,
                "Hora_Pedido": order.timestamp,
                "Hora_Aceptado": order.acceptedAt || "",
                "Hora_Entrega": order.deliveredAt || "",
                "Estado": order.status,
                "Notas_especiales": notasString,
                "Comensales": order.diners,
                "Total_Pedido": order.total
            }) 
        });
    } catch (error) { console.error(`Error webhook [${type}]:`, error); }
  };

  // --- LOGICA PEDIDOS ---
  const confirmOrder = useCallback(async () => {
    if (cartRef.current.length === 0) return false;
    const order: Order = {
      id: Math.random().toString(36).substr(2, 6).toUpperCase(),
      table: selectedTable,
      items: [...cartRef.current],
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      status: 'Nuevo',
      total: cartRef.current.reduce((a, c) => a + c.menuItem.price * c.quantity, 0),
      diners: dinersCount
    };
    setOrders(prev => [order, ...prev]);
    setCart([]);
    await sendWebhook(order, 'CREATED');
    return true;
  }, [selectedTable, dinersCount]);
  
  const confirmOrderRef = useRef(confirmOrder);
  useEffect(() => { confirmOrderRef.current = confirmOrder; }, [confirmOrder]);

  const advanceOrderStatus = async (orderId: string) => {
    setOrders(prev => prev.map(o => {
        if (o.id !== orderId) return o;
        const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        if (o.status === 'Nuevo') {
            const u = { ...o, status: 'Cocinando' as const, acceptedAt: now };
            setTimeout(() => sendWebhook(u, 'ACCEPTED'), 0);
            return u;
        } else if (o.status === 'Cocinando') {
            const u = { ...o, status: 'Completado' as const, deliveredAt: now };
            setTimeout(() => sendWebhook(u, 'COMPLETED'), 0);
            return u;
        }
        return o;
    }));
  };

  const normalizeText = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9\s]/g, "");

  const findMenuItem = (searchName: string) => {
    const normalizedSearch = normalizeText(searchName);
    let match = MENU_ITEMS.find(m => normalizeText(m.name).includes(normalizedSearch));
    if (match) return match;
    match = MENU_ITEMS.find(m => normalizedSearch.includes(normalizeText(m.name)));
    if (match) return match;
    const searchWords = normalizedSearch.split(' ').filter(w => w.length > 3);
    if (searchWords.length > 0) {
        match = MENU_ITEMS.find(m => {
            const itemWords = normalizeText(m.name).split(' ');
            const matches = searchWords.filter(sw => itemWords.some(iw => iw.includes(sw) || sw.includes(iw)));
            return matches.length >= Math.min(searchWords.length, 2); 
        });
    }
    return match;
  };

  // --- LOGICA RAMIRO (PROTOCOL FÉNIX) ---

  const stopAudioCapture = () => {
      if (mediaStreamRef.current) { mediaStreamRef.current.getTracks().forEach(track => track.stop()); mediaStreamRef.current = null; }
      if (processorRef.current) { processorRef.current.disconnect(); processorRef.current = null; }
      if (sourceRef.current) { sourceRef.current.disconnect(); sourceRef.current = null; }
  };

  const disconnectRamiro = async (fullReset = true) => {
    if (fullReset) {
        setIsRamiroActive(false);
        setRamiroStatus('disconnected');
        setRamiroText("Pulse para hablar con Ramiro");
        setUserTranscript('');
        setMicVolume(0);
        reconnectAttemptsRef.current = 0; // Resetear intentos si el usuario desconecta
    }

    const currentSession = sessionRef.current;
    sessionRef.current = null;
    if (currentSession) { try { await currentSession.close(); } catch(e){} }

    stopAudioCapture();
    activeSourcesRef.current.forEach(s => { try { s.stop(); } catch(e){} });
    activeSourcesRef.current = [];
    
    // NO CERRAR EL AUDIO CONTEXT AQUI, SOLO SUSPENDERLO SI ES NECESARIO
    // Esto permite reutilizarlo más rápido
  };

  const handleUserDisconnect = () => {
      isUserIntentionalDisconnectRef.current = true;
      disconnectRamiro(true);
  };

  const unlockAudioContext = async () => {
    // Si no existe, crearlo
    if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
        const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
        audioContextRef.current = new AudioContextClass({ sampleRate: 24000 }); // Forzar sample rate compatible
    }
    // Si está suspendido, reanudar
    if (audioContextRef.current.state === 'suspended') {
        await audioContextRef.current.resume();
    }
    // "Calentar" el contexto
    const buffer = audioContextRef.current.createBuffer(1, 1, 24000);
    const source = audioContextRef.current.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContextRef.current.destination);
    source.start(0);
  };

  const connectRamiro = async (isRetry = false) => {
    if (ramiroStatus === 'connecting' && !isRetry) return;
    
    if (!isRetry) {
        // Nuevo intento limpio iniciado por usuario
        isUserIntentionalDisconnectRef.current = false;
        reconnectAttemptsRef.current = 0;
        setErrorMessage(null);
    }

    // Check de seguridad
    if (!API_KEY || API_KEY.length < 30) {
        setErrorMessage("Error crítico de API Key.");
        return;
    }

    setIsRamiroActive(true);
    setRamiroStatus(isRetry ? 'reconnecting' : 'connecting');
    setRamiroText(isRetry ? `Reconectando (Intento ${reconnectAttemptsRef.current + 1})...` : "Conectando...");

    const myConnectionId = ++connectionIdRef.current;
    
    // Limpiar sesión anterior sucia
    if (sessionRef.current) { try { await sessionRef.current.close(); } catch(e){} sessionRef.current = null; }
    stopAudioCapture(); // Reiniciar captura de audio para evitar streams muertos

    try {
      await unlockAudioContext(); // Forzar desbloqueo de audio
      const ctx = audioContextRef.current!;

      const stream = await navigator.mediaDevices.getUserMedia({ 
          audio: {
              channelCount: 1,
              echoCancellation: true,
              autoGainControl: true,
              noiseSuppression: true,
              sampleRate: 16000 // Intentar pedir 16k nativo
          } 
      });
      
      if (connectionIdRef.current !== myConnectionId) { stream.getTracks().forEach(t => t.stop()); return; }
      mediaStreamRef.current = stream;

      const menuContext = CATEGORIES.map(cat => {
        const items = MENU_ITEMS.filter(i => i.category === cat);
        if (items.length === 0) return '';
        return `--- ${cat.toUpperCase()} ---\n${items.map(i => `- ${i.name} (${i.price}€): ${i.description}`).join('\n')}`;
      }).join('\n\n');

      const ai = new GoogleGenAI({ apiKey: API_KEY });
      let resolveSession: (s: any) => void;
      const sessionReadyPromise = new Promise<any>(resolve => { resolveSession = resolve; });

      const session = await ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } },
          tools: [{ functionDeclarations: [manageOrderTool] }],
          systemInstruction: `Eres RAMIRO, camarero de Nevada. Carta: ${menuContext}.`
        },
        callbacks: {
          onopen: () => {
            if (connectionIdRef.current !== myConnectionId) return;
            console.log("RAMIRO: Conexión Establecida");
            setRamiroStatus('listening');
            setRamiroText("Escuchando...");
            reconnectAttemptsRef.current = 0; // ¡Éxito! Resetear contador de reintentos
            setErrorMessage(null);
            
            try {
                const source = ctx.createMediaStreamSource(stream);
                const processor = ctx.createScriptProcessor(4096, 1, 1);
                sourceRef.current = source;
                processorRef.current = processor;
                source.connect(processor);
                
                // Hack para mantener el script processor vivo en Chrome
                const silenceNode = ctx.createGain();
                silenceNode.gain.value = 0;
                processor.connect(silenceNode);
                silenceNode.connect(ctx.destination);

                processor.onaudioprocess = (e) => {
                  if (connectionIdRef.current !== myConnectionId) return;
                  const inputData = e.inputBuffer.getChannelData(0);
                  
                  // Calculador de volumen simple
                  let sum = 0;
                  for (let i = 0; i < inputData.length; i+=10) sum += Math.abs(inputData[i]);
                  setMicVolume(Math.min(1, sum / (inputData.length/10) * 10));

                  const realSampleRate = e.inputBuffer.sampleRate || ctx.sampleRate || 48000;
                  const downsampledData = downsampleTo16k(inputData, realSampleRate);
                  const pcm16 = floatTo16BitPCM(downsampledData);
                  
                  sessionReadyPromise.then(sess => {
                      if (connectionIdRef.current !== myConnectionId) return;
                      try { sess.sendRealtimeInput({ media: { mimeType: "audio/pcm;rate=16000", data: arrayBufferToBase64(pcm16) } }); } catch(err) {}
                  });
                };
            } catch (err: any) {
                console.error("Audio Processing Error:", err);
            }
          },
          onmessage: async (msg: LiveServerMessage) => {
            if (connectionIdRef.current !== myConnectionId) return;
            
            if (msg.serverContent?.inputTranscription) setUserTranscript(prev => prev + msg.serverContent.inputTranscription.text);
            if (msg.serverContent?.turnComplete) setTimeout(() => setUserTranscript(''), 2000); 

            if (msg.toolCall) {
              setRamiroStatus('processing');
              setRamiroText("Procesando...");
              const responses = [];
              for (const call of msg.toolCall.functionCalls) {
                if (call.name === 'manageOrder') {
                  const args = call.args as any;
                  let toolResultText = "";
                  if (args.action === 'confirm') {
                    const success = await confirmOrderRef.current();
                    toolResultText = success ? "Pedido enviado correctamente." : "El carrito está vacío.";
                  } else if (args.items) {
                    let newCart = [...cartRef.current];
                    let log: string[] = [];
                    args.items.forEach((req: any) => {
                      const match = findMenuItem(req.productName); 
                      if (match) {
                        const existingIdx = newCart.findIndex(i => i.menuItem.id === match.id);
                        if (args.action === 'remove') {
                          if (existingIdx !== -1) {
                             const qty = req.quantity || 1;
                             if (newCart[existingIdx].quantity > qty) newCart[existingIdx].quantity -= qty;
                             else newCart.splice(existingIdx, 1);
                             log.push(`-${match.name}`);
                          }
                        } else {
                          const qty = req.quantity || 1;
                          if (existingIdx !== -1) newCart[existingIdx].quantity += qty;
                          else newCart.push({ menuItem: match, quantity: qty, note: req.notes });
                          log.push(`+${match.name}`);
                        }
                      }
                    });
                    setCart(newCart);
                    const total = newCart.reduce((a,c)=>a+c.menuItem.price*c.quantity, 0).toFixed(2);
                    toolResultText = `Acción completada. CARRITO ACTUAL: ${log.join(', ')}. TOTAL: ${total}€.`;
                    setRamiroText(log.length > 0 ? log.join(', ') : "Sin cambios");
                  }
                  responses.push({ id: call.id, name: call.name, response: { result: toolResultText } });
                }
              }
              const sess = await sessionReadyPromise;
              sess.sendToolResponse({ functionResponses: responses });
            }

            const audioData = msg.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (audioData && audioContextRef.current) {
               setRamiroStatus('speaking');
               try {
                 if (audioContextRef.current.state === 'suspended') await audioContextRef.current.resume();

                 const binaryString = atob(audioData);
                 const len = binaryString.length;
                 const bytes = new Uint8Array(len);
                 for (let i = 0; i < len; i++) bytes[i] = binaryString.charCodeAt(i);
                 const int16Data = new Int16Array(bytes.buffer);
                 const float32Data = new Float32Array(int16Data.length);
                 for (let i = 0; i < int16Data.length; i++) float32Data[i] = int16Data[i] / 32768.0;

                 const audioBuffer = audioContextRef.current.createBuffer(1, float32Data.length, 24000);
                 audioBuffer.copyToChannel(float32Data, 0);

                 const source = audioContextRef.current.createBufferSource();
                 source.buffer = audioBuffer;
                 source.connect(audioContextRef.current.destination);
                 
                 const now = audioContextRef.current.currentTime;
                 if (nextAudioStartTimeRef.current < now) nextAudioStartTimeRef.current = now + 0.05;
                 source.start(nextAudioStartTimeRef.current);
                 nextAudioStartTimeRef.current += audioBuffer.duration;
                 activeSourcesRef.current.push(source);
                 source.onended = () => {
                    activeSourcesRef.current = activeSourcesRef.current.filter(s => s !== source);
                    if (activeSourcesRef.current.length === 0) setRamiroStatus('listening');
                 };
               } catch(e) {}
            }

            if (msg.serverContent?.interrupted) {
              activeSourcesRef.current.forEach(s => { try{s.stop()}catch(e){} });
              activeSourcesRef.current = [];
              nextAudioStartTimeRef.current = 0;
              setRamiroStatus('listening');
            }
          },
          onclose: (e) => { 
              if (connectionIdRef.current === myConnectionId) {
                  console.log("RAMIRO: Conexión cerrada", e);
                  
                  // PROTOCOLO FÉNIX: Si NO fue el usuario quien desconectó, intentamos resucitar
                  if (!isUserIntentionalDisconnectRef.current) {
                      if (reconnectAttemptsRef.current < MAX_RECONNECT_ATTEMPTS) {
                          reconnectAttemptsRef.current++;
                          console.log(`RAMIRO: Intentando resurrección ${reconnectAttemptsRef.current}/${MAX_RECONNECT_ATTEMPTS}`);
                          setRamiroStatus('reconnecting');
                          setRamiroText("Reestableciendo conexión...");
                          setTimeout(() => connectRamiro(true), 2000); // Esperar 2 segundos y reintentar
                      } else {
                          setErrorMessage("Servidor saturado. Inténtalo en 1 min.");
                          disconnectRamiro(false); // Rendirse pero mostrar error
                      }
                  } else {
                      disconnectRamiro(true); // Cierre limpio
                  }
              }
          },
          onerror: (err: any) => { 
              console.error("RAMIRO: Error Socket", err);
              // El error disparará onclose, así que la lógica de reconexión va allí
          }
        }
      });
      resolveSession(session);
      sessionRef.current = session;
    } catch (e: any) {
      console.error(e);
      if (connectionIdRef.current === myConnectionId) { 
          if (e.name === 'NotAllowedError' || e.message?.includes('Permission denied')) {
             setErrorMessage("Activa el micrófono.");
             disconnectRamiro(false);
          } else {
             // Si falla la conexión inicial (ej: Quota Exceeded), intentamos reitento con delay largo
             if (!isUserIntentionalDisconnectRef.current && reconnectAttemptsRef.current < MAX_RECONNECT_ATTEMPTS) {
                 reconnectAttemptsRef.current++;
                 setErrorMessage(`Error de red. Reintentando (${reconnectAttemptsRef.current})...`);
                 setTimeout(() => connectRamiro(true), 3000);
             } else {
                 setErrorMessage("Ramiro no disponible ahora.");
                 disconnectRamiro(false);
             }
          }
      }
    }
  };

  // --- RENDER ---
  const isBrowserProblem = isInAppBrowser();

  if (view === 'landing') return (
    <div className="h-full bg-[#000814] flex flex-col items-center justify-center px-8 text-center relative">
        {isBrowserProblem && (
            <div className="absolute top-0 left-0 w-full bg-red-600 text-white text-[10px] font-bold p-3 z-50 animate-pulse flex items-center justify-center gap-2">
                <i className="fas fa-exclamation-triangle"></i>
                <span>ÁBREME EN SAFARI O CHROME</span>
            </div>
        )}
        <div className="mb-8 p-4 rounded-[2.5rem] bg-gradient-to-b from-[#051125] to-[#000814] shadow-[0_0_60px_rgba(0,71,255,0.1)]">
            <img src="https://v3b.fal.media/files/b/tiger/qez6Lf9wm8CQAm5vABT7p.jpg" className="w-32 rounded-2xl" />
        </div>
        <h1 className="font-serif text-3xl text-white mb-2 font-black italic">Nevada</h1>
        <p className="text-[9px] text-gray-500 font-black uppercase tracking-[0.4em] mb-12">Automations</p>
        <div className="w-full space-y-3 max-w-[260px]">
            <button onClick={() => setView('table-select')} className="btn-primary">Entrar</button>
            <button onClick={() => setShowKitchenModal(true)} className="btn-secondary">Cocina</button>
        </div>
        {showKitchenModal && (
            <div className="absolute inset-0 bg-black/90 backdrop-blur-md z-50 flex items-center justify-center p-6 animate-fadeIn">
                <div className="bg-[#111] border border-white/10 p-6 rounded-[2rem] w-full max-w-xs text-center shadow-2xl">
                    <div className="w-12 h-12 bg-white/5 rounded-full flex items-center justify-center mx-auto mb-4 text-gray-400">
                        <i className="fas fa-lock text-xl"></i>
                    </div>
                    <h3 className="text-white font-serif text-xl font-bold mb-1 italic">Acceso Chef</h3>
                    <p className="text-gray-500 text-[9px] uppercase tracking-widest mb-6">Introduce tu código PIN</p>
                    <input type="password" value={kitchenPin} onChange={(e) => { setKitchenPin(e.target.value); setPinError(false); }} className={`w-full bg-black border ${pinError ? 'border-red-500' : 'border-white/20'} rounded-xl px-4 py-4 text-white text-center text-2xl mb-6 tracking-[0.5em] focus:outline-none focus:border-blue-600 font-mono`} placeholder="••••" maxLength={4} inputMode="numeric" />
                    <div className="grid grid-cols-2 gap-3">
                        <button onClick={() => { setShowKitchenModal(false); setKitchenPin(''); }} className="py-4 rounded-xl bg-white/5 text-gray-400 font-black text-[9px] uppercase tracking-widest active:bg-white/10 transition-standard">Cancelar</button>
                        <button onClick={() => { if(kitchenPin === '1234') { setShowKitchenModal(false); setView('kds'); } else setPinError(true); }} className="py-4 rounded-xl bg-blue-600 text-white font-black text-[9px] uppercase tracking-widest active:scale-95 transition-standard shadow-lg shadow-blue-900/20">Entrar</button>
                    </div>
                </div>
            </div>
        )}
    </div>
  );

  if (view === 'table-select') return (
    <div className="h-full bg-white flex flex-col items-center justify-center p-8 text-center">
        <button onClick={() => setView('landing')} className="absolute top-10 left-6 text-gray-200 text-xl"><i className="fas fa-chevron-left"></i></button>
        <h2 className="font-serif text-4xl font-black mb-1">Mesa</h2>
        <p className="text-[#0047FF] font-black text-[9px] uppercase tracking-[0.2em] mb-12 italic">Seleccione Ubicación</p>
        <div className="grid grid-cols-2 gap-4 w-full max-w-sm">
            {["01", "02", "03", "04"].map(t => (
                <button key={t} onClick={() => { setSelectedTable(t); setView('diners'); }} className="aspect-square bg-[#fafafa] rounded-[1.75rem] flex flex-col items-center justify-center border border-gray-100 shadow-sm active:scale-95 transition-standard">
                    <span className="text-[8px] font-black uppercase text-gray-300 mb-1 tracking-widest">Nº</span>
                    <span className="text-5xl font-black text-black leading-none">{t}</span>
                </button>
            ))}
        </div>
    </div>
  );

  if (view === 'diners') return (
    <div className="h-full bg-white flex flex-col items-center justify-center p-8 text-center">
        <button onClick={() => setView('table-select')} className="absolute top-10 left-6 text-gray-200 text-xl"><i className="fas fa-chevron-left"></i></button>
        <h2 className="font-serif text-4xl font-black mb-1">Invitados</h2>
        <p className="text-[#0047FF] font-black text-[9px] uppercase tracking-[0.2em] mb-16 italic">Mesa {selectedTable}</p>
        <div className="flex items-center gap-6 mb-20">
            <button onClick={() => setDinersCount(Math.max(1, dinersCount-1))} className="w-12 h-12 rounded-full border border-gray-100 flex items-center justify-center text-xl text-gray-300 active:bg-gray-50"><i className="fas fa-minus"></i></button>
            <span className="text-8xl font-black leading-none text-black tracking-tighter w-24">{dinersCount}</span>
            <button onClick={() => setDinersCount(dinersCount+1)} className="w-12 h-12 rounded-full border border-gray-100 flex items-center justify-center text-xl text-gray-300 active:bg-gray-50"><i className="fas fa-plus"></i></button>
        </div>
        <button onClick={() => setView('diners-app')} className="btn-secondary !bg-black !py-4.5 !max-w-[240px]">
            Empezar
        </button>
    </div>
  );

  if (view === 'kds') return (
    <div className="h-full bg-black flex flex-col text-white">
        <header className="px-6 py-4 border-b border-white/5 flex justify-between items-center bg-[#050505]">
            <button onClick={() => setView('landing')} className="text-gray-400 flex items-center gap-2 text-[10px] font-black uppercase tracking-widest">
                <i className="fas fa-arrow-left"></i> Salir
            </button>
            <span className="font-mono text-[10px] opacity-40 tracking-widest">{currentTime}</span>
        </header>
        <div className="flex-1 overflow-y-auto p-4 space-y-4 no-scrollbar">
            {orders.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center opacity-5">
                    <i className="fas fa-utensils text-4xl mb-4"></i>
                    <p className="text-[9px] uppercase font-black tracking-[0.4em]">Sin comandas</p>
                </div>
            ) : (
                orders.map(o => (
                    <div key={o.id} className="bg-[#0a0a0a] rounded-[1.5rem] border border-white/5 overflow-hidden shadow-2xl">
                        <div className="p-5 bg-[#111] flex justify-between items-center border-b border-white/5">
                            <h2 className="text-2xl font-black italic">Mesa {o.table}</h2>
                            <span className="text-gray-600 font-mono text-[9px] uppercase">{o.timestamp}</span>
                        </div>
                        <div className="p-5 space-y-3">
                            {o.items.map((it, idx) => (
                                <div key={idx} className="flex gap-4 items-center">
                                    <span className="text-blue-600 font-black text-lg leading-none">{it.quantity}x</span>
                                    <p className="text-sm font-bold uppercase tracking-tight text-gray-200">{it.menuItem.name}</p>
                                </div>
                            ))}
                        </div>
                        <div className="px-5 pb-5">
                            <button 
                                onClick={() => advanceOrderStatus(o.id)}
                                disabled={o.status === 'Completado'}
                                className={`w-full py-3 rounded-lg font-black text-[9px] uppercase tracking-widest active:scale-95 transition-standard ${
                                    o.status === 'Completado' 
                                        ? 'bg-green-600 text-white opacity-50' 
                                        : o.status === 'Cocinando' 
                                            ? 'bg-blue-600 text-white' 
                                            : 'bg-white text-black active:bg-blue-600 active:text-white'
                                }`}
                            >
                                {o.status === 'Nuevo' ? 'Confirmar' : o.status === 'Cocinando' ? 'Entregar' : 'Completado'}
                            </button>
                        </div>
                    </div>
                ))
            )}
        </div>
    </div>
  );

  return (
    <div className="h-full flex flex-col bg-white overflow-hidden">
      <header className="px-6 pt-12 pb-6 border-b border-gray-50 flex justify-between items-center bg-white sticky top-0 z-20">
        <div className="flex items-center gap-4">
            <div className="w-11 h-11 bg-black rounded-xl overflow-hidden shadow-xl border border-gray-100 shrink-0">
                <img src="https://v3b.fal.media/files/b/tiger/qez6Lf9wm8CQAm5vABT7p.jpg" className="w-full h-full object-cover" />
            </div>
            <div>
                <h1 className="font-black text-xl uppercase leading-none tracking-tighter mb-0.5">Nevada</h1>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-gray-400 font-black uppercase tracking-widest">
                    Mesa {selectedTable}
                  </span>
                  <span className="opacity-20 text-[10px] text-gray-400">•</span>
                  <span className="text-blue-600 font-black text-[10px] uppercase tracking-widest">{dinersCount} Pax</span>
                </div>
            </div>
        </div>
        <button onClick={() => setView('landing')} className="w-11 h-11 rounded-full bg-[#fcfcfc] flex items-center justify-center text-gray-200 text-lg shadow-sm active:scale-95 transition-standard border border-gray-50"><i className="fas fa-home"></i></button>
      </header>

      <div className="px-6 py-4 flex gap-3 bg-gray-50/50">
        <button onClick={() => setActiveTab('comanda')} className={`flex-1 py-4 rounded-2xl text-[11px] font-black uppercase tracking-widest transition-standard ${activeTab === 'comanda' ? 'bg-white shadow-premium text-black' : 'text-gray-300'}`}>Mi Comanda</button>
        <button onClick={() => setActiveTab('carta')} className={`flex-1 py-4 rounded-2xl text-[11px] font-black uppercase tracking-widest transition-standard ${activeTab === 'carta' ? 'bg-white shadow-premium text-black' : 'text-gray-300'}`}>La Carta</button>
      </div>

      <main className="flex-1 overflow-y-auto px-6 pb-24 no-scrollbar">
        <div className="py-4">
            <div className={`relative overflow-hidden bg-gradient-to-br ${errorMessage ? 'from-red-900 to-black' : isRamiroActive ? (ramiroStatus === 'reconnecting' ? 'from-yellow-600 to-yellow-900' : 'from-blue-600 to-blue-900') : 'from-gray-900 to-black'} rounded-[2.5rem] p-7 shadow-2xl transition-all duration-500 border border-white/10`}>
                <div className="flex items-center justify-between mb-5">
                    <div className="flex items-center gap-4">
                        <div className={`w-14 h-14 rounded-full flex items-center justify-center backdrop-blur-md transition-all ${isRamiroActive ? 'bg-white/20 scale-110 shadow-[0_0_20px_rgba(255,255,255,0.3)]' : 'bg-white/5'} ${micVolume > 0.05 ? 'border-2 border-green-400' : ''}`}>
                            {ramiroStatus === 'speaking' ? (
                                <div className="flex gap-1 items-center h-4">
                                    {[1,2,3].map(i => <div key={i} className="w-1 bg-white animate-bounce" style={{height: '100%', animationDelay: i*0.1+'s'}}></div>)}
                                </div>
                            ) : ramiroStatus === 'processing' || ramiroStatus === 'reconnecting' ? (
                                <div className="flex gap-1 items-center h-4 animate-pulse">
                                    <i className="fas fa-cog fa-spin text-white"></i>
                                </div>
                            ) : (
                                <i className={`fas fa-microphone-alt ${isRamiroActive ? (micVolume > 0.05 ? 'text-green-400' : 'text-white') : 'text-blue-500'} text-2xl transition-colors`}></i>
                            )}
                        </div>
                        <div>
                            <h4 className="text-white font-black text-[11px] uppercase tracking-[0.3em]">Asistente Ramiro</h4>
                            <p className="text-white/40 text-[9px] font-black uppercase tracking-widest">
                                {ramiroStatus === 'speaking' ? 'Hablando...' : 
                                 ramiroStatus === 'reconnecting' ? 'Reconectando...' :
                                 ramiroStatus === 'processing' ? 'Procesando...' :
                                 isRamiroActive ? (micVolume > 0.05 ? 'Escuchando voz...' : 'Escuchando...') : 'Pulse para iniciar'}
                            </p>
                        </div>
                    </div>
                    {isRamiroActive && ramiroStatus !== 'reconnecting' && (
                        <div className="flex gap-1.5 items-end h-8">
                            {[1,2,3,4,5].map(i => (
                                <div key={i} className={`w-1.5 ${micVolume > 0.05 ? 'bg-green-400' : 'bg-blue-400'} rounded-full transition-all duration-75`} style={{ height: `${20 + Math.min(80, Math.random() * (micVolume * 1000))}%` }}></div>
                            ))}
                        </div>
                    )}
                </div>
                
                <div className="h-10 mb-8 flex flex-col justify-center">
                    {errorMessage ? (
                        <p className="text-red-300 text-[10px] font-bold leading-tight animate-pulse bg-red-950/50 p-2 rounded-lg border border-red-500/30">
                            {errorMessage}
                        </p>
                    ) : userTranscript ? (
                        <p className="text-blue-300 text-[11px] font-bold uppercase tracking-widest animate-pulse">
                            Escuchando: "{userTranscript}"
                        </p>
                    ) : (
                        <p className="text-white text-[13px] font-medium leading-relaxed italic opacity-80 line-clamp-2">
                            "{ramiroText}"
                        </p>
                    )}
                </div>

                <button 
                  onClick={isRamiroActive ? handleUserDisconnect : () => connectRamiro(false)}
                  disabled={ramiroStatus === 'connecting'}
                  className={`w-full py-5 ${errorMessage ? 'bg-red-600 text-white' : isRamiroActive ? (ramiroStatus === 'reconnecting' ? 'bg-yellow-600 text-white' : 'bg-white/10 text-white border border-white/20') : 'bg-blue-600 text-white'} rounded-2xl font-black text-[11px] uppercase tracking-[0.3em] transition-all active:scale-95 shadow-xl flex items-center justify-center gap-3 disabled:opacity-50`}
                >
                    {errorMessage ? 'Reintentar Ahora' : isRamiroActive ? (ramiroStatus === 'reconnecting' ? 'Reconectando...' : 'Finalizar Sesión') : 'Pedir con Ramiro'}
                </button>
            </div>
        </div>

        {activeTab === 'comanda' ? (
            <div className="py-2">
                <div className="bg-white rounded-[1.75rem] border border-gray-50 shadow-premium p-6 text-center">
                    <h3 className="font-serif text-3xl font-black mb-1 leading-none">Mi Pedido</h3>
                    <p className="text-[9px] text-blue-600 font-black uppercase tracking-[0.2em] mb-8 italic">Detalles de la comanda</p>
                    
                    {cart.length === 0 ? (
                        <div className="py-12 flex flex-col items-center opacity-10">
                            <img src="https://v3b.fal.media/files/b/tiger/qez6Lf9wm8CQAm5vABT7p.jpg" className="w-16 grayscale mb-3" />
                            <p className="text-[10px] uppercase font-black tracking-[0.3em]">Cesta Vacía</p>
                        </div>
                    ) : (
                        <div className="space-y-4 text-left">
                            <div className="max-h-[340px] overflow-y-auto no-scrollbar pr-1">
                                {cart.map((item, idx) => (
                                    <div key={idx} className="flex justify-between items-center border-b border-gray-50 py-4 last:border-0">
                                        <div className="flex gap-4 items-center">
                                            <span className="text-blue-600 font-black text-2xl">x{item.quantity}</span>
                                            <p className="text-[14px] font-black uppercase tracking-tight text-gray-800 truncate max-w-[160px]">{item.menuItem.name}</p>
                                        </div>
                                        <button onClick={() => setCart(prev => prev.filter((_, i) => i !== idx))} className="text-gray-200 active:text-red-500 transition-standard p-2"><i className="fas fa-times-circle text-2xl"></i></button>
                                    </div>
                                ))}
                            </div>
                            <div className="pt-6 flex justify-between items-center border-t border-gray-100">
                                <div className="flex flex-col">
                                    <span className="text-[10px] text-gray-300 font-black uppercase tracking-widest mb-0.5">Total</span>
                                    <span className="text-3xl font-black tracking-tighter leading-none">{cart.reduce((a,c)=>a+c.menuItem.price*c.quantity, 0).toFixed(2)}€</span>
                                </div>
                                <button onClick={confirmOrder} className="bg-black text-white px-10 py-4 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 transition-standard shadow-lg">Enviar</button>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        ) : (
            <div className="space-y-4 pt-5">
                <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-1">
                    {CATEGORIES.map(c => (
                        <button key={c} onClick={() => setSelectedCategory(c)} className={`px-6 py-3 rounded-full text-[10px] font-black uppercase tracking-widest transition-standard whitespace-nowrap ${selectedCategory === c ? 'bg-black text-white shadow-md scale-105' : 'bg-white text-gray-300 border border-gray-100 shadow-sm'}`}>
                            {c}
                        </button>
                    ))}
                </div>
                <div className="grid grid-cols-1 gap-3.5">
                    {MENU_ITEMS.filter(i => selectedCategory === "Todos" || i.category === selectedCategory).map(item => {
                        const cartItem = cart.find(c => c.menuItem.id === item.id);
                        const qty = cartItem ? cartItem.quantity : 0;
                        return (
                        <div key={item.id} className="card-menu flex gap-4 items-center transition-standard">
                            <div className="w-20 h-20 rounded-xl overflow-hidden shadow-sm shrink-0 border border-gray-50">
                                <img src={item.image} className="w-full h-full object-cover" />
                            </div>
                            <div className="flex-1 py-0.5 flex flex-col justify-between min-w-0">
                                <div className="mb-1">
                                    <h3 className="text-[13px] font-black uppercase mb-0.5 text-gray-900 truncate">{item.name}</h3>
                                    <p className="text-[9px] text-gray-400 font-medium line-clamp-1 italic leading-tight">{item.description}</p>
                                </div>
                                <div className="flex justify-between items-end">
                                    <span className="text-lg font-black text-black tracking-tight">{item.price.toFixed(2)}€</span>
                                    {qty === 0 ? (
                                        <button 
                                            onClick={() => setCart(prev => [...prev, { menuItem: item, quantity: 1 }])} 
                                            className="w-10 h-10 rounded-lg bg-[#fcfcfc] flex items-center justify-center text-gray-300 active:bg-black active:text-white transition-standard border border-gray-100 shadow-sm"
                                        >
                                            <i className="fas fa-plus text-[12px]"></i>
                                        </button>
                                    ) : (
                                        <div className="flex items-center bg-black rounded-lg p-1 shadow-lg">
                                            <button 
                                                onClick={() => setCart(prev => {
                                                    const ex = prev.find(p => p.menuItem.id === item.id);
                                                    if (ex && ex.quantity > 1) return prev.map(p => p.menuItem.id === item.id ? {...p, quantity: p.quantity-1} : p);
                                                    return prev.filter(p => p.menuItem.id !== item.id);
                                                })}
                                                className="w-8 h-8 rounded-md bg-white/20 flex items-center justify-center text-white active:bg-white/30 transition-standard"
                                            >
                                                <i className="fas fa-minus text-[9px]"></i>
                                            </button>
                                            <span className="text-white font-black text-[13px] w-8 text-center">{qty}</span>
                                            <button 
                                                onClick={() => setCart(prev => prev.map(p => p.menuItem.id === item.id ? {...p, quantity: p.quantity+1} : p))}
                                                className="w-8 h-8 rounded-md bg-white flex items-center justify-center text-black active:bg-gray-200 transition-standard"
                                            >
                                                <i className="fas fa-plus text-[9px]"></i>
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    );})}
                </div>
            </div>
        )}
      </main>
    </div>
  );
}