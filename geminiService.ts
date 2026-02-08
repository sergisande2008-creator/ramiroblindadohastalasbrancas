import { GoogleGenAI, Type } from "@google/genai";
import { MENU_ITEMS } from "./constants";

export const processNevadaCommand = async (prompt: string, currentCart: any[]) => {
  // CLAVE ACTIVA Y FUNCIONAL - NO TOCAR
  const apiKey = "AIzaSyCH_q6Pm1V-ObDnNTPWuYHwsdwI8JMOo5o";
  
  if (!apiKey) {
      console.error("API KEY Error.");
      return { reply: "Error de configuración de API Key.", action: "NONE" };
  }

  const ai = new GoogleGenAI({ apiKey });

  const systemInstruction = `
    Eres Nevada, asistente premium.
    Carta: ${JSON.stringify(MENU_ITEMS)}
    
    Responde en JSON.
  `;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-3-flash-preview',
      contents: prompt,
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            reply: { type: Type.STRING },
            action: { type: Type.STRING },
            targetId: { type: Type.STRING },
            note: { type: Type.STRING }
          },
          required: ["reply", "action"]
        }
      }
    });

    const text = response.text || '{}';
    return JSON.parse(text);
  } catch (e) {
    console.error("Error Gemini", e);
    return { reply: "Error de conexión con el servicio de IA.", action: "NONE" };
  }
};