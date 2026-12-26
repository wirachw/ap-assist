import { GEMINI_MODEL, HttpJsonResponse, isGeminiConfigured } from '../server/geminiService';

interface ServerlessReq {
  method?: string;
}

export default function handler(req: ServerlessReq, res: HttpJsonResponse): void {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }
  res.status(200).json({
    ok: true,
    geminiConfigured: isGeminiConfigured(),
    model: GEMINI_MODEL,
  });
}
