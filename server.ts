/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';

dotenv.config();

// Initialize Express
const app = express();
const PORT = 3000;

app.use(express.json());

// Initialize Gemini SDK server-side
// Always use process.env.GEMINI_API_KEY
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || '',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// API Routes
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// In-memory support session store
interface SupportSession {
  sessionId: string;
  customerName: string;
  mode: 'ai' | 'live';
  isCustomerTyping: boolean;
  isAgentTyping: boolean;
  messages: any[];
  lastActive: number;
}

const sessions = new Map<string, SupportSession>();

// Endpoint to list all sessions (admin)
app.get('/api/support/sessions', (req, res) => {
  const list = Array.from(sessions.values()).sort((a, b) => b.lastActive - a.lastActive);
  res.json({ sessions: list });
});

// Endpoint to get/create a session
app.get('/api/support/session/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  const customerName = req.query.customerName as string || 'Guest Partner';
  
  if (!sessions.has(sessionId)) {
    sessions.set(sessionId, {
      sessionId,
      customerName,
      mode: 'ai',
      isCustomerTyping: false,
      isAgentTyping: false,
      messages: [
        {
          id: 'welcome',
          role: 'model',
          text: "Hello! How can I help you today?",
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        }
      ],
      lastActive: Date.now(),
    });
  } else {
    const session = sessions.get(sessionId)!;
    session.lastActive = Date.now();
  }
  
  const session = sessions.get(sessionId)!;
  res.json(session);
});

// Endpoint to send a support message
app.post('/api/support/session/:sessionId/message', async (req, res) => {
  const { sessionId } = req.params;
  const { message, role } = req.body;
  
  if (!sessions.has(sessionId)) {
    return res.status(404).json({ error: 'Session not found' });
  }
  
  const session = sessions.get(sessionId)!;
  session.lastActive = Date.now();
  
  const newMessage = {
    id: `msg-${Math.random().toString(36).substr(2, 9)}`,
    role,
    text: message,
    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  };
  
  session.messages.push(newMessage);
  
  // Nova Assistant only sends the initial welcome message upon session creation.
  // When a customer sends a message, switch to live support mode so the human operator can interact directly.
  if (role === 'user' && session.mode === 'ai') {
    session.mode = 'live';
  }
  
  res.json(session);
});

// Update customer name
app.post('/api/support/session/:sessionId/name', (req, res) => {
  const { sessionId } = req.params;
  const { customerName } = req.body;
  if (sessions.has(sessionId)) {
    const session = sessions.get(sessionId)!;
    session.customerName = customerName;
    session.lastActive = Date.now();
    res.json(session);
  } else {
    res.status(404).json({ error: 'Session not found' });
  }
});

// Endpoint to update support mode
app.post('/api/support/session/:sessionId/mode', (req, res) => {
  const { sessionId } = req.params;
  const { mode } = req.body;
  
  if (sessions.has(sessionId)) {
    const session = sessions.get(sessionId)!;
    session.mode = mode;
    session.lastActive = Date.now();
    res.json(session);
  } else {
    res.status(404).json({ error: 'Session not found' });
  }
});

// Endpoint to update typing status
app.post('/api/support/session/:sessionId/typing', (req, res) => {
  const { sessionId } = req.params;
  const { role, isTyping } = req.body;
  
  if (sessions.has(sessionId)) {
    const session = sessions.get(sessionId)!;
    if (role === 'user') {
      session.isCustomerTyping = isTyping;
    } else {
      session.isAgentTyping = isTyping;
    }
    session.lastActive = Date.now();
    res.json(session);
  } else {
    res.status(404).json({ error: 'Session not found' });
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const { message, history } = req.body;

    if (!message) {
      return res.status(400).json({ error: 'Message content is required' });
    }

    // Build model prompt context with recent conversation history
    const historyString = history && Array.isArray(history)
      ? history.map((h: any) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.text}`).join('\n')
      : '';

    const systemPrompt = `You are Nova AI, a friendly, professional, and efficient automated AI logistical assistant for Nova Cargo.
Your goal is to assist customers with cross-border shipping questions, customs duties, tax de-minimis limits, required compliance documentation, and transit durations.

When users inquire about shipping rates or tracking, guide them to use our tabs:
- Track Shipment (tab for tracking active waybills)
- Our Services (rates and logistics network specs)
- Rate Calculator (to estimate shipping tariffs and import duties)
- Border Guides (country-specific tax rates, EORI requirements, and prohibited lists)

Always sound professional, helpful, objective, and clear. Format your output with bullet points and bold text where appropriate to ensure high readability. Use markdown formatting.`;

    const fullPrompt = `${historyString}\nUser: ${message}\nAssistant:`;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: fullPrompt,
      config: {
        systemInstruction: systemPrompt,
        temperature: 0.7,
      },
    });

    res.json({ text: response.text });
  } catch (error: any) {
    console.error('Gemini API Integration Error:', error);
    res.status(500).json({
      error: 'Logistics AI dispatch failed',
      details: error.message || 'Unknown integration error',
    });
  }
});

// Start server and handle Vite asset routing
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
    console.log('Vite development server middleware mounted.');
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    // Serve client SPA entry index.html
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
    console.log('Production static client assets served.');
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Logistics application successfully running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
